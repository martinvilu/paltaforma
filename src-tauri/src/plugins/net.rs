use crate::config::{AppPaths, NetScope, HOST_VERSION};
use crate::error::{
    HostError, HostResult, E_HOST_NOT_ALLOWED, E_OFFLINE, E_REDIRECT_BLOCKED, E_SSRF_BLOCKED,
    E_UNSUPPORTED_SCHEME,
};
use crate::plugins::host::UiEventSink;
use crate::plugins::{sanitize_suggested_name, write_file_atomic, DialogProvider};
use futures_util::StreamExt;
use reqwest::header::{
    HeaderMap, HeaderName, HeaderValue, ETAG, IF_MODIFIED_SINCE, IF_NONE_MATCH, LAST_MODIFIED,
    LOCATION, USER_AGENT,
};
use reqwest::redirect::Policy;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::Write;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;
use url::Url;

pub const MAX_REQUEST_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_DOWNLOAD_BYTES: u64 = 50 * 1024 * 1024; // 50 MB for download_and_save
pub const MAX_NET_CACHE_BYTES: u64 = 20 * 1024 * 1024; // 20 MB per profile
pub const DEFAULT_TIMEOUT_MS: u64 = 15_000;
pub const MAX_TIMEOUT_MS: u64 = 60_000;
pub const MAX_REDIRECTS: usize = 5;
pub const GLOBAL_CONCURRENCY: usize = 16;
pub const PER_MODULE_CONCURRENCY: usize = 4;
pub const RATE_LIMIT_REFILL_PER_SEC: f64 = 0.5; // 30 req/min
pub const RATE_LIMIT_BURST: f64 = 10.0;
pub const MAX_AUDIT_ENTRIES: usize = 200;

const FORBIDDEN_REQUEST_HEADERS: &[&str] = &[
    "host",
    "content-length",
    "transfer-encoding",
    "proxy-authorization",
    "connection",
    "keep-alive",
    "te",
    "trailer",
    "upgrade",
];

const SENSITIVE_CROSS_ORIGIN_HEADERS: &[&str] = &["authorization", "proxy-authorization", "cookie"];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetAuditEntry {
    pub timestamp: String,
    pub module_id: String,
    pub profile_id: String,
    pub method: String,
    pub host: String,
    pub status: Option<u16>,
    pub from_cache: bool,
    pub cache_age_secs: Option<u64>,
    pub cache_max_age_secs: Option<u64>,
    pub cache_stale: Option<bool>,
    pub bytes: usize,
    pub error_code: Option<String>,
    // Fase 5 #238 & #240: Sanitized headers diagnostics & redirect count
    pub redirect_count: u8,
    pub final_host: Option<String>,
    pub injected_auth_header: Option<String>,
    pub sanitized_headers: Vec<String>,
}

/// Fase 4 #188: Masks sensitive query parameter values (`token`, `key`, `secret`, etc.) before logging or showing errors.
pub fn redact_sensitive_url_params(raw: &str) -> String {
    let Ok(mut parsed) = Url::parse(raw) else {
        return raw.to_string();
    };
    let pairs: Vec<(String, String)> = parsed
        .query_pairs()
        .map(|(k, v)| {
            let kl = k.to_ascii_lowercase();
            let sensitive = matches!(
                kl.as_str(),
                "token"
                    | "access_token"
                    | "api_key"
                    | "apikey"
                    | "key"
                    | "secret"
                    | "password"
                    | "passwd"
                    | "auth"
                    | "authorization"
                    | "sig"
                    | "signature"
                    | "jwt"
                    | "session"
            ) || kl.contains("token")
                || kl.contains("secret")
                || kl.contains("key");
            (
                k.into_owned(),
                if sensitive {
                    "***".to_string()
                } else {
                    v.into_owned()
                },
            )
        })
        .collect();
    if pairs.is_empty() {
        return parsed.to_string();
    }
    {
        let mut qp = parsed.query_pairs_mut();
        qp.clear();
        for (k, v) in pairs {
            qp.append_pair(&k, &v);
        }
    }
    parsed.to_string()
}

/// Fase 4 #186: Parses `Cache-Control: max-age=<secs>` (defaulting to 3600 s when absent).
pub fn parse_cache_max_age_secs(headers: &BTreeMap<String, String>) -> u64 {
    for (k, v) in headers {
        if k.eq_ignore_ascii_case("cache-control") {
            for part in v.split(',') {
                let p = part.trim().to_ascii_lowercase();
                if let Some(rest) = p.strip_prefix("max-age=") {
                    if let Ok(secs) = rest.trim().parse::<u64>() {
                        return secs;
                    }
                }
            }
        }
    }
    3600
}

#[derive(Debug, Clone, Serialize)]
pub struct HostNetStats {
    pub host: String,
    pub requests: usize,
    pub cache_hits: usize,
    pub cache_hit_rate_pct: u32,
    pub total_bytes: usize,
    pub errors: usize,
}

#[derive(Debug, Clone)]
struct TokenBucket {
    tokens: f64,
    last_refill: Instant,
}

impl TokenBucket {
    fn new() -> Self {
        Self {
            tokens: RATE_LIMIT_BURST,
            last_refill: Instant::now(),
        }
    }

    fn try_take(&mut self) -> Result<(), u64> {
        let now = Instant::now();
        let elapsed = now.duration_since(self.last_refill).as_secs_f64();
        self.tokens = (self.tokens + elapsed * RATE_LIMIT_REFILL_PER_SEC).min(RATE_LIMIT_BURST);
        self.last_refill = now;
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            Ok(())
        } else {
            let needed = (1.0 - self.tokens).max(0.0);
            let retry_secs = (needed / RATE_LIMIT_REFILL_PER_SEC).ceil().max(1.0) as u64;
            Err(retry_secs)
        }
    }

    fn remaining_tokens(&self) -> u32 {
        let elapsed = Instant::now()
            .duration_since(self.last_refill)
            .as_secs_f64();
        let cur = (self.tokens + elapsed * RATE_LIMIT_REFILL_PER_SEC).min(RATE_LIMIT_BURST);
        cur.floor().max(0.0) as u32
    }
}

/// Fase 9 #437: Rate-limit quota remaining per host for Settings display.
#[derive(Debug, Clone, Serialize)]
pub struct RateLimitHostStatus {
    pub host: String,
    pub remaining: u32,
    pub limit_per_min: u32,
}

/// Fase 9 #438: Generates a sanitized curl command (never includes auth headers, redacts sensitive query params).
pub fn build_sanitized_curl(method: &str, url: &str) -> String {
    let m = method.trim().to_ascii_uppercase();
    let safe_url = redact_sensitive_url_params(url).replace('\'', "'\\''");
    if m.is_empty() || m == "GET" {
        format!("curl -i '{safe_url}'")
    } else {
        format!("curl -i -X {m} '{safe_url}'")
    }
}

/// Fase 9 #436: Appends a network audit entry to `logs/net_audit_7d.jsonl`, rotating entries older than 7 days.
pub fn append_persistent_net_audit(paths: &AppPaths, entry: &NetAuditEntry) {
    let p = paths.logs_dir().join("net_audit_7d.jsonl");
    let _ = std::fs::create_dir_all(paths.logs_dir());
    if let Ok(line) = serde_json::to_string(entry) {
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&p)
        {
            use std::io::Write;
            let _ = writeln!(f, "{line}");
        }
    }
}

/// Fase 9 #436: Reads persisted network audit entries from the last 7 days (pruning older records on read).
pub fn read_persistent_net_audit(paths: &AppPaths, module_id: Option<&str>) -> Vec<NetAuditEntry> {
    let p = paths.logs_dir().join("net_audit_7d.jsonl");
    let Ok(raw) = std::fs::read_to_string(&p) else {
        return Vec::new();
    };
    let cutoff = chrono::Utc::now() - chrono::Duration::days(7);
    let mut kept: Vec<NetAuditEntry> = Vec::new();
    let mut needs_prune = false;
    for line in raw.lines() {
        let Ok(entry) = serde_json::from_str::<NetAuditEntry>(line) else {
            needs_prune = true;
            continue;
        };
        let fresh = chrono::DateTime::parse_from_rfc3339(&entry.timestamp)
            .map(|dt| dt.with_timezone(&chrono::Utc) >= cutoff)
            .unwrap_or(false);
        if fresh {
            kept.push(entry);
        } else {
            needs_prune = true;
        }
    }
    if kept.len() > 2000 {
        let excess = kept.len() - 2000;
        kept.drain(..excess);
        needs_prune = true;
    }
    if needs_prune {
        let out = kept
            .iter()
            .filter_map(|e| serde_json::to_string(e).ok())
            .collect::<Vec<_>>()
            .join("\n");
        let _ = std::fs::write(
            &p,
            if out.is_empty() {
                out
            } else {
                format!("{out}\n")
            },
        );
    }
    kept.into_iter()
        .rev()
        .filter(|e| module_id.is_none_or(|m| e.module_id == m))
        .collect()
}

/// Fase 6 #286: Metadata-only entry for cooperative offline retryable requests.
#[derive(Debug, Clone, Serialize)]
pub struct OfflineQueueEntry {
    pub id: String,
    pub timestamp: String,
    pub module_id: String,
    pub profile_id: String,
    pub method: String,
    pub host: String,
    pub url: String,
    pub tag: Option<String>,
}

/// Fase 6 #288: Allowed vs actually contacted host map entry.
#[derive(Debug, Clone, Serialize)]
pub struct NetHostUsageEntry {
    pub host: String,
    pub source: String, // "manifest" | "local" | "session"
    pub contacted: bool,
    pub request_count: usize,
    pub last_contacted_at: Option<String>,
}

/// Fase 6 #290: Result of probing connectivity against a specific host/port.
#[derive(Debug, Clone, Serialize)]
pub struct HostConnectivityProbe {
    pub host: String,
    pub port: u16,
    pub reachable: bool,
    pub dns_ms: u64,
    pub connect_ms: u64,
    pub resolved_ips: Vec<String>,
    pub message: String,
}

#[derive(Default)]
pub struct NetLimiter {
    global: OnceSemaphore,
    per_module: Mutex<HashMap<String, Arc<Semaphore>>>,
    rate_buckets: Mutex<HashMap<(String, String, String), TokenBucket>>,
    audit_log: Mutex<VecDeque<NetAuditEntry>>,
    /// Fase 2 #87: Session-only approved hosts (in memory only, never persisted to permissions.json)
    session_approved_hosts: Mutex<HashSet<(String, String)>>,
    /// Fase 6 #286: Cooperative offline retry queue (metadata-only, never stores secrets/bodies)
    offline_queue: Mutex<VecDeque<OfflineQueueEntry>>,
}

struct OnceSemaphore(Arc<Semaphore>);
impl Default for OnceSemaphore {
    fn default() -> Self {
        Self(Arc::new(Semaphore::new(GLOBAL_CONCURRENCY)))
    }
}

impl NetLimiter {
    pub fn new() -> Self {
        Self::default()
    }

    fn module_sem(&self, module_id: &str) -> Arc<Semaphore> {
        let mut map = self.per_module.lock().unwrap_or_else(|e| e.into_inner());
        map.entry(module_id.to_string())
            .or_insert_with(|| Arc::new(Semaphore::new(PER_MODULE_CONCURRENCY)))
            .clone()
    }

