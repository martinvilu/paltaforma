#!/usr/bin/env python3
"""
CLI para desarrolladores de paltaforma (QoL #91, #94, #100 + Fase 1 #46, #47, #50).

Comandos:
  python3 scripts/paltaforma-cli.py new <nombre> [--template basica|crud-sqlite|reportes-typst|iframe-sandbox] [--id org.ejemplo.miapp] [--dir ruta]
  python3 scripts/paltaforma-cli.py check <carpeta_modulo>
  python3 scripts/paltaforma-cli.py pack <carpeta_modulo> [--out paquete.palta]
  python3 scripts/paltaforma-cli.py docs <carpeta_modulo> [--out FICHA.md]
"""

from __future__ import annotations

import argparse
import ast
import asyncio
import hashlib
import html as html_lib
import importlib.util
import json
import os
import random
import re
import shutil
import sqlite3
import struct
import subprocess
import sys
import time
import tomllib
import zipfile
import zlib
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
RUNTIME_LOCK_PATH = REPO_ROOT / "src-tauri" / "runtime-lock.json"

MODULE_ID_RE = re.compile(r"^[a-z0-9]+(\.[a-z0-9-]+){2,}$")
SEMVER_RE = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$")
PKG_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]+")
MAX_ICON_BYTES = 128 * 1024
MAX_PACKAGE_COMPRESSED_BYTES = 10 * 1024 * 1024
MAX_PACKAGE_UNCOMPRESSED_BYTES = 50 * 1024 * 1024
MAX_PACKAGE_FILES = 1000
REPRODUCIBLE_ZIP_DATE = (2026, 1, 1, 0, 0, 0)
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
IGNORED_DIR_NAMES = {"__pycache__", ".git", ".venv", "node_modules", ".pytest_cache"}
IGNORED_FILE_SUFFIXES = {".pyc", ".pyo", ".palta"}
VALID_TEMPLATES = ("basica", "crud-sqlite", "reportes-typst", "iframe-sandbox")


def make_solid_png(width: int = 64, height: int = 64, rgb: tuple[int, int, int] = (45, 106, 79)) -> bytes:
    """Genera un PNG RGBA válido en Python puro (sin dependencias externas)."""
    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack("!I", len(data)) + tag + data + struct.pack("!I", crc)

    raw_rows = bytearray()
    pixel = bytes([rgb[0], rgb[1], rgb[2], 255])
    row = b"\x00" + pixel * width
    for _ in range(height):
        raw_rows.extend(row)

    ihdr = struct.pack("!IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (
        PNG_SIGNATURE
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw_rows), level=6))
        + chunk(b"IEND", b"")
    )


