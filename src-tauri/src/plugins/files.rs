use crate::config::{AppPaths, FilesScope, FoldersScope};
use crate::error::{HostError, HostResult, E_FILE_HANDLE_EXPIRED, E_FILE_TYPE_NOT_ALLOWED};
use crate::plugins::host::UiEventSink;
use crate::plugins::{sanitize_suggested_name, write_file_atomic, DialogProvider};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const HANDLE_TTL: Duration = Duration::from_secs(30 * 60);
pub const MAX_READ_TEXT_BYTES: usize = 1_500_000; // 1.5 MB per call
pub const MAX_READ_BYTES_CHUNK: usize = 2 * 1024 * 1024; // 2 MB per call
pub const MAX_ASSET_BYTES: u64 = 2 * 1024 * 1024; // 2 MB per profile asset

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

#[derive(Debug, Clone)]
struct WriteHandleEntry {
    module_id: String,
    profile_id: String,
    dest_path: PathBuf,
    temp_path: PathBuf,
    max_bytes: u64,
    current_len: u64,
    expires_at: Instant,
}

#[derive(Default)]
pub struct FileHandleStore {
    entries: Mutex<HashMap<String, FileHandleEntry>>,
    write_entries: Mutex<HashMap<String, WriteHandleEntry>>,
}

impl FileHandleStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn revoke_instance(&self, module_id: &str, profile_id: &str) {
        self.entries
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|_, v| !(v.module_id == module_id && v.profile_id == profile_id));
        let mut wmap = self.write_entries.lock().unwrap_or_else(|e| e.into_inner());
        let to_remove: Vec<String> = wmap
            .iter()
            .filter(|(_, v)| v.module_id == module_id && v.profile_id == profile_id)
            .map(|(k, _)| k.clone())
            .collect();
        for k in to_remove {
            if let Some(entry) = wmap.remove(&k) {
                let _ = fs::remove_file(&entry.temp_path);
            }
        }
    }

    /// Cleans up expired orphan `write_handle` staging files and notifies the user (QoL #68).
    pub fn sweep_expired_write_handles(&self, ui_sink: &dyn UiEventSink) -> usize {
        let now = Instant::now();
        let mut wmap = self.write_entries.lock().unwrap_or_else(|e| e.into_inner());
        let expired: Vec<(String, WriteHandleEntry)> = wmap
            .iter()
            .filter(|(_, v)| now > v.expires_at)
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        let count = expired.len();
        for (k, entry) in expired {
            wmap.remove(&k);
            let _ = fs::remove_file(&entry.temp_path);
            ui_sink.emit_notify(
                &entry.module_id,
                "warning",
                "Una escritura temporal de archivo venció por inactividad y se liberó automáticamente.",
            );
        }
        count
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

        self.entries
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(handle.clone(), entry);

        Ok(json!({
            "file_handle": handle,
            "display_name": display_name,
            "extension": ext,
            "size_bytes": size_bytes,
            "mime_guess": mime_guess,
        }))
    }

    pub fn register_dropped_file(
        &self,
        module_id: &str,
        profile_id: &str,
        path: PathBuf,
        scope: &FilesScope,
    ) -> HostResult<Value> {
        let max_bytes = (scope.max_file_size_mb as u64) * 1024 * 1024;
        self.register_verified(
            module_id,
            profile_id,
            path,
            scope,
            &scope.read_extensions,
            max_bytes,
        )
    }

    fn get_and_renew(
        &self,
        module_id: &str,
        profile_id: &str,
        handle: &str,
    ) -> HostResult<FileHandleEntry> {
        let mut map = self.entries.lock().unwrap_or_else(|e| e.into_inner());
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
        let mut map = self.entries.lock().unwrap_or_else(|e| e.into_inner());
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

    fn register_write_handle(
        &self,
        paths: &AppPaths,
        module_id: &str,
        profile_id: &str,
        dest_path: PathBuf,
        max_bytes: u64,
    ) -> HostResult<String> {
        let mut rand_bytes = [0u8; 16];
        rand::thread_rng().fill_bytes(&mut rand_bytes);
        let handle = format!("wh_{}", hex::encode(rand_bytes));

        let staging_dir = paths.temp_files_dir();
        fs::create_dir_all(&staging_dir)
            .map_err(|_| HostError::backend("No se pudo crear el directorio temporal."))?;
        let temp_path = staging_dir.join(format!("{handle}.part"));
        File::create(&temp_path).map_err(|_| {
            HostError::backend("No se pudo crear el archivo temporal de escritura.")
        })?;

        let entry = WriteHandleEntry {
            module_id: module_id.to_string(),
            profile_id: profile_id.to_string(),
            dest_path,
            temp_path,
            max_bytes,
            current_len: 0,
            expires_at: Instant::now() + HANDLE_TTL,
        };
        self.write_entries
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(handle.clone(), entry);
        Ok(handle)
    }

    pub fn write_to_handle(
        &self,
        module_id: &str,
        profile_id: &str,
        handle: &str,
        offset: Option<u64>,
        data: &[u8],
    ) -> HostResult<(u64, u64)> {
        let mut map = self.write_entries.lock().unwrap_or_else(|e| e.into_inner());
        let entry = map.get_mut(handle).ok_or_else(|| {
            HostError::new(
                E_FILE_HANDLE_EXPIRED,
                "El write_handle no existe o ya fue confirmado.",
                false,
            )
        })?;
        if entry.module_id != module_id || entry.profile_id != profile_id {
            return Err(HostError::permission_denied(
                "El write_handle no pertenece a esta instancia.",
            ));
        }
        if Instant::now() > entry.expires_at {
            if let Some(expired) = map.remove(handle) {
                let _ = fs::remove_file(&expired.temp_path);
            }
            return Err(HostError::new(
                E_FILE_HANDLE_EXPIRED,
                "El write_handle venció por inactividad.",
                true,
            ));
        }

        let target_offset = offset.unwrap_or(entry.current_len);
        let end_pos = target_offset
            .checked_add(data.len() as u64)
            .ok_or_else(|| HostError::quota_exceeded("Desbordamiento de offset en escritura."))?;
        // Prevents sparse-file quota bypass (SPEC.md §6.2)
        let new_len = entry.current_len.max(end_pos);
        if new_len > entry.max_bytes {
            return Err(HostError::quota_exceeded(format!(
                "La escritura supera el tamaño máximo permitido ({} MB).",
                entry.max_bytes / (1024 * 1024)
            )));
        }

        let mut f = OpenOptions::new()
            .write(true)
            .open(&entry.temp_path)
            .map_err(|_| HostError::backend("No se pudo abrir el archivo temporal."))?;
        f.seek(SeekFrom::Start(target_offset))
            .map_err(|_| HostError::backend("Error al posicionar offset de escritura."))?;
        f.write_all(data)
            .map_err(|_| HostError::backend("Error al escribir bytes en el archivo temporal."))?;

        entry.current_len = new_len;
        entry.expires_at = Instant::now() + HANDLE_TTL;
        Ok((new_len, entry.max_bytes))
    }

    pub fn read_bytes_raw(
        &self,
        module_id: &str,
        profile_id: &str,
        handle: &str,
        offset: u64,
        length: usize,
    ) -> HostResult<(Vec<u8>, u64, bool)> {
        let entry = self.get_and_renew(module_id, profile_id, handle)?;
        let cap = length.clamp(1, MAX_READ_BYTES_CHUNK);
        if offset >= entry.size_bytes {
            return Ok((Vec::new(), entry.size_bytes, true));
        }
        let mut f = open_nofollow(&entry.path)
            .map_err(|_| HostError::backend("No se pudo abrir el archivo del handle."))?;
        f.seek(SeekFrom::Start(offset))
            .map_err(|_| HostError::backend("Error al posicionar offset en el archivo."))?;
        let mut buf = vec![0u8; cap];
        let mut read_total = 0usize;
        while read_total < cap {
            let n = f
                .read(&mut buf[read_total..])
                .map_err(|_| HostError::backend("Error al leer bytes del archivo."))?;
            if n == 0 {
                break;
            }
            read_total += n;
        }
        buf.truncate(read_total);
        let next_offset = offset + (read_total as u64);
        let eof = next_offset >= entry.size_bytes;
        Ok((buf, next_offset, eof))
    }

    fn commit_write_handle(
        &self,
        module_id: &str,
        profile_id: &str,
        handle: &str,
    ) -> HostResult<(u64, PathBuf)> {
        let entry = {
            let mut map = self.write_entries.lock().unwrap_or_else(|e| e.into_inner());
            let Some(e) = map.get(handle) else {
                return Err(HostError::new(
                    E_FILE_HANDLE_EXPIRED,
                    "El write_handle no existe o ya fue confirmado.",
                    false,
                ));
            };
            if e.module_id != module_id || e.profile_id != profile_id {
                return Err(HostError::permission_denied(
                    "El write_handle no pertenece a esta instancia.",
                ));
            }
            // Single-commit: remove handle before moving (SPEC.md §6.2)
            map.remove(handle).ok_or_else(|| {
                HostError::new(
                    E_FILE_HANDLE_EXPIRED,
                    "El write_handle no existe o ya fue confirmado.",
                    false,
                )
            })?
        };

        if let Ok(f) = OpenOptions::new().write(true).open(&entry.temp_path) {
            let _ = f.sync_all();
        }
        move_staging_to_dest(&entry.temp_path, &entry.dest_path)?;
        Ok((entry.current_len, entry.dest_path))
    }
}

/// Moves a staging file into `dest_path`, falling back to atomic copy-and-rename on cross-device (`EXDEV`).
pub fn move_staging_to_dest(staging_path: &Path, dest_path: &Path) -> HostResult<()> {
    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| HostError::backend("No se pudo crear el directorio destino."))?;
    }
    match fs::rename(staging_path, dest_path) {
        Ok(()) => Ok(()),
        Err(e) => {
            // Handle EXDEV (errno 18 on Unix / CrossesDevices) by atomic temp write in destination dir
            let is_exdev = e.raw_os_error() == Some(18)
                || e.kind() == std::io::ErrorKind::CrossesDevices
                || e.kind() == std::io::ErrorKind::PermissionDenied;
            if is_exdev {
                let bytes = fs::read(staging_path).map_err(|_| {
                    let _ = fs::remove_file(staging_path);
                    HostError::backend("No se pudo leer el archivo temporal para moverlo.")
                })?;
                let res = write_file_atomic(dest_path, &bytes);
                let _ = fs::remove_file(staging_path);
                res
            } else {
                let _ = fs::remove_file(staging_path);
                Err(HostError::backend(
                    "No se pudo guardar el archivo destino de forma atómica.",
                ))
            }
        }
    }
}

fn open_nofollow(path: &Path) -> std::io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(0x20000); // O_NOFOLLOW on Linux
    }
    if fs::symlink_metadata(path)?.file_type().is_symlink() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "symlink rejected",
        ));
    }
    opts.open(path)
}

/// Fase 8 #381: Identifies the apparent content format from leading magic bytes so rejection
/// messages clearly explain mismatches (e.g. `.png` whose bytes are actually JPEG or HTML).
pub fn sniff_magic_description(slice: &[u8]) -> &'static str {
    if slice.is_empty() {
        return "archivo vacío";
    }
    if slice.starts_with(b"%PDF-") {
        return "PDF";
    }
    if slice.starts_with(b"\x89PNG\r\n\x1a\n") {
        return "PNG";
    }
    if slice.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return "JPEG";
    }
    if slice.starts_with(b"GIF87a") || slice.starts_with(b"GIF89a") {
        return "GIF";
    }
    if slice.len() >= 12 && &slice[..4] == b"RIFF" && &slice[8..12] == b"WEBP" {
        return "WebP";
    }
    if slice.starts_with(b"PK\x03\x04") || slice.starts_with(b"PK\x05\x06") {
        return "ZIP / Office (OOXML)";
    }
    if slice.starts_with(b"SQLite format 3\0") {
        return "base SQLite";
    }
    if let Ok(text) = std::str::from_utf8(slice) {
        let low = text.trim_start().to_ascii_lowercase();
        if low.starts_with("<!doctype html") || low.starts_with("<html") {
            return "HTML";
        }
        if low.starts_with("<svg") || (low.starts_with("<?xml") && low.contains("<svg")) {
            return "SVG";
        }
        if low.starts_with('{') || low.starts_with('[') {
            return "JSON";
        }
        if !slice.contains(&0) {
            return "texto plano";
        }
    }
    "datos binarios desconocidos"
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
                let detected = sniff_magic_description(slice);
                return Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    format!(
                        "El archivo tiene extensión '{ext}' pero su contenido parece {detected} (falta firma %PDF-)."
                    ),
                    false,
                ));
            }
        }
        ".png" => {
            if !slice.starts_with(b"\x89PNG\r\n\x1a\n") {
                let detected = sniff_magic_description(slice);
                return Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    format!(
                        "El archivo tiene extensión '{ext}' pero su contenido parece {detected} (no tiene firma PNG válida)."
                    ),
                    false,
                ));
            }
        }
        ".jpg" | ".jpeg" => {
            if !slice.starts_with(&[0xFF, 0xD8, 0xFF]) {
                let detected = sniff_magic_description(slice);
                return Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    format!(
                        "El archivo tiene extensión '{ext}' pero su contenido parece {detected} (no tiene firma JPEG válida)."
                    ),
                    false,
                ));
            }
        }
        ".zip" | ".xlsx" => {
            if !slice.starts_with(b"PK\x03\x04") && !slice.starts_with(b"PK\x05\x06") {
                let detected = sniff_magic_description(slice);
                return Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    format!(
                        "El archivo tiene extensión '{ext}' pero su contenido parece {detected} (no tiene firma ZIP válida)."
                    ),
                    false,
                ));
            }
        }
        ".svg" => {
            let text = std::str::from_utf8(slice).map_err(|_| {
                HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    "El archivo SVG no es UTF-8 válido.",
                    false,
                )
            })?;
            if !text.to_ascii_lowercase().contains("<svg") {
                return Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    "El archivo no contiene un elemento raíz <svg>.",
                    false,
                ));
            }
        }
        ".csv" => {
            if slice.contains(&0) {
                return Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    "El archivo CSV contiene bytes binarios (NUL).",
                    false,
                ));
            }
            // QoL #65: Allow UTF-8 and Latin-1/Windows-1252 CSV files from legacy spreadsheets
        }
        ".txt" | ".md" | ".json" => {
            if slice.contains(&0) {
                return Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    "El archivo de texto contiene bytes binarios (NUL).",
                    false,
                ));
            }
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

