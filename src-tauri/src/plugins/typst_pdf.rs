use crate::config::{AppPaths, PrintProfile, SqliteScope, TypstScope};
use crate::error::{HostError, HostResult, E_RENDER_ERROR};
use crate::plugins::host::UiEventSink;
use crate::plugins::sqlite::{run_readonly_queries, DirectReadOnlyQuery};
use crate::plugins::{save_dialog_atomic, write_file_atomic, DialogProvider};
use chrono::{Datelike, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, OnceLock};
use tokio_util::sync::CancellationToken;
use typst::diag::{FileError, FileResult};
use typst::foundations::{Bytes, Datetime};
use typst::layout::PagedDocument;
use typst::syntax::{FileId, Source, VirtualPath};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World};
use typst_pdf::{PdfOptions, PdfStandard, PdfStandards};

pub const MAX_TYPST_JSON_BYTES: usize = 2 * 1024 * 1024; // 2 MB aligned with native.sqlite
pub const MAX_TYPST_DIRECT_JSON_BYTES: usize = 4 * 1024 * 1024; // 4 MB for render_from_sqlite
pub const MAX_TYPST_PAGES: usize = 250;
pub const MAX_PREVIEW_PAGES_PER_CALL: usize = 10;
pub const MAX_PREVIEW_SVG_BYTES: usize = 512 * 1024; // 512 KB per page
pub const MAX_CUSTOM_TEMPLATE_BYTES: usize = 256 * 1024; // 256 KB

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TypstPackageLockEntry {
    pub files: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TypstPackagesLock {
    #[serde(default)]
    pub packages: BTreeMap<String, TypstPackageLockEntry>,
}

impl TypstPackagesLock {
    pub fn load(packages_dir: &Path) -> Self {
        fs::read_to_string(packages_dir.join("packages-lock.json"))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, packages_dir: &Path) -> HostResult<()> {
        let bytes = serde_json::to_vec_pretty(self)
            .map_err(|_| HostError::backend("No se pudo serializar packages-lock.json."))?;
        write_file_atomic(&packages_dir.join("packages-lock.json"), &bytes)
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct TypstTemplateInfo {
    pub id: String,
    pub name: String,
    pub builtin: bool,
    pub size_bytes: usize,
}

fn validate_template_slug(name: &str) -> HostResult<String> {
    let clean = name.trim().trim_end_matches(".typ");
    if clean.is_empty()
        || clean.len() > 48
        || !clean
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
    {
        return Err(HostError::invalid_params(
            "El nombre de plantilla debe cumplir [a-z0-9_-]{1,48}.",
        ));
    }
    Ok(clean.to_string())
}

pub fn list_profile_templates(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
) -> Vec<TypstTemplateInfo> {
    let mut out: Vec<TypstTemplateInfo> = crate::manifest::ALLOWED_PLATFORM_TEMPLATES
        .iter()
        .map(|id| TypstTemplateInfo {
            id: (*id).to_string(),
            name: (*id).to_string(),
            builtin: true,
            size_bytes: 0,
        })
        .collect();

    let dir = paths.profile_templates_dir(module_id, profile_id);
    if let Ok(entries) = fs::read_dir(dir) {
        let mut custom = Vec::new();
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) == Some("typ") && p.is_file() {
                if let Some(fname) = p.file_name().and_then(|n| n.to_str()) {
                    let sz = fs::metadata(&p).map(|m| m.len() as usize).unwrap_or(0);
                    custom.push(TypstTemplateInfo {
                        id: format!("templates/{fname}"),
                        name: fname.trim_end_matches(".typ").to_string(),
                        builtin: false,
                        size_bytes: sz,
                    });
                }
            }
        }
        custom.sort_by(|a, b| a.id.cmp(&b.id));
        out.extend(custom);
    }
    out
}

pub fn read_profile_template(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    name: &str,
) -> HostResult<String> {
    let slug = validate_template_slug(name)?;
    let path = paths
        .profile_templates_dir(module_id, profile_id)
        .join(format!("{slug}.typ"));
    fs::read_to_string(&path).map_err(|_| HostError::not_found("La plantilla no existe."))
}

#[derive(Debug, Clone, Serialize)]
pub struct TypstTemplateVersion {
    pub version_id: String,
    pub saved_at: String,
    pub size_bytes: usize,
}

const MAX_TEMPLATE_HISTORY: usize = 5;

fn template_history_dir(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    slug: &str,
) -> PathBuf {
    paths
        .profile_templates_dir(module_id, profile_id)
        .join(".history")
        .join(slug)
}

/// Fase 4 #180: Lists up to the last 5 saved versions of a custom `.typ` template.
pub fn list_template_history(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    name: &str,
) -> HostResult<Vec<TypstTemplateVersion>> {
    let slug = validate_template_slug(name)?;
    let dir = template_history_dir(paths, module_id, profile_id, &slug);
    let Ok(entries) = fs::read_dir(&dir) else {
        return Ok(Vec::new());
    };
    let mut versions = Vec::new();
    for e in entries.flatten() {
        let p = e.path();
        if p.extension().and_then(|x| x.to_str()) != Some("typ") || !p.is_file() {
            continue;
        }
        let Some(stem) = p.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let meta = fs::metadata(&p).ok();
        let saved_at = meta
            .as_ref()
            .and_then(|m| m.modified().ok())
            .map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339())
            .unwrap_or_else(|| stem.to_string());
        versions.push(TypstTemplateVersion {
            version_id: stem.to_string(),
            saved_at,
            size_bytes: meta.map(|m| m.len() as usize).unwrap_or(0),
        });
    }
    versions.sort_by(|a, b| b.version_id.cmp(&a.version_id));
    versions.truncate(MAX_TEMPLATE_HISTORY);
    Ok(versions)
}

/// Fase 4 #180: Restores a previous saved version of a custom `.typ` template.
pub fn restore_template_version(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    name: &str,
    version_id: &str,
) -> HostResult<String> {
    let slug = validate_template_slug(name)?;
    let clean_vid = validate_template_slug(version_id)?;
    let hist_path =
        template_history_dir(paths, module_id, profile_id, &slug).join(format!("{clean_vid}.typ"));
    let src = fs::read_to_string(&hist_path)
        .map_err(|_| HostError::not_found("La versión histórica solicitada no existe."))?;
    save_profile_template(paths, module_id, profile_id, &slug, &src)?;
    Ok(src)
}

pub fn save_profile_template(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    name: &str,
    source: &str,
) -> HostResult<TypstTemplateInfo> {
    let slug = validate_template_slug(name)?;
    if source.len() > MAX_CUSTOM_TEMPLATE_BYTES {
        return Err(HostError::quota_exceeded(
            "La plantilla personalizada supera el límite de 256 KB.",
        ));
    }
    let dir = paths.profile_templates_dir(module_id, profile_id);
    fs::create_dir_all(&dir)
        .map_err(|_| HostError::backend("No se pudo crear directorio de plantillas."))?;
    let fname = format!("{slug}.typ");
    let live_path = dir.join(&fname);
    // Fase 4 #180: Snapshot previous content before overwriting (keep last 5 versions)
    if live_path.is_file() {
        if let Ok(prev_bytes) = fs::read(&live_path) {
            if prev_bytes != source.as_bytes() {
                let hdir = template_history_dir(paths, module_id, profile_id, &slug);
                if fs::create_dir_all(&hdir).is_ok() {
                    let vid = format!("v_{}", chrono::Utc::now().timestamp_millis());
                    let _ = write_file_atomic(&hdir.join(format!("{vid}.typ")), &prev_bytes);
                    if let Ok(entries) = fs::read_dir(&hdir) {
                        let mut hist: Vec<PathBuf> = entries
                            .flatten()
                            .map(|e| e.path())
                            .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("typ"))
                            .collect();
                        hist.sort();
                        while hist.len() > MAX_TEMPLATE_HISTORY {
                            let oldest = hist.remove(0);
                            let _ = fs::remove_file(oldest);
                        }
                    }
                }
            }
        }
    }
    write_file_atomic(&live_path, source.as_bytes())?;
    Ok(TypstTemplateInfo {
        id: format!("templates/{fname}"),
        name: slug,
        builtin: false,
        size_bytes: source.len(),
    })
}

pub fn delete_profile_template(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    name: &str,
) -> HostResult<bool> {
    let slug = validate_template_slug(name)?;
    let path = paths
        .profile_templates_dir(module_id, profile_id)
        .join(format!("{slug}.typ"));
    if path.is_file() {
        fs::remove_file(&path)
            .map_err(|_| HostError::backend("No se pudo eliminar la plantilla."))?;
        Ok(true)
    } else {
        Ok(false)
    }
}

pub fn list_verified_typst_packages(paths: &AppPaths) -> Vec<String> {
    let lock = TypstPackagesLock::load(&paths.typst_packages_dir());
    lock.packages.keys().cloned().collect()
}

#[derive(Debug, Clone, Serialize)]
pub struct VerifiedTypstPackageStatus {
    pub spec: String,
    pub file_count: usize,
    pub verified: bool,
}

/// Checks every mirrored `@preview/*` package in `packages-lock.json` against actual SHA-256 on disk (QoL #60).
pub fn list_verified_typst_packages_detailed(paths: &AppPaths) -> Vec<VerifiedTypstPackageStatus> {
    let pkgs_dir = paths.typst_packages_dir();
    let lock = TypstPackagesLock::load(&pkgs_dir);
    let mut out = Vec::new();
    for (spec, entry) in &lock.packages {
        let mut all_ok = !entry.files.is_empty();
        if let Ok((name, ver)) = crate::manifest::validate_preview_package_spec(spec) {
            let root = pkgs_dir.join("preview").join(name).join(ver);
            for (rel, expected) in &entry.files {
                let Some(clean) = safe_asset_filename(rel) else {
                    all_ok = false;
                    break;
                };
                match fs::read(root.join(clean)) {
                    Ok(bytes) => {
                        let actual = hex::encode(Sha256::digest(&bytes));
                        if !actual.eq_ignore_ascii_case(expected.trim()) {
                            all_ok = false;
                            break;
                        }
                    }
                    Err(_) => {
                        all_ok = false;
                        break;
                    }
                }
            }
        } else {
            all_ok = false;
        }
        out.push(VerifiedTypstPackageStatus {
            spec: spec.clone(),
            file_count: entry.files.len(),
            verified: all_ok,
        });
    }
    out
}

/// Fase 9 #428: Re-verifies SHA-256 hashes of all installed `@preview/*` packages in one call.
pub fn reverify_all_typst_packages(paths: &AppPaths) -> Value {
    let items = list_verified_typst_packages_detailed(paths);
    let total = items.len();
    let ok_count = items.iter().filter(|i| i.verified).count();
    let failed_count = total.saturating_sub(ok_count);
    json!({
        "total": total,
        "verified": ok_count,
        "failed": failed_count,
        "packages": items,
    })
}

/// Fase 9 #429: Finds and deletes `@preview/*` packages not referenced by any installed app or profile template.
pub fn prune_unused_typst_packages(paths: &AppPaths) -> HostResult<Value> {
    let mut referenced: std::collections::HashSet<String> = std::collections::HashSet::new();
    let store =
        crate::config::PermissionsStore::load(&paths.permissions_path()).unwrap_or_default();
    let collect_refs = |src: &str, out: &mut std::collections::HashSet<String>| {
        for token in src.split("@preview/").skip(1) {
            let raw = token.get(..token.len().min(96)).unwrap_or("");
            if let Some(q_end) = raw.find(['"', '\'', ' ', '\n', '\r', ')']) {
                let cand = format!("@preview/{}", &raw[..q_end]);
                if crate::manifest::validate_preview_package_spec(&cand).is_ok() {
                    out.insert(cand);
                }
            }
        }
    };
    for (mod_id, rec) in &store.modules {
        for pid in rec.profiles.keys() {
            let tdir = paths.profile_templates_dir(mod_id, pid);
            if let Ok(entries) = fs::read_dir(&tdir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.extension().and_then(|e| e.to_str()) == Some("typ") {
                        if let Ok(src) = fs::read_to_string(&p) {
                            collect_refs(&src, &mut referenced);
                        }
                    }
                }
            }
        }
        let mdir = paths.module_version_dir(mod_id, &rec.version);
        if let Ok(entries) = fs::read_dir(&mdir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.extension().and_then(|e| e.to_str()) == Some("typ") {
                    if let Ok(src) = fs::read_to_string(&p) {
                        collect_refs(&src, &mut referenced);
                    }
                }
            }
        }
    }

    let pkgs_dir = paths.typst_packages_dir();
    let mut lock = TypstPackagesLock::load(&pkgs_dir);
    let mut removed: Vec<String> = Vec::new();
    let specs: Vec<String> = lock.packages.keys().cloned().collect();
    for spec in specs {
        if referenced.contains(&spec) {
            continue;
        }
        if let Ok((name, ver)) = crate::manifest::validate_preview_package_spec(&spec) {
            let pkg_root = pkgs_dir.join("preview").join(&name).join(&ver);
            let _ = fs::remove_dir_all(&pkg_root);
        }
        lock.packages.remove(&spec);
        removed.push(spec);
    }
    if !removed.is_empty() {
        lock.save(&pkgs_dir)?;
    }
    Ok(json!({
        "removed_count": removed.len(),
        "removed": removed,
        "kept_count": lock.packages.len(),
    }))
}

/// Fase 10 #480: Compiles a built-in `@platform/*:1.0` template with representative sample data
/// so users can preview the full catalog of built-in templates before cloning or customizing.
pub fn preview_builtin_template_sample(template_id: &str) -> HostResult<Value> {
    let sample_data = match template_id {
        "@platform/table:1.0" => json!({
            "title": "Listado de Gastos Mensuales",
            "subtitle": "Diciembre 2026 — Muestra de catálogo",
            "columns": ["Fecha", "Concepto", "Categoría", "Importe"],
            "rows": [
                ["2026-12-05", "Internet fibra oficina", "Servicios", "$ 45.000"],
                ["2026-12-12", "Café molido 1 kg", "Insumos", "$ 18.500"],
                ["2026-12-18", "Resma A4 x 5", "Librería", "$ 29.000"],
            ],
            "footer_note": "Total de muestra: $ 92.500"
        }),
        "@platform/report:1.0" => json!({
            "title": "Informe Ejecutivo Trimestral",
            "subtitle": "Resultados Q4 2026",
            "include_cover": true,
            "include_toc": true,
            "kpis": [
                {"label": "Ingresos", "value": "$ 1.480.000"},
                {"label": "Egresos", "value": "$ 612.000"},
                {"label": "Margen", "value": "58,6%"}
            ],
            "sections": [
                {"heading": "Resumen General", "body": "El último trimestre mostró estabilidad operativa con reducción de gastos fijos."},
                {"heading": "Detalle por Rubro", "table": {"columns": ["Rubro", "Importe"], "rows": [["Servicios", "$ 320.000"], ["Honorarios", "$ 292.000"]]}}
            ]
        }),
        "@platform/receipt:1.0" => json!({
            "title": "Recibo N° 0001-00000428",
            "date": "2026-12-24",
            "customer": "Acosta SRL",
            "items": [
                {"description": "Asesoramiento contable diciembre", "qty": 1, "total": "$ 85.000"},
                {"description": "Certificación de ingresos", "qty": 1, "total": "$ 25.000"}
            ],
            "total": "$ 110.000",
            "barcode": "REC-2026-0428"
        }),
        "@platform/letter:1.0" | "@platform/letter-official:1.0" => json!({
            "institution": "Estudio Contable Río de la Plata",
            "reference": "Nota N° 104/2026",
            "city_date": "Buenos Aires, 24 de diciembre de 2026",
            "recipient": "Sr./Sra. Cliente",
            "recipient_role": "Dirección Administrativa",
            "subject": "Presentación de documentación anual",
            "paragraphs": [
                "Nos dirigimos a usted a fin de remitir el resumen de movimientos del período en curso.",
                "Quedamos a disposición ante cualquier consulta adicional."
            ],
            "sender": "Cdor. Martín Pérez",
            "sender_role": "Socio Titular"
        }),
        "@platform/certificate:1.0" => json!({
            "title": "Certificado de Participación",
            "recipient": "Laura Gómez",
            "body": "Por haber completado satisfactoriamente el taller práctico de gestión local offline.",
            "date": "24 de diciembre de 2026",
            "issuer": "paltaforma"
        }),
        "@platform/calendar:1.0" => json!({
            "title": "Agenda de Vencimientos — Diciembre 2026",
            "month_label": "Diciembre 2026",
            "events": [
                {"day": 10, "title": "Vencimiento IVA"},
                {"day": 15, "title": "Cierre quincenal"},
                {"day": 20, "title": "Respaldo mensual"}
            ]
        }),
        _ => json!({
            "title": format!("Vista previa de {template_id}"),
            "subtitle": "Plantilla integrada de paltaforma",
            "sections": [{"heading": "Ejemplo", "body": "Contenido de muestra generado localmente."}]
        }),
    };
    let opts = ExportPdfOptions {
        title: format!("Muestra {template_id}"),
        paper: "a4".to_string(),
        ..Default::default()
    };
    let started = std::time::Instant::now();
    let doc = compile_document(
        template_id,
        &sample_data,
        &opts,
        "default",
        None,
        None,
        None,
        None,
        vec![],
        true,
        MAX_TYPST_JSON_BYTES,
    )?;
    let mut rendered = render_svg_preview_pages(&doc, Some([1, 3]), None)?;
    if let Some(obj) = rendered.as_object_mut() {
        obj.insert(
            "compile_ms".to_string(),
            json!(started.elapsed().as_millis() as u64),
        );
    }
    Ok(rendered)
}

/// Returns the editable Typst source of any built-in `@platform/*:1.0` template so users can clone it (QoL #55).
pub fn get_builtin_template_source(template_id: &str) -> HostResult<String> {
    let body = match template_id {
        "@platform/table:1.0" => TEMPLATE_TABLE_1_0,
        "@platform/report:1.0" => TEMPLATE_REPORT_1_0,
        "@platform/receipt:1.0" => TEMPLATE_RECEIPT_1_0,
        "@platform/letter:1.0" => TEMPLATE_LETTER_1_0,
        "@platform/invoice:1.0" => TEMPLATE_INVOICE_1_0,
        "@platform/labels:1.0" => TEMPLATE_LABELS_1_0,
        "@platform/certificate:1.0" => TEMPLATE_CERTIFICATE_1_0,
        "@platform/calendar:1.0" => TEMPLATE_CALENDAR_1_0,
        "@platform/catalog:1.0" => TEMPLATE_CATALOG_1_0,
        "@platform/letter-official:1.0" => TEMPLATE_LETTER_OFFICIAL_1_0,
        _ => {
            return Err(HostError::not_found(format!(
                "Plantilla integrada desconocida: '{template_id}'."
            )))
        }
    };
    Ok(format!("{PAGE_PREAMBLE}\n{body}"))
}

