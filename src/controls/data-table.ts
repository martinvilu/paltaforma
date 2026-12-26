/**
 * Accessible Sortable, Filterable & Editable Data Table Control (TCB).
 *
 * Extracted from `visualization.ts` to keep SVG chart rendering decoupled from
 * tabular grid state, pagination, grouping, CSV export, inline editing, and row comparison.
 */

import { renderKeyValue, type KeyValueItem } from "./viz-widgets";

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

export async function copyTextSafe(text: string, customCopy?: (t: string) => void | Promise<void>) {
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
  let filterInputRef: HTMLInputElement | null = null;
  const colFilterResetters = new Map<number, () => void>();
  const activeFiltersBar = doc.createElement("div");
  activeFiltersBar.className = "table-active-filters-bar";
  activeFiltersBar.hidden = true;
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

    // Fase 11 #515 (H1 / H6): Active filter chips bar with individual removal & "Mostrando X de Y" counter
    const hasGlobal = globalSearchText.trim().length > 0;
    const hasColFilters = colFilterState.size > 0;
    activeFiltersBar.replaceChildren();
    if (!hasGlobal && !hasColFilters) {
      activeFiltersBar.hidden = true;
    } else {
      activeFiltersBar.hidden = false;
      const counter = doc.createElement("span");
      counter.className = "muted table-filter-counter";
      counter.textContent = `Mostrando ${matchedIndices.length} de ${rows.length} fila(s):`;
      activeFiltersBar.appendChild(counter);

      const makeChip = (labelTxt: string, onRemove: () => void) => {
        const chip = doc.createElement("span");
        chip.className = "filter-chip";
        chip.tabIndex = 0;
        const txt = doc.createElement("span");
        txt.textContent = labelTxt;
        const rmBtn = doc.createElement("button");
        rmBtn.type = "button";
        rmBtn.textContent = "×";
        rmBtn.setAttribute("aria-label", `Quitar filtro ${labelTxt}`);
        rmBtn.addEventListener("click", onRemove);
        chip.addEventListener("keydown", (ev: KeyboardEvent) => {
          if (ev.key === "Backspace" || ev.key === "Delete") {
            ev.preventDefault();
            onRemove();
          }
        });
        chip.append(txt, rmBtn);
        return chip;
      };

      if (hasGlobal) {
        activeFiltersBar.appendChild(
          makeChip(`Búsqueda: «${globalSearchText.trim()}»`, () => {
            globalSearchText = "";
            if (filterInputRef) filterInputRef.value = "";
            applyAllFilters();
          })
        );
      }

      for (const [cIdx, fVal] of colFilterState.entries()) {
        const cLabel = colDefs[cIdx]?.label ?? `Col ${cIdx + 1}`;
        const desc = fVal.exact
          ? `${cLabel}: ${fVal.exact}`
          : `${cLabel}: ${fVal.min || "…"} a ${fVal.max || "…"}`;
        activeFiltersBar.appendChild(
          makeChip(desc, () => {
            colFilterState.delete(cIdx);
            colFilterResetters.get(cIdx)?.();
            applyAllFilters();
          })
        );
      }

      const btnClearAll = doc.createElement("button");
      btnClearAll.type = "button";
      btnClearAll.className = "btn btn-sm btn-ghost table-clear-all-filters";
      btnClearAll.textContent = "Limpiar filtros";
      btnClearAll.addEventListener("click", () => {
        globalSearchText = "";
        if (filterInputRef) filterInputRef.value = "";
        colFilterState.clear();
        for (const fn of colFilterResetters.values()) fn();
        applyAllFilters();
      });
      activeFiltersBar.appendChild(btnClearAll);
    }
  };

  if (opts?.searchable !== false && rows.length > 0) {
    // Fase 1 #13: Filter input with quick clear button (×) and Escape shortcut
    const searchWrap = doc.createElement("div");
    searchWrap.className = "table-search-wrap";

    const filterInput = doc.createElement("input");
    filterInput.type = "search";
    filterInputRef = filterInput;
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
        colFilterResetters.set(cIdx, () => {
          minIn.value = "";
          maxIn.value = "";
        });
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
        colFilterResetters.set(cIdx, () => {
          sel.value = "";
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
  wrapper.appendChild(activeFiltersBar);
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

    const rowActs = opts?.rowActions ?? [];
    const buildRowActionButton = (act: RowActionSpec, inMenu = false): HTMLButtonElement => {
      const b = doc.createElement("button");
      b.type = "button";
      b.className = inMenu
        ? act.tone === "danger"
          ? "context-menu-item btn-danger"
          : "context-menu-item"
        : act.tone === "danger"
          ? "btn btn-sm btn-danger"
          : act.tone === "primary"
            ? "btn btn-sm btn-primary"
            : "btn btn-sm";
      if (inMenu) b.setAttribute("role", "menuitem");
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
      return b;
    };

    // Fase 12 #562 (Hick's Law / H8): Accessible `⋯` overflow menu when a row declares > 2 actions
    if (rowActs.length > 2) {
      actTd.appendChild(buildRowActionButton(rowActs[0], false));
      const overflowWrap = doc.createElement("span");
      overflowWrap.className = "row-overflow-wrap";
      const overflowBtn = doc.createElement("button");
      overflowBtn.type = "button";
      overflowBtn.className = "btn btn-sm row-overflow-btn";
      overflowBtn.textContent = "⋯";
      overflowBtn.setAttribute("aria-label", `Más acciones para fila ${rowIdx + 1}`);
      overflowBtn.setAttribute("aria-haspopup", "menu");
      overflowBtn.setAttribute("aria-expanded", "false");
      const menu = doc.createElement("div");
      menu.className = "context-menu row-overflow-menu";
      menu.setAttribute("role", "menu");
      menu.hidden = true;
      const menuButtons = rowActs.slice(1).map((a) => buildRowActionButton(a, true));
      menuButtons.forEach((mb, mIdx) => {
        mb.addEventListener("keydown", (ev: KeyboardEvent) => {
          if (ev.key === "ArrowDown") {
            ev.preventDefault();
            menuButtons[(mIdx + 1) % menuButtons.length]?.focus();
          } else if (ev.key === "ArrowUp") {
            ev.preventDefault();
            menuButtons[(mIdx - 1 + menuButtons.length) % menuButtons.length]?.focus();
          } else if (ev.key === "Escape") {
            ev.preventDefault();
            menu.hidden = true;
            overflowBtn.setAttribute("aria-expanded", "false");
            overflowBtn.focus();
          }
        });
        menu.appendChild(mb);
      });
      overflowBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const nextOpen = menu.hidden;
        menu.hidden = !nextOpen;
        overflowBtn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
        if (nextOpen) menuButtons[0]?.focus();
      });
      overflowWrap.append(overflowBtn, menu);
      actTd.appendChild(overflowWrap);
    } else {
      for (const act of rowActs) {
        actTd.appendChild(buildRowActionButton(act, false));
      }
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
    const movableTbody = tbody as HTMLTableSectionElement & {
      moveBefore?: (node: Node, child: Node | null) => void;
    };
    for (const item of keyed) {
      if (typeof movableTbody.moveBefore === "function") {
        movableTbody.moveBefore(item.rec.tr, null);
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
    btn.setAttribute("aria-description", "Ordenable · Alt+←/→ para ajustar ancho");
    btn.textContent = col.label;
    btn.addEventListener("click", () => sortBy(btn));
    // Fase 12 #563 (WCAG 2.2 SC 2.5.7): Keyboard column width resizing (`Alt+ArrowLeft` / `Alt+ArrowRight`) with persistence
    const persistColWidths = () => {
      if (!colWidthsKey) return;
      try {
        globalThis.localStorage?.setItem(colWidthsKey, JSON.stringify(savedWidths));
      } catch {
        // ignore storage errors
      }
    };
    btn.addEventListener("keydown", (ev: KeyboardEvent) => {
      if (!ev.altKey || (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight")) return;
      ev.preventDefault();
      const curW =
        parseInt(th.style.width, 10) ||
        Math.round(th.getBoundingClientRect().width) ||
        140;
      const nextW = Math.max(56, Math.min(640, curW + (ev.key === "ArrowRight" ? 24 : -24)));
      th.style.width = `${nextW}px`;
      savedWidths[String(idx)] = nextW;
      persistColWidths();
      status.textContent = `Ancho de columna ${col.label}: ${nextW} px`;
    });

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


