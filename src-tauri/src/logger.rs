//! Structured rotating log writer for `logs/host.log` (QoL #90).

use crate::config::AppPaths;
use serde_json::json;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::sync::Mutex;

pub const MAX_LOG_FILE_BYTES: u64 = 2 * 1024 * 1024; // 2 MB

static LOG_LOCK: Mutex<()> = Mutex::new(());

/// Appends a structured JSON-line event to `logs/host.log`, rotating to `logs/host.log.1`
/// whenever the file exceeds `MAX_LOG_FILE_BYTES`.
pub fn log_event(paths: &AppPaths, level: &str, component: &str, message: &str) {
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let logs_dir = paths.logs_dir();
    if fs::create_dir_all(&logs_dir).is_err() {
        return;
    }
    let log_path = logs_dir.join("host.log");
    rotate_if_needed(&log_path, MAX_LOG_FILE_BYTES);

    let line = json!({
        "ts": chrono::Utc::now().to_rfc3339(),
        "level": level,
        "component": component,
        "message": message,
    });
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&log_path) {
        let _ = writeln!(file, "{line}");
    }
}

fn rotate_if_needed(log_path: &std::path::Path, max_bytes: u64) {
    // Fase 7 #343: 3-file rotation (`host.log` + `.1` + `.2`, max 2 MB each = 6 MB cap total)
    if let Ok(meta) = fs::metadata(log_path) {
        if meta.len() >= max_bytes {
            let rot1 = log_path.with_file_name("host.log.1");
            let rot2 = log_path.with_file_name("host.log.2");
            let _ = fs::remove_file(&rot2);
            if rot1.exists() {
                let _ = fs::rename(&rot1, &rot2);
            }
            let _ = fs::rename(log_path, &rot1);
        }
    }
}

/// Fase 7 #342: Exports a sanitized `.zip` diagnostic bundle containing `host.log*`, host version,
/// and installed `manifest.toml` files (strictly NEVER databases, secrets, or private files).
pub fn export_sanitized_diagnostic_zip(
    paths: &AppPaths,
    dest_zip: &std::path::Path,
) -> crate::error::HostResult<serde_json::Value> {
    use crate::error::HostError;
    use std::io::Cursor;
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    let mut buf = Cursor::new(Vec::new());
    let mut file_count = 0usize;
    {
        let mut zw = ZipWriter::new(&mut buf);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        let summary = json!({
            "host_version": crate::config::HOST_VERSION,
            "os": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
            "exported_at": chrono::Utc::now().to_rfc3339(),
            "note": "Paquete sanitizado: no incluye bases SQLite, secretos del llavero ni archivos privados.",
        });
        zw.start_file("diagnostic.json", opts)
            .map_err(|_| HostError::backend("Error creando diagnostic.json."))?;
        let sbytes = serde_json::to_vec_pretty(&summary).unwrap_or_default();
        zw.write_all(&sbytes)
            .map_err(|_| HostError::backend("Error escribiendo diagnostic.json."))?;
        file_count += 1;

        for lname in ["host.log", "host.log.1", "host.log.2"] {
            let p = paths.logs_dir().join(lname);
            if p.is_file() {
                if let Ok(bytes) = fs::read(&p) {
                    zw.start_file(format!("logs/{lname}"), opts)
                        .map_err(|_| HostError::backend("Error agregando log al ZIP."))?;
                    zw.write_all(&bytes)
                        .map_err(|_| HostError::backend("Error escribiendo log al ZIP."))?;
                    file_count += 1;
                }
            }
        }

        if let Ok(mods) = fs::read_dir(paths.modules_dir()) {
            for entry in mods.flatten() {
                let mdir = entry.path();
                if !mdir.is_dir() {
                    continue;
                }
                let Some(mid) = mdir.file_name().and_then(|n| n.to_str()) else {
                    continue;
                };
                let mpath = mdir.join("manifest.toml");
                if mpath.is_file() {
                    if let Ok(bytes) = fs::read(&mpath) {
                        zw.start_file(format!("manifests/{mid}.toml"), opts)
                            .map_err(|_| HostError::backend("Error agregando manifiesto."))?;
                        zw.write_all(&bytes)
                            .map_err(|_| HostError::backend("Error escribiendo manifiesto."))?;
                        file_count += 1;
                    }
                }
            }
        }
        zw.finish()
            .map_err(|_| HostError::backend("Error cerrando ZIP de diagnóstico."))?;
    }

    let final_bytes = buf.into_inner();
    crate::plugins::write_file_atomic(dest_zip, &final_bytes)?;
    Ok(json!({
        "exported": true,
        "file_count": file_count,
        "size_bytes": final_bytes.len(),
    }))
}

