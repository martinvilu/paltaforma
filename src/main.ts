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
  renderDeclarativeForm,
  renderSafeMarkdown,
  renderSortableTable,
  renderVisualizationBlock,
  type PickedFilePayload,
} from "./declarative";
import { createMessageHistory, renderHistoryList } from "./history";
import { createSafeSvgPreviewHost, type PreviewPage } from "./print-preview";
import { bindCommandPalette, type PaletteCommand } from "./command-palette";
import { mountSandboxedIframe } from "./sandbox-iframe";

interface ProfileRecord {
  profile_id: string;
  label: string;
  created_at: string;
}

interface AuthProfileConfig {
  host: string;
  header: string;
  scheme?: string;
  label?: string;
}

interface InstalledModule {
  module_id: string;
  name: string;
  summary: string;
  category?: string;
  keywords: string[];
  version: string;
  entry: string;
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

interface PrintProfile {
  organization: string;
  subtitle: string;
  footer: string;
  paper: string;
  logo_slot: string | null;
  include_branding: boolean;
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
const elSearch = document.getElementById("launcher-search") as HTMLInputElement;
const elActiveTitle = document.getElementById("active-app-title") as HTMLElement;
const elProfileSelect = document.getElementById("profile-select") as HTMLSelectElement;
const elBtnProfiles = document.getElementById("btn-profiles") as HTMLButtonElement;
const elPrivacyBadge = document.getElementById("privacy-badge") as HTMLElement;
const elSafeModeBadge = document.getElementById("safe-mode-badge") as HTMLElement;
const elBtnHome = document.getElementById("btn-home") as HTMLButtonElement;
const elBtnPalette = document.getElementById("btn-palette") as HTMLButtonElement;
const elBtnHistory = document.getElementById("btn-history") as HTMLButtonElement;
const elBtnInstallZip = document.getElementById("btn-install-zip") as HTMLButtonElement;
const elBtnTemplates = document.getElementById("btn-templates") as HTMLButtonElement;
const elBtnPrintSettings = document.getElementById("btn-print-settings") as HTMLButtonElement;
const elBtnMyData = document.getElementById("btn-my-data") as HTMLButtonElement;
const elBtnSettings = document.getElementById("btn-app-settings") as HTMLButtonElement;
const elTaintBanner = document.getElementById("taint-banner") as HTMLElement;
const elTaintText = document.getElementById("taint-text") as HTMLElement;
const elAppTabs = document.getElementById("app-tabs") as HTMLElement;
const elAppContent = document.getElementById("app-content") as HTMLElement;
const elProgressFooter = document.getElementById("progress-bar") as HTMLElement;
const elProgressMeter = document.getElementById("progress-meter") as HTMLProgressElement;
const elProgressLabel = document.getElementById("progress-label") as HTMLElement;
const elBtnCancelTask = document.getElementById("btn-cancel-task") as HTMLButtonElement;
const elToastContainer = document.getElementById("toast-container") as HTMLElement;
const elRecoveryBanner = document.getElementById("recovery-banner") as HTMLElement;
const elRecoveryText = document.getElementById("recovery-text") as HTMLElement;

const dlgBootstrap = document.getElementById("bootstrap-dialog") as HTMLDialogElement;
const dlgInstall = document.getElementById("install-dialog") as HTMLDialogElement;
const dlgProfiles = document.getElementById("profiles-dialog") as HTMLDialogElement;
const dlgPrintPreview = document.getElementById("print-preview-dialog") as HTMLDialogElement;
const dlgData = document.getElementById("data-dialog") as HTMLDialogElement;
const dlgSettings = document.getElementById("settings-dialog") as HTMLDialogElement;
const dlgHistory = document.getElementById("history-dialog") as HTMLDialogElement;
const dlgPalette = document.getElementById("command-palette-dialog") as HTMLDialogElement;
const dlgTemplates = document.getElementById("templates-dialog") as HTMLDialogElement;
const elPaletteInput = document.getElementById("palette-input") as HTMLInputElement;
const elPaletteList = document.getElementById("palette-list") as HTMLElement;
const elHistoryContainer = document.getElementById("history-container") as HTMLElement;
const elPreviewPagesContainer = document.getElementById("preview-pages-container") as HTMLElement;

const previewRenderer = createSafeSvgPreviewHost(document, elPreviewPagesContainer);
const messageHistory = createMessageHistory();

let modules: InstalledModule[] = [];
let activeModuleId: string | null = null;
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
  elBtnHistory.textContent = `Mensajes (${messageHistory.count()})`;
  if (dlgHistory.open) {
    renderHistoryList(document, elHistoryContainer, messageHistory.list());
  }
}

function showProgress(fraction: number, message: string) {
  elProgressFooter.hidden = false;
  elProgressMeter.value = Math.min(1, Math.max(0, fraction));
  elProgressLabel.textContent = message;
}

function hideProgress() {
  elProgressFooter.hidden = true;
  elProgressMeter.value = 0;
  elProgressLabel.textContent = "";
}

function showToast(level: string, message: string, source?: string) {
  messageHistory.add(level, message, source ?? activeSourceLabel());
  updateHistoryUi();

  const div = document.createElement("div");
  div.className = `toast toast-${level}`;
  div.textContent = message;
  elToastContainer.appendChild(div);
  setTimeout(() => div.remove(), 4500);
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
});

