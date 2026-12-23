/**
 * Data Visualization Controls (TCB).
 *
 * Components:
 * - KPI Cards (`cards`)
 * - Key-Value Summary (`key_value`)
 * - Pure DOM-SVG Charts (`chart`: bar, bar-horizontal, line, donut) — zero `innerHTML`
 * - Goal Progress List (`progress_list`)
 * - Event Timeline (`timeline`)
 * - Accessible Sortable & Filterable Table (`table`)
 * - Composite Dashboard (`dashboard`)
 */

import { renderSafeMarkdown, renderSearchableMarkdown } from "./text-editor";

const SVG_NS = "http://www.w3.org/2000/svg";
// #37 Okabe-Ito colorblind-safe palette
export const CHART_PALETTE = [
  "#0072B2",
  "#E69F00",
  "#009E73",
  "#CC79A7",
  "#56B4E9",
  "#D55E00",
  "#004D40",
  "#332288",
];

export interface KpiCardItem {
  label: string;
  value: string | number;
  delta?: string;
  trend?: "up" | "down" | "flat";
  tone?: "neutral" | "positive" | "negative" | "warning";
}

export function renderKpiCards(doc: Document, items: KpiCardItem[]): HTMLElement {
  const grid = doc.createElement("div");
  grid.className = "kpi-grid";

  for (const item of items) {
    const card = doc.createElement("article");
    card.className = `kpi-card tone-${item.tone ?? "neutral"}`;

    const lbl = doc.createElement("span");
    lbl.className = "kpi-label";
    lbl.textContent = String(item.label);

    const val = doc.createElement("strong");
    val.className = "kpi-value";
    val.textContent = String(item.value);

    card.append(lbl, val);
    // #38 Trend arrow + variation badge
    if (item.delta || item.trend) {
      const inferredTrend =
        item.trend ??
        (item.delta?.trim().startsWith("+")
          ? "up"
          : item.delta?.trim().startsWith("-")
            ? "down"
            : "flat");
      const arrow = inferredTrend === "up" ? "▲" : inferredTrend === "down" ? "▼" : "•";
      const delta = doc.createElement("span");
      delta.className = `kpi-delta trend-${inferredTrend}`;
      delta.textContent = item.delta ? `${arrow} ${item.delta}` : arrow;
      card.appendChild(delta);
    }
    grid.appendChild(card);
  }
  return grid;
}

export interface KeyValueItem {
  label: string;
  value: string | number | boolean | null;
}

export function renderKeyValue(doc: Document, items: KeyValueItem[]): HTMLElement {
  const dl = doc.createElement("dl");
  dl.className = "kv-list";

  for (const item of items) {
    const row = doc.createElement("div");
    row.className = "kv-row";

    const dt = doc.createElement("dt");
    dt.textContent = String(item.label);

    const dd = doc.createElement("dd");
    dd.textContent =
      item.value === null || item.value === undefined
        ? "-"
        : typeof item.value === "boolean"
          ? item.value
            ? "Sí"
            : "No"
          : String(item.value);

    row.append(dt, dd);
    dl.appendChild(row);
  }
  return dl;
}

export interface ChartDatum {
  label: string;
  value: number;
  color?: string;
}

export interface ChartSpec {
  chart_type: "bar" | "bar-horizontal" | "line" | "donut";
  title?: string;
  unit?: string;
  target?: number;
  target_label?: string;
  data?: ChartDatum[];
  labels?: string[];
  values?: number[];
}

