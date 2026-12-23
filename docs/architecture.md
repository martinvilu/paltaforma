# Arquitectura de `paltaforma` (Fase 1)

Este documento describe la arquitectura implementada en el código de Fase 1 y cómo se conectan el shell WebView, el Worker de Pyodide y el host nativo en Rust.

## 1. Vista de capas

En Tauri v2, las llamadas IPC (`invoke`) existen únicamente en el contexto de la ventana principal del WebView, no dentro de un `DedicatedWorkerGlobalScope`. Por eso todo el tráfico entre Python y Rust atraviesa el proxy del hilo principal:

```text
WebView Principal (TCB: src/main.ts + src/declarative.ts + src/proxy.ts)
  │  postMessage (sin instance_token ni module_id)
  ▼
Dedicated Web Worker (src/worker/pyodide-worker.ts)
  │  Pyodide WASM + host_sdk inyectado (/host.py) + código del módulo (/app_main.py)
  ▼
Proxy en hilo principal (src/proxy.ts)
  │  inyecta instance_token desde Map privado en clausura JS
  │  invoke("capability_call", { request })
  ▼
CapabilityBroker (src-tauri/src/broker.rs)
  │  resuelve (module_id, "default") en Rust
  │  relee GrantedScopes desde config/permissions.json en cada llamada
  │  asigna CancellationToken por request_id
  │  despacha por enum NativeCapability (sin trait dinámico)
  ▼
Módulos Nativos In-Tree (src-tauri/src/plugins/)
  ├── native.sqlite (sqlite.rs)
  ├── native.typst  (typst_pdf.rs)
  ├── native.net    (net.rs)
  ├── native.files  (files.rs)
  └── native.host   (host.rs)
```

## 2. Protocolo IPC (`capability_call` y `capability_cancel`)

Toda capacidad nativa se invoca mediante un único comando JSON en Tauri (`capability_call`), con límite duro de **2 MB** por payload (`MAX_IPC_JSON_BYTES` en [src-tauri/src/broker.rs](../src-tauri/src/broker.rs)):

1. El Worker envía `{ type: "capability_call", request_id, capability, method, params }` al hilo principal por `postMessage`.
2. El proxy busca el `instance_token` correspondiente al Worker en un `Map<WorkerLike, string>` privado, descarta cualquier campo de identidad enviado por el Worker y llama a `invoke("capability_call", { request })`.
3. El `CapabilityBroker` valida el tamaño, resuelve `(module_id, profile_id)` a partir de `instance_token`, lee los permisos vigentes de `config/permissions.json`, registra un `CancellationToken` bajo `request_id` y despacha a la rama correspondiente de `enum NativeCapability`.
4. Si el usuario pulsa **Cancelar** en la barra inferior, el shell llama a `invoke("capability_cancel", { requestId })` y Rust dispara `CancellationToken::cancel()`.
5. La respuesta regresa como `CapabilityResponse` (`{ request_id, ok, data?, error? }`). En Python, `host_sdk` convierte cualquier `ok: false` en `host.HostError`.

## 3. Esquema local `paltaforma-rt`

El protocolo personalizado `paltaforma-rt` ([src-tauri/src/protocol.rs](../src-tauri/src/protocol.rs)) sirve los archivos inmutables del entorno y el código de cada módulo activo sin exponer el sistema de archivos:

- `/pyodide/<ruta>`: archivos verificados en `<app_data_dir>/runtime/pyodide/`.
- `/wheels/<ruta>`: *wheels* verificados en `<app_data_dir>/runtime/wheels_cache/`.
- `/inst/<ephemeral_prefix>/<ruta>`: código del módulo en `<app_data_dir>/modules/<module_id>/versions/<version>/`, validado contra el `ephemeral_prefix` aleatorio (128 bits) emitido al abrir la instancia.

En Tauri v2, la URL base del esquema depende del motor WebView ([resolveRuntimeBaseUrl](../src/proxy.ts)):

| Plataforma | Motor WebView | Origen `paltaforma-rt` |
| --- | --- | --- |
| Windows | WebView2 | `http://paltaforma-rt.localhost` |
| macOS | WKWebView | `paltaforma-rt://localhost` |
| Linux | WebKitGTK 4.1 | `paltaforma-rt://localhost` |

