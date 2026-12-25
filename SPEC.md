# Especificación Técnica: `paltaforma` — Plataforma Modular de Aplicaciones Python (Tauri v2 + Pyodide)

**Versión del documento:** 4.0 (especificación consolidada; binario host en `0.3.0` con Fases 1, 2, 3, 4 Estrategia B + 600 mejoras QoL implementadas)

**Estado:** Fases 1, 2, 3 y 4 (`native.exchange` Estrategia B) + 100 QoL base + 500 QoL (Fases 1–10) implementadas (host `v0.3.0`, 51 tests Rust + 80 tests frontend en 20 suites Vitest + 14 tests Python; 0 `any` en TypeScript de producción y 0 `.unwrap()` en Rust de producción)

**Nombre oficial / binario:** `paltaforma`

**Audiencia objetivo (usuarios finales):** Personas sin conocimientos técnicos que necesitan ejecutar aplicaciones de productividad locales sin instalar Python, gestionar entornos virtuales ni usar la terminal.

**Audiencia objetivo (desarrolladores):** Creadores de módulos Python y mantenedores del host nativo en Rust.

## Convenciones Normativas

Las palabras clave en mayúsculas siguen este significado operativo:

- **DEBE** / **NO DEBE**: requisito obligatorio para la Fase 1.
- **PUEDE**: capacidad opcional cuya ausencia no invalida la conformidad.

Este documento usa **español argentino rioplatense con voseo** de forma uniforme (`vos`, `tenés`, `podés`, `guardá`, `usá`, `revisá`) y define los términos técnicos y siglas la primera vez que aparecen.

---

## 1. Alcance, Principios y Alternativas Consideradas

### 1.1 Propósito y Alcance por Fases

**`paltaforma`** es una aplicación de escritorio multiplataforma (Windows, macOS y Linux) que ejecuta aplicaciones escritas en Python —orientadas a productividad local, importación de archivos elegidos por el usuario, persistencia en SQLite, exportación de informes PDF con **Typst** (motor de maquetación tipográfica) y consumo controlado de APIs HTTPS— dentro de un entorno aislado en **Pyodide** (CPython compilado a WebAssembly).

Esta especificación se organiza en tres fases:

- **Fase 1 (Núcleo mínimo — alcance normativo de este documento — IMPLEMENTADA):** Un único host Tauri v2, perfil `"default"` (mostrado en UI como *"Principal"*), un máximo acotado de *Dedicated Web Workers* (hilos aislados del navegador sin acceso al DOM), aprovisionamiento inicial (*one-time bootstrap*) de Pyodide y *wheels* verificados por SHA-256, proxy IPC (*Inter-Process Communication*) en el hilo principal con `instance_token`, y cinco módulos nativos *in-tree* despachados por un `enum` tipado en Rust: `native.sqlite`, `native.typst` (solo plantillas integradas `@platform/table:1.0` y `@platform/report:1.0` a PDF 1.7 en `a4`/`us-letter`), `native.net` (HTTPS con lista blanca de hosts exactos y bloqueo anti-SSRF), `native.files` (patrón *Powerbox* de solo lectura + helper interno de guardado atómico) y `native.host` (progreso, notificaciones y preferencias básicas). Incluye paquete de controles declarativos (`src/controls/`), historial de mensajes de sesión (`src/history.ts`), instalación desde paquetes `.palta` (compatible con `.zip`) con aviso de confianza, respaldo `.appbackup` en ZIP plano y un único flujo de CI/CD del host.
- **Fase 2 (Expansión — Apéndice A — IMPLEMENTADA):** Perfiles múltiples concurrentes (`profile_id`), CRUD de perfiles, suspensión automática por inactividad, modo seguro de solo lectura, canal binario nativo (`capability_call_binary`), `write_handle` con cuota anti *sparse-file* y fallback `EXDEV`, `read_bytes`, `private_storage_mb`, `copy_to_profile_asset` con sanitizador SVG, `native.typst` ampliado (`@platform/receipt:1.0`, `@platform/letter:1.0`, papel apaisado/legal/térmico, `PDF/A-2b` y `PDF/UA-1`, `print_profile.json` + `/_assets/<slot>`, `render_preview` SVG vía `<img src="blob:...">` y `render_from_sqlite`), `native.net` ampliado (comodines de subdominio de una etiqueta, `auth_profiles` en llavero del SO `keyring` con limpieza de cabeceras custom en redirección *cross-origin*, caché condicional `net_cache`, `allow_user_urls`, `download_and_save`, *rate limiting* token-bucket y auditoría de red), `FTS5` + `JSON1` en SQLite, *Drag & Drop*, respaldos `.appbackup` cifrados (`XChaCha20-Poly1305` + `Argon2id` con AAD) y verificación de registro remoto firmado (`minisign-verify`).
- **Fase 3 (Ecosistema — Apéndice A — IMPLEMENTADA):** Enlaces externos `paltaforma://` con registro en tiempo de ejecución por SO (incl. AppImage), `tauri-plugin-single-instance`, accesos directos de escritorio y *tainting* en tiempo de ejecución dentro de `CapabilityBroker`, paleta rápida `Ctrl+K` / `Cmd+K`, bandeja del sistema (*System Tray*), `sandboxed_iframe` (`sandbox="allow-scripts"` comunicado únicamente por `window.parent.postMessage`), carpetas persistentes (`folder_id`) con verificación anti-TOCTOU y `O_NOFOLLOW`, paquetes Typst `@preview/*` espejados y verificados por SHA-256, Gestor de plantillas Typst (`templates/*.typ`), *sidecars* externos por NDJSON JSON-RPC 2.0 sobre `stdio` verificados por SHA-256 (`native.sidecar`) y alcance opcional `allowed_local_hosts` para LAN/intranet (manteniendo SIEMPRE bloqueado `169.254.169.254`).
- **Fase 4 (Interoperabilidad Mediada — §12 — IMPLEMENTADA):** Intercambio de datos entre aplicaciones mediado por el Host mediante la **Estrategia B: Fuentes de Datos de Solo Lectura (*Mediated Read-Only Feeds*, `native.exchange`)**, desacoplado por contrato/esquema, con *fast-path* `sqlite_view` ejecutado directo en Rust sin despertar un segundo Worker, autorización *Powerbox* por perfil, mitigación explícita de exfiltración *local → red*, auditoría y revocación inmediata.
- **Consolidación QoL, Portabilidad y Calidad Estructural (100 QoL base + 500 QoL Fases 1–10 — IMPLEMENTADA):** Modo portátil (`paltaforma.portable`), paquete maestro cifrado de migración de equipo (`.paltamaster`), rotación GFS (*abuelo-padre-hijo*) de auto-respaldos, verificación mensual programada de integridad SQLite, papelera temporal de 7 días para archivos privados (`files/.trash/`), suscripción a múltiples catálogos firmados (`registry.json`) con actualización verificada (`minisign` + SHA-256), internacionalización (`es-AR`, `es-ES`, `en`, `pt-BR`) con formato numérico/monetario independiente, temas `light`/`dark`/`sepia`/`system` y `theme.json` validado, 10 plantillas Typst integradas `@platform/*:1.0` (con portada/TOC, códigos 1D/QR y múltiples membretes por perfil), vistas declarativas `kanban` y `calendar`, modo presentación de diapositivas Markdown, CLI `scripts/paltaforma-cli.py` con 20 subcomandos y verificación estática de contratos Rust ↔ TypeScript ↔ Python.

**Aplicaciones de referencia implementadas:**
- `org.ejemplo.gestor-gastos` (*Gestor de Gastos*): [examples/gestor-gastos/main.py](examples/gestor-gastos/main.py) (SQLite, importación CSV, HTTPS y PDF).
- `org.ejemplo.kitchen-sink` (*Kitchen Sink de Controles*): [examples/kitchen-sink/main.py](examples/kitchen-sink/main.py) (catálogo interactivo de visualización, carga de datos y redacción Markdown con vista previa en vivo).
- `org.ejemplo.estudio-facturacion` (*Estudio & Comprobantes — Fase 2*): [examples/estudio-facturacion/main.py](examples/estudio-facturacion/main.py) (perfiles múltiples, `FTS5` + `JSON1`, vista previa Typst con `ticket-80mm`/`letter`/`PDF/A-2b`, `render_from_sqlite`, `write_handle`, canal binario `read_bytes`, almacenamiento privado, logo en `/_assets/`, *Drag & Drop*, comodín HTTPS + `net_cache` + llavero y `download_and_save`).

### 1.1.1 Matriz de Estado de Implementación (Fase 1)

| Área de la especificación | Estado | Módulos implementados | Verificación |
| --- | --- | --- | --- |
| Proxy IPC, `instance_token`, tope de Workers y *heartbeat* (§2.1, §9.1) | Implementado | `src/proxy.ts`, `src-tauri/src/broker.rs` | `proxy.test.ts` (4 tests), `broker::tests` |
| *One-time bootstrap* Pyodide 0.27.5 + 6 *wheels* SHA-256 (§2.2) | Implementado | `src-tauri/src/bootstrap.rs`, `src-tauri/runtime-lock.json` | `bootstrap::tests` + 11/11 artefactos verificados |
| Esquema `paltaforma-rt`, puente `read_runtime_asset` y CSP (§3.2) | Implementado | `src-tauri/src/protocol.rs`, `src-tauri/src/lib.rs`, `src/worker/pyodide-worker.ts`, `src-tauri/tauri.conf.json` | `protocol::tests` + ejecución live WebKitGTK |
| `native.sqlite` (§4) | Implementado | `src-tauri/src/plugins/sqlite.rs` | `plugins::sqlite::tests` |
| `native.typst` `=0.14.2` (§5) | Implementado | `src-tauri/src/plugins/typst_pdf.rs`, `typst_templates.rs`, `typst_barcodes.rs` | `plugins::typst_pdf::tests` |
| `native.net` anti-SSRF + redirecciones manuales (§6.1) | Implementado | `src-tauri/src/plugins/net.rs` | `plugins::net::tests` |
| `native.files` Powerbox + `save_dialog_atomic` (§6.2) | Implementado | `src-tauri/src/plugins/files.rs`, `src-tauri/src/plugins/mod.rs` | `plugins::files::tests`, `plugins::tests` |
| `native.host` + historial de mensajes (§7.3, §9.1) | Implementado | `src-tauri/src/plugins/host.rs`, `src/history.ts`, `src/main.ts` | `plugins::host::tests`, `history.test.ts` |
| Manifiesto, instalador `.palta`/`.zip` y empaquetador (§8.1–§8.2) | Implementado | `src-tauri/src/manifest.rs`, `src-tauri/src/installer.rs`, `scripts/package-app.py`, `scripts/paltaforma-cli.py` | `manifest::tests`, `installer::tests` |
| Respaldos `.appbackup` con `PRAGMA integrity_check` (§9.2) | Implementado | `src-tauri/src/backup.rs` | `backup::tests` |
| Paquete de controles declarativos + editor Markdown dividido (§9.3) | Implementado | `src/controls/` (`inputs.ts`, `text-editor.ts`, `visualization.ts`, `data-table.ts`, `viz-widgets.ts`, `board-calendar.ts`, `drafts.ts`) | `declarative.test.ts`, `controls.test.ts`, `fase1-qol.test.ts`..`fase10-qol.test.ts` |
| CI multiplataforma + SDK Python (§10) | Implementado | `.github/workflows/ci-host.yml`, `.github/workflows/pages.yml` | `fmt`, `clippy`, `cargo test` (51), `tsc`, `vite build`, `vitest` (80), `unittest` (14) |

### 1.1.2 Matriz de Estado de Implementación (Fase 2 — Expansión)

| Capacidad de Fase 2 | Estado | Módulos implementados | Verificación |
| --- | --- | --- | --- |
| Perfiles concurrentes (`profile_id`), CRUD de perfiles, suspensión por inactividad y modo seguro | Implementado | `src-tauri/src/config.rs`, `broker.rs`, `lib.rs`, `src/proxy.ts`, `src/main.ts` | `broker::tests`, `proxy.test.ts` (5 tests) |
| Canal binario IPC (`capability_call_binary`) y `native.files` ampliado (`write_handle`, `read_bytes`, `private_*`, `copy_to_profile_asset`, Drag & Drop) | Implementado | `src-tauri/src/broker.rs`, `plugins/files.rs`, `src/proxy.ts`, `src/worker/pyodide-worker.ts` | `plugins::files::tests` (3), `broker::tests` |
| `native.typst` ampliado (`@platform/receipt:1.0`, `@platform/letter:1.0`, papel térmico/apaisado, `PDF/A-2b`/`UA-1`, `print_profile.json`, `/_assets/`, `render_preview`, `render_from_sqlite`) | Implementado | `src-tauri/src/plugins/typst_pdf.rs`, `src/print-preview.ts`, `src/main.ts` | `plugins::typst_pdf::tests` (3), `print-preview.test.ts` (1) |
| `native.net` ampliado (comodines `*.dom`, `auth_profiles` vía `keyring`, `net_cache`, `allow_user_urls`, `download_and_save`, token-bucket y auditoría) | Implementado | `src-tauri/src/plugins/net.rs`, `manifest.rs`, `lib.rs` | `plugins::net::tests` (4), `manifest::tests` |
| `native.sqlite` ampliado (`FTS5`, `JSON1`, aislamiento multiperfil y `run_readonly_queries`) | Implementado | `src-tauri/src/plugins/sqlite.rs` | `plugins::sqlite::tests` (2) |
| Respaldos `.appbackup` cifrados (`XChaCha20-Poly1305` + `Argon2id` + AAD) | Implementado | `src-tauri/src/backup.rs`, `src-tauri/src/lib.rs`, `index.html` | `backup::tests` (2) |
| Verificación criptográfica de `registry.json` firmado (`minisign` con rotación de claves) | Implementado | `src-tauri/src/registry.rs` | `registry::tests` (1) |
| Plantillas Typst personalizadas (`templates/*.typ`) y paquetes `@preview/*` verificados | Implementado (Fase 3) | `src-tauri/src/plugins/typst_pdf.rs`, `src/main.ts` | `plugins::typst_pdf::tests` (4) |

