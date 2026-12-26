// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GlobalSettings, InstalledModule } from "../ipc-types";

const invokeMock = vi.fn();
const eventListeners = new Map<string, Array<(ev: { payload: unknown }) => void>>();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (eventName: string, handler: (ev: { payload: unknown }) => void) => {
    const arr = eventListeners.get(eventName) ?? [];
    arr.push(handler);
    eventListeners.set(eventName, arr);
    return () => {};
  }),
}));

import { initExchangeUi } from "../exchange-ui";
import { initTemplatesUi } from "../templates-ui";
import { initFase9Diagnostics } from "../fase9-diagnostics";
import { initFase10Ecosystem } from "../fase10-ecosystem";

function polyfillDialog(dlg: HTMLDialogElement): void {
  Object.defineProperty(dlg, "open", {
    configurable: true,
    writable: true,
    value: false,
  });
  dlg.showModal = vi.fn(() => {
    (dlg as unknown as { open: boolean }).open = true;
  });
  dlg.close = vi.fn(() => {
    (dlg as unknown as { open: boolean }).open = false;
  });
}

function makeModule(overrides: Partial<InstalledModule> = {}): InstalledModule {
  return {
    module_id: "org.test.app",
    name: "App Prueba",
    summary: "Resumen",
    version: "1.2.0",
    entry: "main.py",
    ui_mode: "declarative",
    keywords: ["prueba"],
    supports_profiles: true,
    profiles: { default: { profile_id: "default", label: "Principal", created_at: "2026-01-01T00:00:00Z" } },
    granted_scopes: {
      sqlite: { principal: { mode: "read_write", max_size_mb: 25 } },
      exchange: { consumes: ["palta.transaction/v1"], max_links: 5 },
    },
    ...overrides,
  };
}

function makeSettings(overrides: Partial<GlobalSettings> = {}): GlobalSettings {
  return {
    theme: "light",
    locale: "es-AR",
    default_paper: "a4",
    idle_suspend_minutes: 30,
    max_warm_workers: 2,
    density: "comfortable",
    font_scale: 1,
    favorite_modules: [],
    recent_sessions: [],
    minimize_to_tray: false,
    backup_reminder_days: 14,
    auto_backup_interval_days: 7,
    offline_mode: false,
    prewarm_worker: false,
    high_contrast: false,
    currency_code: "ARS",
    week_starts_on: 1,
    ...overrides,
  };
}

beforeEach(() => {
  invokeMock.mockReset();
  eventListeners.clear();
  document.body.innerHTML = "";
  document.documentElement.dataset.kiosk = "false";
  document.documentElement.dataset.focusDebug = "false";
});

