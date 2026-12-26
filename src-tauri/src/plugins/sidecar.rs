use crate::config::{AppPaths, SidecarScope, SidecarTrustLevel};
use crate::error::{HostError, HostResult};
use crate::plugins::write_file_atomic;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

pub const DEFAULT_SIDECAR_TIMEOUT_MS: u64 = 15_000;
pub const MAX_SIDECAR_TIMEOUT_MS: u64 = 60_000;
pub const MAX_SIDECAR_RESPONSE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SidecarRegistryEntry {
    pub name: String,
    pub executable: String,
    #[serde(default)]
    pub args: Vec<String>,
    pub sha256: String,
    pub trust_level: SidecarTrustLevel,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SidecarRegistry {
    #[serde(default)]
    pub sidecars: BTreeMap<String, SidecarRegistryEntry>,
}

impl SidecarRegistry {
    pub fn load(path: &Path) -> Self {
        fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> HostResult<()> {
        let bytes = serde_json::to_vec_pretty(self)
            .map_err(|_| HostError::backend("No se pudo guardar config/sidecars.json."))?;
        write_file_atomic(path, &bytes)
    }
}

pub fn sha256_file_hex(path: &Path) -> HostResult<String> {
    let mut f = File::open(path)
        .map_err(|_| HostError::not_found("El binario sidecar declarado no existe en disco."))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 32 * 1024];
    loop {
        let n = f
            .read(&mut buf)
            .map_err(|_| HostError::backend("No se pudo leer el binario sidecar."))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

/// Fase 5 #248: Diagnostic JSON-RPC 2.0 `ping` test helper for a registered sidecar from Settings.
pub async fn ping_registered_sidecar(paths: &AppPaths, sidecar_name: &str) -> HostResult<Value> {
    let registry = SidecarRegistry::load(&paths.sidecars_registry_path());
    let entry = registry.sidecars.get(sidecar_name).ok_or_else(|| {
        HostError::not_found(format!(
            "El sidecar '{sidecar_name}' no está registrado en config/sidecars.json."
        ))
    })?;
    let scope = SidecarScope {
        allowed_sidecars: vec![sidecar_name.to_string()],
        trust_level: entry.trust_level,
    };
    let start = std::time::Instant::now();
    let res = dispatch(
        paths.clone(),
        Some(scope),
        "call",
        json!({
            "sidecar": sidecar_name,
            "method": "ping",
            "params": {},
            "timeout_ms": 5000,
        }),
        CancellationToken::new(),
    )
    .await?;
    Ok(json!({
        "ok": true,
        "sidecar": sidecar_name,
        "latency_ms": start.elapsed().as_millis() as u64,
        "response": res.get("result").cloned().unwrap_or(Value::Null),
    }))
}

/// Fase 10 #493: Health status of each sidecar registered in `config/sidecars.json`.
#[derive(Debug, Clone, Serialize)]
pub struct SidecarHealthEntry {
    pub name: String,
    pub executable: String,
    pub exists: bool,
    pub sha256_ok: bool,
    pub detail: String,
}

/// Fase 10 #493: Checks that every registered sidecar binary still exists and matches its pinned SHA-256.
pub fn check_registered_sidecars_health(paths: &AppPaths) -> Vec<SidecarHealthEntry> {
    let registry = SidecarRegistry::load(&paths.sidecars_registry_path());
    let mut out = Vec::new();
    for (name, entry) in registry.sidecars {
        let p = Path::new(&entry.executable);
        if !p.is_file() {
            out.push(SidecarHealthEntry {
                name,
                executable: entry.executable,
                exists: false,
                sha256_ok: false,
                detail: "El binario no existe en la ruta registrada.".to_string(),
            });
            continue;
        }
        match sha256_file_hex(p) {
            Ok(actual) if actual.eq_ignore_ascii_case(entry.sha256.trim()) => {
                out.push(SidecarHealthEntry {
                    name,
                    executable: entry.executable,
                    exists: true,
                    sha256_ok: true,
                    detail: "Íntegro (SHA-256 verificado ✓)".to_string(),
                });
            }
            Ok(_) => {
                out.push(SidecarHealthEntry {
                    name,
                    executable: entry.executable,
                    exists: true,
                    sha256_ok: false,
                    detail: "⚠ El binario cambió en disco (SHA-256 no coincide).".to_string(),
                });
            }
            Err(e) => {
                out.push(SidecarHealthEntry {
                    name,
                    executable: entry.executable,
                    exists: true,
                    sha256_ok: false,
                    detail: e.message,
                });
            }
        }
    }
    out
}

#[derive(Debug, Deserialize)]
struct SidecarCallParams {
    sidecar: String,
    method: String,
    #[serde(default)]
    params: Value,
    #[serde(default)]
    timeout_ms: Option<u64>,
}

/// Executes a single NDJSON JSON-RPC 2.0 call over `stdio` against an explicitly classified
/// (`trusted_signed` or `sandboxed`) and SHA-256-verified sidecar binary (SPEC.md Apéndice A — Fase 3).
pub async fn dispatch(
    paths: AppPaths,
    scope: Option<SidecarScope>,
    method: &str,
    params: Value,
    cancel: CancellationToken,
) -> HostResult<Value> {
    let scope = scope.ok_or_else(|| {
        HostError::permission_denied("El módulo no tiene permisos [permissions.sidecar].")
    })?;

    if method != "call" {
        return Err(HostError::not_found(format!(
            "Método desconocido en native.sidecar: '{method}'."
        )));
    }

    let p: SidecarCallParams = serde_json::from_value(params)
        .map_err(|_| HostError::invalid_params("Parámetros inválidos para sidecar.call."))?;

    if !scope.allowed_sidecars.contains(&p.sidecar) {
        return Err(HostError::permission_denied(format!(
            "El sidecar '{}' no está autorizado en [permissions.sidecar].allowed_sidecars.",
            p.sidecar
        )));
    }

    let registry = SidecarRegistry::load(&paths.sidecars_registry_path());
    let entry = registry.sidecars.get(&p.sidecar).ok_or_else(|| {
        HostError::not_found(format!(
            "El sidecar '{}' no está registrado en config/sidecars.json.",
            p.sidecar
        ))
    })?;

    if entry.trust_level != scope.trust_level {
        return Err(HostError::permission_denied(format!(
            "Nivel de confianza del sidecar '{}' no coincide con el manifiesto.",
            p.sidecar
        )));
    }

    // Verify executable SHA-256 before spawning
    let actual_hash = sha256_file_hex(Path::new(&entry.executable))?;
    if !actual_hash.eq_ignore_ascii_case(entry.sha256.trim()) {
        return Err(HostError::permission_denied(format!(
            "Verificación SHA-256 fallida para el sidecar '{}'. Ejecución bloqueada.",
            p.sidecar
        )));
    }

    let timeout_ms = p
        .timeout_ms
        .unwrap_or(DEFAULT_SIDECAR_TIMEOUT_MS)
        .clamp(500, MAX_SIDECAR_TIMEOUT_MS);

    let mut cmd = Command::new(&entry.executable);
    cmd.args(&entry.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    let mut child = cmd
        .spawn()
        .map_err(|_| HostError::backend("No se pudo iniciar el proceso sidecar."))?;

    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| HostError::backend("No se pudo abrir stdin del sidecar."))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| HostError::backend("No se pudo abrir stdout del sidecar."))?;

    let rpc_req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": p.method,
        "params": p.params,
    });
    let mut req_line = serde_json::to_vec(&rpc_req)
        .map_err(|_| HostError::invalid_params("No se pudo serializar petición JSON-RPC 2.0."))?;
    req_line.push(b'\n');

    let io_fut = async {
        stdin
            .write_all(&req_line)
            .await
            .map_err(|_| HostError::backend("Error al escribir petición en stdin del sidecar."))?;
        stdin
            .flush()
            .await
            .map_err(|_| HostError::backend("Error al vaciar stdin del sidecar."))?;
        drop(stdin);

        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let n = reader
            .read_line(&mut line)
            .await
            .map_err(|_| HostError::backend("Error al leer respuesta NDJSON del sidecar."))?;
        if n == 0 {
            return Err(HostError::backend(
                "El sidecar cerró stdout sin devolver una respuesta JSON-RPC 2.0.",
            ));
        }
        if line.len() > MAX_SIDECAR_RESPONSE_BYTES {
            return Err(HostError::quota_exceeded(
                "La respuesta del sidecar superó el límite de 2 MB.",
            ));
        }

        let resp: Value = serde_json::from_str(line.trim()).map_err(|_| {
            HostError::backend("La respuesta del sidecar no es JSON-RPC 2.0 válido.")
        })?;
        if resp.get("jsonrpc").and_then(|v| v.as_str()) != Some("2.0") {
            return Err(HostError::backend(
                "Respuesta del sidecar sin cabecera jsonrpc='2.0'.",
            ));
        }
        if let Some(err) = resp.get("error") {
            let msg = err
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("Error reportado por el sidecar.");
            return Err(HostError::backend(msg));
        }
        Ok(json!({ "result": resp.get("result").cloned().unwrap_or(Value::Null) }))
    };

    let result = tokio::select! {
        _ = cancel.cancelled() => {
            let _ = child.kill().await;
            Err(HostError::cancelled())
        }
        res = tokio::time::timeout(Duration::from_millis(timeout_ms), io_fut) => {
            match res {
                Err(_) => {
                    let _ = child.kill().await;
                    Err(HostError::timeout("El proceso sidecar excedió el tiempo límite."))
                }
                Ok(inner) => inner,
            }
        }
    };

    let _ = child.kill().await;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[tokio::test]
    async fn executes_sha256_verified_ndjson_jsonrpc_sidecar_and_rejects_tamper() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        // Locate Python executable cross-platform (Linux, macOS, Windows) to run a tiny JSON-RPC 2.0 echo script
        let py_bin = ["python3", "python"]
            .into_iter()
            .find_map(|cmd| {
                std::process::Command::new(cmd)
                    .args(["-c", "import sys; print(sys.executable)"])
                    .output()
                    .ok()
                    .filter(|o| o.status.success())
                    .and_then(|o| {
                        let p = String::from_utf8_lossy(&o.stdout).trim().to_string();
                        if !p.is_empty() && Path::new(&p).is_file() {
                            Some(p)
                        } else {
                            None
                        }
                    })
            })
            .expect("python3/python required for sidecar unit test");

        let script = dir.path().join("echo_rpc.py");
        fs::write(
            &script,
            "import sys, json\nreq = json.loads(sys.stdin.readline())\nprint(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':{'echo': req['method'], 'val': req['params'].get('x', 0) * 2}}))\n",
        )
        .unwrap();

        let py_hash = sha256_file_hex(Path::new(&py_bin)).unwrap();
        let mut reg = SidecarRegistry::default();
        reg.sidecars.insert(
            "calc-helper".into(),
            SidecarRegistryEntry {
                name: "calc-helper".into(),
                executable: py_bin,
                args: vec![script.to_string_lossy().to_string()],
                sha256: py_hash,
                trust_level: SidecarTrustLevel::Sandboxed,
                description: "Helper de prueba".into(),
            },
        );
        reg.save(&paths.sidecars_registry_path()).unwrap();

        let scope = SidecarScope {
            allowed_sidecars: vec!["calc-helper".into()],
            trust_level: SidecarTrustLevel::Sandboxed,
        };

        let ok = dispatch(
            paths.clone(),
            Some(scope.clone()),
            "call",
            json!({"sidecar": "calc-helper", "method": "double", "params": {"x": 21}}),
            CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(ok["result"]["echo"], "double");
        assert_eq!(ok["result"]["val"], 42);

        // Tampered SHA-256 rejected
        reg.sidecars.get_mut("calc-helper").unwrap().sha256 = "0".repeat(64);
        reg.save(&paths.sidecars_registry_path()).unwrap();

        let err = dispatch(
            paths,
            Some(scope),
            "call",
            json!({"sidecar": "calc-helper", "method": "double", "params": {"x": 21}}),
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, crate::error::E_PERMISSION_DENIED);
    }

    #[tokio::test]
    async fn validates_sidecar_scopes_health_checks_trust_mismatch_and_ping_errors() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        // Missing scope denied
        let no_scope = dispatch(
            paths.clone(),
            None,
            "call",
            json!({"sidecar": "x", "method": "ping"}),
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(no_scope.code, crate::error::E_PERMISSION_DENIED);

        let scope = SidecarScope {
            allowed_sidecars: vec!["tool-a".into()],
            trust_level: SidecarTrustLevel::Sandboxed,
        };

        // Unknown method -> E_NOT_FOUND
        let bad_method = dispatch(
            paths.clone(),
            Some(scope.clone()),
            "stream",
            json!({"sidecar": "tool-a", "method": "ping"}),
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(bad_method.code, crate::error::E_NOT_FOUND);

        // Unlisted sidecar -> E_PERMISSION_DENIED
        let unlisted = dispatch(
            paths.clone(),
            Some(scope.clone()),
            "call",
            json!({"sidecar": "tool-other", "method": "ping"}),
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(unlisted.code, crate::error::E_PERMISSION_DENIED);

        // Missing in registry -> E_NOT_FOUND
        let missing_reg = dispatch(
            paths.clone(),
            Some(scope.clone()),
            "call",
            json!({"sidecar": "tool-a", "method": "ping"}),
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(missing_reg.code, crate::error::E_NOT_FOUND);

        // ping_registered_sidecar fails with E_NOT_FOUND when unregistered
        let missing_ping = ping_registered_sidecar(&paths, "nope").await.unwrap_err();
        assert_eq!(missing_ping.code, crate::error::E_NOT_FOUND);

        // Register 3 binaries: valid, tampered, missing -> check_registered_sidecars_health reports all 3 states
        let bin_ok = dir.path().join("ok.bin");
        let bin_tampered = dir.path().join("tampered.bin");
        fs::write(&bin_ok, b"binary-v1").unwrap();
        fs::write(&bin_tampered, b"binary-v2").unwrap();
        let ok_hash = sha256_file_hex(&bin_ok).unwrap();

        let mut reg = SidecarRegistry::default();
        reg.sidecars.insert(
            "tool-a".into(),
            SidecarRegistryEntry {
                name: "tool-a".into(),
                executable: bin_ok.to_string_lossy().to_string(),
                args: vec![],
                sha256: ok_hash,
                trust_level: SidecarTrustLevel::TrustedSigned, // mismatches Sandboxed scope
                description: "Signed".into(),
            },
        );
        reg.sidecars.insert(
            "tool-tampered".into(),
            SidecarRegistryEntry {
                name: "tool-tampered".into(),
                executable: bin_tampered.to_string_lossy().to_string(),
                args: vec![],
                sha256: "f".repeat(64),
                trust_level: SidecarTrustLevel::Sandboxed,
                description: "Tampered".into(),
            },
        );
        reg.sidecars.insert(
            "tool-missing".into(),
            SidecarRegistryEntry {
                name: "tool-missing".into(),
                executable: dir.path().join("missing.bin").to_string_lossy().to_string(),
                args: vec![],
                sha256: "0".repeat(64),
                trust_level: SidecarTrustLevel::Sandboxed,
                description: "Missing".into(),
            },
        );
        reg.save(&paths.sidecars_registry_path()).unwrap();

        // Trust level mismatch rejected
        let trust_err = dispatch(
            paths.clone(),
            Some(scope),
            "call",
            json!({"sidecar": "tool-a", "method": "ping"}),
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(trust_err.code, crate::error::E_PERMISSION_DENIED);

        let health = check_registered_sidecars_health(&paths);
        assert_eq!(health.len(), 3);
        let h_ok = health.iter().find(|h| h.name == "tool-a").unwrap();
        assert!(h_ok.exists && h_ok.sha256_ok);
        let h_tamp = health.iter().find(|h| h.name == "tool-tampered").unwrap();
        assert!(h_tamp.exists && !h_tamp.sha256_ok);
        let h_miss = health.iter().find(|h| h.name == "tool-missing").unwrap();
        assert!(!h_miss.exists && !h_miss.sha256_ok);
    }
}
