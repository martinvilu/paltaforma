use crate::error::{HostError, HostResult};
use crate::plugins::write_file_atomic;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

pub const DEFAULT_PROFILE_ID: &str = "default";
pub const DEFAULT_PROFILE_LABEL: &str = "Principal";
pub const HOST_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Directory layout under `app_data_dir` (SPEC.md §2.3).
#[derive(Debug, Clone)]
pub struct AppPaths {
    pub root: PathBuf,
}

impl AppPaths {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    pub fn ensure_base_dirs(&self) -> HostResult<()> {
        for dir in [
            self.config_dir(),
            self.pyodide_dir(),
            self.wheels_cache_dir(),
            self.temp_files_dir(),
            self.modules_dir(),
            self.logs_dir(),
        ] {
            fs::create_dir_all(&dir).map_err(|_| {
                HostError::backend("No se pudo inicializar el directorio de datos.")
            })?;
        }
        Ok(())
    }

    pub fn config_dir(&self) -> PathBuf {
        self.root.join("config")
    }

    pub fn settings_path(&self) -> PathBuf {
        self.config_dir().join("settings.json")
    }

    pub fn permissions_path(&self) -> PathBuf {
        self.config_dir().join("permissions.json")
    }

    pub fn runtime_dir(&self) -> PathBuf {
        self.root.join("runtime")
    }

    pub fn pyodide_dir(&self) -> PathBuf {
        self.runtime_dir().join("pyodide")
    }

    pub fn wheels_cache_dir(&self) -> PathBuf {
        self.runtime_dir().join("wheels_cache")
    }

    pub fn temp_files_dir(&self) -> PathBuf {
        self.root.join("temp").join("files")
    }

    pub fn modules_dir(&self) -> PathBuf {
        self.root.join("modules")
    }

    pub fn logs_dir(&self) -> PathBuf {
        self.root.join("logs")
    }

    pub fn module_root(&self, module_id: &str) -> PathBuf {
        self.modules_dir().join(module_id)
    }

    pub fn module_version_dir(&self, module_id: &str, version: &str) -> PathBuf {
        self.module_root(module_id).join("versions").join(version)
    }

    pub fn module_manifest_path(&self, module_id: &str) -> PathBuf {
        self.module_root(module_id).join("manifest.toml")
    }

    pub fn profile_dir(&self, module_id: &str, profile_id: &str) -> PathBuf {
        self.module_root(module_id)
            .join("profiles")
            .join(profile_id)
    }

    pub fn profile_db_dir(&self, module_id: &str, profile_id: &str) -> PathBuf {
        self.profile_dir(module_id, profile_id).join("db")
    }

    pub fn profile_backups_dir(&self, module_id: &str, profile_id: &str) -> PathBuf {
        self.profile_dir(module_id, profile_id).join("backups")
    }

    pub fn profile_app_settings_path(&self, module_id: &str, profile_id: &str) -> PathBuf {
        self.profile_dir(module_id, profile_id)
            .join("app_settings.json")
    }

    pub fn clear_temp_files(&self) {
        let dir = self.temp_files_dir();
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    let _ = fs::remove_dir_all(path);
                } else {
                    let _ = fs::remove_file(path);
                }
            }
        }
    }
}

/// Non-secret global preferences stored in `config/settings.json` (SPEC.md §2.3).
/// MUST NOT store API keys, tokens, or secrets.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GlobalSettings {
    pub theme: String,
    pub locale: String,
    pub default_paper: String,
}

impl Default for GlobalSettings {
    fn default() -> Self {
        Self {
            theme: "system".to_string(),
            locale: "es-AR".to_string(),
            default_paper: "a4".to_string(),
        }
    }
}

