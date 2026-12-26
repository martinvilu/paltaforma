/**
 * Text Authoring & Safe Markdown Controls (TCB).
 *
 * Security invariants:
 * - Zero `innerHTML` usage; all Markdown output is built via DOM nodes (`textContent`).
 * - Links allowlist strictly `https:` and `mailto:` (blocking `javascript:`, `data:`, etc.).
 *
 * Category 4 QoL enhancements (#31–#34, #40):
 * - #31 Synchronized scrolling in split Markdown editor
 * - #32 Distraction-free fullscreen toggle (`Escape` exits)
 * - #33 Standard formatting keyboard shortcuts (`Ctrl+B`, `Ctrl+I`, `Ctrl+K`)
 * - #34 GFM tables (with column alignment) and task checklists (`- [x]` / `- [ ]`)
 * - #40 Quick search filter inside rendered Markdown documents (`renderSearchableMarkdown`)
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

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparatorLine(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function parseTableAlignments(line: string): Array<"left" | "center" | "right"> {
  return splitTableRow(line).map((c) => {
    if (c.startsWith(":") && c.endsWith(":")) return "center";
    if (c.endsWith(":")) return "right";
    return "left";
  });
}

/**
 * Renders safe Markdown into DOM nodes with zero raw HTML execution.
 * Supports #, ##, ###, blockquotes (>), unordered lists (- / *), GFM task lists (- [x] / - [ ]),
 * GFM tables, bold (**), italic (*), inline code (`), and allowlisted links [label](https://... | mailto:...).
 */
