/**
 * Fase 12 — Microinteracciones Accesibles, Diseño Adaptativo y WCAG 2.2 AA/AAA (`#551–#600`).
 *
 * Primitivas puras y de DOM (strict TypeScript, 0 `any`, 0 `innerHTML`):
 * - `#556`: Resaltado tipográfico de caracteres exactos en búsqueda difusa (`Ctrl+K`)
 * - `#558`: Retroalimentación visual `120 ms` al activar atajos globales (respetando `prefers-reduced-motion`)
 * - `#572` / `#574` / `#575`: Línea de tiempo de respaldos, tarjetas semáforo y fricción proporcional al riesgo
 * - `#578` / `#591`: Cálculo WCAG de luminancia relativa y contraste AA (`≥ 4.5:1`) / AAA (`≥ 7:1`)
 * - `#580`: Recordatorio de escala de grises en botones de exportación/impresión PDF
 * - `#581`: Vista previa en vivo «Antes → Después» de conversión decimal `,` ↔ `.` en CSV
 * - `#583`: Agrupación temporal (`Hoy`, `Esta semana`, `Anteriores`) de archivos exportados
 * - `#585`: Alerta de papelera privada `.trash/` > 20% de la cuota
 * - `#586` / `#587` / `#588` / `#590`: Permisos sin uso, comparador visual Antes/Después, diagnóstico saneado y tarjetas de catálogo
 * - `#594`: Restauración exacta de foco y selección de cursor al volver de modales o blur
 * - `#595`: Envoltorio y auditoría de `aria-hidden="true"` en símbolos decorativos Unicode
 */

import type { HostNetStats, InstalledModule } from "./ipc-types";

/** #556: Highlights matched query characters (accent-insensitive substring or fuzzy subsequence) safely via DOM nodes. */
export function renderHighlightedFuzzyMatch(
  doc: Document,
  label: string,
  rawQuery: string
): DocumentFragment {
  const frag = doc.createDocumentFragment();
  const cleanQuery = rawQuery.replace(/^[>@#?!]\s*/, "").trim();
  if (!cleanQuery) {
    frag.appendChild(doc.createTextNode(label));
    return frag;
  }

  const normalizeChar = (ch: string): string =>
    ch
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();

  const chars = Array.from(label);
  const normChars = chars.map(normalizeChar);
  const normLabel = normChars.join("");
  const terms = normalizeChar(cleanQuery)
    .split(/\s+/)
    .filter((t) => t.length > 0);
  const highlighted = new Set<number>();

  for (const term of terms) {
    const exactIdx = normLabel.indexOf(term);
    if (exactIdx !== -1) {
      for (let i = exactIdx; i < exactIdx + term.length && i < chars.length; i += 1) {
        highlighted.add(i);
      }
      continue;
    }
    // Subsequence fallback (e.g. "gast" -> "Gestor de Gastos" or acronym match)
    let ti = 0;
    const matchedIndices: number[] = [];
    for (let i = 0; i < normChars.length && ti < term.length; i += 1) {
      if (normChars[i] === term[ti]) {
        matchedIndices.push(i);
        ti += 1;
      }
    }
    if (ti === term.length) {
      for (const idx of matchedIndices) highlighted.add(idx);
    }
  }

  if (highlighted.size === 0) {
    frag.appendChild(doc.createTextNode(label));
    return frag;
  }

  let buf = "";
  let inMark = false;
  const flush = () => {
    if (!buf) return;
    if (inMark) {
      const m = doc.createElement("mark");
      m.className = "palette-match-char";
      m.textContent = buf;
      frag.appendChild(m);
    } else {
      frag.appendChild(doc.createTextNode(buf));
    }
    buf = "";
  };

  for (let i = 0; i < chars.length; i += 1) {
    const isHit = highlighted.has(i);
    if (isHit !== inMark) {
      flush();
      inMark = isHit;
    }
    buf += chars[i];
  }
  flush();
  return frag;
}

/** #558: Brief 120 ms visual feedback highlight when triggering a global shortcut (`Alt+1..9`, `Ctrl+R`, etc.). */
export function flashShortcutFeedback(el: HTMLElement | null): void {
  if (!el) return;
  const reduced =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduced) return;
  el.classList.remove("is-shortcut-flash");
  el.classList.add("is-shortcut-flash");
  setTimeout(() => {
    el.classList.remove("is-shortcut-flash");
  }, 140);
}

/** #572: Chronological visual timeline of restore points, migrations, GFS auto-backups & manual backups. */
export interface BackupTimelineEntry {
  timestamp: string;
  kind: "manual" | "auto" | "migration" | "restore";
  label: string;
  detail: string;
  status: "ok" | "warn";
}

export function renderBackupTimeline(
  doc: Document,
  entries: BackupTimelineEntry[]
): HTMLElement {
  const ol = doc.createElement("ol");
  ol.className = "backup-timeline";
  if (entries.length === 0) {
    const li = doc.createElement("li");
    li.className = "muted";
    li.textContent = "Todavía no hay puntos de restauración registrados en este perfil.";
    ol.appendChild(li);
    return ol;
  }
  const sorted = [...entries].sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, 12);
  const kindTag: Record<BackupTimelineEntry["kind"], string> = {
    manual: "Manual",
    auto: "Automático",
    migration: "Pre-migración",
    restore: "Restauración",
  };
  for (const item of sorted) {
    const li = doc.createElement("li");
    li.className = `backup-timeline-item tone-${item.status}`;
    const head = doc.createElement("div");
    head.className = "inline-actions";
    const badge = doc.createElement("span");
    badge.className = item.status === "warn" ? "badge badge-warn" : "badge";
    badge.textContent = kindTag[item.kind];
    const title = doc.createElement("strong");
    title.textContent = item.label;
    const dt = doc.createElement("span");
    dt.className = "muted tabular-nums";
    dt.textContent = item.timestamp.slice(0, 16).replace("T", " ");
    head.append(badge, title, dt);
    const sub = doc.createElement("div");
    sub.className = "muted";
    sub.textContent = item.detail;
    li.append(head, sub);
    ol.appendChild(li);
  }
  return ol;
}