async function refreshModules() {
  modules = await invoke<InstalledModule[]>("list_modules");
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
  elProfileSelect.hidden = false;
  elBtnProfiles.hidden = false;
}

function renderLauncher() {
  const q = elSearch.value.trim().toLowerCase();
  const activeInstances = proxy.getActiveInstances();
  elLauncherGrid.replaceChildren();

  const filtered = modules.filter((m) => {
    if (!q) return true;
    return (
      m.name.toLowerCase().includes(q) ||
      m.summary.toLowerCase().includes(q) ||
      (m.category ?? "").toLowerCase().includes(q) ||
      m.keywords.some((k) => k.toLowerCase().includes(q))
    );
  });

  if (filtered.length === 0) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent =
      modules.length === 0
        ? "Todavía no instalaste ninguna aplicación. Usá 'Instalar paquete (.palta)' para empezar."
        : "No hay aplicaciones que coincidan con tu búsqueda.";
    elLauncherGrid.appendChild(p);
    return;
  }

  for (const mod of filtered) {
    const card = document.createElement("article");
    card.className = "card";

    const h = document.createElement("h2");
    h.className = "card-title";
    h.textContent = mod.name;

    const running = activeInstances.filter((i) => i.moduleId === mod.module_id);
    const status = document.createElement("span");
    status.className = "badge";
    status.textContent =
      running.length > 0
        ? `Activa (${running.map((r) => r.profileId).join(", ")})`
        : "Cerrada";

    const summary = document.createElement("p");
    summary.className = "muted";
    summary.textContent = mod.summary;

    const btnOpen = document.createElement("button");
    btnOpen.type = "button";
    btnOpen.className = "btn btn-primary";
    btnOpen.textContent = "Abrir";
    btnOpen.addEventListener("click", () => openApp(mod.module_id, "default", false));

    card.append(h, status, summary, btnOpen);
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

    const meta = proxy.getInstanceMeta(moduleId, profileId);
    const isIframeMode = meta?.ui_mode === "sandboxed_iframe" && Boolean(meta.iframe_entry);

    elLauncherView.hidden = true;
    elAppView.hidden = false;
    elBtnMyData.hidden = false;
    elBtnSettings.hidden = false;
    elBtnPrintSettings.hidden = !mod.granted_scopes.typst?.enabled;
    elBtnTemplates.hidden = !mod.granted_scopes.typst?.enabled;
    elRecoveryBanner.hidden = true;
    elSafeModeBadge.hidden = !safeMode;
    elTaintBanner.hidden = !meta?.tainted;
    elActiveTitle.textContent = mod.name;
    renderProfileSelector();

    const netHosts = mod.granted_scopes.net?.allowed_hosts.length ?? 0;
    const localHosts = mod.granted_scopes.net?.allowed_local_hosts?.length ?? 0;
    elPrivacyBadge.textContent =
      netHosts > 0 || localHosts > 0
        ? `Red: ${netHosts} HTTPS${localHosts > 0 ? ` · ${localHosts} LAN` : ""}`
        : "Solo local";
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
        await renderView(activeSchema.views[0]);
      }
    }
  } catch (err: any) {
    showToast("error", `No se pudo abrir ${mod.name}: ${err?.message ?? err}`, mod.name);
  } finally {
    hideProgress();
  }
}

function renderAppTabs() {
  elAppTabs.replaceChildren();
  activeSchema.views.forEach((view, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn tab-btn";
    btn.textContent = String(view.title ?? view.id);
    btn.setAttribute("aria-selected", idx === 0 ? "true" : "false");
    btn.addEventListener("click", async () => {
      for (const sibling of Array.from(elAppTabs.children)) {
        sibling.setAttribute("aria-selected", "false");
      }
      btn.setAttribute("aria-selected", "true");
      await renderView(view);
    });
    elAppTabs.appendChild(btn);
  });
}

