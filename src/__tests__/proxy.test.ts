import { describe, expect, it, vi } from "vitest";
import {
  createWorkerProxyManager,
  resolveRuntimeBaseUrl,
  type HostBridge,
  type WorkerLike,
} from "../proxy";

class FakeWorker implements WorkerLike {
  terminated = false;
  listeners: Record<string, Array<(e: any) => void>> = { message: [], error: [] };
  posted: any[] = [];
  autoRespondBoot = true;

  postMessage(message: unknown): void {
    this.posted.push(message);
    const msg = message as any;
    if (msg.type === "host_rpc" && msg.kind === "boot" && this.autoRespondBoot) {
      queueMicrotask(() => {
        this.emit("message", {
          data: { type: "worker_rpc_result", rpc_id: msg.rpc_id, ok: true, data: { booted: true } },
        });
      });
    }
    if (msg.type === "host_rpc" && msg.kind === "on_unload") {
      queueMicrotask(() => {
        this.emit("message", {
          data: { type: "worker_rpc_result", rpc_id: msg.rpc_id, ok: true, data: { unloaded: true } },
        });
      });
    }
  }

  terminate(): void {
    this.terminated = true;
  }

  addEventListener(type: "message" | "error", listener: (event: any) => void): void {
    this.listeners[type].push(listener);
  }

  removeEventListener(type: "message" | "error", listener: (event: any) => void): void {
    this.listeners[type] = this.listeners[type].filter((l) => l !== listener);
  }

  emit(type: "message" | "error", event: any): void {
    for (const l of this.listeners[type]) l(event);
  }
}

describe("Worker IPC Proxy (TCB)", () => {
  it("resolves cross-OS paltaforma-rt base URLs", () => {
    expect(resolveRuntimeBaseUrl("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(
      "http://paltaforma-rt.localhost"
    );
    expect(resolveRuntimeBaseUrl("Mozilla/5.0 (X11; Linux x86_64)")).toBe(
      "paltaforma-rt://localhost"
    );
  });

  it("strips and overwrites Worker-supplied instance_token from private closure Map", async () => {
    const workers: FakeWorker[] = [];
    const invoked: any[] = [];

    const bridge: HostBridge = {
      invokeCapability: vi.fn(async (req) => {
        invoked.push(req);
        return { request_id: req.request_id, ok: true, data: { label: "Principal" } };
      }),
      readRuntimeAsset: vi.fn(async () => new ArrayBuffer(0)),
      cancelRequest: vi.fn(async () => true),
      launchModule: vi.fn(async (moduleId) => ({
        instance_token: `tok_real_${moduleId}`,
        ephemeral_prefix: `pref_${moduleId}`,
        module_id: moduleId,
        profile_id: "default",
        version: "1.0.0",
        entry: "main.py",
        dependencies: [],
      })),
      unloadModule: vi.fn(async () => {}),
    };

    const manager = createWorkerProxyManager({
      bridge,
      createWorker: () => {
        const w = new FakeWorker();
        workers.push(w);
        return w;
      },
      runtimeBaseUrl: "paltaforma-rt://localhost",
      heartbeatIntervalMs: 60_000,
    });

    await manager.openModule("org.app.a");

    // Spoofing attempt: Worker sends forged instance_token and module_id
    workers[0].emit("message", {
      data: {
        type: "capability_call",
        request_id: "req_1",
        instance_token: "tok_forged_admin",
        module_id: "org.app.victim",
        capability: "native.host",
        method: "app_profile_name",
        params: {},
      },
    });

    await new Promise((r) => setTimeout(r, 10));

    expect(invoked).toHaveLength(1);
    expect(invoked[0].instance_token).toBe("tok_real_org.app.a");
    expect("module_id" in invoked[0]).toBe(false);
    await manager.closeModule("org.app.a");
  });

  it("caps active Workers at 2 (1 foreground + 1 warm background) and evicts oldest", async () => {
    const workers: FakeWorker[] = [];
    const unloaded: string[] = [];

    const bridge: HostBridge = {
      invokeCapability: vi.fn(async (r) => ({ request_id: r.request_id, ok: true, data: {} })),
      readRuntimeAsset: vi.fn(async () => new ArrayBuffer(0)),
      cancelRequest: vi.fn(async () => true),
      launchModule: vi.fn(async (moduleId) => ({
        instance_token: `tok_${moduleId}`,
        ephemeral_prefix: `p_${moduleId}`,
        module_id: moduleId,
        profile_id: "default",
        version: "1.0.0",
        entry: "main.py",
        dependencies: [],
      })),
      unloadModule: vi.fn(async (tok) => {
        unloaded.push(tok);
      }),
    };

    const manager = createWorkerProxyManager({
      bridge,
      createWorker: () => {
        const w = new FakeWorker();
        workers.push(w);
        return w;
      },
      runtimeBaseUrl: "paltaforma-rt://localhost",
      heartbeatIntervalMs: 60_000,
      unloadTimeoutMs: 50,
    });

    await manager.openModule("app.one");
    await manager.openModule("app.two");
    expect(manager.getActiveModuleIds()).toEqual(["app.one", "app.two"]);

    // Opening third app evicts app.one (oldest background)
    await manager.openModule("app.three");
    expect(manager.getActiveModuleIds()).toEqual(["app.two", "app.three"]);
    expect(workers[0].terminated).toBe(true);
    expect(unloaded).toEqual(["tok_app.one"]);

    await manager.closeModule("app.two");
    await manager.closeModule("app.three");
  });

  it("fires onUnresponsive after missed heartbeat and auto-recovers via onResponsive on pong", async () => {
    const workers: FakeWorker[] = [];
    const onUnresponsive = vi.fn();
    const onResponsive = vi.fn();

    const bridge: HostBridge = {
      invokeCapability: vi.fn(async (r) => ({ request_id: r.request_id, ok: true, data: {} })),
      readRuntimeAsset: vi.fn(async () => new ArrayBuffer(0)),
      cancelRequest: vi.fn(async () => true),
      launchModule: vi.fn(async (moduleId) => ({
        instance_token: `tok_${moduleId}`,
        ephemeral_prefix: `p_${moduleId}`,
        module_id: moduleId,
        profile_id: "default",
        version: "1.0.0",
        entry: "main.py",
        dependencies: [],
      })),
      unloadModule: vi.fn(async () => {}),
    };

    const manager = createWorkerProxyManager({
      bridge,
      createWorker: () => {
        const w = new FakeWorker();
        workers.push(w);
        return w;
      },
      runtimeBaseUrl: "paltaforma-rt://localhost",
      heartbeatIntervalMs: 15,
      heartbeatTimeoutMs: 25,
      onUnresponsive,
      onResponsive,
    });

    await manager.openModule("app.hb");
    await new Promise((r) => setTimeout(r, 60));
    expect(onUnresponsive).toHaveBeenCalledWith("app.hb");
    expect(onResponsive).not.toHaveBeenCalled();

    // Worker responds with pong -> auto-dismisses unresponsive state
    workers[0].emit("message", { data: { type: "pong" } });
    expect(onResponsive).toHaveBeenCalledWith("app.hb");

    await manager.closeModule("app.hb");
  });
});
