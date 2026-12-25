/**
 * Fase 11 — Heurísticas de Usabilidad, Jerarquía Visual y Flujo Cognitivo (`#501–#545`).
 *
 * Implementa primitivas puras y de DOM basadas en:
 * - 10 Heurísticas de Nielsen (H1 visibilidad, H2 lenguaje del usuario, H3 control/deshacer,
 *   H4 consistencia de CTA, H5 prevención de errores / forgiving inputs, H6 reconocimiento,
 *   H8 divulgación progresiva, H9 errores en 3 partes, H10 ayuda contextual).
 * - Ley de Hick, Ley de Fitts, Gestalt, Umbral de Doherty (< 400 ms con skeleton > 150 ms y CLS = 0)
 *   y WCAG 2.2 SC 2.4.11 (`Focus Not Obscured`) y SC 3.2.6 (`Consistent Help`).
 */

import type { GlobalSettings, InstallInspection } from "./ipc-types";

/** #501 (H4 Consistency): Ensures at most one `.btn-primary` CTA per action bar/footer. */
export function enforceSinglePrimaryCta(root: ParentNode): number {
  let demoted = 0;
  const groups = root.querySelectorAll<HTMLElement>(".dialog-actions, .view-actions-bar");
  groups.forEach((group) => {
    const primaries = Array.from(
      group.querySelectorAll<HTMLButtonElement>("button.btn-primary:not([hidden])")
    );
    if (primaries.length > 1) {
      // Keep the rightmost primary button in dialog footers (standard platform convention),
      // or the first primary button in top view action bars.
      const keepIdx = group.classList.contains("dialog-actions") ? primaries.length - 1 : 0;
      primaries.forEach((btn, idx) => {
        if (idx !== keepIdx) {
          btn.classList.remove("btn-primary");
          demoted += 1;
        }
      });
    }
  });
  return demoted;
}

/** #502 (H6 Recognition): Actionable empty state when launcher filters match 0 applications. */
export function renderActionableLauncherEmptyState(
  doc: Document,
  opts: {
    query: string;
    collection: string;
    category: string;
    statusFilter: string;
    onClearFilters: () => void;
    onInstall: () => void;
    onOpenCatalog: () => void;
  }
): HTMLElement {
  const card = doc.createElement("section");
  card.className = "empty-onboarding actionable-empty-state";
  card.setAttribute("role", "region");
  card.setAttribute("aria-label", "Sin resultados para los filtros actuales");

  const h = doc.createElement("h2");
  h.textContent = "No encontramos aplicaciones con esos filtros";

  const reasons: string[] = [];
  if (opts.query.trim()) reasons.push(`búsqueda «${opts.query.trim()}»`);
  if (opts.collection !== "ALL") reasons.push(`colección «${opts.collection}»`);
  if (opts.category !== "ALL") reasons.push(`categoría «${opts.category}»`);
  if (opts.statusFilter === "active") reasons.push("filtro «Solo activas»");
  if (opts.statusFilter === "favorites") reasons.push("filtro «Solo favoritas»");

  const desc = doc.createElement("p");
  desc.className = "muted";
  desc.textContent =
    reasons.length > 0
      ? `Ninguna aplicación instalada coincide con ${reasons.join(" + ")}. Podés limpiar los filtros o sumar una aplicación nueva.`
      : "Esta vista no tiene aplicaciones asignadas todavía. Podés instalar un paquete .palta o explorar el catálogo.";

  const actions = doc.createElement("div");
  actions.className = "inline-actions";

  const btnClear = doc.createElement("button");
  btnClear.type = "button";
  btnClear.className = "btn btn-primary";
  btnClear.textContent = "Limpiar filtros";
  btnClear.addEventListener("click", opts.onClearFilters);

  const btnInstall = doc.createElement("button");
  btnInstall.type = "button";
  btnInstall.className = "btn";
  btnInstall.textContent = "Instalar (.palta)";
  btnInstall.addEventListener("click", opts.onInstall);

  const btnCatalog = doc.createElement("button");
  btnCatalog.type = "button";
  btnCatalog.className = "btn btn-ghost";
  btnCatalog.textContent = "Explorar catálogo";
  btnCatalog.addEventListener("click", opts.onOpenCatalog);

  actions.append(btnClear, btnInstall, btnCatalog);
  card.append(h, desc, actions);
  return card;
}

