/**
 * Single TypeScript source of truth for Tauri IPC DTO contracts shared between
 * the Rust host (`src-tauri/src/*.rs`) and the shell UI (`src/main.ts`).
 *
 * Verified statically against Rust `serde` structs by `src/__tests__/ipc-contract.test.ts`.
 */

import type { RowStyleRule, TableColumnSpec } from "./controls/visualization";
import type { CurrencyCode, RegionalNumberLocale } from "./i18n";

export interface ProfileRecord {
  profile_id: string;
  label: string;
  created_at: string;
  color?: string | null;
  emoji?: string | null;
  notes?: string | null;
  last_backup_at?: string | null;
  archived?: boolean;
  always_offline?: boolean;
}

export interface AuthProfileConfig {
  host: string;
  header: string;
  scheme?: string;
  label?: string;
}

export interface RecentSession {
  module_id: string;
  profile_id: string;
  opened_at: string;
}

export interface GlobalSettings {
  theme: "system" | "light" | "dark" | "sepia";
  locale: string;
  default_paper: string;
  idle_suspend_minutes: number;
  max_warm_workers: number;
  density: "comfortable" | "compact" | "touch";
  font_scale: number;
  favorite_modules: string[];
  recent_sessions: RecentSession[];
  minimize_to_tray: boolean;
  backup_reminder_days: number;
  auto_backup_dir?: string | null;
  auto_backup_interval_days: number;
  offline_mode: boolean;
  prewarm_worker: boolean;
  bootstrap_mirror_url?: string | null;
  launcher_view_mode?: "grid" | "list";
  open_last_app_on_start?: boolean;
  high_contrast?: boolean;
  pinned_initial_views?: Record<string, string>;
  app_collections?: Record<string, string[]>;
  app_notes?: Record<string, string>;
  custom_shortcuts?: Record<string, string>;
  screen_lock_minutes?: number;
  dismissed_notices?: string[];
  trusted_deeplink_actions?: string[];
  auto_backup_encrypt?: boolean;
  credential_updated_at?: Record<string, string>;
  offline_modules?: string[];
  low_memory_mode?: boolean;
  // Fase 6 QoL (#255, #260, #273, #274, #287, #294, #295)
  launcher_sort?: "recent" | "most_used" | "alpha" | "disk_size";
  launch_counts?: Record<string, number>;
  do_not_disturb?: boolean;
  auto_backup_retention?: number;
  auto_backup_schedule_enabled?: boolean;
  auto_backup_weekday?: number;
  auto_backup_hour?: number;
  auto_backup_last_scheduled_date?: string | null;
  app_net_timeout_secs?: Record<string, number>;
  line_height_scale?: "normal" | "relaxed";
  font_family?: "sans" | "mono" | "readable";
  // Fase 7 QoL (#304, #336, #340)
  accent_theme?: "palta" | "azul" | "grafito" | "terracota";
  trusted_mirrors?: string[];
  airgapped_registry_readonly?: boolean;
  // Fase 8 QoL (#351, #352, #354, #358, #387, #389, #392, #394)
  number_format_locale?: RegionalNumberLocale;
  currency_code?: CurrencyCode;
  week_starts_on?: 0 | 1;
  vim_navigation?: boolean;
  strict_privacy_confirm?: boolean;
  toast_duration_mode?: "4s" | "8s" | "manual";
  muted_toast_categories?: string[];
  credential_notes?: Record<string, { note: string; expires_at?: string | null }>;
  // Fase 9 QoL (#404, #412, #436, #442)
  persist_encrypted_drafts?: boolean;
  persist_net_audit_7d?: boolean;
  stability_telemetry?: Record<
    string,
    { crashes: number; timeouts: number; last_incident_at?: string | null }
  >;
  // Fase 10 QoL (#451, #452, #455, #456, #473, #486, #492)
  sidebar_open?: boolean;
  last_seen_host_version?: string | null;
  onboarding_completed?: boolean;
  custom_theme_vars?: Record<string, string>;
  user_macros?: Array<{ id: string; name: string; steps: string[] }>;
  registry_subscriptions?: Array<{ label: string; url: string; pubkey: string }>;
  last_monthly_integrity_check?: string | null;
}

export interface ProfileStorageStats {
  db_bytes: number;
  files_bytes: number;
  net_cache_bytes: number;
  backups_bytes: number;
  assets_bytes: number;
  total_bytes: number;
  db_tables: number;
  db_rows: number;
  sqlite_quota_mb: number;
  private_storage_quota_mb?: number;
  schema_versions?: Record<string, number>;
}

export interface ProfileStorageComparison {
  profile_id: string;
  label: string;
  emoji?: string | null;
  db_bytes: number;
  files_bytes: number;
  total_bytes: number;
  db_rows: number;
}

