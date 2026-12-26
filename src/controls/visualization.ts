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

import {
  buildDashboardTextSummary,
  renderCalendarHeatmap,
  renderFunnelChart,
  renderGaugeChart,
  renderKeyValue,
  renderMarkdownDiff,
  type KeyValueItem,
} from "./viz-widgets";
export {
  buildDashboardTextSummary,
  renderCalendarHeatmap,
  renderFunnelChart,
  renderGaugeChart,
  renderKeyValue,
  renderMarkdownDiff,
  type KeyValueItem,
} from "./viz-widgets";
import {
  copyTextSafe,
  renderSortableTable,
  type RowActionSpec,
  type RowStyleRule,
  type SortableTableOptions,
  type TableColumnSpec,
} from "./data-table";
export {
  formatCellValue,
  renderSortableTable,
  type RowActionSpec,
  type RowStyleRule,
  type SortableTableOptions,
  type TableColumnDef,
  type TableColumnSpec,
} from "./data-table";
export {
  renderCalendarView,
  renderKanbanBoard,
  type CalendarEventItem,
  type CalendarViewSpec,
  type KanbanBoardSpec,
  type KanbanCardItem,
} from "./board-calendar";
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
  sparkline?: number[];
  /** Fase 11 #520: Marks primary hero metric in F-pattern dashboard hierarchy */
  primary?: boolean;
}

