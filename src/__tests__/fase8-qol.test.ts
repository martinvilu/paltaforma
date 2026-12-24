/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from "vitest";
import {
  countParagraphs,
  createMarkdownEditorControl,
  htmlToCleanMarkdown,
  renderChart,
  renderDeclarativeForm,
  renderSafeMarkdown,
  renderSortableTable,
} from "../controls";
import { bindCommandPalette } from "../command-palette";
import { createMessageHistory, filterHistoryEntries } from "../history";
import {
  applyI18nToDocument,
  formatCurrencyRegional,
  formatNumberRegional,
  formatRelativeTimeLocalized,
  normalizeUiLocale,
  setRegionalFormatConfig,
  setUiLocale,
  t,
} from "../i18n";

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace("#", "");
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  const num = parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractCssBlockVars(css: string, selectorRegex: RegExp): Record<string, string> {
  const m = css.match(selectorRegex);
  if (!m) return {};
  const body = m[1];
  const vars: Record<string, string> = {};
  for (const line of body.split(";")) {
    const kv = line.match(/(--[a-zA-Z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,6})/);
    if (kv) vars[kv[1]] = kv[2];
  }
  return vars;
}

describe("Fase 8 QoL (#351–#400) — Accesibilidad profunda, ergonomía e i18n", () => {
  it("supports i18n locales (#351), independent regional formatting (#352), and Intl relative dates (#371)", () => {
    expect(normalizeUiLocale("unknown")).toBe("es-AR");
    expect(normalizeUiLocale("en")).toBe("en");
    expect(normalizeUiLocale("pt-BR")).toBe("pt-BR");

    setUiLocale("es-AR");
    expect(t("prefs.save")).toBe("Guardar preferencias");
    setUiLocale("en");
    expect(t("prefs.save")).toBe("Save preferences");
    setUiLocale("pt-BR");
    expect(t("prefs.save")).toBe("Salvar preferências");

    const box = document.createElement("div");
    const btn = document.createElement("button");
    btn.setAttribute("data-i18n", "topbar.settings");
    box.appendChild(btn);
    document.body.appendChild(box);
    applyI18nToDocument(document, "en");
    expect(btn.textContent).toBe("Settings");
    applyI18nToDocument(document, "es-AR");
    expect(btn.textContent).toBe("Ajustes");
    box.remove();

    setRegionalFormatConfig({ numberLocale: "en-US", currency: "USD", weekStartsOn: 0 });
    expect(formatNumberRegional(1234.56)).toContain("1,234.56");
    expect(formatCurrencyRegional(1234.56)).toContain("1,234.56");

    setRegionalFormatConfig({ numberLocale: "es-AR", currency: "ARS", weekStartsOn: 1 });
    expect(formatNumberRegional(1234.56)).toContain("1.234,56");

    const nowMs = Date.parse("2026-12-24T12:00:00Z");
    const threeDaysAgo = "2026-12-21T12:00:00Z";
    const rel = formatRelativeTimeLocalized(threeDaysAgo, "es-AR", nowMs);
    expect(rel.toLowerCase()).toContain("3");
  });

  it("announces filtered results via aria-live (#356) and renders full description footer (#359) in Command Palette", () => {
    const dlg = document.createElement("dialog");
    const input = document.createElement("input");
    const list = document.createElement("ul");
    dlg.append(input, list);
    document.body.appendChild(dlg);
    dlg.showModal = () => dlg.setAttribute("open", "");
    dlg.close = () => dlg.removeAttribute("open");

    const palette = bindCommandPalette(document, dlg, input, list, () => [
      {
        id: "c1",
        label: "Exportar respaldo",
        subtitle: "Crea un .appbackup cifrado del perfil activo",
        description: "Genera una copia completa cifrada .appbackup del perfil seleccionado.",
        category: "Datos",
        run: () => {},
      },
      {
        id: "c2",
        label: "Abrir calculadora",
        subtitle: "Lanza la aplicación de cálculos",
        category: "Apps",
        run: () => {},
      },
    ]);

    palette.open();
    const live = dlg.querySelector(".palette-aria-live");
    const footer = dlg.querySelector(".palette-preview-footer");
    expect(live?.getAttribute("aria-live")).toBe("polite");
    expect(live?.textContent).toContain("2");
    expect(footer?.textContent).toContain("Exportar respaldo");
    expect(footer?.textContent).toContain(".appbackup");

    input.value = "calculadora";
    input.dispatchEvent(new Event("input"));
    expect(live?.textContent).toContain("1");
    expect(footer?.textContent).toContain("Abrir calculadora");

    dlg.remove();
  });

  it("filters message history by query, level, and source (#393)", () => {
    const h = createMessageHistory();
    h.add("info", "Aplicación cargada", "Gastos");
    h.add("error", "Falló la consulta SQL", "Facturación");
    h.add("warning", "Red sin señal", "Gastos");

    const all = h.list();
    expect(filterHistoryEntries(all, { level: "error" })).toHaveLength(1);
    expect(filterHistoryEntries(all, { source: "Gastos" })).toHaveLength(2);
    expect(filterHistoryEntries(all, { query: "señal" })).toHaveLength(1);
    expect(
      filterHistoryEntries(all, { level: "warning", source: "Gastos", query: "red" })
    ).toHaveLength(1);
  });

  it("supports clickable error summary (#361), x-help-markdown (#362), segmented control (#365) and keyboard file trigger (#385)", async () => {
    const onSubmit = vi.fn();
    const { element } = renderDeclarativeForm(
      document,
      {
        type: "object",
        required: ["nombre"],
        properties: {
          nombre: {
            type: "string",
            title: "Nombre fiscal",
            minLength: 3,
            "x-help-markdown": "Ingresá la **razón social** tal como figura en AFIP.",
          },
          moneda: {
            type: "string",
            title: "Moneda",
            enum: ["ARS", "USD", "EUR"],
            "x-ui": "segmented",
            default: "ARS",
          },
          adjunto: {
            type: "string",
            title: "Comprobante",
            "x-ui": "file-picker",
            "x-accept": [".pdf"],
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

    // #362: Help button toggles accessible popover with rendered Markdown
    const helpBtn = element.querySelector<HTMLButtonElement>(".field-help-btn")!;
    expect(helpBtn).toBeTruthy();
    const popover = element.querySelector<HTMLElement>(".field-help-popover")!;
    expect(popover.hidden).toBe(true);
    helpBtn.click();
    expect(popover.hidden).toBe(false);
    expect(popover.querySelector("strong")?.textContent).toBe("razón social");

    // #385: Explicit keyboard file chooser accessible label
    const fileBtn = Array.from(element.querySelectorAll("button")).find((b) =>
      b.getAttribute("aria-label")?.includes("desde teclado")
    );
    expect(fileBtn).toBeTruthy();

    // #365: Segmented radiogroup selection via keyboard ArrowRight
    const segBtns = element.querySelectorAll<HTMLButtonElement>(".segmented-btn");
    expect(segBtns.length).toBe(3);
    expect(segBtns[0].getAttribute("aria-checked")).toBe("true");
    segBtns[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(segBtns[1].getAttribute("aria-checked")).toBe("true");

    // #361: Submit with invalid required field renders clickable error summary
    element.dispatchEvent(new Event("submit", { cancelable: true }));
    await Promise.resolve();
    expect(onSubmit).not.toHaveBeenCalled();
    const summary = element.querySelector<HTMLElement>(".form-error-summary")!;
    expect(summary.hidden).toBe(false);
    const errLink = summary.querySelector<HTMLButtonElement>(".form-error-summary-link")!;
    expect(errLink.textContent).toContain("Nombre fiscal");

    // Fix invalid field and submit
    const nameIn = element.querySelector<HTMLInputElement>("input[type='text']")!;
    nameIn.value = "Acosta SRL";
    element.dispatchEvent(new Event("submit", { cancelable: true }));
    await Promise.resolve();
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ nombre: "Acosta SRL", moneda: "USD" })
    );
    element.remove();
  });

  it("supports responsive card data-labels (#363), search <mark> highlight (#364) and optional Vim j/k nav (#358)", () => {
    document.documentElement.dataset.vimNav = "true";
    const tbl = renderSortableTable(
      document,
      "Clientes",
      [
        { key: "id", label: "ID" },
        { key: "cliente", label: "Cliente" },
      ],
      [
        [1, "Yerba Mate SRL"],
        [2, "Café Central SA"],
      ]
    );
    document.body.appendChild(tbl);

    // #363: Each cell exposes its column header as data-label for <640px cards
    const firstTd = tbl.querySelector<HTMLTableCellElement>("tbody tr td:nth-child(2)")!;
    expect(firstTd.dataset.label).toBe("Cliente");

    // #364: Search wraps matching fragment safely in <mark class="table-search-mark">
    const searchIn = tbl.querySelector<HTMLInputElement>(".table-filter")!;
    searchIn.value = "Mate";
    searchIn.dispatchEvent(new Event("input", { bubbles: true }));
    const mark = tbl.querySelector("mark.table-search-mark");
    expect(mark?.textContent).toBe("Mate");

    // Reset filter and test #358 Vim j/k row navigation
    searchIn.value = "";
    searchIn.dispatchEvent(new Event("input", { bubbles: true }));
    const rows = tbl.querySelectorAll<HTMLTableRowElement>("tbody tr");
    rows[0].focus();
    rows[0].dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }));
    expect(document.activeElement).toBe(rows[1]);
    rows[1].dispatchEvent(new KeyboardEvent("keydown", { key: "k", bubbles: true }));
    expect(document.activeElement).toBe(rows[0]);

    delete document.documentElement.dataset.vimNav;
    tbl.remove();
  });

  it("supports SVG hatch patterns (#366), chart 'Ver como tabla' toggle (#367), paragraph/selection stats (#368), clean HTML paste (#369) and fenced csv/math blocks (#370)", () => {
    // #366 & #367: Chart with hatch toggle and accessible table toggle
    const chart = renderChart(document, {
      chart_type: "bar",
      title: "Ventas",
      data: [
        { label: "Ene", value: 120 },
        { label: "Feb", value: 250 },
      ],
    });
    document.body.appendChild(chart);

    const hatchBtn = Array.from(chart.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Trama")
    )!;
    expect(hatchBtn).toBeTruthy();
    hatchBtn.click();
    expect(chart.querySelectorAll("svg pattern").length).toBeGreaterThan(0);

    const tableToggleBtn = Array.from(chart.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Ver como tabla")
    )!;
    expect(tableToggleBtn).toBeTruthy();
    tableToggleBtn.click();
    expect(chart.querySelector(".chart-data-table")).toBeTruthy();
    expect(chart.querySelector(".chart-data-table")?.classList.contains("sr-only")).toBe(false);
    expect(tableToggleBtn.textContent).toBe("Ver como gráfico");
    chart.remove();

    // #368 & #369: Markdown editor paragraph counter, selection stats, and clean HTML->MD conversion
    expect(countParagraphs("Primer párrafo.\n\nSegundo párrafo.\n\nTercero.")).toBe(3);
    const cleaned = htmlToCleanMarkdown(
      "<h2>Informe</h2><p>Texto con <strong>negrita</strong> y <em>cursiva</em>.</p><ul><li>Uno</li><li>Dos</li></ul>"
    );
    expect(cleaned).toContain("## Informe");
    expect(cleaned).toContain("**negrita**");
    expect(cleaned).toContain("*cursiva*");
    expect(cleaned).toContain("- Uno");

    const ed = createMarkdownEditorControl(document, "ed8", "nota", {
      defaultValue: "Párrafo uno.\n\nPárrafo dos con texto.",
    });
    document.body.appendChild(ed.element);
    const statsText = ed.element.querySelector(".editor-stats")?.textContent ?? "";
    expect(statsText).toContain("2 párrafo(s)");
    const cleanBtn = Array.from(ed.element.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Limpiar formato")
    );
    expect(cleanBtn).toBeTruthy();
    ed.element.remove();

    // #370: Safe fenced ```csv rendered as table and ```math block
    const mdHost = document.createElement("div");
    mdHost.appendChild(
      renderSafeMarkdown(
        document,
        "```csv\nRubro,Total\nServicios,45000\nInsumos,18500\n```\n\n```math\nE = m * c^2\n```"
      )
    );
    expect(mdHost.querySelector(".md-csv-block table")).toBeTruthy();
    expect(mdHost.querySelectorAll(".md-csv-block tbody tr").length).toBe(2);
    expect(mdHost.querySelector(".md-rich-math")?.textContent).toContain("E = m * c^2");
  });

  it("passes automated WCAG AA contrast and :focus-visible audit across Light, Dark and Sepia themes (#395)", async () => {
    const fsMod = (await import(/* @vite-ignore */ String("node:fs"))) as {
      readFileSync: (p: string | URL, enc: string) => string;
    };
    const stylesCss = fsMod.readFileSync("src/styles.css", "utf-8");
    const light = extractCssBlockVars(stylesCss, /:root\s*\{([^}]+)\}/);
    const dark = extractCssBlockVars(stylesCss, /:root\[data-theme="dark"\]\s*\{([^}]+)\}/);
    const sepia = extractCssBlockVars(stylesCss, /:root\[data-theme="sepia"\]\s*\{([^}]+)\}/);

    for (const [name, vars] of [
      ["light", light],
      ["dark", dark],
      ["sepia", sepia],
    ] as const) {
      expect(vars["--bg"], `${name} --bg`).toBeTruthy();
      expect(vars["--surface"], `${name} --surface`).toBeTruthy();
      expect(vars["--text"], `${name} --text`).toBeTruthy();
      expect(vars["--muted"], `${name} --muted`).toBeTruthy();
      expect(vars["--primary"], `${name} --primary`).toBeTruthy();

      expect(contrastRatio(vars["--text"], vars["--bg"]), `${name} text/bg`).toBeGreaterThanOrEqual(7.0);
      expect(
        contrastRatio(vars["--text"], vars["--surface"]),
        `${name} text/surface`
      ).toBeGreaterThanOrEqual(7.0);
      expect(
        contrastRatio(vars["--muted"], vars["--surface"]),
        `${name} muted/surface`
      ).toBeGreaterThanOrEqual(4.5);
    }

    expect(stylesCss).toMatch(/:focus-visible/);
    expect(stylesCss).toMatch(/outline:/);
    expect(stylesCss).toContain(':root[data-theme="sepia"]');
    expect(stylesCss).toContain("@media (max-width: 640px)");
  });
});
