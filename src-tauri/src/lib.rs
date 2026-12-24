pub mod backup;
pub mod bootstrap;
pub mod broker;
pub mod config;
pub mod deeplink;
pub mod error;
pub mod installer;
pub mod logger;
pub mod manifest;
pub mod plugins;
pub mod protocol;
pub mod registry;

use crate::backup::{
    attach_live_row_counts, check_latest_auto_backup_health, create_appbackup_for_profile,
    create_appbackup_with_options, delete_auto_backup_passphrase, diff_appbackups,
    export_all_module_profiles_backups, export_audit_readonly_bundle,
    export_master_migration_bundle, get_auto_backup_passphrase, inspect_appbackup,
    list_backup_history, merge_profile_sqlite_tables, record_backup_history, rekey_appbackup,
    restore_appbackup_for_profile, restore_appbackup_selective, restore_master_migration_bundle,
    rotate_auto_backups, rotate_auto_backups_gfs, set_auto_backup_passphrase, write_sha256_sidecar,
    BackupDiffReport, BackupHistoryEntry, BackupInspection, BackupMetadata, RestoreSelection,
};
use crate::bootstrap::{
    check_bootstrap_status, export_offline_pyodide_bundle, import_offline_pyodide_bundle,
    run_bootstrap, verify_runtime_integrity, BootstrapStatus, RuntimeIntegrityReport, RuntimeLock,
};
use crate::broker::{CapabilityBroker, LaunchInfo};
use crate::config::{
    build_profiles_inventory_json, clamp_window_state_to_monitors, cleanup_orphan_profile_dirs,
    cleanup_stale_temp_files, clear_profile_net_cache, compare_module_profiles_storage,
    compute_all_modules_disk_usage, compute_profile_storage_stats, create_profile, delete_profile,
    duplicate_profile_with_options, export_personal_apps_catalog, get_disk_free_bytes,
    mark_profile_backup_now, rename_profile, resolve_portable_data_dir, set_profile_archived,
    set_profile_offline, update_profile_color, update_profile_meta, validate_custom_theme_json,
    AppPaths, GlobalSettings, InstalledModuleRecord, OrphanCleanupReport, PermissionsStore,
    PrintProfile, ProfileRecord, ProfileStorageComparison, ProfileStorageStats, SidecarTrustLevel,
    WindowState, DEFAULT_PROFILE_ID, HOST_VERSION,
};
use crate::deeplink::{
    check_scheme_handler_status, create_app_shortcut_with_mode, parse_kiosk_args,
    parse_paltaforma_uri, register_os_scheme_handler, KioskLaunchConfig, ParsedDeepLink,
    SchemeHandlerStatus,
};
use crate::error::{CapabilityRequest, CapabilityResponse, HostError};
use crate::installer::{
    build_module_about_info, confirm_install_local_zip, inspect_local_zip,
    install_or_reload_local_dir, uninstall_module, InstallInspection, ModuleAboutInfo,
};
use crate::logger::{export_sanitized_diagnostic_zip, log_event, read_host_log_tail};
use crate::manifest::ModuleManifest;
use crate::plugins::exchange::{
    clear_exchange_audit, list_all_links_enriched, list_providers_for_schema, read_exchange_audit,
    ExchangeAuditEntry, ExchangeLinkRecord, ExchangeLinkStatus, ExchangeLinkSummary,
    ExchangeLinksStore, ExchangeProviderCandidate,
};
use crate::plugins::files::{
    compute_private_file_sha256_for_profile, compute_private_files_type_stats,
    delete_private_file_for_profile, delete_private_file_to_trash,
    delete_private_files_batch_for_profile, export_private_files_zip_for_profile,
    inspect_private_pdf_for_profile, list_granted_folders_for_profile,
    list_private_files_for_profile, list_private_trash, read_private_file_for_profile,
    read_private_file_preview_for_profile, read_private_image_preview_for_profile,
    rename_granted_folder_for_profile, rename_private_file_for_profile,
    resolve_granted_folder_path, restore_private_file_from_trash,
    revoke_granted_folder_for_profile, scan_broken_private_files_for_profile,
    scan_watched_folder_new_files, set_persistent_folder_readonly, BrokenPrivateFile,
    PersistentFolderStatus, PrivateFileInfo, PrivateFileTypeStat, PrivateTrashEntry,
};
use crate::plugins::host::UiEventSink;
use crate::plugins::net::{
    check_auth_secret_configured, check_keychain_health, check_local_hosts_reachability,
    delete_auth_secret, invalidate_net_cache_for_host, network_diagnostics,
    probe_host_connectivity, read_persistent_net_audit, store_auth_secret,
    summarize_net_cache_by_host, HostConnectivityProbe, HostNetStats, NetAuditEntry,
    NetCacheHostSummary, NetHostUsageEntry, OfflineQueueEntry, RateLimitHostStatus,
};
use crate::plugins::sidecar::{
    check_registered_sidecars_health, ping_registered_sidecar, sha256_file_hex, SidecarHealthEntry,
    SidecarRegistry, SidecarRegistryEntry,
};
use crate::plugins::sqlite::{
    check_profile_foreign_keys, check_profile_wal_health, checkpoint_profile_wal_truncate,
    explain_query_plan_readonly, export_profile_schema_markdown, inspect_profile_table_stats,
    list_db_backups, optimize_profile_databases, quick_check_profile_dbs, restore_db_backup,
    run_adhoc_readonly_sql, run_monthly_integrity_sweep, AdhocReadOnlySqlResult, DbBackupEntry,
    ExplainPlanResult, SqliteTableStat, WalHealthEntry,
};
use crate::plugins::typst_pdf::{
    compile_platform_pdf, compile_to_temp_pdf, delete_profile_template,
    get_builtin_template_source, import_community_templates_pack, import_typst_package_from_zip,
    list_profile_templates, list_system_printers, list_template_history,
    list_verified_typst_packages, list_verified_typst_packages_detailed,
    preview_builtin_template_sample, preview_template_draft, prune_unused_typst_packages,
    read_profile_template, restore_template_version, reverify_all_typst_packages,
    save_profile_template, ExportPdfOptions, PrinterInfo, TypstTemplateInfo, TypstTemplateVersion,
    VerifiedTypstPackageStatus,
};
use crate::plugins::DialogProvider;
use crate::registry::{
    find_registry_updates_for_installed, verify_signed_registry, AvailableModuleUpdate,
    RegistryIndex,
};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{mpsc, Arc, Mutex};
use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::{DialogExt, FilePath};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

fn file_path_to_pathbuf(fp: FilePath) -> Option<PathBuf> {
    match fp {
        FilePath::Path(p) => Some(p),
        FilePath::Url(u) => u.to_file_path().ok(),
    }
}

struct TauriDialogProvider {
    app: AppHandle,
}

impl DialogProvider for TauriDialogProvider {
    fn pick_open(
        &self,
        title: Option<&str>,
        extensions: &[String],
        multiple: bool,
    ) -> crate::error::HostResult<Option<Vec<PathBuf>>> {
        let mut builder = self.app.dialog().file();
        if let Some(t) = title {
            builder = builder.set_title(t);
        }
        if !extensions.is_empty() {
            let clean: Vec<&str> = extensions
                .iter()
                .map(|e| e.trim_start_matches('.'))
                .collect();
            builder = builder.add_filter("Archivos permitidos", &clean);
        }
        if multiple {
            let (tx, rx) = mpsc::sync_channel(1);
            builder.pick_files(move |list| {
                let _ = tx.send(list);
            });
            let picked = rx.recv().ok().flatten();
            Ok(picked.map(|list| list.into_iter().filter_map(file_path_to_pathbuf).collect()))
        } else {
            let (tx, rx) = mpsc::sync_channel(1);
            builder.pick_file(move |fp| {
                let _ = tx.send(fp);
            });
            let picked = rx.recv().ok().flatten();
            Ok(picked.and_then(file_path_to_pathbuf).map(|p| vec![p]))
        }
    }

    fn pick_save(
        &self,
        title: Option<&str>,
        suggested_name: &str,
        extensions: &[String],
    ) -> crate::error::HostResult<Option<PathBuf>> {
        let mut builder = self.app.dialog().file().set_file_name(suggested_name);
        if let Some(t) = title {
            builder = builder.set_title(t);
        }
        if !extensions.is_empty() {
            let clean: Vec<&str> = extensions
                .iter()
                .map(|e| e.trim_start_matches('.'))
                .collect();
            builder = builder.add_filter("Archivo", &clean);
        }
        let (tx, rx) = mpsc::sync_channel(1);
        builder.save_file(move |fp| {
            let _ = tx.send(fp);
        });
        let picked = rx.recv().ok().flatten();
        Ok(picked.and_then(file_path_to_pathbuf))
    }

    fn pick_folder(&self, title: Option<&str>) -> crate::error::HostResult<Option<PathBuf>> {
        let mut builder = self.app.dialog().file();
        if let Some(t) = title {
            builder = builder.set_title(t);
        }
        let (tx, rx) = mpsc::sync_channel(1);
        builder.pick_folder(move |fp| {
            let _ = tx.send(fp);
        });
        let picked = rx.recv().ok().flatten();
        Ok(picked.and_then(file_path_to_pathbuf))
    }
}

struct TauriUiSink {
    app: AppHandle,
}

impl UiEventSink for TauriUiSink {
    fn emit_progress(&self, module_id: &str, fraction: f64, message: &str) {
        let _ = self.app.emit(
            "paltaforma://ui-progress",
            json!({ "module_id": module_id, "fraction": fraction, "message": message }),
        );
        // QoL #17: Reflect active task progress in System Tray tooltip
        if let Some(tray) = self.app.tray_by_id("main-tray") {
            let pct = (fraction.clamp(0.0, 1.0) * 100.0).round() as u32;
            let tip = if pct >= 100 {
                "paltaforma".to_string()
            } else {
                format!("paltaforma — {message} ({pct}%)")
            };
            let _ = tray.set_tooltip(Some(&tip));
        }
    }

    fn emit_notify(&self, module_id: &str, level: &str, message: &str) {
        let _ = self.app.emit(
            "paltaforma://ui-notify",
            json!({ "module_id": module_id, "level": level, "message": message }),
        );
    }

    fn emit_file_exported(&self, module_id: &str, label: &str, path: &std::path::Path) {
        let folder_name = path
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            .unwrap_or("");
        let _ = self.app.emit(
            "paltaforma://file-exported",
            json!({
                "module_id": module_id,
                "label": label,
                "path": path.to_string_lossy(),
                "folder_name": folder_name,
            }),
        );
    }
}

pub struct HostState {
    pub broker: Arc<CapabilityBroker>,
    pub runtime_lock: RuntimeLock,
    pub bootstrap_cancel: Mutex<Option<CancellationToken>>,
    pub pending_deeplink: Mutex<Option<ParsedDeepLink>>,
    pub pending_open_file: Mutex<Option<String>>,
    pub previous_crash_session: Mutex<Option<Value>>,
    // Fase 9 (#402, #408, #443, #444)
    pub kiosk_launch: Mutex<Option<KioskLaunchConfig>>,
    pub settings_recovered: Mutex<bool>,
    pub tray_update_version: Mutex<Option<String>>,
    pub last_window_save_at: Mutex<std::time::Instant>,
    // Fase 10 (#491)
    pub is_portable_mode: bool,
}

#[tauri::command]
async fn capability_call(
    state: State<'_, HostState>,
    request: CapabilityRequest,
) -> Result<CapabilityResponse, String> {
    Ok(state.broker.handle_call(request).await)
}

#[tauri::command]
async fn capability_call_binary(
    state: State<'_, HostState>,
    request: tauri::ipc::Request<'_>,
) -> Result<tauri::ipc::Response, HostError> {
    let raw = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err(HostError::invalid_params(
                "capability_call_binary requiere un cuerpo binario (ArrayBuffer/Uint8Array).",
            ))
        }
    };
    let out = state.broker.handle_binary_call(raw).await?;
    Ok(tauri::ipc::Response::new(out))
}

#[tauri::command]
fn capability_cancel(state: State<'_, HostState>, request_id: String) -> bool {
    state.broker.cancel_request(&request_id)
}

#[tauri::command]
async fn read_runtime_asset(
    state: State<'_, HostState>,
    path: String,
) -> Result<tauri::ipc::Response, HostError> {
    let broker = state.broker.clone();
    let (bytes, _mime) = tokio::task::spawn_blocking(move || {
        protocol::read_runtime_bytes(&broker.paths, &broker, &path)
    })
    .await
    .map_err(|_| HostError::backend("Error al leer recurso del runtime."))?
    .map_err(|(status, msg)| {
        if status == http::StatusCode::FORBIDDEN {
            HostError::permission_denied(msg)
        } else {
            HostError::not_found(msg)
        }
    })?;

    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn bootstrap_status(state: State<'_, HostState>) -> Result<BootstrapStatus, HostError> {
    let paths = state.broker.paths.clone();
    let lock = state.runtime_lock.clone();
    tokio::task::spawn_blocking(move || check_bootstrap_status(&paths, &lock))
        .await
        .map_err(|_| HostError::backend("Error al verificar bootstrap."))
}

#[tauri::command]
async fn bootstrap_start(
    app: AppHandle,
    state: State<'_, HostState>,
) -> Result<BootstrapStatus, HostError> {
    let cancel = CancellationToken::new();
    {
        let mut guard = state
            .bootstrap_cancel
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(prev) = guard.replace(cancel.clone()) {
            prev.cancel();
        }
    }
    let settings = GlobalSettings::load_or_default(&state.broker.paths.settings_path());
    let mirror = settings.bootstrap_mirror_url.clone();
    log_event(
        &state.broker.paths,
        "info",
        "bootstrap",
        "Iniciando descarga/verificación de Pyodide",
    );
    let app_clone = app.clone();
    let res = run_bootstrap(
        &state.broker.paths,
        &state.runtime_lock,
        mirror.as_deref(),
        cancel,
        move |prog| {
            let pct = if prog.total_bytes > 0 {
                ((prog.downloaded_bytes as f64 / prog.total_bytes as f64) * 100.0).round() as u32
            } else {
                0
            };
            if let Some(tray) = app_clone.tray_by_id("main-tray") {
                let _ =
                    tray.set_tooltip(Some(&format!("paltaforma — Descargando entorno ({pct}%)")));
            }
            let _ = app_clone.emit("paltaforma://bootstrap-progress", prog);
        },
    )
    .await;
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_tooltip(Some("paltaforma"));
    }
    state
        .bootstrap_cancel
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take();
    res
}

#[tauri::command]
fn bootstrap_cancel(state: State<'_, HostState>) -> bool {
    if let Some(tok) = state
        .bootstrap_cancel
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
    {
        tok.cancel();
        true
    } else {
        false
    }
}

#[tauri::command]
async fn list_modules(
    state: State<'_, HostState>,
) -> Result<Vec<InstalledModuleRecord>, HostError> {
    let path = state.broker.paths.permissions_path();
    tokio::task::spawn_blocking(move || {
        let store = PermissionsStore::load(&path)?;
        Ok(store.modules.into_values().collect())
    })
    .await
    .map_err(|_| HostError::backend("Error al listar módulos."))?
}

#[tauri::command]
async fn pick_and_inspect_zip(
    app: AppHandle,
    state: State<'_, HostState>,
) -> Result<Option<(String, InstallInspection)>, HostError> {
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegí un paquete de aplicación (.palta)")
        .add_filter("Paquete paltaforma", &["palta", "zip"])
        .pick_file(move |fp| {
            let _ = tx.send(fp);
        });

    let picked = rx.await.ok().flatten();
    let Some(fp) = picked else {
        return Ok(None);
    };
    let path = file_path_to_pathbuf(fp)
        .ok_or_else(|| HostError::invalid_params("Ruta de paquete inválida."))?;

    let paths = state.broker.paths.clone();
    let lock = state.runtime_lock.clone();
    let path_str = path.to_string_lossy().to_string();
    let inspection = tokio::task::spawn_blocking(move || inspect_local_zip(&paths, &path, &lock))
        .await
        .map_err(|_| HostError::backend("Error al inspeccionar .zip."))??;

    Ok(Some((path_str, inspection)))
}

#[tauri::command]
async fn confirm_install_zip(
    state: State<'_, HostState>,
    zip_path: String,
) -> Result<InstalledModuleRecord, HostError> {
    let paths = state.broker.paths.clone();
    let lock = state.runtime_lock.clone();
    tokio::task::spawn_blocking(move || {
        confirm_install_local_zip(&paths, &PathBuf::from(zip_path), &lock)
    })
    .await
    .map_err(|_| HostError::backend("Error al instalar .zip."))?
}

#[tauri::command]
fn launch_module(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    safe_mode: Option<bool>,
) -> Result<LaunchInfo, HostError> {
    let info = state.broker.launch_instance(
        &module_id,
        profile_id.as_deref(),
        safe_mode.unwrap_or(false),
    )?;
    log_event(
        &state.broker.paths,
        "info",
        "broker",
        &format!(
            "Instancia iniciada: {} ({})",
            info.module_id, info.profile_id
        ),
    );
    rebuild_tray_menu(&app);
    Ok(info)
}

#[tauri::command]
fn set_instance_tainted(
    state: State<'_, HostState>,
    instance_token: String,
    tainted: bool,
) -> Result<(), HostError> {
    state.broker.set_instance_tainted(&instance_token, tainted)
}

#[tauri::command]
fn unload_module(app: AppHandle, state: State<'_, HostState>, instance_token: String) {
    state.broker.unload_instance(&instance_token);
    rebuild_tray_menu(&app);
}

#[tauri::command]
async fn uninstall_app(
    state: State<'_, HostState>,
    module_id: String,
    delete_data: bool,
) -> Result<(), HostError> {
    state.broker.revoke_module_handles(&module_id);
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || uninstall_module(&paths, &module_id, delete_data))
        .await
        .map_err(|_| HostError::backend("Error al desinstalar aplicación."))?
}

#[tauri::command]
fn revoke_module_permissions(
    state: State<'_, HostState>,
    module_id: String,
    capability: String,
) -> Result<InstalledModuleRecord, HostError> {
    let mut store = PermissionsStore::load(&state.broker.paths.permissions_path())?;
    let rec = store.modules.get_mut(&module_id).ok_or_else(|| {
        HostError::not_found(format!("La aplicación '{module_id}' no está instalada."))
    })?;
    match capability.as_str() {
        "native.net" => rec.granted_scopes.net = None,
        "native.files" => {
            rec.granted_scopes.files = None;
            state.broker.revoke_module_handles(&module_id);
        }
        "native.folders" => rec.granted_scopes.folders = None,
        "native.typst" => rec.granted_scopes.typst = None,
        "native.sqlite" => rec.granted_scopes.sqlite.clear(),
        "native.sidecar" => rec.granted_scopes.sidecar = None,
        "native.exchange" => rec.granted_scopes.exchange = None,
        _ => {
            return Err(HostError::invalid_params(
                "Capacidad inválida para revocar.",
            ))
        }
    }
    let updated = rec.clone();
    store.save(&state.broker.paths.permissions_path())?;
    Ok(updated)
}

