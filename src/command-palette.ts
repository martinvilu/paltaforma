/**
 * Quick Command Palette (`Ctrl+K` / `Cmd+K` — SPEC.md Fase 3 + QoL #11–#14).
 *
 * Enhancements:
 * - #11 Frequency ranking (most-used commands appear higher)
 * - #12 Recent command history (last 5 executed commands surfaced first when query is empty)
 * - #13 Accent-insensitive fuzzy matching via Unicode NFD normalization (`facturacion` -> `Facturación`)
 * - #14 Category prefixes: `>` actions, `@` profiles, `#` views
 */

import { renderHighlightedFuzzyMatch } from "./fase12-a11y";

export interface PaletteCommand {
  id: string;
  label: string;
  category: string;
  subtitle?: string;
  /** Fase 8 #359: Full contextual description displayed in the palette footer when highlighted */
  description?: string;
  shortcut?: string;
  keywords?: string[];
  /** Fase 6 #257: Optional short action token supporting `> token argumento` quick execution */
  actionToken?: string;
  /** Fase 12 #557: Marks actions scoped to the currently active view/app for `Ctrl+.` contextual mode */
  contextual?: boolean;
  /** Fase 12 #559: Groups destructive actions at the bottom with inline 2nd-Enter confirmation */
  destructive?: boolean;
  run: () => void | Promise<void>;
  runWithArg?: (arg: string) => void | Promise<void>;
  runSecondary?: () => void | Promise<void>;
  secondaryHint?: string;
  /** Fase 6 #258: Optional sub-items expanded inline on `ArrowRight` (e.g. app profiles) */
  getSubCommands?: () => PaletteCommand[];
}

export interface PaletteUsageTracker {
  counts: Map<string, number>;
  recent: string[];
  record(id: string): void;
  reset(): void;
}

const PALETTE_USAGE_STORAGE_KEY = "palta_palette_usage_v1";

export function createPaletteUsageTracker(persist = false): PaletteUsageTracker {
  const counts = new Map<string, number>();
  const recent: string[] = [];

  if (persist) {
    try {
      const raw = globalThis.localStorage?.getItem(PALETTE_USAGE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.counts && typeof parsed.counts === "object") {
          for (const [k, v] of Object.entries(parsed.counts)) {
            if (typeof v === "number" && v > 0) counts.set(k, v);
          }
        }
        if (Array.isArray(parsed?.recent)) {
          for (const id of parsed.recent.slice(0, 5)) {
            if (typeof id === "string") recent.push(id);
          }
        }
      }
    } catch {
      // ignore storage errors
    }
  }

  const save = () => {
    if (!persist) return;
    try {
      globalThis.localStorage?.setItem(
        PALETTE_USAGE_STORAGE_KEY,
        JSON.stringify({
          counts: Object.fromEntries(counts.entries()),
          recent,
        })
      );
    } catch {
      // ignore storage errors
    }
  };

  return {
    counts,
    recent,
    record(id: string) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
      const idx = recent.indexOf(id);
      if (idx !== -1) recent.splice(idx, 1);
      recent.unshift(id);
      if (recent.length > 5) recent.length = 5;
      save();
    },
    // Fase 3 #108: Reset usage stats & recents
    reset() {
      counts.clear();
      recent.length = 0;
      if (persist) {
        try {
          globalThis.localStorage?.removeItem(PALETTE_USAGE_STORAGE_KEY);
        } catch {
          // ignore
        }
      }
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

/** Fase 4 #157: Extracts word initials for acronym matching (e.g. "Estudio & Facturación" -> "ef"). */
export function extractInitials(text: string): string {
  return normalizeForSearch(text)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 0)
    .map((w) => w[0])
    .join("");
}

export function matchesInitials(label: string, queryTerm: string): boolean {
  if (queryTerm.length < 2 || !/^[a-z0-9]+$/.test(queryTerm)) return false;
  const initials = extractInitials(label);
  if (!initials) return false;
  if (initials.includes(queryTerm)) return true;
  // Subsequence match on initials (e.g. "ec" matches "Estudio y Comprobantes")
  let qi = 0;
  for (let i = 0; i < initials.length && qi < queryTerm.length; i += 1) {
    if (initials[i] === queryTerm[qi]) qi += 1;
  }
  return qi === queryTerm.length;
}

