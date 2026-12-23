pub mod backup;
pub mod bootstrap;
pub mod broker;
pub mod config;
pub mod error;
pub mod installer;
pub mod manifest;
pub mod plugins;
pub mod protocol;
pub mod registry;

use crate::backup::{create_appbackup_for_profile, restore_appbackup_for_profile, BackupMetadata};
use crate::bootstrap::{check_bootstrap_status, run_bootstrap, BootstrapStatus, RuntimeLock};
use crate::broker::{CapabilityBroker, LaunchInfo};
use crate::config::{
    create_profile, delete_profile, duplicate_profile, rename_profile, AppPaths, GlobalSettings,
    InstalledModuleRecord, PermissionsStore, PrintProfile, ProfileRecord, DEFAULT_PROFILE_ID,
};
use crate::error::{CapabilityRequest, CapabilityResponse, HostError};
use crate::installer::{
    confirm_install_local_zip, inspect_local_zip, uninstall_module, InstallInspection,
};
use crate::plugins::host::UiEventSink;
use crate::plugins::net::{delete_auth_secret, store_auth_secret, NetAuditEntry};
use crate::plugins::DialogProvider;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{mpsc, Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::{DialogExt, FilePath};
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
    }

    fn emit_notify(&self, module_id: &str, level: &str, message: &str) {
        let _ = self.app.emit(
            "paltaforma://ui-notify",
            json!({ "module_id": module_id, "level": level, "message": message }),
        );
    }
}

pub struct HostState {
    pub broker: Arc<CapabilityBroker>,
    pub runtime_lock: RuntimeLock,
    pub bootstrap_cancel: Mutex<Option<CancellationToken>>,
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

/// Serves verified Pyodide runtime, wheels, and `/inst/<ephemeral_prefix>/...` module files
/// as raw bytes over Tauri IPC so Dedicated Web Workers work identically across WebKitGTK,
/// WKWebView, and WebView2 without cross-scheme Worker fetch bugs.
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
        let mut guard = state.bootstrap_cancel.lock().unwrap();
        if let Some(prev) = guard.replace(cancel.clone()) {
            prev.cancel();
        }
    }
    let app_clone = app.clone();
    let res = run_bootstrap(
        &state.broker.paths,
        &state.runtime_lock,
        cancel,
        move |prog| {
            let _ = app_clone.emit("paltaforma://bootstrap-progress", prog);
        },
    )
    .await;
    state.bootstrap_cancel.lock().unwrap().take();
    res
}

#[tauri::command]
fn bootstrap_cancel(state: State<'_, HostState>) -> bool {
    if let Some(tok) = state.bootstrap_cancel.lock().unwrap().as_ref() {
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
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    safe_mode: Option<bool>,
) -> Result<LaunchInfo, HostError> {
    state.broker.launch_instance(
        &module_id,
        profile_id.as_deref(),
        safe_mode.unwrap_or(false),
    )
}

#[tauri::command]
fn unload_module(state: State<'_, HostState>, instance_token: String) {
    state.broker.unload_instance(&instance_token);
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
        "native.typst" => rec.granted_scopes.typst = None,
        "native.sqlite" => rec.granted_scopes.sqlite.clear(),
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
) -> Result<ProfileRecord, HostError> {
    let paths = state.broker.paths.clone();
    tokio::task::spawn_blocking(move || {
        duplicate_profile(
            &paths,
            &module_id,
            &src_profile_id,
            &dst_profile_id,
            &dst_label,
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
async fn set_auth_profile_secret(
    module_id: String,
    profile_id: Option<String>,
    auth_profile: String,
    secret: String,
) -> Result<(), HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    tokio::task::spawn_blocking(move || store_auth_secret(&module_id, &pid, &auth_profile, &secret))
        .await
        .map_err(|_| HostError::backend("Error al guardar secreto."))?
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

#[tauri::command]
async fn create_backup_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    passphrase: Option<String>,
) -> Result<Option<BackupMetadata>, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    let stamp = chrono::Utc::now().format("%Y-%m-%d");
    let suggested = format!("{module_id}-{pid}-{stamp}.appbackup");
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
    let meta = tokio::task::spawn_blocking(move || {
        create_appbackup_for_profile(&paths, &module_id, &pid, &path, pass.as_deref())
    })
    .await
    .map_err(|_| HostError::backend("Error al crear respaldo."))??;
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
fn get_global_settings(state: State<'_, HostState>) -> GlobalSettings {
    GlobalSettings::load_or_default(&state.broker.paths.settings_path())
}

#[tauri::command]
fn save_global_settings(
    state: State<'_, HostState>,
    settings: GlobalSettings,
) -> Result<(), HostError> {
    settings.save(&state.broker.paths.settings_path())
}

pub fn run() {
    tauri::Builder::default()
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
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("could not resolve OS app_data_dir");
            let paths = AppPaths::new(data_dir);
            paths.ensure_base_dirs()?;
            paths.clear_temp_files();

            let runtime_lock = RuntimeLock::embedded()?;
            let dialogs = Arc::new(TauriDialogProvider {
                app: app.handle().clone(),
            });
            let ui_sink = Arc::new(TauriUiSink {
                app: app.handle().clone(),
            });
            let broker = Arc::new(CapabilityBroker::new(paths, dialogs, ui_sink));

            app.manage(HostState {
                broker,
                runtime_lock,
                bootstrap_cancel: Mutex::new(None),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            capability_call,
            capability_call_binary,
            capability_cancel,
            read_runtime_asset,
            bootstrap_status,
            bootstrap_start,
            bootstrap_cancel,
            list_modules,
            pick_and_inspect_zip,
            confirm_install_zip,
            launch_module,
            unload_module,
            uninstall_app,
            revoke_module_permissions,
            create_app_profile,
            rename_app_profile,
            duplicate_app_profile,
            delete_app_profile,
            get_print_profile,
            save_print_profile,
            set_auth_profile_secret,
            delete_auth_profile_secret,
            approve_net_host,
            get_network_audit,
            handle_file_drop,
            create_backup_dialog,
            restore_backup_dialog,
            get_global_settings,
            save_global_settings,
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar paltaforma");
}
