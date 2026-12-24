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
  sparkline?: number[];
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
  previous_value?: number;
  color?: string;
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
      const isTotal = Boolean((d as any).is_total);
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
          class: "chart-bar",
        });
        rect.addEventListener("mouseenter", () => showTip(tipText));
        rect.addEventListener("mouseleave", hideTip);
        const t = svgEl(doc, "title");
        t.textContent = tipText;
        rect.appendChild(t);
        svg.appendChild(rect);

        // Fase 3 #120: Optional data value label directly above bars
        if (spec.show_values) {
          const valLbl = svgEl(doc, "text", {
            x: x + barW / 2,
            y: Math.max(padT + 10, y - 4),
            "text-anchor": "middle",
            class: "chart-value-label chart-axis-label",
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
  card.append(svg);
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

export interface TableColumnDef {
  key?: string;
  label: string;
  format?: "currency" | "date" | "percent" | "number";
  currency?: string;
  align?: "left" | "right" | "center";
  summary?: "sum" | "avg";
  badge_map?: Record<string, "positive" | "warning" | "danger" | "neutral">;
  masked?: boolean;
  editable?: boolean;
  edit_action?: string;
}

export interface RowStyleRule {
  column: number | string;
  equals: string | number | boolean;
  tone: "positive" | "warning" | "danger" | "neutral";
}

export type TableColumnSpec = string | TableColumnDef;

export interface RowActionSpec {
  label: string;
  action: string;
  id_column?: number;
  tone?: "default" | "primary" | "danger";
  confirm?: boolean;
}

export interface SortableTableOptions {
  searchable?: boolean;
  storageKey?: string;
  stickyFirstColumn?: boolean;
  groupBy?: string | number;
  editable?: boolean;
  editAction?: string;
  pageSize?: number;
  paginated?: boolean;
  rowStyle?: RowStyleRule[];
  badgeMap?: Record<string, "positive" | "warning" | "danger" | "neutral">;
  rowActions?: RowActionSpec[];
  bulkActions?: RowActionSpec[];
  onCellEdit?: (payload: {
    row_index: number;
    column: string;
    column_index: number;
    old_value: unknown;
    new_value: unknown;
    row: Record<string, unknown>;
    action?: string;
  }) => void | Promise<void>;
  onRowAction?: (action: string, payload: Record<string, unknown>) => void | Promise<void>;
  onBulkAction?: (
    action: string,
    payload: { ids: unknown[]; rows: Array<Record<string, unknown>> }
  ) => void | Promise<void>;
  onCopy?: (text: string) => void | Promise<void>;
  onExportCsv?: (csv: string, suggestedName: string) => void | Promise<void>;
  onExportMarkdownPdf?: (title: string, markdown: string) => void | Promise<void>;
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
  const bulkActions = opts?.bulkActions ?? [];
  const hasBulk = bulkActions.length > 0;
  const colOffset = hasBulk ? 1 : 0;

  const wrapper = doc.createElement("div");
  wrapper.className = "table-wrapper";

  const status = doc.createElement("div");
  status.setAttribute("role", "status");
  status.className = "sr-only";
  wrapper.appendChild(status);

  const toolbar = doc.createElement("div");
  toolbar.className = "table-toolbar";

  const colTypes = colDefs.map((col, colIdx) => {
    if (col.format === "currency" || col.format === "number" || col.format === "percent") {
      return "number";
    }
    if (col.format === "date") return "date";
    const sample = rows.find((r) => r[colIdx] !== null && r[colIdx] !== undefined)?.[colIdx];
    return typeof sample === "number" ? "number" : "string";
  });

  // Fase 3 #115: Per-column filters state
  const colFilterState = new Map<
    number,
    { min?: string; max?: string; exact?: string }
  >();
  let globalSearchText = "";
  const selectedRowIndices = new Set<number>();

  // Fase 3 #141 & Fase 7 #315: Pagination (25/50/100 + jump to page N) for medium tables or explicit paginated/pageSize,
  // preserving automatic row virtualization when dataset exceeds 200 rows without explicit pagination.
  const VIRTUAL_THRESHOLD = 200;
  const VIRTUAL_PAGE_SIZE = 100;
  const enablePagination =
    opts?.paginated === true ||
    typeof opts?.pageSize === "number" ||
    (opts?.paginated !== false && rows.length > 25 && rows.length <= VIRTUAL_THRESHOLD);
  let pageSize = opts?.pageSize ?? (enablePagination ? 25 : 0); // 0 = show all
  let currentPage = 1;
  let paginationBar: HTMLElement | null = null;
  const isVirtualized = !enablePagination && rows.length > VIRTUAL_THRESHOLD;
  let virtualLimit = VIRTUAL_PAGE_SIZE;

  const rowRecords: Array<{ rowIdx: number; row: unknown[]; tr: HTMLTableRowElement; cb?: HTMLInputElement }> = [];
  let visibleRowIndices: number[] = rows.map((_, i) => i);

  // Fase 2 #63: Bulk actions toolbar
  const bulkBar = doc.createElement("div");
  bulkBar.className = "table-bulk-bar";
  bulkBar.hidden = true;
  const bulkCountLbl = doc.createElement("strong");
  bulkBar.appendChild(bulkCountLbl);
  for (const bact of bulkActions) {
    const b = doc.createElement("button");
    b.type = "button";
    b.className =
      bact.tone === "danger"
        ? "btn btn-sm btn-danger"
        : bact.tone === "primary"
          ? "btn btn-sm btn-primary"
          : "btn btn-sm";
    b.textContent = bact.label;
    b.addEventListener("click", () => {
      const idCol = bact.id_column ?? 0;
      const chosenRows: Array<Record<string, unknown>> = [];
      const chosenIds: unknown[] = [];
      for (const rIdx of selectedRowIndices) {
        const rawRow = rows[rIdx];
        if (!rawRow) continue;
        chosenIds.push(rawRow[idCol]);
        const rowMap: Record<string, unknown> = {};
        colDefs.forEach((c, cIdx) => {
          rowMap[c.key ?? c.label] = rawRow[cIdx];
        });
        chosenRows.push(rowMap);
      }
      void opts?.onBulkAction?.(bact.action, { ids: chosenIds, rows: chosenRows });
    });
    bulkBar.appendChild(b);
  }

  // Fase 10 #465: Visual 2-row diff comparator button when exactly 2 rows are selected
  const btnCompareTwo = doc.createElement("button");
  btnCompareTwo.type = "button";
  btnCompareTwo.className = "btn btn-sm btn-primary table-compare-two-btn";
  btnCompareTwo.textContent = "Comparar 2 filas";
  btnCompareTwo.hidden = true;
  btnCompareTwo.addEventListener("click", () => {
    const picked = Array.from(selectedRowIndices).sort((a, b) => a - b);
    if (picked.length !== 2) return;
    const rowA = rows[picked[0]];
    const rowB = rows[picked[1]];
    if (!rowA || !rowB) return;
    drawer.replaceChildren();
    const head = doc.createElement("div");
    head.className = "drawer-head";
    const h = doc.createElement("strong");
    h.textContent = `Comparación: Fila #${picked[0] + 1} vs. Fila #${picked[1] + 1}`;
    const btnClose = doc.createElement("button");
    btnClose.type = "button";
    btnClose.className = "btn btn-sm btn-ghost";
    btnClose.textContent = "Cerrar";
    btnClose.addEventListener("click", () => {
      drawer.hidden = true;
    });
    head.append(h, btnClose);
    const cmpTbl = doc.createElement("table");
    cmpTbl.className = "data-table row-compare-table";
    const thd = doc.createElement("thead");
    const htr = doc.createElement("tr");
    for (const lbl of ["Campo", `Fila #${picked[0] + 1}`, `Fila #${picked[1] + 1}`]) {
      const th = doc.createElement("th");
      th.textContent = lbl;
      htr.appendChild(th);
    }
    thd.appendChild(htr);
    const tbd = doc.createElement("tbody");
    colDefs.forEach((c, idx) => {
      const va = formatCellValue(rowA[idx], c);
      const vb = formatCellValue(rowB[idx], c);
      const tr = doc.createElement("tr");
      if (va !== vb) tr.className = "row-compare-diff";
      const tdK = doc.createElement("td");
      tdK.textContent = c.label;
      const tdA = doc.createElement("td");
      tdA.textContent = va;
      const tdB = doc.createElement("td");
      tdB.textContent = vb;
      tr.append(tdK, tdA, tdB);
      tbd.appendChild(tr);
    });
    cmpTbl.append(thd, tbd);
    drawer.append(head, cmpTbl);
    drawer.hidden = false;
  });
  bulkBar.appendChild(btnCompareTwo);

  const syncBulkBar = () => {
    if (!hasBulk) return;
    bulkCountLbl.textContent = `${selectedRowIndices.size} seleccionada(s)`;
    btnCompareTwo.hidden = selectedRowIndices.size !== 2;
    bulkBar.hidden = selectedRowIndices.size === 0;
  };

  let tfootRow: HTMLTableRowElement | null = null;
  const hasSummary = colDefs.some((c) => c.summary === "sum" || c.summary === "avg");

  // Fase 2 #64: Recompute footer sum/avg strictly on currently filtered visible rows
  const updateSummaryFooter = () => {
    if (!hasSummary || !tfootRow) return;
    for (let i = 0; i < colDefs.length; i++) {
      const cell = tfootRow.cells[i + colOffset];
      if (!cell) continue;
      const col = colDefs[i];
      if (!col.summary) {
        cell.textContent = i === 0 ? "Totales" : "";
        continue;
      }
      let sum = 0;
      let cnt = 0;
      for (const rIdx of visibleRowIndices) {
        const v = Number(rows[rIdx]?.[i]);
        if (Number.isFinite(v)) {
          sum += v;
          cnt += 1;
        }
      }
      const val = col.summary === "avg" ? (cnt > 0 ? sum / cnt : 0) : sum;
      const prefix = col.summary === "avg" ? "Prom.: " : "";
      cell.textContent = `${prefix}${formatCellValue(val, col)}`;
    }
  };

  let virtualInfoBar: HTMLElement | null = null;

  const rowMatchesFilters = (row: unknown[], trText: string): boolean => {
    if (globalSearchText && !trText.includes(globalSearchText)) return false;
    for (const [cIdx, flt] of colFilterState) {
      const raw = row[cIdx];
      const type = colTypes[cIdx];
      if (type === "number") {
        const num = Number(raw);
        if (flt.min !== undefined && flt.min !== "" && (!Number.isFinite(num) || num < Number(flt.min))) {
          return false;
        }
        if (flt.max !== undefined && flt.max !== "" && (!Number.isFinite(num) || num > Number(flt.max))) {
          return false;
        }
      } else if (type === "date") {
        const s = String(raw ?? "");
        if (flt.min && s < flt.min) return false;
        if (flt.max && s > flt.max) return false;
      } else if (flt.exact) {
        if (String(raw ?? "") !== flt.exact) return false;
      }
    }
    return true;
  };

  // Fase 6 #263: Row grouping (`group_by`) with collapsible subtotals
  const resolveGroupColIdx = (spec?: string | number): number | null => {
    if (typeof spec === "number" && spec >= 0 && spec < colDefs.length) return spec;
    if (typeof spec === "string" && spec.trim()) {
      const idx = colDefs.findIndex(
        (c) =>
          c.key?.toLowerCase() === spec.toLowerCase() ||
          c.label.toLowerCase() === spec.toLowerCase()
      );
      if (idx >= 0) return idx;
    }
    return null;
  };
  let activeGroupColIdx: number | null = resolveGroupColIdx(opts?.groupBy);
  const collapsedGroups = new Set<string>();
  const renderedGroupHeaderRows: HTMLTableRowElement[] = [];

  const applyGrouping = () => {
    for (const gr of renderedGroupHeaderRows) gr.remove();
    renderedGroupHeaderRows.length = 0;

    if (activeGroupColIdx === null) return;
    const gCol = activeGroupColIdx;
    const groups = new Map<string, typeof rowRecords>();
    for (const rec of rowRecords) {
      if (rec.tr.hidden) continue;
      const gKey = formatCellValue(rec.row[gCol], colDefs[gCol]);
      const list = groups.get(gKey) ?? [];
      list.push(rec);
      groups.set(gKey, list);
    }

    const totalCols = colDefs.length + colOffset + 1;
    const frag = doc.createDocumentFragment();
    for (const [gKey, members] of groups) {
      const isCollapsed = collapsedGroups.has(gKey);
      // Compute numeric subtotals for columns with numeric values
      const subtotals: string[] = [];
      colDefs.forEach((col, cIdx) => {
        if (cIdx === gCol || hiddenCols.has(cIdx)) return;
        if (colTypes[cIdx] !== "number" && col.format !== "currency" && col.format !== "number") {
          return;
        }
        const vals = members
          .map((m) => Number(m.row[cIdx]))
          .filter((n) => Number.isFinite(n));
        if (vals.length === 0) return;
        const sum = vals.reduce((a, b) => a + b, 0);
        subtotals.push(`${col.label}: ${formatCellValue(sum, col)}`);
      });

      const gTr = doc.createElement("tr");
      gTr.className = "table-group-row";
      const gTd = doc.createElement("td");
      gTd.colSpan = totalCols;
      const toggleBtn = doc.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "table-group-toggle";
      toggleBtn.setAttribute("aria-expanded", isCollapsed ? "false" : "true");
      const subTxt = subtotals.length > 0 ? ` · ${subtotals.slice(0, 3).join(" · ")}` : "";
      toggleBtn.textContent = `${isCollapsed ? "▸" : "▾"} ${colDefs[gCol].label}: ${gKey} (${members.length})${subTxt}`;
      toggleBtn.addEventListener("click", () => {
        if (collapsedGroups.has(gKey)) collapsedGroups.delete(gKey);
        else collapsedGroups.add(gKey);
        applyAllFilters();
      });
      gTd.appendChild(toggleBtn);
      gTr.appendChild(gTd);
      renderedGroupHeaderRows.push(gTr);
      frag.appendChild(gTr);

      for (const m of members) {
        m.tr.hidden = isCollapsed;
        frag.appendChild(m.tr);
      }
    }
    // Append remaining hidden rows so they stay attached to tbody
    for (const rec of rowRecords) {
      if (!frag.contains(rec.tr)) frag.appendChild(rec.tr);
    }
    tbody.appendChild(frag);
  };

  // Fase 8 #364: Safely highlight matching search substring inside table cells using `<mark>`
  const applySearchHighlight = (tr: HTMLTableRowElement, row: unknown[]) => {
    for (let i = 0; i < colDefs.length; i++) {
      const col = colDefs[i];
      if (col.masked || col.badge_map || opts?.badgeMap) continue;
      const td = tr.cells[i + colOffset];
      if (!td || td.querySelector("input.cell-inline-editor, button, .cell-badge")) continue;
      const text = formatCellValue(row[i], col);
      if (!globalSearchText) {
        if (td.querySelector("mark.table-search-mark")) {
          td.textContent = text;
        }
        continue;
      }
      const lower = text.toLowerCase();
      const idx = lower.indexOf(globalSearchText);
      if (idx === -1) {
        if (td.querySelector("mark.table-search-mark")) {
          td.textContent = text;
        }
        continue;
      }
      td.replaceChildren();
      let cursor = 0;
      let pos = idx;
      while (pos !== -1) {
        if (pos > cursor) td.appendChild(doc.createTextNode(text.slice(cursor, pos)));
        const mark = doc.createElement("mark");
        mark.className = "table-search-mark";
        mark.textContent = text.slice(pos, pos + globalSearchText.length);
        td.appendChild(mark);
        cursor = pos + globalSearchText.length;
        pos = lower.indexOf(globalSearchText, cursor);
      }
      if (cursor < text.length) td.appendChild(doc.createTextNode(text.slice(cursor)));
    }
  };

  const applyAllFilters = () => {
    const matchedIndices: number[] = [];
    for (const rec of rowRecords) {
      if (rowMatchesFilters(rec.row, (rec.tr.textContent ?? "").toLowerCase())) {
        matchedIndices.push(rec.rowIdx);
      }
    }
    const totalMatched = matchedIndices.length;
    const totalPages = pageSize > 0 ? Math.max(1, Math.ceil(totalMatched / pageSize)) : 1;
    if (currentPage > totalPages) currentPage = totalPages;
    if (currentPage < 1) currentPage = 1;
    const pageStart = pageSize > 0 ? (currentPage - 1) * pageSize : 0;
    const pageEnd = pageSize > 0 ? pageStart + pageSize : totalMatched;

    const matchedSet = new Set(matchedIndices);
    const pagedVisibleSet = new Set(
      pageSize > 0 ? matchedIndices.slice(pageStart, pageEnd) : matchedIndices
    );

    let renderedCount = 0;
    for (const rec of rowRecords) {
      if (matchedSet.has(rec.rowIdx)) {
        const withinWindow =
          pageSize > 0
            ? pagedVisibleSet.has(rec.rowIdx)
            : !isVirtualized || renderedCount < virtualLimit;
        rec.tr.hidden = !withinWindow;
        if (withinWindow) {
          renderedCount += 1;
          applySearchHighlight(rec.tr, rec.row);
        }
      } else {
        rec.tr.hidden = true;
      }
    }
    visibleRowIndices = matchedIndices;
    status.textContent = `${matchedIndices.length} fila(s) visible(s)`;
    updateSummaryFooter();
    applyGrouping();

    if (paginationBar) {
      paginationBar.replaceChildren();
      if (totalMatched === 0) {
        paginationBar.hidden = true;
      } else {
        paginationBar.hidden = false;
        const sizeLbl = doc.createElement("label");
        sizeLbl.className = "inline-option";
        sizeLbl.appendChild(doc.createTextNode("Filas/pág.:"));
        const sizeSel = doc.createElement("select");
        sizeSel.className = "table-page-size";
        sizeSel.setAttribute("aria-label", "Filas por página");
        for (const [val, txt] of [
          ["25", "25"],
          ["50", "50"],
          ["100", "100"],
          ["0", "Todas"],
        ]) {
          const opt = doc.createElement("option");
          opt.value = val;
          opt.textContent = txt;
          sizeSel.appendChild(opt);
        }
        sizeSel.value = String(pageSize);
        sizeSel.addEventListener("change", () => {
          pageSize = Number(sizeSel.value) || 0;
          currentPage = 1;
          applyAllFilters();
        });
        sizeLbl.appendChild(sizeSel);

        const infoSpan = doc.createElement("span");
        infoSpan.className = "muted table-page-info";
        infoSpan.textContent =
          pageSize > 0
            ? `Página ${currentPage} de ${totalPages} (${totalMatched} fila(s))`
            : `Mostrando todas (${totalMatched} fila(s))`;

        const btnPrev = doc.createElement("button");
        btnPrev.type = "button";
        btnPrev.className = "btn btn-sm";
        btnPrev.textContent = "‹ Anterior";
        btnPrev.disabled = pageSize === 0 || currentPage <= 1;
        btnPrev.addEventListener("click", () => {
          if (currentPage > 1) {
            currentPage -= 1;
            applyAllFilters();
          }
        });

        const btnNext = doc.createElement("button");
        btnNext.type = "button";
        btnNext.className = "btn btn-sm";
        btnNext.textContent = "Siguiente ›";
        btnNext.disabled = pageSize === 0 || currentPage >= totalPages;
        btnNext.addEventListener("click", () => {
          if (currentPage < totalPages) {
            currentPage += 1;
            applyAllFilters();
          }
        });

        const jumpLbl = doc.createElement("label");
        jumpLbl.className = "inline-option";
        jumpLbl.appendChild(doc.createTextNode("Ir a:"));
        const jumpIn = doc.createElement("input");
        jumpIn.type = "number";
        jumpIn.className = "table-page-jump";
        jumpIn.min = "1";
        jumpIn.max = String(totalPages);
        jumpIn.value = String(currentPage);
        jumpIn.disabled = pageSize === 0 || totalPages <= 1;
        jumpIn.setAttribute("aria-label", "Ir a página número");
        const commitJump = () => {
          const target = Math.max(1, Math.min(totalPages, Math.floor(Number(jumpIn.value) || 1)));
          if (target !== currentPage) {
            currentPage = target;
            applyAllFilters();
          } else {
            jumpIn.value = String(currentPage);
          }
        };
        jumpIn.addEventListener("change", commitJump);
        jumpIn.addEventListener("keydown", (e: KeyboardEvent) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitJump();
          }
        });
        jumpLbl.appendChild(jumpIn);

        paginationBar.append(sizeLbl, btnPrev, infoSpan, btnNext, jumpLbl);
      }
    }

    if (virtualInfoBar) {
      virtualInfoBar.replaceChildren();
      if (isVirtualized && matchedIndices.length > renderedCount) {
        const txt = doc.createElement("span");
        txt.className = "muted";
        txt.textContent = `Mostrando ${renderedCount} de ${matchedIndices.length} filas (virtualización activa)`;
        const btnMore = doc.createElement("button");
        btnMore.type = "button";
        btnMore.className = "btn btn-sm";
        btnMore.textContent = `Mostrar +${VIRTUAL_PAGE_SIZE} filas`;
        btnMore.addEventListener("click", () => {
          virtualLimit += VIRTUAL_PAGE_SIZE;
          applyAllFilters();
        });
        virtualInfoBar.append(txt, btnMore);
        virtualInfoBar.hidden = false;
      } else {
        virtualInfoBar.hidden = true;
      }
    }
  };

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

    const onSearch = () => {
      globalSearchText = filterInput.value.trim().toLowerCase();
      clearBtn.hidden = !globalSearchText;
      applyAllFilters();
    };

    filterInput.addEventListener("input", onSearch);
    filterInput.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Escape" && filterInput.value) {
        e.preventDefault();
        filterInput.value = "";
        onSearch();
      }
    });
    clearBtn.addEventListener("click", () => {
      filterInput.value = "";
      onSearch();
      filterInput.focus();
    });

    searchWrap.append(filterInput, clearBtn);
    toolbar.appendChild(searchWrap);
  }

  const toolsRight = doc.createElement("div");
  toolsRight.className = "table-tools-right";

  // Fase 3 #115: Per-column filter dropdown (numeric range, date range, category select)
  if (rows.length > 0 && colDefs.length > 0) {
    const filterDetails = doc.createElement("details");
    filterDetails.className = "column-picker col-filter-picker";
    const fSum = doc.createElement("summary");
    fSum.className = "btn btn-sm";
    fSum.textContent = "Filtros";
    filterDetails.appendChild(fSum);

    const fMenu = doc.createElement("div");
    fMenu.className = "column-picker-menu col-filter-menu";
    colDefs.forEach((col, cIdx) => {
      const box = doc.createElement("div");
      box.className = "col-filter-group";
      const lbl = doc.createElement("span");
      lbl.className = "muted";
      lbl.textContent = col.label;
      box.appendChild(lbl);

      const t = colTypes[cIdx];
      if (t === "number" || t === "date") {
        const rowInputs = doc.createElement("div");
        rowInputs.className = "inline-actions";
        const minIn = doc.createElement("input");
        minIn.type = t === "date" ? "date" : "number";
        minIn.placeholder = "Mín.";
        minIn.setAttribute("aria-label", `${col.label} mínimo`);
        const maxIn = doc.createElement("input");
        maxIn.type = t === "date" ? "date" : "number";
        maxIn.placeholder = "Máx.";
        maxIn.setAttribute("aria-label", `${col.label} máximo`);
        const syncRange = () => {
          if (!minIn.value && !maxIn.value) colFilterState.delete(cIdx);
          else colFilterState.set(cIdx, { min: minIn.value, max: maxIn.value });
          applyAllFilters();
        };
        minIn.addEventListener("input", syncRange);
        maxIn.addEventListener("input", syncRange);
        rowInputs.append(minIn, maxIn);
        box.appendChild(rowInputs);
      } else {
        const uniques = Array.from(
          new Set(rows.map((r) => String(r[cIdx] ?? "")).filter(Boolean))
        ).slice(0, 40);
        const sel = doc.createElement("select");
        sel.setAttribute("aria-label", `Filtrar columna ${col.label}`);
        const allOpt = doc.createElement("option");
        allOpt.value = "";
        allOpt.textContent = "Todos";
        sel.appendChild(allOpt);
        for (const u of uniques) {
          const opt = doc.createElement("option");
          opt.value = u;
          opt.textContent = u;
          sel.appendChild(opt);
        }
        sel.addEventListener("change", () => {
          if (!sel.value) colFilterState.delete(cIdx);
          else colFilterState.set(cIdx, { exact: sel.value });
          applyAllFilters();
        });
        box.appendChild(sel);
      }
      fMenu.appendChild(box);
    });
    filterDetails.appendChild(fMenu);
    toolsRight.appendChild(filterDetails);
  }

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
      for (const rIdx of visibleRowIndices) {
        const rawRow = rows[rIdx];
        if (!rawRow) continue;
        const cells = visibleColIdxs.map((i) =>
          escapeCsvField(formatCellValue(rawRow[i], colDefs[i]))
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

    // Fase 5 #215: Export/copy visible filtered rows as a GFM Markdown table
    const btnExportMd = doc.createElement("button");
    btnExportMd.type = "button";
    btnExportMd.className = "btn btn-sm";
    btnExportMd.textContent = "Copiar Markdown";
    btnExportMd.title = "Copiar la tabla visible en formato Markdown";
    btnExportMd.addEventListener("click", async () => {
      const visibleColIdxs = colDefs.map((_, i) => i).filter((i) => !hiddenCols.has(i));
      const escMd = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
      const hdr = `| ${visibleColIdxs.map((i) => escMd(colDefs[i].label)).join(" | ")} |`;
      const sep = `| ${visibleColIdxs.map(() => "---").join(" | ")} |`;
      const body = visibleRowIndices.map((rIdx) => {
        const rawRow = rows[rIdx] ?? [];
        return `| ${visibleColIdxs
          .map((i) => {
            const c = colDefs[i];
            const txt = formatCellValue(rawRow[i], c);
            return escMd(c.masked ? maskSensitiveValue(txt) : txt);
          })
          .join(" | ")} |`;
      });
      const md = `${[hdr, sep, ...body].join("\n")}\n`;
      await copyTextSafe(md, opts?.onCopy);
      status.textContent = `Tabla Markdown copiada (${body.length} filas)`;
      btnExportMd.textContent = "Markdown copiado ✓";
      setTimeout(() => {
        btnExportMd.textContent = "Copiar Markdown";
      }, 1500);
    });
    toolsRight.appendChild(btnExportMd);
  }

  // Fase 6 #263: Interactive Group-By selector in table toolbar
  let groupBySelect: HTMLSelectElement | null = null;
  if (rows.length > 0 && colDefs.length > 1) {
    groupBySelect = doc.createElement("select");
    groupBySelect.className = "table-groupby-select";
    groupBySelect.setAttribute("aria-label", "Agrupar filas por columna");
    const noneOpt = doc.createElement("option");
    noneOpt.value = "";
    noneOpt.textContent = "Sin agrupar";
    groupBySelect.appendChild(noneOpt);
    colDefs.forEach((c, idx) => {
      const opt = doc.createElement("option");
      opt.value = String(idx);
      opt.textContent = `Agrupar: ${c.label}`;
      groupBySelect!.appendChild(opt);
    });
    if (activeGroupColIdx !== null) groupBySelect.value = String(activeGroupColIdx);
    groupBySelect.addEventListener("change", () => {
      activeGroupColIdx = groupBySelect!.value === "" ? null : Number(groupBySelect!.value);
      collapsedGroups.clear();
      applyAllFilters();
    });
    toolsRight.appendChild(groupBySelect);
  }

  // Fase 6 #265: Saved table filter presets (`localStorage`)
  if (rows.length > 0) {
    const presetKey = `palta_table_presets:${opts?.storageKey ?? captionText}`;
    interface TableFilterPreset {
      name: string;
      search: string;
      hiddenCols: number[];
      groupBy: number | null;
      colFilters: Array<[number, { min?: string; max?: string; exact?: string }]>;
    }
    const loadPresets = (): TableFilterPreset[] => {
      try {
        const raw = globalThis.localStorage?.getItem(presetKey);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    };
    const savePresets = (list: TableFilterPreset[]) => {
      try {
        globalThis.localStorage?.setItem(presetKey, JSON.stringify(list));
      } catch {
        // ignore storage errors
      }
    };

    const presetDetails = doc.createElement("details");
    presetDetails.className = "column-picker table-presets-picker";
    const pSum = doc.createElement("summary");
    pSum.className = "btn btn-sm";
    pSum.textContent = "Vistas guardadas";
    const pMenu = doc.createElement("div");
    pMenu.className = "column-picker-menu stack";

    const renderPresetMenu = () => {
      pMenu.replaceChildren();
      const saveRow = doc.createElement("div");
      saveRow.className = "inline-actions";
      const nameIn = doc.createElement("input");
      nameIn.type = "text";
      nameIn.placeholder = "Nombre de vista…";
      nameIn.setAttribute("aria-label", "Nombre del preset de filtro");
      const btnSave = doc.createElement("button");
      btnSave.type = "button";
      btnSave.className = "btn btn-sm btn-primary";
      btnSave.textContent = "Guardar";
      btnSave.addEventListener("click", () => {
        const name = nameIn.value.trim();
        if (!name) return;
        const list = loadPresets().filter((p) => p.name !== name);
        list.unshift({
          name,
          search: globalSearchText,
          hiddenCols: [...hiddenCols],
          groupBy: activeGroupColIdx,
          colFilters: Array.from(colFilterState.entries()),
        });
        savePresets(list.slice(0, 12));
        nameIn.value = "";
        renderPresetMenu();
        status.textContent = `Vista «${name}» guardada`;
      });
      saveRow.append(nameIn, btnSave);
      pMenu.appendChild(saveRow);

      const presets = loadPresets();
      if (presets.length === 0) {
        const empty = doc.createElement("span");
        empty.className = "muted";
        empty.textContent = "Todavía no guardaste vistas de filtro.";
        pMenu.appendChild(empty);
      } else {
        for (const pr of presets) {
          const row = doc.createElement("div");
          row.className = "inline-actions";
          const btnApply = doc.createElement("button");
          btnApply.type = "button";
          btnApply.className = "btn btn-sm btn-ghost";
          btnApply.textContent = pr.name;
          btnApply.addEventListener("click", () => {
            globalSearchText = pr.search ?? "";
            const searchEl = toolbar.querySelector<HTMLInputElement>(".table-filter");
            if (searchEl) searchEl.value = globalSearchText;
            hiddenCols.clear();
            for (const c of pr.hiddenCols ?? []) hiddenCols.add(Number(c));
            saveHiddenCols(opts?.storageKey, hiddenCols);
            colFilterState.clear();
            for (const [ci, flt] of pr.colFilters ?? []) colFilterState.set(ci, flt);
            activeGroupColIdx = typeof pr.groupBy === "number" ? pr.groupBy : null;
            if (groupBySelect) {
              groupBySelect.value = activeGroupColIdx === null ? "" : String(activeGroupColIdx);
            }
            applyColumnVisibility();
            applyAllFilters();
            presetDetails.open = false;
            status.textContent = `Vista «${pr.name}» aplicada`;
          });
          const btnDel = doc.createElement("button");
          btnDel.type = "button";
          btnDel.className = "btn btn-sm btn-ghost";
          btnDel.textContent = "×";
          btnDel.setAttribute("aria-label", `Eliminar vista ${pr.name}`);
          btnDel.addEventListener("click", () => {
            savePresets(loadPresets().filter((x) => x.name !== pr.name));
            renderPresetMenu();
          });
          row.append(btnApply, btnDel);
          pMenu.appendChild(row);
        }
      }
    };
    renderPresetMenu();
    presetDetails.append(pSum, pMenu);
    toolsRight.appendChild(presetDetails);
  }

  // Fase 4 #164: Sticky first column toggle for wide tables with horizontal scroll
  if (colDefs.length > 2) {
    let stickyOn = Boolean(opts?.stickyFirstColumn);
    const btnSticky = doc.createElement("button");
    btnSticky.type = "button";
    btnSticky.className = "btn btn-sm";
    btnSticky.textContent = "Fijar 1ª col.";
    btnSticky.setAttribute("aria-pressed", stickyOn ? "true" : "false");
    btnSticky.addEventListener("click", () => {
      stickyOn = !stickyOn;
      table.classList.toggle("is-sticky-first-col", stickyOn);
      btnSticky.setAttribute("aria-pressed", stickyOn ? "true" : "false");
    });
    toolsRight.appendChild(btnSticky);
  }

  // Fase 9 #413: Quick numeric column statistics panel (min, max, sum, avg, empty)
  const colStatsBar = doc.createElement("div");
  colStatsBar.className = "table-col-stats-bar muted";
  colStatsBar.setAttribute("aria-live", "polite");
  colStatsBar.hidden = true;
  const numericColIndices = colDefs
    .map((c, idx) => {
      const nums = rows
        .map((r) => Number(r[idx]))
        .filter((n) => Number.isFinite(n));
      return { idx, label: c.label, isNum: c.format === "number" || c.format === "currency" || (rows.length > 0 && nums.length >= Math.ceil(rows.length * 0.6)) };
    })
    .filter((x) => x.isNum);
  if (numericColIndices.length > 0) {
    const btnStats = doc.createElement("button");
    btnStats.type = "button";
    btnStats.className = "btn btn-sm table-col-stats-btn";
    btnStats.textContent = "Σ Estadísticas";
    btnStats.setAttribute("aria-pressed", "false");
    btnStats.addEventListener("click", () => {
      const nextOpen = colStatsBar.hidden;
      colStatsBar.hidden = !nextOpen;
      btnStats.setAttribute("aria-pressed", nextOpen ? "true" : "false");
      if (nextOpen) {
        const activeRows = rowRecords.filter((r) => !r.tr.hidden).map((r) => r.row);
        const parts: string[] = [];
        for (const nc of numericColIndices) {
          const vals: number[] = [];
          let emptyCount = 0;
          for (const r of activeRows) {
            const raw = r[nc.idx];
            if (raw === null || raw === undefined || String(raw).trim() === "") {
              emptyCount += 1;
              continue;
            }
            const n = Number(raw);
            if (Number.isFinite(n)) vals.push(n);
            else emptyCount += 1;
          }
          if (vals.length === 0) {
            parts.push(`${nc.label}: sin números (${emptyCount} vacíos)`);
          } else {
            const sum = vals.reduce((a, b) => a + b, 0);
            const min = Math.min(...vals);
            const max = Math.max(...vals);
            const avg = sum / vals.length;
            const fmt = (x: number) =>
              new Intl.NumberFormat("es-AR", { maximumFractionDigits: 2 }).format(x);
            parts.push(
              `${nc.label} → Mín: ${fmt(min)} · Máx: ${fmt(max)} · Suma: ${fmt(sum)} · Prom: ${fmt(avg)} · Vacíos: ${emptyCount}`
            );
          }
        }
        colStatsBar.textContent = parts.join("   |   ");
      }
    });
    toolsRight.appendChild(btnStats);
  }

  toolbar.appendChild(toolsRight);
  wrapper.appendChild(toolbar);
  wrapper.appendChild(colStatsBar);
  if (hasBulk) wrapper.appendChild(bulkBar);

  const region = doc.createElement("div");
  region.className = "table-region";
  region.setAttribute("role", "region");
  region.tabIndex = 0;

  const table = doc.createElement("table");
  table.className = opts?.stickyFirstColumn ? "data-table is-sticky-first-col" : "data-table";
  const captionId = `tbl_cap_${Math.random().toString(36).slice(2, 8)}`;
  const caption = doc.createElement("caption");
  caption.id = captionId;
  caption.className = "sr-only";
  caption.textContent = captionText;
  table.appendChild(caption);
  region.setAttribute("aria-labelledby", captionId);

  const thead = doc.createElement("thead");
  const headRow = doc.createElement("tr");
  const collator = new Intl.Collator("es-AR", { numeric: true, sensitivity: "base" });

  // #30 Detail drawer element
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

  // Fase 2 #61: Keyboard navigation ↑/↓ across visible rows & Enter to open detail drawer
  let focusedRowEl: HTMLTableRowElement | null = null;
  const focusTableRow = (tr: HTMLTableRowElement) => {
    if (focusedRowEl) focusedRowEl.classList.remove("is-focused");
    focusedRowEl = tr;
    tr.classList.add("is-focused");
    tr.focus();
  };

  // Fase 6 #264: Track last clicked row checkbox for Shift+Click contiguous range selection
  let lastCheckedRowIdx: number | null = null;

  rows.forEach((row, rowIdx) => {
    const tr = doc.createElement("tr");
    tr.tabIndex = 0;
    let rowCb: HTMLInputElement | undefined;

    if (hasBulk) {
      const selTd = doc.createElement("td");
      selTd.className = "cell-center";
      rowCb = doc.createElement("input");
      rowCb.type = "checkbox";
      rowCb.setAttribute("aria-label", `Seleccionar fila ${rowIdx + 1}`);
      rowCb.addEventListener("click", (ev: MouseEvent) => {
        if (ev.shiftKey && lastCheckedRowIdx !== null) {
          const startPos = visibleRowIndices.indexOf(lastCheckedRowIdx);
          const endPos = visibleRowIndices.indexOf(rowIdx);
          if (startPos !== -1 && endPos !== -1) {
            const lo = Math.min(startPos, endPos);
            const hi = Math.max(startPos, endPos);
            const targetState = rowCb!.checked;
            for (let p = lo; p <= hi; p++) {
              const targetIdx = visibleRowIndices[p];
              if (targetState) selectedRowIndices.add(targetIdx);
              else selectedRowIndices.delete(targetIdx);
              const rec = rowRecords.find((r) => r.rowIdx === targetIdx);
              if (rec?.cb) rec.cb.checked = targetState;
            }
            syncBulkBar();
          }
        }
        lastCheckedRowIdx = rowIdx;
      });
      rowCb.addEventListener("change", () => {
        if (rowCb!.checked) selectedRowIndices.add(rowIdx);
        else selectedRowIndices.delete(rowIdx);
        lastCheckedRowIdx = rowIdx;
        syncBulkBar();
      });
      selTd.appendChild(rowCb);
      tr.appendChild(selTd);
    }

    for (let i = 0; i < colDefs.length; i++) {
      const col = colDefs[i];
      const td = doc.createElement("td");
      // Fase 8 #363: Mobile / narrow-window (<640px) responsive card label
      td.dataset.label = col.label;
      const raw = row[i];
      const formatted = formatCellValue(raw, col);

      // Fase 4 #165: Declarative conditional cell badge_map (accessible non-color-only symbols)
      const colBadgeMap = col.badge_map ?? opts?.badgeMap;
      const badgeTone = colBadgeMap ? colBadgeMap[formatted] : undefined;
      if (badgeTone) {
        const badge = doc.createElement("span");
        badge.className = `cell-badge tone-${badgeTone}`;
        const sym =
          badgeTone === "positive"
            ? "✓ "
            : badgeTone === "warning"
              ? "⚠ "
              : badgeTone === "danger"
                ? "✗ "
                : "• ";
        badge.textContent = `${sym}${formatted}`;
        td.appendChild(badge);
      } else if (col.masked && formatted && formatted !== "-") {
        // Fase 5 #212: Privacy mask for sensitive columns (CUIT, CBU, phone) with reveal toggle
        let revealed = false;
        const maskedStr = maskSensitiveValue(formatted);
        const span = doc.createElement("span");
        span.className = "masked-cell-value";
        span.textContent = maskedStr;
        const eyeBtn = doc.createElement("button");
        eyeBtn.type = "button";
        eyeBtn.className = "btn btn-sm btn-ghost masked-toggle-btn";
        eyeBtn.textContent = "👁";
        eyeBtn.title = "Mostrar u ocultar valor sensible";
        eyeBtn.setAttribute("aria-label", `Revelar ${col.label}`);
        eyeBtn.setAttribute("aria-pressed", "false");
        eyeBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          revealed = !revealed;
          span.textContent = revealed ? formatted : maskedStr;
          eyeBtn.setAttribute("aria-pressed", revealed ? "true" : "false");
          eyeBtn.textContent = revealed ? "🙈" : "👁";
        });
        td.append(span, eyeBtn);
      } else {
        td.textContent = formatted;
      }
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

      // Fase 7 #311: Optional inline cell editing (`editable: true`) or #26 double-click copy
      const isEditableCell = Boolean(col.editable || opts?.editable) && !col.masked;
      if (isEditableCell) {
        td.classList.add("cell-editable");
        td.title = "Doble clic para editar esta celda (Enter guarda, Escape cancela)";
        td.addEventListener("dblclick", (ev) => {
          ev.stopPropagation();
          if (td.querySelector("input.cell-inline-editor")) return;
          const prevRaw = row[i];
          const input = doc.createElement("input");
          input.type = colTypes[i] === "number" ? "number" : "text";
          input.className = "cell-inline-editor";
          input.value = prevRaw === null || prevRaw === undefined ? "" : String(prevRaw);
          input.setAttribute("aria-label", `Editar ${col.label}`);
          let finalized = false;

          const finish = (commit: boolean) => {
            if (finalized) return;
            finalized = true;
            const nextVal: unknown =
              commit && colTypes[i] === "number" && input.value.trim() !== ""
                ? Number(input.value)
                : commit
                  ? input.value
                  : prevRaw;
            row[i] = nextVal;
            td.textContent = formatCellValue(nextVal, col);
            if (typeof nextVal === "number") td.dataset.value = String(nextVal);
            if (commit && nextVal !== prevRaw) {
              const rowMap: Record<string, unknown> = {};
              colDefs.forEach((c, idx) => {
                rowMap[c.key ?? c.label] = row[idx];
              });
              const editPayload = {
                row_index: rowIdx,
                column: col.key ?? col.label,
                column_index: i,
                old_value: prevRaw,
                new_value: nextVal,
                row: rowMap,
                action: col.edit_action ?? opts?.editAction,
              };
              status.textContent = `Celda «${col.label}» actualizada`;
              void opts?.onCellEdit?.(editPayload);
              if (editPayload.action && !opts?.onCellEdit) {
                void opts?.onRowAction?.(editPayload.action, editPayload);
              }
              updateSummaryFooter();
            }
          };

          input.addEventListener("keydown", (e: KeyboardEvent) => {
            if (e.key === "Enter") {
              e.preventDefault();
              finish(true);
            } else if (e.key === "Escape") {
              e.preventDefault();
              finish(false);
            }
          });
          input.addEventListener("blur", () => finish(true));
          td.replaceChildren(input);
          input.focus();
          input.select();
        });
      } else {
        td.title = "Doble clic para copiar esta celda";
        td.addEventListener("dblclick", () => {
          void copyTextSafe(formatted, opts?.onCopy);
          status.textContent = "Celda copiada al portapapeles";
        });
      }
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
        .map((_, idx) =>
          hiddenCols.has(idx) ? null : tr.cells[idx + colOffset]?.textContent?.trim() ?? ""
        )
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
      let armed = false;
      let armTimer: ReturnType<typeof setTimeout> | null = null;
      const disarm = () => {
        armed = false;
        b.textContent = act.label;
        b.removeAttribute("data-confirm-armed");
        if (armTimer) {
          clearTimeout(armTimer);
          armTimer = null;
        }
      };
      b.addEventListener("click", () => {
        // Fase 5 #211: Inline 2-click confirmation for destructive row actions (`confirm: true`)
        if (act.confirm && !armed) {
          armed = true;
          b.textContent = `¿Confirmar ${act.label}?`;
          b.setAttribute("data-confirm-armed", "true");
          armTimer = setTimeout(disarm, 4500);
          return;
        }
        disarm();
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

    tr.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.target !== tr) return;
      const visibleTrs = Array.from(tbody.rows).filter((r) => !r.hidden);
      const pos = visibleTrs.indexOf(tr);
      const vimOn = doc.documentElement?.dataset.vimNav === "true";
      if ((e.key === "ArrowDown" || (vimOn && e.key === "j")) && pos >= 0 && pos + 1 < visibleTrs.length) {
        e.preventDefault();
        focusTableRow(visibleTrs[pos + 1]);
      } else if ((e.key === "ArrowUp" || (vimOn && e.key === "k")) && pos > 0) {
        e.preventDefault();
        focusTableRow(visibleTrs[pos - 1]);
      } else if (e.key === "Enter") {
        e.preventDefault();
        openDetailDrawer(row);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
        // Fase 9 #414: Ctrl+C on focused table row copies it as TSV (unless user selected text manually)
        const sel = doc.getSelection?.()?.toString() ?? "";
        if (!sel) {
          e.preventDefault();
          const tsv = colDefs
            .map((c, idx) => formatCellValue(row[idx], c))
            .join("\t");
          void copyTextSafe(tsv, opts?.onCopy);
          status.textContent = "Fila copiada en TSV (Ctrl+C) ✓";
        }
      } else if (e.key === "Escape" && !drawer.hidden) {
        e.preventDefault();
        drawer.hidden = true;
      }
    });

    tr.appendChild(actTd);
    tbody.appendChild(tr);
    // Fase 4 #165: Declarative conditional row_style rules
    if (opts?.rowStyle && opts.rowStyle.length > 0) {
      for (const rule of opts.rowStyle) {
        const targetColIdx =
          typeof rule.column === "number"
            ? rule.column
            : colDefs.findIndex((c) => c.key === rule.column || c.label === rule.column);
        if (targetColIdx >= 0 && row[targetColIdx] === rule.equals) {
          tr.classList.add(`row-tone-${rule.tone}`);
        }
      }
    }

    rowRecords.push({ rowIdx, row, tr, cb: rowCb });
  });

  function applyColumnVisibility() {
    for (let i = 0; i < colDefs.length; i++) {
      const isHidden = hiddenCols.has(i);
      const th = headRow.cells[i + colOffset];
      if (th) th.hidden = isHidden;
      for (const tr of Array.from(tbody.rows)) {
        const td = tr.cells[i + colOffset];
        if (td) td.hidden = isHidden;
      }
      if (tfootRow) {
        const ft = tfootRow.cells[i + colOffset];
        if (ft) ft.hidden = isHidden;
      }
    }
  }

  function applySortColumn(colIndex: number, direction: "ascending" | "descending", persist = true) {
    const th = headRow.cells[colIndex + colOffset];
    if (!th) return;
    for (const h of Array.from(headRow.cells)) {
      h.removeAttribute("aria-sort");
    }
    th.setAttribute("aria-sort", direction);

    const type = th.dataset.type ?? "string";
    const factor = direction === "ascending" ? 1 : -1;
    const keyed = rowRecords.map((rec) => {
      const cell = rec.tr.cells[colIndex + colOffset];
      const val = cell?.dataset.value ?? cell?.textContent?.trim() ?? "";
      return { rec, val };
    });

    keyed.sort((a, b) =>
      factor * (type === "number" ? Number(a.val) - Number(b.val) : collator.compare(a.val, b.val))
    );

    rowRecords.splice(0, rowRecords.length, ...keyed.map((k) => k.rec));
    for (const item of keyed) {
      if (typeof (tbody as any).moveBefore === "function") {
        (tbody as any).moveBefore(item.rec.tr, null);
      } else {
        tbody.appendChild(item.rec.tr);
      }
    }

    if (persist) {
      saveSort(opts?.storageKey, colIndex, direction);
    }
    applyAllFilters();
    status.textContent = `Ordenado por ${colDefs[colIndex]?.label ?? ""}, ${direction}, ${keyed.length} filas`;
  }

  function sortBy(button: HTMLButtonElement) {
    const th = button.closest("th");
    if (!th) return;
    const direction = th.getAttribute("aria-sort") === "ascending" ? "descending" : "ascending";
    applySortColumn(th.cellIndex - colOffset, direction, true);
  }

  if (hasBulk) {
    const thSel = doc.createElement("th");
    thSel.scope = "col";
    thSel.className = "cell-center";
    const cbAll = doc.createElement("input");
    cbAll.type = "checkbox";
    cbAll.setAttribute("aria-label", "Seleccionar todas las filas visibles");
    cbAll.addEventListener("change", () => {
      for (const rec of rowRecords) {
        if (rec.tr.hidden || !rec.cb) continue;
        rec.cb.checked = cbAll.checked;
        if (cbAll.checked) selectedRowIndices.add(rec.rowIdx);
        else selectedRowIndices.delete(rec.rowIdx);
      }
      syncBulkBar();
    });
    thSel.appendChild(cbAll);
    headRow.appendChild(thSel);
  }

  // Fase 4 #163: Load persisted column widths per table storageKey
  const colWidthsKey = opts?.storageKey ? `palta_col_widths:${opts.storageKey}` : null;
  const savedWidths: Record<string, number> = (() => {
    if (!colWidthsKey) return {};
    try {
      const raw = globalThis.localStorage?.getItem(colWidthsKey);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  })();

  colDefs.forEach((col, idx) => {
    const th = doc.createElement("th");
    th.scope = "col";
    th.dataset.type = colTypes[idx];
    const savedW = savedWidths[String(idx)];
    if (typeof savedW === "number" && savedW >= 50) {
      th.style.width = `${savedW}px`;
    }
    if (col.align === "right" || colTypes[idx] === "number") {
      th.classList.add("cell-num");
    }

    const btn = doc.createElement("button");
    btn.type = "button";
    btn.setAttribute("aria-description", "Ordenable");
    btn.textContent = col.label;
    btn.addEventListener("click", () => sortBy(btn));

    const resizer = doc.createElement("span");
    resizer.className = "col-resize-handle";
    resizer.setAttribute("aria-hidden", "true");
    resizer.title = "Arrastrá para redimensionar esta columna";
    resizer.addEventListener("mousedown", (ev: MouseEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      const startX = ev.clientX;
      const startW = th.getBoundingClientRect().width || 120;
      const onMove = (mv: MouseEvent) => {
        const nextW = Math.max(56, Math.round(startW + (mv.clientX - startX)));
        th.style.width = `${nextW}px`;
        savedWidths[String(idx)] = nextW;
      };
      const onUp = () => {
        doc.removeEventListener("mousemove", onMove);
        doc.removeEventListener("mouseup", onUp);
        if (colWidthsKey) {
          try {
            globalThis.localStorage?.setItem(colWidthsKey, JSON.stringify(savedWidths));
          } catch {
            // ignore
          }
        }
      };
      doc.addEventListener("mousemove", onMove);
      doc.addEventListener("mouseup", onUp);
    });

    th.append(btn, resizer);
    headRow.appendChild(th);
  });

  const thAct = doc.createElement("th");
  thAct.scope = "col";
  thAct.textContent = "Acciones";
  headRow.appendChild(thAct);

  thead.appendChild(headRow);
  table.appendChild(thead);
  table.appendChild(tbody);

  // Fase 2 #64: Automatic footer totals (`summary: "sum" | "avg"`)
  if (hasSummary) {
    const tfoot = doc.createElement("tfoot");
    tfootRow = doc.createElement("tr");
    tfootRow.className = "table-summary-row";
    if (hasBulk) {
      tfootRow.appendChild(doc.createElement("td"));
    }
    colDefs.forEach((col) => {
      const td = doc.createElement("td");
      if (col.align === "right" || col.format === "currency" || col.format === "number" || col.format === "percent") {
        td.className = "cell-num";
      }
      tfootRow!.appendChild(td);
    });
    tfootRow.appendChild(doc.createElement("td"));
    tfoot.appendChild(tfootRow);
    table.appendChild(tfoot);
  }

  region.appendChild(table);

  if (enablePagination) {
    paginationBar = doc.createElement("div");
    paginationBar.className = "table-pagination-bar inline-actions";
  }

  if (isVirtualized) {
    virtualInfoBar = doc.createElement("div");
    virtualInfoBar.className = "table-virtual-bar inline-actions";
    region.addEventListener("scroll", () => {
      if (region.scrollTop + region.clientHeight >= region.scrollHeight - 80) {
        if (virtualLimit < visibleRowIndices.length) {
          virtualLimit += VIRTUAL_PAGE_SIZE;
          applyAllFilters();
        }
      }
    });
  }

  applyColumnVisibility();
  applyAllFilters();

  // Fase 1 #14: Restore persisted sort state per table
  const savedSort = loadSavedSort(opts?.storageKey);
  if (savedSort && savedSort.colIndex >= 0 && savedSort.colIndex < colDefs.length) {
    applySortColumn(savedSort.colIndex, savedSort.direction, false);
  }

  wrapper.append(region);
  if (paginationBar) wrapper.appendChild(paginationBar);
  if (virtualInfoBar) wrapper.appendChild(virtualInfoBar);
  wrapper.appendChild(drawer);
  return wrapper;
}

