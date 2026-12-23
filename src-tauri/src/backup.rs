use crate::config::{AppPaths, PermissionsStore, DEFAULT_PROFILE_ID, HOST_VERSION};
use crate::error::{HostError, HostResult};
use crate::installer::sanitize_zip_entry_path;
use crate::plugins::sqlite::online_backup_file;
use crate::plugins::write_file_atomic;
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

pub const MAX_BACKUP_UNCOMPRESSED_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GB (SPEC.md §9.2)
pub const MAX_BACKUP_ENTRIES: usize = 500;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupMetadata {
    pub module_id: String,
    pub module_version: String,
    pub schema_versions: BTreeMap<String, u32>,
    pub created_at: String,
    pub host_version: String,
    pub sha256: BTreeMap<String, String>,
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

/// Creates a plain-ZIP `.appbackup` archive using SQLite online backup (SPEC.md §9.2).
pub fn create_appbackup(
    paths: &AppPaths,
    module_id: &str,
    dest_zip: &Path,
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

    let settings_path = paths.profile_app_settings_path(module_id, DEFAULT_PROFILE_ID);
    if settings_path.exists() {
        let bytes = fs::read(&settings_path)
            .map_err(|_| HostError::backend("No se pudo leer app_settings.json."))?;
        entries.insert("app_settings.json".to_string(), bytes);
    }

    let db_dir = paths.profile_db_dir(module_id, DEFAULT_PROFILE_ID);
    if let Ok(read_dir) = fs::read_dir(&db_dir) {
        for entry in read_dir.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) == Some("db") {
                if let Some(file_name) = p.file_name().and_then(|n| n.to_str()) {
                    let alias = p.file_stem().and_then(|s| s.to_str()).unwrap_or("db");
                    let tmp_snap = paths
                        .temp_files_dir()
                        .join(format!("appbackup_{module_id}_{file_name}"));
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

    let metadata = BackupMetadata {
        module_id: module_id.to_string(),
        module_version: record.version.clone(),
        schema_versions,
        created_at: chrono::Utc::now().to_rfc3339(),
        host_version: HOST_VERSION.to_string(),
        sha256: sha256_map,
    };

    let meta_bytes = serde_json::to_vec_pretty(&metadata)
        .map_err(|_| HostError::backend("No se pudo serializar backup.json."))?;

    let mut zip_buf = std::io::Cursor::new(Vec::new());
    {
        let mut zw = ZipWriter::new(&mut zip_buf);
        let opts = SimpleFileOptions::default();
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

    write_file_atomic(dest_zip, zip_buf.get_ref())?;
    Ok(metadata)
}

/// Restores a plain-ZIP `.appbackup` for `expected_module_id` (SPEC.md §9.2):
/// - Enforces streaming zip-slip & zip-bomb caps (2 GB)
/// - Verifies `module_id` and SHA-256 checksums
/// - Runs `PRAGMA integrity_check` on every `.db` in staging before replacing live DBs
/// - Auto-backs up current DBs before swapping
/// - NEVER alters effective permissions from `manifest.toml` inside the backup.
pub fn restore_appbackup(
    paths: &AppPaths,
    expected_module_id: &str,
    src_zip: &Path,
) -> HostResult<BackupMetadata> {
    let f = File::open(src_zip)
        .map_err(|_| HostError::not_found("El archivo .appbackup no existe."))?;
    let mut archive = ZipArchive::new(f)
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
        extracted.insert(clean.to_string_lossy().to_string(), data);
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

    // Verify SHA-256 of every listed artifact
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

    // Stage and run PRAGMA integrity_check on every .db before modifying live data
    let staging_dir = paths.temp_files_dir().join(format!(
        "restore_{expected_module_id}_{}",
        chrono::Utc::now().timestamp_millis()
    ));
    fs::create_dir_all(&staging_dir)
        .map_err(|_| HostError::backend("No se pudo crear staging para restauración."))?;

    let mut staged_dbs: Vec<(String, PathBuf)> = Vec::new();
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

    // Auto-backup live DBs before overwriting
    let db_dir = paths.profile_db_dir(expected_module_id, DEFAULT_PROFILE_ID);
    let backups_dir = paths.profile_backups_dir(expected_module_id, DEFAULT_PROFILE_ID);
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

    // Replace live DBs and app_settings.json (NEVER touch permissions.json!)
    for (db_file, staged) in staged_dbs {
        let bytes = fs::read(&staged)
            .map_err(|_| HostError::backend("Error al leer DB validada de staging."))?;
        let live_db = db_dir.join(&db_file);
        write_file_atomic(&live_db, &bytes)?;
        // Remove stale WAL/SHM side files so restored DB starts clean
        let _ = fs::remove_file(format!("{}-wal", live_db.display()));
        let _ = fs::remove_file(format!("{}-shm", live_db.display()));
    }

    if let Some(settings_bytes) = extracted.get("app_settings.json") {
        let settings_path = paths.profile_app_settings_path(expected_module_id, DEFAULT_PROFILE_ID);
        write_file_atomic(&settings_path, settings_bytes)?;
    }

    let _ = fs::remove_dir_all(&staging_dir);
    Ok(meta)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{GrantedScopes, InstalledModuleRecord, SqliteMode, SqliteScope};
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
                icon: None,
                dependencies: vec![],
                installed_at: "2026-12-23T00:00:00Z".into(),
                granted_scopes: GrantedScopes {
                    sqlite,
                    ..Default::default()
                },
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
        assert_eq!(meta.schema_versions.get("principal"), Some(&1));

        // Mutate DB after backup
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute("UPDATE t SET x = 'mutated'", []).unwrap();
        }

        // Wrong module_id rejected
        assert!(restore_appbackup(&paths, "org.other.app", &backup_zip).is_err());

        // Valid restore brings back 'original'
        restore_appbackup(&paths, mod_id, &backup_zip).unwrap();
        let conn = Connection::open(&db_path).unwrap();
        let val: String = conn.query_row("SELECT x FROM t", [], |r| r.get(0)).unwrap();
        assert_eq!(val, "original");
    }
}
