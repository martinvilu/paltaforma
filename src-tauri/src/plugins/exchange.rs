use crate::config::{
    AppPaths, ExchangeFeedMode, ExchangeFeedSpec, ExchangeScope, InstalledModuleRecord,
    PermissionsStore,
};
use crate::error::{
    HostError, HostResult, E_CANCELLED, E_FEED_SCHEMA_MISMATCH, E_FEED_VIEW_MISSING,
    E_LINK_NOT_FOUND, E_LINK_PAUSED, E_TIMEOUT,
};
use crate::manifest::validate_sql_identifier;
use crate::plugins::write_file_atomic;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use rusqlite::limits::Limit;
use rusqlite::types::ValueRef;
use rusqlite::{params_from_iter, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;

pub const MAX_EXCHANGE_ROWS: usize = 500;
pub const MAX_EXCHANGE_BYTES: usize = 1_500_000; // 1.5 MB (SPEC.md §12.2)
pub const MAX_EXCHANGE_FILTERS: usize = 8;
pub const MAX_IN_VALUES: usize = 50;
pub const EXCHANGE_TIMEOUT_MS: u64 = 3_000;
pub const EXCHANGE_RATE_LIMIT_MAX_CALLS: usize = 30;
pub const EXCHANGE_RATE_LIMIT_WINDOW_SECS: u64 = 60;
pub const EXCHANGE_AUDIT_MAX_BYTES: u64 = 1024 * 1024; // 1 MB (SPEC.md §12.3)
pub const EXCHANGE_AUDIT_MAX_ENTRIES: usize = 500;

/// Metadata-only audit event stored in `logs/exchange_audit.jsonl` (NEVER stores row data, SPEC.md §12.3).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExchangeAuditEntry {
    pub timestamp: String,
    pub link_id: String,
    pub source_label: String,
    pub target_label: String,
    pub schema: String,
    pub row_count: usize,
    pub duration_ms: u64,
    pub outcome: String,
}

pub fn append_exchange_audit(paths: &AppPaths, entry: &ExchangeAuditEntry) {
    let audit_path = paths.exchange_audit_path();
    if let Some(parent) = audit_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let Ok(line) = serde_json::to_string(entry) else {
        return;
    };
    use std::io::Write;
    if let Ok(mut f) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&audit_path)
    {
        let _ = writeln!(f, "{line}");
    }
    // Rotate / trim if over 1 MB or > 500 entries
    let needs_trim = fs::metadata(&audit_path)
        .map(|m| m.len() > EXCHANGE_AUDIT_MAX_BYTES)
        .unwrap_or(false);
    if needs_trim {
        if let Ok(raw) = fs::read_to_string(&audit_path) {
            let lines: Vec<&str> = raw.lines().filter(|l| !l.trim().is_empty()).collect();
            let start = lines.len().saturating_sub(EXCHANGE_AUDIT_MAX_ENTRIES);
            let trimmed = format!("{}\n", lines[start..].join("\n"));
            let _ = write_file_atomic(&audit_path, trimmed.as_bytes());
        }
    }
}

pub fn read_exchange_audit(paths: &AppPaths, limit: usize) -> HostResult<Vec<ExchangeAuditEntry>> {
    let audit_path = paths.exchange_audit_path();
    if !audit_path.exists() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&audit_path)
        .map_err(|_| HostError::backend("No se pudo leer exchange_audit.jsonl."))?;
    let cap = limit.clamp(1, EXCHANGE_AUDIT_MAX_ENTRIES);
    let mut entries: Vec<ExchangeAuditEntry> = raw
        .lines()
        .filter_map(|line| serde_json::from_str::<ExchangeAuditEntry>(line).ok())
        .collect();
    entries.reverse(); // Newest first
    entries.truncate(cap);
    Ok(entries)
}

pub fn clear_exchange_audit(paths: &AppPaths) -> HostResult<()> {
    let audit_path = paths.exchange_audit_path();
    if audit_path.exists() {
        fs::remove_file(&audit_path)
            .map_err(|_| HostError::backend("No se pudo limpiar exchange_audit.jsonl."))?;
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ExchangeLinkStatus {
    Active,
    Paused,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExchangeLinkRecord {
    pub link_id: String,
    pub source_module_id: String,
    pub source_profile_id: String,
    pub feed_id: String,
    pub schema: String,
    pub target_module_id: String,
    pub target_profile_id: String,
    pub status: ExchangeLinkStatus,
    pub created_at: String,
    pub cross_profile: bool,
    pub local_to_net_acknowledged: bool,
}

/// Persisted store of user-approved inter-app links (`config/exchange_links.json`, SPEC.md §12.3).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExchangeLinksStore {
    #[serde(default = "default_exchange_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub links: Vec<ExchangeLinkRecord>,
}

fn default_exchange_schema_version() -> u32 {
    1
}

impl Default for ExchangeLinksStore {
    fn default() -> Self {
        Self {
            schema_version: default_exchange_schema_version(),
            links: Vec::new(),
        }
    }
}

/// Enriched link summary for the Shell «Mis datos» UI (TCB only, SPEC.md §12.6).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExchangeLinkSummary {
    pub link_id: String,
    pub source_module_id: String,
    pub source_module_name: String,
    pub source_profile_id: String,
    pub source_profile_label: String,
    pub feed_id: String,
    pub schema: String,
    pub columns: Vec<String>,
    pub target_module_id: String,
    pub target_module_name: String,
    pub target_profile_id: String,
    pub target_profile_label: String,
    pub status: ExchangeLinkStatus,
    pub cross_profile: bool,
    pub local_to_net_risk: bool,
    pub local_to_net_acknowledged: bool,
    pub created_at: String,
}

/// Lists all persisted links enriched with human-friendly names for the Shell UI (TCB only).
pub fn list_all_links_enriched(paths: &AppPaths) -> HostResult<Vec<ExchangeLinkSummary>> {
    let links_store = ExchangeLinksStore::load(&paths.exchange_links_path())?;
    let perms = PermissionsStore::load(&paths.permissions_path())?;
    let mut out = Vec::with_capacity(links_store.links.len());

    for l in links_store.links {
        let src_rec = perms.modules.get(&l.source_module_id);
        let dst_rec = perms.modules.get(&l.target_module_id);
        let src_name = src_rec
            .map(|r| r.name.clone())
            .unwrap_or_else(|| l.source_module_id.clone());
        let src_prof = src_rec
            .and_then(|r| r.profiles.get(&l.source_profile_id))
            .map(|p| p.label.clone())
            .unwrap_or_else(|| l.source_profile_id.clone());
        let dst_name = dst_rec
            .map(|r| r.name.clone())
            .unwrap_or_else(|| l.target_module_id.clone());
        let dst_prof = dst_rec
            .and_then(|r| r.profiles.get(&l.target_profile_id))
            .map(|p| p.label.clone())
            .unwrap_or_else(|| l.target_profile_id.clone());
        let columns = src_rec
            .and_then(|r| r.exchange_feeds.get(&l.feed_id))
            .map(|f| f.columns.clone())
            .unwrap_or_default();
        let src_has_net = src_rec
            .map(|r| module_has_network_access(r).0)
            .unwrap_or(false);
        let dst_has_net = dst_rec
            .map(|r| module_has_network_access(r).0)
            .unwrap_or(false);
        out.push(ExchangeLinkSummary {
            link_id: l.link_id,
            source_module_id: l.source_module_id,
            source_module_name: src_name,
            source_profile_id: l.source_profile_id,
            source_profile_label: src_prof,
            feed_id: l.feed_id,
            schema: l.schema,
            columns,
            target_module_id: l.target_module_id,
            target_module_name: dst_name,
            target_profile_id: l.target_profile_id,
            target_profile_label: dst_prof,
            status: l.status,
            cross_profile: l.cross_profile,
            local_to_net_risk: !src_has_net && dst_has_net,
            local_to_net_acknowledged: l.local_to_net_acknowledged,
            created_at: l.created_at,
        });
    }
    Ok(out)
}

/// Provider candidate shown ONLY to the Shell Powerbox UI (TCB), never to Python modules.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExchangeProviderCandidate {
    pub source_module_id: String,
    pub source_module_name: String,
    pub source_profile_id: String,
    pub source_profile_label: String,
    pub feed_id: String,
    pub schema: String,
    pub columns: Vec<String>,
    pub description: Option<String>,
    pub cross_profile: bool,
    pub local_to_net_risk: bool,
    pub target_net_hosts: Vec<String>,
}

fn random_link_id() -> String {
    let mut buf = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut buf);
    format!("lnk_{}", URL_SAFE_NO_PAD.encode(buf))
}