describe("exchange-ui: vínculos mediados, auditoría y powerbox Local→Red", () => {
  function setupExchangeDom() {
    document.body.innerHTML = `
      <ul id="exchange-links-list"></ul>
      <button id="btn-exchange-connect-manual" type="button" hidden>Conectar</button>
      <div id="exchange-audit-list"></div>
      <button id="btn-clear-exchange-audit" type="button">Limpiar</button>
      <dialog id="exchange-link-dialog">
        <p id="exchange-link-desc"></p>
        <p id="exchange-link-reason" hidden></p>
        <div id="exchange-link-schema-row" hidden>
          <select id="exchange-link-schema-select"></select>
        </div>
        <div id="exchange-providers-list"></div>
        <div id="exchange-l2n-warning" hidden>
          <span id="exchange-l2n-text"></span>
          <input id="exchange-ack-l2n" type="checkbox" />
        </div>
        <button id="btn-exchange-link-cancel" type="button">Cancelar</button>
        <button id="btn-exchange-link-confirm" type="button">Confirmar</button>
      </dialog>
    `;
    polyfillDialog(document.getElementById("exchange-link-dialog") as HTMLDialogElement);
  }

  it("renderiza vínculos activos, pausa/revoca y limpia auditoría", async () => {
    setupExchangeDom();
    const toasts: Array<[string, string]> = [];
    const mod = makeModule();

    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "exchange_list_links") {
        return [
          {
            link_id: "lnk_1",
            source_module_id: "org.test.src",
            source_module_name: "Gastos",
            source_profile_id: "default",
            source_profile_label: "Principal",
            feed_id: "gastos",
            schema: "palta.transaction/v1",
            target_module_id: "org.test.app",
            target_module_name: "Tablero",
            target_profile_id: "trabajo",
            target_profile_label: "Estudio",
            status: "active",
            columns: ["date", "amount"],
            cross_profile: true,
            local_to_net_risk: true,
          },
        ];
      }
      if (cmd === "exchange_get_audit") {
        return [
          {
            timestamp: "2026-12-25T10:20:30Z",
            source_label: "Gastos",
            target_label: "Tablero",
            schema: "palta.transaction/v1",
            outcome: "ok",
            row_count: 14,
            duration_ms: 8,
          },
        ];
      }
      return undefined;
    });

    const ui = initExchangeUi({
      getModules: () => [mod],
      getActiveModuleId: () => mod.module_id,
      getActiveProfileId: () => "default",
      getActiveModuleRecord: () => mod,
      isSettingsDialogOpen: () => true,
      showToast: (lvl, msg) => toasts.push([lvl, msg]),
    });

    await ui.renderExchangeLinksSection();

    const listText = document.getElementById("exchange-links-list")!.textContent ?? "";
    expect(listText).toContain("Gastos (Principal)");
    expect(listText).toContain("Tablero (Estudio)");
    expect(listText).toContain("Cruce de perfiles");
    expect(listText).toContain("App con red");
    expect((document.getElementById("btn-exchange-connect-manual") as HTMLButtonElement).hidden).toBe(false);

    const auditText = document.getElementById("exchange-audit-list")!.textContent ?? "";
    expect(auditText).toContain("14 fila(s)");

    // Click Pausar -> invokes exchange_set_link_status
    const btnPause = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Pausar")!;
    btnPause.click();
    await vi.waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("exchange_set_link_status", {
        linkId: "lnk_1",
        status: "paused",
      })
    );

    // Click Revocar -> invokes exchange_revoke_link
    const btnRevoke = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Revocar")!;
    btnRevoke.click();
    await vi.waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("exchange_revoke_link", { linkId: "lnk_1" })
    );

    // Click Limpiar auditoría
    document.getElementById("btn-clear-exchange-audit")!.click();
    await vi.waitFor(() => expect(toasts.some(([, m]) => m.includes("auditoría"))).toBe(true));
    expect(invokeMock).toHaveBeenCalledWith("exchange_clear_audit");
  });

  it("exige tilde explícita en Powerbox cuando hay riesgo Local → App con red", async () => {
    setupExchangeDom();
    const mod = makeModule();
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "exchange_list_providers_for_schema") {
        return [
          {
            source_module_id: "org.local.gastos",
            source_module_name: "Gastos Local",
            source_profile_id: "default",
            source_profile_label: "Principal",
            feed_id: "movimientos",
            schema: "palta.transaction/v1",
            columns: ["date", "amount"],
            description: "Movimientos mensuales",
            cross_profile: false,
            local_to_net_risk: true,
            target_net_hosts: ["api.ejemplo.org"],
          },
        ];
      }
      if (cmd === "exchange_create_link") return { link_id: "lnk_new_99" };
      if (cmd === "exchange_list_links" || cmd === "exchange_get_audit") return [];
      return undefined;
    });

    const ui = initExchangeUi({
      getModules: () => [mod],
      getActiveModuleId: () => mod.module_id,
      getActiveProfileId: () => "default",
      getActiveModuleRecord: () => mod,
      isSettingsDialogOpen: () => false,
      showToast: () => {},
    });

    const modalPromise = ui.openExchangePowerboxModal({
      targetModuleId: mod.module_id,
      targetProfileId: "default",
      schema: "palta.transaction/v1",
      reason: "Consolidar totales",
      availableSchemas: ["palta.transaction/v1", "palta.contact/v1"],
    });

    await vi.waitFor(() => expect(document.querySelector('input[type="radio"]')).toBeTruthy());

    const radio = document.querySelector('input[type="radio"]') as HTMLInputElement;
    const btnConfirm = document.getElementById("btn-exchange-link-confirm") as HTMLButtonElement;
    const ack = document.getElementById("exchange-ack-l2n") as HTMLInputElement;
    const warnBox = document.getElementById("exchange-l2n-warning") as HTMLElement;

    expect(btnConfirm.disabled).toBe(true);
    radio.checked = true;
    radio.dispatchEvent(new Event("change"));

    // Still disabled until user acknowledges Local -> Net warning
    expect(warnBox.hidden).toBe(false);
    expect(btnConfirm.disabled).toBe(true);

    ack.checked = true;
    ack.dispatchEvent(new Event("change"));
    expect(btnConfirm.disabled).toBe(false);

    btnConfirm.click();
    const result = await modalPromise;
    expect(result).toEqual({ linked: true, link_id: "lnk_new_99" });
    expect(invokeMock).toHaveBeenCalledWith(
      "exchange_create_link",
      expect.objectContaining({ acknowledgeLocalToNet: true, feedId: "movimientos" })
    );
  });
});