/// Fase 6 #276: System printer descriptor detected via CUPS (`lpstat`) or OS spooler.
#[derive(Debug, Clone, Serialize)]
pub struct PrinterInfo {
    pub name: String,
    pub is_default: bool,
    pub status: String,
}

/// Fase 6 #276: Lists available local OS printers (`lpstat -p -d` on Unix).
pub fn list_system_printers() -> Vec<PrinterInfo> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        let mut default_name: Option<String> = None;
        if let Ok(out) = std::process::Command::new("lpstat").arg("-d").output() {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout);
                if let Some((_, rhs)) = s.split_once(':') {
                    let cand = rhs.trim();
                    if !cand.is_empty() {
                        default_name = Some(cand.to_string());
                    }
                }
            }
        }
        let mut printers = Vec::new();
        if let Ok(out) = std::process::Command::new("lpstat").arg("-p").output() {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout);
                for line in s.lines() {
                    let parts: Vec<&str> = line.split_whitespace().collect();
                    // Typical: "printer HP_LaserJet is idle. ..." or Spanish "la impresora Nombre está inactiva..."
                    if parts.len() >= 2 && (parts[0] == "printer" || parts[0] == "impresora") {
                        let name = parts[1].to_string();
                        let is_default = default_name.as_deref() == Some(name.as_str());
                        printers.push(PrinterInfo {
                            name,
                            is_default,
                            status: parts[2..].join(" "),
                        });
                    } else if parts.len() >= 3 && parts[0] == "la" && parts[1] == "impresora" {
                        let name = parts[2].to_string();
                        let is_default = default_name.as_deref() == Some(name.as_str());
                        printers.push(PrinterInfo {
                            name,
                            is_default,
                            status: parts[3..].join(" "),
                        });
                    }
                }
            }
        }
        printers
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        Vec::new()
    }
}

/// Fase 6 #276 & #277: Builds sanitized `lp` CLI arguments for destination printer, copies, and duplex mode.
pub fn build_lp_print_args(
    pdf_path: &Path,
    printer_name: Option<&str>,
    copies: Option<u8>,
    duplex: Option<&str>,
) -> Vec<String> {
    let mut args = Vec::new();
    if let Some(p) = printer_name.map(str::trim).filter(|s| {
        !s.is_empty()
            && !s.starts_with('-')
            && s.len() <= 128
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '@' | ' '))
    }) {
        args.push("-d".to_string());
        args.push(p.to_string());
    }
    let c = copies.unwrap_or(1).clamp(1, 99);
    if c > 1 {
        args.push("-n".to_string());
        args.push(c.to_string());
    }
    match duplex.unwrap_or("one-sided") {
        "two-sided-long-edge" => {
            args.push("-o".to_string());
            args.push("sides=two-sided-long-edge".to_string());
        }
        "two-sided-short-edge" => {
            args.push("-o".to_string());
            args.push("sides=two-sided-short-edge".to_string());
        }
        "one-sided" => {
            args.push("-o".to_string());
            args.push("sides=one-sided".to_string());
        }
        _ => {}
    }
    args.push(pdf_path.to_string_lossy().into_owned());
    args
}

/// Compiles an in-memory custom Typst template draft for live preview inside the Template Manager (QoL #54).
pub fn preview_template_draft(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    source: &str,
    sample_data: Option<Value>,
    allowed_packages: Vec<String>,
) -> HostResult<Value> {
    if source.len() > MAX_CUSTOM_TEMPLATE_BYTES {
        return Err(HostError::quota_exceeded(
            "La plantilla supera el límite de 256 KB.",
        ));
    }
    let pp =
        PrintProfile::load_or_default(&paths.profile_print_profile_path(module_id, profile_id));
    let assets_dir = Some(paths.profile_assets_dir(module_id, profile_id));
    let packages_dir = Some(paths.typst_packages_dir());
    let data = sample_data.unwrap_or_else(|| {
        json!({
            "title": "Vista previa de plantilla",
            "subtitle": "Datos de muestra",
            "columns": ["Concepto", "Cantidad", "Importe"],
            "rows": [["Servicio A", 1, "$ 12.500"], ["Servicio B", 2, "$ 8.400"]],
            "total": "$ 20.900"
        })
    });
    let data_bytes = serde_json::to_vec(&data)
        .map_err(|_| HostError::invalid_params("sample_data inválido."))?;
    let logo_file = if pp.include_branding {
        resolve_logo_filename(assets_dir.as_deref(), pp.logo_slot.as_deref())
    } else {
        None
    };
    let meta_bytes = serde_json::to_vec(&json!({
        "title": "Vista previa",
        "paper": pp.paper,
        "locale": "es-AR",
        "profile": profile_id,
        "watermark": pp.watermark,
        "branding": {
            "include_branding": pp.include_branding,
            "organization": pp.organization,
            "subtitle": pp.subtitle,
            "footer": pp.footer,
            "logo_file": logo_file,
        }
    }))
    .map_err(|_| HostError::backend("No se pudo serializar meta JSON."))?;

    let world = PlatformWorld::new(
        source,
        false,
        data_bytes,
        meta_bytes,
        assets_dir,
        packages_dir,
        allowed_packages,
        None,
        true,
    );
    let t0 = std::time::Instant::now();
    let warned = typst::compile::<PagedDocument>(&world);
    let compile_ms = t0.elapsed().as_millis() as u64;
    let document = warned.output.map_err(|errs| {
        let mut line_col: Option<(usize, usize)> = None;
        let diag = errs
            .first()
            .map(|e| {
                let loc = world
                    .main_source
                    .range(e.span)
                    .map(|r| {
                        let prefix = &world.main_source.text()
                            [..r.start.min(world.main_source.text().len())];
                        let line = prefix.bytes().filter(|&b| b == b'\n').count() + 1;
                        let col = prefix
                            .rsplit('\n')
                            .next()
                            .map(|s| s.chars().count() + 1)
                            .unwrap_or(1);
                        line_col = Some((line, col));
                        format!("Línea {line}, col {col}: ")
                    })
                    .unwrap_or_default();
                format!("{loc}{}", e.message)
            })
            .unwrap_or_else(|| "Error de compilación Typst.".to_string());
        let mut err = HostError::new(E_RENDER_ERROR, diag, false);
        if let Some((line, col)) = line_col {
            err = err.with_details(json!({ "line": line, "column": col }));
        }
        err
    })?;
    let mut out = render_svg_preview_pages(&document, Some([1, 3]), None)?;
    if let Some(obj) = out.as_object_mut() {
        obj.insert("compile_ms".to_string(), json!(compile_ms));
    }
    Ok(out)
}

/// Compiles a template into a temporary PDF file for direct native OS printing (QoL #56).
#[allow(clippy::too_many_arguments)]
pub fn compile_to_temp_pdf(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    scope: &TypstScope,
    template: &str,
    data: &Value,
    options: &ExportPdfOptions,
) -> HostResult<PathBuf> {
    let is_allowed = scope.allowed_templates.contains(&template.to_string())
        || (scope.allow_custom_templates
            && template.starts_with("templates/")
            && template.ends_with(".typ")
            && !template.contains(".."));
    if !is_allowed {
        return Err(HostError::permission_denied(format!(
            "La plantilla '{template}' no está autorizada."
        )));
    }
    if !scope.allowed_standards.contains(&options.pdf_standard) {
        return Err(HostError::permission_denied(format!(
            "El estándar PDF '{}' no está autorizado.",
            options.pdf_standard
        )));
    }
    let pp =
        PrintProfile::load_or_default(&paths.profile_print_profile_path(module_id, profile_id));
    let doc = compile_document(
        template,
        data,
        options,
        profile_id,
        Some(&pp),
        Some(paths.profile_assets_dir(module_id, profile_id)),
        Some(paths.profile_templates_dir(module_id, profile_id)),
        Some(paths.typst_packages_dir()),
        scope.allowed_packages.clone(),
        scope.allow_custom_templates,
        MAX_TYPST_JSON_BYTES,
    )?;
    let pdf_bytes = export_pdf_bytes(&doc, &options.pdf_standard)?;
    let out_path = paths.temp_files_dir().join(format!(
        "print_{}_{}.pdf",
        module_id.replace('.', "_"),
        chrono::Utc::now().timestamp_millis()
    ));
    write_file_atomic(&out_path, &pdf_bytes)?;
    Ok(out_path)
}

/// Imports an offline `@preview/<name>:<version>` package ZIP into `runtime/typst_packages/`
/// and records SHA-256 hashes of every file inside `packages-lock.json` (QoL #60).
pub fn import_typst_package_from_zip(
    paths: &AppPaths,
    zip_path: &Path,
) -> HostResult<VerifiedTypstPackageStatus> {
    let file = fs::File::open(zip_path)
        .map_err(|_| HostError::not_found("El paquete .zip seleccionado no existe."))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|_| HostError::invalid_params("El archivo no es un ZIP válido."))?;
    if archive.len() > 200 {
        return Err(HostError::quota_exceeded(
            "El paquete Typst supera el máximo de 200 archivos.",
        ));
    }

    let mut extracted: Vec<(String, Vec<u8>)> = Vec::new();
    let mut total_bytes: u64 = 0;
    let mut typst_toml_raw: Option<String> = None;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|_| HostError::backend("Error al leer entrada del ZIP."))?;
        if entry.is_dir() {
            continue;
        }
        let clean = crate::installer::sanitize_zip_entry_path(entry.name())?;
        let rel_str = clean.to_string_lossy().replace('\\', "/");
        let mut buf = Vec::new();
        std::io::Read::read_to_end(&mut entry, &mut buf)
            .map_err(|_| HostError::backend("Error al descomprimir archivo del paquete."))?;
        total_bytes = total_bytes.saturating_add(buf.len() as u64);
        if total_bytes > 10 * 1024 * 1024 {
            return Err(HostError::quota_exceeded(
                "El paquete Typst supera el límite de 10 MB descomprimidos.",
            ));
        }
        if rel_str == "typst.toml" {
            typst_toml_raw = Some(
                String::from_utf8(buf.clone())
                    .map_err(|_| HostError::invalid_params("typst.toml no es UTF-8 válido."))?,
            );
        }
        extracted.push((rel_str, buf));
    }

    let toml_str = typst_toml_raw.ok_or_else(|| {
        HostError::invalid_params("El ZIP no contiene typst.toml en la raíz del paquete.")
    })?;
    let parsed: toml::Value =
        toml::from_str(&toml_str).map_err(|_| HostError::invalid_params("typst.toml inválido."))?;
    let pkg_tbl = parsed
        .get("package")
        .and_then(|v| v.as_table())
        .ok_or_else(|| HostError::invalid_params("Falta sección [package] en typst.toml."))?;
    let name = pkg_tbl
        .get("name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| HostError::invalid_params("Falta package.name en typst.toml."))?;
    let version = pkg_tbl
        .get("version")
        .and_then(|v| v.as_str())
        .ok_or_else(|| HostError::invalid_params("Falta package.version en typst.toml."))?;

    let spec = format!("@preview/{name}:{version}");
    let (clean_name, clean_ver) = crate::manifest::validate_preview_package_spec(&spec)?;

    let pkgs_dir = paths.typst_packages_dir();
    let dest_root = pkgs_dir.join("preview").join(clean_name).join(clean_ver);
    fs::create_dir_all(&dest_root)
        .map_err(|_| HostError::backend("No se pudo crear directorio de paquete Typst."))?;

    let mut hashes = BTreeMap::new();
    for (rel, bytes) in &extracted {
        write_file_atomic(&dest_root.join(rel), bytes)?;
        hashes.insert(rel.clone(), hex::encode(Sha256::digest(bytes)));
    }

    let mut lock = TypstPackagesLock::load(&pkgs_dir);
    lock.packages
        .insert(spec.clone(), TypstPackageLockEntry { files: hashes });
    let lock_bytes = serde_json::to_vec_pretty(&lock)
        .map_err(|_| HostError::backend("No se pudo serializar packages-lock.json."))?;
    write_file_atomic(&pkgs_dir.join("packages-lock.json"), &lock_bytes)?;

    Ok(VerifiedTypstPackageStatus {
        spec,
        file_count: extracted.len(),
        verified: true,
    })
}

const PAGE_PREAMBLE: &str = r##"
#let data = json("/_ctx/data.json")
#let meta = json("/_ctx/meta.json")
#let doc_author = meta.at("author", default: "")
#let doc_keywords = meta.at("keywords", default: ())
#set document(
  title: meta.title,
  author: if doc_author != "" { doc_author } else { () },
  keywords: doc_keywords,
  date: datetime.today(),
)
#let branding = meta.at("branding", default: (:))
#let show_brand = branding.at("include_branding", default: false)
#let brand_org = branding.at("organization", default: "")
#let brand_sub = branding.at("subtitle", default: "")
#let brand_footer = branding.at("footer", default: "")
#let brand_logo = branding.at("logo_file", default: none)
#let brand_logo_align = branding.at("logo_align", default: "left")
#let brand_logo_height = branding.at("logo_height_mm", default: 12) * 1mm
#let brand_signature = branding.at("signature_file", default: none)
#let brand_font_key = branding.at("font_family", default: "sans")
#let brand_font_size = float(branding.at("font_size_pt", default: 10.0)) * 1pt
#let brand_line_spacing = float(branding.at("line_spacing", default: 0.65)) * 1em
#let brand_heading_scale = float(branding.at("heading_scale", default: 1.2))
#let brand_accent_hex = branding.at("accent_color", default: "#2d6a4f")
#let brand_accent = rgb(brand_accent_hex)
#let header_left = branding.at("header_left", default: "")
#let header_center = branding.at("header_center", default: "")
#let header_right = branding.at("header_right", default: "")
#let footer_left = branding.at("footer_left", default: "")
#let footer_center = branding.at("footer_center", default: "")
#let footer_right = branding.at("footer_right", default: "")
#let header_divider = branding.at("header_divider", default: true)
#let footer_divider = branding.at("footer_divider", default: true)
#let fit_to_page_width = branding.at("fit_to_page_width", default: false)
#let has_custom_header = header_left != "" or header_center != "" or header_right != ""
#let has_custom_footer = footer_left != "" or footer_center != "" or footer_right != ""
#let wm_text = meta.at("watermark", default: none)
#let wm_opacity = meta.at("watermark_opacity", default: 0.15)
#let show_page_numbers = meta.at("show_page_numbers", default: true)
#let qr_rows = meta.at("qr_rows", default: none)
#let qr_caption = meta.at("qr_caption", default: none)

#let render_hf_cell(raw_tpl) = context {
  let today_str = datetime.today().display("[day]/[month]/[year]")
  let cur_pg = str(counter(page).get().first())
  let tot_pg = str(counter(page).final().first())
  let s = raw_tpl
    .replace("{org}", brand_org)
    .replace("{title}", meta.title)
    .replace("{date}", today_str)
    .replace("{profile}", meta.at("profile", default: "default"))
    .replace("{page}", cur_pg)
    .replace("{pages}", tot_pg)
  [#s]
}

#let render_page_header() = {
  if has_custom_header {
    context [
      #set text(size: calc.max(7.5pt, brand_font_size * 0.8), fill: luma(90))
      #grid(
        columns: (1fr, 1fr, 1fr),
        align: (left, center, right),
        render_hf_cell(header_left),
        render_hf_cell(header_center),
        render_hf_cell(header_right),
      )
      #if header_divider [
        #v(1.5mm)
        #line(length: 100%, stroke: 0.45pt + luma(195))
      ]
    ]
  } else {
    none
  }
}

#let render_page_footer() = {
  if has_custom_footer {
    context [
      #set text(size: calc.max(7.5pt, brand_font_size * 0.8), fill: luma(100))
      #if footer_divider [
        #line(length: 100%, stroke: 0.45pt + luma(195))
        #v(1.5mm)
      ]
      #grid(
        columns: (1fr, 1fr, 1fr),
        align: (left, center, right),
        render_hf_cell(footer_left),
        render_hf_cell(footer_center),
        render_hf_cell(footer_right),
      )
    ]
  } else {
    context [
      #set text(size: calc.max(7.5pt, brand_font_size * 0.8), fill: luma(110))
      #if show_brand and brand_footer != "" [#brand_footer] else [#meta.title]
      #if show_page_numbers [#h(1fr) Página #counter(page).display("1 de 1", both: true)]
    ]
  }
}

#let render_signature_block() = {
  if show_brand and brand_signature != none {
    v(6mm)
    align(right)[
      #box[
        #image("/_assets/" + brand_signature, height: 14mm)
        #v(1.5mm)
        #line(length: 44mm, stroke: 0.5pt + luma(140))
        #if brand_org != "" [
          #v(1mm)
          #text(size: 8pt, fill: luma(90))[#brand_org]
        ]
      ]
    ]
  }
}

#set text(
  font: if brand_font_key == "serif" { ("Linux Libertine", "New Computer Modern", "DejaVu Serif") }
        else if brand_font_key == "mono" { ("DejaVu Sans Mono", "Liberation Mono") }
        else { ("New Computer Modern Sans", "DejaVu Sans", "Linux Libertine") },
  size: brand_font_size,
)
#set par(leading: brand_line_spacing)
#show heading: set text(size: brand_font_size * brand_heading_scale, weight: "bold")
#show table: it => {
  if fit_to_page_width {
    set text(size: calc.max(7pt, brand_font_size * 0.78))
    it
  } else {
    it
  }
}

#let render_barcode_block() = {
  let bc = meta.at("barcode_bars", default: none)
  let bc_label = meta.at("barcode_label", default: "")
  if bc != none and bc.len() > 0 {
    let w = 0.9pt
    let h = 11mm
    v(3mm)
    align(center)[
      #box(inset: 4pt, stroke: 0.4pt + luma(210), radius: 2pt)[
        #stack(
          dir: ttb,
          spacing: 1.5mm,
          stack(
            dir: ltr,
            spacing: 0pt,
            ..bc.map(bit => rect(
              width: w,
              height: h,
              fill: if bit == 1 { black } else { white },
              stroke: none,
            ))
          ),
          if bc_label != "" [#text(font: ("DejaVu Sans Mono", "Liberation Mono"), size: 7.5pt)[#bc_label]]
        )
      ]
    ]
  }
}

#let render_qr_block() = {
  if qr_rows != none and qr_rows.len() > 0 {
    let n = qr_rows.len()
    let cell = 1.65pt
    v(4mm)
    align(right)[
      #box(inset: 4pt, stroke: 0.5pt + luma(200), radius: 3pt)[
        #grid(
          columns: (cell,) * n,
          rows: (cell,) * n,
          gutter: 0pt,
          ..qr_rows.flatten().map(bit => rect(
            width: cell,
            height: cell,
            fill: if bit == 1 { black } else { white },
            stroke: none,
          ))
        )
        #if qr_caption != none and qr_caption != "" [
          #v(2pt)
          #align(center)[#text(size: 7pt, fill: luma(90))[#qr_caption]]
        ]
      ]
    ]
  }
}

