"""
Simulador offline de `host_sdk` en Python puro para testear módulos con `unittest` o `pytest`
sin levantar Tauri ni Pyodide (QoL #96).
"""

from __future__ import annotations

import contextlib
import io
import json
import sqlite3
import sys
import time
import types
import xml.etree.ElementTree as ET
import zipfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

# Fase 8 #397 & #398: Real Rust broker limits reproduced in simulator
MAX_IPC_JSON_BYTES = 2 * 1024 * 1024
MAX_SQLITE_QUERY_ROWS = 1000
DEFAULT_SQL_TIMEOUT_MS = 5000


class HostError(Exception):
    def __init__(self, code: str, message: str, recoverable: bool = False, details: Any = None):
        super().__init__(f"[{code}] {message}")
        self.code = code
        self.message = message
        self.recoverable = recoverable
        self.details = details


class SimulatedSqliteAlias:
    def __init__(self, conn: sqlite3.Connection, sim: SimulatedHost | None = None):
        self._conn = conn
        self._sim = sim

    async def query(self, sql: str, args: list[Any] | None = None, max_rows: int | None = None) -> dict[str, Any]:
        if self._sim:
            self._sim._maybe_raise("sqlite")
        # Fase 8 #398: Enforce real Rust broker row cap (1,000) & SQL timeout linter
        if max_rows is not None and max_rows > MAX_SQLITE_QUERY_ROWS and self._sim and self._sim.strict_limits:
            raise HostError(
                "E_INVALID_PARAMS",
                f"max_rows ({max_rows}) supera el tope real del broker ({MAX_SQLITE_QUERY_ROWS} filas).",
            )
        t0 = time.monotonic()
        timeout_s = ((self._sim.sql_timeout_ms if self._sim else DEFAULT_SQL_TIMEOUT_MS) or DEFAULT_SQL_TIMEOUT_MS) / 1000.0
        if timeout_s > 0:
            deadline = t0 + timeout_s
            self._conn.set_progress_handler(lambda: 1 if time.monotonic() > deadline else 0, 1000)
        try:
            cur = self._conn.execute(sql, list(args or []))
            cols = [d[0] for d in (cur.description or [])]
            rows = [list(r) for r in cur.fetchall()]
        except sqlite3.OperationalError as exc:
            if "interrupted" in str(exc).lower():
                raise HostError(
                    "E_TIMEOUT",
                    f"La consulta SQL superó el tiempo límite ({int(timeout_s * 1000)} ms).",
                    recoverable=True,
                ) from exc
            raise
        finally:
            self._conn.set_progress_handler(None, 0)

        limit = min(max_rows or MAX_SQLITE_QUERY_ROWS, MAX_SQLITE_QUERY_ROWS)
        truncated = len(rows) > limit
        res = {"columns": cols, "rows": rows[:limit], "truncated": truncated}
        if self._sim:
            self._sim.lint_json_payload(res, context="sqlite.query")
            self._sim._record_call(
                "sqlite",
                "query",
                {"db": "principal", "sql": sql, "args": list(args or []), "max_rows": max_rows},
                res,
            )
        return res

    async def execute(self, sql: str, args: list[Any] | None = None) -> dict[str, Any]:
        if self._sim:
            self._sim._maybe_raise("sqlite")
        cur = self._conn.execute(sql, list(args or []))
        self._conn.commit()
        res = {"changes": cur.rowcount, "last_insert_rowid": cur.lastrowid}
        if self._sim:
            self._sim._record_call(
                "sqlite",
                "execute",
                {"db": "principal", "sql": sql, "args": list(args or [])},
                res,
            )
        return res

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
        self._exchange_feeds: dict[str, dict[str, Any]] = {}
        self._exchange_powerbox_choices: dict[str, str | None] = {}
        self.notifications: list[tuple[str, str]] = []
        self.progress_events: list[tuple[float, str]] = []
        self.exported_reports: list[dict[str, Any]] = []
        self.net_handler: Callable[[str, str, dict[str, Any]], dict[str, Any]] | None = None
        self.sidecar_handler: Callable[[str, str, dict[str, Any]], Any] | None = None
        self._injected_errors: dict[str, list[dict[str, Any]]] = {}
        # Fase 6 #299: IPC call recorder & replay buffer
        self._recording: bool = False
        self.recorded_calls: list[dict[str, Any]] = []
        # Fase 8 #397 & #398: Strict IPC payload (2 MB) & SQL limits linters
        self.strict_limits: bool = True
        self.max_payload_bytes: int = MAX_IPC_JSON_BYTES
        self.sql_timeout_ms: int = DEFAULT_SQL_TIMEOUT_MS

        self.reports = _SimReports(self)
        self.net = _SimNet(self)
        self.files = _SimFiles(self)
        self.sidecar = _SimSidecar(self)
        self.exchange = _SimExchange(self)
        self.ui = _SimUi(self)
        self.app = _SimApp(self)

    def register_fake_feed(
        self,
        link_id: str,
        schema: str,
        label: str,
        columns: list[str],
        rows: list[list[Any]],
        filterable_fields: list[str] | None = None,
        searchable_fields: list[str] | None = None,
        max_rows: int = 500,
        status: str = "active",
    ) -> None:
        self._exchange_feeds[link_id] = {
            "link_id": link_id,
            "schema": schema,
            "label": label,
            "status": status,
            "columns": list(columns),
            "rows": [list(r) for r in rows],
            "filterable_fields": list(filterable_fields if filterable_fields is not None else columns),
            "searchable_fields": list(searchable_fields if searchable_fields is not None else columns),
            "max_rows": max_rows,
            "mode": "sqlite_view",
        }

    def register_powerbox_choice(self, schema: str, link_id: str | None) -> None:
        self._exchange_powerbox_choices[schema] = link_id

    def inject_error(
        self,
        capability: str,
        code: str,
        message: str = "Error simulado por host_simulator.",
        recoverable: bool = True,
        once: bool = True,
    ) -> None:
        """Fase 5 #250: Inyecta un HostError simulado (ej. E_OFFLINE, E_QUOTA_EXCEEDED, E_PERMISSION_DENIED)."""
        self._injected_errors.setdefault(capability, []).append(
            {"code": code, "message": message, "recoverable": recoverable, "once": once}
        )

    def clear_injected_errors(self, capability: str | None = None) -> None:
        if capability is None:
            self._injected_errors.clear()
        else:
            self._injected_errors.pop(capability, None)

    def lint_json_payload(self, payload: Any, context: str = "ipc") -> int:
        """Fase 8 #397: Verifica que una respuesta o payload JSON no exceda el tope real de 2 MB del IPC."""
        encoded = json.dumps(payload, ensure_ascii=False, default=str).encode("utf-8")
        size = len(encoded)
        if self.strict_limits and size > self.max_payload_bytes:
            raise HostError(
                "E_QUOTA_EXCEEDED",
                f"El payload JSON de '{context}' ocupa {size:,} B y supera el límite real de IPC ({self.max_payload_bytes:,} B / 2 MB).",
                recoverable=False,
            )
        return size

    def _maybe_raise(self, capability: str) -> None:
        queue = self._injected_errors.get(capability)
        if not queue:
            return
        spec = queue[0]
        if spec.get("once", True):
            queue.pop(0)
        raise HostError(spec["code"], spec["message"], bool(spec.get("recoverable", True)))

    def sqlite(self, alias: str) -> SimulatedSqliteAlias:
        if alias not in self._dbs:
            conn = sqlite3.connect(":memory:")
            conn.execute("PRAGMA foreign_keys = ON;")
            self._dbs[alias] = conn
        return SimulatedSqliteAlias(self._dbs[alias], self)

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

    # Fase 6 #299: IPC call recorder & reproducible regression test generator/replayer
    def start_recording(self) -> None:
        """Comienza a grabar todas las llamadas IPC sobre este SimulatedHost."""
        self.recorded_calls.clear()
        self._recording = True

    def stop_recording(self) -> list[dict[str, Any]]:
        """Detiene la grabación y devuelve la lista serializable de llamadas IPC."""
        self._recording = False
        return [dict(c) for c in self.recorded_calls]

    def _record_call(self, capability: str, method: str, params: dict[str, Any], result: Any) -> None:
        if self._recording:
            self.recorded_calls.append(
                {
                    "capability": capability,
                    "method": method,
                    "params": params,
                    "result": result,
                }
            )

    async def replay_recording(self, events: list[dict[str, Any]]) -> list[Any]:
        """Reproduce una sesión grabada de llamadas IPC y devuelve los resultados obtenidos."""
        outputs: list[Any] = []
        for ev in events:
            cap = str(ev.get("capability", ""))
            meth = str(ev.get("method", ""))
            p = dict(ev.get("params") or {})
            if cap == "sqlite":
                db = self.sqlite(str(p.get("db", "principal")))
                if meth == "query":
                    outputs.append(await db.query(p["sql"], p.get("args"), p.get("max_rows")))
                elif meth == "execute":
                    outputs.append(await db.execute(p["sql"], p.get("args")))
            elif cap == "reports":
                if meth == "export_pdf":
                    outputs.append(
                        await self.reports.export_pdf(
                            p["template"], p["data"], p["suggested_name"], p.get("options")
                        )
                    )
                elif meth == "export_batch":
                    outputs.append(
                        await self.reports.export_batch(
                            p["template"], p["items"], p["suggested_name"], p.get("options")
                        )
                    )
            elif cap == "net" and meth == "request":
                outputs.append(await self.net.request(p["method"], p["url"], **(p.get("kwargs") or {})))
            elif cap == "ui" and meth == "notify":
                outputs.append(await self.ui.notify(p["level"], p["message"]))
        return outputs

    def export_recording_test(self, test_name: str = "test_recorded_session") -> str:
        """Convierte la sesión grabada en código Python de test de regresión reproducible."""
        lines = [
            "import unittest",
            "from host_simulator import install_simulator",
            "",
            "",
            "class RecordedSessionTests(unittest.IsolatedAsyncioTestCase):",
            f"    async def {test_name}(self):",
            f"        events = {self.recorded_calls!r}",
            "        with install_simulator() as sim:",
            "            results = await sim.replay_recording(events)",
            "            self.assertEqual(len(results), len(events))",
            "",
        ]
        return "\n".join(lines)


