// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderCalendarView, renderKanbanBoard } from "../controls/board-calendar";
import {
  clearAllFormDrafts,
  clearFormDraft,
  getFormDraftSavedAt,
  isEncryptedSessionDraftsEnabled,
  loadEncryptedSessionDraft,
  loadFormDraft,
  saveEncryptedSessionDraft,
  saveFormDraft,
  setEncryptedSessionDraftsEnabled,
} from "../controls/drafts";
import {
  buildDashboardTextSummary,
  renderCalendarHeatmap,
  renderFunnelChart,
  renderGaugeChart,
  renderKeyValue,
  renderMarkdownDiff,
} from "../controls/viz-widgets";
import {
  applyI18nToDocument,
  formatCurrencyRegional,
  formatNumberRegional,
  formatRelativeTimeLocalized,
  getRegionalFormatConfig,
  getUiLocale,
  normalizeUiLocale,
  setRegionalFormatConfig,
  setUiLocale,
  t,
} from "../i18n";

beforeEach(() => {
  clearAllFormDrafts();
  setEncryptedSessionDraftsEnabled(false);
  sessionStorage.clear();
  setUiLocale("es-AR");
  setRegionalFormatConfig({ numberLocale: "es-AR", currency: "ARS", weekStartsOn: 1 });
});

describe("controls/board-calendar: Kanban y Calendario mensual", () => {
  it("renderiza columnas Kanban y mueve tarjetas mediante botones ←/→ y drag-and-drop", () => {
    const moved: Array<[string, string]> = [];
    const board = renderKanbanBoard(
      document,
      {
        title: "Pendientes",
        columns: [
          { id: "todo", title: "Por hacer" },
          { id: "doing", title: "En curso" },
          { id: "done", title: "Hecho" },
        ],
        cards: [
          { id: "c1", title: "Emitir factura", column: "todo", subtitle: "Cliente A", badge: "Urgente" },
          { id: "c2", title: "Conciliar banco", column: "doing" },
        ],
      },
      (cardId, toCol) => {
        moved.push([cardId, toCol]);
      }
    );

    expect(board.querySelectorAll(".kanban-column").length).toBe(3);
    // Click move-right on card c1 -> moves from todo to doing
    const moveRight = board.querySelector('[data-card-id="c1"] .kanban-move-right') as HTMLButtonElement;
    moveRight.click();
    expect(moved).toEqual([["c1", "doing"]]);

    // Now c1 is in "doing" and has both left and right buttons
    const moveLeft = board.querySelector('[data-card-id="c1"] .kanban-move-left') as HTMLButtonElement;
    expect(moveLeft).toBeTruthy();

    // Drag c2 from doing to done
    const card2 = board.querySelector('[data-card-id="c2"]') as HTMLElement;
    const doneCol = board.querySelector('[data-column-id="done"]') as HTMLElement;
    card2.dispatchEvent(new Event("dragstart", { bubbles: true }));
    doneCol.dispatchEvent(new Event("dragover", { bubbles: true, cancelable: true }));
    expect(doneCol.classList.contains("is-drag-over")).toBe(true);
    doneCol.dispatchEvent(new Event("drop", { bubbles: true, cancelable: true }));
    expect(moved).toEqual([
      ["c1", "doing"],
      ["c2", "done"],
    ]);
  });

  it("renderiza calendario mensual, muestra detalle al elegir evento y navega entre años", () => {
    const selected: string[] = [];
    const cal = renderCalendarView(
      document,
      {
        title: "Vencimientos",
        year: 2026,
        month: 12,
        events: [
          { id: "e1", date: "2026-12-15", title: "IVA Mensual", detail: "Presentar F.2002", tone: "warning" },
          { id: "e2", date: "2027-01-05", title: "Sueldos", tone: "info" },
        ],
      },
      (ev) => selected.push(ev.title)
    );

    const pills = cal.querySelectorAll<HTMLButtonElement>(".calendar-event-pill");
    expect(pills.length).toBe(1);
    expect(pills[0].textContent).toBe("IVA Mensual");

    pills[0].click();
    const detail = cal.querySelector(".calendar-detail-box") as HTMLElement;
    expect(detail.hidden).toBe(false);
    expect(detail.textContent).toContain("Presentar F.2002");
    expect(selected).toEqual(["IVA Mensual"]);

    // Advance from Dec 2026 -> Jan 2027
    const buttons = cal.querySelectorAll<HTMLButtonElement>(".calendar-header button");
    buttons[1].click(); // Mes siguiente
    const nextPills = cal.querySelectorAll<HTMLButtonElement>(".calendar-event-pill");
    expect(nextPills.length).toBe(1);
    expect(nextPills[0].textContent).toBe("Sueldos");

    // Go back from Jan 2027 -> Dec 2026
    buttons[0].click(); // Mes anterior
    expect(cal.querySelectorAll(".calendar-event-pill")[0].textContent).toBe("IVA Mensual");
  });
});

