/**
 * Bounded in-memory message/event history for the host shell (TCB).
 * All DOM rendering strictly uses `textContent` (never `innerHTML`).
 */

export type MessageLevel = "info" | "success" | "warning" | "error";

export interface HistoryEntry {
  id: number;
  timestamp: string;
  level: MessageLevel;
  source: string;
  message: string;
}

export const MAX_HISTORY_ENTRIES = 200;

export function createMessageHistory(maxEntries: number = MAX_HISTORY_ENTRIES) {
  let seq = 0;
  let entries: HistoryEntry[] = [];

  function add(level: string, message: string, source: string = "paltaforma"): HistoryEntry {
    const normalized: MessageLevel =
      level === "success" || level === "warning" || level === "error" ? level : "info";
    seq += 1;
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    const ss = String(now.getSeconds()).padStart(2, "0");

    const entry: HistoryEntry = {
      id: seq,
      timestamp: `${hh}:${mm}:${ss}`,
      level: normalized,
      source,
      message,
    };

    entries.unshift(entry);
    if (entries.length > maxEntries) {
      entries.length = maxEntries;
    }
    return entry;
  }

  function list(): HistoryEntry[] {
    return [...entries];
  }

  function count(): number {
    return entries.length;
  }

  function clear(): void {
    entries = [];
  }

  return { add, list, count, clear };
}

export interface HistoryFilterOptions {
  query?: string;
  level?: MessageLevel | "all";
  source?: string | "all";
}

/** Fase 8 #393: Filters message history by search text, severity level, and source app. */
export function filterHistoryEntries(
  entries: HistoryEntry[],
  opts: HistoryFilterOptions
): HistoryEntry[] {
  const q = (opts.query ?? "").trim().toLowerCase();
  const lvl = opts.level && opts.level !== "all" ? opts.level : null;
  const src = opts.source && opts.source !== "all" ? opts.source : null;
  return entries.filter((item) => {
    if (lvl && item.level !== lvl) return false;
    if (src && item.source !== src) return false;
    if (q) {
      const hay = `${item.message} ${item.source} ${item.level} ${item.timestamp}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function renderHistoryList(
  doc: Document,
  container: HTMLElement,
  entries: HistoryEntry[],
  filterOpts?: HistoryFilterOptions
): void {
  const shown = filterOpts ? filterHistoryEntries(entries, filterOpts) : entries;
  container.replaceChildren();
  if (shown.length === 0) {
    const empty = doc.createElement("p");
    empty.className = "muted";
    empty.textContent =
      entries.length === 0
        ? "Todavía no hay mensajes registrados en esta sesión."
        : "Ningún mensaje coincide con los filtros aplicados.";
    container.appendChild(empty);
    return;
  }

  const ul = doc.createElement("ul");
  ul.className = "history-list";

  for (const item of shown) {
    const li = doc.createElement("li");
    li.className = `history-item history-${item.level}`;

    const meta = doc.createElement("div");
    meta.className = "history-meta";

    const time = doc.createElement("span");
    time.className = "history-time";
    time.textContent = item.timestamp;

    const src = doc.createElement("span");
    src.className = "badge";
    src.textContent = item.source;

    const lvl = doc.createElement("span");
    lvl.className = `history-level level-${item.level}`;
    lvl.textContent = item.level;

    meta.append(time, src, lvl);

    const msg = doc.createElement("p");
    msg.className = "history-msg";
    msg.textContent = item.message;

    li.append(meta, msg);
    ul.appendChild(li);
  }

  container.appendChild(ul);
}