#[tauri::command]
async fn create_app_profile(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: String,
    label: String,
) -> Result<ProfileRecord, HostError> {
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || create_profile(&paths, &module_id, &profile_id, &label))
        .await
        .map_err(|_| HostError::backend("Error al crear perfil."))?
}

#[tauri::command]
async fn rename_app_profile(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: String,
    new_label: String,
) -> Result<ProfileRecord, HostError> {
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || rename_profile(&paths, &module_id, &profile_id, &new_label))
        .await
        .map_err(|_| HostError::backend("Error al renombrar perfil."))?
}

#[tauri::command]
async fn duplicate_app_profile(
    state: State<'_, HostState>,
    module_id: String,
    src_profile_id: String,
    dst_profile_id: String,
    dst_label: String,
    schema_only: Option<bool>,
) -> Result<ProfileRecord, HostError> {
    let paths = state.broker.paths.clone();
    let only_schema = schema_only.unwrap_or(false);
    tokio::task::spawn_blocking(move || {
        duplicate_profile_with_options(
            &paths,
            &module_id,
            &src_profile_id,
            &dst_profile_id,
            &dst_label,
            only_schema,
        )
    })
    .await
    .map_err(|_| HostError::backend("Error al duplicar perfil."))?
}

#[tauri::command]
async fn delete_app_profile(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: String,
) -> Result<(), HostError> {
    state.broker.unload_profile(&module_id, &profile_id);
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || delete_profile(&paths, &module_id, &profile_id))
        .await
        .map_err(|_| HostError::backend("Error al eliminar perfil."))?
}

#[tauri::command]
fn get_print_profile(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> PrintProfile {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    PrintProfile::load_or_default(
        &state
            .broker
            .paths
            .profile_print_profile_path(&module_id, pid),
    )
}

#[tauri::command]
fn save_print_profile(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    profile: PrintProfile,
) -> Result<(), HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    profile.save(
        &state
            .broker
            .paths
            .profile_print_profile_path(&module_id, pid),
    )
}

#[tauri::command]
fn list_typst_templates(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Vec<TypstTemplateInfo> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    list_profile_templates(&state.broker.paths, &module_id, pid)
}

#[tauri::command]
fn read_typst_template(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    name: String,
) -> Result<String, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    read_profile_template(&state.broker.paths, &module_id, pid, &name)
}

#[tauri::command]
fn save_typst_template(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    name: String,
    source: String,
) -> Result<TypstTemplateInfo, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    save_profile_template(&state.broker.paths, &module_id, pid, &name, &source)
}

#[tauri::command]
fn delete_typst_template(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    name: String,
) -> Result<bool, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    delete_profile_template(&state.broker.paths, &module_id, pid, &name)
}

#[tauri::command]
fn list_typst_packages(state: State<'_, HostState>) -> Vec<String> {
    list_verified_typst_packages(&state.broker.paths)
}

#[tauri::command]
fn list_typst_packages_detailed(state: State<'_, HostState>) -> Vec<VerifiedTypstPackageStatus> {
    list_verified_typst_packages_detailed(&state.broker.paths)
}

#[tauri::command]
fn get_builtin_typst_template(template_id: String) -> Result<String, HostError> {
    get_builtin_template_source(&template_id)
}

#[tauri::command]
async fn preview_typst_draft(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    source: String,
    sample_data: Option<Value>,
) -> Result<Value, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || {
        let store = PermissionsStore::load(&paths.permissions_path())?;
        let allowed_pkgs = store
            .modules
            .get(&module_id)
            .and_then(|m| m.granted_scopes.typst.as_ref())
            .map(|t| t.allowed_packages.clone())
            .unwrap_or_default();
        preview_template_draft(&paths, &module_id, &pid, &source, sample_data, allowed_pkgs)
    })
    .await
    .map_err(|_| HostError::backend("Error al compilar vista previa de borrador Typst."))?
}

#[tauri::command]
async fn pick_and_set_profile_logo(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Option<PrintProfile>, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegí una imagen de logo (PNG, JPG o SVG)")
        .add_filter("Imagen de logo", &["png", "jpg", "jpeg", "svg"])
        .pick_file(move |fp| {
            let _ = tx.send(fp);
        });
    let picked = rx.await.ok().flatten();
    let Some(fp) = picked else {
        return Ok(None);
    };
    let src_path = file_path_to_pathbuf(fp)
        .ok_or_else(|| HostError::invalid_params("Ruta de logo inválida."))?;
    let paths = state.broker.paths.clone();
    let updated = tokio::task::spawn_blocking(move || {
        let ext = src_path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| format!(".{}", e.to_ascii_lowercase()))
            .unwrap_or_default();
        if !matches!(ext.as_str(), ".png" | ".jpg" | ".jpeg" | ".svg") {
            return Err(HostError::invalid_params(
                "El logo debe ser .png, .jpg, .jpeg o .svg.",
            ));
        }
        crate::plugins::files::validate_file_signature(&src_path, &ext)?;
        let raw = std::fs::read(&src_path)
            .map_err(|_| HostError::backend("No se pudo leer la imagen de logo."))?;
        if (raw.len() as u64) > crate::plugins::files::MAX_ASSET_BYTES {
            return Err(HostError::quota_exceeded(
                "El logo supera el límite de 2 MB.",
            ));
        }
        let out_bytes = if ext == ".svg" {
            let s = String::from_utf8(raw)
                .map_err(|_| HostError::invalid_params("El SVG no es UTF-8 válido."))?;
            crate::plugins::files::sanitize_svg_allowlist(&s)?.into_bytes()
        } else {
            raw
        };
        let assets_dir = paths.profile_assets_dir(&module_id, &pid);
        std::fs::create_dir_all(&assets_dir)
            .map_err(|_| HostError::backend("No se pudo crear directorio de assets."))?;
        for old_ext in [".png", ".jpg", ".jpeg", ".svg"] {
            let old = assets_dir.join(format!("logo{old_ext}"));
            if old.is_file() {
                let _ = std::fs::remove_file(old);
            }
        }
        crate::plugins::write_file_atomic(&assets_dir.join(format!("logo{ext}")), &out_bytes)?;

        let pp_path = paths.profile_print_profile_path(&module_id, &pid);
        let mut pp = PrintProfile::load_or_default(&pp_path);
        pp.logo_slot = Some("logo".to_string());
        pp.include_branding = true;
        pp.save(&pp_path)?;
        Ok::<PrintProfile, HostError>(pp)
    })
    .await
    .map_err(|_| HostError::backend("Error al guardar logo del perfil."))??;
    Ok(Some(updated))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn print_typst_pdf(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    template: String,
    data: Value,
    options: ExportPdfOptions,
    printer_name: Option<String>,
    copies: Option<u8>,
    duplex: Option<String>,
) -> Result<Value, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || {
        let store = PermissionsStore::load(&paths.permissions_path())?;
        let rec = store
            .modules
            .get(&module_id)
            .ok_or_else(|| HostError::not_found("Aplicación no instalada."))?;
        let scope = rec
            .granted_scopes
            .typst
            .as_ref()
            .filter(|t| t.enabled)
            .ok_or_else(|| HostError::permission_denied("La app no tiene permiso native.typst."))?;
        let pdf_path =
            compile_to_temp_pdf(&paths, &module_id, &pid, scope, &template, &data, &options)?;

        // Fase 6 #276 & #277: Pass destination printer, copies, and duplex options to `lp`
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        {
            let lp_args = crate::plugins::typst_pdf::build_lp_print_args(
                &pdf_path,
                printer_name.as_deref(),
                copies,
                duplex.as_deref(),
            );
            if let Ok(st) = std::process::Command::new("lp").args(&lp_args).status() {
                if st.success() {
                    return Ok(json!({
                        "printed": true,
                        "mode": "os_spooler",
                        "printer": printer_name,
                        "copies": copies.unwrap_or(1).clamp(1, 99),
                        "duplex": duplex.unwrap_or_else(|| "one-sided".into()),
                        "path": pdf_path.to_string_lossy()
                    }));
                }
            }
            #[cfg(target_os = "linux")]
            let _ = std::process::Command::new("xdg-open")
                .arg(&pdf_path)
                .spawn();
            #[cfg(target_os = "macos")]
            let _ = std::process::Command::new("open").arg(&pdf_path).spawn();
        }
        #[cfg(target_os = "windows")]
        {
            let _ = (&printer_name, &copies, &duplex);
            let _ = std::process::Command::new("cmd")
                .args(["/C", "start", "", &pdf_path.to_string_lossy()])
                .spawn();
        }
        Ok(json!({ "printed": true, "mode": "system_viewer", "path": pdf_path.to_string_lossy() }))
    })
    .await
    .map_err(|_| HostError::backend("Error al enviar PDF a impresión."))?
}

#[tauri::command]
async fn import_typst_package_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
) -> Result<Option<VerifiedTypstPackageStatus>, HostError> {
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegí un paquete Typst @preview (.zip)")
        .add_filter("Paquete Typst", &["zip"])
        .pick_file(move |fp| {
            let _ = tx.send(fp);
        });
    let picked = rx.await.ok().flatten();
    let Some(fp) = picked else {
        return Ok(None);
    };
    let zip_path = file_path_to_pathbuf(fp)
        .ok_or_else(|| HostError::invalid_params("Ruta de paquete inválida."))?;
    let paths = state.broker.paths.clone();
    let imported =
        tokio::task::spawn_blocking(move || import_typst_package_from_zip(&paths, &zip_path))
            .await
            .map_err(|_| HostError::backend("Error al importar paquete Typst."))??;
    Ok(Some(imported))
}

#[tauri::command]
fn list_sidecars(state: State<'_, HostState>) -> Vec<SidecarRegistryEntry> {
    SidecarRegistry::load(&state.broker.paths.sidecars_registry_path())
        .sidecars
        .into_values()
        .collect()
}

#[tauri::command]
fn take_pending_deeplink(state: State<'_, HostState>) -> Option<ParsedDeepLink> {
    state
        .pending_deeplink
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
}

#[tauri::command]
fn parse_deeplink(uri: String) -> Result<ParsedDeepLink, HostError> {
    parse_paltaforma_uri(&uri)
}

#[tauri::command]
fn register_deeplink_scheme() -> Result<String, HostError> {
    register_os_scheme_handler()
}

#[tauri::command]
async fn create_desktop_shortcut(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    safe_mode: Option<bool>,
) -> Result<String, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let store = PermissionsStore::load(&state.broker.paths.permissions_path())?;
    let rec = store.modules.get(&module_id).ok_or_else(|| {
        HostError::not_found(format!("La aplicación '{module_id}' no está instalada."))
    })?;
    let prof_label = rec
        .profiles
        .get(&pid)
        .map(|p| p.label.clone())
        .unwrap_or_else(|| pid.clone());
    let target_dir = app
        .path()
        .desktop_dir()
        .unwrap_or_else(|_| state.broker.paths.root.clone());
    let name = rec.name.clone();
    // QoL #20: Embed module PNG icon into desktop shortcut when present
    let icon_path = rec.icon.as_deref().and_then(|rel| {
        if rel.contains("..") || rel.starts_with('/') {
            return None;
        }
        let p = state
            .broker
            .paths
            .module_version_dir(&rec.module_id, &rec.version)
            .join(rel);
        p.is_file().then_some(p)
    });
    let safe = safe_mode.unwrap_or(false);
    let created = tokio::task::spawn_blocking(move || {
        create_app_shortcut_with_mode(
            &target_dir,
            &module_id,
            &name,
            &pid,
            &prof_label,
            icon_path.as_deref(),
            safe,
        )
    })
    .await
    .map_err(|_| HostError::backend("Error al crear acceso directo."))??;
    Ok(created.to_string_lossy().to_string())
}

#[tauri::command]
async fn set_auth_profile_secret(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    auth_profile: String,
    secret: String,
) -> Result<(), HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let mod_c = module_id.clone();
    let pid_c = pid.clone();
    let ap_c = auth_profile.clone();
    tokio::task::spawn_blocking(move || store_auth_secret(&mod_c, &pid_c, &ap_c, &secret))
        .await
        .map_err(|_| HostError::backend("Error al guardar secreto."))??;
    // Fase 5 #237: Persist ONLY rotation timestamp (never the secret!) for guided credential rotation
    let spath = state.broker.paths.settings_path();
    let mut s = GlobalSettings::load_or_default(&spath);
    s.credential_updated_at.insert(
        format!("{module_id}::{pid}::{auth_profile}"),
        chrono::Utc::now().to_rfc3339(),
    );
    let _ = s.save(&spath);
    Ok(())
}

#[tauri::command]
async fn delete_auth_profile_secret(
    module_id: String,
    profile_id: Option<String>,
    auth_profile: String,
) -> Result<(), HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    tokio::task::spawn_blocking(move || delete_auth_secret(&module_id, &pid, &auth_profile))
        .await
        .map_err(|_| HostError::backend("Error al eliminar secreto."))?
}

#[tauri::command]
fn approve_net_host(
    state: State<'_, HostState>,
    module_id: String,
    host: String,
) -> Result<InstalledModuleRecord, HostError> {
    let clean = host.trim().to_ascii_lowercase();
    if clean.is_empty() || clean.contains('/') || clean.contains('*') {
        return Err(HostError::invalid_params("Nombre de host inválido."));
    }
    let mut store = PermissionsStore::load(&state.broker.paths.permissions_path())?;
    let rec = store.modules.get_mut(&module_id).ok_or_else(|| {
        HostError::not_found(format!("La aplicación '{module_id}' no está instalada."))
    })?;
    let net =
        rec.granted_scopes.net.as_mut().ok_or_else(|| {
            HostError::permission_denied("La aplicación no tiene permisos de red.")
        })?;
    if !net.allow_user_urls {
        return Err(HostError::permission_denied(
            "La aplicación no tiene habilitado allow_user_urls.",
        ));
    }
    if !net.approved_user_hosts.contains(&clean) {
        net.approved_user_hosts.push(clean);
    }
    let updated = rec.clone();
    store.save(&state.broker.paths.permissions_path())?;
    Ok(updated)
}

#[tauri::command]
fn get_network_audit(state: State<'_, HostState>, module_id: Option<String>) -> Vec<NetAuditEntry> {
    state.broker.net_limiter.recent_audit(module_id.as_deref())
}

#[tauri::command]
fn clear_network_audit(state: State<'_, HostState>, module_id: Option<String>) {
    state.broker.net_limiter.clear_audit(module_id.as_deref());
}

#[tauri::command]
fn read_profile_logo(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Value, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    let pp = PrintProfile::load_or_default(
        &state
            .broker
            .paths
            .profile_print_profile_path(&module_id, pid),
    );
    let slot = pp
        .logo_slot
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("logo");
    if slot.contains("..") || slot.contains('/') || slot.contains('\\') {
        return Err(HostError::invalid_params("Slot de logo inválido."));
    }
    let assets_dir = state.broker.paths.profile_assets_dir(&module_id, pid);
    for (ext, mime) in [
        (".png", "image/png"),
        (".jpg", "image/jpeg"),
        (".jpeg", "image/jpeg"),
        (".svg", "image/svg+xml"),
    ] {
        let candidate = assets_dir.join(format!("{slot}{ext}"));
        if candidate.is_file() {
            let bytes = std::fs::read(&candidate)
                .map_err(|_| HostError::backend("No se pudo leer el logo del perfil."))?;
            let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes);
            return Ok(json!({ "present": true, "mime": mime, "data_base64": b64 }));
        }
    }
    Ok(json!({ "present": false }))
}

#[tauri::command]
fn remove_profile_logo(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<PrintProfile, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    let pp_path = state
        .broker
        .paths
        .profile_print_profile_path(&module_id, pid);
    let mut pp = PrintProfile::load_or_default(&pp_path);
    let slot = pp.logo_slot.clone().unwrap_or_else(|| "logo".to_string());
    if !slot.contains("..") && !slot.contains('/') && !slot.contains('\\') {
        let assets_dir = state.broker.paths.profile_assets_dir(&module_id, pid);
        for ext in [".png", ".jpg", ".jpeg", ".svg"] {
            let old = assets_dir.join(format!("{slot}{ext}"));
            if old.is_file() {
                let _ = std::fs::remove_file(old);
            }
        }
    }
    pp.logo_slot = None;
    pp.save(&pp_path)?;
    Ok(pp)
}

#[tauri::command]
async fn handle_file_drop(
    state: State<'_, HostState>,
    instance_token: String,
    file_paths: Vec<String>,
) -> Result<Vec<Value>, HostError> {
    let broker = state.broker.clone();
    let paths: Vec<PathBuf> = file_paths.into_iter().map(PathBuf::from).collect();
    tokio::task::spawn_blocking(move || broker.handle_file_drop(&instance_token, paths))
        .await
        .map_err(|_| HostError::backend("Error al procesar archivos arrastrados."))?
}