def slugify(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return s or "mi-app"


def cmd_new(args: argparse.Namespace) -> int:
    name = args.name.strip()
    slug = slugify(name)
    template = getattr(args, "template", "crud-sqlite") or "crud-sqlite"
    module_id = args.id or f"org.ejemplo.{slug}"
    if not MODULE_ID_RE.match(module_id):
        print(f"Error: module.id inválido '{module_id}' (usá formato DNS inverso, ej. org.ejemplo.{slug}).", file=sys.stderr)
        return 1

    target = Path(args.dir).resolve() if args.dir else (Path.cwd() / slug)
    if target.exists() and any(target.iterdir()):
        print(f"Error: la carpeta destino '{target}' ya existe y no está vacía.", file=sys.stderr)
        return 1

    (target / "assets").mkdir(parents=True, exist_ok=True)
    (target / "assets" / "icon.png").write_bytes(make_solid_png())

    if template == "basica":
        manifest = f'''[module]
id = "{module_id}"
name = "{name}"
summary = "Aplicación básica generada con paltaforma-cli."
category = "Utilidades"
keywords = ["{slug}", "paltaforma"]
version = "0.1.0"
min_host_version = "0.3.0"
entry = "main.py"
icon = "assets/icon.png"
supports_profiles = true

[runtime]
python_api = "3.12"
dependencies = []

[ui]
mode = "declarative"
'''
        main_py = f'''async def init():
    return None


async def get_ui_schema():
    return {{
        "views": [
            {{
                "id": "inicio",
                "title": "Inicio",
                "type": "markdown",
                "content": "# {name}\\n\\nAplicación mínima sin permisos externos lista para extender.",
            }},
            {{
                "id": "saludo",
                "title": "Saludo",
                "type": "form",
                "action": "saludar",
                "submit_label": "Ejecutar",
                "input_schema": {{
                    "type": "object",
                    "required": ["texto"],
                    "properties": {{
                        "texto": {{"type": "string", "title": "Mensaje", "minLength": 1}}
                    }},
                }},
            }},
        ]
    }}


async def run_action(action: str, payload: dict):
    if action == "saludar":
        msg = str(payload.get("texto", "")).strip()
        return {{"type": "notification", "level": "success", "message": f"Recibido: {{msg}}"}}
    return {{"type": "notification", "level": "warning", "message": f"Acción desconocida: {{action}}"}}
'''
    elif template == "reportes-typst":
        manifest = f'''[module]
id = "{module_id}"
name = "{name}"
summary = "Aplicación de informes PDF/Typst generada con paltaforma-cli."
category = "Informes"
keywords = ["{slug}", "typst", "pdf", "paltaforma"]
version = "0.1.0"
min_host_version = "0.3.0"
entry = "main.py"
icon = "assets/icon.png"
supports_profiles = true

[runtime]
python_api = "3.12"
dependencies = []

[ui]
mode = "declarative"

[permissions.typst]
enabled = true
allowed_templates = ["@platform/report:1.0", "@platform/table:1.0"]
allowed_standards = ["1.7", "a-2b"]
'''
        main_py = f'''async def init():
    return None


async def get_ui_schema():
    return {{
        "views": [
            {{
                "id": "informe",
                "title": "Generar informe PDF",
                "type": "form",
                "action": "previsualizar",
                "submit_label": "Abrir vista previa PDF",
                "input_schema": {{
                    "type": "object",
                    "required": ["titulo"],
                    "properties": {{
                        "titulo": {{"type": "string", "title": "Título del informe", "default": "{name}"}},
                        "resumen": {{"type": "string", "title": "Resumen ejecutivo", "format": "textarea"}},
                    }},
                }},
            }}
        ]
    }}


async def run_action(action: str, payload: dict):
    if action == "previsualizar":
        titulo = str(payload.get("titulo", "{name}")).strip() or "{name}"
        resumen = str(payload.get("resumen", "Documento generado desde paltaforma.")).strip()
        return {{
            "type": "print_preview",
            "template": "@platform/report:1.0",
            "suggested_name": "{slug}-informe.pdf",
            "data": {{
                "title": titulo,
                "subtitle": "Informe generado en entorno local",
                "sections": [{{"heading": "Resumen", "body": resumen}}],
            }},
        }}
    return {{"type": "notification", "level": "warning", "message": f"Acción desconocida: {{action}}"}}
'''
    elif template == "iframe-sandbox":
        (target / "ui").mkdir(parents=True, exist_ok=True)
        manifest = f'''[module]
id = "{module_id}"
name = "{name}"
summary = "Aplicación con interfaz HTML aislada (sandboxed_iframe) generada con paltaforma-cli."
category = "Utilidades"
keywords = ["{slug}", "iframe", "paltaforma"]
version = "0.1.0"
min_host_version = "0.3.0"
entry = "main.py"
icon = "assets/icon.png"
supports_profiles = true

[runtime]
python_api = "3.12"
dependencies = []

[ui]
mode = "sandboxed_iframe"
entry = "ui/index.html"
'''
        main_py = '''async def init():
    return None


async def get_ui_schema():
    return {"views": []}


async def run_action(action: str, payload: dict):
    if action == "ping":
        return {"ok": True, "echo": payload.get("texto", "hola desde Python")}
    return {"ok": False, "error": f"Acción desconocida: {action}"}
'''
        iframe_html = f'''<!doctype html>
<html lang="es-AR">
  <head>
    <meta charset="UTF-8" />
    <title>{name}</title>
    <style>
      body {{ font-family: system-ui, sans-serif; padding: 16px; color: #1b2620; }}
      button {{ padding: 8px 14px; border-radius: 8px; border: 1px solid #2d6a4f; background: #2d6a4f; color: #fff; cursor: pointer; }}
      pre {{ background: #f3f7f4; padding: 12px; border-radius: 8px; }}
    </style>
  </head>
  <body>
    <h1>{name}</h1>
    <p>Interfaz aislada conectada a Python vía <code>window.paltaforma.runAction()</code>.</p>
    <button id="btn-ping" type="button">Probar conexión con Python</button>
    <pre id="out">(sin respuesta todavía)</pre>
    <script>
      document.getElementById("btn-ping").addEventListener("click", async () => {{
        const res = await window.paltaforma.runAction("ping", {{ texto: "¡Hola paltaforma!" }});
        document.getElementById("out").textContent = JSON.stringify(res, null, 2);
      }});
    </script>
  </body>
</html>
'''
        (target / "ui" / "index.html").write_text(iframe_html, encoding="utf-8")
    else:
        # Default: crud-sqlite
        manifest = f'''[module]
id = "{module_id}"
name = "{name}"
summary = "Aplicación generada con paltaforma-cli."
category = "Utilidades"
keywords = ["{slug}", "paltaforma"]
version = "0.1.0"
min_host_version = "0.3.0"
entry = "main.py"
icon = "assets/icon.png"
supports_profiles = true

[runtime]
python_api = "3.12"
dependencies = []

[ui]
mode = "declarative"

[permissions.sqlite.principal]
mode = "read_write"
max_size_mb = 50
'''
        main_py = '''import host


async def init():
    db = host.sqlite("principal")
    await db.migrate(
        1,
        [
            {
                "version": 1,
                "sql": """
                    CREATE TABLE IF NOT EXISTS notas (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        titulo TEXT NOT NULL,
                        creado_en TEXT DEFAULT (datetime('now'))
                    );
                """,
            }
        ],
    )


async def get_ui_schema():
    return {
        "views": [
            {
                "id": "nueva",
                "title": "Nueva nota",
                "type": "form",
                "action": "crear_nota",
                "submit_label": "Guardar nota",
                "input_schema": {
                    "type": "object",
                    "required": ["titulo"],
                    "properties": {
                        "titulo": {"type": "string", "title": "Título", "minLength": 2}
                    },
                },
            },
            {
                "id": "listado",
                "title": "Listado",
                "type": "data_table",
                "data_action": "listar_notas",
            },
        ]
    }


async def run_action(action: str, payload: dict):
    db = host.sqlite("principal")
    if action == "crear_nota":
        titulo = str(payload.get("titulo", "")).strip()
        await db.execute("INSERT INTO notas (titulo) VALUES (?1)", [titulo])
        return {
            "type": "notification",
            "level": "success",
            "message": f"Nota '{titulo}' guardada.",
            "refresh_views": ["listado"],
        }
    if action == "listar_notas":
        res = await db.query("SELECT id, titulo, creado_en FROM notas ORDER BY id DESC")
        return {
            "type": "table",
            "columns": ["ID", "Título", "Creado"],
            "rows": res["rows"],
        }
    return {"type": "notification", "level": "warning", "message": f"Acción desconocida: {action}"}
'''

    (target / "module.toml").write_text(manifest, encoding="utf-8")
    # Fase 7 #349: Optional multi-file package layout (`src/*.py`)
    if getattr(args, "multi_file", False):
        src_dir = target / "src"
        src_dir.mkdir(parents=True, exist_ok=True)
        (src_dir / "__init__.py").write_text(
            '"""Submódulos internos de la aplicación."""\n', encoding="utf-8"
        )
        (src_dir / "helpers.py").write_text(
            '''"""Funciones auxiliares de negocio desacopladas de main.py."""


def normalizar_texto(raw: str) -> str:
    return " ".join(str(raw or "").strip().split())
''',
            encoding="utf-8",
        )
        main_py = "from src.helpers import normalizar_texto\n\n" + main_py

    (target / "main.py").write_text(main_py, encoding="utf-8")

    test_py = '''import asyncio
import unittest
from pathlib import Path
import sys

# Agregá sdk/ al sys.path si corrés este test fuera de la raíz del repo
REPO_ROOT = Path(__file__).resolve().parents[1]
if (REPO_ROOT / "sdk").is_dir():
    sys.path.insert(0, str(REPO_ROOT / "sdk"))

from host_simulator import install_simulator


class TestModulo(unittest.TestCase):
    def test_arranque_basico(self):
        async def run():
            with install_simulator():
                import importlib.util
                spec = importlib.util.spec_from_file_location("mod_under_test", Path(__file__).parent / "main.py")
                mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod)
                await mod.init()
                schema = await mod.get_ui_schema()
                self.assertIn("views", schema)
        asyncio.run(run())


if __name__ == "__main__":
    unittest.main()
'''
    (target / "test_app.py").write_text(test_py, encoding="utf-8")

    # Fase 3 #150: Generate pyrightconfig.json pointing to sdk/ for zero-config VS Code autocomplete
    sdk_dir = REPO_ROOT / "sdk"
    try:
        rel_sdk = os.path.relpath(sdk_dir, target).replace("\\", "/")
    except ValueError:
        rel_sdk = str(sdk_dir)
    pyright_cfg = {
        "include": ["."],
        "extraPaths": [rel_sdk, str(sdk_dir)],
        "pythonVersion": "3.12",
        "typeCheckingMode": "basic",
    }
    (target / "pyrightconfig.json").write_text(
        json.dumps(pyright_cfg, indent=2) + "\n", encoding="utf-8"
    )

    # Fase 9 #449: Document pytest-asyncio and coverage.py configuration out of the box
    pyproject_toml = f'''[project]
name = "{slug}"
version = "0.1.0"
requires-python = ">=3.12"

[tool.pytest.ini_options]
asyncio_mode = "auto"
python_files = ["test_*.py"]
addopts = "-q"

[tool.coverage.run]
source = ["."]
omit = ["test_*.py"]

# Comandos sugeridos (Fase 9 #449):
#   pytest --asyncio-mode=auto
#   coverage run -m pytest && coverage report -m
'''
    (target / "pyproject.toml").write_text(pyproject_toml, encoding="utf-8")

    # Fase 6 #298: Optional GitHub Actions CI workflow template (`--ci`)
    if getattr(args, "ci", False):
        wf_dir = target / ".github" / "workflows"
        wf_dir.mkdir(parents=True, exist_ok=True)
        ci_yaml = """name: CI de Paltapp

on:
  push:
  pull_request:

jobs:
  validate-and-pack:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: "3.12"
      - name: Validar manifiesto y seguridad (--strict)
        run: python3 scripts/paltaforma-cli.py check . --strict
      - name: Ejecutar pruebas unitarias con host_simulator
        run: python3 scripts/paltaforma-cli.py test .
      - name: Empaquetar .palta reproducible
        run: python3 scripts/paltaforma-cli.py pack .
"""
        (wf_dir / "paltaforma-ci.yml").write_text(ci_yaml, encoding="utf-8")
        print(f"Workflow CI generado ✓ {wf_dir / 'paltaforma-ci.yml'}")

    # Fase 10 #496: Optional VS Code tasks & settings configuration (`--vscode`)
    if getattr(args, "vscode", False):
        vsc_dir = target / ".vscode"
        vsc_dir.mkdir(parents=True, exist_ok=True)
        cli_rel = str(REPO_ROOT / "scripts" / "paltaforma-cli.py")
        schema_rel = str(REPO_ROOT / "sdk" / "module-manifest.schema.json")
        vsc_settings = {
            "python.analysis.extraPaths": [rel_sdk, str(sdk_dir)],
            "evenBetterToml.schema.associations": {
                ".*module\\.toml$": schema_rel
            },
            "files.exclude": {"**/__pycache__": True},
        }
        vsc_tasks = {
            "version": "2.0.0",
            "tasks": [
                {
                    "label": "paltaforma: check (--strict)",
                    "type": "shell",
                    "command": "python3",
                    "args": [cli_rel, "check", "${workspaceFolder}", "--strict"],
                    "group": "test",
                },
                {
                    "label": "paltaforma: test",
                    "type": "shell",
                    "command": "python3",
                    "args": [cli_rel, "test", "${workspaceFolder}"],
                    "group": {"kind": "test", "isDefault": True},
                },
                {
                    "label": "paltaforma: pack (.palta)",
                    "type": "shell",
                    "command": "python3",
                    "args": [cli_rel, "pack", "${workspaceFolder}"],
                    "group": "build",
                },
                {
                    "label": "paltaforma: docs",
                    "type": "shell",
                    "command": "python3",
                    "args": [cli_rel, "docs", "${workspaceFolder}"],
                },
            ],
        }
        (vsc_dir / "settings.json").write_text(
            json.dumps(vsc_settings, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )
        (vsc_dir / "tasks.json").write_text(
            json.dumps(vsc_tasks, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )
        print(f"Configuración VS Code generada ✓ {vsc_dir / 'tasks.json'}")

    print(f"Módulo '{name}' (plantilla '{template}') creado en: {target}")
    print(f"Podés validarlo con: python3 scripts/paltaforma-cli.py check {target}")
    print(f"Y empaquetarlo con:  python3 scripts/paltaforma-cli.py pack {target}")
    return 0


def iter_package_files(mod_dir: Path) -> list[Path]:
    """Devuelve archivos empaquetables en orden determinístico (excluyendo basura/temporales)."""
    files: list[Path] = []
    for p in sorted(mod_dir.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(mod_dir)
        if any(part in IGNORED_DIR_NAMES or part.startswith(".") for part in rel.parts):
            continue
        if p.suffix.lower() in IGNORED_FILE_SUFFIXES:
            continue
        files.append(p)
    return files


def load_allowed_packages() -> set[str]:
    if not RUNTIME_LOCK_PATH.is_file():
        return set()
    data = json.loads(RUNTIME_LOCK_PATH.read_text(encoding="utf-8"))
    return {p.lower().replace("_", "-") for p in data.get("allowed_packages", [])}


def validate_module_dir(mod_dir: Path) -> tuple[list[str], list[str], dict | None]:
    errors: list[str] = []
    warnings: list[str] = []

    manifest_path = mod_dir / "module.toml"
    if not manifest_path.is_file():
        return [f"Falta module.toml en '{mod_dir}'."], warnings, None

    try:
        manifest = tomllib.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, tomllib.TOMLDecodeError) as exc:
        return [f"module.toml inválido: {exc}"], warnings, None

    mod = manifest.get("module") or {}
    mod_id = str(mod.get("id", ""))
    version = str(mod.get("version", ""))
    min_host = str(mod.get("min_host_version", ""))
    entry = str(mod.get("entry", ""))

    if not MODULE_ID_RE.match(mod_id):
        errors.append(f"module.id inválido: '{mod_id}' (se requiere DNS inverso con al menos 3 segmentos).")
    if not SEMVER_RE.match(version):
        errors.append(f"module.version no es SemVer válido: '{version}'.")
    if not SEMVER_RE.match(min_host):
        errors.append(f"module.min_host_version no es SemVer válido: '{min_host}'.")
    if not entry or ".." in entry or entry.startswith("/"):
        errors.append(f"module.entry inválido: '{entry}'.")
    elif not (mod_dir / entry).is_file():
        errors.append(f"El archivo de entrada '{entry}' no existe en '{mod_dir}'.")

    icon = mod.get("icon")
    if icon:
        icon_path = mod_dir / str(icon)
        if not icon_path.is_file():
            errors.append(f"El ícono declarado '{icon}' no existe.")
        else:
            raw = icon_path.read_bytes()
            if len(raw) > MAX_ICON_BYTES:
                errors.append(f"El ícono '{icon}' supera el límite de 128 KB ({len(raw)} bytes).")
            if not raw.startswith(PNG_SIGNATURE):
                errors.append(f"El ícono '{icon}' no tiene firma PNG válida.")
    else:
        warnings.append("No se declaró module.icon (recomendado: assets/icon.png).")

    ui = manifest.get("ui") or {}
    ui_mode = str(ui.get("mode", "declarative"))
    if ui_mode not in ("declarative", "sandboxed_iframe"):
        errors.append(f"ui.mode inválido: '{ui_mode}'.")
    if ui_mode == "sandboxed_iframe":
        ui_entry = str(ui.get("entry", ""))
        if not ui_entry or not (mod_dir / ui_entry).is_file():
            errors.append(f"ui.mode='sandboxed_iframe' requiere ui.entry válido ('{ui_entry}').")

    runtime = manifest.get("runtime") or {}
    allowed_pkgs = load_allowed_packages()
    for dep in runtime.get("dependencies", []):
        m = PKG_NAME_RE.match(str(dep).strip())
        if not m:
            errors.append(f"Dependencia malformada: '{dep}'.")
            continue
        norm = m.group(0).lower().replace("_", "-")
        if allowed_pkgs and norm not in allowed_pkgs:
            errors.append(f"Dependencia '{dep}' ('{norm}') no está en runtime-lock.json.")

    perms = manifest.get("permissions") or {}
    if "llm" in perms or "crypto" in perms:
        errors.append("Permisos prohibidos detectados (native.llm / native.crypto no existen en paltaforma).")

    # Fase 4 (SPEC.md §12.4): Validate [permissions.exchange] and [exchange.feeds.*]
    ex_schema_re = re.compile(r"^[a-z0-9][a-z0-9._-]*\.[a-z0-9._-]+/v[1-9][0-9]*$")
    sql_ident_re = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
    feed_id_re = re.compile(r"^[a-z0-9_-]{1,64}$")
    std_required_cols = {
        "palta.contact/v1": ("id", "display_name"),
        "palta.transaction/v1": ("id", "date", "concept", "amount", "currency"),
        "palta.note/v1": ("id", "title", "markdown"),
    }

    ex_perm = perms.get("exchange")
    if ex_perm is not None:
        consumes = ex_perm.get("consumes") or []
        if not isinstance(consumes, list) or not consumes:
            errors.append("[permissions.exchange].consumes debe declarar al menos un esquema.")
        else:
            for sc in consumes:
                if not ex_schema_re.match(str(sc)) or ".." in str(sc):
                    errors.append(f"Esquema inválido en [permissions.exchange].consumes: '{sc}'.")
        max_links = int(ex_perm.get("max_links", 5))
        if max_links < 1 or max_links > 20:
            errors.append(f"[permissions.exchange].max_links debe estar entre 1 y 20 (recibido: {max_links}).")

    ex_sec = manifest.get("exchange") or {}
    ex_feeds = ex_sec.get("feeds") or {}
    sqlite_perms = perms.get("sqlite") or {}
    if isinstance(ex_feeds, dict):
        for fid, fdecl in ex_feeds.items():
            if not feed_id_re.match(str(fid)):
                errors.append(f"Identificador de fuente inválido en [exchange.feeds]: '{fid}'.")
            sc = str(fdecl.get("schema", ""))
            if not ex_schema_re.match(sc) or ".." in sc:
                errors.append(f"Esquema inválido en [exchange.feeds.{fid}]: '{sc}'.")
            mode = str(fdecl.get("mode", "sqlite_view"))
            if mode not in ("sqlite_view", "python"):
                errors.append(f"Modo inválido en [exchange.feeds.{fid}]: '{mode}'.")
            cols = fdecl.get("columns") or []
            if not isinstance(cols, list) or not cols or len(cols) > 64:
                errors.append(f"[exchange.feeds.{fid}].columns debe declarar entre 1 y 64 columnas.")
            else:
                seen_cols: set[str] = set()
                for c in cols:
                    cs = str(c)
                    if not sql_ident_re.match(cs):
                        errors.append(f"Identificador de columna inválido '{cs}' en [exchange.feeds.{fid}].")
                    if cs in seen_cols:
                        errors.append(f"Columna duplicada '{cs}' en [exchange.feeds.{fid}].")
                    seen_cols.add(cs)
                for req_c in std_required_cols.get(sc, ()):
                    if req_c not in seen_cols:
                        errors.append(
                            f"El esquema estándar '{sc}' en [exchange.feeds.{fid}] requiere la columna '{req_c}'."
                        )
                for ff in fdecl.get("filterable_fields") or []:
                    if str(ff) not in seen_cols:
                        errors.append(f"filterable_fields '{ff}' en [exchange.feeds.{fid}] no figura en columns.")
                for sf in fdecl.get("searchable_fields") or []:
                    if str(sf) not in seen_cols:
                        errors.append(f"searchable_fields '{sf}' en [exchange.feeds.{fid}] no figura en columns.")
            max_rows = int(fdecl.get("max_rows", 500))
            if max_rows < 1 or max_rows > 500:
                errors.append(f"[exchange.feeds.{fid}].max_rows debe estar entre 1 y 500.")
            if mode == "sqlite_view":
                db_alias = str(fdecl.get("db", ""))
                view_name = str(fdecl.get("view", ""))
                if not db_alias or db_alias not in sqlite_perms:
                    errors.append(
                        f"[exchange.feeds.{fid}] (sqlite_view) referencia una base no declarada: '{db_alias}'."
                    )
                if not view_name or not sql_ident_re.match(view_name):
                    errors.append(f"Identificador de vista inválido en [exchange.feeds.{fid}]: '{view_name}'.")

    # Fase 3 #147: Permission coverage check scanning Python sources for undeclared host.* calls
    py_sources = ""
    for pyf in sorted(mod_dir.rglob("*.py")):
        if pyf.name.startswith("test_"):
            continue
        try:
            py_sources += "\n" + pyf.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            pass
    if py_sources:
        if "host.net." in py_sources and "net" not in perms:
            warnings.append("El código Python invoca host.net.* pero falta [permissions.net] en module.toml.")
        if ("host.reports." in py_sources or "host.typst." in py_sources) and "typst" not in perms:
            warnings.append("El código Python invoca host.reports.* pero falta [permissions.typst] en module.toml.")
        if "host.sqlite(" in py_sources and "sqlite" not in perms:
            warnings.append("El código Python invoca host.sqlite() pero falta [permissions.sqlite.*] en module.toml.")
        if "host.files." in py_sources and "files" not in perms and "folders" not in perms:
            warnings.append("El código Python invoca host.files.* pero falta [permissions.files] en module.toml.")
        if "host.sidecar." in py_sources and "sidecar" not in perms:
            warnings.append("El código Python invoca host.sidecar.* pero falta [permissions.sidecar] en module.toml.")
        if "host.exchange." in py_sources and "exchange" not in perms:
            warnings.append("El código Python invoca host.exchange.* pero falta [permissions.exchange] en module.toml.")

    # Fase 4 #198: Validar textos en español rioplatense y claves faltantes en get_ui_schema()
    if ui_mode == "declarative" and entry and (mod_dir / entry).is_file():
        schema_warnings = inspect_module_ui_schema_warnings(mod_dir, entry, mod)
        warnings.extend(schema_warnings)

    # Fase 5 #246: Validador de seguridad estática AST para archivos Python del módulo
    warnings.extend(inspect_python_security_warnings(mod_dir))

    # Fase 9 #450: Check min_host_version compatibility against Phase 2/3/Exchange/Sidecar APIs used
    def _semver_tuple(v: str) -> tuple[int, int, int] | None:
        m = re.match(r"^(\d+)\.(\d+)\.(\d+)", v.strip())
        return (int(m.group(1)), int(m.group(2)), int(m.group(3))) if m else None

    min_ver_t = _semver_tuple(min_host)
    if min_ver_t is not None:
        req_ver = (0, 1, 0)
        req_reasons: list[str] = []
        if "sidecar" in perms or "folders" in perms or ui_mode == "sandboxed_iframe":
            req_ver = max(req_ver, (0, 3, 0))
            req_reasons.append("Fase 3 (sidecars/carpetas/sandboxed_iframe)")
        if "exchange" in perms or bool(ex_feeds) or "host.exchange." in py_sources:
            req_ver = max(req_ver, (0, 3, 0))
            req_reasons.append("Intercambio mediado (host.exchange)")
        if "export_batch" in py_sources or "preview_xlsx" in py_sources or "preview_zip" in py_sources:
            req_ver = max(req_ver, (0, 3, 0))
            req_reasons.append("APIs avanzadas (export_batch/preview_xlsx/preview_zip)")
        if min_ver_t < req_ver and req_reasons:
            warnings.append(
                f"Compatibilidad (#450): min_host_version='{min_host}' es menor a '{req_ver[0]}.{req_ver[1]}.{req_ver[2]}' "
                f"requerida por {', '.join(req_reasons)}."
            )

    # Fase 7 #347: Validador de migraciones SQLite en memoria + PRAGMA foreign_key_check
    if perms.get("sqlite") and entry and (mod_dir / entry).is_file():
        mig_errors, mig_warnings = validate_sqlite_migrations(mod_dir, entry)
        errors.extend(mig_errors)
        warnings.extend(mig_warnings)

    # Fase 1 #50: Validate total uncompressed size & file count against host package limits
    pkg_files = iter_package_files(mod_dir)
    total_uncompressed = sum(p.stat().st_size for p in pkg_files)
    file_count = len(pkg_files)
    if file_count > MAX_PACKAGE_FILES:
        errors.append(
            f"El paquete supera el máximo de {MAX_PACKAGE_FILES} archivos ({file_count} archivos)."
        )
    elif file_count > int(MAX_PACKAGE_FILES * 0.8):
        warnings.append(
            f"El paquete tiene {file_count} archivos (cerca del límite de {MAX_PACKAGE_FILES})."
        )
    if total_uncompressed > MAX_PACKAGE_UNCOMPRESSED_BYTES:
        mb = total_uncompressed / (1024 * 1024)
        errors.append(
            f"El tamaño total descomprimido supera el límite de 50 MB ({mb:.2f} MB)."
        )
    elif total_uncompressed > int(MAX_PACKAGE_UNCOMPRESSED_BYTES * 0.8):
        mb = total_uncompressed / (1024 * 1024)
        warnings.append(
            f"El tamaño total descomprimido es de {mb:.2f} MB (cerca del límite de 50 MB)."
        )

    return errors, warnings, manifest


def cmd_check(args: argparse.Namespace) -> int:
    mod_dir = Path(args.dir).resolve()
    errors, warnings, manifest = validate_module_dir(mod_dir)
    for w in warnings:
        print(f"AVISO: {w}")
    if errors:
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        return 1
    # Fase 5 #247: --strict mode fails CI/CD whenever warnings exist
    if getattr(args, "strict", False) and warnings:
        print(
            f"ERROR (--strict): Se encontraron {len(warnings)} advertencia(s) que impiden aprobar el chequeo estricto.",
            file=sys.stderr,
        )
        return 1
    assert manifest is not None
    mod = manifest["module"]
    pkg_files = iter_package_files(mod_dir)
    total_bytes = sum(p.stat().st_size for p in pkg_files)
    print(
        f"OK ✓ {mod['name']} ({mod['id']} v{mod['version']}) pasó todas las validaciones "
        f"({len(pkg_files)} archivo(s), {total_bytes / 1024:.1f} KB descomprimidos)."
    )
    return 0


def cmd_pack(args: argparse.Namespace) -> int:
    """Fase 1 #46 + Fase 6 #297: Valida y empaqueta un módulo como .palta reproducible (con modo --dev)."""
    mod_dir = Path(args.dir).resolve()
    errors, warnings, manifest = validate_module_dir(mod_dir)
    for w in warnings:
        print(f"AVISO: {w}")
    if errors or manifest is None:
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        return 1

    mod = manifest["module"]
    # Fase 6 #297: --dev executes get_ui_schema() in host_simulator to fail fast on broken views
    if getattr(args, "dev", False) and (manifest.get("ui") or {}).get("mode", "declarative") == "declarative":
        entry = str(mod.get("entry") or "main.py")
        try:
            schema, _ = load_module_schema_in_simulator(mod_dir, entry)
        except Exception as exc:  # noqa: BLE001 — ejecuta código arbitrario de módulo de usuario
            print(f"ERROR (--dev): Falló get_ui_schema() en el simulador: {exc}", file=sys.stderr)
            return 1
        if not isinstance(schema, dict) or not isinstance(schema.get("views"), list):
            print("ERROR (--dev): get_ui_schema() debe devolver {'views': [...]}.", file=sys.stderr)
            return 1
        print(f"Schema verificado en simulador (--dev) ✓ ({len(schema['views'])} vista/s)")

    slug = slugify(str(mod.get("name", mod_dir.name)))
    version = str(mod.get("version", "0.1.0"))
    suffix = "-dev.palta" if getattr(args, "dev", False) else ".palta"
    out_path = (
        Path(args.out).resolve()
        if args.out
        else (mod_dir.parent / f"{slug}-{version}{suffix}")
    )
    out_path.parent.mkdir(parents=True, exist_ok=True)

    pkg_files = iter_package_files(mod_dir)
    comp_lvl = 1 if getattr(args, "dev", False) else 9
    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=comp_lvl) as zf:
        for fpath in pkg_files:
            rel_posix = fpath.relative_to(mod_dir).as_posix()
            info = zipfile.ZipInfo(filename=rel_posix, date_time=REPRODUCIBLE_ZIP_DATE)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            zf.writestr(info, fpath.read_bytes())

    compressed_size = out_path.stat().st_size
    if compressed_size > MAX_PACKAGE_COMPRESSED_BYTES:
        mb = compressed_size / (1024 * 1024)
        print(
            f"ERROR: El paquete comprimido supera el límite de 10 MB ({mb:.2f} MB).",
            file=sys.stderr,
        )
        return 1
    if compressed_size > int(MAX_PACKAGE_COMPRESSED_BYTES * 0.8):
        mb = compressed_size / (1024 * 1024)
        print(f"AVISO: El paquete comprimido pesa {mb:.2f} MB (cerca del límite de 10 MB).")

    digest = hashlib.sha256(out_path.read_bytes()).hexdigest()
    print(f"Empaquetado ✓ {out_path}")
    print(f"  Archivos: {len(pkg_files)} · Tamaño .palta: {compressed_size:,} B")
    print(f"  SHA-256:  {digest}")
    return 0


def cmd_test(args: argparse.Namespace) -> int:
    """Fase 2 #97: Ejecuta los tests Python del módulo con sdk/ en PYTHONPATH."""
    mod_dir = Path(args.dir).resolve()
    if not mod_dir.is_dir():
        print(f"ERROR: La carpeta '{mod_dir}' no existe.", file=sys.stderr)
        return 1
    env = os.environ.copy()
    sdk_path = str(REPO_ROOT / "sdk")
    env["PYTHONPATH"] = f"{sdk_path}{os.pathsep}{env['PYTHONPATH']}" if env.get("PYTHONPATH") else sdk_path
    proc = subprocess.run(
        [sys.executable, "-m", "unittest", "discover", "-s", str(mod_dir), "-p", "test_*.py", "-v"],
        env=env,
        check=False,
    )
    return int(proc.returncode)


def cmd_inspect(args: argparse.Namespace) -> int:
    """Fase 2 #98: Inspecciona un paquete .palta mostrando manifiesto, permisos, tamaño y SHA-256."""
    pkg_path = Path(args.file).resolve()
    if not pkg_path.is_file():
        print(f"ERROR: No se encontró el paquete '{pkg_path}'.", file=sys.stderr)
        return 1
    raw_bytes = pkg_path.read_bytes()
    digest = hashlib.sha256(raw_bytes).hexdigest()
    with zipfile.ZipFile(pkg_path, "r") as zf:
        names = zf.namelist()
        if "module.toml" not in names:
            print("ERROR: El paquete .palta no contiene module.toml en la raíz.", file=sys.stderr)
            return 1
        manifest = tomllib.loads(zf.read("module.toml").decode("utf-8"))
        uncompressed = sum(info.file_size for info in zf.infolist())

    mod = manifest.get("module") or {}
    perms = manifest.get("permissions") or {}
    print(f"Paquete: {pkg_path.name}")
    print(f"  Nombre:   {mod.get('name', '?')} ({mod.get('id', '?')}) v{mod.get('version', '?')}")
    print(f"  Resumen:  {mod.get('summary', '')}")
    print(f"  Tamaño:   {len(raw_bytes):,} B comprimido · {uncompressed:,} B descomprimido · {len(names)} archivo(s)")
    print(f"  SHA-256:  {digest}")
    print(f"  Permisos: {', '.join(sorted(perms.keys())) or 'ninguno (solo local)'}")
    return 0


def cmd_registry(args: argparse.Namespace) -> int:
    """Fase 3 #146: Genera un archivo registry.json (y opcionalmente firma minisign) desde una carpeta de .palta."""
    src_dir = Path(args.dir).resolve()
    if not src_dir.is_dir():
        print(f"ERROR: La carpeta '{src_dir}' no existe.", file=sys.stderr)
        return 1
    base_url = (args.base_url or "https://ejemplo.org/paltapps").rstrip("/")
    entries = []
    for pkg in sorted(src_dir.glob("*.palta")):
        raw = pkg.read_bytes()
        digest = hashlib.sha256(raw).hexdigest()
        with zipfile.ZipFile(pkg, "r") as zf:
            if "module.toml" not in zf.namelist():
                continue
            manifest = tomllib.loads(zf.read("module.toml").decode("utf-8"))
        mod = manifest.get("module") or {}
        entries.append(
            {
                "module_id": mod.get("id", ""),
                "name": mod.get("name", pkg.stem),
                "summary": mod.get("summary", ""),
                "version": mod.get("version", "0.1.0"),
                "category": mod.get("category", "General"),
                "min_host_version": mod.get("min_host_version", "0.3.0"),
                "download_url": f"{base_url}/{pkg.name}",
                "sha256": digest,
                "size_bytes": len(raw),
            }
        )
    registry = {
        "schema_version": 1,
        "published_at": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        "modules": entries,
    }
    out_path = Path(args.out).resolve() if args.out else (src_dir / "registry.json")
    out_path.write_text(json.dumps(registry, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Catálogo generado ✓ {out_path} ({len(entries)} paquete(s))")
    if args.sign_key:
        proc = subprocess.run(
            ["minisign", "-Sm", str(out_path), "-s", str(Path(args.sign_key).resolve())],
            check=False,
        )
        if proc.returncode != 0:
            print("AVISO: No se pudo firmar automáticamente con minisign.", file=sys.stderr)
    return 0


def render_module_docs(manifest: dict, lang: str = "es-AR") -> str:
    """Genera la ficha técnica en Markdown (Fase 8 #396: bilingüe es-AR / en)."""
    mod = manifest.get("module") or {}
    runtime = manifest.get("runtime") or {}
    ui = manifest.get("ui") or {}
    perms = manifest.get("permissions") or {}
    is_en = str(lang or "es-AR").lower().startswith("en")

    if is_en:
        lines = [
            f"# Technical Sheet: {mod.get('name', 'Application')}",
            "",
            f"- **Module ID:** `{mod.get('id', '')}`",
            f"- **Version:** `{mod.get('version', '')}` (Min Host: `{mod.get('min_host_version', '')}`)",
            f"- **Category:** {mod.get('category', 'General')}",
            f"- **Summary:** {mod.get('summary', '')}",
            f"- **UI Mode:** `{ui.get('mode', 'declarative')}`",
            f"- **Multiple Profiles:** {'Yes' if mod.get('supports_profiles', True) else 'No'}",
            f"- **Python API:** `{runtime.get('python_api', '3.12')}`",
            f"- **Python Dependencies:** {', '.join(runtime.get('dependencies', [])) or 'None (stdlib + host_sdk only)'}",
            "",
            "## Declared Permissions",
            "",
        ]
        if not perms:
            lines.append("- No special native permissions (memory and UI only).")
        else:
            for alias, cfg in (perms.get("sqlite") or {}).items():
                lines.append(
                    f"- **SQLite (`{alias}`):** mode `{cfg.get('mode', 'read_write')}`, max quota `{cfg.get('max_size_mb', 50)} MB`."
                )
            if "typst" in perms and perms["typst"].get("enabled", True):
                tp = perms["typst"]
                tpls = ", ".join(tp.get("allowed_templates", [])) or "none"
                stds = ", ".join(tp.get("allowed_standards", ["1.7"]))
                lines.append(f"- **Typst/PDF Reports:** templates `{tpls}` · standards `{stds}`.")
            if "net" in perms:
                np = perms["net"]
                hosts = ", ".join(np.get("allowed_hosts", [])) or "none"
                methods = ", ".join(np.get("allowed_methods", ["GET"]))
                lines.append(f"- **HTTPS Network:** hosts `{hosts}` · methods `{methods}` · cache `{np.get('allow_cache', False)}`.")
                if np.get("allowed_local_hosts"):
                    lines.append(f"  - **Local/LAN Network:** {', '.join(np['allowed_local_hosts'])}.")
            if "files" in perms:
                fp = perms["files"]
                lines.append(
                    f"- **Files:** read `{', '.join(fp.get('read_extensions', [])) or 'none'}` · write `{', '.join(fp.get('write_extensions', [])) or 'none'}` · max `{fp.get('max_file_size_mb', 25)} MB`."
                )
            if "folders" in perms:
                flp = perms["folders"]
                lines.append(
                    f"- **Persistent Folders:** up to `{flp.get('max_folders', 1)}` folder(s) · read-only `{flp.get('read_only', True)}`."
                )
            if "sidecar" in perms:
                sp = perms["sidecar"]
                lines.append(
                    f"- **Sidecars:** {', '.join(sp.get('allowed_sidecars', []))} (`{sp.get('trust_level', 'sandboxed')}`)."
                )
        lines.append("")
        return "\n".join(lines)

    lines = [
        f"# Ficha Técnica: {mod.get('name', 'Aplicación')}",
        "",
        f"- **ID del módulo:** `{mod.get('id', '')}`",
        f"- **Versión:** `{mod.get('version', '')}` (Host mínimo: `{mod.get('min_host_version', '')}`)",
        f"- **Categoría:** {mod.get('category', 'General')}",
        f"- **Resumen:** {mod.get('summary', '')}",
        f"- **Modo de interfaz:** `{ui.get('mode', 'declarative')}`",
        f"- **Soporta perfiles múltiples:** {'Sí' if mod.get('supports_profiles', True) else 'No'}",
        f"- **Python API:** `{runtime.get('python_api', '3.12')}`",
        f"- **Dependencias Python:** {', '.join(runtime.get('dependencies', [])) or 'Ninguna (solo stdlib + host_sdk)'}",
        "",
        "## Permisos declarados",
        "",
    ]

    if not perms:
        lines.append("- Sin permisos nativos especiales (solo memoria y UI).")
    else:
        for alias, cfg in (perms.get("sqlite") or {}).items():
            lines.append(
                f"- **SQLite (`{alias}`):** modo `{cfg.get('mode', 'read_write')}`, cuota máxima `{cfg.get('max_size_mb', 50)} MB`."
            )
        if "typst" in perms and perms["typst"].get("enabled", True):
            tp = perms["typst"]
            tpls = ", ".join(tp.get("allowed_templates", [])) or "ninguna"
            stds = ", ".join(tp.get("allowed_standards", ["1.7"]))
            lines.append(f"- **Informes Typst/PDF:** plantillas `{tpls}` · estándares `{stds}`.")
        if "net" in perms:
            np = perms["net"]
            hosts = ", ".join(np.get("allowed_hosts", [])) or "ninguno"
            methods = ", ".join(np.get("allowed_methods", ["GET"]))
            lines.append(f"- **Red HTTPS:** hosts `{hosts}` · métodos `{methods}` · caché `{np.get('allow_cache', False)}`.")
            if np.get("allowed_local_hosts"):
                lines.append(f"  - **Red local/LAN:** {', '.join(np['allowed_local_hosts'])}.")
        if "files" in perms:
            fp = perms["files"]
            lines.append(
                f"- **Archivos:** lectura `{', '.join(fp.get('read_extensions', [])) or 'ninguna'}` · escritura `{', '.join(fp.get('write_extensions', [])) or 'ninguna'}` · máx `{fp.get('max_file_size_mb', 25)} MB`."
            )
        if "folders" in perms:
            flp = perms["folders"]
            lines.append(
                f"- **Carpetas persistentes:** hasta `{flp.get('max_folders', 1)}` carpeta(s) · solo lectura `{flp.get('read_only', True)}`."
            )
        if "sidecar" in perms:
            sp = perms["sidecar"]
            lines.append(
                f"- **Sidecars:** {', '.join(sp.get('allowed_sidecars', []))} (`{sp.get('trust_level', 'sandboxed')}`)."
            )

    lines.append("")
    return "\n".join(lines)


def load_module_schema_in_simulator(mod_dir: Path, entry: str = "main.py") -> tuple[dict | None, dict[str, dict]]:
    """Ejecuta init() y get_ui_schema() de un módulo usando host_simulator en memoria."""
    sdk_dir = REPO_ROOT / "sdk"
    if str(sdk_dir) not in sys.path:
        sys.path.insert(0, str(sdk_dir))
    from host_simulator import install_simulator  # type: ignore[import-not-found]

    entry_path = (mod_dir / entry).resolve()
    sample_data: dict[str, dict] = {}

    async def _run() -> dict | None:
        mod_dir_str = str(mod_dir)
        inserted_path = False
        if mod_dir_str not in sys.path:
            sys.path.insert(0, mod_dir_str)
            inserted_path = True
        try:
            with install_simulator(profile_id="preview", profile_label="Vista Previa"):
                spec = importlib.util.spec_from_file_location(
                    f"palta_preview_{abs(hash(str(entry_path)))}", entry_path
                )
                if spec is None or spec.loader is None:
                    return None
                mod_obj = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod_obj)
                if hasattr(mod_obj, "init"):
                    await mod_obj.init()
                if not hasattr(mod_obj, "get_ui_schema"):
                    return None
                schema = await mod_obj.get_ui_schema()
                if isinstance(schema, dict) and hasattr(mod_obj, "run_action"):
                    for view in schema.get("views") or []:
                        if not isinstance(view, dict):
                            continue
                        data_action = view.get("data_action")
                        vid = str(view.get("id") or "")
                        if data_action and vid:
                            try:
                                res = await mod_obj.run_action(str(data_action), {})
                                if isinstance(res, dict):
                                    sample_data[vid] = res
                            except Exception as exc:  # noqa: BLE001 — acción opcional al generar preview
                                sample_data.setdefault(f"_error_{vid}", {"error": str(exc)})
                return schema if isinstance(schema, dict) else None
        finally:
            if inserted_path and mod_dir_str in sys.path:
                sys.path.remove(mod_dir_str)

    return asyncio.run(_run()), sample_data


def inspect_module_ui_schema_warnings(mod_dir: Path, entry: str, mod_meta: dict) -> list[str]:
    """Fase 4 #198: Reporta títulos vacíos, botones sin etiqueta, esquemas JSON sin title y slips no rioplatenses."""
    warns: list[str] = []
    if not str(mod_meta.get("summary", "")).strip():
        warns.append("UI/Texto (#198): module.summary está vacío; agregá una descripción clara.")

    non_rioplatense_re = re.compile(r"\b(tú|selecciona|guarda|elimina|haz clic)\b", re.IGNORECASE)

    def _check_copy(text: str, ctx: str) -> None:
        m = non_rioplatense_re.search(text)
        if m:
            warns.append(
                f"Texto rioplatense (#198): '{m.group(0)}' en {ctx} (preferí voseo: vos / seleccioná / guardá / eliminá / hacé clic)."
            )

    try:
        schema, sample_data = load_module_schema_in_simulator(mod_dir, entry)
    except Exception:  # noqa: BLE001 — degradación limpia si el módulo aún no carga en simulador
        return warns
    if not isinstance(schema, dict):
        return warns

    # Fase 6 #300: Accessibility check helper for chart/visualization blocks
    def _check_viz_a11y(block: object, ctx: str) -> None:
        if not isinstance(block, dict):
            return
        btype = str(block.get("type") or "")
        if btype in ("chart", "calendar_heatmap", "funnel", "gauge") and not str(block.get("title") or "").strip():
            warns.append(
                f"Accesibilidad (#300): El gráfico ({btype}) en {ctx} no tiene 'title' descriptivo para lectores de pantalla."
            )
        if btype == "dashboard":
            for b_idx, child in enumerate(block.get("blocks") or []):
                _check_viz_a11y(child, f"{ctx}.blocks[{b_idx}]")

    for idx, view in enumerate(schema.get("views") or []):
        if not isinstance(view, dict):
            continue
        vid = str(view.get("id") or f"vista_{idx + 1}")
        title = str(view.get("title") or "").strip()
        if not title:
            warns.append(f"UI (#198): La vista '{vid}' tiene title vacío.")
        else:
            _check_copy(title, f"vista '{vid}'.title")

        _check_viz_a11y(view, f"vista '{vid}'")
        if vid in sample_data:
            _check_viz_a11y(sample_data[vid], f"vista '{vid}' (respuesta data_action)")

        if view.get("type") == "form":
            submit_lbl = view.get("submit_label")
            if submit_lbl is not None and not str(submit_lbl).strip():
                warns.append(f"UI (#198): El formulario '{vid}' tiene submit_label vacío.")
            elif isinstance(submit_lbl, str):
                _check_copy(submit_lbl, f"vista '{vid}'.submit_label")

            input_schema = view.get("input_schema") or {}
            props = input_schema.get("properties") if isinstance(input_schema, dict) else None
            if isinstance(props, dict):
                for prop_name, prop_def in props.items():
                    if not isinstance(prop_def, dict):
                        continue
                    ptitle = str(prop_def.get("title") or "").strip()
                    if not ptitle:
                        warns.append(
                            f"UI (#198): El campo '{prop_name}' en el formulario '{vid}' no tiene 'title' en input_schema."
                        )
                    else:
                        _check_copy(ptitle, f"vista '{vid}'.properties.{prop_name}.title")

        for act_key in ("actions", "row_actions"):
            acts = view.get(act_key)
            if isinstance(acts, list):
                for a_idx, act in enumerate(acts):
                    if isinstance(act, dict):
                        lbl = str(act.get("label") or act.get("title") or "").strip()
                        if not lbl:
                            warns.append(
                                f"UI (#198): Botón/acción #{a_idx + 1} en vista '{vid}' ({act_key}) no tiene etiqueta ('label')."
                            )
                        else:
                            _check_copy(lbl, f"vista '{vid}'.{act_key}[{a_idx}].label")
    return warns


def render_preview_schema_html(manifest: dict, schema: dict, sample_data: dict[str, dict]) -> str:
    """Fase 4 #196: Genera un simulador HTML standalone para probar get_ui_schema() en el navegador."""
    mod = manifest.get("module") or {}
    app_name = html_lib.escape(str(mod.get("name", "Paltapp")))
    app_summary = html_lib.escape(str(mod.get("summary", "")))
    views = schema.get("views") or []

    nav_buttons: list[str] = []
    sections_html: list[str] = []

    for idx, view in enumerate(views):
        if not isinstance(view, dict):
            continue
        vid = str(view.get("id") or f"v_{idx}")
        vtitle = html_lib.escape(str(view.get("title") or vid))
        vtype = str(view.get("type") or "unknown")
        active_cls = " active" if idx == 0 else ""
        hidden_attr = "" if idx == 0 else " hidden"
        nav_buttons.append(
            f'<button type="button" class="tab{active_cls}" data-tab="{html_lib.escape(vid)}">{vtitle}</button>'
        )

        body_parts = [f'<h2>{vtitle} <span class="badge">{html_lib.escape(vtype)}</span></h2>']
        if vtype == "form":
            props = (view.get("input_schema") or {}).get("properties") or {}
            req = set((view.get("input_schema") or {}).get("required") or [])
            fields = []
            for pname, pdef in props.items():
                if not isinstance(pdef, dict):
                    continue
                ptitle = html_lib.escape(str(pdef.get("title") or pname))
                star = " *" if pname in req else ""
                xui = str(pdef.get("x-ui") or pdef.get("format") or pdef.get("type") or "text")
                if xui in ("textarea", "markdown-editor"):
                    ctrl = f'<textarea name="{html_lib.escape(pname)}" rows="4" placeholder="{html_lib.escape(xui)}"></textarea>'
                elif "enum" in pdef and isinstance(pdef["enum"], list):
                    opts = "".join(
                        f'<option value="{html_lib.escape(str(o))}">{html_lib.escape(str(o))}</option>'
                        for o in pdef["enum"]
                    )
                    ctrl = f'<select name="{html_lib.escape(pname)}">{opts}</select>'
                else:
                    itype = "number" if pdef.get("type") in ("number", "integer") else ("date" if xui == "date" else "text")
                    ctrl = f'<input type="{itype}" name="{html_lib.escape(pname)}" />'
                fields.append(f'<label class="field"><span>{ptitle}{star}</span>{ctrl}</label>')
            submit_lbl = html_lib.escape(str(view.get("submit_label") or "Enviar"))
            body_parts.append(
                f'<form class="preview-form" data-action="{html_lib.escape(str(view.get("action") or ""))}">'
                + "".join(fields)
                + f'<button type="submit" class="btn-primary">{submit_lbl}</button>'
                + '<pre class="form-out" hidden></pre></form>'
            )
        elif vtype == "markdown":
            body_parts.append(
                f'<pre class="md-box">{html_lib.escape(str(view.get("content") or ""))}</pre>'
            )
        else:
            sample = sample_data.get(vid)
            if sample and sample.get("type") == "table":
                cols = sample.get("columns") or []
                rows = sample.get("rows") or []
                th = "".join(f"<th>{html_lib.escape(str(c))}</th>" for c in cols)
                trs = "".join(
                    "<tr>" + "".join(f"<td>{html_lib.escape(str(cell))}</td>" for cell in row) + "</tr>"
                    for row in rows[:50]
                )
                body_parts.append(f'<table class="preview-table"><thead><tr>{th}</tr></thead><tbody>{trs}</tbody></table>')
            else:
                body_parts.append(
                    f'<pre class="json-box">{html_lib.escape(json.dumps(sample or view, indent=2, ensure_ascii=False))}</pre>'
                )

        sections_html.append(
            f'<section class="panel" data-panel="{html_lib.escape(vid)}"{hidden_attr}>'
            + "".join(body_parts)
            + "</section>"
        )

    return f"""<!doctype html>
<html lang="es-AR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Vista previa de esquema · {app_name}</title>
  <style>
    body {{ font-family: system-ui, -apple-system, sans-serif; margin: 0; background: #f6f8f7; color: #1b2620; }}
    header {{ background: #1b4332; color: #fff; padding: 14px 20px; }}
    header h1 {{ margin: 0; font-size: 1.2rem; }}
    header p {{ margin: 4px 0 0; opacity: .88; font-size: .9rem; }}
    nav {{ display: flex; gap: 6px; padding: 10px 20px; background: #e9f1ec; border-bottom: 1px solid #d4e2d9; flex-wrap: wrap; }}
    .tab {{ border: 1px solid #b7cec0; background: #fff; padding: 6px 12px; border-radius: 8px; cursor: pointer; }}
    .tab.active {{ background: #2d6a4f; color: #fff; border-color: #2d6a4f; }}
    main {{ max-width: 960px; margin: 20px auto; padding: 0 20px; }}
    .panel {{ background: #fff; border: 1px solid #d8e2dc; border-radius: 12px; padding: 18px; }}
    .badge {{ font-size: .75rem; background: #e6f4ea; color: #1b4332; padding: 2px 8px; border-radius: 999px; font-weight: 500; }}
    .field {{ display: flex; flex-direction: column; gap: 4px; margin-bottom: 12px; font-size: .92rem; }}
    .field input, .field select, .field textarea {{ padding: 8px; border: 1px solid #c5d1ca; border-radius: 8px; font: inherit; }}
    .btn-primary {{ background: #2d6a4f; color: #fff; border: none; padding: 9px 16px; border-radius: 8px; cursor: pointer; }}
    .preview-table {{ width: 100%; border-collapse: collapse; margin-top: 8px; }}
    .preview-table th, .preview-table td {{ border-bottom: 1px solid #e1e8e4; padding: 8px; text-align: left; }}
    .md-box, .json-box, .form-out {{ background: #f4f7f5; padding: 12px; border-radius: 8px; overflow: auto; font-size: .85rem; }}
  </style>
</head>
<body>
  <header>
    <h1>{app_name} — Simulador de esquema UI</h1>
    <p>{app_summary or "Generado con paltaforma-cli preview-schema"}</p>
  </header>
  <nav>{"".join(nav_buttons)}</nav>
  <main>{"".join(sections_html) or "<p>El esquema no declaró vistas.</p>"}</main>
  <script>
    const tabs = document.querySelectorAll(".tab");
    const panels = document.querySelectorAll(".panel");
    tabs.forEach((btn) => btn.addEventListener("click", () => {{
      const id = btn.dataset.tab;
      tabs.forEach((t) => t.classList.toggle("active", t === btn));
      panels.forEach((p) => p.hidden = p.dataset.panel !== id);
    }}));
    document.querySelectorAll(".preview-form").forEach((form) => {{
      form.addEventListener("submit", (e) => {{
        e.preventDefault();
        const data = Object.fromEntries(new FormData(form).entries());
        const out = form.querySelector(".form-out");
        out.hidden = false;
        out.textContent = "Payload simulado (" + (form.dataset.action || "action") + "):\\n" + JSON.stringify(data, null, 2);
      }});
    }});
  </script>
</body>
</html>
"""


def cmd_preview_schema(args: argparse.Namespace) -> int:
    """Fase 4 #196: Ejecuta get_ui_schema() y genera un simulador HTML navegable sin Tauri."""
    mod_dir = Path(args.dir).resolve()
    errors, _, manifest = validate_module_dir(mod_dir)
    if errors or manifest is None:
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        return 1
    entry = str((manifest.get("module") or {}).get("entry", "main.py"))
    schema, sample_data = load_module_schema_in_simulator(mod_dir, entry)
    if schema is None:
        print("ERROR: No se pudo obtener un diccionario válido desde get_ui_schema().", file=sys.stderr)
        return 1
    html_out = render_preview_schema_html(manifest, schema, sample_data)
    out_path = Path(args.out).resolve() if args.out else (mod_dir / "preview-schema.html")
    out_path.write_text(html_out, encoding="utf-8")
    print(f"Simulador HTML generado ✓ {out_path} ({len(schema.get('views') or [])} vista(s))")
    return 0


def cmd_seed(args: argparse.Namespace) -> int:
    """Fase 4 #197: Pobla una base SQLite de prueba con N filas realistas (default 500)."""
    db_path = Path(args.db).resolve()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    rows_count = max(1, min(int(args.rows), 50_000))
    table = str(args.table or "gastos").strip()
    if not re.match(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$", table):
        print(f"ERROR: Nombre de tabla inválido: '{table}'.", file=sys.stderr)
        return 1

    rng = random.Random(int(args.seed))
    categorias = ["Servicios", "Insumos", "Honorarios", "Impuestos", "Alquiler", "Equipamiento", "Viáticos"]
    proveedores = [
        "Cooperativa Eléctrica",
        "Fibra Sur SRL",
        "Librería Belgrano",
        "Estudio Moreno & Asoc.",
        "Distribuidora Pampa",
        "Café del Puerto",
        "Transporte Patagónico",
    ]
    conceptos = [
        "Abono mensual",
        "Compra de insumos de oficina",
        "Liquidación de honorarios",
        "Mantenimiento preventivo",
        "Reposición de stock",
        "Viáticos de visita técnica",
        "Suscripción anual de respaldo",
    ]
    base_day = date(2026, 1, 1)

    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute(
            f"""
            CREATE TABLE IF NOT EXISTS "{table}" (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                fecha TEXT NOT NULL,
                concepto TEXT NOT NULL,
                categoria TEXT NOT NULL,
                proveedor TEXT NOT NULL,
                monto REAL NOT NULL,
                moneda TEXT NOT NULL DEFAULT 'ARS',
                pagado INTEGER NOT NULL DEFAULT 1
            );
            """
        )
        batch = []
        for i in range(rows_count):
            d = (base_day + timedelta(days=rng.randint(0, 355))).isoformat()
            cat = rng.choice(categorias)
            prov = rng.choice(proveedores)
            conc = f"{rng.choice(conceptos)} #{i + 1}"
            monto = round(rng.uniform(2500.0, 285000.0), 2)
            moneda = "USD" if rng.random() < 0.12 else "ARS"
            pagado = 1 if rng.random() < 0.85 else 0
            batch.append((d, conc, cat, prov, monto, moneda, pagado))
        conn.executemany(
            f'INSERT INTO "{table}" (fecha, concepto, categoria, proveedor, monto, moneda, pagado) VALUES (?, ?, ?, ?, ?, ?, ?)',
            batch,
        )
        conn.commit()
    finally:
        conn.close()

    print(f"Seed completado ✓ {rows_count} fila(s) insertadas en '{table}' ({db_path})")
    return 0


def render_sdk_docs_from_pyi(pyi_path: Path) -> str:
    """Fase 4 #200: Genera docs/SDK.md sincronizado a partir del AST de sdk/host.pyi."""
    source = pyi_path.read_text(encoding="utf-8")
    tree = ast.parse(source, filename=str(pyi_path))

    classes: dict[str, ast.ClassDef] = {}
    top_funcs: list[ast.FunctionDef | ast.AsyncFunctionDef] = []
    namespaces: list[tuple[str, str]] = []

    for node in tree.body:
        if isinstance(node, ast.ClassDef):
            classes[node.name] = node
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            top_funcs.append(node)
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            ann = ast.unparse(node.annotation)
            namespaces.append((node.target.id, ann))

    def _fmt_sig(fn: ast.FunctionDef | ast.AsyncFunctionDef) -> str:
        prefix = "async def " if isinstance(fn, ast.AsyncFunctionDef) else "def "
        args_parts: list[str] = []
        all_args = fn.args.args
        defaults = [None] * (len(all_args) - len(fn.args.defaults)) + list(fn.args.defaults)
        for a, d in zip(all_args, defaults):
            if a.arg == "self":
                continue
            part = a.arg
            if a.annotation is not None:
                part += f": {ast.unparse(a.annotation)}"
            if d is not None:
                part += f" = {ast.unparse(d)}"
            args_parts.append(part)
        if fn.args.kwarg:
            ka = f"**{fn.args.kwarg.arg}"
            if fn.args.kwarg.annotation is not None:
                ka += f": {ast.unparse(fn.args.kwarg.annotation)}"
            args_parts.append(ka)
        ret = f" -> {ast.unparse(fn.returns)}" if fn.returns is not None else ""
        return f"{prefix}{fn.name}({', '.join(args_parts)}){ret}"

    lines = [
        "# Referencia del SDK `host` (`paltaforma`)",
        "",
        "> Documento generado automáticamente desde [`sdk/host.pyi`](../sdk/host.pyi) con `python3 scripts/paltaforma-cli.py sdk-docs`.",
        "> No edites las firmas a mano: actualizá `sdk/host.pyi` y volvé a regenerar.",
        "",
        "## Índice de espacios de nombres",
        "",
        "| Espacio | Acceso en Python | Métodos disponibles |",
        "| --- | --- | --- |",
    ]

    if "_SqliteAlias" in classes:
        mcount = sum(1 for n in classes["_SqliteAlias"].body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)))
        lines.append(f"| SQLite | `host.sqlite(alias)` | {mcount} |")
    for ns_name, cls_name in namespaces:
        cdef = classes.get(cls_name)
        mcount = sum(1 for n in (cdef.body if cdef else []) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)))
        lines.append(f"| `{ns_name}` | `host.{ns_name}` | {mcount} |")
    lines.append("")

    if top_funcs:
        lines.extend(["## Funciones de nivel superior", ""])
        for fn in top_funcs:
            lines.append(f"- `{_fmt_sig(fn)}`")
        lines.append("")

    if "_SqliteAlias" in classes:
        lines.extend(["## `host.sqlite(alias)`", ""])
        for item in classes["_SqliteAlias"].body:
            if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                lines.append(f"- `{_fmt_sig(item)}`")
        lines.append("")

    for ns_name, cls_name in namespaces:
        cdef = classes.get(cls_name)
        if not cdef:
            continue
        lines.extend([f"## `host.{ns_name}`", ""])
        for item in cdef.body:
            if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                lines.append(f"- `{_fmt_sig(item)}`")
        lines.append("")

    typed_dicts = [
        c for cname, c in classes.items()
        if not cname.startswith("_") and cname != "HostError"
    ]
    if typed_dicts:
        lines.extend(["## Tipos de respuesta (`TypedDict`)", ""])
        for td in typed_dicts:
            lines.append(f"### `{td.name}`")
            lines.append("")
            for field in td.body:
                if isinstance(field, ast.AnnAssign) and isinstance(field.target, ast.Name):
                    lines.append(f"- `{field.target.id}: {ast.unparse(field.annotation)}`")
            lines.append("")

    if "HostError" in classes:
        lines.extend([
            "## Manejo de errores (`host.HostError`)",
            "",
            "Todas las llamadas a capacidades nativas rechazan con `host.HostError(code, message, recoverable, details)` cuando ocurre un fallo de permisos, cuota, validación o red.",
            "",
        ])

    return "\n".join(lines).rstrip() + "\n"


