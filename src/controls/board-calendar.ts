/**
 * Declarative Board & Calendar Views (Fase 10 #461 Kanban & #462 Monthly Calendar).
 * Extracted from `visualization.ts` to keep view renderers modular and maintainable.
 */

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
