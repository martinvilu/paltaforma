use crate::config::TypstScope;
use crate::error::{HostError, HostResult, E_RENDER_ERROR};
use crate::plugins::{save_dialog_atomic, DialogProvider};
use chrono::{Datelike, NaiveDate, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{Arc, OnceLock};
use tokio_util::sync::CancellationToken;
use typst::diag::{FileError, FileResult};
use typst::foundations::{Bytes, Datetime};
use typst::layout::PagedDocument;
use typst::syntax::{FileId, Source, VirtualPath};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World};
use typst_pdf::PdfOptions;

pub const MAX_TYPST_JSON_BYTES: usize = 2 * 1024 * 1024; // 2 MB aligned with native.sqlite
pub const MAX_TYPST_PAGES: usize = 250;

const TEMPLATE_TABLE_1_0: &str = r#"
#let data = json("/_ctx/data.json")
#let meta = json("/_ctx/meta.json")

#set page(
  paper: meta.paper,
  margin: (x: 18mm, y: 20mm),
  footer: context [
    #set text(size: 8pt, fill: luma(110))
    #meta.title #h(1fr) Página #counter(page).display("1 de 1", both: true)
  ],
)
#set text(size: 9.5pt)

#let fmt_cell(val) = {
  if val == none { "-" }
  else if type(val) == bool { if val { "Sí" } else { "No" } }
  else { str(val) }
}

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
#let data = json("/_ctx/data.json")
#let meta = json("/_ctx/meta.json")

#set page(
  paper: meta.paper,
  margin: (x: 18mm, y: 20mm),
  footer: context [
    #set text(size: 8pt, fill: luma(110))
    #meta.title #h(1fr) Página #counter(page).display("1 de 1", both: true)
  ],
)
#set text(size: 10pt)

#let fmt_cell(val) = {
  if val == none { "-" }
  else if type(val) == bool { if val { "Sí" } else { "No" } }
  else { str(val) }
}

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

struct PlatformWorld {
    main_source: Source,
    data_bytes: Bytes,
    meta_bytes: Bytes,
    fixed_date: Option<NaiveDate>,
    use_utc: bool,
}