impl GlobalSettings {
    pub fn load_or_default(path: &Path) -> Self {
        fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> HostResult<()> {
        let bytes = serde_json::to_vec_pretty(self)
            .map_err(|_| HostError::backend("No se pudo serializar settings.json."))?;
        write_file_atomic(path, &bytes)
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SqliteMode {
    ReadOnly,
    ReadWrite,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SqliteScope {
    pub mode: SqliteMode,
    pub max_size_mb: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TypstScope {
    pub enabled: bool,
    pub allowed_templates: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NetScope {
    pub allowed_hosts: Vec<String>,
    pub allowed_methods: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FilesScope {
    pub read_extensions: Vec<String>,
    pub write_extensions: Vec<String>,
    pub max_file_size_mb: u32,
}

/// Effective permissions granted to `(module_id, profile_id)` (SPEC.md §7.1).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct GrantedScopes {
    #[serde(default)]
    pub sqlite: BTreeMap<String, SqliteScope>,
    #[serde(default)]
    pub typst: Option<TypstScope>,
    #[serde(default)]
    pub net: Option<NetScope>,
    #[serde(default)]
    pub files: Option<FilesScope>,
}

impl GrantedScopes {
    /// Human-readable permission summaries generated by the host in Rioplatense voseo (SPEC.md §3.4).
    pub fn human_readable_summaries(&self) -> Vec<String> {
        let mut out = Vec::new();
        for (alias, scope) in &self.sqlite {
            let mode_str = match scope.mode {
                SqliteMode::ReadOnly => "Leer datos propios",
                SqliteMode::ReadWrite => "Guardar datos propios",
            };
            out.push(format!(
                "{mode_str} en tu equipo (base '{alias}', hasta {} MB).",
                scope.max_size_mb
            ));
        }
        if let Some(t) = &self.typst {
            if t.enabled {
                out.push(
                    "Generar informes en PDF con tus datos (sin acceso a Internet ni a otros archivos)."
                        .to_string(),
                );
            }
        }
        if let Some(n) = &self.net {
            if !n.allowed_hosts.is_empty() {
                let has_write = n
                    .allowed_methods
                    .iter()
                    .any(|m| !matches!(m.as_str(), "GET" | "HEAD"));
                let verb = if has_write {
                    "Consultar y enviar datos por HTTPS únicamente en"
                } else {
                    "Consultar datos por HTTPS únicamente en"
                };
                out.push(format!("{verb}: {}.", n.allowed_hosts.join(", ")));
            }
        }
        if let Some(f) = &self.files {
            if !f.read_extensions.is_empty() {
                let exts: Vec<String> = f
                    .read_extensions
                    .iter()
                    .map(|e| e.trim_start_matches('.').to_uppercase())
                    .collect();
                out.push(format!(
                    "Abrir únicamente los archivos {} que elijas con el selector (hasta {} MB).",
                    exts.join(" o "),
                    f.max_file_size_mb
                ));
            }
        }
        out
    }

    /// Returns true if `candidate` expands any privilege relative to `self`.
    pub fn expands_over(&self, previous: &GrantedScopes) -> bool {
        for (alias, scope) in &self.sqlite {
            match previous.sqlite.get(alias) {
                None => return true,
                Some(prev) => {
                    if (prev.mode == SqliteMode::ReadOnly && scope.mode == SqliteMode::ReadWrite)
                        || scope.max_size_mb > prev.max_size_mb
                    {
                        return true;
                    }
                }
            }
        }
        if let Some(t) = &self.typst {
            if t.enabled {
                match &previous.typst {
                    None => return true,
                    Some(prev) if !prev.enabled => return true,
                    Some(prev) => {
                        if t.allowed_templates
                            .iter()
                            .any(|tpl| !prev.allowed_templates.contains(tpl))
                        {
                            return true;
                        }
                    }
                }
            }
        }
        if let Some(n) = &self.net {
            match &previous.net {
                None if !n.allowed_hosts.is_empty() => return true,
                Some(prev)
                    if n.allowed_hosts
                        .iter()
                        .any(|h| !prev.allowed_hosts.contains(h))
                        || n.allowed_methods
                            .iter()
                            .any(|m| !prev.allowed_methods.contains(m)) =>
                {
                    return true;
                }
                _ => {}
            }
        }
        if let Some(f) = &self.files {
            match &previous.files {
                None => return true,
                Some(prev) => {
                    if f.max_file_size_mb > prev.max_file_size_mb
                        || f.read_extensions
                            .iter()
                            .any(|e| !prev.read_extensions.contains(e))
                        || f.write_extensions
                            .iter()
                            .any(|e| !prev.write_extensions.contains(e))
                    {
                        return true;
                    }
                }
            }
        }
        false
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstalledModuleRecord {
    pub module_id: String,
    pub name: String,
    pub summary: String,
    pub category: Option<String>,
    pub keywords: Vec<String>,
    pub version: String,
    pub entry: String,
    pub icon: Option<String>,
    #[serde(default)]
    pub dependencies: Vec<String>,
    pub installed_at: String,
    pub granted_scopes: GrantedScopes,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PermissionsStore {
    pub schema_version: u32,
    pub modules: BTreeMap<String, InstalledModuleRecord>,
}

impl PermissionsStore {
    pub fn load(path: &Path) -> HostResult<Self> {
        if !path.exists() {
            return Ok(Self {
                schema_version: 1,
                modules: BTreeMap::new(),
            });
        }
        let raw = fs::read_to_string(path)
            .map_err(|_| HostError::backend("No se pudo leer permissions.json."))?;
        serde_json::from_str(&raw)
            .map_err(|_| HostError::backend("permissions.json está corrupto."))
    }

    pub fn save(&self, path: &Path) -> HostResult<()> {
        let mut to_save = self.clone();
        to_save.schema_version = 1;
        let bytes = serde_json::to_vec_pretty(&to_save)
            .map_err(|_| HostError::backend("No se pudo serializar permissions.json."))?;
        write_file_atomic(path, &bytes)
    }
}