describe("templates-ui: galería @platform/*, vista previa viva, snippets y errores accionables", () => {
  function setupTemplatesDom() {
    document.body.innerHTML = `
      <button id="btn-templates" type="button">Plantillas</button>
      <dialog id="templates-dialog">
        <ul id="templates-list"></ul>
        <ul id="typst-packages-list"></ul>
        <input id="tpl-name-input" value="" />
        <textarea id="tpl-source-input"></textarea>
        <textarea id="tpl-sample-data"></textarea>
        <span id="tpl-compile-time-badge" hidden></span>
        <div id="tpl-live-preview"></div>
        <div id="tpl-live-error" hidden></div>
        <div id="tpl-history-bar" hidden><select id="tpl-history-select"></select></div>
        <div id="tpl-compare-box" hidden></div>
        <button data-tpl-snippet="total" type="button">Total</button>
        <button id="btn-tpl-compare" type="button">Comparar</button>
      </dialog>
    `;
    const dlg = document.getElementById("templates-dialog") as HTMLDialogElement;
    polyfillDialog(dlg);
    return dlg;
  }

  it("abre catálogo, duplica @platform/report:1.0, compila vista previa y traduce errores Typst", async () => {
    const dlg = setupTemplatesDom();
    const toasts: Array<[string, string]> = [];
    if (typeof URL.createObjectURL !== "function") {
      Object.defineProperty(URL, "createObjectURL", { configurable: true, writable: true, value: vi.fn(() => "blob:mock") });
    }
    if (typeof URL.revokeObjectURL !== "function") {
      Object.defineProperty(URL, "revokeObjectURL", { configurable: true, writable: true, value: vi.fn() });
    }

    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "list_typst_templates") {
        return [
          { id: "@platform/report:1.0", name: "report", builtin: true, size_bytes: 0 },
          { id: "templates/custom.typ", name: "custom", builtin: false, size_bytes: 420 },
        ];
      }
      if (cmd === "list_typst_packages_detailed") {
        return [{ spec: "@preview/cetz:0.2.2", file_count: 5, verified: true }];
      }
      if (cmd === "get_builtin_typst_template") return "= Informe\n#data.title";
      if (cmd === "preview_typst_draft") {
        return {
          page_count: 1,
          compile_ms: 42,
          pages: [{ page: 1, svg: "<svg xmlns='http://www.w3.org/2000/svg'><text>OK</text></svg>" }],
        };
      }
      if (cmd === "list_template_history_cmd") {
        return [{ version_id: "v1", saved_at: "2026-12-25T12:00:00Z", size_bytes: 512 }];
      }
      if (cmd === "read_typst_template") return "= Original\nLinea 1";
      return undefined;
    });

    const ui = initTemplatesUi({
      getActiveModuleId: () => "org.test.app",
      getActiveProfileId: () => "default",
      dlgTemplates: dlg,
      elBtnTemplates: document.getElementById("btn-templates") as HTMLButtonElement,
      elTplLivePreview: document.getElementById("tpl-live-preview") as HTMLElement,
      elTplLiveError: document.getElementById("tpl-live-error") as HTMLElement,
      showToast: (l, m) => toasts.push([l, m]),
      openPrintPreviewModal: vi.fn(async () => {}),
    });

    await ui.openTemplatesModal();
    expect(document.getElementById("templates-list")!.textContent).toContain("Informe ejecutivo");
    expect(document.getElementById("typst-packages-list")!.textContent).toContain("SHA-256 OK");

    // Click Duplicar -> populates editor and triggers live preview
    const btnClone = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Duplicar")!;
    btnClone.click();
    await vi.waitFor(() =>
      expect(document.getElementById("tpl-compile-time-badge")!.textContent).toContain("42 ms")
    );
    expect((document.getElementById("tpl-name-input") as HTMLInputElement).value).toBe("mi-report");

    // Snippet insertion
    const callsBeforeSnippet = invokeMock.mock.calls.length;
    const btnSnippet = document.querySelector("[data-tpl-snippet='total']") as HTMLButtonElement;
    btnSnippet.click();
    expect((document.getElementById("tpl-source-input") as HTMLTextAreaElement).value).toContain("TOTAL:");
    await vi.waitFor(() => expect(invokeMock.mock.calls.length).toBeGreaterThan(callsBeforeSnippet));
    await Promise.resolve();

    // Invalid sample_data JSON surfaces error without backend compile
    (document.getElementById("tpl-sample-data") as HTMLTextAreaElement).value = "{invalid";
    await ui.renderLiveTemplateDraftPreview();
    expect(document.getElementById("tpl-live-error")!.hidden).toBe(false);
    expect(document.getElementById("tpl-live-error")!.textContent).toContain("sample_data JSON inválido");

    // Compile error translates via translateTypstErrorToActionable
    (document.getElementById("tpl-sample-data") as HTMLTextAreaElement).value = '{"title":"OK"}';
    invokeMock.mockRejectedValueOnce(new Error("Línea 1, col 3: unknown variable: saldo"));
    await ui.renderLiveTemplateDraftPreview();
    expect(document.getElementById("tpl-live-error")!.hidden).toBe(false);
    expect(document.getElementById("tpl-live-error")!.textContent).toContain("saldo");

    // History bar populates
    await ui.refreshTemplateHistoryUi("custom");
    expect(document.getElementById("tpl-history-bar")!.hidden).toBe(false);
    expect(document.getElementById("tpl-history-select")!.children.length).toBe(1);

    // Compare button renders visual diff
    document.getElementById("btn-tpl-compare")!.click();
    await vi.waitFor(() => expect(document.getElementById("tpl-compare-box")!.hidden).toBe(false));
    expect(document.getElementById("tpl-compare-box")!.querySelector(".diff-viewer")).toBeTruthy();
    expect(toasts.length).toBe(0);
  });
});

