"""Estudio & Comprobantes — Aplicación de ejemplo para los features de Fase 2 de paltaforma.

Ejercita:
- Perfiles múltiples aislados (`host.app.profile_name()`)
- SQLite con FTS5 (`MATCH`) y JSON1 (`json_extract`)
- Typst Fase 2: `@platform/receipt:1.0` (ticket-80mm), `@platform/letter:1.0`,
  `PDF/A-2b`, `print_profile.json` + `/_assets/logo`, vista previa interactiva
  y `host.reports.from_sqlite(...)`
- Canal binario nativo (`host.files.read_bytes`) + escritura atómica por bloques
  (`pick_save` / `write_text` / `commit_save`) + almacenamiento privado (`private_*`)
  + `copy_to_profile_asset` + Drag & Drop (`on_open_file`)
- Red Fase 2: comodín `*.dolarapi.com`, `net_cache` (`prefer_cache_offline`),
  `auth_profiles` (llavero del SO) y `download_and_save`
"""

import json
from datetime import date

import host

db = host.sqlite("principal")

MIGRATIONS = [
    {
        "version": 1,
        "sql": """
            CREATE TABLE IF NOT EXISTS comprobantes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                numero TEXT NOT NULL,
                fecha TEXT NOT NULL,
                cliente TEXT NOT NULL,
                detalle TEXT NOT NULL,
                cantidad INTEGER NOT NULL DEFAULT 1,
                monto REAL NOT NULL,
                meta_json TEXT NOT NULL DEFAULT '{}'
            );
            CREATE VIRTUAL TABLE IF NOT EXISTS comprobantes_fts USING fts5(
                numero, cliente, detalle, etiqueta
            );
        """,
    }
]


async def init():
    await db.migrate(target_version=1, migrations=MIGRATIONS)
    count_res = await db.query("SELECT COUNT(*) FROM comprobantes")
    if count_res["rows"][0][0] == 0:
        prof = await host.app.profile_name()
        etiqueta = "demo" if prof.get("profile_id") == "default" else prof.get("profile_id", "perfil")
        semillas = [
            ("0001-000001", date.today().isoformat(), "Estudio Norte SRL", "Asesoramiento impositivo mensual", 1, 145000.0, etiqueta),
            ("0001-000002", date.today().isoformat(), "Café del Centro", "Servicio de soporte y mantenimiento", 2, 68500.0, "recurrente"),
            ("0001-000003", date.today().isoformat(), "Editorial Sur", "Auditoría contable trimestral", 1, 210000.0, "urgente"),
        ]
        stmts = []
        for num, fec, cli, det, cant, mon, tag in semillas:
            meta = json.dumps({"etiqueta": tag, "moneda": "ARS", "origen": "semilla"})
            stmts.append({
                "sql": "INSERT INTO comprobantes (numero, fecha, cliente, detalle, cantidad, monto, meta_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                "args": [num, fec, cli, det, cant, mon, meta],
            })
            stmts.append({
                "sql": "INSERT INTO comprobantes_fts (numero, cliente, detalle, etiqueta) VALUES (?1, ?2, ?3, ?4)",
                "args": [num, cli, det, tag],
            })
        await db.transaction(stmts)