fn slugify_filename(raw: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
    }
    out.trim_matches('-').to_string()
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn create_backup_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    passphrase: Option<String>,
    write_sha256: Option<bool>,
    comment: Option<String>,
    compression: Option<String>,
) -> Result<Option<BackupMetadata>, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let stamp = chrono::Utc::now().format("%Y-%m-%d");
    // Fase 1 #22: Suggest human-readable .appbackup filename from app name & profile label
    let (app_slug, prof_slug) = PermissionsStore::load(&state.broker.paths.permissions_path())
        .ok()
        .and_then(|s| s.modules.get(&module_id).cloned())
        .map(|rec| {
            let a = slugify_filename(&rec.name);
            let p = rec
                .profiles
                .get(&pid)
                .map(|pr| slugify_filename(&pr.label))
                .unwrap_or_else(|| slugify_filename(&pid));
            (
                if a.is_empty() { module_id.clone() } else { a },
                if p.is_empty() { pid.clone() } else { p },
            )
        })
        .unwrap_or_else(|| (module_id.clone(), pid.clone()));
    let suggested = format!("{app_slug}-{prof_slug}-{stamp}.appbackup");
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Guardar copia de seguridad (.appbackup)")
        .set_file_name(&suggested)
        .add_filter("Respaldo paltaforma", &["appbackup"])
        .save_file(move |fp| {
            let _ = tx.send(fp);
        });

    let picked = rx.await.ok().flatten();
    let Some(fp) = picked else {
        return Ok(None);
    };
    let path = file_path_to_pathbuf(fp)
        .ok_or_else(|| HostError::invalid_params("Ruta de destino inválida."))?;

    let paths = state.broker.paths.clone();
    let pass = passphrase.filter(|s| !s.is_empty());
    let clean_comment = comment
        .map(|c| c.trim().to_string())
        .filter(|c| !c.is_empty());
    let comp = compression.unwrap_or_else(|| "fast".to_string());
    let mod_id_c = module_id.clone();
    let pid_c = pid.clone();
    let dest_c = path.clone();
    let write_sha = write_sha256.unwrap_or(false);
    let meta = tokio::task::spawn_blocking(move || {
        let m = create_appbackup_with_options(
            &paths,
            &mod_id_c,
            &pid_c,
            &dest_c,
            pass.as_deref(),
            clean_comment.as_deref(),
            &comp,
        )?;
        if write_sha {
            let _ = write_sha256_sidecar(&dest_c);
        }
        let _ = mark_profile_backup_now(&paths, &mod_id_c, &pid_c);
        // Fase 9 #421: Record backup operation in per-profile local history
        let size_bytes = std::fs::metadata(&dest_c).map(|mt| mt.len()).unwrap_or(0);
        let file_name = dest_c
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("respaldo.appbackup")
            .to_string();
        let _ = record_backup_history(
            &paths,
            &mod_id_c,
            &pid_c,
            BackupHistoryEntry {
                timestamp: chrono::Utc::now().to_rfc3339(),
                action: "export".to_string(),
                profile_id: pid_c.clone(),
                encrypted: pass.is_some(),
                size_bytes,
                comment: clean_comment.clone(),
                file_name,
            },
        );
        Ok::<BackupMetadata, HostError>(m)
    })
    .await
    .map_err(|_| HostError::backend("Error al crear respaldo."))??;
    state
        .broker
        .ui_sink
        .emit_file_exported(&module_id, "Respaldo .appbackup guardado", &path);
    Ok(Some(meta))
}

#[tauri::command]
async fn restore_backup_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    passphrase: Option<String>,
) -> Result<Option<BackupMetadata>, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegí una copia de seguridad (.appbackup)")
        .add_filter("Respaldo paltaforma", &["appbackup"])
        .pick_file(move |fp| {
            let _ = tx.send(fp);
        });

    let picked = rx.await.ok().flatten();
    let Some(fp) = picked else {
        return Ok(None);
    };
    let path = file_path_to_pathbuf(fp)
        .ok_or_else(|| HostError::invalid_params("Ruta de respaldo inválida."))?;

    let paths = state.broker.paths.clone();
    let pass = passphrase.filter(|s| !s.is_empty());
    let meta = tokio::task::spawn_blocking(move || {
        restore_appbackup_for_profile(&paths, &module_id, &pid, &path, pass.as_deref())
    })
    .await
    .map_err(|_| HostError::backend("Error al restaurar respaldo."))??;
    Ok(Some(meta))
}

#[tauri::command]
async fn read_module_icon(
    state: State<'_, HostState>,
    module_id: String,
) -> Result<tauri::ipc::Response, HostError> {
    let paths = state.broker.paths.clone();
    let bytes = tokio::task::spawn_blocking(move || {
        let store = PermissionsStore::load(&paths.permissions_path())?;
        let rec = store
            .modules
            .get(&module_id)
            .ok_or_else(|| HostError::not_found("Aplicación no instalada."))?;
        let icon_rel = rec
            .icon
            .as_deref()
            .ok_or_else(|| HostError::not_found("La aplicación no declara ícono."))?;
        if icon_rel.contains("..") || icon_rel.starts_with('/') {
            return Err(HostError::permission_denied("Ruta de ícono inválida."));
        }
        let ver_dir = paths.module_version_dir(&rec.module_id, &rec.version);
        let canon_base = std::fs::canonicalize(&ver_dir)
            .map_err(|_| HostError::not_found("Directorio de versión no encontrado."))?;
        let canon_icon = std::fs::canonicalize(ver_dir.join(icon_rel))
            .map_err(|_| HostError::not_found("Ícono no encontrado."))?;
        if !canon_icon.starts_with(&canon_base) || !canon_icon.is_file() {
            return Err(HostError::permission_denied("Acceso fuera del módulo."));
        }
        let data = std::fs::read(&canon_icon)
            .map_err(|_| HostError::backend("No se pudo leer el ícono PNG."))?;
        if data.len() > crate::installer::MAX_ICON_PNG_BYTES
            || !data.starts_with(b"\x89PNG\r\n\x1a\n")
        {
            return Err(HostError::invalid_params("Ícono PNG inválido."));
        }
        Ok::<Vec<u8>, HostError>(data)
    })
    .await
    .map_err(|_| HostError::backend("Error al leer ícono del módulo."))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn get_global_settings(state: State<'_, HostState>) -> GlobalSettings {
    GlobalSettings::load_or_default(&state.broker.paths.settings_path())
}

#[tauri::command]
fn save_global_settings(
    state: State<'_, HostState>,
    settings: GlobalSettings,
) -> Result<GlobalSettings, HostError> {
    let path = state.broker.paths.settings_path();
    settings.save(&path)?;
    Ok(GlobalSettings::load_or_default(&path))
}

#[tauri::command]
fn toggle_favorite_module(
    state: State<'_, HostState>,
    module_id: String,
) -> Result<GlobalSettings, HostError> {
    let path = state.broker.paths.settings_path();
    let mut s = GlobalSettings::load_or_default(&path);
    s.toggle_favorite(&module_id);
    s.save(&path)?;
    Ok(s)
}

#[tauri::command]
fn reorder_favorite_modules(
    state: State<'_, HostState>,
    ordered_ids: Vec<String>,
) -> Result<GlobalSettings, HostError> {
    let path = state.broker.paths.settings_path();
    let mut s = GlobalSettings::load_or_default(&path);
    s.reorder_favorites(ordered_ids);
    s.save(&path)?;
    Ok(s)
}

#[tauri::command]
fn force_exit_app(app: AppHandle, state: State<'_, HostState>) {
    let _ = std::fs::remove_file(state.broker.paths.crash_sentinel_path());
    app.exit(0);
}

#[tauri::command]
fn take_crash_sentinel(state: State<'_, HostState>) -> Option<Value> {
    state
        .previous_crash_session
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
}

#[tauri::command]
fn record_recent_session(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<GlobalSettings, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    let path = state.broker.paths.settings_path();
    let mut s = GlobalSettings::load_or_default(&path);
    s.record_recent(&module_id, pid);
    s.save(&path)?;
    // Fase 2 #93: Record active session in crash sentinel so abrupt crash can offer Safe Mode
    let sentinel_payload = json!({
        "module_id": module_id,
        "profile_id": pid,
        "started_at": chrono::Utc::now().to_rfc3339(),
    });
    if let Ok(bytes) = serde_json::to_vec(&sentinel_payload) {
        let _ =
            crate::plugins::write_file_atomic(&state.broker.paths.crash_sentinel_path(), &bytes);
    }
    rebuild_tray_menu(&app);
    Ok(s)
}

#[tauri::command]
async fn compare_profiles_storage(
    state: State<'_, HostState>,
    module_id: String,
) -> Result<Vec<ProfileStorageComparison>, HostError> {
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || compare_module_profiles_storage(&paths, &module_id))
        .await
        .map_err(|_| HostError::backend("Error al comparar perfiles."))
}

#[tauri::command]
async fn update_app_profile_meta(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: String,
    emoji: Option<String>,
    notes: Option<String>,
) -> Result<ProfileRecord, HostError> {
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || {
        update_profile_meta(&paths, &module_id, &profile_id, emoji, notes)
    })
    .await
    .map_err(|_| HostError::backend("Error al actualizar metadatos del perfil."))?
}

/// Fase 2 #74: Exports only `print_profile.json` + `templates/` (without SQLite DBs) as a reusable ZIP.
#[tauri::command]
async fn export_profile_config_template(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<bool, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let suggested = format!("plantilla-{pid}.zip");
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Exportar configuración y plantillas del perfil (sin DB)")
        .set_file_name(&suggested)
        .add_filter("Plantilla de perfil (.zip)", &["zip"])
        .save_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(false);
    };
    let dest = file_path_to_pathbuf(fp)
        .ok_or_else(|| HostError::invalid_params("Ruta de destino inválida."))?;
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || {
        use std::io::Write;
        let mut buf = std::io::Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut buf);
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            let pp_path = paths.profile_print_profile_path(&module_id, &pid);
            if pp_path.is_file() {
                if let Ok(raw) = std::fs::read(&pp_path) {
                    let _ = zip.start_file("print_profile.json", opts);
                    let _ = zip.write_all(&raw);
                }
            }
            let tpl_dir = paths.profile_templates_dir(&module_id, &pid);
            if let Ok(entries) = std::fs::read_dir(&tpl_dir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.is_file() {
                        if let (Some(name), Ok(raw)) =
                            (p.file_name().and_then(|n| n.to_str()), std::fs::read(&p))
                        {
                            let _ = zip.start_file(format!("templates/{name}"), opts);
                            let _ = zip.write_all(&raw);
                        }
                    }
                }
            }
            zip.finish()
                .map_err(|_| HostError::backend("Error al empaquetar configuración del perfil."))?;
        }
        crate::plugins::write_file_atomic(&dest, buf.get_ref())?;
        Ok::<(), HostError>(())
    })
    .await
    .map_err(|_| HostError::backend("Error al exportar configuración del perfil."))??;
    Ok(true)
}

/// Fase 2 #75: Runs `PRAGMA quick_check` on every SQLite database in the active profile.
#[tauri::command]
async fn quick_check_profile_dbs_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Vec<Value>, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || quick_check_profile_dbs(&paths, &module_id, &pid))
        .await
        .map_err(|_| HostError::backend("Error al verificar integridad SQLite."))?
}

// ===== QoL Category 5: Profiles, Storage & Backups (#41-#50) =====

#[tauri::command]
async fn get_profile_storage_stats(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<ProfileStorageStats, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || compute_profile_storage_stats(&paths, &module_id, &pid))
        .await
        .map_err(|_| HostError::backend("Error al calcular uso de disco."))
}

#[tauri::command]
async fn clear_profile_cache(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<u64, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || clear_profile_net_cache(&paths, &module_id, &pid))
        .await
        .map_err(|_| HostError::backend("Error al limpiar caché de red."))
}

#[tauri::command]
async fn update_app_profile_color(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: String,
    color: Option<String>,
) -> Result<ProfileRecord, HostError> {
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || {
        update_profile_color(&paths, &module_id, &profile_id, color)
    })
    .await
    .map_err(|_| HostError::backend("Error al actualizar color del perfil."))?
}

#[tauri::command]
async fn pick_and_inspect_backup(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    passphrase: Option<String>,
) -> Result<Option<(String, BackupInspection)>, HostError> {
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegí una copia de seguridad (.appbackup) para inspeccionar")
        .add_filter("Respaldo paltaforma", &["appbackup"])
        .pick_file(move |fp| {
            let _ = tx.send(fp);
        });
    let picked = rx.await.ok().flatten();
    let Some(fp) = picked else {
        return Ok(None);
    };
    let path = file_path_to_pathbuf(fp)
        .ok_or_else(|| HostError::invalid_params("Ruta de respaldo inválida."))?;
    let path_str = path.to_string_lossy().to_string();
    let pass = passphrase.filter(|s| !s.is_empty());
    let paths = state.broker.paths.clone();
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let insp = tokio::task::spawn_blocking(move || {
        let mut i = inspect_appbackup(&module_id, &path, pass.as_deref())?;
        if i.unlocked {
            attach_live_row_counts(&paths, &module_id, &pid, &mut i);
        }
        Ok::<BackupInspection, HostError>(i)
    })
    .await
    .map_err(|_| HostError::backend("Error al inspeccionar respaldo."))??;
    Ok(Some((path_str, insp)))
}

#[tauri::command]
async fn inspect_backup_path(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    backup_path: String,
    passphrase: Option<String>,
) -> Result<BackupInspection, HostError> {
    let pass = passphrase.filter(|s| !s.is_empty());
    let paths = state.broker.paths.clone();
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    tokio::task::spawn_blocking(move || {
        let mut i = inspect_appbackup(&module_id, &PathBuf::from(backup_path), pass.as_deref())?;
        if i.unlocked {
            attach_live_row_counts(&paths, &module_id, &pid, &mut i);
        }
        Ok::<BackupInspection, HostError>(i)
    })
    .await
    .map_err(|_| HostError::backend("Error al inspeccionar respaldo."))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn restore_backup_from_path(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    backup_path: String,
    passphrase: Option<String>,
    create_new_profile_label: Option<String>,
    selection: Option<RestoreSelection>,
) -> Result<Value, HostError> {
    let paths = state.broker.paths.clone();
    let pass = passphrase.filter(|s| !s.is_empty());
    let mut target_pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    if let Some(label) = create_new_profile_label.filter(|l| !l.trim().is_empty()) {
        let slug = format!("rest_{}", chrono::Utc::now().format("%m%d%H%M"));
        let paths_c = paths.clone();
        let mod_c = module_id.clone();
        let slug_c = slug.clone();
        tokio::task::spawn_blocking(move || {
            create_profile(&paths_c, &mod_c, &slug_c, label.trim())
        })
        .await
        .map_err(|_| HostError::backend("Error al crear perfil para restauración."))??;
        target_pid = slug;
    } else {
        state.broker.unload_profile(&module_id, &target_pid);
    }

    let pid_c = target_pid.clone();
    let sel = selection.unwrap_or_default();
    let meta = tokio::task::spawn_blocking(move || {
        let bp = PathBuf::from(&backup_path);
        let size_bytes = std::fs::metadata(&bp).map(|mt| mt.len()).unwrap_or(0);
        let file_name = bp
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("respaldo.appbackup")
            .to_string();
        let m = restore_appbackup_selective(&paths, &module_id, &pid_c, &bp, pass.as_deref(), sel)?;
        let _ = record_backup_history(
            &paths,
            &module_id,
            &pid_c,
            BackupHistoryEntry {
                timestamp: chrono::Utc::now().to_rfc3339(),
                action: "restore".to_string(),
                profile_id: pid_c.clone(),
                encrypted: pass.is_some(),
                size_bytes,
                comment: m.comment.clone(),
                file_name,
            },
        );
        Ok::<BackupMetadata, HostError>(m)
    })
    .await
    .map_err(|_| HostError::backend("Error al restaurar respaldo."))??;

    Ok(json!({
        "profile_id": target_pid,
        "metadata": meta,
    }))
}

#[tauri::command]
async fn pick_auto_backup_dir(
    app: AppHandle,
    state: State<'_, HostState>,
) -> Result<Option<String>, HostError> {
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegí la carpeta para respaldos automáticos rotativos")
        .pick_folder(move |fp| {
            let _ = tx.send(fp);
        });
    let picked = rx.await.ok().flatten();
    let Some(fp) = picked else {
        return Ok(None);
    };
    let path =
        file_path_to_pathbuf(fp).ok_or_else(|| HostError::invalid_params("Carpeta inválida."))?;
    let dir_str = path.to_string_lossy().to_string();
    let spath = state.broker.paths.settings_path();
    let mut s = GlobalSettings::load_or_default(&spath);
    s.auto_backup_dir = Some(dir_str.clone());
    s.save(&spath)?;
    Ok(Some(dir_str))
}

#[tauri::command]
async fn run_auto_backup_now(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Value, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let settings = GlobalSettings::load_or_default(&state.broker.paths.settings_path());
    let dir_str = settings.auto_backup_dir.ok_or_else(|| {
        HostError::invalid_params("Primero elegí una carpeta de respaldos automáticos.")
    })?;
    let target_dir = PathBuf::from(&dir_str);
    let stamp = chrono::Utc::now().format("%Y%m%dT%H%M%SZ");
    let dest = target_dir.join(format!("{module_id}-{pid}-auto-{stamp}.appbackup"));
    let paths = state.broker.paths.clone();
    let mod_c = module_id.clone();
    let pid_c = pid.clone();
    let dest_c = dest.clone();
    let meta = tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(&target_dir).map_err(|_| {
            HostError::backend("No se pudo crear carpeta de respaldos automáticos.")
        })?;
        // Fase 5 #221: Encrypt rotating auto-backup using OS keychain passphrase when enabled
        let auto_pass = if settings.auto_backup_encrypt {
            get_auto_backup_passphrase()
        } else {
            None
        };
        let m =
            create_appbackup_for_profile(&paths, &mod_c, &pid_c, &dest_c, auto_pass.as_deref())?;
        let _ = mark_profile_backup_now(&paths, &mod_c, &pid_c);
        // Fase 6 #273: Rotate keeping user-configured retention (2..=30 copies)
        let prefix = format!("{mod_c}-{pid_c}-auto-");
        let _ = rotate_auto_backups(&target_dir, &prefix, settings.auto_backup_retention);
        Ok::<BackupMetadata, HostError>(m)
    })
    .await
    .map_err(|_| HostError::backend("Error en respaldo automático."))??;
    Ok(json!({ "path": dest.to_string_lossy(), "metadata": meta }))
}

#[tauri::command]
fn list_profile_db_backups(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Vec<DbBackupEntry> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    list_db_backups(&state.broker.paths, &module_id, pid)
}

#[tauri::command]
async fn restore_profile_db_backup(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    file_name: String,
) -> Result<String, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    state.broker.unload_profile(&module_id, &pid);
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || restore_db_backup(&paths, &module_id, &pid, &file_name))
        .await
        .map_err(|_| HostError::backend("Error al restaurar respaldo automático .db."))?
}

#[tauri::command]
async fn optimize_profile_db(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Value, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || optimize_profile_databases(&paths, &module_id, &pid))
        .await
        .map_err(|_| HostError::backend("Error al compactar base de datos SQLite."))?
}

// ===== QoL Category 7: Folders, Private Files, Reveal & Drop .palta (#62, #63, #67, #69) =====

#[tauri::command]
fn list_granted_folders(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Vec<PersistentFolderStatus> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    list_granted_folders_for_profile(&state.broker.paths, &module_id, pid)
}

#[tauri::command]
fn revoke_granted_folder(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    folder_id: String,
) -> Result<bool, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    revoke_granted_folder_for_profile(&state.broker.paths, &module_id, pid, &folder_id)
}