/// Strict allowlist SVG sanitizer for `copy_to_profile_asset` (SPEC.md §5.1 / §6.2).
/// Rejects active scripts, event handlers, `<foreignObject>`, DTD/XXE entities, and external references.
pub fn sanitize_svg_allowlist(raw: &str) -> HostResult<String> {
    let lower = raw.to_ascii_lowercase();
    if !lower.contains("<svg") {
        return Err(HostError::new(
            E_FILE_TYPE_NOT_ALLOWED,
            "SVG inválido: falta elemento <svg>.",
            false,
        ));
    }
    for forbidden in [
        "<!doctype",
        "<!entity",
        "<script",
        "</script",
        "<foreignobject",
        "<iframe",
        "<object",
        "<embed",
        "javascript:",
        "vbscript:",
        "data:text/html",
    ] {
        if lower.contains(forbidden) {
            return Err(HostError::new(
                E_FILE_TYPE_NOT_ALLOWED,
                format!("SVG rechazado por contener contenido activo prohibido ('{forbidden}')."),
                false,
            ));
        }
    }
    // Reject inline event handlers (`on*=`) and external URLs in href/xlink:href
    let bytes = lower.as_bytes();
    for i in 0..bytes.len().saturating_sub(3) {
        if bytes[i].is_ascii_whitespace() && bytes[i + 1] == b'o' && bytes[i + 2] == b'n' {
            // Check for `on<alpha>=`
            let mut j = i + 3;
            while j < bytes.len() && bytes[j].is_ascii_alphabetic() {
                j += 1;
            }
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j > i + 3 && j < bytes.len() && bytes[j] == b'=' {
                return Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    "SVG rechazado por contener manejadores de eventos inline (on*).",
                    false,
                ));
            }
        }
    }
    if lower.contains("http://") || lower.contains("https://") || lower.contains("file://") {
        return Err(HostError::new(
            E_FILE_TYPE_NOT_ALLOWED,
            "SVG rechazado por contener referencias externas (http/https/file).",
            false,
        ));
    }
    Ok(raw.to_string())
}

pub fn utf8_valid_prefix_len(bytes: &[u8]) -> HostResult<usize> {
    match std::str::from_utf8(bytes) {
        Ok(_) => Ok(bytes.len()),
        Err(e) => {
            let valid = e.valid_up_to();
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

/// Fase 6 #281: Detects and decodes UTF-16 LE, UTF-16 BE, UTF-8 (with optional BOM), or Windows-1252 text bytes.
pub fn decode_text_bytes_auto(bytes: &[u8]) -> (String, &'static str) {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let u16s: Vec<u16> = bytes[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&c| u16::from_le_bytes(c))
            .collect();
        return (String::from_utf16_lossy(&u16s), "utf-16le");
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let u16s: Vec<u16> = bytes[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&c| u16::from_be_bytes(c))
            .collect();
        return (String::from_utf16_lossy(&u16s), "utf-16be");
    }
    // Heuristic UTF-16 without BOM: check null-byte cadence on ASCII-heavy CSV headers
    if bytes.len() >= 8 && bytes.len().is_multiple_of(2) {
        let sample = &bytes[..bytes.len().min(128)];
        let even_zeros = sample.iter().step_by(2).filter(|&&b| b == 0).count();
        let odd_zeros = sample
            .iter()
            .skip(1)
            .step_by(2)
            .filter(|&&b| b == 0)
            .count();
        let pairs = sample.len() / 2;
        if pairs >= 4 && odd_zeros * 10 >= pairs * 6 && even_zeros == 0 {
            let u16s: Vec<u16> = bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|&c| u16::from_le_bytes(c))
                .collect();
            return (String::from_utf16_lossy(&u16s), "utf-16le");
        }
        if pairs >= 4 && even_zeros * 10 >= pairs * 6 && odd_zeros == 0 {
            let u16s: Vec<u16> = bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|&c| u16::from_be_bytes(c))
                .collect();
            return (String::from_utf16_lossy(&u16s), "utf-16be");
        }
    }
    let clean = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    match std::str::from_utf8(clean) {
        Ok(s) => (s.to_string(), "utf-8"),
        Err(e) if e.error_len().is_none() => (
            String::from_utf8_lossy(&clean[..e.valid_up_to()]).into_owned(),
            "utf-8",
        ),
        Err(_) => (decode_windows_1252(clean), "windows-1252"),
    }
}

/// Decodes Windows-1252 / Latin-1 bytes into UTF-8 String (QoL #65).
pub fn decode_windows_1252(bytes: &[u8]) -> String {
    const CP1252_HIGH: [char; 32] = [
        '\u{20AC}', '\u{0081}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}',
        '\u{2021}', '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}', '\u{008D}',
        '\u{017D}', '\u{008F}', '\u{0090}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}',
        '\u{2022}', '\u{2013}', '\u{2014}', '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}',
        '\u{0153}', '\u{009D}', '\u{017E}', '\u{0178}',
    ];
    let mut out = String::with_capacity(bytes.len());
    for &b in bytes {
        if !(0x80..0xA0).contains(&b) {
            out.push(b as char);
        } else {
            out.push(CP1252_HIGH[(b - 0x80) as usize]);
        }
    }
    out
}

/// Fase 3 #132: Detects predominant date format in sampled CSV cells (`DD/MM/YYYY`, `YYYY-MM-DD`, `MM/DD/YYYY`).
pub fn detect_csv_date_format(rows: &[Vec<String>]) -> Option<&'static str> {
    let mut iso = 0usize;
    let mut dmy = 0usize;
    let mut mdy = 0usize;
    for row in rows {
        for cell in row {
            let s = cell.trim();
            let b = s.as_bytes();
            if b.len() == 10
                && b[4] == b'-'
                && b[7] == b'-'
                && b[0..4].iter().all(|c| c.is_ascii_digit())
                && b[5..7].iter().all(|c| c.is_ascii_digit())
                && b[8..10].iter().all(|c| c.is_ascii_digit())
            {
                iso += 1;
            } else if b.len() == 10
                && (b[2] == b'/' || b[2] == b'-')
                && b[5] == b[2]
                && b[0..2].iter().all(|c| c.is_ascii_digit())
                && b[3..5].iter().all(|c| c.is_ascii_digit())
                && b[6..10].iter().all(|c| c.is_ascii_digit())
            {
                let first: u32 = s[0..2].parse().unwrap_or(0);
                let second: u32 = s[3..5].parse().unwrap_or(0);
                if first > 12 && second <= 12 {
                    dmy += 2;
                } else if second > 12 && first <= 12 {
                    mdy += 2;
                } else if (1..=31).contains(&first) && (1..=12).contains(&second) {
                    dmy += 1;
                }
            }
        }
    }
    if iso == 0 && dmy == 0 && mdy == 0 {
        None
    } else if iso >= dmy && iso >= mdy {
        Some("YYYY-MM-DD")
    } else if mdy > dmy {
        Some("MM/DD/YYYY")
    } else {
        Some("DD/MM/YYYY")
    }
}

/// Parses up to `max_rows` preview rows from CSV/TSV text, stripping UTF-8 BOM, normalizing CRLF/CR (#133),
/// and auto-detecting `,`, `;`, or `\t` delimiter (QoL #66 + Fase 9 #434, #435).
pub fn parse_csv_preview_with_limit(
    text: &str,
    max_rows: usize,
    prefer_tsv: bool,
) -> (char, Vec<String>, Vec<Vec<String>>) {
    let limit = max_rows.clamp(1, 50);
    let normalized = text
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let first_line = normalized.lines().next().unwrap_or("");
    let comma = first_line.matches(',').count();
    let semi = first_line.matches(';').count();
    let tab = first_line.matches('\t').count();
    let delimiter = if prefer_tsv && tab > 0 {
        '\t'
    } else if semi > comma && semi >= tab {
        ';'
    } else if tab > comma && tab > semi {
        '\t'
    } else {
        ','
    };

    fn split_csv_line(line: &str, delim: char) -> Vec<String> {
        let mut fields = Vec::new();
        let mut cur = String::new();
        let mut in_quotes = false;
        let mut chars = line.chars().peekable();
        while let Some(c) = chars.next() {
            if in_quotes {
                if c == '"' {
                    if chars.peek() == Some(&'"') {
                        chars.next();
                        cur.push('"');
                    } else {
                        in_quotes = false;
                    }
                } else {
                    cur.push(c);
                }
            } else if c == '"' {
                in_quotes = true;
            } else if c == delim {
                fields.push(cur.trim().to_string());
                cur.clear();
            } else {
                cur.push(c);
            }
        }
        fields.push(cur.trim().to_string());
        fields
    }

    let mut lines = normalized.lines().filter(|l| !l.trim().is_empty());
    let headers = lines
        .next()
        .map(|l| split_csv_line(l, delimiter))
        .unwrap_or_default();
    let rows: Vec<Vec<String>> = lines
        .take(limit)
        .map(|l| split_csv_line(l, delimiter))
        .collect();
    (delimiter, headers, rows)
}

pub fn parse_csv_preview(text: &str) -> (char, Vec<String>, Vec<Vec<String>>) {
    parse_csv_preview_with_limit(text, 5, false)
}

#[derive(Debug, Clone, Serialize)]
pub struct PersistentFolderStatus {
    pub folder_id: String,
    pub display_name: String,
    pub read_only: bool,
    pub granted_at: String,
    pub exists: bool,
}

/// Lists persistent folders granted to `(module_id, profile_id)` for host Settings UI,
/// revalidating whether each OS directory still exists (#35).
pub fn list_granted_folders_for_profile(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
) -> Vec<PersistentFolderStatus> {
    FoldersStoreFile::load(&paths.profile_folders_path(module_id, profile_id))
        .folders
        .into_iter()
        .map(|f| {
            let exists = Path::new(&f.root_path).is_dir();
            PersistentFolderStatus {
                folder_id: f.folder_id,
                display_name: f.display_name,
                read_only: f.read_only,
                granted_at: f.granted_at,
                exists,
            }
        })
        .collect()
}

/// Revokes a persistent folder by `folder_id` for host Settings UI (QoL #62).
pub fn revoke_granted_folder_for_profile(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    folder_id: &str,
) -> HostResult<bool> {
    let store_path = paths.profile_folders_path(module_id, profile_id);
    let mut st = FoldersStoreFile::load(&store_path);
    let before = st.folders.len();
    st.folders.retain(|f| f.folder_id != folder_id);
    st.save(&store_path)?;
    Ok(st.folders.len() < before)
}

/// Fase 3 #135: Renames the human-readable label of a persistent folder in host Settings UI.
pub fn rename_granted_folder_for_profile(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    folder_id: &str,
    new_label: &str,
) -> HostResult<bool> {
    let clean = new_label.trim();
    if clean.is_empty() || clean.len() > 80 {
        return Err(HostError::invalid_params(
            "La etiqueta de carpeta debe tener entre 1 y 80 caracteres.",
        ));
    }
    let store_path = paths.profile_folders_path(module_id, profile_id);
    let mut st = FoldersStoreFile::load(&store_path);
    let Some(entry) = st.folders.iter_mut().find(|f| f.folder_id == folder_id) else {
        return Ok(false);
    };
    entry.display_name = clean.to_string();
    st.save(&store_path)?;
    Ok(true)
}

/// Fase 3 #134: Resolves the real OS path of a persistent folder strictly for trusted host explorer opening.
pub fn resolve_granted_folder_path(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    folder_id: &str,
) -> HostResult<PathBuf> {
    let st = FoldersStoreFile::load(&paths.profile_folders_path(module_id, profile_id));
    let entry = st
        .folders
        .into_iter()
        .find(|f| f.folder_id == folder_id)
        .ok_or_else(|| HostError::not_found("La carpeta persistente no existe."))?;
    let p = PathBuf::from(&entry.root_path);
    if !p.is_dir() {
        return Err(HostError::not_found(
            "La carpeta fue movida o eliminada del sistema operativo.",
        ));
    }
    Ok(p)
}

#[derive(Debug, Clone, Serialize)]
pub struct PrivateFileInfo {
    pub key: String,
    pub size_bytes: u64,
    pub modified_at: String,
}

fn collect_private_files(base: &Path, dir: &Path, out: &mut Vec<PrivateFileInfo>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        let Ok(meta) = fs::symlink_metadata(&p) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            collect_private_files(base, &p, out);
        } else if meta.is_file() {
            if let Ok(rel) = p.strip_prefix(base) {
                let key = rel.to_string_lossy().replace('\\', "/");
                let modified_at = meta
                    .modified()
                    .ok()
                    .map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339())
                    .unwrap_or_default();
                out.push(PrivateFileInfo {
                    key,
                    size_bytes: meta.len(),
                    modified_at,
                });
            }
        }
    }
}

