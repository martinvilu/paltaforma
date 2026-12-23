/**
 * Main-thread IPC Proxy & Worker Lifecycle Manager (TCB — SPEC.md §2.1 & §9.1).
 *
 * Security invariants:
 * 1. `instance_token` lives strictly inside a private closure `Map` (never exposed on `window`).
 * 2. Any `instance_token`, `module_id`, or `profile_id` sent by a Worker is stripped and overwritten.
 * 3. Active Workers are capped at 2 (1 foreground + 1 warm background) with a 2 s `on_unload` timeout.
 * 4. Heartbeat pings run every 5 s; 15 s without pong raises a recovery callback.
 */

export interface LaunchInfo {
  instance_token: string;
  ephemeral_prefix: string;
  module_id: string;
  profile_id: string;
  version: string;
  entry: string;
  dependencies: string[];
}

export interface CapabilityResponse {
  request_id: string;
  ok: boolean;
  data?: unknown;
  error?: {
    code: string;
    message: string;
    recoverable: boolean;
    details?: unknown;
  };
}

export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  addEventListener(type: "message" | "error", listener: (event: any) => void): void;
  removeEventListener(type: "message" | "error", listener: (event: any) => void): void;
}

export interface HostBridge {
  invokeCapability(request: {
    request_id: string;
    instance_token: string;
    capability: string;
    method: string;
    params: unknown;
  }): Promise<CapabilityResponse>;
  readRuntimeAsset(path: string): Promise<ArrayBuffer>;
  cancelRequest(requestId: string): Promise<boolean>;
  launchModule(moduleId: string): Promise<LaunchInfo>;
  unloadModule(instanceToken: string): Promise<void>;
}

export interface WorkerProxyOptions {
  bridge: HostBridge;
  createWorker: () => WorkerLike;
  runtimeBaseUrl: string;
  onUnresponsive?: (moduleId: string) => void;
  onResponsive?: (moduleId: string) => void;
  onWorkerCrash?: (moduleId: string, reason: string) => void;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  unloadTimeoutMs?: number;
}

interface ManagedWorker {
  moduleId: string;
  launch: LaunchInfo;
  worker: WorkerLike;
  lastUsedAt: number;
  lastPongAt: number;
  unresponsive: boolean;
  heartbeatTimer: ReturnType<typeof setInterval> | null;
  pendingRpc: Map<string, { resolve: (val: any) => void; reject: (err: Error) => void }>;
  activeCapabilityIds: Set<string>;
}

export const MAX_ACTIVE_WORKERS = 2; // 1 foreground + 1 warm background (SPEC.md §2.1)
export const HEARTBEAT_INTERVAL_MS = 5_000;
export const HEARTBEAT_TIMEOUT_MS = 15_000;
export const UNLOAD_TIMEOUT_MS = 2_000;

/**
 * Resolves the platform-specific origin for `paltaforma-rt` (SPEC.md §3.2):
 * - Windows (WebView2): `http://paltaforma-rt.localhost`
 * - macOS (WKWebView) / Linux (WebKitGTK): `paltaforma-rt://localhost`
 */
export function resolveRuntimeBaseUrl(userAgent: string = navigator.userAgent): string {
  return /Windows/i.test(userAgent)
    ? "http://paltaforma-rt.localhost"
    : "paltaforma-rt://localhost";
}