export function renderKpiCards(doc: Document, items: KpiCardItem[]): HTMLElement {
  const grid = doc.createElement("div");
  grid.className = "kpi-grid";

  for (const item of items) {
    const card = doc.createElement("article");
    card.className = `kpi-card tone-${item.tone ?? "neutral"}${item.primary ? " kpi-hero" : ""}`;

    const lbl = doc.createElement("span");
    lbl.className = "kpi-label";
    lbl.textContent = String(item.label);

    // Fase 2 #70: Click KPI value to copy with micro-confirmation
    const val = doc.createElement("button");
    val.type = "button";
    val.className = "kpi-value kpi-value-copy";
    val.title = "Hacé clic para copiar este valor";
    const originalText = String(item.value);
    val.textContent = originalText;
    val.addEventListener("click", async () => {
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(originalText);
        }
      } catch {
        // ignore clipboard errors
      }
      val.textContent = "Copiado ✓";
      setTimeout(() => {
        val.textContent = originalText;
      }, 1200);
    });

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
    // Fase 5 #218: Compact inline SVG sparkline inside KPI card
    if (Array.isArray(item.sparkline) && item.sparkline.length >= 2) {
      const nums = item.sparkline.map(Number).filter(Number.isFinite);
      if (nums.length >= 2) {
        const w = 112;
        const h = 28;
        const pad = 3;
        const min = Math.min(...nums);
        const max = Math.max(...nums);
        const span = max - min || 1;
        const pts = nums
          .map((v, idx) => {
            const x = pad + ((w - pad * 2) * idx) / (nums.length - 1);
            const y = h - pad - ((v - min) / span) * (h - pad * 2);
            return `${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(" ");
        const spark = svgEl(doc, "svg", {
          viewBox: `0 0 ${w} ${h}`,
          class: "kpi-sparkline",
          role: "img",
          "aria-label": `Evolución de ${item.label} (${nums.length} puntos)`,
        });
        spark.appendChild(
          svgEl(doc, "polyline", {
            fill: "none",
            stroke: "currentColor",
            "stroke-width": 1.8,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            points: pts,
          })
        );
        card.appendChild(spark);
      }
    }
    grid.appendChild(card);
  }
  return grid;
}

export interface ChartDatum {
  label: string;
  value: number;
  previous_value?: number;
  color?: string;
  is_total?: boolean;
}

export interface StackedSeries {
  name: string;
  values: number[];
  color?: string;
}

export interface ScatterPoint {
  x: number;
  y: number;
  label?: string;
  color?: string;
}

export interface ChartAnnotation {
  index?: number;
  label?: string;
  text: string;
}

export interface ChartSpec {
  chart_type:
    | "bar"
    | "bar-horizontal"
    | "line"
    | "donut"
    | "stacked_bar"
    | "stacked_area"
    | "scatter"
    | "combo"
    | "waterfall"
    | "flowchart"
    | "bar-race";
  title?: string;
  unit?: string;
  x_label?: string;
  y_label?: string;
  /** Fase 9 #417: Optional logarithmic Y scale for bar and line charts */
  scale?: "linear" | "log";
  target?: number;
  /** Fase 10 #467: Declarative SVG flowchart nodes/edges & bar-race frames */
  nodes?: Array<{ id: string; label: string }>;
  edges?: Array<{ from: string; to: string; label?: string }>;
  frames?: Array<{ period: string; data: ChartDatum[] }>;
  target_label?: string;
  current_label?: string;
  previous_label?: string;
  show_values?: boolean;
  /** Fase 8 #366: Optional SVG hatch patterns for colorblind / grayscale differentiation */
  hatch_patterns?: boolean;
  data?: ChartDatum[];
  labels?: string[];
  values?: number[];
  line_values?: number[];
  line_label?: string;
  points?: ScatterPoint[];
  series?: StackedSeries[];
  annotations?: ChartAnnotation[];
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

  const hasStackedSeries =
    (spec.chart_type === "stacked_bar" || spec.chart_type === "stacked_area") &&
    Array.isArray(spec.series) &&
    spec.series.length > 0 &&
    Array.isArray(spec.labels) &&
    spec.labels.length > 0;

  // Fase 8 #366: Hatch pattern defs helper for colorblind / B&W differentiation
  const hatchPrefix = `hatch_${Math.random().toString(36).slice(2, 7)}`;
  let hatchEnabled = Boolean(
    spec.hatch_patterns || doc.documentElement?.getAttribute("data-contrast") === "high"
  );
  const attachHatchDefs = (svg: SVGSVGElement) => {
    const defs = svgEl(doc, "defs");
    const makePat = (suffix: string, bg: string, draw: (pat: SVGPatternElement) => void) => {
      const p = svgEl(doc, "pattern", {
        id: `${hatchPrefix}_${suffix}`,
        width: 8,
        height: 8,
        patternUnits: "userSpaceOnUse",
      });
      p.appendChild(svgEl(doc, "rect", { width: 8, height: 8, fill: bg }));
      draw(p);
      defs.appendChild(p);
    };
    CHART_PALETTE.slice(0, 4).forEach((col, i) => {
      makePat(String(i), col, (p) => {
        if (i === 0) {
          p.appendChild(svgEl(doc, "path", { d: "M0,8 L8,0", stroke: "#ffffff", "stroke-width": 1.6, opacity: "0.55" }));
        } else if (i === 1) {
          p.appendChild(svgEl(doc, "path", { d: "M0,0 L8,8 M0,8 L8,0", stroke: "#ffffff", "stroke-width": 1.2, opacity: "0.55" }));
        } else if (i === 2) {
          p.appendChild(svgEl(doc, "rect", { x: 2.5, y: 2.5, width: 3, height: 3, rx: 1.5, fill: "#ffffff", opacity: "0.65" }));
        } else {
          p.appendChild(svgEl(doc, "path", { d: "M0,4 L8,4", stroke: "#ffffff", "stroke-width": 1.6, opacity: "0.55" }));
        }
      });
    });
    svg.insertBefore(defs, svg.firstChild);
  };
  const seriesFill = (idx: number, customColor?: string): string => {
    if (hatchEnabled && !customColor) {
      return `url(#${hatchPrefix}_${idx % 4})`;
    }
    return customColor ?? CHART_PALETTE[idx % CHART_PALETTE.length];
  };

  // Fase 9 #418: Direct CSV export button for any chart dataset
  const attachExportCsvBtn = (headers: string[], csvRows: Array<Array<string | number>>) => {
    const btnCsv = doc.createElement("button");
    btnCsv.type = "button";
    btnCsv.className = "btn btn-sm btn-ghost chart-export-csv-btn";
    btnCsv.textContent = "Exportar CSV";
    btnCsv.title = "Descargar los datos de este gráfico en formato CSV";
    btnCsv.addEventListener("click", () => {
      const esc = (v: string | number) => {
        const s = String(v ?? "");
        return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const lines = [
        headers.map(esc).join(","),
        ...csvRows.map((r) => r.map(esc).join(",")),
      ];
      const csvText = lines.join("\n") + "\n";
      const fileName = `${(spec.title ?? "grafico").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.csv`;
      if (opts?.onDownloadSvg) {
        opts.onDownloadSvg(csvText, fileName);
      } else {
        const blob = new Blob([csvText], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = doc.createElement("a");
        a.href = url;
        a.download = fileName;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      btnCsv.textContent = "CSV exportado ✓";
      setTimeout(() => {
        btnCsv.textContent = "Exportar CSV";
      }, 1500);
    });
    headBar.appendChild(btnCsv);
  };

  // Fase 4 #194 & Fase 8 #367: Accessible data table alongside SVG charts + interactive "Ver como tabla" toggle
  let chartTableToggleAdded = false;
  const appendSrChartTable = (headers: string[], tableRows: Array<Array<string | number>>) => {
    attachExportCsvBtn(headers, tableRows);
    const srTbl = doc.createElement("table");
    srTbl.className = "sr-only chart-sr-table";
    const cap = doc.createElement("caption");
    cap.textContent = spec.title ?? "Tabla de datos del gráfico";
    srTbl.appendChild(cap);
    const thd = doc.createElement("thead");
    const htr = doc.createElement("tr");
    for (const h of headers) {
      const th = doc.createElement("th");
      th.scope = "col";
      th.textContent = h;
      htr.appendChild(th);
    }
    thd.appendChild(htr);
    const tbd = doc.createElement("tbody");
    for (const r of tableRows) {
      const tr = doc.createElement("tr");
      for (const cell of r) {
        const td = doc.createElement("td");
        td.textContent = String(cell);
        tr.appendChild(td);
      }
      tbd.appendChild(tr);
    }
    srTbl.append(thd, tbd);
    card.appendChild(srTbl);

    if (!chartTableToggleAdded) {
      chartTableToggleAdded = true;
      let showingTable = false;
      const btnToggleTbl = doc.createElement("button");
      btnToggleTbl.type = "button";
      btnToggleTbl.className = "btn btn-sm btn-ghost chart-view-table-btn";
      btnToggleTbl.textContent = "Ver como tabla";
      btnToggleTbl.setAttribute("aria-pressed", "false");
      btnToggleTbl.addEventListener("click", () => {
        showingTable = !showingTable;
        btnToggleTbl.setAttribute("aria-pressed", showingTable ? "true" : "false");
        btnToggleTbl.textContent = showingTable ? "Ver como gráfico" : "Ver como tabla";
        srTbl.classList.toggle("sr-only", !showingTable);
        srTbl.classList.toggle("data-table", showingTable);
        srTbl.classList.toggle("chart-data-table", showingTable);
        for (const child of Array.from(card.children) as HTMLElement[]) {
          if (child === headBar || child === srTbl || child === tooltip) continue;
          child.hidden = showingTable;
        }
      });
      headBar.appendChild(btnToggleTbl);
    }
  };

  // Fase 10 #467: Pure safe SVG Flowchart diagram (`chart_type: "flowchart"`)
  if (spec.chart_type === "flowchart") {
    const nodes = spec.nodes ?? [];
    const edges = spec.edges ?? [];
    const boxW = 128;
    const boxH = 42;
    const gap = 46;
    const width = Math.max(360, nodes.length * (boxW + gap) + 32);
    const height = 140;
    const svg = svgEl(doc, "svg", {
      viewBox: `0 0 ${width} ${height}`,
      role: "img",
      "aria-label": spec.title ?? "Diagrama de flujo",
      class: "chart-svg chart-flowchart",
    });
    const defs = svgEl(doc, "defs");
    const marker = svgEl(doc, "marker", {
      id: "fc_arrow",
      viewBox: "0 0 10 10",
      refX: 8,
      refY: 5,
      markerWidth: 6,
      markerHeight: 6,
      orient: "auto-start-reverse",
    });
    marker.appendChild(svgEl(doc, "path", { d: "M 0 1 L 10 5 L 0 9 z", fill: "var(--primary)" }));
    defs.appendChild(marker);
    svg.appendChild(defs);

    const posMap = new Map<string, { x: number; y: number }>();
    nodes.forEach((n, idx) => {
      const x = 20 + idx * (boxW + gap);
      const y = 46;
      posMap.set(n.id, { x, y });
      svg.appendChild(
        svgEl(doc, "rect", {
          x,
          y,
          width: boxW,
          height: boxH,
          rx: 8,
          fill: "var(--surface)",
          stroke: CHART_PALETTE[idx % CHART_PALETTE.length],
          "stroke-width": 2,
          class: "flowchart-node",
        })
      );
      const txt = svgEl(doc, "text", {
        x: x + boxW / 2,
        y: y + boxH / 2 + 4,
        "text-anchor": "middle",
        class: "chart-axis-label",
      });
      txt.textContent = n.label;
      svg.appendChild(txt);
    });
    for (const e of edges) {
      const a = posMap.get(e.from);
      const b = posMap.get(e.to);
      if (!a || !b) continue;
      svg.appendChild(
        svgEl(doc, "line", {
          x1: a.x + boxW,
          y1: a.y + boxH / 2,
          x2: b.x - 4,
          y2: b.y + boxH / 2,
          stroke: "var(--primary)",
          "stroke-width": 1.8,
          "marker-end": "url(#fc_arrow)",
          class: "flowchart-edge",
        })
      );
      if (e.label) {
        const elbl = svgEl(doc, "text", {
          x: (a.x + boxW + b.x) / 2,
          y: a.y + boxH / 2 - 6,
          "text-anchor": "middle",
          class: "chart-axis-label",
        });
        elbl.textContent = e.label;
        svg.appendChild(elbl);
      }
    }
    card.append(svg, tooltip);
    appendSrChartTable(
      ["Paso", "Etiqueta"],
      nodes.map((n, i) => [i + 1, n.label])
    );
    return card;
  }

  // Fase 10 #467: Pure safe SVG Bar-Race chart with interactive period slider (`chart_type: "bar-race"`)
  if (spec.chart_type === "bar-race" && Array.isArray(spec.frames) && spec.frames.length > 0) {
    const frames = spec.frames;
    const unit = spec.unit ? ` ${spec.unit}` : "";
    let frameIdx = 0;
    const ctrl = doc.createElement("div");
    ctrl.className = "inline-actions bar-race-controls";
    const slider = doc.createElement("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = String(frames.length - 1);
    slider.value = "0";
    slider.setAttribute("aria-label", "Período del gráfico bar-race");
    const periodBadge = doc.createElement("strong");
    periodBadge.className = "badge";
    ctrl.append(periodBadge, slider);
    headBar.appendChild(ctrl);

    const svg = svgEl(doc, "svg", {
      viewBox: "0 0 540 220",
      role: "img",
      "aria-label": spec.title ?? "Bar race",
      class: "chart-svg chart-bar-race",
    });
    const renderFrame = () => {
      const fr = frames[frameIdx] ?? frames[0];
      periodBadge.textContent = fr.period;
      svg.replaceChildren();
      const sorted = [...fr.data].sort((a, b) => b.value - a.value).slice(0, 6);
      const maxV = Math.max(...sorted.map((d) => Math.abs(d.value)), 1);
      sorted.forEach((d, i) => {
        const y = 16 + i * 32;
        const w = Math.max(4, (Math.max(0, d.value) / maxV) * 340);
        const lbl = svgEl(doc, "text", { x: 112, y: y + 15, "text-anchor": "end", class: "chart-axis-label" });
        lbl.textContent = d.label.slice(0, 16);
        svg.appendChild(lbl);
        svg.appendChild(
          svgEl(doc, "rect", {
            x: 120,
            y,
            width: w,
            height: 22,
            rx: 4,
            fill: d.color ?? CHART_PALETTE[i % CHART_PALETTE.length],
            class: "chart-bar",
          })
        );
        const val = svgEl(doc, "text", { x: 126 + w, y: y + 15, class: "chart-axis-label" });
        val.textContent = `${d.value}${unit}`;
        svg.appendChild(val);
      });
    };
    slider.addEventListener("input", () => {
      frameIdx = Number(slider.value) || 0;
      renderFrame();
    });
    renderFrame();
    card.append(svg, tooltip);
    const lastFrame = frames[frames.length - 1];
    appendSrChartTable(
      ["Período", "Etiqueta", "Valor"],
      lastFrame.data.map((d) => [lastFrame.period, d.label, `${d.value}${unit}`])
    );
    return card;
  }

  // Fase 9 #416: Waterfall SVG chart for cash flows & income/expense step breakdowns
  if (spec.chart_type === "waterfall") {
    const unit = spec.unit ? ` ${spec.unit}` : "";
    const width = 560;
    const height = 270;
    const padL = 58;
    const padR = 20;
    const padT = 22;
    const padB = 38;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;
    const svg = svgEl(doc, "svg", {
      viewBox: `0 0 ${width} ${height}`,
      role: "img",
      "aria-label": spec.title ?? "Gráfico de cascada",
      class: "chart-svg chart-waterfall",
    });

    interface WfStep {
      label: string;
      delta: number;
      start: number;
      end: number;
      isTotal: boolean;
    }
    const steps: WfStep[] = [];
    let running = 0;
    for (const d of data) {
      const isTotal = Boolean(d.is_total);
      const val = Number(d.value);
      if (isTotal) {
        steps.push({ label: d.label, delta: running, start: 0, end: running, isTotal: true });
      } else {
        const start = running;
        running += val;
        steps.push({ label: d.label, delta: val, start, end: running, isTotal: false });
      }
    }
    const allVals = [0, ...steps.flatMap((s) => [s.start, s.end])];
    const minV = Math.min(...allVals);
    const maxV = Math.max(...allVals, minV + 1);
    const range = maxV - minV || 1;
    const yOf = (v: number) => padT + plotH - ((v - minV) / range) * plotH;

    // Zero baseline
    const zeroY = yOf(0);
    svg.appendChild(
      svgEl(doc, "line", { x1: padL, y1: zeroY, x2: width - padR, y2: zeroY, class: "chart-axis" })
    );
    const slotW = plotW / Math.max(1, steps.length);
    const barW = Math.max(14, Math.min(46, slotW * 0.6));

    steps.forEach((st, idx) => {
      const x = padL + idx * slotW + (slotW - barW) / 2;
      const yTop = yOf(Math.max(st.start, st.end));
      const yBot = yOf(Math.min(st.start, st.end));
      const h = Math.max(2, yBot - yTop);
      const fill = st.isTotal
        ? CHART_PALETTE[0]
        : st.delta >= 0
          ? "#2d6a4f"
          : "#b42318";
      const tip = st.isTotal
        ? `${st.label}: ${st.end}${unit} (acumulado)`
        : `${st.label}: ${st.delta >= 0 ? "+" : ""}${st.delta}${unit} (saldo ${st.end}${unit})`;
      const rect = svgEl(doc, "rect", {
        x,
        y: yTop,
        width: barW,
        height: h,
        rx: 3,
        fill,
        class: "chart-bar chart-waterfall-bar",
      });
      rect.addEventListener("mouseenter", () => showTip(tip));
      rect.addEventListener("mouseleave", hideTip);
      const t = svgEl(doc, "title");
      t.textContent = tip;
      rect.appendChild(t);
      svg.appendChild(rect);

      // Dashed connector to next bar
      if (idx + 1 < steps.length) {
        const nextX = padL + (idx + 1) * slotW + (slotW - barW) / 2;
        const connY = yOf(st.end);
        svg.appendChild(
          svgEl(doc, "line", {
            x1: x + barW,
            y1: connY,
            x2: nextX,
            y2: connY,
            stroke: "var(--border)",
            "stroke-dasharray": "3 3",
          })
        );
      }

      const xLbl = svgEl(doc, "text", {
        x: x + barW / 2,
        y: height - 10,
        "text-anchor": "middle",
        class: "chart-axis-label",
      });
      xLbl.textContent = st.label;
      svg.appendChild(xLbl);
    });

    card.append(svg, tooltip);
    appendSrChartTable(
      ["Etiqueta", "Variación", "Saldo"],
      steps.map((s) => [s.label, s.isTotal ? "Total" : s.delta, s.end])
    );
    return card;
  }

  // Fase 4 #169: Scatter chart (X vs Y correlation)
  if (spec.chart_type === "scatter") {
    const pts = (spec.points ?? []).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
    if (pts.length === 0) {
      const empty = doc.createElement("p");
      empty.className = "muted";
      empty.textContent = "Sin puntos para graficar.";
      card.appendChild(empty);
      return card;
    }
    const width = 520;
    const height = 240;
    const padL = 48;
    const padR = 20;
    const padT = 18;
    const padB = 36;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;
    const minX = Math.min(...pts.map((p) => p.x));
    const maxX = Math.max(...pts.map((p) => p.x), minX + 1);
    const minY = Math.min(...pts.map((p) => p.y), 0);
    const maxY = Math.max(...pts.map((p) => p.y), minY + 1);
    const svg = svgEl(doc, "svg", {
      viewBox: `0 0 ${width} ${height}`,
      class: "chart-svg",
      role: "img",
      "aria-label": `${spec.title ?? "Gráfico de dispersión"} (${pts.length} puntos)`,
    });
    for (let step = 0; step <= 4; step++) {
      const y = padT + (plotH * step) / 4;
      svg.appendChild(
        svgEl(doc, "line", { x1: padL, y1: y, x2: width - padR, y2: y, class: "chart-grid" })
      );
      const lbl = svgEl(doc, "text", {
        x: padL - 6,
        y: y + 4,
        "text-anchor": "end",
        class: "chart-axis-label",
      });
      lbl.textContent = String(Math.round(maxY - ((maxY - minY) * step) / 4));
      svg.appendChild(lbl);
    }
    pts.forEach((pt, idx) => {
      const cx = padL + ((pt.x - minX) / (maxX - minX)) * plotW;
      const cy = padT + plotH - ((pt.y - minY) / (maxY - minY)) * plotH;
      const c = svgEl(doc, "circle", {
        cx,
        cy,
        r: 5,
        fill: pt.color ?? CHART_PALETTE[idx % CHART_PALETTE.length],
        class: "chart-point",
        tabindex: 0,
      });
      const tip = `${pt.label ?? `Punto ${idx + 1}`}: (${pt.x}, ${pt.y})`;
      c.addEventListener("mouseenter", () => showTip(tip));
      c.addEventListener("focus", () => showTip(tip));
      c.addEventListener("mouseleave", hideTip);
      c.addEventListener("blur", hideTip);
      svg.appendChild(c);
    });
    if (spec.x_label) {
      const xl = svgEl(doc, "text", {
        x: padL + plotW / 2,
        y: height - 8,
        "text-anchor": "middle",
        class: "chart-axis-label",
      });
      xl.textContent = spec.x_label;
      svg.appendChild(xl);
    }
    card.append(svg, tooltip);
    appendSrChartTable(
      [spec.x_label ?? "X", spec.y_label ?? "Y", "Etiqueta"],
      pts.map((p, i) => [p.x, p.y, p.label ?? `Punto ${i + 1}`])
    );
    return card;
  }

  // Fase 4 #169: Combo chart (Bars + Overlay Line)
  if (spec.chart_type === "combo" && data.length > 0 && Array.isArray(spec.line_values)) {
    const lineVals = spec.line_values.map((v) => Number(v) || 0);
    const width = 520;
    const height = 240;
    const padL = 44;
    const padR = 20;
    const padT = 18;
    const padB = 34;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;
    const maxVal = Math.max(...data.map((d) => Math.max(0, d.value)), ...lineVals, 1);
    const unitStr = spec.unit ? ` ${spec.unit}` : "";
    const svg = svgEl(doc, "svg", {
      viewBox: `0 0 ${width} ${height}`,
      class: "chart-svg",
      role: "img",
      "aria-label": `${spec.title ?? "Gráfico combinado barras y línea"} (${data.length} períodos)`,
    });
    for (let step = 0; step <= 4; step++) {
      const y = padT + (plotH * step) / 4;
      svg.appendChild(
        svgEl(doc, "line", { x1: padL, y1: y, x2: width - padR, y2: y, class: "chart-grid" })
      );
      const lbl = svgEl(doc, "text", {
        x: padL - 6,
        y: y + 4,
        "text-anchor": "end",
        class: "chart-axis-label",
      });
      lbl.textContent = String(Math.round(maxVal * (1 - step / 4)));
      svg.appendChild(lbl);
    }
    const slotW = plotW / data.length;
    const barW = Math.max(12, Math.min(44, slotW * 0.56));
    const linePts: Array<{ x: number; y: number; v: number; lbl: string }> = [];
    data.forEach((d, idx) => {
      const bx = padL + idx * slotW + (slotW - barW) / 2;
      const bh = (Math.max(0, d.value) / maxVal) * plotH;
      const by = padT + plotH - bh;
      const rect = svgEl(doc, "rect", {
        x: bx,
        y: by,
        width: barW,
        height: Math.max(1, bh),
        fill: d.color ?? CHART_PALETTE[0],
        class: "chart-bar",
      });
      rect.addEventListener("mouseenter", () => showTip(`${d.label}: ${d.value}${unitStr}`));
      rect.addEventListener("mouseleave", hideTip);
      svg.appendChild(rect);

      const lv = lineVals[idx] ?? 0;
      const cx = bx + barW / 2;
      const cy = padT + plotH - (Math.max(0, lv) / maxVal) * plotH;
      linePts.push({ x: cx, y: cy, v: lv, lbl: d.label });

      const xLbl = svgEl(doc, "text", {
        x: cx,
        y: height - 10,
        "text-anchor": "middle",
        class: "chart-axis-label",
      });
      xLbl.textContent = d.label;
      svg.appendChild(xLbl);
    });
    if (linePts.length > 0) {
      svg.appendChild(
        svgEl(doc, "polyline", {
          fill: "none",
          stroke: CHART_PALETTE[1],
          "stroke-width": 2.5,
          points: linePts.map((p) => `${p.x},${p.y}`).join(" "),
        })
      );
      for (const p of linePts) {
        const dot = svgEl(doc, "circle", {
          cx: p.x,
          cy: p.y,
          r: 4.5,
          fill: CHART_PALETTE[1],
          class: "chart-point",
        });
        dot.addEventListener("mouseenter", () =>
          showTip(`${p.lbl} · ${spec.line_label ?? "Línea"}: ${p.v}${unitStr}`)
        );
        dot.addEventListener("mouseleave", hideTip);
        svg.appendChild(dot);
      }
    }
    const leg = doc.createElement("div");
    leg.className = "chart-legend inline-actions";
    leg.textContent = `■ Barras · ● ${spec.line_label ?? "Línea de referencia"}`;
    card.append(svg, leg, tooltip);
    appendSrChartTable(
      ["Etiqueta", "Barras", spec.line_label ?? "Línea"],
      data.map((d, i) => [d.label, `${d.value}${unitStr}`, `${lineVals[i] ?? 0}${unitStr}`])
    );
    return card;
  }

  if (data.length === 0 && !hasStackedSeries) {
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
    const btnGroup = doc.createElement("div");
    btnGroup.className = "inline-actions";
    const btnDl = doc.createElement("button");
    btnDl.type = "button";
    btnDl.className = "btn btn-sm btn-ghost";
    btnDl.textContent = "Descargar SVG";
    const slug =
      (spec.title ?? "grafico")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "grafico";
    btnDl.addEventListener("click", () => {
      if (!exportSvgRef) return;
      const markup = serializeChartSvg(exportSvgRef);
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

    // Fase 3 #119: Export SVG chart to 2x high-resolution PNG via local canvas
    const btnPng = doc.createElement("button");
    btnPng.type = "button";
    btnPng.className = "btn btn-sm btn-ghost";
    btnPng.textContent = "PNG (2×)";
    btnPng.addEventListener("click", () => {
      if (!exportSvgRef || typeof URL.createObjectURL !== "function") return;
      const markup = serializeChartSvg(exportSvgRef);
      const vb = exportSvgRef.getAttribute("viewBox")?.split(/\s+/).map(Number);
      const w = vb && vb.length === 4 ? vb[2] : 520;
      const h = vb && vb.length === 4 ? vb[3] : 220;
      const svgBlob = new Blob([markup], { type: "image/svg+xml;charset=utf-8" });
      const svgUrl = URL.createObjectURL(svgBlob);
      const img = new Image();
      img.onload = () => {
        const canvas = doc.createElement("canvas");
        canvas.width = Math.round(w * 2);
        canvas.height = Math.round(h * 2);
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.scale(2, 2);
          ctx.drawImage(img, 0, 0, w, h);
          const pngUrl = canvas.toDataURL("image/png");
          const a = doc.createElement("a");
          a.href = pngUrl;
          a.download = `${slug}-2x.png`;
          a.click();
        }
        URL.revokeObjectURL(svgUrl);
      };
      img.onerror = () => URL.revokeObjectURL(svgUrl);
      img.src = svgUrl;
    });

    btnGroup.append(btnDl, btnPng);
    headBar.appendChild(btnGroup);
  };

  // Fase 3 #118: Stacked Bar & Stacked Area charts
  if (hasStackedSeries && spec.series && spec.labels) {
    const labels = spec.labels;
    const series = spec.series;
    const hiddenSeries = new Set<number>();
    const width = 520;
    const height = 220;
    const padL = 44;
    const padR = 16;
    const padT = 18;
    const padB = 34;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const svg = svgEl(doc, "svg", {
      viewBox: `0 0 ${width} ${height}`,
      class: "chart-svg",
      role: "img",
      "aria-label": spec.title ?? "Gráfico apilado",
    });
    const legendUl = doc.createElement("ul");
    legendUl.className = "chart-legend";
    legendUl.style.display = "flex";
    legendUl.style.flexWrap = "wrap";
    legendUl.style.gap = "6px 10px";

    const drawStacked = () => {
      svg.replaceChildren();
      legendUl.replaceChildren();
      const activeSeries = series
        .map((s, idx) => ({ s, idx }))
        .filter(({ idx }) => !hiddenSeries.has(idx));

      const totals = labels.map((_, colIdx) =>
        activeSeries.reduce((acc, { s }) => acc + Math.max(0, Number(s.values[colIdx] ?? 0)), 0)
      );
      const maxVal = Math.max(...totals, 1);

      for (let step = 0; step <= 4; step++) {
        const y = padT + (plotH * step) / 4;
        svg.appendChild(
          svgEl(doc, "line", { x1: padL, y1: y, x2: width - padR, y2: y, class: "chart-grid" })
        );
        const txt = svgEl(doc, "text", {
          x: padL - 6,
          y: y + 4,
          "text-anchor": "end",
          class: "chart-axis-label",
        });
        txt.textContent = String(Math.round(maxVal * (1 - step / 4)));
        svg.appendChild(txt);
      }

      if (spec.chart_type === "stacked_bar") {
        const slotW = plotW / labels.length;
        const barW = Math.max(12, Math.min(48, slotW * 0.62));
        labels.forEach((lbl, colIdx) => {
          const x = padL + colIdx * slotW + (slotW - barW) / 2;
          let cum = 0;
          for (const { s, idx } of activeSeries) {
            const v = Math.max(0, Number(s.values[colIdx] ?? 0));
            const segH = (v / maxVal) * plotH;
            const y = padT + plotH - ((cum + v) / maxVal) * plotH;
            const rect = svgEl(doc, "rect", {
              x,
              y,
              width: barW,
              height: Math.max(0.5, segH),
              fill: s.color ?? CHART_PALETTE[idx % CHART_PALETTE.length],
              class: "chart-bar",
            });
            const tip = `${lbl} · ${s.name}: ${v}${unit}`;
            rect.addEventListener("mouseenter", () => showTip(tip));
            rect.addEventListener("mouseleave", hideTip);
            svg.appendChild(rect);
            cum += v;
          }
          if (spec.show_values && cum > 0) {
            const valLbl = svgEl(doc, "text", {
              x: x + barW / 2,
              y: Math.max(padT + 10, padT + plotH - (cum / maxVal) * plotH - 4),
              "text-anchor": "middle",
              class: "chart-axis-label",
            });
            valLbl.textContent = `${cum}${unit}`;
            svg.appendChild(valLbl);
          }
          const xLbl = svgEl(doc, "text", {
            x: x + barW / 2,
            y: height - 10,
            "text-anchor": "middle",
            class: "chart-axis-label",
          });
          xLbl.textContent = lbl;
          svg.appendChild(xLbl);
        });
      } else {
        // stacked_area
        const cumPrev = new Array<number>(labels.length).fill(0);
        for (const { s, idx } of activeSeries) {
          const upperPts: string[] = [];
          const lowerPts: string[] = [];
          labels.forEach((_, colIdx) => {
            const x =
              labels.length <= 1
                ? padL + plotW / 2
                : padL + (plotW * colIdx) / (labels.length - 1);
            const v = Math.max(0, Number(s.values[colIdx] ?? 0));
            const nextCum = cumPrev[colIdx] + v;
            const yTop = padT + plotH - (nextCum / maxVal) * plotH;
            const yBot = padT + plotH - (cumPrev[colIdx] / maxVal) * plotH;
            upperPts.push(`${x},${yTop}`);
            lowerPts.unshift(`${x},${yBot}`);
            cumPrev[colIdx] = nextCum;
          });
          const color = s.color ?? CHART_PALETTE[idx % CHART_PALETTE.length];
          const poly = svgEl(doc, "polygon", {
            points: [...upperPts, ...lowerPts].join(" "),
            fill: color,
            "fill-opacity": "0.65",
            stroke: color,
            "stroke-width": 1.5,
            "data-series-idx": String(idx),
            class: "chart-series-el",
          });
          poly.addEventListener("mouseenter", () => showTip(s.name));
          poly.addEventListener("mouseleave", hideTip);
          svg.appendChild(poly);
        }
        labels.forEach((lbl, colIdx) => {
          const x =
            labels.length <= 1
              ? padL + plotW / 2
              : padL + (plotW * colIdx) / (labels.length - 1);
          const xLbl = svgEl(doc, "text", {
            x,
            y: height - 10,
            "text-anchor": "middle",
            class: "chart-axis-label",
          });
          xLbl.textContent = lbl;
          svg.appendChild(xLbl);
        });
      }

      series.forEach((s, idx) => {
        const isHidden = hiddenSeries.has(idx);
        const li = doc.createElement("li");
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = isHidden ? "legend-toggle is-muted" : "legend-toggle";
        btn.setAttribute("aria-pressed", isHidden ? "false" : "true");
        const dot = doc.createElement("span");
        dot.className = "legend-dot";
        dot.style.backgroundColor = s.color ?? CHART_PALETTE[idx % CHART_PALETTE.length];
        btn.append(dot, doc.createTextNode(s.name));
        btn.addEventListener("click", () => {
          if (hiddenSeries.has(idx)) hiddenSeries.delete(idx);
          else hiddenSeries.add(idx);
          drawStacked();
        });
        // Fase 12 #568 (Gestalt): Cross-highlighting between legend and active series
        const setHighlightSeries = (activeSeriesIdx: number | null) => {
          svg.querySelectorAll<SVGElement>("[data-series-idx]").forEach((el) => {
            const sIdx = Number(el.getAttribute("data-series-idx"));
            el.classList.toggle("is-dimmed", activeSeriesIdx !== null && sIdx !== activeSeriesIdx);
          });
        };
        btn.addEventListener("mouseenter", () => setHighlightSeries(idx));
        btn.addEventListener("focus", () => setHighlightSeries(idx));
        btn.addEventListener("mouseleave", () => setHighlightSeries(null));
        btn.addEventListener("blur", () => setHighlightSeries(null));
        li.appendChild(btn);
        legendUl.appendChild(li);
      });
    };

    drawStacked();
    attachDownloadBtn(svg);
    card.append(svg, legendUl, tooltip);
    return card;
  }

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

        // Fase 11 #518: Direct percentage label on donut slice when <= 8 slices and >= 8% share
        if (spec.show_values !== false && visible.length <= 8 && ratio >= 0.08) {
          const midAngle = ((offset + dash / 2) / circumference) * 2 * Math.PI - Math.PI / 2;
          const lx = cx + Math.cos(midAngle) * r;
          const ly = cy + Math.sin(midAngle) * r + 3;
          const sliceLbl = svgEl(doc, "text", {
            x: lx.toFixed(1),
            y: ly.toFixed(1),
            "text-anchor": "middle",
            "font-size": "9",
            fill: "#ffffff",
            "font-weight": "700",
            class: "chart-direct-label",
          });
          sliceLbl.textContent = `${Math.round(ratio * 100)}%`;
          svg.appendChild(sliceLbl);
        }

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
  let zoomLastN = 0; // Fase 4 #170: 0 = all points, > 0 = last N points on line charts
  const legendUl = doc.createElement("ul");
  legendUl.className = "chart-legend";
  legendUl.style.display = "flex";
  legendUl.style.flexWrap = "wrap";
  legendUl.style.gap = "6px 10px";

  const drawCartesian = () => {
    svg.replaceChildren();
    attachHatchDefs(svg);
    legendUl.replaceChildren();

    const slicedData =
      spec.chart_type === "line" && zoomLastN > 0 && data.length > zoomLastN
        ? data.slice(-zoomLastN)
        : data;
    const visibleItems = slicedData
      .map((d, idx) => ({ d, idx }))
      .filter(({ idx }) => !hiddenBars.has(idx));

    const maxVal = Math.max(
      ...visibleItems.map(({ d }) =>
        Math.max(0, d.value, typeof d.previous_value === "number" ? d.previous_value : 0)
      ),
      targetVal ?? 0,
      1
    );

    const isLogScale = spec.scale === "log";
    const scaleRatio = (rawVal: number): number => {
      const clamped = Math.max(0, rawVal);
      if (!isLogScale) return clamped / maxVal;
      const maxLog = Math.log10(maxVal + 1) || 1;
      return Math.log10(clamped + 1) / maxLog;
    };

    // Horizontal guide lines
    for (let step = 0; step <= 4; step++) {
      const y = padT + (plotH * step) / 4;
      svg.appendChild(
        svgEl(doc, "line", { x1: padL, y1: y, x2: width - padR, y2: y, class: "chart-grid" })
      );
      const frac = 1 - step / 4;
      const labelVal = isLogScale
        ? Math.round(Math.pow(10, Math.log10(maxVal + 1) * frac) - 1)
        : Math.round(maxVal * frac);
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
        const y = padT + plotH - scaleRatio(d.value) * plotH;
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

        // Fase 3 #120: Optional data value label directly above points
        if (spec.show_values) {
          const valLbl = svgEl(doc, "text", {
            x: p.x,
            y: Math.max(padT + 10, p.y - 8),
            "text-anchor": "middle",
            class: "chart-value-label chart-axis-label",
          });
          valLbl.textContent = `${p.d.value}${unit}`;
          svg.appendChild(valLbl);
        }

        const xLbl = svgEl(doc, "text", {
          x: p.x,
          y: height - 10,
          "text-anchor": "middle",
          class: "chart-axis-label",
        });
        xLbl.textContent = p.d.label;
        svg.appendChild(xLbl);
      }

      // Fase 5 #219: Event/milestone textual annotations on specific X dates/labels
      if (Array.isArray(spec.annotations) && spec.annotations.length > 0) {
        for (const ann of spec.annotations) {
          const targetPt =
            typeof ann.index === "number"
              ? points[ann.index]
              : ann.label
                ? points.find((pt) => pt.d.label === ann.label)
                : undefined;
          if (!targetPt) continue;
          svg.appendChild(
            svgEl(doc, "line", {
              x1: targetPt.x,
              y1: padT,
              x2: targetPt.x,
              y2: padT + plotH,
              stroke: CHART_PALETTE[5],
              "stroke-width": 1.3,
              "stroke-dasharray": "3 3",
              class: "chart-annotation-line",
            })
          );
          const annLbl = svgEl(doc, "text", {
            x: Math.min(width - padR - 4, Math.max(padL + 4, targetPt.x)),
            y: padT + 10,
            "text-anchor": "middle",
            fill: CHART_PALETTE[5],
            class: "chart-annotation-label chart-axis-label",
          });
          annLbl.textContent = ann.text;
          svg.appendChild(annLbl);
        }
      }
    } else if (visibleItems.length > 0) {
      // Vertical bar chart (with Fase 7 #319 paired previous-period comparison bars when previous_value is present)
      const hasComparison = visibleItems.some(
        ({ d }) => typeof d.previous_value === "number" && Number.isFinite(d.previous_value)
      );
      const slotW = plotW / visibleItems.length;
      const barW = hasComparison
        ? Math.max(8, Math.min(26, slotW * 0.34))
        : Math.max(12, Math.min(48, slotW * 0.62));
      const curSeriesLbl = spec.current_label ?? "Actual";
      const prevSeriesLbl = spec.previous_label ?? "Anterior";

      visibleItems.forEach(({ d, idx }, pos) => {
        const barH = scaleRatio(d.value) * plotH;
        const groupCenterX = padL + pos * slotW + slotW / 2;
        const x = hasComparison ? groupCenterX + 2 : groupCenterX - barW / 2;
        const y = padT + plotH - barH;
        let tipText = `${d.label}: ${d.value}${unit}`;

        if (hasComparison && typeof d.previous_value === "number" && Number.isFinite(d.previous_value)) {
          const prevVal = Math.max(0, d.previous_value);
          const prevH = scaleRatio(prevVal) * plotH;
          const prevX = groupCenterX - barW - 2;
          const prevY = padT + plotH - prevH;
          const pctDelta =
            prevVal > 0
              ? (((d.value - prevVal) / prevVal) * 100).toFixed(1)
              : d.value > 0
                ? "+100.0"
                : "0.0";
          const signedDelta = Number(pctDelta) > 0 && !pctDelta.startsWith("+") ? `+${pctDelta}%` : `${pctDelta}%`;
          tipText = `${d.label} · ${curSeriesLbl}: ${d.value}${unit} vs. ${prevSeriesLbl}: ${prevVal}${unit} (${signedDelta})`;

          const prevRect = svgEl(doc, "rect", {
            x: prevX,
            y: prevY,
            width: barW,
            height: Math.max(1, prevH),
            rx: 3,
            fill: "#94a3b8",
            opacity: "0.75",
            class: "chart-bar chart-bar-previous",
          });
          prevRect.addEventListener("mouseenter", () => showTip(tipText));
          prevRect.addEventListener("mouseleave", hideTip);
          const pt = svgEl(doc, "title");
          pt.textContent = tipText;
          prevRect.appendChild(pt);
          svg.appendChild(prevRect);
        }

        const rect = svgEl(doc, "rect", {
          x,
          y,
          width: barW,
          height: Math.max(1, barH),
          rx: 3,
          fill: seriesFill(idx, d.color),
          "data-point-idx": String(idx),
          class: "chart-bar",
        });
        rect.addEventListener("mouseenter", () => showTip(tipText));
        rect.addEventListener("mouseleave", hideTip);
        const t = svgEl(doc, "title");
        t.textContent = tipText;
        rect.appendChild(t);
        svg.appendChild(rect);

        // Fase 3 #120 + Fase 11 #518: Direct data value label above bars (automatic when <= 8 bars unless show_values === false)
        if (spec.show_values ?? visibleItems.length <= 8) {
          const valLbl = svgEl(doc, "text", {
            x: x + barW / 2,
            y: Math.max(padT + 10, y - 4),
            "text-anchor": "middle",
            class: "chart-value-label chart-direct-label chart-axis-label",
          });
          valLbl.textContent = `${d.value}${unit}`;
          svg.appendChild(valLbl);
        }

        const xLbl = svgEl(doc, "text", {
          x: groupCenterX,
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
        // Fase 12 #568: Cross-highlighting attenuating sibling bars when hovering/focusing a legend item
        const setHighlightPoint = (activePointIdx: number | null) => {
          svg.querySelectorAll<SVGElement>("[data-point-idx]").forEach((el) => {
            const pIdx = Number(el.getAttribute("data-point-idx"));
            el.classList.toggle("is-dimmed", activePointIdx !== null && pIdx !== activePointIdx);
          });
        };
        btn.addEventListener("mouseenter", () => setHighlightPoint(idx));
        btn.addEventListener("focus", () => setHighlightPoint(idx));
        btn.addEventListener("mouseleave", () => setHighlightPoint(null));
        btn.addEventListener("blur", () => setHighlightPoint(null));
        li.appendChild(btn);
        legendUl.appendChild(li);
      });
    }
  };

  // Fase 4 #170: Temporal zoom / last-N filter on line charts
  if (spec.chart_type === "line" && data.length > 3) {
    const zoomBar = doc.createElement("div");
    zoomBar.className = "inline-actions chart-zoom-bar";
    zoomBar.setAttribute("role", "group");
    zoomBar.setAttribute("aria-label", "Zoom temporal del gráfico");
    const optsN = [0, 3, 5, 10].filter((n) => n === 0 || n < data.length);
    for (const n of optsN) {
      const b = doc.createElement("button");
      b.type = "button";
      b.className = "btn btn-sm btn-ghost";
      b.textContent = n === 0 ? "Todos" : `Últimos ${n}`;
      b.setAttribute("aria-pressed", n === 0 ? "true" : "false");
      b.addEventListener("click", () => {
        zoomLastN = n;
        for (const sib of Array.from(zoomBar.querySelectorAll("button"))) {
          sib.setAttribute("aria-pressed", sib === b ? "true" : "false");
        }
        drawCartesian();
      });
      zoomBar.appendChild(b);
    }
    headBar.appendChild(zoomBar);
  }

  // Fase 9 #417: Interactive linear/log scale badge & toggle for bar/line charts
  if (spec.chart_type === "bar" || spec.chart_type === "line") {
    const btnScale = doc.createElement("button");
    btnScale.type = "button";
    btnScale.className = "btn btn-sm btn-ghost chart-scale-btn";
    const syncScaleBtn = () => {
      const isLog = spec.scale === "log";
      btnScale.textContent = isLog ? "Escala: Log" : "Escala: Lineal";
      btnScale.setAttribute("aria-pressed", isLog ? "true" : "false");
    };
    syncScaleBtn();
    btnScale.addEventListener("click", () => {
      spec = { ...spec, scale: spec.scale === "log" ? "linear" : "log" };
      syncScaleBtn();
      drawCartesian();
    });
    headBar.appendChild(btnScale);
  }

  // Fase 8 #366: Optional hatch-pattern toggle button for colorblind / B&W printing clarity
  if (spec.chart_type === "bar") {
    const btnHatch = doc.createElement("button");
    btnHatch.type = "button";
    btnHatch.className = "btn btn-sm btn-ghost chart-hatch-btn";
    btnHatch.textContent = hatchEnabled ? "Trama ✓" : "Trama";
    btnHatch.title = "Activar patrones de trama en barras (accesibilidad daltonismo / B&N)";
    btnHatch.setAttribute("aria-pressed", hatchEnabled ? "true" : "false");
    btnHatch.addEventListener("click", () => {
      hatchEnabled = !hatchEnabled;
      btnHatch.setAttribute("aria-pressed", hatchEnabled ? "true" : "false");
      btnHatch.textContent = hatchEnabled ? "Trama ✓" : "Trama";
      drawCartesian();
    });
    headBar.appendChild(btnHatch);
  }

  drawCartesian();
  attachDownloadBtn(svg);

  // Fase 12 #567: Full keyboard navigation (`ArrowLeft` / `ArrowRight`) across SVG chart points with `aria-live`
  const chartLive = doc.createElement("div");
  chartLive.className = "sr-only chart-kbd-live";
  chartLive.setAttribute("role", "status");
  chartLive.setAttribute("aria-live", "polite");
  let kbdIdx = -1;
  svg.setAttribute("tabindex", "0");
  svg.setAttribute(
    "aria-description",
    "Usá las flechas izquierda y derecha para recorrer los puntos del gráfico"
  );
  svg.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key !== "ArrowRight" && ev.key !== "ArrowLeft") return;
    const activeData = data.filter((_, i) => !hiddenBars.has(i));
    if (activeData.length === 0) return;
    ev.preventDefault();
    if (kbdIdx < 0) kbdIdx = 0;
    else if (ev.key === "ArrowRight") kbdIdx = (kbdIdx + 1) % activeData.length;
    else kbdIdx = (kbdIdx - 1 + activeData.length) % activeData.length;
    const pt = activeData[kbdIdx];
    const prev = kbdIdx > 0 ? activeData[kbdIdx - 1] : null;
    const deltaPart =
      prev && typeof prev.value === "number"
        ? ` (variación ${pt.value - prev.value >= 0 ? "+" : ""}${pt.value - prev.value}${unit})`
        : "";
    const msg = `Punto ${kbdIdx + 1} de ${activeData.length}: ${pt.label} = ${pt.value}${unit}${deltaPart}`;
    chartLive.textContent = msg;
    showTip(msg);
  });

  card.append(svg, chartLive);
  if (data.length > 1) card.appendChild(legendUl);
  card.appendChild(tooltip);
  appendSrChartTable(
    ["Etiqueta", "Valor"],
    data.map((d) => [d.label, `${d.value}${unit}`])
  );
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
  const wrap = doc.createElement("div");
  wrap.className = "timeline-wrap";

  // Fase 2 #69: Compact view toggle & monthly grouping toggle
  let compact = false;
  let groupByMonth = false;
  const controls = doc.createElement("div");
  controls.className = "timeline-controls inline-actions";

  const btnCompact = doc.createElement("button");
  btnCompact.type = "button";
  btnCompact.className = "btn btn-sm btn-ghost";
  btnCompact.textContent = "Vista compacta";
  btnCompact.setAttribute("aria-pressed", "false");

  const btnGroup = doc.createElement("button");
  btnGroup.type = "button";
  btnGroup.className = "btn btn-sm btn-ghost";
  btnGroup.textContent = "Agrupar por mes";
  btnGroup.setAttribute("aria-pressed", "false");

  const listHost = doc.createElement("div");

  const buildItem = (item: TimelineItem): HTMLLIElement => {
    const li = doc.createElement("li");
    li.className = compact ? "timeline-item is-compact" : "timeline-item";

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
    if (item.detail && !compact) {
      const p = doc.createElement("p");
      p.className = "muted timeline-detail";
      p.textContent = item.detail;
      li.appendChild(p);
    }
    return li;
  };

  const renderItems = () => {
    listHost.replaceChildren();
    if (!groupByMonth) {
      const ol = doc.createElement("ol");
      ol.className = compact ? "timeline is-compact" : "timeline";
      for (const it of items) ol.appendChild(buildItem(it));
      listHost.appendChild(ol);
      return;
    }
    const groups = new Map<string, TimelineItem[]>();
    for (const it of items) {
      const m = (it.date.match(/^(\d{4}-\d{2})/)?.[1] ?? it.date.slice(0, 7)) || "Sin fecha";
      const arr = groups.get(m) ?? [];
      arr.push(it);
      groups.set(m, arr);
    }
    for (const [monthKey, grpItems] of groups) {
      const h = doc.createElement("h4");
      h.className = "timeline-month-heading";
      h.textContent = `${monthKey} (${grpItems.length})`;
      const ol = doc.createElement("ol");
      ol.className = compact ? "timeline is-compact" : "timeline";
      for (const it of grpItems) ol.appendChild(buildItem(it));
      listHost.append(h, ol);
    }
  };

  btnCompact.addEventListener("click", () => {
    compact = !compact;
    btnCompact.setAttribute("aria-pressed", compact ? "true" : "false");
    renderItems();
  });
  btnGroup.addEventListener("click", () => {
    groupByMonth = !groupByMonth;
    btnGroup.setAttribute("aria-pressed", groupByMonth ? "true" : "false");
    renderItems();
  });

  if (items.length > 1) {
    controls.append(btnCompact, btnGroup);
    wrap.appendChild(controls);
  }
  renderItems();
  wrap.appendChild(listHost);
  return wrap;
}

export interface VisualizationBlockSpec {
  id?: string;
  type?: string;
  title?: string;
  pinned?: boolean;
  items?: unknown[];
  content?: string;
  searchable?: boolean;
  columns?: TableColumnSpec[];
  rows?: Array<Array<string | number | boolean | null>>;
  editable?: boolean;
  edit_action?: string;
  editAction?: string;
  page_size?: number;
  paginated?: boolean;
  group_by?: number | string;
  groupBy?: number | string;
  sticky_first_column?: boolean;
  stickyFirstColumn?: boolean;
  row_style?: RowStyleRule[];
  rowStyle?: RowStyleRule[];
  badge_map?: Record<string, "positive" | "warning" | "danger" | "neutral">;
  badgeMap?: Record<string, "positive" | "warning" | "danger" | "neutral">;
  row_actions?: RowActionSpec[];
  before?: string;
  after?: string;
  before_label?: string;
  after_label?: string;
  layout?: string;
  blocks?: VisualizationBlockSpec[];
  [key: string]: unknown;
}

/**
 * Renders any visualization block (`cards`, `key_value`, `chart`, `calendar_heatmap`, `funnel`,
 * `gauge`, `progress_list`, `timeline`, `markdown`, `table`, `diff`, or composite `dashboard`).
 */
export function renderVisualizationBlock(
  doc: Document,
  block: VisualizationBlockSpec,
  tableOpts?: SortableTableOptions
): HTMLElement {
  const section = doc.createElement("section");
  section.className = "viz-block";

  if (
    block?.title &&
    block.type !== "chart" &&
    block.type !== "calendar_heatmap" &&
    block.type !== "funnel" &&
    block.type !== "gauge"
  ) {
    const h = doc.createElement("h3");
    h.className = "viz-heading";
    h.textContent = String(block.title);
    section.appendChild(h);
  }

  switch (block?.type) {
    case "cards":
      section.appendChild(renderKpiCards(doc, (block.items ?? []) as KpiCardItem[]));
      break;
    case "key_value":
      section.appendChild(renderKeyValue(doc, (block.items ?? []) as KeyValueItem[]));
      break;
    case "chart":
      section.appendChild(renderChart(doc, block as unknown as ChartSpec));
      break;
    case "calendar_heatmap":
      section.appendChild(
        renderCalendarHeatmap(
          doc,
          block as unknown as Parameters<typeof renderCalendarHeatmap>[1]
        )
      );
      break;
    case "funnel":
      section.appendChild(
        renderFunnelChart(doc, block as unknown as Parameters<typeof renderFunnelChart>[1])
      );
      break;
    case "gauge":
      section.appendChild(
        renderGaugeChart(doc, block as unknown as Parameters<typeof renderGaugeChart>[1])
      );
      break;
    case "progress_list":
      section.appendChild(renderProgressList(doc, (block.items ?? []) as ProgressListItem[]));
      break;
    case "timeline":
      section.appendChild(renderTimeline(doc, (block.items ?? []) as TimelineItem[]));
      break;
    case "markdown": {
      const content = String(block.content ?? "");
      section.appendChild(
        block.searchable || content.length > 260 || tableOpts?.onExportMarkdownPdf
          ? renderSearchableMarkdown(doc, content, {
              title: block.title ? String(block.title) : undefined,
              onExportPdf: tableOpts?.onExportMarkdownPdf,
            })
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
            editable: block.editable ?? tableOpts?.editable,
            editAction: block.edit_action ?? block.editAction ?? tableOpts?.editAction,
            pageSize: typeof block.page_size === "number" ? block.page_size : tableOpts?.pageSize,
            paginated: block.paginated ?? tableOpts?.paginated,
            groupBy: block.group_by ?? block.groupBy ?? tableOpts?.groupBy,
            stickyFirstColumn:
              block.sticky_first_column ?? block.stickyFirstColumn ?? tableOpts?.stickyFirstColumn,
            rowStyle: block.row_style ?? block.rowStyle ?? tableOpts?.rowStyle,
            badgeMap: block.badge_map ?? block.badgeMap ?? tableOpts?.badgeMap,
            rowActions: block.row_actions ?? tableOpts?.rowActions,
          }
        )
      );
      break;
    case "diff":
      section.appendChild(
        renderMarkdownDiff(doc, String(block.before ?? ""), String(block.after ?? ""), {
          beforeLabel: block.before_label ? String(block.before_label) : undefined,
          afterLabel: block.after_label ? String(block.after_label) : undefined,
        })
      );
      break;
    case "dashboard": {
      // Fase 5 #220: Automatic plain-text dashboard summary copy button
      const dashTools = doc.createElement("div");
      dashTools.className = "inline-actions dashboard-tools";
      const btnCopySummary = doc.createElement("button");
      btnCopySummary.type = "button";
      btnCopySummary.className = "btn btn-sm";
      btnCopySummary.textContent = "Copiar resumen";
      btnCopySummary.addEventListener("click", async () => {
        const text = buildDashboardTextSummary(
          block as unknown as Parameters<typeof buildDashboardTextSummary>[0]
        );
        await copyTextSafe(text, tableOpts?.onCopy);
        btnCopySummary.textContent = "Resumen copiado ✓";
        setTimeout(() => {
          btnCopySummary.textContent = "Copiar resumen";
        }, 1500);
      });
      dashTools.appendChild(btnCopySummary);
      section.appendChild(dashTools);

      const grid = doc.createElement("div");
      const rawBlocks: VisualizationBlockSpec[] = block.blocks ?? [];
      const chartCount = rawBlocks.filter((b) => b?.type === "chart").length;
      // Fase 9 #420: Side-by-side 2-column comparison layout for analytical dashboards with 2+ charts
      const isCompare =
        block.layout === "compare" || (rawBlocks.length === 2 && chartCount === 2);
      grid.className = isCompare ? "dashboard-stack dashboard-compare-grid" : "dashboard-stack";

      // Fase 10 #470: Customizable dashboard order & hide/show cards remembered in localStorage
      const dashStorageKey = `palta_dash_layout:${String(block.id ?? block.title ?? "default")}`;
      interface DashLayoutState {
        order: number[];
        hidden: number[];
      }
      const loadLayout = (): DashLayoutState => {
        try {
          const raw = globalThis.localStorage?.getItem(dashStorageKey);
          const parsed = raw ? JSON.parse(raw) : null;
          if (parsed && Array.isArray(parsed.order) && Array.isArray(parsed.hidden)) {
            return parsed;
          }
        } catch {
          // ignore
        }
        return { order: rawBlocks.map((_, i) => i), hidden: [] };
      };
      const saveLayout = (st: DashLayoutState) => {
        try {
          globalThis.localStorage?.setItem(dashStorageKey, JSON.stringify(st));
        } catch {
          // ignore
        }
      };
      const layoutState = loadLayout();
      for (let i = 0; i < rawBlocks.length; i += 1) {
        if (!layoutState.order.includes(i)) layoutState.order.push(i);
      }
      layoutState.order = layoutState.order.filter((i) => i >= 0 && i < rawBlocks.length);

      const btnRestoreHidden = doc.createElement("button");
      btnRestoreHidden.type = "button";
      btnRestoreHidden.className = "btn btn-sm btn-ghost dashboard-restore-btn";
      btnRestoreHidden.textContent = "Mostrar todas las tarjetas";
      btnRestoreHidden.hidden = layoutState.hidden.length === 0;
      btnRestoreHidden.addEventListener("click", () => {
        layoutState.hidden = [];
        layoutState.order = rawBlocks.map((_, i) => i);
        saveLayout(layoutState);
        renderDashboardCards();
      });
      dashTools.appendChild(btnRestoreHidden);

      const renderDashboardCards = () => {
        grid.replaceChildren();
        btnRestoreHidden.hidden = layoutState.hidden.length === 0;
        layoutState.order.forEach((origIdx, pos) => {
          if (layoutState.hidden.includes(origIdx)) return;
          const child = rawBlocks[origIdx];
          const childEl = renderVisualizationBlock(doc, child, tableOpts);
          if (child?.pinned === true) {
            childEl.classList.add("viz-block-pinned");
          }
          const cardCtrl = doc.createElement("div");
          cardCtrl.className = "inline-actions dashboard-card-controls";
          if (pos > 0) {
            const btnUp = doc.createElement("button");
            btnUp.type = "button";
            btnUp.className = "btn btn-sm btn-ghost";
            btnUp.textContent = "↑";
            btnUp.setAttribute("aria-label", "Subir tarjeta");
            btnUp.addEventListener("click", () => {
              const tmp = layoutState.order[pos - 1];
              layoutState.order[pos - 1] = origIdx;
              layoutState.order[pos] = tmp;
              saveLayout(layoutState);
              renderDashboardCards();
            });
            cardCtrl.appendChild(btnUp);
          }
          if (pos + 1 < layoutState.order.length) {
            const btnDown = doc.createElement("button");
            btnDown.type = "button";
            btnDown.className = "btn btn-sm btn-ghost";
            btnDown.textContent = "↓";
            btnDown.setAttribute("aria-label", "Bajar tarjeta");
            btnDown.addEventListener("click", () => {
              const tmp = layoutState.order[pos + 1];
              layoutState.order[pos + 1] = origIdx;
              layoutState.order[pos] = tmp;
              saveLayout(layoutState);
              renderDashboardCards();
            });
            cardCtrl.appendChild(btnDown);
          }
          const btnHide = doc.createElement("button");
          btnHide.type = "button";
          btnHide.className = "btn btn-sm btn-ghost";
          btnHide.textContent = "Ocultar";
          btnHide.addEventListener("click", () => {
            layoutState.hidden.push(origIdx);
            saveLayout(layoutState);
            renderDashboardCards();
          });
          cardCtrl.appendChild(btnHide);
          if (child?.type === "cards" || child?.type === "key_value") {
            const pinBtn = doc.createElement("button");
            pinBtn.type = "button";
            pinBtn.className = "btn btn-sm btn-ghost viz-pin-btn";
            const syncPinLabel = () => {
              const pinned = childEl.classList.contains("viz-block-pinned");
              pinBtn.textContent = pinned ? "📌 Anclado arriba" : "📌 Anclar arriba";
              pinBtn.setAttribute("aria-pressed", pinned ? "true" : "false");
            };
            syncPinLabel();
            pinBtn.addEventListener("click", () => {
              childEl.classList.toggle("viz-block-pinned");
              syncPinLabel();
            });
            cardCtrl.appendChild(pinBtn);
          }
          childEl.insertBefore(cardCtrl, childEl.firstChild);
          grid.appendChild(childEl);
        });
      };
      renderDashboardCards();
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