    pub fn check_rate_limit(
        &self,
        module_id: &str,
        profile_id: &str,
        host: &str,
    ) -> HostResult<()> {
        let mut map = self.rate_buckets.lock().unwrap_or_else(|e| e.into_inner());
        let bucket = map
            .entry((
                module_id.to_string(),
                profile_id.to_string(),
                host.to_string(),
            ))
            .or_insert_with(TokenBucket::new);
        match bucket.try_take() {
            Ok(()) => Ok(()),
            Err(retry_after_secs) => Err(HostError::new(
                crate::error::E_QUOTA_EXCEEDED,
                format!(
                    "Se superó el límite de frecuencia hacia '{host}'. Podés reintentar en {retry_after_secs} s."
                ),
                true,
            )
            .with_details(json!({
                "retry_after_secs": retry_after_secs,
                "host": host,
            }))),
        }
    }

    /// Fase 9 #437: Returns current remaining token-bucket quota per host for `(module_id, profile_id)`.
    pub fn rate_limit_statuses(
        &self,
        module_id: &str,
        profile_id: &str,
    ) -> Vec<RateLimitHostStatus> {
        let map = self.rate_buckets.lock().unwrap_or_else(|e| e.into_inner());
        let mut out: Vec<RateLimitHostStatus> = map
            .iter()
            .filter(|((m, p, _), _)| m == module_id && p == profile_id)
            .map(|((_, _, host), bucket)| RateLimitHostStatus {
                host: host.clone(),
                remaining: bucket.remaining_tokens(),
                limit_per_min: RATE_LIMIT_BURST as u32,
            })
            .collect();
        out.sort_by(|a, b| a.host.cmp(&b.host));
        out
    }

    pub fn record_audit(&self, entry: NetAuditEntry) {
        let mut log = self.audit_log.lock().unwrap_or_else(|e| e.into_inner());
        if log.len() >= MAX_AUDIT_ENTRIES {
            log.pop_front();
        }
        log.push_back(entry);
    }

    /// Fase 9 #436: Records in memory and optionally appends to 7-day rolling file when enabled in settings.
    pub fn record_audit_maybe_persist(&self, paths: &AppPaths, entry: NetAuditEntry) {
        let persist = crate::config::GlobalSettings::load_or_default(&paths.settings_path())
            .persist_net_audit_7d;
        if persist {
            append_persistent_net_audit(paths, &entry);
        }
        self.record_audit(entry);
    }

    pub fn recent_audit(&self, module_id: Option<&str>) -> Vec<NetAuditEntry> {
        let log = self.audit_log.lock().unwrap_or_else(|e| e.into_inner());
        log.iter()
            .rev()
            .filter(|e| module_id.is_none_or(|m| e.module_id == m))
            .cloned()
            .collect()
    }

    /// Fase 6 #286: Records a retryable request that could not run while offline.
    pub fn enqueue_offline_retry(&self, entry: OfflineQueueEntry) {
        let mut q = self.offline_queue.lock().unwrap_or_else(|e| e.into_inner());
        if q.len() >= 100 {
            q.pop_front();
        }
        q.push_back(entry);
    }

    pub fn list_offline_queue(&self, module_id: Option<&str>) -> Vec<OfflineQueueEntry> {
        let q = self.offline_queue.lock().unwrap_or_else(|e| e.into_inner());
        q.iter()
            .rev()
            .filter(|e| module_id.is_none_or(|m| e.module_id == m))
            .cloned()
            .collect()
    }

    pub fn clear_offline_queue(&self, module_id: Option<&str>) -> usize {
        let mut q = self.offline_queue.lock().unwrap_or_else(|e| e.into_inner());
        let before = q.len();
        if let Some(m) = module_id {
            q.retain(|e| e.module_id != m);
        } else {
            q.clear();
        }
        before.saturating_sub(q.len())
    }

    /// Fase 6 #288: Builds a comparison of allowed hosts vs hosts actually contacted in audit log.
    pub fn build_host_usage_map(
        &self,
        module_id: &str,
        scope: Option<&NetScope>,
    ) -> Vec<NetHostUsageEntry> {
        let audit = self.recent_audit(Some(module_id));
        let mut out: Vec<NetHostUsageEntry> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();

        let count_host = |pattern: &str| -> (usize, Option<String>) {
            let pat_lower = pattern.to_ascii_lowercase();
            let mut cnt = 0usize;
            let mut last: Option<String> = None;
            for e in &audit {
                let h = e.host.to_ascii_lowercase();
                let matches = if let Some(suf) = pat_lower.strip_prefix("*.") {
                    h.ends_with(&format!(".{suf}"))
                } else {
                    h == pat_lower
                };
                if matches {
                    cnt += 1;
                    if last.is_none() {
                        last = Some(e.timestamp.clone());
                    }
                }
            }
            (cnt, last)
        };

        if let Some(sc) = scope {
            for h in &sc.allowed_hosts {
                if seen.insert(h.to_ascii_lowercase()) {
                    let (request_count, last_contacted_at) = count_host(h);
                    out.push(NetHostUsageEntry {
                        host: h.clone(),
                        source: "manifest".to_string(),
                        contacted: request_count > 0,
                        request_count,
                        last_contacted_at,
                    });
                }
            }
            for h in &sc.allowed_local_hosts {
                if seen.insert(h.to_ascii_lowercase()) {
                    let (request_count, last_contacted_at) = count_host(h);
                    out.push(NetHostUsageEntry {
                        host: h.clone(),
                        source: "local".to_string(),
                        contacted: request_count > 0,
                        request_count,
                        last_contacted_at,
                    });
                }
            }
        }
        let session_hosts: Vec<String> = self
            .session_approved_hosts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|(m, _)| m == module_id)
            .map(|(_, h)| h.clone())
            .collect();
        for sh in session_hosts {
            if seen.insert(sh.to_ascii_lowercase()) {
                let (request_count, last_contacted_at) = count_host(&sh);
                out.push(NetHostUsageEntry {
                    host: sh,
                    source: "session".to_string(),
                    contacted: request_count > 0,
                    request_count,
                    last_contacted_at,
                });
            }
        }
        out
    }

    pub fn clear_audit(&self, module_id: Option<&str>) {
        let mut log = self.audit_log.lock().unwrap_or_else(|e| e.into_inner());
        match module_id {
            Some(m) => log.retain(|e| e.module_id != m),
            None => log.clear(),
        }
    }

    /// Fase 2 #87: Approves a host in memory only for the current host session.
    pub fn approve_session_host(&self, module_id: &str, host: &str) {
        self.session_approved_hosts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert((module_id.to_string(), host.trim().to_ascii_lowercase()));
    }

    pub fn is_session_host_approved(&self, module_id: &str, host: &str) -> bool {
        self.session_approved_hosts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains(&(module_id.to_string(), host.to_ascii_lowercase()))
    }

    /// Fase 3 #137: Aggregated network statistics grouped by host.
    pub fn stats_by_host(&self, module_id: Option<&str>) -> Vec<HostNetStats> {
        let log = self.audit_log.lock().unwrap_or_else(|e| e.into_inner());
        let mut agg: BTreeMap<String, (usize, usize, usize, usize)> = BTreeMap::new();
        for e in log.iter() {
            if module_id.is_some_and(|m| e.module_id != m) {
                continue;
            }
            let entry = agg.entry(e.host.clone()).or_insert((0, 0, 0, 0));
            entry.0 += 1;
            if e.from_cache {
                entry.1 += 1;
            }
            entry.2 += e.bytes;
            if e.error_code.is_some() {
                entry.3 += 1;
            }
        }
        let mut out: Vec<HostNetStats> = agg
            .into_iter()
            .map(|(host, (requests, cache_hits, total_bytes, errors))| {
                let rate = (cache_hits * 100).checked_div(requests).unwrap_or(0) as u32;
                HostNetStats {
                    host,
                    requests,
                    cache_hits,
                    cache_hit_rate_pct: rate,
                    total_bytes,
                    errors,
                }
            })
            .collect();
        out.sort_by_key(|a| std::cmp::Reverse(a.requests));
        out
    }
}

/// Checks whether an IPv4 address belongs to any RFC 6890 non-global / reserved range (SPEC.md §6.1).
pub fn is_blocked_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    o[0] == 0
        || o[0] == 10
        || (o[0] == 100 && (o[1] & 0b1100_0000) == 64)
        || o[0] == 127
        || (o[0] == 169 && o[1] == 254)
        || (o[0] == 172 && (o[1] & 0b1111_0000) == 16)
        || (o[0] == 192 && o[1] == 0 && o[2] == 0)
        || (o[0] == 192 && o[1] == 168)
        || (o[0] == 198 && (o[1] == 18 || o[1] == 19))
        || o[0] >= 224
}

/// Checks whether an IPv6 address belongs to any RFC 6890 non-global / tunnel range (SPEC.md §6.1).
pub fn is_blocked_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_blocked_ipv4(v4);
    }
    let s = ip.segments();
    if s[0] == 0 && s[1] == 0 && s[2] == 0 && s[3] == 0 && s[4] == 0 && s[5] == 0 {
        return true;
    }
    if s[0] == 0x0064
        && s[1] == 0xff9b
        && ((s[2] == 0 && s[3] == 0 && s[4] == 0 && s[5] == 0) || s[2] == 1)
    {
        return true;
    }
    if s[0] == 0x0100 && s[1] == 0 && s[2] == 0 && s[3] == 0 {
        return true;
    }
    if s[0] == 0x2001 && (s[1] == 0 || s[1] == 0x0db8) {
        return true;
    }
    if s[0] == 0x2002 {
        return true;
    }
    if (s[0] & 0xfe00) == 0xfc00 {
        return true;
    }
    if (s[0] & 0xffc0) == 0xfe80 {
        return true;
    }
    if (s[0] & 0xff00) == 0xff00 {
        return true;
    }
    false
}

/// Checks whether an IP is ALWAYS blocked even for Phase 3 `allowed_local_hosts`
/// (cloud metadata `169.254.0.0/16`, `0.0.0.0/8`, `::`, `fe80::/10`, and IPv4-mapped equivalents).
pub fn is_always_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            o[0] == 0 || (o[0] == 169 && o[1] == 254)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                let o = v4.octets();
                return o[0] == 0 || (o[0] == 169 && o[1] == 254);
            }
            let s = v6.segments();
            v6.is_unspecified() || (s[0] & 0xffc0) == 0xfe80
        }
    }
}

pub fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4),
        IpAddr::V6(v6) => is_blocked_ipv6(v6),
    }
}

/// Matches an exact host or a single-label subdomain wildcard (`*.ejemplo.org`).
/// Rejects apex (`ejemplo.org`) and multi-label subdomains (`a.b.ejemplo.org`) for wildcards.
pub fn host_matches_pattern(host: &str, pattern: &str) -> bool {
    let h = host.to_ascii_lowercase();
    let p = pattern.to_ascii_lowercase();
    if let Some(suffix) = p.strip_prefix("*.") {
        let Some(prefix) = h.strip_suffix(&format!(".{suffix}")) else {
            return false;
        };
        !prefix.is_empty() && !prefix.contains('.')
    } else {
        h == p
    }
}

