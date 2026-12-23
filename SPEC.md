# Especificación Técnica: `paltaforma` — Plataforma Modular de Aplicaciones Python (Tauri v2 + Pyodide)

**Versión:** 1.5

**Estado:** Borrador de Arquitectura (RFC)

**Nombre oficial / binario / esquema URI:** `paltaforma` · `paltaforma://`

**Audiencia objetivo (usuarios finales):** Personas sin conocimientos técnicos (instalación en un clic, menú lanzador simple, apertura directa desde enlaces web, cero configuración de runtimes, informes imprimibles con estética uniforme, acceso controlado a Internet y archivos mediante selector nativo, y actualizaciones transparentes).

**Audiencia objetivo (desarrolladores):** Creadores de módulos Python, diseñadores de aplicaciones individuales/plantillas Typst, integradores web que disparen enlaces `paltaforma://` y mantenedores de capacidades nativas en Rust.

## 1. Alcance y Principios de Diseño

### 1.1 Propósito

**`paltaforma`** es una única aplicación de escritorio multiplataforma (Windows, macOS y Linux) que funciona como entorno de ejecución para aplicaciones simples escritas en Python —orientadas a productividad, automatización, procesamiento de documentos, generación de informes/impresos en PDF, consumo controlado de APIs HTTPS y orquestación de APIs de IA— dentro de un entorno aislado, con persistencia local confiable en SQLite y sin exigir al usuario final instalar Python, gestionar entornos virtuales ni usar la terminal.

`paltaforma` se instala una sola vez y ofrece un **menú lanzador** unificado —más soporte de apertura directa desde enlaces web (`paltaforma://`)— para descubrir, instalar, abrir y administrar múltiples **aplicaciones individuales** que corren aisladas dentro del mismo host compartido.

### 1.2 Decisiones Arquitectónicas No Negociables

1. **Sin ejecución de modelos LLM locales pesados:** El consumo de IA se realiza mediante proveedores remotos (OpenAI, Anthropic, Gemini u otros endpoints compatibles) gestionados por el host en Rust.

2. **Aislamiento por defecto:** El código Python corre en WebAssembly (Pyodide) dentro de *Dedicated Web Workers*, sin acceso directo al sistema de archivos, red del navegador, variables de entorno ni credenciales.

3. **Prohibición de carga dinámica *in-process* de terceros (`.dll`/`.so`/`.dylib`):** Para evitar inestabilidad de ABI en Rust, ruptura del *sandbox* y bloqueos de seguridad del SO, toda extensibilidad nativa externa se implementa mediante procesos aislados (*sidecars*) firmados criptográficamente.

4. **Persistencia real fuera del navegador:** El almacenamiento duradero de las aplicaciones reside en archivos SQLite nativos gestionados por Rust, nunca en memoria volátil del WebView.

5. **IPC estrictamente asíncrono:** Todas las llamadas entre Python y el host son asíncronas (`async`/`await`) para garantizar compatibilidad consistente entre WebView2 (Windows), WKWebView (macOS) y WebKitGTK (Linux) sin requerir `SharedArrayBuffer`.

6. **Portabilidad sin *lock-in*:** Toda aplicación individual dentro de `paltaforma` debe permitir respaldar, restaurar y exportar sus datos de forma portable entre equipos, perfiles y versiones.

7. **Generación uniforme de informes e impresos (PDF) con Typst nativo:** Todas las aplicaciones comparten un único motor de maquetación **Typst** compilado *in-tree* en Rust (sin Chromium headless, LibreOffice ni LaTeX), garantizando salida determinista, vista previa instantánea, accesibilidad por defecto y coherencia visual entre módulos.

8. **Lanzamiento externo seguro (`paltaforma://`):** Cualquier sitio web o acceso directo puede solicitar abrir una aplicación específica y pasar parámetros declarados en lista blanca, pero **nunca** puede instalar código, leer archivos locales ni ejecutar acciones destructivas sin confirmación explícita del usuario.

9. **Acceso aislado a red (HTTPS) y archivos locales (Patrón *Powerbox*):** Ningún módulo Python realiza peticiones HTTP directas desde el WebView ni accede a rutas arbitrarias del disco. Toda comunicación externa pasa por **`native.net`** (solo HTTPS, lista blanca de hosts y protección anti-SSRF en Rust) y todo acceso a archivos locales nace de una acción explícita del usuario mediante **`native.files`** (selector nativo del SO, *Drag & Drop* o carpeta expresamente autorizada) entregando únicamente *handles* opacos.

## 2. Arquitectura del Sistema

### 2.1 Diagrama de Capas

```
+-------------------------------------------------------------------------+
|                    HOST NATIVO `paltaforma` (Rust / Tauri v2)           |
|                                                                         |
|  +-------------------------------------------------------------------+  |
|  |  WebView Principal (UI Shell: React / Svelte / Solid)             |  |
|  |  - Menú Lanzador (favoritos, recientes, búsqueda, Ctrl/Cmd+K)     |  |
|  |  - Biblioteca / catálogo e instalador de aplicaciones             |  |
|  |  - Marco (chrome) de cada aplicación activa (pestaña o ventana)   |  |
|  |  - Renderizador UI Declarativa (incl. selector de archivos)       |  |
|  |  - Gestor de permisos, API Keys, dominios HTTPS y carpetas        |  |
|  |  - Visor / Modal de impresión PDF (Typst SVG) - Perfiles/backups  |  |
|  +-------------------------------+-----------------------------------+  |
|                                  | postMessage (Worker API)             |
|  +-------------------------------v-----------------------------------+  |
|  |  Dedicated Web Worker (1 por instancia activa module_id+profile)  |  |
|  |  - Runtime Pyodide (CPython WASM, sin fetch/red directa)          |  |
|  |  - Paquete inyectado `host_sdk` (puente asíncrono)                |  |
|  |  - Código y dependencias del Módulo Python                        |  |
|  +-------------------------------+-----------------------------------+  |
|                                  | Tauri IPC (`invoke`)                 |
|  +-------------------------------v-----------------------------------+  |
|  |  Core de Enrutamiento & Capability Broker (Rust)                  |  |
|  |  - Single Instance + Enrutador Deep Link (`paltaforma://` + CLI)  |  |
|  |  - Validación de `module_id`/`profile_id` y permisos (`Scopes`)   |  |
|  |  - Resolución de handles opacos (db_alias, file_handle, folder_id)|  |
|  |  - Rate limiting, cuotas de disco y registro de auditoría         |  |
|  +-----------------+-------------------------------+-----------------+  |
|                    |                               |                    |
|  +-----------------v-----------------+  +----------v-----------------+  |
|  |  Módulos Nativos In-Tree (Rust)   |  |  Módulos Nativos Sidecar   |  |
|  |  - `native.sqlite` (rusqlite)     |  |  - Procesos aislados       |  |
|  |  - `native.typst` (Typst + PDF)   |  |  - JSON-RPC 2.0 via stdio  |  |
|  |  - `native.net` (HTTPS/Anti-SSRF) |  |  - Verificados con minisign|  |
|  |  - `native.files` (Selector SO)   |  |                            |  |
|  |  - `native.llm` (IA + Keychain)   |  |                            |  |
|  +-----------------------------------+  +----------------------------+  |
+-------------------------------------------------------------------------+

```

### 2.2 Estructura de Directorios en Disco del Usuario

El host organiza todos los datos bajo `app_data_dir` del sistema operativo (resuelto por Tauri), manteniendo estrictamente separados los archivos de cada aplicación y de cada perfil:

```
<app_data_dir>/
├── config/
│   ├── settings.json               # Preferencias globales (tema, API Keys, papel, deep links, red, tray)
│   └── permissions.db              # Base interna del host (permisos, hosts/carpetas aprobadas, perfiles, favoritos, slugs y auditoría)
├── runtime/
│   ├── pyodide/                    # Runtime core de Pyodide (empaquetado o cacheado)
│   ├── wheels_cache/               # Caché global de wheels verificados por SHA-256
│   └── typst/
│       ├── fonts/                  # Fuentes estáticas OFL adicionales verificadas por SHA-256
│       └── packages/               # Caché curada y verificada de paquetes Typst (uso offline)
├── sidecars/
│   └── <plugin_id>/<version>/      # Binarios nativos externos verificados
├── temp/
│   └── handles/                    # Descargas/staging efímero con limpieza automática al cerrar
├── modules/
│   └── <module_id>/
│       ├── versions/
│       │   └── <version>/          # Código extraído (permite rollback rápido)
│       │       └── templates/      # Plantillas .typ del módulo (opcional)
│       ├── manifest.toml           # Copia verificada de module.toml activo
│       └── profiles/
│           └── <profile_id>/       # Por defecto: "default" (soporta múltiples espacios)
│               ├── db/             # Archivos SQLite asignados (<alias>.db)
│               ├── files/          # Espacio privado opcional de adjuntos internos (si private_storage_mb > 0)
│               ├── net_cache/      # Caché HTTP condicional (ETag/Last-Modified) opcional y acotada
│               ├── backups/        # Respaldos automáticos previos a migraciones
│               ├── app_settings.json  # Configuración propia de la aplicación en este perfil
│               ├── print_profile.json # Encabezado, logo ref, tamaño de papel y pie de informes
│               ├── assets/         # Recursos de marca locales del perfil (ej. logo.png)
│               └── ui_state.json   # Preferencias locales de vista, filtros y estado UI
└── logs/
    └── host.log                    # Logs rotativos para soporte técnico

```

### 2.3 Protocolo de Comunicación (Envelope IPC)

Toda petición originada en un módulo Python hacia el `CapabilityBroker` usa un único comando Tauri (`capability_call`) o canal binario dedicado (`capability_call_binary`).

**Petición (`CapabilityRequest`):**

```
{
  "request_id": "req_01J9X8Z7Y6W5V4",
  "module_id": "org.ejemplo.gestor-gastos",
  "profile_id": "default",
  "capability": "native.sqlite",
  "method": "query",
  "params": {
    "db": "principal",
    "sql": "SELECT id, concepto, monto FROM gastos WHERE mes = ?1 ORDER BY id DESC LIMIT ?2 OFFSET ?3",
    "args": ["2026-12", 50, 0]
  }
}

```

**Respuesta Exitosa (`CapabilityResponse`):**

```
{
  "request_id": "req_01J9X8Z7Y6W5V4",
  "ok": true,
  "data": {
    "columns": ["id", "concepto", "monto"],
    "rows": [[104, "Internet", 42.50]],
    "truncated": false
  }
}

```

**Respuesta de Error (`CapabilityError`):**

```
{
  "request_id": "req_01J9X8Z7Y6W5V4",
  "ok": false,
  "error": {
    "code": "E_PERMISSION_DENIED",
    "message": "El módulo no tiene permiso de escritura sobre la base 'principal'.",
    "recoverable": false,
    "details": { "db": "principal", "required_mode": "read_write" }
  }
}

```

**Códigos de Error Estándar del Host:**

* `E_PERMISSION_DENIED`: El módulo intentó usar una capacidad o recurso no aprobado.

* `E_INVALID_PARAMS`: Esquema de parámetros inválido.

* `E_NOT_FOUND`: Recurso, plantilla, método o capacidad inexistente.

* `E_QUOTA_EXCEEDED`: Superó límite de disco, filas, páginas PDF, adjuntos o tamaño de respuesta/petición.

* `E_TIMEOUT`: La operación excedió el tiempo máximo permitido.

* `E_CANCELLED`: Cancelada por el usuario o por cierre de la aplicación.

* `E_RENDER_ERROR`: Error de sintaxis o maquetación en una plantilla Typst (incluye línea y mensaje saneado).

* `E_HOST_NOT_ALLOWED`: La URL externa solicitada no pertenece a la lista blanca autorizada en `[permissions.net]` ni fue aprobada por el usuario.

* `E_SSRF_BLOCKED`: El host resolvió hacia una dirección IP privada, loopback, link-local o reservada.

* `E_UNSUPPORTED_SCHEME`: Se intentó usar un protocolo distinto de HTTPS (ej. `http://`, `file://`, `ftp://`).

* `E_REDIRECT_BLOCKED`: El servidor remoto intentó redirigir a un dominio no autorizado, degradar HTTPS a HTTP o superar el límite de saltos.

* `E_OFFLINE`: No hay conectividad disponible para completar la solicitud externa.

* `E_FILE_HANDLE_EXPIRED`: El *handle* opaco del archivo expiró, ya fue consumido (`write_handle`) o se cerró la instancia que lo originó.

* `E_FILE_TYPE_NOT_ALLOWED`: La extensión o los *magic bytes* del archivo seleccionado no coinciden con lo permitido por el manifiesto.

* `E_DEEP_LINK_INVALID`: Enlace `paltaforma://` malformado, demasiado largo o con parámetros no permitidos.

* `E_DEEP_LINK_REJECTED`: El usuario canceló la apertura desde URL o los enlaces web están desactivados en Ajustes.

* `E_BACKEND_ERROR`: Fallo interno del motor nativo (ej. error de sintaxis SQL, error TLS o restricción `UNIQUE`).

## 3. Modelo de Seguridad y Permisos

1. **Handles Opacos (cero rutas reales):** Ningún módulo Python ni plantilla Typst recibe rutas absolutas del sistema operativo (ni para SQLite, ni para imágenes, ni para archivos elegidos en el selector ni para descargas). Solo se refieren alias declarados (ej. `"principal"`, `"logo_perfil"`), identificadores persistentes de carpeta aprobada (`folder_id`) o tokens efímeros (`file_handle` / `write_handle`).

2. **Aislamiento Total de Red del Worker:** La política CSP del shell y del Worker impide peticiones salientes directas arbitrarias desde código de módulo (`fetch`, `XMLHttpRequest`, `pyfetch` y `WebSocket` bloqueados o redirigidos únicamente al puente autorizado del host). Toda salida a Internet atraviesa **`native.net`** (o `native.llm`) en Rust, eliminando problemas de CORS y permitiendo aplicar lista blanca, TLS estricto, anti-SSRF y límites de tamaño antes de entregar datos a Python.

3. **Consentimiento en Lenguaje Humano:** Al instalar o actualizar un módulo que solicite nuevos permisos, la UI del host traduce el manifiesto técnico a afirmaciones comprensibles:

   * `[permissions.sqlite.principal]` -> *"Guardar datos propios en tu equipo (hasta 200 MB)."*

   * `[permissions.typst]` -> *"Generar informes e impresos en PDF con tus datos (sin acceso a Internet ni a otros archivos del equipo)."*

   * `[permissions.net]` -> *"Consultar datos por conexión segura (HTTPS) únicamente en: api.dolarapi.com."* (si declara métodos de escritura añade: *"y enviar datos hacia..."*; si usa `allow_user_urls`, advierte que pedirá permiso antes de contactar dominios nuevos).

   * `[permissions.files]` -> *"Abrir únicamente los archivos CSV, TXT o PDF que elijas con el selector (hasta 25 MB) y guardar archivos cuando vos lo indiques."* (si solicita `allow_persistent_folders`, aclara: *"y recordar una carpeta específica elegida por vos"*).

   * `[permissions.llm]` -> *"Enviar texto a tu proveedor de IA configurado (OpenAI/Gemini)."*

   * `[deep_links]` -> *"Permitir que enlaces web `paltaforma://` abran pantallas específicas de esta app (siempre revisando antes si modifican datos)."*

4. **Secretos fuera del WebView:** Las API Keys de IA y los tokens de servicios HTTPS opcionales se almacenan en el llavero nativo del SO (Windows Credential Manager, macOS Keychain, Linux Secret Service vía crate `keyring`). `native.llm` y `native.net` inyectan las cabeceras de autorización en Rust; ni JavaScript, ni Pyodide, ni Typst tienen acceso al secreto.

