use crate::config::FilesScope;
use crate::error::{HostError, HostResult, E_FILE_HANDLE_EXPIRED, E_FILE_TYPE_NOT_ALLOWED};
use crate::plugins::DialogProvider;
use rand::RngCore;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const HANDLE_TTL: Duration = Duration::from_secs(30 * 60);
pub const MAX_READ_TEXT_BYTES: usize = 1_500_000; // 1.5 MB per call

#[derive(Debug, Clone)]
struct FileHandleEntry {
    module_id: String,
    profile_id: String,
    path: PathBuf,
    display_name: String,
    extension: String,
    size_bytes: u64,
    mime_guess: String,
    expires_at: Instant,
}

#[derive(Default)]
pub struct FileHandleStore {
    entries: Mutex<HashMap<String, FileHandleEntry>>,
}

impl FileHandleStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn revoke_instance(&self, module_id: &str, profile_id: &str) {
        let mut map = self.entries.lock().unwrap();
        map.retain(|_, v| !(v.module_id == module_id && v.profile_id == profile_id));
    }

    pub fn register_verified(
        &self,
        module_id: &str,
        profile_id: &str,
        path: PathBuf,
        scope: &FilesScope,
        allowed_exts: &[String],
        max_bytes: u64,
    ) -> HostResult<Value> {
        let meta = fs::symlink_metadata(&path)
            .map_err(|_| HostError::not_found("El archivo seleccionado ya no existe."))?;
        if meta.file_type().is_symlink() || !meta.file_type().is_file() {
            return Err(HostError::new(
                E_FILE_TYPE_NOT_ALLOWED,
                "Se rechazan enlaces simbólicos y archivos especiales.",
                false,
            ));
        }

        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| format!(".{}", e.to_ascii_lowercase()))
            .unwrap_or_default();

        if ext.is_empty() || !allowed_exts.contains(&ext) || !scope.read_extensions.contains(&ext) {
            return Err(HostError::new(
                E_FILE_TYPE_NOT_ALLOWED,
                format!("La extensión '{ext}' no está permitida por el manifiesto."),
                false,
            ));
        }

        let size_bytes = meta.len();
        if size_bytes > max_bytes {
            return Err(HostError::quota_exceeded(format!(
                "El archivo supera el tamaño máximo permitido ({} MB).",
                max_bytes / (1024 * 1024)
            )));
        }

        validate_file_signature(&path, &ext)?;

        let display_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("archivo")
            .to_string();
        let mime_guess = guess_mime(&ext).to_string();

        let mut rand_bytes = [0u8; 16];
        rand::thread_rng().fill_bytes(&mut rand_bytes);
        let handle = format!("fh_{}", hex::encode(rand_bytes));

        let entry = FileHandleEntry {
            module_id: module_id.to_string(),
            profile_id: profile_id.to_string(),
            path,
            display_name: display_name.clone(),
            extension: ext.clone(),
            size_bytes,
            mime_guess: mime_guess.clone(),
            expires_at: Instant::now() + HANDLE_TTL,
        };

        self.entries.lock().unwrap().insert(handle.clone(), entry);

        Ok(json!({
            "file_handle": handle,
            "display_name": display_name,
            "extension": ext,
            "size_bytes": size_bytes,
            "mime_guess": mime_guess,
        }))
    }

    fn get_and_renew(
        &self,
        module_id: &str,
        profile_id: &str,
        handle: &str,
    ) -> HostResult<FileHandleEntry> {
        let mut map = self.entries.lock().unwrap();
        let entry = map.get_mut(handle).ok_or_else(|| {
            HostError::new(
                E_FILE_HANDLE_EXPIRED,
                "El file_handle no existe o fue liberado.",
                false,
            )
        })?;
        if entry.module_id != module_id || entry.profile_id != profile_id {
            return Err(HostError::permission_denied(
                "El file_handle no pertenece a esta instancia.",
            ));
        }
        if Instant::now() > entry.expires_at {
            map.remove(handle);
            return Err(HostError::new(
                E_FILE_HANDLE_EXPIRED,
                "El file_handle venció por inactividad (TTL 30 min).",
                true,
            ));
        }
        entry.expires_at = Instant::now() + HANDLE_TTL;
        Ok(entry.clone())
    }

    fn release(&self, module_id: &str, profile_id: &str, handle: &str) -> HostResult<()> {
        let mut map = self.entries.lock().unwrap();
        if let Some(e) = map.get(handle) {
            if e.module_id != module_id || e.profile_id != profile_id {
                return Err(HostError::permission_denied(
                    "El file_handle no pertenece a esta instancia.",
                ));
            }
            map.remove(handle);
        }
        Ok(())
    }
}

