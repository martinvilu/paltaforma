use crate::config::{AppPaths, PermissionsStore, DEFAULT_PROFILE_ID, HOST_VERSION};
use crate::error::{HostError, HostResult};
use crate::installer::sanitize_zip_entry_path;
use crate::plugins::sqlite::online_backup_file;
use crate::plugins::write_file_atomic;
use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rand::RngCore;
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

pub const MAX_BACKUP_UNCOMPRESSED_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GB
pub const MAX_BACKUP_ENTRIES: usize = 2000;

const ENC_MAGIC: &[u8; 8] = b"PALTAENC";
const ENC_VERSION: u8 = 1;
const ENC_HEADER_LEN: usize = 8 + 1 + 4 + 4 + 4 + 16 + 24; // 61 bytes
const DEFAULT_ARGON2_M_KIB: u32 = 65536; // 64 MiB
const DEFAULT_ARGON2_T: u32 = 3;
const DEFAULT_ARGON2_P: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupHistoryEntry {
    pub timestamp: String,
    pub action: String, // "export" | "restore" | "auto_export" | "audit_export"
    pub profile_id: String,
    pub encrypted: bool,
    pub size_bytes: u64,
    #[serde(default)]
    pub comment: Option<String>,
    pub file_name: String,
}

const MAX_BACKUP_HISTORY_ENTRIES: usize = 10;

/// Fase 9 #421: Appends an entry to the per-profile local backup history (kept to last 10 events).
pub fn record_backup_history(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    entry: BackupHistoryEntry,
) -> HostResult<()> {
    crate::manifest::validate_module_id(module_id)?;
    crate::config::validate_profile_id(profile_id)?;
    let hist_path = paths
        .profile_dir(module_id, profile_id)
        .join("backup_history.json");
    let mut entries = list_backup_history(paths, module_id, profile_id).unwrap_or_default();
    entries.insert(0, entry);
    entries.truncate(MAX_BACKUP_HISTORY_ENTRIES);
    let bytes = serde_json::to_vec_pretty(&entries).map_err(|e| {
        HostError::backend(format!("No se pudo serializar backup_history.json: {e}"))
    })?;
    write_file_atomic(&hist_path, &bytes)
}

/// Fase 9 #421: Reads the last 10 backup/restore events recorded for a profile.
pub fn list_backup_history(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
) -> HostResult<Vec<BackupHistoryEntry>> {
    crate::manifest::validate_module_id(module_id)?;
    crate::config::validate_profile_id(profile_id)?;
    let hist_path = paths
        .profile_dir(module_id, profile_id)
        .join("backup_history.json");
    if !hist_path.is_file() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&hist_path).unwrap_or_default();
    let parsed: Vec<BackupHistoryEntry> = serde_json::from_str(&raw).unwrap_or_default();
    Ok(parsed)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupMetadata {
    pub module_id: String,
    #[serde(default = "default_profile")]
    pub profile_id: String,
    pub module_version: String,
    pub schema_versions: BTreeMap<String, u32>,
    pub created_at: String,
    pub host_version: String,
    #[serde(default)]
    pub encrypted: bool,
    #[serde(default)]
    pub comment: Option<String>,
    pub sha256: BTreeMap<String, String>,
}

/// Summary returned before restoring a `.appbackup` so the user can inspect integrity & contents (QoL #45).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupInspection {
    pub encrypted: bool,
    pub unlocked: bool,
    pub integrity_ok: bool,
    pub module_id: Option<String>,
    pub profile_id: Option<String>,
    pub module_version: Option<String>,
    pub host_version: Option<String>,
    pub created_at: Option<String>,
    #[serde(default)]
    pub comment: Option<String>,
    #[serde(default)]
    pub newer_module_version_warning: bool,
    pub schema_versions: BTreeMap<String, u32>,
    pub db_files: Vec<String>,
    #[serde(default)]
    pub db_row_counts: BTreeMap<String, u64>,
    #[serde(default)]
    pub live_db_row_counts: BTreeMap<String, u64>,
    #[serde(default)]
    pub has_templates: bool,
    #[serde(default)]
    pub has_files: bool,
    #[serde(default)]
    pub has_settings: bool,
    pub file_count: usize,
    pub total_bytes: u64,
    pub matches_module: bool,
}

/// Fase 4 #173: Selective component flags when restoring a `.appbackup`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct RestoreSelection {
    #[serde(default = "default_true_sel")]
    pub restore_db: bool,
    #[serde(default = "default_true_sel")]
    pub restore_settings: bool,
    #[serde(default = "default_true_sel")]
    pub restore_files: bool,
    #[serde(default = "default_true_sel")]
    pub restore_templates: bool,
}

fn default_true_sel() -> bool {
    true
}

impl Default for RestoreSelection {
    fn default() -> Self {
        Self {
            restore_db: true,
            restore_settings: true,
            restore_files: true,
            restore_templates: true,
        }
    }
}

fn count_db_file_rows(path: &Path) -> u64 {
    let Ok(conn) = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return 0;
    };
    let Ok(mut stmt) = conn.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    ) else {
        return 0;
    };
    let names: Vec<String> = stmt
        .query_map([], |r| r.get(0))
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .collect();
    let mut total = 0u64;
    for name in names {
        let escaped = format!("\"{}\"", name.replace('"', "\"\""));
        if let Ok(cnt) = conn.query_row(&format!("SELECT COUNT(*) FROM {escaped}"), [], |r| {
            r.get::<_, i64>(0)
        }) {
            total = total.saturating_add(cnt.max(0) as u64);
        }
    }
    total
}

/// Fase 4 #172: Writes a companion `.sha256` verification file next to the `.appbackup`.
pub fn write_sha256_sidecar(backup_path: &Path) -> HostResult<PathBuf> {
    let bytes = fs::read(backup_path).map_err(|_| {
        HostError::not_found("No se encontró el archivo .appbackup para generar .sha256.")
    })?;
    let digest = sha256_hex(&bytes);
    let fname = backup_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("backup.appbackup");
    let mut sidecar = backup_path.as_os_str().to_os_string();
    sidecar.push(".sha256");
    let sidecar_path = PathBuf::from(sidecar);
    let content = format!("{digest}  {fname}\n");
    write_file_atomic(&sidecar_path, content.as_bytes())?;
    Ok(sidecar_path)
}

