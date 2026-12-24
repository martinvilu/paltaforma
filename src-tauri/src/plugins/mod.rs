pub mod exchange;
pub mod files;
pub mod host;
pub mod net;
pub mod sidecar;
pub mod sqlite;
pub mod typst_barcodes;
pub mod typst_pdf;
pub(crate) mod typst_templates;

use crate::error::{HostError, HostResult};
use rand::RngCore;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

/// Fase 8 #383: Composes common NFD Latin combining marks (accents, ñ, ü) into NFC so
/// exported filenames keep readable Spanish/Portuguese Unicode across macOS/Linux/Windows.
fn normalize_latin_nfc(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if let Some(&comb) = chars.peek() {
            let composed = match (c, comb) {
                ('a', '\u{0301}') => Some('á'),
                ('e', '\u{0301}') => Some('é'),
                ('i', '\u{0301}') => Some('í'),
                ('o', '\u{0301}') => Some('ó'),
                ('u', '\u{0301}') => Some('ú'),
                ('A', '\u{0301}') => Some('Á'),
                ('E', '\u{0301}') => Some('É'),
                ('I', '\u{0301}') => Some('Í'),
                ('O', '\u{0301}') => Some('Ó'),
                ('U', '\u{0301}') => Some('Ú'),
                ('n', '\u{0303}') => Some('ñ'),
                ('N', '\u{0303}') => Some('Ñ'),
                ('a', '\u{0303}') => Some('ã'),
                ('o', '\u{0303}') => Some('õ'),
                ('A', '\u{0303}') => Some('Ã'),
                ('O', '\u{0303}') => Some('Õ'),
                ('u', '\u{0308}') => Some('ü'),
                ('U', '\u{0308}') => Some('Ü'),
                ('c', '\u{0327}') => Some('ç'),
                ('C', '\u{0327}') => Some('Ç'),
                _ => None,
            };
            if let Some(ch) = composed {
                chars.next();
                out.push(ch);
                continue;
            }
        }
        out.push(c);
    }
    out
}

/// Sanitizes a Python-supplied suggested filename (SPEC.md §6.2 + Fase 8 #383 Unicode NFC).
/// Strips path separators, `..`, control chars, Windows reserved chars (`<>:"|?*`),
/// and preserves readable accented Unicode characters & spaces cleanly across OSes.
pub fn sanitize_suggested_name(raw: &str, fallback: &str) -> String {
    let normalized = normalize_latin_nfc(raw);
    let base = normalized
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .replace("..", "");

    let cleaned: String = base
        .chars()
        .filter(|c| {
            !c.is_control()
                && !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
                && !matches!(
                    *c,
                    '\u{202E}' | '\u{202D}' | '\u{202A}' | '\u{202B}' | '\u{202C}'
                )
        })
        .collect();

    // Collapse repeated whitespace while preserving single spaces
    let mut collapsed = String::with_capacity(cleaned.len());
    let mut prev_space = false;
    for ch in cleaned.trim().trim_matches('.').chars() {
        if ch.is_whitespace() {
            if !prev_space {
                collapsed.push(' ');
                prev_space = true;
            }
        } else {
            collapsed.push(ch);
            prev_space = false;
        }
    }

    let trimmed = collapsed.trim().trim_matches('.');
    // Guard against Windows reserved device filenames (CON, PRN, AUX, NUL, COM1..9, LPT1..9)
    let stem_upper = trimmed.split('.').next().unwrap_or("").to_ascii_uppercase();
    let is_win_reserved = matches!(
        stem_upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    );

    if trimmed.is_empty() || trimmed.chars().count() > 128 || is_win_reserved {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Atomic file write in the same destination directory (`temp` + `sync_all` + `rename`).
/// Cleans up the temporary file if any step fails (SPEC.md §6.2).
pub fn write_file_atomic(dest: &Path, bytes: &[u8]) -> HostResult<()> {
    let parent = dest
        .parent()
        .ok_or_else(|| HostError::backend("Ruta destino sin directorio padre."))?;
    fs::create_dir_all(parent)
        .map_err(|_| HostError::backend("No se pudo crear el directorio destino."))?;

    let mut suffix = [0u8; 8];
    rand::thread_rng().fill_bytes(&mut suffix);
    let tmp_name = format!(".paltaforma_tmp_{}.tmp", hex::encode(suffix));
    let tmp_path = parent.join(tmp_name);

    let write_result = (|| -> std::io::Result<()> {
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        Ok(())
    })();

    if write_result.is_err() {
        let _ = fs::remove_file(&tmp_path);
        return Err(HostError::backend(
            "No se pudo escribir el archivo temporal.",
        ));
    }

    if fs::rename(&tmp_path, dest).is_err() {
        let _ = fs::remove_file(&tmp_path);
        return Err(HostError::backend(
            "No se pudo guardar el archivo destino de forma atómica.",
        ));
    }

    Ok(())
}

/// Dialog provider abstraction so `native.sqlite::export_file`, `native.typst::export_pdf`,
/// and `native.files::pick_open` can be unit-tested without an OS GUI window.
pub trait DialogProvider: Send + Sync {
    fn pick_open(
        &self,
        title: Option<&str>,
        extensions: &[String],
        multiple: bool,
    ) -> HostResult<Option<Vec<PathBuf>>>;

    fn pick_save(
        &self,
        title: Option<&str>,
        suggested_name: &str,
        extensions: &[String],
    ) -> HostResult<Option<PathBuf>>;

    fn pick_folder(&self, _title: Option<&str>) -> HostResult<Option<PathBuf>> {
        Ok(None)
    }
}

/// Shared internal helper `save_dialog_atomic` (SPEC.md §6.2).
pub fn save_dialog_atomic(
    dialogs: &dyn DialogProvider,
    title: &str,
    suggested_name: &str,
    fallback_name: &str,
    extensions: &[String],
    bytes: &[u8],
) -> HostResult<Option<PathBuf>> {
    let clean_name = sanitize_suggested_name(suggested_name, fallback_name);
    let Some(dest) = dialogs.pick_save(Some(title), &clean_name, extensions)? else {
        return Ok(None);
    };
    write_file_atomic(&dest, bytes)?;
    Ok(Some(dest))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_suggested_names() {
        assert_eq!(
            sanitize_suggested_name("gastos-2026.pdf", "informe.pdf"),
            "gastos-2026.pdf"
        );
        assert_eq!(
            sanitize_suggested_name("../../etc/passwd", "informe.pdf"),
            "passwd"
        );
        assert_eq!(
            sanitize_suggested_name("a<b>c:d|e?f*.pdf", "informe.pdf"),
            "abcdef.pdf"
        );
        assert_eq!(sanitize_suggested_name("...", "informe.pdf"), "informe.pdf");
        assert_eq!(sanitize_suggested_name("", "informe.pdf"), "informe.pdf");
        // Fase 8 #383: Preserve Spanish/Unicode NFC names & spaces while blocking Windows reserved names
        assert_eq!(
            sanitize_suggested_name("Facturacio\u{0301}n An\u{0303}o 2026.pdf", "informe.pdf"),
            "Facturación Año 2026.pdf"
        );
        assert_eq!(
            sanitize_suggested_name("CON.pdf", "informe.pdf"),
            "informe.pdf"
        );
    }
}