#[tauri::command]
fn rename_granted_folder(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    folder_id: String,
    new_label: String,
) -> Result<bool, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    rename_granted_folder_for_profile(&state.broker.paths, &module_id, pid, &folder_id, &new_label)
}

#[tauri::command]
fn open_granted_folder_in_explorer(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    folder_id: String,
) -> Result<(), HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    let dir = resolve_granted_folder_path(&state.broker.paths, &module_id, pid, &folder_id)?;
    app.opener()
        .open_path(dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|_| HostError::backend("No se pudo abrir la carpeta en el explorador."))?;
    Ok(())
}

#[tauri::command]
fn read_private_file_preview(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    key: String,
) -> Result<Value, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    read_private_file_preview_for_profile(&state.broker.paths, &module_id, pid, &key)
}

#[tauri::command]
fn delete_private_files_batch(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    keys: Vec<String>,
) -> Result<usize, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    delete_private_files_batch_for_profile(&state.broker.paths, &module_id, pid, &keys)
}

#[tauri::command]
async fn handle_file_drop_detailed(
    state: State<'_, HostState>,
    instance_token: String,
    file_paths: Vec<String>,
) -> Result<Value, HostError> {
    let broker = state.broker.clone();
    let paths: Vec<PathBuf> = file_paths.into_iter().map(PathBuf::from).collect();
    tokio::task::spawn_blocking(move || broker.handle_file_drop_detailed(&instance_token, paths))
        .await
        .map_err(|_| HostError::backend("Error al procesar archivos arrastrados."))?
}

#[tauri::command]
fn list_private_files(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Vec<PrivateFileInfo> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    list_private_files_for_profile(&state.broker.paths, &module_id, pid)
}

#[tauri::command]
fn delete_private_file(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    key: String,
) -> Result<bool, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    delete_private_file_for_profile(&state.broker.paths, &module_id, pid, &key)
}

#[tauri::command]
async fn export_private_file_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    key: String,
) -> Result<bool, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let suggested = std::path::Path::new(&key)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("archivo.bin")
        .to_string();
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Guardar copia del archivo privado")
        .set_file_name(&suggested)
        .save_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(false);
    };
    let dest = file_path_to_pathbuf(fp)
        .ok_or_else(|| HostError::invalid_params("Ruta de destino inválida."))?;
    let paths = state.broker.paths.clone();
    let dest_c = dest.clone();
    tokio::task::spawn_blocking(move || {
        let bytes = read_private_file_for_profile(&paths, &module_id, &pid, &key)?;
        crate::plugins::write_file_atomic(&dest_c, &bytes)
    })
    .await
    .map_err(|_| HostError::backend("Error al exportar archivo privado."))??;
    state
        .broker
        .ui_sink
        .emit_file_exported("host", "Archivo privado guardado", &dest);
    Ok(true)
}

#[tauri::command]
fn reveal_in_explorer(app: AppHandle, path: String) -> Result<(), HostError> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err(HostError::not_found("La ruta indicada ya no existe."));
    }
    app.opener()
        .reveal_item_in_dir(&p)
        .map_err(|_| HostError::backend("No se pudo abrir la carpeta contenedora."))
}

#[tauri::command]
async fn inspect_zip_path(
    state: State<'_, HostState>,
    zip_path: String,
) -> Result<(String, InstallInspection), HostError> {
    let paths = state.broker.paths.clone();
    let lock = state.runtime_lock.clone();
    let p = PathBuf::from(&zip_path);
    let inspection = tokio::task::spawn_blocking(move || inspect_local_zip(&paths, &p, &lock))
        .await
        .map_err(|_| HostError::backend("Error al inspeccionar paquete arrastrado."))??;
    Ok((zip_path, inspection))
}

// ===== QoL Category 8: Offline, Keychain Status, Granular Hosts, Diagnostics, Re-grant (#72-#80) =====

#[tauri::command]
fn set_offline_mode(
    app: AppHandle,
    state: State<'_, HostState>,
    offline: bool,
) -> Result<GlobalSettings, HostError> {
    state.broker.set_offline_mode(offline);
    let path = state.broker.paths.settings_path();
    let mut s = GlobalSettings::load_or_default(&path);
    s.offline_mode = offline;
    s.save(&path)?;
    rebuild_tray_menu(&app);
    log_event(
        &state.broker.paths,
        "info",
        "net",
        if offline {
            "Modo sin conexión activado"
        } else {
            "Modo sin conexión desactivado"
        },
    );
    Ok(s)
}

#[tauri::command]
async fn check_auth_profile_status(
    module_id: String,
    profile_id: Option<String>,
    auth_profiles: Vec<String>,
) -> Result<std::collections::BTreeMap<String, bool>, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    tokio::task::spawn_blocking(move || {
        let mut out = std::collections::BTreeMap::new();
        for name in auth_profiles {
            let ok = check_auth_secret_configured(&module_id, &pid, &name);
            out.insert(name, ok);
        }
        out
    })
    .await
    .map_err(|_| HostError::backend("Error al verificar credenciales del llavero."))
}

#[tauri::command]
fn revoke_approved_net_host(
    state: State<'_, HostState>,
    module_id: String,
    host: String,
) -> Result<InstalledModuleRecord, HostError> {
    let clean = host.trim().to_ascii_lowercase();
    let mut store = PermissionsStore::load(&state.broker.paths.permissions_path())?;
    let rec = store
        .modules
        .get_mut(&module_id)
        .ok_or_else(|| HostError::not_found("Aplicación no instalada."))?;
    let net =
        rec.granted_scopes.net.as_mut().ok_or_else(|| {
            HostError::permission_denied("La aplicación no tiene permisos de red.")
        })?;
    net.approved_user_hosts
        .retain(|h| !h.eq_ignore_ascii_case(&clean));
    let updated = rec.clone();
    store.save(&state.broker.paths.permissions_path())?;
    Ok(updated)
}

#[tauri::command]
async fn get_network_diagnostics(state: State<'_, HostState>) -> Result<Value, HostError> {
    Ok(network_diagnostics(&state.broker.net_limiter, state.broker.is_offline_mode()).await)
}

#[tauri::command]
fn approve_net_host_session(
    state: State<'_, HostState>,
    module_id: String,
    host: String,
) -> Result<(), HostError> {
    let clean = host.trim().to_ascii_lowercase();
    if clean.is_empty() || clean.contains('/') || clean.contains('*') {
        return Err(HostError::invalid_params("Nombre de host inválido."));
    }
    state
        .broker
        .net_limiter
        .approve_session_host(&module_id, &clean);
    Ok(())
}

#[tauri::command]
fn get_network_host_stats(
    state: State<'_, HostState>,
    module_id: Option<String>,
) -> Vec<HostNetStats> {
    state.broker.net_limiter.stats_by_host(module_id.as_deref())
}

#[tauri::command]
fn invalidate_host_net_cache(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    host: String,
) -> usize {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    invalidate_net_cache_for_host(&state.broker.paths, &module_id, pid, &host)
}

#[tauri::command]
async fn check_local_hosts_reachability_cmd(hosts: Vec<String>) -> Result<Vec<Value>, HostError> {
    Ok(check_local_hosts_reachability(&hosts).await)
}

/// Fase 2 #96: Computes latest modification timestamp (epoch ms) of Python/TOML/HTML files in a Dev folder.
#[tauri::command]
fn check_dev_dir_mtime(dir_path: String) -> Result<u64, HostError> {
    let root = PathBuf::from(&dir_path);
    if !root.is_dir() {
        return Ok(0);
    }
    fn walk_max_ms(dir: &std::path::Path, best: &mut u64) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                if let Some(n) = p.file_name().and_then(|s| s.to_str()) {
                    if !matches!(n, ".git" | "__pycache__" | "node_modules" | ".venv") {
                        walk_max_ms(&p, best);
                    }
                }
            } else if p.is_file() {
                if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                    if matches!(ext, "py" | "toml" | "html" | "js" | "css" | "typ") {
                        if let Ok(m) = std::fs::metadata(&p).and_then(|m| m.modified()) {
                            if let Ok(dur) = m.duration_since(std::time::UNIX_EPOCH) {
                                let ms = dur.as_millis() as u64;
                                if ms > *best {
                                    *best = ms;
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    let mut best = 0u64;
    walk_max_ms(&root, &mut best);
    Ok(best)
}

#[tauri::command]
fn restore_module_permission(
    state: State<'_, HostState>,
    module_id: String,
    capability: String,
) -> Result<InstalledModuleRecord, HostError> {
    let manifest_path = state.broker.paths.module_manifest_path(&module_id);
    let raw = std::fs::read_to_string(&manifest_path)
        .map_err(|_| HostError::not_found("No se encontró manifest.toml del módulo instalado."))?;
    let (_manifest, declared) =
        ModuleManifest::parse_and_validate(&raw, &state.runtime_lock.allowed_packages_set())?;

    let mut store = PermissionsStore::load(&state.broker.paths.permissions_path())?;
    let rec = store
        .modules
        .get_mut(&module_id)
        .ok_or_else(|| HostError::not_found("Aplicación no instalada."))?;

    match capability.as_str() {
        "native.net" => {
            rec.granted_scopes.net = Some(declared.net.ok_or_else(|| {
                HostError::invalid_params("El manifiesto original no declara [permissions.net].")
            })?);
        }
        "native.files" => {
            rec.granted_scopes.files = Some(declared.files.ok_or_else(|| {
                HostError::invalid_params("El manifiesto original no declara [permissions.files].")
            })?);
        }
        "native.folders" => {
            rec.granted_scopes.folders = Some(declared.folders.ok_or_else(|| {
                HostError::invalid_params(
                    "El manifiesto original no declara [permissions.folders].",
                )
            })?);
        }
        "native.typst" => {
            rec.granted_scopes.typst = Some(declared.typst.ok_or_else(|| {
                HostError::invalid_params("El manifiesto original no declara [permissions.typst].")
            })?);
        }
        "native.sqlite" => {
            if declared.sqlite.is_empty() {
                return Err(HostError::invalid_params(
                    "El manifiesto original no declara [permissions.sqlite].",
                ));
            }
            rec.granted_scopes.sqlite = declared.sqlite;
        }
        "native.sidecar" => {
            rec.granted_scopes.sidecar = Some(declared.sidecar.ok_or_else(|| {
                HostError::invalid_params(
                    "El manifiesto original no declara [permissions.sidecar].",
                )
            })?);
        }
        "native.exchange" => {
            rec.granted_scopes.exchange = Some(declared.exchange.ok_or_else(|| {
                HostError::invalid_params(
                    "El manifiesto original no declara [permissions.exchange].",
                )
            })?);
        }
        _ => return Err(HostError::invalid_params("Capacidad inválida.")),
    }

    let updated = rec.clone();
    store.save(&state.broker.paths.permissions_path())?;
    Ok(updated)
}

#[tauri::command]
fn get_module_declared_capabilities(
    state: State<'_, HostState>,
    module_id: String,
) -> Result<Vec<String>, HostError> {
    let manifest_path = state.broker.paths.module_manifest_path(&module_id);
    let raw = std::fs::read_to_string(&manifest_path)
        .map_err(|_| HostError::not_found("No se encontró manifest.toml."))?;
    let (_m, declared) =
        ModuleManifest::parse_and_validate(&raw, &state.runtime_lock.allowed_packages_set())?;
    let mut caps = Vec::new();
    if !declared.sqlite.is_empty() {
        caps.push("native.sqlite".into());
    }
    if declared.typst.is_some() {
        caps.push("native.typst".into());
    }
    if declared.net.is_some() {
        caps.push("native.net".into());
    }
    if declared.files.is_some() {
        caps.push("native.files".into());
    }
    if declared.folders.is_some() {
        caps.push("native.folders".into());
    }
    if declared.sidecar.is_some() {
        caps.push("native.sidecar".into());
    }
    if declared.exchange.is_some() {
        caps.push("native.exchange".into());
    }
    Ok(caps)
}

// ===== Fase 4 — Intercambio Mediado entre Aplicaciones (Estrategia B, SPEC.md §12.5) =====

#[tauri::command]
fn exchange_list_providers_for_schema(
    state: State<'_, HostState>,
    schema: String,
    target_module_id: String,
    target_profile_id: String,
) -> Result<Vec<ExchangeProviderCandidate>, HostError> {
    list_providers_for_schema(
        &state.broker.paths,
        &schema,
        &target_module_id,
        &target_profile_id,
    )
}

#[tauri::command]
fn exchange_list_links(state: State<'_, HostState>) -> Result<Vec<ExchangeLinkSummary>, HostError> {
    list_all_links_enriched(&state.broker.paths)
}

#[tauri::command]
fn exchange_create_link(
    state: State<'_, HostState>,
    source_module_id: String,
    source_profile_id: String,
    feed_id: String,
    target_module_id: String,
    target_profile_id: String,
    acknowledge_local_to_net: bool,
) -> Result<ExchangeLinkRecord, HostError> {
    let created = ExchangeLinksStore::create_link(
        &state.broker.paths,
        &source_module_id,
        &source_profile_id,
        &feed_id,
        &target_module_id,
        &target_profile_id,
        acknowledge_local_to_net,
    )?;
    log_event(
        &state.broker.paths,
        "info",
        "exchange",
        &format!(
            "Vínculo creado: {} ({}) [{}] -> {} ({})",
            source_module_id, source_profile_id, feed_id, target_module_id, target_profile_id
        ),
    );
    Ok(created)
}

#[tauri::command]
fn exchange_set_link_status(
    state: State<'_, HostState>,
    link_id: String,
    status: ExchangeLinkStatus,
) -> Result<ExchangeLinkRecord, HostError> {
    ExchangeLinksStore::set_link_status(&state.broker.paths, &link_id, status)
}

#[tauri::command]
fn exchange_revoke_link(state: State<'_, HostState>, link_id: String) -> Result<bool, HostError> {
    let removed = ExchangeLinksStore::revoke_link(&state.broker.paths, &link_id)?;
    if removed {
        log_event(
            &state.broker.paths,
            "info",
            "exchange",
            &format!("Vínculo revocado: {link_id}"),
        );
    }
    Ok(removed)
}

#[tauri::command]
fn exchange_get_audit(
    state: State<'_, HostState>,
    limit: Option<usize>,
) -> Result<Vec<ExchangeAuditEntry>, HostError> {
    read_exchange_audit(&state.broker.paths, limit.unwrap_or(100))
}

#[tauri::command]
fn exchange_clear_audit(state: State<'_, HostState>) -> Result<(), HostError> {
    clear_exchange_audit(&state.broker.paths)
}

// ===== Fase 4 QoL (#151-#200) Host Commands =====

#[tauri::command]
fn set_profile_archived_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: String,
    archived: bool,
) -> Result<ProfileRecord, HostError> {
    set_profile_archived(&state.broker.paths, &module_id, &profile_id, archived)
}

#[tauri::command]
fn set_profile_offline_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: String,
    always_offline: bool,
) -> Result<ProfileRecord, HostError> {
    set_profile_offline(&state.broker.paths, &module_id, &profile_id, always_offline)
}

#[tauri::command]
fn list_template_history_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    name: String,
) -> Result<Vec<TypstTemplateVersion>, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    list_template_history(&state.broker.paths, &module_id, pid, &name)
}

#[tauri::command]
fn restore_template_version_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    name: String,
    version_id: String,
) -> Result<String, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    restore_template_version(&state.broker.paths, &module_id, pid, &name, &version_id)
}

#[tauri::command]
async fn export_typst_template_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    name: String,
) -> Result<bool, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let src = read_profile_template(&state.broker.paths, &module_id, &pid, &name)?;
    let suggested = format!("{}.typ", name.trim_end_matches(".typ"));
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Exportar plantilla Typst (.typ)")
        .set_file_name(&suggested)
        .add_filter("Plantilla Typst", &["typ"])
        .save_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(false);
    };
    let dest = file_path_to_pathbuf(fp)
        .ok_or_else(|| HostError::invalid_params("Ruta destino inválida."))?;
    crate::plugins::write_file_atomic(&dest, src.as_bytes())?;
    Ok(true)
}

#[tauri::command]
async fn import_typst_template_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Option<TypstTemplateInfo>, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Importar plantilla Typst (.typ)")
        .add_filter("Plantilla Typst", &["typ"])
        .pick_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let path = file_path_to_pathbuf(fp)
        .ok_or_else(|| HostError::invalid_params("Ruta de plantilla inválida."))?;
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("importada")
        .to_ascii_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect::<String>();
    let source = std::fs::read_to_string(&path)
        .map_err(|_| HostError::backend("No se pudo leer el archivo .typ seleccionado."))?;
    let saved = save_profile_template(&state.broker.paths, &module_id, &pid, &stem, &source)?;
    Ok(Some(saved))
}

#[tauri::command]
async fn export_private_files_zip_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<usize, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let suggested = format!(
        "{}-{}-archivos.zip",
        slugify_filename(&module_id),
        slugify_filename(&pid)
    );
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Exportar archivos privados (.zip)")
        .set_file_name(&suggested)
        .add_filter("Archivo ZIP", &["zip"])
        .save_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(0);
    };
    let dest = file_path_to_pathbuf(fp)
        .ok_or_else(|| HostError::invalid_params("Ruta destino inválida."))?;
    let paths = state.broker.paths.clone();
    let dest_c = dest.clone();
    let count = tokio::task::spawn_blocking(move || {
        export_private_files_zip_for_profile(&paths, &module_id, &pid, &dest_c)
    })
    .await
    .map_err(|_| HostError::backend("Error al empaquetar archivos privados."))??;
    state
        .broker
        .ui_sink
        .emit_file_exported("host", "Archivos privados exportados (.zip)", &dest);
    Ok(count)
}

#[tauri::command]
fn read_private_image_preview(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    key: String,
) -> Result<Value, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    read_private_image_preview_for_profile(&state.broker.paths, &module_id, pid, &key)
}

#[tauri::command]
fn set_tray_unread_count(app: AppHandle, count: usize) -> Result<(), HostError> {
    if let Some(tray) = app.tray_by_id("main-tray") {
        let tip = if count > 0 {
            format!("paltaforma — {count} mensaje(s) sin leer")
        } else {
            "paltaforma".to_string()
        };
        let _ = tray.set_tooltip(Some(&tip));
    }
    Ok(())
}

#[tauri::command]
fn check_disk_space_mb(state: State<'_, HostState>) -> Value {
    let free_bytes = get_disk_free_bytes(&state.broker.paths.root);
    let free_mb = free_bytes.map(|b| b / (1024 * 1024));
    let low_space_warning = free_mb.is_some_and(|mb| mb < 500);
    json!({
        "free_mb": free_mb,
        "low_space_warning": low_space_warning,
    })
}

