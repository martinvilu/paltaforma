/**
 * Data Entry Controls & Declarative JSON Schema Form Renderer (TCB).
 *
 * Phase 3 / Category 3 QoL enhancements (#21–#24):
 * - #21 Inline per-field validation with Rioplatense Argentine Spanish messages + aria-invalid
 * - #22 Automatic in-memory session form draft saving & restoration across view switches
 * - #23 "Limpiar formulario" button with accessible two-step inline confirmation
 * - #24 Keyboard form submission via Ctrl+Enter / Cmd+Enter from any input or editor
 */

import { clearFormDraft, loadFormDraft, saveFormDraft } from "./drafts";
import {
  createCodeEditorControl,
  createMarkdownEditorControl,
  createTextareaControl,
} from "./text-editor";

export interface PickedFilePayload {
  file_handle: string;
  display_name: string;
  extension: string;
  size_bytes: number;
  mime_guess: string;
}

export interface CsvPreviewData {
  display_name: string;
  delimiter: string;
  detected_encoding: string;
  headers: string[];
  rows: string[][];
}

export interface FilePickerHost {
  pickOpen(extensions?: string[], multiple?: boolean): Promise<PickedFilePayload | PickedFilePayload[] | null>;
  release(fileHandle: string): Promise<void>;
  previewCsv?(fileHandle: string): Promise<CsvPreviewData | null>;
}