5. **Revocación Inmediata:** El usuario puede revocar permisos por aplicación (y perfil) en cualquier momento desde Ajustes —incluyendo dominios HTTPS recordados, carpetas persistentes autorizadas y la opción de bloquear enlaces `paltaforma://`—. El `CapabilityBroker` y el enrutador de enlaces consultan la política vigente en cada llamada e invalidan inmediatamente *handles* o concesiones revocadas.

## 4. Subsistema Nativo de Datos: `native.sqlite`

### 4.1 Justificación Técnica

Aunque Pyodide incluye `sqlite3` compilado a WASM, su respaldo en navegador (MEMFS/IDBFS) es volátil o limitado por cuotas del WebView y por el techo de direccionamiento de 32 bits (`wasm32`). Por ello:

* El `sqlite3` interno de Pyodide queda permitido **exclusivamente** para cachés temporales en memoria que no requieren persistencia.

* Toda persistencia real utiliza **`native.sqlite`** en Rust.

### 4.2 Arquitectura de Implementación en Rust

* **Motor:** `rusqlite` compilado en modo `bundled` (sin depender de librerías del SO) con extensiones `FTS5` (búsqueda de texto completo) y `JSON1` activadas por defecto.

* **Concurrencia:** Cada operación SQL se ejecuta en el pool de hilos bloqueantes (`tokio::task::spawn_blocking`) usando un gestor de conexiones acotado por base de datos (`r2d2` o pool dedicado con lector/escritor separado) para evitar bloquear el hilo principal de Tauri.

* **Configuración obligatoria al abrir cada archivo `.db`:**

  * `PRAGMA journal_mode = WAL;`

  * `PRAGMA synchronous = NORMAL;`

  * `PRAGMA foreign_keys = ON;`

  * `PRAGMA busy_timeout = 5000;`

  * `PRAGMA trusted_schema = OFF;` (mitiga explotación vía vistas/triggers maliciosos).

* **Control de Cuotas:** Antes de operaciones de escritura o periódicamente tras *checkpoint* WAL, el host valida que el tamaño del archivo `.db` (más `-wal` y `-shm`) no supere el `max_size_mb` declarado en el manifiesto.

### 4.3 Restricciones de Seguridad SQL

* **Parámetros enlazados obligatorios:** La API acepta `sql` y `args` separados; se recomienda fuertemente no interpolar cadenas.

* **Bloqueo de operaciones de escape:** Mediante el *authorizer* nativo de SQLite (`Connection::authorizer`), el host prohíbe incondicionalmente:

  * `ATTACH DATABASE` y `DETACH DATABASE`.

  * Carga de extensiones dinámicas (`load_extension`).

  * `PRAGMA` que modifiquen rutas, modos de seguridad o esquemas internos (`writable_schema`, `temp_store_directory`).

* **Modo solo lectura:** Si el permiso concedido es `read_only`, la conexión se abre con `OpenFlags::SQLITE_OPEN_READ_ONLY`, garantizando bloqueo a nivel de motor.

* **Protección de memoria IPC:** `query` impone un límite duro por defecto de **1.000 filas** o **4 MB serializados** por respuesta, devolviendo `"truncated": true` para forzar paginación (`LIMIT`/`OFFSET` o *keyset pagination*). Para informes masivos que superen ese límite, debe utilizarse la ruta directa `render_from_sqlite` de `native.typst` (Sección 5.5).

### 4.4 Contrato de Métodos de `native.sqlite`

| Método | Parámetros | Respuesta | Descripción | 
| ----- | ----- | ----- | ----- | 
| `open` | `{ db }` | `{ version, size_bytes, mode }` | Abre/crea la base asignada al alias dentro del perfil activo y retorna `PRAGMA user_version`. | 
| `query` | `{ db, sql, args?, max_rows? }` | `{ columns, rows, truncated }` | Ejecuta una sentencia `SELECT` (o `RETURNING` si hay permiso de escritura). | 
| `execute` | `{ db, sql, args? }` | `{ changes, last_insert_rowid }` | Ejecuta `INSERT`, `UPDATE` o `DELETE`. | 
| `transaction` | `{ db, statements: [{ sql, args? }] }` | `{ results: [...] }` | Ejecuta un lote atómico dentro de `BEGIN IMMEDIATE ... COMMIT` en Rust (sin transacciones abiertas entre turnos IPC). | 
| `migrate` | `{ db, target_version, migrations: [{ version, sql }] }` | `{ applied_versions, current_version }` | Respalda automáticamente el `.db`, aplica migraciones ordenadas dentro de una transacción y actualiza `PRAGMA user_version`. | 
| `backup` | `{ db, label? }` | `{ backup_id, created_at, size_bytes }` | Crea una copia consistente en `backups/` usando la API nativa de respaldo online de SQLite. | 
| `export_file` | `{ db, format: "sqlite" | "csv" | "jsonl", table? }` | `{ exported: true }` | Abre diálogo nativo "Guardar como..." del SO (vía `native.files`) para que el usuario exporte sus datos. | 
| `export_snapshot` | `{ db }` (canal binario) | `ArrayBuffer` (bytes `.db`) | Opcional para bases pequeñas (< 20 MB) que requieran lectura síncrona temporal en memoria dentro de Pyodide. | 

## 5. Subsistema Nativo de Informes e Impresos: `native.typst`

### 5.1 Justificación Técnica (Por qué Typst *In-Tree* en Rust)

Las aplicaciones de productividad y gestión necesitan emitir comprobantes, listados, resúmenes y certificados listos para imprimir o compartir en PDF con apariencia profesional y consistente. Usar las librerías HTML/PDF de Python dentro de Pyodide presenta limitaciones fuertes de maquetación, fuentes y memoria, mientras que empaquetar Chromium o LibreOffice multiplica el tamaño del instalador.

| Alternativa | Peso adicional al host | Determinismo / Fidelidad de impresión | Vista previa rápida | Accesibilidad (PDF/UA) y PDF/A | Aislamiento / Sandbox | 
| ----- | ----- | ----- | ----- | ----- | ----- | 
| **`native.typst` (*in-tree* en Rust)** | Medio (\~15–25 MB con fuentes OFL embebidas) | **Excelente** (salida determinista byte a byte) | **Excelente** (exportación vectorial SVG en ms) | **Nativo** (tagged PDF por defecto, PDF/A-1b..4f, PDF/UA-1) | **Estricto** (implementación propia de `typst::World`) | 
| **HTML → Imprimir WebView / Chromium** | 0 MB (WebView) o >120 MB (Chromium) | Variable según SO (`WebView2` vs `WKWebView` vs `WebKitGTK`) | Limitada / inconsistente entre plataformas | Dependiente del motor | Riesgo de CSS/JS externo | 
| **ReportLab / FPDF / WeasyPrint en Pyodide** | Por wheel | Baja–media (WeasyPrint depende de Pango/Cairo nativos) | Requiere generar PDF completo + visor PDF.js | Compleja / parcial | Limitado por RAM WASM | 
| **Sidecar LaTeX / LibreOffice** | Muy alto (>300 MB–2 GB) | Alta | Lenta | Buena | Complejo de empaquetar y mantener | 

**Compromisos conocidos que conviene asumir:**

* Typst posee su propio lenguaje de maquetación (no importa plantillas HTML/CSS existentes sin reescribirlas).

* Typst se enfoca en **generar** documentos desde datos; rellenar formularios PDF interactivos ya existentes (*AcroForms*) queda fuera del alcance de `native.typst` (eventualmente sería un sidecar separado).

* **Fuentes estáticas:** Para evitar problemas de renderizado con pesos/cursivas en fuentes variables OpenType, `paltaforma` empaqueta y exige **archivos de fuente estáticos por peso** (`Regular`, `Bold`, `Italic`, `BoldItalic`).

### 5.2 Arquitectura de Implementación y Sandbox (`PlatformWorld`)

* **Crates utilizados:** Familia oficial de Typst en la misma versión fijada (`typst`, `typst-layout`, `typst-pdf`, `typst-svg`, `typst-render`, `typst-kit`).

* **Ejecución no bloqueante:** Toda compilación (`typst::compile::<PagedDocument>`) y exportación (`typst_pdf::pdf`, `typst_svg::svg`) se ejecuta en `tokio::task::spawn_blocking`, con soporte de `CancellationToken` entre fases y *timeout* estricto.

* **Sistema de archivos virtual aislado (`PlatformWorld` implementando `typst::World`):**
  El compilador **no accede directamente al disco ni a la red**. `World::source()` y `World::file()` resuelven únicamente los siguientes espacios virtuales de solo lectura:

| Ruta / Namespace virtual | Origen real resuelto por Rust | Propósito | 
| ----- | ----- | ----- | 
| `/_ctx/data.json` | Buffer en memoria (`params.data` o salida de `render_from_sqlite`) | Datos estructurados del informe. Se lee en Typst con `json("/_ctx/data.json")`. | 
| `/_ctx/meta.json` | Metadatos generados por el host | Perfil, idioma, fecha/hora, tamaño de papel efectivo, membrete/organización de `print_profile.json`. | 
| `/_assets/<id>` | Assets del módulo o `profiles/<profile_id>/assets/` (validados por *magic bytes* PNG/JPEG/SVG/PDF) | Logotipos, firmas visuales o íconos autorizados. | 
| `@platform/...` | Recursos embebidos en el binario del host | Sistema de diseño oficial y plantillas uniformes base (`@platform/core`, `@platform/report`, etc.). | 
| `/` (raíz del módulo) | `modules/<module_id>/versions/<version>/templates/` | Plantillas `.typ` y parciales propios del módulo activo. | 
| `@preview/<pkg>:<ver>` | `runtime/typst/packages/` (solo si fue declarado en `module.toml` y pre-verificado) | Paquetes de terceros cacheados offline. | 

* **Endurecimiento operativo:**

  * Descarga de paquetes en tiempo de compilación **deshabilitada** (`SystemDownloader` nunca se conecta en runtime).

  * Rutas con *path traversal* (`..`) o enlaces simbólicos fuera de la raíz permitida se rechazan con `E_PERMISSION_DENIED`.

  * Límites duros configurables por defecto: JSON de entrada máximo **10 MB**, máximo **250 páginas** por documento, assets totales **10 MB** y `default_timeout_ms = 10000`.

  * **`today()` reproducible:** Por defecto entrega la fecha local del sistema; en pruebas o reimpresiones históricas acepta `fixed_date` (ISO `YYYY-MM-DD`) en `options` para obtener salidas deterministas.

### 5.3 Plantillas Uniformes y Niveles de Personalización (`@platform/*`)

Para garantizar que los documentos impresos de distintas aplicaciones se perciban parte de un mismo entorno cohesivo, `native.typst` provee **tres niveles de autoría**:

1. **Nivel 1 — Plantillas estándar listas para usar (cero Typst requerido):** El módulo Python únicamente envía un JSON estructurado a una plantilla integrada del host:

   * `@platform/report`: Informes ejecutivos y resúmenes (portada opcional, tarjetas KPI, secciones, tablas paginadas con encabezados repetidos, bloques de notas y resumen).

   * `@platform/receipt`: Comprobantes, presupuestos, remitos y recibos internos (datos emisor/receptor, tabla de ítems, subtotales, totales, código QR opcional y observaciones).

   * `@platform/table`: Listados tabulares apaisados o verticales (ideal para la acción universal *"Imprimir tabla"* del shell UI).

   * `@platform/letter`: Notas formales, constancias y actas con membrete del perfil, fecha y bloque de firma.

2. **Nivel 2 — Plantillas `.typ` propias que heredan del sistema de diseño (Recomendado):** El módulo empaqueta archivos `templates/*.typ` que importan `#import "@platform/core:1.0": *` y aplican el envoltorio `#show: platform_doc.with(...)`, heredando automáticamente tipografía, paleta cromática accesible, márgenes, paginación (`Página X de Y`), membrete del perfil y adaptación automática al tamaño de papel.

3. **Nivel 3 — Plantillas `.typ` libres (layout especializado):** Pensadas para etiquetas, credenciales, grillas de códigos QR o formularios a medida. Aunque controlan el layout completo, siguen restringidas al *sandbox* de `PlatformWorld` y a las fuentes verificadas.

**Tamaños de papel y perfiles de impresión (`print_profile.json`):**
El host resuelve el papel efectivo en orden de precedencia: *(1) selección del usuario en el visor de impresión → (2) preferencia del perfil (`print_profile.json`) → (3) `options.paper` del módulo → (4) preferencia global del host (ej. `a4` o `us-letter`)*. Los formatos estándar soportados son:

* `a4` (210 × 297 mm) y `a4-landscape`

* `us-letter` (8.5 × 11 in) y `us-letter-landscape`

* `legal` (8.5 × 14 in)

* `ticket-80mm` y `ticket-58mm` (ancho fijo con altura continua `auto` para impresoras térmicas).

### 5.4 Gestión de Fuentes y Paquetes Typst Offline

* **Conjunto tipográfico embebido por defecto (SIL OFL 1.1):** En lugar de depender de fuentes variables o instaladas en el SO (que rompen la uniformidad entre Windows, macOS y Linux), el host embebe un conjunto liviano de fuentes estáticas de alta legibilidad (\~2.6–8.4 MB según el perfil de build), por ejemplo: *Inter* (sans-serif para encabezados y tablas), *EB Garamond* o *Libertinus* (serif para informes/cartas) e *IBM Plex Mono* (códigos, cifras tabulares y referencias).

* **Paquetes Typst curados:** Ninguna plantilla puede descargar paquetes `@preview/...` al momento de imprimir. Si un módulo necesita un paquete (ej. generación de códigos QR o gráficos vectoriales), lo declara en `[typst].packages` dentro de `module.toml`; el host descarga e instala el paquete verificado por SHA-256 en `runtime/typst/packages/` al instalar el módulo.

### 5.5 Contrato de Métodos de `native.typst`

| Método | Parámetros | Respuesta | Descripción | 
| ----- | ----- | ----- | ----- | 
| `list_templates` | `{}` | `{ platform: [...], module: [...] }` | Lista plantillas `@platform/*` y `templates/*.typ` disponibles con su metadato descriptivo. | 
| `render_preview` | `{ template, data, options?, page_range? }` | `{ page_count, pages_svg: [str], warnings: [...] }` | Compila y devuelve páginas vectoriales SVG (acotado por `page_range`, ej. 1–10 por lote) para vista previa instantánea en el shell. | 
| `render_from_sqlite` | `{ template, queries: [{ key, db, sql, args? }], extra_data?, options?, output: "preview" | "export_pdf" | "print" }` | Depende de `output` | **Ruta rápida Rust-a-Rust:** ejecuta consultas autorizadas directo en `native.sqlite`, construye `/_ctx/data.json` en memoria y compila Typst sin pasar miles de filas por Pyodide/IPC. | 
| `render_pdf` | `{ template, data, options? }` (canal binario) | `ArrayBuffer` (bytes PDF) | Devuelve el PDF generado (solo para archivos pequeños < 15 MB). | 
| `export_pdf` | `{ template, data, suggested_name, options? }` | `{ exported: true, page_count, size_bytes }` | Compila y abre directamente el diálogo nativo *"Guardar como..."* del SO desde Rust (sin cargar el PDF en la RAM del WebView). | 
| `print_native` | `{ template, data, options? }` | `{ dispatched: true }` | Renderiza a archivo temporal seguro con permisos restrictivos y envía al diálogo/spooler de impresión nativo del SO (limpia el temporal tras el cierre/timeout). | 

**Estructura de `options`:**