/** #503 (Hick's Law / H8): Counts modified advanced host preferences for progressive disclosure badge. */
export function countModifiedAdvancedPrefs(s: Partial<GlobalSettings>): number {
  let count = 0;
  if (s.vim_navigation) count += 1;
  if (s.strict_privacy_confirm) count += 1;
  if (s.persist_encrypted_drafts) count += 1;
  if (s.persist_net_audit_7d) count += 1;
  if (s.toast_duration_mode && s.toast_duration_mode !== "4s") count += 1;
  if (s.do_not_disturb) count += 1;
  if (s.minimize_to_tray) count += 1;
  return count;
}

/** #504 (H8 Minimalism): Adaptive tab overflow (`Más ▾`) when views exceed maxVisibleTabs. */
export function syncAdaptiveTabsOverflow(
  doc: Document,
  tabsNav: HTMLElement,
  overflowBtn: HTMLButtonElement | null,
  overflowMenu: HTMLElement | null,
  views: Array<{ id: string; title?: string }>,
  currentViewId: string | null,
  onSelectIndex: (idx: number) => void,
  maxVisibleTabs = 6
): void {
  if (!overflowBtn || !overflowMenu) return;
  const tabButtons = Array.from(tabsNav.querySelectorAll<HTMLButtonElement>(":scope > button.tab-btn"));
  overflowMenu.replaceChildren();
  overflowMenu.hidden = true;
  overflowBtn.setAttribute("aria-expanded", "false");

  if (tabButtons.length <= maxVisibleTabs) {
    tabButtons.forEach((b) => {
      b.hidden = false;
    });
    overflowBtn.hidden = true;
    return;
  }

  let activeInsideOverflow = false;
  let activeOverflowTitle = "";
  tabButtons.forEach((btn, idx) => {
    const isOverflowed = idx >= maxVisibleTabs;
    btn.hidden = isOverflowed;
    if (isOverflowed) {
      const view = views[idx];
      const vId = String(view?.id ?? idx);
      const vTitle = String(view?.title ?? vId);
      const isCurrent = vId === currentViewId;
      if (isCurrent) {
        activeInsideOverflow = true;
        activeOverflowTitle = vTitle;
      }
      const item = doc.createElement("button");
      item.type = "button";
      item.className = isCurrent ? "context-menu-item is-active" : "context-menu-item";
      item.setAttribute("role", "menuitem");
      item.textContent = isCurrent ? `✓ ${vTitle}` : vTitle;
      item.addEventListener("click", () => {
        overflowMenu.hidden = true;
        overflowBtn.setAttribute("aria-expanded", "false");
        onSelectIndex(idx);
      });
      overflowMenu.appendChild(item);
    }
  });

  const hiddenCount = tabButtons.length - maxVisibleTabs;
  overflowBtn.hidden = false;
  overflowBtn.classList.toggle("is-active", activeInsideOverflow);
  overflowBtn.textContent = activeInsideOverflow
    ? `Más (${activeOverflowTitle}) ▾`
    : `Más (${hiddenCount}) ▾`;

  overflowBtn.onclick = (ev) => {
    ev.stopPropagation();
    const nextOpen = overflowMenu.hidden;
    overflowMenu.hidden = !nextOpen;
    overflowBtn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
  };
}

const DIALOG_HELP_COPY: Record<string, string> = {
  "install-dialog":
    "Revisás qué permisos solicita un paquete .palta antes de instalarlo. Nada se ejecuta ni accede a tus archivos hasta que aceptes.",
  "print-preview-dialog":
    "Previsualizás el documento generado con Typst antes de guardarlo en PDF o imprimirlo. Tus ajustes de membrete se guardan solo en el perfil actual.",
  "settings-dialog":
    "Gestionás permisos otorgados, respaldos .appbackup, archivos privados y perfiles de esta aplicación sin afectar a las demás.",
  "templates-dialog":
    "Editás y probás plantillas Typst (.typ) locales del perfil activo e importás paquetes @preview/* verificados por SHA-256.",
  "history-dialog":
    "Consultás los avisos recientes de la sesión, la salida de consola Python y el esquema declarativo de la vista abierta.",
  "host-prefs-dialog":
    "Configurás idioma, tema visual, atajos, respaldos automáticos y herramientas de diagnóstico locales de todo paltaforma.",
  "exchange-link-dialog":
    "Autorizás que la aplicación activa lea una fuente puntual de otra aplicación en modo estrictamente de solo lectura.",
  "registry-dialog":
    "Verificás catálogos firmados criptográficamente con minisign antes de descargar o actualizar aplicaciones.",
};