fn module_has_network_access(rec: &InstalledModuleRecord) -> (bool, Vec<String>) {
    let Some(net) = &rec.granted_scopes.net else {
        return (false, Vec::new());
    };
    let mut hosts = net.allowed_hosts.clone();
    hosts.extend(net.allowed_local_hosts.iter().cloned());
    if net.allow_user_urls {
        hosts.push("(URLs aprobadas por el usuario)".to_string());
    }
    let has_net =
        !net.allowed_hosts.is_empty() || !net.allowed_local_hosts.is_empty() || net.allow_user_urls;
    (has_net, hosts)
}

impl ExchangeLinksStore {
    pub fn load(path: &Path) -> HostResult<Self> {
        if !path.exists() {
            return Ok(Self::default());
        }
        let raw = fs::read_to_string(path)
            .map_err(|_| HostError::backend("No se pudo leer exchange_links.json."))?;
        serde_json::from_str(&raw)
            .map_err(|_| HostError::backend("exchange_links.json está corrupto."))
    }

    pub fn save(&self, path: &Path) -> HostResult<()> {
        let mut clean = self.clone();
        clean.schema_version = default_exchange_schema_version();
        let bytes = serde_json::to_vec_pretty(&clean)
            .map_err(|_| HostError::backend("No se pudo serializar exchange_links.json."))?;
        write_file_atomic(path, &bytes)
    }

    /// Creates a new mediated read-only link after explicit Shell Powerbox confirmation (SPEC.md §12.2).
    #[allow(clippy::too_many_arguments)]
    pub fn create_link(
        paths: &AppPaths,
        source_module_id: &str,
        source_profile_id: &str,
        feed_id: &str,
        target_module_id: &str,
        target_profile_id: &str,
        acknowledge_local_to_net: bool,
    ) -> HostResult<ExchangeLinkRecord> {
        if source_module_id == target_module_id && source_profile_id == target_profile_id {
            return Err(HostError::invalid_params(
                "No podés vincular una instancia de aplicación consigo misma.",
            ));
        }

        let perms = PermissionsStore::load(&paths.permissions_path())?;
        let src_rec = perms.modules.get(source_module_id).ok_or_else(|| {
            HostError::not_found(format!(
                "La aplicación proveedora '{source_module_id}' no está instalada."
            ))
        })?;
        if !src_rec.profiles.contains_key(source_profile_id) {
            return Err(HostError::not_found(format!(
                "El perfil origen '{source_profile_id}' no existe."
            )));
        }
        let feed = src_rec.exchange_feeds.get(feed_id).ok_or_else(|| {
            HostError::not_found(format!(
                "La fuente '{feed_id}' no existe en '{source_module_id}'."
            ))
        })?;

        let dst_rec = perms.modules.get(target_module_id).ok_or_else(|| {
            HostError::not_found(format!(
                "La aplicación consumidora '{target_module_id}' no está instalada."
            ))
        })?;
        if !dst_rec.profiles.contains_key(target_profile_id) {
            return Err(HostError::not_found(format!(
                "El perfil destino '{target_profile_id}' no existe."
            )));
        }
        let dst_scope = dst_rec.granted_scopes.exchange.as_ref().ok_or_else(|| {
            HostError::permission_denied(
                "La aplicación consumidora no tiene permiso [permissions.exchange].",
            )
        })?;
        if !dst_scope.consumes.contains(&feed.schema) {
            return Err(HostError::permission_denied(format!(
                "La aplicación consumidora no declara consumir el esquema '{}'.",
                feed.schema
            )));
        }

        let (src_has_net, _) = module_has_network_access(src_rec);
        let (dst_has_net, _) = module_has_network_access(dst_rec);
        let local_to_net_risk = !src_has_net && dst_has_net;
        if local_to_net_risk && !acknowledge_local_to_net {
            return Err(HostError::permission_denied(
                "Esta conexión expone datos de una app 100% local a una app con acceso a red; requiere confirmación explícita.",
            )
            .with_details(json!({ "local_to_net_risk": true })));
        }

        let mut store = Self::load(&paths.exchange_links_path())?;

        // Reuse existing identical link (reactivating if paused)
        if let Some(existing) = store.links.iter_mut().find(|l| {
            l.source_module_id == source_module_id
                && l.source_profile_id == source_profile_id
                && l.feed_id == feed_id
                && l.target_module_id == target_module_id
                && l.target_profile_id == target_profile_id
        }) {
            existing.status = ExchangeLinkStatus::Active;
            existing.local_to_net_acknowledged =
                existing.local_to_net_acknowledged || acknowledge_local_to_net;
            let cloned = existing.clone();
            store.save(&paths.exchange_links_path())?;
            return Ok(cloned);
        }

        let current_target_links = store
            .links
            .iter()
            .filter(|l| {
                l.target_module_id == target_module_id && l.target_profile_id == target_profile_id
            })
            .count();
        if current_target_links >= dst_scope.max_links as usize {
            return Err(HostError::quota_exceeded(format!(
                "Se alcanzó el máximo de {} vínculo(s) permitido para esta aplicación.",
                dst_scope.max_links
            )));
        }

        let rec = ExchangeLinkRecord {
            link_id: random_link_id(),
            source_module_id: source_module_id.to_string(),
            source_profile_id: source_profile_id.to_string(),
            feed_id: feed_id.to_string(),
            schema: feed.schema.clone(),
            target_module_id: target_module_id.to_string(),
            target_profile_id: target_profile_id.to_string(),
            status: ExchangeLinkStatus::Active,
            created_at: chrono::Utc::now().to_rfc3339(),
            cross_profile: source_profile_id != target_profile_id,
            local_to_net_acknowledged: acknowledge_local_to_net,
        };
        store.links.push(rec.clone());
        store.save(&paths.exchange_links_path())?;
        Ok(rec)
    }

    pub fn set_link_status(
        paths: &AppPaths,
        link_id: &str,
        status: ExchangeLinkStatus,
    ) -> HostResult<ExchangeLinkRecord> {
        let mut store = Self::load(&paths.exchange_links_path())?;
        let link = store
            .links
            .iter_mut()
            .find(|l| l.link_id == link_id)
            .ok_or_else(|| {
                HostError::new(
                    E_LINK_NOT_FOUND,
                    "El vínculo indicado no existe o fue revocado.",
                    false,
                )
            })?;
        link.status = status;
        let updated = link.clone();
        store.save(&paths.exchange_links_path())?;
        Ok(updated)
    }

    pub fn revoke_link(paths: &AppPaths, link_id: &str) -> HostResult<bool> {
        let mut store = Self::load(&paths.exchange_links_path())?;
        let before = store.links.len();
        store.links.retain(|l| l.link_id != link_id);
        if store.links.len() == before {
            return Ok(false);
        }
        store.save(&paths.exchange_links_path())?;
        Ok(true)
    }

    /// Pauses every link where `(module_id, profile_id)` participates (used on `.appbackup` restore / profile clone).
    pub fn pause_links_for_profile(
        paths: &AppPaths,
        module_id: &str,
        profile_id: &str,
    ) -> HostResult<usize> {
        let mut store = Self::load(&paths.exchange_links_path())?;
        let mut count = 0usize;
        for l in &mut store.links {
            let involves = (l.source_module_id == module_id && l.source_profile_id == profile_id)
                || (l.target_module_id == module_id && l.target_profile_id == profile_id);
            if involves && l.status != ExchangeLinkStatus::Paused {
                l.status = ExchangeLinkStatus::Paused;
                count += 1;
            }
        }
        if count > 0 {
            store.save(&paths.exchange_links_path())?;
        }
        Ok(count)
    }

    /// Removes every link involving `module_id` (used on uninstall).
    pub fn remove_links_for_module(paths: &AppPaths, module_id: &str) -> HostResult<usize> {
        let mut store = Self::load(&paths.exchange_links_path())?;
        let before = store.links.len();
        store
            .links
            .retain(|l| l.source_module_id != module_id && l.target_module_id != module_id);
        let removed = before.saturating_sub(store.links.len());
        if removed > 0 {
            store.save(&paths.exchange_links_path())?;
        }
        Ok(removed)
    }

    /// Removes every link involving `(module_id, profile_id)` (used on profile deletion).
    pub fn remove_links_for_profile(
        paths: &AppPaths,
        module_id: &str,
        profile_id: &str,
    ) -> HostResult<usize> {
        let mut store = Self::load(&paths.exchange_links_path())?;
        let before = store.links.len();
        store.links.retain(|l| {
            !((l.source_module_id == module_id && l.source_profile_id == profile_id)
                || (l.target_module_id == module_id && l.target_profile_id == profile_id))
        });
        let removed = before.saturating_sub(store.links.len());
        if removed > 0 {
            store.save(&paths.exchange_links_path())?;
        }
        Ok(removed)
    }
}

