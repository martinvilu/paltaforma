import "./styles.css";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  createWorkerProxyManager,
  resolveRuntimeBaseUrl,
  type CapabilityResponse,
  type LaunchInfo,
} from "./proxy";
import {
  formatBytes,
  renderCalendarView,
  renderDeclarativeForm,
  renderKanbanBoard,
  renderSearchableMarkdown,
  renderSortableTable,
  renderVisualizationBlock,
  type PickedFilePayload,
} from "./declarative";
import {
  createMessageHistory,
  renderHistoryList,
  type HistoryFilterOptions,
  type MessageLevel,
} from "./history";
import {
  applyI18nToDocument,
  formatRelativeTimeLocalized,
  normalizeUiLocale,
  setRegionalFormatConfig,
  type CurrencyCode,
  type RegionalNumberLocale,
} from "./i18n";
import { createSafeSvgPreviewHost, type PreviewPage, type PreviewZoom } from "./print-preview";
import {
  bindCommandPalette,
  createPaletteUsageTracker,
  matchesFuzzyTypo,
  type PaletteCommand,
} from "./command-palette";
import { mountSandboxedIframe } from "./sandbox-iframe";
import { evaluatePasswordStrength, generateSpanishPassphrase } from "./password-strength";
import type { CsvPreviewData } from "./controls/inputs";
import { setEncryptedSessionDraftsEnabled } from "./controls";

interface ProfileRecord {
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

interface AuthProfileConfig {
  host: string;
  header: string;
  scheme?: string;
  label?: string;
}

interface RecentSession {
  module_id: string;
  profile_id: string;
  opened_at: string;
}

interface GlobalSettings {
  theme: "system" | "light" | "dark" | "sepia";
  locale: string;
  default_paper: string;
  idle_suspend_minutes: number;
  max_warm_workers: number;
  density: "comfortable" | "compact";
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

interface ProfileStorageStats {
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

interface ProfileStorageComparison {
  profile_id: string;
  label: string;
  emoji?: string | null;
  db_bytes: number;
  files_bytes: number;
  total_bytes: number;
  db_rows: number;
}

interface HostNetStats {
  host: string;
  requests: number;
  cache_hits: number;
  cache_hit_rate_pct: number;
  total_bytes: number;
  errors: number;
}

interface BackupInspection {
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

interface DbBackupEntry {
  file_name: string;
  db_alias: string;
  reason?: string;
  size_bytes: number;
  modified_at: string;
}

interface PersistentFolderRecord {
  folder_id: string;
  display_name: string;
  read_only: boolean;
  granted_at: string;
  exists?: boolean;
}

interface PrivateFileInfo {
  key: string;
  size_bytes: number;
  modified_at: string;
}

interface SidecarRegistryEntry {
  name: string;
  executable: string;
  args: string[];
  sha256: string;
  trust_level: "sandboxed" | "trusted_signed";
  description: string;
}

interface RegistryIndex {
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

interface InstalledModule {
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
    files?: { read_extensions: string[] };
    folders?: { max_folders: number; read_only: boolean };
    sidecar?: { allowed_sidecars: string[] };
    exchange?: { consumes: string[]; max_links: number };
  };
  exchange_feeds?: Record<string, { schema: string; columns: string[]; description?: string | null }>;
}

interface ExchangeProviderCandidate {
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

interface ExchangeLinkSummary {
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

interface ExchangeAuditEntry {
  timestamp: string;
  link_id: string;
  source_label: string;
  target_label: string;
  schema: string;
  row_count: number;
  duration_ms: number;
  outcome: string;
}

interface ParsedDeepLink {
  module_id: string;
  profile_id: string;
  tab?: string | null;
  action?: string | null;
  safe_mode?: boolean;
  params: Record<string, string>;
  raw_uri: string;
  tainted: boolean;
}

interface TypstTemplateInfo {
  id: string;
  name: string;
  builtin: boolean;
  size_bytes: number;
}

interface PrintPreset {
  name: string;
  paper: string;
  pdf_standard: string;
  include_branding: boolean;
  watermark: string | null;
}

interface PrintProfile {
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

interface VerifiedTypstPackageStatus {
  spec: string;
  file_count: number;
  verified: boolean;
}

interface NetAuditEntry {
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

interface BootstrapStatus {
  ready: boolean;
  pyodide_version: string;
  total_artifacts: number;
  missing_artifacts: string[];
  total_bytes: number;
}

interface InstallInspection {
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

interface ActivePrintJob {
  template: string;
  data: unknown;
  suggested_name: string;
  title: string;
  startPage: number;
  totalPages: number;
}

const elLauncherView = document.getElementById("launcher-view") as HTMLElement;
const elAppView = document.getElementById("app-view") as HTMLElement;
const elLauncherGrid = document.getElementById("launcher-grid") as HTMLElement;
const elRecentSection = document.getElementById("recent-section") as HTMLElement;
const elRecentList = document.getElementById("recent-list") as HTMLElement;
const elCategoryChips = document.getElementById("category-chips") as HTMLElement;
const elSearch = document.getElementById("launcher-search") as HTMLInputElement;
const elBrandIcon = document.getElementById("brand-icon") as HTMLImageElement;
const elActiveTitle = document.getElementById("active-app-title") as HTMLElement;
const elAppBreadcrumb = document.getElementById("app-breadcrumb") as HTMLElement;
const elProfileColorDot = document.getElementById("profile-color-dot") as HTMLElement;
const elProfileEmojiBadge = document.getElementById("profile-emoji-badge") as HTMLElement;
const elProfileSelect = document.getElementById("profile-select") as HTMLSelectElement;
const elBtnProfiles = document.getElementById("btn-profiles") as HTMLButtonElement | null;
const elBtnDevReload = document.getElementById("btn-dev-reload") as HTMLButtonElement;
const elPrivacyBadge = document.getElementById("privacy-badge") as HTMLElement;
const elSafeModeBadge = document.getElementById("safe-mode-badge") as HTMLElement;
const elOfflineLauncherBanner = document.getElementById("offline-launcher-banner") as HTMLElement;
const elCrashBanner = document.getElementById("crash-recovery-banner") as HTMLElement;
const dlgPrivPreview = document.getElementById("private-file-preview-dialog") as HTMLDialogElement;
const elDevSchemaOutput = document.getElementById("dev-schema-output") as HTMLElement;
const elDevSchemaSummary = document.getElementById("dev-schema-summary") as HTMLElement;
const elBtnHome = document.getElementById("btn-home") as HTMLButtonElement;
const elBtnOfflineToggle = document.getElementById("btn-offline-toggle") as HTMLButtonElement;
const elBtnPalette = document.getElementById("btn-palette") as HTMLButtonElement;
const elBtnHostPrefs = document.getElementById("btn-host-prefs") as HTMLButtonElement;
const elBtnHistory = document.getElementById("btn-history") as HTMLButtonElement;
const elBtnRegistry = document.getElementById("btn-registry") as HTMLButtonElement;
const elBtnInstallZip = document.getElementById("btn-install-zip") as HTMLButtonElement;
const elBtnTemplates = document.getElementById("btn-templates") as HTMLButtonElement;
const elBtnPrintSettings = document.getElementById("btn-print-settings") as HTMLButtonElement;
const elBtnSettings = document.getElementById("btn-app-settings") as HTMLButtonElement;
const elTaintBanner = document.getElementById("taint-banner") as HTMLElement;
const elTaintText = document.getElementById("taint-text") as HTMLElement;
const elBackupReminderBanner = document.getElementById("backup-reminder-banner") as HTMLElement;
const elBackupReminderText = document.getElementById("backup-reminder-text") as HTMLElement;
const elDropOverlay = document.getElementById("drop-overlay") as HTMLElement;
const elDropOverlayTitle = document.getElementById("drop-overlay-title") as HTMLElement;
const elDropOverlayHint = document.getElementById("drop-overlay-hint") as HTMLElement;
const elAppTabs = document.getElementById("app-tabs") as HTMLElement;
const elAppContent = document.getElementById("app-content") as HTMLElement;
const elStatusDot = document.getElementById("status-dot") as HTMLElement;
const elStatusText = document.getElementById("status-text") as HTMLElement;
const elStatusProgressWrap = document.getElementById("status-progress-wrap") as HTMLElement;
const elProgressMeter = document.getElementById("progress-meter") as HTMLProgressElement;
const elBtnCancelTask = document.getElementById("btn-cancel-task") as HTMLButtonElement;
const elToastContainer = document.getElementById("toast-container") as HTMLElement;
const elToastContainerUrgent = document.getElementById("toast-container-urgent") as HTMLElement;
const elLauncherContextMenu = document.getElementById("launcher-context-menu") as HTMLElement;
const elRecoveryBanner = document.getElementById("recovery-banner") as HTMLElement;
const elRecoveryText = document.getElementById("recovery-text") as HTMLElement;

const dlgBootstrap = document.getElementById("bootstrap-dialog") as HTMLDialogElement;
const dlgInstall = document.getElementById("install-dialog") as HTMLDialogElement;
const dlgProfiles = document.getElementById("profiles-dialog") as HTMLDialogElement;
const dlgPrintPreview = document.getElementById("print-preview-dialog") as HTMLDialogElement;
const dlgSettings = document.getElementById("settings-dialog") as HTMLDialogElement;
const dlgHistory = document.getElementById("history-dialog") as HTMLDialogElement;
const dlgHostPrefs = document.getElementById("host-prefs-dialog") as HTMLDialogElement;
const dlgPalette = document.getElementById("command-palette-dialog") as HTMLDialogElement;
const dlgTemplates = document.getElementById("templates-dialog") as HTMLDialogElement;
const dlgDeepLinkConfirm = document.getElementById("deeplink-confirm-dialog") as HTMLDialogElement;
const dlgNetApprove = document.getElementById("net-approve-dialog") as HTMLDialogElement;
const dlgRegistry = document.getElementById("registry-dialog") as HTMLDialogElement;
const dlgShortcuts = document.getElementById("shortcuts-dialog") as HTMLDialogElement;
const dlgConfirmExit = document.getElementById("confirm-exit-dialog") as HTMLDialogElement;
const elDevConsoleOutput = document.getElementById("dev-console-output") as HTMLElement;
const elDevConsoleFilter = document.getElementById("dev-console-filter") as HTMLSelectElement;
const elDevConsoleSearch = document.getElementById("dev-console-search") as HTMLInputElement;
const elBrandLogoPreview = document.getElementById("brand-logo-preview") as HTMLImageElement;
const elBtnRemoveLogo = document.getElementById("btn-remove-logo") as HTMLButtonElement;
const elPaletteInput = document.getElementById("palette-input") as HTMLInputElement;
const elPaletteList = document.getElementById("palette-list") as HTMLElement;
const elHistoryContainer = document.getElementById("history-container") as HTMLElement;
const elPreviewPagesContainer = document.getElementById("preview-pages-container") as HTMLElement;
const elTplLivePreview = document.getElementById("tpl-live-preview") as HTMLElement;
const elTplLiveError = document.getElementById("tpl-live-error") as HTMLElement;
const elPreviewMetaBadge = document.getElementById("preview-meta-badge") as HTMLElement;

const previewRenderer = createSafeSvgPreviewHost(document, elPreviewPagesContainer);
const tplDraftPreviewRenderer = createSafeSvgPreviewHost(document, elTplLivePreview);
const messageHistory = createMessageHistory();
let activePrintProfile: PrintProfile | null = null;
let tplDebounceTimer: ReturnType<typeof setTimeout> | null = null;

let modules: InstalledModule[] = [];
let hostSettings: GlobalSettings = {
  theme: "system",
  locale: "es-AR",
  default_paper: "a4",
  idle_suspend_minutes: 15,
  max_warm_workers: 3,
  density: "comfortable",
  font_scale: 100,
  favorite_modules: [],
  recent_sessions: [],
  minimize_to_tray: false,
  backup_reminder_days: 14,
  auto_backup_dir: null,
  auto_backup_interval_days: 7,
  offline_mode: false,
  prewarm_worker: false,
  bootstrap_mirror_url: null,
  launcher_view_mode: "grid",
  open_last_app_on_start: false,
  high_contrast: false,
  pinned_initial_views: {},
};
let selectedCategory = "ALL";
let launcherStatusFilter: "all" | "active" | "favorites" = "all";
let focusedLauncherCardIdx = -1;
let previousOpenedSession: { moduleId: string; profileId: string } | null = null;
let lastDbBackupsSnapshot: DbBackupEntry[] = [];
const selectedPrivateFileKeys = new Set<string>();
const tablePagePrefetchCache = new Map<string, any>();
let devWatchInterval: ReturnType<typeof setInterval> | null = null;
const devLastMtimeByModule = new Map<string, number>();
let crashedSessionHint: { module_id?: string; profile_id?: string } | null = null;
let pendingExitAutobackup: { module_id: string; profile_id: string } | null = null;
let previewTwoUpMode = false;
const moduleIconUrls = new Map<string, string>();
const lastTabByInstance = new Map<string, string>();
const devDirByModule = new Map<string, string>();
const devConsoleEntries: Array<{ stream: "stdout" | "stderr"; line: string }> = [];
let lastAuditSnapshot: NetAuditEntry[] = [];
let pendingBackupInspectPath: string | null = null;
let reminderDismissedFor = new Set<string>();
let activeModuleId: string | null = null;
let isStatusBusy = false;
let systemOnline = typeof navigator !== "undefined" ? navigator.onLine !== false : true;
let lastPrivateFilesSnapshot: PrivateFileInfo[] = [];
let brandLogoBlobUrl: string | null = null;
const dirtyDraftViews = new Set<string>();
const scrollByViewKey = new Map<string, number>();
let hoveredDropTarget: {
  el: HTMLElement;
  accept: string[] | undefined;
  applyFiles: (files: PickedFilePayload[]) => void;
} | null = null;

// Fase 1 #41: Restore focus to trigger element whenever any native <dialog> closes
const dialogReturnFocus = new WeakMap<HTMLDialogElement, HTMLElement>();
for (const dlg of Array.from(document.querySelectorAll<HTMLDialogElement>("dialog"))) {
  const origShowModal = dlg.showModal.bind(dlg);
  dlg.showModal = () => {
    if (document.activeElement instanceof HTMLElement && !dlg.contains(document.activeElement)) {
      dialogReturnFocus.set(dlg, document.activeElement);
    }
    origShowModal();
  };
  dlg.addEventListener("close", () => {
    const prev = dialogReturnFocus.get(dlg);
    dialogReturnFocus.delete(dlg);
    if (prev && document.body.contains(prev)) {
      prev.focus();
    }
  });
}

function formatRelativeTimeEsAr(iso?: string | null): string {
  if (!iso) return "Nunca abierta";
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "Recién";
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return "Recién";
  if (mins < 60) return `Hace ${mins} min`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `Hace ${hrs} h`;
  const days = Math.floor(hrs / 24);
  return `Hace ${days} día${days === 1 ? "" : "s"}`;
}

function refreshStatusIdleText() {
  if (isStatusBusy) return;
  elStatusDot.classList.remove("is-busy", "is-offline");
  if (hostSettings.offline_mode) {
    elStatusDot.classList.add("is-offline");
    elStatusText.textContent = activeModuleId
      ? `${activeSourceLabel()} · Sin conexión (manual)`
      : "Listo · Sin conexión (manual)";
  } else if (!systemOnline) {
    elStatusDot.classList.add("is-offline");
    elStatusText.textContent = activeModuleId
      ? `${activeSourceLabel()} · Sin red del sistema`
      : "Sin red del sistema";
  } else {
    elStatusText.textContent = activeModuleId
      ? `${activeSourceLabel()} (${activeProfileId}) · Listo`
      : "Listo";
  }
}

function applyHostAppearance(s: GlobalSettings) {
  const root = document.documentElement;
  if (s.theme === "light" || s.theme === "dark" || s.theme === "sepia") {
    root.setAttribute("data-theme", s.theme);
  } else {
    root.removeAttribute("data-theme");
  }
  // Fase 8 #351 & #352: Apply UI locale & independent regional format config
  const uiLoc = normalizeUiLocale(s.locale);
  applyI18nToDocument(document, uiLoc);
  setRegionalFormatConfig({
    numberLocale: s.number_format_locale ?? "es-AR",
    currency: s.currency_code ?? "ARS",
    weekStartsOn: s.week_starts_on === 0 ? 0 : 1,
  });
  // Fase 8 #358: Opt-in Vim navigation flag for tables and lists
  root.dataset.vimNav = s.vim_navigation ? "true" : "false";
  root.setAttribute("data-density", s.density === "compact" ? "compact" : "comfortable");
  // Fase 3 #143: Explicit WCAG AAA High-Contrast mode
  root.setAttribute("data-contrast", s.high_contrast ? "high" : "normal");
  // Fase 6 #294 & #295: Line-height scale & accessible UI font family
  root.setAttribute("data-line-height", s.line_height_scale === "relaxed" ? "relaxed" : "normal");
  root.setAttribute(
    "data-font-family",
    s.font_family === "mono" || s.font_family === "readable" ? s.font_family : "sans"
  );
  // Fase 7 #304: Host accent color theme
  const accent =
    s.accent_theme === "azul" || s.accent_theme === "grafito" || s.accent_theme === "terracota"
      ? s.accent_theme
      : "palta";
  root.setAttribute("data-accent", accent);
  const scale = Math.min(125, Math.max(90, Number(s.font_scale) || 100));
  root.style.fontSize = `${scale}%`;
  // Fase 10 #455: Apply validated custom theme.json CSS variables safely
  const customKeys = [
    "--bg",
    "--surface",
    "--text",
    "--muted",
    "--border",
    "--primary",
    "--primary-hover",
    "--danger",
    "--warn",
    "--success",
  ];
  const customVars = s.custom_theme_vars ?? {};
  for (const k of customKeys) {
    if (customVars[k]) root.style.setProperty(k, customVars[k]);
    else root.style.removeProperty(k);
  }
  // Fase 10 #451: Sync collapsible open-apps sidebar state
  const sb = document.getElementById("open-apps-sidebar") as HTMLElement | null;
  const sbBtn = document.getElementById("btn-toggle-sidebar") as HTMLButtonElement | null;
  const openSb = Boolean(s.sidebar_open);
  if (sb) sb.hidden = !openSb;
  if (sbBtn) sbBtn.setAttribute("aria-pressed", openSb ? "true" : "false");
  updateOfflineToggleUi(Boolean(s.offline_mode));
  updateDndToggleUi(Boolean(s.do_not_disturb));
  syncLauncherViewModeUi(s.launcher_view_mode === "list" ? "list" : "grid");
  const sortSel = document.getElementById("launcher-sort") as HTMLSelectElement | null;
  if (sortSel && s.launcher_sort) sortSel.value = s.launcher_sort;
  const effectiveIdleMin = lowBatteryPowerSave
    ? Math.min(3, Math.max(1, s.idle_suspend_minutes || 15))
    : Math.max(1, s.idle_suspend_minutes || 15);
  proxy.updateConfig({
    idleSuspendMs: effectiveIdleMin * 60 * 1000,
    maxWarmWorkers: Math.max(1, s.max_warm_workers || 3),
  });
}

// Fase 6 #260: Do Not Disturb (silences floating toasts while keeping full message history)
function updateDndToggleUi(enabled: boolean) {
  const btn = document.getElementById("btn-dnd-toggle") as HTMLButtonElement | null;
  if (!btn) return;
  btn.setAttribute("aria-pressed", enabled ? "true" : "false");
  btn.textContent = enabled ? "🔕 No molestar" : "🔔 Avisos";
  btn.classList.toggle("btn-offline-active", enabled);
}

// Fase 6 #251: Last Typst preview/report remembered per (moduleId, profileId)
const lastReportJobByKey = new Map<string, ActivePrintJob>();
function syncLastReportButton() {
  const btn = document.getElementById("btn-last-report") as HTMLButtonElement | null;
  if (!btn) return;
  const key = activeModuleId ? `${activeModuleId}::${activeProfileId}` : "";
  btn.hidden = !activeModuleId || !lastReportJobByKey.has(key);
}

// Fase 6 #291: Boot profiling telemetry history
interface BootTelemetryEntry {
  moduleId: string;
  profileId: string;
  cold_boot: boolean;
  wheels_load_ms: number;
  module_import_ms: number;
  total_ms: number;
  pyc_cache_hit: boolean;
  wheels_count: number;
  at: string;
}
const bootTelemetryLog: BootTelemetryEntry[] = [];
let lowBatteryPowerSave = false;
let privateFilesTreeMode = true;
let lastRoSqlResult: { columns: string[]; rows: unknown[][] } | null = null;

function renderBootTelemetryBox() {
  const box = document.getElementById("pyodide-boot-profile") as HTMLElement | null;
  if (!box) return;
  if (bootTelemetryLog.length === 0) {
    box.textContent =
      "Perfilado de arranque Pyodide: todavía no se inició ningún Worker en esta sesión.";
    return;
  }
  const latest = bootTelemetryLog[0];
  const coldRuns = bootTelemetryLog.filter((b) => b.cold_boot);
  const warmRuns = bootTelemetryLog.filter((b) => !b.cold_boot);
  const avg = (arr: BootTelemetryEntry[]) =>
    arr.length ? Math.round(arr.reduce((a, b) => a + b.total_ms, 0) / arr.length) : null;
  const coldAvg = avg(coldRuns);
  const warmAvg = avg(warmRuns);
  box.textContent = `Último arranque (${latest.moduleId}): ${latest.total_ms} ms (${latest.cold_boot ? "en frío" : "precalentado"} · wheels ${latest.wheels_load_ms} ms · módulo ${latest.module_import_ms} ms · caché .pyc: ${latest.pyc_cache_hit ? "HIT ✓" : "compilado"})${coldAvg !== null ? ` · Prom. frío: ${coldAvg} ms` : ""}${warmAvg !== null ? ` · Prom. tibio: ${warmAvg} ms` : ""}`;
}

function syncLauncherViewModeUi(mode: "grid" | "list") {
  elLauncherGrid.classList.toggle("is-list", mode === "list");
  document.getElementById("btn-view-grid")?.setAttribute("aria-pressed", mode === "grid" ? "true" : "false");
  document.getElementById("btn-view-list")?.setAttribute("aria-pressed", mode === "list" ? "true" : "false");
}

function updateOfflineToggleUi(offline: boolean) {
  elBtnOfflineToggle.setAttribute("aria-pressed", offline ? "true" : "false");
  // Fase 3 #144: Always pair color state with unambiguous text symbol
  elBtnOfflineToggle.textContent = offline ? "⊘ Sin conexión" : "● En línea";
  elBtnOfflineToggle.classList.toggle("btn-offline-active", offline);
  // Fase 2 #89: Visible offline banner inside launcher view
  if (elOfflineLauncherBanner) elOfflineLauncherBanner.hidden = !offline;
  refreshStatusIdleText();
}

function renderDevConsoleOutput() {
  const mode = elDevConsoleFilter?.value ?? "all";
  const q = (elDevConsoleSearch?.value ?? "").trim().toLowerCase();
  const lines = devConsoleEntries
    .filter((e) => (mode === "all" || e.stream === mode) && (!q || e.line.toLowerCase().includes(q)))
    .map((e) => e.line);
  elDevConsoleOutput.textContent =
    lines.join("\n") || "(Sin salida Python que coincida con el filtro)";
  elDevConsoleOutput.scrollTop = elDevConsoleOutput.scrollHeight;
}

function appendPythonConsoleLine(moduleId: string, stream: "stdout" | "stderr", text: string) {
  const ts = new Date().toLocaleTimeString("es-AR", { hour12: false });
  const line = `[${ts}] [${moduleId}] [${stream}] ${text}`;
  devConsoleEntries.push({ stream, line });
  if (devConsoleEntries.length > 500) devConsoleEntries.shift();
  renderDevConsoleOutput();
  updateHistoryUi();
}

function bindDialogTabs(
  tabs: HTMLButtonElement[],
  panels: HTMLElement[],
  onSelect?: (index: number) => void
) {
  const activate = (idx: number, focusTab = false) => {
    tabs.forEach((t, i) => {
      const sel = i === idx;
      t.setAttribute("aria-selected", sel ? "true" : "false");
      t.tabIndex = sel ? 0 : -1;
      panels[i].hidden = !sel;
    });
    if (focusTab) tabs[idx]?.focus();
    onSelect?.(idx);
  };
  tabs.forEach((tab, idx) => {
    tab.addEventListener("click", () => activate(idx));
    tab.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") {
        e.preventDefault();
        activate((idx + 1) % tabs.length, true);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        activate((idx - 1 + tabs.length) % tabs.length, true);
      } else if (e.key === "Home") {
        e.preventDefault();
        activate(0, true);
      } else if (e.key === "End") {
        e.preventDefault();
        activate(tabs.length - 1, true);
      }
    });
  });
  return activate;
}

function buildDiagnosticReport(): string {
  const recent = messageHistory
    .list()
    .slice(0, 15)
    .map((m) => `[${m.timestamp}] (${m.level}) ${m.source}: ${m.message}`);
  const instances = proxy
    .getDetailedInstances()
    .map((i) => `${i.moduleId} (${i.profileId})${i.safeMode ? " [seguro]" : ""}`);
  return [
    "=== Informe de diagnóstico de paltaforma ===",
    `Fecha: ${new Date().toISOString()}`,
    `Agente: ${navigator.userAgent}`,
    `Modo sin conexión: ${hostSettings.offline_mode ? "Sí" : "No"}`,
    `App activa: ${activeModuleId ?? "(lanzador)"} · Perfil: ${activeProfileId}`,
    `Instancias en RAM: ${instances.join(", ") || "ninguna"}`,
    "Últimos mensajes:",
    ...(recent.length > 0 ? recent : ["(sin mensajes)"]),
  ].join("\n");
}

async function copyDiagnosticReport() {
  try {
    await navigator.clipboard.writeText(buildDiagnosticReport());
    showToast("success", "Informe de diagnóstico sanitizado copiado al portapapeles.");
  } catch {
    showToast("warning", "No se pudo copiar al portapapeles.");
  }
}

// Fase 4 #191: Bounded LRU in-memory cache (max 64 decoded PNG icons)
const MAX_CACHED_ICONS = 64;
async function ensureModuleIconsLoaded(mods: InstalledModule[]) {
  const activeIds = new Set(mods.map((m) => m.module_id));
  for (const [id, url] of moduleIconUrls) {
    if (!activeIds.has(id)) {
      URL.revokeObjectURL(url);
      moduleIconUrls.delete(id);
    }
  }
  await Promise.all(
    mods.map(async (m) => {
      if (!m.icon) return;
      const existing = moduleIconUrls.get(m.module_id);
      if (existing) {
        // Refresh LRU order
        moduleIconUrls.delete(m.module_id);
        moduleIconUrls.set(m.module_id, existing);
        return;
      }
      try {
        const buf = await invoke<ArrayBuffer>("read_module_icon", { moduleId: m.module_id });
        const blobUrl = URL.createObjectURL(new Blob([buf], { type: "image/png" }));
        while (moduleIconUrls.size >= MAX_CACHED_ICONS) {
          const oldestKey = moduleIconUrls.keys().next().value;
          if (!oldestKey) break;
          const oldUrl = moduleIconUrls.get(oldestKey);
          if (oldUrl) URL.revokeObjectURL(oldUrl);
          moduleIconUrls.delete(oldestKey);
        }
        moduleIconUrls.set(m.module_id, blobUrl);
      } catch {
        // Fallback to default icon
      }
    })
  );
}
let activeProfileId = "default";
let currentViewId: string | null = null;
let currentViewCleanup: (() => Promise<void>) | null = null;
let activeSchema: { views: any[] } = { views: [] };
let activePrintJob: ActivePrintJob | null = null;
let lastReadHistoryCount = 0;
let selectedCollection = "ALL";
let isFocusMode = false;
let isSplitView = false;
let splitSecondaryViewId: string | null = null;
let viewNavHistory: string[] = [];
let viewNavCursor = -1;
let brandSignatureBlobUrl: string | null = null;
let screenLocked = false;
let lastActivityAtMs = Date.now();
const deepLinkHistory: Array<{
  at: string;
  uri: string;
  module_id: string;
  action: string | null;
  approved: boolean;
}> = [];

function activeSourceLabel(moduleId?: string | null): string {
  const target = moduleId ?? activeModuleId;
  if (!target) return "paltaforma";
  return modules.find((m) => m.module_id === target)?.name ?? target;
}

function getHistoryFilterOptions(): HistoryFilterOptions {
  const query =
    (document.getElementById("history-search-input") as HTMLInputElement | null)?.value ?? "";
  const level = ((document.getElementById("history-level-filter") as HTMLSelectElement | null)
    ?.value ?? "all") as MessageLevel | "all";
  const source =
    (document.getElementById("history-source-filter") as HTMLSelectElement | null)?.value ?? "all";
  return { query, level, source };
}

function updateHistoryUi() {
  const msgCount = messageHistory.count();
  const pyCount = devConsoleEntries.length;
  elBtnHistory.textContent =
    pyCount > 0
      ? `Mensajes (${msgCount}) · Py (${pyCount})`
      : `Mensajes y consola (${msgCount})`;
  if (dlgHistory.open) {
    lastReadHistoryCount = msgCount;
    const allEntries = messageHistory.list();
    // Fase 8 #393: Populate dynamic source app filter options
    const srcSel = document.getElementById("history-source-filter") as HTMLSelectElement | null;
    if (srcSel) {
      const prev = srcSel.value || "all";
      const sources = Array.from(new Set(allEntries.map((e) => e.source))).sort();
      srcSel.replaceChildren();
      const allOpt = document.createElement("option");
      allOpt.value = "all";
      allOpt.textContent = "Todas las apps";
      srcSel.appendChild(allOpt);
      for (const s of sources) {
        const o = document.createElement("option");
        o.value = s;
        o.textContent = s;
        srcSel.appendChild(o);
      }
      srcSel.value = sources.includes(prev) ? prev : "all";
    }
    renderHistoryList(document, elHistoryContainer, allEntries, getHistoryFilterOptions());
    renderDevConsoleOutput();
  }
  // Fase 4 #160: Sync unread notification count to System Tray tooltip
  const unread = Math.max(0, msgCount - lastReadHistoryCount);
  void invoke("set_tray_unread_count", { count: unread }).catch(() => {});
}

function showProgress(fraction: number, message: string) {
  isStatusBusy = true;
  elStatusDot.classList.remove("is-offline");
  elStatusDot.classList.add("is-busy");
  elStatusText.textContent = message || "Procesando...";
  elStatusProgressWrap.hidden = false;
  elProgressMeter.value = Math.min(1, Math.max(0, fraction));
}

function hideProgress() {
  isStatusBusy = false;
  elStatusProgressWrap.hidden = true;
  elProgressMeter.value = 0;
  refreshStatusIdleText();
}

function showToast(
  level: string,
  message: string,
  source?: string,
  action?: { label: string; onClick: () => void }
) {
  // Fase 7 #345: Treat clean user cancellation (`E_CANCELLED`) as neutral info rather than alarming error
  let effectiveLevel = level;
  let effectiveMessage = message;
  if (
    level === "error" &&
    (/\[?E_CANCELLED\]?/i.test(message) || /operaci[oó]n cancelada por el usuario/i.test(message))
  ) {
    effectiveLevel = "info";
    effectiveMessage = "Operación cancelada limpiamente.";
  }

  messageHistory.add(effectiveLevel, effectiveMessage, source ?? activeSourceLabel());
  updateHistoryUi();

  // Fase 6 #260: In Do Not Disturb mode, suppress non-error floating toasts (still logged in history)
  if (hostSettings.do_not_disturb && effectiveLevel !== "error" && !action) {
    return;
  }

  // Fase 8 #394: Suppress info categories muted by user
  const toastCategory = `${effectiveLevel}:${source ?? activeSourceLabel()}`;
  if (
    effectiveLevel === "info" &&
    !action &&
    (hostSettings.muted_toast_categories ?? []).includes(toastCategory)
  ) {
    return;
  }

  // Fase 1 #39: Detect missing auth_profile credential errors and offer direct jump to Credentials
  let effectiveAction = action;
  if (
    !effectiveAction &&
    activeModuleId &&
    /credencial|auth_profile|llavero/i.test(effectiveMessage) &&
    /falta|configurar|no existe/i.test(effectiveMessage)
  ) {
    effectiveAction = {
      label: "Abrir credenciales",
      onClick: () => {
        void openSettingsModal("config").then(() => {
          document.getElementById("settings-auth-section")?.scrollIntoView({ behavior: "smooth" });
        });
      },
    };
  }

  const durMode = hostSettings.toast_duration_mode ?? "4s";
  const div = document.createElement("div");
  div.className = `toast toast-${effectiveLevel}`;
  const showMuteBtn = effectiveLevel === "info" && !effectiveAction;
  if (effectiveAction || durMode === "manual" || showMuteBtn) {
    div.classList.add("toast-row");
    const span = document.createElement("span");
    span.textContent = effectiveMessage;
    div.appendChild(span);
    if (effectiveAction) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm";
      btn.textContent = effectiveAction.label;
      btn.addEventListener("click", () => {
        effectiveAction!.onClick();
        div.remove();
      });
      div.appendChild(btn);
    }
    if (showMuteBtn) {
      const btnMute = document.createElement("button");
      btnMute.type = "button";
      btnMute.className = "btn btn-sm btn-ghost";
      btnMute.textContent = "Silenciar";
      btnMute.title = "Silenciar esta categoría de avisos informativos";
      btnMute.addEventListener("click", () => {
        const nextMuted = Array.from(
          new Set([...(hostSettings.muted_toast_categories ?? []), toastCategory])
        );
        hostSettings.muted_toast_categories = nextMuted;
        void invoke<GlobalSettings>("save_global_settings", {
          settings: { ...hostSettings, muted_toast_categories: nextMuted },
        }).then((s) => {
          hostSettings = s;
        });
        div.remove();
      });
      div.appendChild(btnMute);
    }
    if (durMode === "manual") {
      const btnClose = document.createElement("button");
      btnClose.type = "button";
      btnClose.className = "btn btn-sm btn-ghost";
      btnClose.textContent = "×";
      btnClose.setAttribute("aria-label", "Cerrar notificación");
      btnClose.addEventListener("click", () => div.remove());
      div.appendChild(btnClose);
    }
  } else {
    div.textContent = effectiveMessage;
  }
  // Fase 1 #42: aria-live="assertive" strictly for critical errors; polite for info/success/warning
  const targetHost = effectiveLevel === "error" ? elToastContainerUrgent : elToastContainer;
  targetHost.appendChild(div);
  // Fase 8 #392: Configurable toast timeout (4s, 8s, or manual dismiss)
  if (durMode !== "manual") {
    const baseMs = durMode === "8s" ? 8000 : 4500;
    setTimeout(() => div.remove(), effectiveAction ? Math.max(baseMs, 7500) : baseMs);
  }
}

const proxy = createWorkerProxyManager({
  bridge: {
    invokeCapability: async (request) => {
      // Fase 8 #387: Strict privacy confirmation before any outbound non-cached net request
      if (
        hostSettings.strict_privacy_confirm &&
        request.capability === "net" &&
        (request.method === "request" || request.method === "download_and_save")
      ) {
        const params = (request.params ?? {}) as Record<string, unknown>;
        const targetUrl = String(params.url ?? "(URL desconocida)");
        const httpMethod = String(params.method ?? "GET").toUpperCase();
        const useCache = Boolean(params.use_cache);
        if (!useCache) {
          const ok = window.confirm(
            `Verificación estricta de privacidad:\n\nLa aplicación intenta realizar una petición de red no cacheada:\n${httpMethod} ${targetUrl}\n\n¿Autorizás esta salida a internet?`
          );
          if (!ok) {
            return {
              request_id: request.request_id,
              ok: false,
              error: {
                code: "E_PERMISSION_DENIED",
                message: "Petición cancelada por el modo de verificación estricta de privacidad.",
                recoverable: true,
              },
            };
          }
        }
      }
      return invoke<CapabilityResponse>("capability_call", { request });
    },
    invokeCapabilityBinary: (frame) =>
      invoke<ArrayBuffer>("capability_call_binary", frame),
    readRuntimeAsset: (path) =>
      invoke<ArrayBuffer>("read_runtime_asset", { path }),
    cancelRequest: (requestId) =>
      invoke<boolean>("capability_cancel", { requestId }),
    launchModule: (moduleId, profileId, safeMode) =>
      invoke<LaunchInfo>("launch_module", { moduleId, profileId, safeMode }),
    unloadModule: (instanceToken) =>
      invoke<void>("unload_module", { instanceToken }),
    setInstanceTainted: (instanceToken, tainted) =>
      invoke<void>("set_instance_tainted", { instanceToken, tainted }),
    handleFileDrop: (instanceToken, filePaths) =>
      invoke<unknown[]>("handle_file_drop", { instanceToken, filePaths }),
    handleFileDropDetailed: (instanceToken, filePaths) =>
      invoke<{ accepted: unknown[]; rejected: Array<{ name: string; reason: string }> }>(
        "handle_file_drop_detailed",
        { instanceToken, filePaths }
      ),
  },
  createWorker: () =>
    new Worker(new URL("./worker/pyodide-worker.ts", import.meta.url), {
      type: "module",
    }),
  runtimeBaseUrl: resolveRuntimeBaseUrl(),
  onSlowOperation: (moduleId, profileId) => {
    // Fase 9 #441: Progressive 10s gentle warning before 15s recovery banner
    if (activeModuleId === moduleId && activeProfileId === profileId) {
      const msg = "La operación está tardando más de lo habitual (10 s)… Podés cancelar o esperar.";
      elRecoveryText.textContent = msg;
      elRecoveryBanner.hidden = false;
      messageHistory.add("info", msg, activeSourceLabel(moduleId));
      updateHistoryUi();
    }
  },
  onUnresponsive: (moduleId, profileId) => {
    if (activeModuleId === moduleId && activeProfileId === profileId) {
      const msg = "La aplicación no respondió al heartbeat (15 s).";
      elRecoveryText.textContent = msg;
      elRecoveryBanner.hidden = false;
      messageHistory.add("warning", msg, activeSourceLabel(moduleId));
      updateHistoryUi();
      // Fase 9 #442: Record local stability timeout incident
      void invoke<GlobalSettings>("record_app_stability_incident_cmd", {
        moduleId,
        kind: "timeout",
      })
        .then((gs) => {
          hostSettings = gs;
        })
        .catch(() => {});
    }
  },
  onResponsive: (moduleId, profileId) => {
    if (activeModuleId === moduleId && activeProfileId === profileId) {
      elRecoveryBanner.hidden = true;
    }
  },
  onWorkerCrash: (moduleId, profileId, reason) => {
    if (activeModuleId === moduleId && activeProfileId === profileId) {
      // Fase 7 #341: Silent automatic retry once if Worker crashed right after OS wake/suspend
      if (Date.now() - lastResumeWakeAt < 15_000 && !autoRetriedCrashKeys.has(`${moduleId}::${profileId}`)) {
        autoRetriedCrashKeys.add(`${moduleId}::${profileId}`);
        messageHistory.add(
          "info",
          "Se detectó reactivación tras suspensión del equipo; reiniciando Worker automáticamente…",
          activeSourceLabel(moduleId)
        );
        updateHistoryUi();
        const wasSafe =
          proxy
            .getActiveInstances()
            .find((i) => i.moduleId === moduleId && i.profileId === profileId)?.safeMode ?? false;
        void openApp(moduleId, profileId, wasSafe);
        return;
      }
      elRecoveryText.textContent = reason;
      elRecoveryBanner.hidden = false;
      messageHistory.add("error", reason, activeSourceLabel(moduleId));
      updateHistoryUi();
      // Fase 9 #442: Record local stability crash incident
      void invoke<GlobalSettings>("record_app_stability_incident_cmd", {
        moduleId,
        kind: "crash",
      })
        .then((gs) => {
          hostSettings = gs;
        })
        .catch(() => {});
    }
  },
  onSuspended: (moduleId, profileId) => {
    messageHistory.add(
      "info",
      `Instancia en segundo plano suspendida por inactividad (${profileId}).`,
      activeSourceLabel(moduleId)
    );
    updateHistoryUi();
    if (!activeModuleId) renderLauncher();
  },
  // Fase 6 #291 & #292: Boot profiling telemetry & persistent `.pyc` bytecode cache
  onBootTelemetry: (moduleId, profileId, telemetry) => {
    bootTelemetryLog.unshift({
      moduleId,
      profileId,
      ...telemetry,
      at: new Date().toLocaleTimeString("es-AR", { hour12: false }),
    });
    if (bootTelemetryLog.length > 20) bootTelemetryLog.length = 20;
    renderBootTelemetryBox();
  },
  getPycCache: async (moduleId, sourceSha256) => {
    const mod = modules.find((m) => m.module_id === moduleId);
    if (!mod || devDirByModule.has(moduleId)) return null;
    return invoke<string | null>("read_module_pyc_cache", {
      moduleId,
      version: mod.version,
      sourceSha256,
    }).catch(() => null);
  },
  savePycCache: async (moduleId, sourceSha256, bytecodeB64) => {
    const mod = modules.find((m) => m.module_id === moduleId);
    if (!mod || devDirByModule.has(moduleId)) return;
    await invoke("write_module_pyc_cache", {
      moduleId,
      version: mod.version,
      sourceSha256,
      bytecodeB64,
    }).catch(() => {});
  },
  onApproveUserHost: async (moduleId, host) => {
    const modName = activeSourceLabel(moduleId);
    const txt = document.getElementById("net-approve-text") as HTMLElement;
    const note = document.getElementById("net-approve-note") as HTMLElement;
    txt.textContent = `La aplicación «${modName}» quiere conectarse por HTTPS al dominio «${host}».`;
    note.textContent =
      "Protocolo: HTTPS (puerto 443, anti-SSRF activo). Si aprobás este dominio, podrás revocarlo en cualquier momento desde Ajustes → Dominios aprobados.";
    dlgNetApprove.returnValue = "";
    dlgNetApprove.showModal();
    const choice = await new Promise<string>((resolve) => {
      dlgNetApprove.addEventListener("close", () => resolve(dlgNetApprove.returnValue), {
        once: true,
      });
    });
    if (choice !== "approve" && choice !== "session") return false;
    try {
      if (choice === "session") {
        // Fase 2 #87: Temporary session-only approval (never written to permissions.json)
        await invoke("approve_net_host_session", { moduleId, host });
        showToast("info", `Dominio '${host}' aprobado solo por esta sesión.`);
      } else {
        await invoke("approve_net_host", { moduleId, host });
        await refreshModules();
        showToast("success", `Dominio '${host}' aprobado para ${modName}.`);
      }
      return true;
    } catch (e: any) {
      showToast("error", e?.message ?? String(e));
      return false;
    }
  },
  onExchangeLinkRequest: async (moduleId, profileId, schema, reason) => {
    return openExchangePowerboxModal({
      targetModuleId: moduleId,
      targetProfileId: profileId,
      schema,
      reason: reason ?? undefined,
    });
  },
  onPythonConsole: (moduleId, _profileId, stream, text) => {
    appendPythonConsoleLine(moduleId, stream, text);
  },
  // Fase 2 #99: Log run_action duration in ms into Python Dev Console
  onActionTiming: (moduleId, _profileId, action, elapsedMs) => {
    appendPythonConsoleLine(moduleId, "stdout", `[${elapsedMs} ms] run_action("${action}")`);
  },
});

async function refreshModules() {
  modules = await invoke<InstalledModule[]>("list_modules");
  await ensureModuleIconsLoaded(modules);
  renderLauncher();
  if (activeModuleId) {
    renderProfileSelector();
  }
}

function getActiveModuleRecord(): InstalledModule | undefined {
  return modules.find((m) => m.module_id === activeModuleId);
}

function renderProfileSelector() {
  const mod = getActiveModuleRecord();
  const tabProf = document.getElementById("tab-settings-profiles") as HTMLButtonElement | null;
  if (!mod || mod.supports_profiles === false) {
    elProfileSelect.hidden = true;
    if (elBtnProfiles) elBtnProfiles.hidden = true;
    if (tabProf) tabProf.hidden = true;
    elProfileColorDot.hidden = true;
    return;
  }
  if (tabProf) tabProf.hidden = false;
  const profs = Object.values(mod.profiles ?? { default: { profile_id: "default", label: "Principal", created_at: "" } });
  elProfileSelect.replaceChildren();
  for (const p of profs) {
    const opt = document.createElement("option");
    opt.value = p.profile_id;
    opt.textContent = p.label;
    opt.selected = p.profile_id === activeProfileId;
    elProfileSelect.appendChild(opt);
  }
  const curProf = mod.profiles?.[activeProfileId];
  if (curProf?.color) {
    elProfileColorDot.style.backgroundColor = curProf.color;
    elProfileColorDot.hidden = false;
  } else {
    elProfileColorDot.hidden = true;
  }
  // Fase 2 #72: Optional profile emoji/tag badge
  if (curProf?.emoji) {
    elProfileEmojiBadge.textContent = curProf.emoji;
    elProfileEmojiBadge.hidden = false;
  } else {
    elProfileEmojiBadge.hidden = true;
  }
  elProfileSelect.hidden = false;
  if (elBtnProfiles) elBtnProfiles.hidden = true;
}

function updateAppBreadcrumb(viewTitle?: string) {
  if (!activeModuleId) {
    elAppBreadcrumb.hidden = true;
    return;
  }
  const mod = getActiveModuleRecord();
  const profLabel = mod?.profiles?.[activeProfileId]?.label ?? activeProfileId;
  const parts = [profLabel];
  if (viewTitle) parts.push(viewTitle);
  elAppBreadcrumb.textContent = `› ${parts.join(" › ")}`;
  elAppBreadcrumb.hidden = false;
}

function checkBackupReminder(mod: InstalledModule, profileId: string) {
  const days = Number(hostSettings.backup_reminder_days ?? 14);
  const key = `${mod.module_id}::${profileId}`;
  if (days <= 0 || reminderDismissedFor.has(key)) {
    elBackupReminderBanner.hidden = true;
    return;
  }
  const prof = mod.profiles?.[profileId];
  const lastStr = prof?.last_backup_at;
  if (!lastStr) {
    elBackupReminderText.textContent = `Todavía no guardaste una copia de seguridad de «${mod.name}» (${prof?.label ?? profileId}).`;
    elBackupReminderBanner.hidden = false;
    return;
  }
  const diffDays = (Date.now() - new Date(lastStr).getTime()) / (1000 * 60 * 60 * 24);
  if (Number.isFinite(diffDays) && diffDays >= days) {
    elBackupReminderText.textContent = `Pasaron ${Math.floor(diffDays)} días desde el último respaldo de «${mod.name}» (${prof?.label ?? profileId}).`;
    elBackupReminderBanner.hidden = false;
  } else {
    elBackupReminderBanner.hidden = true;
  }
}

function renderRecentSessions() {
  const recents = (hostSettings.recent_sessions ?? []).filter((r) =>
    modules.some((m) => m.module_id === r.module_id)
  );
  elRecentList.replaceChildren();
  if (recents.length === 0) {
    elRecentSection.hidden = true;
    return;
  }
  elRecentSection.hidden = false;
  for (const r of recents) {
    const mod = modules.find((m) => m.module_id === r.module_id);
    if (!mod) continue;
    const profLabel = mod.profiles?.[r.profile_id]?.label ?? r.profile_id;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "recent-chip";
    btn.textContent = `${mod.name} · ${profLabel}`;
    btn.addEventListener("click", () => openApp(r.module_id, r.profile_id, false));
    elRecentList.appendChild(btn);
  }
}

function renderCategoryChips() {
  const cats = [...new Set(modules.map((m) => m.category?.trim()).filter(Boolean) as string[])].sort();
  elCategoryChips.replaceChildren();
  if (cats.length === 0) {
    elCategoryChips.hidden = true;
    selectedCategory = "ALL";
    return;
  }
  if (selectedCategory !== "ALL" && !cats.includes(selectedCategory)) {
    selectedCategory = "ALL";
  }
  elCategoryChips.hidden = false;

  const makeChip = (id: string, label: string) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip-btn";
    btn.textContent = label;
    btn.setAttribute("aria-pressed", selectedCategory === id ? "true" : "false");
    btn.addEventListener("click", () => {
      selectedCategory = id;
      renderLauncher();
    });
    return btn;
  };

  elCategoryChips.appendChild(makeChip("ALL", "Todas"));
  for (const c of cats) {
    elCategoryChips.appendChild(makeChip(c, c));
  }
}

function closeLauncherContextMenu() {
  elLauncherContextMenu.hidden = true;
  elLauncherContextMenu.replaceChildren();
}

document.addEventListener("click", (e) => {
  if (!elLauncherContextMenu.hidden && !elLauncherContextMenu.contains(e.target as Node)) {
    closeLauncherContextMenu();
  }
});

function openLauncherContextMenu(mod: InstalledModule, x: number, y: number) {
  elLauncherContextMenu.replaceChildren();
  const isFav = (hostSettings.favorite_modules ?? []).includes(mod.module_id);
  const items: Array<{ label: string; run: () => void }> = [
    { label: `Abrir ${mod.name}`, run: () => void openApp(mod.module_id, "default", false) },
    { label: "Abrir en modo seguro (solo lectura)", run: () => void openApp(mod.module_id, "default", true) },
  ];
  const profs = Object.values(mod.profiles ?? {});
  if (profs.length > 1) {
    for (const pr of profs.filter((p) => p.profile_id !== "default")) {
      items.push({
        label: `Abrir perfil: ${pr.label}`,
        run: () => void openApp(mod.module_id, pr.profile_id, false),
      });
    }
  }
  items.push(
    {
      label: isFav ? "Quitar de favoritas" : "Fijar como favorita",
      run: async () => {
        hostSettings = await invoke<GlobalSettings>("toggle_favorite_module", {
          moduleId: mod.module_id,
        });
        renderLauncher();
      },
    },
    {
      label: "Abrir y ver Ajustes",
      run: async () => {
        await openApp(mod.module_id, "default", false);
        await openSettingsModal("config");
      },
    }
  );

  for (const it of items) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "context-menu-item";
    b.setAttribute("role", "menuitem");
    b.textContent = it.label;
    b.addEventListener("click", () => {
      closeLauncherContextMenu();
      it.run();
    });
    elLauncherContextMenu.appendChild(b);
  }

  elLauncherContextMenu.style.left = `${Math.min(x, window.innerWidth - 230)}px`;
  elLauncherContextMenu.style.top = `${Math.min(y, window.innerHeight - 220)}px`;
  elLauncherContextMenu.hidden = false;
  (elLauncherContextMenu.firstElementChild as HTMLElement | null)?.focus();
}

let draggedFavModuleId: string | null = null;

// Fase 4 #151: Custom launcher collections bar
function renderCollectionChips() {
  const host = document.getElementById("collection-chips") as HTMLElement | null;
  if (!host) return;
  host.replaceChildren();
  const cols = hostSettings.app_collections ?? {};
  const names = Object.keys(cols).sort((a, b) => a.localeCompare(b, "es-AR"));
  if (selectedCollection !== "ALL" && !cols[selectedCollection]) {
    selectedCollection = "ALL";
  }

  const allBtn = document.createElement("button");
  allBtn.type = "button";
  allBtn.className = "chip-btn";
  allBtn.textContent = "Todas las colecciones";
  allBtn.setAttribute("aria-pressed", selectedCollection === "ALL" ? "true" : "false");
  allBtn.addEventListener("click", () => {
    selectedCollection = "ALL";
    renderLauncher();
  });
  host.appendChild(allBtn);

  for (const name of names) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip-btn";
    btn.textContent = `📁 ${name} (${cols[name].length})`;
    btn.title = "Clic derecho para eliminar esta colección";
    btn.setAttribute("aria-pressed", selectedCollection === name ? "true" : "false");
    btn.addEventListener("click", () => {
      selectedCollection = selectedCollection === name ? "ALL" : name;
      renderLauncher();
    });
    btn.addEventListener("contextmenu", async (ev) => {
      ev.preventDefault();
      if (!window.confirm(`¿Eliminar la colección «${name}»? (Las apps no se desinstalan)`)) return;
      const nextCols = { ...(hostSettings.app_collections ?? {}) };
      delete nextCols[name];
      hostSettings = await invoke<GlobalSettings>("save_global_settings", {
        settings: { ...hostSettings, app_collections: nextCols },
      });
      if (selectedCollection === name) selectedCollection = "ALL";
      renderLauncher();
    });
    host.appendChild(btn);
  }
}

document.getElementById("btn-new-collection")?.addEventListener("click", async () => {
  const name = window.prompt("Nombre de la nueva colección (ej.: Trabajo, Casa, Clientes):");
  const clean = name?.trim();
  if (!clean) return;
  const nextCols = { ...(hostSettings.app_collections ?? {}) };
  if (!nextCols[clean]) nextCols[clean] = [];
  hostSettings = await invoke<GlobalSettings>("save_global_settings", {
    settings: { ...hostSettings, app_collections: nextCols },
  });
  selectedCollection = clean;
  renderLauncher();
  showToast("success", `Colección «${clean}» creada.`);
});

function renderLauncher() {
  closeLauncherContextMenu();
  renderRecentSessions();
  renderCollectionChips();
  renderCategoryChips();

  const q = elSearch.value.trim().toLowerCase();
  renderLauncherGlobalResults(q);
  const favOrder = hostSettings.favorite_modules ?? [];
  const favSet = new Set(favOrder);
  const recentByMod = new Map<string, string>();
  for (const r of hostSettings.recent_sessions ?? []) {
    if (!recentByMod.has(r.module_id)) recentByMod.set(r.module_id, r.opened_at);
  }
  const activeInstances = proxy.getActiveInstances();
  elLauncherGrid.replaceChildren();

  // #10 Guided empty onboarding when no apps are installed
  if (modules.length === 0) {
    const box = document.createElement("section");
    box.className = "empty-onboarding";
    const h = document.createElement("h2");
    h.textContent = "Bienvenido a paltaforma";
    const intro = document.createElement("p");
    intro.className = "muted";
    intro.textContent =
      "Todavía no tenés aplicaciones instaladas. Seguí estos pasos para empezar en menos de un minuto:";
    const ol = document.createElement("ol");
    for (const step of [
      "Hacé clic en 'Instalar (.palta)' o soltá un archivo .palta directamente en esta ventana.",
      "Revisá el resumen de permisos y aceptá la instalación.",
      "Usá Ctrl+K en cualquier momento para saltar rápido entre apps, perfiles y vistas.",
    ]) {
      const li = document.createElement("li");
      li.textContent = step;
      ol.appendChild(li);
    }
    const actions = document.createElement("div");
    actions.className = "inline-actions";
    const btnInst = document.createElement("button");
    btnInst.type = "button";
    btnInst.className = "btn btn-primary";
    btnInst.textContent = "Instalar (.palta)";
    btnInst.addEventListener("click", () => elBtnInstallZip.click());

    const btnPal = document.createElement("button");
    btnPal.type = "button";
    btnPal.className = "btn";
    btnPal.textContent = "Abrir paleta rápida (Ctrl+K)";
    btnPal.addEventListener("click", () => commandPalette.open());

    actions.append(btnInst, btnPal);
    box.append(h, intro, ol, actions);
    elLauncherGrid.appendChild(box);
    return;
  }

  const filtered = modules
    .filter((m) => {
      // Fase 3 #101: Status filter (Todas / Activas / Favoritas)
      if (launcherStatusFilter === "favorites" && !favSet.has(m.module_id)) return false;
      if (
        launcherStatusFilter === "active" &&
        !activeInstances.some((i) => i.moduleId === m.module_id)
      ) {
        return false;
      }
      if (selectedCategory !== "ALL" && (m.category?.trim() ?? "") !== selectedCategory) {
        return false;
      }
      if (selectedCollection !== "ALL") {
        const members = hostSettings.app_collections?.[selectedCollection] ?? [];
        if (!members.includes(m.module_id)) return false;
      }
      if (!q) return true;
      // Fase 6 #253: Typo-tolerant launcher search (Levenshtein distance <= 1)
      const haystack = [m.name, m.summary, m.category ?? "", ...m.keywords].join(" ");
      return q.split(/\s+/).every((term) => matchesFuzzyTypo(haystack, term));
    })
    .sort((a, b) => {
      const ia = favOrder.indexOf(a.module_id);
      const ib = favOrder.indexOf(b.module_id);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      // Fase 6 #255 + Fase 9 #404: User-selected launcher sort (Más usadas / Recientes / Alfabético / Tamaño en disco)
      const sortMode = hostSettings.launcher_sort ?? "recent";
      if (sortMode === "disk_size") {
        const da = moduleDiskUsageMap[a.module_id] ?? 0;
        const db = moduleDiskUsageMap[b.module_id] ?? 0;
        if (db !== da) return db - da;
      } else if (sortMode === "most_used") {
        const ca = hostSettings.launch_counts?.[a.module_id] ?? 0;
        const cb = hostSettings.launch_counts?.[b.module_id] ?? 0;
        if (cb !== ca) return cb - ca;
      } else if (sortMode === "recent") {
        const ra = recentByMod.get(a.module_id) ?? "";
        const rb = recentByMod.get(b.module_id) ?? "";
        if (ra !== rb) return rb.localeCompare(ra);
      }
      return a.name.localeCompare(b.name, "es-AR");
    });

  if (filtered.length === 0) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "No hay aplicaciones que coincidan con tu búsqueda o categoría.";
    elLauncherGrid.appendChild(p);
    return;
  }

  for (const mod of filtered) {
    const card = document.createElement("article");
    card.className = "card";
    const isFav = favSet.has(mod.module_id);

    // Fase 1 #2: Right-click context menu on launcher cards
    card.addEventListener("contextmenu", (ev: MouseEvent) => {
      ev.preventDefault();
      openLauncherContextMenu(mod, ev.clientX, ev.clientY);
    });

    // Fase 1 #3: Drag-and-drop reorder among favorite cards
    if (isFav) {
      card.draggable = true;
      card.title = "Arrastrá para reordenar tus favoritas · Clic derecho para más opciones";
      card.addEventListener("dragstart", () => {
        draggedFavModuleId = mod.module_id;
        card.classList.add("is-dragging");
      });
      card.addEventListener("dragend", () => {
        draggedFavModuleId = null;
        card.classList.remove("is-dragging");
      });
      card.addEventListener("dragover", (ev) => {
        if (draggedFavModuleId && draggedFavModuleId !== mod.module_id) {
          ev.preventDefault();
          card.classList.add("is-drag-over");
        }
      });
      card.addEventListener("dragleave", () => card.classList.remove("is-drag-over"));
      card.addEventListener("drop", async (ev) => {
        ev.preventDefault();
        card.classList.remove("is-drag-over");
        if (!draggedFavModuleId || draggedFavModuleId === mod.module_id) return;
        const nextOrder = [...favOrder];
        const fromIdx = nextOrder.indexOf(draggedFavModuleId);
        const toIdx = nextOrder.indexOf(mod.module_id);
        if (fromIdx === -1 || toIdx === -1) return;
        const [moved] = nextOrder.splice(fromIdx, 1);
        nextOrder.splice(toIdx, 0, moved);
        hostSettings = await invoke<GlobalSettings>("reorder_favorite_modules", {
          orderedIds: nextOrder,
        });
        renderLauncher();
      });
    }

    const head = document.createElement("div");
    head.className = "card-head";

    const headLeft = document.createElement("div");
    headLeft.className = "card-head-left";

    const icon = document.createElement("img");
    icon.className = "app-card-icon";
    icon.src = moduleIconUrls.get(mod.module_id) ?? "/icon.png";
    icon.alt = "";
    icon.width = 34;
    icon.height = 34;

    const h = document.createElement("h2");
    h.className = "card-title";
    h.textContent = mod.name;
    headLeft.append(icon, h);

    // Fase 7 #301: Discreet amber dot when any profile of this app has overdue backups (> backup_reminder_days)
    const reminderDays = Number(hostSettings.backup_reminder_days ?? 14);
    if (reminderDays > 0) {
      const profList = Object.values(mod.profiles ?? {});
      const overdueProf = profList.find((p) => {
        if (p.archived) return false;
        if (!p.last_backup_at) return true;
        const ms = Date.parse(p.last_backup_at);
        if (Number.isNaN(ms)) return true;
        return (Date.now() - ms) / (1000 * 60 * 60 * 24) >= reminderDays;
      });
      if (overdueProf) {
        const dot = document.createElement("span");
        dot.className = "backup-overdue-dot";
        dot.title = `Respaldo pendiente en perfil «${overdueProf.label}» (hace más de ${reminderDays} días sin .appbackup)`;
        dot.setAttribute("aria-label", "Respaldo vencido");
        headLeft.appendChild(dot);
      }
    }

    const favBtn = document.createElement("button");
    favBtn.type = "button";
    favBtn.className = isFav ? "fav-btn is-fav" : "fav-btn";
    favBtn.setAttribute("aria-pressed", isFav ? "true" : "false");
    favBtn.setAttribute("aria-label", isFav ? `Quitar ${mod.name} de favoritas` : `Fijar ${mod.name} como favorita`);
    favBtn.title = isFav ? "Quitar de favoritas" : "Fijar como favorita";
    favBtn.textContent = isFav ? "★" : "☆";
    favBtn.addEventListener("click", async () => {
      hostSettings = await invoke<GlobalSettings>("toggle_favorite_module", {
        moduleId: mod.module_id,
      });
      renderLauncher();
    });

    head.append(headLeft, favBtn);

    const badgesRow = document.createElement("div");
    badgesRow.className = "card-badges-row";
    const running = activeInstances.filter((i) => i.moduleId === mod.module_id);
    const status = document.createElement("span");
    status.className = "badge";
    status.textContent =
      running.length > 0
        ? `Activa (${running.map((r) => r.profileId).join(", ")})`
        : mod.category || "Cerrada";

    // Fase 1 #40: Compact privacy badge on each launcher card
    const netHosts = mod.granted_scopes.net?.allowed_hosts ?? [];
    const lanHosts = mod.granted_scopes.net?.allowed_local_hosts ?? [];
    const privBadge = document.createElement("span");
    if (netHosts.length > 0 || mod.granted_scopes.net?.allow_user_urls) {
      privBadge.className = "badge badge-net";
      privBadge.textContent = "Red HTTPS";
      privBadge.title = `Conecta por HTTPS a: ${netHosts.join(", ") || "dominios aprobados"}`;
    } else if (lanHosts.length > 0) {
      privBadge.className = "badge badge-lan";
      privBadge.textContent = "Red LAN";
      privBadge.title = `Red local: ${lanHosts.join(", ")}`;
    } else {
      privBadge.className = "badge";
      privBadge.textContent = "Solo local";
      privBadge.title = "Sin permisos de red saliente";
    }
    badgesRow.append(status, privBadge);
    // Fase 9 #404: Show total disk size badge per installed app on launcher cards
    const diskBytes = moduleDiskUsageMap[mod.module_id];
    if (typeof diskBytes === "number" && diskBytes > 0) {
      const diskBadge = document.createElement("span");
      diskBadge.className = "badge";
      diskBadge.textContent = formatBytes(diskBytes);
      diskBadge.title = `Espacio total en disco ocupado por ${mod.name} (paquete y perfiles)`;
      badgesRow.appendChild(diskBadge);
    }

    const summary = document.createElement("p");
    summary.className = "muted";
    summary.textContent = mod.summary;

    // Fase 4 #152: Personal short note pinned on launcher card
    const personalNote = hostSettings.app_notes?.[mod.module_id];
    const noteBox = personalNote ? document.createElement("div") : null;
    if (noteBox && personalNote) {
      noteBox.className = "app-card-note";
      noteBox.textContent = `📝 ${personalNote}`;
    }

    // Fase 4 #151 & #152 quick card action buttons (Note + Collection)
    const cardTools = document.createElement("div");
    cardTools.className = "inline-actions";
    const btnEditNote = document.createElement("button");
    btnEditNote.type = "button";
    btnEditNote.className = "btn btn-sm btn-ghost";
    btnEditNote.textContent = personalNote ? "Editar nota" : "+ Nota";
    btnEditNote.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const val = window.prompt(
        `Nota breve personal para «${mod.name}» (dejá vacío para quitar):`,
        personalNote ?? ""
      );
      if (val === null) return;
      const nextNotes = { ...(hostSettings.app_notes ?? {}) };
      if (val.trim()) nextNotes[mod.module_id] = val.trim().slice(0, 120);
      else delete nextNotes[mod.module_id];
      hostSettings = await invoke<GlobalSettings>("save_global_settings", {
        settings: { ...hostSettings, app_notes: nextNotes },
      });
      renderLauncher();
    });
    const btnCol = document.createElement("button");
    btnCol.type = "button";
    btnCol.className = "btn btn-sm btn-ghost";
    btnCol.textContent = "📁 Colección";
    btnCol.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const existingNames = Object.keys(hostSettings.app_collections ?? {});
      const hint = existingNames.length > 0 ? ` (${existingNames.join(", ")})` : "";
      const colName = window.prompt(`Agregá o quitá «${mod.name}» de una colección${hint}:`);
      const clean = colName?.trim();
      if (!clean) return;
      const nextCols: Record<string, string[]> = { ...(hostSettings.app_collections ?? {}) };
      const curList = [...(nextCols[clean] ?? [])];
      const idx = curList.indexOf(mod.module_id);
      if (idx >= 0) {
        curList.splice(idx, 1);
        showToast("info", `Quitada de la colección «${clean}».`);
      } else {
        curList.push(mod.module_id);
        showToast("success", `Agregada a la colección «${clean}».`);
      }
      nextCols[clean] = curList;
      hostSettings = await invoke<GlobalSettings>("save_global_settings", {
        settings: { ...hostSettings, app_collections: nextCols },
      });
      renderLauncher();
    });
    cardTools.append(btnEditNote, btnCol);

    // Fase 3 #102: Clickable keyword chips on each launcher card
    const kwWrap = document.createElement("div");
    kwWrap.className = "card-keywords";
    for (const kw of (mod.keywords ?? []).slice(0, 4)) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "keyword-chip";
      chip.textContent = `#${kw}`;
      chip.title = `Filtrar por '${kw}'`;
      chip.addEventListener("click", (ev) => {
        ev.stopPropagation();
        elSearch.value = kw;
        renderLauncher();
        elSearch.focus();
      });
      kwWrap.appendChild(chip);
    }

    // Fase 1 #4: Version & relative last-opened footer
    const foot = document.createElement("div");
    foot.className = "card-footer-meta";
    const verEl = document.createElement("span");
    verEl.textContent = `v${mod.version}`;
    const lastEl = document.createElement("span");
    lastEl.textContent = formatRelativeTimeEsAr(recentByMod.get(mod.module_id));
    foot.append(verEl, lastEl);

    const openRow = document.createElement("div");
    openRow.className = "inline-actions";
    const btnOpen = document.createElement("button");
    btnOpen.type = "button";
    btnOpen.className = "btn btn-primary";
    btnOpen.style.flex = "1";
    btnOpen.textContent = "Abrir";
    btnOpen.addEventListener("click", () => openApp(mod.module_id, "default", false));
    openRow.appendChild(btnOpen);

    // Fase 6 #254: Quick "Abrir en perfil..." secondary selector directly on the launcher card
    const modProfiles = Object.values(mod.profiles ?? {});
    if (modProfiles.length > 1) {
      const profSel = document.createElement("select");
      profSel.className = "card-profile-quick-select";
      profSel.setAttribute("aria-label", `Abrir ${mod.name} en un perfil específico`);
      const ph = document.createElement("option");
      ph.value = "";
      ph.textContent = "Perfil…";
      profSel.appendChild(ph);
      for (const pr of modProfiles) {
        const opt = document.createElement("option");
        opt.value = pr.profile_id;
        opt.textContent = `${pr.emoji ? `${pr.emoji} ` : ""}${pr.label}`;
        profSel.appendChild(opt);
      }
      profSel.addEventListener("change", () => {
        if (profSel.value) {
          const chosen = profSel.value;
          profSel.value = "";
          void openApp(mod.module_id, chosen, false);
        }
      });
      openRow.appendChild(profSel);
    }

    card.dataset.moduleId = mod.module_id;
    card.tabIndex = 0;
    card.append(head, badgesRow, summary);
    if (noteBox) card.appendChild(noteBox);
    if (kwWrap.childElementCount > 0) card.appendChild(kwWrap);
    card.append(cardTools, foot, openRow);
    elLauncherGrid.appendChild(card);
  }
  focusedLauncherCardIdx = -1;
}

// Fase 2 #96: Watch active local Dev directory for file modifications
function syncDevWatcher() {
  if (devWatchInterval) {
    clearInterval(devWatchInterval);
    devWatchInterval = null;
  }
  if (!activeModuleId || !devDirByModule.has(activeModuleId)) {
    elBtnDevReload.hidden = true;
    return;
  }
  elBtnDevReload.hidden = false;
  const modId = activeModuleId;
  const dirPath = devDirByModule.get(modId)!;
  devWatchInterval = setInterval(async () => {
    if (activeModuleId !== modId) return;
    try {
      const mtime = await invoke<number>("check_dev_dir_mtime", { dirPath });
      const prev = devLastMtimeByModule.get(modId) ?? 0;
      if (prev > 0 && mtime > prev) {
        devLastMtimeByModule.set(modId, mtime);
        elBtnDevReload.textContent = "DEV · Modificado (Recargar)";
        showToast("info", "Cambios detectados en la carpeta dev.", activeSourceLabel(modId), {
          label: "Recargar ahora",
          onClick: () => void reloadActiveLocalDevDir(),
        });
      } else if (prev === 0 && mtime > 0) {
        devLastMtimeByModule.set(modId, mtime);
      }
    } catch {
      // ignore watch poll errors
    }
  }, 3000);
}

async function openApp(
  moduleId: string,
  profileId: string = "default",
  safeMode: boolean = false
) {
  const status = await invoke<BootstrapStatus>("bootstrap_status");
  if (!status.ready) {
    openBootstrapModal(status);
    return;
  }

  const mod = modules.find((m) => m.module_id === moduleId);
  if (!mod) return;

  showProgress(
    0.2,
    safeMode
      ? `Abriendo ${mod.name} en modo seguro...`
      : `Iniciando ${mod.name} (${profileId})...`
  );

  try {
    // Fase 2 #55: Track previous opened app/profile for Ctrl+Tab quick toggle
    if (activeModuleId && (activeModuleId !== moduleId || activeProfileId !== profileId)) {
      previousOpenedSession = { moduleId: activeModuleId, profileId: activeProfileId };
    }
    await proxy.openModule(moduleId, profileId, safeMode);
    activeModuleId = moduleId;
    activeProfileId = profileId;
    tablePagePrefetchCache.clear();

    // #2 Record recent (app, profile) session + Fase 6 #255 launch counter
    try {
      hostSettings = await invoke<GlobalSettings>("record_recent_session", {
        moduleId,
        profileId,
      });
      const nextCount = await invoke<number>("record_module_launch", { moduleId });
      hostSettings.launch_counts = {
        ...(hostSettings.launch_counts ?? {}),
        [moduleId]: nextCount,
      };
    } catch {
      // non-fatal
    }
    syncLastReportButton();
    renderOpenAppsSidebar();

    const meta = proxy.getInstanceMeta(moduleId, profileId);
    const isIframeMode = meta?.ui_mode === "sandboxed_iframe" && Boolean(meta.iframe_entry);

    elLauncherView.hidden = true;
    elAppView.hidden = false;
    elBtnInstallZip.hidden = true;
    elBtnRegistry.hidden = true;
    elBtnSettings.hidden = false;
    elBtnPrintSettings.hidden = !mod.granted_scopes.typst?.enabled;
    elBtnTemplates.hidden = !mod.granted_scopes.typst?.enabled;
    const btnPrefetch = document.getElementById("btn-prefetch-offline") as HTMLButtonElement | null;
    if (btnPrefetch) btnPrefetch.hidden = !mod.granted_scopes.net;
    const btnSplit = document.getElementById("btn-split-view") as HTMLButtonElement | null;
    if (btnSplit) btnSplit.hidden = isIframeMode;
    const btnFocus = document.getElementById("btn-focus-mode") as HTMLButtonElement | null;
    if (btnFocus) btnFocus.hidden = false;
    viewNavHistory = [];
    viewNavCursor = -1;
    syncNavHistoryButtons();
    setSplitViewEnabled(false);
    elRecoveryBanner.hidden = true;
    const isArchived = Boolean(mod.profiles?.[profileId]?.archived);
    elSafeModeBadge.textContent = isArchived ? "🔒 Perfil archivado (solo lectura)" : "⚠ Modo seguro";
    elSafeModeBadge.hidden = !(safeMode || isArchived);
    elTaintBanner.hidden = !meta?.tainted;
    elBrandIcon.src = moduleIconUrls.get(moduleId) ?? "/icon.png";
    elActiveTitle.textContent = mod.name;
    // Fase 5 #205: Subtle top accent bar matching active profile color
    const accentBar = document.getElementById("profile-accent-bar") as HTMLElement | null;
    if (accentBar) {
      const pColor = mod.profiles?.[profileId]?.color || "#2d6a4f";
      accentBar.style.setProperty("--profile-accent", pColor);
    }
    renderProfileSelector();
    updateAppBreadcrumb();
    syncDevWatcher();
    checkBackupReminder(mod, profileId);
    refreshStatusIdleText();

    // Fase 8 #374: Offer to label `default` profile on first launch if app supports profiles
    const defaultProf = mod.profiles?.["default"];
    const launchCount = hostSettings.launch_counts?.[moduleId] ?? 0;
    if (
      profileId === "default" &&
      mod.supports_profiles !== false &&
      launchCount <= 1 &&
      defaultProf &&
      (defaultProf.label === "Principal" || defaultProf.label === "default")
    ) {
      showToast(
        "info",
        "Es tu primer inicio con el perfil «Principal». ¿Querés darle un nombre según tu uso?",
        mod.name,
        {
          label: "Etiquetar perfil",
          onClick: async () => {
            const nextLabel = window.prompt(
              "Elegí un nombre para este perfil inicial (ej.: Personal, Estudio, Año 2026):",
              "Personal"
            );
            if (!nextLabel || !nextLabel.trim()) return;
            try {
              await invoke("rename_app_profile", {
                moduleId,
                profileId: "default",
                newLabel: nextLabel.trim(),
              });
              await refreshModules();
              renderProfileSelector();
              updateAppBreadcrumb();
              showToast("success", `Perfil inicial etiquetado como «${nextLabel.trim()}».`, mod.name);
            } catch (e: any) {
              showToast("error", e?.message ?? String(e));
            }
          },
        }
      );
    }

    // QoL #77: Differentiated privacy badge (Solo local / Red LAN / Internet HTTPS) with detailed tooltip
    const netHosts = mod.granted_scopes.net?.allowed_hosts ?? [];
    const localHosts = mod.granted_scopes.net?.allowed_local_hosts ?? [];
    const approvedHosts = mod.granted_scopes.net?.approved_user_hosts ?? [];
    elPrivacyBadge.classList.remove("badge-lan", "badge-net");
    if (netHosts.length > 0 || approvedHosts.length > 0 || mod.granted_scopes.net?.allow_user_urls) {
      elPrivacyBadge.textContent =
        localHosts.length > 0
          ? `Internet HTTPS (${netHosts.length + approvedHosts.length}) + LAN (${localHosts.length})`
          : `Internet HTTPS (${netHosts.length + approvedHosts.length})`;
      elPrivacyBadge.classList.add("badge-net");
      elPrivacyBadge.title = `HTTPS: ${[...netHosts, ...approvedHosts].join(", ") || "bajo demanda"}${localHosts.length > 0 ? ` · LAN: ${localHosts.join(", ")}` : ""}`;
    } else if (localHosts.length > 0) {
      elPrivacyBadge.textContent = `Red LAN (${localHosts.length})`;
      elPrivacyBadge.classList.add("badge-lan");
      elPrivacyBadge.title = `Hosts locales/LAN autorizados: ${localHosts.join(", ")}`;
    } else {
      elPrivacyBadge.textContent = "Solo local";
      elPrivacyBadge.title = "Esta aplicación no tiene permisos de salida a la red.";
    }
    elPrivacyBadge.hidden = false;

    if (currentViewCleanup) {
      await currentViewCleanup();
      currentViewCleanup = null;
    }

    if (isIframeMode && meta?.iframe_entry) {
      elAppTabs.replaceChildren();
      activeSchema = { views: [] };
      const htmlContent = await proxy.readModuleAssetText(moduleId, meta.iframe_entry, profileId);
      const frameHandle = mountSandboxedIframe({
        doc: document,
        win: window,
        container: elAppContent,
        htmlContent,
        title: mod.name,
        onAction: (action, payload) => executeAction(moduleId, action, payload),
        onBlockedAction: (action, reason) => {
          // Fase 9 #439: Surface blocked sandboxed_iframe undeclared/invalid action attempts clearly
          messageHistory.add("warning", reason, mod.name);
          updateHistoryUi();
          showToast("warning", `Sandbox bloqueó acción '${action || "(vacía)"}'`, mod.name);
        },
      });
      currentViewCleanup = async () => frameHandle.cleanup();
    } else {
      activeSchema = await proxy.getUiSchema(moduleId, profileId);
      renderAppTabs();
      if (activeSchema.views.length > 0) {
        // QoL #84 + Fase 3 #103: Pinned initial view or last active tab
        const pinnedViewId = hostSettings.pinned_initial_views?.[moduleId];
        const savedTabId = lastTabByInstance.get(`${moduleId}::${profileId}`) ?? pinnedViewId;
        const savedIdx = savedTabId
          ? activeSchema.views.findIndex((v) => String(v.id) === savedTabId)
          : -1;
        await selectTabByIndex(savedIdx >= 0 ? savedIdx : 0);
      }
    }
  } catch (err: any) {
    showToast("error", `No se pudo abrir ${mod.name}: ${err?.message ?? err}`, mod.name);
  } finally {
    hideProgress();
  }
}

function syncTabDraftIndicators() {
  if (!activeModuleId) return;
  Array.from(elAppTabs.children).forEach((el, idx) => {
    const view = activeSchema.views[idx];
    if (!view) return;
    const key = `${activeModuleId}:${activeProfileId}:${view.id}`;
    const isDirty = dirtyDraftViews.has(key);
    el.classList.toggle("has-draft", isDirty);
    const baseTip = idx < 9 ? `Atajo: Alt+${idx + 1}` : "";
    (el as HTMLElement).title = isDirty
      ? `${baseTip ? `${baseTip} · ` : ""}Borrador sin enviar`
      : baseTip;
  });
}

function renderAppTabs() {
  elAppTabs.replaceChildren();
  const pinnedId = activeModuleId ? hostSettings.pinned_initial_views?.[activeModuleId] : undefined;
  activeSchema.views.forEach((view, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn tab-btn";
    const isPinned = pinnedId === String(view.id);
    const titleStr = isPinned ? `📌 ${String(view.title ?? view.id)}` : String(view.title ?? view.id);
    btn.textContent = titleStr;
    // Fase 7 #303: Optional declarative numeric badge counter on tab (`view.badge`)
    const badgeVal = view.badge;
    if (
      (typeof badgeVal === "number" && badgeVal > 0) ||
      (typeof badgeVal === "string" && badgeVal.trim() !== "")
    ) {
      const badgeEl = document.createElement("span");
      badgeEl.className = "tab-badge";
      badgeEl.textContent = String(badgeVal);
      badgeEl.setAttribute("aria-label", `${badgeVal} elemento(s)`);
      btn.appendChild(badgeEl);
    }
    const shortcutTip = idx < 9 ? `Atajo: Alt+${idx + 1} · ` : "";
    btn.title = `${shortcutTip}Clic derecho para fijar como vista inicial`;
    btn.setAttribute("aria-selected", idx === 0 ? "true" : "false");
    btn.addEventListener("click", async () => {
      await selectTabByIndex(idx);
    });
    // Fase 3 #103: Right-click any tab to pin/unpin it as the preferred initial view
    btn.addEventListener("contextmenu", async (ev) => {
      ev.preventDefault();
      if (!activeModuleId) return;
      const nextMap = { ...(hostSettings.pinned_initial_views ?? {}) };
      if (nextMap[activeModuleId] === String(view.id)) {
        delete nextMap[activeModuleId];
        showToast("info", `Se quitó '${view.title ?? view.id}' como vista inicial fija.`);
      } else {
        nextMap[activeModuleId] = String(view.id);
        showToast("success", `'${view.title ?? view.id}' fijada como vista inicial de esta app.`);
      }
      hostSettings = await invoke<GlobalSettings>("save_global_settings", {
        settings: { ...hostSettings, pinned_initial_views: nextMap },
      });
      renderAppTabs();
      Array.from(elAppTabs.children).forEach((el, i) => {
        el.setAttribute("aria-selected", activeSchema.views[i]?.id === currentViewId ? "true" : "false");
      });
    });
    elAppTabs.appendChild(btn);
  });
  syncTabDraftIndicators();
  // Fase 8 #355: Show smooth horizontal tab scroll buttons when app has > 8 tabs or overflows
  const btnL = document.getElementById("btn-tabs-scroll-left") as HTMLButtonElement | null;
  const btnR = document.getElementById("btn-tabs-scroll-right") as HTMLButtonElement | null;
  const manyTabs = activeSchema.views.length > 8;
  const syncTabScrollBtns = () => {
    const overflow = manyTabs || elAppTabs.scrollWidth > elAppTabs.clientWidth + 4;
    if (btnL) btnL.hidden = !overflow;
    if (btnR) btnR.hidden = !overflow;
  };
  requestAnimationFrame(syncTabScrollBtns);
}

function syncNavHistoryButtons() {
  const back = document.getElementById("btn-nav-back") as HTMLButtonElement | null;
  const fwd = document.getElementById("btn-nav-forward") as HTMLButtonElement | null;
  if (back) back.disabled = viewNavCursor <= 0;
  if (fwd) fwd.disabled = viewNavCursor < 0 || viewNavCursor >= viewNavHistory.length - 1;
}

function setFocusMode(on: boolean) {
  isFocusMode = on;
  document.getElementById("app")?.classList.toggle("is-focus-mode", on);
  const btn = document.getElementById("btn-focus-mode") as HTMLButtonElement | null;
  const exitBtn = document.getElementById("btn-exit-focus") as HTMLButtonElement | null;
  if (btn) btn.setAttribute("aria-pressed", on ? "true" : "false");
  if (exitBtn) exitBtn.hidden = !on;
}

function setSplitViewEnabled(on: boolean) {
  isSplitView = on && activeSchema.views.length > 1;
  const splitWrap = document.getElementById("app-content-split") as HTMLElement | null;
  const splitResizer = document.getElementById("app-split-resizer") as HTMLElement | null;
  const secPane = document.getElementById("app-content-secondary") as HTMLElement | null;
  const splitCtrls = document.getElementById("split-view-controls") as HTMLElement | null;
  const btn = document.getElementById("btn-split-view") as HTMLButtonElement | null;
  if (splitWrap) splitWrap.classList.toggle("is-split", isSplitView);
  if (splitResizer) splitResizer.hidden = !isSplitView;
  if (secPane) secPane.hidden = !isSplitView;
  if (splitCtrls) splitCtrls.hidden = !isSplitView;
  if (btn) btn.setAttribute("aria-pressed", isSplitView ? "true" : "false");
  if (isSplitView) {
    populateSplitViewSelect();
    void renderSecondarySplitView();
  } else if (secPane) {
    secPane.replaceChildren();
  }
}

function populateSplitViewSelect() {
  const sel = document.getElementById("split-secondary-select") as HTMLSelectElement | null;
  if (!sel) return;
  sel.replaceChildren();
  for (const v of activeSchema.views) {
    const opt = document.createElement("option");
    opt.value = String(v.id);
    opt.textContent = String(v.title ?? v.id);
    sel.appendChild(opt);
  }
  if (!splitSecondaryViewId || !activeSchema.views.some((v) => String(v.id) === splitSecondaryViewId)) {
    const alt = activeSchema.views.find((v) => String(v.id) !== currentViewId) ?? activeSchema.views[0];
    splitSecondaryViewId = alt ? String(alt.id) : null;
  }
  if (splitSecondaryViewId) sel.value = splitSecondaryViewId;
}

async function renderSecondarySplitView() {
  if (!isSplitView || !activeModuleId || !splitSecondaryViewId) return;
  const secPane = document.getElementById("app-content-secondary") as HTMLElement | null;
  if (!secPane) return;
  const view = activeSchema.views.find((v) => String(v.id) === splitSecondaryViewId);
  if (!view) return;
  secPane.replaceChildren();
  const hdr = document.createElement("div");
  hdr.className = "muted";
  hdr.style.marginBottom = "0.5rem";
  hdr.textContent = `Vista dividida: ${view.title ?? view.id}`;
  secPane.appendChild(hdr);
  if (view.data_action) {
    try {
      const data = await executeAction(activeModuleId, String(view.data_action), { page: 1 });
      if (data?.type === "table") {
        secPane.appendChild(
          renderSortableTable(document, String(view.title ?? view.id), data.columns ?? [], data.rows ?? [], {
            searchable: true,
            rowStyle: data.row_style,
            badgeMap: data.badge_map,
          })
        );
      } else {
        secPane.appendChild(renderVisualizationBlock(document, data));
      }
    } catch (e: any) {
      const err = document.createElement("p");
      err.className = "field-error";
      err.textContent = e?.message ?? String(e);
      secPane.appendChild(err);
    }
  } else if (view.type === "markdown") {
    secPane.appendChild(renderSearchableMarkdown(document, String(view.content ?? "")));
  } else {
    const info = document.createElement("p");
    info.className = "muted";
    info.textContent = "Seleccioná una vista de tabla, panel o Markdown para comparar en el panel derecho.";
    secPane.appendChild(info);
  }
}

document.getElementById("btn-focus-mode")?.addEventListener("click", () => setFocusMode(!isFocusMode));
document.getElementById("btn-exit-focus")?.addEventListener("click", () => setFocusMode(false));
document.getElementById("btn-split-view")?.addEventListener("click", () => setSplitViewEnabled(!isSplitView));
document.getElementById("split-secondary-select")?.addEventListener("change", (e) => {
  splitSecondaryViewId = (e.target as HTMLSelectElement).value;
  void renderSecondarySplitView();
});
document.getElementById("btn-nav-back")?.addEventListener("click", () => {
  void navigateViewHistory(-1);
});
document.getElementById("btn-nav-forward")?.addEventListener("click", () => {
  void navigateViewHistory(1);
});

// Fase 4 #187: Trigger optional `on_prefetch` hook to warm offline GET caches
document.getElementById("btn-prefetch-offline")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  showProgress(0.3, "Precargando datos para trabajar sin conexión...");
  try {
    const res = await proxy.runPrefetch(activeModuleId, activeProfileId);
    hideProgress();
    if (res?.unsupported) {
      showToast("info", "Esta aplicación no declara un hook on_prefetch(); sus consultas GET ya se cachean automáticamente.");
    } else {
      showToast("success", res?.message ?? "Datos precargados en caché local para modo sin conexión.");
    }
  } catch (e: any) {
    hideProgress();
    showToast("error", e?.message ?? String(e));
  }
});

async function navigateViewHistory(delta: -1 | 1) {
  const nextPos = viewNavCursor + delta;
  if (nextPos < 0 || nextPos >= viewNavHistory.length) return;
  viewNavCursor = nextPos;
  const targetId = viewNavHistory[viewNavCursor];
  const idx = activeSchema.views.findIndex((v) => String(v.id) === targetId);
  syncNavHistoryButtons();
  if (idx >= 0) {
    await selectTabByIndex(idx, false);
  }
}

async function selectTabByIndex(idx: number, recordHistory = true) {
  const view = activeSchema.views[idx];
  if (!view) return;
  const vid = String(view.id);
  if (recordHistory && viewNavHistory[viewNavCursor] !== vid) {
    viewNavHistory = viewNavHistory.slice(0, viewNavCursor + 1);
    viewNavHistory.push(vid);
    if (viewNavHistory.length > 30) viewNavHistory.shift();
    viewNavCursor = viewNavHistory.length - 1;
    syncNavHistoryButtons();
  }
  Array.from(elAppTabs.children).forEach((el, i) => {
    el.setAttribute("aria-selected", i === idx ? "true" : "false");
  });
  updateAppBreadcrumb(String(view.title ?? view.id));
  // Fase 9 #405: Subtle View Transition when switching declarative views (respects prefers-reduced-motion)
  const reducedMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const startVT = (document as unknown as { startViewTransition?: (cb: () => Promise<void> | void) => void })
    .startViewTransition;
  if (!reducedMotion && typeof startVT === "function") {
    startVT.call(document, () => renderView(view));
  } else {
    await renderView(view);
  }
}

// Fase 1 #43, Fase 2 #92 (retry on recoverable error) & Fase 3 #109 (desktop notification > 10 s when hidden)
async function executeAction(
  modId: string,
  action: string,
  payload: unknown,
  onRetryResult?: (res: any) => Promise<void>
): Promise<any> {
  const startedAt = Date.now();
  let shownDelayed = false;
  const delayTimer = setTimeout(() => {
    if (!isStatusBusy) {
      shownDelayed = true;
      isStatusBusy = true;
      elStatusDot.classList.remove("is-offline");
      elStatusDot.classList.add("is-busy");
      elStatusText.textContent = `Ejecutando ${action}...`;
      elStatusProgressWrap.hidden = false;
      elProgressMeter.removeAttribute("value"); // Indeterminate state
    }
  }, 400);
  try {
    const res = await proxy.runAction(modId, action, payload, activeProfileId);
    const elapsedMs = Date.now() - startedAt;
    recordActionPerfTiming(modId, action, elapsedMs, true);
    // Fase 3 #109: Optional native desktop notification when long task (>10 s) finishes while hidden
    if (elapsedMs >= 10_000 && document.hidden && typeof Notification !== "undefined") {
      if (Notification.permission === "granted") {
        new Notification("paltaforma", {
          body: `Finalizó '${action}' en ${activeSourceLabel(modId)}.`,
        });
      }
    }
    return res;
  } catch (err: any) {
    recordActionPerfTiming(modId, action, Date.now() - startedAt, false);
    // Fase 2 #92: Recoverable error toast with direct "Reintentar" button
    const msg = err?.message ?? String(err);
    const isRecoverable =
      err?.recoverable === true ||
      /timeout|tiempo límite|offline|conexión|reintent|cancelad/i.test(msg);
    if (isRecoverable) {
      showToast("error", msg, activeSourceLabel(modId), {
        label: "Reintentar",
        onClick: () => {
          void executeAction(modId, action, payload, onRetryResult).then((r) => {
            if (onRetryResult) return onRetryResult(r);
            return handleActionResponse(r);
          });
        },
      });
    }
    throw err;
  } finally {
    clearTimeout(delayTimer);
    if (shownDelayed) {
      elProgressMeter.value = 0;
    }
    hideProgress();
  }
}

async function renderView(view: any, tablePage: number = 1) {
  // Fase 1 #45: Save vertical scroll position of current view before switching
  if (activeModuleId && currentViewId) {
    scrollByViewKey.set(`${activeModuleId}:${activeProfileId}:${currentViewId}`, window.scrollY);
  }
  hoveredDropTarget = null;
  if (currentViewCleanup) {
    await currentViewCleanup();
    currentViewCleanup = null;
  }
  hideProgress();
  elAppContent.replaceChildren();
  if (!activeModuleId) return;
  const modId = activeModuleId;
  currentViewId = String(view.id ?? "");
  const viewKey = `${modId}:${activeProfileId}:${currentViewId}`;
  lastTabByInstance.set(`${modId}::${activeProfileId}`, currentViewId);

  const restoreScroll = () => {
    const savedY = scrollByViewKey.get(viewKey) ?? 0;
    if (savedY > 0) {
      requestAnimationFrame(() => window.scrollTo(0, savedY));
    }
  };

  if (Array.isArray(view.header_actions) && view.header_actions.length > 0) {
    const bar = docActionBar(modId, view.header_actions);
    elAppContent.appendChild(bar);
  }

  if (view.type === "form") {
    const outputSlot = document.createElement("div");
    outputSlot.className = "action-output-slot";

    const { element, cleanup } = renderDeclarativeForm(
      document,
      view.input_schema,
      view.submit_label ?? "Guardar",
      {
        pickOpen: async (extensions, multiple) => {
          const resp = await proxy.invokeHostCapability(
            modId,
            "native.files",
            "pick_open",
            { extensions, multiple: Boolean(multiple) },
            activeProfileId
          );
          if (!resp.ok) {
            showToast("error", resp.error?.message ?? "No se pudo abrir el selector.");
            return null;
          }
          const data = resp.data as { cancelled: boolean; files: PickedFilePayload[] };
          if (data.cancelled || data.files.length === 0) return null;
          return multiple ? data.files : data.files[0];
        },
        release: async (fileHandle) => {
          await proxy.invokeHostCapability(
            modId,
            "native.files",
            "release",
            { file_handle: fileHandle },
            activeProfileId
          );
        },
        previewCsv: async (fileHandle) => {
          const resp = await proxy.invokeHostCapability(
            modId,
            "native.files",
            "preview_csv",
            { file_handle: fileHandle },
            activeProfileId
          );
          return resp.ok ? (resp.data as CsvPreviewData) : null;
        },
      },
      async (payload) => {
        try {
          const res = await executeAction(modId, view.action, payload);
          await handleActionResponse(res, outputSlot);
        } catch (err: any) {
          showToast("error", err?.message ?? String(err));
        }
      },
      {
        draftKey: viewKey,
        onDirtyChange: (dirty) => {
          if (dirty) dirtyDraftViews.add(viewKey);
          else dirtyDraftViews.delete(viewKey);
          syncTabDraftIndicators();
        },
        // Fase 6 #262: Python-action-backed autocomplete suggestions
        onAutocomplete: async (actionName, query) => {
          const res = await executeAction(modId, actionName, { query });
          if (Array.isArray(res)) return res;
          if (Array.isArray(res?.suggestions)) return res.suggestions;
          if (Array.isArray(res?.items)) return res.items;
          return [];
        },
        onRegisterDropTarget: (el, accept, applyFiles) => {
          el.addEventListener("mouseenter", () => {
            hoveredDropTarget = { el, accept, applyFiles };
          });
          el.addEventListener("mouseleave", () => {
            if (hoveredDropTarget?.el === el) hoveredDropTarget = null;
          });
        },
      }
    );
    currentViewCleanup = cleanup;
    elAppContent.append(element, outputSlot);
    restoreScroll();
    return;
  }

  if (view.type === "data_table") {
    try {
      // Fase 3 #142: Use prefetched page if already cached, then silently prefetch next page
      const cacheKey = `${modId}:${activeProfileId}:${view.id}:p${tablePage}`;
      const res = tablePagePrefetchCache.has(cacheKey)
        ? tablePagePrefetchCache.get(cacheKey)
        : await executeAction(modId, view.data_action, { page: tablePage });
      tablePagePrefetchCache.delete(cacheKey);

      if (res?.type === "table") {
        const tbl = renderSortableTable(
          document,
          String(view.title ?? "Tabla"),
          res.columns ?? [],
          res.rows ?? [],
          {
            storageKey: `${modId}:${view.id}`,
            rowActions: res.row_actions ?? view.row_actions,
            bulkActions: res.bulk_actions ?? view.bulk_actions,
            onRowAction: async (actName, rowPayload) => {
              try {
                const actRes = await executeAction(modId, actName, rowPayload);
                await handleActionResponse(actRes);
              } catch (err: any) {
                showToast("error", err?.message ?? String(err));
              }
            },
            // Fase 7 #311: Inline editable cells dispatch declared action back to Python
            onCellEdit: async (editPayload) => {
              if (!editPayload.action) return;
              try {
                const actRes = await executeAction(modId, editPayload.action, editPayload);
                await handleActionResponse(actRes);
              } catch (err: any) {
                showToast("error", err?.message ?? String(err));
              }
            },
            onBulkAction: async (actName, bulkPayload) => {
              try {
                const actRes = await executeAction(modId, actName, bulkPayload);
                await handleActionResponse(actRes);
              } catch (err: any) {
                showToast("error", err?.message ?? String(err));
              }
            },
          }
        );
        elAppContent.appendChild(tbl);

        if (res.has_more) {
          const nextKey = `${modId}:${activeProfileId}:${view.id}:p${tablePage + 1}`;
          void proxy
            .runAction(modId, view.data_action, { page: tablePage + 1 }, activeProfileId)
            .then((nextRes) => {
              if (nextRes?.type === "table") tablePagePrefetchCache.set(nextKey, nextRes);
            })
            .catch(() => {});
        }

        if (tablePage > 1 || res.has_more) {
          const pager = document.createElement("div");
          pager.className = "pagination-bar";

          const btnPrev = document.createElement("button");
          btnPrev.type = "button";
          btnPrev.className = "btn btn-sm";
          btnPrev.textContent = "← Anterior";
          btnPrev.disabled = tablePage <= 1;
          btnPrev.addEventListener("click", () => renderView(view, tablePage - 1));

          const pageLbl = document.createElement("span");
          pageLbl.className = "muted";
          pageLbl.textContent = `Página ${tablePage}`;

          const btnNext = document.createElement("button");
          btnNext.type = "button";
          btnNext.className = "btn btn-sm";
          btnNext.textContent = "Siguiente →";
          btnNext.disabled = !res.has_more;
          btnNext.addEventListener("click", () => renderView(view, tablePage + 1));

          pager.append(btnPrev, pageLbl, btnNext);
          elAppContent.appendChild(pager);
        }
      }
    } catch (err: any) {
      showToast("error", err?.message ?? String(err));
    }
    restoreScroll();
    return;
  }

  if (
    view.type === "dashboard" ||
    view.type === "cards" ||
    view.type === "key_value" ||
    view.type === "chart" ||
    view.type === "calendar_heatmap" ||
    view.type === "funnel" ||
    view.type === "gauge" ||
    view.type === "diff" ||
    view.type === "progress_list" ||
    view.type === "timeline"
  ) {
    try {
      const block = view.data_action ? await executeAction(modId, view.data_action, {}) : view;
      if (block) {
        elAppContent.appendChild(
          renderVisualizationBlock(document, block, {
            storageKey: `${modId}:${view.id}`,
            onExportMarkdownPdf: async (title, md) => {
              await exportMarkdownToPdf(title, md);
            },
            onRowAction: async (actName, rowPayload) => {
              try {
                const actRes = await executeAction(modId, actName, rowPayload);
                await handleActionResponse(actRes);
              } catch (err: any) {
                showToast("error", err?.message ?? String(err));
              }
            },
            // Fase 7 #311: Inline editable cells dispatch declared action back to Python
            onCellEdit: async (editPayload) => {
              if (!editPayload.action) return;
              try {
                const actRes = await executeAction(modId, editPayload.action, editPayload);
                await handleActionResponse(actRes);
              } catch (err: any) {
                showToast("error", err?.message ?? String(err));
              }
            },
          })
        );
      }
    } catch (err: any) {
      showToast("error", err?.message ?? String(err));
    }
    restoreScroll();
    return;
  }

  if (view.type === "markdown") {
    const content = view.data_action
      ? (await executeAction(modId, view.data_action, {}))?.content ?? ""
      : view.content ?? "";
    elAppContent.appendChild(
      renderSearchableMarkdown(document, String(content), {
        title: String(view.title ?? activeSourceLabel()),
        onExportPdf: async (title, md) => {
          await exportMarkdownToPdf(title, md);
        },
      })
    );
    restoreScroll();
  }

  // Fase 10 #461: Declarative Kanban board view
  if (view.type === "kanban") {
    const kData = view.data_action
      ? await executeAction(modId, view.data_action, {})
      : view.data ?? {};
    const columns = Array.isArray(kData?.columns) ? kData.columns : view.columns ?? [];
    const cards = Array.isArray(kData?.cards) ? kData.cards : view.cards ?? [];
    elAppContent.appendChild(
      renderKanbanBoard(
        document,
        {
          title: view.title ? String(view.title) : undefined,
          columns,
          cards,
        },
        async (cardId: string, toColumn: string) => {
          if (!view.move_action) return;
          const res = await executeAction(modId, String(view.move_action), {
            id: cardId,
            card_id: cardId,
            column: toColumn,
          });
          await handleActionResponse(res);
          await renderView(view, tablePage);
        }
      )
    );
    restoreScroll();
  }

  // Fase 10 #462: Declarative monthly Calendar view
  if (view.type === "calendar") {
    const cData = view.data_action
      ? await executeAction(modId, view.data_action, {})
      : view.data ?? {};
    const events = Array.isArray(cData?.events) ? cData.events : view.events ?? [];
    const rawYm = String(cData?.month ?? view.initial_month ?? "");
    const ymMatch = /^(\d{4})-(\d{1,2})$/.exec(rawYm);
    const year = typeof cData?.year === "number" ? cData.year : ymMatch ? Number(ymMatch[1]) : undefined;
    const month =
      typeof cData?.month === "number" ? cData.month : ymMatch ? Number(ymMatch[2]) : undefined;
    elAppContent.appendChild(
      renderCalendarView(
        document,
        {
          title: view.title ? String(view.title) : undefined,
          year,
          month,
          events,
        },
        view.select_action
          ? async (evItem) => {
              const res = await executeAction(modId, String(view.select_action), { event: evItem });
              await handleActionResponse(res);
            }
          : undefined
      )
    );
    restoreScroll();
  }
}

async function exportMarkdownToPdf(title: string, markdown: string) {
  try {
    const slug =
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "documento";
    const res = await invoke<{ exported: boolean; cancelled: boolean; page_count?: number }>(
      "export_markdown_pdf_dialog",
      {
        title,
        markdown,
        suggestedName: `${slug}.pdf`,
      }
    );
    if (res.exported) {
      showToast("success", `PDF exportado con @platform/report:1.0 (${res.page_count ?? 1} pág.).`);
    }
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
}

function docActionBar(modId: string, headerActions: any[]): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "view-actions-bar";
  for (const act of headerActions) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn";
    btn.textContent = String(act.label);
    btn.addEventListener("click", async () => {
      try {
        const res = await executeAction(modId, act.action, {});
        await handleActionResponse(res);
      } catch (err: any) {
        showToast("error", err?.message ?? String(err));
      }
    });
    bar.appendChild(btn);
  }
  return bar;
}

function renderPrintPresetsSelect(presets: PrintPreset[]) {
  const sel = document.getElementById("preview-preset-select") as HTMLSelectElement;
  sel.replaceChildren();
  const def = document.createElement("option");
  def.value = "";
  def.textContent = "Personalizado";
  sel.appendChild(def);
  presets.forEach((pr, idx) => {
    const opt = document.createElement("option");
    opt.value = String(idx);
    opt.textContent = `${pr.name} (${pr.paper})`;
    sel.appendChild(opt);
  });
}

async function refreshBrandLogoPreview() {
  if (brandLogoBlobUrl) {
    URL.revokeObjectURL(brandLogoBlobUrl);
    brandLogoBlobUrl = null;
  }
  elBrandLogoPreview.hidden = true;
  elBtnRemoveLogo.hidden = true;
  if (!activeModuleId) return;
  try {
    const res = await invoke<{ present: boolean; mime?: string; data_base64?: string }>(
      "read_profile_logo",
      { moduleId: activeModuleId, profileId: activeProfileId }
    );
    if (!res.present || !res.data_base64) return;
    const bin = atob(res.data_base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    brandLogoBlobUrl = URL.createObjectURL(new Blob([bytes], { type: res.mime ?? "image/png" }));
    elBrandLogoPreview.src = brandLogoBlobUrl;
    elBrandLogoPreview.hidden = false;
    elBtnRemoveLogo.hidden = false;
  } catch {
    // ignore missing logo
  }
}

async function persistLastPrintChoices() {
  if (!activeModuleId || !activePrintProfile) return;
  const paper = (document.getElementById("preview-paper") as HTMLSelectElement).value;
  const pdfStandard = (document.getElementById("preview-standard") as HTMLSelectElement).value;
  const sel = document.getElementById("preview-preset-select") as HTMLSelectElement;
  const presets = activePrintProfile.presets ?? [];
  const chosenPreset = sel.value !== "" ? presets[Number(sel.value)]?.name ?? null : null;
  activePrintProfile = {
    ...activePrintProfile,
    paper,
    pdf_standard: pdfStandard,
    last_preset: chosenPreset,
  };
  await invoke("save_print_profile", {
    moduleId: activeModuleId,
    profileId: activeProfileId,
    profile: activePrintProfile,
  }).catch(() => {});
}

async function openPrintPreviewModal(job: ActivePrintJob | null) {
  if (!activeModuleId) return;
  activePrintJob = job;
  if (job) {
    // Fase 6 #251: Remember latest report per (moduleId, profileId) for 1-click reopen
    lastReportJobByKey.set(`${activeModuleId}::${activeProfileId}`, { ...job });
    syncLastReportButton();
  }

  // Fase 6 #276: Populate system printers selector from CUPS / OS spooler
  const printerSel = document.getElementById("preview-printer") as HTMLSelectElement | null;
  if (printerSel) {
    invoke<Array<{ name: string; is_default: boolean; status: string }>>("list_system_printers_cmd")
      .then((printers) => {
        const prevVal = printerSel.value;
        printerSel.replaceChildren();
        const defOpt = document.createElement("option");
        defOpt.value = "";
        defOpt.textContent = "Predeterminada del SO";
        printerSel.appendChild(defOpt);
        for (const pr of printers) {
          const opt = document.createElement("option");
          opt.value = pr.name;
          opt.textContent = pr.is_default ? `${pr.name} (predeterminada)` : pr.name;
          printerSel.appendChild(opt);
        }
        if (prevVal && printers.some((p) => p.name === prevVal)) {
          printerSel.value = prevVal;
        }
      })
      .catch(() => {});
  }

  const pp = await invoke<PrintProfile>("get_print_profile", {
    moduleId: activeModuleId,
    profileId: activeProfileId,
  });
  activePrintProfile = pp;

  (document.getElementById("brand-org") as HTMLInputElement).value = pp.organization ?? "";
  (document.getElementById("brand-sub") as HTMLInputElement).value = pp.subtitle ?? "";
  (document.getElementById("brand-footer") as HTMLInputElement).value = pp.footer ?? "";
  (document.getElementById("brand-logo") as HTMLInputElement).value = pp.logo_slot ?? "";
  const brandFontEl = document.getElementById("brand-font-family") as HTMLSelectElement | null;
  const fontFam = pp.font_family || "sans";
  if (brandFontEl) brandFontEl.value = fontFam;
  const prevFontEl = document.getElementById("preview-font-family") as HTMLSelectElement | null;
  if (prevFontEl) prevFontEl.value = fontFam;
  const fontSize = String(pp.font_size_pt ?? 10);
  const brandSizeEl = document.getElementById("brand-font-size") as HTMLInputElement | null;
  if (brandSizeEl) brandSizeEl.value = fontSize;
  const prevSizeEl = document.getElementById("preview-font-size") as HTMLSelectElement | HTMLInputElement | null;
  if (prevSizeEl) prevSizeEl.value = fontSize;
  const fitWidthEl = document.getElementById("preview-fit-width") as HTMLInputElement | null;
  if (fitWidthEl) fitWidthEl.checked = Boolean(pp.fit_to_page_width);
  const brandLineEl = document.getElementById("brand-line-spacing") as HTMLInputElement | null;
  if (brandLineEl) brandLineEl.value = String(pp.line_spacing ?? 0.65);
  const brandHeadScaleEl = document.getElementById("brand-heading-scale") as HTMLInputElement | null;
  if (brandHeadScaleEl) brandHeadScaleEl.value = String(pp.heading_scale ?? 1.2);
  const setVal = (id: string, v: string) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el) el.value = v;
  };
  setVal("brand-header-left", pp.header_left ?? "");
  setVal("brand-header-center", pp.header_center ?? "");
  setVal("brand-header-right", pp.header_right ?? "");
  setVal("brand-footer-left", pp.footer_left ?? "");
  setVal("brand-footer-center", pp.footer_center ?? "");
  setVal("brand-footer-right", pp.footer_right ?? "");
  const hDivEl = document.getElementById("brand-header-divider") as HTMLInputElement | null;
  if (hDivEl) hDivEl.checked = pp.header_divider !== false;
  const fDivEl = document.getElementById("brand-footer-divider") as HTMLInputElement | null;
  if (fDivEl) fDivEl.checked = pp.footer_divider !== false;
  const brandAccentEl = document.getElementById("brand-accent-color") as HTMLInputElement | null;
  if (brandAccentEl) brandAccentEl.value = pp.accent_color || "#2d6a4f";
  // Fase 10 #476 & #478: Logo layout studio & saved named brandings per profile
  const logoAlignEl = document.getElementById("brand-logo-align") as HTMLSelectElement | null;
  if (logoAlignEl) logoAlignEl.value = pp.logo_align || "left";
  const logoHeightEl = document.getElementById("brand-logo-height") as HTMLInputElement | null;
  const logoHeightOut = document.getElementById("brand-logo-height-out") as HTMLOutputElement | null;
  const hMm = Number(pp.logo_height_mm) || 14;
  if (logoHeightEl) logoHeightEl.value = String(hMm);
  if (logoHeightOut) logoHeightOut.textContent = String(hMm);
  renderNamedBrandingsSelect(pp);
  (document.getElementById("preview-paper") as HTMLSelectElement).value = pp.paper || "a4";
  // Fase 1 #28: Restore last PDF standard & preset remembered for this profile
  (document.getElementById("preview-standard") as HTMLSelectElement).value = pp.pdf_standard || "1.7";
  const wmSel = document.getElementById("preview-watermark") as HTMLSelectElement;
  const wmCustom = document.getElementById("preview-watermark-custom") as HTMLInputElement | null;
  const knownWms = ["", "BORRADOR", "COPIA", "CONFIDENCIAL"];
  if (pp.watermark && !knownWms.includes(pp.watermark)) {
    wmSel.value = "__custom__";
    if (wmCustom) {
      wmCustom.value = pp.watermark;
      wmCustom.hidden = false;
    }
  } else {
    wmSel.value = pp.watermark ?? "";
    if (wmCustom) {
      wmCustom.value = "";
      wmCustom.hidden = true;
    }
  }
  const wmOp = document.getElementById("preview-watermark-opacity") as HTMLInputElement | null;
  if (wmOp) wmOp.value = String(Math.round((pp.watermark_opacity ?? 0.15) * 100));
  const pgNumEl = document.getElementById("preview-page-numbers") as HTMLInputElement | null;
  if (pgNumEl) pgNumEl.checked = pp.show_page_numbers !== false;
  (document.getElementById("preview-zoom") as HTMLSelectElement).value = "fit";
  previewRenderer.setZoom("fit");
  (document.getElementById("preview-branding") as HTMLInputElement).checked =
    pp.include_branding !== false;
  renderPrintPresetsSelect(pp.presets ?? []);
  if (pp.last_preset && pp.presets) {
    const idx = pp.presets.findIndex((pr) => pr.name === pp.last_preset);
    if (idx >= 0) {
      (document.getElementById("preview-preset-select") as HTMLSelectElement).value = String(idx);
    }
  }
  await refreshBrandLogoPreview();
  await refreshBrandSignaturePreview();

  const btnExport = document.getElementById("btn-preview-export") as HTMLButtonElement;
  const btnRefresh = document.getElementById("btn-preview-refresh") as HTMLButtonElement;
  const btnPrint = document.getElementById("btn-preview-print") as HTMLButtonElement;
  btnExport.hidden = !job;
  btnRefresh.hidden = !job;
  btnPrint.hidden = !job;
  elPreviewMetaBadge.hidden = true;

  previewRenderer.clear();
  if (!dlgPrintPreview.open) {
    dlgPrintPreview.showModal();
  }
  if (job) {
    await refreshPrintPreview();
  } else {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent =
      "Configurá el membrete, presets y formato de papel predeterminado para este perfil. Cuando la aplicación genere una vista previa, aparecerá acá.";
    elPreviewPagesContainer.appendChild(p);
  }
}

function getActiveWatermarkText(): string | null {
  const sel = (document.getElementById("preview-watermark") as HTMLSelectElement | null)?.value ?? "";
  if (sel === "__custom__") {
    const custom = (document.getElementById("preview-watermark-custom") as HTMLInputElement | null)?.value.trim();
    return custom || null;
  }
  return sel || null;
}

function getActiveWatermarkOpacity(): number {
  const raw = Number((document.getElementById("preview-watermark-opacity") as HTMLInputElement | null)?.value ?? 15);
  return Math.max(0.05, Math.min(0.5, (Number.isFinite(raw) ? raw : 15) / 100));
}

async function refreshBrandSignaturePreview() {
  const img = document.getElementById("brand-signature-preview") as HTMLImageElement | null;
  const btnRem = document.getElementById("btn-remove-signature") as HTMLButtonElement | null;
  if (brandSignatureBlobUrl) {
    URL.revokeObjectURL(brandSignatureBlobUrl);
    brandSignatureBlobUrl = null;
  }
  if (img) img.hidden = true;
  if (btnRem) btnRem.hidden = true;
  if (!activeModuleId || !img || !btnRem) return;
  try {
    const res = await invoke<{ present: boolean; mime?: string; data_base64?: string }>(
      "read_profile_signature",
      { moduleId: activeModuleId, profileId: activeProfileId }
    );
    if (!res.present || !res.data_base64) return;
    const bin = atob(res.data_base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    brandSignatureBlobUrl = URL.createObjectURL(new Blob([bytes], { type: res.mime ?? "image/png" }));
    img.src = brandSignatureBlobUrl;
    img.hidden = false;
    btnRem.hidden = false;
  } catch {
    // ignore missing signature
  }
}

function getActiveDirectPrintStyleOptions() {
  const fontFamily =
    (document.getElementById("preview-font-family") as HTMLSelectElement | null)?.value ||
    (document.getElementById("brand-font-family") as HTMLSelectElement | null)?.value ||
    "sans";
  const fontSizePt = Math.max(
    7.5,
    Math.min(
      16,
      Number(
        (document.getElementById("preview-font-size") as HTMLInputElement | null)?.value ??
          (document.getElementById("brand-font-size") as HTMLInputElement | null)?.value
      ) || 10
    )
  );
  const lineSpacing = Math.max(
    0.45,
    Math.min(
      1.5,
      Number((document.getElementById("brand-line-spacing") as HTMLInputElement | null)?.value) ||
        0.65
    )
  );
  const headingScale = Math.max(
    1.0,
    Math.min(
      1.8,
      Number((document.getElementById("brand-heading-scale") as HTMLInputElement | null)?.value) ||
        1.2
    )
  );
  const gv = (id: string) =>
    (document.getElementById(id) as HTMLInputElement | null)?.value ?? "";
  return {
    font_family: fontFamily,
    font_size_pt: fontSizePt,
    line_spacing: lineSpacing,
    heading_scale: headingScale,
    header_left: gv("brand-header-left"),
    header_center: gv("brand-header-center"),
    header_right: gv("brand-header-right"),
    footer_left: gv("brand-footer-left"),
    footer_center: gv("brand-footer-center"),
    footer_right: gv("brand-footer-right"),
    header_divider:
      (document.getElementById("brand-header-divider") as HTMLInputElement | null)?.checked !==
      false,
    footer_divider:
      (document.getElementById("brand-footer-divider") as HTMLInputElement | null)?.checked !==
      false,
    fit_to_page_width: Boolean(
      (document.getElementById("preview-fit-width") as HTMLInputElement | null)?.checked
    ),
    logo_align:
      ((document.getElementById("brand-logo-align") as HTMLSelectElement | null)?.value as
        | "left"
        | "center"
        | "right") || "left",
    logo_height_mm: Math.max(
      6,
      Math.min(
        32,
        Number((document.getElementById("brand-logo-height") as HTMLInputElement | null)?.value) ||
          14
      )
    ),
  };
}

async function refreshPrintPreview() {
  if (!activeModuleId || !activePrintJob) return;
  const paper = (document.getElementById("preview-paper") as HTMLSelectElement).value;
  const pdfStandard = (document.getElementById("preview-standard") as HTMLSelectElement).value;
  const watermark = getActiveWatermarkText();
  const watermarkOpacity = getActiveWatermarkOpacity();
  const showPageNumbers =
    (document.getElementById("preview-page-numbers") as HTMLInputElement | null)?.checked !== false;
  const includeBranding = (document.getElementById("preview-branding") as HTMLInputElement).checked;
  const margins =
    (document.getElementById("preview-margins") as HTMLSelectElement | null)?.value || "normal";
  const directStyle = getActiveDirectPrintStyleOptions();
  const start = activePrintJob.startPage;
  const end = start + 9;

  // Fase 1 #30: Non-flicker compiling indicator
  elPreviewPagesContainer.classList.add("is-compiling");
  void persistLastPrintChoices();

  let resp: CapabilityResponse;
  try {
    resp = await proxy.invokeHostCapability(
      activeModuleId,
      "native.typst",
      "render_preview",
      {
        template: activePrintJob.template,
        data: activePrintJob.data,
        page_range: [start, end],
        options: {
          title: activePrintJob.title,
          paper,
          pdf_standard: pdfStandard,
          include_branding: includeBranding,
          watermark,
          watermark_opacity: watermarkOpacity,
          show_page_numbers: showPageNumbers,
          margins,
          ...directStyle,
        },
      },
      activeProfileId
    );
  } finally {
    elPreviewPagesContainer.classList.remove("is-compiling");
  }

  if (!resp.ok) {
    showToast("error", resp.error?.message ?? "No se pudo generar la vista previa.");
    return;
  }

  const data = resp.data as {
    page_count: number;
    pages: PreviewPage[];
    estimated_pdf_bytes?: number | null;
    pdf_standard?: string;
    standard_compliant?: boolean;
    glyph_warnings?: string[];
    page_width_mm?: number;
    page_height_mm?: number;
    ua1_checklist?: {
      ready: boolean;
      checks: Array<{ id: string; label: string; passed: boolean }>;
    };
  };
  activePrintJob.totalPages = data.page_count;
  previewRenderer.renderPages(data.pages, data.page_count);

  // Fase 8 #376: Display green PDF/UA-1 accessibility readiness checklist
  const ua1Box = document.getElementById("preview-ua1-checklist") as HTMLElement | null;
  if (ua1Box) {
    if (pdfStandard === "ua-1" && data.ua1_checklist) {
      ua1Box.replaceChildren();
      const hdr = document.createElement("strong");
      hdr.textContent = data.ua1_checklist.ready
        ? "✓ Accesibilidad PDF/UA-1 verificada:"
        : "⚠ Revisión PDF/UA-1:";
      const ul = document.createElement("ul");
      ul.style.margin = "0.25rem 0 0 1.1rem";
      for (const chk of data.ua1_checklist.checks) {
        const li = document.createElement("li");
        li.textContent = `${chk.passed ? "✓" : "✗"} ${chk.label}`;
        ul.appendChild(li);
      }
      ua1Box.append(hdr, ul);
      ua1Box.hidden = false;
    } else {
      ua1Box.hidden = true;
    }
  }

  // Fase 7 #327: Show thermal paper mm ruler & estimated total roll length for 58mm / 80mm tickets
  const ticketRulerEl = document.getElementById("preview-ticket-ruler") as HTMLElement | null;
  if (ticketRulerEl) {
    if (paper === "ticket-58mm" || paper === "ticket-80mm") {
      const wMm = data.page_width_mm ?? (paper === "ticket-58mm" ? 58 : 80);
      const hMm = data.page_height_mm ?? 200;
      const totalRollMm = Math.round(hMm * Math.max(1, data.page_count));
      ticketRulerEl.textContent = `📏 Rollo térmico ${wMm.toFixed(0)} mm · Largo estimado: ${totalRollMm} mm (${(totalRollMm / 10).toFixed(1)} cm) · ${data.page_count} tramo(s) · 0 mm |----| ${Math.round(wMm / 2)} mm |----| ${wMm.toFixed(0)} mm`;
      ticketRulerEl.hidden = false;
    } else {
      ticketRulerEl.hidden = true;
    }
  }

  // Fase 5 #230: Surface missing glyph/emoji warnings before exporting PDF
  const glyphWarnEl = document.getElementById("preview-glyph-warnings") as HTMLElement | null;
  if (glyphWarnEl) {
    const gw = data.glyph_warnings ?? [];
    if (gw.length > 0) {
      glyphWarnEl.textContent = `⚠ Símbolos o emojis posiblemente ausentes en la fuente embebida del PDF: ${gw.join(", ")}.`;
      glyphWarnEl.hidden = false;
    } else {
      glyphWarnEl.hidden = true;
    }
  }

  // #58 Estimated PDF size + standard compliance badge
  const stdLabel =
    data.pdf_standard === "a-2b"
      ? "PDF/A-2b"
      : data.pdf_standard === "ua-1"
        ? "PDF/UA-1"
        : "PDF 1.7";
  const compMark = data.standard_compliant === false ? "⚠" : "✓";
  const sizeTxt =
    typeof data.estimated_pdf_bytes === "number"
      ? ` · ~${formatBytes(data.estimated_pdf_bytes)}`
      : "";
  elPreviewMetaBadge.textContent = `${stdLabel} ${compMark} · ${data.page_count} pág.${sizeTxt}`;
  elPreviewMetaBadge.hidden = false;

  const btnPrev = document.getElementById("btn-preview-prev") as HTMLButtonElement;
  const btnNext = document.getElementById("btn-preview-next") as HTMLButtonElement;
  btnPrev.hidden = start <= 1;
  btnNext.hidden = start + data.pages.length - 1 >= data.page_count;
}

async function handleActionResponse(res: any, outputSlot?: HTMLElement) {
  if (!res) return;
  // Fase 5 #214: Cooperative Undo Toast when Python returns `undo_action`
  const undoAction =
    typeof res.undo_action === "string" && res.undo_action.trim() && activeModuleId
      ? {
          label: typeof res.undo_label === "string" ? res.undo_label : "Deshacer",
          onClick: () => {
            if (!activeModuleId) return;
            void executeAction(
              activeModuleId,
              res.undo_action,
              (res.undo_payload && typeof res.undo_payload === "object" ? res.undo_payload : {}) as Record<
                string,
                unknown
              >
            )
              .then((undoRes) => handleActionResponse(undoRes, outputSlot))
              .catch((e: any) => showToast("error", e?.message ?? String(e)));
          },
        }
      : undefined;

  if (res.type === "notification") {
    showToast(res.level ?? "info", String(res.message ?? ""), undefined, undoAction);
  } else if (res.type === "print_preview") {
    await openPrintPreviewModal({
      template: String(res.template ?? "@platform/report:1.0"),
      data: res.data ?? {},
      suggested_name: String(res.suggested_name ?? "informe.pdf"),
      title: String(res.options?.title ?? res.data?.title ?? "Informe"),
      startPage: 1,
      totalPages: 1,
    });
  } else if (
    outputSlot &&
    [
      "dashboard",
      "cards",
      "key_value",
      "chart",
      "progress_list",
      "timeline",
      "markdown",
      "table",
      "diff",
    ].includes(res.type)
  ) {
    outputSlot.replaceChildren(renderVisualizationBlock(document, res));
    if (res.notice) {
      showToast("success", String(res.notice), undefined, undoAction);
    }
  }
  if (
    Array.isArray(res.refresh_views) &&
    currentViewId &&
    res.refresh_views.includes(currentViewId)
  ) {
    const view = activeSchema.views.find((v) => v.id === currentViewId);
    if (view) await renderView(view);
  }
}

function openBootstrapModal(status: BootstrapStatus) {
  const txt = document.getElementById("bootstrap-status-text") as HTMLElement;
  const startBtn = document.getElementById("btn-bootstrap-start") as HTMLButtonElement;
  const verifiedCount = Math.max(0, status.total_artifacts - status.missing_artifacts.length);
  if (verifiedCount > 0 && verifiedCount < status.total_artifacts) {
    // Fase 1 #44: 1-click resume highlighting already SHA-256-verified artifacts
    txt.textContent = `Ya tenés ${verifiedCount} de ${status.total_artifacts} archivos verificados por SHA-256 (Pyodide ${status.pyodide_version}). Podés continuar desde donde quedó.`;
    startBtn.textContent = `Continuar desde donde quedó (${verifiedCount}/${status.total_artifacts} listos)`;
  } else {
    txt.textContent = `Faltan ${status.missing_artifacts.length} de ${status.total_artifacts} archivos (Pyodide ${status.pyodide_version}).`;
    startBtn.textContent = "Descargar ahora";
  }
  if (!dlgBootstrap.open) dlgBootstrap.showModal();
}

function renderProfilesModal() {
  const mod = getActiveModuleRecord();
  const listEl = document.getElementById("profiles-list") as HTMLElement;
  listEl.replaceChildren();
  if (!mod) return;

  const profs = Object.values(mod.profiles ?? {});
  // Fase 7 #321: Populate merge source profile selector with sibling profiles
  const mergeSrcSel = document.getElementById("merge-source-profile") as HTMLSelectElement | null;
  if (mergeSrcSel) {
    mergeSrcSel.replaceChildren();
    for (const p of profs) {
      if (p.profile_id === activeProfileId) continue;
      const opt = document.createElement("option");
      opt.value = p.profile_id;
      opt.textContent = `${p.label} (${p.profile_id})`;
      mergeSrcSel.appendChild(opt);
    }
    if (mergeSrcSel.options.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "(Creá otro perfil para fusionar)";
      mergeSrcSel.appendChild(opt);
    }
  }
  for (const p of profs) {
    const li = document.createElement("li");
    li.className = "profile-row";

    const info = document.createElement("span");
    info.className = "inline-actions";
    const dot = document.createElement("span");
    dot.className = "profile-dot";
    dot.style.backgroundColor = p.color || "#2d6a4f";
    const lblText = document.createElement("span");
    const prefixEmoji = p.emoji ? `${p.emoji} ` : "";
    lblText.textContent =
      p.profile_id === activeProfileId
        ? `${prefixEmoji}${p.label} (${p.profile_id}) — Activo`
        : `${prefixEmoji}${p.label} (${p.profile_id})`;
    info.append(dot, lblText);
    if (p.notes) {
      const noteEl = document.createElement("span");
      noteEl.className = "muted";
      noteEl.style.fontSize = "0.78rem";
      noteEl.textContent = `· ${p.notes}`;
      info.appendChild(noteEl);
    }

    const actions = document.createElement("div");
    actions.className = "inline-actions";

    // Fase 2 #72 & Fase 3 #124: Edit profile emoji/short tag and free-form notes
    const btnMeta = document.createElement("button");
    btnMeta.type = "button";
    btnMeta.className = "btn btn-sm btn-ghost";
    btnMeta.textContent = "Etiqueta / Nota";
    btnMeta.addEventListener("click", async () => {
      const nextEmoji = window.prompt(
        "Emoji o etiqueta corta para el perfil (ej.: 🏢, EST):",
        p.emoji ?? ""
      );
      if (nextEmoji === null) return;
      const nextNotes = window.prompt(
        "Nota o descripción breve del perfil (opcional):",
        p.notes ?? ""
      );
      if (nextNotes === null) return;
      try {
        await invoke("update_app_profile_meta", {
          moduleId: mod.module_id,
          profileId: p.profile_id,
          emoji: nextEmoji.trim() || null,
          notes: nextNotes.trim() || null,
        });
        await refreshModules();
        renderProfilesModal();
        showToast("success", `Metadatos guardados para '${p.label}'.`);
      } catch (e: any) {
        showToast("error", e?.message ?? String(e));
      }
    });
    actions.appendChild(btnMeta);

    // Fase 4 #175: Archive profile (read-only) toggle
    const btnArchive = document.createElement("button");
    btnArchive.type = "button";
    btnArchive.className = p.archived ? "btn btn-sm badge-warn" : "btn btn-sm btn-ghost";
    btnArchive.textContent = p.archived ? "🔒 Archivado" : "Archivar";
    btnArchive.title = "Bloquear escrituras en este perfil sin eliminarlo";
    btnArchive.addEventListener("click", async () => {
      try {
        await invoke("set_profile_archived_cmd", {
          moduleId: mod.module_id,
          profileId: p.profile_id,
          archived: !p.archived,
        });
        await refreshModules();
        renderProfilesModal();
        showToast(
          "info",
          !p.archived
            ? `Perfil '${p.label}' archivado en modo solo lectura.`
            : `Perfil '${p.label}' desarchivado.`
        );
      } catch (e: any) {
        showToast("error", e?.message ?? String(e));
      }
    });
    actions.appendChild(btnArchive);

    // Fase 4 #190: Per-profile always-offline toggle
    const btnProfOff = document.createElement("button");
    btnProfOff.type = "button";
    btnProfOff.className = p.always_offline ? "btn btn-sm badge-warn" : "btn btn-sm btn-ghost";
    btnProfOff.textContent = p.always_offline ? "⊘ Siempre offline" : "Red permitida";
    btnProfOff.title = "Marcar este perfil como siempre sin conexión";
    btnProfOff.addEventListener("click", async () => {
      try {
        await invoke("set_profile_offline_cmd", {
          moduleId: mod.module_id,
          profileId: p.profile_id,
          alwaysOffline: !p.always_offline,
        });
        await refreshModules();
        renderProfilesModal();
        showToast(
          "info",
          !p.always_offline
            ? `Perfil '${p.label}' marcado como siempre sin conexión.`
            : `Perfil '${p.label}' habilitado para red.`
        );
      } catch (e: any) {
        showToast("error", e?.message ?? String(e));
      }
    });
    actions.appendChild(btnProfOff);

    // QoL #43: Profile color picker
    const colorInput = document.createElement("input");
    colorInput.type = "color";
    colorInput.value = p.color || "#2d6a4f";
    colorInput.title = "Color distintivo del perfil";
    colorInput.setAttribute("aria-label", `Color del perfil ${p.label}`);
    colorInput.addEventListener("change", async () => {
      try {
        await invoke("update_app_profile_color", {
          moduleId: mod.module_id,
          profileId: p.profile_id,
          color: colorInput.value,
        });
        await refreshModules();
        renderProfilesModal();
        showToast("success", `Color actualizado para '${p.label}'.`);
      } catch (e: any) {
        showToast("error", e?.message ?? String(e));
      }
    });
    actions.appendChild(colorInput);

    if (p.profile_id !== activeProfileId) {
      const btnSwitch = document.createElement("button");
      btnSwitch.type = "button";
      btnSwitch.className = "btn btn-sm btn-primary";
      btnSwitch.textContent = "Abrir";
      btnSwitch.addEventListener("click", async () => {
        dlgProfiles.close();
        await openApp(mod.module_id, p.profile_id, false);
      });
      actions.appendChild(btnSwitch);
    }

    const btnRename = document.createElement("button");
    btnRename.type = "button";
    btnRename.className = "btn btn-sm";
    btnRename.textContent = "Renombrar";
    btnRename.addEventListener("click", async () => {
      const next = window.prompt("Nuevo nombre para el perfil:", p.label);
      if (!next?.trim()) return;
      try {
        await invoke("rename_app_profile", {
          moduleId: mod.module_id,
          profileId: p.profile_id,
          newLabel: next.trim(),
        });
        hostSettings = await invoke<GlobalSettings>("get_global_settings");
  applyHostAppearance(hostSettings);
  await refreshModules();
        renderProfilesModal();
        showToast("success", "Perfil renombrado.");
      } catch (e: any) {
        showToast("error", e?.message ?? String(e));
      }
    });
    actions.appendChild(btnRename);

    if (p.profile_id !== "default") {
      const btnDelete = document.createElement("button");
      btnDelete.type = "button";
      btnDelete.className = "btn btn-sm btn-danger";
      btnDelete.textContent = "Eliminar";
      btnDelete.addEventListener("click", async () => {
        // Fase 1 #23: Double-step confirmation requiring profile name if profile has data
        const stats = await invoke<ProfileStorageStats>("get_profile_storage_stats", {
          moduleId: mod.module_id,
          profileId: p.profile_id,
        }).catch(() => null);
        if (stats && stats.total_bytes > 0) {
          const typed = window.prompt(
            `El perfil '${p.label}' tiene ${formatBytes(stats.total_bytes)} en datos locales.\nPara confirmar la eliminación permanente, escribí el nombre del perfil (${p.label}):`
          );
          if (typed?.trim() !== p.label) {
            showToast("info", "Eliminación cancelada: el nombre ingresado no coincide.");
            return;
          }
        } else if (!window.confirm(`¿Eliminar el perfil '${p.label}'?`)) {
          return;
        }
        try {
          await proxy.closeModule(mod.module_id, p.profile_id);
          await invoke("delete_app_profile", {
            moduleId: mod.module_id,
            profileId: p.profile_id,
          });
          hostSettings = await invoke<GlobalSettings>("get_global_settings");
          applyHostAppearance(hostSettings);
          await refreshModules();
          if (activeProfileId === p.profile_id) {
            dlgProfiles.close();
            await openApp(mod.module_id, "default", false);
          } else {
            renderProfilesModal();
          }
          showToast("warning", `Perfil '${p.label}' eliminado.`);
        } catch (e: any) {
          showToast("error", e?.message ?? String(e));
        }
      });
      actions.appendChild(btnDelete);
    }

    li.append(info, actions);
    listEl.appendChild(li);
  }
}

// Wire top-level buttons
elBtnHome.addEventListener("click", async () => {
  if (currentViewCleanup) {
    await currentViewCleanup();
    currentViewCleanup = null;
  }
  activeModuleId = null;
  currentViewId = null;
  hideProgress();
  elAppView.hidden = true;
  elLauncherView.hidden = false;
  elBtnInstallZip.hidden = false;
  elBtnRegistry.hidden = false;
  elBtnSettings.hidden = true;
  elBtnPrintSettings.hidden = true;
  elBtnTemplates.hidden = true;
  const btnPrefetch = document.getElementById("btn-prefetch-offline") as HTMLButtonElement | null;
  if (btnPrefetch) btnPrefetch.hidden = true;
  const btnSplit = document.getElementById("btn-split-view") as HTMLButtonElement | null;
  if (btnSplit) btnSplit.hidden = true;
  const btnFocus = document.getElementById("btn-focus-mode") as HTMLButtonElement | null;
  if (btnFocus) btnFocus.hidden = true;
  setFocusMode(false);
  setSplitViewEnabled(false);
  elProfileSelect.hidden = true;
  elProfileColorDot.hidden = true;
  elProfileEmojiBadge.hidden = true;
  elAppBreadcrumb.hidden = true;
  elBtnDevReload.hidden = true;
  if (devWatchInterval) {
    clearInterval(devWatchInterval);
    devWatchInterval = null;
  }
  if (elBtnProfiles) elBtnProfiles.hidden = true;
  elPrivacyBadge.hidden = true;
  elSafeModeBadge.hidden = true;
  elTaintBanner.hidden = true;
  elBackupReminderBanner.hidden = true;
  elRecoveryBanner.hidden = true;
  elBrandIcon.src = "/icon.png";
  elActiveTitle.textContent = "paltaforma";
  refreshStatusIdleText();
  renderLauncher();
});

elProfileSelect.addEventListener("change", async () => {
  if (!activeModuleId) return;
  const nextProfile = elProfileSelect.value;
  if (nextProfile && nextProfile !== activeProfileId) {
    if (dlgSettings.open) dlgSettings.close();
    await openApp(activeModuleId, nextProfile, false);
  }
});

elBtnProfiles?.addEventListener("click", () => {
  void openSettingsModal("profiles");
});

document.getElementById("btn-profile-create")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const labelInput = document.getElementById("new-profile-label") as HTMLInputElement;
  const idInput = document.getElementById("new-profile-id") as HTMLInputElement;
  const label = labelInput.value.trim();
  const profileId =
    idInput.value.trim().toLowerCase() ||
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  try {
    await invoke("create_app_profile", { moduleId: activeModuleId, profileId, label });
    labelInput.value = "";
    idInput.value = "";
    hostSettings = await invoke<GlobalSettings>("get_global_settings");
  applyHostAppearance(hostSettings);
  await refreshModules();
    renderProfilesModal();
    showToast("success", `Perfil '${label}' creado.`);
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

async function duplicateActiveProfileFlow(schemaOnly: boolean) {
  if (!activeModuleId) return;
  const labelInput = document.getElementById("new-profile-label") as HTMLInputElement;
  const idInput = document.getElementById("new-profile-id") as HTMLInputElement;
  const dstLabel =
    labelInput.value.trim() ||
    (schemaOnly ? `Estructura de ${activeProfileId}` : `Copia de ${activeProfileId}`);
  const dstProfileId =
    idInput.value.trim().toLowerCase() ||
    dstLabel
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  try {
    await invoke("duplicate_app_profile", {
      moduleId: activeModuleId,
      srcProfileId: activeProfileId,
      dstProfileId,
      dstLabel,
      schemaOnly,
    });
    labelInput.value = "";
    idInput.value = "";
    hostSettings = await invoke<GlobalSettings>("get_global_settings");
    applyHostAppearance(hostSettings);
    await refreshModules();
    renderProfilesModal();
    showToast(
      "success",
      schemaOnly
        ? `Estructura vacía clonada en el perfil '${dstLabel}' (sin movimientos).`
        : `Perfil duplicado como '${dstLabel}'.`
    );
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
}

document.getElementById("btn-profile-duplicate")?.addEventListener("click", () => {
  void duplicateActiveProfileFlow(false);
});
// Fase 5 #224: Clone profile schema-only (empty SQLite tables + settings + templates)
document.getElementById("btn-profile-duplicate-schema")?.addEventListener("click", () => {
  void duplicateActiveProfileFlow(true);
});

elBtnPrintSettings.addEventListener("click", () => {
  void openPrintPreviewModal(null);
});

dlgPrintPreview.addEventListener("close", () => {
  previewRenderer.clear();
});

// Fase 1 #26 & #27: Keyboard zoom (+/-/0), Ctrl+P print, and ←/→ page navigation in Print Preview
const ZOOM_STEPS: PreviewZoom[] = ["fit", "75", "100", "150"];
let previewFocusedPageIdx = 0;
dlgPrintPreview.addEventListener("keydown", (e: KeyboardEvent) => {
  const tag = (e.target as HTMLElement | null)?.tagName;
  const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") {
    e.preventDefault();
    (document.getElementById("btn-preview-print") as HTMLButtonElement | null)?.click();
    return;
  }
  if (inInput) return;

  const zoomSel = document.getElementById("preview-zoom") as HTMLSelectElement | null;
  if (zoomSel && (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "0")) {
    e.preventDefault();
    let idx = ZOOM_STEPS.indexOf(zoomSel.value as PreviewZoom);
    if (idx < 0) idx = 0;
    if (e.key === "0") idx = 0;
    else if (e.key === "+" || e.key === "=") idx = Math.min(ZOOM_STEPS.length - 1, idx + 1);
    else if (e.key === "-") idx = Math.max(0, idx - 1);
    const nextZoom = ZOOM_STEPS[idx];
    zoomSel.value = nextZoom;
    previewRenderer.setZoom(nextZoom);
    return;
  }

  if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
    const figures = Array.from(
      elPreviewPagesContainer.querySelectorAll<HTMLElement>(".preview-page-card")
    );
    if (figures.length === 0) return;
    e.preventDefault();
    if (e.key === "ArrowRight") {
      if (previewFocusedPageIdx + 1 < figures.length) {
        previewFocusedPageIdx += 1;
        figures[previewFocusedPageIdx].scrollIntoView?.({ behavior: "smooth", block: "start" });
      } else {
        const btnNext = document.getElementById("btn-preview-next") as HTMLButtonElement | null;
        if (btnNext && !btnNext.hidden) {
          previewFocusedPageIdx = 0;
          btnNext.click();
        }
      }
    } else {
      if (previewFocusedPageIdx > 0) {
        previewFocusedPageIdx -= 1;
        figures[previewFocusedPageIdx].scrollIntoView?.({ behavior: "smooth", block: "start" });
      } else {
        const btnPrev = document.getElementById("btn-preview-prev") as HTMLButtonElement | null;
        if (btnPrev && !btnPrev.hidden) {
          previewFocusedPageIdx = 0;
          btnPrev.click();
        }
      }
    }
  }
});

document.getElementById("btn-preview-refresh")?.addEventListener("click", () => {
  void refreshPrintPreview();
});

document.getElementById("btn-preview-prev")?.addEventListener("click", () => {
  if (!activePrintJob) return;
  activePrintJob.startPage = Math.max(1, activePrintJob.startPage - 10);
  void refreshPrintPreview();
});

document.getElementById("btn-preview-next")?.addEventListener("click", () => {
  if (!activePrintJob) return;
  activePrintJob.startPage += 10;
  void refreshPrintPreview();
});

document.getElementById("preview-zoom")?.addEventListener("change", (e) => {
  const val = (e.target as HTMLSelectElement).value as PreviewZoom;
  previewRenderer.setZoom(val);
});

document.getElementById("preview-preset-select")?.addEventListener("change", (e) => {
  const idxStr = (e.target as HTMLSelectElement).value;
  const presets = activePrintProfile?.presets ?? [];
  const pr = idxStr !== "" ? presets[Number(idxStr)] : null;
  const delBtn = document.getElementById("btn-delete-preset") as HTMLButtonElement | null;
  if (delBtn) delBtn.hidden = !pr;
  if (!pr) return;
  (document.getElementById("preview-paper") as HTMLSelectElement).value = pr.paper;
  (document.getElementById("preview-standard") as HTMLSelectElement).value = pr.pdf_standard;
  (document.getElementById("preview-branding") as HTMLInputElement).checked = pr.include_branding;
  (document.getElementById("preview-watermark") as HTMLSelectElement).value = pr.watermark ?? "";
  if (activePrintJob) void refreshPrintPreview();
});

// Fase 2 #76: Quick Portrait / Landscape toggle
document.getElementById("btn-toggle-orientation")?.addEventListener("click", () => {
  const paperSel = document.getElementById("preview-paper") as HTMLSelectElement;
  const cur = paperSel.value;
  if (cur === "a4") paperSel.value = "a4-landscape";
  else if (cur === "a4-landscape") paperSel.value = "a4";
  else if (cur === "us-letter") paperSel.value = "us-letter-landscape";
  else if (cur === "us-letter-landscape") paperSel.value = "us-letter";
  else paperSel.value = "a4-landscape";
  if (activePrintJob) void refreshPrintPreview();
});

// Fase 3 #128: Toggle two-up side-by-side preview mode
document.getElementById("btn-preview-twoup")?.addEventListener("click", (e) => {
  previewTwoUpMode = !previewTwoUpMode;
  const btn = e.currentTarget as HTMLButtonElement;
  btn.setAttribute("aria-pressed", previewTwoUpMode ? "true" : "false");
  previewRenderer.setLayoutMode(previewTwoUpMode ? "two-up" : "single");
});

// Fase 3 #129: Refresh preview when margins preset changes
document.getElementById("preview-margins")?.addEventListener("change", () => {
  if (activePrintJob) void refreshPrintPreview();
});

// Fase 2 #80: Delete saved print preset directly from UI
document.getElementById("btn-delete-preset")?.addEventListener("click", async () => {
  if (!activeModuleId || !activePrintProfile) return;
  const sel = document.getElementById("preview-preset-select") as HTMLSelectElement;
  const idx = sel.value !== "" ? Number(sel.value) : -1;
  const presets = [...(activePrintProfile.presets ?? [])];
  if (idx < 0 || idx >= presets.length) return;
  const [removed] = presets.splice(idx, 1);
  activePrintProfile = {
    ...activePrintProfile,
    presets,
    last_preset: activePrintProfile.last_preset === removed.name ? null : activePrintProfile.last_preset,
  };
  await invoke("save_print_profile", {
    moduleId: activeModuleId,
    profileId: activeProfileId,
    profile: activePrintProfile,
  });
  renderPrintPresetsSelect(presets);
  const delBtn = document.getElementById("btn-delete-preset") as HTMLButtonElement | null;
  if (delBtn) delBtn.hidden = true;
  showToast("info", `Preset '${removed.name}' eliminado.`);
});

document.getElementById("btn-save-preset")?.addEventListener("click", async () => {
  if (!activeModuleId || !activePrintProfile) return;
  const name = window.prompt("Nombre para este preset de impresión (ej.: Ticket mostrador):");
  if (!name?.trim()) return;
  const nextPreset: PrintPreset = {
    name: name.trim(),
    paper: (document.getElementById("preview-paper") as HTMLSelectElement).value,
    pdf_standard: (document.getElementById("preview-standard") as HTMLSelectElement).value,
    include_branding: (document.getElementById("preview-branding") as HTMLInputElement).checked,
    watermark: (document.getElementById("preview-watermark") as HTMLSelectElement).value || null,
  };
  const presets = [...(activePrintProfile.presets ?? []).filter((p) => p.name !== nextPreset.name), nextPreset];
  activePrintProfile = { ...activePrintProfile, presets };
  await invoke("save_print_profile", {
    moduleId: activeModuleId,
    profileId: activeProfileId,
    profile: activePrintProfile,
  });
  renderPrintPresetsSelect(presets);
  showToast("success", `Preset '${nextPreset.name}' guardado.`);
});

document.getElementById("btn-preview-print")?.addEventListener("click", async () => {
  if (!activeModuleId || !activePrintJob) return;
  const paper = (document.getElementById("preview-paper") as HTMLSelectElement).value;
  const pdfStandard = (document.getElementById("preview-standard") as HTMLSelectElement).value;
  const watermark = getActiveWatermarkText();
  const watermarkOpacity = getActiveWatermarkOpacity();
  const showPageNumbers =
    (document.getElementById("preview-page-numbers") as HTMLInputElement | null)?.checked !== false;
  const includeBranding = (document.getElementById("preview-branding") as HTMLInputElement).checked;
  const margins =
    (document.getElementById("preview-margins") as HTMLSelectElement | null)?.value || "normal";
  // Fase 6 #276 & #277: Pass destination printer, copies & duplex mode
  const printerName =
    (document.getElementById("preview-printer") as HTMLSelectElement | null)?.value || null;
  const copies = Math.max(
    1,
    Math.min(
      99,
      Number((document.getElementById("preview-copies") as HTMLInputElement | null)?.value) || 1
    )
  );
  const duplex =
    (document.getElementById("preview-duplex") as HTMLSelectElement | null)?.value || "one-sided";
  try {
    const res = await invoke<{ mode: string }>("print_typst_pdf", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
      template: activePrintJob.template,
      data: activePrintJob.data,
      options: {
        title: activePrintJob.title,
        paper,
        pdf_standard: pdfStandard,
        include_branding: includeBranding,
        watermark,
        watermark_opacity: watermarkOpacity,
        show_page_numbers: showPageNumbers,
        margins,
        ...getActiveDirectPrintStyleOptions(),
      },
      printerName,
      copies,
      duplex,
    });
    showToast(
      "success",
      res.mode === "os_spooler"
        ? `Enviado a impresión (${printerName || "predeterminada"} · ${copies} copia/s).`
        : "PDF abierto en el visor del sistema listo para imprimir."
    );
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

document.getElementById("btn-preview-export")?.addEventListener("click", async () => {
  if (!activeModuleId || !activePrintJob) return;
  const paper = (document.getElementById("preview-paper") as HTMLSelectElement).value;
  const pdfStandard = (document.getElementById("preview-standard") as HTMLSelectElement).value;
  const watermark = getActiveWatermarkText();
  const watermarkOpacity = getActiveWatermarkOpacity();
  const showPageNumbers =
    (document.getElementById("preview-page-numbers") as HTMLInputElement | null)?.checked !== false;
  const includeBranding = (document.getElementById("preview-branding") as HTMLInputElement).checked;
  const margins =
    (document.getElementById("preview-margins") as HTMLSelectElement | null)?.value || "normal";
  const pageSelection =
    (document.getElementById("preview-page-range") as HTMLInputElement | null)?.value.trim() ||
    null;

  const resp = await proxy.invokeHostCapability(
    activeModuleId,
    "native.typst",
    "export_pdf",
    {
      template: activePrintJob.template,
      data: activePrintJob.data,
      suggested_name: activePrintJob.suggested_name,
      options: {
        title: activePrintJob.title,
        paper,
        pdf_standard: pdfStandard,
        include_branding: includeBranding,
        watermark,
        watermark_opacity: watermarkOpacity,
        show_page_numbers: showPageNumbers,
        margins,
        page_selection: pageSelection,
        ...getActiveDirectPrintStyleOptions(),
      },
    },
    activeProfileId
  );
  if (!resp.ok) {
    showToast("error", resp.error?.message ?? "No se pudo exportar el PDF.");
  } else if ((resp.data as any)?.exported) {
    showToast("success", "PDF guardado correctamente.");
  }
});

// Fase 5 #226/#227/#228/#229: Custom watermark, opacity, page numbers, grayscale & graphic signature
document.getElementById("preview-watermark")?.addEventListener("change", (e) => {
  const customIn = document.getElementById("preview-watermark-custom") as HTMLInputElement | null;
  const isCustom = (e.target as HTMLSelectElement).value === "__custom__";
  if (customIn) {
    customIn.hidden = !isCustom;
    if (isCustom) customIn.focus();
  }
});
document.getElementById("preview-watermark-custom")?.addEventListener("change", () => {
  if (activePrintJob) void refreshPrintPreview();
});
document.getElementById("preview-watermark-opacity")?.addEventListener("change", () => {
  if (activePrintJob) void refreshPrintPreview();
});
document.getElementById("preview-page-numbers")?.addEventListener("change", () => {
  if (activePrintJob) void refreshPrintPreview();
});
// Sync direct typography controls in preview toolbar & branding panel + live refresh
document.getElementById("preview-font-family")?.addEventListener("change", (e) => {
  const val = (e.target as HTMLSelectElement).value;
  const bSel = document.getElementById("brand-font-family") as HTMLSelectElement | null;
  if (bSel) bSel.value = val;
  if (activePrintJob) void refreshPrintPreview();
});
document.getElementById("brand-font-family")?.addEventListener("change", (e) => {
  const val = (e.target as HTMLSelectElement).value;
  const pSel = document.getElementById("preview-font-family") as HTMLSelectElement | null;
  if (pSel) pSel.value = val;
  if (activePrintJob) void refreshPrintPreview();
});
document.getElementById("preview-font-size")?.addEventListener("change", (e) => {
  const val = (e.target as HTMLInputElement).value;
  const bIn = document.getElementById("brand-font-size") as HTMLInputElement | null;
  if (bIn) bIn.value = val;
  if (activePrintJob) void refreshPrintPreview();
});
document.getElementById("brand-font-size")?.addEventListener("change", (e) => {
  const val = (e.target as HTMLInputElement).value;
  const pIn = document.getElementById("preview-font-size") as HTMLInputElement | null;
  if (pIn) pIn.value = val;
  if (activePrintJob) void refreshPrintPreview();
});
for (const liveId of [
  "brand-line-spacing",
  "brand-heading-scale",
  "brand-header-left",
  "brand-header-center",
  "brand-header-right",
  "brand-footer-left",
  "brand-footer-center",
  "brand-footer-right",
  "brand-header-divider",
  "brand-footer-divider",
]) {
  document.getElementById(liveId)?.addEventListener("change", () => {
    if (activePrintJob) void refreshPrintPreview();
  });
}
let lastFocusedHfInput: HTMLInputElement | null = null;
for (const hfId of [
  "brand-header-left",
  "brand-header-center",
  "brand-header-right",
  "brand-footer-left",
  "brand-footer-center",
  "brand-footer-right",
]) {
  document.getElementById(hfId)?.addEventListener("focus", (e) => {
    lastFocusedHfInput = e.target as HTMLInputElement;
  });
}
document.querySelectorAll<HTMLButtonElement>(".hf-token-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const token = btn.dataset.hfToken ?? "";
    const target =
      lastFocusedHfInput ??
      (document.getElementById("brand-header-left") as HTMLInputElement | null);
    if (!target || !token) return;
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? target.value.length;
    target.value = `${target.value.slice(0, start)}${token}${target.value.slice(end)}`;
    target.focus();
    if (activePrintJob) void refreshPrintPreview();
  });
});
document.getElementById("preview-grayscale")?.addEventListener("change", (e) => {
  elPreviewPagesContainer.classList.toggle("is-grayscale", (e.target as HTMLInputElement).checked);
});
document.getElementById("btn-pick-signature")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  try {
    const updated = await invoke<PrintProfile | null>("pick_and_set_profile_signature", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
    });
    if (!updated) return;
    activePrintProfile = updated;
    await refreshBrandSignaturePreview();
    showToast("success", "Firma gráfica guardada en el perfil.");
    if (activePrintJob) await refreshPrintPreview();
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});
document.getElementById("btn-remove-signature")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  try {
    const updated = await invoke<PrintProfile>("remove_profile_signature", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
    });
    activePrintProfile = updated;
    await refreshBrandSignaturePreview();
    showToast("info", "Firma gráfica quitada del perfil.");
    if (activePrintJob) await refreshPrintPreview();
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

document.getElementById("btn-pick-logo")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  try {
    const updated = await invoke<PrintProfile | null>("pick_and_set_profile_logo", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
    });
    if (!updated) return;
    activePrintProfile = updated;
    (document.getElementById("brand-logo") as HTMLInputElement).value = updated.logo_slot ?? "logo";
    (document.getElementById("preview-branding") as HTMLInputElement).checked = true;
    await refreshBrandLogoPreview();
    showToast("success", "Logo cargado en el perfil.");
    if (activePrintJob) await refreshPrintPreview();
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// Fase 1 #29: Remove logo directly from branding settings
elBtnRemoveLogo?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  try {
    const updated = await invoke<PrintProfile>("remove_profile_logo", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
    });
    activePrintProfile = updated;
    (document.getElementById("brand-logo") as HTMLInputElement).value = "";
    await refreshBrandLogoPreview();
    showToast("info", "Logo quitado del perfil.");
    if (activePrintJob) await refreshPrintPreview();
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

document.getElementById("btn-save-branding")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const presetSel = document.getElementById("preview-preset-select") as HTMLSelectElement;
  const existingPresets = activePrintProfile?.presets ?? [];
  const chosenPreset =
    presetSel.value !== "" ? existingPresets[Number(presetSel.value)]?.name ?? null : null;
  const directStyle = getActiveDirectPrintStyleOptions();
  const profile: PrintProfile = {
    organization: (document.getElementById("brand-org") as HTMLInputElement).value.trim(),
    subtitle: (document.getElementById("brand-sub") as HTMLInputElement).value.trim(),
    footer: (document.getElementById("brand-footer") as HTMLInputElement).value.trim(),
    paper: (document.getElementById("preview-paper") as HTMLSelectElement).value,
    logo_slot:
      (document.getElementById("brand-logo") as HTMLInputElement).value.trim() || null,
    include_branding: (document.getElementById("preview-branding") as HTMLInputElement).checked,
    watermark: getActiveWatermarkText(),
    watermark_opacity: getActiveWatermarkOpacity(),
    show_page_numbers:
      (document.getElementById("preview-page-numbers") as HTMLInputElement | null)?.checked !==
      false,
    signature_slot: activePrintProfile?.signature_slot ?? null,
    pdf_standard: (document.getElementById("preview-standard") as HTMLSelectElement).value,
    last_preset: chosenPreset,
    presets: existingPresets,
    font_family: directStyle.font_family as "sans" | "serif" | "mono",
    font_size_pt: directStyle.font_size_pt,
    line_spacing: directStyle.line_spacing,
    heading_scale: directStyle.heading_scale,
    accent_color:
      (document.getElementById("brand-accent-color") as HTMLInputElement | null)?.value ||
      "#2d6a4f",
    header_left: directStyle.header_left,
    header_center: directStyle.header_center,
    header_right: directStyle.header_right,
    footer_left: directStyle.footer_left,
    footer_center: directStyle.footer_center,
    footer_right: directStyle.footer_right,
    header_divider: directStyle.header_divider,
    footer_divider: directStyle.footer_divider,
    fit_to_page_width: directStyle.fit_to_page_width,
    logo_align: directStyle.logo_align,
    logo_height_mm: directStyle.logo_height_mm,
    named_brandings: activePrintProfile?.named_brandings ?? {},
  };
  try {
    await invoke("save_print_profile", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
      profile,
    });
    activePrintProfile = profile;
    await refreshBrandLogoPreview();
    showToast("success", "Membrete guardado en print_profile.json.");
    if (activePrintJob) {
      await refreshPrintPreview();
    }
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

elSearch.addEventListener("input", () => renderLauncher());

// Fase 2 #51: Launcher grid / list view mode toggle
document.getElementById("btn-view-grid")?.addEventListener("click", async () => {
  hostSettings = await invoke<GlobalSettings>("save_global_settings", {
    settings: { ...hostSettings, launcher_view_mode: "grid" },
  });
  syncLauncherViewModeUi("grid");
});
document.getElementById("btn-view-list")?.addEventListener("click", async () => {
  hostSettings = await invoke<GlobalSettings>("save_global_settings", {
    settings: { ...hostSettings, launcher_view_mode: "list" },
  });
  syncLauncherViewModeUi("list");
});

// Fase 3 #101: Launcher status filter (Todas / Activas / Favoritas)
document.querySelectorAll<HTMLButtonElement>("#launcher-status-filter button").forEach((btn) => {
  btn.addEventListener("click", () => {
    const mode = (btn.dataset.status as "all" | "active" | "favorites") || "all";
    launcherStatusFilter = mode;
    document
      .querySelectorAll<HTMLButtonElement>("#launcher-status-filter button")
      .forEach((b) => b.setAttribute("aria-pressed", b === btn ? "true" : "false"));
    renderLauncher();
  });
});

// Fase 2 #54: Direct DEV reload button in topbar
elBtnDevReload?.addEventListener("click", () => {
  void reloadActiveLocalDevDir();
});

// Fase 2 #89: Go online button inside launcher offline banner
document.getElementById("btn-launcher-go-online")?.addEventListener("click", () => {
  elBtnOfflineToggle.click();
});

// Fase 2 #93: Crash recovery banner actions
document.getElementById("btn-crash-open-safe")?.addEventListener("click", async () => {
  elCrashBanner.hidden = true;
  if (crashedSessionHint?.module_id) {
    await openApp(crashedSessionHint.module_id, crashedSessionHint.profile_id ?? "default", true);
    showToast("warning", "Última aplicación abierta en modo seguro para recuperación.");
  }
});
document.getElementById("btn-crash-dismiss")?.addEventListener("click", () => {
  elCrashBanner.hidden = true;
});

function renderDevSchemaInspector() {
  if (!activeModuleId) {
    elDevSchemaSummary.textContent = "Abrí una aplicación declarativa para inspeccionar su get_ui_schema().";
    elDevSchemaOutput.textContent = "{}";
    return;
  }
  const views = Array.isArray(activeSchema?.views) ? activeSchema.views : [];
  const issues: string[] = [];
  for (const v of views) {
    if (!v?.id) issues.push("Una vista no declara 'id'.");
    if (!v?.type) issues.push(`La vista '${v?.id ?? "?"}' no declara 'type'.`);
  }
  elDevSchemaSummary.textContent =
    issues.length > 0
      ? `${views.length} vista(s) · ⚠ ${issues.join(" ")}`
      : `${views.length} vista(s) válida(s) en ${activeSourceLabel()} (${activeProfileId}).`;
  elDevSchemaOutput.textContent = JSON.stringify(activeSchema, null, 2);
}

document.getElementById("btn-dev-schema-copy")?.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(elDevSchemaOutput.textContent ?? "{}");
    showToast("success", "Esquema UI JSON copiado.");
  } catch {
    showToast("warning", "No se pudo copiar el esquema.");
  }
});

const activateSettingsTab = bindDialogTabs(
  [
    document.getElementById("tab-settings-config") as HTMLButtonElement,
    document.getElementById("tab-settings-data") as HTMLButtonElement,
    document.getElementById("tab-settings-profiles") as HTMLButtonElement,
    document.getElementById("tab-settings-about") as HTMLButtonElement,
  ],
  [
    document.getElementById("panel-settings-config") as HTMLElement,
    document.getElementById("panel-settings-data") as HTMLElement,
    document.getElementById("panel-settings-profiles") as HTMLElement,
    document.getElementById("panel-settings-about") as HTMLElement,
  ],
  (idx) => {
    if (idx === 1) {
      void refreshDataModal();
      void refreshSqliteTableStats();
    } else if (idx === 2) {
      renderProfileSelector();
      renderProfilesModal();
    } else if (idx === 3) {
      void refreshModuleAboutPanel();
    }
  }
);

const activateLogTab = bindDialogTabs(
  [
    document.getElementById("tab-log-messages") as HTMLButtonElement,
    document.getElementById("tab-log-console") as HTMLButtonElement,
    document.getElementById("tab-log-schema") as HTMLButtonElement,
  ],
  [
    document.getElementById("panel-log-messages") as HTMLElement,
    document.getElementById("panel-log-console") as HTMLElement,
    document.getElementById("panel-log-schema") as HTMLElement,
  ],
  (idx) => {
    if (idx === 0) {
      renderHistoryList(document, elHistoryContainer, messageHistory.list());
    } else if (idx === 1) {
      renderDevConsoleOutput();
    } else {
      renderDevSchemaInspector();
    }
  }
);

function openMessagesConsoleModal(initialTab: "messages" | "console" | "schema" = "messages") {
  renderHistoryList(document, elHistoryContainer, messageHistory.list());
  renderDevConsoleOutput();
  renderDevSchemaInspector();
  activateLogTab(initialTab === "console" ? 1 : initialTab === "schema" ? 2 : 0);
  if (!dlgHistory.open) dlgHistory.showModal();
}

elBtnHistory.addEventListener("click", () => {
  openMessagesConsoleModal("messages");
});

elDevConsoleFilter?.addEventListener("change", () => {
  renderDevConsoleOutput();
});

// Fase 1 #49: Live text search in Python console
elDevConsoleSearch?.addEventListener("input", () => {
  renderDevConsoleOutput();
});

// Fase 1 #48: Extract and copy latest Python traceback / stderr block
document.getElementById("btn-dev-console-traceback")?.addEventListener("click", async () => {
  const stderrLines = devConsoleEntries
    .filter((e) => e.stream === "stderr")
    .map((e) => e.line);
  if (stderrLines.length === 0) {
    showToast("info", "No hay errores (stderr) registrados en la consola Python.");
    return;
  }
  let startIdx = 0;
  for (let i = stderrLines.length - 1; i >= 0; i--) {
    if (stderrLines[i].includes("Traceback (most recent call last)")) {
      startIdx = i;
      break;
    }
  }
  const block = stderrLines.slice(startIdx).join("\n");
  try {
    await navigator.clipboard.writeText(block);
    showToast("success", "Último traceback Python copiado al portapapeles.");
  } catch {
    showToast("warning", "No se pudo copiar el traceback.");
  }
});

document.getElementById("btn-dev-console-copy")?.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(elDevConsoleOutput.textContent ?? "");
    showToast("success", "Salida de consola Python copiada.");
  } catch {
    showToast("warning", "No se pudo copiar la consola.");
  }
});

document.getElementById("btn-history-clear")?.addEventListener("click", () => {
  messageHistory.clear();
  updateHistoryUi();
});

function openInstallConsentModal(zipPath: string, insp: InstallInspection) {
  // Fase 10 #488: Verified minisign badge vs unsigned local package warning
  const sigBadge = document.getElementById("install-sig-badge") as HTMLElement | null;
  const unsignedWarn = document.getElementById("install-unsigned-warning") as HTMLElement | null;
  if (sigBadge) {
    if (insp.signature_verified) {
      sigBadge.textContent = `✓ Paquete firmado y verificado criptográficamente (${insp.signature_signer || "minisign"})`;
      sigBadge.hidden = false;
      if (unsignedWarn) unsignedWarn.hidden = true;
    } else {
      sigBadge.hidden = true;
      if (unsignedWarn) unsignedWarn.hidden = false;
    }
  }
  const sumEl = document.getElementById("install-summary") as HTMLElement;
  sumEl.replaceChildren();
  const p = document.createElement("p");
  p.textContent = `${insp.name} (${insp.module_id}) v${insp.version} — ${insp.summary}`;
  sumEl.appendChild(p);
  // Fase 3 #105 + Fase 5 #203: Explicit version & added/removed permissions diff («Qué cambió»)
  const diffBox = document.getElementById("install-diff-box") as HTMLElement | null;
  if (diffBox) {
    diffBox.replaceChildren();
    if (insp.is_upgrade && insp.previous_version) {
      const h = document.createElement("strong");
      h.textContent = `Qué cambió: v${insp.previous_version} → v${insp.version}`;
      diffBox.appendChild(h);
      const added = insp.added_permissions ?? [];
      const removed = insp.removed_permissions ?? [];
      if (added.length === 0 && removed.length === 0) {
        const noDiff = document.createElement("div");
        noDiff.className = "muted";
        noDiff.textContent = "Sin cambios en los permisos solicitados.";
        diffBox.appendChild(noDiff);
      } else {
        for (const a of added) {
          const d = document.createElement("div");
          d.textContent = `+ Nuevo permiso: ${a}`;
          diffBox.appendChild(d);
        }
        for (const r of removed) {
          const d = document.createElement("div");
          d.className = "muted";
          d.textContent = `− Permiso quitado: ${r}`;
          diffBox.appendChild(d);
        }
      }
      diffBox.hidden = false;
    } else {
      diffBox.hidden = true;
    }
  }

  // Fase 6 #289: Specifically highlight newly added [permissions.net] hosts on upgrade
  const newHostsBox = document.getElementById("install-new-hosts") as HTMLElement | null;
  if (newHostsBox) {
    newHostsBox.replaceChildren();
    const addedHosts = insp.added_net_hosts ?? [];
    if (insp.is_upgrade && addedHosts.length > 0) {
      const t = document.createElement("strong");
      t.textContent = "🌐 Esta actualización agrega nuevos dominios en [permissions.net]:";
      newHostsBox.appendChild(t);
      const ul = document.createElement("ul");
      ul.style.margin = "0.35rem 0 0";
      for (const h of addedHosts) {
        const li = document.createElement("li");
        li.textContent = `+ ${h}`;
        ul.appendChild(li);
      }
      newHostsBox.appendChild(ul);
      newHostsBox.hidden = false;
    } else {
      newHostsBox.hidden = true;
    }
  }

  // Fase 5 #202: Distinct orange visual warning when package requests high-impact permissions
  const hiBox = document.getElementById("install-high-impact") as HTMLElement | null;
  if (hiBox) {
    hiBox.replaceChildren();
    const hiList = insp.high_impact_permissions ?? [];
    if (hiList.length > 0) {
      const title = document.createElement("strong");
      title.textContent = "⚠ Permisos de mayor impacto detectados:";
      hiBox.appendChild(title);
      const ul = document.createElement("ul");
      ul.style.margin = "0.35rem 0 0";
      for (const item of hiList) {
        const li = document.createElement("li");
        li.textContent = item;
        ul.appendChild(li);
      }
      hiBox.appendChild(ul);
      hiBox.hidden = false;
    } else {
      hiBox.hidden = true;
    }
  }

  const listEl = document.getElementById("install-permissions") as HTMLElement;
  listEl.replaceChildren();
  for (const perm of insp.permissions_summary) {
    const li = document.createElement("li");
    li.textContent = perm;
    listEl.appendChild(li);
  }

  dlgInstall.returnValue = "";
  dlgInstall.showModal();
  dlgInstall.addEventListener(
    "close",
    async () => {
      const choice = dlgInstall.returnValue;
      dlgInstall.returnValue = "";
      if (choice === "confirm") {
        try {
          await invoke("confirm_install_zip", { zipPath });
          showToast("success", `${insp.name} instalada.`);
          hostSettings = await invoke<GlobalSettings>("get_global_settings");
          applyHostAppearance(hostSettings);
          await refreshModules();
        } catch (e: any) {
          showToast("error", e?.message ?? String(e));
        }
      }
    },
    { once: true }
  );
}

elBtnInstallZip.addEventListener("click", async () => {
  try {
    const result = await invoke<[string, InstallInspection] | null>("pick_and_inspect_zip");
    if (!result) return;
    const [zipPath, insp] = result;
    openInstallConsentModal(zipPath, insp);
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// ===== QoL Category 5 + #63: Enhanced "Mis datos" Modal =====
function syncBackupStrengthMeter() {
  const passEl = document.getElementById("backup-passphrase") as HTMLInputElement;
  const meterEl = document.getElementById("backup-strength-row") as HTMLElement;
  const confirmWrap = document.getElementById("backup-confirm-wrap") as HTMLElement;
  const st = evaluatePasswordStrength(passEl.value);
  meterEl.dataset.level = st.level;
  meterEl.textContent = `${st.label} — ${st.hint}`;
  confirmWrap.hidden = !passEl.value;
}

document.getElementById("backup-passphrase")?.addEventListener("input", syncBackupStrengthMeter);

// Fase 1 #21: Toggle show/hide backup encryption passphrase
document.getElementById("btn-toggle-pass")?.addEventListener("click", (e) => {
  const btn = e.currentTarget as HTMLButtonElement;
  const passEl = document.getElementById("backup-passphrase") as HTMLInputElement;
  const confirmEl = document.getElementById("backup-passphrase-confirm") as HTMLInputElement;
  const showing = passEl.type === "text";
  passEl.type = showing ? "password" : "text";
  confirmEl.type = showing ? "password" : "text";
  btn.textContent = showing ? "Mostrar" : "Ocultar";
  btn.setAttribute("aria-pressed", showing ? "false" : "true");
});

// Fase 1 #31/#32 + Fase 2 #81 (preview), #82 (batch delete), #84 (copy key)
function syncPrivateBatchDeleteBtn() {
  const btn = document.getElementById("btn-delete-selected-priv") as HTMLButtonElement | null;
  if (!btn) return;
  btn.textContent = `Borrar seleccionados (${selectedPrivateFileKeys.size})`;
  btn.hidden = selectedPrivateFileKeys.size === 0;
}

document.getElementById("btn-delete-selected-priv")?.addEventListener("click", async () => {
  if (!activeModuleId || selectedPrivateFileKeys.size === 0) return;
  const keys = [...selectedPrivateFileKeys];
  if (!window.confirm(`¿Eliminar definitivamente ${keys.length} archivo(s) privado(s)?`)) return;
  try {
    const count = await invoke<number>("delete_private_files_batch", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
      keys,
    });
    selectedPrivateFileKeys.clear();
    syncPrivateBatchDeleteBtn();
    showToast("info", `${count} archivo(s) privado(s) eliminado(s).`);
    await refreshDataModal();
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

function renderPrivateFilesList() {
  if (!activeModuleId) return;
  const modId = activeModuleId;
  const pid = activeProfileId;
  const pfList = document.getElementById("private-files-list") as HTMLElement;
  const filterVal = (
    (document.getElementById("private-files-filter") as HTMLInputElement | null)?.value ?? ""
  )
    .trim()
    .toLowerCase();
  const sortMode =
    (document.getElementById("private-files-sort") as HTMLSelectElement | null)?.value ?? "name";

  pfList.replaceChildren();
  syncPrivateBatchDeleteBtn();
  const nowMs = Date.now();
  const STALE_180D_MS = 180 * 24 * 60 * 60 * 1000;
  const filtered = lastPrivateFilesSnapshot.filter((pf) => {
    if (filterVal && !pf.key.toLowerCase().includes(filterVal)) return false;
    // Fase 8 #382: Filter stale private files older than 180 days
    if (sortMode === "stale") {
      const mMs = pf.modified_at ? Date.parse(pf.modified_at) : 0;
      return mMs > 0 && nowMs - mMs >= STALE_180D_MS;
    }
    return true;
  });
  filtered.sort((a, b) => {
    if (sortMode === "size") return b.size_bytes - a.size_bytes;
    if (sortMode === "date" || sortMode === "stale") {
      return (b.modified_at || "").localeCompare(a.modified_at || "");
    }
    return a.key.localeCompare(b.key, "es-AR");
  });

  if (filtered.length === 0) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent =
      lastPrivateFilesSnapshot.length === 0
        ? "No hay archivos privados guardados en profiles/<id>/files/."
        : "Ningún archivo privado coincide con el filtro.";
    pfList.appendChild(li);
    return;
  }

  // Fase 6 #283: Optional hierarchical folder tree view for keys like `2026/facturas/001.pdf`
  const hasNestedDirs = filtered.some((f) => f.key.includes("/"));
  const groupedFolders = new Map<string, typeof filtered>();
  if (privateFilesTreeMode && hasNestedDirs) {
    for (const pf of filtered) {
      const slash = pf.key.lastIndexOf("/");
      const folder = slash > 0 ? pf.key.slice(0, slash) : "(Raíz)";
      const arr = groupedFolders.get(folder) ?? [];
      arr.push(pf);
      groupedFolders.set(folder, arr);
    }
  }

  const buildPrivateFileRow = (pf: (typeof filtered)[number]): HTMLLIElement => {
    const li = document.createElement("li");
    li.className = "profile-row";
    // Fase 6 #284: Enable dragging private file entry (with DownloadURL metadata & quick export)
    li.draggable = true;
    li.title = "Podés exportar o arrastrar este archivo privado";
    li.addEventListener("dragstart", (ev) => {
      const fname = pf.key.split("/").pop() || pf.key;
      ev.dataTransfer?.setData("text/plain", pf.key);
      ev.dataTransfer?.setData("DownloadURL", `application/octet-stream:${fname}:`);
    });
    const left = document.createElement("label");
    left.className = "inline-option";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = selectedPrivateFileKeys.has(pf.key);
    cb.setAttribute("aria-label", `Seleccionar ${pf.key}`);
    cb.addEventListener("change", () => {
      if (cb.checked) selectedPrivateFileKeys.add(pf.key);
      else selectedPrivateFileKeys.delete(pf.key);
      syncPrivateBatchDeleteBtn();
    });

    const modDate = pf.modified_at
      ? new Date(pf.modified_at).toLocaleString("es-AR", {
          day: "2-digit",
          month: "2-digit",
          year: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        })
      : "";
    const txt = document.createElement("span");
    const shownKey =
      privateFilesTreeMode && hasNestedDirs ? pf.key.split("/").pop() || pf.key : pf.key;
    txt.textContent = modDate
      ? `${shownKey} · ${formatBytes(pf.size_bytes)} · ${modDate}`
      : `${shownKey} · ${formatBytes(pf.size_bytes)}`;
    left.append(cb, txt);

    const acts = document.createElement("div");
    acts.className = "inline-actions";

    // Fase 2 #81: Quick read-only preview for text/JSON/Markdown files (<= 256 KB)
    if (pf.size_bytes <= 256 * 1024 && /\.(txt|md|json|csv|toml|log|xml|yaml|yml|typ)$/i.test(pf.key)) {
      const btnPrev = document.createElement("button");
      btnPrev.type = "button";
      btnPrev.className = "btn btn-sm btn-ghost";
      btnPrev.textContent = "Ver";
      btnPrev.addEventListener("click", async () => {
        try {
          const data = await invoke<{ key: string; text: string; size_bytes: number; truncated: boolean }>(
            "read_private_file_preview",
            { moduleId: modId, profileId: pid, key: pf.key }
          );
          const imgEl = document.getElementById("priv-preview-img") as HTMLImageElement | null;
          const preEl = document.getElementById("priv-preview-content") as HTMLElement;
          if (imgEl) imgEl.hidden = true;
          preEl.hidden = false;
          (document.getElementById("priv-preview-meta") as HTMLElement).textContent =
            `${data.key} · ${formatBytes(data.size_bytes)}${data.truncated ? " (truncado a 256 KB)" : ""}`;
          preEl.textContent = data.text;
          dlgPrivPreview.showModal();
        } catch (e: any) {
          showToast("error", e?.message ?? String(e));
        }
      });
      acts.appendChild(btnPrev);
    }

    // Fase 4 #183: Inline image preview (`blob:`) for PNG/JPEG/WEBP private files (<= 5 MB)
    if (pf.size_bytes <= 5 * 1024 * 1024 && /\.(png|jpe?g|webp)$/i.test(pf.key)) {
      const btnImg = document.createElement("button");
      btnImg.type = "button";
      btnImg.className = "btn btn-sm btn-ghost";
      btnImg.textContent = "Imagen";
      btnImg.addEventListener("click", async () => {
        try {
          const data = await invoke<{ key: string; mime: string; size_bytes: number; data_base64: string }>(
            "read_private_image_preview",
            { moduleId: modId, profileId: pid, key: pf.key }
          );
          const raw = atob(data.data_base64);
          const bytes = new Uint8Array(raw.length);
          for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
          const blobUrl = URL.createObjectURL(new Blob([bytes], { type: data.mime }));
          const imgEl = document.getElementById("priv-preview-img") as HTMLImageElement | null;
          const preEl = document.getElementById("priv-preview-content") as HTMLElement;
          if (imgEl) {
            if (imgEl.dataset.blobUrl) URL.revokeObjectURL(imgEl.dataset.blobUrl);
            imgEl.src = blobUrl;
            imgEl.dataset.blobUrl = blobUrl;
            imgEl.hidden = false;
          }
          preEl.hidden = true;
          (document.getElementById("priv-preview-meta") as HTMLElement).textContent =
            `${data.key} · ${data.mime} · ${formatBytes(data.size_bytes)}`;
          dlgPrivPreview.showModal();
        } catch (e: any) {
          showToast("error", e?.message ?? String(e));
        }
      });
      acts.appendChild(btnImg);
    }

    // Fase 7 #335: Quick private PDF inspection & safe viewer launch
    if (/\.pdf$/i.test(pf.key)) {
      const btnPdf = document.createElement("button");
      btnPdf.type = "button";
      btnPdf.className = "btn btn-sm btn-ghost";
      btnPdf.textContent = "PDF";
      btnPdf.title = "Inspeccionar y abrir comprobante PDF privado de forma segura";
      btnPdf.addEventListener("click", async () => {
        try {
          const info = await invoke<{
            key: string;
            size_bytes: number;
            estimated_pages: number;
            pdf_version: string;
          }>("open_private_pdf_cmd", {
            moduleId: modId,
            profileId: pid,
            key: pf.key,
            openViewer: true,
          });
          showToast(
            "info",
            `PDF ${info.key}: ${info.pdf_version} · ~${info.estimated_pages} pág. · ${formatBytes(info.size_bytes)} (abierto en visor seguro).`
          );
        } catch (e: any) {
          showToast("error", e?.message ?? String(e));
        }
      });
      acts.appendChild(btnPdf);
    }

    // Fase 7 #334: Rename private file directly inside `files/`
    const btnRen = document.createElement("button");
    btnRen.type = "button";
    btnRen.className = "btn btn-sm btn-ghost";
    btnRen.textContent = "Renombrar";
    btnRen.addEventListener("click", async () => {
      const nextKey = window.prompt("Nuevo nombre/clave para el archivo privado:", pf.key);
      if (!nextKey || nextKey.trim() === pf.key) return;
      try {
        await invoke<string>("rename_private_file_cmd", {
          moduleId: modId,
          profileId: pid,
          oldKey: pf.key,
          newKey: nextKey.trim(),
        });
        showToast("success", `Archivo renombrado a «${nextKey.trim()}».`);
        await refreshDataModal();
      } catch (e: any) {
        showToast("error", e?.message ?? String(e));
      }
    });
    acts.appendChild(btnRen);

    // Fase 5 #233: Compute and copy SHA-256 checksum of any private file
    const btnSha = document.createElement("button");
    btnSha.type = "button";
    btnSha.className = "btn btn-sm btn-ghost";
    btnSha.textContent = "SHA-256";
    btnSha.title = "Calcular y copiar suma SHA-256 de este archivo privado";
    btnSha.addEventListener("click", async () => {
      try {
        const res = await invoke<{ key: string; sha256: string; size_bytes: number }>(
          "get_private_file_sha256",
          { moduleId: modId, profileId: pid, key: pf.key }
        );
        try {
          await navigator.clipboard.writeText(res.sha256);
        } catch {
          // ignore clipboard errors
        }
        showToast("info", `SHA-256 (${res.key}): ${res.sha256.slice(0, 16)}… (copiado)`);
      } catch (e: any) {
        showToast("error", e?.message ?? String(e));
      }
    });
    acts.appendChild(btnSha);

    const btnExp = document.createElement("button");
    btnExp.type = "button";
    btnExp.className = "btn btn-sm";
    btnExp.textContent = "Exportar";
    btnExp.addEventListener("click", async () => {
      try {
        const ok = await invoke<boolean>("export_private_file_dialog", {
          moduleId: modId,
          profileId: pid,
          key: pf.key,
        });
        if (ok) showToast("success", `Archivo '${pf.key}' exportado.`);
      } catch (e: any) {
        showToast("error", e?.message ?? String(e));
      }
    });

    const btnDel = document.createElement("button");
    btnDel.type = "button";
    btnDel.className = "btn btn-sm btn-danger";
    btnDel.textContent = "A papelera";
    btnDel.title = "Mover a la papelera temporal interna (recuperable durante 7 días)";
    btnDel.addEventListener("click", async () => {
      if (!window.confirm(`¿Mover '${pf.key}' a la papelera temporal (7 días)?`)) return;
      try {
        await invoke("move_private_file_to_trash_cmd", {
          moduleId: modId,
          profileId: pid,
          key: pf.key,
        });
        selectedPrivateFileKeys.delete(pf.key);
        showToast("info", `Archivo '${pf.key}' movido a la papelera (recuperable por 7 días).`);
        await refreshDataModal();
      } catch (e: any) {
        showToast("error", e?.message ?? String(e));
      }
    });

    acts.append(btnExp, btnDel);
    li.append(left, acts);
    return li;
  };

  if (privateFilesTreeMode && hasNestedDirs) {
    for (const [folder, items] of groupedFolders) {
      const wrapLi = document.createElement("li");
      const det = document.createElement("details");
      det.className = "priv-tree-folder";
      det.open = true;
      const sum = document.createElement("summary");
      sum.textContent = `📁 ${folder} (${items.length})`;
      const subUl = document.createElement("ul");
      subUl.className = "profiles-list";
      for (const pf of items) subUl.appendChild(buildPrivateFileRow(pf));
      det.append(sum, subUl);
      wrapLi.appendChild(det);
      pfList.appendChild(wrapLi);
    }
    return;
  }

  for (const pf of filtered) {
    pfList.appendChild(buildPrivateFileRow(pf));
  }
}

// Fase 3 #121: Searchable DB backups list with reason tag
function renderDbBackupsList() {
  if (!activeModuleId) return;
  const modId = activeModuleId;
  const pid = activeProfileId;
  const dbList = document.getElementById("db-backups-list") as HTMLElement;
  const q = (
    (document.getElementById("db-backups-filter") as HTMLInputElement | null)?.value ?? ""
  )
    .trim()
    .toLowerCase();
  dbList.replaceChildren();
  const filtered = lastDbBackupsSnapshot.filter((b) => {
    if (!q) return true;
    return (
      b.file_name.toLowerCase().includes(q) ||
      (b.reason ?? "").toLowerCase().includes(q) ||
      b.modified_at.toLowerCase().includes(q)
    );
  });
  if (filtered.length === 0) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent =
      lastDbBackupsSnapshot.length === 0
        ? "Todavía no hay respaldos automáticos en este perfil."
        : "Ningún respaldo .db coincide con el filtro.";
    dbList.appendChild(li);
    return;
  }
  for (const b of filtered) {
    const li = document.createElement("li");
    li.className = "profile-row";
    const txt = document.createElement("span");
    const reasonTag = b.reason ? ` [${b.reason}]` : "";
    txt.textContent = `${b.file_name}${reasonTag} · ${formatBytes(b.size_bytes)}`;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-sm";
    btn.textContent = "Restaurar";
    btn.addEventListener("click", async () => {
      if (!window.confirm(`¿Restaurar '${b.file_name}' sobre la base '${b.db_alias}'?`)) return;
      try {
        await proxy.closeModule(modId, pid);
        await invoke("restore_profile_db_backup", {
          moduleId: modId,
          profileId: pid,
          fileName: b.file_name,
        });
        showToast("success", `Base '${b.db_alias}' restaurada desde ${b.file_name}.`);
        await openApp(modId, pid, false);
        await refreshDataModal();
      } catch (e: any) {
        showToast("error", e?.message ?? String(e));
      }
    });
    li.append(txt, btn);
    dbList.appendChild(li);
  }
}

document.getElementById("db-backups-filter")?.addEventListener("input", () => {
  renderDbBackupsList();
});

// Fase 2 #75: Run PRAGMA quick_check on demand
document.getElementById("btn-quick-check-db")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  try {
    const res = await invoke<
      Array<{ db_alias: string; ok: boolean; user_version: number; messages: string[] }>
    >("quick_check_profile_dbs_cmd", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
    });
    if (res.length === 0) {
      showToast("info", "Este perfil todavía no tiene bases SQLite creadas.");
      return;
    }
    const allOk = res.every((r) => r.ok);
    const summary = res
      .map((r) => `${r.db_alias} (v${r.user_version}): ${r.ok ? "OK ✓" : r.messages.join("; ")}`)
      .join(" | ");
    showToast(allOk ? "success" : "error", `PRAGMA quick_check → ${summary}`);
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// Fase 2 #74: Export profile print config & templates (without SQLite DBs)
document.getElementById("btn-export-profile-cfg")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  try {
    const saved = await invoke<boolean>("export_profile_config_template", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
    });
    if (saved) {
      showToast("success", "Configuración y plantillas del perfil exportadas (sin base de datos).");
    }
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

document.getElementById("private-files-filter")?.addEventListener("input", () => {
  renderPrivateFilesList();
});
document.getElementById("private-files-sort")?.addEventListener("change", () => {
  renderPrivateFilesList();
});

async function refreshDataModal() {
  if (!activeModuleId) return;
  const modId = activeModuleId;
  const pid = activeProfileId;

  const [stats, dbBackups, privFiles] = await Promise.all([
    invoke<ProfileStorageStats>("get_profile_storage_stats", { moduleId: modId, profileId: pid }),
    invoke<DbBackupEntry[]>("list_profile_db_backups", { moduleId: modId, profileId: pid }),
    invoke<PrivateFileInfo[]>("list_private_files", { moduleId: modId, profileId: pid }),
  ]);

  // #41 + Fase 1 #24 Storage breakdown cards with SQLite tables & row count
  const statsBox = document.getElementById("storage-stats-box") as HTMLElement;
  statsBox.replaceChildren();
  const cards: Array<[string, number, string?]> = [
    [
      "SQLite (db/)",
      stats.db_bytes,
      `${stats.db_tables ?? 0} tabla(s) · ${(stats.db_rows ?? 0).toLocaleString("es-AR")} reg.`,
    ],
    ["Privados (files/)", stats.files_bytes],
    ["Caché red", stats.net_cache_bytes],
    ["Respaldos .db", stats.backups_bytes],
    ["Total perfil", stats.total_bytes],
  ];
  for (const [lbl, val, sub] of cards) {
    const card = document.createElement("div");
    card.className = "storage-stat-card";
    const s = document.createElement("span");
    s.className = "muted";
    s.textContent = lbl;
    const v = document.createElement("strong");
    v.textContent = formatBytes(val);
    card.append(s, v);
    if (sub) {
      const subEl = document.createElement("span");
      subEl.className = "muted";
      subEl.style.fontSize = "11px";
      subEl.textContent = sub;
      card.appendChild(subEl);
    }
    statsBox.appendChild(card);
  }

  // Fase 1 #25: Visual SQLite quota bar (green / amber / red)
  const quotaWrap = document.getElementById("sqlite-quota-wrap") as HTMLElement | null;
  const quotaLbl = document.getElementById("sqlite-quota-label") as HTMLElement | null;
  const quotaPct = document.getElementById("sqlite-quota-pct") as HTMLElement | null;
  const quotaFill = document.getElementById("sqlite-quota-fill") as HTMLElement | null;
  const quotaMb = stats.sqlite_quota_mb || 0;
  if (quotaWrap && quotaLbl && quotaPct && quotaFill) {
    if (quotaMb > 0) {
      const quotaBytes = quotaMb * 1024 * 1024;
      const pct = Math.min(100, Math.round((stats.db_bytes / quotaBytes) * 100));
      quotaLbl.textContent = `Cuota SQLite: ${formatBytes(stats.db_bytes)} de ${quotaMb} MB`;
      quotaPct.textContent = `${pct}%`;
      quotaFill.style.width = `${pct}%`;
      quotaFill.dataset.level = pct >= 85 ? "danger" : pct >= 70 ? "warn" : "ok";
      quotaWrap.hidden = false;
    } else {
      quotaWrap.hidden = true;
    }
  }

  // Fase 4 #184: Visual quota bar for `private_storage_mb`
  const privQuotaWrap = document.getElementById("private-quota-wrap") as HTMLElement | null;
  const privQuotaLbl = document.getElementById("private-quota-label") as HTMLElement | null;
  const privQuotaPct = document.getElementById("private-quota-pct") as HTMLElement | null;
  const privQuotaFill = document.getElementById("private-quota-fill") as HTMLElement | null;
  const privQuotaMb = stats.private_storage_quota_mb || 0;
  if (privQuotaWrap && privQuotaLbl && privQuotaPct && privQuotaFill) {
    if (privQuotaMb > 0) {
      const qBytes = privQuotaMb * 1024 * 1024;
      const pct = Math.min(100, Math.round((stats.files_bytes / qBytes) * 100));
      privQuotaLbl.textContent = `Cuota archivos privados: ${formatBytes(stats.files_bytes)} de ${privQuotaMb} MB`;
      privQuotaPct.textContent = `${pct}%`;
      privQuotaFill.style.width = `${pct}%`;
      privQuotaFill.dataset.level = pct >= 85 ? "danger" : pct >= 70 ? "warn" : "ok";
      privQuotaWrap.hidden = false;
    } else {
      privQuotaWrap.hidden = true;
    }
  }

  // Fase 3 #123: Display PRAGMA user_version schema versions
  const verEl = document.getElementById("db-schema-versions") as HTMLElement | null;
  if (verEl) {
    const entries = Object.entries(stats.schema_versions ?? {});
    if (entries.length > 0) {
      verEl.textContent = `Versión de esquema SQLite (user_version): ${entries
        .map(([k, v]) => `${k} = v${v}`)
        .join(" · ")}`;
      verEl.hidden = false;
    } else {
      verEl.hidden = true;
    }
  }

  // Fase 2 #73: Compare disk usage across all profiles of this app
  const cmpBox = document.getElementById("profiles-storage-compare") as HTMLElement | null;
  if (cmpBox) {
    cmpBox.replaceChildren();
    const comparisons = await invoke<ProfileStorageComparison[]>("compare_profiles_storage", {
      moduleId: modId,
    }).catch(() => []);
    for (const c of comparisons) {
      const row = document.createElement("div");
      row.className = "profile-row";
      const lbl = document.createElement("span");
      lbl.textContent = `${c.emoji ? `${c.emoji} ` : ""}${c.label} (${c.profile_id})`;
      const meta = document.createElement("strong");
      meta.textContent = `${formatBytes(c.total_bytes)} (DB ${formatBytes(c.db_bytes)} · ${c.db_rows} reg.)`;
      row.append(lbl, meta);
      cmpBox.appendChild(row);
    }
  }

  // #48 Auto-backup dir label + Fase 5 #221/#222 encryption status & latest health check
  const autoLbl = document.getElementById("auto-backup-dir-label") as HTMLElement;
  const autoEncOn = Boolean(hostSettings.auto_backup_encrypt);
  autoLbl.textContent = hostSettings.auto_backup_dir
    ? `Carpeta configurada: ${hostSettings.auto_backup_dir} (rotación de últimos 4 respaldos · ${autoEncOn ? "Cifrado 🔒" : "Sin cifrar"})`
    : "Sin carpeta automática configurada.";
  const btnAutoDis = document.getElementById("btn-autobackup-decrypt-disable") as HTMLButtonElement | null;
  if (btnAutoDis) btnAutoDis.hidden = !autoEncOn;
  const healthBadge = document.getElementById("auto-backup-health-badge") as HTMLElement | null;
  if (healthBadge) {
    if (hostSettings.auto_backup_dir) {
      const health = await invoke<{
        found: boolean;
        file_name?: string;
        modified_at?: string;
        size_bytes?: number;
        integrity_ok: boolean;
        encrypted?: boolean;
        message?: string;
        error?: string;
      }>("check_latest_auto_backup_health_cmd", { moduleId: modId, profileId: pid }).catch(() => null);
      if (health?.found) {
        const dt = health.modified_at
          ? new Date(health.modified_at).toLocaleString("es-AR")
          : "";
        healthBadge.textContent = health.integrity_ok
          ? `Último auto-respaldo: OK ✓ (${health.file_name}, ${formatBytes(health.size_bytes ?? 0)}, ${dt}${health.encrypted ? ", cifrado" : ""})`
          : `Último auto-respaldo: ⚠ ${health.error ?? "No se pudo verificar integridad"} (${health.file_name ?? ""})`;
        healthBadge.hidden = false;
      } else {
        healthBadge.textContent = health?.message ?? "";
        healthBadge.hidden = !health?.message;
      }
    } else {
      healthBadge.hidden = true;
    }
  }

  // #49 + Fase 3 #121: Searchable pre-migration / pre-restore DB backups
  lastDbBackupsSnapshot = dbBackups;
  renderDbBackupsList();

  // #63 + Fase 1 #31 & #32 + Fase 2 #81/#82/#84: Private files explorer
  lastPrivateFilesSnapshot = privFiles;
  selectedPrivateFileKeys.clear();
  renderPrivateFilesList();
  void refreshPrivateFilesStatsAndTrash(modId, pid);

  // Fase 4 (SPEC.md §12.6): Mediated Read-Only Exchange Links
  await renderExchangeLinksSection();

  // Fase 7 #338: Visual summary of net_cache/ by domain
  const cacheBox = document.getElementById("net-cache-host-summary") as HTMLElement | null;
  if (cacheBox) {
    cacheBox.replaceChildren();
    const cacheItems = await invoke<
      Array<{ host: string; entries: number; total_bytes: number }>
    >("get_net_cache_summary_cmd", { moduleId: modId, profileId: pid }).catch(() => []);
    if (cacheItems.length === 0) {
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = "No hay archivos en caché de red (net_cache/) para este perfil.";
      cacheBox.appendChild(p);
    } else {
      for (const ci of cacheItems) {
        const row = document.createElement("div");
        row.className = "profile-row";
        row.textContent = `${ci.host} · ${ci.entries} archivo(s) · ${formatBytes(ci.total_bytes)}`;
        cacheBox.appendChild(row);
      }
    }
  }

  // Fase 7 #333: Session exported files history (last 10)
  renderSessionExportsList();
}

async function openExchangePowerboxModal(opts: {
  targetModuleId: string;
  targetProfileId: string;
  schema: string;
  reason?: string;
  availableSchemas?: string[];
}): Promise<{ linked: boolean; link_id?: string }> {
  const dlg = document.getElementById("exchange-link-dialog") as HTMLDialogElement | null;
  if (!dlg) return { linked: false };

  const descEl = document.getElementById("exchange-link-desc") as HTMLElement;
  const reasonEl = document.getElementById("exchange-link-reason") as HTMLElement;
  const schemaRow = document.getElementById("exchange-link-schema-row") as HTMLElement;
  const schemaSelect = document.getElementById("exchange-link-schema-select") as HTMLSelectElement;
  const listEl = document.getElementById("exchange-providers-list") as HTMLElement;
  const warnBox = document.getElementById("exchange-l2n-warning") as HTMLElement;
  const warnText = document.getElementById("exchange-l2n-text") as HTMLElement;
  const ackChk = document.getElementById("exchange-ack-l2n") as HTMLInputElement;
  const btnCancel = document.getElementById("btn-exchange-link-cancel") as HTMLButtonElement;
  const btnConfirm = document.getElementById("btn-exchange-link-confirm") as HTMLButtonElement;

  const targetMod = modules.find((m) => m.module_id === opts.targetModuleId);
  const targetName = targetMod?.name ?? opts.targetModuleId;
  const targetProfLabel =
    targetMod?.profiles?.[opts.targetProfileId]?.label ?? opts.targetProfileId;

  let currentSchema = opts.schema;
  let candidates: ExchangeProviderCandidate[] = [];
  let selectedIdx = -1;

  if (opts.availableSchemas && opts.availableSchemas.length > 1) {
    schemaSelect.replaceChildren();
    for (const s of opts.availableSchemas) {
      const o = document.createElement("option");
      o.value = s;
      o.textContent = s;
      o.selected = s === currentSchema;
      schemaSelect.appendChild(o);
    }
    schemaRow.hidden = false;
  } else {
    schemaRow.hidden = true;
  }

  if (opts.reason) {
    reasonEl.textContent = `Motivo informado por la app: «${opts.reason}»`;
    reasonEl.hidden = false;
  } else {
    reasonEl.hidden = true;
  }

  const syncConfirmState = () => {
    const sel = selectedIdx >= 0 ? candidates[selectedIdx] : null;
    if (!sel) {
      warnBox.hidden = true;
      btnConfirm.disabled = true;
      return;
    }
    if (sel.local_to_net_risk) {
      warnText.textContent = `«${targetName}» tiene acceso a red (${sel.target_net_hosts.join(", ") || "HTTPS"}) y va a poder leer datos de «${sel.source_module_name}», que es 100% local.`;
      warnBox.hidden = false;
      btnConfirm.disabled = !ackChk.checked;
    } else {
      warnBox.hidden = true;
      btnConfirm.disabled = false;
    }
  };

  const loadCandidates = async () => {
    descEl.textContent = `«${targetName}» (perfil ${targetProfLabel}) solicita leer en solo lectura una fuente compatible con «${currentSchema}». Elegí qué aplicación querés conectar:`;
    listEl.replaceChildren();
    selectedIdx = -1;
    ackChk.checked = false;
    warnBox.hidden = true;
    btnConfirm.disabled = true;

    try {
      candidates = await invoke<ExchangeProviderCandidate[]>(
        "exchange_list_providers_for_schema",
        {
          schema: currentSchema,
          targetModuleId: opts.targetModuleId,
          targetProfileId: opts.targetProfileId,
        }
      );
    } catch {
      candidates = [];
    }

    if (candidates.length === 0) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = `No tenés ninguna aplicación instalada que publique fuentes compatibles con «${currentSchema}».`;
      listEl.appendChild(empty);
      return;
    }

    candidates.forEach((c, idx) => {
      const label = document.createElement("label");
      label.className = "exchange-provider-card";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "exchange-provider-choice";
      radio.value = String(idx);
      radio.addEventListener("change", () => {
        selectedIdx = idx;
        ackChk.checked = false;
        syncConfirmState();
      });

      const body = document.createElement("div");
      body.className = "exchange-provider-body";
      const head = document.createElement("strong");
      head.textContent = `${c.source_module_name} (${c.source_profile_label}) · fuente «${c.feed_id}»`;
      body.appendChild(head);

      if (c.description) {
        const d = document.createElement("span");
        d.className = "muted";
        d.textContent = c.description;
        body.appendChild(d);
      }

      const cols = document.createElement("span");
      cols.className = "muted";
      cols.style.fontSize = "0.8rem";
      cols.textContent = `Columnas compartidas (solo lectura): ${c.columns.join(", ")}`;
      body.appendChild(cols);

      const badges = document.createElement("div");
      badges.className = "exchange-badges";
      const ro = document.createElement("span");
      ro.className = "badge";
      ro.textContent = "✓ Solo lectura";
      badges.appendChild(ro);
      if (c.cross_profile) {
        const cp = document.createElement("span");
        cp.className = "badge badge-warn";
        cp.textContent = `⚠ Cruce de perfiles (${c.source_profile_label} → ${targetProfLabel})`;
        badges.appendChild(cp);
      }
      if (c.local_to_net_risk) {
        const rn = document.createElement("span");
        rn.className = "badge badge-danger";
        rn.textContent = "⚠ Local → App con red";
        badges.appendChild(rn);
      }
      body.appendChild(badges);

      label.append(radio, body);
      listEl.appendChild(label);
    });
  };

  await loadCandidates();

  return new Promise<{ linked: boolean; link_id?: string }>((resolve) => {
    let settled = false;
    const finish = (outcome: { linked: boolean; link_id?: string }) => {
      if (settled) return;
      settled = true;
      schemaSelect.onchange = null;
      ackChk.onchange = null;
      btnCancel.onclick = null;
      btnConfirm.onclick = null;
      if (dlg.open) dlg.close();
      resolve(outcome);
    };

    schemaSelect.onchange = () => {
      currentSchema = schemaSelect.value;
      void loadCandidates();
    };
    ackChk.onchange = () => syncConfirmState();
    btnCancel.onclick = () => finish({ linked: false });
    dlg.addEventListener("cancel", () => finish({ linked: false }), { once: true });
    dlg.addEventListener("close", () => finish({ linked: false }), { once: true });

    btnConfirm.onclick = async () => {
      const sel = selectedIdx >= 0 ? candidates[selectedIdx] : null;
      if (!sel) return;
      if (sel.local_to_net_risk && !ackChk.checked) return;
      btnConfirm.disabled = true;
      try {
        const created = await invoke<{ link_id: string }>("exchange_create_link", {
          sourceModuleId: sel.source_module_id,
          sourceProfileId: sel.source_profile_id,
          feedId: sel.feed_id,
          targetModuleId: opts.targetModuleId,
          targetProfileId: opts.targetProfileId,
          acknowledgeLocalToNet: sel.local_to_net_risk ? ackChk.checked : false,
        });
        showToast(
          "success",
          `Fuente «${sel.feed_id}» de ${sel.source_module_name} conectada en solo lectura.`
        );
        if (dlgSettings.open) {
          void renderExchangeLinksSection();
        }
        finish({ linked: true, link_id: created.link_id });
      } catch (e: any) {
        showToast("error", e?.message ?? String(e));
        syncConfirmState();
      }
    };

    dlg.showModal();
  });
}

async function renderExchangeLinksSection() {
  const listEl = document.getElementById("exchange-links-list") as HTMLUListElement | null;
  const btnConnect = document.getElementById(
    "btn-exchange-connect-manual"
  ) as HTMLButtonElement | null;
  if (!listEl) return;

  const activeMod = getActiveModuleRecord();
  const consumes = activeMod?.granted_scopes.exchange?.consumes ?? [];
  if (btnConnect) {
    btnConnect.hidden = !(activeModuleId && consumes.length > 0);
  }

  let links: ExchangeLinkSummary[] = [];
  try {
    links = await invoke<ExchangeLinkSummary[]>("exchange_list_links");
  } catch {
    links = [];
  }

  listEl.replaceChildren();
  if (links.length === 0) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "Todavía no hay vínculos activos entre aplicaciones.";
    listEl.appendChild(li);
    await renderExchangeAuditBox();
    return;
  }

  for (const l of links) {
    const li = document.createElement("li");
    li.className = "profile-item";

    const info = document.createElement("div");
    info.className = "stack";
    info.style.gap = "0.2rem";

    const flow = document.createElement("span");
    flow.className = "exchange-link-flow";
    flow.textContent = `${l.source_module_name} (${l.source_profile_label}) ──[${l.feed_id} · ${l.schema}]──▶ ${l.target_module_name} (${l.target_profile_label})`;
    info.appendChild(flow);

    if (l.columns.length > 0) {
      const cols = document.createElement("span");
      cols.className = "muted";
      cols.style.fontSize = "0.8rem";
      cols.textContent = `Columnas: ${l.columns.join(", ")}`;
      info.appendChild(cols);
    }

    const badges = document.createElement("div");
    badges.className = "exchange-badges";
    const statusBadge = document.createElement("span");
    statusBadge.className = l.status === "paused" ? "badge badge-warn" : "badge";
    statusBadge.textContent = l.status === "paused" ? "⏸ Pausado" : "✓ Solo lectura";
    badges.appendChild(statusBadge);
    if (l.cross_profile) {
      const cp = document.createElement("span");
      cp.className = "badge badge-warn";
      cp.textContent = "⚠ Cruce de perfiles";
      badges.appendChild(cp);
    }
    if (l.local_to_net_risk) {
      const rn = document.createElement("span");
      rn.className = "badge badge-danger";
      rn.textContent = "⚠ App con red";
      badges.appendChild(rn);
    }
    info.appendChild(badges);

    const actions = document.createElement("div");
    actions.className = "inline-actions";

    const btnToggle = document.createElement("button");
    btnToggle.type = "button";
    btnToggle.className = "btn btn-sm";
    btnToggle.textContent = l.status === "paused" ? "Reactivar" : "Pausar";
    btnToggle.addEventListener("click", async () => {
      const nextStatus = l.status === "paused" ? "active" : "paused";
      try {
        await invoke("exchange_set_link_status", { linkId: l.link_id, status: nextStatus });
        showToast(
          "info",
          nextStatus === "paused" ? "Vínculo pausado." : "Vínculo reactivado."
        );
        await renderExchangeLinksSection();
      } catch (e: any) {
        showToast("error", e?.message ?? String(e));
      }
    });

    const btnRevoke = document.createElement("button");
    btnRevoke.type = "button";
    btnRevoke.className = "btn btn-sm btn-danger";
    btnRevoke.textContent = "Revocar";
    btnRevoke.addEventListener("click", async () => {
      try {
        await invoke("exchange_revoke_link", { linkId: l.link_id });
        showToast("info", "Vínculo revocado de forma inmediata.");
        await renderExchangeLinksSection();
      } catch (e: any) {
        showToast("error", e?.message ?? String(e));
      }
    });

    actions.append(btnToggle, btnRevoke);
    li.append(info, actions);
    listEl.appendChild(li);
  }

  await renderExchangeAuditBox();
}

async function renderExchangeAuditBox() {
  const box = document.getElementById("exchange-audit-list") as HTMLElement | null;
  if (!box) return;
  let entries: ExchangeAuditEntry[] = [];
  try {
    entries = await invoke<ExchangeAuditEntry[]>("exchange_get_audit", { limit: 100 });
  } catch {
    entries = [];
  }
  box.replaceChildren();
  if (entries.length === 0) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "Sin consultas entre aplicaciones registradas todavía.";
    box.appendChild(p);
    return;
  }
  for (const e of entries) {
    const row = document.createElement("div");
    row.className = "audit-row";
    const statusSym = e.outcome === "ok" ? "✓" : "✗";
    row.textContent = `${e.timestamp.slice(0, 19).replace("T", " ")} · ${e.source_label} → ${e.target_label} [${e.schema}] · ${statusSym} ${e.outcome} · ${e.row_count} fila(s) (${e.duration_ms} ms)`;
    box.appendChild(row);
  }
}

document.getElementById("btn-clear-exchange-audit")?.addEventListener("click", async () => {
  try {
    await invoke("exchange_clear_audit");
    await renderExchangeAuditBox();
    showToast("info", "Historial de auditoría de intercambios limpiado.");
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

document.getElementById("btn-exchange-connect-manual")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const consumes = getActiveModuleRecord()?.granted_scopes.exchange?.consumes ?? [];
  if (consumes.length === 0) return;
  await openExchangePowerboxModal({
    targetModuleId: activeModuleId,
    targetProfileId: activeProfileId,
    schema: consumes[0],
    availableSchemas: consumes,
  });
});

document.getElementById("btn-reminder-backup-now")?.addEventListener("click", () => {
  void openSettingsModal("data");
});
document.getElementById("btn-reminder-dismiss")?.addEventListener("click", () => {
  if (activeModuleId) reminderDismissedFor.add(`${activeModuleId}::${activeProfileId}`);
  elBackupReminderBanner.hidden = true;
});

document.getElementById("btn-clear-net-cache")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const freed = await invoke<number>("clear_profile_cache", {
    moduleId: activeModuleId,
    profileId: activeProfileId,
  });
  showToast("success", `Caché de red liberada (${formatBytes(freed)}).`);
  await refreshDataModal();
});

document.getElementById("btn-optimize-db")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  try {
    const res = await invoke<{ freed_bytes: number; databases: string[] }>("optimize_profile_db", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
    });
    showToast(
      "success",
      `Bases optimizadas (${res.databases.join(", ") || "ninguna"}). Espacio liberado: ${formatBytes(res.freed_bytes)}.`
    );
    await refreshDataModal();
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

document.getElementById("btn-pick-autobackup-dir")?.addEventListener("click", async () => {
  const dir = await invoke<string | null>("pick_auto_backup_dir");
  if (!dir) return;
  hostSettings = await invoke<GlobalSettings>("get_global_settings");
  showToast("success", `Carpeta de respaldos automáticos guardada: ${dir}`);
  await refreshDataModal();
});

document.getElementById("btn-run-autobackup-now")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  try {
    await invoke("run_auto_backup_now", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
    });
    await refreshModules();
    elBackupReminderBanner.hidden = true;
    showToast("success", "Respaldo automático rotativo completado.");
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

function renderBackupInspectionBox(path: string, insp: BackupInspection) {
  pendingBackupInspectPath = path;
  const box = document.getElementById("backup-inspect-box") as HTMLElement;
  box.replaceChildren();
  box.hidden = false;

  const title = document.createElement("strong");
  title.textContent = insp.encrypted ? "Respaldo cifrado (.appbackup)" : "Respaldo ZIP (.appbackup)";
  box.appendChild(title);

  if (insp.encrypted && !insp.unlocked) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent =
      "Este respaldo está cifrado. Ingresá la contraseña arriba y hacé clic en «Desbloquear e inspeccionar».";
    const btnUnlock = document.createElement("button");
    btnUnlock.type = "button";
    btnUnlock.className = "btn btn-sm btn-primary";
    btnUnlock.textContent = "Desbloquear e inspeccionar";
    btnUnlock.addEventListener("click", async () => {
      if (!activeModuleId || !pendingBackupInspectPath) return;
      const pass = (document.getElementById("backup-passphrase") as HTMLInputElement).value || null;
      try {
        const nextInsp = await invoke<BackupInspection>("inspect_backup_path", {
          moduleId: activeModuleId,
          backupPath: pendingBackupInspectPath,
          passphrase: pass,
        });
        renderBackupInspectionBox(pendingBackupInspectPath, nextInsp);
      } catch (e: any) {
        showToast("error", e?.message ?? String(e));
      }
    });
    box.append(p, btnUnlock);
    return;
  }

  const lines = [
    `App: ${insp.module_id ?? "?"} v${insp.module_version ?? "?"} · Perfil original: ${insp.profile_id ?? "?"}`,
    `Fecha: ${insp.created_at ?? "?"} · Tamaño: ${formatBytes(insp.total_bytes)}`,
    ...(insp.comment ? [`Nota del respaldo: «${insp.comment}»`] : []),
    `Bases SQLite: ${insp.db_files.join(", ") || "ninguna"} · Archivos totales: ${insp.file_count}`,
    `Integridad SHA-256: ${insp.integrity_ok ? "Verificada ✓" : "DAÑADO ⚠"} · Compatible: ${insp.matches_module ? "Sí ✓" : "No corresponde a esta app ⚠"}`,
  ];
  for (const l of lines) {
    const p = document.createElement("div");
    p.textContent = l;
    box.appendChild(p);
  }
  // Fase 7 #324: Warn if backup was created with a newer version of the module than installed
  if (insp.newer_module_version_warning) {
    const warn = document.createElement("div");
    warn.className = "warning-box";
    warn.style.marginTop = "0.45rem";
    warn.textContent = `⚠ Este respaldo fue creado con una versión más nueva de la app (v${insp.module_version ?? "?"}). Conviene actualizar primero la aplicación antes de restaurarlo.`;
    box.appendChild(warn);
  }

  // Fase 4 #174: Side-by-side DB row count comparison (Backup vs Live profile)
  const backupCounts = insp.db_row_counts ?? {};
  const liveCounts = insp.live_db_row_counts ?? {};
  if (Object.keys(backupCounts).length > 0) {
    const cmp = document.createElement("div");
    cmp.className = "muted";
    cmp.style.fontSize = "0.84rem";
    const parts = Object.entries(backupCounts).map(([dbf, bRows]) => {
      const lRows = liveCounts[dbf] ?? 0;
      const diff = bRows - lRows;
      const sign = diff > 0 ? `+${diff}` : `${diff}`;
      return `${dbf}: respaldo ${bRows} reg. vs actual ${lRows} reg. (${sign})`;
    });
    cmp.textContent = `Comparación de registros: ${parts.join(" · ")}`;
    box.appendChild(cmp);
  }

  if (insp.integrity_ok && insp.matches_module) {
    // Fase 4 #173: Selective component restore checkboxes
    const selGroup = document.createElement("div");
    selGroup.className = "inline-actions";
    selGroup.style.flexWrap = "wrap";
    const mkSel = (lblText: string, checked = true) => {
      const lbl = document.createElement("label");
      lbl.className = "inline-option";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = checked;
      lbl.append(cb, document.createTextNode(lblText));
      selGroup.appendChild(lbl);
      return cb;
    };
    const chkDb = mkSel("Bases SQLite", insp.db_files.length > 0);
    const chkSettings = mkSel("Ajustes / Membrete", insp.has_settings !== false);
    const chkFiles = mkSel("Archivos privados", insp.has_files !== false);
    const chkTemplates = mkSel("Plantillas Typst", Boolean(insp.has_templates));

    // #47 Option to restore into a new separate profile
    const newProfLbl = document.createElement("label");
    newProfLbl.className = "inline-option";
    const chkNew = document.createElement("input");
    chkNew.type = "checkbox";
    newProfLbl.append(chkNew, document.createTextNode("Restaurar como perfil separado (sin pisar el actual)"));

    const newNameIn = document.createElement("input");
    newNameIn.type = "text";
    newNameIn.placeholder = "Nombre del perfil nuevo (ej.: Respaldo dic)";
    newNameIn.hidden = true;
    chkNew.addEventListener("change", () => {
      newNameIn.hidden = !chkNew.checked;
    });

    const btnConfirm = document.createElement("button");
    btnConfirm.type = "button";
    btnConfirm.className = "btn btn-sm btn-primary";
    btnConfirm.textContent = "Confirmar restauración";
    btnConfirm.addEventListener("click", async () => {
      if (!activeModuleId || !pendingBackupInspectPath) return;
      if (!chkDb.checked && !chkSettings.checked && !chkFiles.checked && !chkTemplates.checked) {
        showToast("warning", "Seleccioná al menos un componente para restaurar.");
        return;
      }
      const modId = activeModuleId;
      const pass = (document.getElementById("backup-passphrase") as HTMLInputElement).value || null;
      const newLabel = chkNew.checked ? newNameIn.value.trim() || "Perfil restaurado" : null;
      try {
        const res = await invoke<{ profile_id: string }>("restore_backup_from_path", {
          moduleId: modId,
          profileId: activeProfileId,
          backupPath: pendingBackupInspectPath,
          passphrase: pass,
          createNewProfileLabel: newLabel,
          selection: {
            restore_db: chkDb.checked,
            restore_settings: chkSettings.checked,
            restore_files: chkFiles.checked,
            restore_templates: chkTemplates.checked,
          },
        });
        box.hidden = true;
        pendingBackupInspectPath = null;
        await refreshModules();
        showToast("success", `Respaldo restaurado en el perfil '${res.profile_id}'.`);
        dlgSettings.close();
        await openApp(modId, res.profile_id, false);
      } catch (e: any) {
        const msg = e?.message ?? String(e);
        renderBackupErrorWizard(msg);
        showToast("error", msg);
      }
    });

    box.append(selGroup, newProfLbl, newNameIn, btnConfirm);
  } else if (!insp.integrity_ok || !insp.matches_module) {
    // Fase 8 #372: Explain why restore is blocked
    const reason = !insp.integrity_ok
      ? "La verificación SHA-256 falló: el archivo .appbackup está truncado o alterado."
      : `El respaldo corresponde al módulo '${insp.module_id ?? "?"}', distinto de '${activeModuleId ?? "?"}'.`;
    const hintBox = document.createElement("div");
    hintBox.className = "warning-box";
    hintBox.style.marginTop = "0.45rem";
    hintBox.textContent = `⚠ Restauración detenida: ${reason} Probá con otro archivo .appbackup o abrí la aplicación correspondiente.`;
    box.appendChild(hintBox);
  }
}

function renderBackupErrorWizard(errMsg: string) {
  // Fase 8 #372: Step-by-step guided recovery assistant on backup/restore failure
  const box = document.getElementById("backup-inspect-box") as HTMLElement | null;
  if (!box) return;
  box.replaceChildren();
  box.hidden = false;

  const heading = document.createElement("strong");
  heading.textContent = "Asistente de recuperación tras error de respaldo";
  const errEl = document.createElement("p");
  errEl.className = "warning-box";
  errEl.style.marginTop = "0.35rem";
  errEl.textContent = errMsg;

  const lower = errMsg.toLowerCase();
  const hints: string[] = [];
  if (lower.includes("clave") || lower.includes("contraseña") || lower.includes("decrypt") || lower.includes("aead") || lower.includes("passphrase")) {
    hints.push("1. Clave incorrecta: verificá mayúsculas, espacios al final o teclado numérico e intentá desbloquear nuevamente.");
  } else if (lower.includes("correspond") || lower.includes("module") || lower.includes("distint")) {
    hints.push("1. Aplicación distinta: este archivo pertenece a otra Paltapp. Abrí primero la aplicación correcta desde el lanzador.");
  } else if (lower.includes("sha") || lower.includes("zip") || lower.includes("trunc") || lower.includes("corrupt") || lower.includes("eof")) {
    hints.push("1. Archivo truncado o dañado: verificá que la copia desde pendrive o nube haya finalizado y probá con un respaldo anterior.");
  } else {
    hints.push("1. Revisá si el archivo es un .appbackup válido generado desde paltaforma y si la contraseña (en caso de estar cifrado) coincide.");
  }
  hints.push("2. Antes de reintentar sobre datos actuales, marcá «Restaurar como perfil separado» para probar sin sobrescribir tu perfil activo.");
  hints.push("3. Si el error persiste, podés revisar los respaldos rotativos automáticos desde el botón «Historial de respaldos» o abrir «Diagnóstico».");

  const list = document.createElement("ul");
  list.style.margin = "0.4rem 0 0.5rem 1.2rem";
  for (const h of hints) {
    const li = document.createElement("li");
    li.textContent = h;
    list.appendChild(li);
  }
  box.append(heading, errEl, list);
}

document.getElementById("btn-inspect-backup")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const pass = (document.getElementById("backup-passphrase") as HTMLInputElement).value || null;
  try {
    const res = await invoke<[string, BackupInspection] | null>("pick_and_inspect_backup", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
      passphrase: pass,
    });
    if (!res) return;
    renderBackupInspectionBox(res[0], res[1]);
  } catch (e: any) {
    const msg = e?.message ?? String(e);
    renderBackupErrorWizard(msg);
    showToast("error", msg);
  }
});

// ===== QoL Categories 7 & 8: Enhanced Settings Modal =====
function renderAuditEntries(filterText: string) {
  const auditBox = document.getElementById("settings-net-audit") as HTMLElement;
  auditBox.replaceChildren();
  const q = filterText.trim().toLowerCase();
  const filtered = lastAuditSnapshot.filter((item) => {
    if (!q) return true;
    const st = item.error_code ?? String(item.status ?? "");
    return (
      item.host.toLowerCase().includes(q) ||
      item.profile_id.toLowerCase().includes(q) ||
      item.method.toLowerCase().includes(q) ||
      st.toLowerCase().includes(q) ||
      (item.from_cache && "cache caché".includes(q))
    );
  });
  if (filtered.length === 0) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "Sin actividad de red que coincida con el filtro.";
    auditBox.appendChild(empty);
    return;
  }
  const ul = document.createElement("ul");
  ul.className = "audit-list";
  for (const item of filtered.slice(0, 60)) {
    const li = document.createElement("li");
    li.className = "audit-item";
    // Fase 2 #88 & Fase 4 #186: Show age, max_age_secs & Vigente/Vencido status on cached responses
    let cacheSuffix = "";
    if (item.from_cache) {
      const mins =
        typeof item.cache_age_secs === "number" ? Math.max(0, Math.floor(item.cache_age_secs / 60)) : null;
      const staleLabel =
        item.cache_stale === true ? " · Vencido ⚠" : item.cache_stale === false ? " · Vigente ✓" : "";
      const maxMin =
        typeof item.cache_max_age_secs === "number"
          ? ` / TTL ${Math.round(item.cache_max_age_secs / 60)} min`
          : "";
      cacheSuffix =
        mins !== null
          ? ` (caché · hace ${mins} min${maxMin}${staleLabel})`
          : ` (caché${staleLabel})`;
    }
    const st = item.error_code
      ? `ERROR ${item.error_code}`
      : `HTTP ${item.status ?? "?"}${cacheSuffix}`;
    // Fase 5 #238 & #240: Show redirect hops + sanitized auth header name (never value!)
    const redirPart =
      typeof item.redirect_count === "number" && item.redirect_count > 0
        ? ` · ↪ ${item.redirect_count} redir.${item.final_host ? ` → ${item.final_host}` : ""}`
        : "";
    const authPart = item.injected_auth_header ? ` · auth[${item.injected_auth_header}]` : "";
    const isHttp4xx5xx =
      Boolean(item.error_code) || (typeof item.status === "number" && item.status >= 400);
    // Fase 8 #388: Accessible non-color-only symbol highlight for 4xx/5xx & network errors
    const errPrefix = isHttp4xx5xx
      ? typeof item.status === "number" && item.status >= 500
        ? "⛔ "
        : "⚠ "
      : "";
    if (isHttp4xx5xx) li.classList.add("audit-http-error");
    const relTime = item.timestamp
      ? ` · ${formatRelativeTimeLocalized(item.timestamp, normalizeUiLocale(hostSettings.locale))}`
      : "";
    const txtSpan = document.createElement("span");
    txtSpan.textContent = `${errPrefix}[${item.profile_id}] ${item.method} ${item.host} → ${st} (${item.bytes} B)${redirPart}${authPart}${relTime}`;
    // Fase 9 #438: Sanitized curl copy button (never exposes auth headers or sensitive tokens)
    const btnCurl = document.createElement("button");
    btnCurl.type = "button";
    btnCurl.className = "btn btn-sm btn-ghost";
    btnCurl.style.marginLeft = "0.5rem";
    btnCurl.textContent = "Copiar curl";
    btnCurl.title = "Copiar comando curl sanitizado (sin cabeceras de autenticación)";
    btnCurl.addEventListener("click", async () => {
      const m = String(item.method || "GET").toUpperCase();
      const targetUrl = `https://${item.host}/`;
      const cmd = m === "GET" ? `curl -i '${targetUrl}'` : `curl -i -X ${m} '${targetUrl}'`;
      try {
        await navigator.clipboard?.writeText(cmd);
        showToast("success", "Comando curl sanitizado copiado al portapapeles.");
      } catch {
        showToast("info", cmd);
      }
    });
    li.append(txtSpan, btnCurl);
    if (item.sanitized_headers && item.sanitized_headers.length > 0) {
      li.title = `Cabeceras enviadas (sin valores): ${item.sanitized_headers.join(", ")}`;
    }
    ul.appendChild(li);
  }
  auditBox.appendChild(ul);
}

// Fase 3 #136: Export network audit log as CSV or JSON download
function downloadTextFile(filename: string, mime: string, content: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

document.getElementById("btn-export-audit-csv")?.addEventListener("click", () => {
  const header = "timestamp,module_id,profile_id,method,host,status,from_cache,cache_age_secs,bytes,error_code";
  const rows = lastAuditSnapshot.map((i) =>
    [
      i.timestamp,
      i.module_id,
      i.profile_id,
      i.method,
      i.host,
      i.status ?? "",
      i.from_cache,
      i.cache_age_secs ?? "",
      i.bytes,
      i.error_code ?? "",
    ].join(",")
  );
  downloadTextFile("auditoria-red.csv", "text/csv;charset=utf-8", `${[header, ...rows].join("\n")}\n`);
  showToast("success", "Auditoría de red exportada en CSV.");
});

document.getElementById("btn-export-audit-json")?.addEventListener("click", () => {
  downloadTextFile(
    "auditoria-red.json",
    "application/json;charset=utf-8",
    JSON.stringify(lastAuditSnapshot, null, 2)
  );
  showToast("success", "Auditoría de red exportada en JSON.");
});

document.getElementById("audit-filter-input")?.addEventListener("input", (e) => {
  renderAuditEntries((e.target as HTMLInputElement).value);
});

document.getElementById("btn-copy-audit")?.addEventListener("click", async () => {
  const lines = lastAuditSnapshot.map(
    (i) =>
      `${i.timestamp} [${i.profile_id}] ${i.method} ${i.host} -> ${i.error_code ?? i.status ?? "?"}${i.from_cache ? " (cache)" : ""} (${i.bytes} B)`
  );
  try {
    await navigator.clipboard.writeText(lines.join("\n") || "(sin actividad de red)");
    showToast("success", "Log de actividad de red copiado al portapapeles.");
  } catch {
    showToast("warning", "No se pudo copiar el log.");
  }
});

// Fase 1 #38: Clear network audit log for the active module
document.getElementById("btn-clear-audit")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  try {
    await invoke("clear_network_audit", { moduleId: activeModuleId });
    lastAuditSnapshot = [];
    renderAuditEntries("");
    showToast("info", "Historial de auditoría de red limpiado.");
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

document.getElementById("btn-run-net-diag")?.addEventListener("click", async () => {
  const out = document.getElementById("settings-net-diag-out") as HTMLElement;
  const lanOut = document.getElementById("settings-lan-diag-out") as HTMLElement | null;
  out.textContent = "Verificando...";
  try {
    const diag = await invoke<{
      offline_mode: boolean;
      https_proxy_configured: boolean;
      https_proxy_reachable?: boolean | null;
      https_proxy_warning?: string | null;
      native_root_certs_enabled?: boolean;
      dns_ok: boolean;
      dns_latency_ms?: number | null;
      https_latency_ms?: number | null;
      audit_entries: number;
    }>("get_network_diagnostics");
    const dnsLat = typeof diag.dns_latency_ms === "number" ? ` (${diag.dns_latency_ms} ms)` : "";
    const tlsLat = typeof diag.https_latency_ms === "number" ? ` · TCP 443: ${diag.https_latency_ms} ms` : "";
    const proxyTxt = !diag.https_proxy_configured
      ? "No configurado"
      : diag.https_proxy_reachable === false
        ? `⚠ NO RESPONDE (${diag.https_proxy_warning ?? "falla de proxy"})`
        : "Activo ✓";
    const caTxt = diag.native_root_certs_enabled ? " · CA del SO: ✓" : "";
    out.textContent = `Offline: ${diag.offline_mode ? "Sí" : "No"} · DNS: ${diag.dns_ok ? `OK ✓${dnsLat}` : "Inaccesible"}${tlsLat} · HTTPS_PROXY: ${proxyTxt}${caTxt}`;
    if (diag.https_proxy_configured && diag.https_proxy_reachable === false) {
      showToast(
        "warning",
        "HTTPS_PROXY está configurado pero no responde. Revisá tu proxy corporativo antes de asumir caída de internet."
      );
    }

    // Fase 3 #140: Also test reachability of allowed_local_hosts for active app
    const localHosts = getActiveModuleRecord()?.granted_scopes.net?.allowed_local_hosts ?? [];
    if (lanOut && localHosts.length > 0) {
      const checks = await invoke<Array<{ host: string; reachable: boolean; latency_ms: number }>>(
        "check_local_hosts_reachability_cmd",
        { hosts: localHosts }
      );
      lanOut.textContent = `Hosts LAN: ${checks
        .map((c) => `${c.host} ${c.reachable ? `✓ (${c.latency_ms} ms)` : "✗ sin respuesta"}`)
        .join(" · ")}`;
      lanOut.hidden = false;
    } else if (lanOut) {
      lanOut.hidden = true;
    }
  } catch (e: any) {
    out.textContent = e?.message ?? String(e);
  }
});

async function openSettingsModal(
  initialTab: "config" | "data" | "profiles" | "about" = "config"
) {
  if (!activeModuleId) return;
  const modId = activeModuleId;
  const mod = getActiveModuleRecord();

  (document.getElementById("backup-passphrase") as HTMLInputElement).value = "";
  (document.getElementById("backup-passphrase-confirm") as HTMLInputElement).value = "";
  syncBackupStrengthMeter();
  (document.getElementById("backup-inspect-box") as HTMLElement).hidden = true;
  pendingBackupInspectPath = null;

  // #80 Active + revoked permissions with re-grant support
  const declaredCaps = await invoke<string[]>("get_module_declared_capabilities", {
    moduleId: modId,
  }).catch(() => []);
  const grantedMap: Record<string, boolean> = {
    "native.net": Boolean(mod?.granted_scopes.net),
    "native.files": Boolean(mod?.granted_scopes.files),
    "native.folders": Boolean(mod?.granted_scopes.folders),
    "native.typst": Boolean(mod?.granted_scopes.typst?.enabled),
    "native.sqlite": Object.keys(mod?.granted_scopes.sqlite ?? {}).length > 0,
    "native.sidecar": Boolean(mod?.granted_scopes.sidecar),
    "native.exchange": Boolean(mod?.granted_scopes.exchange),
  };

  const container = document.getElementById("settings-permissions") as HTMLElement;
  container.replaceChildren();
  const capsToShow = declaredCaps.length > 0 ? declaredCaps : Object.keys(grantedMap);
  for (const cap of capsToShow) {
    const row = document.createElement("div");
    row.className = "profile-row";
    const isGranted = Boolean(grantedMap[cap]);
    const lbl = document.createElement("span");
    lbl.textContent = isGranted ? `${cap} — Otorgado ✓` : `${cap} — Revocado`;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = isGranted ? "btn btn-sm" : "btn btn-sm btn-primary";
    btn.textContent = isGranted ? "Revocar" : "Re-otorgar";
    btn.addEventListener("click", async () => {
      if (isGranted) {
        // Fase 2 #90: Explicit confirmation before revoking native.sqlite on an active app
        if (
          cap === "native.sqlite" &&
          !window.confirm(
            "Si revocás 'native.sqlite', esta aplicación dejará de poder leer y guardar sus datos locales hasta que vuelvas a otorgarle el permiso. ¿Continuar?"
          )
        ) {
          return;
        }
        await invoke("revoke_module_permissions", { moduleId: modId, capability: cap });
        showToast("info", `Permiso ${cap} revocado.`);
      } else {
        if (!window.confirm(`¿Volver a otorgar el permiso '${cap}' declarado en el manifiesto?`)) {
          return;
        }
        await invoke("restore_module_permission", { moduleId: modId, capability: cap });
        showToast("success", `Permiso ${cap} re-otorgado.`);
      }
      await refreshModules();
      await openSettingsModal();
    });
    row.append(lbl, btn);
    container.appendChild(row);
  }

  // #62 Persistent folders manager
  const foldersList = document.getElementById("settings-folders-list") as HTMLElement;
  foldersList.replaceChildren();
  const folders = await invoke<PersistentFolderRecord[]>("list_granted_folders", {
    moduleId: modId,
    profileId: activeProfileId,
  });
  if (folders.length === 0) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "Sin carpetas persistentes autorizadas en este perfil.";
    foldersList.appendChild(li);
  } else {
    for (const f of folders) {
      const li = document.createElement("li");
      li.className = "profile-row";
      const txt = document.createElement("span");
      txt.className = "inline-actions";
      txt.appendChild(
        document.createTextNode(
          `${f.display_name} (${f.read_only ? "solo lectura" : "lectura y escritura"})`
        )
      );
      // Fase 1 #35: Revalidate persistent folder existence on OS
      if (f.exists === false) {
        const warn = document.createElement("span");
        warn.className = "badge badge-warn";
        warn.textContent = "Carpeta no encontrada ⚠";
        warn.title = "Esta carpeta fue movida o eliminada del sistema operativo.";
        txt.appendChild(warn);
      }
      const acts = document.createElement("div");
      acts.className = "inline-actions";
      // Fase 6 #285: User override to force any persistent folder into read-only mode
      const roLbl = document.createElement("label");
      roLbl.className = "inline-option";
      roLbl.title = "Bloquear escrituras en esta carpeta aunque el manifiesto las permita";
      const roChk = document.createElement("input");
      roChk.type = "checkbox";
      roChk.checked = Boolean(f.read_only);
      roChk.addEventListener("change", async () => {
        try {
          await invoke("set_persistent_folder_readonly_cmd", {
            moduleId: modId,
            profileId: activeProfileId,
            folderId: f.folder_id,
            readOnly: roChk.checked,
          });
          showToast(
            "info",
            roChk.checked
              ? `Carpeta '${f.display_name}' marcada como solo lectura.`
              : `Carpeta '${f.display_name}' habilitada según manifiesto.`
          );
          await openSettingsModal("config");
        } catch (e: any) {
          showToast("error", e?.message ?? String(e));
        }
      });
      roLbl.append(roChk, document.createTextNode("Solo lectura"));
      acts.appendChild(roLbl);

      // Fase 3 #134: Open persistent folder in OS file explorer
      if (f.exists !== false) {
        const btnOpenDir = document.createElement("button");
        btnOpenDir.type = "button";
        btnOpenDir.className = "btn btn-sm";
        btnOpenDir.textContent = "Abrir carpeta";
        btnOpenDir.addEventListener("click", async () => {
          try {
            await invoke("open_granted_folder_in_explorer", {
              moduleId: modId,
              profileId: activeProfileId,
              folderId: f.folder_id,
            });
          } catch (e: any) {
            showToast("error", e?.message ?? String(e));
          }
        });
        acts.appendChild(btnOpenDir);
        // Fase 10 #481: Opt-in watched folder scanner for newly arrived files
        const btnWatchScan = document.createElement("button");
        btnWatchScan.type = "button";
        btnWatchScan.className = "btn btn-sm";
        btnWatchScan.textContent = "Buscar nuevos";
        btnWatchScan.title = "Detectar nuevos archivos (CSV, PDF, etc.) en esta carpeta autorizada";
        btnWatchScan.addEventListener("click", async () => {
          const watchKey = `paltaforma:watch:${modId}:${activeProfileId}:${f.folder_id}`;
          let known: string[] = [];
          try {
            known = JSON.parse(localStorage.getItem(watchKey) || "[]");
          } catch {
            known = [];
          }
          try {
            const found = await invoke<Array<{ name: string; size_bytes: number }>>(
              "scan_watched_folder_new_files_cmd",
              {
                moduleId: modId,
                profileId: activeProfileId,
                folderId: f.folder_id,
                knownNames: known,
              }
            );
            if (found.length === 0) {
              showToast("info", `Sin archivos nuevos en '${f.display_name}'.`);
            } else {
              const allKnown = Array.from(new Set([...known, ...found.map((x) => x.name)]));
              try {
                localStorage.setItem(watchKey, JSON.stringify(allKnown.slice(-500)));
              } catch {
                // ignore quota
              }
              const preview = found
                .slice(0, 4)
                .map((x) => `${x.name} (${formatBytes(x.size_bytes)})`)
                .join(", ");
              showToast(
                "success",
                `${found.length} archivo(s) nuevo(s) en '${f.display_name}': ${preview}`
              );
            }
          } catch (e: any) {
            showToast("error", e?.message ?? String(e));
          }
        });
        acts.appendChild(btnWatchScan);
      }
      // Fase 3 #135: Rename visible label of persistent folder
      const btnRenDir = document.createElement("button");
      btnRenDir.type = "button";
      btnRenDir.className = "btn btn-sm btn-ghost";
      btnRenDir.textContent = "Renombrar";
      btnRenDir.addEventListener("click", async () => {
        const next = window.prompt("Nueva etiqueta para esta carpeta:", f.display_name);
        if (!next?.trim()) return;
        try {
          await invoke("rename_granted_folder", {
            moduleId: modId,
            profileId: activeProfileId,
            folderId: f.folder_id,
            newLabel: next.trim(),
          });
          showToast("success", "Etiqueta de carpeta actualizada.");
          await openSettingsModal();
        } catch (e: any) {
          showToast("error", e?.message ?? String(e));
        }
      });
      acts.appendChild(btnRenDir);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm btn-danger";
      btn.textContent = "Revocar acceso";
      btn.addEventListener("click", async () => {
        await invoke("revoke_granted_folder", {
          moduleId: modId,
          profileId: activeProfileId,
          folderId: f.folder_id,
        });
        showToast("info", `Acceso revocado a la carpeta '${f.display_name}'.`);
        await openSettingsModal();
      });
      acts.appendChild(btn);
      li.append(txt, acts);
      foldersList.appendChild(li);
    }
  }

  // #76 Granular approved_user_hosts management
  const hostsSec = document.getElementById("settings-hosts-section") as HTMLElement;
  const hostsList = document.getElementById("settings-approved-hosts") as HTMLElement;
  hostsList.replaceChildren();
  const approvedHosts = mod?.granted_scopes.net?.approved_user_hosts ?? [];
  if (approvedHosts.length > 0) {
    hostsSec.hidden = false;
    for (const host of approvedHosts) {
      const li = document.createElement("li");
      li.className = "profile-row";
      const txt = document.createElement("span");
      txt.textContent = host;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm btn-danger";
      btn.textContent = "Revocar dominio";
      btn.addEventListener("click", async () => {
        await invoke("revoke_approved_net_host", { moduleId: modId, host });
        showToast("info", `Dominio '${host}' revocado.`);
        await refreshModules();
        await openSettingsModal();
      });
      li.append(txt, btn);
      hostsList.appendChild(li);
    }
  } else {
    hostsSec.hidden = true;
  }

  // Fase 5 #239: Per-application offline toggle
  const appOffChk = document.getElementById("settings-app-offline-toggle") as HTMLInputElement | null;
  if (appOffChk) {
    appOffChk.checked = (hostSettings.offline_modules ?? []).includes(modId);
    appOffChk.onchange = async () => {
      const cur = new Set(hostSettings.offline_modules ?? []);
      if (appOffChk.checked) cur.add(modId);
      else cur.delete(modId);
      hostSettings = await invoke<GlobalSettings>("save_global_settings", {
        settings: { ...hostSettings, offline_modules: [...cur] },
      });
      showToast(
        "info",
        appOffChk.checked
          ? `Red bloqueada temporalmente solo para ${activeSourceLabel(modId)}.`
          : `Red rehabilitada para ${activeSourceLabel(modId)}.`
      );
    };
  }

  // #73 + Fase 5 #236/#237: Keychain health banner + credential rotation timestamps
  const authSection = document.getElementById("settings-auth-section") as HTMLElement;
  const authContainer = document.getElementById("settings-auth-profiles") as HTMLElement;
  const kcWarn = document.getElementById("settings-keychain-warning") as HTMLElement | null;
  authContainer.replaceChildren();
  const authProfiles = mod?.granted_scopes.net?.auth_profiles ?? {};
  const authEntries = Object.entries(authProfiles);
  if (authEntries.length > 0) {
    authSection.hidden = false;
    if (kcWarn) {
      const kc = await invoke<{ available: boolean; message: string }>(
        "check_keychain_health_cmd"
      ).catch(() => ({ available: false, message: "No se pudo verificar el llavero del SO." }));
      if (!kc.available) {
        kcWarn.textContent = `⚠ ${kc.message}`;
        kcWarn.hidden = false;
      } else {
        kcWarn.hidden = true;
      }
    }
    const statusMap = await invoke<Record<string, boolean>>("check_auth_profile_status", {
      moduleId: modId,
      profileId: activeProfileId,
      authProfiles: authEntries.map(([n]) => n),
    }).catch(() => ({} as Record<string, boolean>));

    for (const [name, cfg] of authEntries) {
      const row = document.createElement("div");
      row.className = "auth-profile-row";
      const lbl = document.createElement("span");
      const statusBadge = document.createElement("span");
      statusBadge.className = "badge";
      const credKey = `${modId}::${activeProfileId}::${name}`;
      const rotIso = hostSettings.credential_updated_at?.[credKey];
      const rotDate = rotIso ? ` · rotada ${new Date(rotIso).toLocaleDateString("es-AR")}` : "";
      const credNote = hostSettings.credential_notes?.[credKey];
      const expSuffix = credNote?.expires_at ? ` · vence ${credNote.expires_at}` : "";
      statusBadge.textContent = statusMap[name]
        ? `Configurada ✓${rotDate}${expSuffix}`
        : `Sin configurar${expSuffix}`;
      if (credNote?.note) {
        statusBadge.title = `Nota: ${credNote.note}`;
      }
      lbl.textContent = `${cfg.label ?? name} (${cfg.host} · ${cfg.header})${credNote?.note ? ` — ${credNote.note}` : ""}`;
      const inp = document.createElement("input");
      inp.type = "password";
      inp.autocomplete = "off";
      inp.placeholder = "Ingresá token o API key...";
      const btnSave = document.createElement("button");
      btnSave.type = "button";
      btnSave.className = "btn btn-sm btn-primary";
      btnSave.textContent = "Guardar";
      btnSave.addEventListener("click", async () => {
        if (!inp.value) return;
        try {
          await invoke("set_auth_profile_secret", {
            moduleId: modId,
            profileId: activeProfileId,
            authProfile: name,
            secret: inp.value,
          });
          inp.value = "";
          statusBadge.textContent = "Configurada ✓";
          showToast("success", `Credencial '${name}' guardada en el llavero.`);
        } catch (e: any) {
          showToast("error", e?.message ?? String(e));
        }
      });
      const btnTest = document.createElement("button");
      btnTest.type = "button";
      btnTest.className = "btn btn-sm";
      btnTest.textContent = "Probar";
      btnTest.addEventListener("click", async () => {
        const res = await invoke<Record<string, boolean>>("check_auth_profile_status", {
          moduleId: modId,
          profileId: activeProfileId,
          authProfiles: [name],
        });
        const ok = Boolean(res[name]);
        statusBadge.textContent = ok ? "Configurada ✓" : "Sin configurar";
        showToast(
          ok ? "success" : "warning",
          ok
            ? `La credencial '${name}' existe y es legible desde el llavero.`
            : `Todavía no hay una credencial guardada para '${name}'.`
        );
      });
      const btnDel = document.createElement("button");
      btnDel.type = "button";
      btnDel.className = "btn btn-sm";
      btnDel.textContent = "Borrar";
      btnDel.addEventListener("click", async () => {
        try {
          await invoke("delete_auth_profile_secret", {
            moduleId: modId,
            profileId: activeProfileId,
            authProfile: name,
          });
          statusBadge.textContent = "Sin configurar";
          showToast("info", `Credencial '${name}' eliminada.`);
        } catch (e: any) {
          showToast("error", e?.message ?? String(e));
        }
      });
      // Fase 8 #389: Credential custom note & expiration reminder
      const btnNote = document.createElement("button");
      btnNote.type = "button";
      btnNote.className = "btn btn-sm";
      btnNote.textContent = "Nota / Venc.";
      btnNote.title = "Agregar nota o fecha de vencimiento a esta credencial";
      btnNote.addEventListener("click", async () => {
        const cur = hostSettings.credential_notes?.[credKey] ?? { note: "", expires_at: null };
        const nextNote = window.prompt(
          `Nota descriptiva para la credencial '${name}' (nunca guardes el secreto acá):`,
          cur.note ?? ""
        );
        if (nextNote === null) return;
        const nextExp = window.prompt(
          "Fecha de expiración (YYYY-MM-DD, dejalo vacío si no vence):",
          cur.expires_at ?? ""
        );
        if (nextExp === null) return;
        const nextMap = { ...(hostSettings.credential_notes ?? {}) };
        if (!nextNote.trim() && !nextExp.trim()) {
          delete nextMap[credKey];
        } else {
          nextMap[credKey] = {
            note: nextNote.trim(),
            expires_at: nextExp.trim() || null,
          };
        }
        try {
          hostSettings = await invoke<GlobalSettings>("save_global_settings", {
            settings: { ...hostSettings, credential_notes: nextMap },
          });
          showToast("success", `Nota de credencial '${name}' actualizada.`);
          await openSettingsModal("config");
        } catch (e: any) {
          showToast("error", e?.message ?? String(e));
        }
      });
      row.append(lbl, statusBadge, inp, btnSave, btnTest, btnNote, btnDel);
      authContainer.appendChild(row);
    }
  } else {
    authSection.hidden = true;
  }

  // #74 + Fase 3 #137 & #138: Host traffic stats & per-host cache invalidation
  const hostStatsEl = document.getElementById("settings-net-host-stats") as HTMLElement | null;
  if (hostStatsEl) {
    hostStatsEl.replaceChildren();
    const hStats = await invoke<HostNetStats[]>("get_network_host_stats", {
      moduleId: modId,
    }).catch(() => []);
    if (hStats.length === 0) {
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = "Sin estadísticas de tráfico de red todavía.";
      hostStatsEl.appendChild(p);
    } else {
      for (const hs of hStats) {
        const row = document.createElement("div");
        row.className = "profile-row";
        const txt = document.createElement("span");
        txt.textContent = `${hs.host} · ${hs.requests} req. · caché ${hs.cache_hit_rate_pct}% · ${formatBytes(hs.total_bytes)}${hs.errors > 0 ? ` · ${hs.errors} err.` : ""}`;
        const btnInv = document.createElement("button");
        btnInv.type = "button";
        btnInv.className = "btn btn-sm btn-ghost";
        btnInv.textContent = "Invalidar caché";
        btnInv.addEventListener("click", async () => {
          const removed = await invoke<number>("invalidate_host_net_cache", {
            moduleId: modId,
            profileId: activeProfileId,
            host: hs.host,
          });
          showToast("info", `Se invalidaron ${removed} entrada(s) en caché para '${hs.host}'.`);
        });
        row.append(txt, btnInv);
        hostStatsEl.appendChild(row);
      }
    }
  }

  lastAuditSnapshot = await invoke<NetAuditEntry[]>("get_network_audit", {
    moduleId: modId,
  });
  const filterEl = document.getElementById("audit-filter-input") as HTMLInputElement;
  filterEl.value = "";
  renderAuditEntries("");

  const tabIdx =
    initialTab === "data" ? 1 : initialTab === "profiles" ? 2 : initialTab === "about" ? 3 : 0;
  activateSettingsTab(tabIdx);
  if (initialTab === "data") {
    await refreshDataModal();
  } else if (initialTab === "profiles") {
    renderProfileSelector();
    renderProfilesModal();
  } else if (initialTab === "about") {
    await refreshModuleAboutPanel();
  }
  if (!dlgSettings.open) dlgSettings.showModal();
}

elBtnSettings.addEventListener("click", () => {
  void openSettingsModal("config");
});

// Fase 4 #171: Memorable Spanish passphrase generator button
document.getElementById("btn-suggest-passphrase")?.addEventListener("click", () => {
  const phrase = generateSpanishPassphrase(4);
  const passEl = document.getElementById("backup-passphrase") as HTMLInputElement;
  const confirmEl = document.getElementById("backup-passphrase-confirm") as HTMLInputElement;
  passEl.value = phrase;
  confirmEl.value = phrase;
  passEl.type = "text";
  confirmEl.type = "text";
  syncBackupStrengthMeter();
  showToast("info", "Frase fuerte sugerida (guardala en un lugar seguro).");
});

// Fase 4 #182: Export all private files of active profile as a single ZIP
document.getElementById("btn-export-private-zip")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  try {
    const count = await invoke<number>("export_private_files_zip_dialog", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
    });
    if (count > 0) {
      showToast("success", `${count} archivo(s) privados exportados en .zip.`);
    }
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

document.getElementById("btn-create-backup")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const passEl = document.getElementById("backup-passphrase") as HTMLInputElement;
  const confirmEl = document.getElementById("backup-passphrase-confirm") as HTMLInputElement;
  const writeSha256 = Boolean(
    (document.getElementById("backup-write-sha256") as HTMLInputElement | null)?.checked
  );
  const passphrase = passEl.value || null;
  if (passphrase && passphrase !== confirmEl.value) {
    showToast("error", "Las contraseñas de cifrado no coinciden. Revisalas antes de guardar.");
    return;
  }
  // Fase 4 #192: Preventive low-disk-space check (< 500 MB) before creating backup
  try {
    const disk = await invoke<{ free_mb?: number | null; low_space_warning: boolean }>(
      "check_disk_space_mb"
    );
    if (disk.low_space_warning) {
      const ok = window.confirm(
        `Aviso: quedan solo ${disk.free_mb ?? "< 500"} MB libres en el disco del sistema. ¿Querés continuar con el respaldo de todas formas?`
      );
      if (!ok) return;
    }
  } catch {
    // non-fatal
  }
  try {
    const comment =
      (document.getElementById("backup-comment") as HTMLInputElement | null)?.value.trim() || null;
    const compression =
      (document.getElementById("backup-compression") as HTMLSelectElement | null)?.value || "fast";
    const res = await invoke("create_backup_dialog", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
      passphrase,
      writeSha256,
      comment,
      compression,
    });
    passEl.value = "";
    confirmEl.value = "";
    const commentEl = document.getElementById("backup-comment") as HTMLInputElement | null;
    if (commentEl) commentEl.value = "";
    syncBackupStrengthMeter();
    if (res) {
      await refreshModules();
      elBackupReminderBanner.hidden = true;
      showToast(
        "success",
        passphrase
          ? `Copia cifrada .appbackup guardada${writeSha256 ? " (+ .sha256)" : ""}.`
          : `Copia .appbackup guardada${writeSha256 ? " (+ .sha256)" : ""}.`
      );
    }
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

document.getElementById("btn-uninstall-keep")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const id = activeModuleId;
  // Fase 9 #424: Offer portable .appbackup export before uninstalling while keeping data
  if (
    window.confirm(
      "¿Querés exportar una copia portable (.appbackup) antes de quitar la aplicación?\n\nAceptar = Guardar respaldo primero · Cancelar = Quitar directamente conservando datos locales"
    )
  ) {
    try {
      await invoke("create_backup_dialog", {
        moduleId: id,
        profileId: activeProfileId,
        passphrase: null,
        comment: "Respaldo previo a desinstalación",
        compression: "fast",
        writeSha256: false,
      });
    } catch {
      // proceed even if backup cancelled
    }
  }
  await proxy.closeAllProfilesOf(id);
  await invoke("uninstall_app", { moduleId: id, deleteData: false });
  dlgSettings.close();
  elBtnHome.click();
  hostSettings = await invoke<GlobalSettings>("get_global_settings");
  applyHostAppearance(hostSettings);
  await refreshModules();
  showToast("info", "Aplicación quitada (tus datos se conservaron).");
});

document.getElementById("btn-uninstall-purge")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const id = activeModuleId;
  await proxy.closeAllProfilesOf(id);
  await invoke("uninstall_app", { moduleId: id, deleteData: true });
  dlgSettings.close();
  elBtnHome.click();
  hostSettings = await invoke<GlobalSettings>("get_global_settings");
  applyHostAppearance(hostSettings);
  await refreshModules();
  showToast("warning", "Aplicación y datos eliminados.");
});

document.getElementById("btn-bootstrap-start")?.addEventListener("click", async () => {
  const txt = document.getElementById("bootstrap-status-text") as HTMLElement;
  txt.textContent = "Descargando entorno...";
  try {
    const st = await invoke<BootstrapStatus>("bootstrap_start");
    if (st.ready) {
      dlgBootstrap.close();
      showToast("success", "Entorno Python listo para usar sin conexión.");
    }
  } catch (e: any) {
    txt.textContent = `Error: ${e?.message ?? e}. Podés reintentar.`;
  }
});

document.getElementById("btn-bootstrap-cancel")?.addEventListener("click", async () => {
  await invoke("bootstrap_cancel");
  dlgBootstrap.close();
});

elBtnCancelTask.addEventListener("click", async () => {
  if (activeModuleId) {
    await proxy.cancelActiveRequests(activeModuleId, activeProfileId);
  }
});

document.getElementById("btn-recovery-wait")?.addEventListener("click", () => {
  if (activeModuleId) proxy.resetHeartbeat(activeModuleId, activeProfileId);
  elRecoveryBanner.hidden = true;
});

document.getElementById("btn-recovery-restart")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const id = activeModuleId;
  const pid = activeProfileId;
  await proxy.closeModule(id, pid);
  await openApp(id, pid, false);
});

document.getElementById("btn-recovery-safe")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const id = activeModuleId;
  const pid = activeProfileId;
  await proxy.closeModule(id, pid);
  await openApp(id, pid, true);
  showToast("warning", "Aplicación abierta en modo seguro (solo lectura).");
});

document.getElementById("btn-recovery-restore")?.addEventListener("click", () => {
  void openSettingsModal("data");
});

document.getElementById("btn-recovery-diag")?.addEventListener("click", () => {
  void copyDiagnosticReport();
});
document.getElementById("btn-history-diag")?.addEventListener("click", () => {
  void copyDiagnosticReport();
});
document.getElementById("btn-history-logs")?.addEventListener("click", async () => {
  try {
    await invoke("open_logs_folder");
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #72 Global offline toggle button
elBtnOfflineToggle.addEventListener("click", async () => {
  const next = !hostSettings.offline_mode;
  try {
    hostSettings = await invoke<GlobalSettings>("set_offline_mode", { offline: next });
    updateOfflineToggleUi(next);
    showToast(
      next ? "warning" : "success",
      next
        ? "Modo sin conexión activado: se bloquean peticiones salientes y se usa caché."
        : "Modo en línea restaurado."
    );
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #93 Python Dev Console (unificada con Mensajes)
document.getElementById("btn-dev-console-clear")?.addEventListener("click", () => {
  devConsoleEntries.length = 0;
  renderDevConsoleOutput();
  updateHistoryUi();
});

// #97 Signed Remote Registry Catalog modal
elBtnRegistry.addEventListener("click", () => {
  dlgRegistry.showModal();
});
document.getElementById("btn-verify-registry-file")?.addEventListener("click", async () => {
  const pubkey = (document.getElementById("registry-pubkey-input") as HTMLInputElement).value.trim();
  if (!pubkey) {
    showToast("warning", "Pegá primero la clave pública minisign en Base64.");
    return;
  }
  const out = document.getElementById("registry-results") as HTMLElement;
  out.replaceChildren();
  try {
    const idx = await invoke<RegistryIndex | null>("verify_signed_registry_files", {
      pubkeyBase64: pubkey,
    });
    if (!idx) return;
    const okMsg = document.createElement("p");
    okMsg.textContent = `Firma minisign verificada ✓ · Publicado: ${idx.published_at} · ${idx.modules.length} aplicación(es).`;
    out.appendChild(okMsg);
    for (const m of idx.modules) {
      const row = document.createElement("div");
      row.className = "profile-row";
      const txt = document.createElement("span");
      txt.textContent = `${m.name} v${m.version} (${m.module_id}) — ${m.summary} · ${formatBytes(m.size_bytes)}`;
      row.appendChild(txt);
      out.appendChild(row);
    }
    showToast("success", "Catálogo registry.json verificado criptográficamente.");
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

async function copyActiveDeepLink() {
  if (!activeModuleId) return;
  // Fase 3 #110: Include active tab (?tab=<view_id>) in paltaforma:// deep link
  const tabPart = currentViewId ? `&tab=${encodeURIComponent(currentViewId)}` : "";
  const uri = `paltaforma://open/${activeModuleId}?profile=${encodeURIComponent(activeProfileId)}${tabPart}`;
  try {
    await navigator.clipboard.writeText(uri);
    showToast("success", `Enlace copiado: ${uri}`);
  } catch {
    showToast("warning", uri);
  }
}
document.getElementById("btn-copy-deeplink")?.addEventListener("click", () => {
  void copyActiveDeepLink();
});

// --- Phase 3 + Fase 2 & 3 QoL: Command Palette (Ctrl+K / Cmd+K) ---
const paletteUsageTracker = createPaletteUsageTracker(true);

const commandPalette = bindCommandPalette(
  document,
  dlgPalette,
  elPaletteInput,
  elPaletteList,
  (): PaletteCommand[] => {
    const cmds: PaletteCommand[] = [];
    for (const mod of modules) {
      const modProfiles = Object.values(mod.profiles ?? {});
      cmds.push({
        id: `open:${mod.module_id}`,
        label: `Abrir ${mod.name}`,
        category: "App",
        subtitle: `${mod.category ?? "General"} · v${mod.version}`,
        keywords: [mod.module_id, mod.category ?? "", ...mod.keywords],
        // Fase 1 #7: Shift+Enter launches app directly in Safe Mode
        secondaryHint: "Shift+Enter: modo seguro",
        run: () => openApp(mod.module_id, "default", false),
        runSecondary: () => openApp(mod.module_id, "default", true),
        // Fase 6 #258: Pressing ArrowRight expands this app's profiles right inside Ctrl+K
        getSubCommands:
          modProfiles.length > 0
            ? () =>
                modProfiles.map((pr) => ({
                  id: `open:${mod.module_id}:${pr.profile_id}`,
                  label: `${pr.emoji ? `${pr.emoji} ` : ""}${pr.label}`,
                  category: "Perfil",
                  subtitle: `${mod.name} · ${pr.profile_id}`,
                  secondaryHint: "Shift+Enter: modo seguro",
                  run: () => openApp(mod.module_id, pr.profile_id, false),
                  runSecondary: () => openApp(mod.module_id, pr.profile_id, true),
                }))
            : undefined,
      });
    }
    if (activeModuleId) {
      const mod = getActiveModuleRecord();
      const profLabel = mod?.profiles?.[activeProfileId]?.label ?? activeProfileId;
      activeSchema.views.forEach((view, idx) => {
        cmds.push({
          id: `view:${view.id}`,
          label: `Ir a vista: ${view.title ?? view.id}`,
          category: "Vista",
          subtitle: `${mod?.name ?? activeModuleId} · Perfil ${profLabel}`,
          shortcut: idx < 9 ? `Alt+${idx + 1}` : undefined,
          run: () => selectTabByIndex(idx),
        });
      });
      // Fase 3 #107 + Fase 6 #257: Dynamic palette_actions (with quick-argument support `> token arg`)
      if (Array.isArray((activeSchema as any).palette_actions)) {
        for (const pa of (activeSchema as any).palette_actions) {
          if (!pa?.action || !pa?.label) continue;
          cmds.push({
            id: `modact:${activeModuleId}:${pa.action}`,
            label: String(pa.label),
            category: "Módulo",
            subtitle: `${mod?.name ?? activeModuleId} · Perfil ${profLabel}`,
            keywords: Array.isArray(pa.keywords) ? pa.keywords.map(String) : [],
            actionToken: String(pa.token ?? pa.action),
            run: async () => {
              const res = await executeAction(activeModuleId!, String(pa.action), pa.payload ?? {});
              await handleActionResponse(res);
            },
            runWithArg: async (arg: string) => {
              const res = await executeAction(activeModuleId!, String(pa.action), {
                ...(pa.payload ?? {}),
                query: arg,
                arg,
              });
              await handleActionResponse(res);
            },
          });
        }
      }
      // Fase 6 #256: Direct print current view / reopen last report command in Ctrl+K
      cmds.push({
        id: "act:print-current-or-last",
        label: "Imprimir vista actual / último reporte",
        category: "Impresión",
        subtitle: `${mod?.name ?? activeModuleId} · Perfil ${profLabel}`,
        keywords: ["imprimir", "reporte", "pdf", "print", "ultimo"],
        run: async () => {
          const last = lastReportJobByKey.get(`${activeModuleId}::${activeProfileId}`);
          if (last) {
            await openPrintPreviewModal(last);
          } else {
            window.print();
          }
        },
      });
      if (mod?.profiles) {
        for (const p of Object.values(mod.profiles)) {
          cmds.push({
            id: `prof:${p.profile_id}`,
            label: `Cambiar al perfil: ${p.emoji ? `${p.emoji} ` : ""}${p.label}`,
            category: "Perfil",
            subtitle: `${mod.name} · ${p.profile_id}${p.notes ? ` · ${p.notes}` : ""}`,
            secondaryHint: "Shift+Enter: modo seguro",
            run: () => openApp(mod.module_id, p.profile_id, false),
            runSecondary: () => openApp(mod.module_id, p.profile_id, true),
          });
        }
      }
      cmds.push({
        id: "diag:schema",
        label: "Abrir Inspector de esquema UI JSON",
        category: "Diagnóstico",
        subtitle: `${mod?.name ?? activeModuleId}`,
        keywords: ["schema", "json", "inspector", "vistas"],
        run: () => openMessagesConsoleModal("schema"),
      });
      // Fase 4 #158: Quick backup action directly from Ctrl+K
      cmds.push({
        id: "act:backup-now",
        label: "Respaldar perfil activo ahora (.appbackup)",
        category: "Datos",
        subtitle: `${mod?.name ?? activeModuleId} · Perfil ${profLabel}`,
        keywords: ["backup", "respaldo", "copia", "guardar"],
        run: async () => {
          const res = await invoke("create_backup_dialog", {
            moduleId: activeModuleId!,
            profileId: activeProfileId,
            passphrase: null,
            writeSha256: true,
          });
          if (res) {
            await refreshModules();
            showToast("success", "Copia .appbackup (+ .sha256) guardada.");
          }
        },
      });
      // Fase 4 #153 & #154: Focus mode & split view in Ctrl+K
      cmds.push({
        id: "act:focus-mode",
        label: isFocusMode ? "Salir de modo foco / lectura" : "Activar modo foco / lectura (F11)",
        category: "Vista",
        shortcut: "F11",
        keywords: ["foco", "lectura", "ocultar", "barra"],
        run: () => setFocusMode(!isFocusMode),
      });
      if (activeSchema.views.length > 1) {
        cmds.push({
          id: "act:split-view",
          label: isSplitView ? "Cerrar vista dividida" : "Activar vista dividida entre dos pestañas",
          category: "Vista",
          keywords: ["dividir", "split", "dos", "pestanas"],
          run: () => setSplitViewEnabled(!isSplitView),
        });
      }
      if (mod?.granted_scopes.typst?.enabled) {
        cmds.push({
          id: "act:templates",
          label: "Gestor de plantillas Typst",
          category: "Impresión",
          keywords: ["typst", "preview", "plantillas"],
          run: () => openTemplatesModal(),
        });
        cmds.push({
          id: "act:print",
          label: "Ajustes de membrete e impresión",
          category: "Impresión",
          run: () => openPrintPreviewModal(null),
        });
      }
      cmds.push(
        {
          id: "act:backup",
          label: "Mis datos y copias de seguridad (.appbackup)",
          category: "Datos",
          run: () => openSettingsModal("data"),
        },
        {
          id: "act:copy-deeplink",
          label: "Copiar enlace paltaforma:// de la app y perfil actual",
          category: "Acceso",
          keywords: ["deeplink", "enlace", "link", "url"],
          run: () => copyActiveDeepLink(),
        },
        {
          id: "act:shortcut",
          label: "Crear acceso directo en el escritorio (paltaforma://)",
          category: "Acceso",
          run: () => createShortcutForActive(),
        },
        {
          id: "act:dev-console",
          label: "Abrir consola Python (stdout/stderr)",
          category: "Dev",
          keywords: ["python", "print", "traceback", "console"],
          run: () => openMessagesConsoleModal("console"),
        },
        {
          id: "act:safe",
          label: "Reiniciar aplicación en modo seguro (solo lectura)",
          category: "Seguridad",
          run: async () => {
            if (!activeModuleId) return;
            const id = activeModuleId;
            const pid = activeProfileId;
            await proxy.closeModule(id, pid);
            await openApp(id, pid, true);
          },
        }
      );
    }
    // Fase 9 #407: Quick health check command (`> salud`) directly from Ctrl+K
    cmds.push({
      id: "diag:health",
      label: "Diagnóstico rápido de salud del sistema",
      category: "Diagnóstico",
      actionToken: "salud",
      subtitle: "Verificar Pyodide, disco, red, llavero y esquema paltaforma://",
      keywords: ["salud", "health", "diagnostico", "pyodide", "sqlite", "dns"],
      run: async () => {
        openHostPrefsModal();
        await refreshSystemHealthPanel();
      },
    });
    // Fase 2 #56 (`?` Preferencias) & #57 (`!` Diagnóstico) quick commands
    cmds.push(
      {
        id: "pref:theme-dark",
        label: "Cambiar a tema oscuro",
        category: "Preferencias",
        subtitle: "Apariencia del host",
        keywords: ["tema", "oscuro", "dark", "apariencia"],
        run: async () => {
          hostSettings = await invoke<GlobalSettings>("save_global_settings", {
            settings: { ...hostSettings, theme: "dark" },
          });
          applyHostAppearance(hostSettings);
        },
      },
      {
        id: "pref:theme-light",
        label: "Cambiar a tema claro",
        category: "Preferencias",
        subtitle: "Apariencia del host",
        keywords: ["tema", "claro", "light", "apariencia"],
        run: async () => {
          hostSettings = await invoke<GlobalSettings>("save_global_settings", {
            settings: { ...hostSettings, theme: "light" },
          });
          applyHostAppearance(hostSettings);
        },
      },
      {
        id: "pref:contrast",
        label: hostSettings.high_contrast
          ? "Desactivar modo alto contraste"
          : "Activar modo alto contraste (WCAG AAA)",
        category: "Preferencias",
        subtitle: "Accesibilidad visual",
        keywords: ["contraste", "accesibilidad", "wcag"],
        run: async () => {
          hostSettings = await invoke<GlobalSettings>("save_global_settings", {
            settings: { ...hostSettings, high_contrast: !hostSettings.high_contrast },
          });
          applyHostAppearance(hostSettings);
        },
      },
      {
        id: "act:theme-cycle",
        label: "Cambiar tema (Claro / Oscuro / Sistema)",
        category: "Preferencias",
        subtitle: `Tema actual: ${hostSettings.theme}`,
        keywords: ["tema", "oscuro", "claro", "sistema", "dark", "light"],
        run: async () => {
          const order: GlobalSettings["theme"][] = ["system", "light", "dark"];
          const nextTheme = order[(order.indexOf(hostSettings.theme) + 1) % order.length];
          hostSettings = await invoke<GlobalSettings>("save_global_settings", {
            settings: { ...hostSettings, theme: nextTheme },
          });
          applyHostAppearance(hostSettings);
          showToast("info", `Tema cambiado a: ${nextTheme}.`);
        },
      },
      {
        id: "diag:exchange-links",
        label: "Gestionar vínculos entre aplicaciones (solo lectura)",
        category: "Diagnóstico",
        subtitle: "Intercambio mediado en Mis datos",
        keywords: ["vinculos", "exchange", "intercambio", "fuentes", "compartir"],
        run: async () => {
          if (!activeModuleId) {
            showToast("info", "Abrí una aplicación para gestionar sus vínculos en «Mis datos».");
            return;
          }
          await openSettingsModal("data");
          document
            .getElementById("exchange-links-section")
            ?.scrollIntoView({ behavior: "smooth", block: "start" });
        },
      },
      {
        id: "diag:optimize-all-sqlite",
        label: "Optimizar todas las bases SQLite del perfil (VACUUM)",
        category: "Diagnóstico",
        subtitle: "Compactar espacio y refrescar índices",
        keywords: ["sqlite", "vacuum", "optimizar", "compactar", "base"],
        run: async () => {
          if (!activeModuleId) {
            showToast("info", "Abrí una aplicación primero para optimizar sus bases SQLite.");
            return;
          }
          try {
            const res = await invoke<{ optimized: number; bytes_saved: number }>(
              "optimize_profile_db",
              { moduleId: activeModuleId, profileId: activeProfileId }
            );
            showToast(
              "success",
              `${res.optimized} base(s) SQLite optimizada(s) · Ahorrado: ${formatBytes(res.bytes_saved ?? 0)}.`
            );
          } catch (e: any) {
            showToast("error", e?.message ?? String(e));
          }
        },
      },
      {
        id: "diag:reveal-last-export",
        label: "Abrir última exportación en el explorador",
        category: "Diagnóstico",
        subtitle: sessionExportsHistory[0]?.label ?? "Sin exportaciones en esta sesión",
        keywords: ["exportacion", "ultima", "explorador", "carpeta", "pdf", "csv"],
        run: async () => {
          const last = sessionExportsHistory[0];
          if (!last) {
            showToast("info", "Todavía no exportaste ningún archivo en esta sesión.");
            return;
          }
          try {
            await invoke("reveal_in_explorer", { path: last.path });
          } catch (e: any) {
            showToast("error", e?.message ?? String(e));
          }
        },
      },
      {
        id: "diag:export-zip",
        label: "Exportar paquete de diagnóstico sanitizado (.zip)",
        category: "Diagnóstico",
        subtitle: "host.log + manifiestos sin DBs ni secretos",
        keywords: ["diagnostico", "zip", "soporte", "logs"],
        run: () => void exportDiagnosticZipFlow(),
      },
      {
        id: "diag:copy",
        label: "Copiar informe de diagnóstico sanitizado",
        category: "Diagnóstico",
        subtitle: "Soporte y depuración",
        keywords: ["diagnostico", "soporte", "bug", "copiar"],
        run: () => copyDiagnosticReport(),
      },
      {
        id: "diag:logs",
        label: "Abrir carpeta de logs del host",
        category: "Diagnóstico",
        subtitle: "Registros locales JSONL",
        keywords: ["logs", "carpeta", "registros"],
        run: async () => {
          await invoke("open_logs_folder");
        },
      },
      {
        id: "diag:suspend-all",
        label: "Suspender todos los Workers activos en RAM",
        category: "Diagnóstico",
        subtitle: "Liberar memoria",
        keywords: ["workers", "ram", "suspender", "memoria"],
        run: async () => {
          for (const inst of proxy.getActiveInstances()) {
            await proxy.closeModule(inst.moduleId, inst.profileId);
          }
          if (activeModuleId) elBtnHome.click();
          showToast("info", "Todos los Workers activos fueron suspendidos.");
        },
      },
      {
        id: "act:offline",
        label: hostSettings.offline_mode
          ? "Desactivar modo sin conexión (volver en línea)"
          : "Activar modo sin conexión global",
        category: "Red",
        keywords: ["offline", "sin conexion", "internet"],
        run: () => elBtnOfflineToggle.click(),
      },
      {
        id: "act:dev-dir",
        label: "Cargar carpeta local en modo desarrollo (Dev Hot Reload)",
        category: "Dev",
        shortcut: "Ctrl+R",
        keywords: ["hot reload", "carpeta", "local", "desarrollo"],
        run: () => loadLocalDevDirectory(),
      },
      {
        id: "act:shortcuts",
        label: "Ver hoja de atajos de teclado",
        category: "Host",
        shortcut: "?",
        keywords: ["atajos", "teclado", "shortcuts", "ayuda"],
        run: () => dlgShortcuts.showModal(),
      },
      {
        id: "act:prefs",
        label: "Preferencias de paltaforma (tema, rendimiento, bandeja, sidecars)",
        category: "Host",
        keywords: ["tema", "oscuro", "claro", "compacto", "fuente", "zoom", "workers", "logs"],
        run: () => openHostPrefsModal(),
      },
      {
        id: "act:registry",
        label: "Explorar catálogo firmado (registry.json)",
        category: "Host",
        keywords: ["catalogo", "minisign", "registry"],
        run: () => dlgRegistry.showModal(),
      },
      {
        id: "act:install",
        label: "Instalar paquete de aplicación (.palta)",
        category: "Host",
        run: () => elBtnInstallZip.click(),
      },
      {
        id: "act:history",
        label: "Ver historial de mensajes y consola Python",
        category: "Host",
        run: () => elBtnHistory.click(),
      },
      {
        id: "act:lock-screen",
        label: "Bloquear pantalla (telón de privacidad)",
        category: "Host",
        shortcut: "Ctrl+L",
        keywords: ["bloquear", "privacidad", "lock", "pantalla"],
        run: () => lockPrivacyScreen(),
      },
      {
        id: "act:deeplink-history",
        label: `Ver historial de enlaces paltaforma:// (${deepLinkHistory.length})`,
        category: "Diagnóstico",
        keywords: ["deeplink", "enlaces", "paltaforma", "historial"],
        run: () => openHostPrefsModal(),
      },
      {
        id: "act:home",
        label: "Volver al lanzador de aplicaciones",
        category: "Host",
        shortcut: "Alt+Home",
        run: () => elBtnHome.click(),
      }
    );
    // Fase 10 #456: User-defined chained macros launchable from Ctrl+K
    for (const macro of hostSettings.user_macros ?? []) {
      cmds.push({
        id: `macro:${macro.id}`,
        label: `Macro: ${macro.name}`,
        category: "Macro",
        subtitle: `Pasos: ${macro.steps.join(" → ")}`,
        keywords: ["macro", "workflow", ...macro.steps],
        run: () => runUserMacro(macro),
      });
    }
    return cmds;
  },
  paletteUsageTracker
);

async function loadLocalDevDirectory() {
  try {
    const res = await invoke<[string, InstalledModule] | null>("pick_and_load_local_dev_dir");
    if (!res) return;
    const [dirPath, rec] = res;
    devDirByModule.set(rec.module_id, dirPath);
    await refreshModules();
    await proxy.closeAllProfilesOf(rec.module_id);
    if (dlgHostPrefs.open) dlgHostPrefs.close();
    showToast("success", `Carpeta dev cargada: ${rec.name}. Presioná Ctrl+R para recargar.`);
    await openApp(rec.module_id, "default", false);
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
}

async function reloadActiveLocalDevDir() {
  if (!activeModuleId) return;
  const dirPath = devDirByModule.get(activeModuleId);
  if (!dirPath) return;
  try {
    const rec = await invoke<InstalledModule>("reload_local_dev_dir", { dirPath });
    await proxy.closeModule(rec.module_id, activeProfileId);
    await refreshModules();
    await openApp(rec.module_id, activeProfileId, false);
    showToast("success", `Módulo local '${rec.name}' recargado (Ctrl+R).`);
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
}

elBtnPalette.addEventListener("click", () => commandPalette.open());
// Fase 4 #156: Customizable shortcut matcher (e.g. "Ctrl+K", "Ctrl+Shift+O", "Ctrl+R")
function matchesShortcutExpr(e: KeyboardEvent, expr: string | undefined, fallback: string): boolean {
  const raw = (expr?.trim() || fallback).toLowerCase();
  const parts = raw.split("+").map((p) => p.trim());
  const wantCtrl = parts.includes("ctrl") || parts.includes("cmd") || parts.includes("meta");
  const wantShift = parts.includes("shift");
  const wantAlt = parts.includes("alt");
  const keyPart = parts.find((p) => !["ctrl", "cmd", "meta", "shift", "alt"].includes(p)) ?? "";
  if (wantCtrl !== (e.ctrlKey || e.metaKey)) return false;
  if (wantShift !== e.shiftKey) return false;
  if (wantAlt !== e.altKey) return false;
  return e.key.toLowerCase() === keyPart;
}

window.addEventListener("keydown", (e: KeyboardEvent) => {
  // Fase 4 #153: F11 toggles focus / reading mode when an app is open
  if (e.key === "F11" && activeModuleId) {
    e.preventDefault();
    setFocusMode(!isFocusMode);
    return;
  }
  // Fase 4 #155: Alt+ArrowLeft / Alt+ArrowRight navigates tab history
  if (e.altKey && !e.ctrlKey && !e.metaKey && activeModuleId) {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      void navigateViewHistory(-1);
      return;
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      void navigateViewHistory(1);
      return;
    }
  }
  if (matchesShortcutExpr(e, hostSettings.custom_shortcuts?.palette, "Ctrl+K")) {
    e.preventDefault();
    commandPalette.open();
    return;
  }
  // Fase 2 #71: Ctrl+Shift+P opens quick profile switcher in palette (`@`)
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "p" && activeModuleId) {
    e.preventDefault();
    commandPalette.open("@");
    return;
  }
  // Fase 2 #86 + Fase 4 #156: Customizable shortcut toggles global offline mode
  if (matchesShortcutExpr(e, hostSettings.custom_shortcuts?.offline, "Ctrl+Shift+O")) {
    e.preventDefault();
    elBtnOfflineToggle.click();
    return;
  }
  // Fase 2 #55: Ctrl+Tab toggles between last 2 active apps
  if (e.ctrlKey && e.key === "Tab" && previousOpenedSession) {
    e.preventDefault();
    const target = previousOpenedSession;
    void openApp(target.moduleId, target.profileId, false);
    return;
  }
  // Fase 2 #62: Ctrl+F focuses active data_table or Markdown internal search bar
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "f" && activeModuleId) {
    const innerSearch = elAppContent.querySelector<HTMLInputElement>(
      ".table-filter, .md-search-bar input[type='search']"
    );
    if (innerSearch) {
      e.preventDefault();
      innerSearch.focus();
      innerSearch.select();
      return;
    }
  }
  // #92 + Fase 4 #156: Customizable shortcut reloads active local dev folder
  if (
    matchesShortcutExpr(e, hostSettings.custom_shortcuts?.dev_reload, "Ctrl+R") &&
    activeModuleId &&
    devDirByModule.has(activeModuleId)
  ) {
    e.preventDefault();
    void reloadActiveLocalDevDir();
    return;
  }
  // Fase 1 #5: Alt+Home returns to launcher
  if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === "Home" && activeModuleId) {
    e.preventDefault();
    elBtnHome.click();
    return;
  }
  // #4 Tab keyboard shortcuts Alt+1..9
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && activeModuleId && /^[1-9]$/.test(e.key)) {
    const idx = Number(e.key) - 1;
    if (idx < activeSchema.views.length) {
      e.preventDefault();
      void selectTabByIndex(idx);
      return;
    }
  }

  const activeEl = document.activeElement as HTMLElement | null;
  const isEditing =
    activeEl?.tagName === "INPUT" ||
    activeEl?.tagName === "TEXTAREA" ||
    activeEl?.tagName === "SELECT" ||
    activeEl?.isContentEditable;
  const anyDialogOpen = Boolean(document.querySelector("dialog[open]"));

  // Fase 2 #53: Arrow keys navigate launcher cards and Enter opens focused card
  if (
    !activeModuleId &&
    !anyDialogOpen &&
    !isEditing &&
    ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Enter"].includes(e.key)
  ) {
    const cards = Array.from(elLauncherGrid.querySelectorAll<HTMLElement>(".card"));
    if (cards.length > 0) {
      if (e.key === "Enter" && focusedLauncherCardIdx >= 0 && cards[focusedLauncherCardIdx]) {
        e.preventDefault();
        const modId = cards[focusedLauncherCardIdx].dataset.moduleId;
        if (modId) void openApp(modId, "default", false);
        return;
      }
      if (e.key !== "Enter") {
        e.preventDefault();
        const cols = elLauncherGrid.classList.contains("is-list")
          ? 1
          : Math.max(1, Math.floor(elLauncherGrid.clientWidth / 280));
        if (focusedLauncherCardIdx < 0) focusedLauncherCardIdx = 0;
        else if (e.key === "ArrowRight") focusedLauncherCardIdx = (focusedLauncherCardIdx + 1) % cards.length;
        else if (e.key === "ArrowLeft")
          focusedLauncherCardIdx = (focusedLauncherCardIdx - 1 + cards.length) % cards.length;
        else if (e.key === "ArrowDown")
          focusedLauncherCardIdx = Math.min(cards.length - 1, focusedLauncherCardIdx + cols);
        else if (e.key === "ArrowUp")
          focusedLauncherCardIdx = Math.max(0, focusedLauncherCardIdx - cols);
        cards.forEach((c, i) => c.classList.toggle("is-kb-focused", i === focusedLauncherCardIdx));
        cards[focusedLauncherCardIdx]?.focus();
        return;
      }
    }
  }

  // Fase 1 #8: Shortcuts cheat-sheet via ? or Ctrl+/
  if (
    ((e.ctrlKey || e.metaKey) && e.key === "/") ||
    (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === "?" && !isEditing && !anyDialogOpen)
  ) {
    e.preventDefault();
    if (!dlgShortcuts.open) dlgShortcuts.showModal();
    return;
  }

  // Fase 1 #1: Auto-focus launcher search when typing any printable character on launcher
  if (
    !activeModuleId &&
    !anyDialogOpen &&
    !isEditing &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    e.key.length === 1 &&
    /\S/.test(e.key)
  ) {
    elSearch.focus();
  }
});

// Fase 1 #5: Mouse Back button (button === 3) returns to launcher
window.addEventListener("mouseup", (e: MouseEvent) => {
  if (e.button === 3 && activeModuleId && !document.querySelector("dialog[open]")) {
    e.preventDefault();
    elBtnHome.click();
  }
});

// Fase 1 #36: Detect OS network online/offline status changes
window.addEventListener("online", () => {
  systemOnline = true;
  refreshStatusIdleText();
});
window.addEventListener("offline", () => {
  systemOnline = false;
  refreshStatusIdleText();
  showToast("warning", "Sin conexión a red del sistema. Las apps locales siguen funcionando.");
});

async function renderHostPrefsDynamicPanels() {
  // #82 + Fase 2 #91: Active instances monitor + warm Workers summary
  const instList = document.getElementById("active-instances-list") as HTMLElement;
  instList.replaceChildren();
  const detailed = proxy.getDetailedInstances();
  const summaryBadge = document.getElementById("pref-workers-summary");
  if (summaryBadge) {
    summaryBadge.textContent = `Workers tibios: ${detailed.length}/${hostSettings.max_warm_workers ?? 3}`;
  }
  if (detailed.length === 0) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "Ningún Worker Pyodide activo en RAM.";
    instList.appendChild(li);
  } else {
    for (const inst of detailed) {
      const li = document.createElement("li");
      li.className = "profile-row";
      const mins = Math.max(0, Math.round((Date.now() - inst.lastUsedAt) / 60000));
      const txt = document.createElement("span");
      txt.textContent = `${activeSourceLabel(inst.moduleId)} (${inst.profileId}) · ${inst.busy ? "ocupado" : `hace ${mins} min`}`;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm";
      btn.textContent = "Suspender ahora";
      btn.addEventListener("click", async () => {
        await proxy.closeModule(inst.moduleId, inst.profileId);
        if (activeModuleId === inst.moduleId && activeProfileId === inst.profileId) {
          elBtnHome.click();
        }
        showToast("info", `Instancia ${inst.moduleId} (${inst.profileId}) suspendida.`);
        await renderHostPrefsDynamicPanels();
      });
      li.append(txt, btn);
      instList.appendChild(li);
    }
  }

  // #92 Dev status
  const devSt = document.getElementById("dev-dir-status") as HTMLElement;
  devSt.textContent =
    devDirByModule.size > 0
      ? `Carpetas dev activas: ${[...devDirByModule.entries()].map(([id, d]) => `${id} → ${d}`).join(" | ")}`
      : "Elegí una carpeta con module.toml para recargar rápido con Ctrl+R.";

  // #98 Sidecars registry
  const sidecarsEl = document.getElementById("sidecars-list") as HTMLElement;
  sidecarsEl.replaceChildren();
  const sidecars = await invoke<SidecarRegistryEntry[]>("list_sidecars");
  if (sidecars.length === 0) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "Sin sidecars registrados en config/sidecars.json.";
    sidecarsEl.appendChild(li);
  } else {
    for (const sc of sidecars) {
      const li = document.createElement("li");
      li.className = "profile-row";
      const txt = document.createElement("span");
      txt.textContent = `${sc.name} [${sc.trust_level}] · SHA-256: ${sc.sha256.slice(0, 12)}…`;
      const btnPing = document.createElement("button");
      btnPing.type = "button";
      btnPing.className = "btn btn-sm";
      btnPing.textContent = "Probar ping";
      btnPing.addEventListener("click", async () => {
        try {
          const res = await invoke<{ latency_ms: number; response: unknown }>("ping_sidecar_cmd", {
            sidecarName: sc.name,
          });
          showToast(
            "success",
            `Sidecar '${sc.name}' respondió en ${res.latency_ms} ms: ${JSON.stringify(res.response)}`
          );
        } catch (e: any) {
          showToast("error", `Error al probar '${sc.name}': ${e?.message ?? String(e)}`);
        }
      });
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm btn-danger";
      btn.textContent = "Quitar";
      btn.addEventListener("click", async () => {
        await invoke("delete_sidecar_entry", { name: sc.name });
        showToast("info", `Sidecar '${sc.name}' quitado.`);
        await renderHostPrefsDynamicPanels();
      });
      const scActs = document.createElement("div");
      scActs.className = "inline-actions";
      scActs.append(btnPing, btn);
      li.append(txt, scActs);
      sidecarsEl.appendChild(li);
    }
  }

  // Fase 5 #206: Render last 5 received paltaforma:// deep links
  const dlHistEl = document.getElementById("deeplink-history-list") as HTMLElement | null;
  if (dlHistEl) {
    dlHistEl.replaceChildren();
    if (deepLinkHistory.length === 0) {
      const li = document.createElement("li");
      li.className = "muted";
      li.textContent = "Todavía no se recibieron enlaces externos paltaforma:// en esta sesión.";
      dlHistEl.appendChild(li);
    } else {
      for (const item of deepLinkHistory) {
        const li = document.createElement("li");
        li.className = "profile-row";
        li.textContent = `[${item.at}] ${item.uri} · ${item.approved ? "Aprobado ✓" : "Rechazado / solo apertura"}`;
        dlHistEl.appendChild(li);
      }
    }
  }
}

async function refreshHostLogViewer() {
  const viewer = document.getElementById("host-log-viewer") as HTMLElement | null;
  if (!viewer) return;
  const lvl =
    (document.getElementById("host-log-level-filter") as HTMLSelectElement | null)?.value || "all";
  try {
    const entries = await invoke<
      Array<{ ts?: string; level?: string; component?: string; message?: string }>
    >("read_host_log_tail_cmd", { maxLines: 200, levelFilter: lvl });
    viewer.textContent =
      entries.length === 0
        ? "(Sin entradas en logs/host.log para este filtro)"
        : entries
            .map(
              (e) =>
                `${e.ts ? e.ts.slice(11, 19) : "--:--:--"} [${(e.level ?? "info").toUpperCase()}] (${e.component ?? "host"}) ${e.message ?? ""}`
            )
            .join("\n");
  } catch (e: any) {
    viewer.textContent = `No se pudo leer host.log: ${e?.message ?? String(e)}`;
  }
}

function openHostPrefsModal() {
  (document.getElementById("pref-theme") as HTMLSelectElement).value = hostSettings.theme;
  (document.getElementById("pref-density") as HTMLSelectElement).value = hostSettings.density;
  const scaleIn = document.getElementById("pref-font-scale") as HTMLInputElement;
  const scaleOut = document.getElementById("pref-font-scale-out") as HTMLOutputElement;
  scaleIn.value = String(hostSettings.font_scale);
  scaleOut.textContent = `${hostSettings.font_scale}%`;
  (document.getElementById("pref-high-contrast") as HTMLInputElement).checked = Boolean(
    hostSettings.high_contrast
  );
  (document.getElementById("pref-minimize-tray") as HTMLInputElement).checked = Boolean(
    hostSettings.minimize_to_tray
  );
  (document.getElementById("pref-open-last-app") as HTMLInputElement).checked = Boolean(
    hostSettings.open_last_app_on_start
  );
  (document.getElementById("pref-idle-minutes") as HTMLInputElement).value = String(
    hostSettings.idle_suspend_minutes ?? 15
  );
  (document.getElementById("pref-max-workers") as HTMLInputElement).value = String(
    hostSettings.max_warm_workers ?? 3
  );
  (document.getElementById("pref-prewarm") as HTMLInputElement).checked = Boolean(
    hostSettings.prewarm_worker
  );
  (document.getElementById("pref-backup-days") as HTMLInputElement).value = String(
    hostSettings.backup_reminder_days ?? 14
  );
  (document.getElementById("pref-mirror-url") as HTMLInputElement).value =
    hostSettings.bootstrap_mirror_url ?? "";
  (document.getElementById("pref-key-palette") as HTMLInputElement).value =
    hostSettings.custom_shortcuts?.palette ?? "Ctrl+K";
  (document.getElementById("pref-key-offline") as HTMLInputElement).value =
    hostSettings.custom_shortcuts?.offline ?? "Ctrl+Shift+O";
  (document.getElementById("pref-key-dev-reload") as HTMLInputElement).value =
    hostSettings.custom_shortcuts?.dev_reload ?? "Ctrl+R";
  const slMin = document.getElementById("pref-screen-lock-minutes") as HTMLInputElement | null;
  if (slMin) slMin.value = String(hostSettings.screen_lock_minutes ?? 0);
  const lowMem = document.getElementById("pref-low-memory") as HTMLInputElement | null;
  if (lowMem) lowMem.checked = Boolean(hostSettings.low_memory_mode);
  const prefDnd = document.getElementById("pref-dnd") as HTMLInputElement | null;
  if (prefDnd) prefDnd.checked = Boolean(hostSettings.do_not_disturb);
  const prefLh = document.getElementById("pref-line-height") as HTMLSelectElement | null;
  if (prefLh) prefLh.value = hostSettings.line_height_scale ?? "normal";
  const prefFf = document.getElementById("pref-font-family") as HTMLSelectElement | null;
  if (prefFf) prefFf.value = hostSettings.font_family ?? "sans";
  const prefAccent = document.getElementById("pref-accent-theme") as HTMLSelectElement | null;
  if (prefAccent) prefAccent.value = hostSettings.accent_theme ?? "palta";
  const prefAir = document.getElementById("pref-airgapped-registry") as HTMLInputElement | null;
  if (prefAir) prefAir.checked = Boolean(hostSettings.airgapped_registry_readonly);
  // Fase 8 #351, #352, #358, #387, #392
  const prefLocale = document.getElementById("pref-locale") as HTMLSelectElement | null;
  if (prefLocale) prefLocale.value = normalizeUiLocale(hostSettings.locale);
  const prefNumLoc = document.getElementById("pref-number-locale") as HTMLSelectElement | null;
  if (prefNumLoc) prefNumLoc.value = hostSettings.number_format_locale ?? "es-AR";
  const prefCurr = document.getElementById("pref-currency") as HTMLSelectElement | null;
  if (prefCurr) prefCurr.value = hostSettings.currency_code ?? "ARS";
  const prefWk = document.getElementById("pref-week-start") as HTMLSelectElement | null;
  if (prefWk) prefWk.value = String(hostSettings.week_starts_on ?? 1);
  const prefVim = document.getElementById("pref-vim-nav") as HTMLInputElement | null;
  if (prefVim) prefVim.checked = Boolean(hostSettings.vim_navigation);
  const prefStrictPriv = document.getElementById("pref-strict-privacy") as HTMLInputElement | null;
  if (prefStrictPriv) prefStrictPriv.checked = Boolean(hostSettings.strict_privacy_confirm);
  const prefEncDrafts = document.getElementById("pref-persist-encrypted-drafts") as HTMLInputElement | null;
  if (prefEncDrafts) prefEncDrafts.checked = Boolean(hostSettings.persist_encrypted_drafts);
  const prefNet7d = document.getElementById("pref-persist-net-audit-7d") as HTMLInputElement | null;
  if (prefNet7d) prefNet7d.checked = Boolean(hostSettings.persist_net_audit_7d);
  const prefToastDur = document.getElementById("pref-toast-duration") as HTMLSelectElement | null;
  if (prefToastDur) prefToastDur.value = hostSettings.toast_duration_mode ?? "4s";
  const prefRet = document.getElementById("pref-autobackup-retention") as HTMLInputElement | null;
  if (prefRet) prefRet.value = String(hostSettings.auto_backup_retention ?? 5);
  const prefSchedEn = document.getElementById(
    "pref-autobackup-sched-enabled"
  ) as HTMLInputElement | null;
  if (prefSchedEn) prefSchedEn.checked = Boolean(hostSettings.auto_backup_schedule_enabled);
  const prefSchedDay = document.getElementById(
    "pref-autobackup-weekday"
  ) as HTMLSelectElement | null;
  if (prefSchedDay) prefSchedDay.value = String(hostSettings.auto_backup_weekday ?? 5);
  const prefSchedHour = document.getElementById(
    "pref-autobackup-hour"
  ) as HTMLInputElement | null;
  if (prefSchedHour) prefSchedHour.value = String(hostSettings.auto_backup_hour ?? 18);
  renderBootTelemetryBox();
  void renderHostPrefsDynamicPanels();
  void refreshHostLogViewer();
  void refreshSystemHealthPanel();
  void refreshSchemeHandlerStatusUi();
  renderAllAppsPermissionsAudit();
  renderStabilityTelemetryPanel();
  renderFase10PrefsPanels();
  dlgHostPrefs.showModal();
}

elBtnHostPrefs.addEventListener("click", () => openHostPrefsModal());
document.getElementById("btn-load-dev-dir")?.addEventListener("click", () => {
  void loadLocalDevDirectory();
});
document.getElementById("btn-open-dev-console-pref")?.addEventListener("click", () => {
  dlgHostPrefs.close();
  openMessagesConsoleModal("console");
});
document.getElementById("btn-open-logs-pref")?.addEventListener("click", async () => {
  try {
    await invoke("open_logs_folder");
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});
document.getElementById("btn-register-sidecar")?.addEventListener("click", async () => {
  const name = (document.getElementById("sidecar-name-in") as HTMLInputElement).value.trim();
  const trustLevel = (document.getElementById("sidecar-trust-in") as HTMLSelectElement).value;
  if (!name) {
    showToast("warning", "Ingresá un nombre para el sidecar.");
    return;
  }
  try {
    const added = await invoke<SidecarRegistryEntry | null>("register_sidecar_dialog", {
      name,
      trustLevel,
      description: `Registrado desde Preferencias (${trustLevel})`,
      args: [],
    });
    if (!added) return;
    (document.getElementById("sidecar-name-in") as HTMLInputElement).value = "";
    showToast("success", `Sidecar '${added.name}' registrado con SHA-256 verificado.`);
    await renderHostPrefsDynamicPanels();
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});
document.getElementById("btn-check-updates")?.addEventListener("click", async () => {
  const out = document.getElementById("host-update-status") as HTMLElement;
  try {
    const info = await invoke<{
      current_version: string;
      latest_version: string;
      update_available: boolean;
      changelog: string[];
    }>("check_host_update");
    out.textContent = info.update_available
      ? `Nueva versión disponible: v${info.latest_version} (tenés v${info.current_version})`
      : `Estás al día con paltaforma v${info.current_version}. ${info.changelog[0] ?? ""}`;
    // Fase 9 #408: Reflect available host update discreetly in the System Tray menu
    void invoke("set_tray_update_available", {
      latestVersion: info.update_available ? info.latest_version : null,
    }).catch(() => {});
  } catch (e: any) {
    out.textContent = e?.message ?? String(e);
  }
});

// Fase 3 #108: Reset command palette history & frequency stats
document.getElementById("btn-reset-palette-stats")?.addEventListener("click", () => {
  commandPalette.tracker.reset();
  showToast("info", "Historial y ranking de la paleta Ctrl+K restablecidos.");
});

document.getElementById("pref-font-scale")?.addEventListener("input", (e) => {
  const val = (e.target as HTMLInputElement).value;
  const out = document.getElementById("pref-font-scale-out");
  if (out) out.textContent = `${val}%`;
});
document.getElementById("btn-save-host-prefs")?.addEventListener("click", async () => {
  const mirrorRaw = (document.getElementById("pref-mirror-url") as HTMLInputElement).value.trim();
  const customShortcuts: Record<string, string> = {
    palette:
      (document.getElementById("pref-key-palette") as HTMLInputElement | null)?.value.trim() ||
      "Ctrl+K",
    offline:
      (document.getElementById("pref-key-offline") as HTMLInputElement | null)?.value.trim() ||
      "Ctrl+Shift+O",
    dev_reload:
      (document.getElementById("pref-key-dev-reload") as HTMLInputElement | null)?.value.trim() ||
      "Ctrl+R",
  };
  const next: GlobalSettings = {
    ...hostSettings,
    custom_shortcuts: customShortcuts,
    theme: (document.getElementById("pref-theme") as HTMLSelectElement).value as GlobalSettings["theme"],
    density: (document.getElementById("pref-density") as HTMLSelectElement).value as GlobalSettings["density"],
    font_scale: Number((document.getElementById("pref-font-scale") as HTMLInputElement).value) || 100,
    high_contrast: (document.getElementById("pref-high-contrast") as HTMLInputElement).checked,
    minimize_to_tray: (document.getElementById("pref-minimize-tray") as HTMLInputElement).checked,
    open_last_app_on_start: (document.getElementById("pref-open-last-app") as HTMLInputElement).checked,
    idle_suspend_minutes:
      Number((document.getElementById("pref-idle-minutes") as HTMLInputElement).value) || 15,
    max_warm_workers:
      (document.getElementById("pref-low-memory") as HTMLInputElement | null)?.checked
        ? 1
        : Number((document.getElementById("pref-max-workers") as HTMLInputElement).value) || 3,
    low_memory_mode: Boolean(
      (document.getElementById("pref-low-memory") as HTMLInputElement | null)?.checked
    ),
    screen_lock_minutes: Math.max(
      0,
      Number(
        (document.getElementById("pref-screen-lock-minutes") as HTMLInputElement | null)?.value
      ) || 0
    ),
    prewarm_worker: (document.getElementById("pref-prewarm") as HTMLInputElement).checked,
    backup_reminder_days: Math.max(
      0,
      Number((document.getElementById("pref-backup-days") as HTMLInputElement).value) || 0
    ),
    bootstrap_mirror_url: mirrorRaw || null,
    // Fase 6 QoL (#260, #273, #274, #294, #295)
    do_not_disturb: Boolean(
      (document.getElementById("pref-dnd") as HTMLInputElement | null)?.checked
    ),
    line_height_scale:
      ((document.getElementById("pref-line-height") as HTMLSelectElement | null)?.value as
        | "normal"
        | "relaxed") || "normal",
    font_family:
      ((document.getElementById("pref-font-family") as HTMLSelectElement | null)?.value as
        | "sans"
        | "mono"
        | "readable") || "sans",
    accent_theme:
      ((document.getElementById("pref-accent-theme") as HTMLSelectElement | null)?.value as
        | "palta"
        | "azul"
        | "grafito"
        | "terracota") || "palta",
    airgapped_registry_readonly: Boolean(
      (document.getElementById("pref-airgapped-registry") as HTMLInputElement | null)?.checked
    ),
    // Fase 8 QoL (#351, #352, #354, #358, #387, #392) + Fase 9 (#412, #436)
    persist_encrypted_drafts: Boolean(
      (document.getElementById("pref-persist-encrypted-drafts") as HTMLInputElement | null)?.checked
    ),
    persist_net_audit_7d: Boolean(
      (document.getElementById("pref-persist-net-audit-7d") as HTMLInputElement | null)?.checked
    ),
    locale: normalizeUiLocale(
      (document.getElementById("pref-locale") as HTMLSelectElement | null)?.value
    ),
    number_format_locale:
      ((document.getElementById("pref-number-locale") as HTMLSelectElement | null)?.value as
        | RegionalNumberLocale
        | undefined) ?? "es-AR",
    currency_code:
      ((document.getElementById("pref-currency") as HTMLSelectElement | null)?.value as
        | CurrencyCode
        | undefined) ?? "ARS",
    week_starts_on:
      (document.getElementById("pref-week-start") as HTMLSelectElement | null)?.value === "0"
        ? 0
        : 1,
    vim_navigation: Boolean(
      (document.getElementById("pref-vim-nav") as HTMLInputElement | null)?.checked
    ),
    strict_privacy_confirm: Boolean(
      (document.getElementById("pref-strict-privacy") as HTMLInputElement | null)?.checked
    ),
    toast_duration_mode:
      ((document.getElementById("pref-toast-duration") as HTMLSelectElement | null)?.value as
        | "4s"
        | "8s"
        | "manual"
        | undefined) ?? "4s",
    auto_backup_retention: Math.max(
      2,
      Math.min(
        30,
        Number(
          (document.getElementById("pref-autobackup-retention") as HTMLInputElement | null)?.value
        ) || 5
      )
    ),
    auto_backup_schedule_enabled: Boolean(
      (document.getElementById("pref-autobackup-sched-enabled") as HTMLInputElement | null)?.checked
    ),
    auto_backup_weekday: Math.max(
      0,
      Math.min(
        6,
        Number(
          (document.getElementById("pref-autobackup-weekday") as HTMLSelectElement | null)?.value
        ) || 5
      )
    ),
    auto_backup_hour: Math.max(
      0,
      Math.min(
        23,
        Number(
          (document.getElementById("pref-autobackup-hour") as HTMLInputElement | null)?.value
        ) || 18
      )
    ),
  };
  try {
    hostSettings = await invoke<GlobalSettings>("save_global_settings", { settings: next });
    applyHostAppearance(hostSettings);
    if (hostSettings.prewarm_worker) proxy.prewarmIdleWorker();
    dlgHostPrefs.close();
    showToast("success", "Preferencias guardadas.");
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// Fase 2 #78: Quick Typst snippets insertion buttons
const TYPST_SNIPPETS: Record<string, string> = {
  table:
    '\n#table(\n  columns: (1fr, auto, auto),\n  table.header([Concepto], [Cant.], [Importe]),\n  ..data.at("rows", default: ()).flatten().map(c => [#c])\n)\n',
  total:
    '\n#align(right)[#text(size: 12pt, weight: "bold")[TOTAL: #data.at("total", default: "$ 0,00")]]\n',
  date: '\nFecha: #datetime.today().display("[day]/[month]/[year]")\n',
  logo: '\n#if meta.branding.logo_file != none [#image("/_assets/" + meta.branding.logo_file, height: 12mm)]\n',
};

document.querySelectorAll<HTMLButtonElement>("[data-tpl-snippet]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const key = btn.dataset.tplSnippet ?? "";
    const snippet = TYPST_SNIPPETS[key];
    const ta = document.getElementById("tpl-source-input") as HTMLTextAreaElement | null;
    if (!snippet || !ta) return;
    const pos = ta.selectionStart ?? ta.value.length;
    ta.value = `${ta.value.slice(0, pos)}${snippet}${ta.value.slice(pos)}`;
    ta.focus();
    ta.setSelectionRange(pos + snippet.length, pos + snippet.length);
    void renderLiveTemplateDraftPreview();
  });
});

document.getElementById("tpl-sample-data")?.addEventListener("input", () => {
  if (tplDebounceTimer) clearTimeout(tplDebounceTimer);
  tplDebounceTimer = setTimeout(() => {
    void renderLiveTemplateDraftPreview();
  }, 450);
});

async function renderLiveTemplateDraftPreview() {
  if (!activeModuleId) return;
  const ta = document.getElementById("tpl-source-input") as HTMLTextAreaElement;
  const src = ta.value;
  if (!src.trim()) {
    tplDraftPreviewRenderer.clear();
    elTplLiveError.hidden = true;
    return;
  }
  // Fase 2 #79: Parse editable sample_data JSON for live template testing
  let sampleData: unknown = null;
  const sampleRaw = (
    document.getElementById("tpl-sample-data") as HTMLTextAreaElement | null
  )?.value.trim();
  if (sampleRaw) {
    try {
      sampleData = JSON.parse(sampleRaw);
    } catch (jsonErr: any) {
      elTplLiveError.textContent = `sample_data JSON inválido: ${jsonErr?.message ?? jsonErr}`;
      elTplLiveError.hidden = false;
      return;
    }
  }
  // Fase 1 #30: Non-flicker compiling state on live template draft preview
  elTplLivePreview.classList.add("is-compiling");
  try {
    const res = await invoke<{ page_count: number; pages: PreviewPage[]; compile_ms?: number }>(
      "preview_typst_draft",
      {
        moduleId: activeModuleId,
        profileId: activeProfileId,
        source: src,
        sampleData,
      }
    );
    elTplLiveError.hidden = true;
    tplDraftPreviewRenderer.renderPages(res.pages, res.page_count);
    // Fase 9 #426: Show live Typst compile duration in Template Manager
    const compileBadge = document.getElementById("tpl-compile-time-badge");
    if (compileBadge && typeof res.compile_ms === "number") {
      compileBadge.textContent = `Compilado en ${res.compile_ms} ms`;
      compileBadge.hidden = false;
    }
  } catch (e: any) {
    const msg = e?.message ?? String(e);
    elTplLiveError.textContent = msg;
    elTplLiveError.hidden = false;
    // Fase 2 #77: Jump cursor to exact error line/column returned by Typst compiler
    const m = msg.match(/Línea\s+(\d+),\s+col\s+(\d+)/i);
    if (m) {
      const targetLine = Math.max(1, Number(m[1]));
      const targetCol = Math.max(1, Number(m[2]));
      const lines = src.split("\n");
      let offset = 0;
      for (let i = 0; i < Math.min(targetLine - 1, lines.length); i++) {
        offset += lines[i].length + 1;
      }
      offset = Math.min(src.length, offset + targetCol - 1);
      ta.focus();
      ta.setSelectionRange(offset, Math.min(src.length, offset + 12));
    }
  } finally {
    elTplLivePreview.classList.remove("is-compiling");
  }
}

document.getElementById("tpl-source-input")?.addEventListener("input", () => {
  if (tplDebounceTimer) clearTimeout(tplDebounceTimer);
  tplDebounceTimer = setTimeout(() => {
    void renderLiveTemplateDraftPreview();
  }, 400);
});

dlgTemplates.addEventListener("close", () => {
  tplDraftPreviewRenderer.clear();
  elTplLiveError.hidden = true;
});

async function openTemplatesModal() {
  if (!activeModuleId) return;
  const listEl = document.getElementById("templates-list") as HTMLElement;
  const pkgsEl = document.getElementById("typst-packages-list") as HTMLElement;
  const nameIn = document.getElementById("tpl-name-input") as HTMLInputElement;
  const srcIn = document.getElementById("tpl-source-input") as HTMLTextAreaElement;

  const [templates, pkgs] = await Promise.all([
    invoke<TypstTemplateInfo[]>("list_typst_templates", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
    }),
    invoke<VerifiedTypstPackageStatus[]>("list_typst_packages_detailed"),
  ]);

  listEl.replaceChildren();
  for (const tpl of templates) {
    const li = document.createElement("li");
    li.className = "profile-row";
    const lbl = document.createElement("span");
    lbl.textContent = tpl.builtin ? `${tpl.id} (integrada)` : `${tpl.id} (${tpl.size_bytes} B)`;
    const acts = document.createElement("div");
    acts.className = "inline-actions";
    if (tpl.builtin) {
      // #55 Clone built-in template source into editor
      const btnClone = document.createElement("button");
      btnClone.type = "button";
      btnClone.className = "btn btn-sm";
      btnClone.textContent = "Duplicar";
      btnClone.addEventListener("click", async () => {
        try {
          const src = await invoke<string>("get_builtin_typst_template", { templateId: tpl.id });
          const base = tpl.id.replace(/^@platform\//, "").replace(/:.*$/, "");
          nameIn.value = `mi-${base}`;
          srcIn.value = src;
          await renderLiveTemplateDraftPreview();
        } catch (e: any) {
          showToast("error", e?.message ?? String(e));
        }
      });
      acts.appendChild(btnClone);
    } else {
      const btnEdit = document.createElement("button");
      btnEdit.type = "button";
      btnEdit.className = "btn btn-sm";
      btnEdit.textContent = "Editar";
      btnEdit.addEventListener("click", async () => {
        if (!activeModuleId) return;
        const src = await invoke<string>("read_typst_template", {
          moduleId: activeModuleId,
          profileId: activeProfileId,
          name: tpl.name,
        });
        nameIn.value = tpl.name;
        srcIn.value = src;
        await renderLiveTemplateDraftPreview();
      });
      const btnDel = document.createElement("button");
      btnDel.type = "button";
      btnDel.className = "btn btn-sm btn-danger";
      btnDel.textContent = "Borrar";
      btnDel.addEventListener("click", async () => {
        if (!activeModuleId) return;
        await invoke("delete_typst_template", {
          moduleId: activeModuleId,
          profileId: activeProfileId,
          name: tpl.name,
        });
        showToast("info", `Plantilla '${tpl.id}' eliminada.`);
        await openTemplatesModal();
      });
      acts.append(btnEdit, btnDel);
    }
    li.append(lbl, acts);
    listEl.appendChild(li);
  }

  // #60 Detailed SHA-256 verification status for @preview/* packages
  pkgsEl.replaceChildren();
  if (pkgs.length === 0) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "Sin paquetes @preview/* importados. Usá 'Importar paquete (.zip)'.";
    pkgsEl.appendChild(li);
  } else {
    for (const pk of pkgs) {
      const li = document.createElement("li");
      li.className = "profile-row";
      li.textContent = `${pk.spec} · ${pk.file_count} archivo(s) · ${pk.verified ? "SHA-256 OK ✓" : "Hash alterado ⚠"}`;
      pkgsEl.appendChild(li);
    }
  }

  if (!dlgTemplates.open) dlgTemplates.showModal();
}

document.getElementById("btn-import-typst-pkg")?.addEventListener("click", async () => {
  try {
    const imported = await invoke<VerifiedTypstPackageStatus | null>("import_typst_package_dialog");
    if (!imported) return;
    showToast("success", `Paquete ${imported.spec} importado y verificado por SHA-256.`);
    await openTemplatesModal();
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

elBtnTemplates.addEventListener("click", () => {
  void openTemplatesModal();
});

async function refreshTemplateHistoryUi(name: string) {
  const bar = document.getElementById("tpl-history-bar") as HTMLElement | null;
  const sel = document.getElementById("tpl-history-select") as HTMLSelectElement | null;
  if (!bar || !sel || !activeModuleId || !name.trim()) {
    if (bar) bar.hidden = true;
    return;
  }
  try {
    const versions = await invoke<
      Array<{ version_id: string; saved_at: string; size_bytes: number }>
    >("list_template_history_cmd", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
      name: name.trim(),
    });
    sel.replaceChildren();
    if (versions.length === 0) {
      bar.hidden = true;
      return;
    }
    for (const v of versions) {
      const opt = document.createElement("option");
      opt.value = v.version_id;
      opt.textContent = `${v.saved_at.slice(0, 19).replace("T", " ")} (${formatBytes(v.size_bytes)})`;
      sel.appendChild(opt);
    }
    bar.hidden = false;
  } catch {
    bar.hidden = true;
  }
}

document.getElementById("btn-tpl-import")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  try {
    const imported = await invoke<TypstTemplateInfo | null>("import_typst_template_dialog", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
    });
    if (!imported) return;
    showToast("success", `Plantilla '${imported.name}.typ' importada.`);
    await openTemplatesModal();
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

document.getElementById("btn-tpl-export")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const name = (document.getElementById("tpl-name-input") as HTMLInputElement).value.trim();
  if (!name) {
    showToast("warning", "Seleccioná o guardá una plantilla antes de exportar.");
    return;
  }
  try {
    const saved = await invoke<boolean>("export_typst_template_dialog", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
      name,
    });
    if (saved) showToast("success", `Plantilla '${name}.typ' exportada.`);
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

document.getElementById("btn-tpl-restore-ver")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const name = (document.getElementById("tpl-name-input") as HTMLInputElement).value.trim();
  const verId = (document.getElementById("tpl-history-select") as HTMLSelectElement).value;
  if (!name || !verId) return;
  try {
    const restoredSrc = await invoke<string>("restore_template_version_cmd", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
      name,
      versionId: verId,
    });
    (document.getElementById("tpl-source-input") as HTMLTextAreaElement).value = restoredSrc;
    showToast("success", "Versión histórica restaurada.");
    await refreshTemplateHistoryUi(name);
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

document.getElementById("tpl-name-input")?.addEventListener("change", (e) => {
  void refreshTemplateHistoryUi((e.target as HTMLInputElement).value);
});

document.getElementById("btn-tpl-save")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const name = (document.getElementById("tpl-name-input") as HTMLInputElement).value.trim();
  const source = (document.getElementById("tpl-source-input") as HTMLTextAreaElement).value;
  try {
    const saved = await invoke<TypstTemplateInfo>("save_typst_template", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
      name,
      source,
    });
    showToast("success", `Plantilla '${saved.id}' guardada.`);
    await openTemplatesModal();
    await refreshTemplateHistoryUi(name);
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

document.getElementById("btn-tpl-preview")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const name = (document.getElementById("tpl-name-input") as HTMLInputElement).value.trim();
  if (!name) {
    showToast("warning", "Ingresá un nombre y guardá la plantilla antes de previsualizar.");
    return;
  }
  dlgTemplates.close();
  await openPrintPreviewModal({
    template: `templates/${name.replace(/\.typ$/, "")}.typ`,
    data: { title: `Vista previa: ${name}` },
    suggested_name: `${name}.pdf`,
    title: name,
    startPage: 1,
    totalPages: 1,
  });
});

async function createShortcutForActive() {
  if (!activeModuleId) return;
  try {
    const safeMode = Boolean(
      (document.getElementById("shortcut-safe-mode") as HTMLInputElement | null)?.checked
    );
    const dest = await invoke<string>("create_desktop_shortcut", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
      safeMode,
    });
    showToast(
      "success",
      `Acceso directo${safeMode ? " (Modo seguro)" : ""} creado en ${dest}.`
    );
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
}

document.getElementById("btn-create-shortcut")?.addEventListener("click", () => {
  void createShortcutForActive();
});

document.getElementById("btn-clear-taint")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  await proxy.setInstanceTainted(activeModuleId, false, activeProfileId);
  elTaintBanner.hidden = true;
  showToast("success", "Confirmación registrada: escritura habilitada en esta sesión.");
});

async function handleDeepLink(dl: ParsedDeepLink) {
  await openApp(dl.module_id, dl.profile_id, Boolean(dl.safe_mode));
  // Fase 3 #110: Jump directly to ?tab=<view_id> if provided
  if (dl.tab && activeSchema.views.length > 0) {
    const tIdx = activeSchema.views.findIndex((v) => String(v.id) === dl.tab);
    if (tIdx >= 0) await selectTabByIndex(tIdx);
  }
  const trustKey = dl.action ? `${dl.module_id}::${dl.action}` : null;
  const alreadyTrusted = Boolean(
    trustKey && (hostSettings.trusted_deeplink_actions ?? []).includes(trustKey)
  );
  if (dl.tainted && !alreadyTrusted) {
    await proxy.setInstanceTainted(dl.module_id, true, dl.profile_id);
    elTaintText.textContent = `Sesión abierta desde enlace externo (${dl.raw_uri}): escritura y sidecars bloqueados hasta confirmar.`;
    elTaintBanner.hidden = false;
  }
  const recordDl = (approved: boolean) => {
    deepLinkHistory.unshift({
      at: new Date().toLocaleTimeString("es-AR"),
      uri: dl.raw_uri,
      module_id: dl.module_id,
      action: dl.action ?? null,
      approved,
    });
    if (deepLinkHistory.length > 5) deepLinkHistory.pop();
  };
  if (dl.action) {
    let confirmed = alreadyTrusted;
    if (!confirmed) {
      // QoL #18 + Fase 5 #207: Preview paltaforma:// link & optional "Remember trust"
      const detailsEl = document.getElementById("deeplink-confirm-details") as HTMLElement;
      detailsEl.replaceChildren();
      const rows = [
        `Aplicación: ${activeSourceLabel(dl.module_id)} (${dl.module_id})`,
        `Perfil: ${dl.profile_id}${dl.safe_mode ? " (Modo seguro)" : ""}`,
        `Acción solicitada: ${dl.action}`,
        `Parámetros: ${Object.keys(dl.params).length > 0 ? JSON.stringify(dl.params) : "(ninguno)"}`,
      ];
      for (const r of rows) {
        const div = document.createElement("div");
        div.textContent = r;
        detailsEl.appendChild(div);
      }
      const rememberChk = document.getElementById("deeplink-remember-trust") as HTMLInputElement | null;
      if (rememberChk) rememberChk.checked = false;
      dlgDeepLinkConfirm.returnValue = "";
      dlgDeepLinkConfirm.showModal();
      confirmed = await new Promise<boolean>((resolve) => {
        dlgDeepLinkConfirm.addEventListener(
          "close",
          () => resolve(dlgDeepLinkConfirm.returnValue === "confirm"),
          { once: true }
        );
      });
      if (confirmed && rememberChk?.checked && trustKey) {
        const nextTrusted = Array.from(
          new Set([...(hostSettings.trusted_deeplink_actions ?? []), trustKey])
        );
        hostSettings = await invoke<GlobalSettings>("save_global_settings", {
          settings: { ...hostSettings, trusted_deeplink_actions: nextTrusted },
        });
      }
    }
    recordDl(confirmed);
    if (!confirmed) {
      showToast("info", "Enlace abierto sin ejecutar la acción automática.");
      return;
    }
    try {
      const res = await executeAction(dl.module_id, dl.action, dl.params);
      await handleActionResponse(res);
    } catch (e: any) {
      showToast("warning", e?.message ?? String(e));
    }
  } else {
    recordDl(true);
  }
}

// Fase 5 #201/#208: Privacy lock screen curtain (Ctrl+L, button, tray, inactivity)
function lockPrivacyScreen() {
  const overlay = document.getElementById("privacy-lock-overlay") as HTMLElement | null;
  if (!overlay) return;
  screenLocked = true;
  overlay.hidden = false;
  (document.getElementById("btn-unlock-screen") as HTMLButtonElement | null)?.focus();
}

function unlockPrivacyScreen() {
  const overlay = document.getElementById("privacy-lock-overlay") as HTMLElement | null;
  if (!overlay) return;
  screenLocked = false;
  lastActivityAtMs = Date.now();
  overlay.hidden = true;
}

document.getElementById("btn-lock-screen")?.addEventListener("click", () => lockPrivacyScreen());
document.getElementById("btn-unlock-screen")?.addEventListener("click", () => unlockPrivacyScreen());
window.addEventListener("keydown", (e: KeyboardEvent) => {
  lastActivityAtMs = Date.now();
  if (screenLocked && e.key === "Enter") {
    e.preventDefault();
    unlockPrivacyScreen();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "l") {
    e.preventDefault();
    if (screenLocked) unlockPrivacyScreen();
    else lockPrivacyScreen();
  }
});
window.addEventListener("pointerdown", () => {
  lastActivityAtMs = Date.now();
});
setInterval(() => {
  const mins = hostSettings.screen_lock_minutes ?? 0;
  if (mins > 0 && !screenLocked && activeModuleId && Date.now() - lastActivityAtMs >= mins * 60_000) {
    lockPrivacyScreen();
  }
}, 15_000);

// Fase 5 #204: Reset dismissed notices & reminders
document.getElementById("btn-reset-dismissed-notices")?.addEventListener("click", async () => {
  hostSettings = await invoke<GlobalSettings>("save_global_settings", {
    settings: { ...hostSettings, dismissed_notices: [] },
  });
  showToast("success", "Avisos y recordatorios descartados restablecidos.");
});

// Fase 5 #221: Auto-backup OS keychain encryption controls
document.getElementById("btn-autobackup-encrypt")?.addEventListener("click", async () => {
  const suggested = generateSpanishPassphrase(4);
  const pass = window.prompt(
    "Ingresá una contraseña para cifrar los respaldos automáticos rotativos (se guarda solo en el llavero del SO, nunca en settings.json):",
    suggested
  );
  if (!pass) return;
  try {
    hostSettings = await invoke<GlobalSettings>("set_auto_backup_passphrase_cmd", {
      passphrase: pass,
    });
    showToast("success", "Cifrado automático activado (clave guardada en el llavero del SO).");
    await refreshDataModal();
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});
document.getElementById("btn-autobackup-decrypt-disable")?.addEventListener("click", async () => {
  try {
    hostSettings = await invoke<GlobalSettings>("delete_auto_backup_passphrase_cmd");
    showToast("info", "Cifrado automático desactivado y clave eliminada del llavero.");
    await refreshDataModal();
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// Fase 5 #223: Rekey an existing .appbackup without restoring
document.getElementById("btn-rekey-backup")?.addEventListener("click", async () => {
  const oldPass = window.prompt(
    "Contraseña actual del respaldo .appbackup (dejá vacío si el archivo no estaba cifrado):",
    ""
  );
  if (oldPass === null) return;
  const newPass = window.prompt(
    "Nueva contraseña de cifrado (dejá vacío para guardar sin cifrar):",
    generateSpanishPassphrase(4)
  );
  if (newPass === null) return;
  try {
    const res = await invoke<{ rekeyed: boolean; now_encrypted: boolean } | null>(
      "rekey_backup_dialog",
      {
        oldPassphrase: oldPass || null,
        newPassphrase: newPass || null,
      }
    );
    if (!res) return;
    showToast(
      "success",
      res.now_encrypted
        ? "Respaldo recifrado con la nueva contraseña correctamente."
        : "Respaldo reempaquetado sin cifrado correctamente."
    );
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// Fase 5 #225: Export auditable profiles & quotas inventory JSON
document.getElementById("btn-export-inventory")?.addEventListener("click", async () => {
  try {
    const saved = await invoke<boolean>("export_profiles_inventory_dialog");
    if (saved) showToast("success", "Inventario de perfiles y cuotas exportado en JSON.");
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// Fase 5 #242: Integrated host.log viewer controls
document.getElementById("btn-refresh-host-log")?.addEventListener("click", () => {
  void refreshHostLogViewer();
});
document.getElementById("host-log-level-filter")?.addEventListener("change", () => {
  void refreshHostLogViewer();
});

// Fase 5 #243: Restart all active Workers cleanly from Preferencias
document.getElementById("btn-restart-all-workers")?.addEventListener("click", async () => {
  const active = proxy.getActiveInstances();
  for (const inst of active) {
    await proxy.closeModule(inst.moduleId, inst.profileId);
  }
  await renderHostPrefsDynamicPanels();
  if (activeModuleId) {
    await openApp(activeModuleId, activeProfileId, false);
  }
  showToast("success", `Se reiniciaron ${active.length} Worker(s) limpiamente.`);
});

// Fase 5 #245: On-demand Pyodide SHA-256 integrity verification & 1-click repair
document.getElementById("btn-verify-pyodide")?.addEventListener("click", async () => {
  const out = document.getElementById("pyodide-verify-out") as HTMLElement | null;
  const repairBtn = document.getElementById("btn-repair-pyodide") as HTMLButtonElement | null;
  if (out) {
    out.textContent = "Verificando sumas SHA-256 del entorno Pyodide...";
    out.hidden = false;
  }
  try {
    const rep = await invoke<{
      pyodide_version: string;
      all_ok: boolean;
      ok_count: number;
      missing_count: number;
      corrupted_count: number;
    }>("verify_pyodide_integrity_cmd", { purgeCorrupted: false });
    if (out) {
      out.textContent = rep.all_ok
        ? `Pyodide ${rep.pyodide_version}: OK ✓ (${rep.ok_count} archivos verificados por SHA-256)`
        : `⚠ Pyodide ${rep.pyodide_version}: ${rep.ok_count} OK · ${rep.missing_count} faltante(s) · ${rep.corrupted_count} dañado(s).`;
      out.hidden = false;
    }
    if (repairBtn) repairBtn.hidden = rep.all_ok;
  } catch (e: any) {
    if (out) out.textContent = e?.message ?? String(e);
  }
});
document.getElementById("btn-repair-pyodide")?.addEventListener("click", async () => {
  try {
    await invoke("verify_pyodide_integrity_cmd", { purgeCorrupted: true });
    const bs = await invoke<BootstrapStatus>("bootstrap_status");
    dlgHostPrefs.close();
    openBootstrapModal(bs);
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// Listen to host UI & Tauri Drag & Drop events
async function initShell() {
  await listen<{ module_id?: string; fraction: number; message: string }>(
    "paltaforma://ui-progress",
    (e) => {
      if (e.payload.fraction >= 1) {
        hideProgress();
      } else {
        showProgress(e.payload.fraction, e.payload.message);
      }
      if (e.payload.message) {
        messageHistory.add("info", e.payload.message, activeSourceLabel(e.payload.module_id));
        updateHistoryUi();
      }
    }
  );
  await listen<{ module_id?: string; level: string; message: string }>(
    "paltaforma://ui-notify",
    (e) => {
      showToast(e.payload.level, e.payload.message, activeSourceLabel(e.payload.module_id));
    }
  );
  // QoL #67 + Fase 1 #33 + Fase 7 #309/#333: Track last 10 exported files + toast with reveal button
  await listen<{ module_id?: string; label: string; path: string; folder_name?: string }>(
    "paltaforma://file-exported",
    (e) => {
      sessionExportsHistory.unshift({
        label: e.payload.label,
        path: e.payload.path,
        folder_name: e.payload.folder_name,
        at: new Date().toLocaleTimeString("es-AR", { hour12: false }),
      });
      if (sessionExportsHistory.length > 10) sessionExportsHistory.length = 10;
      renderSessionExportsList();
      const folderSuffix = e.payload.folder_name ? ` (en ${e.payload.folder_name})` : "";
      showToast(
        "success",
        `${e.payload.label}${folderSuffix}`,
        activeSourceLabel(e.payload.module_id),
        {
          label: "Mostrar en el explorador",
          onClick: () => {
            void invoke("reveal_in_explorer", { path: e.payload.path }).catch((err: any) =>
              showToast("error", err?.message ?? String(err))
            );
          },
        }
      );
    }
  );
  await listen<{ downloaded_bytes: number; total_bytes: number; artifact_id: string }>(
    "paltaforma://bootstrap-progress",
    (e) => {
      const meter = document.getElementById("bootstrap-meter") as HTMLProgressElement;
      const txt = document.getElementById("bootstrap-status-text") as HTMLElement;
      const pct =
        e.payload.total_bytes > 0
          ? Math.round((e.payload.downloaded_bytes / e.payload.total_bytes) * 100)
          : 0;
      meter.value = pct;
      txt.textContent = `Descargando ${e.payload.artifact_id} (${pct}%)...`;
    }
  );
  // QoL #61: Visual drop overlay on drag-enter / drag-leave
  await listen("tauri://drag-enter", () => {
    if (activeModuleId) {
      const mod = getActiveModuleRecord();
      const exts = mod?.granted_scopes.files?.read_extensions ?? [];
      elDropOverlayTitle.textContent = `Soltá archivos para ${mod?.name ?? "la aplicación"}`;
      elDropOverlayHint.textContent =
        exts.length > 0
          ? `Extensiones permitidas: ${exts.join(", ")}`
          : "Esta aplicación no acepta archivos arrastrados.";
    } else {
      elDropOverlayTitle.textContent = "Soltá un paquete .palta para instalarlo";
      elDropOverlayHint.textContent = "Se abrirá el modal de inspección y permisos antes de instalar.";
    }
    elDropOverlay.hidden = false;
  });
  await listen("tauri://drag-leave", () => {
    elDropOverlay.hidden = true;
  });
  await listen<{ paths?: string[] }>("tauri://drag-drop", async (e) => {
    elDropOverlay.hidden = true;
    const paths = e.payload?.paths ?? [];
    if (paths.length === 0) return;

    // QoL #69: Drop .palta directly onto launcher to inspect & install
    if (!activeModuleId) {
      const pkg = paths.find((p) => /\.(palta|zip)$/i.test(p));
      if (!pkg) {
        showToast("info", "En el lanzador podés soltar paquetes .palta para instalarlos.");
        return;
      }
      try {
        const [zipPath, insp] = await invoke<[string, InstallInspection]>("inspect_zip_path", {
          zipPath: pkg,
        });
        openInstallConsentModal(zipPath, insp);
      } catch (err: any) {
        showToast("error", err?.message ?? String(err));
      }
      return;
    }

    // Fase 1 #34 + Fase 2 #83: Drop onto targeted file-picker or global window with per-file error summary
    if (hoveredDropTarget) {
      const target = hoveredDropTarget;
      target.el.classList.remove("is-drop-target");
      hoveredDropTarget = null;
      try {
        const res = await proxy.handleFileDropDetailed(activeModuleId, paths, activeProfileId, true);
        if (res.accepted.length > 0) {
          target.applyFiles(res.accepted as PickedFilePayload[]);
          showToast("success", `${res.accepted.length} archivo(s) asignado(s) al campo.`);
        }
        if (res.rejected.length > 0) {
          const detail = res.rejected.map((r) => `${r.name}: ${r.reason}`).join(" | ");
          showToast("warning", `Se rechazaron ${res.rejected.length} archivo(s) — ${detail}`);
        }
      } catch (err: any) {
        showToast("error", err?.message ?? "No se pudieron cargar los archivos en el campo.");
      }
      return;
    }

    try {
      const res = await proxy.handleFileDropDetailed(activeModuleId, paths, activeProfileId, false);
      if (res.rejected.length > 0) {
        const detail = res.rejected.map((r) => `${r.name}: ${r.reason}`).join(" | ");
        showToast(
          "warning",
          `${res.accepted.length} aceptado(s), ${res.rejected.length} rechazado(s): ${detail}`
        );
      }
      if (res.actionResult) {
        await handleActionResponse(res.actionResult);
      }
    } catch (err: any) {
      showToast("error", err?.message ?? "No se pudieron abrir los archivos arrastrados.");
    }
  });
  await listen("paltaforma://open-palette", () => {
    commandPalette.open();
  });
  await listen("paltaforma://lock-screen", () => {
    lockPrivacyScreen();
  });
  // Fase 6 #260: Sync Do Not Disturb toggle emitted from System Tray
  await listen<{ enabled: boolean }>("paltaforma://dnd-changed", (e) => {
    hostSettings.do_not_disturb = Boolean(e.payload?.enabled);
    updateDndToggleUi(hostSettings.do_not_disturb);
    messageHistory.add(
      "info",
      hostSettings.do_not_disturb
        ? "Modo No molestar activado desde la bandeja."
        : "Modo No molestar desactivado.",
      "paltaforma"
    );
    updateHistoryUi();
  });
  // Fase 7 #310: Sync offline toggle emitted from System Tray
  await listen<{ offline: boolean }>("paltaforma://offline-changed", (e) => {
    hostSettings.offline_mode = Boolean(e.payload?.offline);
    updateOfflineToggleUi(hostSettings.offline_mode);
    showToast(
      "info",
      hostSettings.offline_mode
        ? "Modo sin conexión activado desde la bandeja."
        : "Conexión de red reactivada desde la bandeja."
    );
  });
  // Fase 7 #306 & #307: Handle `.palta` or `.appbackup` double-clicked in OS file explorer
  await listen<{ path: string }>("paltaforma://open-file-intent", (e) => {
    if (e.payload?.path) void handleExternalFileOpenIntent(e.payload.path);
  });
  // QoL #16: Jump to active instance from System Tray menu
  await listen<{ module_id: string; profile_id: string }>(
    "paltaforma://tray-open-app",
    async (e) => {
      await openApp(e.payload.module_id, e.payload.profile_id, false);
    }
  );
  // Fase 1 #9: Close all warm Workers from System Tray
  await listen("paltaforma://tray-close-all", async () => {
    const active = proxy.getActiveInstances();
    for (const inst of active) {
      await proxy.closeModule(inst.moduleId, inst.profileId);
    }
    if (activeModuleId) {
      elBtnHome.click();
    } else {
      renderLauncher();
    }
    showToast(
      "info",
      active.length > 0
        ? `Se cerraron ${active.length} instancia(s) activa(s) y se liberó RAM.`
        : "No había instancias tibias abiertas."
    );
  });
  // Fase 1 #10 & Fase 3 #125: Confirm exit on active tasks or overdue auto-backup
  await listen<{
    active_tasks?: number;
    pending_autobackup?: { module_id: string; profile_id: string } | null;
  }>("paltaforma://confirm-exit", (ev) => {
    if (dlgConfirmExit.open) return;
    pendingExitAutobackup = ev.payload?.pending_autobackup ?? null;
    const tasks = ev.payload?.active_tasks ?? 0;
    const txt = document.getElementById("confirm-exit-text") as HTMLElement;
    const btnBakExit = document.getElementById("btn-exit-with-backup") as HTMLButtonElement | null;
    if (pendingExitAutobackup && tasks === 0) {
      txt.textContent = `Hace varios días que no se ejecuta el respaldo automático de ${activeSourceLabel(pendingExitAutobackup.module_id)} (${pendingExitAutobackup.profile_id}). ¿Querés respaldar antes de cerrar?`;
    } else {
      txt.textContent =
        "Todavía hay una operación activa (como una descarga o respaldo). ¿Querés esperar a que termine o salir igual?";
    }
    if (btnBakExit) btnBakExit.hidden = !pendingExitAutobackup;

    dlgConfirmExit.returnValue = "";
    dlgConfirmExit.showModal();
    dlgConfirmExit.addEventListener(
      "close",
      async () => {
        if (dlgConfirmExit.returnValue === "backup-and-exit" && pendingExitAutobackup) {
          try {
            await invoke("run_auto_backup_now", {
              moduleId: pendingExitAutobackup.module_id,
              profileId: pendingExitAutobackup.profile_id,
            });
          } catch {
            // proceed to exit anyway
          }
          void invoke("force_exit_app");
        } else if (dlgConfirmExit.returnValue === "exit") {
          void invoke("force_exit_app");
        }
      },
      { once: true }
    );
  });
  await listen<ParsedDeepLink>("paltaforma://deep-link", async (e) => {
    await handleDeepLink(e.payload);
  });

  hostSettings = await invoke<GlobalSettings>("get_global_settings");
  applyHostAppearance(hostSettings);
  setEncryptedSessionDraftsEnabled(Boolean(hostSettings.persist_encrypted_drafts));
  // Fase 9 #443: Notify user if corrupt settings.json was auto-repaired on boot
  const settingsRecovered = await invoke<boolean>("take_settings_recovered_notice").catch(() => false);
  if (settingsRecovered) {
    showToast(
      "warning",
      "Detectamos un settings.json dañado: se guardó una copia en settings.json.bak y se restablecieron los valores por defecto.",
      "paltaforma"
    );
  }
  await refreshModules();
  void refreshModulesDiskUsage();

  // Fase 2 #93: Check crash sentinel from previous unexpected termination
  const crashInfo = await invoke<{ module_id?: string; profile_id?: string } | null>(
    "take_crash_sentinel"
  ).catch(() => null);
  if (crashInfo && crashInfo.module_id) {
    crashedSessionHint = crashInfo;
    const ctxt = document.getElementById("crash-recovery-text") as HTMLElement;
    ctxt.textContent = `⚠ paltaforma se cerró de forma inesperada mientras usabas ${activeSourceLabel(crashInfo.module_id)} (${crashInfo.profile_id ?? "default"}).`;
    elCrashBanner.hidden = false;
  }

  const bs = await invoke<BootstrapStatus>("bootstrap_status");
  // Fase 10 #491: Show USB/Portable mode badge if running next to paltaforma.portable
  const isPortable = await invoke<boolean>("is_portable_mode_cmd").catch(() => false);
  const portableBadge = document.getElementById("portable-mode-badge");
  if (portableBadge) portableBadge.hidden = !isPortable;
  // Fase 10 #458: Tray Quick Capture event -> open favorite app's capture/first view
  await listen("paltaforma://tray-quick-capture", async () => {
    const favId = hostSettings.favorite_modules?.[0] ?? modules[0]?.module_id;
    if (!favId) {
      showToast("info", "Instalá o marcá una aplicación como favorita para usar Captura rápida.");
      return;
    }
    await openApp(favId, "default", false);
    const formIdx = activeSchema.views.findIndex((v) => v.type === "form");
    if (formIdx >= 0) await selectTabByIndex(formIdx);
  });
  renderOpenAppsSidebar();
  // Fase 10 #473: Background monthly SQLite integrity sweep (>= 30 days since last check)
  void maybeRunBackgroundMonthlySqliteSweep();
  // Fase 10 #492 & #452: First-run onboarding wizard or What's New dialog after host upgrade
  if (!hostSettings.onboarding_completed && modules.length === 0) {
    openOnboardingWizard();
  } else {
    void maybeShowWhatsNewDialog();
  }
  if (!bs.ready) {
    openBootstrapModal(bs);
  } else {
    if (hostSettings.prewarm_worker) {
      proxy.prewarmIdleWorker();
    }
    const pendingOpenFile = await invoke<string | null>("take_pending_open_file").catch(() => null);
    const pendingDl = await invoke<ParsedDeepLink | null>("take_pending_deeplink");
    // Fase 9 #402: Single-app Kiosk mode launched via `--app <id> [--profile <pid>]`
    const kioskCfg = await invoke<{ module_id: string; profile_id: string } | null>(
      "get_startup_kiosk_args"
    ).catch(() => null);
    if (kioskCfg && modules.some((m) => m.module_id === kioskCfg.module_id)) {
      document.documentElement.dataset.kiosk = "true";
      await openApp(kioskCfg.module_id, kioskCfg.profile_id || "default", false);
    } else if (pendingOpenFile) {
      await handleExternalFileOpenIntent(pendingOpenFile);
    } else if (pendingDl) {
      await handleDeepLink(pendingDl);
    } else if (
      !crashedSessionHint &&
      hostSettings.open_last_app_on_start &&
      hostSettings.recent_sessions.length > 0
    ) {
      // Fase 2 #52: Optional auto-resume of last opened (app, profile)
      const last = hostSettings.recent_sessions[0];
      if (modules.some((m) => m.module_id === last.module_id)) {
        await openApp(last.module_id, last.profile_id, false);
      }
    }
  }
}

void initShell();

// ── Fase 6 QoL UI event wiring (#251, #252, #255, #259, #260, #271, #272, #275, #283, #286-#290, #293) ──

// #251: Reopen latest Typst report generated in active (app, profile)
document.getElementById("btn-last-report")?.addEventListener("click", () => {
  if (!activeModuleId) return;
  const last = lastReportJobByKey.get(`${activeModuleId}::${activeProfileId}`);
  if (last) void openPrintPreviewModal(last);
});

// #255 + Fase 9 #404: Launcher sort selector (Recientes / Más usadas / Alfabético / Tamaño en disco)
document.getElementById("launcher-sort")?.addEventListener("change", async (e) => {
  const val = (e.target as HTMLSelectElement).value as "recent" | "most_used" | "alpha" | "disk_size";
  hostSettings = await invoke<GlobalSettings>("save_global_settings", {
    settings: { ...hostSettings, launcher_sort: val },
  });
  if (val === "disk_size") {
    await refreshModulesDiskUsage();
  } else {
    renderLauncher();
  }
});

// #260: Do Not Disturb toggle button in status bar
document.getElementById("btn-dnd-toggle")?.addEventListener("click", async () => {
  const next = !hostSettings.do_not_disturb;
  try {
    await invoke<boolean>("set_do_not_disturb", { enabled: next });
    hostSettings.do_not_disturb = next;
    updateDndToggleUi(next);
    messageHistory.add(
      "info",
      next ? "Modo No molestar activado." : "Modo No molestar desactivado.",
      "paltaforma"
    );
    updateHistoryUi();
  } catch (err: any) {
    showToast("error", err?.message ?? String(err));
  }
});

// #259: Export & Import custom keyboard shortcuts map in JSON
document.getElementById("btn-export-shortcuts")?.addEventListener("click", () => {
  const payload = JSON.stringify(
    {
      format: "paltaforma-shortcuts-v1",
      custom_shortcuts: hostSettings.custom_shortcuts ?? {
        palette: "Ctrl+K",
        offline: "Ctrl+Shift+O",
        dev_reload: "Ctrl+R",
      },
    },
    null,
    2
  );
  const blob = new Blob([payload], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "paltaforma-atajos.json";
  a.click();
  URL.revokeObjectURL(url);
  showToast("success", "Mapa de atajos exportado en JSON.");
});

document.getElementById("btn-import-shortcuts")?.addEventListener("click", async () => {
  const raw = window.prompt(
    "Pegá el contenido JSON de tus atajos personalizados (ej. {\"palette\":\"Ctrl+K\",\"offline\":\"Ctrl+Shift+O\",\"dev_reload\":\"Ctrl+R\"}):"
  );
  if (!raw?.trim()) return;
  try {
    const parsed = JSON.parse(raw);
    const map = parsed?.custom_shortcuts ?? parsed;
    if (!map || typeof map !== "object") throw new Error("JSON de atajos inválido.");
    const cleaned: Record<string, string> = {};
    for (const key of ["palette", "offline", "dev_reload"]) {
      if (typeof map[key] === "string" && map[key].trim()) {
        cleaned[key] = map[key].trim().slice(0, 32);
      }
    }
    hostSettings = await invoke<GlobalSettings>("save_global_settings", {
      settings: { ...hostSettings, custom_shortcuts: { ...(hostSettings.custom_shortcuts ?? {}), ...cleaned } },
    });
    if (cleaned.palette) (document.getElementById("pref-key-palette") as HTMLInputElement).value = cleaned.palette;
    if (cleaned.offline) (document.getElementById("pref-key-offline") as HTMLInputElement).value = cleaned.offline;
    if (cleaned.dev_reload) (document.getElementById("pref-key-dev-reload") as HTMLInputElement).value = cleaned.dev_reload;
    showToast("success", "Atajos importados y guardados.");
  } catch (err: any) {
    showToast("error", err?.message ?? "No se pudo importar el JSON de atajos.");
  }
});

// #252: Populate "Acerca de" tab inside App Settings dialog
async function refreshModuleAboutPanel() {
  const box = document.getElementById("settings-about-content") as HTMLElement | null;
  if (!box || !activeModuleId) return;
  box.replaceChildren();
  try {
    const info = await invoke<{
      module_id: string;
      name: string;
      summary: string;
      version: string;
      author?: string | null;
      license?: string | null;
      min_host_version: string;
      python_api: string;
      dependencies: string[];
      package_sha256: string;
      installed_at: string;
      capabilities_summary: string[];
      allowed_net_hosts: string[];
    }>("get_module_about_info", { moduleId: activeModuleId });

    const rows: Array<[string, string]> = [
      ["Aplicación", `${info.name} (${info.module_id}) · v${info.version}`],
      ["Resumen", info.summary],
      ["Autoría", info.author || "No especificada"],
      ["Licencia", info.license || "No especificada"],
      ["Versión mínima de paltaforma", `>= ${info.min_host_version} · Python ${info.python_api}`],
      ["Dependencias Python", info.dependencies.length ? info.dependencies.join(", ") : "Solo biblioteca estándar"],
      ["Instalada el", info.installed_at],
      ["SHA-256 del paquete instalado", info.package_sha256],
    ];
    for (const [k, v] of rows) {
      const p = document.createElement("div");
      const strong = document.createElement("strong");
      strong.textContent = `${k}: `;
      const span = document.createElement("span");
      span.textContent = v;
      p.append(strong, span);
      box.appendChild(p);
    }
    const capsTitle = document.createElement("strong");
    capsTitle.textContent = "Resumen de capacidades otorgadas:";
    const ul = document.createElement("ul");
    for (const c of info.capabilities_summary) {
      const li = document.createElement("li");
      li.textContent = c;
      ul.appendChild(li);
    }
    box.append(capsTitle, ul);
  } catch (err: any) {
    box.textContent = err?.message ?? "No se pudo cargar la información «Acerca de».";
  }
}

// #272: Per-table SQLite stats in Mis datos
async function refreshSqliteTableStats() {
  const box = document.getElementById("sqlite-table-stats") as HTMLElement | null;
  if (!box || !activeModuleId) return;
  box.replaceChildren();
  try {
    const stats = await invoke<
      Array<{
        db_name: string;
        table_name: string;
        row_count: number;
        approx_bytes: number;
        approx_pages: number;
      }>
    >("get_profile_sqlite_table_stats", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
    });
    if (stats.length === 0) {
      box.textContent = "Todavía no hay tablas SQLite creadas en este perfil.";
      return;
    }
    const tbl = document.createElement("table");
    tbl.className = "data-table";
    const thead = document.createElement("thead");
    const htr = document.createElement("tr");
    for (const h of ["Base", "Tabla", "Filas", "Páginas aprox.", "Tamaño aprox."]) {
      const th = document.createElement("th");
      th.textContent = h;
      htr.appendChild(th);
    }
    thead.appendChild(htr);
    const tbody = document.createElement("tbody");
    for (const s of stats) {
      const tr = document.createElement("tr");
      for (const val of [
        s.db_name,
        s.table_name,
        String(s.row_count),
        String(s.approx_pages),
        formatBytes(s.approx_bytes),
      ]) {
        const td = document.createElement("td");
        td.textContent = val;
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    tbl.append(thead, tbody);
    box.appendChild(tbl);
  } catch (err: any) {
    box.textContent = err?.message ?? "No se pudieron leer las estadísticas por tabla.";
  }
}

// #271: Read-Only SQLite Console in Mis datos
document.getElementById("btn-run-ro-sql")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const dbName =
    (document.getElementById("ro-sql-db") as HTMLInputElement | null)?.value.trim() || "principal";
  const sql = (document.getElementById("ro-sql-input") as HTMLTextAreaElement | null)?.value ?? "";
  const metaEl = document.getElementById("ro-sql-meta") as HTMLElement | null;
  const resEl = document.getElementById("ro-sql-result") as HTMLElement | null;
  const btnCsv = document.getElementById("btn-export-ro-sql-csv") as HTMLButtonElement | null;
  if (!metaEl || !resEl) return;
  resEl.replaceChildren();
  lastRoSqlResult = null;
  if (btnCsv) btnCsv.hidden = true;
  try {
    const res = await invoke<{
      columns: string[];
      rows: unknown[][];
      truncated: boolean;
      elapsed_ms: number;
    }>("run_profile_readonly_sql", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
      dbName,
      sql,
      maxRows: 300,
    });
    lastRoSqlResult = { columns: res.columns, rows: res.rows };
    metaEl.textContent = `${res.rows.length} fila(s) en ${res.elapsed_ms} ms${res.truncated ? " (truncado)" : ""} · Modo solo lectura`;
    if (btnCsv) btnCsv.hidden = res.columns.length === 0;
    const tbl = document.createElement("table");
    tbl.className = "data-table";
    const thead = document.createElement("thead");
    const htr = document.createElement("tr");
    for (const c of res.columns) {
      const th = document.createElement("th");
      th.textContent = c;
      htr.appendChild(th);
    }
    thead.appendChild(htr);
    const tbody = document.createElement("tbody");
    for (const row of res.rows) {
      const tr = document.createElement("tr");
      for (const cell of row) {
        const td = document.createElement("td");
        td.textContent = cell === null || cell === undefined ? "NULL" : String(cell);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    tbl.append(thead, tbody);
    resEl.appendChild(tbl);
  } catch (err: any) {
    metaEl.textContent = `Error: ${err?.message ?? String(err)}`;
  }
});

document.getElementById("btn-export-ro-sql-csv")?.addEventListener("click", () => {
  if (!lastRoSqlResult) return;
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [
    lastRoSqlResult.columns.map(esc).join(","),
    ...lastRoSqlResult.rows.map((r) => r.map(esc).join(",")),
  ];
  const blob = new Blob([`${lines.join("\n")}\n`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "consulta-sqlite.csv";
  a.click();
  URL.revokeObjectURL(url);
  showToast("success", "Resultado de consulta SQL exportado a CSV.");
});

// #275: Compare two .appbackup archives with readable Markdown diff
document.getElementById("btn-diff-backups")?.addEventListener("click", async () => {
  const passA =
    (document.getElementById("backup-passphrase") as HTMLInputElement | null)?.value || null;
  const box = document.getElementById("backup-diff-box") as HTMLElement | null;
  if (!box) return;
  try {
    const report = await invoke<{ markdown: string; file_a: string; file_b: string } | null>(
      "diff_backups_dialog",
      { passphraseA: passA, passphraseB: passA }
    );
    if (!report) return;
    box.replaceChildren();
    const head = document.createElement("div");
    head.className = "inline-actions";
    head.style.justifyContent = "space-between";
    const strong = document.createElement("strong");
    strong.textContent = `Diferencias: ${report.file_a} ↔ ${report.file_b}`;
    const btnCopy = document.createElement("button");
    btnCopy.type = "button";
    btnCopy.className = "btn btn-sm";
    btnCopy.textContent = "Copiar informe Markdown";
    btnCopy.addEventListener("click", async () => {
      await navigator.clipboard?.writeText(report.markdown).catch(() => {});
      showToast("success", "Informe de comparación copiado.");
    });
    head.append(strong, btnCopy);
    const pre = document.createElement("pre");
    pre.className = "dev-console-output";
    pre.style.maxHeight = "240px";
    pre.textContent = report.markdown;
    box.append(head, pre);
    box.hidden = false;
  } catch (err: any) {
    showToast("error", err?.message ?? String(err));
  }
});

// #283: Toggle hierarchical tree view for private files
document.getElementById("btn-private-tree-view")?.addEventListener("click", (e) => {
  privateFilesTreeMode = !privateFilesTreeMode;
  const btn = e.currentTarget as HTMLButtonElement;
  btn.setAttribute("aria-pressed", privateFilesTreeMode ? "true" : "false");
  renderPrivateFilesList();
});

// #286, #287, #288, #290: Per-app timeout, allowed vs contacted host map + probe, offline retry queue
async function refreshFase6NetPanels(modId: string) {
  const timeoutIn = document.getElementById("settings-app-timeout") as HTMLInputElement | null;
  if (timeoutIn) {
    timeoutIn.value = String(hostSettings.app_net_timeout_secs?.[modId] ?? 30);
  }

  // #288 & #290: Allowed vs contacted host map with "Probar conexión" button
  const hostMapEl = document.getElementById("settings-host-usage-map") as HTMLElement | null;
  if (hostMapEl) {
    hostMapEl.replaceChildren();
    const list = await invoke<
      Array<{
        host: string;
        source: string;
        contacted: boolean;
        request_count: number;
        last_contacted_at?: string | null;
      }>
    >("get_module_net_host_map_cmd", { moduleId: modId }).catch(() => []);
    if (list.length === 0) {
      hostMapEl.textContent = "Esta app no tiene hosts de red declarados ni aprobados.";
    } else {
      for (const entry of list) {
        const row = document.createElement("div");
        row.className = "profile-row";
        const left = document.createElement("span");
        const statusTxt = entry.contacted
          ? `Contactado (${entry.request_count} pet.)`
          : "Sin uso en esta sesión";
        left.textContent = `${entry.host} [${entry.source}] · ${statusTxt}`;
        const btnProbe = document.createElement("button");
        btnProbe.type = "button";
        btnProbe.className = "btn btn-sm";
        btnProbe.textContent = "Probar conexión";
        btnProbe.addEventListener("click", async () => {
          btnProbe.disabled = true;
          btnProbe.textContent = "Probando…";
          try {
            const res = await invoke<{
              reachable: boolean;
              message: string;
              dns_ms: number;
              connect_ms: number;
            }>("probe_host_connectivity_cmd", {
              host: entry.host,
              port: entry.source === "local" ? 80 : 443,
              allowLocal: entry.source === "local",
            });
            showToast(res.reachable ? "success" : "warning", `${entry.host}: ${res.message}`);
          } catch (e: any) {
            showToast("error", e?.message ?? String(e));
          } finally {
            btnProbe.disabled = false;
            btnProbe.textContent = "Probar conexión";
          }
        });
        row.append(left, btnProbe);
        hostMapEl.appendChild(row);
      }
    }
  }

  // #286: Cooperative offline retry queue
  const qEl = document.getElementById("settings-offline-queue") as HTMLElement | null;
  const pill = document.getElementById("offline-queue-pill") as HTMLElement | null;
  const queue = await invoke<
    Array<{ id: string; method: string; host: string; url: string; tag?: string | null; timestamp: string }>
  >("list_offline_queue_cmd", { moduleId: modId }).catch(() => []);
  if (pill) {
    pill.hidden = queue.length === 0;
    pill.textContent = `⏳ ${queue.length} pend. offline`;
  }
  if (qEl) {
    qEl.replaceChildren();
    if (queue.length === 0) {
      qEl.textContent = "No hay sincronizaciones pendientes en la cola offline.";
    } else {
      for (const item of queue) {
        const row = document.createElement("div");
        row.className = "muted";
        row.textContent = `[${item.method}] ${item.host}${item.tag ? ` (${item.tag})` : ""} · ${item.url}`;
        qEl.appendChild(row);
      }
    }
  }
}

document.getElementById("btn-save-app-timeout")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const secs = Math.max(
    5,
    Math.min(
      60,
      Number((document.getElementById("settings-app-timeout") as HTMLInputElement | null)?.value) ||
        30
    )
  );
  const nextMap = { ...(hostSettings.app_net_timeout_secs ?? {}), [activeModuleId]: secs };
  hostSettings = await invoke<GlobalSettings>("save_global_settings", {
    settings: { ...hostSettings, app_net_timeout_secs: nextMap },
  });
  showToast("success", `Timeout máximo para esta app configurado en ${secs} s.`);
});

document.getElementById("btn-clear-offline-queue")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const cleared = await invoke<number>("clear_offline_queue_cmd", { moduleId: activeModuleId });
  showToast("info", `Se vaciaron ${cleared} elemento(s) de la cola offline.`);
  await refreshFase6NetPanels(activeModuleId);
});

// Hook into settings modal opening so Fase 6 net panels refresh automatically
document.getElementById("btn-app-settings")?.addEventListener("click", () => {
  if (activeModuleId) void refreshFase6NetPanels(activeModuleId);
});

// #293: Smart Worker suspension on low battery / power-saving mode (feature-detected)
if (typeof (navigator as any).getBattery === "function") {
  void (navigator as any)
    .getBattery()
    .then((bat: any) => {
      const checkBattery = () => {
        const nextLow = Boolean(bat && !bat.charging && typeof bat.level === "number" && bat.level <= 0.2);
        if (nextLow !== lowBatteryPowerSave) {
          lowBatteryPowerSave = nextLow;
          applyHostAppearance(hostSettings);
          if (nextLow) {
            messageHistory.add(
              "info",
              "Batería baja detectada (≤ 20%): se redujo la suspensión de Workers en segundo plano a 3 min para ahorrar energía.",
              "paltaforma"
            );
            updateHistoryUi();
          }
        }
      };
      checkBattery();
      bat.addEventListener?.("levelchange", checkBattery);
      bat.addEventListener?.("chargingchange", checkBattery);
    })
    .catch(() => {});
}

// ── Fase 7 QoL UI wiring (#305, #306, #307, #321, #325, #326, #330, #331, #332, #333, #336, #341, #342) ──

// #333: Session exports history (last 10)
interface SessionExportRecord {
  label: string;
  path: string;
  folder_name?: string;
  at: string;
}
const sessionExportsHistory: SessionExportRecord[] = [];
function renderSessionExportsList() {
  const ul = document.getElementById("session-exports-list") as HTMLElement | null;
  if (!ul) return;
  ul.replaceChildren();
  if (sessionExportsHistory.length === 0) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "Todavía no exportaste archivos en esta sesión.";
    ul.appendChild(li);
    return;
  }
  for (const item of sessionExportsHistory) {
    const li = document.createElement("li");
    li.className = "profile-row";
    const span = document.createElement("span");
    span.textContent = `${item.at} · ${item.label}${item.folder_name ? ` (${item.folder_name})` : ""}`;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-sm btn-ghost";
    btn.textContent = "Mostrar en explorador";
    btn.addEventListener("click", () => {
      void invoke("reveal_in_explorer", { path: item.path }).catch((e: any) =>
        showToast("error", e?.message ?? String(e))
      );
    });
    li.append(span, btn);
    ul.appendChild(li);
  }
}

// #341: Detect OS resume from suspend (heartbeat jump > 30s or visibility restored) for silent OOM Worker retry
let lastHeartbeatAt = Date.now();
let lastResumeWakeAt = 0;
const autoRetriedCrashKeys = new Set<string>();
setInterval(() => {
  const now = Date.now();
  if (now - lastHeartbeatAt > 30_000) {
    lastResumeWakeAt = now;
    autoRetriedCrashKeys.clear();
  }
  lastHeartbeatAt = now;
}, 5000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    const now = Date.now();
    if (now - lastHeartbeatAt > 30_000) {
      lastResumeWakeAt = now;
      autoRetriedCrashKeys.clear();
    }
    lastHeartbeatAt = now;
  }
});

// #305: Draggable split divider in App Split View persisted to localStorage
(() => {
  const APP_SPLIT_KEY = "palta_app_split_ratio";
  const splitWrap = document.getElementById("app-content-split") as HTMLElement | null;
  const resizer = document.getElementById("app-split-resizer") as HTMLElement | null;
  if (!splitWrap || !resizer) return;
  const applyRatio = (ratio: number, persist: boolean) => {
    const c = Math.max(0.25, Math.min(0.75, ratio));
    splitWrap.style.setProperty("--app-split-left", `${(c * 100).toFixed(1)}%`);
    splitWrap.style.setProperty("--app-split-right", `${((1 - c) * 100).toFixed(1)}%`);
    if (persist) {
      try {
        localStorage.setItem(APP_SPLIT_KEY, c.toFixed(3));
      } catch {
        // ignore
      }
    }
  };
  try {
    const saved = Number(localStorage.getItem(APP_SPLIT_KEY));
    if (Number.isFinite(saved) && saved >= 0.25 && saved <= 0.75) applyRatio(saved, false);
  } catch {
    // ignore
  }
  resizer.addEventListener("mousedown", (ev: MouseEvent) => {
    ev.preventDefault();
    const rect = splitWrap.getBoundingClientRect();
    if (rect.width <= 0) return;
    const onMove = (m: MouseEvent) => applyRatio((m.clientX - rect.left) / rect.width, true);
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });
  resizer.addEventListener("keydown", (e: KeyboardEvent) => {
    const cur = parseFloat(splitWrap.style.getPropertyValue("--app-split-left")) / 100 || 0.5;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      applyRatio(cur - 0.05, true);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      applyRatio(cur + 0.05, true);
    }
  });
})();

// #306 & #307: Handle `.palta` or `.appbackup` file opened from OS file explorer
async function handleExternalFileOpenIntent(filePath: string) {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".palta")) {
    try {
      const [zipPath, insp] = await invoke<[string, InstallInspection]>("inspect_zip_path", {
        zipPath: filePath,
      });
      openInstallConsentModal(zipPath, insp);
    } catch (e: any) {
      showToast("error", e?.message ?? String(e));
    }
    return;
  }
  if (lower.endsWith(".appbackup")) {
    try {
      const insp = await invoke<BackupInspection>("inspect_backup_any_path", {
        backupPath: filePath,
        passphrase: null,
      });
      if (insp.module_id && modules.some((m) => m.module_id === insp.module_id)) {
        await openApp(insp.module_id, insp.profile_id || "default", false);
        await openSettingsModal("data");
        renderBackupInspectionBox(filePath, insp);
        showToast("info", `Respaldo .appbackup inspeccionado para ${activeSourceLabel(insp.module_id)}.`);
      } else {
        showToast(
          "info",
          `Respaldo .appbackup (${insp.encrypted ? "cifrado" : `app '${insp.module_id ?? "?"}'`}, integridad: ${insp.integrity_ok ? "OK ✓" : "verificar"})${insp.comment ? ` · Nota: «${insp.comment}»` : ""}.`
        );
      }
    } catch (e: any) {
      showToast("error", e?.message ?? String(e));
    }
  }
}

// #325: Export all profiles of active app into a folder
document.getElementById("btn-export-all-profiles")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const pass = (document.getElementById("backup-passphrase") as HTMLInputElement).value || null;
  const comment =
    (document.getElementById("backup-comment") as HTMLInputElement | null)?.value.trim() || null;
  const compression =
    (document.getElementById("backup-compression") as HTMLSelectElement | null)?.value || "fast";
  try {
    const res = await invoke<{ exported: number; skipped: number } | null>(
      "export_all_profiles_backups_dialog",
      {
        moduleId: activeModuleId,
        passphrase: pass,
        comment,
        compression,
      }
    );
    if (res) {
      showToast("success", `Se exportaron ${res.exported} perfil(es) de esta app.`);
      await refreshModules();
    }
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #321: Controlled merge of SQLite tables from another profile into active profile
document.getElementById("btn-merge-profiles")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const sourceProfile = (
    document.getElementById("merge-source-profile") as HTMLSelectElement | null
  )?.value;
  const dbName =
    (document.getElementById("merge-db-name") as HTMLInputElement | null)?.value.trim() ||
    "principal";
  const tablesRaw =
    (document.getElementById("merge-tables-input") as HTMLInputElement | null)?.value.trim() || "";
  if (!sourceProfile) {
    showToast("warning", "Elegí primero un perfil origen distinto al activo.");
    return;
  }
  const tables = tablesRaw
    ? tablesRaw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  try {
    const res = await invoke<{ total_inserted: number; tables: Record<string, number> }>(
      "merge_profile_tables_cmd",
      {
        moduleId: activeModuleId,
        sourceProfile,
        targetProfile: activeProfileId,
        dbName,
        tables,
      }
    );
    showToast(
      "success",
      `Fusión completada: ${res.total_inserted} registro(s) copiados desde «${sourceProfile}» hacia «${activeProfileId}».`
    );
    await refreshDataModal();
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #326: Import community Typst templates pack (.zip verified by SHA-256)
document.getElementById("btn-tpl-import-pack")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  try {
    const res = await invoke<{ imported_count: number; templates: string[] } | null>(
      "import_community_templates_pack_dialog",
      { moduleId: activeModuleId, profileId: activeProfileId }
    );
    if (res) {
      showToast(
        "success",
        `Paquete comunitario verificado: ${res.imported_count} plantilla(s) importada(s) (${res.templates.join(", ")}).`
      );
      await openTemplatesModal();
    }
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #330: Compare before/after template source against last saved version
document.getElementById("btn-tpl-compare")?.addEventListener("click", async () => {
  const box = document.getElementById("tpl-compare-box") as HTMLElement | null;
  if (!box || !activeModuleId) return;
  const name = (document.getElementById("tpl-name-input") as HTMLInputElement).value.trim();
  const draft = (document.getElementById("tpl-source-input") as HTMLTextAreaElement).value;
  if (!name) {
    showToast("warning", "Elegí una plantilla guardada para comparar.");
    return;
  }
  try {
    const saved = await invoke<string>("read_typst_template", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
      name,
    });
    box.replaceChildren();
    box.appendChild(
      renderVisualizationBlock(document, {
        type: "diff",
        before: saved,
        after: draft,
        before_label: "Última guardada",
        after_label: "Borrador en vivo",
      })
    );
    box.hidden = false;
  } catch (e: any) {
    showToast("warning", e?.message ?? "Guardá primero la plantilla para poder compararla.");
  }
});

// #331 & #332: Export & import offline Pyodide bundle (Preferences + Bootstrap modal)
document.getElementById("btn-export-pyodide-bundle")?.addEventListener("click", async () => {
  try {
    const res = await invoke<{ exported_files: number; total_bytes: number } | null>(
      "export_offline_pyodide_bundle_dialog"
    );
    if (res) {
      showToast(
        "success",
        `Bundle offline de Pyodide exportado: ${res.exported_files} archivo(s) (${formatBytes(res.total_bytes)}).`
      );
    }
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

async function runImportOfflinePyodideBundle() {
  try {
    const status = await invoke<BootstrapStatus | null>("import_offline_pyodide_bundle_dialog");
    if (!status) return;
    if (status.ready) {
      if (dlgBootstrap.open) dlgBootstrap.close();
      showToast("success", "Bundle offline de Pyodide importado y verificado por SHA-256.");
    } else {
      showToast(
        "warning",
        `Se importó parcialmente; faltan ${status.missing_artifacts.length} artefacto(s).`
      );
    }
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
}
document.getElementById("btn-import-pyodide-bundle")?.addEventListener("click", () => {
  void runImportOfflinePyodideBundle();
});
document.getElementById("btn-bootstrap-import-offline")?.addEventListener("click", () => {
  void runImportOfflinePyodideBundle();
});

// #336: Export & Import corporate trusted mirrors JSON
document.getElementById("btn-export-mirrors")?.addEventListener("click", () => {
  const payload = JSON.stringify(
    {
      format: "paltaforma-mirrors-v1",
      bootstrap_mirror_url: hostSettings.bootstrap_mirror_url ?? null,
      airgapped_registry_readonly: Boolean(hostSettings.airgapped_registry_readonly),
      trusted_mirrors: hostSettings.trusted_mirrors ?? [],
    },
    null,
    2
  );
  downloadTextFile("paltaforma-espejos.json", "application/json;charset=utf-8", payload);
  showToast("success", "Lista de espejos confiables exportada en JSON.");
});

document.getElementById("btn-import-mirrors")?.addEventListener("click", () => {
  const raw = window.prompt(
    "Pegá el contenido JSON de espejos confiables (paltaforma-espejos.json):",
    JSON.stringify({ bootstrap_mirror_url: hostSettings.bootstrap_mirror_url ?? "", trusted_mirrors: [] })
  );
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw);
    const rawMirrors = Array.isArray(parsed.trusted_mirrors) ? parsed.trusted_mirrors : [];
    // Normalize legacy object entries to URL strings matching Rust `GlobalSettings.trusted_mirrors: Vec<String>`
    const nextMirrors: string[] = rawMirrors
      .map((item: unknown) => {
        if (typeof item === "string") return item.trim();
        if (item && typeof item === "object" && "pyodide_url" in item) {
          const url = (item as { pyodide_url?: unknown }).pyodide_url;
          return typeof url === "string" ? url.trim() : "";
        }
        return "";
      })
      .filter((s: string) => s.length > 0);
    const nextUrl =
      typeof parsed.bootstrap_mirror_url === "string" && parsed.bootstrap_mirror_url.trim()
        ? parsed.bootstrap_mirror_url.trim()
        : hostSettings.bootstrap_mirror_url ?? null;
    void invoke<GlobalSettings>("save_global_settings", {
      settings: {
        ...hostSettings,
        bootstrap_mirror_url: nextUrl,
        trusted_mirrors: nextMirrors,
        airgapped_registry_readonly:
          typeof parsed.airgapped_registry_readonly === "boolean"
            ? parsed.airgapped_registry_readonly
            : hostSettings.airgapped_registry_readonly,
      },
    }).then((saved) => {
      hostSettings = saved;
      const mirrorIn = document.getElementById("pref-mirror-url") as HTMLInputElement | null;
      if (mirrorIn) mirrorIn.value = saved.bootstrap_mirror_url ?? "";
      showToast("success", `Configuración de espejos importada (${nextMirrors.length} espejo(s)).`);
    });
  } catch {
    showToast("error", "El JSON de espejos no es válido.");
  }
});

// #342: Export sanitized diagnostic ZIP (Preferences + Messages modal)
async function exportDiagnosticZipFlow() {
  try {
    const res = await invoke<{ files_included: number; total_bytes: number } | null>(
      "export_diagnostic_zip_dialog"
    );
    if (res) {
      showToast(
        "success",
        `Paquete de diagnóstico sanitizado exportado (${res.files_included} archivo(s), ${formatBytes(res.total_bytes)}).`
      );
    }
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
}
document.getElementById("btn-export-diag-zip")?.addEventListener("click", () => {
  void exportDiagnosticZipFlow();
});
document.getElementById("btn-history-diag-zip")?.addEventListener("click", () => {
  void exportDiagnosticZipFlow();
});

// ── Fase 8 QoL UI wiring (#353, #355, #357, #360, #372-#375, #379-#380, #384, #386, #389-#391, #393) ──

// #353: Quick zoom Ctrl++ / Ctrl+- / Ctrl+0 synced with font_scale (90%..125%)
// #357: Alt+Shift+1..9 jumps directly to favorite launcher apps
document.addEventListener("keydown", (e: KeyboardEvent) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    if (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "0") {
      e.preventDefault();
      const cur = Number(hostSettings.font_scale) || 100;
      const nextScale =
        e.key === "0"
          ? 100
          : e.key === "-"
            ? Math.max(90, cur - 5)
            : Math.min(125, cur + 5);
      if (nextScale !== cur) {
        hostSettings.font_scale = nextScale;
        applyHostAppearance(hostSettings);
        void invoke<GlobalSettings>("save_global_settings", {
          settings: { ...hostSettings, font_scale: nextScale },
        }).then((saved) => {
          hostSettings = saved;
        });
        showToast("info", `Escala tipográfica ajustada a ${nextScale}%.`);
      }
      return;
    }
  }
  if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && /^[1-9]$/.test(e.key)) {
    const idx = Number(e.key) - 1;
    const favId = (hostSettings.favorite_modules ?? [])[idx];
    if (favId && modules.some((m) => m.module_id === favId)) {
      e.preventDefault();
      void openApp(favId, "default", false);
    }
  }
});

// #355: Smooth horizontal scroll buttons on tabs bar
document.getElementById("btn-tabs-scroll-left")?.addEventListener("click", () => {
  elAppTabs.scrollBy({ left: -220, behavior: "smooth" });
});
document.getElementById("btn-tabs-scroll-right")?.addEventListener("click", () => {
  elAppTabs.scrollBy({ left: 220, behavior: "smooth" });
});

// #360: Right-click quick menu on "Apps" button (favorites & recent apps)
const elAppsQuickMenu = document.getElementById("apps-quick-menu") as HTMLElement | null;
function closeAppsQuickMenu() {
  if (elAppsQuickMenu) elAppsQuickMenu.hidden = true;
}
document.addEventListener("click", closeAppsQuickMenu);
elBtnHome.addEventListener("contextmenu", (ev: MouseEvent) => {
  if (!elAppsQuickMenu) return;
  ev.preventDefault();
  elAppsQuickMenu.replaceChildren();

  const favIds = hostSettings.favorite_modules ?? [];
  const recents = (hostSettings.recent_sessions ?? []).slice(0, 5);
  const addItem = (label: string, onClick: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "context-menu-item";
    b.setAttribute("role", "menuitem");
    b.textContent = label;
    b.addEventListener("click", () => {
      closeAppsQuickMenu();
      onClick();
    });
    elAppsQuickMenu.appendChild(b);
  };
  for (const id of favIds.slice(0, 5)) {
    const m = modules.find((x) => x.module_id === id);
    if (m) addItem(`★ ${m.name}`, () => void openApp(m.module_id, "default", false));
  }
  for (const r of recents) {
    const m = modules.find((x) => x.module_id === r.module_id);
    if (m) addItem(`↺ ${m.name} (${r.profile_id})`, () => void openApp(m.module_id, r.profile_id, false));
  }
  if (elAppsQuickMenu.childElementCount === 0) {
    addItem("Ir al lanzador de Apps", () => elBtnHome.click());
  }
  elAppsQuickMenu.style.left = `${Math.min(window.innerWidth - 220, ev.clientX)}px`;
  elAppsQuickMenu.style.top = `${Math.min(window.innerHeight - 200, ev.clientY)}px`;
  elAppsQuickMenu.hidden = false;
});

// #373: Export read-only / audit bundle folder (DB + CSVs + PDF summary)
document.getElementById("btn-export-audit-bundle")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  try {
    const res = await invoke<{ db_files: number; csv_files: number; pdf_generated: boolean } | null>(
      "export_audit_bundle_dialog",
      { moduleId: activeModuleId, profileId: activeProfileId }
    );
    if (res) {
      showToast(
        "success",
        `Entrega de auditoría generada: ${res.db_files} DB(s), ${res.csv_files} CSV(s)${res.pdf_generated ? " + RESUMEN-AUDITORIA.pdf" : ""}.`
      );
    }
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #375: Run PRAGMA foreign_key_check across all SQLite databases of active profile
document.getElementById("btn-fk-check-db")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  try {
    const checks = await invoke<
      Array<{ alias: string; ok: boolean; violation_count: number }>
    >("check_profile_foreign_keys_cmd", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
    });
    if (checks.length === 0) {
      showToast("info", "Este perfil todavía no tiene bases SQLite creadas.");
      return;
    }
    const bad = checks.filter((c) => !c.ok);
    if (bad.length === 0) {
      showToast("success", `Claves foráneas OK ✓ (${checks.length} base(s) verificada(s)).`);
    } else {
      const detail = bad.map((b) => `${b.alias}: ${b.violation_count} violación(es)`).join(" · ");
      showToast("warning", `Se detectaron referencias huérfanas en SQLite — ${detail}`);
    }
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #380: Toggle offline Typst quick syntax guide inside Templates Manager
document.getElementById("btn-tpl-syntax-guide")?.addEventListener("click", () => {
  const box = document.getElementById("tpl-syntax-guide-box") as HTMLElement | null;
  if (box) box.hidden = !box.hidden;
});

// #379: Refresh print preview immediately when fit-to-page-width changes
document.getElementById("preview-fit-width")?.addEventListener("change", () => {
  if (activePrintJob) void refreshPrintPreview();
});

// #386: Populate pedagogical isolation summary ("¿Qué puede ver esta app?") in Settings
function renderIsolationSummaryCard() {
  const grid = document.getElementById("settings-isolation-grid") as HTMLElement | null;
  if (!grid || !activeModuleId) return;
  const mod = getActiveModuleRecord();
  if (!mod) return;
  grid.replaceChildren();
  const netHosts = mod.granted_scopes.net?.allowed_hosts ?? [];
  const dbs = Object.keys(mod.granted_scopes.sqlite ?? {});
  const items = [
    {
      icon: "🗄",
      title: "Bases SQLite",
      body: dbs.length > 0 ? `Aisladas al perfil «${activeProfileId}» (${dbs.join(", ")})` : "Sin bases SQLite",
    },
    {
      icon: "🌐",
      title: "Acceso a red",
      body:
        netHosts.length > 0
          ? `Solo HTTPS a: ${netHosts.join(", ")}`
          : "100% local (sin salida a internet)",
    },
    {
      icon: "📂",
      title: "Archivos del SO",
      body: mod.granted_scopes.files
        ? "Solo los archivos que elijas explícitamente"
        : "Sin acceso a archivos externos",
    },
    {
      icon: "🔒",
      title: "Aislamiento",
      body: "Sin acceso a otras apps, contraseñas ni rutas absolutas del equipo",
    },
  ];
  for (const it of items) {
    const card = document.createElement("div");
    card.className = "isolation-pill";
    const strong = document.createElement("strong");
    strong.textContent = `${it.icon} ${it.title}: `;
    card.append(strong, document.createTextNode(it.body));
    grid.appendChild(card);
  }
}
document.getElementById("btn-app-settings")?.addEventListener("click", () => {
  renderIsolationSummaryCard();
});

// #390: Export Markdown privacy statement of all installed applications
document.getElementById("btn-export-privacy-statement")?.addEventListener("click", async () => {
  try {
    const saved = await invoke<boolean>("export_privacy_statement_dialog");
    if (saved) showToast("success", "Declaración de privacidad exportada en Markdown.");
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #393: Wire live search & filters inside Message History modal
for (const id of ["history-search-input", "history-level-filter", "history-source-filter"]) {
  const el = document.getElementById(id);
  el?.addEventListener("input", () => updateHistoryUi());
  el?.addEventListener("change", () => updateHistoryUi());
}

// #384: Screen reader announcements during drag-and-drop
function announceDnd(msg: string) {
  const live = document.getElementById("dnd-aria-live");
  if (live) live.textContent = msg;
}
void listen("tauri://drag-enter", () => {
  announceDnd("Archivo detectado sobre la ventana. Soltalo para procesarlo.");
});
void listen("tauri://drag-drop", () => {
  announceDnd("Archivo soltado correctamente.");
});

// #391: Detect degraded WASM / low-RAM WebView environment and advise 1-Worker mode
(() => {
  const memGb = (navigator as any).deviceMemory;
  const wasmMissing = typeof WebAssembly !== "object";
  if (wasmMissing || (typeof memGb === "number" && memGb <= 2)) {
    messageHistory.add(
      "warning",
      wasmMissing
        ? "WebAssembly no parece habilitado en este WebView; algunas apps Python pueden no iniciar."
        : `Memoria reducida detectada (${memGb} GB): te sugerimos activar 'Modo de bajo consumo (1 Worker)' en Preferencias.`,
      "paltaforma"
    );
    updateHistoryUi();
  }
})();

// ── Fase 9 QoL UI wiring (#401–#447) ──

let moduleDiskUsageMap: Record<string, number> = {};

async function refreshModulesDiskUsage() {
  try {
    moduleDiskUsageMap = await invoke<Record<string, number>>("compute_all_modules_disk_usage_cmd");
    if (!activeModuleId) renderLauncher();
  } catch {
    // ignore
  }
}

// #401: System Health 100% offline panel in Preferences
async function refreshSystemHealthPanel() {
  const panel = document.getElementById("system-health-panel");
  if (!panel) return;
  panel.replaceChildren();
  try {
    const res = await invoke<{
      overall_ok: boolean;
      checks: Array<{ id: string; label: string; status: string; detail: string }>;
    }>("check_system_health_cmd");
    for (const c of res.checks) {
      const row = document.createElement("div");
      row.className = "health-row";
      const dot = document.createElement("span");
      dot.className = `health-dot health-dot-${c.status}`;
      dot.setAttribute("aria-hidden", "true");
      const strong = document.createElement("strong");
      strong.textContent = `${c.label}:`;
      const det = document.createElement("span");
      det.className = "muted";
      det.textContent = c.detail;
      row.append(dot, strong, det);
      panel.appendChild(row);
    }
  } catch (e: any) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = e?.message ?? String(e);
    panel.appendChild(p);
  }
}
document.getElementById("btn-refresh-system-health")?.addEventListener("click", () => {
  void refreshSystemHealthPanel();
});

// #403: Export & import portable sanitized settings.json
document.getElementById("btn-export-host-settings")?.addEventListener("click", async () => {
  try {
    const ok = await invoke<boolean>("export_global_settings_dialog");
    if (ok) showToast("success", "Preferencias portables exportadas (sin rutas privadas).");
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});
document.getElementById("btn-import-host-settings")?.addEventListener("click", async () => {
  try {
    const updated = await invoke<GlobalSettings | null>("import_global_settings_dialog");
    if (!updated) return;
    hostSettings = updated;
    applyHostAppearance(hostSettings);
    setEncryptedSessionDraftsEnabled(Boolean(hostSettings.persist_encrypted_drafts));
    showToast("success", "Preferencias importadas y aplicadas.");
    openHostPrefsModal();
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #406: Open app data folder in support mode from Preferences
document.getElementById("btn-open-app-data-support")?.addEventListener("click", async () => {
  try {
    await invoke("open_app_data_folder_support_cmd", { moduleId: activeModuleId });
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #409: Ctrl+W closes active app and returns to launcher without closing the host window
window.addEventListener("keydown", (e: KeyboardEvent) => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "w") {
    if (activeModuleId && document.documentElement.dataset.kiosk !== "true") {
      e.preventDefault();
      elBtnHome.click();
      showToast("info", "Volviste al lanzador (Ctrl+W).");
    }
  }
});

// #410: Check & re-register paltaforma:// scheme association in Preferences
async function refreshSchemeHandlerStatusUi() {
  const lbl = document.getElementById("scheme-handler-status-label");
  if (!lbl) return;
  try {
    const st = await invoke<{ registered: boolean; exec_matches: boolean; detail: string }>(
      "check_deeplink_scheme_status"
    );
    lbl.textContent = `${st.registered && st.exec_matches ? "✓" : "⚠"} paltaforma:// — ${st.detail}`;
  } catch {
    lbl.textContent = "";
  }
}
document.getElementById("btn-reregister-scheme")?.addEventListener("click", async () => {
  try {
    const msg = await invoke<string>("register_deeplink_scheme");
    showToast("success", `Asociación paltaforma:// registrada: ${msg}`);
    await refreshSchemeHandlerStatusUi();
    await refreshSystemHealthPanel();
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #440: Global summary of granted permissions across all installed apps
function renderAllAppsPermissionsAudit() {
  const box = document.getElementById("all-apps-permissions-audit");
  if (!box) return;
  box.replaceChildren();
  if (modules.length === 0) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "Todavía no hay aplicaciones instaladas.";
    box.appendChild(p);
    return;
  }
  for (const mod of modules) {
    const parts: string[] = [];
    const sc = mod.granted_scopes;
    if (sc.net && ((sc.net.allowed_hosts?.length ?? 0) > 0 || sc.net.allow_user_urls)) {
      parts.push(`Red HTTPS (${sc.net.allowed_hosts?.join(", ") || "bajo demanda"})`);
    } else if (sc.net && (sc.net.allowed_local_hosts?.length ?? 0) > 0) {
      parts.push(`Red LAN (${(sc.net.allowed_local_hosts ?? []).join(", ")})`);
    } else {
      parts.push("Sin red");
    }
    if (sc.sqlite && Object.keys(sc.sqlite).length > 0) {
      parts.push(`SQLite: ${Object.keys(sc.sqlite).join(", ")}`);
    }
    if (sc.files) parts.push("Archivos");
    if (sc.folders) parts.push("Carpetas");
    if (sc.sidecar && sc.sidecar.allowed_sidecars.length > 0) {
      parts.push(`Sidecars: ${sc.sidecar.allowed_sidecars.join(", ")}`);
    }
    const row = document.createElement("div");
    row.className = "isolation-pill";
    const strong = document.createElement("strong");
    strong.textContent = `${mod.name} (v${mod.version}): `;
    row.append(strong, document.createTextNode(parts.join(" · ")));
    box.appendChild(row);
  }
}

// #442: 100% local stability telemetry panel (crashes & timeouts per app)
function renderStabilityTelemetryPanel() {
  const box = document.getElementById("stability-telemetry-list");
  if (!box) return;
  box.replaceChildren();
  const entries = Object.entries(hostSettings.stability_telemetry ?? {});
  if (entries.length === 0) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "Sin incidentes (crashes ni timeouts) registrados localmente ✓";
    box.appendChild(p);
    return;
  }
  for (const [modId, st] of entries) {
    const row = document.createElement("div");
    row.className = "isolation-pill inline-actions";
    row.style.justifyContent = "space-between";
    const info = document.createElement("span");
    const total = (st.crashes ?? 0) + (st.timeouts ?? 0);
    const tip = total >= 2 ? " · Sugerencia: abrir en Modo seguro" : "";
    info.textContent = `${activeSourceLabel(modId)} — Crashes: ${st.crashes}, Timeouts: ${st.timeouts}${tip}`;
    const btnSafe = document.createElement("button");
    btnSafe.type = "button";
    btnSafe.className = "btn btn-sm";
    btnSafe.textContent = "Abrir en modo seguro";
    btnSafe.addEventListener("click", () => {
      dlgHostPrefs.close();
      void openApp(modId, "default", true);
    });
    row.append(info, btnSafe);
    box.appendChild(row);
  }
}

// #421, #422, #437: Refresh backup history, WAL health banner, and net rate-limit statuses on Settings open
async function refreshPhase9SettingsPanels() {
  if (!activeModuleId) return;
  const modId = activeModuleId;
  const pid = activeProfileId;

  // #421: Per-profile backup history (last 10)
  const histEl = document.getElementById("backup-history-list");
  if (histEl) {
    histEl.replaceChildren();
    const list = await invoke<
      Array<{
        timestamp: string;
        action: string;
        encrypted: boolean;
        size_bytes: number;
        comment?: string | null;
        file_name: string;
      }>
    >("list_backup_history_cmd", { moduleId: modId, profileId: pid }).catch(() => []);
    if (list.length === 0) {
      const li = document.createElement("li");
      li.className = "muted";
      li.textContent = "Todavía no hay operaciones de respaldo o restauración registradas para este perfil.";
      histEl.appendChild(li);
    } else {
      for (const h of list) {
        const li = document.createElement("li");
        const actLbl = h.action === "restore" ? "Restauración" : "Respaldo";
        const enc = h.encrypted ? " 🔒" : "";
        const rel = formatRelativeTimeLocalized(h.timestamp, normalizeUiLocale(hostSettings.locale));
        li.textContent = `${actLbl}${enc} · ${h.file_name} (${formatBytes(h.size_bytes)}) · ${rel}${h.comment ? ` · «${h.comment}»` : ""}`;
        histEl.appendChild(li);
      }
    }
  }

  // #422: WAL health check
  const walBanner = document.getElementById("wal-health-banner");
  const walText = document.getElementById("wal-health-text");
  if (walBanner && walText) {
    const entries = await invoke<
      Array<{ db_name: string; wal_bytes: number; needs_checkpoint: boolean; reason: string }>
    >("check_profile_wal_health_cmd", { moduleId: modId, profileId: pid }).catch(() => []);
    const flagged = entries.filter((e) => e.needs_checkpoint);
    if (flagged.length > 0) {
      walText.textContent = `⚠ Crecimiento inusual de -wal en: ${flagged.map((f) => `${f.db_name} (${f.reason})`).join(", ")}`;
      walBanner.hidden = false;
    } else {
      walBanner.hidden = true;
    }
  }

  // #437: Remaining rate-limit quota per host
  const rlBox = document.getElementById("settings-net-ratelimit");
  if (rlBox) {
    rlBox.replaceChildren();
    const statuses = await invoke<
      Array<{ host: string; remaining: number; limit_per_min: number }>
    >("get_net_rate_limit_status_cmd", { moduleId: modId, profileId: pid }).catch(() => []);
    for (const st of statuses) {
      const p = document.createElement("div");
      p.className = "isolation-pill";
      p.textContent = `Cuota rate-limit ${st.host}: ${st.remaining} / ${st.limit_per_min} req/min disponibles`;
      rlBox.appendChild(p);
    }
  }
}
document.getElementById("btn-app-settings")?.addEventListener("click", () => {
  void refreshPhase9SettingsPanels();
});

// #422: One-click WAL checkpoint TRUNCATE
document.getElementById("btn-wal-checkpoint")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  try {
    const res = await invoke<{ checked: number }>("checkpoint_profile_wal_truncate_cmd", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
    });
    showToast("success", `Checkpoint WAL (TRUNCATE) ejecutado sobre ${res.checked} base(s).`);
    await refreshPhase9SettingsPanels();
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #423: EXPLAIN QUERY PLAN analyzer in Read-Only SQLite console
document.getElementById("btn-sql-explain")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const dbAlias = (document.getElementById("ro-sql-db") as HTMLInputElement | null)?.value.trim() || "principal";
  const sql = (document.getElementById("ro-sql-input") as HTMLTextAreaElement | null)?.value.trim() || "";
  const outBox = document.getElementById("sql-explain-output");
  if (!outBox) return;
  try {
    const plan = await invoke<{
      steps: string[];
      has_full_table_scan: boolean;
      suggestions: string[];
    }>("explain_profile_sql_plan_cmd", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
      dbAlias,
      sql,
    });
    outBox.replaceChildren();
    const hdr = document.createElement("strong");
    hdr.textContent = plan.has_full_table_scan
      ? "⚠ EXPLAIN QUERY PLAN — Escaneo completo detectado"
      : "✓ EXPLAIN QUERY PLAN — Plan eficiente";
    const ul = document.createElement("ul");
    for (const s of [...plan.steps, ...plan.suggestions]) {
      const li = document.createElement("li");
      li.textContent = s;
      ul.appendChild(li);
    }
    outBox.append(hdr, ul);
    outBox.hidden = false;
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #425: Cleanup orphaned profile directories / .db backups
document.getElementById("btn-cleanup-orphan-dbs")?.addEventListener("click", async () => {
  try {
    const rep = await invoke<{ removed_profiles: number; freed_bytes: number }>(
      "cleanup_orphan_profile_dirs_cmd"
    );
    showToast(
      "success",
      rep.removed_profiles > 0
        ? `Limpieza completada: ${rep.removed_profiles} perfil(es) huérfano(s) eliminados (${formatBytes(rep.freed_bytes)} liberados).`
        : "No se encontraron archivos ni perfiles huérfanos en modules/ ✓"
    );
    void refreshModulesDiskUsage();
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #427: Reset branding / print profile fields to defaults
document.getElementById("btn-reset-branding")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const clearIds = [
    "brand-org",
    "brand-sub",
    "brand-footer",
    "brand-logo",
    "brand-header-left",
    "brand-header-center",
    "brand-header-right",
    "brand-footer-left",
    "brand-footer-center",
    "brand-footer-right",
    "preview-watermark",
  ];
  for (const id of clearIds) {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el) el.value = "";
  }
  const ff = document.getElementById("brand-font-family") as HTMLSelectElement | null;
  if (ff) ff.value = "sans";
  const fsEl = document.getElementById("brand-font-size") as HTMLInputElement | null;
  if (fsEl) fsEl.value = "10";
  const pfs = document.getElementById("preview-font-size") as HTMLSelectElement | null;
  if (pfs) pfs.value = "10";
  const pfw = document.getElementById("preview-fit-width") as HTMLInputElement | null;
  if (pfw) pfw.checked = false;
  document.getElementById("btn-save-branding")?.click();
  showToast("info", "Membrete y estilos de impresión restablecidos a valores por defecto.");
});

// #428 & #429: Re-verify all @preview SHA-256 hashes & prune unused Typst packages
document.getElementById("btn-reverify-typst-pkgs")?.addEventListener("click", async () => {
  try {
    const res = await invoke<{ total: number; verified: number; failed: number }>(
      "reverify_all_typst_packages_cmd"
    );
    showToast(
      res.failed === 0 ? "success" : "warning",
      `Paquetes @preview verificados: ${res.verified}/${res.total} íntegros (fallidos: ${res.failed}).`
    );
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});
document.getElementById("btn-prune-typst-pkgs")?.addEventListener("click", async () => {
  try {
    const res = await invoke<{ removed_count: number; kept_count: number }>(
      "prune_unused_typst_packages_cmd"
    );
    showToast(
      "info",
      res.removed_count > 0
        ? `Se eliminaron ${res.removed_count} paquete(s) @preview sin uso (conservados: ${res.kept_count}).`
        : "Todos los paquetes @preview instalados están en uso (o no hay paquetes)."
    );
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #433: Scan broken or 0-byte private files in files/
document.getElementById("btn-scan-broken-files")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  try {
    const broken = await invoke<Array<{ key: string; size_bytes: number; reason: string }>>(
      "scan_broken_private_files_cmd",
      { moduleId: activeModuleId, profileId: activeProfileId }
    );
    if (broken.length === 0) {
      showToast("success", "No se encontraron archivos vacíos ni dañados en files/ ✓");
    } else {
      showToast(
        "warning",
        `Se detectaron ${broken.length} archivo(s) con problemas: ${broken.map((b) => `${b.key} (${b.reason})`).slice(0, 3).join("; ")}`
      );
    }
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #436: Load persistent 7-day rolling network audit log
document.getElementById("btn-load-persistent-net-audit")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  try {
    const entries = await invoke<NetAuditEntry[]>("get_persistent_net_audit_cmd", {
      moduleId: activeModuleId,
    });
    if (entries.length === 0) {
      showToast(
        "info",
        "Sin registros en el historial de 7 días (activá la opción en Preferencias para persistirlo)."
      );
      return;
    }
    lastAuditSnapshot = entries;
    renderAuditEntries(
      (document.getElementById("audit-filter-input") as HTMLInputElement | null)?.value ?? ""
    );
    showToast("info", `Mostrando ${entries.length} registro(s) de los últimos 7 días.`);
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #447: IPC host.* call profiler panel inside Python Console
function renderIpcProfiler() {
  const out = document.getElementById("ipc-profiler-output");
  if (!out) return;
  const rows = proxy.getCapabilityProfile();
  if (rows.length === 0) {
    out.textContent = "(Todavía no se registraron llamadas host.* en esta sesión.)";
    return;
  }
  const lines = [
    "CAPACIDAD                      LLAMADAS   ERRORES   PROM (ms)   MAX (ms)",
    "------------------------------------------------------------------------",
    ...rows.map((r) => {
      const name = `${r.capability}.${r.method}`.padEnd(30, " ").slice(0, 30);
      const avg = (r.total_ms / Math.max(1, r.calls)).toFixed(1).padStart(9, " ");
      const max = String(r.max_ms).padStart(8, " ");
      return `${name} ${String(r.calls).padStart(8, " ")} ${String(r.errors).padStart(9, " ")} ${avg} ${max}`;
    }),
  ];
  out.textContent = lines.join("\n");
}
document.getElementById("btn-ipc-profiler-refresh")?.addEventListener("click", renderIpcProfiler);
document.getElementById("btn-ipc-profiler-reset")?.addEventListener("click", () => {
  proxy.resetCapabilityProfile();
  renderIpcProfiler();
});
document.getElementById("ipc-profiler-details")?.addEventListener("toggle", (ev) => {
  if ((ev.target as HTMLDetailsElement).open) renderIpcProfiler();
});

// #431: Track download progress speed (MB/s) & ETA in status bar
let lastProgressSample: { at: number; fraction: number } | null = null;
void listen<{ module_id: string; fraction: number; message: string; bytes_done?: number; bytes_total?: number }>(
  "paltaforma://ui-progress",
  (ev) => {
    const p = ev.payload;
    if (typeof p.bytes_done === "number" && typeof p.bytes_total === "number" && p.bytes_total > 0) {
      const now = Date.now();
      let extra = "";
      if (lastProgressSample && now > lastProgressSample.at && p.fraction > lastProgressSample.fraction) {
        const dtSec = (now - lastProgressSample.at) / 1000;
        const deltaBytes = (p.fraction - lastProgressSample.fraction) * p.bytes_total;
        const mbps = deltaBytes / (1024 * 1024) / dtSec;
        const remBytes = Math.max(0, p.bytes_total - p.bytes_done);
        const etaSec = deltaBytes > 0 ? Math.round((remBytes / deltaBytes) * dtSec) : 0;
        extra = ` · ${mbps.toFixed(1)} MB/s · ~${etaSec}s rest.`;
      }
      lastProgressSample = p.fraction >= 1 ? null : { at: now, fraction: p.fraction };
      elStatusText.textContent = `${p.message} (${formatBytes(p.bytes_done)} / ${formatBytes(p.bytes_total)}${extra})`;
    } else if (p.fraction >= 1) {
      lastProgressSample = null;
    }
  }
);

// #432: Clarify folder_id flow when user drops a folder instead of individual files
void listen<{ paths?: string[] }>("tauri://drag-drop", (ev) => {
  const paths = ev.payload?.paths ?? [];
  if (paths.length > 0 && paths.every((p) => !/\.[a-z0-9]{1,8}$/i.test(p))) {
    showToast(
      "info",
      "Las carpetas completas no se cargan por arrastre directo: usá el selector de carpetas persistentes (folder_id) desde la aplicación o Ajustes.",
      "paltaforma"
    );
  }
});

// ── Fase 10 QoL (#451–#495): Ecosystem, Sidebar, Themes, Macros, Migration, Brandings, Trash & Telemetry ──

const CURRENT_HOST_WHATS_NEW_VERSION = "0.1.0-f10";

// #495: Lightweight action response time history (last 50 events)
interface ActionPerfSample {
  at: string;
  module_id: string;
  action: string;
  duration_ms: number;
  ok: boolean;
}
const actionPerfHistory: ActionPerfSample[] = [];

function recordActionPerfTiming(
  moduleId: string,
  action: string,
  durationMs: number,
  ok: boolean
) {
  actionPerfHistory.unshift({
    at: new Date().toLocaleTimeString("es-AR", { hour12: false }),
    module_id: moduleId,
    action,
    duration_ms: Math.max(0, Math.round(durationMs)),
    ok,
  });
  if (actionPerfHistory.length > 50) actionPerfHistory.length = 50;
}

// #451: Collapsible open-apps sidebar (1-click switcher)
function renderOpenAppsSidebar() {
  const list = document.getElementById("open-apps-sidebar-list");
  if (!list) return;
  list.replaceChildren();
  const active = proxy.getActiveInstances();
  if (active.length === 0) {
    const li = document.createElement("li");
    li.className = "muted";
    li.style.fontSize = "0.82rem";
    li.textContent = "Sin apps abiertas todavía.";
    list.appendChild(li);
    return;
  }
  for (const inst of active) {
    const mod = modules.find((m) => m.module_id === inst.moduleId);
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-sm sidebar-app-btn";
    if (inst.moduleId === activeModuleId && inst.profileId === activeProfileId) {
      btn.classList.add("is-active");
    }
    const profLabel = mod?.profiles?.[inst.profileId]?.label ?? inst.profileId;
    btn.textContent = `${mod?.name ?? inst.moduleId} · ${profLabel}`;
    btn.title = `Cambiar a ${mod?.name ?? inst.moduleId} (${profLabel})`;
    btn.addEventListener("click", () => {
      void openApp(inst.moduleId, inst.profileId, false);
    });
    li.appendChild(btn);
    list.appendChild(li);
  }
}

async function setSidebarOpen(next: boolean) {
  const sb = document.getElementById("open-apps-sidebar");
  const btn = document.getElementById("btn-toggle-sidebar");
  if (sb) sb.hidden = !next;
  if (btn) btn.setAttribute("aria-pressed", next ? "true" : "false");
  renderOpenAppsSidebar();
  try {
    hostSettings = await invoke<GlobalSettings>("save_global_settings", {
      settings: { ...hostSettings, sidebar_open: next },
    });
  } catch {
    hostSettings.sidebar_open = next;
  }
}

document.getElementById("btn-toggle-sidebar")?.addEventListener("click", () => {
  void setSidebarOpen(!hostSettings.sidebar_open);
});
document.getElementById("btn-close-sidebar")?.addEventListener("click", () => {
  void setSidebarOpen(false);
});

// #453: Export personal catalog of installed apps & versions
document.getElementById("btn-export-personal-catalog")?.addEventListener("click", async () => {
  try {
    const ok = await invoke<boolean>("export_personal_catalog_dialog");
    if (ok) showToast("success", "Catálogo personal de aplicaciones exportado (.json).");
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #454: Global mini-search across apps, profiles and known views
function renderLauncherGlobalResults(query: string) {
  const box = document.getElementById("launcher-global-results");
  if (!box) return;
  box.replaceChildren();
  const q = query.trim().toLowerCase();
  if (q.length < 2) {
    box.hidden = true;
    return;
  }
  const hits: Array<{ label: string; badge: string; onClick: () => void }> = [];
  for (const mod of modules) {
    for (const pr of Object.values(mod.profiles ?? {})) {
      const target = `${mod.name} ${pr.label} ${pr.profile_id}`.toLowerCase();
      if (target.includes(q)) {
        hits.push({
          label: `${mod.name} › Perfil ${pr.label}`,
          badge: "Perfil",
          onClick: () => void openApp(mod.module_id, pr.profile_id, false),
        });
      }
    }
    const pinnedView = hostSettings.pinned_initial_views?.[mod.module_id];
    if (pinnedView && `${mod.name} ${pinnedView}`.toLowerCase().includes(q)) {
      hits.push({
        label: `${mod.name} › Vista ${pinnedView}`,
        badge: "Vista",
        onClick: () => void openApp(mod.module_id, "default", false),
      });
    }
  }
  if (hits.length === 0) {
    box.hidden = true;
    return;
  }
  const title = document.createElement("strong");
  title.style.fontSize = "0.82rem";
  title.textContent = `Saltos directos (apps y perfiles · ${hits.length})`;
  box.appendChild(title);
  for (const h of hits.slice(0, 8)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "global-result-item";
    const lbl = document.createElement("span");
    lbl.textContent = h.label;
    const bdg = document.createElement("span");
    bdg.className = "badge";
    bdg.textContent = h.badge;
    btn.append(lbl, bdg);
    btn.addEventListener("click", h.onClick);
    box.appendChild(btn);
  }
  box.hidden = false;
}

// #455: Load & clear custom local theme.json
document.getElementById("btn-load-custom-theme")?.addEventListener("click", async () => {
  try {
    const updated = await invoke<GlobalSettings | null>("pick_and_load_custom_theme_dialog");
    if (!updated) return;
    hostSettings = updated;
    applyHostAppearance(hostSettings);
    showToast("success", "Tema corporativo local (theme.json) aplicado.");
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});
document.getElementById("btn-clear-custom-theme")?.addEventListener("click", async () => {
  try {
    hostSettings = await invoke<GlobalSettings>("clear_custom_theme_cmd");
    applyHostAppearance(hostSettings);
    showToast("info", "Tema corporativo personalizado quitado.");
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #456: User-defined local chained macros
async function runUserMacro(macro: { id: string; name: string; steps: string[] }) {
  showToast("info", `Ejecutando macro '${macro.name}' (${macro.steps.length} paso/s)…`);
  for (const rawStep of macro.steps) {
    const step = rawStep.trim().toLowerCase();
    if (!step) continue;
    if (step === "backup" && activeModuleId) {
      await invoke("run_auto_backup_now", {
        moduleId: activeModuleId,
        profileId: activeProfileId,
      }).catch(() => {});
    } else if (step === "offline") {
      document.getElementById("btn-offline-toggle")?.click();
    } else if (step === "print") {
      const last = activeModuleId
        ? lastReportJobByKey.get(`${activeModuleId}::${activeProfileId}`)
        : undefined;
      if (last) await openPrintPreviewModal(last);
      else window.print();
    } else if (step === "diag" || step === "salud") {
      openHostPrefsModal();
    } else if (step.startsWith("app:")) {
      const targetId = step.slice(4).trim();
      if (modules.some((m) => m.module_id === targetId)) {
        await openApp(targetId, "default", false);
      }
    } else if (step.startsWith("tab:") && activeModuleId) {
      const tabId = step.slice(4).trim();
      const idx = activeSchema.views.findIndex((v) => String(v.id).toLowerCase() === tabId);
      if (idx >= 0) await selectTabByIndex(idx);
    }
  }
  showToast("success", `Macro '${macro.name}' finalizada ✓`);
}

function renderMacrosList() {
  const ul = document.getElementById("macros-list");
  if (!ul) return;
  ul.replaceChildren();
  const macros = hostSettings.user_macros ?? [];
  if (macros.length === 0) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "Todavía no creaste macros. Ejemplo de pasos: backup, print o app:mi-app, tab:resumen";
    ul.appendChild(li);
    return;
  }
  for (const m of macros) {
    const li = document.createElement("li");
    li.className = "profile-row";
    const span = document.createElement("span");
    span.textContent = `${m.name} (${m.steps.join(" → ")})`;
    const acts = document.createElement("div");
    acts.className = "inline-actions";
    const btnRun = document.createElement("button");
    btnRun.type = "button";
    btnRun.className = "btn btn-sm";
    btnRun.textContent = "Ejecutar";
    btnRun.addEventListener("click", () => void runUserMacro(m));
    const btnDel = document.createElement("button");
    btnDel.type = "button";
    btnDel.className = "btn btn-sm btn-ghost";
    btnDel.textContent = "Quitar";
    btnDel.addEventListener("click", async () => {
      const nextMacros = (hostSettings.user_macros ?? []).filter((x) => x.id !== m.id);
      hostSettings = await invoke<GlobalSettings>("save_global_settings", {
        settings: { ...hostSettings, user_macros: nextMacros },
      });
      renderMacrosList();
    });
    acts.append(btnRun, btnDel);
    li.append(span, acts);
    ul.appendChild(li);
  }
}

document.getElementById("btn-add-macro")?.addEventListener("click", async () => {
  const nameIn = document.getElementById("macro-name-in") as HTMLInputElement | null;
  const stepsIn = document.getElementById("macro-steps-in") as HTMLInputElement | null;
  const name = nameIn?.value.trim() ?? "";
  const steps = (stepsIn?.value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!name || steps.length === 0) {
    showToast("warning", "Ingresá un nombre y al menos un paso separado por coma.");
    return;
  }
  const nextMacros = [
    ...(hostSettings.user_macros ?? []),
    { id: `m-${Date.now()}`, name, steps },
  ];
  hostSettings = await invoke<GlobalSettings>("save_global_settings", {
    settings: { ...hostSettings, user_macros: nextMacros },
  });
  if (nameIn) nameIn.value = "";
  if (stepsIn) stepsIn.value = "";
  renderMacrosList();
  showToast("success", `Macro '${name}' guardada y disponible en Ctrl+K.`);
});

// #457: Visual paltaforma:// deep-link builder with "Probar ahora"
function syncDeepLinkBuilderUi() {
  const appSel = document.getElementById("dl-gen-app") as HTMLSelectElement | null;
  const profIn = document.getElementById("dl-gen-profile") as HTMLInputElement | null;
  const tabIn = document.getElementById("dl-gen-tab") as HTMLInputElement | null;
  const safeChk = document.getElementById("dl-gen-safe") as HTMLInputElement | null;
  const outIn = document.getElementById("dl-gen-output") as HTMLInputElement | null;
  if (!appSel || !outIn) return;
  const modId = appSel.value || modules[0]?.module_id || "mi-app";
  const qs = new URLSearchParams();
  const prof = profIn?.value.trim();
  if (prof) qs.set("profile", prof);
  const tab = tabIn?.value.trim();
  if (tab) qs.set("tab", tab);
  if (safeChk?.checked) qs.set("safe", "1");
  const query = qs.toString();
  outIn.value = `paltaforma://open/${encodeURIComponent(modId)}${query ? `?${query}` : ""}`;
}

for (const id of ["dl-gen-app", "dl-gen-profile", "dl-gen-tab", "dl-gen-safe"]) {
  document.getElementById(id)?.addEventListener("input", syncDeepLinkBuilderUi);
  document.getElementById(id)?.addEventListener("change", syncDeepLinkBuilderUi);
}
document.getElementById("btn-dl-gen-copy")?.addEventListener("click", async () => {
  const val = (document.getElementById("dl-gen-output") as HTMLInputElement | null)?.value;
  if (!val) return;
  try {
    await navigator.clipboard.writeText(val);
    showToast("success", "Enlace paltaforma:// copiado al portapapeles.");
  } catch {
    showToast("info", val);
  }
});
document.getElementById("btn-dl-gen-test")?.addEventListener("click", async () => {
  const appSel = document.getElementById("dl-gen-app") as HTMLSelectElement | null;
  const profIn = document.getElementById("dl-gen-profile") as HTMLInputElement | null;
  const tabIn = document.getElementById("dl-gen-tab") as HTMLInputElement | null;
  const safeChk = document.getElementById("dl-gen-safe") as HTMLInputElement | null;
  const outIn = document.getElementById("dl-gen-output") as HTMLInputElement | null;
  const modId = appSel?.value;
  if (!modId) {
    showToast("warning", "Seleccioná una aplicación instalada para probar.");
    return;
  }
  dlgHostPrefs.close();
  await handleDeepLink({
    module_id: modId,
    profile_id: profIn?.value.trim() || "default",
    tab: tabIn?.value.trim() || null,
    safe_mode: Boolean(safeChk?.checked),
    action: null,
    params: {},
    tainted: false,
    raw_uri: outIn?.value || `paltaforma://open/${modId}`,
  });
});

// #471 & #472: Master PC migration bundle (.paltamaster) export & restore
document.getElementById("btn-master-export")?.addEventListener("click", async () => {
  const pass = (document.getElementById("master-migration-pass") as HTMLInputElement | null)?.value || null;
  try {
    const res = await invoke<{ file_count: number; encrypted: boolean } | null>(
      "export_master_migration_dialog",
      { passphrase: pass }
    );
    if (!res) return;
    showToast(
      "success",
      `Paquete maestro exportado (${res.file_count} archivo/s${res.encrypted ? ", cifrado" : ""}).`
    );
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});
document.getElementById("btn-master-restore")?.addEventListener("click", async () => {
  if (
    !window.confirm(
      "¿Restaurar todo paltaforma desde un paquete maestro .paltamaster? Se sobrescribirán apps, perfiles y preferencias."
    )
  ) {
    return;
  }
  const pass = (document.getElementById("master-migration-pass") as HTMLInputElement | null)?.value || null;
  try {
    const res = await invoke<{ restored_files: number; host_version?: string } | null>(
      "restore_master_migration_dialog",
      { passphrase: pass }
    );
    if (!res) return;
    const verInfo = res.host_version ? ` · versión origen ${res.host_version}` : "";
    showToast("success", `Migración restaurada (${res.restored_files} archivo/s${verInfo}). Recargando módulos…`);
    hostSettings = await invoke<GlobalSettings>("get_global_settings");
    applyHostAppearance(hostSettings);
    await refreshModules();
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #473: Monthly SQLite integrity sweep (manual & silent background)
async function runMonthlySqliteSweep(silentIfOk: boolean) {
  try {
    const rep = await invoke<{
      checked_at: string;
      checked_dbs: number;
      all_ok: boolean;
      issues: Array<{ module_id: string; profile_id: string; db: string; result: unknown }>;
    }>("run_monthly_sqlite_integrity_sweep_cmd");
    hostSettings.last_monthly_integrity_check = rep.checked_at || new Date().toISOString();
    const issueCount = Array.isArray(rep.issues) ? rep.issues.length : 0;
    const st = document.getElementById("monthly-sqlite-status");
    if (st) {
      st.textContent =
        rep.all_ok && issueCount === 0
          ? `Última verificación mensual: ${rep.checked_dbs} base(s) sanas ✓ (${new Date().toLocaleDateString("es-AR")})`
          : `⚠ Se detectaron ${issueCount} base(s) con errores de integridad.`;
    }
    if (!rep.all_ok || issueCount > 0) {
      showToast(
        "error",
        `Verificación mensual SQLite: ${issueCount} base(s) con problemas (${rep.issues[0]?.module_id}/${rep.issues[0]?.db}).`
      );
    } else if (!silentIfOk) {
      showToast("success", `Verificación mensual SQLite: ${rep.checked_dbs} base(s) verificadas sin errores ✓`);
    }
  } catch (e: any) {
    if (!silentIfOk) showToast("error", e?.message ?? String(e));
  }
}

async function maybeRunBackgroundMonthlySqliteSweep() {
  const last = hostSettings.last_monthly_integrity_check;
  const elapsedMs = last ? Date.now() - Date.parse(last) : Infinity;
  if (!Number.isFinite(elapsedMs) || elapsedMs >= 30 * 24 * 60 * 60 * 1000) {
    await runMonthlySqliteSweep(true);
  }
}

document.getElementById("btn-monthly-sqlite-sweep")?.addEventListener("click", () => {
  void runMonthlySqliteSweep(false);
});

// #475: Export documented SQLite DDL + row counts (.md)
document.getElementById("btn-export-sqlite-schema")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  try {
    const ok = await invoke<boolean>("export_sqlite_schema_doc_dialog", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
    });
    if (ok) showToast("success", "Esquema SQLite documentado (.md) exportado.");
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #476 & #478: Logo layout studio live controls & multiple saved brandings per profile
document.getElementById("brand-logo-height")?.addEventListener("input", (e) => {
  const val = (e.target as HTMLInputElement).value;
  const out = document.getElementById("brand-logo-height-out");
  if (out) out.textContent = val;
});
document.getElementById("brand-logo-align")?.addEventListener("change", () => {
  if (activePrintJob) void refreshPrintPreview();
});
document.getElementById("brand-logo-height")?.addEventListener("change", () => {
  if (activePrintJob) void refreshPrintPreview();
});

function renderNamedBrandingsSelect(pp: PrintProfile) {
  const sel = document.getElementById("brand-named-select") as HTMLSelectElement | null;
  const btnDel = document.getElementById("btn-delete-named-brand") as HTMLButtonElement | null;
  if (!sel) return;
  sel.replaceChildren();
  const defOpt = document.createElement("option");
  defOpt.value = "";
  defOpt.textContent = "Actual (predeterminado)";
  sel.appendChild(defOpt);
  for (const name of Object.keys(pp.named_brandings ?? {}).sort()) {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = name;
    sel.appendChild(opt);
  }
  if (btnDel) btnDel.hidden = true;
}

document.getElementById("brand-named-select")?.addEventListener("change", (e) => {
  const name = (e.target as HTMLSelectElement).value;
  const btnDel = document.getElementById("btn-delete-named-brand") as HTMLButtonElement | null;
  if (btnDel) btnDel.hidden = !name;
  if (!name || !activePrintProfile?.named_brandings?.[name]) return;
  const nb = activePrintProfile.named_brandings[name];
  (document.getElementById("brand-org") as HTMLInputElement).value = nb.organization ?? "";
  (document.getElementById("brand-sub") as HTMLInputElement).value = nb.subtitle ?? "";
  (document.getElementById("brand-footer") as HTMLInputElement).value = nb.footer ?? "";
  const acc = document.getElementById("brand-accent-color") as HTMLInputElement | null;
  if (acc && nb.accent_color) acc.value = nb.accent_color;
  const align = document.getElementById("brand-logo-align") as HTMLSelectElement | null;
  if (align && nb.logo_align) align.value = nb.logo_align;
  const h = document.getElementById("brand-logo-height") as HTMLInputElement | null;
  const hout = document.getElementById("brand-logo-height-out") as HTMLOutputElement | null;
  if (h && nb.logo_height_mm) {
    h.value = String(nb.logo_height_mm);
    if (hout) hout.textContent = String(nb.logo_height_mm);
  }
  if (activePrintJob) void refreshPrintPreview();
});

document.getElementById("btn-save-named-brand")?.addEventListener("click", async () => {
  if (!activeModuleId || !activePrintProfile) return;
  const name = window.prompt("Nombre para este membrete (ej.: Formal, Borrador interno, Sucursal 2):");
  if (!name?.trim()) return;
  const clean = name.trim();
  const nb = {
    organization: (document.getElementById("brand-org") as HTMLInputElement).value.trim(),
    subtitle: (document.getElementById("brand-sub") as HTMLInputElement).value.trim(),
    footer: (document.getElementById("brand-footer") as HTMLInputElement).value.trim(),
    accent_color: (document.getElementById("brand-accent-color") as HTMLInputElement | null)?.value || "#2d6a4f",
    logo_align:
      ((document.getElementById("brand-logo-align") as HTMLSelectElement | null)?.value as
        | "left"
        | "center"
        | "right") || "left",
    logo_height_mm:
      Number((document.getElementById("brand-logo-height") as HTMLInputElement | null)?.value) || 14,
  };
  const nextNamed = { ...(activePrintProfile.named_brandings ?? {}), [clean]: nb };
  activePrintProfile = { ...activePrintProfile, named_brandings: nextNamed };
  await invoke("save_print_profile", {
    moduleId: activeModuleId,
    profileId: activeProfileId,
    profile: activePrintProfile,
  });
  renderNamedBrandingsSelect(activePrintProfile);
  (document.getElementById("brand-named-select") as HTMLSelectElement).value = clean;
  const btnDel = document.getElementById("btn-delete-named-brand") as HTMLButtonElement | null;
  if (btnDel) btnDel.hidden = false;
  showToast("success", `Membrete '${clean}' guardado en este perfil.`);
});

document.getElementById("btn-delete-named-brand")?.addEventListener("click", async () => {
  if (!activeModuleId || !activePrintProfile) return;
  const sel = document.getElementById("brand-named-select") as HTMLSelectElement | null;
  const name = sel?.value;
  if (!name) return;
  const nextNamed = { ...(activePrintProfile.named_brandings ?? {}) };
  delete nextNamed[name];
  activePrintProfile = { ...activePrintProfile, named_brandings: nextNamed };
  await invoke("save_print_profile", {
    moduleId: activeModuleId,
    profileId: activeProfileId,
    profile: activePrintProfile,
  });
  renderNamedBrandingsSelect(activePrintProfile);
  showToast("info", `Membrete '${name}' eliminado.`);
});

// #479: Export currently previewed Typst page as PNG image
document.getElementById("btn-preview-export-png")?.addEventListener("click", () => {
  const img = elPreviewPagesContainer.querySelector<HTMLImageElement>(".preview-page-img");
  if (!img || !img.complete || img.naturalWidth === 0) {
    showToast("warning", "Primero generá una vista previa para exportar la página como PNG.");
    return;
  }
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, img.naturalWidth * scale);
  canvas.height = Math.max(1, img.naturalHeight * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL("image/png");
  const a = document.createElement("a");
  a.href = url;
  a.download = `${(activePrintJob?.suggested_name ?? "pagina").replace(/\.pdf$/i, "")}-p1.png`;
  a.click();
  showToast("success", "Página actual exportada como imagen PNG.");
});

// #480: Visual catalog of built-in @platform/* templates with sample data
document.getElementById("btn-tpl-catalog-preview")?.addEventListener("click", async () => {
  const sel = document.getElementById("tpl-catalog-select") as HTMLSelectElement | null;
  const tplId = sel?.value || "@platform/report:1.0";
  const previewBox = document.getElementById("tpl-live-preview");
  const errEl = document.getElementById("tpl-live-error");
  if (!previewBox) return;
  try {
    const res = await invoke<{ pages: PreviewPage[]; page_count: number; compile_ms: number }>(
      "preview_builtin_template_sample_cmd",
      { templateId: tplId }
    );
    if (errEl) errEl.hidden = true;
    const badge = document.getElementById("tpl-compile-time-badge");
    if (badge) {
      badge.textContent = `${res.compile_ms} ms (${tplId})`;
      badge.hidden = false;
    }
    const host = createSafeSvgPreviewHost(document, previewBox);
    host.renderPages(res.pages, res.page_count);
  } catch (e: any) {
    if (errEl) {
      errEl.textContent = e?.message ?? String(e);
      errEl.hidden = false;
    }
  }
});

// #484 & #485: Private files extension stats & 7-day temporary trash
async function refreshPrivateFilesStatsAndTrash(modId: string, pid: string) {
  const statsBox = document.getElementById("private-files-type-stats");
  if (statsBox) {
    statsBox.replaceChildren();
    const stats = await invoke<
      Array<{ extension: string; count: number; total_bytes: number }>
    >("get_private_files_type_stats_cmd", { moduleId: modId, profileId: pid }).catch(() => []);
    for (const s of stats.slice(0, 8)) {
      const pill = document.createElement("span");
      pill.className = "badge";
      pill.textContent = `${s.extension}: ${s.count} (${formatBytes(s.total_bytes)})`;
      statsBox.appendChild(pill);
    }
  }
  const trashUl = document.getElementById("private-trash-list");
  if (trashUl) {
    trashUl.replaceChildren();
    const trash = await invoke<
      Array<{ trash_id: string; original_key: string; size_bytes: number; deleted_at: string }>
    >("list_private_trash_cmd", { moduleId: modId, profileId: pid }).catch(() => []);
    if (trash.length === 0) {
      const li = document.createElement("li");
      li.className = "muted";
      li.textContent = "La papelera temporal está vacía.";
      trashUl.appendChild(li);
    } else {
      for (const item of trash) {
        const li = document.createElement("li");
        li.className = "profile-row";
        const span = document.createElement("span");
        span.textContent = `${item.original_key} · ${formatBytes(item.size_bytes)} · borrado ${new Date(item.deleted_at).toLocaleDateString("es-AR")}`;
        const btnRest = document.createElement("button");
        btnRest.type = "button";
        btnRest.className = "btn btn-sm btn-primary";
        btnRest.textContent = "Restaurar";
        btnRest.addEventListener("click", async () => {
          try {
            const key = await invoke<string>("restore_private_file_from_trash_cmd", {
              moduleId: modId,
              profileId: pid,
              trashId: item.trash_id,
            });
            showToast("success", `Archivo '${key}' restaurado desde la papelera.`);
            await refreshDataModal();
          } catch (e: any) {
            showToast("error", e?.message ?? String(e));
          }
        });
        li.append(span, btnRest);
        trashUl.appendChild(li);
      }
    }
  }
}

// #486 & #487: Multiple signed registry.json subscriptions & update checker
function renderRegistrySubscriptionsList() {
  const ul = document.getElementById("registry-subs-list");
  if (!ul) return;
  ul.replaceChildren();
  const subs = hostSettings.registry_subscriptions ?? [];
  if (subs.length === 0) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "Sin catálogos firmados suscriptos todavía.";
    ul.appendChild(li);
    return;
  }
  subs.forEach((s, idx) => {
    const li = document.createElement("li");
    li.className = "profile-row";
    const span = document.createElement("span");
    span.textContent = `${s.label} — ${s.url} (clave ${s.pubkey.slice(0, 12)}…)`;
    const btnRem = document.createElement("button");
    btnRem.type = "button";
    btnRem.className = "btn btn-sm btn-ghost";
    btnRem.textContent = "Quitar";
    btnRem.addEventListener("click", async () => {
      const next = (hostSettings.registry_subscriptions ?? []).filter((_, i) => i !== idx);
      hostSettings = await invoke<GlobalSettings>("save_global_settings", {
        settings: { ...hostSettings, registry_subscriptions: next },
      });
      renderRegistrySubscriptionsList();
    });
    li.append(span, btnRem);
    ul.appendChild(li);
  });
}

document.getElementById("btn-add-reg-sub")?.addEventListener("click", async () => {
  const label = (document.getElementById("sub-label-in") as HTMLInputElement | null)?.value.trim() ?? "";
  const url = (document.getElementById("sub-url-in") as HTMLInputElement | null)?.value.trim() ?? "";
  const pubkey = (document.getElementById("sub-pubkey-in") as HTMLInputElement | null)?.value.trim() ?? "";
  if (!label || !url.startsWith("https://") || !pubkey) {
    showToast("warning", "Completá nombre, URL https://.../registry.json y clave pública minisign.");
    return;
  }
  const next = [...(hostSettings.registry_subscriptions ?? []), { label, url, pubkey }];
  hostSettings = await invoke<GlobalSettings>("save_global_settings", {
    settings: { ...hostSettings, registry_subscriptions: next },
  });
  (document.getElementById("sub-label-in") as HTMLInputElement).value = "";
  (document.getElementById("sub-url-in") as HTMLInputElement).value = "";
  (document.getElementById("sub-pubkey-in") as HTMLInputElement).value = "";
  renderRegistrySubscriptionsList();
  showToast("success", `Catálogo '${label}' agregado.`);
});

document.getElementById("btn-check-reg-updates")?.addEventListener("click", async () => {
  const box = document.getElementById("reg-updates-box");
  if (!box) return;
  try {
    const updates = await invoke<
      Array<{
        registry_label: string;
        module_id: string;
        name: string;
        installed_version: string;
        available_version: string;
        download_url: string;
      }>
    >("check_subscribed_registries_updates_cmd");
    box.replaceChildren();
    if (updates.length === 0) {
      box.textContent = "Todas tus aplicaciones están al día según los catálogos firmados configurados ✓";
    } else {
      for (const u of updates) {
        const row = document.createElement("div");
        row.className = "profile-row";
        row.textContent = `${u.name} (${u.module_id}): v${u.installed_version} → v${u.available_version} [${u.registry_label}]`;
        box.appendChild(row);
      }
    }
    box.hidden = false;
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

// #489: Visual corporate proxy assistant
document.getElementById("btn-run-proxy-assistant")?.addEventListener("click", async () => {
  const box = document.getElementById("proxy-assistant-box");
  if (!box) return;
  try {
    const diag = await invoke<{
      offline_mode: boolean;
      https_proxy_configured: boolean;
      https_proxy_reachable?: boolean | null;
      https_proxy_warning?: string | null;
      dns_ok: boolean;
      dns_latency_ms?: number | null;
      https_latency_ms?: number | null;
      audit_entries: number;
    }>("get_network_diagnostics");
    box.replaceChildren();
    const dnsDetail = diag.dns_ok
      ? `DNS OK${typeof diag.dns_latency_ms === "number" ? ` (${diag.dns_latency_ms} ms)` : ""}${typeof diag.https_latency_ms === "number" ? ` · TCP 443: ${diag.https_latency_ms} ms` : ""}`
      : "DNS inaccesible";
    const lines = [
      `Estado general: ${diag.offline_mode ? "Modo sin conexión" : "En línea ✓"}`,
      `Proxy corporativo detectado: ${diag.https_proxy_configured ? "Sí" : "No"}`,
      diag.https_proxy_configured
        ? diag.https_proxy_reachable === false
          ? `Recomendación: ${diag.https_proxy_warning ?? "El proxy configurado no responde. Verificá tu VPN o activá el modo Sin conexión."}`
          : "Recomendación: Proxy alcanzable. paltaforma usa los certificados raíz del SO (rustls-platform-verifier) automáticamente."
        : "Recomendación: Conexión directa. Si trabajás en red cerrada, configurá un espejo Pyodide o importá un bundle offline.",
      `Detalle: ${dnsDetail} · Registros auditados: ${diag.audit_entries}`,
    ];
    for (const ln of lines) {
      const p = document.createElement("div");
      p.textContent = ln;
      box.appendChild(p);
    }
  } catch (e: any) {
    box.textContent = `No se pudo diagnosticar el proxy: ${e?.message ?? String(e)}`;
  }
});

// #490, #493, #494, #495: Render Fase 10 panels inside Host Preferences
function renderFase10PrefsPanels() {
  renderMacrosList();
  renderRegistrySubscriptionsList();

  // #457 populate deep-link app select
  const dlAppSel = document.getElementById("dl-gen-app") as HTMLSelectElement | null;
  if (dlAppSel) {
    dlAppSel.replaceChildren();
    for (const m of modules) {
      const opt = document.createElement("option");
      opt.value = m.module_id;
      opt.textContent = `${m.name} (${m.module_id})`;
      dlAppSel.appendChild(opt);
    }
    syncDeepLinkBuilderUi();
  }

  // #473 monthly integrity status
  const st = document.getElementById("monthly-sqlite-status");
  if (st) {
    st.textContent = hostSettings.last_monthly_integrity_check
      ? `Última verificación mensual: ${new Date(hostSettings.last_monthly_integrity_check).toLocaleString("es-AR")}`
      : "Aún no se ejecutó una verificación mensual completa.";
  }

  // #490 Local privacy report (100% offline)
  const privBox = document.getElementById("local-privacy-report-box");
  if (privBox) {
    privBox.replaceChildren();
    const withNet = modules.filter((m) => Boolean(m.granted_scopes.net)).length;
    const withSidecar = modules.filter(
      (m) => (m.granted_scopes.sidecar?.allowed_sidecars?.length ?? 0) > 0
    ).length;
    const totalLaunches = Object.values(hostSettings.launch_counts ?? {}).reduce((a, b) => a + b, 0);
    const items = [
      `Apps instaladas: ${modules.length} (${modules.length - withNet} 100% sin red, ${withNet} con red acotada, ${withSidecar} con sidecar).`,
      `Inicios registrados localmente: ${totalLaunches} · Telemetría enviada afuera: 0 bytes.`,
      `Auto-respaldo: ${hostSettings.auto_backup_dir ? "Configurado ✓" : "Sin carpeta automática"} (retención GFS: ${hostSettings.auto_backup_retention ?? 5} copias).`,
      `Modo privacidad estricta: ${hostSettings.strict_privacy_confirm ? "Activado" : "Estándar"} · Auditoría red 7d: ${hostSettings.persist_net_audit_7d ? "Activa" : "Solo sesión"}.`,
    ];
    for (const txt of items) {
      const d = document.createElement("div");
      d.textContent = `• ${txt}`;
      privBox.appendChild(d);
    }
  }

  // #493 Automatic sidecars health check on opening Preferences
  const scHealthBox = document.getElementById("sidecars-health-list");
  if (scHealthBox) {
    scHealthBox.replaceChildren();
    void invoke<
      Array<{ name: string; exists: boolean; sha256_ok: boolean; detail: string }>
    >("check_registered_sidecars_health_cmd")
      .then((rows) => {
        if (rows.length === 0) return;
        for (const r of rows) {
          const d = document.createElement("div");
          d.className = r.exists && r.sha256_ok ? "muted" : "warning-box";
          d.textContent = `${r.exists && r.sha256_ok ? "✓" : "⚠"} Sidecar '${r.name}': ${r.detail}`;
          scHealthBox.appendChild(d);
        }
      })
      .catch(() => {});
  }

  // #494 Keyboard Focus Debugger checkbox state
  const focusDbg = document.getElementById("pref-focus-debugger") as HTMLInputElement | null;
  if (focusDbg) {
    focusDbg.checked = document.documentElement.dataset.focusDebug === "true";
  }

  // #495 Action response time history (last 50 events)
  const perfBox = document.getElementById("action-perf-history-box");
  if (perfBox) {
    perfBox.replaceChildren();
    if (actionPerfHistory.length === 0) {
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = "Todavía no se ejecutaron acciones en esta sesión.";
      perfBox.appendChild(p);
    } else {
      const avg = Math.round(
        actionPerfHistory.reduce((acc, x) => acc + x.duration_ms, 0) / actionPerfHistory.length
      );
      const summary = document.createElement("strong");
      summary.textContent = `Últimos ${actionPerfHistory.length} evento(s) · Promedio: ${avg} ms`;
      perfBox.appendChild(summary);
      for (const ev of actionPerfHistory.slice(0, 15)) {
        const row = document.createElement("div");
        row.className = "muted";
        row.style.fontSize = "0.82rem";
        row.textContent = `[${ev.at}] ${ev.module_id}.${ev.action} — ${ev.duration_ms} ms ${ev.ok ? "✓" : "✗"}`;
        perfBox.appendChild(row);
      }
    }
  }
}

// #494: Live toggle for Keyboard Focus Debugger
document.getElementById("pref-focus-debugger")?.addEventListener("change", (e) => {
  const enabled = (e.target as HTMLInputElement).checked;
  document.documentElement.dataset.focusDebug = enabled ? "true" : "false";
});

// #452: What's New dialog after host upgrade
async function maybeShowWhatsNewDialog() {
  if (hostSettings.last_seen_host_version === CURRENT_HOST_WHATS_NEW_VERSION) return;
  const dlg = document.getElementById("whats-new-dialog") as HTMLDialogElement | null;
  const verEl = document.getElementById("whats-new-version");
  const listEl = document.getElementById("whats-new-list");
  if (!dlg || !listEl) return;
  const isFirstInstall = !hostSettings.last_seen_host_version;
  hostSettings = await invoke<GlobalSettings>("save_global_settings", {
    settings: { ...hostSettings, last_seen_host_version: CURRENT_HOST_WHATS_NEW_VERSION },
  }).catch(() => hostSettings);
  if (isFirstInstall) return;
  if (verEl) verEl.textContent = `Actualizaste a paltaforma ${CURRENT_HOST_WHATS_NEW_VERSION}`;
  listEl.replaceChildren();
  const notes = [
    "Barra lateral colapsable para cambiar entre apps abiertas en 1 clic.",
    "Vistas declarativas Kanban, Calendario mensual, Firma táctil y Presentación de diapositivas Markdown.",
    "Migración completa de equipo (.paltamaster), papelera temporal de 7 días y verificación mensual SQLite.",
    "Suscripciones a múltiples catálogos firmados con minisign y modo portátil USB.",
  ];
  for (const n of notes) {
    const li = document.createElement("li");
    li.textContent = n;
    listEl.appendChild(li);
  }
  dlg.showModal();
}

// #492: First-run 3-step onboarding wizard
let onboardingBackupDir: string | null = null;
function openOnboardingWizard() {
  const dlg = document.getElementById("onboarding-dialog") as HTMLDialogElement | null;
  if (!dlg || dlg.open) return;
  (document.getElementById("onboard-theme") as HTMLSelectElement).value = hostSettings.theme;
  (document.getElementById("onboard-density") as HTMLSelectElement).value = hostSettings.density;
  dlg.showModal();
}

document.getElementById("btn-onboard-pick-backup")?.addEventListener("click", async () => {
  try {
    const dir = await invoke<string | null>("pick_auto_backup_dir");
    if (dir) {
      onboardingBackupDir = dir;
      const lbl = document.getElementById("onboard-backup-label");
      if (lbl) lbl.textContent = "Carpeta configurada ✓";
    }
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});
document.getElementById("btn-onboard-skip")?.addEventListener("click", async () => {
  const dlg = document.getElementById("onboarding-dialog") as HTMLDialogElement | null;
  dlg?.close();
  hostSettings = await invoke<GlobalSettings>("save_global_settings", {
    settings: {
      ...hostSettings,
      onboarding_completed: true,
      last_seen_host_version: CURRENT_HOST_WHATS_NEW_VERSION,
    },
  }).catch(() => hostSettings);
});
document.getElementById("btn-onboard-finish")?.addEventListener("click", async () => {
  const dlg = document.getElementById("onboarding-dialog") as HTMLDialogElement | null;
  const theme = (document.getElementById("onboard-theme") as HTMLSelectElement).value as GlobalSettings["theme"];
  const density = (document.getElementById("onboard-density") as HTMLSelectElement).value as GlobalSettings["density"];
  hostSettings = await invoke<GlobalSettings>("save_global_settings", {
    settings: {
      ...hostSettings,
      theme,
      density,
      auto_backup_dir: onboardingBackupDir ?? hostSettings.auto_backup_dir,
      onboarding_completed: true,
      last_seen_host_version: CURRENT_HOST_WHATS_NEW_VERSION,
    },
  }).catch(() => hostSettings);
  applyHostAppearance(hostSettings);
  dlg?.close();
  showToast("success", "¡Listo! Tu entorno paltaforma quedó configurado.");
});
