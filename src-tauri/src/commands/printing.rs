//! Comandos Tauri de impresión, membretes, logos/firmas de perfil y gestión de plantillas/paquetes Typst.

use crate::config::{PermissionsStore, PrintProfile, DEFAULT_PROFILE_ID};
use crate::error::HostError;
use crate::file_path_to_pathbuf;
use crate::plugins::typst_pdf::{
    compile_platform_pdf, compile_to_temp_pdf, delete_profile_template,
    get_builtin_template_source, import_community_templates_pack, import_typst_package_from_zip,
    list_profile_templates, list_system_printers, list_template_history,
    list_verified_typst_packages, list_verified_typst_packages_detailed, preview_template_draft,
    read_profile_template, restore_template_version, save_profile_template, ExportPdfOptions,
    PrinterInfo, TypstTemplateInfo, TypstTemplateVersion, VerifiedTypstPackageStatus,
};
use crate::HostState;
use serde_json::{json, Value};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::oneshot;

#[tauri::command]
pub fn get_print_profile(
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
pub fn save_print_profile(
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
pub fn list_typst_templates(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
) -> Vec<TypstTemplateInfo> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    list_profile_templates(&state.broker.paths, &module_id, pid)
}

#[tauri::command]
pub fn read_typst_template(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    name: String,
) -> Result<String, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    read_profile_template(&state.broker.paths, &module_id, pid, &name)
}

#[tauri::command]
pub fn save_typst_template(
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
pub fn delete_typst_template(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    name: String,
) -> Result<bool, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    delete_profile_template(&state.broker.paths, &module_id, pid, &name)
}

#[tauri::command]
pub fn list_typst_packages(state: State<'_, HostState>) -> Vec<String> {
    list_verified_typst_packages(&state.broker.paths)
}

#[tauri::command]
pub fn list_typst_packages_detailed(
    state: State<'_, HostState>,
) -> Vec<VerifiedTypstPackageStatus> {
    list_verified_typst_packages_detailed(&state.broker.paths)
}

#[tauri::command]
pub fn get_builtin_typst_template(template_id: String) -> Result<String, HostError> {
    get_builtin_template_source(&template_id)
}

#[tauri::command]
pub async fn preview_typst_draft(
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
pub async fn pick_and_set_profile_logo(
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
pub fn read_profile_logo(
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
pub fn remove_profile_logo(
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
pub async fn pick_and_set_profile_signature(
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
pub fn read_profile_signature(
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
pub fn remove_profile_signature(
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
#[allow(clippy::too_many_arguments)]
pub async fn print_typst_pdf(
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
pub async fn import_typst_package_dialog(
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
pub fn list_template_history_cmd(
    state: State<'_, HostState>,
    module_id: String,
    profile_id: Option<String>,
    name: String,
) -> Result<Vec<TypstTemplateVersion>, HostError> {
    let pid = profile_id.as_deref().unwrap_or(DEFAULT_PROFILE_ID);
    list_template_history(&state.broker.paths, &module_id, pid, &name)
}

#[tauri::command]
pub fn restore_template_version_cmd(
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
pub async fn export_typst_template_dialog(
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
pub async fn import_typst_template_dialog(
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
pub async fn export_markdown_pdf_dialog(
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
pub async fn list_system_printers_cmd() -> Result<Vec<PrinterInfo>, HostError> {
    tokio::task::spawn_blocking(list_system_printers)
        .await
        .map_err(|_| HostError::backend("Error al consultar impresoras del sistema."))
}

#[tauri::command]
pub async fn import_community_templates_pack_dialog(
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