/// Lists compatible feed providers for a target instance — strictly TCB/Shell only (SPEC.md §12.5).
pub fn list_providers_for_schema(
    paths: &AppPaths,
    schema: &str,
    target_module_id: &str,
    target_profile_id: &str,
) -> HostResult<Vec<ExchangeProviderCandidate>> {
    let perms = PermissionsStore::load(&paths.permissions_path())?;
    let dst_rec = perms.modules.get(target_module_id).ok_or_else(|| {
        HostError::not_found(format!(
            "La aplicación consumidora '{target_module_id}' no está instalada."
        ))
    })?;
    let (dst_has_net, dst_net_hosts) = module_has_network_access(dst_rec);

    let mut out = Vec::new();
    for (mod_id, rec) in &perms.modules {
        let (src_has_net, _) = module_has_network_access(rec);
        let local_to_net_risk = !src_has_net && dst_has_net;
        for (feed_id, feed) in &rec.exchange_feeds {
            if feed.schema != schema {
                continue;
            }
            for (pid, prof) in &rec.profiles {
                if mod_id == target_module_id && pid == target_profile_id {
                    continue;
                }
                out.push(ExchangeProviderCandidate {
                    source_module_id: mod_id.clone(),
                    source_module_name: rec.name.clone(),
                    source_profile_id: pid.clone(),
                    source_profile_label: prof.label.clone(),
                    feed_id: feed_id.clone(),
                    schema: feed.schema.clone(),
                    columns: feed.columns.clone(),
                    description: feed.description.clone(),
                    cross_profile: pid != target_profile_id,
                    local_to_net_risk,
                    target_net_hosts: if local_to_net_risk {
                        dst_net_hosts.clone()
                    } else {
                        Vec::new()
                    },
                });
            }
        }
    }
    Ok(out)
}

/// Per-link sliding-window rate limiter (30 queries/min by default, SPEC.md §12.2).
pub struct ExchangeLimiter {
    max_calls: usize,
    window: Duration,
    hits: Mutex<HashMap<String, VecDeque<Instant>>>,
}

impl Default for ExchangeLimiter {
    fn default() -> Self {
        Self::new()
    }
}

impl ExchangeLimiter {
    pub fn new() -> Self {
        Self::with_limits(
            EXCHANGE_RATE_LIMIT_MAX_CALLS,
            Duration::from_secs(EXCHANGE_RATE_LIMIT_WINDOW_SECS),
        )
    }

    pub fn with_limits(max_calls: usize, window: Duration) -> Self {
        Self {
            max_calls,
            window,
            hits: Mutex::new(HashMap::new()),
        }
    }

    pub fn check_and_record(&self, link_id: &str) -> HostResult<()> {
        let now = Instant::now();
        let mut map = self.hits.lock().unwrap_or_else(|e| e.into_inner());
        let queue = map.entry(link_id.to_string()).or_default();
        while let Some(&front) = queue.front() {
            if now.duration_since(front) >= self.window {
                queue.pop_front();
            } else {
                break;
            }
        }
        if queue.len() >= self.max_calls {
            return Err(HostError::quota_exceeded(format!(
                "Se superó el límite de {} consultas por minuto para este vínculo.",
                self.max_calls
            )));
        }
        queue.push_back(now);
        Ok(())
    }
}

#[derive(Debug, Deserialize)]
struct ListLinkedFeedsParams {
    #[serde(default)]
    schema: Option<String>,
}

#[derive(Debug, Deserialize)]
struct DescribeFeedParams {
    link_id: String,
}

#[derive(Debug, Deserialize)]
struct RequestLinkParams {
    schema: String,
    #[serde(default)]
    reason: Option<String>,
}

#[derive(Debug, Deserialize)]
struct FilterClause {
    field: String,
    op: String,
    value: Value,
}

#[derive(Debug, Deserialize)]
struct QueryFeedParams {
    link_id: String,
    #[serde(default)]
    filters: Vec<FilterClause>,
    #[serde(default)]
    search: Option<String>,
    #[serde(default)]
    order_by: Option<String>,
    #[serde(default)]
    order_dir: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
    #[serde(default)]
    offset: Option<usize>,
}

fn json_scalar_to_sql(v: &Value) -> HostResult<rusqlite::types::Value> {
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
                    "Valor numérico fuera de rango en filtro de intercambio.",
                ))
            }
        }
        Value::String(s) => Ok(rusqlite::types::Value::Text(s.clone())),
        _ => Err(HostError::invalid_params(
            "Los filtros de intercambio solo admiten escalares JSON.",
        )),
    }
}

