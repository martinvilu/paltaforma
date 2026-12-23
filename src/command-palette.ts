/**
 * Quick Command Palette (`Ctrl+K` / `Cmd+K` — SPEC.md Fase 3 + QoL #11–#14).
 *
 * Enhancements:
 * - #11 Frequency ranking (most-used commands appear higher)
 * - #12 Recent command history (last 5 executed commands surfaced first when query is empty)
 * - #13 Accent-insensitive fuzzy matching via Unicode NFD normalization (`facturacion` -> `Facturación`)
 * - #14 Category prefixes: `>` actions, `@` profiles, `#` views
 */

export interface PaletteCommand {
  id: string;
  label: string;
  category: string;
  shortcut?: string;
  keywords?: string[];
  run: () => void | Promise<void>;
  runSecondary?: () => void | Promise<void>;
  secondaryHint?: string;
}

export interface PaletteUsageTracker {
  counts: Map<string, number>;
  recent: string[];
  record(id: string): void;
}

export function createPaletteUsageTracker(): PaletteUsageTracker {
  const counts = new Map<string, number>();
  const recent: string[] = [];
  return {
    counts,
    recent,
    record(id: string) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
      const idx = recent.indexOf(id);
      if (idx !== -1) recent.splice(idx, 1);
      recent.unshift(id);
      if (recent.length > 5) recent.length = 5;
    },
  };
}

/** Normalizes text to lowercase ASCII without diacritical marks (QoL #13). */
export function normalizeForSearch(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

export function filterPaletteCommands(
  commands: PaletteCommand[],
  query: string,
  tracker?: PaletteUsageTracker
): PaletteCommand[] {
  let raw = query.trim();
  let scopeFilter: "all" | "actions" | "profiles" | "views" = "all";

  // #14 Prefix filtering
  if (raw.startsWith(">")) {
    scopeFilter = "actions";
    raw = raw.slice(1).trim();
  } else if (raw.startsWith("@")) {
    scopeFilter = "profiles";
    raw = raw.slice(1).trim();
  } else if (raw.startsWith("#")) {
    scopeFilter = "views";
    raw = raw.slice(1).trim();
  }

  let pool = commands.filter((cmd) => {
    const cat = normalizeForSearch(cmd.category);
    if (scopeFilter === "profiles") return cat === "perfil";
    if (scopeFilter === "views") return cat === "vista";
    if (scopeFilter === "actions") return cat !== "app" && cat !== "perfil" && cat !== "vista";
    return true;
  });

  if (raw) {
    const terms = normalizeForSearch(raw).split(/\s+/).filter(Boolean);
    pool = pool.filter((cmd) => {
      const haystack = normalizeForSearch(
        [cmd.label, cmd.category, ...(cmd.keywords ?? [])].join(" ")
      );
      return terms.every((t) => haystack.includes(t));
    });
  }

  if (!tracker) return pool;

  // #11 Frequency ranking & #12 Recent commands surfaced first when query is empty
  return [...pool].sort((a, b) => {
    if (!raw) {
      const ra = tracker.recent.indexOf(a.id);
      const rb = tracker.recent.indexOf(b.id);
      if (ra !== -1 || rb !== -1) {
        if (ra === -1) return 1;
        if (rb === -1) return -1;
        return ra - rb;
      }
    }
    const fa = tracker.counts.get(a.id) ?? 0;
    const fb = tracker.counts.get(b.id) ?? 0;
    return fb - fa;
  });
}

export function bindCommandPalette(
  doc: Document,
  dialog: HTMLDialogElement,
  input: HTMLInputElement,
  listEl: HTMLElement,
  getCommands: () => PaletteCommand[],
  tracker: PaletteUsageTracker = createPaletteUsageTracker()
) {
  let filtered: PaletteCommand[] = [];
  let selectedIdx = 0;

  function render() {
    filtered = filterPaletteCommands(getCommands(), input.value, tracker);
    if (selectedIdx >= filtered.length) {
      selectedIdx = Math.max(0, filtered.length - 1);
    }
    listEl.replaceChildren();

    if (filtered.length === 0) {
      const li = doc.createElement("li");
      li.className = "palette-empty muted";
      li.textContent = "No encontramos resultados para tu búsqueda.";
      listEl.appendChild(li);
      return;
    }

    filtered.forEach((cmd, idx) => {
      const li = doc.createElement("li");
      li.className = idx === selectedIdx ? "palette-item is-selected" : "palette-item";
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", idx === selectedIdx ? "true" : "false");

      const lbl = doc.createElement("span");
      lbl.className = "palette-label";
      lbl.textContent = cmd.label;

      const right = doc.createElement("span");
      right.className = "palette-right";

      const cat = doc.createElement("span");
      cat.className = "badge";
      const isRecent = !input.value.trim() && tracker.recent.includes(cmd.id);
      cat.textContent = isRecent ? `Reciente · ${cmd.category}` : cmd.category;
      right.appendChild(cat);

      // Fase 1 #6: Render keyboard shortcut chip on right side
      if (cmd.shortcut) {
        const kbd = doc.createElement("kbd");
        kbd.className = "palette-kbd";
        kbd.textContent = cmd.shortcut;
        right.appendChild(kbd);
      }

      // Fase 1 #7: Secondary action hint when Shift+Enter is available
      if (cmd.runSecondary && idx === selectedIdx) {
        const sec = doc.createElement("span");
        sec.className = "palette-sec-hint";
        sec.textContent = cmd.secondaryHint ?? "Shift+Enter: secundaria";
        right.appendChild(sec);
      }

      li.append(lbl, right);
      li.addEventListener("mouseenter", () => {
        selectedIdx = idx;
        render();
      });
      li.addEventListener("click", (ev) => {
        void executeIndex(idx, ev.shiftKey);
      });
      listEl.appendChild(li);
    });
  }

  async function executeIndex(idx: number, secondary = false) {
    const cmd = filtered[idx];
    if (!cmd) return;
    tracker.record(cmd.id);
    dialog.close();
    if (secondary && cmd.runSecondary) {
      await cmd.runSecondary();
    } else {
      await cmd.run();
    }
  }

  function open() {
    input.value = "";
    selectedIdx = 0;
    render();
    if (!dialog.open) {
      dialog.showModal();
    }
    input.focus();
  }

  input.addEventListener("input", () => {
    selectedIdx = 0;
    render();
  });

  input.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filtered.length > 0) {
        selectedIdx = (selectedIdx + 1) % filtered.length;
        render();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filtered.length > 0) {
        selectedIdx = (selectedIdx - 1 + filtered.length) % filtered.length;
        render();
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      void executeIndex(selectedIdx, e.shiftKey);
    }
  });

  return { open, render, tracker };
}
