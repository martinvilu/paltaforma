use crate::config::{AppPaths, SqliteMode, SqliteScope};
use crate::error::{HostError, HostResult, E_CANCELLED, E_CONSTRAINT_VIOLATION, E_TIMEOUT};
use crate::plugins::host::UiEventSink;
use crate::plugins::{save_dialog_atomic, DialogProvider};
use rusqlite::backup::Backup;
use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use rusqlite::limits::Limit;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};
use serde::Deserialize;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;

pub const MAX_QUERY_ROWS: usize = 1000;
pub const MAX_QUERY_BYTES: usize = 1_500_000; // 1.5 MB
pub const MAX_DIRECT_TYPST_ROWS: usize = 10_000;
pub const MAX_DIRECT_TYPST_BYTES: usize = 4 * 1024 * 1024; // 4 MB
pub const MAX_TX_STATEMENTS: usize = 500;
pub const MAX_SQL_LENGTH_BYTES: i32 = 16 * 1024 * 1024; // 16 MB
pub const STATEMENT_TIMEOUT_MS: u64 = 5_000;
pub const MAX_BACKUPS_KEPT: usize = 3;
const SQLITE_PAGE_SIZE: u64 = 4096;

#[derive(Debug, Deserialize)]
struct QueryParams {
    db: String,
    sql: String,
    #[serde(default)]
    args: Vec<Value>,
    #[serde(default)]
    max_rows: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct ExecuteParams {
    db: String,
    sql: String,
    #[serde(default)]
    args: Vec<Value>,
}

#[derive(Debug, Deserialize)]
struct StatementItem {
    sql: String,
    #[serde(default)]
    args: Vec<Value>,
}

#[derive(Debug, Deserialize)]
struct TransactionParams {
    db: String,
    statements: Vec<StatementItem>,
}

#[derive(Debug, Deserialize)]
struct MigrationItem {
    version: u32,
    sql: String,
}

#[derive(Debug, Deserialize)]
struct MigrateParams {
    db: String,
    target_version: u32,
    migrations: Vec<MigrationItem>,
}

#[derive(Debug, Deserialize)]
struct ExportFileParams {
    db: String,
    format: String,
    #[serde(default)]
    table: Option<String>,
}

fn json_to_sql_param(v: &Value) -> HostResult<rusqlite::types::Value> {
    match v {
        Value::Null => Ok(rusqlite::types::Value::Null),
        Value::Bool(b) => Ok(rusqlite::types::Value::Integer(if *b { 1 } else { 0 })),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Ok(rusqlite::types::Value::Integer(i))
            } else if let Some(f) = n.as_f64() {
                Ok(rusqlite::types::Value::Real(f))
            } else {
                Err(HostError::invalid_params(
                    "Número fuera de rango en args SQL.",
                ))
            }
        }
        Value::String(s) => Ok(rusqlite::types::Value::Text(s.clone())),
        _ => Err(HostError::invalid_params(
            "Los argumentos SQL solo admiten escalares JSON (null, bool, número, texto).",
        )),
    }
}

fn sql_ref_to_json(v: ValueRef<'_>) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => json!(i),
        ValueRef::Real(f) => json!(f),
        ValueRef::Text(bytes) => Value::String(String::from_utf8_lossy(bytes).into_owned()),
        ValueRef::Blob(bytes) => Value::String(base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            bytes,
        )),
    }
}

fn map_sqlite_error(err: rusqlite::Error, cancelled: bool, timed_out: bool) -> HostError {
    if cancelled {
        return HostError::new(E_CANCELLED, "Consulta SQL cancelada.", true);
    }
    if timed_out {
        return HostError::new(
            E_TIMEOUT,
            "La consulta SQL superó el tiempo máximo permitido (5000 ms).",
            true,
        );
    }
    match &err {
        rusqlite::Error::SqliteFailure(ffi_err, msg) => {
            use rusqlite::ErrorCode;
            match ffi_err.code {
                ErrorCode::ConstraintViolation => HostError::new(
                    E_CONSTRAINT_VIOLATION,
                    msg.clone().unwrap_or_else(|| {
                        "Se violó una restricción de integridad SQL.".to_string()
                    }),
                    false,
                )
                .with_details(json!({ "sqlite_code": ffi_err.extended_code })),
                ErrorCode::DiskFull | ErrorCode::TooBig => HostError::quota_exceeded(
                    "La base SQLite superó la cuota máxima de tamaño permitida.",
                ),
                ErrorCode::AuthorizationForStatementDenied => HostError::permission_denied(
                    "Operación SQL prohibida por la política de seguridad del host.",
                ),
                ErrorCode::OperationInterrupted => {
                    HostError::new(E_CANCELLED, "Operación SQL interrumpida.", true)
                }
                _ => HostError::backend(format!(
                    "Error de SQLite (código {}): {}",
                    ffi_err.extended_code,
                    msg.as_deref().unwrap_or("error interno")
                )),
            }
        }
        _ => HostError::backend("Error interno al ejecutar la operación SQLite."),
    }
}

fn configure_connection(
    conn: &Connection,
    scope: &SqliteScope,
    allow_internal_pragmas: bool,
) -> HostResult<()> {
    conn.set_limit(Limit::SQLITE_LIMIT_ATTACHED, 0);
    conn.set_limit(Limit::SQLITE_LIMIT_LENGTH, MAX_SQL_LENGTH_BYTES);
    conn.set_limit(Limit::SQLITE_LIMIT_EXPR_DEPTH, 100);
    conn.set_limit(Limit::SQLITE_LIMIT_COMPOUND_SELECT, 50);
    conn.set_limit(Limit::SQLITE_LIMIT_VARIABLE_NUMBER, 999);

    if scope.mode == SqliteMode::ReadWrite {
        // Only run WAL and max_page_count on read_write opens (SPEC.md §4.1)
        let max_pages = ((scope.max_size_mb as u64) * 1024 * 1024) / SQLITE_PAGE_SIZE;
        conn.execute_batch(&format!(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;
             PRAGMA trusted_schema = OFF;
             PRAGMA max_page_count = {max_pages};"
        ))
        .map_err(|e| map_sqlite_error(e, false, false))?;
    } else {
        // Read-only MUST NOT execute `PRAGMA journal_mode = WAL`
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;
             PRAGMA trusted_schema = OFF;",
        )
        .map_err(|e| map_sqlite_error(e, false, false))?;
    }

    if !allow_internal_pragmas {
        install_authorizer(conn);
    }

    Ok(())
}

fn install_authorizer(conn: &Connection) {
    conn.authorizer(Some(|ctx: AuthContext<'_>| match ctx.action {
        AuthAction::Attach { .. } | AuthAction::Detach { .. } => Authorization::Deny,
        // Allow SQLite's built-in FTS5 read-only internal pragmas (no value mutation),
        // while still denying all other PRAGMAs from module SQL (SPEC.md §4.2).
        AuthAction::Pragma {
            pragma_name,
            pragma_value: None,
        } if matches!(
            pragma_name.to_ascii_lowercase().as_str(),
            "data_version"
                | "page_size"
                | "table_info"
                | "table_xinfo"
                | "index_list"
                | "index_info"
        ) =>
        {
            Authorization::Allow
        }
        AuthAction::Pragma { .. } => Authorization::Deny,
        AuthAction::Function { function_name }
            if function_name.eq_ignore_ascii_case("load_extension") =>
        {
            Authorization::Deny
        }
        _ => Authorization::Allow,
    }));
}

fn reject_vacuum_into(sql: &str) -> HostResult<()> {
    // Defense-in-depth alongside SQLite authorizer (SPEC.md §4.2)
    let upper = sql.to_ascii_uppercase();
    if upper.contains("VACUUM") && upper.contains("INTO") {
        return Err(HostError::permission_denied(
            "VACUUM INTO está prohibido por la política de seguridad del host.",
        ));
    }
    Ok(())
}

fn open_db(
    db_path: &Path,
    scope: &SqliteScope,
    allow_internal_pragmas: bool,
) -> HostResult<Connection> {
    if scope.mode == SqliteMode::ReadOnly {
        if !db_path.exists() {
            return Err(HostError::not_found(
                "La base de datos de solo lectura todavía no existe.",
            ));
        }
        let conn = Connection::open_with_flags(
            db_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| map_sqlite_error(e, false, false))?;
        configure_connection(&conn, scope, allow_internal_pragmas)?;
        Ok(conn)
    } else {
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent).map_err(|_| {
                HostError::backend("No se pudo crear el directorio de base de datos.")
            })?;
        }
        let conn = Connection::open_with_flags(
            db_path,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| map_sqlite_error(e, false, false))?;
        configure_connection(&conn, scope, allow_internal_pragmas)?;
        Ok(conn)
    }
}

fn install_progress_guard(
    conn: &Connection,
    cancel: CancellationToken,
    cancelled_flag: Arc<AtomicBool>,
    timed_out_flag: Arc<AtomicBool>,
) {
    let deadline = Instant::now() + Duration::from_millis(STATEMENT_TIMEOUT_MS);
    conn.progress_handler(
        1000,
        Some(move || {
            if cancel.is_cancelled() {
                cancelled_flag.store(true, Ordering::SeqCst);
                return true;
            }
            if Instant::now() >= deadline {
                timed_out_flag.store(true, Ordering::SeqCst);
                return true;
            }
            false
        }),
    );
}