/** #505 (WCAG 2.2 SC 3.2.6 Consistent Help): Adds a consistent `?` contextual help button in dialog headers. */
export function installConsistentDialogHelp(doc: Document): number {
  let installed = 0;
  for (const [dlgId, helpText] of Object.entries(DIALOG_HELP_COPY)) {
    const dlg = doc.getElementById(dlgId);
    if (!dlg || dlg.querySelector(".dialog-consistent-help-btn")) continue;
    const h1 = dlg.querySelector("h1");
    if (!h1) continue;

    const helpPanelId = `${dlgId}-consistent-help`;
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-sm btn-ghost dialog-consistent-help-btn";
    btn.textContent = "?";
    btn.title = "Ayuda sobre esta ventana";
    btn.setAttribute("aria-label", "Ayuda contextual sobre esta ventana");
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-controls", helpPanelId);

    const panel = doc.createElement("p");
    panel.id = helpPanelId;
    panel.className = "dialog-consistent-help-box muted";
    panel.hidden = true;
    panel.textContent = helpText;

    btn.addEventListener("click", () => {
      const nextOpen = panel.hidden;
      panel.hidden = !nextOpen;
      btn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
    });

    if (h1.parentElement?.classList.contains("preview-dialog-head")) {
      h1.parentElement.appendChild(btn);
      h1.parentElement.insertAdjacentElement("afterend", panel);
    } else {
      const headRow = doc.createElement("div");
      headRow.className = "dialog-title-help-row";
      h1.replaceWith(headRow);
      headRow.append(h1, btn);
      headRow.insertAdjacentElement("afterend", panel);
    }
    installed += 1;
  }
  return installed;
}

const RESERVED_EDITING_SHORTCUTS: Record<string, string> = {
  "ctrl+c": "Copiar texto seleccionado",
  "ctrl+v": "Pegar del portapapeles",
  "ctrl+x": "Cortar texto seleccionado",
  "ctrl+z": "Deshacer edición",
  "ctrl+y": "Rehacer edición",
  "ctrl+a": "Seleccionar todo",
  "ctrl+f": "Buscar en la vista activa",
  "ctrl+s": "Guardar borrador",
  "ctrl+w": "Cerrar ventana del sistema",
};

export function normalizeShortcutKey(expr: string): string {
  const parts = expr
    .toLowerCase()
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return "";
  const mods = ["ctrl", "cmd", "alt", "shift"].filter((m) => parts.includes(m));
  const keys = parts.filter((p) => !["ctrl", "cmd", "alt", "shift"].includes(p));
  return [...mods, ...keys].join("+");
}

/** #508 (H5 Error prevention): Detects collisions with standard editing shortcuts or sibling slots. */
export function detectShortcutCollision(
  shortcuts: Record<string, string>,
  slotLabels: Record<string, string>
): string | null {
  const seen = new Map<string, string>();
  for (const [slot, raw] of Object.entries(shortcuts)) {
    const norm = normalizeShortcutKey(raw);
    if (!norm) continue;
    const label = slotLabels[slot] ?? slot;
    if (RESERVED_EDITING_SHORTCUTS[norm]) {
      return `El atajo «${raw.trim()}» en ${label} choca con «${RESERVED_EDITING_SHORTCUTS[norm]}». Elegí otra combinación (ej. con Shift o Alt).`;
    }
    const prevSlot = seen.get(norm);
    if (prevSlot) {
      return `El atajo «${raw.trim()}» está repetido entre «${prevSlot}» y «${label}».`;
    }
    seen.set(norm, label);
  }
  return null;
}