export interface HostNetStats {
  host: string;
  requests: number;
  cache_hits: number;
  cache_hit_rate_pct: number;
  total_bytes: number;
  errors: number;
}

export interface BackupInspection {
  encrypted: boolean;
  unlocked: boolean;
  integrity_ok: boolean;
  module_id?: string | null;
  profile_id?: string | null;
  module_version?: string | null;
  host_version?: string | null;
  created_at?: string | null;
  comment?: string | null;
  newer_module_version_warning?: boolean;
  schema_versions: Record<string, number>;
  db_files: string[];
  db_row_counts?: Record<string, number>;
  live_db_row_counts?: Record<string, number>;
  has_templates?: boolean;
  has_files?: boolean;
  has_settings?: boolean;
  file_count: number;
  total_bytes: number;
  matches_module: boolean;
}

export interface DbBackupEntry {
  file_name: string;
  db_alias: string;
  reason?: string;
  size_bytes: number;
  modified_at: string;
}

export interface PersistentFolderRecord {
  folder_id: string;
  display_name: string;
  read_only: boolean;
  granted_at: string;
  exists?: boolean;
}

export interface PrivateFileInfo {
  key: string;
  size_bytes: number;
  modified_at: string;
}

export interface SidecarRegistryEntry {
  name: string;
  executable: string;
  args: string[];
  sha256: string;
  trust_level: "sandboxed" | "trusted_signed";
  description: string;
}

export interface RegistryIndex {
  schema_version: number;
  published_at: string;
  modules: Array<{
    module_id: string;
    name: string;
    summary: string;
    version: string;
    category?: string;
    min_host_version: string;
    download_url: string;
    sha256: string;
    size_bytes: number;
  }>;
}

export interface InstalledModule {
  module_id: string;
  name: string;
  summary: string;
  category?: string;
  keywords: string[];
  version: string;
  entry: string;
  icon?: string | null;
  ui_mode?: string;
  iframe_entry?: string | null;
  supports_profiles?: boolean;
  profiles?: Record<string, ProfileRecord>;
  granted_scopes: {
    sqlite: Record<string, unknown>;
    typst?: {
      enabled: boolean;
      allowed_templates?: string[];
      allowed_standards?: string[];
      allowed_packages?: string[];
      allow_custom_templates?: boolean;
    };
    net?: {
      allowed_hosts: string[];
      allow_user_urls?: boolean;
      approved_user_hosts?: string[];
      allowed_local_hosts?: string[];
      auth_profiles?: Record<string, AuthProfileConfig>;
    };
    files?: { read_extensions: string[]; private_storage_mb?: number };
    folders?: { max_folders: number; read_only: boolean };
    sidecar?: { allowed_sidecars: string[] };
    exchange?: { consumes: string[]; max_links: number };
  };
  exchange_feeds?: Record<
    string,
    { schema: string; columns: string[]; description?: string | null }
  >;
}

export interface ExchangeProviderCandidate {
  source_module_id: string;
  source_module_name: string;
  source_profile_id: string;
  source_profile_label: string;
  feed_id: string;
  schema: string;
  columns: string[];
  description?: string | null;
  cross_profile: boolean;
  local_to_net_risk: boolean;
  target_net_hosts: string[];
}

export interface ExchangeLinkSummary {
  link_id: string;
  source_module_id: string;
  source_module_name: string;
  source_profile_id: string;
  source_profile_label: string;
  feed_id: string;
  schema: string;
  columns: string[];
  target_module_id: string;
  target_module_name: string;
  target_profile_id: string;
  target_profile_label: string;
  status: "active" | "paused";
  cross_profile: boolean;
  local_to_net_risk: boolean;
  local_to_net_acknowledged: boolean;
  created_at: string;
}

export interface ExchangeAuditEntry {
  timestamp: string;
  link_id: string;
  source_label: string;
  target_label: string;
  schema: string;
  row_count: number;
  duration_ms: number;
  outcome: string;
}

export interface ParsedDeepLink {
  module_id: string;
  profile_id: string;
  tab?: string | null;
  action?: string | null;
  safe_mode?: boolean;
  params: Record<string, string>;
  raw_uri: string;
  tainted: boolean;
}

export interface TypstTemplateInfo {
  id: string;
  name: string;
  builtin: boolean;
  size_bytes: number;
}

export interface PrintPreset {
  name: string;
  paper: string;
  pdf_standard: string;
  include_branding: boolean;
  watermark: string | null;
}