/// Inspects a `.appbackup` container without modifying any profile data (QoL #45).
/// If the container is encrypted and no passphrase is supplied, returns `encrypted: true, unlocked: false`.
pub fn inspect_appbackup(
    expected_module_id: &str,
    src_zip: &Path,
    passphrase: Option<&str>,
) -> HostResult<BackupInspection> {
    let raw_bytes =
        fs::read(src_zip).map_err(|_| HostError::not_found("El archivo .appbackup no existe."))?;
    let total_bytes = raw_bytes.len() as u64;
    let encrypted = raw_bytes.starts_with(ENC_MAGIC);

    let zip_bytes = if encrypted {
        match passphrase.filter(|p| !p.is_empty()) {
            Some(pass) => decrypt_backup_bytes(&raw_bytes, pass)?,
            None => {
                return Ok(BackupInspection {
                    encrypted: true,
                    unlocked: false,
                    integrity_ok: true,
                    module_id: None,
                    profile_id: None,
                    module_version: None,
                    host_version: None,
                    created_at: None,
                    comment: None,
                    newer_module_version_warning: false,
                    schema_versions: BTreeMap::new(),
                    db_files: Vec::new(),
                    db_row_counts: BTreeMap::new(),
                    live_db_row_counts: BTreeMap::new(),
                    has_templates: false,
                    has_files: false,
                    has_settings: false,
                    file_count: 0,
                    total_bytes,
                    matches_module: true,
                });
            }
        }
    } else {
        raw_bytes
    };

    let mut archive = ZipArchive::new(Cursor::new(zip_bytes))
        .map_err(|_| HostError::invalid_params("El archivo .appbackup no es un ZIP válido."))?;
    if archive.len() > MAX_BACKUP_ENTRIES {
        return Err(HostError::quota_exceeded(
            "El archivo .appbackup supera el máximo de entradas permitidas.",
        ));
    }

    let mut extracted: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut total_uncompressed = 0u64;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|_| HostError::backend("Error al leer entrada de .appbackup."))?;
        if entry.is_dir() {
            continue;
        }
        let clean = sanitize_zip_entry_path(entry.name())?;
        let mut data = Vec::new();
        let mut buf = [0u8; 32 * 1024];
        loop {
            let n = entry
                .read(&mut buf)
                .map_err(|_| HostError::backend("Error al descomprimir .appbackup."))?;
            if n == 0 {
                break;
            }
            total_uncompressed = total_uncompressed.saturating_add(n as u64);
            if total_uncompressed > MAX_BACKUP_UNCOMPRESSED_BYTES {
                return Err(HostError::quota_exceeded(
                    "El archivo .appbackup supera el límite descomprimido de 2 GB.",
                ));
            }
            data.extend_from_slice(&buf[..n]);
        }
        extracted.insert(clean.to_string_lossy().replace('\\', "/"), data);
    }

    let meta_raw = extracted.get("backup.json").ok_or_else(|| {
        HostError::invalid_params("El archivo .appbackup no contiene backup.json.")
    })?;
    let meta: BackupMetadata = serde_json::from_slice(meta_raw)
        .map_err(|_| HostError::invalid_params("backup.json inválido."))?;

    let mut integrity_ok = true;
    for (name, expected_hash) in &meta.sha256 {
        let Some(data) = extracted.get(name) else {
            integrity_ok = false;
            break;
        };
        if !sha256_hex(data).eq_ignore_ascii_case(expected_hash) {
            integrity_ok = false;
            break;
        }
    }

    let db_files: Vec<String> = extracted
        .keys()
        .filter_map(|k| k.strip_prefix("db/").map(String::from))
        .collect();
    // Fase 4 #174: Count rows per staged DB in backup for pre-restore comparison
    let mut db_row_counts = BTreeMap::new();
    let tmp_dir = std::env::temp_dir().join(format!(
        "paltaforma_insp_{}",
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    if !db_files.is_empty() && fs::create_dir_all(&tmp_dir).is_ok() {
        for dbf in &db_files {
            if let Some(bytes) = extracted.get(&format!("db/{dbf}")) {
                let staged = tmp_dir.join(dbf);
                if fs::write(&staged, bytes).is_ok() {
                    db_row_counts.insert(dbf.clone(), count_db_file_rows(&staged));
                    let _ = fs::remove_file(&staged);
                }
            }
        }
        let _ = fs::remove_dir_all(&tmp_dir);
    }
    let has_templates = extracted.keys().any(|k| k.starts_with("templates/"));
    let has_files = extracted
        .keys()
        .any(|k| k.starts_with("files/") || k.starts_with("assets/"));
    let has_settings =
        extracted.contains_key("app_settings.json") || extracted.contains_key("print_profile.json");
    let matches_module = meta.module_id == expected_module_id;

    Ok(BackupInspection {
        encrypted,
        unlocked: true,
        integrity_ok,
        module_id: Some(meta.module_id),
        profile_id: Some(meta.profile_id),
        module_version: Some(meta.module_version),
        host_version: Some(meta.host_version),
        created_at: Some(meta.created_at),
        comment: meta.comment,
        newer_module_version_warning: false,
        schema_versions: meta.schema_versions,
        db_files,
        db_row_counts,
        live_db_row_counts: BTreeMap::new(),
        has_templates,
        has_files,
        has_settings,
        file_count: extracted.len().saturating_sub(1),
        total_bytes,
        matches_module,
    })
}

/// Fase 4 #174: Populates live DB row counts for side-by-side comparison before restore.
pub fn attach_live_row_counts(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    insp: &mut BackupInspection,
) {
    let db_dir = paths.profile_db_dir(module_id, profile_id);
    let mut live = BTreeMap::new();
    for dbf in &insp.db_files {
        let p = db_dir.join(dbf);
        live.insert(
            dbf.clone(),
            if p.is_file() {
                count_db_file_rows(&p)
            } else {
                0
            },
        );
    }
    insp.live_db_row_counts = live;
    // Fase 7 #324: Warn if backup was created by a newer module version than currently installed
    if let Ok(store) = PermissionsStore::load(&paths.permissions_path()) {
        if let (Some(rec), Some(bak_ver_str)) =
            (store.modules.get(module_id), insp.module_version.as_deref())
        {
            if let (Ok(inst_v), Ok(bak_v)) = (
                semver::Version::parse(&rec.version),
                semver::Version::parse(bak_ver_str),
            ) {
                insp.newer_module_version_warning = bak_v > inst_v;
            }
        }
    }
}

fn default_profile() -> String {
    DEFAULT_PROFILE_ID.to_string()
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn derive_key(
    passphrase: &str,
    salt: &[u8; 16],
    m_kib: u32,
    t: u32,
    p: u32,
) -> HostResult<[u8; 32]> {
    let params = Params::new(m_kib, t, p, Some(32))
        .map_err(|_| HostError::invalid_params("Parámetros Argon2id inválidos."))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = [0u8; 32];
    argon2
        .hash_password_into(passphrase.as_bytes(), salt, &mut key)
        .map_err(|_| HostError::backend("Error al derivar clave con Argon2id."))?;
    Ok(key)
}

/// Encrypts a `.appbackup` ZIP payload using XChaCha20-Poly1305 + Argon2id with AAD over header bytes.
pub fn encrypt_backup_bytes(plaintext: &[u8], passphrase: &str) -> HostResult<Vec<u8>> {
    encrypt_backup_bytes_with_params(
        plaintext,
        passphrase,
        DEFAULT_ARGON2_M_KIB,
        DEFAULT_ARGON2_T,
        DEFAULT_ARGON2_P,
    )
}

fn encrypt_backup_bytes_with_params(
    plaintext: &[u8],
    passphrase: &str,
    m_kib: u32,
    t: u32,
    p: u32,
) -> HostResult<Vec<u8>> {
    if passphrase.len() < 4 {
        return Err(HostError::invalid_params(
            "La contraseña del respaldo debe tener al menos 4 caracteres.",
        ));
    }
    let mut salt = [0u8; 16];
    let mut nonce_bytes = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut salt);
    rand::thread_rng().fill_bytes(&mut nonce_bytes);

    let key = derive_key(passphrase, &salt, m_kib, t, p)?;
    let mut header = Vec::with_capacity(ENC_HEADER_LEN);
    header.extend_from_slice(ENC_MAGIC);
    header.push(ENC_VERSION);
    header.extend_from_slice(&m_kib.to_le_bytes());
    header.extend_from_slice(&t.to_le_bytes());
    header.extend_from_slice(&p.to_le_bytes());
    header.extend_from_slice(&salt);
    header.extend_from_slice(&nonce_bytes);
    debug_assert_eq!(header.len(), ENC_HEADER_LEN);

    let cipher = XChaCha20Poly1305::new((&key).into());
    let ciphertext = cipher
        .encrypt(
            XNonce::from_slice(&nonce_bytes),
            Payload {
                msg: plaintext,
                aad: &header,
            },
        )
        .map_err(|_| HostError::backend("Error al cifrar .appbackup."))?;

    let mut out = header;
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

/// Decrypts an encrypted `.appbackup` container verifying header AAD and Poly1305 tag.
pub fn decrypt_backup_bytes(raw: &[u8], passphrase: &str) -> HostResult<Vec<u8>> {
    if raw.len() <= ENC_HEADER_LEN || &raw[..8] != ENC_MAGIC {
        return Err(HostError::invalid_params(
            "Encabezado de respaldo cifrado inválido.",
        ));
    }
    let version = raw[8];
    if version != ENC_VERSION {
        return Err(HostError::invalid_params(format!(
            "Versión de cifrado no soportada: {version}."
        )));
    }
    let read_u32 = |start: usize| -> HostResult<u32> {
        let bytes: [u8; 4] = raw
            .get(start..start + 4)
            .and_then(|s| s.try_into().ok())
            .ok_or_else(|| HostError::invalid_params("Encabezado KDF truncado."))?;
        Ok(u32::from_le_bytes(bytes))
    };
    let m_kib = read_u32(9)?;
    let t = read_u32(13)?;
    let p = read_u32(17)?;
    if m_kib > 262_144 || t == 0 || t > 20 || p == 0 || p > 8 {
        return Err(HostError::invalid_params(
            "Parámetros KDF fuera de rango permitido.",
        ));
    }
    let salt: [u8; 16] = raw
        .get(21..37)
        .and_then(|s| s.try_into().ok())
        .ok_or_else(|| HostError::invalid_params("Salt de respaldo truncado."))?;
    let nonce_bytes: [u8; 24] = raw
        .get(37..61)
        .and_then(|s| s.try_into().ok())
        .ok_or_else(|| HostError::invalid_params("Nonce de respaldo truncado."))?;
    let header = &raw[..ENC_HEADER_LEN];
    let ciphertext = &raw[ENC_HEADER_LEN..];

    let key = derive_key(passphrase, &salt, m_kib, t, p)?;
    let cipher = XChaCha20Poly1305::new((&key).into());
    cipher
        .decrypt(
            XNonce::from_slice(&nonce_bytes),
            Payload {
                msg: ciphertext,
                aad: header,
            },
        )
        .map_err(|_| {
            HostError::permission_denied(
                "Contraseña incorrecta o respaldo cifrado dañado/alterado.",
            )
        })
}

pub fn create_appbackup(
    paths: &AppPaths,
    module_id: &str,
    dest_zip: &Path,
) -> HostResult<BackupMetadata> {
    create_appbackup_for_profile(paths, module_id, DEFAULT_PROFILE_ID, dest_zip, None)
}

/// Creates a `.appbackup` archive (plain ZIP or XChaCha20-Poly1305 + Argon2id encrypted) for `(module_id, profile_id)`.
/// Includes `db/`, `files/`, `assets/`, `app_settings.json`, `print_profile.json`, and `manifest.toml`.
pub fn create_appbackup_for_profile(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    dest_zip: &Path,
    passphrase: Option<&str>,
) -> HostResult<BackupMetadata> {
    create_appbackup_with_options(
        paths, module_id, profile_id, dest_zip, passphrase, None, "max",
    )
}

/// Fase 7 #322 & #323: Creates a `.appbackup` archive with optional comment embedded in `backup.json`
/// and configurable compression level (`"fast"` or `"max"`).
pub fn create_appbackup_with_options(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    dest_zip: &Path,
    passphrase: Option<&str>,
    comment: Option<&str>,
    compression: &str,
) -> HostResult<BackupMetadata> {
    let store = PermissionsStore::load(&paths.permissions_path())?;
    let record = store.modules.get(module_id).ok_or_else(|| {
        HostError::not_found(format!("La aplicación '{module_id}' no está instalada."))
    })?;

    let mut entries: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut schema_versions: BTreeMap<String, u32> = BTreeMap::new();

    let manifest_path = paths.module_manifest_path(module_id);
    if manifest_path.exists() {
        let bytes = fs::read(&manifest_path)
            .map_err(|_| HostError::backend("No se pudo leer manifest.toml."))?;
        entries.insert("manifest.toml".to_string(), bytes);
    }

    for (rel_name, src) in [
        (
            "app_settings.json",
            paths.profile_app_settings_path(module_id, profile_id),
        ),
        (
            "print_profile.json",
            paths.profile_print_profile_path(module_id, profile_id),
        ),
    ] {
        if src.is_file() {
            let bytes = fs::read(&src)
                .map_err(|_| HostError::backend(format!("No se pudo leer {rel_name}.")))?;
            entries.insert(rel_name.to_string(), bytes);
        }
    }

    for (sub_prefix, sub_dir) in [
        ("files", paths.profile_files_dir(module_id, profile_id)),
        ("assets", paths.profile_assets_dir(module_id, profile_id)),
    ] {
        if let Ok(read_dir) = fs::read_dir(&sub_dir) {
            for entry in read_dir.flatten() {
                let p = entry.path();
                if p.is_file() {
                    if let Some(fname) = p.file_name().and_then(|n| n.to_str()) {
                        let bytes = fs::read(&p).map_err(|_| {
                            HostError::backend("No se pudo leer archivo del perfil.")
                        })?;
                        entries.insert(format!("{sub_prefix}/{fname}"), bytes);
                    }
                }
            }
        }
    }

    let db_dir = paths.profile_db_dir(module_id, profile_id);
    if let Ok(read_dir) = fs::read_dir(&db_dir) {
        for entry in read_dir.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) == Some("db") {
                if let Some(file_name) = p.file_name().and_then(|n| n.to_str()) {
                    let alias = p.file_stem().and_then(|s| s.to_str()).unwrap_or("db");
                    let tmp_snap = paths
                        .temp_files_dir()
                        .join(format!("appbackup_{module_id}_{profile_id}_{file_name}"));
                    online_backup_file(&p, &tmp_snap)?;
                    let ver: u32 =
                        Connection::open_with_flags(&tmp_snap, OpenFlags::SQLITE_OPEN_READ_ONLY)
                            .and_then(|c| c.query_row("PRAGMA user_version;", [], |r| r.get(0)))
                            .unwrap_or(0);
                    schema_versions.insert(alias.to_string(), ver);

                    let bytes = fs::read(&tmp_snap)
                        .map_err(|_| HostError::backend("No se pudo leer snapshot SQLite."))?;
                    let _ = fs::remove_file(&tmp_snap);
                    entries.insert(format!("db/{file_name}"), bytes);
                }
            }
        }
    }

    let mut sha256_map = BTreeMap::new();
    for (name, bytes) in &entries {
        sha256_map.insert(name.clone(), sha256_hex(bytes));
    }

    let encrypted = passphrase.is_some_and(|p| !p.is_empty());
    let clean_comment = comment
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(240).collect::<String>());
    let metadata = BackupMetadata {
        module_id: module_id.to_string(),
        profile_id: profile_id.to_string(),
        module_version: record.version.clone(),
        schema_versions,
        created_at: chrono::Utc::now().to_rfc3339(),
        host_version: HOST_VERSION.to_string(),
        encrypted,
        comment: clean_comment,
        sha256: sha256_map,
    };

    let meta_bytes = serde_json::to_vec_pretty(&metadata)
        .map_err(|_| HostError::backend("No se pudo serializar backup.json."))?;

    let comp_level: i64 = if compression.eq_ignore_ascii_case("fast") {
        1
    } else {
        9
    };

    let mut zip_buf = Cursor::new(Vec::new());
    {
        let mut zw = ZipWriter::new(&mut zip_buf);
        let opts = SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .compression_level(Some(comp_level));
        zw.start_file("backup.json", opts)
            .map_err(|_| HostError::backend("Error al crear backup.json en ZIP."))?;
        zw.write_all(&meta_bytes)
            .map_err(|_| HostError::backend("Error al escribir backup.json."))?;

        for (name, bytes) in entries {
            zw.start_file(&name, opts)
                .map_err(|_| HostError::backend("Error al añadir entrada al .appbackup."))?;
            zw.write_all(&bytes)
                .map_err(|_| HostError::backend("Error al escribir entrada en .appbackup."))?;
        }
        zw.finish()
            .map_err(|_| HostError::backend("Error al finalizar .appbackup."))?;
    }

    let final_bytes = match passphrase.filter(|p| !p.is_empty()) {
        Some(pass) => encrypt_backup_bytes(zip_buf.get_ref(), pass)?,
        None => zip_buf.into_inner(),
    };

    write_file_atomic(dest_zip, &final_bytes)?;
    Ok(metadata)
}