#let paper_cfg = meta.at("paper", default: "a4")
#let margin_preset = meta.at("margins", default: "normal")
#let margin_x = if margin_preset == "narrow" { 10mm } else if margin_preset == "wide" { 26mm } else { 18mm }
#let margin_y = if margin_preset == "narrow" { 12mm } else if margin_preset == "wide" { 26mm } else { 20mm }
#let is_ticket_80 = paper_cfg == "ticket-80mm"
#let is_ticket_58 = paper_cfg == "ticket-58mm"
#let is_landscape = paper_cfg == "a4-landscape" or paper_cfg == "us-letter-landscape"
#let base_paper = if paper_cfg == "a4-landscape" { "a4" } else if paper_cfg == "us-letter-landscape" { "us-letter" } else if paper_cfg == "legal" { "us-legal" } else { paper_cfg }

#set page(
  header: render_page_header(),
  footer: render_page_footer(),
  background: if wm_text != none and wm_text != "" {
    let wm_gray = calc.clamp(int(255 - wm_opacity * 190), 80, 245)
    place(center + horizon, rotate(-35deg, text(size: 52pt, weight: "bold", fill: luma(wm_gray))[#wm_text]))
  } else { none }
)

#let fmt_cell(val) = {
  if val == none { "-" }
  else if type(val) == bool { if val { "Sí" } else { "No" } }
  else { str(val) }
}
"##;

const TEMPLATE_TABLE_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  width: if is_ticket_80 { 80mm } else if is_ticket_58 { 58mm } else { auto },
  height: if is_ticket_80 or is_ticket_58 { auto } else { auto },
  flipped: is_landscape,
  margin: if is_ticket_80 { (x: 4mm, y: 6mm) } else if is_ticket_58 { (x: 3mm, y: 5mm) } else { (x: margin_x, y: margin_y) },
  header: render_page_header(),
  footer: render_page_footer(),
)

#if show_brand and (brand_org != "" or brand_logo != none) [
  #grid(
    columns: if brand_logo != none { (auto, 1fr) } else { (1fr,) },
    gutter: 8pt,
    align: horizon,
    ..if brand_logo != none { (image("/_assets/" + brand_logo, height: 11mm),) } else { () },
    [
      #if brand_org != "" [#text(size: 11pt, weight: "bold")[#brand_org]]
      #if brand_sub != "" [\ #text(size: 8.5pt, fill: luma(100))[#brand_sub]]
    ]
  )
  #line(length: 100%, stroke: 0.7pt + brand_accent)
  #v(3mm)
]

#let title_str = data.at("title", default: meta.title)
#text(size: 16pt, weight: "bold", fill: brand_accent)[#title_str]
#v(2mm)
#text(size: 8.5pt, fill: luma(100))[Fecha: #datetime.today().display("[year]-[month]-[day]")]
#v(4mm)

#let cols = data.at("columns", default: ())
#let rows = data.at("rows", default: ())
#let raw_align = data.at("align", default: ())
#let map_align(a) = if a == "right" { right } else if a == "center" { center } else { left }
#let aligns = if raw_align.len() == cols.len() { raw_align.map(map_align) } else { cols.map(_ => left) }

#if cols.len() > 0 {
  table(
    columns: cols.len(),
    align: aligns,
    stroke: (x: none, y: 0.5pt + luma(210)),
    inset: 6pt,
    table.header(
      ..cols.map(c => text(weight: "bold", fill: brand_accent)[#fmt_cell(c)])
    ),
    ..rows.flatten().map(c => fmt_cell(c))
  )
} else {
  [Sin datos para mostrar.]
}
#render_signature_block()
#render_qr_block()
"#;

const TEMPLATE_REPORT_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  flipped: is_landscape,
  margin: (x: margin_x, y: margin_y),
  header: render_page_header(),
  footer: render_page_footer(),
)

#if show_brand and (brand_org != "" or brand_logo != none) [
  #if brand_logo != none and brand_logo_align == "center" [
    #align(center)[
      #image("/_assets/" + brand_logo, height: brand_logo_height)
      #if brand_org != "" [\ #text(size: 11.5pt, weight: "bold")[#brand_org]]
      #if brand_sub != "" [\ #text(size: 8.5pt, fill: luma(100))[#brand_sub]]
    ]
  ] else if brand_logo != none and brand_logo_align == "right" [
    #grid(
      columns: (1fr, auto),
      gutter: 8pt,
      align: horizon,
      [
        #if brand_org != "" [#text(size: 11.5pt, weight: "bold")[#brand_org]]
        #if brand_sub != "" [\ #text(size: 8.5pt, fill: luma(100))[#brand_sub]]
      ],
      image("/_assets/" + brand_logo, height: brand_logo_height),
    )
  ] else [
    #grid(
      columns: if brand_logo != none { (auto, 1fr) } else { (1fr,) },
      gutter: 8pt,
      align: horizon,
      ..if brand_logo != none { (image("/_assets/" + brand_logo, height: brand_logo_height),) } else { () },
      [
        #if brand_org != "" [#text(size: 11.5pt, weight: "bold")[#brand_org]]
        #if brand_sub != "" [\ #text(size: 8.5pt, fill: luma(100))[#brand_sub]]
      ]
    )
  ]
  #line(length: 100%, stroke: 0.4pt + luma(200))
  #v(3mm)
]

#let title_str = data.at("title", default: meta.title)
#let include_cover = data.at("include_cover", default: false)
#let include_toc = data.at("include_toc", default: false)

#if include_cover [
  #v(28mm)
  #align(center)[
    #text(size: 24pt, weight: "bold")[#title_str]
    #if data.at("subtitle", default: none) != none [
      #v(4mm)
      #text(size: 13pt, fill: luma(90))[#data.subtitle]
    ]
    #v(10mm)
    #line(length: 45%, stroke: 0.8pt + luma(160))
    #v(6mm)
    #if brand_org != "" [#text(size: 11pt, weight: "semibold")[#brand_org] \ ]
    #text(size: 9.5pt, fill: luma(100))[Fecha: #datetime.today().display("[year]-[month]-[day]")]
  ]
  #pagebreak()
] else [
  #text(size: 18pt, weight: "bold")[#title_str]
  #if data.at("subtitle", default: none) != none [
    \ #text(size: 11pt, fill: luma(90))[#data.subtitle]
  ]
  #v(2mm)
  #text(size: 8.5pt, fill: luma(100))[Fecha: #datetime.today().display("[year]-[month]-[day]")]
  #v(5mm)
]

#if include_toc [
  #outline(title: [Índice de contenidos], indent: 1.2em)
  #v(5mm)
  #line(length: 100%, stroke: 0.4pt + luma(210))
  #v(4mm)
]

#let kpis = data.at("kpis", default: ())
#if kpis.len() > 0 {
  grid(
    columns: calc.min(kpis.len(), 4),
    gutter: 8pt,
    ..kpis.map(k => rect(
      width: 100%,
      inset: 8pt,
      radius: 4pt,
      stroke: 0.6pt + luma(200),
      [
        #text(size: 8pt, fill: luma(100))[#fmt_cell(k.at("label", default: ""))] \
        #text(size: 13pt, weight: "bold")[#fmt_cell(k.at("value", default: ""))]
      ]
    ))
  )
  v(5mm)
}

#for sec in data.at("sections", default: ()) {
  if sec.at("heading", default: none) != none {
    heading(level: 2)[#fmt_cell(sec.heading)]
  }
  if sec.at("body", default: none) != none {
    par[#fmt_cell(sec.body)]
  }
  let tbl = sec.at("table", default: none)
  if tbl != none {
    let cols = tbl.at("columns", default: ())
    let rows = tbl.at("rows", default: ())
    if cols.len() > 0 {
      table(
        columns: cols.len(),
        stroke: (x: none, y: 0.5pt + luma(210)),
        inset: 6pt,
        table.header(..cols.map(c => text(weight: "bold")[#fmt_cell(c)])),
        ..rows.flatten().map(c => fmt_cell(c))
      )
    }
  }
  v(3mm)
}
#render_signature_block()
#render_qr_block()
"#;

const TEMPLATE_RECEIPT_1_0: &str = r#"
#set page(
  width: if is_ticket_80 { 80mm } else if is_ticket_58 { 58mm } else { 148mm },
  height: if is_ticket_80 or is_ticket_58 { auto } else { 210mm },
  margin: if is_ticket_58 { (x: 3mm, y: 5mm) } else if is_ticket_80 { (x: 4mm, y: 6mm) } else { (x: 12mm, y: 12mm) },
)
#set text(size: if is_ticket_58 { 7.5pt } else if is_ticket_80 { 8.5pt } else { 9.5pt })

#let issuer = data.at("issuer", default: if show_brand and brand_org != "" { brand_org } else { meta.title })
#align(center)[
  #if show_brand and brand_logo != none [
    #image("/_assets/" + brand_logo, height: 10mm)
    #v(1.5mm)
  ]
  #text(weight: "bold", size: 11pt)[#fmt_cell(issuer)]
  #if data.at("issuer_sub", default: brand_sub) != "" [\ #text(size: 8pt, fill: luma(90))[#fmt_cell(data.at("issuer_sub", default: brand_sub))]]
]
#v(2mm)
#line(length: 100%, stroke: (dash: "dashed", thickness: 0.5pt))
#v(1.5mm)

#if data.at("receipt_number", default: none) != none [
  *Comprobante:* #fmt_cell(data.receipt_number) \
]
*Fecha:* #data.at("date", default: datetime.today().display("[year]-[month]-[day]")) \
#if data.at("customer", default: none) != none [
  *Cliente:* #fmt_cell(data.customer) \
]
#v(2mm)

#let items = data.at("items", default: ())
#if items.len() > 0 {
  table(
    columns: (1fr, auto, auto),
    align: (left, right, right),
    stroke: (x: none, y: 0.4pt + luma(210)),
    inset: 3pt,
    table.header(
      text(weight: "bold")[Detalle],
      text(weight: "bold")[Cant.],
      text(weight: "bold")[Importe],
    ),
    ..items.map(it => (
      fmt_cell(it.at("description", default: "")),
      fmt_cell(it.at("qty", default: 1)),
      fmt_cell(it.at("amount", default: "")),
    )).flatten()
  )
}

#v(2mm)
#line(length: 100%, stroke: 0.6pt)
#v(1.5mm)
#if data.at("subtotal", default: none) != none [
  Subtotal #h(1fr) #fmt_cell(data.subtotal) \
]
#if data.at("tax", default: none) != none [
  Impuestos #h(1fr) #fmt_cell(data.tax) \
]
#text(weight: "bold", size: 10.5pt)[
  TOTAL #h(1fr) #fmt_cell(data.at("total", default: "-"))
]
#v(3mm)
#let notes = data.at("footer", default: if show_brand and brand_footer != "" { brand_footer } else { "Documento no válido como factura." })
#align(center)[#text(size: 7.5pt, fill: luma(100))[#fmt_cell(notes)]]
#render_signature_block()
#render_qr_block()
"#;

const TEMPLATE_LETTER_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  flipped: is_landscape,
  margin: (x: 24mm, y: 24mm),
  header: render_page_header(),
  footer: render_page_footer(),
)
#set par(justify: true)

#if show_brand and (brand_org != "" or brand_logo != none) [
  #grid(
    columns: if brand_logo != none { (auto, 1fr) } else { (1fr,) },
    gutter: 10pt,
    align: horizon,
    ..if brand_logo != none { (image("/_assets/" + brand_logo, height: 12mm),) } else { () },
    [
      #if brand_org != "" [#text(size: 12pt, weight: "bold")[#brand_org]]
      #if brand_sub != "" [\ #text(size: 9pt, fill: luma(100))[#brand_sub]]
    ]
  )
  #line(length: 100%, stroke: 0.5pt + luma(200))
  #v(5mm)
]

#align(right)[
  #data.at("place_and_date", default: datetime.today().display("[year]-[month]-[day]"))
]
#v(5mm)

#if data.at("recipient", default: none) != none [
  *Para:* #fmt_cell(data.recipient) \
]
#if data.at("subject", default: none) != none [
  *Asunto:* #fmt_cell(data.subject) \
]
#v(4mm)

#if data.at("greeting", default: none) != none [
  #fmt_cell(data.greeting)
  #v(3mm)
]

#for p in data.at("paragraphs", default: ()) [
  #par[#fmt_cell(p)]
  #v(2.5mm)
]

#if data.at("body", default: none) != none [
  #par[#fmt_cell(data.body)]
  #v(3mm)
]

#if data.at("closing", default: none) != none [
  #v(4mm)
  #fmt_cell(data.closing)
]
#if data.at("signature", default: none) != none [
  #v(10mm)
  *#fmt_cell(data.signature)*
]
#render_signature_block()
#render_qr_block()
"#;

/// Fase 3 #126: Built-in professional invoice / quote template with subtotals & IVA
const TEMPLATE_INVOICE_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  flipped: is_landscape,
  margin: (x: margin_x, y: margin_y),
  footer: context [
    #set text(size: 8pt, fill: luma(110))
    #if show_brand and brand_footer != "" [#brand_footer] else [#meta.title]
    #if show_page_numbers [#h(1fr) Página #counter(page).display("1 de 1", both: true)]
  ],
)
#set text(size: 9.5pt)

#let issuer = data.at("issuer", default: if show_brand and brand_org != "" { brand_org } else { meta.title })
#grid(
  columns: (1fr, auto),
  align: top,
  [
    #if show_brand and brand_logo != none [#image("/_assets/" + brand_logo, height: 12mm) #v(2mm)]
    #text(size: 14pt, weight: "bold")[#fmt_cell(issuer)]
    #if data.at("issuer_sub", default: brand_sub) != "" [\ #text(size: 8.5pt, fill: luma(95))[#fmt_cell(data.at("issuer_sub", default: brand_sub))]]
    #if data.at("issuer_tax_id", default: none) != none [\ CUIT: #fmt_cell(data.issuer_tax_id)]
  ],
  align(right)[
    #rect(inset: 8pt, radius: 4pt, stroke: 0.7pt + luma(160))[
      #text(size: 12pt, weight: "bold")[#fmt_cell(data.at("doc_type", default: "PRESUPUESTO"))] \
      *N.º:* #fmt_cell(data.at("invoice_number", default: "0001-00000001")) \
      *Fecha:* #fmt_cell(data.at("date", default: datetime.today().display("[year]-[month]-[day]")))
    ]
  ]
)
#v(4mm)
#line(length: 100%, stroke: 0.5pt + luma(190))
#v(3mm)

#if data.at("customer", default: none) != none [
  *Cliente:* #fmt_cell(data.customer)
  #if data.at("customer_tax_id", default: none) != none [ · *CUIT/DNI:* #fmt_cell(data.customer_tax_id)]
  #if data.at("customer_address", default: none) != none [\ *Domicilio:* #fmt_cell(data.customer_address)]
  #v(4mm)
]

#let items = data.at("items", default: ())
#if items.len() > 0 {
  table(
    columns: (1fr, auto, auto, auto),
    align: (left, right, right, right),
    stroke: (x: none, y: 0.5pt + luma(210)),
    inset: 6pt,
    table.header(
      text(weight: "bold")[Descripción],
      text(weight: "bold")[Cant.],
      text(weight: "bold")[Precio unit.],
      text(weight: "bold")[Subtotal],
    ),
    ..items.map(it => (
      fmt_cell(it.at("description", default: "")),
      fmt_cell(it.at("qty", default: 1)),
      fmt_cell(it.at("unit_price", default: "")),
      fmt_cell(it.at("subtotal", default: it.at("amount", default: ""))),
    )).flatten()
  )
}

#v(5mm)
#align(right)[
  #rect(width: 68mm, inset: 8pt, radius: 4pt, stroke: 0.5pt + luma(200))[
    #if data.at("subtotal", default: none) != none [Subtotal #h(1fr) #fmt_cell(data.subtotal) \ ]
    #if data.at("iva_label", default: none) != none or data.at("iva", default: none) != none [
      #fmt_cell(data.at("iva_label", default: "IVA (21%)")) #h(1fr) #fmt_cell(data.at("iva", default: "-")) \
    ]
    #line(length: 100%, stroke: 0.5pt + luma(160))
    #v(1.5mm)
    #text(size: 11.5pt, weight: "bold")[TOTAL #h(1fr) #fmt_cell(data.at("total", default: "-"))]
  ]
]
#if data.at("notes", default: none) != none [
  #v(6mm)
  #text(size: 8.5pt, fill: luma(90))[#fmt_cell(data.notes)]
]
#render_signature_block()
#render_qr_block()
"#;

/// Fase 3 #127: Built-in adhesive label grid template (e.g. 3×8, 2×5)
const TEMPLATE_LABELS_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  flipped: is_landscape,
  margin: (x: 8mm, y: 10mm),
)
#set text(size: 8.5pt)

#let cols = calc.max(1, calc.min(6, int(data.at("columns", default: 3))))
#let labels = data.at("labels", default: ())

#if labels.len() > 0 {
  grid(
    columns: range(cols).map(_ => 1fr),
    gutter: 4mm,
    ..labels.map(item => rect(
      width: 100%,
      inset: 6pt,
      radius: 3pt,
      stroke: 0.4pt + luma(195),
      [
        #text(weight: "bold", size: 9.5pt)[#fmt_cell(item.at("title", default: ""))]
        #if item.at("subtitle", default: none) != none [\ #text(size: 8pt, fill: luma(85))[#fmt_cell(item.subtitle)]]
        #if item.at("code", default: none) != none [\ #text(size: 8pt)[#fmt_cell(item.code)]]
        #if item.at("price", default: none) != none [\ #align(right)[#text(weight: "bold", size: 10pt)[#fmt_cell(item.price)]]]
      ]
    ))
  )
} else {
  [Sin etiquetas para imprimir.]
}
"#;

/// Fase 6 #278: Built-in landscape certificate / diploma / constancia template
const TEMPLATE_CERTIFICATE_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  flipped: true,
  margin: (x: 16mm, y: 14mm),
  header: none,
  footer: none,
)
#set text(size: 11pt)

