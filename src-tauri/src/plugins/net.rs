use crate::config::{NetScope, HOST_VERSION};
use crate::error::{
    HostError, HostResult, E_HOST_NOT_ALLOWED, E_OFFLINE, E_REDIRECT_BLOCKED, E_SSRF_BLOCKED,
    E_UNSUPPORTED_SCHEME,
};
use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, LOCATION, USER_AGENT};
use reqwest::redirect::Policy;
use reqwest::Method;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;
use url::Url;

pub const MAX_REQUEST_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
pub const DEFAULT_TIMEOUT_MS: u64 = 15_000;
pub const MAX_TIMEOUT_MS: u64 = 60_000;
pub const MAX_REDIRECTS: usize = 5;
pub const GLOBAL_CONCURRENCY: usize = 16;
pub const PER_MODULE_CONCURRENCY: usize = 4;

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

#[derive(Default)]
pub struct NetLimiter {
    global: OnceSemaphore,
    per_module: Mutex<HashMap<String, Arc<Semaphore>>>,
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
        let mut map = self.per_module.lock().unwrap();
        map.entry(module_id.to_string())
            .or_insert_with(|| Arc::new(Semaphore::new(PER_MODULE_CONCURRENCY)))
            .clone()
    }
}

/// Checks whether an IPv4 address belongs to any RFC 6890 non-global / reserved range (SPEC.md §6.1).
pub fn is_blocked_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    // 0.0.0.0/8 (this network / routes to localhost on Linux)
    if o[0] == 0 {
        return true;
    }
    // 10.0.0.0/8
    if o[0] == 10 {
        return true;
    }
    // 100.64.0.0/10 (CGNAT)
    if o[0] == 100 && (o[1] & 0b1100_0000) == 64 {
        return true;
    }
    // 127.0.0.0/8 (loopback)
    if o[0] == 127 {
        return true;
    }
    // 169.254.0.0/16 (link-local + cloud metadata)
    if o[0] == 169 && o[1] == 254 {
        return true;
    }
    // 172.16.0.0/12
    if o[0] == 172 && (o[1] & 0b1111_0000) == 16 {
        return true;
    }
    // 192.0.0.0/24 (IETF protocol assignments)
    if o[0] == 192 && o[1] == 0 && o[2] == 0 {
        return true;
    }
    // 192.168.0.0/16
    if o[0] == 192 && o[1] == 168 {
        return true;
    }
    // 198.18.0.0/15 (benchmarking)
    if o[0] == 198 && (o[1] == 18 || o[1] == 19) {
        return true;
    }
    // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved + broadcast)
    if o[0] >= 224 {
        return true;
    }
    false
}

/// Checks whether an IPv6 address belongs to any RFC 6890 non-global / tunnel range (SPEC.md §6.1).
pub fn is_blocked_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_blocked_ipv4(v4);
    }
    let s = ip.segments();
    // ::/128 (unspecified) and ::1/128 (loopback) and ::/96 (deprecated IPv4-compatible)
    if s[0] == 0 && s[1] == 0 && s[2] == 0 && s[3] == 0 && s[4] == 0 && s[5] == 0 {
        return true;
    }
    // 64:ff9b::/96 (NAT64 well-known) and 64:ff9b:1::/48 (RFC 8215 local NAT64)
    if s[0] == 0x0064
        && s[1] == 0xff9b
        && ((s[2] == 0 && s[3] == 0 && s[4] == 0 && s[5] == 0) || s[2] == 1)
    {
        return true;
    }
    // 100::/64 (discard-only)
    if s[0] == 0x0100 && s[1] == 0 && s[2] == 0 && s[3] == 0 {
        return true;
    }
    // 2001::/32 (Teredo) and 2001:db8::/32 (documentation)
    if s[0] == 0x2001 && (s[1] == 0 || s[1] == 0x0db8) {
        return true;
    }
    // 2002::/16 (6to4)
    if s[0] == 0x2002 {
        return true;
    }
    // fc00::/7 (unique local)
    if (s[0] & 0xfe00) == 0xfc00 {
        return true;
    }
    // fe80::/10 (link-local)
    if (s[0] & 0xffc0) == 0xfe80 {
        return true;
    }
    // ff00::/8 (multicast)
    if (s[0] & 0xff00) == 0xff00 {
        return true;
    }
    false
}

