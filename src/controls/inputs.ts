/**
 * Data Entry Controls & Declarative JSON Schema Form Renderer (TCB).
 *
 * Supported controls:
 * - text / email / url / date / time / datetime-local
 * - number / integer / range (slider with live <output>)
 * - enum (<select>) / radio (<fieldset>) / multiselect (checkbox group)
 * - tags (dynamic string[] chip editor)
 * - boolean / switch (role="switch")
 * - color (<input type="color"> + hex readout)
 * - file-picker (Powerbox native.files with automatic handle release)
 * - textarea / markdown-editor / code (from text-editor.ts)
 */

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

export interface FilePickerHost {
  pickOpen(extensions?: string[]): Promise<PickedFilePayload | null>;
  release(fileHandle: string): Promise<void>;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function createTagsControl(
  doc: Document,
  id: string,
  initial: string[]
): { element: HTMLElement; getValue: () => string[] } {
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
  return { element: wrap, getValue: () => [...tags] };
}

/**
 * Renders a JSON Schema form supporting all data-entry and text-authoring controls.
 * Returns `{ element, cleanup }` where `cleanup()` releases any active `file_handle`s.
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
  const valueReaders = new Map<string, () => unknown>();

  for (const [key, prop] of Object.entries(properties)) {
    const xui: string | undefined = prop["x-ui"];
    const inputId = `field_${key}`;
    const title = String(prop.title ?? key);

    // Group controls using semantic <fieldset>
    if (xui === "radio" && Array.isArray(prop.enum)) {
      const fieldset = doc.createElement("fieldset");
      fieldset.className = "form-fieldset";
      const legend = doc.createElement("legend");
      legend.textContent = title;
      fieldset.appendChild(legend);

      const group = doc.createElement("div");
      group.className = "radio-group";
      const defaultVal = prop.default !== undefined ? String(prop.default) : String(prop.enum[0] ?? "");

      for (const optVal of prop.enum) {
        const strVal = String(optVal);
        const lbl = doc.createElement("label");
        lbl.className = "inline-option";
        const radio = doc.createElement("input");
        radio.type = "radio";
        radio.name = key;
        radio.value = strVal;
        if (strVal === defaultVal) radio.checked = true;
        lbl.append(radio, doc.createTextNode(strVal));
        group.appendChild(lbl);
      }
      fieldset.appendChild(group);
      form.appendChild(fieldset);

      valueReaders.set(key, () => {
        const checked = fieldset.querySelector<HTMLInputElement>(`input[name="${key}"]:checked`);
        return checked ? checked.value : "";
      });
      continue;
    }

    if (
      (xui === "multiselect" || (prop.type === "array" && Array.isArray(prop.items?.enum))) &&
      Array.isArray(prop.items?.enum ?? prop.enum)
    ) {
      const choices: unknown[] = prop.items?.enum ?? prop.enum;
      const defaults = new Set<string>(Array.isArray(prop.default) ? prop.default.map(String) : []);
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
        cb.checked = defaults.has(strVal);
        boxes.push(cb);
        lbl.append(cb, doc.createTextNode(strVal));
        group.appendChild(lbl);
      }
      fieldset.appendChild(group);
      form.appendChild(fieldset);

      valueReaders.set(key, () => boxes.filter((b) => b.checked).map((b) => b.value));
      continue;
    }

    const field = doc.createElement("div");
    field.className = "form-field";

    const label = doc.createElement("label");
    label.htmlFor = inputId;
    label.textContent = title;
    field.appendChild(label);

    if (prop.description) {
      const desc = doc.createElement("span");
      desc.className = "field-help muted";
      desc.textContent = String(prop.description);
      field.appendChild(desc);
    }

    if (xui === "file-picker") {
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
        if (prev) await fileHost.release(prev.file_handle);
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

      actions.append(btnPick, btnClear);
      card.append(info, actions);
      field.appendChild(card);

      valueReaders.set(key, () => activeFileHandles.get(key) ?? null);
    } else if (xui === "markdown-editor") {
      const ctrl = createMarkdownEditorControl(doc, inputId, key, {
        defaultValue: prop.default !== undefined ? String(prop.default) : "",
        placeholder: prop["x-placeholder"] ? String(prop["x-placeholder"]) : undefined,
        rows: typeof prop["x-rows"] === "number" ? prop["x-rows"] : 8,
        required: required.has(key),
      });
      field.appendChild(ctrl.element);
      valueReaders.set(key, ctrl.getValue);
    } else if (xui === "textarea") {
      const ctrl = createTextareaControl(doc, inputId, key, {
        defaultValue: prop.default !== undefined ? String(prop.default) : "",
        placeholder: prop["x-placeholder"] ? String(prop["x-placeholder"]) : undefined,
        rows: typeof prop["x-rows"] === "number" ? prop["x-rows"] : 4,
        maxLength: typeof prop.maxLength === "number" ? prop.maxLength : undefined,
        required: required.has(key),
      });
      field.appendChild(ctrl.element);
      valueReaders.set(key, ctrl.getValue);
    } else if (xui === "code") {
      const ctrl = createCodeEditorControl(doc, inputId, key, {
        defaultValue: prop.default !== undefined ? String(prop.default) : "",
        language: prop["x-language"] ? String(prop["x-language"]) : undefined,
        rows: typeof prop["x-rows"] === "number" ? prop["x-rows"] : 6,
        required: required.has(key),
      });
      field.appendChild(ctrl.element);
      valueReaders.set(key, ctrl.getValue);
    } else if (xui === "tags") {
      const initial = Array.isArray(prop.default) ? prop.default.map(String) : [];
      const ctrl = createTagsControl(doc, inputId, initial);
      field.appendChild(ctrl.element);
      valueReaders.set(key, ctrl.getValue);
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
      input.value = String(prop.default ?? prop.minimum ?? 50);

      const out = doc.createElement("output");
      out.className = "range-value";
      out.htmlFor = inputId;
      const suffix = prop["x-unit"] ? ` ${prop["x-unit"]}` : "";
      const sync = () => {
        out.textContent = `${input.value}${suffix}`;
      };
      input.addEventListener("input", sync);
      sync();

      row.append(input, out);
      field.appendChild(row);
      valueReaders.set(key, () => Number(input.value));
    } else if (xui === "color") {
      const row = doc.createElement("div");
      row.className = "color-row";
      const input = doc.createElement("input");
      input.type = "color";
      input.id = inputId;
      input.name = key;
      input.value = typeof prop.default === "string" ? prop.default : "#2d6a4f";

      const out = doc.createElement("output");
      out.className = "muted";
      out.htmlFor = inputId;
      const sync = () => {
        out.textContent = input.value.toUpperCase();
      };
      input.addEventListener("input", sync);
      sync();

      row.append(input, out);
      field.appendChild(row);
      valueReaders.set(key, () => input.value);
    } else if (prop.type === "boolean") {
      const lbl = doc.createElement("label");
      lbl.className = xui === "switch" ? "switch-option" : "inline-option";
      const input = doc.createElement("input");
      input.type = "checkbox";
      input.id = inputId;
      input.name = key;
      if (xui === "switch") input.setAttribute("role", "switch");
      if (prop.default === true) input.checked = true;
      lbl.append(input, doc.createTextNode(prop["x-label"] ? String(prop["x-label"]) : "Activado"));
      field.appendChild(lbl);
      valueReaders.set(key, () => input.checked);
    } else if (Array.isArray(prop.enum)) {
      const select = doc.createElement("select");
      select.id = inputId;
      select.name = key;
      for (const optVal of prop.enum) {
        const opt = doc.createElement("option");
        opt.value = String(optVal);
        opt.textContent = String(optVal);
        if (prop.default !== undefined && String(prop.default) === opt.value) {
          opt.selected = true;
        }
        select.appendChild(opt);
      }
      field.appendChild(select);
      valueReaders.set(key, () => select.value);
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
      if (prop.default !== undefined && prop.default !== null) {
        input.value = String(prop.default);
      }
      if (typeof prop.maxLength === "number") input.maxLength = prop.maxLength;
      if (required.has(key)) input.required = true;
      field.appendChild(input);

      valueReaders.set(key, () =>
        prop.type === "number" || prop.type === "integer" ? Number(input.value) : input.value
      );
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
      const reader = valueReaders.get(key);
      const val = reader ? reader() : null;
      if (prop["x-ui"] === "file-picker" && !val && required.has(key)) {
        return;
      }
      payload[key] = val;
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
