// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { extractInitials, matchesInitials } from "../command-palette";
import { evaluatePasswordStrength, generateSpanishPassphrase } from "../password-strength";
import { renderDeclarativeForm } from "../controls/inputs";
import { createMarkdownEditorControl } from "../controls/text-editor";
import { renderVisualizationBlock } from "../controls/visualization";

const noopFileHost = {
  pickOpen: async () => [],
  release: async () => {},
};

describe("Fase 4 QoL (#157, #161-#171, #185, #194)", () => {
  it("#157: busca por siglas o iniciales en Ctrl+K", () => {
    expect(extractInitials("Estudio & Facturación")).toBe("ef");
    expect(extractInitials("Mis datos")).toBe("md");
    expect(matchesInitials("Estudio & Facturación", "ef")).toBe(true);
    expect(matchesInitials("Mis datos", "md")).toBe(true);
    expect(matchesInitials("Mis datos", "xyz")).toBe(false);
  });

  it("#171: genera frases de contraseña en español seguras", () => {
    const phrase = generateSpanishPassphrase(4);
    expect(phrase.length).toBeGreaterThanOrEqual(16);
    const strength = evaluatePasswordStrength(phrase);
    expect(strength.level).toBe("strong");
  });

  it("#161: control date-range soporta presets de período", async () => {
    let submitted: Record<string, unknown> | null = null;
    const { element } = renderDeclarativeForm(
      document,
      {
        type: "object",
        properties: {
          periodo: { type: "object", title: "Período", "x-ui": "date-range" },
        },
      },
      "Consultar",
      noopFileHost,
      async (payload) => {
        submitted = payload;
      }
    );
    const presetButtons = Array.from(
      element.querySelectorAll<HTMLButtonElement>(".date-range-presets button")
    );
    expect(presetButtons.length).toBeGreaterThanOrEqual(4);
    presetButtons[0].click(); // Hoy
    element.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));

    const val = (submitted as any)?.periodo as { from: string; to: string };
    expect(val.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(val.to).toBe(val.from);
  });

  it("#162: control repeater agrega, reordena y elimina ítems", async () => {
    let submitted: Record<string, unknown> | null = null;
    const { element } = renderDeclarativeForm(
      document,
      {
        type: "object",
        properties: {
          items: {
            type: "array",
            title: "Ítems",
            "x-ui": "repeater",
            items: {
              type: "object",
              properties: {
                concepto: { type: "string", title: "Concepto" },
                monto: { type: "number", title: "Monto" },
              },
            },
          },
        },
      },
      "Guardar",
      noopFileHost,
      async (payload) => {
        submitted = payload;
      }
    );

    // Repeater starts with 1 row; add 1 more for 2 rows total
    const btnAdd = Array.from(element.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("Agregar")
    )!;
    btnAdd.click();

    const textInputs = Array.from(element.querySelectorAll<HTMLInputElement>('input[type="text"]'));
    expect(textInputs.length).toBe(2);
    textInputs[0].value = "Primero";
    textInputs[0].dispatchEvent(new Event("input"));
    textInputs[1].value = "Segundo";
    textInputs[1].dispatchEvent(new Event("input"));

    // Move second row up
    const upBtns = Array.from(element.querySelectorAll<HTMLButtonElement>('button[title*="Subir"]'));
    upBtns[1].click();

    element.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
    let rows = (submitted as any)?.items as Array<{ concepto: string }>;
    expect(rows.map((r) => r.concepto)).toEqual(["Segundo", "Primero"]);

    // Delete first row
    const delBtns = Array.from(
      element.querySelectorAll<HTMLButtonElement>('button[title*="Eliminar"]')
    );
    delBtns[0].click();

    element.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
    rows = (submitted as any)?.items as Array<{ concepto: string }>;
    expect(rows.map((r) => r.concepto)).toEqual(["Primero"]);
  });

  it("#185: file-picker en modo múltiple reemplaza archivos duplicados por nombre sin duplicar", async () => {
    let pickCount = 0;
    let submitted: Record<string, unknown> | null = null;
    const { element } = renderDeclarativeForm(
      document,
      {
        type: "object",
        properties: {
          adjuntos: {
            type: "array",
            title: "Adjuntos",
            "x-ui": "file-picker",
            "x-multiple": true,
          },
        },
      },
      "Subir",
      {
        pickOpen: async () => {
          pickCount += 1;
          return [
            {
              file_handle: `fh_${pickCount}`,
              display_name: "factura.pdf",
              extension: ".pdf",
              size_bytes: 1000 * pickCount,
              mime_guess: "application/pdf",
            },
          ];
        },
        release: async () => {},
      },
      async (payload) => {
        submitted = payload;
      }
    );

    const pickBtn = Array.from(element.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("Elegir")
    )!;
    pickBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    pickBtn.click();
    await new Promise((r) => setTimeout(r, 0));

    element.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));

    const items = (submitted as any)?.adjuntos as Array<{ file_handle: string }>;
    expect(items.map((x) => x.file_handle)).toEqual(["fh_2"]);
    expect(element.textContent).toContain("Reemplazado duplicado");
  });

  it("#166, #167 y #168: editor Markdown con undo/redo, 3 modos e inserción guiada de tablas", () => {
    const ed = createMarkdownEditorControl(document, "md-test", "texto", {
      defaultValue: "Hola mundo",
    });
    const ta = ed.element.querySelector("textarea")!;
    const buttons = Array.from(ed.element.querySelectorAll<HTMLButtonElement>("button"));

    // #167: 3 modes
    const modeLabels = buttons.map((b) => b.textContent);
    expect(modeLabels).toContain("Solo escritura");
    expect(modeLabels).toContain("Dividida");
    expect(modeLabels).toContain("Solo lectura");

    // #168: Guided table insertion via <details class="md-table-picker">
    const tblSummary = ed.element.querySelector<HTMLElement>(".md-table-picker summary")!;
    expect(tblSummary.textContent).toBe("Tabla");
    const insertTblBtn = ed.element.querySelector<HTMLButtonElement>(".md-table-popover .btn-primary")!;
    insertTblBtn.click();
    expect(ta.value).toContain("| Col 1 | Col 2 | Col 3 |");

    // #166: Undo restores previous value cleanly via Ctrl+Z
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
    expect(ta.value).toBe("Hola mundo");
  });

  it("#163, #164, #165: tabla interactiva con resize, columna fija, rowStyle y badgeMap", () => {
    const el = renderVisualizationBlock(document, {
      type: "table",
      title: "Facturas",
      columns: ["Número", "Estado", "Importe"],
      rows: [
        ["F-001", "vencida", 12000],
        ["F-002", "pagada", 25000],
      ],
      stickyFirstColumn: true,
      rowStyle: [
        { column: 1, equals: "vencida", tone: "danger" },
        { column: 1, equals: "pagada", tone: "positive" },
      ],
      badgeMap: {
        vencida: "danger",
        pagada: "positive",
      },
    });
    expect(el.querySelectorAll(".col-resize-handle").length).toBe(3);
    expect(el.querySelector(".data-table")?.classList.contains("is-sticky-first-col")).toBe(true);
    expect(el.querySelector("tr.row-tone-danger")).not.toBeNull();
    expect(el.querySelector("tr.row-tone-positive")).not.toBeNull();
    expect(el.querySelector(".cell-badge")?.textContent).toBeTruthy();
  });

  it("#169, #170 y #194: gráficos scatter, combo, zoom temporal y tabla sr-only accesible", () => {
    const scatterEl = renderVisualizationBlock(document, {
      type: "chart",
      chart_type: "scatter",
      title: "Dispersión",
      points: [
        { label: "A", x: 10, y: 20 },
        { label: "B", x: 30, y: 50 },
      ],
    });
    expect(scatterEl.querySelectorAll("circle").length).toBe(2);
    expect(scatterEl.querySelector("table.sr-only")?.textContent).toContain("Dispersión");

    const comboEl = renderVisualizationBlock(document, {
      type: "chart",
      chart_type: "combo",
      title: "Ventas vs Margen",
      data: [
        { label: "Ene", value: 100 },
        { label: "Feb", value: 140 },
        { label: "Mar", value: 120 },
      ],
      line_label: "Margen",
      line_values: [20, 35, 30],
    });
    expect(comboEl.querySelectorAll("rect").length).toBe(3);
    expect(comboEl.querySelectorAll("polyline").length).toBe(1);
    expect(comboEl.querySelector("table.sr-only")).not.toBeNull();

    const lineEl = renderVisualizationBlock(document, {
      type: "chart",
      chart_type: "line",
      title: "Serie larga",
      data: [
        { label: "1", value: 1 },
        { label: "2", value: 2 },
        { label: "3", value: 3 },
        { label: "4", value: 4 },
        { label: "5", value: 5 },
        { label: "6", value: 6 },
        { label: "7", value: 7 },
      ],
    });
    const zoomBtns = Array.from(lineEl.querySelectorAll<HTMLButtonElement>(".chart-zoom-bar button"));
    expect(zoomBtns.some((b) => b.textContent?.includes("Últimos 3"))).toBe(true);
    const last3Btn = zoomBtns.find((b) => b.textContent?.includes("Últimos 3"))!;
    last3Btn.click();
    expect(lineEl.querySelectorAll("circle").length).toBe(3);
  });
});