describe("fase9-diagnostics: salud del sistema, permisos globales, estabilidad, profiler y eventos", () => {
  it("renderiza diagnósticos, auditoría de permisos, telemetría, profiler IPC y atajo Ctrl+W", async () => {
    document.body.innerHTML = `
      <div id="system-health-panel"></div>
      <div id="scheme-handler-status-label"></div>
      <div id="all-apps-permissions-audit"></div>
      <div id="stability-telemetry-list"></div>
      <ul id="backup-history-list"></ul>
      <div id="wal-health-banner" hidden><span id="wal-health-text"></span></div>
      <div id="settings-net-ratelimit"></div>
      <pre id="ipc-profiler-output"></pre>
      <button id="btn-ipc-profiler-refresh" type="button">Refrescar</button>
      <button id="btn-ipc-profiler-reset" type="button">Reset</button>
      <button id="btn-home" type="button">Home</button>
      <span id="status-text"></span>
      <dialog id="host-prefs-dialog"></dialog>
    `;
    const dlgPrefs = document.getElementById("host-prefs-dialog") as HTMLDialogElement;
    polyfillDialog(dlgPrefs);

    let homeClicked = false;
    document.getElementById("btn-home")!.addEventListener("click", () => {
      homeClicked = true;
    });
    const openedSafe: Array<[string, string, boolean]> = [];
    const toasts: Array<[string, string]> = [];
    let profileStats = [
      { capability: "native.sqlite", method: "query", calls: 4, errors: 0, total_ms: 20, max_ms: 9 },
    ];

    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "check_system_health_cmd") {
        return {
          overall_ok: true,
          checks: [
            { id: "runtime", label: "Runtime Pyodide", status: "ok", detail: "Listo" },
            { id: "disk", label: "Disco", status: "warn", detail: "250 MB libres" },
          ],
        };
      }
      if (cmd === "check_deeplink_scheme_status") {
        return { registered: true, exec_matches: true, detail: "Asociado" };
      }
      if (cmd === "list_backup_history_cmd") {
        return [
          {
            timestamp: new Date().toISOString(),
            action: "backup",
            encrypted: true,
            size_bytes: 2048,
            comment: "Cierre mes",
            file_name: "respaldo.paltabackup",
          },
        ];
      }
      if (cmd === "check_profile_wal_health_cmd") {
        return [{ db_name: "principal.db", wal_bytes: 20_000_000, needs_checkpoint: true, reason: "20 MB" }];
      }
      if (cmd === "get_net_rate_limit_status_cmd") {
        return [{ host: "api.ejemplo.org", remaining: 55, limit_per_min: 60 }];
      }
      return undefined;
    });

    const settings = makeSettings({
      stability_telemetry: {
        "org.test.app": { crashes: 2, timeouts: 1, last_incident_at: "2026-12-25T00:00:00Z" },
      },
    });
    const modNet = makeModule({
      granted_scopes: {
        sqlite: { principal: { mode: "read_write", max_size_mb: 10 } },
        net: { allowed_hosts: ["api.ejemplo.org"], allow_user_urls: false },
        files: { read_extensions: [".csv"], private_storage_mb: 5 },
      },
    });

    const f9 = initFase9Diagnostics({
      getHostSettings: () => settings,
      setHostSettings: () => {},
      setModuleDiskUsageMap: () => {},
      setLastAuditSnapshot: () => {},
      getModules: () => [modNet],
      getActiveModuleId: () => modNet.module_id,
      getActiveProfileId: () => "default",
      proxy: {
        getCapabilityProfile: () => profileStats,
        resetCapabilityProfile: () => {
          profileStats = [];
        },
      },
      elStatusText: document.getElementById("status-text") as HTMLElement,
      elBtnHome: document.getElementById("btn-home") as HTMLElement,
      dlgHostPrefs: dlgPrefs,
      showToast: (l, m) => toasts.push([l, m]),
      applyHostAppearance: () => {},
      renderLauncher: () => {},
      renderAuditEntries: () => {},
      openHostPrefsModal: () => {},
      activeSourceLabel: (id) => id ?? "host",
      openApp: async (m, p, safe) => {
        openedSafe.push([m, p, safe]);
      },
    });

    await f9.refreshSystemHealthPanel();
    expect(document.querySelectorAll(".health-row").length).toBe(2);

    await f9.refreshSchemeHandlerStatusUi();
    expect(document.getElementById("scheme-handler-status-label")!.textContent).toContain("Asociado");

    f9.renderAllAppsPermissionsAudit();
    expect(document.getElementById("all-apps-permissions-audit")!.textContent).toContain("api.ejemplo.org");

    f9.renderStabilityTelemetryPanel();
    const safeBtn = document.querySelector("#stability-telemetry-list button") as HTMLButtonElement;
    expect(safeBtn).toBeTruthy();
    safeBtn.click();
    expect(openedSafe).toEqual([["org.test.app", "default", true]]);

    await f9.refreshPhase9SettingsPanels();
    expect(document.getElementById("backup-history-list")!.textContent).toContain("Cierre mes");
    expect(document.getElementById("wal-health-banner")!.hidden).toBe(false);
    expect(document.getElementById("settings-net-ratelimit")!.textContent).toContain("55 / 60");

    // IPC profiler refresh & reset
    document.getElementById("btn-ipc-profiler-refresh")!.click();
    expect(document.getElementById("ipc-profiler-output")!.textContent).toContain("native.sqlite.query");
    document.getElementById("btn-ipc-profiler-reset")!.click();
    expect(document.getElementById("ipc-profiler-output")!.textContent).toContain("Todavía no se registraron");

    // Ctrl+W returns to launcher
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "w", ctrlKey: true, cancelable: true }));
    expect(homeClicked).toBe(true);

    // Folder drag-drop event shows toast hint
    const dropHandlers = eventListeners.get("tauri://drag-drop") ?? [];
    dropHandlers.forEach((h) => h({ payload: { paths: ["/home/user/carpeta_sin_extension"] } }));
    expect(toasts.some(([, m]) => m.includes("folder_id"))).toBe(true);
  });
});

