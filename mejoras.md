# Ledger de Trabajo: 100 Mejoras de Calidad de Vida (QoL) para `paltaforma`

Este documento funciona como **ledger vivo de trabajo** para las **100 mejoras concretas de calidad de vida (QoL)** de `paltaforma`, organizadas en **10 categorías** de 10 ítems cada una y clasificadas por **Estado** (`[x]` implementada / `[ ]` pendiente), **Prioridad** y **Esfuerzo**.

## Progreso General del Ledger: **40 / 100** (40%)

| Categoría | Rango | Progreso | Estado |
| --- | --- | --- | --- |
| 1. Lanzador, Navegación y Experiencia del Shell | 1–10 | **10 / 10** | Completada (`v0.3.0`) |
| 2. Paleta Rápida (`Ctrl+K`), Bandeja y Accesos Directos | 11–20 | 0 / 10 | Pendiente |
| 3. Controles Declarativos, Formularios y Tablas | 21–30 | **10 / 10** | Completada (`v0.3.0`) |
| 4. Redacción Markdown y Visualización de Datos | 31–40 | **10 / 10** | Completada (`v0.3.0`) |
| 5. Perfiles, Datos Locales y Respaldos `.appbackup` | 41–50 | 0 / 10 | Pendiente |
| 6. Typst, Vista Previa e Impresión | 51–60 | **10 / 10** | Completada (`v0.3.0`) |
| 7. Archivos, Carpetas Persistentes y Drag & Drop | 61–70 | 0 / 10 | Pendiente |
| 8. Red, Offline, Credenciales y Privacidad | 71–80 | 0 / 10 | Pendiente |
| 9. Rendimiento, Estabilidad y Recuperación | 81–90 | 0 / 10 | Pendiente |
| 10. Experiencia para Desarrolladores (DX) y Ecosistema | 91–100 | 0 / 10 | Pendiente |

---

## 1. Lanzador, Navegación y Experiencia del Shell (1–10) — **10 / 10**

| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo | Notas de implementación |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `[x]` | Fijar aplicaciones favoritas | Permitir marcar apps con estrella para mostrarlas primero en el lanzador. | Alta | Bajo | `config.rs` (`favorite_modules`), `lib.rs` (`toggle_favorite_module`), `main.ts` |
| 2 | `[x]` | Sección "Abiertas recientemente" | Recordar las últimas 5 parejas `(app, perfil)` usadas para volver en un clic. | Alta | Bajo | `config.rs` (`recent_sessions`), `lib.rs` (`record_recent_session`), `#recent-section` |
| 3 | `[x]` | Filtro por categoría en el lanzador | Chips clicables por categoría (`Finanzas`, `Demostración`, etc.) junto al buscador. | Media | Bajo | `#category-chips` en `index.html` y `renderCategoryChips()` en `main.ts` |
| 4 | `[x]` | Atajos de teclado por pestaña (`Alt+1..9`) | Cambiar entre vistas declarativas de la app activa sin tocar el mouse. | Alta | Bajo | Listener global `Alt+1..9` y `selectTabByIndex()` en `main.ts` |
| 5 | `[x]` | Mostrar ícono PNG real de cada app en las tarjetas | Cargar `assets/icon.png` de cada paquete instalado en el lanzador y la barra superior. | Alta | Bajo | `read_module_icon` en `lib.rs` + `ensureModuleIconsLoaded()` vía Blob URL |
| 6 | `[x]` | Recordar tamaño y posición de la ventana | Guardar geometría de ventana en `settings.json` al cerrar y restaurarla al abrir. | Media | Bajo | `WindowState` en `config.rs`, restauración en `setup()` y guardado en `CloseRequested` |
| 7 | `[x]` | Selector explícito de tema (Sistema / Claro / Oscuro) | Permitir forzar modo claro u oscuro desde Preferencias sin depender del SO. | Media | Bajo | `#host-prefs-dialog`, `data-theme` en `styles.css` y `GlobalSettings.theme` |
| 8 | `[x]` | Ajuste de densidad visual (Cómoda / Compacta) | Permitir elegir espaciado compacto para pantallas chicas o tablas con muchas columnas. | Baja | Bajo | `data-density="compact"` en `styles.css` y `GlobalSettings.density` |
| 9 | `[x]` | Escala tipográfica accesible (90%–125%) | Control de zoom de interfaz persistido por usuario para mejorar la legibilidad. | Media | Bajo | Slider 90–125% en `#host-prefs-dialog` y `GlobalSettings.font_scale` |
| 10 | `[x]` | Estado vacío guiado en el primer arranque | Tarjeta de bienvenida guiada con botones para instalar `.palta` o abrir `Ctrl+K` si no hay apps instaladas. | Media | Bajo | `.empty-onboarding` en `renderLauncher()` (`main.ts`) |

