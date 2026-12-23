/// <reference lib="webworker" />
/**
 * Dedicated Web Worker running Pyodide (CPython WASM) and injected `host_sdk`.
 *
 * Security & cross-WebView notes:
 * - Never calls Tauri `invoke` directly (only `postMessage` to main-thread proxy).
 * - Never knows or transmits `instance_token` / `module_id` / `profile_id`.
 * - Fetches Pyodide, verified wheels, and `/inst/<ephemeral_prefix>/...` via the host
 *   `read_runtime_asset` IPC bridge (same containment rules as `paltaforma-rt://`), avoiding
 *   WebKitGTK cross-scheme Worker fetch limitations and `importScripts` DOMException.
 */

const HOST_SDK_PY = `
import json

class HostError(Exception):
    def __init__(self, code: str, message: str, recoverable: bool = False, details=None):
        super().__init__(f"[{code}] {message}")
        self.code = code
        self.message = message
        self.recoverable = recoverable
        self.details = details

async def _call(capability: str, method: str, params: dict):
    from js import __paltaforma_call
    raw = await __paltaforma_call(capability, method, json.dumps(params))
    resp = json.loads(raw)
    if not resp.get("ok"):
        err = resp.get("error") or {}
        raise HostError(
            err.get("code", "E_BACKEND_ERROR"),
            err.get("message", "Error del host."),
            bool(err.get("recoverable", False)),
            err.get("details"),
        )
    return resp.get("data")

class _SqliteAlias:
    def __init__(self, alias: str):
        self._alias = alias

    async def query(self, sql: str, args=None, max_rows=None):
        p = {"db": self._alias, "sql": sql, "args": list(args or [])}
        if max_rows is not None:
            p["max_rows"] = max_rows
        return await _call("native.sqlite", "query", p)

    async def execute(self, sql: str, args=None):
        return await _call("native.sqlite", "execute", {"db": self._alias, "sql": sql, "args": list(args or [])})

    async def transaction(self, statements: list):
        return await _call("native.sqlite", "transaction", {"db": self._alias, "statements": statements})

    async def migrate(self, target_version: int, migrations: list):
        return await _call("native.sqlite", "migrate", {"db": self._alias, "target_version": target_version, "migrations": migrations})

    async def export_file(self, format: str, table=None):
        p = {"db": self._alias, "format": format}
        if table is not None:
            p["table"] = table
        return await _call("native.sqlite", "export_file", p)

class _Reports:
    async def export_pdf(self, template: str, data: dict, suggested_name: str, options=None):
        p = {"template": template, "data": data, "suggested_name": suggested_name}
        if options is not None:
            p["options"] = options
        return await _call("native.typst", "export_pdf", p)

class _Net:
    async def request(self, method: str, url: str, headers=None, query=None, body=None, response_type="json", timeout_ms=None):
        p = {"method": method, "url": url, "response_type": response_type}
        if headers is not None: p["headers"] = headers
        if query is not None: p["query"] = query
        if body is not None: p["body"] = body
        if timeout_ms is not None: p["timeout_ms"] = timeout_ms
        return await _call("native.net", "request", p)

    async def get(self, url: str, **kwargs):
        return await self.request("GET", url, **kwargs)

    async def post(self, url: str, **kwargs):
        return await self.request("POST", url, **kwargs)

class _Files:
    async def pick_open(self, extensions=None, multiple=False, title=None, max_bytes=None):
        p = {"multiple": multiple}
        if extensions is not None: p["extensions"] = extensions
        if title is not None: p["title"] = title
        if max_bytes is not None: p["max_bytes"] = max_bytes
        return await _call("native.files", "pick_open", p)

    async def stat(self, file_handle: str):
        return await _call("native.files", "stat", {"file_handle": file_handle})

    async def read_text(self, file_handle: str, offset: int = 0, max_bytes=None, encoding="utf-8"):
        p = {"file_handle": file_handle, "offset": offset, "encoding": encoding}
        if max_bytes is not None: p["max_bytes"] = max_bytes
        return await _call("native.files", "read_text", p)

    async def release(self, file_handle: str):
        return await _call("native.files", "release", {"file_handle": file_handle})

class _Ui:
    async def progress(self, fraction: float, message: str):
        return await _call("native.host", "ui_progress", {"fraction": fraction, "message": message})

    async def notify(self, level: str, message: str):
        return await _call("native.host", "ui_notify", {"level": level, "message": message})

class _App:
    async def profile_name(self):
        return await _call("native.host", "app_profile_name", {})

    async def settings_get(self, key: str, default=None):
        res = await _call("native.host", "app_settings_get", {"key": key, "default": default})
        return res.get("value")

    async def settings_set(self, key: str, value):
        return await _call("native.host", "app_settings_set", {"key": key, "value": value})

def sqlite(alias: str) -> _SqliteAlias:
    return _SqliteAlias(alias)

reports = _Reports()
net = _Net()
files = _Files()
ui = _Ui()
app = _App()
`;