async def get_ui_schema():
    return {
        "views": [
            {
                "id": "resumen",
                "title": "Panel Fase 2",
                "type": "dashboard",
                "data_action": "get_dashboard",
                "header_actions": [
                    {"label": "Vista previa (SQLite)", "action": "preview_table"},
                    {"label": "Vista previa Ticket 80 mm", "action": "preview_receipt"},
                    {"label": "Vista previa Carta", "action": "preview_letter"},
                    {"label": "Exportar PDF/A-2b (SQLite)", "action": "export_pdfa_sqlite"},
                    {"label": "Exportar CSV (write_handle)", "action": "export_csv_streaming"},
                ],
            },
            {
                "id": "nuevo",
                "title": "Nuevo comprobante",
                "type": "form",
                "action": "crear_comprobante",
                "submit_label": "Guardar comprobante",
                "input_schema": {
                    "type": "object",
                    "required": ["cliente", "detalle", "monto"],
                    "properties": {
                        "cliente": {"type": "string", "title": "Cliente"},
                        "detalle": {"type": "string", "title": "Detalle / Concepto"},
                        "cantidad": {"type": "integer", "title": "Cantidad", "default": 1, "minimum": 1},
                        "monto": {"type": "number", "title": "Importe total (ARS)", "minimum": 0.01},
                        "etiqueta": {
                            "type": "string",
                            "title": "Etiqueta (guardada en JSON1 e indexada en FTS5)",
                            "enum": ["general", "recurrente", "urgente", "exportacion"],
                            "default": "general",
                        },
                        "notas": {
                            "type": "string",
                            "title": "Notas internas (opcional)",
                            "x-ui": "textarea",
                        },
                    },
                },
            },
            {
                "id": "buscar",
                "title": "Búsqueda FTS5 + JSON1",
                "type": "form",
                "action": "buscar_fts5",
                "submit_label": "Buscar en SQLite",
                "input_schema": {
                    "type": "object",
                    "properties": {
                        "termino": {
                            "type": "string",
                            "title": "Texto a buscar (FTS5 MATCH)",
                            "description": "Ej.: auditoria, soporte, estudio (dejá vacío para listar por etiqueta JSON1).",
                        },
                        "etiqueta": {
                            "type": "string",
                            "title": "Filtrar por etiqueta JSON1",
                            "enum": ["todas", "demo", "general", "recurrente", "urgente", "exportacion"],
                            "default": "todas",
                        },
                    },
                },
            },
            {
                "id": "historial",
                "title": "Comprobantes",
                "type": "data_table",
                "data_action": "listar_comprobantes",
                "header_actions": [
                    {"label": "Vista previa Ticket (último)", "action": "preview_receipt"},
                    {"label": "Exportar CSV (write_handle)", "action": "export_csv_streaming"},
                ],
            },
            {
                "id": "archivos",
                "title": "Archivos y Membrete",
                "type": "form",
                "action": "operar_archivos",
                "submit_label": "Ejecutar operación",
                "input_schema": {
                    "type": "object",
                    "required": ["operacion"],
                    "properties": {
                        "operacion": {
                            "type": "string",
                            "title": "Acción de Fase 2",
                            "enum": [
                                "guardar_nota_privada",
                                "leer_nota_privada",
                                "cargar_logo_membrete",
                                "inspeccionar_binario",
                            ],
                            "default": "guardar_nota_privada",
                        },
                        "clave_privada": {
                            "type": "string",
                            "title": "Clave en almacenamiento privado (profiles/<id>/files/)",
                            "default": "notas/acuerdo.txt",
                        },
                        "contenido_privado": {
                            "type": "string",
                            "title": "Texto para guardar en almacenamiento privado",
                            "x-ui": "textarea",
                            "default": "Acuerdo comercial guardado en el perfil activo.",
                        },
                        "archivo": {
                            "type": "object",
                            "title": "Archivo local (para logo PNG/JPG/SVG o inspección binaria)",
                            "x-ui": "file-picker",
                            "x-extensions": [".png", ".jpg", ".jpeg", ".svg", ".csv", ".txt", ".md"],
                        },
                    },
                },
            },
            {
                "id": "red",
                "title": "Red, Caché y Descarga",
                "type": "form",
                "action": "probar_red",
                "submit_label": "Ejecutar consulta HTTPS",
                "input_schema": {
                    "type": "object",
                    "required": ["accion"],
                    "properties": {
                        "accion": {
                            "type": "string",
                            "title": "Prueba de native.net (Fase 2)",
                            "enum": ["cotizacion_cache", "descargar_y_guardar"],
                            "default": "cotizacion_cache",
                        },
                        "tipo_dolar": {
                            "type": "string",
                            "title": "Endpoint en api.dolarapi.com (comodín *.dolarapi.com)",
                            "enum": ["oficial", "bolsa", "contadoconliqui", "tarjeta"],
                            "default": "oficial",
                        },
                        "cache_mode": {
                            "type": "string",
                            "title": "Política de net_cache",
                            "enum": ["default", "prefer_cache_offline", "no_cache"],
                            "default": "prefer_cache_offline",
                        },
                        "usar_llavero": {
                            "type": "boolean",
                            "title": "Adjuntar credencial 'api_externa' del llavero del SO (opcional)",
                            "x-ui": "switch",
                            "default": False,
                        },
                    },
                },
            },
            {
                "id": "gastos_vinculados",
                "title": "Gastos vinculados",
                "type": "data_table",
                "data_action": "listar_gastos_vinculados",
                "header_actions": [
                    {"label": "Conectar fuente de gastos", "action": "conectar_gastos"},
                    {"label": "Resumen por categoría", "action": "resumen_gastos_vinculados"},
                ],
            },
        ]
    }