## 2. Paleta Rápida (`Ctrl+K`), Bandeja y Accesos Directos (11–20) — 0 / 10

| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 11 | `[ ]` | Ranking por frecuencia en `Ctrl+K` | Ordenar resultados de la paleta rápida priorizando las acciones que más usás. | Media | Bajo |
| 12 | `[ ]` | Historial de comandos recientes en `Ctrl+K` | Al abrir la paleta vacía, mostrar primero las últimas 5 acciones ejecutadas. | Media | Bajo |
| 13 | `[ ]` | Coincidencia difusa sin tildes en `Ctrl+K` | Normalizar diacríticos (`facturacion` encuentra `Facturación`) con `Intl` / `NFD`. | Alta | Bajo |
| 14 | `[ ]` | Acciones por prefijo (`>` acciones, `@` perfiles, `#` vistas) | Filtrar rápidamente el tipo de resultado dentro de la paleta rápida. | Baja | Bajo |
| 15 | `[ ]` | Minimizar a la bandeja al cerrar (opcional) | Preferencia en Ajustes para dejar el host tibio en segundo plano al cerrar la ventana. | Media | Medio |
| 16 | `[ ]` | Lista de apps activas en el menú del System Tray | Permitir saltar directo a cualquier instancia abierta desde el ícono de la bandeja. | Media | Medio |
| 17 | `[ ]` | Indicador visual en la bandeja cuando hay tareas en curso | Cambiar tooltip del tray para mostrar progreso activo (ej. bootstrap o respaldo). | Baja | Bajo |
| 18 | `[ ]` | Vista previa del enlace `paltaforma://` antes de ejecutar `action` | Mostrar modal claro con los parámetros recibidos por el enlace externo antes de confirmar. | Alta | Bajo |
| 19 | `[ ]` | Copiar enlace `paltaforma://` de la app/perfil actual | Botón en Ajustes y `Ctrl+K` para copiar al portapapeles el deep-link de la vista actual. | Media | Bajo |
| 20 | `[ ]` | Ícono personalizado al crear acceso directo `.desktop`/`.ico` | Incrustar el ícono PNG propio de la app en el acceso directo del escritorio. | Baja | Medio |

## 3. Controles Declarativos, Formularios y Tablas (21–30) — **10 / 10**

| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo | Notas de implementación |
| --- | --- | --- | --- | --- | --- | --- |
| 21 | `[x]` | Validación inline por campo con mensajes en rioplatense | Mostrar errores específicos debajo de cada input en lugar de tooltips nativos genéricos. | Alta | Bajo | `validateFieldValue()` + `.field-error` + `aria-invalid` en `src/controls/inputs.ts` |
| 22 | `[x]` | Autoguardado de borradores de formulario | Guardar borradores sin enviar en memoria/sesión para no perder texto al cambiar de pestaña. | Alta | Medio | `src/controls/drafts.ts` + `draftKey` en `renderDeclarativeForm` y `main.ts` |
| 23 | `[x]` | Botón "Limpiar formulario" con confirmación | Resetear campos a sus valores `default` sin recargar la vista. | Media | Bajo | Confirmación inline de 2 clics (`¿Confirmar limpieza?`) + `valueResetters` en `inputs.ts` |
| 24 | `[x]` | Envío con `Ctrl+Enter` desde formularios y editores | Permitir enviar el formulario desde `textarea` o `markdown-editor` con teclado. | Alta | Bajo | Listener `Ctrl+Enter`/`Cmd+Enter` -> `requestSubmit()` en `inputs.ts` |
| 25 | `[x]` | Selector de columnas visibles en `data_table` | Ocultar o mostrar columnas en tablas anchas y recordar la preferencia por vista. | Media | Medio | `.column-picker` + persistencia `localStorage` por `storageKey` en `visualization.ts` |
| 26 | `[x]` | Copiar fila o celda de `data_table` al portapapeles | Botón rápido para copiar una fila en TSV y doble clic en celda para copiar valor puntual. | Media | Bajo | Botón **Copiar** + `dblclick` en celdas en `renderSortableTable` (`visualization.ts`) |
| 27 | `[x]` | Formato automático de moneda y fechas en tablas | Declarar columnas tipo `currency`, `date`, `percent` o `number` con `Intl` (`es-AR`) y alineación derecha. | Alta | Medio | `TableColumnDef` + `formatCellValue()` + `dataset.value` en `visualization.ts` |
| 28 | `[x]` | Acciones por fila en `data_table` (Editar / Eliminar / Ver) | Botones declarativos por fila (`row_actions`) que disparan una `action` con el ID de la fila. | Alta | Medio | `RowActionSpec` + `onRowAction` en `visualization.ts` y `main.ts` |
| 29 | `[x]` | Exportar la vista filtrada de cualquier tabla a CSV desde el shell | Botón nativo "Exportar CSV visible" respetando filtro y columnas visibles. | Media | Bajo | Botón **Exportar CSV visible** (RFC 4180) en `renderSortableTable` (`visualization.ts`) |
| 30 | `[x]` | Vista de detalle lateral (*drawer*) para registros largos | Abrir un registro completo (incluyendo columnas ocultas) sin perder filtro ni orden de la tabla. | Baja | Medio | Botón **Detalle** + `<aside class="detail-drawer">` en `visualization.ts` |

## 4. Redacción Markdown y Visualización de Datos (31–40) — **10 / 10**

| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo | Notas de implementación |
| --- | --- | --- | --- | --- | --- | --- |
| 31 | `[x]` | Sincronización de scroll en editor Markdown dividido | Al desplazar el editor de la izquierda, acompañar proporcionalmente la vista previa de la derecha. | Media | Bajo | Listener `scroll` proporcional en `createMarkdownEditorControl` (`text-editor.ts`) |
| 32 | `[x]` | Modo pantalla completa sin distracciones para `markdown-editor` | Botón para expandir el editor ocupando todo el viewport al redactar documentos largos (`Escape` sale). | Media | Bajo | `.md-editor.is-fullscreen` + botón toggle en `text-editor.ts` y `styles.css` |
| 33 | `[x]` | Atajos estándar en `markdown-editor` (`Ctrl+B`, `Ctrl+I`, `Ctrl+K`) | Aplicar negrita, cursiva y enlaces con atajos de teclado sobre la selección actual. | Alta | Bajo | Listener `keydown` en `createMarkdownEditorControl` (`text-editor.ts`) |
| 34 | `[x]` | Soporte de tablas GFM y listas de tareas (`- [x]`) en vista previa Markdown | Ampliar el renderizador seguro sin HTML crudo para soportar tablas y checklists. | Alta | Medio | Tablas GFM alineadas + `.md-task-list` DOM puro en `renderSafeMarkdown` (`text-editor.ts`) |
| 35 | `[x]` | Tooltips interactivos al pasar el mouse sobre gráficos SVG | Mostrar etiqueta exacta y valor formateado en gráficos de barras, líneas, dona y barras horizontales. | Alta | Medio | `.chart-tooltip` (`role="tooltip"`) en `renderChart` (`visualization.ts`) |
| 36 | `[x]` | Descargar gráfico como SVG limpio | Botón en cada tarjeta `chart` para guardar el gráfico listo para pegar en informes. | Baja | Medio | Botón **Descargar SVG** + `XMLSerializer` en `renderChart` (`visualization.ts`) |
| 37 | `[x]` | Paleta daltónica (*colorblind-safe*) para gráficos | Usar esquema Okabe-Ito de alto contraste en todos los gráficos SVG. | Media | Bajo | `CHART_PALETTE` Okabe-Ito exportada en `visualization.ts` |
| 38 | `[x]` | Indicador de tendencia en tarjetas KPI (flecha + variación %) | Resaltar visualmente mejoras (`▲`) o caídas (`▼`) respecto al período anterior. | Baja | Bajo | `trend` inferido o explícito + `.trend-up`/`.trend-down` en `renderKpiCards` |
| 39 | `[x]` | Línea de referencia / meta en gráficos de barras y líneas | Permitir dibujar una línea punteada de objetivo (`target`, `target_label`). | Baja | Medio | `.chart-target-line` punteada + `.chart-target-label` en `renderChart` (`visualization.ts`) |
| 40 | `[x]` | Búsqueda rápida dentro de vistas `markdown` extensas | Barra de filtro interno con contador de coincidencias en vistas `markdown`. | Baja | Bajo | `renderSearchableMarkdown()` en `text-editor.ts`, `visualization.ts` y `main.ts` |

