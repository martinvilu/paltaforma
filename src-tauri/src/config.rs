use crate::error::{HostError, HostResult};
use crate::plugins::sqlite::online_backup_file;
use crate::plugins::write_file_atomic;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

pub const DEFAULT_PROFILE_ID: &str = "default";
pub const DEFAULT_PROFILE_LABEL: &str = "Principal";
pub const HOST_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Directory layout under `app_data_dir` (SPEC.md §2.3 & Phase 2).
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

    pub fn exchange_links_path(&self) -> PathBuf {
        self.config_dir().join("exchange_links.json")
    }

    pub fn exchange_audit_path(&self) -> PathBuf {
        self.logs_dir().join("exchange_audit.jsonl")
    }

    pub fn crash_sentinel_path(&self) -> PathBuf {
        self.config_dir().join("running.lock")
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

    pub fn typst_packages_dir(&self) -> PathBuf {
        self.runtime_dir().join("typst_packages")
    }

    pub fn pyc_cache_dir(&self, module_id: &str, version: &str) -> PathBuf {
        self.runtime_dir()
            .join("pyc_cache")
            .join(module_id)
            .join(version)
    }

    pub fn sidecars_registry_path(&self) -> PathBuf {
        self.config_dir().join("sidecars.json")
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

    pub fn profile_files_dir(&self, module_id: &str, profile_id: &str) -> PathBuf {
        self.profile_dir(module_id, profile_id).join("files")
    }

    pub fn profile_net_cache_dir(&self, module_id: &str, profile_id: &str) -> PathBuf {
        self.profile_dir(module_id, profile_id).join("net_cache")
    }

    pub fn profile_assets_dir(&self, module_id: &str, profile_id: &str) -> PathBuf {
        self.profile_dir(module_id, profile_id).join("assets")
    }

    pub fn profile_backups_dir(&self, module_id: &str, profile_id: &str) -> PathBuf {
        self.profile_dir(module_id, profile_id).join("backups")
    }

    pub fn profile_app_settings_path(&self, module_id: &str, profile_id: &str) -> PathBuf {
        self.profile_dir(module_id, profile_id)
            .join("app_settings.json")
    }

    pub fn profile_print_profile_path(&self, module_id: &str, profile_id: &str) -> PathBuf {
        self.profile_dir(module_id, profile_id)
            .join("print_profile.json")
    }

    pub fn profile_folders_path(&self, module_id: &str, profile_id: &str) -> PathBuf {
        self.profile_dir(module_id, profile_id).join("folders.json")
    }

    pub fn profile_templates_dir(&self, module_id: &str, profile_id: &str) -> PathBuf {
        self.profile_dir(module_id, profile_id).join("templates")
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RecentSession {
    pub module_id: String,
    pub profile_id: String,
    pub opened_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WindowState {
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub x: Option<i32>,
    #[serde(default)]
    pub y: Option<i32>,
}

/// Non-secret global preferences stored in `config/settings.json`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GlobalSettings {
    pub theme: String,
    pub locale: String,
    pub default_paper: String,
    #[serde(default = "default_idle_suspend_minutes")]
    pub idle_suspend_minutes: u32,
    #[serde(default = "default_max_warm_workers")]
    pub max_warm_workers: u32,
    #[serde(default = "default_density")]
    pub density: String,
    #[serde(default = "default_font_scale")]
    pub font_scale: u32,
    #[serde(default)]
    pub favorite_modules: Vec<String>,
    #[serde(default)]
    pub recent_sessions: Vec<RecentSession>,
    #[serde(default)]
    pub window_state: Option<WindowState>,
    #[serde(default)]
    pub minimize_to_tray: bool,
    #[serde(default = "default_backup_reminder_days")]
    pub backup_reminder_days: u32,
    #[serde(default)]
    pub auto_backup_dir: Option<String>,
    #[serde(default = "default_auto_backup_interval_days")]
    pub auto_backup_interval_days: u32,
    #[serde(default)]
    pub offline_mode: bool,
    #[serde(default)]
    pub prewarm_worker: bool,
    #[serde(default)]
    pub bootstrap_mirror_url: Option<String>,
    #[serde(default = "default_launcher_view_mode")]
    pub launcher_view_mode: String,
    #[serde(default)]
    pub open_last_app_on_start: bool,
    #[serde(default)]
    pub high_contrast: bool,
    #[serde(default)]
    pub pinned_initial_views: BTreeMap<String, String>,
    #[serde(default)]
    pub app_collections: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    pub app_notes: BTreeMap<String, String>,
    #[serde(default)]
    pub custom_shortcuts: BTreeMap<String, String>,
    // Fase 5 QoL (#201, #204, #207, #221, #237, #239, #241)
    #[serde(default)]
    pub screen_lock_minutes: u32,
    #[serde(default)]
    pub dismissed_notices: Vec<String>,
    #[serde(default)]
    pub trusted_deeplink_actions: Vec<String>,
    #[serde(default)]
    pub auto_backup_encrypt: bool,
    #[serde(default)]
    pub credential_updated_at: BTreeMap<String, String>,
    #[serde(default)]
    pub offline_modules: Vec<String>,
    #[serde(default)]
    pub low_memory_mode: bool,
    // Fase 6 QoL (#255, #260, #273, #274, #287, #294, #295)
    #[serde(default = "default_launcher_sort")]
    pub launcher_sort: String,
    #[serde(default)]
    pub launch_counts: BTreeMap<String, u64>,
    #[serde(default)]
    pub do_not_disturb: bool,
    #[serde(default = "default_auto_backup_retention")]
    pub auto_backup_retention: u8,
    #[serde(default)]
    pub auto_backup_schedule_enabled: bool,
    #[serde(default = "default_auto_backup_weekday")]
    pub auto_backup_weekday: u8,
    #[serde(default = "default_auto_backup_hour")]
    pub auto_backup_hour: u8,
    #[serde(default)]
    pub auto_backup_last_scheduled_date: Option<String>,
    #[serde(default)]
    pub app_net_timeout_secs: BTreeMap<String, u64>,
    #[serde(default = "default_line_height_scale")]
    pub line_height_scale: String,
    #[serde(default = "default_font_family")]
    pub font_family: String,
    // Fase 7 QoL (#304, #336, #340)
    #[serde(default = "default_accent_theme")]
    pub accent_theme: String,
    #[serde(default)]
    pub trusted_mirrors: Vec<String>,
    #[serde(default)]
    pub airgapped_registry_readonly: bool,
    // Fase 8 QoL (#351, #352, #354, #358, #387, #389, #392, #394)
    #[serde(default = "default_number_format_locale")]
    pub number_format_locale: String,
    #[serde(default = "default_currency_code")]
    pub currency_code: String,
    #[serde(default = "default_week_starts_on")]
    pub week_starts_on: u8,
    #[serde(default)]
    pub vim_navigation: bool,
    #[serde(default)]
    pub strict_privacy_confirm: bool,
    #[serde(default = "default_toast_duration_mode")]
    pub toast_duration_mode: String,
    #[serde(default)]
    pub muted_toast_categories: Vec<String>,
    #[serde(default)]
    pub credential_notes: BTreeMap<String, CredentialNote>,
    // Fase 9 QoL (#412, #436, #442)
    #[serde(default)]
    pub persist_encrypted_drafts: bool,
    #[serde(default)]
    pub persist_net_audit_7d: bool,
    #[serde(default)]
    pub stability_telemetry: BTreeMap<String, AppStabilityEntry>,
    // Fase 10 QoL (#451, #452, #455, #456, #473, #486, #492)
    #[serde(default)]
    pub sidebar_open: bool,
    #[serde(default)]
    pub last_seen_host_version: Option<String>,
    #[serde(default)]
    pub onboarding_completed: bool,
    #[serde(default)]
    pub custom_theme_vars: BTreeMap<String, String>,
    #[serde(default)]
    pub user_macros: Vec<UserMacro>,
    #[serde(default)]
    pub registry_subscriptions: Vec<RegistrySubscription>,
    #[serde(default)]
    pub last_monthly_integrity_check: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct UserMacro {
    pub id: String,
    pub name: String,
    pub steps: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct RegistrySubscription {
    pub label: String,
    pub url: String,
    pub pubkey: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct NamedBranding {
    #[serde(default)]
    pub organization: String,
    #[serde(default)]
    pub subtitle: String,
    #[serde(default)]
    pub footer: String,
    #[serde(default)]
    pub logo_slot: Option<String>,
    #[serde(default = "default_logo_align")]
    pub logo_align: String,
    #[serde(default = "default_logo_height_mm")]
    pub logo_height_mm: f32,
    #[serde(default)]
    pub watermark: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct AppStabilityEntry {
    #[serde(default)]
    pub crashes: u32,
    #[serde(default)]
    pub timeouts: u32,
    #[serde(default)]
    pub last_incident_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct CredentialNote {
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub expires_at: Option<String>,
}

fn default_number_format_locale() -> String {
    "es-AR".to_string()
}

fn default_currency_code() -> String {
    "ARS".to_string()
}

fn default_week_starts_on() -> u8 {
    1 // Lunes (0 = Domingo, 1 = Lunes)
}

fn default_toast_duration_mode() -> String {
    "4s".to_string()
}

fn default_accent_theme() -> String {
    "palta".to_string()
}

fn default_launcher_sort() -> String {
    "recent".to_string()
}

fn default_auto_backup_retention() -> u8 {
    5
}

fn default_auto_backup_weekday() -> u8 {
    5 // Viernes (0=Dom..6=Sáb)
}

fn default_auto_backup_hour() -> u8 {
    18
}

fn default_line_height_scale() -> String {
    "normal".to_string()
}

fn default_launcher_view_mode() -> String {
    "grid".to_string()
}

fn default_idle_suspend_minutes() -> u32 {
    15
}

fn default_max_warm_workers() -> u32 {
    3
}

fn default_density() -> String {
    "comfortable".to_string()
}

fn default_font_scale() -> u32 {
    100
}

fn default_backup_reminder_days() -> u32 {
    14
}

fn default_auto_backup_interval_days() -> u32 {
    7
}

impl Default for GlobalSettings {
    fn default() -> Self {
        Self {
            theme: "system".to_string(),
            locale: "es-AR".to_string(),
            default_paper: "a4".to_string(),
            idle_suspend_minutes: default_idle_suspend_minutes(),
            max_warm_workers: default_max_warm_workers(),
            density: default_density(),
            font_scale: default_font_scale(),
            favorite_modules: Vec::new(),
            recent_sessions: Vec::new(),
            window_state: None,
            minimize_to_tray: false,
            backup_reminder_days: default_backup_reminder_days(),
            auto_backup_dir: None,
            auto_backup_interval_days: default_auto_backup_interval_days(),
            offline_mode: false,
            prewarm_worker: false,
            bootstrap_mirror_url: None,
            launcher_view_mode: default_launcher_view_mode(),
            open_last_app_on_start: false,
            high_contrast: false,
            pinned_initial_views: BTreeMap::new(),
            app_collections: BTreeMap::new(),
            app_notes: BTreeMap::new(),
            custom_shortcuts: BTreeMap::new(),
            screen_lock_minutes: 0,
            dismissed_notices: Vec::new(),
            trusted_deeplink_actions: Vec::new(),
            auto_backup_encrypt: false,
            credential_updated_at: BTreeMap::new(),
            offline_modules: Vec::new(),
            low_memory_mode: false,
            launcher_sort: default_launcher_sort(),
            launch_counts: BTreeMap::new(),
            do_not_disturb: false,
            auto_backup_retention: default_auto_backup_retention(),
            auto_backup_schedule_enabled: false,
            auto_backup_weekday: default_auto_backup_weekday(),
            auto_backup_hour: default_auto_backup_hour(),
            auto_backup_last_scheduled_date: None,
            app_net_timeout_secs: BTreeMap::new(),
            line_height_scale: default_line_height_scale(),
            font_family: default_font_family(),
            accent_theme: default_accent_theme(),
            trusted_mirrors: Vec::new(),
            airgapped_registry_readonly: false,
            number_format_locale: default_number_format_locale(),
            currency_code: default_currency_code(),
            week_starts_on: default_week_starts_on(),
            vim_navigation: false,
            strict_privacy_confirm: false,
            toast_duration_mode: default_toast_duration_mode(),
            muted_toast_categories: Vec::new(),
            credential_notes: BTreeMap::new(),
            persist_encrypted_drafts: false,
            persist_net_audit_7d: false,
            stability_telemetry: BTreeMap::new(),
            sidebar_open: false,
            last_seen_host_version: None,
            onboarding_completed: false,
            custom_theme_vars: BTreeMap::new(),
            user_macros: Vec::new(),
            registry_subscriptions: Vec::new(),
            last_monthly_integrity_check: None,
        }
    }
}

impl GlobalSettings {
    /// Fase 9 #443: Loads `settings.json`; if corrupt, backs it up to `settings.json.bak`
    /// and regenerates sanitized defaults, returning `(settings, true)`.
    pub fn load_with_recovery(path: &Path) -> (Self, bool) {
        if !path.is_file() {
            let mut s = Self::default();
            s.sanitize();
            return (s, false);
        }
        match fs::read_to_string(path)
            .ok()
            .and_then(|raw| serde_json::from_str::<Self>(&raw).ok())
        {
            Some(mut s) => {
                s.sanitize();
                (s, false)
            }
            None => {
                let bak = path.with_extension("json.bak");
                let _ = fs::copy(path, &bak);
                let mut s = Self::default();
                s.sanitize();
                let _ = s.save(path);
                (s, true)
            }
        }
    }

    pub fn load_or_default(path: &Path) -> Self {
        Self::load_with_recovery(path).0
    }

    /// Fase 9 #403: Exports portable host preferences excluding private local paths & secrets metadata.
    pub fn to_portable_sanitized(&self) -> serde_json::Value {
        serde_json::json!({
            "schema": "paltaforma.settings.portable/v1",
            "host_version": HOST_VERSION,
            "theme": self.theme,
            "locale": self.locale,
            "default_paper": self.default_paper,
            "idle_suspend_minutes": self.idle_suspend_minutes,
            "max_warm_workers": self.max_warm_workers,
            "density": self.density,
            "font_scale": self.font_scale,
            "minimize_to_tray": self.minimize_to_tray,
            "backup_reminder_days": self.backup_reminder_days,
            "auto_backup_interval_days": self.auto_backup_interval_days,
            "offline_mode": self.offline_mode,
            "prewarm_worker": self.prewarm_worker,
            "launcher_view_mode": self.launcher_view_mode,
            "open_last_app_on_start": self.open_last_app_on_start,
            "high_contrast": self.high_contrast,
            "custom_shortcuts": self.custom_shortcuts,
            "screen_lock_minutes": self.screen_lock_minutes,
            "low_memory_mode": self.low_memory_mode,
            "launcher_sort": self.launcher_sort,
            "do_not_disturb": self.do_not_disturb,
            "auto_backup_retention": self.auto_backup_retention,
            "line_height_scale": self.line_height_scale,
            "font_family": self.font_family,
            "accent_theme": self.accent_theme,
            "number_format_locale": self.number_format_locale,
            "currency_code": self.currency_code,
            "week_starts_on": self.week_starts_on,
            "vim_navigation": self.vim_navigation,
            "strict_privacy_confirm": self.strict_privacy_confirm,
            "toast_duration_mode": self.toast_duration_mode,
            "persist_encrypted_drafts": self.persist_encrypted_drafts,
            "persist_net_audit_7d": self.persist_net_audit_7d,
        })
    }

    /// Fase 9 #403: Applies portable host preferences from an imported JSON without overwriting local paths.
    pub fn merge_portable_import(&mut self, v: &serde_json::Value) -> HostResult<()> {
        let obj = v.as_object().ok_or_else(|| {
            HostError::invalid_params("El archivo de preferencias no es un objeto JSON válido.")
        })?;
        if let Some(s) = obj.get("theme").and_then(|x| x.as_str()) {
            self.theme = s.to_string();
        }
        if let Some(s) = obj.get("locale").and_then(|x| x.as_str()) {
            self.locale = s.to_string();
        }
        if let Some(s) = obj.get("default_paper").and_then(|x| x.as_str()) {
            self.default_paper = s.to_string();
        }
        if let Some(n) = obj.get("idle_suspend_minutes").and_then(|x| x.as_u64()) {
            self.idle_suspend_minutes = n as u32;
        }
        if let Some(n) = obj.get("max_warm_workers").and_then(|x| x.as_u64()) {
            self.max_warm_workers = n as u32;
        }
        if let Some(s) = obj.get("density").and_then(|x| x.as_str()) {
            self.density = s.to_string();
        }
        if let Some(n) = obj.get("font_scale").and_then(|x| x.as_u64()) {
            self.font_scale = n as u32;
        }
        if let Some(b) = obj.get("minimize_to_tray").and_then(|x| x.as_bool()) {
            self.minimize_to_tray = b;
        }
        if let Some(n) = obj.get("backup_reminder_days").and_then(|x| x.as_u64()) {
            self.backup_reminder_days = n as u32;
        }
        if let Some(n) = obj
            .get("auto_backup_interval_days")
            .and_then(|x| x.as_u64())
        {
            self.auto_backup_interval_days = n as u32;
        }
        if let Some(b) = obj.get("offline_mode").and_then(|x| x.as_bool()) {
            self.offline_mode = b;
        }
        if let Some(b) = obj.get("prewarm_worker").and_then(|x| x.as_bool()) {
            self.prewarm_worker = b;
        }
        if let Some(s) = obj.get("launcher_view_mode").and_then(|x| x.as_str()) {
            self.launcher_view_mode = s.to_string();
        }
        if let Some(b) = obj.get("open_last_app_on_start").and_then(|x| x.as_bool()) {
            self.open_last_app_on_start = b;
        }
        if let Some(b) = obj.get("high_contrast").and_then(|x| x.as_bool()) {
            self.high_contrast = b;
        }
        if let Some(map) = obj.get("custom_shortcuts").and_then(|x| x.as_object()) {
            let mut next = BTreeMap::new();
            for (k, val) in map {
                if let Some(vs) = val.as_str() {
                    next.insert(k.clone(), vs.to_string());
                }
            }
            self.custom_shortcuts = next;
        }
        if let Some(n) = obj.get("screen_lock_minutes").and_then(|x| x.as_u64()) {
            self.screen_lock_minutes = n as u32;
        }
        if let Some(b) = obj.get("low_memory_mode").and_then(|x| x.as_bool()) {
            self.low_memory_mode = b;
        }
        if let Some(s) = obj.get("launcher_sort").and_then(|x| x.as_str()) {
            self.launcher_sort = s.to_string();
        }
        if let Some(b) = obj.get("do_not_disturb").and_then(|x| x.as_bool()) {
            self.do_not_disturb = b;
        }
        if let Some(n) = obj.get("auto_backup_retention").and_then(|x| x.as_u64()) {
            self.auto_backup_retention = n as u8;
        }
        if let Some(s) = obj.get("line_height_scale").and_then(|x| x.as_str()) {
            self.line_height_scale = s.to_string();
        }
        if let Some(s) = obj.get("font_family").and_then(|x| x.as_str()) {
            self.font_family = s.to_string();
        }
        if let Some(s) = obj.get("accent_theme").and_then(|x| x.as_str()) {
            self.accent_theme = s.to_string();
        }
        if let Some(s) = obj.get("number_format_locale").and_then(|x| x.as_str()) {
            self.number_format_locale = s.to_string();
        }
        if let Some(s) = obj.get("currency_code").and_then(|x| x.as_str()) {
            self.currency_code = s.to_string();
        }
        if let Some(n) = obj.get("week_starts_on").and_then(|x| x.as_u64()) {
            self.week_starts_on = n as u8;
        }
        if let Some(b) = obj.get("vim_navigation").and_then(|x| x.as_bool()) {
            self.vim_navigation = b;
        }
        if let Some(b) = obj.get("strict_privacy_confirm").and_then(|x| x.as_bool()) {
            self.strict_privacy_confirm = b;
        }
        if let Some(s) = obj.get("toast_duration_mode").and_then(|x| x.as_str()) {
            self.toast_duration_mode = s.to_string();
        }
        if let Some(b) = obj
            .get("persist_encrypted_drafts")
            .and_then(|x| x.as_bool())
        {
            self.persist_encrypted_drafts = b;
        }
        if let Some(b) = obj.get("persist_net_audit_7d").and_then(|x| x.as_bool()) {
            self.persist_net_audit_7d = b;
        }
        self.sanitize();
        Ok(())
    }

    pub fn sanitize(&mut self) {
        // Fase 8 #354: Allow "sepia" warm reading theme
        if !matches!(self.theme.as_str(), "system" | "light" | "dark" | "sepia") {
            self.theme = "system".to_string();
        }
        // Fase 8 #351: Allow supported shell UI locales
        if !matches!(self.locale.as_str(), "es-AR" | "es-ES" | "en" | "pt-BR") {
            self.locale = "es-AR".to_string();
        }
        if !matches!(
            self.number_format_locale.as_str(),
            "es-AR" | "en-US" | "es-ES" | "pt-BR"
        ) {
            self.number_format_locale = "es-AR".to_string();
        }
        if !matches!(self.currency_code.as_str(), "ARS" | "USD" | "EUR" | "BRL") {
            self.currency_code = "ARS".to_string();
        }
        self.week_starts_on = if self.week_starts_on == 0 { 0 } else { 1 };
        if !matches!(self.toast_duration_mode.as_str(), "4s" | "8s" | "manual") {
            self.toast_duration_mode = "4s".to_string();
        }
        if !matches!(self.density.as_str(), "comfortable" | "compact") {
            self.density = "comfortable".to_string();
        }
        if !matches!(self.launcher_view_mode.as_str(), "grid" | "list") {
            self.launcher_view_mode = "grid".to_string();
        }
        if !matches!(
            self.launcher_sort.as_str(),
            "recent" | "most_used" | "alpha" | "disk_size"
        ) {
            self.launcher_sort = "recent".to_string();
        }
        if !matches!(self.line_height_scale.as_str(), "normal" | "relaxed") {
            self.line_height_scale = "normal".to_string();
        }
        if !matches!(self.font_family.as_str(), "sans" | "mono" | "readable") {
            self.font_family = "sans".to_string();
        }
        if !matches!(
            self.accent_theme.as_str(),
            "palta" | "azul" | "grafito" | "terracota"
        ) {
            self.accent_theme = "palta".to_string();
        }
        self.font_scale = self.font_scale.clamp(90, 125);
        self.recent_sessions.truncate(5);
        self.screen_lock_minutes = self.screen_lock_minutes.min(240);
        self.auto_backup_retention = self.auto_backup_retention.clamp(2, 30);
        self.auto_backup_weekday = self.auto_backup_weekday.min(6);
        self.auto_backup_hour = self.auto_backup_hour.min(23);
        for v in self.app_net_timeout_secs.values_mut() {
            *v = (*v).clamp(5, 60);
        }
        if self.low_memory_mode {
            self.max_warm_workers = 1;
        }
    }

    /// Fase 6 #274: Pure predicate deciding whether the weekly scheduled backup is due right now.
    pub fn should_run_scheduled_backup(&self, now_local: chrono::DateTime<chrono::Local>) -> bool {
        use chrono::{Datelike, Timelike};
        if !self.auto_backup_schedule_enabled {
            return false;
        }
        if self
            .auto_backup_dir
            .as_deref()
            .unwrap_or("")
            .trim()
            .is_empty()
        {
            return false;
        }
        let weekday_sun0 = now_local.weekday().num_days_from_sunday() as u8;
        if weekday_sun0 != self.auto_backup_weekday {
            return false;
        }
        if (now_local.hour() as u8) < self.auto_backup_hour {
            return false;
        }
        let today = now_local.format("%Y-%m-%d").to_string();
        self.auto_backup_last_scheduled_date.as_deref() != Some(today.as_str())
    }

    pub fn toggle_favorite(&mut self, module_id: &str) -> bool {
        if let Some(pos) = self.favorite_modules.iter().position(|m| m == module_id) {
            self.favorite_modules.remove(pos);
            false
        } else {
            self.favorite_modules.push(module_id.to_string());
            true
        }
    }

    pub fn reorder_favorites(&mut self, ordered_ids: Vec<String>) {
        let mut next = Vec::new();
        for id in ordered_ids {
            if self.favorite_modules.contains(&id) && !next.contains(&id) {
                next.push(id);
            }
        }
        for id in &self.favorite_modules {
            if !next.contains(id) {
                next.push(id.clone());
            }
        }
        self.favorite_modules = next;
    }

    pub fn record_recent(&mut self, module_id: &str, profile_id: &str) {
        self.recent_sessions
            .retain(|r| !(r.module_id == module_id && r.profile_id == profile_id));
        self.recent_sessions.insert(
            0,
            RecentSession {
                module_id: module_id.to_string(),
                profile_id: profile_id.to_string(),
                opened_at: chrono::Utc::now().to_rfc3339(),
            },
        );
        self.recent_sessions.truncate(5);
    }

    pub fn save(&self, path: &Path) -> HostResult<()> {
        let mut clean = self.clone();
        clean.sanitize();
        let bytes = serde_json::to_vec_pretty(&clean)
            .map_err(|_| HostError::backend("No se pudo serializar settings.json."))?;
        write_file_atomic(path, &bytes)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PrintPreset {
    pub name: String,
    #[serde(default = "default_paper_a4")]
    pub paper: String,
    #[serde(default = "default_pdf_standard_17")]
    pub pdf_standard: String,
    #[serde(default = "default_true")]
    pub include_branding: bool,
    #[serde(default)]
    pub watermark: Option<String>,
}

fn default_pdf_standard_17() -> String {
    "1.7".to_string()
}

/// Per-profile print branding & paper settings stored in `print_profile.json` (Phase 2 & QoL #57, #59).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PrintProfile {
    #[serde(default)]
    pub organization: String,
    #[serde(default)]
    pub subtitle: String,
    #[serde(default)]
    pub footer: String,
    #[serde(default = "default_paper_a4")]
    pub paper: String,
    #[serde(default)]
    pub logo_slot: Option<String>,
    #[serde(default = "default_true")]
    pub include_branding: bool,
    #[serde(default)]
    pub watermark: Option<String>,
    #[serde(default = "default_pdf_standard_17")]
    pub pdf_standard: String,
    #[serde(default)]
    pub last_preset: Option<String>,
    #[serde(default)]
    pub presets: Vec<PrintPreset>,
    #[serde(default = "default_font_family")]
    pub font_family: String,
    #[serde(default = "default_print_font_size_pt")]
    pub font_size_pt: f32,
    #[serde(default = "default_print_line_spacing")]
    pub line_spacing: f32,
    #[serde(default = "default_print_heading_scale")]
    pub heading_scale: f32,
    #[serde(default)]
    pub accent_color: Option<String>,
    #[serde(default = "default_watermark_opacity")]
    pub watermark_opacity: f32,
    #[serde(default = "default_true")]
    pub show_page_numbers: bool,
    #[serde(default)]
    pub signature_slot: Option<String>,
    #[serde(default)]
    pub header_left: String,
    #[serde(default)]
    pub header_center: String,
    #[serde(default)]
    pub header_right: String,
    #[serde(default)]
    pub footer_left: String,
    #[serde(default)]
    pub footer_center: String,
    #[serde(default)]
    pub footer_right: String,
    #[serde(default = "default_true")]
    pub header_divider: bool,
    #[serde(default = "default_true")]
    pub footer_divider: bool,
    // Fase 8 #379: Scale wide tables to fit within 1 page width
    #[serde(default)]
    pub fit_to_page_width: bool,
    // Fase 10 #476 & #478: Visual branding studio (logo position/size) & multiple named brandings per profile
    #[serde(default = "default_logo_align")]
    pub logo_align: String,
    #[serde(default = "default_logo_height_mm")]
    pub logo_height_mm: f32,
    #[serde(default)]
    pub named_brandings: BTreeMap<String, NamedBranding>,
}

fn default_logo_align() -> String {
    "left".to_string()
}

fn default_logo_height_mm() -> f32 {
    12.0
}

fn default_print_font_size_pt() -> f32 {
    10.0
}

fn default_print_line_spacing() -> f32 {
    0.65
}

fn default_print_heading_scale() -> f32 {
    1.2
}

fn default_watermark_opacity() -> f32 {
    0.15
}

fn default_font_family() -> String {
    "sans".to_string()
}

fn default_paper_a4() -> String {
    "a4".to_string()
}

fn default_true() -> bool {
    true
}

impl Default for PrintProfile {
    fn default() -> Self {
        Self {
            organization: String::new(),
            subtitle: String::new(),
            footer: String::new(),
            paper: default_paper_a4(),
            logo_slot: None,
            include_branding: true,
            watermark: None,
            pdf_standard: default_pdf_standard_17(),
            last_preset: None,
            presets: Vec::new(),
            font_family: default_font_family(),
            font_size_pt: default_print_font_size_pt(),
            line_spacing: default_print_line_spacing(),
            heading_scale: default_print_heading_scale(),
            accent_color: None,
            watermark_opacity: default_watermark_opacity(),
            show_page_numbers: true,
            signature_slot: None,
            header_left: String::new(),
            header_center: String::new(),
            header_right: String::new(),
            footer_left: String::new(),
            footer_center: String::new(),
            footer_right: String::new(),
            header_divider: true,
            footer_divider: true,
            fit_to_page_width: false,
            logo_align: default_logo_align(),
            logo_height_mm: default_logo_height_mm(),
            named_brandings: BTreeMap::new(),
        }
    }
}

impl PrintProfile {
    pub fn load_or_default(path: &Path) -> Self {
        fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> HostResult<()> {
        let bytes = serde_json::to_vec_pretty(self)
            .map_err(|_| HostError::backend("No se pudo serializar print_profile.json."))?;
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
    #[serde(default)]
    pub allow_sqlite_direct: Vec<String>,
    #[serde(default = "default_typst_standards")]
    pub allowed_standards: Vec<String>,
    #[serde(default)]
    pub allowed_packages: Vec<String>,
    #[serde(default)]
    pub allow_custom_templates: bool,
}

fn default_typst_standards() -> Vec<String> {
    vec!["1.7".to_string()]
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AuthProfileConfig {
    pub host: String,
    pub header: String,
    #[serde(default)]
    pub scheme: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NetScope {
    pub allowed_hosts: Vec<String>,
    pub allowed_methods: Vec<String>,
    #[serde(default)]
    pub allow_user_urls: bool,
    #[serde(default)]
    pub allow_cache: bool,
    #[serde(default)]
    pub auth_profiles: BTreeMap<String, AuthProfileConfig>,
    #[serde(default)]
    pub approved_user_hosts: Vec<String>,
    #[serde(default)]
    pub allowed_local_hosts: Vec<String>,
    #[serde(default)]
    pub allow_local_http: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FilesScope {
    pub read_extensions: Vec<String>,
    pub write_extensions: Vec<String>,
    pub max_file_size_mb: u32,
    #[serde(default)]
    pub private_storage_mb: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FoldersScope {
    #[serde(default)]
    pub read_extensions: Vec<String>,
    #[serde(default)]
    pub write_extensions: Vec<String>,
    pub max_file_size_mb: u32,
    pub max_folders: u32,
    #[serde(default = "default_true")]
    pub read_only: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SidecarTrustLevel {
    TrustedSigned,
    Sandboxed,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SidecarScope {
    #[serde(default)]
    pub allowed_sidecars: Vec<String>,
    pub trust_level: SidecarTrustLevel,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum ExchangeFeedMode {
    #[default]
    SqliteView,
    Python,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExchangeFeedSpec {
    pub schema: String,
    #[serde(default)]
    pub mode: ExchangeFeedMode,
    #[serde(default)]
    pub db: Option<String>,
    #[serde(default)]
    pub view: Option<String>,
    #[serde(default)]
    pub columns: Vec<String>,
    #[serde(default)]
    pub filterable_fields: Vec<String>,
    #[serde(default)]
    pub searchable_fields: Vec<String>,
    pub max_rows: u32,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExchangeScope {
    #[serde(default)]
    pub consumes: Vec<String>,
    pub max_links: u32,
}

/// Effective permissions granted to `(module_id, profile_id)`.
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
    #[serde(default)]
    pub folders: Option<FoldersScope>,
    #[serde(default)]
    pub sidecar: Option<SidecarScope>,
    #[serde(default)]
    pub exchange: Option<ExchangeScope>,
}

impl GrantedScopes {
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
            if n.allow_user_urls {
                out.push(
                    "Conectarse a dominios HTTPS adicionales únicamente cuando vos los apruebes."
                        .to_string(),
                );
            }
            if !n.allowed_local_hosts.is_empty() {
                out.push(format!(
                    "Conectarse a herramientas de tu red local / LAN: {} (metadatos cloud 169.254.169.254 siempre bloqueados).",
                    n.allowed_local_hosts.join(", ")
                ));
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
            if f.private_storage_mb > 0 {
                out.push(format!(
                    "Guardar adjuntos privados de la aplicación dentro del perfil (hasta {} MB).",
                    f.private_storage_mb
                ));
            }
        }
        if let Some(fl) = &self.folders {
            let mode = if fl.read_only {
                "solo lectura"
            } else {
                "lectura y escritura"
            };
            out.push(format!(
                "Acceder de forma persistente ({mode}) a hasta {} carpeta(s) que elijas explícitamente.",
                fl.max_folders
            ));
        }
        if let Some(sc) = &self.sidecar {
            let trust = match sc.trust_level {
                SidecarTrustLevel::TrustedSigned => "firmado de confianza",
                SidecarTrustLevel::Sandboxed => "sandboxed",
            };
            out.push(format!(
                "Ejecutar procesos nativos sidecar ({trust}) verificados por SHA-256: {}.",
                sc.allowed_sidecars.join(", ")
            ));
        }
        if let Some(ex) = &self.exchange {
            if !ex.consumes.is_empty() {
                out.push(format!(
                    "Consultar en solo lectura fuentes compatibles con {} que vos conectes manualmente (hasta {} vínculo(s)).",
                    ex.consumes.join(", "),
                    ex.max_links
                ));
            }
        }
        out
    }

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
                            || t.allow_sqlite_direct
                                .iter()
                                .any(|db| !prev.allow_sqlite_direct.contains(db))
                            || t.allowed_packages
                                .iter()
                                .any(|pkg| !prev.allowed_packages.contains(pkg))
                            || (t.allow_custom_templates && !prev.allow_custom_templates)
                        {
                            return true;
                        }
                    }
                }
            }
        }
        if let Some(n) = &self.net {
            match &previous.net {
                None if !n.allowed_hosts.is_empty()
                    || n.allow_user_urls
                    || !n.allowed_local_hosts.is_empty() =>
                {
                    return true;
                }
                Some(prev)
                    if n.allowed_hosts
                        .iter()
                        .any(|h| !prev.allowed_hosts.contains(h))
                        || n.allowed_methods
                            .iter()
                            .any(|m| !prev.allowed_methods.contains(m))
                        || n.allowed_local_hosts
                            .iter()
                            .any(|h| !prev.allowed_local_hosts.contains(h))
                        || (n.allow_user_urls && !prev.allow_user_urls)
                        || (n.allow_local_http && !prev.allow_local_http) =>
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
                        || f.private_storage_mb > prev.private_storage_mb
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
        if let Some(fl) = &self.folders {
            match &previous.folders {
                None => return true,
                Some(prev) => {
                    if (!fl.read_only && prev.read_only)
                        || fl.max_folders > prev.max_folders
                        || fl.max_file_size_mb > prev.max_file_size_mb
                    {
                        return true;
                    }
                }
            }
        }
        if let Some(sc) = &self.sidecar {
            match &previous.sidecar {
                None => return true,
                Some(prev) => {
                    if sc
                        .allowed_sidecars
                        .iter()
                        .any(|s| !prev.allowed_sidecars.contains(s))
                    {
                        return true;
                    }
                }
            }
        }
        if let Some(ex) = &self.exchange {
            match &previous.exchange {
                None if !ex.consumes.is_empty() => return true,
                Some(prev)
                    if ex.max_links > prev.max_links
                        || ex.consumes.iter().any(|s| !prev.consumes.contains(s)) =>
                {
                    return true;
                }
                _ => {}
            }
        }
        false
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProfileRecord {
    pub profile_id: String,
    pub label: String,
    pub created_at: String,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub emoji: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub last_backup_at: Option<String>,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub always_offline: bool,
}

pub fn default_profiles_map() -> BTreeMap<String, ProfileRecord> {
    let mut map = BTreeMap::new();
    map.insert(
        DEFAULT_PROFILE_ID.to_string(),
        ProfileRecord {
            profile_id: DEFAULT_PROFILE_ID.to_string(),
            label: DEFAULT_PROFILE_LABEL.to_string(),
            created_at: chrono::Utc::now().to_rfc3339(),
            color: Some("#2d6a4f".to_string()),
            emoji: None,
            notes: None,
            last_backup_at: None,
            archived: false,
            always_offline: false,
        },
    );
    map
}

pub fn validate_profile_id(id: &str) -> HostResult<()> {
    if id.is_empty() || id.len() > 48 {
        return Err(HostError::invalid_params(
            "El identificador de perfil debe tener entre 1 y 48 caracteres.",
        ));
    }
    if id.starts_with('-') || id.ends_with('-') {
        return Err(HostError::invalid_params(
            "El identificador de perfil no puede comenzar ni terminar con '-'.",
        ));
    }
    if !id
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err(HostError::invalid_params(
            "El identificador de perfil solo admite [a-z0-9-].",
        ));
    }
    Ok(())
}

fn default_ui_mode() -> String {
    "declarative".to_string()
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
    #[serde(default = "default_ui_mode")]
    pub ui_mode: String,
    #[serde(default)]
    pub iframe_entry: Option<String>,
    pub icon: Option<String>,
    #[serde(default)]
    pub dependencies: Vec<String>,
    #[serde(default = "default_true")]
    pub supports_profiles: bool,
    #[serde(default = "default_profiles_map")]
    pub profiles: BTreeMap<String, ProfileRecord>,
    pub installed_at: String,
    pub granted_scopes: GrantedScopes,
    #[serde(default)]
    pub exchange_feeds: BTreeMap<String, ExchangeFeedSpec>,
}

impl InstalledModuleRecord {
    pub fn ensure_default_profile(&mut self) {
        if !self.profiles.contains_key(DEFAULT_PROFILE_ID) {
            self.profiles.insert(
                DEFAULT_PROFILE_ID.to_string(),
                ProfileRecord {
                    profile_id: DEFAULT_PROFILE_ID.to_string(),
                    label: DEFAULT_PROFILE_LABEL.to_string(),
                    created_at: chrono::Utc::now().to_rfc3339(),
                    color: Some("#2d6a4f".to_string()),
                    emoji: None,
                    notes: None,
                    last_backup_at: None,
                    archived: false,
                    always_offline: false,
                },
            );
        }
    }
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
                schema_version: 2,
                modules: BTreeMap::new(),
            });
        }
        let raw = fs::read_to_string(path)
            .map_err(|_| HostError::backend("No se pudo leer permissions.json."))?;
        let mut store: Self = serde_json::from_str(&raw)
            .map_err(|_| HostError::backend("permissions.json está corrupto."))?;
        for rec in store.modules.values_mut() {
            rec.ensure_default_profile();
        }
        Ok(store)
    }

    pub fn save(&self, path: &Path) -> HostResult<()> {
        let mut to_save = self.clone();
        to_save.schema_version = 2;
        let bytes = serde_json::to_vec_pretty(&to_save)
            .map_err(|_| HostError::backend("No se pudo serializar permissions.json."))?;
        write_file_atomic(path, &bytes)
    }
}

pub fn create_profile(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    label: &str,
) -> HostResult<ProfileRecord> {
    validate_profile_id(profile_id)?;
    let clean_label = label.trim();
    if clean_label.is_empty() || clean_label.len() > 64 {
        return Err(HostError::invalid_params(
            "El nombre del perfil debe tener entre 1 y 64 caracteres.",
        ));
    }

    let mut store = PermissionsStore::load(&paths.permissions_path())?;
    let rec = store.modules.get_mut(module_id).ok_or_else(|| {
        HostError::not_found(format!("La aplicación '{module_id}' no está instalada."))
    })?;
    if !rec.supports_profiles {
        return Err(HostError::permission_denied(
            "Esta aplicación no declara soporte para múltiples perfiles.",
        ));
    }
    if rec.profiles.contains_key(profile_id) {
        return Err(HostError::invalid_params(format!(
            "Ya existe un perfil con identificador '{profile_id}'."
        )));
    }

    fs::create_dir_all(paths.profile_db_dir(module_id, profile_id))
        .map_err(|_| HostError::backend("No se pudo crear el directorio del perfil."))?;

    let profile = ProfileRecord {
        profile_id: profile_id.to_string(),
        label: clean_label.to_string(),
        created_at: chrono::Utc::now().to_rfc3339(),
        color: None,
        emoji: None,
        notes: None,
        last_backup_at: None,
        archived: false,
        always_offline: false,
    };
    rec.profiles.insert(profile_id.to_string(), profile.clone());
    store.save(&paths.permissions_path())?;
    Ok(profile)
}

pub fn update_profile_color(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    color: Option<String>,
) -> HostResult<ProfileRecord> {
    let mut store = PermissionsStore::load(&paths.permissions_path())?;
    let rec = store.modules.get_mut(module_id).ok_or_else(|| {
        HostError::not_found(format!("La aplicación '{module_id}' no está instalada."))
    })?;
    let prof = rec
        .profiles
        .get_mut(profile_id)
        .ok_or_else(|| HostError::not_found(format!("El perfil '{profile_id}' no existe.")))?;
    prof.color = color.filter(|c| !c.trim().is_empty());
    let updated = prof.clone();
    store.save(&paths.permissions_path())?;
    Ok(updated)
}

/// Fase 2 #72 & Fase 3 #124: Updates optional short emoji/tag and notes for a profile.
pub fn update_profile_meta(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    emoji: Option<String>,
    notes: Option<String>,
) -> HostResult<ProfileRecord> {
    let mut store = PermissionsStore::load(&paths.permissions_path())?;
    let rec = store.modules.get_mut(module_id).ok_or_else(|| {
        HostError::not_found(format!("La aplicación '{module_id}' no está instalada."))
    })?;
    let prof = rec
        .profiles
        .get_mut(profile_id)
        .ok_or_else(|| HostError::not_found(format!("El perfil '{profile_id}' no existe.")))?;
    prof.emoji = emoji
        .map(|s| s.trim().chars().take(8).collect::<String>())
        .filter(|s| !s.is_empty());
    prof.notes = notes
        .map(|s| s.trim().chars().take(240).collect::<String>())
        .filter(|s| !s.is_empty());
    let updated = prof.clone();
    store.save(&paths.permissions_path())?;
    Ok(updated)
}

pub fn mark_profile_backup_now(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
) -> HostResult<()> {
    let mut store = PermissionsStore::load(&paths.permissions_path())?;
    if let Some(rec) = store.modules.get_mut(module_id) {
        if let Some(prof) = rec.profiles.get_mut(profile_id) {
            prof.last_backup_at = Some(chrono::Utc::now().to_rfc3339());
            store.save(&paths.permissions_path())?;
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
pub struct ProfileStorageStats {
    pub db_bytes: u64,
    pub files_bytes: u64,
    pub net_cache_bytes: u64,
    pub backups_bytes: u64,
    pub assets_bytes: u64,
    pub total_bytes: u64,
    pub db_tables: usize,
    pub db_rows: u64,
    pub sqlite_quota_mb: u32,
    pub private_storage_quota_mb: u32,
    pub schema_versions: BTreeMap<String, i64>,
    pub last_backup_at: Option<String>,
}

fn count_sqlite_tables_rows_and_versions(db_dir: &Path) -> (usize, u64, BTreeMap<String, i64>) {
    let Ok(entries) = fs::read_dir(db_dir) else {
        return (0, 0, BTreeMap::new());
    };
    let mut tables = 0usize;
    let mut rows = 0u64;
    let mut versions = BTreeMap::new();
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
        let Ok(conn) = rusqlite::Connection::open_with_flags(
            &p,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        ) else {
            continue;
        };
        if let Ok(ver) = conn.query_row("PRAGMA user_version;", [], |r| r.get::<_, i64>(0)) {
            versions.insert(alias, ver);
        }
        let Ok(mut stmt) = conn.prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        ) else {
            continue;
        };
        let names: Vec<String> = stmt
            .query_map([], |r| r.get(0))
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .collect();
        for name in names {
            tables += 1;
            let escaped = format!("\"{}\"", name.replace('"', "\"\""));
            if let Ok(cnt) = conn.query_row(&format!("SELECT COUNT(*) FROM {escaped}"), [], |r| {
                r.get::<_, i64>(0)
            }) {
                rows = rows.saturating_add(cnt.max(0) as u64);
            }
        }
    }
    (tables, rows, versions)
}

fn dir_tree_bytes(dir: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut total = 0u64;
    for e in entries.flatten() {
        let p = e.path();
        if let Ok(m) = fs::symlink_metadata(&p) {
            if m.is_file() {
                total = total.saturating_add(m.len());
            } else if m.is_dir() {
                total = total.saturating_add(dir_tree_bytes(&p));
            }
        }
    }
    total
}

pub fn compute_profile_storage_stats(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
) -> ProfileStorageStats {
    let db_dir = paths.profile_db_dir(module_id, profile_id);
    let db_bytes = dir_tree_bytes(&db_dir);
    let files_bytes = dir_tree_bytes(&paths.profile_files_dir(module_id, profile_id));
    let net_cache_bytes = dir_tree_bytes(&paths.profile_net_cache_dir(module_id, profile_id));
    let backups_bytes = dir_tree_bytes(&paths.profile_backups_dir(module_id, profile_id));
    let assets_bytes = dir_tree_bytes(&paths.profile_assets_dir(module_id, profile_id));
    let (db_tables, db_rows, schema_versions) = count_sqlite_tables_rows_and_versions(&db_dir);
    let mod_rec = PermissionsStore::load(&paths.permissions_path())
        .ok()
        .and_then(|s| s.modules.get(module_id).cloned());
    let last_backup_at = mod_rec.as_ref().and_then(|m| {
        m.profiles
            .get(profile_id)
            .and_then(|p| p.last_backup_at.clone())
    });
    let sqlite_quota_mb: u32 = mod_rec
        .as_ref()
        .map(|m| {
            m.granted_scopes
                .sqlite
                .values()
                .map(|s| s.max_size_mb)
                .sum::<u32>()
        })
        .unwrap_or(0);

    ProfileStorageStats {
        db_bytes,
        files_bytes,
        net_cache_bytes,
        backups_bytes,
        assets_bytes,
        total_bytes: db_bytes + files_bytes + net_cache_bytes + backups_bytes + assets_bytes,
        db_tables,
        db_rows,
        sqlite_quota_mb,
        private_storage_quota_mb: mod_rec
            .as_ref()
            .and_then(|m| m.granted_scopes.files.as_ref())
            .map(|f| f.private_storage_mb)
            .unwrap_or(0),
        schema_versions,
        last_backup_at,
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ProfileStorageComparison {
    pub profile_id: String,
    pub label: String,
    pub emoji: Option<String>,
    pub db_bytes: u64,
    pub files_bytes: u64,
    pub total_bytes: u64,
    pub db_rows: u64,
}

/// Fase 2 #73: Compares storage usage across all profiles of a module.
pub fn compare_module_profiles_storage(
    paths: &AppPaths,
    module_id: &str,
) -> Vec<ProfileStorageComparison> {
    let Ok(store) = PermissionsStore::load(&paths.permissions_path()) else {
        return Vec::new();
    };
    let Some(rec) = store.modules.get(module_id) else {
        return Vec::new();
    };
    let mut rows: Vec<ProfileStorageComparison> = rec
        .profiles
        .values()
        .map(|p| {
            let st = compute_profile_storage_stats(paths, module_id, &p.profile_id);
            ProfileStorageComparison {
                profile_id: p.profile_id.clone(),
                label: p.label.clone(),
                emoji: p.emoji.clone(),
                db_bytes: st.db_bytes,
                files_bytes: st.files_bytes,
                total_bytes: st.total_bytes,
                db_rows: st.db_rows,
            }
        })
        .collect();
    rows.sort_by_key(|a| std::cmp::Reverse(a.total_bytes));
    rows
}

pub fn clear_profile_net_cache(paths: &AppPaths, module_id: &str, profile_id: &str) -> u64 {
    let dir = paths.profile_net_cache_dir(module_id, profile_id);
    let freed = dir_tree_bytes(&dir);
    if dir.exists() {
        let _ = fs::remove_dir_all(&dir);
    }
    paths.clear_temp_files();
    freed
}

pub fn rename_profile(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    new_label: &str,
) -> HostResult<ProfileRecord> {
    let clean_label = new_label.trim();
    if clean_label.is_empty() || clean_label.len() > 64 {
        return Err(HostError::invalid_params(
            "El nombre del perfil debe tener entre 1 y 64 caracteres.",
        ));
    }
    let mut store = PermissionsStore::load(&paths.permissions_path())?;
    let rec = store.modules.get_mut(module_id).ok_or_else(|| {
        HostError::not_found(format!("La aplicación '{module_id}' no está instalada."))
    })?;
    let prof = rec
        .profiles
        .get_mut(profile_id)
        .ok_or_else(|| HostError::not_found(format!("El perfil '{profile_id}' no existe.")))?;
    prof.label = clean_label.to_string();
    let updated = prof.clone();
    store.save(&paths.permissions_path())?;
    Ok(updated)
}

pub fn duplicate_profile(
    paths: &AppPaths,
    module_id: &str,
    src_profile_id: &str,
    dst_profile_id: &str,
    dst_label: &str,
) -> HostResult<ProfileRecord> {
    duplicate_profile_with_options(
        paths,
        module_id,
        src_profile_id,
        dst_profile_id,
        dst_label,
        false,
    )
}

/// Fase 5 #224: Duplicates a profile, optionally cloning ONLY SQLite schema DDL (zero rows) + settings & templates.
pub fn duplicate_profile_with_options(
    paths: &AppPaths,
    module_id: &str,
    src_profile_id: &str,
    dst_profile_id: &str,
    dst_label: &str,
    schema_only: bool,
) -> HostResult<ProfileRecord> {
    let profile = create_profile(paths, module_id, dst_profile_id, dst_label)?;

    // Copy SQLite DBs either full online backup or empty-schema DDL clone (#224)
    let src_db_dir = paths.profile_db_dir(module_id, src_profile_id);
    let dst_db_dir = paths.profile_db_dir(module_id, dst_profile_id);
    if let Ok(entries) = fs::read_dir(&src_db_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) == Some("db") {
                if let Some(fname) = p.file_name() {
                    let dst_db = dst_db_dir.join(fname);
                    if schema_only {
                        clone_sqlite_schema_only(&p, &dst_db)?;
                    } else {
                        online_backup_file(&p, &dst_db)?;
                    }
                }
            }
        }
    }

    // Copy settings, print_profile, templates (always), and files/assets (when not schema_only, assets always)
    for rel in ["app_settings.json", "print_profile.json"] {
        let src = paths.profile_dir(module_id, src_profile_id).join(rel);
        let dst = paths.profile_dir(module_id, dst_profile_id).join(rel);
        if src.is_file() {
            if let Ok(bytes) = fs::read(&src) {
                let _ = write_file_atomic(&dst, &bytes);
            }
        }
    }
    let subdirs: &[&str] = if schema_only {
        &["assets", "templates"]
    } else {
        &["files", "assets", "templates"]
    };
    for sub in subdirs {
        let src_sub = paths.profile_dir(module_id, src_profile_id).join(sub);
        let dst_sub = paths.profile_dir(module_id, dst_profile_id).join(sub);
        if let Ok(entries) = fs::read_dir(&src_sub) {
            let _ = fs::create_dir_all(&dst_sub);
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() {
                    if let (Some(name), Ok(bytes)) = (p.file_name(), fs::read(&p)) {
                        let _ = write_file_atomic(&dst_sub.join(name), &bytes);
                    }
                }
            }
        }
    }

    // SPEC.md §12.2 #7: Never auto-activate exchange links on cloned profiles.
    let _ = crate::plugins::exchange::ExchangeLinksStore::pause_links_for_profile(
        paths,
        module_id,
        dst_profile_id,
    );

    Ok(profile)
}

fn clone_sqlite_schema_only(src_db: &Path, dst_db: &Path) -> HostResult<()> {
    if let Some(parent) = dst_db.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| HostError::backend("No se pudo crear carpeta db del perfil clonado."))?;
    }
    let src = rusqlite::Connection::open_with_flags(
        src_db,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| HostError::backend("No se pudo abrir la base origen para clonar estructura."))?;
    let user_version: i64 = src
        .query_row("PRAGMA user_version;", [], |r| r.get(0))
        .unwrap_or(0);
    let mut stmt = src
        .prepare(
            "SELECT type, sql FROM sqlite_master
             WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
             ORDER BY CASE type WHEN 'table' THEN 1 WHEN 'index' THEN 2 WHEN 'view' THEN 3 WHEN 'trigger' THEN 4 ELSE 5 END, rowid",
        )
        .map_err(|_| HostError::backend("No se pudo leer el esquema SQLite origen."))?;
    let ddls: Vec<String> = stmt
        .query_map([], |r| r.get::<_, String>(1))
        .map_err(|_| HostError::backend("No se pudo enumerar DDL SQLite."))?
        .flatten()
        .collect();

    let dst = rusqlite::Connection::open(dst_db)
        .map_err(|_| HostError::backend("No se pudo crear la base vacía destino."))?;
    dst.execute_batch("PRAGMA foreign_keys = OFF;")
        .map_err(|_| HostError::backend("Error al preparar base destino."))?;
    for ddl in ddls {
        dst.execute_batch(&format!("{ddl};")).map_err(|e| {
            HostError::backend(format!("No se pudo recrear objeto de esquema SQLite: {e}"))
        })?;
    }
    dst.execute_batch(&format!(
        "PRAGMA user_version = {user_version}; PRAGMA foreign_keys = ON;"
    ))
    .map_err(|_| HostError::backend("No se pudo fijar user_version en base clonada."))?;
    Ok(())
}

/// Fase 5 #225: Builds an auditable JSON inventory of all installed modules, profiles, storage usage and quotas.
pub fn build_profiles_inventory_json(paths: &AppPaths) -> HostResult<serde_json::Value> {
    let store = PermissionsStore::load(&paths.permissions_path())?;
    let mut modules_out = Vec::new();
    let mut grand_total_bytes = 0u64;

    for rec in store.modules.values() {
        let mut profs_out = Vec::new();
        for p in rec.profiles.values() {
            let stats = compute_profile_storage_stats(paths, &rec.module_id, &p.profile_id);
            grand_total_bytes = grand_total_bytes.saturating_add(stats.total_bytes);
            profs_out.push(serde_json::json!({
                "profile_id": p.profile_id,
                "label": p.label,
                "created_at": p.created_at,
                "archived": p.archived,
                "always_offline": p.always_offline,
                "last_backup_at": p.last_backup_at,
                "storage": stats,
            }));
        }
        modules_out.push(serde_json::json!({
            "module_id": rec.module_id,
            "name": rec.name,
            "version": rec.version,
            "installed_at": rec.installed_at,
            "profiles": profs_out,
        }));
    }

    Ok(serde_json::json!({
        "generated_at": chrono::Utc::now().to_rfc3339(),
        "host_version": HOST_VERSION,
        "module_count": modules_out.len(),
        "grand_total_bytes": grand_total_bytes,
        "modules": modules_out,
    }))
}

/// Fase 4 #175: Marks a profile as archived (strictly read-only).
pub fn set_profile_archived(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    archived: bool,
) -> HostResult<ProfileRecord> {
    let mut store = PermissionsStore::load(&paths.permissions_path())?;
    let rec = store.modules.get_mut(module_id).ok_or_else(|| {
        HostError::not_found(format!("La aplicación '{module_id}' no está instalada."))
    })?;
    let prof = rec
        .profiles
        .get_mut(profile_id)
        .ok_or_else(|| HostError::not_found(format!("El perfil '{profile_id}' no existe.")))?;
    prof.archived = archived;
    let updated = prof.clone();
    store.save(&paths.permissions_path())?;
    Ok(updated)
}

/// Fase 4 #190: Marks a profile as always-offline regardless of global toggle.
pub fn set_profile_offline(
    paths: &AppPaths,
    module_id: &str,
    profile_id: &str,
    always_offline: bool,
) -> HostResult<ProfileRecord> {
    let mut store = PermissionsStore::load(&paths.permissions_path())?;
    let rec = store.modules.get_mut(module_id).ok_or_else(|| {
        HostError::not_found(format!("La aplicación '{module_id}' no está instalada."))
    })?;
    let prof = rec
        .profiles
        .get_mut(profile_id)
        .ok_or_else(|| HostError::not_found(format!("El perfil '{profile_id}' no existe.")))?;
    prof.always_offline = always_offline;
    let updated = prof.clone();
    store.save(&paths.permissions_path())?;
    Ok(updated)
}

/// Fase 4 #192: Best-effort free disk space lookup (in bytes) for pre-backup/migration safety warning.
pub fn get_disk_free_bytes(path: &Path) -> Option<u64> {
    let target = if path.exists() {
        path
    } else {
        path.parent().unwrap_or(path)
    };
    #[cfg(unix)]
    {
        let out = std::process::Command::new("df")
            .arg("-kP")
            .arg(target)
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        let line = text.lines().nth(1)?;
        let cols: Vec<&str> = line.split_whitespace().collect();
        let kb: u64 = cols.get(3)?.parse().ok()?;
        Some(kb.saturating_mul(1024))
    }
    #[cfg(not(unix))]
    {
        let _ = target;
        None
    }
}

/// Fase 4 #193: Cleans orphaned temporary files older than `max_age_secs` inside `temp/files/`.
pub fn cleanup_stale_temp_files(paths: &AppPaths, max_age_secs: u64) -> usize {
    let dir = paths.temp_files_dir();
    let Ok(entries) = fs::read_dir(&dir) else {
        return 0;
    };
    let cutoff = std::time::Duration::from_secs(max_age_secs);
    let now = std::time::SystemTime::now();
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let p = entry.path();
        let is_old = fs::metadata(&p)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| now.duration_since(t).ok())
            .is_some_and(|age| age >= cutoff);
        if is_old {
            let ok = if p.is_dir() {
                fs::remove_dir_all(&p).is_ok()
            } else {
                fs::remove_file(&p).is_ok()
            };
            if ok {
                removed += 1;
            }
        }
    }
    removed
}

pub fn delete_profile(paths: &AppPaths, module_id: &str, profile_id: &str) -> HostResult<()> {
    if profile_id == DEFAULT_PROFILE_ID {
        return Err(HostError::permission_denied(
            "No se puede eliminar el perfil 'default' (Principal).",
        ));
    }
    let mut store = PermissionsStore::load(&paths.permissions_path())?;
    let rec = store.modules.get_mut(module_id).ok_or_else(|| {
        HostError::not_found(format!("La aplicación '{module_id}' no está instalada."))
    })?;
    rec.profiles.remove(profile_id);
    store.save(&paths.permissions_path())?;

    let dir = paths.profile_dir(module_id, profile_id);
    if dir.exists() {
        fs::remove_dir_all(&dir)
            .map_err(|_| HostError::backend("No se pudo eliminar el directorio del perfil."))?;
    }
    // SPEC.md §12.2 #7: Remove all exchange links involving the deleted profile immediately.
    let _ = crate::plugins::exchange::ExchangeLinksStore::remove_links_for_profile(
        paths, module_id, profile_id,
    );
    Ok(())
}

/// Fase 9 #404: Computes total disk usage (in bytes) per installed module across package + profiles.
pub fn compute_all_modules_disk_usage(paths: &AppPaths) -> BTreeMap<String, u64> {
    let mut out = BTreeMap::new();
    let Ok(store) = PermissionsStore::load(&paths.permissions_path()) else {
        return out;
    };
    for mod_id in store.modules.keys() {
        let bytes = dir_tree_bytes(&paths.module_root(mod_id));
        out.insert(mod_id.clone(), bytes);
    }
    out
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct OrphanCleanupReport {
    pub removed_profiles: usize,
    pub freed_bytes: u64,
    pub details: Vec<String>,
}

/// Fase 9 #425: Scans `modules/<id>/profiles/` and removes orphaned profile directories
/// (and their `.db` files) that are no longer registered in `permissions.json`.
pub fn cleanup_orphan_profile_dirs(paths: &AppPaths) -> HostResult<OrphanCleanupReport> {
    let store = PermissionsStore::load(&paths.permissions_path())?;
    let mut report = OrphanCleanupReport::default();
    let modules_root = paths.modules_dir();
    if !modules_root.is_dir() {
        return Ok(report);
    }
    for (mod_id, rec) in &store.modules {
        let profs_root = paths.module_root(mod_id).join("profiles");
        let Ok(entries) = fs::read_dir(&profs_root) else {
            continue;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_dir() {
                continue;
            }
            let Some(pid) = p.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if pid == DEFAULT_PROFILE_ID || rec.profiles.contains_key(pid) {
                continue;
            }
            let sz = dir_tree_bytes(&p);
            if fs::remove_dir_all(&p).is_ok() {
                report.removed_profiles += 1;
                report.freed_bytes += sz;
                report.details.push(format!("{mod_id}/{pid} ({sz} B)"));
            }
        }
    }
    Ok(report)
}

/// Fase 9 #445: Validates saved `WindowState` against connected monitors `(x, y, width, height)`.
/// If the saved origin is outside every connected monitor (e.g. disconnected external display),
/// relocates the window cleanly onto the primary monitor.
pub fn clamp_window_state_to_monitors(
    ws: &WindowState,
    monitors: &[(i32, i32, u32, u32)],
) -> WindowState {
    if monitors.is_empty() {
        return ws.clone();
    }
    let primary = monitors[0];
    let width = ws.width.clamp(800, primary.2.max(800));
    let height = ws.height.clamp(560, primary.3.max(560));

    let (Some(wx), Some(wy)) = (ws.x, ws.y) else {
        return WindowState {
            width,
            height,
            x: None,
            y: None,
        };
    };

    // Check if the window titlebar region intersects any connected monitor
    let visible = monitors.iter().any(|&(mx, my, mw, mh)| {
        let right = mx.saturating_add(mw as i32);
        let bottom = my.saturating_add(mh as i32);
        wx >= mx.saturating_sub((width as i32) / 2)
            && wx <= right.saturating_sub(120)
            && wy >= my
            && wy <= bottom.saturating_sub(80)
    });

    if visible {
        WindowState {
            width,
            height,
            x: Some(wx),
            y: Some(wy),
        }
    } else {
        // Relocate centered on the primary monitor
        let nx = primary.0 + ((primary.2.saturating_sub(width)) / 2) as i32;
        let ny = primary.1 + ((primary.3.saturating_sub(height)) / 2) as i32;
        WindowState {
            width,
            height,
            x: Some(nx),
            y: Some(ny),
        }
    }
}

/// Fase 10 #455: Validates a local `theme.json` strictly allowing only CSS hex color overrides
/// for approved shell tokens (no arbitrary CSS, URLs, or expressions).
pub fn validate_custom_theme_json(raw: &str) -> HostResult<BTreeMap<String, String>> {
    const ALLOWED_KEYS: &[&str] = &[
        "--bg",
        "--surface",
        "--border",
        "--text",
        "--muted",
        "--primary",
        "--primary-hover",
        "--danger",
    ];
    let v: serde_json::Value = serde_json::from_str(raw)
        .map_err(|_| HostError::invalid_params("theme.json no es un JSON válido."))?;
    let obj = v
        .as_object()
        .ok_or_else(|| HostError::invalid_params("theme.json debe ser un objeto JSON."))?;
    let mut out = BTreeMap::new();
    for (k, val) in obj {
        let key_norm = if k.starts_with("--") {
            k.clone()
        } else {
            format!("--{k}")
        };
        if !ALLOWED_KEYS.contains(&key_norm.as_str()) {
            continue;
        }
        let Some(s) = val.as_str() else {
            return Err(HostError::invalid_params(format!(
                "El color '{k}' en theme.json debe ser una cadena hex (#RRGGBB)."
            )));
        };
        let trimmed = s.trim();
        let bytes = trimmed.as_bytes();
        let valid_hex = (bytes.len() == 4 || bytes.len() == 7)
            && bytes[0] == b'#'
            && bytes[1..].iter().all(|b| b.is_ascii_hexdigit());
        if !valid_hex {
            return Err(HostError::invalid_params(format!(
                "Color inválido '{trimmed}' para '{k}' (usá formato #RGB o #RRGGBB)."
            )));
        }
        out.insert(key_norm, trimmed.to_string());
    }
    if out.is_empty() {
        return Err(HostError::invalid_params(
            "theme.json no contiene colores válidos (--bg, --surface, --text, --primary, etc.).",
        ));
    }
    Ok(out)
}

/// Fase 10 #453: Exports a shareable personal catalog of installed apps & versions (no local data/paths).
pub fn export_personal_apps_catalog(paths: &AppPaths) -> HostResult<serde_json::Value> {
    let store = PermissionsStore::load(&paths.permissions_path())?;
    let apps: Vec<serde_json::Value> = store
        .modules
        .values()
        .map(|m| {
            serde_json::json!({
                "module_id": m.module_id,
                "name": m.name,
                "version": m.version,
                "category": m.category,
                "summary": m.summary,
                "ui_mode": m.ui_mode,
            })
        })
        .collect();
    Ok(serde_json::json!({
        "schema": "paltaforma.personal-catalog/v1",
        "exported_at": chrono::Utc::now().to_rfc3339(),
        "host_version": HOST_VERSION,
        "count": apps.len(),
        "apps": apps,
    }))
}

/// Fase 10 #491: Detects Portable Mode when `paltaforma.portable` exists next to the executable
/// (or inside `exe_dir`), returning `(data_dir, is_portable)`.
pub fn resolve_portable_data_dir(default_dir: PathBuf, exe_dir: Option<&Path>) -> (PathBuf, bool) {
    if let Some(dir) = exe_dir {
        if dir.join("paltaforma.portable").exists() {
            return (dir.join("paltaforma-data"), true);
        }
    }
    (default_dir, false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn persists_favorites_recents_theme_density_font_scale_and_window_state() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("settings.json");

        let mut s = GlobalSettings {
            theme: "dark".into(),
            density: "compact".into(),
            font_scale: 180, // clamped to 125
            window_state: Some(WindowState {
                width: 1280,
                height: 800,
                x: Some(100),
                y: Some(80),
            }),
            ..Default::default()
        };
        assert!(s.toggle_favorite("org.a"));
        assert!(s.toggle_favorite("org.b"));
        assert!(!s.toggle_favorite("org.a"));
        assert_eq!(s.favorite_modules, vec!["org.b".to_string()]);

        for i in 0..7 {
            s.record_recent(&format!("org.app{i}"), "default");
        }
        // Re-opening org.app3 moves it to front without duplicates, capped at 5
        s.record_recent("org.app3", "default");
        assert_eq!(s.recent_sessions.len(), 5);
        assert_eq!(s.recent_sessions[0].module_id, "org.app3");

        s.save(&path).unwrap();
        let loaded = GlobalSettings::load_or_default(&path);
        assert_eq!(loaded.theme, "dark");
        assert_eq!(loaded.density, "compact");
        assert_eq!(loaded.font_scale, 125);
        assert_eq!(loaded.favorite_modules, vec!["org.b".to_string()]);
        assert_eq!(loaded.recent_sessions.len(), 5);
        assert_eq!(loaded.window_state.unwrap().width, 1280);
    }

    #[test]
    fn fase5_clones_profile_schema_only_and_exports_inventory_json() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();
        let mod_id = "org.test.schema";

        let mut store = PermissionsStore::default();
        store.modules.insert(
            mod_id.into(),
            InstalledModuleRecord {
                module_id: mod_id.into(),
                name: "SchemaApp".into(),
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
                installed_at: "2026-12-24T00:00:00Z".into(),
                granted_scopes: GrantedScopes::default(),
                exchange_feeds: Default::default(),
            },
        );
        store.save(&paths.permissions_path()).unwrap();

        let src_db = paths
            .profile_db_dir(mod_id, DEFAULT_PROFILE_ID)
            .join("principal.db");
        fs::create_dir_all(src_db.parent().unwrap()).unwrap();
        {
            let c = rusqlite::Connection::open(&src_db).unwrap();
            c.execute_batch(
                "CREATE TABLE gastos (id INT, monto REAL);
                 INSERT INTO gastos VALUES (1, 100.0), (2, 250.0);
                 PRAGMA user_version = 3;",
            )
            .unwrap();
        }
        let tpl_dir = paths.profile_templates_dir(mod_id, DEFAULT_PROFILE_ID);
        fs::create_dir_all(&tpl_dir).unwrap();
        fs::write(tpl_dir.join("acta.typ"), "= Acta").unwrap();

        // #224: Schema-only clone preserves DDL, user_version & templates with 0 rows
        duplicate_profile_with_options(
            &paths,
            mod_id,
            DEFAULT_PROFILE_ID,
            "anio-2027",
            "Año 2027",
            true,
        )
        .unwrap();
        let dst_db = paths
            .profile_db_dir(mod_id, "anio-2027")
            .join("principal.db");
        let dc = rusqlite::Connection::open(&dst_db).unwrap();
        let ver: i64 = dc
            .query_row("PRAGMA user_version;", [], |r| r.get(0))
            .unwrap();
        let cnt: i64 = dc
            .query_row("SELECT COUNT(*) FROM gastos;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ver, 3);
        assert_eq!(cnt, 0);
        assert!(paths
            .profile_templates_dir(mod_id, "anio-2027")
            .join("acta.typ")
            .is_file());

        // #225: Auditable profiles inventory JSON
        let inv = build_profiles_inventory_json(&paths).unwrap();
        assert_eq!(inv["module_count"], 1);
        assert_eq!(inv["modules"][0]["profiles"].as_array().unwrap().len(), 2);

        // #273 / #274 / #287 / #294 / #295: Fase 6 GlobalSettings sanitize & schedule predicate
        let mut gs = GlobalSettings {
            auto_backup_dir: Some("/tmp/respaldos".into()),
            auto_backup_retention: 99,
            auto_backup_schedule_enabled: true,
            auto_backup_weekday: 0,
            auto_backup_hour: 0,
            line_height_scale: "relaxed".into(),
            font_family: "readable".into(),
            ..GlobalSettings::default()
        };
        gs.app_net_timeout_secs
            .insert("org.ejemplo.app".into(), 120);
        gs.sanitize();
        assert_eq!(gs.auto_backup_retention, 30);
        assert_eq!(gs.app_net_timeout_secs["org.ejemplo.app"], 60);
        let now = chrono::Local::now();
        use chrono::Datelike;
        gs.auto_backup_weekday = now.weekday().num_days_from_sunday() as u8;
        assert!(gs.should_run_scheduled_backup(now));
        gs.auto_backup_last_scheduled_date = Some(now.format("%Y-%m-%d").to_string());
        assert!(!gs.should_run_scheduled_backup(now));
    }

    #[test]
    fn fase9_settings_recovery_portable_disk_usage_orphans_and_multimonitor() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(dir.path().to_path_buf());
        paths.ensure_base_dirs().unwrap();

        // #443: Corrupt settings.json is backed up to .json.bak and regenerated
        let sp = paths.settings_path();
        fs::write(&sp, "{not valid json!!!").unwrap();
        let (recovered, was_corrupt) = GlobalSettings::load_with_recovery(&sp);
        assert!(was_corrupt);
        assert_eq!(recovered.locale, "es-AR");
        assert!(sp.with_extension("json.bak").is_file());

        // #403: Portable export omits local paths & imports cleanly
        let gs = GlobalSettings {
            theme: "sepia".into(),
            auto_backup_dir: Some("/secret/local/path".into()),
            ..GlobalSettings::default()
        };
        let exported = gs.to_portable_sanitized();
        assert!(exported.get("auto_backup_dir").is_none());
        let mut gs2 = GlobalSettings {
            auto_backup_dir: Some("/keep/mine".into()),
            ..GlobalSettings::default()
        };
        gs2.merge_portable_import(&exported).unwrap();
        assert_eq!(gs2.theme, "sepia");
        assert_eq!(gs2.auto_backup_dir.as_deref(), Some("/keep/mine"));

        // #404 & #425: Module disk usage + orphan profile directory cleanup
        let mod_id = "org.ejemplo.f9";
        let mut store = PermissionsStore::default();
        store.modules.insert(
            mod_id.to_string(),
            InstalledModuleRecord {
                module_id: mod_id.to_string(),
                name: "F9".to_string(),
                summary: String::new(),
                category: Some("General".to_string()),
                keywords: Vec::new(),
                version: "1.0.0".to_string(),
                entry: "main.py".to_string(),
                ui_mode: "declarative".to_string(),
                iframe_entry: None,
                icon: None,
                dependencies: Vec::new(),
                supports_profiles: true,
                profiles: default_profiles_map(),
                installed_at: "2026-01-01T00:00:00Z".to_string(),
                granted_scopes: GrantedScopes::default(),
                exchange_feeds: Default::default(),
            },
        );
        store.save(&paths.permissions_path()).unwrap();

        let live_db = paths
            .profile_db_dir(mod_id, DEFAULT_PROFILE_ID)
            .join("main.db");
        fs::create_dir_all(live_db.parent().unwrap()).unwrap();
        fs::write(&live_db, vec![1u8; 2048]).unwrap();

        let orphan_db = paths
            .profile_db_dir(mod_id, "viejo_borrado")
            .join("orphan.db");
        fs::create_dir_all(orphan_db.parent().unwrap()).unwrap();
        fs::write(&orphan_db, vec![2u8; 4096]).unwrap();

        let usage = compute_all_modules_disk_usage(&paths);
        assert!(usage.get(mod_id).copied().unwrap_or(0) >= 6144);

        let cleaned = cleanup_orphan_profile_dirs(&paths).unwrap();
        assert_eq!(cleaned.removed_profiles, 1);
        assert!(cleaned.freed_bytes >= 4096);
        assert!(!paths.profile_dir(mod_id, "viejo_borrado").exists());
        assert!(live_db.is_file());

        // #445: Multi-monitor window state validation clamps disconnected secondary monitor
        let monitors = vec![(0, 0, 1920, 1080)];
        let offscreen = WindowState {
            width: 1200,
            height: 800,
            x: Some(2500),
            y: Some(200),
        };
        let clamped = clamp_window_state_to_monitors(&offscreen, &monitors);
        assert!(clamped.x.unwrap() >= 0 && clamped.x.unwrap() < 1920);
        assert_eq!(clamped.width, 1200);

        // Fase 10 #455, #453, #491: Validated theme.json, personal catalog & portable mode detection
        let theme_ok = validate_custom_theme_json(
            r##"{"--primary":"#1d4ed8","bg":"#ffffff","ignored":"bad"}"##,
        )
        .unwrap();
        assert_eq!(theme_ok["--primary"], "#1d4ed8");
        assert_eq!(theme_ok["--bg"], "#ffffff");
        assert!(validate_custom_theme_json(r##"{"--bg":"url(javascript:alert(1))"}"##).is_err());

        let cat = export_personal_apps_catalog(&paths).unwrap();
        assert_eq!(cat["count"], 1);

        let port_dir = dir.path().join("pendrive");
        fs::create_dir_all(&port_dir).unwrap();
        fs::write(port_dir.join("paltaforma.portable"), b"1").unwrap();
        let (resolved, is_port) =
            resolve_portable_data_dir(dir.path().join("std"), Some(&port_dir));
        assert!(is_port);
        assert_eq!(resolved, port_dir.join("paltaforma-data"));
    }
}
