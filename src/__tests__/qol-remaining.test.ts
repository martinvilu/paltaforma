// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { evaluatePasswordStrength } from "../password-strength";
import { renderDeclarativeForm } from "../controls/inputs";
import { createWorkerProxyManager, type WorkerLike } from "../proxy";

class MockWorker implements WorkerLike {
  listeners = new Map<string, Array<(e: any) => void>>();
  posted: any[] = [];
  terminated = false;

  addEventListener(type: "message" | "error", listener: (e: any) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(listener);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: "message" | "error", listener: (e: any) => void) {
    const arr = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      arr.filter((l) => l !== listener)
    );
  }
  postMessage(msg: any) {
    this.posted.push(msg);
    if (msg?.type === "host_rpc" && msg.kind === "boot") {
      this.emit("message", { type: "worker_rpc_result", rpc_id: msg.rpc_id, ok: true, data: {} });
    } else if (msg?.type === "host_rpc" && msg.kind === "on_unload") {
      this.emit("message", { type: "worker_rpc_result", rpc_id: msg.rpc_id, ok: true, data: {} });
    }
  }
  emit(type: string, data: any) {
    for (const l of this.listeners.get(type) ?? []) {
      l({ data });
    }
  }
  terminate() {
    this.terminated = true;
  }
}

describe("QoL Categories 5, 7, 8, 9 & 10 frontend unit tests", () => {
  it("#46 evaluates encrypted backup password strength accurately", () => {
    expect(evaluatePasswordStrength("").level).toBe("empty");
    expect(evaluatePasswordStrength("abc").level).toBe("weak");
    expect(evaluatePasswordStrength("solotexto").level).toBe("weak");
    expect(evaluatePasswordStrength("Clave1234").level).toBe("fair");
    expect(evaluatePasswordStrength("Palta#Segura2026!").level).toBe("strong");
  });

  it("#66 & #70 file-picker supports multiple removable files and 5-row CSV preview", async () => {
    document.body.innerHTML = "";
    const doc = document;
    const released: string[] = [];

    const { element, cleanup } = renderDeclarativeForm(
      doc,
      {
        type: "object",
        required: ["archivos"],
        properties: {
          archivos: {
            type: "array",
            title: "Archivos CSV",
            "x-ui": "file-picker",
            "x-multiple": true,
            "x-accept": [".csv"],
          },
        },
      },
      "Importar",
      {
        pickOpen: async (_exts, multiple) => {
          expect(multiple).toBe(true);
          return [
            {
              file_handle: "fh_1",
              display_name: "ventas.csv",
              extension: ".csv",
              size_bytes: 512,
              mime_guess: "text/csv",
            },
            {
              file_handle: "fh_2",
              display_name: "gastos.csv",
              extension: ".csv",
              size_bytes: 256,
              mime_guess: "text/csv",
            },
          ];
        },
        release: async (fh) => {
          released.push(fh);
        },
        previewCsv: async () => ({
          display_name: "ventas.csv",
          delimiter: ";",
          detected_encoding: "windows-1252",
          headers: ["Cliente", "Total"],
          rows: [["Café Sol", "1500"]],
        }),
      },
      async () => {}
    );
    doc.body.appendChild(element);

    const pickBtn = element.querySelector("#field_archivos") as HTMLButtonElement;
    pickBtn.click();
    await new Promise((r) => setTimeout(r, 10));

    // Multiple cards rendered (#70)
    const cards = element.querySelectorAll(".file-item-card");
    expect(cards.length).toBe(2);

    // CSV preview table rendered with delimiter & encoding (#66)
    const meta = element.querySelector(".csv-preview-meta")?.textContent ?? "";
    expect(meta).toContain("punto y coma (;)");
    expect(meta).toContain("windows-1252");
    expect(element.querySelector(".csv-preview-table tbody td")?.textContent).toBe("Café Sol");

    // Remove first file individually
    const rmBtn = cards[0].querySelector("button") as HTMLButtonElement;
    rmBtn.click();
    expect(released).toEqual(["fh_1"]);
    expect(element.querySelectorAll(".file-item-card").length).toBe(1);

    await cleanup();
    expect(released).toEqual(["fh_1", "fh_2"]);
  });

  it("#71, #81, #82, #83 & #93 proxy handles user-host approval retry, prewarm, console, and live config", async () => {
    const workers: MockWorker[] = [];
    const consoleLines: string[] = [];
    let callCount = 0;

    const proxy = createWorkerProxyManager({
      bridge: {
        invokeCapability: async (req) => {
          callCount += 1;
          if (callCount === 1) {
            return {
              request_id: req.request_id,
              ok: false,
              error: {
                code: "E_HOST_NOT_ALLOWED",
                message: "Requiere aprobación",
                recoverable: false,
                details: { requires_prompt: true, host: "api.nuevo.ar" },
              },
            };
          }
          return { request_id: req.request_id, ok: true, data: { status: 200 } };
        },
        readRuntimeAsset: async () => new ArrayBuffer(0),
        cancelRequest: async () => true,
        launchModule: async (moduleId, profileId = "default") => ({
          instance_token: `tok_${moduleId}_${profileId}`,
          ephemeral_prefix: "pref123",
          module_id: moduleId,
          profile_id: profileId,
          version: "1.0.0",
          entry: "main.py",
          dependencies: [],
        }),
        unloadModule: async () => {},
      },
      createWorker: () => {
        const w = new MockWorker();
        workers.push(w);
        return w;
      },
      runtimeBaseUrl: "paltaforma-rt://localhost",
      onApproveUserHost: vi.fn(async (_mod, host) => host === "api.nuevo.ar"),
      onPythonConsole: (_m, _p, stream, text) => consoleLines.push(`${stream}:${text}`),
    });

    // #81 Pre-warm creates standby worker reused on first openModule
    proxy.prewarmIdleWorker();
    expect(workers.length).toBe(1);
    await proxy.openModule("org.demo.app", "default", false);
    expect(workers.length).toBe(1); // Reused pre-warmed worker!

    // #82 Detailed instances monitor
    const details = proxy.getDetailedInstances();
    expect(details.length).toBe(1);
    expect(details[0].isForeground).toBe(true);

    // #83 Update live config without error
    proxy.updateConfig({ idleSuspendMs: 60_000, maxWarmWorkers: 2 });

    // #93 Python console streaming
    workers[0].emit("message", { type: "python_console", stream: "stdout", text: "hola dev" });
    expect(consoleLines).toEqual(["stdout:hola dev"]);

    // #71 Interactive host approval + automatic retry
    workers[0].emit("message", {
      type: "capability_call",
      request_id: "wreq_1",
      capability: "native.net",
      method: "request",
      params: { method: "GET", url: "https://api.nuevo.ar/v1" },
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(callCount).toBe(2);
    const capResp = workers[0].posted.find((m) => m.type === "capability_response");
    expect(capResp.response.ok).toBe(true);
    expect(capResp.response.request_id).toBe("wreq_1");

    await proxy.closeModule("org.demo.app", "default");
    proxy.dispose();
  });
});
