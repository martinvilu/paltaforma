pub mod backup;
pub mod bootstrap;
pub mod broker;
pub mod config;
pub mod error;
pub mod installer;
pub mod manifest;
pub mod plugins;
pub mod protocol;

use crate::backup::{create_appbackup, restore_appbackup, BackupMetadata};
use crate::bootstrap::{check_bootstrap_status, run_bootstrap, BootstrapStatus, RuntimeLock};
use crate::broker::{CapabilityBroker, LaunchInfo};
use crate::config::{AppPaths, GlobalSettings, InstalledModuleRecord, PermissionsStore};
use crate::error::{CapabilityRequest, CapabilityResponse, HostError};
use crate::installer::{
    confirm_install_local_zip, inspect_local_zip, uninstall_module, InstallInspection,
};
use crate::plugins::host::UiEventSink;
use crate::plugins::DialogProvider;
use serde_json::json;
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
fn launch_module(state: State<'_, HostState>, module_id: String) -> Result<LaunchInfo, HostError> {
    state.broker.launch_instance(&module_id)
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
async fn create_backup_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
) -> Result<Option<BackupMetadata>, HostError> {
    let stamp = chrono::Utc::now().format("%Y-%m-%d");
    let suggested = format!("{module_id}-default-{stamp}.appbackup");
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
    let meta = tokio::task::spawn_blocking(move || create_appbackup(&paths, &module_id, &path))
        .await
        .map_err(|_| HostError::backend("Error al crear respaldo."))??;
    Ok(Some(meta))
}

#[tauri::command]
async fn restore_backup_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
) -> Result<Option<BackupMetadata>, HostError> {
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
    let meta = tokio::task::spawn_blocking(move || restore_appbackup(&paths, &module_id, &path))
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
            create_backup_dialog,
            restore_backup_dialog,
            get_global_settings,
            save_global_settings,
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar paltaforma");
}