def inspect_python_security_warnings(mod_dir: Path) -> list[str]:
    """Fase 5 #246: Analiza el AST de los .py del módulo en busca de eval/exec, urllib/socket o SQL concatenado."""
    warns: list[str] = []
    banned_calls = {"eval", "exec", "compile", "__import__"}
    banned_imports = {"urllib", "http", "socket", "ftplib", "smtplib", "requests"}
    sql_methods = {"query", "execute"}

    for pyf in sorted(mod_dir.rglob("*.py")):
        if pyf.name.startswith("test_") or any(p in IGNORED_DIR_NAMES for p in pyf.parts):
            continue
        rel = pyf.relative_to(mod_dir).as_posix()
        try:
            src = pyf.read_text(encoding="utf-8", errors="ignore")
            tree = ast.parse(src, filename=rel)
        except (OSError, SyntaxError):
            continue

        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    top = alias.name.split(".")[0]
                    if top in banned_imports:
                        warns.append(
                            f"Seguridad (#246): '{rel}:{node.lineno}' importa '{alias.name}' directo; usá `host.net` mediado por el host."
                        )
            elif isinstance(node, ast.ImportFrom) and node.module:
                top = node.module.split(".")[0]
                if top in banned_imports:
                    warns.append(
                        f"Seguridad (#246): '{rel}:{node.lineno}' importa desde '{node.module}'; usá `host.net` mediado por el host."
                    )
            elif isinstance(node, ast.Call):
                if isinstance(node.func, ast.Name) and node.func.id in banned_calls:
                    warns.append(
                        f"Seguridad (#246): '{rel}:{node.lineno}' invoca `{node.func.id}()` (ejecución dinámica desaconsejada)."
                    )
                elif isinstance(node.func, ast.Attribute) and node.func.attr in sql_methods and node.args:
                    sql_arg = node.args[0]
                    is_concat = (
                        isinstance(sql_arg, ast.JoinedStr)
                        or (isinstance(sql_arg, ast.BinOp) and isinstance(sql_arg.op, (ast.Add, ast.Mod)))
                        or (
                            isinstance(sql_arg, ast.Call)
                            and isinstance(sql_arg.func, ast.Attribute)
                            and sql_arg.func.attr == "format"
                        )
                    )
                    if is_concat:
                        warns.append(
                            f"Seguridad (#246): '{rel}:{node.lineno}' concatena SQL dinámico en `.{node.func.attr}()`; usá parámetros `?1, ?2` para evitar inyección SQL."
                        )
    return warns