fn has_env_proxy() -> bool {
    ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
        .iter()
        .any(|k| std::env::var(k).ok().is_some_and(|v| !v.trim().is_empty()))
}

fn matches_allowed_local_host(url: &Url, host: &str, scope: &NetScope) -> bool {
    let port = url.port();
    scope.allowed_local_hosts.iter().any(|entry| {
        let norm = entry.to_ascii_lowercase();
        if let Some((h, p)) = norm.rsplit_once(':') {
            if let Ok(pnum) = p.parse::<u16>() {
                return h.trim_matches(|c| c == '[' || c == ']') == host && port == Some(pnum);
            }
        }
        norm == host
    })
}

fn validate_target_url(
    raw: &str,
    scope: &NetScope,
    is_redirect: bool,
    session_approved: bool,
) -> HostResult<(Url, String, bool)> {
    let url = Url::parse(raw).map_err(|_| HostError::invalid_params("URL inválida."))?;
    let host = url
        .host_str()
        .ok_or_else(|| HostError::invalid_params("URL sin nombre de host."))?
        .trim_matches(|c| c == '[' || c == ']')
        .to_ascii_lowercase();

    // Cloud metadata & unspecified IPs are ALWAYS blocked regardless of allowed_local_hosts
    if host == "metadata.google.internal" || host == "metadata" {
        return Err(HostError::new(
            E_SSRF_BLOCKED,
            "Acceso a metadatos cloud bloqueado permanentemente.",
            false,
        ));
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_always_blocked_ip(ip) {
            return Err(HostError::new(
                E_SSRF_BLOCKED,
                "169.254.0.0/16 (incl. 169.254.169.254) y 0.0.0.0/8 están bloqueados permanentemente.",
                false,
            ));
        }
    }

    // Phase 3 optional LAN/intranet local host path
    if matches_allowed_local_host(&url, &host, scope) {
        let scheme = url.scheme();
        if scheme == "https" || (scheme == "http" && scope.allow_local_http) {
            return Ok((url, host, true));
        }
        return Err(HostError::new(
            E_UNSUPPORTED_SCHEME,
            "Para usar HTTP en allowed_local_hosts se requiere allow_local_http = true.",
            false,
        ));
    }

    if url.scheme() != "https" {
        return Err(if is_redirect {
            HostError::new(
                E_REDIRECT_BLOCKED,
                "Redirección bloqueada: solo se permite HTTPS.",
                false,
            )
        } else {
            HostError::new(
                E_UNSUPPORTED_SCHEME,
                "Solo se permiten peticiones con esquema https://.",
                false,
            )
        });
    }
    if url.port().is_some_and(|p| p != 443) {
        return Err(HostError::permission_denied(
            "Solo se permite el puerto HTTPS estándar (443).",
        ));
    }

    if host.parse::<IpAddr>().is_ok() {
        return Err(HostError::new(
            E_HOST_NOT_ALLOWED,
            "No se permiten direcciones IP literales.",
            false,
        ));
    }

    let allowed = scope
        .allowed_hosts
        .iter()
        .any(|pat| host_matches_pattern(&host, pat))
        || (scope.allow_user_urls
            && (session_approved
                || scope
                    .approved_user_hosts
                    .iter()
                    .any(|h| h.eq_ignore_ascii_case(&host))));

    if !allowed {
        return Err(if is_redirect {
            HostError::new(
                E_REDIRECT_BLOCKED,
                format!("Redirección bloqueada hacia host no autorizado: '{host}'."),
                false,
            )
        } else if scope.allow_user_urls {
            HostError::new(
                E_HOST_NOT_ALLOWED,
                format!("El dominio '{host}' requiere tu aprobación antes de conectarse."),
                false,
            )
            .with_details(json!({ "requires_prompt": true, "host": host }))
        } else {
            HostError::new(
                E_HOST_NOT_ALLOWED,
                format!("El host '{host}' no está en [permissions.net].allowed_hosts."),
                false,
            )
        });
    }

    Ok((url, host, false))
}

#[derive(Debug, Deserialize)]
struct NetRequestParams {
    method: String,
    url: String,
    #[serde(default)]
    headers: BTreeMap<String, String>,
    #[serde(default)]
    query: BTreeMap<String, String>,
    #[serde(default)]
    body: Option<Value>,
    #[serde(default = "default_response_type")]
    response_type: String,
    #[serde(default)]
    timeout_ms: Option<u64>,
    #[serde(default)]
    auth_profile: Option<String>,
    #[serde(default = "default_cache_mode")]
    cache_mode: String, // "default" | "prefer_cache_offline" | "no_cache"
    #[serde(default)]
    retryable: bool,
    #[serde(default)]
    retry_tag: Option<String>,
}

#[derive(Debug, Deserialize)]
struct DownloadAndSaveParams {
    url: String,
    suggested_name: String,
    #[serde(default)]
    headers: BTreeMap<String, String>,
    #[serde(default)]
    timeout_ms: Option<u64>,
    #[serde(default)]
    auth_profile: Option<String>,
}

fn default_response_type() -> String {
    "json".to_string()
}

fn default_cache_mode() -> String {
    "default".to_string()
}

/// Strips standard sensitive headers AND any custom auth headers injected by `auth_profiles`
/// whenever a redirect crosses an origin boundary (SPEC.md §6.1).
pub fn strip_cross_origin_headers(headers: &mut HeaderMap, extra_auth_headers: &[String]) {
    for name in SENSITIVE_CROSS_ORIGIN_HEADERS {
        headers.remove(*name);
    }
    for custom in extra_auth_headers {
        if let Ok(hn) = HeaderName::from_bytes(custom.to_ascii_lowercase().as_bytes()) {
            headers.remove(hn);
        }
    }
}

pub fn keychain_entry_key(module_id: &str, profile_id: &str, auth_profile: &str) -> String {
    format!("net:{module_id}:{profile_id}:{auth_profile}")
}

pub fn store_auth_secret(
    module_id: &str,
    profile_id: &str,
    auth_profile: &str,
    secret: &str,
) -> HostResult<()> {
    let key = keychain_entry_key(module_id, profile_id, auth_profile);
    let entry = keyring::Entry::new("paltaforma", &key).map_err(|_| {
        HostError::backend("No se pudo acceder al llavero seguro del sistema operativo.")
    })?;
    entry.set_password(secret).map_err(|_| {
        HostError::backend("No se pudo guardar la credencial en el llavero del sistema.")
    })
}

pub fn delete_auth_secret(module_id: &str, profile_id: &str, auth_profile: &str) -> HostResult<()> {
    let key = keychain_entry_key(module_id, profile_id, auth_profile);
    let entry = keyring::Entry::new("paltaforma", &key).map_err(|_| {
        HostError::backend("No se pudo acceder al llavero seguro del sistema operativo.")
    })?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(HostError::backend(
            "No se pudo eliminar la credencial del llavero del sistema.",
        )),
    }
}

/// Checks whether a secret exists in the OS keychain without ever returning its value (QoL #73).
pub fn check_auth_secret_configured(module_id: &str, profile_id: &str, auth_profile: &str) -> bool {
    let key = keychain_entry_key(module_id, profile_id, auth_profile);
    keyring::Entry::new("paltaforma", &key)
        .and_then(|e| e.get_password())
        .is_ok()
}

/// Fase 5 #236: Probes OS keychain availability (Secret Service / Keychain / Credential Manager).
pub fn check_keychain_health() -> Value {
    let entry = match keyring::Entry::new("paltaforma", "__paltaforma_health_probe__") {
        Ok(e) => e,
        Err(_) => {
            return json!({
                "available": false,
                "message": "El llavero seguro del sistema operativo no está disponible. En Linux asegurate de tener activo gnome-keyring o kwallet (Secret Service)."
            });
        }
    };
    match entry.get_password() {
        Ok(_) | Err(keyring::Error::NoEntry) => json!({
            "available": true,
            "message": "Llavero seguro del sistema operativo disponible."
        }),
        Err(_) => json!({
            "available": false,
            "message": "No se pudo consultar el llavero del SO (posible entorno headless o sin Secret Service). En Linux habilitá gnome-keyring o kwallet."
        }),
    }
}

/// Runs lightweight connectivity, system proxy & real latency diagnostics for Settings UI (QoL #79 & Fase 4 #189).
pub async fn network_diagnostics(limiter: &NetLimiter, offline_mode: bool) -> Value {
    let proxy_env = ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
        .iter()
        .find_map(|k| std::env::var(k).ok().filter(|v| !v.trim().is_empty()));
    let mut dns_ok = false;
    let mut dns_latency_ms: Option<u64> = None;
    let mut https_latency_ms: Option<u64> = None;
    // Fase 7 #339: Explicitly probe configured HTTPS_PROXY to distinguish proxy failure vs internet outage
    let mut proxy_reachable: Option<bool> = None;
    let mut proxy_warning: Option<String> = None;

    if !offline_mode {
        if let Some(ref raw_proxy) = proxy_env {
            if let Ok(parsed) = Url::parse(raw_proxy) {
                if let Some(phost) = parsed.host_str() {
                    let pport = parsed.port_or_known_default().unwrap_or(8080);
                    let ok = tokio::time::timeout(
                        Duration::from_secs(3),
                        tokio::net::TcpStream::connect((phost, pport)),
                    )
                    .await
                    .is_ok_and(|r| r.is_ok());
                    proxy_reachable = Some(ok);
                    if !ok {
                        proxy_warning = Some(format!(
                            "HTTPS_PROXY ({phost}:{pport}) está configurado pero no responde. Revisá tu proxy corporativo."
                        ));
                    }
                }
            }
        }

        let t0 = Instant::now();
        let resolved = tokio::time::timeout(
            Duration::from_secs(3),
            tokio::net::lookup_host(("cdn.jsdelivr.net", 443)),
        )
        .await
        .ok()
        .and_then(|r| r.ok())
        .and_then(|mut it| it.next());
        if let Some(addr) = resolved {
            dns_ok = true;
            dns_latency_ms = Some(t0.elapsed().as_millis() as u64);
            let t1 = Instant::now();
            if tokio::time::timeout(Duration::from_secs(3), tokio::net::TcpStream::connect(addr))
                .await
                .is_ok_and(|r| r.is_ok())
            {
                https_latency_ms = Some(t1.elapsed().as_millis() as u64);
            }
        }
    }
    let audit_count = limiter.recent_audit(None).len();
    json!({
        "offline_mode": offline_mode,
        "https_proxy_configured": proxy_env.is_some(),
        "https_proxy_reachable": proxy_reachable,
        "https_proxy_warning": proxy_warning,
        "native_root_certs_enabled": true,
        "dns_ok": dns_ok,
        "dns_latency_ms": dns_latency_ms,
        "https_latency_ms": https_latency_ms,
        "audit_entries": audit_count,
    })
}

/// Fase 7 #338: Summarizes `net_cache/` disk usage (file count and bytes) grouped by domain host.
#[derive(Debug, Clone, Serialize)]
pub struct NetCacheHostSummary {
    pub host: String,
    pub entries: usize,
    pub total_bytes: u64,
}

