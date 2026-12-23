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

interface InstalledModule {
  module_id: string;
  name: string;
  summary: string;
  category?: string;
  keywords: string[];
  version: string;
  entry: string;
  granted_scopes: {
    sqlite: Record<string, unknown>;
    typst?: { enabled: boolean };
    net?: { allowed_hosts: string[] };
    files?: { read_extensions: string[] };
  };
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

const elLauncherView = document.getElementById("launcher-view") as HTMLElement;
const elAppView = document.getElementById("app-view") as HTMLElement;
const elLauncherGrid = document.getElementById("launcher-grid") as HTMLElement;
const elSearch = document.getElementById("launcher-search") as HTMLInputElement;
const elActiveTitle = document.getElementById("active-app-title") as HTMLElement;
const elPrivacyBadge = document.getElementById("privacy-badge") as HTMLElement;
const elBtnHome = document.getElementById("btn-home") as HTMLButtonElement;
const elBtnHistory = document.getElementById("btn-history") as HTMLButtonElement;
const elBtnInstallZip = document.getElementById("btn-install-zip") as HTMLButtonElement;
const elBtnMyData = document.getElementById("btn-my-data") as HTMLButtonElement;
const elBtnSettings = document.getElementById("btn-app-settings") as HTMLButtonElement;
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
const dlgData = document.getElementById("data-dialog") as HTMLDialogElement;
const dlgSettings = document.getElementById("settings-dialog") as HTMLDialogElement;
const dlgHistory = document.getElementById("history-dialog") as HTMLDialogElement;
const elHistoryContainer = document.getElementById("history-container") as HTMLElement;

const messageHistory = createMessageHistory();
let modules: InstalledModule[] = [];
let activeModuleId: string | null = null;
let currentViewId: string | null = null;
let currentViewCleanup: (() => Promise<void>) | null = null;
let activeSchema: { views: any[] } = { views: [] };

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
    readRuntimeAsset: (path) =>
      invoke<ArrayBuffer>("read_runtime_asset", { path }),
    cancelRequest: (requestId) =>
      invoke<boolean>("capability_cancel", { requestId }),
    launchModule: (moduleId) =>
      invoke<LaunchInfo>("launch_module", { moduleId }),
    unloadModule: (instanceToken) =>
      invoke<void>("unload_module", { instanceToken }),
  },
  createWorker: () =>
    new Worker(new URL("./worker/pyodide-worker.ts", import.meta.url), {
      type: "module",
    }),
  runtimeBaseUrl: resolveRuntimeBaseUrl(),
  onUnresponsive: (moduleId) => {
    if (activeModuleId === moduleId) {
      const msg = "La aplicación no respondió al heartbeat (15 s).";
      elRecoveryText.textContent = msg;
      elRecoveryBanner.hidden = false;
      messageHistory.add("warning", msg, activeSourceLabel(moduleId));
      updateHistoryUi();
    }
  },
  onResponsive: (moduleId) => {
    if (activeModuleId === moduleId) {
      elRecoveryBanner.hidden = true;
    }
  },
  onWorkerCrash: (moduleId, reason) => {
    if (activeModuleId === moduleId) {
      elRecoveryText.textContent = reason;
      elRecoveryBanner.hidden = false;
      messageHistory.add("error", reason, activeSourceLabel(moduleId));
      updateHistoryUi();
    }
  },
});

async function refreshModules() {
  modules = await invoke<InstalledModule[]>("list_modules");
  renderLauncher();
}

function renderLauncher() {
  const q = elSearch.value.trim().toLowerCase();
  const activeSet = new Set(proxy.getActiveModuleIds());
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

    const status = document.createElement("span");
    status.className = "badge";
    status.textContent = activeSet.has(mod.module_id) ? "Activa" : "Cerrada";

    const summary = document.createElement("p");
    summary.className = "muted";
    summary.textContent = mod.summary;

    const btnOpen = document.createElement("button");
    btnOpen.type = "button";
    btnOpen.className = "btn btn-primary";
    btnOpen.textContent = "Abrir";
    btnOpen.addEventListener("click", () => openApp(mod.module_id));

    card.append(h, status, summary, btnOpen);
    elLauncherGrid.appendChild(card);
  }
}