/// Fase 5 #242: Reads the last `max_lines` entries from `logs/host.log`, optionally filtered by `level`.
pub fn read_host_log_tail(
    paths: &AppPaths,
    max_lines: usize,
    level_filter: Option<&str>,
) -> Vec<serde_json::Value> {
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let log_path = paths.logs_dir().join("host.log");
    let Ok(raw) = fs::read_to_string(&log_path) else {
        return Vec::new();
    };
    let cap = max_lines.clamp(1, 500);
    let wanted_level = level_filter
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"))
        .map(|s| s.to_ascii_lowercase());

    let mut entries: Vec<serde_json::Value> = raw
        .lines()
        .filter_map(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                return None;
            }
            let val: serde_json::Value = serde_json::from_str(trimmed).unwrap_or_else(|_| {
                json!({
                    "ts": "",
                    "level": "info",
                    "component": "raw",
                    "message": trimmed,
                })
            });
            if let Some(ref lvl) = wanted_level {
                let row_lvl = val
                    .get("level")
                    .and_then(|v| v.as_str())
                    .unwrap_or("info")
                    .to_ascii_lowercase();
                if row_lvl != *lvl {
                    return None;
                }
            }
            Some(val)
        })
        .collect();
    if entries.len() > cap {
        let start = entries.len() - cap;
        entries.drain(0..start);
    }
    entries
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn writes_structured_jsonl_and_rotates_when_over_threshold() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        log_event(&paths, "info", "host", "arranque ok");
        let log_path = paths.logs_dir().join("host.log");
        let content = fs::read_to_string(&log_path).unwrap();
        assert!(content.contains("\"component\":\"host\""));
        assert!(content.contains("arranque ok"));

        // Force rotation with tiny threshold
        rotate_if_needed(&log_path, 1);
        assert!(paths.logs_dir().join("host.log.1").is_file());
        assert!(!log_path.exists());

        log_event(&paths, "warn", "sqlite", "cuota alta");
        assert!(log_path.is_file());

        // Fase 5 #242: Tail reader with level filter
        log_event(&paths, "error", "net", "fallo tls");
        let all = read_host_log_tail(&paths, 50, None);
        assert_eq!(all.len(), 2);
        let only_err = read_host_log_tail(&paths, 50, Some("error"));
        assert_eq!(only_err.len(), 1);
        assert_eq!(only_err[0]["component"], "net");

        // Fase 7 #343: 3-file rotation shifts .1 -> .2 and live -> .1
        rotate_if_needed(&log_path, 1);
        assert!(paths.logs_dir().join("host.log.1").is_file());
        assert!(paths.logs_dir().join("host.log.2").is_file());

        // Fase 7 #342: Sanitized diagnostic ZIP exports logs & manifests only
        let diag_zip = dir.path().join("diag.zip");
        let res = export_sanitized_diagnostic_zip(&paths, &diag_zip).unwrap();
        assert_eq!(res["exported"], true);
        assert!(res["file_count"].as_u64().unwrap() >= 3);
        assert!(diag_zip.is_file());
    }
}
