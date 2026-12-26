/**
 * Typst Templates Manager & Live Draft Preview UI Module:
 * Built-in & custom `.typ` templates list, `@preview/*` SHA-256 package status,
 * live non-flicker SVG draft compiler with error line jump, version history,
 * community template packs, and before/after diff comparison.
 */

import { invoke } from "@tauri-apps/api/core";
import { formatBytes, renderVisualizationBlock } from "./declarative";
import type { MessageLevel } from "./history";
import {
  errorMessage,
  type ActivePrintJob,
  type TypstTemplateInfo,
  type VerifiedTypstPackageStatus,
} from "./ipc-types";
import { createSafeSvgPreviewHost, type PreviewPage } from "./print-preview";
import { translateTypstErrorToActionable } from "./fase11-ux";

export interface TemplatesUiContext {
  getActiveModuleId: () => string | null;
  getActiveProfileId: () => string;
  dlgTemplates: HTMLDialogElement;
  elBtnTemplates: HTMLButtonElement;
  elTplLivePreview: HTMLElement;
  elTplLiveError: HTMLElement;
  showToast: (level: MessageLevel, message: string) => void;
  openPrintPreviewModal: (job: ActivePrintJob) => Promise<void>;
}

const TYPST_SNIPPETS: Record<string, string> = {
  table:
    '\n#table(\n  columns: (1fr, auto, auto),\n  table.header([Concepto], [Cant.], [Importe]),\n  ..data.at("rows", default: ()).flatten().map(c => [#c])\n)\n',
  total:
    '\n#align(right)[#text(size: 12pt, weight: "bold")[TOTAL: #data.at("total", default: "$ 0,00")]]\n',
  date: '\nFecha: #datetime.today().display("[day]/[month]/[year]")\n',
  logo: '\n#if meta.branding.logo_file != none [#image("/_assets/" + meta.branding.logo_file, height: 12mm)]\n',
};

const BUILTIN_TEMPLATE_USE_CASES: Record<string, { title: string; useCase: string }> = {
  "@platform/report:1.0": {
    title: "Informe ejecutivo",
    useCase: "Ideal para informes mensuales, dictámenes con portada, KPIs y secciones narrativas.",
  },
  "@platform/table:1.0": {
    title: "Listado tabular",
    useCase: "Ideal para balances, extractos, inventarios y tablas extensas con totales al pie.",
  },
  "@platform/receipt:1.0": {
    title: "Comprobante / Ticket",
    useCase: "Ideal para recibos, órdenes de trabajo y tickets térmicos de 58 mm o 80 mm.",
  },
  "@platform/letter:1.0": {
    title: "Nota / Carta formal",
    useCase: "Ideal para notas administrativas, presupuestos firmados y constancias con membrete.",
  },
};