/** #574: Executive 3-card traffic-light summary at top of "Mis datos" (Respaldo · Espacio · Integridad). */
export function renderDataExecutiveSummaryCards(
  doc: Document,
  summary: {
    backupLabel: string;
    backupTone: "ok" | "warn" | "none";
    spaceLabel: string;
    spacePct: number;
    integrityLabel: string;
    integrityOk: boolean;
  }
): HTMLElement {
  const grid = doc.createElement("div");
  grid.className = "data-exec-summary-grid";
  grid.setAttribute("aria-label", "Resumen ejecutivo de datos del perfil");

  const mkCard = (title: string, value: string, tone: "positive" | "warning" | "danger" | "neutral") => {
    const card = doc.createElement("article");
    card.className = `kpi-card tone-${tone}`;
    const lbl = doc.createElement("span");
    lbl.className = "kpi-label";
    lbl.textContent = title;
    const val = doc.createElement("strong");
    val.className = "kpi-value tabular-nums";
    val.style.fontSize = "1.02rem";
    val.textContent = value;
    card.append(lbl, val);
    return card;
  };

  const bakTone = summary.backupTone === "ok" ? "positive" : summary.backupTone === "warn" ? "warning" : "neutral";
  const spTone = summary.spacePct >= 85 ? "danger" : summary.spacePct >= 70 ? "warning" : "positive";
  const intTone = summary.integrityOk ? "positive" : "danger";

  grid.append(
    mkCard("Respaldo", summary.backupLabel, bakTone),
    mkCard("Espacio ocupado", summary.spaceLabel, spTone),
    mkCard("Integridad", summary.integrityLabel, intTone)
  );
  return grid;
}

/** #575: Adaptive confirmation friction proportional to operation risk level. */
export type RiskFrictionLevel = "none" | "single-click" | "typed-confirm";

export function getConfirmationFrictionLevel(
  risk: "reversible" | "moderate" | "irreversible"
): RiskFrictionLevel {
  if (risk === "reversible") return "none";
  if (risk === "moderate") return "single-click";
  return "typed-confirm";
}

/** Parses `#RGB` or `#RRGGBB` into `[r, g, b]` in `0..255`. Returns null if invalid. */
export function parseHexColor(hex: string): [number, number, number] | null {
  const cleaned = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    const r = parseInt(cleaned[0] + cleaned[0], 16);
    const g = parseInt(cleaned[1] + cleaned[1], 16);
    const b = parseInt(cleaned[2] + cleaned[2], 16);
    return [r, g, b];
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    const r = parseInt(cleaned.slice(0, 2), 16);
    const g = parseInt(cleaned.slice(2, 4), 16);
    const b = parseInt(cleaned.slice(4, 6), 16);
    return [r, g, b];
  }
  return null;
}