```
{
  "title": "Resumen Mensual de Gastos",
  "paper": "a4",
  "include_branding": true,
  "standard": "1.7",
  "tagged": true,
  "fixed_date": null,
  "locale": "es-AR"
}

```

* **Estándares PDF soportados (`standard`):** `"1.7"` (predeterminado), `"1.4"`, `"2.0"`, `"a-2b"`, `"a-3b"`, `"a-4"` (archivo a largo plazo) y `"ua-1"` (accesibilidad universal con validación estricta de `alt` text y títulos; incompatible con `"a-4"`). `tagged` viene activo (`true`) por defecto.

### 5.6 Ejemplo de Plantilla Uniforme (`templates/detalle_gastos.typ`)

```
#import "@platform/core:1.0": platform_doc, kpi_row, money, data_table

#let data = json("/_ctx/data.json")
#let meta = json("/_ctx/meta.json")

#show: platform_doc.with(
  title: "Detalle de Gastos — " + data.periodo,
  subtitle: meta.profile_label,
  paper: meta.paper,
  branding: meta.branding,
)

#kpi_row((
  (label: "Total del período", value: money(data.total, data.moneda)),
  (label: "Movimientos", value: str(data.gastos.len())),
))

#data_table(
  columns: ("Fecha", "Concepto", "Categoría", "Monto"),
  align: (left, left, left, right),
  rows: data.gastos.map(g => (
    g.fecha,
    g.concepto,
    g.categoria,
    money(g.monto, data.moneda),
  )),
)

```

### 5.7 Visor e Impresor Uniforme del Host (UX para Usuarios no Técnicos)

Cada vez que una aplicación solicita mostrar un informe o el usuario pulsa *"Imprimir tabla"*, el shell abre un **Modal de Vista Previa e Impresión** compartido (sin depender de plugins PDF externos):

* **Lienzo central:** Renderiza las páginas devueltas por `render_preview` (SVG nítido a cualquier zoom) con navegación por miniaturas y paginación bajo demanda.

* **Barra de controles simples:**

  * Selector de papel (`A4`, `Carta`, `Legal`, `Ticket 80 mm`).

  * Interruptor *"Incluir encabezado / logo del perfil"* (editable en *"Ajustes de impresión"*).

  * Selector de propósito del PDF: **Estándar (compartir/imprimir)**, **Archivo duradero (PDF/A-2b)** o **Accesible (PDF/UA-1)**.

  * Si la validación de PDF/UA-1 detecta algún problema (ej. imagen sin texto alternativo), muestra una advertencia en lenguaje claro antes de exportar.

  * Acciones principales: **"Guardar PDF"** (`export_pdf`) e **"Imprimir"** (`print_native`).

## 6. Subsistemas Nativos de Acceso Aislado: `native.net` (HTTPS) y `native.files` (Archivos Locales)

### 6.1 Justificación Técnica

Dentro de un Web Worker con Pyodide:

* **Red (`fetch` / `requests` / `urllib`):** Las peticiones originadas en el WebView chocan con restricciones **CORS**, no pueden controlar redirecciones ni bloquear ataques hacia la red local (SSRF), y exponen el origen interno de la app. Canalizar toda salida externa por **`native.net`** en Rust elimina CORS y permite aplicar una frontera criptográfica y de permisos real.

* **Archivos locales:** Un entorno WASM no tiene acceso seguro al sistema de archivos real del usuario. Dar rutas absolutas o permisos globales rompería el modelo de seguridad. Canalizar todo acceso mediante **`native.files`** con el **patrón *Powerbox*** (el usuario otorga acceso a cada archivo o carpeta al seleccionarlo en el diálogo nativo del SO o al arrastrarlo) garantiza usabilidad familiar para usuarios no técnicos y aislamiento estricto.

### 6.2 `native.net` — Acceso Aislado a Recursos Externos (HTTPS)

#### 6.2.1 Motor y Endurecimiento de Red en Rust

* **Cliente HTTP:** `reqwest` compilado con **`rustls-tls`** (evita OpenSSL y simplifica la compilación cruzada en GitHub Actions), pool de conexiones acotado, `CancellationToken` integrado y soporte de proxies estándar del sistema operativo (`HTTPS_PROXY` / configuración del SO cuando corresponda).

* **TLS estricto y solo HTTPS:**

  * Únicamente se permite el esquema `https://` con TLS 1.2 o superior (recomendado TLS 1.3) y validación estándar de certificados raíz del SO (`rustls-platform-verifier` o `webpki-roots`).

  * `http://`, `file://`, `ftp://`, `data://` y cualquier otro esquema quedan bloqueados con `E_UNSUPPORTED_SCHEME`. *(Nota: nunca se permite deshabilitar verificación de certificados TLS).*

* **Defensa anti-SSRF y anti *DNS Rebinding*:**

  * Antes de abrir la conexión TCP, Rust resuelve explícitamente el nombre de dominio y verifica **todas** las IPs devueltas.

  * Se bloquean incondicionalmente rangos privados, loopback, link-local, multicast y metadatos de nube (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `100.64.0.0/10`, `::1`, `fc00::/7`, `fe80::/10`), devolviendo `E_SSRF_BLOCKED`.

  * La IP validada se fija en el resolver del cliente para esa petición, impidiendo ataques de *DNS rebinding* entre verificación y conexión.

* **Control de redirecciones:** Política personalizada (`redirect::Policy::custom`) que permite un máximo de **5 saltos** y **re-valida cada destino** contra: *(a)* esquema `https://`, *(b)* lista blanca `allowed_hosts`, *(c)* filtro anti-SSRF y *(d)* stripping automático de cabeceras sensibles (`Authorization`, `Proxy-Authorization`, `Cookie`) si cambia el origen (`scheme + host + port`). En caso contrario devuelve `E_REDIRECT_BLOCKED`.

#### 6.2.2 Lista Blanca de Hosts, Credenciales Opcionales y Permisos

Los módulos declaran sus necesidades externas en `[permissions.net]`:

* **`allowed_hosts` (lista blanca explícita):** Acepta dominios exactos (`"api.dolarapi.com"`) o subdominios acotados (`"*.servicios-ejemplo.org"`). El comodín global `"*"` queda **prohibido** en el validador del registro.

* **`allowed_methods`:** Por defecto solo `["GET", "HEAD"]`. Los métodos con efectos secundarios (`POST`, `PUT`, `PATCH`, `DELETE`) deben declararse explícitamente y se informan aparte en la pantalla de consentimiento (*"puede enviar datos hacia..."*).

* **Acceso a URLs ingresadas por el usuario (`allow_user_urls = true`, opcional):** Cuando una app necesita consultar feeds RSS o páginas indicadas manualmente por el usuario que no pueden conocerse de antemano:

  * Cada dominio nuevo que no esté en `allowed_hosts` dispara un **diálogo nativo del host**: *"Gestor de Lecturas quiere conectarse por HTTPS a noticias.ejemplo.org. ¿Permitir?"* con opciones **"Solo esta vez"**, **"Recordar para esta app"** (guardado en `permissions.db` y revocable) o **"Rechazar"**.

* **Inyección segura de credenciales (`auth_profiles`, opcional):** Si un módulo consume una API REST que requiere un token o clave privada del usuario, el módulo no solicita ni lee la clave. Declara un `auth_profile` vinculado a un **host exacto** (sin comodines); el usuario carga su clave una sola vez en Ajustes (guardada en `keyring`) y `native.net` la inyecta en Rust (`Authorization: Bearer ...` o cabecera personalizada) únicamente en peticiones hacia ese host exacto.

* **Relación con `native.llm`:** `native.llm` reutiliza internamente la misma infraestructura `reqwest` + `rustls` + anti-SSRF, manteniendo además el catálogo de proveedores de IA y el soporte de streaming SSE.

#### 6.2.3 Límites Operativos, Descargas por Streaming, Caché y Auditoría

* **Límites por defecto (configurables por el host):**

  * `max_request_bytes`: **2 MB** por cuerpo enviado.

  * `max_response_bytes`: **10 MB** para respuestas `json`/`text`/`bytes` devueltas a Pyodide.

  * `max_download_bytes`: **100 MB** para descargas en streaming a disco (`download_temp` / `download_and_save`).

  * `timeout_ms`: **15 000 ms** por defecto (máximo permitido **60 000 ms**).

  * *Rate limiting:* token bucket por `(module_id, profile_id, host)` (ej. 30 peticiones/minuto por defecto; ráfaga máxima configurable) para evitar bucles descontrolados.

* **Cabeceras saneadas:** El host impone `User-Agent: paltaforma/<host_version> (<module_id>)` y bloquea cabeceras *hop-by-hop* o falsificación de `Host` / `Content-Length`. No existe almacén de cookies compartido entre módulos ni con el navegador del sistema.

* **Caché condicional offline opcional:** Si `allow_cache = true`, las respuestas `GET` con cabeceras `ETag`/`Last-Modified` o `Cache-Control` compatibles se almacenan en `profiles/<profile_id>/net_cache/` bajo una cuota máxima (ej. 20 MB por perfil). Sin Internet, `native.net` devuelve `E_OFFLINE` o, si el módulo solicita `prefer_cache_offline`, entrega la copia cacheada indicando `from_cache: true`.

* **Registro de auditoría legible:** El menú *"Permisos → Actividad de red"* de cada aplicación lista los últimos accesos (fecha, método, dominio, código HTTP, bytes transferidos y si provino de caché), sin registrar cuerpos ni cabeceras secretas.

#### 6.2.4 Contrato de Métodos de `native.net`

| Método | Parámetros | Respuesta | Descripción | 
| ----- | ----- | ----- | ----- | 
| `request` | `{ method, url, headers?, query?, body?, response_type: "json" | "text" | "bytes", timeout_ms?, auth_profile?, cache_mode? }` | `{ status, headers, data, from_cache, final_url }` | Ejecuta una petición HTTPS validada. Si `response_type = "bytes"`, utiliza el canal binario IPC. | 
| `download_temp` | `{ url, headers?, allowed_extensions?, max_bytes?, timeout_ms?, auth_profile? }` | `{ file_handle, display_name, content_type, size_bytes }` | Descarga por streaming directo a `temp/handles/` (sin saturar la memoria de Pyodide) y devuelve un *handle* opaco de solo lectura listo para inspeccionar, pasar a un sidecar o procesar. | 
| `download_and_save` | `{ url, suggested_name, allowed_extensions?, timeout_ms?, auth_profile? }` | `{ saved: true, cancelled?, size_bytes? }` | Abre el diálogo nativo *"Guardar como..."* y descarga por streaming validando tamaño, tipo y escritura atómica directa desde Rust. | 
| `check_host` | `{ url }` | `{ allowed, requires_prompt, offline }` | Verifica si el host está permitido por la política actual sin iniciar ninguna conexión. | 

### 6.3 `native.files` — Acceso Aislado a Archivos Locales y Selector Nativo

#### 6.3.1 Patrón *Powerbox*, *Handles* Opacos y Concesiones Persistentes

`native.files` utiliza **`tauri-plugin-dialog`** (diálogos nativos de Windows, macOS y Linux) junto con un registro interno en memoria (`FileHandleStore`) aislado por `(module_id, profile_id)`:

1. **Sin acceso por rutas arbitrarias:** Ningún método acepta rutas absolutas enviadas por Python (`"/Users/..."`, `"C:\\..."`). La única forma de obtener acceso a un archivo del equipo es mediante:

   * El **selector nativo** invocado explícitamente por el usuario (`pick_open`, `pick_save`, `pick_directory`).

   * **Arrastrar y soltar (`Drag & Drop`)** sobre la ventana de la aplicación (Sección 9.7.5).

   * Una **descarga delegada** desde `native.net::download_temp`.

   * El **espacio privado de adjuntos del perfil** (`profiles/<profile_id>/files/`), si el manifiesto declara `private_storage_mb > 0`.

2. **Handles efímeros (`file_handle` / `write_handle`):**

   * Formato opaco no predecible (`"fh_01J9..."`, `"wh_01J9..."`) enlazado estrictamente a `(module_id, profile_id, mode)`.

   * Tienen vigencia temporal (TTL por defecto **30 minutos** renovable en uso activo) y **se revocan automáticamente** cuando la instancia se cierra o suspende.

   * Los `write_handle` son de **un solo commit** (`commit_save`) para impedir que un módulo vuelva a sobreescribir silenciosamente un archivo elegido horas antes.

3. **Concesiones persistentes opcionales de carpeta (`folder_id`):**

   * Solo habilitadas si el manifiesto declara `allow_persistent_folders = true` y el usuario aprueba la carpeta mediante `pick_directory()`.

   * Se registran en `permissions.db` bajo un alias opaco (`folder_id`) y modo explícito (`read_only` o `read_write`). En macOS con sandbox estricto se respaldan con *security-scoped bookmarks* cuando corresponda.

   * El usuario puede ver la lista de carpetas vinculadas y revocarlas en un clic desde *"Permisos"* o *"Mis datos"*.

#### 6.3.2 Diseño del Selector de Archivos (UX y Validación en Doble Capa)

El selector funciona tanto de forma imperativa (`host.files.pick_open()`) como integrado de forma declarativa en los formularios de la aplicación (Sección 10.1):

* **Experiencia para usuarios no técnicos:**

  * Muestra filtros claros (ej. *"Recibos y extractos (PDF, CSV, TXT)"*).

  * Al seleccionar o arrastrar un archivo en un formulario declarativo, la tarjeta del campo muestra únicamente **nombre base, extensión y tamaño legible** (ej. `extracto_nov.csv · 124 KB`) más un botón *"Quitar / Cambiar"*; nunca expone rutas complejas ni entrega el archivo codificado en Base64 dentro del JSON del formulario.

* **Validación en doble capa (UI + Rust):**

  1. **Filtro del diálogo del SO:** Pre-filtra visualmente por `read_extensions` o `write_extensions` del manifiesto.

  2. **Verificación dura en Rust tras elegir:** Como algunos sistemas permiten cambiar el filtro del diálogo a *"Todos los archivos"*, Rust vuelve a verificar antes de emitir el `file_handle`:

     * Que la extensión efectiva esté autorizada en `[permissions.files]`.

     * Que no sea un enlace simbólico apuntando fuera de una carpeta autorizada ni un archivo especial/dispositivo.

     * Que el tamaño no exceda `max_file_size_mb` (por defecto **25 MB** por archivo).

     * **Verificación de *magic bytes* / firma de archivo** para formatos binarios comunes (PDF `%PDF-`, PNG, JPEG, ZIP/XLSX), rechazando incongruencias con `E_FILE_TYPE_NOT_ALLOWED`.

#### 6.3.3 Escritura Atómica, Seguridad de Rutas y Espacio Privado Opcional

* **Escritura segura y atómica:** Todo guardado (`write_text` / `write_bytes` + `commit_save`) se realiza primero en un archivo temporal en el mismo directorio destino (o staging seguro), ejecuta `sync_all()` y finalmente aplica `rename` atómico al destino confirmado por el usuario. Si la escritura falla o se cancela antes de `commit_save`, el archivo previo no queda corrupto ni truncado.

* **Protección de carpetas autorizadas (anti *traversal* / TOCTOU):** Todo acceso relativo (`relative_path`) dentro de un `folder_id` se resuelve idealmente con handles de directorio del SO (`cap-std` o `canonicalize()` + comprobación estricta de prefijo sin componentes `..` ni seguimiento de symlinks externos).

* **Espacio privado opcional del perfil (`profiles/<profile_id>/files/`):** Si una aplicación necesita almacenar adjuntos propios ligados a registros de SQLite (por ejemplo, copias internas de comprobantes PDF o imágenes), puede declarar `private_storage_mb` en `[permissions.files]`. Estos archivos se manipulan únicamente mediante identificadores opacos (`private_file_id`), respetan la cuota del perfil y **se incluyen automáticamente** en `.appbackup` (Sección 9.9).