/** #509 (H1 System visibility): Human-readable numbered preview of macro steps before running. */
export function describeMacroSteps(steps: string[]): string[] {
  return steps
    .map((s) => s.trim())
    .filter(Boolean)
    .map((raw, idx) => {
      const low = raw.toLowerCase();
      if (low === "backup") return `${idx + 1}. Crear copia de seguridad automática del perfil activo`;
      if (low === "offline") return `${idx + 1}. Alternar el modo sin conexión global`;
      if (low === "print") return `${idx + 1}. Abrir vista previa o imprimir el último informe`;
      if (low === "diag" || low === "salud") return `${idx + 1}. Abrir panel de Salud y Preferencias del host`;
      if (low.startsWith("app:")) return `${idx + 1}. Abrir la aplicación «${raw.slice(4).trim()}»`;
      if (low.startsWith("tab:")) return `${idx + 1}. Cambiar a la pestaña «${raw.slice(4).trim()}»`;
      return `${idx + 1}. Ejecutar paso «${raw}»`;
    });
}

/** #512 (H5 Forgiving format inputs): Normalizes pasted amounts, numbers, tax IDs (CUIT), and dates. */
export function normalizeForgivingInput(
  raw: string,
  kind: "number" | "currency" | "tax_id" | "date"
): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  if (kind === "tax_id") {
    const digits = trimmed.replace(/\D+/g, "");
    if (digits.length === 11) {
      return `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10)}`;
    }
    return trimmed.replace(/\s+/g, "-");
  }

  if (kind === "date") {
    // Accept DD/MM/YYYY or DD-MM-YYYY and normalize to ISO YYYY-MM-DD
    const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(trimmed);
    if (dmy) {
      const dd = dmy[1].padStart(2, "0");
      const mm = dmy[2].padStart(2, "0");
      return `${dmy[3]}-${mm}-${dd}`;
    }
    return trimmed;
  }

  // "number" | "currency": strip currency symbols and spaces, reconcile es-AR / en-US separators
  let cleaned = trimmed.replace(/[A-Za-z$€£\s]+/g, "");
  const lastComma = cleaned.lastIndexOf(",");
  const lastDot = cleaned.lastIndexOf(".");
  if (lastComma > -1 && lastDot > -1) {
    if (lastComma > lastDot) {
      // 1.250,50 -> 1250.50
      cleaned = cleaned.replace(/\./g, "").replace(",", ".");
    } else {
      // 1,250.50 -> 1250.50
      cleaned = cleaned.replace(/,/g, "");
    }
  } else if (lastComma > -1) {
    // 1250,50 -> 1250.50
    cleaned = cleaned.replace(",", ".");
  }
  const num = Number(cleaned);
  return Number.isFinite(num) ? String(num) : trimmed;
}

