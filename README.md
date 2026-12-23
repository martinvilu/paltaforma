<p align="center">
  <img src="./icono.jpeg" alt="Logo oficial de paltaforma" width="140" />
</p>

<h1 align="center">paltaforma</h1>

<p align="center">
  Aplicación de escritorio multiplataforma (Windows, macOS y Linux) construida con <strong>Tauri v2</strong> (Rust) y <strong>Pyodide</strong> (CPython en WebAssembly) para ejecutar <strong>Paltapps</strong> escritas en Python en un entorno aislado, con SQLite local, informes PDF con <strong>Typst</strong> y acceso controlado a archivos y APIs HTTPS — sin exigir que el usuario final instale Python ni use la terminal.
</p>

## Estado actual (Fases 1, 2 y 3 — `v0.3.0`)

El repositorio implementa las **Fases 1, 2 y 3** definidas en [SPEC.md](SPEC.md) (v3.0):

- **Host nativo en Rust (`src-tauri/`):**
  - `CapabilityBroker` con `instance_token` CSPRNG (256 bits), revocación inmediata desde `config/permissions.json`, instancias concurrentes por `(module_id, profile_id)`, **modo seguro** (solo lectura), canal binario nativo (`capability_call_binary`) y despacho tipado (`enum NativeCapability`).
  - Cinco módulos nativos *in-tree*:
    - `native.sqlite` (SQLite con `FTS5`, `JSON1`, aislamiento por perfil y consultas directas de solo lectura para Typst).
    - `native.typst` (Typst `=0.14.2`, `@platform/table:1.0`, `@platform/report:1.0`, `@platform/receipt:1.0`, `@platform/letter:1.0`, papeles `a4`/`us-letter`/apaisados/`legal`/`ticket-80mm`/`ticket-58mm`, `PDF 1.7` / `PDF/A-2b` / `PDF/UA-1`, `print_profile.json` + `/_assets/<slot>`, `render_preview` SVG y `render_from_sqlite`).
    - `native.net` (HTTPS con hosts exactos o comodines de subdominio de una etiqueta `*.dom`, anti-SSRF RFC 6890, `auth_profiles` en llavero del SO `keyring`, caché condicional `net_cache`, `allow_user_urls`, `download_and_save`, *rate limiting* token-bucket y auditoría de red).
    - `native.files` (Powerbox de lectura/escritura por bloques `write_handle`, `read_bytes` binario, `private_storage_mb`, `copy_to_profile_asset` con sanitizador SVG, *Drag & Drop* y carpetas persistentes `folder_id` con `O_NOFOLLOW`).
    - `native.sidecar` (procesos nativos externos NDJSON JSON-RPC 2.0 sobre `stdio` clasificados como `trusted_signed`/`sandboxed` y verificados por SHA-256).
    - `native.host` (progreso, notificaciones, perfil activo y preferencias).
  - Enlaces externos `paltaforma://` con registro en tiempo de ejecución (incl. AppImage), `single-instance`, accesos directos de escritorio, bandeja del sistema (*System Tray*) y *tainting* en tiempo de ejecución en `CapabilityBroker`.
  - Aprovisionamiento inicial único (*one-time bootstrap*) de Pyodide `0.27.5` y 6 *wheels* verificados por SHA-256 (`runtime-lock.json`).
  - Instalador local `.palta`/`.zip` con validación en *streaming* contra *zip-bomb* / *zip-slip* y verificador de registro remoto firmado (`registry.rs` con `minisign-verify`).
  - Respaldo y restauración portable `.appbackup` por perfil (plano o **cifrado** con `XChaCha20-Poly1305` + `Argon2id` + AAD, verificación SHA-256 y `PRAGMA integrity_check`).
- **Shell WebView y Worker (`src/`):**
  - Proxy IPC en el hilo principal con `Map` privado en clausura JS, soporte multiperfil concurrente, tope de 3 Workers tibios, **suspensión automática por inactividad**, *heartbeat* con botón **Abrir en modo seguro** y canal binario.
  - Barra superior simplificada, barra de estado compacta inferior (estado en vivo, privacidad, interruptor sin conexión y acceso a consola), modal unificado de **Ajustes** en pestañas (**Configuración y permisos** + **Mis datos y respaldos**), modal unificado de **Mensajes y consola Python** (`stdout`/`stderr`), paleta rápida `Ctrl+K`, soporte `sandboxed_iframe`, selector y gestor de perfiles con color distintivo, **Vista previa de impresión** segura (`<img src="blob:...">`) y **Gestor de plantillas Typst**.
  - Paquete de controles declarativos (`src/controls/`) con visualización, carga de datos y editor Markdown dividido en tiempo real.
- **Aplicaciones de ejemplo (`examples/`):**
  - `examples/gestor-gastos/`: aplicación piloto de gastos con SQLite, consulta HTTPS y PDF.
  - `examples/kitchen-sink/`: catálogo interactivo que ejercita todos los controles de visualización, carga de datos y redacción de texto (`src/controls/`).
  - `examples/estudio-facturacion/`: demostración integral de **Fase 2** (perfiles múltiples, `FTS5` + `JSON1`, vista previa Typst en `ticket-80mm` / `letter` / `table`, `render_from_sqlite` a `PDF/A-2b`, `write_handle`, lectura binaria `capability_call_binary`, almacenamiento privado, logo en `/_assets/`, *Drag & Drop*, `*.dolarapi.com` + `net_cache` + llavero y `download_and_save`).

## Inicio rápido

### Requisitos previos

- **Rust** (`>= 1.89`, `rustfmt`, `clippy`)
- **Node.js** (`>= 20`) y **npm**
- **Linux (Ubuntu/Debian):** `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`