pub fn summarize_net_cache_by_host(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
) -> Vec<NetCacheHostSummary> {
    let dir = paths.profile_net_cache_dir(module_id, profile_id);
    let Ok(rd) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut agg: BTreeMap<String, (usize, u64)> = BTreeMap::new();
    for entry in rd.flatten() {
        let p = entry.path();
        if p.extension().and_then(|x| x.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&p) else {
            continue;
        };
        let Ok(meta) = serde_json::from_str::<CachedMeta>(&raw) else {
            continue;
        };
        let host = Url::parse(&meta.final_url)
            .ok()
            .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
            .unwrap_or_else(|| "desconocido".to_string());
        let body_path = p.with_extension("bin");
        let sz = fs::metadata(&p).map(|m| m.len()).unwrap_or(0)
            + fs::metadata(&body_path).map(|m| m.len()).unwrap_or(0);
        let cur = agg.entry(host).or_insert((0, 0));
        cur.0 += 1;
        cur.1 += sz;
    }
    agg.into_iter()
        .map(|(host, (entries, total_bytes))| NetCacheHostSummary {
            host,
            entries,
            total_bytes,
        })
        .collect()
}

fn load_auth_secret(module_id: &str, profile_id: &str, auth_profile: &str) -> HostResult<String> {
    let key = keychain_entry_key(module_id, profile_id, auth_profile);
    let entry = keyring::Entry::new("paltaforma", &key).map_err(|_| {
        HostError::backend("No se pudo acceder al llavero seguro del sistema operativo.")
    })?;
    entry.get_password().map_err(|e| match e {
        keyring::Error::NoEntry => HostError::not_found(format!(
            "Falta configurar la credencial '{auth_profile}' en Ajustes → Credenciales."
        )),
        _ => HostError::backend("No se pudo leer la credencial desde el llavero del sistema."),
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedMeta {
    status: u16,
    headers: BTreeMap<String, String>,
    final_url: String,
    etag: Option<String>,
    last_modified: Option<String>,
    stored_at: String,
}

fn compute_cache_age_secs(stored_at: &str) -> Option<u64> {
    let dt = chrono::DateTime::parse_from_rfc3339(stored_at).ok()?;
    let secs = chrono::Utc::now()
        .signed_duration_since(dt.with_timezone(&chrono::Utc))
        .num_seconds();
    Some(secs.max(0) as u64)
}

/// Fase 3 #138: Invalidates cached responses belonging strictly to `target_host`.
pub fn invalidate_net_cache_for_host(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    target_host: &str,
) -> usize {
    let cache_dir = paths.profile_net_cache_dir(module_id, profile_id);
    let Ok(entries) = fs::read_dir(&cache_dir) else {
        return 0;
    };
    let want = target_host.trim().to_ascii_lowercase();
    let mut removed = 0usize;
    for e in entries.flatten() {
        let p = e.path();
        let Some(fname) = p.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !fname.ends_with(".meta.json") {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&p) else {
            continue;
        };
        let Ok(meta) = serde_json::from_str::<CachedMeta>(&raw) else {
            continue;
        };
        let host_match = Url::parse(&meta.final_url)
            .ok()
            .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
            .is_some_and(|h| h == want);
        if host_match {
            let key = fname.trim_end_matches(".meta.json");
            let _ = fs::remove_file(&p);
            let _ = fs::remove_file(cache_dir.join(format!("{key}.body")));
            removed += 1;
        }
    }
    removed
}

/// Fase 3 #140: Probes TCP reachability for declared `allowed_local_hosts`.
pub async fn check_local_hosts_reachability(hosts: &[String]) -> Vec<Value> {
    let mut out = Vec::with_capacity(hosts.len());
    for raw in hosts {
        let (host, port) = if let Some((h, p)) = raw.rsplit_once(':') {
            (h.trim_matches(['[', ']']), p.parse::<u16>().unwrap_or(443))
        } else {
            (raw.trim_matches(['[', ']']), 443)
        };
        let start = Instant::now();
        let reachable = tokio::time::timeout(
            Duration::from_millis(1500),
            tokio::net::TcpStream::connect((host, port)),
        )
        .await
        .ok()
        .and_then(|r| r.ok())
        .is_some();
        out.push(json!({
            "host": raw,
            "reachable": reachable,
            "latency_ms": start.elapsed().as_millis() as u64,
        }));
    }
    out
}

fn map_reqwest_error(e: &reqwest::Error) -> HostError {
    if e.is_timeout() {
        return HostError::timeout("La petición HTTPS excedió el tiempo límite.");
    }
    // Fase 3 #139: Friendly TLS / certificate / system clock diagnostic message
    let msg_lower = e.to_string().to_ascii_lowercase();
    if msg_lower.contains("cert")
        || msg_lower.contains("tls")
        || msg_lower.contains("ssl")
        || msg_lower.contains("expired")
        || msg_lower.contains("handshake")
        || msg_lower.contains("unknown issuer")
    {
        return HostError::backend(
            "Error de certificado TLS: el certificado del servidor puede estar vencido, no ser confiable o el reloj del sistema estar desajustado.",
        );
    }
    if e.is_connect() {
        return HostError::new(E_OFFLINE, "No se pudo establecer la conexión HTTPS.", true);
    }
    HostError::backend("Error en la conexión HTTPS/TLS.")
}

fn cache_key_hex(url: &str, response_type: &str) -> String {
    let mut h = Sha256::new();
    h.update(url.as_bytes());
    h.update(b"\0");
    h.update(response_type.as_bytes());
    hex::encode(h.finalize())
}

fn read_net_cache(cache_dir: &Path, key: &str) -> Option<(CachedMeta, Vec<u8>)> {
    let meta_path = cache_dir.join(format!("{key}.meta.json"));
    let body_path = cache_dir.join(format!("{key}.body"));
    let meta: CachedMeta = serde_json::from_str(&fs::read_to_string(meta_path).ok()?).ok()?;
    let body = fs::read(body_path).ok()?;
    Some((meta, body))
}

fn write_net_cache(cache_dir: &Path, key: &str, meta: &CachedMeta, body: &[u8]) -> HostResult<()> {
    fs::create_dir_all(cache_dir)
        .map_err(|_| HostError::backend("No se pudo crear el directorio net_cache."))?;
    enforce_net_cache_quota(cache_dir, body.len() as u64);
    let meta_bytes = serde_json::to_vec(meta)
        .map_err(|_| HostError::backend("No se pudo serializar metadatos de caché."))?;
    write_file_atomic(&cache_dir.join(format!("{key}.meta.json")), &meta_bytes)?;
    write_file_atomic(&cache_dir.join(format!("{key}.body")), body)?;
    Ok(())
}

fn enforce_net_cache_quota(cache_dir: &Path, incoming_bytes: u64) {
    let Ok(entries) = fs::read_dir(cache_dir) else {
        return;
    };
    let mut items: Vec<(PathBuf, u64, std::time::SystemTime)> = entries
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            let m = e.metadata().ok()?;
            if m.is_file() {
                Some((
                    p,
                    m.len(),
                    m.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH),
                ))
            } else {
                None
            }
        })
        .collect();
    let mut total: u64 = items.iter().map(|i| i.1).sum();
    if total + incoming_bytes <= MAX_NET_CACHE_BYTES {
        return;
    }
    items.sort_by_key(|i| i.2);
    for (p, sz, _) in items {
        if total + incoming_bytes <= MAX_NET_CACHE_BYTES {
            break;
        }
        let _ = fs::remove_file(&p);
        total = total.saturating_sub(sz);
    }
}

fn parse_response_body(response_type: &str, buf: &[u8]) -> HostResult<Value> {
    match response_type {
        "json" => serde_json::from_slice::<Value>(buf)
            .map_err(|_| HostError::backend("La respuesta remota no es JSON válido.")),
        _ => Ok(Value::String(String::from_utf8_lossy(buf).into_owned())),
    }
}

fn inject_auth_profile(
    module_id: &str,
    profile_id: &str,
    scope: &NetScope,
    auth_profile: Option<&str>,
    target_host: &str,
    req_headers: &mut HeaderMap,
) -> HostResult<Vec<String>> {
    let Some(name) = auth_profile else {
        return Ok(Vec::new());
    };
    let cfg = scope.auth_profiles.get(name).ok_or_else(|| {
        HostError::permission_denied(format!(
            "El perfil de autenticación '{name}' no está declarado en [permissions.net.auth_profiles]."
        ))
    })?;
    if !cfg.host.eq_ignore_ascii_case(target_host) {
        return Err(HostError::permission_denied(format!(
            "El perfil de autenticación '{name}' solo puede usarse contra '{}'.",
            cfg.host
        )));
    }
    let secret = load_auth_secret(module_id, profile_id, name)?;
    let full_val = match &cfg.scheme {
        Some(scheme) if !scheme.trim().is_empty() => format!("{} {secret}", scheme.trim()),
        _ => secret,
    };
    let hname = HeaderName::from_bytes(cfg.header.to_ascii_lowercase().as_bytes())
        .map_err(|_| HostError::invalid_params("Nombre de cabecera auth_profile inválido."))?;
    let hval = HeaderValue::from_str(&full_val).map_err(|_| {
        HostError::invalid_params("Valor de secreto contiene caracteres inválidos.")
    })?;
    req_headers.insert(hname, hval);
    Ok(vec![cfg.header.to_ascii_lowercase()])
}

async fn build_pinned_client(
    current_host: &str,
    port: u16,
    is_local: bool,
    allow_http: bool,
    timeout_ms: u64,
    proxied: bool,
) -> HostResult<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .min_tls_version(reqwest::tls::Version::TLS_1_2)
        .https_only(!(is_local && allow_http))
        .redirect(Policy::none())
        .timeout(Duration::from_millis(timeout_ms));

    if !proxied || is_local {
        let addrs: Vec<SocketAddr> = tokio::net::lookup_host((current_host, port))
            .await
            .map_err(|_| {
                HostError::new(
                    E_OFFLINE,
                    "No se pudo resolver el host remoto (sin conexión o DNS inaccesible).",
                    true,
                )
            })?
            .collect();

        if addrs.is_empty() {
            return Err(HostError::new(
                E_OFFLINE,
                "El DNS no devolvió direcciones.",
                true,
            ));
        }
        for addr in &addrs {
            if is_always_blocked_ip(addr.ip()) || (!is_local && is_blocked_ip(addr.ip())) {
                return Err(HostError::new(
                    E_SSRF_BLOCKED,
                    "Conexión bloqueada: el host resolvió a una dirección IP privada o reservada.",
                    false,
                ));
            }
        }
        let pinned = addrs[0];
        builder = builder.no_proxy().resolve(current_host, pinned);
    }

    builder
        .build()
        .map_err(|_| HostError::backend("No se pudo inicializar el cliente HTTPS."))
}