pub fn restore_appbackup(
    paths: &AppPaths,
    expected_module_id: &str,
    src_zip: &Path,
) -> HostResult<BackupMetadata> {
    restore_appbackup_for_profile(paths, expected_module_id, DEFAULT_PROFILE_ID, src_zip, None)
}

/// Restores a plain or encrypted `.appbackup` into `(expected_module_id, target_profile_id)`.
pub fn restore_appbackup_for_profile(
    paths: &AppPaths,
    expected_module_id: &str,
    target_profile_id: &str,
    src_zip: &Path,
    passphrase: Option<&str>,
) -> HostResult<BackupMetadata> {
    restore_appbackup_selective(
        paths,
        expected_module_id,
        target_profile_id,
        src_zip,
        passphrase,
        RestoreSelection::default(),
    )
}

/// Fase 4 #173: Selective `.appbackup` restore allowing DB, settings, files, or templates individually.
pub fn restore_appbackup_selective(
    paths: &AppPaths,
    expected_module_id: &str,
    target_profile_id: &str,
    src_zip: &Path,
    passphrase: Option<&str>,
    selection: RestoreSelection,
) -> HostResult<BackupMetadata> {
    let raw_bytes =
        fs::read(src_zip).map_err(|_| HostError::not_found("El archivo .appbackup no existe."))?;

    let zip_bytes = if raw_bytes.starts_with(ENC_MAGIC) {
        let pass = passphrase.filter(|p| !p.is_empty()).ok_or_else(|| {
            HostError::permission_denied(
                "Este respaldo está cifrado. Ingresá la contraseña para restaurarlo.",
            )
        })?;
        decrypt_backup_bytes(&raw_bytes, pass)?
    } else {
        raw_bytes
    };

    let mut archive = ZipArchive::new(Cursor::new(zip_bytes))
        .map_err(|_| HostError::invalid_params("El archivo .appbackup no es un ZIP válido."))?;

    if archive.len() > MAX_BACKUP_ENTRIES {
        return Err(HostError::quota_exceeded(
            "El archivo .appbackup supera el máximo de entradas permitidas.",
        ));
    }

    let mut total_uncompressed = 0u64;
    let mut extracted: BTreeMap<String, Vec<u8>> = BTreeMap::new();

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|_| HostError::backend("Error al leer entrada de .appbackup."))?;
        if entry.is_dir() {
            continue;
        }
        if let Some(mode) = entry.unix_mode() {
            if (mode & 0o170000) == 0o120000 {
                return Err(HostError::permission_denied(
                    "El respaldo contiene enlaces simbólicos prohibidos.",
                ));
            }
        }
        let clean = sanitize_zip_entry_path(entry.name())?;
        let mut data = Vec::new();
        let mut buf = [0u8; 64 * 1024];
        loop {
            let n = entry
                .read(&mut buf)
                .map_err(|_| HostError::backend("Error al descomprimir .appbackup."))?;
            if n == 0 {
                break;
            }
            total_uncompressed = total_uncompressed.saturating_add(n as u64);
            if total_uncompressed > MAX_BACKUP_UNCOMPRESSED_BYTES {
                return Err(HostError::quota_exceeded(
                    "El archivo .appbackup supera el límite descomprimido de 2 GB.",
                ));
            }
            data.extend_from_slice(&buf[..n]);
        }
        extracted.insert(clean.to_string_lossy().replace('\\', "/"), data);
    }

    let meta_raw = extracted.get("backup.json").ok_or_else(|| {
        HostError::invalid_params("El archivo .appbackup no contiene backup.json.")
    })?;
    let meta: BackupMetadata = serde_json::from_slice(meta_raw)
        .map_err(|_| HostError::invalid_params("backup.json inválido."))?;

    if meta.module_id != expected_module_id {
        return Err(HostError::invalid_params(format!(
            "El respaldo pertenece a '{}', no a '{expected_module_id}'.",
            meta.module_id
        )));
    }

    for (name, expected_hash) in &meta.sha256 {
        let data = extracted.get(name).ok_or_else(|| {
            HostError::invalid_params(format!(
                "Falta el archivo '{name}' declarado en backup.json."
            ))
        })?;
        let actual = sha256_hex(data);
        if !actual.eq_ignore_ascii_case(expected_hash) {
            return Err(HostError::invalid_params(format!(
                "El hash SHA-256 de '{name}' no coincide (respaldo dañado)."
            )));
        }
    }

    let staging_dir = paths.temp_files_dir().join(format!(
        "restore_{expected_module_id}_{target_profile_id}_{}",
        chrono::Utc::now().timestamp_millis()
    ));
    fs::create_dir_all(&staging_dir)
        .map_err(|_| HostError::backend("No se pudo crear staging para restauración."))?;

    let mut staged_dbs: Vec<(String, PathBuf)> = Vec::new();
    if selection.restore_db {
        for (name, data) in &extracted {
            if let Some(db_file) = name.strip_prefix("db/") {
                if !db_file.ends_with(".db") || db_file.contains('/') {
                    continue;
                }
                let staged = staging_dir.join(db_file);
                write_file_atomic(&staged, data)?;
                let check_res: Result<String, _> =
                    Connection::open_with_flags(&staged, OpenFlags::SQLITE_OPEN_READ_ONLY)
                        .and_then(|c| c.query_row("PRAGMA integrity_check;", [], |r| r.get(0)));
                match check_res {
                    Ok(ref s) if s.eq_ignore_ascii_case("ok") => {
                        staged_dbs.push((db_file.to_string(), staged));
                    }
                    _ => {
                        let _ = fs::remove_dir_all(&staging_dir);
                        return Err(HostError::invalid_params(format!(
                            "La base '{db_file}' del respaldo falló PRAGMA integrity_check."
                        )));
                    }
                }
            }
        }
    }

    // Auto-backup live DBs before overwriting
    if selection.restore_db {
        let db_dir = paths.profile_db_dir(expected_module_id, target_profile_id);
        let backups_dir = paths.profile_backups_dir(expected_module_id, target_profile_id);
        let stamp = chrono::Utc::now().format("%Y%m%dT%H%M%SZ");
        if let Ok(entries) = fs::read_dir(&db_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.extension().and_then(|e| e.to_str()) == Some("db") {
                    if let Some(stem) = p.file_stem().and_then(|s| s.to_str()) {
                        let dst = backups_dir.join(format!("{stem}_prerestore_{stamp}.db"));
                        let _ = online_backup_file(&p, &dst);
                    }
                }
            }
        }

        for (db_file, staged) in staged_dbs {
            let bytes = fs::read(&staged)
                .map_err(|_| HostError::backend("Error al leer DB validada de staging."))?;
            let live_db = db_dir.join(&db_file);
            write_file_atomic(&live_db, &bytes)?;
            let _ = fs::remove_file(format!("{}-wal", live_db.display()));
            let _ = fs::remove_file(format!("{}-shm", live_db.display()));
        }
    }

    if selection.restore_settings {
        if let Some(settings_bytes) = extracted.get("app_settings.json") {
            write_file_atomic(
                &paths.profile_app_settings_path(expected_module_id, target_profile_id),
                settings_bytes,
            )?;
        }
        if let Some(print_bytes) = extracted.get("print_profile.json") {
            write_file_atomic(
                &paths.profile_print_profile_path(expected_module_id, target_profile_id),
                print_bytes,
            )?;
        }
    }
    if selection.restore_files {
        for (name, data) in &extracted {
            if let Some(fname) = name.strip_prefix("files/") {
                if !fname.contains('/') {
                    write_file_atomic(
                        &paths
                            .profile_files_dir(expected_module_id, target_profile_id)
                            .join(fname),
                        data,
                    )?;
                }
            } else if let Some(fname) = name.strip_prefix("assets/") {
                if !fname.contains('/') {
                    write_file_atomic(
                        &paths
                            .profile_assets_dir(expected_module_id, target_profile_id)
                            .join(fname),
                        data,
                    )?;
                }
            }
        }
    }
    if selection.restore_templates {
        for (name, data) in &extracted {
            if let Some(tname) = name.strip_prefix("templates/") {
                if !tname.contains('/') && tname.ends_with(".typ") {
                    write_file_atomic(
                        &paths
                            .profile_templates_dir(expected_module_id, target_profile_id)
                            .join(tname),
                        data,
                    )?;
                }
            }
        }
    }

    let _ = fs::remove_dir_all(&staging_dir);
    // SPEC.md §12.2 #7: Any inter-app exchange links involving this restored profile MUST pause until manually re-enabled.
    let _ = crate::plugins::exchange::ExchangeLinksStore::pause_links_for_profile(
        paths,
        expected_module_id,
        target_profile_id,
    );
    Ok(meta)
}