### 1.1.3 Matriz de Estado de Implementación (Fase 3 — Ecosistema)

| Capacidad de Fase 3 | Estado | Módulos implementados | Verificación |
| --- | --- | --- | --- |
| Enlaces `paltaforma://`, registro en tiempo de ejecución (incl. AppImage), `single-instance`, accesos directos y *tainting* en `CapabilityBroker` | Implementado | `src-tauri/src/deeplink.rs`, `broker.rs`, `lib.rs`, `src/main.ts` | `deeplink::tests` (2), `broker::tests` |
| Paleta rápida `Ctrl+K` / `Cmd+K` y bandeja del sistema (*System Tray*) | Implementado | `src/command-palette.ts`, `src-tauri/src/tray.rs`, `src-tauri/src/lib.rs`, `index.html` | `command-palette.test.ts` (2) |
| `sandboxed_iframe` vía `window.parent.postMessage` (sin `window.hostBridge` ni `allow-same-origin`) | Implementado | `src/sandbox-iframe.ts`, `src-tauri/src/manifest.rs`, `installer.rs` | `sandbox-iframe.test.ts` (1) |
| Carpetas persistentes (`folder_id`) con verificación anti-TOCTOU y `O_NOFOLLOW` | Implementado | `src-tauri/src/plugins/files.rs`, `manifest.rs`, `config.rs` | `plugins::files::tests` |
| Paquetes Typst `@preview/*` verificados por SHA-256 y Gestor de plantillas Typst | Implementado | `src-tauri/src/plugins/typst_pdf.rs`, `typst_templates.rs`, `src-tauri/src/commands/printing.rs`, `src/templates-ui.ts` | `plugins::typst_pdf::tests` |
| *Sidecars* NDJSON JSON-RPC 2.0 sobre `stdio` clasificados y verificados por SHA-256 (`native.sidecar`) | Implementado | `src-tauri/src/plugins/sidecar.rs`, `broker.rs`, `manifest.rs` | `plugins::sidecar::tests` |
| Alcance opcional `allowed_local_hosts` LAN/intranet (manteniendo `169.254.169.254` siempre bloqueado) | Implementado | `src-tauri/src/plugins/net.rs`, `manifest.rs` | `plugins::net::tests` |

### 1.1.4 Matriz de Consolidación: Fase 4 (`native.exchange`), QoL (Fases 1–10) y Arquitectura Modular

| Área consolidada | Estado | Módulos implementados | Verificación |
| --- | --- | --- | --- |
| Intercambio mediado entre apps (`native.exchange` Estrategia B, §12) | Implementado | `src-tauri/src/plugins/exchange.rs`, `src-tauri/src/commands/exchange_cmds.rs`, `src/exchange-ui.ts` | `plugins::exchange::tests`, `sdk/test_simulator.py` |
| Contratos estáticos IPC Rust ↔ TS ↔ Python + tipado TS 100% libre de `any` | Implementado | `src/ipc-types.ts`, `src/__tests__/ipc-contract.test.ts`, `sdk/host.pyi`, `docs/SDK.md` | `ipc-contract.test.ts` (7 tests), `test_simulator.py` (paridad `host.pyi` ↔ simulador ↔ `SDK.md`) |
| Diagnóstico proactivo, salud del sistema, WAL/EXPLAIN SQLite y perfilador IPC | Implementado | `src-tauri/src/commands/diagnostics.rs`, `src/fase9-diagnostics.ts`, `src/proxy.ts` | `fase9-qol.test.ts` (4 tests) |
| Modo portátil (`paltaforma.portable`), migración `.paltamaster`, retención GFS y papelera 7d | Implementado | `src-tauri/src/commands/ecosystem.rs`, `src/fase10-ecosystem.ts`, `src-tauri/src/backup.rs`, `plugins/files.rs` | `fase10-qol.test.ts` (6 tests), `backup::tests` |
| Internacionalización (`es-AR`, `es-ES`, `en`, `pt-BR`), temas (`sepia`, `theme.json`) y ergonomía | Implementado | `src/i18n.ts`, `src/password-strength.ts`, `src/styles.css`, `src-tauri/src/config.rs` | `fase8-qol.test.ts` (7 tests) |
| CLI de desarrollo, auditoría de módulos, *cookbook* y directorio estático GitHub Pages | Implementado | `scripts/paltaforma-cli.py`, `scripts/cli_docs.py`, `scripts/build-pages-directory.py`, `sdk/cookbook.py`, `site/` | `test_simulator.py` (14 tests), `pages.yml` |

**Fuera de alcance:** `paltaforma` no incluye subsistema de IA integrado (`native.llm`) ni módulo genérico `native.crypto` expuesto a Python.

### 1.2 Decisiones Arquitectónicas No Negociables

1. **Aislamiento por defecto:** El código Python corre en WebAssembly (Pyodide) dentro de un *Dedicated Web Worker*, sin acceso directo al sistema de archivos, red externa, variables de entorno ni secretos del SO.
2. **Base de Cómputo Confiable (TCB) explícita:** La frontera de seguridad se apoya en dos componentes del host: (a) el `CapabilityBroker` en Rust autenticado por `instance_token` y (b) el **WebView principal** (shell + renderizador declarativo), que **forma parte de la TCB**. Por eso, cualquier vector XSS (*Cross-Site Scripting*) en el renderizador declarativo **DEBE** tratarse como vulnerabilidad crítica. Las validaciones estáticas en CI (como `ruff`) ayudan a detectar errores tempranos, pero **NO DEBEN** tratarse como barreras de seguridad.
3. **Prohibición de carga dinámica *in-process* de terceros (`.dll`/`.so`/`.dylib`):** Ningún módulo externo puede cargar librerías dinámicas dentro del proceso del host.
4. **Persistencia fuera del WebView:** Los datos duraderos viven en archivos SQLite nativos gestionados por Rust, nunca en los sistemas de archivos virtuales del navegador (`MEMFS`/`IDBFS`, volátiles o sujetos a cuotas del WebView).
5. **IPC asíncrono:** Todas las llamadas entre Python y el host son asíncronas (`async`/`await`) para funcionar igual en WebView2 (Windows), WKWebView (macOS) y WebKitGTK (Linux) sin requerir `SharedArrayBuffer` (memoria compartida entre hilos que exige cabeceras COOP/COEP).
6. **Portabilidad:** Todo dato duradero de una aplicación **DEBE** poder respaldarse en `.appbackup` y exportarse en formatos abiertos (`.db`, `.csv`, `.pdf`).
7. **Generación de PDF con Typst *in-tree*:** El host compila Typst directamente en Rust (sin Chromium *headless*, LibreOffice ni LaTeX) para generar PDF reproducibles cuando se fijan versión exacta de Typst, fuentes estáticas embebidas y `options.fixed_date`.
8. **Acceso mediado por el host (Patrón *Powerbox*):** En *Powerbox*, una app no recibe permisos globales; solo accede a los recursos que vos elegís explícitamente en un diálogo del sistema. Toda salida a Internet pasa por `native.net` (solo HTTPS, lista blanca y anti-SSRF —*Server-Side Request Forgery*—) y toda lectura local nace de `native.files` entregando solo *handles* (identificadores opacos).

### 1.3 Alternativas Consideradas y Compromisos

| Alternativa | Ventaja principal | Motivo de descarte o compromiso |
| --- | --- | --- |
| **Tauri v2 + Pyodide (elegida)** | Un único instalador (sin empaquetar un proceso Python por app) y aislamiento mediante WebAssembly. | Restringe dependencias a *wheels* puros (`py3-none-any`) o compilados para el *lockfile* de Pyodide; exige gestionar memoria `wasm32` y descarga inicial (*bootstrap*). |
| **CPython nativo empaquetado (PyInstaller / Briefcase / *sidecar*)** | Soporta extensiones C arbitrarias y arranque más rápido. | Aumenta el tamaño por app, complica firmado/notarización y no provee aislamiento WebAssembly por defecto. |
| **Aplicación web / PWA (*Progressive Web App*)** | Despliegue sin instalador de escritorio. | Sin archivo SQLite nativo (sujeta a cuotas y evicción del navegador), limitada por CORS (*Cross-Origin Resource Sharing*) y sin acceso controlado a archivos/TLS desde Rust. |

---

## 2. Arquitectura del Sistema

### 2.1 Diagrama de Capas e IPC

En Tauri v2, las primitivas IPC (`invoke`) existen solo en el contexto de la ventana principal del WebView, **no** dentro de un `DedicatedWorkerGlobalScope`. Todo tráfico entre el Worker y Rust **DEBE** pasar por un proxy `postMessage` en el hilo principal del WebView.

```text
+-------------------------------------------------------------------------+
|                    HOST NATIVO `paltaforma` (Rust / Tauri v2)           |
|                                                                         |
|  +-------------------------------------------------------------------+  |
|  |  WebView Principal (TCB: UI Shell + Proxy IPC)                    |  |
|  |  - Lanzador simple con búsqueda y estado de bootstrap             |  |
|  |  - Renderizador UI Declarativa (HTML crudo prohibido; PNG only)   |  |
|  |  - Proxy `postMessage` <-> Tauri `invoke` (inyecta instance_token)|  |
|  +-------------------------------+-----------------------------------+  |
|                                  | postMessage (sin instance_token)     |
|  +-------------------------------v-----------------------------------+  |
|  |  Dedicated Web Worker (máx. 1 en primer plano + 1 en espera)      |  |
|  |  - Runtime Pyodide (CPython WASM)                                 |  |
|  |  - Paquete inyectado `host_sdk` (importado como `host`)           |  |
|  |  - Código y dependencias del Módulo Python                        |  |
|  +-------------------------------+-----------------------------------+  |
|                                  | (NO llama invoke directo; pasa por   |
|                                  |  el proxy del WebView Principal)     |
|                                  v                                      |
|  +-------------------------------------------------------------------+  |
|  |  CapabilityBroker (Rust)                                          |  |
|  |  - Emite y valida `instance_token` (CSPRNG) -> (module_id,perfil) |  |
|  |  - Verifica permisos (`GrantedScopes`) y cuotas por llamada       |  |
|  |  - Resuelve handles opacos (`db_alias`, `file_handle`)            |  |
|  |  - Despacha por `enum NativeCapability` (sin trait dinámico)      |  |
|  +-------------------------------+-----------------------------------+  |
|                                  |                                      |
|  +-------------------------------v-----------------------------------+  |
|  |  Módulos Nativos In-Tree (Rust)                                   |  |
|  |  - `native.sqlite`   (rusqlite bundled + FTS5 + JSON1)            |  |
|  |  - `native.typst`    (Typst =0.14.2, 10 @platform/* + custom .typ)|  |
|  |  - `native.net`      (reqwest + rustls, anti-SSRF, keyring, cache)|  |
|  |  - `native.files`    (Powerbox handles, write_handle, folder_id)  |  |
|  |  - `native.host`     (ui.*, app.profile_name / settings_*)        |  |
|  |  - `native.sidecar`  (NDJSON JSON-RPC 2.0 sobre stdio, SHA-256)   |  |
|  |  - `native.exchange` (feeds solo lectura mediados, sqlite_view)   |  |
|  +-------------------------------------------------------------------+  |
+-------------------------------------------------------------------------+
```

**Prevención de suplantación (`instance_token`) y aislamiento del proxy:**

- Al abrir una aplicación, Rust genera un `instance_token` aleatorio con **CSPRNG** (*Cryptographically Secure Pseudo-Random Number Generator*, 256 bits) vinculado internamente a `(module_id, "default")`.
- El mensaje `Worker -> Proxy` **NO DEBE** incluir `instance_token`, `module_id` ni `profile_id`.
- El proxy del hilo principal guarda el mapeo `Worker -> instance_token` dentro de un `Map` privado en clausura JS (no expuesto en `window`), **elimina/sobrescribe** cualquier campo `instance_token` enviado por el Worker y adjunta el token verdadero al invocar Tauri (`capability_call`).
- El `CapabilityBroker` resuelve `(module_id, profile_id)` exclusivamente del lado de Rust.

