/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from "vitest";
import { bindCommandPalette, type PaletteCommand } from "../command-palette";
import {
  createMarkdownEditorControl,
  renderChart,
  renderDeclarativeForm,
  renderSearchableMarkdown,
  renderSortableTable,
} from "../controls";
import {
  buildDecimalConversionPreview,
  buildSanitizedNetworkDiagnostic,
  computeContrastRatio,
  createFocusRestorationManager,
  evaluateAccentPrintContrast,
  evaluateTrashQuotaWarning,
  findUnmarkedDecorativeGlyphNodes,
  findUnusedGrantedPermissions,
  formatRegistryTrustCard,
  getConfirmationFrictionLevel,
  groupExportsByTimeBucket,
  renderBackupTimeline,
  renderDataExecutiveSummaryCards,
  renderHighlightedFuzzyMatch,
  renderPermissionDiffVisual,
  syncGrayscaleExportReminder,
  validateThemeJsonContrast,
  wrapDecorativeSymbol,
} from "../fase12-a11y";

const noopFileHost = {
  pickOpen: async () => null,
  release: async () => undefined,
};

describe("Fase 12 QoL — Microinteracciones accesibles, diseño adaptativo y WCAG 2.2 AA/AAA (#551–#600)", () => {
  it("#556–#559: Ctrl+K fuzzy char highlight, Ctrl+. contextual-only mode & destructive inline 2nd-Enter confirm", async () => {
    document.body.replaceChildren();
    const dialog = document.createElement("dialog") as HTMLDialogElement;
    dialog.showModal = vi.fn(() => dialog.setAttribute("open", ""));
    dialog.close = vi.fn(() => dialog.removeAttribute("open"));
    const input = document.createElement("input");
    const list = document.createElement("ul");
    dialog.append(input, list);
    document.body.appendChild(dialog);

    const runDestructive = vi.fn();
    const runView = vi.fn();
    const cmds: PaletteCommand[] = [
      { id: "del", label: "Purgar caché", category: "Host", destructive: true, run: runDestructive },
      { id: "view", label: "Ir a Gastos", category: "Vista", contextual: true, run: runView },
      { id: "host", label: "Preferencias globales", category: "Host", run: () => undefined },
    ];
    const pal = bindCommandPalette(document, dialog, input, list, () => cmds);

    // #557: Contextual mode (`Ctrl+.`) filters to active view/app commands only
    pal.open("", { contextualOnly: true });
    expect(list.querySelectorAll("li.palette-item")).toHaveLength(1);
    expect(list.textContent).toContain("Ir a Gastos");

    // #556: Fuzzy match highlighting marks matched characters
    pal.open("gast");
    expect(list.querySelectorAll("mark.palette-match-char").length).toBeGreaterThanOrEqual(1);
    const frag = renderHighlightedFuzzyMatch(document, "Gestor de Gastos", "gast");
    const box = document.createElement("span");
    box.appendChild(frag);
    expect(box.querySelector("mark.palette-match-char")?.textContent).toBe("Gast");

    // #559: Destructive commands are grouped last and require inline 2nd Enter confirmation
    pal.open("purgar");
    expect(list.querySelector("li.palette-item.is-destructive")).not.toBeNull();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(runDestructive).not.toHaveBeenCalled();
    expect(list.textContent).toContain("Enter de nuevo");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(runDestructive).toHaveBeenCalledTimes(1);
  });

  it("#561–#565 & #581–#582: redundant-entry autofill, row overflow menu, Alt+arrows col resize, +/- steppers & CSV decimal preview", () => {
    document.body.replaceChildren();

    // #561 & #565: Redundant-entry elimination (`x-autofill-from`) & wide +/- stepper buttons
    const { element: form } = renderDeclarativeForm(
      document,
      {
        type: "object",
        properties: {
          origen: { type: "string", title: "CUIT" },
          copia: { type: "string", title: "CUIT copia", "x-autofill-from": "origen" },
          cantidad: { type: "integer", title: "Cantidad", default: 2, minimum: 0, maximum: 10 },
          archivo: { type: "object", title: "Adjunto", "x-ui": "file-picker", "x-accept": [".pdf"] },
        },
      },
      "Guardar",
      noopFileHost,
      async () => undefined
    );
    const origenIn = form.querySelector<HTMLInputElement>("#field_origen")!;
    const copiaIn = form.querySelector<HTMLInputElement>("#field_copia")!;
    origenIn.value = "20-12345678-9";
    origenIn.dispatchEvent(new Event("input", { bubbles: true }));
    expect(copiaIn.value).toBe("20-12345678-9");

    const qtyIn = form.querySelector<HTMLInputElement>("#field_cantidad")!;
    const incBtn = form.querySelector<HTMLButtonElement>('button[aria-label="Aumentar Cantidad"]')!;
    const decBtn = form.querySelector<HTMLButtonElement>('button[aria-label="Disminuir Cantidad"]')!;
    incBtn.click();
    expect(qtyIn.value).toBe("3");
    decBtn.click();
    expect(qtyIn.value).toBe("2");

    // #582: Visible keyboard/click paste button beside every dropzone (even non-CSV)
    expect(form.querySelector(".dropzone-paste-btn")?.textContent).toContain("portapapeles");

    // #581: Live 3-row decimal conversion preview
    const preview = buildDecimalConversionPreview(
      [
        ["Luz", "1.250,50"],
        ["Agua", "340,25"],
        ["Gas", "890,00"],
        ["Extra", "100,00"],
      ],
      1,
      "comma-to-dot"
    );
    expect(preview).toHaveLength(3);
    expect(preview[0]).toEqual({ before: "1.250,50", after: "1250.50" });

    // #562 & #563: Row actions overflow menu (`⋯`) when > 2 actions + Alt+ArrowRight column resize
    const tbl = renderSortableTable(
      document,
      "Comprobantes",
      ["ID", "Cliente"],
      [["1", "Estudio Sur"]],
      {
        storageKey: "test-f12-tbl",
        rowActions: [
          { label: "Editar", action: "edit", tone: "primary" },
          { label: "Duplicar", action: "dup" },
          { label: "Borrar", action: "del", tone: "danger" },
        ],
      }
    );
    const overflowBtn = tbl.querySelector<HTMLButtonElement>(".row-overflow-btn")!;
    expect(overflowBtn.textContent).toBe("⋯");
    overflowBtn.click();
    expect(tbl.querySelectorAll('.row-overflow-menu [role="menuitem"]')).toHaveLength(2);

    const firstSortBtn = tbl.querySelector<HTMLButtonElement>("thead th button")!;
    firstSortBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true }));
    expect((firstSortBtn.closest("th") as HTMLElement).style.width).toBe("164px");
  });

  it("#566–#570: markdown split 30/70-50/50-70/30, SVG chart keyboard nav + cross-highlight, slide A+/C & reading progress", () => {
    document.body.replaceChildren();

    // #566: 1-click split presets in markdown-editor
    const ed = createMarkdownEditorControl(document, "md_f12", "body", { defaultValue: "# Hola" });
    const presetBtns = ed.element.querySelectorAll<HTMLButtonElement>(".md-split-preset-btn");
    expect(Array.from(presetBtns).map((b) => b.textContent)).toEqual(["30/70", "50/50", "70/30"]);
    presetBtns[0].click();
    expect(
      (ed.element.querySelector(".md-workspace") as HTMLElement).style.getPropertyValue("--md-split-left")
    ).toMatch(/^30(\.0)?%$/);

    // #567 & #568: Keyboard arrows across SVG chart points + legend cross-highlighting
    const chart = renderChart(document, {
      chart_type: "bar",
      title: "Ingresos",
      unit: "k",
      data: [
        { label: "Ene", value: 10 },
        { label: "Feb", value: 25 },
      ],
    });
    const svg = chart.querySelector<SVGSVGElement>("svg.chart-svg")!;
    svg.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(chart.querySelector(".chart-kbd-live")?.textContent).toContain("Ene = 10 k");
    svg.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(chart.querySelector(".chart-kbd-live")?.textContent).toContain("Feb = 25 k");

    const legendBtns = chart.querySelectorAll<HTMLButtonElement>(".chart-legend button");
    legendBtns[0].dispatchEvent(new Event("mouseenter"));
    expect(svg.querySelectorAll(".is-dimmed").length).toBeGreaterThanOrEqual(1);
    legendBtns[0].dispatchEvent(new Event("mouseleave"));
    expect(svg.querySelectorAll(".is-dimmed")).toHaveLength(0);

    // #569 & #570: Reading progress bar + slide presentation A+/C controls
    const mdView = renderSearchableMarkdown(document, "# Slide 1\n\n---\n\n# Slide 2");
    expect(mdView.querySelector('.md-reading-progress[role="progressbar"]')).not.toBeNull();
    (mdView.querySelector(".md-slides-btn") as HTMLButtonElement).click();
    const overlay = document.querySelector(".md-slides-overlay") as HTMLElement;
    expect(overlay).not.toBeNull();
    (overlay.querySelector(".md-slide-font-inc") as HTMLButtonElement).click();
    expect((overlay.querySelector(".md-slides-stage") as HTMLElement).style.fontSize).toBe("115%");
    (overlay.querySelector(".md-slide-contrast-btn") as HTMLButtonElement).click();
    expect(overlay.classList.contains("is-high-contrast")).toBe(true);
    overlay.remove();
  });

  it("#572–#595: timeline, executive cards, contrast checkers AA/AAA, trash quota, permission diff, focus restore & aria-hidden audit", () => {
    // #572 & #574 & #575
    const tl = renderBackupTimeline(document, [
      { timestamp: "2026-12-25T10:00:00Z", kind: "auto", label: "auto.db", detail: "OK", status: "ok" },
    ]);
    expect(tl.querySelectorAll("li.backup-timeline-item")).toHaveLength(1);
    const exec = renderDataExecutiveSummaryCards(document, {
      backupLabel: "Al día · hoy",
      backupTone: "ok",
      spaceLabel: "4 MB (12%)",
      spacePct: 12,
      integrityLabel: "3 tablas",
      integrityOk: true,
    });
    expect(exec.querySelectorAll(".kpi-card")).toHaveLength(3);
    expect(getConfirmationFrictionLevel("reversible")).toBe("none");
    expect(getConfirmationFrictionLevel("irreversible")).toBe("typed-confirm");

    // #578 & #591: Exact WCAG AA/AAA contrast validation
    expect(computeContrastRatio("#1b2620", "#ffffff")).toBeGreaterThan(14);
    expect(evaluateAccentPrintContrast("#2d6a4f").ok).toBe(true);
    expect(evaluateAccentPrintContrast("#e5e7eb").ok).toBe(false);
    expect(validateThemeJsonContrast({ bg: "#ffffff", text: "#cccccc" }).valid).toBe(false);
    expect(validateThemeJsonContrast({ bg: "#ffffff", text: "#111827" }).valid).toBe(true);
    expect(
      validateThemeJsonContrast({ bg: "#ffffff", text: "#595959", high_contrast: true }).valid
    ).toBe(true);

    // #580, #583, #585, #586, #587, #588, #590
    const expBtn = document.createElement("button");
    syncGrayscaleExportReminder(expBtn, "Guardar PDF", true);
    expect(expBtn.textContent).toContain("escala de grises");

    const now = Date.parse("2026-12-25T16:00:00Z");
    const grouped = groupExportsByTimeBucket(
      [
        { name: "hoy.pdf", atIso: "2026-12-25T10:00:00Z" },
        { name: "semana.pdf", atIso: "2026-12-21T10:00:00Z" },
        { name: "viejo.pdf", atIso: "2026-10-01T10:00:00Z" },
      ],
      now
    );
    expect(grouped.map((g) => g.bucket)).toEqual(["Hoy", "Esta semana", "Anteriores"]);
    expect(evaluateTrashQuotaWarning(25 * 1024 * 1024, 100).warn).toBe(true);
    expect(evaluateTrashQuotaWarning(5 * 1024 * 1024, 100).warn).toBe(false);

    const unused = findUnusedGrantedPermissions(
      {
        module_id: "org.a.b",
        name: "App",
        version: "1.0.0",
        summary: "s",
        keywords: [],
        entry: "main.py",
        granted_scopes: { sqlite: {}, net: { allowed_hosts: ["api.ejemplo.org"] } },
        profiles: {},
      },
      []
    );
    expect(unused[0]).toContain("api.ejemplo.org");

    const diffEl = renderPermissionDiffVisual(document, "1.0.0", "1.1.0", ["Red HTTPS"], ["Sidecar"]);
    expect(diffEl.querySelectorAll(".perm-diff-added")).toHaveLength(1);
    expect(diffEl.querySelectorAll(".perm-diff-removed")).toHaveLength(1);

    const diag = buildSanitizedNetworkDiagnostic({
      moduleId: "org.ejemplo.gastos",
      offlineMode: false,
      navigatorOnline: true,
      diagOutput: "Authorization: Bearer secret123 https://user:pass@proxy.local",
    });
    expect(diag).not.toContain("secret123");
    expect(diag).not.toContain("user:pass");

    const card = formatRegistryTrustCard({
      name: "Oficial",
      url: "https://martinvilu.github.io/paltaforma/registry.json",
      pubkey: "RWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3",
    });
    expect(card.trustBadge).toContain("oficial");
    expect(card.shortPubkey).toContain("…");

    // #594: Focus & caret selection restoration
    const fInput = document.createElement("input");
    fInput.value = "Paltaforma";
    document.body.appendChild(fInput);
    fInput.focus();
    fInput.setSelectionRange(2, 5);
    const mgr = createFocusRestorationManager();
    mgr.capture(document);
    fInput.blur();
    expect(mgr.restore(document)).toBe(true);
    expect(document.activeElement).toBe(fInput);
    expect(fInput.selectionStart).toBe(2);
    expect(fInput.selectionEnd).toBe(5);
    fInput.remove();

    // #595: Decorative Unicode glyphs must carry aria-hidden="true"
    const hostDiv = document.createElement("div");
    hostDiv.appendChild(wrapDecorativeSymbol(document, "──▶"));
    expect(findUnmarkedDecorativeGlyphNodes(hostDiv)).toHaveLength(0);
  });

  it("#597: automated WCAG 2.2 accessibility & target-size regression audit on index.html and styles.css", async () => {
    const fs = (await import(/* @vite-ignore */ String("node:fs"))) as {
      readFileSync: (p: string, enc: string) => string;
    };
    const html = fs.readFileSync("index.html", "utf8");
    const css = fs.readFileSync("src/styles.css", "utf8");

    // Ensure every <button> in index.html has visible text OR aria-label (zero nameless buttons)
    const parser = new DOMParser();
    const parsed = parser.parseFromString(html, "text/html");
    const namelessButtons: string[] = [];
    parsed.querySelectorAll("button").forEach((btn) => {
      const hasName =
        Boolean((btn.textContent ?? "").trim()) ||
        Boolean(btn.getAttribute("aria-label")?.trim()) ||
        Boolean(btn.getAttribute("title")?.trim());
      if (!hasName) namelessButtons.push(btn.id || btn.outerHTML.slice(0, 60));
    });
    expect(namelessButtons).toEqual([]);

    // Ensure WCAG 2.2 tokens & target-size rules exist in src/styles.css (#552, #555, #564, #593)
    expect(css).toContain("--space-2: 8px");
    expect(css).toContain("min-block-size: 36px");
    expect(css).toContain('html[data-density="touch"]');
    expect(css).toContain("min-block-size: 48px");
    expect(css).toContain("font-variant-numeric: tabular-nums");
    expect(css).toContain("prefers-reduced-motion: no-preference");
  });
});
