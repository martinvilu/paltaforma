/// <reference lib="webworker" />
/**
 * Dedicated Web Worker running Pyodide (CPython WASM) and injected `host_sdk` (Phase 2).
 *
 * Security & cross-WebView notes:
 * - Never calls Tauri `invoke` directly (only `postMessage` to main-thread proxy).
 * - Never knows or transmits `instance_token` / `module_id` / `profile_id`.
 * - Fetches Pyodide, verified wheels, and `/inst/<ephemeral_prefix>/...` via the host
 *   `read_runtime_asset` IPC bridge (same containment rules as `paltaforma-rt://`).
 * - Streams raw bytes for `host.files.read_bytes` / `write_bytes` over the native binary IPC channel.
 */

const HOST_SDK_PY = `
import base64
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

async def _call_binary(capability: str, method: str, params: dict, payload=None):
    from js import __paltaforma_call_binary, Uint8Array
    js_payload = Uint8Array.new(payload) if payload is not None else None
    res = await __paltaforma_call_binary(capability, method, json.dumps(params), js_payload)
    meta = json.loads(res.headerJson)
    if not meta.get("ok"):
        raise HostError("E_BACKEND_ERROR", meta.get("error", "Error en canal binario."), False)
    raw_bytes = bytes(res.payload.to_py()) if getattr(res, "payload", None) is not None else b""
    return meta, raw_bytes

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

    async def export_batch(self, template: str, items: list, suggested_name: str, options=None):
        p = {"template": template, "items": list(items), "suggested_name": suggested_name}
        if options is not None:
            p["options"] = options
        return await _call("native.typst", "export_batch_pdf", p)

    async def preview(self, template: str, data: dict, options=None, page_range=None):
        p = {"template": template, "data": data}
        if options is not None:
            p["options"] = options
        if page_range is not None:
            p["page_range"] = list(page_range)
        return await _call("native.typst", "render_preview", p)

    async def from_sqlite(self, template: str, db: str, queries: dict, extra_data=None, output="preview", suggested_name="informe.pdf", options=None, page_range=None):
        p = {
            "template": template,
            "db": db,
            "queries": queries,
            "output": output,
            "suggested_name": suggested_name,
        }
        if extra_data is not None:
            p["extra_data"] = extra_data
        if options is not None:
            p["options"] = options
        if page_range is not None:
            p["page_range"] = list(page_range)
        return await _call("native.typst", "render_from_sqlite", p)

class _Net:
    async def request(self, method: str, url: str, headers=None, query=None, body=None, response_type="json", timeout_ms=None, auth_profile=None, cache_mode="default", retryable: bool = False, retry_tag=None):
        p = {"method": method, "url": url, "response_type": response_type, "cache_mode": cache_mode, "retryable": bool(retryable)}
        if headers is not None: p["headers"] = headers
        if query is not None: p["query"] = query
        if body is not None: p["body"] = body
        if timeout_ms is not None: p["timeout_ms"] = timeout_ms
        if auth_profile is not None: p["auth_profile"] = auth_profile
        if retry_tag is not None: p["retry_tag"] = retry_tag
        return await _call("native.net", "request", p)

    async def get(self, url: str, **kwargs):
        return await self.request("GET", url, **kwargs)

    async def post(self, url: str, **kwargs):
        return await self.request("POST", url, **kwargs)

    async def download_and_save(self, url: str, suggested_name: str, headers=None, timeout_ms=None, auth_profile=None):
        p = {"url": url, "suggested_name": suggested_name}
        if headers is not None: p["headers"] = headers
        if timeout_ms is not None: p["timeout_ms"] = timeout_ms
        if auth_profile is not None: p["auth_profile"] = auth_profile
        return await _call("native.net", "download_and_save", p)

class _Files:
    async def pick_open(self, extensions=None, multiple=False, title=None, max_bytes=None):
        p = {"multiple": multiple}
        if extensions is not None: p["extensions"] = extensions
        if title is not None: p["title"] = title
        if max_bytes is not None: p["max_bytes"] = max_bytes
        return await _call("native.files", "pick_open", p)

    async def pick_save(self, suggested_name: str, extensions=None, title=None, max_bytes=None):
        p = {"suggested_name": suggested_name}
        if extensions is not None: p["extensions"] = extensions
        if title is not None: p["title"] = title
        if max_bytes is not None: p["max_bytes"] = max_bytes
        return await _call("native.files", "pick_save", p)

    async def stat(self, file_handle: str):
        return await _call("native.files", "stat", {"file_handle": file_handle})

    async def read_text(self, file_handle: str, offset: int = 0, max_bytes=None, encoding="auto"):
        p = {"file_handle": file_handle, "offset": offset, "encoding": encoding}
        if max_bytes is not None: p["max_bytes"] = max_bytes
        return await _call("native.files", "read_text", p)

    async def preview_csv(self, file_handle: str):
        return await _call("native.files", "preview_csv", {"file_handle": file_handle})

    async def preview_xlsx(self, file_handle: str):
        return await _call("native.files", "preview_xlsx", {"file_handle": file_handle})

    async def read_bytes(self, file_handle: str, offset: int = 0, length=None):
        p = {"file_handle": file_handle, "offset": offset}
        if length is not None: p["length"] = length
        meta, raw = await _call_binary("native.files", "read_bytes", p)
        return {"data": raw, "bytes_read": meta.get("bytes_read", len(raw)), "next_offset": meta.get("next_offset", offset + len(raw)), "eof": bool(meta.get("eof", True))}

    async def write_text(self, write_handle: str, text: str, offset=None):
        p = {"write_handle": write_handle, "text": text}
        if offset is not None: p["offset"] = offset
        return await _call("native.files", "write_text", p)

    async def write_bytes(self, write_handle: str, data: bytes, offset=None):
        p = {"write_handle": write_handle}
        if offset is not None: p["offset"] = offset
        meta, _ = await _call_binary("native.files", "write_bytes", p, bytes(data))
        return meta

    async def commit_save(self, write_handle: str):
        return await _call("native.files", "commit_save", {"write_handle": write_handle})

    async def private_put(self, key: str, data):
        if isinstance(data, str):
            return await _call("native.files", "private_put", {"key": key, "text": data})
        return await _call("native.files", "private_put", {"key": key, "data_base64": base64.b64encode(bytes(data)).decode("ascii")})

    async def private_get(self, key: str, as_text: bool = False):
        res = await _call("native.files", "private_get", {"key": key, "as_text": as_text})
        if as_text:
            return res.get("text")
        return base64.b64decode(res.get("data_base64", ""))

    async def private_delete(self, key: str):
        return await _call("native.files", "private_delete", {"key": key})

    async def copy_to_profile_asset(self, file_handle: str, asset_slot: str):
        return await _call("native.files", "copy_to_profile_asset", {"file_handle": file_handle, "asset_slot": asset_slot})

    async def pick_folder(self, title=None):
        p = {}
        if title is not None: p["title"] = title
        return await _call("native.files", "pick_folder", p)

    async def folder_list_granted(self):
        return await _call("native.files", "folder_list_granted", {})

    async def folder_list(self, folder_id: str, subpath=None):
        p = {"folder_id": folder_id}
        if subpath is not None: p["subpath"] = subpath
        return await _call("native.files", "folder_list", p)

    async def folder_read_text(self, folder_id: str, rel_path: str, offset: int = 0, max_bytes=None):
        p = {"folder_id": folder_id, "rel_path": rel_path, "offset": offset}
        if max_bytes is not None: p["max_bytes"] = max_bytes
        return await _call("native.files", "folder_read_text", p)

    async def folder_write_text(self, folder_id: str, rel_path: str, text: str):
        return await _call("native.files", "folder_write_text", {"folder_id": folder_id, "rel_path": rel_path, "text": text})

    async def folder_revoke(self, folder_id: str):
        return await _call("native.files", "folder_revoke", {"folder_id": folder_id})

    async def release(self, file_handle: str):
        return await _call("native.files", "release", {"file_handle": file_handle})

    async def preview_zip(self, file_handle: str):
        return await _call("native.files", "preview_zip", {"file_handle": file_handle})

class _Sidecar:
    async def call(self, sidecar: str, method: str, params=None, timeout_ms=None):
        p = {"sidecar": sidecar, "method": method, "params": params if params is not None else {}}
        if timeout_ms is not None: p["timeout_ms"] = timeout_ms
        return await _call("native.sidecar", "call", p)

class _Exchange:
    async def list_linked_feeds(self, schema=None):
        p = {}
        if schema is not None: p["schema"] = schema
        return await _call("native.exchange", "list_linked_feeds", p)

    async def describe_feed(self, link_id: str):
        return await _call("native.exchange", "describe_feed", {"link_id": link_id})

    async def query_feed(
        self,
        link_id: str,
        filters=None,
        search=None,
        order_by=None,
        order_dir=None,
        limit=None,
        offset=None,
    ):
        p = {"link_id": link_id}
        if filters is not None: p["filters"] = filters
        if search is not None: p["search"] = search
        if order_by is not None: p["order_by"] = order_by
        if order_dir is not None: p["order_dir"] = order_dir
        if limit is not None: p["limit"] = limit
        if offset is not None: p["offset"] = offset
        return await _call("native.exchange", "query_feed", p)

    async def request_link(self, schema: str, reason=None):
        p = {"schema": schema}
        if reason is not None: p["reason"] = reason
        return await _call("native.exchange", "request_link", p)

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
sidecar = _Sidecar()
exchange = _Exchange()
ui = _Ui()
app = _App()
`;