**Límite de Workers activos:** En Fase 1 el host mantiene como máximo **1 Worker en primer plano** y **1 Worker tibio en segundo plano** (total máximo 2). Al abrir una tercera aplicación, el host ejecuta `on_unload()` (timeout **2 s**), cierra conexiones SQLite, invalida *handles* efímeros y llama a `worker.terminate()`.

### 2.2 Aprovisionamiento Inicial (*One-Time Bootstrap*)

Para mantener el instalador de `paltaforma` chico sin perder operación offline posterior, Fase 1 usa **descarga inicial única (*one-time bootstrap*)** controlada por el host en Rust:

1. El binario `paltaforma` embebe un **manifiesto fijado** (`runtime-lock.json`) con URLs HTTPS exactas, tamaños esperados y hashes SHA-256 de:
   - La distribución core de Pyodide (`pyodide.asm.wasm`, `pyodide.js`, stdlib).
   - El *lockfile* de *wheels* base (`pydantic`, `pydantic-core` compilado para `wasm32`, `python-dateutil`, etc.).
2. En el primer arranque (o si falta algún archivo / falla su SHA-256), el shell muestra una pantalla simple de preparación inicial (*"Descargando entorno Python por única vez..."*) con progreso en bytes y botón **Cancelar**.
3. Rust descarga cada artefacto por HTTPS (TLS 1.2+, validación anti-SSRF), verifica el **SHA-256** en *streaming* antes de moverlo atómicamente a `runtime/pyodide/` o `runtime/wheels_cache/`. Si falla la red o el hash no coincide, borra el archivo temporal, muestra un error claro y ofrece **Reintentar** (ninguna app Python arranca hasta completar el *bootstrap*).
4. **Presupuesto de disco:** Aprox. **60–120 MB** en `app_data_dir/runtime/`. Una vez completado, toda apertura de aplicaciones funciona **100% offline**.
5. **Dependencias de un módulo `.zip`:** En Fase 1, un módulo solo puede declarar paquetes ya presentes en el *lockfile* del host (`runtime/wheels_cache/`). Si declara un paquete no incluido, la instalación se rechaza con un aviso claro.

### 2.3 Estructura de Directorios en Disco y Modo Portátil

Por defecto todos los datos residen bajo `app_data_dir` del SO (resuelto por Tauri). Si existe un archivo marcador **`paltaforma.portable`** junto al binario ejecutable del host, `paltaforma` activa automáticamente el **modo portátil** y redirige `<app_data_dir>` a `./paltaforma-data/` en esa misma carpeta o unidad USB:

```text
<app_data_dir>/
├── config/
│   ├── settings.json               # Preferencias globales no secretas (tema, idioma, respaldos, catálogos)
│   ├── permissions.json            # Apps instaladas, perfiles y permisos aprobados (escritura atómica)
│   ├── exchange_links.json         # Vínculos de solo lectura aprobados entre aplicaciones (Fase 4)
│   ├── sidecars.json               # Registro de binarios sidecar verificados por SHA-256 (Fase 3)
│   └── window_state.json           # Geometría de ventana validada contra monitores activos
├── runtime/
│   ├── pyodide/                    # Distribución core de Pyodide verificada por SHA-256
│   ├── wheels_cache/               # Wheels verificados por SHA-256 (lockfile del host)
│   └── typst_packages/             # Paquetes @preview/* verificados por SHA-256
├── pyc_cache/                      # Caché opcional de bytecode por módulo + SHA-256 del código fuente
├── temp/
│   └── files/                      # Archivos temporales del host; se limpian al cerrar e iniciar
├── modules/
│   └── <module_id>/
│       ├── versions/
│       │   └── <version>/          # Código extraído (src/, main.py, assets/icon.png)
│       ├── manifest.toml           # Copia verificada de module.toml activo
│       └── profiles/
│           └── <profile_id>/       # "default" ("Principal") en Fase 1; múltiples perfiles desde Fase 2
│               ├── db/             # Archivos SQLite (<alias>.db + WAL)
│               ├── backups/        # Respaldos previos a migraciones y puntos de restauración
│               ├── files/          # Almacenamiento privado clave/valor + papelera 7d (.trash/)
│               ├── assets/         # Logo y firma gráfica sanitizados del perfil (/_assets/<slot>)
│               ├── templates/      # Plantillas Typst personalizadas (*.typ) e historial de versiones
│               ├── net_cache/      # Caché HTTP condicional por dominio
│               ├── print_profile.json # Membretes, tipografía, encabezados/pies y presets PDF
│               └── app_settings.json  # Preferencias propias de la app (escritura atómica, máx. 256 KB)
└── logs/
    ├── host.log                    # Logs rotativos saneados (.1, .2, tope acumulado 6 MB)
    ├── net_audit.jsonl             # Auditoría opcional de red con retención de 7 días
    ├── exchange_audit.jsonl        # Auditoría rotativa de intercambios mediados (solo metadatos)
    └── backup_history.json         # Historial local de respaldos automáticos y manuales
```

`config/settings.json` **NO DEBE** almacenar claves secretas, tokens ni contraseñas.

### 2.4 Protocolo de Comunicación (`capability_call`)

Fase 1 utiliza un único comando Tauri JSON: `capability_call` (con tope de **2 MB** por mensaje). No se incluye `capability_call_binary` ni *framing* binario propio en Fase 1 (se reservan `tauri::ipc::Response` e `InvokeBody::Raw` para Fase 2 si alguna app los necesita).

**Mensaje `Worker -> Proxy` (sin identidad):**

```json
{
  "request_id": "req_01J9X8Z7Y6W5V4",
  "capability": "native.sqlite",
  "method": "query",
  "params": {
    "db": "principal",
    "sql": "SELECT id, concepto, monto FROM gastos WHERE mes = ?1 ORDER BY id DESC LIMIT ?2 OFFSET ?3",
    "args": ["2026-12", 51, 0]
  }
}
```

**Mensaje `Proxy -> Rust` (`CapabilityRequest`, el proxy inyecta `instance_token`):**

```json
{
  "request_id": "req_01J9X8Z7Y6W5V4",
  "instance_token": "tok_base64url_256bits",
  "capability": "native.sqlite",
  "method": "query",
  "params": {
    "db": "principal",
    "sql": "SELECT id, concepto, monto FROM gastos WHERE mes = ?1 ORDER BY id DESC LIMIT ?2 OFFSET ?3",
    "args": ["2026-12", 51, 0]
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

**Excepción en Python (`host_sdk`):** Cuando `ok` es `false`, `host_sdk` **DEBE** lanzar `host.HostError(code, message, recoverable, details)` para que el módulo pueda capturar códigos específicos (por ejemplo `except host.HostError as exc: if exc.code == "E_OFFLINE": ...`).

**Códigos de error estándar:**

- `E_PERMISSION_DENIED`: Capacidad, método HTTP, host o recurso no autorizado.
- `E_INVALID_PARAMS`: Esquema de parámetros inválido o `instance_token` desconocido.
- `E_NOT_FOUND`: Recurso, método o capacidad inexistente.
- `E_QUOTA_EXCEEDED`: Se superó un límite de disco, filas, páginas PDF o tamaño de payload.
- `E_TIMEOUT`: La operación excedió el tiempo máximo permitido.
- `E_CANCELLED`: Cancelada por el usuario o por cierre de la instancia.
- `E_RENDER_ERROR`: Error al compilar o exportar el PDF con Typst (mensaje saneado).
- `E_HOST_NOT_ALLOWED`: La URL no coincide con `[permissions.net].allowed_hosts`.
- `E_SSRF_BLOCKED`: El host resolvió hacia una dirección IP no global, privada, *loopback*, *link-local* o reservada.
- `E_UNSUPPORTED_SCHEME`: Protocolo distinto de `https://`.
- `E_REDIRECT_BLOCKED`: Redirección a host no autorizado, degradación a HTTP o exceso de saltos.
- `E_OFFLINE`: No hay conectividad disponible.
- `E_FILE_HANDLE_EXPIRED`: El `file_handle` venció o se cerró la instancia.
- `E_FILE_TYPE_NOT_ALLOWED`: La extensión o firma binaria (*magic bytes*) no coinciden con lo permitido.
- `E_CONSTRAINT_VIOLATION`: Restricción de integridad SQL (por ejemplo `UNIQUE` o `FOREIGN KEY`), con `details.sqlite_code`.
- `E_BACKEND_ERROR`: Fallo del motor nativo o de E/S subyacente (error de sintaxis SQL, fallo TLS, error de disco).

---

## 3. Modelo de Seguridad, CSP y Plataforma

1. **Handles opacos (cero rutas reales):** Ningún módulo Python recibe rutas absolutas del SO. Solo manipula alias declarados (por ejemplo `"principal"`) o `file_handle` efímeros.
2. **Esquema local concreto y CSP por contexto:**
   - El host registra el esquema personalizado **`paltaforma-rt`**, cuyo origen efectivo depende del motor WebView en Tauri v2:
     - **Windows (WebView2):** `http://paltaforma-rt.localhost`
     - **macOS (WKWebView) y Linux (WebKitGTK):** `paltaforma-rt://localhost`
   - **Aislamiento por instancia en el esquema:** Toda ruta de código de módulo bajo `paltaforma-rt` **DEBE** incluir un prefijo efímero aleatorio de sesión (`/inst/<ephemeral_prefix>/...`) validado en Rust, para que el Worker de la app A no pueda leer con `fetch()` archivos de la app B.
   - **Cabeceras HTTP `Content-Security-Policy` por superficie** (los Workers no heredan de forma consistente la CSP del documento padre):
     - **WebView principal (shell):**
       ```http
       Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob: http://paltaforma-rt.localhost paltaforma-rt://localhost; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob: http://paltaforma-rt.localhost paltaforma-rt://localhost; connect-src 'self' blob: ipc: http://ipc.localhost https://ipc.localhost http://paltaforma-rt.localhost paltaforma-rt://localhost; object-src 'none'; frame-ancestors 'none';
       ```
     - **Dedicated Web Worker (Pyodide):**
       ```http
       Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval' http://paltaforma-rt.localhost paltaforma-rt://localhost; connect-src 'self' http://paltaforma-rt.localhost paltaforma-rt://localhost; object-src 'none';
       ```
   - Para evitar bloqueos entre esquemas en *Dedicated Web Workers* bajo WebKitGTK, el Worker solicita los archivos de `/pyodide/`, `/wheels/` e `/inst/<ephemeral_prefix>/` mediante el comando `read_runtime_asset` (`tauri::ipc::Response`, aplicando las mismas reglas de contención de `protocol.rs`) con *fallback* de `WebAssembly.instantiateStreaming` a `WebAssembly.instantiate`. Toda conexión externa (`http:`, `https:`, `ws:`, `wss:`) queda bloqueada dentro del Worker.
3. **Mitigación XSS en el WebView principal (TCB):**
   - El renderizador de `markdown` **DEBE** deshabilitar HTML crudo y aplicar lista blanca de esquemas de enlace (solo `https://` y `mailto:`, bloqueando `javascript:` y `data:`).
   - En Fase 1 los íconos de módulo **DEBEN** ser únicamente **PNG** (`<= 128 KB`, validado por *magic bytes*). No se admiten íconos SVG ni SVG inline controlado por módulos.
4. **Resumen de permisos en lenguaje claro:** Al instalar un módulo, el host genera las frases de consentimiento desde `GrantedScopes` (el campo `description` del manifiesto se muestra como contexto adicional, nunca reemplaza el texto generado por el host):
   - `[permissions.sqlite.principal]` -> *"Guardar datos propios en tu equipo (hasta 200 MB)."*
   - `[permissions.typst]` -> *"Generar informes en PDF con tus datos (sin acceso a Internet ni a otros archivos)."*
   - `[permissions.net]` -> *"Consultar datos por HTTPS únicamente en: `api.dolarapi.com`."*
   - `[permissions.files]` -> *"Abrir únicamente los archivos CSV o TXT que elijas con el selector (hasta 25 MB)."*
5. **Revocación inmediata:** Podés revocar permisos en cualquier momento desde Ajustes. El `CapabilityBroker` verifica `GrantedScopes` en cada llamada e invalida *handles* afectados.
6. **Paridad de plataforma:**
   - **Linux:** El host **DEBE** compilar contra `libwebkit2gtk-4.1-dev` (no mezclar con `4.0`).
   - **macOS (TBD antes de publicar instaladores):** Elegir distribución sin *App Sandbox* (solo *Hardened Runtime*, entorno endurecido requerido para notarización) o con *App Sandbox*, y fijar los *entitlements* finales en esta sección antes del primer release público.
   - **Windows:** En Fase 1, `native.net` soporta proxies configurados por `HTTPS_PROXY`/`ALL_PROXY` (ver §6.1). La integración con proxies del sistema WinINET/PAC/WPAD queda diferida a Fase 2.

---

## 4. Subsistema Nativo de Datos: `native.sqlite`

### 4.1 Justificación y Arquitectura

El módulo `sqlite3` de Pyodide usa `MEMFS`/`IDBFS`, por lo que **PUEDE** usarse solo para cachés en memoria; toda persistencia duradera **DEBE** usar `native.sqlite`.

