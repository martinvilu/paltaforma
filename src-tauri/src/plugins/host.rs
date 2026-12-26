use crate::config::{AppPaths, PermissionsStore, DEFAULT_PROFILE_ID, DEFAULT_PROFILE_LABEL};
use crate::error::{HostError, HostResult};
use crate::plugins::write_file_atomic;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::fs;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const MAX_APP_SETTINGS_BYTES: usize = 256 * 1024; // 256 KB
pub const MAX_APP_SETTINGS_KEYS: usize = 100;
pub const MAX_APP_SETTINGS_DEPTH: usize = 8;
pub const PROGRESS_THROTTLE_MS: u64 = 60; // Fase 3 #145

fn should_emit_progress(module_id: &str, fraction: f64) -> bool {
    // Always let start (0.0) and completion (1.0) pass through immediately
    if fraction <= 0.0 || fraction >= 1.0 {
        return true;
    }
    static LAST_EMIT: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
    let map = LAST_EMIT.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    let now = Instant::now();
    let min_gap = Duration::from_millis(PROGRESS_THROTTLE_MS);
    if let Some(prev) = guard.get(module_id) {
        if now.duration_since(*prev) < min_gap {
            return false;
        }
    }
    guard.insert(module_id.to_string(), now);
    true
}

/// Event sink for `host.ui.progress`, `host.ui.notify`, and host-only file export notifications.
pub trait UiEventSink: Send + Sync {
    fn emit_progress(&self, module_id: &str, fraction: f64, message: &str);
    fn emit_notify(&self, module_id: &str, level: &str, message: &str);
    fn emit_file_exported(&self, _module_id: &str, _label: &str, _path: &std::path::Path) {}
}

#[derive(Default)]
pub struct NoopUiSink;
impl UiEventSink for NoopUiSink {
    fn emit_progress(&self, _: &str, _: f64, _: &str) {}
    fn emit_notify(&self, _: &str, _: &str, _: &str) {}
}

#[derive(Debug, Deserialize)]
struct ProgressParams {
    fraction: f64,
    message: String,
}

#[derive(Debug, Deserialize)]
struct NotifyParams {
    level: String,
    message: String,
}

#[derive(Debug, Deserialize)]
struct SettingsGetParams {
    key: String,
    #[serde(default)]
    default: Option<Value>,
}

#[derive(Debug, Deserialize)]
struct SettingsSetParams {
    key: String,
    value: Value,
}

fn json_depth(v: &Value) -> usize {
    match v {
        Value::Array(arr) => 1 + arr.iter().map(json_depth).max().unwrap_or(0),
        Value::Object(map) => 1 + map.values().map(json_depth).max().unwrap_or(0),
        _ => 1,
    }
}

