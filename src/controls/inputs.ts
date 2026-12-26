/**
 * Data Entry Controls & Declarative JSON Schema Form Renderer (TCB).
 *
 * Phase 3 / Category 3 QoL enhancements (#21–#24):
 * - #21 Inline per-field validation with Rioplatense Argentine Spanish messages + aria-invalid
 * - #22 Automatic in-memory session form draft saving & restoration across view switches
 * - #23 "Limpiar formulario" button with accessible two-step inline confirmation
 * - #24 Keyboard form submission via Ctrl+Enter / Cmd+Enter from any input or editor
 */

import {
  clearFormDraft,
  getFormDraftSavedAt,
  loadFormDraft,
  saveFormDraft,
} from "./drafts";
import { normalizeForgivingInput } from "../fase11-ux";
import { buildDecimalConversionPreview } from "../fase12-a11y";
import {
  createCodeEditorControl,
  createMarkdownEditorControl,
  createTextareaControl,
  renderSafeMarkdown,
} from "./text-editor";

export interface PickedFilePayload {
  file_handle: string;
  display_name: string;
  extension: string;
  size_bytes: number;
  mime_guess: string;
  picked_at_ms?: number;
}

export interface CsvPreviewData {
  display_name: string;
  delimiter: string;
  detected_encoding: string;
  detected_date_format?: string | null;
  headers: string[];
  rows: string[][];
}

// Fase 2 #65: Keep last successfully submitted payload per form draftKey
const lastSubmittedPayloads = new Map<string, Record<string, unknown>>();

export function clearLastSubmittedPayloads(): void {
  lastSubmittedPayloads.clear();
}

/** Fase 3 #113: Parses an es-AR formatted currency string (`$ 1.234,50` or `1234.50`) into a clean number. */
export function parseCurrencyAr(raw: string): number | "" {
  const cleaned = raw.replace(/[^\d,.-]/g, "").trim();
  if (!cleaned) return "";
  // If both '.' and ',' appear, '.' is thousands separator and ',' is decimal
  if (cleaned.includes(",") && cleaned.includes(".")) {
    const normalized = cleaned.replace(/\./g, "").replace(",", ".");
    const n = Number(normalized);
    return Number.isFinite(n) ? n : "";
  }
  if (cleaned.includes(",")) {
    const normalized = cleaned.replace(",", ".");
    const n = Number(normalized);
    return Number.isFinite(n) ? n : "";
  }
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : "";
}

export function formatCurrencyAr(val: number, currency = "ARS"): string {
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency,
    maximumFractionDigits: 2,
  }).format(val);
}

function normalizeSearchStr(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

export interface FilePickerHost {
  pickOpen(extensions?: string[], multiple?: boolean): Promise<PickedFilePayload | PickedFilePayload[] | null>;
  release(fileHandle: string): Promise<void>;
  previewCsv?(
    fileHandle: string,
    opts?: { delimiter?: string; encoding?: string }
  ): Promise<CsvPreviewData | null>;
}

export interface DeclarativeFormOptions {
  draftKey?: string;
  autoFocusFirst?: boolean;
  /** Fase 11 #534: Explicit explanation when write/import submission is disabled (e.g. Safe Mode / archived profile). */
  disabledReason?: string;
  onDirtyChange?: (dirty: boolean) => void;
  onAutocomplete?: (
    action: string,
    query: string
  ) => Promise<Array<string | { value: string; label?: string }>>;
  onRegisterDropTarget?: (
    el: HTMLElement,
    accept: string[] | undefined,
    applyFiles: (files: PickedFilePayload[]) => void
  ) => void;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Fase 7 #314: Parses tab-separated (TSV) or CSV spreadsheet text pasted from Excel / Google Sheets. */
export function parseTsvTable(raw: string): { headers: string[]; rows: string[][] } {
  const lines = raw
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };
  const sep = lines[0].includes("\t") ? "\t" : lines[0].includes(";") ? ";" : ",";
  const splitLine = (ln: string) => ln.split(sep).map((cell) => cell.trim());
  const headers = splitLine(lines[0]);
  const rows = lines.slice(1).map((ln) => {
    const cells = splitLine(ln);
    while (cells.length < headers.length) cells.push("");
    return cells.slice(0, headers.length);
  });
  return { headers, rows };
}

/** Fase 10 #482: Converts decimal separators (`,` <-> `.`) safely on numeric tokens inside CSV rows. */
export function convertCsvDecimalSeparator(
  csvText: string,
  mode: "comma_to_dot" | "dot_to_comma"
): string {
  const lines = csvText.replace(/\r\n/g, "\n").split("\n");
  const sep = lines[0]?.includes(";") ? ";" : ",";
  return lines
    .map((line, lineIdx) => {
      if (lineIdx === 0 || !line.trim()) return line;
      return line
        .split(sep)
        .map((cell) => {
          const t = cell.trim();
          if (mode === "comma_to_dot" && /^-?\d{1,3}(\.\d{3})*,\d+$|^-?\d+,\d+$/.test(t)) {
            return t.replace(/\./g, "").replace(",", ".");
          }
          if (mode === "dot_to_comma" && /^-?\d+\.\d+$/.test(t)) {
            return t.replace(".", ",");
          }
          return cell;
        })
        .join(sep);
    })
    .join("\n");
}

/** Fase 10 #483: Generates a ready-to-fill sample CSV string from declared expected columns. */
export function buildSampleCsvFromColumns(columns: string[]): string {
  const cols = columns.length > 0 ? columns : ["fecha", "concepto", "monto"];
  const exampleRow = cols.map((c) => {
    const low = c.toLowerCase();
    if (low.includes("fecha") || low.includes("date")) return "2026-12-24";
    if (low.includes("monto") || low.includes("importe") || low.includes("precio") || low.includes("amount")) {
      return "1500.50";
    }
    if (low.includes("cant") || low.includes("qty")) return "1";
    return `Ejemplo ${c}`;
  });
  return `${cols.join(",")}\n${exampleRow.join(",")}\n`;
}

function createTagsControl(
  doc: Document,
  id: string,
  initial: string[],
  onChange: () => void
): { element: HTMLElement; getValue: () => string[]; setValue: (next: string[]) => void } {
  const wrap = doc.createElement("div");
  wrap.className = "tags-control";

  const chipList = doc.createElement("div");
  chipList.className = "tags-list";

  const inputRow = doc.createElement("div");
  inputRow.className = "tags-input-row";

  const input = doc.createElement("input");
  input.type = "text";
  input.id = id;
  input.placeholder = "Escribí una etiqueta y presioná Enter";

  const addBtn = doc.createElement("button");
  addBtn.type = "button";
  addBtn.className = "btn btn-sm";
  addBtn.textContent = "Agregar";

  const tags = [...initial];

  const renderChips = () => {
    chipList.replaceChildren();
    tags.forEach((tag, idx) => {
      const chip = doc.createElement("span");
      chip.className = "tag-chip";

      const txt = doc.createElement("span");
      txt.textContent = tag;

      const rm = doc.createElement("button");
      rm.type = "button";
      rm.className = "tag-remove";
      rm.setAttribute("aria-label", `Quitar ${tag}`);
      rm.textContent = "×";
      rm.addEventListener("click", () => {
        tags.splice(idx, 1);
        renderChips();
        onChange();
      });

      chip.append(txt, rm);
      chipList.appendChild(chip);
    });
  };

  const commitInput = () => {
    const parts = input.value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const part of parts) {
      if (!tags.includes(part) && tags.length < 20) {
        tags.push(part);
      }
    }
    input.value = "";
    renderChips();
    onChange();
  };

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      commitInput();
    }
  });
  addBtn.addEventListener("click", commitInput);
  renderChips();

  inputRow.append(input, addBtn);
  wrap.append(chipList, inputRow);
  return {
    element: wrap,
    getValue: () => [...tags],
    setValue: (next: string[]) => {
      tags.splice(0, tags.length, ...next);
      input.value = "";
      renderChips();
    },
  };
}

export interface FieldVisibilityCondition {
  field: string;
  equals?: unknown;
  not_equals?: unknown;
  in?: unknown[];
}

export interface JsonSchemaProperty {
  type?: string;
  title?: string;
  description?: string;
  format?: string;
  default?: unknown;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  items?: {
    type?: string;
    enum?: unknown[];
    properties?: Record<string, JsonSchemaProperty>;
  };
  "x-ui"?: string;
  "x-multiple"?: boolean;
  "x-language"?: string;
  "x-section"?: string;
  "x-section-collapsed"?: boolean;
  "x-visible-when"?: FieldVisibilityCondition;
  "x-col-span"?: number;
  "x-help"?: string;
  "x-help-markdown"?: string;
  "x-accept"?: string[];
  "x-extensions"?: string[];
  "x-csv-columns"?: string[];
  "x-csv-target-fields"?: string[];
  "x-allow-paste-table"?: boolean;
  "x-placeholder"?: string;
  "x-rows"?: number;
  "x-spellcheck"?: boolean;
  "x-action"?: string;
  "x-currency"?: string;
  "x-format"?: string;
  "x-step"?: number;
  "x-unit"?: string;
  "x-label"?: string;
  "x-greater-than"?: string;
  "x-matches"?: string;
  "x-format-hint"?: string;
  "x-sticky"?: boolean;
  "x-forgiving"?: "number" | "currency" | "tax_id" | "date" | boolean;
  [key: string]: unknown;
}

export interface JsonSchemaSpec {
  type?: string;
  title?: string;
  properties?: Record<string, JsonSchemaProperty>;
  required?: string[];
  "x-grid"?: number;
  "x-ui"?: string;
  "x-steps"?: string[];
  "x-save-and-new"?: boolean;
  [key: string]: unknown;
}

function validateFieldValue(
  key: string,
  prop: JsonSchemaProperty,
  val: unknown,
  isRequired: boolean
): string | null {
  const xui: string | undefined = prop["x-ui"];

  if (xui === "file-picker") {
    const isMulti = prop["x-multiple"] === true || prop.type === "array";
    if (isRequired) {
      if (isMulti && (!Array.isArray(val) || val.length === 0)) {
        return "Tenés que elegir al menos un archivo antes de continuar.";
      }
      if (!isMulti && !val) {
        return "Tenés que elegir un archivo antes de continuar.";
      }
    }
    return null;
  }

  if (prop.type === "number" || prop.type === "integer") {
    if (val === "" || val === null || val === undefined || Number.isNaN(Number(val))) {
      return isRequired ? "Ingresá un número válido." : null;
    }
    const num = Number(val);
    if (prop.type === "integer" && !Number.isInteger(num)) {
      return "Ingresá un número entero (sin decimales).";
    }
    if (typeof prop.minimum === "number" && num < prop.minimum) {
      return `Ingresá un valor mayor o igual a ${prop.minimum}.`;
    }
    if (typeof prop.maximum === "number" && num > prop.maximum) {
      return `Ingresá un valor menor o igual a ${prop.maximum}.`;
    }
    return null;
  }

  if (prop.type === "array") {
    const arr = Array.isArray(val) ? val : [];
    if (isRequired && arr.length === 0) {
      return "Seleccioná al menos una opción.";
    }
    return null;
  }

  if (prop.type === "boolean") {
    return null;
  }

  const str = String(val ?? "");
  if (isRequired && !str.trim()) {
    return "Este campo es obligatorio.";
  }
  if (!str) return null;

  if (typeof prop.minLength === "number" && str.length < prop.minLength) {
    return `Escribí al menos ${prop.minLength} caracteres.`;
  }
  if (typeof prop.maxLength === "number" && str.length > prop.maxLength) {
    return `Superaste el máximo de ${prop.maxLength} caracteres.`;
  }
  if (prop.format === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str)) {
    return "Ingresá un correo electrónico válido.";
  }
  if (prop.format === "uri") {
    try {
      new URL(str);
    } catch {
      return "Ingresá una URL válida (ej.: https://ejemplo.org).";
    }
  }
  if (typeof prop.pattern === "string") {
    try {
      if (!new RegExp(prop.pattern).test(str)) {
        return `El valor de '${prop.title ?? key}' no cumple el formato esperado.`;
      }
    } catch {
      // ignore invalid regex from module schema
    }
  }
  if (xui === "code" && prop["x-language"] === "json") {
    try {
      JSON.parse(str);
    } catch {
      return "El contenido debe ser JSON válido.";
    }
  }

  return null;
}

/**
 * Renders a JSON Schema form supporting all data-entry and text-authoring controls,
 * inline Rioplatense validation (#21), session drafts (#22), reset with confirmation (#23),
 * and Ctrl+Enter submission (#24).
 */