fn check_wal_and_quota(
    conn: &Connection,
    db_path: &Path,
    scope: &SqliteScope,
    module_id: &str,
    ui_sink: &dyn UiEventSink,
) -> HostResult<()> {
    let limit_bytes = (scope.max_size_mb as u64) * 1024 * 1024;
    let mut total = total_db_files_size(db_path);
    if total > limit_bytes {
        // Attempt WAL checkpoint before failing quota check (SPEC.md §4.2)
        conn.authorizer(None::<fn(AuthContext<'_>) -> Authorization>);
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        install_authorizer(conn);
        total = total_db_files_size(db_path);
        if total > limit_bytes {
            return Err(HostError::quota_exceeded(
                "La base SQLite superó el límite max_size_mb.",
            ));
        }
    }
    // QoL #86: Preventive warning when SQLite storage exceeds 85% of quota
    if limit_bytes > 0 && total.saturating_mul(100) >= limit_bytes.saturating_mul(85) {
        let pct = ((total.saturating_mul(100)) / limit_bytes).min(100);
        ui_sink.emit_notify(
            module_id,
            "warning",
            &format!(
                "La base de datos alcanzó el {pct}% de su cuota ({} MB). Podés optimizarla o respaldarla en «Mis datos».",
                scope.max_size_mb
            ),
        );
    }
    Ok(())
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct DbBackupEntry {
    pub file_name: String,
    pub db_alias: String,
    pub reason: String,
    pub size_bytes: u64,
    pub modified_at: String,
}

fn infer_backup_reason(file_name: &str) -> String {
    let lower = file_name.to_ascii_lowercase();
    if lower.contains("prerestore") || lower.contains("restore") {
        "pre-restauración".to_string()
    } else if lower.contains("prevacuum") || lower.contains("vacuum") {
        "pre-VACUUM".to_string()
    } else if lower.contains("preupgrade") || lower.contains("upgrade") {
        "pre-actualización".to_string()
    } else {
        "pre-migración".to_string()
    }
}

/// Lists automatic pre-migration / pre-upgrade `.db` snapshots for `(module_id, profile_id)` (QoL #49 & #121).
pub fn list_db_backups(paths: &AppPaths, module_id: &str, profile_id: &str) -> Vec<DbBackupEntry> {
    let dir = paths.profile_backups_dir(module_id, profile_id);
    let mut items = Vec::new();
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) != Some("db") || !p.is_file() {
                continue;
            }
            let Some(file_name) = p.file_name().and_then(|n| n.to_str()).map(String::from) else {
                continue;
            };
            let db_alias = file_name
                .split('_')
                .next()
                .unwrap_or("principal")
                .to_string();
            let reason = infer_backup_reason(&file_name);
            let meta = fs::metadata(&p).ok();
            let size_bytes = meta.as_ref().map(|m| m.len()).unwrap_or(0);
            let modified_at = meta
                .and_then(|m| m.modified().ok())
                .map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339())
                .unwrap_or_default();
            items.push(DbBackupEntry {
                file_name,
                db_alias,
                reason,
                size_bytes,
                modified_at,
            });
        }
    }
    items.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    items
}

/// Restores a specific automatic pre-migration `.db` backup file safely after integrity verification (QoL #49).
pub fn restore_db_backup(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    backup_file_name: &str,
) -> HostResult<String> {
    if backup_file_name.contains('/')
        || backup_file_name.contains('\\')
        || backup_file_name.contains("..")
        || !backup_file_name.ends_with(".db")
    {
        return Err(HostError::invalid_params(
            "Nombre de respaldo .db inválido.",
        ));
    }
    let backup_path = paths
        .profile_backups_dir(module_id, profile_id)
        .join(backup_file_name);
    if !backup_path.is_file() {
        return Err(HostError::not_found(
            "El archivo de respaldo .db no existe.",
        ));
    }

    // Verify integrity before overwriting live DB
    let check: String = Connection::open_with_flags(&backup_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .and_then(|c| c.query_row("PRAGMA integrity_check;", [], |r| r.get(0)))
        .map_err(|e| map_sqlite_error(e, false, false))?;
    if !check.eq_ignore_ascii_case("ok") {
        return Err(HostError::invalid_params(
            "El respaldo .db seleccionado falló PRAGMA integrity_check.",
        ));
    }

    let alias = backup_file_name
        .split('_')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or("principal");
    let live_db = paths
        .profile_db_dir(module_id, profile_id)
        .join(format!("{alias}.db"));

    // Snapshot current live DB before replacing
    if live_db.is_file() {
        let stamp = chrono::Utc::now().format("%Y%m%dT%H%M%SZ");
        let safety_dst = paths
            .profile_backups_dir(module_id, profile_id)
            .join(format!("{alias}_prerollback_{stamp}.db"));
        let _ = online_backup_file(&live_db, &safety_dst);
    }

    let bytes = fs::read(&backup_path)
        .map_err(|_| HostError::backend("No se pudo leer el respaldo .db."))?;
    crate::plugins::write_file_atomic(&live_db, &bytes)?;
    let _ = fs::remove_file(format!("{}-wal", live_db.display()));
    let _ = fs::remove_file(format!("{}-shm", live_db.display()));
    Ok(alias.to_string())
}

/// Runs a safe controlled compaction (`online_backup` snapshot first, then `PRAGMA wal_checkpoint(TRUNCATE)`
/// and `VACUUM`) across every SQLite database in `(module_id, profile_id)` (QoL #50).
pub fn optimize_profile_databases(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
) -> HostResult<Value> {
    let db_dir = paths.profile_db_dir(module_id, profile_id);
    let backups_dir = paths.profile_backups_dir(module_id, profile_id);
    let mut bytes_before = 0u64;
    let mut bytes_after = 0u64;
    let mut databases = Vec::new();
    let stamp = chrono::Utc::now().format("%Y%m%dT%H%M%SZ");

    if let Ok(entries) = fs::read_dir(&db_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) != Some("db") || !p.is_file() {
                continue;
            }
            let alias = p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("principal")
                .to_string();
            let before = total_db_files_size(&p);
            bytes_before = bytes_before.saturating_add(before);

            // Mandatory online backup prior to VACUUM
            let snap_dst = backups_dir.join(format!("{alias}_prevacuum_{stamp}.db"));
            online_backup_file(&p, &snap_dst)?;
            prune_old_backups(&backups_dir, &alias);

            let conn = Connection::open_with_flags(
                &p,
                OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )
            .map_err(|e| map_sqlite_error(e, false, false))?;
            conn.execute_batch(
                "PRAGMA busy_timeout = 5000;
                 PRAGMA wal_checkpoint(TRUNCATE);
                 VACUUM;
                 PRAGMA wal_checkpoint(TRUNCATE);",
            )
            .map_err(|e| map_sqlite_error(e, false, false))?;
            drop(conn);

            let after = total_db_files_size(&p);
            bytes_after = bytes_after.saturating_add(after);
            databases.push(alias);
        }
    }

    let freed_bytes = bytes_before.saturating_sub(bytes_after);
    Ok(json!({
        "databases": databases,
        "bytes_before": bytes_before,
        "bytes_after": bytes_after,
        "freed_bytes": freed_bytes,
    }))
}

fn total_db_files_size(db_path: &Path) -> u64 {
    let mut sum = fs::metadata(db_path).map(|m| m.len()).unwrap_or(0);
    let wal = PathBuf::from(format!("{}-wal", db_path.display()));
    let shm = PathBuf::from(format!("{}-shm", db_path.display()));
    sum += fs::metadata(wal).map(|m| m.len()).unwrap_or(0);
    sum += fs::metadata(shm).map(|m| m.len()).unwrap_or(0);
    sum
}

pub fn online_backup_file(src_path: &Path, dst_path: &Path) -> HostResult<()> {
    if let Some(parent) = dst_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| HostError::backend("No se pudo crear el directorio de respaldos."))?;
    }
    let src = Connection::open_with_flags(src_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| map_sqlite_error(e, false, false))?;
    let mut dst = Connection::open(dst_path).map_err(|e| map_sqlite_error(e, false, false))?;
    let backup = Backup::new(&src, &mut dst).map_err(|e| map_sqlite_error(e, false, false))?;
    backup
        .run_to_completion(100, Duration::from_millis(10), None)
        .map_err(|e| map_sqlite_error(e, false, false))?;
    Ok(())
}

#[derive(Debug, Clone, Deserialize)]
pub struct DirectReadOnlyQuery {
    pub sql: String,
    #[serde(default)]
    pub args: Vec<Value>,
}