* **Lectura/escritura por bloques (*chunks*):** Para evitar picos de RAM al procesar archivos de decenas de MB en Pyodide, `read_bytes` y `write_bytes` operan sobre el canal binario IPC (`ArrayBuffer`) con tamaño máximo por chunk (ej. **16 MB** por llamada).

#### 6.3.4 Integración Directa con `native.typst`, `native.net` y Sidecars

Los *handles* opacos actúan como moneda común entre subsistemas nativos en Rust, evitando copiar binarios pesados por JavaScript o Pyodide:

* **Selector → `native.typst` (`print_profile.json`):** `copy_to_profile_asset(file_handle, slot)` valida los *magic bytes* de una imagen PNG/JPEG/SVG y la instala directamente en `profiles/<profile_id>/assets/` para que las plantillas Typst la usen como `/_assets/<slot>`.

* **Selector → Sidecar:** Un módulo puede pasar `{"file_handle": fh}` a `host.plugins.call("ext.pdf_extractor", "extract_text", ...)`. El `CapabilityBroker` verifica permisos y resuelve la ruta real únicamente hacia el proceso sidecar aislado (Sección 7.2).

* **`native.net` → Selector / `native.files`:** Una descarga en `download_temp()` devuelve un `file_handle` efímero que el usuario puede inspeccionar, importar a `native.sqlite` o enviar a un sidecar sin escribir ni un byte en el heap de Pyodide.

#### 6.3.5 Contrato de Métodos de `native.files`

| Método | Parámetros | Respuesta | Descripción | 
| ----- | ----- | ----- | ----- | 
| `pick_open` | `{ multiple?, extensions?, title?, max_bytes? }` | `{ cancelled, files: [{ file_handle, display_name, extension, size_bytes, mime_guess }] }` | Abre selector nativo de lectura y retorna *handles* opacos validados. | 
| `pick_save` | `{ suggested_name, extensions?, title? }` | `{ cancelled, write_handle?, display_name? }` | Abre diálogo *"Guardar como..."* y retorna un `write_handle` de un solo uso. | 
| `pick_directory` | `{ title?, alias?, mode: "read_only" | "read_write", persist? }` | `{ cancelled, folder_id?, display_name? }` | Solo si `allow_persistent_folders = true` (o uso efímero). Autoriza una carpeta elegida por el usuario. | 
| `list_directory` | `{ folder_id, relative_path?, extensions?, max_entries? }` | `{ entries: [{ name, kind, size_bytes, modified_at }], truncated }` | Lista contenido dentro de una carpeta autorizada (límite por defecto 500 entradas). | 
| `open_from_folder` | `{ folder_id, relative_path, mode: "read" | "write" }` | `{ file_handle | write_handle, display_name, size_bytes }` | Abre un archivo concreto dentro de una carpeta autorizada validando anti-*traversal*. | 
| `stat` | `{ file_handle }` | `{ display_name, extension, size_bytes, mime_guess, mode, expires_at }` | Devuelve metadatos seguros (nunca la ruta física). | 
| `read_text` | `{ file_handle, encoding?, max_bytes? }` | `{ text, truncated }` | Lee texto UTF-8 (o encoding indicado) acotado por `max_bytes`. | 
| `read_bytes` | `{ file_handle, offset?, length? }` (canal binario) | `ArrayBuffer` | Lee un bloque binario directo (chunk máximo 16 MB). | 
| `write_text` | `{ write_handle, text, append? }` | `{ written_bytes }` | Escribe texto al archivo temporal asociado al `write_handle`. | 
| `write_bytes` | `{ write_handle, data, offset? }` (canal binario) | `{ written_bytes }` | Escribe bytes binarios al staging del `write_handle`. | 
| `commit_save` | `{ write_handle }` | `{ saved: true, size_bytes }` | Ejecuta `fsync` + `rename` atómico al destino final y consume el `write_handle`. | 
| `copy_to_profile_asset` | `{ file_handle, asset_slot }` | `{ asset_ref, size_bytes }` | Valida imagen y la copia a `profiles/<profile_id>/assets/` para uso en `native.typst`. | 
| `private_put` / `private_get` / `private_delete` | `{ file_handle | private_file_id, ... }` | `{ private_file_id, size_bytes }` / `{ file_handle }` | Opcional (si `private_storage_mb > 0`): gestiona adjuntos internos persistentes dentro de `profiles/<profile_id>/files/`. | 
| `release` | `{ file_handle | write_handle }` | `{ released: true }` | Libera anticipadamente el *handle* y elimina el archivo temporal asociado si aplica. | 

### 6.4 Flujos Combinados de Referencia

```
[Importar archivo local]
  Usuario pulsa "Elegir recibo..." (o arrastra PDF/CSV)
    ──> native.files (valida extensión, tamaño y magic bytes)
    ──> devuelve file_handle opaco ("fh_...")
    ──> Python lee vía host.files.read_text() o delega a sidecar PDF por file_handle
    ──> Usuario confirma datos ──> guarda en native.sqlite (y opcional private_put)

[Consultar API externa HTTPS]
  Python llama host.net.get("https://api.dolarapi.com/v1/dolares/oficial")
    ──> native.net valida HTTPS + whitelist + DNS anti-SSRF + rate limit
    ──> reqwest/rustls ejecuta petición (con caché ETag opcional)
    ──> devuelve JSON tipado ──> Python guarda referencia en native.sqlite / genera PDF Typst

[Descargar recurso remoto y guardarlo]
  Python llama host.net.download_and_save(url, "resumen.csv")
    ──> native.files abre diálogo "Guardar como..." + native.net hace streaming atómico directo en Rust
    ──> el archivo nunca consume memoria del WebView ni de Pyodide

```

## 7. Especificación de Módulos Nativos (Capacidades del Host)

Un **Módulo Nativo** expone capacidades del sistema operativo o cómputo de alto rendimiento que no pueden ejecutarse dentro del *sandbox* WASM de Pyodide. Existen exactamente **dos modalidades soportadas**.

### 7.1 Modalidad A: Módulos Nativos *In-Tree* (Crates de Primera Parte)

Son capacidades centrales compiladas directamente dentro del binario de `paltaforma` (`native.sqlite`, `native.typst`, `native.net`, `native.files`, `native.llm`, `native.crypto`).

#### Interfaz Rust Obligatoria

Todo módulo *in-tree* debe implementar el `trait NativePlugin` y registrarse al inicio en el `CapabilityBroker`:

```
use async_trait::async_trait;
use serde_json::Value;
use std::path::PathBuf;

pub struct CallContext {
    pub request_id: String,
    pub module_id: String,
    pub profile_id: String,
    pub module_version_dir: PathBuf,
    pub profile_data_dir: PathBuf,
    pub granted_scopes: GrantedScopes,
    pub cancellation_token: tokio_util::sync::CancellationToken,
}

#[async_trait]
pub trait NativePlugin: Send + Sync {
    /// Identificador en formato namespace, ej: "native.sqlite", "native.net", "native.files"
    fn id(&self) -> &'static str;

    /// Versión semántica del contrato de API expuesto
    fn api_version(&self) -> &'static str;

    /// Valida el bloque `[permissions.<id>]` del `module.toml` durante la instalación
    fn validate_permission_schema(&self, raw_permissions: &toml::Value) -> Result<Vec<HumanReadablePermission>, PluginError>;

    /// Ejecuta la operación validando estrictamente `ctx.granted_scopes`
    async fn dispatch(
        &self,
        ctx: &CallContext,
        method: &str,
        params: Value,
    ) -> Result<Value, PluginError>;

    /// Limpieza ordenada cuando una instancia de aplicación se cierra/suspende o la app termina
    async fn on_instance_unload(&self, module_id: &str, profile_id: &str) -> Result<(), PluginError>;
}

```

#### Requisitos Obligatorios para Módulos *In-Tree*

1. **No bloqueo del runtime:** Prohibido ejecutar I/O síncrono pesado o cómputo CPU-intensivo (como SQLite, hash/validación de archivos grandes o compilación Typst) en el hilo de `tokio`; debe delegarse a `spawn_blocking`.

2. **Validación en doble etapa:** Validar los permisos declarados al instalar (`validate_permission_schema`) y volver a verificar el permiso efectivo en cada `dispatch` (incluyendo validación cruzada cuando un plugin consume a otro, como `native.typst::render_from_sqlite` sobre `native.sqlite` o `native.net::download_and_save` sobre `native.files`).

3. **Soporte de cancelación:** Operaciones de más de 500 ms deben respetar `ctx.cancellation_token`.

4. **Cero fugas de información:** Los mensajes de error devueltos a Python nunca deben exponer rutas absolutas del sistema de archivos, cabeceras de autorización ni trazas internas de memoria.

5. **Dependencias limpias:** Priorizar crates en Rust puro o TLS nativo/puro (`rustls`) y dependencias C empaquetadas estáticamente (`bundled`) que compilen sin intervención manual en GitHub Actions para Windows, macOS (`x86_64` y `aarch64`) y Linux.

6. **Pruebas automatizadas:** Cobertura obligatoria de tests unitarios para denegación de permisos, aislamiento entre perfiles, cuotas excedidas, anti-SSRF/DNS rebinding (`native.net`), anti-*traversal*/TTL de *handles* (`native.files`) y manejo de cancelación.

### 7.2 Modalidad B: Módulos Nativos *Out-of-Process* (Sidecars)

Se utilizan cuando una capacidad nativa es pesada, opcional (descarga bajo demanda), tiene licencia incompatible con el enlace estático o es mantenida en un repositorio separado (por ejemplo: OCR local, extracción avanzada de PDF existente, conversión de audio/medios).

#### Manifiesto de Sidecar (`native-module.toml`)

Cada sidecar se registra mediante un manifiesto firmado incluido en el índice del host:

```
[plugin]
id = "ext.pdf_extractor"
name = "Extractor Avanzado de PDF"
version = "1.0.0"
api_version = "1.0"
min_host_version = "1.0.0"
license = "Apache-2.0"

[execution]
protocol = "jsonrpc-2.0-ndjson"
startup_timeout_ms = 5000
default_call_timeout_ms = 30000
max_memory_mb = 512
idle_shutdown_sec = 120

[capabilities]
methods = ["extract_text", "extract_tables", "page_count"]
needs_network = false
needs_filesystem_handles = true

[artifacts.x86_64-pc-windows-msvc]
url = "https://releases.ejemplo.org/sidecars/pdf_extractor-1.0.0-win-x64.zip"
binary = "pdf_extractor.exe"
sha256 = "..."
minisign_sig = "..."

[artifacts.aarch64-apple-darwin]
url = "https://releases.ejemplo.org/sidecars/pdf_extractor-1.0.0-mac-arm64.tar.gz"
binary = "pdf_extractor"
sha256 = "..."
minisign_sig = "..."

[artifacts.x86_64-unknown-linux-gnu]
url = "https://releases.ejemplo.org/sidecars/pdf_extractor-1.0.0-linux-x64.tar.gz"
binary = "pdf_extractor"
sha256 = "..."
minisign_sig = "..."

```

#### Protocolo de Comunicación del Sidecar

* **Transporte:** JSON-RPC 2.0 sobre `stdin` (peticiones del host) y `stdout` (respuestas del sidecar) delimitado por salto de línea (**NDJSON**, un objeto JSON compacto UTF-8 por línea).

* **Logs:** Todo diagnóstico del sidecar debe escribirse exclusivamente en `stderr` en formato JSON estructurado (`{"level":"info","msg":"..."}`). Cualquier salida no-JSON en `stdout` provoca la terminación inmediata del proceso por protocolo inválido.

* **Handshake obligatorio:** Al arrancar, el host envía `system.handshake` con `{ "host_version": "1.5.0", "protocol": "1.0" }`. El sidecar debe responder en menos de `startup_timeout_ms` con `{ "plugin_id": "...", "api_version": "1.0", "methods": [...] }`.

* **Cancelación y Apagado:** El host puede enviar la notificación `system.cancel` con `{ "id": "<request_id>" }` y la petición `system.shutdown` antes de enviar `SIGTERM`/terminación forzada.

#### Requisitos Obligatorios para Sidecars

1. **Binario autocontenido:** Sin dependencias dinámicas externas que el usuario deba instalar (vincular estáticamente el runtime cuando sea posible).

2. **Entorno sanitizado:** El host ejecuta el sidecar con entorno limpio (`env_clear`), pasando únicamente las variables mínimas necesarias del SO. El sidecar no debe asumir rutas ni leer credenciales del usuario.

3. **Acceso a archivos solo por delegación (`file_handle`):** Cuando Python invoca un sidecar pasando un `file_handle` de `native.files`, el `CapabilityBroker` valida el permiso, resuelve el *handle* y entrega al sidecar únicamente la ruta temporal o de solo lectura explícita dentro de los parámetros JSON-RPC (sin exponer la ruta de regreso a Python).

4. **Control de ciclo de vida:** Debe tolerar cierres tras inactividad (`idle_shutdown_sec`) y ser reiniciable sin perder estado crítico.

5. **Firma criptográfica obligatoria:**

   * Firma `minisign` verificada por el host antes de ejecutar el binario por primera vez (y verificada por SHA-256 en ejecuciones posteriores).

   * Firma de código nativa (Authenticode en Windows; Developer ID + notarización en macOS) para evitar alertas de SmartScreen y Gatekeeper.

## 8. Especificación de Módulos Python (Paquetes de Lógica)

Un **Módulo Python** es la unidad de código autocontenida que implementa la lógica de negocio, migraciones SQLite, consumo de APIs HTTPS declaradas, manejo de archivos por selector, plantillas Typst opcionales, reglas de enlace `paltaforma://` y contrato de UI. Corre sobre Pyodide y consume capacidades del host mediante `host_sdk`.

### 8.1 Estructura del Paquete (`.zip`)

Un paquete instalable `<module_id>-<version>.zip` debe contener en su raíz:

```
org.ejemplo.gestor-gastos-1.0.0.zip
├── module.toml              # Manifiesto obligatorio
├── main.py                  # Punto de entrada declarado en `entry`
├── migrations/              # Opcional: scripts SQL numerados (001_init.sql, 002_idx.sql)
│   └── 001_init.sql
├── templates/               # Opcional: plantillas Typst propias (*.typ)
│   └── detalle_gastos.typ
├── assets/                  # Opcional: ícono SVG/PNG y recursos estáticos para UI/informes
│   └── icon.svg
├── ui/                      # Opcional: solo si ui.mode = "sandboxed_iframe"
│   └── index.html
└── src/                     # Opcional: submódulos Python adicionales
    └── logic.py

```

### 8.2 Manifiesto `module.toml` (Esquema Completo)

```
[module]
id = "org.ejemplo.gestor-gastos"          # Obligatorio. Formato reverse-domain ASCII [a-z0-9.-]
slug = "gestor-gastos"                    # Opcional (recomendado). Alias corto [a-z0-9-] para `paltaforma://gestor-gastos?...`
name = "Gestor de Gastos"                 # Obligatorio. Nombre visible en el menú lanzador
summary = "Clasifica recibos, consulta cotizaciones e imprime informes PDF."
category = "Finanzas personales"          # Opcional. Agrupación en el menú lanzador
keywords = ["recibos", "presupuesto", "pdf"] # Opcional. Facilita búsqueda en el lanzador
version = "1.0.0"                         # Obligatorio. SemVer estricto
author = "Equipo Ejemplo"
license = "MIT"
min_host_version = "1.5.0"                # Obligatorio. Compatibilidad mínima con paltaforma
entry = "main.py"                         # Obligatorio. Archivo Python principal
icon = "assets/icon.svg"                  # Opcional. SVG sanitizado o PNG <= 128 KB
supports_profiles = true                  # Permite crear múltiples espacios/perfiles independientes
preferred_surface = "tab"                 # "tab" | "window" (preferencia inicial, modificable por el usuario)