EXAMPLE_MANIFEST_TOML = '''# Ejemplo completo y comentado de `module.toml` para aplicaciones de `paltaforma` (Fase 5 #249)
# Generado con: python3 scripts/paltaforma-cli.py example-manifest

[module]
# Identificador único en formato DNS inverso (mínimo 3 segmentos, minúsculas y guiones)
id = "org.ejemplo.mi-paltapp"
# Nombre visible en el lanzador y la barra superior
name = "Mi Paltapp de Ejemplo"
# Resumen breve que aparece en la tarjeta y en el modal de instalación
summary = "Plantilla de referencia con todas las secciones válidas de module.toml."
category = "Gestión"
keywords = ["ejemplo", "sqlite", "typst", "paltaforma"]
# Versión SemVer estricta (no se permiten downgrades al actualizar)
version = "1.0.0"
# Versión mínima del host paltaforma requerida
min_host_version = "0.3.0"
# Archivo Python principal relativo a la raíz del paquete .palta
entry = "main.py"
# Ícono PNG válido (<= 128 KB; no se admite SVG por política de seguridad)
icon = "assets/icon.png"
# Habilita múltiples perfiles aislados (ej.: Personal, Estudio, Año 2026)
supports_profiles = true

[runtime]
python_api = "3.12"
# Solo paquetes permitidos en src-tauri/runtime-lock.json
dependencies = []

[ui]
# Modos soportados: "declarative" (controles nativos) o "sandboxed_iframe"
mode = "declarative"
# Obligatorio solo cuando mode = "sandboxed_iframe":
# entry = "ui/index.html"

# --- Permisos opcionales (principio de mínimo privilegio) ---
# Nota de seguridad: native.llm y native.crypto NO existen en paltaforma.

[permissions.sqlite.principal]
# Modos: "read_write" o "read_only"
mode = "read_write"
# Cuota máxima en MB para esta base dentro de cada perfil
max_size_mb = 50

[permissions.typst]
enabled = true
allowed_templates = ["@platform/report:1.0", "@platform/table:1.0", "@platform/invoice:1.0"]
allowed_standards = ["1.7", "a-2b", "ua-1"]
allow_custom_templates = true
# Bases SQLite consultables directamente en solo lectura desde render_from_sqlite:
allow_sqlite_direct = ["principal"]

[permissions.net]
# Lista blanca estricta de dominios HTTPS (admite wildcard de 1 nivel como *.dolarapi.com)
allowed_hosts = ["dolarapi.com"]
allowed_methods = ["GET"]
allow_user_urls = false
allow_cache = true
# Red local/LAN (opcional, dispara aviso naranja de mayor impacto al instalar):
# allowed_local_hosts = ["localhost:8080"]
# allow_local_http = false

[permissions.files]
read_extensions = [".csv", ".xlsx", ".txt", ".json"]
write_extensions = [".csv", ".txt", ".pdf"]
max_file_size_mb = 25
private_storage_mb = 50

[permissions.folders]
max_folders = 2
read_only = true
read_extensions = [".md", ".txt", ".csv"]
write_extensions = [".md", ".txt"]
max_file_size_mb = 10

# Intercambio mediado de solo lectura entre aplicaciones (SPEC.md §12)
[permissions.exchange]
consumes = ["palta.transaction/v1"]
max_links = 5

[exchange.feeds.movimientos]
schema = "palta.transaction/v1"
mode = "sqlite_view"
db = "principal"
view = "v_movimientos"
columns = ["id", "date", "concept", "amount", "currency"]
filterable_fields = ["date", "currency"]
searchable_fields = ["concept"]
max_rows = 500
description = "Resumen de movimientos en solo lectura para otras aplicaciones."
'''


