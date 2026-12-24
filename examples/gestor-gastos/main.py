"""Aplicación piloto de referencia para `paltaforma` (Fase 1).

Demuestra el contrato del módulo Python sin ejecutar código nativo ni HTTP directo.
"""

from __future__ import annotations

import host
from pydantic import BaseModel, Field

PAGE_SIZE = 50


class NuevoGastoInput(BaseModel):
    concepto: str = Field(title="Concepto", min_length=1, max_length=120)
    monto: float = Field(title="Monto", gt=0)
    categoria: str = Field(title="Categoría", default="General", max_length=40)


class ImportarCsvInput(BaseModel):
    archivo: dict = Field(
        title="Archivo CSV",
        json_schema_extra={
            "x-ui": "file-picker",
            "x-accept": [".csv", ".txt"],
        },
    )


async def init() -> None:
    db = host.sqlite("principal")
    await db.migrate(
        target_version=2,
        migrations=[
            {
                "version": 1,
                "sql": """
                    CREATE TABLE IF NOT EXISTS gastos (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        concepto TEXT NOT NULL,
                        monto REAL NOT NULL,
                        categoria TEXT NOT NULL,
                        fecha TEXT NOT NULL DEFAULT (date('now')),
                        creado_en TEXT DEFAULT CURRENT_TIMESTAMP
                    );
                """,
            },
            {
                "version": 2,
                "sql": """
                    CREATE VIEW IF NOT EXISTS v_exchange_gastos AS
                    SELECT
                        id,
                        fecha AS date,
                        concepto AS concept,
                        monto AS amount,
                        'ARS' AS currency,
                        categoria AS category
                    FROM gastos;
                """,
            },
        ],
    )


async def get_ui_schema() -> dict:
    return {
        "views": [
            {
                "id": "registrar",
                "title": "Registrar gasto",
                "type": "form",
                "input_schema": NuevoGastoInput.model_json_schema(),
                "action": "agregar_gasto",
                "submit_label": "Guardar gasto",
            },
            {
                "id": "importar",
                "title": "Importar CSV",
                "type": "form",
                "input_schema": ImportarCsvInput.model_json_schema(),
                "action": "importar_csv",
                "submit_label": "Leer archivo",
            },
            {
                "id": "historial",
                "title": "Historial",
                "type": "data_table",
                "data_action": "listar_gastos",
                "printable": True,
                "header_actions": [
                    {
                        "id": "ver_cotizacion",
                        "label": "Cotización USD",
                        "action": "consultar_usd",
                    },
                    {
                        "id": "emitir_informe",
                        "label": "Exportar PDF",
                        "action": "generar_informe_pdf",
                    },
                ],
            },
        ]
    }


async def run_action(action: str, payload: dict) -> dict:
    db = host.sqlite("principal")

    if action == "agregar_gasto":
        data = NuevoGastoInput.model_validate(payload)
        await host.ui.progress(0.5, "Guardando registro...")
        res = await db.execute(
            "INSERT INTO gastos (concepto, monto, categoria) VALUES (?1, ?2, ?3)",
            [data.concepto, data.monto, data.categoria],
        )
        return {
            "type": "notification",
            "level": "success",
            "message": f"Gasto guardado (#{res['last_insert_rowid']}).",
            "refresh_views": ["historial"],
        }

    if action == "importar_csv":
        file_handle = payload["archivo"]["file_handle"]
        content = await host.files.read_text(file_handle, offset=0, max_bytes=2_000_000)
        lineas = max(0, len(content["text"].splitlines()) - 1)
        if content["truncated"]:
            return {
                "type": "notification",
                "level": "warning",
                "message": (
                    f"Lectura parcial ({lineas} filas en el primer bloque). "
                    "Dividí el archivo o leelo por bloques usando next_offset."
                ),
            }
        return {
            "type": "notification",
            "level": "info",
            "message": f"Archivo leído ({lineas} filas detectadas).",
        }

    if action == "consultar_usd":
        try:
            resp = await host.net.get(
                "https://api.dolarapi.com/v1/dolares/oficial",
                response_type="json",
            )
        except host.HostError as exc:
            if exc.code == "E_OFFLINE":
                return {
                    "type": "notification",
                    "level": "warning",
                    "message": "Sin conexión a Internet. Podés seguir registrando gastos y exportando PDF.",
                }
            raise
        if resp["status"] >= 400:
            return {
                "type": "notification",
                "level": "error",
                "message": f"El servicio devolvió HTTP {resp['status']}.",
            }
        return {
            "type": "notification",
            "level": "info",
            "message": f"USD Oficial venta: {resp['data']['venta']}",
        }

    if action == "listar_gastos":
        page = max(1, int(payload.get("page", 1)))
        offset = (page - 1) * PAGE_SIZE
        # Pedimos PAGE_SIZE + 1 para saber si hay más filas sin depender de `truncated` (1.000 filas).
        result = await db.query(
            "SELECT id, fecha, concepto, monto, categoria FROM gastos "
            "ORDER BY id DESC LIMIT ?1 OFFSET ?2",
            [PAGE_SIZE + 1, offset],
        )
        rows = result["rows"]
        has_more = len(rows) > PAGE_SIZE
        return {
            "type": "table",
            "columns": result["columns"],
            "rows": rows[:PAGE_SIZE],
            "has_more": has_more,
        }

    if action == "generar_informe_pdf":
        result = await db.query(
            "SELECT fecha, concepto, categoria, monto FROM gastos "
            "ORDER BY fecha DESC LIMIT 1000",
        )
        res = await host.reports.export_pdf(
            template="@platform/table:1.0",
            suggested_name="gastos.pdf",
            data={
                "title": "Historial de gastos",
                "columns": result["columns"],
                "align": ["left", "left", "left", "right"],
                "rows": result["rows"],
            },
            options={"title": "Historial de gastos", "paper": "a4"},
        )
        if res.get("cancelled"):
            return {"type": "notification", "level": "info", "message": "Exportación cancelada."}
        return {
            "type": "notification",
            "level": "success",
            "message": f"PDF guardado ({res['page_count']} páginas).",
        }

    raise ValueError(f"Acción desconocida: {action}")


async def on_unload() -> None:
    pass
