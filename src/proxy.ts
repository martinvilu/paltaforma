/**
 * Main-thread IPC Proxy & Worker Lifecycle Manager (TCB — SPEC.md §2.1, §3.4 & §9.1).
 *
 * Security invariants:
 * 1. `instance_token` lives strictly inside a private closure `Map` (never exposed on `window`).
 * 2. Any `instance_token`, `module_id`, or `profile_id` sent by a Worker is stripped and overwritten.
 * 3. Active Workers are keyed by `(moduleId, profileId)` (supporting concurrent profiles),
 *    capped at `maxWarmWorkers` (default 3 in Phase 2), with a 2 s `on_unload` timeout.
 * 4. Idle background Workers auto-suspend after `idleSuspendMs` (skipping busy Workers with
 *    in-flight RPC/capability calls).
 * 5. Heartbeat pings run every 5 s; 15 s without pong raises a recovery callback (with Safe Mode).
 */

export interface LaunchInfo {
  instance_token: string;
  ephemeral_prefix: string;
  module_id: string;
  profile_id: string;
  profile_label?: string;
  safe_mode?: boolean;
  tainted?: boolean;
  version: string;
  entry: string;
  ui_mode?: string;
  iframe_entry?: string | null;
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
  addEventListener(
    type: "message" | "error",
    listener: (event: { data?: unknown; message?: string }) => void
  ): void;
  removeEventListener(
    type: "message" | "error",
    listener: (event: { data?: unknown; message?: string }) => void
  ): void;
}

export interface HostBridge {
  invokeCapability(request: {
    request_id: string;
    instance_token: string;
    capability: string;
    method: string;
    params: unknown;
  }): Promise<CapabilityResponse>;
  invokeCapabilityBinary?(frame: Uint8Array): Promise<ArrayBuffer>;
  readRuntimeAsset(path: string): Promise<ArrayBuffer>;
  cancelRequest(requestId: string): Promise<boolean>;
  launchModule(moduleId: string, profileId?: string, safeMode?: boolean): Promise<LaunchInfo>;
  unloadModule(instanceToken: string): Promise<void>;
  setInstanceTainted?(instanceToken: string, tainted: boolean): Promise<void>;
  handleFileDrop?(instanceToken: string, filePaths: string[]): Promise<unknown[]>;
  handleFileDropDetailed?(
    instanceToken: string,
    filePaths: string[]
  ): Promise<{ accepted: unknown[]; rejected: Array<{ name: string; reason: string }> }>;
}

export interface WorkerProxyOptions {
  bridge: HostBridge;
  createWorker: () => WorkerLike;
  runtimeBaseUrl: string;
  onUnresponsive?: (moduleId: string, profileId: string) => void;
  /** Fase 9 #441: Progressive watchdog warning at 10s before 15s recovery banner */
  onSlowOperation?: (moduleId: string, profileId: string, elapsedMs: number) => void;
  onResponsive?: (moduleId: string, profileId: string) => void;
  onWorkerCrash?: (moduleId: string, profileId: string, reason: string) => void;
  onSuspended?: (moduleId: string, profileId: string) => void;
  onApproveUserHost?: (moduleId: string, host: string) => Promise<boolean>;
  onExchangeLinkRequest?: (
    moduleId: string,
    profileId: string,
    schema: string,
    reason?: string | null
  ) => Promise<{ linked: boolean; link_id?: string }>;
  onPythonConsole?: (
    moduleId: string,
    profileId: string,
    stream: "stdout" | "stderr",
    text: string
  ) => void;
  onActionTiming?: (
    moduleId: string,
    profileId: string,
    action: string,
    elapsedMs: number
  ) => void;
  /** Fase 6 #291: Boot profiling telemetry (cold/warm, wheels load, module import, .pyc hit) */
  onBootTelemetry?: (
    moduleId: string,
    profileId: string,
    telemetry: {
      cold_boot: boolean;
      wheels_load_ms: number;
      module_import_ms: number;
      total_ms: number;
      pyc_cache_hit: boolean;
      wheels_count: number;
    }
  ) => void;
  /** Fase 6 #292: Optional host-side `.pyc` bytecode cache per module + source hash */
  getPycCache?: (moduleId: string, sourceSha256: string) => Promise<string | null>;
  savePycCache?: (moduleId: string, sourceSha256: string, bytecodeB64: string) => Promise<void>;
  heartbeatIntervalMs?: number;
  heartbeatSlowMs?: number;
  heartbeatTimeoutMs?: number;
  unloadTimeoutMs?: number;
  maxWarmWorkers?: number;
  idleSuspendMs?: number;
  idleSweepIntervalMs?: number;
}