const AUTO_BACKUP_KEYCHAIN_ACCOUNT: &str = "auto_backup::global";

/// Fase 5 #221: Stores the rotating auto-backup encryption passphrase strictly in the OS keychain (never `settings.json`).
pub fn set_auto_backup_passphrase(passphrase: &str) -> HostResult<()> {
    let trimmed = passphrase.trim();
    if trimmed.len() < 4 {
        return Err(HostError::invalid_params(
            "La clave de auto-respaldo debe tener al menos 4 caracteres.",
        ));
    }
    let entry = keyring::Entry::new("paltaforma", AUTO_BACKUP_KEYCHAIN_ACCOUNT).map_err(|_| {
        HostError::backend("No se pudo acceder al llavero seguro del sistema operativo.")
    })?;
    entry.set_password(trimmed).map_err(|_| {
        HostError::backend("No se pudo guardar la clave de auto-respaldo en el llavero del SO.")
    })
}

pub fn get_auto_backup_passphrase() -> Option<String> {
    keyring::Entry::new("paltaforma", AUTO_BACKUP_KEYCHAIN_ACCOUNT)
        .ok()
        .and_then(|e| e.get_password().ok())
        .filter(|s| !s.is_empty())
}

pub fn delete_auto_backup_passphrase() -> HostResult<()> {
    let entry = keyring::Entry::new("paltaforma", AUTO_BACKUP_KEYCHAIN_ACCOUNT).map_err(|_| {
        HostError::backend("No se pudo acceder al llavero seguro del sistema operativo.")
    })?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(HostError::backend(
            "No se pudo borrar la clave de auto-respaldo del llavero.",
        )),
    }
}

/// Fase 5 #222: Verifies integrity of the most recent rotating auto-backup for `(module_id, profile_id)`.
pub fn check_latest_auto_backup_health(
    backup_dir: &Path,
    module_id: &str,
    profile_id: &str,
    passphrase_override: Option<&str>,
) -> serde_json::Value {
    let slug_mod = module_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>();
    let slug_prof = profile_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>();
    let prefix_dash = format!("{module_id}-{profile_id}-auto-");
    let prefix_slug = format!("{slug_mod}_{slug_prof}_auto_");

    let mut matches: Vec<(std::time::SystemTime, std::path::PathBuf, u64)> = Vec::new();
    if let Ok(entries) = fs::read_dir(backup_dir) {
        for e in entries.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) != Some("appbackup") {
                continue;
            }
            let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !name.starts_with(&prefix_dash) && !name.starts_with(&prefix_slug) {
                continue;
            }
            if let Ok(meta) = fs::metadata(&p) {
                let mtime = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
                matches.push((mtime, p, meta.len()));
            }
        }
    }
    matches.sort_by_key(|a| std::cmp::Reverse(a.0));
    let Some((mtime, latest_path, size_bytes)) = matches.into_iter().next() else {
        return serde_json::json!({
            "found": false,
            "integrity_ok": false,
            "message": "Todavía no hay respaldos automáticos en la carpeta configurada."
        });
    };

    let file_name = latest_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_string();
    let modified_at = chrono::DateTime::<chrono::Utc>::from(mtime).to_rfc3339();
    let key_from_kc = if passphrase_override.is_none() {
        get_auto_backup_passphrase()
    } else {
        None
    };
    let effective_pass = passphrase_override.or(key_from_kc.as_deref());

    match inspect_appbackup(module_id, &latest_path, effective_pass) {
        Ok(insp) => serde_json::json!({
            "found": true,
            "file_name": file_name,
            "modified_at": modified_at,
            "size_bytes": size_bytes,
            "encrypted": insp.encrypted,
            "unlocked": insp.unlocked,
            "integrity_ok": insp.unlocked && insp.integrity_ok && insp.matches_module,
            "created_at": insp.created_at,
        }),
        Err(e) => serde_json::json!({
            "found": true,
            "file_name": file_name,
            "modified_at": modified_at,
            "size_bytes": size_bytes,
            "integrity_ok": false,
            "error": e.message,
        }),
    }
}

/// Fase 5 #223: Re-encrypts (or changes password of) an existing `.appbackup` archive without restoring it.
pub fn rekey_appbackup(
    src_path: &Path,
    old_passphrase: Option<&str>,
    new_passphrase: Option<&str>,
    dest_path: &Path,
) -> HostResult<serde_json::Value> {
    let raw = fs::read(src_path)
        .map_err(|_| HostError::not_found("El archivo .appbackup seleccionado no existe."))?;
    let was_encrypted = raw.starts_with(ENC_MAGIC);
    let plain_zip = if was_encrypted {
        let old = old_passphrase.filter(|p| !p.is_empty()).ok_or_else(|| {
            HostError::permission_denied(
                "Ingresá la contraseña actual para abrir este respaldo cifrado.",
            )
        })?;
        decrypt_backup_bytes(&raw, old)?
    } else {
        raw
    };

    // Validate inner ZIP + backup.json integrity before writing out
    {
        let mut archive = ZipArchive::new(Cursor::new(&plain_zip)).map_err(|_| {
            HostError::invalid_params("El archivo .appbackup no contiene un ZIP válido.")
        })?;
        let mut meta_entry = archive.by_name("backup.json").map_err(|_| {
            HostError::invalid_params("El respaldo no contiene backup.json válido.")
        })?;
        let mut meta_raw = String::new();
        meta_entry
            .read_to_string(&mut meta_raw)
            .map_err(|_| HostError::backend("No se pudo leer backup.json."))?;
        let _parsed: BackupMetadata = serde_json::from_str(&meta_raw)
            .map_err(|_| HostError::invalid_params("backup.json está corrupto."))?;
    }

    let next_pass = new_passphrase.filter(|p| !p.is_empty());
    if let Some(np) = next_pass {
        if np.len() < 4 {
            return Err(HostError::invalid_params(
                "La nueva contraseña debe tener al menos 4 caracteres.",
            ));
        }
    }
    let final_bytes = match next_pass {
        Some(np) => encrypt_backup_bytes(&plain_zip, np)?,
        None => plain_zip,
    };
    write_file_atomic(dest_path, &final_bytes)?;
    Ok(serde_json::json!({
        "rekeyed": true,
        "was_encrypted": was_encrypted,
        "now_encrypted": next_pass.is_some(),
        "size_bytes": final_bytes.len(),
    }))
}

/// Fase 6 #273: Rotates auto-backup files for a prefix keeping between 2 and 30 newest copies.
pub fn rotate_auto_backups(backup_dir: &Path, prefix: &str, retention: u8) -> usize {
    let keep = (retention.clamp(2, 30)) as usize;
    let mut autos: Vec<PathBuf> = fs::read_dir(backup_dir)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with(prefix) && n.ends_with(".appbackup"))
        })
        .collect();
    autos.sort();
    let mut removed = 0usize;
    while autos.len() > keep {
        if fs::remove_file(&autos[0]).is_ok() {
            removed += 1;
        }
        autos.remove(0);
    }
    removed
}

/// Fase 6 #275: Structured and Markdown diff report comparing two `.appbackup` files.
#[derive(Debug, Clone, Serialize)]
pub struct BackupDiffReport {
    pub file_a: String,
    pub file_b: String,
    pub module_a: String,
    pub module_b: String,
    pub profile_a: String,
    pub profile_b: String,
    pub created_a: String,
    pub created_b: String,
    pub encrypted_a: bool,
    pub encrypted_b: bool,
    pub added_entries: Vec<String>,
    pub removed_entries: Vec<String>,
    pub changed_entries: Vec<String>,
    pub db_row_deltas: BTreeMap<String, (i64, i64, i64)>,
    pub markdown: String,
}

type BackupEntriesSummary = (
    BackupMetadata,
    bool,
    BTreeMap<String, (u64, String)>,
    BTreeMap<String, i64>,
);

fn read_backup_entries_summary(
    path: &Path,
    passphrase: Option<&str>,
) -> HostResult<BackupEntriesSummary> {
    let raw_bytes = fs::read(path)
        .map_err(|_| HostError::not_found("No se pudo abrir el archivo .appbackup."))?;
    let encrypted = raw_bytes.len() > ENC_HEADER_LEN && &raw_bytes[..8] == ENC_MAGIC;
    let plain_zip = if encrypted {
        let pass = passphrase.ok_or_else(|| {
            HostError::invalid_params(
                "Uno de los respaldos está cifrado; ingresá su contraseña para compararlo.",
            )
        })?;
        decrypt_backup_bytes(&raw_bytes, pass)?
    } else {
        raw_bytes
    };

    let mut inner = ZipArchive::new(Cursor::new(plain_zip))
        .map_err(|_| HostError::invalid_params("Contenido interno .appbackup inválido."))?;
    let meta: BackupMetadata = {
        let mut mf = inner
            .by_name("backup.json")
            .map_err(|_| HostError::invalid_params("Falta backup.json en el respaldo."))?;
        let mut s = String::new();
        mf.read_to_string(&mut s)
            .map_err(|_| HostError::invalid_params("backup.json ilegible."))?;
        serde_json::from_str(&s)
            .map_err(|_| HostError::invalid_params("backup.json con formato inválido."))?
    };

    let mut entries_map: BTreeMap<String, (u64, String)> = BTreeMap::new();
    let mut db_rows: BTreeMap<String, i64> = BTreeMap::new();

    for i in 0..inner.len() {
        let mut e = inner
            .by_index(i)
            .map_err(|_| HostError::backend("Error leyendo entrada del respaldo."))?;
        if e.is_dir() {
            continue;
        }
        let name = e.name().to_string();
        let mut bytes = Vec::new();
        e.read_to_end(&mut bytes)
            .map_err(|_| HostError::backend("Error leyendo archivo dentro del respaldo."))?;
        let hash = hex::encode(Sha256::digest(&bytes));
        entries_map.insert(name.clone(), (bytes.len() as u64, hash));

        if name.starts_with("db/") && name.ends_with(".db") {
            let db_file = name.trim_start_matches("db/").to_string();
            let tmp_path = std::env::temp_dir().join(format!(
                "paltaforma-diff-{}-{}-{}.db",
                std::process::id(),
                i,
                chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
            ));
            if fs::write(&tmp_path, &bytes).is_ok() {
                if let Ok(conn) = rusqlite::Connection::open_with_flags(
                    &tmp_path,
                    rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
                ) {
                    if let Ok(mut st) = conn.prepare(
                        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
                    ) {
                        let tables: Vec<String> = st
                            .query_map([], |r| r.get::<_, String>(0))
                            .ok()
                            .into_iter()
                            .flatten()
                            .flatten()
                            .collect();
                        for tbl in tables {
                            let esc = tbl.replace('"', "\"\"");
                            let cnt: i64 = conn
                                .query_row(
                                    &format!("SELECT COUNT(*) FROM \"{esc}\""),
                                    [],
                                    |r| r.get(0),
                                )
                                .unwrap_or(0);
                            db_rows.insert(format!("{db_file}::{tbl}"), cnt);
                        }
                    }
                }
                let _ = fs::remove_file(&tmp_path);
            }
        }
    }

    Ok((meta, encrypted, entries_map, db_rows))
}

