//! Comandos Tauri de diagnóstico proactivo, salud del sistema, telemetría local y estabilidad (Fase 9).

use crate::backup::{list_backup_history, BackupHistoryEntry};
use crate::bootstrap::check_bootstrap_status;
use crate::config::{
    cleanup_orphan_profile_dirs, compute_all_modules_disk_usage, get_disk_free_bytes,
    GlobalSettings, OrphanCleanupReport, DEFAULT_PROFILE_ID, HOST_VERSION,
};
use crate::deeplink::{check_scheme_handler_status, KioskLaunchConfig, SchemeHandlerStatus};
use crate::error::HostError;
use crate::file_path_to_pathbuf;
use crate::logger::log_event;
use crate::plugins::files::{scan_broken_private_files_for_profile, BrokenPrivateFile};
use crate::plugins::net::{
    check_keychain_health, read_persistent_net_audit, NetAuditEntry, RateLimitHostStatus,
};
use crate::plugins::sqlite::{
    check_profile_wal_health, checkpoint_profile_wal_truncate, explain_query_plan_readonly,
    ExplainPlanResult, WalHealthEntry,
};
use crate::plugins::typst_pdf::{prune_unused_typst_packages, reverify_all_typst_packages};
use crate::tray::rebuild_tray_menu;
use crate::HostState;
use serde_json::{json, Value};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tokio::sync::oneshot;

// ===== Fase 9 QoL (#401–#445): Proactive Diagnostics, Local Telemetry & Stability =====

#[tauri::command]
pub fn check_system_health_cmd(state: State<'_, HostState>) -> Value {
    let paths = &state.broker.paths;
    let boot = check_bootstrap_status(paths, &state.runtime_lock);
    let runtime_ok = boot.ready;
    let free_mb = get_disk_free_bytes(&paths.root).map(|b| b / (1024 * 1024));
    let disk_ok = free_mb.map(|mb| mb >= 300).unwrap_or(true);
    let offline = state.broker.is_offline_mode();
    let kc = check_keychain_health();
    let keychain_ok = kc
        .get("available")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let scheme = check_scheme_handler_status();
    let gs = GlobalSettings::load_or_default(&paths.settings_path());
    let overall_ok = runtime_ok && disk_ok;
    json!({
        "overall_ok": overall_ok,
        "host_version": HOST_VERSION,
        "checks": [
            {
                "id": "runtime",
                "label": "Runtime Pyodide",
                "status": if runtime_ok { "ok" } else { "error" },
                "detail": if runtime_ok { "Listo y verificado localmente." } else { "Pendiente de descarga inicial o incompleto." },
            },
            {
                "id": "disk",
                "label": "Espacio en disco",
                "status": if disk_ok { "ok" } else { "warn" },
                "detail": free_mb.map(|mb| format!("{mb} MB libres en la carpeta de datos.")).unwrap_or_else(|| "No se pudo consultar el espacio libre.".to_string()),
            },
            {
                "id": "network",
                "label": "Estado de red",
                "status": if offline { "warn" } else { "ok" },
                "detail": if offline { "Modo sin conexión activado manualmente." } else { "Conectividad disponible según permisos de cada app." },
            },
            {
                "id": "keychain",
                "label": "Llavero del SO",
                "status": if keychain_ok { "ok" } else { "warn" },
                "detail": kc.get("message").and_then(|v| v.as_str()).unwrap_or("Sin información."),
            },
            {
                "id": "tray_and_scheme",
                "label": "Bandeja y enlaces paltaforma://",
                "status": if scheme.registered && scheme.exec_matches { "ok" } else { "warn" },
                "detail": format!("{} · Minimizar a bandeja: {}.", scheme.detail, if gs.minimize_to_tray { "activo" } else { "desactivado" }),
            }
        ]
    })
}

#[tauri::command]
pub fn get_startup_kiosk_args(state: State<'_, HostState>) -> Option<KioskLaunchConfig> {
    state
        .kiosk_launch
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

#[tauri::command]
pub fn take_settings_recovered_notice(state: State<'_, HostState>) -> bool {
    let mut g = state
        .settings_recovered
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let v = *g;
    *g = false;
    v
}

#[tauri::command]
pub async fn export_global_settings_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
) -> Result<bool, HostError> {
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Exportar preferencias de paltaforma (sin rutas privadas)")
        .set_file_name("paltaforma-settings-portable.json")
        .add_filter("JSON", &["json"])
        .save_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(false);
    };
    let dest =
        file_path_to_pathbuf(fp).ok_or_else(|| HostError::invalid_params("Ruta inválida."))?;
    let gs = GlobalSettings::load_or_default(&state.broker.paths.settings_path());
    let portable = gs.to_portable_sanitized();
    let bytes = serde_json::to_vec_pretty(&portable)
        .map_err(|_| HostError::backend("No se pudo serializar settings.json."))?;
    crate::plugins::write_file_atomic(&dest, &bytes)?;
    state
        .broker
        .ui_sink
        .emit_file_exported("host", "Preferencias portables exportadas", &dest);
    Ok(true)
}

