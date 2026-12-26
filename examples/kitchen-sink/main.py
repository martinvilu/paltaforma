"""Aplicación Kitchen Sink para `paltaforma`.

Demuestra todos los controles declarativos del paquete `src/controls/`:
- Visualización: cards (KPIs), charts (bar, bar-horizontal, line, donut),
  progress_list, key_value, timeline, data_table (ordenable/filtrable/paginada) y markdown.
- Carga de datos: text, number, range (slider), date, time, select, radio,
  multiselect, tags, switch, color y file-picker.
- Redacción de texto: markdown-editor (barra de formato + vista previa segura),
  textarea con contador y code editor JSON con validación en vivo.
"""

from __future__ import annotations

import json

import host

PAGE_SIZE = 20


async def init() -> None:
    db = host.sqlite("principal")
    await db.migrate(
        target_version=1,
        migrations=[
            {
                "version": 1,
                "sql": """
                    CREATE TABLE IF NOT EXISTS registros (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        titulo TEXT NOT NULL,
                        categoria TEXT NOT NULL,
                        prioridad TEXT NOT NULL,
                        puntaje REAL NOT NULL,
                        fecha TEXT NOT NULL,
                        activo INTEGER NOT NULL DEFAULT 1,
                        etiquetas TEXT NOT NULL DEFAULT '[]',
                        color TEXT NOT NULL DEFAULT '#2d6a4f',
                        creado_en TEXT DEFAULT CURRENT_TIMESTAMP
                    );
                    CREATE TABLE IF NOT EXISTS documentos (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        titulo TEXT NOT NULL,
                        resumen TEXT NOT NULL,
                        cuerpo_md TEXT NOT NULL,
                        metadata_json TEXT NOT NULL DEFAULT '{}',
                        creado_en TEXT DEFAULT CURRENT_TIMESTAMP
                    );
                """,
            }
        ],
    )

    existing = await db.query("SELECT COUNT(*) FROM registros")
    if existing["rows"][0][0] == 0:
        await db.transaction(
            [
                {
                    "sql": (
                        "INSERT INTO registros (titulo, categoria, prioridad, puntaje, fecha, activo, etiquetas, color) "
                        "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)"
                    ),
                    "args": [
                        "Relevamiento de ventas Q1",
                        "Operaciones",
                        "Alta",
                        88.0,
                        "2026-03-15",
                        1,
                        json.dumps(["ventas", "q1"]),
                        "#2d6a4f",
                    ],
                },
                {
                    "sql": (
                        "INSERT INTO registros (titulo, categoria, prioridad, puntaje, fecha, activo, etiquetas, color) "
                        "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)"
                    ),
                    "args": [
                        "Migración de planillas CSV",
                        "Datos",
                        "Media",
                        74.0,
                        "2026-06-10",
                        1,
                        json.dumps(["csv", "sqlite"]),
                        "#2b6cb0",
                    ],
                },
                {
                    "sql": (
                        "INSERT INTO registros (titulo, categoria, prioridad, puntaje, fecha, activo, etiquetas, color) "
                        "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)"
                    ),
                    "args": [
                        "Rediseño de informes Typst",
                        "Informes",
                        "Alta",
                        95.0,
                        "2026-09-22",
                        1,
                        json.dumps(["pdf", "typst"]),
                        "#d97706",
                    ],
                },
                {
                    "sql": (
                        "INSERT INTO registros (titulo, categoria, prioridad, puntaje, fecha, activo, etiquetas, color) "
                        "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)"
                    ),
                    "args": [
                        "Auditoría de seguridad local",
                        "Seguridad",
                        "Baja",
                        62.0,
                        "2026-11-30",
                        0,
                        json.dumps(["csp", "ssrf"]),
                        "#7c3aed",
                    ],
                },
            ]
        )