function maskSensitiveValue(raw: string): string {
  const s = raw.trim();
  if (s.length <= 4) return "••••";
  return `•••• ${s.slice(-4)}`;
}

/**
 * Fase 5 #217: Visual line-by-line diff renderer for comparing two Markdown/text versions.
 */
export function renderMarkdownDiff(
  doc: Document,
  beforeText: string,
  afterText: string,
  opts?: { beforeLabel?: string; afterLabel?: string }
): HTMLElement {
  const wrap = doc.createElement("div");
  wrap.className = "diff-viewer";

  const a = beforeText.replace(/\r\n/g, "\n").split("\n");
  const b = afterText.replace(/\r\n/g, "\n").split("\n");
  const m = a.length;
  const n = b.length;

  // Bounded LCS table (fallback to simple positional diff if huge)
  const ops: Array<{ kind: "eq" | "del" | "add"; text: string }> = [];
  if (m * n <= 160_000) {
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        dp[i][j] = a[i] === b[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        ops.push({ kind: "eq", text: a[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ kind: "del", text: a[i] });
        i += 1;
      } else {
        ops.push({ kind: "add", text: b[j] });
        j += 1;
      }
    }
    while (i < m) ops.push({ kind: "del", text: a[i++] });
    while (j < n) ops.push({ kind: "add", text: b[j++] });
  } else {
    const maxL = Math.max(m, n);
    for (let k = 0; k < maxL; k += 1) {
      if (a[k] === b[k]) ops.push({ kind: "eq", text: a[k] ?? "" });
      else {
        if (k < m) ops.push({ kind: "del", text: a[k] });
        if (k < n) ops.push({ kind: "add", text: b[k] });
      }
    }
  }

  const added = ops.filter((o) => o.kind === "add").length;
  const removed = ops.filter((o) => o.kind === "del").length;
  const head = doc.createElement("div");
  head.className = "diff-header inline-actions";
  const lbl = doc.createElement("span");
  lbl.className = "muted";
  lbl.textContent = `${opts?.beforeLabel ?? "Anterior"} → ${opts?.afterLabel ?? "Actual"} · +${added} / -${removed} línea(s)`;
  head.appendChild(lbl);
  wrap.appendChild(head);

  const pre = doc.createElement("div");
  pre.className = "diff-lines";
  pre.setAttribute("role", "region");
  pre.setAttribute("aria-label", "Comparación de cambios");
  for (const op of ops) {
    const line = doc.createElement("div");
    line.className = `diff-line diff-${op.kind}`;
    const prefix = op.kind === "add" ? "+ " : op.kind === "del" ? "- " : "  ";
    line.textContent = `${prefix}${op.text}`;
    pre.appendChild(line);
  }
  wrap.appendChild(pre);
  return wrap;
}