#[allow(clippy::too_many_arguments)]
pub async fn dispatch(
    paths: AppPaths,
    module_id: String,
    profile_id: String,
    scope: Option<NetScope>,
    safe_mode: bool,
    offline_mode: bool,
    limiter: Arc<NetLimiter>,
    dialogs: Arc<dyn DialogProvider>,
    ui_sink: Arc<dyn UiEventSink>,
    method: &str,
    params: Value,
    cancel: CancellationToken,
) -> HostResult<Value> {
    let scope = scope.ok_or_else(|| {
        HostError::permission_denied("El módulo no tiene permisos de red [permissions.net].")
    })?;

    match method {
        "request" => {
            handle_request(
                paths,
                module_id,
                profile_id,
                scope,
                safe_mode,
                offline_mode,
                limiter,
                params,
                cancel,
            )
            .await
        }
        "download_and_save" => {
            handle_download_and_save(
                paths,
                module_id,
                profile_id,
                scope,
                offline_mode,
                limiter,
                dialogs,
                ui_sink,
                params,
                cancel,
            )
            .await
        }
        _ => Err(HostError::not_found(format!(
            "Método desconocido en native.net: '{method}'."
        ))),
    }
}

#[allow(clippy::too_many_arguments)]
async fn handle_request(
    paths: AppPaths,
    module_id: String,
    profile_id: String,
    scope: NetScope,
    safe_mode: bool,
    offline_mode: bool,
    limiter: Arc<NetLimiter>,
    params: Value,
    cancel: CancellationToken,
) -> HostResult<Value> {
    let p: NetRequestParams = serde_json::from_value(params)
        .map_err(|_| HostError::invalid_params("Parámetros inválidos para net.request."))?;

    let http_method_str = p.method.to_ascii_uppercase();
    if safe_mode && !matches!(http_method_str.as_str(), "GET" | "HEAD") {
        return Err(HostError::permission_denied(
            "En modo seguro solo se permiten peticiones HTTP de lectura (GET/HEAD).",
        ));
    }
    if !scope.allowed_methods.contains(&http_method_str) {
        return Err(HostError::permission_denied(format!(
            "El método HTTP '{http_method_str}' no está autorizado en [permissions.net].allowed_methods."
        )));
    }
    let req_method = Method::from_bytes(http_method_str.as_bytes())
        .map_err(|_| HostError::invalid_params("Método HTTP inválido."))?;

    if !matches!(p.response_type.as_str(), "json" | "text") {
        return Err(HostError::invalid_params(
            "response_type debe ser 'json' o 'text'.",
        ));
    }
    if !matches!(
        p.cache_mode.as_str(),
        "default" | "prefer_cache_offline" | "no_cache"
    ) {
        return Err(HostError::invalid_params(
            "cache_mode debe ser 'default', 'prefer_cache_offline' o 'no_cache'.",
        ));
    }

    // Fase 6 #287: Respect per-app configured max timeout from GlobalSettings (clamped 5..=60 s)
    let gs = crate::config::GlobalSettings::load_or_default(&paths.settings_path());
    let app_max_ms = gs
        .app_net_timeout_secs
        .get(&module_id)
        .copied()
        .map(|s| s.clamp(5, 60) * 1000)
        .unwrap_or(MAX_TIMEOUT_MS);
    let default_ms = gs
        .app_net_timeout_secs
        .get(&module_id)
        .copied()
        .map(|s| s.clamp(5, 60) * 1000)
        .unwrap_or(DEFAULT_TIMEOUT_MS);
    let timeout_ms = p.timeout_ms.unwrap_or(default_ms).clamp(500, app_max_ms);

    let initial_host_hint = Url::parse(&p.url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .unwrap_or_default();
    let session_ok = limiter.is_session_host_approved(&module_id, &initial_host_hint);
    let (mut current_url, mut current_host, mut current_is_local) =
        validate_target_url(&p.url, &scope, false, session_ok)?;
    if !p.query.is_empty() {
        let mut pairs = current_url.query_pairs_mut();
        for (k, v) in &p.query {
            pairs.append_pair(k, v);
        }
    }

    limiter.check_rate_limit(&module_id, &profile_id, &current_host)?;

    let mut req_headers = HeaderMap::new();
    for (k, v) in &p.headers {
        let lower = k.to_ascii_lowercase();
        if FORBIDDEN_REQUEST_HEADERS.contains(&lower.as_str()) {
            return Err(HostError::permission_denied(format!(
                "Cabecera HTTP prohibida: '{k}'."
            )));
        }
        let name = HeaderName::from_bytes(lower.as_bytes()).map_err(|_| {
            HostError::invalid_params(format!("Nombre de cabecera inválido: '{k}'."))
        })?;
        let val = HeaderValue::from_str(v).map_err(|_| {
            HostError::invalid_params(format!("Valor de cabecera inválido para '{k}'."))
        })?;
        req_headers.insert(name, val);
    }
    let ua = format!("paltaforma/{HOST_VERSION} ({module_id})");
    req_headers.insert(
        USER_AGENT,
        HeaderValue::from_str(&ua).expect("valid user-agent"),
    );

    let injected_auth_headers = inject_auth_profile(
        &module_id,
        &profile_id,
        &scope,
        p.auth_profile.as_deref(),
        &current_host,
        &mut req_headers,
    )?;
    // Fase 5 #238: Capture ONLY header names (never secret values) for 401/403 network diagnostics
    let sanitized_header_names: Vec<String> =
        req_headers.keys().map(|k| k.as_str().to_string()).collect();
    let injected_auth_hdr = injected_auth_headers.first().cloned();
    let initial_req_host = current_host.clone();

    // Conditional cache setup (GET + allow_cache + cache_mode != no_cache)
    let use_cache = scope.allow_cache && req_method == Method::GET && p.cache_mode != "no_cache";
    let cache_dir = paths.profile_net_cache_dir(&module_id, &profile_id);
    let cache_key = cache_key_hex(current_url.as_str(), &p.response_type);
    let cached = if use_cache {
        read_net_cache(&cache_dir, &cache_key)
    } else {
        None
    };

    // QoL #72: Global offline mode cuts all outbound requests and forces cache fallback if available
    if offline_mode {
        if let Some((cmeta, cbody)) = cached {
            let data = parse_response_body(&p.response_type, &cbody)?;
            let age_secs = compute_cache_age_secs(&cmeta.stored_at);
            let max_age = parse_cache_max_age_secs(&cmeta.headers);
            let stale = age_secs.is_some_and(|a| a > max_age);
            limiter.record_audit(NetAuditEntry {
                timestamp: chrono::Utc::now().to_rfc3339(),
                module_id,
                profile_id,
                method: http_method_str,
                host: current_host,
                status: Some(cmeta.status),
                from_cache: true,
                cache_age_secs: age_secs,
                cache_max_age_secs: Some(max_age),
                cache_stale: Some(stale),
                bytes: cbody.len(),
                error_code: None,
                redirect_count: 0,
                final_host: None,
                injected_auth_header: injected_auth_hdr.clone(),
                sanitized_headers: sanitized_header_names.clone(),
            });
            return Ok(json!({
                "status": cmeta.status,
                "headers": cmeta.headers,
                "data": data,
                "final_url": redact_sensitive_url_params(&cmeta.final_url),
                "from_cache": true,
                "cache_age_secs": age_secs,
                "cache_max_age_secs": max_age,
                "cache_stale": stale,
            }));
        }
        limiter.record_audit(NetAuditEntry {
            timestamp: chrono::Utc::now().to_rfc3339(),
            module_id,
            profile_id,
            method: http_method_str,
            host: current_host,
            status: None,
            from_cache: false,
            cache_age_secs: None,
            cache_max_age_secs: None,
            cache_stale: None,
            bytes: 0,
            error_code: Some(E_OFFLINE.to_string()),
            redirect_count: 0,
            final_host: None,
            injected_auth_header: injected_auth_hdr.clone(),
            sanitized_headers: sanitized_header_names.clone(),
        });
        return Err(HostError::new(
            E_OFFLINE,
            "El modo sin conexión está activado y no hay datos en caché para esta URL.",
            true,
        ));
    }
    if let Some((ref cmeta, _)) = cached {
        if let Some(ref etag) = cmeta.etag {
            if let Ok(v) = HeaderValue::from_str(etag) {
                req_headers.insert(IF_NONE_MATCH, v);
            }
        }
        if let Some(ref lm) = cmeta.last_modified {
            if let Ok(v) = HeaderValue::from_str(lm) {
                req_headers.insert(IF_MODIFIED_SINCE, v);
            }
        }
    }

    let mut body_bytes: Option<Vec<u8>> = None;
    if let Some(b) = &p.body {
        let (bytes, is_json) = match b {
            Value::String(s) => (s.as_bytes().to_vec(), false),
            other => (
                serde_json::to_vec(other)
                    .map_err(|_| HostError::invalid_params("No se pudo serializar body JSON."))?,
                true,
            ),
        };
        if bytes.len() > MAX_REQUEST_BYTES {
            return Err(HostError::quota_exceeded(
                "El cuerpo de la petición supera el límite de 2 MB.",
            ));
        }
        if is_json && !req_headers.contains_key(reqwest::header::CONTENT_TYPE) {
            req_headers.insert(
                reqwest::header::CONTENT_TYPE,
                HeaderValue::from_static("application/json"),
            );
        }
        body_bytes = Some(bytes);
    }

    let _global_permit = limiter
        .global
        .0
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| HostError::backend("Semáforo de red cerrado."))?;
    let _mod_permit = limiter
        .module_sem(&module_id)
        .acquire_owned()
        .await
        .map_err(|_| HostError::backend("Semáforo de módulo cerrado."))?;

    let proxied = has_env_proxy();
    let mut cur_method = req_method;
    let mut cur_body = body_bytes;
    let mut origin = (
        current_url.scheme().to_string(),
        current_host.clone(),
        current_url.port_or_known_default().unwrap_or(443),
    );

    for hop in 0..=MAX_REDIRECTS {
        if cancel.is_cancelled() {
            return Err(HostError::cancelled());
        }

        let cur_port = current_url.port_or_known_default().unwrap_or(443);
        let client = match build_pinned_client(
            &current_host,
            cur_port,
            current_is_local,
            scope.allow_local_http,
            timeout_ms,
            proxied,
        )
        .await
        {
            Ok(c) => c,
            Err(e) if e.code == E_OFFLINE && p.cache_mode == "prefer_cache_offline" => {
                if let Some((cmeta, cbody)) = cached {
                    let data = parse_response_body(&p.response_type, &cbody)?;
                    let age_secs = compute_cache_age_secs(&cmeta.stored_at);
                    let max_age = parse_cache_max_age_secs(&cmeta.headers);
                    let stale = age_secs.is_some_and(|a| a > max_age);
                    limiter.record_audit(NetAuditEntry {
                        timestamp: chrono::Utc::now().to_rfc3339(),
                        module_id,
                        profile_id,
                        method: http_method_str,
                        host: initial_req_host.clone(),
                        status: Some(cmeta.status),
                        from_cache: true,
                        cache_age_secs: age_secs,
                        cache_max_age_secs: Some(max_age),
                        cache_stale: Some(stale),
                        bytes: cbody.len(),
                        error_code: None,
                        redirect_count: hop as u8,
                        final_host: (current_host != initial_req_host)
                            .then(|| current_host.clone()),
                        injected_auth_header: injected_auth_hdr.clone(),
                        sanitized_headers: sanitized_header_names.clone(),
                    });
                    return Ok(json!({
                        "status": cmeta.status,
                        "headers": cmeta.headers,
                        "data": data,
                        "final_url": redact_sensitive_url_params(&cmeta.final_url),
                        "from_cache": true,
                        "cache_age_secs": age_secs,
                        "cache_max_age_secs": max_age,
                        "cache_stale": stale,
                    }));
                }
                limiter.record_audit(NetAuditEntry {
                    timestamp: chrono::Utc::now().to_rfc3339(),
                    module_id,
                    profile_id,
                    method: http_method_str,
                    host: initial_req_host.clone(),
                    status: None,
                    from_cache: false,
                    cache_age_secs: None,
                    cache_max_age_secs: None,
                    cache_stale: None,
                    bytes: 0,
                    error_code: Some(e.code.to_string()),
                    redirect_count: hop as u8,
                    final_host: (current_host != initial_req_host).then(|| current_host.clone()),
                    injected_auth_header: injected_auth_hdr.clone(),
                    sanitized_headers: sanitized_header_names.clone(),
                });
                return Err(e);
            }
            Err(e) => {
                limiter.record_audit(NetAuditEntry {
                    timestamp: chrono::Utc::now().to_rfc3339(),
                    module_id,
                    profile_id,
                    method: http_method_str,
                    host: initial_req_host.clone(),
                    status: None,
                    from_cache: false,
                    cache_age_secs: None,
                    cache_max_age_secs: None,
                    cache_stale: None,
                    bytes: 0,
                    error_code: Some(e.code.to_string()),
                    redirect_count: hop as u8,
                    final_host: (current_host != initial_req_host).then(|| current_host.clone()),
                    injected_auth_header: injected_auth_hdr.clone(),
                    sanitized_headers: sanitized_header_names.clone(),
                });
                return Err(e);
            }
        };

        // QoL #78: Automatic single retry with 350 ms backoff for idempotent GET on transient errors
        let mut attempt = 0u8;
        let max_attempts = if cur_method == Method::GET { 2 } else { 1 };
        let resp = loop {
            attempt += 1;
            let mut req = client
                .request(cur_method.clone(), current_url.clone())
                .headers(req_headers.clone());
            if let Some(ref b) = cur_body {
                req = req.body(b.clone());
            }
            let send_res = tokio::select! {
                _ = cancel.cancelled() => return Err(HostError::cancelled()),
                r = req.send() => r,
            };
            match send_res {
                Ok(r) => {
                    if attempt < max_attempts && matches!(r.status().as_u16(), 502..=504) {
                        tokio::time::sleep(Duration::from_millis(350)).await;
                        continue;
                    }
                    break r;
                }
                Err(e) => {
                    if attempt < max_attempts && (e.is_connect() || e.is_timeout()) {
                        tokio::time::sleep(Duration::from_millis(350)).await;
                        continue;
                    }
                    let mapped = map_reqwest_error(&e);
                    if mapped.code == E_OFFLINE && p.retryable {
                        limiter.enqueue_offline_retry(OfflineQueueEntry {
                            id: format!(
                                "oq_{}",
                                chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
                            ),
                            timestamp: chrono::Utc::now().to_rfc3339(),
                            module_id: module_id.clone(),
                            profile_id: profile_id.clone(),
                            method: http_method_str.clone(),
                            host: initial_req_host.clone(),
                            url: redact_sensitive_url_params(current_url.as_str()),
                            tag: p.retry_tag.clone(),
                        });
                    }
                    if mapped.code == E_OFFLINE && p.cache_mode == "prefer_cache_offline" {
                        if let Some((cmeta, cbody)) = cached {
                            let data = parse_response_body(&p.response_type, &cbody)?;
                            let age_secs = compute_cache_age_secs(&cmeta.stored_at);
                            let max_age = parse_cache_max_age_secs(&cmeta.headers);
                            let stale = age_secs.is_some_and(|a| a > max_age);
                            limiter.record_audit(NetAuditEntry {
                                timestamp: chrono::Utc::now().to_rfc3339(),
                                module_id,
                                profile_id,
                                method: http_method_str,
                                host: initial_req_host.clone(),
                                status: Some(cmeta.status),
                                from_cache: true,
                                cache_age_secs: age_secs,
                                cache_max_age_secs: Some(max_age),
                                cache_stale: Some(stale),
                                bytes: cbody.len(),
                                error_code: None,
                                redirect_count: hop as u8,
                                final_host: (current_host != initial_req_host)
                                    .then(|| current_host.clone()),
                                injected_auth_header: injected_auth_hdr.clone(),
                                sanitized_headers: sanitized_header_names.clone(),
                            });
                            return Ok(json!({
                                "status": cmeta.status,
                                "headers": cmeta.headers,
                                "data": data,
                                "final_url": redact_sensitive_url_params(&cmeta.final_url),
                                "from_cache": true,
                                "cache_age_secs": age_secs,
                                "cache_max_age_secs": max_age,
                                "cache_stale": stale,
                            }));
                        }
                    }
                    limiter.record_audit(NetAuditEntry {
                        timestamp: chrono::Utc::now().to_rfc3339(),
                        module_id,
                        profile_id,
                        method: http_method_str,
                        host: initial_req_host.clone(),
                        status: None,
                        from_cache: false,
                        cache_age_secs: None,
                        cache_max_age_secs: None,
                        cache_stale: None,
                        bytes: 0,
                        error_code: Some(mapped.code.to_string()),
                        redirect_count: hop as u8,
                        final_host: (current_host != initial_req_host)
                            .then(|| current_host.clone()),
                        injected_auth_header: injected_auth_hdr.clone(),
                        sanitized_headers: sanitized_header_names.clone(),
                    });
                    return Err(mapped);
                }
            }
        };

        let status = resp.status();
        if status == reqwest::StatusCode::NOT_MODIFIED {
            if let Some((cmeta, cbody)) = cached {
                let data = parse_response_body(&p.response_type, &cbody)?;
                let age_secs = compute_cache_age_secs(&cmeta.stored_at);
                let max_age = parse_cache_max_age_secs(&cmeta.headers);
                let stale = age_secs.is_some_and(|a| a > max_age);
                limiter.record_audit(NetAuditEntry {
                    timestamp: chrono::Utc::now().to_rfc3339(),
                    module_id,
                    profile_id,
                    method: http_method_str,
                    host: initial_req_host.clone(),
                    status: Some(cmeta.status),
                    from_cache: true,
                    cache_age_secs: age_secs,
                    cache_max_age_secs: Some(max_age),
                    cache_stale: Some(stale),
                    bytes: cbody.len(),
                    error_code: None,
                    redirect_count: hop as u8,
                    final_host: (current_host != initial_req_host).then(|| current_host.clone()),
                    injected_auth_header: injected_auth_hdr.clone(),
                    sanitized_headers: sanitized_header_names.clone(),
                });
                return Ok(json!({
                    "status": cmeta.status,
                    "headers": cmeta.headers,
                    "data": data,
                    "final_url": redact_sensitive_url_params(&cmeta.final_url),
                    "from_cache": true,
                    "cache_age_secs": age_secs,
                    "cache_max_age_secs": max_age,
                    "cache_stale": stale,
                }));
            }
        }

        if status.is_redirection() {
            if hop >= MAX_REDIRECTS {
                return Err(HostError::new(
                    E_REDIRECT_BLOCKED,
                    "Se superó el máximo de 5 redirecciones HTTPS.",
                    false,
                ));
            }
            let loc = resp
                .headers()
                .get(LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| {
                    HostError::new(
                        E_REDIRECT_BLOCKED,
                        "Redirección sin cabecera Location.",
                        false,
                    )
                })?;
            let next_url = current_url.join(loc).map_err(|_| {
                HostError::new(E_REDIRECT_BLOCKED, "URL de redirección inválida.", false)
            })?;
            let next_host_hint = next_url
                .host_str()
                .map(|h| h.to_ascii_lowercase())
                .unwrap_or_default();
            let redir_session_ok = limiter.is_session_host_approved(&module_id, &next_host_hint);
            let (validated_url, next_host, next_is_local) =
                validate_target_url(next_url.as_str(), &scope, true, redir_session_ok)?;
            let next_origin = (
                validated_url.scheme().to_string(),
                next_host.clone(),
                validated_url.port_or_known_default().unwrap_or(443),
            );
            if next_origin != origin {
                strip_cross_origin_headers(&mut req_headers, &injected_auth_headers);
                origin = next_origin;
            }
            if matches!(status.as_u16(), 301..=303)
                && cur_method != Method::GET
                && cur_method != Method::HEAD
            {
                cur_method = Method::GET;
                cur_body = None;
            }
            current_url = validated_url;
            current_host = next_host;
            current_is_local = next_is_local;
            continue;
        }

        let mut resp_headers = BTreeMap::new();
        for (k, v) in resp.headers() {
            if let Ok(s) = v.to_str() {
                resp_headers.insert(k.as_str().to_string(), s.to_string());
            }
        }
        let etag = resp
            .headers()
            .get(ETAG)
            .and_then(|v| v.to_str().ok())
            .map(String::from);
        let last_modified = resp
            .headers()
            .get(LAST_MODIFIED)
            .and_then(|v| v.to_str().ok())
            .map(String::from);

        let mut buf = Vec::new();
        let mut stream = resp.bytes_stream();
        while let Some(chunk_res) = tokio::select! {
            _ = cancel.cancelled() => return Err(HostError::cancelled()),
            c = stream.next() => c,
        } {
            let chunk =
                chunk_res.map_err(|_| HostError::backend("Error al leer respuesta HTTPS."))?;
            if buf.len() + chunk.len() > MAX_RESPONSE_BYTES {
                return Err(HostError::quota_exceeded(
                    "La respuesta HTTPS superó el límite de 2 MB.",
                ));
            }
            buf.extend_from_slice(&chunk);
        }

        if use_cache && status.is_success() {
            let cmeta = CachedMeta {
                status: status.as_u16(),
                headers: resp_headers.clone(),
                final_url: current_url.to_string(),
                etag,
                last_modified,
                stored_at: chrono::Utc::now().to_rfc3339(),
            };
            let _ = write_net_cache(&cache_dir, &cache_key, &cmeta, &buf);
        }

        let data = parse_response_body(&p.response_type, &buf)?;
        limiter.record_audit(NetAuditEntry {
            timestamp: chrono::Utc::now().to_rfc3339(),
            module_id,
            profile_id,
            method: http_method_str,
            host: initial_req_host.clone(),
            status: Some(status.as_u16()),
            from_cache: false,
            cache_age_secs: None,
            cache_max_age_secs: Some(parse_cache_max_age_secs(&resp_headers)),
            cache_stale: Some(false),
            bytes: buf.len(),
            error_code: None,
            redirect_count: hop as u8,
            final_host: (current_host != initial_req_host).then(|| current_host.clone()),
            injected_auth_header: injected_auth_hdr.clone(),
            sanitized_headers: sanitized_header_names.clone(),
        });

        return Ok(json!({
            "status": status.as_u16(),
            "headers": resp_headers,
            "data": data,
            "final_url": redact_sensitive_url_params(current_url.as_str()),
            "from_cache": false,
        }));
    }

    Err(HostError::new(
        E_REDIRECT_BLOCKED,
        "Se superó el máximo de 5 redirecciones HTTPS.",
        false,
    ))
}

