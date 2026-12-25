/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from "vitest";
import { bindCommandPalette, type PaletteCommand } from "../command-palette";
import {
  renderDeclarativeForm,
  renderSearchableMarkdown,
  renderSortableTable,
  renderVisualizationBlock,
} from "../declarative";
import {
  countModifiedAdvancedPrefs,
  createDelayedSkeletonController,
  describeBackupFreshnessHuman,
  describeMacroSteps,
  detectShortcutCollision,
  enforceSinglePrimaryCta,
  formatCacheFreshnessLabel,
  formatCanonicalThreePartError,
  formatPyodideBootStage,
  getKeychainSetupGuide,
  getRelevantPrintControlsForTemplate,
  installConsistentDialogHelp,
  normalizeForgivingInput,
  renderActionableLauncherEmptyState,
  renderBackupRestoreImpactSummary,
  renderLayeredConsentSummary,
  renderQuotaPreventiveGuidance,
  syncAdaptiveTabsOverflow,
  translateTypstErrorToActionable,
} from "../fase11-ux";

const noopFileHost = {
  pickOpen: async () => null,
  release: async () => undefined,
};

describe("Fase 11 QoL — Heurísticas de usabilidad, jerarquía visual y flujo cognitivo (#501–#545)", () => {
  it("#501–#505: single primary CTA, actionable empty state, progressive disclosure, adaptive tabs & consistent ? help", () => {
    document.body.replaceChildren();
    const wrap = document.createElement("div");
    const footer = document.createElement("div");
    footer.className = "dialog-actions";
    const btn1 = document.createElement("button");
    btn1.className = "btn btn-primary";
    btn1.textContent = "Secundario mal marcado";
    const btn2 = document.createElement("button");
    btn2.className = "btn btn-primary";
    btn2.textContent = "Confirmar";
    footer.append(btn1, btn2);

    const dlgSettings = document.createElement("dialog");
    dlgSettings.id = "settings-dialog";
    const hSettings = document.createElement("h1");
    hSettings.textContent = "Ajustes";
    dlgSettings.appendChild(hSettings);

    const dlgPrev = document.createElement("dialog");
    dlgPrev.id = "print-preview-dialog";
    const headPrev = document.createElement("div");
    headPrev.className = "preview-dialog-head";
    const hPrev = document.createElement("h1");
    hPrev.textContent = "Vista previa";
    headPrev.appendChild(hPrev);
    dlgPrev.appendChild(headPrev);

    const tabsNav = document.createElement("nav");
    tabsNav.id = "tabs";
    const overflowBtn = document.createElement("button");
    overflowBtn.hidden = true;
    overflowBtn.textContent = "Más ▾";
    const overflowMenu = document.createElement("div");
    overflowMenu.hidden = true;

    wrap.append(footer, dlgSettings, dlgPrev, tabsNav, overflowBtn, overflowMenu);
    document.body.appendChild(wrap);

    // #501: Demotes extra primary CTA keeping only 1 primary per footer
    expect(enforceSinglePrimaryCta(document)).toBe(1);
    expect(document.querySelectorAll(".dialog-actions .btn-primary")).toHaveLength(1);
    expect(document.querySelector(".dialog-actions .btn-primary")?.textContent).toBe("Confirmar");

    // #502: Actionable empty state with clear filter explanation + 1-click recovery actions
    let cleared = false;
    const emptyCard = renderActionableLauncherEmptyState(document, {
      query: "facturas",
      collection: "Estudio",
      category: "ALL",
      statusFilter: "favorites",
      onClearFilters: () => {
        cleared = true;
      },
      onInstall: () => undefined,
      onOpenCatalog: () => undefined,
    });
    expect(emptyCard.textContent).toContain("búsqueda «facturas»");
    expect(emptyCard.textContent).toContain("colección «Estudio»");
    (emptyCard.querySelector(".btn-primary") as HTMLButtonElement).click();
    expect(cleared).toBe(true);

    // #503: Progressive disclosure counter for modified advanced preferences
    expect(countModifiedAdvancedPrefs({ vim_navigation: false, toast_duration_mode: "4s" })).toBe(0);
    expect(
      countModifiedAdvancedPrefs({
        vim_navigation: true,
        strict_privacy_confirm: true,
        toast_duration_mode: "manual",
      })
    ).toBe(3);

    // #504: Adaptive tab overflow (`Más ▾`) when views exceed 6
    const views = Array.from({ length: 8 }, (_, i) => ({ id: `v${i + 1}`, title: `Vista ${i + 1}` }));
    for (const v of views) {
      const b = document.createElement("button");
      b.className = "btn tab-btn";
      b.textContent = v.title;
      tabsNav.appendChild(b);
    }
    let chosenIdx = -1;
    syncAdaptiveTabsOverflow(document, tabsNav, overflowBtn, overflowMenu, views, "v7", (i) => {
      chosenIdx = i;
    });
    expect(overflowBtn.hidden).toBe(false);
    expect(overflowBtn.textContent).toContain("Más (Vista 7)");
    expect(overflowMenu.querySelectorAll('[role="menuitem"]')).toHaveLength(2);
    overflowMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[1].click();
    expect(chosenIdx).toBe(7);

    // #505: Consistent `?` help installed in dialog headers
    expect(installConsistentDialogHelp(document)).toBe(2);
    const helpBtn = document.querySelector<HTMLButtonElement>(
      "#settings-dialog .dialog-consistent-help-btn"
    )!;
    expect(helpBtn.getAttribute("aria-expanded")).toBe("false");
    helpBtn.click();
    expect(helpBtn.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById("settings-dialog-consistent-help")?.hidden).toBe(false);
  });

  it("#506–#509: Ctrl+K affordance bar, 5-suggestion initial cap, shortcut collision check & macro step preview", () => {
    document.body.replaceChildren();
    const dialog = document.createElement("dialog") as HTMLDialogElement;
    dialog.showModal = vi.fn(() => {
      dialog.setAttribute("open", "");
    });
    dialog.close = vi.fn(() => {
      dialog.removeAttribute("open");
    });
    const input = document.createElement("input");
    const list = document.createElement("ul");
    dialog.append(input, list);
    document.body.appendChild(dialog);

    const cmds: PaletteCommand[] = Array.from({ length: 9 }, (_, i) => ({
      id: `cmd_${i + 1}`,
      label: `Comando ${i + 1}`,
      category: "Acciones",
      run: () => undefined,
    }));
    const pal = bindCommandPalette(document, dialog, input, list, () => cmds);
    pal.open();

    // #506: Persistent navigation affordance bar at the bottom of Ctrl+K
    expect(dialog.querySelector(".palette-affordance-bar")?.textContent).toContain("↑↓ navegar");
    // #507: Initial empty query shows at most 5 items + expand button
    expect(list.querySelectorAll("li.palette-item")).toHaveLength(5);
    const showAllBtn = list.querySelector<HTMLButtonElement>(".palette-show-all-row button")!;
    expect(showAllBtn.textContent).toContain("9 comandos");
    showAllBtn.click();
    expect(list.querySelectorAll("li.palette-item")).toHaveLength(9);

    // #508: Prevent collisions with standard editing shortcuts and duplicate bindings
    expect(detectShortcutCollision({ reload: "Ctrl+C" }, { reload: "Recargar" })).toContain(
      "Copiar texto seleccionado"
    );
    expect(
      detectShortcutCollision(
        { reload: "Ctrl+Shift+R", home: "Shift+Ctrl+R" },
        { reload: "Recargar", home: "Inicio" }
      )
    ).toContain("repetido");
    expect(
      detectShortcutCollision(
        { reload: "Ctrl+R", home: "Alt+Home" },
        { reload: "Recargar", home: "Inicio" }
      )
    ).toBeNull();

    // #509: Numbered human-readable preview of macro steps
    const steps = describeMacroSteps(["backup", "app:org.ejemplo.gastos", "print"]);
    expect(steps[0]).toContain("1. Crear copia de seguridad");
    expect(steps[1]).toContain("2. Abrir la aplicación");
    expect(steps[2]).toContain("3. Abrir vista previa");
  });

  it("#511–#515 & #534 & #544: reward-early-punish-late validation, forgiving inputs, sticky save-and-new, filter chips & form preservation on error", async () => {
    document.body.replaceChildren();

    // #512: Pure forgiving format normalizer
    expect(normalizeForgivingInput("20 12345678 9", "tax_id")).toBe("20-12345678-9");
    expect(normalizeForgivingInput("25/12/2026", "date")).toBe("2026-12-25");
    expect(normalizeForgivingInput("$ 1.250,50", "currency")).toBe("1250.5");

    let shouldFail = true;
    const submitted: Array<Record<string, unknown>> = [];
    const { element: form } = renderDeclarativeForm(
      document,
      {
        type: "object",
        "x-save-and-new": true,
        required: ["cuit", "concepto"],
        properties: {
          fecha_lote: {
            type: "string",
            title: "Fecha lote",
            default: "2026-12-25",
            "x-sticky": true,
          },
          cuit: {
            type: "string",
            title: "CUIT",
            pattern: "^\\d{2}-\\d{8}-\\d{1}$",
            "x-format": "cuit",
          },
          concepto: {
            type: "string",
            title: "Concepto",
            minLength: 4,
          },
        },
      },
      "Guardar",
      noopFileHost,
      async (payload) => {
        if (shouldFail) throw new Error("E_OFFLINE: sin conexión");
        submitted.push(payload);
      }
    );
    document.body.appendChild(form);

    // #513: Persistent format hint rendered outside placeholder and linked via aria-describedby
    const cuitInput = form.querySelector<HTMLInputElement>("#field_cuit")!;
    const conceptoInput = form.querySelector<HTMLInputElement>("#field_concepto")!;
    expect(form.querySelector("#field_cuit_fmt_hint")?.textContent).toContain("20-12345678-9");
    expect(cuitInput.getAttribute("aria-describedby")).toContain("field_cuit_fmt_hint");

    // #511: Typing too-short value for the first time does NOT show premature red error before blur
    conceptoInput.value = "ab";
    conceptoInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(form.querySelector<HTMLElement>("#field_concepto_err")?.hidden).toBe(true);

    // Leaving the field (`focusout`) triggers late punishment + links error id in aria-describedby
    conceptoInput.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(form.querySelector<HTMLElement>("#field_concepto_err")?.hidden).toBe(false);
    expect(conceptoInput.getAttribute("aria-describedby")).toContain("field_concepto_err");

    // Fixing value rewards immediately on `input` without waiting for another blur!
    conceptoInput.value = "Abono mensual";
    conceptoInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(form.querySelector<HTMLElement>("#field_concepto_err")?.hidden).toBe(true);
    expect(conceptoInput.getAttribute("aria-describedby") ?? "").not.toContain("field_concepto_err");

    // #512: Pasting CUIT with spaces normalizes on focusout
    cuitInput.value = "20 30405060 9";
    cuitInput.dispatchEvent(new Event("input", { bubbles: true }));
    cuitInput.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(cuitInput.value).toBe("20-30405060-9");

    // #544: Submitting when action throws preserves typed values intact!
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 15));
    expect(conceptoInput.value).toBe("Abono mensual");

    // #514: "Guardar y cargar otro" keeps sticky field (`fecha_lote`) and resets non-sticky fields
    shouldFail = false;
    const saveAndNewBtn = form.querySelector<HTMLButtonElement>(".save-and-new-btn")!;
    expect(saveAndNewBtn.hidden).toBe(false);
    saveAndNewBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    expect(submitted).toHaveLength(1);
    expect((form.querySelector("#field_fecha_lote") as HTMLInputElement).value).toBe("2026-12-25");
    expect(conceptoInput.value).toBe("");

    // #534: Explicit disabledReason disables submit buttons and displays visible explanation
    const { element: roForm } = renderDeclarativeForm(
      document,
      { type: "object", properties: { a: { type: "string", title: "Campo" } } },
      "Importar",
      noopFileHost,
      async () => undefined,
      { disabledReason: "Deshabilitado en Modo seguro de solo lectura" }
    );
    expect((roForm.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(true);
    expect(roForm.querySelector(".disabled-reason-hint")?.textContent).toContain("Modo seguro");

    // #515: Active filter chips bar + "Mostrando X de Y" counter in data_table
    const tbl = renderSortableTable(
      document,
      "Movimientos",
      ["Concepto", "Categoría"],
      [
        ["Luz", "Servicios"],
        ["Resma A4", "Insumos"],
        ["Fibra", "Servicios"],
      ]
    );
    const searchIn = tbl.querySelector<HTMLInputElement>('input[type="search"]')!;
    searchIn.value = "Servicios";
    searchIn.dispatchEvent(new Event("input", { bubbles: true }));
    const chipsBar = tbl.querySelector<HTMLElement>(".table-active-filters-bar")!;
    expect(chipsBar.hidden).toBe(false);
    expect(chipsBar.textContent).toContain("Mostrando 2 de 3");
    (chipsBar.querySelector(".filter-chip button") as HTMLButtonElement).click();
    expect(searchIn.value).toBe("");
    expect(chipsBar.hidden).toBe(true);
  });

  it("#517–#520: Markdown TOC scrollspy, direct SVG chart labels (<=8 items) & primary hero KPI card", () => {
    // #517: Markdown TOC marks first heading active and updates aria-current on click
    const md = renderSearchableMarkdown(
      document,
      "# Guía\n\n## Instalación\nTexto\n\n## Respaldos\nTexto\n\n## Seguridad\nTexto\n\n## Impresión\nTexto"
    );
    const tocLinks = md.querySelectorAll<HTMLButtonElement>(".md-toc button.md-toc-link");
    expect(tocLinks.length).toBeGreaterThanOrEqual(4);
    expect(tocLinks[0].classList.contains("is-active-heading")).toBe(true);
    tocLinks[2].click();
    expect(tocLinks[2].getAttribute("aria-current")).toBe("location");

    // #518 & #520: Direct value labels on bar chart + hero primary KPI card
    const dash = renderVisualizationBlock(document, {
      type: "dashboard",
      blocks: [
        {
          type: "cards",
          items: [
            { label: "Saldo neto", value: "$ 420.000", primary: true },
            { label: "Comprobantes", value: "18" },
          ],
        },
        {
          type: "chart",
          chart_type: "bar",
          title: "Ventas por trimestre",
          data: [
            { label: "T1", value: 120 },
            { label: "T2", value: 180 },
          ],
        },
      ],
    });
    expect(dash.querySelectorAll(".kpi-card.kpi-hero")).toHaveLength(1);
    expect(dash.querySelectorAll("svg .chart-direct-label").length).toBeGreaterThanOrEqual(2);
  });

  it("#521–#545: backup impact table, human freshness, quota >85% card, Typst hints, delayed skeleton & 3-part errors", () => {
    vi.useFakeTimers();
    try {
      const pane = document.createElement("div");
      const sr = document.createElement("span");

      // #521: Backup restore impact table
      const impact = renderBackupRestoreImpactSummary(
        document,
        { "principal.sqlite": 12 },
        { "principal.sqlite": 20 },
        "2026-12-25T10:30:00Z"
      );
      expect(impact.textContent).toContain("+8 registro(s)");

      // #522: Human-language backup freshness
      const now = Date.parse("2026-12-25T15:00:00Z");
      expect(describeBackupFreshnessHuman(null, now).label).toBe("Sin respaldo todavía");
      expect(describeBackupFreshnessHuman("2026-12-25T10:00:00Z", now).label).toContain(
        "respaldado hoy"
      );
      expect(describeBackupFreshnessHuman("2026-12-01T10:00:00Z", now).tone).toBe("warn");

      // #524: Quota preventive guidance (>= 85%)
      expect(renderQuotaPreventiveGuidance(document, 70, () => undefined, () => undefined)).toBeNull();
      const qCard = renderQuotaPreventiveGuidance(document, 91, () => undefined, () => undefined)!;
      expect(qCard.textContent).toContain("91%");

      // #528 & #529: Actionable Typst compiler hint + thermal receipt control filtering
      expect(translateTypstErrorToActionable("error: unclosed delimiter")).toContain("Sugerencia:");
      expect(
        getRelevantPrintControlsForTemplate("@platform/receipt:1.0", "ticket-80mm").supportsDuplex
      ).toBe(false);
      expect(getRelevantPrintControlsForTemplate("@platform/report:1.0", "a4").supportsDuplex).toBe(
        true
      );

      // #536, #538, #540: Layered consent summary, cache freshness & OS keychain guide
      const consent = renderLayeredConsentSummary(document, {
        module_id: "org.ejemplo.local",
        name: "Local",
        version: "1.0.0",
        summary: "Demo",
        is_upgrade: false,
        requires_reconsent: false,
        unsigned_local_warning: false,
        permissions_summary: ["SQLite local (principal)"],
      });
      expect(consent.textContent).toContain("100% Local");
      expect(formatCacheFreshnessLabel(600, false)).toContain("10 min");
      expect(getKeychainSetupGuide("Mozilla/5.0 (X11; Linux x86_64)")).toContain("Secret Service");

      // #541: Zero-CLS skeleton activates ONLY after 150 ms delay
      const sk = createDelayedSkeletonController(pane, sr, 150);
      sk.start("Cargando tabla…");
      vi.advanceTimersByTime(100);
      expect(pane.hasAttribute("aria-busy")).toBe(false);
      vi.advanceTimersByTime(60);
      expect(pane.getAttribute("aria-busy")).toBe("true");
      expect(sr.textContent).toContain("Cargando tabla…");
      sk.finish();
      expect(pane.hasAttribute("aria-busy")).toBe(false);

      // #542 & #545: Canonical 3-part errors + 3-stage Pyodide boot verbalization
      const err3 = formatCanonicalThreePartError("E_QUOTA_EXCEEDED: límite superado");
      expect(err3.formatted).toContain("Causa:");
      expect(err3.formatted).toContain("Acción sugerida:");
      expect(formatPyodideBootStage(1, "Gestor")).toContain("1/3");
      expect(formatPyodideBootStage(3, "Gestor")).toContain("3/3");
    } finally {
      vi.useRealTimers();
    }
  });
});