/**
 * Fase 5 #220: Generates a clean plain-text executive summary of a dashboard block.
 */
export function buildDashboardTextSummary(block: any): string {
  const lines: string[] = [];
  if (block?.title) lines.push(String(block.title), "=".repeat(Math.min(48, String(block.title).length)));
  for (const child of block?.blocks ?? []) {
    if (!child) continue;
    if (child.title) lines.push("", `## ${child.title}`);
    if (child.type === "cards") {
      for (const it of child.items ?? []) {
        const d = it.delta ? ` (${it.delta})` : "";
        lines.push(`- ${it.label}: ${it.value}${d}`);
      }
    } else if (child.type === "key_value") {
      for (const it of child.items ?? []) {
        lines.push(`- ${it.label}: ${it.value ?? "-"}`);
      }
    } else if (child.type === "table") {
      const cols = (child.columns ?? []).map((c: any) => (typeof c === "string" ? c : c.label));
      const rows = child.rows ?? [];
      lines.push(`Tabla (${rows.length} fila(s)): ${cols.join(" | ")}`);
      for (const r of rows.slice(0, 5)) {
        lines.push(`  • ${(r ?? []).join(" | ")}`);
      }
    } else if (child.type === "chart") {
      const pts = child.data ?? [];
      for (const p of pts.slice(0, 8)) {
        lines.push(`- ${p.label}: ${p.value}${child.unit ? ` ${child.unit}` : ""}`);
      }
    }
  }
  return lines.join("\n").trim();
}