describe("controls/drafts: borradores en memoria y cifrado efímero AES-GCM en sesión", () => {
  it("guarda, clona, reporta timestamp y limpia borradores en memoria", () => {
    saveFormDraft("form:cliente", { nombre: "Ana", monto: 1200 });
    const loaded = loadFormDraft("form:cliente");
    expect(loaded).toEqual({ nombre: "Ana", monto: 1200 });
    expect(getFormDraftSavedAt("form:cliente")).toBeTypeOf("number");

    // Returned copy must not mutate internal draft store
    loaded!.nombre = "Modificado";
    expect(loadFormDraft("form:cliente")?.nombre).toBe("Ana");

    clearFormDraft("form:cliente");
    expect(loadFormDraft("form:cliente")).toBeNull();
    expect(getFormDraftSavedAt("form:cliente")).toBeNull();
  });

  it("cifra y descifra borradores en sessionStorage con AES-GCM y rechaza manipulación", async () => {
    expect(isEncryptedSessionDraftsEnabled()).toBe(false);
    expect(await saveEncryptedSessionDraft("k1", { secreto: "123" })).toBe(false);
    expect(await loadEncryptedSessionDraft("k1")).toBeNull();

    setEncryptedSessionDraftsEnabled(true);
    expect(isEncryptedSessionDraftsEnabled()).toBe(true);

    const ok = await saveEncryptedSessionDraft("k1", { cuit: "20-12345678-9" });
    expect(ok).toBe(true);

    const rawStored = sessionStorage.getItem("palta_enc_draft_v1:k1") ?? "";
    expect(rawStored).not.toContain("20-12345678-9");

    const decrypted = await loadEncryptedSessionDraft("k1");
    expect(decrypted).toEqual({ cuit: "20-12345678-9" });

    // Tampered ciphertext fails gracefully with null
    sessionStorage.setItem("palta_enc_draft_v1:k1", JSON.stringify({ iv: "AAAA", ct: "BBBB" }));
    expect(await loadEncryptedSessionDraft("k1")).toBeNull();

    clearAllFormDrafts();
    expect(sessionStorage.getItem("palta_enc_draft_v1:k1")).toBeNull();
  });
});

describe("controls/viz-widgets: diff, key-value, dashboard summary, heatmap, funnel y gauge", () => {
  it("calcula diff línea a línea, key-value y resumen textual del tablero", () => {
    const diffEl = renderMarkdownDiff(document, "Linea 1\nVieja\nLinea 3", "Linea 1\nNueva\nLinea 3", {
      beforeLabel: "v1",
      afterLabel: "v2",
    });
    expect(diffEl.querySelector(".diff-header")!.textContent).toContain("v1 → v2 · +1 / -1 línea(s)");
    expect(diffEl.querySelectorAll(".diff-add").length).toBe(1);
    expect(diffEl.querySelectorAll(".diff-del").length).toBe(1);

    const kv = renderKeyValue(document, [
      { label: "Activo", value: true },
      { label: "Archivado", value: false },
      { label: "Nota", value: null },
      { label: "Saldo", value: 450 },
    ]);
    expect(kv.textContent).toContain("Sí");
    expect(kv.textContent).toContain("No");
    expect(kv.textContent).toContain("-");
    expect(kv.textContent).toContain("450");

    const summary = buildDashboardTextSummary({
      title: "Resumen Mensual",
      blocks: [
        { type: "cards", title: "Indicadores", items: [{ label: "Ingresos", value: "$ 100", delta: "+5%" }] },
        { type: "key_value", items: [{ label: "Moneda", value: "ARS" }] },
        { type: "table", columns: ["Mes", { label: "Total" }], rows: [["Dic", 500]] },
        { type: "chart", unit: "k", data: [{ label: "Dic", value: 12 }] },
      ],
    });
    expect(summary).toContain("Resumen Mensual");
    expect(summary).toContain("Ingresos: $ 100 (+5%)");
    expect(summary).toContain("Tabla (1 fila(s)): Mes | Total");
    expect(summary).toContain("- Dic: 12 k");
  });

  it("renderiza mapa de calor, embudo y medidor semicircular (incluyendo estados vacíos y umbrales)", () => {
    const emptyHeat = renderCalendarHeatmap(document, { title: "Actividad", data: [] });
    expect(emptyHeat.textContent).toContain("Sin registros diarios");

    const heat = renderCalendarHeatmap(document, {
      title: "Actividad",
      unit: "ops",
      data: [
        { date: "2026-12-01", value: 0 },
        { date: "2026-12-02", value: 8, label: "Pico" },
      ],
    });
    const cells = heat.querySelectorAll(".heatmap-cell");
    expect(cells.length).toBe(2);
    cells[1].dispatchEvent(new Event("mouseenter"));
    expect(heat.querySelector(".chart-tooltip")!.textContent).toContain("2026-12-02: 8 ops (Pico)");

    const emptyFunnel = renderFunnelChart(document, { data: [] });
    expect(emptyFunnel.textContent).toContain("Sin etapas");

    const funnel = renderFunnelChart(document, {
      title: "Ventas",
      unit: "leads",
      data: [
        { label: "Visitas", value: 200 },
        { label: "Cierres", value: 50 },
      ],
    });
    expect(funnel.querySelectorAll(".funnel-stage").length).toBe(2);
    expect(funnel.textContent).toContain("Cierres: 50 leads (25%)");

    const gaugeHigh = renderGaugeChart(document, { title: "Meta", value: 85, max: 100, unit: "%" });
    const gaugeMid = renderGaugeChart(document, { value: 50, max: 100 });
    const gaugeLow = renderGaugeChart(document, { value: 10, max: 100 });
    expect(gaugeHigh.querySelector(".gauge-arc-fill")!.getAttribute("stroke")).toBe("#2d6a4f");
    expect(gaugeMid.querySelector(".gauge-arc-fill")!.getAttribute("stroke")).toBe("#d97706");
    expect(gaugeLow.querySelector(".gauge-arc-fill")!.getAttribute("stroke")).toBe("#dc2626");
  });
});