async function openApp(moduleId: string) {
  const status = await invoke<BootstrapStatus>("bootstrap_status");
  if (!status.ready) {
    openBootstrapModal(status);
    return;
  }

  const mod = modules.find((m) => m.module_id === moduleId);
  if (!mod) return;

  showProgress(0.2, `Iniciando ${mod.name}...`);

  try {
    await proxy.openModule(moduleId);
    activeModuleId = moduleId;
    activeSchema = await proxy.getUiSchema(moduleId);

    elLauncherView.hidden = true;
    elAppView.hidden = false;
    elBtnMyData.hidden = false;
    elBtnSettings.hidden = false;
    elRecoveryBanner.hidden = true;
    elActiveTitle.textContent = mod.name;

    const netHosts = mod.granted_scopes.net?.allowed_hosts.length ?? 0;
    elPrivacyBadge.textContent =
      netHosts > 0 ? `Red: ${netHosts} dominio(s) HTTPS` : "Solo local";
    elPrivacyBadge.hidden = false;

    renderAppTabs();
    if (activeSchema.views.length > 0) {
      await renderView(activeSchema.views[0]);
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
    const res = await proxy.runAction(modId, action, payload);
    return res;
  } finally {
    // Always clear and hide the status/progress bar when the action finishes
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

  // Optional header action buttons on any view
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
          const resp = await proxy.invokeHostCapability(modId, "native.files", "pick_open", {
            extensions,
            multiple: false,
          });
          if (!resp.ok) {
            showToast("error", resp.error?.message ?? "No se pudo abrir el selector.");
            return null;
          }
          const data = resp.data as { cancelled: boolean; files: PickedFilePayload[] };
          return data.cancelled || data.files.length === 0 ? null : data.files[0];
        },
        release: async (fileHandle) => {
          await proxy.invokeHostCapability(modId, "native.files", "release", {
            file_handle: fileHandle,
          });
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
      const block = view.data_action
        ? await executeAction(modId, view.data_action, {})
        : view;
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

async function handleActionResponse(res: any, outputSlot?: HTMLElement) {
  if (!res) return;
  if (res.type === "notification") {
    showToast(res.level ?? "info", String(res.message ?? ""));
  } else if (
    outputSlot &&
    ["dashboard", "cards", "key_value", "chart", "progress_list", "timeline", "markdown", "table"].includes(
      res.type
    )
  ) {
    outputSlot.replaceChildren(renderVisualizationBlock(document, res));
    if (res.notice) {
      showToast("success", String(res.notice));
    }
  }
  if (Array.isArray(res.refresh_views) && currentViewId && res.refresh_views.includes(currentViewId)) {
    const view = activeSchema.views.find((v) => v.id === currentViewId);
    if (view) await renderView(view);
  }
}

function openBootstrapModal(status: BootstrapStatus) {
  const txt = document.getElementById("bootstrap-status-text") as HTMLElement;
  txt.textContent = `Faltan ${status.missing_artifacts.length} de ${status.total_artifacts} archivos (Pyodide ${status.pyodide_version}).`;
  if (!dlgBootstrap.open) dlgBootstrap.showModal();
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
  elPrivacyBadge.hidden = true;
  elRecoveryBanner.hidden = true;
  elActiveTitle.textContent = "paltaforma";
  renderLauncher();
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

elBtnMyData.addEventListener("click", () => dlgData.showModal());
elBtnSettings.addEventListener("click", () => {
  if (!activeModuleId) return;
  const container = document.getElementById("settings-permissions") as HTMLElement;
  container.replaceChildren();
  for (const cap of ["native.net", "native.files", "native.typst", "native.sqlite"]) {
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
  dlgSettings.showModal();
});

document.getElementById("btn-create-backup")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const res = await invoke("create_backup_dialog", { moduleId: activeModuleId });
  if (res) showToast("success", "Copia .appbackup guardada.");
});

document.getElementById("btn-restore-backup")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const res = await invoke("restore_backup_dialog", { moduleId: activeModuleId });
  if (res) showToast("success", "Copia .appbackup restaurada.");
});

document.getElementById("btn-uninstall-keep")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const id = activeModuleId;
  await proxy.closeModule(id);
  await invoke("uninstall_app", { moduleId: id, deleteData: false });
  dlgSettings.close();
  elBtnHome.click();
  await refreshModules();
  showToast("info", "Aplicación quitada (tus datos se conservaron).");
});

document.getElementById("btn-uninstall-purge")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const id = activeModuleId;
  await proxy.closeModule(id);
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
    await proxy.cancelActiveRequests(activeModuleId);
  }
});

document.getElementById("btn-recovery-wait")?.addEventListener("click", () => {
  if (activeModuleId) proxy.resetHeartbeat(activeModuleId);
  elRecoveryBanner.hidden = true;
});

document.getElementById("btn-recovery-restart")?.addEventListener("click", async () => {
  if (!activeModuleId) return;
  const id = activeModuleId;
  await proxy.closeModule(id);
  await openApp(id);
});

document.getElementById("btn-recovery-restore")?.addEventListener("click", () => {
  dlgData.showModal();
});

// Listen to host UI events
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
      const pct = e.payload.total_bytes > 0
        ? Math.round((e.payload.downloaded_bytes / e.payload.total_bytes) * 100)
        : 0;
      meter.value = pct;
      txt.textContent = `Descargando ${e.payload.artifact_id} (${pct}%)...`;
    }
  );

  await refreshModules();
  const bs = await invoke<BootstrapStatus>("bootstrap_status");
  if (!bs.ready) {
    openBootstrapModal(bs);
  }
}

void initShell();