export function initTemplatesUi(ctx: TemplatesUiContext) {
  const tplDraftPreviewRenderer = createSafeSvgPreviewHost(document, ctx.elTplLivePreview);
  let tplDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSavedTplSource = "";

  const hasUnsavedTemplateChanges = (): boolean => {
    const srcEl = document.getElementById("tpl-source-input") as HTMLTextAreaElement | null;
    if (!srcEl) return false;
    return srcEl.value !== lastSavedTplSource && srcEl.value.trim().length > 0;
  };

  async function renderLiveTemplateDraftPreview() {
    const activeModuleId = ctx.getActiveModuleId();
    if (!activeModuleId) return;
    const ta = document.getElementById("tpl-source-input") as HTMLTextAreaElement;
    const src = ta.value;
    if (!src.trim()) {
      tplDraftPreviewRenderer.clear();
      ctx.elTplLiveError.hidden = true;
      return;
    }
    let sampleData: unknown = null;
    const sampleRaw = (
      document.getElementById("tpl-sample-data") as HTMLTextAreaElement | null
    )?.value.trim();
    if (sampleRaw) {
      try {
        sampleData = JSON.parse(sampleRaw);
      } catch (jsonErr: unknown) {
        ctx.elTplLiveError.textContent = `sample_data JSON inválido: ${errorMessage(jsonErr)}`;
        ctx.elTplLiveError.hidden = false;
        return;
      }
    }
    ctx.elTplLivePreview.classList.add("is-compiling");
    try {
      const res = await invoke<{ page_count: number; pages: PreviewPage[]; compile_ms?: number }>(
        "preview_typst_draft",
        {
          moduleId: activeModuleId,
          profileId: ctx.getActiveProfileId(),
          source: src,
          sampleData,
        }
      );
      ctx.elTplLiveError.hidden = true;
      tplDraftPreviewRenderer.renderPages(res.pages, res.page_count);
      const compileBadge = document.getElementById("tpl-compile-time-badge");
      if (compileBadge && typeof res.compile_ms === "number") {
        compileBadge.textContent = `Compilado en ${res.compile_ms} ms`;
        compileBadge.hidden = false;
      }
    } catch (e: unknown) {
      const msg = errorMessage(e);
      // Fase 11 #528: Translate technical Typst compiler errors into friendly actionable es-AR hints
      ctx.elTplLiveError.textContent = translateTypstErrorToActionable(msg);
      ctx.elTplLiveError.hidden = false;
      const m = msg.match(/Línea\s+(\d+),\s+col\s+(\d+)/i);
      if (m) {
        const targetLine = Math.max(1, Number(m[1]));
        const targetCol = Math.max(1, Number(m[2]));
        const lines = src.split("\n");
        let offset = 0;
        for (let i = 0; i < Math.min(targetLine - 1, lines.length); i++) {
          offset += lines[i].length + 1;
        }
        offset = Math.min(src.length, offset + targetCol - 1);
        ta.focus();
        ta.setSelectionRange(offset, Math.min(src.length, offset + 12));
      }
    } finally {
      ctx.elTplLivePreview.classList.remove("is-compiling");
    }
  }

  async function refreshTemplateHistoryUi(name: string) {
    const bar = document.getElementById("tpl-history-bar") as HTMLElement | null;
    const sel = document.getElementById("tpl-history-select") as HTMLSelectElement | null;
    const activeModuleId = ctx.getActiveModuleId();
    if (!bar || !sel || !activeModuleId || !name.trim()) {
      if (bar) bar.hidden = true;
      return;
    }
    try {
      const versions = await invoke<
        Array<{ version_id: string; saved_at: string; size_bytes: number }>
      >("list_template_history_cmd", {
        moduleId: activeModuleId,
        profileId: ctx.getActiveProfileId(),
        name: name.trim(),
      });
      sel.replaceChildren();
      if (versions.length === 0) {
        bar.hidden = true;
        return;
      }
      for (const v of versions) {
        const opt = document.createElement("option");
        opt.value = v.version_id;
        opt.textContent = `${v.saved_at.slice(0, 19).replace("T", " ")} (${formatBytes(v.size_bytes)})`;
        sel.appendChild(opt);
      }
      bar.hidden = false;
    } catch {
      bar.hidden = true;
    }
  }

  async function openTemplatesModal() {
    const activeModuleId = ctx.getActiveModuleId();
    if (!activeModuleId) return;
    const activeProfileId = ctx.getActiveProfileId();
    const listEl = document.getElementById("templates-list") as HTMLElement;
    const pkgsEl = document.getElementById("typst-packages-list") as HTMLElement;
    const nameIn = document.getElementById("tpl-name-input") as HTMLInputElement;
    const srcIn = document.getElementById("tpl-source-input") as HTMLTextAreaElement;

    const [templates, pkgs] = await Promise.all([
      invoke<TypstTemplateInfo[]>("list_typst_templates", {
        moduleId: activeModuleId,
        profileId: activeProfileId,
      }),
      invoke<VerifiedTypstPackageStatus[]>("list_typst_packages_detailed"),
    ]);

    listEl.replaceChildren();
    listEl.classList.add("templates-catalog-grid");
    for (const tpl of templates) {
      const li = document.createElement("li");
      li.className = tpl.builtin ? "profile-row template-catalog-card is-builtin" : "profile-row template-catalog-card";
      const lblWrap = document.createElement("div");
      lblWrap.className = "stack";
      lblWrap.style.gap = "0.15rem";
      const lbl = document.createElement("strong");
      const metaUse = BUILTIN_TEMPLATE_USE_CASES[tpl.id];
      lbl.textContent = metaUse
        ? `${metaUse.title} (${tpl.id})`
        : tpl.builtin
          ? `${tpl.id} (integrada)`
          : `${tpl.id} (${tpl.size_bytes} B)`;
      lblWrap.appendChild(lbl);
      // Fase 12 #579 (H6 Recognition): Recommended use-case description on `@platform/*` catalog cards
      if (metaUse) {
        const useP = document.createElement("span");
        useP.className = "muted";
        useP.style.fontSize = "0.8rem";
        useP.textContent = metaUse.useCase;
        lblWrap.appendChild(useP);
      }
      const acts = document.createElement("div");
      acts.className = "inline-actions";
      if (tpl.builtin) {
        const btnClone = document.createElement("button");
        btnClone.type = "button";
        btnClone.className = "btn btn-sm";
        btnClone.textContent = "Duplicar";
        btnClone.addEventListener("click", async () => {
          try {
            const src = await invoke<string>("get_builtin_typst_template", { templateId: tpl.id });
            const base = tpl.id.replace(/^@platform\//, "").replace(/:.*$/, "");
            nameIn.value = `mi-${base}`;
            srcIn.value = src;
            lastSavedTplSource = "";
            await renderLiveTemplateDraftPreview();
          } catch (e: unknown) {
            ctx.showToast("error", errorMessage(e));
          }
        });
        acts.appendChild(btnClone);
      } else {
        const btnEdit = document.createElement("button");
        btnEdit.type = "button";
        btnEdit.className = "btn btn-sm";
        btnEdit.textContent = "Editar";
        btnEdit.addEventListener("click", async () => {
          const modId = ctx.getActiveModuleId();
          if (!modId) return;
          const src = await invoke<string>("read_typst_template", {
            moduleId: modId,
            profileId: ctx.getActiveProfileId(),
            name: tpl.name,
          });
          nameIn.value = tpl.name;
          srcIn.value = src;
          lastSavedTplSource = src;
          await renderLiveTemplateDraftPreview();
        });
        const btnDel = document.createElement("button");
        btnDel.type = "button";
        btnDel.className = "btn btn-sm btn-danger";
        btnDel.textContent = "Borrar";
        btnDel.addEventListener("click", async () => {
          const modId = ctx.getActiveModuleId();
          if (!modId) return;
          await invoke("delete_typst_template", {
            moduleId: modId,
            profileId: ctx.getActiveProfileId(),
            name: tpl.name,
          });
          ctx.showToast("info", `Plantilla '${tpl.id}' eliminada.`);
          await openTemplatesModal();
        });
        acts.append(btnEdit, btnDel);
      }
      li.append(lblWrap, acts);
      listEl.appendChild(li);
    }

    pkgsEl.replaceChildren();
    if (pkgs.length === 0) {
      const li = document.createElement("li");
      li.className = "muted";
      li.textContent = "Sin paquetes @preview/* importados. Usá 'Importar paquete (.zip)'.";
      pkgsEl.appendChild(li);
    } else {
      for (const pk of pkgs) {
        const li = document.createElement("li");
        li.className = "profile-row";
        li.textContent = `${pk.spec} · ${pk.file_count} archivo(s) · ${pk.verified ? "SHA-256 OK ✓" : "Hash alterado ⚠"}`;
        pkgsEl.appendChild(li);
      }
    }

    lastSavedTplSource = srcIn.value;
    if (!ctx.dlgTemplates.open) ctx.dlgTemplates.showModal();
  }

  document.querySelectorAll<HTMLButtonElement>("[data-tpl-snippet]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.tplSnippet ?? "";
      const snippet = TYPST_SNIPPETS[key];
      const ta = document.getElementById("tpl-source-input") as HTMLTextAreaElement | null;
      if (!snippet || !ta) return;
      const pos = ta.selectionStart ?? ta.value.length;
      ta.value = `${ta.value.slice(0, pos)}${snippet}${ta.value.slice(pos)}`;
      ta.focus();
      ta.setSelectionRange(pos + snippet.length, pos + snippet.length);
      void renderLiveTemplateDraftPreview();
    });
  });

  document.getElementById("tpl-sample-data")?.addEventListener("input", () => {
    if (tplDebounceTimer) clearTimeout(tplDebounceTimer);
    tplDebounceTimer = setTimeout(() => {
      void renderLiveTemplateDraftPreview();
    }, 450);
  });

  document.getElementById("tpl-source-input")?.addEventListener("input", () => {
    if (tplDebounceTimer) clearTimeout(tplDebounceTimer);
    tplDebounceTimer = setTimeout(() => {
      void renderLiveTemplateDraftPreview();
    }, 400);
  });

  // Fase 11 #530 (H5 Prevention): Warn before discarding unsaved `.typ` edits on Escape or close button
  ctx.dlgTemplates.addEventListener("cancel", (ev) => {
    if (
      hasUnsavedTemplateChanges() &&
      !window.confirm(
        "Tenés cambios sin guardar en la plantilla Typst. ¿Descartar los cambios y cerrar? (Cancelá para seguir editando y guardarlos)."
      )
    ) {
      ev.preventDefault();
    }
  });

  ctx.dlgTemplates.querySelector('form[method="dialog"]')?.addEventListener("submit", (ev) => {
    if (
      hasUnsavedTemplateChanges() &&
      !window.confirm(
        "Tenés cambios sin guardar en la plantilla Typst. ¿Descartar los cambios y cerrar? (Cancelá para seguir editando y guardarlos)."
      )
    ) {
      ev.preventDefault();
    }
  });

  ctx.dlgTemplates.addEventListener("close", () => {
    tplDraftPreviewRenderer.clear();
    ctx.elTplLiveError.hidden = true;
  });

  document.getElementById("btn-import-typst-pkg")?.addEventListener("click", async () => {
    try {
      const imported = await invoke<VerifiedTypstPackageStatus | null>("import_typst_package_dialog");
      if (!imported) return;
      ctx.showToast("success", `Paquete ${imported.spec} importado y verificado por SHA-256.`);
      await openTemplatesModal();
    } catch (e: unknown) {
      ctx.showToast("error", errorMessage(e));
    }
  });

  ctx.elBtnTemplates.addEventListener("click", () => {
    void openTemplatesModal();
  });

  document.getElementById("btn-tpl-import")?.addEventListener("click", async () => {
    const activeModuleId = ctx.getActiveModuleId();
    if (!activeModuleId) return;
    try {
      const imported = await invoke<TypstTemplateInfo | null>("import_typst_template_dialog", {
        moduleId: activeModuleId,
        profileId: ctx.getActiveProfileId(),
      });
      if (!imported) return;
      ctx.showToast("success", `Plantilla '${imported.name}.typ' importada.`);
      await openTemplatesModal();
    } catch (e: unknown) {
      ctx.showToast("error", errorMessage(e));
    }
  });

  document.getElementById("btn-tpl-export")?.addEventListener("click", async () => {
    const activeModuleId = ctx.getActiveModuleId();
    if (!activeModuleId) return;
    const name = (document.getElementById("tpl-name-input") as HTMLInputElement).value.trim();
    if (!name) {
      ctx.showToast("warning", "Seleccioná o guardá una plantilla antes de exportar.");
      return;
    }
    try {
      const saved = await invoke<boolean>("export_typst_template_dialog", {
        moduleId: activeModuleId,
        profileId: ctx.getActiveProfileId(),
        name,
      });
      if (saved) ctx.showToast("success", `Plantilla '${name}.typ' exportada.`);
    } catch (e: unknown) {
      ctx.showToast("error", errorMessage(e));
    }
  });

  document.getElementById("btn-tpl-restore-ver")?.addEventListener("click", async () => {
    const activeModuleId = ctx.getActiveModuleId();
    if (!activeModuleId) return;
    const name = (document.getElementById("tpl-name-input") as HTMLInputElement).value.trim();
    const verId = (document.getElementById("tpl-history-select") as HTMLSelectElement).value;
    if (!name || !verId) return;
    try {
      const restoredSrc = await invoke<string>("restore_template_version_cmd", {
        moduleId: activeModuleId,
        profileId: ctx.getActiveProfileId(),
        name,
        versionId: verId,
      });
      (document.getElementById("tpl-source-input") as HTMLTextAreaElement).value = restoredSrc;
      lastSavedTplSource = restoredSrc;
      ctx.showToast("success", "Versión histórica restaurada.");
      await refreshTemplateHistoryUi(name);
    } catch (e: unknown) {
      ctx.showToast("error", errorMessage(e));
    }
  });

  document.getElementById("tpl-name-input")?.addEventListener("change", (e) => {
    void refreshTemplateHistoryUi((e.target as HTMLInputElement).value);
  });

  document.getElementById("btn-tpl-save")?.addEventListener("click", async () => {
    const activeModuleId = ctx.getActiveModuleId();
    if (!activeModuleId) return;
    const name = (document.getElementById("tpl-name-input") as HTMLInputElement).value.trim();
    const source = (document.getElementById("tpl-source-input") as HTMLTextAreaElement).value;
    try {
      const saved = await invoke<TypstTemplateInfo>("save_typst_template", {
        moduleId: activeModuleId,
        profileId: ctx.getActiveProfileId(),
        name,
        source,
      });
      lastSavedTplSource = source;
      ctx.showToast("success", `Plantilla '${saved.id}' guardada.`);
      await openTemplatesModal();
      await refreshTemplateHistoryUi(name);
    } catch (e: unknown) {
      ctx.showToast("error", errorMessage(e));
    }
  });

  document.getElementById("btn-tpl-preview")?.addEventListener("click", async () => {
    if (!ctx.getActiveModuleId()) return;
    const name = (document.getElementById("tpl-name-input") as HTMLInputElement).value.trim();
    if (!name) {
      ctx.showToast("warning", "Ingresá un nombre y guardá la plantilla antes de previsualizar.");
      return;
    }
    ctx.dlgTemplates.close();
    await ctx.openPrintPreviewModal({
      template: `templates/${name.replace(/\.typ$/, "")}.typ`,
      data: { title: `Vista previa: ${name}` },
      suggested_name: `${name}.pdf`,
      title: name,
      startPage: 1,
      totalPages: 1,
    });
  });

  // #326: Import community Typst templates pack (.zip verified by SHA-256)
  document.getElementById("btn-tpl-import-pack")?.addEventListener("click", async () => {
    const activeModuleId = ctx.getActiveModuleId();
    if (!activeModuleId) return;
    try {
      const res = await invoke<{ imported_count: number; templates: string[] } | null>(
        "import_community_templates_pack_dialog",
        { moduleId: activeModuleId, profileId: ctx.getActiveProfileId() }
      );
      if (res) {
        ctx.showToast(
          "success",
          `Paquete comunitario verificado: ${res.imported_count} plantilla(s) importada(s) (${res.templates.join(", ")}).`
        );
        await openTemplatesModal();
      }
    } catch (e: unknown) {
      ctx.showToast("error", errorMessage(e));
    }
  });

  // #330: Compare before/after template source against last saved version
  document.getElementById("btn-tpl-compare")?.addEventListener("click", async () => {
    const box = document.getElementById("tpl-compare-box") as HTMLElement | null;
    const activeModuleId = ctx.getActiveModuleId();
    if (!box || !activeModuleId) return;
    const name = (document.getElementById("tpl-name-input") as HTMLInputElement).value.trim();
    const draft = (document.getElementById("tpl-source-input") as HTMLTextAreaElement).value;
    if (!name) {
      ctx.showToast("warning", "Elegí una plantilla guardada para comparar.");
      return;
    }
    try {
      const saved = await invoke<string>("read_typst_template", {
        moduleId: activeModuleId,
        profileId: ctx.getActiveProfileId(),
        name,
      });
      box.replaceChildren();
      box.appendChild(
        renderVisualizationBlock(document, {
          type: "diff",
          before: saved,
          after: draft,
          before_label: "Última guardada",
          after_label: "Borrador en vivo",
        })
      );
      box.hidden = false;
    } catch (e: unknown) {
      ctx.showToast("warning", errorMessage(e) || "Guardá primero la plantilla para poder compararla.");
    }
  });

  return {
    openTemplatesModal,
    renderLiveTemplateDraftPreview,
    refreshTemplateHistoryUi,
  };
}