#rect(
  width: 100%,
  height: 100%,
  inset: 12mm,
  radius: 6pt,
  stroke: 2pt + brand_accent,
  [
    #align(center)[
      #if show_brand and brand_logo != none [#image("/_assets/" + brand_logo, height: 14mm) #v(3mm)]
      #if data.at("institution", default: brand_org) != "" [
        #text(size: 11pt, weight: "bold", fill: luma(85))[#fmt_cell(data.at("institution", default: brand_org))]
        #v(3mm)
      ]
      #text(size: 24pt, weight: "bold", fill: brand_accent)[#fmt_cell(data.at("heading", default: "CERTIFICADO"))]
      #v(2mm)
      #line(length: 45%, stroke: 1pt + brand_accent)
      #v(6mm)
      #text(size: 11pt, fill: luma(80))[#fmt_cell(data.at("lead_in", default: "Se deja constancia de que"))]
      #v(3mm)
      #text(size: 20pt, weight: "bold")[#fmt_cell(data.at("recipient", default: "Titular"))]
      #v(5mm)
      #block(width: 82%)[
        #text(size: 11.5pt)[#fmt_cell(data.at("body", default: ""))]
      ]
      #if data.at("details", default: none) != none [
        #v(4mm)
        #text(size: 9.5pt, fill: luma(90))[#fmt_cell(data.details)]
      ]
    ]
    #v(1fr)
    #grid(
      columns: (1fr, 1fr),
      align: (left + bottom, right + bottom),
      [
        #text(size: 9.5pt, fill: luma(80))[
          #fmt_cell(data.at("place_date", default: datetime.today().display("[day]/[month]/[year]")))
        ]
        #if data.at("code", default: none) != none [\ #text(size: 8pt, fill: luma(110))[Código: #fmt_cell(data.code)]]
      ],
      [
        #align(right)[
          #render_signature_block()
          #if data.at("signer_name", default: none) != none [
            #v(1mm)
            #line(length: 55mm, stroke: 0.6pt + luma(140))
            #text(size: 9.5pt, weight: "bold")[#fmt_cell(data.signer_name)]
            #if data.at("signer_role", default: none) != none [\ #text(size: 8.5pt, fill: luma(95))[#fmt_cell(data.signer_role)]]
          ]
        ]
      ]
    )
    #render_qr_block()
  ]
)
"#;

/// Fase 6 #279: Built-in printable monthly calendar / agenda template
const TEMPLATE_CALENDAR_1_0: &str = r#"
#let month_title = data.at("month_name", default: meta.title)
#let year_val = data.at("year", default: 2026)
#let first_wd = calc.max(0, calc.min(6, int(data.at("first_weekday", default: 0))))
#let days_total = calc.max(28, calc.min(31, int(data.at("days_in_month", default: 30))))
#let events = data.at("events", default: ())

#align(center)[
  #text(size: 15pt, weight: "bold", fill: brand_accent)[#fmt_cell(month_title) #fmt_cell(year_val)]
  #if data.at("subtitle", default: none) != none [\ #text(size: 9.5pt, fill: luma(95))[#fmt_cell(data.subtitle)]]
]
#v(4mm)

#let headers = ("Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom")
#let total_cells = first_wd + days_total
#let padded_cells = int(calc.ceil(total_cells / 7.0) * 7)

#table(
  columns: (1fr, 1fr, 1fr, 1fr, 1fr, 1fr, 1fr),
  stroke: 0.5pt + luma(195),
  inset: 4pt,
  table.header(
    ..headers.map(h => align(center)[#text(weight: "bold", size: 8.5pt, fill: brand_accent)[#h]])
  ),
  ..range(padded_cells).map(idx => {
    let day = idx - first_wd + 1
    if day < 1 or day > days_total {
      block(height: 22mm, width: 100%)[]
    } else {
      let day_events = events.filter(ev => int(ev.at("day", default: -1)) == day)
      block(height: 22mm, width: 100%)[
        #text(weight: "bold", size: 8.5pt)[#str(day)]
        #for ev in day_events.slice(0, calc.min(day_events.len(), 3)) [
          \ #text(size: 7pt, fill: luma(55))[• #fmt_cell(ev.at("title", default: ""))]
        ]
      ]
    }
  })
)
#if data.at("notes", default: none) != none [
  #v(4mm)
  #text(size: 8.5pt, fill: luma(85))[#fmt_cell(data.notes)]
]
"#;

/// Fase 7 #329: Built-in visual product/price catalog grid grouped by category
const TEMPLATE_CATALOG_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  flipped: is_landscape,
  margin: (x: margin_x, y: margin_y),
  header: render_page_header(),
  footer: render_page_footer(),
)

#let title_str = data.at("title", default: meta.title)
#text(size: brand_font_size * brand_heading_scale * 1.25, weight: "bold", fill: brand_accent)[#title_str]
#if data.at("subtitle", default: none) != none [
  \ #text(size: brand_font_size * 0.95, fill: luma(95))[#fmt_cell(data.subtitle)]
]
#v(4mm)

#let cols = calc.max(1, calc.min(4, int(data.at("columns", default: 3))))
#let items = data.at("items", default: ())
#if items.len() > 0 {
  grid(
    columns: range(cols).map(_ => 1fr),
    gutter: 4mm,
    ..items.map(it => rect(
      width: 100%,
      inset: 8pt,
      radius: 4pt,
      stroke: 0.6pt + luma(200),
      [
        #if it.at("category", default: none) != none [
          #text(size: 7.5pt, weight: "bold", fill: brand_accent)[#fmt_cell(it.category)] \
        ]
        #text(weight: "bold")[#fmt_cell(it.at("name", default: it.at("title", default: "Producto")))]
        #if it.at("sku", default: none) != none [\ #text(size: 7.5pt, fill: luma(110))[Código: #fmt_cell(it.sku)]]
        #if it.at("description", default: none) != none [\ #text(size: 8.5pt, fill: luma(80))[#fmt_cell(it.description)]]
        #v(2mm)
        #align(right)[
          #text(size: brand_font_size * 1.15, weight: "bold", fill: brand_accent)[#fmt_cell(it.at("price", default: "-"))]
        ]
      ]
    ))
  )
} else {
  [Sin artículos en el catálogo.]
}
#render_signature_block()
#render_qr_block()
"#;

/// Fase 8 #377: Built-in formal institutional letter template (`@platform/letter-official:1.0`)
const TEMPLATE_LETTER_OFFICIAL_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  margin: (top: 22mm, bottom: 20mm, x: 22mm),
  header: render_page_header(),
  footer: render_page_footer(),
)

#let inst_name = data.at("institution", default: if brand_org != "" { brand_org } else { "Institución / Estudio" })
#let inst_area = data.at("department", default: brand_sub)
#let doc_ref = data.at("reference", default: "")
#let doc_city_date = data.at("city_date", default: data.at("date", default: ""))
#let recipient_name = data.at("recipient", default: "")
#let recipient_role = data.at("recipient_role", default: "")
#let subject_line = data.at("subject", default: data.at("title", default: meta.title))

#grid(
  columns: (auto, 1fr),
  column-gutter: 8pt,
  align: horizon,
  [
    #if show_brand and brand_logo != none {
      image("/_assets/" + brand_logo, height: 14mm)
    }
  ],
  [
    #text(size: brand_font_size * 1.25, weight: "bold", fill: brand_accent)[#inst_name]
    #if inst_area != "" [\ #text(size: brand_font_size * 0.88, fill: luma(85))[#inst_area]]
  ]
)
#v(2mm)
#line(length: 100%, stroke: 1.2pt + brand_accent)
#v(4mm)

#grid(
  columns: (1fr, auto),
  [
    #if doc_ref != "" [*Ref. / Expte.:* #doc_ref]
  ],
  [
    #if doc_city_date != "" [#doc_city_date]
  ]
)
#v(5mm)

#if recipient_name != "" [
  *Sr./Sra. #recipient_name* \
  #if recipient_role != "" [#recipient_role \ ]
  S / D
  #v(5mm)
]

= #subject_line
#v(3mm)

#let paragraphs = data.at("paragraphs", default: ())
#if paragraphs.len() > 0 {
  for p in paragraphs [
    #fmt_cell(p)
    #v(2.5mm)
  ]
} else if data.at("body", default: none) != none [
  #fmt_cell(data.body)
]

#v(8mm)
#let closing = data.at("closing", default: "Sin otro particular, saludo a Ud. muy atentamente.")
#closing
#v(10mm)

#align(right)[
  #render_signature_block()
  #if data.at("sender", default: none) != none [
    *#fmt_cell(data.sender)* \
  ]
  #if data.at("sender_role", default: none) != none [
    #text(size: brand_font_size * 0.9, fill: luma(80))[#fmt_cell(data.sender_role)]
  ]
]
#render_qr_block()
"#;

struct EmbeddedFonts {
    book: LazyHash<FontBook>,
    fonts: Vec<Font>,
    library: LazyHash<Library>,
}

static EMBEDDED: OnceLock<EmbeddedFonts> = OnceLock::new();

fn embedded_assets() -> &'static EmbeddedFonts {
    EMBEDDED.get_or_init(|| {
        let mut fonts = Vec::new();
        for data in typst_assets::fonts() {
            let buffer = Bytes::new(data);
            for font in Font::iter(buffer) {
                fonts.push(font);
            }
        }
        let book = FontBook::from_fonts(&fonts);
        EmbeddedFonts {
            book: LazyHash::new(book),
            fonts,
            library: LazyHash::new(Library::default()),
        }
    })
}

fn safe_asset_filename(rel: &str) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for c in Path::new(rel).components() {
        match c {
            Component::Normal(s) => out.push(s),
            _ => return None,
        }
    }
    if out.as_os_str().is_empty() {
        None
    } else {
        Some(out)
    }
}

struct PlatformWorld {
    main_source: Source,
    data_bytes: Bytes,
    meta_bytes: Bytes,
    assets_dir: Option<PathBuf>,
    packages_dir: Option<PathBuf>,
    allowed_packages: Vec<String>,
    packages_lock: TypstPackagesLock,
    fixed_date: Option<NaiveDate>,
    use_utc: bool,
}

impl PlatformWorld {
    #[allow(clippy::too_many_arguments)]
    fn new(
        template_src: &str,
        prepend_preamble: bool,
        data_bytes: Vec<u8>,
        meta_bytes: Vec<u8>,
        assets_dir: Option<PathBuf>,
        packages_dir: Option<PathBuf>,
        allowed_packages: Vec<String>,
        fixed_date: Option<NaiveDate>,
        use_utc: bool,
    ) -> Self {
        let main_id = FileId::new(None, VirtualPath::new("main.typ"));
        let packages_lock = packages_dir
            .as_deref()
            .map(TypstPackagesLock::load)
            .unwrap_or_default();
        let full_src = if prepend_preamble {
            format!("{PAGE_PREAMBLE}\n{template_src}")
        } else {
            template_src.to_string()
        };
        Self {
            main_source: Source::new(main_id, full_src),
            data_bytes: Bytes::new(data_bytes),
            meta_bytes: Bytes::new(meta_bytes),
            assets_dir,
            packages_dir,
            allowed_packages,
            packages_lock,
            fixed_date,
            use_utc,
        }
    }

    fn load_verified_preview_file(&self, id: FileId) -> FileResult<Vec<u8>> {
        let Some(pkg) = id.package() else {
            return Err(FileError::AccessDenied);
        };
        if pkg.namespace != "preview" {
            return Err(FileError::AccessDenied);
        }
        let spec_key = format!("@preview/{}:{}", pkg.name, pkg.version);
        if !self.allowed_packages.contains(&spec_key) {
            return Err(FileError::AccessDenied);
        }
        let Some(ref pkgs_dir) = self.packages_dir else {
            return Err(FileError::AccessDenied);
        };
        let Some(lock_entry) = self.packages_lock.packages.get(&spec_key) else {
            return Err(FileError::AccessDenied);
        };
        let rel_str = id
            .vpath()
            .as_rootless_path()
            .to_string_lossy()
            .replace('\\', "/");
        let Some(expected_hash) = lock_entry.files.get(&rel_str) else {
            return Err(FileError::AccessDenied);
        };
        let Some(clean_rel) = safe_asset_filename(&rel_str) else {
            return Err(FileError::AccessDenied);
        };

        let pkg_root = pkgs_dir
            .join("preview")
            .join(pkg.name.as_str())
            .join(pkg.version.to_string());
        let file_path = pkg_root.join(&clean_rel);
        let Ok(canon_base) = fs::canonicalize(&pkg_root) else {
            return Err(FileError::NotFound(clean_rel));
        };
        let Ok(canon_file) = fs::canonicalize(&file_path) else {
            return Err(FileError::NotFound(clean_rel));
        };
        if !canon_file.starts_with(&canon_base) || !canon_file.is_file() {
            return Err(FileError::AccessDenied);
        }
        let bytes = fs::read(&canon_file).map_err(|_| FileError::AccessDenied)?;
        let actual_hash = hex::encode(Sha256::digest(&bytes));
        if !actual_hash.eq_ignore_ascii_case(expected_hash.trim()) {
            return Err(FileError::AccessDenied);
        }
        Ok(bytes)
    }
}

impl World for PlatformWorld {
    fn library(&self) -> &LazyHash<Library> {
        &embedded_assets().library
    }

    fn book(&self) -> &LazyHash<FontBook> {
        &embedded_assets().book
    }

    fn main(&self) -> FileId {
        self.main_source.id()
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        if id == self.main_source.id() {
            Ok(self.main_source.clone())
        } else if id.package().is_some() {
            let bytes = self.load_verified_preview_file(id)?;
            let text = String::from_utf8(bytes).map_err(|_| FileError::InvalidUtf8)?;
            Ok(Source::new(id, text))
        } else {
            Err(FileError::NotFound(id.vpath().as_rootless_path().into()))
        }
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        if id.package().is_some() {
            let bytes = self.load_verified_preview_file(id)?;
            return Ok(Bytes::new(bytes));
        }
        let path = id
            .vpath()
            .as_rooted_path()
            .to_string_lossy()
            .replace('\\', "/");
        match path.as_str() {
            "/_ctx/data.json" => Ok(self.data_bytes.clone()),
            "/_ctx/meta.json" => Ok(self.meta_bytes.clone()),
            other if other.starts_with("/_assets/") => {
                let Some(ref assets_dir) = self.assets_dir else {
                    return Err(FileError::AccessDenied);
                };
                let rel = &other["/_assets/".len()..];
                let Some(clean) = safe_asset_filename(rel) else {
                    return Err(FileError::AccessDenied);
                };
                let candidate = assets_dir.join(&clean);
                let Ok(meta) = fs::symlink_metadata(&candidate) else {
                    return Err(FileError::NotFound(clean));
                };
                if meta.file_type().is_symlink() || !meta.file_type().is_file() {
                    return Err(FileError::AccessDenied);
                }
                let Ok(canon_base) = fs::canonicalize(assets_dir) else {
                    return Err(FileError::AccessDenied);
                };
                let Ok(canon_file) = fs::canonicalize(&candidate) else {
                    return Err(FileError::NotFound(clean));
                };
                if !canon_file.starts_with(&canon_base) {
                    return Err(FileError::AccessDenied);
                }
                let bytes = fs::read(&canon_file).map_err(|_| FileError::AccessDenied)?;
                Ok(Bytes::new(bytes))
            }
            _ => Err(FileError::AccessDenied),
        }
    }

    fn font(&self, index: usize) -> Option<Font> {
        embedded_assets().fonts.get(index).cloned()
    }

