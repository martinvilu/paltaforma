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
  renderDeclarativeForm,
  renderSearchableMarkdown,
  renderSortableTable,
  renderVisualizationBlock,
  type PickedFilePayload,
} from "./declarative";
import { createMessageHistory, renderHistoryList } from "./history";
import { createSafeSvgPreviewHost, type PreviewPage, type PreviewZoom } from "./print-preview";
import { bindCommandPalette, type PaletteCommand } from "./command-palette";
import { mountSandboxedIframe } from "./sandbox-iframe";
import { evaluatePasswordStrength } from "./password-strength";
import type { CsvPreviewData } from "./controls/inputs";

interface ProfileRecord {
  profile_id: string;
  label: string;
  created_at: string;
  color?: string | null;
  last_backup_at?: string | null;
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
  theme: "system" | "light" | "dark";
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
  schema_versions: Record<string, number>;
  db_files: string[];
  file_count: number;
  total_bytes: number;
  matches_module: boolean;
}

interface DbBackupEntry {
  file_name: string;
  db_alias: string;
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
  };
}

interface ParsedDeepLink {
  module_id: string;
  profile_id: string;
  action?: string | null;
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
  bytes: number;
  error_code: string | null;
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
const elProfileColorDot = document.getElementById("profile-color-dot") as HTMLElement;
const elProfileSelect = document.getElementById("profile-select") as HTMLSelectElement;
const elBtnProfiles = document.getElementById("btn-profiles") as HTMLButtonElement;
const elPrivacyBadge = document.getElementById("privacy-badge") as HTMLElement;
const elSafeModeBadge = document.getElementById("safe-mode-badge") as HTMLElement;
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
};
let selectedCategory = "ALL";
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
  if (s.theme === "light" || s.theme === "dark") {
    root.setAttribute("data-theme", s.theme);
  } else {
    root.removeAttribute("data-theme");
  }
  root.setAttribute("data-density", s.density === "compact" ? "compact" : "comfortable");
  const scale = Math.min(125, Math.max(90, Number(s.font_scale) || 100));
  root.style.fontSize = `${scale}%`;
  updateOfflineToggleUi(Boolean(s.offline_mode));
  proxy.updateConfig({
    idleSuspendMs: Math.max(1, s.idle_suspend_minutes || 15) * 60 * 1000,
    maxWarmWorkers: Math.max(1, s.max_warm_workers || 3),
  });
}