class _SimReports:
    def __init__(self, sim: SimulatedHost):
        self._sim = sim

    async def export_pdf(self, template: str, data: dict, suggested_name: str, options=None):
        rec = {"template": template, "data": data, "suggested_name": suggested_name, "options": options}
        self._sim.exported_reports.append(rec)
        res = {"exported": True, "cancelled": False, "page_count": 1, "size_bytes": 1024}
        self._sim._record_call("reports", "export_pdf", rec, res)
        return res

    async def export_batch(self, template: str, items: list, suggested_name: str, options=None):
        """Fase 6 #280: Compilación simulada de lote PDF de múltiples comprobantes."""
        if not items:
            raise HostError("E_INVALID_PARAMS", "items no puede estar vacío en export_batch.")
        if len(items) > 200:
            raise HostError("E_QUOTA_EXCEEDED", "Máximo 200 comprobantes por lote.")
        rec = {
            "template": template,
            "items": list(items),
            "suggested_name": suggested_name,
            "options": options,
        }
        self._sim.exported_reports.append(rec)
        res = {
            "exported": True,
            "cancelled": False,
            "item_count": len(items),
            "page_count": len(items),
            "size_bytes": 1024 * len(items),
        }
        self._sim._record_call("reports", "export_batch", rec, res)
        return res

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
        self._sim._maybe_raise("net")
        if self._sim.net_handler:
            res = self._sim.net_handler(method, url, kwargs)
            self._sim.lint_json_payload(res, context=f"net.{method}")
            self._sim._record_call("net", "request", {"method": method, "url": url, "kwargs": kwargs}, res)
            return res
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

    async def preview_csv(self, file_handle: str, max_rows: int = 5):
        """Previsualiza CSV o TSV con límite configurable de filas (Fase 9 #434, #435)."""
        name = self._sim._handles.get(file_handle, ("", b""))[0]
        limit = max(1, min(int(max_rows or 5), 50))
        res = await self.read_text(file_handle, 0, 65536 if limit > 10 else 16384, "auto")
        lines = [l for l in res["text"].splitlines() if l.strip()]
        first = lines[0] if lines else ""
        if name.lower().endswith(".tsv") and "\t" in first:
            delim = "\t"
        elif first.count(";") > first.count(",") and first.count(";") >= first.count("\t"):
            delim = ";"
        elif first.count("\t") > first.count(",") and first.count("\t") > first.count(";"):
            delim = "\t"
        else:
            delim = ","
        headers = [c.strip() for c in first.split(delim)] if first else []
        rows = [[c.strip() for c in l.split(delim)] for l in lines[1 : 1 + limit]]
        return {
            "delimiter": delim,
            "detected_encoding": res["detected_encoding"],
            "max_rows": limit,
            "headers": headers,
            "rows": rows,
        }

    async def preview_xlsx(self, file_handle: str):
        """Fase 4 #181: Previsualización acotada de las primeras 5 filas de hojas .xlsx."""
        if file_handle not in self._sim._handles:
            raise HostError("E_FILE_HANDLE_EXPIRED", "Handle inexistente.")
        _, raw = self._sim._handles[file_handle]
        sheets_out: list[dict[str, Any]] = []
        with zipfile.ZipFile(io.BytesIO(raw), "r") as zf:
            shared: list[str] = []
            if "xl/sharedStrings.xml" in zf.namelist():
                root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
                for si in root.iter():
                    if si.tag.endswith("}si") or si.tag == "si":
                        txt = "".join(t.text or "" for t in si.iter() if t.tag.endswith("}t") or t.tag == "t")
                        shared.append(txt)
            sheet_names: list[str] = []
            if "xl/workbook.xml" in zf.namelist():
                wb = ET.fromstring(zf.read("xl/workbook.xml"))
                for sh in wb.iter():
                    if (sh.tag.endswith("}sheet") or sh.tag == "sheet") and "name" in sh.attrib:
                        sheet_names.append(sh.attrib["name"])
            ws_paths = sorted(
                n for n in zf.namelist() if n.startswith("xl/worksheets/sheet") and n.endswith(".xml")
            )
            for idx, ws_path in enumerate(ws_paths):
                name = sheet_names[idx] if idx < len(sheet_names) else f"Hoja{idx + 1}"
                ws_root = ET.fromstring(zf.read(ws_path))
                rows: list[list[str]] = []
                for row_el in ws_root.iter():
                    if not (row_el.tag.endswith("}row") or row_el.tag == "row"):
                        continue
                    vals: list[str] = []
                    for c_el in row_el:
                        if not (c_el.tag.endswith("}c") or c_el.tag == "c"):
                            continue
                        ctype = c_el.attrib.get("t", "")
                        val = ""
                        if ctype == "inlineStr":
                            val = "".join(t.text or "" for t in c_el.iter() if t.tag.endswith("}t") or t.tag == "t")
                        else:
                            for child in c_el:
                                if child.tag.endswith("}v") or child.tag == "v":
                                    vtxt = child.text or ""
                                    if ctype == "s" and vtxt.isdigit() and int(vtxt) < len(shared):
                                        val = shared[int(vtxt)]
                                    else:
                                        val = vtxt
                                    break
                        vals.append(val)
                    rows.append(vals)
                    if len(rows) >= 6:
                        break
                headers = rows[0] if rows else []
                data_rows = rows[1:6] if len(rows) > 1 else []
                sheets_out.append({"name": name, "headers": headers, "rows": data_rows})
        return {"sheets": sheets_out}

    async def read_bytes(self, file_handle: str, offset: int = 0, length=None):
        _, raw = self._sim._handles[file_handle]
        chunk = raw[offset : offset + length] if length else raw[offset:]
        next_off = offset + len(chunk)
        return {"data": chunk, "bytes_read": len(chunk), "next_offset": next_off, "eof": next_off >= len(raw)}

    async def private_put(self, key: str, data):
        self._sim._maybe_raise("files")
        raw = data.encode("utf-8") if isinstance(data, str) else bytes(data)
        self._sim._private_files[key] = raw
        return {"stored": True, "key": key, "size_bytes": len(raw)}

    async def preview_zip(self, file_handle: str):
        """Fase 5 #235: Previsualización acotada de estructura interna de un .zip."""
        self._sim._maybe_raise("files")
        if file_handle not in self._sim._handles:
            raise HostError("E_FILE_HANDLE_EXPIRED", "Handle inexistente.")
        _, raw = self._sim._handles[file_handle]
        with zipfile.ZipFile(io.BytesIO(raw), "r") as zf:
            infos = zf.infolist()
            entries = []
            total_uncomp = 0
            suspicious = 0
            for info in infos[:500]:
                is_susp = info.filename.startswith("/") or ".." in info.filename or "\\" in info.filename
                if is_susp:
                    suspicious += 1
                total_uncomp += info.file_size
                entries.append(
                    {
                        "name": info.filename,
                        "is_dir": info.is_dir(),
                        "compressed_bytes": info.compress_size,
                        "uncompressed_bytes": info.file_size,
                        "suspicious": is_susp,
                    }
                )
            return {
                "entry_count": len(infos),
                "truncated": len(infos) > 500,
                "total_uncompressed_bytes": total_uncomp,
                "suspicious_paths": suspicious,
                "entries": entries,
            }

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

    async def pick_open(
        self,
        extensions: list[str] | None = None,
        multiple: bool = False,
        title: str | None = None,
        max_bytes: int | None = None,
    ):
        """Simula el diálogo nativo de apertura devolviendo los handles registrados."""
        self._sim._maybe_raise("files")
        handles = list(self._sim._handles.items())
        if extensions:
            norm = {e.lower().lstrip(".") for e in extensions}
            handles = [(h, v) for h, v in handles if Path(v[0]).suffix.lower().lstrip(".") in norm]
        if not handles:
            return {"cancelled": True, "files": []} if multiple else {"cancelled": True}

        def _entry(fh: str, item: tuple[str, bytes]) -> dict[str, Any]:
            name, raw = item
            return {
                "file_handle": fh,
                "display_name": name,
                "extension": Path(name).suffix.lower(),
                "size_bytes": len(raw),
            }

        if multiple:
            return {"cancelled": False, "files": [_entry(fh, item) for fh, item in handles]}
        fh, item = handles[0]
        return {"cancelled": False, **_entry(fh, item)}

    async def pick_save(
        self,
        suggested_name: str,
        extensions: list[str] | None = None,
        title: str | None = None,
        max_bytes: int | None = None,
    ):
        """Simula el diálogo nativo de guardado creando un write_handle en memoria."""
        self._sim._maybe_raise("files")
        wmap = getattr(self._sim, "_write_handles", {})
        wh = f"wh_{len(wmap) + 1}"
        wmap[wh] = {"suggested_name": suggested_name, "buf": bytearray(), "max_bytes": max_bytes}
        self._sim._write_handles = wmap
        return {"cancelled": False, "write_handle": wh, "suggested_name": suggested_name}

    async def write_text(self, write_handle: str, text: str, offset: int | None = None):
        return await self.write_bytes(write_handle, text.encode("utf-8"), offset=offset)

    async def write_bytes(self, write_handle: str, data: bytes, offset: int | None = None):
        self._sim._maybe_raise("files")
        wmap = getattr(self._sim, "_write_handles", {})
        entry = wmap.get(write_handle)
        if entry is None:
            raise HostError("E_FILE_HANDLE_EXPIRED", "write_handle inexistente.")
        buf: bytearray = entry["buf"]
        raw = bytes(data)
        pos = len(buf) if offset is None else max(0, int(offset))
        end = pos + len(raw)
        max_b = entry.get("max_bytes")
        if max_b is not None and end > int(max_b):
            raise HostError("E_QUOTA_EXCEEDED", "Se superó el límite max_bytes del write_handle.")
        if end > len(buf):
            buf.extend(b"\x00" * (end - len(buf)))
        buf[pos:end] = raw
        return {"bytes_written": len(raw), "total_bytes": len(buf)}

    async def commit_save(self, write_handle: str):
        self._sim._maybe_raise("files")
        wmap = getattr(self._sim, "_write_handles", {})
        entry = wmap.pop(write_handle, None)
        if entry is None:
            raise HostError("E_FILE_HANDLE_EXPIRED", "write_handle inexistente o ya confirmado.")
        saved_map = getattr(self._sim, "_saved_outputs", {})
        saved_map[entry["suggested_name"]] = bytes(entry["buf"])
        self._sim._saved_outputs = saved_map
        return {"committed": True, "size_bytes": len(entry["buf"]), "suggested_name": entry["suggested_name"]}

    async def copy_to_profile_asset(self, file_handle: str, asset_slot: str):
        self._sim._maybe_raise("files")
        if file_handle not in self._sim._handles:
            raise HostError("E_FILE_HANDLE_EXPIRED", "Handle inexistente.")
        name, raw = self._sim._handles[file_handle]
        assets = getattr(self._sim, "_profile_assets", {})
        assets[asset_slot] = raw
        self._sim._profile_assets = assets
        return {"stored": True, "slot": asset_slot, "source_name": name, "size_bytes": len(raw)}

    async def folder_list_granted(self):
        meta = getattr(self._sim, "_folder_meta", {})
        items = [
            {"folder_id": fid, "display_name": m.get("display_name", fid), "read_only": bool(m.get("read_only", True))}
            for fid, m in sorted(meta.items())
        ]
        return {"folders": items}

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
        res = {"ok": True}
        self._sim._record_call("ui", "notify", {"level": level, "message": message}, res)
        return res


