/**
 * Quick Command Palette (`Ctrl+K` / `Cmd+K` — SPEC.md Apéndice A — Fase 3).
 *
 * Provides instant keyboard navigation across installed apps, profiles,
 * active app views, and host commands.
 */

export interface PaletteCommand {
  id: string;
  label: string;
  category: string;
  keywords?: string[];
  run: () => void | Promise<void>;
}

export function filterPaletteCommands(
  commands: PaletteCommand[],
  query: string
): PaletteCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return commands;
  const terms = q.split(/\s+/).filter(Boolean);
  return commands.filter((cmd) => {
    const haystack = [cmd.label, cmd.category, ...(cmd.keywords ?? [])]
      .join(" ")
      .toLowerCase();
    return terms.every((t) => haystack.includes(t));
  });
}

export function bindCommandPalette(
  doc: Document,
  dialog: HTMLDialogElement,
  input: HTMLInputElement,
  listEl: HTMLElement,
  getCommands: () => PaletteCommand[]
) {
  let filtered: PaletteCommand[] = [];
  let selectedIdx = 0;

  function render() {
    filtered = filterPaletteCommands(getCommands(), input.value);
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

      const cat = doc.createElement("span");
      cat.className = "badge";
      cat.textContent = cmd.category;

      li.append(lbl, cat);
      li.addEventListener("mouseenter", () => {
        selectedIdx = idx;
        render();
      });
      li.addEventListener("click", () => {
        void executeIndex(idx);
      });
      listEl.appendChild(li);
    });
  }

  async function executeIndex(idx: number) {
    const cmd = filtered[idx];
    if (!cmd) return;
    dialog.close();
    await cmd.run();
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
      void executeIndex(selectedIdx);
    }
  });

  return { open, render };
}
