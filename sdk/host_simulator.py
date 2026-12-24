"""
Simulador offline de `host_sdk` en Python puro para testear módulos con `unittest` o `pytest`
sin levantar Tauri ni Pyodide (QoL #96).
"""

from __future__ import annotations

import contextlib
import sqlite3
import sys
import types
from pathlib import Path
from typing import Any, Callable


class HostError(Exception):
    def __init__(self, code: str, message: str, recoverable: bool = False, details: Any = None):
        super().__init__(f"[{code}] {message}")
        self.code = code
        self.message = message
        self.recoverable = recoverable
        self.details = details


class SimulatedSqliteAlias:
    def __init__(self, conn: sqlite3.Connection):
        self._conn = conn

    async def query(self, sql: str, args: list[Any] | None = None, max_rows: int | None = None) -> dict[str, Any]:
        cur = self._conn.execute(sql, list(args or []))
        cols = [d[0] for d in (cur.description or [])]
        rows = [list(r) for r in cur.fetchall()]
        limit = min(max_rows or 1000, 1000)
        truncated = len(rows) > limit
        return {"columns": cols, "rows": rows[:limit], "truncated": truncated}

    async def execute(self, sql: str, args: list[Any] | None = None) -> dict[str, Any]:
        cur = self._conn.execute(sql, list(args or []))
        self._conn.commit()
        return {"changes": cur.rowcount, "last_insert_rowid": cur.lastrowid}

    async def transaction(self, statements: list[dict[str, Any]]) -> dict[str, Any]:
        results = []
        with self._conn:
            for st in statements:
                cur = self._conn.execute(st["sql"], list(st.get("args") or []))
                results.append({"changes": cur.rowcount, "last_insert_rowid": cur.lastrowid})
        return {"results": results}

    async def migrate(self, target_version: int, migrations: list[dict[str, Any]]) -> dict[str, Any]:
        cur_ver = int(self._conn.execute("PRAGMA user_version;").fetchone()[0])
        if target_version < cur_ver:
            raise HostError("E_INVALID_PARAMS", "Downgrade de esquema no permitido.")
        applied = []
        for m in sorted(migrations, key=lambda x: x["version"]):
            v = int(m["version"])
            if cur_ver < v <= target_version:
                self._conn.executescript(m["sql"])
                self._conn.execute(f"PRAGMA user_version = {v};")
                self._conn.commit()
                applied.append(v)
                cur_ver = v
        return {"applied_versions": applied, "current_version": cur_ver}

    async def export_file(self, format: str, table: str | None = None) -> dict[str, Any]:
        return {"exported": True, "cancelled": False, "format": format, "table": table}


class SimulatedHost:
    def __init__(self, profile_id: str = "default", profile_label: str = "Principal"):
        self._profile_id = profile_id
        self._profile_label = profile_label
        self._dbs: dict[str, sqlite3.Connection] = {}
        self._settings: dict[str, Any] = {}
        self._private_files: dict[str, bytes] = {}
        self._handles: dict[str, tuple[str, bytes]] = {}
        self._write_buffers: dict[str, bytearray] = {}
        self._folders: dict[str, dict[str, str]] = {}
        self.notifications: list[tuple[str, str]] = []
        self.progress_events: list[tuple[float, str]] = []
        self.exported_reports: list[dict[str, Any]] = []
        self.net_handler: Callable[[str, str, dict[str, Any]], dict[str, Any]] | None = None
        self.sidecar_handler: Callable[[str, str, dict[str, Any]], Any] | None = None

        self.reports = _SimReports(self)
        self.net = _SimNet(self)
        self.files = _SimFiles(self)
        self.sidecar = _SimSidecar(self)
        self.ui = _SimUi(self)
        self.app = _SimApp(self)

    def sqlite(self, alias: str) -> SimulatedSqliteAlias:
        if alias not in self._dbs:
            conn = sqlite3.connect(":memory:")
            conn.execute("PRAGMA foreign_keys = ON;")
            self._dbs[alias] = conn
        return SimulatedSqliteAlias(self._dbs[alias])

    def register_fake_file(self, handle: str, name: str, content: bytes | str) -> str:
        raw = content.encode("utf-8") if isinstance(content, str) else content
        self._handles[handle] = (name, raw)
        return handle

    def register_fake_folder(
        self, folder_id: str, display_name: str, files: dict[str, str] | None = None
    ) -> str:
        """Fase 3 #148: Registra una carpeta persistente simulada en memoria."""
        self._folders[folder_id] = dict(files or {})
        self._folder_meta = getattr(self, "_folder_meta", {})
        self._folder_meta[folder_id] = {"display_name": display_name, "read_only": False}
        return folder_id

    def close(self) -> None:
        for conn in self._dbs.values():
            conn.close()
        self._dbs.clear()