class _SimExchange:
    def __init__(self, sim: SimulatedHost):
        self._sim = sim

    async def list_linked_feeds(self, schema: str | None = None) -> dict[str, Any]:
        feeds = []
        for f in self._sim._exchange_feeds.values():
            if schema is not None and f["schema"] != schema:
                continue
            feeds.append({
                "link_id": f["link_id"],
                "schema": f["schema"],
                "label": f["label"],
                "status": f["status"],
                "columns": list(f["columns"]),
                "filterable_fields": list(f["filterable_fields"]),
                "searchable_fields": list(f["searchable_fields"]),
                "max_rows": f["max_rows"],
            })
        return {"feeds": feeds}

    async def describe_feed(self, link_id: str) -> dict[str, Any]:
        f = self._sim._exchange_feeds.get(link_id)
        if not f:
            raise HostError("E_LINK_NOT_FOUND", f"Vínculo no encontrado: {link_id}")
        return {
            "link_id": f["link_id"],
            "schema": f["schema"],
            "label": f["label"],
            "status": f["status"],
            "columns": list(f["columns"]),
            "filterable_fields": list(f["filterable_fields"]),
            "searchable_fields": list(f["searchable_fields"]),
            "max_rows": f["max_rows"],
            "mode": f["mode"],
        }

    async def query_feed(
        self,
        link_id: str,
        filters: list[dict[str, Any]] | None = None,
        search: str | None = None,
        order_by: str | None = None,
        order_dir: str | None = None,
        limit: int | None = None,
        offset: int | None = None,
    ) -> dict[str, Any]:
        self._sim._maybe_raise("exchange")
        f = self._sim._exchange_feeds.get(link_id)
        if not f:
            raise HostError("E_LINK_NOT_FOUND", f"Vínculo no encontrado: {link_id}")
        if f["status"] == "paused":
            raise HostError("E_LINK_PAUSED", "Este vínculo está pausado.", recoverable=True)

        cols: list[str] = f["columns"]
        col_idx = {c: i for i, c in enumerate(cols)}
        rows: list[list[Any]] = [list(r) for r in f["rows"]]

        for flt in list(filters or []):
            field = str(flt.get("field", ""))
            op = str(flt.get("op", ""))
            val = flt.get("value")
            if field not in f["filterable_fields"]:
                raise HostError("E_INVALID_PARAMS", f"Campo no filtrable: {field}")
            idx = col_idx[field]
            if op == "eq":
                rows = [r for r in rows if r[idx] == val]
            elif op == "neq":
                rows = [r for r in rows if r[idx] != val]
            elif op == "gt":
                rows = [r for r in rows if r[idx] is not None and r[idx] > val]
            elif op == "gte":
                rows = [r for r in rows if r[idx] is not None and r[idx] >= val]
            elif op == "lt":
                rows = [r for r in rows if r[idx] is not None and r[idx] < val]
            elif op == "lte":
                rows = [r for r in rows if r[idx] is not None and r[idx] <= val]
            elif op == "contains":
                needle = str(val).lower()
                rows = [r for r in rows if r[idx] is not None and needle in str(r[idx]).lower()]
            elif op == "in":
                if not isinstance(val, list):
                    raise HostError("E_INVALID_PARAMS", "Operador 'in' requiere lista.")
                rows = [r for r in rows if r[idx] in val]
            else:
                raise HostError("E_INVALID_PARAMS", f"Operador no soportado: {op}")

        if search and search.strip():
            if not f["searchable_fields"]:
                raise HostError("E_INVALID_PARAMS", "Fuente sin searchable_fields.")
            q = search.strip().lower()
            s_idxs = [col_idx[sf] for sf in f["searchable_fields"]]
            rows = [r for r in rows if any(r[i] is not None and q in str(r[i]).lower() for i in s_idxs)]

        if order_by:
            if order_by not in col_idx:
                raise HostError("E_INVALID_PARAMS", f"Campo de orden inválido: {order_by}")
            oidx = col_idx[order_by]
            rev = (order_dir or "asc").lower() == "desc"
            rows.sort(key=lambda r: (r[oidx] is None, r[oidx]), reverse=rev)

        eff_max = min(int(f["max_rows"]), 500)
        lim = min(int(limit if limit is not None else eff_max), eff_max)
        off = int(offset or 0)
        window = rows[off : off + lim + 1]
        truncated = len(window) > lim
        page = window[:lim]
        return {
            "columns": list(cols),
            "rows": page,
            "truncated": truncated,
            "total_returned": len(page),
            "next_offset": (off + len(page)) if (truncated and len(page) > 0) else None,
        }

    async def request_link(self, schema: str, reason: str | None = None) -> dict[str, Any]:
        chosen = self._sim._exchange_powerbox_choices.get(schema)
        if chosen and chosen in self._sim._exchange_feeds:
            return {"linked": True, "link_id": chosen}
        return {"linked": False}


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
    mod.exchange = sim.exchange  # type: ignore[attr-defined]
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