// ===== Fase 5 QoL (#201-#250) Host Commands =====

#[tauri::command]
async fn set_auto_backup_passphrase_cmd(
    state: State<'_, HostState>,
    passphrase: String,
) -> Result<GlobalSettings, HostError> {
    tokio::task::spawn_blocking(move || set_auto_backup_passphrase(&passphrase))
        .await
        .map_err(|_| HostError::backend("Error al guardar clave de auto-respaldo."))??;
    let spath = state.broker.paths.settings_path();
    let mut s = GlobalSettings::load_or_default(&spath);
    s.auto_backup_encrypt = true;
    s.save(&spath)?;
    Ok(s)
}

#[tauri::command]
async fn delete_auto_backup_passphrase_cmd(
    state: State<'_, HostState>,
) -> Result<GlobalSettings, HostError> {
    tokio::task::spawn_blocking(delete_auto_backup_passphrase)
        .await
        .map_err(|_| HostError::backend("Error al borrar clave de auto-respaldo."))??;
    let spath = state.broker.paths.settings_path();
    let mut s = GlobalSettings::load_or_default(&spath);
    s.auto_backup_encrypt = false;
    s.save(&spath)?;
    Ok(s)
}

#[tauri::command]
async fn has_auto_backup_passphrase_cmd() -> Result<bool, HostError> {
    tokio::task::spawn_blocking(|| get_auto_backup_passphrase().is_some())
        .await
        .map_err(|_| HostError::backend("Error al consultar llavero."))
}

#[tauri::command]
async fn check_latest_auto_backup_health_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Value, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let settings = GlobalSettings::load_or_default(&state.broker.paths.settings_path());
    let Some(dir_str) = settings.auto_backup_dir else {
        return Ok(json!({
            "found": false,
            "integrity_ok": false,
            "message": "Sin carpeta de respaldos automáticos configurada."
        }));
    };
    let dir = PathBuf::from(dir_str);
    tokio::task::spawn_blocking(move || {
        check_latest_auto_backup_health(&dir, &module_id, &pid, None)
    })
    .await
    .map_err(|_| HostError::backend("Error al verificar salud del respaldo automático."))
}

#[tauri::command]
async fn rekey_backup_dialog(
    app: AppHandle,
    old_passphrase: Option<String>,
    new_passphrase: Option<String>,
) -> Result<Option<Value>, HostError> {
    let (tx1, rx1) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegí el respaldo .appbackup a recifrar")
        .add_filter("Respaldo paltaforma", &["appbackup"])
        .pick_file(move |fp| {
            let _ = tx1.send(fp);
        });
    let Some(src_fp) = rx1.await.ok().flatten() else {
        return Ok(None);
    };
    let src_path = file_path_to_pathbuf(src_fp)
        .ok_or_else(|| HostError::invalid_params("Ruta de respaldo origen inválida."))?;

    let suggested = src_path
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.replace(".appbackup", "-nueva-clave.appbackup"))
        .unwrap_or_else(|| "respaldo-recifrado.appbackup".to_string());
    let (tx2, rx2) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Guardar respaldo recifrado (.appbackup)")
        .set_file_name(&suggested)
        .add_filter("Respaldo paltaforma", &["appbackup"])
        .save_file(move |fp| {
            let _ = tx2.send(fp);
        });
    let Some(dst_fp) = rx2.await.ok().flatten() else {
        return Ok(None);
    };
    let dst_path = file_path_to_pathbuf(dst_fp)
        .ok_or_else(|| HostError::invalid_params("Ruta destino inválida."))?;

    let res = tokio::task::spawn_blocking(move || {
        rekey_appbackup(
            &src_path,
            old_passphrase.as_deref(),
            new_passphrase.as_deref(),
            &dst_path,
        )
    })
    .await
    .map_err(|_| HostError::backend("Error al recifrar respaldo."))??;
    Ok(Some(res))
}

#[tauri::command]
async fn export_profiles_inventory_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
) -> Result<bool, HostError> {
    let paths = state.broker.paths.clone();
    let inventory = tokio::task::spawn_blocking(move || build_profiles_inventory_json(&paths))
        .await
        .map_err(|_| HostError::backend("Error al construir inventario de perfiles."))??;
    let stamp = chrono::Utc::now().format("%Y%m%d");
    let suggested = format!("paltaforma-inventario-perfiles-{stamp}.json");
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Exportar inventario de perfiles y cuotas (JSON)")
        .set_file_name(&suggested)
        .add_filter("JSON", &["json"])
        .save_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(false);
    };
    let dest = file_path_to_pathbuf(fp)
        .ok_or_else(|| HostError::invalid_params("Ruta destino inválida."))?;
    let bytes = serde_json::to_vec_pretty(&inventory)
        .map_err(|_| HostError::backend("Error al serializar inventario JSON."))?;
    crate::plugins::write_file_atomic(&dest, &bytes)?;
    Ok(true)
}

#[tauri::command]
async fn pick_and_set_profile_signature(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Option<PrintProfile>, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegí una imagen de firma gráfica (PNG, JPG o SVG)")
        .add_filter("Firma gráfica", &["png", "jpg", "jpeg", "svg"])
        .pick_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let src_path = file_path_to_pathbuf(fp)
        .ok_or_else(|| HostError::invalid_params("Ruta de firma inválida."))?;
    let paths = state.broker.paths.clone();
    let updated = tokio::task::spawn_blocking(move || {
        let ext = src_path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| format!(".{}", e.to_ascii_lowercase()))
            .unwrap_or_default();
        if !matches!(ext.as_str(), ".png" | ".jpg" | ".jpeg" | ".svg") {
            return Err(HostError::invalid_params(
                "La firma debe ser .png, .jpg, .jpeg o .svg.",
            ));
        }
        crate::plugins::files::validate_file_signature(&src_path, &ext)?;
        let raw = std::fs::read(&src_path)
            .map_err(|_| HostError::backend("No se pudo leer la imagen de firma."))?;
        if (raw.len() as u64) > crate::plugins::files::MAX_ASSET_BYTES {
            return Err(HostError::quota_exceeded(
                "La firma supera el límite de 2 MB.",
            ));
        }
        let out_bytes = if ext == ".svg" {
            let s = String::from_utf8(raw)
                .map_err(|_| HostError::invalid_params("El SVG no es UTF-8 válido."))?;
            crate::plugins::files::sanitize_svg_allowlist(&s)?.into_bytes()
        } else {
            raw
        };
        let assets_dir = paths.profile_assets_dir(&module_id, &pid);
        std::fs::create_dir_all(&assets_dir)
            .map_err(|_| HostError::backend("No se pudo crear directorio de assets."))?;
        for old_ext in [".png", ".jpg", ".jpeg", ".svg"] {
            let old = assets_dir.join(format!("signature{old_ext}"));
            if old.is_file() {
                let _ = std::fs::remove_file(old);
            }
        }
        crate::plugins::write_file_atomic(&assets_dir.join(format!("signature{ext}")), &out_bytes)?;
        let pp_path = paths.profile_print_profile_path(&module_id, &pid);
        let mut pp = PrintProfile::load_or_default(&pp_path);
        pp.signature_slot = Some("signature".to_string());
        pp.include_branding = true;
        pp.save(&pp_path)?;
        Ok::<PrintProfile, HostError>(pp)
    })
    .await
    .map_err(|_| HostError::backend("Error al guardar firma del perfil."))??;
    Ok(Some(updated))
}

#[tauri::command]
fn read_profile_signature(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Value, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    let pp = PrintProfile::load_or_default(
        &state
            .broker
            .paths
            .profile_print_profile_path(&module_id, pid),
    );
    let slot = pp
        .signature_slot
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("signature");
    if slot.contains("..") || slot.contains('/') || slot.contains('\\') {
        return Err(HostError::invalid_params("Slot de firma inválido."));
    }
    let assets_dir = state.broker.paths.profile_assets_dir(&module_id, pid);
    for (ext, mime) in [
        (".png", "image/png"),
        (".jpg", "image/jpeg"),
        (".jpeg", "image/jpeg"),
        (".svg", "image/svg+xml"),
    ] {
        let candidate = assets_dir.join(format!("{slot}{ext}"));
        if candidate.is_file() {
            let bytes = std::fs::read(&candidate)
                .map_err(|_| HostError::backend("No se pudo leer la firma del perfil."))?;
            let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes);
            return Ok(json!({ "present": true, "mime": mime, "data_base64": b64 }));
        }
    }
    Ok(json!({ "present": false }))
}

#[tauri::command]
fn remove_profile_signature(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<PrintProfile, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    let pp_path = state
        .broker
        .paths
        .profile_print_profile_path(&module_id, pid);
    let mut pp = PrintProfile::load_or_default(&pp_path);
    let slot = pp
        .signature_slot
        .clone()
        .unwrap_or_else(|| "signature".to_string());
    if !slot.contains("..") && !slot.contains('/') && !slot.contains('\\') {
        let assets_dir = state.broker.paths.profile_assets_dir(&module_id, pid);
        for ext in [".png", ".jpg", ".jpeg", ".svg"] {
            let old = assets_dir.join(format!("{slot}{ext}"));
            if old.is_file() {
                let _ = std::fs::remove_file(old);
            }
        }
    }
    pp.signature_slot = None;
    pp.save(&pp_path)?;
    Ok(pp)
}

#[tauri::command]
fn get_private_file_sha256(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    key: String,
) -> Result<Value, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    compute_private_file_sha256_for_profile(&state.broker.paths, &module_id, pid, &key)
}

#[tauri::command]
async fn check_keychain_health_cmd() -> Result<Value, HostError> {
    tokio::task::spawn_blocking(check_keychain_health)
        .await
        .map_err(|_| HostError::backend("Error al diagnosticar llavero del sistema."))
}

#[tauri::command]
fn read_host_log_tail_cmd(
    state: State<'_, HostState>,
    max_lines: Option<usize>,
    level_filter: Option<String>,
) -> Vec<Value> {
    read_host_log_tail(
        &state.broker.paths,
        max_lines.unwrap_or(200),
        level_filter.as_deref(),
    )
}

#[tauri::command]
async fn verify_pyodide_integrity_cmd(
    state: State<'_, HostState>,
    purge_corrupted: Option<bool>,
) -> Result<RuntimeIntegrityReport, HostError> {
    let paths = state.broker.paths.clone();
    let lock = state.runtime_lock.clone();
    let purge = purge_corrupted.unwrap_or(false);
    tokio::task::spawn_blocking(move || verify_runtime_integrity(&paths, &lock, purge))
        .await
        .map_err(|_| HostError::backend("Error al comprobar integridad de Pyodide."))
}

#[tauri::command]
async fn ping_sidecar_cmd(
    state: State<'_, HostState>,
    sidecar_name: String,
) -> Result<Value, HostError> {
    ping_registered_sidecar(&state.broker.paths, &sidecar_name).await
}

// ===== QoL Category 9 & 10: Logs, Dev Hot Reload, Signed Registry, Sidecar Assistant, Host Update (#90, #92, #97-#99) =====

#[tauri::command]
fn open_logs_folder(app: AppHandle, state: State<'_, HostState>) -> Result<String, HostError> {
    let logs_dir = state.broker.paths.logs_dir();
    std::fs::create_dir_all(&logs_dir)
        .map_err(|_| HostError::backend("No se pudo crear la carpeta de logs."))?;
    log_event(
        &state.broker.paths,
        "info",
        "host",
        "Carpeta de logs abierta por el usuario",
    );
    app.opener()
        .open_path(logs_dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|_| HostError::backend("No se pudo abrir la carpeta de logs."))?;
    Ok(logs_dir.to_string_lossy().to_string())
}

#[tauri::command]
async fn pick_and_load_local_dev_dir(
    app: AppHandle,
    state: State<'_, HostState>,
) -> Result<Option<(String, InstalledModuleRecord)>, HostError> {
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegí la carpeta local de tu módulo (con module.toml)")
        .pick_folder(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let dir =
        file_path_to_pathbuf(fp).ok_or_else(|| HostError::invalid_params("Carpeta inválida."))?;
    let dir_str = dir.to_string_lossy().to_string();
    let paths = state.broker.paths.clone();
    let lock = state.runtime_lock.clone();
    let rec = tokio::task::spawn_blocking(move || install_or_reload_local_dir(&paths, &dir, &lock))
        .await
        .map_err(|_| HostError::backend("Error al cargar carpeta local de desarrollo."))??;
    Ok(Some((dir_str, rec)))
}

#[tauri::command]
async fn reload_local_dev_dir(
    state: State<'_, HostState>,
    dir_path: String,
) -> Result<InstalledModuleRecord, HostError> {
    let paths = state.broker.paths.clone();
    let lock = state.runtime_lock.clone();
    tokio::task::spawn_blocking(move || {
        install_or_reload_local_dir(&paths, &PathBuf::from(dir_path), &lock)
    })
    .await
    .map_err(|_| HostError::backend("Error al recargar carpeta local de desarrollo."))?
}

#[tauri::command]
async fn verify_signed_registry_files(
    app: AppHandle,
    pubkey_base64: String,
) -> Result<Option<RegistryIndex>, HostError> {
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegí un archivo de catálogo firmado (registry.json)")
        .add_filter("Registro JSON", &["json"])
        .pick_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let reg_path = file_path_to_pathbuf(fp)
        .ok_or_else(|| HostError::invalid_params("Ruta de registry.json inválida."))?;
    let sig_path = PathBuf::from(format!("{}.minisig", reg_path.display()));
    let idx = tokio::task::spawn_blocking(move || {
        let reg_bytes = std::fs::read(&reg_path)
            .map_err(|_| HostError::not_found("No se pudo leer registry.json."))?;
        let sig_str = std::fs::read_to_string(&sig_path).map_err(|_| {
            HostError::not_found(
                "Falta la firma acompañante registry.json.minisig junto al catálogo.",
            )
        })?;
        verify_signed_registry(&reg_bytes, &sig_str, &[pubkey_base64.trim()])
    })
    .await
    .map_err(|_| HostError::backend("Error al verificar catálogo firmado."))??;
    Ok(Some(idx))
}

#[tauri::command]
async fn register_sidecar_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
    name: String,
    trust_level: SidecarTrustLevel,
    description: String,
    args: Vec<String>,
) -> Result<Option<SidecarRegistryEntry>, HostError> {
    let clean_name = name.trim().to_string();
    if clean_name.is_empty() || clean_name.len() > 64 {
        return Err(HostError::invalid_params("Nombre de sidecar inválido."));
    }
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegí el binario ejecutable del sidecar")
        .pick_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let bin_path = file_path_to_pathbuf(fp)
        .ok_or_else(|| HostError::invalid_params("Ruta de binario inválida."))?;
    let reg_path = state.broker.paths.sidecars_registry_path();
    let entry = tokio::task::spawn_blocking(move || {
        let digest = sha256_file_hex(&bin_path)?;
        let mut reg = SidecarRegistry::load(&reg_path);
        let entry = SidecarRegistryEntry {
            name: clean_name.clone(),
            executable: bin_path.to_string_lossy().to_string(),
            args,
            sha256: digest,
            trust_level,
            description,
        };
        reg.sidecars.insert(clean_name, entry.clone());
        reg.save(&reg_path)?;
        Ok::<SidecarRegistryEntry, HostError>(entry)
    })
    .await
    .map_err(|_| HostError::backend("Error al registrar sidecar."))??;
    Ok(Some(entry))
}

#[tauri::command]
fn delete_sidecar_entry(state: State<'_, HostState>, name: String) -> Result<bool, HostError> {
    let reg_path = state.broker.paths.sidecars_registry_path();
    let mut reg = SidecarRegistry::load(&reg_path);
    let removed = reg.sidecars.remove(&name).is_some();
    reg.save(&reg_path)?;
    Ok(removed)
}

#[tauri::command]
fn check_host_update(state: State<'_, HostState>) -> Value {
    let offline = state.broker.is_offline_mode();
    json!({
        "current_version": HOST_VERSION,
        "latest_version": HOST_VERSION,
        "update_available": false,
        "offline": offline,
        "changelog": [
            "v0.3.0 — Deep links paltaforma://, System Tray interactivo, paleta Ctrl+K con ranking y prefijos, respaldos cifrados y 100 mejoras QoL."
        ],
        "checked_at": chrono::Utc::now().to_rfc3339(),
    })
}

// ── Fase 6 QoL commands (#252, #255, #260, #266, #271-#276, #285-#292) ──

#[tauri::command]
fn get_module_about_info(
    state: State<'_, HostState>,
    module_id: String,
) -> Result<ModuleAboutInfo, HostError> {
    build_module_about_info(&state.broker.paths, &module_id)
}

#[tauri::command]
fn record_module_launch(state: State<'_, HostState>, module_id: String) -> Result<u64, HostError> {
    let spath = state.broker.paths.settings_path();
    let mut s = GlobalSettings::load_or_default(&spath);
    let cnt = s.launch_counts.entry(module_id).or_insert(0);
    *cnt = cnt.saturating_add(1);
    let out = *cnt;
    s.save(&spath)?;
    Ok(out)
}

#[tauri::command]
fn set_do_not_disturb(
    app: AppHandle,
    state: State<'_, HostState>,
    enabled: bool,
) -> Result<bool, HostError> {
    let spath = state.broker.paths.settings_path();
    let mut s = GlobalSettings::load_or_default(&spath);
    s.do_not_disturb = enabled;
    s.save(&spath)?;
    rebuild_tray_menu(&app);
    Ok(enabled)
}