class _SimReports:
    def __init__(self, sim: SimulatedHost):
        self._sim = sim

    async def export_pdf(self, template: str, data: dict, suggested_name: str, options=None):
        rec = {"template": template, "data": data, "suggested_name": suggested_name, "options": options}
        self._sim.exported_reports.append(rec)
        return {"exported": True, "cancelled": False, "page_count": 1, "size_bytes": 1024}

    async def preview(self, template: str, data: dict, options=None, page_range=None):
        return {"page_count": 1, "rendered_range": [1, 1], "pages": [{"page": 1, "svg": "<svg></svg>"}]}

    async def from_sqlite(self, template: str, db: str, queries: dict, extra_data=None, output="preview", suggested_name="informe.pdf", options=None, page_range=None):
        alias = self._sim.sqlite(db)
        results = {}
        for k, q in queries.items():
            results[k] = await alias.query(q["sql"], q.get("args"))
        return {"page_count": 1, "output": output, "queries": results}


class _SimNet:
    def __init__(self, sim: SimulatedHost):
        self._sim = sim

    async def request(self, method: str, url: str, **kwargs):
        if self._sim.net_handler:
            return self._sim.net_handler(method, url, kwargs)
        raise HostError("E_OFFLINE", "No hay net_handler configurado en SimulatedHost.", True)

    async def get(self, url: str, **kwargs):
        return await self.request("GET", url, **kwargs)

    async def post(self, url: str, **kwargs):
        return await self.request("POST", url, **kwargs)

    async def download_and_save(self, url: str, suggested_name: str, **kwargs):
        return {"saved": True, "cancelled": False, "size_bytes": 0, "final_url": url}


class _SimFiles:
    def __init__(self, sim: SimulatedHost):
        self._sim = sim

    async def stat(self, file_handle: str):
        if file_handle not in self._sim._handles:
            raise HostError("E_FILE_HANDLE_EXPIRED", "Handle inexistente.")
        name, raw = self._sim._handles[file_handle]
        return {"display_name": name, "extension": Path(name).suffix.lower(), "size_bytes": len(raw)}

    async def read_text(self, file_handle: str, offset: int = 0, max_bytes=None, encoding="auto"):
        if file_handle not in self._sim._handles:
            raise HostError("E_FILE_HANDLE_EXPIRED", "Handle inexistente.")
        _, raw = self._sim._handles[file_handle]
        chunk = raw[offset : offset + max_bytes] if max_bytes else raw[offset:]
        try:
            text = chunk.decode("utf-8")
            det = "utf-8"
        except UnicodeDecodeError:
            text = chunk.decode("cp1252")
            det = "windows-1252"
        next_off = offset + len(chunk)
        return {"text": text, "truncated": next_off < len(raw), "next_offset": next_off, "detected_encoding": det}

    async def preview_csv(self, file_handle: str):
        res = await self.read_text(file_handle, 0, 16384, "auto")
        lines = [l for l in res["text"].splitlines() if l.strip()]
        first = lines[0] if lines else ""
        delim = ";" if first.count(";") > first.count(",") else ","
        headers = [c.strip() for c in first.split(delim)] if first else []
        rows = [[c.strip() for c in l.split(delim)] for l in lines[1:6]]
        return {"delimiter": delim, "detected_encoding": res["detected_encoding"], "headers": headers, "rows": rows}

    async def read_bytes(self, file_handle: str, offset: int = 0, length=None):
        _, raw = self._sim._handles[file_handle]
        chunk = raw[offset : offset + length] if length else raw[offset:]
        next_off = offset + len(chunk)
        return {"data": chunk, "bytes_read": len(chunk), "next_offset": next_off, "eof": next_off >= len(raw)}

    async def private_put(self, key: str, data):
        raw = data.encode("utf-8") if isinstance(data, str) else bytes(data)
        self._sim._private_files[key] = raw
        return {"stored": True, "key": key, "size_bytes": len(raw)}

    async def private_get(self, key: str, as_text: bool = False):
        if key not in self._sim._private_files:
            raise HostError("E_NOT_FOUND", f"No existe '{key}'.")
        raw = self._sim._private_files[key]
        return raw.decode("utf-8") if as_text else raw

    async def private_delete(self, key: str):
        return {"deleted": self._sim._private_files.pop(key, None) is not None}

    async def release(self, file_handle: str):
        self._sim._handles.pop(file_handle, None)
        return {"released": True}

    # Fase 3 #148: Persistent folders (`pick_folder`, `folder_*`) simulation
    async def pick_folder(self, title: str | None = None, read_only: bool = True):
        fid = f"fld_{len(self._sim._folders) + 1}"
        self._sim._folders[fid] = {}
        meta = getattr(self._sim, "_folder_meta", {})
        meta[fid] = {"display_name": title or "Carpeta simulada", "read_only": read_only}
        self._sim._folder_meta = meta
        return {"cancelled": False, "folder_id": fid, "display_name": meta[fid]["display_name"]}

    async def folder_list(self, folder_id: str, subpath: str = ""):
        if folder_id not in self._sim._folders:
            raise HostError("E_NOT_FOUND", f"Carpeta '{folder_id}' no encontrada.")
        prefix = subpath.strip("/")
        entries = []
        for rel_path, content in sorted(self._sim._folders[folder_id].items()):
            if prefix and not rel_path.startswith(prefix + "/"):
                continue
            entries.append({"path": rel_path, "is_dir": False, "size_bytes": len(content.encode("utf-8"))})
        return {"entries": entries}

    async def folder_read_text(self, folder_id: str, rel_path: str):
        if folder_id not in self._sim._folders:
            raise HostError("E_NOT_FOUND", f"Carpeta '{folder_id}' no encontrada.")
        clean = rel_path.strip("/")
        if clean not in self._sim._folders[folder_id]:
            raise HostError("E_NOT_FOUND", f"Archivo '{clean}' no existe en la carpeta.")
        return {"text": self._sim._folders[folder_id][clean]}

    async def folder_write_text(self, folder_id: str, rel_path: str, text: str):
        if folder_id not in self._sim._folders:
            raise HostError("E_NOT_FOUND", f"Carpeta '{folder_id}' no encontrada.")
        clean = rel_path.strip("/")
        if ".." in Path(clean).parts:
            raise HostError("E_PERMISSION_DENIED", "Ruta inválida con '..'.")
        self._sim._folders[folder_id][clean] = text
        return {"written_bytes": len(text.encode("utf-8"))}

    async def folder_revoke(self, folder_id: str):
        removed = self._sim._folders.pop(folder_id, None) is not None
        return {"revoked": removed}