impl PlatformWorld {
    fn new(
        template_src: &str,
        data_bytes: Vec<u8>,
        meta_bytes: Vec<u8>,
        fixed_date: Option<NaiveDate>,
        use_utc: bool,
    ) -> Self {
        let main_id = FileId::new(None, VirtualPath::new("main.typ"));
        Self {
            main_source: Source::new(main_id, template_src.to_string()),
            data_bytes: Bytes::new(data_bytes),
            meta_bytes: Bytes::new(meta_bytes),
            fixed_date,
            use_utc,
        }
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
        } else {
            Err(FileError::NotFound(id.vpath().as_rootless_path().into()))
        }
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        let path = id.vpath().as_rooted_path().to_string_lossy();
        match path.as_ref() {
            "/_ctx/data.json" => Ok(self.data_bytes.clone()),
            "/_ctx/meta.json" => Ok(self.meta_bytes.clone()),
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

#[derive(Debug, Deserialize)]
pub struct ExportPdfOptions {
    #[serde(default = "default_title")]
    title: String,
    #[serde(default = "default_paper")]
    paper: String,
    #[serde(default)]
    fixed_date: Option<String>,
    #[serde(default = "default_tz")]
    tz: String,
    #[serde(default = "default_locale")]
    locale: String,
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

impl Default for ExportPdfOptions {
    fn default() -> Self {
        Self {
            title: default_title(),
            paper: default_paper(),
            fixed_date: None,
            tz: default_tz(),
            locale: default_locale(),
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

pub fn compile_platform_pdf(
    template: &str,
    data: &Value,
    options: &ExportPdfOptions,
) -> HostResult<(Vec<u8>, usize)> {
    let tpl_src = match template {
        "@platform/table:1.0" => TEMPLATE_TABLE_1_0,
        "@platform/report:1.0" => TEMPLATE_REPORT_1_0,
        _ => {
            return Err(HostError::permission_denied(format!(
                "Plantilla Typst no habilitada en Fase 1: '{template}'."
            )))
        }
    };

    if !matches!(options.paper.as_str(), "a4" | "us-letter") {
        return Err(HostError::invalid_params(
            "options.paper en Fase 1 solo admite 'a4' o 'us-letter'.",
        ));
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
    if data_bytes.len() > MAX_TYPST_JSON_BYTES {
        return Err(HostError::quota_exceeded(
            "Los datos JSON para Typst superan el límite de 2 MB.",
        ));
    }

    let meta_bytes = serde_json::to_vec(&json!({
        "title": options.title,
        "paper": options.paper,
        "locale": options.locale,
        "profile": "default"
    }))
    .map_err(|_| HostError::backend("No se pudo serializar meta JSON."))?;

    let use_utc = options.tz.eq_ignore_ascii_case("UTC");
    let world = PlatformWorld::new(tpl_src, data_bytes, meta_bytes, fixed_date, use_utc);

    let warned = typst::compile::<PagedDocument>(&world);
    let document = warned.output.map_err(|errs| {
        let msg = errs
            .first()
            .map(|e| e.message.to_string())
            .unwrap_or_else(|| "Error de compilación Typst.".to_string());
        HostError::new(E_RENDER_ERROR, msg, false)
    })?;

    let page_count = document.pages.len();
    if page_count > MAX_TYPST_PAGES {
        return Err(HostError::quota_exceeded(format!(
            "El informe supera el máximo de {MAX_TYPST_PAGES} páginas."
        )));
    }

    let pdf_options = PdfOptions {
        tagged: true,
        ..Default::default()
    };
    let pdf_bytes = typst_pdf::pdf(&document, &pdf_options).map_err(|errs| {
        let msg = errs
            .first()
            .map(|e| e.message.to_string())
            .unwrap_or_else(|| "Error al exportar PDF.".to_string());
        HostError::new(E_RENDER_ERROR, msg, false)
    })?;

    Ok((pdf_bytes, page_count))
}

pub async fn dispatch(
    scope: Option<TypstScope>,
    method: &str,
    params: Value,
    cancel: CancellationToken,
    dialogs: Arc<dyn DialogProvider>,
) -> HostResult<Value> {
    let scope = scope
        .filter(|s| s.enabled)
        .ok_or_else(|| HostError::permission_denied("El módulo no tiene permiso native.typst."))?;

    if method != "export_pdf" {
        return Err(HostError::not_found(format!(
            "Método desconocido en native.typst: '{method}'."
        )));
    }

    let p: ExportPdfParams = serde_json::from_value(params)
        .map_err(|_| HostError::invalid_params("Parámetros inválidos para typst.export_pdf."))?;

    if !scope.allowed_templates.contains(&p.template) {
        return Err(HostError::permission_denied(format!(
            "La plantilla '{}' no está autorizada en [permissions.typst].",
            p.template
        )));
    }

    if cancel.is_cancelled() {
        return Err(HostError::cancelled());
    }

    let compile_fut = tokio::task::spawn_blocking(move || {
        let (pdf_bytes, page_count) = compile_platform_pdf(&p.template, &p.data, &p.options)?;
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
    });

    tokio::select! {
        _ = cancel.cancelled() => Err(HostError::cancelled()),
        res = tokio::time::timeout(std::time::Duration::from_secs(10), compile_fut) => {
            match res {
                Err(_) => Err(HostError::timeout("La generación del PDF superó los 10 segundos.")),
                Ok(join_res) => join_res.map_err(|_| HostError::backend("Error en hilo de Typst."))?,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compiles_deterministic_table_and_report_pdfs() {
        let opts = ExportPdfOptions {
            title: "Historial de gastos".into(),
            paper: "a4".into(),
            fixed_date: Some("2026-12-23".into()),
            tz: "UTC".into(),
            locale: "es-AR".into(),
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

        let report_data = json!({
            "title": "Resumen Mensual",
            "subtitle": "Diciembre 2026",
            "kpis": [{"label": "Total", "value": "$ 42.50"}],
            "sections": [{"heading": "Detalle", "body": "Sin novedades."}]
        });
        let (rpdf, rpages) =
            compile_platform_pdf("@platform/report:1.0", &report_data, &opts).unwrap();
        assert_eq!(rpages, 1);
        assert!(rpdf.starts_with(b"%PDF-1.7"));
    }

    #[test]
    fn rejects_disallowed_template_and_paper() {
        let opts = ExportPdfOptions {
            paper: "ticket-80mm".into(),
            ..Default::default()
        };
        assert!(compile_platform_pdf("@platform/table:1.0", &json!({}), &opts).is_err());
        let ok_opts = ExportPdfOptions::default();
        assert!(compile_platform_pdf("templates/custom.typ", &json!({}), &ok_opts).is_err());
    }
}