/// Fase 7 #334: Renames a private file inside `profiles/<id>/files/` with strict path validation.
pub fn rename_private_file_for_profile(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    old_key: &str,
    new_key: &str,
) -> HostResult<String> {
    let old_rel = validate_private_key(old_key)?;
    let new_rel = validate_private_key(new_key)?;
    let base = paths.profile_files_dir(module_id, profile_id);
    let src = base.join(&old_rel);
    let dst = base.join(&new_rel);
    if !src.is_file() {
        return Err(HostError::not_found("El archivo privado origen no existe."));
    }
    if dst.exists() {
        return Err(HostError::invalid_params(
            "Ya existe un archivo privado con ese nombre.",
        ));
    }
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| HostError::backend("No se pudo crear la subcarpeta destino."))?;
    }
    fs::rename(&src, &dst)
        .map_err(|_| HostError::backend("No se pudo renombrar el archivo privado."))?;
    Ok(new_rel.to_string_lossy().replace('\\', "/"))
}

/// Fase 7 #335: Validates a private PDF (`%PDF-`) and estimates page count for quick preview/opening.
pub fn inspect_private_pdf_for_profile(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    key: &str,
) -> HostResult<(PathBuf, Value)> {
    let rel = validate_private_key(key)?;
    let target = paths.profile_files_dir(module_id, profile_id).join(rel);
    if !target.is_file() {
        return Err(HostError::not_found("El archivo PDF privado no existe."));
    }
    let bytes = fs::read(&target)
        .map_err(|_| HostError::backend("No se pudo leer el archivo PDF privado."))?;
    if !bytes.starts_with(b"%PDF-") {
        return Err(HostError::new(
            E_FILE_TYPE_NOT_ALLOWED,
            "El archivo seleccionado no es un PDF válido (%PDF-).",
            false,
        ));
    }
    let text_lossy = String::from_utf8_lossy(&bytes);
    let page_markers = text_lossy.matches("/Type /Page").count();
    let pages_parent = text_lossy.matches("/Type /Pages").count();
    let est_pages = page_markers.saturating_sub(pages_parent).max(1);
    Ok((
        target,
        json!({
            "key": key,
            "size_bytes": bytes.len(),
            "estimated_pages": est_pages,
            "valid_pdf": true,
        }),
    ))
}

/// Lists private files stored in `profiles/<id>/files/` for "Mis datos" UI (QoL #63).
/// Fase 9 #433: Report of empty (0-byte) or signature-broken private files in `profiles/<id>/files/`.
#[derive(Debug, Clone, Serialize)]
pub struct BrokenPrivateFile {
    pub key: String,
    pub size_bytes: u64,
    pub reason: String,
}

pub fn scan_broken_private_files_for_profile(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
) -> Vec<BrokenPrivateFile> {
    let files = list_private_files_for_profile(paths, module_id, profile_id);
    let base = paths.profile_files_dir(module_id, profile_id);
    let mut broken = Vec::new();
    for info in files {
        let full = base.join(&info.key);
        if info.size_bytes == 0 {
            broken.push(BrokenPrivateFile {
                key: info.key,
                size_bytes: 0,
                reason: "Archivo vacío (0 bytes), posiblemente por una importación interrumpida."
                    .to_string(),
            });
            continue;
        }
        let ext = full
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| format!(".{}", e.to_ascii_lowercase()))
            .unwrap_or_default();
        if matches!(
            ext.as_str(),
            ".png" | ".jpg" | ".jpeg" | ".pdf" | ".zip" | ".xlsx"
        ) {
            if let Err(err) = validate_file_signature(&full, &ext) {
                broken.push(BrokenPrivateFile {
                    key: info.key,
                    size_bytes: info.size_bytes,
                    reason: err.message,
                });
            }
        }
    }
    broken
}

/// Fase 10 #481: Opt-in watcher helper scanning an authorized persistent folder for newly added files.
pub fn scan_watched_folder_new_files(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    folder_id: &str,
    known_names: &[String],
) -> HostResult<Vec<Value>> {
    let root = resolve_granted_folder_path(paths, module_id, profile_id, folder_id)?;
    let known: std::collections::HashSet<&str> = known_names.iter().map(|s| s.as_str()).collect();
    let mut found = Vec::new();
    let entries = fs::read_dir(&root)
        .map_err(|_| HostError::backend("No se pudo escanear la carpeta autorizada."))?;
    for entry in entries.flatten() {
        let p = entry.path();
        let Ok(meta) = fs::symlink_metadata(&p) else {
            continue;
        };
        if !meta.is_file() || meta.file_type().is_symlink() {
            continue;
        }
        let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !known.contains(name) {
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| format!(".{}", e.to_ascii_lowercase()))
                .unwrap_or_default();
            found.push(json!({
                "name": name,
                "extension": ext,
                "size_bytes": meta.len(),
            }));
        }
    }
    found.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    Ok(found)
}

/// Fase 10 #485: Groups private files in `profiles/<id>/files/` by file extension (count & total bytes).
#[derive(Debug, Clone, Serialize)]
pub struct PrivateFileTypeStat {
    pub extension: String,
    pub count: usize,
    pub total_bytes: u64,
}

pub fn compute_private_files_type_stats(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
) -> Vec<PrivateFileTypeStat> {
    let files = list_private_files_for_profile(paths, module_id, profile_id);
    let mut map: std::collections::BTreeMap<String, (usize, u64)> =
        std::collections::BTreeMap::new();
    for f in files {
        let ext = Path::new(&f.key)
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| format!(".{}", e.to_ascii_lowercase()))
            .unwrap_or_else(|| "(sin ext.)".to_string());
        let entry = map.entry(ext).or_insert((0, 0));
        entry.0 += 1;
        entry.1 = entry.1.saturating_add(f.size_bytes);
    }
    let mut out: Vec<PrivateFileTypeStat> = map
        .into_iter()
        .map(|(extension, (count, total_bytes))| PrivateFileTypeStat {
            extension,
            count,
            total_bytes,
        })
        .collect();
    out.sort_by_key(|a| std::cmp::Reverse(a.total_bytes));
    out
}

/// Fase 10 #484: 7-day internal soft-delete trash for `profiles/<id>/files/`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrivateTrashEntry {
    pub trash_id: String,
    pub original_key: String,
    pub size_bytes: u64,
    pub deleted_at: String,
}

fn private_trash_dir(paths: &AppPaths, module_id: &str, profile_id: &str) -> PathBuf {
    paths.profile_dir(module_id, profile_id).join("files_trash")
}

pub fn delete_private_file_to_trash(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    key: &str,
) -> HostResult<PrivateTrashEntry> {
    let clean = validate_private_key(key)?;
    let clean_str = clean.to_string_lossy().replace('\\', "/");
    let src = paths.profile_files_dir(module_id, profile_id).join(&clean);
    if !src.is_file() {
        return Err(HostError::not_found("El archivo privado no existe."));
    }
    let bytes = fs::read(&src).map_err(|_| HostError::backend("No se pudo leer el archivo."))?;
    let trash_dir = private_trash_dir(paths, module_id, profile_id);
    fs::create_dir_all(&trash_dir)
        .map_err(|_| HostError::backend("No se pudo crear la papelera interna."))?;
    let trash_id = format!(
        "{}_{}",
        chrono::Utc::now().timestamp_millis(),
        crate::plugins::sanitize_suggested_name(&clean_str.replace('/', "_"), "archivo")
    );
    let entry = PrivateTrashEntry {
        trash_id: trash_id.clone(),
        original_key: clean_str,
        size_bytes: bytes.len() as u64,
        deleted_at: chrono::Utc::now().to_rfc3339(),
    };
    write_file_atomic(&trash_dir.join(format!("{trash_id}.bin")), &bytes)?;
    let meta_bytes = serde_json::to_vec_pretty(&entry)
        .map_err(|_| HostError::backend("No se pudo serializar metadato de papelera."))?;
    write_file_atomic(&trash_dir.join(format!("{trash_id}.json")), &meta_bytes)?;
    let _ = fs::remove_file(&src);
    let _ = purge_expired_private_trash(paths, module_id, profile_id, 7);
    Ok(entry)
}

pub fn list_private_trash(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
) -> Vec<PrivateTrashEntry> {
    let _ = purge_expired_private_trash(paths, module_id, profile_id, 7);
    let trash_dir = private_trash_dir(paths, module_id, profile_id);
    let Ok(rd) = fs::read_dir(&trash_dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for e in rd.flatten() {
        let p = e.path();
        if p.extension().and_then(|x| x.to_str()) == Some("json") {
            if let Ok(raw) = fs::read_to_string(&p) {
                if let Ok(item) = serde_json::from_str::<PrivateTrashEntry>(&raw) {
                    out.push(item);
                }
            }
        }
    }
    out.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at));
    out
}

pub fn restore_private_file_from_trash(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    trash_id: &str,
) -> HostResult<String> {
    if trash_id.contains('/') || trash_id.contains('\\') || trash_id.contains("..") {
        return Err(HostError::invalid_params(
            "Identificador de papelera inválido.",
        ));
    }
    let trash_dir = private_trash_dir(paths, module_id, profile_id);
    let meta_p = trash_dir.join(format!("{trash_id}.json"));
    let bin_p = trash_dir.join(format!("{trash_id}.bin"));
    let raw = fs::read_to_string(&meta_p)
        .map_err(|_| HostError::not_found("El archivo ya no está en la papelera."))?;
    let entry: PrivateTrashEntry = serde_json::from_str(&raw)
        .map_err(|_| HostError::invalid_params("Metadato de papelera dañado."))?;
    let bytes = fs::read(&bin_p)
        .map_err(|_| HostError::not_found("Contenido de papelera no encontrado."))?;
    let clean = validate_private_key(&entry.original_key)?;
    let clean_str = clean.to_string_lossy().replace('\\', "/");
    let dest = paths.profile_files_dir(module_id, profile_id).join(&clean);
    if let Some(parent) = dest.parent() {
        let _ = fs::create_dir_all(parent);
    }
    write_file_atomic(&dest, &bytes)?;
    let _ = fs::remove_file(&meta_p);
    let _ = fs::remove_file(&bin_p);
    Ok(clean_str)
}

pub fn purge_expired_private_trash(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    max_days: i64,
) -> usize {
    let trash_dir = private_trash_dir(paths, module_id, profile_id);
    let Ok(rd) = fs::read_dir(&trash_dir) else {
        return 0;
    };
    let cutoff = chrono::Utc::now() - chrono::Duration::days(max_days.max(1));
    let mut removed = 0usize;
    for e in rd.flatten() {
        let p = e.path();
        if p.extension().and_then(|x| x.to_str()) != Some("json") {
            continue;
        }
        let expired = fs::read_to_string(&p)
            .ok()
            .and_then(|raw| serde_json::from_str::<PrivateTrashEntry>(&raw).ok())
            .and_then(|ent| chrono::DateTime::parse_from_rfc3339(&ent.deleted_at).ok())
            .map(|dt| dt.with_timezone(&chrono::Utc) < cutoff)
            .unwrap_or(false);
        if expired {
            let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("");
            let _ = fs::remove_file(&p);
            let _ = fs::remove_file(trash_dir.join(format!("{stem}.bin")));
            removed += 1;
        }
    }
    removed
}

pub fn list_private_files_for_profile(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
) -> Vec<PrivateFileInfo> {
    let base = paths.profile_files_dir(module_id, profile_id);
    let mut out = Vec::new();
    collect_private_files(&base, &base, &mut out);
    out.sort_by(|a, b| a.key.cmp(&b.key));
    out
}

/// Deletes a private file by validated key from `profiles/<id>/files/` (QoL #63).
pub fn delete_private_file_for_profile(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    key: &str,
) -> HostResult<bool> {
    let rel = validate_private_key(key)?;
    let target = paths.profile_files_dir(module_id, profile_id).join(rel);
    if target.is_file() {
        fs::remove_file(&target)
            .map_err(|_| HostError::backend("No se pudo eliminar el archivo privado."))?;
        Ok(true)
    } else {
        Ok(false)
    }
}

/// Reads raw bytes of a private file for host export dialog (QoL #63).
pub fn read_private_file_for_profile(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    key: &str,
) -> HostResult<Vec<u8>> {
    let rel = validate_private_key(key)?;
    let target = paths.profile_files_dir(module_id, profile_id).join(rel);
    if !target.is_file() {
        return Err(HostError::not_found("El archivo privado no existe."));
    }
    fs::read(&target).map_err(|_| HostError::backend("No se pudo leer el archivo privado."))
}

