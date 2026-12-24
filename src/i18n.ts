/**
 * Shell Internationalization (i18n), Independent Regional Number/Currency Formatting,
 * and Localized Relative Time Formatting (Fase 8 #351, #352, #371).
 *
 * Default native locale: `es-AR` (español argentino rioplatense con voseo).
 * Supported UI locales: `es-AR`, `es-ES`, `en`, `pt-BR`.
 */

export type UiLocale = "es-AR" | "es-ES" | "en" | "pt-BR";
export type RegionalNumberLocale = "es-AR" | "en-US" | "es-ES" | "pt-BR";
export type CurrencyCode = "ARS" | "USD" | "EUR" | "BRL";

export interface RegionalFormatConfig {
  numberLocale: RegionalNumberLocale;
  currency: CurrencyCode;
  weekStartsOn: 0 | 1; // 0 = Sunday, 1 = Monday
}

let activeUiLocale: UiLocale = "es-AR";
let activeRegional: RegionalFormatConfig = {
  numberLocale: "es-AR",
  currency: "ARS",
  weekStartsOn: 1,
};

const DICTIONARIES: Record<UiLocale, Record<string, string>> = {
  "es-AR": {
    "topbar.apps": "Apps",
    "topbar.palette": "Paleta (Ctrl+K)",
    "topbar.prefs": "Preferencias",
    "topbar.install": "Instalar (.palta)",
    "topbar.templates": "Plantillas",
    "topbar.print": "Imprimir",
    "topbar.settings": "Ajustes",
    "launcher.heading": "Aplicaciones instaladas",
    "launcher.search_placeholder": "Buscar aplicaciones por nombre, categoría o palabra clave...",
    "status.ready": "Listo",
    "status.online": "● En línea",
    "status.offline": "⊘ Sin conexión",
    "status.lock": "🔒 Bloquear",
    "status.messages": "Mensajes y consola",
    "prefs.title": "Preferencias de paltaforma",
    "prefs.save": "Guardar preferencias",
    "settings.title": "Ajustes de la aplicación",
    "palette.placeholder": "Buscá sin tildes · Prefijos: > acciones, @ perfiles, # vistas, ? ajustes, ! diagnóstico",
    "palette.empty": "No encontramos resultados para tu búsqueda.",
  },
  "es-ES": {
    "topbar.apps": "Aplicaciones",
    "topbar.palette": "Paleta (Ctrl+K)",
    "topbar.prefs": "Preferencias",
    "topbar.install": "Instalar (.palta)",
    "topbar.templates": "Plantillas",
    "topbar.print": "Imprimir",
    "topbar.settings": "Ajustes",
    "launcher.heading": "Aplicaciones instaladas",
    "launcher.search_placeholder": "Buscar aplicaciones por nombre, categoría o palabra clave...",
    "status.ready": "Listo",
    "status.online": "● En línea",
    "status.offline": "⊘ Sin conexión",
    "status.lock": "🔒 Bloquear",
    "status.messages": "Mensajes y consola",
    "prefs.title": "Preferencias de paltaforma",
    "prefs.save": "Guardar preferencias",
    "settings.title": "Ajustes de la aplicación",
    "palette.placeholder": "Busca sin tildes · Prefijos: > acciones, @ perfiles, # vistas, ? ajustes, ! diagnóstico",
    "palette.empty": "No se encontraron resultados para tu búsqueda.",
  },
  en: {
    "topbar.apps": "Apps",
    "topbar.palette": "Palette (Ctrl+K)",
    "topbar.prefs": "Preferences",
    "topbar.install": "Install (.palta)",
    "topbar.templates": "Templates",
    "topbar.print": "Print",
    "topbar.settings": "Settings",
    "launcher.heading": "Installed applications",
    "launcher.search_placeholder": "Search applications by name, category, or keyword...",
    "status.ready": "Ready",
    "status.online": "● Online",
    "status.offline": "⊘ Offline",
    "status.lock": "🔒 Lock",
    "status.messages": "Messages & console",
    "prefs.title": "paltaforma Preferences",
    "prefs.save": "Save preferences",
    "settings.title": "Application settings",
    "palette.placeholder": "Search commands · Prefixes: > actions, @ profiles, # views, ? settings, ! diagnostics",
    "palette.empty": "No matching commands found.",
  },
  "pt-BR": {
    "topbar.apps": "Apps",
    "topbar.palette": "Paleta (Ctrl+K)",
    "topbar.prefs": "Preferências",
    "topbar.install": "Instalar (.palta)",
    "topbar.templates": "Modelos",
    "topbar.print": "Imprimir",
    "topbar.settings": "Configurações",
    "launcher.heading": "Aplicativos instalados",
    "launcher.search_placeholder": "Buscar aplicativos por nome, categoria ou palavra-chave...",
    "status.ready": "Pronto",
    "status.online": "● Online",
    "status.offline": "⊘ Offline",
    "status.lock": "🔒 Bloquear",
    "status.messages": "Mensagens e console",
    "prefs.title": "Preferências do paltaforma",
    "prefs.save": "Salvar preferências",
    "settings.title": "Configurações do aplicativo",
    "palette.placeholder": "Busque comandos · Prefixos: > ações, @ perfis, # abas, ? ajustes, ! diagnóstico",
    "palette.empty": "Nenhum resultado encontrado.",
  },
};

