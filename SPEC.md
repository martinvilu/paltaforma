# Especificación Técnica: `paltaforma` — Plataforma Modular de Aplicaciones Python (Tauri v2 + Pyodide)

**Versión:** 1.6

**Estado:** Borrador de Arquitectura (RFC)

**Nombre oficial / binario:** `paltaforma`

**Audiencia objetivo (usuarios finales):** Personas sin conocimientos técnicos que necesitan ejecutar aplicaciones de productividad locales sin instalar Python, gestionar entornos virtuales ni usar la terminal.

**Audiencia objetivo (desarrolladores):** Creadores de módulos Python, autores de plantillas Typst y mantenedores de capacidades nativas en Rust.

## Convenciones Normativas

Las palabras clave en mayúsculas siguen el significado operativo descrito aquí:

- **DEBE** / **NO DEBE**: requisito obligatorio para aprobar la especificación o una implementación compatible.
- **PUEDE**: capacidad opcional cuya ausencia no invalida la conformidad.

Este documento usa español neutro (*tú*) de forma uniforme y define términos técnicos en inglés en su primera aparición.

---

## 1. Alcance, Principios y Alternativas Consideradas

### 1.1 Propósito y Alcance por Fases

**`paltaforma`** es una aplicación de escritorio multiplataforma (Windows, macOS y Linux) que ejecuta aplicaciones escritas en Python —orientadas a productividad local, procesamiento de archivos elegidos por el usuario, persistencia en SQLite, generación de informes PDF con Typst y consumo controlado de APIs HTTPS— dentro de un entorno aislado en WebAssembly (Pyodide).

Para evitar construir una plataforma completa antes de validar una primera aplicación real, esta especificación se divide en **tres fases**:

- **Fase 1 (Núcleo v1 — alcance normativo de este documento):** Un único host Tauri v2, perfil `"default"` por aplicación, un *Dedicated Web Worker* por aplicación abierta, proxy IPC en el hilo principal con `instance_token`, `native.sqlite`, `native.typst` básico (PDF 1.7, `a4`/`us-letter`, exportación al visor del SO), `native.net` (HTTPS con lista blanca y anti-SSRF completo), `native.files` (*Powerbox* efímero con escritura atómica), interfaz declarativa, instalación desde `.zip` local con aviso de confianza, respaldo `.appbackup` en ZIP plano y un único flujo de CI/CD del host.
- **Fase 2 (Expansión — Apéndice A):** Perfiles múltiples concurrentes, suspensión por inactividad, *watchdog*, `render_from_sqlite`, `print_profile.json`, PDF/A y PDF/UA, `print_native`, `net_cache`, `auth_profiles`, `allow_user_urls`, `private_storage_mb`, arrastrar y soltar (*Drag & Drop*), `.appbackup` cifrado, registro remoto `registry.json` firmado y actualizador automático.
- **Fase 3 (Ecosistema — Apéndice A):** Enlaces `paltaforma://`, accesos directos de escritorio, paleta `Ctrl+K`, bandeja del sistema (*System Tray*), `sandboxed_iframe`, carpetas persistentes (`folder_id`), paquetes Typst `@preview/*` cacheados, *sidecars* nativos y acceso opcional a hosts locales (`allowed_local_hosts`).

**Aplicación piloto objetivo (por confirmar en el repositorio):** El caso de referencia de este documento es `org.ejemplo.gestor-gastos` (*Gestor de Gastos*), limitado en Fase 1 a tres vistas declarativas (`registrar`, `importar`, `historial`), SQLite local, consulta HTTPS de cotización e informe PDF en `a4`. Los subsistemas de Fase 1 se justifican por este caso concreto; antes de iniciar Fase 2, el equipo **DEBE** confirmar las 1–2 aplicaciones reales que motiven cada extensión.

**Fuera de alcance:** `paltaforma` no incluye subsistema de IA integrado (`native.llm`) ni módulo genérico `native.crypto` expuesto a Python.

### 1.2 Decisiones Arquitectónicas No Negociables

1. **Aislamiento por defecto:** El código Python se ejecuta en WebAssembly (Pyodide) dentro de un *Dedicated Web Worker*, sin acceso directo al sistema de archivos, red externa, variables de entorno ni secretos del SO.
2. **Frontera de seguridad real:** La única frontera de confianza es el `CapabilityBroker` en Rust autenticado por un `instance_token` emitido por el host. Las verificaciones estáticas en CI (como `ruff`) ayudan a detectar errores tempranos, pero **NO DEBEN** tratarse como barreras de seguridad.
3. **Prohibición de carga dinámica *in-process* de terceros (`.dll`/`.so`/`.dylib`):** Ningún módulo externo puede cargar librerías dinámicas dentro del proceso del host.
4. **Persistencia fuera del WebView:** Los datos duraderos residen en archivos SQLite nativos gestionados por Rust, nunca en memoria volátil del navegador embebido (`MEMFS`/`IDBFS`).
5. **IPC asíncrono:** Todas las llamadas entre Python y el host son asíncronas (`async`/`await`) para mantener compatibilidad entre WebView2 (Windows), WKWebView (macOS) y WebKitGTK (Linux) sin depender de `SharedArrayBuffer`.
6. **Portabilidad sin dependencia propietaria:** Todo dato duradero de una aplicación **DEBE** poder respaldarse en `.appbackup` y exportarse en formatos abiertos (`.db`, `.csv`, `.jsonl`, `.pdf`).
7. **Generación de PDF con Typst *in-tree*:** El host compila Typst directamente en Rust (sin Chromium *headless*, LibreOffice ni LaTeX) para producir PDF deterministas y sin dependencias externas de maquetación.
8. **Acceso a red y archivos mediado por el host (Patrón *Powerbox*):** Toda petición externa pasa por `native.net` (solo HTTPS, lista blanca explícita y bloqueo anti-SSRF) y todo acceso a archivos locales nace de una selección explícita del usuario mediante `native.files`, entregando solo *handles* (identificadores opacos).

### 1.3 Alternativas Consideradas y Compromisos

| Alternativa | Ventaja principal | Motivo de descarte o compromiso |
| --- | --- | --- |
| **Tauri v2 + Pyodide (elegida)** | Un único instalador liviano, aislamiento WASM nativo y ausencia de procesos Python por aplicación. | Restringe dependencias a paquetes puros o compilados para el *lockfile* de Pyodide; exige gestionar memoria de 32 bits (`wasm32`) y arranque en frío de Pyodide. |
| **CPython nativo empaquetado (PyInstaller / Briefcase / sidecar)** | Compatibilidad con extensiones C arbitrarias y menor latencia de arranque. | Multiplica el tamaño por app, complica el firmado/notarización y carece de aislamiento WASM por defecto. |
| **Aplicación web / PWA** | Despliegue sin instalador de escritorio. | Sin SQLite nativo confiable fuera de cuotas del navegador, sujeta a CORS y sin acceso controlado a archivos/TLS desde Rust. |

---

## 2. Arquitectura del Sistema (Fase 1)

### 2.1 Diagrama de Capas e IPC

En Tauri v2, las primitivas IPC (`invoke`) existen únicamente en el contexto de la ventana principal del WebView, **no** dentro de un `DedicatedWorkerGlobalScope`. Por ello, todo tráfico entre el Worker y Rust **DEBE** pasar por un proxy en el hilo principal del WebView usando `postMessage`.

