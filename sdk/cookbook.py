"""
Biblioteca de recetas ejecutables (`cookbook`) para desarrolladores de `paltaforma` (Fase 10 #498).

Cada receta es autocontenida, sin dependencias externas y ejecutable directamente
contra `sdk/host_simulator.py`:
  1. `recipe_sqlite_fts5`: Índice de búsqueda de texto completo SQLite FTS5.
  2. `recipe_csv_windows1252`: Importación tolerante de CSV Windows-1252 con coma decimal (`1.234,56`).
  3. `recipe_typst_from_sqlite`: Consulta SQLite -> payload listo para `@platform/report:1.0` (con portada y TOC).
  4. `recipe_sidecar_rpc`: Llamada controlada a un sidecar registrado por nombre lógico.

Uso rápido:
    python3 sdk/cookbook.py
"""

from __future__ import annotations

import asyncio
import csv
import io
from typing import Any

from host_simulator import SimulatedHost, install_simulator


async def recipe_sqlite_fts5(sim: SimulatedHost) -> list[dict[str, Any]]:
    """Receta 1: Búsqueda instantánea de texto completo con SQLite FTS5."""
    db = sim.sqlite("principal")
    await db.migrate(
        1,
        [
            {
                "version": 1,
                "sql": """
                    CREATE VIRTUAL TABLE IF NOT EXISTS notas_fts
                    USING fts5(titulo, cuerpo, tokenize='unicode61 remove_diacritics 2');
                """,
            }
        ],
    )
    await db.execute(
        "INSERT INTO notas_fts(titulo, cuerpo) VALUES (?1, ?2)",
        ["Cierre impositivo", "Presentación mensual de IVA y libros digitales."],
    )
    await db.execute(
        "INSERT INTO notas_fts(titulo, cuerpo) VALUES (?1, ?2)",
        ["Lista de compras", "Yerba, café y cuadernos rayados."],
    )
    res = await db.query(
        "SELECT titulo, cuerpo FROM notas_fts WHERE notas_fts MATCH ?1 ORDER BY rank",
        ["impositivo OR presentacion"],
    )
    return list(res["rows"])


def recipe_csv_windows1252(raw_bytes: bytes) -> list[dict[str, Any]]:
    """Receta 2: Decodificar CSV Windows-1252/Latin-1 y normalizar importes rioplatenses (1.234,56 -> 1234.56)."""
    try:
        text = raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw_bytes.decode("cp1252")
    delimiter = ";" if text.count(";") > text.count(",") else ","
    reader = csv.DictReader(io.StringIO(text), delimiter=delimiter)
    parsed: list[dict[str, Any]] = []
    for row in reader:
        raw_amount = str(row.get("Importe") or row.get("importe") or "0").strip()
        normalized = raw_amount.replace(".", "").replace(",", ".")
        parsed.append(
            {
                "concepto": str(row.get("Concepto") or row.get("concepto") or "").strip(),
                "importe": float(normalized),
            }
        )
    return parsed


async def recipe_typst_from_sqlite(sim: SimulatedHost) -> dict[str, Any]:
    """Receta 3: Armar un informe PDF Typst `@platform/report:1.0` directo desde SQLite."""
    db = sim.sqlite("principal")
    await db.migrate(
        1,
        [
            {
                "version": 1,
                "sql": """
                    CREATE TABLE IF NOT EXISTS movimientos (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        concepto TEXT NOT NULL,
                        monto REAL NOT NULL
                    );
                """,
            }
        ],
    )
    await db.execute(
        "INSERT INTO movimientos(concepto, monto) VALUES (?1, ?2)",
        ["Honorarios Marzo", 150000.0],
    )
    res = await db.query("SELECT concepto, monto FROM movimientos ORDER BY id ASC")
    rows = [[r[0], f"$ {float(r[1]):,.2f}"] for r in res["rows"]]
    return {
        "type": "print_preview",
        "template": "@platform/report:1.0",
        "suggested_name": "informe-movimientos.pdf",
        "data": {
            "title": "Informe de Movimientos",
            "subtitle": "Generado directo desde SQLite",
            "include_cover": True,
            "include_toc": True,
            "sections": [
                {"heading": "Resumen", "body": f"Se incluyeron {len(rows)} movimiento(s)."}
            ],
            "columns": ["Concepto", "Monto"],
            "rows": rows,
        },
    }


async def recipe_sidecar_rpc(sim: SimulatedHost) -> dict[str, Any]:
    """Receta 4: Invocar un sidecar local registrado y devolver su respuesta validada."""
    sim.sidecar_handler = lambda name, method, params: {
        "sidecar": name,
        "method": method,
        "pages": len(params.get("keys", [])),
        "ok": True,
    }
    resp = await sim.sidecar.call("demo-ocr", "extract_text", {"keys": ["recibo-01.png"]})
    return dict(resp["result"])


async def run_all_cookbook_recipes() -> dict[str, Any]:
    """Ejecuta las 4 recetas del cookbook en simuladores aislados."""
    with install_simulator() as sim1:
        fts_rows = await recipe_sqlite_fts5(sim1)

    sample_cp1252 = "Concepto;Importe\r\nFacturación Técnica;12.345,67\r\n".encode("cp1252")
    csv_rows = recipe_csv_windows1252(sample_cp1252)

    with install_simulator() as sim2:
        typst_job = await recipe_typst_from_sqlite(sim2)

    with install_simulator() as sim3:
        sidecar_res = await recipe_sidecar_rpc(sim3)

    return {
        "fts5_count": len(fts_rows),
        "csv_rows": csv_rows,
        "typst_template": typst_job["template"],
        "sidecar_ok": bool(sidecar_res.get("ok")),
    }


def notify_with_undo(
    message: str,
    undo_action: str,
    undo_payload: dict[str, Any] | None = None,
    *,
    level: str = "success",
    undo_label: str = "Deshacer",
    refresh_views: list[str] | None = None,
) -> dict[str, Any]:
    """Fase 12 #599: Ayudante declarativo tipado para respuestas con botón «Deshacer» en 1 línea."""
    res: dict[str, Any] = {
        "type": "notification",
        "level": level,
        "message": message,
        "undo_action": undo_action,
        "undo_label": undo_label,
        "undo_payload": undo_payload or {},
    }
    if refresh_views:
        res["refresh_views"] = list(refresh_views)
    return res


def actionable_error(
    what: str,
    cause: str,
    action: str,
    *,
    level: str = "error",
) -> dict[str, Any]:
    """Fase 12 #599: Construye un aviso de error canónico en 3 partes (qué pasó + causa + acción directa)."""
    return {
        "type": "notification",
        "level": level,
        "message": f"{what.strip()} — Causa: {cause.strip()}. Acción sugerida: {action.strip()}",
    }


if __name__ == "__main__":
    summary = asyncio.run(run_all_cookbook_recipes())
    print("Cookbook paltaforma verificado ✓", summary)