### Instalación y pruebas

```bash
# 1. Instalar dependencias del frontend
npm install

# 2. Compilar frontend y correr tests de proxy/UI (Vitest)
npm run build
npm test

# 3. Verificar formato, clippy y correr los tests del host en Rust
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

### Ejecutar en modo desarrollo

```bash
npm run tauri dev
```

> **Nota operativa sobre Pyodide:** [src-tauri/runtime-lock.json](src-tauri/runtime-lock.json) incluye hashes SHA-256 de marcador de posición para que las pruebas offline sean deterministas. Antes de ejecutar la descarga inicial (*bootstrap*) contra `cdn.jsdelivr.net`, completá los hashes SHA-256 reales de la versión fijada de Pyodide (ver [docs/development.md](docs/development.md#actualizar-runtime-lockjson)).

### Empaquetar las aplicaciones de ejemplo (`.palta`)

```bash
# Empaquetar gestor-gastos y kitchen-sink en dist-apps/*.palta
npm run pack:examples

# O empaquetar un módulo específico
npm run pack:app -- examples/gestor-gastos
```

Esto genera `dist-apps/gestor-gastos-1.0.0.palta` y `dist-apps/kitchen-sink-1.0.0.palta`. Después abrís `paltaforma`, hacés clic en **Instalar paquete (.palta)** y elegís el archivo.

## Sitio en GitHub Pages: Landing, Directorio de Paltapps y Manual

El repositorio incluye un sitio estático listo para publicar en **GitHub Pages** (`site/`) junto con su workflow automático (`.github/workflows/pages.yml`) y generador de metadata (`scripts/build-pages-directory.py`):

- **Landing page (`site/index.html`):** presentación del proyecto, propuesta *local-first* y Paltapps destacadas.
- **Directorio de Paltapps (`site/directorio.html`):** catálogo filtrable por categoría y nivel de privacidad, con copia de SHA-256 y descarga directa de `.palta`.
- **Metadata oficial (`site/registry.json` + `site/paltapps-metadata.json`):** compatible directamente con el verificador `minisign` del host Rust (`src-tauri/src/registry.rs`).
- **Manual completo (`site/manual.html`):** guía en español rioplatense para usuarios finales y desarrolladores de módulos Python.

```bash
# Generar paquetes .palta + registry.json + paltapps-metadata.json en site/
npm run build:pages

# Previsualizar localmente el sitio de GitHub Pages
python3 -m http.server 8080 --directory site
```

Ver arquitectura completa, firma `minisign` y pasos de despliegue en [docs/github-pages.md](docs/github-pages.md).

## Documentación

| Documento | Contenido |
| --- | --- |
| [SPEC.md](SPEC.md) | Especificación técnica normativa (RFC v3.0 — Fases 1, 2 y 3 implementadas). |
| [mejoras.md](mejoras.md) | Roadmap y ledger de 500 mejoras de calidad de vida (QoL) priorizadas en 10 fases y agrupadas por tipo. |
| [docs/github-pages.md](docs/github-pages.md) | Propuesta y guía operativa de GitHub Pages (Landing, Directorio de Paltapps con `registry.json` y Manual). |
| [docs/architecture.md](docs/architecture.md) | Arquitectura de capas, protocolo IPC, ciclo de vida de Workers, *bootstrap* y estructura en disco. |
| [docs/security.md](docs/security.md) | Modelo de amenazas, TCB, políticas CSP, sandbox SQLite, anti-SSRF, Powerbox y validación `.zip`/`.appbackup`. |
| [docs/module-development.md](docs/module-development.md) | Guía para crear módulos Python: `module.toml`, API de `host_sdk`, UI declarativa y empaquetado. |
| [docs/development.md](docs/development.md) | Guía para contribuidores: entorno local por SO, tests, CI, `runtime-lock.json` y convenciones de commits. |

## Estructura del repositorio

```text
paltaforma/
├── SPEC.md                          # Especificación técnica (v1.7)
├── README.md                        # Este archivo
├── docs/                            # Documentación técnica y de desarrollo
│   ├── architecture.md
│   ├── security.md
│   ├── module-development.md
│   └── development.md
├── examples/gestor-gastos/          # Aplicación piloto de referencia
│   ├── module.toml
│   ├── main.py
│   └── assets/icon.png
├── index.html                       # Shell HTML principal (modales <dialog> nativos)
├── src/                             # Frontend TypeScript (TCB + Pyodide Worker)
│   ├── main.ts
│   ├── proxy.ts
│   ├── declarative.ts
│   ├── styles.css
│   ├── worker/pyodide-worker.ts
│   └── __tests__/
├── src-tauri/                       # Host nativo en Rust (Tauri v2)
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   ├── runtime-lock.json
│   └── src/
│       ├── lib.rs                   # Registro de comandos Tauri y protocolo paltaforma-rt
│       ├── broker.rs                # CapabilityBroker + instance_token + CancellationToken
│       ├── bootstrap.rs             # Descarga inicial única con SHA-256 en streaming
│       ├── installer.rs             # Validador e instalador de paquetes .zip
│       ├── backup.rs                # Creación y restauración de .appbackup
│       ├── protocol.rs              # Handler de paltaforma-rt + cabeceras CSP
│       ├── config.rs                # Rutas, settings.json y permissions.json
│       ├── manifest.rs              # Parser y validador estricto de module.toml
│       ├── error.rs                 # Códigos de error estándar (E_*)
│       └── plugins/                 # native.sqlite, native.typst, native.net, native.files, native.host
└── .github/workflows/ci-host.yml    # CI multiplataforma de Fase 1
```