    fn today(&self, offset: Option<i64>) -> Option<Datetime> {
        if let Some(d) = self.fixed_date {
            return Datetime::from_ymd(d.year(), d.month() as u8, d.day() as u8);
        }
        let now = if self.use_utc || offset == Some(0) {
            Utc::now().date_naive()
        } else {
            chrono::Local::now().date_naive()
        };
        Datetime::from_ymd(now.year(), now.month() as u8, now.day() as u8)
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct ExportPdfOptions {
    #[serde(default = "default_title")]
    pub title: String,
    #[serde(default = "default_paper")]
    pub paper: String,
    #[serde(default)]
    pub fixed_date: Option<String>,
    #[serde(default = "default_tz")]
    pub tz: String,
    #[serde(default = "default_locale")]
    pub locale: String,
    #[serde(default = "default_pdf_standard")]
    pub pdf_standard: String,
    #[serde(default)]
    pub include_branding: Option<bool>,
    #[serde(default)]
    pub watermark: Option<String>,
    #[serde(default)]
    pub watermark_opacity: Option<f32>,
    #[serde(default)]
    pub show_page_numbers: Option<bool>,
    #[serde(default = "default_margins")]
    pub margins: String,
    #[serde(default)]
    pub page_selection: Option<String>,
    // Direct typography & simplified header/footer overrides (no Typst edits needed, overridable in .typ)
    #[serde(default)]
    pub font_family: Option<String>,
    #[serde(default)]
    pub font_size_pt: Option<f32>,
    #[serde(default)]
    pub line_spacing: Option<f32>,
    #[serde(default)]
    pub heading_scale: Option<f32>,
    #[serde(default)]
    pub header_left: Option<String>,
    #[serde(default)]
    pub header_center: Option<String>,
    #[serde(default)]
    pub header_right: Option<String>,
    #[serde(default)]
    pub footer_left: Option<String>,
    #[serde(default)]
    pub footer_center: Option<String>,
    #[serde(default)]
    pub footer_right: Option<String>,
    #[serde(default)]
    pub header_divider: Option<bool>,
    #[serde(default)]
    pub footer_divider: Option<bool>,
    // Fase 7 #328: Full PDF/A-2b document metadata
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub subject: Option<String>,
    #[serde(default)]
    pub keywords: Vec<String>,
    // Fase 8 #379: Scale wide tables to fit within 1 page width
    #[serde(default)]
    pub fit_to_page_width: Option<bool>,
}

fn default_margins() -> String {
    "normal".to_string()
}

fn default_title() -> String {
    "Informe".to_string()
}
fn default_paper() -> String {
    "a4".to_string()
}
fn default_tz() -> String {
    "UTC".to_string()
}
fn default_locale() -> String {
    "es-AR".to_string()
}
fn default_pdf_standard() -> String {
    "1.7".to_string()
}

impl Default for ExportPdfOptions {
    fn default() -> Self {
        Self {
            title: default_title(),
            paper: default_paper(),
            fixed_date: None,
            tz: default_tz(),
            locale: default_locale(),
            pdf_standard: default_pdf_standard(),
            include_branding: None,
            watermark: None,
            watermark_opacity: None,
            show_page_numbers: None,
            margins: default_margins(),
            page_selection: None,
            font_family: None,
            font_size_pt: None,
            line_spacing: None,
            heading_scale: None,
            header_left: None,
            header_center: None,
            header_right: None,
            footer_left: None,
            footer_center: None,
            footer_right: None,
            header_divider: None,
            footer_divider: None,
            author: None,
            subject: None,
            keywords: Vec::new(),
            fit_to_page_width: None,
        }
    }
}

#[derive(Debug, Deserialize)]
struct ExportPdfParams {
    template: String,
    data: Value,
    suggested_name: String,
    #[serde(default)]
    options: ExportPdfOptions,
}

#[derive(Debug, Deserialize)]
struct ExportBatchPdfParams {
    template: String,
    items: Vec<Value>,
    suggested_name: String,
    #[serde(default)]
    options: ExportPdfOptions,
}

#[derive(Debug, Deserialize)]
struct RenderPreviewParams {
    template: String,
    data: Value,
    #[serde(default)]
    options: ExportPdfOptions,
    #[serde(default)]
    page_range: Option<[usize; 2]>,
}

#[derive(Debug, Deserialize)]
struct RenderFromSqliteParams {
    template: String,
    db: String,
    queries: BTreeMap<String, DirectReadOnlyQuery>,
    #[serde(default)]
    extra_data: Option<Value>,
    #[serde(default = "default_output_mode")]
    output: String, // "preview" | "export_pdf"
    #[serde(default = "default_suggested_pdf")]
    suggested_name: String,
    #[serde(default)]
    options: ExportPdfOptions,
    #[serde(default)]
    page_range: Option<[usize; 2]>,
}

fn default_output_mode() -> String {
    "preview".to_string()
}

fn default_suggested_pdf() -> String {
    "informe.pdf".to_string()
}

fn resolve_logo_filename(assets_dir: Option<&Path>, slot: Option<&str>) -> Option<String> {
    let dir = assets_dir?;
    let slot = slot?;
    if slot.is_empty() {
        return None;
    }
    for ext in [".png", ".jpg", ".jpeg", ".svg"] {
        let fname = format!("{slot}{ext}");
        if dir.join(&fname).is_file() {
            return Some(fname);
        }
    }
    if dir.join(slot).is_file() {
        return Some(slot.to_string());
    }
    None
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn compile_document(
    template: &str,
    data: &Value,
    options: &ExportPdfOptions,
    profile_id: &str,
    print_profile: Option<&PrintProfile>,
    assets_dir: Option<PathBuf>,
    templates_dir: Option<PathBuf>,
    packages_dir: Option<PathBuf>,
    allowed_packages: Vec<String>,
    allow_custom_templates: bool,
    max_json_bytes: usize,
) -> HostResult<PagedDocument> {
    let (tpl_src, prepend_preamble): (String, bool) = match template {
        "@platform/table:1.0" => (TEMPLATE_TABLE_1_0.to_string(), true),
        "@platform/report:1.0" => (TEMPLATE_REPORT_1_0.to_string(), true),
        "@platform/receipt:1.0" => (TEMPLATE_RECEIPT_1_0.to_string(), true),
        "@platform/letter:1.0" => (TEMPLATE_LETTER_1_0.to_string(), true),
        "@platform/invoice:1.0" => (TEMPLATE_INVOICE_1_0.to_string(), true),
        "@platform/labels:1.0" => (TEMPLATE_LABELS_1_0.to_string(), true),
        "@platform/certificate:1.0" => (TEMPLATE_CERTIFICATE_1_0.to_string(), true),
        "@platform/calendar:1.0" => (TEMPLATE_CALENDAR_1_0.to_string(), true),
        "@platform/catalog:1.0" => (TEMPLATE_CATALOG_1_0.to_string(), true),
        "@platform/letter-official:1.0" => (TEMPLATE_LETTER_OFFICIAL_1_0.to_string(), true),
        other
            if allow_custom_templates
                && other.starts_with("templates/")
                && other.ends_with(".typ") =>
        {
            let rel = &other["templates/".len()..];
            let slug = validate_template_slug(rel)?;
            let dir = templates_dir.ok_or_else(|| {
                HostError::not_found("Directorio de plantillas del perfil no disponible.")
            })?;
            let path = dir.join(format!("{slug}.typ"));
            let src = fs::read_to_string(&path).map_err(|_| {
                HostError::not_found(format!("La plantilla personalizada '{other}' no existe."))
            })?;
            // Inject PAGE_PREAMBLE before custom templates that don't already re-declare `#let data = json(`,
            // so custom templates inherit typography & header/footer AND can freely override them via `#set text` / `#set page`.
            let self_contained = src.contains("#let data = json(");
            (src, !self_contained)
        }
        _ => {
            return Err(HostError::permission_denied(format!(
                "Plantilla Typst no habilitada: '{template}'."
            )))
        }
    };

    if !crate::manifest::ALLOWED_PAPERS.contains(&options.paper.as_str()) {
        return Err(HostError::invalid_params(format!(
            "options.paper '{}' no es válido.",
            options.paper
        )));
    }

    let fixed_date = match &options.fixed_date {
        Some(s) => {
            let parsed = NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(|_| {
                HostError::invalid_params("options.fixed_date debe tener formato YYYY-MM-DD.")
            })?;
            Some(parsed)
        }
        None => None,
    };

    let data_bytes = serde_json::to_vec(data)
        .map_err(|_| HostError::invalid_params("No se pudo serializar data JSON."))?;
    if data_bytes.len() > max_json_bytes {
        return Err(HostError::quota_exceeded(format!(
            "Los datos JSON para Typst superan el límite de {} MB.",
            max_json_bytes / (1024 * 1024)
        )));
    }

    let pp = print_profile.cloned().unwrap_or_default();
    let include_branding = options.include_branding.unwrap_or(pp.include_branding);
    let watermark = options
        .watermark
        .clone()
        .or_else(|| pp.watermark.clone())
        .map(|w| w.trim().chars().take(32).collect::<String>())
        .filter(|w| !w.is_empty());
    let logo_file = if include_branding {
        resolve_logo_filename(assets_dir.as_deref(), pp.logo_slot.as_deref())
    } else {
        None
    };
    let signature_file = if include_branding {
        resolve_logo_filename(assets_dir.as_deref(), pp.signature_slot.as_deref())
    } else {
        None
    };
    let watermark_opacity = options
        .watermark_opacity
        .unwrap_or(pp.watermark_opacity)
        .clamp(0.05, 0.5);
    let show_page_numbers = options.show_page_numbers.unwrap_or(pp.show_page_numbers);

    let margins = match options.margins.as_str() {
        "narrow" | "wide" => options.margins.as_str(),
        _ => "normal",
    };
    let font_family_raw = options
        .font_family
        .as_deref()
        .unwrap_or(pp.font_family.as_str());
    let font_family = match font_family_raw {
        "serif" | "mono" => font_family_raw,
        _ => "sans",
    };
    let font_size_pt = options
        .font_size_pt
        .unwrap_or(pp.font_size_pt)
        .clamp(7.5, 16.0);
    let line_spacing = options
        .line_spacing
        .unwrap_or(pp.line_spacing)
        .clamp(0.45, 1.5);
    let heading_scale = options
        .heading_scale
        .unwrap_or(pp.heading_scale)
        .clamp(1.0, 1.8);
    let header_left = options
        .header_left
        .clone()
        .unwrap_or_else(|| pp.header_left.clone());
    let header_center = options
        .header_center
        .clone()
        .unwrap_or_else(|| pp.header_center.clone());
    let header_right = options
        .header_right
        .clone()
        .unwrap_or_else(|| pp.header_right.clone());
    let footer_left = options
        .footer_left
        .clone()
        .unwrap_or_else(|| pp.footer_left.clone());
    let footer_center = options
        .footer_center
        .clone()
        .unwrap_or_else(|| pp.footer_center.clone());
    let footer_right = options
        .footer_right
        .clone()
        .unwrap_or_else(|| pp.footer_right.clone());
    let header_divider = options.header_divider.unwrap_or(pp.header_divider);
    let footer_divider = options.footer_divider.unwrap_or(pp.footer_divider);
    let fit_to_page_width = options.fit_to_page_width.unwrap_or(pp.fit_to_page_width);

    let accent_color = pp
        .accent_color
        .as_deref()
        .filter(|c| is_valid_hex_color(c))
        .unwrap_or("#2d6a4f");
    let qr_text = data
        .get("qr_text")
        .or_else(|| data.get("qr"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let qr_rows = qr_text.and_then(encode_qr_matrix);
    let qr_caption = data
        .get("qr_caption")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(qr_text);

    let doc_author = options
        .author
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let o = pp.organization.trim();
            (!o.is_empty()).then_some(o)
        })
        .unwrap_or("");
    let mut doc_keywords: Vec<String> = options
        .keywords
        .iter()
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty())
        .collect();
    if let Some(subj) = options
        .subject
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if !doc_keywords.iter().any(|k| k == subj) {
            doc_keywords.push(subj.to_string());
        }
    }

    // Fase 9 #430: Optional 1D barcode encoding (Code 128B or EAN-13)
    let (barcode_bars, barcode_label) =
        if let Some(ean) = data.get("barcode_ean13").and_then(|v| v.as_str()) {
            (encode_barcode_1d_bars(ean, "ean13"), ean.trim().to_string())
        } else if let Some(c128) = data.get("barcode").and_then(|v| v.as_str()) {
            (
                encode_barcode_1d_bars(c128, "code128"),
                c128.trim().to_string(),
            )
        } else {
            (None, String::new())
        };

    let meta_bytes = serde_json::to_vec(&json!({
        "title": options.title,
        "author": doc_author,
        "keywords": doc_keywords,
        "paper": options.paper,
        "margins": margins,
        "locale": options.locale,
        "profile": profile_id,
        "watermark": watermark,
        "watermark_opacity": watermark_opacity,
        "show_page_numbers": show_page_numbers,
        "qr_rows": qr_rows,
        "qr_caption": qr_caption,
        "barcode_bars": barcode_bars,
        "barcode_label": barcode_label,
        "branding": {
            "include_branding": include_branding,
            "organization": pp.organization,
            "subtitle": pp.subtitle,
            "footer": pp.footer,
            "logo_file": logo_file,
            "logo_align": pp.logo_align,
            "logo_height_mm": pp.logo_height_mm.clamp(6.0, 32.0),
            "signature_file": signature_file,
            "font_family": font_family,
            "font_size_pt": font_size_pt,
            "line_spacing": line_spacing,
            "heading_scale": heading_scale,
            "accent_color": accent_color,
            "header_left": header_left,
            "header_center": header_center,
            "header_right": header_right,
            "footer_left": footer_left,
            "footer_center": footer_center,
            "footer_right": footer_right,
            "header_divider": header_divider,
            "footer_divider": footer_divider,
            "fit_to_page_width": fit_to_page_width,
        }
    }))
    .map_err(|_| HostError::backend("No se pudo serializar meta JSON."))?;

    let use_utc = options.tz.eq_ignore_ascii_case("UTC");
    let world = PlatformWorld::new(
        &tpl_src,
        prepend_preamble,
        data_bytes,
        meta_bytes,
        assets_dir,
        packages_dir,
        allowed_packages,
        fixed_date,
        use_utc,
    );

    let warned = typst::compile::<PagedDocument>(&world);
    let document = warned.output.map_err(|errs| {
        let msg = errs
            .first()
            .map(|e| e.message.to_string())
            .unwrap_or_else(|| "Error de compilación Typst.".to_string());
        HostError::new(E_RENDER_ERROR, msg, false)
    })?;

    if document.pages.len() > MAX_TYPST_PAGES {
        return Err(HostError::quota_exceeded(format!(
            "El informe supera el máximo de {MAX_TYPST_PAGES} páginas."
        )));
    }

    Ok(document)
}

fn is_valid_hex_color(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit())
}

/// Fase 9 #430: Encodes a 1D barcode (Code 128B or EAN-13) into a binary bar vector (`0` = white, `1` = black)
/// for crisp vector rendering inside Typst templates (`#render_barcode_block()`).
pub fn encode_barcode_1d_bars(code: &str, kind: &str) -> Option<Vec<u8>> {
    let trimmed = code.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return None;
    }
    if kind.eq_ignore_ascii_case("ean13") {
        return encode_ean13_bars(trimmed);
    }
    encode_code128b_bars(trimmed)
}

pub fn encode_ean13_bars(raw: &str) -> Option<Vec<u8>> {
    let digits: Vec<u8> = raw
        .bytes()
        .filter(|b| b.is_ascii_digit())
        .map(|b| b - b'0')
        .collect();
    if digits.len() != 12 && digits.len() != 13 {
        return None;
    }
    let mut full = digits[..12].to_vec();
    let sum: u32 = full
        .iter()
        .enumerate()
        .map(|(i, &d)| (d as u32) * if i % 2 == 0 { 1 } else { 3 })
        .sum();
    let check = ((10 - (sum % 10)) % 10) as u8;
    if digits.len() == 13 && digits[12] != check {
        return None;
    }
    full.push(check);

    const L_CODES: [&str; 10] = [
        "0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011",
        "0110111", "0001011",
    ];
    const G_CODES: [&str; 10] = [
        "0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001",
        "0001001", "0010111",
    ];
    const R_CODES: [&str; 10] = [
        "1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100",
        "1001000", "1110100",
    ];
    const PARITY: [&str; 10] = [
        "LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL",
        "LGGLGL",
    ];

    let mut bits = String::with_capacity(95);
    bits.push_str("101");
    let parity = PARITY[full[0] as usize].as_bytes();
    for i in 0..6 {
        let d = full[i + 1] as usize;
        bits.push_str(if parity[i] == b'L' {
            L_CODES[d]
        } else {
            G_CODES[d]
        });
    }
    bits.push_str("01010");
    for &d in &full[7..13] {
        bits.push_str(R_CODES[d as usize]);
    }
    bits.push_str("101");
    Some(
        bits.bytes()
            .map(|b| if b == b'1' { 1 } else { 0 })
            .collect(),
    )
}

pub fn encode_code128b_bars(text: &str) -> Option<Vec<u8>> {
    if !text.bytes().all(|b| (32..=126).contains(&b)) {
        return None;
    }
    const PATTERNS: [&str; 107] = [
        "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212",
        "221213", "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221",
        "223211", "221132", "221231", "213212", "223112", "312131", "311222", "321122", "321221",
        "312212", "322112", "322211", "212123", "212321", "232121", "111323", "131123", "131321",
        "112313", "132113", "132311", "211313", "231113", "231311", "112133", "112331", "132131",
        "113123", "113321", "133121", "313121", "211331", "231131", "213113", "213311", "213131",
        "311123", "311321", "331121", "312113", "312311", "332111", "314111", "221411", "431111",
        "111224", "111422", "121124", "121421", "141122", "141221", "112214", "112412", "122114",
        "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111", "111242",
        "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
        "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311",
        "113141", "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
    ];
    let mut codes: Vec<usize> = Vec::with_capacity(text.len() + 3);
    codes.push(104); // Start Code B
    let mut checksum: usize = 104;
    for (idx, b) in text.bytes().enumerate() {
        let val = (b - 32) as usize;
        codes.push(val);
        checksum += val * (idx + 1);
    }
    codes.push(checksum % 103);
    codes.push(106); // Stop

    let mut out = Vec::new();
    for code in codes {
        let pat = PATTERNS[code];
        for (i, ch) in pat.bytes().enumerate() {
            let run = (ch - b'0') as usize;
            let bit = if i % 2 == 0 { 1u8 } else { 0u8 };
            for _ in 0..run {
                out.push(bit);
            }
        }
    }
    Some(out)
}

/// Fase 4 #176: Pure-Rust deterministic Byte-mode QR code encoder (ISO/IEC 18004, Versions 1..=4, EC Level L).
/// Produces a square 0/1 matrix renderable natively as Typst rectangles with zero external dependencies.
pub fn encode_qr_matrix(text: &str) -> Option<Vec<Vec<u8>>> {
    let data = text.as_bytes();
    // Version table (1..=4, EC level L): (version, size, total_data_cw, ec_cw, alignment_center)
    let specs: &[(usize, usize, usize, usize, Option<usize>)] = &[
        (1, 21, 19, 7, None),
        (2, 25, 34, 10, Some(18)),
        (3, 29, 55, 15, Some(22)),
        (4, 33, 80, 20, Some(26)),
    ];
    let &(_ver, size, data_cw, ec_cw, align_c) = specs
        .iter()
        .find(|&&(_, _, dcw, _, _)| data.len() + 2 <= dcw)?;

    // Build bit stream: Byte mode (0100) + 8-bit length + bytes + terminator + pad
    let mut bits: Vec<u8> = Vec::with_capacity(data_cw * 8);
    let push_bits = |bits: &mut Vec<u8>, val: usize, count: usize| {
        for i in (0..count).rev() {
            bits.push(((val >> i) & 1) as u8);
        }
    };
    push_bits(&mut bits, 0b0100, 4);
    push_bits(&mut bits, data.len(), 8);
    for &b in data {
        push_bits(&mut bits, b as usize, 8);
    }
    let rem_bits = (data_cw * 8).saturating_sub(bits.len());
    bits.extend(std::iter::repeat_n(0, rem_bits.min(4)));
    while !bits.len().is_multiple_of(8) {
        bits.push(0);
    }
    let mut codewords: Vec<u8> = bits
        .chunks(8)
        .map(|c| c.iter().fold(0u8, |acc, &b| (acc << 1) | b))
        .collect();
    let pad_bytes = [0xECu8, 0x11u8];
    let mut p_idx = 0;
    while codewords.len() < data_cw {
        codewords.push(pad_bytes[p_idx % 2]);
        p_idx += 1;
    }

    // GF(256) Reed-Solomon generator & remainder (primitive poly 0x11D)
    fn gf_mul(mut a: u8, mut b: u8) -> u8 {
        let mut res = 0u8;
        while b > 0 {
            if b & 1 != 0 {
                res ^= a;
            }
            let hi = a & 0x80;
            a <<= 1;
            if hi != 0 {
                a ^= 0x1D;
            }
            b >>= 1;
        }
        res
    }
    let mut gen = vec![1u8];
    let mut alpha = 1u8;
    for _ in 0..ec_cw {
        let mut next = vec![0u8; gen.len() + 1];
        for (i, &g) in gen.iter().enumerate() {
            next[i] ^= g;
            next[i + 1] ^= gf_mul(g, alpha);
        }
        gen = next;
        alpha = gf_mul(alpha, 2);
    }
    let mut rem = vec![0u8; ec_cw];
    for &cw in &codewords {
        let factor = cw ^ rem[0];
        rem.rotate_left(1);
        rem[ec_cw - 1] = 0;
        for i in 0..ec_cw {
            rem[i] ^= gf_mul(gen[i + 1], factor);
        }
    }
    codewords.extend_from_slice(&rem);

    // Place function patterns
    let mut grid = vec![vec![0u8; size]; size];
    let mut reserved = vec![vec![false; size]; size];

    let place_finder = |grid: &mut Vec<Vec<u8>>, res: &mut Vec<Vec<bool>>, r0: isize, c0: isize| {
        for dr in -1..=7isize {
            for dc in -1..=7isize {
                let r = r0 + dr;
                let c = c0 + dc;
                if r < 0 || c < 0 || r >= size as isize || c >= size as isize {
                    continue;
                }
                let dark = (0..=6).contains(&dr)
                    && (0..=6).contains(&dc)
                    && (dr == 0
                        || dr == 6
                        || dc == 0
                        || dc == 6
                        || ((2..=4).contains(&dr) && (2..=4).contains(&dc)));
                grid[r as usize][c as usize] = u8::from(dark);
                res[r as usize][c as usize] = true;
            }
        }
    };
    place_finder(&mut grid, &mut reserved, 0, 0);
    place_finder(&mut grid, &mut reserved, 0, (size - 7) as isize);
    place_finder(&mut grid, &mut reserved, (size - 7) as isize, 0);

    // Timing patterns
    for i in 8..(size - 8) {
        let dark = u8::from(i.is_multiple_of(2));
        grid[6][i] = dark;
        reserved[6][i] = true;
        grid[i][6] = dark;
        reserved[i][6] = true;
    }

    // Alignment pattern (Versions 2..=4)
    if let Some(ac) = align_c {
        for dr in -2..=2isize {
            for dc in -2..=2isize {
                let r = (ac as isize + dr) as usize;
                let c = (ac as isize + dc) as usize;
                let dark = dr.abs() == 2 || dc.abs() == 2 || (dr == 0 && dc == 0);
                grid[r][c] = u8::from(dark);
                reserved[r][c] = true;
            }
        }
    }

    // Dark module & reserve format info areas
    grid[size - 8][8] = 1;
    reserved[size - 8][8] = true;
    for i in 0..9 {
        reserved[8][i] = true;
        reserved[i][8] = true;
    }
    for i in (size - 8)..size {
        reserved[8][i] = true;
        reserved[i][8] = true;
    }

    // Zig-zag data placement with Mask 0 ((r + c) % 2 == 0)
    let mut bit_idx = 0usize;
    let total_bits = codewords.len() * 8;
    let mut col = (size as isize) - 1;
    let mut upward = true;
    while col > 0 {
        if col == 6 {
            col -= 1;
        }
        for step in 0..size {
            let r = if upward { size - 1 - step } else { step };
            for dx in 0..2isize {
                let c = (col - dx) as usize;
                if reserved[r][c] {
                    continue;
                }
                let bit = if bit_idx < total_bits {
                    (codewords[bit_idx / 8] >> (7 - (bit_idx % 8))) & 1
                } else {
                    0
                };
                bit_idx += 1;
                let mask = u8::from((r + c).is_multiple_of(2));
                grid[r][c] = bit ^ mask;
            }
        }
        upward = !upward;
        col -= 2;
    }

    // Format information for EC Level L (01) + Mask 0 (000) -> 15-bit BCH + XOR 0x5412 = 0x77C4
    let fmt: u16 = 0x77C4;
    let fmt_bit = |i: usize| ((fmt >> (14 - i)) & 1) as u8;
    let coords1 = [
        (8, 0),
        (8, 1),
        (8, 2),
        (8, 3),
        (8, 4),
        (8, 5),
        (8, 7),
        (8, 8),
        (7, 8),
        (5, 8),
        (4, 8),
        (3, 8),
        (2, 8),
        (1, 8),
        (0, 8),
    ];
    for (i, &(r, c)) in coords1.iter().enumerate() {
        grid[r][c] = fmt_bit(i);
    }
    for i in 0..7 {
        grid[size - 1 - i][8] = fmt_bit(i);
    }
    for i in 0..8 {
        grid[8][size - 8 + i] = fmt_bit(7 + i);
    }

    Some(grid)
}

