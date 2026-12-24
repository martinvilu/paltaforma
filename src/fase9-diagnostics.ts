/**
 * Fase 9 Diagnostics, Stability & IPC Profiler UI Module (#401–#447):
 * System health traffic-light, disk usage map, global permissions audit,
 * stability telemetry, SQLite WAL/EXPLAIN tools, Typst package maintenance,
 * broken file scan, 7-day net audit loader, IPC profiler, download ETA & folder drop hint.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { setEncryptedSessionDraftsEnabled } from "./controls";
import { formatBytes } from "./declarative";
import { formatRelativeTimeLocalized, normalizeUiLocale } from "./i18n";
import type { GlobalSettings, InstalledModule, NetAuditEntry } from "./ipc-types";
import type { CapabilityProfileStat } from "./proxy";

export interface Fase9Context {
  getHostSettings: () => GlobalSettings;
  setHostSettings: (next: GlobalSettings) => void;
  setModuleDiskUsageMap: (next: Record<string, number>) => void;
  setLastAuditSnapshot: (entries: NetAuditEntry[]) => void;
  getModules: () => InstalledModule[];
  getActiveModuleId: () => string | null;
  getActiveProfileId: () => string;
  proxy: {
    getCapabilityProfile: () => CapabilityProfileStat[];
    resetCapabilityProfile: () => void;
  };
  elStatusText: HTMLElement;
  elBtnHome: HTMLElement;
  dlgHostPrefs: HTMLDialogElement;
  showToast: (level: string, message: string, source?: string) => void;
  applyHostAppearance: (s: GlobalSettings) => void;
  renderLauncher: () => void;
  renderAuditEntries: (filter: string) => void;
  openHostPrefsModal: () => void;
  activeSourceLabel: (moduleId?: string) => string;
  openApp: (moduleId: string, profileId: string, safeMode: boolean) => Promise<void>;
}

export function initFase9Diagnostics(ctx: Fase9Context) {
// ── Fase 9 QoL UI wiring (#401–#447) ──


async function refreshModulesDiskUsage() {
  try {
    ctx.setModuleDiskUsageMap(await invoke<Record<string, number>>("compute_all_modules_disk_usage_cmd"));
    if (!ctx.getActiveModuleId()) ctx.renderLauncher();
  } catch {
    // ignore
  }
}

// #401: System Health 100% offline panel in Preferences
async function refreshSystemHealthPanel() {
  const panel = document.getElementById("system-health-panel");
  if (!panel) return;
  panel.replaceChildren();
  try {
    const res = await invoke<{
      overall_ok: boolean;
      checks: Array<{ id: string; label: string; status: string; detail: string }>;
    }>("check_system_health_cmd");
    for (const c of res.checks) {
      const row = document.createElement("div");
      row.className = "health-row";
      const dot = document.createElement("span");
      dot.className = `health-dot health-dot-${c.status}`;
      dot.setAttribute("aria-hidden", "true");
      const strong = document.createElement("strong");
      strong.textContent = `${c.label}:`;
      const det = document.createElement("span");
      det.className = "muted";
      det.textContent = c.detail;
      row.append(dot, strong, det);
      panel.appendChild(row);
    }
  } catch (e: unknown) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = e instanceof Error ? e.message : String(e);
    panel.appendChild(p);
  }
}
document.getElementById("btn-refresh-system-health")?.addEventListener("click", () => {
  void refreshSystemHealthPanel();
});

// #403: Export & import portable sanitized settings.json
document.getElementById("btn-export-host-settings")?.addEventListener("click", async () => {
  try {
    const ok = await invoke<boolean>("export_global_settings_dialog");
    if (ok) ctx.showToast("success", "Preferencias portables exportadas (sin rutas privadas).");
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});
document.getElementById("btn-import-host-settings")?.addEventListener("click", async () => {
  try {
    const updated = await invoke<GlobalSettings | null>("import_global_settings_dialog");
    if (!updated) return;
    ctx.setHostSettings(updated);
    ctx.applyHostAppearance(ctx.getHostSettings());
    setEncryptedSessionDraftsEnabled(Boolean(ctx.getHostSettings().persist_encrypted_drafts));
    ctx.showToast("success", "Preferencias importadas y aplicadas.");
    ctx.openHostPrefsModal();
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});

// #406: Open app data folder in support mode from Preferences
document.getElementById("btn-open-app-data-support")?.addEventListener("click", async () => {
  try {
    await invoke("open_app_data_folder_support_cmd", { moduleId: ctx.getActiveModuleId() });
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});

// #409: Ctrl+W closes active app and returns to launcher without closing the host window
window.addEventListener("keydown", (e: KeyboardEvent) => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "w") {
    if (ctx.getActiveModuleId() && document.documentElement.dataset.kiosk !== "true") {
      e.preventDefault();
      ctx.elBtnHome.click();
      ctx.showToast("info", "Volviste al lanzador (Ctrl+W).");
    }
  }
});

// #410: Check & re-register paltaforma:// scheme association in Preferences
async function refreshSchemeHandlerStatusUi() {
  const lbl = document.getElementById("scheme-handler-status-label");
  if (!lbl) return;
  try {
    const st = await invoke<{ registered: boolean; exec_matches: boolean; detail: string }>(
      "check_deeplink_scheme_status"
    );
    lbl.textContent = `${st.registered && st.exec_matches ? "✓" : "⚠"} paltaforma:// — ${st.detail}`;
  } catch {
    lbl.textContent = "";
  }
}
document.getElementById("btn-reregister-scheme")?.addEventListener("click", async () => {
  try {
    const msg = await invoke<string>("register_deeplink_scheme");
    ctx.showToast("success", `Asociación paltaforma:// registrada: ${msg}`);
    await refreshSchemeHandlerStatusUi();
    await refreshSystemHealthPanel();
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});

// #440: Global summary of granted permissions across all installed apps
function renderAllAppsPermissionsAudit() {
  const box = document.getElementById("all-apps-permissions-audit");
  if (!box) return;
  box.replaceChildren();
  if (ctx.getModules().length === 0) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "Todavía no hay aplicaciones instaladas.";
    box.appendChild(p);
    return;
  }
  for (const mod of ctx.getModules()) {
    const parts: string[] = [];
    const sc = mod.granted_scopes;
    if (sc.net && ((sc.net.allowed_hosts?.length ?? 0) > 0 || sc.net.allow_user_urls)) {
      parts.push(`Red HTTPS (${sc.net.allowed_hosts?.join(", ") || "bajo demanda"})`);
    } else if (sc.net && (sc.net.allowed_local_hosts?.length ?? 0) > 0) {
      parts.push(`Red LAN (${(sc.net.allowed_local_hosts ?? []).join(", ")})`);
    } else {
      parts.push("Sin red");
    }
    if (sc.sqlite && Object.keys(sc.sqlite).length > 0) {
      parts.push(`SQLite: ${Object.keys(sc.sqlite).join(", ")}`);
    }
    if (sc.files) parts.push("Archivos");
    if (sc.folders) parts.push("Carpetas");
    if (sc.sidecar && sc.sidecar.allowed_sidecars.length > 0) {
      parts.push(`Sidecars: ${sc.sidecar.allowed_sidecars.join(", ")}`);
    }
    const row = document.createElement("div");
    row.className = "isolation-pill";
    const strong = document.createElement("strong");
    strong.textContent = `${mod.name} (v${mod.version}): `;
    row.append(strong, document.createTextNode(parts.join(" · ")));
    box.appendChild(row);
  }
}

// #442: 100% local stability telemetry panel (crashes & timeouts per app)
function renderStabilityTelemetryPanel() {
  const box = document.getElementById("stability-telemetry-list");
  if (!box) return;
  box.replaceChildren();
  const entries = Object.entries(ctx.getHostSettings().stability_telemetry ?? {});
  if (entries.length === 0) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "Sin incidentes (crashes ni timeouts) registrados localmente ✓";
    box.appendChild(p);
    return;
  }
  for (const [modId, st] of entries) {
    const row = document.createElement("div");
    row.className = "isolation-pill inline-actions";
    row.style.justifyContent = "space-between";
    const info = document.createElement("span");
    const total = (st.crashes ?? 0) + (st.timeouts ?? 0);
    const tip = total >= 2 ? " · Sugerencia: abrir en Modo seguro" : "";
    info.textContent = `${ctx.activeSourceLabel(modId)} — Crashes: ${st.crashes}, Timeouts: ${st.timeouts}${tip}`;
    const btnSafe = document.createElement("button");
    btnSafe.type = "button";
    btnSafe.className = "btn btn-sm";
    btnSafe.textContent = "Abrir en modo seguro";
    btnSafe.addEventListener("click", () => {
      ctx.dlgHostPrefs.close();
      void ctx.openApp(modId, "default", true);
    });
    row.append(info, btnSafe);
    box.appendChild(row);
  }
}

// #421, #422, #437: Refresh backup history, WAL health banner, and net rate-limit statuses on Settings open
async function refreshPhase9SettingsPanels() {
  if (!ctx.getActiveModuleId()) return;
  const modId = ctx.getActiveModuleId();
  const pid = ctx.getActiveProfileId();

  // #421: Per-profile backup history (last 10)
  const histEl = document.getElementById("backup-history-list");
  if (histEl) {
    histEl.replaceChildren();
    const list = await invoke<
      Array<{
        timestamp: string;
        action: string;
        encrypted: boolean;
        size_bytes: number;
        comment?: string | null;
        file_name: string;
      }>
    >("list_backup_history_cmd", { moduleId: modId, profileId: pid }).catch(() => []);
    if (list.length === 0) {
      const li = document.createElement("li");
      li.className = "muted";
      li.textContent = "Todavía no hay operaciones de respaldo o restauración registradas para este perfil.";
      histEl.appendChild(li);
    } else {
      for (const h of list) {
        const li = document.createElement("li");
        const actLbl = h.action === "restore" ? "Restauración" : "Respaldo";
        const enc = h.encrypted ? " 🔒" : "";
        const rel = formatRelativeTimeLocalized(h.timestamp, normalizeUiLocale(ctx.getHostSettings().locale));
        li.textContent = `${actLbl}${enc} · ${h.file_name} (${formatBytes(h.size_bytes)}) · ${rel}${h.comment ? ` · «${h.comment}»` : ""}`;
        histEl.appendChild(li);
      }
    }
  }

  // #422: WAL health check
  const walBanner = document.getElementById("wal-health-banner");
  const walText = document.getElementById("wal-health-text");
  if (walBanner && walText) {
    const entries = await invoke<
      Array<{ db_name: string; wal_bytes: number; needs_checkpoint: boolean; reason: string }>
    >("check_profile_wal_health_cmd", { moduleId: modId, profileId: pid }).catch(() => []);
    const flagged = entries.filter((e) => e.needs_checkpoint);
    if (flagged.length > 0) {
      walText.textContent = `⚠ Crecimiento inusual de -wal en: ${flagged.map((f) => `${f.db_name} (${f.reason})`).join(", ")}`;
      walBanner.hidden = false;
    } else {
      walBanner.hidden = true;
    }
  }

  // #437: Remaining rate-limit quota per host
  const rlBox = document.getElementById("settings-net-ratelimit");
  if (rlBox) {
    rlBox.replaceChildren();
    const statuses = await invoke<
      Array<{ host: string; remaining: number; limit_per_min: number }>
    >("get_net_rate_limit_status_cmd", { moduleId: modId, profileId: pid }).catch(() => []);
    for (const st of statuses) {
      const p = document.createElement("div");
      p.className = "isolation-pill";
      p.textContent = `Cuota rate-limit ${st.host}: ${st.remaining} / ${st.limit_per_min} req/min disponibles`;
      rlBox.appendChild(p);
    }
  }
}
document.getElementById("btn-app-settings")?.addEventListener("click", () => {
  void refreshPhase9SettingsPanels();
});

// #422: One-click WAL checkpoint TRUNCATE
document.getElementById("btn-wal-checkpoint")?.addEventListener("click", async () => {
  if (!ctx.getActiveModuleId()) return;
  try {
    const res = await invoke<{ checked: number }>("checkpoint_profile_wal_truncate_cmd", {
      moduleId: ctx.getActiveModuleId(),
      profileId: ctx.getActiveProfileId(),
    });
    ctx.showToast("success", `Checkpoint WAL (TRUNCATE) ejecutado sobre ${res.checked} base(s).`);
    await refreshPhase9SettingsPanels();
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});

// #423: EXPLAIN QUERY PLAN analyzer in Read-Only SQLite console
document.getElementById("btn-sql-explain")?.addEventListener("click", async () => {
  if (!ctx.getActiveModuleId()) return;
  const dbAlias = (document.getElementById("ro-sql-db") as HTMLInputElement | null)?.value.trim() || "principal";
  const sql = (document.getElementById("ro-sql-input") as HTMLTextAreaElement | null)?.value.trim() || "";
  const outBox = document.getElementById("sql-explain-output");
  if (!outBox) return;
  try {
    const plan = await invoke<{
      steps: string[];
      has_full_table_scan: boolean;
      suggestions: string[];
    }>("explain_profile_sql_plan_cmd", {
      moduleId: ctx.getActiveModuleId(),
      profileId: ctx.getActiveProfileId(),
      dbAlias,
      sql,
    });
    outBox.replaceChildren();
    const hdr = document.createElement("strong");
    hdr.textContent = plan.has_full_table_scan
      ? "⚠ EXPLAIN QUERY PLAN — Escaneo completo detectado"
      : "✓ EXPLAIN QUERY PLAN — Plan eficiente";
    const ul = document.createElement("ul");
    for (const s of [...plan.steps, ...plan.suggestions]) {
      const li = document.createElement("li");
      li.textContent = s;
      ul.appendChild(li);
    }
    outBox.append(hdr, ul);
    outBox.hidden = false;
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});

// #425: Cleanup orphaned profile directories / .db backups
document.getElementById("btn-cleanup-orphan-dbs")?.addEventListener("click", async () => {
  try {
    const rep = await invoke<{ removed_profiles: number; freed_bytes: number }>(
      "cleanup_orphan_profile_dirs_cmd"
    );
    ctx.showToast(
      "success",
      rep.removed_profiles > 0
        ? `Limpieza completada: ${rep.removed_profiles} perfil(es) huérfano(s) eliminados (${formatBytes(rep.freed_bytes)} liberados).`
        : "No se encontraron archivos ni perfiles huérfanos en ctx.getModules()/ ✓"
    );
    void refreshModulesDiskUsage();
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});

// #427: Reset branding / print profile fields to defaults
document.getElementById("btn-reset-branding")?.addEventListener("click", async () => {
  if (!ctx.getActiveModuleId()) return;
  const clearIds = [
    "brand-org",
    "brand-sub",
    "brand-footer",
    "brand-logo",
    "brand-header-left",
    "brand-header-center",
    "brand-header-right",
    "brand-footer-left",
    "brand-footer-center",
    "brand-footer-right",
    "preview-watermark",
  ];
  for (const id of clearIds) {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el) el.value = "";
  }
  const ff = document.getElementById("brand-font-family") as HTMLSelectElement | null;
  if (ff) ff.value = "sans";
  const fsEl = document.getElementById("brand-font-size") as HTMLInputElement | null;
  if (fsEl) fsEl.value = "10";
  const pfs = document.getElementById("preview-font-size") as HTMLSelectElement | null;
  if (pfs) pfs.value = "10";
  const pfw = document.getElementById("preview-fit-width") as HTMLInputElement | null;
  if (pfw) pfw.checked = false;
  document.getElementById("btn-save-branding")?.click();
  ctx.showToast("info", "Membrete y estilos de impresión restablecidos a valores por defecto.");
});

// #428 & #429: Re-verify all @preview SHA-256 hashes & prune unused Typst packages
document.getElementById("btn-reverify-typst-pkgs")?.addEventListener("click", async () => {
  try {
    const res = await invoke<{ total: number; verified: number; failed: number }>(
      "reverify_all_typst_packages_cmd"
    );
    ctx.showToast(
      res.failed === 0 ? "success" : "warning",
      `Paquetes @preview verificados: ${res.verified}/${res.total} íntegros (fallidos: ${res.failed}).`
    );
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});
document.getElementById("btn-prune-typst-pkgs")?.addEventListener("click", async () => {
  try {
    const res = await invoke<{ removed_count: number; kept_count: number }>(
      "prune_unused_typst_packages_cmd"
    );
    ctx.showToast(
      "info",
      res.removed_count > 0
        ? `Se eliminaron ${res.removed_count} paquete(s) @preview sin uso (conservados: ${res.kept_count}).`
        : "Todos los paquetes @preview instalados están en uso (o no hay paquetes)."
    );
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});

// #433: Scan broken or 0-byte private files in files/
document.getElementById("btn-scan-broken-files")?.addEventListener("click", async () => {
  if (!ctx.getActiveModuleId()) return;
  try {
    const broken = await invoke<Array<{ key: string; size_bytes: number; reason: string }>>(
      "scan_broken_private_files_cmd",
      { moduleId: ctx.getActiveModuleId(), profileId: ctx.getActiveProfileId() }
    );
    if (broken.length === 0) {
      ctx.showToast("success", "No se encontraron archivos vacíos ni dañados en files/ ✓");
    } else {
      ctx.showToast(
        "warning",
        `Se detectaron ${broken.length} archivo(s) con problemas: ${broken.map((b) => `${b.key} (${b.reason})`).slice(0, 3).join("; ")}`
      );
    }
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});

// #436: Load persistent 7-day rolling network audit log
document.getElementById("btn-load-persistent-net-audit")?.addEventListener("click", async () => {
  if (!ctx.getActiveModuleId()) return;
  try {
    const entries = await invoke<NetAuditEntry[]>("get_persistent_net_audit_cmd", {
      moduleId: ctx.getActiveModuleId(),
    });
    if (entries.length === 0) {
      ctx.showToast(
        "info",
        "Sin registros en el historial de 7 días (activá la opción en Preferencias para persistirlo)."
      );
      return;
    }
    ctx.setLastAuditSnapshot(entries);
    ctx.renderAuditEntries(
      (document.getElementById("audit-filter-input") as HTMLInputElement | null)?.value ?? ""
    );
    ctx.showToast("info", `Mostrando ${entries.length} registro(s) de los últimos 7 días.`);
  } catch (e: unknown) {
    ctx.showToast("error", e instanceof Error ? e.message : String(e));
  }
});

// #447: IPC host.* call profiler panel inside Python Console
function renderIpcProfiler() {
  const out = document.getElementById("ipc-profiler-output");
  if (!out) return;
  const rows = ctx.proxy.getCapabilityProfile();
  if (rows.length === 0) {
    out.textContent = "(Todavía no se registraron llamadas host.* en esta sesión.)";
    return;
  }
  const lines = [
    "CAPACIDAD                      LLAMADAS   ERRORES   PROM (ms)   MAX (ms)",
    "------------------------------------------------------------------------",
    ...rows.map((r) => {
      const name = `${r.capability}.${r.method}`.padEnd(30, " ").slice(0, 30);
      const avg = (r.total_ms / Math.max(1, r.calls)).toFixed(1).padStart(9, " ");
      const max = String(r.max_ms).padStart(8, " ");
      return `${name} ${String(r.calls).padStart(8, " ")} ${String(r.errors).padStart(9, " ")} ${avg} ${max}`;
    }),
  ];
  out.textContent = lines.join("\n");
}
document.getElementById("btn-ipc-profiler-refresh")?.addEventListener("click", renderIpcProfiler);
document.getElementById("btn-ipc-profiler-reset")?.addEventListener("click", () => {
  ctx.proxy.resetCapabilityProfile();
  renderIpcProfiler();
});
document.getElementById("ipc-profiler-details")?.addEventListener("toggle", (ev) => {
  if ((ev.target as HTMLDetailsElement).open) renderIpcProfiler();
});

// #431: Track download progress speed (MB/s) & ETA in status bar
let lastProgressSample: { at: number; fraction: number } | null = null;
void listen<{ module_id: string; fraction: number; message: string; bytes_done?: number; bytes_total?: number }>(
  "paltaforma://ui-progress",
  (ev) => {
    const p = ev.payload;
    if (typeof p.bytes_done === "number" && typeof p.bytes_total === "number" && p.bytes_total > 0) {
      const now = Date.now();
      let extra = "";
      if (lastProgressSample && now > lastProgressSample.at && p.fraction > lastProgressSample.fraction) {
        const dtSec = (now - lastProgressSample.at) / 1000;
        const deltaBytes = (p.fraction - lastProgressSample.fraction) * p.bytes_total;
        const mbps = deltaBytes / (1024 * 1024) / dtSec;
        const remBytes = Math.max(0, p.bytes_total - p.bytes_done);
        const etaSec = deltaBytes > 0 ? Math.round((remBytes / deltaBytes) * dtSec) : 0;
        extra = ` · ${mbps.toFixed(1)} MB/s · ~${etaSec}s rest.`;
      }
      lastProgressSample = p.fraction >= 1 ? null : { at: now, fraction: p.fraction };
      ctx.elStatusText.textContent = `${p.message} (${formatBytes(p.bytes_done)} / ${formatBytes(p.bytes_total)}${extra})`;
    } else if (p.fraction >= 1) {
      lastProgressSample = null;
    }
  }
);

// #432: Clarify folder_id flow when user drops a folder instead of individual files
void listen<{ paths?: string[] }>("tauri://drag-drop", (ev) => {
  const paths = ev.payload?.paths ?? [];
  if (paths.length > 0 && paths.every((p) => !/\.[a-z0-9]{1,8}$/i.test(p))) {
    ctx.showToast(
      "info",
      "Las carpetas completas no se cargan por arrastre directo: usá el selector de carpetas persistentes (folder_id) desde la aplicación o Ajustes.",
      "paltaforma"
    );
  }
});

  return {
    refreshModulesDiskUsage,
    refreshSystemHealthPanel,
    refreshSchemeHandlerStatusUi,
    renderAllAppsPermissionsAudit,
    renderStabilityTelemetryPanel,
    refreshPhase9SettingsPanels,
  };
}