```text
+-------------------------------------------------------------------------+
|                    HOST NATIVO `paltaforma` (Rust / Tauri v2)           |
|                                                                         |
|  +-------------------------------------------------------------------+  |
|  |  WebView Principal (UI Shell + Proxy IPC)                         |  |
|  |  - Lanzador simple con búsqueda                                   |  |
|  |  - Renderizador UI Declarativa (incl. selector de archivos)       |  |
|  |  - Visor/modal de vista previa PDF (SVG + "Guardar PDF")          |  |
|  |  - Proxy `postMessage` <-> Tauri `invoke` (inyecta instance_token)|  |
|  +-------------------------------+-----------------------------------+  |
|                                  | postMessage (transferables)          |
|  +-------------------------------v-----------------------------------+  |
|  |  Dedicated Web Worker (1 por app abierta; perfil "default")       |  |
|  |  - Runtime Pyodide (CPython WASM)                                 |  |
|  |  - Paquete inyectado `host_sdk` (importado como `host`)           |  |
|  |  - Código y dependencias del Módulo Python                        |  |
|  +-------------------------------+-----------------------------------+  |
|                                  | (NO llama invoke directo; pasa por   |
|                                  |  el proxy del WebView Principal)     |
|                                  v                                      |
|  +-------------------------------------------------------------------+  |
|  |  Capability Broker (Rust)                                         |  |
|  |  - Emite y valida `instance_token` (CSPRNG) -> (module_id,perfil) |  |
|  |  - Verifica permisos (`GrantedScopes`) y cuotas por llamada       |  |
|  |  - Resuelve handles opacos (`db_alias`, `file_handle`)            |  |
|  |  - Registra logs rotativos saneados                               |  |
|  +-------------------------------+-----------------------------------+  |
|                                  |                                      |
|  +-------------------------------v-----------------------------------+  |
|  |  Módulos Nativos In-Tree (Rust)                                   |  |
|  |  - `native.sqlite` (rusqlite bundled, FTS5, JSON1)                |  |
|  |  - `native.typst`  (Typst >= 0.14, PlatformWorld aislado)         |  |
|  |  - `native.net`    (reqwest + rustls, anti-SSRF, DNS pinning)     |  |
|  |  - `native.files`  (tauri-plugin-dialog, Powerbox, atomic save)   |  |
|  |  - `native.host`   (ui.progress/notify, app.settings/ui_state)    |  |
|  +-------------------------------------------------------------------+  |
+-------------------------------------------------------------------------+
```

**Prevención de suplantación de identidad (`instance_token`):** Al lanzar una instancia de aplicación, Rust genera un `instance_token` aleatorio criptográfico (CSPRNG, 256 bits) y lo vincula internamente a la tupla `(module_id, profile_id)`. El Worker **NO DEBE** enviar `module_id` ni `profile_id` como campos autoritativos. El proxy del hilo principal adjunta el `instance_token` asignado al canal `Worker` correspondiente; el `CapabilityBroker` resuelve `(module_id, profile_id)` exclusivamente del lado de Rust.

### 2.2 Estructura de Directorios en Disco del Usuario

Todos los datos se almacenan bajo `app_data_dir` del SO (resuelto por Tauri):

```text
<app_data_dir>/
├── config/
│   ├── settings.json               # Preferencias globales no secretas (tema, idioma, papel por defecto)
│   └── permissions.db              # Base interna del host (permisos aprobados, lista de apps instaladas)
├── runtime/
│   ├── pyodide/                    # Distribución core fijada de Pyodide (verificada por SHA-256)
│   ├── wheels_cache/               # Caché global de wheels verificados por SHA-256
│   └── typst/
│       └── fonts/                  # Fuentes estáticas OFL embebidas o cacheadas
├── temp/
│   └── handles/                    # Staging efímero; se limpia al cerrar cada instancia y al iniciar el host
├── modules/
│   └── <module_id>/
│       ├── versions/
│       │   └── <version>/          # Código extraído y templates/
│       ├── manifest.toml           # Copia verificada de module.toml activo
│       └── profiles/
│           └── default/            # Fase 1 usa únicamente "default"
│               ├── db/             # Archivos SQLite (<alias>.db)
│               ├── backups/        # Respaldos previos a migraciones
│               ├── app_settings.json # Configuración funcional propia de la aplicación
│               └── ui_state.json   # Preferencias básicas de vista/filtros
└── logs/
    └── host.log                    # Logs rotativos saneados (sin secretos ni rutas sensibles en UI)
```

`config/settings.json` **NO DEBE** almacenar claves secretas, tokens ni contraseñas.

### 2.3 Protocolo de Comunicación (Envelope IPC)

Todas las llamadas del Worker pasan por el proxy del hilo principal hacia dos comandos Tauri:

1. `capability_call` (JSON UTF-8 para llamadas estructuradas).
2. `capability_call_binary` (canal binario con transferencia de `ArrayBuffer`).

#### 2.3.1 Canal JSON (`capability_call`)

**Petición enviada del proxy a Rust (`CapabilityRequest`):**

```json
{
  "request_id": "req_01J9X8Z7Y6W5V4",
  "instance_token": "tok_base64url_256bits",
  "capability": "native.sqlite",
  "method": "query",
  "params": {
    "db": "principal",
    "sql": "SELECT id, concepto, monto FROM gastos WHERE mes = ?1 ORDER BY id DESC LIMIT ?2 OFFSET ?3",
    "args": ["2026-12", 50, 0]
  }
}
```

**Respuesta exitosa (`CapabilityResponse`):**

```json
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

**Respuesta de error (`CapabilityError`):**

```json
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

#### 2.3.2 Canal Binario (`capability_call_binary`)

Para evitar codificar bytes en Base64 y reducir copias entre hilos, `capability_call_binary` **DEBE** usar un encabezado de longitud fija en *little-endian* seguido de JSON UTF-8 y el cuerpo binario crudo:

```text
[ 4 bytes: uint32 LE = header_len ] [ header_len bytes: JSON UTF-8 ] [ resto: bytes crudos ]
```

- **En la petición:** el JSON del encabezado tiene la misma estructura que `CapabilityRequest` (`request_id`, `instance_token`, `capability`, `method`, `params`); el cuerpo binario es opcional (0 bytes para lecturas como `read_bytes`).
- **En la respuesta:** el JSON del encabezado contiene `{ "request_id", "ok", "meta" }` si tiene éxito (con los bytes crudos a continuación), o `{ "request_id", "ok": false, "error": { ... } }` con 0 bytes de cuerpo si falla.
- **Transferencia entre Worker e hilo principal:** ambos sentidos **DEBEN** pasar el `ArrayBuffer` en la lista `transfer` de `postMessage` para evitar duplicar el buffer en memoria.
- **Tamaño máximo de fragmento por defecto:** **2 MB** por llamada en operaciones de streaming (`read_bytes`/`write_bytes`). Operaciones completas de pequeño tamaño (`export_snapshot`, `render_pdf`) aceptan hasta **15 MB** por defecto.

#### 2.3.3 Códigos de Error Estándar del Host

- `E_PERMISSION_DENIED`: El módulo intentó usar una capacidad, host o recurso no autorizado.
- `E_INVALID_PARAMS`: Esquema de parámetros inválido o `instance_token` desconocido.
- `E_NOT_FOUND`: Recurso, plantilla, método o capacidad inexistente.
- `E_QUOTA_EXCEEDED`: Se superó un límite de disco, filas, páginas PDF o tamaño de payload.
- `E_TIMEOUT`: La operación excedió el tiempo máximo permitido.
- `E_CANCELLED`: Cancelada por el usuario o por cierre de la instancia.
- `E_RENDER_ERROR`: Error de sintaxis o maquetación en Typst (línea y mensaje saneado).
- `E_HOST_NOT_ALLOWED`: La URL solicitada no coincide con `[permissions.net].allowed_hosts`.
- `E_SSRF_BLOCKED`: El host resolvió hacia una dirección IP no global, privada, *loopback*, *link-local* o reservada.
- `E_UNSUPPORTED_SCHEME`: Protocolo distinto de `https://`.
- `E_REDIRECT_BLOCKED`: Redirección a dominio no autorizado, degradación a HTTP o exceso de saltos.
- `E_OFFLINE`: No hay conectividad disponible para completar la petición externa.
- `E_FILE_HANDLE_EXPIRED`: El *handle* expiró, ya fue consumido (`write_handle`) o se cerró la instancia.
- `E_FILE_TYPE_NOT_ALLOWED`: La extensión o firma binaria (*magic bytes*) no coinciden con lo permitido.
- `E_BACKEND_ERROR`: Fallo interno del motor nativo (error SQL, TLS o restricción `UNIQUE`).

