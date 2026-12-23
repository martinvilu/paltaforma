# Guía de Desarrollo de Módulos Python

Esta guía explica cómo crear, probar y empaquetar una aplicación individual para `paltaforma` (Fase 1). Podés usar la aplicación piloto [examples/gestor-gastos/](../examples/gestor-gastos/) como plantilla.

## 1. Estructura del paquete `.zip`

```text
mi-app-1.0.0.zip
├── module.toml          # Obligatorio (manifiesto y permisos)
├── main.py              # Punto de entrada declarado en `module.entry`
├── assets/
│   └── icon.png         # Opcional: PNG válido <= 128 KB (sin SVG en Fase 1)
└── src/                 # Opcional: submódulos Python
    └── helpers.py
```

Límites del `.zip`: máximo **10 MB** comprimidos, **50 MB** descomprimidos, **1.000** entradas y sin enlaces simbólicos.

## 2. Esquema de `module.toml`

```toml
[module]
id = "org.ejemplo.gestor-gastos"      # [a-z0-9.-], máx. 100 chars, sin ".." ni puntos extremos
name = "Gestor de Gastos"
summary = "Registra gastos, importa CSV, consulta cotizaciones y genera informes PDF."
category = "Finanzas personales"      # Opcional
keywords = ["gastos", "csv", "pdf"]   # Opcional
version = "1.0.0"                     # SemVer estricto
author = "Equipo Ejemplo"             # Opcional
license = "MIT"                       # Opcional
min_host_version = "0.1.0"            # SemVer mínima del host paltaforma
entry = "main.py"
icon = "assets/icon.png"              # Opcional (.png únicamente)

[runtime]
python_api = "3.12"
# Solo paquetes presentes en runtime-lock.json del host
dependencies = [
    "pydantic>=2.7,<3.0",
    "python-dateutil>=2.9",
]

[typst]
default_paper = "a4"                  # "a4" | "us-letter"

[ui]
mode = "declarative"

[permissions.sqlite.principal]
mode = "read_write"                   # "read_only" | "read_write"
max_size_mb = 200                     # 1..2048 MB
description = "Almacena tus gastos y categorías en tu equipo."

[permissions.typst]
enabled = true
allowed_templates = ["@platform/table:1.0"] # "@platform/table:1.0" y/o "@platform/report:1.0"
description = "Genera informes en PDF."

[permissions.net]
allowed_hosts = ["api.dolarapi.com"]  # Dominios exactos en minúsculas (sin * ni IPs)
allowed_methods = ["GET"]             # GET, HEAD, POST, PUT, PATCH, DELETE
description = "Consulta cotizaciones por HTTPS."

[permissions.files]
read_extensions = [".csv", ".txt"]
write_extensions = [".csv", ".pdf"]
max_file_size_mb = 25                 # 1..100 MB
description = "Permite elegir archivos CSV o TXT para importar y guardar informes."
```

## 3. Puntos de entrada de `main.py`

Todas las funciones exportadas son opcionales, pero si existen **deben ser `async def`**:

- `async def init() -> None`: se ejecuta una vez al arrancar el Worker. Usala para ejecutar `await host.sqlite("principal").migrate(...)`.
- `async def get_ui_schema() -> dict`: devuelve la definición declarativa de vistas (`{ "views": [...] }`).
- `async def run_action(action: str, payload: dict) -> dict`: procesa envíos de formularios, carga de tablas y botones de acción.
- `async def on_unload() -> None`: limpieza ligera antes de cerrar el Worker (timeout máximo de 2 segundos).

En bucles CPU intensivos cedé el control periódicamente con `await asyncio.sleep(0)` para mantener responsivo el *heartbeat*.

## 4. Referencia de `host_sdk` (`import host`)

El Worker inyecta el módulo `host` antes de importar tu aplicación.

### Manejo de errores (`host.HostError`)

Todo fallo del host lanza `host.HostError` con los atributos `.code`, `.message`, `.recoverable` y `.details`:

```python
try:
    resp = await host.net.get("https://api.dolarapi.com/v1/dolares/oficial")
except host.HostError as exc:
    if exc.code == "E_OFFLINE":
        return {"type": "notification", "level": "warning", "message": "Sin conexión."}
    raise
```

### `host.sqlite(alias)` (`native.sqlite`)

- `await db.migrate(target_version, migrations)`: aplica `[{"version": 1, "sql": "..."}]` en orden ascendente dentro de una transacción, respaldando previamente en `backups/`.
- `await db.query(sql, args=None, max_rows=None)` -> `{"columns": [...], "rows": [...], "truncated": bool}`: solo `SELECT` de lectura (`sqlite3_stmt_readonly()`). Tope de 1.000 filas o 1,5 MB.
- `await db.execute(sql, args=None)` -> `{"changes": int, "last_insert_rowid": int}`: para `INSERT`/`UPDATE`/`DELETE`.
- `await db.transaction(statements)` -> `{"results": [...]}`: hasta 500 sentencias atómicas.
- `await db.export_file(format, table=None)` -> `{"exported": bool, "cancelled": bool}`: `format` es `"sqlite"` o `"csv"` (en `"csv"`, `table` es obligatorio).

**Patrón correcto de paginación:** no uses `result["truncated"]` para saber si hay otra página cuando tu `LIMIT` es menor a 1.000; pedí `PAGE_SIZE + 1` filas:

```python
result = await db.query(
    "SELECT id, concepto, monto FROM gastos ORDER BY id DESC LIMIT ?1 OFFSET ?2",
    [PAGE_SIZE + 1, (page - 1) * PAGE_SIZE],
)
rows = result["rows"]
return {
    "type": "table",
    "columns": result["columns"],
    "rows": rows[:PAGE_SIZE],
    "has_more": len(rows) > PAGE_SIZE,
}
```

### `host.reports` (`native.typst`)

- `await host.reports.export_pdf(template, data, suggested_name, options=None)` -> `{"exported": bool, "cancelled": bool, "page_count": int, "size_bytes": int}`
  - `template`: `"@platform/table:1.0"` o `"@platform/report:1.0"` (declarado en `allowed_templates`).
  - `options`: `{"title": "...", "paper": "a4" | "us-letter", "fixed_date": "YYYY-MM-DD" | None, "tz": "UTC", "locale": "es-AR"}`.

### `host.net` (`native.net`)

- `await host.net.request(method, url, headers=None, query=None, body=None, response_type="json", timeout_ms=None)` (atajos `.get(url, ...)` y `.post(url, ...)`) -> `{"status": int, "headers": dict, "data": Any, "final_url": str}`.
- Respuestas HTTP `4xx`/`5xx` devuelven el diccionario con `status` (no lanzan `HostError`); validá `resp["status"]` en tu código.

### `host.files` (`native.files`)

- `await host.files.pick_open(extensions=None, multiple=False, title=None, max_bytes=None)` -> `{"cancelled": bool, "files": [{"file_handle", "display_name", "extension", "size_bytes", "mime_guess"}]}`.
- `await host.files.stat(file_handle)` -> metadatos seguros (nunca rutas del SO).
- `await host.files.read_text(file_handle, offset=0, max_bytes=None, encoding="utf-8")` -> `{"text": str, "truncated": bool, "next_offset": int}`. Para archivos mayores a 1,5 MB, iterá avanzando `offset = chunk["next_offset"]` hasta que `chunk["truncated"]` sea `False`.
- `await host.files.release(file_handle)` -> libera el *handle* anticipadamente. *(En formularios declarativos con `x-ui: "file-picker"`, el shell libera el `file_handle` automáticamente al quitar el archivo o cambiar de vista.)*

### `host.ui` y `host.app` (`native.host`)