pub fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4),
        IpAddr::V6(v6) => is_blocked_ipv6(v6),
    }
}

fn has_env_proxy() -> bool {
    ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
        .iter()
        .any(|k| std::env::var(k).ok().is_some_and(|v| !v.trim().is_empty()))
}

fn validate_target_url(
    raw: &str,
    scope: &NetScope,
    is_redirect: bool,
) -> HostResult<(Url, String)> {
    let url = Url::parse(raw).map_err(|_| HostError::invalid_params("URL inválida."))?;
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
            "Fase 1 solo permite el puerto HTTPS estándar (443).",
        ));
    }
    let host = url
        .host_str()
        .ok_or_else(|| HostError::invalid_params("URL sin nombre de host."))?
        .to_ascii_lowercase();

    if host.parse::<IpAddr>().is_ok() {
        return Err(HostError::new(
            E_HOST_NOT_ALLOWED,
            "No se permiten direcciones IP literales.",
            false,
        ));
    }

    if !scope.allowed_hosts.iter().any(|h| h == &host) {
        return Err(if is_redirect {
            HostError::new(
                E_REDIRECT_BLOCKED,
                format!("Redirección bloqueada hacia host no autorizado: '{host}'."),
                false,
            )
        } else {
            HostError::new(
                E_HOST_NOT_ALLOWED,
                format!("El host '{host}' no está en [permissions.net].allowed_hosts."),
                false,
            )
        });
    }

    Ok((url, host))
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
}

fn default_response_type() -> String {
    "json".to_string()
}

pub fn strip_cross_origin_headers(headers: &mut HeaderMap) {
    for name in SENSITIVE_CROSS_ORIGIN_HEADERS {
        headers.remove(*name);
    }
}

