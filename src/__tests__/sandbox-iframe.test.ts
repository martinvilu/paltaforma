// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { mountSandboxedIframe } from "../sandbox-iframe";

describe("Sandboxed Iframe UI Host (Phase 3)", () => {
  it("enforces strict sandbox='allow-scripts' without allow-same-origin and injects CSP", () => {
    const container = document.createElement("div");
    const onAction = vi.fn(async () => ({ ok: true }));

    const handle = mountSandboxedIframe({
      doc: document,
      win: window,
      container,
      htmlContent: "<h1>Hola sandbox</h1><script>console.log(1)</script>",
      onAction,
      title: "App Sandboxed",
    });

    const iframe = container.querySelector("iframe")!;
    expect(iframe).toBeTruthy();
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
    expect(iframe.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(iframe.getAttribute("sandbox")).not.toContain("allow-top-navigation");
    expect(iframe.srcdoc).toContain("Content-Security-Policy");
    expect(iframe.srcdoc).toContain("default-src 'none'");

    // Spoofed message from another window source is ignored
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "paltaforma:action", call_id: "c1", action: "evil", payload: {} },
        source: window,
      })
    );
    expect(onAction).not.toHaveBeenCalled();

    handle.cleanup();
    expect(container.querySelector("iframe")).toBeNull();
  });
});