export function renderSafeMarkdown(doc: Document, source: string): DocumentFragment {
  const frag = doc.createDocumentFragment();
  const rawLines = source.split(/\r?\n/);

  // Fase 6 #267: Collect footnote definitions (`[^id]: texto`) up front without raw HTML
  const footnotes = new Map<string, string>();
  const lines: string[] = [];
  for (const raw of rawLines) {
    const fnDef = raw.trim().match(/^\[\^([A-Za-z0-9_-]+)\]:\s+(.+)$/);
    if (fnDef) {
      footnotes.set(fnDef[1], fnDef[2].trim());
    } else {
      lines.push(raw);
    }
  }
  const usedFootnoteOrder: string[] = [];
  const registerFootnoteRef = (id: string): number | null => {
    if (!footnotes.has(id)) return null;
    let idx = usedFootnoteOrder.indexOf(id);
    if (idx === -1) {
      usedFootnoteOrder.push(id);
      idx = usedFootnoteOrder.length - 1;
    }
    return idx + 1;
  };

  let currentList: HTMLUListElement | null = null;
  let currentQuote: HTMLElement | null = null;
  let currentDl: HTMLDListElement | null = null;

  const flushBlocks = () => {
    if (currentList) {
      frag.appendChild(currentList);
      currentList = null;
    }
    if (currentQuote) {
      frag.appendChild(currentQuote);
      currentQuote = null;
    }
    if (currentDl) {
      frag.appendChild(currentDl);
      currentDl = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) {
      flushBlocks();
      continue;
    }

    // Fase 1 #16: Fenced code blocks (```lang ... ```) with copy button
    if (line.startsWith("```")) {
      flushBlocks();
      const lang = line.slice(3).trim();
      const codeLines: string[] = [];
      while (i + 1 < lines.length && !lines[i + 1].trim().startsWith("```")) {
        i += 1;
        codeLines.push(lines[i]);
      }
      if (i + 1 < lines.length && lines[i + 1].trim().startsWith("```")) {
        i += 1;
      }
      const codeText = codeLines.join("\n");
      const langLow = lang.toLowerCase();

      // Fase 8 #370: Render fenced ```csv blocks as formatted safe HTML tables inside Markdown
      if (langLow === "csv" && codeLines.length >= 2) {
        const sep = codeLines[0].includes("\t")
          ? "\t"
          : codeLines[0].includes(";")
            ? ";"
            : ",";
        const splitCsv = (ln: string) => ln.split(sep).map((c) => c.trim());
        const headers = splitCsv(codeLines[0]);
        const bodyRows = codeLines.slice(1).filter((l) => l.trim().length > 0).map(splitCsv);
        const wrap = doc.createElement("div");
        wrap.className = "table-region md-csv-block";
        const tbl = doc.createElement("table");
        tbl.className = "data-table md-table";
        const thead = doc.createElement("thead");
        const htr = doc.createElement("tr");
        for (const h of headers) {
          const th = doc.createElement("th");
          th.scope = "col";
          th.textContent = h;
          htr.appendChild(th);
        }
        thead.appendChild(htr);
        const tbody = doc.createElement("tbody");
        for (const row of bodyRows) {
          const tr = doc.createElement("tr");
          headers.forEach((_, idx) => {
            const td = doc.createElement("td");
            td.textContent = row[idx] ?? "";
            tr.appendChild(td);
          });
          tbody.appendChild(tr);
        }
        tbl.append(thead, tbody);
        wrap.appendChild(tbl);
        frag.appendChild(wrap);
        continue;
      }

      // Fase 8 #370: Dedicated safe rendering for simple math formulas and textual diagrams
      if (langLow === "math" || langLow === "diagram") {
        const fig = doc.createElement("figure");
        fig.className = `md-rich-block md-rich-${langLow}`;
        const cap = doc.createElement("figcaption");
        cap.className = "muted";
        cap.textContent = langLow === "math" ? "Fórmula matemática" : "Diagrama textual";
        const pre = doc.createElement("pre");
        pre.textContent = codeText;
        fig.append(cap, pre);
        frag.appendChild(fig);
        continue;
      }

      const box = doc.createElement("div");
      box.className = "md-code-block";

      const head = doc.createElement("div");
      head.className = "md-code-head";
      const langSpan = doc.createElement("span");
      langSpan.className = "muted";
      langSpan.textContent = lang || "código";
      const copyBtn = doc.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn btn-sm btn-ghost md-copy-code";
      copyBtn.textContent = "Copiar código";
      copyBtn.addEventListener("click", async () => {
        try {
          if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(codeText);
          }
          copyBtn.textContent = "Copiado ✓";
          setTimeout(() => {
            copyBtn.textContent = "Copiar código";
          }, 1400);
        } catch {
          // ignore clipboard errors
        }
      });
      head.append(langSpan, copyBtn);

      const pre = doc.createElement("pre");
      const codeEl = doc.createElement("code");
      codeEl.textContent = codeText;
      pre.appendChild(codeEl);
      box.append(head, pre);
      frag.appendChild(box);
      continue;
    }

    // #34 GFM Table detection: header row with `|` followed by separator row `| --- |`
    if (line.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      flushBlocks();
      const headers = splitTableRow(line);
      const aligns = parseTableAlignments(lines[i + 1]);
      i += 1;

      const wrap = doc.createElement("div");
      wrap.className = "table-region";
      const table = doc.createElement("table");
      table.className = "data-table md-table";

      const thead = doc.createElement("thead");
      const htr = doc.createElement("tr");
      headers.forEach((cell, cIdx) => {
        const th = doc.createElement("th");
        th.scope = "col";
        if (aligns[cIdx] === "right") th.className = "cell-num";
        else if (aligns[cIdx] === "center") th.className = "cell-center";
        appendInlineMarkdown(doc, th, cell);
        htr.appendChild(th);
      });
      thead.appendChild(htr);
      table.appendChild(thead);

      const tbody = doc.createElement("tbody");
      while (i + 1 < lines.length && lines[i + 1].trim().includes("|")) {
        i += 1;
        const rowCells = splitTableRow(lines[i]);
        const tr = doc.createElement("tr");
        headers.forEach((_, cIdx) => {
          const td = doc.createElement("td");
          if (aligns[cIdx] === "right") td.className = "cell-num";
          else if (aligns[cIdx] === "center") td.className = "cell-center";
          appendInlineMarkdown(doc, td, rowCells[cIdx] ?? "");
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
      frag.appendChild(wrap);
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
      // Fase 3 #117: Safe GFM callout blocks (`> [!NOTE]`, `> [!TIP]`, `> [!WARNING]`, `> [!IMPORTANT]`, `> [!CAUTION]`)
      const calloutMatch = line.match(/^>\s+\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
      if (calloutMatch && !currentQuote) {
        const kind = calloutMatch[1].toLowerCase();
        const labels: Record<string, string> = {
          note: "ℹ Nota",
          tip: "✦ Consejo",
          important: "◆ Importante",
          warning: "⚠ Aviso",
          caution: "⛔ Precaución",
        };
        const aside = doc.createElement("aside");
        aside.className = `md-callout callout-${kind}`;
        const titleEl = doc.createElement("strong");
        titleEl.className = "md-callout-title";
        titleEl.textContent = labels[kind] ?? kind.toUpperCase();
        aside.appendChild(titleEl);
        if (calloutMatch[2]?.trim()) {
          const p = doc.createElement("p");
          appendInlineMarkdown(doc, p, calloutMatch[2].trim());
          aside.appendChild(p);
        }
        while (i + 1 < lines.length && lines[i + 1].trim().startsWith("> ")) {
          i += 1;
          const p = doc.createElement("p");
          appendInlineMarkdown(doc, p, lines[i].trim().slice(2));
          aside.appendChild(p);
        }
        frag.appendChild(aside);
        continue;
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

    // #34 GFM Task list items: `- [x] done` / `- [ ] todo`
    const taskMatch = line.match(/^[-*]\s+\[([ xX])\]\s+(.*)$/);
    if (taskMatch) {
      if (currentQuote) {
        frag.appendChild(currentQuote);
        currentQuote = null;
      }
      if (!currentList) {
        currentList = doc.createElement("ul");
        currentList.className = "md-task-list";
      }
      const li = doc.createElement("li");
      li.className = "md-task-item";
      const cb = doc.createElement("input");
      cb.type = "checkbox";
      cb.disabled = true;
      cb.checked = taskMatch[1].toLowerCase() === "x";
      const span = doc.createElement("span");
      appendInlineMarkdown(doc, span, taskMatch[2]);
      li.append(cb, span);
      currentList.appendChild(li);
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

    // Fase 6 #267: Safe Markdown definition lists (`Término\n: Definición`)
    if (i + 1 < lines.length && lines[i + 1].trim().startsWith(": ")) {
      if (currentList) {
        frag.appendChild(currentList);
        currentList = null;
      }
      if (currentQuote) {
        frag.appendChild(currentQuote);
        currentQuote = null;
      }
      if (!currentDl) {
        currentDl = doc.createElement("dl");
        currentDl.className = "md-deflist";
      }
      const dt = doc.createElement("dt");
      appendInlineMarkdown(doc, dt, line, registerFootnoteRef);
      currentDl.appendChild(dt);
      while (i + 1 < lines.length && lines[i + 1].trim().startsWith(": ")) {
        i += 1;
        const dd = doc.createElement("dd");
        appendInlineMarkdown(doc, dd, lines[i].trim().slice(2), registerFootnoteRef);
        currentDl.appendChild(dd);
      }
      continue;
    }

    flushBlocks();
    const p = doc.createElement("p");
    appendInlineMarkdown(doc, p, line, registerFootnoteRef);
    frag.appendChild(p);
  }

  flushBlocks();

  // Fase 6 #267: Render referenced footnotes in a clean accessible section
  if (usedFootnoteOrder.length > 0) {
    const fnSection = doc.createElement("section");
    fnSection.className = "md-footnotes";
    fnSection.setAttribute("aria-label", "Notas al pie");
    const hr = doc.createElement("hr");
    const ol = doc.createElement("ol");
    usedFootnoteOrder.forEach((id, idx) => {
      const li = doc.createElement("li");
      li.id = `md-fn-${id}`;
      const numTag = doc.createElement("strong");
      numTag.textContent = `[${idx + 1}] `;
      li.appendChild(numTag);
      appendInlineMarkdown(doc, li, footnotes.get(id) ?? "");
      ol.appendChild(li);
    });
    fnSection.append(hr, ol);
    frag.appendChild(fnSection);
  }

  return frag;
}

/**
 * Renders safe Markdown with a built-in search bar for filtering long documents (QoL #40)
 * and optional direct PDF export via @platform/report:1.0 (Fase 6 #266).
 */
export function renderSearchableMarkdown(
  doc: Document,
  source: string,
  opts?: {
    title?: string;
    onExportPdf?: (title: string, markdown: string) => void | Promise<void>;
  }
): HTMLElement {
  const wrap = doc.createElement("div");
  wrap.className = "md-searchable";

  const bar = doc.createElement("div");
  bar.className = "md-search-bar";
  const input = doc.createElement("input");
  input.type = "search";
  input.className = "search-input";
  input.placeholder = "Buscar en el documento...";
  input.setAttribute("aria-label", "Buscar en el documento Markdown");

  const count = doc.createElement("span");
  count.className = "muted";
  count.setAttribute("role", "status");

  // Fase 1 #18: Estimated reading time in rendered Markdown views
  const words = countWords(source);
  const readMins = Math.max(1, Math.ceil(words / 200));
  const readTime = doc.createElement("span");
  readTime.className = "muted md-read-time";
  readTime.textContent = `~${readMins} min de lectura · ${words} palabra(s)`;

  bar.append(input, count, readTime);

  // Fase 6 #266: Native "Imprimir / PDF" button on Markdown views
  if (opts?.onExportPdf) {
    const btnPdf = doc.createElement("button");
    btnPdf.type = "button";
    btnPdf.className = "btn btn-sm";
    btnPdf.textContent = "Imprimir / PDF";
    btnPdf.addEventListener("click", async () => {
      btnPdf.disabled = true;
      try {
        await opts.onExportPdf?.(opts.title ?? "Documento", source);
      } finally {
        btnPdf.disabled = false;
      }
    });
    bar.appendChild(btnPdf);
  }

  const body = doc.createElement("div");
  body.className = "md-document-body";
  body.appendChild(renderSafeMarkdown(doc, source));

  // Fase 3 #116: Automatic sidebar Table of Contents (TOC) when document has > 3 headings
  const headings = Array.from(body.querySelectorAll<HTMLElement>("h2, h3, h4"));
  const layout = doc.createElement("div");
  layout.className = headings.length > 3 ? "md-layout has-toc" : "md-layout";

  if (headings.length > 3) {
    const toc = doc.createElement("nav");
    toc.className = "md-toc";
    toc.setAttribute("aria-label", "Índice del documento");
    const tocTitle = doc.createElement("strong");
    tocTitle.className = "muted";
    tocTitle.textContent = "Índice";
    const ul = doc.createElement("ul");
    const tocButtons: HTMLButtonElement[] = [];
    const activateTocIdx = (activeIdx: number) => {
      tocButtons.forEach((b, i) => {
        const isAct = i === activeIdx;
        b.classList.toggle("is-active-heading", isAct);
        if (isAct) b.setAttribute("aria-current", "location");
        else b.removeAttribute("aria-current");
      });
    };
    headings.forEach((h, idx) => {
      const hid = `md_h_${idx}`;
      h.id = hid;
      const li = doc.createElement("li");
      li.className = `md-toc-lvl-${h.tagName.toLowerCase()}`;
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "md-toc-link";
      btn.textContent = h.textContent ?? "";
      btn.addEventListener("click", () => {
        activateTocIdx(idx);
        h.scrollIntoView?.({ behavior: "smooth", block: "start" });
      });
      tocButtons.push(btn);
      li.appendChild(btn);
      ul.appendChild(li);
    });
    if (tocButtons.length > 0) activateTocIdx(0);
    // Fase 11 #517: Automatic floating scrollspy highlighting currently visible section
    if (typeof IntersectionObserver !== "undefined") {
      const obs = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              const found = headings.indexOf(entry.target as HTMLElement);
              if (found >= 0) activateTocIdx(found);
            }
          }
        },
        { rootMargin: "0px 0px -65% 0px", threshold: 0.1 }
      );
      headings.forEach((h) => obs.observe(h));
    }
    toc.append(tocTitle, ul);
    layout.append(toc, body);
  } else {
    layout.appendChild(body);
  }

  input.addEventListener("input", () => {
    const q = input.value.trim().toLowerCase();
    const children = Array.from(body.children) as HTMLElement[];
    if (!q) {
      for (const el of children) {
        el.hidden = false;
        el.classList.remove("md-match");
      }
      count.textContent = "";
      return;
    }
    let matches = 0;
    for (const el of children) {
      const hit = (el.textContent ?? "").toLowerCase().includes(q);
      el.hidden = !hit;
      el.classList.toggle("md-match", hit);
      if (hit) matches += 1;
    }
    count.textContent = `${matches} coincidencia(s)`;
  });

  // Fase 10 #466: Slide presentation mode when Markdown contains horizontal rules (`---`)
  const slideParts = source
    .replace(/\r\n/g, "\n")
    .split(/\n---+\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (slideParts.length > 1) {
    const btnSlides = doc.createElement("button");
    btnSlides.type = "button";
    btnSlides.className = "btn btn-sm md-slides-btn";
    btnSlides.textContent = `▶ Presentación (${slideParts.length})`;
    btnSlides.addEventListener("click", () => {
      let curSlide = 0;
      const overlay = doc.createElement("div");
      overlay.className = "md-slides-overlay";
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", "Presentación de diapositivas");

      const top = doc.createElement("div");
      top.className = "md-slides-bar inline-actions";
      const counter = doc.createElement("span");
      counter.className = "badge";
      const btnPrev = doc.createElement("button");
      btnPrev.type = "button";
      btnPrev.className = "btn btn-sm";
      btnPrev.textContent = "← Anterior";
      const btnNext = doc.createElement("button");
      btnNext.type = "button";
      btnNext.className = "btn btn-sm";
      btnNext.textContent = "Siguiente →";
      // Fase 12 #569: Dedicated font-size (`+`/`-`) and high-contrast (`C`) controls inside slide mode
      let slideScale = 100;
      let slideHighContrast = false;
      const btnFontDec = doc.createElement("button");
      btnFontDec.type = "button";
      btnFontDec.className = "btn btn-sm md-slide-font-dec";
      btnFontDec.textContent = "A−";
      btnFontDec.title = "Reducir texto (-)";
      btnFontDec.setAttribute("aria-label", "Reducir tamaño de letra de presentación");
      const btnFontInc = doc.createElement("button");
      btnFontInc.type = "button";
      btnFontInc.className = "btn btn-sm md-slide-font-inc";
      btnFontInc.textContent = "A+";
      btnFontInc.title = "Agrandar texto (+)";
      btnFontInc.setAttribute("aria-label", "Aumentar tamaño de letra de presentación");
      const btnContrast = doc.createElement("button");
      btnContrast.type = "button";
      btnContrast.className = "btn btn-sm md-slide-contrast-btn";
      btnContrast.textContent = "Alto contraste (C)";
      btnContrast.setAttribute("aria-pressed", "false");
      const btnClose = doc.createElement("button");
      btnClose.type = "button";
      btnClose.className = "btn btn-sm btn-primary";
      btnClose.textContent = "Salir (Esc)";
      top.append(counter, btnPrev, btnNext, btnFontDec, btnFontInc, btnContrast, btnClose);

      const stage = doc.createElement("div");
      stage.className = "md-slides-stage md-preview";

      const applySlideScale = (next: number) => {
        slideScale = Math.max(80, Math.min(200, next));
        stage.style.fontSize = `${slideScale}%`;
      };
      const toggleSlideContrast = () => {
        slideHighContrast = !slideHighContrast;
        overlay.classList.toggle("is-high-contrast", slideHighContrast);
        btnContrast.setAttribute("aria-pressed", slideHighContrast ? "true" : "false");
      };

      const showSlide = (idx: number) => {
        curSlide = Math.max(0, Math.min(slideParts.length - 1, idx));
        counter.textContent = `Diapositiva ${curSlide + 1} / ${slideParts.length}`;
        btnPrev.disabled = curSlide === 0;
        btnNext.disabled = curSlide === slideParts.length - 1;
        stage.replaceChildren(renderSafeMarkdown(doc, slideParts[curSlide]));
      };

      const closeOverlay = () => {
        doc.removeEventListener("keydown", onKey);
        overlay.remove();
      };
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === "Escape") closeOverlay();
        else if (ev.key === "ArrowRight" || ev.key === "PageDown") showSlide(curSlide + 1);
        else if (ev.key === "ArrowLeft" || ev.key === "PageUp") showSlide(curSlide - 1);
        else if (ev.key === "+" || ev.key === "=") applySlideScale(slideScale + 15);
        else if (ev.key === "-") applySlideScale(slideScale - 15);
        else if (ev.key.toLowerCase() === "c") toggleSlideContrast();
      };
      btnPrev.addEventListener("click", () => showSlide(curSlide - 1));
      btnNext.addEventListener("click", () => showSlide(curSlide + 1));
      btnFontDec.addEventListener("click", () => applySlideScale(slideScale - 15));
      btnFontInc.addEventListener("click", () => applySlideScale(slideScale + 15));
      btnContrast.addEventListener("click", toggleSlideContrast);
      btnClose.addEventListener("click", closeOverlay);
      doc.addEventListener("keydown", onKey);

      showSlide(0);
      overlay.append(top, stage);
      doc.body.appendChild(overlay);
      btnClose.focus();
    });
    bar.appendChild(btnSlides);
  }

  // Fase 12 #570 (H1 Visibility): Discrete top reading progress indicator (`%`) for long Markdown views
  const readProgTrack = doc.createElement("div");
  readProgTrack.className = "md-reading-progress";
  readProgTrack.setAttribute("role", "progressbar");
  readProgTrack.setAttribute("aria-label", "Progreso de lectura del documento");
  readProgTrack.setAttribute("aria-valuemin", "0");
  readProgTrack.setAttribute("aria-valuemax", "100");
  readProgTrack.setAttribute("aria-valuenow", "0");
  const readProgFill = doc.createElement("div");
  readProgFill.className = "md-reading-progress-fill";
  readProgTrack.appendChild(readProgFill);

  const updateReadingProgress = () => {
    const scrollEl = doc.documentElement;
    const maxScroll = Math.max(0, (scrollEl?.scrollHeight ?? 0) - (doc.defaultView?.innerHeight ?? 0));
    const curY = doc.defaultView?.scrollY ?? 0;
    const pct = maxScroll > 0 ? Math.min(100, Math.max(0, Math.round((curY / maxScroll) * 100))) : 0;
    readProgFill.style.width = `${pct}%`;
    readProgTrack.setAttribute("aria-valuenow", String(pct));
  };
  doc.defaultView?.addEventListener("scroll", updateReadingProgress, { passive: true });
  body.addEventListener("scroll", () => {
    const maxB = Math.max(0, body.scrollHeight - body.clientHeight);
    const pct = maxB > 0 ? Math.min(100, Math.max(0, Math.round((body.scrollTop / maxB) * 100))) : 0;
    readProgFill.style.width = `${pct}%`;
    readProgTrack.setAttribute("aria-valuenow", String(pct));
  });

  wrap.append(readProgTrack, bar, layout);
  return wrap;
}

function appendInlineMarkdown(
  doc: Document,
  parent: HTMLElement,
  text: string,
  registerFootnoteRef?: (id: string) => number | null
): void {
  const tokenRe =
    /\[\^([A-Za-z0-9_-]+)\]|\[([^\]]+)\]\(([^)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      parent.appendChild(doc.createTextNode(text.slice(lastIdx, match.index)));
    }
    if (match[1] !== undefined) {
      const num = registerFootnoteRef?.(match[1]) ?? null;
      if (num !== null) {
        const sup = doc.createElement("sup");
        sup.className = "md-fn-ref";
        const a = doc.createElement("a");
        a.href = `#md-fn-${match[1]}`;
        a.textContent = `[${num}]`;
        sup.appendChild(a);
        parent.appendChild(sup);
      } else {
        parent.appendChild(doc.createTextNode(match[0]));
      }
    } else if (match[2] !== undefined && match[3] !== undefined) {
      const safeHref = sanitizeLinkHref(match[3]);
      if (safeHref) {
        const a = doc.createElement("a");
        a.href = safeHref;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = match[2];
        parent.appendChild(a);
      } else {
        parent.appendChild(doc.createTextNode(match[2]));
      }
    } else if (match[4] !== undefined) {
      const code = doc.createElement("code");
      code.textContent = match[4];
      parent.appendChild(code);
    } else if (match[5] !== undefined) {
      const strong = doc.createElement("strong");
      strong.textContent = match[5];
      parent.appendChild(strong);
    } else if (match[6] !== undefined) {
      const em = doc.createElement("em");
      em.textContent = match[6];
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

export function countParagraphs(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\r?\n\s*\r?\n/).filter((p) => p.trim().length > 0).length;
}

/**
 * Fase 8 #369: Safely converts pasted rich HTML into clean, safe Markdown using DOMParser
 * (never injecting untrusted HTML into the live DOM).
 */
export function htmlToCleanMarkdown(rawHtml: string): string {
  if (!rawHtml || !rawHtml.trim()) return "";
  try {
    const parser = new DOMParser();
    const parsed = parser.parseFromString(rawHtml, "text/html");
    const walk = (node: Node): string => {
      if (node.nodeType === Node.TEXT_NODE) {
        return node.textContent ?? "";
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return "";
      const el = node as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (tag === "script" || tag === "style" || tag === "noscript") return "";
      const inner = Array.from(el.childNodes).map(walk).join("");
      if (tag === "h1") return `\n# ${inner.trim()}\n\n`;
      if (tag === "h2") return `\n## ${inner.trim()}\n\n`;
      if (tag === "h3" || tag === "h4") return `\n### ${inner.trim()}\n\n`;
      if (tag === "strong" || tag === "b") return inner.trim() ? `**${inner.trim()}**` : "";
      if (tag === "em" || tag === "i") return inner.trim() ? `*${inner.trim()}*` : "";
      if (tag === "code") return inner.trim() ? `\`${inner.trim()}\`` : "";
      if (tag === "br") return "\n";
      if (tag === "li") return `- ${inner.trim()}\n`;
      if (tag === "blockquote") {
        return `\n${inner
          .trim()
          .split("\n")
          .map((l) => `> ${l}`)
          .join("\n")}\n\n`;
      }
      if (tag === "a") {
        const safeHref = sanitizeLinkHref(el.getAttribute("href") ?? "");
        const txt = inner.trim() || safeHref || "";
        return safeHref ? `[${txt}](${safeHref})` : txt;
      }
      if (tag === "p" || tag === "div" || tag === "ul" || tag === "ol") {
        return `${inner.trim()}\n\n`;
      }
      return inner;
    };
    return walk(parsed.body)
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  } catch {
    return rawHtml.replace(/<[^>]+>/g, "").trim();
  }
}

export interface TextControlHandle {
  element: HTMLElement;
  getValue: () => string;
  setValue: (next: string) => void;
}

export interface MarkdownSnippet {
  id: string;
  label: string;
  content: string;
}

const DEFAULT_MD_SNIPPETS: MarkdownSnippet[] = [
  {
    id: "acta",
    label: "Acta de reunión",
    content: "## Acta de reunión\n\n- **Fecha:** \n- **Participantes:** \n- **Temas tratados:** \n- **Acuerdos y próximos pasos:**\n  - [ ] \n",
  },
  {
    id: "respuesta",
    label: "Respuesta estándar",
    content: "Hola,\n\nGracias por comunicarte. Recibimos tu consulta y quedamos atentos ante cualquier duda.\n\nSaludos cordiales,\n",
  },
  {
    id: "firma",
    label: "Firma profesional",
    content: "\n---\n**Nombre y Apellido** · Área / Estudio  \nTel.: · Correo: ",
  },
  {
    id: "tabla",
    label: "Tabla resumen 3×2",
    content: "\n| Concepto | Cantidad | Importe |\n| --- | ---: | ---: |\n| Ítem 1 | 1 | $ 0,00 |\n| Ítem 2 | 1 | $ 0,00 |\n",
  },
];

const SNIPPETS_STORAGE_KEY = "palta_md_snippets_v1";
const MD_SPLIT_RATIO_KEY = "palta_md_split_ratio";

export function loadMarkdownSnippets(): MarkdownSnippet[] {
  try {
    const raw = globalThis.localStorage?.getItem(SNIPPETS_STORAGE_KEY);
    if (!raw) return [...DEFAULT_MD_SNIPPETS];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.filter(
        (s: unknown): s is MarkdownSnippet =>
          Boolean(s) &&
          typeof s === "object" &&
          typeof (s as Record<string, unknown>).label === "string" &&
          typeof (s as Record<string, unknown>).content === "string"
      );
    }
  } catch {
    // ignore storage errors
  }
  return [...DEFAULT_MD_SNIPPETS];
}

export function saveMarkdownSnippets(list: MarkdownSnippet[]): void {
  try {
    globalThis.localStorage?.setItem(SNIPPETS_STORAGE_KEY, JSON.stringify(list.slice(0, 30)));
  } catch {
    // ignore storage errors
  }
}

/** Fase 7 #318: Inline Find & Replace bar (`Ctrl+H`) shared by textarea and markdown-editor. */
function attachFindReplaceBar(
  doc: Document,
  textarea: HTMLTextAreaElement,
  onChanged: () => void
): { bar: HTMLElement; open: () => void; toggle: () => void } {
  const bar = doc.createElement("div");
  bar.className = "editor-find-bar inline-actions";
  bar.setAttribute("role", "search");
  bar.setAttribute("aria-label", "Buscar y reemplazar");
  bar.hidden = true;

  const findIn = doc.createElement("input");
  findIn.type = "text";
  findIn.className = "editor-find-input";
  findIn.placeholder = "Buscar…";
  findIn.setAttribute("aria-label", "Texto a buscar");

  const replIn = doc.createElement("input");
  replIn.type = "text";
  replIn.className = "editor-replace-input";
  replIn.placeholder = "Reemplazar por…";
  replIn.setAttribute("aria-label", "Texto de reemplazo");

  const caseLbl = doc.createElement("label");
  caseLbl.className = "inline-option";
  const caseCb = doc.createElement("input");
  caseCb.type = "checkbox";
  caseLbl.append(caseCb, doc.createTextNode("Aa"));
  caseLbl.title = "Distinguir mayúsculas y minúsculas";

  const countOut = doc.createElement("span");
  countOut.className = "muted editor-find-count";

  const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const countMatches = () => {
    const q = findIn.value;
    if (!q) {
      countOut.textContent = "";
      return 0;
    }
    const flags = caseCb.checked ? "g" : "gi";
    const matches = textarea.value.match(new RegExp(escapeRe(q), flags));
    const n = matches ? matches.length : 0;
    countOut.textContent = `${n} coinc.`;
    return n;
  };

  const btnReplaceOne = doc.createElement("button");
  btnReplaceOne.type = "button";
  btnReplaceOne.className = "btn btn-sm";
  btnReplaceOne.textContent = "Reemplazar";
  btnReplaceOne.addEventListener("click", () => {
    const q = findIn.value;
    if (!q) return;
    const re = new RegExp(escapeRe(q), caseCb.checked ? "" : "i");
    if (re.test(textarea.value)) {
      textarea.value = textarea.value.replace(re, replIn.value);
      onChanged();
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      countMatches();
    }
  });

  const btnReplaceAll = doc.createElement("button");
  btnReplaceAll.type = "button";
  btnReplaceAll.className = "btn btn-sm btn-primary";
  btnReplaceAll.textContent = "Reemplazar todo";
  btnReplaceAll.addEventListener("click", () => {
    const q = findIn.value;
    if (!q) return;
    const re = new RegExp(escapeRe(q), caseCb.checked ? "g" : "gi");
    const next = textarea.value.replace(re, replIn.value);
    if (next !== textarea.value) {
      textarea.value = next;
      onChanged();
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    }
    countMatches();
  });

  const btnClose = doc.createElement("button");
  btnClose.type = "button";
  btnClose.className = "btn btn-sm btn-ghost";
  btnClose.textContent = "×";
  btnClose.setAttribute("aria-label", "Cerrar buscador");
  btnClose.addEventListener("click", () => {
    bar.hidden = true;
    textarea.focus();
  });

  findIn.addEventListener("input", countMatches);
  caseCb.addEventListener("change", countMatches);
  bar.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      bar.hidden = true;
      textarea.focus();
    }
  });

  bar.append(findIn, replIn, caseLbl, btnReplaceOne, btnReplaceAll, countOut, btnClose);

  const open = () => {
    bar.hidden = false;
    const sel = textarea.value.slice(textarea.selectionStart ?? 0, textarea.selectionEnd ?? 0);
    if (sel && !sel.includes("\n") && !findIn.value) findIn.value = sel;
    countMatches();
    findIn.focus();
  };
  const toggle = () => {
    if (bar.hidden) open();
    else {
      bar.hidden = true;
      textarea.focus();
    }
  };

  textarea.addEventListener("keydown", (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "h") {
      e.preventDefault();
      open();
    }
  });

  return { bar, open, toggle };
}