describe("i18n: locales, formato regional independiente, tiempo relativo y DOM", () => {
  it("normaliza idiomas, traduce claves con fallback y aplica al DOM", () => {
    expect(normalizeUiLocale("en")).toBe("en");
    expect(normalizeUiLocale("pt-BR")).toBe("pt-BR");
    expect(normalizeUiLocale("fr-FR")).toBe("es-AR");

    setUiLocale("en");
    expect(getUiLocale()).toBe("en");
    expect(t("topbar.settings")).toBe("Settings");
    expect(t("clave.inexistente")).toBe("clave.inexistente");

    document.body.innerHTML = `
      <span data-i18n="status.ready"></span>
      <input data-i18n-placeholder="launcher.search_placeholder" />
    `;
    applyI18nToDocument(document, "pt-BR");
    expect(document.documentElement.lang).toBe("pt-BR");
    expect(document.querySelector("[data-i18n]")!.textContent).toBe("Pronto");
    expect((document.querySelector("input") as HTMLInputElement).placeholder).toContain("Buscar aplicativos");
  });

  it("formatea números, monedas y timestamps relativos en todos los rangos temporales", () => {
    setRegionalFormatConfig({ numberLocale: "en-US", currency: "USD", weekStartsOn: 0 });
    expect(getRegionalFormatConfig()).toEqual({ numberLocale: "en-US", currency: "USD", weekStartsOn: 0 });
    expect(formatNumberRegional(1234.56)).toBe("1,234.56");
    expect(formatCurrencyRegional(99.5)).toContain("99.50");

    const now = Date.UTC(2026, 11, 26, 12, 0, 0);
    expect(formatRelativeTimeLocalized("invalid-date", "es-AR", now)).toBe("");
    expect(formatRelativeTimeLocalized(now - 30_000, "es-AR", now).length).toBeGreaterThan(0);
    expect(formatRelativeTimeLocalized(now - 5 * 60_000, "en", now)).toContain("5 minutes ago");
    expect(formatRelativeTimeLocalized(now - 3 * 3600_000, "en", now)).toContain("3 hours ago");
    expect(formatRelativeTimeLocalized(now - 24 * 3600_000, "en", now)).toContain("at");
    expect(formatRelativeTimeLocalized(now - 5 * 86400_000, "en", now)).toContain("5 days ago");
    expect(formatRelativeTimeLocalized(now - 65 * 86400_000, "en", now)).toContain("2 months ago");
    expect(formatRelativeTimeLocalized(now - 400 * 86400_000, "en", now)).toContain("year");
  });
});

// Keep vi referenced cleanly for typecheck
void vi;