pub fn diff_appbackups(
    path_a: &Path,
    pass_a: Option<&str>,
    path_b: &Path,
    pass_b: Option<&str>,
) -> HostResult<BackupDiffReport> {
    let (meta_a, enc_a, map_a, rows_a) = read_backup_entries_summary(path_a, pass_a)?;
    let (meta_b, enc_b, map_b, rows_b) = read_backup_entries_summary(path_b, pass_b)?;

    let mut added_entries = Vec::new();
    let mut removed_entries = Vec::new();
    let mut changed_entries = Vec::new();

    for (k, (_, ha)) in &map_a {
        if k == "backup.json" {
            continue;
        }
        match map_b.get(k) {
            None => removed_entries.push(k.clone()),
            Some((_, hb)) if hb != ha => changed_entries.push(k.clone()),
            _ => {}
        }
    }
    for k in map_b.keys() {
        if k != "backup.json" && !map_a.contains_key(k) {
            added_entries.push(k.clone());
        }
    }

    let mut db_row_deltas: BTreeMap<String, (i64, i64, i64)> = BTreeMap::new();
    let mut all_tables: std::collections::BTreeSet<String> = rows_a.keys().cloned().collect();
    all_tables.extend(rows_b.keys().cloned());
    for tbl in all_tables {
        let a = *rows_a.get(&tbl).unwrap_or(&0);
        let b = *rows_b.get(&tbl).unwrap_or(&0);
        db_row_deltas.insert(tbl, (a, b, b - a));
    }

    let file_a = path_a
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("respaldo-a.appbackup")
        .to_string();
    let file_b = path_b
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("respaldo-b.appbackup")
        .to_string();

    let mut md = String::new();
    md.push_str("# Informe de comparación de respaldos `.appbackup`\n\n");
    md.push_str(&format!(
        "- **Respaldo A:** `{}` (`{}` / perfil `{}` · {} · {})\n",
        file_a,
        meta_a.module_id,
        meta_a.profile_id,
        meta_a.created_at,
        if enc_a { "cifrado" } else { "sin cifrar" }
    ));
    md.push_str(&format!(
        "- **Respaldo B:** `{}` (`{}` / perfil `{}` · {} · {})\n\n",
        file_b,
        meta_b.module_id,
        meta_b.profile_id,
        meta_b.created_at,
        if enc_b { "cifrado" } else { "sin cifrar" }
    ));

    md.push_str("## Tablas SQLite (registros)\n\n");
    if db_row_deltas.is_empty() {
        md.push_str("_Sin tablas SQLite comparables._\n\n");
    } else {
        md.push_str(
            "| Tabla | Respaldo A | Respaldo B | Diferencia |\n| --- | ---: | ---: | ---: |\n",
        );
        for (tbl, (a, b, d)) in &db_row_deltas {
            let sign = if *d > 0 { "+" } else { "" };
            md.push_str(&format!("| `{tbl}` | {a} | {b} | {sign}{d} |\n"));
        }
        md.push('\n');
    }

    md.push_str("## Archivos del paquete\n\n");
    md.push_str(&format!(
        "- Agregados ({}): {}\n",
        added_entries.len(),
        if added_entries.is_empty() {
            "ninguno".to_string()
        } else {
            added_entries.join(", ")
        }
    ));
    md.push_str(&format!(
        "- Eliminados ({}): {}\n",
        removed_entries.len(),
        if removed_entries.is_empty() {
            "ninguno".to_string()
        } else {
            removed_entries.join(", ")
        }
    ));
    md.push_str(&format!(
        "- Modificados ({}): {}\n",
        changed_entries.len(),
        if changed_entries.is_empty() {
            "ninguno".to_string()
        } else {
            changed_entries.join(", ")
        }
    ));

    Ok(BackupDiffReport {
        file_a,
        file_b,
        module_a: meta_a.module_id,
        module_b: meta_b.module_id,
        profile_a: meta_a.profile_id,
        profile_b: meta_b.profile_id,
        created_a: meta_a.created_at,
        created_b: meta_b.created_at,
        encrypted_a: enc_a,
        encrypted_b: enc_b,
        added_entries,
        removed_entries,
        changed_entries,
        db_row_deltas,
        markdown: md,
    })
}

/// Fase 7 #325: Exports `.appbackup` archives for ALL profiles of a given module into `dest_dir`.
pub fn export_all_module_profiles_backups(
    paths: &AppPaths,
    module_id: &str,
    dest_dir: &Path,
    passphrase: Option<&str>,
    comment: Option<&str>,
    compression: &str,
) -> HostResult<serde_json::Value> {
    let store = PermissionsStore::load(&paths.permissions_path())?;
    let rec = store
        .modules
        .get(module_id)
        .ok_or_else(|| HostError::not_found("Aplicación no instalada."))?;
    fs::create_dir_all(dest_dir)
        .map_err(|_| HostError::backend("No se pudo crear la carpeta destino."))?;
    let stamp = chrono::Utc::now().format("%Y-%m-%d");
    let mut exported = Vec::new();
    for pid in rec.profiles.keys() {
        let dest = dest_dir.join(format!("{module_id}-{pid}-{stamp}.appbackup"));
        let meta = create_appbackup_with_options(
            paths,
            module_id,
            pid,
            &dest,
            passphrase,
            comment,
            compression,
        )?;
        exported.push(serde_json::json!({
            "profile_id": pid,
            "file": dest.file_name().and_then(|n| n.to_str()).unwrap_or(""),
            "created_at": meta.created_at,
        }));
    }
    Ok(serde_json::json!({
        "module_id": module_id,
        "count": exported.len(),
        "profiles": exported,
    }))
}

/// Fase 7 #321: Controlled SQLite profile merge assistant copying rows from `source_profile`
/// into `target_profile` using `INSERT OR IGNORE` on matching columns for selected tables.
pub fn merge_profile_sqlite_tables(
    paths: &AppPaths,
    module_id: &str,
    source_profile: &str,
    target_profile: &str,
    db_name: &str,
    tables: &[String],
) -> HostResult<serde_json::Value> {
    if source_profile == target_profile {
        return Err(HostError::invalid_params(
            "El perfil origen y el perfil destino deben ser distintos.",
        ));
    }
    let clean_db = db_name.trim().trim_end_matches(".db");
    let src_path = paths
        .profile_db_dir(module_id, source_profile)
        .join(format!("{clean_db}.db"));
    let dst_path = paths
        .profile_db_dir(module_id, target_profile)
        .join(format!("{clean_db}.db"));
    if !src_path.is_file() || !dst_path.is_file() {
        return Err(HostError::not_found(
            "Ambos perfiles deben tener la base SQLite creada para fusionarlos.",
        ));
    }

    let src_conn = Connection::open_with_flags(&src_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| HostError::backend("No se pudo abrir la base origen."))?;
    let mut dst_conn = Connection::open(&dst_path)
        .map_err(|_| HostError::backend("No se pudo abrir la base destino."))?;

    let target_tables: Vec<String> = if tables.is_empty() {
        let mut st = src_conn
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
            .map_err(|_| HostError::backend("No se pudieron listar tablas origen."))?;
        let found: Vec<String> = st
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|_| HostError::backend("Error listando tablas origen."))?
            .flatten()
            .collect();
        found
    } else {
        tables.to_vec()
    };

    let tx = dst_conn
        .transaction()
        .map_err(|_| HostError::backend("No se pudo iniciar transacción de fusión."))?;
    let mut summary = BTreeMap::new();
    let mut total_inserted = 0usize;

    for tbl in target_tables {
        if tbl.is_empty() || !tbl.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
            continue;
        }
        let get_cols = |c: &Connection| -> Vec<String> {
            c.prepare(&format!("PRAGMA table_info(\"{tbl}\")"))
                .ok()
                .and_then(|mut s| {
                    s.query_map([], |r| r.get::<_, String>(1))
                        .ok()
                        .map(|rows| rows.flatten().collect())
                })
                .unwrap_or_default()
        };
        let src_cols = get_cols(&src_conn);
        let dst_cols = get_cols(&tx);
        let shared: Vec<String> = src_cols
            .into_iter()
            .filter(|c| dst_cols.contains(c))
            .collect();
        if shared.is_empty() {
            continue;
        }
        let col_list = shared
            .iter()
            .map(|c| format!("\"{c}\""))
            .collect::<Vec<_>>()
            .join(", ");
        let placeholders = (1..=shared.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(", ");

        let mut sel = src_conn
            .prepare(&format!("SELECT {col_list} FROM \"{tbl}\""))
            .map_err(|_| HostError::backend("Error leyendo tabla origen."))?;
        let mut ins = tx
            .prepare(&format!(
                "INSERT OR IGNORE INTO \"{tbl}\" ({col_list}) VALUES ({placeholders})"
            ))
            .map_err(|_| HostError::backend("Error preparando inserción en destino."))?;

        let mut inserted = 0usize;
        let mut scanned = 0usize;
        let mut rows = sel
            .query([])
            .map_err(|_| HostError::backend("Error consultando filas origen."))?;
        while let Some(r) = rows
            .next()
            .map_err(|_| HostError::backend("Error iterando filas origen."))?
        {
            scanned += 1;
            let mut vals: Vec<rusqlite::types::Value> = Vec::with_capacity(shared.len());
            for i in 0..shared.len() {
                vals.push(
                    r.get_ref(i)
                        .map(rusqlite::types::Value::from)
                        .unwrap_or(rusqlite::types::Value::Null),
                );
            }
            if let Ok(ch) = ins.execute(rusqlite::params_from_iter(vals)) {
                inserted += ch;
            }
        }
        total_inserted += inserted;
        summary.insert(
            tbl,
            serde_json::json!({ "scanned": scanned, "inserted": inserted, "skipped": scanned.saturating_sub(inserted) }),
        );
    }
    tx.commit()
        .map_err(|_| HostError::backend("No se pudo confirmar la fusión de perfiles."))?;

    Ok(serde_json::json!({
        "merged": true,
        "source_profile": source_profile,
        "target_profile": target_profile,
        "total_inserted": total_inserted,
        "tables": summary,
    }))
}

fn csv_escape_cell(raw: &str) -> String {
    if raw.contains(',') || raw.contains('"') || raw.contains('\n') || raw.contains('\r') {
        format!("\"{}\"", raw.replace('"', "\"\""))
    } else {
        raw.to_string()
    }
}