pub async fn dispatch(
    paths: AppPaths,
    module_id: String,
    profile_id: String,
    sink: Arc<dyn UiEventSink>,
    method: &str,
    params: Value,
) -> HostResult<Value> {
    let method = method.to_string();
    tokio::task::spawn_blocking(move || match method.as_str() {
        "ui_progress" => {
            let p: ProgressParams = serde_json::from_value(params)
                .map_err(|_| HostError::invalid_params("Parámetros inválidos para ui_progress."))?;
            let clamped = if p.fraction.is_finite() {
                p.fraction.clamp(0.0, 1.0)
            } else {
                0.0
            };
            if should_emit_progress(&module_id, clamped) {
                sink.emit_progress(&module_id, clamped, &p.message);
            }
            Ok(json!({ "ok": true }))
        }
        "ui_notify" => {
            let p: NotifyParams = serde_json::from_value(params)
                .map_err(|_| HostError::invalid_params("Parámetros inválidos para ui_notify."))?;
            if !matches!(p.level.as_str(), "info" | "success" | "warning" | "error") {
                return Err(HostError::invalid_params(
                    "level debe ser 'info', 'success', 'warning' o 'error'.",
                ));
            }
            sink.emit_notify(&module_id, &p.level, &p.message);
            Ok(json!({ "ok": true }))
        }
        "app_profile_name" => {
            let label = PermissionsStore::load(&paths.permissions_path())
                .ok()
                .and_then(|s| s.modules.get(&module_id).cloned())
                .and_then(|m| m.profiles.get(&profile_id).map(|p| p.label.clone()))
                .unwrap_or_else(|| {
                    if profile_id == DEFAULT_PROFILE_ID {
                        DEFAULT_PROFILE_LABEL.to_string()
                    } else {
                        profile_id.clone()
                    }
                });
            Ok(json!({
                "profile_id": profile_id,
                "label": label,
            }))
        }
        "app_settings_get" => {
            let p: SettingsGetParams = serde_json::from_value(params).map_err(|_| {
                HostError::invalid_params("Parámetros inválidos para app_settings_get.")
            })?;
            let path = paths.profile_app_settings_path(&module_id, &profile_id);
            let map: Map<String, Value> = fs::read_to_string(&path)
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            let val = map
                .get(&p.key)
                .cloned()
                .or(p.default)
                .unwrap_or(Value::Null);
            Ok(json!({ "value": val }))
        }
        "app_settings_set" => {
            let p: SettingsSetParams = serde_json::from_value(params).map_err(|_| {
                HostError::invalid_params("Parámetros inválidos para app_settings_set.")
            })?;
            if p.key.is_empty() || p.key.len() > 128 {
                return Err(HostError::invalid_params(
                    "La clave en app_settings debe tener entre 1 y 128 caracteres.",
                ));
            }
            if json_depth(&p.value) > MAX_APP_SETTINGS_DEPTH {
                return Err(HostError::quota_exceeded(format!(
                    "El valor excede la profundidad JSON máxima ({MAX_APP_SETTINGS_DEPTH})."
                )));
            }

            let path = paths.profile_app_settings_path(&module_id, &profile_id);
            let mut map: Map<String, Value> = fs::read_to_string(&path)
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();

            if !map.contains_key(&p.key) && map.len() >= MAX_APP_SETTINGS_KEYS {
                return Err(HostError::quota_exceeded(format!(
                    "app_settings.json admite como máximo {MAX_APP_SETTINGS_KEYS} claves."
                )));
            }

            map.insert(p.key, p.value);
            let bytes = serde_json::to_vec_pretty(&Value::Object(map))
                .map_err(|_| HostError::backend("No se pudo serializar app_settings.json."))?;
            if bytes.len() > MAX_APP_SETTINGS_BYTES {
                return Err(HostError::quota_exceeded(
                    "app_settings.json superó el límite máximo de 256 KB.",
                ));
            }
            write_file_atomic(&path, &bytes)?;
            Ok(json!({ "ok": true }))
        }
        _ => Err(HostError::not_found(format!(
            "Método desconocido en native.host: '{method}'."
        ))),
    })
    .await
    .map_err(|_| HostError::backend("Error en hilo de native.host."))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[tokio::test]
    async fn enforces_app_settings_size_depth_and_key_caps() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();
        let sink = Arc::new(NoopUiSink);

        dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            sink.clone(),
            "app_settings_set",
            json!({"key": "moneda", "value": "ARS"}),
        )
        .await
        .unwrap();

        let got = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            sink.clone(),
            "app_settings_get",
            json!({"key": "moneda"}),
        )
        .await
        .unwrap();
        assert_eq!(got["value"], "ARS");

        // Exceeds 256 KB cap
        let huge = "x".repeat(300 * 1024);
        let err = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            sink.clone(),
            "app_settings_set",
            json!({"key": "big", "value": huge}),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, crate::error::E_QUOTA_EXCEEDED);

        // Exceeds depth 8
        let mut nested = json!(1);
        for _ in 0..10 {
            nested = json!([nested]);
        }
        let depth_err = dispatch(
            paths,
            "org.test.app".into(),
            "default".into(),
            sink,
            "app_settings_set",
            json!({"key": "deep", "value": nested}),
        )
        .await
        .unwrap_err();
        assert_eq!(depth_err.code, crate::error::E_QUOTA_EXCEEDED);
    }

    #[tokio::test]
    async fn covers_ui_progress_notify_profile_fallback_settings_validation_and_unknown_method() {
        struct RecordingSink {
            progress: Mutex<Vec<(String, f64, String)>>,
            notifies: Mutex<Vec<(String, String, String)>>,
        }
        impl UiEventSink for RecordingSink {
            fn emit_progress(&self, m: &str, f: f64, msg: &str) {
                self.progress
                    .lock()
                    .unwrap()
                    .push((m.to_string(), f, msg.to_string()));
            }
            fn emit_notify(&self, m: &str, lvl: &str, msg: &str) {
                self.notifies.lock().unwrap().push((
                    m.to_string(),
                    lvl.to_string(),
                    msg.to_string(),
                ));
            }
        }

        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();
        let sink = Arc::new(RecordingSink {
            progress: Mutex::new(Vec::new()),
            notifies: Mutex::new(Vec::new()),
        });

        // ui_progress clamps out-of-range values and always lets 0.0 and 1.0 through
        dispatch(
            paths.clone(),
            "org.host.cov".into(),
            "default".into(),
            sink.clone(),
            "ui_progress",
            json!({"fraction": -0.5, "message": "Inicio"}),
        )
        .await
        .unwrap();
        dispatch(
            paths.clone(),
            "org.host.cov".into(),
            "default".into(),
            sink.clone(),
            "ui_progress",
            json!({"fraction": 2.5, "message": "Fin"}),
        )
        .await
        .unwrap();
        {
            let p = sink.progress.lock().unwrap();
            assert_eq!(p.len(), 2);
            assert_eq!(p[0].1, 0.0);
            assert_eq!(p[1].1, 1.0);
        }

        // ui_notify validates level and emits valid levels
        let bad_lvl = dispatch(
            paths.clone(),
            "org.host.cov".into(),
            "default".into(),
            sink.clone(),
            "ui_notify",
            json!({"level": "critical", "message": "No valido"}),
        )
        .await
        .unwrap_err();
        assert_eq!(bad_lvl.code, crate::error::E_INVALID_PARAMS);

        dispatch(
            paths.clone(),
            "org.host.cov".into(),
            "default".into(),
            sink.clone(),
            "ui_notify",
            json!({"level": "success", "message": "Guardado"}),
        )
        .await
        .unwrap();
        assert_eq!(sink.notifies.lock().unwrap().len(), 1);

        // app_profile_name falls back to DEFAULT_PROFILE_LABEL or custom profile_id
        let prof_def = dispatch(
            paths.clone(),
            "org.host.cov".into(),
            "default".into(),
            sink.clone(),
            "app_profile_name",
            json!({}),
        )
        .await
        .unwrap();
        assert_eq!(prof_def["label"], DEFAULT_PROFILE_LABEL);

        let prof_custom = dispatch(
            paths.clone(),
            "org.host.cov".into(),
            "cliente_b".into(),
            sink.clone(),
            "app_profile_name",
            json!({}),
        )
        .await
        .unwrap();
        assert_eq!(prof_custom["label"], "cliente_b");

        // app_settings_get returns explicit default or null when absent
        let got_default = dispatch(
            paths.clone(),
            "org.host.cov".into(),
            "default".into(),
            sink.clone(),
            "app_settings_get",
            json!({"key": "inexistente", "default": 42}),
        )
        .await
        .unwrap();
        assert_eq!(got_default["value"], 42);

        // Empty key and >128 char key rejected
        let empty_key = dispatch(
            paths.clone(),
            "org.host.cov".into(),
            "default".into(),
            sink.clone(),
            "app_settings_set",
            json!({"key": "", "value": 1}),
        )
        .await
        .unwrap_err();
        assert_eq!(empty_key.code, crate::error::E_INVALID_PARAMS);

        let long_key = dispatch(
            paths.clone(),
            "org.host.cov".into(),
            "default".into(),
            sink.clone(),
            "app_settings_set",
            json!({"key": "k".repeat(129), "value": 1}),
        )
        .await
        .unwrap_err();
        assert_eq!(long_key.code, crate::error::E_INVALID_PARAMS);

        // Unknown method rejected with E_NOT_FOUND
        let unk = dispatch(
            paths,
            "org.host.cov".into(),
            "default".into(),
            sink,
            "unknown_host_method",
            json!({}),
        )
        .await
        .unwrap_err();
        assert_eq!(unk.code, crate::error::E_NOT_FOUND);
    }
}
