pub mod backup;
pub mod bootstrap;
pub mod broker;
pub mod config;
pub mod deeplink;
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
    InstalledModuleRecord, PermissionsStore, PrintProfile, ProfileRecord, WindowState,
    DEFAULT_PROFILE_ID,
};
use crate::deeplink::{
    create_app_shortcut, parse_paltaforma_uri, register_os_scheme_handler, ParsedDeepLink,
};
use crate::error::{CapabilityRequest, CapabilityResponse, HostError};
use crate::installer::{
    confirm_install_local_zip, inspect_local_zip, uninstall_module, InstallInspection,
};
use crate::plugins::host::UiEventSink;
use crate::plugins::net::{delete_auth_secret, store_auth_secret, NetAuditEntry};
use crate::plugins::sidecar::{SidecarRegistry, SidecarRegistryEntry};
use crate::plugins::typst_pdf::{
    compile_to_temp_pdf, delete_profile_template, get_builtin_template_source,
    import_typst_package_from_zip, list_profile_templates, list_verified_typst_packages,
    list_verified_typst_packages_detailed, preview_template_draft, read_profile_template,
    save_profile_template, ExportPdfOptions, TypstTemplateInfo, VerifiedTypstPackageStatus,
};
use crate::plugins::DialogProvider;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{mpsc, Arc, Mutex};
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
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
    pub pending_deeplink: Mutex<Option<ParsedDeepLink>>,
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
fn set_instance_tainted(
    state: State<'_, HostState>,
    instance_token: String,
    tainted: bool,
) -> Result<(), HostError> {
    state.broker.set_instance_tainted(&instance_token, tainted)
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
        "native.folders" => rec.granted_scopes.folders = None,
        "native.typst" => rec.granted_scopes.typst = None,
        "native.sqlite" => rec.granted_scopes.sqlite.clear(),
        "native.sidecar" => rec.granted_scopes.sidecar = None,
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
async fn print_typst_pdf(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    template: String,
    data: Value,
    options: ExportPdfOptions,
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
        let pdf_path = compile_to_temp_pdf(&paths, &module_id, &pid, scope, &template, &data, &options)?;

        // Attempt native print queue on Unix (`lp` / `lpr`) or fallback to OS PDF viewer for printing
        #[cfg(target_os = "linux")]
        {
            if let Ok(st) = std::process::Command::new("lp").arg(&pdf_path).status() {
                if st.success() {
                    return Ok(json!({ "printed": true, "mode": "os_spooler", "path": pdf_path.to_string_lossy() }));
                }
            }
            let _ = std::process::Command::new("xdg-open").arg(&pdf_path).spawn();
        }
        #[cfg(target_os = "macos")]
        {
            if let Ok(st) = std::process::Command::new("lpr").arg(&pdf_path).status() {
                if st.success() {
                    return Ok(json!({ "printed": true, "mode": "os_spooler", "path": pdf_path.to_string_lossy() }));
                }
            }
            let _ = std::process::Command::new("open").arg(&pdf_path).spawn();
        }
        #[cfg(target_os = "windows")]
        {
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
    state.pending_deeplink.lock().unwrap().take()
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
    let created = tokio::task::spawn_blocking(move || {
        create_app_shortcut(&target_dir, &module_id, &name, &pid, &prof_label)
    })
    .await
    .map_err(|_| HostError::backend("Error al crear acceso directo."))??;
    Ok(created.to_string_lossy().to_string())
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
fn record_recent_session(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Result<GlobalSettings, HostError> {
    let path = state.broker.paths.settings_path();
    let mut s = GlobalSettings::load_or_default(&path);
    s.record_recent(
        &module_id,
        profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID),
    );
    s.save(&path)?;
    Ok(s)
}

fn focus_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

fn setup_system_tray(app: &AppHandle) {
    let Ok(show_item) = MenuItemBuilder::with_id("show", "Mostrar paltaforma").build(app) else {
        return;
    };
    let Ok(palette_item) = MenuItemBuilder::with_id("palette", "Paleta rápida (Ctrl+K)").build(app)
    else {
        return;
    };
    let Ok(quit_item) = MenuItemBuilder::with_id("quit", "Salir").build(app) else {
        return;
    };
    let Ok(menu) = MenuBuilder::new(app)
        .items(&[&show_item, &palette_item, &quit_item])
        .build()
    else {
        return;
    };

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("paltaforma")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => focus_main_window(app),
            "palette" => {
                focus_main_window(app);
                let _ = app.emit("paltaforma://open-palette", json!({}));
            }
            "quit" => app.exit(0),
            _ => {}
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
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("could not resolve OS app_data_dir");
            let paths = AppPaths::new(data_dir);
            paths.ensure_base_dirs()?;
            paths.clear_temp_files();

            // Register `paltaforma://` URI scheme at runtime (including AppImage on Linux)
            let _ = register_os_scheme_handler();

            let initial_deeplink = std::env::args()
                .skip(1)
                .find(|a| a.starts_with("paltaforma://"))
                .and_then(|uri| parse_paltaforma_uri(&uri).ok());

            let runtime_lock = RuntimeLock::embedded()?;
            let dialogs = Arc::new(TauriDialogProvider {
                app: app.handle().clone(),
            });
            let ui_sink = Arc::new(TauriUiSink {
                app: app.handle().clone(),
            });
            let settings = GlobalSettings::load_or_default(&paths.settings_path());
            if let (Some(win), Some(ws)) = (app.get_webview_window("main"), settings.window_state) {
                if ws.width >= 800 && ws.height >= 560 && ws.width <= 7680 && ws.height <= 4320 {
                    let _ = win.set_size(tauri::Size::Physical(tauri::PhysicalSize::new(
                        ws.width, ws.height,
                    )));
                }
                if let (Some(x), Some(y)) = (ws.x, ws.y) {
                    if (-4000..=8000).contains(&x) && (-4000..=8000).contains(&y) {
                        let _ = win.set_position(tauri::Position::Physical(
                            tauri::PhysicalPosition::new(x, y),
                        ));
                    }
                }
            }

            let broker = Arc::new(CapabilityBroker::new(paths, dialogs, ui_sink));

            app.manage(HostState {
                broker,
                runtime_lock,
                bootstrap_cancel: Mutex::new(None),
                pending_deeplink: Mutex::new(initial_deeplink),
            });

            setup_system_tray(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                if let (Ok(size), pos_res) = (window.inner_size(), window.outer_position()) {
                    if size.width >= 800 && size.height >= 560 {
                        let state = window.state::<HostState>();
                        let path = state.broker.paths.settings_path();
                        let mut s = GlobalSettings::load_or_default(&path);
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
            confirm_install_zip,
            launch_module,
            set_instance_tainted,
            unload_module,
            uninstall_app,
            revoke_module_permissions,
            create_app_profile,
            rename_app_profile,
            duplicate_app_profile,
            delete_app_profile,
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
            take_pending_deeplink,
            parse_deeplink,
            register_deeplink_scheme,
            create_desktop_shortcut,
            set_auth_profile_secret,
            delete_auth_profile_secret,
            approve_net_host,
            get_network_audit,
            handle_file_drop,
            create_backup_dialog,
            restore_backup_dialog,
            get_global_settings,
            save_global_settings,
            toggle_favorite_module,
            record_recent_session,
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar paltaforma");
}
