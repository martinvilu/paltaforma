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
    }
}