let pyodide: any = null;
let reqCounter = 0;
let assetCounter = 0;
const pendingCapabilities = new Map<string, (respJson: string) => void>();
const pendingAssets = new Map<
  string,
  { resolve: (bytes: ArrayBuffer) => void; reject: (err: Error) => void }
>();

(self as any).__paltaforma_call = (capability: string, method: string, paramsJson: string) => {
  return new Promise<string>((resolve) => {
    reqCounter += 1;
    const requestId = `wreq_${Date.now()}_${reqCounter}`;
    pendingCapabilities.set(requestId, resolve);
    self.postMessage({
      type: "capability_call",
      request_id: requestId,
      capability,
      method,
      params: JSON.parse(paramsJson),
    });
  });
};

function requestRuntimeAsset(assetPath: string): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    assetCounter += 1;
    const assetId = `asset_${Date.now()}_${assetCounter}`;
    pendingAssets.set(assetId, { resolve, reject });
    self.postMessage({
      type: "runtime_asset_request",
      asset_id: assetId,
      path: assetPath,
    });
  });
}

function guessContentType(path: string): string {
  if (path.endsWith(".wasm")) return "application/wasm";
  if (path.endsWith(".js") || path.endsWith(".mjs")) return "application/javascript; charset=utf-8";
  if (path.endsWith(".json")) return "application/json; charset=utf-8";
  if (path.endsWith(".zip") || path.endsWith(".whl")) return "application/zip";
  if (path.endsWith(".py")) return "text/x-python; charset=utf-8";
  return "application/octet-stream";
}

function installRuntimeFetchShim(runtimeBaseUrl: string) {
  const basePrefix = runtimeBaseUrl.replace(/\/+$/, "");
  const originalFetch = globalThis.fetch.bind(globalThis);

  // WebKitGTK can reject WebAssembly.instantiateStreaming on synthetic Response objects,
  // and pyodide.mjs swallows the rejection without falling back (causing a permanent hang).
  const origInstantiateStreaming = WebAssembly.instantiateStreaming?.bind(WebAssembly);
  if (origInstantiateStreaming) {
    WebAssembly.instantiateStreaming = async (source, importObject) => {
      const resp = await source;
      const fallbackClone = resp.clone();
      try {
        return await origInstantiateStreaming(Promise.resolve(resp), importObject);
      } catch {
        const buf = await fallbackClone.arrayBuffer();
        return await WebAssembly.instantiate(buf, importObject);
      }
    };
  }

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;

    // Intercept local runtimeBaseUrl OR Pyodide's default CDN URL if it resolves wheels there
    let relPath: string | null = null;
    if (urlStr.startsWith(basePrefix + "/")) {
      relPath = urlStr.slice(basePrefix.length); // starts with '/'
    } else {
      const cdnMatch = urlStr.match(/^https:\/\/cdn\.jsdelivr\.net\/pyodide\/v[^/]+\/full\/(.+)$/);
      if (cdnMatch) {
        relPath = `/pyodide/${cdnMatch[1]}`;
      }
    }

    if (relPath !== null) {
      try {
        const bytes = await requestRuntimeAsset(relPath);
        return new Response(bytes, {
          status: 200,
          headers: { "Content-Type": guessContentType(relPath) },
        });
      } catch (err: any) {
        return new Response(err?.message ?? "Not Found", { status: 404 });
      }
    }

    // Block all external network fetches from the Worker (SPEC.md §3.2)
    if (/^https?:\/\//i.test(urlStr) && !urlStr.startsWith(self.location.origin)) {
      throw new TypeError("Red directa bloqueada en Worker: usá host.net.");
    }
    return originalFetch(input, init);
  };
}