export interface ChartRenderOptions {
  onDownloadSvg?: (svgMarkup: string, fileName: string) => void;
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string | number> = {}
): SVGElementTagNameMap[K] {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function serializeChartSvg(svg: SVGSVGElement): string {
  svg.setAttribute("xmlns", SVG_NS);
  if (typeof XMLSerializer !== "undefined") {
    return new XMLSerializer().serializeToString(svg);
  }
  return svg.outerHTML;
}

export function renderChart(
  doc: Document,
  spec: ChartSpec,
  opts?: ChartRenderOptions
): HTMLElement {
  const card = doc.createElement("figure");
  card.className = "chart-card";

  const rawData: ChartDatum[] = Array.isArray(spec.data)
    ? spec.data
    : Array.isArray(spec.labels) && Array.isArray(spec.values)
      ? spec.labels.map((label, i) => ({ label: String(label), value: Number(spec.values?.[i] ?? 0) }))
      : [];
  const data = rawData.filter((d) => Number.isFinite(Number(d.value)));

  // #35 Interactive tooltip container
  const tooltip = doc.createElement("div");
  tooltip.className = "chart-tooltip";
  tooltip.setAttribute("role", "tooltip");
  tooltip.hidden = true;

  const showTip = (text: string) => {
    tooltip.textContent = text;
    tooltip.hidden = false;
  };
  const hideTip = () => {
    tooltip.hidden = true;
  };

  const headBar = doc.createElement("div");
  headBar.className = "chart-head-bar";
  if (spec.title) {
    const cap = doc.createElement("figcaption");
    cap.className = "chart-title";
    cap.textContent = spec.title;
    headBar.appendChild(cap);
  }
  card.appendChild(headBar);

  if (data.length === 0) {
    // Fase 1 #19: Friendly empty-state visual for charts with no data
    const emptyBox = doc.createElement("div");
    emptyBox.className = "chart-empty-state";
    const iconSvg = svgEl(doc, "svg", {
      viewBox: "0 0 64 40",
      width: 64,
      height: 40,
      "aria-hidden": "true",
    });
    iconSvg.appendChild(svgEl(doc, "rect", { x: 6, y: 22, width: 10, height: 14, rx: 2, fill: "currentColor", opacity: 0.25 }));
    iconSvg.appendChild(svgEl(doc, "rect", { x: 24, y: 12, width: 10, height: 24, rx: 2, fill: "currentColor", opacity: 0.25 }));
    iconSvg.appendChild(svgEl(doc, "rect", { x: 42, y: 6, width: 10, height: 30, rx: 2, fill: "currentColor", opacity: 0.25 }));
    const emptyMsg = doc.createElement("p");
    emptyMsg.className = "muted";
    emptyMsg.textContent = "Todavía no hay datos suficientes para graficar este período.";
    emptyBox.append(iconSvg, emptyMsg);
    card.appendChild(emptyBox);
    return card;
  }

  const unit = spec.unit ? ` ${spec.unit}` : "";
  let exportSvgRef: SVGSVGElement | null = null;

  const attachDownloadBtn = (svgNode: SVGSVGElement) => {
    exportSvgRef = svgNode;
    const btnDl = doc.createElement("button");
    btnDl.type = "button";
    btnDl.className = "btn btn-sm btn-ghost";
    btnDl.textContent = "Descargar SVG";
    btnDl.addEventListener("click", () => {
      if (!exportSvgRef) return;
      const markup = serializeChartSvg(exportSvgRef);
      const slug =
        (spec.title ?? "grafico")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "") || "grafico";
      const fileName = `${slug}.svg`;
      if (opts?.onDownloadSvg) {
        opts.onDownloadSvg(markup, fileName);
      } else if (typeof URL.createObjectURL === "function") {
        const blob = new Blob([markup], { type: "image/svg+xml;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = doc.createElement("a");
        a.href = url;
        a.download = fileName;
        a.click();
        URL.revokeObjectURL(url);
      }
    });
    headBar.appendChild(btnDl);
  };

  if (spec.chart_type === "bar-horizontal") {
    const max = Math.max(
      ...data.map((d) => Math.max(0, d.value)),
      typeof spec.target === "number" ? spec.target : 0,
      1
    );
    const list = doc.createElement("div");
    list.className = "hbar-list";

    data.forEach((d, idx) => {
      const row = doc.createElement("div");
      row.className = "hbar-row";
      row.tabIndex = 0;
      const tipText = `${d.label}: ${d.value}${unit}`;
      row.addEventListener("mouseenter", () => showTip(tipText));
      row.addEventListener("focus", () => showTip(tipText));
      row.addEventListener("mouseleave", hideTip);
      row.addEventListener("blur", hideTip);

      const head = doc.createElement("div");
      head.className = "hbar-head";
      const lbl = doc.createElement("span");
      lbl.textContent = d.label;
      const val = doc.createElement("strong");
      val.textContent = `${d.value}${unit}`;
      head.append(lbl, val);

      const track = doc.createElement("div");
      track.className = "hbar-track";
      const fill = doc.createElement("div");
      fill.className = "hbar-fill";
      const pct = Math.max(0, Math.min(100, (d.value / max) * 100));
      fill.style.width = `${pct}%`;
      fill.style.backgroundColor = d.color ?? CHART_PALETTE[idx % CHART_PALETTE.length];
      track.appendChild(fill);

      row.append(head, track);
      list.appendChild(row);
    });

    // Also build a clean SVG representation for #36 download
    const dlSvg = svgEl(doc, "svg", {
      viewBox: `0 0 480 ${Math.max(60, data.length * 32 + 20)}`,
      width: 480,
      height: Math.max(60, data.length * 32 + 20),
    });
    data.forEach((d, idx) => {
      const y = 14 + idx * 30;
      const w = Math.max(2, (Math.max(0, d.value) / max) * 260);
      const t = svgEl(doc, "text", { x: 8, y: y + 13, "font-size": 12, fill: "#1b2620" });
      t.textContent = d.label;
      dlSvg.appendChild(t);
      dlSvg.appendChild(
        svgEl(doc, "rect", {
          x: 150,
          y,
          width: w,
          height: 16,
          rx: 3,
          fill: d.color ?? CHART_PALETTE[idx % CHART_PALETTE.length],
        })
      );
      const v = svgEl(doc, "text", { x: 158 + w, y: y + 13, "font-size": 12, fill: "#1b2620" });
      v.textContent = `${d.value}${unit}`;
      dlSvg.appendChild(v);
    });
    attachDownloadBtn(dlSvg);

    card.append(list, tooltip);
    return card;
  }

  if (spec.chart_type === "donut") {
    const hiddenIndices = new Set<number>();
    const layout = doc.createElement("div");
    layout.className = "donut-layout";

    const svg = svgEl(doc, "svg", {
      viewBox: "0 0 180 180",
      width: 180,
      height: 180,
      role: "img",
      "aria-label": spec.title ?? "Gráfico de anillo",
    });

    const legend = doc.createElement("ul");
    legend.className = "chart-legend";

    const cx = 90;
    const cy = 90;
    const r = 64;
    const circumference = 2 * Math.PI * r;

    const redrawDonut = () => {
      svg.replaceChildren();
      legend.replaceChildren();
      const visible = data
        .map((d, idx) => ({ d, idx }))
        .filter(({ idx }) => !hiddenIndices.has(idx));
      const total = visible.reduce((acc, x) => acc + Math.max(0, x.d.value), 0) || 1;
      let offset = 0;

      for (const { d, idx } of visible) {
        const ratio = Math.max(0, d.value) / total;
        const dash = ratio * circumference;
        const tipText = `${d.label}: ${d.value}${unit} (${Math.round(ratio * 100)}%)`;
        const seg = svgEl(doc, "circle", {
          cx,
          cy,
          r,
          fill: "none",
          stroke: d.color ?? CHART_PALETTE[idx % CHART_PALETTE.length],
          "stroke-width": 26,
          "stroke-dasharray": `${dash} ${circumference - dash}`,
          "stroke-dashoffset": -offset,
          transform: `rotate(-90 ${cx} ${cy})`,
        });
        seg.addEventListener("mouseenter", () => showTip(tipText));
        seg.addEventListener("mouseleave", hideTip);
        const title = svgEl(doc, "title");
        title.textContent = tipText;
        seg.appendChild(title);
        svg.appendChild(seg);
        offset += dash;
      }

      const centerText = svgEl(doc, "text", {
        x: cx,
        y: cy + 5,
        "text-anchor": "middle",
        class: "chart-center-text",
      });
      centerText.textContent = visible.length === 0 ? "0" : `${Math.round(total)}${unit}`;
      svg.appendChild(centerText);

      // Fase 1 #20: Interactive legend buttons toggle series visibility
      data.forEach((d, idx) => {
        const isHidden = hiddenIndices.has(idx);
        const li = doc.createElement("li");
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = isHidden ? "legend-toggle is-muted" : "legend-toggle";
        btn.setAttribute("aria-pressed", isHidden ? "false" : "true");
        const dot = doc.createElement("span");
        dot.className = "legend-dot";
        dot.style.backgroundColor = d.color ?? CHART_PALETTE[idx % CHART_PALETTE.length];
        const pct = isHidden ? 0 : Math.round((Math.max(0, d.value) / total) * 100);
        btn.append(dot, doc.createTextNode(`${d.label}: ${d.value}${unit} (${pct}%)`));
        btn.addEventListener("click", () => {
          if (hiddenIndices.has(idx)) hiddenIndices.delete(idx);
          else hiddenIndices.add(idx);
          redrawDonut();
        });
        li.appendChild(btn);
        legend.appendChild(li);
      });
    };

    redrawDonut();
    attachDownloadBtn(svg);
    layout.append(svg, legend);
    card.append(layout, tooltip);
    return card;
  }

  // Vertical bar or line SVG chart (with Fase 1 #20 interactive legend toggling for bars)
  const width = 520;
  const height = 220;
  const padL = 44;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const targetVal = typeof spec.target === "number" && Number.isFinite(spec.target) ? spec.target : null;

  const svg = svgEl(doc, "svg", {
    viewBox: `0 0 ${width} ${height}`,
    class: "chart-svg",
    role: "img",
    "aria-label": spec.title ?? "Gráfico de datos",
  });

  const hiddenBars = new Set<number>();
  const legendUl = doc.createElement("ul");
  legendUl.className = "chart-legend";
  legendUl.style.display = "flex";
  legendUl.style.flexWrap = "wrap";
  legendUl.style.gap = "6px 10px";

  const drawCartesian = () => {
    svg.replaceChildren();
    legendUl.replaceChildren();

    const visibleItems = data
      .map((d, idx) => ({ d, idx }))
      .filter(({ idx }) => !hiddenBars.has(idx));

    const maxVal = Math.max(
      ...visibleItems.map(({ d }) => Math.max(0, d.value)),
      targetVal ?? 0,
      1
    );

    // Horizontal guide lines
    for (let step = 0; step <= 4; step++) {
      const y = padT + (plotH * step) / 4;
      svg.appendChild(
        svgEl(doc, "line", { x1: padL, y1: y, x2: width - padR, y2: y, class: "chart-grid" })
      );
      const labelVal = Math.round(maxVal * (1 - step / 4));
      const txt = svgEl(doc, "text", {
        x: padL - 6,
        y: y + 4,
        "text-anchor": "end",
        class: "chart-axis-label",
      });
      txt.textContent = String(labelVal);
      svg.appendChild(txt);
    }

    if (spec.chart_type === "line") {
      const points = visibleItems.map(({ d }, pos) => {
        const x =
          visibleItems.length <= 1
            ? padL + plotW / 2
            : padL + (plotW * pos) / (visibleItems.length - 1);
        const y = padT + plotH - (Math.max(0, d.value) / maxVal) * plotH;
        return { x, y, d };
      });

      if (points.length > 0) {
        const polyline = svgEl(doc, "polyline", {
          fill: "none",
          stroke: CHART_PALETTE[0],
          "stroke-width": 2.5,
          points: points.map((p) => `${p.x},${p.y}`).join(" "),
        });
        svg.appendChild(polyline);
      }

      for (const p of points) {
        const tipText = `${p.d.label}: ${p.d.value}${unit}`;
        const dot = svgEl(doc, "circle", {
          cx: p.x,
          cy: p.y,
          r: 5,
          fill: p.d.color ?? CHART_PALETTE[0],
          class: "chart-point",
        });
        dot.addEventListener("mouseenter", () => showTip(tipText));
        dot.addEventListener("mouseleave", hideTip);
        const t = svgEl(doc, "title");
        t.textContent = tipText;
        dot.appendChild(t);
        svg.appendChild(dot);

        const xLbl = svgEl(doc, "text", {
          x: p.x,
          y: height - 10,
          "text-anchor": "middle",
          class: "chart-axis-label",
        });
        xLbl.textContent = p.d.label;
        svg.appendChild(xLbl);
      }
    } else if (visibleItems.length > 0) {
      // Vertical bar chart
      const slotW = plotW / visibleItems.length;
      const barW = Math.max(12, Math.min(48, slotW * 0.62));
      visibleItems.forEach(({ d, idx }, pos) => {
        const barH = (Math.max(0, d.value) / maxVal) * plotH;
        const x = padL + pos * slotW + (slotW - barW) / 2;
        const y = padT + plotH - barH;
        const tipText = `${d.label}: ${d.value}${unit}`;

        const rect = svgEl(doc, "rect", {
          x,
          y,
          width: barW,
          height: Math.max(1, barH),
          rx: 3,
          fill: d.color ?? CHART_PALETTE[idx % CHART_PALETTE.length],
          class: "chart-bar",
        });
        rect.addEventListener("mouseenter", () => showTip(tipText));
        rect.addEventListener("mouseleave", hideTip);
        const t = svgEl(doc, "title");
        t.textContent = tipText;
        rect.appendChild(t);
        svg.appendChild(rect);

        const xLbl = svgEl(doc, "text", {
          x: x + barW / 2,
          y: height - 10,
          "text-anchor": "middle",
          class: "chart-axis-label",
        });
        xLbl.textContent = d.label;
        svg.appendChild(xLbl);
      });
    }

    // #39 Reference / target goal line
    if (targetVal !== null && targetVal >= 0) {
      const ty = padT + plotH - (targetVal / maxVal) * plotH;
      svg.appendChild(
        svgEl(doc, "line", {
          x1: padL,
          y1: ty,
          x2: width - padR,
          y2: ty,
          class: "chart-target-line",
          "stroke-dasharray": "5 4",
        })
      );
      const tLbl = svgEl(doc, "text", {
        x: width - padR - 4,
        y: Math.max(padT + 10, ty - 4),
        "text-anchor": "end",
        class: "chart-target-label",
      });
      tLbl.textContent = spec.target_label
        ? `${spec.target_label}: ${targetVal}${unit}`
        : `Meta: ${targetVal}${unit}`;
      svg.appendChild(tLbl);
    }

    // Fase 1 #20: Interactive legend buttons to hide/show individual bars/points
    if (data.length > 1) {
      data.forEach((d, idx) => {
        const isHidden = hiddenBars.has(idx);
        const li = doc.createElement("li");
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = isHidden ? "legend-toggle is-muted" : "legend-toggle";
        btn.setAttribute("aria-pressed", isHidden ? "false" : "true");
        const dot = doc.createElement("span");
        dot.className = "legend-dot";
        dot.style.backgroundColor = d.color ?? CHART_PALETTE[idx % CHART_PALETTE.length];
        btn.append(dot, doc.createTextNode(d.label));
        btn.addEventListener("click", () => {
          if (hiddenBars.has(idx)) hiddenBars.delete(idx);
          else hiddenBars.add(idx);
          drawCartesian();
        });
        li.appendChild(btn);
        legendUl.appendChild(li);
      });
    }
  };

  drawCartesian();
  attachDownloadBtn(svg);
  card.append(svg);
  if (data.length > 1) card.appendChild(legendUl);
  card.appendChild(tooltip);
  return card;
}

export interface ProgressListItem {
  label: string;
  value: number;
  max: number;
  note?: string;
}

export function renderProgressList(doc: Document, items: ProgressListItem[]): HTMLElement {
  const wrap = doc.createElement("div");
  wrap.className = "progress-list";

  for (const item of items) {
    const row = doc.createElement("div");
    row.className = "progress-item";

    const head = doc.createElement("div");
    head.className = "hbar-head";
    const lbl = doc.createElement("span");
    lbl.textContent = item.label;
    const pct = item.max > 0 ? Math.round((item.value / item.max) * 100) : 0;
    const stat = doc.createElement("strong");
    stat.textContent = item.note ? `${item.note} (${pct}%)` : `${pct}%`;
    head.append(lbl, stat);

    const bar = doc.createElement("progress");
    bar.max = Math.max(1, item.max);
    bar.value = Math.max(0, Math.min(item.max, item.value));

    row.append(head, bar);
    wrap.appendChild(row);
  }
  return wrap;
}

export interface TimelineItem {
  date: string;
  title: string;
  detail?: string;
  badge?: string;
}

export function renderTimeline(doc: Document, items: TimelineItem[]): HTMLElement {
  const ol = doc.createElement("ol");
  ol.className = "timeline";

  for (const item of items) {
    const li = doc.createElement("li");
    li.className = "timeline-item";

    const head = doc.createElement("div");
    head.className = "timeline-head";
    const time = doc.createElement("time");
    time.className = "history-time";
    time.textContent = item.date;

    const strong = doc.createElement("strong");
    strong.textContent = item.title;
    head.append(time, strong);

    if (item.badge) {
      const b = doc.createElement("span");
      b.className = "badge";
      b.textContent = item.badge;
      head.appendChild(b);
    }

    li.appendChild(head);
    if (item.detail) {
      const p = doc.createElement("p");
      p.className = "muted timeline-detail";
      p.textContent = item.detail;
      li.appendChild(p);
    }
    ol.appendChild(li);
  }
  return ol;
}

export interface TableColumnDef {
  key?: string;
  label: string;
  format?: "currency" | "date" | "percent" | "number";
  currency?: string;
  align?: "left" | "right" | "center";
}

export type TableColumnSpec = string | TableColumnDef;

export interface RowActionSpec {
  label: string;
  action: string;
  id_column?: number;
  tone?: "default" | "primary" | "danger";
}

export interface SortableTableOptions {
  searchable?: boolean;
  storageKey?: string;
  rowActions?: RowActionSpec[];
  onRowAction?: (action: string, payload: Record<string, unknown>) => void | Promise<void>;
  onCopy?: (text: string) => void | Promise<void>;
  onExportCsv?: (csv: string, suggestedName: string) => void | Promise<void>;
}

function normalizeColumn(col: TableColumnSpec): TableColumnDef {
  return typeof col === "string" ? { label: col } : col;
}

export function formatCellValue(raw: unknown, col: TableColumnDef): string {
  if (raw === null || raw === undefined) return "-";
  if (col.format === "currency" && typeof raw === "number" && Number.isFinite(raw)) {
    return new Intl.NumberFormat("es-AR", {
      style: "currency",
      currency: col.currency ?? "ARS",
      maximumFractionDigits: 2,
    }).format(raw);
  }
  if (col.format === "percent" && typeof raw === "number" && Number.isFinite(raw)) {
    return new Intl.NumberFormat("es-AR", {
      style: "percent",
      maximumFractionDigits: 1,
    }).format(raw);
  }
  if (col.format === "number" && typeof raw === "number" && Number.isFinite(raw)) {
    return new Intl.NumberFormat("es-AR", { maximumFractionDigits: 2 }).format(raw);
  }
  if (col.format === "date") {
    const d = new Date(String(raw));
    if (!Number.isNaN(d.getTime())) {
      return new Intl.DateTimeFormat("es-AR", { timeZone: "UTC" }).format(d);
    }
  }
  return String(raw);
}

function escapeCsvField(val: string): string {
  if (/[",\r\n]/.test(val)) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

function loadHiddenCols(storageKey?: string): Set<number> {
  if (!storageKey) return new Set();
  try {
    const raw = globalThis.localStorage?.getItem(`palta_cols:${storageKey}`);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.map(Number)) : new Set();
  } catch {
    return new Set();
  }
}

function saveHiddenCols(storageKey: string | undefined, hidden: Set<number>): void {
  if (!storageKey) return;
  try {
    globalThis.localStorage?.setItem(`palta_cols:${storageKey}`, JSON.stringify([...hidden]));
  } catch {
    // ignore storage errors in restricted environments
  }
}

function loadSavedSort(
  storageKey?: string
): { colIndex: number; direction: "ascending" | "descending" } | null {
  if (!storageKey) return null;
  try {
    const raw = globalThis.localStorage?.getItem(`palta_sort:${storageKey}`);
    if (!raw) return null;
    const p = JSON.parse(raw);
    if (
      typeof p?.colIndex === "number" &&
      (p.direction === "ascending" || p.direction === "descending")
    ) {
      return p;
    }
    return null;
  } catch {
    return null;
  }
}

function saveSort(
  storageKey: string | undefined,
  colIndex: number,
  direction: "ascending" | "descending"
): void {
  if (!storageKey) return;
  try {
    globalThis.localStorage?.setItem(
      `palta_sort:${storageKey}`,
      JSON.stringify({ colIndex, direction })
    );
  } catch {
    // ignore storage errors
  }
}

async function copyTextSafe(text: string, customCopy?: (t: string) => void | Promise<void>) {
  if (customCopy) {
    await customCopy(text);
    return;
  }
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
  }
}

/**
 * Accessible sortable + searchable data table with Category 3 QoL enhancements (#25–#30):
 * - #25 Column visibility picker persisted per table
 * - #26 Row & cell copy to clipboard
 * - #27 Automatic es-AR currency/date/percent/number formatting with raw sort values
 * - #28 Declarative per-row actions (`row_actions`)
 * - #29 Export currently visible/filtered rows & columns to CSV
 * - #30 Slide-over record detail drawer preserving filter & sort state
 */
export function renderSortableTable(
  doc: Document,
  captionText: string,
  columns: TableColumnSpec[],
  rows: unknown[][],
  opts?: SortableTableOptions
): HTMLElement {
  const colDefs = columns.map(normalizeColumn);
  const hiddenCols = loadHiddenCols(opts?.storageKey);
  const wrapper = doc.createElement("div");
  wrapper.className = "table-wrapper";

  const status = doc.createElement("div");
  status.setAttribute("role", "status");
  status.className = "sr-only";
  wrapper.appendChild(status);

  const toolbar = doc.createElement("div");
  toolbar.className = "table-toolbar";

  if (opts?.searchable !== false && rows.length > 0) {
    // Fase 1 #13: Filter input with quick clear button (×) and Escape shortcut
    const searchWrap = doc.createElement("div");
    searchWrap.className = "table-search-wrap";

    const filterInput = doc.createElement("input");
    filterInput.type = "search";
    filterInput.className = "search-input table-filter";
    filterInput.placeholder = "Filtrar filas...";
    filterInput.setAttribute("aria-label", `Filtrar ${captionText}`);

    const clearBtn = doc.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "btn btn-sm btn-ghost table-filter-clear";
    clearBtn.textContent = "×";
    clearBtn.setAttribute("aria-label", "Limpiar búsqueda");
    clearBtn.hidden = true;

    const applyFilter = () => {
      const q = filterInput.value.trim().toLowerCase();
      clearBtn.hidden = !q;
      let visible = 0;
      for (const tr of Array.from(tbody.rows)) {
        const match = !q || (tr.textContent ?? "").toLowerCase().includes(q);
        tr.hidden = !match;
        if (match) visible += 1;
      }
      status.textContent = `${visible} fila(s) visible(s)`;
    };

    filterInput.addEventListener("input", applyFilter);
    filterInput.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Escape" && filterInput.value) {
        e.preventDefault();
        filterInput.value = "";
        applyFilter();
      }
    });
    clearBtn.addEventListener("click", () => {
      filterInput.value = "";
      applyFilter();
      filterInput.focus();
    });

    searchWrap.append(filterInput, clearBtn);
    toolbar.appendChild(searchWrap);
  }

  const toolsRight = doc.createElement("div");
  toolsRight.className = "table-tools-right";

  // #25 Column visibility selector
  if (colDefs.length > 1) {
    const colPicker = doc.createElement("details");
    colPicker.className = "column-picker";
    const summary = doc.createElement("summary");
    summary.className = "btn btn-sm";
    summary.textContent = "Columnas";
    colPicker.appendChild(summary);

    const menu = doc.createElement("div");
    menu.className = "column-picker-menu";
    colDefs.forEach((col, idx) => {
      const lbl = doc.createElement("label");
      lbl.className = "inline-option";
      const cb = doc.createElement("input");
      cb.type = "checkbox";
      cb.checked = !hiddenCols.has(idx);
      cb.addEventListener("change", () => {
        if (cb.checked) hiddenCols.delete(idx);
        else hiddenCols.add(idx);
        saveHiddenCols(opts?.storageKey, hiddenCols);
        applyColumnVisibility();
      });
      lbl.append(cb, doc.createTextNode(col.label));
      menu.appendChild(lbl);
    });
    colPicker.appendChild(menu);
    toolsRight.appendChild(colPicker);
  }

  // #29 Export currently visible rows & columns as CSV
  if (rows.length > 0) {
    const btnExportCsv = doc.createElement("button");
    btnExportCsv.type = "button";
    btnExportCsv.className = "btn btn-sm";
    btnExportCsv.textContent = "Exportar CSV visible";
    btnExportCsv.addEventListener("click", async () => {
      const visibleColIdxs = colDefs
        .map((_, i) => i)
        .filter((i) => !hiddenCols.has(i));
      const lines: string[] = [];
      lines.push(visibleColIdxs.map((i) => escapeCsvField(colDefs[i].label)).join(","));
      for (const tr of Array.from(tbody.rows)) {
        if (tr.hidden) continue;
        const cells = visibleColIdxs.map((i) =>
          escapeCsvField(tr.cells[i]?.textContent?.trim() ?? "")
        );
        lines.push(cells.join(","));
      }
      const csv = `${lines.join("\n")}\n`;
      const slug = captionText
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "tabla";
      const fname = `${slug}.csv`;
      if (opts?.onExportCsv) {
        await opts.onExportCsv(csv, fname);
      } else if (typeof URL.createObjectURL === "function") {
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = doc.createElement("a");
        a.href = url;
        a.download = fname;
        a.click();
        URL.revokeObjectURL(url);
      }
      status.textContent = `CSV exportado (${lines.length - 1} filas)`;
    });
    toolsRight.appendChild(btnExportCsv);
  }

  toolbar.appendChild(toolsRight);
  wrapper.appendChild(toolbar);

  const region = doc.createElement("div");
  region.className = "table-region";
  region.setAttribute("role", "region");
  region.tabIndex = 0;

  const table = doc.createElement("table");
  table.className = "data-table";
  const captionId = `tbl_cap_${Math.random().toString(36).slice(2, 8)}`;
  const caption = doc.createElement("caption");
  caption.id = captionId;
  caption.className = "sr-only";
  caption.textContent = captionText;
  table.appendChild(caption);
  region.setAttribute("aria-labelledby", captionId);

  const thead = doc.createElement("thead");
  const headRow = doc.createElement("tr");
  const colTypes = colDefs.map((col, colIdx) => {
    if (col.format === "currency" || col.format === "number" || col.format === "percent") {
      return "number";
    }
    const sample = rows.find((r) => r[colIdx] !== null && r[colIdx] !== undefined)?.[colIdx];
    return typeof sample === "number" ? "number" : "string";
  });

  const collator = new Intl.Collator("es-AR", { numeric: true, sensitivity: "base" });

  // #30 Detail drawer element (mounted inside wrapper, shown when clicking "Detalle")
  const drawer = doc.createElement("aside");
  drawer.className = "detail-drawer";
  drawer.setAttribute("role", "complementary");
  drawer.setAttribute("aria-label", "Detalle del registro");
  drawer.hidden = true;

  function openDetailDrawer(rowValues: unknown[]) {
    drawer.replaceChildren();
    const head = doc.createElement("div");
    head.className = "drawer-head";
    const h = doc.createElement("strong");
    h.textContent = "Detalle del registro";
    const closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn btn-sm btn-ghost";
    closeBtn.textContent = "Cerrar";
    closeBtn.addEventListener("click", () => {
      drawer.hidden = true;
    });
    head.append(h, closeBtn);

    const items: KeyValueItem[] = colDefs.map((c, idx) => ({
      label: c.label,
      value: formatCellValue(rowValues[idx], c),
    }));
    drawer.append(head, renderKeyValue(doc, items));
    drawer.hidden = false;
  }

  const tbody = doc.createElement("tbody");
  rows.forEach((row, rowIdx) => {
    const tr = doc.createElement("tr");
    for (let i = 0; i < colDefs.length; i++) {
      const col = colDefs[i];
      const td = doc.createElement("td");
      const raw = row[i];
      const formatted = formatCellValue(raw, col);
      td.textContent = formatted;
      if (typeof raw === "number") {
        td.dataset.value = String(raw);
      }
      const isRight =
        col.align === "right" ||
        (!col.align &&
          (col.format === "currency" ||
            col.format === "percent" ||
            col.format === "number" ||
            typeof raw === "number"));
      if (isRight) td.classList.add("cell-num");
      else if (col.align === "center") td.classList.add("cell-center");

      // #26 Double-click cell to copy value
      td.title = "Doble clic para copiar esta celda";
      td.addEventListener("dblclick", () => {
        void copyTextSafe(formatted, opts?.onCopy);
        status.textContent = "Celda copiada al portapapeles";
      });
      tr.appendChild(td);
    }

    // Actions column: #26 Copy row, #30 Detail drawer, #28 Declarative row_actions
    const actTd = doc.createElement("td");
    actTd.className = "table-row-actions";

    const btnDetail = doc.createElement("button");
    btnDetail.type = "button";
    btnDetail.className = "btn btn-sm btn-ghost";
    btnDetail.textContent = "Detalle";
    btnDetail.addEventListener("click", () => openDetailDrawer(row));
    actTd.appendChild(btnDetail);

    const btnCopy = doc.createElement("button");
    btnCopy.type = "button";
    btnCopy.className = "btn btn-sm btn-ghost";
    btnCopy.textContent = "Copiar";
    btnCopy.addEventListener("click", async () => {
      const tsv = colDefs
        .map((_, idx) => (hiddenCols.has(idx) ? null : tr.cells[idx]?.textContent?.trim() ?? ""))
        .filter((v): v is string => v !== null)
        .join("\t");
      await copyTextSafe(tsv, opts?.onCopy);
      btnCopy.textContent = "Copiada";
      setTimeout(() => {
        btnCopy.textContent = "Copiar";
      }, 1400);
    });
    actTd.appendChild(btnCopy);

    for (const act of opts?.rowActions ?? []) {
      const b = doc.createElement("button");
      b.type = "button";
      b.className =
        act.tone === "danger"
          ? "btn btn-sm btn-danger"
          : act.tone === "primary"
            ? "btn btn-sm btn-primary"
            : "btn btn-sm";
      b.textContent = act.label;
      b.addEventListener("click", () => {
        const idCol = act.id_column ?? 0;
        const rowMap: Record<string, unknown> = {};
        colDefs.forEach((c, idx) => {
          rowMap[c.key ?? c.label] = row[idx];
        });
        void opts?.onRowAction?.(act.action, {
          id: row[idCol],
          row_index: rowIdx,
          row: rowMap,
          values: row,
        });
      });
      actTd.appendChild(b);
    }

    tr.appendChild(actTd);
    tbody.appendChild(tr);
  });

  function applyColumnVisibility() {
    for (let i = 0; i < colDefs.length; i++) {
      const isHidden = hiddenCols.has(i);
      const th = headRow.cells[i];
      if (th) th.hidden = isHidden;
      for (const tr of Array.from(tbody.rows)) {
        const td = tr.cells[i];
        if (td) td.hidden = isHidden;
      }
    }
  }

  function applySortColumn(colIndex: number, direction: "ascending" | "descending", persist = true) {
    const th = headRow.cells[colIndex];
    if (!th) return;
    for (const h of Array.from(headRow.cells)) {
      h.removeAttribute("aria-sort");
    }
    th.setAttribute("aria-sort", direction);

    const type = th.dataset.type ?? "string";
    const factor = direction === "ascending" ? 1 : -1;
    const trList = Array.from(tbody.rows);
    const keyed = trList.map((tr) => {
      const cell = tr.cells[colIndex];
      const val = cell?.dataset.value ?? cell?.textContent?.trim() ?? "";
      return { tr, val };
    });

    keyed.sort((a, b) =>
      factor * (type === "number" ? Number(a.val) - Number(b.val) : collator.compare(a.val, b.val))
    );

    for (const item of keyed) {
      if (typeof (tbody as any).moveBefore === "function") {
        (tbody as any).moveBefore(item.tr, null);
      } else {
        tbody.appendChild(item.tr);
      }
    }

    if (persist) {
      saveSort(opts?.storageKey, colIndex, direction);
    }
    status.textContent = `Ordenado por ${colDefs[colIndex]?.label ?? ""}, ${direction}, ${keyed.length} filas`;
  }

  function sortBy(button: HTMLButtonElement) {
    const th = button.closest("th");
    if (!th) return;
    const direction = th.getAttribute("aria-sort") === "ascending" ? "descending" : "ascending";
    applySortColumn(th.cellIndex, direction, true);
  }

  colDefs.forEach((col, idx) => {
    const th = doc.createElement("th");
    th.scope = "col";
    th.dataset.type = colTypes[idx];
    if (col.align === "right" || colTypes[idx] === "number") {
      th.classList.add("cell-num");
    }

    const btn = doc.createElement("button");
    btn.type = "button";
    btn.setAttribute("aria-description", "Ordenable");
    btn.textContent = col.label;
    btn.addEventListener("click", () => sortBy(btn));

    th.appendChild(btn);
    headRow.appendChild(th);
  });

  const thAct = doc.createElement("th");
  thAct.scope = "col";
  thAct.textContent = "Acciones";
  headRow.appendChild(thAct);

  thead.appendChild(headRow);
  table.appendChild(thead);
  table.appendChild(tbody);
  region.appendChild(table);
  applyColumnVisibility();

  // Fase 1 #14: Restore persisted sort state per table
  const savedSort = loadSavedSort(opts?.storageKey);
  if (savedSort && savedSort.colIndex >= 0 && savedSort.colIndex < colDefs.length) {
    applySortColumn(savedSort.colIndex, savedSort.direction, false);
  }

  wrapper.append(region, drawer);
  return wrapper;
}