Todas las respuestas emitidas por `protocol.rs` incluyen la cabecera HTTP `Content-Security-Policy` específica para Workers.

## 4. Ciclo de vida de Workers, tope de memoria y *heartbeat*

El gestor [createWorkerProxyManager](../src/proxy.ts) aplica estas reglas:

- **Instancia única por aplicación:** Abrir una app ya activa reutiliza su Worker existente.
- **Tope de 2 Workers activos:** Se mantiene como máximo 1 Worker en primer plano y 1 Worker tibio en segundo plano (`MAX_ACTIVE_WORKERS = 2`). Al abrir una tercera app, el proxy desaloja la app en segundo plano más antigua ejecutando `on_unload()` con un timeout máximo de **2 segundos**, llamando a `worker.terminate()` y liberando el `instance_token` y los `file_handle` en Rust (`unload_module`).
- **Heartbeat:** El shell envía `ping` cada **5 segundos**. Si el Worker no responde `pong` en **15 segundos** (o emite un evento `error` por cierre inesperado/OOM), el shell muestra la barra de recuperación con **Esperar**, **Reiniciar app** y **Restaurar respaldo**.

## 5. Aprovisionamiento inicial (*One-Time Bootstrap*)

El binario embebe [src-tauri/runtime-lock.json](../src-tauri/runtime-lock.json) con la lista cerrada de artefactos de Pyodide y paquetes permitidos (`allowed_packages`):

1. Al iniciar, el shell consulta `bootstrap_status`. Si falta algún archivo o su SHA-256 no coincide, muestra el modal de preparación inicial.
2. `bootstrap_start` ([src-tauri/src/bootstrap.rs](../src-tauri/src/bootstrap.rs)) descarga cada artefacto por HTTPS (TLS 1.2+, validación anti-SSRF con IP fijada), calcula SHA-256 en *streaming*, emite eventos `paltaforma://bootstrap-progress` y mueve cada archivo atómicamente a `runtime/`.
3. Si falla la red, el hash no coincide o el usuario cancela, se elimina el archivo temporal y el usuario puede reintentar. Una vez completado, todas las aplicaciones abren **100% offline**.

## 6. Estructura de directorios en disco

Todo vive bajo `app_data_dir` del sistema operativo ([src-tauri/src/config.rs](../src-tauri/src/config.rs)):

```text
<app_data_dir>/
├── config/
│   ├── settings.json           # Preferencias globales no secretas (tema, idioma, papel)
│   └── permissions.json        # Apps instaladas y permisos aprobados (escritura atómica)
├── runtime/
│   ├── pyodide/                # Runtime core de Pyodide (SHA-256 verificado)
│   └── wheels_cache/           # Wheels permitidos (SHA-256 verificado)
├── temp/
│   └── files/                  # Temporales del host (se limpian al iniciar)
├── modules/
│   └── <module_id>/
│       ├── versions/<version>/ # Código extraído del .zip
│       ├── manifest.toml       # Copia del manifiesto activo
│       └── profiles/default/
│           ├── db/<alias>.db   # Bases SQLite
│           ├── backups/        # Hasta 3 copias previas a migraciones/actualizaciones
│           └── app_settings.json # Preferencias de la app (máx. 256 KB, escritura atómica)
└── logs/
    └── host.log
```

## 7. Respaldos portables (`.appbackup`)

[src-tauri/src/backup.rs](../src-tauri/src/backup.rs) genera y restaura archivos ZIP planos que contienen:

- `backup.json` (`module_id`, `module_version`, `schema_versions`, `created_at`, `host_version`, `sha256` por archivo).
- `manifest.toml` (informativo; **nunca** modifica permisos efectivos al restaurar).
- `app_settings.json` (si existe).
- `db/<alias>.db` (copiados con la API *online backup* de SQLite).

Al restaurar, Rust verifica límites anti *zip-slip*/*zip-bomb* (tope 2 GB), comprueba `module_id` y cada SHA-256, ejecuta `PRAGMA integrity_check` en *staging* sobre cada `.db`, respalda el estado actual antes de reemplazarlo y limpia archivos `-wal`/`-shm` viejos.
