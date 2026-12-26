"""Generadores de documentación, HTML preview-schema y ejemplo `module.toml` para `paltaforma-cli`."""

from __future__ import annotations

import ast
import html as html_lib
import json
import re
from pathlib import Path


def slugify(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return s or "mi-app"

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
        lines.extend(
            [
                "",
                "## UX Release Checklist (Pre-publication)",
                "",
                "- [ ] Plain-language labels without internal jargon; single primary CTA per view.",
                "- [ ] Actionable empty states explaining the first step when tables have 0 rows.",
                "- [ ] Destructive/stateful actions provide `undo_action` or safe confirmation.",
                "- [ ] Keyboard navigation (`Tab`, `Esc`, `Ctrl+Enter`) verified with visible focus.",
            ]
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

    lines.extend(
        [
            "",
            "## Lista de verificación UX pre-publicación (UX Release Checklist)",
            "",
            "- [ ] **Claridad verbal rioplatense:** etiquetas claras con voseo, sin códigos técnicos ni jerga interna.",
            "- [ ] **Flujo de primer uso:** estados vacíos accionables (`empty_message`) cuando todavía no hay datos cargados.",
            "- [ ] **Recuperación ante errores y deshacer:** mensajes en 3 partes (*qué pasó + causa + acción*) y `undo_action` en operaciones frecuentes.",
            "- [ ] **Accesibilidad por teclado y contraste:** foco visible, `title` en todos los gráficos y `paltaforma check --strict` en verde.",
        ]
    )
    lines.append("")
    return "\n".join(lines)


def compute_schema_ux_audit(schema: dict, sample_data: dict[str, dict] | None = None) -> dict[str, object]:
    """Fase 11 #548: Mapa visual de jerarquía, conteo de controles por vista y tiempo estimado de carga."""
    views = [v for v in (schema.get("views") or []) if isinstance(v, dict)]
    view_summaries: list[dict[str, object]] = []
    total_controls = 0
    total_est_seconds = 0

    for idx, view in enumerate(views):
        vid = str(view.get("id") or f"v_{idx + 1}")
        vtitle = str(view.get("title") or vid)
        vtype = str(view.get("type") or "unknown")
        ctrl_count = 0
        est_seconds = 0
        sections: set[str] = set()

        if vtype == "form":
            in_schema = view.get("input_schema") if isinstance(view.get("input_schema"), dict) else {}
            props = in_schema.get("properties") if isinstance(in_schema.get("properties"), dict) else {}
            for pdef in props.values():
                if not isinstance(pdef, dict):
                    continue
                ctrl_count += 1
                sec = str(pdef.get("x-section") or "").strip()
                if sec:
                    sections.add(sec)
                ptype = str(pdef.get("type") or "string")
                xui = str(pdef.get("x-ui") or pdef.get("format") or "")
                if ptype == "boolean" or "enum" in pdef or xui in ("radio", "switch", "range", "color"):
                    est_seconds += 4
                elif xui in ("textarea", "markdown-editor", "repeater", "file-picker"):
                    est_seconds += 14
                else:
                    est_seconds += 7
        else:
            hdr_acts = view.get("header_actions") if isinstance(view.get("header_actions"), list) else []
            row_acts = view.get("row_actions") if isinstance(view.get("row_actions"), list) else []
            ctrl_count = len(hdr_acts) + len(row_acts)

        total_controls += ctrl_count
        total_est_seconds += est_seconds
        view_summaries.append(
            {
                "id": vid,
                "title": vtitle,
                "type": vtype,
                "controls": ctrl_count,
                "sections": sorted(sections),
                "estimated_seconds": est_seconds,
            }
        )

    lines = [
        f"Mapa UX del esquema declarativo ({len(views)} vista(s) · {total_controls} control(es) totales)",
    ]
    if len(views) > 6:
        lines.append(
            f"  ℹ Pestañas adaptativas (#504): las vistas 7..{len(views)} se agruparán automáticamente bajo 'Más ▾'."
        )
    for vs in view_summaries:
        est_part = f" · tiempo est. completado ~{vs['estimated_seconds']} s" if int(vs["estimated_seconds"]) > 0 else ""
        sec_part = f" · secciones: {', '.join(vs['sections'])}" if vs["sections"] else ""
        lines.append(
            f"  ├─ [{vs['type']}] {vs['title']} (id={vs['id']}) → {vs['controls']} control(es){sec_part}{est_part}"
        )

    return {
        "view_count": len(views),
        "total_controls": total_controls,
        "total_estimated_form_seconds": total_est_seconds,
        "views": view_summaries,
        "report_text": "\n".join(lines),
    }


def render_preview_schema_html(
    manifest: dict,
    schema: dict,
    sample_data: dict[str, dict],
    include_ux_audit: bool = False,
) -> str:
    """Fase 4 #196 + Fase 11 #548: Genera un simulador HTML standalone para probar get_ui_schema()."""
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

    ux_audit_html = ""
    if include_ux_audit:
        audit_info = compute_schema_ux_audit(schema, sample_data)
        ux_audit_html = (
            '<section class="panel ux-audit-panel" style="margin-bottom: 14px">'
            "<strong>Auditoría UX del esquema (#548)</strong>"
            f'<pre class="md-box">{html_lib.escape(str(audit_info["report_text"]))}</pre>'
            "</section>"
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
  <main>{ux_audit_html}{"".join(sections_html) or "<p>El esquema no declaró vistas.</p>"}</main>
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