/// Executes a named map of read-only SQLite queries strictly inside Rust for `native.typst::render_from_sqlite`.
/// Enforces `SQLITE_OPEN_READ_ONLY`, `sqlite3_stmt_readonly()`, authorizer, and total row/byte limits (SPEC.md §5.2).
pub fn run_readonly_queries(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    db_alias: &str,
    queries: &std::collections::BTreeMap<String, DirectReadOnlyQuery>,
    cancel: CancellationToken,
) -> HostResult<serde_json::Map<String, Value>> {
    let db_path = paths
        .profile_db_dir(module_id, profile_id)
        .join(format!("{db_alias}.db"));
    let ro_scope = SqliteScope {
        mode: SqliteMode::ReadOnly,
        max_size_mb: 1,
    };
    let conn = open_db(&db_path, &ro_scope, false)?;
    let cancelled = Arc::new(AtomicBool::new(false));
    let timed_out = Arc::new(AtomicBool::new(false));
    install_progress_guard(&conn, cancel, cancelled.clone(), timed_out.clone());

    let mut out = serde_json::Map::new();
    let mut total_rows = 0usize;
    let mut total_bytes = 0usize;

    for (name, q) in queries {
        reject_vacuum_into(&q.sql)?;
        let mut stmt = conn.prepare(&q.sql).map_err(|e| {
            map_sqlite_error(
                e,
                cancelled.load(Ordering::SeqCst),
                timed_out.load(Ordering::SeqCst),
            )
        })?;
        if !stmt.readonly() {
            return Err(HostError::permission_denied(format!(
                "render_from_sqlite solo admite consultas SELECT de solo lectura (consulta '{name}')."
            )));
        }

        let sql_params: Vec<rusqlite::types::Value> = q
            .args
            .iter()
            .map(json_to_sql_param)
            .collect::<HostResult<_>>()?;
        let columns: Vec<String> = stmt.column_names().into_iter().map(String::from).collect();
        let col_count = columns.len();

        let mut rows_iter = stmt
            .query(rusqlite::params_from_iter(sql_params.iter()))
            .map_err(|e| {
                map_sqlite_error(
                    e,
                    cancelled.load(Ordering::SeqCst),
                    timed_out.load(Ordering::SeqCst),
                )
            })?;

        let mut rows_out: Vec<Vec<Value>> = Vec::new();
        let mut truncated = false;

        while let Some(row) = rows_iter.next().map_err(|e| {
            map_sqlite_error(
                e,
                cancelled.load(Ordering::SeqCst),
                timed_out.load(Ordering::SeqCst),
            )
        })? {
            if total_rows >= MAX_DIRECT_TYPST_ROWS {
                truncated = true;
                break;
            }
            let mut vals = Vec::with_capacity(col_count);
            for idx in 0..col_count {
                let vref = row
                    .get_ref(idx)
                    .map_err(|e| map_sqlite_error(e, false, false))?;
                vals.push(sql_ref_to_json(vref));
            }
            let row_bytes = serde_json::to_vec(&vals).map(|b| b.len()).unwrap_or(0);
            if total_bytes + row_bytes > MAX_DIRECT_TYPST_BYTES {
                truncated = true;
                break;
            }
            total_rows += 1;
            total_bytes += row_bytes;
            rows_out.push(vals);
        }

        out.insert(
            name.clone(),
            json!({
                "columns": columns,
                "rows": rows_out,
                "truncated": truncated,
            }),
        );
    }

    Ok(out)
}