#[tauri::command]
async fn export_markdown_pdf_dialog(
    app: AppHandle,
    title: String,
    markdown: String,
    suggested_name: Option<String>,
) -> Result<Value, HostError> {
    let clean_title = if title.trim().is_empty() {
        "Documento".to_string()
    } else {
        title.trim().to_string()
    };
    let clean_name = suggested_name
        .as_deref()
        .unwrap_or("documento.pdf")
        .trim()
        .to_string();
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Exportar vista Markdown a PDF")
        .set_file_name(&clean_name)
        .add_filter("PDF", &["pdf"])
        .save_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(dest_fp) = rx.await.ok().flatten() else {
        return Ok(json!({ "exported": false, "cancelled": true }));
    };
    let dest = file_path_to_pathbuf(dest_fp)
        .ok_or_else(|| HostError::invalid_params("Ruta destino inválida."))?;

    tokio::task::spawn_blocking(move || {
        // Parse Markdown headings into clean sections for @platform/report:1.0
        let mut sections: Vec<Value> = Vec::new();
        let mut cur_heading = String::new();
        let mut cur_body = Vec::new();
        for line in markdown.lines() {
            let trimmed = line.trim_start();
            if let Some(rest) = trimmed
                .strip_prefix("### ")
                .or_else(|| trimmed.strip_prefix("## "))
                .or_else(|| trimmed.strip_prefix("# "))
            {
                if !cur_heading.is_empty() || !cur_body.is_empty() {
                    sections.push(json!({
                        "heading": if cur_heading.is_empty() { "Contenido" } else { &cur_heading },
                        "body": cur_body.join("\n").trim().to_string(),
                    }));
                    cur_body.clear();
                }
                cur_heading = rest.trim().to_string();
            } else {
                cur_body.push(line.to_string());
            }
        }
        if !cur_heading.is_empty() || !cur_body.is_empty() {
            sections.push(json!({
                "heading": if cur_heading.is_empty() { &clean_title } else { &cur_heading },
                "body": cur_body.join("\n").trim().to_string(),
            }));
        }
        let data = json!({
            "title": clean_title,
            "sections": sections,
        });
        let opts = ExportPdfOptions {
            title: clean_title,
            ..Default::default()
        };
        let (pdf_bytes, page_count) = compile_platform_pdf("@platform/report:1.0", &data, &opts)?;
        crate::plugins::write_file_atomic(&dest, &pdf_bytes)?;
        Ok::<Value, HostError>(json!({
            "exported": true,
            "cancelled": false,
            "page_count": page_count,
            "size_bytes": pdf_bytes.len(),
            "path": dest.to_string_lossy(),
        }))
    })
    .await
    .map_err(|_| HostError::backend("Error al exportar Markdown a PDF."))?
}

#[tauri::command]
async fn run_profile_readonly_sql(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    db_name: Option<String>,
    sql: String,
    max_rows: Option<usize>,
) -> Result<AdhocReadOnlySqlResult, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let db = db_name.unwrap_or_else(|| "principal".to_string());
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || {
        run_adhoc_readonly_sql(&paths, &module_id, &pid, &db, &sql, max_rows.unwrap_or(200))
    })
    .await
    .map_err(|_| HostError::backend("Error al ejecutar consulta SQL de solo lectura."))?
}

#[tauri::command]
async fn get_profile_sqlite_table_stats(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Vec<SqliteTableStat>, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || inspect_profile_table_stats(&paths, &module_id, &pid))
        .await
        .map_err(|_| HostError::backend("Error al inspeccionar estadísticas por tabla SQLite."))?
}

#[tauri::command]
async fn diff_backups_dialog(
    app: AppHandle,
    passphrase_a: Option<String>,
    passphrase_b: Option<String>,
) -> Result<Option<BackupDiffReport>, HostError> {
    let (tx_a, rx_a) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegí el primer respaldo (.appbackup) — Base A")
        .add_filter("Respaldo paltaforma", &["appbackup"])
        .pick_file(move |fp| {
            let _ = tx_a.send(fp);
        });
    let Some(fp_a) = rx_a.await.ok().flatten() else {
        return Ok(None);
    };
    let path_a = file_path_to_pathbuf(fp_a)
        .ok_or_else(|| HostError::invalid_params("Ruta de respaldo A inválida."))?;

    let (tx_b, rx_b) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegí el segundo respaldo (.appbackup) — Comparación B")
        .add_filter("Respaldo paltaforma", &["appbackup"])
        .pick_file(move |fp| {
            let _ = tx_b.send(fp);
        });
    let Some(fp_b) = rx_b.await.ok().flatten() else {
        return Ok(None);
    };
    let path_b = file_path_to_pathbuf(fp_b)
        .ok_or_else(|| HostError::invalid_params("Ruta de respaldo B inválida."))?;

    let report = tokio::task::spawn_blocking(move || {
        diff_appbackups(
            &path_a,
            passphrase_a.as_deref().filter(|s| !s.is_empty()),
            &path_b,
            passphrase_b.as_deref().filter(|s| !s.is_empty()),
        )
    })
    .await
    .map_err(|_| HostError::backend("Error al comparar respaldos .appbackup."))??;
    Ok(Some(report))
}

#[tauri::command]
async fn list_system_printers_cmd() -> Result<Vec<PrinterInfo>, HostError> {
    tokio::task::spawn_blocking(list_system_printers)
        .await
        .map_err(|_| HostError::backend("Error al consultar impresoras del sistema."))
}

#[tauri::command]
fn set_persistent_folder_readonly_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    folder_id: String,
    read_only: bool,
) -> Result<Value, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    let rec = set_persistent_folder_readonly(
        &state.broker.paths,
        &module_id,
        pid,
        &folder_id,
        read_only,
    )?;
    Ok(json!(rec))
}

#[tauri::command]
fn list_offline_queue_cmd(
    state: State<'_, HostState>,
    module_id: Option<String>,
) -> Vec<OfflineQueueEntry> {
    state
        .broker
        .net_limiter
        .list_offline_queue(module_id.as_deref())
}

#[tauri::command]
fn clear_offline_queue_cmd(state: State<'_, HostState>, module_id: Option<String>) -> usize {
    state
        .broker
        .net_limiter
        .clear_offline_queue(module_id.as_deref())
}

#[tauri::command]
fn get_module_net_host_map_cmd(
    state: State<'_, HostState>,
    module_id: String,
) -> Result<Vec<NetHostUsageEntry>, HostError> {
    let store = PermissionsStore::load(&state.broker.paths.permissions_path())?;
    let scope = store
        .modules
        .get(&module_id)
        .and_then(|r| r.granted_scopes.net.as_ref());
    Ok(state
        .broker
        .net_limiter
        .build_host_usage_map(&module_id, scope))
}

#[tauri::command]
async fn probe_host_connectivity_cmd(
    host: String,
    port: Option<u16>,
    allow_local: Option<bool>,
) -> Result<HostConnectivityProbe, HostError> {
    Ok(probe_host_connectivity(&host, port.unwrap_or(443), allow_local.unwrap_or(false)).await)
}

#[tauri::command]
fn read_module_pyc_cache(
    state: State<'_, HostState>,
    module_id: String,
    version: String,
    source_sha256: String,
) -> Option<String> {
    if source_sha256.len() != 64 || !source_sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let path = state
        .broker
        .paths
        .pyc_cache_dir(&module_id, &version)
        .join(format!("{source_sha256}.pyc.b64"));
    std::fs::read_to_string(path).ok()
}

#[tauri::command]
fn write_module_pyc_cache(
    state: State<'_, HostState>,
    module_id: String,
    version: String,
    source_sha256: String,
    bytecode_b64: String,
) -> Result<bool, HostError> {
    if source_sha256.len() != 64 || !source_sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(HostError::invalid_params("source_sha256 inválido."));
    }
    if bytecode_b64.len() > 2 * 1024 * 1024 {
        return Err(HostError::quota_exceeded("Artefacto .pyc supera 2 MB."));
    }
    let dir = state.broker.paths.pyc_cache_dir(&module_id, &version);
    std::fs::create_dir_all(&dir)
        .map_err(|_| HostError::backend("No se pudo crear caché .pyc."))?;
    let path = dir.join(format!("{source_sha256}.pyc.b64"));
    crate::plugins::write_file_atomic(&path, bytecode_b64.as_bytes())?;
    Ok(true)
}

// ── Fase 7 QoL commands (#306, #307, #321, #325, #326, #331, #332, #334, #335, #338, #342) ──

#[tauri::command]
fn take_pending_open_file(state: State<'_, HostState>) -> Option<String> {
    state
        .pending_open_file
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
}

#[tauri::command]
async fn inspect_backup_any_path(
    state: State<'_, HostState>,
    backup_path: String,
    passphrase: Option<String>,
) -> Result<BackupInspection, HostError> {
    let pass = passphrase.filter(|s| !s.is_empty());
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || {
        let mut insp = inspect_appbackup("", &PathBuf::from(&backup_path), pass.as_deref())?;
        if insp.unlocked {
            if let Some(mod_id) = insp.module_id.clone() {
                let pid = insp
                    .profile_id
                    .clone()
                    .unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
                insp.matches_module = PermissionsStore::load(&paths.permissions_path())
                    .map(|s| s.modules.contains_key(&mod_id))
                    .unwrap_or(false);
                attach_live_row_counts(&paths, &mod_id, &pid, &mut insp);
            }
        }
        Ok::<BackupInspection, HostError>(insp)
    })
    .await
    .map_err(|_| HostError::backend("Error al inspeccionar archivo .appbackup."))?
}

#[tauri::command]
async fn export_all_profiles_backups_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    passphrase: Option<String>,
    comment: Option<String>,
    compression: Option<String>,
) -> Result<Option<Value>, HostError> {
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegí carpeta destino para respaldar todos los perfiles")
        .pick_folder(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let dest_dir =
        file_path_to_pathbuf(fp).ok_or_else(|| HostError::invalid_params("Carpeta inválida."))?;
    let paths = state.broker.paths.clone();
    let pass = passphrase.filter(|s| !s.is_empty());
    let clean_comment = comment
        .map(|c| c.trim().to_string())
        .filter(|c| !c.is_empty());
    let comp = compression.unwrap_or_else(|| "fast".to_string());
    let dest_c = dest_dir.clone();
    let summary = tokio::task::spawn_blocking(move || {
        export_all_module_profiles_backups(
            &paths,
            &module_id,
            &dest_c,
            pass.as_deref(),
            clean_comment.as_deref(),
            &comp,
        )
    })
    .await
    .map_err(|_| HostError::backend("Error al exportar respaldos de perfiles."))??;
    state.broker.ui_sink.emit_file_exported(
        "host",
        "Todos los perfiles respaldados (.appbackup)",
        &dest_dir,
    );
    Ok(Some(summary))
}

#[tauri::command]
async fn merge_profile_tables_cmd(
    state: State<'_, HostState>,
    module_id: String,
    source_profile: String,
    target_profile: String,
    db_name: String,
    tables: Vec<String>,
) -> Result<Value, HostError> {
    state.broker.unload_profile(&module_id, &target_profile);
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || {
        merge_profile_sqlite_tables(
            &paths,
            &module_id,
            &source_profile,
            &target_profile,
            &db_name,
            &tables,
        )
    })
    .await
    .map_err(|_| HostError::backend("Error al fusionar tablas entre perfiles."))?
}

#[tauri::command]
async fn import_community_templates_pack_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Option<Value>, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegí un paquete comunitario de plantillas Typst (.zip)")
        .add_filter("Paquete de plantillas", &["zip"])
        .pick_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let zip_path = file_path_to_pathbuf(fp)
        .ok_or_else(|| HostError::invalid_params("Ruta de paquete inválida."))?;
    let paths = state.broker.paths.clone();
    let res = tokio::task::spawn_blocking(move || {
        import_community_templates_pack(&paths, &module_id, &pid, &zip_path)
    })
    .await
    .map_err(|_| HostError::backend("Error al importar paquete de plantillas."))??;
    Ok(Some(res))
}

#[tauri::command]
async fn export_offline_pyodide_bundle_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
) -> Result<Option<Value>, HostError> {
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegí carpeta destino para el bundle offline de Pyodide")
        .pick_folder(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let dest =
        file_path_to_pathbuf(fp).ok_or_else(|| HostError::invalid_params("Carpeta inválida."))?;
    let paths = state.broker.paths.clone();
    let lock = state.runtime_lock.clone();
    let dest_c = dest.clone();
    let res =
        tokio::task::spawn_blocking(move || export_offline_pyodide_bundle(&paths, &lock, &dest_c))
            .await
            .map_err(|_| HostError::backend("Error al exportar bundle offline de Pyodide."))??;
    state
        .broker
        .ui_sink
        .emit_file_exported("host", "Bundle offline de Pyodide exportado", &dest);
    Ok(Some(res))
}

#[tauri::command]
async fn import_offline_pyodide_bundle_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
) -> Result<Option<BootstrapStatus>, HostError> {
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegí la carpeta del bundle offline de Pyodide")
        .pick_folder(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let src =
        file_path_to_pathbuf(fp).ok_or_else(|| HostError::invalid_params("Carpeta inválida."))?;
    let paths = state.broker.paths.clone();
    let lock = state.runtime_lock.clone();
    let status =
        tokio::task::spawn_blocking(move || import_offline_pyodide_bundle(&paths, &lock, &src))
            .await
            .map_err(|_| HostError::backend("Error al importar bundle offline de Pyodide."))??;
    Ok(Some(status))
}

#[tauri::command]
fn rename_private_file_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    old_key: String,
    new_key: String,
) -> Result<String, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    rename_private_file_for_profile(&state.broker.paths, &module_id, pid, &old_key, &new_key)
}

#[tauri::command]
fn open_private_pdf_cmd(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    key: String,
    open_viewer: Option<bool>,
) -> Result<Value, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    let (pdf_path, info) =
        inspect_private_pdf_for_profile(&state.broker.paths, &module_id, pid, &key)?;
    if open_viewer.unwrap_or(false) {
        app.opener()
            .open_path(pdf_path.to_string_lossy().to_string(), None::<&str>)
            .map_err(|_| HostError::backend("No se pudo abrir el PDF en el visor del sistema."))?;
    }
    Ok(info)
}

#[tauri::command]
fn get_net_cache_summary_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Vec<NetCacheHostSummary> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    summarize_net_cache_by_host(&state.broker.paths, &module_id, pid)
}

#[tauri::command]
async fn export_diagnostic_zip_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
) -> Result<Option<Value>, HostError> {
    let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S");
    let suggested = format!("paltaforma-diagnostico-{stamp}.zip");
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Exportar paquete de diagnóstico sanitizado (.zip)")
        .set_file_name(&suggested)
        .add_filter("Paquete diagnóstico ZIP", &["zip"])
        .save_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let dest = file_path_to_pathbuf(fp)
        .ok_or_else(|| HostError::invalid_params("Ruta de destino inválida."))?;
    let paths = state.broker.paths.clone();
    let dest_c = dest.clone();
    let res = tokio::task::spawn_blocking(move || export_sanitized_diagnostic_zip(&paths, &dest_c))
        .await
        .map_err(|_| HostError::backend("Error al generar paquete de diagnóstico."))??;
    state.broker.ui_sink.emit_file_exported(
        "host",
        "Paquete de diagnóstico exportado (.zip)",
        &dest,
    );
    Ok(Some(res))
}

// ── Fase 8 QoL commands (#373, #375, #390) ──

#[tauri::command]
async fn check_profile_foreign_keys_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Vec<Value>, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || check_profile_foreign_keys(&paths, &module_id, &pid))
        .await
        .map_err(|_| HostError::backend("Error al verificar claves foráneas SQLite."))?
}

#[tauri::command]
async fn export_audit_bundle_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Option<Value>, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegí carpeta destino para la entrega de auditoría (Solo lectura)")
        .pick_folder(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let dest_dir =
        file_path_to_pathbuf(fp).ok_or_else(|| HostError::invalid_params("Carpeta inválida."))?;
    let paths = state.broker.paths.clone();
    let dest_c = dest_dir.clone();
    let res = tokio::task::spawn_blocking(move || {
        export_audit_readonly_bundle(&paths, &module_id, &pid, &dest_c)
    })
    .await
    .map_err(|_| HostError::backend("Error al generar entrega de auditoría."))??;
    state.broker.ui_sink.emit_file_exported(
        "host",
        "Entrega Solo lectura / Auditoría exportada",
        &dest_dir,
    );
    Ok(Some(res))
}

#[tauri::command]
async fn export_privacy_statement_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
) -> Result<bool, HostError> {
    let stamp = chrono::Utc::now().format("%Y-%m-%d");
    let suggested = format!("paltaforma-declaracion-privacidad-{stamp}.md");
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Exportar declaración de privacidad de apps instaladas (.md)")
        .set_file_name(&suggested)
        .add_filter("Markdown", &["md"])
        .save_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(false);
    };
    let dest = file_path_to_pathbuf(fp)
        .ok_or_else(|| HostError::invalid_params("Ruta de destino inválida."))?;
    let store = PermissionsStore::load(&state.broker.paths.permissions_path())?;
    let mut md = format!(
        "# Declaración de Privacidad y Permisos — paltaforma\n\n\
         - **Generado:** {}\n\
         - **Versión del host:** `{HOST_VERSION}`\n\
         - **Aplicaciones instaladas:** {}\n\n",
        chrono::Utc::now().to_rfc3339(),
        store.modules.len()
    );
    for (id, rec) in &store.modules {
        md.push_str(&format!("## {} (`{}` v{})\n\n", rec.name, id, rec.version));
        md.push_str(&format!(
            "- **Perfiles aislados:** {}\n",
            rec.profiles.len()
        ));
        if let Some(net) = &rec.granted_scopes.net {
            md.push_str(&format!(
                "- **Red HTTPS permitida:** {}\n",
                if net.allowed_hosts.is_empty() {
                    "ningún dominio fijo".to_string()
                } else {
                    net.allowed_hosts.join(", ")
                }
            ));
            if !net.allowed_local_hosts.is_empty() {
                md.push_str(&format!(
                    "- **Red local (LAN):** {}\n",
                    net.allowed_local_hosts.join(", ")
                ));
            }
        } else {
            md.push_str("- **Red:** 100% local (sin acceso a internet)\n");
        }
        if !rec.granted_scopes.sqlite.is_empty() {
            let dbs: Vec<String> = rec.granted_scopes.sqlite.keys().cloned().collect();
            md.push_str(&format!("- **Bases SQLite:** {}\n", dbs.join(", ")));
        }
        if rec.granted_scopes.files.is_some() {
            md.push_str("- **Archivos:** solo archivos elegidos explícitamente por el usuario\n");
        }
        if rec.granted_scopes.folders.is_some() {
            md.push_str("- **Carpetas persistentes:** restringido a carpetas autorizadas\n");
        }
        if let Some(sc) = &rec.granted_scopes.sidecar {
            md.push_str(&format!(
                "- **Sidecars verificados por SHA-256:** {}\n",
                sc.allowed_sidecars.join(", ")
            ));
        }
        md.push('\n');
    }
    crate::plugins::write_file_atomic(&dest, md.as_bytes())?;
    state.broker.ui_sink.emit_file_exported(
        "host",
        "Declaración de privacidad exportada (.md)",
        &dest,
    );
    Ok(true)
}

// ===== Fase 9 QoL (#401–#445): Proactive Diagnostics, Local Telemetry & Stability =====

