use crate::config::{AppPaths, PrintProfile, SqliteScope, TypstScope};
use crate::error::{HostError, HostResult, E_RENDER_ERROR};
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
    write_file_atomic(&dir.join(&fname), source.as_bytes())?;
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

const PAGE_PREAMBLE: &str = r#"
#let data = json("/_ctx/data.json")
#let meta = json("/_ctx/meta.json")
#set document(title: meta.title, date: datetime.today())
#let branding = meta.at("branding", default: (:))
#let show_brand = branding.at("include_branding", default: false)
#let brand_org = branding.at("organization", default: "")
#let brand_sub = branding.at("subtitle", default: "")
#let brand_footer = branding.at("footer", default: "")
#let brand_logo = branding.at("logo_file", default: none)

#let paper_cfg = meta.at("paper", default: "a4")
#let is_ticket_80 = paper_cfg == "ticket-80mm"
#let is_ticket_58 = paper_cfg == "ticket-58mm"
#let is_landscape = paper_cfg == "a4-landscape" or paper_cfg == "us-letter-landscape"
#let base_paper = if paper_cfg == "a4-landscape" { "a4" } else if paper_cfg == "us-letter-landscape" { "us-letter" } else if paper_cfg == "legal" { "us-legal" } else { paper_cfg }

#let fmt_cell(val) = {
  if val == none { "-" }
  else if type(val) == bool { if val { "Sí" } else { "No" } }
  else { str(val) }
}
"#;

const TEMPLATE_TABLE_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  width: if is_ticket_80 { 80mm } else if is_ticket_58 { 58mm } else { auto },
  height: if is_ticket_80 or is_ticket_58 { auto } else { auto },
  flipped: is_landscape,
  margin: if is_ticket_80 { (x: 4mm, y: 6mm) } else if is_ticket_58 { (x: 3mm, y: 5mm) } else { (x: 18mm, y: 20mm) },
  footer: context [
    #set text(size: 8pt, fill: luma(110))
    #if show_brand and brand_footer != "" [#brand_footer] else [#meta.title]
    #h(1fr) Página #counter(page).display("1 de 1", both: true)
  ],
)
#set text(size: 9.5pt)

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
  #line(length: 100%, stroke: 0.4pt + luma(200))
  #v(3mm)
]

#let title_str = data.at("title", default: meta.title)
#text(size: 16pt, weight: "bold")[#title_str]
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
      ..cols.map(c => text(weight: "bold")[#fmt_cell(c)])
    ),
    ..rows.flatten().map(c => fmt_cell(c))
  )
} else {
  [Sin datos para mostrar.]
}
"#;

const TEMPLATE_REPORT_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  flipped: is_landscape,
  margin: (x: 18mm, y: 20mm),
  footer: context [
    #set text(size: 8pt, fill: luma(110))
    #if show_brand and brand_footer != "" [#brand_footer] else [#meta.title]
    #h(1fr) Página #counter(page).display("1 de 1", both: true)
  ],
)
#set text(size: 10pt)

#if show_brand and (brand_org != "" or brand_logo != none) [
  #grid(
    columns: if brand_logo != none { (auto, 1fr) } else { (1fr,) },
    gutter: 8pt,
    align: horizon,
    ..if brand_logo != none { (image("/_assets/" + brand_logo, height: 12mm),) } else { () },
    [
      #if brand_org != "" [#text(size: 11.5pt, weight: "bold")[#brand_org]]
      #if brand_sub != "" [\ #text(size: 8.5pt, fill: luma(100))[#brand_sub]]
    ]
  )
  #line(length: 100%, stroke: 0.4pt + luma(200))
  #v(3mm)
]

#let title_str = data.at("title", default: meta.title)
#text(size: 18pt, weight: "bold")[#title_str]
#if data.at("subtitle", default: none) != none [
  \ #text(size: 11pt, fill: luma(90))[#data.subtitle]
]
#v(2mm)
#text(size: 8.5pt, fill: luma(100))[Fecha: #datetime.today().display("[year]-[month]-[day]")]
#v(5mm)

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
"#;

const TEMPLATE_LETTER_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  flipped: is_landscape,
  margin: (x: 24mm, y: 24mm),
  footer: context [
    #set text(size: 8pt, fill: luma(110))
    #if show_brand and brand_footer != "" [#brand_footer] else [#meta.title]
    #h(1fr) Página #counter(page).display("1 de 1", both: true)
  ],
)
#set text(size: 10.5pt)
#set par(leading: 0.7em, justify: true)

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
        let path = id.vpath().as_rooted_path().to_string_lossy();
        match path.as_ref() {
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
fn compile_document(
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
            (src, false)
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
    let logo_file = if include_branding {
        resolve_logo_filename(assets_dir.as_deref(), pp.logo_slot.as_deref())
    } else {
        None
    };

    let meta_bytes = serde_json::to_vec(&json!({
        "title": options.title,
        "paper": options.paper,
        "locale": options.locale,
        "profile": profile_id,
        "branding": {
            "include_branding": include_branding,
            "organization": pp.organization,
            "subtitle": pp.subtitle,
            "footer": pp.footer,
            "logo_file": logo_file,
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

fn export_pdf_bytes(document: &PagedDocument, pdf_standard: &str) -> HostResult<Vec<u8>> {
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
) -> HostResult<Value> {
    let total = document.pages.len();
    if total == 0 {
        return Ok(json!({
            "page_count": 0,
            "rendered_range": [0, 0],
            "pages": [],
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

    Ok(json!({
        "page_count": total,
        "rendered_range": [start_1, end_1],
        "pages": pages_out,
    }))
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
                Ok::<Value, HostError>(json!({
                    "exported": saved.is_some(),
                    "cancelled": saved.is_none(),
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
                render_svg_preview_pages(&doc, p.page_range)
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
                    "preview" => render_svg_preview_pages(&doc, p.page_range),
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
    fn rejects_disallowed_template_and_paper() {
        let opts = ExportPdfOptions {
            paper: "poster-a0".into(),
            ..Default::default()
        };
        assert!(compile_platform_pdf("@platform/table:1.0", &json!({}), &opts).is_err());
        let ok_opts = ExportPdfOptions::default();
        assert!(compile_platform_pdf("templates/custom.typ", &json!({}), &ok_opts).is_err());
    }
}