async def _ultimo_comprobante():
    res = await db.query(
        "SELECT numero, fecha, cliente, detalle, cantidad, monto, json_extract(meta_json, '$.etiqueta') FROM comprobantes ORDER BY id DESC LIMIT 1"
    )
    if not res["rows"]:
        return None
    r = res["rows"][0]
    return {
        "numero": r[0],
        "fecha": r[1],
        "cliente": r[2],
        "detalle": r[3],
        "cantidad": r[4],
        "monto": r[5],
        "etiqueta": r[6] or "general",
    }


async def on_open_file(files):
    """Hook de Fase 2 para Drag & Drop de archivos sobre la ventana."""
    if not files:
        return {"type": "notification", "level": "info", "message": "No se recibieron archivos."}
    first = files[0]
    fh = first["file_handle"]
    ext = first.get("extension", "")
    name = first.get("display_name", "archivo")
    try:
        if ext in (".png", ".jpg", ".jpeg", ".svg"):
            copied = await host.files.copy_to_profile_asset(fh, "logo")
            return {
                "type": "notification",
                "level": "success",
                "message": f"Drag & Drop: '{name}' copiado como logo del perfil ({copied['file_name']}).",
            }
        chunk = await host.files.read_bytes(fh, offset=0, length=256)
        await host.files.private_put(f"dropped/{name}", chunk["data"])
        return {
            "type": "notification",
            "level": "success",
            "message": f"Drag & Drop: leídos {chunk['bytes_read']} bytes vía canal binario de '{name}' y guardado extracto en files/dropped/{name}.",
        }
    finally:
        await host.files.release(fh)


