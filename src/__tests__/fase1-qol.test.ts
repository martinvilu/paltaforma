// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { bindCommandPalette } from "../command-palette";
import {
  clearAllFormDrafts,
  createMarkdownEditorControl,
  renderChart,
  renderDeclarativeForm,
  renderSearchableMarkdown,
  renderSortableTable,
} from "../controls";
import { createWorkerProxyManager, type WorkerLike } from "../proxy";

describe("Fase 1 QoL (#1–#50) — Frontend & Controls", () => {
  it("renders shortcut <kbd> chips (#6) and executes secondary action on Shift+Enter (#7)", () => {
    const dialog = document.createElement("dialog") as HTMLDialogElement;
    dialog.showModal = vi.fn(() => dialog.setAttribute("open", ""));
    dialog.close = vi.fn(() => dialog.removeAttribute("open"));
    const input = document.createElement("input");
    const list = document.createElement("ul");
    const runPrimary = vi.fn();
    const runSecondary = vi.fn();

    const palette = bindCommandPalette(document, dialog, input, list, () => [
      {
        id: "open:app",
        label: "Abrir Facturación",
        category: "App",
        shortcut: "Ctrl+K",
        secondaryHint: "Shift+Enter: modo seguro",
        run: runPrimary,
        runSecondary,
      },
    ]);

    palette.open();
    const kbd = list.querySelector("kbd.palette-kbd");
    expect(kbd?.textContent).toBe("Ctrl+K");
    expect(list.textContent).toContain("Shift+Enter: modo seguro");

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true }));
    expect(runPrimary).not.toHaveBeenCalled();
    expect(runSecondary).toHaveBeenCalledTimes(1);
    expect(dialog.close).toHaveBeenCalled();
  });

  it("auto-focuses first editable field (#11) and fires onDirtyChange (#12)", async () => {
    clearAllFormDrafts();
    const dirtyEvents: boolean[] = [];
    const schema = {
      required: ["titulo"],
      properties: {
        titulo: { type: "string", title: "Título", default: "" },
      },
    };
    const fileHost = { pickOpen: vi.fn(async () => null), release: vi.fn(async () => {}) };

    const mounted = renderDeclarativeForm(
      document,
      schema,
      "Guardar",
      fileHost,
      async () => {},
      {
        draftKey: "fase1:test:form",
        onDirtyChange: (d) => dirtyEvents.push(d),
      }
    );
    document.body.appendChild(mounted.element);
    await new Promise((r) => setTimeout(r, 0));

    const input = mounted.element.querySelector("#field_titulo") as HTMLInputElement;
    expect(document.activeElement).toBe(input);

    input.value = "Borrador nuevo";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(dirtyEvents[dirtyEvents.length - 1]).toBe(true);

    mounted.element.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(dirtyEvents[dirtyEvents.length - 1]).toBe(false);
    mounted.element.remove();
  });

  it("clears table search via × button and Escape (#13) and persists sort order (#14)", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
    });
    const cols = ["Nombre", "Monto"];
    const rows = [
      ["Beta", 200],
      ["Alfa", 100],
    ];

    const t1 = renderSortableTable(document, "Test", cols, rows, {
      storageKey: "fase1-sort-test",
    });
    const search = t1.querySelector<HTMLInputElement>('input[type="search"]')!;
    const clearBtn = t1.querySelector<HTMLButtonElement>(".table-filter-clear")!;
    const visibleRowCount = (el: HTMLElement) =>
      Array.from(el.querySelectorAll<HTMLTableRowElement>("tbody tr")).filter((r) => !r.hidden)
        .length;

    expect(clearBtn.hidden).toBe(true);
    search.value = "Alfa";
    search.dispatchEvent(new Event("input"));
    expect(clearBtn.hidden).toBe(false);
    expect(visibleRowCount(t1)).toBe(1);

    clearBtn.click();
    expect(search.value).toBe("");
    expect(clearBtn.hidden).toBe(true);
    expect(visibleRowCount(t1)).toBe(2);

    // Escape also clears search
    search.value = "Beta";
    search.dispatchEvent(new Event("input"));
    expect(visibleRowCount(t1)).toBe(1);
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(search.value).toBe("");
    expect(visibleRowCount(t1)).toBe(2);

    // Sort by column 0 ascending -> persists in localStorage
    const firstHeaderBtn = t1.querySelector<HTMLButtonElement>("thead th button")!;
    firstHeaderBtn.click();
    expect(t1.querySelector("tbody tr td")?.textContent).toBe("Alfa");

    // Re-render new table with same storageKey -> restores ascending order automatically
    const t2 = renderSortableTable(document, "Test", cols, rows, {
      storageKey: "fase1-sort-test",
    });
    expect(t2.querySelector("tbody tr td")?.textContent).toBe("Alfa");
  });

  it("renders fenced code blocks with Copy button (#16) and reading time (#18), plus URL paste wrapping (#17)", () => {
    const md = `# Informe\n\nTexto introductorio para probar lectura.\n\n\`\`\`python\nprint("hola")\n\`\`\`\n`;
    const viewer = renderSearchableMarkdown(document, md);
    expect(viewer.textContent).toContain("min de lectura");
    const copyBtn = viewer.querySelector<HTMLButtonElement>(".md-copy-code");
    expect(copyBtn).not.toBeNull();
    expect(viewer.querySelector(".md-code-head span")?.textContent).toBe("python");

    // #17 Pasting https:// URL over selected text in markdown-editor
    const editor = createMarkdownEditorControl(document, "md_test", "nota", {
      defaultValue: "Mirá documentación aquí",
    });
    const ta = editor.element.querySelector("textarea") as HTMLTextAreaElement;
    ta.setSelectionRange(5, 18); // "documentación"
    const pasteEvt = new Event("paste", { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(pasteEvt, "clipboardData", {
      value: { getData: () => "https://paltaforma.dev/manual" },
    });
    ta.dispatchEvent(pasteEvt);
    expect(ta.value).toBe("Mirá [documentación](https://paltaforma.dev/manual) aquí");
  });

  it("shows empty state in charts with no data (#19) and toggles series in legend (#20)", () => {
    const emptyChart = renderChart(document, {
      chart_type: "bar",
      title: "Ventas mensuales",
      data: [],
    });
    expect(emptyChart.querySelector(".chart-empty-state")).not.toBeNull();

    const donut = renderChart(document, {
      chart_type: "donut",
      title: "Distribución",
      data: [
        { label: "A", value: 60 },
        { label: "B", value: 40 },
      ],
    });
    const donutToggles = donut.querySelectorAll<HTMLButtonElement>(".legend-toggle");
    expect(donutToggles).toHaveLength(2);
    expect(donut.querySelectorAll("circle")).toHaveLength(2);
    donutToggles[0].click();
    expect(donut.querySelectorAll("circle")).toHaveLength(1);
    expect(donut.querySelectorAll<HTMLButtonElement>(".legend-toggle")[0].getAttribute("aria-pressed")).toBe("false");

    const bar = renderChart(document, {
      chart_type: "bar",
      title: "Barras",
      data: [
        { label: "Ene", value: 10 },
        { label: "Feb", value: 20 },
      ],
    });
    expect(bar.querySelectorAll("rect.chart-bar")).toHaveLength(2);
    bar.querySelectorAll<HTMLButtonElement>(".legend-toggle")[0].click();
    expect(bar.querySelectorAll("rect.chart-bar")).toHaveLength(1);
  });

  it("registers dropped files directly without invoking on_open_file (#34)", async () => {
    const listeners: Array<(e: { data: any }) => void> = [];
    const posted: any[] = [];
    const fakeWorker: WorkerLike = {
      postMessage(msg: any) {
        posted.push(msg);
        if (msg.type === "host_rpc" && msg.kind === "boot") {
          for (const l of listeners) l({ data: { type: "worker_rpc_result", rpc_id: msg.rpc_id, ok: true, data: {} } });
        }
      },
      terminate: vi.fn(),
      addEventListener(_type, fn) {
        listeners.push(fn);
      },
      removeEventListener() {},
    };

    const handleFileDrop = vi.fn(async (_token: string, paths: string[]) =>
      paths.map((p, i) => ({ handle: `fh_${i}`, name: p.split("/").pop(), size: 12 }))
    );
    const proxy = createWorkerProxyManager({
      bridge: {
        invokeCapability: vi.fn(),
        readRuntimeAsset: vi.fn(),
        cancelRequest: vi.fn(),
        launchModule: vi.fn(async () => ({
          instance_token: "secret-tok-123",
          ephemeral_prefix: "ep_1",
          module_id: "org.test.app",
          profile_id: "default",
          version: "1.0.0",
          entry: "main.py",
          dependencies: [],
        })),
        unloadModule: vi.fn(async () => {}),
        handleFileDrop,
      },
      createWorker: () => fakeWorker,
      runtimeBaseUrl: "paltaforma-rt://localhost",
      idleSuspendMs: 0,
    });

    await proxy.openModule("org.test.app", "default", false);
    const files = await proxy.registerDroppedFilesOnly("org.test.app", ["/tmp/datos.csv"], "default");
    expect(handleFileDrop).toHaveBeenCalledWith("secret-tok-123", ["/tmp/datos.csv"]);
    expect(files).toHaveLength(1);
    expect(posted.some((m) => m.kind === "on_open_file")).toBe(false);
    proxy.dispose();
  });
});