fn sql_ref_to_json_scalar(v: ValueRef<'_>) -> Value {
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

fn escape_like_literal(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 2);
    out.push('%');
    for ch in raw.chars() {
        match ch {
            '\\' | '%' | '_' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out.push('%');
    out
}

fn resolve_owned_link_and_feed(
    paths: &AppPaths,
    target_module_id: &str,
    target_profile_id: &str,
    scope: &ExchangeScope,
    link_id: &str,
    require_active: bool,
) -> HostResult<(ExchangeLinkRecord, InstalledModuleRecord, ExchangeFeedSpec)> {
    let links_store = ExchangeLinksStore::load(&paths.exchange_links_path())?;
    let link = links_store
        .links
        .into_iter()
        .find(|l| {
            l.link_id == link_id
                && l.target_module_id == target_module_id
                && l.target_profile_id == target_profile_id
        })
        .ok_or_else(|| {
            HostError::new(
                E_LINK_NOT_FOUND,
                "El vínculo no existe, fue revocado o no pertenece a esta aplicación.",
                false,
            )
        })?;

    if !scope.consumes.contains(&link.schema) {
        return Err(HostError::permission_denied(format!(
            "Esta aplicación ya no tiene permiso para consumir el esquema '{}'.",
            link.schema
        )));
    }

    if require_active && link.status == ExchangeLinkStatus::Paused {
        return Err(HostError::new(
            E_LINK_PAUSED,
            "Este vínculo está pausado. Reactivalo desde «Mis datos» para continuar.",
            true,
        ));
    }

    let perms = PermissionsStore::load(&paths.permissions_path())?;
    let src_rec = perms
        .modules
        .get(&link.source_module_id)
        .cloned()
        .ok_or_else(|| {
            HostError::new(
                E_LINK_NOT_FOUND,
                "La aplicación proveedora ya no está instalada.",
                false,
            )
        })?;
    if !src_rec.profiles.contains_key(&link.source_profile_id) {
        return Err(HostError::new(
            E_LINK_NOT_FOUND,
            "El perfil origen del vínculo ya no existe.",
            false,
        ));
    }
    let feed = src_rec
        .exchange_feeds
        .get(&link.feed_id)
        .cloned()
        .ok_or_else(|| {
            HostError::new(
                E_FEED_SCHEMA_MISMATCH,
                "La fuente vinculada ya no está publicada por la aplicación proveedora.",
                false,
            )
        })?;
    if feed.schema != link.schema {
        return Err(HostError::new(
            E_FEED_SCHEMA_MISMATCH,
            "El esquema de la fuente proveedora cambió y ya no coincide con el vínculo.",
            false,
        ));
    }

    Ok((link, src_rec, feed))
}

fn friendly_source_label(src_rec: &InstalledModuleRecord, src_profile_id: &str) -> String {
    let prof_label = src_rec
        .profiles
        .get(src_profile_id)
        .map(|p| p.label.as_str())
        .unwrap_or(src_profile_id);
    format!("{} ({prof_label})", src_rec.name)
}

fn install_strict_readonly_authorizer(conn: &Connection) {
    conn.authorizer(Some(|ctx: AuthContext<'_>| match ctx.action {
        AuthAction::Select | AuthAction::Read { .. } | AuthAction::Recursive => {
            Authorization::Allow
        }
        AuthAction::Function { function_name }
            if !function_name.eq_ignore_ascii_case("load_extension") =>
        {
            Authorization::Allow
        }
        _ => Authorization::Deny,
    }));
}

fn query_sqlite_view_sync(
    paths: &AppPaths,
    link: &ExchangeLinkRecord,
    feed: &ExchangeFeedSpec,
    req: &QueryFeedParams,
    cancel: &CancellationToken,
    max_bytes_override: Option<usize>,
) -> HostResult<Value> {
    if feed.mode != ExchangeFeedMode::SqliteView {
        return Err(HostError::not_found(
            "Los feeds computados en modo 'python' todavía no están habilitados (Hito B.4).",
        ));
    }

    let db_alias = feed
        .db
        .as_deref()
        .ok_or_else(|| HostError::new(E_FEED_SCHEMA_MISMATCH, "Feed sin alias db.", false))?;
    let view_name = feed
        .view
        .as_deref()
        .ok_or_else(|| HostError::new(E_FEED_SCHEMA_MISMATCH, "Feed sin vista SQL.", false))?;

    validate_sql_identifier(view_name, "view")?;
    for col in &feed.columns {
        validate_sql_identifier(col, "columna")?;
    }

    if req.filters.len() > MAX_EXCHANGE_FILTERS {
        return Err(HostError::invalid_params(format!(
            "Se permiten como máximo {MAX_EXCHANGE_FILTERS} filtros por consulta."
        )));
    }

    let mut where_clauses: Vec<String> = Vec::new();
    let mut sql_args: Vec<rusqlite::types::Value> = Vec::new();

    for f in &req.filters {
        if !feed.filterable_fields.contains(&f.field) {
            return Err(HostError::invalid_params(format!(
                "El campo '{}' no está habilitado para filtrado en esta fuente.",
                f.field
            )));
        }
        validate_sql_identifier(&f.field, "campo de filtro")?;
        let col_quoted = format!("\"{}\"", f.field);
        match f.op.as_str() {
            "eq" => {
                if f.value.is_null() {
                    where_clauses.push(format!("{col_quoted} IS NULL"));
                } else {
                    sql_args.push(json_scalar_to_sql(&f.value)?);
                    where_clauses.push(format!("{col_quoted} = ?{}", sql_args.len()));
                }
            }
            "neq" => {
                if f.value.is_null() {
                    where_clauses.push(format!("{col_quoted} IS NOT NULL"));
                } else {
                    sql_args.push(json_scalar_to_sql(&f.value)?);
                    where_clauses.push(format!("{col_quoted} != ?{}", sql_args.len()));
                }
            }
            "gt" => {
                sql_args.push(json_scalar_to_sql(&f.value)?);
                where_clauses.push(format!("{col_quoted} > ?{}", sql_args.len()));
            }
            "gte" => {
                sql_args.push(json_scalar_to_sql(&f.value)?);
                where_clauses.push(format!("{col_quoted} >= ?{}", sql_args.len()));
            }
            "lt" => {
                sql_args.push(json_scalar_to_sql(&f.value)?);
                where_clauses.push(format!("{col_quoted} < ?{}", sql_args.len()));
            }
            "lte" => {
                sql_args.push(json_scalar_to_sql(&f.value)?);
                where_clauses.push(format!("{col_quoted} <= ?{}", sql_args.len()));
            }
            "contains" => {
                let s = f.value.as_str().ok_or_else(|| {
                    HostError::invalid_params(
                        "El operador 'contains' requiere una cadena de texto.",
                    )
                })?;
                sql_args.push(rusqlite::types::Value::Text(escape_like_literal(s)));
                where_clauses.push(format!(
                    "CAST({col_quoted} AS TEXT) LIKE ?{} ESCAPE '\\'",
                    sql_args.len()
                ));
            }
            "in" => {
                let arr = f.value.as_array().ok_or_else(|| {
                    HostError::invalid_params("El operador 'in' requiere una lista JSON.")
                })?;
                if arr.is_empty() || arr.len() > MAX_IN_VALUES {
                    return Err(HostError::invalid_params(format!(
                        "El operador 'in' requiere entre 1 y {MAX_IN_VALUES} valores."
                    )));
                }
                let mut placeholders = Vec::with_capacity(arr.len());
                for item in arr {
                    sql_args.push(json_scalar_to_sql(item)?);
                    placeholders.push(format!("?{}", sql_args.len()));
                }
                where_clauses.push(format!("{col_quoted} IN ({})", placeholders.join(", ")));
            }
            other => {
                return Err(HostError::invalid_params(format!(
                    "Operador de filtro no soportado: '{other}'."
                )));
            }
        }
    }

    if let Some(search_raw) = req
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if feed.searchable_fields.is_empty() {
            return Err(HostError::invalid_params(
                "Esta fuente no declara campos habilitados para búsqueda de texto.",
            ));
        }
        let pattern = escape_like_literal(search_raw);
        let mut or_parts = Vec::with_capacity(feed.searchable_fields.len());
        for sf in &feed.searchable_fields {
            validate_sql_identifier(sf, "campo de búsqueda")?;
            sql_args.push(rusqlite::types::Value::Text(pattern.clone()));
            or_parts.push(format!(
                "CAST(\"{sf}\" AS TEXT) LIKE ?{} ESCAPE '\\'",
                sql_args.len()
            ));
        }
        where_clauses.push(format!("({})", or_parts.join(" OR ")));
    }

    let order_sql = if let Some(order_col) = req.order_by.as_deref() {
        if !feed.columns.iter().any(|c| c == order_col) {
            return Err(HostError::invalid_params(format!(
                "Campo de ordenamiento inválido: '{order_col}' no figura en las columnas de la fuente."
            )));
        }
        validate_sql_identifier(order_col, "order_by")?;
        let dir = match req
            .order_dir
            .as_deref()
            .unwrap_or("asc")
            .to_ascii_lowercase()
            .as_str()
        {
            "asc" => "ASC",
            "desc" => "DESC",
            other => {
                return Err(HostError::invalid_params(format!(
                    "order_dir inválido: '{other}' (usá 'asc' o 'desc')."
                )));
            }
        };
        format!(" ORDER BY \"{order_col}\" {dir}")
    } else {
        String::new()
    };

    let effective_max_rows = (feed.max_rows as usize).clamp(1, MAX_EXCHANGE_ROWS);
    let requested_limit = req.limit.unwrap_or(effective_max_rows);
    if requested_limit == 0 {
        return Err(HostError::invalid_params("limit debe ser mayor que 0."));
    }
    let limit = requested_limit.min(effective_max_rows);
    let offset = req.offset.unwrap_or(0);

    let db_path = paths
        .profile_db_dir(&link.source_module_id, &link.source_profile_id)
        .join(format!("{db_alias}.db"));
    if !db_path.exists() {
        return Err(HostError::new(
            E_FEED_VIEW_MISSING,
            "La base de datos de la fuente proveedora todavía no fue inicializada en ese perfil.",
            true,
        ));
    }

    let conn = Connection::open_with_flags(
        &db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| {
        HostError::backend("No se pudo abrir en solo lectura la base de la fuente vinculada.")
    })?;

    conn.set_limit(Limit::SQLITE_LIMIT_ATTACHED, 0);
    conn.set_limit(Limit::SQLITE_LIMIT_EXPR_DEPTH, 50);
    conn.set_limit(Limit::SQLITE_LIMIT_COMPOUND_SELECT, 20);
    conn.set_limit(Limit::SQLITE_LIMIT_VARIABLE_NUMBER, 200);
    conn.execute_batch(
        "PRAGMA busy_timeout = 2000;
         PRAGMA trusted_schema = OFF;
         PRAGMA query_only = ON;",
    )
    .map_err(|_| HostError::backend("No se pudo configurar la sesión de solo lectura."))?;

    install_strict_readonly_authorizer(&conn);

    let timed_out = Arc::new(AtomicBool::new(false));
    let cancelled = Arc::new(AtomicBool::new(false));
    let t_flag = timed_out.clone();
    let c_flag = cancelled.clone();
    let cancel_cl = cancel.clone();
    let deadline = Instant::now() + Duration::from_millis(EXCHANGE_TIMEOUT_MS);
    conn.progress_handler(
        5_000,
        Some(move || {
            if cancel_cl.is_cancelled() {
                c_flag.store(true, Ordering::Relaxed);
                return true;
            }
            if Instant::now() >= deadline {
                t_flag.store(true, Ordering::Relaxed);
                return true;
            }
            false
        }),
    );

    // Verify target object is strictly a SQL VIEW, never a raw internal TABLE (SPEC.md §12.2)
    let view_exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'view' AND name = ?1)",
            [view_name],
            |r| r.get(0),
        )
        .map_err(|_| HostError::backend("No se pudo verificar la vista SQLite del proveedor."))?;
    if !view_exists {
        return Err(HostError::new(
            E_FEED_VIEW_MISSING,
            format!(
                "La vista '{view_name}' todavía no existe en la fuente proveedora (abrí primero esa app para inicializar su base)."
            ),
            true,
        ));
    }

    let select_cols = feed
        .columns
        .iter()
        .map(|c| format!("\"{c}\""))
        .collect::<Vec<_>>()
        .join(", ");
    let where_sql = if where_clauses.is_empty() {
        String::new()
    } else {
        format!(" WHERE {}", where_clauses.join(" AND "))
    };

    sql_args.push(rusqlite::types::Value::Integer((limit + 1) as i64));
    let limit_idx = sql_args.len();
    sql_args.push(rusqlite::types::Value::Integer(offset as i64));
    let offset_idx = sql_args.len();

    let sql = format!(
        "SELECT {select_cols} FROM \"{view_name}\"{where_sql}{order_sql} LIMIT ?{limit_idx} OFFSET ?{offset_idx}"
    );

    let mut stmt = conn.prepare(&sql).map_err(|e| {
        if cancelled.load(Ordering::Relaxed) {
            return HostError::new(E_CANCELLED, "Consulta de intercambio cancelada.", true);
        }
        if timed_out.load(Ordering::Relaxed) {
            return HostError::new(
                E_TIMEOUT,
                "La consulta a la fuente vinculada superó el tiempo máximo (3000 ms).",
                true,
            );
        }
        let msg = e.to_string();
        if msg.contains("no such column") {
            HostError::new(
                E_FEED_SCHEMA_MISMATCH,
                "Las columnas de la vista proveedora no coinciden con el esquema declarado.",
                false,
            )
        } else {
            HostError::backend("Error al preparar la consulta sobre la fuente vinculada.")
        }
    })?;

    if !stmt.readonly() {
        return Err(HostError::permission_denied(
            "La consulta de intercambio debe ser estrictamente de solo lectura.",
        ));
    }

    let actual_cols: Vec<String> = stmt.column_names().into_iter().map(String::from).collect();
    if actual_cols != feed.columns {
        return Err(HostError::new(
            E_FEED_SCHEMA_MISMATCH,
            "Las columnas devueltas por la vista no coinciden con el contrato de la fuente.",
            false,
        ));
    }

    let max_bytes = max_bytes_override.unwrap_or(MAX_EXCHANGE_BYTES);
    let mut rows_out: Vec<Vec<Value>> = Vec::new();
    let mut approx_bytes: usize = 128;
    let mut truncated = false;

    let mut rows = stmt.query(params_from_iter(sql_args.iter())).map_err(|_| {
        if cancelled.load(Ordering::Relaxed) {
            HostError::new(E_CANCELLED, "Consulta de intercambio cancelada.", true)
        } else if timed_out.load(Ordering::Relaxed) {
            HostError::new(
                E_TIMEOUT,
                "La consulta a la fuente vinculada superó el tiempo máximo (3000 ms).",
                true,
            )
        } else {
            HostError::backend("Error al ejecutar la consulta sobre la fuente vinculada.")
        }
    })?;

    while let Some(row) = rows.next().map_err(|_| {
        if cancelled.load(Ordering::Relaxed) {
            HostError::new(E_CANCELLED, "Consulta de intercambio cancelada.", true)
        } else if timed_out.load(Ordering::Relaxed) {
            HostError::new(
                E_TIMEOUT,
                "La consulta a la fuente vinculada superó el tiempo máximo (3000 ms).",
                true,
            )
        } else {
            HostError::backend("Error al leer filas de la fuente vinculada.")
        }
    })? {
        if rows_out.len() >= limit {
            truncated = true;
            break;
        }
        let mut vals = Vec::with_capacity(actual_cols.len());
        for i in 0..actual_cols.len() {
            let vref = row
                .get_ref(i)
                .map_err(|_| HostError::backend("Error al leer celda de la fuente vinculada."))?;
            vals.push(sql_ref_to_json_scalar(vref));
        }
        let row_bytes = serde_json::to_vec(&vals).map(|b| b.len()).unwrap_or(0) + 2;
        if approx_bytes + row_bytes > max_bytes {
            truncated = true;
            break;
        }
        approx_bytes += row_bytes;
        rows_out.push(vals);
    }

    let total_returned = rows_out.len();
    let next_offset = if truncated && total_returned > 0 {
        Some(offset + total_returned)
    } else {
        None
    };

    Ok(json!({
        "columns": actual_cols,
        "rows": rows_out,
        "truncated": truncated,
        "total_returned": total_returned,
        "next_offset": next_offset,
    }))
}