export interface PrintProfile {
  organization: string;
  subtitle: string;
  footer: string;
  paper: string;
  logo_slot: string | null;
  include_branding: boolean;
  watermark?: string | null;
  pdf_standard?: string;
  last_preset?: string | null;
  presets?: PrintPreset[];
  font_family?: "sans" | "serif" | "mono";
  font_size_pt?: number;
  line_spacing?: number;
  heading_scale?: number;
  accent_color?: string | null;
  watermark_opacity?: number;
  show_page_numbers?: boolean;
  signature_slot?: string | null;
  header_left?: string;
  header_center?: string;
  header_right?: string;
  footer_left?: string;
  footer_center?: string;
  footer_right?: string;
  header_divider?: boolean;
  footer_divider?: boolean;
  fit_to_page_width?: boolean;
  // Fase 10 QoL (#476, #478)
  logo_align?: "left" | "center" | "right";
  logo_height_mm?: number;
  named_brandings?: Record<
    string,
    {
      organization: string;
      subtitle: string;
      footer: string;
      accent_color?: string | null;
      logo_align?: "left" | "center" | "right";
      logo_height_mm?: number;
    }
  >;
}

export interface VerifiedTypstPackageStatus {
  spec: string;
  file_count: number;
  verified: boolean;
}

export interface NetAuditEntry {
  timestamp: string;
  module_id: string;
  profile_id: string;
  method: string;
  host: string;
  status: number | null;
  from_cache: boolean;
  cache_age_secs?: number | null;
  cache_max_age_secs?: number | null;
  cache_stale?: boolean | null;
  bytes: number;
  error_code: string | null;
  redirect_count?: number;
  final_host?: string | null;
  injected_auth_header?: string | null;
  sanitized_headers?: string[];
}

export interface BootstrapStatus {
  ready: boolean;
  pyodide_version: string;
  total_artifacts: number;
  missing_artifacts: string[];
  total_bytes: number;
}

export interface InstallInspection {
  module_id: string;
  name: string;
  summary: string;
  version: string;
  is_upgrade: boolean;
  previous_version?: string;
  requires_reconsent: boolean;
  unsigned_local_warning: boolean;
  permissions_summary: string[];
  high_impact_permissions?: string[];
  added_permissions?: string[];
  removed_permissions?: string[];
  added_net_hosts?: string[];
  removed_net_hosts?: string[];
  // Fase 10 #488: Minisig verification badge on local .palta install
  signature_verified?: boolean;
  signature_signer?: string | null;
}

export interface ActivePrintJob {
  template: string;
  data: unknown;
  suggested_name: string;
  title: string;
  startPage: number;
  totalPages: number;
}

export interface DeclarativeHeaderAction {
  label: string;
  action: string;
}

export interface DeclarativePaletteAction {
  action: string;
  label: string;
  token?: string;
  keywords?: string[];
  payload?: Record<string, unknown>;
}

export interface DeclarativeViewSpec {
  id: string;
  title?: string;
  type: string;
  badge?: number | string | null;
  action?: string;
  data_action?: string;
  move_action?: string;
  select_action?: string;
  submit_label?: string;
  input_schema?: Record<string, unknown>;
  header_actions?: DeclarativeHeaderAction[];
  row_actions?: Array<{ label: string; action: string; confirm?: string }>;
  bulk_actions?: Array<{ label: string; action: string; confirm?: string }>;
  content?: string;
  data?: Record<string, unknown>;
  columns?: unknown[];
  cards?: unknown[];
  events?: unknown[];
  initial_month?: string;
  [key: string]: unknown;
}

export interface DeclarativeSchema {
  views: DeclarativeViewSpec[];
  palette_actions?: DeclarativePaletteAction[];
}

export interface DeclarativeActionResult {
  type?: string;
  level?: string;
  message?: string;
  notice?: string;
  undo_action?: string;
  undo_label?: string;
  undo_payload?: Record<string, unknown>;
  refresh_views?: string[];
  template?: string;
  data?: Record<string, unknown>;
  suggested_name?: string;
  options?: { title?: string; [key: string]: unknown };
  columns?: TableColumnSpec[];
  rows?: Array<Array<string | number | boolean | null>>;
  row_style?: RowStyleRule[];
  badge_map?: Record<string, "positive" | "warning" | "danger" | "neutral">;
  row_actions?: Array<{ label: string; action: string; confirm?: string }>;
  bulk_actions?: Array<{ label: string; action: string; confirm?: string }>;
  has_more?: boolean;
  content?: string;
  suggestions?: Array<string | { value: string; label?: string }>;
  items?: Array<string | { value: string; label?: string }>;
  events?: unknown[];
  year?: number;
  month?: number | string;
  [key: string]: unknown;
}

/** Extracts a safe display message from an unknown thrown value without `any` escapes. */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object" && "message" in err) {
    const m = (err as { message?: unknown }).message;
    if (typeof m === "string" && m.length > 0) return m;
  }
  return String(err);
}

/** Checks whether an unknown error carries `recoverable === true`. */
export function isRecoverableError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === "object" &&
      "recoverable" in err &&
      (err as { recoverable?: unknown }).recoverable === true
  );
}