fn open_nofollow(path: &Path) -> std::io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(0x20000); // O_NOFOLLOW on Linux; verified below via symlink_metadata
    }
    // Note: portable symlink_metadata check runs before opening
    if fs::symlink_metadata(path)?.file_type().is_symlink() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "symlink rejected",
        ));
    }
    opts.open(path)
}

pub fn validate_file_signature(path: &Path, ext: &str) -> HostResult<()> {
    let mut f = open_nofollow(path).map_err(|_| {
        HostError::new(
            E_FILE_TYPE_NOT_ALLOWED,
            "No se pudo abrir el archivo de forma segura.",
            false,
        )
    })?;
    let mut head = [0u8; 4096];
    let n = f
        .read(&mut head)
        .map_err(|_| HostError::backend("No se pudo leer la cabecera del archivo."))?;
    let slice = &head[..n];

    match ext {
        ".pdf" => {
            if !slice.starts_with(b"%PDF-") {
                return Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    "El archivo no tiene firma PDF válida (%PDF-).",
                    false,
                ));
            }
        }
        ".png" => {
            if !slice.starts_with(b"\x89PNG\r\n\x1a\n") {
                return Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    "El archivo no tiene firma PNG válida.",
                    false,
                ));
            }
        }
        ".jpg" | ".jpeg" => {
            if !slice.starts_with(&[0xFF, 0xD8, 0xFF]) {
                return Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    "El archivo no tiene firma JPEG válida.",
                    false,
                ));
            }
        }
        ".zip" | ".xlsx" => {
            if !slice.starts_with(b"PK\x03\x04") && !slice.starts_with(b"PK\x05\x06") {
                return Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    "El archivo no tiene firma ZIP válida.",
                    false,
                ));
            }
        }
        ".csv" | ".txt" | ".md" | ".json" => {
            // Reject binary NUL bytes in text formats (SPEC.md §6.2)
            if slice.contains(&0) {
                return Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    "El archivo de texto contiene bytes binarios (NUL).",
                    false,
                ));
            }
            // Validate UTF-8 up to last codepoint boundary in the sampled prefix
            let valid_len = utf8_valid_prefix_len(slice)?;
            if n > 0 && valid_len == 0 {
                return Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    "El archivo de texto no está codificado en UTF-8 válido.",
                    false,
                ));
            }
        }
        _ => {}
    }
    Ok(())
}

/// Returns the largest prefix length <= `bytes.len()` that ends on a valid UTF-8 codepoint boundary.
/// Errors if invalid UTF-8 bytes appear before the trailing incomplete sequence.
pub fn utf8_valid_prefix_len(bytes: &[u8]) -> HostResult<usize> {
    match std::str::from_utf8(bytes) {
        Ok(_) => Ok(bytes.len()),
        Err(e) => {
            let valid = e.valid_up_to();
            // If error_len() is None, the remaining 1..3 bytes are simply an incomplete UTF-8 char at the cut boundary
            if e.error_len().is_none() {
                Ok(valid)
            } else {
                Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    "El contenido del archivo no es UTF-8 válido.",
                    false,
                ))
            }
        }
    }
}

fn guess_mime(ext: &str) -> &'static str {
    match ext {
        ".csv" => "text/csv",
        ".txt" => "text/plain",
        ".md" => "text/markdown",
        ".json" => "application/json",
        ".pdf" => "application/pdf",
        ".png" => "image/png",
        ".jpg" | ".jpeg" => "image/jpeg",
        _ => "application/octet-stream",
    }
}