/// Fase 2 #81: Reads a read-only text preview (up to 256 KB) of a private file for "Mis datos".
pub fn read_private_file_preview_for_profile(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    key: &str,
) -> HostResult<Value> {
    const MAX_PREVIEW_BYTES: usize = 256 * 1024;
    let rel = validate_private_key(key)?;
    let target = paths.profile_files_dir(module_id, profile_id).join(rel);
    if !target.is_file() {
        return Err(HostError::not_found("El archivo privado no existe."));
    }
    let meta = fs::metadata(&target)
        .map_err(|_| HostError::backend("No se pudo consultar el archivo privado."))?;
    let total_size = meta.len();
    let mut f = open_nofollow(&target)
        .map_err(|_| HostError::backend("No se pudo abrir el archivo privado."))?;
    let mut buf = vec![0u8; MAX_PREVIEW_BYTES.min(total_size as usize)];
    let n = f
        .read(&mut buf)
        .map_err(|_| HostError::backend("No se pudo leer el archivo privado."))?;
    buf.truncate(n);
    if buf.contains(&0) {
        return Err(HostError::invalid_params(
            "Este archivo parece binario y no se puede previsualizar como texto.",
        ));
    }
    let text = String::from_utf8(buf.clone()).unwrap_or_else(|_| decode_windows_1252(&buf));
    Ok(json!({
        "key": key,
        "text": text,
        "size_bytes": total_size,
        "truncated": (n as u64) < total_size,
    }))
}

/// Fase 4 #182 + Fase 12 #584: Packs all private files of `(module_id, profile_id)` into a ZIP archive atomically,
/// reporting byte-by-byte progress and honoring cooperative cancellation.
pub fn export_private_files_zip_with_progress<F>(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    dest_zip: &Path,
    cancel: &std::sync::atomic::AtomicBool,
    mut on_progress: F,
) -> HostResult<usize>
where
    F: FnMut(u64, u64, &str),
{
    use std::io::Cursor;
    use std::sync::atomic::Ordering;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    let items = list_private_files_for_profile(paths, module_id, profile_id);
    if items.is_empty() {
        return Err(HostError::not_found(
            "No hay archivos privados en este perfil para exportar.",
        ));
    }
    let total_bytes: u64 = items.iter().map(|i| i.size_bytes).sum();
    let mut processed_bytes = 0u64;
    let mut buf = Cursor::new(Vec::new());
    let mut count = 0usize;
    {
        let mut zw = ZipWriter::new(&mut buf);
        let opts = SimpleFileOptions::default();
        for info in items {
            if cancel.load(Ordering::SeqCst) {
                return Err(HostError::cancelled());
            }
            let data = read_private_file_for_profile(paths, module_id, profile_id, &info.key)?;
            zw.start_file(&info.key, opts)
                .map_err(|_| HostError::backend("Error al añadir archivo privado al ZIP."))?;
            zw.write_all(&data)
                .map_err(|_| HostError::backend("Error al escribir archivo privado en ZIP."))?;
            processed_bytes = processed_bytes.saturating_add(data.len() as u64);
            count += 1;
            on_progress(processed_bytes, total_bytes, &info.key);
        }
        zw.finish()
            .map_err(|_| HostError::backend("No se pudo finalizar el archivo ZIP."))?;
    }
    if cancel.load(Ordering::SeqCst) {
        return Err(HostError::cancelled());
    }
    write_file_atomic(dest_zip, buf.get_ref())?;
    Ok(count)
}

/// Fase 4 #182: Packs all private files of `(module_id, profile_id)` into a ZIP archive atomically.
pub fn export_private_files_zip_for_profile(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    dest_zip: &Path,
) -> HostResult<usize> {
    let never_cancel = std::sync::atomic::AtomicBool::new(false);
    export_private_files_zip_with_progress(
        paths,
        module_id,
        profile_id,
        dest_zip,
        &never_cancel,
        |_, _, _| {},
    )
}

/// Fase 4 #183: Reads a validated private image (PNG/JPEG/WEBP, <= 5 MB) as base64 for safe `blob:` preview.
pub fn read_private_image_preview_for_profile(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    key: &str,
) -> HostResult<Value> {
    const MAX_IMG_BYTES: u64 = 5 * 1024 * 1024;
    let rel = validate_private_key(key)?;
    let target = paths.profile_files_dir(module_id, profile_id).join(rel);
    if !target.is_file() {
        return Err(HostError::not_found("La imagen privada no existe."));
    }
    let meta = fs::metadata(&target)
        .map_err(|_| HostError::backend("No se pudo consultar la imagen privada."))?;
    if meta.len() > MAX_IMG_BYTES {
        return Err(HostError::quota_exceeded(
            "La imagen supera el límite de 5 MB para vista previa.",
        ));
    }
    let bytes =
        fs::read(&target).map_err(|_| HostError::backend("No se pudo leer la imagen privada."))?;
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else {
        return Err(HostError::new(
            E_FILE_TYPE_NOT_ALLOWED,
            "El archivo no es una imagen PNG, JPEG o WEBP válida.",
            false,
        ));
    };
    Ok(json!({
        "key": key,
        "mime": mime,
        "data_base64": B64.encode(&bytes),
        "size_bytes": bytes.len(),
    }))
}

fn decode_xml_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

fn extract_xml_attr<'a>(tag: &'a str, attr: &str) -> Option<&'a str> {
    let needle = format!("{attr}=\"");
    let start = tag.find(&needle)? + needle.len();
    let end = tag[start..].find('"')? + start;
    Some(&tag[start..end])
}

/// Fase 4 #181: Pure-Rust bounded `.xlsx` preview reader returning sheet names and first 5 rows per sheet.
pub fn parse_xlsx_preview(bytes: &[u8]) -> HostResult<Value> {
    use std::io::Cursor;
    use zip::ZipArchive;

    const MAX_XLSX_UNCOMPRESSED: u64 = 15 * 1024 * 1024;
    let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| {
        HostError::invalid_params("El archivo .xlsx no es un contenedor ZIP válido.")
    })?;
    if archive.len() > 300 {
        return Err(HostError::quota_exceeded(
            "El archivo .xlsx supera el límite de entradas permitidas.",
        ));
    }
    let mut read_xml = |name: &str| -> Option<String> {
        let entry = archive.by_name(name).ok()?;
        let mut buf = Vec::new();
        entry
            .take(MAX_XLSX_UNCOMPRESSED)
            .read_to_end(&mut buf)
            .ok()?;
        String::from_utf8(buf).ok()
    };

    // 1. Shared strings table (`xl/sharedStrings.xml`)
    let mut shared_strings: Vec<String> = Vec::new();
    if let Some(ss_xml) = read_xml("xl/sharedStrings.xml") {
        for si_chunk in ss_xml.split("<si").skip(1) {
            let end = si_chunk.find("</si>").unwrap_or(si_chunk.len());
            let body = &si_chunk[..end];
            let mut text = String::new();
            for t_chunk in body.split("<t").skip(1) {
                if let Some(gt) = t_chunk.find('>') {
                    let rest = &t_chunk[gt + 1..];
                    if let Some(close) = rest.find("</t>") {
                        text.push_str(&decode_xml_entities(&rest[..close]));
                    }
                }
            }
            shared_strings.push(text);
        }
    }

    // 2. Sheet names from `xl/workbook.xml`
    let mut sheet_names: Vec<String> = Vec::new();
    if let Some(wb_xml) = read_xml("xl/workbook.xml") {
        for tag in wb_xml.split("<sheet ").skip(1) {
            let end = tag.find('>').unwrap_or(tag.len());
            if let Some(name) = extract_xml_attr(&tag[..end], "name") {
                sheet_names.push(decode_xml_entities(name));
            }
        }
    }

    // 3. Parse up to 10 sheets (`xl/worksheets/sheet1.xml` ..)
    let mut sheets_out = Vec::new();
    let sheet_count = sheet_names.len().clamp(1, 10);
    for idx in 1..=sheet_count {
        let sheet_path = format!("xl/worksheets/sheet{idx}.xml");
        let Some(sheet_xml) = read_xml(&sheet_path) else {
            continue;
        };
        let mut rows: Vec<Vec<String>> = Vec::new();
        for row_chunk in sheet_xml.split("<row").skip(1).take(6) {
            let end = row_chunk.find("</row>").unwrap_or(row_chunk.len());
            let rbody = &row_chunk[..end];
            let mut cells: Vec<String> = Vec::new();
            for c_chunk in rbody.split("<c ").skip(1).take(32) {
                let c_end = c_chunk.find("</c>").unwrap_or(c_chunk.len());
                let c_tag_end = c_chunk.find('>').unwrap_or(c_end);
                let attrs = &c_chunk[..c_tag_end];
                let c_type = extract_xml_attr(attrs, "t").unwrap_or("");
                let inner = &c_chunk[c_tag_end..c_end];
                let val = if c_type == "inlineStr" {
                    if let Some(t_pos) = inner.find("<t") {
                        let after = &inner[t_pos..];
                        after
                            .find('>')
                            .and_then(|g| {
                                after[g + 1..]
                                    .find("</t>")
                                    .map(|e| &after[g + 1..g + 1 + e])
                            })
                            .map(decode_xml_entities)
                            .unwrap_or_default()
                    } else {
                        String::new()
                    }
                } else if let Some(v_start) = inner.find("<v>") {
                    let after = &inner[v_start + 3..];
                    let raw = after.find("</v>").map(|e| &after[..e]).unwrap_or("");
                    if c_type == "s" {
                        raw.parse::<usize>()
                            .ok()
                            .and_then(|si| shared_strings.get(si))
                            .cloned()
                            .unwrap_or_default()
                    } else {
                        decode_xml_entities(raw)
                    }
                } else {
                    String::new()
                };
                cells.push(val);
            }
            if !cells.is_empty() {
                rows.push(cells);
            }
        }
        let name = sheet_names
            .get(idx - 1)
            .cloned()
            .unwrap_or_else(|| format!("Hoja {idx}"));
        let headers = rows.first().cloned().unwrap_or_default();
        let data_rows: Vec<Vec<String>> = rows.into_iter().skip(1).take(5).collect();
        sheets_out.push(json!({
            "name": name,
            "headers": headers,
            "rows": data_rows,
        }));
    }

    Ok(json!({
        "sheet_count": sheets_out.len(),
        "sheets": sheets_out,
    }))
}

/// Fase 5 #232: Tracks per-folder write timestamps in a 60-second sliding window and alerts on bursts (> `max_per_min`).
pub fn record_folder_write_and_check_burst(
    module_id: &str,
    profile_id: &str,
    folder_id: &str,
    max_per_min: usize,
) -> bool {
    use std::sync::OnceLock;
    static TRACKER: OnceLock<Mutex<HashMap<String, Vec<Instant>>>> = OnceLock::new();
    let map = TRACKER.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    let key = format!("{module_id}::{profile_id}::{folder_id}");
    let now = Instant::now();
    let window = Duration::from_secs(60);
    let list = guard.entry(key).or_default();
    list.retain(|t| now.duration_since(*t) <= window);
    list.push(now);
    list.len() > max_per_min
}

/// Fase 5 #233: Computes SHA-256 checksum of a private file in `profiles/<id>/files/` for "Mis datos".
pub fn compute_private_file_sha256_for_profile(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    key: &str,
) -> HostResult<Value> {
    use sha2::{Digest, Sha256};
    let bytes = read_private_file_for_profile(paths, module_id, profile_id, key)?;
    let hash = hex::encode(Sha256::digest(&bytes));
    Ok(json!({
        "key": key,
        "sha256": hash,
        "size_bytes": bytes.len(),
    }))
}

/// Fase 5 #235: Bounded `.zip` internal structure preview (lists up to 500 entries and flags traversal).
pub fn parse_zip_preview(bytes: &[u8]) -> HostResult<Value> {
    use std::io::Cursor;
    use zip::ZipArchive;

    let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| {
        HostError::invalid_params("El archivo .zip no es un contenedor ZIP válido.")
    })?;
    let total_entries = archive.len();
    let max_preview = total_entries.min(500);
    let mut entries = Vec::with_capacity(max_preview);
    let mut total_uncompressed = 0u64;
    let mut suspicious_paths = 0usize;

    for i in 0..max_preview {
        let entry = archive
            .by_index(i)
            .map_err(|_| HostError::backend("Error al inspeccionar entrada de .zip."))?;
        let name = entry.name().to_string();
        let is_suspicious = name.starts_with('/') || name.contains("..") || name.contains('\\');
        if is_suspicious {
            suspicious_paths += 1;
        }
        total_uncompressed = total_uncompressed.saturating_add(entry.size());
        entries.push(json!({
            "name": name,
            "is_dir": entry.is_dir(),
            "compressed_bytes": entry.compressed_size(),
            "uncompressed_bytes": entry.size(),
            "suspicious": is_suspicious,
        }));
    }

    Ok(json!({
        "entry_count": total_entries,
        "truncated": total_entries > max_preview,
        "total_uncompressed_bytes": total_uncompressed,
        "suspicious_paths": suspicious_paths,
        "entries": entries,
    }))
}

/// Fase 2 #82: Deletes multiple private files in a single batch operation.
pub fn delete_private_files_batch_for_profile(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    keys: &[String],
) -> HostResult<usize> {
    let mut deleted = 0usize;
    for key in keys {
        if delete_private_file_for_profile(paths, module_id, profile_id, key)? {
            deleted += 1;
        }
    }
    Ok(deleted)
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
        ".svg" => "image/svg+xml",
        _ => "application/octet-stream",
    }
}

fn validate_private_key(key: &str) -> HostResult<PathBuf> {
    if key.is_empty() || key.len() > 128 || key.contains('\\') || key.starts_with('/') {
        return Err(HostError::invalid_params(
            "Clave de archivo privado inválida.",
        ));
    }
    let mut out = PathBuf::new();
    for c in Path::new(key).components() {
        match c {
            Component::Normal(s) => {
                let st = s.to_string_lossy();
                if !st
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
                {
                    return Err(HostError::invalid_params(
                        "La clave de archivo privado solo admite [A-Za-z0-9._-/].",
                    ));
                }
                out.push(s);
            }
            _ => {
                return Err(HostError::permission_denied(
                    "Ruta de archivo privado prohibida ('..').",
                ));
            }
        }
    }
    if out.as_os_str().is_empty() {
        return Err(HostError::invalid_params("Clave de archivo privado vacía."));
    }
    Ok(out)
}