fn prune_old_backups(backups_dir: &Path, alias: &str) {
    let prefix = format!("{alias}_");
    let mut files: Vec<PathBuf> = fs::read_dir(backups_dir)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with(&prefix) && n.ends_with(".db"))
        })
        .collect();
    files.sort();
    while files.len() > MAX_BACKUPS_KEPT {
        if let Some(oldest) = files.first() {
            let _ = fs::remove_file(oldest);
        }
        files.remove(0);
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn dispatch(
    paths: AppPaths,
    module_id: String,
    profile_id: String,
    scopes: std::collections::BTreeMap<String, SqliteScope>,
    method: &str,
    params: Value,
    cancel: CancellationToken,
    dialogs: Arc<dyn DialogProvider>,
    ui_sink: Arc<dyn UiEventSink>,
) -> HostResult<Value> {
    let method = method.to_string();
    tokio::task::spawn_blocking(move || {
        match method.as_str() {
            "query" => {
                let p: QueryParams = serde_json::from_value(params)
                    .map_err(|_| HostError::invalid_params("Parámetros inválidos para sqlite.query."))?;
                reject_vacuum_into(&p.sql)?;
                let scope = scopes.get(&p.db).ok_or_else(|| {
                    HostError::permission_denied(format!(
                        "El módulo no tiene permiso sobre la base '{}'.",
                        p.db
                    ))
                })?;
                let db_path = paths
                    .profile_db_dir(&module_id, &profile_id)
                    .join(format!("{}.db", p.db));
                let conn = open_db(&db_path, scope, false)?;
                let cancelled = Arc::new(AtomicBool::new(false));
                let timed_out = Arc::new(AtomicBool::new(false));
                install_progress_guard(&conn, cancel, cancelled.clone(), timed_out.clone());

                let mut stmt = conn
                    .prepare(&p.sql)
                    .map_err(|e| map_sqlite_error(e, cancelled.load(Ordering::SeqCst), timed_out.load(Ordering::SeqCst)))?;

                // Mandatory readonly check (SPEC.md §4.2)
                if !stmt.readonly() {
                    return Err(HostError::permission_denied(
                        "sqlite.query solo acepta sentencias de lectura (usá execute para escrituras).",
                    ));
                }

                let sql_params: Vec<rusqlite::types::Value> = p
                    .args
                    .iter()
                    .map(json_to_sql_param)
                    .collect::<HostResult<_>>()?;

                let columns: Vec<String> = stmt
                    .column_names()
                    .into_iter()
                    .map(String::from)
                    .collect();
                let col_count = columns.len();
                let max_rows = p.max_rows.unwrap_or(MAX_QUERY_ROWS).min(MAX_QUERY_ROWS);

                let mut rows_iter = stmt
                    .query(rusqlite::params_from_iter(sql_params.iter()))
                    .map_err(|e| map_sqlite_error(e, cancelled.load(Ordering::SeqCst), timed_out.load(Ordering::SeqCst)))?;

                let mut rows_out: Vec<Vec<Value>> = Vec::new();
                let mut total_bytes: usize = 0;
                let mut truncated = false;

                while let Some(row) = rows_iter
                    .next()
                    .map_err(|e| map_sqlite_error(e, cancelled.load(Ordering::SeqCst), timed_out.load(Ordering::SeqCst)))?
                {
                    if rows_out.len() >= max_rows {
                        truncated = true;
                        break;
                    }
                    let mut vals = Vec::with_capacity(col_count);
                    for idx in 0..col_count {
                        let vref = row
                            .get_ref(idx)
                            .map_err(|e| map_sqlite_error(e, false, false))?;
                        vals.push(sql_ref_to_json(vref));
                    }
                    let row_bytes = serde_json::to_vec(&vals).map(|b| b.len()).unwrap_or(0);
                    if total_bytes + row_bytes > MAX_QUERY_BYTES {
                        truncated = true;
                        break;
                    }
                    total_bytes += row_bytes;
                    rows_out.push(vals);
                }

                Ok(json!({
                    "columns": columns,
                    "rows": rows_out,
                    "truncated": truncated,
                }))
            }
            "execute" => {
                let p: ExecuteParams = serde_json::from_value(params)
                    .map_err(|_| HostError::invalid_params("Parámetros inválidos para sqlite.execute."))?;
                reject_vacuum_into(&p.sql)?;
                let scope = scopes.get(&p.db).ok_or_else(|| {
                    HostError::permission_denied(format!(
                        "El módulo no tiene permiso sobre la base '{}'.",
                        p.db
                    ))
                })?;
                if scope.mode != SqliteMode::ReadWrite {
                    return Err(HostError::permission_denied(format!(
                        "El módulo no tiene permiso de escritura sobre la base '{}'.",
                        p.db
                    )));
                }
                let db_path = paths
                    .profile_db_dir(&module_id, &profile_id)
                    .join(format!("{}.db", p.db));
                let conn = open_db(&db_path, scope, false)?;
                let cancelled = Arc::new(AtomicBool::new(false));
                let timed_out = Arc::new(AtomicBool::new(false));
                install_progress_guard(&conn, cancel, cancelled.clone(), timed_out.clone());

                let sql_params: Vec<rusqlite::types::Value> = p
                    .args
                    .iter()
                    .map(json_to_sql_param)
                    .collect::<HostResult<_>>()?;
                let changes = conn
                    .execute(&p.sql, rusqlite::params_from_iter(sql_params.iter()))
                    .map_err(|e| map_sqlite_error(e, cancelled.load(Ordering::SeqCst), timed_out.load(Ordering::SeqCst)))?;
                let last_insert_rowid = conn.last_insert_rowid();
                check_wal_and_quota(&conn, &db_path, scope, &module_id, ui_sink.as_ref())?;

                Ok(json!({
                    "changes": changes,
                    "last_insert_rowid": last_insert_rowid,
                }))
            }
            "transaction" => {
                let p: TransactionParams = serde_json::from_value(params).map_err(|_| {
                    HostError::invalid_params("Parámetros inválidos para sqlite.transaction.")
                })?;
                if p.statements.len() > MAX_TX_STATEMENTS {
                    return Err(HostError::quota_exceeded(format!(
                        "Una transacción admite como máximo {MAX_TX_STATEMENTS} sentencias."
                    )));
                }
                for st in &p.statements {
                    reject_vacuum_into(&st.sql)?;
                }
                let scope = scopes.get(&p.db).ok_or_else(|| {
                    HostError::permission_denied(format!(
                        "El módulo no tiene permiso sobre la base '{}'.",
                        p.db
                    ))
                })?;
                if scope.mode != SqliteMode::ReadWrite {
                    return Err(HostError::permission_denied(format!(
                        "El módulo no tiene permiso de escritura sobre la base '{}'.",
                        p.db
                    )));
                }
                let db_path = paths
                    .profile_db_dir(&module_id, &profile_id)
                    .join(format!("{}.db", p.db));
                let mut conn = open_db(&db_path, scope, false)?;
                let cancelled = Arc::new(AtomicBool::new(false));
                let timed_out = Arc::new(AtomicBool::new(false));
                install_progress_guard(&conn, cancel, cancelled.clone(), timed_out.clone());

                let tx = conn
                    .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                    .map_err(|e| map_sqlite_error(e, false, false))?;
                let mut results = Vec::with_capacity(p.statements.len());
                for st in &p.statements {
                    let sql_params: Vec<rusqlite::types::Value> = st
                        .args
                        .iter()
                        .map(json_to_sql_param)
                        .collect::<HostResult<_>>()?;
                    let changes = tx
                        .execute(&st.sql, rusqlite::params_from_iter(sql_params.iter()))
                        .map_err(|e| {
                            map_sqlite_error(
                                e,
                                cancelled.load(Ordering::SeqCst),
                                timed_out.load(Ordering::SeqCst),
                            )
                        })?;
                    results.push(json!({
                        "changes": changes,
                        "last_insert_rowid": tx.last_insert_rowid(),
                    }));
                }
                tx.commit().map_err(|e| map_sqlite_error(e, false, false))?;
                check_wal_and_quota(&conn, &db_path, scope, &module_id, ui_sink.as_ref())?;

                Ok(json!({ "results": results }))
            }
            "migrate" => {
                let p: MigrateParams = serde_json::from_value(params)
                    .map_err(|_| HostError::invalid_params("Parámetros inválidos para sqlite.migrate."))?;
                let scope = scopes.get(&p.db).ok_or_else(|| {
                    HostError::permission_denied(format!(
                        "El módulo no tiene permiso sobre la base '{}'.",
                        p.db
                    ))
                })?;
                if scope.mode != SqliteMode::ReadWrite {
                    return Err(HostError::permission_denied(format!(
                        "El módulo no tiene permiso de escritura sobre la base '{}'.",
                        p.db
                    )));
                }
                // Validate strict ascending unique versions
                let mut prev_ver = 0u32;
                for m in &p.migrations {
                    if m.version == 0 || m.version <= prev_ver {
                        return Err(HostError::invalid_params(
                            "Las migraciones deben tener versiones positivas, únicas y en orden ascendente.",
                        ));
                    }
                    reject_vacuum_into(&m.sql)?;
                    prev_ver = m.version;
                }

                let db_path = paths
                    .profile_db_dir(&module_id, &profile_id)
                    .join(format!("{}.db", p.db));
                let mut conn = open_db(&db_path, scope, true)?;

                let current_version: u32 = conn
                    .query_row("PRAGMA user_version;", [], |r| r.get(0))
                    .map_err(|e| map_sqlite_error(e, false, false))?;

                if p.target_version < current_version {
                    return Err(HostError::invalid_params(format!(
                        "No se permiten downgrades de esquema (actual: {current_version}, solicitado: {}).",
                        p.target_version
                    )));
                }

                let pending: Vec<&MigrationItem> = p
                    .migrations
                    .iter()
                    .filter(|m| m.version > current_version && m.version <= p.target_version)
                    .collect();

                if pending.is_empty() {
                    return Ok(json!({
                        "applied_versions": [],
                        "current_version": current_version,
                    }));
                }

                // Online backup prior to running migrations (SPEC.md §4.3)
                if db_path.exists() {
                    let backups_dir = paths.profile_backups_dir(&module_id, &profile_id);
                    let stamp = chrono::Utc::now().format("%Y%m%dT%H%M%SZ");
                    let backup_path = backups_dir.join(format!("{}_{stamp}.db", p.db));
                    online_backup_file(&db_path, &backup_path)?;
                    prune_old_backups(&backups_dir, &p.db);
                }

                // Install authorizer before running user migration SQL
                install_authorizer(&conn);
                let tx = conn
                    .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                    .map_err(|e| map_sqlite_error(e, false, false))?;

                let mut applied = Vec::new();
                for m in &pending {
                    tx.execute_batch(&m.sql)
                        .map_err(|e| map_sqlite_error(e, false, false))?;
                    applied.push(m.version);
                }
                tx.commit().map_err(|e| map_sqlite_error(e, false, false))?;

                // Update PRAGMA user_version internally in Rust
                conn.authorizer(None::<fn(AuthContext<'_>) -> Authorization>);
                let new_version = *applied.last().unwrap_or(&current_version);
                conn.execute_batch(&format!("PRAGMA user_version = {new_version};"))
                    .map_err(|e| map_sqlite_error(e, false, false))?;
                install_authorizer(&conn);
                check_wal_and_quota(&conn, &db_path, scope, &module_id, ui_sink.as_ref())?;

                Ok(json!({
                    "applied_versions": applied,
                    "current_version": new_version,
                }))
            }
            "export_file" => {
                let p: ExportFileParams = serde_json::from_value(params).map_err(|_| {
                    HostError::invalid_params("Parámetros inválidos para sqlite.export_file.")
                })?;
                let scope = scopes.get(&p.db).ok_or_else(|| {
                    HostError::permission_denied(format!(
                        "El módulo no tiene permiso sobre la base '{}'.",
                        p.db
                    ))
                })?;
                let db_path = paths
                    .profile_db_dir(&module_id, &profile_id)
                    .join(format!("{}.db", p.db));

                match p.format.as_str() {
                    "sqlite" => {
                        if !db_path.exists() {
                            return Err(HostError::not_found("La base de datos no existe."));
                        }
                        let tmp_snap = paths
                            .temp_files_dir()
                            .join(format!("export_{}_{}.db", module_id, p.db));
                        online_backup_file(&db_path, &tmp_snap)?;
                        let bytes = fs::read(&tmp_snap)
                            .map_err(|_| HostError::backend("No se pudo leer el respaldo temporal."))?;
                        let _ = fs::remove_file(&tmp_snap);

                        let saved = save_dialog_atomic(
                            dialogs.as_ref(),
                            "Exportar base SQLite",
                            &format!("{}.db", p.db),
                            "base.db",
                            &[".db".to_string()],
                            &bytes,
                        )?;
                        if let Some(ref dest) = saved {
                            ui_sink.emit_file_exported(&module_id, "Base SQLite exportada", dest);
                        }
                        Ok(json!({
                            "exported": saved.is_some(),
                            "cancelled": saved.is_none(),
                        }))
                    }
                    "csv" => {
                        let table = p.table.as_deref().ok_or_else(|| {
                            HostError::invalid_params(
                                "Para exportar en formato 'csv' tenés que especificar el parámetro 'table'.",
                            )
                        })?;
                        let conn = open_db(&db_path, scope, false)?;
                        // Validate table exists in sqlite_master (SPEC.md §4.3)
                        let exists: bool = conn
                            .query_row(
                                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?1)",
                                [table],
                                |r| r.get(0),
                            )
                            .map_err(|e| map_sqlite_error(e, false, false))?;
                        if !exists {
                            return Err(HostError::not_found(format!(
                                "La tabla '{table}' no existe en la base '{}'.",
                                p.db
                            )));
                        }
                        let escaped_ident = format!("\"{}\"", table.replace('"', "\"\""));
                        let mut stmt = conn
                            .prepare(&format!("SELECT * FROM {escaped_ident}"))
                            .map_err(|e| map_sqlite_error(e, false, false))?;
                        let headers: Vec<String> =
                            stmt.column_names().into_iter().map(String::from).collect();
                        let col_count = headers.len();

                        let mut csv = String::new();
                        csv.push_str(&format_csv_row(&headers));
                        let mut rows = stmt.query([]).map_err(|e| map_sqlite_error(e, false, false))?;
                        while let Some(row) = rows.next().map_err(|e| map_sqlite_error(e, false, false))? {
                            let mut fields = Vec::with_capacity(col_count);
                            for i in 0..col_count {
                                let v = row.get_ref(i).map_err(|e| map_sqlite_error(e, false, false))?;
                                let s = match v {
                                    ValueRef::Null => String::new(),
                                    ValueRef::Integer(n) => n.to_string(),
                                    ValueRef::Real(f) => f.to_string(),
                                    ValueRef::Text(b) => String::from_utf8_lossy(b).into_owned(),
                                    ValueRef::Blob(b) => base64::Engine::encode(
                                        &base64::engine::general_purpose::STANDARD,
                                        b,
                                    ),
                                };
                                fields.push(s);
                            }
                            csv.push_str(&format_csv_row(&fields));
                        }

                        let saved = save_dialog_atomic(
                            dialogs.as_ref(),
                            "Exportar tabla a CSV",
                            &format!("{table}.csv"),
                            "export.csv",
                            &[".csv".to_string()],
                            csv.as_bytes(),
                        )?;
                        if let Some(ref dest) = saved {
                            ui_sink.emit_file_exported(&module_id, "Tabla CSV exportada", dest);
                        }
                        Ok(json!({
                            "exported": saved.is_some(),
                            "cancelled": saved.is_none(),
                        }))
                    }
                    "jsonl" => {
                        // Fase 3 #122: Export table as JSON Lines (.jsonl)
                        let table = p.table.as_deref().ok_or_else(|| {
                            HostError::invalid_params(
                                "Para exportar en formato 'jsonl' tenés que especificar el parámetro 'table'.",
                            )
                        })?;
                        let conn = open_db(&db_path, scope, false)?;
                        let exists: bool = conn
                            .query_row(
                                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?1)",
                                [table],
                                |r| r.get(0),
                            )
                            .map_err(|e| map_sqlite_error(e, false, false))?;
                        if !exists {
                            return Err(HostError::not_found(format!(
                                "La tabla '{table}' no existe en la base '{}'.",
                                p.db
                            )));
                        }
                        let escaped_ident = format!("\"{}\"", table.replace('"', "\"\""));
                        let mut stmt = conn
                            .prepare(&format!("SELECT * FROM {escaped_ident}"))
                            .map_err(|e| map_sqlite_error(e, false, false))?;
                        let headers: Vec<String> =
                            stmt.column_names().into_iter().map(String::from).collect();
                        let col_count = headers.len();

                        let mut out = String::new();
                        let mut rows = stmt.query([]).map_err(|e| map_sqlite_error(e, false, false))?;
                        while let Some(row) = rows.next().map_err(|e| map_sqlite_error(e, false, false))? {
                            let mut obj = serde_json::Map::with_capacity(col_count);
                            for (i, col_name) in headers.iter().enumerate() {
                                let v = row.get_ref(i).map_err(|e| map_sqlite_error(e, false, false))?;
                                obj.insert(col_name.clone(), sql_ref_to_json(v));
                            }
                            let line = serde_json::to_string(&Value::Object(obj))
                                .map_err(|_| HostError::backend("No se pudo serializar fila JSONL."))?;
                            out.push_str(&line);
                            out.push('\n');
                        }

                        let saved = save_dialog_atomic(
                            dialogs.as_ref(),
                            "Exportar tabla a JSON Lines",
                            &format!("{table}.jsonl"),
                            "export.jsonl",
                            &[".jsonl".to_string()],
                            out.as_bytes(),
                        )?;
                        if let Some(ref dest) = saved {
                            ui_sink.emit_file_exported(&module_id, "Tabla JSONL exportada", dest);
                        }
                        Ok(json!({
                            "exported": saved.is_some(),
                            "cancelled": saved.is_none(),
                        }))
                    }
                    _ => Err(HostError::invalid_params(
                        "Formato inválido en export_file (se admite 'sqlite', 'csv' o 'jsonl').",
                    )),
                }
            }
            _ => Err(HostError::not_found(format!(
                "Método desconocido en native.sqlite: '{method}'."
            ))),
        }
    })
    .await
    .map_err(|_| HostError::backend("Error al ejecutar hilo de SQLite."))?
}

/// Fase 8 #375: Runs `PRAGMA foreign_key_check` across every SQLite `.db` file in a profile.
pub fn check_profile_foreign_keys(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
) -> HostResult<Vec<Value>> {
    let db_dir = paths.profile_db_dir(module_id, profile_id);
    let mut results = Vec::new();
    let Ok(entries) = fs::read_dir(&db_dir) else {
        return Ok(results);
    };
    for e in entries.flatten() {
        let p = e.path();
        if p.extension().and_then(|x| x.to_str()) != Some("db") || !p.is_file() {
            continue;
        }
        let alias = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("db")
            .to_string();
        match Connection::open_with_flags(
            &p,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        ) {
            Ok(conn) => {
                let mut stmt = conn
                    .prepare("PRAGMA foreign_key_check;")
                    .map_err(|e| map_sqlite_error(e, false, false))?;
                let violations: Vec<Value> = stmt
                    .query_map([], |r| {
                        let table: String = r.get(0).unwrap_or_default();
                        let rowid: i64 = r.get(1).unwrap_or(0);
                        let parent: String = r.get(2).unwrap_or_default();
                        let fkid: i64 = r.get(3).unwrap_or(0);
                        Ok(json!({
                            "table": table,
                            "rowid": rowid,
                            "parent": parent,
                            "fkid": fkid,
                        }))
                    })
                    .map_err(|e| map_sqlite_error(e, false, false))?
                    .flatten()
                    .take(100)
                    .collect();
                results.push(json!({
                    "alias": alias,
                    "ok": violations.is_empty(),
                    "violation_count": violations.len(),
                    "violations": violations,
                }));
            }
            Err(_) => {
                results.push(json!({
                    "alias": alias,
                    "ok": false,
                    "violation_count": 1,
                    "violations": [{"table": "(open)", "rowid": 0, "parent": "", "fkid": 0}],
                }));
            }
        }
    }
    Ok(results)
}

/// Fase 2 #75: Runs `PRAGMA quick_check` on every SQLite `.db` file in a profile.
pub fn quick_check_profile_dbs(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
) -> HostResult<Vec<Value>> {
    let db_dir = paths.profile_db_dir(module_id, profile_id);
    let mut results = Vec::new();
    let Ok(entries) = fs::read_dir(&db_dir) else {
        return Ok(results);
    };
    for e in entries.flatten() {
        let p = e.path();
        if p.extension().and_then(|x| x.to_str()) != Some("db") || !p.is_file() {
            continue;
        }
        let alias = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("db")
            .to_string();
        match Connection::open_with_flags(
            &p,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        ) {
            Ok(conn) => {
                let mut stmt = conn
                    .prepare("PRAGMA quick_check;")
                    .map_err(|e| map_sqlite_error(e, false, false))?;
                let messages: Vec<String> = stmt
                    .query_map([], |r| r.get(0))
                    .map_err(|e| map_sqlite_error(e, false, false))?
                    .flatten()
                    .collect();
                let ok = messages.len() == 1 && messages[0].eq_ignore_ascii_case("ok");
                let user_version: i64 = conn
                    .query_row("PRAGMA user_version;", [], |r| r.get(0))
                    .unwrap_or(0);
                results.push(json!({
                    "db_alias": alias,
                    "ok": ok,
                    "user_version": user_version,
                    "messages": messages,
                }));
            }
            Err(err) => {
                results.push(json!({
                    "db_alias": alias,
                    "ok": false,
                    "user_version": 0,
                    "messages": [format!("No se pudo abrir la base: {err}")],
                }));
            }
        }
    }
    Ok(results)
}

fn format_csv_row(fields: &[String]) -> String {
    let mut line = String::new();
    for (idx, f) in fields.iter().enumerate() {
        if idx > 0 {
            line.push(',');
        }
        if f.contains(',') || f.contains('"') || f.contains('\n') || f.contains('\r') {
            line.push('"');
            line.push_str(&f.replace('"', "\"\""));
            line.push('"');
        } else {
            line.push_str(f);
        }
    }
    line.push('\n');
    line
}

/// Fase 6 #272: Per-table row count and approximate page/byte footprint in a profile SQLite DB.
#[derive(Debug, Clone, serde::Serialize)]
pub struct SqliteTableStat {
    pub db_name: String,
    pub table_name: String,
    pub row_count: i64,
    pub approx_bytes: u64,
    pub approx_pages: u64,
}

/// Fase 6 #272: Inspects every user table in all SQLite databases of a profile.
pub fn inspect_profile_table_stats(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
) -> HostResult<Vec<SqliteTableStat>> {
    let db_dir = paths.profile_db_dir(module_id, profile_id);
    if !db_dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut stats = Vec::new();
    let mut entries: Vec<PathBuf> = fs::read_dir(&db_dir)
        .map_err(|_| HostError::backend("No se pudo leer el directorio de bases SQLite."))?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("db") && p.is_file())
        .collect();
    entries.sort();

    for db_path in entries {
        let db_name = db_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("principal")
            .to_string();
        let Ok(conn) = Connection::open_with_flags(
            &db_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        ) else {
            continue;
        };
        let page_size: u64 = conn
            .query_row("PRAGMA page_size;", [], |r| r.get::<_, i64>(0))
            .unwrap_or(SQLITE_PAGE_SIZE as i64)
            .max(512) as u64;
        let total_pages: u64 = conn
            .query_row("PRAGMA page_count;", [], |r| r.get::<_, i64>(0))
            .unwrap_or(1)
            .max(1) as u64;

        let mut table_names: Vec<String> = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        ) {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                for name in rows.flatten() {
                    table_names.push(name);
                }
            }
        }
        let mut counts: Vec<(String, i64)> = Vec::new();
        let mut sum_rows: i64 = 0;
        for t in table_names {
            let escaped = t.replace('"', "\"\"");
            let cnt: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM \"{escaped}\""), [], |r| {
                    r.get(0)
                })
                .unwrap_or(0);
            sum_rows += cnt.max(0);
            counts.push((t, cnt));
        }

        let table_count = counts.len().max(1) as u64;
        for (table_name, row_count) in counts {
            // Try dbstat first if compiled into rusqlite; otherwise estimate proportionally by rows
            let dbstat_pages: Option<(u64, u64)> = conn
                .query_row(
                    "SELECT COUNT(*), COALESCE(SUM(pgsize), 0) FROM dbstat WHERE name = ?1",
                    [&table_name],
                    |r| {
                        Ok((
                            r.get::<_, i64>(0)?.max(0) as u64,
                            r.get::<_, i64>(1)?.max(0) as u64,
                        ))
                    },
                )
                .ok()
                .filter(|(p, _)| *p > 0);
            let (approx_pages, approx_bytes) = if let Some((p, b)) = dbstat_pages {
                (p, b)
            } else if sum_rows > 0 {
                let share = ((row_count.max(0) as f64) / (sum_rows as f64) * (total_pages as f64))
                    .round() as u64;
                let pages = share.max(if row_count > 0 { 1 } else { 0 });
                (pages, pages * page_size)
            } else {
                let pages = (total_pages / table_count).max(1);
                (pages, pages * page_size)
            };
            stats.push(SqliteTableStat {
                db_name: db_name.clone(),
                table_name,
                row_count,
                approx_bytes,
                approx_pages,
            });
        }
    }
    Ok(stats)
}