export interface DeclarativeFormOptions {
  draftKey?: string;
  autoFocusFirst?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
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

function validateFieldValue(
  key: string,
  prop: Record<string, any>,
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
  schema: Record<string, any>,
  submitLabel: string,
  fileHost: FilePickerHost,
  onSubmit: (payload: Record<string, unknown>) => Promise<void>,
  formOpts?: DeclarativeFormOptions
): { element: HTMLFormElement; cleanup: () => Promise<void> } {
  const form = doc.createElement("form");
  form.className = "declarative-form";
  form.noValidate = true; // Use custom Rioplatense inline validation (#21)

  const properties: Record<string, any> = schema?.properties ?? {};
  const required = new Set<string>(schema?.required ?? []);
  const activeFileHandles = new Map<string, PickedFilePayload[]>();
  const valueReaders = new Map<string, () => unknown>();
  const valueResetters = new Map<string, () => void>();
  const fieldErrorEls = new Map<string, HTMLElement>();
  const fieldInputEls = new Map<string, HTMLElement>();

  const draftKey = formOpts?.draftKey;
  const restoredDraft = draftKey ? loadFormDraft(draftKey) : null;

  const draftNotice = doc.createElement("div");
  draftNotice.className = "draft-banner muted";
  draftNotice.textContent = "Borrador restaurado automáticamente de esta sesión.";
  draftNotice.hidden = !restoredDraft;
  form.appendChild(draftNotice);

  const persistDraft = () => {
    if (!draftKey) return;
    const snap: Record<string, unknown> = {};
    for (const [key, prop] of Object.entries(properties)) {
      if (prop["x-ui"] === "file-picker") continue;
      const reader = valueReaders.get(key);
      if (reader) snap[key] = reader();
    }
    saveFormDraft(draftKey, snap);
  };

  const setFieldError = (key: string, message: string | null) => {
    const errEl = fieldErrorEls.get(key);
    const inpEl = fieldInputEls.get(key);
    if (errEl) {
      errEl.textContent = message ?? "";
      errEl.hidden = !message;
    }
    if (inpEl) {
      if (message) inpEl.setAttribute("aria-invalid", "true");
      else inpEl.removeAttribute("aria-invalid");
    }
  };

  const onFieldInteraction = (key: string) => {
    setFieldError(key, null);
    persistDraft();
    formOpts?.onDirtyChange?.(true);
  };

  for (const [key, prop] of Object.entries(properties)) {
    const xui: string | undefined = prop["x-ui"];
    const inputId = `field_${key}`;
    const title = String(prop.title ?? key);
    const initialOverride = restoredDraft && key in restoredDraft ? restoredDraft[key] : undefined;

    const errEl = doc.createElement("p");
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
      form.appendChild(fieldset);
      fieldInputEls.set(key, fieldset);

      valueReaders.set(key, () => {
        const checked = radios.find((r) => r.checked);
        return checked ? checked.value : "";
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
      const choices: unknown[] = prop.items?.enum ?? prop.enum;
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
      form.appendChild(fieldset);
      fieldInputEls.set(key, fieldset);

      valueReaders.set(key, () => boxes.filter((b) => b.checked).map((b) => b.value));
      valueResetters.set(key, () => {
        for (const b of boxes) b.checked = schemaDefaults.has(b.value);
      });
      continue;
    }

    const field = doc.createElement("div");
    field.className = "form-field";

    const label = doc.createElement("label");
    label.htmlFor = inputId;
    label.textContent = required.has(key) ? `${title} *` : title;
    field.appendChild(label);

    if (prop.description) {
      const desc = doc.createElement("span");
      desc.className = "field-help muted";
      desc.textContent = String(prop.description);
      field.appendChild(desc);
    }

    if (xui === "file-picker") {
      const accept: string[] | undefined = Array.isArray(prop["x-accept"] ?? prop["x-extensions"])
        ? (prop["x-accept"] ?? prop["x-extensions"]).map(String)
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

      const btnClear = doc.createElement("button");
      btnClear.type = "button";
      btnClear.className = "btn btn-ghost";
      btnClear.textContent = "Quitar todos";
      btnClear.hidden = true;

      const listEl = doc.createElement("div");
      listEl.className = "file-chips-list";
      listEl.hidden = true;

      const csvPreviewBox = doc.createElement("div");
      csvPreviewBox.className = "csv-preview-box";
      csvPreviewBox.hidden = true;

      const renderCsvPreview = async (file: PickedFilePayload | undefined) => {
        csvPreviewBox.replaceChildren();
        csvPreviewBox.hidden = true;
        if (!file || file.extension !== ".csv" || !fileHost.previewCsv) return;
        try {
          const prev = await fileHost.previewCsv(file.file_handle);
          if (!prev || prev.headers.length === 0) return;
          const cap = doc.createElement("div");
          cap.className = "csv-preview-meta muted";
          const delimLabel = prev.delimiter === ";" ? "punto y coma (;)" : prev.delimiter === "\t" ? "tabulación" : "coma (,)";
          cap.textContent = `Vista previa (${prev.rows.length} filas) · Separador: ${delimLabel} · Codificación: ${prev.detected_encoding}`;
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
          csvPreviewBox.hidden = false;
        } catch {
          // ignore preview errors
        }
      };

      const renderFileList = () => {
        const items = activeFileHandles.get(key) ?? [];
        listEl.replaceChildren();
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
        const incoming = Array.isArray(picked) ? picked : [picked];
        await acceptIncomingFiles(incoming);
      });

      const acceptIncomingFiles = async (incoming: PickedFilePayload[]) => {
        if (incoming.length === 0) return;
        if (isMultiple) {
          const cur = activeFileHandles.get(key) ?? [];
          activeFileHandles.set(key, [...cur, ...incoming]);
        } else {
          const prev = activeFileHandles.get(key) ?? [];
          await Promise.all(prev.map((p) => fileHost.release(p.file_handle)));
          activeFileHandles.set(key, [incoming[0]]);
        }
        renderFileList();
        setFieldError(key, null);
        formOpts?.onDirtyChange?.(true);
        const firstCsv = (activeFileHandles.get(key) ?? []).find((f) => f.extension === ".csv");
        void renderCsvPreview(firstCsv);
      };

      // Fase 1 #34: Allow dropping files directly onto a file-picker control
      wrap.dataset.dropField = key;
      formOpts?.onRegisterDropTarget?.(wrap, accept, (dropped) => {
        void acceptIncomingFiles(dropped);
      });

      const clearPicked = () => {
        const prev = activeFileHandles.get(key) ?? [];
        activeFileHandles.delete(key);
        for (const p of prev) {
          void fileHost.release(p.file_handle);
        }
        renderFileList();
      };

      btnClear.addEventListener("click", clearPicked);

      actions.append(btnPick, btnClear);
      card.append(info, actions);
      wrap.append(card, listEl, csvPreviewBox);
      field.appendChild(wrap);
      fieldInputEls.set(key, btnPick);

      valueReaders.set(key, () => {
        const items = activeFileHandles.get(key) ?? [];
        return isMultiple ? items : (items[0] ?? null);
      });
      valueResetters.set(key, clearPicked);
    } else if (xui === "markdown-editor") {
      const schemaDefault = prop.default !== undefined ? String(prop.default) : "";
      const ctrl = createMarkdownEditorControl(doc, inputId, key, {
        defaultValue: initialOverride !== undefined ? String(initialOverride) : schemaDefault,
        placeholder: prop["x-placeholder"] ? String(prop["x-placeholder"]) : undefined,
        rows: typeof prop["x-rows"] === "number" ? prop["x-rows"] : 8,
        required: required.has(key),
      });
      ctrl.element.addEventListener("input", () => onFieldInteraction(key));
      field.appendChild(ctrl.element);
      fieldInputEls.set(key, ctrl.element);
      valueReaders.set(key, ctrl.getValue);
      valueResetters.set(key, () => ctrl.setValue(schemaDefault));
    } else if (xui === "textarea") {
      const schemaDefault = prop.default !== undefined ? String(prop.default) : "";
      const ctrl = createTextareaControl(doc, inputId, key, {
        defaultValue: initialOverride !== undefined ? String(initialOverride) : schemaDefault,
        placeholder: prop["x-placeholder"] ? String(prop["x-placeholder"]) : undefined,
        rows: typeof prop["x-rows"] === "number" ? prop["x-rows"] : 4,
        maxLength: typeof prop.maxLength === "number" ? prop.maxLength : undefined,
        required: required.has(key),
      });
      ctrl.element.addEventListener("input", () => onFieldInteraction(key));
      field.appendChild(ctrl.element);
      fieldInputEls.set(key, ctrl.element);
      valueReaders.set(key, ctrl.getValue);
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
      valueResetters.set(key, () => ctrl.setValue(schemaDefault));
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
      valueResetters.set(key, () => {
        select.value = schemaDefault;
      });
    } else {
      const input = doc.createElement("input");
      input.id = inputId;
      input.name = key;
      if (prop.type === "number" || prop.type === "integer") {
        input.type = "number";
        if (prop.type === "number") input.step = "any";
        if (prop.minimum !== undefined) input.min = String(prop.minimum);
        if (prop.maximum !== undefined) input.max = String(prop.maximum);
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
      field.appendChild(input);
      fieldInputEls.set(key, input);

      valueReaders.set(key, () => {
        if (prop.type === "number" || prop.type === "integer") {
          return input.value === "" ? "" : Number(input.value);
        }
        return input.value;
      });
      valueResetters.set(key, () => {
        input.value = schemaDefault;
      });
    }

    field.appendChild(errEl);
    form.appendChild(field);
  }

  // Action buttons row: Submit (Ctrl+Enter hint) + Reset with two-step confirmation (#23, #24)
  const actionsRow = doc.createElement("div");
  actionsRow.className = "form-actions-row";

  const submitBtn = doc.createElement("button");
  submitBtn.type = "submit";
  submitBtn.className = "btn btn-primary";
  submitBtn.title = "Atajo: Ctrl+Enter";
  submitBtn.textContent = submitLabel || "Enviar";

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
    if (draftKey) clearFormDraft(draftKey);
    draftNotice.hidden = true;
    formOpts?.onDirtyChange?.(false);
  });

  actionsRow.append(submitBtn, resetBtn);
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
      const reader = valueReaders.get(key);
      const val = reader ? reader() : null;
      const errMsg = validateFieldValue(key, prop, val, required.has(key));
      setFieldError(key, errMsg);
      if (errMsg && !firstInvalidKey) {
        firstInvalidKey = key;
      }
      payload[key] = val;
    }

    if (firstInvalidKey) {
      fieldInputEls.get(firstInvalidKey)?.focus();
      return;
    }

    if (draftKey) clearFormDraft(draftKey);
    draftNotice.hidden = true;
    formOpts?.onDirtyChange?.(false);
    await onSubmit(payload);
  });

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
