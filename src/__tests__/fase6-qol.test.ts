/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from "vitest";
import {
  bindCommandPalette,
  filterPaletteCommands,
  levenshteinDistance,
  matchesFuzzyTypo,
  parsePaletteQuickArg,
  type PaletteCommand,
} from "../command-palette";
import {
  createMarkdownEditorControl,
  renderCalendarHeatmap,
  renderDeclarativeForm,
  renderFunnelChart,
  renderGaugeChart,
  renderSafeMarkdown,
  renderSearchableMarkdown,
  renderSortableTable,
  renderVisualizationBlock,
} from "../controls";

describe("Fase 6 QoL (#251–#300) — Frontend, Controles y Paleta", () => {
  it("supports typo-tolerant Levenshtein search (#253), quick args (#257) and profile drill-down (#258)", async () => {
    expect(levenshteinDistance("facturacion", "facturacin")).toBe(1);
    expect(matchesFuzzyTypo("Estudio & Facturación", "Facutracion")).toBe(true);
    expect(matchesFuzzyTypo("Gestor de Gastos", "Gastso")).toBe(true);
    expect(matchesFuzzyTypo("Gestor de Gastos", "zzzzzz")).toBe(false);

    expect(parsePaletteQuickArg("> buscar factura 0042")).toEqual({
      cmdTerm: "buscar",
      arg: "factura 0042",
    });

    const onArg = vi.fn();
    const onSub = vi.fn();
    const cmds: PaletteCommand[] = [
      {
        id: "app:fact",
        label: "Abrir Facturación",
        category: "App",
        run: vi.fn(),
        getSubCommands: () => [
          { id: "p:estudio", label: "Estudio Contable", category: "Perfil", run: onSub },
        ],
      },
      {
        id: "act:buscar",
        label: "Buscar comprobante",
        category: "Módulo",
        actionToken: "buscar",
        run: vi.fn(),
        runWithArg: onArg,
      },
    ];

    const matched = filterPaletteCommands(cmds, "> buscar factura 0042");
    expect(matched.length).toBe(1);
    await matched[0].run();
    expect(onArg).toHaveBeenCalledWith("factura 0042");

    // #258: ArrowRight expands profiles sub-menu inside palette
    const dlg = document.createElement("dialog") as HTMLDialogElement;
    (dlg as any).showModal = () => {
      dlg.setAttribute("open", "");
    };
    (dlg as any).close = () => {
      dlg.removeAttribute("open");
    };
    const inp = document.createElement("input");
    const ul = document.createElement("ul");
    document.body.append(dlg, inp, ul);
    const pal = bindCommandPalette(document, dlg, inp, ul, () => cmds);
    pal.open();
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(ul.textContent).toContain("Estudio Contable");
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(onSub).toHaveBeenCalledTimes(1);
  });

  it("supports multi-step stepper forms (#261), autocomplete (#262) and CSV preview controls (#282)", async () => {
    const onSubmit = vi.fn();
    const onAutocomplete = vi.fn(async (_action: string, q: string) => [
      { value: `${q}-ACME`, label: `${q} — ACME S.A.` },
    ]);
    const previewCsv = vi.fn(async () => ({
      display_name: "ventas.csv",
      delimiter: ";",
      detected_encoding: "utf-16le",
      headers: ["Cliente", "Total"],
      rows: [["Sofía", "1500"]],
    }));

    const { element } = renderDeclarativeForm(
      document,
      {
        type: "object",
        "x-ui": "stepper",
        "x-steps": ["Datos básicos", "Confirmación"],
        required: ["cliente", "archivo"],
        properties: {
          cliente: {
            type: "string",
            title: "Cliente",
            "x-step": 1,
            "x-ui": "autocomplete",
            "x-action": "buscar_clientes",
          },
          archivo: {
            type: "string",
            title: "Archivo CSV",
            "x-step": 2,
            "x-ui": "file-picker",
            "x-accept": [".csv"],
          },
        },
      },
      "Guardar",
      {
        pickOpen: async () => ({
          file_handle: "fh_1",
          display_name: "ventas.csv",
          extension: ".csv",
          size_bytes: 120,
          mime_guess: "text/csv",
        }),
        release: async () => {},
        previewCsv,
      },
      onSubmit,
      { onAutocomplete, autoFocusFirst: false }
    );
    document.body.appendChild(element);

    expect(element.querySelector(".stepper-label")?.textContent).toContain("Paso 1 de 2");
    const nextBtn = Array.from(element.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Siguiente")
    )!;

    // Cannot advance with empty required field on step 1
    nextBtn.click();
    expect(element.querySelector(".stepper-label")?.textContent).toContain("Paso 1 de 2");

    // #262: Autocomplete debounces 250ms and renders listbox suggestions
    const acInput = element.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    acInput.value = "Sof";
    acInput.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 290));
    expect(onAutocomplete).toHaveBeenCalledWith("buscar_clientes", "Sof");
    const opt = element.querySelector<HTMLElement>(".autocomplete-item");
    expect(opt?.textContent).toContain("ACME");
    opt?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(acInput.value).toBe("Sof-ACME");

    // Now advance to step 2 and pick CSV to verify delimiter/encoding selects (#282)
    nextBtn.click();
    expect(element.querySelector(".stepper-label")?.textContent).toContain("Paso 2 de 2");
    const pickBtn = Array.from(element.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Elegir archivo")
    )!;
    pickBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    const delimSel = element.querySelector<HTMLSelectElement>(".csv-delim-select");
    const encSel = element.querySelector<HTMLSelectElement>(".csv-encoding-select");
    expect(delimSel).not.toBeNull();
    expect(encSel).not.toBeNull();
    delimSel!.value = "|";
    delimSel!.dispatchEvent(new Event("change", { bubbles: true }));
    expect(previewCsv).toHaveBeenLastCalledWith("fh_1", { delimiter: "|", encoding: undefined });
  });

  it("supports group_by collapsible subtotals (#263), Shift+Click range select (#264) and filter presets (#265)", () => {
    const tbl = renderSortableTable(
      document,
      "Gastos",
      [
        { key: "id", label: "ID" },
        { key: "cat", label: "Categoría" },
        { key: "monto", label: "Monto", format: "currency" },
      ],
      [
        [1, "Oficina", 1000],
        [2, "Oficina", 2500],
        [3, "Viáticos", 800],
        [4, "Viáticos", 1200],
      ],
      {
        storageKey: "fase6_test_gastos",
        groupBy: "cat",
        bulkActions: [{ label: "Archivar", action: "archivar", id_column: 0 }],
        onBulkAction: vi.fn(),
      }
    );
    document.body.appendChild(tbl);

    // #263: Collapsible group header rows with numeric subtotals
    const groupBtns = tbl.querySelectorAll<HTMLButtonElement>(".table-group-toggle");
    expect(groupBtns.length).toBe(2);
    expect(groupBtns[0].textContent).toContain("Oficina (2)");
    groupBtns[0].click();
    expect(tbl.querySelectorAll(".table-group-toggle")[0].getAttribute("aria-expanded")).toBe("false");
    // Re-expand for selection check
    tbl.querySelectorAll<HTMLButtonElement>(".table-group-toggle")[0].click();

    // #264: Shift+Click selects contiguous row range
    const cbs = tbl.querySelectorAll<HTMLInputElement>('tbody input[type="checkbox"]');
    expect(cbs.length).toBe(4);
    cbs[0].click();
    cbs[2].dispatchEvent(new MouseEvent("click", { shiftKey: true, bubbles: true }));
    expect(cbs[0].checked).toBe(true);
    expect(cbs[1].checked).toBe(true);
    expect(cbs[2].checked).toBe(true);

    // #265: Saved filter presets dropdown exists
    expect(tbl.querySelector(".table-presets-picker summary")?.textContent).toContain("Vistas guardadas");
  });

  it("supports Markdown PDF export (#266), footnotes & deflists (#267), typewriter mode (#268), heatmap (#269), funnel & gauge (#270)", async () => {
    // #267: Safe footnotes and definition lists without raw HTML
    const mdFrag = renderSafeMarkdown(
      document,
      "Texto con referencia[^1].\n\nPalta\n: Fruta cremosa y plataforma de apps.\n\n[^1]: Nota al pie segura."
    );
    const mdWrap = document.createElement("div");
    mdWrap.appendChild(mdFrag);
    expect(mdWrap.querySelector("dl.md-deflist dt")?.textContent).toBe("Palta");
    expect(mdWrap.querySelector("dl.md-deflist dd")?.textContent).toContain("Fruta cremosa");
    expect(mdWrap.querySelector("sup.md-fn-ref a")?.textContent).toBe("[1]");
    expect(mdWrap.querySelector("section.md-footnotes li")?.textContent).toContain("Nota al pie segura.");

    // #266: Searchable Markdown native Imprimir / PDF button
    const onExportPdf = vi.fn();
    const smd = renderSearchableMarkdown(document, "# Informe\n\nDetalle.", {
      title: "Informe mensual",
      onExportPdf,
    });
    const pdfBtn = Array.from(smd.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Imprimir / PDF")
    )!;
    pdfBtn.click();
    expect(onExportPdf).toHaveBeenCalledWith("Informe mensual", "# Informe\n\nDetalle.");

    // #268: Typewriter scrolling mode toggle in markdown-editor
    const ed = createMarkdownEditorControl(document, "md_f6", "md_f6", { defaultValue: "Línea 1\nLínea 2" });
    const twBtn = Array.from(ed.element.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Máquina de escribir")
    )!;
    twBtn.click();
    expect(twBtn.getAttribute("aria-pressed")).toBe("true");
    expect(ed.element.querySelector("textarea")?.classList.contains("typewriter-active")).toBe(true);

    // #269 & #270: Calendar heatmap, Funnel & Gauge SVGs
    const hm = renderCalendarHeatmap(document, {
      title: "Actividad diaria",
      data: [
        { date: "2026-03-01", value: 0 },
        { date: "2026-03-02", value: 5 },
        { date: "2026-03-03", value: 12 },
      ],
    });
    expect(hm.querySelectorAll("rect.heatmap-cell").length).toBe(3);

    const fnl = renderFunnelChart(document, {
      title: "Embudo comercial",
      data: [
        { label: "Consultas", value: 100 },
        { label: "Presupuestos", value: 45 },
        { label: "Facturas", value: 20 },
      ],
    });
    expect(fnl.querySelectorAll("polygon.funnel-stage").length).toBe(3);

    const gg = renderGaugeChart(document, {
      title: "Meta mensual",
      value: 82,
      min: 0,
      max: 100,
      unit: "%",
    });
    expect(gg.querySelector(".gauge-value-label")?.textContent).toBe("82%");

    // Declarative renderVisualizationBlock dispatches all 3 new types
    expect(
      renderVisualizationBlock(document, { type: "gauge", title: "Avance", value: 50 }).querySelector("svg.gauge-svg")
    ).not.toBeNull();
  });
});