/** Fase 6 #253: Iterative Levenshtein edit distance (bounded for typo-tolerant search). */
export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  if (Math.abs(a.length - b.length) > 2) return Math.abs(a.length - b.length);
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

/** Fase 6 #253: Matches a search term against haystack using substring OR Levenshtein ≤ 1 on words (≥ 4 chars). */
export function matchesFuzzyTypo(haystack: string, rawTerm: string): boolean {
  const normHay = normalizeForSearch(haystack);
  const term = normalizeForSearch(rawTerm);
  if (!term) return true;
  if (normHay.includes(term)) return true;
  if (term.length < 4) return false;
  const words = normHay.split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  for (const w of words) {
    if (levenshteinDistance(w, term) <= 1) return true;
    // Handle adjacent transposition like "facutracion" vs "facturacion" (Levenshtein 2, Damerau 1)
    if (w.length === term.length && w.length >= 5) {
      const diffs: number[] = [];
      for (let i = 0; i < w.length; i++) {
        if (w[i] !== term[i]) diffs.push(i);
      }
      if (
        diffs.length === 2 &&
        diffs[1] === diffs[0] + 1 &&
        w[diffs[0]] === term[diffs[1]] &&
        w[diffs[1]] === term[diffs[0]]
      ) {
        return true;
      }
    }
  }
  return false;
}

/** Fase 6 #257: Extracts quick-argument invocation when user types `> <cmd> <arg>`. */
export function parsePaletteQuickArg(query: string): { cmdTerm: string; arg: string } | null {
  const trimmed = query.trim();
  if (!trimmed.startsWith(">")) return null;
  const body = trimmed.slice(1).trim();
  const sp = body.indexOf(" ");
  if (sp <= 0) return null;
  const cmdTerm = normalizeForSearch(body.slice(0, sp));
  const arg = body.slice(sp + 1).trim();
  if (!cmdTerm || !arg) return null;
  return { cmdTerm, arg };
}