interface ManagedWorker {
  key: string;
  moduleId: string;
  profileId: string;
  safeMode: boolean;
  launch: LaunchInfo;
  worker: WorkerLike;
  lastUsedAt: number;
  lastPongAt: number;
  slowNotified: boolean;
  unresponsive: boolean;
  heartbeatTimer: ReturnType<typeof setInterval> | null;
  pendingRpc: Map<string, { resolve: (val: unknown) => void; reject: (err: Error) => void }>;
  activeCapabilityIds: Set<string>;
}

export const MAX_ACTIVE_WORKERS = 3; // Phase 2: 1 foreground + up to 2 warm background
export const HEARTBEAT_INTERVAL_MS = 5_000;
export const HEARTBEAT_SLOW_MS = 10_000;
export const HEARTBEAT_TIMEOUT_MS = 15_000;

export interface CapabilityProfileStat {
  capability: string;
  method: string;
  calls: number;
  errors: number;
  total_ms: number;
  max_ms: number;
}
export const UNLOAD_TIMEOUT_MS = 2_000;
export const DEFAULT_IDLE_SUSPEND_MS = 15 * 60 * 1000;

export function instanceKey(moduleId: string, profileId: string = "default"): string {
  return `${moduleId}::${profileId}`;
}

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

export function packBinaryFrame(header: Record<string, unknown>, payload?: Uint8Array): Uint8Array {
  const hdrBytes = new TextEncoder().encode(JSON.stringify(header));
  const dataLen = payload ? payload.byteLength : 0;
  const out = new Uint8Array(4 + hdrBytes.byteLength + dataLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, hdrBytes.byteLength, true);
  out.set(hdrBytes, 4);
  if (payload && dataLen > 0) {
    out.set(payload, 4 + hdrBytes.byteLength);
  }
  return out;
}