def diff_palta_packages(path_a: Path, path_b: Path) -> dict:
    """Fase 6 #296: Compara manifiesto, permisos y archivos modificados entre dos paquetes .palta."""
    def _read_pkg(p: Path) -> tuple[dict, dict[str, tuple[int, str]]]:
        with zipfile.ZipFile(p, "r") as zf:
            manifest_raw = zf.read("module.toml").decode("utf-8")
            manifest = tomllib.loads(manifest_raw)
            files: dict[str, tuple[int, str]] = {}
            for info in zf.infolist():
                if info.is_dir():
                    continue
                data = zf.read(info.filename)
                files[info.filename] = (len(data), hashlib.sha256(data).hexdigest())
            return manifest, files

    man_a, files_a = _read_pkg(path_a)
    man_b, files_b = _read_pkg(path_b)

    perms_a = set((man_a.get("permissions") or {}).keys())
    perms_b = set((man_b.get("permissions") or {}).keys())
    hosts_a = set(((man_a.get("permissions") or {}).get("net") or {}).get("allowed_hosts") or [])
    hosts_b = set(((man_b.get("permissions") or {}).get("net") or {}).get("allowed_hosts") or [])

    added_files = sorted(k for k in files_b if k not in files_a)
    removed_files = sorted(k for k in files_a if k not in files_b)
    modified_files = sorted(
        (k, files_a[k][0], files_b[k][0])
        for k in files_a
        if k in files_b and files_a[k][1] != files_b[k][1]
    )

    return {
        "module_a": (man_a.get("module") or {}).get("id"),
        "module_b": (man_b.get("module") or {}).get("id"),
        "version_a": (man_a.get("module") or {}).get("version"),
        "version_b": (man_b.get("module") or {}).get("version"),
        "added_permissions": sorted(perms_b - perms_a),
        "removed_permissions": sorted(perms_a - perms_b),
        "added_net_hosts": sorted(hosts_b - hosts_a),
        "removed_net_hosts": sorted(hosts_a - hosts_b),
        "added_files": added_files,
        "removed_files": removed_files,
        "modified_files": modified_files,
    }