async def get_ui_schema() -> dict:
    carga_schema = {
        "type": "object",
        "required": ["titulo", "categoria", "puntaje", "fecha"],
        "properties": {
            "titulo": {
                "type": "string",
                "title": "Título del registro",
                "x-section": "Datos principales",
                "x-placeholder": "Ej. Relevamiento mensual",
                "maxLength": 120,
            },
            "categoria": {
                "type": "string",
                "title": "Categoría (select)",
                "x-section": "Datos principales",
                "enum": ["Operaciones", "Datos", "Informes", "Seguridad"],
                "default": "Operaciones",
            },
            "prioridad": {
                "type": "string",
                "title": "Prioridad (radio)",
                "x-section": "Datos principales",
                "x-ui": "radio",
                "enum": ["Baja", "Media", "Alta"],
                "default": "Media",
            },
            "puntaje": {
                "type": "number",
                "title": "Puntaje de avance (slider)",
                "x-section": "Datos principales",
                "x-ui": "range",
                "minimum": 0,
                "maximum": 100,
                "x-step": 5,
                "x-unit": "pts",
                "default": 75,
            },
            "fecha": {
                "type": "string",
                "format": "date",
                "title": "Fecha",
                "x-section": "Datos principales",
                "default": "2026-12-23",
            },
            "hora": {
                "type": "string",
                "format": "time",
                "title": "Hora de corte",
                "x-section": "Datos principales",
                "default": "09:30",
            },
            "canales": {
                "type": "array",
                "title": "Canales incluidos (multiselect)",
                "x-section": "Clasificación y adjuntos",
                "x-ui": "multiselect",
                "items": {"type": "string", "enum": ["Web", "Escritorio", "PDF", "CSV"]},
                "default": ["Escritorio", "PDF"],
            },
            "etiquetas": {
                "type": "array",
                "title": "Etiquetas dinámicas (tags)",
                "x-section": "Clasificación y adjuntos",
                "x-ui": "tags",
                "default": ["demo", "fase-1"],
            },
            "activo": {
                "type": "boolean",
                "title": "Estado (switch)",
                "x-section": "Clasificación y adjuntos",
                "x-ui": "switch",
                "x-label": "Registro activo",
                "default": True,
            },
            "color": {
                "type": "string",
                "title": "Color identificador (color)",
                "x-section": "Clasificación y adjuntos",
                "x-ui": "color",
                "default": "#2d6a4f",
            },
            "adjunto": {
                "type": "object",
                "title": "Archivo opcional (Powerbox file-picker)",
                "x-section": "Clasificación y adjuntos",
                "x-ui": "file-picker",
                "x-accept": [".csv", ".txt", ".md"],
            },
        },
    }

    redaccion_schema = {
        "type": "object",
        "required": ["titulo", "cuerpo_md"],
        "properties": {
            "titulo": {
                "type": "string",
                "title": "Título del documento",
                "default": "Nota de avance",
                "maxLength": 120,
            },
            "resumen": {
                "type": "string",
                "title": "Resumen ejecutivo (textarea con contador)",
                "x-ui": "textarea",
                "x-rows": 3,
                "maxLength": 280,
                "default": "Resumen breve del período actual con los hitos verificados.",
            },
            "cuerpo_md": {
                "type": "string",
                "title": "Contenido (editor Markdown con vista previa segura)",
                "x-ui": "markdown-editor",
                "x-rows": 9,
                "default": (
                    "## Estado del proyecto\n\n"
                    "- Se verificaron **todos** los controles declarativos.\n"
                    "- El renderizador bloquea HTML crudo y mantiene `enlaces` seguros.\n\n"
                    "> Probá alternar entre **Editar** y **Vista previa** arriba.\n"
                ),
            },
            "metadata_json": {
                "type": "string",
                "title": "Metadatos estructurados (editor de código JSON)",
                "x-ui": "code",
                "x-language": "json",
                "x-rows": 5,
                "default": '{\n  "autor": "Equipo paltaforma",\n  "version": "1.0"\n}',
            },
        },
    }

    return {
        "views": [
            {
                "id": "tablero",
                "title": "Visualización",
                "type": "dashboard",
                "data_action": "cargar_tablero",
                "header_actions": [
                    {"id": "pdf_report", "label": "Exportar informe PDF", "action": "exportar_informe_pdf"}
                ],
            },
            {
                "id": "carga",
                "title": "Carga de datos",
                "type": "form",
                "input_schema": carga_schema,
                "action": "guardar_registro",
                "submit_label": "Guardar registro",
            },
            {
                "id": "redaccion",
                "title": "Redacción de texto",
                "type": "form",
                "input_schema": redaccion_schema,
                "action": "guardar_documento",
                "submit_label": "Guardar y previsualizar",
            },
            {
                "id": "tabla",
                "title": "Tabla de datos",
                "type": "data_table",
                "data_action": "listar_registros",
                "header_actions": [
                    {"id": "pdf_table", "label": "Exportar tabla PDF", "action": "exportar_tabla_pdf"}
                ],
            },
            {
                "id": "ux_patrones",
                "title": "Patrones UI/UX",
                "type": "form",
                "action": "demo_ux_guardar",
                "submit_label": "Guardar comprobante",
                "input_schema": {
                    "type": "object",
                    "x-save-and-new": True,
                    "required": ["cuit_emisor", "monto"],
                    "properties": {
                        "fecha_lote": {
                            "type": "string",
                            "format": "date",
                            "title": "Fecha del lote (campo fijo)",
                            "x-section": "Contexto repetitivo (x-sticky)",
                            "x-sticky": True,
                            "default": "2026-12-25",
                            "x-format-hint": "Se conserva automáticamente al usar «Guardar y cargar otro»",
                        },
                        "cuit_emisor": {
                            "type": "string",
                            "title": "CUIT del emisor (entrada tolerante)",
                            "x-section": "Entradas tolerantes y pistas persistentes",
                            "pattern": r"^\d{2}-\d{8}-\d{1}$",
                            "x-format": "cuit",
                            "x-forgiving": "tax_id",
                            "x-format-hint": "Formato: 20-12345678-9 (podés pegarlo con espacios o sin guiones)",
                        },
                        "monto": {
                            "type": "number",
                            "title": "Importe total",
                            "x-section": "Entradas tolerantes y pistas persistentes",
                            "x-forgiving": "currency",
                            "minimum": 0,
                            "x-format-hint": "Acepta formatos como $ 1.250,50 o 1250.50",
                        },
                        "referencia_copia": {
                            "type": "string",
                            "title": "Referencia replicada (sin re-ingresar)",
                            "x-section": "Prevención de entrada redundante (WCAG 2.2)",
                            "x-autofill-from": "cuit_emisor",
                            "x-format-hint": "Se autocompleta desde el CUIT si no la editás manualmente",
                        },
                    },
                },
            },
            {
                "id": "guia",
                "title": "Guía Markdown",
                "type": "markdown",
                "content": (
                    "# Kitchen Sink de `paltaforma`\n\n"
                    "Esta aplicación muestra los tres grupos de controles disponibles en Fase 1:\n\n"
                    "- **Visualización:** tarjetas KPI, gráficos SVG (`bar`, `bar-horizontal`, `line`, `donut`), "
                    "listas de progreso, fichas clave-valor, líneas de tiempo y tablas ordenables/filtrables.\n"
                    "- **Carga de datos:** texto, número, slider (`range`), fecha/hora, select, radio, "
                    "multiselect, etiquetas (`tags`), interruptor (`switch`), color y `file-picker` Powerbox.\n"
                    "- **Redacción de texto:** editor Markdown con barra de formato y vista previa segura, "
                    "`textarea` con contador de palabras y editor de código JSON con validación.\n\n"
                    "> Todo el renderizado corre en la TCB sin `innerHTML`: el HTML crudo se escapa como texto.\n\n"
                    "Referencia: [Documentación de paltaforma](https://github.com)."
                ),
            },
        ]
    }


