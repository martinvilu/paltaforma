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

import { renderSafeMarkdown } from "./text-editor";

const SVG_NS = "http://www.w3.org/2000/svg";
const CHART_PALETTE = ["#2d6a4f", "#40916c", "#2b6cb0", "#d97706", "#b42318", "#7c3aed"];

export interface KpiCardItem {
  label: string;
  value: string | number;
  delta?: string;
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
    if (item.delta) {
      const delta = doc.createElement("span");
      delta.className = "kpi-delta";
      delta.textContent = String(item.delta);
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
  data: ChartDatum[];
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

export function renderChart(doc: Document, spec: ChartSpec): HTMLElement {
  const card = doc.createElement("figure");
  card.className = "chart-card";

  if (spec.title) {
    const cap = doc.createElement("figcaption");
    cap.className = "chart-title";
    cap.textContent = spec.title;
    card.appendChild(cap);
  }

  const data = (spec.data ?? []).filter((d) => Number.isFinite(Number(d.value)));
  if (data.length === 0) {
    const empty = doc.createElement("p");
    empty.className = "muted";
    empty.textContent = "Sin datos para graficar.";
    card.appendChild(empty);
    return card;
  }

  const unit = spec.unit ? ` ${spec.unit}` : "";

  if (spec.chart_type === "bar-horizontal") {
    const max = Math.max(...data.map((d) => Math.max(0, d.value)), 1);
    const list = doc.createElement("div");
    list.className = "hbar-list";

    data.forEach((d, idx) => {
      const row = doc.createElement("div");
      row.className = "hbar-row";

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
    card.appendChild(list);
    return card;
  }

  if (spec.chart_type === "donut") {
    const total = data.reduce((acc, d) => acc + Math.max(0, d.value), 0) || 1;
    const layout = doc.createElement("div");
    layout.className = "donut-layout";

    const svg = svgEl(doc, "svg", {
      viewBox: "0 0 180 180",
      width: 180,
      height: 180,
      role: "img",
      "aria-label": spec.title ?? "Gráfico de anillo",
    });

    const cx = 90;
    const cy = 90;
    const r = 64;
    const circumference = 2 * Math.PI * r;
    let offset = 0;

    data.forEach((d, idx) => {
      const ratio = Math.max(0, d.value) / total;
      const dash = ratio * circumference;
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
      const title = svgEl(doc, "title");
      title.textContent = `${d.label}: ${d.value}${unit} (${Math.round(ratio * 100)}%)`;
      seg.appendChild(title);
      svg.appendChild(seg);
      offset += dash;
    });

    const centerText = svgEl(doc, "text", {
      x: cx,
      y: cy + 5,
      "text-anchor": "middle",
      class: "chart-center-text",
    });
    centerText.textContent = `${Math.round(total)}${unit}`;
    svg.appendChild(centerText);

    const legend = doc.createElement("ul");
    legend.className = "chart-legend";
    data.forEach((d, idx) => {
      const li = doc.createElement("li");
      const dot = doc.createElement("span");
      dot.className = "legend-dot";
      dot.style.backgroundColor = d.color ?? CHART_PALETTE[idx % CHART_PALETTE.length];
      const pct = Math.round((Math.max(0, d.value) / total) * 100);
      li.append(dot, doc.createTextNode(`${d.label}: ${d.value}${unit} (${pct}%)`));
      legend.appendChild(li);
    });

    layout.append(svg, legend);
    card.appendChild(layout);
    return card;
  }

  // Vertical bar or line SVG chart
  const width = 520;
  const height = 220;
  const padL = 44;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const maxVal = Math.max(...data.map((d) => Math.max(0, d.value)), 1);

  const svg = svgEl(doc, "svg", {
    viewBox: `0 0 ${width} ${height}`,
    class: "chart-svg",
    role: "img",
    "aria-label": spec.title ?? "Gráfico de datos",
  });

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
    const points = data.map((d, idx) => {
      const x =
        data.length === 1
          ? padL + plotW / 2
          : padL + (plotW * idx) / (data.length - 1);
      const y = padT + plotH - (Math.max(0, d.value) / maxVal) * plotH;
      return { x, y, d };
    });

    const polyline = svgEl(doc, "polyline", {
      fill: "none",
      stroke: CHART_PALETTE[0],
      "stroke-width": 2.5,
      points: points.map((p) => `${p.x},${p.y}`).join(" "),
    });
    svg.appendChild(polyline);

    for (const p of points) {
      const dot = svgEl(doc, "circle", {
        cx: p.x,
        cy: p.y,
        r: 4.5,
        fill: p.d.color ?? CHART_PALETTE[0],
      });
      const t = svgEl(doc, "title");
      t.textContent = `${p.d.label}: ${p.d.value}${unit}`;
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
  } else {
    // Vertical bar chart
    const slotW = plotW / data.length;
    const barW = Math.max(12, Math.min(48, slotW * 0.62));
    data.forEach((d, idx) => {
      const barH = (Math.max(0, d.value) / maxVal) * plotH;
      const x = padL + idx * slotW + (slotW - barW) / 2;
      const y = padT + plotH - barH;

      const rect = svgEl(doc, "rect", {
        x,
        y,
        width: barW,
        height: Math.max(1, barH),
        rx: 3,
        fill: d.color ?? CHART_PALETTE[idx % CHART_PALETTE.length],
      });
      const t = svgEl(doc, "title");
      t.textContent = `${d.label}: ${d.value}${unit}`;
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

  card.appendChild(svg);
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

/**
 * Accessible sortable + searchable data table per modern-web-guidance:
 * - `<button type="button">` inside `<th scope="col">`
 * - `aria-sort` only on active column
 * - `Intl.Collator` for text, numeric comparison for numbers
 * - Reorders existing `<tr>` DOM elements in `<tbody>`
 */
export function renderSortableTable(
  doc: Document,
  captionText: string,
  columns: string[],
  rows: unknown[][],
  opts?: { searchable?: boolean }
): HTMLElement {
  const wrapper = doc.createElement("div");

  const status = doc.createElement("div");
  status.setAttribute("role", "status");
  status.className = "sr-only";
  wrapper.appendChild(status);

  if (opts?.searchable !== false && rows.length > 0) {
    const filterInput = doc.createElement("input");
    filterInput.type = "search";
    filterInput.className = "search-input table-filter";
    filterInput.placeholder = "Filtrar filas...";
    filterInput.setAttribute("aria-label", `Filtrar ${captionText}`);
    filterInput.addEventListener("input", () => {
      const q = filterInput.value.trim().toLowerCase();
      let visible = 0;
      for (const tr of Array.from(tbody.rows)) {
        const match = !q || (tr.textContent ?? "").toLowerCase().includes(q);
        tr.hidden = !match;
        if (match) visible += 1;
      }
      status.textContent = `${visible} fila(s) visible(s)`;
    });
    wrapper.appendChild(filterInput);
  }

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
  const colTypes = columns.map((_, colIdx) => {
    const sample = rows.find((r) => r[colIdx] !== null && r[colIdx] !== undefined)?.[colIdx];
    return typeof sample === "number" ? "number" : "string";
  });

  const collator = new Intl.Collator("es-AR", { numeric: true, sensitivity: "base" });

  const tbody = doc.createElement("tbody");
  for (const row of rows) {
    const tr = doc.createElement("tr");
    for (let i = 0; i < columns.length; i++) {
      const td = doc.createElement("td");
      const raw = row[i];
      const text = raw === null || raw === undefined ? "-" : String(raw);
      td.textContent = text;
      if (typeof raw === "number") {
        td.dataset.value = String(raw);
      }
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }

  function sortBy(button: HTMLButtonElement) {
    const th = button.closest("th");
    if (!th) return;
    const direction = th.getAttribute("aria-sort") === "ascending" ? "descending" : "ascending";
    for (const h of Array.from(headRow.cells)) {
      h.removeAttribute("aria-sort");
    }
    th.setAttribute("aria-sort", direction);

    const colIndex = th.cellIndex;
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

    status.textContent = `Ordenado por ${button.textContent?.trim()}, ${direction}, ${keyed.length} filas`;
  }

  columns.forEach((col, idx) => {
    const th = doc.createElement("th");
    th.scope = "col";
    th.dataset.type = colTypes[idx];

    const btn = doc.createElement("button");
    btn.type = "button";
    btn.setAttribute("aria-description", "Ordenable");
    btn.textContent = col;
    btn.addEventListener("click", () => sortBy(btn));

    th.appendChild(btn);
    headRow.appendChild(th);
  });

  thead.appendChild(headRow);
  table.appendChild(thead);
  table.appendChild(tbody);
  region.appendChild(table);
  wrapper.appendChild(region);

  return wrapper;
}

/**
 * Renders any visualization block (`cards`, `key_value`, `chart`, `progress_list`,
 * `timeline`, `markdown`, `table`, or composite `dashboard`).
 */
export function renderVisualizationBlock(doc: Document, block: any): HTMLElement {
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
    case "markdown":
      section.appendChild(renderSafeMarkdown(doc, String(block.content ?? "")));
      break;
    case "table":
      section.appendChild(
        renderSortableTable(doc, String(block.title ?? "Tabla"), block.columns ?? [], block.rows ?? [])
      );
      break;
    case "dashboard": {
      const grid = doc.createElement("div");
      grid.className = "dashboard-stack";
      for (const child of block.blocks ?? []) {
        grid.appendChild(renderVisualizationBlock(doc, child));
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