/** WCAG 2.x relative luminance (`0.0` black .. `1.0` white). */
export function relativeLuminance(rgb: [number, number, number]): number {
  const lin = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

/** #578 & #591: Computes exact WCAG contrast ratio (`1.0` .. `21.0`) between two hex colors. */
export function computeContrastRatio(fgHex: string, bgHex: string): number {
  const fg = parseHexColor(fgHex);
  const bg = parseHexColor(bgHex);
  if (!fg || !bg) return 1;
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
}

/** #578: Evaluates print accent color legibility against white paper (`#ffffff`) and grayscale printing. */
export function evaluateAccentPrintContrast(accentHex: string): {
  ratio: number;
  ok: boolean;
  message: string;
} {
  const ratio = computeContrastRatio(accentHex, "#ffffff");
  if (ratio >= 4.5) {
    return {
      ratio,
      ok: true,
      message: `Contraste impreso óptimo (${ratio}:1 sobre papel blanco y escala de grises).`,
    };
  }
  return {
    ratio,
    ok: false,
    message: `Contraste bajo sobre papel blanco (${ratio}:1 < 4.5:1). Elegí un tono más oscuro para que los encabezados se lean bien al imprimir o en blanco y negro.`,
  };
}

/** #580: Appends a non-intrusive grayscale reminder to PDF export/print buttons when grayscale mode is active. */
export function syncGrayscaleExportReminder(
  btn: HTMLButtonElement | null,
  baseLabel: string,
  grayscaleOn: boolean
): void {
  if (!btn) return;
  btn.textContent = grayscaleOn ? `${baseLabel} (escala de grises)` : baseLabel;
  btn.classList.toggle("is-grayscale-reminder", grayscaleOn);
}

/** #581: Live "Antes → Después" preview of 3 real CSV rows when toggling decimal separator conversion. */
export function buildDecimalConversionPreview(
  rows: string[][],
  colIndex: number,
  mode: "comma-to-dot" | "dot-to-comma",
  maxSamples = 3
): Array<{ before: string; after: string }> {
  const out: Array<{ before: string; after: string }> = [];
  for (const row of rows) {
    if (out.length >= maxSamples) break;
    const raw = String(row[colIndex] ?? "").trim();
    if (!raw || !/\d/.test(raw)) continue;
    let after = raw;
    if (mode === "comma-to-dot") {
      if (raw.includes(",") && raw.includes(".")) {
        after = raw.replace(/\./g, "").replace(",", ".");
      } else if (raw.includes(",")) {
        after = raw.replace(",", ".");
      }
    } else {
      if (raw.includes(".") && raw.includes(",")) {
        after = raw.replace(/,/g, "").replace(".", ",");
      } else if (raw.includes(".")) {
        after = raw.replace(".", ",");
      }
    }
    out.push({ before: raw, after });
  }
  return out;
}

/** #583: Groups session exported file records into "Hoy", "Esta semana", and "Anteriores". */
export interface ExportedFileRecord {
  name: string;
  atIso: string;
  sizeBytes?: number;
  kind?: string;
}

export function groupExportsByTimeBucket<T extends { atIso: string }>(
  items: T[],
  nowMs: number = Date.now()
): Array<{ bucket: "Hoy" | "Esta semana" | "Anteriores"; items: T[] }> {
  const nowDate = new Date(nowMs);
  const startOfToday = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate()
  ).getTime();
  const weekAgo = startOfToday - 6 * 86_400_000;

  const hoy: T[] = [];
  const semana: T[] = [];
  const anteriores: T[] = [];

  for (const item of items) {
    const ts = Date.parse(item.atIso);
    if (!Number.isNaN(ts) && ts >= startOfToday) hoy.push(item);
    else if (!Number.isNaN(ts) && ts >= weekAgo) semana.push(item);
    else anteriores.push(item);
  }

  const groups: Array<{ bucket: "Hoy" | "Esta semana" | "Anteriores"; items: T[] }> = [];
  if (hoy.length > 0) groups.push({ bucket: "Hoy", items: hoy });
  if (semana.length > 0) groups.push({ bucket: "Esta semana", items: semana });
  if (anteriores.length > 0) groups.push({ bucket: "Anteriores", items: anteriores });
  return groups;
}

/** #585: Flags when `.trash/` exceeds 20% of profile private storage quota and recommends selective cleanup. */
export function evaluateTrashQuotaWarning(
  trashBytes: number,
  privateQuotaMb: number
): { warn: boolean; pct: number; message: string } {
  if (privateQuotaMb <= 0 || trashBytes <= 0) {
    return { warn: false, pct: 0, message: "" };
  }
  const quotaBytes = privateQuotaMb * 1024 * 1024;
  const pct = Math.round((trashBytes / quotaBytes) * 100);
  if (pct > 20) {
    return {
      warn: true,
      pct,
      message: `La papelera privada ocupa el ${pct}% de tu cuota (${privateQuotaMb} MB). Conviene vaciar elementos viejos antes de que falte espacio.`,
    };
  }
  return { warn: false, pct, message: "" };
}