/**
 * Fase 6 #269: Declarative Calendar Heatmap SVG visualization (7-row weekday grid).
 */
export function renderCalendarHeatmap(
  doc: Document,
  spec: {
    title?: string;
    unit?: string;
    data: Array<{ date: string; value: number; label?: string }>;
  }
): HTMLElement {
  const card = doc.createElement("div");
  card.className = "chart-card calendar-heatmap-card";
  if (spec.title) {
    const h = doc.createElement("h4");
    h.className = "chart-title";
    h.textContent = spec.title;
    card.appendChild(h);
  }
  const items = Array.isArray(spec.data) ? spec.data : [];
  if (items.length === 0) {
    const empty = doc.createElement("p");
    empty.className = "muted";
    empty.textContent = "Sin registros diarios para el mapa de calor.";
    card.appendChild(empty);
    return card;
  }

  const maxVal = Math.max(1, ...items.map((d) => Number(d.value) || 0));
  const cellSize = 13;
  const gap = 3;
  const cols = Math.max(1, Math.ceil(items.length / 7));
  const padL = 28;
  const padT = 18;
  const width = padL + cols * (cellSize + gap) + 12;
  const height = padT + 7 * (cellSize + gap) + 12;

  const svg = svgEl(doc, "svg", {
    viewBox: `0 0 ${width} ${height}`,
    class: "chart-svg calendar-heatmap-svg",
    role: "img",
    "aria-label": spec.title ?? "Mapa de calor calendario",
  });
  const dayNames = ["L", "M", "X", "J", "V", "S", "D"];
  dayNames.forEach((dn, row) => {
    const t = svgEl(doc, "text", {
      x: 10,
      y: padT + row * (cellSize + gap) + 10,
      class: "chart-axis-label",
    });
    t.textContent = dn;
    svg.appendChild(t);
  });

  const palette = ["#e2e8f0", "#b7e4c7", "#74c69d", "#40916c", "#1b4332"];
  const tooltip = doc.createElement("div");
  tooltip.className = "chart-tooltip muted";
  tooltip.textContent = "Pasá el cursor sobre un día para ver el valor.";

  items.forEach((d, idx) => {
    const col = Math.floor(idx / 7);
    const row = idx % 7;
    const val = Math.max(0, Number(d.value) || 0);
    const level = val === 0 ? 0 : Math.min(4, Math.ceil((val / maxVal) * 4));
    const rect = svgEl(doc, "rect", {
      x: padL + col * (cellSize + gap),
      y: padT + row * (cellSize + gap),
      width: cellSize,
      height: cellSize,
      rx: 2,
      fill: palette[level],
      class: "heatmap-cell",
    });
    const tipText = `${d.date}: ${val}${spec.unit ? ` ${spec.unit}` : ""}${d.label ? ` (${d.label})` : ""}`;
    const titleNode = svgEl(doc, "title", {});
    titleNode.textContent = tipText;
    rect.appendChild(titleNode);
    rect.addEventListener("mouseenter", () => {
      tooltip.textContent = tipText;
    });
    svg.appendChild(rect);
  });

  card.append(svg, tooltip);
  return card;
}