/**
 * Multiline textarea with live character & word counter, spellcheck toggle (#317), and Ctrl+H find/replace (#318).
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
    spellcheck?: boolean;
  }
): TextControlHandle {
  const wrap = doc.createElement("div");
  wrap.className = "text-control";

  const textarea = doc.createElement("textarea");
  textarea.id = id;
  textarea.name = name;
  textarea.rows = opts.rows ?? 4;
  textarea.lang = "es-AR";
  textarea.spellcheck = opts.spellcheck !== false;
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

  const findReplace = attachFindReplaceBar(doc, textarea, updateStats);

  const footRow = doc.createElement("div");
  footRow.className = "inline-actions textarea-tools-row";
  const btnSpell = doc.createElement("button");
  btnSpell.type = "button";
  btnSpell.className = "btn btn-sm btn-ghost";
  btnSpell.textContent = textarea.spellcheck ? "Ortografía es-AR ✓" : "Ortografía desactivada";
  btnSpell.setAttribute("aria-pressed", textarea.spellcheck ? "true" : "false");
  btnSpell.addEventListener("click", () => {
    textarea.spellcheck = !textarea.spellcheck;
    btnSpell.setAttribute("aria-pressed", textarea.spellcheck ? "true" : "false");
    btnSpell.textContent = textarea.spellcheck ? "Ortografía es-AR ✓" : "Ortografía desactivada";
  });
  const btnFind = doc.createElement("button");
  btnFind.type = "button";
  btnFind.className = "btn btn-sm btn-ghost";
  btnFind.textContent = "Buscar/Reemplazar (Ctrl+H)";
  btnFind.addEventListener("click", findReplace.toggle);
  footRow.append(counter, btnSpell, btnFind);

  wrap.append(findReplace.bar, textarea, footRow);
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
 * Structured Markdown editor with formatting toolbar, live side-by-side safe preview,
 * scroll sync (#31), distraction-free fullscreen (#32), and Ctrl+B/I/K shortcuts (#33).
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
    spellcheck?: boolean;
    wordGoal?: number;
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
  textarea.lang = "es-AR";
  textarea.spellcheck = opts.spellcheck !== false;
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
    const paras = countParagraphs(textarea.value);
    const mins = Math.max(1, Math.ceil(words / 200));
    // Fase 8 #368: Include paragraph count + live selection word/char stats when text is selected
    const selStart = textarea.selectionStart ?? 0;
    const selEnd = textarea.selectionEnd ?? 0;
    const selPart =
      selEnd > selStart
        ? (() => {
            const frag = textarea.value.slice(selStart, selEnd);
            return ` · Selección: ${countWords(frag)} pal., ${frag.length} car.`;
          })()
        : "";
    stats.textContent = `${words} palabra(s) · ${chars} caracteres · ${paras} párrafo(s) · ~${mins} min de lectura${selPart}`;
  };
  textarea.addEventListener("select", updateStats);
  textarea.addEventListener("keyup", updateStats);
  textarea.addEventListener("mouseup", updateStats);

  const onContentChanged = () => {
    updateStats();
    syncPreview();
  };

  // Fase 5 #216: In-session recent draft history snapshots (up to 10) to recover lost paragraphs
  interface DraftRevision {
    at: string;
    value: string;
    words: number;
  }
  const sessionDrafts: DraftRevision[] = [];
  let draftListEl: HTMLElement | null = null;
  let draftCountBadge: HTMLElement | null = null;

  const renderDraftHistoryMenu = () => {
    if (!draftListEl) return;
    draftListEl.replaceChildren();
    if (draftCountBadge) {
      draftCountBadge.textContent = sessionDrafts.length > 0 ? ` (${sessionDrafts.length})` : "";
    }
    if (sessionDrafts.length === 0) {
      const empty = doc.createElement("span");
      empty.className = "muted";
      empty.textContent = "Todavía no hay borradores previos en esta sesión.";
      draftListEl.appendChild(empty);
      return;
    }
    for (let i = sessionDrafts.length - 1; i >= 0; i -= 1) {
      const rev = sessionDrafts[i];
      const itemBtn = doc.createElement("button");
      itemBtn.type = "button";
      itemBtn.className = "btn btn-sm btn-ghost md-draft-item";
      const snippet = rev.value.replace(/\s+/g, " ").trim().slice(0, 38) || "(vacío)";
      itemBtn.textContent = `${rev.at} · ${rev.words} pal. · ${snippet}`;
      itemBtn.addEventListener("click", () => {
        pushUndoSnapshot();
        textarea.value = rev.value;
        onContentChanged();
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
      draftListEl.appendChild(itemBtn);
    }
  };

  const recordSessionDraft = (force = false) => {
    const cur = textarea.value;
    const last = sessionDrafts[sessionDrafts.length - 1];
    if (last && last.value === cur) return;
    // Save when significant delta (>= 20 chars changed) or forced
    if (!force && last && Math.abs(cur.length - last.value.length) < 20) return;
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    const ss = String(now.getSeconds()).padStart(2, "0");
    sessionDrafts.push({
      at: `${hh}:${mm}:${ss}`,
      value: cur,
      words: countWords(cur),
    });
    if (sessionDrafts.length > 10) sessionDrafts.shift();
    renderDraftHistoryMenu();
  };
  recordSessionDraft(true);

  // Fase 4 #166: Undo/redo history stack preserving clean Ctrl+Z / Ctrl+Y across toolbar actions
  interface EditorSnapshot {
    value: string;
    start: number;
    end: number;
  }
  const undoStack: EditorSnapshot[] = [];
  const redoStack: EditorSnapshot[] = [];
  const pushUndoSnapshot = () => {
    const snap: EditorSnapshot = {
      value: textarea.value,
      start: textarea.selectionStart ?? textarea.value.length,
      end: textarea.selectionEnd ?? textarea.value.length,
    };
    const prev = undoStack[undoStack.length - 1];
    if (prev && prev.value === snap.value) return;
    undoStack.push(snap);
    if (undoStack.length > 80) undoStack.shift();
    redoStack.length = 0;
  };
  const applySnapshot = (snap: EditorSnapshot) => {
    textarea.value = snap.value;
    textarea.focus();
    textarea.setSelectionRange(snap.start, snap.end);
    onContentChanged();
  };
  const replaceRangeWithUndo = (
    start: number,
    end: number,
    replacement: string,
    nextSelStart: number,
    nextSelEnd: number
  ) => {
    pushUndoSnapshot();
    textarea.focus();
    textarea.setSelectionRange(start, end);
    let usedNative = false;
    try {
      if (typeof doc.execCommand === "function") {
        usedNative = doc.execCommand("insertText", false, replacement);
      }
    } catch {
      usedNative = false;
    }
    if (!usedNative) {
      textarea.value = `${textarea.value.slice(0, start)}${replacement}${textarea.value.slice(end)}`;
    }
    textarea.setSelectionRange(nextSelStart, nextSelEnd);
    onContentChanged();
  };

  const applyWrap = (prefix: string, suffix: string, fallback: string) => {
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;
    const selected = textarea.value.slice(start, end) || fallback;
    const replacement = `${prefix}${selected}${suffix}`;
    const cursorStart = start + prefix.length;
    replaceRangeWithUndo(start, end, replacement, cursorStart, cursorStart + selected.length);
  };

  const actions: Array<{ label: string; title: string; run: () => void }> = [
    { label: "H2", title: "Encabezado", run: () => applyWrap("## ", "", "Título") },
    { label: "Negrita", title: "Negrita (Ctrl+B)", run: () => applyWrap("**", "**", "texto") },
    { label: "Cursiva", title: "Cursiva (Ctrl+I)", run: () => applyWrap("*", "*", "texto") },
    { label: "Código", title: "Código en línea", run: () => applyWrap("`", "`", "código") },
    { label: "Lista", title: "Lista con viñetas", run: () => applyWrap("- ", "", "elemento") },
    { label: "Tarea", title: "Lista de tareas", run: () => applyWrap("- [ ] ", "", "tarea") },
    { label: "Cita", title: "Cita", run: () => applyWrap("> ", "", "cita") },
    {
      label: "Enlace",
      title: "Insertar enlace HTTPS (Ctrl+K)",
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

  // Fase 4 #168: Guided N×M Markdown table inserter
  const tablePickerWrap = doc.createElement("details");
  tablePickerWrap.className = "md-table-picker";
  const tableSum = doc.createElement("summary");
  tableSum.className = "btn btn-sm";
  tableSum.textContent = "Tabla";
  tableSum.title = "Insertar tabla Markdown (N×M)";
  const tablePop = doc.createElement("div");
  tablePop.className = "md-table-popover inline-actions";
  const colsIn = doc.createElement("input");
  colsIn.type = "number";
  colsIn.min = "1";
  colsIn.max = "8";
  colsIn.value = "3";
  colsIn.style.width = "52px";
  colsIn.setAttribute("aria-label", "Columnas de la tabla");
  const rowsIn = doc.createElement("input");
  rowsIn.type = "number";
  rowsIn.min = "1";
  rowsIn.max = "12";
  rowsIn.value = "2";
  rowsIn.style.width = "52px";
  rowsIn.setAttribute("aria-label", "Filas de la tabla");
  const btnInsertTable = doc.createElement("button");
  btnInsertTable.type = "button";
  btnInsertTable.className = "btn btn-sm btn-primary";
  btnInsertTable.textContent = "Insertar";
  btnInsertTable.addEventListener("click", () => {
    const cCount = Math.max(1, Math.min(8, parseInt(colsIn.value, 10) || 3));
    const rCount = Math.max(1, Math.min(12, parseInt(rowsIn.value, 10) || 2));
    const hdr = `| ${Array.from({ length: cCount }, (_, i) => `Col ${i + 1}`).join(" | ")} |`;
    const sep = `| ${Array.from({ length: cCount }, () => "---").join(" | ")} |`;
    const bodyRows = Array.from(
      { length: rCount },
      () => `| ${Array.from({ length: cCount }, () => "dato").join(" | ")} |`
    );
    const mdTable = `\n${[hdr, sep, ...bodyRows].join("\n")}\n`;
    const pos = textarea.selectionStart ?? textarea.value.length;
    replaceRangeWithUndo(pos, textarea.selectionEnd ?? pos, mdTable, pos + 1, pos + mdTable.length);
    tablePickerWrap.open = false;
  });
  tablePop.append(
    doc.createTextNode("Cols:"),
    colsIn,
    doc.createTextNode("Filas:"),
    rowsIn,
    btnInsertTable
  );
  tablePickerWrap.append(tableSum, tablePop);
  toolbar.appendChild(tablePickerWrap);

  // Fase 5 #216: In-session draft revisions dropdown
  const draftsWrap = doc.createElement("details");
  draftsWrap.className = "md-drafts-picker";
  const draftsSum = doc.createElement("summary");
  draftsSum.className = "btn btn-sm";
  draftsSum.title = "Recuperar borradores recientes de esta sesión";
  draftsSum.append(doc.createTextNode("Borradores"));
  draftCountBadge = doc.createElement("span");
  draftsSum.appendChild(draftCountBadge);
  draftListEl = doc.createElement("div");
  draftListEl.className = "md-drafts-popover stack";
  draftsWrap.append(draftsSum, draftListEl);
  renderDraftHistoryMenu();
  toolbar.appendChild(draftsWrap);

  textarea.addEventListener("input", () => recordSessionDraft(false));
  textarea.addEventListener("blur", () => recordSessionDraft(true));

  // Fase 6 #268: Typewriter scrolling mode keeps active line vertically centered
  let typewriterMode = false;
  const btnTypewriter = doc.createElement("button");
  btnTypewriter.type = "button";
  btnTypewriter.className = "btn btn-sm";
  btnTypewriter.textContent = "Máquina de escribir";
  btnTypewriter.title = "Mantener centrada la línea actual al redactar";
  btnTypewriter.setAttribute("aria-pressed", "false");
  const centerActiveLine = () => {
    if (!typewriterMode) return;
    const pos = textarea.selectionStart ?? 0;
    const lineIdx = textarea.value.slice(0, pos).split("\n").length - 1;
    const totalLines = Math.max(1, textarea.value.split("\n").length);
    const approxLineHeight =
      textarea.scrollHeight > 0 ? textarea.scrollHeight / totalLines : 22;
    const targetTop = Math.max(
      0,
      lineIdx * approxLineHeight - textarea.clientHeight / 2 + approxLineHeight / 2
    );
    textarea.scrollTop = targetTop;
  };
  btnTypewriter.addEventListener("click", () => {
    typewriterMode = !typewriterMode;
    btnTypewriter.setAttribute("aria-pressed", typewriterMode ? "true" : "false");
    btnTypewriter.classList.toggle("active", typewriterMode);
    textarea.classList.toggle("typewriter-active", typewriterMode);
    if (typewriterMode) centerActiveLine();
  });
  textarea.addEventListener("input", centerActiveLine);
  textarea.addEventListener("keyup", centerActiveLine);
  textarea.addEventListener("click", centerActiveLine);
  toolbar.appendChild(btnTypewriter);

  // Fase 10 #468: Paragraph Focus Mode dimming surrounding paragraphs in preview/editor
  let focusModeOn = false;
  const btnFocus = doc.createElement("button");
  btnFocus.type = "button";
  btnFocus.className = "btn btn-sm md-focus-btn";
  btnFocus.textContent = "Enfoque";
  btnFocus.title = "Modo enfoque de párrafo (atenúa el resto del documento)";
  btnFocus.setAttribute("aria-pressed", "false");
  const syncFocusHighlight = () => {
    wrap.classList.toggle("is-focus-mode", focusModeOn);
    if (!focusModeOn) return;
    const pos = textarea.selectionStart ?? 0;
    const paraIdx = Math.max(0, textarea.value.slice(0, pos).split(/\n\s*\n/).length - 1);
    const blocks = Array.from(preview.children) as HTMLElement[];
    blocks.forEach((b, i) => b.classList.toggle("is-active-para", i === paraIdx));
  };
  btnFocus.addEventListener("click", () => {
    focusModeOn = !focusModeOn;
    btnFocus.setAttribute("aria-pressed", focusModeOn ? "true" : "false");
    btnFocus.classList.toggle("active", focusModeOn);
    syncFocusHighlight();
  });
  textarea.addEventListener("keyup", syncFocusHighlight);
  textarea.addEventListener("click", syncFocusHighlight);
  toolbar.appendChild(btnFocus);

  // Fase 10 #469: Optional word count goal progress bar
  let wordGoal =
    typeof opts.wordGoal === "number"
      ? Math.max(0, Math.round(opts.wordGoal))
      : 0;
  const goalWrap = doc.createElement("div");
  goalWrap.className = "md-word-goal-wrap inline-actions";
  goalWrap.hidden = wordGoal <= 0;
  const goalBar = doc.createElement("progress");
  goalBar.className = "md-word-goal-bar";
  const goalLbl = doc.createElement("span");
  goalLbl.className = "muted md-word-goal-label";
  goalWrap.append(goalBar, goalLbl);

  const syncWordGoal = () => {
    if (wordGoal <= 0) {
      goalWrap.hidden = true;
      return;
    }
    const curWords = countWords(textarea.value);
    goalWrap.hidden = false;
    goalBar.max = wordGoal;
    goalBar.value = Math.min(wordGoal, curWords);
    const pct = Math.min(100, Math.round((curWords / wordGoal) * 100));
    goalLbl.textContent = `Meta: ${curWords} / ${wordGoal} palabras (${pct}%)`;
  };
  const btnGoal = doc.createElement("button");
  btnGoal.type = "button";
  btnGoal.className = "btn btn-sm md-goal-btn";
  btnGoal.textContent = "Meta pal.";
  btnGoal.title = "Definir meta de palabras con barra de progreso";
  btnGoal.addEventListener("click", () => {
    const raw = doc.defaultView?.prompt?.(
      "Meta de palabras (0 para desactivar):",
      String(wordGoal || 500)
    );
    if (raw === null || raw === undefined) return;
    wordGoal = Math.max(0, Math.floor(Number(raw) || 0));
    syncWordGoal();
  });
  toolbar.appendChild(btnGoal);
  textarea.addEventListener("input", syncWordGoal);
  syncWordGoal();

  // Fase 9 #419: Quick download of Markdown draft as local `.md` file
  const btnDownloadMd = doc.createElement("button");
  btnDownloadMd.type = "button";
  btnDownloadMd.className = "btn btn-sm md-download-btn";
  btnDownloadMd.textContent = "Descargar .md";
  btnDownloadMd.title = "Guardar una copia local de este borrador Markdown (.md)";
  btnDownloadMd.addEventListener("click", () => {
    const safeName = `${name.replace(/[^a-z0-9_-]+/gi, "-").toLowerCase() || "borrador"}.md`;
    const blob = new Blob([textarea.value], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = doc.createElement("a");
    a.href = url;
    a.download = safeName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    btnDownloadMd.textContent = ".md descargado ✓";
    setTimeout(() => {
      btnDownloadMd.textContent = "Descargar .md";
    }, 1500);
  });
  toolbar.appendChild(btnDownloadMd);

  // Fase 7 #316: Personal text snippets menu + slash `/` trigger
  const snippetsWrap = doc.createElement("details");
  snippetsWrap.className = "md-snippets-picker";
  const snippetsSum = doc.createElement("summary");
  snippetsSum.className = "btn btn-sm";
  snippetsSum.textContent = "Snippets /";
  snippetsSum.title = "Insertar plantillas de texto rápido (o escribí / en el editor)";
  const snippetsPop = doc.createElement("div");
  snippetsPop.className = "md-drafts-popover stack";

  const slashMenu = doc.createElement("div");
  slashMenu.className = "md-slash-menu stack";
  slashMenu.setAttribute("role", "listbox");
  slashMenu.setAttribute("aria-label", "Insertar snippet");
  slashMenu.hidden = true;

  const insertSnippetText = (content: string, stripSlashPrefix = false) => {
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;
    const replaceStart =
      stripSlashPrefix && start > 0 && textarea.value[start - 1] === "/" ? start - 1 : start;
    replaceRangeWithUndo(
      replaceStart,
      end,
      content,
      replaceStart + content.length,
      replaceStart + content.length
    );
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    snippetsWrap.open = false;
    slashMenu.hidden = true;
  };

  const renderSnippetsMenus = () => {
    const list = loadMarkdownSnippets();
    snippetsPop.replaceChildren();
    slashMenu.replaceChildren();
    for (const sn of list) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm btn-ghost md-snippet-item";
      btn.textContent = sn.label;
      btn.addEventListener("click", () => insertSnippetText(sn.content, false));
      snippetsPop.appendChild(btn);

      const sBtn = doc.createElement("button");
      sBtn.type = "button";
      sBtn.className = "btn btn-sm btn-ghost md-snippet-item";
      sBtn.setAttribute("role", "option");
      sBtn.textContent = `/${sn.id} — ${sn.label}`;
      sBtn.addEventListener("click", () => insertSnippetText(sn.content, true));
      slashMenu.appendChild(sBtn);
    }

    const addRow = doc.createElement("div");
    addRow.className = "stack md-snippet-add";
    const lblIn = doc.createElement("input");
    lblIn.type = "text";
    lblIn.placeholder = "Nuevo snippet (nombre)…";
    const txtIn = doc.createElement("input");
    txtIn.type = "text";
    txtIn.placeholder = "Texto del snippet…";
    const btnAdd = doc.createElement("button");
    btnAdd.type = "button";
    btnAdd.className = "btn btn-sm btn-primary";
    btnAdd.textContent = "Guardar snippet";
    btnAdd.addEventListener("click", () => {
      const label = lblIn.value.trim();
      const content = txtIn.value;
      if (!label || !content.trim()) return;
      const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "snippet";
      const cur = loadMarkdownSnippets().filter((s) => s.id !== slug);
      cur.push({ id: slug, label, content });
      saveMarkdownSnippets(cur);
      renderSnippetsMenus();
    });
    addRow.append(lblIn, txtIn, btnAdd);
    snippetsPop.appendChild(addRow);
  };
  renderSnippetsMenus();
  snippetsWrap.append(snippetsSum, snippetsPop);
  toolbar.appendChild(snippetsWrap);

  // Open slash snippet menu when user types `/` at start of line or after whitespace
  textarea.addEventListener("input", () => {
    const pos = textarea.selectionStart ?? 0;
    const before = textarea.value.slice(0, pos);
    const showSlash = /(^|\s)\/$/.test(before);
    slashMenu.hidden = !showSlash;
  });

  // Fase 7 #317: Spellcheck toggle (`es-AR`) in Markdown toolbar
  const btnMdSpell = doc.createElement("button");
  btnMdSpell.type = "button";
  btnMdSpell.className = "btn btn-sm";
  btnMdSpell.textContent = textarea.spellcheck ? "Ortografía ✓" : "Ortografía";
  btnMdSpell.title = "Activar o desactivar corrector ortográfico es-AR";
  btnMdSpell.setAttribute("aria-pressed", textarea.spellcheck ? "true" : "false");
  btnMdSpell.addEventListener("click", () => {
    textarea.spellcheck = !textarea.spellcheck;
    btnMdSpell.setAttribute("aria-pressed", textarea.spellcheck ? "true" : "false");
    btnMdSpell.textContent = textarea.spellcheck ? "Ortografía ✓" : "Ortografía";
  });
  toolbar.appendChild(btnMdSpell);

  // Fase 7 #318: Inline Find & Replace (`Ctrl+H`) in Markdown editor
  const findReplace = attachFindReplaceBar(doc, textarea, onContentChanged);
  const btnMdFind = doc.createElement("button");
  btnMdFind.type = "button";
  btnMdFind.className = "btn btn-sm";
  btnMdFind.textContent = "Buscar (Ctrl+H)";
  btnMdFind.title = "Buscar y reemplazar texto (Ctrl+H)";
  btnMdFind.addEventListener("click", findReplace.toggle);
  toolbar.appendChild(btnMdFind);

  // Fase 8 #369: "Limpiar formato" button converts residual HTML / rich formatting into clean Markdown
  const btnCleanFormat = doc.createElement("button");
  btnCleanFormat.type = "button";
  btnCleanFormat.className = "btn btn-sm";
  btnCleanFormat.textContent = "Limpiar formato";
  btnCleanFormat.title = "Limpiar HTML o formato pegado y normalizar Markdown";
  btnCleanFormat.addEventListener("click", () => {
    const start = textarea.selectionStart ?? 0;
    const end = textarea.selectionEnd ?? 0;
    const targetText = end > start ? textarea.value.slice(start, end) : textarea.value;
    const cleaned = /<[a-z][\s\S]*>/i.test(targetText)
      ? htmlToCleanMarkdown(targetText)
      : targetText
          .replace(/\r\n/g, "\n")
          .replace(/[ \t]+\n/g, "\n")
          .replace(/\n{3,}/g, "\n\n")
          .trim();
    if (end > start) {
      replaceRangeWithUndo(start, end, cleaned, start, start + cleaned.length);
    } else {
      replaceRangeWithUndo(0, textarea.value.length, cleaned, 0, cleaned.length);
    }
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  toolbar.appendChild(btnCleanFormat);

  const spacer = doc.createElement("span");
  spacer.className = "toolbar-spacer";
  toolbar.appendChild(spacer);

  const modeGroup = doc.createElement("div");
  modeGroup.className = "md-mode-group";
  modeGroup.setAttribute("role", "group");
  modeGroup.setAttribute("aria-label", "Modo de vista");

  // Fase 4 #167: Clear 3-mode selector (Solo escritura / Dividida / Solo lectura)
  const modeDefs: Array<{ id: MarkdownEditorMode; label: string }> = [
    { id: "edit", label: "Solo escritura" },
    { id: "split", label: "Dividida" },
    { id: "preview", label: "Solo lectura" },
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

  // #32 Fullscreen distraction-free toggle + Fase 2 #68 Tab indent toggle
  let tabIndentsEnabled = true;
  const btnTabMode = doc.createElement("button");
  btnTabMode.type = "button";
  btnTabMode.className = "btn btn-sm";
  btnTabMode.textContent = "Tab indenta";
  btnTabMode.title = "Desactivar para usar Tab para mover el foco del teclado";
  btnTabMode.setAttribute("aria-pressed", "true");
  btnTabMode.addEventListener("click", () => {
    tabIndentsEnabled = !tabIndentsEnabled;
    btnTabMode.setAttribute("aria-pressed", tabIndentsEnabled ? "true" : "false");
  });
  toolbar.appendChild(btnTabMode);

  const btnFullscreen = doc.createElement("button");
  btnFullscreen.type = "button";
  btnFullscreen.className = "btn btn-sm";
  btnFullscreen.textContent = "Pantalla completa";
  btnFullscreen.setAttribute("aria-pressed", "false");
  const setFullscreen = (on: boolean) => {
    wrap.classList.toggle("is-fullscreen", on);
    btnFullscreen.setAttribute("aria-pressed", on ? "true" : "false");
    btnFullscreen.textContent = on ? "Salir" : "Pantalla completa";
  };
  btnFullscreen.addEventListener("click", () => {
    setFullscreen(!wrap.classList.contains("is-fullscreen"));
  });
  toolbar.appendChild(btnFullscreen);

  const prefixSelectedLines = (kind: "ul" | "ol" | "quote") => {
    const val = textarea.value;
    const start = textarea.selectionStart ?? 0;
    const end = textarea.selectionEnd ?? 0;
    const lineStart = val.lastIndexOf("\n", start - 1) + 1;
    const lineEndRaw = val.indexOf("\n", end);
    const lineEnd = lineEndRaw === -1 ? val.length : lineEndRaw;
    const block = val.slice(lineStart, lineEnd);
    const transformed = block
      .split("\n")
      .map((ln, idx) => {
        if (kind === "ol") return `${idx + 1}. ${ln}`;
        if (kind === "ul") return `- ${ln}`;
        return `> ${ln}`;
      })
      .join("\n");
    replaceRangeWithUndo(lineStart, lineEnd, transformed, lineStart, lineStart + transformed.length);
  };

  // #31 Synchronized scroll from textarea to preview in split mode
  textarea.addEventListener("scroll", () => {
    if (mode !== "split") return;
    const maxSrc = textarea.scrollHeight - textarea.clientHeight;
    const maxDst = preview.scrollHeight - preview.clientHeight;
    if (maxSrc > 0 && maxDst > 0) {
      preview.scrollTop = Math.round((textarea.scrollTop / maxSrc) * maxDst);
    }
  });

  // #33 + Fase 2 #66 (Ctrl+Shift+7/8, Ctrl+>), #67 (Enter list continuation), #68 (Tab/Shift+Tab indent)
  textarea.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Escape" && wrap.classList.contains("is-fullscreen")) {
      e.preventDefault();
      setFullscreen(false);
      return;
    }

    // Fase 2 #68: Tab / Shift+Tab indent & outdent when enabled
    if (e.key === "Tab" && tabIndentsEnabled) {
      e.preventDefault();
      const val = textarea.value;
      const start = textarea.selectionStart ?? 0;
      const end = textarea.selectionEnd ?? 0;
      const lineStart = val.lastIndexOf("\n", start - 1) + 1;
      const lineEndRaw = val.indexOf("\n", end);
      const lineEnd = lineEndRaw === -1 ? val.length : lineEndRaw;
      const lines = val.slice(lineStart, lineEnd).split("\n");
      const updated = lines
        .map((ln) => (e.shiftKey ? ln.replace(/^(\t| {1,2})/, "") : `  ${ln}`))
        .join("\n");
      textarea.value = `${val.slice(0, lineStart)}${updated}${val.slice(lineEnd)}`;
      if (start === end) {
        const delta = updated.length - (lineEnd - lineStart);
        const nextPos = Math.max(lineStart, start + delta);
        textarea.setSelectionRange(nextPos, nextPos);
      } else {
        textarea.setSelectionRange(lineStart, lineStart + updated.length);
      }
      onContentChanged();
      return;
    }

    // Fase 2 #67: Auto-continue Markdown lists on Enter
    if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
      const start = textarea.selectionStart ?? 0;
      const end = textarea.selectionEnd ?? 0;
      if (start === end) {
        const val = textarea.value;
        const lineStart = val.lastIndexOf("\n", start - 1) + 1;
        const currentLine = val.slice(lineStart, start);
        const taskM = currentLine.match(/^(\s*)([-*])\s+\[[ xX]\]\s+(.*)$/);
        const ulM = !taskM ? currentLine.match(/^(\s*)([-*])\s+(.*)$/) : null;
        const olM = currentLine.match(/^(\s*)(\d+)\.\s+(.*)$/);

        if (taskM || ulM || olM) {
          e.preventDefault();
          const contentAfterMarker = (taskM?.[3] ?? ulM?.[3] ?? olM?.[3] ?? "").trim();
          if (!contentAfterMarker) {
            // Empty list item -> exit list cleanly
            textarea.value = `${val.slice(0, lineStart)}${val.slice(start)}`;
            textarea.setSelectionRange(lineStart, lineStart);
          } else {
            let nextMarker = "";
            if (taskM) nextMarker = `${taskM[1]}${taskM[2]} [ ] `;
            else if (ulM) nextMarker = `${ulM[1]}${ulM[2]} `;
            else if (olM) nextMarker = `${olM[1]}${Number(olM[2]) + 1}. `;
            const insert = `\n${nextMarker}`;
            textarea.value = `${val.slice(0, start)}${insert}${val.slice(end)}`;
            const pos = start + insert.length;
            textarea.setSelectionRange(pos, pos);
          }
          onContentChanged();
          return;
        }
      }
    }

    if (e.ctrlKey || e.metaKey) {
      const k = e.key.toLowerCase();
      // Fase 4 #166: Undo / Redo for toolbar-driven edits
      if (k === "z" && !e.shiftKey && undoStack.length > 0) {
        e.preventDefault();
        redoStack.push({
          value: textarea.value,
          start: textarea.selectionStart ?? textarea.value.length,
          end: textarea.selectionEnd ?? textarea.value.length,
        });
        const prev = undoStack.pop()!;
        applySnapshot(prev);
        return;
      }
      if ((k === "y" || (k === "z" && e.shiftKey)) && redoStack.length > 0) {
        e.preventDefault();
        undoStack.push({
          value: textarea.value,
          start: textarea.selectionStart ?? textarea.value.length,
          end: textarea.selectionEnd ?? textarea.value.length,
        });
        const next = redoStack.pop()!;
        applySnapshot(next);
        return;
      }
      if (e.shiftKey && (e.key === "7" || e.code === "Digit7")) {
        e.preventDefault();
        prefixSelectedLines("ol");
        return;
      }
      if (e.shiftKey && (e.key === "8" || e.code === "Digit8")) {
        e.preventDefault();
        prefixSelectedLines("ul");
        return;
      }
      if (e.key === ">" || (e.shiftKey && e.key === ".")) {
        e.preventDefault();
        prefixSelectedLines("quote");
        return;
      }
      if (k === "b") {
        e.preventDefault();
        applyWrap("**", "**", "texto");
      } else if (k === "i") {
        e.preventDefault();
        applyWrap("*", "*", "texto");
      } else if (k === "k") {
        e.preventDefault();
        e.stopPropagation();
        applyWrap("[", "](https://ejemplo.org)", "enlace");
      }
    }
  });

  // Fase 1 #17 + Fase 8 #369: URL paste wrapping OR automatic rich HTML -> clean Markdown conversion
  textarea.addEventListener("paste", (e: ClipboardEvent) => {
    const start = textarea.selectionStart ?? 0;
    const end = textarea.selectionEnd ?? 0;
    const pastedPlain = e.clipboardData?.getData("text/plain")?.trim() ?? "";
    if (start < end && /^https?:\/\/\S+$/i.test(pastedPlain)) {
      const safeUrl = sanitizeLinkHref(pastedPlain);
      if (safeUrl) {
        e.preventDefault();
        const selected = textarea.value.slice(start, end);
        const before = textarea.value.slice(0, start);
        const after = textarea.value.slice(end);
        const replacement = `[${selected}](${safeUrl})`;
        textarea.value = `${before}${replacement}${after}`;
        textarea.setSelectionRange(start + replacement.length, start + replacement.length);
        onContentChanged();
        return;
      }
    }
    const pastedHtml = e.clipboardData?.getData("text/html") ?? "";
    if (pastedHtml && /<(h[1-4]|strong|b|em|i|ul|ol|li|a|blockquote|code)\b/i.test(pastedHtml)) {
      const cleaned = htmlToCleanMarkdown(pastedHtml);
      if (cleaned) {
        e.preventDefault();
        replaceRangeWithUndo(start, end, cleaned, start + cleaned.length, start + cleaned.length);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
  });

  // Fase 7 #305: Draggable split divider with persisted left/right proportion in localStorage
  const resizer = doc.createElement("div");
  resizer.className = "md-split-resizer";
  resizer.setAttribute("role", "separator");
  resizer.setAttribute("aria-orientation", "vertical");
  resizer.setAttribute("aria-label", "Ajustar proporción entre editor y vista previa");
  resizer.tabIndex = 0;

  const applySplitRatio = (ratio: number, persist: boolean) => {
    const clamped = Math.max(0.25, Math.min(0.75, ratio));
    workspace.style.setProperty("--md-split-left", `${(clamped * 100).toFixed(1)}%`);
    workspace.style.setProperty("--md-split-right", `${((1 - clamped) * 100).toFixed(1)}%`);
    if (persist) {
      try {
        globalThis.localStorage?.setItem(MD_SPLIT_RATIO_KEY, clamped.toFixed(3));
      } catch {
        // ignore storage errors
      }
    }
  };
  try {
    const saved = Number(globalThis.localStorage?.getItem(MD_SPLIT_RATIO_KEY));
    if (Number.isFinite(saved) && saved >= 0.25 && saved <= 0.75) {
      applySplitRatio(saved, false);
    }
  } catch {
    // ignore
  }
  resizer.addEventListener("mousedown", (ev: MouseEvent) => {
    ev.preventDefault();
    const rect = workspace.getBoundingClientRect();
    if (rect.width <= 0) return;
    const onMove = (mEv: MouseEvent) => {
      applySplitRatio((mEv.clientX - rect.left) / rect.width, true);
    };
    const onUp = () => {
      doc.removeEventListener("mousemove", onMove);
      doc.removeEventListener("mouseup", onUp);
    };
    doc.addEventListener("mousemove", onMove);
    doc.addEventListener("mouseup", onUp);
  });
  resizer.addEventListener("keydown", (e: KeyboardEvent) => {
    const cur = parseFloat(workspace.style.getPropertyValue("--md-split-left")) / 100 || 0.5;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      applySplitRatio(cur - 0.05, true);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      applySplitRatio(cur + 0.05, true);
    }
  });

  // Fase 12 #566 (WCAG 2.2 SC 2.5.7): 1-click split-ratio preset buttons (`30/70`, `50/50`, `70/30`)
  const splitPresets = doc.createElement("div");
  splitPresets.className = "md-split-presets inline-actions";
  splitPresets.setAttribute("role", "group");
  splitPresets.setAttribute("aria-label", "Proporción de paneles editor y vista previa");
  for (const [label, ratio] of [
    ["30/70", 0.3],
    ["50/50", 0.5],
    ["70/30", 0.7],
  ] as const) {
    const pBtn = doc.createElement("button");
    pBtn.type = "button";
    pBtn.className = "btn btn-sm btn-ghost md-split-preset-btn";
    pBtn.textContent = label;
    pBtn.title = `Ajustar proporción ${label} sin arrastrar`;
    pBtn.addEventListener("click", () => {
      applySplitRatio(ratio, true);
      if (mode !== "split") applyMode("split");
    });
    splitPresets.appendChild(pBtn);
  }
  toolbar.appendChild(splitPresets);

  // Fase 11 #519 (Fitts's Law): Contextual floating selection toolbar when text is selected
  const selectionToolbar = doc.createElement("div");
  selectionToolbar.className = "md-selection-toolbar";
  selectionToolbar.setAttribute("role", "toolbar");
  selectionToolbar.setAttribute("aria-label", "Formato rápido sobre texto seleccionado");
  selectionToolbar.hidden = true;
  const quickSelectionActions: Array<{ label: string; run: () => void }> = [
    { label: "B", run: () => applyWrap("**", "**", "texto") },
    { label: "I", run: () => applyWrap("*", "*", "texto") },
    { label: "Código", run: () => applyWrap("`", "`", "código") },
    { label: "Enlace", run: () => applyWrap("[", "](https://ejemplo.org)", "enlace") },
  ];
  for (const qa of quickSelectionActions) {
    const qb = doc.createElement("button");
    qb.type = "button";
    qb.className = "btn btn-sm md-quick-sel-btn";
    qb.textContent = qa.label;
    qb.addEventListener("mousedown", (ev) => ev.preventDefault());
    qb.addEventListener("click", () => {
      qa.run();
      syncSelectionToolbar();
    });
    selectionToolbar.appendChild(qb);
  }
  const syncSelectionToolbar = () => {
    const s = textarea.selectionStart ?? 0;
    const e = textarea.selectionEnd ?? 0;
    selectionToolbar.hidden = !(e > s && mode !== "preview");
  };
  textarea.addEventListener("select", syncSelectionToolbar);
  textarea.addEventListener("keyup", syncSelectionToolbar);
  textarea.addEventListener("mouseup", syncSelectionToolbar);

  textarea.addEventListener("input", onContentChanged);
  updateStats();
  applyMode(mode);

  workspace.append(textarea, resizer, preview);
  wrap.append(toolbar, findReplace.bar, selectionToolbar, slashMenu, workspace, goalWrap, stats);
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
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : "error de sintaxis";
        status.textContent = `JSON inválido: ${msg}`;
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
