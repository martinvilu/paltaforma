/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from "vitest";
import {
  clearAllFormDrafts,
  createMarkdownEditorControl,
  getFormDraftSavedAt,
  loadEncryptedSessionDraft,
  renderChart,
  renderDeclarativeForm,
  renderSortableTable,
  renderVisualizationBlock,
  saveEncryptedSessionDraft,
  setEncryptedSessionDraftsEnabled,
} from "../controls";
import { createWorkerProxyManager } from "../proxy";
import { mountSandboxedIframe } from "../sandbox-iframe";

describe("Fase 9 QoL (#401–#450) — Diagnóstico proactivo, telemetría local y estabilidad", () => {
  it("shows live 'Guardado hace X s' badge (#411), supports encrypted session drafts (#412) and collapsible json-viewer (#415)", async () => {
    clearAllFormDrafts();
    setEncryptedSessionDraftsEnabled(true);

    const saved = await saveEncryptedSessionDraft("f9:demo", { nota: "Secreta", monto: 4200 });
    if (saved) {
      const restored = await loadEncryptedSessionDraft("f9:demo");
      expect(restored).toEqual({ nota: "Secreta", monto: 4200 });
    }
    setEncryptedSessionDraftsEnabled(false);

    const onSubmit = vi.fn();
    const { element, cleanup } = renderDeclarativeForm(
      document,
      {
        type: "object",
        properties: {
          titulo: { type: "string", title: "Título" },
          meta: {
            type: "object",
            title: "Respuesta estructurada",
            "x-ui": "json-viewer",
            default: { estado: "ok", items: [1, 2, 3], activo: true },
          },
        },
      },
      "Guardar",
      { pickOpen: vi.fn(async () => null), release: vi.fn(async () => {}) },
      onSubmit,
      { draftKey: "f9:form1", autoFocusFirst: false }
    );
    document.body.appendChild(element);

    // #415: Read-only collapsible JSON viewer uses <details>/<summary> safely
    const jv = element.querySelector(".json-viewer");
    expect(jv).toBeTruthy();
    expect(jv?.querySelectorAll("details.json-viewer-branch").length).toBeGreaterThanOrEqual(2);
    expect(jv?.textContent).toContain('"ok"');

    // #411: Typing saves draft and updates live "Borrador guardado" indicator
    const inp = element.querySelector<HTMLInputElement>("input[type='text']")!;
    inp.value = "Factura A";
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    expect(getFormDraftSavedAt("f9:form1")).not.toBeNull();
    const badge = element.querySelector<HTMLElement>(".draft-saved-indicator")!;
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toContain("Borrador guardado");

    await cleanup();
    element.remove();
    clearAllFormDrafts();
  });

  it("supports quick column statistics (#413) and Ctrl+C focused row TSV copy (#414) in data_table", () => {
    const onCopy = vi.fn();
    const tbl = renderSortableTable(
      document,
      "Movimientos",
      [
        { key: "concepto", label: "Concepto" },
        { key: "monto", label: "Monto", format: "number" },
      ],
      [
        ["Internet", 40000],
        ["Luz", 20000],
        ["Sin dato", ""],
      ],
      { onCopy }
    );
    document.body.appendChild(tbl);

    // #413: Click Σ Estadísticas reveals min, max, sum, avg and empty count
    const statsBtn = tbl.querySelector<HTMLButtonElement>(".table-col-stats-btn")!;
    expect(statsBtn).toBeTruthy();
    statsBtn.click();
    const statsBar = tbl.querySelector<HTMLElement>(".table-col-stats-bar")!;
    expect(statsBar.hidden).toBe(false);
    expect(statsBar.textContent).toContain("Mín:");
    expect(statsBar.textContent).toContain("Suma:");
    expect(statsBar.textContent).toContain("Vacíos: 1");

    // #414: Ctrl+C on focused row copies TSV via onCopy
    const firstRow = tbl.querySelector<HTMLTableRowElement>("tbody tr")!;
    firstRow.focus();
    firstRow.dispatchEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true }));
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(onCopy.mock.calls[0][0]).toContain("Internet\t");

    tbl.remove();
  });

  it("supports waterfall chart (#416), log scale (#417), chart CSV export (#418), .md download (#419) and 2-chart compare dashboard (#420)", () => {
    const exported: Array<{ data: string; name: string }> = [];
    // #416 & #418: Waterfall SVG chart + Exportar CSV button
    const wf = renderChart(
      document,
      {
        chart_type: "waterfall",
        title: "Flujo de caja",
        data: [
          { label: "Ingresos", value: 1000 },
          { label: "Alquiler", value: -400 },
          { label: "Servicios", value: -150 },
          { label: "Saldo", value: 0, is_total: true } as any,
        ],
      },
      {
        onDownloadSvg: (data, name) => exported.push({ data, name }),
      }
    );
    document.body.appendChild(wf);
    expect(wf.querySelectorAll("rect.chart-waterfall-bar").length).toBe(4);
    const csvBtn = wf.querySelector<HTMLButtonElement>(".chart-export-csv-btn")!;
    expect(csvBtn).toBeTruthy();
    csvBtn.click();
    expect(exported.some((e) => e.name.endsWith(".csv") && e.data.includes("Ingresos"))).toBe(true);
    wf.remove();

    // #417: Logarithmic Y scale toggle on bar chart
    const bar = renderChart(document, {
      chart_type: "bar",
      title: "Escala log",
      scale: "log",
      data: [
        { label: "Chico", value: 10 },
        { label: "Gigante", value: 100000 },
      ],
    });
    document.body.appendChild(bar);
    const scaleBtn = bar.querySelector<HTMLButtonElement>(".chart-scale-btn")!;
    expect(scaleBtn.textContent).toBe("Escala: Log");
    scaleBtn.click();
    expect(scaleBtn.textContent).toBe("Escala: Lineal");
    bar.remove();

    // #419: Markdown editor quick `.md` download button
    const ed = createMarkdownEditorControl(document, "ed9", "informe", {
      defaultValue: "# Borrador\n\nTexto local.",
    });
    expect(ed.element.querySelector(".md-download-btn")).toBeTruthy();

    // #420: Dashboard with 2 charts uses side-by-side comparison grid
    const dash = renderVisualizationBlock(document, {
      type: "dashboard",
      blocks: [
        { type: "chart", chart_type: "bar", title: "A", data: [{ label: "1", value: 10 }] },
        { type: "chart", chart_type: "line", title: "B", data: [{ label: "1", value: 20 }] },
      ],
    });
    expect(dash.querySelector(".dashboard-compare-grid")).toBeTruthy();
  });

  it("blocks undeclared actions in sandboxed_iframe (#439) and exposes progressive 10s watchdog (#441) + IPC profiler (#447)", async () => {
    // #439: Blocked action callback in sandboxed_iframe
    const host = document.createElement("div");
    document.body.appendChild(host);
    const blocked = vi.fn();
    const onAction = vi.fn(async () => ({ ok: true }));
    const handle = mountSandboxedIframe({
      doc: document,
      win: window,
      container: host,
      htmlContent: "<h1>Demo</h1>",
      allowedActions: ["ping"],
      onAction,
      onBlockedAction: blocked,
    });
    window.dispatchEvent(
      new MessageEvent("message", {
        source: handle.iframe.contentWindow,
        data: { type: "paltaforma:action", call_id: "1", action: "drop_all", payload: {} },
      })
    );
    expect(blocked).toHaveBeenCalledTimes(1);
    expect(onAction).not.toHaveBeenCalled();
    handle.cleanup();
    host.remove();

    // #441 & #447: Progressive slow watchdog & IPC capability profiler in WorkerProxyManager
    vi.useFakeTimers();
    const listeners: Record<string, Array<(ev: any) => void>> = { message: [], error: [] };
    const fakeWorker = {
      postMessage: vi.fn((msg: any) => {
        if (msg.type === "host_rpc" && msg.kind === "boot") {
          setTimeout(() => {
            for (const fn of listeners.message) {
              fn({ data: { type: "worker_rpc_result", rpc_id: msg.rpc_id, ok: true, data: {} } });
            }
          }, 0);
        }
      }),
      terminate: vi.fn(),
      addEventListener: (t: "message" | "error", fn: (ev: any) => void) => listeners[t].push(fn),
      removeEventListener: vi.fn(),
    };
    const onSlow = vi.fn();
    const onUnresp = vi.fn();
    const proxy = createWorkerProxyManager({
      bridge: {
        invokeCapability: vi.fn(async (req) => ({
          request_id: req.request_id,
          ok: true,
          data: { rows: [] },
        })),
        readRuntimeAsset: vi.fn(async () => new ArrayBuffer(0)),
        cancelRequest: vi.fn(async () => true),
        launchModule: vi.fn(async (m, p) => ({
          instance_token: "tok",
          ephemeral_prefix: "pfx",
          module_id: m,
          profile_id: p ?? "default",
          version: "1.0.0",
          entry: "main.py",
          dependencies: [],
        })),
        unloadModule: vi.fn(async () => {}),
      },
      createWorker: () => fakeWorker,
      runtimeBaseUrl: "paltaforma-rt://localhost",
      heartbeatIntervalMs: 1000,
      heartbeatSlowMs: 2500,
      heartbeatTimeoutMs: 4500,
      onSlowOperation: onSlow,
      onUnresponsive: onUnresp,
    });

    const openP = proxy.openModule("org.test.f9", "default", false);
    await vi.advanceTimersByTimeAsync(10);
    await openP;

    // Trigger capability call to populate IPC profiler (#447)
    for (const fn of listeners.message) {
      fn({
        data: {
          type: "capability_call",
          request_id: "r1",
          capability: "native.sqlite",
          method: "query",
          params: { db: "principal", sql: "SELECT 1" },
        },
      });
    }
    await vi.advanceTimersByTimeAsync(10);
    const prof = proxy.getCapabilityProfile();
    expect(prof.length).toBe(1);
    expect(prof[0].capability).toBe("native.sqlite");
    expect(prof[0].calls).toBe(1);

    // Advance 3s without pong -> progressive slow warning fires before unresponsive
    await vi.advanceTimersByTimeAsync(3100);
    expect(onSlow).toHaveBeenCalledTimes(1);
    expect(onUnresp).not.toHaveBeenCalled();

    // Advance another 2s -> unresponsive fires at >4.5s
    await vi.advanceTimersByTimeAsync(2000);
    expect(onUnresp).toHaveBeenCalledTimes(1);

    proxy.dispose();
    vi.useRealTimers();
  });
});
