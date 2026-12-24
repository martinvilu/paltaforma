use crate::config::{
    AuthProfileConfig, FilesScope, FoldersScope, GrantedScopes, NetScope, SidecarScope,
    SidecarTrustLevel, SqliteMode, SqliteScope, TypstScope, HOST_VERSION,
};
use crate::error::{HostError, HostResult};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::net::IpAddr;

pub const ALLOWED_PLATFORM_TEMPLATES: &[&str] = &[
    "@platform/table:1.0",
    "@platform/report:1.0",
    "@platform/receipt:1.0",
    "@platform/letter:1.0",
    "@platform/invoice:1.0",
    "@platform/labels:1.0",
];
pub const ALLOWED_HTTP_METHODS: &[&str] = &["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];
pub const ALLOWED_PAPERS: &[&str] = &[
    "a4",
    "a4-landscape",
    "us-letter",
    "us-letter-landscape",
    "legal",
    "ticket-80mm",
    "ticket-58mm",
];
pub const ALLOWED_PDF_STANDARDS: &[&str] = &["1.7", "a-2b", "ua-1"];

/// Common public suffixes prohibited as wildcard bases (e.g. `*.com`, `*.github.io`).
const BLOCKED_WILDCARD_SUFFIXES: &[&str] = &[
    "com",
    "org",
    "net",
    "io",
    "dev",
    "app",
    "gov",
    "edu",
    "ar",
    "com.ar",
    "co.uk",
    "com.br",
    "github.io",
    "vercel.app",
    "netlify.app",
    "pages.dev",
    "workers.dev",
    "herokuapp.com",
    "appspot.com",
    "cloudfront.net",
    "amazonaws.com",
    "s3.amazonaws.com",
    "azurewebsites.net",
];

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ModuleManifest {
    pub module: ModuleMeta,
    pub runtime: RuntimeSection,
    #[serde(default)]
    pub typst: Option<TypstConfigSection>,
    pub ui: UiSection,
    #[serde(default)]
    pub permissions: PermissionsSection,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ModuleMeta {
    pub id: String,
    pub name: String,
    pub summary: String,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub keywords: Vec<String>,
    pub version: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub license: Option<String>,
    pub min_host_version: String,
    pub entry: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default = "default_supports_profiles")]
    pub supports_profiles: bool,
}