/// Main IPC dispatcher for `native.exchange` (SPEC.md §12.5).
#[allow(clippy::too_many_arguments)]
pub async fn dispatch(
    paths: AppPaths,
    module_id: String,
    profile_id: String,
    scope: Option<ExchangeScope>,
    limiter: Arc<ExchangeLimiter>,
    method: &str,
    params: Value,
    cancel: CancellationToken,
) -> HostResult<Value> {
    let scope = scope.ok_or_else(|| {
        HostError::permission_denied(
            "El módulo no tiene permiso [permissions.exchange] para consultar fuentes vinculadas.",
        )
    })?;

    match method {
        "list_linked_feeds" => {
            let req: ListLinkedFeedsParams = serde_json::from_value(params).map_err(|_| {
                HostError::invalid_params("Parámetros inválidos en list_linked_feeds.")
            })?;
            if let Some(ref s) = req.schema {
                if !scope.consumes.contains(s) {
                    return Err(HostError::permission_denied(format!(
                        "La aplicación no declara consumir el esquema '{s}'."
                    )));
                }
            }

            let links_store = ExchangeLinksStore::load(&paths.exchange_links_path())?;
            let perms = PermissionsStore::load(&paths.permissions_path())?;
            let mut feeds = Vec::new();
            for l in links_store.links {
                if l.target_module_id != module_id || l.target_profile_id != profile_id {
                    continue;
                }
                if let Some(ref filter_schema) = req.schema {
                    if &l.schema != filter_schema {
                        continue;
                    }
                }
                if !scope.consumes.contains(&l.schema) {
                    continue;
                }
                let Some(src_rec) = perms.modules.get(&l.source_module_id) else {
                    continue;
                };
                if !src_rec.profiles.contains_key(&l.source_profile_id) {
                    continue;
                }
                let Some(feed) = src_rec.exchange_feeds.get(&l.feed_id) else {
                    continue;
                };
                if feed.schema != l.schema {
                    continue;
                }
                feeds.push(json!({
                    "link_id": l.link_id,
                    "schema": l.schema,
                    "label": friendly_source_label(src_rec, &l.source_profile_id),
                    "status": l.status,
                    "columns": feed.columns,
                    "filterable_fields": feed.filterable_fields,
                    "searchable_fields": feed.searchable_fields,
                    "max_rows": feed.max_rows,
                }));
            }
            Ok(json!({ "feeds": feeds }))
        }
        "describe_feed" => {
            let req: DescribeFeedParams = serde_json::from_value(params)
                .map_err(|_| HostError::invalid_params("Parámetros inválidos en describe_feed."))?;
            let (link, src_rec, feed) = resolve_owned_link_and_feed(
                &paths,
                &module_id,
                &profile_id,
                &scope,
                &req.link_id,
                false,
            )?;
            Ok(json!({
                "link_id": link.link_id,
                "schema": link.schema,
                "label": friendly_source_label(&src_rec, &link.source_profile_id),
                "status": link.status,
                "columns": feed.columns,
                "filterable_fields": feed.filterable_fields,
                "searchable_fields": feed.searchable_fields,
                "max_rows": feed.max_rows,
                "mode": feed.mode,
            }))
        }
        "query_feed" => {
            let started = Instant::now();
            let req: QueryFeedParams = serde_json::from_value(params)
                .map_err(|_| HostError::invalid_params("Parámetros inválidos en query_feed."))?;

            let target_label = PermissionsStore::load(&paths.permissions_path())
                .ok()
                .and_then(|s| s.modules.get(&module_id).cloned())
                .map(|r| friendly_source_label(&r, &profile_id))
                .unwrap_or_else(|| format!("{module_id} ({profile_id})"));

            let resolved = resolve_owned_link_and_feed(
                &paths,
                &module_id,
                &profile_id,
                &scope,
                &req.link_id,
                true,
            );
            let (link, src_rec, feed) = match resolved {
                Ok(tuple) => tuple,
                Err(err) => {
                    append_exchange_audit(
                        &paths,
                        &ExchangeAuditEntry {
                            timestamp: chrono::Utc::now().to_rfc3339(),
                            link_id: req.link_id.clone(),
                            source_label: "(desconocido)".to_string(),
                            target_label,
                            schema: "(sin resolver)".to_string(),
                            row_count: 0,
                            duration_ms: started.elapsed().as_millis() as u64,
                            outcome: err.code.clone(),
                        },
                    );
                    return Err(err);
                }
            };

            let src_label = friendly_source_label(&src_rec, &link.source_profile_id);
            let link_id_audit = link.link_id.clone();
            let schema_audit = link.schema.clone();
            let paths_audit = paths.clone();

            if let Err(err) = limiter.check_and_record(&link.link_id) {
                append_exchange_audit(
                    &paths_audit,
                    &ExchangeAuditEntry {
                        timestamp: chrono::Utc::now().to_rfc3339(),
                        link_id: link_id_audit,
                        source_label: src_label,
                        target_label,
                        schema: schema_audit,
                        row_count: 0,
                        duration_ms: started.elapsed().as_millis() as u64,
                        outcome: err.code.clone(),
                    },
                );
                return Err(err);
            }

            let res = tokio::task::spawn_blocking(move || {
                query_sqlite_view_sync(&paths, &link, &feed, &req, &cancel, None)
            })
            .await
            .map_err(|_| HostError::backend("Error en hilo de consulta de intercambio."))?;

            let duration_ms = started.elapsed().as_millis() as u64;
            match &res {
                Ok(val) => {
                    let row_count = val["total_returned"].as_u64().unwrap_or(0) as usize;
                    append_exchange_audit(
                        &paths_audit,
                        &ExchangeAuditEntry {
                            timestamp: chrono::Utc::now().to_rfc3339(),
                            link_id: link_id_audit,
                            source_label: src_label,
                            target_label,
                            schema: schema_audit,
                            row_count,
                            duration_ms,
                            outcome: "ok".to_string(),
                        },
                    );
                }
                Err(err) => {
                    append_exchange_audit(
                        &paths_audit,
                        &ExchangeAuditEntry {
                            timestamp: chrono::Utc::now().to_rfc3339(),
                            link_id: link_id_audit,
                            source_label: src_label,
                            target_label,
                            schema: schema_audit,
                            row_count: 0,
                            duration_ms,
                            outcome: err.code.clone(),
                        },
                    );
                }
            }
            res
        }
        "request_link" => {
            let req: RequestLinkParams = serde_json::from_value(params)
                .map_err(|_| HostError::invalid_params("Parámetros inválidos en request_link."))?;
            if !scope.consumes.contains(&req.schema) {
                return Err(HostError::permission_denied(format!(
                    "La aplicación no declara consumir el esquema '{}'.",
                    req.schema
                )));
            }
            let links_store = ExchangeLinksStore::load(&paths.exchange_links_path())?;
            let current_count = links_store
                .links
                .iter()
                .filter(|l| l.target_module_id == module_id && l.target_profile_id == profile_id)
                .count();
            if current_count >= scope.max_links as usize {
                return Err(HostError::quota_exceeded(format!(
                    "Se alcanzó el máximo de {} vínculo(s) permitido para esta aplicación.",
                    scope.max_links
                )));
            }
            let clean_reason = req
                .reason
                .map(|r| r.trim().chars().take(200).collect::<String>())
                .filter(|r| !r.is_empty());
            Ok(json!({
                "requires_powerbox": true,
                "schema": req.schema,
                "reason": clean_reason,
            }))
        }
        other => Err(HostError::not_found(format!(
            "Método desconocido en native.exchange: '{other}'."
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{
        create_profile, default_profiles_map, GrantedScopes, NetScope, SqliteMode, SqliteScope,
        DEFAULT_PROFILE_ID,
    };
    use std::collections::BTreeMap;
    use tempfile::tempdir;

    fn setup_provider_and_consumer(
        consumer_has_net: bool,
    ) -> (tempfile::TempDir, AppPaths, ExchangeLinkRecord) {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        let mut src_sqlite = BTreeMap::new();
        src_sqlite.insert(
            "principal".into(),
            SqliteScope {
                mode: SqliteMode::ReadWrite,
                max_size_mb: 10,
            },
        );
        let mut src_feeds = BTreeMap::new();
        src_feeds.insert(
            "clientes".into(),
            ExchangeFeedSpec {
                schema: "palta.contact/v1".into(),
                mode: ExchangeFeedMode::SqliteView,
                db: Some("principal".into()),
                view: Some("v_exchange_clientes".into()),
                columns: vec![
                    "id".into(),
                    "display_name".into(),
                    "tax_id".into(),
                    "email".into(),
                ],
                filterable_fields: vec!["display_name".into(), "tax_id".into()],
                searchable_fields: vec!["display_name".into(), "email".into()],
                max_rows: 100,
                description: Some("Clientes básicos".into()),
            },
        );
        src_feeds.insert(
            "raw_table_feed".into(),
            ExchangeFeedSpec {
                schema: "palta.table/v1".into(),
                mode: ExchangeFeedMode::SqliteView,
                db: Some("principal".into()),
                view: Some("secretos_internos".into()), // Points at a TABLE, NOT a VIEW!
                columns: vec!["id".into(), "nota".into()],
                filterable_fields: vec![],
                searchable_fields: vec![],
                max_rows: 50,
                description: None,
            },
        );

        let mut store = PermissionsStore::default();
        store.modules.insert(
            "org.ejemplo.agenda".into(),
            InstalledModuleRecord {
                module_id: "org.ejemplo.agenda".into(),
                name: "Agenda".into(),
                summary: "Contactos".into(),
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
                    sqlite: src_sqlite,
                    ..Default::default()
                },
                exchange_feeds: src_feeds,
            },
        );
        store.modules.insert(
            "org.ejemplo.facturacion".into(),
            InstalledModuleRecord {
                module_id: "org.ejemplo.facturacion".into(),
                name: "Facturación".into(),
                summary: "Comprobantes".into(),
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
                    net: if consumer_has_net {
                        Some(NetScope {
                            allowed_hosts: vec!["api.afip.ejemplo".into()],
                            allowed_methods: vec!["GET".into()],
                            allow_user_urls: false,
                            allow_cache: false,
                            auth_profiles: BTreeMap::new(),
                            approved_user_hosts: vec![],
                            allowed_local_hosts: vec![],
                            allow_local_http: false,
                        })
                    } else {
                        None
                    },
                    exchange: Some(ExchangeScope {
                        consumes: vec!["palta.contact/v1".into(), "palta.table/v1".into()],
                        max_links: 5,
                    }),
                    ..Default::default()
                },
                exchange_feeds: BTreeMap::new(),
            },
        );
        store.save(&paths.permissions_path()).unwrap();

        // Populate provider DB directly (no Worker launched!)
        let db_path = paths
            .profile_db_dir("org.ejemplo.agenda", DEFAULT_PROFILE_ID)
            .join("principal.db");
        fs::create_dir_all(db_path.parent().unwrap()).unwrap();
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE clientes (
                id INTEGER PRIMARY KEY,
                display_name TEXT NOT NULL,
                tax_id TEXT,
                email TEXT,
                nota_privada TEXT
             );
             CREATE TABLE secretos_internos (id INTEGER PRIMARY KEY, nota TEXT);
             INSERT INTO secretos_internos VALUES (1, 'no deberia exponerse');
             INSERT INTO clientes VALUES
                (1, 'Acosta SRL', '30-11111111-1', 'hola@acosta.ar', 'secreto 1'),
                (2, 'Belgrano SA', '30-22222222-2', 'contacto@belgrano.ar', 'secreto 2'),
                (3, 'Córdoba Coop', '30-33333333-3', 'info@cordoba.ar', 'secreto 3');
             CREATE VIEW v_exchange_clientes AS
                SELECT id, display_name, tax_id, email FROM clientes;",
        )
        .unwrap();

        let link = ExchangeLinksStore::create_link(
            &paths,
            "org.ejemplo.agenda",
            DEFAULT_PROFILE_ID,
            "clientes",
            "org.ejemplo.facturacion",
            DEFAULT_PROFILE_ID,
            consumer_has_net,
        )
        .unwrap();

        (dir, paths, link)
    }

    #[tokio::test]
    async fn queries_sqlite_view_without_provider_worker_with_filters_search_and_pagination() {
        let (_dir, paths, link) = setup_provider_and_consumer(false);
        let limiter = Arc::new(ExchangeLimiter::new());
        let scope = Some(ExchangeScope {
            consumes: vec!["palta.contact/v1".into()],
            max_links: 5,
        });

        // 1. list_linked_feeds returns only friendly label (no source_module_id leaked)
        let listed = dispatch(
            paths.clone(),
            "org.ejemplo.facturacion".into(),
            DEFAULT_PROFILE_ID.into(),
            scope.clone(),
            limiter.clone(),
            "list_linked_feeds",
            json!({ "schema": "palta.contact/v1" }),
            CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(listed["feeds"].as_array().unwrap().len(), 1);
        assert_eq!(listed["feeds"][0]["label"], "Agenda (Principal)");
        assert!(listed["feeds"][0].get("source_module_id").is_none());

        // 2. query_feed with filter + order_by
        let filtered = dispatch(
            paths.clone(),
            "org.ejemplo.facturacion".into(),
            DEFAULT_PROFILE_ID.into(),
            scope.clone(),
            limiter.clone(),
            "query_feed",
            json!({
                "link_id": link.link_id,
                "filters": [{ "field": "tax_id", "op": "eq", "value": "30-22222222-2" }]
            }),
            CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(filtered["total_returned"], 1);
        assert_eq!(filtered["rows"][0][1], "Belgrano SA");
        assert_eq!(filtered["truncated"], false);

        // 3. query_feed with search + pagination
        let page1 = dispatch(
            paths.clone(),
            "org.ejemplo.facturacion".into(),
            DEFAULT_PROFILE_ID.into(),
            scope.clone(),
            limiter.clone(),
            "query_feed",
            json!({
                "link_id": link.link_id,
                "search": ".ar",
                "order_by": "display_name",
                "order_dir": "desc",
                "limit": 2,
                "offset": 0
            }),
            CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(page1["total_returned"], 2);
        assert_eq!(page1["truncated"], true);
        assert_eq!(page1["next_offset"], 2);
        assert_eq!(page1["rows"][0][1], "Córdoba Coop");
        assert_eq!(page1["rows"][1][1], "Belgrano SA");
    }

    #[tokio::test]
    async fn blocks_raw_tables_non_filterable_fields_and_sql_injection_attempts() {
        let (_dir, paths, link) = setup_provider_and_consumer(false);
        let limiter = Arc::new(ExchangeLimiter::new());
        let scope = Some(ExchangeScope {
            consumes: vec!["palta.contact/v1".into(), "palta.table/v1".into()],
            max_links: 5,
        });

        // Raw table disguised as view MUST fail with E_FEED_VIEW_MISSING
        let raw_link = ExchangeLinksStore::create_link(
            &paths,
            "org.ejemplo.agenda",
            DEFAULT_PROFILE_ID,
            "raw_table_feed",
            "org.ejemplo.facturacion",
            DEFAULT_PROFILE_ID,
            false,
        )
        .unwrap();
        let err_table = dispatch(
            paths.clone(),
            "org.ejemplo.facturacion".into(),
            DEFAULT_PROFILE_ID.into(),
            scope.clone(),
            limiter.clone(),
            "query_feed",
            json!({ "link_id": raw_link.link_id }),
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(err_table.code, E_FEED_VIEW_MISSING);

        // Filtering on non-filterable column ('email' or SQL injection payload) fails
        let err_non_filter = dispatch(
            paths.clone(),
            "org.ejemplo.facturacion".into(),
            DEFAULT_PROFILE_ID.into(),
            scope.clone(),
            limiter.clone(),
            "query_feed",
            json!({
                "link_id": link.link_id,
                "filters": [{ "field": "email", "op": "eq", "value": "hola@acosta.ar" }]
            }),
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(err_non_filter.code, crate::error::E_INVALID_PARAMS);

        let err_sqli = dispatch(
            paths.clone(),
            "org.ejemplo.facturacion".into(),
            DEFAULT_PROFILE_ID.into(),
            scope.clone(),
            limiter.clone(),
            "query_feed",
            json!({
                "link_id": link.link_id,
                "order_by": "id; DROP TABLE clientes; --"
            }),
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(err_sqli.code, crate::error::E_INVALID_PARAMS);

        // SQLi string inside filter value is bound safely as text, returning 0 rows
        let safe_val = dispatch(
            paths.clone(),
            "org.ejemplo.facturacion".into(),
            DEFAULT_PROFILE_ID.into(),
            scope,
            limiter,
            "query_feed",
            json!({
                "link_id": link.link_id,
                "filters": [{ "field": "display_name", "op": "eq", "value": "' OR '1'='1" }]
            }),
            CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(safe_val["total_returned"], 0);
    }

    #[tokio::test]
    async fn enforces_cross_instance_isolation_pause_revoke_local_to_net_and_rate_limit() {
        let (_dir, paths, link) = setup_provider_and_consumer(true);
        create_profile(&paths, "org.ejemplo.facturacion", "estudio", "Estudio").unwrap();

        // Unacknowledged local -> net link MUST fail
        let err_l2n = ExchangeLinksStore::create_link(
            &paths,
            "org.ejemplo.agenda",
            DEFAULT_PROFILE_ID,
            "clientes",
            "org.ejemplo.facturacion",
            "estudio",
            false,
        )
        .unwrap_err();
        assert_eq!(err_l2n.code, crate::error::E_PERMISSION_DENIED);
        assert_eq!(err_l2n.details.unwrap()["local_to_net_risk"], true);

        // Provider discovery helper reports cross_profile and local_to_net_risk accurately
        let candidates = list_providers_for_schema(
            &paths,
            "palta.contact/v1",
            "org.ejemplo.facturacion",
            "estudio",
        )
        .unwrap();
        assert_eq!(candidates.len(), 1);
        assert!(candidates[0].cross_profile);
        assert!(candidates[0].local_to_net_risk);

        let scope = Some(ExchangeScope {
            consumes: vec!["palta.contact/v1".into()],
            max_links: 5,
        });

        // Different profile cannot use link_id belonging to default profile
        let err_cross = dispatch(
            paths.clone(),
            "org.ejemplo.facturacion".into(),
            "estudio".into(),
            scope.clone(),
            Arc::new(ExchangeLimiter::new()),
            "query_feed",
            json!({ "link_id": link.link_id }),
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(err_cross.code, E_LINK_NOT_FOUND);

        // Rate limit enforced cleanly
        let tight_limiter = Arc::new(ExchangeLimiter::with_limits(2, Duration::from_secs(60)));
        for _ in 0..2 {
            dispatch(
                paths.clone(),
                "org.ejemplo.facturacion".into(),
                DEFAULT_PROFILE_ID.into(),
                scope.clone(),
                tight_limiter.clone(),
                "query_feed",
                json!({ "link_id": link.link_id }),
                CancellationToken::new(),
            )
            .await
            .unwrap();
        }
        let err_rate = dispatch(
            paths.clone(),
            "org.ejemplo.facturacion".into(),
            DEFAULT_PROFILE_ID.into(),
            scope.clone(),
            tight_limiter,
            "query_feed",
            json!({ "link_id": link.link_id }),
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(err_rate.code, crate::error::E_QUOTA_EXCEEDED);

        // Pause -> E_LINK_PAUSED
        ExchangeLinksStore::pause_links_for_profile(
            &paths,
            "org.ejemplo.agenda",
            DEFAULT_PROFILE_ID,
        )
        .unwrap();
        let err_paused = dispatch(
            paths.clone(),
            "org.ejemplo.facturacion".into(),
            DEFAULT_PROFILE_ID.into(),
            scope.clone(),
            Arc::new(ExchangeLimiter::new()),
            "query_feed",
            json!({ "link_id": link.link_id }),
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(err_paused.code, E_LINK_PAUSED);

        // Revoke -> immediate E_LINK_NOT_FOUND
        assert!(ExchangeLinksStore::revoke_link(&paths, &link.link_id).unwrap());
        let err_revoked = dispatch(
            paths.clone(),
            "org.ejemplo.facturacion".into(),
            DEFAULT_PROFILE_ID.into(),
            scope,
            Arc::new(ExchangeLimiter::new()),
            "query_feed",
            json!({ "link_id": link.link_id }),
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(err_revoked.code, E_LINK_NOT_FOUND);
    }

    #[test]
    fn enforces_serialized_payload_byte_quota_with_truncation() {
        let (_dir, paths, link) = setup_provider_and_consumer(false);
        let perms = PermissionsStore::load(&paths.permissions_path()).unwrap();
        let feed = perms.modules["org.ejemplo.agenda"].exchange_feeds["clientes"].clone();
        let req = QueryFeedParams {
            link_id: link.link_id.clone(),
            filters: vec![],
            search: None,
            order_by: Some("id".into()),
            order_dir: Some("asc".into()),
            limit: Some(10),
            offset: Some(0),
        };
        // Force a tiny byte cap so only 1 row fits -> truncated = true, next_offset = 1
        let res = query_sqlite_view_sync(
            &paths,
            &link,
            &feed,
            &req,
            &CancellationToken::new(),
            Some(220),
        )
        .unwrap();
        assert_eq!(res["truncated"], true);
        assert_eq!(res["total_returned"], 1);
        assert_eq!(res["next_offset"], 1);
    }

    #[tokio::test]
    async fn validates_request_link_scopes_quota_and_enriches_link_summaries() {
        let (_dir, paths, _link) = setup_provider_and_consumer(true);
        let scope = Some(ExchangeScope {
            consumes: vec!["palta.contact/v1".into()],
            max_links: 2,
        });

        // Allowed schema -> returns requires_powerbox signal for Shell TCB
        let ok = dispatch(
            paths.clone(),
            "org.ejemplo.facturacion".into(),
            DEFAULT_PROFILE_ID.into(),
            scope.clone(),
            Arc::new(ExchangeLimiter::new()),
            "request_link",
            json!({ "schema": "palta.contact/v1", "reason": "  Elegir cliente para facturar  " }),
            CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(ok["requires_powerbox"], true);
        assert_eq!(ok["schema"], "palta.contact/v1");
        assert_eq!(ok["reason"], "Elegir cliente para facturar");

        // Undeclared schema -> E_PERMISSION_DENIED
        let denied = dispatch(
            paths.clone(),
            "org.ejemplo.facturacion".into(),
            DEFAULT_PROFILE_ID.into(),
            scope,
            Arc::new(ExchangeLimiter::new()),
            "request_link",
            json!({ "schema": "palta.note/v1" }),
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(denied.code, crate::error::E_PERMISSION_DENIED);

        // Quota exceeded when max_links == 1 and 1 link already exists
        let quota_err = dispatch(
            paths.clone(),
            "org.ejemplo.facturacion".into(),
            DEFAULT_PROFILE_ID.into(),
            Some(ExchangeScope {
                consumes: vec!["palta.contact/v1".into()],
                max_links: 1,
            }),
            Arc::new(ExchangeLimiter::new()),
            "request_link",
            json!({ "schema": "palta.contact/v1" }),
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(quota_err.code, crate::error::E_QUOTA_EXCEEDED);

        // Enriched link list carries human labels & risk flags for Shell UI
        let enriched = list_all_links_enriched(&paths).unwrap();
        assert_eq!(enriched.len(), 1);
        assert_eq!(enriched[0].source_module_name, "Agenda");
        assert_eq!(enriched[0].target_module_name, "Facturación");
        assert!(enriched[0].local_to_net_risk);
        assert!(enriched[0].local_to_net_acknowledged);
    }

    #[tokio::test]
    async fn records_metadata_only_audit_and_cleans_up_on_profile_delete_and_uninstall() {
        let (_dir, paths, link) = setup_provider_and_consumer(false);
        let scope = Some(ExchangeScope {
            consumes: vec!["palta.contact/v1".into()],
            max_links: 5,
        });

        // 1. Successful query writes metadata-only audit (ZERO row content leaked)
        dispatch(
            paths.clone(),
            "org.ejemplo.facturacion".into(),
            DEFAULT_PROFILE_ID.into(),
            scope.clone(),
            Arc::new(ExchangeLimiter::new()),
            "query_feed",
            json!({ "link_id": link.link_id }),
            CancellationToken::new(),
        )
        .await
        .unwrap();

        let audit_raw = fs::read_to_string(paths.exchange_audit_path()).unwrap();
        assert!(!audit_raw.contains("Acosta SRL"));
        assert!(!audit_raw.contains("hola@acosta.ar"));
        assert!(!audit_raw.contains("secreto"));

        let entries = read_exchange_audit(&paths, 10).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].outcome, "ok");
        assert_eq!(entries[0].row_count, 3);
        assert_eq!(entries[0].schema, "palta.contact/v1");

        // 2. Paused link attempt also records audit with error code
        ExchangeLinksStore::set_link_status(&paths, &link.link_id, ExchangeLinkStatus::Paused)
            .unwrap();
        let _ = dispatch(
            paths.clone(),
            "org.ejemplo.facturacion".into(),
            DEFAULT_PROFILE_ID.into(),
            scope,
            Arc::new(ExchangeLimiter::new()),
            "query_feed",
            json!({ "link_id": link.link_id }),
            CancellationToken::new(),
        )
        .await;
        let entries2 = read_exchange_audit(&paths, 10).unwrap();
        assert_eq!(entries2.len(), 2);
        assert_eq!(entries2[0].outcome, E_LINK_PAUSED); // Newest first

        clear_exchange_audit(&paths).unwrap();
        assert!(read_exchange_audit(&paths, 10).unwrap().is_empty());

        // 3. Profile deletion removes links involving that profile
        create_profile(
            &paths,
            "org.ejemplo.facturacion",
            "secundario",
            "Secundario",
        )
        .unwrap();
        let link2 = ExchangeLinksStore::create_link(
            &paths,
            "org.ejemplo.agenda",
            DEFAULT_PROFILE_ID,
            "clientes",
            "org.ejemplo.facturacion",
            "secundario",
            false,
        )
        .unwrap();
        crate::config::delete_profile(&paths, "org.ejemplo.facturacion", "secundario").unwrap();
        let after_del = ExchangeLinksStore::load(&paths.exchange_links_path()).unwrap();
        assert!(!after_del.links.iter().any(|l| l.link_id == link2.link_id));
        assert!(after_del.links.iter().any(|l| l.link_id == link.link_id));

        // 4. Uninstall removes all remaining links involving the module
        crate::installer::uninstall_module(&paths, "org.ejemplo.agenda", false).unwrap();
        let after_uninst = ExchangeLinksStore::load(&paths.exchange_links_path()).unwrap();
        assert!(after_uninst.links.is_empty());
    }

    #[tokio::test]
    async fn e2e_pilot_gestor_gastos_feed_consumed_by_estudio_facturacion() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        let lock = crate::bootstrap::RuntimeLock::embedded().unwrap();
        let pkgs = lock.allowed_packages_set();

        let src_toml = fs::read_to_string("../examples/gestor-gastos/module.toml").unwrap();
        let (src_m, src_scopes) =
            crate::manifest::ModuleManifest::parse_and_validate(&src_toml, &pkgs).unwrap();
        let dst_toml = fs::read_to_string("../examples/estudio-facturacion/module.toml").unwrap();
        let (dst_m, dst_scopes) =
            crate::manifest::ModuleManifest::parse_and_validate(&dst_toml, &pkgs).unwrap();

        let mut store = PermissionsStore::default();
        store.modules.insert(
            src_m.module.id.clone(),
            InstalledModuleRecord {
                module_id: src_m.module.id.clone(),
                name: src_m.module.name.clone(),
                summary: src_m.module.summary.clone(),
                category: src_m.module.category.clone(),
                keywords: src_m.module.keywords.clone(),
                version: src_m.module.version.clone(),
                entry: src_m.module.entry.clone(),
                ui_mode: src_m.ui.mode.clone(),
                iframe_entry: src_m.ui.entry.clone(),
                icon: src_m.module.icon.clone(),
                dependencies: vec![],
                supports_profiles: true,
                profiles: default_profiles_map(),
                installed_at: "2026-12-23T00:00:00Z".into(),
                granted_scopes: src_scopes,
                exchange_feeds: src_m.validated_exchange_feeds(),
            },
        );
        store.modules.insert(
            dst_m.module.id.clone(),
            InstalledModuleRecord {
                module_id: dst_m.module.id.clone(),
                name: dst_m.module.name.clone(),
                summary: dst_m.module.summary.clone(),
                category: dst_m.module.category.clone(),
                keywords: dst_m.module.keywords.clone(),
                version: dst_m.module.version.clone(),
                entry: dst_m.module.entry.clone(),
                ui_mode: dst_m.ui.mode.clone(),
                iframe_entry: dst_m.ui.entry.clone(),
                icon: dst_m.module.icon.clone(),
                dependencies: vec![],
                supports_profiles: true,
                profiles: default_profiles_map(),
                installed_at: "2026-12-23T00:00:00Z".into(),
                granted_scopes: dst_scopes.clone(),
                exchange_feeds: dst_m.validated_exchange_feeds(),
            },
        );
        store.save(&paths.permissions_path()).unwrap();

        // Populate Gestor de Gastos DB with its real v1+v2 schema
        let db_path = paths
            .profile_db_dir(&src_m.module.id, DEFAULT_PROFILE_ID)
            .join("principal.db");
        fs::create_dir_all(db_path.parent().unwrap()).unwrap();
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE gastos (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                concepto TEXT NOT NULL,
                monto REAL NOT NULL,
                categoria TEXT NOT NULL,
                fecha TEXT NOT NULL DEFAULT (date('now')),
                creado_en TEXT DEFAULT CURRENT_TIMESTAMP
             );
             CREATE VIEW v_exchange_gastos AS
             SELECT id, fecha AS date, concepto AS concept, monto AS amount, 'ARS' AS currency, categoria AS category FROM gastos;
             INSERT INTO gastos (concepto, monto, categoria, fecha) VALUES
                ('Fibra óptica oficina', 48500.0, 'Servicios', '2026-12-20'),
                ('Resmas A4', 19200.0, 'Insumos', '2026-12-22');",
        )
        .unwrap();

        let link = ExchangeLinksStore::create_link(
            &paths,
            &src_m.module.id,
            DEFAULT_PROFILE_ID,
            "gastos",
            &dst_m.module.id,
            DEFAULT_PROFILE_ID,
            false,
        )
        .unwrap();

        let res = dispatch(
            paths.clone(),
            dst_m.module.id.clone(),
            DEFAULT_PROFILE_ID.into(),
            dst_scopes.exchange,
            Arc::new(ExchangeLimiter::new()),
            "query_feed",
            json!({
                "link_id": link.link_id,
                "filters": [{ "field": "category", "op": "eq", "value": "Servicios" }],
                "order_by": "date",
                "order_dir": "desc"
            }),
            CancellationToken::new(),
        )
        .await
        .unwrap();

        assert_eq!(res["total_returned"], 1);
        assert_eq!(
            res["columns"],
            json!(["id", "date", "concept", "amount", "currency", "category"])
        );
        assert_eq!(res["rows"][0][2], "Fibra óptica oficina");
        assert_eq!(res["rows"][0][3], 48500.0);
        assert_eq!(res["rows"][0][4], "ARS");
    }
}