function updateOfflineToggleUi(offline: boolean) {
  elBtnOfflineToggle.setAttribute("aria-pressed", offline ? "true" : "false");
  elBtnOfflineToggle.textContent = offline ? "Sin conexión" : "En línea";
  elBtnOfflineToggle.classList.toggle("btn-offline-active", offline);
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
      if (!m.icon || moduleIconUrls.has(m.module_id)) return;
      try {
        const buf = await invoke<ArrayBuffer>("read_module_icon", { moduleId: m.module_id });
        const blobUrl = URL.createObjectURL(new Blob([buf], { type: "image/png" }));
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

function activeSourceLabel(moduleId?: string | null): string {
  const target = moduleId ?? activeModuleId;
  if (!target) return "paltaforma";
  return modules.find((m) => m.module_id === target)?.name ?? target;
}

function updateHistoryUi() {
  const msgCount = messageHistory.count();
  const pyCount = devConsoleEntries.length;
  elBtnHistory.textContent =
    pyCount > 0
      ? `Mensajes (${msgCount}) · Py (${pyCount})`
      : `Mensajes y consola (${msgCount})`;
  if (dlgHistory.open) {
    renderHistoryList(document, elHistoryContainer, messageHistory.list());
    renderDevConsoleOutput();
  }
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
  messageHistory.add(level, message, source ?? activeSourceLabel());
  updateHistoryUi();

  // Fase 1 #39: Detect missing auth_profile credential errors and offer direct jump to Credentials
  let effectiveAction = action;
  if (
    !effectiveAction &&
    activeModuleId &&
    /credencial|auth_profile|llavero/i.test(message) &&
    /falta|configurar|no existe/i.test(message)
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

  const div = document.createElement("div");
  div.className = `toast toast-${level}`;
  if (effectiveAction) {
    div.classList.add("toast-row");
    const span = document.createElement("span");
    span.textContent = message;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-sm";
    btn.textContent = effectiveAction.label;
    btn.addEventListener("click", () => {
      effectiveAction!.onClick();
      div.remove();
    });
    div.append(span, btn);
  } else {
    div.textContent = message;
  }
  // Fase 1 #42: aria-live="assertive" strictly for critical errors; polite for info/success/warning
  const targetHost = level === "error" ? elToastContainerUrgent : elToastContainer;
  targetHost.appendChild(div);
  setTimeout(() => div.remove(), effectiveAction ? 7500 : 4500);
}

const proxy = createWorkerProxyManager({
  bridge: {
    invokeCapability: (request) =>
      invoke<CapabilityResponse>("capability_call", { request }),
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
  },
  createWorker: () =>
    new Worker(new URL("./worker/pyodide-worker.ts", import.meta.url), {
      type: "module",
    }),
  runtimeBaseUrl: resolveRuntimeBaseUrl(),
  onUnresponsive: (moduleId, profileId) => {
    if (activeModuleId === moduleId && activeProfileId === profileId) {
      const msg = "La aplicación no respondió al heartbeat (15 s).";
      elRecoveryText.textContent = msg;
      elRecoveryBanner.hidden = false;
      messageHistory.add("warning", msg, activeSourceLabel(moduleId));
      updateHistoryUi();
    }
  },
  onResponsive: (moduleId, profileId) => {
    if (activeModuleId === moduleId && activeProfileId === profileId) {
      elRecoveryBanner.hidden = true;
    }
  },
  onWorkerCrash: (moduleId, profileId, reason) => {
    if (activeModuleId === moduleId && activeProfileId === profileId) {
      elRecoveryText.textContent = reason;
      elRecoveryBanner.hidden = false;
      messageHistory.add("error", reason, activeSourceLabel(moduleId));
      updateHistoryUi();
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
  onApproveUserHost: async (moduleId, host) => {
    const modName = activeSourceLabel(moduleId);
    const txt = document.getElementById("net-approve-text") as HTMLElement;
    const note = document.getElementById("net-approve-note") as HTMLElement;
    txt.textContent = `La aplicación «${modName}» quiere conectarse por HTTPS al dominio «${host}».`;
    note.textContent =
      "Protocolo: HTTPS (puerto 443, anti-SSRF activo). Si aprobás este dominio, podrás revocarlo en cualquier momento desde Ajustes → Dominios aprobados.";
    dlgNetApprove.returnValue = "";
    dlgNetApprove.showModal();
    const approved = await new Promise<boolean>((resolve) => {
      dlgNetApprove.addEventListener(
        "close",
        () => resolve(dlgNetApprove.returnValue === "approve"),
        { once: true }
      );
    });
    if (!approved) return false;
    try {
      await invoke("approve_net_host", { moduleId, host });
      await refreshModules();
      showToast("success", `Dominio '${host}' aprobado para ${modName}.`);
      return true;
    } catch (e: any) {
      showToast("error", e?.message ?? String(e));
      return false;
    }
  },
  onPythonConsole: (moduleId, _profileId, stream, text) => {
    appendPythonConsoleLine(moduleId, stream, text);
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
  if (!mod || mod.supports_profiles === false) {
    elProfileSelect.hidden = true;
    elBtnProfiles.hidden = true;
    elProfileColorDot.hidden = true;
    return;
  }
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
  elProfileSelect.hidden = false;
  elBtnProfiles.hidden = false;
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

function renderLauncher() {
  closeLauncherContextMenu();
  renderRecentSessions();
  renderCategoryChips();

  const q = elSearch.value.trim().toLowerCase();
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
      if (selectedCategory !== "ALL" && (m.category?.trim() ?? "") !== selectedCategory) {
        return false;
      }
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.summary.toLowerCase().includes(q) ||
        (m.category ?? "").toLowerCase().includes(q) ||
        m.keywords.some((k) => k.toLowerCase().includes(q))
      );
    })
    .sort((a, b) => {
      const ia = favOrder.indexOf(a.module_id);
      const ib = favOrder.indexOf(b.module_id);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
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

    const summary = document.createElement("p");
    summary.className = "muted";
    summary.textContent = mod.summary;

    // Fase 1 #4: Version & relative last-opened footer
    const foot = document.createElement("div");
    foot.className = "card-footer-meta";
    const verEl = document.createElement("span");
    verEl.textContent = `v${mod.version}`;
    const lastEl = document.createElement("span");
    lastEl.textContent = formatRelativeTimeEsAr(recentByMod.get(mod.module_id));
    foot.append(verEl, lastEl);

    const btnOpen = document.createElement("button");
    btnOpen.type = "button";
    btnOpen.className = "btn btn-primary";
    btnOpen.textContent = "Abrir";
    btnOpen.addEventListener("click", () => openApp(mod.module_id, "default", false));

    card.append(head, badgesRow, summary, foot, btnOpen);
    elLauncherGrid.appendChild(card);
  }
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
    await proxy.openModule(moduleId, profileId, safeMode);
    activeModuleId = moduleId;
    activeProfileId = profileId;

    // #2 Record recent (app, profile) session
    try {
      hostSettings = await invoke<GlobalSettings>("record_recent_session", {
        moduleId,
        profileId,
      });
    } catch {
      // non-fatal
    }

    const meta = proxy.getInstanceMeta(moduleId, profileId);
    const isIframeMode = meta?.ui_mode === "sandboxed_iframe" && Boolean(meta.iframe_entry);

    elLauncherView.hidden = true;
    elAppView.hidden = false;
    elBtnInstallZip.hidden = true;
    elBtnRegistry.hidden = true;
    elBtnSettings.hidden = false;
    elBtnPrintSettings.hidden = !mod.granted_scopes.typst?.enabled;
    elBtnTemplates.hidden = !mod.granted_scopes.typst?.enabled;
    elRecoveryBanner.hidden = true;
    elSafeModeBadge.hidden = !safeMode;
    elTaintBanner.hidden = !meta?.tainted;
    elBrandIcon.src = moduleIconUrls.get(moduleId) ?? "/icon.png";
    elActiveTitle.textContent = mod.name;
    renderProfileSelector();
    checkBackupReminder(mod, profileId);
    refreshStatusIdleText();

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
      });
      currentViewCleanup = async () => frameHandle.cleanup();
    } else {
      activeSchema = await proxy.getUiSchema(moduleId, profileId);
      renderAppTabs();
      if (activeSchema.views.length > 0) {
        // QoL #84: Restore last active tab when returning or resuming a suspended Worker
        const savedTabId = lastTabByInstance.get(`${moduleId}::${profileId}`);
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
  activeSchema.views.forEach((view, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn tab-btn";
    btn.textContent = String(view.title ?? view.id);
    if (idx < 9) btn.title = `Atajo: Alt+${idx + 1}`;
    btn.setAttribute("aria-selected", idx === 0 ? "true" : "false");
    btn.addEventListener("click", async () => {
      await selectTabByIndex(idx);
    });
    elAppTabs.appendChild(btn);
  });
  syncTabDraftIndicators();
}

async function selectTabByIndex(idx: number) {
  const view = activeSchema.views[idx];
  if (!view) return;
  Array.from(elAppTabs.children).forEach((el, i) => {
    el.setAttribute("aria-selected", i === idx ? "true" : "false");
  });
  await renderView(view);
}

// Fase 1 #43: Show indeterminate status progress bar automatically if an action takes > 400 ms
async function executeAction(modId: string, action: string, payload: unknown): Promise<any> {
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
    return await proxy.runAction(modId, action, payload, activeProfileId);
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
      const res = await executeAction(modId, view.data_action, { page: tablePage });
      if (res?.type === "table") {
        const tbl = renderSortableTable(
          document,
          String(view.title ?? "Tabla"),
          res.columns ?? [],
          res.rows ?? [],
          {
            storageKey: `${modId}:${view.id}`,
            rowActions: res.row_actions ?? view.row_actions,
            onRowAction: async (actName, rowPayload) => {
              try {
                const actRes = await executeAction(modId, actName, rowPayload);
                await handleActionResponse(actRes);
              } catch (err: any) {
                showToast("error", err?.message ?? String(err));
              }
            },
          }
        );
        elAppContent.appendChild(tbl);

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
    view.type === "progress_list" ||
    view.type === "timeline"
  ) {
    try {
      const block = view.data_action ? await executeAction(modId, view.data_action, {}) : view;
      if (block) {
        elAppContent.appendChild(
          renderVisualizationBlock(document, block, {
            storageKey: `${modId}:${view.id}`,
            onRowAction: async (actName, rowPayload) => {
              try {
                const actRes = await executeAction(modId, actName, rowPayload);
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
    elAppContent.appendChild(renderSearchableMarkdown(document, String(content)));
    restoreScroll();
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

  const pp = await invoke<PrintProfile>("get_print_profile", {
    moduleId: activeModuleId,
    profileId: activeProfileId,
  });
  activePrintProfile = pp;

  (document.getElementById("brand-org") as HTMLInputElement).value = pp.organization ?? "";
  (document.getElementById("brand-sub") as HTMLInputElement).value = pp.subtitle ?? "";
  (document.getElementById("brand-footer") as HTMLInputElement).value = pp.footer ?? "";
  (document.getElementById("brand-logo") as HTMLInputElement).value = pp.logo_slot ?? "";
  (document.getElementById("preview-paper") as HTMLSelectElement).value = pp.paper || "a4";
  // Fase 1 #28: Restore last PDF standard & preset remembered for this profile
  (document.getElementById("preview-standard") as HTMLSelectElement).value = pp.pdf_standard || "1.7";
  (document.getElementById("preview-watermark") as HTMLSelectElement).value = pp.watermark ?? "";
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

async function refreshPrintPreview() {
  if (!activeModuleId || !activePrintJob) return;
  const paper = (document.getElementById("preview-paper") as HTMLSelectElement).value;
  const pdfStandard = (document.getElementById("preview-standard") as HTMLSelectElement).value;
  const watermark = (document.getElementById("preview-watermark") as HTMLSelectElement).value || null;
  const includeBranding = (document.getElementById("preview-branding") as HTMLInputElement).checked;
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
  };
  activePrintJob.totalPages = data.page_count;
  previewRenderer.renderPages(data.pages, data.page_count);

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
  if (res.type === "notification") {
    showToast(res.level ?? "info", String(res.message ?? ""));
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
    ].includes(res.type)
  ) {
    outputSlot.replaceChildren(renderVisualizationBlock(document, res));
    if (res.notice) {
      showToast("success", String(res.notice));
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
  for (const p of profs) {
    const li = document.createElement("li");
    li.className = "profile-row";

    const info = document.createElement("span");
    info.className = "inline-actions";
    const dot = document.createElement("span");
    dot.className = "profile-dot";
    dot.style.backgroundColor = p.color || "#2d6a4f";
    const lblText = document.createElement("span");
    lblText.textContent =
      p.profile_id === activeProfileId
        ? `${p.label} (${p.profile_id}) — Activo`
        : `${p.label} (${p.profile_id})`;
    info.append(dot, lblText);

    const actions = document.createElement("div");
    actions.className = "inline-actions";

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
  elProfileSelect.hidden = true;
  elProfileColorDot.hidden = true;
  elBtnProfiles.hidden = true;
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
    await openApp(activeModuleId, nextProfile, false);
  }
});

elBtnProfiles.addEventListener("click", () => {
  renderProfilesModal();
  dlgProfiles.showModal();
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

document.getElementById("btn-profile-duplicate")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const labelInput = document.getElementById("new-profile-label") as HTMLInputElement;
  const idInput = document.getElementById("new-profile-id") as HTMLInputElement;
  const dstLabel = labelInput.value.trim() || `Copia de ${activeProfileId}`;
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
    });
    labelInput.value = "";
    idInput.value = "";
    hostSettings = await invoke<GlobalSettings>("get_global_settings");
  applyHostAppearance(hostSettings);
  await refreshModules();
    renderProfilesModal();
    showToast("success", `Perfil duplicado como '${dstLabel}'.`);
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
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
  if (!pr) return;
  (document.getElementById("preview-paper") as HTMLSelectElement).value = pr.paper;
  (document.getElementById("preview-standard") as HTMLSelectElement).value = pr.pdf_standard;
  (document.getElementById("preview-branding") as HTMLInputElement).checked = pr.include_branding;
  (document.getElementById("preview-watermark") as HTMLSelectElement).value = pr.watermark ?? "";
  if (activePrintJob) void refreshPrintPreview();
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
  const watermark = (document.getElementById("preview-watermark") as HTMLSelectElement).value || null;
  const includeBranding = (document.getElementById("preview-branding") as HTMLInputElement).checked;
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
      },
    });
    showToast(
      "success",
      res.mode === "os_spooler"
        ? "Documento enviado a la cola de impresión del sistema."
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
  const watermark = (document.getElementById("preview-watermark") as HTMLSelectElement).value || null;
  const includeBranding = (document.getElementById("preview-branding") as HTMLInputElement).checked;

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
  const profile: PrintProfile = {
    organization: (document.getElementById("brand-org") as HTMLInputElement).value.trim(),
    subtitle: (document.getElementById("brand-sub") as HTMLInputElement).value.trim(),
    footer: (document.getElementById("brand-footer") as HTMLInputElement).value.trim(),
    paper: (document.getElementById("preview-paper") as HTMLSelectElement).value,
    logo_slot:
      (document.getElementById("brand-logo") as HTMLInputElement).value.trim() || null,
    include_branding: (document.getElementById("preview-branding") as HTMLInputElement).checked,
    watermark: (document.getElementById("preview-watermark") as HTMLSelectElement).value || null,
    pdf_standard: (document.getElementById("preview-standard") as HTMLSelectElement).value,
    last_preset: chosenPreset,
    presets: existingPresets,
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

const activateSettingsTab = bindDialogTabs(
  [
    document.getElementById("tab-settings-config") as HTMLButtonElement,
    document.getElementById("tab-settings-data") as HTMLButtonElement,
  ],
  [
    document.getElementById("panel-settings-config") as HTMLElement,
    document.getElementById("panel-settings-data") as HTMLElement,
  ],
  (idx) => {
    if (idx === 1) {
      void refreshDataModal();
    }
  }
);

const activateLogTab = bindDialogTabs(
  [
    document.getElementById("tab-log-messages") as HTMLButtonElement,
    document.getElementById("tab-log-console") as HTMLButtonElement,
  ],
  [
    document.getElementById("panel-log-messages") as HTMLElement,
    document.getElementById("panel-log-console") as HTMLElement,
  ],
  (idx) => {
    if (idx === 0) {
      renderHistoryList(document, elHistoryContainer, messageHistory.list());
    } else {
      renderDevConsoleOutput();
    }
  }
);

function openMessagesConsoleModal(initialTab: "messages" | "console" = "messages") {
  renderHistoryList(document, elHistoryContainer, messageHistory.list());
  renderDevConsoleOutput();
  activateLogTab(initialTab === "console" ? 1 : 0);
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
  const sumEl = document.getElementById("install-summary") as HTMLElement;
  sumEl.replaceChildren();
  const p = document.createElement("p");
  p.textContent = `${insp.name} (${insp.module_id}) v${insp.version} — ${insp.summary}`;
  sumEl.appendChild(p);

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

// Fase 1 #31 & #32: Filterable & sortable private files list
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
  const filtered = lastPrivateFilesSnapshot.filter(
    (pf) => !filterVal || pf.key.toLowerCase().includes(filterVal)
  );
  filtered.sort((a, b) => {
    if (sortMode === "size") return b.size_bytes - a.size_bytes;
    if (sortMode === "date") return (b.modified_at || "").localeCompare(a.modified_at || "");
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

  for (const pf of filtered) {
    const li = document.createElement("li");
    li.className = "profile-row";
    const txt = document.createElement("span");
    const modDate = pf.modified_at
      ? new Date(pf.modified_at).toLocaleString("es-AR", {
          day: "2-digit",
          month: "2-digit",
          year: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        })
      : "";
    txt.textContent = modDate
      ? `${pf.key} · ${formatBytes(pf.size_bytes)} · ${modDate}`
      : `${pf.key} · ${formatBytes(pf.size_bytes)}`;
    const acts = document.createElement("div");
    acts.className = "inline-actions";
    const btnExp = document.createElement("button");
    btnExp.type = "button";
    btnExp.className = "btn btn-sm";
    btnExp.textContent = "Guardar copia";
    btnExp.addEventListener("click", async () => {
      try {
        await invoke("export_private_file_dialog", {
          moduleId: modId,
          profileId: pid,
          key: pf.key,
        });
      } catch (e: any) {
        showToast("error", e?.message ?? String(e));
      }
    });
    const btnDel = document.createElement("button");
    btnDel.type = "button";
    btnDel.className = "btn btn-sm btn-danger";
    btnDel.textContent = "Borrar";
    btnDel.addEventListener("click", async () => {
      if (!window.confirm(`¿Borrar el archivo privado '${pf.key}'?`)) return;
      await invoke("delete_private_file", { moduleId: modId, profileId: pid, key: pf.key });
      showToast("info", `Archivo privado '${pf.key}' eliminado.`);
      await refreshDataModal();
    });
    acts.append(btnExp, btnDel);
    li.append(txt, acts);
    pfList.appendChild(li);
  }
}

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

  // #48 Auto-backup dir label
  const autoLbl = document.getElementById("auto-backup-dir-label") as HTMLElement;
  autoLbl.textContent = hostSettings.auto_backup_dir
    ? `Carpeta configurada: ${hostSettings.auto_backup_dir} (rotación de últimos 4 respaldos)`
    : "Sin carpeta automática configurada.";

  // #49 Pre-migration DB backups
  const dbList = document.getElementById("db-backups-list") as HTMLElement;
  dbList.replaceChildren();
  if (dbBackups.length === 0) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "Todavía no hay respaldos automáticos pre-migración en este perfil.";
    dbList.appendChild(li);
  } else {
    for (const b of dbBackups) {
      const li = document.createElement("li");
      li.className = "profile-row";
      const txt = document.createElement("span");
      txt.textContent = `${b.file_name} · ${formatBytes(b.size_bytes)}`;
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

  // #63 + Fase 1 #31 & #32: Filterable/sortable private files explorer
  lastPrivateFilesSnapshot = privFiles;
  renderPrivateFilesList();
}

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
    `Bases SQLite: ${insp.db_files.join(", ") || "ninguna"} · Archivos totales: ${insp.file_count}`,
    `Integridad SHA-256: ${insp.integrity_ok ? "Verificada ✓" : "DAÑADO ⚠"} · Compatible: ${insp.matches_module ? "Sí ✓" : "No corresponde a esta app ⚠"}`,
  ];
  for (const l of lines) {
    const p = document.createElement("div");
    p.textContent = l;
    box.appendChild(p);
  }

  if (insp.integrity_ok && insp.matches_module) {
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
        });
        box.hidden = true;
        pendingBackupInspectPath = null;
        await refreshModules();
        showToast("success", `Respaldo restaurado en el perfil '${res.profile_id}'.`);
        dlgSettings.close();
        await openApp(modId, res.profile_id, false);
      } catch (e: any) {
        showToast("error", e?.message ?? String(e));
      }
    });

    box.append(newProfLbl, newNameIn, btnConfirm);
  }
}

document.getElementById("btn-inspect-backup")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const pass = (document.getElementById("backup-passphrase") as HTMLInputElement).value || null;
  try {
    const res = await invoke<[string, BackupInspection] | null>("pick_and_inspect_backup", {
      moduleId: activeModuleId,
      passphrase: pass,
    });
    if (!res) return;
    renderBackupInspectionBox(res[0], res[1]);
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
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
    const st = item.error_code
      ? `ERROR ${item.error_code}`
      : `HTTP ${item.status ?? "?"}${item.from_cache ? " (caché)" : ""}`;
    li.textContent = `[${item.profile_id}] ${item.method} ${item.host} → ${st} (${item.bytes} B)`;
    ul.appendChild(li);
  }
  auditBox.appendChild(ul);
}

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
  out.textContent = "Verificando...";
  try {
    const diag = await invoke<{
      offline_mode: boolean;
      https_proxy_configured: boolean;
      dns_ok: boolean;
      audit_entries: number;
    }>("get_network_diagnostics");
    out.textContent = `Offline: ${diag.offline_mode ? "Sí" : "No"} · DNS: ${diag.dns_ok ? "OK ✓" : "Inaccesible"} · HTTPS_PROXY: ${diag.https_proxy_configured ? "Activo" : "No configurado"}`;
  } catch (e: any) {
    out.textContent = e?.message ?? String(e);
  }
});

async function openSettingsModal(initialTab: "config" | "data" = "config") {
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
      li.append(txt, btn);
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

  // #73 Keychain auth_profiles with configured/unconfigured status check
  const authSection = document.getElementById("settings-auth-section") as HTMLElement;
  const authContainer = document.getElementById("settings-auth-profiles") as HTMLElement;
  authContainer.replaceChildren();
  const authProfiles = mod?.granted_scopes.net?.auth_profiles ?? {};
  const authEntries = Object.entries(authProfiles);
  if (authEntries.length > 0) {
    authSection.hidden = false;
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
      statusBadge.textContent = statusMap[name] ? "Configurada ✓" : "Sin configurar";
      lbl.textContent = `${cfg.label ?? name} (${cfg.host} · ${cfg.header})`;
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
      row.append(lbl, statusBadge, inp, btnSave, btnTest, btnDel);
      authContainer.appendChild(row);
    }
  } else {
    authSection.hidden = true;
  }

  // #74 Network activity audit log with filter
  lastAuditSnapshot = await invoke<NetAuditEntry[]>("get_network_audit", {
    moduleId: modId,
  });
  const filterEl = document.getElementById("audit-filter-input") as HTMLInputElement;
  filterEl.value = "";
  renderAuditEntries("");

  activateSettingsTab(initialTab === "data" ? 1 : 0);
  if (initialTab === "data") {
    await refreshDataModal();
  }
  if (!dlgSettings.open) dlgSettings.showModal();
}

elBtnSettings.addEventListener("click", () => {
  void openSettingsModal("config");
});

document.getElementById("btn-create-backup")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const passEl = document.getElementById("backup-passphrase") as HTMLInputElement;
  const confirmEl = document.getElementById("backup-passphrase-confirm") as HTMLInputElement;
  const passphrase = passEl.value || null;
  if (passphrase && passphrase !== confirmEl.value) {
    showToast("error", "Las contraseñas de cifrado no coinciden. Revisalas antes de guardar.");
    return;
  }
  try {
    const res = await invoke("create_backup_dialog", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
      passphrase,
    });
    passEl.value = "";
    confirmEl.value = "";
    syncBackupStrengthMeter();
    if (res) {
      await refreshModules();
      elBackupReminderBanner.hidden = true;
      showToast(
        "success",
        passphrase
          ? "Copia cifrada .appbackup guardada."
          : "Copia .appbackup guardada."
      );
    }
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

document.getElementById("btn-uninstall-keep")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const id = activeModuleId;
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
  const uri = `paltaforma://open/${activeModuleId}/${activeProfileId}`;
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

// --- Phase 3: Command Palette (Ctrl+K / Cmd+K), Template Manager, Deep Links & Shortcuts ---

const commandPalette = bindCommandPalette(
  document,
  dlgPalette,
  elPaletteInput,
  elPaletteList,
  (): PaletteCommand[] => {
    const cmds: PaletteCommand[] = [];
    for (const mod of modules) {
      cmds.push({
        id: `open:${mod.module_id}`,
        label: `Abrir ${mod.name}`,
        category: "App",
        keywords: [mod.module_id, mod.category ?? "", ...mod.keywords],
        // Fase 1 #7: Shift+Enter launches app directly in Safe Mode
        secondaryHint: "Shift+Enter: modo seguro",
        run: () => openApp(mod.module_id, "default", false),
        runSecondary: () => openApp(mod.module_id, "default", true),
      });
    }
    if (activeModuleId) {
      const mod = getActiveModuleRecord();
      activeSchema.views.forEach((view, idx) => {
        cmds.push({
          id: `view:${view.id}`,
          label: `Ir a vista: ${view.title ?? view.id}`,
          category: "Vista",
          shortcut: idx < 9 ? `Alt+${idx + 1}` : undefined,
          run: () => selectTabByIndex(idx),
        });
      });
      if (mod?.profiles) {
        for (const p of Object.values(mod.profiles)) {
          cmds.push({
            id: `prof:${p.profile_id}`,
            label: `Cambiar al perfil: ${p.label}`,
            category: "Perfil",
            secondaryHint: "Shift+Enter: modo seguro",
            run: () => openApp(mod.module_id, p.profile_id, false),
            runSecondary: () => openApp(mod.module_id, p.profile_id, true),
          });
        }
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
    cmds.push(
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
        id: "act:home",
        label: "Volver al lanzador de aplicaciones",
        category: "Host",
        shortcut: "Alt+Home",
        run: () => elBtnHome.click(),
      }
    );
    return cmds;
  }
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
window.addEventListener("keydown", (e: KeyboardEvent) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    commandPalette.open();
    return;
  }
  // #92 Ctrl+R reloads active local development folder without repackaging .palta
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r" && activeModuleId && devDirByModule.has(activeModuleId)) {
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
  // #82 Active instances monitor with manual "Suspender ahora"
  const instList = document.getElementById("active-instances-list") as HTMLElement;
  instList.replaceChildren();
  const detailed = proxy.getDetailedInstances();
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
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm btn-danger";
      btn.textContent = "Quitar";
      btn.addEventListener("click", async () => {
        await invoke("delete_sidecar_entry", { name: sc.name });
        showToast("info", `Sidecar '${sc.name}' quitado.`);
        await renderHostPrefsDynamicPanels();
      });
      li.append(txt, btn);
      sidecarsEl.appendChild(li);
    }
  }
}

function openHostPrefsModal() {
  (document.getElementById("pref-theme") as HTMLSelectElement).value = hostSettings.theme;
  (document.getElementById("pref-density") as HTMLSelectElement).value = hostSettings.density;
  const scaleIn = document.getElementById("pref-font-scale") as HTMLInputElement;
  const scaleOut = document.getElementById("pref-font-scale-out") as HTMLOutputElement;
  scaleIn.value = String(hostSettings.font_scale);
  scaleOut.textContent = `${hostSettings.font_scale}%`;
  (document.getElementById("pref-minimize-tray") as HTMLInputElement).checked = Boolean(
    hostSettings.minimize_to_tray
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
  void renderHostPrefsDynamicPanels();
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
  } catch (e: any) {
    out.textContent = e?.message ?? String(e);
  }
});

document.getElementById("pref-font-scale")?.addEventListener("input", (e) => {
  const val = (e.target as HTMLInputElement).value;
  const out = document.getElementById("pref-font-scale-out");
  if (out) out.textContent = `${val}%`;
});
document.getElementById("btn-save-host-prefs")?.addEventListener("click", async () => {
  const mirrorRaw = (document.getElementById("pref-mirror-url") as HTMLInputElement).value.trim();
  const next: GlobalSettings = {
    ...hostSettings,
    theme: (document.getElementById("pref-theme") as HTMLSelectElement).value as GlobalSettings["theme"],
    density: (document.getElementById("pref-density") as HTMLSelectElement).value as GlobalSettings["density"],
    font_scale: Number((document.getElementById("pref-font-scale") as HTMLInputElement).value) || 100,
    minimize_to_tray: (document.getElementById("pref-minimize-tray") as HTMLInputElement).checked,
    idle_suspend_minutes:
      Number((document.getElementById("pref-idle-minutes") as HTMLInputElement).value) || 15,
    max_warm_workers:
      Number((document.getElementById("pref-max-workers") as HTMLInputElement).value) || 3,
    prewarm_worker: (document.getElementById("pref-prewarm") as HTMLInputElement).checked,
    backup_reminder_days: Math.max(
      0,
      Number((document.getElementById("pref-backup-days") as HTMLInputElement).value) || 0
    ),
    bootstrap_mirror_url: mirrorRaw || null,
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

async function renderLiveTemplateDraftPreview() {
  if (!activeModuleId) return;
  const src = (document.getElementById("tpl-source-input") as HTMLTextAreaElement).value;
  if (!src.trim()) {
    tplDraftPreviewRenderer.clear();
    elTplLiveError.hidden = true;
    return;
  }
  // Fase 1 #30: Non-flicker compiling state on live template draft preview
  elTplLivePreview.classList.add("is-compiling");
  try {
    const res = await invoke<{ page_count: number; pages: PreviewPage[] }>("preview_typst_draft", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
      source: src,
    });
    elTplLiveError.hidden = true;
    tplDraftPreviewRenderer.renderPages(res.pages, res.page_count);
  } catch (e: any) {
    elTplLiveError.textContent = e?.message ?? String(e);
    elTplLiveError.hidden = false;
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
    const dest = await invoke<string>("create_desktop_shortcut", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
    });
    showToast("success", `Acceso directo creado en ${dest}.`);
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
  await openApp(dl.module_id, dl.profile_id, false);
  if (dl.tainted) {
    await proxy.setInstanceTainted(dl.module_id, true, dl.profile_id);
    elTaintText.textContent = `Sesión abierta desde enlace externo (${dl.raw_uri}): escritura y sidecars bloqueados hasta confirmar.`;
    elTaintBanner.hidden = false;
  }
  if (dl.action) {
    // QoL #18: Preview paltaforma:// link & parameters before executing action
    const detailsEl = document.getElementById("deeplink-confirm-details") as HTMLElement;
    detailsEl.replaceChildren();
    const rows = [
      `Aplicación: ${activeSourceLabel(dl.module_id)} (${dl.module_id})`,
      `Perfil: ${dl.profile_id}`,
      `Acción solicitada: ${dl.action}`,
      `Parámetros: ${Object.keys(dl.params).length > 0 ? JSON.stringify(dl.params) : "(ninguno)"}`,
    ];
    for (const r of rows) {
      const div = document.createElement("div");
      div.textContent = r;
      detailsEl.appendChild(div);
    }
    dlgDeepLinkConfirm.returnValue = "";
    dlgDeepLinkConfirm.showModal();
    const confirmed = await new Promise<boolean>((resolve) => {
      dlgDeepLinkConfirm.addEventListener(
        "close",
        () => resolve(dlgDeepLinkConfirm.returnValue === "confirm"),
        { once: true }
      );
    });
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
  }
}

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
  // QoL #67 + Fase 1 #33: Toast with short folder name and "Mostrar en el explorador"
  await listen<{ module_id?: string; label: string; path: string; folder_name?: string }>(
    "paltaforma://file-exported",
    (e) => {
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

    // Fase 1 #34: If user dropped directly over a targeted file-picker, feed handles straight to it
    if (hoveredDropTarget) {
      const target = hoveredDropTarget;
      target.el.classList.remove("is-drop-target");
      hoveredDropTarget = null;
      try {
        const rawFiles = (await proxy.registerDroppedFilesOnly(
          activeModuleId,
          paths,
          activeProfileId
        )) as PickedFilePayload[];
        if (rawFiles.length > 0) {
          target.applyFiles(rawFiles);
          showToast("success", `${rawFiles.length} archivo(s) asignado(s) al campo.`);
        }
      } catch (err: any) {
        showToast("error", err?.message ?? "No se pudieron cargar los archivos en el campo.");
      }
      return;
    }

    try {
      const res = await proxy.handleFileDrop(activeModuleId, paths, activeProfileId);
      await handleActionResponse(res);
    } catch (err: any) {
      showToast("error", err?.message ?? "No se pudieron abrir los archivos arrastrados.");
    }
  });
  await listen("paltaforma://open-palette", () => {
    commandPalette.open();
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
  // Fase 1 #10: Confirm before exiting when background tasks or bootstrap are in flight
  await listen("paltaforma://confirm-exit", () => {
    if (dlgConfirmExit.open) return;
    dlgConfirmExit.returnValue = "";
    dlgConfirmExit.showModal();
    dlgConfirmExit.addEventListener(
      "close",
      () => {
        if (dlgConfirmExit.returnValue === "exit") {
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
  await refreshModules();
  const bs = await invoke<BootstrapStatus>("bootstrap_status");
  if (!bs.ready) {
    openBootstrapModal(bs);
  } else {
    if (hostSettings.prewarm_worker) {
      proxy.prewarmIdleWorker();
    }
    const pendingDl = await invoke<ParsedDeepLink | null>("take_pending_deeplink");
    if (pendingDl) {
      await handleDeepLink(pendingDl);
    }
  }
}

void initShell();