---

## 3. Modelo de Seguridad, CSP y Permisos

1. **Handles opacos (cero rutas reales):** Ningún módulo Python ni plantilla Typst recibe rutas absolutas del SO. Solo manipulan alias declarados (por ejemplo `"principal"`) o tokens efímeros (`file_handle`, `write_handle`).
2. **Políticas CSP explícitas por contexto:** Las respuestas de recursos del host **DEBEN** emitir cabeceras HTTP `Content-Security-Policy` por superficie (los Workers no heredan de forma consistente la CSP del documento padre en todos los motores WebView):
   - **WebView principal (shell):**
     ```http
     Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' <local-runtime-scheme>:; connect-src 'self' ipc: http://ipc.localhost https://ipc.localhost <local-runtime-scheme>:; object-src 'none'; frame-ancestors 'none';
     ```
   - **Dedicated Web Worker (Pyodide):**
     ```http
     Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval' <local-runtime-scheme>:; connect-src 'self' <local-runtime-scheme>:; object-src 'none';
     ```
     El esquema local personalizado (`<local-runtime-scheme>`, por ejemplo `paltaforma-rt://`) sirve únicamente archivos inmutables de `runtime/pyodide/`, `runtime/wheels_cache/` y el código del módulo activo. Esta regla permite que Pyodide cargue `pyodide.asm.wasm` y la librería estándar con `fetch()` mientras bloquea toda conexión externa (`http:`, `https:`, `ws:`, `wss:`).
3. **Consentimiento comprensible:** Al instalar un módulo, el host traduce los bloques de `[permissions.*]` a frases claras antes de aceptar:
   - `[permissions.sqlite.principal]` -> *"Guardar datos propios en tu equipo (hasta 200 MB)."*
   - `[permissions.typst]` -> *"Generar informes en PDF con tus datos (sin acceso a Internet ni a otros archivos)."*
   - `[permissions.net]` -> *"Consultar datos por HTTPS únicamente en: `api.dolarapi.com`."* (Si declara métodos de escritura, agrega: *"y enviar datos hacia..."*.)
   - `[permissions.files]` -> *"Abrir únicamente los archivos CSV, TXT o PDF que elijas con el selector (hasta 25 MB) y guardar archivos cuando lo indiques."*
4. **Revocación inmediata:** El usuario **PUEDE** revocar permisos de un módulo en cualquier momento desde Ajustes. El `CapabilityBroker` verifica `GrantedScopes` en cada `dispatch` e invalida *handles* afectados.
5. **Paridad de plataforma en Fase 1:**
   - **Linux:** El host **DEBE** declarar compatibilidad con `libwebkit2gtk-4.1-dev` (no mezclar con 4.0) en CI y documentación de empaquetado.
   - **macOS:** Fase 1 define explícitamente si se distribuye **sin** *App Sandbox* (solo *Hardened Runtime* para notarización) o **con** *App Sandbox*; los *entitlements* finales **DEBEN** fijarse antes de publicar instaladores.
   - **Windows:** Las peticiones HTTPS de `native.net` en Fase 1 respetan `HTTPS_PROXY`/`ALL_PROXY`; la integración con proxies WinINET/PAC/WPAD queda documentada como limitación conocida hasta Fase 2.

---

## 4. Subsistema Nativo de Datos: `native.sqlite`

### 4.1 Justificación y Arquitectura

El módulo `sqlite3` compilado dentro de Pyodide utiliza `MEMFS`/`IDBFS`, sujeto a volatilidad, cuotas del WebView y el límite de direccionamiento de 32 bits (`wasm32`). Por ello, `sqlite3` interno **PUEDE** usarse solo para cachés efímeras en memoria; toda persistencia real **DEBE** usar `native.sqlite`.

- **Motor:** `rusqlite` con característica `bundled`, extensiones `FTS5` y `JSON1` activadas.
- **Concurrencia (Fase 1):** Una conexión serializada por base de datos abierta dentro de `tokio::task::spawn_blocking`. (Un pool `r2d2` lector/escritor queda diferido a Fase 2 solo si se mide contención real.)
- **Configuración obligatoria al abrir cada `.db`:**
  - `PRAGMA journal_mode = WAL;`
  - `PRAGMA synchronous = NORMAL;`
  - `PRAGMA foreign_keys = ON;`
  - `PRAGMA busy_timeout = 5000;`
  - `PRAGMA trusted_schema = OFF;`
  - `PRAGMA max_page_count = <cuota_en_paginas>;` (calculado desde `max_size_mb` antes de cada apertura).

### 4.2 Restricciones de Seguridad y Límites de Recursos

- **Parámetros enlazados obligatorios:** La API acepta `sql` y `args` por separado. Los módulos **NO DEBEN** interpolar entradas no confiables dentro de la cadena `sql`.
- **Bloqueos en `Connection::authorizer`:** El *authorizer* nativo de SQLite **DEBE** rechazar:
  - `ATTACH DATABASE` y `DETACH DATABASE`.
  - Carga de extensiones (`load_extension`).
  - `VACUUM INTO` (evita escritura arbitraria de archivos en disco).
  - `PRAGMA` no incluidos en lista blanca interna (solo `user_version` es actualizado internamente por el método `migrate()` en Rust).
- **Límites de ejecución y memoria:**
  - `SQLITE_LIMIT_LENGTH` acotado (por defecto 16 MB por valor/sentencia).
  - `progress_handler` conectado al `CancellationToken` y a un *timeout* por sentencia (por defecto 5.000 ms), llamando a `sqlite3_interrupt` si se excede.
- **Modo solo lectura:** Si el permiso es `read_only`, la conexión **DEBE** abrirse con `OpenFlags::SQLITE_OPEN_READ_ONLY`.
- **Límite IPC en `query`:** Máximo por defecto de **1.000 filas** o **2 MB serializados** por respuesta, devolviendo `"truncated": true` para paginar (`LIMIT`/`OFFSET` o *keyset*).
- **`query` con `RETURNING`:** Se rechaza salvo que la conexión tenga permiso `read_write` y la operación sea una lectura/escritura controlada; en general se recomienda usar `execute` para sentencias de escritura.

### 4.3 Contrato de Métodos de `native.sqlite`