#[tauri::command]
fn check_system_health_cmd(state: State<'_, HostState>) -> Value {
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
fn get_startup_kiosk_args(state: State<'_, HostState>) -> Option<KioskLaunchConfig> {
    state
        .kiosk_launch
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

#[tauri::command]
fn take_settings_recovered_notice(state: State<'_, HostState>) -> bool {
    let mut g = state
        .settings_recovered
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let v = *g;
    *g = false;
    v
}

#[tauri::command]
async fn export_global_settings_dialog(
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
async fn import_global_settings_dialog(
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
fn compute_all_modules_disk_usage_cmd(
    state: State<'_, HostState>,
) -> std::collections::BTreeMap<String, u64> {
    compute_all_modules_disk_usage(&state.broker.paths)
}

#[tauri::command]
fn open_app_data_folder_support_cmd(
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
fn set_tray_update_available(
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
fn check_deeplink_scheme_status() -> SchemeHandlerStatus {
    check_scheme_handler_status()
}

#[tauri::command]
fn list_backup_history_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Vec<BackupHistoryEntry>, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    list_backup_history(&state.broker.paths, &module_id, &pid)
}

#[tauri::command]
fn check_profile_wal_health_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Vec<WalHealthEntry>, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    check_profile_wal_health(&state.broker.paths, &module_id, &pid)
}

#[tauri::command]
fn checkpoint_profile_wal_truncate_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<Value, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    checkpoint_profile_wal_truncate(&state.broker.paths, &module_id, &pid)
}

#[tauri::command]
fn explain_profile_sql_plan_cmd(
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
fn cleanup_orphan_profile_dirs_cmd(
    state: State<'_, HostState>,
) -> Result<OrphanCleanupReport, HostError> {
    cleanup_orphan_profile_dirs(&state.broker.paths)
}

#[tauri::command]
fn reverify_all_typst_packages_cmd(state: State<'_, HostState>) -> Value {
    reverify_all_typst_packages(&state.broker.paths)
}

#[tauri::command]
fn prune_unused_typst_packages_cmd(state: State<'_, HostState>) -> Result<Value, HostError> {
    prune_unused_typst_packages(&state.broker.paths)
}

#[tauri::command]
fn scan_broken_private_files_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Vec<BrokenPrivateFile> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    scan_broken_private_files_for_profile(&state.broker.paths, &module_id, &pid)
}

#[tauri::command]
fn get_persistent_net_audit_cmd(
    state: State<'_, HostState>,
    module_id: Option<String>,
) -> Vec<NetAuditEntry> {
    read_persistent_net_audit(&state.broker.paths, module_id.as_deref())
}

#[tauri::command]
fn get_net_rate_limit_status_cmd(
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
fn record_app_stability_incident_cmd(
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

// ===== Fase 10 QoL (#451–#500): Ecosystem, Migration, Trash, Theme, Catalogs & Health =====

#[tauri::command]
fn is_portable_mode_cmd(state: State<'_, HostState>) -> bool {
    state.is_portable_mode
}

#[tauri::command]
async fn export_personal_catalog_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
) -> Result<bool, HostError> {
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Exportar catálogo personal de apps instaladas (.json)")
        .set_file_name("paltaforma-mi-catalogo.json")
        .add_filter("JSON", &["json"])
        .save_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(false);
    };
    let dest =
        file_path_to_pathbuf(fp).ok_or_else(|| HostError::invalid_params("Ruta inválida."))?;
    let cat = export_personal_apps_catalog(&state.broker.paths)?;
    let bytes = serde_json::to_vec_pretty(&cat)
        .map_err(|_| HostError::backend("No se pudo serializar catálogo."))?;
    crate::plugins::write_file_atomic(&dest, &bytes)?;
    state
        .broker
        .ui_sink
        .emit_file_exported("host", "Catálogo personal exportado", &dest);
    Ok(true)
}

#[tauri::command]
async fn pick_and_load_custom_theme_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
) -> Result<Option<GlobalSettings>, HostError> {
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Elegir tema corporativo local (theme.json)")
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
        .map_err(|_| HostError::not_found("No se pudo leer theme.json."))?;
    let vars = validate_custom_theme_json(&raw)?;
    let spath = state.broker.paths.settings_path();
    let mut gs = GlobalSettings::load_or_default(&spath);
    gs.custom_theme_vars = vars;
    gs.save(&spath)?;
    Ok(Some(gs))
}

#[tauri::command]
fn clear_custom_theme_cmd(state: State<'_, HostState>) -> Result<GlobalSettings, HostError> {
    let spath = state.broker.paths.settings_path();
    let mut gs = GlobalSettings::load_or_default(&spath);
    gs.custom_theme_vars.clear();
    gs.save(&spath)?;
    Ok(gs)
}

#[tauri::command]
async fn export_master_migration_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
    passphrase: Option<String>,
) -> Result<Option<Value>, HostError> {
    let stamp = chrono::Utc::now().format("%Y%m%d");
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Empaquetar todo paltaforma para migración de equipo (.paltamaster)")
        .set_file_name(format!("paltaforma-migracion-{stamp}.paltamaster"))
        .add_filter("Paquete maestro paltaforma", &["paltamaster"])
        .save_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let dest =
        file_path_to_pathbuf(fp).ok_or_else(|| HostError::invalid_params("Ruta inválida."))?;
    let paths = state.broker.paths.clone();
    let pass = passphrase.filter(|s| !s.is_empty());
    let res = tokio::task::spawn_blocking(move || {
        export_master_migration_bundle(&paths, &dest, pass.as_deref())
    })
    .await
    .map_err(|_| HostError::backend("Error al generar paquete maestro."))??;
    Ok(Some(res))
}

#[tauri::command]
async fn restore_master_migration_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
    passphrase: Option<String>,
) -> Result<Option<Value>, HostError> {
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Restaurar paquete maestro de migración (.paltamaster)")
        .add_filter("Paquete maestro paltaforma", &["paltamaster"])
        .pick_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let src =
        file_path_to_pathbuf(fp).ok_or_else(|| HostError::invalid_params("Ruta inválida."))?;
    let paths = state.broker.paths.clone();
    let pass = passphrase.filter(|s| !s.is_empty());
    let res = tokio::task::spawn_blocking(move || {
        restore_master_migration_bundle(&paths, &src, pass.as_deref())
    })
    .await
    .map_err(|_| HostError::backend("Error al restaurar paquete maestro."))??;
    Ok(Some(res))
}

#[tauri::command]
async fn run_monthly_sqlite_integrity_sweep_cmd(
    state: State<'_, HostState>,
) -> Result<Value, HostError> {
    let paths = state.broker.paths.clone();
    let res = tokio::task::spawn_blocking(move || {
        let rep = run_monthly_integrity_sweep(&paths)?;
        let spath = paths.settings_path();
        let mut gs = GlobalSettings::load_or_default(&spath);
        gs.last_monthly_integrity_check = Some(chrono::Utc::now().to_rfc3339());
        let _ = gs.save(&spath);
        Ok::<Value, HostError>(rep)
    })
    .await
    .map_err(|_| HostError::backend("Error en verificación mensual SQLite."))??;
    Ok(res)
}

#[tauri::command]
async fn export_sqlite_schema_doc_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<bool, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_title("Exportar esquema SQLite documentado (.md)")
        .set_file_name(format!("esquema-{module_id}-{pid}.md"))
        .add_filter("Markdown", &["md"])
        .save_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(false);
    };
    let dest =
        file_path_to_pathbuf(fp).ok_or_else(|| HostError::invalid_params("Ruta inválida."))?;
    let md = export_profile_schema_markdown(&state.broker.paths, &module_id, &pid)?;
    crate::plugins::write_file_atomic(&dest, md.as_bytes())?;
    state
        .broker
        .ui_sink
        .emit_file_exported(&module_id, "Esquema SQLite documentado (.md)", &dest);
    Ok(true)
}

#[tauri::command]
async fn preview_builtin_template_sample_cmd(template_id: String) -> Result<Value, HostError> {
    tokio::task::spawn_blocking(move || preview_builtin_template_sample(&template_id))
        .await
        .map_err(|_| HostError::backend("Error al compilar plantilla de muestra."))?
}

#[tauri::command]
fn scan_watched_folder_new_files_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    folder_id: String,
    known_names: Vec<String>,
) -> Result<Vec<Value>, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    scan_watched_folder_new_files(
        &state.broker.paths,
        &module_id,
        &pid,
        &folder_id,
        &known_names,
    )
}

#[tauri::command]
fn move_private_file_to_trash_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    key: String,
) -> Result<PrivateTrashEntry, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    delete_private_file_to_trash(&state.broker.paths, &module_id, &pid, &key)
}

#[tauri::command]
fn list_private_trash_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Vec<PrivateTrashEntry> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    list_private_trash(&state.broker.paths, &module_id, &pid)
}

#[tauri::command]
fn restore_private_file_from_trash_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    trash_id: String,
) -> Result<String, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    restore_private_file_from_trash(&state.broker.paths, &module_id, &pid, &trash_id)
}

#[tauri::command]
fn get_private_files_type_stats_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Vec<PrivateFileTypeStat> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    compute_private_files_type_stats(&state.broker.paths, &module_id, &pid)
}

#[tauri::command]
async fn check_subscribed_registries_updates_cmd(
    state: State<'_, HostState>,
) -> Result<Vec<AvailableModuleUpdate>, HostError> {
    if state.broker.is_offline_mode() {
        return Ok(Vec::new());
    }
    let gs = GlobalSettings::load_or_default(&state.broker.paths.settings_path());
    if gs.registry_subscriptions.is_empty() {
        return Ok(Vec::new());
    }
    let store = PermissionsStore::load(&state.broker.paths.permissions_path())?;
    let installed: std::collections::BTreeMap<String, String> = store
        .modules
        .iter()
        .map(|(id, m)| (id.clone(), m.version.clone()))
        .collect();
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|_| HostError::backend("No se pudo iniciar cliente HTTP."))?;
    let mut verified_regs: Vec<(String, RegistryIndex)> = Vec::new();
    for sub in &gs.registry_subscriptions {
        if !sub.url.starts_with("https://") || sub.pubkey.trim().is_empty() {
            continue;
        }
        let sig_url = format!("{}.minisig", sub.url.trim_end_matches('/'));
        let Ok(reg_resp) = client.get(&sub.url).send().await else {
            continue;
        };
        let Ok(sig_resp) = client.get(&sig_url).send().await else {
            continue;
        };
        if !reg_resp.status().is_success() || !sig_resp.status().is_success() {
            continue;
        }
        let (Ok(reg_bytes), Ok(sig_txt)) = (reg_resp.bytes().await, sig_resp.text().await) else {
            continue;
        };
        if let Ok(idx) = verify_signed_registry(&reg_bytes, &sig_txt, &[sub.pubkey.as_str()]) {
            verified_regs.push((sub.label.clone(), idx));
        }
    }
    Ok(find_registry_updates_for_installed(
        &installed,
        &verified_regs,
    ))
}

#[tauri::command]
fn check_registered_sidecars_health_cmd(state: State<'_, HostState>) -> Vec<SidecarHealthEntry> {
    check_registered_sidecars_health(&state.broker.paths)
}

fn focus_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

fn build_tray_menu(app: &AppHandle) -> Option<tauri::menu::Menu<tauri::Wry>> {
    let mut builder = MenuBuilder::new(app);
    let show_item = MenuItemBuilder::with_id("show", "Mostrar paltaforma")
        .build(app)
        .ok()?;
    let palette_item = MenuItemBuilder::with_id("palette", "Paleta rápida (Ctrl+K)")
        .build(app)
        .ok()?;
    // Fase 10 #458: Quick capture shortcut from System Tray to favorite app's primary capture view
    let quick_cap_item = MenuItemBuilder::with_id("quick_capture", "Captura rápida (app favorita)")
        .build(app)
        .ok()?;
    // Fase 5 #208: Quick privacy lock directly from the System Tray menu
    let lock_item = MenuItemBuilder::with_id("lock_screen", "Bloquear pantalla (Ctrl+L)")
        .build(app)
        .ok()?;
    // Fase 6 #260: Do Not Disturb toggle directly from System Tray
    let dnd_active = app
        .try_state::<HostState>()
        .map(|st| GlobalSettings::load_or_default(&st.broker.paths.settings_path()).do_not_disturb)
        .unwrap_or(false);
    let dnd_label = if dnd_active {
        "Desactivar No molestar"
    } else {
        "Modo No molestar (silenciar avisos)"
    };
    let dnd_item = MenuItemBuilder::with_id("toggle_dnd", dnd_label)
        .build(app)
        .ok()?;
    // Fase 7 #310: Network & offline status summary + toggle directly from System Tray
    let offline_active = app
        .try_state::<HostState>()
        .map(|st| st.broker.is_offline_mode())
        .unwrap_or(false);
    let offline_label = if offline_active {
        "Red: Offline (clic para reconectar)"
    } else {
        "Red: Conectado (activar modo offline)"
    };
    let offline_item = MenuItemBuilder::with_id("toggle_offline", offline_label)
        .build(app)
        .ok()?;
    builder = builder
        .item(&show_item)
        .item(&palette_item)
        .item(&quick_cap_item)
        .item(&lock_item)
        .item(&dnd_item)
        .item(&offline_item);

    // Fase 9 #408: Discreetly surface available host update in the System Tray menu
    if let Some(state) = app.try_state::<HostState>() {
        if let Some(ver) = state
            .tray_update_version
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
        {
            if let Ok(upd_item) = MenuItemBuilder::with_id(
                "host_update_info",
                format!("Actualización disponible: paltaforma v{ver}"),
            )
            .build(app)
            {
                builder = builder.item(&upd_item);
            }
        }
    }

    // QoL #16, Fase 2 #60 & #91: Dynamic list of active app instances + Recent sessions in System Tray
    if let Some(state) = app.try_state::<HostState>() {
        let active = state.broker.list_active_instances();
        if !active.is_empty() {
            if let Ok(sep) = PredefinedMenuItem::separator(app) {
                builder = builder.item(&sep);
            }
            for (mod_id, pid, plabel) in active.into_iter().take(8) {
                let item_id = format!("open::{mod_id}::{pid}");
                let label = format!("Activa: {mod_id} ({plabel})");
                if let Ok(mi) = MenuItemBuilder::with_id(item_id, label).build(app) {
                    builder = builder.item(&mi);
                }
            }
            if let Ok(close_all) =
                MenuItemBuilder::with_id("close_all", "Cerrar todas las instancias tibias")
                    .build(app)
            {
                builder = builder.item(&close_all);
            }
        }

        // Fase 2 #60: Recent sessions submenu/items in tray
        let settings = GlobalSettings::load_or_default(&state.broker.paths.settings_path());
        if !settings.recent_sessions.is_empty() {
            if let Ok(sep) = PredefinedMenuItem::separator(app) {
                builder = builder.item(&sep);
            }
            for rec in settings.recent_sessions.iter().take(5) {
                let item_id = format!("recent::{}::{}", rec.module_id, rec.profile_id);
                let label = format!("Reciente: {} ({})", rec.module_id, rec.profile_id);
                if let Ok(mi) = MenuItemBuilder::with_id(item_id, label).build(app) {
                    builder = builder.item(&mi);
                }
            }
        }
    }

    if let Ok(sep) = PredefinedMenuItem::separator(app) {
        builder = builder.item(&sep);
    }
    let quit_item = MenuItemBuilder::with_id("quit", "Salir").build(app).ok()?;
    builder = builder.item(&quit_item);
    builder.build().ok()
}

fn rebuild_tray_menu(app: &AppHandle) {
    if let (Some(tray), Some(menu)) = (app.tray_by_id("main-tray"), build_tray_menu(app)) {
        let _ = tray.set_menu(Some(menu));
        // Fase 2 #91: Show warm worker count in tray tooltip
        if let Some(state) = app.try_state::<HostState>() {
            let active_count = state.broker.list_active_instances().len();
            let s = GlobalSettings::load_or_default(&state.broker.paths.settings_path());
            // Fase 5 #210: Clearly flag (Offline) in tray tooltip when global offline mode is active
            let offline_tag = if state.broker.is_offline_mode() {
                " (Offline)"
            } else {
                ""
            };
            let dnd_tag = if s.do_not_disturb {
                " (Silenciado)"
            } else {
                ""
            };
            let tip = format!(
                "paltaforma{offline_tag}{dnd_tag} · Workers tibios: {}/{}",
                active_count, s.max_warm_workers
            );
            let _ = tray.set_tooltip(Some(&tip));
        }
    }
}