fn dir_size_bytes(dir: &Path) -> u64 {
    let mut total = 0u64;
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if let Ok(m) = fs::symlink_metadata(&p) {
            if m.is_file() {
                total = total.saturating_add(m.len());
            } else if m.is_dir() {
                total = total.saturating_add(dir_size_bytes(&p));
            }
        }
    }
    total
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
struct PickSaveParams {
    suggested_name: String,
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
struct WriteHandleOnlyParams {
    write_handle: String,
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

#[derive(Debug, Deserialize)]
struct ReadBytesParams {
    file_handle: String,
    #[serde(default)]
    offset: u64,
    #[serde(default)]
    length: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct WriteTextParams {
    write_handle: String,
    text: String,
    #[serde(default)]
    offset: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct WriteBytesParams {
    write_handle: String,
    data_base64: String,
    #[serde(default)]
    offset: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct PrivatePutParams {
    key: String,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    data_base64: Option<String>,
}

#[derive(Debug, Deserialize)]
struct PrivateGetParams {
    key: String,
    #[serde(default)]
    as_text: bool,
}

#[derive(Debug, Deserialize)]
struct PrivateKeyParams {
    key: String,
}

#[derive(Debug, Deserialize)]
struct CopyToAssetParams {
    file_handle: String,
    asset_slot: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersistentFolderRecord {
    pub folder_id: String,
    pub root_path: String,
    pub display_name: String,
    pub read_only: bool,
    #[serde(default)]
    pub bookmark_token: Option<String>,
    pub granted_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct FoldersStoreFile {
    folders: Vec<PersistentFolderRecord>,
}

impl FoldersStoreFile {
    fn load(path: &Path) -> Self {
        fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    fn save(&self, path: &Path) -> HostResult<()> {
        let bytes = serde_json::to_vec_pretty(self)
            .map_err(|_| HostError::backend("No se pudo guardar folders.json."))?;
        write_file_atomic(path, &bytes)
    }
}

/// Fase 6 #285: Allows the user to toggle a granted persistent folder into read-only mode
/// from App Settings even if the module manifest requests write access.
pub fn set_persistent_folder_readonly(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    folder_id: &str,
    read_only: bool,
) -> HostResult<PersistentFolderRecord> {
    let store_path = paths.profile_folders_path(module_id, profile_id);
    let mut st = FoldersStoreFile::load(&store_path);
    let rec = st
        .folders
        .iter_mut()
        .find(|f| f.folder_id == folder_id)
        .ok_or_else(|| HostError::not_found("Carpeta persistente no encontrada."))?;
    rec.read_only = read_only;
    let updated = rec.clone();
    st.save(&store_path)?;
    Ok(updated)
}

#[derive(Debug, Deserialize)]
struct PickFolderParams {
    #[serde(default)]
    title: Option<String>,
}

#[derive(Debug, Deserialize)]
struct FolderListParams {
    folder_id: String,
    #[serde(default)]
    subpath: Option<String>,
}

#[derive(Debug, Deserialize)]
struct FolderReadTextParams {
    folder_id: String,
    rel_path: String,
    #[serde(default)]
    offset: u64,
    #[serde(default)]
    max_bytes: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct FolderWriteTextParams {
    folder_id: String,
    rel_path: String,
    text: String,
}

#[derive(Debug, Deserialize)]
struct FolderIdParams {
    folder_id: String,
}

/// Resolves a relative path inside a persistent folder while rejecting `..`, symlinks at every
/// path segment (mitigating TOCTOU races alongside `O_NOFOLLOW`), and escapes outside `canon_root`.
fn resolve_confined_folder_path(
    root: &Path,
    rel: &str,
    must_exist: bool,
) -> HostResult<(PathBuf, PathBuf)> {
    let canon_root = fs::canonicalize(root)
        .map_err(|_| HostError::not_found("La carpeta persistente ya no está accesible."))?;
    let trimmed = rel.trim_start_matches('/');
    if trimmed.contains('\\') {
        return Err(HostError::permission_denied(
            "Ruta relativa inválida dentro de la carpeta persistente.",
        ));
    }

    let mut cur = canon_root.clone();
    for comp in Path::new(trimmed).components() {
        match comp {
            Component::Normal(seg) => {
                cur.push(seg);
                if let Ok(meta) = fs::symlink_metadata(&cur) {
                    if meta.file_type().is_symlink() {
                        return Err(HostError::new(
                            E_FILE_TYPE_NOT_ALLOWED,
                            "Se rechazan enlaces simbólicos dentro de carpetas persistentes.",
                            false,
                        ));
                    }
                } else if must_exist {
                    return Err(HostError::not_found(
                        "El archivo o subdirectorio solicitado no existe.",
                    ));
                }
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(HostError::permission_denied(
                    "Acceso fuera de la carpeta persistente bloqueado ('..').",
                ));
            }
        }
    }

    if must_exist {
        let canon_target = fs::canonicalize(&cur)
            .map_err(|_| HostError::not_found("No se pudo resolver el archivo solicitado."))?;
        if !canon_target.starts_with(&canon_root) {
            return Err(HostError::permission_denied(
                "Escape de carpeta persistente bloqueado.",
            ));
        }
        Ok((canon_root, canon_target))
    } else {
        if let Some(parent) = cur.parent() {
            if parent.exists() {
                let canon_parent = fs::canonicalize(parent).map_err(|_| {
                    HostError::permission_denied("Directorio padre inválido en carpeta.")
                })?;
                if !canon_parent.starts_with(&canon_root) {
                    return Err(HostError::permission_denied(
                        "Escape de carpeta persistente bloqueado.",
                    ));
                }
            }
        }
        Ok((canon_root, cur))
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn dispatch(
    paths: AppPaths,
    module_id: String,
    profile_id: String,
    scope: Option<FilesScope>,
    folders_scope: Option<FoldersScope>,
    store: Arc<FileHandleStore>,
    dialogs: Arc<dyn DialogProvider>,
    ui_sink: Arc<dyn UiEventSink>,
    method: &str,
    params: Value,
) -> HostResult<Value> {
    let method = method.to_string();
    store.sweep_expired_write_handles(ui_sink.as_ref());

    // Persistent folder methods (`folder_id` — Phase 3)
    if matches!(
        method.as_str(),
        "pick_folder"
            | "folder_list_granted"
            | "folder_list"
            | "folder_read_text"
            | "folder_write_text"
            | "folder_revoke"
    ) {
        let fscope = folders_scope.ok_or_else(|| {
            HostError::permission_denied("El módulo no tiene permisos [permissions.folders].")
        })?;
        return tokio::task::spawn_blocking(move || {
            let store_path = paths.profile_folders_path(&module_id, &profile_id);
            match method.as_str() {
                "pick_folder" => {
                    let p: PickFolderParams = serde_json::from_value(params).map_err(|_| {
                        HostError::invalid_params("Parámetros inválidos para files.pick_folder.")
                    })?;
                    let mut st = FoldersStoreFile::load(&store_path);
                    if st.folders.len() >= fscope.max_folders as usize {
                        return Err(HostError::quota_exceeded(format!(
                            "Se alcanzó el máximo de {} carpetas persistentes para esta aplicación.",
                            fscope.max_folders
                        )));
                    }
                    let Some(picked) = dialogs.pick_folder(p.title.as_deref())? else {
                        return Ok(json!({ "cancelled": true, "folder_id": Value::Null }));
                    };
                    let canon = fs::canonicalize(&picked).map_err(|_| {
                        HostError::not_found("La carpeta seleccionada no es accesible.")
                    })?;
                    if !canon.is_dir() {
                        return Err(HostError::invalid_params(
                            "La ruta seleccionada no es un directorio.",
                        ));
                    }
                    let display_name = canon
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("carpeta")
                        .to_string();
                    let mut rand_bytes = [0u8; 12];
                    rand::thread_rng().fill_bytes(&mut rand_bytes);
                    let folder_id = format!("fld_{}", hex::encode(rand_bytes));
                    let rec = PersistentFolderRecord {
                        folder_id: folder_id.clone(),
                        root_path: canon.to_string_lossy().to_string(),
                        display_name: display_name.clone(),
                        read_only: fscope.read_only,
                        bookmark_token: None,
                        granted_at: chrono::Utc::now().to_rfc3339(),
                    };
                    st.folders.push(rec);
                    st.save(&store_path)?;
                    Ok(json!({
                        "cancelled": false,
                        "folder_id": folder_id,
                        "display_name": display_name,
                        "read_only": fscope.read_only,
                    }))
                }
                "folder_list_granted" => {
                    let st = FoldersStoreFile::load(&store_path);
                    let items: Vec<Value> = st
                        .folders
                        .iter()
                        .map(|f| {
                            json!({
                                "folder_id": f.folder_id,
                                "display_name": f.display_name,
                                "read_only": f.read_only,
                                "granted_at": f.granted_at,
                            })
                        })
                        .collect();
                    Ok(json!({ "folders": items }))
                }
                "folder_list" => {
                    let p: FolderListParams = serde_json::from_value(params).map_err(|_| {
                        HostError::invalid_params("Parámetros inválidos para files.folder_list.")
                    })?;
                    let st = FoldersStoreFile::load(&store_path);
                    let rec = st
                        .folders
                        .iter()
                        .find(|f| f.folder_id == p.folder_id)
                        .ok_or_else(|| HostError::not_found("folder_id desconocido o revocado."))?;
                    let root = PathBuf::from(&rec.root_path);
                    let (_canon_root, target_dir) =
                        resolve_confined_folder_path(&root, p.subpath.as_deref().unwrap_or(""), true)?;
                    if !target_dir.is_dir() {
                        return Err(HostError::invalid_params("La ruta indicada no es una carpeta."));
                    }
                    let mut entries_out = Vec::new();
                    for entry in fs::read_dir(&target_dir)
                        .map_err(|_| HostError::backend("No se pudo listar la carpeta."))?
                        .flatten()
                    {
                        let ep = entry.path();
                        let Ok(meta) = fs::symlink_metadata(&ep) else {
                            continue;
                        };
                        if meta.file_type().is_symlink() {
                            continue;
                        }
                        let name = entry.file_name().to_string_lossy().to_string();
                        if meta.is_dir() {
                            entries_out.push(json!({
                                "name": name,
                                "kind": "dir",
                                "size_bytes": 0,
                            }));
                        } else if meta.is_file() {
                            let ext = ep
                                .extension()
                                .and_then(|e| e.to_str())
                                .map(|e| format!(".{}", e.to_ascii_lowercase()))
                                .unwrap_or_default();
                            if !fscope.read_extensions.is_empty()
                                && !fscope.read_extensions.contains(&ext)
                            {
                                continue;
                            }
                            entries_out.push(json!({
                                "name": name,
                                "kind": "file",
                                "extension": ext,
                                "size_bytes": meta.len(),
                            }));
                        }
                    }
                    Ok(json!({ "entries": entries_out }))
                }
                "folder_read_text" => {
                    let p: FolderReadTextParams = serde_json::from_value(params).map_err(|_| {
                        HostError::invalid_params(
                            "Parámetros inválidos para files.folder_read_text.",
                        )
                    })?;
                    let st = FoldersStoreFile::load(&store_path);
                    let rec = st
                        .folders
                        .iter()
                        .find(|f| f.folder_id == p.folder_id)
                        .ok_or_else(|| HostError::not_found("folder_id desconocido o revocado."))?;
                    let root = PathBuf::from(&rec.root_path);
                    let (_canon_root, file_path) =
                        resolve_confined_folder_path(&root, &p.rel_path, true)?;
                    let ext = file_path
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|e| format!(".{}", e.to_ascii_lowercase()))
                        .unwrap_or_default();
                    if !fscope.read_extensions.is_empty() && !fscope.read_extensions.contains(&ext) {
                        return Err(HostError::new(
                            E_FILE_TYPE_NOT_ALLOWED,
                            format!("Extensión '{ext}' no permitida en [permissions.folders]."),
                            false,
                        ));
                    }
                    let meta = fs::symlink_metadata(&file_path)
                        .map_err(|_| HostError::not_found("El archivo no existe."))?;
                    if meta.file_type().is_symlink() || !meta.is_file() {
                        return Err(HostError::new(
                            E_FILE_TYPE_NOT_ALLOWED,
                            "Enlaces simbólicos y archivos especiales prohibidos.",
                            false,
                        ));
                    }
                    let max_file = (fscope.max_file_size_mb as u64) * 1024 * 1024;
                    if meta.len() > max_file {
                        return Err(HostError::quota_exceeded(
                            "El archivo supera el límite de tamaño de [permissions.folders].",
                        ));
                    }
                    validate_file_signature(&file_path, &ext)?;
                    let cap = p
                        .max_bytes
                        .unwrap_or(MAX_READ_TEXT_BYTES)
                        .clamp(4, MAX_READ_TEXT_BYTES);
                    let mut f = open_nofollow(&file_path)
                        .map_err(|_| HostError::backend("No se pudo abrir el archivo con O_NOFOLLOW."))?;
                    f.seek(SeekFrom::Start(p.offset))
                        .map_err(|_| HostError::backend("Error al posicionar offset."))?;
                    let mut buf = vec![0u8; cap];
                    let mut read_total = 0usize;
                    while read_total < cap {
                        let n = f
                            .read(&mut buf[read_total..])
                            .map_err(|_| HostError::backend("Error al leer archivo."))?;
                        if n == 0 {
                            break;
                        }
                        read_total += n;
                    }
                    buf.truncate(read_total);
                    let valid_len = utf8_valid_prefix_len(&buf)?;
                    let next_offset = p.offset + valid_len as u64;
                    let text = String::from_utf8(buf[..valid_len].to_vec())
                        .map_err(|_| HostError::backend("Error interno UTF-8."))?;
                    Ok(json!({
                        "text": text,
                        "truncated": next_offset < meta.len(),
                        "next_offset": next_offset,
                    }))
                }
                "folder_write_text" => {
                    let p: FolderWriteTextParams = serde_json::from_value(params).map_err(|_| {
                        HostError::invalid_params(
                            "Parámetros inválidos para files.folder_write_text.",
                        )
                    })?;
                    let st = FoldersStoreFile::load(&store_path);
                    let rec = st
                        .folders
                        .iter()
                        .find(|f| f.folder_id == p.folder_id)
                        .ok_or_else(|| HostError::not_found("folder_id desconocido o revocado."))?;
                    if fscope.read_only || rec.read_only {
                        return Err(HostError::permission_denied(
                            "La carpeta persistente está autorizada en modo solo lectura.",
                        ));
                    }
                    let root = PathBuf::from(&rec.root_path);
                    let (_canon_root, dest_path) =
                        resolve_confined_folder_path(&root, &p.rel_path, false)?;
                    let ext = dest_path
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|e| format!(".{}", e.to_ascii_lowercase()))
                        .unwrap_or_default();
                    if !fscope.write_extensions.contains(&ext) {
                        return Err(HostError::new(
                            E_FILE_TYPE_NOT_ALLOWED,
                            format!("La extensión '{ext}' no está permitida en folders.write_extensions."),
                            false,
                        ));
                    }
                    let max_file = (fscope.max_file_size_mb as u64) * 1024 * 1024;
                    if (p.text.len() as u64) > max_file {
                        return Err(HostError::quota_exceeded(
                            "El contenido supera max_file_size_mb de la carpeta.",
                        ));
                    }
                    // Fase 5 #231: Track overwrite explicitly and notify UI
                    let overwrote = dest_path.exists();
                    write_file_atomic(&dest_path, p.text.as_bytes())?;
                    if overwrote {
                        ui_sink.emit_notify(
                            &module_id,
                            "info",
                            &format!(
                                "Se sobrescribió '{}' dentro de la carpeta '{}'.",
                                p.rel_path, rec.display_name
                            ),
                        );
                    }
                    // Fase 5 #232: Mass-write rate alert (> 50 files/min per persistent folder)
                    let mass_write_alert = record_folder_write_and_check_burst(
                        &module_id,
                        &profile_id,
                        &p.folder_id,
                        50,
                    );
                    if mass_write_alert {
                        ui_sink.emit_notify(
                            &module_id,
                            "warning",
                            &format!(
                                "Alerta de escritura masiva: se escribieron más de 50 archivos en 1 minuto en '{}'.",
                                rec.display_name
                            ),
                        );
                    }
                    Ok(json!({
                        "written_bytes": p.text.len(),
                        "overwrote": overwrote,
                        "mass_write_alert": mass_write_alert,
                    }))
                }
                "folder_revoke" => {
                    let p: FolderIdParams = serde_json::from_value(params).map_err(|_| {
                        HostError::invalid_params("Parámetros inválidos para files.folder_revoke.")
                    })?;
                    let mut st = FoldersStoreFile::load(&store_path);
                    let before = st.folders.len();
                    st.folders.retain(|f| f.folder_id != p.folder_id);
                    st.save(&store_path)?;
                    Ok(json!({ "revoked": st.folders.len() < before }))
                }
                _ => unreachable!(),
            }
        })
        .await
        .map_err(|_| HostError::backend("Error en hilo de carpetas persistentes."))?;
    }

    let scope = scope.ok_or_else(|| {
        HostError::permission_denied("El módulo no tiene permisos [permissions.files].")
    })?;

    tokio::task::spawn_blocking(move || match method.as_str() {
        "pick_open" => {
            let p: PickOpenParams = serde_json::from_value(params).map_err(|_| {
                HostError::invalid_params("Parámetros inválidos para files.pick_open.")
            })?;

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
            let Some(file_paths) = picked else {
                return Ok(json!({ "cancelled": true, "files": [] }));
            };

            let mut files = Vec::with_capacity(file_paths.len());
            for path in file_paths {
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
        "pick_save" => {
            let p: PickSaveParams = serde_json::from_value(params).map_err(|_| {
                HostError::invalid_params("Parámetros inválidos para files.pick_save.")
            })?;
            if scope.write_extensions.is_empty() {
                return Err(HostError::permission_denied(
                    "El módulo no tiene extensiones habilitadas en [permissions.files].write_extensions.",
                ));
            }
            let allowed_exts: Vec<String> = match p.extensions {
                Some(req) => {
                    let mut filtered = Vec::new();
                    for e in req {
                        let norm = e.to_ascii_lowercase();
                        if !scope.write_extensions.contains(&norm) {
                            return Err(HostError::permission_denied(format!(
                                "La extensión '{norm}' no está autorizada en write_extensions."
                            )));
                        }
                        filtered.push(norm);
                    }
                    if filtered.is_empty() {
                        scope.write_extensions.clone()
                    } else {
                        filtered
                    }
                }
                None => scope.write_extensions.clone(),
            };

            let clean_name = sanitize_suggested_name(&p.suggested_name, "archivo.txt");
            let picked = dialogs.pick_save(p.title.as_deref(), &clean_name, &allowed_exts)?;
            let Some(dest_path) = picked else {
                return Ok(json!({ "cancelled": true, "write_handle": Value::Null }));
            };
            let ext = dest_path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| format!(".{}", e.to_ascii_lowercase()))
                .unwrap_or_default();
            if !allowed_exts.contains(&ext) {
                return Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    format!("La extensión destino '{ext}' no está permitida."),
                    false,
                ));
            }

            let scope_max = (scope.max_file_size_mb as u64) * 1024 * 1024;
            let effective_max = p.max_bytes.map(|b| b.min(scope_max)).unwrap_or(scope_max);
            let display_name = dest_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("archivo")
                .to_string();
            let wh = store.register_write_handle(
                &paths,
                &module_id,
                &profile_id,
                dest_path,
                effective_max,
            )?;
            Ok(json!({
                "cancelled": false,
                "write_handle": wh,
                "display_name": display_name,
                "extension": ext,
            }))
        }
        "write_text" => {
            let p: WriteTextParams = serde_json::from_value(params).map_err(|_| {
                HostError::invalid_params("Parámetros inválidos para files.write_text.")
            })?;
            let (total, max_bytes) = store.write_to_handle(
                &module_id,
                &profile_id,
                &p.write_handle,
                p.offset,
                p.text.as_bytes(),
            )?;
            if max_bytes > 0 && total > 64 * 1024 {
                ui_sink.emit_progress(
                    &module_id,
                    (total as f64 / max_bytes as f64).min(0.99),
                    &format!("Escribiendo archivo ({:.1} KB)…", total as f64 / 1024.0),
                );
            }
            Ok(json!({ "written_bytes": p.text.len(), "total_bytes": total }))
        }
        "write_bytes" => {
            let p: WriteBytesParams = serde_json::from_value(params).map_err(|_| {
                HostError::invalid_params("Parámetros inválidos para files.write_bytes.")
            })?;
            let bytes = B64
                .decode(&p.data_base64)
                .map_err(|_| HostError::invalid_params("data_base64 inválido."))?;
            let (total, max_bytes) = store.write_to_handle(
                &module_id,
                &profile_id,
                &p.write_handle,
                p.offset,
                &bytes,
            )?;
            if max_bytes > 0 && total > 64 * 1024 {
                ui_sink.emit_progress(
                    &module_id,
                    (total as f64 / max_bytes as f64).min(0.99),
                    &format!("Escribiendo archivo ({:.1} KB)…", total as f64 / 1024.0),
                );
            }
            Ok(json!({ "written_bytes": bytes.len(), "total_bytes": total }))
        }
        "commit_save" => {
            let p: WriteHandleOnlyParams = serde_json::from_value(params).map_err(|_| {
                HostError::invalid_params("Parámetros inválidos para files.commit_save.")
            })?;
            let (size, dest_path) =
                store.commit_write_handle(&module_id, &profile_id, &p.write_handle)?;
            ui_sink.emit_file_exported(&module_id, "Archivo guardado", &dest_path);
            Ok(json!({ "committed": true, "size_bytes": size }))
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
            let p: ReadTextParams = serde_json::from_value(params).map_err(|_| {
                HostError::invalid_params("Parámetros inválidos para files.read_text.")
            })?;
            let enc_mode = p
                .encoding
                .as_deref()
                .unwrap_or("auto")
                .to_ascii_lowercase();
            if !matches!(
                enc_mode.as_str(),
                "utf-8" | "utf8" | "auto" | "windows-1252" | "cp1252" | "latin1" | "latin-1"
            ) {
                return Err(HostError::invalid_params(
                    "read_text admite encoding = 'utf-8', 'auto', 'windows-1252' o 'latin1'.",
                ));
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
                    "detected_encoding": "utf-8",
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

            let force_cp1252 = matches!(enc_mode.as_str(), "windows-1252" | "cp1252" | "latin1" | "latin-1");
            let force_utf16le = matches!(enc_mode.as_str(), "utf-16le" | "utf16le");
            let force_utf16be = matches!(enc_mode.as_str(), "utf-16be" | "utf16be");
            let (text, next_offset, detected_encoding) = if force_cp1252 {
                (
                    decode_windows_1252(&buf),
                    p.offset + (buf.len() as u64),
                    "windows-1252",
                )
            } else if force_utf16le {
                let even = buf.len() - (buf.len() % 2);
                let body = buf[..even].strip_prefix(&[0xFF, 0xFE]).unwrap_or(&buf[..even]);
                let u16s: Vec<u16> = body
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|&c| u16::from_le_bytes(c))
                    .collect();
                (
                    String::from_utf16_lossy(&u16s),
                    p.offset + (even as u64),
                    "utf-16le",
                )
            } else if force_utf16be {
                let even = buf.len() - (buf.len() % 2);
                let body = buf[..even].strip_prefix(&[0xFE, 0xFF]).unwrap_or(&buf[..even]);
                let u16s: Vec<u16> = body
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|&c| u16::from_be_bytes(c))
                    .collect();
                (
                    String::from_utf16_lossy(&u16s),
                    p.offset + (even as u64),
                    "utf-16be",
                )
            } else if enc_mode == "auto"
                && entry.extension == ".csv"
                && (buf.starts_with(&[0xFF, 0xFE]) || buf.starts_with(&[0xFE, 0xFF]))
            {
                let even = buf.len() - (buf.len() % 2);
                let (decoded, enc) = decode_text_bytes_auto(&buf[..even]);
                (decoded, p.offset + (even as u64), enc)
            } else {
                match utf8_valid_prefix_len(&buf) {
                    Ok(valid_len) => {
                        let s = String::from_utf8(buf[..valid_len].to_vec())
                            .map_err(|_| HostError::backend("Error interno UTF-8."))?;
                        (s, p.offset + (valid_len as u64), "utf-8")
                    }
                    Err(e) => {
                        if enc_mode == "auto" && entry.extension == ".csv" {
                            let (decoded, enc) = decode_text_bytes_auto(&buf);
                            (decoded, p.offset + (buf.len() as u64), enc)
                        } else {
                            return Err(e);
                        }
                    }
                }
            };
            let truncated = next_offset < entry.size_bytes;

            Ok(json!({
                "text": text,
                "truncated": truncated,
                "next_offset": next_offset,
                "detected_encoding": detected_encoding,
            }))
        }
        "preview_csv" => {
            #[derive(Deserialize)]
            struct PreviewCsvParams {
                file_handle: String,
                #[serde(default)]
                max_rows: Option<usize>,
            }
            let p: PreviewCsvParams = serde_json::from_value(params).map_err(|_| {
                HostError::invalid_params("Parámetros inválidos para files.preview_csv.")
            })?;
            let entry = store.get_and_renew(&module_id, &profile_id, &p.file_handle)?;
            let mut f = open_nofollow(&entry.path)
                .map_err(|_| HostError::backend("No se pudo abrir el archivo CSV/TSV."))?;
            let max_rows = p.max_rows.unwrap_or(5).clamp(1, 50);
            let buf_cap = if max_rows > 10 { 64 * 1024 } else { 16 * 1024 };
            let mut buf = vec![0u8; buf_cap];
            let n = f
                .read(&mut buf)
                .map_err(|_| HostError::backend("No se pudo leer vista previa CSV/TSV."))?;
            buf.truncate(n);
            let (text, detected_encoding) = decode_text_bytes_auto(&buf);
            let prefer_tsv = entry.extension.eq_ignore_ascii_case(".tsv");
            let (delimiter, headers, rows) =
                parse_csv_preview_with_limit(&text, max_rows, prefer_tsv);
            let detected_date_format = detect_csv_date_format(&rows);
            Ok(json!({
                "display_name": entry.display_name,
                "delimiter": delimiter.to_string(),
                "detected_encoding": detected_encoding,
                "detected_date_format": detected_date_format,
                "max_rows": max_rows,
                "headers": headers,
                "rows": rows,
            }))
        }
        "preview_xlsx" => {
            let p: HandleOnlyParams = serde_json::from_value(params).map_err(|_| {
                HostError::invalid_params("Parámetros inválidos para files.preview_xlsx.")
            })?;
            let entry = store.get_and_renew(&module_id, &profile_id, &p.file_handle)?;
            if entry.extension != ".xlsx" {
                return Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    "preview_xlsx requiere un archivo .xlsx.",
                    false,
                ));
            }
            let f = open_nofollow(&entry.path)
                .map_err(|_| HostError::backend("No se pudo abrir el archivo .xlsx."))?;
            let mut buf = Vec::new();
            f.take(15 * 1024 * 1024)
                .read_to_end(&mut buf)
                .map_err(|_| HostError::backend("No se pudo leer el archivo .xlsx."))?;
            let mut preview = parse_xlsx_preview(&buf)?;
            if let Some(obj) = preview.as_object_mut() {
                obj.insert("display_name".into(), json!(entry.display_name));
            }
            Ok(preview)
        }
        "read_bytes" => {
            let p: ReadBytesParams = serde_json::from_value(params).map_err(|_| {
                HostError::invalid_params("Parámetros inválidos para files.read_bytes.")
            })?;
            let len = p.length.unwrap_or(MAX_READ_BYTES_CHUNK);
            let (bytes, next_offset, eof) =
                store.read_bytes_raw(&module_id, &profile_id, &p.file_handle, p.offset, len)?;
            Ok(json!({
                "data_base64": B64.encode(&bytes),
                "bytes_read": bytes.len(),
                "next_offset": next_offset,
                "eof": eof,
            }))
        }
        "private_put" => {
            if scope.private_storage_mb == 0 {
                return Err(HostError::permission_denied(
                    "El módulo no tiene cuota private_storage_mb en [permissions.files].",
                ));
            }
            let p: PrivatePutParams = serde_json::from_value(params).map_err(|_| {
                HostError::invalid_params("Parámetros inválidos para files.private_put.")
            })?;
            let rel = validate_private_key(&p.key)?;
            let bytes = match (p.text, p.data_base64) {
                (Some(t), None) => t.into_bytes(),
                (None, Some(b64)) => B64
                    .decode(b64)
                    .map_err(|_| HostError::invalid_params("data_base64 inválido."))?,
                _ => {
                    return Err(HostError::invalid_params(
                        "Enviá 'text' o 'data_base64' (no ambos) en files.private_put.",
                    ))
                }
            };
            let base = paths.profile_files_dir(&module_id, &profile_id);
            fs::create_dir_all(&base)
                .map_err(|_| HostError::backend("No se pudo crear directorio privado de archivos."))?;
            let target = base.join(&rel);
            let existing_len = fs::metadata(&target).map(|m| m.len()).unwrap_or(0);
            let current_total = dir_size_bytes(&base).saturating_sub(existing_len);
            let quota_bytes = (scope.private_storage_mb as u64) * 1024 * 1024;
            if current_total + (bytes.len() as u64) > quota_bytes {
                return Err(HostError::quota_exceeded(format!(
                    "El almacenamiento privado superó el límite de {} MB.",
                    scope.private_storage_mb
                )));
            }
            write_file_atomic(&target, &bytes)?;
            Ok(json!({ "stored": true, "key": p.key, "size_bytes": bytes.len() }))
        }
        "private_get" => {
            if scope.private_storage_mb == 0 {
                return Err(HostError::permission_denied(
                    "El módulo no tiene cuota private_storage_mb en [permissions.files].",
                ));
            }
            let p: PrivateGetParams = serde_json::from_value(params).map_err(|_| {
                HostError::invalid_params("Parámetros inválidos para files.private_get.")
            })?;
            let rel = validate_private_key(&p.key)?;
            let base = paths.profile_files_dir(&module_id, &profile_id);
            let target = base.join(&rel);
            if !target.is_file() {
                return Err(HostError::not_found(format!(
                    "El archivo privado '{}' no existe.",
                    p.key
                )));
            }
            let bytes = fs::read(&target)
                .map_err(|_| HostError::backend("No se pudo leer el archivo privado."))?;
            if bytes.len() > MAX_READ_BYTES_CHUNK {
                return Err(HostError::quota_exceeded(
                    "El archivo privado supera los 2 MB por lectura.",
                ));
            }
            if p.as_text {
                let text = String::from_utf8(bytes)
                    .map_err(|_| HostError::invalid_params("El archivo no es UTF-8 válido."))?;
                Ok(json!({ "key": p.key, "text": text }))
            } else {
                Ok(json!({
                    "key": p.key,
                    "data_base64": B64.encode(&bytes),
                    "size_bytes": bytes.len(),
                }))
            }
        }
        "private_delete" => {
            if scope.private_storage_mb == 0 {
                return Err(HostError::permission_denied(
                    "El módulo no tiene cuota private_storage_mb en [permissions.files].",
                ));
            }
            let p: PrivateKeyParams = serde_json::from_value(params).map_err(|_| {
                HostError::invalid_params("Parámetros inválidos para files.private_delete.")
            })?;
            let rel = validate_private_key(&p.key)?;
            let target = paths.profile_files_dir(&module_id, &profile_id).join(&rel);
            if target.is_file() {
                fs::remove_file(&target)
                    .map_err(|_| HostError::backend("No se pudo eliminar el archivo privado."))?;
                Ok(json!({ "deleted": true }))
            } else {
                Ok(json!({ "deleted": false }))
            }
        }
        "copy_to_profile_asset" => {
            let p: CopyToAssetParams = serde_json::from_value(params).map_err(|_| {
                HostError::invalid_params("Parámetros inválidos para files.copy_to_profile_asset.")
            })?;
            if p.asset_slot.is_empty()
                || p.asset_slot.len() > 32
                || !p
                    .asset_slot
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
            {
                return Err(HostError::invalid_params(
                    "asset_slot debe cumplir [a-z0-9_-]{1,32}.",
                ));
            }
            let entry = store.get_and_renew(&module_id, &profile_id, &p.file_handle)?;
            if !matches!(entry.extension.as_str(), ".png" | ".jpg" | ".jpeg" | ".svg") {
                return Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    "copy_to_profile_asset solo admite .png, .jpg, .jpeg o .svg.",
                    false,
                ));
            }
            if entry.size_bytes > MAX_ASSET_BYTES {
                return Err(HostError::quota_exceeded(
                    "El asset de perfil supera el límite de 2 MB.",
                ));
            }
            let mut raw = Vec::new();
            open_nofollow(&entry.path)
                .map_err(|_| HostError::backend("No se pudo abrir el archivo origen."))?
                .read_to_end(&mut raw)
                .map_err(|_| HostError::backend("No se pudo leer el archivo origen."))?;

            let out_bytes = if entry.extension == ".svg" {
                let s = String::from_utf8(raw).map_err(|_| {
                    HostError::new(E_FILE_TYPE_NOT_ALLOWED, "SVG no es UTF-8 válido.", false)
                })?;
                sanitize_svg_allowlist(&s)?.into_bytes()
            } else {
                raw
            };

            let assets_dir = paths.profile_assets_dir(&module_id, &profile_id);
            fs::create_dir_all(&assets_dir)
                .map_err(|_| HostError::backend("No se pudo crear directorio de assets."))?;
            // Clean previous extensions for the same slot
            for ext in [".png", ".jpg", ".jpeg", ".svg"] {
                let old = assets_dir.join(format!("{}{ext}", p.asset_slot));
                if old.is_file() {
                    let _ = fs::remove_file(old);
                }
            }
            let file_name = format!("{}{}", p.asset_slot, entry.extension);
            write_file_atomic(&assets_dir.join(&file_name), &out_bytes)?;
            Ok(json!({
                "copied": true,
                "asset_slot": p.asset_slot,
                "file_name": file_name,
                "size_bytes": out_bytes.len(),
            }))
        }
        "preview_zip" => {
            // Fase 5 #235: Bounded .zip internal listing preview
            let p: HandleOnlyParams = serde_json::from_value(params).map_err(|_| {
                HostError::invalid_params("Parámetros inválidos para files.preview_zip.")
            })?;
            let entry = store.get_and_renew(&module_id, &profile_id, &p.file_handle)?;
            if entry.extension != ".zip" {
                return Err(HostError::new(
                    E_FILE_TYPE_NOT_ALLOWED,
                    "preview_zip requiere un archivo .zip.",
                    false,
                ));
            }
            let f = open_nofollow(&entry.path)
                .map_err(|_| HostError::backend("No se pudo abrir el archivo .zip."))?;
            let mut buf = Vec::new();
            f.take(25 * 1024 * 1024)
                .read_to_end(&mut buf)
                .map_err(|_| HostError::backend("No se pudo leer el archivo .zip."))?;
            let mut preview = parse_zip_preview(&buf)?;
            if let Some(obj) = preview.as_object_mut() {
                obj.insert("display_name".into(), json!(entry.display_name));
            }
            Ok(preview)
        }
        "release" => {
            let p: HandleOnlyParams = serde_json::from_value(params).map_err(|_| {
                HostError::invalid_params("Parámetros inválidos para files.release.")
            })?;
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

    struct MockDialogs {
        open_path: Option<PathBuf>,
        save_path: Option<PathBuf>,
        folder_path: Option<PathBuf>,
    }
    impl DialogProvider for MockDialogs {
        fn pick_open(
            &self,
            _: Option<&str>,
            _: &[String],
            _: bool,
        ) -> HostResult<Option<Vec<PathBuf>>> {
            Ok(self.open_path.clone().map(|p| vec![p]))
        }
        fn pick_save(&self, _: Option<&str>, _: &str, _: &[String]) -> HostResult<Option<PathBuf>> {
            Ok(self.save_path.clone())
        }
        fn pick_folder(&self, _: Option<&str>) -> HostResult<Option<PathBuf>> {
            Ok(self.folder_path.clone())
        }
    }

    #[tokio::test]
    async fn reads_multibyte_utf8_across_offset_boundaries() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();
        let csv_path = dir.path().join("gastos.csv");
        fs::write(&csv_path, "café,ñandú\n").unwrap();

        let scope = FilesScope {
            read_extensions: vec![".csv".into(), ".txt".into()],
            write_extensions: vec![".csv".into()],
            max_file_size_mb: 25,
            private_storage_mb: 1,
        };
        let store = Arc::new(FileHandleStore::new());
        let dialogs = Arc::new(MockDialogs {
            open_path: Some(csv_path),
            save_path: None,
            folder_path: None,
        });

        let sink = Arc::new(crate::plugins::host::NoopUiSink);
        let picked = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            Some(scope.clone()),
            None,
            store.clone(),
            dialogs.clone(),
            sink.clone(),
            "pick_open",
            json!({}),
        )
        .await
        .unwrap();
        let fh = picked["files"][0]["file_handle"]
            .as_str()
            .unwrap()
            .to_string();

        let mut offset = 0u64;
        let mut reconstructed = String::new();
        loop {
            let chunk = dispatch(
                paths.clone(),
                "org.test.app".into(),
                "default".into(),
                Some(scope.clone()),
                None,
                store.clone(),
                dialogs.clone(),
                sink.clone(),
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

        dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            Some(scope.clone()),
            None,
            store.clone(),
            dialogs.clone(),
            sink.clone(),
            "release",
            json!({"file_handle": fh}),
        )
        .await
        .unwrap();

        let err = dispatch(
            paths,
            "org.test.app".into(),
            "default".into(),
            Some(scope),
            None,
            store,
            dialogs,
            sink,
            "stat",
            json!({"file_handle": fh}),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, E_FILE_HANDLE_EXPIRED);
    }

    #[tokio::test]
    async fn enforces_write_handle_sparse_quota_single_commit_and_private_storage() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();
        let out_csv = dir.path().join("salida.csv");

        let scope = FilesScope {
            read_extensions: vec![".csv".into(), ".svg".into()],
            write_extensions: vec![".csv".into()],
            max_file_size_mb: 1, // 1 MB cap
            private_storage_mb: 1,
        };
        let store = Arc::new(FileHandleStore::new());
        let dialogs = Arc::new(MockDialogs {
            open_path: None,
            save_path: Some(out_csv.clone()),
            folder_path: None,
        });

        let sink = Arc::new(crate::plugins::host::NoopUiSink);
        let picked = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            Some(scope.clone()),
            None,
            store.clone(),
            dialogs.clone(),
            sink.clone(),
            "pick_save",
            json!({"suggested_name": "salida.csv"}),
        )
        .await
        .unwrap();
        let wh = picked["write_handle"].as_str().unwrap().to_string();

        // Sparse-file bypass attempt (offset 5 MB > 1 MB cap) rejected
        let sparse_err = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            Some(scope.clone()),
            None,
            store.clone(),
            dialogs.clone(),
            sink.clone(),
            "write_text",
            json!({"write_handle": wh, "text": "x", "offset": 5 * 1024 * 1024}),
        )
        .await
        .unwrap_err();
        assert_eq!(sparse_err.code, crate::error::E_QUOTA_EXCEEDED);

        // Valid write + single commit
        dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            Some(scope.clone()),
            None,
            store.clone(),
            dialogs.clone(),
            sink.clone(),
            "write_text",
            json!({"write_handle": wh, "text": "a,b\n1,2\n"}),
        )
        .await
        .unwrap();
        dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            Some(scope.clone()),
            None,
            store.clone(),
            dialogs.clone(),
            sink.clone(),
            "commit_save",
            json!({"write_handle": wh}),
        )
        .await
        .unwrap();
        assert_eq!(fs::read_to_string(&out_csv).unwrap(), "a,b\n1,2\n");