/** #586: Identifies granted permissions not recently exercised by an app so user can review/revoke them. */
export function findUnusedGrantedPermissions(
  mod: InstalledModule,
  hostStats: HostNetStats[]
): string[] {
  const unused: string[] = [];
  const contacted = new Set(hostStats.filter((h) => h.requests > 0).map((h) => h.host.toLowerCase()));
  const allowedHosts = [
    ...(mod.granted_scopes.net?.allowed_hosts ?? []),
    ...(mod.granted_scopes.net?.approved_user_hosts ?? []),
  ];
  for (const host of allowedHosts) {
    if (!contacted.has(host.toLowerCase())) {
      unused.push(`Dominio HTTPS «${host}» sin uso reciente`);
    }
  }
  return unused;
}

/** #587: Visual Antes / Después permission diff comparator on `.palta` upgrade. */
export function renderPermissionDiffVisual(
  doc: Document,
  previousVersion: string,
  nextVersion: string,
  added: string[],
  removed: string[]
): HTMLElement {
  const wrap = doc.createElement("div");
  wrap.className = "perm-diff-visual stack";

  const hdr = doc.createElement("strong");
  hdr.textContent = `Comparación de permisos: v${previousVersion} → v${nextVersion}`;
  wrap.appendChild(hdr);

  if (added.length === 0 && removed.length === 0) {
    const ok = doc.createElement("span");
    ok.className = "badge perm-diff-unchanged";
    ok.textContent = "Sin cambios de permisos respecto a la versión instalada";
    wrap.appendChild(ok);
    return wrap;
  }

  for (const perm of added) {
    const row = doc.createElement("div");
    row.className = "perm-diff-row perm-diff-added inline-actions";
    const chip = doc.createElement("span");
    chip.className = "badge badge-warn";
    chip.textContent = "+ Nuevo";
    const txt = doc.createElement("span");
    txt.textContent = perm;
    row.append(chip, txt);
    wrap.appendChild(row);
  }
  for (const perm of removed) {
    const row = doc.createElement("div");
    row.className = "perm-diff-row perm-diff-removed inline-actions";
    const chip = doc.createElement("span");
    chip.className = "badge perm-diff-ok";
    chip.textContent = "− Quitado";
    const txt = doc.createElement("span");
    txt.textContent = perm;
    row.append(chip, txt);
    wrap.appendChild(row);
  }
  return wrap;
}

/** #588: Produces sanitized, secret-free network/proxy diagnostic text ready to share with support. */
export function buildSanitizedNetworkDiagnostic(info: {
  moduleId: string;
  offlineMode: boolean;
  navigatorOnline: boolean;
  diagOutput: string;
  lanOutput?: string;
}): string {
  const redact = (raw: string) =>
    raw
      .replace(/authorization\s*:\s*bearer\s+\S+/gi, "Authorization: [REDACTADO]")
      .replace(/(authorization|bearer|token|api[_-]?key|password|secret)\s*[:=]\s*\S+/gi, "$1=[REDACTADO]")
      .replace(/https?:\/\/[^/\s:@]+:[^/\s@]+@/gi, "https://[REDACTADO]@");

  return [
    "=== Diagnóstico de conectividad paltaforma (saneado sin credenciales) ===",
    `Aplicación: ${info.moduleId}`,
    `Modo sin conexión manual: ${info.offlineMode ? "Sí" : "No"}`,
    `Red del sistema operativo: ${info.navigatorOnline ? "En línea" : "Sin conexión física"}`,
    `Resultado proxy/red: ${redact(info.diagOutput || "(sin ejecutar)")}`,
    ...(info.lanOutput ? [`Resultado LAN: ${redact(info.lanOutput)}`] : []),
  ].join("\n");
}