/**
 * Fase 6 #270: Declarative Funnel SVG chart showing stage volume & conversion ratios.
 */
export function renderFunnelChart(
  doc: Document,
  spec: {
    title?: string;
    unit?: string;
    data: Array<{ label: string; value: number; color?: string }>;
  }
): HTMLElement {
  const card = doc.createElement("div");
  card.className = "chart-card funnel-chart-card";
  if (spec.title) {
    const h = doc.createElement("h4");
    h.className = "chart-title";
    h.textContent = spec.title;
    card.appendChild(h);
  }
  const stages = Array.isArray(spec.data) ? spec.data : [];
  if (stages.length === 0) {
    const empty = doc.createElement("p");
    empty.className = "muted";
    empty.textContent = "Sin etapas para el gráfico de embudo.";
    card.appendChild(empty);
    return card;
  }

  const maxVal = Math.max(1, ...stages.map((s) => Math.max(0, Number(s.value) || 0)));
  const width = 460;
  const stageH = 34;
  const gap = 6;
  const height = stages.length * (stageH + gap) + 16;

  const svg = svgEl(doc, "svg", {
    viewBox: `0 0 ${width} ${height}`,
    class: "chart-svg funnel-svg",
    role: "img",
    "aria-label": spec.title ?? "Gráfico de embudo",
  });

  const cx = width / 2;
  const maxBarW = width - 40;
  stages.forEach((st, idx) => {
    const val = Math.max(0, Number(st.value) || 0);
    const nextVal = idx + 1 < stages.length ? Math.max(0, Number(stages[idx + 1].value) || 0) : val * 0.85;
    const topW = Math.max(64, (val / maxVal) * maxBarW);
    const botW = Math.max(54, (nextVal / maxVal) * maxBarW);
    const y = 8 + idx * (stageH + gap);
    const pts = `${cx - topW / 2},${y} ${cx + topW / 2},${y} ${cx + botW / 2},${y + stageH} ${cx - botW / 2},${y + stageH}`;
    const poly = svgEl(doc, "polygon", {
      points: pts,
      fill: st.color ?? CHART_PALETTE[idx % CHART_PALETTE.length],
      opacity: "0.9",
      class: "funnel-stage",
    });
    const pct = Math.round((val / maxVal) * 100);
    const lbl = svgEl(doc, "text", {
      x: cx,
      y: y + stageH / 2 + 4,
      "text-anchor": "middle",
      fill: "#ffffff",
      "font-size": "11",
      "font-weight": "600",
    });
    lbl.textContent = `${st.label}: ${val}${spec.unit ? ` ${spec.unit}` : ""} (${pct}%)`;
    svg.append(poly, lbl);
  });

  card.appendChild(svg);
  return card;
}