#[derive(Debug, Deserialize)]
struct PickOpenParams {
    #[serde(default)]
    multiple: bool,
    #[serde(default)]
    extensions: Option<Vec<String>>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    max_bytes: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct HandleOnlyParams {
    file_handle: String,
}

#[derive(Debug, Deserialize)]
struct ReadTextParams {
    file_handle: String,
    #[serde(default)]
    offset: u64,
    #[serde(default)]
    max_bytes: Option<usize>,
    #[serde(default)]
    encoding: Option<String>,
}

pub async fn dispatch(
    module_id: String,
    profile_id: String,
    scope: Option<FilesScope>,
    store: Arc<FileHandleStore>,
    dialogs: Arc<dyn DialogProvider>,
    method: &str,
    params: Value,
) -> HostResult<Value> {
    let scope = scope.ok_or_else(|| {
        HostError::permission_denied("El módulo no tiene permisos [permissions.files].")
    })?;
    let method = method.to_string();

    tokio::task::spawn_blocking(move || match method.as_str() {
        "pick_open" => {
            let p: PickOpenParams = serde_json::from_value(params)
                .map_err(|_| HostError::invalid_params("Parámetros inválidos para files.pick_open."))?;

            // Per-call extensions and max_bytes can ONLY narrow [permissions.files] (SPEC.md §6.2)
            let allowed_exts: Vec<String> = match p.extensions {
                Some(req) => {
                    let mut filtered = Vec::new();
                    for e in req {
                        let norm = e.to_ascii_lowercase();
                        if !scope.read_extensions.contains(&norm) {
                            return Err(HostError::permission_denied(format!(
                                "La extensión '{norm}' no está autorizada en [permissions.files].read_extensions."
                            )));
                        }
                        filtered.push(norm);
                    }
                    if filtered.is_empty() {
                        scope.read_extensions.clone()
                    } else {
                        filtered
                    }
                }
                None => scope.read_extensions.clone(),
            };

            let scope_max = (scope.max_file_size_mb as u64) * 1024 * 1024;
            let effective_max = p.max_bytes.map(|b| b.min(scope_max)).unwrap_or(scope_max);

            let picked = dialogs.pick_open(p.title.as_deref(), &allowed_exts, p.multiple)?;
            let Some(paths) = picked else {
                return Ok(json!({ "cancelled": true, "files": [] }));
            };

            let mut files = Vec::with_capacity(paths.len());
            for path in paths {
                let item = store.register_verified(
                    &module_id,
                    &profile_id,
                    path,
                    &scope,
                    &allowed_exts,
                    effective_max,
                )?;
                files.push(item);
            }
            Ok(json!({ "cancelled": false, "files": files }))
        }
        "stat" => {
            let p: HandleOnlyParams = serde_json::from_value(params)
                .map_err(|_| HostError::invalid_params("Parámetros inválidos para files.stat."))?;
            let entry = store.get_and_renew(&module_id, &profile_id, &p.file_handle)?;
            let remaining = entry
                .expires_at
                .saturating_duration_since(Instant::now())
                .as_secs();
            Ok(json!({
                "display_name": entry.display_name,
                "extension": entry.extension,
                "size_bytes": entry.size_bytes,
                "mime_guess": entry.mime_guess,
                "expires_in_secs": remaining,
            }))
        }
        "read_text" => {
            let p: ReadTextParams = serde_json::from_value(params)
                .map_err(|_| HostError::invalid_params("Parámetros inválidos para files.read_text."))?;
            if let Some(enc) = &p.encoding {
                if !enc.eq_ignore_ascii_case("utf-8") && !enc.eq_ignore_ascii_case("utf8") {
                    return Err(HostError::invalid_params(
                        "Fase 1 solo admite encoding = 'utf-8' en read_text.",
                    ));
                }
            }

            let entry = store.get_and_renew(&module_id, &profile_id, &p.file_handle)?;
            let max_bytes = p
                .max_bytes
                .unwrap_or(MAX_READ_TEXT_BYTES)
                .clamp(4, MAX_READ_TEXT_BYTES);

            let mut f = open_nofollow(&entry.path)
                .map_err(|_| HostError::backend("No se pudo abrir el archivo del handle."))?;
            if p.offset > entry.size_bytes {
                return Ok(json!({
                    "text": "",
                    "truncated": false,
                    "next_offset": entry.size_bytes,
                }));
            }
            f.seek(SeekFrom::Start(p.offset))
                .map_err(|_| HostError::backend("Error al posicionar offset en el archivo."))?;

            let mut buf = vec![0u8; max_bytes];
            let mut read_total = 0usize;
            while read_total < max_bytes {
                let n = f
                    .read(&mut buf[read_total..])
                    .map_err(|_| HostError::backend("Error al leer el archivo."))?;
                if n == 0 {
                    break;
                }
                read_total += n;
            }
            buf.truncate(read_total);

            let valid_len = utf8_valid_prefix_len(&buf)?;
            let next_offset = p.offset + (valid_len as u64);
            let truncated = next_offset < entry.size_bytes;
            let text = String::from_utf8(buf[..valid_len].to_vec())
                .map_err(|_| HostError::backend("Error interno UTF-8."))?;

            Ok(json!({
                "text": text,
                "truncated": truncated,
                "next_offset": next_offset,
            }))
        }
        "release" => {
            let p: HandleOnlyParams = serde_json::from_value(params)
                .map_err(|_| HostError::invalid_params("Parámetros inválidos para files.release."))?;
            store.release(&module_id, &profile_id, &p.file_handle)?;
            Ok(json!({ "released": true }))
        }
        _ => Err(HostError::not_found(format!(
            "Método desconocido en native.files: '{method}'."
        ))),
    })
    .await
    .map_err(|_| HostError::backend("Error en hilo de native.files."))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    struct PickOnce(PathBuf);
    impl DialogProvider for PickOnce {
        fn pick_open(
            &self,
            _: Option<&str>,
            _: &[String],
            _: bool,
        ) -> HostResult<Option<Vec<PathBuf>>> {
            Ok(Some(vec![self.0.clone()]))
        }
        fn pick_save(&self, _: Option<&str>, _: &str, _: &[String]) -> HostResult<Option<PathBuf>> {
            Ok(None)
        }
    }

    #[tokio::test]
    async fn reads_multibyte_utf8_across_offset_boundaries() {
        let dir = tempdir().unwrap();
        let csv_path = dir.path().join("gastos.csv");
        // "café,ñandú\n" contains multi-byte UTF-8 chars (é = 2 bytes, ñ = 2 bytes, ú = 2 bytes)
        fs::write(&csv_path, "café,ñandú\n").unwrap();

        let scope = FilesScope {
            read_extensions: vec![".csv".into(), ".txt".into()],
            write_extensions: vec![".csv".into()],
            max_file_size_mb: 25,
        };
        let store = Arc::new(FileHandleStore::new());
        let dialogs = Arc::new(PickOnce(csv_path));

        let picked = dispatch(
            "org.test.app".into(),
            "default".into(),
            Some(scope.clone()),
            store.clone(),
            dialogs.clone(),
            "pick_open",
            json!({}),
        )
        .await
        .unwrap();
        let fh = picked["files"][0]["file_handle"]
            .as_str()
            .unwrap()
            .to_string();

        // Read in 4-byte chunks; "café" is 5 bytes so chunk 1 cuts cleanly at "caf" (3 bytes)
        let mut offset = 0u64;
        let mut reconstructed = String::new();
        loop {
            let chunk = dispatch(
                "org.test.app".into(),
                "default".into(),
                Some(scope.clone()),
                store.clone(),
                dialogs.clone(),
                "read_text",
                json!({"file_handle": fh, "offset": offset, "max_bytes": 4}),
            )
            .await
            .unwrap();
            reconstructed.push_str(chunk["text"].as_str().unwrap());
            offset = chunk["next_offset"].as_u64().unwrap();
            if !chunk["truncated"].as_bool().unwrap() {
                break;
            }
        }
        assert_eq!(reconstructed, "café,ñandú\n");

        // Release and verify handle expires
        dispatch(
            "org.test.app".into(),
            "default".into(),
            Some(scope.clone()),
            store.clone(),
            dialogs.clone(),
            "release",
            json!({"file_handle": fh}),
        )
        .await
        .unwrap();

        let err = dispatch(
            "org.test.app".into(),
            "default".into(),
            Some(scope),
            store,
            dialogs,
            "stat",
            json!({"file_handle": fh}),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, E_FILE_HANDLE_EXPIRED);
    }

    #[test]
    fn rejects_binary_nul_in_csv_and_bad_png_magic() {
        let dir = tempdir().unwrap();
        let fake_csv = dir.path().join("bad.csv");
        fs::write(&fake_csv, b"a,b\x00c").unwrap();
        assert_eq!(
            validate_file_signature(&fake_csv, ".csv").unwrap_err().code,
            E_FILE_TYPE_NOT_ALLOWED
        );

        let fake_png = dir.path().join("bad.png");
        fs::write(&fake_png, b"<svg></svg>").unwrap();
        assert_eq!(
            validate_file_signature(&fake_png, ".png").unwrap_err().code,
            E_FILE_TYPE_NOT_ALLOWED
        );
    }
}