export function normalizeUiLocale(raw?: string | null): UiLocale {
  if (raw === "es-ES" || raw === "en" || raw === "pt-BR") return raw;
  return "es-AR";
}

export function setUiLocale(locale: UiLocale): void {
  activeUiLocale = normalizeUiLocale(locale);
}

export function getUiLocale(): UiLocale {
  return activeUiLocale;
}

export function t(key: string, locale: UiLocale = activeUiLocale): string {
  return DICTIONARIES[locale]?.[key] ?? DICTIONARIES["es-AR"][key] ?? key;
}

export function setRegionalFormatConfig(cfg: Partial<RegionalFormatConfig>): void {
  if (
    cfg.numberLocale === "es-AR" ||
    cfg.numberLocale === "en-US" ||
    cfg.numberLocale === "es-ES" ||
    cfg.numberLocale === "pt-BR"
  ) {
    activeRegional.numberLocale = cfg.numberLocale;
  }
  if (
    cfg.currency === "ARS" ||
    cfg.currency === "USD" ||
    cfg.currency === "EUR" ||
    cfg.currency === "BRL"
  ) {
    activeRegional.currency = cfg.currency;
  }
  if (cfg.weekStartsOn === 0 || cfg.weekStartsOn === 1) {
    activeRegional.weekStartsOn = cfg.weekStartsOn;
  }
}

export function getRegionalFormatConfig(): RegionalFormatConfig {
  return { ...activeRegional };
}

/** Fase 8 #352: Formats numbers respecting independent regional separator preference. */
export function formatNumberRegional(
  value: number,
  locale: RegionalNumberLocale = activeRegional.numberLocale,
  maxFractionDigits = 2
): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: maxFractionDigits }).format(value);
}

/** Fase 8 #352: Formats currency respecting independent regional locale & currency code. */
export function formatCurrencyRegional(
  value: number,
  currency: CurrencyCode | string = activeRegional.currency,
  locale: RegionalNumberLocale = activeRegional.numberLocale
): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency || activeRegional.currency,
    maximumFractionDigits: 2,
  }).format(value);
}

/** Fase 8 #371: Localized human-friendly relative timestamps via `Intl.RelativeTimeFormat`. */
export function formatRelativeTimeLocalized(
  isoDate: string | number | Date,
  locale: UiLocale = activeUiLocale,
  nowMs: number = Date.now()
): string {
  const targetMs =
    isoDate instanceof Date
      ? isoDate.getTime()
      : typeof isoDate === "number"
        ? isoDate
        : Date.parse(isoDate);
  if (!Number.isFinite(targetMs)) return "";
  const diffSec = Math.round((targetMs - nowMs) / 1000);
  const absSec = Math.abs(diffSec);

  try {
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    if (absSec < 60) return rtf.format(diffSec, "second");
    const diffMin = Math.round(diffSec / 60);
    if (Math.abs(diffMin) < 60) return rtf.format(diffMin, "minute");
    const diffHr = Math.round(diffSec / 3600);
    if (Math.abs(diffHr) < 24) return rtf.format(diffHr, "hour");
    const diffDays = Math.round(diffSec / 86400);
    if (Math.abs(diffDays) < 30) {
      if (diffDays === -1) {
        const hm = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(
          new Date(targetMs)
        );
        return `${rtf.format(-1, "day")} ${locale === "en" ? "at" : "a las"} ${hm}`;
      }
      return rtf.format(diffDays, "day");
    }
    const diffMonths = Math.round(diffDays / 30);
    if (Math.abs(diffMonths) < 12) return rtf.format(diffMonths, "month");
    return rtf.format(Math.round(diffDays / 365), "year");
  } catch {
    return new Date(targetMs).toLocaleDateString(locale);
  }
}

/** Fase 8 #351: Applies translated strings to elements annotated with `data-i18n` / `data-i18n-placeholder`. */
export function applyI18nToDocument(doc: Document, locale: UiLocale = activeUiLocale): void {
  setUiLocale(locale);
  doc.documentElement.lang = locale;
  for (const el of Array.from(doc.querySelectorAll<HTMLElement>("[data-i18n]"))) {
    const key = el.dataset.i18n;
    if (key) el.textContent = t(key, locale);
  }
  for (const el of Array.from(doc.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]"))) {
    const key = el.dataset.i18nPlaceholder;
    if (key) el.placeholder = t(key, locale);
  }
}
