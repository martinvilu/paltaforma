/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from "vitest";
import { bindCommandPalette, type PaletteCommand } from "../command-palette";
import {
  buildSampleCsvFromColumns,
  convertCsvDecimalSeparator,
  createMarkdownEditorControl,
  renderCalendarView,
  renderChart,
  renderDeclarativeForm,
  renderKanbanBoard,
  renderSearchableMarkdown,
  renderSortableTable,
  renderVisualizationBlock,
} from "../controls";

describe("Fase 10 QoL (#451–#500) — Ecosistema, vistas avanzadas y productividad profesional", () => {
  it("supports navigable Ctrl+K search history with Alt+ArrowUp / Alt+ArrowDown (#459)", () => {
    const dlg = document.createElement("dialog") as HTMLDialogElement;
    dlg.showModal = vi.fn(() => {
      dlg.setAttribute("open", "");
    });
    dlg.close = vi.fn(() => {
      dlg.removeAttribute("open");
    });
    const input = document.createElement("input");
    const list = document.createElement("ul");
    dlg.append(input, list);
    document.body.appendChild(dlg);

    const ran: string[] = [];
    const cmds: PaletteCommand[] = [
      { id: "c1", label: "Abrir Facturas", category: "App", run: () => { ran.push("c1"); } },
      { id: "c2", label: "Abrir Clientes", category: "App", run: () => { ran.push("c2"); } },
    ];
    const pal = bindCommandPalette(document, dlg, input, list, () => cmds);

    // Execute two distinct searches to populate query history
    pal.open();
    input.value = "facturas";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    pal.open();
    input.value = "clientes";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    expect(ran).toEqual(["c1", "c2"]);

    // Reopen and navigate query history using Alt+ArrowUp / Alt+ArrowDown
    pal.open();
    input.value = "";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true }));
    expect(input.value).toBe("clientes");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true }));
    expect(input.value).toBe("facturas");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true }));
    expect(input.value).toBe("clientes");

    dlg.remove();
  });

  it("renders declarative Kanban board (#461) and monthly Calendar view (#462)", () => {
    const moved: Array<{ id: string; col: string }> = [];
    const kanban = renderKanbanBoard(
      document,
      {
        title: "Tablero de trámites",
        columns: [
          { id: "todo", title: "Pendiente" },
          { id: "done", title: "Terminado" },
        ],
        cards: [{ id: "t1", title: "Presentar IVA", column: "todo", subtitle: "Vence día 20" }],
      },
      (id, toCol) => {
        moved.push({ id, col: toCol });
      }
    );
    document.body.appendChild(kanban);
    expect(kanban.querySelectorAll(".kanban-column").length).toBe(2);
    const moveRight = kanban.querySelector<HTMLButtonElement>(".kanban-move-right");
    expect(moveRight).toBeTruthy();
    moveRight?.click();
    expect(moved).toEqual([{ id: "t1", col: "done" }]);
    kanban.remove();

    const selected: string[] = [];
    const cal = renderCalendarView(
      document,
      {
        title: "Vencimientos",
        year: 2026,
        month: 5,
        events: [{ id: "e1", date: "2026-05-15", title: "Pago monotributo" }],
      },
      (ev) => selected.push(ev.id ?? ev.title)
    );
    document.body.appendChild(cal);
    expect(cal.textContent).toContain("Pago monotributo");
    const pill = cal.querySelector<HTMLButtonElement>(".calendar-event-pill");
    expect(pill).toBeTruthy();
    pill?.click();
    expect(selected).toEqual(["e1"]);
    cal.remove();
  });

  it("supports signature-pad (#463), form presets (#464), CSV decimal converter (#482) and sample CSV generator (#483)", async () => {
    // #482 decimal separator conversion
    expect(convertCsvDecimalSeparator("Concepto;Monto\nA;1.234,56", "comma_to_dot")).toContain("1234.56");
    expect(convertCsvDecimalSeparator("Concepto,Monto\nA,1234.56", "dot_to_comma")).toContain("1234,56");

    // #483 sample CSV from columns
    const sample = buildSampleCsvFromColumns(["fecha", "concepto", "monto"]);
    expect(sample).toContain("fecha,concepto,monto");
    expect(sample.split("\n").length).toBeGreaterThanOrEqual(2);

    // #463 signature-pad & #464 form presets
    const onSubmit = vi.fn();
    const { element, cleanup } = renderDeclarativeForm(
      document,
      {
        type: "object",
        properties: {
          proveedor: { type: "string", title: "Proveedor" },
          firma: { type: "string", title: "Firma de conformidad", "x-ui": "signature-pad" },
        },
      },
      "Guardar",
      { pickOpen: vi.fn(async () => null), release: vi.fn(async () => {}) },
      onSubmit,
      { draftKey: "f10:presets", autoFocusFirst: false }
    );
    document.body.appendChild(element);

    expect(element.querySelector("canvas.signature-pad-canvas")).toBeTruthy();
    const presetBar = element.querySelector(".form-presets-bar");
    expect(presetBar).toBeTruthy();

    await cleanup();
    element.remove();
  });

  it("compares two selected rows side-by-side in data_table (#465)", () => {
    const tbl = renderSortableTable(
      document,
      "Clientes",
      [
        { key: "nombre", label: "Nombre" },
        { key: "saldo", label: "Saldo" },
      ],
      [
        ["Ana", "$ 1.000"],
        ["Beto", "$ 2.500"],
      ],
      { bulkActions: [{ label: "Archivar", action: "archivar" }] }
    );
    document.body.appendChild(tbl);

    const cbs = tbl.querySelectorAll<HTMLInputElement>("tbody input[type='checkbox']");
    expect(cbs.length).toBe(2);
    cbs[0].checked = true;
    cbs[0].dispatchEvent(new Event("change", { bubbles: true }));
    cbs[1].checked = true;
    cbs[1].dispatchEvent(new Event("change", { bubbles: true }));

    const cmpBtn = tbl.querySelector<HTMLButtonElement>(".table-compare-two-btn");
    expect(cmpBtn).toBeTruthy();
    cmpBtn?.click();

    const drawer = tbl.querySelector(".table-compare-drawer, .row-compare-diff");
    expect(drawer).toBeTruthy();
    expect(drawer?.textContent).toContain("Ana");
    expect(drawer?.textContent).toContain("Beto");

    tbl.remove();
  });

  it("supports Markdown slides mode (#466), editor paragraph focus mode (#468) and word goal bar (#469)", () => {
    // #466 Slides presentation mode on Markdown separated by ---
    const mdEl = renderSearchableMarkdown(
      document,
      "# Diapositiva 1\n\nIntro\n\n---\n\n# Diapositiva 2\n\nDetalle",
      { title: "Presentación" }
    );
    document.body.appendChild(mdEl);
    const btnSlides = Array.from(mdEl.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Presentación")
    );
    expect(btnSlides).toBeTruthy();
    btnSlides?.click();
    const overlay = document.querySelector(".md-slides-overlay");
    expect(overlay).toBeTruthy();
    expect(overlay?.textContent).toContain("1 / 2");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(overlay?.textContent).toContain("2 / 2");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.querySelector(".md-slides-overlay")).toBeNull();
    mdEl.remove();

    // #468 focus mode & #469 word goal bar in markdown-editor
    const ed = createMarkdownEditorControl(document, "f10-md", "cuerpo", {
      defaultValue: "Hola mundo uno dos tres",
      wordGoal: 10,
    });
    document.body.appendChild(ed.element);
    const focusBtn = Array.from(ed.element.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Enfoque")
    );
    expect(focusBtn).toBeTruthy();
    focusBtn?.click();
    expect(ed.element.classList.contains("is-focus-mode")).toBe(true);

    const goalProgress = ed.element.querySelector<HTMLProgressElement>("progress.md-word-goal-bar");
    expect(goalProgress).toBeTruthy();
    expect(goalProgress?.max).toBe(10);
    expect(goalProgress?.value).toBe(5);
    ed.element.remove();
  });

  it("renders flowchart & bar-race pure SVG diagrams (#467) and customizable dashboard layout (#470)", () => {
    // #467 flowchart & bar-race SVG diagrams
    const flow = renderChart(document, {
      chart_type: "flowchart",
      title: "Flujo de facturación",
      nodes: [
        { id: "n1", label: "Borrador" },
        { id: "n2", label: "Aprobada" },
        { id: "n3", label: "Cobrada" },
      ],
      edges: [
        { from: "n1", to: "n2" },
        { from: "n2", to: "n3" },
      ],
    });
    expect(flow.querySelector("svg")).toBeTruthy();
    expect(flow.textContent).toContain("Aprobada");

    const race = renderChart(document, {
      chart_type: "bar-race",
      title: "Top Rubros",
      data: [
        { label: "Servicios", value: 450 },
        { label: "Insumos", value: 280 },
      ],
    });
    expect(race.querySelector("svg")).toBeTruthy();
    expect(race.textContent).toContain("Servicios");

    // #470 Customizable dashboard: hide & reorder cards
    const dash = renderVisualizationBlock(document, {
      type: "dashboard",
      title: "Panel Principal",
      dashboard_id: "f10-dash-test",
      blocks: [
        { type: "kpi_grid", title: "Indicadores", items: [{ label: "Total", value: "100" }] },
        { type: "callout", title: "Aviso", text: "Todo al día" },
      ],
    });
    document.body.appendChild(dash);
    const ctrls = dash.querySelectorAll(".dashboard-card-controls");
    expect(ctrls.length).toBe(2);
    const hideBtn = Array.from(ctrls[0].querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Ocultar"
    );
    expect(hideBtn).toBeTruthy();
    hideBtn?.click();
    expect(dash.querySelectorAll(".dashboard-card-controls").length).toBe(1);
    dash.remove();
  });
});