export function unpackBinaryFrame(buf: ArrayBuffer | Uint8Array): {
  header: Record<string, unknown>;
  payload: Uint8Array;
} {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (bytes.byteLength < 4) {
    throw new Error("Trama binaria IPC inválida.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const hdrLen = view.getUint32(0, true);
  const hdrText = new TextDecoder("utf-8").decode(bytes.subarray(4, 4 + hdrLen));
  const header = JSON.parse(hdrText);
  const payload = bytes.slice(4 + hdrLen);
  return { header, payload };
}

export function createWorkerProxyManager(options: WorkerProxyOptions) {
  // Private closure state — NEVER attached to globalThis/window
  const tokenByWorker = new Map<WorkerLike, string>();
  const managedByKey = new Map<string, ManagedWorker>();
  let foregroundKey: string | null = null;
  let rpcSeq = 0;

  const heartbeatInterval = options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
  const heartbeatSlowMs = options.heartbeatSlowMs ?? HEARTBEAT_SLOW_MS;
  const heartbeatTimeout = options.heartbeatTimeoutMs ?? HEARTBEAT_TIMEOUT_MS;
  // Fase 9 #447: Per-capability IPC profiler stats (count, errors, latency)
  const capProfile = new Map<string, CapabilityProfileStat>();
  const recordCapTiming = (
    capability: string,
    method: string,
    elapsedMs: number,
    ok: boolean
  ) => {
    const k = `${capability}::${method}`;
    let st = capProfile.get(k);
    if (!st) {
      st = { capability, method, calls: 0, errors: 0, total_ms: 0, max_ms: 0 };
      capProfile.set(k, st);
    }
    st.calls += 1;
    if (!ok) st.errors += 1;
    st.total_ms += elapsedMs;
    if (elapsedMs > st.max_ms) st.max_ms = elapsedMs;
  };
  const unloadTimeout = options.unloadTimeoutMs ?? UNLOAD_TIMEOUT_MS;
  let maxWorkers = Math.max(1, options.maxWarmWorkers ?? MAX_ACTIVE_WORKERS);
  let idleSuspendMs = options.idleSuspendMs ?? DEFAULT_IDLE_SUSPEND_MS;
  let prewarmedWorker: WorkerLike | null = null;

  let idleSweepTimer: ReturnType<typeof setInterval> | null = null;
  function restartIdleSweepTimer(): void {
    if (idleSweepTimer) {
      clearInterval(idleSweepTimer);
      idleSweepTimer = null;
    }
    if (idleSuspendMs > 0) {
      const sweepInterval =
        options.idleSweepIntervalMs ?? Math.min(30_000, Math.max(50, idleSuspendMs / 2));
      idleSweepTimer = setInterval(() => {
        void sweepIdleWorkers();
      }, sweepInterval);
    }
  }
  restartIdleSweepTimer();

  function prewarmIdleWorker(): void {
    if (prewarmedWorker) return;
    try {
      prewarmedWorker = options.createWorker();
    } catch {
      prewarmedWorker = null;
    }
  }

  function updateConfig(cfg: { idleSuspendMs?: number; maxWarmWorkers?: number }): void {
    if (typeof cfg.maxWarmWorkers === "number" && Number.isFinite(cfg.maxWarmWorkers)) {
      maxWorkers = Math.max(1, Math.min(6, Math.round(cfg.maxWarmWorkers)));
    }
    if (typeof cfg.idleSuspendMs === "number" && Number.isFinite(cfg.idleSuspendMs)) {
      idleSuspendMs = Math.max(0, cfg.idleSuspendMs);
      restartIdleSweepTimer();
    }
  }

  function nextId(prefix: string): string {
    rpcSeq += 1;
    return `${prefix}_${Date.now()}_${rpcSeq}`;
  }

  async function sweepIdleWorkers(): Promise<void> {
    const now = Date.now();
    const victims: ManagedWorker[] = [];
    for (const entry of managedByKey.values()) {
      if (entry.key === foregroundKey) continue;
      if (entry.activeCapabilityIds.size > 0 || entry.pendingRpc.size > 0) continue;
      if (now - entry.lastUsedAt >= idleSuspendMs) {
        victims.push(entry);
      }
    }
    for (const v of victims) {
      await closeModule(v.moduleId, v.profileId);
      options.onSuspended?.(v.moduleId, v.profileId);
    }
  }

  async function evictIfNeeded(targetKey: string): Promise<void> {
    if (managedByKey.has(targetKey)) return;
    while (managedByKey.size >= maxWorkers) {
      let victim: ManagedWorker | null = null;
      for (const candidate of managedByKey.values()) {
        if (candidate.key === foregroundKey && managedByKey.size > 1) {
          continue;
        }
        if (!victim || candidate.lastUsedAt < victim.lastUsedAt) {
          victim = candidate;
        }
      }
      if (!victim) break;
      await closeModule(victim.moduleId, victim.profileId);
    }
  }

  function callWorkerRpc<T = unknown>(
    entry: ManagedWorker,
    kind: string,
    payload?: unknown
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const rpcId = nextId("rpc");
      entry.pendingRpc.set(rpcId, {
        resolve: (val: unknown) => resolve(val as T),
        reject,
      });
      entry.worker.postMessage({ type: "host_rpc", rpc_id: rpcId, kind, payload });
    });
  }

  async function openModule(
    moduleId: string,
    profileId: string = "default",
    safeMode: boolean = false
  ): Promise<void> {
    const key = instanceKey(moduleId, profileId);
    const existing = managedByKey.get(key);
    if (existing) {
      if (existing.safeMode === safeMode) {
        existing.lastUsedAt = Date.now();
        foregroundKey = key;
        return;
      }
      await closeModule(moduleId, profileId);
    }

    await evictIfNeeded(key);
    const launch = await options.bridge.launchModule(moduleId, profileId, safeMode);
    const worker = prewarmedWorker ?? options.createWorker();
    prewarmedWorker = null;

    const entry: ManagedWorker = {
      key,
      moduleId,
      profileId,
      safeMode,
      launch,
      worker,
      lastUsedAt: Date.now(),
      lastPongAt: Date.now(),
      slowNotified: false,
      unresponsive: false,
      heartbeatTimer: null,
      pendingRpc: new Map(),
      activeCapabilityIds: new Set(),
    };

    tokenByWorker.set(worker, launch.instance_token);
    managedByKey.set(key, entry);
    foregroundKey = key;

    const markAlive = () => {
      entry.lastPongAt = Date.now();
      if (entry.unresponsive || entry.slowNotified) {
        entry.unresponsive = false;
        entry.slowNotified = false;
        options.onResponsive?.(moduleId, profileId);
      }
    };

    worker.addEventListener("message", (event: { data?: unknown }) => {
      const msg = event.data as Record<string, unknown> | null | undefined;
      if (!msg || typeof msg !== "object") return;

      markAlive();

      if (msg.type === "pong") {
        return;
      }

      if (msg.type === "python_console") {
        const stream = msg.stream === "stderr" ? "stderr" : "stdout";
        options.onPythonConsole?.(moduleId, profileId, stream, String(msg.text ?? ""));
        return;
      }

      if (msg.type === "worker_rpc_result") {
        const rpcId = typeof msg.rpc_id === "string" ? msg.rpc_id : "";
        const waiter = entry.pendingRpc.get(rpcId);
        if (waiter) {
          entry.pendingRpc.delete(rpcId);
          if (msg.ok) waiter.resolve(msg.data);
          else
            waiter.reject(
              new Error(typeof msg.error === "string" ? msg.error : "Error en el Worker Python.")
            );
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

      if (msg.type === "capability_call_binary") {
        const authoritativeToken = tokenByWorker.get(worker);
        const requestId = typeof msg.request_id === "string" ? msg.request_id : nextId("breq");
        if (!authoritativeToken || !options.bridge.invokeCapabilityBinary) {
          worker.postMessage({
            type: "capability_binary_response",
            request_id: requestId,
            ok: false,
            error: "Canal binario IPC no disponible.",
          });
          return;
        }
        const rawPayload =
          msg.payload instanceof ArrayBuffer
            ? new Uint8Array(msg.payload)
            : msg.payload instanceof Uint8Array
              ? msg.payload
              : undefined;

        const frame = packBinaryFrame(
          {
            instance_token: authoritativeToken,
            capability: String(msg.capability ?? ""),
            method: String(msg.method ?? ""),
            params: msg.params ?? {},
          },
          rawPayload
        );
        entry.activeCapabilityIds.add(requestId);
        options.bridge
          .invokeCapabilityBinary(frame)
          .then((respBuf) => {
            entry.activeCapabilityIds.delete(requestId);
            const { header, payload } = unpackBinaryFrame(respBuf);
            const transferBuf = payload.buffer.slice(
              payload.byteOffset,
              payload.byteOffset + payload.byteLength
            );
            worker.postMessage(
              {
                type: "capability_binary_response",
                request_id: requestId,
                ok: true,
                header,
                payload: transferBuf,
              },
              [transferBuf]
            );
          })
          .catch((err) => {
            entry.activeCapabilityIds.delete(requestId);
            worker.postMessage({
              type: "capability_binary_response",
              request_id: requestId,
              ok: false,
              error: err?.message ?? String(err),
            });
          });
        return;
      }

      if (msg.type === "capability_call") {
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
        const capT0 = Date.now();
        options.bridge
          .invokeCapability(sanitizedRequest)
          .then(async (response) => {
            recordCapTiming(
              sanitizedRequest.capability,
              sanitizedRequest.method,
              Math.max(0, Date.now() - capT0),
              Boolean(response.ok)
            );
            // QoL #71: Interactive allow_user_urls approval & seamless retry
            const errDetails = response.error?.details as Record<string, unknown> | undefined;
            if (
              !response.ok &&
              response.error?.code === "E_HOST_NOT_ALLOWED" &&
              errDetails?.requires_prompt === true &&
              typeof errDetails.host === "string" &&
              options.onApproveUserHost
            ) {
              const approved = await options.onApproveUserHost(moduleId, errDetails.host);
              if (approved) {
                const retryResp = await options.bridge.invokeCapability({
                  ...sanitizedRequest,
                  request_id: nextId("req"),
                });
                entry.activeCapabilityIds.delete(requestId);
                worker.postMessage({
                  type: "capability_response",
                  response: { ...retryResp, request_id: requestId },
                });
                return;
              }
            }
            // Fase 4 (SPEC.md §12.5): Interactive Powerbox modal for `native.exchange::request_link`
            const okData = response.data as Record<string, unknown> | undefined;
            if (
              response.ok &&
              sanitizedRequest.capability === "native.exchange" &&
              sanitizedRequest.method === "request_link" &&
              okData?.requires_powerbox === true &&
              typeof okData.schema === "string"
            ) {
              const reason = typeof okData.reason === "string" ? okData.reason : null;
              let linkOutcome: { linked: boolean; link_id?: string } = { linked: false };
              if (options.onExchangeLinkRequest) {
                try {
                  const res = await options.onExchangeLinkRequest(
                    moduleId,
                    profileId,
                    okData.schema,
                    reason
                  );
                  linkOutcome = res.linked && res.link_id
                    ? { linked: true, link_id: res.link_id }
                    : { linked: false };
                } catch {
                  linkOutcome = { linked: false };
                }
              }
              entry.activeCapabilityIds.delete(requestId);
              worker.postMessage({
                type: "capability_response",
                response: {
                  request_id: requestId,
                  ok: true,
                  data: linkOutcome,
                },
              });
              return;
            }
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

    worker.addEventListener("error", (event: { message?: string }) => {
      const reason = event?.message || "El Worker terminó de forma inesperada (posible OOM).";
      options.onWorkerCrash?.(moduleId, profileId, reason);
    });

    // Fase 6 #292: Compute entry source hash and consult host .pyc bytecode cache if configured
    let entrySha256: string | null = null;
    let cachedBytecodeB64: string | null = null;
    if (options.getPycCache && globalThis.crypto?.subtle) {
      try {
        const rawBytes = await options.bridge.readRuntimeAsset(
          `/inst/${launch.ephemeral_prefix}/${launch.entry}`
        );
        const copy = new Uint8Array(rawBytes);
        const digest = await globalThis.crypto.subtle.digest("SHA-256", copy);
        entrySha256 = Array.from(new Uint8Array(digest))
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
        cachedBytecodeB64 = await options.getPycCache(moduleId, entrySha256);
      } catch {
        // non-fatal cache lookup failure
      }
    }

    interface BootRpcResponse {
      booted?: boolean;
      pyc_cache_hit?: boolean;
      generated_bytecode_b64?: string | null;
      telemetry?: {
        cold_boot: boolean;
        wheels_load_ms: number;
        module_import_ms: number;
        total_ms: number;
        pyc_cache_hit: boolean;
        wheels_count: number;
      };
    }

    const bootRes = await callWorkerRpc<BootRpcResponse>(entry, "boot", {
      runtimeBaseUrl: options.runtimeBaseUrl,
      ephemeralPrefix: launch.ephemeral_prefix,
      entryFile: launch.entry,
      dependencies: launch.dependencies ?? [],
      cachedBytecodeB64,
    });

    if (bootRes?.telemetry) {
      options.onBootTelemetry?.(moduleId, profileId, bootRes.telemetry);
    }
    if (
      entrySha256 &&
      !bootRes?.pyc_cache_hit &&
      typeof bootRes?.generated_bytecode_b64 === "string" &&
      options.savePycCache
    ) {
      void options
        .savePycCache(moduleId, entrySha256, bootRes.generated_bytecode_b64)
        .catch(() => {});
    }

    entry.lastPongAt = Date.now();
    entry.heartbeatTimer = setInterval(() => {
      const elapsed = Date.now() - entry.lastPongAt;
      if (elapsed > heartbeatTimeout && !entry.unresponsive) {
        entry.unresponsive = true;
        entry.slowNotified = true;
        options.onUnresponsive?.(moduleId, profileId);
      } else if (elapsed > heartbeatSlowMs && !entry.slowNotified && !entry.unresponsive) {
        entry.slowNotified = true;
        options.onSlowOperation?.(moduleId, profileId, elapsed);
      }
      worker.postMessage({ type: "ping" });
    }, heartbeatInterval);
  }

  function resolveEntry(moduleId: string, profileId: string = "default"): ManagedWorker {
    const entry = managedByKey.get(instanceKey(moduleId, profileId));
    if (!entry) throw new Error(`Aplicación no abierta: ${moduleId} (${profileId})`);
    entry.lastUsedAt = Date.now();
    return entry;
  }

  async function getUiSchema<T = Record<string, unknown>>(
    moduleId: string,
    profileId: string = "default"
  ): Promise<T> {
    const entry = resolveEntry(moduleId, profileId);
    return callWorkerRpc<T>(entry, "get_ui_schema");
  }

  async function runAction<T = Record<string, unknown>>(
    moduleId: string,
    action: string,
    payload: unknown,
    profileId: string = "default"
  ): Promise<T> {
    const entry = resolveEntry(moduleId, profileId);
    const t0 = Date.now();
    try {
      return await callWorkerRpc<T>(entry, "run_action", { action, payload });
    } finally {
      // Fase 2 #99: Record action duration in milliseconds
      options.onActionTiming?.(moduleId, profileId, action, Math.max(0, Date.now() - t0));
    }
  }

  async function setInstanceTainted(
    moduleId: string,
    tainted: boolean,
    profileId: string = "default"
  ): Promise<void> {
    const entry = resolveEntry(moduleId, profileId);
    if (options.bridge.setInstanceTainted) {
      await options.bridge.setInstanceTainted(entry.launch.instance_token, tainted);
      entry.launch.tainted = tainted;
    }
  }

  async function readModuleAssetText(
    moduleId: string,
    relPath: string,
    profileId: string = "default"
  ): Promise<string> {
    const entry = resolveEntry(moduleId, profileId);
    const bytes = await options.bridge.readRuntimeAsset(
      `/inst/${entry.launch.ephemeral_prefix}/${relPath.replace(/^\/+/, "")}`
    );
    return new TextDecoder("utf-8").decode(bytes);
  }

  function getInstanceMeta(
    moduleId: string,
    profileId: string = "default"
  ): { ui_mode: string; iframe_entry: string | null; tainted: boolean } | null {
    const entry = managedByKey.get(instanceKey(moduleId, profileId));
    if (!entry) return null;
    return {
      ui_mode: entry.launch.ui_mode ?? "declarative",
      iframe_entry: entry.launch.iframe_entry ?? null,
      tainted: Boolean(entry.launch.tainted),
    };
  }

  async function handleFileDrop<T = unknown>(
    moduleId: string,
    filePaths: string[],
    profileId: string = "default"
  ): Promise<T> {
    const entry = resolveEntry(moduleId, profileId);
    if (!options.bridge.handleFileDrop) {
      throw new Error("Drag & Drop no disponible en este entorno.");
    }
    const files = await options.bridge.handleFileDrop(entry.launch.instance_token, filePaths);
    return callWorkerRpc<T>(entry, "on_open_file", { files });
  }

  async function handleFileDropDetailed(
    moduleId: string,
    filePaths: string[],
    profileId: string = "default",
    skipWorkerDispatch: boolean = false
  ): Promise<{
    accepted: unknown[];
    rejected: Array<{ name: string; reason: string }>;
    actionResult?: unknown;
  }> {
    const entry = resolveEntry(moduleId, profileId);
    if (options.bridge.handleFileDropDetailed) {
      const res = await options.bridge.handleFileDropDetailed(
        entry.launch.instance_token,
        filePaths
      );
      let actionResult: unknown = undefined;
      if (!skipWorkerDispatch && res.accepted.length > 0) {
        actionResult = await callWorkerRpc(entry, "on_open_file", { files: res.accepted });
      }
      return { ...res, actionResult };
    }
    const accepted = await registerDroppedFilesOnly(moduleId, filePaths, profileId);
    const actionResult =
      !skipWorkerDispatch && accepted.length > 0
        ? await callWorkerRpc(entry, "on_open_file", { files: accepted })
        : undefined;
    return { accepted, rejected: [], actionResult };
  }

  /**
   * Fase 1 #34: Registers OS-dropped files in the broker for an active instance
   * without invoking `on_open_file`, so a targeted `file-picker` control receives
   * the handles directly while keeping `instance_token` private inside the proxy.
   */
  async function registerDroppedFilesOnly(
    moduleId: string,
    filePaths: string[],
    profileId: string = "default"
  ): Promise<unknown[]> {
    const entry = resolveEntry(moduleId, profileId);
    if (!options.bridge.handleFileDrop) {
      throw new Error("Drag & Drop no disponible en este entorno.");
    }
    return options.bridge.handleFileDrop(entry.launch.instance_token, filePaths);
  }

  async function invokeHostCapability(
    moduleId: string,
    capability: string,
    method: string,
    params: unknown,
    profileId: string = "default"
  ): Promise<CapabilityResponse> {
    const entry = managedByKey.get(instanceKey(moduleId, profileId));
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

  async function runPrefetch<T = Record<string, unknown>>(
    moduleId: string,
    profileId: string = "default"
  ): Promise<T> {
    const entry = managedByKey.get(instanceKey(moduleId, profileId));
    if (!entry) throw new Error("Aplicación no abierta.");
    entry.lastUsedAt = Date.now();
    return callWorkerRpc<T>(entry, "on_prefetch");
  }

  async function cancelActiveRequests(
    moduleId: string,
    profileId: string = "default"
  ): Promise<void> {
    const entry = managedByKey.get(instanceKey(moduleId, profileId));
    if (!entry) return;
    const ids = [...entry.activeCapabilityIds];
    await Promise.all(ids.map((id) => options.bridge.cancelRequest(id)));
  }

  async function closeModule(moduleId: string, profileId: string = "default"): Promise<void> {
    const key = instanceKey(moduleId, profileId);
    const entry = managedByKey.get(key);
    if (!entry) return;

    if (entry.heartbeatTimer) {
      clearInterval(entry.heartbeatTimer);
      entry.heartbeatTimer = null;
    }

    try {
      await Promise.race([
        callWorkerRpc(entry, "on_unload"),
        new Promise((resolve) => setTimeout(resolve, unloadTimeout)),
      ]);
    } catch {
      // Ignore errors during shutdown
    }

    tokenByWorker.delete(entry.worker);
    managedByKey.delete(key);
    if (foregroundKey === key) {
      foregroundKey = null;
    }

    for (const waiter of entry.pendingRpc.values()) {
      waiter.reject(new Error("Instancia cerrada."));
    }
    entry.pendingRpc.clear();

    entry.worker.terminate();
    await options.bridge.unloadModule(entry.launch.instance_token);
  }

  async function closeAllProfilesOf(moduleId: string): Promise<void> {
    const matching = [...managedByKey.values()].filter((e) => e.moduleId === moduleId);
    for (const e of matching) {
      await closeModule(e.moduleId, e.profileId);
    }
  }

  function resetHeartbeat(moduleId: string, profileId: string = "default"): void {
    const entry = managedByKey.get(instanceKey(moduleId, profileId));
    if (entry) {
      entry.lastPongAt = Date.now();
      entry.unresponsive = false;
    }
  }

  function getActiveModuleIds(): string[] {
    return [...new Set([...managedByKey.values()].map((e) => e.moduleId))];
  }

  function getActiveInstances(): Array<{
    moduleId: string;
    profileId: string;
    safeMode: boolean;
  }> {
    return [...managedByKey.values()].map((e) => ({
      moduleId: e.moduleId,
      profileId: e.profileId,
      safeMode: e.safeMode,
    }));
  }

  function getDetailedInstances(): Array<{
    moduleId: string;
    profileId: string;
    safeMode: boolean;
    lastUsedAt: number;
    busy: boolean;
    isForeground: boolean;
  }> {
    return [...managedByKey.values()].map((e) => ({
      moduleId: e.moduleId,
      profileId: e.profileId,
      safeMode: e.safeMode,
      lastUsedAt: e.lastUsedAt,
      busy: e.activeCapabilityIds.size > 0 || e.pendingRpc.size > 0,
      isForeground: e.key === foregroundKey,
    }));
  }

  function dispose(): void {
    if (idleSweepTimer) {
      clearInterval(idleSweepTimer);
      idleSweepTimer = null;
    }
    if (prewarmedWorker) {
      prewarmedWorker.terminate();
      prewarmedWorker = null;
    }
  }

  function getCapabilityProfile(): CapabilityProfileStat[] {
    return Array.from(capProfile.values()).sort((a, b) => b.total_ms - a.total_ms);
  }

  function resetCapabilityProfile(): void {
    capProfile.clear();
  }

  return {
    openModule,
    closeModule,
    closeAllProfilesOf,
    getUiSchema,
    runAction,
    runPrefetch,
    setInstanceTainted,
    readModuleAssetText,
    getInstanceMeta,
    handleFileDrop,
    handleFileDropDetailed,
    registerDroppedFilesOnly,
    invokeHostCapability,
    cancelActiveRequests,
    resetHeartbeat,
    getActiveModuleIds,
    getActiveInstances,
    getDetailedInstances,
    getCapabilityProfile,
    resetCapabilityProfile,
    updateConfig,
    prewarmIdleWorker,
    sweepIdleWorkers,
    dispose,
  };
}
