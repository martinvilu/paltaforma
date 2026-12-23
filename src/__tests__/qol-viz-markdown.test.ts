// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  CHART_PALETTE,
  createMarkdownEditorControl,
  renderChart,
  renderKpiCards,
  renderSafeMarkdown,
  renderSearchableMarkdown,
} from "../controls";

describe("Category 4 QoL: Markdown Authoring (#31–#34, #40) & Visualizations (#35–#39)", () => {
  it("supports fullscreen (#32), Ctrl+B/I/K shortcuts (#33), GFM tables & task lists (#34), and searchable Markdown (#40)", () => {
    const md = createMarkdownEditorControl(document, "md_qol", "doc", {
      defaultValue: "Hola mundo",
    });
    const ta = md.element.querySelector("textarea") as HTMLTextAreaElement;

    // #32 Fullscreen toggle + Escape exit
    const fsBtn = Array.from(md.element.querySelectorAll("button")).find(
      (b) => b.textContent === "Pantalla completa"
    )!;
    fsBtn.click();
    expect(md.element.classList.contains("is-fullscreen")).toBe(true);
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(md.element.classList.contains("is-fullscreen")).toBe(false);

    // #33 Ctrl+B, Ctrl+I, Ctrl+K shortcuts
    ta.setSelectionRange(0, 4); // "Hola"
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true }));
    expect(md.getValue()).toBe("**Hola** mundo");

    ta.setSelectionRange(9, 14); // "mundo"
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "i", ctrlKey: true, bubbles: true }));
    expect(md.getValue()).toBe("**Hola** *mundo*");

    ta.setSelectionRange(0, 0);
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
    expect(md.getValue()).toContain("](https://ejemplo.org)");

    // #34 GFM table + task checklists (zero raw HTML)
    const frag = renderSafeMarkdown(
      document,
      [
        "- [x] Completada",
        "- [ ] Pendiente <script>x</script>",
        "",
        "| Producto | Precio |",
        "| --- | ---: |",
        "| Yerba | $ 4.500 |",
      ].join("\n")
    );
    const holder = document.createElement("div");
    holder.appendChild(frag);
    expect(holder.querySelector("script")).toBeNull();
    const checks = holder.querySelectorAll<HTMLInputElement>("input[type='checkbox']");
    expect(checks).toHaveLength(2);
    expect(checks[0].checked).toBe(true);
    expect(checks[1].checked).toBe(false);
    const table = holder.querySelector("table.md-table")!;
    expect(table).toBeTruthy();
    expect(table.querySelectorAll("th")[1].classList.contains("cell-num")).toBe(true);
    expect(table.textContent).toContain("Yerba");

    // #40 Searchable Markdown filters matching blocks
    const searchable = renderSearchableMarkdown(
      document,
      "# Titulo\n\nPrimer parrafo sobre facturas.\n\nSegundo parrafo sobre cafe."
    );
    const input = searchable.querySelector("input[type='search']") as HTMLInputElement;
    input.value = "facturas";
    input.dispatchEvent(new Event("input"));
    const bodyChildren = Array.from(searchable.querySelector(".md-document-body")!.children) as HTMLElement[];
    expect(bodyChildren.filter((el) => !el.hidden)).toHaveLength(1);
    expect(searchable.querySelector("[role='status']")?.textContent).toContain("1 coincidencia");
  });

  it("supports interactive tooltips (#35), SVG download (#36), Okabe-Ito palette (#37), KPI trends (#38), and target line (#39)", () => {
    // #37 Okabe-Ito colorblind-safe palette starts with #0072B2
    expect(CHART_PALETTE[0]).toBe("#0072B2");

    // #38 KPI trend arrows
    const cards = renderKpiCards(document, [
      { label: "Ingresos", value: "$ 100", delta: "+12%" },
      { label: "Costos", value: "$ 40", delta: "-5%" },
    ]);
    const deltas = cards.querySelectorAll(".kpi-delta");
    expect(deltas[0].textContent).toContain("▲");
    expect(deltas[0].classList.contains("trend-up")).toBe(true);
    expect(deltas[1].textContent).toContain("▼");
    expect(deltas[1].classList.contains("trend-down")).toBe(true);

    // #35 Tooltip + #36 SVG download + #39 Target line
    const downloads: Array<{ svg: string; name: string }> = [];
    const ch = renderChart(
      document,
      {
        chart_type: "bar",
        title: "Ventas Mensuales",
        unit: "ARS",
        target: 80,
        target_label: "Presupuesto",
        data: [
          { label: "Ene", value: 50 },
          { label: "Feb", value: 90 },
        ],
      },
      {
        onDownloadSvg: (svg, name) => downloads.push({ svg, name }),
      }
    );

    const rect = ch.querySelector("rect.chart-bar")!;
    const tip = ch.querySelector(".chart-tooltip") as HTMLElement;
    expect(tip.hidden).toBe(true);
    rect.dispatchEvent(new Event("mouseenter"));
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe("Ene: 50 ARS");
    rect.dispatchEvent(new Event("mouseleave"));
    expect(tip.hidden).toBe(true);

    // #39 Target line present
    expect(ch.querySelector("line.chart-target-line")).toBeTruthy();
    expect(ch.querySelector("text.chart-target-label")?.textContent).toContain("Presupuesto: 80 ARS");

    // #36 Download SVG button
    const dlBtn = Array.from(ch.querySelectorAll("button")).find(
      (b) => b.textContent === "Descargar SVG"
    )!;
    dlBtn.click();
    expect(downloads).toHaveLength(1);
    expect(downloads[0].name).toBe("ventas-mensuales.svg");
    expect(downloads[0].svg).toContain("<svg");
  });
});
