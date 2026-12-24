pub mod exchange;
pub mod files;
pub mod host;
pub mod net;
pub mod sidecar;
pub mod sqlite;
pub mod typst_pdf;

use crate::error::{HostError, HostResult};
use rand::RngCore;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

/// Sanitizes a Python-supplied suggested filename (SPEC.md §6.2).
/// Strips path separators, `..`, control chars, and Windows reserved chars (`<>:"|?*`).
pub fn sanitize_suggested_name(raw: &str, fallback: &str) -> String {
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .replace("..", "");

    let cleaned: String = base
        .chars()
        .filter(|c| {
            !c.is_control() && !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
        })
        .collect();

    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() || trimmed.len() > 128 {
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
    }
}
