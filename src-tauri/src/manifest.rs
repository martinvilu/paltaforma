use crate::config::{
    FilesScope, GrantedScopes, NetScope, SqliteMode, SqliteScope, TypstScope, HOST_VERSION,
};
use crate::error::{HostError, HostResult};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::net::IpAddr;

pub const ALLOWED_PLATFORM_TEMPLATES: &[&str] = &["@platform/table:1.0", "@platform/report:1.0"];
pub const ALLOWED_HTTP_METHODS: &[&str] = &["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];
pub const ALLOWED_PAPERS: &[&str] = &["a4", "us-letter"];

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
    pub description: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct NetPermissionDecl {
    #[serde(default)]
    pub allowed_hosts: Vec<String>,
    #[serde(default = "default_net_methods")]
    pub allowed_methods: Vec<String>,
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
    pub description: Option<String>,
}

fn default_max_file_size_mb() -> u32 {
    25
}

/// Validates `module.id` per SPEC.md §8.2:
/// `[a-z0-9.-]`, max 100 chars, no `..`, no leading/trailing `.`, no empty segments.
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

/// Validates an exact lowercase hostname for Phase 1 `allowed_hosts` (SPEC.md §6.1).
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
            "Fase 1 solo permite dominios exactos sin comodines, puertos ni punto final.",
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
                    "En Fase 1 module.icon solo admite archivos .png relativos (sin SVG).",
                ));
            }
        }

        if manifest.ui.mode != "declarative" {
            return Err(HostError::invalid_params(
                "En Fase 1 únicamente está habilitado ui.mode = 'declarative'.",
            ));
        }

        if manifest.runtime.python_api != "3.12" {
            return Err(HostError::invalid_params(
                "En Fase 1 runtime.python_api debe ser '3.12'.",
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
                return Err(HostError::invalid_params(
                    "typst.default_paper en Fase 1 solo admite 'a4' o 'us-letter'.",
                ));
            }
        }

        // Build and validate GrantedScopes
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
                if !ALLOWED_PLATFORM_TEMPLATES.contains(&tpl.as_str()) {
                    return Err(HostError::invalid_params(format!(
                        "Plantilla Typst no habilitada en Fase 1: '{tpl}'."
                    )));
                }
            }
            scopes.typst = Some(TypstScope {
                enabled: t.enabled,
                allowed_templates: t.allowed_templates.clone(),
            });
        }

        if let Some(n) = &manifest.permissions.net {
            for host in &n.allowed_hosts {
                validate_exact_host(host)?;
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
            scopes.net = Some(NetScope {
                allowed_hosts: n.allowed_hosts.clone(),
                allowed_methods: normalized_methods,
            });
        }

        if let Some(f) = &manifest.permissions.files {
            if f.max_file_size_mb < 1 || f.max_file_size_mb > 100 {
                return Err(HostError::invalid_params(
                    "files.max_file_size_mb debe estar entre 1 y 100 MB.",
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
    fn rejects_wildcards_and_ip_literals_in_allowed_hosts() {
        assert!(validate_exact_host("api.dolarapi.com").is_ok());
        assert!(validate_exact_host("*.dolarapi.com").is_err());
        assert!(validate_exact_host("*").is_err());
        assert!(validate_exact_host("127.0.0.1").is_err());
        assert!(validate_exact_host("api.dolarapi.com.").is_err());
        assert!(validate_exact_host("api.dolarapi.com:8443").is_err());
        assert!(validate_exact_host("API.DolarApi.com").is_err());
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
allowed_templates = ["@platform/table:1.0"]

[permissions.net]
allowed_hosts = ["api.dolarapi.com"]
allowed_methods = ["GET"]

[permissions.files]
read_extensions = [".csv", ".txt"]
write_extensions = [".csv", ".pdf"]
max_file_size_mb = 25
"#;
        let (m, scopes) = ModuleManifest::parse_and_validate(valid, &default_pkgs()).unwrap();
        assert_eq!(m.module.id, "org.ejemplo.gestor-gastos");
        assert!(scopes.sqlite.contains_key("principal"));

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
        ] {
            let raw = std::fs::read_to_string(rel).expect(rel);
            assert!(
                ModuleManifest::parse_and_validate(&raw, &pkgs).is_ok(),
                "Example manifest failed validation: {rel}"
            );
        }
    }
}
