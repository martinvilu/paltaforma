use crate::broker::CapabilityBroker;
use crate::config::AppPaths;
use http::header::{CONTENT_SECURITY_POLICY, CONTENT_TYPE};
use http::{Response, StatusCode};
use std::fs;
use std::path::{Component, Path, PathBuf};

/// Worker HTTP Content-Security-Policy header per SPEC.md §3.2.
pub const WORKER_CSP_HEADER: &str = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' http://paltaforma-rt.localhost paltaforma-rt://localhost; connect-src 'self' http://paltaforma-rt.localhost paltaforma-rt://localhost; object-src 'none';";

fn safe_relative(raw: &str) -> Option<PathBuf> {
    let decoded = raw.trim_start_matches('/');
    if decoded.is_empty() || decoded.contains('\\') {
        return None;
    }
    let mut out = PathBuf::new();
    for c in Path::new(decoded).components() {
        match c {
            Component::Normal(seg) => out.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    Some(out)
}

fn mime_for_path(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "wasm" => "application/wasm",
        "json" => "application/json; charset=utf-8",
        "py" => "text/x-python; charset=utf-8",
        "zip" | "whl" => "application/zip",
        "png" => "image/png",
        _ => "application/octet-stream",
    }
}

fn respond_error(status: StatusCode, msg: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(CONTENT_SECURITY_POLICY, WORKER_CSP_HEADER)
        .body(msg.as_bytes().to_vec())
        .unwrap_or_else(|_| Response::new(msg.as_bytes().to_vec()))
}

/// Resolves and reads a runtime asset path with strict canonical containment.
/// Used by both the `paltaforma-rt://` custom scheme and the `read_runtime_asset` IPC bridge.
pub fn read_runtime_bytes(
    paths: &AppPaths,
    broker: &CapabilityBroker,
    uri_path: &str,
) -> Result<(Vec<u8>, &'static str), (StatusCode, &'static str)> {
    let trimmed = uri_path.trim_start_matches('/');
    let resolved: Option<(PathBuf, PathBuf)> = if let Some(rel) = trimmed.strip_prefix("pyodide/") {
        safe_relative(rel).map(|r| {
            let direct = paths.pyodide_dir().join(&r);
            if !direct.exists() && r.extension().and_then(|e| e.to_str()) == Some("whl") {
                (paths.wheels_cache_dir(), paths.wheels_cache_dir().join(r))
            } else {
                (paths.pyodide_dir(), direct)
            }
        })
    } else if let Some(rel) = trimmed.strip_prefix("wheels/") {
        safe_relative(rel).map(|r| (paths.wheels_cache_dir(), paths.wheels_cache_dir().join(r)))
    } else if let Some(rest) = trimmed.strip_prefix("inst/") {
        let mut parts = rest.splitn(2, '/');
        let prefix = parts.next().unwrap_or("");
        let rel = parts.next().unwrap_or("");
        if let (Some(inst), Some(clean_rel)) = (broker.resolve_prefix(prefix), safe_relative(rel)) {
            let base = paths.module_version_dir(&inst.module_id, &inst.version);
            Some((base.clone(), base.join(clean_rel)))
        } else {
            return Err((StatusCode::FORBIDDEN, "Prefijo de instancia inválido."));
        }
    } else {
        None
    };

    let Some((base_dir, file_path)) = resolved else {
        return Err((StatusCode::NOT_FOUND, "Recurso no encontrado."));
    };

    let Ok(canon_base) = fs::canonicalize(&base_dir) else {
        return Err((StatusCode::NOT_FOUND, "Directorio base no encontrado."));
    };
    let Ok(canon_file) = fs::canonicalize(&file_path) else {
        return Err((StatusCode::NOT_FOUND, "Archivo no encontrado."));
    };
    if !canon_file.starts_with(&canon_base) || !canon_file.is_file() {
        return Err((
            StatusCode::FORBIDDEN,
            "Acceso fuera del directorio permitido.",
        ));
    }

    let mime = mime_for_path(&canon_file);
    match fs::read(&canon_file) {
        Ok(bytes) => Ok((bytes, mime)),
        Err(_) => Err((StatusCode::INTERNAL_SERVER_ERROR, "Error de lectura.")),
    }
}

/// Resolves `paltaforma-rt://` requests with session-isolated `/inst/<ephemeral_prefix>/` paths (SPEC.md §3.2).
pub fn handle_runtime_request(
    paths: &AppPaths,
    broker: &CapabilityBroker,
    uri_path: &str,
) -> Response<Vec<u8>> {
    match read_runtime_bytes(paths, broker, uri_path) {
        Ok((bytes, mime)) => Response::builder()
            .status(StatusCode::OK)
            .header(CONTENT_TYPE, mime)
            .header(CONTENT_SECURITY_POLICY, WORKER_CSP_HEADER)
            .header("Access-Control-Allow-Origin", "*")
            .body(bytes)
            .unwrap_or_else(|_| {
                respond_error(StatusCode::INTERNAL_SERVER_ERROR, "Respuesta inválida.")
            }),
        Err((status, msg)) => respond_error(status, msg),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{
        default_profiles_map, GrantedScopes, InstalledModuleRecord, PermissionsStore,
    };
    use crate::error::HostResult;
    use crate::plugins::host::NoopUiSink;
    use crate::plugins::DialogProvider;
    use std::sync::Arc;
    use tempfile::tempdir;

    struct NoopDialogs;
    impl DialogProvider for NoopDialogs {
        fn pick_open(
            &self,
            _: Option<&str>,
            _: &[String],
            _: bool,
        ) -> HostResult<Option<Vec<PathBuf>>> {
            Ok(None)
        }
        fn pick_save(&self, _: Option<&str>, _: &str, _: &[String]) -> HostResult<Option<PathBuf>> {
            Ok(None)
        }
    }

    #[test]
    fn isolates_module_files_by_ephemeral_prefix_and_emits_worker_csp() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        let ver_dir = paths.module_version_dir("org.test.a", "1.0.0");
        fs::create_dir_all(&ver_dir).unwrap();
        fs::write(ver_dir.join("main.py"), b"print('ok')").unwrap();

        let mut store = PermissionsStore::default();
        store.modules.insert(
            "org.test.a".into(),
            InstalledModuleRecord {
                module_id: "org.test.a".into(),
                name: "A".into(),
                summary: "A".into(),
                category: None,
                keywords: vec![],
                version: "1.0.0".into(),
                entry: "main.py".into(),
                ui_mode: "declarative".into(),
                iframe_entry: None,
                icon: None,
                dependencies: vec![],
                supports_profiles: true,
                profiles: default_profiles_map(),
                installed_at: "2026-12-23T00:00:00Z".into(),
                granted_scopes: GrantedScopes::default(),
                exchange_feeds: Default::default(),
            },
        );
        store.save(&paths.permissions_path()).unwrap();

        let broker =
            CapabilityBroker::new(paths.clone(), Arc::new(NoopDialogs), Arc::new(NoopUiSink));
        let launch = broker.launch_instance("org.test.a", None, false).unwrap();

        let ok = handle_runtime_request(
            &paths,
            &broker,
            &format!("/inst/{}/main.py", launch.ephemeral_prefix),
        );
        assert_eq!(ok.status(), StatusCode::OK);
        assert_eq!(ok.body(), b"print('ok')");
        assert_eq!(
            ok.headers().get(CONTENT_SECURITY_POLICY).unwrap(),
            WORKER_CSP_HEADER
        );

        let wrong_prefix = handle_runtime_request(&paths, &broker, "/inst/wrong/main.py");
        assert_eq!(wrong_prefix.status(), StatusCode::FORBIDDEN);

        let traversal = handle_runtime_request(
            &paths,
            &broker,
            &format!("/inst/{}/../../manifest.toml", launch.ephemeral_prefix),
        );
        assert_eq!(traversal.status(), StatusCode::FORBIDDEN);
    }
}