| Método IPC (`native.sqlite`) | Método `host_sdk` | Parámetros | Respuesta | Descripción |
| --- | --- | --- | --- | --- |
| `open` | `host.sqlite(alias).open()` | `{ db }` | `{ version, size_bytes, mode }` | Abre/crea la base asignada al alias y devuelve `PRAGMA user_version`. (Opcional: los demás métodos también abren la base automáticamente.) |
| `query` | `.query(sql, args?, max_rows?)` | `{ db, sql, args?, max_rows? }` | `{ columns, rows, truncated }` | Ejecuta `SELECT` parametrizado. |
| `execute` | `.execute(sql, args?)` | `{ db, sql, args? }` | `{ changes, last_insert_rowid }` | Ejecuta `INSERT`, `UPDATE` o `DELETE`. |
| `transaction` | `.transaction(statements)` | `{ db, statements: [{ sql, args? }] }` | `{ results: [...] }` | Ejecuta un lote atómico en `BEGIN IMMEDIATE ... COMMIT` sin mantener transacciones abiertas entre turnos IPC. |
| `migrate` | `.migrate(target_version, migrations)` | `{ db, target_version, migrations: [{ version, sql }] }` | `{ applied_versions, current_version }` | Respalda el `.db` en `backups/`, aplica migraciones ordenadas en transacción y actualiza `PRAGMA user_version`. |
| `backup` | `.backup(label?)` | `{ db, label? }` | `{ backup_id, created_at, size_bytes }` | Crea copia consistente usando la API online backup de SQLite. |
| `export_file` | `.export_file(format, table?)` | `{ db, format: "sqlite" \| "csv" \| "jsonl", table? }` | `{ exported: true, cancelled? }` | Usa el helper interno de diálogo "Guardar como..." + escritura atómica. Para `"csv"`/`"jsonl"`, `table` **DEBE** especificarse (si falta devuelve `E_INVALID_PARAMS`). |
| `export_snapshot` | `.export_snapshot()` | `{ db }` (canal binario) | `ArrayBuffer` (bytes `.db`) | Opcional para bases menores a 15 MB que requieran lectura síncrona temporal en Pyodide. |

---

## 5. Subsistema Nativo de Informes PDF: `native.typst` (Fase 1)

### 5.1 Alcance y Compilación Aislada (`PlatformWorld`)

En Fase 1, `native.typst` utiliza la familia oficial de crates Typst con versión fijada **`>= 0.14`** (`typst`, `typst-layout`, `typst-pdf`, `typst-svg`, `typst-render`, `typst-kit`) ejecutada dentro de `tokio::task::spawn_blocking` con `CancellationToken`.

- **Estándar PDF de Fase 1:** `"1.7"` (valor único garantizado con `tagged: true` por defecto). Los estándares PDF/A (`a-2b`, `a-3b`, `a-4`), PDF/UA-1 y tickets térmicos (`ticket-80mm`, `ticket-58mm`) quedan diferidos a Fase 2.
- **Tamaños de papel de Fase 1:** `a4`, `a4-landscape`, `us-letter`, `us-letter-landscape`.
- **Fuentes estáticas OFL embebidas:** Solo archivos de fuente estáticos por peso (`Regular`, `Bold`, `Italic`, `BoldItalic`), evitando fuentes variables.
- **`PlatformWorld` (implementando `typst::World`):** Sin acceso a disco ni red. Resuelve únicamente:
  - `/_ctx/data.json`: buffer en memoria con `params.data`.
  - `/_ctx/meta.json`: perfil (`"default"`), fecha, idioma y tamaño de papel efectivo.
  - `@platform/...`: plantillas base embebidas en el binario del host.
  - `/` (raíz del módulo): `modules/<module_id>/versions/<version>/templates/` (rechaza `..` y enlaces simbólicos externos con `E_PERMISSION_DENIED`).
- **Límites operativos por defecto:** JSON de entrada **10 MB**, **250 páginas** por documento, **512 KB** por página SVG en `render_preview` (si una página supera ese límite, se degrada a PNG vía `typst-render`) y `timeout_ms = 10000`.
- **Fecha reproducible:** `options.fixed_date` (ISO `YYYY-MM-DD`) permite fijar `today()`.

### 5.2 Plantillas Estándar de Fase 1 (`@platform/*`)

Todas las referencias de plantilla usan identificador con versión explícita (por ejemplo `"@platform/report:1.0"`):

1. **`@platform/report:1.0` — Esquema JSON esperado:**
   ```json
   {
     "title": "Resumen Mensual",
     "subtitle": "Diciembre 2026",
     "kpis": [{ "label": "Total", "value": "$ 42.50" }],
     "sections": [
       { "heading": "Detalle", "body": "Texto opcional.", "table": { "columns": ["Fecha", "Concepto"], "rows": [["2026-12-01", "Internet"]] } }
     ]
   }
   ```
2. **`@platform/table:1.0` — Esquema JSON esperado:**
   ```json
   {
     "title": "Historial de Gastos",
     "columns": ["Fecha", "Concepto", "Categoría", "Monto"],
     "align": ["left", "left", "left", "right"],
     "rows": [["2026-12-01", "Internet", "Servicios", "42.50"]]
   }
   ```

Las plantillas `@platform/receipt:1.0` y `@platform/letter:1.0` y la personalización `print_profile.json` pasan a Fase 2.

### 5.3 Contrato de Métodos de `native.typst`

| Método IPC (`native.typst`) | Método `host_sdk` | Parámetros | Respuesta | Descripción |
| --- | --- | --- | --- | --- |
| `list_templates` | `host.reports.list_templates()` | `{}` | `{ platform: [...], module: [...] }` | Lista plantillas `@platform/*` y `templates/*.typ` del módulo. |
| `render_preview` | `.preview(template, data, options?, page_range?)` | `{ template, data, options?, page_range? }` | `{ page_count, pages: [{ index, format: "svg" \| "png", content }], warnings: [...] }` | Compila y devuelve páginas para vista previa paginada (ej. `page_range: [1, 10]`). |
| `render_pdf` | `.render_pdf(template, data, options?)` | `{ template, data, options? }` (canal binario) | `ArrayBuffer` (bytes PDF) | Devuelve bytes PDF (solo hasta 15 MB). |
| `export_pdf` | `.export_pdf(template, data, suggested_name, options?)` | `{ template, data, suggested_name, options? }` | `{ exported: true, cancelled?, page_count?, size_bytes? }` | Compila y guarda mediante el helper interno "Guardar como..." con escritura atómica. |

**Estructura de `options` (Fase 1):**

```json
{
  "title": "Resumen Mensual de Gastos",
  "paper": "a4",
  "standard": "1.7",
  "tagged": true,
  "fixed_date": null,
  "locale": "es-419"
}
```

**Impresión en Fase 1:** El modal uniforme de vista previa ofrece **Guardar PDF** (`export_pdf`) y **Abrir en visor del sistema** (para imprimir usando el diálogo nativo del lector PDF del SO). Un backend propio `print_native` (`PrintTransport`) queda diferido a Fase 2 porque Tauri v2 no ofrece una API multiplataforma de impresión de PDF.

---

## 6. Subsistemas Nativos Aislados: `native.net` y `native.files` (Fase 1)

### 6.1 `native.net` — Acceso HTTPS Aislado

- **Motor:** `reqwest` compilado con `rustls-tls` y verificación de certificados raíz del SO (`rustls-platform-verifier`). Prohibido deshabilitar validación TLS.
- **Esquema permitido:** Únicamente `https://` con TLS 1.2 o superior. Cualquier otro esquema (`http://`, `file://`, `ftp://`, `data://`) devuelve `E_UNSUPPORTED_SCHEME`.
- **Lista blanca de hosts (`allowed_hosts`):**
  - Acepta dominios exactos (`"api.dolarapi.com"`) o comodines de **un solo nivel de subdominio** (`"*.servicios-ejemplo.org"`, que coincide con `a.servicios-ejemplo.org` pero no con `servicios-ejemplo.org` ni con `a.b.servicios-ejemplo.org`).
  - El comodín global `"*"` y los comodines sobre sufijos públicos (`"*.com"`, `"*.org"`, `"*.github.io"`, validados contra la *Public Suffix List*) **DEBEN** rechazarse al validar `module.toml`.
