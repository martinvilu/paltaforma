# Modelo de Seguridad de `paltaforma`

Este documento resume las fronteras de confianza, controles implementados y garantías verificadas por pruebas automatizadas en Fase 1.

## 1. Frontera de confianza y TCB

La **Base de Cómputo Confiable (TCB)** está compuesta por:

1. **El host nativo en Rust** (`CapabilityBroker`, protocolo `paltaforma-rt`, instalador, respaldo y los cinco módulos nativos).
2. **El WebView principal** (shell UI, proxy `postMessage` y renderizador declarativo en `src/`).

El **código Python en el Dedicated Web Worker** se trata siempre como **no confiable**:

- No accede al disco, red directa, variables de entorno ni a Tauri `invoke`.
- Nunca recibe ni conoce su `instance_token`; el proxy lo guarda en un `Map` privado en clausura JS y sobrescribe cualquier campo `instance_token`, `module_id` o `profile_id` enviado desde el Worker ([src/proxy.ts](../src/proxy.ts)).
- Los archivos del módulo servidos por `paltaforma-rt` usan un prefijo aleatorio por sesión (`/inst/<ephemeral_prefix>/`), impidiendo que un Worker lea archivos de otra aplicación abierta mediante `fetch()`.

## 2. Políticas CSP y prevención de XSS en el shell

- **Shell principal** ([src-tauri/tauri.conf.json](../src-tauri/tauri.conf.json)):
  ```http
  default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob: http://paltaforma-rt.localhost paltaforma-rt://localhost; connect-src 'self' ipc: http://ipc.localhost https://ipc.localhost http://paltaforma-rt.localhost paltaforma-rt://localhost; object-src 'none'; frame-ancestors 'none';
  ```
- **Worker de Pyodide** ([src-tauri/src/protocol.rs](../src-tauri/src/protocol.rs)):
  ```http
  default-src 'none'; script-src 'self' 'wasm-unsafe-eval' http://paltaforma-rt.localhost paltaforma-rt://localhost; connect-src 'self' http://paltaforma-rt.localhost paltaforma-rt://localhost; object-src 'none';
  ```
- **Renderizado declarativo seguro** ([src/declarative.ts](../src/declarative.ts)):
  - Nunca se usa `innerHTML` con texto proveniente de módulos.
  - `renderSafeMarkdown` crea nodos DOM con `textContent` (deshabilita HTML crudo) y únicamente convierte enlaces con esquemas `https:` o `mailto:` (cualquier `javascript:` o `data:` queda como texto inerte).
  - Los íconos de módulos solo admiten formato **PNG** (`<= 128 KB`, validado por *magic bytes* `\x89PNG\r\n\x1a\n`); los SVG están prohibidos en Fase 1.

## 3. Endurecimiento por subsistema

### `native.sqlite` ([src-tauri/src/plugins/sqlite.rs](../src-tauri/src/plugins/sqlite.rs))

- **Autorizador nativo (`Connection::authorizer`):** bloquea `ATTACH`, `DETACH`, `PRAGMA` y `load_extension`. Además, `reject_vacuum_into` rechaza explícitamente cualquier `VACUUM INTO`.
- **Lectura verificada:** `query` exige `stmt.readonly()` (`sqlite3_stmt_readonly()`), bloqueando cualquier escritura o `INSERT/UPDATE/DELETE ... RETURNING`.
- **Modo `read_only`:** abre con `SQLITE_OPEN_READ_ONLY` sin ejecutar `PRAGMA journal_mode = WAL` (que fallaría con `SQLITE_READONLY`).
- **Límites contra DoS:** `SQLITE_LIMIT_ATTACHED = 0`, `SQLITE_LIMIT_LENGTH = 16 MB`, `SQLITE_LIMIT_EXPR_DEPTH = 100`, `SQLITE_LIMIT_COMPOUND_SELECT = 50`, `SQLITE_LIMIT_VARIABLE_NUMBER = 999`, `PRAGMA max_page_count`, control de tamaño total incluyendo `-wal`/`-shm` (con *checkpoint* WAL) y `progress_handler` con timeout de 5 s y cancelación.
- **Exportación CSV segura:** valida que el nombre de `table` exista en `sqlite_master` antes de preparar `SELECT * FROM "<tabla>"`.

### `native.typst` ([src-tauri/src/plugins/typst_pdf.rs](../src-tauri/src/plugins/typst_pdf.rs))