[runtime]
python_api = "3.12"                       # Versión de CPython esperada en Pyodide
# Dependencias permitidas: solo wheels `py3-none-any` o paquetes del catálogo Pyodide fijado
dependencies = [
    "pydantic>=2.7,<3.0",
    "python-dateutil>=2.9"
]

[typst]
platform_core_version = "1.0"             # Versión requerida de @platform/core
default_paper = "auto"                    # "auto" | "a4" | "us-letter" | "ticket-80mm"
# Paquetes Typst opcionales que el host pre-descargará y verificará para uso offline
packages = []                             # Ej: ["@preview/cetz:0.3.2"]

[ui]
mode = "declarative"                      # "declarative" | "sandboxed_iframe"
entrypoint = "ui/index.html"              # Requerido únicamente si mode = "sandboxed_iframe"

[deep_links]
enabled = true                            # Permite abrir esta app desde URLs `paltaforma://...`
allowed_views = ["registrar", "historial"]
allow_profile_param = true                # Permite `?profile=<id>` (solo perfiles existentes o fallback con aviso)

[deep_links.actions.prellenar_gasto]
require_confirmation = false              # Solo pre-llena un formulario; no escribe en SQLite
description = "Pre-cargar un nuevo gasto en el formulario para revisarlo antes de guardar."
params = { concepto = "string:120", monto = "number", categoria = "string:40", moneda = "string:3" }

[deep_links.actions.filtrar_historial]
require_confirmation = false
description = "Abrir el historial filtrado por período o texto."
params = { periodo = "string:7", q = "string:80" }

[permissions.sqlite.principal]
mode = "read_write"                       # "read_only" | "read_write"
max_size_mb = 200                         # Rango permitido: 1..2048 MB
description = "Almacena tus gastos y categorías de forma local."

[permissions.typst]
enabled = true
allow_custom_templates = true             # Permite compilar archivos dentro de templates/
allow_sqlite_direct = ["principal"]       # Bases permitidas en render_from_sqlite (solo lectura)
allowed_standards = ["1.7", "a-2b", "ua-1"]
description = "Genera informes y comprobantes en PDF listos para imprimir."

[permissions.net]
allowed_hosts = ["api.dolarapi.com"]      # Dominios HTTPS exactos o *.subdominio; prohibido "*"
allowed_methods = ["GET"]                 # Métodos permitidos ("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE")
allow_user_urls = false                   # Si true, pide confirmación explícita al contactar dominios nuevos
allow_cache = true                        # Permite caché condicional ETag/Last-Modified en net_cache/
max_response_mb = 5                       # Tope <= 10 MB para respuestas en memoria
max_download_mb = 50                      # Tope <= 100 MB para streaming a disco
description = "Consulta cotizaciones actualizadas de monedas por conexión segura (HTTPS)."

# Opcional: si la app requiere una API Key propia del usuario para un host exacto
# [permissions.net.auth_profiles.servicio_pro]
# host = "api.servicio.com"
# header = "Authorization"
# scheme = "Bearer"
# label = "Clave de Servicio Pro"

[permissions.files]
read_extensions = [".csv", ".txt", ".pdf", ".png", ".jpg"]
write_extensions = [".csv", ".md", ".pdf"]
max_file_size_mb = 25                     # Límite individual verificado en Rust
allow_persistent_folders = false          # true si necesita recordar una carpeta elegida con pick_directory()
private_storage_mb = 50                   # Opcional: adjuntos internos persistentes en profiles/<id>/files/
description = "Permite elegir recibos/extractos para importar, cargar un logo y guardar reportes."

[permissions.llm]
enabled = true
purpose = "Extraer fecha, monto y categoría de recibos de texto."

[permissions.native_plugins]
# Declaración explícita si requiere un sidecar opcional
"ext.pdf_extractor" = { version = "^1.0", methods = ["extract_text"] }

```

### 8.3 Requisitos Técnicos Obligatorios para Módulos Python

1. **Compatibilidad WASM / Pyodide:**

   * Todo el código debe ser Python puro o depender exclusivamente de paquetes disponibles en el lockfile de Pyodide del host o *wheels* universales `py3-none-any`.

   * Prohibido usar `subprocess`, `multiprocessing`, `ctypes`, `socket`, acceso directo a rutas fuera del directorio temporal de trabajo del Worker o librerías HTTP directas (`requests`, `httpx`, `urllib.request`, `pyfetch`) en lugar de `host.net`.

2. **Programación Asíncrona:**

   * Todas las acciones exportadas (`init`, `get_ui_schema`, `run_action`, `on_launch_params`, `on_open_file`, `on_unload`) deben ser funciones `async def`.

   * Las operaciones CPU-intensivas en bucles largos deben ceder control periódicamente (`await asyncio.sleep(0)`) para permitir que el Worker procese eventos de cancelación o reporte progreso a la UI.

3. **Migraciones de Esquema Idempotentes:**

   * Todo módulo que use `native.sqlite` debe versionar su esquema mediante `host.sqlite(...).migrate(...)` durante `init()`. Prohibido asumir que una tabla ya existe sin ejecutar migraciones, y prohibido realizar cambios destructivos de esquema sin respaldo previo automático.

4. **Plantillas Typst Offline y Deterministas:**

   * Si el módulo incluye archivos en `templates/`, deben utilizar únicamente fuentes embebidas o declaradas en el catálogo del host, paquetes listados en `[typst].packages` y rutas relativas/virtuales (`/_ctx/data.json`, `/_ctx/meta.json`, `/_assets/...`).

   * Prohibido depender de librerías PDF externas en Python (`weasyprint`, `reportlab`, etc.) cuando el objetivo sea generar informes o impresos estándar.

5. **Validación de Enlaces Externos, Respuestas HTTPS y Archivos:**

   * `on_launch_params()`, los datos provenientes de `host.net` y el contenido leído mediante `host.files` deben tratarse siempre como **entradas no confiables**. Ninguno debe disparar escrituras destructivas ni concatenarse en sentencias SQL sin parámetros enlazados.

6. **Respeto a Límites de Paquete y Memoria:**

   * Tamaño máximo del `.zip` del módulo: **10 MB** (sin incluir dependencias de `wheels_cache` ni paquetes de `runtime/typst/packages/`).

   * Uso de memoria del Worker acotado (objetivo operativo < 256 MB para mantener fluidez en equipos de gama media). Para archivos grandes, usar lectura por bloques o delegación directa a Rust/sidecars por `file_handle`.

7. **Independencia de Secretos:**

   * Ningún módulo puede solicitar al usuario contraseñas o API Keys en sus formularios propios ni almacenar secretos en texto plano en SQLite. Debe usar las capacidades provistas por el host (`host.llm` o `[permissions.net.auth_profiles]`).

8. **Internacionalización y Mensajes Claros:**

   * Los errores capturados y presentados al usuario (incluyendo `E_OFFLINE`, `E_HOST_NOT_ALLOWED`, `E_FILE_TYPE_NOT_ALLOWED`) deben traducirse a mensajes accionables sin jerga de trazas (*stack traces* ocultos bajo un desplegable "Detalles técnicos").

### 8.4 Contrato del Punto de Entrada (`main.py`) y `host_sdk`

El host inyecta el paquete `host` antes de importar `main.py`. El módulo debe exponer una interfaz estándar:

```
import host
from pydantic import BaseModel, Field

class NuevoGastoInput(BaseModel):
    concepto: str = Field(title="Concepto", min_length=1, max_length=120)
    monto: float = Field(title="Monto", gt=0)
    categoria: str = Field(title="Categoría", default="General")

class ImportarCsvInput(BaseModel):
    archivo: dict = Field(
        title="Archivo CSV de extracto",
        json_schema_extra={
            "x-ui": "file-picker",
            "x-accept": [".csv", ".txt"],
        },
    )

async def init() -> None:
    """Se ejecuta al abrir la instancia. Ideal para migraciones SQLite."""
    db = host.sqlite("principal")
    await db.migrate(
        target_version=1,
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
            }
        ],
    )