#[allow(clippy::too_many_arguments)]
async fn handle_download_and_save(
    paths: AppPaths,
    module_id: String,
    profile_id: String,
    scope: NetScope,
    offline_mode: bool,
    limiter: Arc<NetLimiter>,
    dialogs: Arc<dyn DialogProvider>,
    ui_sink: Arc<dyn UiEventSink>,
    params: Value,
    cancel: CancellationToken,
) -> HostResult<Value> {
    if offline_mode {
        return Err(HostError::new(
            E_OFFLINE,
            "No se pueden descargar archivos mientras el modo sin conexión está activado.",
            true,
        ));
    }
    let p: DownloadAndSaveParams = serde_json::from_value(params).map_err(|_| {
        HostError::invalid_params("Parámetros inválidos para net.download_and_save.")
    })?;
    if !scope.allowed_methods.iter().any(|m| m == "GET") {
        return Err(HostError::permission_denied(
            "download_and_save requiere permiso GET en [permissions.net].allowed_methods.",
        ));
    }

    let timeout_ms = p
        .timeout_ms
        .unwrap_or(DEFAULT_TIMEOUT_MS * 2)
        .clamp(1000, MAX_TIMEOUT_MS);
    let dl_host_hint = Url::parse(&p.url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .unwrap_or_default();
    let dl_session_ok = limiter.is_session_host_approved(&module_id, &dl_host_hint);
    let (mut current_url, mut current_host, mut current_is_local) =
        validate_target_url(&p.url, &scope, false, dl_session_ok)?;
    limiter.check_rate_limit(&module_id, &profile_id, &current_host)?;

    let mut req_headers = HeaderMap::new();
    for (k, v) in &p.headers {
        let lower = k.to_ascii_lowercase();
        if FORBIDDEN_REQUEST_HEADERS.contains(&lower.as_str()) {
            return Err(HostError::permission_denied(format!(
                "Cabecera HTTP prohibida: '{k}'."
            )));
        }
        let name = HeaderName::from_bytes(lower.as_bytes())
            .map_err(|_| HostError::invalid_params("Nombre de cabecera inválido."))?;
        let val = HeaderValue::from_str(v)
            .map_err(|_| HostError::invalid_params("Valor de cabecera inválido."))?;
        req_headers.insert(name, val);
    }
    req_headers.insert(
        USER_AGENT,
        HeaderValue::from_str(&format!("paltaforma/{HOST_VERSION} ({module_id})"))
            .expect("valid ua"),
    );
    let injected_auth = inject_auth_profile(
        &module_id,
        &profile_id,
        &scope,
        p.auth_profile.as_deref(),
        &current_host,
        &mut req_headers,
    )?;

    let clean_name = sanitize_suggested_name(&p.suggested_name, "descarga.bin");
    let dest_opt = tokio::task::spawn_blocking({
        let dialogs = dialogs.clone();
        let name = clean_name.clone();
        move || dialogs.pick_save(Some("Guardar archivo descargado"), &name, &[])
    })
    .await
    .map_err(|_| HostError::backend("Error en diálogo de guardado."))??;
    let Some(dest_path) = dest_opt else {
        return Ok(json!({ "saved": false, "cancelled": true }));
    };

    let _global_permit = limiter
        .global
        .0
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| HostError::backend("Semáforo de red cerrado."))?;
    let _mod_permit = limiter
        .module_sem(&module_id)
        .acquire_owned()
        .await
        .map_err(|_| HostError::backend("Semáforo de módulo cerrado."))?;

    let proxied = has_env_proxy();
    let initial_dl_host = current_host.clone();
    let mut origin = (
        current_url.scheme().to_string(),
        current_host.clone(),
        current_url.port_or_known_default().unwrap_or(443),
    );

    for hop in 0..=MAX_REDIRECTS {
        let cur_port = current_url.port_or_known_default().unwrap_or(443);
        let client = build_pinned_client(
            &current_host,
            cur_port,
            current_is_local,
            scope.allow_local_http,
            timeout_ms,
            proxied,
        )
        .await?;
        let resp = tokio::select! {
            _ = cancel.cancelled() => return Err(HostError::cancelled()),
            r = client.get(current_url.clone()).headers(req_headers.clone()).send() => r.map_err(|e| {
                if e.is_timeout() {
                    HostError::timeout("La descarga HTTPS excedió el tiempo límite.")
                } else {
                    HostError::new(E_OFFLINE, "No se pudo completar la descarga HTTPS.", true)
                }
            })?,
        };
        let status = resp.status();
        if status.is_redirection() {
            if hop >= MAX_REDIRECTS {
                return Err(HostError::new(
                    E_REDIRECT_BLOCKED,
                    "Se superó el máximo de 5 redirecciones HTTPS.",
                    false,
                ));
            }
            let loc = resp
                .headers()
                .get(LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| {
                    HostError::new(E_REDIRECT_BLOCKED, "Redirección sin Location.", false)
                })?;
            let next_url = current_url
                .join(loc)
                .map_err(|_| HostError::new(E_REDIRECT_BLOCKED, "URL inválida.", false))?;
            let redir_host_hint = next_url
                .host_str()
                .map(|h| h.to_ascii_lowercase())
                .unwrap_or_default();
            let redir_session_ok = limiter.is_session_host_approved(&module_id, &redir_host_hint);
            let (validated, next_host, next_is_local) =
                validate_target_url(next_url.as_str(), &scope, true, redir_session_ok)?;
            let next_origin = (
                validated.scheme().to_string(),
                next_host.clone(),
                validated.port_or_known_default().unwrap_or(443),
            );
            if next_origin != origin {
                strip_cross_origin_headers(&mut req_headers, &injected_auth);
                origin = next_origin;
            }
            current_url = validated;
            current_host = next_host;
            current_is_local = next_is_local;
            continue;
        }
        if !status.is_success() {
            return Err(HostError::backend(format!(
                "La descarga falló con HTTP {}.",
                status.as_u16()
            )));
        }

        let staging_dir = paths.temp_files_dir();
        let _ = fs::create_dir_all(&staging_dir);
        let tmp_path = staging_dir.join(format!(
            "dl_{}.part",
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let mut tmp_file = File::create(&tmp_path)
            .map_err(|_| HostError::backend("No se pudo crear archivo temporal de descarga."))?;

        let expected_len = resp.content_length();
        let mut total_bytes: u64 = 0;
        let mut last_emitted_kb: u64 = 0;
        let mut stream = resp.bytes_stream();
        while let Some(chunk_res) = tokio::select! {
            _ = cancel.cancelled() => {
                let _ = fs::remove_file(&tmp_path);
                return Err(HostError::cancelled());
            }
            c = stream.next() => c,
        } {
            let chunk = chunk_res.map_err(|_| {
                let _ = fs::remove_file(&tmp_path);
                HostError::backend("Error al descargar flujo HTTPS.")
            })?;
            total_bytes += chunk.len() as u64;
            if total_bytes > MAX_DOWNLOAD_BYTES {
                let _ = fs::remove_file(&tmp_path);
                return Err(HostError::quota_exceeded(
                    "La descarga superó el límite máximo de 50 MB.",
                ));
            }
            tmp_file.write_all(&chunk).map_err(|_| {
                let _ = fs::remove_file(&tmp_path);
                HostError::backend("Error al escribir descarga en disco.")
            })?;
            // QoL #64: Emit streaming progress updates
            let kb = total_bytes / 1024;
            if kb >= last_emitted_kb + 64 {
                last_emitted_kb = kb;
                let frac = expected_len
                    .filter(|&l| l > 0)
                    .map(|l| (total_bytes as f64 / l as f64).min(0.99))
                    .unwrap_or(0.5);
                ui_sink.emit_progress(
                    &module_id,
                    frac,
                    &format!("Descargando ({:.1} KB)…", total_bytes as f64 / 1024.0),
                );
            }
        }
        let _ = tmp_file.sync_all();
        drop(tmp_file);

        // Move staging file to destination (EXDEV safe)
        crate::plugins::files::move_staging_to_dest(&tmp_path, &dest_path)?;
        ui_sink.emit_progress(&module_id, 1.0, "Descarga completada");
        ui_sink.emit_file_exported(&module_id, "Descarga guardada", &dest_path);

        limiter.record_audit(NetAuditEntry {
            timestamp: chrono::Utc::now().to_rfc3339(),
            module_id,
            profile_id,
            method: "GET".into(),
            host: initial_dl_host.clone(),
            status: Some(status.as_u16()),
            from_cache: false,
            cache_age_secs: None,
            cache_max_age_secs: None,
            cache_stale: None,
            bytes: total_bytes as usize,
            error_code: None,
            redirect_count: hop as u8,
            final_host: (current_host != initial_dl_host).then(|| current_host.clone()),
            injected_auth_header: injected_auth.first().cloned(),
            sanitized_headers: req_headers.keys().map(|k| k.as_str().to_string()).collect(),
        });

        return Ok(json!({
            "saved": true,
            "cancelled": false,
            "size_bytes": total_bytes,
            "final_url": current_url.as_str(),
        }));
    }

    Err(HostError::new(
        E_REDIRECT_BLOCKED,
        "Se superó el máximo de 5 redirecciones HTTPS.",
        false,
    ))
}

/// Fase 6 #290: Probes DNS resolution + TCP connect latency against a concrete host/port.
pub async fn probe_host_connectivity(
    raw_host: &str,
    port: u16,
    allow_local: bool,
) -> HostConnectivityProbe {
    let host = raw_host
        .trim()
        .trim_start_matches("*.")
        .to_ascii_lowercase();
    let p = if port == 0 { 443 } else { port };
    if host.is_empty() || host.contains('/') || host.contains(' ') {
        return HostConnectivityProbe {
            host,
            port: p,
            reachable: false,
            dns_ms: 0,
            connect_ms: 0,
            resolved_ips: vec![],
            message: "Nombre de host inválido.".to_string(),
        };
    }

    let dns_start = Instant::now();
    let target_addr = format!("{host}:{p}");
    let lookup_res =
        tokio::time::timeout(Duration::from_secs(4), tokio::net::lookup_host(target_addr)).await;
    let dns_ms = dns_start.elapsed().as_millis() as u64;

    let addrs: Vec<SocketAddr> = match lookup_res {
        Ok(Ok(iter)) => iter.collect(),
        Ok(Err(e)) => {
            return HostConnectivityProbe {
                host,
                port: p,
                reachable: false,
                dns_ms,
                connect_ms: 0,
                resolved_ips: vec![],
                message: format!("Error de resolución DNS: {e}"),
            };
        }
        Err(_) => {
            return HostConnectivityProbe {
                host,
                port: p,
                reachable: false,
                dns_ms,
                connect_ms: 0,
                resolved_ips: vec![],
                message: "Tiempo agotado resolviendo DNS.".to_string(),
            };
        }
    };

    if addrs.is_empty() {
        return HostConnectivityProbe {
            host,
            port: p,
            reachable: false,
            dns_ms,
            connect_ms: 0,
            resolved_ips: vec![],
            message: "DNS no devolvió direcciones IP.".to_string(),
        };
    }

    let resolved_ips: Vec<String> = addrs.iter().map(|a| a.ip().to_string()).collect();
    if !allow_local && addrs.iter().any(|a| is_blocked_ip(a.ip())) {
        return HostConnectivityProbe {
            host,
            port: p,
            reachable: false,
            dns_ms,
            connect_ms: 0,
            resolved_ips,
            message: "El host resuelve a una IP privada/local bloqueada por seguridad.".to_string(),
        };
    }

    let conn_start = Instant::now();
    let conn_res = tokio::time::timeout(
        Duration::from_secs(4),
        tokio::net::TcpStream::connect(addrs[0]),
    )
    .await;
    let connect_ms = conn_start.elapsed().as_millis() as u64;

    match conn_res {
        Ok(Ok(_)) => HostConnectivityProbe {
            host,
            port: p,
            reachable: true,
            dns_ms,
            connect_ms,
            resolved_ips,
            message: format!("Conexión exitosa en {connect_ms} ms (DNS {dns_ms} ms)."),
        },
        Ok(Err(e)) => HostConnectivityProbe {
            host,
            port: p,
            reachable: false,
            dns_ms,
            connect_ms,
            resolved_ips,
            message: format!("No se pudo abrir conexión TCP:{p} ({e})."),
        },
        Err(_) => HostConnectivityProbe {
            host,
            port: p,
            reachable: false,
            dns_ms,
            connect_ms,
            resolved_ips,
            message: format!("Tiempo agotado conectando a TCP:{p} (posible firewall)."),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn blocks_all_rfc6890_ipv4_and_ipv6_ranges() {
        for s in [
            "0.0.0.0",
            "0.1.2.3",
            "10.0.0.1",
            "100.64.0.1",
            "127.0.0.1",
            "169.254.169.254",
            "172.16.0.1",
            "192.0.0.1",
            "192.168.1.1",
            "198.18.0.1",
            "224.0.0.1",
            "240.0.0.1",
            "::",
            "::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.5",
            "64:ff9b::1",
            "64:ff9b:1::1",
            "100::1",
            "2001::1",
            "2001:db8::1",
            "2002:7f00:1::1",
            "fc00::1",
            "fd12::1",
            "fe80::1",
            "ff02::1",
        ] {
            let ip: IpAddr = s.parse().unwrap();
            assert!(is_blocked_ip(ip), "Expected {s} to be blocked");
        }

        for public in [
            "1.1.1.1",
            "8.8.8.8",
            "93.184.216.34",
            "2606:4700:4700::1111",
        ] {
            let ip: IpAddr = public.parse().unwrap();
            assert!(
                !is_blocked_ip(ip),
                "Expected public IP {public} to be allowed"
            );
        }
    }

    #[test]
    fn strips_standard_and_custom_auth_headers_on_cross_origin_redirect() {
        let mut headers = HeaderMap::new();
        headers.insert("authorization", HeaderValue::from_static("Bearer secret"));
        headers.insert("proxy-authorization", HeaderValue::from_static("Basic abc"));
        headers.insert("cookie", HeaderValue::from_static("sid=123"));
        headers.insert("x-api-key", HeaderValue::from_static("top-secret-key"));
        headers.insert("accept", HeaderValue::from_static("application/json"));

        strip_cross_origin_headers(&mut headers, &["x-api-key".to_string()]);
        assert!(!headers.contains_key("authorization"));
        assert!(!headers.contains_key("proxy-authorization"));
        assert!(!headers.contains_key("cookie"));
        assert!(!headers.contains_key("x-api-key"));
        assert!(headers.contains_key("accept"));
    }

    #[test]
    fn validates_single_label_wildcards_and_user_urls() {
        assert!(host_matches_pattern("api.ejemplo.org", "*.ejemplo.org"));
        assert!(!host_matches_pattern("ejemplo.org", "*.ejemplo.org"));
        assert!(!host_matches_pattern("a.b.ejemplo.org", "*.ejemplo.org"));

        let scope = NetScope {
            allowed_hosts: vec!["*.dolarapi.com".into()],
            allowed_methods: vec!["GET".into()],
            allow_user_urls: true,
            allow_cache: true,
            auth_profiles: BTreeMap::new(),
            approved_user_hosts: vec!["api.miempresa.ar".into()],
            allowed_local_hosts: vec!["localhost:8080".into(), "192.168.1.50".into()],
            allow_local_http: true,
        };
        assert!(validate_target_url("https://api.dolarapi.com/v1", &scope, false, false).is_ok());
        assert!(
            validate_target_url("https://api.miempresa.ar/datos", &scope, false, false).is_ok()
        );
        // Fase 2 #87: Session-only approved host succeeds without touching approved_user_hosts
        assert!(validate_target_url("https://temporal.sitio.ar/x", &scope, false, true).is_ok());
        // Phase 3 allowed_local_hosts works for declared LAN/localhost while ALWAYS blocking 169.254.169.254
        let (_, _, is_local) =
            validate_target_url("http://localhost:8080/health", &scope, false, false).unwrap();
        assert!(is_local);
        let (_, _, is_lan) =
            validate_target_url("http://192.168.1.50/status", &scope, false, false).unwrap();
        assert!(is_lan);
        assert_eq!(
            validate_target_url(
                "http://169.254.169.254/latest/meta-data/",
                &scope,
                false,
                false
            )
            .unwrap_err()
            .code,
            E_SSRF_BLOCKED
        );
        // Unapproved user host returns requires_prompt = true
        let err =
            validate_target_url("https://nuevo.sitio.ar/x", &scope, false, false).unwrap_err();
        assert_eq!(err.code, E_HOST_NOT_ALLOWED);
        assert_eq!(err.details.unwrap()["requires_prompt"], true);
    }

    #[test]
    fn enforces_token_bucket_rate_limit_and_net_cache_roundtrip() {
        let limiter = NetLimiter::new();
        for _ in 0..10 {
            assert!(limiter
                .check_rate_limit("org.a", "default", "api.ejemplo.org")
                .is_ok());
        }
        // 11th immediate call exceeds burst 10 and reports retry_after_secs (#75)
        let rl_err = limiter
            .check_rate_limit("org.a", "default", "api.ejemplo.org")
            .unwrap_err();
        assert_eq!(rl_err.code, crate::error::E_QUOTA_EXCEEDED);
        assert!(
            rl_err.details.unwrap()["retry_after_secs"]
                .as_u64()
                .unwrap()
                >= 1
        );
        // Different profile has independent bucket
        assert!(limiter
            .check_rate_limit("org.a", "trabajo", "api.ejemplo.org")
            .is_ok());

        let dir = tempdir().unwrap();
        let key = cache_key_hex("https://api.ejemplo.org/v1", "json");
        let meta = CachedMeta {
            status: 200,
            headers: BTreeMap::new(),
            final_url: "https://api.ejemplo.org/v1".into(),
            etag: Some("\"abc\"".into()),
            last_modified: None,
            stored_at: "2026-12-23T00:00:00Z".into(),
        };
        write_net_cache(dir.path(), &key, &meta, br#"{"ok":true}"#).unwrap();
        let (loaded_meta, loaded_body) = read_net_cache(dir.path(), &key).unwrap();
        assert_eq!(loaded_meta.etag.as_deref(), Some("\"abc\""));
        assert_eq!(loaded_body, br#"{"ok":true}"#);
    }

    #[test]
    fn fase4_redacts_sensitive_url_params_and_parses_cache_max_age() {
        // #188: Sensitive query parameters are masked before returning or logging
        let raw = "https://api.ejemplo.org/v1/datos?page=2&api_key=SECRETO123&token=xyz&q=hola";
        let safe = redact_sensitive_url_params(raw);
        assert!(!safe.contains("SECRETO123"));
        assert!(!safe.contains("xyz"));
        assert!(safe.contains("page=2"));
        assert!(safe.contains("q=hola"));

        // #186: Cache-Control max-age parser
        let mut h = BTreeMap::new();
        h.insert(
            "cache-control".into(),
            "public, max-age=600, must-revalidate".into(),
        );
        assert_eq!(parse_cache_max_age_secs(&h), 600);
        h.insert("cache-control".into(), "no-store".into());
        assert_eq!(parse_cache_max_age_secs(&h), 3600);

        // Fase 6 #286 & #288: Cooperative offline queue + allowed vs contacted host map
        let lim = NetLimiter::new();
        lim.enqueue_offline_retry(OfflineQueueEntry {
            id: "q1".into(),
            timestamp: "2026-12-24T00:00:00Z".into(),
            module_id: "org.a".into(),
            profile_id: "default".into(),
            method: "POST".into(),
            host: "api.ejemplo.org".into(),
            url: "https://api.ejemplo.org/sync".into(),
            tag: Some("sync-facturas".into()),
        });
        assert_eq!(lim.list_offline_queue(Some("org.a")).len(), 1);
        lim.record_audit(NetAuditEntry {
            timestamp: "2026-12-24T00:01:00Z".into(),
            module_id: "org.a".into(),
            profile_id: "default".into(),
            method: "GET".into(),
            host: "api.ejemplo.org".into(),
            status: Some(200),
            from_cache: false,
            cache_age_secs: None,
            cache_max_age_secs: None,
            cache_stale: None,
            bytes: 128,
            error_code: None,
            redirect_count: 0,
            final_host: None,
            injected_auth_header: None,
            sanitized_headers: vec![],
        });
        let scope = NetScope {
            allowed_hosts: vec!["api.ejemplo.org".into(), "unused.ejemplo.org".into()],
            allowed_local_hosts: vec![],
            allowed_methods: vec!["GET".into()],
            allow_local_http: false,
            allow_user_urls: false,
            allow_cache: false,
            approved_user_hosts: vec![],
            auth_profiles: BTreeMap::new(),
        };
        let map = lim.build_host_usage_map("org.a", Some(&scope));
        assert_eq!(map.len(), 2);
        assert!(map
            .iter()
            .any(|m| m.host == "api.ejemplo.org" && m.contacted && m.request_count == 1));
        assert!(map
            .iter()
            .any(|m| m.host == "unused.ejemplo.org" && !m.contacted));
        assert_eq!(lim.clear_offline_queue(Some("org.a")), 1);
        assert!(lim.list_offline_queue(Some("org.a")).is_empty());

        // Fase 9 #436, #437, #438: Persistent 7d audit, rate limit status & sanitized curl
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();
        lim.check_rate_limit("org.a", "default", "api.ejemplo.org")
            .unwrap();
        let rl = lim.rate_limit_statuses("org.a", "default");
        assert_eq!(rl.len(), 1);
        assert_eq!(rl[0].host, "api.ejemplo.org");
        assert!(rl[0].remaining < rl[0].limit_per_min);

        let entry = NetAuditEntry {
            timestamp: chrono::Utc::now().to_rfc3339(),
            module_id: "org.a".into(),
            profile_id: "default".into(),
            method: "GET".into(),
            host: "api.ejemplo.org".into(),
            status: Some(200),
            from_cache: false,
            cache_age_secs: None,
            cache_max_age_secs: None,
            cache_stale: None,
            bytes: 64,
            error_code: None,
            redirect_count: 0,
            final_host: None,
            injected_auth_header: None,
            sanitized_headers: vec![],
        };
        append_persistent_net_audit(&paths, &entry);
        let persisted = read_persistent_net_audit(&paths, Some("org.a"));
        assert_eq!(persisted.len(), 1);

        let curl =
            build_sanitized_curl("POST", "https://api.ejemplo.org/v1?api_key=secreto123&ok=1");
        assert!(curl.contains("-X POST"));
        assert!(!curl.contains("secreto123"));
    }
}
