//! Comandos Tauri de ecosistema, migración maestra, papelera 7d, temas y catálogos (Fase 10).

use crate::backup::{export_master_migration_bundle, restore_master_migration_bundle};
use crate::config::{
    export_personal_apps_catalog, validate_custom_theme_json, GlobalSettings, PermissionsStore,
    DEFAULT_PROFILE_ID,
};
use crate::error::HostError;
use crate::file_path_to_pathbuf;
use crate::plugins::files::{
    compute_private_files_type_stats, delete_private_file_to_trash, list_private_trash,
    restore_private_file_from_trash, scan_watched_folder_new_files, PrivateFileTypeStat,
    PrivateTrashEntry,
};
use crate::plugins::sidecar::{check_registered_sidecars_health, SidecarHealthEntry};
use crate::plugins::sqlite::{export_profile_schema_markdown, run_monthly_integrity_sweep};
use crate::plugins::typst_pdf::preview_builtin_template_sample;
use crate::registry::{
    find_registry_updates_for_installed, verify_signed_registry, AvailableModuleUpdate,
    RegistryIndex,
};
use crate::HostState;
use serde_json::Value;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::oneshot;

// ===== Fase 10 QoL (#451–#500): Ecosystem, Migration, Trash, Theme, Catalogs & Health =====

#[tauri::command]
pub fn is_portable_mode_cmd(state: State<'_, HostState>) -> bool {
    state.is_portable_mode
}

#[tauri::command]
pub async fn export_personal_catalog_dialog(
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
pub async fn pick_and_load_custom_theme_dialog(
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
pub fn clear_custom_theme_cmd(state: State<'_, HostState>) -> Result<GlobalSettings, HostError> {
    let spath = state.broker.paths.settings_path();
    let mut gs = GlobalSettings::load_or_default(&spath);
    gs.custom_theme_vars.clear();
    gs.save(&spath)?;
    Ok(gs)
}

#[tauri::command]
pub async fn export_master_migration_dialog(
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
pub async fn restore_master_migration_dialog(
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
pub async fn run_monthly_sqlite_integrity_sweep_cmd(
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
pub async fn export_sqlite_schema_doc_dialog(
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
pub async fn preview_builtin_template_sample_cmd(template_id: String) -> Result<Value, HostError> {
    tokio::task::spawn_blocking(move || preview_builtin_template_sample(&template_id))
        .await
        .map_err(|_| HostError::backend("Error al compilar plantilla de muestra."))?
}

#[tauri::command]
pub fn scan_watched_folder_new_files_cmd(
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
pub fn move_private_file_to_trash_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    key: String,
) -> Result<PrivateTrashEntry, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    delete_private_file_to_trash(&state.broker.paths, &module_id, &pid, &key)
}

#[tauri::command]
pub fn list_private_trash_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Vec<PrivateTrashEntry> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    list_private_trash(&state.broker.paths, &module_id, &pid)
}

#[tauri::command]
pub fn restore_private_file_from_trash_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    trash_id: String,
) -> Result<String, HostError> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    restore_private_file_from_trash(&state.broker.paths, &module_id, &pid, &trash_id)
}

#[tauri::command]
pub fn get_private_files_type_stats_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Vec<PrivateFileTypeStat> {
    let pid = profile_id.unwrap_or_else(|| DEFAULT_PROFILE_ID.to_string());
    compute_private_files_type_stats(&state.broker.paths, &module_id, &pid)
}

#[tauri::command]
pub async fn check_subscribed_registries_updates_cmd(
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
pub async fn download_and_inspect_registry_update_cmd(
    state: State<'_, HostState>,
    download_url: String,
    expected_sha256: String,
) -> Result<(String, crate::installer::InstallInspection), HostError> {
    if state.broker.is_offline_mode() {
        return Err(HostError::permission_denied(
            "Modo sin conexión activo: no se puede descargar la actualización.",
        ));
    }
    if !download_url.starts_with("https://") {
        return Err(HostError::invalid_params(
            "La URL de actualización debe usar HTTPS.",
        ));
    }
    let expected = expected_sha256.trim().to_ascii_lowercase();
    if expected.len() != 64 || !expected.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(HostError::invalid_params(
            "SHA-256 esperado inválido en el catálogo.",
        ));
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|_| HostError::backend("No se pudo iniciar cliente HTTP."))?;
    let resp = client
        .get(&download_url)
        .send()
        .await
        .map_err(|_| HostError::backend("No se pudo descargar el paquete actualizado."))?;
    if !resp.status().is_success() {
        return Err(HostError::backend(format!(
            "El catálogo respondió HTTP {} al descargar la actualización.",
            resp.status().as_u16()
        )));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|_| HostError::backend("Error leyendo los bytes de la actualización."))?;
    if bytes.len() > 25 * 1024 * 1024 {
        return Err(HostError::quota_exceeded(
            "El paquete descargado supera el límite máximo permitido (25 MB).",
        ));
    }
    use sha2::{Digest, Sha256};
    let actual = hex::encode(Sha256::digest(&bytes));
    if actual != expected {
        return Err(HostError::permission_denied(
            "La suma SHA-256 del paquete descargado no coincide con el catálogo firmado.",
        ));
    }
    let tmp_dir = state.broker.paths.root.join("tmp");
    std::fs::create_dir_all(&tmp_dir)
        .map_err(|_| HostError::backend("No se pudo crear carpeta temporal."))?;
    let zip_path = tmp_dir.join(format!("update-{}.palta", &actual[..16]));
    crate::plugins::write_file_atomic(&zip_path, &bytes)?;
    let paths = state.broker.paths.clone();
    let lock = state.runtime_lock.clone();
    let zp_clone = zip_path.clone();
    let insp = tokio::task::spawn_blocking(move || {
        crate::installer::inspect_local_zip(&paths, &zp_clone, &lock)
    })
    .await
    .map_err(|_| HostError::backend("Error inspeccionando paquete descargado."))??;
    Ok((zip_path.to_string_lossy().to_string(), insp))
}

#[tauri::command]
pub fn check_registered_sidecars_health_cmd(
    state: State<'_, HostState>,
) -> Vec<SidecarHealthEntry> {
    check_registered_sidecars_health(&state.broker.paths)
}