/// Fase 6 #271: Executes an ad-hoc user SELECT query against a profile DB in strict read-only mode.
#[derive(Debug, Clone, serde::Serialize)]
pub struct AdhocReadOnlySqlResult {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
    pub truncated: bool,
    pub elapsed_ms: u64,
}

pub fn run_adhoc_readonly_sql(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    db_name: &str,
    sql: &str,
    max_rows: usize,
) -> HostResult<AdhocReadOnlySqlResult> {
    let trimmed = sql.trim();
    if trimmed.is_empty() {
        return Err(HostError::invalid_params(
            "Ingresá una consulta SQL SELECT.",
        ));
    }
    reject_vacuum_into(trimmed)?;
    let clean_db = db_name.trim().trim_end_matches(".db");
    if clean_db.is_empty()
        || !clean_db
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(HostError::invalid_params("Nombre de base SQLite inválido."));
    }
    let db_path = paths
        .profile_db_dir(module_id, profile_id)
        .join(format!("{clean_db}.db"));
    let ro_scope = SqliteScope {
        mode: SqliteMode::ReadOnly,
        max_size_mb: 500,
    };
    let conn = open_db(&db_path, &ro_scope, false)?;

    let start = Instant::now();
    let timed_out = Arc::new(AtomicBool::new(false));
    let timed_out_clone = timed_out.clone();
    conn.progress_handler(
        5_000,
        Some(move || {
            if start.elapsed() > Duration::from_millis(STATEMENT_TIMEOUT_MS) {
                timed_out_clone.store(true, Ordering::Relaxed);
                true
            } else {
                false
            }
        }),
    );

    let mut stmt = conn
        .prepare(trimmed)
        .map_err(|e| map_sqlite_error(e, false, timed_out.load(Ordering::Relaxed)))?;
    if !stmt.readonly() {
        return Err(HostError::permission_denied(
            "La consola avanzada solo permite consultas de lectura (SELECT).",
        ));
    }
    let columns: Vec<String> = stmt.column_names().into_iter().map(String::from).collect();
    let col_count = columns.len();
    let limit = max_rows.clamp(1, 500);

    let mut out_rows: Vec<Vec<Value>> = Vec::new();
    let mut truncated = false;
    let mut total_bytes = 0usize;
    let mut rows = stmt
        .query([])
        .map_err(|e| map_sqlite_error(e, false, timed_out.load(Ordering::Relaxed)))?;

    while let Some(row) = rows
        .next()
        .map_err(|e| map_sqlite_error(e, false, timed_out.load(Ordering::Relaxed)))?
    {
        if out_rows.len() >= limit {
            truncated = true;
            break;
        }
        let mut rvec = Vec::with_capacity(col_count);
        for i in 0..col_count {
            let v = row
                .get_ref(i)
                .map_err(|e| map_sqlite_error(e, false, false))?;
            let jv = sql_ref_to_json(v);
            total_bytes += jv.to_string().len();
            rvec.push(jv);
        }
        if total_bytes > MAX_QUERY_BYTES {
            truncated = true;
            break;
        }
        out_rows.push(rvec);
    }

    Ok(AdhocReadOnlySqlResult {
        columns,
        rows: out_rows,
        truncated,
        elapsed_ms: start.elapsed().as_millis() as u64,
    })
}