## 5. Perfiles, Datos Locales y Respaldos `.appbackup` (41–50) — 0 / 10

| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 41 | `[ ]` | Medidor de uso de disco por aplicación y perfil | Mostrar cuánto ocupa SQLite, `files/`, `net_cache/` y `backups/` en "Mis datos". | Alta | Bajo |
| 42 | `[ ]` | Botón "Limpiar caché de red y temporales" | Liberar espacio de `net_cache/` sin tocar bases SQLite ni archivos privados. | Media | Bajo |
| 43 | `[ ]` | Color o ícono distintivo por perfil | Etiquetar perfiles (*Personal* en verde, *Estudio* en azul) para evitar confusiones al alternar. | Alta | Bajo |
| 44 | `[ ]` | Recordatorio configurable de copia de seguridad | Aviso discreto si pasaron más de N días desde el último `.appbackup` de un perfil activo. | Media | Bajo |
| 45 | `[ ]` | Verificador de integridad `.appbackup` antes de restaurar | Mostrar resumen del contenido (fecha, versión, tablas, si está cifrado) antes de sobrescribir datos. | Alta | Medio |
| 46 | `[ ]` | Indicador de fortaleza de contraseña al cifrar `.appbackup` | Feedback en vivo + campo de confirmación de contraseña para evitar errores de tipeo. | Alta | Bajo |
| 47 | `[ ]` | Restaurar respaldo en un perfil nuevo | Opción "Restaurar como perfil separado" para inspeccionar un respaldo viejo sin pisar el actual. | Alta | Medio |
| 48 | `[ ]` | Exportar respaldo automático programado (carpeta local) | Programar snapshots rotativos semanales en una carpeta elegida por el usuario. | Baja | Alto |
| 49 | `[ ]` | Historial de respaldos pre-migración en UI | Permitir ver y restaurar cualquiera de los últimos 3 respaldos automáticos `backups/*.db`. | Media | Medio |
| 50 | `[ ]` | Compactación segura (`VACUUM` controlado) bajo demanda | Botón "Optimizar base de datos" ejecutado desde Rust tras un respaldo online previo. | Baja | Medio |

## 6. Typst, Vista Previa e Impresión (51–60) — **10 / 10**

| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo | Notas de implementación |
| --- | --- | --- | --- | --- | --- | --- |
| 51 | `[x]` | Controles de zoom (Ajustar al ancho / 75% / 100% / 150%) en Vista previa | Inspeccionar detalles chicos en tickets o tablas anchas dentro del modal de vista previa. | Alta | Bajo | `setZoom()` en `print-preview.ts` + `#preview-zoom` en `index.html` y `main.ts` |
| 52 | `[x]` | Miniaturas laterales de páginas en informes largos | Navegar rápido a cualquier página en informes multipágina reutilizando las mismas `blob:` URLs. | Media | Medio | `.preview-thumbs` + `.preview-thumb-btn` en `print-preview.ts` y `styles.css` |
| 53 | `[x]` | Carga directa de logo desde el modal de Membrete | Botón "Elegir imagen de logo" integrado en `print_profile.json` con sanitizador SVG. | Alta | Bajo | `pick_and_set_profile_logo` en `lib.rs` + `#btn-pick-logo` en `index.html` y `main.ts` |
| 54 | `[x]` | Vista previa instantánea al editar `templates/*.typ` (debounce 400 ms) | Ver errores de compilación Typst con línea/columna y vista previa SVG en vivo. | Alta | Medio | `preview_typst_draft` (`typst_pdf.rs`, `lib.rs`) + debounce 400 ms en `#templates-dialog` |
| 55 | `[x]` | Plantillas base clonables en el Gestor de plantillas | Botón "Duplicar" en cada plantilla `@platform/*:1.0` para arrancar desde su código Typst real. | Media | Bajo | `get_builtin_typst_template` (`typst_pdf.rs`, `lib.rs`) + botón **Duplicar** |
| 56 | `[x]` | Botón "Imprimir directamente" (cola nativa del SO) | Enviar el PDF a la cola `lp`/`lpr` o abrirlo listo para imprimir en el visor del sistema. | Alta | Alto | `print_typst_pdf` + `compile_to_temp_pdf` (`typst_pdf.rs`, `lib.rs`) + `#btn-preview-print` |
| 57 | `[x]` | Presets de impresión guardados por perfil | Guardar y aplicar combinaciones de papel, estándar PDF, membrete y marca de agua. | Media | Bajo | `PrintPreset` en `config.rs` (`print_profile.json`) + `#preview-preset-select` |
| 58 | `[x]` | Indicador de tamaño estimado y cumplimiento PDF/A-2b / PDF/UA-1 | Mostrar badge confirmando estándar, páginas y peso estimado antes de guardar. | Baja | Bajo | `estimated_pdf_bytes` / `standard_compliant` en `typst_pdf.rs` + `#preview-meta-badge` |
| 59 | `[x]` | Soporte de marca de agua opcional ("BORRADOR" / "COPIA" / "CONFIDENCIAL") | Selector en el modal de impresión para estampar marca diagonal en cada página. | Baja | Bajo | `watermark` en `PAGE_PREAMBLE`, `ExportPdfOptions`, `PrintProfile` y `#preview-watermark` |
| 60 | `[x]` | Instalador guiado de paquetes `@preview/*` espejados | Mostrar estado SHA-256 verificado por paquete e importar bundles `.zip` offline. | Baja | Medio | `import_typst_package_dialog` + `list_typst_packages_detailed` (`typst_pdf.rs`, `lib.rs`) |

## 7. Archivos, Carpetas Persistentes y Drag & Drop (61–70) — 0 / 10

| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 61 | `[ ]` | Zona visual resaltada (*drop overlay*) al arrastrar archivos sobre la ventana | Mostrar un marco claro indicando qué extensiones acepta la app activa al arrastrar un archivo. | Alta | Bajo |
| 62 | `[ ]` | Panel de gestión de carpetas persistentes (`folder_id`) en Ajustes | Listar todas las carpetas autorizadas por perfil, su modo (lectura/escritura) y botón "Revocar acceso". | Alta | Bajo |
| 63 | `[ ]` | Explorador rápido de archivos privados (`profiles/<id>/files/`) | Ver, descargar o borrar adjuntos privados guardados por la app desde "Mis datos". | Media | Medio |
| 64 | `[ ]` | Barra de progreso real en descargas `download_and_save` y `write_handle` | Emitir eventos de progreso porcentual al transferir archivos grandes de hasta 50 MB. | Alta | Bajo |
| 65 | `[ ]` | Detección de codificación Latin-1 / Windows-1252 al importar CSV | Ofrecer conversión automática a UTF-8 cuando el usuario elige un CSV exportado desde Excel viejo. | Alta | Medio |
| 66 | `[ ]` | Vista previa de primeras 5 filas al seleccionar un CSV en `file-picker` | Permitir verificar separador (`,` o `;`) y columnas antes de importar. | Media | Medio |
| 67 | `[ ]` | Abrir carpeta contenedora tras exportar PDF o CSV | Acción "Mostrar en el explorador" en el toast de confirmación usando `tauri-plugin-opener`. | Alta | Bajo |
| 68 | `[ ]` | Liberación automática de `write_handle` huérfanos con aviso claro | Mostrar en el historial de mensajes si una escritura temporal fue cancelada o expiró. | Baja | Bajo |
| 69 | `[ ]` | Arrastrar un paquete `.palta` directamente al lanzador para instalarlo | Abrir el modal de inspección y consentimiento sin tener que pulsar "Instalar paquete (.palta)". | Alta | Bajo |
| 70 | `[ ]` | Soporte de selección múltiple visual en `file-picker` | Mostrar lista de tarjetas removibles cuando `multiple: true` está habilitado. | Media | Bajo |