async def fuzz_run_action(
    run_action_fn: Callable[[str, dict[str, Any]], Any],
    actions: list[str],
    extra_keys: list[str] | None = None,
) -> dict[str, Any]:
    """Fase 9 #448: Generador de fuzzing para `run_action` (payloads vacíos, nulos, strings largos y tipos raros)."""
    keys = list(extra_keys or ["id", "titulo", "texto", "monto", "fecha", "query"])
    payloads: list[tuple[str, dict[str, Any]]] = [
        ("empty", {}),
        ("all_none", {k: None for k in keys}),
        ("empty_strings", {k: "" for k in keys}),
        ("long_strings", {k: "A" * 10_000 for k in keys}),
        ("negative_and_zero", {k: -999999.99 for k in keys}),
        ("sql_injection_probe", {k: "'; DROP TABLE notas; --" for k in keys}),
        ("nested_unexpected", {k: {"nested": [1, None, True]} for k in keys}),
    ]
    cases_run = 0
    crashes: list[dict[str, str]] = []
    for act in actions:
        for case_name, pl in payloads:
            cases_run += 1
            try:
                res = run_action_fn(act, dict(pl))
                if hasattr(res, "__await__"):
                    await res
            except HostError:
                # Expected controlled HostError is acceptable during fuzzing
                pass
            except Exception as exc:  # noqa: BLE001 — el fuzzer debe capturar cualquier excepción inesperada de run_action
                crashes.append(
                    {
                        "action": act,
                        "case": case_name,
                        "error_type": type(exc).__name__,
                        "message": str(exc),
                    }
                )
    return {
        "tested_actions": len(actions),
        "cases_run": cases_run,
        "crashes": crashes,
        "ok": len(crashes) == 0,
    }


# Fase 4 #199: Fixture reutilizable de pytest (`palta_host`) con fallback seguro si pytest no está instalado
def _palta_host_generator():
    with install_simulator() as sim:
        yield sim


try:
    import pytest as _pytest  # type: ignore[import-not-found]

    palta_host = _pytest.fixture(_palta_host_generator)
except ImportError:
    palta_host = _palta_host_generator
    palta_host.__doc__ = (
        "Fixture de pytest `palta_host` (en entornos sin pytest se puede usar como generador "
        "o mediante `with install_simulator() as sim:`)."
    )