async def run_action(action: str, payload: dict) -> dict:
    db = host.sqlite("principal")

    if action == "cargar_tablero":
        rows = (
            await db.query(
                "SELECT id, titulo, categoria, prioridad, puntaje, fecha, activo, color "
                "FROM registros ORDER BY fecha ASC"
            )
        )["rows"]
        docs_count = (await db.query("SELECT COUNT(*) FROM documentos"))["rows"][0][0]

        total = len(rows)
        activos = sum(1 for r in rows if r[6] == 1)
        promedio = round(sum(float(r[4]) for r in rows) / total, 1) if total else 0.0

        by_cat: dict[str, list[float]] = {}
        for r in rows:
            by_cat.setdefault(str(r[2]), []).append(float(r[4]))

        bar_data = [
            {"label": cat, "value": round(sum(vals) / len(vals), 1)}
            for cat, vals in by_cat.items()
        ]
        donut_data = [{"label": cat, "value": len(vals)} for cat, vals in by_cat.items()]
        line_data = [{"label": str(r[5])[5:], "value": float(r[4])} for r in rows[-8:]]
        progress_items = [
            {"label": str(r[1]), "value": float(r[4]), "max": 100, "note": f"{r[4]} pts"}
            for r in rows[-4:]
        ]
        timeline_items = [
            {
                "date": str(r[5]),
                "title": str(r[1]),
                "detail": f"Categoría {r[2]} · Puntaje {r[4]} pts",
                "badge": str(r[3]),
            }
            for r in reversed(rows[-5:])
        ]

        return {
            "type": "dashboard",
            "blocks": [
                {
                    "type": "cards",
                    "title": "Indicadores principales (KPIs)",
                    "items": [
                        {"label": "Registros totales", "value": total, "delta": "SQLite local", "tone": "positive"},
                        {"label": "Activos", "value": activos, "delta": f"{total - activos} inactivo(s)", "tone": "neutral"},
                        {"label": "Puntaje promedio", "value": f"{promedio} pts", "delta": "Escala 0–100", "tone": "warning"},
                        {"label": "Documentos guardados", "value": docs_count, "delta": "Editor Markdown", "tone": "positive"},
                    ],
                },
                {
                    "type": "chart",
                    "chart_type": "bar",
                    "title": "Puntaje promedio por categoría (barras verticales)",
                    "unit": "pts",
                    "data": bar_data,
                },
                {
                    "type": "chart",
                    "chart_type": "bar-horizontal",
                    "title": "Distribución por categoría (barras horizontales)",
                    "unit": "reg.",
                    "data": donut_data,
                },
                {
                    "type": "chart",
                    "chart_type": "line",
                    "title": "Evolución temporal de puntajes (línea)",
                    "unit": "pts",
                    "data": line_data,
                },
                {
                    "type": "chart",
                    "chart_type": "donut",
                    "title": "Participación por categoría (anillo)",
                    "unit": "reg.",
                    "data": donut_data,
                },
                {
                    "type": "progress_list",
                    "title": "Metas recientes (progress_list)",
                    "items": progress_items,
                },
                {
                    "type": "key_value",
                    "title": "Ficha del entorno (key_value)",
                    "items": [
                        {"label": "Perfil activo", "value": (await host.app.profile_name())["label"]},
                        {"label": "Motor de datos", "value": "native.sqlite (WAL)"},
                        {"label": "Exportación PDF", "value": "native.typst (=0.14.2)"},
                        {"label": "Modo offline", "value": True},
                    ],
                },
                {
                    "type": "timeline",
                    "title": "Últimos movimientos (timeline)",
                    "items": timeline_items,
                },
            ],
        }

    if action == "guardar_registro":
        titulo = str(payload.get("titulo", "")).strip()
        if not titulo:
            return {"type": "notification", "level": "error", "message": "El título es obligatorio."}

        adjunto_info = "Sin adjunto"
        adjunto = payload.get("adjunto")
        if isinstance(adjunto, dict) and adjunto.get("file_handle"):
            content = await host.files.read_text(adjunto["file_handle"], offset=0, max_bytes=200_000)
            adjunto_info = f"{adjunto.get('display_name', 'archivo')} ({len(content['text'])} chars leídos)"

        etiquetas = payload.get("etiquetas") or []
        res = await db.execute(
            "INSERT INTO registros (titulo, categoria, prioridad, puntaje, fecha, activo, etiquetas, color) "
            "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            [
                titulo,
                str(payload.get("categoria", "Operaciones")),
                str(payload.get("prioridad", "Media")),
                float(payload.get("puntaje", 0)),
                str(payload.get("fecha", "2026-12-23")),
                1 if payload.get("activo") else 0,
                json.dumps(etiquetas),
                str(payload.get("color", "#2d6a4f")),
            ],
        )

        return {
            "type": "key_value",
            "title": f"Registro #{res['last_insert_rowid']} guardado",
            "notice": f"Registro #{res['last_insert_rowid']} guardado en SQLite.",
            "items": [
                {"label": "Título", "value": titulo},
                {"label": "Categoría / Prioridad", "value": f"{payload.get('categoria')} · {payload.get('prioridad')}"},
                {"label": "Puntaje", "value": f"{payload.get('puntaje')} pts"},
                {"label": "Canales", "value": ", ".join(payload.get("canales") or []) or "-"},
                {"label": "Etiquetas", "value": ", ".join(etiquetas) or "-"},
                {"label": "Color", "value": str(payload.get("color", ""))},
                {"label": "Adjunto", "value": adjunto_info},
            ],
        }

    if action == "guardar_documento":
        titulo = str(payload.get("titulo", "")).strip()
        resumen = str(payload.get("resumen", "")).strip()
        cuerpo = str(payload.get("cuerpo_md", ""))
        meta_raw = str(payload.get("metadata_json", "{}")).strip() or "{}"
        try:
            json.loads(meta_raw)
        except json.JSONDecodeError:
            return {"type": "notification", "level": "error", "message": "Los metadatos JSON tienen un error de sintaxis."}

        res = await db.execute(
            "INSERT INTO documentos (titulo, resumen, cuerpo_md, metadata_json) VALUES (?1, ?2, ?3, ?4)",
            [titulo, resumen, cuerpo, meta_raw],
        )
        return {
            "type": "markdown",
            "title": f"Vista guardada — Documento #{res['last_insert_rowid']}",
            "notice": f"Documento #{res['last_insert_rowid']} guardado en SQLite.",
            "content": f"# {titulo}\n\n> {resumen}\n\n{cuerpo}",
        }

    if action == "listar_registros":
        page = max(1, int(payload.get("page", 1)))
        offset = (page - 1) * PAGE_SIZE
        result = await db.query(
            "SELECT id, fecha, titulo, categoria, prioridad, puntaje, color "
            "FROM registros ORDER BY id DESC LIMIT ?1 OFFSET ?2",
            [PAGE_SIZE + 1, offset],
        )
        rows = result["rows"]
        return {
            "type": "table",
            "columns": result["columns"],
            "rows": rows[:PAGE_SIZE],
            "has_more": len(rows) > PAGE_SIZE,
        }

    if action == "exportar_informe_pdf":
        rows = (
            await db.query(
                "SELECT fecha, titulo, categoria, puntaje FROM registros ORDER BY fecha DESC LIMIT 200"
            )
        )["rows"]
        promedio = round(sum(float(r[3]) for r in rows) / len(rows), 1) if rows else 0.0
        res = await host.reports.export_pdf(
            template="@platform/report:1.0",
            suggested_name="kitchen-sink-informe.pdf",
            data={
                "title": "Informe Kitchen Sink",
                "subtitle": "Exportado con native.typst (@platform/report:1.0)",
                "kpis": [
                    {"label": "Registros", "value": str(len(rows))},
                    {"label": "Promedio", "value": f"{promedio} pts"},
                ],
                "sections": [
                    {
                        "heading": "Detalle de registros",
                        "body": "Listado generado desde SQLite local en modo offline.",
                        "table": {
                            "columns": ["Fecha", "Título", "Categoría", "Puntaje"],
                            "rows": rows,
                        },
                    }
                ],
            },
            options={"title": "Informe Kitchen Sink", "paper": "a4"},
        )
        if res.get("cancelled"):
            return {"type": "notification", "level": "info", "message": "Exportación cancelada."}
        return {
            "type": "notification",
            "level": "success",
            "message": f"Informe PDF guardado ({res['page_count']} páginas).",
        }

    if action == "exportar_tabla_pdf":
        result = await db.query(
            "SELECT fecha, titulo, categoria, prioridad, puntaje FROM registros ORDER BY id DESC LIMIT 200"
        )
        res = await host.reports.export_pdf(
            template="@platform/table:1.0",
            suggested_name="kitchen-sink-tabla.pdf",
            data={
                "title": "Tabla de registros — Kitchen Sink",
                "columns": result["columns"],
                "align": ["left", "left", "left", "left", "right"],
                "rows": result["rows"],
            },
            options={"title": "Tabla Kitchen Sink", "paper": "a4"},
        )
        if res.get("cancelled"):
            return {"type": "notification", "level": "info", "message": "Exportación cancelada."}
        return {
            "type": "notification",
            "level": "success",
            "message": f"Tabla PDF guardada ({res['page_count']} páginas).",
        }

    if action == "demo_ux_guardar":
        cuit = str(payload.get("cuit_emisor", "")).strip()
        monto = float(payload.get("monto") or 0)
        fecha = str(payload.get("fecha_lote", "2026-12-25")).strip() or "2026-12-25"
        await db.execute(
            "INSERT INTO registros (titulo, categoria, prioridad, puntaje, fecha, activo, etiquetas, color) "
            "VALUES (?1, 'Operaciones', 'Media', ?2, ?3, 1, '[\"ux\"]', '#2d6a4f')",
            [f"Comprobante {cuit}", min(100.0, max(0.0, monto)), fecha],
        )
        last = await db.query("SELECT id FROM registros ORDER BY id DESC LIMIT 1")
        last_id = last["rows"][0][0] if last.get("rows") else None
        return {
            "type": "notification",
            "level": "success",
            "message": f"Comprobante {cuit} ($ {monto:,.2f}) guardado.",
            "undo_action": "deshacer_demo_ux" if last_id is not None else None,
            "undo_payload": {"id": last_id} if last_id is not None else None,
            "refresh_views": ["tabla", "tablero"],
        }

    if action == "deshacer_demo_ux":
        rec_id = payload.get("id")
        if rec_id is not None:
            await db.execute("DELETE FROM registros WHERE id = ?1", [rec_id])
        return {
            "type": "notification",
            "level": "info",
            "message": "Se deshizo el comprobante guardado.",
            "refresh_views": ["tabla", "tablero"],
        }

    raise ValueError(f"Acción desconocida: {action}")


async def on_unload() -> None:
    pass
