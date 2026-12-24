/**
 * Sandboxed `<iframe>` UI host (`ui.mode = "sandboxed_iframe"` — SPEC.md Apéndice A — Fase 3).
 *
 * Security invariants:
 * 1. `sandbox="allow-scripts"` ONLY — NO `allow-same-origin`, NO `allow-top-navigation`, NO `allow-popups`.
 * 2. Never injects `window.hostBridge` or `instance_token` into the iframe.
 * 3. Communicates strictly via `window.parent.postMessage`, validating `event.source === iframe.contentWindow`.
 * 4. Applies an inline restrictive CSP meta header blocking external network/frames/objects.
 */

const SANDBOX_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;";

export interface SandboxedIframeOptions {
  doc: Document;
  win: Window;
  container: HTMLElement;
  htmlContent: string;
  onAction: (action: string, payload: unknown) => Promise<unknown>;
  title?: string;
  /** Fase 9 #439: Optional allowlist of declared actions & callback for blocked attempts */
  allowedActions?: string[];
  onBlockedAction?: (action: string, reason: string) => void;
}

export interface SandboxedIframeHandle {
  iframe: HTMLIFrameElement;
  cleanup: () => void;
}

function wrapWithStrictCsp(rawHtml: string): string {
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}">`;
  if (/<head[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<head[^>]*>/i, (m) => `${m}\n${cspMeta}`);
  }
  return `<!doctype html><html><head><meta charset="utf-8">${cspMeta}</head><body>${rawHtml}</body></html>`;
}

export function mountSandboxedIframe(options: SandboxedIframeOptions): SandboxedIframeHandle {
  const { doc, win, container, htmlContent, onAction, title, allowedActions, onBlockedAction } =
    options;
  const allowedSet =
    Array.isArray(allowedActions) && allowedActions.length > 0 ? new Set(allowedActions) : null;

  const iframe = doc.createElement("iframe");
  iframe.className = "sandboxed-app-frame";
  iframe.title = title ?? "Aplicación en modo sandbox";
  // STRICT: only allow-scripts; never allow-same-origin or allow-top-navigation
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.srcdoc = wrapWithStrictCsp(htmlContent);

  const onMessage = (event: MessageEvent) => {
    if (event.source !== iframe.contentWindow) return;
    const msg = event.data;
    if (!msg || typeof msg !== "object" || msg.type !== "paltaforma:action") return;

    const callId = String(msg.call_id ?? "");
    const action = String(msg.action ?? "").trim();
    const payload = msg.payload ?? {};

    // Fase 9 #439: Guard against invalid or undeclared action names from sandboxed iframes
    const validName = /^[A-Za-z0-9_.-]{1,80}$/.test(action);
    if (!validName || (allowedSet && !allowedSet.has(action))) {
      const reason = !validName
        ? `Nombre de acción inválido desde sandboxed_iframe: '${action}'.`
        : `Acción no declarada bloqueada en sandboxed_iframe: '${action}'.`;
      onBlockedAction?.(action, reason);
      iframe.contentWindow?.postMessage(
        {
          type: "paltaforma:action_result",
          call_id: callId,
          ok: false,
          error: reason,
        },
        "*"
      );
      return;
    }

    onAction(action, payload)
      .then((data) => {
        iframe.contentWindow?.postMessage(
          { type: "paltaforma:action_result", call_id: callId, ok: true, data },
          "*"
        );
      })
      .catch((err) => {
        iframe.contentWindow?.postMessage(
          {
            type: "paltaforma:action_result",
            call_id: callId,
            ok: false,
            error: err?.message ?? String(err),
          },
          "*"
        );
      });
  };

  win.addEventListener("message", onMessage);
  container.replaceChildren(iframe);

  return {
    iframe,
    cleanup: () => {
      win.removeEventListener("message", onMessage);
      iframe.remove();
    },
  };
}
