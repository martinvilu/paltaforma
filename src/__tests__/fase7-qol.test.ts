/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from "vitest";
import {
  createMarkdownEditorControl,
  createTextareaControl,
  parseTsvTable,
  renderChart,
  renderDeclarativeForm,
  renderSortableTable,
  renderVisualizationBlock,
} from "../controls";

describe("Fase 7 QoL (#301–#350) — Controles, Markdown y Visualización", () => {
  it("supports rating (#312), duration HH:MM (#313) and Excel/Sheets TSV table paste (#314)", async () => {
    const parsed = parseTsvTable("Producto\tCantidad\tPrecio\nYerba\t2\t4500\nCafé\t1\t8200\n");
    expect(parsed.headers).toEqual(["Producto", "Cantidad", "Precio"]);
    expect(parsed.rows).toEqual([
      ["Yerba", "2", "4500"],
      ["Café", "1", "8200"],
    ]);

    const onSubmit = vi.fn();
    const { element } = renderDeclarativeForm(
      document,
      {
        type: "object",
        properties: {
          puntaje: { type: "integer", title: "Calificación", "x-ui": "rating", maximum: 5 },
          tiempo: { type: "string", title: "Duración", "x-ui": "duration", default: "01:30" },
          archivo: {
            type: "string",
            title: "Planilla",
            "x-ui": "file-picker",
            "x-accept": [".csv"],
          },
        },
      },
      "Guardar",
      {
        pickOpen: vi.fn(async () => null),
        release: vi.fn(async () => {}),
      },
      onSubmit,
      { autoFocusFirst: false }
    );
    document.body.appendChild(element);

    // #312: Select 4 stars via keyboard ArrowRight & direct key press
    const stars = element.querySelectorAll<HTMLButtonElement>(".rating-star-btn");
    expect(stars.length).toBe(5);
    stars[0].click();
    stars[0].dispatchEvent(new KeyboardEvent("keydown", { key: "4", bubbles: true }));

    // #313: Set duration to 2h 45m
    const hIn = element.querySelector<HTMLInputElement>(".duration-hours")!;
    const mIn = element.querySelector<HTMLInputElement>(".duration-minutes")!;
    hIn.value = "2";
    mIn.value = "45";

    // #314: Paste TSV table into fallback textarea and apply
    const pasteBtn = Array.from(element.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Pegar tabla")
    )!;
    pasteBtn.click();
    const pasteArea = element.querySelector<HTMLTextAreaElement>(".tsv-paste-box textarea")!;
    pasteArea.value = "Item\tMonto\nHosting\t12000";
    const applyPasteBtn = element.querySelector<HTMLButtonElement>(".tsv-paste-box button")!;
    applyPasteBtn.click();

    element.dispatchEvent(new Event("submit", { cancelable: true }));
    await Promise.resolve();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const payload = onSubmit.mock.calls[0][0];
    expect(payload.puntaje).toBe(4);
    expect(payload.tiempo).toBe("02:45");
    expect(payload.archivo_pasted_table).toMatchObject({
      headers: ["Item", "Monto"],
      rows: [["Hosting", "12000"]],
    });
    element.remove();
  });

  it("supports inline cell editing (#311) and pagination with rows/page + jump to page N (#315)", async () => {
    const onCellEdit = vi.fn();
    const rows = Array.from({ length: 65 }, (_, i) => [i + 1, `Nota ${i + 1}`, (i + 1) * 100]);

    const tbl = renderSortableTable(
      document,
      "Movimientos",
      [
        { key: "id", label: "ID" },
        { key: "nota", label: "Nota", editable: true, edit_action: "guardar_nota" },
        { key: "monto", label: "Monto", format: "number" },
      ],
      rows,
      {
        paginated: true,
        pageSize: 25,
        onCellEdit,
      }
    );
    document.body.appendChild(tbl);

    const visibleRowsCount = () =>
      Array.from(tbl.querySelectorAll<HTMLTableRowElement>("tbody tr")).filter((r) => !r.hidden).length;

    expect(visibleRowsCount()).toBe(25);
    expect(tbl.querySelector(".table-page-info")?.textContent).toContain("Página 1 de 3");

    // #315: Jump directly to page 3 (last 15 rows)
    const jumpIn = tbl.querySelector<HTMLInputElement>(".table-page-jump")!;
    jumpIn.value = "3";
    jumpIn.dispatchEvent(new Event("change", { bubbles: true }));
    expect(visibleRowsCount()).toBe(15);
    expect(tbl.querySelector(".table-page-info")?.textContent).toContain("Página 3 de 3");

    // Change rows per page to 50
    const sizeSel = tbl.querySelector<HTMLSelectElement>(".table-page-size")!;
    sizeSel.value = "50";
    sizeSel.dispatchEvent(new Event("change", { bubbles: true }));
    expect(visibleRowsCount()).toBe(50);

    // #311: Double-click editable cell to edit inline and commit with Enter
    const firstEditableTd = tbl.querySelector<HTMLTableCellElement>("tbody tr td.cell-editable")!;
    firstEditableTd.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const editor = firstEditableTd.querySelector<HTMLInputElement>("input.cell-inline-editor")!;
    expect(editor).toBeTruthy();
    editor.value = "Nota editada inline";
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    expect(firstEditableTd.textContent).toBe("Nota editada inline");
    expect(onCellEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        column: "nota",
        old_value: "Nota 1",
        new_value: "Nota editada inline",
        action: "guardar_nota",
      })
    );
    tbl.remove();
  });

  it("supports slash snippets (#316), spellcheck es-AR toggle (#317), Ctrl+H find/replace (#318) and split resizer (#305)", () => {
    const md = createMarkdownEditorControl(document, "md1", "cuerpo", {
      defaultValue: "Hola mundo. Mundo feliz.",
      defaultMode: "split",
    });
    document.body.appendChild(md.element);

    const ta = md.element.querySelector<HTMLTextAreaElement>("textarea.md-textarea")!;
    expect(ta.lang).toBe("es-AR");
    expect(ta.spellcheck).toBe(true);

    // #317: Toggle spellcheck
    const spellBtn = Array.from(md.element.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Ortografía")
    )!;
    spellBtn.click();
    expect(ta.spellcheck).toBe(false);

    // #318: Open Find/Replace via Ctrl+H and replace all
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "h", ctrlKey: true, bubbles: true }));
    const findBar = md.element.querySelector<HTMLElement>(".editor-find-bar")!;
    expect(findBar.hidden).toBe(false);
    const findIn = findBar.querySelector<HTMLInputElement>(".editor-find-input")!;
    const replIn = findBar.querySelector<HTMLInputElement>(".editor-replace-input")!;
    findIn.value = "mundo";
    findIn.dispatchEvent(new Event("input", { bubbles: true }));
    replIn.value = "palta";
    const btnReplAll = Array.from(findBar.querySelectorAll("button")).find(
      (b) => b.textContent === "Reemplazar todo"
    )!;
    btnReplAll.click();
    expect(md.getValue()).toBe("Hola palta. palta feliz.");

    // #316: Slash menu opens on `/` and inserts snippet
    ta.value = "/";
    ta.setSelectionRange(1, 1);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    const slashMenu = md.element.querySelector<HTMLElement>(".md-slash-menu")!;
    expect(slashMenu.hidden).toBe(false);
    slashMenu.querySelector<HTMLButtonElement>("button")!.click();
    expect(md.getValue()).toContain("Acta de reunión");

    // #305: Split resizer present and keyboard adjustable
    const resizer = md.element.querySelector<HTMLElement>(".md-split-resizer")!;
    expect(resizer.getAttribute("role")).toBe("separator");
    resizer.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(md.element.querySelector<HTMLElement>(".md-workspace")!.style.getPropertyValue("--md-split-left")).toBe(
      "55.0%"
    );

    // Also verify Ctrl+H + spellcheck on plain textarea control
    const plain = createTextareaControl(document, "ta1", "notas", {
      defaultValue: "foo bar foo",
    });
    const plainTa = plain.element.querySelector("textarea")!;
    expect(plainTa.lang).toBe("es-AR");
    plainTa.dispatchEvent(new KeyboardEvent("keydown", { key: "h", ctrlKey: true, bubbles: true }));
    expect(plain.element.querySelector<HTMLElement>(".editor-find-bar")!.hidden).toBe(false);

    md.element.remove();
  });

  it("supports paired period comparison bars (#319) and pinned dashboard summary cards (#320)", () => {
    const chart = renderChart(document, {
      chart_type: "bar",
      title: "Ventas vs. mes anterior",
      unit: " ARS",
      current_label: "Dic",
      previous_label: "Nov",
      data: [
        { label: "Sem 1", value: 120, previous_value: 100 },
        { label: "Sem 2", value: 90, previous_value: 100 },
      ],
    });
    const prevBars = chart.querySelectorAll("rect.chart-bar-previous");
    expect(prevBars.length).toBe(2);
    expect(prevBars[0].querySelector("title")?.textContent).toContain("+20.0%");
    expect(prevBars[1].querySelector("title")?.textContent).toContain("-10.0%");

    // #320: Pinned KPI block inside dashboard
    const dash = renderVisualizationBlock(document, {
      type: "dashboard",
      title: "Tablero",
      blocks: [
        {
          type: "cards",
          pinned: true,
          items: [{ label: "Saldo", value: "$ 10.000" }],
        },
        {
          type: "key_value",
          items: [{ label: "Estado", value: "Al día" }],
        },
      ],
    });
    const pinned = dash.querySelector(".viz-block-pinned");
    expect(pinned).toBeTruthy();
    const pinBtn = pinned!.querySelector<HTMLButtonElement>(".viz-pin-btn")!;
    expect(pinBtn.getAttribute("aria-pressed")).toBe("true");
    pinBtn.click();
    expect(pinned!.classList.contains("viz-block-pinned")).toBe(false);
  });
});