## 8. Red, Offline, Credenciales y Privacidad (71–80) — 0 / 10

| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 71 | `[ ]` | Modal interactivo de aprobación para `allow_user_urls` | Cuando una app intenta conectar a un dominio nuevo (`requires_prompt: true`), preguntar al usuario si aprobarlo una vez o siempre. | Alta | Medio |
| 72 | `[ ]` | Interruptor global "Modo sin conexión" en la barra superior | Cortar todas las peticiones salientes y forzar `prefer_cache_offline` con un clic. | Alta | Bajo |
| 73 | `[ ]` | Botón "Probar credencial" y estado configurado/sin configurar en Llavero | Indicar si cada `auth_profile` ya tiene secreto guardado en el llavero sin mostrar nunca su valor. | Media | Bajo |
| 74 | `[ ]` | Filtros y exportación en el visor de "Actividad reciente de red" | Filtrar por host, perfil, estado HTTP o caché, y copiar el log para diagnóstico. | Media | Bajo |
| 75 | `[ ]` | Aviso claro cuando un host está en `rate limit` (token-bucket) | Mostrar cuenta regresiva ("Podés reintentar en 4 s") en vez de un error genérico. | Media | Bajo |
| 76 | `[ ]` | Gestión granular de dominios aprobados (`approved_user_hosts`) | Permitir revocar un dominio individual aprobado por el usuario sin revocar todo `native.net`. | Media | Bajo |
| 77 | `[ ]` | Indicador claro en el badge de privacidad para `allowed_local_hosts` | Distinguir visualmente entre "Solo local", "Red LAN" e "Internet HTTPS" con tooltip detallado. | Media | Bajo |
| 78 | `[ ]` | Reintento automático exponencial en `GET` idempotentes ante errores transitorios | Reintentar 1 vez con backoff suave en errores de red momentáneos cuando el usuario está online. | Baja | Bajo |
| 79 | `[ ]` | Diagnóstico de conectividad y proxy del sistema | Panel en Ajustes que informe si `HTTPS_PROXY` está activo y el estado de resolución DNS. | Baja | Bajo |
| 80 | `[ ]` | Re-otorgar permisos revocados sin reinstalar la app | Permitir reactivar un permiso previamente revocado mediante un modal de consentimiento explícito. | Alta | Bajo |

## 9. Rendimiento, Estabilidad y Recuperación (81–90) — 0 / 10

| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 81 | `[ ]` | Precalentamiento (*pre-warm*) opcional de un Worker Pyodide en segundo plano | Reducir el tiempo percibido al abrir la primera aplicación tras iniciar `paltaforma`. | Alta | Medio |
| 82 | `[ ]` | Monitor liviano de instancias activas (Workers tibios, estado y último uso) | Mostrar qué perfiles están en RAM con botón "Suspender ahora" para liberar memoria manualmente. | Media | Bajo |
| 83 | `[ ]` | Configurar `idle_suspend_minutes` y `max_warm_workers` desde la UI | Exponer los controles de `GlobalSettings` en un modal de **Preferencias del Host**. | Alta | Bajo |
| 84 | `[ ]` | Reanudación transparente al volver a una app suspendida por inactividad | Guardar la última pestaña activa para reabrir exactamente donde dejaste al despertar el Worker. | Alta | Bajo |
| 85 | `[ ]` | Botón "Copiar informe de diagnóstico" en errores y banner de recuperación | Armar un resumen sanitizado (versión host, SO, app, último error, sin secretos) para reportar bugs. | Media | Bajo |
| 86 | `[ ]` | Aviso preventivo si la cuota de SQLite supera el 85% | Notificar antes de golpear `E_QUOTA_EXCEEDED` con acceso directo a "Mis datos". | Media | Bajo |
| 87 | `[ ]` | Recuperación automática de bootstrap interrumpido (reanudación por archivo) | Si falla el artefacto 8 de 11, continuar desde el faltante sin volver a bajar los ya verificados. | Alta | Bajo |
| 88 | `[ ]` | Espejo alternativo configurable para el bootstrap de Pyodide | Permitir elegir un servidor espejo local/intranet cuando `cdn.jsdelivr.net` no está accesible. | Media | Medio |
| 89 | `[ ]` | Limpieza automática de versiones viejas de módulos tras actualizar | Conservar solo la versión activa y la inmediatamente anterior para ahorrar disco. | Baja | Bajo |
| 90 | `[ ]` | Log rotativo estructurado en `logs/host.log` con botón "Abrir carpeta de logs" | Facilitar soporte técnico en equipos de usuarios no técnicos sin pedir capturas de terminal. | Media | Medio |

## 10. Experiencia para Desarrolladores (DX) y Ecosistema (91–100) — 0 / 10

| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 91 | `[ ]` | Comando CLI `paltaforma new <nombre>` (scaffolding de módulo) | Generar `module.toml`, `main.py`, `assets/icon.png` y test base listos para empaquetar. | Alta | Bajo |
| 92 | `[ ]` | Modo "Recarga rápida de módulo local" para desarrollo | Apuntar a una carpeta local en desarrollo y recargar el Worker con `Ctrl+R` sin reempaquetar `.palta`. | Alta | Medio |
| 93 | `[ ]` | Consola de salida Python (`stdout`/`stderr`) en modo desarrollador | Pestaña opcional de inspección para ver `print()` y *tracebacks* de Python sin abrir DevTools. | Alta | Medio |
| 94 | `[ ]` | Validador CLI estático `paltaforma check <carpeta>` | Correr todas las validaciones de `manifest.rs`, dependencias y tamaños antes de armar el `.palta`. | Alta | Bajo |
| 95 | `[ ]` | Stubs de tipado (`host.pyi`) para autocompletado en VS Code / Pyright | Publicar definiciones de tipos completas para `host.sqlite`, `host.reports`, `host.net`, `host.files` y `host.sidecar`. | Alta | Bajo |
| 96 | `[ ]` | Simulador offline de `host_sdk` en Python puro (`pytest`) | Permitir testear la lógica de cualquier módulo Python con `pytest` sin levantar Tauri ni Pyodide. | Alta | Medio |
| 97 | `[ ]` | Catálogo visual de registro remoto firmado (`registry.json`) | Pestaña "Explorar aplicaciones" que verifique la firma `minisign` y permita instalar en un clic. | Media | Alto |
| 98 | `[ ]` | Asistente visual de registro de sidecars (`config/sidecars.json`) | Calcular el SHA-256 del binario y clasificar su `trust_level` sin editar JSON a mano. | Baja | Medio |
| 99 | `[ ]` | Actualizador automático del host (`tauri-plugin-updater`) con notas de versión | Notificar nuevas versiones firmadas de `paltaforma` con changelog legible en español. | Media | Alto |
| 100 | `[ ]` | Exportador de documentación automática desde `module.toml` | Generar una ficha técnica legible de permisos, vistas y requisitos de cada paquete `.palta`. | Baja | Bajo |
