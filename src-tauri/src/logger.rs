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
    if let Ok(meta) = fs::metadata(log_path) {
        if meta.len() >= max_bytes {
            let rotated = log_path.with_file_name("host.log.1");
            let _ = fs::remove_file(&rotated);
            let _ = fs::rename(log_path, rotated);
        }
    }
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
    }
}