class _SimSidecar:
    def __init__(self, sim: SimulatedHost):
        self._sim = sim

    async def call(self, sidecar: str, method: str, params=None, timeout_ms=None):
        if self._sim.sidecar_handler:
            return {"result": self._sim.sidecar_handler(sidecar, method, params or {})}
        raise HostError("E_NOT_FOUND", f"Sidecar '{sidecar}' sin handler simulado.")


class _SimUi:
    def __init__(self, sim: SimulatedHost):
        self._sim = sim

    async def progress(self, fraction: float, message: str):
        self._sim.progress_events.append((fraction, message))
        return {"ok": True}

    async def notify(self, level: str, message: str):
        self._sim.notifications.append((level, message))
        return {"ok": True}


class _SimApp:
    def __init__(self, sim: SimulatedHost):
        self._sim = sim

    async def profile_name(self):
        return {"profile_id": self._sim._profile_id, "label": self._sim._profile_label}

    async def settings_get(self, key: str, default=None):
        return self._sim._settings.get(key, default)

    async def settings_set(self, key: str, value):
        self._sim._settings[key] = value
        return {"ok": True}


@contextlib.contextmanager
def install_simulator(profile_id: str = "default", profile_label: str = "Principal"):
    """Inyecta un módulo `host` simulado en `sys.modules` durante la ejecución del test."""
    sim = SimulatedHost(profile_id=profile_id, profile_label=profile_label)
    mod = types.ModuleType("host")
    mod.HostError = HostError  # type: ignore[attr-defined]
    mod.sqlite = sim.sqlite  # type: ignore[attr-defined]
    mod.reports = sim.reports  # type: ignore[attr-defined]
    mod.net = sim.net  # type: ignore[attr-defined]
    mod.files = sim.files  # type: ignore[attr-defined]
    mod.sidecar = sim.sidecar  # type: ignore[attr-defined]
    mod.ui = sim.ui  # type: ignore[attr-defined]
    mod.app = sim.app  # type: ignore[attr-defined]

    prev = sys.modules.get("host")
    sys.modules["host"] = mod
    try:
        yield sim
    finally:
        sim.close()
        if prev is not None:
            sys.modules["host"] = prev
        else:
            sys.modules.pop("host", None)
