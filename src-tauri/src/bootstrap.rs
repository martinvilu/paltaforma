use crate::config::AppPaths;
use crate::error::{HostError, HostResult, E_OFFLINE, E_SSRF_BLOCKED, E_UNSUPPORTED_SCHEME};
use crate::plugins::net::is_blocked_ip;
use futures_util::StreamExt;
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;
use std::time::Duration;
use tokio_util::sync::CancellationToken;
use url::Url;

const EMBEDDED_RUNTIME_LOCK: &str = include_str!("../runtime-lock.json");

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct RuntimeArtifact {
    pub id: String,
    pub kind: String,
    pub relative_path: String,
    pub url: String,
    pub size_bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct RuntimeLock {
    pub schema_version: u32,
    pub pyodide_version: String,
    pub python_api: String,
    pub artifacts: Vec<RuntimeArtifact>,
    pub allowed_packages: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BootstrapStatus {
    pub ready: bool,
    pub pyodide_version: String,
    pub total_artifacts: usize,
    pub missing_artifacts: Vec<String>,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct BootstrapProgress {
    pub artifact_id: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub completed_count: usize,
    pub total_count: usize,
}

impl RuntimeLock {
    pub fn embedded() -> HostResult<Self> {
        serde_json::from_str(EMBEDDED_RUNTIME_LOCK)
            .map_err(|_| HostError::backend("runtime-lock.json embebido es inválido."))
    }

    pub fn allowed_packages_set(&self) -> HashSet<String> {
        self.allowed_packages
            .iter()
            .map(|p| p.to_ascii_lowercase().replace('_', "-"))
            .collect()
    }
}

fn sha256_file_hex(path: &Path) -> std::io::Result<String> {
    let mut f = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

/// Checks if every pinned artifact in `runtime-lock.json` is already present with matching SHA-256.
pub fn check_bootstrap_status(paths: &AppPaths, lock: &RuntimeLock) -> BootstrapStatus {
    let mut missing = Vec::new();
    let mut total_bytes = 0u64;

    for art in &lock.artifacts {
        total_bytes += art.size_bytes;
        let dest = paths.runtime_dir().join(&art.relative_path);
        let ok = dest.exists()
            && sha256_file_hex(&dest)
                .ok()
                .is_some_and(|h| h.eq_ignore_ascii_case(&art.sha256));
        if !ok {
            missing.push(art.id.clone());
        }
    }

    BootstrapStatus {
        ready: missing.is_empty(),
        pyodide_version: lock.pyodide_version.clone(),
        total_artifacts: lock.artifacts.len(),
        missing_artifacts: missing,
        total_bytes,
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct RuntimeArtifactCheck {
    pub id: String,
    pub relative_path: String,
    pub status: String, // "ok" | "missing" | "corrupted"
    pub expected_sha256: String,
    pub actual_sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RuntimeIntegrityReport {
    pub pyodide_version: String,
    pub all_ok: bool,
    pub ok_count: usize,
    pub missing_count: usize,
    pub corrupted_count: usize,
    pub artifacts: Vec<RuntimeArtifactCheck>,
}

/// Fase 5 #245: On-demand SHA-256 verification of all pinned Pyodide runtime artifacts.
/// Optionally removes corrupted files so the user can repair only damaged files in 1 click.
pub fn verify_runtime_integrity(
    paths: &AppPaths,
    lock: &RuntimeLock,
    purge_corrupted: bool,
) -> RuntimeIntegrityReport {
    let mut artifacts = Vec::with_capacity(lock.artifacts.len());
    let mut ok_count = 0usize;
    let mut missing_count = 0usize;
    let mut corrupted_count = 0usize;

    for art in &lock.artifacts {
        let dest = paths.runtime_dir().join(&art.relative_path);
        if !dest.exists() {
            missing_count += 1;
            artifacts.push(RuntimeArtifactCheck {
                id: art.id.clone(),
                relative_path: art.relative_path.clone(),
                status: "missing".to_string(),
                expected_sha256: art.sha256.clone(),
                actual_sha256: None,
            });
            continue;
        }
        match sha256_file_hex(&dest) {
            Ok(actual) if actual.eq_ignore_ascii_case(&art.sha256) => {
                ok_count += 1;
                artifacts.push(RuntimeArtifactCheck {
                    id: art.id.clone(),
                    relative_path: art.relative_path.clone(),
                    status: "ok".to_string(),
                    expected_sha256: art.sha256.clone(),
                    actual_sha256: Some(actual),
                });
            }
            Ok(actual) => {
                corrupted_count += 1;
                if purge_corrupted {
                    let _ = fs::remove_file(&dest);
                }
                artifacts.push(RuntimeArtifactCheck {
                    id: art.id.clone(),
                    relative_path: art.relative_path.clone(),
                    status: "corrupted".to_string(),
                    expected_sha256: art.sha256.clone(),
                    actual_sha256: Some(actual),
                });
            }
            Err(_) => {
                corrupted_count += 1;
                artifacts.push(RuntimeArtifactCheck {
                    id: art.id.clone(),
                    relative_path: art.relative_path.clone(),
                    status: "corrupted".to_string(),
                    expected_sha256: art.sha256.clone(),
                    actual_sha256: None,
                });
            }
        }
    }

    RuntimeIntegrityReport {
        pyodide_version: lock.pyodide_version.clone(),
        all_ok: missing_count == 0 && corrupted_count == 0,
        ok_count,
        missing_count,
        corrupted_count,
        artifacts,
    }
}

/// Rewrites the default `cdn.jsdelivr.net/pyodide/...` URL when the user configures a custom mirror (QoL #88).
pub fn resolve_artifact_url(default_url: &str, mirror_base_url: Option<&str>) -> String {
    let Some(mirror) = mirror_base_url.map(str::trim).filter(|s| !s.is_empty()) else {
        return default_url.to_string();
    };
    let clean_mirror = mirror.trim_end_matches('/');
    if let Some(idx) = default_url.find("/pyodide/") {
        return format!("{clean_mirror}{}", &default_url[idx..]);
    }
    if let Some(file_name) = default_url.rsplit('/').next() {
        return format!("{clean_mirror}/{file_name}");
    }
    default_url.to_string()
}

/// One-time bootstrap downloader (SPEC.md §2.2 & QoL #87/#88):
/// Downloads only missing/corrupted artifacts over HTTPS (resuming automatically from verified ones),
/// supports an optional configurable mirror URL, verifies streaming SHA-256, and moves atomically into `runtime/`.
pub async fn run_bootstrap<F>(
    paths: &AppPaths,
    lock: &RuntimeLock,
    mirror_base_url: Option<&str>,
    cancel: CancellationToken,
    mut on_progress: F,
) -> HostResult<BootstrapStatus>
where
    F: FnMut(BootstrapProgress),
{
    paths.ensure_base_dirs()?;
    let total_count = lock.artifacts.len();
    let total_bytes: u64 = lock.artifacts.iter().map(|a| a.size_bytes).sum();
    let mut completed_bytes: u64 = 0;

    for (idx, art) in lock.artifacts.iter().enumerate() {
        if cancel.is_cancelled() {
            return Err(HostError::cancelled());
        }
        let dest = paths.runtime_dir().join(&art.relative_path);
        if dest.exists()
            && sha256_file_hex(&dest)
                .ok()
                .is_some_and(|h| h.eq_ignore_ascii_case(&art.sha256))
        {
            completed_bytes += art.size_bytes;
            on_progress(BootstrapProgress {
                artifact_id: art.id.clone(),
                downloaded_bytes: completed_bytes,
                total_bytes,
                completed_count: idx + 1,
                total_count,
            });
            continue;
        }

        let target_url = resolve_artifact_url(&art.url, mirror_base_url);
        let url = Url::parse(&target_url).map_err(|_| {
            HostError::backend("URL inválida en runtime-lock.json o espejo configurado.")
        })?;
        let is_custom_mirror = mirror_base_url
            .map(str::trim)
            .is_some_and(|m| !m.is_empty());
        if url.scheme() != "https" && !(is_custom_mirror && url.scheme() == "http") {
            return Err(HostError::new(
                E_UNSUPPORTED_SCHEME,
                "El bootstrap solo permite descargas HTTPS (o espejo local configurado).",
                false,
            ));
        }
        let host = url
            .host_str()
            .ok_or_else(|| HostError::backend("URL sin host en runtime-lock.json."))?;
        let port = url.port_or_known_default().unwrap_or(443);

        let addrs: Vec<_> = tokio::net::lookup_host((host, port))
            .await
            .map_err(|_| {
                HostError::new(
                    E_OFFLINE,
                    "Sin conexión para completar la descarga inicial de Pyodide. Verificá tu conexión y reintentá.",
                    true,
                )
            })?
            .collect();
        if addrs.is_empty() {
            return Err(HostError::new(
                E_OFFLINE,
                "DNS sin resultados en bootstrap.",
                true,
            ));
        }
        for addr in &addrs {
            if crate::plugins::net::is_always_blocked_ip(addr.ip())
                || (!is_custom_mirror && is_blocked_ip(addr.ip()))
            {
                return Err(HostError::new(
                    E_SSRF_BLOCKED,
                    "Descarga inicial bloqueada por política anti-SSRF.",
                    false,
                ));
            }
        }

        let client = reqwest::Client::builder()
            .min_tls_version(reqwest::tls::Version::TLS_1_2)
            .https_only(!is_custom_mirror)
            .redirect(Policy::limited(3))
            .timeout(Duration::from_secs(120))
            .resolve(host, addrs[0])
            .build()
            .map_err(|_| HostError::backend("No se pudo crear cliente HTTPS para bootstrap."))?;

        let resp = tokio::select! {
            _ = cancel.cancelled() => return Err(HostError::cancelled()),
            r = client.get(url).send() => r.map_err(|_| {
                HostError::new(
                    E_OFFLINE,
                    "Error de red al descargar el entorno inicial. Reintentá más tarde.",
                    true,
                )
            })?,
        };

        if !resp.status().is_success() {
            return Err(HostError::backend(format!(
                "El servidor de bootstrap devolvió HTTP {} para '{}'.",
                resp.status().as_u16(),
                art.id
            )));
        }

        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)
                .map_err(|_| HostError::backend("No se pudo crear directorio runtime."))?;
        }
        let tmp_path = dest.with_extension("download.tmp");
        let _ = fs::remove_file(&tmp_path);

        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .map_err(|_| HostError::backend("No se pudo crear archivo temporal de bootstrap."))?;

        let mut hasher = Sha256::new();
        let mut art_downloaded = 0u64;
        let mut stream = resp.bytes_stream();

        while let Some(chunk_res) = tokio::select! {
            _ = cancel.cancelled() => {
                drop(file);
                let _ = fs::remove_file(&tmp_path);
                return Err(HostError::cancelled());
            }
            c = stream.next() => c,
        } {
            let chunk = match chunk_res {
                Ok(c) => c,
                Err(_) => {
                    drop(file);
                    let _ = fs::remove_file(&tmp_path);
                    return Err(HostError::new(
                        E_OFFLINE,
                        "Se interrumpió la descarga inicial. Reintentá.",
                        true,
                    ));
                }
            };
            if file.write_all(&chunk).is_err() {
                drop(file);
                let _ = fs::remove_file(&tmp_path);
                return Err(HostError::backend(
                    "Error de escritura en disco durante bootstrap.",
                ));
            }
            hasher.update(&chunk);
            art_downloaded += chunk.len() as u64;
            on_progress(BootstrapProgress {
                artifact_id: art.id.clone(),
                downloaded_bytes: completed_bytes + art_downloaded,
                total_bytes,
                completed_count: idx,
                total_count,
            });
        }

        if file.sync_all().is_err() {
            drop(file);
            let _ = fs::remove_file(&tmp_path);
            return Err(HostError::backend(
                "Error al sincronizar archivo de bootstrap.",
            ));
        }
        drop(file);

        let digest = hex::encode(hasher.finalize());
        if !digest.eq_ignore_ascii_case(&art.sha256) {
            let _ = fs::remove_file(&tmp_path);
            return Err(HostError::backend(format!(
                "Falló la verificación SHA-256 de '{}'. Archivo temporal eliminado.",
                art.id
            )));
        }

        if fs::rename(&tmp_path, &dest).is_err() {
            let _ = fs::remove_file(&tmp_path);
            return Err(HostError::backend(
                "No se pudo mover el artefacto verificado.",
            ));
        }

        completed_bytes += art.size_bytes;
        on_progress(BootstrapProgress {
            artifact_id: art.id.clone(),
            downloaded_bytes: completed_bytes,
            total_bytes,
            completed_count: idx + 1,
            total_count,
        });
    }

    Ok(check_bootstrap_status(paths, lock))
}

/// Fase 7 #331: Exports all SHA-256 verified Pyodide runtime artifacts to an offline folder (e.g. USB stick).
pub fn export_offline_pyodide_bundle(
    paths: &AppPaths,
    lock: &RuntimeLock,
    dest_dir: &Path,
) -> HostResult<serde_json::Value> {
    let report = verify_runtime_integrity(paths, lock, false);
    if !report.all_ok {
        return Err(HostError::invalid_params(format!(
            "El entorno local tiene {} faltante(s) y {} dañado(s); reparalo antes de exportarlo.",
            report.missing_count, report.corrupted_count
        )));
    }
    fs::create_dir_all(dest_dir).map_err(|_| {
        HostError::backend("No se pudo crear la carpeta destino del paquete offline.")
    })?;
    let mut copied_files = 0usize;
    let mut copied_bytes = 0u64;
    for art in &lock.artifacts {
        let src = paths.runtime_dir().join(&art.relative_path);
        let dst = dest_dir.join(&art.relative_path);
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent).map_err(|_| {
                HostError::backend("No se pudo crear subcarpeta del paquete offline.")
            })?;
        }
        let n = fs::copy(&src, &dst)
            .map_err(|_| HostError::backend("No se pudo copiar artefacto Pyodide al destino."))?;
        copied_files += 1;
        copied_bytes += n;
    }
    let lock_bytes = serde_json::to_vec_pretty(lock)
        .map_err(|_| HostError::backend("No se pudo serializar runtime-lock.json."))?;
    crate::plugins::write_file_atomic(&dest_dir.join("runtime-lock.json"), &lock_bytes)?;
    Ok(serde_json::json!({
        "exported": true,
        "files": copied_files,
        "bytes": copied_bytes,
    }))
}

/// Fase 7 #332: Imports Pyodide artifacts from a local offline folder/USB stick verifying every SHA-256.
pub fn import_offline_pyodide_bundle(
    paths: &AppPaths,
    lock: &RuntimeLock,
    src_dir: &Path,
) -> HostResult<BootstrapStatus> {
    paths.ensure_base_dirs()?;
    for art in &lock.artifacts {
        let candidate = src_dir.join(&art.relative_path);
        if !candidate.is_file() {
            return Err(HostError::not_found(format!(
                "Falta el archivo '{}' en la carpeta del paquete offline.",
                art.relative_path
            )));
        }
        let actual = sha256_file_hex(&candidate).map_err(|_| {
            HostError::backend("No se pudo calcular SHA-256 del artefacto offline.")
        })?;
        if !actual.eq_ignore_ascii_case(&art.sha256) {
            return Err(HostError::permission_denied(format!(
                "SHA-256 inválido para '{}' en la carpeta offline (esperado {}, recibido {}).",
                art.relative_path,
                &art.sha256[..12.min(art.sha256.len())],
                &actual[..12.min(actual.len())]
            )));
        }
        let dest = paths.runtime_dir().join(&art.relative_path);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)
                .map_err(|_| HostError::backend("No se pudo preparar directorio runtime/."))?;
        }
        let bytes = fs::read(&candidate)
            .map_err(|_| HostError::backend("No se pudo leer artefacto offline."))?;
        crate::plugins::write_file_atomic(&dest, &bytes)?;
    }
    Ok(check_bootstrap_status(paths, lock))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn detects_missing_and_ready_runtime_artifacts() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        let payload = b"hello pyodide";
        let expected_sha = hex::encode(Sha256::digest(payload));
        let lock = RuntimeLock {
            schema_version: 1,
            pyodide_version: "0.27.5".into(),
            python_api: "3.12".into(),
            artifacts: vec![RuntimeArtifact {
                id: "test-art".into(),
                kind: "pyodide".into(),
                relative_path: "pyodide/test.js".into(),
                url: "https://example.com/test.js".into(),
                size_bytes: payload.len() as u64,
                sha256: expected_sha,
            }],
            allowed_packages: vec!["pydantic".into()],
        };

        let s1 = check_bootstrap_status(&paths, &lock);
        assert!(!s1.ready);
        assert_eq!(s1.missing_artifacts, vec!["test-art"]);

        fs::write(paths.pyodide_dir().join("test.js"), payload).unwrap();
        let s2 = check_bootstrap_status(&paths, &lock);
        assert!(s2.ready);

        // Tampered file fails SHA-256 check
        fs::write(paths.pyodide_dir().join("test.js"), b"tampered").unwrap();
        let s3 = check_bootstrap_status(&paths, &lock);
        assert!(!s3.ready);
    }

    #[tokio::test]
    async fn resumes_partial_bootstrap_skipping_verified_artifacts_and_rewrites_mirror_url() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        let a1 = b"artifact-one";
        let a2 = b"artifact-two";
        let lock = RuntimeLock {
            schema_version: 1,
            pyodide_version: "0.27.5".into(),
            python_api: "3.12".into(),
            artifacts: vec![
                RuntimeArtifact {
                    id: "art-1".into(),
                    kind: "pyodide".into(),
                    relative_path: "pyodide/a1.js".into(),
                    url: "https://cdn.jsdelivr.net/pyodide/v0.27.5/full/a1.js".into(),
                    size_bytes: a1.len() as u64,
                    sha256: hex::encode(Sha256::digest(a1)),
                },
                RuntimeArtifact {
                    id: "art-2".into(),
                    kind: "pyodide".into(),
                    relative_path: "pyodide/a2.js".into(),
                    url: "https://cdn.jsdelivr.net/pyodide/v0.27.5/full/a2.js".into(),
                    size_bytes: a2.len() as u64,
                    sha256: hex::encode(Sha256::digest(a2)),
                },
            ],
            allowed_packages: vec![],
        };

        // Pre-populate both verified artifacts so run_bootstrap resumes/completes offline without network
        fs::write(paths.pyodide_dir().join("a1.js"), a1).unwrap();
        fs::write(paths.pyodide_dir().join("a2.js"), a2).unwrap();
        let mut seen = Vec::new();
        let st = run_bootstrap(&paths, &lock, None, CancellationToken::new(), |p| {
            seen.push(p.artifact_id);
        })
        .await
        .unwrap();
        assert!(st.ready);
        assert_eq!(seen, vec!["art-1", "art-2"]);

        // Mirror rewrite check (#88)
        assert_eq!(
            resolve_artifact_url(
                "https://cdn.jsdelivr.net/pyodide/v0.27.5/full/pyodide.js",
                Some("https://mirror.miempresa.ar/static/")
            ),
            "https://mirror.miempresa.ar/static/pyodide/v0.27.5/full/pyodide.js"
        );

        // Fase 5 #245: On-demand runtime integrity verification detects tampered artifact & purges on request
        let ok_rep = verify_runtime_integrity(&paths, &lock, false);
        assert!(ok_rep.all_ok);
        assert_eq!(ok_rep.ok_count, 2);

        fs::write(paths.pyodide_dir().join("a2.js"), b"CORRUPT").unwrap();
        let bad_rep = verify_runtime_integrity(&paths, &lock, true);
        assert!(!bad_rep.all_ok);
        assert_eq!(bad_rep.corrupted_count, 1);
        assert!(!paths.pyodide_dir().join("a2.js").exists());

        // Fase 7 #331 & #332: Export verified offline Pyodide bundle and import into a fresh host offline
        fs::write(paths.pyodide_dir().join("a2.js"), a2).unwrap();
        let usb_dir = dir.path().join("usb-bundle");
        let exp = export_offline_pyodide_bundle(&paths, &lock, &usb_dir).unwrap();
        assert_eq!(exp["files"], 2);

        let fresh_dir = tempdir().unwrap();
        let fresh_paths = AppPaths::new(fresh_dir.path().to_path_buf());
        let imp = import_offline_pyodide_bundle(&fresh_paths, &lock, &usb_dir).unwrap();
        assert!(imp.ready);

        // Tampered offline file must be rejected by SHA-256 check
        fs::write(usb_dir.join("pyodide/a1.js"), b"TAMPERED").unwrap();
        assert!(import_offline_pyodide_bundle(&fresh_paths, &lock, &usb_dir).is_err());
    }
}