- **Motor:** `rusqlite` compilado con `bundled` (sin librerías externas del SO).
- **Concurrencia:** Una conexión serializada por base de datos abierta dentro de `tokio::task::spawn_blocking`.
- **Configuración al abrir:**
  - En aperturas `read_write`: ejecutar `PRAGMA journal_mode = WAL;`, `PRAGMA synchronous = NORMAL;`, `PRAGMA foreign_keys = ON;`, `PRAGMA busy_timeout = 5000;`, `PRAGMA trusted_schema = OFF;` y `PRAGMA max_page_count = <cuota_en_paginas>;`.
  - En aperturas `read_only` (`OpenFlags::SQLITE_OPEN_READ_ONLY`): **NO DEBE** ejecutarse `PRAGMA journal_mode = WAL;` (fallaría con `SQLITE_READONLY`). Si la base todavía no existe, devuelve `E_NOT_FOUND`. Se aplican `foreign_keys = ON`, `busy_timeout = 5000` y `trusted_schema = OFF`.

### 4.2 Restricciones de Seguridad y Límites

- **Parámetros enlazados obligatorios:** La API recibe `sql` y `args` separados. Los módulos **NO DEBEN** interpolar entradas no confiables en `sql`.
- **Solo lectura verificada en `query`:** `query` **DEBE** verificar `sqlite3_stmt_readonly()` y rechazar cualquier sentencia que modifique datos (incluyendo `INSERT`/`UPDATE`/`DELETE ... RETURNING`). Para escrituras **DEBE** usarse `execute`.
- **Bloqueos en `Connection::authorizer`:** Rechaza `ATTACH DATABASE`, `DETACH DATABASE`, `load_extension`, `VACUUM INTO` y cualquier `PRAGMA` fuera de lista blanca interna (solo `migrate()` actualiza `PRAGMA user_version` internamente en Rust).
- **Límites de ejecución y memoria:**
  - `SQLITE_LIMIT_ATTACHED = 0`
  - `SQLITE_LIMIT_LENGTH = 16 MB`
  - `SQLITE_LIMIT_EXPR_DEPTH = 100`
  - `SQLITE_LIMIT_COMPOUND_SELECT = 50`
  - `SQLITE_LIMIT_VARIABLE_NUMBER = 999`
  - `progress_handler` conectado al `CancellationToken` de la petición y a un timeout de **5.000 ms** por sentencia (llama a `sqlite3_interrupt` si vence).
- **Control de cuotas en `-wal` y `backups/`:** Además de `max_page_count`, tras cada escritura masiva o migración el host verifica que `<alias>.db + -wal + -shm <= max_size_mb` (ejecutando *checkpoint* WAL si hace falta) y conserva como máximo las últimas **3 copias** en `backups/`.
- **Límite IPC en `query`:** Máximo **1.000 filas** o **1,5 MB serializados** por respuesta, devolviendo `"truncated": true`.

### 4.3 Contrato de Métodos de `native.sqlite`

| Método IPC (`native.sqlite`) | Método `host_sdk` | Parámetros | Respuesta | Descripción |
| --- | --- | --- | --- | --- |
| `query` | `host.sqlite(alias).query(sql, args?, max_rows?)` | `{ db, sql, args?, max_rows? }` | `{ columns, rows, truncated }` | Ejecuta `SELECT` parametrizado (`sqlite3_stmt_readonly()`). Abre la base automáticamente si no estaba abierta. |
| `execute` | `.execute(sql, args?)` | `{ db, sql, args? }` | `{ changes, last_insert_rowid }` | Ejecuta `INSERT`, `UPDATE` o `DELETE`. |
| `transaction` | `.transaction(statements)` | `{ db, statements: [{ sql, args? }] }` | `{ results: [...] }` | Lote atómico (máx. **500 sentencias**) dentro de `BEGIN IMMEDIATE ... COMMIT`. |
| `migrate` | `.migrate(target_version, migrations)` | `{ db, target_version, migrations: [{ version, sql }] }` | `{ applied_versions, current_version }` | Rechaza *downgrade* (`target_version < current_version`), versiones duplicadas o desordenadas con `E_INVALID_PARAMS`. Respalda el `.db` en `backups/` (API online backup), aplica en transacción y actualiza `PRAGMA user_version`. Si falla, hace *rollback* automático. |
| `export_file` | `.export_file(format, table?)` | `{ db, format: "sqlite" \| "csv", table? }` | `{ exported: true, cancelled? }` | Reutiliza el helper interno `save_dialog_atomic`. Para `"csv"`, `table` **DEBE** existir en `sqlite_master` y su identificador se escapa entre comillas dobles. |

*(En Fase 1 no se exponen `open()`, `backup()`, `jsonl`, `export_snapshot`, `FTS5` ni `JSON1`.)*

---

## 5. Subsistema Nativo de Informes PDF: `native.typst`

### 5.1 Alcance y Compilación Aislada

En Fase 1, `native.typst` usa únicamente los crates `typst`, `typst-layout`, `typst-pdf` y `typst-kit` fijados a una **versión exacta** en `Cargo.lock` (por ejemplo `=0.14.2`, no un rango `>=`). La compilación corre en `tokio::task::spawn_blocking` con un `CancellationToken` por petición.

- **Plantillas permitidas en Fase 1:** Solo las plantillas integradas del host **`@platform/table:1.0`** y **`@platform/report:1.0`**. Las plantillas personalizadas de módulos (`templates/*.typ`), la vista previa SVG (`typst-svg`/`typst-render`/`render_preview`) y `render_pdf` quedan diferidas a Fase 2 para evitar ejecutar código Typst arbitrario Turing-completo dentro del proceso del host.
- **Estándar PDF:** `"1.7"` (`tagged: true` por defecto).
- **Tamaños de papel:** `"a4"` y `"us-letter"` (vertical).
- **Fuentes estáticas OFL (*SIL Open Font License*) embebidas:** Solo archivos estáticos por peso (`Regular`, `Bold`, `Italic`, `BoldItalic`).
- **Límites operativos:** JSON de entrada máximo **2 MB** (alineado con `native.sqlite::query`), máximo **250 páginas** por PDF y `timeout_ms = 10000`.
- **Fecha reproducible:** `options.fixed_date` (ISO `YYYY-MM-DD`, interpretada en zona local o UTC según `options.tz`, por defecto UTC) fija el valor de **`datetime.today()`**.
- **Flujo de impresión en Fase 1:** `export_pdf` guarda el PDF mediante `save_dialog_atomic` y ofrece abrirlo en el visor PDF predeterminado del SO para imprimirlo desde ahí.

### 5.2 Esquemas JSON de Plantillas `@platform/*`

Ambos esquemas aceptan escalares JSON (`string`, `number`, `boolean`, `null`) en las celdas de fila y los formatean de forma segura como texto:

1. **`@platform/table:1.0`:**
   ```json
   {
     "title": "Historial de gastos",
     "columns": ["Fecha", "Concepto", "Categoría", "Monto"],
     "align": ["left", "left", "left", "right"],
     "rows": [["2026-12-01", "Internet", "Servicios", 42.5]]
   }
   ```
2. **`@platform/report:1.0`:**
   ```json
   {
     "title": "Resumen mensual",
     "subtitle": "Diciembre 2026",
     "kpis": [{ "label": "Total", "value": "$ 42.50" }],
     "sections": [
       {
         "heading": "Detalle",
         "body": "Texto plano opcional.",
         "table": { "columns": ["Fecha", "Concepto"], "rows": [["2026-12-01", "Internet"]] }
       }
     ]
   }
   ```

### 5.3 Contrato de Métodos de `native.typst` y Catálogo Integrado `@platform/*`

| Método IPC (`native.typst`) | Método `host_sdk` | Parámetros | Respuesta | Descripción |
| --- | --- | --- | --- | --- |
| `export_pdf` | `host.reports.export_pdf(template, data, suggested_name, options?)` | `{ template, data, suggested_name, options? }` | `{ exported: true, cancelled?, page_count?, size_bytes? }` | Compila una plantilla `@platform/*` o `templates/*.typ` y guarda el PDF con `save_dialog_atomic`. |
| `export_batch_pdf` | `host.reports.export_batch(template, items, suggested_name, options?)` | `{ template, items, suggested_name, options? }` | `{ exported: true, cancelled?, page_count?, item_count? }` | Compila múltiples documentos en un único PDF con saltos de página automáticos *(Fase 6)*. |
| `render_preview` | `host.reports.preview(template, data, options?, page_range?)` | `{ template, data, options?, page_range? }` | `{ page_count, pages: [{ page, svg }], compile_ms }` | Renderiza páginas SVG servidas en el shell exclusivamente mediante `<img src="blob:...">` *(Fase 2)*. |
| `render_from_sqlite` | `host.reports.from_sqlite(template, db, queries, extra_data?, output?, suggested_name?, options?, page_range?)` | `{ template, db, queries, ... }` | Vista previa SVG o exportación PDF | Ejecuta consultas SQLite en modo solo lectura directo en Rust y alimenta Typst sin serializar filas por WASM *(Fase 2)*. |

**Catálogo completo de plantillas integradas (`src-tauri/src/plugins/typst_templates.rs` + `typst_barcodes.rs`):**
- `@platform/table:1.0` (tabla multipágina con alineación por columna y fila de totales).
- `@platform/report:1.0` (informe ejecutivo con KPIs, secciones, tablas, portada opcional `include_cover` y tabla de contenidos `include_toc`).
- `@platform/receipt:1.0` (comprobante / ticket térmico `58 mm` u `80 mm` y A4, con código QR / barras 1D).
- `@platform/letter:1.0` y `@platform/letter-official:1.0` (notas formales, membretes múltiples por perfil, firma gráfica y bloques de conformidad).
- `@platform/invoice:1.0` (factura detallada con desglose impositivo, alícuotas, subtotales y QR).
- `@platform/labels:1.0` (planchas de etiquetas autoadhesivas con códigos Code128 / EAN-13 / QR en SVG vectorial *in-tree*).
- `@platform/certificate:1.0` (certificado / constancia apaisada con marco y firma).
- `@platform/calendar:1.0` (agenda mensual imprimible en grilla A4).
- `@platform/catalog:1.0` (catálogo visual de productos/servicios agrupados por categoría y precios).

**Estructura de `options`:**

```json
{
  "title": "Historial de gastos",
  "paper": "a4",
  "fixed_date": null,
  "tz": "UTC",
  "locale": "es-AR"
}
```

---

## 6. Subsistemas Nativos Aislados: `native.net` y `native.files`

### 6.1 `native.net` — Acceso HTTPS Aislado

- **Motor:** `reqwest` con `rustls-tls` y verificación de certificados raíz del SO (`rustls-platform-verifier`). Prohibido deshabilitar validación TLS.
- **Esquema y métodos:** Solo `https://` (TLS 1.2 o superior). Si el módulo intenta otro esquema, devuelve `E_UNSUPPORTED_SCHEME`. Si intenta un método HTTP no incluido en `[permissions.net].allowed_methods`, devuelve `E_PERMISSION_DENIED`.
- **Lista blanca de hosts exactos (`allowed_hosts`):** En Fase 1 solo se aceptan **dominios exactos en minúsculas** (sin punto final, sin comodines `*`, sin literales IP y normalizados con Punycode/IDNA). Solo se permite puerto implícito `443`.
- **Dos rutas explícitas para anti-SSRF y *DNS Rebinding*:**
  - **Ruta directa (sin proxy configurado):** Antes de abrir TCP, Rust resuelve DNS, normaliza direcciones IPv6 mapeadas a IPv4 (`::ffff:a.b.c.d`) y bloquea los rangos RFC 6890 no globales (como mínimo):
    - IPv4: `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `224.0.0.0/4`, `240.0.0.0/4`.
    - IPv6: `::/128`, `::/96`, `::1/128`, `::ffff:0:0/96`, `64:ff9b::/96`, `64:ff9b:1::/48`, `100::/64`, `2001::/32`, `2001:db8::/32`, `2002::/16`, `fc00::/7`, `fe80::/10`, `ff00::/8`.
    - Aplica **DNS *pinning*** (fija la IP validada para esa conexión) para evitar ataques de *DNS Rebinding* (cambiar la IP entre verificación y conexión).
  - **Ruta con proxy (solo `HTTPS_PROXY`/`ALL_PROXY` del entorno del SO, nunca provisto por el módulo):** Permite abrir TCP hacia la dirección del proxy confiable del usuario/SO (que puede ser loopback o LAN) y sigue aplicando `https://`, `allowed_hosts`, validación TLS 1.2+ y control de redirecciones sobre la URL destino lógica. *(Nota: en modo proxy, la validación de IP destino queda delegada al proxy.)*
- **Redirecciones explícitas (sin `Policy::custom`):** `reqwest` **DEBE** configurarse con `redirect::Policy::none()`. Rust ejecuta un bucle manual de hasta **5 saltos** que re-valida cada destino (`https://`, `allowed_hosts`, ruta directa/proxy) y construye cabeceras limpias eliminando `Authorization`, `Proxy-Authorization` y `Cookie` si cambia el origen (`scheme + host + port`).
- **Cabeceras y respuestas:**
  - Bloquea que el módulo envíe cabeceras *hop-by-hop* o falsificadas (`Host`, `Content-Length`, `Transfer-Encoding`, `Proxy-Authorization`). Impone `User-Agent: paltaforma/<host_version> (<module_id>)`.
  - Respuestas HTTP `4xx`/`5xx` devuelven `ok: true` con `{ status, headers, data, final_url }` (solo fallos de red/TLS/política devuelven `ok: false`).
  - `body` en `POST`/`PUT`/`PATCH` acepta objeto JSON (serializado automáticamente con `Content-Type: application/json`) o cadena UTF-8.