- `await host.ui.progress(fraction, message)` (`0.0..1.0`)
- `await host.ui.notify(level, message)` (`"info" | "success" | "warning" | "error"`)
- `await host.app.profile_name()` -> `{"profile_id": "default", "label": "Principal"}`
- `await host.app.settings_get(key, default=None)` / `await host.app.settings_set(key, value)` (máx. 256 KB, 100 claves, profundidad JSON 8).

## 5. Paquete de controles y vistas declarativas (`src/controls/`)

El shell incluye un paquete de controles organizado en tres grupos (todos renderizados en la TCB sin `innerHTML`):

### Controles de carga de datos (`type: "form"`, `input_schema`)

- **Texto y formatos:** `string` (`x-placeholder`, `maxLength`), `format: "email" | "uri" | "date" | "time" | "date-time"`.
- **Números y rangos:** `number` / `integer` (`minimum`, `maximum`) y slider `x-ui: "range"` (`x-step`, `x-unit`).
- **Selección:** `enum` (`<select>`), `x-ui: "radio"` (`<fieldset>`), `x-ui: "multiselect"` (`type: "array"` con `items.enum`) y etiquetas dinámicas `x-ui: "tags"`.
- **Estado y color:** `boolean` (`x-ui: "switch"`, `x-label`) y selector `x-ui: "color"`.
- **Archivos locales:** `x-ui: "file-picker"` con `x-accept: [".csv", ".txt"]` (entrega `{ file_handle, display_name, extension, size_bytes, mime_guess }` y libera el *handle* automáticamente).

### Controles de redacción de texto (`type: "form"`, `input_schema`)

- **`x-ui: "textarea"`:** área multilínea con contador de palabras y caracteres en vivo (`x-rows`, `maxLength`).
- **`x-ui: "markdown-editor"`:** editor Markdown con barra de formato (`H2`, negrita, cursiva, código, lista, cita, enlace HTTPS), pestaña de vista previa segura y tiempo estimado de lectura.
- **`x-ui: "code"`:** editor monoespaciado con validación de sintaxis en vivo cuando `x-language: "json"`.

### Herramientas de visualización (vistas o respuestas de `run_action`)

- **`cards`:** tarjetas KPI (`label`, `value`, `delta`, `tone: "neutral" | "positive" | "negative" | "warning"`).
- **`chart`:** gráficos SVG sin dependencias externas (`chart_type: "bar" | "bar-horizontal" | "line" | "donut"`, `title`, `unit`, `data: [{ label, value, color? }]`).
- **`progress_list`:** barras de progreso/metas (`label`, `value`, `max`, `note`).
- **`key_value`:** fichas `<dl>` clave-valor.
- **`timeline`:** línea de tiempo ordenada (`date`, `title`, `detail`, `badge`).
- **`data_table` / `table`:** tabla ordenable y filtrable con paginación (`Anterior` / `Siguiente` vía `has_more`) y `header_actions`.
- **`markdown`:** documento seguro (`#`, `##`, `###`, citas `>`, listas, `**negrita**`, `*cursiva*`, `` `código` `` y enlaces `https://`/`mailto:`).
- **`dashboard`:** vista compuesta que agrupa múltiples bloques (`blocks: [...]`) y admite `data_action`.
- **`notification`:** `{ "type": "notification", "level": "info"|"success"|"warning"|"error", "message": "...", "refresh_views": [...] }`.

## 6. Empaquetar y probar los ejemplos (`.palta`)

Usá el script determinista [scripts/package-app.py](../scripts/package-app.py) para empaquetar tus aplicaciones en formato `.palta` (contenedor ZIP validado):

```bash
# Empaquetar todos los ejemplos (dist-apps/gestor-gastos-1.0.0.palta y dist-apps/kitchen-sink-1.0.0.palta)
npm run pack:examples

# Empaquetar una app específica
python3 scripts/package-app.py examples/gestor-gastos
python3 scripts/package-app.py examples/kitchen-sink --out dist-apps/mi-demo.palta
```

Instalá cualquiera de los archivos `.palta` desde `paltaforma` usando **Instalar paquete (.palta)** (el selector también sigue aceptando `.zip`).
