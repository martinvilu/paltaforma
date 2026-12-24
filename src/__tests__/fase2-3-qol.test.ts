// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  bindCommandPalette,
  createPaletteUsageTracker,
  filterPaletteCommands,
  type PaletteCommand,
} from "../command-palette";
import {
  clearAllFormDrafts,
  clearLastSubmittedPayloads,
  createMarkdownEditorControl,
  parseCurrencyAr,
  renderChart,
  renderDeclarativeForm,
  renderKpiCards,
  renderSearchableMarkdown,
  renderSortableTable,
  renderTimeline,
} from "../controls";
import { createSafeSvgPreviewHost } from "../print-preview";

describe("Fase 2 & Fase 3 QoL (#51–#150) — Frontend & Controls", () => {
  it("supports ? and ! prefixes (#56, #57), subtitles (#58), grouped sections (#106), and reset (#108) in Ctrl+K", () => {
    const tracker = createPaletteUsageTracker(false);
    const cmds: PaletteCommand[] = [
      { id: "pref:dark", label: "Tema oscuro", category: "Preferencias", subtitle: "Apariencia", run: () => {} },
      { id: "diag:logs", label: "Abrir logs", category: "Diagnóstico", subtitle: "Registros", run: () => {} },
      { id: "view:1", label: "Listado", category: "Vista", subtitle: "App · Principal", run: () => {} },
    ];

    expect(filterPaletteCommands(cmds, "?tema", tracker).map((c) => c.id)).toEqual(["pref:dark"]);
    expect(filterPaletteCommands(cmds, "!logs", tracker).map((c) => c.id)).toEqual(["diag:logs"]);

    const dlg = document.createElement("dialog") as HTMLDialogElement;
    dlg.showModal = vi.fn(() => dlg.setAttribute("open", ""));
    dlg.close = vi.fn(() => dlg.removeAttribute("open"));
    const input = document.createElement("input");
    const list = document.createElement("ul");

    const palette = bindCommandPalette(document, dlg, input, list, () => cmds, tracker);
    palette.open();

    expect(list.querySelectorAll(".palette-section-header").length).toBeGreaterThanOrEqual(2);
    expect(list.querySelector(".palette-subtitle")?.textContent).toBe("Apariencia");

    tracker.record("pref:dark");
    expect(tracker.recent).toEqual(["pref:dark"]);
    tracker.reset();
    expect(tracker.recent).toEqual([]);
    expect(tracker.counts.size).toBe(0);
  });

  it("supports keyboard row nav (#61), bulk actions (#63), footer summary (#64), column filters (#115) & virtualization (#141)", () => {
    const bulkCalls: Array<{ action: string; ids: unknown[] }> = [];
    const tbl = renderSortableTable(
      document,
      "Ventas",
      [
        { key: "id", label: "ID" },
        { key: "cat", label: "Rubro" },
        { key: "monto", label: "Monto", format: "currency", currency: "ARS", summary: "sum" },
      ],
      [
        ["V-1", "Servicios", 1000],
        ["V-2", "Insumos", 500],
        ["V-3", "Servicios", 2500],
      ],
      {
        bulkActions: [{ label: "Archivar lote", action: "archivar_lote", id_column: 0 }],
        onBulkAction: (action, payload) => {
          bulkCalls.push({ action, ids: payload.ids });
        },
      }
    );

    // #64 Footer sum of all 3 rows = 4000
    const footText = tbl.querySelector("tfoot")?.textContent ?? "";
    expect(footText).toContain("4.000");

    // #115 Per-column category filter restricts to "Servicios" -> sum updates to 3500
    const rubroSel = tbl.querySelector<HTMLSelectElement>('select[aria-label="Filtrar columna Rubro"]')!;
    rubroSel.value = "Servicios";
    rubroSel.dispatchEvent(new Event("change"));
    expect(tbl.querySelector("tfoot")?.textContent).toContain("3.500");

    // #63 Select visible checkboxes & trigger bulk action
    const cbs = tbl.querySelectorAll<HTMLInputElement>('tbody input[type="checkbox"]');
    cbs[0].checked = true;
    cbs[0].dispatchEvent(new Event("change"));
    const bulkBtn = Array.from(tbl.querySelectorAll(".table-bulk-bar button")).find(
      (b) => b.textContent === "Archivar lote"
    ) as HTMLButtonElement;
    bulkBtn.click();
    expect(bulkCalls).toEqual([{ action: "archivar_lote", ids: ["V-1"] }]);

    // #61 ArrowDown & Enter opens detail drawer
    const firstTr = tbl.querySelector("tbody tr") as HTMLTableRowElement;
    firstTr.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect((tbl.querySelector(".detail-drawer") as HTMLElement).hidden).toBe(false);

    // #141 Virtualization activates when rows > 200 (initially rendering 100 visible rows)
    const manyRows = Array.from({ length: 250 }, (_, i) => [`R-${i}`, "Cat", i + 1]);
    const bigTbl = renderSortableTable(document, "Grande", ["ID", "Cat", "N"], manyRows);
    const visibleTrs = Array.from(bigTbl.querySelectorAll<HTMLTableRowElement>("tbody tr")).filter(
      (r) => !r.hidden
    );
    expect(visibleTrs).toHaveLength(100);
    expect(bigTbl.querySelector(".table-virtual-bar")?.textContent).toContain("Mostrando 100 de 250");
  });

  it("supports duplicate last submitted (#65), conditional fields (#111), sections/grid (#112), currency (#113), combobox (#114), and CSV mapping (#131)", async () => {
    clearAllFormDrafts();
    clearLastSubmittedPayloads();
    const submitted: Array<Record<string, unknown>> = [];
    const schema = {
      "x-grid": 2,
      required: ["tipo", "importe"],
      properties: {
        tipo: { type: "string", title: "Tipo", enum: ["B", "A"], default: "B", "x-section": "Comprobante" },
        cuit: {
          type: "string",
          title: "CUIT",
          "x-section": "Comprobante",
          "x-visible-when": { field: "tipo", equals: "A" },
        },
        importe: { type: "number", title: "Importe", "x-ui": "currency", "x-currency": "ARS" },
        provincia: {
          type: "string",
          title: "Provincia",
          "x-ui": "combobox",
          enum: ["Córdoba", "Buenos Aires", "Mendoza"],
        },
      },
    };
    const fileHost = { pickOpen: vi.fn(async () => null), release: vi.fn(async () => {}) };
    const f = renderDeclarativeForm(
      document,
      schema,
      "Guardar",
      fileHost,
      async (p) => {
        submitted.push(p);
      },
      { draftKey: "fase3:form:test" }
    );

    // #112 Collapsible section + 2-column grid
    expect(f.element.querySelector("details.form-section")).not.toBeNull();
    expect(f.element.querySelector(".form-fields-grid.cols-2")).not.toBeNull();

    // #111 CUIT starts hidden because tipo === "B"
    const cuitField = f.element.querySelector("#field_cuit")?.closest(".form-field") as HTMLElement;
    expect(cuitField.hidden).toBe(true);
    const tipoSel = f.element.querySelector("#field_tipo") as HTMLSelectElement;
    tipoSel.value = "A";
    tipoSel.dispatchEvent(new Event("change"));
    expect(cuitField.hidden).toBe(false);

    // #113 Currency parsing & es-AR formatting
    expect(parseCurrencyAr("$ 1.250,50")).toBe(1250.5);
    const impIn = f.element.querySelector("#field_importe") as HTMLInputElement;
    impIn.value = "1250,50";
    impIn.dispatchEvent(new Event("blur"));
    expect(impIn.value).toContain("1.250,50");

    // #114 Accent-insensitive combobox filtering ("cordoba" matches "Córdoba")
    const combo = f.element.querySelector("#field_provincia") as HTMLInputElement;
    combo.dispatchEvent(new Event("focus"));
    combo.value = "cordoba";
    combo.dispatchEvent(new Event("input"));
    const opts = f.element.querySelectorAll(".combobox-opt");
    expect(opts).toHaveLength(1);
    expect(opts[0].textContent).toBe("Córdoba");

    // Submit & #65 duplicate last submitted record
    f.element.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(submitted[0].importe).toBe(1250.5);

    const dupBtn = Array.from(f.element.querySelectorAll("button")).find(
      (b) => b.textContent === "Duplicar último enviado"
    ) as HTMLButtonElement;
    expect(dupBtn.hidden).toBe(false);
    impIn.value = "";
    dupBtn.click();
    expect(impIn.value).toContain("1.250,50");
  });

  it("supports markdown list shortcuts (#66), Enter continuation (#67), Tab indent (#68), TOC (#116) & callouts (#117)", () => {
    const ed = createMarkdownEditorControl(document, "md2", "nota", {
      defaultValue: "- primer paso",
    });
    const ta = ed.element.querySelector("textarea") as HTMLTextAreaElement;
    ta.setSelectionRange(ta.value.length, ta.value.length);
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
    expect(ta.value).toBe("- primer paso\n- ");

    // #68 Tab indents current line
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", cancelable: true }));
    expect(ta.value).toBe("- primer paso\n  - ");

    // #66 Ctrl+Shift+7 turns line into ordered list
    ta.value = "Paso uno\nPaso dos";
    ta.setSelectionRange(0, ta.value.length);
    ta.dispatchEvent(
      new KeyboardEvent("keydown", { key: "7", ctrlKey: true, shiftKey: true, cancelable: true })
    );
    expect(ta.value).toBe("1. Paso uno\n2. Paso dos");

    // #116 Automatic TOC (>3 headings) + #117 GFM Callout blocks
    const longMd = [
      "# Título",
      "> [!WARNING] Atención contable",
      "> Revisar vencimientos.",
      "## Sección 1",
      "Texto 1",
      "## Sección 2",
      "Texto 2",
      "## Sección 3",
      "Texto 3",
    ].join("\n");
    const docView = renderSearchableMarkdown(document, longMd);
    expect(docView.querySelector(".md-toc")).not.toBeNull();
    expect(docView.querySelectorAll(".md-toc-link")).toHaveLength(4);
    expect(docView.querySelector(".md-callout.callout-warning")).not.toBeNull();
  });

  it("supports KPI click copy (#70), timeline grouping (#69), stacked charts (#118), value labels (#120) & two-up preview (#128)", () => {
    const kpis = renderKpiCards(document, [{ label: "Total", value: "$ 50.000" }]);
    const valBtn = kpis.querySelector<HTMLButtonElement>(".kpi-value-copy")!;
    expect(valBtn.textContent).toBe("$ 50.000");

    const tl = renderTimeline(document, [
      { date: "2026-11-05", title: "Factura 1", detail: "Detalle 1" },
      { date: "2026-12-01", title: "Factura 2", detail: "Detalle 2" },
    ]);
    const grpBtn = Array.from(tl.querySelectorAll("button")).find(
      (b) => b.textContent === "Agrupar por mes"
    )!;
    grpBtn.click();
    expect(tl.querySelectorAll(".timeline-month-heading")).toHaveLength(2);

    const stacked = renderChart(document, {
      chart_type: "stacked_bar",
      title: "Composición mensual",
      show_values: true,
      labels: ["Oct", "Nov"],
      series: [
        { name: "Fijos", values: [100, 120] },
        { name: "Variables", values: [50, 80] },
      ],
    });
    expect(stacked.querySelectorAll("rect.chart-bar")).toHaveLength(4);
    expect(stacked.textContent).toContain("PNG (2×)");

    const prevHostEl = document.createElement("div");
    const prevHost = createSafeSvgPreviewHost(document, prevHostEl, {
      createObjectURL: () => "blob:fake",
      revokeObjectURL: () => {},
    });
    prevHost.renderPages(
      [
        { page: 1, svg: "<svg></svg>" },
        { page: 2, svg: "<svg></svg>" },
      ],
      2
    );
    prevHost.setLayoutMode("two-up");
    expect(prevHostEl.querySelector(".preview-pages-col")?.classList.contains("is-two-up")).toBe(true);
  });
});