- **Defensa anti-SSRF y *DNS Rebinding*:** Antes de abrir el socket TCP, Rust resuelve el dominio, normaliza direcciones IPv6 mapeadas a IPv4 (`::ffff:a.b.c.d`) y bloquea **todos** los rangos RFC 6890 no globales, incluyendo:
  - IPv4: `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `224.0.0.0/4`, `240.0.0.0/4`.
  - IPv6: `::/128`, `::1/128`, `::ffff:0:0/96`, `64:ff9b::/96`, `fc00::/7`, `fe80::/10`, `ff00::/8`.
  - La IP validada se fija en el resolver para esa conexión.
- **Control de redirecciones:** Máximo **5 saltos** con `redirect::Policy::custom`. Cada destino se re-valida contra esquema `https://`, `allowed_hosts` y anti-SSRF. Si cambia el origen (`scheme + host + port`), Rust **DEBE** eliminar `Authorization`, `Proxy-Authorization`, `Cookie` y cualquier cabecera inyectada por perfiles de autenticación (Fase 2).
- **Límites operativos (Fase 1):**
  - `max_request_bytes`: **2 MB**.
  - `max_response_bytes`: **5 MB** (configurable en manifiesto hasta **10 MB**).
  - `timeout_ms`: **15.000 ms** por defecto (máximo **60.000 ms**).
  - Concurrencia global acotada por módulo (por defecto 4 peticiones simultáneas en vuelo) y a nivel host (16 en vuelo).
  - `User-Agent: paltaforma/<host_version> (<module_id>)`; sin almacén de cookies compartido.

| Método IPC (`native.net`) | Método `host_sdk` | Parámetros | Respuesta | Descripción |
| --- | --- | --- | --- | --- |
| `request` | `host.net.request(method, url, ...)` (alias `.get()`, `.post()`) | `{ method, url, headers?, query?, body?, response_type: "json" \| "text" \| "bytes", timeout_ms? }` | `{ status, headers, data, final_url }` | Ejecuta petición HTTPS validada. Si `response_type = "bytes"`, usa `capability_call_binary`. |
| `download_and_save` | `.download_and_save(url, suggested_name, ...)` | `{ url, suggested_name, allowed_extensions?, timeout_ms? }` | `{ saved: true, cancelled?, size_bytes? }` | Abre el helper "Guardar como..." y descarga por *streaming* con escritura atómica sin cargar el archivo en Pyodide (tope por defecto 50 MB). |
| `check_host` | `.check_host(url)` | `{ url }` | `{ allowed, offline }` | Evalúa la política local sin iniciar conexión de red. |

*(La caché condicional `net_cache`, `allow_user_urls`, `auth_profiles`, `download_temp` y el rate limiting token-bucket pasan a Fase 2.)*

### 6.2 `native.files` — Acceso Local por Patrón *Powerbox*

`native.files` usa `tauri-plugin-dialog` y un registro en memoria `FileHandleStore` aislado por `(module_id, profile_id)`.

- **Solo *handles* efímeros en Fase 1:** Ningún método acepta rutas absolutas desde Python. Los tokens `file_handle` (`fh_...`) y `write_handle` (`wh_...`) tienen un TTL de **30 minutos** renovable por uso y se revocan al cerrar la instancia o revocar el permiso.
- **Validación en doble capa (diálogo + Rust):** Al elegir un archivo, Rust verifica:
  1. Extensión permitida en `[permissions.files].read_extensions` / `write_extensions`.
  2. Rechazo de archivos especiales/dispositivos y enlaces simbólicos que apunten fuera de la selección esperada.
  3. Tamaño `<= max_file_size_mb` (por defecto **25 MB**).
  4. Firma binaria (*magic bytes*) para PDF (`%PDF-`), PNG, JPEG y ZIP/XLSX. Si un archivo SVG fuera permitido en un futuro recurso, **DEBE** pasar por un sanitizador con lista blanca (prohibiendo `<script>`, atributos `on*`, `<foreignObject>`, DTD/XXE y referencias `href` externas).
- **Cuotas y escritura atómica (`write_handle`):**
  - `write_text` y `write_bytes` **DEBEN** validar que el tamaño acumulado no supere `max_file_size_mb` (devolviendo `E_QUOTA_EXCEEDED`).
  - `commit_save` escribe a un archivo temporal **en el mismo directorio destino**, ejecuta `sync_all()` y realiza `rename` atómico. Si por restricciones del sistema el staging se originó en otro filesystem y `rename` falla con `EXDEV`, Rust realiza copia verificada a temporal en destino + `sync_all()` + `rename` atómico antes de borrar el temporal de origen.
- **Truncado UTF-8 en `read_text`:** Si `max_bytes` cae en medio de una secuencia UTF-8 multibyte, Rust **DEBE** retroceder al último límite válido de *codepoint* y devolver `"truncated": true`.
- **Helper interno compartido de "Guardar como...":** `native.sqlite::export_file`, `native.typst::export_pdf` y `native.net::download_and_save` reutilizan una única función interna en Rust (`save_dialog_atomic`).

| Método IPC (`native.files`) | Método `host_sdk` | Parámetros | Respuesta | Descripción |
| --- | --- | --- | --- | --- |
| `pick_open` | `host.files.pick_open(...)` | `{ multiple?, extensions?, title?, max_bytes? }` | `{ cancelled, files: [{ file_handle, display_name, extension, size_bytes, mime_guess }] }` | Abre selector nativo de lectura y devuelve *handles* validados. |
| `pick_save` | `.pick_save(suggested_name, ...)` | `{ suggested_name, extensions?, title? }` | `{ cancelled, write_handle?, display_name? }` | Abre diálogo "Guardar como..." y devuelve un `write_handle` de un solo commit. |
| `stat` | `.stat(file_handle)` | `{ file_handle }` | `{ display_name, extension, size_bytes, mime_guess, mode, expires_at }` | Metadatos seguros (nunca rutas físicas). |
| `read_text` | `.read_text(file_handle, ...)` | `{ file_handle, encoding?, max_bytes? }` | `{ text, truncated }` | Lee texto acotado por `max_bytes` respetando límites UTF-8. |
| `read_bytes` | `.read_bytes(file_handle, ...)` | `{ file_handle, offset?, length? }` (canal binario) | `ArrayBuffer` | Lee un bloque binario (fragmento máximo por defecto 2 MB). |
| `write_text` | `.write_text(write_handle, text, ...)` | `{ write_handle, text, append? }` | `{ written_bytes }` | Escribe texto al archivo temporal del `write_handle` respetando la cuota. |
| `write_bytes` | `.write_bytes(write_handle, data, ...)` | `{ write_handle, data, offset? }` (canal binario) | `{ written_bytes }` | Escribe bytes binarios al staging del `write_handle`. |
| `commit_save` | `.commit_save(write_handle)` | `{ write_handle }` | `{ saved: true, size_bytes }` | Aplica `sync_all()` + `rename` atómico y consume el `write_handle`. |
| `release` | `.release(file_handle)` | `{ file_handle }` (o `write_handle`) | `{ released: true }` | Libera anticipadamente el *handle* y elimina su archivo temporal si existe. |

*(Las carpetas persistentes `folder_id` con `cap-std`/bookmarks, el espacio privado `private_storage_mb`, `copy_to_profile_asset` y *Drag & Drop* pasan a Fases 2 y 3.)*

---

## 7. Módulos Nativos *In-Tree* (`NativePlugin`)

### 7.1.1 Interfaz Rust Obligatoria

Los módulos nativos de Fase 1 son `native.sqlite`, `native.typst`, `native.net`, `native.files` y `native.host` (utilidades de UI/configuración del host).