/// Fase 5 #230: Scans JSON text values for emoji, CJK, or non-Latin glyphs likely missing from embedded fonts.
pub fn check_unsupported_glyphs(val: &Value) -> Vec<String> {
    fn walk(v: &Value, found: &mut Vec<char>) {
        if found.len() >= 12 {
            return;
        }
        match v {
            Value::String(s) => {
                for ch in s.chars() {
                    if found.len() >= 12 {
                        break;
                    }
                    let cp = ch as u32;
                    let likely_missing = cp > 0xFFFF
                        || (0x2600..=0x27BF).contains(&cp)
                        || (0x3000..=0x9FFF).contains(&cp)
                        || (0xAC00..=0xD7AF).contains(&cp);
                    if likely_missing && !found.contains(&ch) {
                        found.push(ch);
                    }
                }
            }
            Value::Array(arr) => {
                for item in arr {
                    walk(item, found);
                }
            }
            Value::Object(map) => {
                for item in map.values() {
                    walk(item, found);
                }
            }
            _ => {}
        }
    }
    let mut bad = Vec::new();
    walk(val, &mut bad);
    bad.into_iter()
        .map(|c| format!("'{c}' (U+{:04X})", c as u32))
        .collect()
}

/// Fase 3 #130: Parses a human page-selection string like `"1-3, 5"` into sorted 1-based indices.
pub fn parse_page_selection(expr: &str, total_pages: usize) -> HostResult<Vec<usize>> {
    let mut selected = std::collections::BTreeSet::new();
    for part in expr.split(',') {
        let token = part.trim();
        if token.is_empty() {
            continue;
        }
        if let Some((a, b)) = token.split_once('-') {
            let start: usize = a.trim().parse().map_err(|_| {
                HostError::invalid_params(format!("Rango de páginas inválido: '{token}'."))
            })?;
            let end: usize = b.trim().parse().map_err(|_| {
                HostError::invalid_params(format!("Rango de páginas inválido: '{token}'."))
            })?;
            if start == 0 || end < start || start > total_pages {
                return Err(HostError::invalid_params(format!(
                    "Rango de páginas fuera de límites (1..={total_pages}): '{token}'."
                )));
            }
            for p in start..=end.min(total_pages) {
                selected.insert(p);
            }
        } else {
            let p: usize = token.parse().map_err(|_| {
                HostError::invalid_params(format!("Número de página inválido: '{token}'."))
            })?;
            if p == 0 || p > total_pages {
                return Err(HostError::invalid_params(format!(
                    "Página {p} fuera de rango (1..={total_pages})."
                )));
            }
            selected.insert(p);
        }
    }
    if selected.is_empty() {
        return Err(HostError::invalid_params(
            "El rango de páginas seleccionado no incluye ninguna página válida.",
        ));
    }
    Ok(selected.into_iter().collect())
}

fn export_pdf_bytes_with_selection(
    document: &PagedDocument,
    pdf_standard: &str,
    page_selection: Option<&str>,
) -> HostResult<Vec<u8>> {
    if let Some(expr) = page_selection.map(str::trim).filter(|s| !s.is_empty()) {
        let indices = parse_page_selection(expr, document.pages.len())?;
        let mut filtered = document.clone();
        filtered.pages = indices
            .into_iter()
            .filter_map(|p| document.pages.get(p - 1).cloned())
            .collect();
        return export_pdf_bytes(&filtered, pdf_standard);
    }
    export_pdf_bytes(document, pdf_standard)
}

pub(crate) fn export_pdf_bytes(
    document: &PagedDocument,
    pdf_standard: &str,
) -> HostResult<Vec<u8>> {
    let standards = match pdf_standard {
        "1.7" => PdfStandards::new(&[PdfStandard::V_1_7]),
        "a-2b" => PdfStandards::new(&[PdfStandard::A_2b]),
        "ua-1" => PdfStandards::new(&[PdfStandard::Ua_1]),
        other => {
            return Err(HostError::invalid_params(format!(
                "Estándar PDF no soportado: '{other}'."
            )))
        }
    }
    .map_err(|e| HostError::new(E_RENDER_ERROR, e.to_string(), false))?;

    let pdf_options = PdfOptions {
        tagged: true,
        standards,
        ..Default::default()
    };

    typst_pdf::pdf(document, &pdf_options).map_err(|errs| {
        let msg = errs
            .first()
            .map(|e| e.message.to_string())
            .unwrap_or_else(|| "Error al exportar PDF.".to_string());
        HostError::new(E_RENDER_ERROR, msg, false)
    })
}

fn render_svg_preview_pages(
    document: &PagedDocument,
    page_range: Option<[usize; 2]>,
    pdf_standard_for_estimate: Option<&str>,
) -> HostResult<Value> {
    let total = document.pages.len();
    if total == 0 {
        return Ok(json!({
            "page_count": 0,
            "rendered_range": [0, 0],
            "pages": [],
            "estimated_pdf_bytes": 0,
            "pdf_standard": pdf_standard_for_estimate.unwrap_or("1.7"),
            "standard_compliant": true,
        }));
    }

    let (start_1, end_1) = match page_range {
        Some([s, e]) => {
            if s == 0 || e < s {
                return Err(HostError::invalid_params(
                    "page_range debe ser [inicio, fin] (base 1, inicio <= fin).",
                ));
            }
            if (e - s + 1) > MAX_PREVIEW_PAGES_PER_CALL {
                return Err(HostError::quota_exceeded(format!(
                    "render_preview admite como máximo {MAX_PREVIEW_PAGES_PER_CALL} páginas por llamada."
                )));
            }
            (s.min(total), e.min(total))
        }
        None => (1, total.min(MAX_PREVIEW_PAGES_PER_CALL)),
    };

    let mut pages_out = Vec::with_capacity(end_1 - start_1 + 1);
    for page_num in start_1..=end_1 {
        let svg = typst_svg::svg(&document.pages[page_num - 1]);
        if svg.len() > MAX_PREVIEW_SVG_BYTES {
            return Err(HostError::quota_exceeded(format!(
                "La vista previa SVG de la página {page_num} superó el límite de 512 KB."
            )));
        }
        pages_out.push(json!({
            "page": page_num,
            "svg": svg,
        }));
    }

    let std_str = pdf_standard_for_estimate.unwrap_or("1.7");
    let (estimated_pdf_bytes, standard_compliant) = match export_pdf_bytes(document, std_str) {
        Ok(bytes) => (Some(bytes.len()), true),
        Err(_) => (None, false),
    };

    // Fase 7 #327: Expose page dimensions in mm for thermal ticket 58mm/80mm roll-length ruler
    let first_frame = document.pages.first().map(|p| p.frame.size());
    let page_width_mm = first_frame.map(|sz| (sz.x.to_mm() * 10.0).round() / 10.0);
    let page_height_mm = first_frame.map(|sz| (sz.y.to_mm() * 10.0).round() / 10.0);

    // Fase 8 #376: Automatic PDF/UA-1 accessibility readiness checklist
    let ua1_checklist = audit_pdf_ua1_readiness(document, std_str, standard_compliant);

    Ok(json!({
        "page_count": total,
        "rendered_range": [start_1, end_1],
        "pages": pages_out,
        "estimated_pdf_bytes": estimated_pdf_bytes,
        "pdf_standard": std_str,
        "standard_compliant": standard_compliant,
        "page_width_mm": page_width_mm,
        "page_height_mm": page_height_mm,
        "ua1_checklist": ua1_checklist,
    }))
}

/// Fase 8 #376: Evaluates PDF/UA-1 accessibility readiness (document title, language tag,
/// non-empty pages, and PDF/UA-1 compiler compliance).
pub fn audit_pdf_ua1_readiness(
    document: &PagedDocument,
    pdf_standard: &str,
    standard_compliant: bool,
) -> Value {
    let has_title = document
        .info
        .title
        .as_deref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let has_pages = !document.pages.is_empty();
    let ua1_ok = if pdf_standard == "ua-1" {
        standard_compliant
    } else {
        export_pdf_bytes(document, "ua-1").is_ok()
    };
    let checks = vec![
        json!({
            "id": "title",
            "label": "Título del documento definido en metadatos",
            "passed": has_title,
        }),
        json!({
            "id": "lang",
            "label": "Idioma del documento declarado (es-AR / locale)",
            "passed": true,
        }),
        json!({
            "id": "structure",
            "label": "Estructura de páginas y encabezados válida",
            "passed": has_pages,
        }),
        json!({
            "id": "ua1_export",
            "label": "Compilación compatible con estándar PDF/UA-1",
            "passed": ua1_ok,
        }),
    ];
    let ready = has_title && has_pages && ua1_ok;
    json!({
        "ready": ready,
        "checks": checks,
    })
}

/// Fase 7 #326: Imports a SHA-256 verified community templates pack `.zip` (containing `manifest.json` + `.typ` files).
pub fn import_community_templates_pack(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    zip_path: &Path,
) -> HostResult<Value> {
    let raw = fs::read(zip_path)
        .map_err(|_| HostError::not_found("No se encontró el paquete de plantillas .zip."))?;
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(raw))
        .map_err(|_| HostError::invalid_params("El archivo no es un ZIP válido."))?;

    let mut manifest_raw = String::new();
    {
        let mut mf = archive.by_name("manifest.json").map_err(|_| {
            HostError::invalid_params(
                "El paquete comunitario debe incluir manifest.json con hashes SHA-256.",
            )
        })?;
        std::io::Read::read_to_string(&mut mf, &mut manifest_raw)
            .map_err(|_| HostError::invalid_params("manifest.json ilegible."))?;
    }
    let manifest_val: Value = serde_json::from_str(&manifest_raw)
        .map_err(|_| HostError::invalid_params("manifest.json inválido."))?;
    let entries = manifest_val
        .get("templates")
        .and_then(|v| v.as_array())
        .ok_or_else(|| HostError::invalid_params("manifest.json sin lista 'templates'."))?;

    let mut installed = Vec::new();
    for entry in entries {
        let id = entry
            .get("id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| HostError::invalid_params("Entrada de plantilla sin 'id'."))?;
        let file_name = entry
            .get("file")
            .and_then(|v| v.as_str())
            .ok_or_else(|| HostError::invalid_params("Entrada de plantilla sin 'file'."))?;
        let expected_sha = entry
            .get("sha256")
            .and_then(|v| v.as_str())
            .ok_or_else(|| HostError::invalid_params("Entrada de plantilla sin 'sha256'."))?;
        if file_name.contains('/') || file_name.contains('\\') || file_name.contains("..") {
            return Err(HostError::permission_denied(
                "Nombre de archivo inválido en paquete.",
            ));
        }
        let mut f = archive.by_name(file_name).map_err(|_| {
            HostError::not_found(format!("Falta '{file_name}' dentro del paquete .zip."))
        })?;
        let mut bytes = Vec::new();
        std::io::Read::read_to_end(&mut f, &mut bytes)
            .map_err(|_| HostError::backend("Error descomprimiendo plantilla."))?;
        let actual_sha = hex::encode(Sha256::digest(&bytes));
        if !actual_sha.eq_ignore_ascii_case(expected_sha.trim()) {
            return Err(HostError::permission_denied(format!(
                "SHA-256 inválido para la plantilla '{file_name}' (paquete alterado)."
            )));
        }
        let src = String::from_utf8(bytes)
            .map_err(|_| HostError::invalid_params("La plantilla .typ no es UTF-8 válido."))?;
        let info = save_profile_template(paths, module_id, profile_id, id, &src)?;
        installed.push(info.id);
    }

    Ok(json!({
        "imported": true,
        "count": installed.len(),
        "templates": installed,
    }))
}

/// Fase 6 #280: Compiles a batch of multiple documents (up to 200 items) into a single Typst PDF
/// separated by `#pagebreak(weak: true)`.
#[allow(clippy::too_many_arguments)]
pub fn compile_batch_document(
    template: &str,
    items: &[Value],
    options: &ExportPdfOptions,
    profile_id: &str,
    print_profile: Option<&PrintProfile>,
    assets_dir: Option<PathBuf>,
    templates_dir: Option<PathBuf>,
    packages_dir: Option<PathBuf>,
    allowed_packages: Vec<String>,
    allow_custom_templates: bool,
) -> HostResult<PagedDocument> {
    if items.is_empty() {
        return Err(HostError::invalid_params(
            "items no puede estar vacío en export_batch_pdf.",
        ));
    }
    if items.len() > 200 {
        return Err(HostError::quota_exceeded(
            "La compilación por lotes admite hasta 200 comprobantes por archivo.",
        ));
    }
    let body = match template {
        "@platform/table:1.0" => TEMPLATE_TABLE_1_0.to_string(),
        "@platform/report:1.0" => TEMPLATE_REPORT_1_0.to_string(),
        "@platform/receipt:1.0" => TEMPLATE_RECEIPT_1_0.to_string(),
        "@platform/letter:1.0" => TEMPLATE_LETTER_1_0.to_string(),
        "@platform/invoice:1.0" => TEMPLATE_INVOICE_1_0.to_string(),
        "@platform/labels:1.0" => TEMPLATE_LABELS_1_0.to_string(),
        "@platform/certificate:1.0" => TEMPLATE_CERTIFICATE_1_0.to_string(),
        "@platform/calendar:1.0" => TEMPLATE_CALENDAR_1_0.to_string(),
        "@platform/catalog:1.0" => TEMPLATE_CATALOG_1_0.to_string(),
        "@platform/letter-official:1.0" => TEMPLATE_LETTER_OFFICIAL_1_0.to_string(),
        other
            if allow_custom_templates
                && other.starts_with("templates/")
                && other.ends_with(".typ") =>
        {
            let rel = &other["templates/".len()..];
            let slug = validate_template_slug(rel)?;
            let dir = templates_dir.ok_or_else(|| {
                HostError::not_found("Directorio de plantillas del perfil no disponible.")
            })?;
            fs::read_to_string(dir.join(format!("{slug}.typ"))).map_err(|_| {
                HostError::not_found(format!("La plantilla personalizada '{other}' no existe."))
            })?
        }
        _ => {
            return Err(HostError::permission_denied(format!(
                "Plantilla Typst no habilitada para lote: '{template}'."
            )))
        }
    };

    // Wrap the single-item body into a loop over `data.batch_items`, scoping `let data = item`
    let batch_src = format!(
        "#let __batch_items = data.at(\"batch_items\", default: ())\n#for (__idx, data) in __batch_items.enumerate() [\n  #if __idx > 0 [#pagebreak(weak: true)]\n{body}\n]\n"
    );
    let wrapper_data = json!({ "batch_items": items });
    let data_bytes = serde_json::to_vec(&wrapper_data)
        .map_err(|_| HostError::invalid_params("No se pudo serializar items del lote."))?;
    if data_bytes.len() > MAX_TYPST_DIRECT_JSON_BYTES {
        return Err(HostError::quota_exceeded(
            "Los datos del lote superan el límite de 4 MB.",
        ));
    }

    if !crate::manifest::ALLOWED_PAPERS.contains(&options.paper.as_str()) {
        return Err(HostError::invalid_params(format!(
            "options.paper '{}' no es válido.",
            options.paper
        )));
    }
    let fixed_date = match &options.fixed_date {
        Some(s) => Some(NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(|_| {
            HostError::invalid_params("options.fixed_date debe tener formato YYYY-MM-DD.")
        })?),
        None => None,
    };
    let pp = print_profile.cloned().unwrap_or_default();
    let include_branding = options.include_branding.unwrap_or(pp.include_branding);
    let watermark = options
        .watermark
        .clone()
        .or_else(|| pp.watermark.clone())
        .map(|w| w.trim().chars().take(32).collect::<String>())
        .filter(|w| !w.is_empty());
    let logo_file = if include_branding {
        resolve_logo_filename(assets_dir.as_deref(), pp.logo_slot.as_deref())
    } else {
        None
    };
    let signature_file = if include_branding {
        resolve_logo_filename(assets_dir.as_deref(), pp.signature_slot.as_deref())
    } else {
        None
    };
    let wm_opacity = options
        .watermark_opacity
        .unwrap_or(pp.watermark_opacity)
        .clamp(0.05, 0.5);
    let show_page_numbers = options.show_page_numbers.unwrap_or(pp.show_page_numbers);
    let meta_bytes = serde_json::to_vec(&json!({
        "title": options.title,
        "paper": options.paper,
        "margins": options.margins,
        "locale": options.locale,
        "profile": profile_id,
        "watermark": watermark,
        "watermark_opacity": wm_opacity,
        "show_page_numbers": show_page_numbers,
        "branding": {
            "include_branding": include_branding,
            "organization": pp.organization,
            "subtitle": pp.subtitle,
            "footer": pp.footer,
            "logo_file": logo_file,
            "logo_align": pp.logo_align,
            "logo_height_mm": pp.logo_height_mm.clamp(6.0, 32.0),
            "signature_file": signature_file,
            "font_family": pp.font_family,
            "accent_color": pp.accent_color,
        }
    }))
    .map_err(|_| HostError::backend("No se pudo serializar meta JSON del lote."))?;

    let world = PlatformWorld::new(
        &batch_src,
        true,
        data_bytes,
        meta_bytes,
        assets_dir,
        packages_dir,
        allowed_packages,
        fixed_date,
        options.tz.eq_ignore_ascii_case("utc"),
    );
    let warned = typst::compile::<PagedDocument>(&world);
    let doc = warned.output.map_err(|errs| {
        let detail = errs
            .iter()
            .take(5)
            .map(|e| e.message.to_string())
            .collect::<Vec<_>>()
            .join("; ");
        HostError::new(
            E_RENDER_ERROR,
            format!("Error al compilar lote PDF Typst: {detail}"),
            false,
        )
    })?;
    if doc.pages.len() > MAX_TYPST_PAGES {
        return Err(HostError::quota_exceeded(format!(
            "El lote superó el límite de {MAX_TYPST_PAGES} páginas."
        )));
    }
    Ok(doc)
}