async function importRuntimeModuleFromBytes(assetPath: string): Promise<any> {
  const bytes = await requestRuntimeAsset(assetPath);
  const blob = new Blob([bytes], { type: "application/javascript" });
  const blobUrl = URL.createObjectURL(blob);
  try {
    return await import(/* @vite-ignore */ blobUrl);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

async function bootModule(payload: {
  runtimeBaseUrl: string;
  ephemeralPrefix: string;
  entryFile: string;
  dependencies?: string[];
}) {
  installRuntimeFetchShim(payload.runtimeBaseUrl);

  // Pre-load pyodide.asm.js first so `globalThis._createPyodideModule` is defined
  // before `loadPyodide()`, bypassing `importScripts` inside ES Module Workers on WebKitGTK.
  if (typeof (globalThis as any)._createPyodideModule !== "function") {
    await importRuntimeModuleFromBytes("/pyodide/pyodide.asm.js");
  }
  const mod = await importRuntimeModuleFromBytes("/pyodide/pyodide.mjs");

  const indexURL = `${payload.runtimeBaseUrl.replace(/\/+$/, "")}/pyodide/`;
  pyodide = await mod.loadPyodide({
    indexURL,
    lockFileURL: `${indexURL}pyodide-lock.json`,
  });

  // Load declared module dependencies from local wheels_cache (offline)
  const deps = payload.dependencies ?? [];
  if (deps.length > 0) {
    await pyodide.loadPackage(deps);
  }

  // Register injected `host` module
  pyodide.FS.writeFile("/host.py", HOST_SDK_PY);

  // Fetch module entry code from session-isolated prefix
  const entryBytes = await requestRuntimeAsset(
    `/inst/${payload.ephemeralPrefix}/${payload.entryFile}`
  );
  const source = new TextDecoder("utf-8").decode(entryBytes);
  pyodide.FS.writeFile("/app_main.py", source);

  await pyodide.runPythonAsync(`
import sys
if "/" not in sys.path:
    sys.path.insert(0, "/")
import app_main
if hasattr(app_main, "init"):
    await app_main.init()
`);
  return { booted: true };
}

self.addEventListener("message", async (event: MessageEvent) => {
  const msg = event.data;
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "ping") {
    self.postMessage({ type: "pong" });
    return;
  }

  if (msg.type === "runtime_asset_response") {
    const waiter = pendingAssets.get(msg.asset_id);
    if (waiter) {
      pendingAssets.delete(msg.asset_id);
      if (msg.ok) waiter.resolve(msg.bytes);
      else waiter.reject(new Error(msg.error ?? "No se pudo leer recurso del runtime."));
    }
    return;
  }

  if (msg.type === "capability_response") {
    const resp = msg.response;
    const resolver = pendingCapabilities.get(resp.request_id);
    if (resolver) {
      pendingCapabilities.delete(resp.request_id);
      resolver(JSON.stringify(resp));
    }
    return;
  }

  if (msg.type === "host_rpc") {
    const { rpc_id, kind, payload } = msg;
    try {
      let result: unknown = null;
      if (kind === "boot") {
        result = await bootModule(payload);
      } else if (kind === "get_ui_schema") {
        const raw = await pyodide.runPythonAsync(`
import json, app_main
json.dumps(await app_main.get_ui_schema()) if hasattr(app_main, "get_ui_schema") else json.dumps({"views": []})
`);
        result = JSON.parse(raw);
      } else if (kind === "run_action") {
        pyodide.globals.set("__palta_action", payload.action);
        pyodide.globals.set("__palta_payload_json", JSON.stringify(payload.payload ?? {}));
        const raw = await pyodide.runPythonAsync(`
import json, app_main
res = await app_main.run_action(__palta_action, json.loads(__palta_payload_json))
json.dumps(res)
`);
        result = JSON.parse(raw);
      } else if (kind === "on_unload") {
        if (pyodide) {
          await pyodide.runPythonAsync(`
import app_main
if hasattr(app_main, "on_unload"):
    await app_main.on_unload()
`);
        }
        result = { unloaded: true };
      } else {
        throw new Error(`RPC desconocido: ${kind}`);
      }
      self.postMessage({ type: "worker_rpc_result", rpc_id, ok: true, data: result });
    } catch (err: any) {
      self.postMessage({
        type: "worker_rpc_result",
        rpc_id,
        ok: false,
        error: err?.message ?? String(err),
      });
    }
  }
});