        // Reusing committed handle fails
        let reuse = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            Some(scope.clone()),
            None,
            store.clone(),
            dialogs.clone(),
            sink.clone(),
            "write_text",
            json!({"write_handle": wh, "text": "more"}),
        )
        .await
        .unwrap_err();
        assert_eq!(reuse.code, E_FILE_HANDLE_EXPIRED);

        // Private storage roundtrip + quota check
        dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            Some(scope.clone()),
            None,
            store.clone(),
            dialogs.clone(),
            sink.clone(),
            "private_put",
            json!({"key": "notas/resumen.txt", "text": "hola mundo"}),
        )
        .await
        .unwrap();
        let got = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            Some(scope.clone()),
            None,
            store.clone(),
            dialogs.clone(),
            sink.clone(),
            "private_get",
            json!({"key": "notas/resumen.txt", "as_text": true}),
        )
        .await
        .unwrap();
        assert_eq!(got["text"], "hola mundo");

        // Quota exceeded (> 1 MB)
        let too_big = "a".repeat(1_200_000);
        let qerr = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            Some(scope.clone()),
            None,
            store.clone(),
            dialogs.clone(),
            sink.clone(),
            "private_put",
            json!({"key": "big.txt", "text": too_big}),
        )
        .await
        .unwrap_err();
        assert_eq!(qerr.code, crate::error::E_QUOTA_EXCEEDED);

        dispatch(
            paths,
            "org.test.app".into(),
            "default".into(),
            Some(scope),
            None,
            store,
            dialogs,
            sink,
            "private_delete",
            json!({"key": "notas/resumen.txt"}),
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn enforces_persistent_folders_containment_and_blocks_symlinks_and_traversal() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        let shared_dir = dir.path().join("workspace_docs");
        fs::create_dir_all(&shared_dir).unwrap();
        fs::write(shared_dir.join("nota.md"), "# Hola carpeta").unwrap();

        let outside_secret = dir.path().join("secret.md");
        fs::write(&outside_secret, "TOP SECRET").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside_secret, shared_dir.join("escape.md")).unwrap();

        let fscope = FoldersScope {
            read_extensions: vec![".md".into(), ".txt".into()],
            write_extensions: vec![".md".into()],
            max_file_size_mb: 5,
            max_folders: 2,
            read_only: false,
        };
        let store = Arc::new(FileHandleStore::new());
        let dialogs = Arc::new(MockDialogs {
            open_path: None,
            save_path: None,
            folder_path: Some(shared_dir.clone()),
        });

        let sink = Arc::new(crate::plugins::host::NoopUiSink);
        let picked = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            None,
            Some(fscope.clone()),
            store.clone(),
            dialogs.clone(),
            sink.clone(),
            "pick_folder",
            json!({}),
        )
        .await
        .unwrap();
        let fid = picked["folder_id"].as_str().unwrap().to_string();
        assert!(fid.starts_with("fld_"));

        let listed = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            None,
            Some(fscope.clone()),
            store.clone(),
            dialogs.clone(),
            sink.clone(),
            "folder_list",
            json!({"folder_id": fid}),
        )
        .await
        .unwrap();
        let names: Vec<&str> = listed["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, vec!["nota.md"]); // symlink excluded!

        let read = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            None,
            Some(fscope.clone()),
            store.clone(),
            dialogs.clone(),
            sink.clone(),
            "folder_read_text",
            json!({"folder_id": fid, "rel_path": "nota.md"}),
        )
        .await
        .unwrap();
        assert_eq!(read["text"], "# Hola carpeta");

        // Traversal blocked
        let trav = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            None,
            Some(fscope.clone()),
            store.clone(),
            dialogs.clone(),
            sink.clone(),
            "folder_read_text",
            json!({"folder_id": fid, "rel_path": "../secret.md"}),
        )
        .await
        .unwrap_err();
        assert_eq!(trav.code, crate::error::E_PERMISSION_DENIED);

        // Symlink escape blocked
        #[cfg(unix)]
        {
            let sym = dispatch(
                paths.clone(),
                "org.test.app".into(),
                "default".into(),
                None,
                Some(fscope.clone()),
                store.clone(),
                dialogs.clone(),
                sink.clone(),
                "folder_read_text",
                json!({"folder_id": fid, "rel_path": "escape.md"}),
            )
            .await
            .unwrap_err();
            assert_eq!(sym.code, E_FILE_TYPE_NOT_ALLOWED);
        }

        // Write + revoke
        dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            None,
            Some(fscope.clone()),
            store.clone(),
            dialogs.clone(),
            sink.clone(),
            "folder_write_text",
            json!({"folder_id": fid, "rel_path": "nuevo.md", "text": "Escrito"}),
        )
        .await
        .unwrap();
        assert_eq!(
            fs::read_to_string(shared_dir.join("nuevo.md")).unwrap(),
            "Escrito"
        );

        dispatch(
            paths,
            "org.test.app".into(),
            "default".into(),
            None,
            Some(fscope),
            store,
            dialogs,
            sink,
            "folder_revoke",
            json!({"folder_id": fid}),
        )
        .await
        .unwrap();
    }

    #[test]
    fn rejects_binary_nul_bad_png_and_unsafe_svg() {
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

        assert!(sanitize_svg_allowlist("<svg><circle cx='5' cy='5' r='4'/></svg>").is_ok());
        assert!(sanitize_svg_allowlist("<svg><script>alert(1)</script></svg>").is_err());
        assert!(sanitize_svg_allowlist("<svg onload='alert(1)'></svg>").is_err());
        assert!(sanitize_svg_allowlist("<svg><foreignObject></foreignObject></svg>").is_err());
        assert!(sanitize_svg_allowlist("<!DOCTYPE svg><svg></svg>").is_err());

        // QoL #65 & #66: Windows-1252 CSV decode + delimiter detection + 5-row preview
        let cp1252_csv = b"Cliente;Importe\nCaf\xe9 Sol;\x80 120\n\xd1and\xfa;450\n";
        let decoded = decode_windows_1252(cp1252_csv);
        assert!(decoded.contains("Café Sol"));
        assert!(decoded.contains("€ 120"));
        assert!(decoded.contains("Ñandú"));
        let (delim, headers, rows) = parse_csv_preview(&decoded);
        assert_eq!(delim, ';');
        assert_eq!(headers, vec!["Cliente", "Importe"]);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0][0], "Café Sol");
    }

    #[test]
    fn fase4_xlsx_preview_private_zip_export_and_image_preview() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        // #181: Build minimal valid .xlsx ZIP and verify bounded preview
        let xlsx_path = dir.path().join("planilla.xlsx");
        {
            use std::io::Write;
            let f = fs::File::create(&xlsx_path).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("xl/workbook.xml", opts).unwrap();
            zw.write_all(
                br#"<workbook><sheets><sheet name="Ventas" sheetId="1"/></sheets></workbook>"#,
            )
            .unwrap();
            zw.start_file("xl/sharedStrings.xml", opts).unwrap();
            zw.write_all(
                br#"<sst><si><t>Cliente</t></si><si><t>Total</t></si><si><t>Acosta &amp; Co</t></si></sst>"#,
            )
            .unwrap();
            zw.start_file("xl/worksheets/sheet1.xml", opts).unwrap();
            zw.write_all(
                br#"<worksheet><sheetData>
                    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
                    <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>1500</v></c></row>
                </sheetData></worksheet>"#,
            )
            .unwrap();
            zw.finish().unwrap();
        }
        let xlsx_bytes = fs::read(&xlsx_path).unwrap();
        let preview = parse_xlsx_preview(&xlsx_bytes).unwrap();
        let sheets = preview["sheets"].as_array().unwrap();
        assert_eq!(sheets.len(), 1);
        assert_eq!(sheets[0]["name"], "Ventas");
        assert_eq!(sheets[0]["headers"][0], "Cliente");
        assert_eq!(sheets[0]["rows"][0][0], "Acosta & Co");
        assert_eq!(sheets[0]["rows"][0][1], "1500");

        // #182 & #183: Private ZIP export & PNG image preview
        let files_dir = paths.profile_files_dir("org.test.app", "default");
        fs::create_dir_all(&files_dir).unwrap();
        fs::write(files_dir.join("nota.txt"), b"hola privado").unwrap();
        let png_stub = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR";
        fs::write(files_dir.join("ticket.png"), png_stub).unwrap();

        let img =
            read_private_image_preview_for_profile(&paths, "org.test.app", "default", "ticket.png")
                .unwrap();
        assert_eq!(img["mime"], "image/png");
        assert!(img["data_base64"].as_str().unwrap().len() > 8);
        assert!(read_private_image_preview_for_profile(
            &paths,
            "org.test.app",
            "default",
            "nota.txt"
        )
        .is_err());

        let zip_out = dir.path().join("privados.zip");
        let count =
            export_private_files_zip_for_profile(&paths, "org.test.app", "default", &zip_out)
                .unwrap();
        assert_eq!(count, 2);
        assert!(zip_out.is_file());

        // Fase 5 #233: Private file SHA-256
        let sha_res =
            compute_private_file_sha256_for_profile(&paths, "org.test.app", "default", "nota.txt")
                .unwrap();
        assert_eq!(sha_res["sha256"].as_str().unwrap().len(), 64);

        // Fase 5 #235: Bounded .zip internal structure preview
        let zip_bytes = fs::read(&zip_out).unwrap();
        let zprev = parse_zip_preview(&zip_bytes).unwrap();
        assert_eq!(zprev["entry_count"], 2);
        assert_eq!(zprev["suspicious_paths"], 0);

        // Fase 5 #232: Mass-write burst alert triggers when > 3 writes in 60s
        assert!(!record_folder_write_and_check_burst(
            "org.b", "default", "fld_b", 2
        ));
        assert!(!record_folder_write_and_check_burst(
            "org.b", "default", "fld_b", 2
        ));
        assert!(record_folder_write_and_check_burst(
            "org.b", "default", "fld_b", 2
        ));

        // Fase 6 #281: UTF-16 LE & UTF-16 BE Excel CSV auto-detection and conversion
        let mut utf16le = vec![0xFFu8, 0xFEu8];
        for cu in "Cliente;Importe\nSofía;1500\n".encode_utf16() {
            utf16le.extend_from_slice(&cu.to_le_bytes());
        }
        let (dec_le, enc_le) = decode_text_bytes_auto(&utf16le);
        assert_eq!(enc_le, "utf-16le");
        assert!(dec_le.contains("Sofía;1500"));

        let mut utf16be = vec![0xFEu8, 0xFFu8];
        for cu in "A,B\n1,2\n".encode_utf16() {
            utf16be.extend_from_slice(&cu.to_be_bytes());
        }
        let (dec_be, enc_be) = decode_text_bytes_auto(&utf16be);
        assert_eq!(enc_be, "utf-16be");
        assert!(dec_be.contains("A,B"));

        // Fase 6 #285: User can toggle a granted persistent folder to read-only in folders.json
        let fpath = paths.profile_folders_path("org.test.app", "default");
        let st = FoldersStoreFile {
            folders: vec![PersistentFolderRecord {
                folder_id: "fld_1".into(),
                root_path: dir.path().to_string_lossy().into_owned(),
                display_name: "Reportes".into(),
                read_only: false,
                bookmark_token: None,
                granted_at: "2026-12-24T00:00:00Z".into(),
            }],
        };
        st.save(&fpath).unwrap();
        let upd = set_persistent_folder_readonly(&paths, "org.test.app", "default", "fld_1", true)
            .unwrap();
        assert!(upd.read_only);
        assert!(FoldersStoreFile::load(&fpath).folders[0].read_only);

        // Fase 7 #334 & #335: Rename private file & inspect private PDF
        let renamed = rename_private_file_for_profile(
            &paths,
            "org.test.app",
            "default",
            "nota.txt",
            "2026/nota-renombrada.txt",
        )
        .unwrap();
        assert_eq!(renamed, "2026/nota-renombrada.txt");
        assert!(paths
            .profile_files_dir("org.test.app", "default")
            .join("2026/nota-renombrada.txt")
            .is_file());

        fs::write(
            paths
                .profile_files_dir("org.test.app", "default")
                .join("comp.pdf"),
            b"%PDF-1.7\n1 0 obj << /Type /Pages /Count 2 >> endobj\n2 0 obj << /Type /Page >> endobj\n3 0 obj << /Type /Page >> endobj\n",
        )
        .unwrap();
        let (_, pdf_meta) =
            inspect_private_pdf_for_profile(&paths, "org.test.app", "default", "comp.pdf").unwrap();
        assert_eq!(pdf_meta["valid_pdf"], true);
        assert_eq!(pdf_meta["estimated_pages"], 2);

        // Fase 8 #381: Descriptive magic-bytes mismatch error messages
        let fake_png = dir.path().join("falso.png");
        fs::write(&fake_png, b"\xFF\xD8\xFF\xE0fakejpeg").unwrap();
        let err = validate_file_signature(&fake_png, ".png").unwrap_err();
        assert!(
            err.message.contains("JPEG"),
            "unexpected msg: {}",
            err.message
        );
        let fake_pdf = dir.path().join("falso.pdf");
        fs::write(&fake_pdf, b"<!DOCTYPE html><html></html>").unwrap();
        let err_html = validate_file_signature(&fake_pdf, ".pdf").unwrap_err();
        assert!(
            err_html.message.contains("HTML"),
            "unexpected msg: {}",
            err_html.message
        );
    }
}