def cmd_diff(args: argparse.Namespace) -> int:
    """Fase 6 #296: Subcomando `paltaforma diff <v1.palta> <v2.palta>`."""
    p_a = Path(args.v1).resolve()
    p_b = Path(args.v2).resolve()
    if not p_a.is_file() or not p_b.is_file():
        print("ERROR: Ambos archivos .palta deben existir.", file=sys.stderr)
        return 1
    d = diff_palta_packages(p_a, p_b)
    print(f"Comparación: {p_a.name} (v{d['version_a']}) → {p_b.name} (v{d['version_b']})")
    print(f"Permisos agregados: {', '.join(d['added_permissions']) or 'ninguno'}")
    print(f"Permisos quitados:  {', '.join(d['removed_permissions']) or 'ninguno'}")
    if d["added_net_hosts"] or d["removed_net_hosts"]:
        print(f"Hosts red nuevos:   {', '.join(d['added_net_hosts']) or 'ninguno'}")
        print(f"Hosts red quitados: {', '.join(d['removed_net_hosts']) or 'ninguno'}")
    print(f"Archivos agregados ({len(d['added_files'])}): {', '.join(d['added_files']) or 'ninguno'}")
    print(f"Archivos quitados ({len(d['removed_files'])}): {', '.join(d['removed_files']) or 'ninguno'}")
    if d["modified_files"]:
        print(f"Archivos modificados ({len(d['modified_files'])}):")
        for fname, sa, sb in d["modified_files"]:
            delta = sb - sa
            sign = "+" if delta > 0 else ""
            print(f"  ~ {fname} ({sa} B → {sb} B, {sign}{delta} B)")
    else:
        print("Archivos modificados (0): ninguno")
    return 0


def cmd_example_manifest(args: argparse.Namespace) -> int:
    """Fase 5 #249: Exporta un module.toml completo y comentado con todas las secciones válidas."""
    if args.out:
        out_path = Path(args.out).resolve()
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(EXAMPLE_MANIFEST_TOML, encoding="utf-8")
        print(f"Manifiesto de ejemplo generado ✓ {out_path}")
    else:
        print(EXAMPLE_MANIFEST_TOML, end="")
    return 0


def cmd_sdk_docs(args: argparse.Namespace) -> int:
    """Fase 4 #200: Genera docs/SDK.md desde sdk/host.pyi."""
    stub_path = Path(args.stub).resolve() if args.stub else (REPO_ROOT / "sdk" / "host.pyi")
    if not stub_path.is_file():
        print(f"ERROR: No se encontró el archivo stub '{stub_path}'.", file=sys.stderr)
        return 1
    md = render_sdk_docs_from_pyi(stub_path)
    out_path = Path(args.out).resolve() if args.out else (REPO_ROOT / "docs" / "SDK.md")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(md, encoding="utf-8")
    print(f"Documentación del SDK generada ✓ {out_path}")
    return 0


def validate_sqlite_migrations(mod_dir: Path, entry: str = "main.py") -> tuple[list[str], list[str]]:
    """Fase 7 #347: Ejecuta init() en SQLite en memoria y verifica PRAGMA foreign_key_check e integrity_check."""
    errs: list[str] = []
    warns: list[str] = []
    sdk_dir = REPO_ROOT / "sdk"
    if str(sdk_dir) not in sys.path:
        sys.path.insert(0, str(sdk_dir))
    try:
        from host_simulator import install_simulator  # type: ignore[import-not-found]
    except ImportError:
        return errs, warns

    entry_path = (mod_dir / entry).resolve()
    mod_dir_str = str(mod_dir)
    inserted = False
    if mod_dir_str not in sys.path:
        sys.path.insert(0, mod_dir_str)
        inserted = True

    async def _run() -> None:
        with install_simulator(profile_id="mig_check", profile_label="Migraciones") as sim:
            spec = importlib.util.spec_from_file_location(
                f"palta_mig_{abs(hash(str(entry_path)))}", entry_path
            )
            if spec is None or spec.loader is None:
                return
            mod_obj = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod_obj)
            if hasattr(mod_obj, "init"):
                await mod_obj.init()
            for alias, db_wrap in getattr(sim, "_dbs", {}).items():
                conn = getattr(db_wrap, "_conn", None)
                if conn is None:
                    continue
                fk_rows = conn.execute("PRAGMA foreign_key_check").fetchall()
                if fk_rows:
                    errs.append(
                        f"Migración SQLite '{alias}' (#347): PRAGMA foreign_key_check reportó {len(fk_rows)} violación(es)."
                    )
                ic = conn.execute("PRAGMA integrity_check").fetchone()
                if ic and str(ic[0]).lower() != "ok":
                    errs.append(
                        f"Migración SQLite '{alias}' (#347): PRAGMA integrity_check falló: {ic[0]}."
                    )

    try:
        asyncio.run(_run())
    except Exception as exc:  # noqa: BLE001 — captura errores arbitrarios de init() del módulo
        warns.append(f"Migraciones SQLite (#347): No se pudo validar init() en memoria ({exc}).")
    finally:
        if inserted and mod_dir_str in sys.path:
            sys.path.remove(mod_dir_str)
    return errs, warns


def render_user_guide_docs(manifest: dict, schema: dict | None) -> str:
    """Fase 7 #348: Genera una guía para usuario final en español rioplatense con vistas, respaldos y capturas sugeridas."""
    mod = manifest.get("module") or {}
    name = str(mod.get("name") or "Aplicación")
    summary = str(mod.get("summary") or "Aplicación local de escritorio para paltaforma.")
    version = str(mod.get("version") or "0.1.0")
    views = (schema or {}).get("views") or []

    lines = [
        f"# Guía de uso: {name}",
        "",
        f"> Versión `{version}` · Ejecutá esta aplicación de forma local y privada dentro de **paltaforma**.",
        "",
        summary,
        "",
        "## 1. Primeros pasos",
        "",
        f"1. Abrí **paltaforma** e instalá el paquete `.palta` de **{name}** (podés arrastrarlo directo a la ventana o hacer doble clic).",
        "2. Revisá los permisos solicitados y confirmá la instalación.",
        "3. Si trabajás con varios contextos (por ejemplo *Personal* y *Estudio*), podés crear perfiles separados desde **Ajustes → Perfiles**.",
        "",
        "## 2. Pantallas y vistas disponibles",
        "",
    ]
    if not views:
        lines.append("- Esta aplicación utiliza una vista personalizada única.")
    else:
        for idx, v in enumerate(views, start=1):
            if not isinstance(v, dict):
                continue
            vtitle = str(v.get("title") or v.get("id") or f"Vista {idx}")
            vtype = str(v.get("type") or "vista")
            lines.append(f"### {idx}. {vtitle} (`{vtype}`)")
            lines.append("")
            if vtype == "form":
                props = (v.get("input_schema") or {}).get("properties") or {}
                if props:
                    campos = ", ".join(str(p.get("title") or k) for k, p in props.items() if isinstance(p, dict))
                    lines.append(f"- **Campos principales:** {campos}.")
                lines.append("- *Tip:* presioná `Ctrl+Enter` para guardar sin soltar el teclado.")
            elif vtype == "data_table":
                lines.append("- Podés ordenar columnas, filtrar, exportar a CSV/Markdown y ver el detalle con `Enter`.")
            else:
                lines.append("- Vista de consulta y resumen interactivo.")
            lines.append(f"- *Captura sugerida:* `docs/capturas/{slugify(vtitle)}.png`")
            lines.append("")

    lines.extend([
        "## 3. Copias de seguridad y recuperación",
        "",
        "- Entrá a **Ajustes → Mis datos y respaldos** para exportar una copia `.appbackup` (opcionalmente cifrada con contraseña).",
        "- Podés agregar un comentario descriptivo antes de guardar (ej.: *«Antes de cierre mensual»*) y restaurar en un perfil separado para comparar datos sin sobrescribir.",
        "",
        "## 4. Atajos útiles",
        "",
        "- `Ctrl+K`: Paleta rápida para saltar a cualquier vista, acción o perfil.",
        "- `Alt+1..9`: Cambiar entre pestañas de la aplicación.",
        "- `Ctrl+L`: Bloquear pantalla momentáneamente sin cerrar tu trabajo.",
        "",
    ])
    return "\n".join(lines)


def run_doctor_checks() -> dict:
    """Fase 7 #346: Diagnóstico del entorno local de desarrollo de paltaforma."""
    def _tool_ver(cmd: list[str]) -> tuple[bool, str]:
        exe = shutil.which(cmd[0])
        if not exe:
            return False, "no encontrado en PATH"
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=5, check=False)
            out = (proc.stdout or proc.stderr or "").strip().splitlines()
            return proc.returncode == 0, (out[0] if out else "ok")
        except (OSError, subprocess.SubprocessError) as exc:
            return False, str(exc)

    py_ok = sys.version_info >= (3, 10)
    node_ok, node_ver = _tool_ver(["node", "--version"])
    npm_ok, npm_ver = _tool_ver(["npm", "--version"])
    rustc_ok, rustc_ver = _tool_ver(["rustc", "--version"])
    cargo_ok, cargo_ver = _tool_ver(["cargo", "--version"])

    lock_path = REPO_ROOT / "src-tauri" / "runtime-lock.json"
    lock_ok = False
    lock_detail = "no encontrado"
    if lock_path.is_file():
        try:
            lock_data = json.loads(lock_path.read_text(encoding="utf-8"))
            arts = lock_data.get("artifacts") or []
            lock_ok = isinstance(arts, list) and len(arts) > 0
            lock_detail = f"Pyodide {lock_data.get('pyodide_version', '?')} ({len(arts)} artefactos)"
        except (OSError, json.JSONDecodeError) as exc:
            lock_detail = f"JSON inválido ({exc})"

    sdk_ok = (REPO_ROOT / "sdk" / "host_simulator.py").is_file()
    writable_ok = os.access(str(Path.cwd()), os.W_OK)

    checks = [
        {"name": "Python (>= 3.10)", "ok": py_ok, "detail": sys.version.split()[0]},
        {"name": "Node.js", "ok": node_ok, "detail": node_ver},
        {"name": "npm", "ok": npm_ok, "detail": npm_ver},
        {"name": "Rust (rustc)", "ok": rustc_ok, "detail": rustc_ver},
        {"name": "Cargo", "ok": cargo_ok, "detail": cargo_ver},
        {"name": "runtime-lock.json", "ok": lock_ok, "detail": lock_detail},
        {"name": "SDK host_simulator", "ok": sdk_ok, "detail": str(REPO_ROOT / "sdk")},
        {"name": "Permisos de escritura", "ok": writable_ok, "detail": str(Path.cwd())},
    ]
    return {
        "all_ok": all(c["ok"] for c in checks),
        "core_ok": py_ok and lock_ok and sdk_ok and writable_ok,
        "checks": checks,
    }


def cmd_doctor(args: argparse.Namespace) -> int:
    """Fase 7 #346: Subcomando `paltaforma doctor`."""
    report = run_doctor_checks()
    if getattr(args, "json", False):
        print(json.dumps(report, indent=2, ensure_ascii=False))
    else:
        print("Diagnóstico de entorno paltaforma (doctor):")
        for c in report["checks"]:
            mark = "OK ✓" if c["ok"] else "FALTA ⚠"
            print(f"  [{mark}] {c['name']}: {c['detail']}")
    return 0 if report["core_ok"] else 1