fn default_supports_profiles() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct RuntimeSection {
    pub python_api: String,
    #[serde(default)]
    pub dependencies: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TypstConfigSection {
    #[serde(default = "default_paper")]
    pub default_paper: String,
}

fn default_paper() -> String {
    "a4".to_string()
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct UiSection {
    pub mode: String,
    #[serde(default)]
    pub entry: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct PermissionsSection {
    #[serde(default)]
    pub sqlite: BTreeMap<String, SqlitePermissionDecl>,
    #[serde(default)]
    pub typst: Option<TypstPermissionDecl>,
    #[serde(default)]
    pub net: Option<NetPermissionDecl>,
    #[serde(default)]
    pub files: Option<FilesPermissionDecl>,
    #[serde(default)]
    pub folders: Option<FoldersPermissionDecl>,
    #[serde(default)]
    pub sidecar: Option<SidecarPermissionDecl>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SqlitePermissionDecl {
    pub mode: SqliteMode,
    pub max_size_mb: u32,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TypstPermissionDecl {
    pub enabled: bool,
    #[serde(default)]
    pub allowed_templates: Vec<String>,
    #[serde(default)]
    pub allow_sqlite_direct: Vec<String>,
    #[serde(default = "default_pdf_standards")]
    pub allowed_standards: Vec<String>,
    #[serde(default)]
    pub allowed_packages: Vec<String>,
    #[serde(default)]
    pub allow_custom_templates: bool,
    #[serde(default)]
    pub description: Option<String>,
}

fn default_pdf_standards() -> Vec<String> {
    vec!["1.7".to_string()]
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct NetPermissionDecl {
    #[serde(default)]
    pub allowed_hosts: Vec<String>,
    #[serde(default = "default_net_methods")]
    pub allowed_methods: Vec<String>,
    #[serde(default)]
    pub allow_user_urls: bool,
    #[serde(default)]
    pub allow_cache: bool,
    #[serde(default)]
    pub auth_profiles: BTreeMap<String, AuthProfileConfig>,
    #[serde(default)]
    pub allowed_local_hosts: Vec<String>,
    #[serde(default)]
    pub allow_local_http: bool,
    #[serde(default)]
    pub description: Option<String>,
}

fn default_net_methods() -> Vec<String> {
    vec!["GET".to_string()]
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct FilesPermissionDecl {
    #[serde(default)]
    pub read_extensions: Vec<String>,
    #[serde(default)]
    pub write_extensions: Vec<String>,
    #[serde(default = "default_max_file_size_mb")]
    pub max_file_size_mb: u32,
    #[serde(default)]
    pub private_storage_mb: u32,
    #[serde(default)]
    pub description: Option<String>,
}

fn default_max_file_size_mb() -> u32 {
    25
}

fn default_max_folders() -> u32 {
    3
}

fn default_folders_ro() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct FoldersPermissionDecl {
    #[serde(default)]
    pub read_extensions: Vec<String>,
    #[serde(default)]
    pub write_extensions: Vec<String>,
    #[serde(default = "default_max_file_size_mb")]
    pub max_file_size_mb: u32,
    #[serde(default = "default_max_folders")]
    pub max_folders: u32,
    #[serde(default = "default_folders_ro")]
    pub read_only: bool,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SidecarPermissionDecl {
    #[serde(default)]
    pub allowed_sidecars: Vec<String>,
    pub trust_level: SidecarTrustLevel,
    #[serde(default)]
    pub description: Option<String>,
}

/// Validates a Phase 3 `allowed_local_hosts` entry (LAN/intranet tools).
/// ALWAYS blocks cloud metadata / link-local ranges (`169.254.0.0/16`, `fe80::/10`, `0.0.0.0/8`).
pub fn validate_local_host(host: &str) -> HostResult<()> {
    let lower = host.trim().to_ascii_lowercase();
    if lower.is_empty() || lower.len() > 253 || lower.contains('*') || lower.contains('/') {
        return Err(HostError::invalid_params(format!(
            "Host local inválido en allowed_local_hosts: '{host}'."
        )));
    }
    if lower == "metadata.google.internal" || lower == "metadata" {
        return Err(HostError::permission_denied(
            "Los endpoints de metadatos cloud están siempre prohibidos.",
        ));
    }
    // Strip optional :port for validation
    let host_only = if lower.starts_with('[') {
        lower
            .trim_start_matches('[')
            .split(']')
            .next()
            .unwrap_or("")
    } else if lower.matches(':').count() == 1 {
        lower.split(':').next().unwrap_or("")
    } else {
        lower.as_str()
    };

    if let Ok(ip) = host_only.parse::<IpAddr>() {
        match ip {
            IpAddr::V4(v4) => {
                let o = v4.octets();
                if (o[0] == 169 && o[1] == 254) || o[0] == 0 {
                    return Err(HostError::permission_denied(
                        "169.254.0.0/16 (incl. 169.254.169.254) y 0.0.0.0/8 están SIEMPRE bloqueados.",
                    ));
                }
                let is_private_or_loopback = o[0] == 127
                    || o[0] == 10
                    || (o[0] == 172 && (o[1] & 0b1111_0000) == 16)
                    || (o[0] == 192 && o[1] == 168);
                if !is_private_or_loopback {
                    return Err(HostError::invalid_params(format!(
                        "allowed_local_hosts solo admite IPs privadas/loopback LAN, no '{host}'."
                    )));
                }
                return Ok(());
            }
            IpAddr::V6(v6) => {
                if let Some(v4) = v6.to_ipv4_mapped() {
                    let o = v4.octets();
                    if (o[0] == 169 && o[1] == 254) || o[0] == 0 {
                        return Err(HostError::permission_denied(
                            "169.254.169.254 mapeado en IPv6 está SIEMPRE bloqueado.",
                        ));
                    }
                }
                let s = v6.segments();
                if (s[0] & 0xffc0) == 0xfe80 || v6.is_unspecified() {
                    return Err(HostError::permission_denied(
                        "Direcciones IPv6 link-local (fe80::/10) o :: están bloqueadas.",
                    ));
                }
                if !(v6.is_loopback() || (s[0] & 0xfe00) == 0xfc00) {
                    return Err(HostError::invalid_params(
                        "allowed_local_hosts solo admite ::1 o ULA (fc00::/7) en IPv6.",
                    ));
                }
                return Ok(());
            }
        }
    }

    if host_only == "localhost"
        || host_only.ends_with(".local")
        || host_only.ends_with(".lan")
        || host_only.ends_with(".home.arpa")
        || host_only.ends_with(".internal")
    {
        return Ok(());
    }

    Err(HostError::invalid_params(format!(
        "allowed_local_hosts solo admite localhost, *.local, *.lan, *.home.arpa o IPs privadas LAN ('{host}')."
    )))
}

pub fn validate_preview_package_spec(spec: &str) -> HostResult<(String, String)> {
    let rest = spec.strip_prefix("@preview/").ok_or_else(|| {
        HostError::invalid_params(format!(
            "Paquete Typst inválido '{spec}': debe usar formato '@preview/<nombre>:<semver>'."
        ))
    })?;
    let (name, ver) = rest.split_once(':').ok_or_else(|| {
        HostError::invalid_params(format!(
            "Paquete Typst inválido '{spec}': falta versión SemVer."
        ))
    })?;
    if name.is_empty()
        || name.len() > 64
        || !name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err(HostError::invalid_params(format!(
            "Nombre de paquete @preview inválido: '{name}'."
        )));
    }
    Version::parse(ver).map_err(|_| {
        HostError::invalid_params(format!(
            "Versión SemVer inválida en paquete @preview '{spec}'."
        ))
    })?;
    Ok((name.to_string(), ver.to_string()))
}

pub fn validate_module_id(id: &str) -> HostResult<()> {
    if id.is_empty() || id.len() > 100 {
        return Err(HostError::invalid_params(
            "module.id debe tener entre 1 y 100 caracteres.",
        ));
    }
    if id.starts_with('.') || id.ends_with('.') || id.contains("..") {
        return Err(HostError::invalid_params(
            "module.id no puede comenzar/terminar con '.' ni contener '..'.",
        ));
    }
    if !id
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'-')
    {
        return Err(HostError::invalid_params(
            "module.id solo admite caracteres ASCII [a-z0-9.-].",
        ));
    }
    if id.split('.').any(|seg| seg.is_empty() || seg == "-") {
        return Err(HostError::invalid_params(
            "module.id contiene segmentos vacíos o inválidos.",
        ));
    }
    Ok(())
}

/// Validates an exact lowercase hostname (no wildcards, ports, or IP literals).
pub fn validate_exact_host(host: &str) -> HostResult<()> {
    if host.is_empty() || host.len() > 253 {
        return Err(HostError::invalid_params(
            "Dominio inválido en allowed_hosts.",
        ));
    }
    if host != host.to_ascii_lowercase() {
        return Err(HostError::invalid_params(
            "Los dominios en allowed_hosts deben estar en minúsculas.",
        ));
    }
    if host.contains('*') || host.contains(':') || host.contains('/') || host.ends_with('.') {
        return Err(HostError::invalid_params(
            "Dominio exacto inválido: no se permiten comodines, puertos ni punto final.",
        ));
    }
    if host.parse::<IpAddr>().is_ok() {
        return Err(HostError::invalid_params(
            "No se permiten direcciones IP literales en allowed_hosts.",
        ));
    }
    let labels: Vec<&str> = host.split('.').collect();
    if labels.len() < 2 {
        return Err(HostError::invalid_params(
            "Cada dominio en allowed_hosts debe incluir al menos un punto.",
        ));
    }
    for label in labels {
        if label.is_empty()
            || label.len() > 63
            || label.starts_with('-')
            || label.ends_with('-')
            || !label
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        {
            return Err(HostError::invalid_params(
                "Etiqueta de dominio inválida en allowed_hosts (usá formato ASCII/Punycode).",
            ));
        }
    }
    Ok(())
}

/// Phase 2 host pattern validator: exact host OR single-label subdomain wildcard (`*.ejemplo.org`).
/// Rejects `"*"`, nested wildcards, IP literals, and public suffixes (`*.com`, `*.github.io`, etc.).
pub fn validate_host_pattern(pattern: &str) -> HostResult<()> {
    if let Some(base) = pattern.strip_prefix("*.") {
        if base.contains('*') || BLOCKED_WILDCARD_SUFFIXES.contains(&base) {
            return Err(HostError::invalid_params(format!(
                "Comodín de dominio prohibido en allowed_hosts: '{pattern}'."
            )));
        }
        validate_exact_host(base)?;
        Ok(())
    } else {
        validate_exact_host(pattern)
    }
}

pub fn validate_extension(ext: &str) -> HostResult<()> {
    if !ext.starts_with('.') || ext.len() < 2 || ext.len() > 16 {
        return Err(HostError::invalid_params(
            "Las extensiones deben comenzar con '.' (ej. '.csv').",
        ));
    }
    if ext != ext.to_ascii_lowercase()
        || !ext[1..]
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    {
        return Err(HostError::invalid_params(
            "Extensión inválida: solo letras minúsculas ASCII y dígitos.",
        ));
    }
    Ok(())
}

pub fn extract_package_name(dep: &str) -> String {
    let trimmed = dep.trim();
    let end = trimmed
        .find(['>', '<', '=', '!', '~', ';', '[', ' '])
        .unwrap_or(trimmed.len());
    trimmed[..end].to_ascii_lowercase().replace('_', "-")
}

impl ModuleManifest {
    pub fn parse_and_validate(
        toml_str: &str,
        allowed_packages: &HashSet<String>,
    ) -> HostResult<(Self, GrantedScopes)> {
        let manifest: ModuleManifest = toml::from_str(toml_str)
            .map_err(|e| HostError::invalid_params(format!("module.toml inválido: {e}")))?;

        validate_module_id(&manifest.module.id)?;

        if manifest.module.name.trim().is_empty() || manifest.module.summary.trim().is_empty() {
            return Err(HostError::invalid_params(
                "module.name y module.summary son obligatorios.",
            ));
        }

        Version::parse(&manifest.module.version).map_err(|_| {
            HostError::invalid_params("module.version debe seguir SemVer estricto.")
        })?;

        let min_host = Version::parse(&manifest.module.min_host_version).map_err(|_| {
            HostError::invalid_params("module.min_host_version debe seguir SemVer estricto.")
        })?;
        let current_host = Version::parse(HOST_VERSION).expect("valid Cargo version");
        if min_host > current_host {
            return Err(HostError::invalid_params(format!(
                "Este módulo requiere paltaforma >= {min_host} (actual: {current_host})."
            )));
        }

        if manifest.module.entry.contains("..")
            || manifest.module.entry.starts_with('/')
            || !manifest.module.entry.ends_with(".py")
        {
            return Err(HostError::invalid_params(
                "module.entry debe ser un archivo .py relativo dentro del paquete.",
            ));
        }

        if let Some(icon) = &manifest.module.icon {
            if icon.contains("..")
                || icon.starts_with('/')
                || !icon.to_ascii_lowercase().ends_with(".png")
            {
                return Err(HostError::invalid_params(
                    "module.icon solo admite archivos .png relativos (sin SVG).",
                ));
            }
        }

        if !matches!(
            manifest.ui.mode.as_str(),
            "declarative" | "sandboxed_iframe"
        ) {
            return Err(HostError::invalid_params(
                "ui.mode debe ser 'declarative' o 'sandboxed_iframe'.",
            ));
        }
        if manifest.ui.mode == "sandboxed_iframe" {
            let Some(ref ui_entry) = manifest.ui.entry else {
                return Err(HostError::invalid_params(
                    "ui.mode = 'sandboxed_iframe' requiere especificar ui.entry (ej. 'ui/index.html').",
                ));
            };
            if ui_entry.contains("..")
                || ui_entry.starts_with('/')
                || !ui_entry.to_ascii_lowercase().ends_with(".html")
            {
                return Err(HostError::invalid_params(
                    "ui.entry debe ser un archivo .html relativo dentro del paquete.",
                ));
            }
        }

        if manifest.runtime.python_api != "3.12" {
            return Err(HostError::invalid_params(
                "runtime.python_api debe ser '3.12'.",
            ));
        }

        for dep in &manifest.runtime.dependencies {
            let pkg = extract_package_name(dep);
            if !allowed_packages.contains(&pkg) {
                return Err(HostError::invalid_params(format!(
                    "Dependencia no incluida en runtime-lock.json del host: '{pkg}'."
                )));
            }
        }

        if let Some(typst_cfg) = &manifest.typst {
            if !ALLOWED_PAPERS.contains(&typst_cfg.default_paper.as_str()) {
                return Err(HostError::invalid_params(format!(
                    "typst.default_paper inválido: '{}'.",
                    typst_cfg.default_paper
                )));
            }
        }

        let mut scopes = GrantedScopes::default();

        for (alias, decl) in &manifest.permissions.sqlite {
            if alias.is_empty()
                || alias.len() > 64
                || !alias
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
            {
                return Err(HostError::invalid_params(format!(
                    "Alias SQLite inválido: '{alias}'."
                )));
            }
            if decl.max_size_mb < 1 || decl.max_size_mb > 2048 {
                return Err(HostError::invalid_params(
                    "sqlite.max_size_mb debe estar entre 1 y 2048 MB.",
                ));
            }
            scopes.sqlite.insert(
                alias.clone(),
                SqliteScope {
                    mode: decl.mode,
                    max_size_mb: decl.max_size_mb,
                },
            );
        }

        if let Some(t) = &manifest.permissions.typst {
            for tpl in &t.allowed_templates {
                let is_platform = ALLOWED_PLATFORM_TEMPLATES.contains(&tpl.as_str());
                let is_custom = t.allow_custom_templates
                    && tpl.starts_with("templates/")
                    && tpl.ends_with(".typ")
                    && !tpl.contains("..");
                if !is_platform && !is_custom {
                    return Err(HostError::invalid_params(format!(
                        "Plantilla Typst no habilitada: '{tpl}'."
                    )));
                }
            }
            for pkg in &t.allowed_packages {
                validate_preview_package_spec(pkg)?;
            }
            for std_name in &t.allowed_standards {
                if !ALLOWED_PDF_STANDARDS.contains(&std_name.as_str()) {
                    return Err(HostError::invalid_params(format!(
                        "Estándar PDF no soportado: '{std_name}'."
                    )));
                }
            }
            for db_alias in &t.allow_sqlite_direct {
                if !scopes.sqlite.contains_key(db_alias) {
                    return Err(HostError::invalid_params(format!(
                        "allow_sqlite_direct referencia una base no declarada: '{db_alias}'."
                    )));
                }
            }
            scopes.typst = Some(TypstScope {
                enabled: t.enabled,
                allowed_templates: t.allowed_templates.clone(),
                allow_sqlite_direct: t.allow_sqlite_direct.clone(),
                allowed_standards: t.allowed_standards.clone(),
                allowed_packages: t.allowed_packages.clone(),
                allow_custom_templates: t.allow_custom_templates,
            });
        }

        if let Some(n) = &manifest.permissions.net {
            for host in &n.allowed_hosts {
                validate_host_pattern(host)?;
            }
            for local in &n.allowed_local_hosts {
                validate_local_host(local)?;
            }
            let mut normalized_methods = Vec::new();
            for m in &n.allowed_methods {
                let upper = m.to_ascii_uppercase();
                if !ALLOWED_HTTP_METHODS.contains(&upper.as_str()) {
                    return Err(HostError::invalid_params(format!(
                        "Método HTTP inválido en allowed_methods: '{m}'."
                    )));
                }
                normalized_methods.push(upper);
            }
            for (prof_name, prof) in &n.auth_profiles {
                if prof_name.is_empty() || prof_name.len() > 64 {
                    return Err(HostError::invalid_params(
                        "Nombre de auth_profile inválido.",
                    ));
                }
                validate_exact_host(&prof.host)?;
                if prof.header.trim().is_empty() {
                    return Err(HostError::invalid_params(
                        "auth_profile.header es obligatorio.",
                    ));
                }
            }
            scopes.net = Some(NetScope {
                allowed_hosts: n.allowed_hosts.clone(),
                allowed_methods: normalized_methods,
                allow_user_urls: n.allow_user_urls,
                allow_cache: n.allow_cache,
                auth_profiles: n.auth_profiles.clone(),
                approved_user_hosts: Vec::new(),
                allowed_local_hosts: n
                    .allowed_local_hosts
                    .iter()
                    .map(|h| h.trim().to_ascii_lowercase())
                    .collect(),
                allow_local_http: n.allow_local_http,
            });
        }

        if let Some(f) = &manifest.permissions.files {
            if f.max_file_size_mb < 1 || f.max_file_size_mb > 100 {
                return Err(HostError::invalid_params(
                    "files.max_file_size_mb debe estar entre 1 y 100 MB.",
                ));
            }
            if f.private_storage_mb > 1024 {
                return Err(HostError::invalid_params(
                    "files.private_storage_mb no puede superar 1024 MB.",
                ));
            }
            for ext in &f.read_extensions {
                validate_extension(ext)?;
            }
            for ext in &f.write_extensions {
                validate_extension(ext)?;
            }
            scopes.files = Some(FilesScope {
                read_extensions: f.read_extensions.clone(),
                write_extensions: f.write_extensions.clone(),
                max_file_size_mb: f.max_file_size_mb,
                private_storage_mb: f.private_storage_mb,
            });
        }

        if let Some(fl) = &manifest.permissions.folders {
            if fl.max_folders < 1 || fl.max_folders > 20 {
                return Err(HostError::invalid_params(
                    "folders.max_folders debe estar entre 1 y 20.",
                ));
            }
            if fl.max_file_size_mb < 1 || fl.max_file_size_mb > 512 {
                return Err(HostError::invalid_params(
                    "folders.max_file_size_mb debe estar entre 1 y 512 MB.",
                ));
            }
            for ext in &fl.read_extensions {
                validate_extension(ext)?;
            }
            for ext in &fl.write_extensions {
                validate_extension(ext)?;
            }
            scopes.folders = Some(FoldersScope {
                read_extensions: fl.read_extensions.clone(),
                write_extensions: fl.write_extensions.clone(),
                max_file_size_mb: fl.max_file_size_mb,
                max_folders: fl.max_folders,
                read_only: fl.read_only,
            });
        }

        if let Some(sc) = &manifest.permissions.sidecar {
            if sc.allowed_sidecars.is_empty() {
                return Err(HostError::invalid_params(
                    "permissions.sidecar.allowed_sidecars no puede estar vacío.",
                ));
            }
            for name in &sc.allowed_sidecars {
                if name.is_empty()
                    || name.len() > 48
                    || !name.bytes().all(|b| {
                        b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_')
                    })
                {
                    return Err(HostError::invalid_params(format!(
                        "Nombre de sidecar inválido: '{name}' (solo [a-z0-9_-])."
                    )));
                }
            }
            scopes.sidecar = Some(SidecarScope {
                allowed_sidecars: sc.allowed_sidecars.clone(),
                trust_level: sc.trust_level,
            });
        }

        Ok((manifest, scopes))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn default_pkgs() -> HashSet<String> {
        ["pydantic", "python-dateutil"]
            .into_iter()
            .map(String::from)
            .collect()
    }

    #[test]
    fn rejects_invalid_module_ids() {
        assert!(validate_module_id("org.ejemplo.gestor-gastos").is_ok());
        assert!(validate_module_id("..evil").is_err());
        assert!(validate_module_id("org..evil").is_err());
        assert!(validate_module_id(".leading").is_err());
        assert!(validate_module_id("trailing.").is_err());
        assert!(validate_module_id("UPPER.case").is_err());
        assert!(validate_module_id("a/b").is_err());
        assert!(validate_module_id(&"a".repeat(101)).is_err());
    }

    #[test]
    fn validates_exact_and_single_label_wildcards_while_rejecting_psl_and_ips() {
        assert!(validate_exact_host("api.dolarapi.com").is_ok());
        assert!(validate_exact_host("*.dolarapi.com").is_err());
        assert!(validate_host_pattern("*.dolarapi.com").is_ok());
        assert!(validate_host_pattern("*").is_err());
        assert!(validate_host_pattern("*.com").is_err());
        assert!(validate_host_pattern("*.github.io").is_err());
        assert!(validate_host_pattern("*.*.ejemplo.org").is_err());
        assert!(validate_host_pattern("127.0.0.1").is_err());
        assert!(validate_host_pattern("api.dolarapi.com.").is_err());
        assert!(validate_host_pattern("api.dolarapi.com:8443").is_err());
    }

    #[test]
    fn parses_pilot_manifest_and_rejects_svg_icon() {
        let valid = r#"
[module]
id = "org.ejemplo.gestor-gastos"
name = "Gestor de Gastos"
summary = "Registra gastos."
version = "1.0.0"
min_host_version = "0.1.0"
entry = "main.py"
icon = "assets/icon.png"

[runtime]
python_api = "3.12"
dependencies = ["pydantic>=2.7,<3.0", "python-dateutil>=2.9"]

[typst]
default_paper = "a4"

[ui]
mode = "declarative"

[permissions.sqlite.principal]
mode = "read_write"
max_size_mb = 200

[permissions.typst]
enabled = true
allowed_templates = ["@platform/table:1.0", "@platform/receipt:1.0"]
allow_sqlite_direct = ["principal"]
allowed_standards = ["1.7", "a-2b", "ua-1"]

[permissions.net]
allowed_hosts = ["api.dolarapi.com", "*.ejemplo.org"]
allowed_methods = ["GET"]
allow_cache = true

[permissions.files]
read_extensions = [".csv", ".txt"]
write_extensions = [".csv", ".pdf"]
max_file_size_mb = 25
private_storage_mb = 50
"#;
        let (m, scopes) = ModuleManifest::parse_and_validate(valid, &default_pkgs()).unwrap();
        assert_eq!(m.module.id, "org.ejemplo.gestor-gastos");
        assert!(scopes.sqlite.contains_key("principal"));
        assert_eq!(scopes.files.as_ref().unwrap().private_storage_mb, 50);

        let svg = valid.replace("icon.png", "icon.svg");
        assert!(ModuleManifest::parse_and_validate(&svg, &default_pkgs()).is_err());
    }

    #[test]
    fn validates_repo_example_manifests() {
        let lock = crate::bootstrap::RuntimeLock::embedded().unwrap();
        let pkgs = lock.allowed_packages_set();
        for rel in [
            "../examples/gestor-gastos/module.toml",
            "../examples/kitchen-sink/module.toml",
            "../examples/estudio-facturacion/module.toml",
        ] {
            let raw = std::fs::read_to_string(rel).expect(rel);
            assert!(
                ModuleManifest::parse_and_validate(&raw, &pkgs).is_ok(),
                "Example manifest failed validation: {rel}"
            );
        }
    }
}