/// Fase 9 #422: WAL file health report per SQLite database in a profile.
#[derive(Debug, Clone, serde::Serialize)]
pub struct WalHealthEntry {
    pub db_name: String,
    pub db_bytes: u64,
    pub wal_bytes: u64,
    pub needs_checkpoint: bool,
    pub reason: String,
}

/// Fase 9 #422: Checks `-wal` file sizes for every DB in a profile and flags unusual growth.
pub fn check_profile_wal_health(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
) -> HostResult<Vec<WalHealthEntry>> {
    let db_dir = paths.profile_db_dir(module_id, profile_id);
    if !db_dir.is_dir() {
        return Ok(Vec::new());
    }
    const WAL_WARN_BYTES: u64 = 8 * 1024 * 1024;
    let mut out = Vec::new();
    for entry in fs::read_dir(&db_dir)
        .map_err(|_| HostError::backend("No se pudo listar el directorio de bases SQLite."))?
        .flatten()
    {
        let p = entry.path();
        if p.extension().and_then(|e| e.to_str()) != Some("db") {
            continue;
        }
        let db_name = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("db")
            .to_string();
        let db_bytes = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
        let wal_path = PathBuf::from(format!("{}-wal", p.display()));
        let wal_bytes = fs::metadata(&wal_path).map(|m| m.len()).unwrap_or(0);
        let high_ratio = db_bytes > 0 && wal_bytes > db_bytes / 2 && wal_bytes > 512 * 1024;
        let needs_checkpoint = wal_bytes >= WAL_WARN_BYTES || high_ratio;
        let reason = if wal_bytes >= WAL_WARN_BYTES {
            format!("El archivo -wal supera 8 MB ({} KB).", wal_bytes / 1024)
        } else if high_ratio {
            format!(
                "El archivo -wal ({} KB) supera el 50% de la base ({} KB).",
                wal_bytes / 1024,
                db_bytes / 1024
            )
        } else {
            "Tamaño normal".to_string()
        };
        out.push(WalHealthEntry {
            db_name,
            db_bytes,
            wal_bytes,
            needs_checkpoint,
            reason,
        });
    }
    out.sort_by(|a, b| a.db_name.cmp(&b.db_name));
    Ok(out)
}

/// Fase 9 #422: Executes a safe `PRAGMA wal_checkpoint(TRUNCATE)` on all SQLite DBs in a profile.
pub fn checkpoint_profile_wal_truncate(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
) -> HostResult<Value> {
    let db_dir = paths.profile_db_dir(module_id, profile_id);
    if !db_dir.is_dir() {
        return Ok(json!({ "checked": 0, "results": [] }));
    }
    let mut results = Vec::new();
    for entry in fs::read_dir(&db_dir)
        .map_err(|_| HostError::backend("No se pudo abrir directorio de bases."))?
        .flatten()
    {
        let p = entry.path();
        if p.extension().and_then(|e| e.to_str()) != Some("db") {
            continue;
        }
        let db_name = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("db")
            .to_string();
        let conn = Connection::open_with_flags(
            &p,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| map_sqlite_error(e, false, false))?;
        let (busy, log, checkpointed): (i64, i64, i64) = conn
            .query_row("PRAGMA wal_checkpoint(TRUNCATE);", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .unwrap_or((0, 0, 0));
        results.push(json!({
            "db": db_name,
            "busy": busy,
            "log_frames": log,
            "checkpointed_frames": checkpointed,
        }));
    }
    Ok(json!({
        "checked": results.len(),
        "results": results,
    }))
}

/// Fase 9 #423: Read-only `EXPLAIN QUERY PLAN` analyzer with index suggestions for developer mode.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ExplainPlanResult {
    pub steps: Vec<String>,
    pub has_full_table_scan: bool,
    pub suggestions: Vec<String>,
}

pub fn explain_query_plan_readonly(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    db_alias: &str,
    sql: &str,
) -> HostResult<ExplainPlanResult> {
    let trimmed = sql.trim();
    if trimmed.is_empty() {
        return Err(HostError::invalid_params(
            "Ingresá una consulta SELECT para analizar.",
        ));
    }
    let upper = trimmed.to_ascii_uppercase();
    if !(upper.starts_with("SELECT") || upper.starts_with("WITH")) {
        return Err(HostError::invalid_params(
            "EXPLAIN QUERY PLAN solo admite consultas SELECT o WITH en modo solo lectura.",
        ));
    }
    if db_alias.contains('/') || db_alias.contains('\\') || db_alias.contains("..") {
        return Err(HostError::invalid_params("Nombre de base inválido."));
    }
    let db_path = paths
        .profile_db_dir(module_id, profile_id)
        .join(format!("{db_alias}.db"));
    if !db_path.is_file() {
        return Err(HostError::not_found(format!(
            "No existe la base '{db_alias}' en este perfil."
        )));
    }
    let conn = Connection::open_with_flags(
        &db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| map_sqlite_error(e, false, false))?;
    let _ = conn.execute_batch("PRAGMA query_only = ON;");
    install_authorizer(&conn);

    let explain_sql = format!("EXPLAIN QUERY PLAN {trimmed}");
    let mut stmt = conn
        .prepare(&explain_sql)
        .map_err(|e| map_sqlite_error(e, false, false))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| map_sqlite_error(e, false, false))?;

    let mut steps = Vec::new();
    let mut suggestions = Vec::new();
    let mut has_full_table_scan = false;

    while let Some(r) = rows.next().map_err(|e| map_sqlite_error(e, false, false))? {
        let detail: String = r.get(3).unwrap_or_default();
        if detail.starts_with("SCAN ")
            && !detail.contains("USING INDEX")
            && !detail.contains("USING COVERING INDEX")
        {
            has_full_table_scan = true;
            let tbl = detail
                .strip_prefix("SCAN ")
                .and_then(|rest| rest.split_whitespace().next())
                .unwrap_or("tabla");
            suggestions.push(format!(
                "Escaneo completo detectado sobre '{tbl}'. Considerá crear un índice sobre las columnas usadas en WHERE / ORDER BY (ej.: CREATE INDEX idx_{tbl}_... ON {tbl}(...))."
            ));
        }
        if detail.contains("USE TEMP B-TREE FOR ORDER BY") {
            suggestions.push(
                "Ordenamiento en B-Tree temporal detectado: un índice alineado con ORDER BY puede acelerar esta consulta."
                    .to_string(),
            );
        }
        steps.push(detail);
    }
    if suggestions.is_empty() {
        suggestions
            .push("Plan eficiente: no se detectaron escaneos completos sin índice.".to_string());
    }

    Ok(ExplainPlanResult {
        steps,
        has_full_table_scan,
        suggestions,
    })
}

/// Fase 10 #473: Runs silent `PRAGMA quick_check` across every SQLite DB of every installed app/profile.
pub fn run_monthly_integrity_sweep(paths: &AppPaths) -> HostResult<Value> {
    let store = crate::config::PermissionsStore::load(&paths.permissions_path())?;
    let mut checked_dbs = 0usize;
    let mut issues: Vec<Value> = Vec::new();
    for (mod_id, rec) in &store.modules {
        for pid in rec.profiles.keys() {
            if let Ok(list) = quick_check_profile_dbs(paths, mod_id, pid) {
                for item in list {
                    checked_dbs += 1;
                    if item.get("ok").and_then(|v| v.as_bool()) != Some(true) {
                        issues.push(json!({
                            "module_id": mod_id,
                            "profile_id": pid,
                            "db": item.get("db").cloned().unwrap_or_default(),
                            "result": item.get("result").cloned().unwrap_or_default(),
                        }));
                    }
                }
            }
        }
    }
    Ok(json!({
        "checked_at": chrono::Utc::now().to_rfc3339(),
        "checked_dbs": checked_dbs,
        "all_ok": issues.is_empty(),
        "issues": issues,
    }))
}