export function renderDeclarativeForm(
  doc: Document,
  schema: JsonSchemaSpec | undefined,
  submitLabel: string,
  fileHost: FilePickerHost,
  onSubmit: (payload: Record<string, unknown>) => Promise<void>,
  formOpts?: DeclarativeFormOptions
): { element: HTMLFormElement; cleanup: () => Promise<void> } {
  const form = doc.createElement("form");
  form.className = "declarative-form";
  form.noValidate = true; // Use custom Rioplatense inline validation (#21)

  const properties: Record<string, JsonSchemaProperty> = schema?.properties ?? {};
  const required = new Set<string>(schema?.required ?? []);
  const activeFileHandles = new Map<string, PickedFilePayload[]>();
  const csvColumnMaps = new Map<string, Record<string, string>>();
  const pastedTables = new Map<string, { headers: string[]; rows: string[][]; raw: string }>();
  const valueReaders = new Map<string, () => unknown>();
  const valueSetters = new Map<string, (val: unknown) => void>();
  const valueResetters = new Map<string, () => void>();
  const fieldErrorEls = new Map<string, HTMLElement>();
  const fieldInputEls = new Map<string, HTMLElement>();
  const fieldContainers = new Map<string, { el: HTMLElement; cond?: FieldVisibilityCondition }>();
  const sectionContainers = new Map<string, HTMLElement>();

  // Fase 3 #112: Support 2-column grid layout when schema["x-grid"] === 2
  const fieldsRoot = doc.createElement("div");
  fieldsRoot.className = schema?.["x-grid"] === 2 ? "form-fields-grid cols-2" : "form-fields-stack";

  const getSectionTarget = (prop: JsonSchemaProperty): HTMLElement => {
    const secName = typeof prop["x-section"] === "string" ? prop["x-section"].trim() : "";
    if (!secName) return fieldsRoot;
    let body = sectionContainers.get(secName);
    if (!body) {
      const det = doc.createElement("details");
      det.className = "form-section";
      det.open = prop["x-section-collapsed"] !== true;
      const sum = doc.createElement("summary");
      sum.textContent = secName;
      body = doc.createElement("div");
      body.className = schema?.["x-grid"] === 2 ? "form-fields-grid cols-2" : "form-fields-stack";
      det.append(sum, body);
      fieldsRoot.appendChild(det);
      sectionContainers.set(secName, body);
    }
    return body;
  };

  // Fase 3 #111: Evaluate conditional visibility (`x-visible-when`)
  const evaluateCondition = (cond: FieldVisibilityCondition | undefined): boolean => {
    if (!cond || typeof cond !== "object" || typeof cond.field !== "string") return true;
    const reader = valueReaders.get(cond.field);
    if (!reader) return true;
    const current = reader();
    if ("equals" in cond) return current === cond.equals;
    if ("not_equals" in cond) return current !== cond.not_equals;
    if (Array.isArray(cond.in)) return cond.in.includes(current);
    return Boolean(current);
  };

  const syncConditionalFields = () => {
    for (const [k, entry] of fieldContainers) {
      if (!entry.cond) continue;
      const visible = evaluateCondition(entry.cond);
      entry.el.hidden = !visible;
      if (!visible) setFieldError(k, null);
    }
  };

  const draftKey = formOpts?.draftKey;
  const restoredDraft = draftKey ? loadFormDraft(draftKey) : null;

  const draftNotice = doc.createElement("div");
  draftNotice.className = "draft-banner muted";
  draftNotice.textContent = "Borrador restaurado automáticamente de esta sesión.";
  draftNotice.hidden = !restoredDraft;

  // Fase 9 #411: Live "Borrador guardado hace X s" status badge when session draft is active
  const draftAgeBadge = doc.createElement("div");
  draftAgeBadge.className = "draft-saved-indicator muted";
  draftAgeBadge.setAttribute("aria-live", "polite");
  draftAgeBadge.hidden = true;
  let draftAgeTimer: ReturnType<typeof setInterval> | null = null;

  const updateDraftAgeText = () => {
    if (!draftKey) return;
    const savedAt = getFormDraftSavedAt(draftKey);
    if (!savedAt) {
      draftAgeBadge.hidden = true;
      return;
    }
    const secs = Math.max(0, Math.floor((Date.now() - savedAt) / 1000));
    draftAgeBadge.textContent =
      secs < 2
        ? "Borrador guardado recién ✓"
        : secs < 60
          ? `Borrador guardado hace ${secs} s`
          : `Borrador guardado hace ${Math.floor(secs / 60)} min`;
    draftAgeBadge.hidden = false;
  };
  if (draftKey && restoredDraft) {
    updateDraftAgeText();
  }
  if (draftKey) {
    draftAgeTimer = setInterval(updateDraftAgeText, 1000);
  }

  // Fase 8 #361: Clickable error summary at top of form when validation fails
  const errorSummary = doc.createElement("div");
  errorSummary.className = "form-error-summary";
  errorSummary.setAttribute("role", "alert");
  errorSummary.tabIndex = -1;
  errorSummary.hidden = true;

  form.append(errorSummary, draftNotice, draftAgeBadge, fieldsRoot);

  const persistDraft = () => {
    if (!draftKey) return;
    const snap: Record<string, unknown> = {};
    for (const [key, prop] of Object.entries(properties)) {
      if (prop["x-ui"] === "file-picker") continue;
      const reader = valueReaders.get(key);
      if (reader) snap[key] = reader();
    }
    saveFormDraft(draftKey, snap);
    updateDraftAgeText();
  };

  const touchedFields = new Set<string>();
  const blurredFields = new Set<string>();
  const fieldHintIds = new Map<string, string>();

  const syncAriaDescribedBy = (key: string, hasError: boolean) => {
    const inpEl = fieldInputEls.get(key);
    const errEl = fieldErrorEls.get(key);
    if (!inpEl) return;
    const ids: string[] = [];
    const hintId = fieldHintIds.get(key);
    if (hintId) ids.push(hintId);
    if (hasError && errEl?.id) ids.push(errEl.id);
    if (ids.length > 0) inpEl.setAttribute("aria-describedby", ids.join(" "));
    else inpEl.removeAttribute("aria-describedby");
  };

  const setFieldError = (key: string, message: string | null) => {
    const errEl = fieldErrorEls.get(key);
    const inpEl = fieldInputEls.get(key);
    if (errEl) {
      errEl.textContent = message ?? "";
      errEl.hidden = !message;
    }
    if (inpEl) {
      inpEl.classList.toggle("is-field-invalid", Boolean(message));
      inpEl.classList.toggle("is-field-valid", !message && blurredFields.has(key) && touchedFields.has(key));
      if (message) inpEl.setAttribute("aria-invalid", "true");
      else inpEl.setAttribute("aria-invalid", "false");
    }
    syncAriaDescribedBy(key, Boolean(message));
  };

  const applyForgivingForKey = (key: string) => {
    const prop = properties[key];
    if (!prop) return;
    const reader = valueReaders.get(key);
    const setter = valueSetters.get(key);
    if (!reader || !setter) return;
    const raw = reader();
    if (typeof raw !== "string" || !raw.trim()) return;

    const forgivingTag = prop["x-forgiving"];
    const isCuitField =
      forgivingTag === "tax_id" ||
      prop["x-format"] === "cuit" ||
      /cuit|cuil|tax_id/i.test(key) ||
      (typeof prop.pattern === "string" && prop.pattern.includes("{8}"));
    if (isCuitField) {
      const next = normalizeForgivingInput(raw, "tax_id");
      if (next !== raw) setter(next);
    } else if (forgivingTag === "date" || prop.format === "date" || prop["x-ui"] === "date") {
      const next = normalizeForgivingInput(raw, "date");
      if (next !== raw) setter(next);
    } else if (
      forgivingTag === "currency" ||
      forgivingTag === "number" ||
      forgivingTag === true
    ) {
      const next = normalizeForgivingInput(raw, "number");
      if (next !== raw) setter(next);
    }
  };

  // Fase 11 #511 (Reward early, punish late): clear/update immediately once blurred or showing error,
  // but never interrupt with premature red errors while typing for the first time.
  const onFieldInteraction = (key: string) => {
    touchedFields.add(key);
    const prop = properties[key];
    const hasShownError = Boolean(fieldErrorEls.get(key)?.textContent);
    if (prop && (blurredFields.has(key) || hasShownError)) {
      const val = valueReaders.get(key)?.() ?? null;
      const msg = validateFieldValue(key, prop, val, required.has(key));
      setFieldError(key, msg);
    } else {
      setFieldError(key, null);
    }
    syncConditionalFields();
    persistDraft();
    formOpts?.onDirtyChange?.(true);
  };

  form.addEventListener("focusout", (ev: FocusEvent) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    let matchedKey: string | null = null;
    for (const [k, el] of fieldInputEls) {
      if (el === target || el.contains(target)) {
        matchedKey = k;
        break;
      }
    }
    if (!matchedKey) return;
    applyForgivingForKey(matchedKey);
    blurredFields.add(matchedKey);
    if (touchedFields.has(matchedKey)) {
      const prop = properties[matchedKey];
      const val = valueReaders.get(matchedKey)?.() ?? null;
      if (prop) {
        setFieldError(matchedKey, validateFieldValue(matchedKey, prop, val, required.has(matchedKey)));
      }
    }
  });

  for (const [key, prop] of Object.entries(properties)) {
    const xui: string | undefined = prop["x-ui"];
    const inputId = `field_${key}`;
    const title = String(prop.title ?? key);
    const initialOverride = restoredDraft && key in restoredDraft ? restoredDraft[key] : undefined;

    const errEl = doc.createElement("p");
    errEl.id = `${inputId}_err`;
    errEl.className = "field-error";
    errEl.setAttribute("role", "alert");
    errEl.hidden = true;
    fieldErrorEls.set(key, errEl);

    if (xui === "radio" && Array.isArray(prop.enum)) {
      const fieldset = doc.createElement("fieldset");
      fieldset.className = "form-fieldset";
      const legend = doc.createElement("legend");
      legend.textContent = title;
      fieldset.appendChild(legend);

      const group = doc.createElement("div");
      group.className = "radio-group";
      const schemaDefault =
        prop.default !== undefined ? String(prop.default) : String(prop.enum[0] ?? "");
      const startVal = initialOverride !== undefined ? String(initialOverride) : schemaDefault;
      const radios: HTMLInputElement[] = [];

      for (const optVal of prop.enum) {
        const strVal = String(optVal);
        const lbl = doc.createElement("label");
        lbl.className = "inline-option";
        const radio = doc.createElement("input");
        radio.type = "radio";
        radio.name = key;
        radio.value = strVal;
        if (strVal === startVal) radio.checked = true;
        radio.addEventListener("change", () => onFieldInteraction(key));
        radios.push(radio);
        lbl.append(radio, doc.createTextNode(strVal));
        group.appendChild(lbl);
      }
      fieldset.append(group, errEl);
      getSectionTarget(prop).appendChild(fieldset);
      fieldContainers.set(key, { el: fieldset, cond: prop["x-visible-when"] });
      fieldInputEls.set(key, fieldset);

      valueReaders.set(key, () => {
        const checked = radios.find((r) => r.checked);
        return checked ? checked.value : "";
      });
      valueSetters.set(key, (val) => {
        const target = String(val ?? "");
        for (const r of radios) r.checked = r.value === target;
      });
      valueResetters.set(key, () => {
        for (const r of radios) r.checked = r.value === schemaDefault;
      });
      continue;
    }

    if (
      (xui === "multiselect" || (prop.type === "array" && Array.isArray(prop.items?.enum))) &&
      Array.isArray(prop.items?.enum ?? prop.enum)
    ) {
      const rawChoices = prop.items?.enum ?? prop.enum;
      const choices: unknown[] = Array.isArray(rawChoices) ? rawChoices : [];
      const schemaDefaults = new Set<string>(
        Array.isArray(prop.default) ? prop.default.map(String) : []
      );
      const startDefaults = Array.isArray(initialOverride)
        ? new Set<string>(initialOverride.map(String))
        : schemaDefaults;
      const fieldset = doc.createElement("fieldset");
      fieldset.className = "form-fieldset";
      const legend = doc.createElement("legend");
      legend.textContent = title;
      fieldset.appendChild(legend);

      const group = doc.createElement("div");
      group.className = "checkbox-group";
      const boxes: HTMLInputElement[] = [];
      for (const optVal of choices) {
        const strVal = String(optVal);
        const lbl = doc.createElement("label");
        lbl.className = "inline-option";
        const cb = doc.createElement("input");
        cb.type = "checkbox";
        cb.value = strVal;
        cb.checked = startDefaults.has(strVal);
        cb.addEventListener("change", () => onFieldInteraction(key));
        boxes.push(cb);
        lbl.append(cb, doc.createTextNode(strVal));
        group.appendChild(lbl);
      }
      fieldset.append(group, errEl);
      getSectionTarget(prop).appendChild(fieldset);
      fieldContainers.set(key, { el: fieldset, cond: prop["x-visible-when"] });
      fieldInputEls.set(key, fieldset);

      valueReaders.set(key, () => boxes.filter((b) => b.checked).map((b) => b.value));
      valueSetters.set(key, (val) => {
        const set = new Set(Array.isArray(val) ? val.map(String) : []);
        for (const b of boxes) b.checked = set.has(b.value);
      });
      valueResetters.set(key, () => {
        for (const b of boxes) b.checked = schemaDefaults.has(b.value);
      });
      continue;
    }

    const field = doc.createElement("div");
    field.className = prop["x-col-span"] === 2 ? "form-field span-2" : "form-field";

    const labelRow = doc.createElement("div");
    labelRow.className = "form-label-row";
    const label = doc.createElement("label");
    label.htmlFor = inputId;
    label.textContent = required.has(key) ? `${title} *` : title;
    labelRow.appendChild(label);

    // Fase 8 #362: Expandable contextual Markdown help popover (`x-help-markdown` / `x-help`)
    const helpMd =
      typeof prop["x-help-markdown"] === "string"
        ? prop["x-help-markdown"]
        : typeof prop["x-help"] === "string"
          ? prop["x-help"]
          : "";
    let helpPanel: HTMLElement | null = null;
    if (helpMd.trim()) {
      const helpId = `${inputId}_help_md`;
      const helpBtn = doc.createElement("button");
      helpBtn.type = "button";
      helpBtn.className = "field-help-btn";
      helpBtn.textContent = "?";
      helpBtn.title = `Ayuda sobre ${title}`;
      helpBtn.setAttribute("aria-label", `Ayuda sobre ${title}`);
      helpBtn.setAttribute("aria-expanded", "false");
      helpBtn.setAttribute("aria-controls", helpId);

      helpPanel = doc.createElement("div");
      helpPanel.id = helpId;
      helpPanel.className = "field-help-popover";
      helpPanel.hidden = true;
      helpPanel.appendChild(renderSafeMarkdown(doc, helpMd));

      helpBtn.addEventListener("click", () => {
        const nextOpen = helpPanel!.hidden;
        helpPanel!.hidden = !nextOpen;
        helpBtn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
      });
      labelRow.appendChild(helpBtn);
    }
    field.appendChild(labelRow);
    if (helpPanel) field.appendChild(helpPanel);

    if (prop.description) {
      const desc = doc.createElement("span");
      desc.className = "field-help muted";
      desc.textContent = String(prop.description);
      field.appendChild(desc);
    }

    // Fase 11 #513: Separate format example outside `placeholder` so it remains visible while typing
    const inferredFormatHint = (() => {
      if (typeof prop["x-format-hint"] === "string" && prop["x-format-hint"].trim()) {
        return prop["x-format-hint"].trim();
      }
      if (prop.format === "email") return "Formato esperado: nombre@dominio.com";
      if (prop.format === "uri") return "Formato esperado: https://ejemplo.org";
      if (prop.format === "date" || xui === "date") return "Formato de fecha: DD/MM/AAAA o AAAA-MM-DD";
      if (prop["x-format"] === "cuit" || /cuit|cuil/i.test(key)) {
        return "Formato CUIT/CUIL: 20-12345678-9 (podés pegarlo con o sin guiones)";
      }
      const ph = typeof prop["x-placeholder"] === "string" ? prop["x-placeholder"].trim() : "";
      if (/^(ej\.?:|formato:)/i.test(ph)) return ph;
      return "";
    })();
    if (inferredFormatHint) {
      const fmtHint = doc.createElement("span");
      const hintId = `${inputId}_fmt_hint`;
      fmtHint.id = hintId;
      fmtHint.className = "field-format-hint";
      fmtHint.textContent = inferredFormatHint;
      field.appendChild(fmtHint);
      fieldHintIds.set(key, hintId);
    }

    if (xui === "file-picker") {
      const rawAccept = prop["x-accept"] ?? prop["x-extensions"];
      const accept: string[] | undefined = Array.isArray(rawAccept)
        ? rawAccept.map(String)
        : undefined;
      const isMultiple = prop["x-multiple"] === true || prop.type === "array";

      const wrap = doc.createElement("div");
      wrap.className = "file-picker-wrap";

      const card = doc.createElement("div");
      card.className = "file-card";

      const info = doc.createElement("span");
      info.className = "muted";
      info.textContent = isMultiple ? "Ningún archivo elegido" : "Ningún archivo elegido";

      const actions = doc.createElement("div");
      const btnPick = doc.createElement("button");
      btnPick.type = "button";
      btnPick.id = inputId;
      btnPick.className = "btn";
      btnPick.textContent = isMultiple ? "Elegir archivos..." : "Elegir archivo...";
      // Fase 8 #385: Explicit keyboard alternative label alongside drop zone (WCAG 2.2 2.5.7)
      btnPick.setAttribute(
        "aria-label",
        isMultiple
          ? `Elegir archivos desde teclado (${title})`
          : `Elegir archivo desde teclado (${title})`
      );
      btnPick.title = "Elegir archivo desde teclado o arrastrar y soltar";

      const btnClear = doc.createElement("button");
      btnClear.type = "button";
      btnClear.className = "btn btn-ghost";
      btnClear.textContent = "Quitar todos";
      btnClear.hidden = true;

      // Fase 10 #483: Download sample CSV template automatically from declared expected columns or .csv accept
      const acceptsCsv =
        !Array.isArray(accept) ||
        accept.length === 0 ||
        accept.some((ext) => String(ext).toLowerCase() === ".csv");
      let btnSampleCsv: HTMLButtonElement | null = null;
      if (acceptsCsv) {
        const expectedCols: string[] = Array.isArray(prop["x-csv-columns"])
          ? prop["x-csv-columns"].map(String)
          : ["fecha", "concepto", "monto"];
        btnSampleCsv = doc.createElement("button");
        btnSampleCsv.type = "button";
        btnSampleCsv.className = "btn btn-sm btn-ghost csv-sample-btn";
        btnSampleCsv.textContent = "Descargar CSV de ejemplo";
        btnSampleCsv.addEventListener("click", () => {
          const sampleText = buildSampleCsvFromColumns(expectedCols);
          const blob = new Blob([sampleText], { type: "text/csv;charset=utf-8" });
          const url = URL.createObjectURL(blob);
          const a = doc.createElement("a");
          a.href = url;
          a.download = `plantilla-${key}.csv`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        });
      }

      const listEl = doc.createElement("div");
      listEl.className = "file-chips-list";
      listEl.hidden = true;

      const csvPreviewBox = doc.createElement("div");
      csvPreviewBox.className = "csv-preview-box";
      csvPreviewBox.hidden = true;

      let csvDelimOverride = "auto";
      let csvEncOverride = "auto";

      const renderCsvPreview = async (file: PickedFilePayload | undefined) => {
        csvPreviewBox.replaceChildren();
        csvPreviewBox.hidden = true;
        csvColumnMaps.delete(key);
        if (!file || file.extension !== ".csv" || !fileHost.previewCsv) return;
        try {
          const prev = await fileHost.previewCsv(file.file_handle, {
            delimiter: csvDelimOverride !== "auto" ? csvDelimOverride : undefined,
            encoding: csvEncOverride !== "auto" ? csvEncOverride : undefined,
          });
          if (!prev || prev.headers.length === 0) return;

          // Fase 6 #282: Manual delimiter & encoding selector in CSV preview
          const controlsRow = doc.createElement("div");
          controlsRow.className = "csv-preview-controls inline-actions";

          const delimLbl = doc.createElement("label");
          delimLbl.className = "inline-option";
          delimLbl.appendChild(doc.createTextNode("Separador:"));
          const delimSel = doc.createElement("select");
          delimSel.className = "csv-delim-select";
          delimSel.setAttribute("aria-label", "Separador CSV");
          for (const [val, txt] of [
            ["auto", "Auto"],
            [",", "Coma (,)"],
            [";", "Punto y coma (;)"],
            ["\t", "Tabulación"],
            ["|", "Barra (|)"],
          ]) {
            const opt = doc.createElement("option");
            opt.value = val;
            opt.textContent = txt;
            delimSel.appendChild(opt);
          }
          delimSel.value = csvDelimOverride;
          delimSel.addEventListener("change", () => {
            csvDelimOverride = delimSel.value;
            void renderCsvPreview(file);
          });
          delimLbl.appendChild(delimSel);

          const encLbl = doc.createElement("label");
          encLbl.className = "inline-option";
          encLbl.appendChild(doc.createTextNode("Codificación:"));
          const encSel = doc.createElement("select");
          encSel.className = "csv-encoding-select";
          encSel.setAttribute("aria-label", "Codificación CSV");
          for (const [val, txt] of [
            ["auto", "Auto"],
            ["utf-8", "UTF-8"],
            ["windows-1252", "Windows-1252"],
            ["utf-16le", "UTF-16 LE"],
            ["utf-16be", "UTF-16 BE"],
          ]) {
            const opt = doc.createElement("option");
            opt.value = val;
            opt.textContent = txt;
            encSel.appendChild(opt);
          }
          encSel.value = csvEncOverride;
          encSel.addEventListener("change", () => {
            csvEncOverride = encSel.value;
            void renderCsvPreview(file);
          });
          encLbl.appendChild(encSel);

          controlsRow.append(delimLbl, encLbl);
          csvPreviewBox.appendChild(controlsRow);

          const cap = doc.createElement("div");
          cap.className = "csv-preview-meta muted";
          const effectiveDelim = csvDelimOverride !== "auto" ? csvDelimOverride : prev.delimiter;
          const delimLabel =
            effectiveDelim === ";"
              ? "punto y coma (;)"
              : effectiveDelim === "\t"
                ? "tabulación"
                : effectiveDelim === "|"
                  ? "barra (|)"
                  : "coma (,)";
          // Fase 3 #132: Show detected date format alongside delimiter & encoding
          const dateSuffix = prev.detected_date_format
            ? ` · Fechas: ${prev.detected_date_format}`
            : "";
          const shownEnc = csvEncOverride !== "auto" ? csvEncOverride : prev.detected_encoding;
          cap.textContent = `Vista previa (${prev.rows.length} filas) · Separador: ${delimLabel} · Codificación: ${shownEnc}${dateSuffix}`;
          const tbl = doc.createElement("table");
          tbl.className = "data-table csv-preview-table";
          const thead = doc.createElement("thead");
          const htr = doc.createElement("tr");
          for (const h of prev.headers) {
            const th = doc.createElement("th");
            th.textContent = h;
            htr.appendChild(th);
          }
          thead.appendChild(htr);
          const tbody = doc.createElement("tbody");
          for (const r of prev.rows) {
            const tr = doc.createElement("tr");
            for (let i = 0; i < prev.headers.length; i++) {
              const td = doc.createElement("td");
              td.textContent = r[i] ?? "";
              tr.appendChild(td);
            }
            tbody.appendChild(tr);
          }
          tbl.append(thead, tbody);
          csvPreviewBox.append(cap, tbl);

          // Fase 12 #581 (H1 / H5): Live "Antes -> Después" preview on 3 real rows when toggling decimal converter `,` <-> `.`
          const numericColIdx = prev.headers.findIndex((_, colI) =>
            prev.rows.some((r) => /^\s*[$€£]?\s*-?\d[\d.,]*\s*$/.test(String(r[colI] ?? "")))
          );
          if (numericColIdx >= 0) {
            const decWrap = doc.createElement("div");
            decWrap.className = "csv-decimal-preview-wrap stack";
            const decToggleLbl = doc.createElement("label");
            decToggleLbl.className = "inline-option";
            const decToggle = doc.createElement("input");
            decToggle.type = "checkbox";
            decToggle.className = "csv-decimal-toggle";
            decToggleLbl.append(
              decToggle,
              doc.createTextNode("Convertir separador decimal (, ↔ .) con vista previa en vivo")
            );
            const decPreview = doc.createElement("div");
            decPreview.className = "csv-decimal-preview-list muted tabular-nums";
            decPreview.hidden = true;
            decToggle.addEventListener("change", () => {
              decPreview.replaceChildren();
              if (!decToggle.checked) {
                decPreview.hidden = true;
                return;
              }
              const samples = buildDecimalConversionPreview(prev.rows, numericColIdx, "comma-to-dot", 3);
              if (samples.length === 0) {
                decPreview.textContent = "Sin valores numéricos para convertir en las primeras filas.";
              } else {
                const hdr = doc.createElement("strong");
                hdr.textContent = `Antes → Después (${prev.headers[numericColIdx]}): `;
                decPreview.appendChild(hdr);
                samples.forEach((s, sIdx) => {
                  const chip = doc.createElement("span");
                  chip.className = "badge tabular-nums";
                  chip.textContent = `${s.before} → ${s.after}`;
                  if (sIdx > 0) decPreview.appendChild(doc.createTextNode(" "));
                  decPreview.appendChild(chip);
                });
              }
              decPreview.hidden = false;
            });
            decWrap.append(decToggleLbl, decPreview);
            csvPreviewBox.appendChild(decWrap);
          }

          // Fase 3 #131: Visual column mapping assistant when schema declares x-csv-target-fields
          const targetFields: string[] = Array.isArray(prop["x-csv-target-fields"])
            ? prop["x-csv-target-fields"].map(String)
            : [];
          if (targetFields.length > 0) {
            const mapBox = doc.createElement("div");
            mapBox.className = "csv-mapping-box";
            const mapHead = doc.createElement("div");
            mapHead.className = "inline-actions";
            mapHead.style.justifyContent = "space-between";
            const mapTitle = doc.createElement("strong");
            mapTitle.textContent = "Mapeo de columnas CSV:";
            // Fase 11 #533 (H6 / H5): Visual summary of mapped vs pending required CSV columns
            const mapSummary = doc.createElement("span");
            mapSummary.className = "badge csv-mapping-summary";
            mapHead.append(mapTitle, mapSummary);
            mapBox.appendChild(mapHead);

            const mapping: Record<string, string> = {};
            const rowEls = new Map<string, HTMLElement>();
            const syncMappingSummary = () => {
              const readyCount = targetFields.filter((f) => Boolean(mapping[f])).length;
              const pendingCount = targetFields.length - readyCount;
              mapSummary.textContent =
                pendingCount === 0
                  ? `${readyCount} de ${targetFields.length} columnas obligatorias listas ✓`
                  : `⚠ ${readyCount} de ${targetFields.length} columnas listas (${pendingCount} pendiente(s))`;
              mapSummary.className =
                pendingCount === 0 ? "badge csv-mapping-summary" : "badge badge-warn csv-mapping-summary";
              for (const tf of targetFields) {
                rowEls.get(tf)?.classList.toggle("is-unmapped", !mapping[tf]);
              }
            };
            const grid = doc.createElement("div");
            grid.className = "csv-mapping-grid";
            for (const tf of targetFields) {
              const row = doc.createElement("label");
              row.className = "csv-mapping-row";
              rowEls.set(tf, row);
              const span = doc.createElement("span");
              span.textContent = tf;
              const sel = doc.createElement("select");
              sel.setAttribute("aria-label", `Columna CSV para ${tf}`);
              const emptyOpt = doc.createElement("option");
              emptyOpt.value = "";
              emptyOpt.textContent = "(Sin mapear)";
              sel.appendChild(emptyOpt);

              const normTf = normalizeSearchStr(tf);
              let bestMatch = "";
              for (const h of prev.headers) {
                const opt = doc.createElement("option");
                opt.value = h;
                opt.textContent = h;
                if (!bestMatch && normalizeSearchStr(h).includes(normTf)) {
                  bestMatch = h;
                }
                sel.appendChild(opt);
              }
              if (bestMatch) {
                sel.value = bestMatch;
                mapping[tf] = bestMatch;
              }
              sel.addEventListener("change", () => {
                if (sel.value) mapping[tf] = sel.value;
                else delete mapping[tf];
                csvColumnMaps.set(key, { ...mapping });
                syncMappingSummary();
              });
              row.append(span, sel);
              grid.appendChild(row);
            }
            syncMappingSummary();
            csvColumnMaps.set(key, mapping);
            mapBox.appendChild(grid);
            csvPreviewBox.appendChild(mapBox);
          }

          csvPreviewBox.hidden = false;
        } catch {
          // ignore preview errors
        }
      };

      // Fase 2 #85: Handle expiration warning (>25 min) with refresh action
      const expiryWarn = doc.createElement("div");
      expiryWarn.className = "file-expiry-warn muted";
      expiryWarn.hidden = true;

      const checkHandleExpiry = () => {
        const items = activeFileHandles.get(key) ?? [];
        const oldest = items.reduce<number | null>(
          (min, f) => (f.picked_at_ms ? (min === null ? f.picked_at_ms : Math.min(min, f.picked_at_ms)) : min),
          null
        );
        if (oldest !== null && Date.now() - oldest >= 25 * 60 * 1000) {
          expiryWarn.replaceChildren();
          expiryWarn.appendChild(
            doc.createTextNode("⚠ Este archivo lleva > 25 min abierto y el permiso temporal puede vencer. ")
          );
          const btnRef = doc.createElement("button");
          btnRef.type = "button";
          btnRef.className = "btn btn-sm";
          btnRef.textContent = "Refrescar";
          btnRef.addEventListener("click", () => btnPick.click());
          expiryWarn.appendChild(btnRef);
          expiryWarn.hidden = false;
        } else {
          expiryWarn.hidden = true;
        }
      };
      const expiryTimer = setInterval(checkHandleExpiry, 60_000);

      const renderFileList = () => {
        const items = activeFileHandles.get(key) ?? [];
        listEl.replaceChildren();
        checkHandleExpiry();
        if (items.length === 0) {
          info.textContent = "Ningún archivo elegido";
          btnClear.hidden = true;
          listEl.hidden = true;
          csvPreviewBox.hidden = true;
          return;
        }
        if (isMultiple) {
          info.textContent = `${items.length} archivo(s) seleccionado(s)`;
          btnClear.textContent = "Quitar todos";
          btnClear.hidden = false;
          listEl.hidden = false;
          items.forEach((f, idx) => {
            const itemCard = doc.createElement("div");
            itemCard.className = "file-item-card";
            const meta = doc.createElement("span");
            meta.textContent = `${f.display_name} · ${formatBytes(f.size_bytes)}`;
            const rm = doc.createElement("button");
            rm.type = "button";
            rm.className = "btn btn-sm btn-ghost";
            rm.textContent = "×";
            rm.setAttribute("aria-label", `Quitar ${f.display_name}`);
            rm.addEventListener("click", () => {
              const cur = activeFileHandles.get(key) ?? [];
              const [removed] = cur.splice(idx, 1);
              activeFileHandles.set(key, cur);
              if (removed) void fileHost.release(removed.file_handle);
              renderFileList();
              void renderCsvPreview(cur.find((c) => c.extension === ".csv"));
            });
            itemCard.append(meta, rm);
            listEl.appendChild(itemCard);
          });
        } else {
          const single = items[0];
          info.textContent = `${single.display_name} · ${formatBytes(single.size_bytes)}`;
          btnClear.textContent = "Quitar";
          btnClear.hidden = false;
          listEl.hidden = true;
        }
      };

      btnPick.addEventListener("click", async () => {
        const picked = await fileHost.pickOpen(accept, isMultiple);
        if (!picked) return;
        const incoming = (Array.isArray(picked) ? picked : [picked]).map((f) => ({
          ...f,
          picked_at_ms: f.picked_at_ms ?? Date.now(),
        }));
        await acceptIncomingFiles(incoming);
      });

      const acceptIncomingFiles = async (incoming: PickedFilePayload[]) => {
        if (incoming.length === 0) return;
        const stamped = incoming.map((f) => ({ ...f, picked_at_ms: f.picked_at_ms ?? Date.now() }));
        let replacedNames: string[] = [];
        if (isMultiple) {
          // Fase 4 #185: Safely replace duplicate files by display_name instead of duplicating
          const cur = [...(activeFileHandles.get(key) ?? [])];
          for (const nextFile of stamped) {
            const dupIdx = cur.findIndex(
              (existing) =>
                existing.display_name.toLowerCase() === nextFile.display_name.toLowerCase()
            );
            if (dupIdx !== -1) {
              const [old] = cur.splice(dupIdx, 1, nextFile);
              if (old && old.file_handle !== nextFile.file_handle) {
                void fileHost.release(old.file_handle);
              }
              replacedNames.push(nextFile.display_name);
            } else {
              cur.push(nextFile);
            }
          }
          activeFileHandles.set(key, cur);
        } else {
          const prev = activeFileHandles.get(key) ?? [];
          await Promise.all(prev.map((p) => fileHost.release(p.file_handle)));
          activeFileHandles.set(key, [stamped[0]]);
        }
        renderFileList();
        if (replacedNames.length > 0) {
          info.textContent = `${(activeFileHandles.get(key) ?? []).length} archivo(s) · Reemplazado duplicado: ${replacedNames.join(", ")}`;
        }
        setFieldError(key, null);
        formOpts?.onDirtyChange?.(true);
        const firstCsv = (activeFileHandles.get(key) ?? []).find((f) => f.extension === ".csv");
        void renderCsvPreview(firstCsv);
      };

      // Fase 1 #34 + Fase 11 #531: Differentiated dropzone visual states (resting, valid hover, unsupported format)
      wrap.dataset.dropField = key;
      const dropHintEl = doc.createElement("span");
      dropHintEl.className = "dropzone-live-hint muted";
      dropHintEl.textContent = accept && accept.length > 0
        ? `Podés arrastrar archivos acá (${accept.join(", ")})`
        : "Podés arrastrar archivos acá o elegirlos con el botón";
      wrap.appendChild(dropHintEl);

      const evaluateDraggedItemsValid = (dt: DataTransfer | null): boolean => {
        if (!accept || accept.length === 0 || !dt) return true;
        const allowedLower = accept.map((a) => a.toLowerCase());
        const files = Array.from(dt.files ?? []);
        if (files.length > 0) {
          return files.every((f) =>
            allowedLower.some((ext) => f.name.toLowerCase().endsWith(ext))
          );
        }
        return true;
      };
      wrap.addEventListener("dragover", (ev: DragEvent) => {
        ev.preventDefault();
        const valid = evaluateDraggedItemsValid(ev.dataTransfer);
        wrap.classList.toggle("is-drop-valid", valid);
        wrap.classList.toggle("is-drop-invalid", !valid);
        dropHintEl.textContent = valid
          ? "✓ Soltá el archivo para cargarlo"
          : `✗ Formato no admitido (se espera ${accept?.join(", ") ?? "archivo válido"})`;
      });
      const resetDropzoneState = () => {
        wrap.classList.remove("is-drop-valid", "is-drop-invalid");
        dropHintEl.textContent = accept && accept.length > 0
          ? `Podés arrastrar archivos acá (${accept.join(", ")})`
          : "Podés arrastrar archivos acá o elegirlos con el botón";
      };
      wrap.addEventListener("dragleave", resetDropzoneState);
      wrap.addEventListener("drop", resetDropzoneState);

      formOpts?.onRegisterDropTarget?.(wrap, accept, (dropped) => {
        resetDropzoneState();
        void acceptIncomingFiles(dropped);
      });

      const clearPicked = () => {
        const prev = activeFileHandles.get(key) ?? [];
        activeFileHandles.delete(key);
        csvColumnMaps.delete(key);
        pastedTables.delete(key);
        for (const p of prev) {
          void fileHost.release(p.file_handle);
        }
        renderFileList();
      };

      btnClear.addEventListener("click", clearPicked);

      // Fase 7 #314 + Fase 12 #582 (WCAG 2.2 SC 2.5.7): Visible keyboard/click paste alternative beside every dropzone
      const pasteBox = doc.createElement("div");
      pasteBox.className = "tsv-paste-box";
      pasteBox.hidden = true;
      {
        const btnPasteTbl = doc.createElement("button");
        btnPasteTbl.type = "button";
        btnPasteTbl.className = "btn btn-sm dropzone-paste-btn";
        btnPasteTbl.textContent = "Pegar tabla / archivo del portapapeles";
        btnPasteTbl.title = "Alternativa directa sin arrastrar: pegá datos o filas copiadas desde Excel, Sheets o texto";

        const applyPastedTsv = (raw: string) => {
          const parsed = parseTsvTable(raw);
          if (parsed.headers.length === 0) return;
          pastedTables.set(key, { ...parsed, raw });
          info.textContent = `Tabla pegada (${parsed.rows.length} fila(s), ${parsed.headers.length} col.)`;
          btnClear.hidden = false;
          csvPreviewBox.replaceChildren();
          const cap = doc.createElement("div");
          cap.className = "csv-preview-meta muted";
          cap.textContent = `Tabla pegada desde portapapeles · ${parsed.rows.length} fila(s)`;
          const tbl = doc.createElement("table");
          tbl.className = "data-table csv-preview-table";
          const thead = doc.createElement("thead");
          const htr = doc.createElement("tr");
          for (const h of parsed.headers) {
            const th = doc.createElement("th");
            th.textContent = h;
            htr.appendChild(th);
          }
          thead.appendChild(htr);
          const tbody = doc.createElement("tbody");
          for (const r of parsed.rows.slice(0, 6)) {
            const tr = doc.createElement("tr");
            for (const c of r) {
              const td = doc.createElement("td");
              td.textContent = c;
              tr.appendChild(td);
            }
            tbody.appendChild(tr);
          }
          tbl.append(thead, tbody);
          csvPreviewBox.append(cap, tbl);
          csvPreviewBox.hidden = false;
          setFieldError(key, null);
          formOpts?.onDirtyChange?.(true);
        };

        const pasteArea = doc.createElement("textarea");
        pasteArea.rows = 3;
        pasteArea.placeholder = "Pegá acá con Ctrl+V las celdas copiadas de Excel o Google Sheets…";
        pasteArea.setAttribute("aria-label", "Pegar tabla TSV desde Excel o Google Sheets");
        const btnConfirmPaste = doc.createElement("button");
        btnConfirmPaste.type = "button";
        btnConfirmPaste.className = "btn btn-sm btn-primary";
        btnConfirmPaste.textContent = "Aplicar tabla pegada";
        btnConfirmPaste.addEventListener("click", () => {
          applyPastedTsv(pasteArea.value);
          pasteBox.hidden = true;
        });
        pasteArea.addEventListener("paste", () => {
          setTimeout(() => {
            if (pasteArea.value.trim()) {
              applyPastedTsv(pasteArea.value);
              pasteBox.hidden = true;
            }
          }, 0);
        });
        pasteBox.append(pasteArea, btnConfirmPaste);

        btnPasteTbl.addEventListener("click", async () => {
          try {
            if (typeof navigator !== "undefined" && navigator.clipboard?.readText) {
              const txt = await navigator.clipboard.readText();
              if (txt && txt.trim()) {
                applyPastedTsv(txt);
                return;
              }
            }
          } catch {
            // fallback to manual paste box
          }
          pasteBox.hidden = !pasteBox.hidden;
          if (!pasteBox.hidden) pasteArea.focus();
        });
        if (btnSampleCsv) actions.appendChild(btnSampleCsv);
        actions.append(btnPick, btnPasteTbl, btnClear);
      }
      card.append(info, actions);
      wrap.append(card, pasteBox, expiryWarn, listEl, csvPreviewBox);
      field.appendChild(wrap);
      fieldInputEls.set(key, btnPick);

      valueReaders.set(key, () => {
        const items = activeFileHandles.get(key) ?? [];
        if (items.length === 0 && pastedTables.has(key)) {
          return { pasted_table: pastedTables.get(key) };
        }
        return isMultiple ? items : (items[0] ?? null);
      });
      valueResetters.set(key, () => {
        clearInterval(expiryTimer);
        clearPicked();
      });
    } else if (xui === "markdown-editor") {
      const schemaDefault = prop.default !== undefined ? String(prop.default) : "";
      const ctrl = createMarkdownEditorControl(doc, inputId, key, {
        defaultValue: initialOverride !== undefined ? String(initialOverride) : schemaDefault,
        placeholder: prop["x-placeholder"] ? String(prop["x-placeholder"]) : undefined,
        rows: typeof prop["x-rows"] === "number" ? prop["x-rows"] : 8,
        required: required.has(key),
        spellcheck: prop["x-spellcheck"] !== false,
      });
      ctrl.element.addEventListener("input", () => onFieldInteraction(key));
      field.appendChild(ctrl.element);
      fieldInputEls.set(key, ctrl.element);
      valueReaders.set(key, ctrl.getValue);
      valueSetters.set(key, (v) => ctrl.setValue(String(v ?? "")));
      valueResetters.set(key, () => ctrl.setValue(schemaDefault));
    } else if (xui === "autocomplete") {
      // Fase 6 #262: Python-action-backed autocomplete with 250ms debounce & accessible listbox
      const schemaDefault = prop.default !== undefined ? String(prop.default) : "";
      const acWrap = doc.createElement("div");
      acWrap.className = "autocomplete-wrap";

      const input = doc.createElement("input");
      input.type = "text";
      input.id = inputId;
      input.name = key;
      input.value = initialOverride !== undefined ? String(initialOverride) : schemaDefault;
      if (prop["x-placeholder"]) input.placeholder = String(prop["x-placeholder"]);
      if (required.has(key)) input.required = true;
      input.setAttribute("role", "combobox");
      input.setAttribute("aria-autocomplete", "list");
      input.setAttribute("aria-expanded", "false");
      const listId = `${inputId}_ac_list`;
      input.setAttribute("aria-controls", listId);

      const listEl = doc.createElement("ul");
      listEl.id = listId;
      listEl.className = "autocomplete-menu";
      listEl.setAttribute("role", "listbox");
      listEl.hidden = true;

      const actionName = typeof prop["x-action"] === "string" ? prop["x-action"] : "";
      const staticOptions: string[] = Array.isArray(prop.enum) ? prop.enum.map(String) : [];
      let debounceTimer: ReturnType<typeof setTimeout> | null = null;
      let activeIdx = -1;
      let currentSuggestions: Array<{ value: string; label: string }> = [];

      const closeMenu = () => {
        listEl.hidden = true;
        input.setAttribute("aria-expanded", "false");
        activeIdx = -1;
      };

      const renderSuggestions = (items: Array<{ value: string; label: string }>) => {
        currentSuggestions = items;
        listEl.replaceChildren();
        activeIdx = -1;
        if (items.length === 0) {
          closeMenu();
          return;
        }
        items.forEach((item, idx) => {
          const li = doc.createElement("li");
          li.className = "autocomplete-item";
          li.setAttribute("role", "option");
          li.textContent = item.label;
          li.addEventListener("mousedown", (ev) => {
            ev.preventDefault();
            input.value = item.value;
            closeMenu();
            onFieldInteraction(key);
          });
          li.addEventListener("mouseenter", () => {
            activeIdx = idx;
            for (const sib of Array.from(listEl.children)) {
              sib.classList.toggle("active", sib === li);
            }
          });
          listEl.appendChild(li);
        });
        listEl.hidden = false;
        input.setAttribute("aria-expanded", "true");
      };

      const triggerLookup = () => {
        const q = input.value.trim();
        if (!q) {
          closeMenu();
          return;
        }
        if (actionName && formOpts?.onAutocomplete) {
          void formOpts
            .onAutocomplete(actionName, q)
            .then((res) => {
              const normalized = (Array.isArray(res) ? res : []).map((r) =>
                typeof r === "string"
                  ? { value: r, label: r }
                  : { value: String(r.value), label: String(r.label ?? r.value) }
              );
              renderSuggestions(normalized.slice(0, 12));
            })
            .catch(() => closeMenu());
        } else if (staticOptions.length > 0) {
          const normQ = normalizeSearchStr(q);
          renderSuggestions(
            staticOptions
              .filter((o) => normalizeSearchStr(o).includes(normQ))
              .slice(0, 12)
              .map((o) => ({ value: o, label: o }))
          );
        }
      };

      input.addEventListener("input", () => {
        onFieldInteraction(key);
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(triggerLookup, 250);
      });
      input.addEventListener("keydown", (e: KeyboardEvent) => {
        if (listEl.hidden || currentSuggestions.length === 0) return;
        if (e.key === "ArrowDown") {
          e.preventDefault();
          activeIdx = (activeIdx + 1) % currentSuggestions.length;
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          activeIdx = (activeIdx - 1 + currentSuggestions.length) % currentSuggestions.length;
        } else if (e.key === "Enter" && activeIdx >= 0) {
          e.preventDefault();
          input.value = currentSuggestions[activeIdx].value;
          closeMenu();
          onFieldInteraction(key);
          return;
        } else if (e.key === "Escape") {
          closeMenu();
          return;
        } else {
          return;
        }
        Array.from(listEl.children).forEach((el, idx) => {
          el.classList.toggle("active", idx === activeIdx);
        });
      });
      input.addEventListener("blur", () => {
        setTimeout(closeMenu, 150);
      });

      acWrap.append(input, listEl);
      field.appendChild(acWrap);
      fieldInputEls.set(key, input);
      valueReaders.set(key, () => input.value);
      valueSetters.set(key, (v) => {
        input.value = v !== undefined && v !== null ? String(v) : "";
      });
      valueResetters.set(key, () => {
        if (debounceTimer) clearTimeout(debounceTimer);
        closeMenu();
        input.value = schemaDefault;
      });
    } else if (xui === "textarea") {
      const schemaDefault = prop.default !== undefined ? String(prop.default) : "";
      const ctrl = createTextareaControl(doc, inputId, key, {
        defaultValue: initialOverride !== undefined ? String(initialOverride) : schemaDefault,
        placeholder: prop["x-placeholder"] ? String(prop["x-placeholder"]) : undefined,
        rows: typeof prop["x-rows"] === "number" ? prop["x-rows"] : 4,
        maxLength: typeof prop.maxLength === "number" ? prop.maxLength : undefined,
        required: required.has(key),
        spellcheck: prop["x-spellcheck"] !== false,
      });
      ctrl.element.addEventListener("input", () => onFieldInteraction(key));
      field.appendChild(ctrl.element);
      fieldInputEls.set(key, ctrl.element);
      valueReaders.set(key, ctrl.getValue);
      valueSetters.set(key, (v) => ctrl.setValue(String(v ?? "")));
      valueResetters.set(key, () => ctrl.setValue(schemaDefault));
    } else if (xui === "code") {
      const schemaDefault = prop.default !== undefined ? String(prop.default) : "";
      const ctrl = createCodeEditorControl(doc, inputId, key, {
        defaultValue: initialOverride !== undefined ? String(initialOverride) : schemaDefault,
        language: prop["x-language"] ? String(prop["x-language"]) : undefined,
        rows: typeof prop["x-rows"] === "number" ? prop["x-rows"] : 6,
        required: required.has(key),
      });
      ctrl.element.addEventListener("input", () => onFieldInteraction(key));
      field.appendChild(ctrl.element);
      fieldInputEls.set(key, ctrl.element);
      valueReaders.set(key, ctrl.getValue);
      valueSetters.set(key, (v) => ctrl.setValue(String(v ?? "")));
      valueResetters.set(key, () => ctrl.setValue(schemaDefault));
    } else if (xui === "tags") {
      const schemaDefault = Array.isArray(prop.default) ? prop.default.map(String) : [];
      const startTags = Array.isArray(initialOverride)
        ? initialOverride.map(String)
        : schemaDefault;
      const ctrl = createTagsControl(doc, inputId, startTags, () => onFieldInteraction(key));
      field.appendChild(ctrl.element);
      fieldInputEls.set(key, ctrl.element);
      valueReaders.set(key, ctrl.getValue);
      valueSetters.set(key, (v) => ctrl.setValue(Array.isArray(v) ? v.map(String) : []));
      valueResetters.set(key, () => ctrl.setValue(schemaDefault));
    } else if (xui === "date-range") {
      // Fase 4 #161: Date range (Desde / Hasta) with Argentine quick presets
      const wrap = doc.createElement("div");
      wrap.className = "date-range-wrap stack";
      const row = doc.createElement("div");
      row.className = "inline-actions";
      const fromInput = doc.createElement("input");
      fromInput.type = "date";
      fromInput.id = inputId;
      fromInput.name = `${key}_from`;
      fromInput.setAttribute("aria-label", `${title} desde`);
      const sep = doc.createElement("span");
      sep.className = "muted";
      sep.textContent = "a";
      const toInput = doc.createElement("input");
      toInput.type = "date";
      toInput.name = `${key}_to`;
      toInput.setAttribute("aria-label", `${title} hasta`);

      const defaultRange =
        prop.default && typeof prop.default === "object"
          ? (prop.default as { from?: string; to?: string })
          : {};
      const startRange =
        initialOverride && typeof initialOverride === "object"
          ? (initialOverride as { from?: string; to?: string })
          : defaultRange;
      fromInput.value = String(startRange.from ?? "");
      toInput.value = String(startRange.to ?? "");
      fromInput.addEventListener("change", () => onFieldInteraction(key));
      toInput.addEventListener("change", () => onFieldInteraction(key));
      row.append(fromInput, sep, toInput);

      const fmtIso = (d: Date) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const presetsBar = doc.createElement("div");
      presetsBar.className = "inline-actions date-range-presets";
      const presetDefs: Array<{ label: string; compute: () => [string, string] }> = [
        {
          label: "Hoy",
          compute: () => {
            const now = new Date();
            const iso = fmtIso(now);
            return [iso, iso];
          },
        },
        {
          label: "Últimos 7 días",
          compute: () => {
            const end = new Date();
            const start = new Date(end.getTime() - 6 * 86_400_000);
            return [fmtIso(start), fmtIso(end)];
          },
        },
        {
          label: "Este mes",
          compute: () => {
            const now = new Date();
            const start = new Date(now.getFullYear(), now.getMonth(), 1);
            const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
            return [fmtIso(start), fmtIso(end)];
          },
        },
        {
          label: "Mes pasado",
          compute: () => {
            const now = new Date();
            const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
            const end = new Date(now.getFullYear(), now.getMonth(), 0);
            return [fmtIso(start), fmtIso(end)];
          },
        },
      ];
      for (const p of presetDefs) {
        const b = doc.createElement("button");
        b.type = "button";
        b.className = "btn btn-sm btn-ghost";
        b.textContent = p.label;
        b.addEventListener("click", () => {
          const [f, t] = p.compute();
          fromInput.value = f;
          toInput.value = t;
          onFieldInteraction(key);
        });
        presetsBar.appendChild(b);
      }

      wrap.append(row, presetsBar);
      field.appendChild(wrap);
      fieldInputEls.set(key, fromInput);
      valueReaders.set(key, () => ({ from: fromInput.value, to: toInput.value }));
      valueSetters.set(key, (v) => {
        const obj = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
        fromInput.value = String(obj.from ?? "");
        toInput.value = String(obj.to ?? "");
      });
      valueResetters.set(key, () => {
        fromInput.value = String(defaultRange.from ?? "");
        toInput.value = String(defaultRange.to ?? "");
      });
    } else if (xui === "repeater") {
      // Fase 4 #162: Dynamic repeater control for child rows (e.g. invoice line items)
      const itemProps: Record<string, JsonSchemaProperty> =
        prop.items?.properties && typeof prop.items.properties === "object"
          ? prop.items.properties
          : {
              descripcion: { type: "string", title: "Descripción" },
              cantidad: { type: "number", title: "Cant.", default: 1 },
              precio: { type: "number", title: "Importe", default: 0 },
            };
      const itemKeys = Object.keys(itemProps);
      const makeEmptyRow = (): Record<string, unknown> => {
        const r: Record<string, unknown> = {};
        for (const ik of itemKeys) {
          const ip = itemProps[ik];
          r[ik] =
            ip.default !== undefined
              ? ip.default
              : ip.type === "number" || ip.type === "integer"
                ? 0
                : "";
        }
        return r;
      };
      const asRecordRow = (r: unknown): Record<string, unknown> =>
        r && typeof r === "object" ? (r as Record<string, unknown>) : {};

      const schemaDefault: Array<Record<string, unknown>> = Array.isArray(prop.default)
        ? prop.default.map((r: unknown) => ({ ...makeEmptyRow(), ...asRecordRow(r) }))
        : [makeEmptyRow()];
      let rowsData: Array<Record<string, unknown>> = Array.isArray(initialOverride)
        ? initialOverride.map((r: unknown) => ({ ...makeEmptyRow(), ...asRecordRow(r) }))
        : schemaDefault.map((r) => ({ ...r }));

      const wrap = doc.createElement("div");
      wrap.className = "repeater-wrap stack";
      wrap.id = inputId;
      const rowsHost = doc.createElement("div");
      rowsHost.className = "repeater-rows stack";

      const renderRepeaterRows = () => {
        rowsHost.replaceChildren();
        rowsData.forEach((rowObj, rIdx) => {
          const rowEl = doc.createElement("div");
          rowEl.className = "repeater-row";

          for (const ik of itemKeys) {
            const ip = itemProps[ik];
            const cell = doc.createElement("label");
            cell.className = "repeater-cell";
            const lbl = doc.createElement("span");
            lbl.className = "muted";
            lbl.textContent = String(ip.title ?? ik);
            const inp = doc.createElement("input");
            inp.type =
              ip.type === "number" || ip.type === "integer"
                ? "number"
                : ip.format === "date"
                  ? "date"
                  : "text";
            if (ip.type === "number") inp.step = "any";
            inp.value = String(rowObj[ik] ?? "");
            inp.setAttribute("aria-label", `${ip.title ?? ik} fila ${rIdx + 1}`);
            inp.addEventListener("input", () => {
              if (ip.type === "integer") rowObj[ik] = parseInt(inp.value, 10) || 0;
              else if (ip.type === "number") rowObj[ik] = parseFloat(inp.value) || 0;
              else rowObj[ik] = inp.value;
              onFieldInteraction(key);
            });
            cell.append(lbl, inp);
            rowEl.appendChild(cell);
          }

          const ctrls = doc.createElement("div");
          ctrls.className = "inline-actions repeater-row-actions";
          const btnUp = doc.createElement("button");
          btnUp.type = "button";
          btnUp.className = "btn btn-sm btn-ghost";
          btnUp.textContent = "↑";
          btnUp.title = "Subir ítem";
          btnUp.disabled = rIdx === 0;
          btnUp.addEventListener("click", () => {
            if (rIdx <= 0) return;
            const [item] = rowsData.splice(rIdx, 1);
            rowsData.splice(rIdx - 1, 0, item);
            renderRepeaterRows();
            onFieldInteraction(key);
          });
          const btnDown = doc.createElement("button");
          btnDown.type = "button";
          btnDown.className = "btn btn-sm btn-ghost";
          btnDown.textContent = "↓";
          btnDown.title = "Bajar ítem";
          btnDown.disabled = rIdx === rowsData.length - 1;
          btnDown.addEventListener("click", () => {
            if (rIdx >= rowsData.length - 1) return;
            const [item] = rowsData.splice(rIdx, 1);
            rowsData.splice(rIdx + 1, 0, item);
            renderRepeaterRows();
            onFieldInteraction(key);
          });
          const btnDel = doc.createElement("button");
          btnDel.type = "button";
          btnDel.className = "btn btn-sm btn-danger";
          btnDel.textContent = "×";
          btnDel.title = "Eliminar ítem";
          btnDel.addEventListener("click", () => {
            rowsData.splice(rIdx, 1);
            renderRepeaterRows();
            onFieldInteraction(key);
          });
          ctrls.append(btnUp, btnDown, btnDel);
          rowEl.appendChild(ctrls);
          rowsHost.appendChild(rowEl);
        });
      };

      const btnAdd = doc.createElement("button");
      btnAdd.type = "button";
      btnAdd.className = "btn btn-sm";
      btnAdd.textContent = "+ Agregar ítem";
      btnAdd.addEventListener("click", () => {
        rowsData.push(makeEmptyRow());
        renderRepeaterRows();
        onFieldInteraction(key);
      });

      renderRepeaterRows();
      wrap.append(rowsHost, btnAdd);
      field.appendChild(wrap);
      fieldInputEls.set(key, wrap);
      valueReaders.set(key, () => rowsData.map((r) => ({ ...r })));
      valueSetters.set(key, (v) => {
        rowsData = Array.isArray(v)
          ? v.map((r: unknown) => ({ ...makeEmptyRow(), ...asRecordRow(r) }))
          : [];
        renderRepeaterRows();
      });
      valueResetters.set(key, () => {
        rowsData = schemaDefault.map((r) => ({ ...r }));
        renderRepeaterRows();
      });
    } else if (xui === "currency") {
      // Fase 3 #113: Live es-AR currency input returning a clean numeric value
      const currencyCode = typeof prop["x-currency"] === "string" ? prop["x-currency"] : "ARS";
      const input = doc.createElement("input");
      input.type = "text";
      input.inputMode = "decimal";
      input.id = inputId;
      input.name = key;
      input.className = "currency-input";
      input.placeholder = prop["x-placeholder"] ? String(prop["x-placeholder"]) : "$ 0,00";
      const schemaDefaultNum =
        typeof prop.default === "number" && Number.isFinite(prop.default) ? prop.default : "";
      const startNum =
        typeof initialOverride === "number" && Number.isFinite(initialOverride)
          ? initialOverride
          : schemaDefaultNum;
      input.value = typeof startNum === "number" ? formatCurrencyAr(startNum, currencyCode) : "";
      if (required.has(key)) input.required = true;

      input.addEventListener("focus", () => {
        const parsed = parseCurrencyAr(input.value);
        if (typeof parsed === "number") {
          input.value = String(parsed).replace(".", ",");
        }
      });
      input.addEventListener("blur", () => {
        const parsed = parseCurrencyAr(input.value);
        if (typeof parsed === "number") {
          input.value = formatCurrencyAr(parsed, currencyCode);
        }
      });
      input.addEventListener("input", () => onFieldInteraction(key));
      field.appendChild(input);
      fieldInputEls.set(key, input);
      valueReaders.set(key, () => parseCurrencyAr(input.value));
      valueSetters.set(key, (v) => {
        const num = typeof v === "number" ? v : parseCurrencyAr(String(v ?? ""));
        input.value = typeof num === "number" ? formatCurrencyAr(num, currencyCode) : "";
      });
      valueResetters.set(key, () => {
        input.value =
          typeof schemaDefaultNum === "number"
            ? formatCurrencyAr(schemaDefaultNum, currencyCode)
            : "";
      });
    } else if (xui === "combobox" && Array.isArray(prop.enum)) {
      // Fase 3 #114: Searchable accent-insensitive combobox for long option lists
      const allOpts: string[] = prop.enum.map(String);
      const wrap = doc.createElement("div");
      wrap.className = "combobox-wrap";
      const input = doc.createElement("input");
      input.type = "text";
      input.id = inputId;
      input.name = key;
      input.className = "combobox-input";
      input.setAttribute("role", "combobox");
      input.setAttribute("aria-autocomplete", "list");
      input.setAttribute("aria-expanded", "false");
      input.placeholder = prop["x-placeholder"] ? String(prop["x-placeholder"]) : "Escribí para filtrar...";
      const schemaDefault = prop.default !== undefined ? String(prop.default) : "";
      input.value = initialOverride !== undefined ? String(initialOverride) : schemaDefault;

      const listEl = doc.createElement("ul");
      listEl.className = "combobox-list";
      listEl.setAttribute("role", "listbox");
      listEl.hidden = true;

      let matches: string[] = [...allOpts];
      let activeIdx = 0;

      const renderList = () => {
        const q = normalizeSearchStr(input.value.trim());
        matches = q ? allOpts.filter((o) => normalizeSearchStr(o).includes(q)) : [...allOpts];
        activeIdx = Math.min(activeIdx, Math.max(0, matches.length - 1));
        listEl.replaceChildren();
        for (let i = 0; i < Math.min(matches.length, 30); i++) {
          const opt = matches[i];
          const li = doc.createElement("li");
          li.className = i === activeIdx ? "combobox-opt is-active" : "combobox-opt";
          li.setAttribute("role", "option");
          li.setAttribute("aria-selected", i === activeIdx ? "true" : "false");
          li.textContent = opt;
          li.addEventListener("mousedown", (ev) => {
            ev.preventDefault();
            input.value = opt;
            listEl.hidden = true;
            input.setAttribute("aria-expanded", "false");
            onFieldInteraction(key);
          });
          listEl.appendChild(li);
        }
        listEl.hidden = matches.length === 0;
        input.setAttribute("aria-expanded", listEl.hidden ? "false" : "true");
      };

      input.addEventListener("focus", renderList);
      input.addEventListener("input", () => {
        activeIdx = 0;
        renderList();
        onFieldInteraction(key);
      });
      input.addEventListener("keydown", (e: KeyboardEvent) => {
        if (listEl.hidden) return;
        if (e.key === "ArrowDown") {
          e.preventDefault();
          activeIdx = (activeIdx + 1) % Math.max(1, matches.length);
          renderList();
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          activeIdx = (activeIdx - 1 + matches.length) % Math.max(1, matches.length);
          renderList();
        } else if (e.key === "Enter" && matches[activeIdx]) {
          e.preventDefault();
          input.value = matches[activeIdx];
          listEl.hidden = true;
          input.setAttribute("aria-expanded", "false");
          onFieldInteraction(key);
        } else if (e.key === "Escape") {
          listEl.hidden = true;
          input.setAttribute("aria-expanded", "false");
        }
      });
      input.addEventListener("blur", () => {
        setTimeout(() => {
          listEl.hidden = true;
          input.setAttribute("aria-expanded", "false");
        }, 120);
      });

      wrap.append(input, listEl);
      field.appendChild(wrap);
      fieldInputEls.set(key, input);
      valueReaders.set(key, () => input.value);
      valueSetters.set(key, (v) => {
        input.value = String(v ?? "");
      });
      valueResetters.set(key, () => {
        input.value = schemaDefault;
      });
    } else if (xui === "segmented" && Array.isArray(prop.enum) && prop.enum.length >= 2) {
      // Fase 8 #365: Segmented mutually-exclusive button control for 2–4 short options
      const choices: string[] = prop.enum.map(String);
      const schemaDefault =
        prop.default !== undefined && choices.includes(String(prop.default))
          ? String(prop.default)
          : choices[0];
      let currentSeg =
        initialOverride !== undefined && choices.includes(String(initialOverride))
          ? String(initialOverride)
          : schemaDefault;

      const segWrap = doc.createElement("div");
      segWrap.id = inputId;
      segWrap.className = "segmented-control";
      segWrap.setAttribute("role", "radiogroup");
      segWrap.setAttribute("aria-label", title);
      const segButtons: HTMLButtonElement[] = [];

      const renderSeg = () => {
        segButtons.forEach((b, idx) => {
          const active = choices[idx] === currentSeg;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-checked", active ? "true" : "false");
          b.tabIndex = active ? 0 : -1;
        });
      };

      const selectSeg = (idx: number, focus = false) => {
        currentSeg = choices[idx];
        renderSeg();
        if (focus) segButtons[idx]?.focus();
        onFieldInteraction(key);
      };

      choices.forEach((choice, idx) => {
        const b = doc.createElement("button");
        b.type = "button";
        b.className = "segmented-btn";
        b.setAttribute("role", "radio");
        b.textContent = choice;
        b.addEventListener("click", () => selectSeg(idx));
        b.addEventListener("keydown", (e: KeyboardEvent) => {
          if (e.key === "ArrowRight" || e.key === "ArrowDown") {
            e.preventDefault();
            selectSeg((idx + 1) % choices.length, true);
          } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
            e.preventDefault();
            selectSeg((idx - 1 + choices.length) % choices.length, true);
          }
        });
        segButtons.push(b);
        segWrap.appendChild(b);
      });

      renderSeg();
      field.appendChild(segWrap);
      fieldInputEls.set(key, segButtons[0] ?? segWrap);
      valueReaders.set(key, () => currentSeg);
      valueSetters.set(key, (v) => {
        const s = String(v ?? "");
        if (choices.includes(s)) {
          currentSeg = s;
          renderSeg();
        }
      });
      valueResetters.set(key, () => {
        currentSeg = schemaDefault;
        renderSeg();
      });
    } else if (xui === "signature-pad") {
      // Fase 10 #463: Local handwritten signature pad capturing strokes on canvas -> PNG data URL
      let currentSigDataUrl =
        typeof initialOverride === "string"
          ? initialOverride
          : typeof prop.default === "string"
            ? prop.default
            : "";
      const sigWrap = doc.createElement("div");
      sigWrap.className = "signature-pad-wrap stack";
      sigWrap.id = inputId;

      const canvas = doc.createElement("canvas");
      canvas.className = "signature-pad-canvas";
      canvas.width = 420;
      canvas.height = 130;
      canvas.setAttribute("role", "img");
      canvas.setAttribute("aria-label", `Panel de firma: ${title}`);

      let ctx: CanvasRenderingContext2D | null = null;
      if (typeof canvas.getContext === "function") {
        try {
          ctx = canvas.getContext("2d");
        } catch {
          ctx = null;
        }
      }
      let drawing = false;
      let hasStroke = Boolean(currentSigDataUrl);

      const sigStatus = doc.createElement("span");
      sigStatus.className = "muted";
      sigStatus.textContent = hasStroke ? "Firma capturada ✓" : "Firmá con el mouse o pantalla táctil";

      const getPos = (ev: MouseEvent | PointerEvent) => {
        const rect = canvas.getBoundingClientRect();
        const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
        const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
        return {
          x: (ev.clientX - rect.left) * scaleX,
          y: (ev.clientY - rect.top) * scaleY,
        };
      };

      const startDraw = (ev: MouseEvent) => {
        if (!ctx) return;
        drawing = true;
        const p = getPos(ev);
        ctx.strokeStyle = "#1b2620";
        ctx.lineWidth = 2.2;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
      };
      const moveDraw = (ev: MouseEvent) => {
        if (!drawing || !ctx) return;
        const p = getPos(ev);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        hasStroke = true;
      };
      const endDraw = () => {
        if (!drawing) return;
        drawing = false;
        if (hasStroke) {
          try {
            currentSigDataUrl = canvas.toDataURL("image/png");
          } catch {
            currentSigDataUrl = "data:image/png;base64,iVBORw0KGgo=";
          }
          sigStatus.textContent = "Firma capturada ✓";
          onFieldInteraction(key);
        }
      };

      canvas.addEventListener("mousedown", startDraw);
      canvas.addEventListener("mousemove", moveDraw);
      canvas.addEventListener("mouseup", endDraw);
      canvas.addEventListener("mouseleave", endDraw);

      const btnClearSig = doc.createElement("button");
      btnClearSig.type = "button";
      btnClearSig.className = "btn btn-sm btn-ghost signature-clear-btn";
      btnClearSig.textContent = "Limpiar firma";
      btnClearSig.addEventListener("click", () => {
        if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
        currentSigDataUrl = "";
        hasStroke = false;
        sigStatus.textContent = "Firmá con el mouse o pantalla táctil";
        onFieldInteraction(key);
      });

      const sigBar = doc.createElement("div");
      sigBar.className = "inline-actions";
      sigBar.style.justifyContent = "space-between";
      sigBar.append(sigStatus, btnClearSig);

      sigWrap.append(canvas, sigBar);
      field.appendChild(sigWrap);
      fieldInputEls.set(key, btnClearSig);
      valueReaders.set(key, () => currentSigDataUrl);
      valueSetters.set(key, (v) => {
        currentSigDataUrl = String(v ?? "");
        hasStroke = Boolean(currentSigDataUrl);
        sigStatus.textContent = hasStroke ? "Firma capturada ✓" : "Firmá con el mouse o pantalla táctil";
      });
      valueResetters.set(key, () => {
        if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
        currentSigDataUrl = "";
        hasStroke = false;
        sigStatus.textContent = "Firmá con el mouse o pantalla táctil";
      });
    } else if (xui === "json-viewer") {
      // Fase 9 #415: Read-only collapsible JSON inspector built with safe DOM nodes (no innerHTML)
      let currentJsonVal: unknown =
        initialOverride !== undefined ? initialOverride : prop.default ?? {};
      const viewerWrap = doc.createElement("div");
      viewerWrap.id = inputId;
      viewerWrap.className = "json-viewer";
      viewerWrap.setAttribute("role", "region");
      viewerWrap.setAttribute("aria-label", title);

      const renderJsonNode = (val: unknown, nodeKey?: string, depth = 0): HTMLElement => {
        if (val !== null && typeof val === "object") {
          const isArr = Array.isArray(val);
          const entries = isArr
            ? (val as unknown[]).map((v, i) => [String(i), v] as const)
            : Object.entries(val as Record<string, unknown>);
          const det = doc.createElement("details");
          det.className = "json-viewer-branch";
          det.open = depth < 2;
          const sum = doc.createElement("summary");
          sum.className = "json-viewer-summary";
          const prefix = nodeKey !== undefined ? `${nodeKey}: ` : "";
          sum.textContent = isArr
            ? `${prefix}[${entries.length} elemento(s)]`
            : `${prefix}{${entries.length} clave(s)}`;
          det.appendChild(sum);
          const body = doc.createElement("div");
          body.className = "json-viewer-children";
          for (const [k, v] of entries) {
            body.appendChild(renderJsonNode(v, k, depth + 1));
          }
          det.appendChild(body);
          return det;
        }
        const leaf = doc.createElement("div");
        leaf.className = "json-viewer-leaf";
        if (nodeKey !== undefined) {
          const kSpan = doc.createElement("span");
          kSpan.className = "json-viewer-key";
          kSpan.textContent = `${nodeKey}: `;
          leaf.appendChild(kSpan);
        }
        const vSpan = doc.createElement("span");
        vSpan.className = `json-viewer-val json-type-${val === null ? "null" : typeof val}`;
        vSpan.textContent = typeof val === "string" ? `"${val}"` : String(val);
        leaf.appendChild(vSpan);
        return leaf;
      };

      const redrawJson = () => {
        viewerWrap.replaceChildren();
        let parsed = currentJsonVal;
        if (typeof parsed === "string") {
          try {
            parsed = JSON.parse(parsed);
          } catch {
            // keep raw string
          }
        }
        viewerWrap.appendChild(renderJsonNode(parsed, undefined, 0));
      };
      redrawJson();

      field.appendChild(viewerWrap);
      fieldInputEls.set(key, viewerWrap);
      valueReaders.set(key, () => currentJsonVal);
      valueSetters.set(key, (v) => {
        currentJsonVal = v;
        redrawJson();
      });
      valueResetters.set(key, () => {
        currentJsonVal = prop.default ?? {};
        redrawJson();
      });
    } else if (xui === "rating") {
      // Fase 7 #312: Accessible keyboard-navigable 1-5 star rating control
      const maxStars = Math.max(
        2,
        Math.min(10, typeof prop.maximum === "number" ? Math.round(prop.maximum) : 5)
      );
      const schemaDefault =
        typeof prop.default === "number" ? Math.max(0, Math.min(maxStars, Math.round(prop.default))) : 0;
      let currentRating =
        typeof initialOverride === "number"
          ? Math.max(0, Math.min(maxStars, Math.round(initialOverride)))
          : schemaDefault;

      const ratingWrap = doc.createElement("div");
      ratingWrap.className = "rating-control";
      ratingWrap.id = inputId;
      ratingWrap.setAttribute("role", "radiogroup");
      ratingWrap.setAttribute("aria-label", title);

      const starButtons: HTMLButtonElement[] = [];
      const ratingOut = doc.createElement("output");
      ratingOut.className = "rating-output muted";

      const renderStars = () => {
        starButtons.forEach((btn, idx) => {
          const starVal = idx + 1;
          const active = starVal <= currentRating;
          btn.textContent = active ? "★" : "☆";
          btn.classList.toggle("is-filled", active);
          btn.setAttribute("aria-checked", starVal === currentRating ? "true" : "false");
          btn.tabIndex =
            currentRating === starVal || (currentRating === 0 && starVal === 1) ? 0 : -1;
        });
        ratingOut.textContent = currentRating > 0 ? `${currentRating} / ${maxStars}` : "Sin puntuar";
      };

      const setRating = (val: number, focusIdx?: number) => {
        currentRating = Math.max(0, Math.min(maxStars, Math.round(val)));
        renderStars();
        if (typeof focusIdx === "number" && starButtons[focusIdx]) {
          starButtons[focusIdx].focus();
        }
        onFieldInteraction(key);
      };

      for (let i = 1; i <= maxStars; i += 1) {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "rating-star-btn";
        btn.setAttribute("role", "radio");
        btn.setAttribute("aria-label", `${i} de ${maxStars} estrellas`);
        btn.addEventListener("click", () => setRating(i));
        btn.addEventListener("keydown", (e: KeyboardEvent) => {
          if (e.key === "ArrowRight" || e.key === "ArrowUp") {
            e.preventDefault();
            const next = Math.min(maxStars, (currentRating || i) + 1);
            setRating(next, next - 1);
          } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
            e.preventDefault();
            const prev = Math.max(1, (currentRating || i) - 1);
            setRating(prev, prev - 1);
          } else if (e.key === "Home") {
            e.preventDefault();
            setRating(1, 0);
          } else if (e.key === "End") {
            e.preventDefault();
            setRating(maxStars, maxStars - 1);
          } else if (/^[1-9]$/.test(e.key) && Number(e.key) <= maxStars) {
            e.preventDefault();
            const n = Number(e.key);
            setRating(n, n - 1);
          }
        });
        starButtons.push(btn);
        ratingWrap.appendChild(btn);
      }

      renderStars();
      ratingWrap.appendChild(ratingOut);
      field.appendChild(ratingWrap);
      fieldInputEls.set(key, starButtons[0] ?? ratingWrap);
      valueReaders.set(key, () => currentRating);
      valueSetters.set(key, (v) => {
        currentRating = Math.max(0, Math.min(maxStars, Number(v) || 0));
        renderStars();
      });
      valueResetters.set(key, () => {
        currentRating = schemaDefault;
        renderStars();
      });
    } else if (xui === "duration") {
      // Fase 7 #313: Hours & minutes (HH:MM) duration input
      const parseDuration = (v: unknown): { h: number; m: number } => {
        if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
          const total = Math.round(v);
          return { h: Math.floor(total / 60), m: total % 60 };
        }
        const match = String(v ?? "").trim().match(/^(\d{1,3}):(\d{1,2})$/);
        if (match) {
          return {
            h: Math.max(0, Math.min(999, Number(match[1]))),
            m: Math.max(0, Math.min(59, Number(match[2]))),
          };
        }
        return { h: 0, m: 0 };
      };
      const schemaDef = parseDuration(prop.default ?? "00:00");
      const startDur =
        initialOverride !== undefined ? parseDuration(initialOverride) : schemaDef;

      const durWrap = doc.createElement("div");
      durWrap.className = "duration-control inline-actions";

      const hoursIn = doc.createElement("input");
      hoursIn.type = "number";
      hoursIn.id = inputId;
      hoursIn.min = "0";
      hoursIn.max = "999";
      hoursIn.step = "1";
      hoursIn.value = String(startDur.h);
      hoursIn.className = "duration-hours";
      hoursIn.setAttribute("aria-label", `${title} — horas`);

      const sep = doc.createElement("span");
      sep.className = "duration-sep";
      sep.textContent = "h :";

      const minsIn = doc.createElement("input");
      minsIn.type = "number";
      minsIn.min = "0";
      minsIn.max = "59";
      minsIn.step = "1";
      minsIn.value = String(startDur.m);
      minsIn.className = "duration-minutes";
      minsIn.setAttribute("aria-label", `${title} — minutos`);

      const minLbl = doc.createElement("span");
      minLbl.className = "muted";
      minLbl.textContent = "min";

      const formatDur = () => {
        const h = Math.max(0, Math.min(999, Math.floor(Number(hoursIn.value) || 0)));
        const m = Math.max(0, Math.min(59, Math.floor(Number(minsIn.value) || 0)));
        return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
      };

      const onDurChange = () => onFieldInteraction(key);
      hoursIn.addEventListener("input", onDurChange);
      minsIn.addEventListener("input", onDurChange);

      durWrap.append(hoursIn, sep, minsIn, minLbl);
      field.appendChild(durWrap);
      fieldInputEls.set(key, hoursIn);

      valueReaders.set(key, () => {
        if (prop.type === "integer" || prop.type === "number" || prop["x-format"] === "minutes") {
          const h = Math.max(0, Math.floor(Number(hoursIn.value) || 0));
          const m = Math.max(0, Math.min(59, Math.floor(Number(minsIn.value) || 0)));
          return h * 60 + m;
        }
        return formatDur();
      });
      valueSetters.set(key, (v) => {
        const d = parseDuration(v);
        hoursIn.value = String(d.h);
        minsIn.value = String(d.m);
      });
      valueResetters.set(key, () => {
        hoursIn.value = String(schemaDef.h);
        minsIn.value = String(schemaDef.m);
      });
    } else if (xui === "range") {
      const row = doc.createElement("div");
      row.className = "range-row";
      const input = doc.createElement("input");
      input.type = "range";
      input.id = inputId;
      input.name = key;
      input.min = String(prop.minimum ?? 0);
      input.max = String(prop.maximum ?? 100);
      input.step = String(prop["x-step"] ?? (prop.type === "integer" ? 1 : 0.5));
      const schemaDefault = String(prop.default ?? prop.minimum ?? 50);
      input.value = initialOverride !== undefined ? String(initialOverride) : schemaDefault;

      const out = doc.createElement("output");
      out.className = "range-value";
      out.htmlFor = inputId;
      const suffix = prop["x-unit"] ? ` ${prop["x-unit"]}` : "";
      const sync = () => {
        out.textContent = `${input.value}${suffix}`;
      };
      input.addEventListener("input", () => {
        sync();
        onFieldInteraction(key);
      });
      sync();

      row.append(input, out);
      field.appendChild(row);
      fieldInputEls.set(key, input);
      valueReaders.set(key, () => Number(input.value));
      valueSetters.set(key, (v) => {
        input.value = String(v ?? schemaDefault);
        sync();
      });
      valueResetters.set(key, () => {
        input.value = schemaDefault;
        sync();
      });
    } else if (xui === "color") {
      const row = doc.createElement("div");
      row.className = "color-row";
      const input = doc.createElement("input");
      input.type = "color";
      input.id = inputId;
      input.name = key;
      const schemaDefault = typeof prop.default === "string" ? prop.default : "#2d6a4f";
      input.value = typeof initialOverride === "string" ? initialOverride : schemaDefault;

      const out = doc.createElement("output");
      out.className = "muted";
      out.htmlFor = inputId;
      const sync = () => {
        out.textContent = input.value.toUpperCase();
      };
      input.addEventListener("input", () => {
        sync();
        onFieldInteraction(key);
      });
      sync();

      row.append(input, out);
      field.appendChild(row);
      fieldInputEls.set(key, input);
      valueReaders.set(key, () => input.value);
      valueSetters.set(key, (v) => {
        input.value = typeof v === "string" ? v : schemaDefault;
        sync();
      });
      valueResetters.set(key, () => {
        input.value = schemaDefault;
        sync();
      });
    } else if (prop.type === "boolean") {
      const lbl = doc.createElement("label");
      lbl.className = xui === "switch" ? "switch-option" : "inline-option";
      const input = doc.createElement("input");
      input.type = "checkbox";
      input.id = inputId;
      input.name = key;
      if (xui === "switch") input.setAttribute("role", "switch");
      const schemaDefault = prop.default === true;
      input.checked = typeof initialOverride === "boolean" ? initialOverride : schemaDefault;
      input.addEventListener("change", () => onFieldInteraction(key));
      lbl.append(input, doc.createTextNode(prop["x-label"] ? String(prop["x-label"]) : "Activado"));
      field.appendChild(lbl);
      fieldInputEls.set(key, input);
      valueReaders.set(key, () => input.checked);
      valueSetters.set(key, (v) => {
        input.checked = Boolean(v);
      });
      valueResetters.set(key, () => {
        input.checked = schemaDefault;
      });
    } else if (Array.isArray(prop.enum)) {
      const select = doc.createElement("select");
      select.id = inputId;
      select.name = key;
      const schemaDefault =
        prop.default !== undefined ? String(prop.default) : String(prop.enum[0] ?? "");
      const startVal = initialOverride !== undefined ? String(initialOverride) : schemaDefault;
      for (const optVal of prop.enum) {
        const opt = doc.createElement("option");
        opt.value = String(optVal);
        opt.textContent = String(optVal);
        if (startVal === opt.value) opt.selected = true;
        select.appendChild(opt);
      }
      select.addEventListener("change", () => onFieldInteraction(key));
      field.appendChild(select);
      fieldInputEls.set(key, select);
      valueReaders.set(key, () => select.value);
      valueSetters.set(key, (v) => {
        select.value = String(v ?? schemaDefault);
      });
      valueResetters.set(key, () => {
        select.value = schemaDefault;
      });
    } else {
      const input = doc.createElement("input");
      input.id = inputId;
      input.name = key;
      if (prop.type === "number" || prop.type === "integer") {
        // Fase 11 #512: Use decimal inputMode text when x-forgiving is enabled, else standard number
        if (prop["x-forgiving"]) {
          input.type = "text";
          input.inputMode = prop.type === "integer" ? "numeric" : "decimal";
        } else {
          input.type = "number";
          if (prop.type === "number") input.step = "any";
          if (prop.minimum !== undefined) input.min = String(prop.minimum);
          if (prop.maximum !== undefined) input.max = String(prop.maximum);
        }
      } else if (prop.format === "date" || xui === "date") {
        input.type = "date";
      } else if (prop.format === "time" || xui === "time") {
        input.type = "time";
      } else if (prop.format === "date-time" || xui === "datetime") {
        input.type = "datetime-local";
      } else if (prop.format === "email") {
        input.type = "email";
      } else if (prop.format === "uri") {
        input.type = "url";
      } else {
        input.type = "text";
      }
      if (prop["x-placeholder"]) input.placeholder = String(prop["x-placeholder"]);
      const schemaDefault =
        prop.default !== undefined && prop.default !== null ? String(prop.default) : "";
      input.value =
        initialOverride !== undefined && initialOverride !== null
          ? String(initialOverride)
          : schemaDefault;
      if (typeof prop.maxLength === "number") input.maxLength = prop.maxLength;
      if (required.has(key)) input.required = true;
      input.addEventListener("input", () => onFieldInteraction(key));

      // Fase 12 #565 (Fitts's Law): Wide `−` / `+` stepper buttons alongside numeric/duration inputs
      if (prop.type === "number" || prop.type === "integer" || xui === "duration") {
        input.classList.add("tabular-nums");
        const stepRow = doc.createElement("div");
        stepRow.className = "number-stepper-wrap inline-actions";
        const stepSize =
          typeof prop["x-step"] === "number" && prop["x-step"] > 0
            ? prop["x-step"]
            : prop.type === "integer"
              ? 1
              : 1;
        const applyDelta = (dir: -1 | 1) => {
          const cur = Number(normalizeForgivingInput(input.value, "number")) || 0;
          let next = Number((cur + dir * stepSize).toFixed(4));
          if (typeof prop.minimum === "number") next = Math.max(prop.minimum, next);
          if (typeof prop.maximum === "number") next = Math.min(prop.maximum, next);
          input.value = String(next);
          onFieldInteraction(key);
        };
        const btnDec = doc.createElement("button");
        btnDec.type = "button";
        btnDec.className = "btn number-step-btn";
        btnDec.textContent = "−";
        btnDec.setAttribute("aria-label", `Disminuir ${title}`);
        btnDec.addEventListener("click", () => applyDelta(-1));

        const btnInc = doc.createElement("button");
        btnInc.type = "button";
        btnInc.className = "btn number-step-btn";
        btnInc.textContent = "+";
        btnInc.setAttribute("aria-label", `Aumentar ${title}`);
        btnInc.addEventListener("click", () => applyDelta(1));

        stepRow.append(btnDec, input, btnInc);
        field.appendChild(stepRow);
      } else {
        field.appendChild(input);
      }
      fieldInputEls.set(key, input);

      valueReaders.set(key, () => {
        if (prop.type === "number" || prop.type === "integer") {
          if (input.value.trim() === "") return "";
          const norm = normalizeForgivingInput(input.value, "number");
          return Number(norm);
        }
        return input.value;
      });
      valueSetters.set(key, (v) => {
        input.value = v !== undefined && v !== null ? String(v) : "";
      });
      valueResetters.set(key, () => {
        input.value = schemaDefault;
      });
    }

    field.appendChild(errEl);
    syncAriaDescribedBy(key, false);
    getSectionTarget(prop).appendChild(field);
    fieldContainers.set(key, { el: field, cond: prop["x-visible-when"] });
  }

  syncConditionalFields();

  // Fase 6 #261: Multi-step wizard stepper (`x-ui: "stepper"` or fields with `x-step`)
  const stepTitles: string[] = Array.isArray(schema?.["x-steps"])
    ? (schema["x-steps"] as unknown[]).map(String)
    : [];
  const fieldStepMap = new Map<string, number>();
  let maxStep = stepTitles.length;
  for (const [k, prop] of Object.entries(properties)) {
    const sn = typeof prop["x-step"] === "number" ? Math.max(1, Math.floor(prop["x-step"])) : 1;
    fieldStepMap.set(k, sn);
    if (sn > maxStep) maxStep = sn;
  }
  const isStepper =
    schema?.["x-ui"] === "stepper" || stepTitles.length > 1 || maxStep > 1;
  let currentStep = 1;
  let stepperBar: HTMLElement | null = null;
  let btnStepPrev: HTMLButtonElement | null = null;
  let btnStepNext: HTMLButtonElement | null = null;

  const validateStepFields = (stepNum: number): string | null => {
    let firstBad: string | null = null;
    for (const [k, prop] of Object.entries(properties)) {
      if ((fieldStepMap.get(k) ?? 1) !== stepNum) continue;
      const container = fieldContainers.get(k);
      if (container && container.el.dataset.condHidden === "true") continue;
      const val = valueReaders.get(k)?.() ?? null;
      const errMsg = validateFieldValue(k, prop, val, required.has(k));
      setFieldError(k, errMsg);
      if (errMsg && !firstBad) firstBad = k;
    }
    return firstBad;
  };

  const applyStepperView = () => {
    if (!isStepper) return;
    for (const [k, container] of fieldContainers) {
      const fStep = fieldStepMap.get(k) ?? 1;
      const condHidden = container.el.dataset.condHidden === "true";
      container.el.hidden = condHidden || fStep !== currentStep;
    }
    if (stepperBar) {
      const label = stepTitles[currentStep - 1]
        ? `Paso ${currentStep} de ${maxStep}: ${stepTitles[currentStep - 1]}`
        : `Paso ${currentStep} de ${maxStep}`;
      const heading = stepperBar.querySelector(".stepper-label");
      if (heading) heading.textContent = label;
      Array.from(stepperBar.querySelectorAll<HTMLElement>(".stepper-pill")).forEach((pill, i) => {
        pill.classList.toggle("is-active", i + 1 === currentStep);
        pill.classList.toggle("is-done", i + 1 < currentStep);
      });
    }
    if (btnStepPrev) btnStepPrev.hidden = currentStep <= 1;
    if (btnStepNext) btnStepNext.hidden = currentStep >= maxStep;
    submitBtn.hidden = currentStep < maxStep;
  };

  if (isStepper) {
    stepperBar = doc.createElement("div");
    stepperBar.className = "form-stepper-bar";
    stepperBar.setAttribute("role", "status");
    const stepLbl = doc.createElement("strong");
    stepLbl.className = "stepper-label";
    const pills = doc.createElement("div");
    pills.className = "stepper-pills";
    for (let s = 1; s <= maxStep; s++) {
      const pill = doc.createElement("span");
      pill.className = "stepper-pill";
      pill.textContent = stepTitles[s - 1] ? `${s}. ${stepTitles[s - 1]}` : `Paso ${s}`;
      pills.appendChild(pill);
    }
    stepperBar.append(stepLbl, pills);
    form.insertBefore(stepperBar, form.firstChild);
  }

  // Action buttons row: Submit (Ctrl+Enter), Duplicate last submission (#65), Reset (#23)
  const actionsRow = doc.createElement("div");
  actionsRow.className = "form-actions-row";

  const submitBtn = doc.createElement("button");
  submitBtn.type = "submit";
  submitBtn.className = "btn btn-primary";
  submitBtn.title = "Atajo: Ctrl+Enter";
  submitBtn.textContent = submitLabel || "Enviar";

  if (isStepper) {
    btnStepPrev = doc.createElement("button");
    btnStepPrev.type = "button";
    btnStepPrev.className = "btn";
    btnStepPrev.textContent = "← Anterior";
    btnStepPrev.addEventListener("click", () => {
      if (currentStep > 1) {
        currentStep -= 1;
        applyStepperView();
      }
    });

    btnStepNext = doc.createElement("button");
    btnStepNext.type = "button";
    btnStepNext.className = "btn btn-primary";
    btnStepNext.textContent = "Siguiente →";
    btnStepNext.addEventListener("click", () => {
      const bad = validateStepFields(currentStep);
      if (bad) {
        fieldInputEls.get(bad)?.focus();
        return;
      }
      if (currentStep < maxStep) {
        currentStep += 1;
        applyStepperView();
      }
    });
    actionsRow.append(btnStepPrev, btnStepNext);
    applyStepperView();
  }

  // Fase 10 #464: Saved form data presets selector (save & apply frequent form values in 1 click)
  const formPresetsKey = `palta_form_presets:${draftKey ?? "__default_form__"}`;
  interface FormPresetEntry {
    name: string;
    values: Record<string, unknown>;
  }
  const loadFormPresets = (): FormPresetEntry[] => {
    try {
      const raw = globalThis.localStorage?.getItem(formPresetsKey);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };
  const saveFormPresets = (list: FormPresetEntry[]) => {
    try {
      globalThis.localStorage?.setItem(formPresetsKey, JSON.stringify(list));
    } catch {
      // ignore storage restrictions
    }
  };
  const presetsWrap = doc.createElement("div");
  presetsWrap.className = "form-presets-bar inline-actions";
  const presetSelect = doc.createElement("select");
  presetSelect.className = "form-preset-select";
  presetSelect.setAttribute("aria-label", "Aplicar plantilla de datos de formulario");
  const rebuildPresetSelect = () => {
    presetSelect.replaceChildren();
    const defOpt = doc.createElement("option");
    defOpt.value = "";
    defOpt.textContent = "Plantillas de datos…";
    presetSelect.appendChild(defOpt);
    for (const pr of loadFormPresets()) {
      const opt = doc.createElement("option");
      opt.value = pr.name;
      opt.textContent = pr.name;
      presetSelect.appendChild(opt);
    }
  };
  rebuildPresetSelect();
  presetSelect.addEventListener("change", () => {
    const chosen = loadFormPresets().find((p) => p.name === presetSelect.value);
    if (!chosen) return;
    for (const [k, setter] of valueSetters) {
      if (k in chosen.values) setter(chosen.values[k]);
    }
    syncConditionalFields();
    persistDraft();
    formOpts?.onDirtyChange?.(true);
    presetSelect.value = "";
  });
  const btnSaveFormPreset = doc.createElement("button");
  btnSaveFormPreset.type = "button";
  btnSaveFormPreset.className = "btn btn-sm btn-ghost form-preset-save-btn";
  btnSaveFormPreset.textContent = "+ Guardar preset";
  btnSaveFormPreset.addEventListener("click", () => {
    const name = doc.defaultView?.prompt?.("Nombre para esta plantilla de datos (ej.: Proveedor habitual):")?.trim();
    if (!name) return;
    const snap: Record<string, unknown> = {};
    for (const [k, prop] of Object.entries(properties)) {
      if (prop["x-ui"] === "file-picker") continue;
      const reader = valueReaders.get(k);
      if (reader) snap[k] = reader();
    }
    const next = loadFormPresets().filter((p) => p.name !== name);
    next.push({ name, values: snap });
    saveFormPresets(next);
    rebuildPresetSelect();
  });
  presetsWrap.append(presetSelect, btnSaveFormPreset);
  actionsRow.appendChild(presetsWrap);

  // Fase 2 #65: Duplicate last submitted record button
  const dupBtn = doc.createElement("button");
  dupBtn.type = "button";
  dupBtn.className = "btn btn-sm";
  dupBtn.textContent = "Duplicar último enviado";
  const lastKey = draftKey ?? "__default_form__";
  dupBtn.hidden = !lastSubmittedPayloads.has(lastKey);
  dupBtn.addEventListener("click", () => {
    const prev = lastSubmittedPayloads.get(lastKey);
    if (!prev) return;
    for (const [k, setter] of valueSetters) {
      if (k in prev) setter(prev[k]);
    }
    syncConditionalFields();
    persistDraft();
    formOpts?.onDirtyChange?.(true);
  });

  const resetBtn = doc.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "btn btn-ghost";
  resetBtn.textContent = "Limpiar formulario";
  let confirmResetArmed = false;
  let resetArmTimer: ReturnType<typeof setTimeout> | null = null;

  const disarmReset = () => {
    confirmResetArmed = false;
    resetBtn.textContent = "Limpiar formulario";
    resetBtn.classList.remove("btn-danger");
    if (resetArmTimer) {
      clearTimeout(resetArmTimer);
      resetArmTimer = null;
    }
  };

  resetBtn.addEventListener("click", () => {
    if (!confirmResetArmed) {
      confirmResetArmed = true;
      resetBtn.textContent = "¿Confirmar limpieza?";
      resetBtn.classList.add("btn-danger");
      resetArmTimer = setTimeout(disarmReset, 4500);
      return;
    }
    disarmReset();
    for (const [k, resetFn] of valueResetters) {
      resetFn();
      setFieldError(k, null);
    }
    errorSummary.hidden = true;
    errorSummary.replaceChildren();
    if (draftKey) clearFormDraft(draftKey);
    draftNotice.hidden = true;
    formOpts?.onDirtyChange?.(false);
  });

  // Fase 11 #514 (H7 Efficiency): Optional "Guardar y cargar otro" button preserving sticky context fields
  let submitAndAddAnother = false;
  const hasStickyFields = Object.values(properties).some((p) => p["x-sticky"] === true);
  const enableSaveAndNew = schema?.["x-save-and-new"] === true || hasStickyFields;
  const saveAndNewBtn = doc.createElement("button");
  saveAndNewBtn.type = "button";
  saveAndNewBtn.className = "btn save-and-new-btn";
  saveAndNewBtn.textContent = `${submitLabel} y cargar otro`;
  saveAndNewBtn.hidden = !enableSaveAndNew;
  saveAndNewBtn.addEventListener("click", () => {
    submitAndAddAnother = true;
    if (typeof form.requestSubmit === "function") {
      form.requestSubmit();
    } else {
      form.dispatchEvent(new Event("submit", { cancelable: true }));
    }
  });

  actionsRow.append(submitBtn, saveAndNewBtn, dupBtn, resetBtn);
  // Fase 11 #534 (H1 / H9): Never leave a disabled write/import button silent — display explicit reason
  const explicitDisabledReason =
    formOpts?.disabledReason?.trim() ||
    (typeof schema?.["x-disabled-reason"] === "string" ? schema["x-disabled-reason"].trim() : "");
  if (explicitDisabledReason) {
    submitBtn.disabled = true;
    saveAndNewBtn.disabled = true;
    const reasonEl = doc.createElement("span");
    reasonEl.className = "disabled-reason-hint muted";
    reasonEl.textContent = explicitDisabledReason;
    actionsRow.appendChild(reasonEl);
  }
  form.appendChild(actionsRow);

  // Ctrl+Enter / Cmd+Enter submits form from any input/textarea/editor (#24)
  form.addEventListener("keydown", (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      if (typeof form.requestSubmit === "function") {
        form.requestSubmit();
      } else {
        form.dispatchEvent(new Event("submit", { cancelable: true }));
      }
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    disarmReset();
    const payload: Record<string, unknown> = {};
    let firstInvalidKey: string | null = null;

    for (const [key, prop] of Object.entries(properties)) {
      const container = fieldContainers.get(key);
      if (container && container.el.hidden && !isStepper) {
        continue;
      }
      if (container && container.el.dataset.condHidden === "true") {
        continue;
      }
      applyForgivingForKey(key);
      blurredFields.add(key);
      const reader = valueReaders.get(key);
      const val = reader ? reader() : null;
      const errMsg = validateFieldValue(key, prop, val, required.has(key));
      setFieldError(key, errMsg);
      if (errMsg && !firstInvalidKey) {
        firstInvalidKey = key;
      }
      payload[key] = val;
      if (csvColumnMaps.has(key)) {
        payload[`${key}_column_map`] = { ...csvColumnMaps.get(key)! };
      }
      if (pastedTables.has(key)) {
        payload[`${key}_pasted_table`] = pastedTables.get(key);
      }
    }

    // Fase 5 #213: Declarative cross-field validation (`x-greater-than`, `x-matches`)
    for (const [key, prop] of Object.entries(properties)) {
      const container = fieldContainers.get(key);
      if (container && container.el.hidden) continue;
      if (fieldErrorEls.get(key)?.textContent) continue; // already has per-field error

      const val = payload[key];
      const gtTarget = typeof prop["x-greater-than"] === "string" ? prop["x-greater-than"] : null;
      if (gtTarget && gtTarget in payload) {
        const other = payload[gtTarget];
        const targetLabel = String(properties[gtTarget]?.title ?? gtTarget);
        const bothPresent =
          val !== "" &&
          val !== null &&
          val !== undefined &&
          other !== "" &&
          other !== null &&
          other !== undefined;
        if (bothPresent) {
          const isNumeric = typeof val === "number" || typeof other === "number";
          const failed = isNumeric
            ? Number(val) < Number(other)
            : String(val).localeCompare(String(other)) < 0;
          if (failed) {
            setFieldError(key, `Debe ser mayor o igual que «${targetLabel}».`);
            if (!firstInvalidKey) firstInvalidKey = key;
          }
        }
      }

      const matchTarget = typeof prop["x-matches"] === "string" ? prop["x-matches"] : null;
      if (matchTarget && matchTarget in payload) {
        const other = payload[matchTarget];
        const targetLabel = String(properties[matchTarget]?.title ?? matchTarget);
        if (String(val ?? "") !== String(other ?? "")) {
          setFieldError(key, `Debe coincidir exactamente con «${targetLabel}».`);
          if (!firstInvalidKey) firstInvalidKey = key;
        }
      }
    }

    if (firstInvalidKey) {
      // Fase 8 #361: Populate clickable error summary at the top of the form
      const invalidEntries: Array<{ key: string; label: string; msg: string }> = [];
      for (const [k, prop] of Object.entries(properties)) {
        const msg = fieldErrorEls.get(k)?.textContent?.trim();
        if (msg) {
          invalidEntries.push({ key: k, label: String(prop.title ?? k), msg });
        }
      }
      errorSummary.replaceChildren();
      if (invalidEntries.length > 0) {
        const hdr = doc.createElement("strong");
        hdr.textContent = `Revisá ${invalidEntries.length} campo(s) antes de enviar:`;
        const ul = doc.createElement("ul");
        ul.className = "form-error-summary-list";
        for (const item of invalidEntries) {
          const li = doc.createElement("li");
          const linkBtn = doc.createElement("button");
          linkBtn.type = "button";
          linkBtn.className = "form-error-summary-link";
          linkBtn.textContent = `${item.label}: ${item.msg}`;
          linkBtn.addEventListener("click", () => {
            fieldInputEls.get(item.key)?.focus();
          });
          li.appendChild(linkBtn);
          ul.appendChild(li);
        }
        errorSummary.append(hdr, ul);
        errorSummary.hidden = false;
      }
      fieldInputEls.get(firstInvalidKey)?.focus();
      submitAndAddAnother = false;
      return;
    }
    errorSummary.hidden = true;
    errorSummary.replaceChildren();

    const wantSaveAndNew = submitAndAddAnother;
    submitAndAddAnother = false;

    // Fase 11 #544 (H3 / H9): Run onSubmit BEFORE clearing draft or form fields so any network/SQLite/timeout
    // failure keeps the user's loaded inputs and session draft 100% intact!
    try {
      await onSubmit(payload);
    } catch {
      persistDraft();
      return;
    }

    // Fase 2 #65: Save submitted record (excluding ephemeral file handles) for 1-click duplication
    const reusableSnap: Record<string, unknown> = {};
    for (const [k, prop] of Object.entries(properties)) {
      if (prop["x-ui"] !== "file-picker" && k in payload) {
        reusableSnap[k] = payload[k];
      }
    }
    lastSubmittedPayloads.set(lastKey, reusableSnap);
    dupBtn.hidden = false;

    if (wantSaveAndNew) {
      // Fase 11 #514: Keep sticky context fields (`x-sticky: true`), reset the rest and focus first editable
      let firstNonStickyKey: string | null = null;
      for (const [k, prop] of Object.entries(properties)) {
        if (prop["x-sticky"] === true) continue;
        if (!firstNonStickyKey) firstNonStickyKey = k;
        valueResetters.get(k)?.();
        touchedFields.delete(k);
        blurredFields.delete(k);
        setFieldError(k, null);
      }
      syncConditionalFields();
      if (draftKey) clearFormDraft(draftKey);
      draftNotice.hidden = true;
      formOpts?.onDirtyChange?.(false);
      if (firstNonStickyKey) {
        fieldInputEls.get(firstNonStickyKey)?.focus();
      }
      return;
    }

    if (draftKey) clearFormDraft(draftKey);
    draftNotice.hidden = true;
    formOpts?.onDirtyChange?.(false);
  });

  // Fase 12 #561 (WCAG 2.2 SC 3.3.7 Redundant Entry): Auto-prefill/reuse values from prior fields via `x-autofill-from`
  const autofillLinks: Array<{ sourceKey: string; targetKey: string }> = [];
  for (const [k, prop] of Object.entries(properties)) {
    const srcKey = typeof prop["x-autofill-from"] === "string" ? prop["x-autofill-from"].trim() : "";
    if (srcKey && srcKey !== k && valueReaders.has(srcKey) && valueSetters.has(k)) {
      autofillLinks.push({ sourceKey: srcKey, targetKey: k });
    }
  }
  if (autofillLinks.length > 0) {
    const manuallyEditedTargets = new Set<string>();
    for (const { sourceKey, targetKey } of autofillLinks) {
      const targetEl = fieldInputEls.get(targetKey);
      const sourceEl = fieldInputEls.get(sourceKey);
      targetEl?.addEventListener("input", () => {
        manuallyEditedTargets.add(targetKey);
      });
      const syncFromSource = () => {
        if (manuallyEditedTargets.has(targetKey)) return;
        const srcVal = valueReaders.get(sourceKey)?.();
        if (srcVal !== undefined && srcVal !== null && String(srcVal).trim() !== "") {
          valueSetters.get(targetKey)?.(srcVal);
        }
      };
      sourceEl?.addEventListener("input", syncFromSource);
      sourceEl?.addEventListener("change", syncFromSource);
      syncFromSource();
    }
  }

  // Fase 1 #11: Auto-focus first editable field when opening a form view
  if (formOpts?.autoFocusFirst !== false) {
    queueMicrotask(() => {
      const first = form.querySelector<HTMLElement>(
        'input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled])'
      );
      if (first && doc.body.contains(first)) {
        first.focus();
      }
    });
  }

  const cleanup = async () => {
    if (draftAgeTimer) {
      clearInterval(draftAgeTimer);
      draftAgeTimer = null;
    }
    disarmReset();
    const handles: string[] = [];
    for (const list of activeFileHandles.values()) {
      for (const f of list) handles.push(f.file_handle);
    }
    activeFileHandles.clear();
    await Promise.all(handles.map((h) => fileHost.release(h)));
  };

  return { element: form, cleanup };
}