/**
 * Fase 6 #270: Declarative Semi-Circular Gauge SVG chart for target progress.
 */
export function renderGaugeChart(
  doc: Document,
  spec: {
    title?: string;
    value: number;
    min?: number;
    max?: number;
    unit?: string;
    subtitle?: string;
  }
): HTMLElement {
  const card = doc.createElement("div");
  card.className = "chart-card gauge-chart-card";
  if (spec.title) {
    const h = doc.createElement("h4");
    h.className = "chart-title";
    h.textContent = spec.title;
    card.appendChild(h);
  }
  const min = Number.isFinite(Number(spec.min)) ? Number(spec.min) : 0;
  const max = Number.isFinite(Number(spec.max)) && Number(spec.max) > min ? Number(spec.max) : 100;
  const val = Number.isFinite(Number(spec.value)) ? Number(spec.value) : min;
  const ratio = Math.max(0, Math.min(1, (val - min) / (max - min)));

  const width = 260;
  const height = 150;
  const cx = 130;
  const cy = 122;
  const r = 88;
  const semiLen = Math.PI * r;
  const color = ratio >= 0.75 ? "#2d6a4f" : ratio >= 0.4 ? "#d97706" : "#dc2626";

  const svg = svgEl(doc, "svg", {
    viewBox: `0 0 ${width} ${height}`,
    class: "chart-svg gauge-svg",
    role: "img",
    "aria-label": `${spec.title ?? "Medidor"}: ${val}${spec.unit ?? ""} de ${max}${spec.unit ?? ""}`,
  });

  const arcPath = `M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`;
  svg.appendChild(
    svgEl(doc, "path", {
      d: arcPath,
      fill: "none",
      stroke: "#e2e8f0",
      "stroke-width": "18",
      "stroke-linecap": "round",
    })
  );
  svg.appendChild(
    svgEl(doc, "path", {
      d: arcPath,
      fill: "none",
      stroke: color,
      "stroke-width": "18",
      "stroke-linecap": "round",
      "stroke-dasharray": `${(semiLen * ratio).toFixed(1)} ${semiLen.toFixed(1)}`,
      class: "gauge-arc-fill",
    })
  );

  const valText = svgEl(doc, "text", {
    x: cx,
    y: cy - 16,
    "text-anchor": "middle",
    "font-size": "24",
    "font-weight": "700",
    class: "gauge-value-label",
  });
  valText.textContent = `${val}${spec.unit ?? ""}`;
  svg.appendChild(valText);

  const subText = svgEl(doc, "text", {
    x: cx,
    y: cy + 4,
    "text-anchor": "middle",
    "font-size": "11",
    class: "chart-axis-label",
  });
  subText.textContent = spec.subtitle ?? `${Math.round(ratio * 100)}% (${min}–${max})`;
  svg.appendChild(subText);

  card.appendChild(svg);
  return card;
}