async def run_action(action: str, payload: dict):
    if action == "get_dashboard":
        prof = await host.app.profile_name()
        tot = await db.query("SELECT COUNT(*), COALESCE(SUM(monto), 0) FROM comprobantes")
        cant, suma = tot["rows"][0]
        por_etiqueta = await db.query(
            "SELECT COALESCE(json_extract(meta_json, '$.etiqueta'), 'sin etiqueta') AS et, SUM(monto) "
            "FROM comprobantes GROUP BY et ORDER BY SUM(monto) DESC"
        )
        ultima_cot = await host.app.settings_get("ultima_cotizacion", "Sin consultar")
        return {
            "type": "dashboard",
            "blocks": [
                {
                    "type": "cards",
                    "title": f"Perfil activo: {prof.get('label', 'Principal')} ({prof.get('profile_id', 'default')})",
                    "items": [
                        {"label": "Comprobantes", "value": str(cant), "tone": "positive"},
                        {"label": "Facturación acumulada", "value": f"$ {suma:,.2f}", "tone": "positive"},
                        {"label": "Última cotización cacheada", "value": str(ultima_cot), "tone": "neutral"},
                    ],
                },
                {
                    "type": "chart",
                    "chart_type": "bar-horizontal",
                    "title": "Importe agrupado por etiqueta (SQLite JSON1)",
                    "labels": [str(r[0]) for r in por_etiqueta["rows"]],
                    "values": [float(r[1]) for r in por_etiqueta["rows"]],
                },
                {
                    "type": "markdown",
                    "content": (
                        "### Qué podés probar en esta app (Fase 2)\n"
                        "- **Perfiles múltiples:** usá el selector de arriba (*Perfiles*) para crear o duplicar un perfil y ver cómo se aíslan SQLite, notas privadas y membrete.\n"
                        "- **Vista previa Typst segura:** tocá *Vista previa (SQLite)*, *Ticket 80 mm* o *Carta* para abrir el visor SVG por `blob:` URL, cambiar papel, membrete o exportar a **PDF/A-2b**.\n"
                        "- **Modo seguro y Drag & Drop:** arrastrá un `.png`/`.svg` para actualizar el logo del membrete o un `.txt`/`.csv` para probar lectura por canal binario.\n"
                    ),
                },
            ],
        }

    if action == "crear_comprobante":
        cnt = (await db.query("SELECT COUNT(*) FROM comprobantes"))["rows"][0][0]
        numero = f"0001-{cnt + 1:06d}"
        fecha = date.today().isoformat()
        cliente = str(payload.get("cliente", "")).strip()
        detalle = str(payload.get("detalle", "")).strip()
        cantidad = int(payload.get("cantidad", 1))
        monto = float(payload.get("monto", 0))
        etiqueta = str(payload.get("etiqueta", "general"))
        notas = str(payload.get("notas", "")).strip()
        meta = json.dumps({"etiqueta": etiqueta, "notas": notas, "moneda": "ARS"})

        await db.transaction([
            {
                "sql": "INSERT INTO comprobantes (numero, fecha, cliente, detalle, cantidad, monto, meta_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                "args": [numero, fecha, cliente, detalle, cantidad, monto, meta],
            },
            {
                "sql": "INSERT INTO comprobantes_fts (numero, cliente, detalle, etiqueta) VALUES (?1, ?2, ?3, ?4)",
                "args": [numero, cliente, detalle, etiqueta],
            },
        ])
        await host.ui.notify("success", f"Comprobante {numero} guardado e indexado en FTS5.")
        return {
            "type": "notification",
            "level": "success",
            "message": f"Comprobante {numero} creado para {cliente}.",
            "refresh_views": ["resumen", "historial"],
        }

    if action == "buscar_fts5":
        termino = str(payload.get("termino", "")).strip()
        etiqueta = str(payload.get("etiqueta", "todas"))
        if termino:
            # Escapa comillas dobles para consulta FTS5 segura
            safe_q = '"' + termino.replace('"', '""') + '"'
            res = await db.query(
                "SELECT c.numero, c.fecha, c.cliente, c.detalle, c.monto, json_extract(c.meta_json, '$.etiqueta') "
                "FROM comprobantes c "
                "JOIN comprobantes_fts f ON f.numero = c.numero "
                "WHERE comprobantes_fts MATCH ?1 "
                "ORDER BY c.id DESC",
                [safe_q],
            )
        elif etiqueta != "todas":
            res = await db.query(
                "SELECT numero, fecha, cliente, detalle, monto, json_extract(meta_json, '$.etiqueta') "
                "FROM comprobantes WHERE json_extract(meta_json, '$.etiqueta') = ?1 ORDER BY id DESC",
                [etiqueta],
            )
        else:
            res = await db.query(
                "SELECT numero, fecha, cliente, detalle, monto, json_extract(meta_json, '$.etiqueta') "
                "FROM comprobantes ORDER BY id DESC"
            )
        return {
            "type": "table",
            "columns": ["Número", "Fecha", "Cliente", "Detalle", "Monto", "Etiqueta"],
            "rows": res["rows"],
            "notice": f"Se encontraron {len(res['rows'])} coincidencia(s).",
        }

    if action == "listar_comprobantes":
        page = max(1, int(payload.get("page", 1)))
        limit = 50
        offset = (page - 1) * limit
        res = await db.query(
            "SELECT numero, fecha, cliente, detalle, cantidad, monto, json_extract(meta_json, '$.etiqueta') "
            "FROM comprobantes ORDER BY id DESC LIMIT ?1 OFFSET ?2",
            [limit + 1, offset],
        )
        rows = res["rows"]
        has_more = len(rows) > limit
        return {
            "type": "table",
            "columns": ["Número", "Fecha", "Cliente", "Detalle", "Cant.", "Monto", "Etiqueta"],
            "rows": rows[:limit],
            "has_more": has_more,
        }

    if action == "preview_table":
        prof = await host.app.profile_name()
        res = await db.query(
            "SELECT numero, fecha, cliente, detalle, monto FROM comprobantes ORDER BY id DESC"
        )
        return {
            "type": "print_preview",
            "template": "@platform/table:1.0",
            "suggested_name": f"comprobantes-{prof.get('profile_id', 'default')}.pdf",
            "options": {"title": f"Listado de Comprobantes ({prof.get('label', 'Principal')})"},
            "data": {
                "title": f"Listado de Comprobantes — {prof.get('label', 'Principal')}",
                "columns": ["Número", "Fecha", "Cliente", "Detalle", "Monto"],
                "align": ["left", "left", "left", "left", "right"],
                "rows": [[r[0], r[1], r[2], r[3], f"$ {r[4]:,.2f}"] for r in res["rows"]],
            },
        }

    if action == "preview_receipt":
        ult = await _ultimo_comprobante()
        if not ult:
            return {"type": "notification", "level": "warning", "message": "No hay comprobantes todavía."}
        return {
            "type": "print_preview",
            "template": "@platform/receipt:1.0",
            "suggested_name": f"ticket-{ult['numero']}.pdf",
            "options": {"title": f"Ticket {ult['numero']}", "paper": "ticket-80mm"},
            "data": {
                "receipt_number": ult["numero"],
                "date": ult["fecha"],
                "customer": ult["cliente"],
                "items": [
                    {
                        "description": ult["detalle"],
                        "qty": ult["cantidad"],
                        "amount": f"$ {ult['monto']:,.2f}",
                    }
                ],
                "total": f"$ {ult['monto']:,.2f}",
            },
        }

    if action == "preview_letter":
        ult = await _ultimo_comprobante()
        prof = await host.app.profile_name()
        cliente = ult["cliente"] if ult else "Estimado cliente"
        monto_txt = f"$ {ult['monto']:,.2f}" if ult else "$ 0,00"
        return {
            "type": "print_preview",
            "template": "@platform/letter:1.0",
            "suggested_name": "carta-resumen.pdf",
            "options": {"title": "Nota formal de resumen", "paper": "a4"},
            "data": {
                "place_and_date": f"Buenos Aires, {date.today().isoformat()}",
                "recipient": cliente,
                "subject": f"Resumen de cuenta — Perfil {prof.get('label', 'Principal')}",
                "greeting": "De nuestra mayor consideración:",
                "paragraphs": [
                    f"Te enviamos el comprobante correspondiente a los servicios prestados recientemente por un importe total de {monto_txt}.",
                    "Este documento fue maquetado con @platform/letter:1.0 y admite membrete del perfil y exportación archivística PDF/A-2b.",
                ],
                "closing": "Quedamos a disposición ante cualquier consulta.",
                "signature": prof.get("label", "Principal"),
            },
        }

    if action == "export_pdfa_sqlite":
        prof = await host.app.profile_name()
        await host.ui.progress(0.3, "Generando PDF/A-2b directo desde SQLite...")
        res = await host.reports.from_sqlite(
            template="@platform/table:1.0",
            db="principal",
            queries={
                "main": {
                    "sql": "SELECT numero AS Numero, fecha AS Fecha, cliente AS Cliente, detalle AS Detalle, monto AS Monto FROM comprobantes ORDER BY id DESC"
                }
            },
            extra_data={"title": f"Archivo PDF/A-2b — {prof.get('label', 'Principal')}"},
            output="export_pdf",
            suggested_name=f"archivo-pdfa-{prof.get('profile_id', 'default')}.pdf",
            options={"title": "Comprobantes PDF/A-2b", "paper": "a4", "pdf_standard": "a-2b"},
        )
        await host.ui.progress(1.0, "Listo")
        if res.get("exported"):
            return {
                "type": "notification",
                "level": "success",
                "message": f"PDF/A-2b exportado directamente desde SQLite ({res.get('page_count')} pág., {res.get('size_bytes')} bytes).",
            }
        return {"type": "notification", "level": "info", "message": "Exportación cancelada."}

    if action == "export_csv_streaming":
        picked = await host.files.pick_save("comprobantes.csv", extensions=[".csv"])
        if picked.get("cancelled"):
            return {"type": "notification", "level": "info", "message": "Guardado cancelado."}
        wh = picked["write_handle"]
        await host.files.write_text(wh, "numero,fecha,cliente,detalle,cantidad,monto,etiqueta\n")
        res = await db.query(
            "SELECT numero, fecha, cliente, detalle, cantidad, monto, json_extract(meta_json, '$.etiqueta') FROM comprobantes ORDER BY id ASC"
        )
        for r in res["rows"]:
            line = ",".join(f'"{str(v).replace(chr(34), chr(34)*2)}"' for v in r) + "\n"
            await host.files.write_text(wh, line)
        done = await host.files.commit_save(wh)
        return {
            "type": "notification",
            "level": "success",
            "message": f"CSV guardado atómicamente por bloques ({done['size_bytes']} bytes).",
        }

    if action == "operar_archivos":
        op = payload.get("operacion")
        key = str(payload.get("clave_privada", "notas/acuerdo.txt")).strip()
        if op == "guardar_nota_privada":
            text = str(payload.get("contenido_privado", ""))
            res = await host.files.private_put(key, text)
            return {
                "type": "notification",
                "level": "success",
                "message": f"Guardado en files/{key} ({res['size_bytes']} bytes).",
            }
        if op == "leer_nota_privada":
            text = await host.files.private_get(key, as_text=True)
            return {
                "type": "markdown",
                "content": f"### Contenido privado (`{key}`)\n\n{text}",
                "notice": f"Archivo privado '{key}' leído.",
            }
        archivo = payload.get("archivo")
        if not isinstance(archivo, dict) or not archivo.get("file_handle"):
            return {
                "type": "notification",
                "level": "warning",
                "message": "Elegí primero un archivo en el campo 'Archivo local'.",
            }
        fh = archivo["file_handle"]
        if op == "cargar_logo_membrete":
            copied = await host.files.copy_to_profile_asset(fh, "logo")
            return {
                "type": "notification",
                "level": "success",
                "message": f"Logo guardado en /_assets/{copied['file_name']}. Configurá el slot 'logo' en Impresión → Membrete.",
            }
        if op == "inspeccionar_binario":
            chunk = await host.files.read_bytes(fh, offset=0, length=64)
            hex_preview = " ".join(f"{b:02X}" for b in chunk["data"][:24])
            return {
                "type": "key_value",
                "title": "Inspección vía canal binario IPC (capability_call_binary)",
                "items": [
                    {"label": "Archivo", "value": archivo.get("display_name", "-")},
                    {"label": "Bytes leídos", "value": str(chunk["bytes_read"])},
                    {"label": "Fin de archivo (EOF)", "value": "Sí" if chunk["eof"] else "No"},
                    {"label": "Primeros bytes (hex)", "value": hex_preview or "(vacío)"},
                ],
                "notice": "Lectura binaria directa completada.",
            }

    if action == "probar_red":
        accion = payload.get("accion")
        tipo = str(payload.get("tipo_dolar", "oficial"))
        url = f"https://api.dolarapi.com/v1/dolares/{tipo}"
        auth_profile = "api_externa" if payload.get("usar_llavero") else None

        if accion == "descargar_y_guardar":
            res = await host.net.download_and_save(
                url,
                suggested_name=f"dolar-{tipo}.json",
                auth_profile=auth_profile,
            )
            if res.get("saved"):
                return {
                    "type": "notification",
                    "level": "success",
                    "message": f"Descarga HTTPS guardada ({res.get('size_bytes')} bytes).",
                }
            return {"type": "notification", "level": "info", "message": "Descarga cancelada."}

        cache_mode = str(payload.get("cache_mode", "prefer_cache_offline"))
        resp = await host.net.get(url, cache_mode=cache_mode, auth_profile=auth_profile)
        data = resp.get("data") or {}
        compra = data.get("compra", "-")
        venta = data.get("venta", "-")
        desde_cache = "Sí (net_cache)" if resp.get("from_cache") else "No (red en vivo)"
        await host.app.settings_set("ultima_cotizacion", f"{tipo}: ${venta}")
        return {
            "type": "key_value",
            "title": f"Cotización {tipo} (HTTP {resp.get('status')})",
            "items": [
                {"label": "Compra", "value": f"$ {compra}"},
                {"label": "Venta", "value": f"$ {venta}"},
                {"label": "Servido desde caché", "value": desde_cache},
                {"label": "URL final", "value": str(resp.get("final_url", url))},
            ],
            "notice": f"Respuesta recibida ({desde_cache}).",
        }

    if action == "conectar_gastos":
        res = await host.exchange.request_link(
            "palta.transaction/v1",
            reason="Consultar gastos registrados en otra app para armar el balance del estudio.",
        )
        if res.get("linked"):
            return {
                "type": "notification",
                "level": "success",
                "message": "Fuente de gastos conectada en solo lectura.",
                "refresh_views": ["gastos_vinculados"],
            }
        return {
            "type": "notification",
            "level": "info",
            "message": "Conexión cancelada.",
        }

    if action == "listar_gastos_vinculados":
        listed = await host.exchange.list_linked_feeds("palta.transaction/v1")
        feeds = listed.get("feeds") or []
        if not feeds:
            return {
                "type": "table",
                "columns": ["Fuente", "Fecha", "Concepto", "Categoría", "Moneda", "Importe"],
                "rows": [],
                "notice": "Todavía no vinculaste ninguna fuente de gastos. Pulsá «Conectar fuente de gastos» para elegir una.",
            }

        combined_rows = []
        warnings = []
        for f in feeds:
            label = f.get("label", "Fuente")
            if f.get("status") == "paused":
                warnings.append(f"{label} está pausada (reactivala en «Mis datos»).")
                continue
            try:
                q = await host.exchange.query_feed(
                    f["link_id"],
                    order_by="date",
                    order_dir="desc",
                    limit=100,
                )
            except host.HostError as exc:
                warnings.append(f"{label}: {exc.message}")
                continue
            col_idx = {c: i for i, c in enumerate(q.get("columns") or [])}
            for r in q.get("rows") or []:
                combined_rows.append([
                    label,
                    r[col_idx["date"]] if "date" in col_idx else "-",
                    r[col_idx["concept"]] if "concept" in col_idx else "-",
                    r[col_idx["category"]] if "category" in col_idx else "-",
                    r[col_idx["currency"]] if "currency" in col_idx else "ARS",
                    r[col_idx["amount"]] if "amount" in col_idx else 0,
                ])

        notice = f"Mostrando {len(combined_rows)} movimiento(s) en solo lectura desde {len(feeds)} fuente(s)."
        if warnings:
            notice += " Avisos: " + " · ".join(warnings)
        return {
            "type": "table",
            "columns": ["Fuente", "Fecha", "Concepto", "Categoría", "Moneda", "Importe"],
            "rows": combined_rows,
            "notice": notice,
        }

    if action == "resumen_gastos_vinculados":
        listed = await host.exchange.list_linked_feeds("palta.transaction/v1")
        feeds = [f for f in (listed.get("feeds") or []) if f.get("status") == "active"]
        if not feeds:
            return {
                "type": "notification",
                "level": "info",
                "message": "No hay fuentes activas vinculadas. Conectá primero una fuente de gastos.",
            }
        totales: dict[str, float] = {}
        total_general = 0.0
        for f in feeds:
            try:
                q = await host.exchange.query_feed(f["link_id"], limit=500)
            except host.HostError:
                continue
            col_idx = {c: i for i, c in enumerate(q.get("columns") or [])}
            for r in q.get("rows") or []:
                cat = str(r[col_idx["category"]]) if "category" in col_idx else "General"
                amt = float(r[col_idx["amount"]]) if "amount" in col_idx and r[col_idx["amount"]] is not None else 0.0
                totales[cat] = totales.get(cat, 0.0) + amt
                total_general += amt
        items = [{"label": "Total general (solo lectura)", "value": f"$ {total_general:,.2f}"}]
        for cat, val in sorted(totales.items(), key=lambda kv: kv[1], reverse=True):
            items.append({"label": f"Categoría: {cat}", "value": f"$ {val:,.2f}"})
        return {
            "type": "key_value",
            "title": "Resumen de gastos desde fuentes vinculadas",
            "items": items,
            "notice": f"Consolidado desde {len(feeds)} fuente(s) activa(s).",
        }

    return {"type": "notification", "level": "warning", "message": f"Acción desconocida: {action}"}
