/**
 * Fase 4 Inter-App Mediated Exchange UI Module (`native.exchange` — SPEC.md §12.6):
 * Powerbox feed authorization modal (with cross-profile & Local → Net exfiltration warnings),
 * active links management cards in "Mis datos", and sanitized exchange audit log viewer.
 */

import { invoke } from "@tauri-apps/api/core";
import {
  errorMessage,
  type ExchangeAuditEntry,
  type ExchangeLinkSummary,
  type ExchangeProviderCandidate,
  type InstalledModule,
} from "./ipc-types";
import type { MessageLevel } from "./history";

export interface ExchangeUiContext {
  getModules: () => InstalledModule[];
  getActiveModuleId: () => string | null;
  getActiveProfileId: () => string;
  getActiveModuleRecord: () => InstalledModule | undefined;
  isSettingsDialogOpen: () => boolean;
  showToast: (level: MessageLevel, message: string) => void;
}

export function initExchangeUi(ctx: ExchangeUiContext) {
  async function renderExchangeAuditBox() {
    const box = document.getElementById("exchange-audit-list") as HTMLElement | null;
    if (!box) return;
    let entries: ExchangeAuditEntry[] = [];
    try {
      entries = await invoke<ExchangeAuditEntry[]>("exchange_get_audit", { limit: 100 });
    } catch {
      entries = [];
    }
    box.replaceChildren();
    if (entries.length === 0) {
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = "Sin consultas entre aplicaciones registradas todavía.";
      box.appendChild(p);
      return;
    }
    for (const e of entries) {
      const row = document.createElement("div");
      row.className = "audit-row";
      const statusSym = e.outcome === "ok" ? "✓" : "✗";
      row.textContent = `${e.timestamp.slice(0, 19).replace("T", " ")} · ${e.source_label} → ${e.target_label} [${e.schema}] · ${statusSym} ${e.outcome} · ${e.row_count} fila(s) (${e.duration_ms} ms)`;
      box.appendChild(row);
    }
  }

  async function renderExchangeLinksSection() {
    const listEl = document.getElementById("exchange-links-list") as HTMLUListElement | null;
    const btnConnect = document.getElementById(
      "btn-exchange-connect-manual"
    ) as HTMLButtonElement | null;
    if (!listEl) return;

    const activeMod = ctx.getActiveModuleRecord();
    const consumes = activeMod?.granted_scopes.exchange?.consumes ?? [];
    if (btnConnect) {
      btnConnect.hidden = !(ctx.getActiveModuleId() && consumes.length > 0);
    }

    let links: ExchangeLinkSummary[] = [];
    try {
      links = await invoke<ExchangeLinkSummary[]>("exchange_list_links");
    } catch {
      links = [];
    }

    listEl.replaceChildren();
    if (links.length === 0) {
      const li = document.createElement("li");
      li.className = "muted";
      li.textContent = "Todavía no hay vínculos activos entre aplicaciones.";
      listEl.appendChild(li);
      await renderExchangeAuditBox();
      return;
    }

    for (const l of links) {
      const li = document.createElement("li");
      li.className = "profile-item";

      const info = document.createElement("div");
      info.className = "stack";
      info.style.gap = "0.2rem";

      // Fase 11 #539 (Gestalt visual grouping): Aligned Origin -> Read-only filter -> Destination flow
      const flow = document.createElement("div");
      flow.className = "exchange-link-flow inline-actions";
      flow.setAttribute(
        "aria-label",
        `Flujo de solo lectura desde ${l.source_module_name} (${l.source_profile_label}) hacia ${l.target_module_name} (${l.target_profile_label}) mediante ${l.feed_id} (${l.schema})`
      );
      const originNode = document.createElement("strong");
      originNode.className = "exchange-node exchange-origin";
      originNode.textContent = `${l.source_module_name} (${l.source_profile_label})`;
      const arrowSpan = document.createElement("span");
      arrowSpan.className = "exchange-arrow";
      arrowSpan.setAttribute("aria-hidden", "true");
      arrowSpan.textContent = "──Solo lectura──▶";
      const feedChip = document.createElement("span");
      feedChip.className = "badge";
      feedChip.textContent = `${l.feed_id} · ${l.schema}`;
      const destNode = document.createElement("strong");
      destNode.className = "exchange-node exchange-dest";
      destNode.textContent = `${l.target_module_name} (${l.target_profile_label})`;
      flow.append(originNode, arrowSpan, feedChip, destNode);
      info.appendChild(flow);

      if (l.columns.length > 0) {
        const cols = document.createElement("span");
        cols.className = "muted";
        cols.style.fontSize = "0.8rem";
        cols.textContent = `Columnas: ${l.columns.join(", ")}`;
        info.appendChild(cols);
      }

      const badges = document.createElement("div");
      badges.className = "exchange-badges";
      const statusBadge = document.createElement("span");
      statusBadge.className = l.status === "paused" ? "badge badge-warn" : "badge";
      statusBadge.textContent = l.status === "paused" ? "⏸ Pausado" : "✓ Solo lectura";
      badges.appendChild(statusBadge);
      if (l.cross_profile) {
        const cp = document.createElement("span");
        cp.className = "badge badge-warn";
        cp.textContent = "⚠ Cruce de perfiles";
        badges.appendChild(cp);
      }
      if (l.local_to_net_risk) {
        const rn = document.createElement("span");
        rn.className = "badge badge-danger";
        rn.textContent = "⚠ App con red";
        badges.appendChild(rn);
      }
      info.appendChild(badges);

      const actions = document.createElement("div");
      actions.className = "inline-actions";

      const btnToggle = document.createElement("button");
      btnToggle.type = "button";
      btnToggle.className = "btn btn-sm";
      btnToggle.textContent = l.status === "paused" ? "Reactivar" : "Pausar";
      btnToggle.addEventListener("click", async () => {
        const nextStatus = l.status === "paused" ? "active" : "paused";
        try {
          await invoke("exchange_set_link_status", { linkId: l.link_id, status: nextStatus });
          ctx.showToast(
            "info",
            nextStatus === "paused" ? "Vínculo pausado." : "Vínculo reactivado."
          );
          await renderExchangeLinksSection();
        } catch (e: unknown) {
          ctx.showToast("error", errorMessage(e));
        }
      });

      const btnRevoke = document.createElement("button");
      btnRevoke.type = "button";
      btnRevoke.className = "btn btn-sm btn-danger";
      btnRevoke.textContent = "Revocar";
      btnRevoke.addEventListener("click", async () => {
        try {
          await invoke("exchange_revoke_link", { linkId: l.link_id });
          ctx.showToast("info", "Vínculo revocado de forma inmediata.");
          await renderExchangeLinksSection();
        } catch (e: unknown) {
          ctx.showToast("error", errorMessage(e));
        }
      });

      actions.append(btnToggle, btnRevoke);
      li.append(info, actions);
      listEl.appendChild(li);
    }

    await renderExchangeAuditBox();
  }

  async function openExchangePowerboxModal(opts: {
    targetModuleId: string;
    targetProfileId: string;
    schema: string;
    reason?: string;
    availableSchemas?: string[];
  }): Promise<{ linked: boolean; link_id?: string }> {
    const dlg = document.getElementById("exchange-link-dialog") as HTMLDialogElement | null;
    if (!dlg) return { linked: false };

    const descEl = document.getElementById("exchange-link-desc") as HTMLElement;
    const reasonEl = document.getElementById("exchange-link-reason") as HTMLElement;
    const schemaRow = document.getElementById("exchange-link-schema-row") as HTMLElement;
    const schemaSelect = document.getElementById("exchange-link-schema-select") as HTMLSelectElement;
    const listEl = document.getElementById("exchange-providers-list") as HTMLElement;
    const warnBox = document.getElementById("exchange-l2n-warning") as HTMLElement;
    const warnText = document.getElementById("exchange-l2n-text") as HTMLElement;
    const ackChk = document.getElementById("exchange-ack-l2n") as HTMLInputElement;
    const btnCancel = document.getElementById("btn-exchange-link-cancel") as HTMLButtonElement;
    const btnConfirm = document.getElementById("btn-exchange-link-confirm") as HTMLButtonElement;

    const targetMod = ctx.getModules().find((m) => m.module_id === opts.targetModuleId);
    const targetName = targetMod?.name ?? opts.targetModuleId;
    const targetProfLabel =
      targetMod?.profiles?.[opts.targetProfileId]?.label ?? opts.targetProfileId;

    let currentSchema = opts.schema;
    let candidates: ExchangeProviderCandidate[] = [];
    let selectedIdx = -1;

    if (opts.availableSchemas && opts.availableSchemas.length > 1) {
      schemaSelect.replaceChildren();
      for (const s of opts.availableSchemas) {
        const o = document.createElement("option");
        o.value = s;
        o.textContent = s;
        o.selected = s === currentSchema;
        schemaSelect.appendChild(o);
      }
      schemaRow.hidden = false;
    } else {
      schemaRow.hidden = true;
    }

    if (opts.reason) {
      reasonEl.textContent = `Motivo informado por la app: «${opts.reason}»`;
      reasonEl.hidden = false;
    } else {
      reasonEl.hidden = true;
    }

    const syncConfirmState = () => {
      const sel = selectedIdx >= 0 ? candidates[selectedIdx] : null;
      if (!sel) {
        warnBox.hidden = true;
        btnConfirm.disabled = true;
        return;
      }
      if (sel.local_to_net_risk) {
        warnText.textContent = `«${targetName}» tiene acceso a red (${sel.target_net_hosts.join(", ") || "HTTPS"}) y va a poder leer datos de «${sel.source_module_name}», que es 100% local.`;
        warnBox.hidden = false;
        btnConfirm.disabled = !ackChk.checked;
      } else {
        warnBox.hidden = true;
        btnConfirm.disabled = false;
      }
    };

    const loadCandidates = async () => {
      descEl.textContent = `«${targetName}» (perfil ${targetProfLabel}) solicita leer en solo lectura una fuente compatible con «${currentSchema}». Elegí qué aplicación querés conectar:`;
      listEl.replaceChildren();
      selectedIdx = -1;
      ackChk.checked = false;
      warnBox.hidden = true;
      btnConfirm.disabled = true;

      try {
        candidates = await invoke<ExchangeProviderCandidate[]>(
          "exchange_list_providers_for_schema",
          {
            schema: currentSchema,
            targetModuleId: opts.targetModuleId,
            targetProfileId: opts.targetProfileId,
          }
        );
      } catch {
        candidates = [];
      }

      if (candidates.length === 0) {
        const empty = document.createElement("p");
        empty.className = "muted";
        empty.textContent = `No tenés ninguna aplicación instalada que publique fuentes compatibles con «${currentSchema}».`;
        listEl.appendChild(empty);
        return;
      }

      candidates.forEach((c, idx) => {
        const label = document.createElement("label");
        label.className = "exchange-provider-card";
        const radio = document.createElement("input");
        radio.type = "radio";
        radio.name = "exchange-provider-choice";
        radio.value = String(idx);
        radio.addEventListener("change", () => {
          selectedIdx = idx;
          ackChk.checked = false;
          syncConfirmState();
        });

        const body = document.createElement("div");
        body.className = "exchange-provider-body";
        const head = document.createElement("strong");
        head.textContent = `${c.source_module_name} (${c.source_profile_label}) · fuente «${c.feed_id}»`;
        body.appendChild(head);

        if (c.description) {
          const d = document.createElement("span");
          d.className = "muted";
          d.textContent = c.description;
          body.appendChild(d);
        }

        const cols = document.createElement("span");
        cols.className = "muted";
        cols.style.fontSize = "0.8rem";
        cols.textContent = `Columnas compartidas (solo lectura): ${c.columns.join(", ")}`;
        body.appendChild(cols);

        const badges = document.createElement("div");
        badges.className = "exchange-badges";
        const ro = document.createElement("span");
        ro.className = "badge";
        ro.textContent = "✓ Solo lectura";
        badges.appendChild(ro);
        if (c.cross_profile) {
          const cp = document.createElement("span");
          cp.className = "badge badge-warn";
          cp.textContent = `⚠ Cruce de perfiles (${c.source_profile_label} → ${targetProfLabel})`;
          badges.appendChild(cp);
        }
        if (c.local_to_net_risk) {
          const rn = document.createElement("span");
          rn.className = "badge badge-danger";
          rn.textContent = "⚠ Local → App con red";
          badges.appendChild(rn);
        }
        body.appendChild(badges);

        label.append(radio, body);
        listEl.appendChild(label);
      });
    };

    await loadCandidates();

    return new Promise<{ linked: boolean; link_id?: string }>((resolve) => {
      let settled = false;
      const finish = (outcome: { linked: boolean; link_id?: string }) => {
        if (settled) return;
        settled = true;
        schemaSelect.onchange = null;
        ackChk.onchange = null;
        btnCancel.onclick = null;
        btnConfirm.onclick = null;
        if (dlg.open) dlg.close();
        resolve(outcome);
      };

      schemaSelect.onchange = () => {
        currentSchema = schemaSelect.value;
        void loadCandidates();
      };
      ackChk.onchange = () => syncConfirmState();
      btnCancel.onclick = () => finish({ linked: false });
      dlg.addEventListener("cancel", () => finish({ linked: false }), { once: true });
      dlg.addEventListener("close", () => finish({ linked: false }), { once: true });

      btnConfirm.onclick = async () => {
        const sel = selectedIdx >= 0 ? candidates[selectedIdx] : null;
        if (!sel) return;
        if (sel.local_to_net_risk && !ackChk.checked) return;
        btnConfirm.disabled = true;
        try {
          const created = await invoke<{ link_id: string }>("exchange_create_link", {
            sourceModuleId: sel.source_module_id,
            sourceProfileId: sel.source_profile_id,
            feedId: sel.feed_id,
            targetModuleId: opts.targetModuleId,
            targetProfileId: opts.targetProfileId,
            acknowledgeLocalToNet: sel.local_to_net_risk ? ackChk.checked : false,
          });
          ctx.showToast(
            "success",
            `Fuente «${sel.feed_id}» de ${sel.source_module_name} conectada en solo lectura.`
          );
          if (ctx.isSettingsDialogOpen()) {
            void renderExchangeLinksSection();
          }
          finish({ linked: true, link_id: created.link_id });
        } catch (e: unknown) {
          ctx.showToast("error", errorMessage(e));
          syncConfirmState();
        }
      };

      dlg.showModal();
    });
  }

  document.getElementById("btn-clear-exchange-audit")?.addEventListener("click", async () => {
    try {
      await invoke("exchange_clear_audit");
      await renderExchangeAuditBox();
      ctx.showToast("info", "Historial de auditoría de intercambios limpiado.");
    } catch (e: unknown) {
      ctx.showToast("error", errorMessage(e));
    }
  });

  document.getElementById("btn-exchange-connect-manual")?.addEventListener("click", async () => {
    const activeModuleId = ctx.getActiveModuleId();
    if (!activeModuleId) return;
    const consumes = ctx.getActiveModuleRecord()?.granted_scopes.exchange?.consumes ?? [];
    if (consumes.length === 0) return;
    await openExchangePowerboxModal({
      targetModuleId: activeModuleId,
      targetProfileId: ctx.getActiveProfileId(),
      schema: consumes[0],
      availableSchemas: consumes,
    });
  });

  return {
    openExchangePowerboxModal,
    renderExchangeLinksSection,
    renderExchangeAuditBox,
  };
}