/**
 * Renders any visualization block (`cards`, `key_value`, `chart`, `calendar_heatmap`, `funnel`,
 * `gauge`, `progress_list`, `timeline`, `markdown`, `table`, `diff`, or composite `dashboard`).
 */
export function renderVisualizationBlock(
  doc: Document,
  block: any,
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
      section.appendChild(renderKpiCards(doc, block.items ?? []));
      break;
    case "key_value":
      section.appendChild(renderKeyValue(doc, block.items ?? []));
      break;
    case "chart":
      section.appendChild(renderChart(doc, block));
      break;
    case "calendar_heatmap":
      section.appendChild(renderCalendarHeatmap(doc, block));
      break;
    case "funnel":
      section.appendChild(renderFunnelChart(doc, block));
      break;
    case "gauge":
      section.appendChild(renderGaugeChart(doc, block));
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
        const text = buildDashboardTextSummary(block);
        await copyTextSafe(text, tableOpts?.onCopy);
        btnCopySummary.textContent = "Resumen copiado ✓";
        setTimeout(() => {
          btnCopySummary.textContent = "Copiar resumen";
        }, 1500);
      });
      dashTools.appendChild(btnCopySummary);
      section.appendChild(dashTools);

      const grid = doc.createElement("div");
      const rawBlocks: any[] = block.blocks ?? [];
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

