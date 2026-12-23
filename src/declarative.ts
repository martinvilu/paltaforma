/**
 * Declarative UI Renderer (TCB — SPEC.md §3.3 & §9.3).
 *
 * Security & Accessibility Invariants:
 * 1. NEVER uses innerHTML for untrusted module strings.
 * 2. Markdown renderer strips/escapes all raw HTML and allowlists ONLY `https://` and `mailto:` links.
 * 3. Sortable tables use `<button type="button">` inside `<th scope="col">`, `aria-sort`,
 *    `Intl.Collator`, and reorder existing `<tr>` nodes without rebuilding tbody innerHTML.
 * 4. Declarative `file-picker` owns the `file_handle` lifecycle and automatically invokes `release`
 *    when cleared, replaced, or unmounted.
 */

export interface PickedFilePayload {
  file_handle: string;
  display_name: string;
  extension: string;
  size_bytes: number;
  mime_guess: string;
}

export interface FilePickerHost {
  pickOpen(extensions?: string[]): Promise<PickedFilePayload | null>;
  release(fileHandle: string): Promise<void>;
}

const ALLOWED_LINK_SCHEMES = new Set(["https:", "mailto:"]);

export function sanitizeLinkHref(rawHref: string): string | null {
  try {
    const parsed = new URL(rawHref.trim());
    if (ALLOWED_LINK_SCHEMES.has(parsed.protocol)) {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Renders a safe subset of Markdown into DOM nodes with ZERO raw HTML execution.
 * Supports headings (#, ##), paragraphs, unordered lists (- / *), bold (**...**), inline code (`...`),
 * and allowlisted links [label](https://... | mailto:...).
 */
export function renderSafeMarkdown(doc: Document, source: string): DocumentFragment {
  const frag = doc.createDocumentFragment();
  const lines = source.split(/\r?\n/);
  let currentList: HTMLUListElement | null = null;

  const flushList = () => {
    if (currentList) {
      frag.appendChild(currentList);
      currentList = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushList();
      continue;
    }

    if (line.startsWith("## ")) {
      flushList();
      const h = doc.createElement("h3");
      appendInlineMarkdown(doc, h, line.slice(3));
      frag.appendChild(h);
      continue;
    }

    if (line.startsWith("# ")) {
      flushList();
      const h = doc.createElement("h2");
      appendInlineMarkdown(doc, h, line.slice(2));
      frag.appendChild(h);
      continue;
    }

    if (line.startsWith("- ") || line.startsWith("* ")) {
      if (!currentList) currentList = doc.createElement("ul");
      const li = doc.createElement("li");
      appendInlineMarkdown(doc, li, line.slice(2));
      currentList.appendChild(li);
      continue;
    }

    flushList();
    const p = doc.createElement("p");
    appendInlineMarkdown(doc, p, line);
    frag.appendChild(p);
  }

  flushList();
  return frag;
}

function appendInlineMarkdown(doc: Document, parent: HTMLElement, text: string): void {
  // Match [label](url), `code`, or **bold** safely without ever interpreting raw HTML tags
  const tokenRe = /\[([^\]]+)\]\(([^)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      parent.appendChild(doc.createTextNode(text.slice(lastIdx, match.index)));
    }
    if (match[1] !== undefined && match[2] !== undefined) {
      const safeHref = sanitizeLinkHref(match[2]);
      if (safeHref) {
        const a = doc.createElement("a");
        a.href = safeHref;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = match[1];
        parent.appendChild(a);
      } else {
        // Blocked scheme (e.g. javascript:, data:) rendered strictly as inert text
        parent.appendChild(doc.createTextNode(match[1]));
      }
    } else if (match[3] !== undefined) {
      const code = doc.createElement("code");
      code.textContent = match[3];
      parent.appendChild(code);
    } else if (match[4] !== undefined) {
      const strong = doc.createElement("strong");
      strong.textContent = match[4];
      parent.appendChild(strong);
    }
    lastIdx = tokenRe.lastIndex;
  }

  if (lastIdx < text.length) {
    parent.appendChild(doc.createTextNode(text.slice(lastIdx)));
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Renders a JSON Schema form with managed `x-ui: "file-picker"` lifecycle.
 * Returns a cleanup function that releases any active unsubmitted `file_handle`s on unmount.
 */
export function renderDeclarativeForm(
  doc: Document,
  schema: Record<string, any>,
  submitLabel: string,
  fileHost: FilePickerHost,
  onSubmit: (payload: Record<string, unknown>) => Promise<void>
): { element: HTMLFormElement; cleanup: () => Promise<void> } {
  const form = doc.createElement("form");
  form.className = "declarative-form";

  const properties: Record<string, any> = schema?.properties ?? {};
  const required = new Set<string>(schema?.required ?? []);
  const activeFileHandles = new Map<string, PickedFilePayload>();

  for (const [key, prop] of Object.entries(properties)) {
    const field = doc.createElement("div");
    field.className = "form-field";

    const label = doc.createElement("label");
    const inputId = `field_${key}`;
    label.htmlFor = inputId;
    label.textContent = String(prop.title ?? key);
    field.appendChild(label);

    if (prop["x-ui"] === "file-picker") {
      const accept: string[] | undefined = Array.isArray(prop["x-accept"])
        ? prop["x-accept"].map(String)
        : undefined;

      const card = doc.createElement("div");
      card.className = "file-card";

      const info = doc.createElement("span");
      info.className = "muted";
      info.textContent = "Ningún archivo elegido";

      const actions = doc.createElement("div");
      const btnPick = doc.createElement("button");
      btnPick.type = "button";
      btnPick.id = inputId;
      btnPick.className = "btn";
      btnPick.textContent = "Elegir archivo...";

      const btnClear = doc.createElement("button");
      btnClear.type = "button";
      btnClear.className = "btn btn-ghost";
      btnClear.textContent = "Quitar";
      btnClear.hidden = true;

      btnPick.addEventListener("click", async () => {
        const picked = await fileHost.pickOpen(accept);
        if (!picked) return;
        const prev = activeFileHandles.get(key);
        if (prev) {
          await fileHost.release(prev.file_handle);
        }
        activeFileHandles.set(key, picked);
        info.textContent = `${picked.display_name} · ${formatBytes(picked.size_bytes)}`;
        btnClear.hidden = false;
      });

      btnClear.addEventListener("click", async () => {
        const prev = activeFileHandles.get(key);
        if (prev) {
          activeFileHandles.delete(key);
          await fileHost.release(prev.file_handle);
        }
        info.textContent = "Ningún archivo elegido";
        btnClear.hidden = true;
      });

      actions.appendChild(btnPick);
      actions.appendChild(btnClear);
      card.appendChild(info);
      card.appendChild(actions);
      field.appendChild(card);
    } else if (prop.type === "boolean") {
      const input = doc.createElement("input");
      input.type = "checkbox";
      input.id = inputId;
      input.name = key;
      if (prop.default === true) input.checked = true;
      field.appendChild(input);
    } else if (Array.isArray(prop.enum)) {
      const select = doc.createElement("select");
      select.id = inputId;
      select.name = key;
      for (const optVal of prop.enum) {
        const opt = doc.createElement("option");
        opt.value = String(optVal);
        opt.textContent = String(optVal);
        select.appendChild(opt);
      }
      field.appendChild(select);
    } else {
      const input = doc.createElement("input");
      input.id = inputId;
      input.name = key;
      input.type = prop.type === "number" || prop.type === "integer" ? "number" : "text";
      if (prop.type === "number") input.step = "any";
      if (prop.default !== undefined && prop.default !== null) {
        input.value = String(prop.default);
      }
      if (required.has(key)) input.required = true;
      field.appendChild(input);
    }

    form.appendChild(field);
  }

  const submitBtn = doc.createElement("button");
  submitBtn.type = "submit";
  submitBtn.className = "btn btn-primary";
  submitBtn.textContent = submitLabel || "Enviar";
  form.appendChild(submitBtn);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload: Record<string, unknown> = {};
    for (const [key, prop] of Object.entries(properties)) {
      if (prop["x-ui"] === "file-picker") {
        const file = activeFileHandles.get(key);
        if (!file && required.has(key)) return;
        payload[key] = file ?? null;
      } else if (prop.type === "boolean") {
        const el = form.elements.namedItem(key) as HTMLInputElement | null;
        payload[key] = Boolean(el?.checked);
      } else if (prop.type === "number" || prop.type === "integer") {
        const el = form.elements.namedItem(key) as HTMLInputElement | null;
        payload[key] = el ? Number(el.value) : 0;
      } else {
        const el = form.elements.namedItem(key) as HTMLInputElement | HTMLSelectElement | null;
        payload[key] = el ? el.value : "";
      }
    }
    await onSubmit(payload);
  });

  const cleanup = async () => {
    const handles = [...activeFileHandles.values()].map((f) => f.file_handle);
    activeFileHandles.clear();
    await Promise.all(handles.map((h) => fileHost.release(h)));
  };

  return { element: form, cleanup };
}

/**
 * Renders an accessible sortable table per modern-web-guidance:
 * - `<button type="button">` inside `<th scope="col">`
 * - `aria-sort` on active `<th>` only
 * - `Intl.Collator` for text; numeric comparison for number columns
 * - Reorders existing `<tr>` elements in `<tbody>` (never rebuilds `innerHTML`)
 */
export function renderSortableTable(
  doc: Document,
  captionText: string,
  columns: string[],
  rows: unknown[][]
): HTMLElement {
  const wrapper = doc.createElement("div");

  const status = doc.createElement("div");
  status.setAttribute("role", "status");
  status.className = "sr-only";
  wrapper.appendChild(status);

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

    // Move existing <tr> nodes without rebuilding innerHTML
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
