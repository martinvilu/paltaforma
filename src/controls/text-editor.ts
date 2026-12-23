/**
 * Text Authoring & Safe Markdown Controls (TCB).
 *
 * Security invariants:
 * - Zero `innerHTML` usage; all Markdown output is built via DOM nodes (`textContent`).
 * - Links allowlist strictly `https:` and `mailto:` (blocking `javascript:`, `data:`, etc.).
 */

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
 * Renders safe Markdown into DOM nodes with zero raw HTML execution.
 * Supports #, ##, ###, blockquotes (>), unordered lists (- / *), bold (**), italic (*),
 * inline code (`), and allowlisted links [label](https://... | mailto:...).
 */
export function renderSafeMarkdown(doc: Document, source: string): DocumentFragment {
  const frag = doc.createDocumentFragment();
  const lines = source.split(/\r?\n/);
  let currentList: HTMLUListElement | null = null;
  let currentQuote: HTMLElement | null = null;

  const flushBlocks = () => {
    if (currentList) {
      frag.appendChild(currentList);
      currentList = null;
    }
    if (currentQuote) {
      frag.appendChild(currentQuote);
      currentQuote = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushBlocks();
      continue;
    }

    if (line.startsWith("### ")) {
      flushBlocks();
      const h = doc.createElement("h4");
      appendInlineMarkdown(doc, h, line.slice(4));
      frag.appendChild(h);
      continue;
    }

    if (line.startsWith("## ")) {
      flushBlocks();
      const h = doc.createElement("h3");
      appendInlineMarkdown(doc, h, line.slice(3));
      frag.appendChild(h);
      continue;
    }

    if (line.startsWith("# ")) {
      flushBlocks();
      const h = doc.createElement("h2");
      appendInlineMarkdown(doc, h, line.slice(2));
      frag.appendChild(h);
      continue;
    }

    if (line.startsWith("> ")) {
      if (currentList) {
        frag.appendChild(currentList);
        currentList = null;
      }
      if (!currentQuote) {
        currentQuote = doc.createElement("blockquote");
        currentQuote.className = "md-quote";
      }
      const p = doc.createElement("p");
      appendInlineMarkdown(doc, p, line.slice(2));
      currentQuote.appendChild(p);
      continue;
    }

    if (line.startsWith("- ") || line.startsWith("* ")) {
      if (currentQuote) {
        frag.appendChild(currentQuote);
        currentQuote = null;
      }
      if (!currentList) currentList = doc.createElement("ul");
      const li = doc.createElement("li");
      appendInlineMarkdown(doc, li, line.slice(2));
      currentList.appendChild(li);
      continue;
    }

    flushBlocks();
    const p = doc.createElement("p");
    appendInlineMarkdown(doc, p, line);
    frag.appendChild(p);
  }

  flushBlocks();
  return frag;
}

function appendInlineMarkdown(doc: Document, parent: HTMLElement, text: string): void {
  const tokenRe = /\[([^\]]+)\]\(([^)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*/g;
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
    } else if (match[5] !== undefined) {
      const em = doc.createElement("em");
      em.textContent = match[5];
      parent.appendChild(em);
    }
    lastIdx = tokenRe.lastIndex;
  }

  if (lastIdx < text.length) {
    parent.appendChild(doc.createTextNode(text.slice(lastIdx)));
  }
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export interface TextControlHandle {
  element: HTMLElement;
  getValue: () => string;
  setValue: (next: string) => void;
}

/**
 * Multiline textarea with live character & word counter.
 */
export function createTextareaControl(
  doc: Document,
  id: string,
  name: string,
  opts: {
    defaultValue?: string;
    placeholder?: string;
    rows?: number;
    maxLength?: number;
    required?: boolean;
  }
): TextControlHandle {
  const wrap = doc.createElement("div");
  wrap.className = "text-control";

  const textarea = doc.createElement("textarea");
  textarea.id = id;
  textarea.name = name;
  textarea.rows = opts.rows ?? 4;
  textarea.value = opts.defaultValue ?? "";
  if (opts.placeholder) textarea.placeholder = opts.placeholder;
  if (opts.maxLength) textarea.maxLength = opts.maxLength;
  if (opts.required) textarea.required = true;

  const counter = doc.createElement("output");
  counter.className = "editor-stats muted";
  counter.htmlFor = id;

  const updateStats = () => {
    const chars = textarea.value.length;
    const words = countWords(textarea.value);
    const limit = opts.maxLength ? ` / ${opts.maxLength}` : "";
    counter.textContent = `${words} palabra(s) · ${chars}${limit} caracteres`;
  };
  textarea.addEventListener("input", updateStats);
  updateStats();

  wrap.append(textarea, counter);
  return {
    element: wrap,
    getValue: () => textarea.value,
    setValue: (next: string) => {
      textarea.value = next;
      updateStats();
    },
  };
}

export type MarkdownEditorMode = "edit" | "split" | "preview";

/**
 * Structured Markdown editor with formatting toolbar, live side-by-side safe preview
 * (modes: Editar / Dividida / Vista previa), and word/reading-time stats.
 */
export function createMarkdownEditorControl(
  doc: Document,
  id: string,
  name: string,
  opts: {
    defaultValue?: string;
    placeholder?: string;
    rows?: number;
    required?: boolean;
    defaultMode?: MarkdownEditorMode;
  }
): TextControlHandle {
  const wrap = doc.createElement("div");
  wrap.className = "md-editor";

  const toolbar = doc.createElement("div");
  toolbar.className = "md-toolbar";
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", "Formato de texto");

  const workspace = doc.createElement("div");
  workspace.className = "md-workspace";

  const textarea = doc.createElement("textarea");
  textarea.id = id;
  textarea.name = name;
  textarea.className = "md-textarea";
  textarea.rows = opts.rows ?? 10;
  textarea.value = opts.defaultValue ?? "";
  if (opts.placeholder) textarea.placeholder = opts.placeholder;
  if (opts.required) textarea.required = true;

  const preview = doc.createElement("div");
  preview.className = "md-preview";
  preview.setAttribute("aria-label", "Vista previa Markdown");

  const stats = doc.createElement("output");
  stats.className = "editor-stats muted";
  stats.htmlFor = id;

  let mode: MarkdownEditorMode = opts.defaultMode ?? "split";

  const syncPreview = () => {
    if (mode !== "edit") {
      preview.replaceChildren(renderSafeMarkdown(doc, textarea.value));
    }
  };

  const updateStats = () => {
    const words = countWords(textarea.value);
    const chars = textarea.value.length;
    const mins = Math.max(1, Math.ceil(words / 200));
    stats.textContent = `${words} palabra(s) · ${chars} caracteres · ~${mins} min de lectura`;
  };

  const onContentChanged = () => {
    updateStats();
    syncPreview();
  };

  const applyWrap = (prefix: string, suffix: string, fallback: string) => {
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;
    const selected = textarea.value.slice(start, end) || fallback;
    const before = textarea.value.slice(0, start);
    const after = textarea.value.slice(end);
    textarea.value = `${before}${prefix}${selected}${suffix}${after}`;
    textarea.focus();
    const cursorStart = start + prefix.length;
    textarea.setSelectionRange(cursorStart, cursorStart + selected.length);
    onContentChanged();
  };

  const actions: Array<{ label: string; title: string; run: () => void }> = [
    { label: "H2", title: "Encabezado", run: () => applyWrap("## ", "", "Título") },
    { label: "Negrita", title: "Negrita", run: () => applyWrap("**", "**", "texto") },
    { label: "Cursiva", title: "Cursiva", run: () => applyWrap("*", "*", "texto") },
    { label: "Código", title: "Código en línea", run: () => applyWrap("`", "`", "código") },
    { label: "Lista", title: "Lista con viñetas", run: () => applyWrap("- ", "", "elemento") },
    { label: "Cita", title: "Cita", run: () => applyWrap("> ", "", "cita") },
    {
      label: "Enlace",
      title: "Insertar enlace HTTPS",
      run: () => applyWrap("[", "](https://ejemplo.org)", "enlace"),
    },
  ];

  const formatButtons: HTMLButtonElement[] = [];
  for (const act of actions) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-sm";
    btn.title = act.title;
    btn.textContent = act.label;
    btn.addEventListener("click", act.run);
    formatButtons.push(btn);
    toolbar.appendChild(btn);
  }

  const spacer = doc.createElement("span");
  spacer.className = "toolbar-spacer";
  toolbar.appendChild(spacer);

  const modeGroup = doc.createElement("div");
  modeGroup.className = "md-mode-group";
  modeGroup.setAttribute("role", "group");
  modeGroup.setAttribute("aria-label", "Modo de vista");

  const modeDefs: Array<{ id: MarkdownEditorMode; label: string }> = [
    { id: "edit", label: "Editar" },
    { id: "split", label: "Dividida" },
    { id: "preview", label: "Vista previa" },
  ];
  const modeButtons = new Map<MarkdownEditorMode, HTMLButtonElement>();

  const applyMode = (next: MarkdownEditorMode) => {
    mode = next;
    workspace.className = `md-workspace mode-${mode}`;
    textarea.hidden = mode === "preview";
    preview.hidden = mode === "edit";
    for (const b of formatButtons) b.disabled = mode === "preview";
    for (const [m, b] of modeButtons) {
      b.setAttribute("aria-pressed", m === mode ? "true" : "false");
    }
    syncPreview();
  };

  for (const def of modeDefs) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-sm md-mode-btn";
    btn.textContent = def.label;
    btn.addEventListener("click", () => applyMode(def.id));
    modeButtons.set(def.id, btn);
    modeGroup.appendChild(btn);
  }
  toolbar.appendChild(modeGroup);

  textarea.addEventListener("input", onContentChanged);
  updateStats();
  applyMode(mode);

  workspace.append(textarea, preview);
  wrap.append(toolbar, workspace, stats);
  return {
    element: wrap,
    getValue: () => textarea.value,
    setValue: (next: string) => {
      textarea.value = next;
      onContentChanged();
    },
  };
}

/**
 * Monospace code/JSON editor with live JSON syntax indicator when language === "json".
 */
export function createCodeEditorControl(
  doc: Document,
  id: string,
  name: string,
  opts: {
    defaultValue?: string;
    language?: string;
    rows?: number;
    required?: boolean;
  }
): TextControlHandle {
  const wrap = doc.createElement("div");
  wrap.className = "text-control";

  const textarea = doc.createElement("textarea");
  textarea.id = id;
  textarea.name = name;
  textarea.className = "code-textarea";
  textarea.rows = opts.rows ?? 6;
  textarea.spellcheck = false;
  textarea.value = opts.defaultValue ?? "";
  if (opts.required) textarea.required = true;

  const status = doc.createElement("output");
  status.className = "editor-stats muted";
  status.htmlFor = id;

  const validate = () => {
    if (opts.language === "json") {
      if (!textarea.value.trim()) {
        status.textContent = "JSON vacío";
        textarea.setCustomValidity("");
        return;
      }
      try {
        JSON.parse(textarea.value);
        status.textContent = "JSON válido";
        textarea.setCustomValidity("");
      } catch (e: any) {
        status.textContent = `JSON inválido: ${e?.message ?? "error de sintaxis"}`;
        textarea.setCustomValidity("JSON inválido");
      }
    } else {
      status.textContent = `${textarea.value.split(/\r?\n/).length} línea(s)`;
    }
  };

  textarea.addEventListener("input", validate);
  validate();

  wrap.append(textarea, status);
  return {
    element: wrap,
    getValue: () => textarea.value,
    setValue: (next: string) => {
      textarea.value = next;
      validate();
    },
  };
}