/**
 * Renders any visualization block (`cards`, `key_value`, `chart`, `progress_list`,
 * `timeline`, `markdown`, `table`, or composite `dashboard`).
 */
export function renderVisualizationBlock(
  doc: Document,
  block: any,
  tableOpts?: SortableTableOptions
): HTMLElement {
  const section = doc.createElement("section");
  section.className = "viz-block";

  if (block?.title && block.type !== "chart") {
    const h = doc.createElement("h3");
    h.className = "viz-heading";
    h.textContent = String(block.title);
    section.appendChild(h);
  }

  switch (block?.type) {
    case "cards":
      section.appendChild(renderKpiCards(doc, block.items ?? []));
      break;
    case "key_value":
      section.appendChild(renderKeyValue(doc, block.items ?? []));
      break;
    case "chart":
      section.appendChild(renderChart(doc, block));
      break;
    case "progress_list":
      section.appendChild(renderProgressList(doc, block.items ?? []));
      break;
    case "timeline":
      section.appendChild(renderTimeline(doc, block.items ?? []));
      break;
    case "markdown": {
      const content = String(block.content ?? "");
      section.appendChild(
        block.searchable || content.length > 260
          ? renderSearchableMarkdown(doc, content)
          : renderSafeMarkdown(doc, content)
      );
      break;
    }
    case "table":
      section.appendChild(
        renderSortableTable(
          doc,
          String(block.title ?? "Tabla"),
          block.columns ?? [],
          block.rows ?? [],
          {
            ...tableOpts,
            rowActions: block.row_actions ?? tableOpts?.rowActions,
          }
        )
      );
      break;
    case "dashboard": {
      const grid = doc.createElement("div");
      grid.className = "dashboard-stack";
      for (const child of block.blocks ?? []) {
        grid.appendChild(renderVisualizationBlock(doc, child, tableOpts));
      }
      section.appendChild(grid);
      break;
    }
    default: {
      const pre = doc.createElement("pre");
      pre.className = "code-output";
      pre.textContent = JSON.stringify(block, null, 2);
      section.appendChild(pre);
    }
  }

  return section;
}