async def get_ui_schema() -> dict:
    """Devuelve la definición declarativa de vistas y acciones."""
    return {
        "views": [
            {
                "id": "registrar",
                "title": "Registrar Gasto",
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
                    {"id": "ver_cotizacion", "label": "Cotización USD", "action": "consultar_usd"},
                    {"id": "emitir_informe", "label": "Informe PDF", "action": "generar_informe_pdf"},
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
        handle = payload["archivo"]["handle"]
        try:
            content = await host.files.read_text(handle, max_bytes=5_000_000)
            lineas = max(0, len(content["text"].splitlines()) - 1)
            return {
                "type": "notification",
                "level": "info",
                "message": f"Archivo leído correctamente ({lineas} filas detectadas).",
            }
        finally:
            await host.files.release(handle)

    if action == "consultar_usd":
        resp = await host.net.get(
            "https://api.dolarapi.com/v1/dolares/oficial",
            response_type="json",
            cache_mode="prefer_cache_offline",
        )
        aviso_cache = " (último dato guardado offline)" if resp.get("from_cache") else ""
        return {
            "type": "notification",
            "level": "info",
            "message": f"USD Oficial venta: {resp['data']['venta']}{aviso_cache}",
        }

    if action == "listar_gastos":
        page = max(1, int(payload.get("page", 1)))
        limit = 50
        offset = (page - 1) * limit
        result = await db.query(
            "SELECT id, fecha, concepto, monto, categoria FROM gastos ORDER BY id DESC LIMIT ?1 OFFSET ?2",
            [limit, offset],
        )
        return {
            "type": "table",
            "columns": result["columns"],
            "rows": result["rows"],
            "has_more": result["truncated"],
        }

    if action == "generar_informe_pdf":
        periodo = payload.get("periodo", "2026-12")
        return {
            "type": "document_preview",
            "template": "templates/detalle_gastos.typ",
            "suggested_name": f"gastos-{periodo}.pdf",
            "queries": [
                {
                    "key": "gastos",
                    "db": "principal",
                    "sql": "SELECT fecha, concepto, categoria, monto FROM gastos WHERE strftime('%Y-%m', fecha) = ?1 ORDER BY fecha ASC",
                    "args": [periodo],
                }
            ],
            "extra_data": {
                "periodo": periodo,
                "moneda": await host.app.settings_get("moneda", "USD"),
            },
            "options": {"title": f"Detalle de Gastos {periodo}"},
        }

    raise ValueError(f"Acción desconocida: {action}")

async def on_launch_params(target: dict) -> dict | None:
    """Opcional: recibe apertura desde menú lanzador, acceso directo o URL `paltaforma://`.
    `target` = {"source": "url"|"shortcut"|"launcher", "view": str|None, "action": str|None, "params": dict}
    """
    action = target.get("action")
    params = target.get("params", {})

    if action == "prellenar_gasto":
        return {
            "type": "navigate",
            "view": "registrar",
            "prefill": {
                "concepto": params.get("concepto", ""),
                "monto": params.get("monto"),
                "categoria": params.get("categoria", "General"),
            },
            "notice": "Datos cargados desde un enlace externo. Revisalos antes de guardar.",
        }

    if action == "filtrar_historial" or target.get("view") == "historial":
        return {
            "type": "navigate",
            "view": "historial",
            "filters": {k: v for k, v in params.items() if k in ("periodo", "q")},
        }

    return None

async def get_settings_schema() -> dict | None:
    """Opcional: esquema JSON de preferencias propias de esta aplicación (por perfil)."""
    return None

async def on_settings_changed(settings: dict) -> None:
    """Opcional: se invoca cuando el usuario guarda ajustes propios de la app."""
    pass

async def on_open_file(file_handle: str, extension: str) -> dict | None:
    """Opcional: se invoca si la aplicación recibe un archivo arrastrado o abierto desde el SO."""
    return None

async def on_unload() -> None:
    """Opcional: limpieza ligera antes de suspender o destruir el Worker."""
    pass

```

**Superficie de API de `host_sdk`:**

* `host.sqlite(alias)`: `.open()`, `.query()`, `.execute()`, `.transaction()`, `.migrate()`, `.backup()`, `.export_file()`.

* `host.reports` (`native.typst`): `.list_templates()`, `.preview(template, data, options=None)`, `.from_sqlite(template, queries, extra_data=None, output="preview", options=None)`, `.export_pdf(template, data, suggested_name, options=None)`, `.print(template, data, options=None)`.

* `host.net`: `.get(url, ...)`, `.post(url, ...)`, `.request(method, url, ...)`, `.download_temp(url, ...)`, `.download_and_save(url, suggested_name, ...)`, `.check_host(url)`.

* `host.files`: `.pick_open(extensions=None, multiple=False)`, `.pick_save(suggested_name, extensions=None)`, `.pick_directory(alias=None, mode="read_only", persist=False)`, `.list_directory(folder_id, relative_path="")`, `.open_from_folder(folder_id, relative_path, mode="read")`, `.stat(handle)`, `.read_text(handle, encoding="utf-8", max_bytes=None)`, `.read_bytes(handle, offset=0, length=None)`, `.write_text(write_handle, text)`, `.write_bytes(write_handle, data)`, `.commit_save(write_handle)`, `.copy_to_profile_asset(handle, asset_slot)`, `.private_put(...)`, `.private_get(...)`, `.private_delete(...)`, `.release(handle)`.

* `host.llm`: `.is_configured()`, `.complete(messages, model_tier="fast"|"smart", json_schema=None)`, `.stream(...)`.

* `host.plugins.call(plugin_id, method, params)`: Invocación a sidecars declarados en `[permissions.native_plugins]` (permite delegar `file_handle` opacos sin leerlos en Python).

* `host.ui`: `.progress(fraction, message)`, `.notify(level, message)`.

* `host.app`: `.profile_name()`, `.settings_get(key, default)`, `.settings_set(key, value)`, `.ui_state_get(key)`, `.ui_state_set(key, value)`, `.build_launch_url(view=None, action=None, params=None)`.

### 8.5 Ciclo de Vida Técnico del Módulo

1. **Descarga y Verificación:** El host descarga el `.zip` desde `registry.json` (o lee un paquete local), valida el SHA-256 y parsea `module.toml`.

2. **Validación de Dependencias y Permisos:** Verifica compatibilidad con `min_host_version`, `@platform/core`, unicidad de `slug`, reglas de `[deep_links]`, lista blanca de `[permissions.net]` (sin `"*"`), extensión/tamaños de `[permissions.files]`, dependencias contra el índice Pyodide y paquetes Typst permitidos, y muestra el diálogo de consentimiento al usuario.

3. **Instalación:** Extrae el código en `modules/<module_id>/versions/<version>/`, registra el `slug` y permisos aprobados en `permissions.db`, pre-descarga los *wheels* en `wheels_cache/`, pre-cachea los paquetes de `[typst].packages` en `runtime/typst/packages/` y, si aplica, descarga los sidecars requeridos.

4. **Arranque (`launch`):** Crea un Dedicated Web Worker para la pareja `(module_id, profile_id)`, carga Pyodide desde almacenamiento local, monta los *wheels* en caché, inyecta `host_sdk`, ejecuta `await init()` y, si fue abierto desde un enlace o acceso directo con argumentos, despacha `await on_launch_params(...)`.

5. **Ejecución Activa:** El shell UI solicita `get_ui_schema()`, renderiza controles (incluido el selector de archivos nativo), despacha interacciones a `run_action()` y abre el modal uniforme de Typst ante respuestas `document_preview`.

6. **Cierre o Suspensión (`unload`):** Al cerrar o suspender la instancia de aplicación, el host llama a `on_unload()` (timeout 2 s), libera *handles* temporales abiertos y cierra conexiones SQLite activas de esa instancia (`on_instance_unload`), y termina el Web Worker (`worker.terminate()`), liberando el 100% de la RAM de Pyodide.

## 9. Especificación de Aplicaciones Individuales (Corriendo dentro de `paltaforma`)

Mientras que un **Módulo Python** (Sección 8) define el paquete técnico distribuible (`.zip` + `module.toml`), una **Aplicación Individual** especifica cómo una herramienta concreta vive, se lanza, se presenta, se aísla y se utiliza día a día **dentro del entorno compartido** —como si fuese una app de escritorio propia, pero sin empaquetar ni duplicar el host, Pyodide ni Typst.

### 9.1 Identidad y Máquina de Estados de una Aplicación Individual

Cada aplicación instalada queda identificada dentro de `paltaforma` por la tupla `(module_id, profile_id)` y transita por un ciclo de vida explícito gestionado por el shell:

```
 [no_instalada] ──(instalar + aceptar permisos)──> [instalada / cerrada]
                                                          │
                                       (lanzar desde menú / URL paltaforma://)
                                                          ▼
      ┌──(inactividad > timeout)── [suspendida] <─── [iniciando]
      │                                │                  │ (init OK)
  (reactivar)                      (reactivar)            ▼
      └───────────────────────────────────────────> [activa] <──┐
                                                      │   │     │
                                   (fallo / hang) ────┘   └─────┘ (run_action / on_launch_params)
                                        │
                                        ▼
                                [en_recuperacion] ──(reintentar / rollback / exportar)
                                        │
                                     (cerrar)
                                        ▼
                              [instalada / cerrada] ──(desinstalar)──> [eliminada]

```

* **Regla de instancia única por perfil:** Para evitar corrupción o bloqueos de estado entre dos runtimes operando sobre la misma base y caché en memoria, solo puede existir **un Web Worker activo por pareja `(module_id, profile_id)`**. Si el usuario vuelve a abrir la misma aplicación y perfil desde el menú lanzador, un acceso directo o una URL `paltaforma://`, el entorno enfoca la pestaña o ventana ya abierta y (si corresponde) envía los nuevos parámetros a `on_launch_params()`.

* **Concurrencia real entre perfiles:** Dos perfiles distintos de la misma aplicación (ej. `default` y `consultoria`) sí pueden abrirse simultáneamente, cada uno en su propio Worker, con sus propias bases SQLite, caché de red, adjuntos privados, `print_profile.json` y archivos de configuración aislados.

### 9.2 Anatomía Visual dentro de `paltaforma` (Marco del Host vs. Espacio de la App)

El shell de `paltaforma` envuelve cada aplicación abierta con un marco uniforme y mínimo (**chrome**) para que el usuario no técnico siempre reconozca dónde están los controles seguros, mientras la aplicación controla por completo su área de contenido:

```
+-------------------------------------------------------------------------+
| [Apps]  [Icono] Gestor de Gastos  | Perfil: [Personal v] | [Ventana]    |  <- Chrome del Host
|         Local OK · Red: 1 dominio · IA lista  | [Mis datos] [Ajustes]   |     (siempre consistente)
+-------------------------------------------------------------------------+
|  (Pestañas internas de la app:  [Registrar Gasto]  [Importar] [Historial]|
+-------------------------------------------------------------------------+
|                                                                         |
|              ESPACIO DE LA APLICACIÓN (UI Declarativa o Iframe)         |
|              - Formularios, selector de archivos, tablas, "Informe PDF" |
|              - Controlado íntegramente por el módulo Python             |
|                                                                         |
+-------------------------------------------------------------------------+
|  [Barra de progreso / "Descargando..." / "Generando PDF..."  [Cancelar]]|  <- Solo visible en tareas
+-------------------------------------------------------------------------+

```

**Controles obligatorios del marco del host por aplicación:**

1. **Botón `[Apps]` / Menú Lanzador:** Abre el menú lanzador o paleta rápida (`Ctrl+K` / `Cmd+K`) para iniciar o cambiar entre aplicaciones sin cerrar el trabajo actual.

2. **Selector de Perfil (si `supports_profiles = true`):** Muestra el espacio activo y permite alternar o crear uno nuevo.

3. **Ubicación de Ventana (`Pestaña` / `Separar en ventana`):** Según `preferred_surface` (y preferencia del usuario), la app puede abrirse como pestaña dentro de la ventana principal o desacoplarse en una ventana secundaria del mismo proceso Tauri.

4. **Indicador de Estado y Privacidad:** Muestra con íconos simples si la app trabaja solo local, a cuántos dominios HTTPS tiene acceso (con enlace rápido a auditoría de red y revocación), qué carpetas persistentes tiene autorizadas, si tiene proveedor de IA configurado, si está sin conexión o si alguna cuota de almacenamiento se acerca al límite.

5. **Menú "Mis datos":** Acceso directo garantizado por el host a respaldos (`.appbackup`), restauración, gestión de carpetas autorizadas y exportación abierta (incluyendo informes/listados rápidos vía `@platform/table`), aunque el código Python de la app no incluya esas pantallas.

6. **Ajustes de la App vs. Impresión vs. Globales:** Acceso directo a las preferencias propias del perfil (`app_settings.json`), **preferencias de impresión y membrete (`print_profile.json`, incluyendo selector nativo para cargar logo)**, permisos concedidos (`native.net`, `native.files`, `paltaforma://`) y enlace a la configuración global de `paltaforma` (ej. API Keys).

7. **Progreso y Cancelación:** Barra persistente enlazada a `host.ui.progress()` y al `CancellationToken` del host durante acciones prolongadas (incluyendo descargas HTTPS, lectura de archivos grandes y compilación de informes extensos).

### 9.3 Perfiles / Espacios de Trabajo Aislados (`profile_id`)

Cuando una aplicación declara `supports_profiles = true`, el usuario puede gestionar múltiples espacios completamente independientes sin duplicar código ni instalaciones:

* **Perfil por defecto:** Todo módulo instalado crea automáticamente el perfil `"default"` (mostrado en UI como *"Principal"*).

* **Identidad de impresión propia:** Cada perfil posee su propio `print_profile.json` y carpeta `assets/` (por ejemplo, el perfil *"Personal"* imprime encabezados simples en A4, mientras que *"Consultoría"* incluye logotipo, razón social y pie de página fiscal en sus PDF).

* **Operaciones desde la UI del host (sin tecnicismos):**

  * **Crear nuevo perfil** (nombre libre y color/etiqueta opcional; genera un `profile_id` slug único `[a-z0-9-]`).

  * **Renombrar perfil** (cambia solo la etiqueta visible en `permissions.db`, nunca mueve directorios).

  * **Duplicar perfil** (clona bases SQLite via backup online + `files/` + `app_settings.json` + `print_profile.json` + `assets/` + `ui_state.json`; no clona concesiones sensibles de carpetas externas salvo que el usuario lo confirme).

  * **Eliminar perfil** (ofrece generar `.appbackup` antes de borrar definitivamente el subdirectorio `profiles/<profile_id>/`).

* **Aislamiento garantizado:** El `CapabilityBroker` valida el `profile_id` en cada llamada; un Worker o una compilación Typst no puede leer ni consultar archivos SQLite, adjuntos privados, caché HTTP, *handles* de selector, respaldos, logos ni `app_settings.json` de otro perfil ni de otra aplicación distinta.

### 9.4 Gestión de Memoria, Suspensión por Inactividad y Cierre

Como un usuario puede tener varias aplicaciones abiertas dentro de `paltaforma` al mismo tiempo, el host aplica una política de gestión de recursos transparente:

* **Límite de Workers calientes (*warm workers*):** Por defecto el host mantiene hasta **3 instancias activas simultáneas** en memoria (configurable en Ajustes globales).

* **Suspensión automática por inactividad:** Si una pestaña/ventana en segundo plano no recibe interacción ni ejecuta tareas durante el tiempo configurado (por defecto **15 minutos**), el host:

  1. Invoca `await on_unload()` (timeout 2 s).

  2. Guarda `ui_state.json` (pestaña activa, scroll, filtros básicos) en disco.

  3. Libera *handles* efímeros abiertos (`native.files`) y cierra las conexiones SQLite de esa instancia.

  4. Termina el Web Worker para liberar la memoria de Pyodide y marca la instancia como `suspendida`.

* **Reactivación transparente:** Al volver a hacer clic en la aplicación suspendida (o al recibir un `paltaforma://`), el host recrea el Worker, re-ejecuta `init()` y restaura `ui_state.json` para que el usuario retome exactamente donde quedó (los *handles* efímeros de archivos no sobreviven a la suspensión; si un campo tenía un archivo sin procesar, la UI indica con claridad que debe seleccionarse de nuevo).

* **Protección de tareas en curso:** Una aplicación con una acción activa (ej. importando un CSV, descargando un archivo por HTTPS, esperando respuesta de `host.llm` o generando un informe Typst) **nunca se suspende** automáticamente hasta que la acción termine o el usuario la cancele.

* **Cierre del entorno:** Al cerrar `paltaforma`, si alguna aplicación tiene una tarea en curso, el host muestra un diálogo simple (*"Hay 1 tarea en curso en Gestor de Gastos. ¿Esperar o cerrar ahora?"*) y notifica cancelación ordenada antes de salir, limpiando `temp/handles/`.

### 9.5 Configuración Propia, Primer Uso (*Onboarding*) y Modo Degradado

1. **Separación de Configuraciones:**

   * *Configuración global (propiedad de `paltaforma`):* tema visual, idioma, API Keys de IA, tamaño de papel predeterminado, límites de RAM/Workers, comportamiento de la bandeja del sistema, política global de enlaces `paltaforma://`, preferencias de proxy del sistema y carpeta de respaldos por defecto.

   * *Configuración de la aplicación (propiedad del perfil):* opciones funcionales concretas (ej. moneda predeterminada, límite mensual, categorías iniciales) expuestas vía `get_settings_schema()` y guardadas en `app_settings.json` mediante `host.app.settings_get/set()`.

   * *Configuración de impresión (propiedad del perfil):* nombre emisor/membrete, datos de contacto, logo en `assets/` (elegido vía selector nativo), pie de página y tamaño de papel específico en `print_profile.json` (gestionados desde la UI nativa del host para todas las apps).

2. **Estado Inicial Útil (*Empty State / Onboarding*):** Al abrir una aplicación por primera vez (base vacía), esta no debe mostrar pantallas en blanco ni errores. Debe explicar brevemente qué hace y ofrecer una acción evidente (ej. *"Agregar tu primer registro"* o *"Cargar datos de ejemplo"*).

3. **Transparencia y Degradación Elegante sin IA / sin Internet:**

   * Si la aplicación usa `host.llm` o `host.net` y no hay conexión o el usuario aún no cargó su API Key, la aplicación **debe abrir normalmente** y mantener operativas todas las funciones locales (lectura, creación manual, importación vía selector de archivos, búsqueda en SQLite, **generación e impresión de PDF con Typst** y exportación).

   * En las acciones que requieran IA o red externa, el host/app muestra un aviso claro (o dato cacheado etiquetado si `cache_mode` lo permite) con botón directo *"Configurar clave de IA"* o *"Reintentar cuando vuelva Internet"*.

### 9.6 Menú Lanzador de Aplicaciones

`paltaforma` incorpora un **Menú Lanzador** diseñado como punto de entrada principal para usuarios sin conocimientos técnicos, disponible en tres formatos sincronizados:

```
+-------------------------------------------------------------------------+
|  paltaforma   [ Buscar aplicaciones, vistas o acciones...  (Ctrl+K) ]   |
+-------------------------------------------------------------------------+
|  [En ejecución (2)]   [Fijadas]   [Todas]   [Catálogo / Instalar nuevas]|
+-------------------------------------------------------------------------+
|  FIJADAS Y RECIENTES                                                    |
|  +------------------------+  +------------------------+                 |
|  | [Icono] Gestor Gastos  |  | [Icono] Actas Reunión  |                 |
|  | Finanzas · Activa      |  | Oficina · Cerrada      |                 |
|  | [Abrir] [Perfil: v] [:]|  | [Abrir] [Perfil: v] [:]|                 |
|  +------------------------+  +------------------------+                 |
|                                                                         |
|  POR CATEGORÍA                                                          |
|  · Finanzas personales    · Oficina y documentos    · Automatización    |
+-------------------------------------------------------------------------+

```

1. **Vista Inicio / Lanzador (en la ventana principal):**

   * **Cuadrícula visual clara:** Tarjetas con ícono, nombre, resumen de una línea y badge de estado (`Activa`, `Suspendida`, `Actualización disponible`).

   * **Búsqueda instantánea:** Filtra en tiempo real por `name`, `summary`, `category`, `keywords` y nombres de perfil guardados.

   * **Secciones automáticas:** *Abiertas ahora*, *Fijadas (favoritas)*, *Recientes* y *Agrupadas por categoría* (persistidas en `permissions.db`).

   * **Lanzamiento directo por perfil:** Si una app tiene varios perfiles, el desplegable rápido de la tarjeta permite abrir directamente el perfil deseado (`Personal`, `Consultoría`, etc.) o cambiar entre ventana y pestaña.

   * **Menú contextual por tarjeta (`⋮`):** *Abrir en ventana separada*, *Fijar al inicio*, *Crear acceso directo en el Escritorio*, *Copiar enlace `paltaforma://`*, *Mis datos / Respaldar*, *Permisos (red, archivos, enlaces)* y *Desinstalar*.

   * **Pestaña "Catálogo":** Permite descubrir e instalar nuevas aplicaciones desde `registry.json` o instalar un archivo `.zip` local elegido con el selector nativo de archivos.

2. **Paleta Rápida de Comandos (`Ctrl+K` / `Cmd+K`):**

   * Accesible desde cualquier aplicación abierta sin abandonar la vista actual. Permite saltar a otra aplicación/perfil, abrir el lanzador o ejecutar accesos rápidos del host (*"Ajustes de IA"*, *"Mis respaldos"*, *"Permisos de red"*).

3. **Menú de Bandeja del Sistema (*System Tray*, opcional en Ajustes):**

   * Icono de `paltaforma` en la barra de tareas / *menu bar* con accesos directos a las aplicaciones **Fijadas**, botón *"Abrir menú lanzador"* y *"Salir"*. Permite lanzar aplicaciones en un clic incluso con la ventana principal minimizada o cerrada.

### 9.7 Lanzamiento desde URLs Web (`paltaforma://`), Accesos Directos y Drag & Drop

`paltaforma` registra el esquema personalizado **`paltaforma://`** en el sistema operativo para permitir que sitios web, intranets, correos electrónicos, documentos PDF (generados con Typst) o accesos directos abran una aplicación específica con parámetros opcionales.

#### 9.7.1 Gramática de URL Soportada

Los navegadores y parsers RFC 3986 convierten en minúsculas la porción `<app>` (que ocupa el lugar de `authority/host`) y suelen añadir `/` antes de `?`. Por ello, el enrutador de `paltaforma` acepta dos formas normalizadas:

* **Forma corta (recomendada para uso web):**

  ```
  paltaforma://<slug_o_module_id>[/<view>]?[param1=valor1¶m2=valor2]
  
  ```

* **Forma explícita:**

  ```
  paltaforma://app/<slug_o_module_id>[/<view>]?[param1=valor1¶m2=valor2]
  
  ```

* **Abrir el menú lanzador:**

  ```
  paltaforma://
  paltaforma://launcher
  
  ```

**Parámetros reservados por el host (gestionados antes de pasar al módulo):**

* `profile=<profile_id>`: selecciona el perfil destino (ej. `default`, `consultoria`). Solo se acepta si `allow_profile_param = true` en `[deep_links]`.

* `view=<view_id>`: vista destino (debe estar en `allowed_views`). Equivale a `/<view>` en la ruta.

* `action=<action_id>`: acción declarada en `[deep_links.actions.<action_id>]`.

* `surface=tab|window`: sugerencia opcional de superficie (el usuario puede anularla).

El resto de los parámetros `clave=valor` (codificados con *percent-encoding* UTF-8) se filtran estrictamente contra la lista blanca `params` de la acción declarada y se entregan a `on_launch_params()`.

**Ejemplos concretos:**

```
paltaforma://gestor-gastos
paltaforma://gestor-gastos?profile=consultoria&view=historial&periodo=2026-12
paltaforma://gestor-gastos?profile=consultoria&action=prellenar_gasto&concepto=Caf%C3%A9&monto=4500&moneda=ARS
paltaforma://org.ejemplo.gestor-gastos/registrar?concepto=Internet&monto=42.50

```

**Resolución de `slug` vs. `module_id`:**

* `module_id` (reverse-domain, ej. `org.ejemplo.gestor-gastos`) es siempre único y canónico.

* `slug` (ej. `gestor-gastos`) es un alias legible único registrado en `permissions.db`. Si dos módulos instalados intentan usar el mismo `slug`, el host conserva el alias para el primero y exige `module_id` completo (o deja que el usuario elija en un diálogo) al abrir el alias en conflicto.

#### 9.7.2 Implementación en Tauri v2 y Registro por SO

* **Crates / plugins oficiales:** `tauri-plugin-deep-link` + `tauri-plugin-single-instance`.

* **Registro del esquema `paltaforma://`:**

  * **Windows:** Clave de registro `HKCU\Software\Classes\paltaforma` creada por el instalador NSIS/WiX (no requiere permisos de administrador) que invoca `paltaforma.exe "%1"`.

  * **macOS:** Entrada `CFBundleURLTypes` con `CFBundleURLSchemes = ["paltaforma"]` en `Info.plist`. Las URLs ingresan mediante el evento nativo `on_open_url` de Tauri.

  * **Linux:** Archivo `.desktop` con `MimeType=x-scheme-handler/paltaforma;` y `Exec=paltaforma %u` registrado vía `xdg-mime` al instalar (`.deb` / soporte AppImage).

* **Instancia única (`single-instance`):** En Windows y Linux, hacer clic en un enlace `paltaforma://` cuando el programa ya está abierto lanza momentáneamente un segundo proceso; `single-instance` intercepta los argumentos, enfoca la ventana existente y cierra el proceso duplicado.

* **Equivalente CLI para accesos directos nativos:**

  * Desde el menú lanzador, *"Crear acceso directo en el Escritorio"* genera `.lnk` (Windows), `.desktop` (Linux) o alias/lanzador (macOS) apuntando a:

```
paltaforma --launch-app=org.ejemplo.gestor-gastos --profile=consultoria

```

```
o directamente a su URL `paltaforma://` equivalente.

```

#### 9.7.3 Flujo de Ejecución (en frío y en caliente)

1. El host captura la URL (ya sea al arrancar en frío o vía `single-instance`/`on_open_url` si ya estaba corriendo).

2. **Validación sintáctica y de seguridad** en Rust (ver 9.7.4).

3. **Caso A — App instalada:**

   * Si la acción declara `require_confirmation = true` (o el usuario activó *"Confirmar siempre enlaces externos"*), el host muestra un modal claro con la app destino, el perfil y los parámetros legibles antes de continuar.

   * Si la instancia `(module_id, profile_id)` ya está `activa`, la enfoca y ejecuta `await on_launch_params(target)`.

   * Si está `cerrada` o `suspendida`, crea el Worker, ejecuta `init()`, restaura estado base y despacha `await on_launch_params(target)`.

4. **Caso B — App no instalada, pero presente en `registry.json` verificado:**

   * El host muestra un diálogo: *"Un enlace externo solicita abrir Gestor de Gastos, que todavía no está instalada. ¿Querés revisarla e instalarla?"*. Jamás descarga ni instala automáticamente.

5. **Caso C — App desconocida o inválida:**

   * Muestra aviso claro con el identificador no encontrado y ofrece ir al menú lanzador (`E_NOT_FOUND` o `E_DEEP_LINK_INVALID`).

#### 9.7.4 Requisitos de Seguridad para Enlaces Web

Dado que cualquier página web puede disparar `paltaforma://...` sin consentimiento previo en el navegador, se aplican obligatoriamente estas defensas:

1. **Límites estrictos de entrada:** Longitud máxima total de URL **4.096 bytes**, máximo **20 parámetros**, codificación UTF-8 válida y validación de tipos declarados en `[deep_links.actions.<id>].params` (`string:<max_len>`, `number`, `integer`, `boolean`, `date`). Parámetros no declarados se **descartan**.

2. **Sin acceso automático a archivos del disco:** Prohibido aceptar esquemas `file://` o rutas locales dentro de parámetros de URL; un enlace web nunca genera un `file_handle`.

3. **Sin acciones destructivas silenciosas:** El validador del registro rechaza manifiestos donde acciones que borran datos, envían información a `host.llm`/`native.net` o modifican configuraciones declaren `require_confirmation = false`.

4. **Control de perfiles:** `profile=` solo acepta perfiles existentes (`[a-z0-9-]+`). Si el perfil no existe, el host nunca crea uno silenciosamente; pregunta al usuario si abrir en `"Principal"` (`default`) o cancelar.

5. **Protección anti-spam (*rate limiting*):** Máximo de aperturas automáticas por ventana de tiempo (ej. 3 enlaces cada 5 segundos); los excedentes se agrupan/descartan mostrando un aviso simple.

6. **Interruptor global:** En *Ajustes → Seguridad*, el usuario puede elegir entre: *"Permitir enlaces `paltaforma://` con confirmación en acciones sensibles"* (predeterminado), *"Preguntar siempre antes de abrir enlaces web"* o *"Desactivar enlaces desde el navegador"*.

7. **Aviso de integración web (nota operativa):** Las páginas web que invoquen `paltaforma://` deben saber que la URL se envía al SO sin devolver respuesta al navegador (no es un canal RPC bidireccional con el sitio web ni expone datos locales al DOM del navegador).

#### 9.7.5 Arrastrar y Soltar Archivos (`Drag & Drop`)

Arrastrar un archivo compatible sobre la ventana de una aplicación activa reutiliza exactamente el mismo pipeline de validación de **`native.files`** (extensión en `[permissions.files].read_extensions`, límite `max_file_size_mb`, *magic bytes* y ausencia de enlaces simbólicos prohibidos), muestra un aviso rápido de confirmación de lectura, genera un `file_handle` opaco efímero y llama a `await on_open_file(file_handle, extension)`. Si el archivo no cumple la política, el host lo informa con un mensaje claro.

### 9.8 Resiliencia (*Watchdog*), Modo Seguro y Actualizaciones con Rollback

1. **Aislamiento de Fallos (*Watchdog*):** El shell mantiene un *heartbeat* periódico con cada Worker. Si una aplicación entra en bucle infinito, agota memoria o falla en `init()`, el resto de las aplicaciones abiertas y `paltaforma` continúan funcionando con normalidad. El marco de esa aplicación afectada muestra una pantalla de recuperación con cuatro acciones claras:

   * **Reintentar apertura** (destruye y recrea el Worker).

   * **Abrir en modo seguro** (solo lectura / restaura última vista sin re-ejecutar acciones previas ni parámetros de enlace).

   * **Restaurar versión o respaldo anterior** (revierte `versions/<version>` o restaura desde `backups/`).

   * **Exportar mis datos** (ejecutado directamente desde Rust vía `native.sqlite` / `native.files` y/o listado rápido PDF vía `@platform/table`, incluso si el código Python está dañado).

2. **Actualización Atómica con Rollback:** Al actualizar una aplicación instalada de `v1.0.0` a `v1.1.0`:

   * El host conserva `v1.0.0` en `versions/`.

   * Cierra limpiamente cualquier Worker activo de esa app y ejecuta `backup()` de todas las bases SQLite en todos sus perfiles.

   * Ejecuta `init()` (y migraciones) de `v1.1.0`.

   * Si alguna migración o el arranque fallan, el host revierte automáticamente código y bases `.db` al estado previo, reabre `v1.0.0` e informa al usuario que la actualización se canceló sin pérdida de datos.

### 9.9 Portabilidad (`.appbackup`), Exportación Abierta y Desinstalación

Cada aplicación individual comparte un formato estándar de respaldo portable: **`.appbackup`**, válido entre distintos equipos, perfiles o versiones de `paltaforma`.

```
gestor-gastos-personal-2026-12-23.appbackup (archivo ZIP, cifrado opcional)
├── backup.json              # Metadatos: app_id, module_version, schema_versions, fecha, host_version, sha256
├── manifest.toml            # Copia del manifiesto del módulo origen
├── app_settings.json        # Preferencias propias de la aplicación en ese perfil
├── print_profile.json       # Encabezado, pie de página y formato de papel del perfil
├── assets/                  # Logotipos/recursos locales de impresión del perfil
├── files/                   # Adjuntos privados opcionales (si la app usa private_storage_mb > 0)
├── ui_state.json            # Estado y filtros de interfaz
└── db/
    └── <alias>.db           # Copias consistentes generadas via API online backup de SQLite

```

**Flujos obligatorios de gestión de datos:**

* **Crear copia de seguridad:** Botón *"Guardar copia de seguridad"* en el menú *"Mis datos"* (selecciona destino mediante diálogo nativo de `native.files`), con cifrado autenticado opcional (`XChaCha20-Poly1305` + derivación `Argon2id` en Rust).

* **Restaurar copia:** El usuario elige el archivo `.appbackup` con el selector nativo; el host verifica `app_id`, hashes SHA-256 y compatibilidad de versión. Permite **restaurar como perfil nuevo** (opción más segura para no sobrescribir) o reemplazar el perfil actual previo respaldo automático.

* **Exportación abierta (*anti lock-in*):** Permite exportar cualquier tabla o base SQLite a `.db`, `.csv` o `.jsonl` directamente desde Rust (usando diálogo *"Guardar como..."*), o imprimir un listado legible en `.pdf` mediante `@platform/table`.

* **Desinstalación guiada:** Al quitar una aplicación de `paltaforma`, el host siempre ofrece dos opciones claras:

  1. **Quitar aplicación y conservar mis datos** (opción predeterminada; conserva `profiles/` para reinstalar más adelante).

  2. **Borrar aplicación y todos mis datos permanentemente** (revoca permisos, dominios recordados y carpetas vinculadas, y ofrece generar un `.appbackup` previo antes de confirmar).

### 9.10 Especificación de Referencia: Ejemplo de Aplicación Individual Concreta

Para ilustrar cómo los contratos de las Secciones 4–9 se integran en una herramienta real corriendo dentro de `paltaforma`, se define el caso de referencia **`org.ejemplo.gestor-gastos` ("Gestor de Gastos")**:

| Atributo | Definición concreta | 
| ----- | ----- | 
| **Identidad y Lanzador** | `id`: `org.ejemplo.gestor-gastos` · `slug`: `gestor-gastos` · Categoría: *Finanzas personales*. Aparece en el menú lanzador y en `Ctrl+K` con badge de estado y selector rápido de perfil. | 
| **Enlaces Web (`paltaforma://`)** | Soporta: | 

• `paltaforma://gestor-gastos?profile=consultoria`

• `paltaforma://gestor-gastos?action=prellenar_gasto&concepto=Internet&monto=42.50&moneda=ARS` (solo pre-llena formulario, sin guardar automáticamente).

• `paltaforma://gestor-gastos/historial?periodo=2026-12`. |
| **Superficie y Perfiles** | Abre en `tab` (separable a ventana). `supports_profiles = true`: ej. usuario mantiene *"Personal"* (`default`) y *"Consultoría"* (`consultoria`) en paralelo, cada uno con su propio `print_profile.json` y adjuntos privados. |
| **Permisos solicitados** | `sqlite.principal` (`read_write`, 200 MB), `typst` (`render_from_sqlite` solo lectura sobre `principal`, `templates/`), `net` (`GET` solo hacia `api.dolarapi.com`, caché offline), `files` (`.csv`, `.txt`, `.pdf`, `.png`, `.jpg` lectura hasta 25 MB; `.csv`, `.md`, `.pdf` escritura; `private_storage_mb = 50`), `llm` (opcional, para extraer datos de recibos), `deep_links`, sidecar opcional `ext.pdf_extractor`. |
| **Ajustes propios (`app_settings.json`)** | `moneda` (`"ARS" \| "USD" \| "EUR"`), `presupuesto_mensual` (número opcional), `categorias_favoritas` (lista). Editables desde el botón *"Ajustes"* del marco. |
| **Base SQLite (`principal.db`)** | Tablas `gastos (id, concepto, monto, moneda, categoria, fecha, fuente, private_file_id, creado_en)` e índice FTS5 sobre `concepto` y `categoria`. Migraciones automáticas en `init()`. |
| **Red Externa (`native.net`)** | Consulta cotizaciones en `https://api.dolarapi.com/v1/dolares/oficial` únicamente cuando el usuario pulsa *"Cotización USD"* o actualiza el tablero. Sin Internet, muestra el último valor cacheado con aviso visible. |
| **Archivos y Selector (`native.files`)** | Importación de extractos CSV o recibos PDF/imagen mediante `x-ui: "file-picker"` o *Drag & Drop*; carga de logotipo para facturas/informes mediante `copy_to_profile_asset`; resguardo opcional de recibos en `files/` del perfil. |
| **Informes e Impresos (Typst)** | 1. **Detalle Mensual PDF** (`templates/detalle_gastos.typ` heredando de `@platform/core`, ejecutado vía `render_from_sqlite`).

2. **Comprobante Rápido** (`@platform/receipt`, apto A4 o `ticket-80mm`).

3. **Imprimir tabla filtrada** (automático desde el shell vía `@platform/table`).

Todos abren el modal uniforme de vista previa con opción *"Guardar PDF"* (incl. PDF/A-2b o PDF/UA-1) e *"Imprimir"*. |
| **Vistas Declarativas** | 1. **Registrar** (formulario manual + selector de recibo).

2. **Importar CSV** (selector nativo de archivos con vista previa de filas).

3. **Historial** (tabla paginada con búsqueda, filtro por mes, borrado, botón *"Cotización USD"* e *"Informe PDF"*).

4. **Resumen** (tarjetas de total gastado vs. presupuesto y gráfico mensual por categoría). |
   | **Primer Uso (*Empty State*)** | Muestra tarjeta de bienvenida con dos botones: *"Registrar mi primer gasto"* y *"Cargar 5 ejemplos"*. |
   | **Comportamiento con IA / Offline** | Con `host.llm` configurado, elegir o arrastrar un recibo PDF/TXT extrae texto (vía `ext.pdf_extractor` usando `file_handle` o `host.files`), solicita JSON estructurado a la IA y **pre-llena el formulario para revisión humana** (nunca inserta sin confirmación). Sin API Key o sin Internet, la app funciona completa en modo manual, importación CSV y generación/impresión PDF. |
   | **Respaldo y Portabilidad** | Genera `gestor-gastos-consultoria-YYYY-MM-DD.appbackup` (incluyendo logo, `print_profile.json` y recibos privados) para llevar los datos a otra PC con `paltaforma` instalada, o exporta `gastos.csv` / `gastos.pdf`. |
   | **Acceso Directo** | Usuario crea *"Gastos Consultoría"* en el Escritorio → ejecuta `paltaforma --launch-app=org.ejemplo.gestor-gastos --profile=consultoria`. |

### 9.11 Requisitos Obligatorios para Aplicaciones Individuales

1. **Identidad Clara para el Lanzador:** Nombre comprensible, ícono legible, categoría y resumen de una frase sin tecnicismos.

2. **Rendimiento de Arranque:** Tiempo objetivo desde clic en el menú lanzador o enlace `paltaforma://` hasta pantalla interactiva `< 4 segundos` en un equipo de gama media estándar (con Pyodide y *wheels* en caché local).

3. **Resiliencia ante Suspensión y Cierre:** Ninguna escritura depende de `on_unload()` para persistir datos ni de mantener `file_handle` efímeros vivos; todo cambio se confirma en SQLite al ejecutarse y `ui_state.json` refleja los filtros/vista actuales para reactivaciones limpias.

4. **Estado Inicial Útil (*Empty State*):** Al abrirse con base vacía, debe orientar claramente al usuario hacia su primera acción.

5. **Confirmación de Acciones Destructivas, Asistidas por IA o Disparadas por URL:** Toda eliminación masiva, carga inferida por `host.llm`, conexión a dominio no declarado (`allow_user_urls`) o acción con efectos secundarios invocada por `paltaforma://` debe pedir confirmación previa clara al usuario.

6. **Compatibilidad Total con Perfiles, Impresión y `.appbackup`:** Todo el estado duradero debe residir únicamente en `native.sqlite`, `files/` (si aplica), `app_settings.json`, `print_profile.json`, `assets/` y `ui_state.json` dentro del perfil activo.

7. **Informes Uniformes Offline:** Todo documento imprimible debe emitirse mediante `native.typst`, respetando el tamaño de papel elegido por el usuario y funcionando sin Internet.

8. **Degradación Elegante:** Operación local completa (incluida importación de archivos y generación de PDF) cuando no existe conexión a Internet o no hay API Key de IA configurada.

## 10. Especificación de Interfaces de Usuario (UI)

### 10.1 Nivel 1: UI Declarativa (Estándar Recomendado)

El desarrollador de Python no escribe HTML, CSS ni JavaScript. El shell de Tauri interpreta el esquema JSON y ofrece un catálogo estándar de componentes accesibles y coherentes con el sistema operativo:

* **Controles de entrada (`x-ui` sobre JSON Schema):** texto, número, fecha, selector simple/múltiple, área de texto multilínea, interruptor booleano y controles nativos de archivos respaldados por **`native.files`**:

  * `x-ui: "file-picker"` (un archivo): botón *"Elegir archivo..."* + zona *drop zone*; usa `x-accept` (subconjunto de `[permissions.files].read_extensions`), muestra solo nombre base + extensión + tamaño y pasa `{ handle, display_name, extension, size_bytes }` a Python.

  * `x-ui: "multi-file-picker"`: selección múltiple con tarjetas quitables individualmente.

  * `x-ui: "directory-picker"`: solo si `allow_persistent_folders = true`; muestra la etiqueta del alias y botón *"Cambiar carpeta..."*, devolviendo `{ folder_id, display_name }`.

* **Componentes de salida:** `markdown`, `table` (con búsqueda, ordenación, paginación y botón automático **"Imprimir tabla"** vía `@platform/table`), `cards`, `chart` (gráficos simples declarativos), `key_value`, `notification`, `document_preview` (abre el modal uniforme de vista previa/impresión de `native.typst`) y `stream_text` (para respuestas en tiempo real de `host.llm`).

* **Soporte de progreso y cancelación:** Cada ejecución de `run_action`, descarga por `native.net` o renderizado Typst muestra automáticamente un indicador de progreso alimentado por `host.ui.progress()` y un botón "Cancelar" enlazado al `CancellationToken` del host.

### 10.2 Nivel 2: Vista Interactiva Aislada (`sandboxed_iframe`)

Para casos que requieran interacción rica (tableros Kanban, editores visuales, flujos multipaso complejos):

* El HTML/JS/CSS del módulo se carga en un `<iframe sandbox="allow-scripts">` servido mediante un protocolo interno aislado de Tauri con cabecera CSP estricta:

  ```
  Content-Security-Policy: default-src 'self'; connect-src 'none'; object-src 'none'; frame-ancestors 'self';
  
  ```

* El `iframe` **no tiene acceso** a `window.__TAURI__`, `localStorage` del host ni a la red externa (ni siquiera para `fetch`; cualquier petición externa debe invocar una acción Python que use `host.net`).

* Toda comunicación con el Worker de Pyodide (incluyendo la apertura del selector nativo de archivos o del modal de impresión Typst) se canaliza mediante un objeto puente mínimo (`window.hostBridge.invokeAction(action, payload)`) mediado por el shell principal.

## 11. Distribución, Registro y CI/CD con GitHub Actions

Para mantener instaladores livianos y actualizaciones rápidas sin fricción para el usuario no técnico, se separan **tres canales independientes**:

| Canal | Contenido | Mecanismo de Actualización | Frecuencia | 
| ----- | ----- | ----- | ----- | 
| **1. Host Core (`paltaforma`)** | Binario Tauri (`paltaforma`) + plugins *in-tree* (`native.sqlite`, `native.typst`, `native.net`, `native.files`, `native.llm`) + plantillas `@platform/*` + fuentes estáticas OFL + registro `paltaforma://` + Pyodide core | `tauri-plugin-updater` leyendo `latest.json` en GitHub Releases | Mensual / cambios de plataforma | 
| **2. Sidecars** | Binarios nativos opcionales (`ext.*`) | Descarga bajo demanda leyendo `sidecars-registry.json` firmado | Bajo demanda | 
| **3. Módulos Python / Apps** | Paquetes `.zip` (con `templates/*.typ`) + metadatos de lanzador, `deep_links` y permisos de red/archivos | Catálogo en el menú lanzador leyendo `registry.json` (GitHub Pages / Releases) | Continua (sin reiniciar `paltaforma`) | 

### 11.1 Workflow de Host (`release-host.yml`)

1. **Matriz de compilación:** `windows-latest` (`x86_64`), `macos-latest` (`aarch64` y `x86_64`), `ubuntu-22.04` (`x86_64`).

2. **Preparación de Pyodide y Assets Typst:** Descarga la distribución core fijada de Pyodide (verificada por SHA-256), valida integridad y licencias OFL de las fuentes estáticas embebidas (sin fuentes variables) y empaqueta el directorio versionado de plantillas base `@platform/*`.

3. **Verificación previa:** Ejecuta `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test` (incluyendo suite de `native.sqlite`, `native.typst`, `native.net` —TLS, lista blanca, bloqueo de IPs privadas/SSRF, redirecciones y stripping de `Authorization`—, `native.files` —anti-*traversal*, symlinks, TTL de *handles* y verificación de *magic bytes*—, parser y sanitizador de URLs `paltaforma://`, `single-instance`, aislamiento de perfiles, suspensión de Workers y `CapabilityBroker`) y tests del frontend (incluido selector declarativo, menú lanzador y `Ctrl+K`).

4. **Verificación de registro `paltaforma://`:** Comprueba que los manifiestos de empaquetado contengan `CFBundleURLSchemes = ["paltaforma"]` (macOS), registro de clase NSIS/WiX (Windows) y `x-scheme-handler/paltaforma` en `.desktop` (Linux).

5. **Empaquetado y Firmado:** Ejecuta `tauri-apps/tauri-action` generando `.msi`/NSIS, `.dmg` y `.AppImage`/`.deb` con nombre de producto `paltaforma`. Aplica firmado de SO (Azure Trusted Signing / Authenticode en Windows; Developer ID + notarización en macOS) y firma `minisign` para el actualizador automático (`latest.json`).

### 11.2 Workflow de Módulos Python (`publish-python-modules.yml`)

Se ejecuta en cada Pull Request (validación) y en cada tag de publicación (empaquetado):

1. **Validación de Manifiesto:** Comprueba esquema de `module.toml`, formato de `id` y unicidad de `slug` dentro del índice `registry.json`, SemVer, compatibilidad con `platform_core_version`, metadatos del lanzador (`category`, `summary`), reglas de `[deep_links]` (lista blanca, tipos válidos y confirmaciones obligatorias), `[permissions.net]` (solo hosts explícitos, prohibición de `"*"`, límites y `auth_profiles` sin comodines) y `[permissions.files]` (extensiones válidas y límites de tamaño).

2. **Auditoría de Dependencias Pyodide y Typst:** Verifica que todas las dependencias en `[runtime].dependencies` existan en el lockfile de Pyodide fijado o sean *wheels* `py3-none-any` puros, y que todos los paquetes en `[typst].packages` estén listados en el índice curado offline (rechaza dependencias con código C o paquetes Typst no autorizados).

3. **Validación de Plantillas Typst:** Compila cada archivo `templates/*.typ` contra el `PlatformWorld` (o CLI `typst` fijada con las mismas fuentes y `@platform/core`) utilizando datos *fixture* de prueba, verificando ausencia de errores de sintaxis, ausencia de rutas prohibidas y opcionalmente conformidad PDF/UA-1 si el manifiesto lo declara.

4. **Análisis Estático y Tests:** Ejecuta `ruff`, valida ausencia de imports prohibidos (`subprocess`, `ctypes`, `socket`, `requests`, `httpx`, `urllib.request`, `pyfetch`) y corre `pytest` utilizando un paquete `host_sdk_mock` oficial (incluyendo pruebas de `on_launch_params`, `host.net` mockeado, `host.files` mockeado con *handles*, SQLite real en memoria y verificación de payloads `document_preview`).

5. **Empaquetado y Publicación:** Construye el `.zip` determinista, calcula el `sha256`, actualiza `registry.json`, firma el índice con `minisign` y publica los artefactos en GitHub Releases / GitHub Pages.

### 11.3 Workflow de Sidecars (`publish-sidecar.yml`)

1. Compila el binario nativo para los targets soportados en matriz multiplataforma.

2. Ejecuta una **suite de conformidad JSON-RPC** (`sidecar-conformance-cli`) que valida: respuesta al handshake en tiempo, formato NDJSON estricto, ausencia de ruido en `stdout`, manejo de `system.cancel` y cierre limpio ante `system.shutdown`.

3. Firma cada binario (SO + `minisign`), genera el bloque `[artifacts.*]` de `native-module.toml` con hashes SHA-256 y actualiza el índice de sidecars.

## 12. Checklist de Criterios de Aceptación para Publicación

### 12.1 Requisitos para aprobar un Módulo Nativo

* \[ \] Implementa aislamiento adecuado (*in-tree* auditado o *sidecar* NDJSON fuera de proceso).

* \[ \] Valida todos los permisos y el `profile_id` en cada llamada (incluidas validaciones cruzadas como `native.typst` → `native.sqlite` y `native.net` → `native.files`); jamás confía en entradas provenientes de Python.

* \[ \] No expone rutas absolutas del disco, cabeceras secretas ni trazas internas en respuestas o mensajes de error.

* \[ \] En `native.net`: solo HTTPS (TLS 1.2+), defensa anti-SSRF/DNS rebinding, validación por salto en redirecciones y stripping de credenciales cross-origin.

* \[ \] En `native.files`: *handles* opacos con TTL, validación de extensión/*magic bytes*, escritura atómica (`fsync` + `rename`) y protección anti-*traversal* / symlinks en carpetas persistentes.

* \[ \] Cumple con timeouts, cancelación y límites de memoria/tamaño de payload (y páginas/assets en `native.typst`, y bytes/rate limit en `native.net`).

* \[ \] Pasa pruebas de compilación, *sandbox* (`PlatformWorld` sin red ni *path traversal*) y ejecución en Windows, macOS y Linux en GitHub Actions.

* \[ \] Artefactos firmados con `minisign` y certificados de plataforma (para sidecars).

### 12.2 Requisitos para aprobar un Módulo Python

* \[ \] Manifiesto `module.toml` válido con `slug` único (si se declara), metadatos claros para el menú lanzador y descripciones comprensibles de permisos.

* \[ \] Bloque `[deep_links]` (si está habilitado) restringido a lista blanca con tipos acotados, sin rutas locales y con `require_confirmation = true` en acciones con efectos secundarios.

* \[ \] Bloque `[permissions.net]` (si aplica) limitado a hosts explícitos (sin `"*"`), métodos declarados y usando exclusivamente `host.net` (sin `fetch`/`requests`/`urllib`).

* \[ \] Bloque `[permissions.files]` (si aplica) con extensiones y límites definidos, usando `host.files` / `x-ui: "file-picker"` y liberando *handles* al finalizar.

* \[ \] Todas las dependencias verificadas como compatibles con Pyodide (sin extensiones C nativas) y paquetes Typst presentes en el índice offline curado.

* \[ \] Esquema SQLite gestionado exclusivamente con `migrate()` y consultas parametrizadas.

* \[ \] Plantillas `templates/*.typ` (si las incluye) compiladas y probadas con datos *fixture*, heredando `@platform/core` o justificando layout libre, y compatibles con los formatos de papel declarados.

* \[ \] UI declarativa funcional (o `sandboxed_iframe` compatible con la CSP estricta sin red).

* \[ \] Tamaño del paquete `.zip` inferior a 10 MB y ejecución completamente asíncrona.

* \[ \] Suite de tests pasando con `host_sdk_mock` en GitHub Actions (incluyendo `on_launch_params`, `host.net` y `host.files` cuando aplique).

### 12.3 Requisitos para aprobar una Aplicación Individual dentro de `paltaforma`

* \[ \] Identidad visual clara en el menú lanzador, búsqueda (`Ctrl+K` / `Cmd+K`) y bandeja del sistema (favoritas), con separación limpia entre marco del host (incl. estado de dominios HTTPS y carpetas autorizadas) y espacio de la app.

* \[ \] Respeta instancia única por `(module_id, profile_id)` y aislamiento total entre perfiles concurrentes (incluyendo `files/`, `net_cache/`, `print_profile.json` y `assets/`).

* \[ \] Arranque hasta pantalla interactiva inferior a 4 segundos en pruebas de humo (con caché local), tanto desde el menú lanzador como desde `paltaforma://`.

* \[ \] Lanzamiento desde URLs web `paltaforma://` verificado en frío y en caliente (Windows, macOS y Linux), descartando parámetros fuera de lista blanca y respetando la política de confirmación.

* \[ \] Sobrevive correctamente al ciclo de suspensión por inactividad y reactivación restaurando `ui_state.json` (y liberando *handles* efímeros expirados sin errores técnicos).

* \[ \] Estado inicial vacío (*empty state*) claro y configuración propia separada en `app_settings.json`.

* \[ \] Selector de archivos (`file-picker` / *Drag & Drop*) verificado con rechazo claro de extensiones o *magic bytes* inválidos y sin mostrar rutas absolutas.

* \[ \] Consultas HTTPS (`native.net`) verificadas con manejo legible de modo offline (`E_OFFLINE` o caché condicional) y confirmación previa ante dominios nuevos si usa `allow_user_urls`.

* \[ \] Informes e impresos PDF validados en el modal uniforme de vista previa (SVG nítido, tamaños `A4`/`Carta` y exportación PDF sin bloquear la UI).

* \[ \] Respaldo y restauración verificados con `.appbackup` (incluyendo configuración de impresión y adjuntos privados `files/`), exportación abierta (`.db`/`.csv`/`.jsonl`/`.pdf`) y desinstalación que revoca permisos y permite conservar datos.

* \[ \] Degradación elegante sin conexión a Internet o sin API Key (si usa `host.llm` o `host.net`), manteniendo importación local, generación/impresión PDF local y confirmación previa en acciones destructivas o asistidas por IA.