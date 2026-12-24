// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderDeclarativeForm } from "../controls/inputs";
import { createMarkdownEditorControl } from "../controls/text-editor";
import { buildDashboardTextSummary, renderVisualizationBlock } from "../controls/visualization";

const noopFileHost = {
  pickOpen: async () => [],
  release: async () => {},
};

describe("Fase 5 QoL (#211-#220)", () => {
  it("#211 y #212: confirmación inline en row_actions (confirm: true) y máscara de privacidad (masked: true)", () => {
    const called: string[] = [];
    let copiedMd = "";
    const el = renderVisualizationBlock(
      document,
      {
        type: "table",
        title: "Clientes",
        columns: [
          { key: "id", label: "ID" },
          { key: "cuit", label: "CUIT", masked: true },
        ],
        rows: [[1, "20-30405060-7"]],
        row_actions: [{ label: "Eliminar", action: "borrar", tone: "danger", confirm: true }],
      },
      {
        onRowAction: (action) => {
          called.push(action);
        },
        onCopy: (txt) => {
          copiedMd = txt;
        },
      }
    );

    // #212 Masked cell starts hidden as •••• 60-7 and toggles on click
    const maskedVal = el.querySelector<HTMLElement>(".masked-cell-value")!;
    expect(maskedVal.textContent).toBe("•••• 60-7");
    const eyeBtn = el.querySelector<HTMLButtonElement>(".masked-toggle-btn")!;
    eyeBtn.click();
    expect(maskedVal.textContent).toBe("20-30405060-7");
    eyeBtn.click();
    expect(maskedVal.textContent).toBe("•••• 60-7");

    // #211 Confirm: true requires two clicks
    const delBtn = Array.from(el.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "Eliminar"
    )!;
    delBtn.click();
    expect(called).toEqual([]);
    expect(delBtn.textContent).toContain("Confirmar");
    delBtn.click();
    expect(called).toEqual(["borrar"]);

    // #215 Export visible table as Markdown (preserving privacy mask)
    const mdBtn = Array.from(el.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("Copiar Markdown")
    )!;
    mdBtn.click();
    expect(copiedMd).toContain("| ID | CUIT |");
    expect(copiedMd).toContain("•••• 60-7");
  });

  it("#213: validación cruzada declarativa x-greater-than y x-matches", async () => {
    const submitted: Record<string, unknown>[] = [];
    const { element } = renderDeclarativeForm(
      document,
      {
        type: "object",
        required: ["desde", "hasta", "clave", "confirmar"],
        properties: {
          desde: { type: "string", format: "date", title: "Fecha desde", default: "2026-12-20" },
          hasta: {
            type: "string",
            format: "date",
            title: "Fecha hasta",
            default: "2026-12-10",
            "x-greater-than": "desde",
          },
          clave: { type: "string", title: "Clave", default: "secreto" },
          confirmar: {
            type: "string",
            title: "Confirmación",
            default: "otra",
            "x-matches": "clave",
          },
        },
      },
      "Guardar",
      noopFileHost,
      async (p) => {
        submitted.push(p);
      }
    );

    element.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(submitted.length).toBe(0);
    expect(element.textContent).toContain("Debe ser mayor o igual que");
    expect(element.textContent).toContain("Debe coincidir exactamente con");

    // Fix both values -> submits cleanly
    const hastaIn = element.querySelector<HTMLInputElement>('input[name="hasta"]')!;
    const confIn = element.querySelector<HTMLInputElement>('input[name="confirmar"]')!;
    hastaIn.value = "2026-12-25";
    confIn.value = "secreto";
    element.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(submitted.length).toBe(1);
  });

  it("#216: historial de borradores recientes en sesión de markdown-editor", () => {
    const ed = createMarkdownEditorControl(document, "md-hist", "doc", {
      defaultValue: "Párrafo inicial completo de prueba para el historial.",
    });
    const ta = ed.element.querySelector("textarea")!;
    ta.value = "Borrado accidental";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.dispatchEvent(new Event("blur"));

    const draftButtons = Array.from(
      ed.element.querySelectorAll<HTMLButtonElement>(".md-draft-item")
    );
    expect(draftButtons.length).toBeGreaterThanOrEqual(2);
    // Oldest button (last in reversed list) restores initial paragraph
    draftButtons[draftButtons.length - 1].click();
    expect(ta.value).toBe("Párrafo inicial completo de prueba para el historial.");
  });

  it("#217, #218, #219 y #220: bloque diff, KPI sparkline, anotaciones en línea y resumen de dashboard", () => {
    const diffEl = renderVisualizationBlock(document, {
      type: "diff",
      title: "Cambios del contrato",
      before: "Cláusula 1\nPrecio: $ 100\nFin",
      after: "Cláusula 1\nPrecio: $ 150\nCláusula nueva\nFin",
    });
    expect(diffEl.querySelectorAll(".diff-del").length).toBe(1);
    expect(diffEl.querySelectorAll(".diff-add").length).toBe(2);

    let copiedSummary = "";
    const dashSpec = {
      type: "dashboard",
      title: "Resumen Mensual",
      blocks: [
        {
          type: "cards",
          items: [
            {
              label: "Ingresos",
              value: "$ 450.000",
              delta: "+12%",
              sparkline: [300, 320, 380, 410, 450],
            },
          ],
        },
        {
          type: "chart",
          chart_type: "line",
          title: "Evolución",
          data: [
            { label: "Oct", value: 100 },
            { label: "Nov", value: 140 },
            { label: "Dic", value: 180 },
          ],
          annotations: [{ label: "Nov", text: "Cambio de tarifa" }],
        },
      ],
    };
    const dashEl = renderVisualizationBlock(document, dashSpec, {
      onCopy: (txt) => {
        copiedSummary = txt;
      },
    });
    expect(dashEl.querySelector("svg.kpi-sparkline polyline")).not.toBeNull();
    expect(dashEl.querySelector(".chart-annotation-line")).not.toBeNull();
    expect(dashEl.querySelector(".chart-annotation-label")?.textContent).toBe("Cambio de tarifa");

    const copyBtn = Array.from(dashEl.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "Copiar resumen"
    )!;
    copyBtn.click();
    expect(copiedSummary).toContain("Resumen Mensual");
    expect(copiedSummary).toContain("Ingresos: $ 450.000 (+12%)");
    expect(buildDashboardTextSummary(dashSpec)).toContain("Evolución");
  });
});