interface PyodideFs {
  writeFile(path: string, data: string | Uint8Array): void;
  mkdir(path: string): void;
}

interface PyodideGlobals {
  set(name: string, value: unknown): void;
}

interface PyodideInstance {
  FS: PyodideFs;
  globals: PyodideGlobals;
  loadPackage(packages: string[]): Promise<void>;
  runPythonAsync(code: string): Promise<unknown>;
  setStdout?: (opts: { batched: (text: string) => void }) => void;
  setStderr?: (opts: { batched: (text: string) => void }) => void;
}

interface PyodideLoaderModule {
  loadPyodide?: (opts: { indexURL: string; lockFileURL: string }) => Promise<PyodideInstance>;
}

interface PaltaformaWorkerGlobal {
  __paltaforma_call?: (capability: string, method: string, paramsJson: string) => Promise<string>;
  __paltaforma_call_binary?: (
    capability: string,
    method: string,
    paramsJson: string,
    jsPayload: Uint8Array | null
  ) => Promise<{ headerJson: string; payload: Uint8Array | null }>;
  _createPyodideModule?: unknown;
}

let pyodide: PyodideInstance | null = null;
let reqCounter = 0;
let assetCounter = 0;
const pendingCapabilities = new Map<string, (respJson: string) => void>();
const pendingBinaryCapabilities = new Map<
  string,
  (result: { headerJson: string; payload: Uint8Array | null }) => void