describe("fase10-ecosystem: privacidad local, What's New, onboarding, proxy assistant y focus debug", () => {
  it("renderiza panel de privacidad, tiempos de acción, proxy assistant y diálogo What's New", async () => {
    document.body.innerHTML = `
      <div id="macros-list"></div>
      <div id="registry-subscriptions-list"></div>
      <select id="dl-gen-app"></select>
      <div id="monthly-sqlite-status"></div>
      <div id="local-privacy-report-box"></div>
      <div id="sidecars-health-list"></div>
      <input id="pref-focus-debugger" type="checkbox" />
      <div id="action-perf-history-box"></div>
      <button id="btn-run-proxy-assistant" type="button">Proxy</button>
      <div id="proxy-assistant-box"></div>
      <dialog id="whats-new-dialog">
        <h3 id="whats-new-version"></h3>
        <ul id="whats-new-list"></ul>
      </dialog>
      <dialog id="onboarding-dialog">
        <select id="onboard-theme"><option value="light">light</option><option value="dark">dark</option></select>
        <select id="onboard-density"><option value="comfortable">comfortable</option><option value="compact">compact</option></select>
        <span id="onboard-backup-label"></span>
        <button id="btn-onboard-pick-backup" type="button">Elegir</button>
        <button id="btn-onboard-skip" type="button">Saltar</button>
        <button id="btn-onboard-finish" type="button">Finalizar</button>
      </dialog>
    `;
    const whatsNewDlg = document.getElementById("whats-new-dialog") as HTMLDialogElement;
    const onboardDlg = document.getElementById("onboarding-dialog") as HTMLDialogElement;
    polyfillDialog(whatsNewDlg);
    polyfillDialog(onboardDlg);

    let settings = makeSettings({
      last_seen_host_version: "0.2.0",
      launch_counts: { "org.test.app": 7 },
    });
    const toasts: Array<[string, string]> = [];

    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "check_registered_sidecars_health_cmd") {
        return [{ name: "afip-helper", exists: true, sha256_ok: true, detail: "Íntegro ✓" }];
      }
      if (cmd === "get_network_diagnostics") {
        return {
          offline_mode: false,
          https_proxy_configured: true,
          https_proxy_reachable: false,
          https_proxy_warning: "Proxy 10.0.0.1:8080 sin respuesta",
          dns_ok: true,
          dns_latency_ms: 15,
          https_latency_ms: 42,
          audit_entries: 3,
        };
      }
      if (cmd === "save_global_settings") {
        return (args?.settings as GlobalSettings) ?? settings;
      }
      return undefined;
    });

    const f10 = initFase10Ecosystem({
      getHostSettings: () => settings,
      setHostSettings: (next) => {
        settings = next;
      },
      patchHostSettings: (patch) => {
        settings = { ...settings, ...patch };
      },
      getModules: () => [makeModule()],
      getActiveModuleId: () => "org.test.app",
      getActiveProfileId: () => "default",
      getActiveSchema: () => ({ views: [] }),
      getActivePrintProfile: () => null,
      setActivePrintProfile: () => {},
      getActivePrintJob: () => null,
      proxy: { getActiveInstances: () => [] },
      lastReportJobByKey: new Map(),
      dlgHostPrefs: onboardDlg,
      elPreviewPagesContainer: document.createElement("div"),
      showToast: (l, m) => toasts.push([l, m]),
      applyHostAppearance: () => {},
      openApp: vi.fn(async () => {}),
      selectTabByIndex: vi.fn(async () => {}),
      handleDeepLink: vi.fn(async () => {}),
      refreshModules: vi.fn(async () => {}),
      refreshDataModal: vi.fn(async () => {}),
      openPrintPreviewModal: vi.fn(async () => {}),
      refreshPrintPreview: vi.fn(async () => {}),
      openHostPrefsModal: () => {},
      openInstallConsentModal: () => {},
    });

    f10.recordActionPerfTiming("org.test.app", "calcular", 85, true);
    f10.renderFase10PrefsPanels();

    expect(document.getElementById("local-privacy-report-box")!.textContent).toContain("Telemetría enviada afuera: 0 bytes");
    expect(document.getElementById("action-perf-history-box")!.textContent).toContain("Promedio: 85 ms");
    await vi.waitFor(() =>
      expect(document.getElementById("sidecars-health-list")!.textContent).toContain("afip-helper")
    );

    // Focus debugger checkbox toggles root dataset
    const focusChk = document.getElementById("pref-focus-debugger") as HTMLInputElement;
    focusChk.checked = true;
    focusChk.dispatchEvent(new Event("change"));
    expect(document.documentElement.dataset.focusDebug).toBe("true");

    // Proxy assistant renders warning recommendation
    document.getElementById("btn-run-proxy-assistant")!.click();
    await vi.waitFor(() =>
      expect(document.getElementById("proxy-assistant-box")!.textContent).toContain("Proxy 10.0.0.1:8080 sin respuesta")
    );

    // What's New opens when upgrading from 0.2.0
    await f10.maybeShowWhatsNewDialog();
    expect(whatsNewDlg.showModal).toHaveBeenCalledTimes(1);
    expect(document.getElementById("whats-new-list")!.children.length).toBeGreaterThanOrEqual(3);

    // Onboarding wizard saves chosen theme & density
    f10.openOnboardingWizard();
    expect(onboardDlg.showModal).toHaveBeenCalledTimes(1);
    (document.getElementById("onboard-theme") as HTMLSelectElement).value = "dark";
    (document.getElementById("onboard-density") as HTMLSelectElement).value = "compact";
    document.getElementById("btn-onboard-finish")!.click();
    await vi.waitFor(() => expect(settings.theme).toBe("dark"));
    expect(settings.density).toBe("compact");
    expect(settings.onboarding_completed).toBe(true);
    expect(toasts.some(([l]) => l === "success")).toBe(true);
  });
});