- En Fase 1 **no compila código `.typ` arbitrario** de módulos (mitigando bucles infinitos o OOM dentro de `spawn_blocking`).
- Solo ejecuta plantillas embebidas auditadas (`@platform/table:1.0` y `@platform/report:1.0`) sobre `PlatformWorld` aislado sin acceso a disco ni red, con límites de 2 MB de JSON de entrada, 250 páginas máximas y timeout de 10 s.

### `native.net` ([src-tauri/src/plugins/net.rs](../src-tauri/src/plugins/net.rs))

- **Solo HTTPS (TLS 1.2+):** cualquier otro esquema devuelve `E_UNSUPPORTED_SCHEME`; cualquier puerto distinto de `443` devuelve `E_PERMISSION_DENIED`.
- **Dominios exactos:** sin comodines `*`, sin literales IP, sin punto final y validados contra `[permissions.net].allowed_hosts` y `allowed_methods`.
- **Anti-SSRF y DNS *pinning* (ruta directa):** resuelve DNS antes de conectar, normaliza IPv6 mapeado a IPv4 (`::ffff:a.b.c.d`) y bloquea todos los rangos RFC 6890 no globales (IPv4 `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `224.0.0.0/4`, `240.0.0.0/4`; IPv6 `::/128`, `::/96`, `::1/128`, `::ffff:0:0/96`, `64:ff9b::/96`, `64:ff9b:1::/48`, `100::/64`, `2001::/32`, `2001:db8::/32`, `2002::/16`, `fc00::/7`, `fe80::/10`, `ff00::/8`), fijando la IP validada en `reqwest`.
- **Ruta con proxy (`HTTPS_PROXY`/`ALL_PROXY` del entorno):** permite conectar al proxy configurado por el SO/usuario sin romper la política en redes corporativas, manteniendo validación de esquema `https://`, `allowed_hosts`, TLS 1.2+ y redirecciones sobre la URL lógica.
- **Redirecciones explícitas:** `redirect::Policy::none()` + bucle manual de hasta 5 saltos que re-valida cada destino y elimina `Authorization`, `Proxy-Authorization` y `Cookie` al cambiar de origen (`scheme + host + port`).
- **Cabeceras y límites:** bloquea cabeceras *hop-by-hop* o falsificadas (`Host`, `Content-Length`, `Transfer-Encoding`, `Proxy-Authorization`), limita peticiones y respuestas a 2 MB y aplica concurrencia de 4 por módulo / 16 global.

### `native.files` ([src-tauri/src/plugins/files.rs](../src-tauri/src/plugins/files.rs))

- **Patrón *Powerbox* de solo lectura:** ningún método acepta rutas físicas enviadas por Python.
- **Handles efímeros (`fh_...`):** enlazados a `(module_id, profile_id)` con TTL de 30 min, revocados al cerrar la instancia o al revocar permisos.
- **Validación en doble capa:** las opciones por llamada solo pueden restringir `[permissions.files]`; se rechazan enlaces simbólicos (`symlink_metadata` + `O_NOFOLLOW`), archivos especiales, extensiones fuera de lista blanca, tamaños `> max_file_size_mb`, bytes NUL en `.csv`/`.txt` y *magic bytes* inválidos en formatos binarios.
- **Guardado atómico (`save_dialog_atomic`):** sanea `suggested_name`, escribe a un archivo temporal en el mismo directorio destino, ejecuta `sync_all()` y realiza `rename` atómico.

### Instalador `.zip` y `.appbackup`

- **Instalación local ([src-tauri/src/installer.rs](../src-tauri/src/installer.rs)):** mide bytes descomprimidos reales en *streaming* (máx. 10 MB comprimidos, 50 MB descomprimidos, 1.000 entradas, relación `<= 100:1`), rechaza `..`, rutas absolutas y enlaces simbólicos, exige consentimiento con advertencia de paquete local sin firma y bloquea *downgrades*.
- **Restauración `.appbackup` ([src-tauri/src/backup.rs](../src-tauri/src/backup.rs)):** verifica *zip-slip*/*zip-bomb* (máx. 2 GB), `module_id`, SHA-256 de cada entrada y `PRAGMA integrity_check`, sin ampliar permisos efectivos desde el `manifest.toml` embebido.

## 4. Secretos y configuración

`config/settings.json` almacena únicamente preferencias no secretas (`theme`, `locale`, `default_paper`). Fase 1 no guarda claves ni contraseñas en disco.