```rust
use async_trait::async_trait;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::PathBuf;
use tokio_util::sync::CancellationToken;

/// Permisos efectivos concedidos a (module_id, profile_id), leídos de permissions.db.
pub struct GrantedScopes {
    pub sqlite: BTreeMap<String, SqliteScope>,
    pub typst: Option<TypstScope>,
    pub net: Option<NetScope>,
    pub files: Option<FilesScope>,
}

/// Representación legible para el diálogo de consentimiento al instalar un módulo.
pub struct HumanReadablePermission {
    pub capability_id: String,
    pub summary: String,
}

/// Error estructurado devuelto al CapabilityBroker (nunca expone rutas absolutas ni secretos).
pub struct PluginError {
    pub code: &'static str,
    pub message: String,
    pub recoverable: bool,
    pub details: Option<Value>,
}

pub struct CallContext {
    pub request_id: String,
    pub module_id: String,
    pub profile_id: String,
    pub module_version_dir: PathBuf,
    pub profile_data_dir: PathBuf,
    pub granted_scopes: GrantedScopes,
    pub cancellation_token: CancellationToken,
}

#[async_trait]
pub trait NativePlugin: Send + Sync {
    fn id(&self) -> &'static str;
    fn api_version(&self) -> &'static str;
    fn validate_permission_schema(
        &self,
        raw_permissions: &toml::Value,
    ) -> Result<Vec<HumanReadablePermission>, PluginError>;
    async fn dispatch(
        &self,
        ctx: &CallContext,
        method: &str,
        params: Value,
    ) -> Result<Value, PluginError>;
    async fn on_instance_unload(
        &self,
        module_id: &str,
        profile_id: &str,
    ) -> Result<(), PluginError>;
}
```

### 7.1.2 Requisitos para Módulos *In-Tree*

1. Operaciones de I/O bloqueante o intensivas en CPU **DEBEN** ejecutarse en `tokio::task::spawn_blocking`.
2. Los permisos **DEBEN** validarse al instalar (`validate_permission_schema`) y en cada `dispatch`.
3. Las operaciones que puedan superar 500 ms **DEBEN** respetar `ctx.cancellation_token`.
4. Los mensajes de error **NO DEBEN** filtrar rutas absolutas del SO, cabeceras de autorización ni trazas internas.
5. Las pruebas unitarias **DEBEN** cubrir denegación de permisos, cuotas excedidas, cancelación, anti-SSRF/DNS *rebinding* (`native.net`), *magic bytes*/TTL/cuotas de escritura (`native.files`) y bloqueo de `VACUUM INTO` (`native.sqlite`).

### 7.1.3 Contrato de `native.host` (`host.ui` y `host.app`)

| Método IPC (`native.host`) | Método `host_sdk` | Parámetros | Respuesta | Descripción |
| --- | --- | --- | --- | --- |
| `ui_progress` | `host.ui.progress(fraction, message)` | `{ fraction: 0.0..1.0, message }` | `{ ok: true }` | Actualiza la barra de progreso de la tarea activa. |
| `ui_notify` | `host.ui.notify(level, message)` | `{ level: "info" \| "success" \| "warning" \| "error", message }` | `{ ok: true }` | Muestra una notificación no bloqueante en el marco del host. |
| `app_profile_name` | `host.app.profile_name()` | `{}` | `{ profile_id, label }` | Devuelve el perfil activo (`"default"` / `"Principal"` en Fase 1). |
| `app_settings_get` | `host.app.settings_get(key, default?)` | `{ key, default? }` | `{ value }` | Lee una preferencia de `app_settings.json`. |
| `app_settings_set` | `host.app.settings_set(key, value)` | `{ key, value }` | `{ ok: true }` | Escribe una preferencia validada en `app_settings.json`. |
| `app_ui_state_get` | `host.app.ui_state_get(key, default?)` | `{ key, default? }` | `{ value }` | Lee estado de interfaz de `ui_state.json`. |
| `app_ui_state_set` | `host.app.ui_state_set(key, value)` | `{ key, value }` | `{ ok: true }` | Persiste filtros/vista básica en `ui_state.json`. |

---

## 8. Módulos Python y Mapeo Canónico de `host_sdk`

### 8.1 Estructura del Paquete (`.zip`)

```text
org.ejemplo.gestor-gastos-1.0.0.zip
├── module.toml              # Manifiesto obligatorio
├── main.py                  # Punto de entrada declarado en `entry`
├── templates/               # Opcional: plantillas Typst propias (*.typ)
│   └── detalle_gastos.typ
├── assets/                  # Opcional: ícono PNG (o SVG sanitizado) <= 128 KB
│   └── icon.png
└── src/                     # Opcional: submódulos Python adicionales
    └── logic.py
```

**Protección al extraer `.zip`:** El instalador en Rust **DEBE** rechazar archivos que superen **10 MB** comprimidos, **50 MB** descomprimidos, **1.000 entradas**, relación de compresión superior a `100:1`, entradas con `..`/rutas absolutas (*zip-slip*) o enlaces simbólicos. En Fase 1, al instalar un `.zip` local sin firma, el host **DEBE** mostrar una advertencia explícita antes de solicitar permisos.

### 8.2 Manifiesto `module.toml` (Esquema Fase 1)

```toml
[module]
id = "org.ejemplo.gestor-gastos"      # Obligatorio. Reverse-domain ASCII [a-z0-9.-]
name = "Gestor de Gastos"
summary = "Registra gastos, importa CSV, consulta cotizaciones e imprime PDF."
category = "Finanzas personales"
keywords = ["gastos", "csv", "pdf"]
version = "1.0.0"                     # SemVer estricto
author = "Equipo Ejemplo"
license = "MIT"
min_host_version = "1.6.0"            # Alineado con esta especificación
entry = "main.py"
icon = "assets/icon.png"

[runtime]
python_api = "3.12"
# Wheels puros `py3-none-any` o paquetes incluidos en el lockfile exacto de Pyodide del host
# (ej. pydantic v2 incluye pydantic-core compilado para wasm32 en el lockfile fijado)
dependencies = [
    "pydantic>=2.7,<3.0",
    "python-dateutil>=2.9"
]

[typst]
platform_core_version = "1.0"
default_paper = "a4"                  # "a4" | "us-letter"

[ui]
mode = "declarative"

[permissions.sqlite.principal]
mode = "read_write"                   # "read_only" | "read_write"
max_size_mb = 200                     # Rango permitido: 1..2048 MB
description = "Almacena tus gastos y categorías de forma local."

[permissions.typst]
enabled = true
allow_custom_templates = true
allowed_standards = ["1.7"]
description = "Genera informes en PDF listos para imprimir."

[permissions.net]
allowed_hosts = ["api.dolarapi.com"]  # Exacto o *.subdominio (sin "*" ni sufijos públicos)
allowed_methods = ["GET"]
max_response_mb = 5                   # Tope <= 10 MB
max_download_mb = 50                  # Tope <= 100 MB
description = "Consulta cotizaciones por HTTPS."

[permissions.files]
read_extensions = [".csv", ".txt"]
write_extensions = [".csv", ".md", ".pdf"]
max_file_size_mb = 25
description = "Permite elegir extractos para importar y guardar reportes."
```

### 8.3 Tabla Canónica de Mapeo (`module.toml` -> Rust -> Python)

| Clave en `module.toml` | Capacidad Rust (`CapabilityRequest.capability`) | Espacio de nombres Python (`host_sdk` importado como `host`) |
| --- | --- | --- |
| `[permissions.sqlite.<alias>]` | `native.sqlite` | `host.sqlite(alias)` |
| `[permissions.typst]` | `native.typst` | `host.reports` |
| `[permissions.net]` | `native.net` | `host.net` |
| `[permissions.files]` | `native.files` | `host.files` |
| *(siempre disponible)* | `native.host` | `host.ui`, `host.app` |

### 8.4 Requisitos de Módulos Python y `main.py`