export function filterPaletteCommands(
  commands: PaletteCommand[],
  query: string,
  tracker?: PaletteUsageTracker
): PaletteCommand[] {
  let raw = query.trim();
  let scopeFilter: "all" | "actions" | "profiles" | "views" | "settings" | "diagnostics" = "all";

  // Fase 6 #257: If `> token argumento` matches a command with `runWithArg`, surface it first
  const quickArg = parsePaletteQuickArg(raw);
  if (quickArg) {
    const argMatches = commands.filter((cmd) => {
      if (!cmd.runWithArg) return false;
      const hay = normalizeForSearch(
        [cmd.actionToken ?? "", cmd.label, ...(cmd.keywords ?? [])].join(" ")
      );
      return hay.includes(quickArg.cmdTerm) || matchesFuzzyTypo(hay, quickArg.cmdTerm);
    });
    if (argMatches.length > 0) {
      return argMatches.map((cmd) => ({
        ...cmd,
        subtitle: `Ejecutar con argumento: «${quickArg.arg}»${cmd.subtitle ? ` · ${cmd.subtitle}` : ""}`,
        run: () => cmd.runWithArg!(quickArg.arg),
      }));
    }
  }

  // #14 + Fase 2 #56 (`?` settings/prefs) & #57 (`!` diagnostics/recovery) prefix filtering
  if (raw.startsWith(">")) {
    scopeFilter = "actions";
    raw = raw.slice(1).trim();
  } else if (raw.startsWith("@")) {
    scopeFilter = "profiles";
    raw = raw.slice(1).trim();
  } else if (raw.startsWith("#")) {
    scopeFilter = "views";
    raw = raw.slice(1).trim();
  } else if (raw.startsWith("?")) {
    scopeFilter = "settings";
    raw = raw.slice(1).trim();
  } else if (raw.startsWith("!")) {
    scopeFilter = "diagnostics";
    raw = raw.slice(1).trim();
  }

  let pool = commands.filter((cmd) => {
    const cat = normalizeForSearch(cmd.category);
    if (scopeFilter === "profiles") return cat === "perfil";
    if (scopeFilter === "views") return cat === "vista";
    if (scopeFilter === "settings") {
      return cat === "preferencias" || cat === "ajustes" || cat === "red" || cat === "host";
    }
    if (scopeFilter === "diagnostics") {
      return cat === "diagnostico" || cat === "seguridad" || cat === "dev";
    }
    if (scopeFilter === "actions") return cat !== "app" && cat !== "perfil" && cat !== "vista";
    return true;
  });

  if (raw) {
    const terms = normalizeForSearch(raw).split(/\s+/).filter(Boolean);
    pool = pool.filter((cmd) => {
      const haystack = [cmd.label, cmd.subtitle ?? "", cmd.category, ...(cmd.keywords ?? [])].join(" ");
      return terms.every(
        (t) => matchesFuzzyTypo(haystack, t) || matchesInitials(cmd.label, t)
      );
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

export const MAX_INITIAL_PALETTE_SUGGESTIONS = 5;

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
  let showAllInitial = false;
  // Fase 12 #557: Contextual view-actions-only mode (`Ctrl+.`)
  let contextualOnlyMode = false;
  // Fase 12 #559: Inline 2nd-Enter confirmation state for destructive commands
  let armedDestructiveId: string | null = null;
  // Fase 6 #258: Sub-menu drill-down state (ArrowRight expands an app's profiles; ArrowLeft returns)
  let activeSubScope: { title: string; commands: PaletteCommand[] } | null = null;
  // Fase 10 #459: Navigable search query history via Alt+ArrowUp / Alt+ArrowDown
  const queryHistory: string[] = [];
  let queryHistCursor = -1;

  // Fase 8 #356: Accessible aria-live status announcing filtered result count to screen readers
  let liveRegion = dialog.querySelector<HTMLElement>(".palette-aria-live");
  if (!liveRegion) {
    liveRegion = doc.createElement("div");
    liveRegion.className = "sr-only palette-aria-live";
    liveRegion.setAttribute("role", "status");
    liveRegion.setAttribute("aria-live", "polite");
    liveRegion.setAttribute("aria-atomic", "true");
    dialog.appendChild(liveRegion);
  }

  // Fase 8 #359: Footer preview displaying full description of the currently highlighted command
  let previewFooter = dialog.querySelector<HTMLElement>(".palette-preview-footer");
  if (!previewFooter) {
    previewFooter = doc.createElement("div");
    previewFooter.className = "palette-preview-footer muted";
    previewFooter.setAttribute("aria-live", "polite");
    dialog.appendChild(previewFooter);
  }

  // Fase 11 #506: Discoverable keyboard navigation affordances bar fixed at bottom of Ctrl+K
  let affordanceBar = dialog.querySelector<HTMLElement>(".palette-affordance-bar");
  if (!affordanceBar) {
    affordanceBar = doc.createElement("div");
    affordanceBar.className = "palette-affordance-bar muted";
    affordanceBar.setAttribute("aria-label", "Atajos de navegación de la paleta");
    const hints: Array<[string, string]> = [
      ["↑↓", "navegar"],
      ["↵", "ejecutar"],
      ["Shift+↵", "modo seguro"],
      ["→", "perfiles"],
      ["Alt+↑↓", "historial"],
      ["Esc", "cerrar"],
    ];
    hints.forEach(([keyTxt, descTxt]) => {
      const item = doc.createElement("span");
      item.className = "palette-affordance-item";
      const k = doc.createElement("kbd");
      k.className = "palette-kbd";
      k.textContent = keyTxt;
      item.append(k, doc.createTextNode(` ${descTxt}`));
      affordanceBar!.appendChild(item);
    });
    dialog.appendChild(affordanceBar);
  }

  function updateFooterPreview() {
    if (!previewFooter) return;
    const active = filtered[selectedIdx];
    if (!active) {
      previewFooter.textContent = "Sin comando seleccionado.";
      return;
    }
    const detail =
      active.description ??
      active.subtitle ??
      `Categoría: ${active.category}${active.shortcut ? ` · Atajo: ${active.shortcut}` : ""}`;
    previewFooter.textContent = `${active.label} — ${detail}`;
  }

  function render() {
    const rawSource = activeSubScope ? activeSubScope.commands : getCommands();
    const sourceCommands =
      contextualOnlyMode && !activeSubScope
        ? rawSource.filter((c) => {
            if (c.contextual) return true;
            const cat = normalizeForSearch(c.category);
            return cat === "vista" || cat === "modulo" || cat === "impresion";
          })
        : rawSource;
    const baseFiltered = filterPaletteCommands(
      sourceCommands,
      input.value,
      activeSubScope ? undefined : tracker
    );
    // Fase 12 #559: Always group destructive commands at the end so muscle memory never hits them first
    const allFiltered = [
      ...baseFiltered.filter((c) => !c.destructive),
      ...baseFiltered.filter((c) => c.destructive),
    ];
    // Fase 11 #507 (Hick's Law): Cap initial empty-query suggestions to top 5 contextual/recent commands
    const isCappedInitial =
      !input.value.trim() &&
      !activeSubScope &&
      !contextualOnlyMode &&
      !showAllInitial &&
      allFiltered.length > MAX_INITIAL_PALETTE_SUGGESTIONS;
    filtered = isCappedInitial
      ? allFiltered.slice(0, MAX_INITIAL_PALETTE_SUGGESTIONS)
      : allFiltered;
    if (selectedIdx >= filtered.length) {
      selectedIdx = Math.max(0, filtered.length - 1);
    }
    listEl.replaceChildren();

    if (liveRegion) {
      liveRegion.textContent =
        filtered.length === 0
          ? "0 resultados encontrados."
          : `${filtered.length} resultado${filtered.length === 1 ? "" : "s"} disponible${filtered.length === 1 ? "" : "s"}.`;
    }

    if (activeSubScope) {
      const backHdr = doc.createElement("div");
      backHdr.className = "palette-section-header palette-sub-header";
      backHdr.textContent = `← ${activeSubScope.title} (presioná ← para volver)`;
      backHdr.addEventListener("click", () => {
        activeSubScope = null;
        input.value = "";
        selectedIdx = 0;
        render();
      });
      listEl.appendChild(backHdr);
    }

    if (filtered.length === 0) {
      const li = doc.createElement("li");
      li.className = "palette-empty muted";
      li.textContent = "No encontramos resultados para tu búsqueda.";
      listEl.appendChild(li);
      updateFooterPreview();
      return;
    }

    // Fase 3 #106 + Fase 12 #559: Group visual sections (destructive commands isolated at bottom)
    const sectionNameFor = (cmd: PaletteCommand): string => {
      if (cmd.destructive) return "Acciones destructivas (requieren confirmar)";
      if (contextualOnlyMode) return "Acciones de la vista actual";
      if (!input.value.trim() && tracker.recent.includes(cmd.id)) return "Recientes";
      const cat = normalizeForSearch(cmd.category);
      if (cat === "vista") return "Vistas";
      if (cat === "perfil") return "Perfiles";
      if (cat === "app") return "Aplicaciones";
      if (cat === "modulo") return "Acciones de la aplicación";
      return "Acciones del Host";
    };

    let lastSection = "";
    filtered.forEach((cmd, idx) => {
      const secTitle = sectionNameFor(cmd);
      if (secTitle !== lastSection) {
        lastSection = secTitle;
        const hdr = doc.createElement("div");
        hdr.className = "palette-section-header";
        hdr.setAttribute("role", "presentation");
        hdr.textContent = secTitle;
        listEl.appendChild(hdr);
      }

      const li = doc.createElement("li");
      li.className = [
        "palette-item",
        idx === selectedIdx ? "is-selected" : "",
        cmd.destructive ? "is-destructive" : "",
        armedDestructiveId === cmd.id ? "is-confirm-armed" : "",
      ]
        .filter(Boolean)
        .join(" ");
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", idx === selectedIdx ? "true" : "false");

      const leftCol = doc.createElement("span");
      leftCol.className = "palette-left";
      const lbl = doc.createElement("span");
      lbl.className = "palette-label";
      // Fase 12 #556: Highlight exact fuzzy-matched characters in palette results
      lbl.appendChild(renderHighlightedFuzzyMatch(doc, cmd.label, input.value));
      leftCol.appendChild(lbl);

      // Fase 12 #559: Inline 2nd-Enter confirmation prompt for destructive commands
      if (cmd.destructive && armedDestructiveId === cmd.id) {
        const confirmHint = doc.createElement("span");
        confirmHint.className = "palette-destructive-confirm";
        confirmHint.textContent = "Presioná Enter de nuevo (o hacé clic) para confirmar";
        leftCol.appendChild(confirmHint);
      } else if (cmd.subtitle) {
        // Fase 2 #58: Optional subtitle showing category & profile context
        const sub = doc.createElement("span");
        sub.className = "palette-subtitle muted";
        sub.textContent = cmd.subtitle;
        leftCol.appendChild(sub);
      }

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

      // Fase 6 #258: Visual cue that ArrowRight expands app profiles inline
      if (cmd.getSubCommands && !activeSubScope) {
        const subHint = doc.createElement("span");
        subHint.className = "palette-sec-hint";
        subHint.textContent = "→ Perfiles";
        right.appendChild(subHint);
      }

      li.append(leftCol, right);
      li.addEventListener("mouseenter", () => {
        selectedIdx = idx;
        render();
      });
      li.addEventListener("click", (ev) => {
        void executeIndex(idx, ev.shiftKey);
      });
      listEl.appendChild(li);
    });
    if (isCappedInitial) {
      const moreWrap = doc.createElement("div");
      moreWrap.className = "palette-show-all-row";
      const btnMore = doc.createElement("button");
      btnMore.type = "button";
      btnMore.className = "btn btn-sm btn-ghost palette-show-all-btn";
      btnMore.textContent = `Mostrar los ${allFiltered.length} comandos disponibles (o empezá a escribir)…`;
      btnMore.addEventListener("click", () => {
        showAllInitial = true;
        render();
        input.focus();
      });
      moreWrap.appendChild(btnMore);
      listEl.appendChild(moreWrap);
    }
    updateFooterPreview();
  }

  async function executeIndex(idx: number, secondary = false) {
    const cmd = filtered[idx];
    if (!cmd) return;
    // Fase 12 #559: Require inline 2nd Enter / click confirmation on destructive commands
    if (cmd.destructive && armedDestructiveId !== cmd.id) {
      armedDestructiveId = cmd.id;
      render();
      return;
    }
    armedDestructiveId = null;
    const trimmedQ = input.value.trim();
    if (trimmedQ) {
      const existingIdx = queryHistory.indexOf(trimmedQ);
      if (existingIdx !== -1) queryHistory.splice(existingIdx, 1);
      queryHistory.unshift(trimmedQ);
      if (queryHistory.length > 20) queryHistory.length = 20;
    }
    queryHistCursor = -1;
    tracker.record(cmd.id);
    dialog.close();
    if (secondary && cmd.runSecondary) {
      await cmd.runSecondary();
    } else {
      await cmd.run();
    }
  }

  function open(initialQuery = "", opts?: { contextualOnly?: boolean }) {
    activeSubScope = null;
    showAllInitial = false;
    contextualOnlyMode = Boolean(opts?.contextualOnly);
    armedDestructiveId = null;
    input.value = initialQuery;
    selectedIdx = 0;
    render();
    if (!dialog.open) {
      dialog.showModal();
    }
    input.focus();
  }

  input.addEventListener("input", () => {
    armedDestructiveId = null;
    selectedIdx = 0;
    render();
  });

  input.addEventListener("keydown", (e: KeyboardEvent) => {
    // Fase 10 #459: Navigate previous palette search queries with Alt+ArrowUp / Alt+ArrowDown
    if (e.altKey && e.key === "ArrowUp") {
      if (queryHistory.length > 0) {
        e.preventDefault();
        queryHistCursor = Math.min(queryHistory.length - 1, queryHistCursor + 1);
        input.value = queryHistory[queryHistCursor] ?? "";
        selectedIdx = 0;
        render();
      }
      return;
    }
    if (e.altKey && e.key === "ArrowDown") {
      if (queryHistory.length > 0 && queryHistCursor >= 0) {
        e.preventDefault();
        queryHistCursor -= 1;
        input.value = queryHistCursor >= 0 ? (queryHistory[queryHistCursor] ?? "") : "";
        selectedIdx = 0;
        render();
      }
      return;
    }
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
    } else if (e.key === "ArrowRight" && !activeSubScope) {
      const cmd = filtered[selectedIdx];
      if (cmd?.getSubCommands) {
        const subs = cmd.getSubCommands();
        if (subs.length > 0) {
          e.preventDefault();
          activeSubScope = { title: cmd.label, commands: subs };
          input.value = "";
          selectedIdx = 0;
          render();
        }
      }
    } else if ((e.key === "ArrowLeft" || (e.key === "Backspace" && !input.value)) && activeSubScope) {
      e.preventDefault();
      activeSubScope = null;
      input.value = "";
      selectedIdx = 0;
      render();
    } else if (e.key === "Enter") {
      e.preventDefault();
      void executeIndex(selectedIdx, e.shiftKey);
    }
  });

  return { open, render, tracker };
}