async function executeAction(modId: string, action: string, payload: unknown): Promise<any> {
  try {
    return await proxy.runAction(modId, action, payload, activeProfileId);
  } finally {
    hideProgress();
  }
}

async function renderView(view: any, tablePage: number = 1) {
  if (currentViewCleanup) {
    await currentViewCleanup();
    currentViewCleanup = null;
  }
  hideProgress();
  elAppContent.replaceChildren();
  if (!activeModuleId) return;
  const modId = activeModuleId;
  currentViewId = String(view.id ?? "");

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
        pickOpen: async (extensions) => {
          const resp = await proxy.invokeHostCapability(
            modId,
            "native.files",
            "pick_open",
            { extensions, multiple: false },
            activeProfileId
          );
          if (!resp.ok) {
            showToast("error", resp.error?.message ?? "No se pudo abrir el selector.");
            return null;
          }
          const data = resp.data as { cancelled: boolean; files: PickedFilePayload[] };
          return data.cancelled || data.files.length === 0 ? null : data.files[0];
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
      },
      async (payload) => {
        try {
          const res = await executeAction(modId, view.action, payload);
          await handleActionResponse(res, outputSlot);
        } catch (err: any) {
          showToast("error", err?.message ?? String(err));
        }
      }
    );
    currentViewCleanup = cleanup;
    elAppContent.append(element, outputSlot);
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
          res.rows ?? []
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
        elAppContent.appendChild(renderVisualizationBlock(document, block));
      }
    } catch (err: any) {
      showToast("error", err?.message ?? String(err));
    }
    return;
  }

  if (view.type === "markdown") {
    const content = view.data_action
      ? (await executeAction(modId, view.data_action, {}))?.content ?? ""
      : view.content ?? "";
    elAppContent.appendChild(renderSafeMarkdown(document, String(content)));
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

async function openPrintPreviewModal(job: ActivePrintJob | null) {
  if (!activeModuleId) return;
  activePrintJob = job;

  const pp = await invoke<PrintProfile>("get_print_profile", {
    moduleId: activeModuleId,
    profileId: activeProfileId,
  });

  (document.getElementById("brand-org") as HTMLInputElement).value = pp.organization ?? "";
  (document.getElementById("brand-sub") as HTMLInputElement).value = pp.subtitle ?? "";
  (document.getElementById("brand-footer") as HTMLInputElement).value = pp.footer ?? "";
  (document.getElementById("brand-logo") as HTMLInputElement).value = pp.logo_slot ?? "";
  (document.getElementById("preview-paper") as HTMLSelectElement).value = pp.paper || "a4";
  (document.getElementById("preview-branding") as HTMLInputElement).checked =
    pp.include_branding !== false;

  const btnExport = document.getElementById("btn-preview-export") as HTMLButtonElement;
  const btnRefresh = document.getElementById("btn-preview-refresh") as HTMLButtonElement;
  btnExport.hidden = !job;
  btnRefresh.hidden = !job;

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
      "Configurá el membrete y formato de papel predeterminado para este perfil. Cuando la aplicación genere una vista previa, aparecerá acá.";
    elPreviewPagesContainer.appendChild(p);
  }
}