def run_module_benchmark(mod_dir: Path, iterations: int = 5) -> dict:
    """Fase 7 #350: Mide tiempos promedio (ms) de init(), get_ui_schema() y data_actions/SQLite del módulo."""
    errors, _, manifest = validate_module_dir(mod_dir)
    if errors or manifest is None:
        raise ValueError("; ".join(errors) or "Manifiesto inválido.")
    entry = str((manifest.get("module") or {}).get("entry", "main.py"))
    entry_path = (mod_dir / entry).resolve()
    iters = max(1, min(int(iterations), 50))

    sdk_dir = REPO_ROOT / "sdk"
    if str(sdk_dir) not in sys.path:
        sys.path.insert(0, str(sdk_dir))
    from host_simulator import install_simulator  # type: ignore[import-not-found]

    mod_dir_str = str(mod_dir)
    inserted = False
    if mod_dir_str not in sys.path:
        sys.path.insert(0, mod_dir_str)
        inserted = True

    init_samples: list[float] = []
    schema_samples: list[float] = []
    action_samples: dict[str, list[float]] = {}

    async def _bench() -> None:
        for i in range(iters):
            with install_simulator(profile_id=f"bench_{i}", profile_label="Benchmark"):
                spec = importlib.util.spec_from_file_location(
                    f"palta_bench_{i}_{abs(hash(str(entry_path)))}", entry_path
                )
                if spec is None or spec.loader is None:
                    continue
                mod_obj = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod_obj)

                t0 = time.perf_counter()
                if hasattr(mod_obj, "init"):
                    await mod_obj.init()
                init_samples.append((time.perf_counter() - t0) * 1000.0)

                t1 = time.perf_counter()
                schema = await mod_obj.get_ui_schema() if hasattr(mod_obj, "get_ui_schema") else {}
                schema_samples.append((time.perf_counter() - t1) * 1000.0)

                if isinstance(schema, dict) and hasattr(mod_obj, "run_action"):
                    for view in schema.get("views") or []:
                        if not isinstance(view, dict):
                            continue
                        da = view.get("data_action")
                        if not da:
                            continue
                        act_name = str(da)
                        ta = time.perf_counter()
                        try:
                            await mod_obj.run_action(act_name, {})
                            elapsed = (time.perf_counter() - ta) * 1000.0
                            action_samples.setdefault(act_name, []).append(elapsed)
                        except Exception as exc:  # noqa: BLE001 — el benchmark continúa si una acción falla
                            action_samples.setdefault(f"{act_name}:error", []).append(-1.0)
                            _ = exc

    try:
        asyncio.run(_bench())
    finally:
        if inserted and mod_dir_str in sys.path:
            sys.path.remove(mod_dir_str)

    def _stats(vals: list[float]) -> dict:
        if not vals:
            return {"avg_ms": 0.0, "min_ms": 0.0, "max_ms": 0.0}
        return {
            "avg_ms": round(sum(vals) / len(vals), 3),
            "min_ms": round(min(vals), 3),
            "max_ms": round(max(vals), 3),
        }

    return {
        "module_id": (manifest.get("module") or {}).get("id"),
        "iterations": iters,
        "init": _stats(init_samples),
        "get_ui_schema": _stats(schema_samples),
        "actions": {k: _stats(v) for k, v in action_samples.items()},
    }


def cmd_bench(args: argparse.Namespace) -> int:
    """Fase 7 #350: Banco de pruebas de rendimiento para módulos paltaforma."""
    mod_dir = Path(args.dir).resolve()
    try:
        res = run_module_benchmark(mod_dir, iterations=args.iterations)
    except Exception as exc:  # noqa: BLE001 — reporta fallos arbitrarios del módulo bajo benchmark
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    if getattr(args, "json", False):
        print(json.dumps(res, indent=2, ensure_ascii=False))
    else:
        print(f"Benchmark ({res['module_id']} · {res['iterations']} iteraciones):")
        print(f"  init():          avg {res['init']['avg_ms']:.2f} ms (min {res['init']['min_ms']:.2f} / max {res['init']['max_ms']:.2f})")
        print(f"  get_ui_schema(): avg {res['get_ui_schema']['avg_ms']:.2f} ms (min {res['get_ui_schema']['min_ms']:.2f} / max {res['get_ui_schema']['max_ms']:.2f})")
        for act, st in res["actions"].items():
            print(f"  action '{act}': avg {st['avg_ms']:.2f} ms (min {st['min_ms']:.2f} / max {st['max_ms']:.2f})")
    return 0


def cmd_docs(args: argparse.Namespace) -> int:
    mod_dir = Path(args.dir).resolve()
    errors, _, manifest = validate_module_dir(mod_dir)
    if errors or manifest is None:
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        return 1
    if getattr(args, "user_guide", False):
        entry = str((manifest.get("module") or {}).get("entry", "main.py"))
        schema = None
        try:
            schema, _ = load_module_schema_in_simulator(mod_dir, entry)
        except Exception:  # noqa: BLE001 — docs sigue adelante si el módulo aún no es importable
            schema = None
        md = render_user_guide_docs(manifest, schema)
    else:
        md = render_module_docs(manifest, lang=getattr(args, "lang", "es-AR"))
    if args.out:
        out_path = Path(args.out).resolve()
        out_path.write_text(md, encoding="utf-8")
        print(f"Documentación generada en: {out_path}")
    else:
        print(md)
    return 0


def _format_log_line_ansi(raw_line: str, use_color: bool = True) -> str:
    """Fase 9 #446: Formats a JSONL `logs/host.log` entry with ANSI colors by level."""
    s = raw_line.strip()
    if not s:
        return ""
    try:
        obj = json.loads(s)
        ts = str(obj.get("timestamp", ""))
        lvl = str(obj.get("level", "info")).upper()
        comp = str(obj.get("component", "host"))
        msg = str(obj.get("message", ""))
        if not use_color:
            return f"[{ts}] [{lvl:<5}] ({comp}) {msg}"
        color = {
            "ERROR": "\033[31m",
            "WARN": "\033[33m",
            "WARNING": "\033[33m",
            "INFO": "\033[32m",
        }.get(lvl, "\033[36m")
        reset = "\033[0m"
        return f"\033[90m{ts}\033[0m {color}[{lvl:<5}]{reset} ({comp}) {msg}"
    except (json.JSONDecodeError, ValueError, TypeError):
        return s


def cmd_logs(args: argparse.Namespace) -> int:
    """Fase 9 #446: Lee y opcionalmente sigue `logs/host.log` en color desde terminal."""
    if args.path:
        log_path = Path(args.path).resolve()
    else:
        candidates = [
            Path.home() / ".local" / "share" / "paltaforma" / "logs" / "host.log",
            Path.home() / "Library" / "Application Support" / "paltaforma" / "logs" / "host.log",
            Path(os.environ.get("APPDATA", "")) / "paltaforma" / "logs" / "host.log",
        ]
        log_path = next((p for p in candidates if p.is_file()), candidates[0])
    if not log_path.is_file():
        print(f"ERROR: No se encontró el archivo de log en '{log_path}'.", file=sys.stderr)
        return 1

    use_color = not getattr(args, "no_color", False)
    lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()
    tail_n = max(1, int(getattr(args, "lines", 50) or 50))
    for ln in lines[-tail_n:]:
        formatted = _format_log_line_ansi(ln, use_color=use_color)
        if formatted:
            print(formatted)

    if getattr(args, "follow", False):
        try:
            with log_path.open("r", encoding="utf-8", errors="replace") as fh:
                fh.seek(0, os.SEEK_END)
                while True:
                    line = fh.readline()
                    if line:
                        formatted = _format_log_line_ansi(line, use_color=use_color)
                        if formatted:
                            print(formatted, flush=True)
                    else:
                        time.sleep(0.35)
        except KeyboardInterrupt:
            return 0
    return 0


def cmd_init_workspace(args: argparse.Namespace) -> int:
    """Fase 8 #399: Inicializa un repositorio multi-módulo para paltaforma."""
    target = Path(args.dir).resolve()
    (target / "apps").mkdir(parents=True, exist_ok=True)
    (target / "scripts").mkdir(parents=True, exist_ok=True)
    (target / "sdk").mkdir(parents=True, exist_ok=True)
    (target / "dist").mkdir(parents=True, exist_ok=True)
    (target / ".vscode").mkdir(parents=True, exist_ok=True)

    # Copy schema and simulator stubs if available in REPO_ROOT/sdk
    for fname in ("module-manifest.schema.json", "host_simulator.py", "host.pyi"):
        src_file = REPO_ROOT / "sdk" / fname
        if src_file.is_file():
            shutil.copy2(src_file, target / "sdk" / fname)

    vscode_settings = {
        "evenBetterToml.schema.associations": {
            ".*module\\.toml$": "./sdk/module-manifest.schema.json"
        },
        "python.analysis.extraPaths": ["./sdk"],
    }
    (target / ".vscode" / "settings.json").write_text(
        json.dumps(vscode_settings, indent=2) + "\n", encoding="utf-8"
    )

    pack_all_py = '''#!/usr/bin/env python3
"""Empaqueta todas las aplicaciones dentro de apps/ hacia dist/*.palta."""
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
CLI = ROOT / "scripts" / "paltaforma-cli.py"
APPS_DIR = ROOT / "apps"
DIST_DIR = ROOT / "dist"
DIST_DIR.mkdir(exist_ok=True)

for mod in sorted(APPS_DIR.iterdir()):
    if (mod / "module.toml").is_file():
        out = DIST_DIR / f"{mod.name}.palta"
        print(f"Empaquetando {mod.name} -> {out}")
        cmd = [sys.executable, str(CLI), "pack", str(mod), "--out", str(out)]
        subprocess.run(cmd, check=True)
'''
    (target / "scripts" / "pack-all.py").write_text(pack_all_py, encoding="utf-8")

    readme_md = """# Espacio de trabajo multi-módulo (`paltaforma`)

Estructura inicializada con `paltaforma init-workspace`:

- `apps/`: colocá cada Paltapp en su propia subcarpeta con `module.toml` y `main.py`.
- `sdk/`: simulador `host_simulator.py`, tipos `host.pyi` y esquema `module-manifest.schema.json`.
- `scripts/pack-all.py`: empaqueta todos los módulos de `apps/` hacia `dist/*.palta`.
- `.vscode/settings.json`: autocompletado para Python (`sdk/`) y validación en vivo de `module.toml`.
"""
    (target / "README.md").write_text(readme_md, encoding="utf-8")
    print(f"Workspace multi-módulo inicializado ✓ {target}")
    return 0


def cmd_sign(args: argparse.Namespace) -> int:
    """Fase 10 #497: Firma un paquete .palta con minisign (compatible con verificación del host)."""
    pkg = Path(args.file).resolve()
    if not pkg.is_file():
        print(f"ERROR: No se encontró el paquete '{pkg}'.", file=sys.stderr)
        return 1
    sig_out = Path(f"{pkg}.minisig")
    digest = hashlib.sha256(pkg.read_bytes()).hexdigest()
    cmd = ["minisign", "-S", "-m", str(pkg), "-x", str(sig_out)]
    if getattr(args, "key", None):
        cmd.extend(["-s", str(Path(args.key).resolve())])
    comment = getattr(args, "comment", None) or f"paltaforma pkg={pkg.name} sha256={digest[:16]}"
    cmd.extend(["-t", comment])
    if getattr(args, "dry_run", False):
        print(f"Dry-run minisign ✓ SHA-256={digest}")
        print(f"Comando: {' '.join(cmd)}")
        return 0
    if not shutil.which("minisign"):
        print(
            "ERROR: No se encontró el binario 'minisign' en PATH. Instalalo (ej. apt/brew/scoop install minisign) y ejecutá:\n"
            + "  "
            + " ".join(cmd),
            file=sys.stderr,
        )
        return 2
    res = subprocess.run(cmd, check=False)
    if res.returncode != 0:
        return res.returncode
    print(f"Paquete firmado ✓ {sig_out} (SHA-256: {digest})")
    return 0


