#!/usr/bin/env python3
"""
Genera la metadata del directorio de Paltapps para GitHub Pages:
- Empaqueta cada módulo válido de `examples/` (y `catalog/` si existe) en `site/packages/*.palta`
- Copia `icono.jpeg` y los íconos PNG de cada módulo en `site/assets/`
- Genera `site/registry.json` (contrato exacto de `src-tauri/src/registry.rs`)
- Genera `site/paltapps-metadata.json` (metadata enriquecida para `site/directorio.html`)
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import tomllib
import zipfile
from datetime import UTC, datetime
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SITE_DIR = REPO_ROOT / "site"
IGNORED_NAMES = {".DS_Store", "__pycache__", ".git", ".pytest_cache"}


def pack_deterministic_palta(mod_dir: Path, dest_palta: Path) -> tuple[str, int]:
    dest_palta.parent.mkdir(parents=True, exist_ok=True)
    files: list[Path] = []
    for p in sorted(mod_dir.rglob("*")):
        if any(part in IGNORED_NAMES or part.startswith(".") for part in p.relative_to(mod_dir).parts):
            continue
        if p.is_file() and not p.is_symlink():
            files.append(p)

    with zipfile.ZipFile(dest_palta, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for p in files:
            rel = p.relative_to(mod_dir).as_posix()
            zi = zipfile.ZipInfo(rel, date_time=(2026, 1, 1, 0, 0, 0))
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = 0o644 << 16
            zf.writestr(zi, p.read_bytes())

    raw = dest_palta.read_bytes()
    return hashlib.sha256(raw).hexdigest(), len(raw)


def summarize_permissions(perms: dict) -> tuple[str, list[str]]:
    summary: list[str] = []
    sqlite = perms.get("sqlite") or {}
    for alias, cfg in sqlite.items():
        summary.append(f"SQLite '{alias}' ({cfg.get('mode', 'read_write')}, {cfg.get('max_size_mb', 50)} MB)")

    typst = perms.get("typst")
    if isinstance(typst, dict) and typst.get("enabled", True):
        summary.append("Informes PDF con Typst")

    files = perms.get("files")
    if isinstance(files, dict):
        exts = ", ".join(files.get("read_extensions", [])[:4])
        summary.append(f"Archivos locales ({exts or 'lectura/escritura'})")

    folders = perms.get("folders")
    if isinstance(folders, dict):
        mode = "solo lectura" if folders.get("read_only", True) else "lectura/escritura"
        summary.append(f"Carpetas persistentes ({mode})")

    sidecar = perms.get("sidecar")
    if isinstance(sidecar, dict) and sidecar.get("allowed_sidecars"):
        summary.append(f"Sidecar ({', '.join(sidecar['allowed_sidecars'])})")

    net = perms.get("net")
    privacy_level = "solo_local"
    if isinstance(net, dict):
        hosts = net.get("allowed_hosts") or []
        local_hosts = net.get("allowed_local_hosts") or []
        if hosts or net.get("allow_user_urls"):
            privacy_level = "https"
            summary.append(f"Red HTTPS ({', '.join(hosts[:3]) or 'dominios aprobados'})")
        elif local_hosts:
            privacy_level = "lan"
            summary.append(f"Red LAN ({', '.join(local_hosts[:2])})")

    if not summary:
        summary.append("Sin permisos especiales (solo memoria y UI)")
    return privacy_level, summary


def discover_module_dirs() -> list[Path]:
    found: list[Path] = []
    for base_name in ("examples", "catalog"):
        base = REPO_ROOT / base_name
        if not base.is_dir():
            continue
        for child in sorted(base.iterdir()):
            if child.is_dir() and (child / "module.toml").is_file():
                found.append(child)
    return found


DEFAULT_REPO_SLUG = "martinvilu/paltaforma"


def read_host_version() -> str:
    tauri_conf = REPO_ROOT / "src-tauri" / "tauri.conf.json"
    if tauri_conf.is_file():
        try:
            data = json.loads(tauri_conf.read_text(encoding="utf-8"))
            if data.get("version"):
                return str(data["version"])
        except (OSError, json.JSONDecodeError):
            return "1.0.0"
    return "1.0.0"


def parse_sha256sums(text: str | None) -> dict[str, str]:
    """Parsea un archivo estilo `SHA256SUMS.txt` (`<sha256>  <archivo>`)."""
    if not text:
        return {}
    mapping: dict[str, str] = {}
    for line in text.splitlines():
        clean = line.strip()
        if not clean or clean.startswith("#"):
            continue
        parts = clean.split()
        if len(parts) < 2:
            continue
        digest = parts[0].lower()
        if len(digest) == 64 and all(ch in "0123456789abcdef" for ch in digest):
            fname = parts[-1].lstrip("*")
            mapping[Path(fname).name] = digest
    return mapping


def classify_release_asset(file_name: str) -> dict[str, object] | None:
    """Clasifica un instalador binario de Tauri v2 por plataforma, arquitectura y formato."""
    low = file_name.lower()
    if low in {"sha256sums.txt", "releases-manifest.json"} or low.endswith((".sig", ".minisig", ".json", ".txt")):
        return None

    arch = "x64"
    if any(tok in low for tok in ("aarch64", "arm64")):
        arch = "arm64"
    elif "universal" in low:
        arch = "universal"

    if low.endswith(".msi"):
        return {
            "platform": "windows",
            "arch": arch,
            "format": "msi",
            "label": "Instalador Windows (.msi)",
            "recommended": True,
        }
    if low.endswith(".exe"):
        return {
            "platform": "windows",
            "arch": arch,
            "format": "exe",
            "label": "Instalador NSIS (.exe)",
            "recommended": False,
        }
    if low.endswith(".dmg"):
        arch_lbl = "Apple Silicon (M1–M4)" if arch == "arm64" else ("Universal" if arch == "universal" else "Intel (x64)")
        return {
            "platform": "macos",
            "arch": arch,
            "format": "dmg",
            "label": f"Imagen macOS {arch_lbl} (.dmg)",
            "recommended": True,
        }
    if low.endswith(".appimage"):
        return {
            "platform": "linux",
            "arch": arch,
            "format": "appimage",
            "label": "AppImage portable (.AppImage)",
            "recommended": True,
        }
    if low.endswith(".deb"):
        return {
            "platform": "linux",
            "arch": arch,
            "format": "deb",
            "label": "Paquete Debian / Ubuntu (.deb)",
            "recommended": False,
        }
    if low.endswith(".rpm"):
        return {
            "platform": "linux",
            "arch": arch,
            "format": "rpm",
            "label": "Paquete Fedora / openSUSE (.rpm)",
            "recommended": False,
        }
    return None


def build_releases_catalog(
    repo_slug: str = DEFAULT_REPO_SLUG,
    host_version: str | None = None,
    release_payload: dict | None = None,
    checksums_text: str | None = None,
) -> dict[str, object]:
    """Construye el catálogo estático `releases.json` para GitHub Pages (Step 1 de la landing)."""
    version = host_version or read_host_version()
    clean_repo = (repo_slug or DEFAULT_REPO_SLUG).strip("/")
    releases_page_url = f"https://github.com/{clean_repo}/releases"
    checksums_map = parse_sha256sums(checksums_text)

    platforms_meta = {
        "windows": {
            "id": "windows",
            "name": "Windows",
            "requirements": "Windows 10 / 11 (64 bits, WebView2 incluido)",
            "expected_formats": [".msi", ".exe"],
            "installers": [],
        },
        "macos": {
            "id": "macos",
            "name": "macOS",
            "requirements": "macOS 12+ (Apple Silicon y Intel)",
            "expected_formats": [".dmg (arm64)", ".dmg (x64)"],
            "installers": [],
        },
        "linux": {
            "id": "linux",
            "name": "Linux",
            "requirements": "Ubuntu 22.04+, Debian 12+, Fedora (x86_64 · WebKitGTK 4.1)",
            "expected_formats": [".AppImage", ".deb", ".rpm"],
            "installers": [],
        },
    }

    if not release_payload:
        return {
            "schema_version": 1,
            "status": "pending",
            "repo": clean_repo,
            "version": version,
            "tag": f"v{version}",
            "published_at": None,
            "release_url": f"{releases_page_url}/latest",
            "releases_page_url": releases_page_url,
            "checksums_url": None,
            "prerelease": False,
            "platforms": platforms_meta,
            "assets": [],
        }

    tag = str(release_payload.get("tag_name") or f"v{version}")
    release_version = tag.lstrip("v") or version
    checksums_url = None
    all_assets: list[dict[str, object]] = []

    for raw_asset in release_payload.get("assets") or []:
        name = str(raw_asset.get("name") or "")
        dl_url = str(raw_asset.get("browser_download_url") or "")
        size_bytes = int(raw_asset.get("size") or 0)
        if not name or not dl_url:
            continue
        if name.lower() == "sha256sums.txt":
            checksums_url = dl_url
            continue
        meta = classify_release_asset(name)
        if not meta:
            continue
        entry = {
            "platform": meta["platform"],
            "arch": meta["arch"],
            "format": meta["format"],
            "label": meta["label"],
            "recommended": bool(meta["recommended"]),
            "file_name": name,
            "download_url": dl_url,
            "size_bytes": size_bytes,
            "sha256": checksums_map.get(name),
        }
        all_assets.append(entry)
        plat_key = str(meta["platform"])
        if plat_key in platforms_meta:
            platforms_meta[plat_key]["installers"].append(entry)  # type: ignore[union-attr]

    # Ordenar instaladores de cada plataforma poniendo recomendados primero
    for pdata in platforms_meta.values():
        installers = pdata["installers"]
        assert isinstance(installers, list)
        installers.sort(key=lambda it: (not bool(it["recommended"]), str(it["arch"]), str(it["format"])))

    return {
        "schema_version": 1,
        "status": "published" if all_assets else "pending",
        "repo": clean_repo,
        "version": release_version,
        "tag": tag,
        "name": str(release_payload.get("name") or f"paltaforma {tag}"),
        "published_at": release_payload.get("published_at"),
        "release_url": str(release_payload.get("html_url") or f"{releases_page_url}/tag/{tag}"),
        "releases_page_url": releases_page_url,
        "checksums_url": checksums_url,
        "prerelease": bool(release_payload.get("prerelease", False)),
        "platforms": platforms_meta,
        "assets": all_assets,
    }


def build_pages_directory(
    base_url: str,
    output_dir: Path,
    repo_slug: str = DEFAULT_REPO_SLUG,
    release_payload: dict | None = None,
    checksums_text: str | None = None,
) -> None:
    clean_base = base_url.rstrip("/")
    packages_dir = output_dir / "packages"
    icons_dir = output_dir / "assets" / "icons"
    packages_dir.mkdir(parents=True, exist_ok=True)
    icons_dir.mkdir(parents=True, exist_ok=True)

    # Copiar icono.jpeg principal al sitio si existe
    root_icon = REPO_ROOT / "icono.jpeg"
    if root_icon.is_file():
        shutil.copy2(root_icon, output_dir / "assets" / "icono.jpeg")

    registry_modules = []
    metadata_modules = []
    published_at = datetime.now(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")

    for mod_dir in discover_module_dirs():
        manifest = tomllib.loads((mod_dir / "module.toml").read_text(encoding="utf-8"))
        mod = manifest["module"]
        ui = manifest.get("ui") or {}
        runtime = manifest.get("runtime") or {}
        perms = manifest.get("permissions") or {}

        module_id = str(mod["id"])
        version = str(mod["version"])
        palta_name = f"{module_id}-{version}.palta"
        palta_path = packages_dir / palta_name
        sha256_hex, size_bytes = pack_deterministic_palta(mod_dir, palta_path)

        icon_rel = mod.get("icon")
        icon_url = "assets/icono.jpeg"
        if icon_rel and (mod_dir / icon_rel).is_file():
            icon_dest = icons_dir / f"{module_id}.png"
            shutil.copy2(mod_dir / icon_rel, icon_dest)
            icon_url = f"assets/icons/{module_id}.png"

        download_url = f"{clean_base}/packages/{palta_name}" if clean_base else f"packages/{palta_name}"
        privacy_level, permissions_summary = summarize_permissions(perms)

        registry_modules.append(
            {
                "module_id": module_id,
                "name": str(mod["name"]),
                "summary": str(mod["summary"]),
                "version": version,
                "category": mod.get("category") or "General",
                "min_host_version": str(mod["min_host_version"]),
                "download_url": download_url,
                "sha256": sha256_hex,
                "size_bytes": size_bytes,
            }
        )

        metadata_modules.append(
            {
                "module_id": module_id,
                "name": str(mod["name"]),
                "summary": str(mod["summary"]),
                "version": version,
                "category": mod.get("category") or "General",
                "keywords": list(mod.get("keywords") or []),
                "min_host_version": str(mod["min_host_version"]),
                "ui_mode": str(ui.get("mode", "declarative")),
                "supports_profiles": bool(mod.get("supports_profiles", True)),
                "dependencies": list(runtime.get("dependencies") or []),
                "privacy_level": privacy_level,
                "permissions_summary": permissions_summary,
                "icon_url": icon_url,
                "package_file": f"packages/{palta_name}",
                "download_url": download_url,
                "sha256": sha256_hex,
                "size_bytes": size_bytes,
            }
        )

    registry_payload = {
        "schema_version": 1,
        "published_at": published_at,
        "modules": registry_modules,
    }
    host_ver = read_host_version()
    metadata_payload = {
        "schema_version": 1,
        "host_version": host_ver,
        "published_at": published_at,
        "registry_url": f"{clean_base}/registry.json" if clean_base else "registry.json",
        "total": len(metadata_modules),
        "paltapps": metadata_modules,
    }

    (output_dir / "registry.json").write_text(
        json.dumps(registry_payload, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    (output_dir / "paltapps-metadata.json").write_text(
        json.dumps(metadata_payload, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    # ── Catálogo estático 1: Aplicaciones (`apps-catalog.json`) ──
    apps_catalog_payload = {
        "schema_version": 1,
        "kind": "apps",
        "host_version": host_ver,
        "published_at": published_at,
        "registry_url": f"{clean_base}/registry.json" if clean_base else "registry.json",
        "total": len(metadata_modules),
        "items": metadata_modules,
    }
    (output_dir / "apps-catalog.json").write_text(
        json.dumps(apps_catalog_payload, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    # ── Catálogo estático 2: Plantillas Typst (`templates-catalog.json` + bundle .zip verificable) ──
    tpl_src_dir = REPO_ROOT / "catalog" / "templates"
    tpl_out_dir = output_dir / "templates"
    tpl_out_dir.mkdir(parents=True, exist_ok=True)
    templates_items = []
    if (tpl_src_dir / "index.json").is_file():
        tpl_idx = json.loads((tpl_src_dir / "index.json").read_text(encoding="utf-8"))
        for entry in tpl_idx.get("templates") or []:
            fname = str(entry["file"])
            src_file = tpl_src_dir / fname
            if not src_file.is_file():
                continue
            dest_file = tpl_out_dir / fname
            shutil.copy2(src_file, dest_file)
            raw = dest_file.read_bytes()
            sha = hashlib.sha256(raw).hexdigest()
            dl_url = f"{clean_base}/templates/{fname}" if clean_base else f"templates/{fname}"
            templates_items.append(
                {
                    "id": str(entry["id"]),
                    "name": str(entry["name"]),
                    "summary": str(entry["summary"]),
                    "category": str(entry.get("category") or "General"),
                    "paper": str(entry.get("paper") or "a4"),
                    "version": str(entry.get("version") or "1.0.0"),
                    "author": str(entry.get("author") or "Comunidad"),
                    "license": str(entry.get("license") or "MIT"),
                    "tags": list(entry.get("tags") or []),
                    "compatible_with": list(entry.get("compatible_with") or []),
                    "file": f"templates/{fname}",
                    "download_url": dl_url,
                    "sha256": sha,
                    "size_bytes": len(raw),
                }
            )

    # Generar paquete comunitario .zip con todas las plantillas + manifest.json (Fase 7 #326)
    pack_meta = None
    if templates_items:
        pack_path = tpl_out_dir / "community-templates-pack.zip"
        with zipfile.ZipFile(pack_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
            pack_manifest = {
                "schema_version": 1,
                "name": "Paquete comunitario de plantillas Typst",
                "published_at": published_at,
                "templates": [
                    {"id": t["id"], "file": Path(t["file"]).name, "sha256": t["sha256"]}
                    for t in templates_items
                ],
            }
            zi_m = zipfile.ZipInfo("manifest.json", date_time=(2026, 1, 1, 0, 0, 0))
            zi_m.compress_type = zipfile.ZIP_DEFLATED
            zf.writestr(zi_m, json.dumps(pack_manifest, indent=2, ensure_ascii=False).encode("utf-8"))
            for t in templates_items:
                f_only = Path(t["file"]).name
                zi = zipfile.ZipInfo(f_only, date_time=(2026, 1, 1, 0, 0, 0))
                zi.compress_type = zipfile.ZIP_DEFLATED
                zf.writestr(zi, (tpl_out_dir / f_only).read_bytes())
        pack_raw = pack_path.read_bytes()
        pack_meta = {
            "file": "templates/community-templates-pack.zip",
            "download_url": (
                f"{clean_base}/templates/community-templates-pack.zip"
                if clean_base
                else "templates/community-templates-pack.zip"
            ),
            "sha256": hashlib.sha256(pack_raw).hexdigest(),
            "size_bytes": len(pack_raw),
        }

    templates_catalog_payload = {
        "schema_version": 1,
        "kind": "templates",
        "published_at": published_at,
        "total": len(templates_items),
        "bundle": pack_meta,
        "items": templates_items,
    }
    (output_dir / "templates-catalog.json").write_text(
        json.dumps(templates_catalog_payload, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    # ── Catálogo estático 3: Extensiones (`extensions-catalog.json`) ──
    ext_src_dir = REPO_ROOT / "catalog" / "extensions"
    ext_out_dir = output_dir / "extensions"
    ext_out_dir.mkdir(parents=True, exist_ok=True)
    extensions_items = []
    if (ext_src_dir / "index.json").is_file():
        ext_idx = json.loads((ext_src_dir / "index.json").read_text(encoding="utf-8"))
        for entry in ext_idx.get("extensions") or []:
            fname = str(entry["file"])
            src_file = ext_src_dir / fname
            if not src_file.is_file():
                continue
            dest_file = ext_out_dir / fname
            shutil.copy2(src_file, dest_file)
            raw = dest_file.read_bytes()
            sha = hashlib.sha256(raw).hexdigest()
            dl_url = f"{clean_base}/extensions/{fname}" if clean_base else f"extensions/{fname}"
            extensions_items.append(
                {
                    "id": str(entry["id"]),
                    "kind": str(entry.get("kind") or "extension"),
                    "name": str(entry["name"]),
                    "summary": str(entry["summary"]),
                    "category": str(entry.get("category") or "General"),
                    "version": str(entry.get("version") or "1.0.0"),
                    "author": str(entry.get("author") or "Comunidad"),
                    "license": str(entry.get("license") or "MIT"),
                    "trust_level": str(entry.get("trust_level") or "sandboxed"),
                    "min_host_version": str(entry.get("min_host_version") or "0.3.0"),
                    "tags": list(entry.get("tags") or []),
                    "file": f"extensions/{fname}",
                    "download_url": dl_url,
                    "sha256": sha,
                    "size_bytes": len(raw),
                }
            )

    # Incluir el paquete comunitario de plantillas también como extensión descargable
    if pack_meta:
        extensions_items.append(
            {
                "id": "ext.templates.community-pack",
                "kind": "template_pack",
                "name": "Paquete comunitario de plantillas Typst (.zip)",
                "summary": f"Colección verificada por SHA-256 con {len(templates_items)} plantillas listas para importar desde el Gestor de plantillas.",
                "category": "Plantillas",
                "version": "1.0.0",
                "author": "Comunidad paltaforma",
                "license": "MIT",
                "trust_level": "verified_sha256",
                "min_host_version": "0.3.0",
                "tags": ["typst", "plantillas", "pack", "zip"],
                "file": pack_meta["file"],
                "download_url": pack_meta["download_url"],
                "sha256": pack_meta["sha256"],
                "size_bytes": pack_meta["size_bytes"],
            }
        )

    extensions_catalog_payload = {
        "schema_version": 1,
        "kind": "extensions",
        "published_at": published_at,
        "total": len(extensions_items),
        "items": extensions_items,
    }
    (output_dir / "extensions-catalog.json").write_text(
        json.dumps(extensions_catalog_payload, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    # ── Catálogo estático 4: Binarios de Release (`releases.json`) ──
    releases_payload = build_releases_catalog(
        repo_slug=repo_slug,
        host_version=read_host_version(),
        release_payload=release_payload,
        checksums_text=checksums_text,
    )
    (output_dir / "releases.json").write_text(
        json.dumps(releases_payload, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    print(
        f"OK ✓ Catálogos generados en {output_dir}: "
        f"{len(metadata_modules)} apps (apps-catalog.json), "
        f"{len(templates_items)} plantillas (templates-catalog.json), "
        f"{len(extensions_items)} extensiones (extensions-catalog.json) y "
        f"releases ({releases_payload['status']}, {len(releases_payload['assets'])} binario(s) en releases.json)."
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Construye la metadata y paquetes .palta para GitHub Pages.")
    parser.add_argument(
        "--base-url",
        default="",
        help="URL base pública de GitHub Pages (ej. https://usuario.github.io/paltaforma).",
    )
    parser.add_argument(
        "--out",
        default=str(SITE_DIR),
        help="Directorio de salida del sitio estático (por defecto: site/).",
    )
    parser.add_argument(
        "--repo",
        default=DEFAULT_REPO_SLUG,
        help="Repositorio GitHub (owner/repo) usado para enlaces de GitHub Releases.",
    )
    parser.add_argument(
        "--release-json",
        default="",
        help="Ruta opcional a un JSON de GitHub Release (`gh api repos/.../releases/latest`).",
    )
    parser.add_argument(
        "--checksums-file",
        default="",
        help="Ruta opcional a un archivo SHA256SUMS.txt descargado del release.",
    )
    args = parser.parse_args(argv)

    release_payload = None
    if args.release_json:
        rj = Path(args.release_json)
        if rj.is_file():
            raw_rj = rj.read_text(encoding="utf-8").strip()
            if raw_rj:
                parsed = json.loads(raw_rj)
                if isinstance(parsed, dict) and parsed.get("tag_name"):
                    release_payload = parsed

    checksums_text = None
    if args.checksums_file:
        cf = Path(args.checksums_file)
        if cf.is_file():
            checksums_text = cf.read_text(encoding="utf-8")

    build_pages_directory(
        args.base_url,
        Path(args.out).resolve(),
        repo_slug=args.repo,
        release_payload=release_payload,
        checksums_text=checksums_text,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