pub async fn dispatch(
    module_id: String,
    scope: Option<NetScope>,
    limiter: Arc<NetLimiter>,
    method: &str,
    params: Value,
    cancel: CancellationToken,
) -> HostResult<Value> {
    let scope = scope.ok_or_else(|| {
        HostError::permission_denied("El módulo no tiene permisos de red [permissions.net].")
    })?;

    if method != "request" {
        return Err(HostError::not_found(format!(
            "Método desconocido en native.net: '{method}'."
        )));
    }

    let p: NetRequestParams = serde_json::from_value(params)
        .map_err(|_| HostError::invalid_params("Parámetros inválidos para net.request."))?;

    let http_method_str = p.method.to_ascii_uppercase();
    if !scope.allowed_methods.contains(&http_method_str) {
        return Err(HostError::permission_denied(format!(
            "El método HTTP '{http_method_str}' no está autorizado en [permissions.net].allowed_methods."
        )));
    }
    let req_method = Method::from_bytes(http_method_str.as_bytes())
        .map_err(|_| HostError::invalid_params("Método HTTP inválido."))?;

    if !matches!(p.response_type.as_str(), "json" | "text") {
        return Err(HostError::invalid_params(
            "Fase 1 solo admite response_type 'json' o 'text'.",
        ));
    }

    let timeout_ms = p
        .timeout_ms
        .unwrap_or(DEFAULT_TIMEOUT_MS)
        .clamp(500, MAX_TIMEOUT_MS);

    let (mut current_url, mut current_host) = validate_target_url(&p.url, &scope, false)?;
    if !p.query.is_empty() {
        let mut pairs = current_url.query_pairs_mut();
        for (k, v) in &p.query {
            pairs.append_pair(k, v);
        }
    }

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

    // Concurrency limits: global (16) and per-module (4)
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

    // Explicit redirect loop with Policy::none() (SPEC.md §6.1)
    for hop in 0..=MAX_REDIRECTS {
        if cancel.is_cancelled() {
            return Err(HostError::cancelled());
        }

        let mut builder = reqwest::Client::builder()
            .min_tls_version(reqwest::tls::Version::TLS_1_2)
            .https_only(true)
            .redirect(Policy::none())
            .timeout(Duration::from_millis(timeout_ms));

        if !proxied {
            // Direct path: resolve DNS, verify ALL returned IPs, pin first valid IP (anti-SSRF + DNS pinning)
            let addrs: Vec<SocketAddr> = tokio::net::lookup_host((current_host.as_str(), 443))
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
                if is_blocked_ip(addr.ip()) {
                    return Err(HostError::new(
                        E_SSRF_BLOCKED,
                        "Conexión bloqueada: el host resolvió a una dirección IP privada o reservada.",
                        false,
                    ));
                }
            }
            let pinned = addrs[0];
            builder = builder.no_proxy().resolve(&current_host, pinned);
        }

        let client = builder
            .build()
            .map_err(|_| HostError::backend("No se pudo inicializar el cliente HTTPS."))?;

        let mut req = client
            .request(cur_method.clone(), current_url.clone())
            .headers(req_headers.clone());
        if let Some(ref b) = cur_body {
            req = req.body(b.clone());
        }

        let resp = tokio::select! {
            _ = cancel.cancelled() => return Err(HostError::cancelled()),
            r = req.send() => r.map_err(|e| {
                if e.is_timeout() {
                    HostError::timeout("La petición HTTPS excedió el tiempo límite.")
                } else if e.is_connect() {
                    HostError::new(E_OFFLINE, "No se pudo establecer la conexión HTTPS.", true)
                } else {
                    HostError::backend("Error en la conexión HTTPS/TLS.")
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
                    HostError::new(
                        E_REDIRECT_BLOCKED,
                        "Redirección sin cabecera Location.",
                        false,
                    )
                })?;
            let next_url = current_url.join(loc).map_err(|_| {
                HostError::new(E_REDIRECT_BLOCKED, "URL de redirección inválida.", false)
            })?;
            let (validated_url, next_host) = validate_target_url(next_url.as_str(), &scope, true)?;
            let next_origin = (
                validated_url.scheme().to_string(),
                next_host.clone(),
                validated_url.port_or_known_default().unwrap_or(443),
            );
            if next_origin != origin {
                strip_cross_origin_headers(&mut req_headers);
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
            continue;
        }

        // Stream response enforcing MAX_RESPONSE_BYTES
        let mut resp_headers = BTreeMap::new();
        for (k, v) in resp.headers() {
            if let Ok(s) = v.to_str() {
                resp_headers.insert(k.as_str().to_string(), s.to_string());
            }
        }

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

        let data = match p.response_type.as_str() {
            "json" => serde_json::from_slice::<Value>(&buf)
                .map_err(|_| HostError::backend("La respuesta remota no es JSON válido."))?,
            _ => Value::String(String::from_utf8_lossy(&buf).into_owned()),
        };

        return Ok(json!({
            "status": status.as_u16(),
            "headers": resp_headers,
            "data": data,
            "final_url": current_url.as_str(),
        }));
    }

    Err(HostError::new(
        E_REDIRECT_BLOCKED,
        "Se superó el máximo de 5 redirecciones HTTPS.",
        false,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn strips_sensitive_headers_on_cross_origin_redirect() {
        let mut headers = HeaderMap::new();
        headers.insert("authorization", HeaderValue::from_static("Bearer secret"));
        headers.insert("proxy-authorization", HeaderValue::from_static("Basic abc"));
        headers.insert("cookie", HeaderValue::from_static("sid=123"));
        headers.insert("accept", HeaderValue::from_static("application/json"));

        strip_cross_origin_headers(&mut headers);
        assert!(!headers.contains_key("authorization"));
        assert!(!headers.contains_key("proxy-authorization"));
        assert!(!headers.contains_key("cookie"));
        assert!(headers.contains_key("accept"));
    }

    #[test]
    fn validates_scheme_port_and_exact_allowlist() {
        let scope = NetScope {
            allowed_hosts: vec!["api.dolarapi.com".into()],
            allowed_methods: vec!["GET".into()],
        };
        assert!(
            validate_target_url("https://api.dolarapi.com/v1/dolares/oficial", &scope, false)
                .is_ok()
        );
        assert_eq!(
            validate_target_url("http://api.dolarapi.com/v1", &scope, false)
                .unwrap_err()
                .code,
            E_UNSUPPORTED_SCHEME
        );
        assert_eq!(
            validate_target_url("https://sub.api.dolarapi.com/v1", &scope, false)
                .unwrap_err()
                .code,
            E_HOST_NOT_ALLOWED
        );
        assert_eq!(
            validate_target_url("https://api.dolarapi.com:8443/v1", &scope, false)
                .unwrap_err()
                .code,
            crate::error::E_PERMISSION_DENIED
        );
    }
}
