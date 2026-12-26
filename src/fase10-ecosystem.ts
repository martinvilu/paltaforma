/**
 * Fase 10 Ecosystem UI Module (#451–#495):
 * Sidebar switcher, global launcher search, custom theme.json, chained macros,
 * deep-link builder, master migration bundle, monthly SQLite sweep, named brandings,
 * private trash/type stats, signed registry subscriptions, proxy assistant, privacy report,
 * keyboard focus debugger, action perf history, What's New dialog and onboarding wizard.
 */

import { invoke } from "@tauri-apps/api/core";
import { describeMacroSteps } from "./fase11-ux";
import {
  evaluateTrashQuotaWarning,
  formatRegistryTrustCard,
  validateThemeJsonContrast,
} from "./fase12-a11y";
import { formatBytes } from "./declarative";
import { createSafeSvgPreviewHost, type PreviewPage } from "./print-preview";
import type {
  ActivePrintJob,
  GlobalSettings,
  InstalledModule,
  InstallInspection,
  ParsedDeepLink,
  PrintProfile,
} from "./ipc-types";

export interface Fase10Context {
  getHostSettings: () => GlobalSettings;
  setHostSettings: (next: GlobalSettings) => void;
  patchHostSettings: (patch: Partial<GlobalSettings>) => void;
  getModules: () => InstalledModule[];
  getActiveModuleId: () => string | null;
  getActiveProfileId: () => string;
  getActiveSchema: () => { views: Array<{ id?: unknown; type?: unknown }> };
  getActivePrintProfile: () => PrintProfile | null;
  setActivePrintProfile: (next: PrintProfile | null) => void;
  getActivePrintJob: () => ActivePrintJob | null;
  proxy: {
    getActiveInstances: () => Array<{ moduleId: string; profileId: string }>;
  };
  lastReportJobByKey: Map<string, ActivePrintJob>;
  dlgHostPrefs: HTMLDialogElement;
  elPreviewPagesContainer: HTMLElement;
  showToast: (level: string, message: string, source?: string) => void;
  applyHostAppearance: (s: GlobalSettings) => void;
  openApp: (moduleId: string, profileId: string, safeMode: boolean) => Promise<void>;
  selectTabByIndex: (idx: number) => Promise<void>;
  handleDeepLink: (dl: ParsedDeepLink) => Promise<void>;
  refreshModules: () => Promise<void>;
  refreshDataModal: () => Promise<void>;
  openPrintPreviewModal: (job: ActivePrintJob | null) => Promise<void>;
  refreshPrintPreview: () => Promise<void>;
  openHostPrefsModal: () => void;
  openInstallConsentModal: (zipPath: string, insp: InstallInspection) => void;
}

