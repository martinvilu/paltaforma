# Guía de Desarrollo y Operación del Host

Esta guía cubre la configuración del entorno local, ejecución de pruebas, actualización de `runtime-lock.json` y flujo de CI para mantenedores de `paltaforma`.

## 1. Requisitos del sistema por plataforma

### Linux (Ubuntu 22.04+ / Debian)

```bash
sudo apt-get update
sudo apt-get install -y \
  libwebkit2gtk-4.1-dev \
  libgtk-3-dev \
  libayatana-appindicator3-dev \
  librsvg2-dev \
  patchelf
```

`paltaforma` requiere **WebKitGTK 4.1** (no mezclar con `4.0`).

### macOS

- Xcode Command Line Tools (`xcode-select --install`).
- Antes de publicar el primer instalador público, definir la decisión sobre *App Sandbox* vs. *Hardened Runtime* en [SPEC.md](../SPEC.md) §3.6 y fijar los *entitlements*.

### Windows

- Visual Studio C++ Build Tools y WebView2 Runtime (incluido en Windows 11).

## 2. Comandos habituales

```bash
# Dependencias JS/TS
npm install

# Desarrollo (levanta Vite + ventana Tauri)
npm run tauri dev

# Build y tests del frontend (TCB shell, proxy y renderizador declarativo)
npm run build
npm test

# Verificación completa del host Rust
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

> **Nota sobre espacio en disco:** [src-tauri/Cargo.toml](../src-tauri/Cargo.toml) declara `crate-type = ["rlib"]` para escritorio (evitando generar archivos `staticlib`/`cdylib` innecesarios que consumen varios GB en `target/debug`).

## 3. Cobertura actual de pruebas automatizadas

- **Rust (`src-tauri`, 18 tests):**
  - `manifest`: validación de `module.id`, bloqueo de comodines/IPs en `allowed_hosts`, rechazo de íconos SVG.
  - `broker`: rechazo de `instance_token` falsificado, resolución server-side, revocación inmediata al actualizar `permissions.json` y limpieza al cerrar instancia.
  - `protocol`: aislamiento `/inst/<ephemeral_prefix>/`, bloqueo de *path traversal* y cabecera `Content-Security-Policy` de Worker.
  - `bootstrap`: detección de artefactos faltantes, listos y manipulados por SHA-256.
  - `installer`: bloqueo de *zip-slip*, instalación válida, `requires_reconsent` en upgrades y rechazo de downgrades.
  - `backup`: creación/restauración `.appbackup`, `PRAGMA integrity_check`, rechazo de `module_id` distinto y no escalada de permisos.
  - `plugins::sqlite`: bloqueo de `VACUUM INTO`, `ATTACH`, `PRAGMA`, escrituras en `query` (`sqlite3_stmt_readonly`), mapeo de `UNIQUE` a `E_CONSTRAINT_VIOLATION`, apertura `read_only` sin `WAL` y validación de `table` en `export_file`.
  - `plugins::typst_pdf`: compilación determinista de `@platform/table:1.0` y `@platform/report:1.0` en PDF 1.7 con `fixed_date`, y rechazo de plantillas/papeles no habilitados.
  - `plugins::net`: bloqueo completo RFC 6890 IPv4/IPv6 (incluido `::ffff:127.0.0.1`), limpieza de cabeceras sensibles cross-origin y validación de esquema/puerto/lista blanca.
  - `plugins::files`: lectura UTF-8 multibyte por `offset`/`next_offset`, expiración tras `release`, rechazo de bytes NUL en `.csv` y *magic bytes* en `.png`.
  - `plugins::host`: cuota de 256 KB y profundidad JSON máxima en `app_settings.json`.
  - `plugins`: saneamiento de `suggested_name`.
- **Frontend (`src/__tests__/`, 6 tests):**
  - `proxy.test.ts`: URLs `paltaforma-rt` por SO, sobrescritura de `instance_token` falsificado desde `Map` privado y tope de 2 Workers con desalojo.
  - `declarative.test.ts`: bloqueo de HTML crudo y esquemas `javascript:`/`data:` en Markdown, liberación automática de `file_handle` en `file-picker` y ordenamiento de tabla moviendo nodos `<tr>` existentes.

## 4. Actualizar `runtime-lock.json`

[src-tauri/runtime-lock.json](../src-tauri/runtime-lock.json) define los artefactos descargados durante el *bootstrap* inicial. Para actualizarlo con hashes SHA-256 reales de una versión fijada de Pyodide (por ejemplo `v0.27.5`):

```bash
python3 - <<'EOF'
import hashlib, json, urllib.request, pathlib

lock_path = pathlib.Path("src-tauri/runtime-lock.json")
lock = json.loads(lock_path.read_text(encoding="utf-8"))

for art in lock["artifacts"]:
    with urllib.request.urlopen(art["url"]) as resp:
        data = resp.read()
    art["size_bytes"] = len(data)
    art["sha256"] = hashlib.sha256(data).hexdigest()
    print(f"{art['id']}: {art['size_bytes']} bytes, sha256={art['sha256']}")

lock_path.write_text(json.dumps(lock, indent=2) + "\n", encoding="utf-8")
EOF
```

Verificá luego que `cargo test` siga pasando y que el primer arranque de `npm run tauri dev` complete el *bootstrap* y funcione sin conexión al reiniciar.

## 5. Integración continua (CI)

El flujo [.github/workflows/ci-host.yml](../.github/workflows/ci-host.yml) corre en cada *push* a `main` y en cada Pull Request:

- **`frontend`:** `npm ci`, `npm run build`, `npm test`.
- **`rust-host` (`ubuntu-22.04`, `macos-latest`, `windows-latest`):** `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`.

## 6. Convenciones de commits

El repositorio usa commits semánticos (Conventional Commits) sin líneas de coautoría:

- `feat(scope): ...` — nueva funcionalidad
- `fix(scope): ...` — corrección de error
- `docs(scope): ...` — documentación o especificación
- `refactor(scope): ...` — reestructuración sin cambio funcional
- `test(scope): ...` — pruebas
- `chore(scope): ...` / `ci(scope): ...` — configuración y CI
