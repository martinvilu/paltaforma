import { describe, expect, it, vi } from "vitest";
import {
  createWorkerProxyManager,
  packBinaryFrame,
  resolveRuntimeBaseUrl,
  unpackBinaryFrame,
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

describe("Worker IPC Proxy (TCB — Phase 2)", () => {
  it("resolves cross-OS paltaforma-rt base URLs and packs/unpacks binary frames", () => {
    expect(resolveRuntimeBaseUrl("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(
      "http://paltaforma-rt.localhost"
    );
    expect(resolveRuntimeBaseUrl("Mozilla/5.0 (X11; Linux x86_64)")).toBe(
      "paltaforma-rt://localhost"
    );

    const payload = new Uint8Array([1, 2, 3, 4]);
    const frame = packBinaryFrame({ ok: true, method: "write_bytes" }, payload);
    const unpacked = unpackBinaryFrame(frame);
    expect(unpacked.header.ok).toBe(true);
    expect(Array.from(unpacked.payload)).toEqual([1, 2, 3, 4]);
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
      launchModule: vi.fn(async (moduleId, profileId = "default", safeMode = false) => ({
        instance_token: `tok_real_${moduleId}_${profileId}`,
        ephemeral_prefix: `pref_${moduleId}_${profileId}`,
        module_id: moduleId,
        profile_id: profileId,
        safe_mode: safeMode,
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
      idleSuspendMs: 0,
    });

    await manager.openModule("org.app.a", "trabajo");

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
    expect(invoked[0].instance_token).toBe("tok_real_org.app.a_trabajo");
    expect("module_id" in invoked[0]).toBe(false);
    await manager.closeModule("org.app.a", "trabajo");
    manager.dispose();
  });

  it("runs concurrent profiles for the same module and caps warm workers at 3", async () => {
    const workers: FakeWorker[] = [];
    const unloaded: string[] = [];

    const bridge: HostBridge = {
      invokeCapability: vi.fn(async (r) => ({ request_id: r.request_id, ok: true, data: {} })),
      readRuntimeAsset: vi.fn(async () => new ArrayBuffer(0)),
      cancelRequest: vi.fn(async () => true),
      launchModule: vi.fn(async (moduleId, profileId = "default", safeMode = false) => ({
        instance_token: `tok_${moduleId}_${profileId}`,
        ephemeral_prefix: `p_${moduleId}_${profileId}`,
        module_id: moduleId,
        profile_id: profileId,
        safe_mode: safeMode,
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
      idleSuspendMs: 0,
    });

    await manager.openModule("app.one", "default");
    await manager.openModule("app.one", "trabajo");
    await manager.openModule("app.two", "default");
    expect(manager.getActiveInstances()).toHaveLength(3);

    // Opening a 4th instance evicts oldest background worker (app.one / default)
    await manager.openModule("app.three", "default");
    expect(manager.getActiveInstances()).toHaveLength(3);
    expect(workers[0].terminated).toBe(true);
    expect(unloaded).toEqual(["tok_app.one_default"]);

    await manager.closeAllProfilesOf("app.one");
    await manager.closeModule("app.two", "default");
    await manager.closeModule("app.three", "default");
    manager.dispose();
  });

  it("auto-suspends idle background workers while skipping workers with in-flight tasks", async () => {
    const workers: FakeWorker[] = [];
    const onSuspended = vi.fn();
    let releaseBusy!: () => void;

    const bridge: HostBridge = {
      invokeCapability: vi.fn(async (r) => {
        if (r.method === "slow") {
          await new Promise<void>((res) => {
            releaseBusy = res;
          });
        }
        return { request_id: r.request_id, ok: true, data: {} };
      }),
      readRuntimeAsset: vi.fn(async () => new ArrayBuffer(0)),
      cancelRequest: vi.fn(async () => true),
      launchModule: vi.fn(async (moduleId, profileId = "default") => ({
        instance_token: `tok_${moduleId}_${profileId}`,
        ephemeral_prefix: `p_${moduleId}_${profileId}`,
        module_id: moduleId,
        profile_id: profileId,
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
      unloadTimeoutMs: 20,
      idleSuspendMs: 30,
      idleSweepIntervalMs: 60_000,
      onSuspended,
    });

    await manager.openModule("app.idle", "default");
    await manager.openModule("app.busy", "default");
    // Start an in-flight capability call on app.busy
    const busyPromise = manager.invokeHostCapability("app.busy", "native.host", "slow", {});
    // Foreground becomes app.fg
    await manager.openModule("app.fg", "default");

    await new Promise((r) => setTimeout(r, 45));
    await manager.sweepIdleWorkers();

    // app.idle suspended; app.busy (in-flight) and app.fg (foreground) stay alive
    expect(onSuspended).toHaveBeenCalledWith("app.idle", "default");
    expect(manager.getActiveModuleIds().sort()).toEqual(["app.busy", "app.fg"]);

    releaseBusy();
    await busyPromise;
    await manager.closeModule("app.busy");
    await manager.closeModule("app.fg");
    manager.dispose();
  });

  it("fires onUnresponsive after missed heartbeat and auto-recovers via onResponsive on pong", async () => {
    const workers: FakeWorker[] = [];
    const onUnresponsive = vi.fn();
    const onResponsive = vi.fn();

    const bridge: HostBridge = {
      invokeCapability: vi.fn(async (r) => ({ request_id: r.request_id, ok: true, data: {} })),
      readRuntimeAsset: vi.fn(async () => new ArrayBuffer(0)),
      cancelRequest: vi.fn(async () => true),
      launchModule: vi.fn(async (moduleId, profileId = "default") => ({
        instance_token: `tok_${moduleId}_${profileId}`,
        ephemeral_prefix: `p_${moduleId}_${profileId}`,
        module_id: moduleId,
        profile_id: profileId,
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
      idleSuspendMs: 0,
      onUnresponsive,
      onResponsive,
    });

    await manager.openModule("app.hb", "default");
    await new Promise((r) => setTimeout(r, 60));
    expect(onUnresponsive).toHaveBeenCalledWith("app.hb", "default");
    expect(onResponsive).not.toHaveBeenCalled();

    workers[0].emit("message", { data: { type: "pong" } });
    expect(onResponsive).toHaveBeenCalledWith("app.hb", "default");

    await manager.closeModule("app.hb", "default");
    manager.dispose();
  });

  it("mediates native.exchange::request_link via Powerbox without leaking provider existence on cancel", async () => {
    const workers: FakeWorker[] = [];
    const onExchangeLinkRequest = vi
      .fn()
      .mockResolvedValueOnce({ linked: true, link_id: "lnk_abc123" })
      .mockResolvedValueOnce({ linked: false });

    const bridge: HostBridge = {
      invokeCapability: vi.fn(async (r) => {
        if (r.capability === "native.exchange" && r.method === "request_link") {
          const p = r.params as { schema: string; reason?: string };
          return {
            request_id: r.request_id,
            ok: true,
            data: { requires_powerbox: true, schema: p.schema, reason: p.reason ?? null },
          };
        }
        return { request_id: r.request_id, ok: true, data: {} };
      }),
      readRuntimeAsset: vi.fn(async () => new ArrayBuffer(0)),
      cancelRequest: vi.fn(async () => true),
      launchModule: vi.fn(async (moduleId, profileId = "default") => ({
        instance_token: `tok_${moduleId}_${profileId}`,
        ephemeral_prefix: `p_${moduleId}_${profileId}`,
        module_id: moduleId,
        profile_id: profileId,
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
      idleSuspendMs: 0,
      onExchangeLinkRequest,
    });

    await manager.openModule("org.ejemplo.facturacion", "estudio");
    const w = workers[0];
    w.posted.length = 0;

    // 1. User approves connection -> receives { linked: true, link_id }
    w.emit("message", {
      data: {
        type: "capability_call",
        request_id: "req_ex_ok",
        capability: "native.exchange",
        method: "request_link",
        params: { schema: "palta.contact/v1", reason: "Elegir clientes" },
      },
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(onExchangeLinkRequest).toHaveBeenCalledWith(
      "org.ejemplo.facturacion",
      "estudio",
      "palta.contact/v1",
      "Elegir clientes"
    );
    const okMsg = w.posted.find(
      (m) => m.type === "capability_response" && m.response?.request_id === "req_ex_ok"
    );
    expect(okMsg?.response?.ok).toBe(true);
    expect(okMsg?.response?.data).toEqual({ linked: true, link_id: "lnk_abc123" });

    // 2. User cancels -> receives strictly { linked: false } (zero enumeration)
    w.emit("message", {
      data: {
        type: "capability_call",
        request_id: "req_ex_cancel",
        capability: "native.exchange",
        method: "request_link",
        params: { schema: "palta.transaction/v1" },
      },
    });
    await new Promise((r) => setTimeout(r, 15));
    const cancelMsg = w.posted.find(
      (m) => m.type === "capability_response" && m.response?.request_id === "req_ex_cancel"
    );
    expect(cancelMsg?.response?.ok).toBe(true);
    expect(cancelMsg?.response?.data).toEqual({ linked: false });

    await manager.closeModule("org.ejemplo.facturacion", "estudio");
    manager.dispose();
  });
});
