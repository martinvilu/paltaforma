#!/usr/bin/env python3
"""Empaquetador determinista de aplicaciones `.palta` para paltaforma.

Uso:
  python3 scripts/package-app.py --all
  python3 scripts/package-app.py examples/gestor-gastos
  python3 scripts/package-app.py examples/kitchen-sink --out dist-apps/custom.palta
"""

from __future__ import annotations

import argparse
import hashlib
import pathlib
import sys
import tomllib
import zipfile

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_OUT_DIR = REPO_ROOT / "dist-apps"
DEFAULT_EXAMPLES_DIR = REPO_ROOT / "examples"

EXCLUDED_NAMES = {"__pycache__", ".DS_Store", ".pytest_cache", ".mypy_cache"}
EXCLUDED_SUFFIXES = {".pyc", ".pyo", ".palta", ".zip"}
FIXED_ZIP_TIME = (2026, 1, 1, 0, 0, 0)


def collect_app_files(app_dir: pathlib.Path) -> list[pathlib.Path]:
    files: list[pathlib.Path] = []
    for path in sorted(app_dir.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(app_dir)
        if any(part in EXCLUDED_NAMES or part.startswith(".") for part in rel.parts):
            continue
        if path.suffix.lower() in EXCLUDED_SUFFIXES:
            continue
        files.append(path)
    return files


def package_app(app_dir: pathlib.Path, out_path: pathlib.Path | None = None) -> pathlib.Path:
    app_dir = app_dir.resolve()
    manifest_path = app_dir / "module.toml"
    if not manifest_path.is_file():
        raise SystemExit(f"Error: falta module.toml en {app_dir}")

    manifest = tomllib.loads(manifest_path.read_text(encoding="utf-8"))
    mod = manifest.get("module", {})
    module_id = mod.get("id")
    version = mod.get("version")
    entry = mod.get("entry")
    icon = mod.get("icon")

    if not module_id or not version or not entry:
        raise SystemExit(f"Error: module.toml incompleto en {app_dir} (id/version/entry)")

    if not (app_dir / entry).is_file():
        raise SystemExit(f"Error: no existe el archivo entry '{entry}' en {app_dir}")

    if icon:
        icon_path = app_dir / icon
        if not icon_path.is_file():
            raise SystemExit(f"Error: no existe el ícono '{icon}' en {app_dir}")
        if not icon_path.read_bytes().startswith(b"\x89PNG\r\n\x1a\n"):
            raise SystemExit(f"Error: el ícono '{icon}' no tiene firma PNG válida")

    if out_path is None:
        DEFAULT_OUT_DIR.mkdir(parents=True, exist_ok=True)
        out_path = DEFAULT_OUT_DIR / f"{app_dir.name}-{version}.palta"
    else:
        out_path = out_path.resolve()
        out_path.parent.mkdir(parents=True, exist_ok=True)

    files = collect_app_files(app_dir)
    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for file_path in files:
            rel_posix = file_path.relative_to(app_dir).as_posix()
            info = zipfile.ZipInfo(filename=rel_posix, date_time=FIXED_ZIP_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            zf.writestr(info, file_path.read_bytes())

    digest = hashlib.sha256(out_path.read_bytes()).hexdigest()
    size = out_path.stat().st_size
    print(f"OK {out_path.relative_to(REPO_ROOT)} ({size} bytes, {len(files)} archivos, sha256={digest[:16]}...)")
    return out_path


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Empaqueta aplicaciones de paltaforma en formato .palta")
    parser.add_argument("app_dir", nargs="?", help="Directorio del módulo (ej. examples/gestor-gastos)")
    parser.add_argument("--all", action="store_true", help="Empaquetar todos los ejemplos en examples/")
    parser.add_argument("--out", type=pathlib.Path, default=None, help="Ruta de salida .palta (solo modo individual)")
    args = parser.parse_args(argv)

    if args.all:
        if args.out is not None:
            raise SystemExit("Error: --out no se puede combinar con --all")
        app_dirs = sorted(p for p in DEFAULT_EXAMPLES_DIR.iterdir() if p.is_dir() and (p / "module.toml").is_file())
        if not app_dirs:
            raise SystemExit("Error: no se encontraron ejemplos con module.toml en examples/")
        for d in app_dirs:
            package_app(d)
        return 0

    if not args.app_dir:
        parser.print_help()
        return 1

    package_app(pathlib.Path(args.app_dir), args.out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