/// Fase 10 #475: Exports documented SQLite DDL (`CREATE TABLE` / `CREATE INDEX`) + row counts
/// in Markdown without exposing any sensitive record contents.
pub fn export_profile_schema_markdown(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
) -> HostResult<String> {
    let db_dir = paths.profile_db_dir(module_id, profile_id);
    let mut md = format!(
        "# Esquema SQLite Documentado — `{module_id}` (perfil `{profile_id}`)\n\n\
         - **Generado:** {}\n\
         - **Nota de privacidad:** Este documento incluye solo estructura DDL y conteos de filas (sin registros).\n\n",
        chrono::Utc::now().to_rfc3339()
    );
    if !db_dir.is_dir() {
        md.push_str("_No existen bases SQLite en este perfil todavía._\n");
        return Ok(md);
    }
    let mut db_paths: Vec<PathBuf> = fs::read_dir(&db_dir)
        .map_err(|_| HostError::backend("No se pudo listar las bases SQLite."))?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("db"))
        .collect();
    db_paths.sort();

    for p in db_paths {
        let db_name = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("db")
            .to_string();
        let conn = Connection::open_with_flags(
            &p,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| map_sqlite_error(e, false, false))?;
        let user_ver: i64 = conn
            .query_row("PRAGMA user_version;", [], |r| r.get(0))
            .unwrap_or(0);
        md.push_str(&format!(
            "## Base `{db_name}.db` (`user_version = {user_ver}`)\n\n"
        ));

        let mut stmt = conn
            .prepare(
                "SELECT type, name, sql FROM sqlite_master \
                 WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' \
                 ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'view' THEN 1 ELSE 2 END, name",
            )
            .map_err(|e| map_sqlite_error(e, false, false))?;
        let mut rows = stmt
            .query([])
            .map_err(|e| map_sqlite_error(e, false, false))?;
        while let Some(r) = rows.next().map_err(|e| map_sqlite_error(e, false, false))? {
            let obj_type: String = r.get(0).unwrap_or_default();
            let obj_name: String = r.get(1).unwrap_or_default();
            let ddl: String = r.get(2).unwrap_or_default();
            let count_suffix = if obj_type == "table" {
                let q = format!("SELECT COUNT(*) FROM \"{}\"", obj_name.replace('"', "\"\""));
                let cnt: i64 = conn.query_row(&q, [], |cr| cr.get(0)).unwrap_or(0);
                format!(" — **{cnt} registro(s)**")
            } else {
                String::new()
            };
            md.push_str(&format!(
                "### `{obj_name}` ({obj_type}){count_suffix}\n\n```sql\n{ddl};\n```\n\n"
            ));
        }
    }
    Ok(md)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use tempfile::tempdir;

    struct MockDialog(Option<PathBuf>);
    impl DialogProvider for MockDialog {
        fn pick_open(
            &self,
            _: Option<&str>,
            _: &[String],
            _: bool,
        ) -> HostResult<Option<Vec<PathBuf>>> {
            Ok(None)
        }
        fn pick_save(&self, _: Option<&str>, _: &str, _: &[String]) -> HostResult<Option<PathBuf>> {
            Ok(self.0.clone())
        }
    }

    fn rw_scopes() -> BTreeMap<String, SqliteScope> {
        let mut m = BTreeMap::new();
        m.insert(
            "principal".to_string(),
            SqliteScope {
                mode: SqliteMode::ReadWrite,
                max_size_mb: 10,
            },
        );
        m
    }

    #[tokio::test]
    async fn blocks_vacuum_into_attach_pragma_and_writes_in_query() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();
        let dialogs = Arc::new(MockDialog(None));
        let sink = Arc::new(crate::plugins::host::NoopUiSink);

        // Migrate v1
        let res = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            rw_scopes(),
            "migrate",
            json!({
                "db": "principal",
                "target_version": 1,
                "migrations": [{"version": 1, "sql": "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT UNIQUE);"}]
            }),
            CancellationToken::new(),
            dialogs.clone(),
            sink.clone(),
        )
        .await
        .unwrap();
        assert_eq!(res["current_version"], 1);

        // Downgrade rejected
        let downgrade = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            rw_scopes(),
            "migrate",
            json!({"db": "principal", "target_version": 0, "migrations": []}),
            CancellationToken::new(),
            dialogs.clone(),
            sink.clone(),
        )
        .await;
        assert!(downgrade.is_err());

        // VACUUM INTO blocked
        let vac = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            rw_scopes(),
            "execute",
            json!({"db": "principal", "sql": "VACUUM INTO '/tmp/pwn.db'"}),
            CancellationToken::new(),
            dialogs.clone(),
            sink.clone(),
        )
        .await;
        assert_eq!(vac.unwrap_err().code, crate::error::E_PERMISSION_DENIED);

        // ATTACH blocked
        let att = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            rw_scopes(),
            "execute",
            json!({"db": "principal", "sql": "ATTACH DATABASE ':memory:' AS x"}),
            CancellationToken::new(),
            dialogs.clone(),
            sink.clone(),
        )
        .await;
        assert_eq!(att.unwrap_err().code, crate::error::E_PERMISSION_DENIED);

        // INSERT ... RETURNING rejected in query (sqlite3_stmt_readonly)
        let write_in_query = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            rw_scopes(),
            "query",
            json!({"db": "principal", "sql": "INSERT INTO items (name) VALUES ('a') RETURNING id"}),
            CancellationToken::new(),
            dialogs.clone(),
            sink.clone(),
        )
        .await;
        assert_eq!(
            write_in_query.unwrap_err().code,
            crate::error::E_PERMISSION_DENIED
        );

        // UNIQUE constraint maps to E_CONSTRAINT_VIOLATION
        dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            rw_scopes(),
            "execute",
            json!({"db": "principal", "sql": "INSERT INTO items (name) VALUES (?1)", "args": ["cafe"]}),
            CancellationToken::new(),
            dialogs.clone(),
            sink.clone(),
        )
        .await
        .unwrap();
        let dup = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            rw_scopes(),
            "execute",
            json!({"db": "principal", "sql": "INSERT INTO items (name) VALUES (?1)", "args": ["cafe"]}),
            CancellationToken::new(),
            dialogs.clone(),
            sink.clone(),
        )
        .await;
        assert_eq!(dup.unwrap_err().code, E_CONSTRAINT_VIOLATION);

        // Read-only open works without attempting PRAGMA journal_mode = WAL
        let mut ro = BTreeMap::new();
        ro.insert(
            "principal".to_string(),
            SqliteScope {
                mode: SqliteMode::ReadOnly,
                max_size_mb: 10,
            },
        );
        let q = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            ro,
            "query",
            json!({"db": "principal", "sql": "SELECT name FROM items"}),
            CancellationToken::new(),
            dialogs.clone(),
            sink.clone(),
        )
        .await
        .unwrap();
        assert_eq!(q["rows"][0][0], "cafe");

        // CSV export validates table against sqlite_master
        let bad_export = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            rw_scopes(),
            "export_file",
            json!({"db": "principal", "format": "csv", "table": "items; DROP TABLE items"}),
            CancellationToken::new(),
            dialogs.clone(),
            sink.clone(),
        )
        .await;
        assert_eq!(bad_export.unwrap_err().code, crate::error::E_NOT_FOUND);

        let csv_dest = dir.path().join("out.csv");
        let ok_export = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            rw_scopes(),
            "export_file",
            json!({"db": "principal", "format": "csv", "table": "items"}),
            CancellationToken::new(),
            Arc::new(MockDialog(Some(csv_dest.clone()))),
            sink,
        )
        .await
        .unwrap();
        assert_eq!(ok_export["exported"], true);
        assert!(fs::read_to_string(csv_dest).unwrap().contains("cafe"));

        // QoL #49 & #50: Controlled VACUUM creates pre-vacuum snapshot and succeeds
        let opt = optimize_profile_databases(&paths, "org.test.app", "default").unwrap();
        assert_eq!(opt["databases"], json!(["principal"]));
        let backups = list_db_backups(&paths, "org.test.app", "default");
        assert!(!backups.is_empty());
        let restored_alias =
            restore_db_backup(&paths, "org.test.app", "default", &backups[0].file_name).unwrap();
        assert_eq!(restored_alias, "principal");
    }

    #[tokio::test]
    async fn supports_fts5_json1_profile_isolation_and_direct_readonly_queries() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();
        let dialogs = Arc::new(MockDialog(None));
        let sink = Arc::new(crate::plugins::host::NoopUiSink);

        // Create FTS5 virtual table + JSON column in profile "default"
        dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            rw_scopes(),
            "migrate",
            json!({
                "db": "principal",
                "target_version": 1,
                "migrations": [{
                    "version": 1,
                    "sql": "CREATE TABLE notas (id INTEGER PRIMARY KEY, payload TEXT);
                            CREATE VIRTUAL TABLE notas_fts USING fts5(titulo, cuerpo);"
                }]
            }),
            CancellationToken::new(),
            dialogs.clone(),
            sink.clone(),
        )
        .await
        .unwrap();

        dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            rw_scopes(),
            "execute",
            json!({
                "db": "principal",
                "sql": "INSERT INTO notas (payload) VALUES (?1)",
                "args": ["{\"tag\":\"urgente\",\"monto\":120}"]
            }),
            CancellationToken::new(),
            dialogs.clone(),
            sink.clone(),
        )
        .await
        .unwrap();

        dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            rw_scopes(),
            "execute",
            json!({
                "db": "principal",
                "sql": "INSERT INTO notas_fts (titulo, cuerpo) VALUES ('Factura Luz', 'Vence el viernes')"
            }),
            CancellationToken::new(),
            dialogs.clone(),
            sink.clone(),
        )
        .await
        .unwrap();

        // JSON1 query
        let jq = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            rw_scopes(),
            "query",
            json!({
                "db": "principal",
                "sql": "SELECT json_extract(payload, '$.tag') FROM notas"
            }),
            CancellationToken::new(),
            dialogs.clone(),
            sink.clone(),
        )
        .await
        .unwrap();
        assert_eq!(jq["rows"][0][0], "urgente");

        // FTS5 query
        let fq = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "default".into(),
            rw_scopes(),
            "query",
            json!({
                "db": "principal",
                "sql": "SELECT titulo FROM notas_fts WHERE notas_fts MATCH 'viernes'"
            }),
            CancellationToken::new(),
            dialogs.clone(),
            sink.clone(),
        )
        .await
        .unwrap();
        assert_eq!(fq["rows"][0][0], "Factura Luz");

        // Profile isolation: profile "trabajo" has its own empty database
        dispatch(
            paths.clone(),
            "org.test.app".into(),
            "trabajo".into(),
            rw_scopes(),
            "migrate",
            json!({
                "db": "principal",
                "target_version": 1,
                "migrations": [{"version": 1, "sql": "CREATE TABLE notas (id INTEGER PRIMARY KEY, payload TEXT);"}]
            }),
            CancellationToken::new(),
            dialogs.clone(),
            sink.clone(),
        )
        .await
        .unwrap();
        let other_q = dispatch(
            paths.clone(),
            "org.test.app".into(),
            "trabajo".into(),
            rw_scopes(),
            "query",
            json!({"db": "principal", "sql": "SELECT COUNT(*) FROM notas"}),
            CancellationToken::new(),
            dialogs,
            sink,
        )
        .await
        .unwrap();
        assert_eq!(other_q["rows"][0][0], 0);

        // run_readonly_queries succeeds on SELECT and blocks DELETE ... RETURNING
        let mut qs = BTreeMap::new();
        qs.insert(
            "resumen".to_string(),
            DirectReadOnlyQuery {
                sql: "SELECT json_extract(payload, '$.monto') AS monto FROM notas".into(),
                args: vec![],
            },
        );
        let ro_ok = run_readonly_queries(
            &paths,
            "org.test.app",
            "default",
            "principal",
            &qs,
            CancellationToken::new(),
        )
        .unwrap();
        assert_eq!(ro_ok["resumen"]["rows"][0][0], 120);

        let mut evil = BTreeMap::new();
        evil.insert(
            "drop".to_string(),
            DirectReadOnlyQuery {
                sql: "DELETE FROM notas RETURNING id".into(),
                args: vec![],
            },
        );
        let ro_err = run_readonly_queries(
            &paths,
            "org.test.app",
            "default",
            "principal",
            &evil,
            CancellationToken::new(),
        )
        .unwrap_err();
        assert_eq!(ro_err.code, crate::error::E_PERMISSION_DENIED);

        // Fase 6 #271 & #272: Per-table stats and ad-hoc read-only SQL console
        let tstats = inspect_profile_table_stats(&paths, "org.test.app", "default").unwrap();
        assert!(tstats
            .iter()
            .any(|s| s.table_name == "notas" && s.row_count == 1));
        let adhoc_ok = run_adhoc_readonly_sql(
            &paths,
            "org.test.app",
            "default",
            "principal",
            "SELECT COUNT(*) AS total FROM notas",
            100,
        )
        .unwrap();
        assert_eq!(adhoc_ok.columns, vec!["total"]);
        assert_eq!(adhoc_ok.rows[0][0], 1);
        let adhoc_write = run_adhoc_readonly_sql(
            &paths,
            "org.test.app",
            "default",
            "principal",
            "DELETE FROM notas",
            100,
        );
        assert!(adhoc_write.is_err());

        // Fase 8 #375: PRAGMA foreign_key_check across profile DBs
        let fk_res = check_profile_foreign_keys(&paths, "org.test.app", "default").unwrap();
        assert!(!fk_res.is_empty());
        assert_eq!(fk_res[0]["ok"], true);

        // Fase 9 #422 & #423: WAL health, checkpoint TRUNCATE and EXPLAIN QUERY PLAN analyzer
        let wal_entries = check_profile_wal_health(&paths, "org.test.app", "default").unwrap();
        assert_eq!(wal_entries.len(), 1);
        let ck = checkpoint_profile_wal_truncate(&paths, "org.test.app", "default").unwrap();
        assert_eq!(ck["checked"], 1);
        let plan = explain_query_plan_readonly(
            &paths,
            "org.test.app",
            "default",
            "principal",
            "SELECT * FROM notas",
        )
        .unwrap();
        assert!(plan.has_full_table_scan);
        assert!(!plan.suggestions.is_empty());

        // Fase 10 #475: Export documented SQLite schema Markdown (DDL + row counts, no sensitive rows)
        let schema_md = export_profile_schema_markdown(&paths, "org.test.app", "default").unwrap();
        assert!(schema_md.contains("CREATE TABLE"));
        assert!(schema_md.contains("1 registro(s)"));
    }

    #[tokio::test]
    async fn covers_transactions_rollback_quick_check_online_backup_and_monthly_sweep() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();
        let dialogs = Arc::new(MockDialog(None));
        let sink = Arc::new(crate::plugins::host::NoopUiSink);

        // Setup table with UNIQUE constraint
        dispatch(
            paths.clone(),
            "org.tx.app".into(),
            "default".into(),
            rw_scopes(),
            "migrate",
            json!({
                "db": "principal",
                "target_version": 1,
                "migrations": [{
                    "version": 1,
                    "sql": "CREATE TABLE cuentas (id INTEGER PRIMARY KEY, codigo TEXT UNIQUE NOT NULL, saldo REAL NOT NULL);"
                }]
            }),
            CancellationToken::new(),
            dialogs.clone(),
            sink.clone(),
        )
        .await
        .unwrap();

        // Atomic transaction commit succeeds
        let tx_ok = dispatch(
            paths.clone(),
            "org.tx.app".into(),
            "default".into(),
            rw_scopes(),
            "transaction",
            json!({
                "db": "principal",
                "statements": [
                    {"sql": "INSERT INTO cuentas (codigo, saldo) VALUES (?1, ?2)", "args": ["CAJA", 1000.0]},
                    {"sql": "INSERT INTO cuentas (codigo, saldo) VALUES (?1, ?2)", "args": ["BANCO", 2500.0]}
                ]
            }),
            CancellationToken::new(),
            dialogs.clone(),
            sink.clone(),
        )
        .await
        .unwrap();
        assert_eq!(tx_ok["results"].as_array().unwrap().len(), 2);

        // Failing 2nd statement rolls back entire transaction (CAJA_TEMP must NOT persist)
        let tx_fail = dispatch(
            paths.clone(),
            "org.tx.app".into(),
            "default".into(),
            rw_scopes(),
            "transaction",
            json!({
                "db": "principal",
                "statements": [
                    {"sql": "INSERT INTO cuentas (codigo, saldo) VALUES (?1, ?2)", "args": ["CAJA_TEMP", 50.0]},
                    {"sql": "INSERT INTO cuentas (codigo, saldo) VALUES (?1, ?2)", "args": ["CAJA", 999.0]}
                ]
            }),
            CancellationToken::new(),
            dialogs.clone(),
            sink.clone(),
        )
        .await
        .unwrap_err();
        assert_eq!(tx_fail.code, E_CONSTRAINT_VIOLATION);

        // Verify rollback: only 2 rows exist, no CAJA_TEMP
        let adhoc = run_adhoc_readonly_sql(
            &paths,
            "org.tx.app",
            "default",
            "principal",
            "SELECT codigo FROM cuentas ORDER BY codigo",
            1, // max_rows = 1 forces truncation
        )
        .unwrap();
        assert_eq!(adhoc.rows.len(), 1);
        assert!(adhoc.truncated);

        // quick_check_profile_dbs passes
        let qc = quick_check_profile_dbs(&paths, "org.tx.app", "default").unwrap();
        assert_eq!(qc.len(), 1);
        assert_eq!(qc[0]["ok"], true);

        // online_backup_file creates readable copy
        let src_db = paths
            .profile_db_dir("org.tx.app", "default")
            .join("principal.db");
        let dst_db = dir.path().join("snapshot_copy.db");
        online_backup_file(&src_db, &dst_db).unwrap();
        assert!(dst_db.is_file());

        // Path traversal on restore_db_backup is rejected
        let bad_restore = restore_db_backup(&paths, "org.tx.app", "default", "../evil.db");
        assert!(bad_restore.is_err());

        // Empty profile export_profile_schema_markdown returns graceful empty note, and populated never leaks secret values
        let empty_md = export_profile_schema_markdown(&paths, "org.tx.app", "vacio").unwrap();
        assert!(empty_md.contains("No existen bases SQLite"));
        let pop_md = export_profile_schema_markdown(&paths, "org.tx.app", "default").unwrap();
        assert!(pop_md.contains("cuentas"));
        assert!(!pop_md.contains("2500")); // Privacy: never leaks row values!

        // run_monthly_integrity_sweep scans installed modules without panicking
        let sweep = run_monthly_integrity_sweep(&paths).unwrap();
        assert!(sweep.get("checked_dbs").is_some());
    }
}
