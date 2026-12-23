# paltaforma

Aplicación de escritorio multiplataforma (Windows, macOS y Linux) construida con **Tauri v2** (Rust) y **Pyodide** (CPython en WebAssembly) para ejecutar aplicaciones simples escritas en Python en un entorno aislado, con persistencia local en SQLite, exportación de informes PDF con **Typst** y acceso controlado a archivos locales y APIs HTTPS — sin exigir que el usuario final instale Python ni use la terminal.

## Estado actual (Fase 1)

El repositorio implementa el **Núcleo de Fase 1** definido en [SPEC.md](SPEC.md) (v1.7):

- **Host nativo en Rust (`src-tauri/`):**
  - `CapabilityBroker` con `instance_token` CSPRNG (256 bits), revocación inmediata desde `config/permissions.json` y despacho tipado (`enum NativeCapability`).
  - Cinco módulos nativos *in-tree*: `native.sqlite`, `native.typst` (Typst fijado en `=0.14.2`, plantillas `@platform/table:1.0` y `@platform/report:1.0`), `native.net` (HTTPS con dominios exactos y anti-SSRF RFC 6890), `native.files` (Powerbox de solo lectura + `save_dialog_atomic`) y `native.host`.
  - Aprovisionamiento inicial único (*one-time bootstrap*) de Pyodide y *wheels* verificados por SHA-256 (`runtime-lock.json`).
  - Instalador local `.zip` con validación en *streaming* contra *zip-bomb* / *zip-slip*, íconos PNG obligatorios (`<= 128 KB`) y control de actualizaciones/downgrades.
  - Respaldo y restauración portable `.appbackup` (ZIP plano con verificación SHA-256 y `PRAGMA integrity_check`).
  - Esquema local `paltaforma-rt` con aislamiento por prefijo efímero de sesión (`/inst/<ephemeral_prefix>/`) y cabeceras HTTP `Content-Security-Policy` por superficie.
- **Shell WebView y Worker (`src/`):**
  - Proxy IPC en el hilo principal con `Map` privado en clausura JS (nunca expone `instance_token` en `window` y sobrescribe cualquier identidad enviada por el Worker).
  - Tope de 2 Workers activos (1 en primer plano + 1 tibio en segundo plano), timeout de `on_unload` de 2 s y *heartbeat* (5 s / 15 s).
  - Renderizador declarativo seguro dentro de la Base de Cómputo Confiable (TCB): Markdown sin HTML crudo ni enlaces `javascript:`/`data:`, tabla ordenable accesible y `file-picker` con liberación automática de `file_handle`.
- **Aplicaciones de ejemplo (`examples/`):**
  - `examples/gestor-gastos/`: aplicación piloto de gastos con SQLite, consulta HTTPS y PDF.
  - `examples/kitchen-sink/`: catálogo interactivo que ejercita todos los controles de visualización, carga de datos y redacción de texto (`src/controls/`).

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

## Documentación

| Documento | Contenido |
| --- | --- |
| [SPEC.md](SPEC.md) | Especificación técnica normativa (RFC v1.7) y roadmap de Fases 2 y 3. |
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
