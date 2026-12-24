# Propuesta y Arquitectura de GitHub Pages para `paltaforma`

Este documento plantea y deja lista la publicación de **GitHub Pages** para `paltaforma` cumpliendo tres objetivos en un único sitio estático (sin servidor propio ni dependencias externas):

1. **Landing page (`site/index.html`)**: presentación clara del proyecto, descarga del instalador de escritorio y explicación del modelo de privacidad *local-first*.
2. **Directorio de Paltapps (`site/directorio.html`) + metadata oficial (`registry.json` y `paltapps-metadata.json`)**: catálogo buscable para usuarios y fuente firmada consumible directamente por el host `paltaforma`.
3. **Manual interactivo (`site/manual.html`)**: guía completa en español rioplatense tanto para usuarios finales como para quienes desarrollan y publican paquetes `.palta`.

---

## 1. Arquitectura de publicación y metadata

```mermaid
flowchart LR
  A["examples/*/module.toml<br/>catalog/*/module.toml"] --> B["scripts/build-pages-directory.py"]
  B --> C["site/packages/*.palta<br/>(ZIP reproducibles)"]
  B --> D["site/registry.json<br/>(contrato RegistryIndex Rust)"]
  B --> E["site/paltapps-metadata.json<br/>(metadata extendida para la web)"]
  D --> F["minisign -S<br/>(opcional en CI)"]
  F --> G["site/registry.json.minisig"]
  C & D & E & G --> H["GitHub Pages<br/>(.github/workflows/pages.yml)"]
  H --> I["Navegador<br/>Landing + Directorio + Manual"]
  H --> J["Host paltaforma<br/>Catálogo firmado (minisign-verify)"]
```

### Contratos de metadata publicados

1. **`registry.json` (consumido por el host Rust `src-tauri/src/registry.rs`):**
   - Cumple exactamente la estructura `RegistryIndex`:
     ```json
     {
       "schema_version": 1,
       "published_at": "2026-12-23T18:45:00Z",
       "modules": [
         {
           "module_id": "org.ejemplo.estudio-facturacion",
           "name": "Estudio & Comprobantes (Fase 2)",
           "summary": "...",
           "version": "1.0.0",
           "category": "Finanzas",
           "min_host_version": "0.2.0",
           "download_url": "https://<usuario>.github.io/paltaforma/packages/org.ejemplo.estudio-facturacion-1.0.0.palta",
           "sha256": "<64-hex>",
           "size_bytes": 12345
         }
       ]
     }
     ```
   - En producción, el workflow firma este archivo generando **`registry.json.minisig`** con una clave privada guardada en los *GitHub Secrets* (`MINISIGN_SECRET_KEY`), mientras la clave pública fijada se verifica dentro de `paltaforma`.

2. **`apps-catalog.json` / `paltapps-metadata.json` (Aplicaciones `.palta`):**
   - Extiende la entrada de cada Paltapp con datos amigables para filtrar y mostrar tarjetas sin obligar al navegador a abrir el `.palta`:
     - `privacy_level`: `"solo_local"` | `"lan"` | `"https"`
     - `permissions_summary`: lista legible en español de permisos declarados en `module.toml`
     - `ui_mode`, `supports_profiles`, `keywords`, `icon_url`, `download_url`, `sha256`, `size_bytes`

3. **`templates-catalog.json` (Plantillas Typst `.typ` y paquete comunitario `.zip`):**
   - Generado desde `catalog/templates/index.json` + archivos `.typ` en `catalog/templates/`.
   - Publica cada plantilla descargable individualmente (`site/templates/*.typ`) con su `sha256`, papel, categoría y etiquetas, además de un paquete completo `site/templates/community-templates-pack.zip` verificable por SHA-256 para importar directo en `paltaforma`.

4. **`extensions-catalog.json` (Extensiones de `paltaforma`):**
   - Generado desde `catalog/extensions/index.json` + artefactos en `catalog/extensions/`.
   - Lista esquemas de intercambio (`exchange_schema`), manifiestos de sidecars locales (`sidecar_manifest`), paquetes Typst (`typst_package`) y paquetes comunitarios (`template_pack`) con `kind`, `trust_level`, `min_host_version`, `download_url` y `sha256`.

---

## 2. Generación local y prueba del sitio

```bash
# Generar paquetes .palta + registry.json + paltapps-metadata.json dentro de site/
python3 scripts/build-pages-directory.py --base-url http://localhost:8080

# Levantar vista previa local del sitio estático
python3 -m http.server 8080 --directory site
```

Luego abrís en el navegador:
- Landing page: `http://localhost:8080/`
- Directorio de Paltapps: `http://localhost:8080/directorio.html`
- Manual completo: `http://localhost:8080/manual.html`

---

## 3. Activación en GitHub Pages

1. En tu repositorio de GitHub, entrá a **Settings → Pages → Build and deployment** y elegí **Source: GitHub Actions**.
2. Cada `push` a `main` ejecuta [`.github/workflows/pages.yml`](../.github/workflows/pages.yml), que:
   - Valida cada módulo con `scripts/paltaforma-cli.py check`.
   - Genera los `.palta`, `registry.json` y `paltapps-metadata.json` con la URL pública real de Pages.
   - Si están configurados `MINISIGN_SECRET_KEY` y `MINISIGN_PASSWORD` en Secrets, firma automáticamente `site/registry.json` generando `site/registry.json.minisig`.
   - Publica `site/` en GitHub Pages.

## 4. Cómo sumar una nueva Paltapp al directorio

1. Creá tu módulo con `python3 scripts/paltaforma-cli.py new "Mi Paltapp"`.
2. Corré `python3 scripts/paltaforma-cli.py check <carpeta>` y los tests offline con `sdk/host_simulator.py`.
3. Agregá la carpeta en `examples/` (o en una futura carpeta `catalog/`) y abrí un Pull Request: el generador la valida, calcula su SHA-256 y la incorpora automáticamente al directorio web y a `registry.json`.