/// Fase 8 #373: Exports a read-only / audit bundle folder containing clean SQLite DB copies,
/// per-table UTF-8 CSV exports, a Typst-generated executive PDF summary, and a SHA-256 manifest.
pub fn export_audit_readonly_bundle(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    dest_dir: &Path,
) -> HostResult<serde_json::Value> {
    use rusqlite::types::ValueRef;
    use rusqlite::{Connection, OpenFlags};

    fs::create_dir_all(dest_dir)
        .map_err(|_| HostError::backend("No se pudo crear la carpeta destino de auditoría."))?;
    let db_out = dest_dir.join("db");
    let csv_out = dest_dir.join("csv");
    fs::create_dir_all(&db_out)
        .map_err(|_| HostError::backend("No se pudo crear subcarpeta db/."))?;
    fs::create_dir_all(&csv_out)
        .map_err(|_| HostError::backend("No se pudo crear subcarpeta csv/."))?;

    let mut sha256_map: BTreeMap<String, String> = BTreeMap::new();
    let mut table_rows_summary: Vec<serde_json::Value> = Vec::new();
    let mut csv_files_count = 0usize;
    let mut db_files_count = 0usize;

    let db_dir = paths.profile_db_dir(module_id, profile_id);
    if let Ok(entries) = fs::read_dir(&db_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) != Some("db") || !p.is_file() {
                continue;
            }
            let alias = p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("db")
                .to_string();
            let db_copy_path = db_out.join(format!("{alias}.db"));
            let raw_db = fs::read(&p)
                .map_err(|_| HostError::backend("No se pudo leer base SQLite para auditoría."))?;
            crate::plugins::write_file_atomic(&db_copy_path, &raw_db)?;
            sha256_map.insert(format!("db/{alias}.db"), sha256_hex(&raw_db));
            db_files_count += 1;

            let Ok(conn) = Connection::open_with_flags(
                &p,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            ) else {
                continue;
            };
            let tables: Vec<String> = conn
                .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
                .ok()
                .and_then(|mut st| {
                    st.query_map([], |r| r.get::<_, String>(0))
                        .ok()
                        .map(|rows| rows.flatten().collect())
                })
                .unwrap_or_default();

            for tbl in tables {
                if !tbl.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
                    continue;
                }
                let Ok(mut st) = conn.prepare(&format!("SELECT * FROM \"{tbl}\"")) else {
                    continue;
                };
                let cols: Vec<String> = st.column_names().iter().map(|s| s.to_string()).collect();
                let mut csv_lines = Vec::new();
                csv_lines.push(
                    cols.iter()
                        .map(|c| csv_escape_cell(c))
                        .collect::<Vec<_>>()
                        .join(","),
                );
                let mut row_count = 0usize;
                if let Ok(mut rows) = st.query([]) {
                    while let Ok(Some(row)) = rows.next() {
                        row_count += 1;
                        let mut cells = Vec::with_capacity(cols.len());
                        for idx in 0..cols.len() {
                            let s = match row.get_ref_unwrap(idx) {
                                ValueRef::Null => String::new(),
                                ValueRef::Integer(i) => i.to_string(),
                                ValueRef::Real(f) => f.to_string(),
                                ValueRef::Text(b) => String::from_utf8_lossy(b).to_string(),
                                ValueRef::Blob(b) => format!("<blob {} B>", b.len()),
                            };
                            cells.push(csv_escape_cell(&s));
                        }
                        csv_lines.push(cells.join(","));
                    }
                }
                let csv_bytes = format!("{}\n", csv_lines.join("\n")).into_bytes();
                let csv_name = format!("{alias}__{tbl}.csv");
                crate::plugins::write_file_atomic(&csv_out.join(&csv_name), &csv_bytes)?;
                sha256_map.insert(format!("csv/{csv_name}"), sha256_hex(&csv_bytes));
                csv_files_count += 1;
                table_rows_summary.push(serde_json::json!([
                    alias,
                    tbl,
                    row_count,
                    format!("csv/{csv_name}")
                ]));
            }
        }
    }

    let now_iso = chrono::Utc::now().to_rfc3339();
    let pdf_data = serde_json::json!({
        "title": format!("Resumen de Auditoría — {module_id}"),
        "subtitle": format!("Perfil: {profile_id} · Generado: {now_iso}"),
        "columns": ["Base SQLite", "Tabla", "Registros", "Archivo CSV"],
        "rows": table_rows_summary,
    });
    let pdf_opts = crate::plugins::typst_pdf::ExportPdfOptions {
        title: format!("Auditoría {module_id} ({profile_id})"),
        paper: "a4".to_string(),
        pdf_standard: "a-2b".to_string(),
        ..Default::default()
    };
    let mut pdf_generated = false;
    if let Ok(doc) = crate::plugins::typst_pdf::compile_document(
        "@platform/table:1.0",
        &pdf_data,
        &pdf_opts,
        profile_id,
        None,
        None,
        None,
        None,
        vec![],
        false,
        crate::plugins::typst_pdf::MAX_TYPST_JSON_BYTES,
    ) {
        if let Ok(pdf_bytes) = crate::plugins::typst_pdf::export_pdf_bytes(&doc, "a-2b") {
            let pdf_path = dest_dir.join("RESUMEN-AUDITORIA.pdf");
            crate::plugins::write_file_atomic(&pdf_path, &pdf_bytes)?;
            sha256_map.insert("RESUMEN-AUDITORIA.pdf".into(), sha256_hex(&pdf_bytes));
            pdf_generated = true;
        }
    }

    let readme = format!(
        "# Entrega de Auditoría (Solo Lectura)\n\n\
         - **Aplicación:** `{module_id}`\n\
         - **Perfil:** `{profile_id}`\n\
         - **Generado:** `{now_iso}`\n\
         - **Bases SQLite copiadas:** {db_files_count}\n\
         - **Tablas exportadas a CSV:** {csv_files_count}\n\
         - **Resumen PDF/A-2b:** {}\n\n\
         Verificá la integridad de cada archivo contra `manifest-auditoria.json`.\n",
        if pdf_generated {
            "`RESUMEN-AUDITORIA.pdf`"
        } else {
            "No disponible"
        }
    );
    crate::plugins::write_file_atomic(&dest_dir.join("LEEME-AUDITORIA.md"), readme.as_bytes())?;
    sha256_map.insert("LEEME-AUDITORIA.md".into(), sha256_hex(readme.as_bytes()));

    let manifest = serde_json::json!({
        "format": "paltaforma-audit-bundle-v1",
        "module_id": module_id,
        "profile_id": profile_id,
        "created_at": now_iso,
        "db_files": db_files_count,
        "csv_files": csv_files_count,
        "pdf_generated": pdf_generated,
        "sha256": sha256_map,
    });
    let man_bytes = serde_json::to_vec_pretty(&manifest)
        .map_err(|_| HostError::backend("No se pudo serializar manifest-auditoria.json."))?;
    crate::plugins::write_file_atomic(&dest_dir.join("manifest-auditoria.json"), &man_bytes)?;

    Ok(manifest)
}