/** #590: Formats registry subscription card metadata (official vs internal badge + short readable pubkey). */
export function formatRegistryTrustCard(entry: {
  name: string;
  url: string;
  pubkey?: string;
  official?: boolean;
  lastCheckedIso?: string;
}): { trustBadge: string; shortPubkey: string; checkedLabel: string } {
  const isOfficial =
    entry.official === true || /martinvilu\.github\.io\/paltaforma/i.test(entry.url);
  const trustBadge = isOfficial ? "Catálogo oficial verificado" : "Catálogo interno verificado";
  const rawKey = (entry.pubkey ?? "").trim();
  const shortPubkey =
    rawKey.length > 16 ? `${rawKey.slice(0, 8)}…${rawKey.slice(-6)}` : rawKey || "Sin clave pública";
  const checkedLabel = entry.lastCheckedIso
    ? `Verificado ${entry.lastCheckedIso.slice(0, 16).replace("T", " ")}`
    : "Pendiente de verificación";
  return { trustBadge, shortPubkey, checkedLabel };
}

/** #591: Verifies WCAG AA (≥ 4.5:1) or AAA (≥ 7:1 for high-contrast) contrast on imported `theme.json`. */
export interface ThemeJsonTokens {
  bg?: string;
  surface?: string;
  text?: string;
  primary?: string;
  high_contrast?: boolean;
}

export function validateThemeJsonContrast(theme: ThemeJsonTokens): {
  valid: boolean;
  minRatioRequired: number;
  textOnBgRatio: number;
  textOnSurfaceRatio: number;
  issues: string[];
} {
  const bg = theme.bg || "#ffffff";
  const surface = theme.surface || bg;
  const text = theme.text || "#111827";
  const minRatioRequired = theme.high_contrast ? 7.0 : 4.5;
  const textOnBgRatio = computeContrastRatio(text, bg);
  const textOnSurfaceRatio = computeContrastRatio(text, surface);
  const issues: string[] = [];
  if (textOnBgRatio < minRatioRequired) {
    issues.push(
      `Contraste texto/fondo insuficiente (${textOnBgRatio}:1 < ${minRatioRequired}:1 requeridos).`
    );
  }
  if (textOnSurfaceRatio < minRatioRequired) {
    issues.push(
      `Contraste texto/superficie insuficiente (${textOnSurfaceRatio}:1 < ${minRatioRequired}:1 requeridos).`
    );
  }
  return {
    valid: issues.length === 0,
    minRatioRequired,
    textOnBgRatio,
    textOnSurfaceRatio,
    issues,
  };
}

/** #594: Captures and restores exact focused element + caret/selection range across modal dialogs & window blur. */
export function createFocusRestorationManager() {
  let savedEl: HTMLElement | null = null;
  let savedSelStart: number | null = null;
  let savedSelEnd: number | null = null;

  return {
    capture(doc: Document) {
      const active = doc.activeElement as HTMLElement | null;
      if (!active || active === doc.body || active === doc.documentElement) return;
      savedEl = active;
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
        try {
          savedSelStart = active.selectionStart;
          savedSelEnd = active.selectionEnd;
        } catch {
          savedSelStart = null;
          savedSelEnd = null;
        }
      } else {
        savedSelStart = null;
        savedSelEnd = null;
      }
    },
    restore(doc: Document): boolean {
      if (!savedEl || !doc.body.contains(savedEl)) return false;
      const target = savedEl;
      target.focus();
      if (
        (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) &&
        savedSelStart !== null &&
        savedSelEnd !== null
      ) {
        try {
          target.setSelectionRange(savedSelStart, savedSelEnd);
        } catch {
          // ignore input types that don't support setSelectionRange (e.g. number/email)
        }
      }
      return true;
    },
    clear() {
      savedEl = null;
      savedSelStart = null;
      savedSelEnd = null;
    },
  };
}

/** #595: Creates a decorative Unicode symbol span hidden from screen readers (`aria-hidden="true"`). */
export function wrapDecorativeSymbol(doc: Document, symbol: string): HTMLSpanElement {
  const span = doc.createElement("span");
  span.setAttribute("aria-hidden", "true");
  span.className = "deco-glyph";
  span.textContent = symbol;
  return span;
}

const DECORATIVE_GLYPH_RE = /[──▶◀▸▾•✓✗⚠⊘●←→↔]/;

/** #595: Audits an element subtree for standalone decorative glyph nodes missing `aria-hidden="true"`. */
export function findUnmarkedDecorativeGlyphNodes(root: ParentNode): HTMLElement[] {
  const offenders: HTMLElement[] = [];
  root.querySelectorAll<HTMLElement>("span, i").forEach((el) => {
    if (el.getAttribute("aria-hidden") === "true") return;
    if (el.children.length > 0) return;
    const txt = (el.textContent ?? "").trim();
    if (!txt || txt.length > 4) return;
    if (DECORATIVE_GLYPH_RE.test(txt) && !/[A-Za-z0-9]/.test(txt)) {
      offenders.push(el);
    }
  });
  return offenders;
}