1. **Dependencias compatibles con Pyodide:** Solo paquetes `py3-none-any` puros o paquetes compilados incluidos exactamente en el *lockfile* de Pyodide del host (por ejemplo `pydantic` v2, que depende de `pydantic-core` compilado a `wasm32`). **NO DEBEN** usarse librerías HTTP directas (`requests`, `httpx`, `urllib.request`, `pyfetch`), `subprocess`, `multiprocessing`, `ctypes` ni `socket`.
2. **Funciones exportadas (`async def`):** Un módulo **PUEDE** implementar y exportar únicamente funciones `async def` de la siguiente lista: `init`, `get_ui_schema`, `run_action`, `get_settings_schema`, `on_settings_changed`, `on_unload`. En bucles largos **DEBE** ceder control con `await asyncio.sleep(0)`.
3. **Esquema SQLite versionado:** Todo cambio de esquema **DEBE** ejecutarse mediante `host.sqlite(alias).migrate(...)` dentro de `init()`.
4. **Identificador de archivo consistente:** El campo del token de archivo **DEBE** llamarse `file_handle` en todo contrato (tanto en `pick_open` como en `x-ui: "file-picker"`).
5. **Rendimiento y memoria:** Objetivo de memoria del Worker `< 256 MB` y arranque en frío `< 4 s` en equipo de referencia (CPU x86_64/ARM64 de 4 núcleos, 8 GB RAM, SSD, con Pyodide y *wheels* ya en caché local). Se recomienda cachear el módulo WebAssembly compilado en el shell para reducir arranques subsecuentes.

```python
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
        file_handle = payload["archivo"]["file_handle"]
        try:
            content = await host.files.read_text(file_handle, max_bytes=2_000_000)
            lineas = max(0, len(content["text"].splitlines()) - 1)
            return {
                "type": "notification",
                "level": "info",
                "message": f"Archivo leído ({lineas} filas detectadas).",
            }
        finally:
            await host.files.release(file_handle)

    if action == "consultar_usd":
        resp = await host.net.get(
            "https://api.dolarapi.com/v1/dolares/oficial",
            response_type="json",
        )
        return {
            "type": "notification",
            "level": "info",
            "message": f"USD Oficial venta: {resp['data']['venta']}",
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
        result = await db.query(
            "SELECT fecha, concepto, categoria, monto FROM gastos ORDER BY fecha DESC LIMIT 200",
        )
        return {
            "type": "document_preview",
            "template": "@platform/table:1.0",
            "suggested_name": "gastos.pdf",
            "data": {
                "title": "Historial de Gastos",
                "columns": result["columns"],
                "align": ["left", "left", "left", "right"],
                "rows": result["rows"],
            },
            "options": {"title": "Historial de Gastos", "paper": "a4"},
        }

    raise ValueError(f"Acción desconocida: {action}")

async def get_settings_schema() -> dict | None:
    return None

async def on_settings_changed(settings: dict) -> None:
    pass

async def on_unload() -> None:
    pass
```

---

## 9. Aplicaciones Individuales, UI Declarativa y Respaldos (Fase 1)

### 9.1 Ciclo de Vida, Lanzador y Marco del Host

- **Identidad en Fase 1:** Cada aplicación instalada corre con una única instancia activa para `(module_id, "default")`.
- **Lanzador:** Vista inicial con tarjetas (ícono, nombre, resumen, estado `Activa`/`Cerrada`), buscador por texto y botón *"Instalar paquete (.zip)"*.
- **Marco del host por aplicación abierta:**
  - Botón **Apps** (volver al lanzador).
  - Indicador simple de permisos (local / dominios HTTPS autorizados).
  - Menú **Mis datos** (crear respaldo `.appbackup`, restaurar, exportar `.db`/`.csv`/`.jsonl`/`.pdf`).
  - Menú **Ajustes** (preferencias propias de la app y revocación de permisos).
  - Barra de progreso y botón **Cancelar** enlazados a `host.ui.progress()` y `CancellationToken`.
- **Resiliencia básica:** Si un Worker no responde al *heartbeat* o falla al iniciar (incluido OOM detectado como terminación inesperada del Worker), el host marca la instancia con error y ofrece **Reintentar**, **Restaurar respaldo** o **Exportar datos desde Rust**.
- **Desinstalación guiada:** Ofrece *"Quitar aplicación y conservar mis datos"* (opción predeterminada) o *"Borrar aplicación y todos sus datos"*, revocando siempre los permisos asociados.

### 9.2 Respaldo Portable `.appbackup` (Fase 1 — ZIP Plano)

```text
gestor-gastos-default-2026-12-23.appbackup (archivo ZIP)
├── backup.json              # module_id, module_version, schema_versions, created_at, host_version, sha256
├── manifest.toml            # Copia de module.toml
├── app_settings.json        # Preferencias propias de la aplicación
├── ui_state.json            # Estado de interfaz
└── db/
    └── <alias>.db           # Copias consistentes vía API online backup de SQLite
```

El campo identificador en `backup.json` **DEBE** ser `module_id` (no `app_id`). Al restaurar, el host valida `module_id`, hashes SHA-256 y crea una copia automática del estado previo antes de reemplazar archivos.

### 9.3 Interfaz Declarativa y `document_preview`

Controles de entrada soportados sobre JSON Schema: texto, número, fecha, selector simple/múltiple, área de texto, booleano y `x-ui: "file-picker"` (entrega `{ file_handle, display_name, extension, size_bytes, mime_guess }`, mostrando solo nombre base, extensión y tamaño).

Componentes de salida soportados: `markdown`, `table` (búsqueda, ordenación, paginación y botón *"Imprimir tabla"* vía `@platform/table:1.0`), `cards`, `key_value`, `notification` y `document_preview`:

```json
{
  "type": "document_preview",
  "template": "@platform/table:1.0",
  "suggested_name": "gastos.pdf",
  "data": { "title": "Historial", "columns": [], "rows": [] },
  "options": { "title": "Historial", "paper": "a4", "standard": "1.7", "tagged": true }
}
```

### 9.4 Resumen de Referencia: `org.ejemplo.gestor-gastos`

- **Identidad:** `module_id`: `org.ejemplo.gestor-gastos` · Categoría: *Finanzas personales*.
- **Permisos Fase 1:** `sqlite.principal` (`read_write`, 200 MB), `typst` (`@platform/table:1.0` y `templates/`), `net` (`GET` a `api.dolarapi.com`), `files` (lectura `.csv`, `.txt` hasta 25 MB; escritura `.csv`, `.md`, `.pdf`).
- **Vistas Fase 1:** `registrar` (formulario), `importar` (`file-picker` CSV) e `historial` (tabla paginada con acciones *"Cotización USD"* e *"Informe PDF"*).
- **Modo offline:** Todas las operaciones locales (alta, lectura, importación CSV y exportación PDF) siguen disponibles sin conexión.
- **Respaldo:** `gestor-gastos-default-YYYY-MM-DD.appbackup` y exportación a `.csv`/`.jsonl`/`.pdf`.

---

## 10. CI/CD de Fase 1

En Fase 1 existe **un único flujo de GitHub Actions** (`ci-host.yml`), propiedad del mantenedor del repositorio `paltaforma`:

1. **Matriz:** `windows-latest` (`x86_64`), `macos-latest` (`aarch64`, `x86_64`) y `ubuntu-22.04` (`x86_64` con `libwebkit2gtk-4.1-dev`).
2. **Checks:** `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test` (incluyendo suite de `CapabilityBroker`, `instance_token`, `native.sqlite` `VACUUM INTO`/cuotas, `native.net` anti-SSRF IPv4/IPv6/redirecciones y `native.files` cuotas/*magic bytes*/UTF-8/atomic save) y tests del frontend/proxy `postMessage`.
3. **Empaquetado de prueba:** Compilación de artefactos de host sin automatizar todavía certificados de firma ni registros remotos (ver Fase 2).