/// Fase 10 #474: GFS (Grandfather-Father-Son) backup retention keeping the latest `weekly_keep`
/// recent snapshots PLUS 1 snapshot per distinct calendar month (`YYYYMM`) up to `monthly_keep`.
pub fn rotate_auto_backups_gfs(
    backup_dir: &Path,
    prefix: &str,
    weekly_keep: usize,
    monthly_keep: usize,
) -> usize {
    let Ok(rd) = fs::read_dir(backup_dir) else {
        return 0;
    };
    let mut files: Vec<(String, PathBuf)> = rd
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            if !p.is_file() {
                return None;
            }
            let name = p.file_name()?.to_str()?.to_string();
            if name.starts_with(prefix) && name.ends_with(".appbackup") {
                Some((name, p))
            } else {
                None
            }
        })
        .collect();
    // Sort newest first (lexicographic descending on YYYYMMDDTHHMMSSZ suffix)
    files.sort_by(|a, b| b.0.cmp(&a.0));

    let mut kept: std::collections::HashSet<String> = std::collections::HashSet::new();
    for (name, _) in files.iter().take(weekly_keep.max(1)) {
        kept.insert(name.clone());
    }
    let mut seen_months: std::collections::HashSet<String> = std::collections::HashSet::new();
    for (name, _) in &files {
        if seen_months.len() >= monthly_keep {
            break;
        }
        let rest = name.strip_prefix(prefix).unwrap_or(name);
        if rest.len() >= 6 && rest[..6].bytes().all(|b| b.is_ascii_digit()) {
            let ym = rest[..6].to_string();
            if seen_months.insert(ym) {
                kept.insert(name.clone());
            }
        }
    }

    let mut removed = 0usize;
    for (name, p) in &files {
        if !kept.contains(name) && fs::remove_file(p).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// Fase 10 #471: Packs all of `paltaforma` (`config/` + `modules/`) into a single encrypted
/// master migration bundle (`.paltamaster`) for moving to a new computer.
pub fn export_master_migration_bundle(
    paths: &AppPaths,
    dest_path: &Path,
    passphrase: Option<&str>,
) -> HostResult<serde_json::Value> {
    let mut buf = Cursor::new(Vec::<u8>::new());
    let mut sha_map: BTreeMap<String, String> = BTreeMap::new();
    let mut file_count = 0usize;

    {
        let mut zip = ZipWriter::new(&mut buf);
        let opts =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

        fn add_tree(
            zip: &mut ZipWriter<&mut Cursor<Vec<u8>>>,
            opts: SimpleFileOptions,
            root: &Path,
            rel_prefix: &str,
            cur: &Path,
            sha_map: &mut BTreeMap<String, String>,
            file_count: &mut usize,
        ) -> HostResult<()> {
            let Ok(rd) = fs::read_dir(cur) else {
                return Ok(());
            };
            let mut entries: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
            entries.sort();
            for p in entries {
                let Ok(meta) = fs::symlink_metadata(&p) else {
                    continue;
                };
                if meta.file_type().is_symlink() {
                    continue;
                }
                if meta.is_dir() {
                    let dname = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                    if dname == "net_cache" {
                        continue;
                    }
                    add_tree(zip, opts, root, rel_prefix, &p, sha_map, file_count)?;
                } else if meta.is_file() {
                    let fname = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                    if fname == "running.lock" || fname.ends_with("-shm") || fname.ends_with("-wal")
                    {
                        continue;
                    }
                    let Ok(rel) = p.strip_prefix(root) else {
                        continue;
                    };
                    let key = format!("{rel_prefix}/{}", rel.to_string_lossy().replace('\\', "/"));
                    let bytes = if fname.ends_with(".db") {
                        let tmp = root.join(format!("._mig_{}.db", *file_count));
                        if online_backup_file(&p, &tmp).is_ok() {
                            let b = fs::read(&tmp).unwrap_or_default();
                            let _ = fs::remove_file(&tmp);
                            b
                        } else {
                            fs::read(&p).unwrap_or_default()
                        }
                    } else {
                        fs::read(&p).unwrap_or_default()
                    };
                    sha_map.insert(key.clone(), sha256_hex(&bytes));
                    zip.start_file(&key, opts).map_err(|_| {
                        HostError::backend("No se pudo escribir archivo en paquete maestro.")
                    })?;
                    zip.write_all(&bytes).map_err(|_| {
                        HostError::backend("No se pudo volcar archivo en paquete maestro.")
                    })?;
                    *file_count += 1;
                }
            }
            Ok(())
        }

        add_tree(
            &mut zip,
            opts,
            &paths.config_dir(),
            "config",
            &paths.config_dir(),
            &mut sha_map,
            &mut file_count,
        )?;
        add_tree(
            &mut zip,
            opts,
            &paths.modules_dir(),
            "modules",
            &paths.modules_dir(),
            &mut sha_map,
            &mut file_count,
        )?;

        let manifest = serde_json::json!({
            "format": "paltaforma-master-migration-v1",
            "created_at": chrono::Utc::now().to_rfc3339(),
            "host_version": crate::config::HOST_VERSION,
            "file_count": file_count,
            "sha256": sha_map,
        });
        let man_bytes = serde_json::to_vec_pretty(&manifest)
            .map_err(|_| HostError::backend("No se pudo serializar manifest-master.json."))?;
        zip.start_file("manifest-master.json", opts)
            .map_err(|_| HostError::backend("No se pudo escribir manifest-master.json."))?;
        zip.write_all(&man_bytes)
            .map_err(|_| HostError::backend("No se pudo guardar manifest-master.json."))?;
        zip.finish()
            .map_err(|_| HostError::backend("No se pudo cerrar el paquete maestro."))?;
    }

    let raw_zip = buf.into_inner();
    let final_bytes = match passphrase.filter(|s| !s.is_empty()) {
        Some(pass) => encrypt_backup_bytes(&raw_zip, pass)?,
        None => raw_zip,
    };
    let size_bytes = final_bytes.len() as u64;
    crate::plugins::write_file_atomic(dest_path, &final_bytes)?;
    Ok(serde_json::json!({
        "file_count": file_count,
        "size_bytes": size_bytes,
        "encrypted": passphrase.is_some_and(|s| !s.is_empty()),
    }))
}

/// Fase 10 #472: Restores a complete master migration bundle (`.paltamaster`) into `paths`,
/// verifying SHA-256 checksums and rejecting zip-slip entries.
pub fn restore_master_migration_bundle(
    paths: &AppPaths,
    src_path: &Path,
    passphrase: Option<&str>,
) -> HostResult<serde_json::Value> {
    let raw = fs::read(src_path)
        .map_err(|_| HostError::not_found("No se pudo leer el paquete maestro de migración."))?;
    let zip_bytes = if raw.starts_with(ENC_MAGIC) {
        let pass = passphrase.filter(|s| !s.is_empty()).ok_or_else(|| {
            HostError::invalid_params("Este paquete maestro está cifrado; ingresá la contraseña.")
        })?;
        decrypt_backup_bytes(&raw, pass)?
    } else {
        raw
    };

    let mut archive = ZipArchive::new(Cursor::new(zip_bytes)).map_err(|_| {
        HostError::invalid_params("El paquete maestro no es un archivo ZIP válido.")
    })?;

    let mut man_raw = String::new();
    archive
        .by_name("manifest-master.json")
        .map_err(|_| {
            HostError::invalid_params("Falta manifest-master.json en el paquete maestro.")
        })?
        .read_to_string(&mut man_raw)
        .map_err(|_| HostError::invalid_params("manifest-master.json ilegible."))?;
    let man: serde_json::Value = serde_json::from_str(&man_raw)
        .map_err(|_| HostError::invalid_params("manifest-master.json inválido."))?;
    if man.get("format").and_then(|v| v.as_str()) != Some("paltaforma-master-migration-v1") {
        return Err(HostError::invalid_params(
            "Formato de paquete maestro no reconocido.",
        ));
    }
    let expected_map = man
        .get("sha256")
        .and_then(|v| v.as_object())
        .ok_or_else(|| HostError::invalid_params("Falta tabla sha256 en manifest-master.json."))?;

    // Pre-verify every file entry before writing to disk
    let mut staged: Vec<(PathBuf, Vec<u8>)> = Vec::new();
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|_| HostError::invalid_params("Entrada ZIP corrupta en paquete maestro."))?;
        let name = entry.name().replace('\\', "/");
        if name == "manifest-master.json" || entry.is_dir() {
            continue;
        }
        let clean_rel = crate::installer::sanitize_zip_entry_path(&name)?;
        let clean_key = clean_rel.to_string_lossy().replace('\\', "/");
        if !(clean_key.starts_with("config/") || clean_key.starts_with("modules/")) {
            return Err(HostError::permission_denied(format!(
                "Ruta no permitida en paquete maestro: '{clean_key}'."
            )));
        }
        let mut data = Vec::new();
        entry
            .read_to_end(&mut data)
            .map_err(|_| HostError::backend("No se pudo extraer archivo del paquete maestro."))?;
        let expected_sha = expected_map
            .get(&clean_key)
            .and_then(|v| v.as_str())
            .ok_or_else(|| {
                HostError::invalid_params(format!("Archivo sin checksum: {clean_key}"))
            })?;
        if sha256_hex(&data) != expected_sha {
            return Err(HostError::invalid_params(format!(
                "Checksum SHA-256 inválido para '{clean_key}' (paquete dañado)."
            )));
        }
        staged.push((paths.root.join(&clean_rel), data));
    }

    paths.ensure_base_dirs()?;
    for (dest, data) in &staged {
        crate::plugins::write_file_atomic(dest, data)?;
    }

    Ok(serde_json::json!({
        "restored_files": staged.len(),
        "host_version": man.get("host_version").cloned().unwrap_or_default(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{
        default_profiles_map, GrantedScopes, InstalledModuleRecord, SqliteMode, SqliteScope,
    };
    use tempfile::tempdir;

    #[test]
    fn creates_and_restores_appbackup_with_integrity_check_and_no_permission_escalation() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        let mod_id = "org.test.backup";
        let mut sqlite = BTreeMap::new();
        sqlite.insert(
            "principal".into(),
            SqliteScope {
                mode: SqliteMode::ReadWrite,
                max_size_mb: 10,
            },
        );
        let mut store = PermissionsStore::default();
        store.modules.insert(
            mod_id.into(),
            InstalledModuleRecord {
                module_id: mod_id.into(),
                name: "Backup Test".into(),
                summary: "Test".into(),
                category: None,
                keywords: vec![],
                version: "1.0.0".into(),
                entry: "main.py".into(),
                ui_mode: "declarative".into(),
                iframe_entry: None,
                icon: None,
                dependencies: vec![],
                supports_profiles: true,
                profiles: default_profiles_map(),
                installed_at: "2026-12-23T00:00:00Z".into(),
                granted_scopes: GrantedScopes {
                    sqlite,
                    ..Default::default()
                },
                exchange_feeds: Default::default(),
            },
        );
        store.save(&paths.permissions_path()).unwrap();

        let db_path = paths
            .profile_db_dir(mod_id, DEFAULT_PROFILE_ID)
            .join("principal.db");
        fs::create_dir_all(db_path.parent().unwrap()).unwrap();
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE t (x TEXT); INSERT INTO t VALUES ('original'); PRAGMA user_version = 1;",
            )
            .unwrap();
        }

        let backup_zip = dir.path().join("out.appbackup");
        let meta = create_appbackup(&paths, mod_id, &backup_zip).unwrap();
        assert_eq!(meta.module_id, mod_id);
        assert!(!meta.encrypted);

        // Inspect backup before restore (QoL #45)
        let insp = inspect_appbackup(mod_id, &backup_zip, None).unwrap();
        assert!(insp.unlocked);
        assert!(insp.integrity_ok);
        assert!(insp.matches_module);
        assert_eq!(insp.db_files, vec!["principal.db"]);

        let wrong_insp = inspect_appbackup("org.other.app", &backup_zip, None).unwrap();
        assert!(!wrong_insp.matches_module);

        // Mutate DB after backup
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute("UPDATE t SET x = 'mutated'", []).unwrap();
        }

        assert!(restore_appbackup(&paths, "org.other.app", &backup_zip).is_err());

        // Seed an active exchange link involving mod_id/default -> restore MUST pause it (SPEC.md §12.2 #7)
        let mut links = crate::plugins::exchange::ExchangeLinksStore::default();
        links
            .links
            .push(crate::plugins::exchange::ExchangeLinkRecord {
                link_id: "lnk_restore_test".into(),
                source_module_id: mod_id.into(),
                source_profile_id: DEFAULT_PROFILE_ID.into(),
                feed_id: "datos".into(),
                schema: "palta.table/v1".into(),
                target_module_id: "org.other.consumer".into(),
                target_profile_id: DEFAULT_PROFILE_ID.into(),
                status: crate::plugins::exchange::ExchangeLinkStatus::Active,
                created_at: "2026-12-23T00:00:00Z".into(),
                cross_profile: false,
                local_to_net_acknowledged: false,
            });
        links.save(&paths.exchange_links_path()).unwrap();

        restore_appbackup(&paths, mod_id, &backup_zip).unwrap();
        let conn = Connection::open(&db_path).unwrap();
        let val: String = conn.query_row("SELECT x FROM t", [], |r| r.get(0)).unwrap();
        assert_eq!(val, "original");

        let after_restore =
            crate::plugins::exchange::ExchangeLinksStore::load(&paths.exchange_links_path())
                .unwrap();
        assert_eq!(
            after_restore.links[0].status,
            crate::plugins::exchange::ExchangeLinkStatus::Paused
        );
    }

    #[test]
    fn encrypts_and_decrypts_appbackup_and_rejects_wrong_passphrase_or_tamper() {
        let plain = b"PK\x03\x04fake-zip-payload";
        let enc = encrypt_backup_bytes_with_params(plain, "clave-secreta", 1024, 1, 1).unwrap();
        assert!(enc.starts_with(ENC_MAGIC));

        let dec = decrypt_backup_bytes(&enc, "clave-secreta").unwrap();
        assert_eq!(dec, plain);

        // Wrong password fails
        assert!(decrypt_backup_bytes(&enc, "otra-clave").is_err());

        // Tampering with header AAD or ciphertext fails Poly1305 verification
        let mut tampered = enc.clone();
        tampered[22] ^= 0xFF;
        assert!(decrypt_backup_bytes(&tampered, "clave-secreta").is_err());
    }

    #[test]
    fn fase4_sha256_sidecar_row_counts_and_selective_restore() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();
        let mod_id = "org.test.sel";

        let mut store = PermissionsStore::default();
        store.modules.insert(
            mod_id.into(),
            InstalledModuleRecord {
                module_id: mod_id.into(),
                name: "Selectivo".into(),
                summary: "Test".into(),
                category: None,
                keywords: vec![],
                version: "1.0.0".into(),
                entry: "main.py".into(),
                ui_mode: "declarative".into(),
                iframe_entry: None,
                icon: None,
                dependencies: vec![],
                supports_profiles: true,
                profiles: default_profiles_map(),
                installed_at: "2026-12-23T00:00:00Z".into(),
                granted_scopes: GrantedScopes::default(),
                exchange_feeds: Default::default(),
            },
        );
        store.save(&paths.permissions_path()).unwrap();

        let db_path = paths
            .profile_db_dir(mod_id, DEFAULT_PROFILE_ID)
            .join("principal.db");
        fs::create_dir_all(db_path.parent().unwrap()).unwrap();
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch("CREATE TABLE mov (id INT); INSERT INTO mov VALUES (1), (2);")
                .unwrap();
        }
        let settings_path = paths.profile_app_settings_path(mod_id, DEFAULT_PROFILE_ID);
        fs::create_dir_all(settings_path.parent().unwrap()).unwrap();
        fs::write(&settings_path, r#"{"tema":"original"}"#).unwrap();

        let backup_zip = dir.path().join("sel.appbackup");
        create_appbackup(&paths, mod_id, &backup_zip).unwrap();

        // #172: SHA-256 sidecar file
        let sidecar = write_sha256_sidecar(&backup_zip).unwrap();
        assert!(sidecar.is_file());
        let sidecar_txt = fs::read_to_string(&sidecar).unwrap();
        assert!(sidecar_txt.contains("sel.appbackup"));

        // Mutate DB and settings
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute("INSERT INTO mov VALUES (3)", []).unwrap();
        }
        fs::write(&settings_path, r#"{"tema":"modificado"}"#).unwrap();

        // #174: Inspection reports backup vs live row counts
        let mut insp = inspect_appbackup(mod_id, &backup_zip, None).unwrap();
        attach_live_row_counts(&paths, mod_id, DEFAULT_PROFILE_ID, &mut insp);
        assert_eq!(insp.db_row_counts.get("principal.db"), Some(&2));
        assert_eq!(insp.live_db_row_counts.get("principal.db"), Some(&3));

        // #173: Selective restore of ONLY settings leaves DB untouched (3 rows)
        restore_appbackup_selective(
            &paths,
            mod_id,
            DEFAULT_PROFILE_ID,
            &backup_zip,
            None,
            RestoreSelection {
                restore_db: false,
                restore_settings: true,
                restore_files: false,
                restore_templates: false,
            },
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(&settings_path).unwrap(),
            r#"{"tema":"original"}"#
        );
        let conn = Connection::open(&db_path).unwrap();
        let cnt: i64 = conn
            .query_row("SELECT COUNT(*) FROM mov", [], |r| r.get(0))
            .unwrap();
        assert_eq!(cnt, 3);

        // Fase 5 #222: Auto-backup health check finds newest auto backup and verifies integrity
        let auto_dir = dir.path().join("auto");
        fs::create_dir_all(&auto_dir).unwrap();
        let auto_file = auto_dir.join(format!(
            "{mod_id}-{DEFAULT_PROFILE_ID}-auto-20261224T000000Z.appbackup"
        ));
        fs::copy(&backup_zip, &auto_file).unwrap();
        let health = check_latest_auto_backup_health(&auto_dir, mod_id, DEFAULT_PROFILE_ID, None);
        assert_eq!(health["found"], true);
        assert_eq!(health["integrity_ok"], true);

        // Fase 5 #223: Rekey plain -> encrypted -> new password without restoring
        let enc_path = dir.path().join("rekeyed-enc.appbackup");
        let rk1 = rekey_appbackup(&backup_zip, None, Some("clave-uno-123"), &enc_path).unwrap();
        assert_eq!(rk1["now_encrypted"], true);
        let insp_enc = inspect_appbackup(mod_id, &enc_path, Some("clave-uno-123")).unwrap();
        assert!(insp_enc.unlocked && insp_enc.integrity_ok);

        let enc2_path = dir.path().join("rekeyed-dos.appbackup");
        let rk2 = rekey_appbackup(
            &enc_path,
            Some("clave-uno-123"),
            Some("clave-dos-456"),
            &enc2_path,
        )
        .unwrap();
        assert_eq!(rk2["was_encrypted"], true);
        assert_eq!(rk2["now_encrypted"], true);
        assert!(
            inspect_appbackup(mod_id, &enc2_path, Some("clave-dos-456"))
                .unwrap()
                .unlocked
        );

        // Fase 6 #273: Configurable retention rotation (2..=30)
        for i in 1..=5 {
            let p = auto_dir.join(format!(
                "{mod_id}-{DEFAULT_PROFILE_ID}-auto-20261224T00000{i}Z.appbackup"
            ));
            fs::copy(&backup_zip, &p).unwrap();
        }
        let removed = rotate_auto_backups(
            &auto_dir,
            &format!("{mod_id}-{DEFAULT_PROFILE_ID}-auto-"),
            3,
        );
        assert!(removed >= 2);

        // Fase 6 #275: Readable diff report between two .appbackup archives
        let backup_b = dir.path().join("perfil-b.appbackup");
        create_appbackup_for_profile(&paths, mod_id, DEFAULT_PROFILE_ID, &backup_b, None).unwrap();
        let diff = diff_appbackups(&backup_zip, None, &backup_b, None).unwrap();
        assert_eq!(
            diff.db_row_deltas.get("principal.db::mov"),
            Some(&(2, 3, 1))
        );
        assert!(diff.markdown.contains("principal.db::mov"));
        assert!(diff.markdown.contains("+1"));

        // Fase 7 #322, #323, #324, #325: Comment + fast compression + version warning + export all profiles + profile merge
        let noted_bak = dir.path().join("con-nota.appbackup");
        let meta_noted = create_appbackup_with_options(
            &paths,
            mod_id,
            DEFAULT_PROFILE_ID,
            &noted_bak,
            None,
            Some("Antes de cierre anual 2026"),
            "fast",
        )
        .unwrap();
        assert_eq!(
            meta_noted.comment.as_deref(),
            Some("Antes de cierre anual 2026")
        );
        let mut insp_noted = inspect_appbackup(mod_id, &noted_bak, None).unwrap();
        assert_eq!(
            insp_noted.comment.as_deref(),
            Some("Antes de cierre anual 2026")
        );
        insp_noted.module_version = Some("9.9.9".into());
        attach_live_row_counts(&paths, mod_id, DEFAULT_PROFILE_ID, &mut insp_noted);
        assert!(insp_noted.newer_module_version_warning);

        let all_dir = dir.path().join("all-profs");
        let exp_all = export_all_module_profiles_backups(
            &paths,
            mod_id,
            &all_dir,
            None,
            Some("Respaldo masivo"),
            "fast",
        )
        .unwrap();
        assert_eq!(exp_all["count"], 1);

        // #321: Merge profile tables from default into destino
        let dst_db_dir = paths.profile_db_dir(mod_id, "destino");
        fs::create_dir_all(&dst_db_dir).unwrap();
        {
            let c = Connection::open(dst_db_dir.join("principal.db")).unwrap();
            c.execute_batch("CREATE TABLE mov (id INTEGER PRIMARY KEY, desc TEXT); INSERT INTO mov VALUES (1, 'Existente');").unwrap();
        }
        let merge_res = merge_profile_sqlite_tables(
            &paths,
            mod_id,
            DEFAULT_PROFILE_ID,
            "destino",
            "principal",
            &[],
        )
        .unwrap();
        assert_eq!(merge_res["merged"], true);
        assert_eq!(merge_res["total_inserted"], 2);

        // Fase 8 #373: Export read-only audit bundle (DB + CSVs + PDF + manifest)
        let audit_dir = dir.path().join("auditoria_2026");
        let audit_res =
            export_audit_readonly_bundle(&paths, mod_id, DEFAULT_PROFILE_ID, &audit_dir).unwrap();
        assert_eq!(audit_res["db_files"], 1);
        assert_eq!(audit_res["csv_files"], 1);
        assert_eq!(audit_res["pdf_generated"], true);
        assert!(audit_dir.join("db/principal.db").is_file());
        assert!(audit_dir.join("csv/principal__mov.csv").is_file());
        assert!(audit_dir.join("RESUMEN-AUDITORIA.pdf").is_file());
        assert!(audit_dir.join("manifest-auditoria.json").is_file());

        // Fase 10 #471, #472 & #474: Encrypted master migration bundle + GFS backup rotation
        let master_pkg = dir.path().join("todo-paltaforma.paltamaster");
        let exp_m = export_master_migration_bundle(&paths, &master_pkg, Some("clave-maestra-2026"))
            .unwrap();
        assert_eq!(exp_m["encrypted"], true);
        assert!(exp_m["file_count"].as_u64().unwrap() >= 2);

        let dst_dir = tempdir().unwrap();
        let dst_paths = AppPaths::new(dst_dir.path().to_path_buf());
        dst_paths.ensure_base_dirs().unwrap();
        assert!(restore_master_migration_bundle(&dst_paths, &master_pkg, Some("mala")).is_err());
        let rest_m =
            restore_master_migration_bundle(&dst_paths, &master_pkg, Some("clave-maestra-2026"))
                .unwrap();
        assert!(rest_m["restored_files"].as_u64().unwrap() >= 2);
        assert!(dst_paths.permissions_path().is_file());

        let gfs_dir = dir.path().join("gfs");
        fs::create_dir_all(&gfs_dir).unwrap();
        for name in [
            "app-auto-20260110T100000Z.appbackup",
            "app-auto-20260117T100000Z.appbackup",
            "app-auto-20260214T100000Z.appbackup",
            "app-auto-20260221T100000Z.appbackup",
            "app-auto-20260307T100000Z.appbackup",
            "app-auto-20260314T100000Z.appbackup",
        ] {
            fs::write(gfs_dir.join(name), b"x").unwrap();
        }
        let removed = rotate_auto_backups_gfs(&gfs_dir, "app-auto-", 2, 3);
        assert!(removed >= 1);
        // Must keep newest 2 (March) + at least 1 Feb + 1 Jan
        assert!(gfs_dir
            .join("app-auto-20260117T100000Z.appbackup")
            .is_file());
        assert!(gfs_dir
            .join("app-auto-20260221T100000Z.appbackup")
            .is_file());
        assert!(gfs_dir
            .join("app-auto-20260314T100000Z.appbackup")
            .is_file());
    }
}