- **Límites fijos de Fase 1:** `max_request_bytes = 2 MB`, `max_response_bytes = 2 MB` (alineado con `capability_call`), `timeout_ms = 15.000` (tope `60.000`), concurrencia **4** por módulo / **16** global.

#### 6.1.1 Contrato de Métodos de `native.net`

| Método IPC (`native.net`) | Método `host_sdk` | Parámetros | Respuesta | Descripción |
| --- | --- | --- | --- | --- |
| `request` | `host.net.request(method, url, ...)` (alias `.get()`, `.post()`) | `{ method, url, headers?, query?, body?, response_type: "json" \| "text", timeout_ms? }` | `{ status, headers, data, final_url }` | Ejecuta una petición HTTPS validada. |

*(En Fase 1 se omiten `allowed_hosts` con comodines, `download_and_save`, `check_host`, `net_cache`, `allow_user_urls`, `auth_profiles` y respuestas `bytes`.)*

### 6.2 `native.files` — Acceso Local por Patrón *Powerbox*

En Fase 1, `native.files` usa `tauri-plugin-dialog` y un `FileHandleStore` en memoria aislado por `(module_id, "default")`.

- **Solo lectura por *handle* efímero:** `file_handle` (`fh_...`) tiene un TTL de **30 minutos** renovable por uso y se invalida al cerrar la instancia o al revocar el permiso. El ciclo de vida del `file_handle` en formularios declarativos lo gestiona el componente `file-picker` del shell (invoca `release` automáticamente al quitar/reemplazar el archivo o cerrar la vista, sin depender de `try/finally` en Python).
- **Validación en doble capa (diálogo + Rust):**
  1. `extensions` y `max_bytes` pasados en tiempo de llamada solo pueden **restringir** (nunca ampliar) lo declarado en `[permissions.files]`.
  2. Rechazo de archivos especiales/dispositivos y enlaces simbólicos (resolución con `O_NOFOLLOW` cuando el SO lo soporta).
  3. Tamaño `<= max_file_size_mb` (por defecto **25 MB**).
  4. Validación de *magic bytes* para formatos binarios soportados; para `.csv`/`.txt` en Fase 1, validación de UTF-8 (rechaza bytes NUL `\0` binarios).