// ===== Fase 10 #461 & #462: Declarative Kanban Board & Monthly Calendar Views =====

export interface KanbanCardItem {
  id: string;
  title: string;
  column: string;
  subtitle?: string;
  badge?: string;
}

export interface KanbanBoardSpec {
  title?: string;
  columns: Array<{ id: string; title: string }>;
  cards: KanbanCardItem[];
}

export function renderKanbanBoard(
  doc: Document,
  spec: KanbanBoardSpec,
  onMoveCard?: (cardId: string, toColumn: string) => void | Promise<void>
): HTMLElement {
  const board = doc.createElement("section");
  board.className = "kanban-board";
  board.setAttribute("aria-label", spec.title ?? "Tablero Kanban");

  const cards = spec.cards.map((c) => ({ ...c }));
  let draggedCardId: string | null = null;

  const draw = () => {
    board.replaceChildren();
    const cols = spec.columns;
    cols.forEach((col, colIdx) => {
      const colEl = doc.createElement("div");
      colEl.className = "kanban-column";
      colEl.dataset.columnId = col.id;
      colEl.addEventListener("dragover", (ev) => {
        ev.preventDefault();
        colEl.classList.add("is-drag-over");
      });
      colEl.addEventListener("dragleave", () => colEl.classList.remove("is-drag-over"));
      colEl.addEventListener("drop", (ev) => {
        ev.preventDefault();
        colEl.classList.remove("is-drag-over");
        if (!draggedCardId) return;
        const card = cards.find((c) => c.id === draggedCardId);
        if (card && card.column !== col.id) {
          card.column = col.id;
          void onMoveCard?.(card.id, col.id);
          draw();
        }
        draggedCardId = null;
      });

      const colCards = cards.filter((c) => c.column === col.id);
      const hdr = doc.createElement("header");
      hdr.className = "kanban-column-head";
      const h = doc.createElement("strong");
      h.textContent = col.title;
      const cnt = doc.createElement("span");
      cnt.className = "badge";
      cnt.textContent = String(colCards.length);
      hdr.append(h, cnt);

      const list = doc.createElement("div");
      list.className = "kanban-card-list";
      for (const item of colCards) {
        const cardEl = doc.createElement("article");
        cardEl.className = "kanban-card";
        cardEl.draggable = true;
        cardEl.tabIndex = 0;
        cardEl.dataset.cardId = item.id;
        cardEl.addEventListener("dragstart", () => {
          draggedCardId = item.id;
        });

        const t = doc.createElement("div");
        t.className = "kanban-card-title";
        t.textContent = item.title;
        cardEl.appendChild(t);

        if (item.subtitle) {
          const sub = doc.createElement("p");
          sub.className = "muted";
          sub.textContent = item.subtitle;
          cardEl.appendChild(sub);
        }

        const moveRow = doc.createElement("div");
        moveRow.className = "inline-actions kanban-card-actions";
        if (item.badge) {
          const bdg = doc.createElement("span");
          bdg.className = "badge";
          bdg.textContent = item.badge;
          moveRow.appendChild(bdg);
        }
        if (colIdx > 0) {
          const btnL = doc.createElement("button");
          btnL.type = "button";
          btnL.className = "btn btn-sm btn-ghost kanban-move-left";
          btnL.textContent = "←";
          btnL.setAttribute("aria-label", `Mover ${item.title} a ${cols[colIdx - 1].title}`);
          btnL.addEventListener("click", () => {
            item.column = cols[colIdx - 1].id;
            void onMoveCard?.(item.id, item.column);
            draw();
          });
          moveRow.appendChild(btnL);
        }
        if (colIdx + 1 < cols.length) {
          const btnR = doc.createElement("button");
          btnR.type = "button";
          btnR.className = "btn btn-sm btn-ghost kanban-move-right";
          btnR.textContent = "→";
          btnR.setAttribute("aria-label", `Mover ${item.title} a ${cols[colIdx + 1].title}`);
          btnR.addEventListener("click", () => {
            item.column = cols[colIdx + 1].id;
            void onMoveCard?.(item.id, item.column);
            draw();
          });
          moveRow.appendChild(btnR);
        }
        cardEl.appendChild(moveRow);
        list.appendChild(cardEl);
      }

      colEl.append(hdr, list);
      board.appendChild(colEl);
    });
  };

  draw();
  return board;
}

export interface CalendarEventItem {
  id?: string;
  date: string; // YYYY-MM-DD
  title: string;
  detail?: string;
  tone?: "info" | "warning" | "danger" | "success";
}

export interface CalendarViewSpec {
  title?: string;
  year?: number;
  month?: number; // 1..=12
  events: CalendarEventItem[];
}

export function renderCalendarView(
  doc: Document,
  spec: CalendarViewSpec,
  onSelectEvent?: (ev: CalendarEventItem) => void
): HTMLElement {
  const now = new Date();
  let curYear = spec.year ?? now.getFullYear();
  let curMonth = (spec.month ?? now.getMonth() + 1) - 1; // 0-indexed

  const wrap = doc.createElement("section");
  wrap.className = "calendar-view stack";
  wrap.setAttribute("aria-label", spec.title ?? "Calendario mensual");

  const header = doc.createElement("div");
  header.className = "inline-actions calendar-header";
  const btnPrev = doc.createElement("button");
  btnPrev.type = "button";
  btnPrev.className = "btn btn-sm";
  btnPrev.textContent = "‹ Mes anterior";
  const monthLabel = doc.createElement("strong");
  monthLabel.className = "calendar-month-label";
  const btnNext = doc.createElement("button");
  btnNext.type = "button";
  btnNext.className = "btn btn-sm";
  btnNext.textContent = "Mes siguiente ›";
  header.append(btnPrev, monthLabel, btnNext);

  const grid = doc.createElement("div");
  grid.className = "calendar-grid";
  grid.setAttribute("role", "grid");

  const detailBox = doc.createElement("div");
  detailBox.className = "inspect-box calendar-detail-box";
  detailBox.hidden = true;

  const draw = () => {
    grid.replaceChildren();
    const firstDay = new Date(curYear, curMonth, 1);
    const daysInMonth = new Date(curYear, curMonth + 1, 0).getDate();
    monthLabel.textContent = new Intl.DateTimeFormat("es-AR", {
      month: "long",
      year: "numeric",
    }).format(firstDay);

    for (const wd of ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"]) {
      const h = doc.createElement("div");
      h.className = "calendar-weekday muted";
      h.textContent = wd;
      grid.appendChild(h);
    }

    const startOffset = (firstDay.getDay() + 6) % 7; // Monday = 0
    for (let i = 0; i < startOffset; i += 1) {
      const pad = doc.createElement("div");
      pad.className = "calendar-cell is-empty";
      grid.appendChild(pad);
    }

    const ymPrefix = `${curYear}-${String(curMonth + 1).padStart(2, "0")}-`;
    for (let d = 1; d <= daysInMonth; d += 1) {
      const iso = `${ymPrefix}${String(d).padStart(2, "0")}`;
      const cell = doc.createElement("div");
      cell.className = "calendar-cell";
      const num = doc.createElement("span");
      num.className = "calendar-day-num";
      num.textContent = String(d);
      cell.appendChild(num);

      const dayEvents = (spec.events ?? []).filter((e) => e.date === iso);
      for (const ev of dayEvents) {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = `calendar-event-pill tone-${ev.tone ?? "info"}`;
        btn.textContent = ev.title;
        btn.addEventListener("click", () => {
          detailBox.replaceChildren();
          const st = doc.createElement("strong");
          st.textContent = `${ev.date} — ${ev.title}`;
          const p = doc.createElement("p");
          p.className = "muted";
          p.textContent = ev.detail || "Sin detalle adicional.";
          detailBox.append(st, p);
          detailBox.hidden = false;
          onSelectEvent?.(ev);
        });
        cell.appendChild(btn);
      }
      grid.appendChild(cell);
    }
  };

  btnPrev.addEventListener("click", () => {
    curMonth -= 1;
    if (curMonth < 0) {
      curMonth = 11;
      curYear -= 1;
    }
    draw();
  });
  btnNext.addEventListener("click", () => {
    curMonth += 1;
    if (curMonth > 11) {
      curMonth = 0;
      curYear += 1;
    }
    draw();
  });

  draw();
  wrap.append(header, grid, detailBox);
  return wrap;
}
