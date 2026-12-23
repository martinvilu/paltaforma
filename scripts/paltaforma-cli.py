#!/usr/bin/env python3
"""
CLI para desarrolladores de paltaforma (QoL #91, #94, #100).

Comandos:
  python3 scripts/paltaforma-cli.py new <nombre> [--id org.ejemplo.miapp] [--dir ruta]
  python3 scripts/paltaforma-cli.py check <carpeta_modulo>
  python3 scripts/paltaforma-cli.py docs <carpeta_modulo> [--out FICHA.md]
"""

from __future__ import annotations

import argparse
import json
import re
import struct
import sys
import tomllib
import zlib
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
RUNTIME_LOCK_PATH = REPO_ROOT / "src-tauri" / "runtime-lock.json"

MODULE_ID_RE = re.compile(r"^[a-z0-9]+(\.[a-z0-9-]+){2,}$")
SEMVER_RE = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$")
PKG_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]+")
MAX_ICON_BYTES = 128 * 1024
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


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
    (target / "module.toml").write_text(manifest, encoding="utf-8")

    main_py = f'''import host


async def init():
    db = host.sqlite("principal")
    await db.migrate(
        1,
        [
            {{
                "version": 1,
                "sql": """
                    CREATE TABLE IF NOT EXISTS notas (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        titulo TEXT NOT NULL,
                        creado_en TEXT DEFAULT (datetime('now'))
                    );
                """,
            }}
        ],
    )


async def get_ui_schema():
    return {{
        "views": [
            {{
                "id": "nueva",
                "title": "Nueva nota",
                "type": "form",
                "action": "crear_nota",
                "submit_label": "Guardar nota",
                "input_schema": {{
                    "type": "object",
                    "required": ["titulo"],
                    "properties": {{
                        "titulo": {{"type": "string", "title": "Título", "minLength": 2}}
                    }},
                }},
            }},
            {{
                "id": "listado",
                "title": "Listado",
                "type": "data_table",
                "data_action": "listar_notas",
            }},
        ]
    }}


async def run_action(action: str, payload: dict):
    db = host.sqlite("principal")
    if action == "crear_nota":
        titulo = str(payload.get("titulo", "")).strip()
        await db.execute("INSERT INTO notas (titulo) VALUES (?1)", [titulo])
        return {{
            "type": "notification",
            "level": "success",
            "message": f"Nota '{{titulo}}' guardada.",
            "refresh_views": ["listado"],
        }}
    if action == "listar_notas":
        res = await db.query("SELECT id, titulo, creado_en FROM notas ORDER BY id DESC")
        return {{
            "type": "table",
            "columns": ["ID", "Título", "Creado"],
            "rows": res["rows"],
        }}
    return {{"type": "notification", "level": "warning", "message": f"Acción desconocida: {{action}}"}}
'''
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
    def test_flujo_basico(self):
        async def run():
            with install_simulator():
                import importlib.util
                spec = importlib.util.spec_from_file_location("mod_under_test", Path(__file__).parent / "main.py")
                mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod)
                await mod.init()
                res = await mod.run_action("crear_nota", {"titulo": "Primera prueba"})
                self.assertEqual(res["level"], "success")
                tbl = await mod.run_action("listar_notas", {})
                self.assertEqual(len(tbl["rows"]), 1)
        asyncio.run(run())


if __name__ == "__main__":
    unittest.main()
'''
    (target / "test_app.py").write_text(test_py, encoding="utf-8")
    print(f"Módulo '{name}' creado en: {target}")
    print(f"Podés validarlo con: python3 scripts/paltaforma-cli.py check {target}")
    return 0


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
    except Exception as exc:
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
    assert manifest is not None
    mod = manifest["module"]
    print(f"OK ✓ {mod['name']} ({mod['id']} v{mod['version']}) pasó todas las validaciones.")
    return 0


def render_module_docs(manifest: dict) -> str:
    mod = manifest.get("module") or {}
    runtime = manifest.get("runtime") or {}
    ui = manifest.get("ui") or {}
    perms = manifest.get("permissions") or {}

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


def cmd_docs(args: argparse.Namespace) -> int:
    mod_dir = Path(args.dir).resolve()
    errors, _, manifest = validate_module_dir(mod_dir)
    if errors or manifest is None:
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
        return 1
    md = render_module_docs(manifest)
    if args.out:
        out_path = Path(args.out).resolve()
        out_path.write_text(md, encoding="utf-8")
        print(f"Documentación generada en: {out_path}")
    else:
        print(md)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="paltaforma-cli", description="Herramientas CLI para módulos de paltaforma.")
    sub = parser.add_subparsers(dest="command", required=True)

    p_new = sub.add_parser("new", help="Crear estructura base de un módulo nuevo.")
    p_new.add_argument("name", help="Nombre visible de la aplicación.")
    p_new.add_argument("--id", help="Identificador DNS inverso (ej. org.ejemplo.miapp).")
    p_new.add_argument("--dir", help="Carpeta destino.")
    p_new.set_defaults(func=cmd_new)

    p_check = sub.add_parser("check", help="Validar module.toml, ícono y dependencias de un módulo.")
    p_check.add_argument("dir", help="Carpeta del módulo a validar.")
    p_check.set_defaults(func=cmd_check)

    p_docs = sub.add_parser("docs", help="Generar ficha técnica Markdown desde module.toml.")
    p_docs.add_argument("dir", help="Carpeta del módulo.")
    p_docs.add_argument("--out", help="Ruta del archivo .md de salida (opcional).")
    p_docs.set_defaults(func=cmd_docs)

    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