async function refreshPrintPreview() {
  if (!activeModuleId || !activePrintJob) return;
  const paper = (document.getElementById("preview-paper") as HTMLSelectElement).value;
  const includeBranding = (document.getElementById("preview-branding") as HTMLInputElement).checked;
  const start = activePrintJob.startPage;
  const end = start + 9;

  const resp = await proxy.invokeHostCapability(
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
        include_branding: includeBranding,
      },
    },
    activeProfileId
  );

  if (!resp.ok) {
    showToast("error", resp.error?.message ?? "No se pudo generar la vista previa.");
    return;
  }

  const data = resp.data as { page_count: number; pages: PreviewPage[] };
  activePrintJob.totalPages = data.page_count;
  previewRenderer.renderPages(data.pages, data.page_count);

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
  txt.textContent = `Faltan ${status.missing_artifacts.length} de ${status.total_artifacts} archivos (Pyodide ${status.pyodide_version}).`;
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
    info.textContent =
      p.profile_id === activeProfileId
        ? `${p.label} (${p.profile_id}) — Activo`
        : `${p.label} (${p.profile_id})`;

    const actions = document.createElement("div");
    actions.className = "inline-actions";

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
        if (!window.confirm(`¿Eliminar el perfil '${p.label}' y todos sus datos?`)) return;
        try {
          await proxy.closeModule(mod.module_id, p.profile_id);
          await invoke("delete_app_profile", {
            moduleId: mod.module_id,
            profileId: p.profile_id,
          });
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
  elBtnMyData.hidden = true;
  elBtnSettings.hidden = true;
  elBtnPrintSettings.hidden = true;
  elBtnTemplates.hidden = true;
  elProfileSelect.hidden = true;
  elBtnProfiles.hidden = true;
  elPrivacyBadge.hidden = true;
  elSafeModeBadge.hidden = true;
  elTaintBanner.hidden = true;
  elRecoveryBanner.hidden = true;
  elActiveTitle.textContent = "paltaforma";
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

document.getElementById("btn-preview-export")?.addEventListener("click", async () => {
  if (!activeModuleId || !activePrintJob) return;
  const paper = (document.getElementById("preview-paper") as HTMLSelectElement).value;
  const pdfStandard = (document.getElementById("preview-standard") as HTMLSelectElement).value;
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

document.getElementById("btn-save-branding")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const profile: PrintProfile = {
    organization: (document.getElementById("brand-org") as HTMLInputElement).value.trim(),
    subtitle: (document.getElementById("brand-sub") as HTMLInputElement).value.trim(),
    footer: (document.getElementById("brand-footer") as HTMLInputElement).value.trim(),
    paper: (document.getElementById("preview-paper") as HTMLSelectElement).value,
    logo_slot:
      (document.getElementById("brand-logo") as HTMLInputElement).value.trim() || null,
    include_branding: (document.getElementById("preview-branding") as HTMLInputElement).checked,
  };
  try {
    await invoke("save_print_profile", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
      profile,
    });
    showToast("success", "Membrete guardado en print_profile.json.");
    if (activePrintJob) {
      await refreshPrintPreview();
    }
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

elSearch.addEventListener("input", () => renderLauncher());

elBtnHistory.addEventListener("click", () => {
  renderHistoryList(document, elHistoryContainer, messageHistory.list());
  dlgHistory.showModal();
});

document.getElementById("btn-history-clear")?.addEventListener("click", () => {
  messageHistory.clear();
  updateHistoryUi();
});

elBtnInstallZip.addEventListener("click", async () => {
  try {
    const result = await invoke<[string, InstallInspection] | null>("pick_and_inspect_zip");
    if (!result) return;
    const [zipPath, insp] = result;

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
            await refreshModules();
          } catch (e: any) {
            showToast("error", e?.message ?? String(e));
          }
        }
      },
      { once: true }
    );
  } catch (e: any) {
    showToast("error", e?.message ?? String(e));
  }
});

elBtnMyData.addEventListener("click", () => {
  (document.getElementById("backup-passphrase") as HTMLInputElement).value = "";
  dlgData.showModal();
});

elBtnSettings.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const mod = getActiveModuleRecord();
  const container = document.getElementById("settings-permissions") as HTMLElement;
  container.replaceChildren();
  for (const cap of [
    "native.net",
    "native.files",
    "native.folders",
    "native.typst",
    "native.sqlite",
    "native.sidecar",
  ]) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn";
    btn.textContent = `Revocar ${cap}`;
    btn.addEventListener("click", async () => {
      if (!activeModuleId) return;
      await invoke("revoke_module_permissions", { moduleId: activeModuleId, capability: cap });
      showToast("info", `Permiso ${cap} revocado.`);
      await refreshModules();
    });
    container.appendChild(btn);
  }

  // Keychain auth_profiles section
  const authSection = document.getElementById("settings-auth-section") as HTMLElement;
  const authContainer = document.getElementById("settings-auth-profiles") as HTMLElement;
  authContainer.replaceChildren();
  const authProfiles = mod?.granted_scopes.net?.auth_profiles ?? {};
  const authEntries = Object.entries(authProfiles);
  if (authEntries.length > 0) {
    authSection.hidden = false;
    for (const [name, cfg] of authEntries) {
      const row = document.createElement("div");
      row.className = "auth-profile-row";
      const lbl = document.createElement("span");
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
        if (!activeModuleId || !inp.value) return;
        try {
          await invoke("set_auth_profile_secret", {
            moduleId: activeModuleId,
            profileId: activeProfileId,
            authProfile: name,
            secret: inp.value,
          });
          inp.value = "";
          showToast("success", `Credencial '${name}' guardada en el llavero.`);
        } catch (e: any) {
          showToast("error", e?.message ?? String(e));
        }
      });
      const btnDel = document.createElement("button");
      btnDel.type = "button";
      btnDel.className = "btn btn-sm";
      btnDel.textContent = "Borrar";
      btnDel.addEventListener("click", async () => {
        if (!activeModuleId) return;
        try {
          await invoke("delete_auth_profile_secret", {
            moduleId: activeModuleId,
            profileId: activeProfileId,
            authProfile: name,
          });
          showToast("info", `Credencial '${name}' eliminada.`);
        } catch (e: any) {
          showToast("error", e?.message ?? String(e));
        }
      });
      row.append(lbl, inp, btnSave, btnDel);
      authContainer.appendChild(row);
    }
  } else {
    authSection.hidden = true;
  }

  // Network activity audit log
  const auditBox = document.getElementById("settings-net-audit") as HTMLElement;
  auditBox.replaceChildren();
  const audit = await invoke<NetAuditEntry[]>("get_network_audit", {
    moduleId: activeModuleId,
  });
  if (audit.length === 0) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "Sin actividad de red registrada en esta sesión.";
    auditBox.appendChild(empty);
  } else {
    const ul = document.createElement("ul");
    ul.className = "audit-list";
    for (const item of audit.slice(0, 30)) {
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

  dlgSettings.showModal();
});