---

## 11. Checklist de Criterios de Aceptación (Fase 1)

### 11.1 Host y Subsistemas Nativos

- [ ] El Worker no invoca Tauri `invoke` directo; todo IPC pasa por el proxy `postMessage` con `instance_token` emitido en Rust.
- [ ] `capability_call_binary` implementa el encabezado `[uint32 LE len][JSON][bytes]` con `ArrayBuffer` transferible y tope por defecto de 2 MB en streaming.
- [ ] Cabeceras HTTP `Content-Security-Policy` emitidas por superficie (shell y Worker), permitiendo carga local de Pyodide y bloqueando red externa.
- [ ] `config/settings.json` no almacena claves ni secretos.
- [ ] `native.sqlite` bloquea `VACUUM INTO`, `ATTACH`, `DETACH` y `load_extension`; aplica `max_page_count`, `SQLITE_LIMIT_LENGTH`, `progress_handler`/`interrupt` y consultas parametrizadas obligatorias.
- [ ] `native.net` aplica solo HTTPS (TLS 1.2+), lista blanca sin `*` ni sufijos públicos, bloqueo RFC 6890 IPv4/IPv6 completo (incluido `::ffff:0:0/96`), DNS *pinning* y eliminación de cabeceras de autenticación en redirecciones cross-origin.
- [ ] `native.files` aplica *handles* opacos `file_handle`/`write_handle`, TTL de 30 min, cuota en escritura, *magic bytes*, truncado UTF-8 seguro y `commit_save` atómico (incluyendo fallback `EXDEV`).
- [ ] `native.typst` (`>= 0.14`) compila en `PlatformWorld` aislado en PDF 1.7 (`a4`/`us-letter`), con tope por página SVG y degradación a PNG.

### 11.2 Módulos Python y Aplicación Piloto

- [ ] `module.toml` válido con `min_host_version = "1.6.0"` y dependencias verificadas contra el *lockfile* de Pyodide o *wheels* `py3-none-any`.
- [ ] La extracción de `.zip` aplica límites anti *zip-bomb* / *zip-slip* y muestra aviso de confianza para paquetes locales sin firma.
- [ ] `file_handle` y `module_id` usados de forma consistente en API, UI declarativa y `.appbackup`.
- [ ] Esquema SQLite gestionado con `migrate()` y `run_action` 100% asíncrono.
- [ ] Respaldo/restauración `.appbackup` (ZIP plano con SHA-256), exportación abierta (`.db`/`.csv`/`.jsonl`/`.pdf`) y modo offline verificados.
- [ ] Arranque `< 4 s` en equipo de referencia con caché local.

---

## Apéndice A: Roadmap por Fases (Fase 2 y Fase 3 — No Normativo)

Las capacidades siguientes quedan **diferidas fuera de Fase 1**. Antes de implementar cualquiera de ellas **DEBE** redactarse su sección o RFC específico con contratos y criterios de prueba propios.

### Fase 2: Expansión

- **Perfiles múltiples concurrentes y ciclo de vida avanzado:** Múltiples `profile_id` simultáneos por `module_id`, límite de *warm workers*, suspensión por inactividad (desacoplando el TTL de `file_handle` de formulario de la suspensión del Worker), *watchdog* con modo seguro y actualización con rollback atómico por perfil (incluyendo `manifest.toml` y `app_settings.json`).
- **`native.sqlite`:** Pool `r2d2` (solo si se mide contención).
- **`native.typst`:** `render_from_sqlite` (forzando `SQLITE_OPEN_READ_ONLY` + topes de filas/bytes y `allow_sqlite_direct`), `print_profile.json` (membrete/logo), plantillas `@platform/receipt:1.0` y `@platform/letter:1.0`, estándares PDF/A (`a-2b`, `a-3b`, `a-4`) y PDF/UA-1 (con validación `standard`/`tagged`), tickets térmicos (`ticket-80mm`, `ticket-58mm`) y abstracción `PrintTransport` para impresión nativa.
- **`native.net`:** `auth_profiles` respaldados en llavero del SO (`keyring` con manejo de fallo si falta Secret Service en Linux), eliminación de cualquier cabecera custom inyectada al redirigir cross-origin, `net_cache` con enum explícito `cache_mode` (`"default" | "prefer_cache_offline" | "no_cache"`), `allow_user_urls` (con código de error explícito al rechazar), `download_temp`, *rate limiting* token-bucket y soporte WinINET/PAC/WPAD en Windows.
- **`native.files`:** `private_storage_mb` (`private_put`/`private_get`/`private_delete` con contratos separados y `E_QUOTA_EXCEEDED`), `copy_to_profile_asset` (con sanitizador SVG de lista blanca) y *Drag & Drop* (considerando diferencias Wayland/X11 en Linux).
- **Respaldos cifrados `.appbackup`:** `XChaCha20-Poly1305` + `Argon2id` definiendo parámetros KDF, *salt*, *nonce*, encabezado versionado, AAD y flujo de contraseña antes de implementarse.
- **Distribución y firmado:** Esquema de `registry.json` firmado con `minisign` (con política de *pinning*, rotación y revocación de claves), `tauri-plugin-updater`, firmado de SO (Authenticode / Developer ID + notarización) y dueño operativo declarado.

### Fase 3: Ecosistema

- **Enlaces externos `paltaforma://`:** Registro en Windows (`HKCU`), macOS (`CFBundleURLTypes`) y Linux (`.desktop` + registro en caliente para AppImage), `single-instance`, cola de `on_launch_params` durante estado `iniciando`, accesos directos de escritorio, gramática normalizada con `&` (por ejemplo: `paltaforma://<slug_o_module_id>[/<view>]?[param1=valor1&param2=valor2]` y `paltaforma://app/<slug_o_module_id>[/<view>]?[param1=valor1&param2=valor2]`). En lugar de validar estáticamente `require_confirmation = false` (indecidible en Python), el `CapabilityBroker` **DEBE** aplicar *tainting* en tiempo de ejecución durante el turno de `on_launch_params`, exigiendo confirmación para escrituras o red saliente.
- **Productividad del shell:** Paleta `Ctrl+K`/`Cmd+K` y menú de bandeja del sistema (*System Tray*).
- **`sandboxed_iframe`:** Vista HTML/JS aislada con `sandbox="allow-scripts"` (origen opaco `'null'`), comunicada exclusivamente por `window.parent.postMessage` (validando `event.source`, IDs de correlación, cuotas de payload y cancelación), nunca por inyección directa de `window.hostBridge`.
- **Carpetas persistentes (`folder_id`):** Con `cap-std` / `O_NOFOLLOW` obligatorio (evitando carreras TOCTOU de `canonicalize()`) y *security-scoped bookmarks* si se habilita *App Sandbox* en macOS.
- **Paquetes Typst `@preview/*`:** Espejo curado y firmado en índice propio del host con verificación SHA-256.
- **Extensiones nativas *out-of-process* (*sidecars*):** Protocolo NDJSON JSON-RPC 2.0 sobre `stdio` con límite estricto de bytes por línea, `sidecars-registry.json`, `sidecar-conformance-cli` y clasificación explícita: o se implementan controles de sandbox del SO (Job Objects/AppContainer, Seatbelt, seccomp/Landlock) o se declaran *binarios firmados de confianza* (no sandboxed).
- **Red local opcional (`allowed_local_hosts`):** Alcance separado con consentimiento explícito para herramientas LAN/intranet (manteniendo bloqueado `169.254.169.254`).
