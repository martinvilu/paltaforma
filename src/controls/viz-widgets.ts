/**
 * Secondary Visualization Widgets (diff viewer, calendar heatmap, funnel, gauge, dashboard summary).
 * Extracted from `visualization.ts` to reduce module size while preserving all public exports.
 */

const SVG_NS = "http://www.w3.org/2000/svg";
const CHART_PALETTE = [
  "#0072B2",
  "#E69F00",
  "#009E73",
  "#CC79A7",
  "#56B4E9",
  "#D55E00",
  "#004D40",
  "#332288",
];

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

export interface DashboardSummaryChild {
  type?: string;
  title?: string;
  items?: Array<{ label: string; value?: unknown; delta?: string }>;
  columns?: Array<string | { label: string }>;
  rows?: Array<Array<unknown>>;
  data?: Array<{ label: string; value: number }>;
  unit?: string;
}

export interface DashboardSummaryBlock {
  title?: string;
  blocks?: Array<DashboardSummaryChild | null | undefined>;
}

/**
 * Fase 5 #220: Generates a clean plain-text executive summary of a dashboard block.
 */
export function buildDashboardTextSummary(block: DashboardSummaryBlock | null | undefined): string {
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
      const cols = (child.columns ?? []).map((c) => (typeof c === "string" ? c : c.label));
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