/** #521 (H5 Prevention): Side-by-side impact summary table before restoring an `.appbackup`. */
export function renderBackupRestoreImpactSummary(
  doc: Document,
  liveCounts: Record<string, number> | undefined,
  backupCounts: Record<string, number> | undefined,
  createdAt?: string | null
): HTMLElement {
  const box = doc.createElement("div");
  box.className = "backup-impact-summary stack";
  const title = doc.createElement("strong");
  title.textContent = `Qué va a cambiar al restaurar${createdAt ? ` (respaldo del ${createdAt.slice(0, 16).replace("T", " ")})` : ""}:`;
  box.appendChild(title);

  const tables = Array.from(
    new Set([...Object.keys(liveCounts ?? {}), ...Object.keys(backupCounts ?? {})])
  ).sort();

  if (tables.length === 0) {
    const p = doc.createElement("p");
    p.className = "muted";
    p.textContent = "Se reemplazarán las bases SQLite y preferencias de este perfil (previa copia automática del estado actual).";
    box.appendChild(p);
    return box;
  }

  const tbl = doc.createElement("table");
  tbl.className = "data-table backup-impact-table";
  const thead = doc.createElement("thead");
  const htr = doc.createElement("tr");
  for (const col of ["Base / Tabla", "Registros actuales", "En el respaldo", "Diferencia"]) {
    const th = doc.createElement("th");
    th.textContent = col;
    htr.appendChild(th);
  }
  thead.appendChild(htr);

  const tbody = doc.createElement("tbody");
  for (const t of tables) {
    const cur = liveCounts?.[t] ?? 0;
    const bak = backupCounts?.[t] ?? 0;
    const diff = bak - cur;
    const tr = doc.createElement("tr");
    for (const val of [
      t,
      String(cur),
      String(bak),
      diff === 0 ? "Sin cambios (0)" : diff > 0 ? `+${diff} registro(s)` : `${diff} registro(s)`,
    ]) {
      const td = doc.createElement("td");
      td.textContent = val;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  tbl.append(thead, tbody);
  box.appendChild(tbl);
  return box;
}

/** #522 (H2 Real-world language): Semantic human-language backup age indicator. */
export function describeBackupFreshnessHuman(
  lastBackupIso: string | null | undefined,
  nowMs: number = Date.now()
): { label: string; tone: "ok" | "warn" | "none"; days: number | null } {
  if (!lastBackupIso) {
    return { label: "Sin respaldo todavía", tone: "none", days: null };
  }
  const ts = Date.parse(lastBackupIso);
  if (Number.isNaN(ts)) {
    return { label: "Fecha de respaldo desconocida", tone: "none", days: null };
  }
  const days = Math.max(0, Math.floor((nowMs - ts) / 86_400_000));
  if (days === 0) return { label: "Al día · respaldado hoy", tone: "ok", days };
  if (days === 1) return { label: "Al día · respaldado ayer", tone: "ok", days };
  if (days <= 14) return { label: `Al día · hace ${days} días`, tone: "ok", days };
  return { label: `Atención · hace ${days} días sin respaldo`, tone: "warn", days };
}

/** #524 (H9 Recovery): Preventive actionable card when SQLite quota exceeds 85%. */
export function renderQuotaPreventiveGuidance(
  doc: Document,
  pctUsed: number,
  onOptimize: () => void,
  onExportBackup: () => void
): HTMLElement | null {
  if (pctUsed < 85) return null;
  const card = doc.createElement("div");
  card.className = "warning-box quota-preventive-card stack";
  const head = doc.createElement("strong");
  head.textContent = `⚠ Estás usando el ${Math.round(pctUsed)}% del espacio SQLite asignado a este perfil`;
  const msg = doc.createElement("p");
  msg.style.margin = "0";
  msg.textContent =
    "Para evitar que futuras cargas fallen por falta de cuota, podés compactar el espacio libre con VACUUM o guardar una copia antes de depurar registros antiguos.";
  const acts = doc.createElement("div");
  acts.className = "inline-actions";
  const btnOpt = doc.createElement("button");
  btnOpt.type = "button";
  btnOpt.className = "btn btn-sm btn-primary";
  btnOpt.textContent = "Optimizar base ahora";
  btnOpt.addEventListener("click", onOptimize);
  const btnBak = doc.createElement("button");
  btnBak.type = "button";
  btnBak.className = "btn btn-sm";
  btnBak.textContent = "Guardar respaldo (.appbackup)";
  btnBak.addEventListener("click", onExportBackup);
  acts.append(btnOpt, btnBak);
  card.append(head, msg, acts);
  return card;
}

/** #528 (H9 Diagnostics): Translates raw Typst compiler errors into friendly actionable es-AR hints. */
export function translateTypstErrorToActionable(rawMsg: string): string {
  const low = rawMsg.toLowerCase();
  let hint = "";
  if (low.includes("unclosed delimiter") || low.includes("expected closing")) {
    hint = "Sugerencia: Revisá si quedó un paréntesis ')', corchete ']' o llave '}' sin cerrar cerca de esa línea.";
  } else if (low.includes("unknown variable")) {
    hint = "Sugerencia: Ese nombre no está definido. Si querés leer un dato enviado desde Python, usá #data.at(\"clave\", default: \"\").";
  } else if (low.includes("file not found") || low.includes("not found")) {
    hint = "Sugerencia: Verificá el nombre del archivo en /_assets/ o que el paquete @preview/* esté importado y autorizado.";
  } else if (low.includes("missing key") || low.includes("key not found")) {
    hint = "Sugerencia: Faltó una clave en los datos JSON de muestra; agregá default: \"\" en .at(\"clave\", default: \"\").";
  } else if (low.includes("unexpected") || low.includes("syntax")) {
    hint = "Sugerencia: Revisá la sintaxis Typst (#let, #set, #table) o abrí la 'Guía rápida Typst' debajo del editor.";
  }
  return hint ? `${rawMsg}\n💡 ${hint}` : rawMsg;
}

/** #529 (Hick's Law): Determines which print preview controls apply to the active template/paper. */
export function getRelevantPrintControlsForTemplate(
  templateId: string,
  paper: string
): { isThermalTicket: boolean; supportsDuplex: boolean; supportsTwoUp: boolean } {
  const isThermalTicket =
    paper === "ticket-80mm" ||
    paper === "ticket-58mm" ||
    templateId.includes("receipt");
  return {
    isThermalTicket,
    supportsDuplex: !isThermalTicket,
    supportsTwoUp: !isThermalTicket,
  };
}

/** #536 (H8 Layered consent): Executive summary badges above technical permissions on `.palta` install. */
export function renderLayeredConsentSummary(
  doc: Document,
  insp: InstallInspection
): HTMLElement {
  const box = doc.createElement("div");
  box.className = "layered-consent-summary inline-actions";
  const permsText = insp.permissions_summary.join(" ").toLowerCase();
  const hasNet =
    permsText.includes("https") ||
    permsText.includes("internet") ||
    permsText.includes("red") ||
    (insp.added_net_hosts?.length ?? 0) > 0;
  const hasSidecar = permsText.includes("sidecar");
  const hasFolders = permsText.includes("carpeta");

  const netChip = doc.createElement("span");
  netChip.className = hasNet ? "badge badge-warn" : "badge";
  netChip.textContent = hasNet ? "🌐 Conecta a dominios declarados" : "🔒 100% Local (sin internet)";
  box.appendChild(netChip);

  const dataChip = doc.createElement("span");
  dataChip.className = "badge";
  dataChip.textContent = "🗄 Datos aislados en tu equipo";
  box.appendChild(dataChip);

  if (hasFolders) {
    const fChip = doc.createElement("span");
    fChip.className = "badge badge-warn";
    fChip.textContent = "📁 Carpetas elegidas por vos";
    box.appendChild(fChip);
  }
  if (hasSidecar) {
    const sChip = doc.createElement("span");
    sChip.className = "badge badge-danger";
    sChip.textContent = "⚙ Usa binario auxiliar (sidecar)";
    box.appendChild(sChip);
  }
  return box;
}

/** #538 (H1 Visibility): Human-readable cache freshness indicator for cached HTTP responses. */
export function formatCacheFreshnessLabel(
  ageSecs: number | null | undefined,
  stale: boolean | null | undefined
): string {
  const secs = Math.max(0, Math.round(ageSecs ?? 0));
  const ageHuman =
    secs < 60
      ? "menos de 1 min"
      : secs < 3600
        ? `${Math.floor(secs / 60)} min`
        : `${Math.floor(secs / 3600)} h`;
  return stale
    ? `Desde caché local (${ageHuman} · copia vencida en modo offline)`
    : `Actualizado hace ${ageHuman} · desde caché local`;
}

/** #540 (H9 Recovery): Plain-language OS keychain unlock/setup instructions by platform. */
export function getKeychainSetupGuide(userAgent: string): string {
  const low = userAgent.toLowerCase();
  if (low.includes("win")) {
    return "Abrí el «Administrador de credenciales de Windows» en el Panel de control y verificá que tu sesión de usuario tenga permisos para guardar credenciales genéricas.";
  }
  if (low.includes("mac")) {
    return "Abrí «Acceso a Llaveros» (Keychain Access), verificá que el llavero 'inicio de sesión' esté desbloqueado y aceptá el acceso cuando macOS lo solicite.";
  }
  return "En Linux necesitás un servicio Secret Service activo (ej. `gnome-keyring-daemon` o `KWallet`). Instalá `gnome-keyring` / `libsecret` e iniciá sesión gráfica para habilitarlo.";
}

/**
 * #541 (Doherty Threshold + modern-web-guidance `aria-busy="true"` pattern):
 * Activates a zero-CLS (`CLS = 0`) skeleton state only if loading exceeds `delayMs` (150 ms),
 * avoiding flicker on instant operations while keeping assistive announcements clean.
 */
export function createDelayedSkeletonController(
  container: HTMLElement,
  statusEl?: HTMLElement | null,
  delayMs = 150
) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let active = false;
  let lastMessage = "";

  return {
    start(message = "Cargando vista…") {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        active = true;
        container.classList.add("skeleton");
        container.setAttribute("aria-busy", "true");
        if (statusEl) {
          const nextMsg = message === lastMessage ? `${message}\u00A0` : message;
          lastMessage = nextMsg;
          statusEl.textContent = nextMsg;
        }
      }, delayMs);
    },
    finish() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (active) {
        active = false;
        container.classList.remove("skeleton");
        container.removeAttribute("aria-busy");
      }
      if (statusEl) {
        statusEl.textContent = "";
      }
    },
  };
}