- **`suggested_name` saneado (usado por `save_dialog_atomic`):** Antes de abrir "Guardar como...", Rust elimina separadores de ruta (`/`, `\`), `..` y caracteres de control/reservados en Windows (`<>:"|?*`). Si queda vacío, usa `"informe.pdf"` / `"export.csv"`.
- **Escritura atómica interna (`save_dialog_atomic`):** `native.sqlite::export_file` y `native.typst::export_pdf` comparten un único helper en Rust que escribe a un archivo temporal en el **mismo directorio destino**, llama a `sync_all()` y ejecuta `rename`. Ante fallo o cancelación, borra el archivo temporal.
- **`read_text` paginable por bytes:** Solo soporta `encoding = "utf-8"` en Fase 1 (otro valor devuelve `E_INVALID_PARAMS`). Acepta `offset` (byte inicial, por defecto `0`) y retrocede al último límite válido de *codepoint* UTF-8 cuando `max_bytes` corta un carácter multibyte, devolviendo `next_offset` para permitir leer archivos grandes (hasta 25 MB) por bloques.

#### 6.2.1 Contrato de Métodos de `native.files`

| Método IPC (`native.files`) | Método `host_sdk` | Parámetros | Respuesta | Descripción |
| --- | --- | --- | --- | --- |
| `pick_open` | `host.files.pick_open(...)` | `{ multiple?, extensions?, title?, max_bytes? }` | `{ cancelled, files: [{ file_handle, display_name, extension, size_bytes, mime_guess }] }` | Abre selector nativo de lectura y devuelve *handles* validados. |
| `stat` | `.stat(file_handle)` | `{ file_handle }` | `{ display_name, extension, size_bytes, mime_guess, expires_at }` | Metadatos seguros (nunca rutas físicas). |
| `read_text` | `.read_text(file_handle, offset?, max_bytes?)` | `{ file_handle, offset?, max_bytes? }` | `{ text, truncated, next_offset }` | Lee texto UTF-8 por bloques (máx. **1,5 MB** por llamada) sin cortar *codepoints*. |
| `release` | `.release(file_handle)` | `{ file_handle }` | `{ released: true }` | Libera el `file_handle` antes de que venza su TTL. |

*(La API `write_handle`, carpetas persistentes `folder_id`, `private_storage_mb` y *Drag & Drop* pasan a Fases 2 y 3.)*

---

## 7. Módulos Nativos *In-Tree*

### 7.1 Despacho Tipado (`enum NativeCapability`) y Tipos de Permiso

En Fase 1 existen exactamente cinco módulos *in-tree* fijos (`native.sqlite`, `native.typst`, `native.net`, `native.files`, `native.host`). El `CapabilityBroker` despacha directamente mediante un `enum` tipado de Rust (sin `#[async_trait] pub trait NativePlugin` dinámico hasta que existan plugins externos):

- **`GrantedScopes`** (leído de `config/permissions.json`):
  - `sqlite: BTreeMap<String, SqliteScope>` (`mode: ReadOnly | ReadWrite`, `max_size_mb: u32`)
  - `typst: Option<TypstScope>` (`enabled: bool`, `allowed_templates: Vec<String>`)
  - `net: Option<NetScope>` (`allowed_hosts: Vec<String>`, `allowed_methods: Vec<String>`)
  - `files: Option<FilesScope>` (`read_extensions: Vec<String>`, `write_extensions: Vec<String>`, `max_file_size_mb: u32`)
- **`CancellationToken` (alcance):** Se crea **un token por cada `request_id`** en curso. Se cancela si: (a) el usuario pulsa **Cancelar** (comando Tauri `capability_cancel { request_id }`), (b) vence el timeout de la operación o (c) se cierra la instancia de la aplicación.

### 7.2 Requisitos para Módulos *In-Tree*

1. Todo I/O bloqueante o cómputo CPU intensivo **DEBE** correr en `tokio::task::spawn_blocking`.
2. Los permisos **DEBEN** validarse al instalar el módulo y en cada llamada.
3. Operaciones de más de 500 ms **DEBEN** respetar el `CancellationToken` de la petición.
4. Los mensajes de error **NO DEBEN** exponer rutas absolutas del SO, cabeceras de autorización ni trazas internas.
5. Las pruebas unitarias **DEBEN** cubrir: denegación de permisos, cuotas excedidas y cancelación; bloqueo de `VACUUM INTO` y `sqlite3_stmt_readonly()` (`native.sqlite`); límites y saneamiento de `suggested_name` (`native.typst`); rutas Direct vs. Proxied, anti-SSRF IPv4/IPv6 y bucle de redirecciones (`native.net`); *magic bytes*, UTF-8 `offset`/`next_offset` y TTL (`native.files`); y cuota/atomicidad de `app_settings.json` (`native.host`).

### 7.3 Contrato de `native.host` (`host.ui` y `host.app`)

| Método IPC (`native.host`) | Método `host_sdk` | Parámetros | Respuesta | Descripción |
| --- | --- | --- | --- | --- |
| `ui_progress` | `host.ui.progress(fraction, message)` | `{ fraction: 0.0..1.0, message }` | `{ ok: true }` | Actualiza la barra de progreso de la tarea activa. |
| `ui_notify` | `host.ui.notify(level, message)` | `{ level: "info" \| "success" \| "warning" \| "error", message }` | `{ ok: true }` | Muestra una notificación no bloqueante en el marco del host. |
| `app_profile_name` | `host.app.profile_name()` | `{}` | `{ profile_id, label }` | Devuelve `{ profile_id: "default", label: "Principal" }` en Fase 1. |
| `app_settings_get` | `host.app.settings_get(key, default?)` | `{ key, default? }` | `{ value }` | Lee una clave de `app_settings.json`. |
| `app_settings_set` | `host.app.settings_set(key, value)` | `{ key, value }` | `{ ok: true }` | Escribe una clave en `app_settings.json` de forma atómica (máx. **256 KB** totales, profundidad JSON máx. **8**, máx. **100 claves**). |

---

## 8. Módulos Python y Mapeo Canónico de `host_sdk`

### 8.1 Estructura del Paquete (`.palta` / `.zip`)

```text
gestor-gastos-1.0.0.palta    # Contenedor ZIP determinista generado con `scripts/package-app.py`
├── module.toml              # Manifiesto obligatorio
├── main.py                  # Punto de entrada declarado en `entry`
├── assets/
│   └── icon.png             # Opcional: únicamente PNG <= 128 KB (sin SVG en Fase 1)
└── src/                     # Opcional: submódulos Python adicionales
    └── logic.py
```

**Protección al extraer `.zip` y actualización:**

- El instalador mide **bytes descomprimidos reales en *streaming*** (no confía en la cabecera del directorio central) y rechaza paquetes que superen **10 MB** comprimidos, **50 MB** descomprimidos, **1.000 entradas**, relación `> 100:1`, entradas con `..`/rutas absolutas (*zip-slip*) o enlaces simbólicos.
- Todo `.zip` local sin firma muestra un aviso de confianza explícito antes del diálogo de permisos.
- **Actualización / reinstalación:** Si `module_id` ya está instalado con una versión menor, el host vuelve a pedir consentimiento si los permisos crecen, respalda las bases en `backups/` y reemplaza el código activo en `versions/<nueva>/`. Los *downgrades* de versión se rechazan salvo que vos desinstales primero.

### 8.2 Manifiesto `module.toml`

```toml
[module]
id = "org.ejemplo.gestor-gastos"      # [a-z0-9.-], máx. 100 chars; sin "..", ni punto inicial/final, ni segmentos vacíos
name = "Gestor de Gastos"
summary = "Registra gastos, importa CSV, consulta cotizaciones y genera informes PDF."
category = "Finanzas personales"
keywords = ["gastos", "csv", "pdf"]
version = "1.0.0"                     # SemVer estricto
author = "Equipo Ejemplo"
license = "MIT"
min_host_version = "0.1.0"            # SemVer mínima del binario host (independiente de la revisión del RFC)
entry = "main.py"
icon = "assets/icon.png"

[runtime]
python_api = "3.12"
# Solo paquetes presentes en runtime-lock.json del host (pydantic v2 incluye pydantic-core wasm32)
dependencies = [
    "pydantic>=2.7,<3.0",
    "python-dateutil>=2.9"
]

[typst]
default_paper = "a4"                  # "a4" | "us-letter"

[ui]
mode = "declarative"

[permissions.sqlite.principal]
mode = "read_write"                   # "read_only" | "read_write"
max_size_mb = 200                     # Rango: 1..2048 MB
description = "Almacena tus gastos y categorías en tu equipo."

[permissions.typst]
enabled = true
allowed_templates = ["@platform/table:1.0"]
description = "Genera informes en PDF."

[permissions.net]
allowed_hosts = ["api.dolarapi.com"]  # Dominios exactos (sin comodines ni IPs)
allowed_methods = ["GET"]
description = "Consulta cotizaciones por HTTPS."

[permissions.files]
read_extensions = [".csv", ".txt"]
write_extensions = [".csv", ".pdf"]
max_file_size_mb = 25
description = "Permite elegir archivos CSV o TXT para importar y guardar informes."
```

### 8.3 Tabla Canónica de Mapeo (`module.toml` -> Rust -> Python)

| Clave en `module.toml` | Capacidad Rust (`CapabilityRequest.capability`) | Espacio de nombres Python (`host_sdk` importado como `host`) |
| --- | --- | --- |
| `[permissions.sqlite.<alias>]` | `native.sqlite` | `host.sqlite(alias)` |
| `[permissions.typst]` | `native.typst` | `host.reports` |
| `[permissions.net]` | `native.net` | `host.net` |
| `[permissions.files]` | `native.files` | `host.files` |
| `[permissions.folders]` *(Fase 3)* | `native.files` | `host.files.pick_folder`, `folder_*` |
| `[permissions.sidecar]` *(Fase 3)* | `native.sidecar` | `host.sidecar` |
| `[exchange.feeds.<feed_id>]` / `[permissions.exchange]` *(Fase 4, §12)* | `native.exchange` | `host.exchange` |
| *(siempre disponible)* | `native.host` | `host.ui`, `host.app` |

### 8.4 Contrato del Módulo Python

1. **Dependencias:** Solo paquetes incluidos en `runtime-lock.json` del host. **NO DEBEN** usarse `requests`, `httpx`, `urllib.request`, `pyfetch`, `subprocess`, `multiprocessing`, `ctypes` ni `socket`.
2. **Funciones exportadas (`async def`):** Cada una de las siguientes funciones es opcional (**PUEDE** omitirse), pero si existe **DEBE** declararse como `async def` y el módulo **NO DEBE** exportar otros puntos de entrada de ciclo de vida: `init`, `get_ui_schema`, `run_action`, `on_unload`. En bucles largos **DEBE** ceder control con `await asyncio.sleep(0)`.
3. **Esquema SQLite versionado:** Todo cambio de esquema **DEBE** ejecutarse mediante `host.sqlite(alias).migrate(...)` dentro de `init()`.
4. **Identificador de archivo:** El token de archivo se llama siempre `file_handle`.
5. **Rendimiento y memoria:** Objetivo de memoria del Worker **`< 256 MB`** y arranque de instancia **`< 4 s`** en equipo de referencia (4 núcleos, 8 GB RAM, SSD, con *bootstrap* ya en caché local). El shell **PUEDE** cachear el módulo WebAssembly compilado si el WebView de la plataforma lo soporta de forma persistente (se verificará en pruebas por SO).
6. **Código de referencia y herramientas SDK/CLI:**
   - Aplicaciones de referencia: [examples/gestor-gastos/main.py](examples/gestor-gastos/main.py), [examples/kitchen-sink/main.py](examples/kitchen-sink/main.py) y [examples/estudio-facturacion/main.py](examples/estudio-facturacion/main.py).
   - Stubs tipados y simulador offline: `sdk/host.pyi` (sincronizado automáticamente con `docs/SDK.md` y validado en `sdk/test_simulator.py`), `sdk/host_simulator.py`, `sdk/cookbook.py` y `sdk/module-manifest.schema.json`.
   - CLI oficial `scripts/paltaforma-cli.py` (con soporte documental en `scripts/cli_docs.py`): subcomandos `new` (`--ci`, `--multi-file`, `--vscode`), `check` (`--strict`), `pack` (`--dev`), `diff`, `test`, `inspect`, `registry`, `docs` (`--user-guide`, `--lang`), `init-workspace`, `logs`, `doctor`, `bench`, `preview-schema`, `seed`, `sdk-docs`, `example-manifest`, `sign`, `bundle-offline` y `audit-module`.

---

## 9. Aplicaciones Individuales, UI Declarativa y Respaldos

### 9.1 Ciclo de Vida, Lanzador y Recuperación

- **Lanzador:** Vista inicial con tarjetas (ícono PNG, nombre, resumen, estado `Activa`/`Cerrada`), buscador por texto, botón **Mensajes (N)** (historial de mensajes de sesión) y botón *"Instalar paquete (.palta)"* (también acepta `.zip`).
- **Marco del host por aplicación abierta:** Botón **Apps**, indicador de permisos (local / dominios HTTPS), botón **Mensajes (N)**, menú **Mis datos** (respaldar `.appbackup`, restaurar, exportar `.db`/`.csv`), menú **Ajustes** (revocar permisos), barra de progreso (que se oculta al finalizar cada acción) y botón **Cancelar**.
- **Heartbeat y recuperación ante fallos:** El *heartbeat* arranca una vez completado el `boot` de Pyodide; el shell envía `ping` cada **5 s**, muestra el aviso de recuperación a los **15 s** sin respuesta (o ante cierre inesperado por OOM) y lo oculta automáticamente en cuanto el Worker vuelve a responder. Al cerrar una instancia, espera `on_unload()` hasta **2 s** antes de terminar el Worker.
- **Opciones de desinstalación:** *"Quitar aplicación y conservar mis datos"* (opción predeterminada) o *"Borrar aplicación y todos sus datos"*, revocando siempre los permisos asociados.

### 9.2 Respaldo Portable `.appbackup` (ZIP Plano)

```text
gestor-gastos-default-2026-12-23.appbackup (archivo ZIP)
├── backup.json              # module_id, module_version, schema_versions, created_at, host_version, sha256
├── manifest.toml            # Copia informativa de module.toml (NO altera permisos efectivos al restaurar)
├── app_settings.json        # Preferencias propias de la aplicación
└── db/
    └── <alias>.db           # Copias consistentes vía API online backup de SQLite
```

El identificador en `backup.json` **DEBE** ser `module_id`. Al restaurar, el host:
1. Aplica límites anti *zip-slip* y anti *zip-bomb* en *streaming* (tope **2 GB** descomprimidos según `max_size_mb`).
2. Verifica `module_id` y hashes SHA-256.
3. Ejecuta `PRAGMA integrity_check` en cada `.db` antes de reemplazar el archivo activo (previa copia automática del estado actual).
4. **No** amplía permisos efectivos a partir de `manifest.toml` dentro del respaldo.
5. **Cifrado, retención GFS y paquete maestro de migración (`.paltamaster`):**
   - Desde Fase 2, `.appbackup` soporta cifrado autenticado `XChaCha20-Poly1305` + `Argon2id` (encabezado `PALTAENC` con AAD), clave de auto-respaldo en el llavero del SO, recifrado (*rekey*) sin restaurar, restauración selectiva y comparación (`diff`) entre dos respaldos.
   - Los respaldos automáticos soportan programación semanal y esquema de retención **GFS** (*abuelo-padre-hijo*: 1 mensual + últimos 4 semanales + diarios recientes) además de verificación mensual silenciosa de integridad SQLite.
   - Para cambio completo de equipo, el asistente **«Empaquetar todo `paltaforma`»** genera un paquete maestro `.paltamaster` cifrado con todas las aplicaciones instaladas, perfiles, plantillas y preferencias no secretas.

### 9.3 Interfaz Declarativa y Paquete de Controles (`src/controls/`)

- **Vistas declarativas de nivel superior:** `form`, `data_table`, `dashboard`, `markdown` (con buscador interno, exportación directa a PDF vía `@platform/report:1.0` y **modo presentación de diapositivas** separadas por `---`), `kanban` (tablero accesible con movimiento por teclado y mouse en `src/controls/board-calendar.ts`) y `calendar` (agenda mensual interactiva).
- **Controles de carga de datos (`src/controls/inputs.ts` + `drafts.ts`):** texto (`email`, `uri`), fecha/hora (`date`, `time`, `date-time`, `date-range`), número/entero, moneda regional `x-ui: "currency"`, slider `x-ui: "range"`, selector `enum`, `x-ui: "combobox"`, `x-ui: "autocomplete"` (respaldado por acción Python), `x-ui: "segmented"`, `x-ui: "radio"`, `x-ui: "multiselect"`, etiquetas `x-ui: "tags"`, booleano / `x-ui: "switch"`, `x-ui: "color"`, `x-ui: "rating"`, `x-ui: "duration"` (`HH:MM`), `x-ui: "repeater"` (ítems hijos dinámicos), `x-ui: "stepper"` (asistente multipaso), `x-ui: "signature-pad"` (captura de trazo a PNG), `x-ui: "json-viewer"` y `x-ui: "file-picker"` (con *Drag & Drop* puntual, vista previa CSV/XLSX/ZIP, mapeo de columnas, conversor de separador decimal `,` ↔ `.`, pegado TSV desde planillas y descarga de plantilla CSV de ejemplo), además de presets de formulario y borradores de sesión.
- **Controles de redacción de texto (`src/controls/text-editor.ts`):** `x-ui: "textarea"` y `x-ui: "markdown-editor"` (barra de formato, modos **Editar / Dividida / Vista previa**, corrector ortográfico `es-AR`, buscar/reemplazar `Ctrl+H`, snippets `/`, modo máquina de escribir, modo enfoque de párrafo y meta de palabras con barra de progreso) y `x-ui: "code"` (con validación JSON en vivo).
- **Visualización y tablas (`src/controls/visualization.ts`, `data-table.ts`, `viz-widgets.ts`):** `cards` (KPIs con *sparklines* y copia en un clic), `chart` (SVG DOM puro con paleta Okabe-Ito accesible y cero `innerHTML`: `bar`, `bar-horizontal`, `line`, `donut`, `stacked_bar`, `stacked_area`, `scatter`, `combo`, `waterfall`, `flowchart`, `bar-race`), `calendar_heatmap`, `funnel`, `gauge`, `progress_list`, `key_value`, `timeline`, `diff`, `table` / `data_table` (filtro cliente, presets de filtro, agrupación con subtotales, edición inline opcional, acciones por fila/lote, comparador visual de 2 filas y *drawer* de detalle) y `dashboard` personalizable (reordenar, ocultar y fijar tarjetas).

---

## 10. CI/CD y Publicación Estática

El repositorio cuenta con dos flujos automatizados en `.github/workflows/`:

1. **`ci-host.yml` (verificación continua en cada `push` y `pull_request`):**
   - **`frontend`:** `tsc --noEmit && vite build` y `vitest run` (20 suites / 80 pruebas unitarias y de contrato estático Rust ↔ TS ↔ plantillas, incluyendo prohibición de `any`).
   - **`python-sdk`:** pruebas de `sdk/test_simulator.py` (paridad `host.pyi` ↔ `host_simulator.py` ↔ `docs/SDK.md`, auditoría AST y CLI), validación `paltaforma-cli.py check` sobre todos los módulos de `examples/*/` y ejecución de recetas de `sdk/cookbook.py`.
   - **`rust-host` (matriz Linux `ubuntu-22.04` con `libwebkit2gtk-4.1-dev`, `macos-latest` y `windows-latest`):** `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` y `cargo test` (51 pruebas unitarias y de seguridad sobre los módulos *in-tree*, `CapabilityBroker`, instalador, manifiestos y respaldos).
2. **`pages.yml` (publicación estática en GitHub Pages):**
   - Valida los módulos de ejemplo, empaqueta `.palta` deterministas, construye el directorio estático (`site/registry.json`, catálogos de plantillas y extensiones, manual y *landing page*) mediante `scripts/build-pages-directory.py` y firma opcionalmente `registry.json` con `minisign`.

---

## 11. Checklist de Criterios de Aceptación (Fase 1)

### 11.1 Host y Subsistemas Nativos

- [x] *Bootstrap* inicial descarga Pyodide (`0.27.5`) y 6 *wheels* fijados con verificación SHA-256, progreso, cancelación y modo offline posterior (§2.2 — `bootstrap.rs`, `runtime-lock.json`).
- [x] El proxy `postMessage` guarda `instance_token` en un `Map` privado, sobrescribe cualquier token entrante y el WebView principal bloquea HTML crudo en `markdown` e íconos SVG (§2.1, §3.2–§3.3 — `proxy.ts`, `controls/text-editor.ts`, `installer.rs`).
- [x] Esquema `paltaforma-rt` aislado por prefijo de sesión, puente `read_runtime_asset` y CSP emitida por superficie según matriz por SO (§3.2 — `protocol.rs`, `lib.rs`, `tauri.conf.json`).
- [x] `config/settings.json` no almacena claves ni secretos (§2.3 — `config.rs`).
- [x] `native.sqlite` cumple las reglas de `WAL` solo en `read_write`, `sqlite3_stmt_readonly()`, bloqueos del *authorizer* (incl. `VACUUM INTO`), cuotas de `-wal`/`backups/` y validación de `table` en `export_file` (§4.1–§4.3 — `plugins/sqlite.rs`).
- [x] `native.typst` usa versión exacta `=0.14.2` en `Cargo.toml`/`Cargo.lock`, compila solo `@platform/table:1.0` y `@platform/report:1.0` en PDF 1.7 (`a4`/`us-letter`), sanea `suggested_name` y respeta `datetime.today()` (§5.1–§5.3 — `plugins/typst_pdf.rs`).
- [x] `native.net` aplica dominios exactos, rutas Direct vs. Proxied, rangos RFC 6890 IPv4/IPv6, DNS *pinning* y bucle manual de redirecciones con `Policy::none()` (§6.1 — `plugins/net.rs`).
- [x] `native.files` aplica solo lectura con `file_handle` (TTL 30 min, *magic bytes*/UTF-8, `offset`/`next_offset`) y `save_dialog_atomic` compartido (§6.2 — `plugins/files.rs`, `plugins/mod.rs`).
- [x] `native.host` acota y escribe atómicamente `app_settings.json`, e incluye historial de mensajes de sesión en el shell (§7.3 — `plugins/host.rs`, `history.ts`).
- [ ] Decisión sobre *App Sandbox* en macOS documentada antes del primer instalador público (§3.6 — pendiente antes del release público de macOS).

### 11.2 Módulos Python y Aplicaciones de Referencia

- [x] `module.toml` válido (`module.id` sin `..`, `min_host_version = "0.1.0"`) y dependencias presentes en `runtime-lock.json` (§8.2, §8.4 — verificado por `manifest::tests::validates_repo_example_manifests`).
- [x] Extracción `.palta`/`.zip` validada en *streaming* contra *zip-bomb*/*zip-slip*, con aviso para paquetes locales sin firma y script determinista `scripts/package-app.py` (§8.1 — `installer.rs`).
- [x] `file_handle` y `module_id` consistentes en API, UI declarativa y `.appbackup` (§8.4, §9.2).
- [x] `examples/gestor-gastos/main.py` pagina correctamente (`LIMIT 51`), maneja `E_OFFLINE`/`truncated` y exporta PDF en `a4`; `examples/kitchen-sink/main.py` ejercita todo el paquete `src/controls/` (§8.4, §9.3).
- [x] Respaldo/restauración `.appbackup` con `PRAGMA integrity_check` y modo offline verificados (§9.2 — `backup::tests`).
- [ ] Arranque `< 4 s`, memoria del Worker `< 256 MB` y *smoke tests* de WebView/Worker en Windows y macOS medidos en equipo de referencia / CI (§8.4, §10 — validado manualmente en Linux WebKitGTK; falta benchmark formal multi-SO).

## 12. Subsistema Nativo de Intercambio Mediado entre Aplicaciones (`native.exchange` — Estrategia B)

Esta sección especifica la arquitectura normativa de **Fase 4** para compartir datos entre aplicaciones instaladas en `paltaforma` de forma mediada por el host, adoptando la **Estrategia B: Fuentes de Datos de Solo Lectura (*Mediated Read-Only Feeds*)**.

### 12.1 Propósito y Alcance de la Estrategia B

Muchas aplicaciones de productividad local comparten datos maestros (por ejemplo, clientes/proveedores, categorías contables, catálogo de productos o resúmenes de gastos). Compartir archivos `.db` crudos rompería el encapsulamiento de esquemas internos, las migraciones y la privacidad de tablas internas; por otro lado, un bus libre entre Workers violaría el aislamiento y el tope de memoria.

La **Estrategia B** resuelve este problema mediante **fuentes de datos contractuales de solo lectura** mediadas por un `ExchangeBroker` dentro de `CapabilityBroker`:

1. Una aplicación **proveedora** publica una o más fuentes con nombre (`feed_id`) asociadas a un **esquema contractual versionado** (por ejemplo `palta.contact/v1`), respaldadas prioritariamente por una **`VIEW` SQLite de solo lectura** (`mode = "sqlite_view"`) o, de forma opcional en una etapa posterior, por un handler computado en Python (`mode = "python"`).
2. Una aplicación **consumidora** declara únicamente qué **esquemas** sabe consumir (`consumes`), nunca un `module_id` rígido ni tablas SQLite internas de otra aplicación.
3. El usuario vincula explícitamente `(app_proveedora, perfil_origen, feed_id) ──[solo lectura]──▶ (app_consumidora, perfil_destino)` mediante un diálogo *Powerbox* del Shell o desde la pestaña **«Mis datos»**.
4. En el modo principal `sqlite_view`, **Rust ejecuta la lectura directo contra la `VIEW` en modo `SQLITE_OPEN_READ_ONLY`**, aplicando filtros estructurados seguros, paginación y validación de esquema **sin despertar un Worker adicional** para la app proveedora.

*(Los patrones complementarios de envío puntual tipo Intents/Buzón y el selector interactivo de un único registro quedan registrados como extensiones futuras fuera del alcance inicial de la Estrategia B.)*

### 12.2 Principios de Seguridad y Modelo de Amenazas

Toda implementación de `native.exchange` **DEBE** cumplir las siguientes invariantes:

1. **Acoplamiento por contrato, nunca por identidad interna:** La consumidora **NO DEBE** especificar ni conocer el `module_id`, `profile_id` ni rutas físicas del proveedor; opera exclusivamente con un `link_id` opaco (`lnk_...`) emitido por el Host tras aprobación del usuario.
2. **Cero enumeración (*No Discovery*):** Ningún módulo Python puede listar qué otras aplicaciones, perfiles o fuentes existen en el equipo. Si una consumidora invoca `request_link(schema)` y el usuario cancela —o no existen proveedores instalados—, el Host devuelve únicamente `{ "linked": false }` sin revelar si hay apps instaladas.
3. **Frontera explícita entre perfiles:** Cada vínculo pertenece a la tupla exacta `(source_module_id, source_profile_id, feed_id) -> (target_module_id, target_profile_id)`. Si `source_profile_id != target_profile_id`, el modal de autorización **DEBE** mostrar una advertencia destacada de cruce de perfiles (por ejemplo: *«Estás conectando datos del perfil "Personal" hacia el perfil "Empresa"»*).
4. **Mitigación de exfiltración encadenada (*Local → Red* / *Confused Deputy*):**
   - Antes de crear un vínculo, el Host inspecciona `GrantedScopes` de la app consumidora. Si la consumidora posee `[permissions.net]` (acceso a Internet o LAN) y la proveedora **no** posee acceso a red, el diálogo *Powerbox* **DEBE** mostrar una alerta de riesgo explícita (*«Atención: esta app tiene acceso a Internet (`api.ejemplo.com`) y va a poder leer datos de una app 100% local»*) y exigir confirmación adicional.
   - Todo acceso a un feed queda registrado en la auditoría de intercambios y puede revocarse al instante desde «Mis datos».
5. **Aislamiento estricto de SQLite en `sqlite_view`:**
   - El consumidor **NUNCA** envía SQL. Solo envía filtros estructurados (`field`, `op`, `value`) y `search`/`limit`/`offset`.
   - Rust verifica que `<view>` exista en `sqlite_master` con `type = 'view'` y que las columnas solicitadas coincidan exactamente con las declaradas en `module.toml` (identificadores validados con `[a-zA-Z_][a-zA-Z0-9_]*` y escapados entre comillas dobles).
   - La conexión se abre con `OpenFlags::SQLITE_OPEN_READ_ONLY`, `PRAGMA trusted_schema = OFF`, `PRAGMA query_only = ON`, `Connection::authorizer` bloqueando `ATTACH`, `PRAGMA` y funciones peligrosas, y `progress_handler` conectado a `CancellationToken` con timeout máximo de **3.000 ms**.
6. **Cuotas, límites y anti-reentrancia:**
   - Tope por consulta: `max_rows <= 500` (el mínimo entre la declaración del proveedor y el tope del host) y payload serializado `<= 1,5 MB` (con `"truncated": true` si se supera).
   - *Rate limit* por vínculo: máximo **30 consultas/minuto** (token-bucket en `ExchangeBroker`).
   - En `mode = "python"` (Hito B.4), un handler `on_feed_query` **NO DEBE** consultar otros feeds (`hop_count <= 1`); cualquier intento reentrante falla con `E_EXCHANGE_REENTRANT`.
7. **Seguridad en respaldos `.appbackup` y desinstalación:**
   - Al restaurar un respaldo `.appbackup` o clonar un perfil, cualquier vínculo previo que involucre a ese `(module_id, profile_id)` **DEBE** quedar en estado `paused` hasta reactivación manual por el usuario.
   - Al desinstalar una app o borrar un perfil, el Host revoca y elimina automáticamente todos los vínculos en los que participe como origen o destino.

### 12.3 Arquitectura y Almacenamiento en Disco

```text
+-------------------------------------------------------------------------+
|                  WebView Principal (TCB - Shell UI)                     |
|  - Modal Powerbox: "Conectar fuente de datos" (muestra origen,          |
|    columnas expuestas, cruce de perfiles y alerta Local -> Red)         |
|  - Pestaña «Mis datos» -> «Vínculos entre aplicaciones» + Auditoría     |
+----------------------+-------------------------------+------------------+
                       |                               |
          postMessage  |                               | (solo si mode="python"
                       v                               |  y sin caché vigente)
        +----------------------------+                 v
        | Worker App B (Consumidora) |   +----------------------------+
        | host.exchange.query_feed() |   | Worker App A (Proveedora)  |
        | (solo conoce link_id)      |   | on_feed_query() [opcional] |
        +-------------+--------------+   +--------------+-------------+
                      |                                 ^
                      v                                 |
+-------------------------------------------------------------------------+
|                  CapabilityBroker + ExchangeBroker (Rust)               |
|  - Valida instance_token -> (target_module, target_profile)             |
|  - Resuelve link_id en `config/exchange_links.json` (estado == active)  |
|  - Fast-path `sqlite_view`: SELECT parametrizado en SQLITE_OPEN_READ_ONLY|
|    sobre `modules/<src>/profiles/<src_prof>/db/<db>.db` (sin Worker A)  |
|  - Valida columnas/tipos contra esquema + cuotas + rate-limit           |
|  - Registra metadatos en `logs/exchange_audit.jsonl` (sin volcar datos) |
+-------------------------------------------------------------------------+
```

**Nuevos archivos gestionados por el Host bajo `<app_data_dir>/`:**

- `config/exchange_links.json` (escritura atómica): almacena los vínculos aprobados `{ link_id, source_module_id, source_profile_id, feed_id, schema, target_module_id, target_profile_id, status: "active" | "paused", created_at, cross_profile, local_to_net_acknowledged }`.
- `logs/exchange_audit.jsonl` (rotativo, máx. 1 MB / últimos 500 eventos): registra únicamente metadatos (`timestamp`, `link_id`, `source_label`, `target_label`, `schema`, `row_count`, `duration_ms`, `outcome`), **nunca** el contenido de las filas.

### 12.4 Contrato en `module.toml` y Catálogo de Esquemas Estándar

#### Declaración en la app proveedora (`module.toml`)

```toml
[exchange.feeds.clientes]
schema = "palta.contact/v1"
mode = "sqlite_view"                      # "sqlite_view" (predeterminado) | "python" (Hito B.4)
db = "principal"                          # Alias declarado en [permissions.sqlite.<alias>]
view = "v_exchange_clientes"              # Nombre exacto de la VIEW SQLite de solo lectura
columns = ["id", "display_name", "tax_id", "email", "phone", "tags"]
filterable_fields = ["display_name", "tax_id", "email"]
searchable_fields = ["display_name", "tax_id", "email"]
max_rows = 500                            # Rango válido: 1..500
description = "Listado básico de clientes (nombre, CUIT y contacto, sin notas internas)."
```

#### Declaración en la app consumidora (`module.toml`)

```toml
[permissions.exchange]
consumes = ["palta.contact/v1", "palta.transaction/v1"]
max_links = 5                             # Rango válido: 1..20 (predeterminado: 5)
description = "Consulta clientes y movimientos en solo lectura desde otras apps que vincules."
```

#### Reglas de validación del manifiesto y frases de consentimiento

- Todo `schema` **DEBE** seguir `<namespace>.<entidad>/v<entero>` en minúsculas (`[a-z0-9._-]+/v[1-9][0-9]*`).
- En `mode = "sqlite_view"`, `db` **DEBE** existir en `[permissions.sqlite]` del proveedor, y `filterable_fields`/`searchable_fields` **DEBEN** ser subconjuntos de `columns`.
- El Host genera el texto normativo de consentimiento desde `GrantedScopes` (por ejemplo: *«Consultar en solo lectura fuentes compatibles con `palta.contact/v1` que vos conectes manualmente (hasta 5 vínculos).»*); `description` se muestra únicamente como contexto informativo.

#### Catálogo inicial de esquemas estándar (`palta.*/v1`)

| Esquema estándar | Columnas mínimas obligatorias | Columnas opcionales recomendadas | Caso de uso principal |
| --- | --- | --- | --- |
| `palta.table/v1` | *(cualquier conjunto de escalares declarados en `columns`)* | — | Intercambio tabular genérico entre cualquier par de apps. |
| `palta.contact/v1` | `id`, `display_name` | `tax_id`, `email`, `phone`, `address`, `tags` | Agenda / CRM → Facturación, presupuestos, proyectos. |
| `palta.transaction/v1` | `id`, `date`, `concept`, `amount`, `currency` | `category`, `direction`, `reference` | Gestor de Gastos → Tableros, informes fiscales, conciliación. |
| `palta.note/v1` | `id`, `title`, `markdown` | `updated_at`, `tags` | Notas / Base de conocimiento → Generadores de informes. |

También se admiten esquemas personalizados con dominio invertido (por ejemplo `org.miestudio.expediente/v1`), que validan estructura tabular de escalares JSON (`string | number | boolean | null`) según `columns` declaradas.

### 12.5 Contrato IPC (`native.exchange`), API `host_sdk` y Códigos de Error

#### Métodos IPC expuestos a Python (`native.exchange`)

| Método IPC (`native.exchange`) | Método `host_sdk` | Parámetros | Respuesta | Descripción |
| --- | --- | --- | --- | --- |
| `list_linked_feeds` | `host.exchange.list_linked_feeds(schema?)` | `{ schema? }` | `{ feeds: [{ link_id, schema, label, status, columns, filterable_fields, searchable_fields, max_rows }] }` | Lista **solo** los vínculos ya aprobados para la instancia actual (nunca otras apps no vinculadas). |
| `describe_feed` | `host.exchange.describe_feed(link_id)` | `{ link_id }` | `{ link_id, schema, label, columns, filterable_fields, searchable_fields, max_rows, mode, last_updated_at? }` | Devuelve metadatos y capacidades de filtrado de un vínculo activo. |
| `query_feed` | `host.exchange.query_feed(link_id, ...)` | `{ link_id, filters?, search?, order_by?, order_dir?, limit?, offset? }` | `{ columns, rows, truncated, total_returned, next_offset? }` | Ejecuta consulta de solo lectura validada y parametrizada. |
| `request_link` | `host.exchange.request_link(schema, reason?)` | `{ schema, reason? }` | `{ linked: bool, link_id? }` | Solicita al Shell abrir el diálogo *Powerbox* para que el usuario elija y apruebe una fuente compatible con `schema`. |

**Estructura segura de `filters` en `query_feed`:**

```json
{
  "link_id": "lnk_01J9X9A2B3",
  "filters": [
    { "field": "tax_id", "op": "eq", "value": "20-12345678-9" }
  ],
  "search": "Acosta",
  "order_by": "display_name",
  "order_dir": "asc",
  "limit": 50,
  "offset": 0
}
```

Operadores permitidos en `op`: `"eq"`, `"neq"`, `"gt"`, `"gte"`, `"lt"`, `"lte"`, `"contains"`, `"in"` (máximo 8 filtros por llamada; todos enlazados como parámetros SQL `?N` en Rust, jamás interpolados).

#### Comandos Tauri exclusivos del Shell (TCB — no accesibles desde Workers)

- `exchange_list_providers_for_schema(schema, target_module_id, target_profile_id)`: devuelve al modal *Powerbox* del Shell las fuentes compatibles instaladas junto con las banderas de advertencia `cross_profile` y `local_to_net_risk`.
- `exchange_list_links()`: lista todos los vínculos configurados para la pestaña **«Mis datos»**.
- `exchange_create_link(source_module_id, source_profile_id, feed_id, target_module_id, target_profile_id, acknowledge_local_to_net)`: persiste el vínculo de forma atómica tras confirmación explícita.
- `exchange_set_link_status(link_id, status)`: pausa o reactiva un vínculo (`"active" | "paused"`).
- `exchange_revoke_link(link_id)`: revoca e invalida el vínculo de forma inmediata.
- `exchange_get_audit(limit?)`: devuelve el historial saneado de accesos entre aplicaciones.

#### Códigos de error adicionales de `native.exchange`

- `E_LINK_NOT_FOUND`: El `link_id` no existe, fue revocado o no pertenece a la instancia llamante.
- `E_LINK_PAUSED`: El vínculo existe pero está pausado (por ejemplo, tras restaurar un `.appbackup`).
- `E_FEED_SCHEMA_MISMATCH`: La fuente del proveedor no cumple el esquema o las columnas declaradas.
- `E_FEED_VIEW_MISSING`: La `VIEW` SQLite declarada por el proveedor aún no fue creada (por ejemplo, la app proveedora nunca completó su `init()`/migración en ese perfil).
- `E_EXCHANGE_REENTRANT`: Intento prohibido de consultar un feed desde dentro de un handler `on_feed_query`.

### 12.6 Experiencia de Usuario en el Shell

- **Pestaña «Mis datos» → sección «Vínculos entre aplicaciones»:**
  - Tarjetas claras en español rioplatense: `Gestor de Gastos (Principal) ──[Movimientos · Solo lectura]──▶ Estudio & Comprobantes (Estudio)`.
  - Badges explícitos cuando aplica: `Solo lectura`, `Cruce de perfiles`, `App con red` o `Pausado`.
  - Acciones directas: **Conectar fuente**, **Pausar / Reactivar**, **Revocar** y **Ver historial de accesos**.
- **Diálogo *Powerbox* (`request_link`):** muestra nombre/ícono del proveedor, perfil, columnas exactas que se compartirán (en lenguaje claro), advertencias de perfil o red si corresponden y botones **Conectar** / **Cancelar**.
- **Paleta rápida (`Ctrl+K`):** agrega el comando *«Gestionar vínculos entre aplicaciones»* bajo la sección de Diagnóstico / Datos.

### 12.7 Plan Incremental Recomendado para Implementar la Estrategia B

La implementación **DEBE** ejecutarse en **4 hitos incrementales verificables**, manteniendo en todo momento `npm run verify:all` en verde y sin habilitar `mode = "python"` antes de consolidar el *fast-path* `sqlite_view`.

| Hito | Alcance concreto | Módulos principales a implementar/modificar | Criterio de aceptación (verificable) |
| --- | --- | --- | --- |
| **Hito B.1 — Manifiesto, Broker y *Fast-Path* `sqlite_view`** | Parseo y validación de `[exchange.feeds.*]` y `[permissions.exchange]` en `module.toml`; persistencia atómica `config/exchange_links.json`; módulo `plugins/exchange.rs` con `list_linked_feeds`, `describe_feed` y `query_feed` en `SQLITE_OPEN_READ_ONLY` + filtros parametrizados + `authorizer` + timeout 3 s + *rate limit* + validación de columnas/esquema. | `src-tauri/src/manifest.rs`, `src-tauri/src/config.rs`, `src-tauri/src/plugins/exchange.rs`, `src-tauri/src/broker.rs`, `src-tauri/src/error.rs` | Tests unitarios Rust verificando: lectura exitosa de `VIEW` sin Worker proveedor, bloqueo de tablas no declaradas/SQL injection en filtros, rechazo de `E_LINK_NOT_FOUND` cross-instancia, cuota `max_rows`/`1,5 MB` y `rate_limit`. |
| **Hito B.2 — Flujo *Powerbox*, UI en «Mis datos» y `host_sdk`** | Comandos Tauri del Shell (`exchange_*`); diálogo modal *Powerbox* para `request_link` (con alertas de cruce de perfiles y *Local → Red*); sección «Vínculos entre aplicaciones» en «Mis datos» con revocación instantánea y comando en `Ctrl+K`; API `host.exchange` en `pyodide-worker.ts` y `sdk/host.pyi`. | `src-tauri/src/lib.rs`, `src/worker/pyodide-worker.ts`, `src/proxy.ts`, `src/main.ts`, `index.html`, `src/styles.css`, `sdk/host.pyi` | Tests frontend Vitest + flujo manual: una app llama `request_link`, el usuario aprueba o cancela sin fuga de existencia, consulta el feed y al pulsar **Revocar** la siguiente llamada falla al instante con `E_LINK_NOT_FOUND`. |
| **Hito B.3 — Auditoría, Respaldos, CLI y Simulador Python** | Log rotativo `logs/exchange_audit.jsonl` (solo metadatos) + visor en «Mis datos»; pausado automático de vínculos al restaurar `.appbackup` o clonar perfil y limpieza al desinstalar/borrar perfil; soporte `host.exchange` en `sdk/host_simulator.py` y validación de `[exchange]`/`[permissions.exchange]` en `scripts/paltaforma-cli.py check`. | `src-tauri/src/plugins/exchange.rs`, `src-tauri/src/backup.rs`, `src-tauri/src/lib.rs`, `sdk/host_simulator.py`, `sdk/test_simulator.py`, `scripts/paltaforma-cli.py` | `npm run verify:all` en verde: tests de pausa post-restore en `backup::tests`, auditoría sin fuga de contenido de filas, cobertura de `paltaforma-cli.py check` y tests offline en `test_simulator.py`. |
| **Hito B.4 — Integración Piloto entre Paltapps y Feeds Computados (Opcional)** | Publicar una `VIEW` `v_exchange_gastos` (`palta.transaction/v1`) en `examples/gestor-gastos` y consumirla en solo lectura desde `examples/estudio-facturacion` para armar informes/facturación sin exportar CSV a mano. Evaluar y agregar `mode = "python"` (`on_feed_query` con caché TTL y bloqueo `E_EXCHANGE_REENTRANT`) solo si un caso real lo requiere. | `examples/gestor-gastos/`, `examples/estudio-facturacion/`, `src-tauri/src/plugins/exchange.rs` (si se activa `mode = "python"`) | Demostración E2E verificada: registrar un gasto en *Gestor de Gastos*, vincular la fuente en *Estudio & Comprobantes* y reflejar el gasto al instante en solo lectura manteniendo ambos `.db` completamente aislados. |

&#32;   

## Apéndice A: Roadmap por Fases (No Normativo)

Las capacidades siguientes quedan fuera de Fase 1 y tendrán su propio RFC antes de implementarse.

### Fase 2: Expansión (Implementada en `v0.2.0`)

- [x] Perfiles múltiples concurrentes (`profile_id`), CRUD de perfiles, suspensión por inactividad y *watchdog* con modo seguro de solo lectura (`config.rs`, `broker.rs`, `proxy.ts`, `main.ts`).
- [x] Canal binario nativo (`capability_call_binary` con `tauri::ipc::Response` / `InvokeBody::Raw`) y `write_handle` para escritura por bloques con cuota anti *sparse-file* y fallback `EXDEV` (`broker.rs`, `plugins/files.rs`).
- [x] `native.typst` ampliado: `render_from_sqlite` (solo lectura forzada), vista previa SVG en modal seguro vía `<img src="blob:...">`, `print_profile.json` + `/_assets/<slot>`, `@platform/receipt:1.0`, `@platform/letter:1.0`, PDF/A-2b, PDF/UA-1 y papeles apaisado/legal/térmico (`plugins/typst_pdf.rs`, `print-preview.ts`).
- [x] `native.net` ampliado: comodines de subdominio de una etiqueta, `auth_profiles` con llavero del SO (`keyring`) y borrado de cabeceras custom en redirección *cross-origin*, `net_cache` condicional offline, `allow_user_urls`, `download_and_save`, *rate limiting* token-bucket y auditoría de red (`plugins/net.rs`).
- [x] `native.files` ampliado: `private_storage_mb`, `copy_to_profile_asset` (con sanitizador SVG allowlist) y *Drag & Drop* (`plugins/files.rs`).
- [x] `native.sqlite` ampliado: `FTS5`, `JSON1` y aislamiento por perfil (`plugins/sqlite.rs`).
- [x] Respaldos `.appbackup` cifrados (`XChaCha20-Poly1305` + `Argon2id` con encabezado versionado `PALTAENC` y AAD —*Additional Authenticated Data*—) (`backup.rs`).
- [x] Verificación de `registry.json` firmado con `minisign-verify` (con soporte de múltiples claves públicas para rotación) (`registry.rs`).
- [ ] Pendientes menores de distribución/infraestructura: plantillas `templates/*.typ` en subproceso aislado, impresión nativa OS (`PrintTransport`), `tauri-plugin-updater` y firmado oficial por SO (Authenticode / Developer ID + notarización).

### Fase 3: Ecosistema (Implementada en `v0.3.0`)

- [x] Enlaces externos `paltaforma://` con registro en tiempo de ejecución por SO (incluyendo AppImage en Linux), `tauri-plugin-single-instance`, accesos directos de escritorio y *tainting* en tiempo de ejecución dentro de `CapabilityBroker` (`deeplink.rs`, `broker.rs`, `lib.rs`, `main.ts`).
- [x] Paleta rápida `Ctrl+K` / `Cmd+K` y bandeja del sistema (*System Tray*) (`command-palette.ts`, `lib.rs`).
- [x] `sandboxed_iframe` comunicado exclusivamente por `window.parent.postMessage` sin inyección directa de `window.hostBridge` (`sandbox-iframe.ts`, `manifest.rs`).
- [x] Carpetas persistentes (`folder_id`) con validación de cada componente contra symlinks + `O_NOFOLLOW` (`plugins/files.rs`).
- [x] Paquetes Typst `@preview/*` espejados y verificados por SHA-256 (`packages-lock.json`) y Gestor de plantillas Typst (`plugins/typst_pdf.rs`, `main.ts`).
- [x] *Sidecars* (procesos nativos externos por NDJSON JSON-RPC 2.0 sobre `stdio`), clasificados explícitamente (`trusted_signed` / `sandboxed`) y verificados por SHA-256 (`plugins/sidecar.rs`).
- [x] Alcance opcional `allowed_local_hosts` para herramientas LAN/intranet (manteniendo SIEMPRE bloqueado `169.254.169.254` y `0.0.0.0/8`) (`plugins/net.rs`, `manifest.rs`).

### Fase 4: Interoperabilidad Mediada entre Aplicaciones (Implementada en Estrategia B — §12)

- [x] **Hito B.1:** Contrato `[exchange.feeds.*]` / `[permissions.exchange]`, `ExchangeBroker`, persistencia atómica `config/exchange_links.json` y *fast-path* `sqlite_view` de solo lectura en Rust (`manifest.rs`, `plugins/exchange.rs`, `broker.rs`).
- [x] **Hito B.2:** Diálogo *Powerbox* (`request_link`) con alertas de cruce de perfiles y *Local → Red*, sección «Vínculos entre aplicaciones» en «Mis datos», comando en `Ctrl+K` y espacio de nombres `host.exchange` en `host_sdk`.
- [x] **Hito B.3:** Auditoría de intercambios (`logs/exchange_audit.jsonl`), pausa automática tras restaurar `.appbackup` / clonar perfil, limpieza al desinstalar, y soporte en `host_simulator.py` y `paltaforma-cli.py check`.
- [x] **Hito B.4:** Integración piloto `examples/gestor-gastos` (`v_exchange_gastos` · `palta.transaction/v1`) → `examples/estudio-facturacion` verificada E2E en Rust y Python *(los feeds computados `mode = "python"` quedan reservados para cuando un caso real lo requiera)*.
- [ ] *Extensiones futuras (fuera de Estrategia B):* Envíos puntuales mediados con buzón durable (*Mediated Intents / Share Sheet*) y selector interactivo de registro único (*Mediated Picker*).