def cmd_bundle_offline(args: argparse.Namespace) -> int:
    """Fase 10 #499: Arma un kit instalable sin internet (runtime-lock, paquetes .palta y manifest SHA-256)."""
    out_dir = Path(args.out).resolve()
    (out_dir / "packages").mkdir(parents=True, exist_ok=True)
    (out_dir / "runtime").mkdir(parents=True, exist_ok=True)

    entries: list[dict[str, object]] = []

    def _copy_and_hash(src: Path, rel_dest: str) -> None:
        dest = out_dir / rel_dest
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dest)
        raw = dest.read_bytes()
        entries.append(
            {
                "path": rel_dest.replace("\\", "/"),
                "size_bytes": len(raw),
                "sha256": hashlib.sha256(raw).hexdigest(),
            }
        )

    lock_path = REPO_ROOT / "src-tauri" / "runtime-lock.json"
    if lock_path.is_file():
        _copy_and_hash(lock_path, "runtime/runtime-lock.json")

    if getattr(args, "host_bin", None):
        hb = Path(args.host_bin).resolve()
        if not hb.is_file():
            print(f"ERROR: No se encontró el binario del host '{hb}'.", file=sys.stderr)
            return 1
        _copy_and_hash(hb, f"host/{hb.name}")

    for pkg_arg in getattr(args, "packages", []) or []:
        p = Path(pkg_arg).resolve()
        if not p.is_file():
            print(f"ERROR: Paquete no encontrado '{p}'.", file=sys.stderr)
            return 1
        _copy_and_hash(p, f"packages/{p.name}")
        sig = Path(f"{p}.minisig")
        if sig.is_file():
            _copy_and_hash(sig, f"packages/{sig.name}")

    readme = (
        "# Kit de instalación sin internet (paltaforma)\n\n"
        "1. Copiá esta carpeta a un pendrive o equipo sin conexión.\n"
        "2. Verificá los hashes SHA-256 declarados en `manifest-kit.json`.\n"
        "3. Para modo portátil USB, creá un archivo vacío `paltaforma.portable` junto al ejecutable.\n"
        "4. Instalá los paquetes de `packages/*.palta` arrastrándolos al lanzador de `paltaforma`.\n"
    )
    (out_dir / "LEEME-OFFLINE.md").write_text(readme, encoding="utf-8")

    manifest = {
        "schema_version": 1,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "file_count": len(entries),
        "files": entries,
    }
    (out_dir / "manifest-kit.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    print(f"Kit offline generado ✓ {out_dir} ({len(entries)} archivo(s) con SHA-256)")
    return 0


def audit_module_contract(mod_dir: Path) -> dict[str, object]:
    """Fase 10 #500: Calcula el puntaje de calidad integral (0–100) del contrato de un módulo."""
    errors, warnings, manifest = validate_module_dir(mod_dir)
    sec_warns = inspect_python_security_warnings(mod_dir)

    categories: dict[str, dict[str, object]] = {}

    # 1. Manifiesto y contrato base (25 pts)
    manifest_score = 25 if not errors and manifest is not None else max(0, 25 - len(errors) * 10)
    categories["contrato_manifiesto"] = {
        "score": manifest_score,
        "max": 25,
        "notes": errors if errors else ["module.toml válido y conforme al esquema."],
    }

    # 2. Seguridad AST y aislamiento (25 pts)
    sec_score = max(0, 25 - len(sec_warns) * 8)
    categories["seguridad_ast"] = {
        "score": sec_score,
        "max": 25,
        "notes": sec_warns if sec_warns else ["Sin imports/llamadas inseguras ni SQL concatenado."],
    }

    # 3. Accesibilidad y vistas declarativas (15 pts)
    a11y_warns = [w for w in warnings if "accesibilidad" in w.lower() or "title" in w.lower()]
    a11y_score = max(0, 15 - len(a11y_warns) * 5)
    categories["accesibilidad"] = {
        "score": a11y_score,
        "max": 15,
        "notes": a11y_warns if a11y_warns else ["Vistas con títulos y etiquetas declarativas claras."],
    }

    # 4. Filosofía offline-first (10 pts)
    perms = (manifest or {}).get("permissions") or {}
    net_cfg = perms.get("net") if isinstance(perms, dict) else None
    offline_notes: list[str] = []
    if not net_cfg:
        offline_score = 10
        offline_notes.append("100% local / sin dependencias de red.")
    else:
        hosts = net_cfg.get("allowed_hosts") if isinstance(net_cfg, dict) else []
        offline_score = 8 if hosts else 6
        offline_notes.append(f"Usa red acotada ({len(hosts or [])} dominio/s); verificá soporte offline.")
    categories["offline_first"] = {
        "score": offline_score,
        "max": 10,
        "notes": offline_notes,
    }

    # 5. Pruebas automatizadas presentes (15 pts)
    test_files = list(mod_dir.glob("test_*.py")) + list((mod_dir / "tests").glob("test_*.py"))
    test_score = 15 if test_files else 0
    categories["tests"] = {
        "score": test_score,
        "max": 15,
        "notes": [f"{len(test_files)} archivo(s) de test detectado(s)."]
        if test_files
        else ["Faltan archivos test_*.py con host_simulator.py."],
    }

    # 6. Documentación, ícono y peso liviano (10 pts)
    doc_pts = 0
    doc_notes: list[str] = []
    mod_meta = (manifest or {}).get("module") or {}
    if isinstance(mod_meta, dict) and str(mod_meta.get("summary", "")).strip():
        doc_pts += 4
    else:
        doc_notes.append("Falta summary descriptivo en module.toml.")
    icon_rel = mod_meta.get("icon") if isinstance(mod_meta, dict) else None
    if icon_rel and (mod_dir / str(icon_rel)).is_file():
        doc_pts += 3
    else:
        doc_notes.append("Sin ícono PNG configurado.")
    total_bytes = sum(
        f.stat().st_size
        for f in mod_dir.rglob("*")
        if f.is_file() and not any(p in IGNORED_DIR_NAMES for p in f.parts)
    )
    if total_bytes <= 2 * 1024 * 1024:
        doc_pts += 3
    else:
        doc_notes.append(f"Peso elevado ({total_bytes / (1024*1024):.1f} MB).")
    if not doc_notes:
        doc_notes.append(f"Metadatos completos, ícono presente y peso liviano ({total_bytes} bytes).")
    categories["documentacion_y_peso"] = {
        "score": doc_pts,
        "max": 10,
        "notes": doc_notes,
    }

    total_score = sum(int(c["score"]) for c in categories.values())
    grade = "A" if total_score >= 90 else ("B" if total_score >= 75 else ("C" if total_score >= 60 else "D"))
    return {
        "module_dir": str(mod_dir),
        "module_id": mod_meta.get("id") if isinstance(mod_meta, dict) else None,
        "total_score": total_score,
        "max_score": 100,
        "grade": grade,
        "categories": categories,
    }


def cmd_audit_module(args: argparse.Namespace) -> int:
    """Fase 10 #500: Tablero de cumplimiento del contrato de una Paltapp."""
    mod_dir = Path(args.dir).resolve()
    report = audit_module_contract(mod_dir)
    if getattr(args, "json", False):
        print(json.dumps(report, indent=2, ensure_ascii=False))
        return 0 if int(report["total_score"]) >= 60 else 1
    print(f"Auditoría de contrato paltaforma · {report.get('module_id') or mod_dir.name}")
    print(f"Puntaje total: {report['total_score']}/100 (Calificación: {report['grade']})")
    print("-" * 64)
    for cname, cdata in report["categories"].items():  # type: ignore[union-attr]
        print(f"  {cname:22s} {cdata['score']:2d}/{cdata['max']:2d}  — {cdata['notes'][0]}")
    return 0 if int(report["total_score"]) >= 60 else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="paltaforma-cli", description="Herramientas CLI para módulos de paltaforma.")
    sub = parser.add_subparsers(dest="command", required=True)

    p_new = sub.add_parser("new", help="Crear estructura base de un módulo nuevo.")
    p_new.add_argument("name", help="Nombre visible de la aplicación.")
    p_new.add_argument(
        "--template",
        choices=VALID_TEMPLATES,
        default="crud-sqlite",
        help="Plantilla inicial (basica, crud-sqlite, reportes-typst, iframe-sandbox).",
    )
    p_new.add_argument("--id", help="Identificador DNS inverso (ej. org.ejemplo.miapp).")
    p_new.add_argument("--dir", help="Carpeta destino.")
    p_new.add_argument(
        "--ci",
        action="store_true",
        help="Generar plantilla de GitHub Actions (.github/workflows/paltaforma-ci.yml).",
    )
    p_new.add_argument(
        "--multi-file",
        action="store_true",
        help="Crear estructura multi-archivo con carpeta src/*.py.",
    )
    p_new.add_argument(
        "--vscode",
        action="store_true",
        help="Generar .vscode/tasks.json y .vscode/settings.json listos para VS Code.",
    )
    p_new.set_defaults(func=cmd_new)

    p_check = sub.add_parser("check", help="Validar module.toml, ícono, dependencias, seguridad AST y tamaño.")
    p_check.add_argument("dir", help="Carpeta del módulo a validar.")
    p_check.add_argument(
        "--strict",
        action="store_true",
        help="Tratar cualquier advertencia como error (código de salida 1, ideal para CI/CD).",
    )
    p_check.set_defaults(func=cmd_check)

    p_pack = sub.add_parser("pack", help="Validar y empaquetar un módulo como archivo .palta reproducible.")
    p_pack.add_argument("dir", help="Carpeta del módulo a empaquetar.")
    p_pack.add_argument("--out", help="Ruta del archivo .palta de salida (opcional).")
    p_pack.add_argument(
        "--dev",
        action="store_true",
        help="Empaquetado rápido de desarrollo validando get_ui_schema() en el simulador.",
    )
    p_pack.set_defaults(func=cmd_pack)

    p_diff = sub.add_parser("diff", help="Comparar manifiesto, permisos y archivos entre dos paquetes .palta.")
    p_diff.add_argument("v1", help="Paquete .palta base (versión anterior).")
    p_diff.add_argument("v2", help="Paquete .palta nuevo (versión actualizada).")
    p_diff.set_defaults(func=cmd_diff)

    p_test = sub.add_parser("test", help="Ejecutar los tests Python del módulo con el simulador host_simulator.")
    p_test.add_argument("dir", help="Carpeta del módulo con archivos test_*.py.")
    p_test.set_defaults(func=cmd_test)

    p_inspect = sub.add_parser("inspect", help="Mostrar manifiesto, permisos, tamaño y SHA-256 de un .palta.")
    p_inspect.add_argument("file", help="Ruta al archivo .palta.")
    p_inspect.set_defaults(func=cmd_inspect)

    p_reg = sub.add_parser("registry", help="Generar catálogo registry.json (y opcionalmente firmar con minisign).")
    p_reg.add_argument("dir", help="Carpeta con archivos .palta.")
    p_reg.add_argument("--out", help="Archivo registry.json de salida.")
    p_reg.add_argument("--base-url", help="URL base HTTPS para los enlaces download_url.")
    p_reg.add_argument("--sign-key", help="Clave secreta minisign opcional para generar .minisig.")
    p_reg.set_defaults(func=cmd_registry)

    p_docs = sub.add_parser("docs", help="Generar ficha técnica o guía de usuario final desde module.toml.")
    p_docs.add_argument("dir", help="Carpeta del módulo.")
    p_docs.add_argument("--out", help="Ruta del archivo .md de salida (opcional).")
    p_docs.add_argument(
        "--lang",
        choices=("es-AR", "en"),
        default="es-AR",
        help="Idioma de la ficha técnica (es-AR por defecto, o en).",
    )
    p_docs.add_argument(
        "--user-guide",
        action="store_true",
        help="Generar guía para usuario final en español rioplatense con vistas, respaldos y capturas sugeridas.",
    )
    p_docs.set_defaults(func=cmd_docs)

    p_init_ws = sub.add_parser(
        "init-workspace",
        help="Inicializar un repositorio multi-módulo (apps/, sdk/, scripts/, .vscode/).",
    )
    p_init_ws.add_argument("dir", help="Carpeta destino del workspace multi-módulo.")
    p_init_ws.set_defaults(func=cmd_init_workspace)

    p_logs = sub.add_parser("logs", help="Leer y seguir logs/host.log en color desde la terminal.")
    p_logs.add_argument("--path", help="Ruta explícita a host.log (opcional).")
    p_logs.add_argument("--lines", type=int, default=50, help="Cantidad de líneas finales a mostrar (default 50).")
    p_logs.add_argument("--follow", "-f", action="store_true", help="Seguir nuevas líneas en vivo.")
    p_logs.add_argument("--no-color", action="store_true", help="Desactivar códigos de color ANSI.")
    p_logs.set_defaults(func=cmd_logs)

    p_doc = sub.add_parser("doctor", help="Verificar versiones de Python, Node, Rust, runtime-lock.json y permisos.")
    p_doc.add_argument("--json", action="store_true", help="Mostrar salida en formato JSON.")
    p_doc.set_defaults(func=cmd_doctor)

    p_bench = sub.add_parser("bench", help="Medir tiempos de init(), get_ui_schema() y acciones SQLite del módulo.")
    p_bench.add_argument("dir", help="Carpeta del módulo.")
    p_bench.add_argument("--iterations", type=int, default=5, help="Cantidad de iteraciones (default 5).")
    p_bench.add_argument("--json", action="store_true", help="Mostrar resultados en formato JSON.")
    p_bench.set_defaults(func=cmd_bench)

    p_prev = sub.add_parser("preview-schema", help="Generar simulador HTML interactivo desde get_ui_schema() sin Tauri.")
    p_prev.add_argument("dir", help="Carpeta del módulo.")
    p_prev.add_argument("--out", help="Ruta del archivo HTML de salida (opcional).")
    p_prev.set_defaults(func=cmd_preview_schema)

    p_seed = sub.add_parser("seed", help="Poblar una base SQLite con filas realistas de prueba.")
    p_seed.add_argument("db", help="Ruta al archivo .sqlite destino.")
    p_seed.add_argument("--rows", type=int, default=500, help="Cantidad de filas a insertar (por defecto 500).")
    p_seed.add_argument("--table", default="gastos", help="Nombre de la tabla destino (por defecto gastos).")
    p_seed.add_argument("--seed", type=int, default=42, help="Semilla aleatoria reproducible.")
    p_seed.set_defaults(func=cmd_seed)

    p_sdk_docs = sub.add_parser("sdk-docs", help="Generar docs/SDK.md sincronizado desde sdk/host.pyi.")
    p_sdk_docs.add_argument("--stub", help="Ruta a sdk/host.pyi (opcional).")
    p_sdk_docs.add_argument("--out", help="Ruta de salida para SDK.md (por defecto docs/SDK.md).")
    p_sdk_docs.set_defaults(func=cmd_sdk_docs)

    p_ex = sub.add_parser("example-manifest", help="Exportar un module.toml de referencia comentado.")
    p_ex.add_argument("--out", help="Ruta del archivo de salida (si se omite imprime por stdout).")
    p_ex.set_defaults(func=cmd_example_manifest)

    p_sign = sub.add_parser("sign", help="Firmar un paquete .palta con minisign (Fase 10 #497).")
    p_sign.add_argument("file", help="Ruta del archivo .palta a firmar.")
    p_sign.add_argument("--key", help="Ruta a la clave secreta minisign (opcional).")
    p_sign.add_argument("--comment", help="Comentario confiable incluido en la firma.")
    p_sign.add_argument("--dry-run", action="store_true", help="Mostrar comando y SHA-256 sin ejecutar minisign.")
    p_sign.set_defaults(func=cmd_sign)

    p_bo = sub.add_parser("bundle-offline", help="Armar un kit instalable sin internet (Fase 10 #499).")
    p_bo.add_argument("--out", required=True, help="Carpeta destino del kit offline.")
    p_bo.add_argument("--host-bin", help="Ruta opcional al ejecutable del host paltaforma.")
    p_bo.add_argument("packages", nargs="*", help="Paquetes .palta a incluir en el kit.")
    p_bo.set_defaults(func=cmd_bundle_offline)

    p_aud = sub.add_parser("audit-module", help="Tablero de cumplimiento de contrato (0–100) (Fase 10 #500).")
    p_aud.add_argument("dir", help="Carpeta del módulo a auditar.")
    p_aud.add_argument("--json", action="store_true", help="Emitir reporte estructurado en JSON.")
    p_aud.set_defaults(func=cmd_audit_module)

    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