document.getElementById("btn-create-backup")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const passEl = document.getElementById("backup-passphrase") as HTMLInputElement;
  const passphrase = passEl.value || null;
  try {
    const res = await invoke("create_backup_dialog", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
      passphrase,
    });
    passEl.value = "";
    if (res) {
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

document.getElementById("btn-restore-backup")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const passEl = document.getElementById("backup-passphrase") as HTMLInputElement;
  const passphrase = passEl.value || null;
  try {
    const res = await invoke("restore_backup_dialog", {
      moduleId: activeModuleId,
      profileId: activeProfileId,
      passphrase,
    });
    passEl.value = "";
    if (res) showToast("success", "Copia .appbackup restaurada.");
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
  dlgData.showModal();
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
        run: () => openApp(mod.module_id, "default", false),
      });
    }
    if (activeModuleId) {
      const mod = getActiveModuleRecord();
      for (const view of activeSchema.views) {
        cmds.push({
          id: `view:${view.id}`,
          label: `Ir a vista: ${view.title ?? view.id}`,
          category: "Vista",
          run: () => renderView(view),
        });
      }
      if (mod?.profiles) {
        for (const p of Object.values(mod.profiles)) {
          cmds.push({
            id: `prof:${p.profile_id}`,
            label: `Cambiar al perfil: ${p.label}`,
            category: "Perfil",
            run: () => openApp(mod.module_id, p.profile_id, false),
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
          run: () => dlgData.showModal(),
        },
        {
          id: "act:shortcut",
          label: "Crear acceso directo en el escritorio (paltaforma://)",
          category: "Acceso",
          run: () => createShortcutForActive(),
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
        id: "act:install",
        label: "Instalar paquete de aplicación (.palta)",
        category: "Host",
        run: () => elBtnInstallZip.click(),
      },
      {
        id: "act:history",
        label: "Ver historial de mensajes",
        category: "Host",
        run: () => elBtnHistory.click(),
      },
      {
        id: "act:home",
        label: "Volver al lanzador de aplicaciones",
        category: "Host",
        run: () => elBtnHome.click(),
      }
    );
    return cmds;
  }
);

elBtnPalette.addEventListener("click", () => commandPalette.open());
window.addEventListener("keydown", (e: KeyboardEvent) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    commandPalette.open();
  }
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
    invoke<string[]>("list_typst_packages"),
  ]);

  listEl.replaceChildren();
  for (const tpl of templates) {
    const li = document.createElement("li");
    li.className = "profile-row";
    const lbl = document.createElement("span");
    lbl.textContent = tpl.builtin ? `${tpl.id} (integrada)` : `${tpl.id} (${tpl.size_bytes} B)`;
    const acts = document.createElement("div");
    acts.className = "inline-actions";
    if (!tpl.builtin) {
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

  pkgsEl.textContent =
    pkgs.length > 0
      ? pkgs.join(", ")
      : "No hay paquetes @preview/* espejados en runtime/typst_packages/packages-lock.json.";

  if (!dlgTemplates.open) dlgTemplates.showModal();
}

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
  await listen<{ paths?: string[] }>("tauri://drag-drop", async (e) => {
    const paths = e.payload?.paths ?? [];
    if (!activeModuleId || paths.length === 0) return;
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
  await listen<ParsedDeepLink>("paltaforma://deep-link", async (e) => {
    await handleDeepLink(e.payload);
  });

  await refreshModules();
  const bs = await invoke<BootstrapStatus>("bootstrap_status");
  if (!bs.ready) {
    openBootstrapModal(bs);
  } else {
    const pendingDl = await invoke<ParsedDeepLink | null>("take_pending_deeplink");
    if (pendingDl) {
      await handleDeepLink(pendingDl);
    }
  }
}

void initShell();