/** #542 (H9 Canonical 3-part error): What happened + Probable cause + Direct resolution step. */
export function formatCanonicalThreePartError(rawMessage: string): {
  what: string;
  cause: string;
  action: string;
  formatted: string;
} {
  const clean = rawMessage.trim() || "Ocurrió un problema inesperado.";
  const low = clean.toLowerCase();

  if (low.includes("e_offline") || low.includes("sin conexión") || low.includes("offline")) {
    return {
      what: "No se pudo completar la consulta en línea.",
      cause: "El modo sin conexión está activo o el equipo no tiene internet en este momento.",
      action: "Desactivá 'Sin conexión' en la barra inferior o continuá trabajando con tus datos locales.",
      formatted: `${clean} — Causa: equipo o perfil sin conexión. Acción sugerida: revisá el botón 'En línea' en la barra inferior.`,
    };
  }
  if (low.includes("e_quota_exceeded") || low.includes("cuota") || low.includes("límite")) {
    return {
      what: "Se alcanzó el límite de espacio asignado.",
      cause: "La base de datos o los archivos del perfil llegaron al tope permitido en el manifiesto.",
      action: "Abrí Ajustes → Mis datos y ejecutá 'Optimizar base de datos (VACUUM)' o limpiá adjuntos antiguos.",
      formatted: `${clean} — Causa: cuota de almacenamiento alcanzada. Acción sugerida: optimizá la base en Ajustes → Mis datos.`,
    };
  }
  if (low.includes("e_permission_denied") || low.includes("permiso") || low.includes("modo seguro")) {
    return {
      what: "Operación bloqueada por permisos de seguridad.",
      cause: "La aplicación está en Modo seguro de solo lectura o el permiso fue revocado en Ajustes.",
      action: "Revisá Ajustes → Configuración y permisos o salí del Modo seguro si querés guardar cambios.",
      formatted: `${clean} — Causa: permiso no otorgado o Modo seguro activo. Acción sugerida: revisá Ajustes de la aplicación.`,
    };
  }
  if (low.includes("timeout") || low.includes("tiempo límite") || low.includes("tardó")) {
    return {
      what: "La operación tardó más tiempo del esperado.",
      cause: "El servidor remoto demoró en responder o la consulta procesó demasiados registros.",
      action: "Usá 'Reintentar' o aumentá el timeout de red de esta app en Ajustes (hasta 60 s).",
      formatted: `${clean} — Causa: tiempo de espera agotado. Acción sugerida: reintentá o ampliá el timeout en Ajustes.`,
    };
  }
  return {
    what: clean,
    cause: "La acción devolvió un aviso durante su ejecución.",
    action: "Tus datos en pantalla se conservaron intactos; revisá Mensajes y consola si necesitás más detalle.",
    formatted: clean.includes("Acción sugerida:")
      ? clean
      : `${clean} · Tus cambios en pantalla siguen intactos (ver Mensajes y consola para detalle).`,
  };
}

/** #545 (H1 Visibility): Stage-by-stage verbalized progress during Pyodide cold/warm startup. */
export function formatPyodideBootStage(stage: 1 | 2 | 3, appName: string): string {
  if (stage === 1) return `1/3 Cargando motor Python local para ${appName}…`;
  if (stage === 2) return `2/3 Verificando paquetes y entorno aislado…`;
  return `3/3 Iniciando vistas de ${appName}…`;
}