#[tauri::command]
pub async fn import_global_settings_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
) -> Result<Option<GlobalSettings>, HostError> {
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Importar preferencias portables de paltaforma (.json)")
        .add_filter("JSON", &["json"])
        .pick_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let src =
        file_path_to_pathbuf(fp).ok_or_else(|| HostError::invalid_params("Ruta inválida."))?;
    let raw = std::fs::read_to_string(&src)
        .map_err(|_| HostError::not_found("No se pudo leer el archivo seleccionado."))?;
    let val: Value = serde_json::from_str(&raw)
        .map_err(|_| HostError::invalid_params("El archivo no es un JSON válido."))?;
    let spath = state.broker.paths.settings_path();
    let mut gs = GlobalSettings::load_or_default(&spath);
    gs.merge_portable_import(&val)?;
    gs.save(&spath)?;
    state.broker.set_offline_mode(gs.offline_mode);
    rebuild_tray_menu(&app);
    Ok(Some(gs))
}

#[tauri::command]
pub fn compute_all_modules_disk_usage_cmd(
    state: State<'_, HostState>,
) -> std::collections::BTreeMap<String, u64> {
    compute_all_modules_disk_usage(&state.broker.paths)
}

#[tauri::command]
pub fn open_app_data_folder_support_cmd(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: Option<String>,
) -> Result<(), HostError> {
    let target = if let Some(mid) = module_id.filter(|s| !s.trim().is_empty()) {
        crate::manifest::validate_module_id(&mid)?;
        state.broker.paths.module_root(&mid)
    } else {
        state.broker.paths.root.clone()
    };
    std::fs::create_dir_all(&target)
        .map_err(|_| HostError::backend("No se pudo preparar la carpeta de datos."))?;
    app.opener()
        .open_path(target.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| {
            HostError::backend(format!("No se pudo abrir la carpeta en el explorador: {e}"))
        })?;
    Ok(())
}

#[tauri::command]
pub fn set_tray_update_available(
    app: AppHandle,
    state: State<'_, HostState>,
    latest_version: Option<String>,
) {
    *state
        .tray_update_version
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = latest_version;
    rebuild_tray_menu(&app);
}

#[tauri::command]
pub fn check_deeplink_scheme_status() -> SchemeHandlerStatus {
    check_scheme_handler_status()
}

#[tauri::command]
pub fn list_backup_history_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Vec<BackupHistoryEntry>, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    list_backup_history(&state.broker.paths, &module_id, &pid)
}

#[tauri::command]
pub fn check_profile_wal_health_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Vec<WalHealthEntry>, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    check_profile_wal_health(&state.broker.paths, &module_id, &pid)
}

#[tauri::command]
pub fn checkpoint_profile_wal_truncate_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Value, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    checkpoint_profile_wal_truncate(&state.broker.paths, &module_id, &pid)
}

#[tauri::command]
pub fn explain_profile_sql_plan_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    db_alias: String,
    sql: String,
) -> Result<ExplainPlanResult, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    explain_query_plan_readonly(&state.broker.paths, &module_id, &pid, &db_alias, &sql)
}

#[tauri::command]
pub fn cleanup_orphan_profile_dirs_cmd(
    state: State<'_, HostState>,
) -> Result<OrphanCleanupReport, HostError> {
    cleanup_orphan_profile_dirs(&state.broker.paths)
}

#[tauri::command]
pub fn reverify_all_typst_packages_cmd(state: State<'_, HostState>) -> Value {
    reverify_all_typst_packages(&state.broker.paths)
}

#[tauri::command]
pub fn prune_unused_typst_packages_cmd(state: State<'_, HostState>) -> Result<Value, HostError> {
    prune_unused_typst_packages(&state.broker.paths)
}

#[tauri::command]
pub fn scan_broken_private_files_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Vec<BrokenPrivateFile> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    scan_broken_private_files_for_profile(&state.broker.paths, &module_id, &pid)
}

#[tauri::command]
pub fn get_persistent_net_audit_cmd(
    state: State<'_, HostState>,
    module_id: Option<String>,
) -> Vec<NetAuditEntry> {
    read_persistent_net_audit(&state.broker.paths, module_id.as_deref())
}

#[tauri::command]
pub fn get_net_rate_limit_status_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Vec<RateLimitHostStatus> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    state
        .broker
        .net_limiter
        .rate_limit_statuses(&module_id, &pid)
}

#[tauri::command]
pub fn record_app_stability_incident_cmd(
    state: State<'_, HostState>,
    module_id: String,
    kind: String, // "crash" | "timeout"
) -> Result<GlobalSettings, HostError> {
    let spath = state.broker.paths.settings_path();
    let mut gs = GlobalSettings::load_or_default(&spath);
    let entry = gs.stability_telemetry.entry(module_id.clone()).or_default();
    if kind == "timeout" {
        entry.timeouts = entry.timeouts.saturating_add(1);
    } else {
        entry.crashes = entry.crashes.saturating_add(1);
    }
    entry.last_incident_at = Some(chrono::Utc::now().to_rfc3339());
    gs.save(&spath)?;
    log_event(
        &state.broker.paths,
        "warn",
        "stability",
        &format!("Incidente local ({kind}) registrado para {module_id}"),
    );
    Ok(gs)
}