fn setup_system_tray(app: &AppHandle) {
    let Some(menu) = build_tray_menu(app) else {
        return;
    };

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip("paltaforma")
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            match id {
                "show" | "host_update_info" => focus_main_window(app),
                "palette" => {
                    focus_main_window(app);
                    let _ = app.emit("paltaforma://open-palette", json!({}));
                }
                "quick_capture" => {
                    focus_main_window(app);
                    let _ = app.emit("paltaforma://tray-quick-capture", json!({}));
                }
                "lock_screen" => {
                    let _ = app.emit("paltaforma://lock-screen", json!({}));
                }
                "toggle_dnd" => {
                    if let Some(st) = app.try_state::<HostState>() {
                        let spath = st.broker.paths.settings_path();
                        let mut gs = GlobalSettings::load_or_default(&spath);
                        gs.do_not_disturb = !gs.do_not_disturb;
                        let next = gs.do_not_disturb;
                        let _ = gs.save(&spath);
                        rebuild_tray_menu(app);
                        let _ = app.emit("paltaforma://dnd-changed", json!({ "enabled": next }));
                    }
                }
                "toggle_offline" => {
                    if let Some(st) = app.try_state::<HostState>() {
                        let next = !st.broker.is_offline_mode();
                        st.broker.set_offline_mode(next);
                        let spath = st.broker.paths.settings_path();
                        let mut gs = GlobalSettings::load_or_default(&spath);
                        gs.offline_mode = next;
                        let _ = gs.save(&spath);
                        rebuild_tray_menu(app);
                        let _ =
                            app.emit("paltaforma://offline-changed", json!({ "offline": next }));
                    }
                }
                "close_all" => {
                    let _ = app.emit("paltaforma://tray-close-all", json!({}));
                }
                "quit" => {
                    if let Some(st) = app.try_state::<HostState>() {
                        let _ = std::fs::remove_file(st.broker.paths.crash_sentinel_path());
                        // Fase 5 #234: Purge temporary print/export PDFs on clean exit
                        st.broker.paths.clear_temp_files();
                    }
                    app.exit(0);
                }
                other if other.starts_with("open::") || other.starts_with("recent::") => {
                    let parts: Vec<&str> = other.splitn(3, "::").collect();
                    if parts.len() == 3 {
                        focus_main_window(app);
                        let _ = app.emit(
                            "paltaforma://tray-open-app",
                            json!({ "module_id": parts[1], "profile_id": parts[2] }),
                        );
                    }
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                focus_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    let _ = builder.build(app);
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            focus_main_window(app);
            for arg in argv {
                if arg.starts_with("paltaforma://") {
                    if let Ok(parsed) = parse_paltaforma_uri(&arg) {
                        let _ = app.emit("paltaforma://deep-link", parsed);
                    }
                } else {
                    let lower = arg.to_ascii_lowercase();
                    if (lower.ends_with(".palta") || lower.ends_with(".appbackup"))
                        && PathBuf::from(&arg).is_file()
                    {
                        let _ = app.emit("paltaforma://open-file-intent", json!({ "path": arg }));
                    }
                }
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .register_uri_scheme_protocol("paltaforma-rt", |ctx, request| {
            let state = ctx.app_handle().state::<HostState>();
            protocol::handle_runtime_request(
                &state.broker.paths,
                &state.broker,
                request.uri().path(),
            )
        })
        .setup(|app| {
            let default_data_dir = app
                .path()
                .app_data_dir()
                .expect("could not resolve OS app_data_dir");
            // Fase 10 #491: Portable Mode when `paltaforma.portable` exists next to executable
            let exe_dir = std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.to_path_buf()));
            let (data_dir, is_portable_mode) =
                resolve_portable_data_dir(default_data_dir, exe_dir.as_deref());
            let paths = AppPaths::new(data_dir);
            paths.ensure_base_dirs()?;
            paths.clear_temp_files();

            // Fase 4 #193: Periodic 6-hour cleanup of orphaned files in `temp/files/`
            let cleanup_paths = paths.clone();
            tauri::async_runtime::spawn(async move {
                const SIX_HOURS_SECS: u64 = 6 * 3600;
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(SIX_HOURS_SECS)).await;
                    let _ = cleanup_stale_temp_files(&cleanup_paths, SIX_HOURS_SECS);
                }
            });

            // Fase 6 #274: Periodic weekly scheduled auto-backup runner (checks every 10 minutes)
            let sched_paths = paths.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(600)).await;
                    let p_clone = sched_paths.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        let spath = p_clone.settings_path();
                        let mut gs = GlobalSettings::load_or_default(&spath);
                        let now_local = chrono::Local::now();
                        if !gs.should_run_scheduled_backup(now_local) {
                            return;
                        }
                        let Some(dir_str) = gs.auto_backup_dir.clone() else {
                            return;
                        };
                        let target_dir = PathBuf::from(&dir_str);
                        if std::fs::create_dir_all(&target_dir).is_err() {
                            return;
                        }
                        let auto_pass = if gs.auto_backup_encrypt {
                            get_auto_backup_passphrase()
                        } else {
                            None
                        };
                        let Ok(store) = PermissionsStore::load(&p_clone.permissions_path()) else {
                            return;
                        };
                        let stamp = chrono::Utc::now().format("%Y%m%dT%H%M%SZ");
                        for (mod_id, rec) in &store.modules {
                            for pid in rec.profiles.keys() {
                                let dest = target_dir.join(format!(
                                    "{mod_id}-{pid}-auto-{stamp}.appbackup"
                                ));
                                if create_appbackup_for_profile(
                                    &p_clone,
                                    mod_id,
                                    pid,
                                    &dest,
                                    auto_pass.as_deref(),
                                )
                                .is_ok()
                                {
                                    let _ = mark_profile_backup_now(&p_clone, mod_id, pid);
                                    let prefix = format!("{mod_id}-{pid}-auto-");
                                    // Fase 10 #474: GFS retention keeping weekly + monthly snapshots
                                    let _ = rotate_auto_backups_gfs(
                                        &target_dir,
                                        &prefix,
                                        usize::from(gs.auto_backup_retention.max(4)),
                                        12,
                                    );
                                    let _ = rotate_auto_backups(
                                        &target_dir,
                                        &prefix,
                                        gs.auto_backup_retention.max(16),
                                    );
                                }
                            }
                        }
                        gs.auto_backup_last_scheduled_date =
                            Some(now_local.format("%Y-%m-%d").to_string());
                        let _ = gs.save(&spath);
                        log_event(
                            &p_clone,
                            "info",
                            "backup.scheduled",
                            "Respaldo semanal automático completado.",
                        );
                    })
                    .await;
                }
            });

            // Register `paltaforma://` URI scheme at runtime (including AppImage on Linux)
            let _ = register_os_scheme_handler();

            let initial_deeplink = std::env::args()
                .skip(1)
                .find(|a| a.starts_with("paltaforma://"))
                .and_then(|uri| parse_paltaforma_uri(&uri).ok());
            // Fase 7 #306 & #307: Detect `.palta` or `.appbackup` opened via OS double-click
            let initial_open_file = std::env::args().skip(1).find(|a| {
                let lower = a.to_ascii_lowercase();
                (lower.ends_with(".palta") || lower.ends_with(".appbackup"))
                    && PathBuf::from(a).is_file()
            });
            // Fase 2 #59: Start minimized to System Tray when launched with `--minimized`
            let cli_args: Vec<String> = std::env::args().skip(1).collect();
            let start_minimized = cli_args.iter().any(|a| a == "--minimized");
            // Fase 9 #402: Single-app Kiosk mode via `--app <id> [--profile <pid>]`
            let kiosk_launch = parse_kiosk_args(&cli_args);

            // Fase 2 #93: Detect unexpected prior shutdown via crash sentinel (`config/running.lock`)
            let sentinel_path = paths.crash_sentinel_path();
            let previous_crash_session = if sentinel_path.is_file() {
                std::fs::read_to_string(&sentinel_path)
                    .ok()
                    .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                    .or_else(|| Some(json!({ "recovered": true })))
            } else {
                None
            };
            let _ = crate::plugins::write_file_atomic(
                &sentinel_path,
                serde_json::to_vec(&json!({ "started_at": chrono::Utc::now().to_rfc3339() }))
                    .unwrap_or_default()
                    .as_slice(),
            );

            let runtime_lock = RuntimeLock::embedded()?;
            let dialogs = Arc::new(TauriDialogProvider {
                app: app.handle().clone(),
            });
            let ui_sink = Arc::new(TauriUiSink {
                app: app.handle().clone(),
            });
            let (settings, was_settings_recovered) =
                GlobalSettings::load_with_recovery(&paths.settings_path());
            if was_settings_recovered {
                log_event(
                    &paths,
                    "warn",
                    "settings",
                    "settings.json estaba corrupto: se respaldó como settings.json.bak y se regeneraron defaults.",
                );
            }
            if let (Some(win), Some(ws)) = (app.get_webview_window("main"), settings.window_state) {
                // Fase 9 #445: Validate saved WindowState against currently connected monitors
                let monitors: Vec<(i32, i32, u32, u32)> = win
                    .available_monitors()
                    .unwrap_or_default()
                    .into_iter()
                    .map(|m| {
                        let pos = m.position();
                        let sz = m.size();
                        (pos.x, pos.y, sz.width, sz.height)
                    })
                    .collect();
                let safe_ws = clamp_window_state_to_monitors(&ws, &monitors);
                if safe_ws.width >= 800
                    && safe_ws.height >= 560
                    && safe_ws.width <= 7680
                    && safe_ws.height <= 4320
                {
                    let _ = win.set_size(tauri::Size::Physical(tauri::PhysicalSize::new(
                        safe_ws.width,
                        safe_ws.height,
                    )));
                }
                if let (Some(x), Some(y)) = (safe_ws.x, safe_ws.y) {
                    let _ = win.set_position(tauri::Position::Physical(
                        tauri::PhysicalPosition::new(x, y),
                    ));
                }
            }
            if start_minimized {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.hide();
                }
            }

            let broker = Arc::new(CapabilityBroker::new(paths.clone(), dialogs, ui_sink));
            broker.set_offline_mode(settings.offline_mode);
            log_event(
                &paths,
                "info",
                "host",
                &format!("paltaforma {HOST_VERSION} iniciado correctamente"),
            );

            app.manage(HostState {
                broker,
                runtime_lock,
                bootstrap_cancel: Mutex::new(None),
                pending_deeplink: Mutex::new(initial_deeplink),
                pending_open_file: Mutex::new(initial_open_file),
                previous_crash_session: Mutex::new(previous_crash_session),
                kiosk_launch: Mutex::new(kiosk_launch),
                settings_recovered: Mutex::new(was_settings_recovered),
                tray_update_version: Mutex::new(None),
                last_window_save_at: Mutex::new(
                    std::time::Instant::now()
                        .checked_sub(std::time::Duration::from_secs(10))
                        .unwrap_or_else(std::time::Instant::now),
                ),
                is_portable_mode,
            });

            setup_system_tray(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Fase 9 #444: Debounced persistence of window size & position on move/resize (every >= 2s)
            if matches!(
                event,
                tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Moved(_)
            ) {
                if let Some(state) = window.try_state::<HostState>() {
                    let mut last = state.last_window_save_at.lock().unwrap_or_else(|e| e.into_inner());
                    if last.elapsed() >= std::time::Duration::from_secs(2) {
                        *last = std::time::Instant::now();
                        drop(last);
                        if let (Ok(size), pos_res) = (window.inner_size(), window.outer_position()) {
                            if size.width >= 800 && size.height >= 560 {
                                let path = state.broker.paths.settings_path();
                                let mut s = GlobalSettings::load_or_default(&path);
                                s.window_state = Some(WindowState {
                                    width: size.width,
                                    height: size.height,
                                    x: pos_res.as_ref().ok().map(|p| p.x),
                                    y: pos_res.as_ref().ok().map(|p| p.y),
                                });
                                let _ = s.save(&path);
                            }
                        }
                    }
                }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<HostState>();
                let path = state.broker.paths.settings_path();
                let mut s = GlobalSettings::load_or_default(&path);
                if let (Ok(size), pos_res) = (window.inner_size(), window.outer_position()) {
                    if size.width >= 800 && size.height >= 560 {
                        let (x, y) = match pos_res {
                            Ok(p) => (Some(p.x), Some(p.y)),
                            Err(_) => (None, None),
                        };
                        s.window_state = Some(WindowState {
                            width: size.width,
                            height: size.height,
                            x,
                            y,
                        });
                        let _ = s.save(&path);
                    }
                }
                // QoL #15: Optional minimize-to-tray on close
                if s.minimize_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                    return;
                }
                // Fase 1 #10 & Fase 3 #125: Confirm before exiting if tasks are active OR an overdue auto-backup is pending
                let busy_count = state.broker.in_flight_count()
                    + usize::from(state.bootstrap_cancel.lock().unwrap_or_else(|e| e.into_inner()).is_some());
                let pending_autobackup: Option<(String, String)> = if s.auto_backup_dir.is_some()
                    && s.auto_backup_interval_days > 0
                {
                    s.recent_sessions.first().and_then(|recent| {
                        let store =
                            PermissionsStore::load(&state.broker.paths.permissions_path()).ok()?;
                        let prof = store
                            .modules
                            .get(&recent.module_id)?
                            .profiles
                            .get(&recent.profile_id)?;
                        let overdue = match &prof.last_backup_at {
                            None => true,
                            Some(iso) => chrono::DateTime::parse_from_rfc3339(iso)
                                .ok()
                                .map(|dt| {
                                    chrono::Utc::now()
                                        .signed_duration_since(dt.with_timezone(&chrono::Utc))
                                        .num_days()
                                        >= i64::from(s.auto_backup_interval_days)
                                })
                                .unwrap_or(true),
                        };
                        if overdue {
                            Some((recent.module_id.clone(), recent.profile_id.clone()))
                        } else {
                            None
                        }
                    })
                } else {
                    None
                };
                if busy_count > 0 || pending_autobackup.is_some() {
                    api.prevent_close();
                    let _ = window.emit(
                        "paltaforma://confirm-exit",
                        json!({
                            "active_tasks": busy_count,
                            "pending_autobackup": pending_autobackup.map(|(m, p)| json!({ "module_id": m, "profile_id": p })),
                        }),
                    );
                } else {
                    // Clean shutdown: remove crash sentinel and purge temporary export PDFs (#234)
                    let _ = std::fs::remove_file(state.broker.paths.crash_sentinel_path());
                    state.broker.paths.clear_temp_files();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            capability_call,
            capability_call_binary,
            capability_cancel,
            read_runtime_asset,
            read_module_icon,
            bootstrap_status,
            bootstrap_start,
            bootstrap_cancel,
            list_modules,
            pick_and_inspect_zip,
            inspect_zip_path,
            confirm_install_zip,
            launch_module,
            set_instance_tainted,
            unload_module,
            uninstall_app,
            revoke_module_permissions,
            restore_module_permission,
            get_module_declared_capabilities,
            create_app_profile,
            rename_app_profile,
            duplicate_app_profile,
            delete_app_profile,
            update_app_profile_color,
            update_app_profile_meta,
            get_profile_storage_stats,
            compare_profiles_storage,
            export_profile_config_template,
            quick_check_profile_dbs_cmd,
            clear_profile_cache,
            get_print_profile,
            save_print_profile,
            list_typst_templates,
            read_typst_template,
            save_typst_template,
            delete_typst_template,
            list_typst_packages,
            list_typst_packages_detailed,
            get_builtin_typst_template,
            preview_typst_draft,
            pick_and_set_profile_logo,
            print_typst_pdf,
            import_typst_package_dialog,
            list_sidecars,
            register_sidecar_dialog,
            delete_sidecar_entry,
            take_pending_deeplink,
            parse_deeplink,
            register_deeplink_scheme,
            create_desktop_shortcut,
            set_auth_profile_secret,
            delete_auth_profile_secret,
            check_auth_profile_status,
            approve_net_host,
            approve_net_host_session,
            revoke_approved_net_host,
            set_offline_mode,
            get_network_audit,
            clear_network_audit,
            get_network_host_stats,
            invalidate_host_net_cache,
            check_local_hosts_reachability_cmd,
            read_profile_logo,
            remove_profile_logo,
            get_network_diagnostics,
            list_granted_folders,
            revoke_granted_folder,
            rename_granted_folder,
            open_granted_folder_in_explorer,
            list_private_files,
            read_private_file_preview,
            delete_private_file,
            delete_private_files_batch,
            export_private_file_dialog,
            reveal_in_explorer,
            handle_file_drop,
            handle_file_drop_detailed,
            create_backup_dialog,
            restore_backup_dialog,
            pick_and_inspect_backup,
            inspect_backup_path,
            restore_backup_from_path,
            pick_auto_backup_dir,
            run_auto_backup_now,
            list_profile_db_backups,
            restore_profile_db_backup,
            optimize_profile_db,
            open_logs_folder,
            pick_and_load_local_dev_dir,
            reload_local_dev_dir,
            check_dev_dir_mtime,
            verify_signed_registry_files,
            check_host_update,
            get_global_settings,
            save_global_settings,
            toggle_favorite_module,
            reorder_favorite_modules,
            force_exit_app,
            take_crash_sentinel,
            record_recent_session,
            exchange_list_providers_for_schema,
            exchange_list_links,
            exchange_create_link,
            exchange_set_link_status,
            exchange_revoke_link,
            exchange_get_audit,
            exchange_clear_audit,
            set_profile_archived_cmd,
            set_profile_offline_cmd,
            list_template_history_cmd,
            restore_template_version_cmd,
            export_typst_template_dialog,
            import_typst_template_dialog,
            export_private_files_zip_dialog,
            read_private_image_preview,
            set_tray_unread_count,
            check_disk_space_mb,
            set_auto_backup_passphrase_cmd,
            delete_auto_backup_passphrase_cmd,
            has_auto_backup_passphrase_cmd,
            check_latest_auto_backup_health_cmd,
            rekey_backup_dialog,
            export_profiles_inventory_dialog,
            pick_and_set_profile_signature,
            read_profile_signature,
            remove_profile_signature,
            get_private_file_sha256,
            check_keychain_health_cmd,
            read_host_log_tail_cmd,
            verify_pyodide_integrity_cmd,
            ping_sidecar_cmd,
            get_module_about_info,
            record_module_launch,
            set_do_not_disturb,
            export_markdown_pdf_dialog,
            run_profile_readonly_sql,
            get_profile_sqlite_table_stats,
            diff_backups_dialog,
            list_system_printers_cmd,
            set_persistent_folder_readonly_cmd,
            list_offline_queue_cmd,
            clear_offline_queue_cmd,
            get_module_net_host_map_cmd,
            probe_host_connectivity_cmd,
            read_module_pyc_cache,
            write_module_pyc_cache,
            take_pending_open_file,
            inspect_backup_any_path,
            export_all_profiles_backups_dialog,
            merge_profile_tables_cmd,
            import_community_templates_pack_dialog,
            export_offline_pyodide_bundle_dialog,
            import_offline_pyodide_bundle_dialog,
            rename_private_file_cmd,
            open_private_pdf_cmd,
            get_net_cache_summary_cmd,
            export_diagnostic_zip_dialog,
            check_profile_foreign_keys_cmd,
            export_audit_bundle_dialog,
            export_privacy_statement_dialog,
            check_system_health_cmd,
            get_startup_kiosk_args,
            take_settings_recovered_notice,
            export_global_settings_dialog,
            import_global_settings_dialog,
            compute_all_modules_disk_usage_cmd,
            open_app_data_folder_support_cmd,
            set_tray_update_available,
            check_deeplink_scheme_status,
            list_backup_history_cmd,
            check_profile_wal_health_cmd,
            checkpoint_profile_wal_truncate_cmd,
            explain_profile_sql_plan_cmd,
            cleanup_orphan_profile_dirs_cmd,
            reverify_all_typst_packages_cmd,
            prune_unused_typst_packages_cmd,
            scan_broken_private_files_cmd,
            get_persistent_net_audit_cmd,
            get_net_rate_limit_status_cmd,
            record_app_stability_incident_cmd,
            is_portable_mode_cmd,
            export_personal_catalog_dialog,
            pick_and_load_custom_theme_dialog,
            clear_custom_theme_cmd,
            export_master_migration_dialog,
            restore_master_migration_dialog,
            run_monthly_sqlite_integrity_sweep_cmd,
            export_sqlite_schema_doc_dialog,
            preview_builtin_template_sample_cmd,
            scan_watched_folder_new_files_cmd,
            move_private_file_to_trash_cmd,
            list_private_trash_cmd,
            restore_private_file_from_trash_cmd,
            get_private_files_type_stats_cmd,
            check_subscribed_registries_updates_cmd,
            check_registered_sidecars_health_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar paltaforma");
}