export function createWorkerProxyManager(options: WorkerProxyOptions) {
  // Private closure state — NEVER attached to globalThis/window
  const tokenByWorker = new Map<WorkerLike, string>();
  const managedByModule = new Map<string, ManagedWorker>();
  let foregroundModuleId: string | null = null;
  let rpcSeq = 0;

  const heartbeatInterval = options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
  const heartbeatTimeout = options.heartbeatTimeoutMs ?? HEARTBEAT_TIMEOUT_MS;
  const unloadTimeout = options.unloadTimeoutMs ?? UNLOAD_TIMEOUT_MS;

  function nextId(prefix: string): string {
    rpcSeq += 1;
    return `${prefix}_${Date.now()}_${rpcSeq}`;
  }

  async function evictIfNeeded(targetModuleId: string): Promise<void> {
    if (managedByModule.has(targetModuleId)) return;
    while (managedByModule.size >= MAX_ACTIVE_WORKERS) {
      // Pick oldest non-foreground worker (or oldest overall if needed)
      let victim: ManagedWorker | null = null;
      for (const candidate of managedByModule.values()) {
        if (candidate.moduleId === foregroundModuleId && managedByModule.size > 1) {
          continue;
        }
        if (!victim || candidate.lastUsedAt < victim.lastUsedAt) {
          victim = candidate;
        }
      }
      if (!victim) break;
      await closeModule(victim.moduleId);
    }
  }

  function callWorkerRpc(entry: ManagedWorker, kind: string, payload?: unknown): Promise<any> {
    return new Promise((resolve, reject) => {
      const rpcId = nextId("rpc");
      entry.pendingRpc.set(rpcId, { resolve, reject });
      entry.worker.postMessage({ type: "host_rpc", rpc_id: rpcId, kind, payload });
    });
  }

  async function openModule(moduleId: string): Promise<void> {
    const existing = managedByModule.get(moduleId);
    if (existing) {
      existing.lastUsedAt = Date.now();
      foregroundModuleId = moduleId;
      return;
    }

    await evictIfNeeded(moduleId);
    const launch = await options.bridge.launchModule(moduleId);
    const worker = options.createWorker();

    const entry: ManagedWorker = {
      moduleId,
      launch,
      worker,
      lastUsedAt: Date.now(),
      lastPongAt: Date.now(),
      unresponsive: false,
      heartbeatTimer: null,
      pendingRpc: new Map(),
      activeCapabilityIds: new Set(),
    };

    tokenByWorker.set(worker, launch.instance_token);
    managedByModule.set(moduleId, entry);
    foregroundModuleId = moduleId;

    const markAlive = () => {
      entry.lastPongAt = Date.now();
      if (entry.unresponsive) {
        entry.unresponsive = false;
        options.onResponsive?.(moduleId);
      }
    };

    worker.addEventListener("message", (event: { data: any }) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;

      // Any message from the Worker proves its event loop is alive
      markAlive();

      if (msg.type === "pong") {
        return;
      }

      if (msg.type === "worker_rpc_result") {
        const waiter = entry.pendingRpc.get(msg.rpc_id);
        if (waiter) {
          entry.pendingRpc.delete(msg.rpc_id);
          if (msg.ok) waiter.resolve(msg.data);
          else waiter.reject(new Error(msg.error ?? "Error en el Worker Python."));
        }
        return;
      }

      if (msg.type === "runtime_asset_request") {
        const assetId = String(msg.asset_id ?? "");
        const assetPath = String(msg.path ?? "");
        options.bridge
          .readRuntimeAsset(assetPath)
          .then((bytes) => {
            worker.postMessage(
              { type: "runtime_asset_response", asset_id: assetId, ok: true, bytes },
              [bytes]
            );
          })
          .catch((err) => {
            worker.postMessage({
              type: "runtime_asset_response",
              asset_id: assetId,
              ok: false,
              error: err?.message ?? String(err),
            });
          });
        return;
      }

      if (msg.type === "capability_call") {
        // CRITICAL SECURITY INVARIANT (SPEC.md §2.1):
        // Lookup the authoritative token from the private closure Map;
        // completely ignore/overwrite any token/module_id/profile_id supplied by the Worker.
        const authoritativeToken = tokenByWorker.get(worker);
        const requestId = typeof msg.request_id === "string" ? msg.request_id : nextId("req");
        if (!authoritativeToken) {
          worker.postMessage({
            type: "capability_response",
            response: {
              request_id: requestId,
              ok: false,
              error: {
                code: "E_INVALID_PARAMS",
                message: "Instancia no registrada.",
                recoverable: false,
              },
            },
          });
          return;
        }

        const sanitizedRequest = {
          request_id: requestId,
          instance_token: authoritativeToken,
          capability: String(msg.capability ?? ""),
          method: String(msg.method ?? ""),
          params: msg.params ?? {},
        };

        entry.activeCapabilityIds.add(requestId);
        options.bridge
          .invokeCapability(sanitizedRequest)
          .then((response) => {
            entry.activeCapabilityIds.delete(requestId);
            worker.postMessage({ type: "capability_response", response });
          })
          .catch((err) => {
            entry.activeCapabilityIds.delete(requestId);
            worker.postMessage({
              type: "capability_response",
              response: {
                request_id: requestId,
                ok: false,
                error: {
                  code: "E_BACKEND_ERROR",
                  message: String(err),
                  recoverable: false,
                },
              },
            });
          });
      }
    });

    worker.addEventListener("error", (event: any) => {
      const reason = event?.message || "El Worker terminó de forma inesperada (posible OOM).";
      options.onWorkerCrash?.(moduleId, reason);
    });

    await callWorkerRpc(entry, "boot", {
      runtimeBaseUrl: options.runtimeBaseUrl,
      ephemeralPrefix: launch.ephemeral_prefix,
      entryFile: launch.entry,
      dependencies: launch.dependencies ?? [],
    });

    // Start heartbeat only AFTER Pyodide boot completes so initial WASM/wheel loading
    // does not trigger false unresponsive alerts (SPEC.md §9.1).
    entry.lastPongAt = Date.now();
    entry.heartbeatTimer = setInterval(() => {
      if (Date.now() - entry.lastPongAt > heartbeatTimeout && !entry.unresponsive) {
        entry.unresponsive = true;
        options.onUnresponsive?.(moduleId);
      }
      worker.postMessage({ type: "ping" });
    }, heartbeatInterval);
  }

  async function getUiSchema(moduleId: string): Promise<any> {
    const entry = managedByModule.get(moduleId);
    if (!entry) throw new Error(`Aplicación no abierta: ${moduleId}`);
    entry.lastUsedAt = Date.now();
    return callWorkerRpc(entry, "get_ui_schema");
  }

  async function runAction(moduleId: string, action: string, payload: unknown): Promise<any> {
    const entry = managedByModule.get(moduleId);
    if (!entry) throw new Error(`Aplicación no abierta: ${moduleId}`);
    entry.lastUsedAt = Date.now();
    return callWorkerRpc(entry, "run_action", { action, payload });
  }

  /**
   * Executes a host-owned capability directly on behalf of the active app (e.g. declarative file-picker pick_open / release).
   */
  async function invokeHostCapability(
    moduleId: string,
    capability: string,
    method: string,
    params: unknown
  ): Promise<CapabilityResponse> {
    const entry = managedByModule.get(moduleId);
    if (!entry) {
      return {
        request_id: nextId("host"),
        ok: false,
        error: { code: "E_NOT_FOUND", message: "Aplicación no abierta.", recoverable: false },
      };
    }
    const requestId = nextId("host");
    entry.activeCapabilityIds.add(requestId);
    try {
      return await options.bridge.invokeCapability({
        request_id: requestId,
        instance_token: entry.launch.instance_token,
        capability,
        method,
        params,
      });
    } finally {
      entry.activeCapabilityIds.delete(requestId);
    }
  }

  async function cancelActiveRequests(moduleId: string): Promise<void> {
    const entry = managedByModule.get(moduleId);
    if (!entry) return;
    const ids = [...entry.activeCapabilityIds];
    await Promise.all(ids.map((id) => options.bridge.cancelRequest(id)));
  }

  async function closeModule(moduleId: string): Promise<void> {
    const entry = managedByModule.get(moduleId);
    if (!entry) return;

    if (entry.heartbeatTimer) {
      clearInterval(entry.heartbeatTimer);
      entry.heartbeatTimer = null;
    }

    // Best-effort on_unload() with strict 2 s timeout (SPEC.md §2.1 & §9.1)
    try {
      await Promise.race([
        callWorkerRpc(entry, "on_unload"),
        new Promise((resolve) => setTimeout(resolve, unloadTimeout)),
      ]);
    } catch {
      // Ignore errors during shutdown
    }

    tokenByWorker.delete(entry.worker);
    managedByModule.delete(moduleId);
    if (foregroundModuleId === moduleId) {
      foregroundModuleId = null;
    }

    for (const waiter of entry.pendingRpc.values()) {
      waiter.reject(new Error("Instancia cerrada."));
    }
    entry.pendingRpc.clear();

    entry.worker.terminate();
    await options.bridge.unloadModule(entry.launch.instance_token);
  }

  function resetHeartbeat(moduleId: string): void {
    const entry = managedByModule.get(moduleId);
    if (entry) {
      entry.lastPongAt = Date.now();
      entry.unresponsive = false;
    }
  }

  function getActiveModuleIds(): string[] {
    return [...managedByModule.keys()];
  }

  return {
    openModule,
    closeModule,
    getUiSchema,
    runAction,
    invokeHostCapability,
    cancelActiveRequests,
    resetHeartbeat,
    getActiveModuleIds,
  };
}