>();
const pendingAssets = new Map<
  string,
  { resolve: (bytes: ArrayBuffer) => void; reject: (err: Error) => void }
>();

const workerGlobal = self as unknown as DedicatedWorkerGlobalScope & PaltaformaWorkerGlobal;

workerGlobal.__paltaforma_call = (capability: string, method: string, paramsJson: string) => {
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

workerGlobal.__paltaforma_call_binary = (
  capability: string,
  method: string,
  paramsJson: string,
  jsPayload: Uint8Array | null
) => {
  return new Promise<{ headerJson: string; payload: Uint8Array | null }>((resolve) => {
    reqCounter += 1;
    const requestId = `wbreq_${Date.now()}_${reqCounter}`;
    pendingBinaryCapabilities.set(requestId, resolve);
    if (jsPayload) {
      const buf = jsPayload.buffer.slice(
        jsPayload.byteOffset,
        jsPayload.byteOffset + jsPayload.byteLength
      );
      self.postMessage(
        {
          type: "capability_call_binary",
          request_id: requestId,
          capability,
          method,
          params: JSON.parse(paramsJson),
          payload: buf,
        },
        [buf]
      );
    } else {
      self.postMessage({
        type: "capability_call_binary",
        request_id: requestId,
        capability,
        method,
        params: JSON.parse(paramsJson),
      });
    }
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

    let relPath: string | null = null;
    if (urlStr.startsWith(basePrefix + "/")) {
      relPath = urlStr.slice(basePrefix.length);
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
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Not Found";
        return new Response(msg, { status: 404 });
      }
    }

    if (/^https?:\/\//i.test(urlStr) && !urlStr.startsWith(self.location.origin)) {
      throw new TypeError("Red directa bloqueada en Worker: usá host.net.");
    }
    return originalFetch(input, init);
  };
}

async function importRuntimeModuleFromBytes(assetPath: string): Promise<PyodideLoaderModule> {
  const bytes = await requestRuntimeAsset(assetPath);
  const blob = new Blob([bytes], { type: "application/javascript" });
  const blobUrl = URL.createObjectURL(blob);
  try {
    return (await import(/* @vite-ignore */ blobUrl)) as PyodideLoaderModule;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

async function bootModule(payload: {
  runtimeBaseUrl: string;
  ephemeralPrefix: string;
  entryFile: string;
  dependencies?: string[];
  extraFiles?: string[];
  cachedBytecodeB64?: string | null;
}) {
  installRuntimeFetchShim(payload.runtimeBaseUrl);

  const runtimeGlobal = globalThis as unknown as PaltaformaWorkerGlobal;
  if (typeof runtimeGlobal._createPyodideModule !== "function") {
    await importRuntimeModuleFromBytes("/pyodide/pyodide.asm.js");
  }
  const mod = await importRuntimeModuleFromBytes("/pyodide/pyodide.mjs");
  if (typeof mod.loadPyodide !== "function") {
    throw new Error("No se encontró loadPyodide en pyodide.mjs.");
  }

  const tBootStart = performance.now();
  const coldBoot = !pyodide;
  const indexURL = `${payload.runtimeBaseUrl.replace(/\/+$/, "")}/pyodide/`;
  const py = await mod.loadPyodide({
    indexURL,
    lockFileURL: `${indexURL}pyodide-lock.json`,
  });
  pyodide = py;

  // QoL #93: Stream Python print()/stderr into the Developer Console
  if (typeof py.setStdout === "function") {
    py.setStdout({
      batched: (text: string) => {
        self.postMessage({ type: "python_console", stream: "stdout", text });
      },
    });
  }
  if (typeof py.setStderr === "function") {
    py.setStderr({
      batched: (text: string) => {
        self.postMessage({ type: "python_console", stream: "stderr", text });
      },
    });
  }

  const tWheelsStart = performance.now();
  const deps = payload.dependencies ?? [];
  if (deps.length > 0) {
    await py.loadPackage(deps);
  }
  const wheelsLoadMs = Math.round(performance.now() - tWheelsStart);

  py.FS.writeFile("/host.py", HOST_SDK_PY);

  const tModStart = performance.now();
  const entryBytes = await requestRuntimeAsset(
    `/inst/${payload.ephemeralPrefix}/${payload.entryFile}`
  );
  const source = new TextDecoder("utf-8").decode(entryBytes);
  py.FS.writeFile("/app_main.py", source);

  // Fase 7 #349: Mount optional multi-file Python submodules (`src/*.py`) into Pyodide FS
  const extraFiles = Array.isArray(payload.extraFiles) ? payload.extraFiles : [];
  for (const rel of extraFiles) {
    const clean = rel.replace(/^\/+/, "");
    if (!clean.endsWith(".py") || clean.includes("..")) continue;
    try {
      const fBytes = await requestRuntimeAsset(`/inst/${payload.ephemeralPrefix}/${clean}`);
      const parts = clean.split("/");
      let dirAcc = "";
      for (let i = 0; i < parts.length - 1; i += 1) {
        dirAcc += `/${parts[i]}`;
        try {
          py.FS.mkdir(dirAcc);
        } catch {
          // directory already exists
        }
      }
      py.FS.writeFile(`/${clean}`, new Uint8Array(fBytes));
    } catch {
      // ignore missing optional helper file
    }
  }

  // Fase 6 #292: Optional bytecode (.pyc/marshal) cache passed by host when available
  let pycCacheHit = false;
  let generatedBytecodeB64: string | null = null;
  const cachedB64 = typeof payload.cachedBytecodeB64 === "string" ? payload.cachedBytecodeB64 : null;
  if (cachedB64) {
    py.globals.set("__palta_cached_pyc_b64", cachedB64);
    pycCacheHit = Boolean(
      await py.runPythonAsync(`
import base64, marshal, sys, types
try:
    _code = marshal.loads(base64.b64decode(__palta_cached_pyc_b64))
    _mod = types.ModuleType("app_main")
    _mod.__file__ = "/app_main.py"
    sys.modules["app_main"] = _mod
    exec(_code, _mod.__dict__)
    _ok = True
except Exception:
    sys.modules.pop("app_main", None)
    _ok = False
_ok
`)
    );
  }

  if (!pycCacheHit) {
    const rawB64 = await py.runPythonAsync(`
import base64, marshal, sys
if "/" not in sys.path:
    sys.path.insert(0, "/")
with open("/app_main.py", "r", encoding="utf-8") as _f:
    _src = _f.read()
_code = compile(_src, "/app_main.py", "exec")
_b64 = base64.b64encode(marshal.dumps(_code)).decode("ascii")
import app_main
_b64
`);
    generatedBytecodeB64 = typeof rawB64 === "string" ? rawB64 : null;
  }

  await py.runPythonAsync(`
import app_main
if hasattr(app_main, "init"):
    await app_main.init()
`);
  const moduleImportMs = Math.round(performance.now() - tModStart);
  const totalMs = Math.round(performance.now() - tBootStart);

  // Fase 6 #291: Return boot telemetry (cold/warm, wheels, module import, .pyc hit)
  return {
    booted: true,
    pyc_cache_hit: pycCacheHit,
    generated_bytecode_b64: generatedBytecodeB64,
    telemetry: {
      cold_boot: coldBoot,
      wheels_load_ms: wheelsLoadMs,
      module_import_ms: moduleImportMs,
      total_ms: totalMs,
      pyc_cache_hit: pycCacheHit,
      wheels_count: deps.length,
    },
  };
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

  if (msg.type === "capability_binary_response") {
    const resolver = pendingBinaryCapabilities.get(msg.request_id);
    if (resolver) {
      pendingBinaryCapabilities.delete(msg.request_id);
      if (msg.ok) {
        resolver({
          headerJson: JSON.stringify(msg.header ?? { ok: true }),
          payload: msg.payload ? new Uint8Array(msg.payload) : new Uint8Array(0),
        });
      } else {
        resolver({
          headerJson: JSON.stringify({ ok: false, error: msg.error ?? "Error binario." }),
          payload: null,
        });
      }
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
        if (!pyodide) throw new Error("Runtime Python no inicializado.");
        const raw = await pyodide.runPythonAsync(`
import json, app_main
json.dumps(await app_main.get_ui_schema()) if hasattr(app_main, "get_ui_schema") else json.dumps({"views": []})
`);
        result = JSON.parse(String(raw));
      } else if (kind === "on_prefetch") {
        if (!pyodide) throw new Error("Runtime Python no inicializado.");
        // Fase 4 #187: Optional hook allowing modules to warm GET caches before going offline
        const raw = await pyodide.runPythonAsync(`
import json, app_main
if hasattr(app_main, "on_prefetch"):
    res = await app_main.on_prefetch()
    out = json.dumps(res if res is not None else {"ok": True})
else:
    out = json.dumps({"unsupported": True})
out
`);
        result = JSON.parse(String(raw));
      } else if (kind === "run_action") {
        if (!pyodide) throw new Error("Runtime Python no inicializado.");
        pyodide.globals.set("__palta_action", payload.action);
        pyodide.globals.set("__palta_payload_json", JSON.stringify(payload.payload ?? {}));
        const raw = await pyodide.runPythonAsync(`
import json, app_main
res = await app_main.run_action(__palta_action, json.loads(__palta_payload_json))
json.dumps(res)
`);
        result = JSON.parse(String(raw));
      } else if (kind === "on_open_file") {
        if (!pyodide) throw new Error("Runtime Python no inicializado.");
        pyodide.globals.set("__palta_dropped_json", JSON.stringify(payload.files ?? []));
        const raw = await pyodide.runPythonAsync(`
import json, app_main
if hasattr(app_main, "on_open_file"):
    res = await app_main.on_open_file(json.loads(__palta_dropped_json))
    json.dumps(res)
else:
    json.dumps({"type": "notification", "level": "info", "message": "La aplicación recibió los archivos arrastrados."})
`);
        result = JSON.parse(String(raw));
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
    } catch (err: unknown) {
      self.postMessage({
        type: "worker_rpc_result",
        rpc_id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
});
