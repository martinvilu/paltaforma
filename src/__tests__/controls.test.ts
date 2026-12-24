// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  createCodeEditorControl,
  createMarkdownEditorControl,
  createTextareaControl,
  renderChart,
  renderDeclarativeForm,
  renderKeyValue,
  renderKpiCards,
  renderProgressList,
  renderTimeline,
  renderVisualizationBlock,
} from "../controls";

describe("Controls Package (Data Entry, Text Authoring, Visualization)", () => {
  it("submits range, radio, multiselect, tags, switch, color, date, and text controls", async () => {
    let submitted: Record<string, unknown> | null = null;
    const { element } = renderDeclarativeForm(
      document,
      {
        properties: {
          nombre: { type: "string", title: "Nombre", default: "Demo" },
          nivel: { type: "number", title: "Nivel", "x-ui": "range", minimum: 0, maximum: 100, default: 60 },
          prioridad: { type: "string", title: "Prioridad", "x-ui": "radio", enum: ["Baja", "Alta"], default: "Alta" },
          canales: { type: "array", title: "Canales", "x-ui": "multiselect", items: { enum: ["Web", "PDF"] }, default: ["PDF"] },
          tags: { type: "array", title: "Tags", "x-ui": "tags", default: ["uno"] },
          activo: { type: "boolean", title: "Activo", "x-ui": "switch", default: true },
          color: { type: "string", title: "Color", "x-ui": "color", default: "#2d6a4f" },
          fecha: { type: "string", format: "date", title: "Fecha", default: "2026-12-23" },
        },
      },
      "Guardar",
      { pickOpen: vi.fn(async () => null), release: vi.fn(async () => {}) },
      async (payload) => {
        submitted = payload;
      }
    );

    // Add a tag via Enter key
    const tagInput = element.querySelector("#field_tags") as HTMLInputElement;
    tagInput.value = "dos";
    tagInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

    element.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));

    expect(submitted).toEqual({
      nombre: "Demo",
      nivel: 60,
      prioridad: "Alta",
      canales: ["PDF"],
      tags: ["uno", "dos"],
      activo: true,
      color: "#2d6a4f",
      fecha: "2026-12-23",
    });
  });

  it("supports Markdown editor live split preview, toolbar formatting, mode switching, textarea counter, and JSON validation", () => {
    const md = createMarkdownEditorControl(document, "ed1", "body", {
      defaultValue: "Hola <script>alert(1)</script>",
    });
    // Split mode is active by default and renders safe live preview immediately
    const previewEl = md.element.querySelector(".md-preview") as HTMLElement;
    const textareaEl = md.element.querySelector("textarea") as HTMLTextAreaElement;
    expect(previewEl.hidden).toBe(false);
    expect(textareaEl.hidden).toBe(false);
    expect(md.element.querySelector("script")).toBeNull();
    expect(previewEl.textContent).toContain("<script>alert(1)</script>");

    // Clicking Negrita updates both textarea and live preview immediately
    const boldBtn = Array.from(md.element.querySelectorAll("button")).find(
      (b) => b.textContent === "Negrita"
    )!;
    boldBtn.click();
    expect(md.getValue()).toContain("**texto**");
    expect(previewEl.querySelector("strong")?.textContent).toBe("texto");

    // Switching to Solo escritura hides preview; Solo lectura hides textarea (#167)
    const editBtn = Array.from(md.element.querySelectorAll("button")).find(
      (b) => b.textContent === "Solo escritura"
    )!;
    const previewBtn = Array.from(md.element.querySelectorAll("button")).find(
      (b) => b.textContent === "Solo lectura"
    )!;
    editBtn.click();
    expect(previewEl.hidden).toBe(true);
    expect(textareaEl.hidden).toBe(false);

    previewBtn.click();
    expect(previewEl.hidden).toBe(false);
    expect(textareaEl.hidden).toBe(true);

    const ta = createTextareaControl(document, "ta1", "notes", { defaultValue: "uno dos tres" });
    expect(ta.element.querySelector("output")?.textContent).toContain("3 palabra(s)");

    const code = createCodeEditorControl(document, "c1", "meta", {
      language: "json",
      defaultValue: "{bad json",
    });
    expect(code.element.querySelector("output")?.textContent).toContain("JSON inválido");
  });

  it("renders KPI cards, key_value, all 4 chart types, progress_list, timeline, and composite dashboard", () => {
    const cards = renderKpiCards(document, [{ label: "Total", value: 42, delta: "+5%", tone: "positive" }]);
    expect(cards.textContent).toContain("Total");
    expect(cards.textContent).toContain("42");

    const kv = renderKeyValue(document, [{ label: "Offline", value: true }]);
    expect(kv.textContent).toContain("Sí");

    for (const chart_type of ["bar", "bar-horizontal", "line", "donut"] as const) {
      const ch = renderChart(document, {
        chart_type,
        title: `Chart ${chart_type}`,
        data: [
          { label: "A", value: 10 },
          { label: "B", value: 25 },
        ],
      });
      expect(ch.textContent).toContain(`Chart ${chart_type}`);
    }

    const prog = renderProgressList(document, [{ label: "Meta", value: 50, max: 100 }]);
    expect(prog.textContent).toContain("50%");

    const tl = renderTimeline(document, [{ date: "2026-12-23", title: "Hito", badge: "Alta" }]);
    expect(tl.textContent).toContain("Hito");

    const dash = renderVisualizationBlock(document, {
      type: "dashboard",
      blocks: [
        { type: "cards", items: [{ label: "K", value: 1 }] },
        { type: "markdown", content: "## Hola" },
      ],
    });
    expect(dash.querySelector("h3")?.textContent).toBe("Hola");
  });
});