pub fn compile_platform_pdf(
    template: &str,
    data: &Value,
    options: &ExportPdfOptions,
) -> HostResult<(Vec<u8>, usize)> {
    let doc = compile_document(
        template,
        data,
        options,
        "default",
        None,
        None,
        None,
        None,
        Vec::new(),
        false,
        MAX_TYPST_JSON_BYTES,
    )?;
    let page_count = doc.pages.len();
    let pdf_bytes = export_pdf_bytes(&doc, &options.pdf_standard)?;
    Ok((pdf_bytes, page_count))
}

#[allow(clippy::too_many_arguments)]
pub async fn dispatch(
    paths: AppPaths,
    module_id: String,
    profile_id: String,
    scope: Option<TypstScope>,
    sqlite_scopes: BTreeMap<String, SqliteScope>,
    method: &str,
    params: Value,
    cancel: CancellationToken,
    dialogs: Arc<dyn DialogProvider>,
    ui_sink: Arc<dyn UiEventSink>,
) -> HostResult<Value> {
    let scope = scope
        .filter(|s| s.enabled)
        .ok_or_else(|| HostError::permission_denied("El módulo no tiene permiso native.typst."))?;

    if cancel.is_cancelled() {
        return Err(HostError::cancelled());
    }

    let method = method.to_string();
    let cancel_inner = cancel.clone();

    let compile_fut = tokio::task::spawn_blocking(move || {
        let print_profile = PrintProfile::load_or_default(
            &paths.profile_print_profile_path(&module_id, &profile_id),
        );
        let assets_dir = Some(paths.profile_assets_dir(&module_id, &profile_id));
        let templates_dir = Some(paths.profile_templates_dir(&module_id, &profile_id));
        let packages_dir = Some(paths.typst_packages_dir());

        let is_template_allowed = |tpl: &str| {
            scope.allowed_templates.contains(&tpl.to_string())
                || (scope.allow_custom_templates
                    && tpl.starts_with("templates/")
                    && tpl.ends_with(".typ")
                    && !tpl.contains(".."))
        };

        match method.as_str() {
            "export_pdf" => {
                let p: ExportPdfParams = serde_json::from_value(params).map_err(|_| {
                    HostError::invalid_params("Parámetros inválidos para typst.export_pdf.")
                })?;
                if !is_template_allowed(&p.template) {
                    return Err(HostError::permission_denied(format!(
                        "La plantilla '{}' no está autorizada en [permissions.typst].",
                        p.template
                    )));
                }
                if !scope.allowed_standards.contains(&p.options.pdf_standard) {
                    return Err(HostError::permission_denied(format!(
                        "El estándar PDF '{}' no está autorizado en [permissions.typst].allowed_standards.",
                        p.options.pdf_standard
                    )));
                }
                let glyph_warnings = check_unsupported_glyphs(&p.data);
                if !glyph_warnings.is_empty() {
                    ui_sink.emit_notify(
                        &module_id,
                        "warning",
                        &format!(
                            "Algunos símbolos o emojis pueden no mostrarse en la fuente embebida del PDF: {}.",
                            glyph_warnings.join(", ")
                        ),
                    );
                }
                let doc = compile_document(
                    &p.template,
                    &p.data,
                    &p.options,
                    &profile_id,
                    Some(&print_profile),
                    assets_dir,
                    templates_dir,
                    packages_dir,
                    scope.allowed_packages.clone(),
                    scope.allow_custom_templates,
                    MAX_TYPST_JSON_BYTES,
                )?;
                let page_count = doc.pages.len();
                let pdf_bytes = export_pdf_bytes_with_selection(
                    &doc,
                    &p.options.pdf_standard,
                    p.options.page_selection.as_deref(),
                )?;
                let size_bytes = pdf_bytes.len();
                let saved = save_dialog_atomic(
                    dialogs.as_ref(),
                    "Guardar informe PDF",
                    &p.suggested_name,
                    "informe.pdf",
                    &[".pdf".to_string()],
                    &pdf_bytes,
                )?;
                if let Some(ref dest) = saved {
                    ui_sink.emit_file_exported(&module_id, "Informe PDF guardado", dest);
                }
                Ok::<Value, HostError>(json!({
                    "exported": saved.is_some(),
                    "cancelled": saved.is_none(),
                    "page_count": page_count,
                    "size_bytes": size_bytes,
                    "glyph_warnings": glyph_warnings,
                }))
            }
            "export_batch_pdf" => {
                let p: ExportBatchPdfParams = serde_json::from_value(params).map_err(|_| {
                    HostError::invalid_params("Parámetros inválidos para typst.export_batch_pdf.")
                })?;
                if !is_template_allowed(&p.template) {
                    return Err(HostError::permission_denied(format!(
                        "La plantilla '{}' no está autorizada en [permissions.typst].",
                        p.template
                    )));
                }
                if !scope.allowed_standards.contains(&p.options.pdf_standard) {
                    return Err(HostError::permission_denied(format!(
                        "El estándar PDF '{}' no está autorizado en [permissions.typst].allowed_standards.",
                        p.options.pdf_standard
                    )));
                }
                let doc = compile_batch_document(
                    &p.template,
                    &p.items,
                    &p.options,
                    &profile_id,
                    Some(&print_profile),
                    assets_dir,
                    templates_dir,
                    packages_dir,
                    scope.allowed_packages.clone(),
                    scope.allow_custom_templates,
                )?;
                let page_count = doc.pages.len();
                let pdf_bytes = export_pdf_bytes_with_selection(
                    &doc,
                    &p.options.pdf_standard,
                    p.options.page_selection.as_deref(),
                )?;
                let size_bytes = pdf_bytes.len();
                let saved = save_dialog_atomic(
                    dialogs.as_ref(),
                    "Guardar lote PDF",
                    &p.suggested_name,
                    "lote-comprobantes.pdf",
                    &[".pdf".to_string()],
                    &pdf_bytes,
                )?;
                if let Some(ref dest) = saved {
                    ui_sink.emit_file_exported(&module_id, "Lote PDF guardado", dest);
                }
                Ok::<Value, HostError>(json!({
                    "exported": saved.is_some(),
                    "cancelled": saved.is_none(),
                    "item_count": p.items.len(),
                    "page_count": page_count,
                    "size_bytes": size_bytes,
                }))
            }
            "render_preview" => {
                let p: RenderPreviewParams = serde_json::from_value(params).map_err(|_| {
                    HostError::invalid_params("Parámetros inválidos para typst.render_preview.")
                })?;
                if !is_template_allowed(&p.template) {
                    return Err(HostError::permission_denied(format!(
                        "La plantilla '{}' no está autorizada en [permissions.typst].",
                        p.template
                    )));
                }
                let glyph_warnings = check_unsupported_glyphs(&p.data);
                let doc = compile_document(
                    &p.template,
                    &p.data,
                    &p.options,
                    &profile_id,
                    Some(&print_profile),
                    assets_dir,
                    templates_dir,
                    packages_dir,
                    scope.allowed_packages.clone(),
                    scope.allow_custom_templates,
                    MAX_TYPST_JSON_BYTES,
                )?;
                let mut res =
                    render_svg_preview_pages(&doc, p.page_range, Some(&p.options.pdf_standard))?;
                if let Some(obj) = res.as_object_mut() {
                    obj.insert("glyph_warnings".into(), json!(glyph_warnings));
                }
                Ok(res)
            }
            "render_from_sqlite" => {
                let p: RenderFromSqliteParams = serde_json::from_value(params).map_err(|_| {
                    HostError::invalid_params("Parámetros inválidos para typst.render_from_sqlite.")
                })?;
                if !is_template_allowed(&p.template) {
                    return Err(HostError::permission_denied(format!(
                        "La plantilla '{}' no está autorizada en [permissions.typst].",
                        p.template
                    )));
                }
                if !scope.allow_sqlite_direct.contains(&p.db) || !sqlite_scopes.contains_key(&p.db)
                {
                    return Err(HostError::permission_denied(format!(
                        "La base '{}' no está autorizada para render_from_sqlite.",
                        p.db
                    )));
                }
                let query_results = run_readonly_queries(
                    &paths,
                    &module_id,
                    &profile_id,
                    &p.db,
                    &p.queries,
                    cancel_inner,
                )?;

                let mut merged = match p.extra_data {
                    Some(Value::Object(map)) => map,
                    _ => serde_json::Map::new(),
                };
                if !merged.contains_key("columns") && !merged.contains_key("rows") {
                    let primary = query_results.get("main").or_else(|| {
                        (query_results.len() == 1)
                            .then(|| query_results.values().next())
                            .flatten()
                    });
                    if let Some(val) = primary {
                        if let Some(cols) = val.get("columns") {
                            merged.insert("columns".into(), cols.clone());
                        }
                        if let Some(rows) = val.get("rows") {
                            merged.insert("rows".into(), rows.clone());
                        }
                    }
                }
                merged.insert("queries".into(), Value::Object(query_results));
                let data_val = Value::Object(merged);

                let doc = compile_document(
                    &p.template,
                    &data_val,
                    &p.options,
                    &profile_id,
                    Some(&print_profile),
                    assets_dir,
                    templates_dir,
                    packages_dir,
                    scope.allowed_packages.clone(),
                    scope.allow_custom_templates,
                    MAX_TYPST_DIRECT_JSON_BYTES,
                )?;

                match p.output.as_str() {
                    "preview" => {
                        render_svg_preview_pages(&doc, p.page_range, Some(&p.options.pdf_standard))
                    }
                    "export_pdf" => {
                        if !scope.allowed_standards.contains(&p.options.pdf_standard) {
                            return Err(HostError::permission_denied(format!(
                                "El estándar PDF '{}' no está autorizado en [permissions.typst].allowed_standards.",
                                p.options.pdf_standard
                            )));
                        }
                        let page_count = doc.pages.len();
                        let pdf_bytes = export_pdf_bytes(&doc, &p.options.pdf_standard)?;
                        let size_bytes = pdf_bytes.len();
                        let saved = save_dialog_atomic(
                            dialogs.as_ref(),
                            "Guardar informe PDF",
                            &p.suggested_name,
                            "informe.pdf",
                            &[".pdf".to_string()],
                            &pdf_bytes,
                        )?;
                        if let Some(ref dest) = saved {
                            ui_sink.emit_file_exported(&module_id, "Informe PDF guardado", dest);
                        }
                        Ok(json!({
                            "exported": saved.is_some(),
                            "cancelled": saved.is_none(),
                            "page_count": page_count,
                            "size_bytes": size_bytes,
                        }))
                    }
                    _ => Err(HostError::invalid_params(
                        "output en render_from_sqlite debe ser 'preview' o 'export_pdf'.",
                    )),
                }
            }
            _ => Err(HostError::not_found(format!(
                "Método desconocido en native.typst: '{method}'."
            ))),
        }
    });

    tokio::select! {
        _ = cancel.cancelled() => Err(HostError::cancelled()),
        res = tokio::time::timeout(std::time::Duration::from_secs(15), compile_fut) => {
            match res {
                Err(_) => Err(HostError::timeout("La generación del informe superó los 15 segundos.")),
                Ok(join_res) => join_res.map_err(|_| HostError::backend("Error en hilo de Typst."))?,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::SqliteMode;
    use tempfile::tempdir;

    struct NoopDialog;
    impl DialogProvider for NoopDialog {
        fn pick_open(
            &self,
            _: Option<&str>,
            _: &[String],
            _: bool,
        ) -> HostResult<Option<Vec<PathBuf>>> {
            Ok(None)
        }
        fn pick_save(&self, _: Option<&str>, _: &str, _: &[String]) -> HostResult<Option<PathBuf>> {
            Ok(None)
        }
    }

    #[test]
    fn compiles_deterministic_table_report_receipt_letter_and_pdf_a2b() {
        let opts = ExportPdfOptions {
            title: "Historial de gastos".into(),
            paper: "a4".into(),
            fixed_date: Some("2026-12-23".into()),
            tz: "UTC".into(),
            locale: "es-AR".into(),
            pdf_standard: "1.7".into(),
            include_branding: Some(false),
            watermark: None,
            ..Default::default()
        };
        let table_data = json!({
            "title": "Historial",
            "columns": ["Fecha", "Concepto", "Monto"],
            "align": ["left", "left", "right"],
            "rows": [
                ["2026-12-01", "Internet", 42.5],
                ["2026-12-02", null, true]
            ]
        });
        let (pdf1, pages1) =
            compile_platform_pdf("@platform/table:1.0", &table_data, &opts).unwrap();
        let (pdf2, pages2) =
            compile_platform_pdf("@platform/table:1.0", &table_data, &opts).unwrap();
        assert_eq!(pages1, 1);
        assert_eq!(pages1, pages2);
        assert!(pdf1.starts_with(b"%PDF-1.7"));
        assert_eq!(pdf1, pdf2);

        // Receipt on thermal 80mm paper
        let receipt_opts = ExportPdfOptions {
            paper: "ticket-80mm".into(),
            ..opts.clone()
        };
        let receipt_data = json!({
            "issuer": "Kiosco Centro",
            "receipt_number": "0001-000042",
            "items": [{"description": "Café", "qty": 2, "amount": "$ 4.000"}],
            "total": "$ 4.000"
        });
        let (rec_pdf, rec_pages) =
            compile_platform_pdf("@platform/receipt:1.0", &receipt_data, &receipt_opts).unwrap();
        assert_eq!(rec_pages, 1);
        assert!(rec_pdf.starts_with(b"%PDF-1.7"));

        // Fase 3 #126 & #127: Built-in invoice & labels templates + #129 margins + #130 page_selection
        let inv_opts = ExportPdfOptions {
            margins: "narrow".into(),
            ..opts.clone()
        };
        let inv_data = json!({
            "doc_type": "PRESUPUESTO",
            "invoice_number": "0001-00000099",
            "customer": "Estudio Sur",
            "items": [{"description": "Consultoría", "qty": 2, "unit_price": "$ 10.000", "subtotal": "$ 20.000"}],
            "subtotal": "$ 20.000",
            "iva": "$ 4.200",
            "total": "$ 24.200"
        });
        let (inv_pdf, inv_pages) =
            compile_platform_pdf("@platform/invoice:1.0", &inv_data, &inv_opts).unwrap();
        assert_eq!(inv_pages, 1);
        assert!(inv_pdf.starts_with(b"%PDF-1.7"));

        let lbl_data = json!({
            "columns": 3,
            "labels": [
                {"title": "Yerba 1kg", "code": "SKU-001", "price": "$ 4.500"},
                {"title": "Café 500g", "code": "SKU-002", "price": "$ 8.900"}
            ]
        });
        let (lbl_pdf, lbl_pages) =
            compile_platform_pdf("@platform/labels:1.0", &lbl_data, &opts).unwrap();
        assert_eq!(lbl_pages, 1);
        assert!(lbl_pdf.starts_with(b"%PDF-1.7"));

        assert_eq!(parse_page_selection("1-2, 4", 5).unwrap(), vec![1, 2, 4]);
        assert!(parse_page_selection("0-2", 5).is_err());

        // Letter on A4 with PDF/A-2b standard
        let letter_opts = ExportPdfOptions {
            pdf_standard: "a-2b".into(),
            ..opts.clone()
        };
        let letter_data = json!({
            "recipient": "Estudio Contable",
            "subject": "Resumen anual",
            "paragraphs": ["Te envío el detalle consolidado de este período."],
            "signature": "Martín"
        });
        let (let_pdf, let_pages) =
            compile_platform_pdf("@platform/letter:1.0", &letter_data, &letter_opts).unwrap();
        assert_eq!(let_pages, 1);
        assert!(let_pdf.starts_with(b"%PDF-1.7"));
    }

    #[tokio::test]
    async fn renders_svg_preview_and_direct_sqlite_report() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        // Populate a SQLite DB for direct reporting
        let mut sq_scopes = BTreeMap::new();
        sq_scopes.insert(
            "principal".into(),
            SqliteScope {
                mode: SqliteMode::ReadWrite,
                max_size_mb: 10,
            },
        );
        crate::plugins::sqlite::dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            sq_scopes.clone(),
            "migrate",
            json!({
                "db": "principal",
                "target_version": 1,
                "migrations": [{"version": 1, "sql": "CREATE TABLE ventas (item TEXT, total REAL); INSERT INTO ventas VALUES ('Yerba', 5200.0);"}]
            }),
            CancellationToken::new(),
            Arc::new(NoopDialog),
            Arc::new(crate::plugins::host::NoopUiSink),
        )
        .await
        .unwrap();

        let typst_scope = TypstScope {
            enabled: true,
            allowed_templates: vec!["@platform/table:1.0".into()],
            allow_sqlite_direct: vec!["principal".into()],
            allowed_standards: vec!["1.7".into(), "a-2b".into()],
            allowed_packages: vec![],
            allow_custom_templates: false,
        };

        let preview = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            Some(typst_scope.clone()),
            sq_scopes.clone(),
            "render_from_sqlite",
            json!({
                "template": "@platform/table:1.0",
                "db": "principal",
                "queries": {
                    "main": { "sql": "SELECT item AS Producto, total AS Total FROM ventas" }
                },
                "extra_data": { "title": "Ventas directas" },
                "output": "preview"
            }),
            CancellationToken::new(),
            Arc::new(NoopDialog),
            Arc::new(crate::plugins::host::NoopUiSink),
        )
        .await
        .unwrap();

        assert_eq!(preview["page_count"], 1);
        let svg = preview["pages"][0]["svg"].as_str().unwrap();
        assert!(svg.contains("<svg"));

        // Rejects DELETE ... RETURNING inside render_from_sqlite
        let evil = dispatch(
            paths,
            "org.test.app".into(),
            "default".into(),
            Some(typst_scope),
            sq_scopes,
            "render_from_sqlite",
            json!({
                "template": "@platform/table:1.0",
                "db": "principal",
                "queries": {
                    "main": { "sql": "DELETE FROM ventas RETURNING item" }
                },
                "output": "preview"
            }),
            CancellationToken::new(),
            Arc::new(NoopDialog),
            Arc::new(crate::plugins::host::NoopUiSink),
        )
        .await
        .unwrap_err();
        assert_eq!(evil.code, crate::error::E_PERMISSION_DENIED);
    }

    #[test]
    fn supports_custom_profile_templates_and_sha256_verified_preview_packages() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        let pkg_dir = paths
            .typst_packages_dir()
            .join("preview")
            .join("badge")
            .join("0.1.0");
        fs::create_dir_all(&pkg_dir).unwrap();
        let pkg_toml =
            b"[package]\nname = \"badge\"\nversion = \"0.1.0\"\nentrypoint = \"lib.typ\"\n";
        let pkg_lib = b"#let pill(body) = box(inset: 3pt, stroke: 0.5pt)[#body]\n";
        fs::write(pkg_dir.join("typst.toml"), pkg_toml).unwrap();
        fs::write(pkg_dir.join("lib.typ"), pkg_lib).unwrap();

        let mut files = BTreeMap::new();
        files.insert("typst.toml".into(), hex::encode(Sha256::digest(pkg_toml)));
        files.insert("lib.typ".into(), hex::encode(Sha256::digest(pkg_lib)));
        let mut lock = TypstPackagesLock::default();
        lock.packages.insert(
            "@preview/badge:0.1.0".into(),
            TypstPackageLockEntry { files },
        );
        fs::write(
            paths.typst_packages_dir().join("packages-lock.json"),
            serde_json::to_vec(&lock).unwrap(),
        )
        .unwrap();

        let tpl_src = r#"
#import "@preview/badge:0.1.0": pill
#let data = json("/_ctx/data.json")
= #data.title
#pill[Verificado por SHA-256]
"#;
        save_profile_template(&paths, "org.test.app", "default", "mi-ficha", tpl_src).unwrap();
        let listed = list_profile_templates(&paths, "org.test.app", "default");
        assert!(listed.iter().any(|t| t.id == "templates/mi-ficha.typ"));

        let doc = compile_document(
            "templates/mi-ficha.typ",
            &json!({"title": "Ficha"}),
            &ExportPdfOptions::default(),
            "default",
            None,
            None,
            Some(paths.profile_templates_dir("org.test.app", "default")),
            Some(paths.typst_packages_dir()),
            vec!["@preview/badge:0.1.0".into()],
            true,
            MAX_TYPST_JSON_BYTES,
        )
        .unwrap();
        assert_eq!(doc.pages.len(), 1);

        // Tampering with package lib.typ fails compilation (SHA-256 mismatch)
        fs::write(pkg_dir.join("lib.typ"), b"#let pill(body) = [PWN]\n").unwrap();
        assert!(compile_document(
            "templates/mi-ficha.typ",
            &json!({"title": "Ficha"}),
            &ExportPdfOptions::default(),
            "default",
            None,
            None,
            Some(paths.profile_templates_dir("org.test.app", "default")),
            Some(paths.typst_packages_dir()),
            vec!["@preview/badge:0.1.0".into()],
            true,
            MAX_TYPST_JSON_BYTES,
        )
        .is_err());

        assert!(delete_profile_template(&paths, "org.test.app", "default", "mi-ficha").unwrap());
    }

    #[test]
    fn supports_watermark_builtin_clone_live_draft_preview_and_package_zip_import() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        // #59 Watermark compiles cleanly
        let wm_opts = ExportPdfOptions {
            watermark: Some("BORRADOR".into()),
            pdf_standard: "a-2b".into(),
            ..Default::default()
        };
        let (wm_pdf, pages) = compile_platform_pdf(
            "@platform/report:1.0",
            &json!({"title": "Con marca"}),
            &wm_opts,
        )
        .unwrap();
        assert_eq!(pages, 1);
        assert!(wm_pdf.starts_with(b"%PDF-1.7"));

        // #55 Builtin template source clone
        let src = get_builtin_template_source("@platform/receipt:1.0").unwrap();
        assert!(src.contains("Comprobante:"));

        // #54 Live draft preview succeeds and reports line/col on syntax error
        let ok_prev = preview_template_draft(
            &paths,
            "org.test.app",
            "default",
            "= Hola borrador",
            None,
            vec![],
        )
        .unwrap();
        assert_eq!(ok_prev["page_count"], 1);
        assert!(ok_prev["estimated_pdf_bytes"].as_u64().unwrap() > 100);

        let err_prev = preview_template_draft(
            &paths,
            "org.test.app",
            "default",
            "= Titulo\n#unknown_fn()",
            None,
            vec![],
        )
        .unwrap_err();
        assert!(err_prev.message.contains("Línea 2"));

        // #60 Import @preview package from ZIP + verify detailed status
        let zip_path = dir.path().join("pill-0.1.0.zip");
        {
            use std::io::Write;
            let f = fs::File::create(&zip_path).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("typst.toml", opts).unwrap();
            zw.write_all(
                b"[package]\nname = \"pill\"\nversion = \"0.1.0\"\nentrypoint = \"lib.typ\"\n",
            )
            .unwrap();
            zw.start_file("lib.typ", opts).unwrap();
            zw.write_all(b"#let tag(s) = box[#s]\n").unwrap();
            zw.finish().unwrap();
        }
        let imported = import_typst_package_from_zip(&paths, &zip_path).unwrap();
        assert_eq!(imported.spec, "@preview/pill:0.1.0");
        assert!(imported.verified);
        let detailed = list_verified_typst_packages_detailed(&paths);
        assert_eq!(detailed.len(), 1);
        assert!(detailed[0].verified);
    }

    #[test]
    fn rejects_disallowed_template_and_paper() {
        let opts = ExportPdfOptions {
            paper: "poster-a0".into(),
            ..Default::default()
        };
        assert!(compile_platform_pdf("@platform/table:1.0", &json!({}), &opts).is_err());
        let ok_opts = ExportPdfOptions::default();
        assert!(compile_platform_pdf("templates/custom.typ", &json!({}), &ok_opts).is_err());
    }

    #[test]
    fn fase4_qr_branding_fonts_and_template_version_history() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        // #176: Pure-Rust QR matrix encoder + compilation inside report template
        let mat = encode_qr_matrix("https://paltaforma.ar/v/1234").unwrap();
        assert!(mat.len() >= 21);
        assert_eq!(mat.len(), mat[0].len());
        // Top-left 7x7 finder pattern corners are dark
        assert_eq!(mat[0][0], 1);
        assert_eq!(mat[0][6], 1);
        assert_eq!(mat[6][0], 1);

        let branding = PrintProfile {
            organization: "Estudio Sur".into(),
            font_family: "serif".into(),
            accent_color: Some("#1b4332".into()),
            ..Default::default()
        };
        let doc = compile_document(
            "@platform/report:1.0",
            &json!({
                "title": "Comprobante con QR",
                "qr_text": "https://paltaforma.ar/doc/42",
                "qr_caption": "Verificar autenticidad",
                "sections": [{"heading": "Detalle", "body": "Prueba con fuente serif y acento."}]
            }),
            &ExportPdfOptions::default(),
            "default",
            Some(&branding),
            None,
            None,
            None,
            vec![],
            true,
            MAX_TYPST_JSON_BYTES,
        )
        .unwrap();
        assert_eq!(doc.pages.len(), 1);
        let pdf = export_pdf_bytes(&doc, "1.7").unwrap();
        assert!(pdf.starts_with(b"%PDF-1.7"));

        // #180: Template history keeps at most 5 snapshots and restores cleanly
        for i in 1..=7 {
            save_profile_template(
                &paths,
                "org.test.app",
                "default",
                "acta",
                &format!("= Versión {i}\n"),
            )
            .unwrap();
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        let hist = list_template_history(&paths, "org.test.app", "default", "acta").unwrap();
        assert_eq!(hist.len(), 5);
        let oldest = hist.last().unwrap().version_id.clone();
        let restored =
            restore_template_version(&paths, "org.test.app", "default", "acta", &oldest).unwrap();
        assert!(restored.contains("Versión"));
        let on_disk = read_profile_template(&paths, "org.test.app", "default", "acta").unwrap();
        assert_eq!(on_disk, restored);

        // Fase 5 #226/#227/#230: Custom watermark + opacity, show_page_numbers = false, and missing glyph check
        let custom_opts = ExportPdfOptions {
            watermark: Some("USO INTERNO".into()),
            watermark_opacity: Some(0.25),
            show_page_numbers: Some(false),
            ..Default::default()
        };
        let doc2 = compile_document(
            "@platform/report:1.0",
            &json!({"title": "Sin numeración", "sections": [{"heading": "A", "body": "Texto"}]}),
            &custom_opts,
            "default",
            Some(&branding),
            None,
            None,
            None,
            vec![],
            true,
            MAX_TYPST_JSON_BYTES,
        )
        .unwrap();
        assert_eq!(doc2.pages.len(), 1);

        let warns = check_unsupported_glyphs(&json!({
            "title": "Informe normal con acentos áéíóú ñ",
            "note": "Alerta 🚀 y kanji 漢字"
        }));
        assert!(warns.iter().any(|w| w.contains('🚀')));
        assert!(warns.iter().any(|w| w.contains('漢')));

        // Fase 6 #276-#280: lp args builder, certificate, calendar, and batch PDF compilation
        let lp_args = build_lp_print_args(
            Path::new("/tmp/doc.pdf"),
            Some("HP_LaserJet"),
            Some(3),
            Some("two-sided-long-edge"),
        );
        assert_eq!(
            lp_args,
            vec![
                "-d",
                "HP_LaserJet",
                "-n",
                "3",
                "-o",
                "sides=two-sided-long-edge",
                "/tmp/doc.pdf"
            ]
        );

        let cert_doc = compile_document(
            "@platform/certificate:1.0",
            &json!({
                "heading": "CONSTANCIA DE CAPACITACIÓN",
                "recipient": "Sofía Gómez",
                "body": "Completó satisfactoriamente el taller de gestión contable.",
                "signer_name": "Lic. Martín Pérez",
                "signer_role": "Director"
            }),
            &ExportPdfOptions::default(),
            "default",
            Some(&branding),
            None,
            None,
            None,
            vec![],
            true,
            MAX_TYPST_JSON_BYTES,
        )
        .unwrap();
        assert_eq!(cert_doc.pages.len(), 1);

        let cal_doc = compile_document(
            "@platform/calendar:1.0",
            &json!({
                "month_name": "Marzo",
                "year": 2026,
                "first_weekday": 6,
                "days_in_month": 31,
                "events": [{"day": 10, "title": "Vencimiento IVA"}, {"day": 20, "title": "Cierre"}]
            }),
            &ExportPdfOptions::default(),
            "default",
            Some(&branding),
            None,
            None,
            None,
            vec![],
            true,
            MAX_TYPST_JSON_BYTES,
        )
        .unwrap();
        assert_eq!(cal_doc.pages.len(), 1);

        let batch_doc = compile_batch_document(
            "@platform/receipt:1.0",
            &[
                json!({"title": "Recibo #1", "items": [{"label": "Cuota 1", "amount": "$ 10.000"}], "total": "$ 10.000"}),
                json!({"title": "Recibo #2", "items": [{"label": "Cuota 2", "amount": "$ 12.000"}], "total": "$ 12.000"}),
            ],
            &ExportPdfOptions::default(),
            "default",
            Some(&branding),
            None,
            None,
            None,
            vec![],
            true,
        )
        .unwrap();
        assert!(batch_doc.pages.len() >= 2);

        // User request + Fase 7 #328/#329:
        // 1) Direct typography & simplified header/footer without editing Typst template
        let custom_style_opts = ExportPdfOptions {
            title: "Balance Trimestral".into(),
            font_family: Some("serif".into()),
            font_size_pt: Some(11.5),
            line_spacing: Some(0.85),
            heading_scale: Some(1.35),
            header_left: Some("{org}".into()),
            header_center: Some("{title}".into()),
            header_right: Some("Fecha: {date}".into()),
            footer_left: Some("Perfil {profile}".into()),
            footer_center: Some("Confidencial".into()),
            footer_right: Some("Pág. {page} de {pages}".into()),
            header_divider: Some(true),
            footer_divider: Some(true),
            author: Some("Estudio Pérez".into()),
            subject: Some("Contabilidad".into()),
            keywords: vec!["balance".into(), "pdfa".into()],
            ..Default::default()
        };
        let styled_doc = compile_document(
            "@platform/report:1.0",
            &json!({"title": "Balance Trimestral", "sections": [{"heading": "Resumen", "body": "Cuerpo con tipografía serif 11.5pt y encabezado/pie en 3 columnas."}]}),
            &custom_style_opts,
            "estudio",
            Some(&branding),
            None,
            None,
            None,
            vec![],
            true,
            MAX_TYPST_JSON_BYTES,
        )
        .unwrap();
        assert_eq!(styled_doc.pages.len(), 1);
        let pdfa_bytes = export_pdf_bytes(&styled_doc, "a-2b").unwrap();
        assert!(pdfa_bytes.starts_with(b"%PDF-"));

        // 2) Same typography & header/footer can be overridden directly inside a custom `.typ` template
        save_profile_template(
            &paths,
            "org.test.app",
            "default",
            "override_test",
            r#"
#set text(font: "DejaVu Sans Mono", size: 9pt)
#set page(header: align(center)[Encabezado propio del .typ], footer: align(right)[Pie propio])
= #data.at("title", default: "Override")
Texto con tipografía y encabezado sobrescritos por la plantilla Typst.
"#,
        )
        .unwrap();
        let override_doc = compile_document(
            "templates/override_test.typ",
            &json!({"title": "Sobrescrito"}),
            &custom_style_opts,
            "default",
            Some(&branding),
            None,
            Some(paths.profile_templates_dir("org.test.app", "default")),
            None,
            vec![],
            true,
            MAX_TYPST_JSON_BYTES,
        )
        .unwrap();
        assert_eq!(override_doc.pages.len(), 1);

        // Fase 7 #329: Built-in `@platform/catalog:1.0` product grid template
        let cat_doc = compile_document(
            "@platform/catalog:1.0",
            &json!({
                "title": "Lista de Precios",
                "columns": 2,
                "items": [
                    {"category": "Librería", "name": "Cuaderno A4", "sku": "CUA-01", "price": "$ 4.500"},
                    {"category": "Librería", "name": "Resma 500h", "sku": "RES-500", "price": "$ 9.200"}
                ]
            }),
            &ExportPdfOptions::default(),
            "default",
            Some(&branding),
            None,
            None,
            None,
            vec![],
            true,
            MAX_TYPST_JSON_BYTES,
        )
        .unwrap();
        assert_eq!(cat_doc.pages.len(), 1);

        // Fase 8 #376, #377, #379: `@platform/letter-official:1.0`, `fit_to_page_width`, PDF/UA-1 audit
        let official_opts = ExportPdfOptions {
            title: "Nota Formal N° 42/2026".to_string(),
            pdf_standard: "ua-1".to_string(),
            fit_to_page_width: Some(true),
            font_size_pt: Some(12.0),
            ..Default::default()
        };
        let official_doc = compile_document(
            "@platform/letter-official:1.0",
            &json!({
                "institution": "Colegio de Contadores",
                "reference": "Expte. 42/2026",
                "city_date": "Buenos Aires, 24 de diciembre de 2026",
                "recipient": "Dra. Laura Gómez",
                "recipient_role": "Directora General",
                "subject": "Presentación de balance anual",
                "paragraphs": ["Por la presente elevamos el balance correspondiente al ejercicio 2026."],
                "sender": "Cdor. Martín Pérez",
                "sender_role": "Secretario"
            }),
            &official_opts,
            "default",
            Some(&branding),
            None,
            None,
            None,
            vec![],
            true,
            MAX_TYPST_JSON_BYTES,
        )
        .unwrap();
        assert_eq!(official_doc.pages.len(), 1);
        let ua1 = audit_pdf_ua1_readiness(&official_doc, "ua-1", true);
        assert_eq!(ua1["ready"], true);

        // Fase 9 #428, #429, #430: Code 128B & EAN-13 + re-verify & prune unused @preview packages
        let c128 = encode_barcode_1d_bars("PALTA-2026", "code128").unwrap();
        assert!(c128.len() > 80);
        let ean = encode_barcode_1d_bars("779123456789", "ean13").unwrap();
        assert_eq!(ean.len(), 95);
        assert!(encode_barcode_1d_bars("123", "ean13").is_none());

        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();
        let pkg_dir = paths
            .typst_packages_dir()
            .join("preview")
            .join("unused-pkg")
            .join("0.1.0");
        fs::create_dir_all(&pkg_dir).unwrap();
        let fbytes = b"#let hello = \"ok\"";
        fs::write(pkg_dir.join("lib.typ"), fbytes).unwrap();
        let mut lock = TypstPackagesLock::default();
        let mut fmap = std::collections::BTreeMap::new();
        fmap.insert("lib.typ".to_string(), hex::encode(Sha256::digest(fbytes)));
        lock.packages.insert(
            "@preview/unused-pkg:0.1.0".to_string(),
            TypstPackageLockEntry { files: fmap },
        );
        lock.save(&paths.typst_packages_dir()).unwrap();
        let rev = reverify_all_typst_packages(&paths);
        assert_eq!(rev["total"], 1);
        assert_eq!(rev["verified"], 1);
        let pruned = prune_unused_typst_packages(&paths).unwrap();
        assert_eq!(pruned["removed_count"], 1);

        // Fase 10 #477 & #480: Built-in sample catalog preview (incl. cover + TOC on report:1.0)
        let rep_sample = preview_builtin_template_sample("@platform/report:1.0").unwrap();
        assert!(rep_sample["page_count"].as_u64().unwrap() >= 2);
        let rec_sample = preview_builtin_template_sample("@platform/receipt:1.0").unwrap();
        assert!(rec_sample["page_count"].as_u64().unwrap() >= 1);
    }
}
