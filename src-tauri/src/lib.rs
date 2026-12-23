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
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::{DialogExt, FilePath};
use tokio_util::sync::CancellationToken;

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
            let picked = builder.blocking_pick_files();
            Ok(picked.map(|list| {
                list.into_iter()
                    .filter_map(|fp| match fp {
                        FilePath::Path(p) => Some(p),
                        FilePath::Url(u) => u.to_file_path().ok(),
                    })
                    .collect()
            }))
        } else {
            let picked = builder.blocking_pick_file();
            Ok(picked.and_then(|fp| match fp {
                FilePath::Path(p) => Some(vec![p]),
                FilePath::Url(u) => u.to_file_path().ok().map(|p| vec![p]),
            }))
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
        let picked = builder.blocking_save_file();
        Ok(picked.and_then(|fp| match fp {
            FilePath::Path(p) => Some(p),
            FilePath::Url(u) => u.to_file_path().ok(),
        }))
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

#[tauri::command]
fn bootstrap_status(state: State<'_, HostState>) -> BootstrapStatus {
    check_bootstrap_status(&state.broker.paths, &state.runtime_lock)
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
fn list_modules(state: State<'_, HostState>) -> Result<Vec<InstalledModuleRecord>, HostError> {
    let store = PermissionsStore::load(&state.broker.paths.permissions_path())?;
    Ok(store.modules.into_values().collect())
}

#[tauri::command]
fn pick_and_inspect_zip(
    app: AppHandle,
    state: State<'_, HostState>,
) -> Result<Option<(String, InstallInspection)>, HostError> {
    let picked = app
        .dialog()
        .file()
        .set_title("Elegí un paquete de aplicación (.zip)")
        .add_filter("Paquete paltaforma", &["zip"])
        .blocking_pick_file();
    let Some(fp) = picked else {
        return Ok(None);
    };
    let path = match fp {
        FilePath::Path(p) => p,
        FilePath::Url(u) => u
            .to_file_path()
            .map_err(|_| HostError::invalid_params("Ruta de paquete inválida."))?,
    };
    let inspection = inspect_local_zip(&state.broker.paths, &path, &state.runtime_lock)?;
    Ok(Some((path.to_string_lossy().to_string(), inspection)))
}

#[tauri::command]
fn confirm_install_zip(
    state: State<'_, HostState>,
    zip_path: String,
) -> Result<InstalledModuleRecord, HostError> {
    confirm_install_local_zip(
        &state.broker.paths,
        &PathBuf::from(zip_path),
        &state.runtime_lock,
    )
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
fn uninstall_app(
    state: State<'_, HostState>,
    module_id: String,
    delete_data: bool,
) -> Result<(), HostError> {
    state.broker.revoke_module_handles(&module_id);
    uninstall_module(&state.broker.paths, &module_id, delete_data)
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
fn create_backup_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
) -> Result<Option<BackupMetadata>, HostError> {
    let stamp = chrono::Utc::now().format("%Y-%m-%d");
    let suggested = format!("{module_id}-default-{stamp}.appbackup");
    let picked = app
        .dialog()
        .file()
        .set_title("Guardar copia de seguridad (.appbackup)")
        .set_file_name(&suggested)
        .add_filter("Respaldo paltaforma", &["appbackup"])
        .blocking_save_file();
    let Some(fp) = picked else {
        return Ok(None);
    };
    let path = match fp {
        FilePath::Path(p) => p,
        FilePath::Url(u) => u
            .to_file_path()
            .map_err(|_| HostError::invalid_params("Ruta de destino inválida."))?,
    };
    let meta = create_appbackup(&state.broker.paths, &module_id, &path)?;
    Ok(Some(meta))
}

#[tauri::command]
fn restore_backup_dialog(
    app: AppHandle,
    state: State<'_, HostState>,
    module_id: String,
) -> Result<Option<BackupMetadata>, HostError> {
    let picked = app
        .dialog()
        .file()
        .set_title("Elegí una copia de seguridad (.appbackup)")
        .add_filter("Respaldo paltaforma", &["appbackup"])
        .blocking_pick_file();
    let Some(fp) = picked else {
        return Ok(None);
    };
    let path = match fp {
        FilePath::Path(p) => p,
        FilePath::Url(u) => u
            .to_file_path()
            .map_err(|_| HostError::invalid_params("Ruta de respaldo inválida."))?,
    };
    let meta = restore_appbackup(&state.broker.paths, &module_id, &path)?;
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