export function initFase10Ecosystem(ctx: Fase10Context) {
// ── Fase 10 QoL (#451–#495): Ecosystem, Sidebar, Themes, Macros, Migration, Brandings, Trash & Telemetry ──

const CURRENT_HOST_WHATS_NEW_VERSION = "0.1.0-f10";

// #495: Lightweight action response time history (last 50 events)
interface ActionPerfSample {
  at: string;
  module_id: string;
  action: string;
  duration_ms: number;
  ok: boolean;
}
const actionPerfHistory: ActionPerfSample[] = [];

function recordActionPerfTiming(
  moduleId: string,
  action: string,
  durationMs: number,
  ok: boolean
) {
  actionPerfHistory.unshift({
    at: new Date().toLocaleTimeString("es-AR", { hour12: false }),
    module_id: moduleId,
    action,
    duration_ms: Math.max(0, Math.round(durationMs)),
    ok,
  });
  if (actionPerfHistory.length > 50) actionPerfHistory.length = 50;
}

// #451: Collapsible open-apps sidebar (1-click switcher)
function renderOpenAppsSidebar() {
  const list = document.getElementById("open-apps-sidebar-list");
  if (!list) return;
  list.replaceChildren();
  const active = ctx.proxy.getActiveInstances();
  if (active.length === 0) {
    const li = document.createElement("li");
    li.className = "muted";
    li.style.fontSize = "0.82rem";
    li.textContent = "Sin apps abiertas todavía.";
    list.appendChild(li);
    return;
  }
  for (const inst of active) {
    const mod = ctx.getModules().find((m) => m.module_id === inst.moduleId);
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-sm sidebar-app-btn";
    if (inst.moduleId === ctx.getActiveModuleId() && inst.profileId === ctx.getActiveProfileId()) {
      btn.classList.add("is-active");
    }
    const profLabel = mod?.profiles?.[inst.profileId]?.label ?? inst.profileId;
    btn.textContent = `${mod?.name ?? inst.moduleId} · ${profLabel}`;
    btn.title = `Cambiar a ${mod?.name ?? inst.moduleId} (${profLabel})`;
    btn.addEventListener("click", () => {
      void ctx.openApp(inst.moduleId, inst.profileId, false);
    });
    li.appendChild(btn);
    list.appendChild(li);
  }
}

async function setSidebarOpen(next: boolean) {
  const sb = document.getElementById("open-apps-sidebar");
  const btn = document.getElementById("btn-toggle-sidebar");
  if (sb) sb.hidden = !next;
  if (btn) btn.setAttribute("aria-pressed", next ? "true" : "false");
  renderOpenAppsSidebar();
  try {
    ctx.setHostSettings(await invoke<GlobalSettings>("save_global_settings", {
      settings: { ...ctx.getHostSettings(), sidebar_open: next },
    }));
  } catch {
    ctx.patchHostSettings({ sidebar_open: next });
  }
}

document.getElementById("btn-toggle-sidebar")?.addEventListener("click", () => {
  void setSidebarOpen(!ctx.getHostSettings().sidebar_open);
});
document.getElementById("btn-close-sidebar")?.addEventListener("click", () => {
  void setSidebarOpen(false);
});

// #453: Export personal catalog of installed apps & versions
document.getElementById("btn-export-personal-catalog")?.addEventListener("click", async () => {
  try {
    const ok = await invoke<boolean>("export_personal_catalog_dialog");
    if (ok) ctx.showToast("success", "Catálogo personal de aplicaciones exportado (.json).");
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});

// #454: Global mini-search across apps, profiles and known views
function renderLauncherGlobalResults(query: string) {
  const box = document.getElementById("launcher-global-results");
  if (!box) return;
  box.replaceChildren();
  const q = query.trim().toLowerCase();
  if (q.length < 2) {
    box.hidden = true;
    return;
  }
  const hits: Array<{ label: string; badge: string; onClick: () => void }> = [];
  for (const mod of ctx.getModules()) {
    for (const pr of Object.values(mod.profiles ?? {})) {
      const target = `${mod.name} ${pr.label} ${pr.profile_id}`.toLowerCase();
      if (target.includes(q)) {
        hits.push({
          label: `${mod.name} › Perfil ${pr.label}`,
          badge: "Perfil",
          onClick: () => void ctx.openApp(mod.module_id, pr.profile_id, false),
        });
      }
    }
    const pinnedView = ctx.getHostSettings().pinned_initial_views?.[mod.module_id];
    if (pinnedView && `${mod.name} ${pinnedView}`.toLowerCase().includes(q)) {
      hits.push({
        label: `${mod.name} › Vista ${pinnedView}`,
        badge: "Vista",
        onClick: () => void ctx.openApp(mod.module_id, "default", false),
      });
    }
  }
  if (hits.length === 0) {
    box.hidden = true;
    return;
  }
  const title = document.createElement("strong");
  title.style.fontSize = "0.82rem";
  title.textContent = `Saltos directos (apps y perfiles · ${hits.length})`;
  box.appendChild(title);
  for (const h of hits.slice(0, 8)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "global-result-item";
    const lbl = document.createElement("span");
    lbl.textContent = h.label;
    const bdg = document.createElement("span");
    bdg.className = "badge";
    bdg.textContent = h.badge;
    btn.append(lbl, bdg);
    btn.addEventListener("click", h.onClick);
    box.appendChild(btn);
  }
  box.hidden = false;
}

// #455 + Fase 12 #591: Load & clear custom local theme.json with automatic WCAG AA/AAA contrast validation
document.getElementById("btn-load-custom-theme")?.addEventListener("click", async () => {
  try {
    const updated = await invoke<GlobalSettings | null>("pick_and_load_custom_theme_dialog");
    if (!updated) return;
    const vars = updated.custom_theme_vars ?? {};
    const check = validateThemeJsonContrast({
      bg: vars["--bg"],
      surface: vars["--surface"],
      text: vars["--text"],
      primary: vars["--primary"],
      high_contrast: Boolean(updated.high_contrast),
    });
    if (!check.valid) {
      const reverted = await invoke<GlobalSettings>("clear_custom_theme_cmd");
      ctx.setHostSettings(reverted);
      ctx.applyHostAppearance(ctx.getHostSettings());
      ctx.showToast(
        "error",
        `Tema theme.json rechazado por contraste inaccesible WCAG: ${check.issues.join(" ")}`
      );
      return;
    }
    ctx.setHostSettings(updated);
    ctx.applyHostAppearance(ctx.getHostSettings());
    ctx.showToast(
      "success",
      `Tema corporativo local aplicado (contraste WCAG OK: ${check.textOnBgRatio}:1).`
    );
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});
document.getElementById("btn-clear-custom-theme")?.addEventListener("click", async () => {
  try {
    ctx.setHostSettings(await invoke<GlobalSettings>("clear_custom_theme_cmd"));
    ctx.applyHostAppearance(ctx.getHostSettings());
    ctx.showToast("info", "Tema corporativo personalizado quitado.");
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});

// #456 + Fase 11 #509: User-defined local chained macros with numbered effect preview & inter-step cancellation
let cancelMacroRequested = false;

async function runUserMacro(macro: { id: string; name: string; steps: string[] }) {
  const previewLines = describeMacroSteps(macro.steps);
  if (previewLines.length === 0) return;

  // Fase 11 #509: Show numbered preview of steps before running multi-step macro
  if (
    previewLines.length > 1 &&
    typeof window !== "undefined" &&
    typeof window.confirm === "function"
  ) {
    const ok = window.confirm(
      `La macro «${macro.name}» va a ejecutar estos pasos en orden:\n\n${previewLines.join("\n")}\n\n¿Querés ejecutarla ahora?`
    );
    if (!ok) return;
  }

  cancelMacroRequested = false;
  let banner = document.getElementById("macro-running-banner");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "macro-running-banner";
    banner.className = "banner banner-warn";
    document.querySelector(".topbar")?.insertAdjacentElement("afterend", banner);
  }
  const statusSpan = document.createElement("span");
  const btnCancelMacro = document.createElement("button");
  btnCancelMacro.type = "button";
  btnCancelMacro.className = "btn btn-sm btn-danger";
  btnCancelMacro.textContent = "Cancelar serie";
  btnCancelMacro.addEventListener("click", () => {
    cancelMacroRequested = true;
  });
  banner.replaceChildren(statusSpan, btnCancelMacro);
  banner.hidden = false;

  try {
    for (let idx = 0; idx < macro.steps.length; idx += 1) {
      if (cancelMacroRequested) {
        ctx.showToast("info", `Macro '${macro.name}' cancelada antes del paso ${idx + 1}.`);
        return;
      }
      const rawStep = macro.steps[idx];
      const step = rawStep.trim().toLowerCase();
      if (!step) continue;
      statusSpan.textContent = `Macro «${macro.name}» — ${previewLines[idx] ?? rawStep}`;

      if (step === "backup" && ctx.getActiveModuleId()) {
        await invoke("run_auto_backup_now", {
          moduleId: ctx.getActiveModuleId(),
          profileId: ctx.getActiveProfileId(),
        }).catch(() => {});
      } else if (step === "offline") {
        document.getElementById("btn-offline-toggle")?.click();
      } else if (step === "print") {
        const last = ctx.getActiveModuleId()
          ? ctx.lastReportJobByKey.get(`${ctx.getActiveModuleId()}::${ctx.getActiveProfileId()}`)
          : undefined;
        if (last) await ctx.openPrintPreviewModal(last);
        else window.print();
      } else if (step === "diag" || step === "salud") {
        ctx.openHostPrefsModal();
      } else if (step.startsWith("app:")) {
        const targetId = step.slice(4).trim();
        if (ctx.getModules().some((m) => m.module_id === targetId)) {
          await ctx.openApp(targetId, "default", false);
        }
      } else if (step.startsWith("tab:") && ctx.getActiveModuleId()) {
        const tabId = step.slice(4).trim();
        const tabIdx = ctx
          .getActiveSchema()
          .views.findIndex((v) => String(v.id).toLowerCase() === tabId);
        if (tabIdx >= 0) await ctx.selectTabByIndex(tabIdx);
      }
    }
    ctx.showToast("success", `Macro '${macro.name}' finalizada ✓`);
  } finally {
    banner.hidden = true;
  }
}

function renderMacrosList() {
  const ul = document.getElementById("macros-list");
  if (!ul) return;
  ul.replaceChildren();
  const macros = ctx.getHostSettings().user_macros ?? [];
  if (macros.length === 0) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "Todavía no creaste macros. Ejemplo de pasos: backup, print o app:mi-app, tab:resumen";
    ul.appendChild(li);
    return;
  }
  for (const m of macros) {
    const li = document.createElement("li");
    li.className = "profile-row";
    const span = document.createElement("span");
    span.textContent = `${m.name} (${m.steps.join(" → ")})`;
    const acts = document.createElement("div");
    acts.className = "inline-actions";
    const btnRun = document.createElement("button");
    btnRun.type = "button";
    btnRun.className = "btn btn-sm";
    btnRun.textContent = "Ejecutar";
    btnRun.addEventListener("click", () => void runUserMacro(m));
    const btnDel = document.createElement("button");
    btnDel.type = "button";
    btnDel.className = "btn btn-sm btn-ghost";
    btnDel.textContent = "Quitar";
    btnDel.addEventListener("click", async () => {
      const nextMacros = (ctx.getHostSettings().user_macros ?? []).filter((x) => x.id !== m.id);
      ctx.setHostSettings(await invoke<GlobalSettings>("save_global_settings", {
        settings: { ...ctx.getHostSettings(), user_macros: nextMacros },
      }));
      renderMacrosList();
    });
    acts.append(btnRun, btnDel);
    li.append(span, acts);
    ul.appendChild(li);
  }
}

document.getElementById("btn-add-macro")?.addEventListener("click", async () => {
  const nameIn = document.getElementById("macro-name-in") as HTMLInputElement | null;
  const stepsIn = document.getElementById("macro-steps-in") as HTMLInputElement | null;
  const name = nameIn?.value.trim() ?? "";
  const steps = (stepsIn?.value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!name || steps.length === 0) {
    ctx.showToast("warning", "Ingresá un nombre y al menos un paso separado por coma.");
    return;
  }
  const nextMacros = [
    ...(ctx.getHostSettings().user_macros ?? []),
    { id: `m-${Date.now()}`, name, steps },
  ];
  ctx.setHostSettings(await invoke<GlobalSettings>("save_global_settings", {
    settings: { ...ctx.getHostSettings(), user_macros: nextMacros },
  }));
  if (nameIn) nameIn.value = "";
  if (stepsIn) stepsIn.value = "";
  renderMacrosList();
  ctx.showToast("success", `Macro '${name}' guardada y disponible en Ctrl+K.`);
});

// #457: Visual paltaforma:// deep-link builder with "Probar ahora"
function syncDeepLinkBuilderUi() {
  const appSel = document.getElementById("dl-gen-app") as HTMLSelectElement | null;
  const profIn = document.getElementById("dl-gen-profile") as HTMLInputElement | null;
  const tabIn = document.getElementById("dl-gen-tab") as HTMLInputElement | null;
  const safeChk = document.getElementById("dl-gen-safe") as HTMLInputElement | null;
  const outIn = document.getElementById("dl-gen-output") as HTMLInputElement | null;
  if (!appSel || !outIn) return;
  const modId = appSel.value || ctx.getModules()[0]?.module_id || "mi-app";
  const qs = new URLSearchParams();
  const prof = profIn?.value.trim();
  if (prof) qs.set("profile", prof);
  const tab = tabIn?.value.trim();
  if (tab) qs.set("tab", tab);
  if (safeChk?.checked) qs.set("safe", "1");
  const query = qs.toString();
  outIn.value = `paltaforma://open/${encodeURIComponent(modId)}${query ? `?${query}` : ""}`;
}

for (const id of ["dl-gen-app", "dl-gen-profile", "dl-gen-tab", "dl-gen-safe"]) {
  document.getElementById(id)?.addEventListener("input", syncDeepLinkBuilderUi);
  document.getElementById(id)?.addEventListener("change", syncDeepLinkBuilderUi);
}
document.getElementById("btn-dl-gen-copy")?.addEventListener("click", async () => {
  const val = (document.getElementById("dl-gen-output") as HTMLInputElement | null)?.value;
  if (!val) return;
  try {
    await navigator.clipboard.writeText(val);
    ctx.showToast("success", "Enlace paltaforma:// copiado al portapapeles.");
  } catch {
    ctx.showToast("info", val);
  }
});
document.getElementById("btn-dl-gen-test")?.addEventListener("click", async () => {
  const appSel = document.getElementById("dl-gen-app") as HTMLSelectElement | null;
  const profIn = document.getElementById("dl-gen-profile") as HTMLInputElement | null;
  const tabIn = document.getElementById("dl-gen-tab") as HTMLInputElement | null;
  const safeChk = document.getElementById("dl-gen-safe") as HTMLInputElement | null;
  const outIn = document.getElementById("dl-gen-output") as HTMLInputElement | null;
  const modId = appSel?.value;
  if (!modId) {
    ctx.showToast("warning", "Seleccioná una aplicación instalada para probar.");
    return;
  }
  ctx.dlgHostPrefs.close();
  await ctx.handleDeepLink({
    module_id: modId,
    profile_id: profIn?.value.trim() || "default",
    tab: tabIn?.value.trim() || null,
    safe_mode: Boolean(safeChk?.checked),
    action: null,
    params: {},
    tainted: false,
    raw_uri: outIn?.value || `paltaforma://open/${modId}`,
  });
});

// #471 & #472: Master PC migration bundle (.paltamaster) export & restore
document.getElementById("btn-master-export")?.addEventListener("click", async () => {
  const pass = (document.getElementById("master-migration-pass") as HTMLInputElement | null)?.value || null;
  try {
    const res = await invoke<{ file_count: number; encrypted: boolean } | null>(
      "export_master_migration_dialog",
      { passphrase: pass }
    );
    if (!res) return;
    ctx.showToast(
      "success",
      `Paquete maestro exportado (${res.file_count} archivo/s${res.encrypted ? ", cifrado" : ""}).`
    );
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});
document.getElementById("btn-master-restore")?.addEventListener("click", async () => {
  if (
    !window.confirm(
      "¿Restaurar todo paltaforma desde un paquete maestro .paltamaster? Se sobrescribirán apps, perfiles y preferencias."
    )
  ) {
    return;
  }
  const pass = (document.getElementById("master-migration-pass") as HTMLInputElement | null)?.value || null;
  try {
    const res = await invoke<{ restored_files: number; host_version?: string } | null>(
      "restore_master_migration_dialog",
      { passphrase: pass }
    );
    if (!res) return;
    const verInfo = res.host_version ? ` · versión origen ${res.host_version}` : "";
    ctx.showToast("success", `Migración restaurada (${res.restored_files} archivo/s${verInfo}). Recargando módulos…`);
    ctx.setHostSettings(await invoke<GlobalSettings>("get_global_settings"));
    ctx.applyHostAppearance(ctx.getHostSettings());
    await ctx.refreshModules();
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});

// #473: Monthly SQLite integrity sweep (manual & silent background)
async function runMonthlySqliteSweep(silentIfOk: boolean) {
  try {
    const rep = await invoke<{
      checked_at: string;
      checked_dbs: number;
      all_ok: boolean;
      issues: Array<{ module_id: string; profile_id: string; db: string; result: unknown }>;
    }>("run_monthly_sqlite_integrity_sweep_cmd");
    ctx.patchHostSettings({ last_monthly_integrity_check: rep.checked_at || new Date().toISOString() });
    const issueCount = Array.isArray(rep.issues) ? rep.issues.length : 0;
    const st = document.getElementById("monthly-sqlite-status");
    if (st) {
      st.textContent =
        rep.all_ok && issueCount === 0
          ? `Última verificación mensual: ${rep.checked_dbs} base(s) sanas ✓ (${new Date().toLocaleDateString("es-AR")})`
          : `⚠ Se detectaron ${issueCount} base(s) con errores de integridad.`;
    }
    if (!rep.all_ok || issueCount > 0) {
      ctx.showToast(
        "error",
        `Verificación mensual SQLite: ${issueCount} base(s) con problemas (${rep.issues[0]?.module_id}/${rep.issues[0]?.db}).`
      );
    } else if (!silentIfOk) {
      ctx.showToast("success", `Verificación mensual SQLite: ${rep.checked_dbs} base(s) verificadas sin errores ✓`);
    }
  } catch (e: unknown) {
    if (!silentIfOk) ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
}

async function maybeRunBackgroundMonthlySqliteSweep() {
  const last = ctx.getHostSettings().last_monthly_integrity_check;
  const elapsedMs = last ? Date.now() - Date.parse(last) : Infinity;
  if (!Number.isFinite(elapsedMs) || elapsedMs >= 30 * 24 * 60 * 60 * 1000) {
    await runMonthlySqliteSweep(true);
  }
}

document.getElementById("btn-monthly-sqlite-sweep")?.addEventListener("click", () => {
  void runMonthlySqliteSweep(false);
});

// #475: Export documented SQLite DDL + row counts (.md)
document.getElementById("btn-export-sqlite-schema")?.addEventListener("click", async () => {
  if (!ctx.getActiveModuleId()) return;
  try {
    const ok = await invoke<boolean>("export_sqlite_schema_doc_dialog", {
      moduleId: ctx.getActiveModuleId(),
      profileId: ctx.getActiveProfileId(),
    });
    if (ok) ctx.showToast("success", "Esquema SQLite documentado (.md) exportado.");
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});

// #476 & #478: Logo layout studio live controls & multiple saved brandings per profile
document.getElementById("brand-logo-height")?.addEventListener("input", (e) => {
  const val = (e.target as HTMLInputElement).value;
  const out = document.getElementById("brand-logo-height-out");
  if (out) out.textContent = val;
});
document.getElementById("brand-logo-align")?.addEventListener("change", () => {
  if (ctx.getActivePrintJob()) void ctx.refreshPrintPreview();
});
document.getElementById("brand-logo-height")?.addEventListener("change", () => {
  if (ctx.getActivePrintJob()) void ctx.refreshPrintPreview();
});

function renderNamedBrandingsSelect(pp: PrintProfile) {
  const sel = document.getElementById("brand-named-select") as HTMLSelectElement | null;
  const btnDel = document.getElementById("btn-delete-named-brand") as HTMLButtonElement | null;
  if (!sel) return;
  sel.replaceChildren();
  const defOpt = document.createElement("option");
  defOpt.value = "";
  defOpt.textContent = "Actual (predeterminado)";
  sel.appendChild(defOpt);
  for (const name of Object.keys(pp.named_brandings ?? {}).sort()) {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = name;
    sel.appendChild(opt);
  }
  if (btnDel) btnDel.hidden = true;
}

document.getElementById("brand-named-select")?.addEventListener("change", (e) => {
  const name = (e.target as HTMLSelectElement).value;
  const btnDel = document.getElementById("btn-delete-named-brand") as HTMLButtonElement | null;
  if (btnDel) btnDel.hidden = !name;
  const pp = ctx.getActivePrintProfile();
  if (!name || !pp?.named_brandings?.[name]) return;
  const nb = pp.named_brandings[name];
  (document.getElementById("brand-org") as HTMLInputElement).value = nb.organization ?? "";
  (document.getElementById("brand-sub") as HTMLInputElement).value = nb.subtitle ?? "";
  (document.getElementById("brand-footer") as HTMLInputElement).value = nb.footer ?? "";
  const acc = document.getElementById("brand-accent-color") as HTMLInputElement | null;
  if (acc && nb.accent_color) acc.value = nb.accent_color;
  const align = document.getElementById("brand-logo-align") as HTMLSelectElement | null;
  if (align && nb.logo_align) align.value = nb.logo_align;
  const h = document.getElementById("brand-logo-height") as HTMLInputElement | null;
  const hout = document.getElementById("brand-logo-height-out") as HTMLOutputElement | null;
  if (h && nb.logo_height_mm) {
    h.value = String(nb.logo_height_mm);
    if (hout) hout.textContent = String(nb.logo_height_mm);
  }
  if (ctx.getActivePrintJob()) void ctx.refreshPrintPreview();
});

document.getElementById("btn-save-named-brand")?.addEventListener("click", async () => {
  const modId = ctx.getActiveModuleId();
  const currentPp = ctx.getActivePrintProfile();
  if (!modId || !currentPp) return;
  const name = window.prompt("Nombre para este membrete (ej.: Formal, Borrador interno, Sucursal 2):");
  if (!name?.trim()) return;
  const clean = name.trim();
  const nb = {
    organization: (document.getElementById("brand-org") as HTMLInputElement).value.trim(),
    subtitle: (document.getElementById("brand-sub") as HTMLInputElement).value.trim(),
    footer: (document.getElementById("brand-footer") as HTMLInputElement).value.trim(),
    accent_color: (document.getElementById("brand-accent-color") as HTMLInputElement | null)?.value || "#2d6a4f",
    logo_align:
      ((document.getElementById("brand-logo-align") as HTMLSelectElement | null)?.value as
        | "left"
        | "center"
        | "right") || "left",
    logo_height_mm:
      Number((document.getElementById("brand-logo-height") as HTMLInputElement | null)?.value) || 14,
  };
  const nextNamed = { ...(currentPp.named_brandings ?? {}), [clean]: nb };
  const nextPp: PrintProfile = { ...currentPp, named_brandings: nextNamed };
  ctx.setActivePrintProfile(nextPp);
  await invoke("save_print_profile", {
    moduleId: modId,
    profileId: ctx.getActiveProfileId(),
    profile: nextPp,
  });
  renderNamedBrandingsSelect(nextPp);
  (document.getElementById("brand-named-select") as HTMLSelectElement).value = clean;
  const btnDel = document.getElementById("btn-delete-named-brand") as HTMLButtonElement | null;
  if (btnDel) btnDel.hidden = false;
  ctx.showToast("success", `Membrete '${clean}' guardado en este perfil.`);
});

document.getElementById("btn-delete-named-brand")?.addEventListener("click", async () => {
  const currentPp = ctx.getActivePrintProfile();
  if (!ctx.getActiveModuleId() || !currentPp) return;
  const sel = document.getElementById("brand-named-select") as HTMLSelectElement | null;
  const name = sel?.value;
  if (!name) return;
  const nextNamed = { ...(currentPp.named_brandings ?? {}) };
  delete nextNamed[name];
  const nextPp: PrintProfile = { ...currentPp, named_brandings: nextNamed };
  ctx.setActivePrintProfile(nextPp);
  await invoke("save_print_profile", {
    moduleId: ctx.getActiveModuleId(),
    profileId: ctx.getActiveProfileId(),
    profile: nextPp,
  });
  renderNamedBrandingsSelect(nextPp);
  ctx.showToast("info", `Membrete '${name}' eliminado.`);
});

// #479: Export currently previewed Typst page as PNG image
document.getElementById("btn-preview-export-png")?.addEventListener("click", () => {
  const img = ctx.elPreviewPagesContainer.querySelector<HTMLImageElement>(".preview-page-img");
  if (!img || !img.complete || img.naturalWidth === 0) {
    ctx.showToast("warning", "Primero generá una vista previa para exportar la página como PNG.");
    return;
  }
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, img.naturalWidth * scale);
  canvas.height = Math.max(1, img.naturalHeight * scale);
  const canvasCtx = canvas.getContext("2d");
  if (!canvasCtx) return;
  canvasCtx.fillStyle = "#ffffff";
  canvasCtx.fillRect(0, 0, canvas.width, canvas.height);
  canvasCtx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL("image/png");
  const a = document.createElement("a");
  a.href = url;
  a.download = `${(ctx.getActivePrintJob()?.suggested_name ?? "pagina").replace(/\.pdf$/i, "")}-p1.png`;
  a.click();
  ctx.showToast("success", "Página actual exportada como imagen PNG.");
});

// #480: Visual catalog of built-in @platform/* templates with sample data
document.getElementById("btn-tpl-catalog-preview")?.addEventListener("click", async () => {
  const sel = document.getElementById("tpl-catalog-select") as HTMLSelectElement | null;
  const tplId = sel?.value || "@platform/report:1.0";
  const previewBox = document.getElementById("tpl-live-preview");
  const errEl = document.getElementById("tpl-live-error");
  if (!previewBox) return;
  try {
    const res = await invoke<{ pages: PreviewPage[]; page_count: number; compile_ms: number }>(
      "preview_builtin_template_sample_cmd",
      { templateId: tplId }
    );
    if (errEl) errEl.hidden = true;
    const badge = document.getElementById("tpl-compile-time-badge");
    if (badge) {
      badge.textContent = `${res.compile_ms} ms (${tplId})`;
      badge.hidden = false;
    }
    const host = createSafeSvgPreviewHost(document, previewBox);
    host.renderPages(res.pages, res.page_count);
  } catch (e: unknown) {
    if (errEl) {
      errEl.textContent = e instanceof Error ? e.message : String(e);
      errEl.hidden = false;
    }
  }
});

// #484 & #485: Private files extension stats & 7-day temporary trash
async function refreshPrivateFilesStatsAndTrash(modId: string, pid: string) {
  const statsBox = document.getElementById("private-files-type-stats");
  if (statsBox) {
    statsBox.replaceChildren();
    const stats = await invoke<
      Array<{ extension: string; count: number; total_bytes: number }>
    >("get_private_files_type_stats_cmd", { moduleId: modId, profileId: pid }).catch(() => []);
    for (const s of stats.slice(0, 8)) {
      const pill = document.createElement("span");
      pill.className = "badge";
      pill.textContent = `${s.extension}: ${s.count} (${formatBytes(s.total_bytes)})`;
      statsBox.appendChild(pill);
    }
  }
  const trashUl = document.getElementById("private-trash-list");
  if (trashUl) {
    trashUl.replaceChildren();
    const trash = await invoke<
      Array<{ trash_id: string; original_key: string; size_bytes: number; deleted_at: string }>
    >("list_private_trash_cmd", { moduleId: modId, profileId: pid }).catch(() => []);
    // Fase 12 #585: Suggest selective cleanup when `.trash/` exceeds 20% of profile private storage quota
    const totalTrashBytes = trash.reduce((acc, it) => acc + (it.size_bytes ?? 0), 0);
    const activeMod = ctx.getModules().find((m) => m.module_id === modId);
    const quotaMb = activeMod?.granted_scopes.files?.private_storage_mb ?? 0;
    const trashWarn = evaluateTrashQuotaWarning(totalTrashBytes, quotaMb);
    if (trashWarn.warn) {
      const warnLi = document.createElement("li");
      warnLi.className = "warning-box";
      warnLi.textContent = `⚠ ${trashWarn.message}`;
      trashUl.appendChild(warnLi);
    }
    if (trash.length === 0) {
      const li = document.createElement("li");
      li.className = "muted";
      li.textContent = "La papelera temporal está vacía.";
      trashUl.appendChild(li);
    } else {
      for (const item of trash) {
        const li = document.createElement("li");
        li.className = "profile-row";
        const span = document.createElement("span");
        span.textContent = `${item.original_key} · ${formatBytes(item.size_bytes)} · borrado ${new Date(item.deleted_at).toLocaleDateString("es-AR")}`;
        const btnRest = document.createElement("button");
        btnRest.type = "button";
        btnRest.className = "btn btn-sm btn-primary";
        btnRest.textContent = "Restaurar";
        btnRest.addEventListener("click", async () => {
          try {
            const key = await invoke<string>("restore_private_file_from_trash_cmd", {
              moduleId: modId,
              profileId: pid,
              trashId: item.trash_id,
            });
            ctx.showToast("success", `Archivo '${key}' restaurado desde la papelera.`);
            await ctx.refreshDataModal();
          } catch (e: unknown) {
            ctx.showToast("error", e instanceof Error ? e.message : String(e));
          }
        });
        li.append(span, btnRest);
        trashUl.appendChild(li);
      }
    }
  }
}

// #486 & #487: Multiple signed registry.json subscriptions & update checker
function renderRegistrySubscriptionsList() {
  const ul = document.getElementById("registry-subs-list");
  if (!ul) return;
  ul.replaceChildren();
  const subs = ctx.getHostSettings().registry_subscriptions ?? [];
  if (subs.length === 0) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "Sin catálogos firmados suscriptos todavía.";
    ul.appendChild(li);
    return;
  }
  subs.forEach((s, idx) => {
    const li = document.createElement("li");
    li.className = "profile-row";
    // Fase 12 #590: Trust card with official/internal badge, readable short pubkey & last check status
    const cardMeta = formatRegistryTrustCard({
      name: s.label,
      url: s.url,
      pubkey: s.pubkey,
    });
    const infoCol = document.createElement("div");
    infoCol.className = "stack";
    infoCol.style.gap = "0.2rem";
    const headRow = document.createElement("div");
    headRow.className = "inline-actions";
    const titleEl = document.createElement("strong");
    titleEl.textContent = s.label;
    const trustBadge = document.createElement("span");
    trustBadge.className = "badge";
    trustBadge.textContent = cardMeta.trustBadge;
    headRow.append(titleEl, trustBadge);
    const metaEl = document.createElement("span");
    metaEl.className = "muted";
    metaEl.style.fontSize = "0.8rem";
    metaEl.textContent = `${s.url} · Clave ${cardMeta.shortPubkey} · ${cardMeta.checkedLabel}`;
    infoCol.append(headRow, metaEl);
    const btnRem = document.createElement("button");
    btnRem.type = "button";
    btnRem.className = "btn btn-sm btn-ghost";
    btnRem.textContent = "Quitar";
    btnRem.addEventListener("click", async () => {
      const next = (ctx.getHostSettings().registry_subscriptions ?? []).filter((_, i) => i !== idx);
      ctx.setHostSettings(await invoke<GlobalSettings>("save_global_settings", {
        settings: { ...ctx.getHostSettings(), registry_subscriptions: next },
      }));
      renderRegistrySubscriptionsList();
    });
    li.append(infoCol, btnRem);
    ul.appendChild(li);
  });
}

document.getElementById("btn-add-reg-sub")?.addEventListener("click", async () => {
  const label = (document.getElementById("sub-label-in") as HTMLInputElement | null)?.value.trim() ?? "";
  const url = (document.getElementById("sub-url-in") as HTMLInputElement | null)?.value.trim() ?? "";
  const pubkey = (document.getElementById("sub-pubkey-in") as HTMLInputElement | null)?.value.trim() ?? "";
  if (!label || !url.startsWith("https://") || !pubkey) {
    ctx.showToast("warning", "Completá nombre, URL https://.../registry.json y clave pública minisign.");
    return;
  }
  const next = [...(ctx.getHostSettings().registry_subscriptions ?? []), { label, url, pubkey }];
  ctx.setHostSettings(await invoke<GlobalSettings>("save_global_settings", {
    settings: { ...ctx.getHostSettings(), registry_subscriptions: next },
  }));
  (document.getElementById("sub-label-in") as HTMLInputElement).value = "";
  (document.getElementById("sub-url-in") as HTMLInputElement).value = "";
  (document.getElementById("sub-pubkey-in") as HTMLInputElement).value = "";
  renderRegistrySubscriptionsList();
  ctx.showToast("success", `Catálogo '${label}' agregado.`);
});

document.getElementById("btn-check-reg-updates")?.addEventListener("click", async () => {
  const box = document.getElementById("reg-updates-box");
  if (!box) return;
  try {
    const updates = await invoke<
      Array<{
        registry_label: string;
        module_id: string;
        name: string;
        installed_version: string;
        available_version: string;
        download_url: string;
        sha256: string;
      }>
    >("check_subscribed_registries_updates_cmd");
    box.replaceChildren();
    if (updates.length === 0) {
      box.textContent = "Todas tus aplicaciones están al día según los catálogos firmados configurados ✓";
    } else {
      for (const u of updates) {
        const row = document.createElement("div");
        row.className = "profile-row";
        const info = document.createElement("span");
        info.textContent = `${u.name} (${u.module_id}): v${u.installed_version} → v${u.available_version} [${u.registry_label}]`;
        const btnUpd = document.createElement("button");
        btnUpd.type = "button";
        btnUpd.className = "btn btn-sm btn-primary";
        btnUpd.textContent = "Actualizar";
        btnUpd.addEventListener("click", async () => {
          btnUpd.disabled = true;
          btnUpd.textContent = "Verificando…";
          try {
            const [zipPath, insp] = await invoke<[string, InstallInspection]>(
              "download_and_inspect_registry_update_cmd",
              { downloadUrl: u.download_url, expectedSha256: u.sha256 }
            );
            ctx.dlgHostPrefs.close();
            ctx.openInstallConsentModal(zipPath, insp);
          } catch (err: unknown) {
            ctx.showToast("error", err instanceof Error ? err.message : String(err));
          } finally {
            btnUpd.disabled = false;
            btnUpd.textContent = "Actualizar";
          }
        });
        row.append(info, btnUpd);
        box.appendChild(row);
      }
    }
    box.hidden = false;
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});

// #489: Visual corporate proxy assistant
document.getElementById("btn-run-proxy-assistant")?.addEventListener("click", async () => {
  const box = document.getElementById("proxy-assistant-box");
  if (!box) return;
  try {
    const diag = await invoke<{
      offline_mode: boolean;
      https_proxy_configured: boolean;
      https_proxy_reachable?: boolean | null;
      https_proxy_warning?: string | null;
      dns_ok: boolean;
      dns_latency_ms?: number | null;
      https_latency_ms?: number | null;
      audit_entries: number;
    }>("get_network_diagnostics");
    box.replaceChildren();
    const dnsDetail = diag.dns_ok
      ? `DNS OK${typeof diag.dns_latency_ms === "number" ? ` (${diag.dns_latency_ms} ms)` : ""}${typeof diag.https_latency_ms === "number" ? ` · TCP 443: ${diag.https_latency_ms} ms` : ""}`
      : "DNS inaccesible";
    const lines = [
      `Estado general: ${diag.offline_mode ? "Modo sin conexión" : "En línea ✓"}`,
      `Proxy corporativo detectado: ${diag.https_proxy_configured ? "Sí" : "No"}`,
      diag.https_proxy_configured
        ? diag.https_proxy_reachable === false
          ? `Recomendación: ${diag.https_proxy_warning ?? "El proxy configurado no responde. Verificá tu VPN o activá el modo Sin conexión."}`
          : "Recomendación: Proxy alcanzable. paltaforma usa los certificados raíz del SO (rustls-platform-verifier) automáticamente."
        : "Recomendación: Conexión directa. Si trabajás en red cerrada, configurá un espejo Pyodide o importá un bundle offline.",
      `Detalle: ${dnsDetail} · Registros auditados: ${diag.audit_entries}`,
    ];
    for (const ln of lines) {
      const p = document.createElement("div");
      p.textContent = ln;
      box.appendChild(p);
    }
  } catch (e: unknown) {
    box.textContent = `No se pudo diagnosticar el proxy: ${e instanceof Error ? e.message : String(e)}`;
  }
});

// #490, #493, #494, #495: Render Fase 10 panels inside Host Preferences
function renderFase10PrefsPanels() {
  renderMacrosList();
  renderRegistrySubscriptionsList();

  // #457 populate deep-link app select
  const dlAppSel = document.getElementById("dl-gen-app") as HTMLSelectElement | null;
  if (dlAppSel) {
    dlAppSel.replaceChildren();
    for (const m of ctx.getModules()) {
      const opt = document.createElement("option");
      opt.value = m.module_id;
      opt.textContent = `${m.name} (${m.module_id})`;
      dlAppSel.appendChild(opt);
    }
    syncDeepLinkBuilderUi();
  }

  // #473 monthly integrity status
  const st = document.getElementById("monthly-sqlite-status");
  if (st) {
    const lastMonthly = ctx.getHostSettings().last_monthly_integrity_check;
    st.textContent = lastMonthly
      ? `Última verificación mensual: ${new Date(lastMonthly).toLocaleString("es-AR")}`
      : "Aún no se ejecutó una verificación mensual completa.";
  }

  // #490 Local privacy report (100% offline)
  const privBox = document.getElementById("local-privacy-report-box");
  if (privBox) {
    privBox.replaceChildren();
    const withNet = ctx.getModules().filter((m) => Boolean(m.granted_scopes.net)).length;
    const withSidecar = ctx.getModules().filter(
      (m) => (m.granted_scopes.sidecar?.allowed_sidecars?.length ?? 0) > 0
    ).length;
    const totalLaunches = Object.values(ctx.getHostSettings().launch_counts ?? {}).reduce((a, b) => a + b, 0);
    const items = [
      `Apps instaladas: ${ctx.getModules().length} (${ctx.getModules().length - withNet} 100% sin red, ${withNet} con red acotada, ${withSidecar} con sidecar).`,
      `Inicios registrados localmente: ${totalLaunches} · Telemetría enviada afuera: 0 bytes.`,
      `Auto-respaldo: ${ctx.getHostSettings().auto_backup_dir ? "Configurado ✓" : "Sin carpeta automática"} (retención GFS: ${ctx.getHostSettings().auto_backup_retention ?? 5} copias).`,
      `Modo privacidad estricta: ${ctx.getHostSettings().strict_privacy_confirm ? "Activado" : "Estándar"} · Auditoría red 7d: ${ctx.getHostSettings().persist_net_audit_7d ? "Activa" : "Solo sesión"}.`,
    ];
    for (const txt of items) {
      const d = document.createElement("div");
      d.textContent = `• ${txt}`;
      privBox.appendChild(d);
    }
  }

  // #493 Automatic sidecars health check on opening Preferences
  const scHealthBox = document.getElementById("sidecars-health-list");
  if (scHealthBox) {
    scHealthBox.replaceChildren();
    void invoke<
      Array<{ name: string; exists: boolean; sha256_ok: boolean; detail: string }>
    >("check_registered_sidecars_health_cmd")
      .then((rows) => {
        if (rows.length === 0) return;
        for (const r of rows) {
          const d = document.createElement("div");
          d.className = r.exists && r.sha256_ok ? "muted" : "warning-box";
          d.textContent = `${r.exists && r.sha256_ok ? "✓" : "⚠"} Sidecar '${r.name}': ${r.detail}`;
          scHealthBox.appendChild(d);
        }
      })
      .catch(() => {});
  }

  // #494 Keyboard Focus Debugger checkbox state
  const focusDbg = document.getElementById("pref-focus-debugger") as HTMLInputElement | null;
  if (focusDbg) {
    focusDbg.checked = document.documentElement.dataset.focusDebug === "true";
  }

  // #495 Action response time history (last 50 events)
  const perfBox = document.getElementById("action-perf-history-box");
  if (perfBox) {
    perfBox.replaceChildren();
    if (actionPerfHistory.length === 0) {
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = "Todavía no se ejecutaron acciones en esta sesión.";
      perfBox.appendChild(p);
    } else {
      const avg = Math.round(
        actionPerfHistory.reduce((acc, x) => acc + x.duration_ms, 0) / actionPerfHistory.length
      );
      const summary = document.createElement("strong");
      summary.textContent = `Últimos ${actionPerfHistory.length} evento(s) · Promedio: ${avg} ms`;
      perfBox.appendChild(summary);
      for (const ev of actionPerfHistory.slice(0, 15)) {
        const row = document.createElement("div");
        row.className = "muted";
        row.style.fontSize = "0.82rem";
        row.textContent = `[${ev.at}] ${ev.module_id}.${ev.action} — ${ev.duration_ms} ms ${ev.ok ? "✓" : "✗"}`;
        perfBox.appendChild(row);
      }
    }
  }
}

// #494: Live toggle for Keyboard Focus Debugger
document.getElementById("pref-focus-debugger")?.addEventListener("change", (e) => {
  const enabled = (e.target as HTMLInputElement).checked;
  document.documentElement.dataset.focusDebug = enabled ? "true" : "false";
});

// #452: What's New dialog after host upgrade
async function maybeShowWhatsNewDialog() {
  if (ctx.getHostSettings().last_seen_host_version === CURRENT_HOST_WHATS_NEW_VERSION) return;
  const dlg = document.getElementById("whats-new-dialog") as HTMLDialogElement | null;
  const verEl = document.getElementById("whats-new-version");
  const listEl = document.getElementById("whats-new-list");
  if (!dlg || !listEl) return;
  const isFirstInstall = !ctx.getHostSettings().last_seen_host_version;
  ctx.setHostSettings(await invoke<GlobalSettings>("save_global_settings", {
    settings: { ...ctx.getHostSettings(), last_seen_host_version: CURRENT_HOST_WHATS_NEW_VERSION },
  }).catch(() => ctx.getHostSettings()));
  if (isFirstInstall) return;
  if (verEl) verEl.textContent = `Actualizaste a paltaforma ${CURRENT_HOST_WHATS_NEW_VERSION}`;
  listEl.replaceChildren();
  const notes = [
    "Barra lateral colapsable para cambiar entre apps abiertas en 1 clic.",
    "Vistas declarativas Kanban, Calendario mensual, Firma táctil y Presentación de diapositivas Markdown.",
    "Migración completa de equipo (.paltamaster), papelera temporal de 7 días y verificación mensual SQLite.",
    "Suscripciones a múltiples catálogos firmados con minisign y modo portátil USB.",
  ];
  for (const n of notes) {
    const li = document.createElement("li");
    li.textContent = n;
    listEl.appendChild(li);
  }
  dlg.showModal();
}

// #492: First-run 3-step onboarding wizard
let onboardingBackupDir: string | null = null;
function openOnboardingWizard() {
  const dlg = document.getElementById("onboarding-dialog") as HTMLDialogElement | null;
  if (!dlg || dlg.open) return;
  (document.getElementById("onboard-theme") as HTMLSelectElement).value = ctx.getHostSettings().theme;
  (document.getElementById("onboard-density") as HTMLSelectElement).value = ctx.getHostSettings().density;
  dlg.showModal();
}

document.getElementById("btn-onboard-pick-backup")?.addEventListener("click", async () => {
  try {
    const dir = await invoke<string | null>("pick_auto_backup_dir");
    if (dir) {
      onboardingBackupDir = dir;
      const lbl = document.getElementById("onboard-backup-label");
      if (lbl) lbl.textContent = "Carpeta configurada ✓";
    }
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});
document.getElementById("btn-onboard-skip")?.addEventListener("click", async () => {
  const dlg = document.getElementById("onboarding-dialog") as HTMLDialogElement | null;
  dlg?.close();
  ctx.setHostSettings(await invoke<GlobalSettings>("save_global_settings", {
    settings: {
      ...ctx.getHostSettings(),
      onboarding_completed: true,
      last_seen_host_version: CURRENT_HOST_WHATS_NEW_VERSION,
    },
  }).catch(() => ctx.getHostSettings()));
});
document.getElementById("btn-onboard-finish")?.addEventListener("click", async () => {
  const dlg = document.getElementById("onboarding-dialog") as HTMLDialogElement | null;
  const theme = (document.getElementById("onboard-theme") as HTMLSelectElement).value as GlobalSettings["theme"];
  const density = (document.getElementById("onboard-density") as HTMLSelectElement).value as GlobalSettings["density"];
  ctx.setHostSettings(await invoke<GlobalSettings>("save_global_settings", {
    settings: {
      ...ctx.getHostSettings(),
      theme,
      density,
      auto_backup_dir: onboardingBackupDir ?? ctx.getHostSettings().auto_backup_dir,
      onboarding_completed: true,
      last_seen_host_version: CURRENT_HOST_WHATS_NEW_VERSION,
    },
  }).catch(() => ctx.getHostSettings()));
  ctx.applyHostAppearance(ctx.getHostSettings());
  dlg?.close();
  ctx.showToast("success", "¡Listo! Tu entorno paltaforma quedó configurado.");
});

  return {
    recordActionPerfTiming,
    renderOpenAppsSidebar,
    renderLauncherGlobalResults,
    runUserMacro,
    maybeRunBackgroundMonthlySqliteSweep,
    renderNamedBrandingsSelect,
    refreshPrivateFilesStatsAndTrash,
    renderFase10PrefsPanels,
    maybeShowWhatsNewDialog,
    openOnboardingWizard,
  };
}
