# Roadmap y Ledger de Trabajo: 600 Mejoras de Calidad de Vida (QoL) y Usabilidad UI/UX para `paltaforma`

Este documento organiza **600 mejoras concretas de calidad de vida (QoL) y diseño de experiencia de usuario (UI/UX)** para `paltaforma`, **priorizadas en 12 fases progresivas** (50 mejoras por fase) y **agrupadas por 10 tipos funcionales** (5 mejoras por tipo dentro de cada fase).

> [!NOTE]
> Las **100 mejoras QoL iniciales (`v0.3.0`)** (`100 / 100`, commit `f51e1bc`) y las **Fases 1 a 10 de este ledger (`#1–#500`, `500 / 500`)** ya fueron implementadas. Las nuevas **Fases 11 y 12 (`#501–#600`)** amplían el roadmap con **100 mejoras centradas en usabilidad, ergonomía cognitiva y mejores prácticas de diseño de interfaces (UI/UX)** —Heurísticas de Nielsen, Leyes de Fitts, Hick, Jakob, Proximidad (Gestalt), Umbral de Doherty y WCAG 2.2 AA/AAA— respetando siempre las invariantes de seguridad de `paltaforma` (sin `native.llm`, sin `native.crypto`, sin SVG inline no confiable en el DOM del shell y sin exponer rutas absolutas del SO a Python).

## Progreso General del Ledger: **500 / 600** (83,3% — Fases 1–10 completadas; Fases 11–12 propuestas)

### Resumen por Fase (Prioridad de Ejecución)

| Fase | Foco Principal | Rango | Prioridad | Progreso | Estado |
| --- | --- | --- | --- | --- | --- |
| **Fase 1** | Fricción cero en el uso diario | 1–50 | Crítica (P0) | 50 / 50 | Completada |
| **Fase 2** | Productividad con teclado y flujos rápidos | 51–100 | Crítica (P0) | 50 / 50 | Completada |
| **Fase 3** | Tablas, formularios y carga masiva inteligente | 101–150 | Alta (P1) | 50 / 50 | Completada |
| **Fase 4** | Redacción avanzada y análisis visual | 151–200 | Alta (P1) | 50 / 50 | Completada |
| **Fase 5** | Seguridad cotidiana, perfiles y resiliencia de datos | 201–250 | Alta (P1) | 50 / 50 | Completada |
| **Fase 6** | Impresión profesional, Typst y reportes complejos | 251–300 | Media-Alta (P2) | 50 / 50 | Completada |
| **Fase 7** | Flujos documentales, archivos y trabajo offline | 301–350 | Media-Alta (P2) | 50 / 50 | Completada |
| **Fase 8** | Accesibilidad profunda, ergonomía e internacionalización | 351–400 | Media (P3) | 50 / 50 | Completada |
| **Fase 9** | Diagnóstico proactivo, telemetría local y estabilidad | 401–450 | Media (P3) | 50 / 50 | Completada |
| **Fase 10** | Ecosistema, automatización y DX de nivel profesional | 451–500 | Pulido (P4) | 50 / 50 | Completada |
| **Fase 11** | Heurísticas de usabilidad, jerarquía visual y flujo cognitivo (UI/UX Core) | 501–550 | Alta (P1) | 0 / 50 | Pendiente |
| **Fase 12** | Microinteracciones accesibles, diseño adaptativo y WCAG 2.2 AA/AAA | 551–600 | Media-Alta (P2) | 0 / 50 | Pendiente |

### Resumen por Tipo (Agrupación Funcional)

| Tipo | Código | Ítems por Fase | Total | Progreso |
| --- | --- | --- | --- | --- |
| 1. Shell, Lanzador y Navegación | `Shell` | 5 | 60 | 50 / 60 |
| 2. Paleta `Ctrl+K`, Atajos y Bandeja | `Atajos` | 5 | 60 | 50 / 60 |
| 3. Controles, Formularios y Tablas | `Controles` | 5 | 60 | 50 / 60 |
| 4. Markdown, Redacción y Visualización | `Visualización` | 5 | 60 | 50 / 60 |
| 5. Perfiles, SQLite y Respaldos `.appbackup` | `Datos` | 5 | 60 | 50 / 60 |
| 6. Typst, Plantillas, Vista Previa e Impresión | `Typst` | 5 | 60 | 50 / 60 |
| 7. Archivos, Carpetas `folder_id` y Drag & Drop | `Archivos` | 5 | 60 | 50 / 60 |
| 8. Red, Offline, Llavero y Privacidad | `Red` | 5 | 60 | 50 / 60 |
| 9. Rendimiento, Recuperación y Accesibilidad | `Estabilidad` | 5 | 60 | 50 / 60 |
| 10. DX, CLI, SDK Python y Ecosistema | `DX` | 5 | 60 | 50 / 60 |

---

## Fase 1 — Fricción cero en el uso diario (1–50) — **50 / 50** (Prioridad: P0 Crítica)

### 1. Shell, Lanzador y Navegación (`Shell`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 1 | `[x]` | Enfoque automático en el buscador del lanzador | Al volver a «Apps», enfocar `#launcher-search` si empezás a tipear cualquier letra. | P0 | Bajo |
| 2 | `[x]` | Menú contextual con clic derecho en tarjetas del lanzador | Permitir abrir en perfil específico, abrir en modo seguro, fijar favorita o ir directo a Ajustes. | P0 | Bajo |
| 3 | `[x]` | Reordenar aplicaciones favoritas arrastrando tarjetas | Arrastrar y soltar tus apps fijadas para definir el orden exacto del lanzador. | P0 | Medio |
| 4 | `[x]` | Indicador de versión y última apertura en cada tarjeta | Mostrar `vX.Y.Z` y fecha relativa («Hace 2 h») de forma discreta al pie de cada tarjeta. | P0 | Bajo |
| 5 | `[x]` | Volver al lanzador con `Alt+Home` o botón «Atrás» del mouse | Soportar navegación atrás/adelante estándar del mouse entre lanzador y app activa. | P0 | Bajo |

### 2. Paleta `Ctrl+K`, Atajos y Bandeja (`Atajos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 6 | `[x]` | Mostrar el atajo de teclado a la derecha de cada ítem en `Ctrl+K` | Renderizar chips `<kbd>` con el atajo real (`Alt+1`, `Ctrl+R`, etc.) junto a cada comando. | P0 | Bajo |
| 7 | `[x]` | Ejecutar acción secundaria en `Ctrl+K` con `Shift+Enter` | Abrir una app en modo seguro o en perfil alterno sin cerrar la paleta principal. | P0 | Bajo |
| 8 | `[x]` | Hoja de referencia rápida de atajos (`?` o `Ctrl+/`) | Modal ordenado por contexto con todos los atajos del shell, tablas y editor Markdown. | P0 | Bajo |
| 9 | `[x]` | Acción «Cerrar todas las instancias tibias» en la bandeja | Liberar toda la RAM de Workers abiertos en un solo clic desde el ícono del System Tray. | P0 | Bajo |
| 10 | `[x]` | Confirmar antes de salir si hay tareas en curso | Si cerrás el host durante un respaldo o descarga, mostrar confirmación clara en rioplatense. | P0 | Bajo |

### 3. Controles, Formularios y Tablas (`Controles`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 11 | `[x]` | Enfoque automático en el primer campo al abrir una vista `form` | Permitir empezar a cargar datos apenas abrís la pestaña sin tocar el mouse. | P0 | Bajo |
| 12 | `[x]` | Aviso al cambiar de pestaña con formulario modificado sin enviar | Mostrar indicador sutil de «Borrador sin guardar» en la pestaña mientras haya cambios pendientes. | P0 | Bajo |
| 13 | `[x]` | Botón «Limpiar búsqueda» dentro del filtro de `data_table` | Botón `×` rápido y tecla `Escape` para vaciar el buscador de la tabla al instante. | P0 | Bajo |
| 14 | `[x]` | Recordar el criterio de ordenamiento de cada `data_table` | Persistir columna y dirección (`asc`/`desc`) por vista en `localStorage`. | P0 | Bajo |
| 15 | `[x]` | Encabezado fijo (*sticky header*) al scrollear tablas largas | Mantener visibles los títulos de columna cuando una tabla supera la altura de la pantalla. | P0 | Bajo |

### 4. Markdown, Redacción y Visualización (`Visualización`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 16 | `[x]` | Botón «Copiar código» en cada bloque de código Markdown | Agregar botón superior derecho para copiar snippets de cualquier vista o vista previa Markdown. | P0 | Bajo |
| 17 | `[x]` | Pegar URL sobre texto seleccionado en `markdown-editor` | Si pegás un enlace `https://...` con texto seleccionado, convertirlo automáticamente en `[texto](url)`. | P0 | Bajo |
| 18 | `[x]` | Contador de tiempo estimado de lectura en vistas `markdown` | Mostrar «~3 min de lectura» junto al buscador interno de documentos largos. | P0 | Bajo |
| 19 | `[x]` | Estado vacío amigable en gráficos SVG sin datos | Mostrar una ilustración limpia con mensaje explicativo en lugar de un lienzo en blanco. | P0 | Bajo |
| 20 | `[x]` | Alternar visibilidad de series haciendo clic en la leyenda del gráfico | Permitir ocultar/mostrar barras o sectores de dona desde su leyenda interactiva. | P0 | Medio |

### 5. Perfiles, SQLite y Respaldos `.appbackup` (`Datos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 21 | `[x]` | Botón «Mostrar/Ocultar contraseña» en campos de cifrado `.appbackup` | Alternar visibilidad del texto para verificar la clave sin errores antes de guardar. | P0 | Bajo |
| 22 | `[x]` | Sugerir nombre de archivo `.appbackup` con nombre legible de la app | Usar `estudio-facturacion-estudio-2026-12-23.appbackup` en vez del ID técnico completo. | P0 | Bajo |
| 23 | `[x]` | Confirmación de doble paso al eliminar un perfil no vacío | Pedir escribir el nombre del perfil antes de borrar su SQLite y archivos privados. | P0 | Bajo |
| 24 | `[x]` | Mostrar cantidad de registros aproximada junto al tamaño SQLite | En «Mis datos», indicar cuántas tablas y filas tiene cada base del perfil activo. | P0 | Bajo |
| 25 | `[x]` | Barra visual de porcentaje usado sobre la cuota `max_size_mb` | Mostrar progreso verde/amarillo/rojo para ver de un vistazo cuánto espacio SQLite queda libre. | P0 | Bajo |

### 6. Typst, Plantillas, Vista Previa e Impresión (`Typst`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 26 | `[x]` | Atajos `+`, `-` y `0` para zoom dentro de la Vista previa | Ajustar zoom rápidamente con el teclado y `Ctrl+P` para disparar impresión directa. | P0 | Bajo |
| 27 | `[x]` | Navegación por páginas con flechas `←` / `→` en Vista previa | Saltar de página en página o desplazarse a la siguiente miniatura con teclado. | P0 | Bajo |
| 28 | `[x]` | Recordar el último preset y estándar PDF elegido por perfil | Al abrir la vista previa de nuevo, preseleccionar el último papel y estándar usados. | P0 | Bajo |
| 29 | `[x]` | Vista previa del logo actual dentro de «Ajustes de membrete» | Mostrar una miniatura `blob:` del logo cargado y botón «Quitar logo» sin tocar archivos. | P0 | Bajo |
| 30 | `[x]` | Indicador de «Compilando vista previa…» sin parpadeo | Mantener la imagen anterior atenuada mientras Typst recompila el borrador en vivo. | P0 | Bajo |

### 7. Archivos, Carpetas `folder_id` y Drag & Drop (`Archivos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 31 | `[x]` | Mostrar tamaño y fecha de modificación en el explorador de `files/` | Ordenar archivos privados por nombre, tamaño o fecha dentro de «Mis datos». | P0 | Bajo |
| 32 | `[x]` | Filtro rápido por nombre en el explorador de archivos privados | Encontrar un adjunto específico cuando el perfil acumula decenas de archivos en `files/`. | P0 | Bajo |
| 33 | `[x]` | Indicar carpeta destino resumida en el toast tras guardar archivo | Mostrar el nombre de la carpeta final (sin exponerla a Python) junto al botón «Mostrar en el explorador». | P0 | Bajo |
| 34 | `[x]` | Permitir arrastrar archivos directamente sobre un control `file-picker` | Aceptar soltado sobre el campo puntual del formulario además de la ventana global. | P0 | Medio |
| 35 | `[x]` | Revalidar permisos de carpetas persistentes al abrir Ajustes | Marcar con aviso si una carpeta `folder_id` fue movida o borrada en el sistema operativo. | P0 | Bajo |

### 8. Red, Offline, Llavero y Privacidad (`Red`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 36 | `[x]` | Detectar desconexión de red del sistema (`navigator.onLine`) | Mostrar indicador discreto en la barra superior cuando el equipo pierde conectividad física. | P0 | Bajo |
| 37 | `[x]` | Explicación en lenguaje claro al aprobar un dominio `allow_user_urls` | Mostrar host, protocolo HTTPS y aclarar que podés revocarlo cuando quieras en Ajustes. | P0 | Bajo |
| 38 | `[x]` | Botón «Limpiar historial de auditoría de red» en Ajustes | Vaciar el log en memoria de la sesión actual con un clic. | P0 | Bajo |
| 39 | `[x]` | Aviso explícito cuando una petición falla por falta de credencial | Incluir botón directo «Abrir credenciales» en el toast si el error refiere a un `auth_profile` vacío. | P0 | Bajo |
| 40 | `[x]` | Resumen de privacidad al pasar el mouse por tarjetas del lanzador | Mostrar badge compacto «Local» o «Red» en cada tarjeta antes de abrir la aplicación. | P0 | Bajo |

### 9. Rendimiento, Recuperación y Accesibilidad (`Estabilidad`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 41 | `[x]` | Trampa de foco consistente en todos los `<dialog>` nativos | Garantizar restauración del foco al elemento disparador al cerrar cualquier modal con `Esc`. | P0 | Bajo |
| 42 | `[x]` | Anuncios `aria-live="assertive"` solo para errores críticos | Evitar que notificaciones informativas interrumpan lectores de pantalla innecesariamente. | P0 | Bajo |
| 43 | `[x]` | Mostrar barra de carga indeterminada si una acción tarda > 400 ms | Dar feedback inmediato en acciones SQLite/Python largas sin parpadear en acciones instantáneas. | P0 | Bajo |
| 44 | `[x]` | Recuperación en 1 clic si falla el bootstrap por corte de luz | Botón «Continuar desde donde quedó» destacando cuántos artefactos ya están verificados. | P0 | Bajo |
| 45 | `[x]` | Conservar el scroll vertical de cada pestaña al alternar vistas | Al volver a una pestaña de tabla o dashboard, restaurar la posición donde estabas leyendo. | P0 | Bajo |

### 10. DX, CLI, SDK Python y Ecosistema (`DX`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 46 | `[x]` | Subcomando `paltaforma pack <carpeta>` en `paltaforma-cli.py` | Ejecutar `check` automáticamente y empaquetar `.palta` reproducible con timestamps normalizados. | P0 | Bajo |
| 47 | `[x]` | Plantillas seleccionables en `paltaforma new --template` | Permitir elegir base `basica`, `crud-sqlite`, `reportes-typst` o `iframe-sandbox`. | P0 | Bajo |
| 48 | `[x]` | Botón «Copiar traceback» en la Consola Python (Dev) | Copiar el último error Python formateado para pegarlo en el editor o issue tracker. | P0 | Bajo |
| 49 | `[x]` | Filtro por `stdout` / `stderr` y búsqueda en la Consola Python | Aislar errores de Python entre muchos `print()` de depuración. | P0 | Bajo |
| 50 | `[x]` | Validación de tamaño total descomprimido en `paltaforma check` | Advertir si el paquete se acerca al límite de 10 MB comprimido / 50 MB descomprimido. | P0 | Bajo |

---

## Fase 2 — Productividad con teclado y flujos rápidos (51–100) — **50 / 50** (Prioridad: P0 Crítica)

### 1. Shell, Lanzador y Navegación (`Shell`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 51 | `[x]` | Vista lista vs. vista cuadrícula en el lanzador | Botón para alternar entre tarjetas visuales y lista compacta ideal para > 15 apps instaladas. | P0 | Bajo |
| 52 | `[x]` | Abrir directamente la última app usada al iniciar (opcional) | Preferencia en Host para retomar automáticamente la última sesión `(app, perfil)` al abrir `paltaforma`. | P0 | Bajo |
| 53 | `[x]` | Navegación por tarjetas del lanzador con teclas de flecha | Moverse entre tarjetas con `↑ ↓ ← →` y abrir la seleccionada con `Enter`. | P0 | Bajo |
| 54 | `[x]` | Indicador de estado «Modificado en modo Dev» en la barra superior | Mostrar badge `DEV` con botón directo «Recargar (`Ctrl+R`)» cuando la app viene de carpeta local. | P0 | Bajo |
| 55 | `[x]` | Cambiar entre las últimas 2 apps activas con `Ctrl+Tab` | Alternar al instante entre tu app actual y la anterior sin volver al lanzador. | P0 | Bajo |

### 2. Paleta `Ctrl+K`, Atajos y Bandeja (`Atajos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 56 | `[x]` | Prefijo `?` en `Ctrl+K` para buscar dentro de ajustes y preferencias | Saltar directo a «Tema oscuro», «Espejo bootstrap» o «Modo sin conexión» desde la paleta. | P0 | Bajo |
| 57 | `[x]` | Prefijo `!` en `Ctrl+K` para acciones de diagnóstico y recuperación | Acceder rápido a «Copiar diagnóstico», «Abrir logs» o «Suspender Workers». | P0 | Bajo |
| 58 | `[x]` | Mostrar subtítulo con la categoría y perfil en cada resultado de `Ctrl+K` | Diferenciar visualmente comandos homónimos pertenecientes a distintos perfiles. | P0 | Bajo |
| 59 | `[x]` | Opción «Iniciar minimizado en la bandeja» (bandera `--minimized`) | Útil para configurar arranque automático con el sistema operativo dejando el host tibio. | P0 | Medio |
| 60 | `[x]` | Submenú de «Recientes» en el System Tray | Abrir cualquiera de las últimas 5 sesiones `(app, perfil)` aunque su Worker no esté activo. | P0 | Bajo |

### 3. Controles, Formularios y Tablas (`Controles`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 61 | `[x]` | Navegación de filas de `data_table` con `↑` / `↓` y `Enter` para abrir detalle | Recorrer registros con el teclado y abrir el *drawer* lateral sin soltar las manos del teclado. | P0 | Medio |
| 62 | `[x]` | Atajo `Ctrl+F` enfoca el buscador interno de la tabla o Markdown activo | Evitar abrir búsqueda genérica del navegador cuando la vista ya tiene filtro propio. | P0 | Bajo |
| 63 | `[x]` | Selección de múltiples filas con checkbox en `data_table` | Habilitar acciones por lote declarativas (`bulk_actions`) sobre las filas tildadas. | P0 | Medio |
| 64 | `[x]` | Totales automáticos al pie de columnas numéricas/moneda (`summary: "sum" | "avg"`) | Calcular suma o promedio sobre las filas filtradas visibles en `data_table`. | P0 | Medio |
| 65 | `[x]` | Botón «Duplicar último registro enviado» en formularios | Precargar los campos del último envío exitoso de la sesión para cargas repetitivas. | P0 | Bajo |

### 4. Markdown, Redacción y Visualización (`Visualización`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 66 | `[x]` | Atajos de lista y cita en `markdown-editor` (`Ctrl+Shift+7/8`, `Ctrl+>`) | Insertar listas numeradas, viñetas y citas con teclado sobre una o varias líneas seleccionadas. | P0 | Bajo |
| 67 | `[x]` | Continuación automática de listas al presionar `Enter` en `markdown-editor` | Al dar Enter en `- ítem` o `1. paso`, crear el siguiente elemento automáticamente. | P0 | Medio |
| 68 | `[x]` | Indentación/desindentación con `Tab` / `Shift+Tab` en listas y bloques de código | Mejorar la edición de texto estructurado con opción de desactivar para navegación por teclado. | P0 | Bajo |
| 69 | `[x]` | Selector de período o vista compacta en `timeline` | Permitir agrupar hitos por mes o mostrar todos en formato compacto. | P0 | Bajo |
| 70 | `[x]` | Copiar valor de tarjeta KPI con un clic | Mostrar micro-confirmación «Copiado» al hacer clic sobre el número principal de una tarjeta KPI. | P0 | Bajo |

### 5. Perfiles, SQLite y Respaldos `.appbackup` (`Datos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 71 | `[x]` | Cambio rápido de perfil con `Ctrl+Shift+P` | Abrir selector instantáneo de perfiles de la aplicación activa sin pasar por el mouse. | P0 | Bajo |
| 72 | `[x]` | Etiqueta corta o emoji opcional por perfil | Mostrar un distintivo visual junto al color del perfil en la barra superior y tarjetas recientes. | P0 | Bajo |
| 73 | `[x]` | Comparar espacio usado entre todos los perfiles de una app | Tabla comparativa en «Mis datos» para detectar qué perfil concentra más almacenamiento. | P0 | Bajo |
| 74 | `[x]` | Exportar solo la configuración del perfil (sin DB) para clonar plantillas | Guardar `print_profile.json` + `templates/` como perfil inicial reutilizable. | P0 | Medio |
| 75 | `[x]` | Verificación rápida `PRAGMA quick_check` bajo demanda | Botón «Verificar integridad SQLite» en «Mis datos» con resultado inmediato. | P0 | Bajo |

### 6. Typst, Plantillas, Vista Previa e Impresión (`Typst`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 76 | `[x]` | Selector de orientación rápida (Vertical / Apaisado) en Vista previa | Alternar entre A4 y A4 Apaisado (o Carta) en un solo clic sin buscar en la lista desplegable. | P0 | Bajo |
| 77 | `[x]` | Resaltar línea con error en el editor de plantillas Typst | Posicionar el cursor en la línea/columna devuelta por el compilador cuando hay error de sintaxis. | P0 | Medio |
| 78 | `[x]` | Snippets insertables en el Gestor de plantillas | Botones rápidos para insertar tabla, total monetario, fecha de hoy o logo del perfil. | P0 | Bajo |
| 79 | `[x]` | Datos de prueba editables (JSON) en el Gestor de plantillas | Permitir editar el `sample_data` JSON del borrador para probar casos extremos en vivo. | P0 | Medio |
| 80 | `[x]` | Eliminar presets de impresión guardados desde la UI | Botón «Borrar preset» junto al selector de presets del modal de impresión. | P0 | Bajo |

### 7. Archivos, Carpetas `folder_id` y Drag & Drop (`Archivos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 81 | `[x]` | Vista previa rápida de texto/JSON/Markdown de archivos privados | Inspeccionar archivos chicos (`<= 256 KB`) en un modal de solo lectura desde «Mis datos». | P0 | Bajo |
| 82 | `[x]` | Borrado múltiple de archivos privados en «Mis datos» | Seleccionar varios adjuntos viejos en `files/` y eliminarlos de una sola vez. | P0 | Bajo |
| 83 | `[x]` | Resumen de errores claro cuando se arrastran archivos mixtos | Si soltás 3 `.csv` y 1 `.exe`, indicar exactamente cuál se rechazó y por qué. | P0 | Bajo |
| 84 | `[x]` | Copiar ruta relativa (`key`) de un archivo privado | Botón rápido para copiar la clave privada útil para depuración o soporte. | P0 | Bajo |
| 85 | `[x]` | Indicador de expiración en tarjetas de `file-picker` | Avisar si un `file_handle` lleva más de 25 min abierto y ofrecer refrescarlo. | P0 | Bajo |

### 8. Red, Offline, Llavero y Privacidad (`Red`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 86 | `[x]` | Atajo `Ctrl+Shift+O` para alternar «Modo sin conexión» | Cortar o restaurar la red global instantáneamente con teclado. | P0 | Bajo |
| 87 | `[x]` | Aprobación temporal «Solo por esta sesión» en `allow_user_urls` | Permitir aprobar un dominio únicamente en memoria sin persistirlo en `approved_user_hosts`. | P0 | Medio |
| 88 | `[x]` | Mostrar edad del dato cacheado en auditoría de red | Indicar «caché (hace 14 min)» cuando una respuesta se sirvió desde `net_cache/`. | P0 | Bajo |
| 89 | `[x]` | Badge de «Sin conexión» visible dentro del banner del lanzador | Recordar visualmente que el modo offline global está activo incluso antes de abrir una app. | P0 | Bajo |
| 90 | `[x]` | Confirmar antes de revocar `native.sqlite` de una app activa | Explicar que revocar SQLite impedirá leer datos hasta que vuelvas a otorgar el permiso. | P0 | Bajo |

### 9. Rendimiento, Recuperación y Accesibilidad (`Estabilidad`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 91 | `[x]` | Indicador de memoria/cantidad de Workers activos en el pie o tooltip | Mostrar `Workers tibios: 2/3` en Preferencias y en el tooltip de la bandeja. | P0 | Bajo |
| 92 | `[x]` | Botón «Reintentar» en toasts de error recuperable (`recoverable: true`) | Permitir reejecutar la última acción fallida por red o timeout directamente desde el aviso. | P0 | Medio |
| 93 | `[x]` | Detección de cierre inesperado anterior (*crash sentinel*) | Si el proceso terminó abruptamente, ofrecer abrir la última app en modo seguro al reiniciar. | P0 | Medio |
| 94 | `[x]` | Respetar `prefers-reduced-motion: reduce` en todo el CSS | Desactivar transiciones y animaciones de paneles y barras cuando el SO solicita movimiento reducido. | P0 | Bajo |
| 95 | `[x]` | Enlace «Saltar al contenido principal» (*skip link*) | Permitir a usuarios de teclado saltar la barra superior directo al espacio de trabajo. | P0 | Bajo |

### 10. DX, CLI, SDK Python y Ecosistema (`DX`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 96 | `[x]` | Modo `--watch` en recarga local (Dev) desde el host | Detectar cambios en `main.py` o `module.toml` de la carpeta dev y ofrecer recarga automática. | P0 | Medio |
| 97 | `[x]` | Comando `paltaforma test <carpeta>` en el CLI | Ejecutar automáticamente los tests Python del módulo con `sdk/host_simulator.py` en el `PYTHONPATH`. | P0 | Bajo |
| 98 | `[x]` | Comando `paltaforma inspect <archivo.palta>` en el CLI | Mostrar manifiesto, permisos, tamaño y SHA-256 de cualquier paquete `.palta` desde terminal. | P0 | Bajo |
| 99 | `[x]` | Ver tiempos de ejecución de cada `run_action` en la Consola Python | Registrar duración en milisegundos (`[12 ms] listar_gastos`) para perfilar módulos lentos. | P0 | Bajo |
| 100 | `[x]` | Verificar que `examples/` compilen y pasen `test_app.py` con un solo script npm | Agregar `npm run verify:all` unificando Rust, Frontend, CLI y simulador Python. | P0 | Bajo |

---

## Fase 3 — Tablas, formularios y carga masiva inteligente (101–150) — **50 / 50** (Prioridad: P1 Alta)

### 1. Shell, Lanzador y Navegación (`Shell`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 101 | `[x]` | Filtro por estado en el lanzador (`Todas` / `Activas` / `Favoritas`) | Encontrar al instante las aplicaciones que están corriendo actualmente en segundo plano. | P1 | Bajo |
| 102 | `[x]` | Etiquetas de palabras clave clicables en detalle de app | Filtrar el lanzador por cualquier `keyword` declarada en `module.toml`. | P1 | Bajo |
| 103 | `[x]` | Fijar pestañas secundarias o marcar vista inicial preferida | Elegir qué pestaña querés que se abra primero en cada app (ej. ir directo a «Listado»). | P1 | Bajo |
| 104 | `[x]` | Breadcrumb contextual en la barra superior (`App › Perfil › Vista`) | Mejorar orientación visual cuando trabajás con múltiples perfiles y pestañas. | P1 | Bajo |
| 105 | `[x]` | Indicador de actualización local disponible al arrastrar misma app con versión mayor | Mostrar diff claro de versión (`v1.0.0 → v1.2.0`) y qué permisos cambiaron al actualizar. | P1 | Medio |

### 2. Paleta `Ctrl+K`, Atajos y Bandeja (`Atajos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 106 | `[x]` | Agrupación visual por secciones dentro de los resultados de `Ctrl+K` | Separar «Recientes», «Vistas», «Perfiles», «Aplicaciones» y «Acciones del Host». | P1 | Bajo |
| 107 | `[x]` | Comandos dinámicos declarados por cada módulo (`palette_actions`) | Permitir que un módulo exponga acciones rápidas propias en `Ctrl+K` (ej. «Nuevo comprobante»). | P1 | Medio |
| 108 | `[x]` | Restablecer historial y ranking de `Ctrl+K` desde Preferencias | Limpiar las estadísticas locales de uso de la paleta si querés empezar de cero. | P1 | Bajo |
| 109 | `[x]` | Notificación nativa de escritorio opcional al terminar tareas largas (> 10 s) | Avisar por notificación del SO si la ventana está minimizada en la bandeja al finalizar un proceso. | P1 | Medio |
| 110 | `[x]` | Copiar enlace `paltaforma://` apuntando a una pestaña específica | Incluir `?tab=<view_id>` para abrir directamente la vista deseada desde accesos directos. | P1 | Bajo |

### 3. Controles, Formularios y Tablas (`Controles`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 111 | `[x]` | Campos condicionales declarativos (`x-visible-when`) | Mostrar u ocultar campos de un formulario según el valor de otro campo (ej. tipo de factura). | P1 | Medio |
| 112 | `[x]` | Secciones colapsables y layout de 2 columnas en formularios (`x-section`, `x-grid`) | Evitar formularios eternos en una sola columna agrupando campos relacionados. | P1 | Medio |
| 113 | `[x]` | Máscara y formato en vivo para importes monetarios (`x-ui: "currency"`) | Formatear miles/decimales según `es-AR` devolviendo un `number` limpio al módulo Python. | P1 | Medio |
| 114 | `[x]` | Control `x-ui: "combobox"` con búsqueda interna en listas largas | Filtrar desplegables con > 20 opciones (clientes, rubros, provincias) tipeando sin tildes. | P1 | Medio |
| 115 | `[x]` | Filtros por columna en `data_table` (rangos numéricos, fechas y categorías) | Filtrar una columna puntual sin escribir búsquedas globales ambiguas. | P1 | Alto |

### 4. Markdown, Redacción y Visualización (`Visualización`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 116 | `[x]` | Índice automático (TOC) lateral en vistas `markdown` con > 3 encabezados | Navegar rápido entre secciones `##` y `###` de documentación o informes largos. | P1 | Medio |
| 117 | `[x]` | Bloques de aviso (*callouts* `> [!NOTE]`, `> [!WARNING]`, `> [!TIP]`) en Markdown | Renderizar alertas semánticas seguras en el visor sin HTML crudo. | P1 | Bajo |
| 118 | `[x]` | Gráfico de área apilada (`stacked_area`) y barras apiladas (`stacked_bar`) | Ampliar los tipos de gráficos SVG nativos para comparar composición por período. | P1 | Medio |
| 119 | `[x]` | Exportar gráfico SVG a PNG de alta resolución (2×) desde canvas local | Facilitar pegar gráficos directamente en mensajería o presentaciones que no admiten SVG. | P1 | Medio |
| 120 | `[x]` | Etiquetas de datos opcionales sobre las barras/puntos (`show_values: true`) | Mostrar el número exacto encima de cada barra o punto sin pasar el mouse. | P1 | Bajo |

### 5. Perfiles, SQLite y Respaldos `.appbackup` (`Datos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 121 | `[x]` | Búsqueda global en historial de respaldos `.db` por fecha y motivo | Etiquetar claramente cada snapshot (`pre-migración`, `pre-actualización`, `pre-VACUUM`, `pre-restauración`). | P1 | Bajo |
| 122 | `[x]` | Exportar cualquier tabla SQLite a JSON Lines (`.jsonl`) desde el host | Sumar formato `.jsonl` a `sqlite.export_file` además de `.csv` y `.db`. | P1 | Medio |
| 123 | `[x]` | Ver versión de esquema (`PRAGMA user_version`) en «Mis datos» | Mostrar qué versión de migración tiene cada base del perfil para soporte técnico. | P1 | Bajo |
| 124 | `[x]` | Notas o descripción libre por perfil | Guardar un texto breve («Ejercicio fiscal 2026 · Sucursal Norte») visible en Gestionar perfiles. | P1 | Bajo |
| 125 | `[x]` | Respaldo automático al salir si pasaron más de N días | Si configuraste carpeta de auto-respaldo, ofrecer ejecutar el snapshot pendiente antes de cerrar. | P1 | Medio |

### 6. Typst, Plantillas, Vista Previa e Impresión (`Typst`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 126 | `[x]` | Plantilla integrada `@platform/invoice:1.0` (factura/presupuesto con IVA y subtotales) | Sumar una quinta plantilla lista para usar en comercios y estudios profesionales. | P1 | Medio |
| 127 | `[x]` | Plantilla integrada `@platform/labels:1.0` (grilla de etiquetas autoadhesivas) | Generar hojas de etiquetas configurables (3×8, 2×5, etc.) con códigos o nombres. | P1 | Medio |
| 128 | `[x]` | Vista lado a lado (2 páginas juntas) en Vista previa | Inspeccionar informes largos en modo libro o doble página en monitores anchos. | P1 | Bajo |
| 129 | `[x]` | Selector de márgenes rápidos (Normal / Estrecho / Amplio) en el modal de impresión | Ajustar densidad de página sin modificar la plantilla Typst. | P1 | Bajo |
| 130 | `[x]` | Exportar rango específico de páginas (ej. `1-3, 5`) al guardar PDF | Permitir generar un PDF parcial directamente desde el visor previo. | P1 | Medio |

### 7. Archivos, Carpetas `folder_id` y Drag & Drop (`Archivos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 131 | `[x]` | Asistente visual de mapeo de columnas al importar CSV | Mostrar desplegables para emparejar columnas del CSV con los campos esperados por la app. | P1 | Alto |
| 132 | `[x]` | Detección automática de formato de fecha (`DD/MM/YYYY` vs `YYYY-MM-DD`) en vista previa CSV | Informar el patrón detectado en el resumen de primeras 5 filas del CSV. | P1 | Medio |
| 133 | `[x]` | Soporte de lectura de BOM UTF-8 y saltos de línea CRLF/CR en CSV | Garantizar que archivos de Excel/Mac antiguos nunca dejen `\ufeff` en el primer encabezado. | P1 | Bajo |
| 134 | `[x]` | Botón «Abrir carpeta en explorador» en la lista de carpetas persistentes (`folder_id`) | Verificar rápidamente a qué directorio real apunta cada carpeta autorizada. | P1 | Bajo |
| 135 | `[x]` | Renombrar etiqueta visible de una carpeta persistente en Ajustes | Distinguir entre dos carpetas llamadas `Documentos` en discos distintos. | P1 | Bajo |

### 8. Red, Offline, Llavero y Privacidad (`Red`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 136 | `[x]` | Exportar log de auditoría de red como archivo CSV o JSON | Facilitar el análisis de tráfico en auditorías de privacidad o soporte empresarial. | P1 | Bajo |
| 137 | `[x]` | Estadísticas agregadas de tráfico por host en Ajustes | Mostrar cantidad de peticiones, tasa de acierto de caché (%) y bytes totales por dominio. | P1 | Bajo |
| 138 | `[x]` | Botón «Invalidar caché de este host» en Ajustes | Forzar recarga fresca de un dominio puntual sin borrar toda la caché de red del perfil. | P1 | Bajo |
| 139 | `[x]` | Aviso al detectar certificado TLS próximo a vencer o error de reloj del sistema | Explicar en español claro por qué falló el handshake TLS en vez de un error genérico. | P1 | Medio |
| 140 | `[x]` | Comprobación de alcance para `allowed_local_hosts` en Diagnóstico de red | Probar conectividad TCP contra los hosts LAN declarados por la app activa. | P1 | Medio |

### 9. Rendimiento, Recuperación y Accesibilidad (`Estabilidad`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 141 | `[x]` | Virtualización de filas en `data_table` cuando supera 200 filas | Mantener 60 FPS al scrollear tablas grandes sin congelar el hilo del DOM. | P1 | Alto |
| 142 | `[x]` | Precarga inteligente de la siguiente página de tabla en segundo plano | Eliminar esperas al pulsar «Siguiente →» en listados paginados. | P1 | Medio |
| 143 | `[x]` | Modo alto contraste explícito (`data-contrast="high"`) | Aumentar contrastes de bordes, focos y texto por encima de WCAG AAA. | P1 | Bajo |
| 144 | `[x]` | Indicadores de estado nunca dependientes solo del color | Acompañar cada badge o alerta con ícono textual/símbolo claro para usuarios daltónicos. | P1 | Bajo |
| 145 | `[x]` | Limitar tasa de refresco de eventos `ui_progress` a 60 ms | Evitar saturación de IPC si un módulo Python emite miles de reportes de progreso por segundo. | P1 | Bajo |

### 10. DX, CLI, SDK Python y Ecosistema (`DX`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 146 | `[x]` | Generador de `registry.json` + firma en `paltaforma-cli.py` | Facilitar a equipos internos publicar su catálogo local de paquetes `.palta` con SHA-256. | P1 | Medio |
| 147 | `[x]` | Verificador de cobertura de permisos en `paltaforma check` | Advertir si `main.py` llama a `host.net` o `host.typst` sin haberlo declarado en `module.toml`. | P1 | Medio |
| 148 | `[x]` | Soporte de `host.files.pick_folder` y `folder_*` en `host_simulator.py` | Permitir testear flujos completos de carpetas persistentes offline con `pytest`. | P1 | Bajo |
| 149 | `[x]` | Inspector de esquema UI JSON dentro de la Consola Dev | Ver el árbol de vistas devuelto por `get_ui_schema()` y validar errores de esquema en vivo. | P1 | Medio |
| 150 | `[x]` | Generar archivo `pyrightconfig.json` automático al correr `paltaforma new` | Dejar el autocompletado de `sdk/host.pyi` funcionando de fábrica en VS Code. | P1 | Bajo |

---

## Fase 4 — Redacción avanzada y análisis visual (151–200) — **50 / 50** (Prioridad: P1 Alta)

### 1. Shell, Lanzador y Navegación (`Shell`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 151 | `[x]` | Colecciones o carpetas personalizadas de apps en el lanzador | Agrupar tus aplicaciones instaladas en solapas propias («Trabajo», «Casa», «Clientes»). | P1 | Medio |
| 152 | `[x]` | Fijar nota breve personal por aplicación en el lanzador | Agregar un recordatorio corto en cada tarjeta (ej. «Cerrar caja los viernes»). | P1 | Bajo |
| 153 | `[x]` | Modo lectura/foco que oculta la barra superior con `F11` | Aprovechar el 100% de la ventana al redactar o analizar tablas extensas. | P1 | Bajo |
| 154 | `[x]` | Vista dividida opcional entre dos pestañas de la misma app | Ver por ejemplo un formulario a la izquierda y la tabla actualizada a la derecha. | P1 | Alto |
| 155 | `[x]` | Historial de navegación de vistas dentro de la app (`Alt+←` / `Alt+→`) | Volver a la pestaña anterior sin recordar qué número de `Alt+1..9` era. | P1 | Bajo |

### 2. Paleta `Ctrl+K`, Atajos y Bandeja (`Atajos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 156 | `[x]` | Atajos personalizables para acciones frecuentes del host | Permitir reasignar `Ctrl+K`, `Ctrl+Shift+O` o `Ctrl+R` desde Preferencias. | P1 | Medio |
| 157 | `[x]` | Búsqueda por siglas (*initials matching*) en `Ctrl+K` | Escribir `ef` para encontrar «Estudio & Facturación» o `md` para «Mis datos». | P1 | Bajo |
| 158 | `[x]` | Acción rápida «Respaldar perfil activo ahora» directo en `Ctrl+K` | Disparar el diálogo `.appbackup` sin abrir primero «Mis datos». | P1 | Bajo |
| 159 | `[x]` | Acción rápida «Cambiar tema (Claro / Oscuro / Sistema)» en `Ctrl+K` | Alternar apariencia instantáneamente desde la paleta rápida. | P1 | Bajo |
| 160 | `[x]` | Contador de notificaciones no leídas en el ícono de bandeja | Informar visualmente en el tooltip cuántos mensajes nuevos se acumularon en segundo plano. | P1 | Bajo |

### 3. Controles, Formularios y Tablas (`Controles`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 161 | `[x]` | Control `x-ui: "date-range"` (Desde / Hasta) con presets rápidos | Incluir atajos «Hoy», «Últimos 7 días», «Este mes» y «Mes pasado» en filtros de fecha. | P1 | Medio |
| 162 | `[x]` | Control `x-ui: "repeater"` para ítems dinámicos (líneas de factura) | Permitir agregar, reordenar y eliminar filas hijo dentro de un mismo formulario declarativo. | P1 | Alto |
| 163 | `[x]` | Redimensionar ancho de columnas arrastrando el borde en `data_table` | Ajustar columnas anchas o angostas y recordar el tamaño por vista. | P1 | Medio |
| 164 | `[x]` | Fijar la primera columna (*sticky column*) en tablas con scroll horizontal | Mantener siempre visible el nombre del cliente o producto al desplazarse a la derecha. | P1 | Bajo |
| 165 | `[x]` | Resaltado condicional de filas/celdas declarativo (`row_style`, `badge_map`) | Colorear estados como `Pagada`, `Pendiente` o `Vencida` con badges accesibles. | P1 | Bajo |

### 4. Markdown, Redacción y Visualización (`Visualización`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 166 | `[x]` | Deshacer/rehacer limpio al aplicar botones de la barra de `markdown-editor` | Preservar la pila nativa de `Ctrl+Z` al insertar negritas, títulos o enlaces. | P1 | Bajo |
| 167 | `[x]` | Vista previa solo-escritura / dividida / solo-lectura en `markdown-editor` | Selector de 3 modos para enfocarte en escribir o revisar el documento completo. | P1 | Bajo |
| 168 | `[x]` | Insertar tabla Markdown guiada (selector N×M) en `markdown-editor` | Generar la estructura GFM en dos clics sin pelear con los separadores `|---|`. | P1 | Bajo |
| 169 | `[x]` | Gráfico de dispersión (*scatter*) y gráfico combinado barras + línea | Permitir analizar correlaciones y comparar volumen vs. promedio en un mismo SVG. | P1 | Medio |
| 170 | `[x]` | Zoom temporal o filtro rápido de últimos N puntos en gráficos de línea | Inspeccionar picos recientes sin recargar toda la consulta SQL. | P1 | Medio |

### 5. Perfiles, SQLite y Respaldos `.appbackup` (`Datos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 171 | `[x]` | Generador de frase de contraseña memorable para `.appbackup` | Botón «Sugerir clave fuerte» usando CSPRNG local y lista de palabras en español. | P1 | Bajo |
| 172 | `[x]` | Exportar hoja resumen de verificación `.sha256` junto al `.appbackup` | Guardar archivo de suma de control complementario para validar copias en discos externos. | P1 | Bajo |
| 173 | `[x]` | Restauración selectiva desde `.appbackup` (solo DB o solo plantillas/ajustes) | Elegir qué componentes restaurar en el modal de inspección previa. | P1 | Medio |
| 174 | `[x]` | Comparar cantidad de filas entre DB actual y respaldo `.appbackup` | Mostrar en el verificador previo si el respaldo tiene más o menos registros antes de pisar. | P1 | Medio |
| 175 | `[x]` | Archivar perfil en modo solo lectura | Bloquear escrituras de un perfil viejo (ej. «Año 2024 cerrado») sin eliminarlo. | P1 | Medio |

### 6. Typst, Plantillas, Vista Previa e Impresión (`Typst`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 176 | `[x]` | Soporte de códigos QR nativos en plantillas `@platform/*` | Permitir incluir un QR verificable (ej. URL de comprobante o alias de pago) en recibos y facturas. | P1 | Medio |
| 177 | `[x]` | Selector de tipografía de documento en `print_profile.json` | Elegir entre las fuentes embebidas (Sans, Serif, Monospace) para personalizar el estilo impreso. | P1 | Bajo |
| 178 | `[x]` | Color de acento del membrete configurable en `print_profile.json` | Aplicar el color corporativo del estudio o comercio a encabezados y líneas de tablas PDF. | P1 | Bajo |
| 179 | `[x]` | Exportar e importar plantillas `.typ` individuales desde el Gestor | Compartir una plantilla personalizada entre colegas o entre dos perfiles con un clic. | P1 | Bajo |
| 180 | `[x]` | Historial de últimas 5 versiones guardadas de cada plantilla `.typ` | Volver atrás si rompiste el diseño de una plantilla personalizada. | P1 | Medio |

### 7. Archivos, Carpetas `folder_id` y Drag & Drop (`Archivos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 181 | `[x]` | Soporte de lectura de planillas `.xlsx` vía helper nativo o vista previa de hojas | Listar nombres de hojas y primeras 5 filas cuando el usuario selecciona un `.xlsx`. | P1 | Alto |
| 182 | `[x]` | Compresión opcional a `.zip` al exportar varios archivos privados juntos | Descargar todo `profiles/<id>/files/` empaquetado desde «Mis datos». | P1 | Medio |
| 183 | `[x]` | Visor integrado de imágenes privadas (`blob:`) en «Mis datos» | Previsualizar comprobantes PNG/JPG guardados en `files/` sin exportarlos primero. | P1 | Bajo |
| 184 | `[x]` | Límite visual de cuota de `private_storage_mb` en «Mis datos» | Mostrar cuánto del cupo privado de archivos lleva usado la app. | P1 | Bajo |
| 185 | `[x]` | Reemplazo seguro al arrastrar el mismo archivo en `file-picker` | Evitar duplicados en modo múltiple mostrando aviso si el mismo archivo ya estaba cargado. | P1 | Bajo |

### 8. Red, Offline, Llavero y Privacidad (`Red`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 186 | `[x]` | Reglas de caducidad de caché (`max_age_secs`) visibles para el usuario | Mostrar en auditoría si el dato cacheado es vigente o vencido en modo offline. | P1 | Bajo |
| 187 | `[x]` | Botón «Precargar datos para trabajar sin conexión» (hook opcional `on_prefetch`) | Permitir a una app refrescar sus cachés `GET` antes de salir de viaje. | P1 | Medio |
| 188 | `[x]` | Ocultar o enmascarar query params sensibles en mensajes de error de red | Garantizar que ningún token en URL aparezca jamás en toasts o `host.log`. | P1 | Bajo |
| 189 | `[x]` | Prueba real de latencia (`ms`) en Diagnóstico de red | Informar tiempo de resolución DNS y latencia estimada para detectar conexiones lentas. | P1 | Bajo |
| 190 | `[x]` | Lista blanca de horarios/perfiles para recordatorios de red | Permitir marcar un perfil específico como «Siempre offline» independientemente del toggle global. | P1 | Medio |

### 9. Rendimiento, Recuperación y Accesibilidad (`Estabilidad`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 191 | `[x]` | Caché en memoria de íconos PNG decodificados con tamaño acotado | Evitar lecturas repetidas al abrir y cerrar el lanzador con decenas de apps. | P1 | Bajo |
| 192 | `[x]` | Advertencia preventiva cuando queda poco espacio libre en el disco del SO | Avisar antes de ejecutar un respaldo `.appbackup` o migración si hay < 500 MB libres. | P1 | Medio |
| 193 | `[x]` | Limpieza automática de archivos huérfanos en `temp_files/` cada 6 horas | Evitar acumulación de `.part` en sesiones largas que nunca cierran `paltaforma`. | P1 | Bajo |
| 194 | `[x]` | Soporte completo de lectura por voz para gráficos SVG (`aria-label` + tabla oculta) | Exponer los datos del gráfico a lectores de pantalla con resumen textual estructurado. | P1 | Medio |
| 195 | `[x]` | Indicador de foco de alto contraste consistente (`:focus-visible`) | Garantizar contorno claro en modo claro, oscuro y alto contraste en todos los controles. | P1 | Bajo |

### 10. DX, CLI, SDK Python y Ecosistema (`DX`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 196 | `[x]` | Simulador interactivo de formularios/tablas en navegador (`paltaforma preview-schema`) | Probar visualmente `get_ui_schema()` sin levantar Tauri durante el diseño de pantallas. | P1 | Alto |
| 197 | `[x]` | Generador de datos ficticios (*seed*) para pruebas en `paltaforma-cli.py` | Poblar SQLite de prueba con 500 filas realistas para probar paginación y gráficos. | P1 | Bajo |
| 198 | `[x]` | Validación de textos en español rioplatense / claves faltantes en `paltaforma check` | Reportar títulos vacíos, botones sin etiqueta o esquemas JSON sin `title`. | P1 | Bajo |
| 199 | `[x]` | Soporte de `pytest` fixtures prearmadas en `sdk/host_simulator.py` | Exportar un fixture `palta_host` reutilizable para reducir boilerplate en tests de módulos. | P1 | Bajo |
| 200 | `[x]` | Documentación interactiva del contrato `host_sdk` generada desde `sdk/host.pyi` | Mantener `docs/SDK.md` siempre sincronizado con las firmas reales del Worker. | P1 | Bajo |

---

## Fase 5 — Seguridad cotidiana, perfiles y resiliencia de datos (201–250) — **50 / 50** (Prioridad: P1 Alta)

### 1. Shell, Lanzador y Navegación (`Shell`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 201 | `[x]` | Bloqueo rápido de pantalla por inactividad o botón (`Ctrl+L`) | Ocultar el contenido sensible de la app activa tras un telón de privacidad sin cerrar Workers. | P1 | Medio |
| 202 | `[x]` | Confirmación visual diferenciada al instalar apps con `native.sidecar` o `allow_local_http` | Resaltar en naranja los permisos de mayor impacto en el modal de consentimiento. | P1 | Bajo |
| 203 | `[x]` | Resumen de «Qué cambió» entre versión instalada y paquete nuevo al actualizar | Comparar permisos agregados, quitados y versión antes de confirmar la actualización. | P1 | Medio |
| 204 | `[x]` | Deshacer ocultamiento de avisos descartados desde Preferencias | Botón «Restablecer avisos y recordatorios» para volver a ver sugerencias ocultadas. | P1 | Bajo |
| 205 | `[x]` | Mostrar barra de color sutil superior del perfil activo | Distinguir inmediatamente si estás cargando datos en «Personal» (verde) o «Estudio» (azul). | P1 | Bajo |

### 2. Paleta `Ctrl+K`, Atajos y Bandeja (`Atajos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 206 | `[x]` | Historial de últimos 5 enlaces `paltaforma://` recibidos | Revisar en Ajustes o `Ctrl+K` qué enlaces externos abrieron la app y si fueron aprobados. | P1 | Bajo |
| 207 | `[x]` | Opción «Recordar confianza para esta acción `paltaforma://`» | Evitar confirmar enlaces repetitivos locales generados por tus propios accesos directos. | P1 | Medio |
| 208 | `[x]` | Bloquear pantalla desde el menú del System Tray | Activar el telón de privacidad al alejarte del escritorio con un clic en la bandeja. | P1 | Bajo |
| 209 | `[x]` | Crear acceso directo para abrir directamente en «Modo seguro» | Flag opcional al crear `.desktop`/`.url` para consultas de solo lectura. | P1 | Bajo |
| 210 | `[x]` | Indicador en la bandeja si el modo sin conexión está activo | Mostrar `(Offline)` en el tooltip del tray cuando cortaste la red globalmente. | P1 | Bajo |

### 3. Controles, Formularios y Tablas (`Controles`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 211 | `[x]` | Confirmación inline para acciones destructivas por fila (`confirm: true`) | En `row_actions` (ej. «Eliminar»), pedir segundo clic o confirmación antes de invocar a Python. | P1 | Bajo |
| 212 | `[x]` | Soporte de máscara de privacidad en columnas sensibles (`masked: true`) | Mostrar `•••• 4821` con botón ojito para revelar temporalmente CUIT, CBU o teléfonos. | P1 | Bajo |
| 213 | `[x]` | Validación cruzada declarativa entre campos (`x-greater-than`, `x-matches`) | Validar que «Fecha hasta >= Fecha desde» o «Confirmación == Valor» directo en el shell. | P1 | Medio |
| 214 | `[x]` | Deshacer borrado reciente (*undo toast*) cooperativo | Mostrar botón «Deshacer» durante 6 segundos cuando Python devuelve `undo_action`. | P1 | Medio |
| 215 | `[x]` | Exportar tabla visible en formato Markdown además de CSV | Copiar o guardar la tabla filtrada lista para pegar en documentos o correos. | P1 | Bajo |

### 4. Markdown, Redacción y Visualización (`Visualización`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 216 | `[x]` | Historial de borradores recientes de `markdown-editor` en sesión | Recuperar el texto anterior si borraste por accidente un párrafo entero. | P1 | Bajo |
| 217 | `[x]` | Resaltado de diferencias (*diff*) visual entre dos textos Markdown | Nuevo bloque declarativo `diff` para comparar versiones de contratos, notas o plantillas. | P1 | Medio |
| 218 | `[x]` | Gráfico tipo *sparkline* compacto dentro de tarjetas KPI | Mostrar la evolución de los últimos 7–30 períodos en miniatura dentro de cada KPI. | P1 | Medio |
| 219 | `[x]` | Anotaciones textuales sobre fechas puntuales en gráficos de línea | Marcar eventos relevantes («Cambio de tarifa», «Cierre trimestral») sobre el eje X. | P1 | Medio |
| 220 | `[x]` | Copiar resumen textual automático de un dashboard | Botón «Copiar resumen» que convierte KPIs y tablas clave en un texto listo para compartir. | P1 | Bajo |

### 5. Perfiles, SQLite y Respaldos `.appbackup` (`Datos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 221 | `[x]` | Cifrado opcional para los respaldos automáticos rotativos | Guardar la clave de auto-respaldo en el llavero del SO (`keyring`) sin escribirla en `settings.json`. | P1 | Medio |
| 222 | `[x]` | Verificar automáticamente la salud del último `.appbackup` automático | Mostrar fecha y estado `OK ✓` del último respaldo rotativo en «Mis datos». | P1 | Bajo |
| 223 | `[x]` | Reemplazar contraseña de un `.appbackup` sin restaurarlo | Utilidad en «Mis datos» para recifrar un respaldo existente con una contraseña nueva. | P1 | Medio |
| 224 | `[x]` | Clonar solo la estructura (esquema vacío) al duplicar un perfil | Opción en «Gestionar perfiles» para iniciar un nuevo año fiscal conservando ajustes pero sin movimientos. | P1 | Medio |
| 225 | `[x]` | Exportar inventario de perfiles y cuotas en JSON | Obtener un resumen auditable del almacenamiento de todas las apps instaladas. | P1 | Bajo |

### 6. Typst, Plantillas, Vista Previa e Impresión (`Typst`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 226 | `[x]` | Marca de agua personalizada (texto libre + opacidad) | Además de `BORRADOR`/`COPIA`/`CONFIDENCIAL`, permitir escribir un texto propio (ej. «USO INTERNO»). | P1 | Bajo |
| 227 | `[x]` | Numeración configurable («Página X de Y» o sin numeración) | Opción directa en el modal de membrete e impresión. | P1 | Bajo |
| 228 | `[x]` | Firma gráfica de pie (imagen PNG/SVG sanitizada en slot `signature`) | Cargar firma escaneada del titular en `print_profile.json` igual que el logo. | P1 | Medio |
| 229 | `[x]` | Vista previa en escala de grises simulada | Verificar cómo se verá un reporte con gráficos al imprimirse en impresora láser blanco y negro. | P1 | Bajo |
| 230 | `[x]` | Verificar fuentes faltantes o glifos no soportados antes de exportar PDF | Advertir si el texto contiene emojis o símbolos ausentes en la fuente embebida. | P1 | Medio |

### 7. Archivos, Carpetas `folder_id` y Drag & Drop (`Archivos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 231 | `[x]` | Aviso de sobrescritura clara en `folder_write_text` | Mostrar en el historial si una app sobrescribió un archivo existente dentro de una carpeta `folder_id`. | P1 | Bajo |
| 232 | `[x]` | Límite configurable de cuota por carpeta persistente (alerta de escritura masiva) | Notificar si una app escribe > 50 archivos en un minuto dentro de una carpeta autorizada. | P1 | Medio |
| 233 | `[x]` | Ver SHA-256 de cualquier archivo privado desde «Mis datos» | Verificar integridad de comprobantes o documentos adjuntos importantes. | P1 | Bajo |
| 234 | `[x]` | Limpieza de archivos temporales de exportación PDF tras cerrar | Purgar PDFs temporales generados para la cola de impresión al salir del host. | P1 | Bajo |
| 235 | `[x]` | Vista previa de estructura de `.zip` si una app habilita lectura `.zip` | Mostrar listado de nombres internos antes de procesar archivos comprimidos. | P1 | Medio |

### 8. Red, Offline, Llavero y Privacidad (`Red`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 236 | `[x]` | Aviso visual si el llavero del SO no está disponible (entorno headless/Linux sin Secret Service) | Explicar claramente cómo habilitar `gnome-keyring`/`kwallet` sin fallar silenciosamente. | P1 | Bajo |
| 237 | `[x]` | Rotación guiada de credenciales con fecha de último cambio | Guardar solo la fecha de actualización (nunca el secreto) para recordar rotar API keys viejas. | P1 | Bajo |
| 238 | `[x]` | Desglose de headers sanitizados en modo diagnóstico de red | Confirmar qué cabecera `auth_profile` se inyectó (sin su valor) para depurar errores `401`/`403`. | P1 | Bajo |
| 239 | `[x]` | Bloqueo temporal de red por aplicación individual | Interruptor «Sin conexión solo para esta app» dentro de Ajustes de la aplicación. | P1 | Medio |
| 240 | `[x]` | Indicador de redirecciones seguidas en el log de auditoría | Mostrar si una petición siguió 1–5 saltos HTTPS y cuál fue el host final. | P1 | Bajo |

### 9. Rendimiento, Recuperación y Accesibilidad (`Estabilidad`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 241 | `[x]` | Modo de bajo consumo de memoria (1 solo Worker activo) | Toggle rápido en Preferencias para notebooks con 4 GB de RAM. | P1 | Bajo |
| 242 | `[x]` | Visor integrado de `logs/host.log` dentro de la app | Leer las últimas 200 líneas del log rotativo con filtro por nivel (`info`/`warn`/`error`) sin salir del shell. | P1 | Medio |
| 243 | `[x]` | Botón «Reiniciar todos los Workers» en Preferencias | Recargar limpiamente el entorno sin cerrar la ventana principal de `paltaforma`. | P1 | Bajo |
| 244 | `[x]` | Guardar y restaurar el tamaño de los modales anchos si el usuario tiene pantalla chica | Adaptar márgenes y alto máximo de `.dialog-wide` en resoluciones 1280×720 o menores. | P1 | Bajo |
| 245 | `[x]` | Comprobación de integridad del runtime Pyodide bajo demanda | Botón «Verificar archivos de Pyodide (SHA-256)» y reparar solo los archivos dañados. | P1 | Bajo |

### 10. DX, CLI, SDK Python y Ecosistema (`DX`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 246 | `[x]` | Validador de seguridad estática para `main.py` en `paltaforma check` | Advertir sobre uso de `eval`, `exec`, `urllib` directo o SQL concatenado por f-string. | P1 | Medio |
| 247 | `[x]` | Modo `--strict` en `paltaforma check` para pipelines de CI/CD | Convertir advertencias (falta ícono, falta categoría, sin tests) en código de salida distinto de 0. | P1 | Bajo |
| 248 | `[x]` | Asistente de prueba para sidecars desde Preferencias | Enviar un RPC `ping` de prueba al sidecar registrado y mostrar la respuesta NDJSON + tiempo. | P1 | Bajo |
| 249 | `[x]` | Exportar ejemplos de `module.toml` comentados desde `paltaforma-cli.py` | Subcomando `paltaforma example-manifest` con todas las secciones válidas documentadas. | P1 | Bajo |
| 250 | `[x]` | Simulador de errores de cuota/red en `host_simulator.py` | Permitir inyectar `E_OFFLINE`, `E_QUOTA_EXCEEDED` o `E_PERMISSION_DENIED` para testear resiliencia. | P1 | Bajo |

---

## Fase 6 — Impresión profesional, Typst y reportes complejos (251–300) — **50 / 50** (Prioridad: P2 Media-Alta)

### 1. Shell, Lanzador y Navegación (`Shell`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 251 | `[x]` | Acceso directo «Último informe generado» en la barra de la app | Reabrir rápidamente la última vista previa Typst del perfil sin volver a cargar parámetros. | P2 | Bajo |
| 252 | `[x]` | Mostrar resumen de capacidades en pestaña «Acerca de» de cada app | Listar autoría, licencia, versión mínima del host, dependencias y hash del paquete instalado. | P2 | Bajo |
| 253 | `[x]` | Buscador del lanzador tolerante a errores tipográficos (distancia Levenshtein ≤ 1) | Encontrar «Facturación» aunque tipees «Facutracion». | P2 | Bajo |
| 254 | `[x]` | Botón «Abrir en nueva pestaña/perfil» desde la tarjeta de app | Elegir con un clic secundario con qué perfil arrancar sin pasar primero por `default`. | P2 | Bajo |
| 255 | `[x]` | Ordenar lanzador por «Más usadas», «Recientes» o «Alfabético» | Selector simple junto a los chips de categoría en el encabezado del lanzador. | P2 | Bajo |

### 2. Paleta `Ctrl+K`, Atajos y Bandeja (`Atajos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 256 | `[x]` | Comando «Imprimir vista actual / último reporte» en `Ctrl+K` | Lanzar impresión directa desde cualquier lugar sin navegar menús. | P2 | Bajo |
| 257 | `[x]` | Ejecutar acciones con argumento rápido en `Ctrl+K` | Soportar sintaxis `> buscar factura 0042` para pasar un parámetro simple a una acción declarada. | P2 | Medio |
| 258 | `[x]` | Vista rápida de perfiles de una app al presionar `→` sobre una app en `Ctrl+K` | Expandir los perfiles de cualquier app instalada sin salir de la paleta. | P2 | Medio |
| 259 | `[x]` | Exportar/importar mapa de atajos personalizados en JSON | Llevar tus atajos de teclado entre equipos de trabajo. | P2 | Bajo |
| 260 | `[x]` | Silenciar notificaciones emergentes (*Modo No Molestar*) desde la bandeja | Seguir registrando mensajes en el historial sin mostrar toasts flotantes durante presentaciones. | P2 | Bajo |

### 3. Controles, Formularios y Tablas (`Controles`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 261 | `[x]` | Control `x-ui: "stepper"` para asistentes multipaso | Dividir formularios extensos en pasos numerados («Paso 1 de 3») con validación por paso. | P2 | Medio |
| 262 | `[x]` | Control `x-ui: "autocomplete"` respaldado por acción Python | Permitir sugerencias dinámicas desde SQLite FTS5 a medida que escribís (debounce 250 ms). | P2 | Medio |
| 263 | `[x]` | Agrupación de filas en `data_table` (`group_by`) con subtotales colapsables | Agrupar gastos por categoría o facturas por cliente directo en el cliente. | P2 | Alto |
| 264 | `[x]` | Selección de rango de filas con `Shift+Clic` en `data_table` | Marcar rápidamente 20 filas contiguas para acciones por lote o copia TSV. | P2 | Bajo |
| 265 | `[x]` | Vistas guardadas de filtros de tabla (*presets de filtro*) | Guardar combinaciones de búsqueda + orden + columnas visibles con nombre propio. | P2 | Medio |

### 4. Markdown, Redacción y Visualización (`Visualización`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 266 | `[x]` | Exportar cualquier vista `markdown` a PDF con `@platform/report:1.0` | Botón nativo «Imprimir / PDF» en vistas Markdown extensas aprovechando Typst. | P2 | Medio |
| 267 | `[x]` | Soporte de notas al pie (`[^1]`) y listas de definición en `renderSafeMarkdown` | Ampliar la sintaxis segura de informes y textos técnicos sin HTML crudo. | P2 | Medio |
| 268 | `[x]` | Modo máquina de escribir (*typewriter scrolling*) en `markdown-editor` | Mantener centrada verticalmente la línea actual al redactar textos extensos. | P2 | Bajo |
| 269 | `[x]` | Gráfico de mapa de calor calendario (*calendar heatmap*) en SVG | Visualizar actividad diaria, ventas o hábitos a lo largo del año en un bloque declarativo. | P2 | Medio |
| 270 | `[x]` | Gráfico de embudo (*funnel*) y medidor (*gauge*) en SVG | Sumar indicadores visuales para metas porcentuales y etapas de avance. | P2 | Medio |

### 5. Perfiles, SQLite y Respaldos `.appbackup` (`Datos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 271 | `[x]` | Consola SQLite de solo lectura para usuarios avanzados en «Mis datos» | Ejecutar consultas `SELECT` ad-hoc sobre tus propios datos (con authorizer RO) y exportar resultado CSV. | P2 | Medio |
| 272 | `[x]` | Estadísticas por tabla SQLite (cantidad de filas y páginas aproximadas) | Identificar qué tabla ocupa más espacio dentro de una base grande. | P2 | Bajo |
| 273 | `[x]` | Retención configurable de respaldos automáticos rotativos (de 2 a 30 copias) | Permitir ajustar cuántos `.appbackup` rotativos conservar en la carpeta local. | P2 | Bajo |
| 274 | `[x]` | Programador de respaldo semanal por día y hora dentro del host | Disparar el auto-respaldo silenciosamente mientras `paltaforma` está abierto en la bandeja. | P2 | Medio |
| 275 | `[x]` | Exportar informe legible de cambios entre dos respaldos `.appbackup` | Comparar metadatos, versiones de esquema y tablas entre dos archivos `.appbackup`. | P2 | Medio |

### 6. Typst, Plantillas, Vista Previa e Impresión (`Typst`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 276 | `[x]` | Selección de impresora destino cuando el SO tiene múltiples colas (`lpstat`/CUPS) | Elegir entre impresora térmica de tickets 80 mm e impresora láser A4 sin cambiar la predeterminada. | P2 | Alto |
| 277 | `[x]` | Número de copias y modo doble faz en el diálogo de impresión directa | Pasar opciones estándar a la cola de impresión local desde el visor de vista previa. | P2 | Medio |
| 278 | `[x]` | Plantilla integrada `@platform/certificate:1.0` (certificado/constancia apaisada) | Generar constancias y certificados listos para imprimir con marco y firma. | P2 | Medio |
| 279 | `[x]` | Plantilla integrada `@platform/calendar:1.0` (agenda mensual imprimible) | Exportar vencimientos o turnos en una grilla mensual clara en A4. | P2 | Medio |
| 280 | `[x]` | Compilación por lotes (*batch PDF*) de múltiples comprobantes en un solo archivo | Unir varios documentos generados desde una consulta SQLite con salto de página automático. | P2 | Medio |

### 7. Archivos, Carpetas `folder_id` y Drag & Drop (`Archivos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 281 | `[x]` | Detectar y convertir codificación UTF-16 LE/BE en archivos CSV exportados de Excel | Ampliar el conversor automático más allá de Windows-1252 para planillas internacionales. | P2 | Medio |
| 282 | `[x]` | Selector manual de delimitador y codificación en la vista previa CSV | Permitir corregir si un CSV ambiguo usa `|` o tabulación antes de enviarlo a Python. | P2 | Bajo |
| 283 | `[x]` | Explorador en árbol para subcarpetas dentro de `profiles/<id>/files/` | Navegar claves jerárquicas (`2026/facturas/001.pdf`) de forma agrupada en «Mis datos». | P2 | Bajo |
| 284 | `[x]` | Arrastrar archivos desde el explorador de `files/` hacia una carpeta local | Facilitar extraer rápidamente comprobantes privados al escritorio. | P2 | Medio |
| 285 | `[x]` | Etiquetar carpetas persistentes como «Solo lectura» desde Ajustes aunque el manifiesto permita escritura | Degradar permisos de una carpeta puntual a solo lectura por decisión del usuario. | P2 | Bajo |

### 8. Red, Offline, Llavero y Privacidad (`Red`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 286 | `[x]` | Modo «Cola offline cooperativa» para peticiones marcadas como reintentables | Avisar cuántas sincronizaciones quedaron pendientes mientras estuviste sin conexión. | P2 | Alto |
| 287 | `[x]` | Configurar timeout máximo por aplicación desde Ajustes | Aumentar margen para conexiones rurales o satelitales lentas dentro del tope seguro de 60 s. | P2 | Bajo |
| 288 | `[x]` | Mostrar mapa de hosts permitidos vs. hosts realmente contactados | Detectar en Ajustes si una app pide permisos de red que nunca utiliza. | P2 | Bajo |
| 289 | `[x]` | Avisar si una app actualizada agregó nuevos hosts en `[permissions.net]` | Resaltar específicamente los dominios nuevos en el modal de re-consentimiento. | P2 | Bajo |
| 290 | `[x]` | Probar conectividad contra un host concreto desde el panel de Ajustes | Botón «Probar conexión» junto a cada dominio aprobado o local para diagnosticar bloqueos de firewall. | P2 | Bajo |

### 9. Rendimiento, Recuperación y Accesibilidad (`Estabilidad`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 291 | `[x]` | Perfilado de tiempo de arranque de Pyodide y carga de wheels | Mostrar en Preferencias cuánto tardó el último arranque en frío vs. precalentado. | P2 | Bajo |
| 292 | `[x]` | Caché de artefactos `.pyc` compilados por módulo y versión | Acelerar la apertura repetida de módulos Python con múltiples archivos. | P2 | Medio |
| 293 | `[x]` | Suspensión inteligente al detectar batería baja o modo ahorro de energía | Reducir el `idle_suspend_minutes` temporalmente para cuidar autonomía en notebooks. | P2 | Medio |
| 294 | `[x]` | Escala de espaciado de renglón configurable (Normal / Amplio) | Mejorar legibilidad para personas con dislexia o fatiga visual en vistas de texto largo. | P2 | Bajo |
| 295 | `[x]` | Tipografía opcional amigable para lectura prolongada (Sans / Monospace / Alta legibilidad) | Elegir familia tipográfica de interfaz desde Preferencias del Host. | P2 | Bajo |

### 10. DX, CLI, SDK Python y Ecosistema (`DX`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 296 | `[x]` | Subcomando `paltaforma diff <v1.palta> <v2.palta>` en el CLI | Comparar manifiesto, permisos y archivos modificados entre dos versiones de un paquete. | P2 | Bajo |
| 297 | `[x]` | Empaquetado incremental rápido (`paltaforma pack --dev`) con validación de schema | Validar `get_ui_schema()` ejecutándolo en el simulador antes de crear el `.palta`. | P2 | Medio |
| 298 | `[x]` | Plantilla de GitHub Actions generada con `paltaforma new --ci` | Incluir workflow listo para correr `check`, `test` y `pack` automáticamente en cada push. | P2 | Bajo |
| 299 | `[x]` | Grabador/reproductor de llamadas IPC en `host_simulator.py` | Capturar una sesión de prueba y convertirla en test de regresión reproducible. | P2 | Medio |
| 300 | `[x]` | Validador de accesibilidad básica de vistas declarativas en `paltaforma check` | Verificar que todos los campos tengan `title`, etiquetas claras y gráficos con título. | P2 | Bajo |

---

## Fase 7 — Flujos documentales, archivos y trabajo offline (301–350) — **50 / 50** (Prioridad: P2 Media-Alta)

### 1. Shell, Lanzador y Navegación (`Shell`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 301 | `[x]` | Indicador visual en el lanzador para apps que tienen respaldos vencidos | Mostrar un punto ámbar discreto en tarjetas cuyo perfil lleva más de N días sin `.appbackup`. | P2 | Bajo |
| 302 | `[x]` | Fijar la barra de acciones de vista (`header_actions`) al scrollear | Mantener botones principales («Nuevo», «Exportar PDF») siempre a mano en vistas largas. | P2 | Bajo |
| 303 | `[x]` | Soporte de pestañas con contador (*badge* numérico declarativo) | Permitir que una vista muestre `Pendientes (4)` en su botón de pestaña. | P2 | Bajo |
| 304 | `[x]` | Selector de fondo de ventana sutil o acento de color del host | Personalizar el color primario del shell (Palta, Azul, Grafito, Terracota) con contraste garantizado. | P2 | Bajo |
| 305 | `[x]` | Guardar posición del divisor en pantallas con vista dividida o editor Markdown | Recordar la proporción izquierda/derecha preferida por el usuario. | P2 | Bajo |

### 2. Paleta `Ctrl+K`, Atajos y Bandeja (`Atajos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 306 | `[x]` | Abrir un archivo `.palta` con doble clic desde el explorador del SO | Asociar la extensión `.palta` al binario del host para lanzar directo el modal de instalación. | P2 | Alto |
| 307 | `[x]` | Abrir un archivo `.appbackup` con doble clic para inspeccionarlo | Lanzar el verificador de integridad del respaldo indicando a qué app pertenece. | P2 | Alto |
| 308 | `[x]` | Comando «Optimizar todas las bases SQLite del perfil» en `Ctrl+K` | Ejecutar el `VACUUM` controlado sin entrar al menú de datos. | P2 | Bajo |
| 309 | `[x]` | Comando «Abrir última exportación en explorador» en `Ctrl+K` | Reabrir la carpeta del último PDF o CSV exportado aunque el toast ya haya desaparecido. | P2 | Bajo |
| 310 | `[x]` | Resumen rápido de estado de red y caché en el menú de la bandeja | Consultar y alternar el modo offline directamente desde el ícono de bandeja. | P2 | Bajo |

### 3. Controles, Formularios y Tablas (`Controles`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 311 | `[x]` | Edición rápida inline opcional de celdas en `data_table` (`editable: true`) | Editar una nota o categoría con doble clic y guardar vía acción declarada sin abrir otro formulario. | P2 | Alto |
| 312 | `[x]` | Control `x-ui: "rating"` (estrellas o escala 1–5) accesible por teclado | Útil para encuestas, prioridades o evaluaciones internas. | P2 | Bajo |
| 313 | `[x]` | Control `x-ui: "duration"` (horas y minutos `HH:MM`) | Cargar tiempos de trabajo o turnos sin convertir manualmente a decimales. | P2 | Bajo |
| 314 | `[x]` | Botón «Pegar tabla desde Excel/Sheets» en importadores declarativos | Aceptar datos TSV del portapapeles directamente como alternativa rápida a guardar un CSV. | P2 | Medio |
| 315 | `[x]` | Paginación con selector de filas por página (`25 / 50 / 100`) y salto directo a página N | Navegar tablas extensas sin apretar «Siguiente» diez veces. | P2 | Bajo |

### 4. Markdown, Redacción y Visualización (`Visualización`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 316 | `[x]` | Plantillas de texto rápido (*snippets* personales) en `markdown-editor` | Insertar encabezados de acta, respuestas tipo o firmas mediante menú rápido `/`. | P2 | Medio |
| 317 | `[x]` | Revisión ortográfica nativa del WebView activable por campo (`spellcheck`) | Configurar `lang="es-AR"` y botón para activar/desactivar corrector en editores de texto. | P2 | Bajo |
| 318 | `[x]` | Buscador y reemplazo (`Ctrl+H`) dentro de `markdown-editor` y `textarea` | Reemplazar una o todas las coincidencias con opción de mayúsculas/minúsculas. | P2 | Medio |
| 319 | `[x]` | Comparación período actual vs. período anterior en gráficos de barras agrupadas | Renderizar series pareadas con variación porcentual en el tooltip interactivo. | P2 | Medio |
| 320 | `[x]` | Anclar un bloque de visualización como tarjeta resumen en el encabezado del dashboard | Mantener fijos los KPIs principales mientras scrolleás tablas y gráficos inferiores. | P2 | Bajo |

### 5. Perfiles, SQLite y Respaldos `.appbackup` (`Datos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 321 | `[x]` | Importar datos de un perfil en otro mediante asistente de fusión controlada | Permitir a una app leer un respaldo viejo en perfil temporal y copiar registros elegidos. | P2 | Alto |
| 322 | `[x]` | Compresión configurable en `.appbackup` (Rápida / Máxima) | Elegir velocidad en backups frecuentes o menor peso para guardar en nube/pendrive. | P2 | Bajo |
| 323 | `[x]` | Etiqueta o comentario incrustado en `backup.json` al crear `.appbackup` | Anotar «Antes de cierre anual 2026» y mostrar esa nota al inspeccionar el archivo luego. | P2 | Bajo |
| 324 | `[x]` | Alerta si se intenta restaurar un respaldo creado con una versión más nueva del módulo | Explicar que conviene actualizar primero la aplicación antes de restaurar ese respaldo. | P2 | Bajo |
| 325 | `[x]` | Botón «Exportar todos los perfiles de esta app» en una carpeta destino | Respaldar de una sola vez `default`, `estudio`, `personal`, etc. con un solo flujo. | P2 | Medio |

### 6. Typst, Plantillas, Vista Previa e Impresión (`Typst`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 326 | `[x]` | Paquete de plantillas comunitarias verificables por SHA-256 | Importar colecciones de plantillas `.typ` para rubros específicos (contable, médico, escolar). | P2 | Medio |
| 327 | `[x]` | Previsualizar corte de página en tickets térmicos 58 mm / 80 mm | Mostrar regla en milímetros y largo total estimado del rollo de papel térmico. | P2 | Bajo |
| 328 | `[x]` | Incluir metadatos PDF completos (autor, asunto, palabras clave, fecha) en PDF/A-2b | Mejorar la catalogación automática en gestores documentales y archivos legales. | P2 | Bajo |
| 329 | `[x]` | Plantilla integrada `@platform/catalog:1.0` (catálogo visual con grillas y precios) | Armar listas de precios o catálogos de productos ordenados por categoría. | P2 | Medio |
| 330 | `[x]` | Comparar vista previa antes/después al editar una plantilla `.typ` | Botón «Ver última versión guardada» junto al borrador en vivo. | P2 | Medio |

### 7. Archivos, Carpetas `folder_id` y Drag & Drop (`Archivos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 331 | `[x]` | Empaquetar carpeta de trabajo de respaldo offline de Pyodide | Exportar los archivos verificados de `runtime/` a un pendrive para instalar `paltaforma` en PCs sin internet. | P2 | Medio |
| 332 | `[x]` | Importar bundle offline de Pyodide desde carpeta local o pendrive | Completar el bootstrap inicial sin tocar `cdn.jsdelivr.net` verificando igualmente cada SHA-256. | P2 | Medio |
| 333 | `[x]` | Registro de historial de archivos exportados en la sesión | Ver en «Mis datos» los últimos 10 archivos exportados con botón «Mostrar en explorador». | P2 | Bajo |
| 334 | `[x]` | Renombrar archivos privados dentro del explorador de `files/` | Organizar adjuntos del perfil sin descargar y volver a subir. | P2 | Bajo |
| 335 | `[x]` | Vista previa rápida de PDF privados mediante conversión de primera página o apertura segura | Identificar rápidamente un comprobante PDF almacenado en `files/`. | P2 | Medio |

### 8. Red, Offline, Llavero y Privacidad (`Red`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 336 | `[x]` | Importar/exportar lista de espejos confiables para redes corporativas sin internet | Configurar de una sola vez espejo de Pyodide y catálogo firmado interno `registry.json`. | P2 | Medio |
| 337 | `[x]` | Soporte de certificados raíz personalizados del sistema (`rustls-platform-verifier`) | Funcionar sin fricción detrás de proxies TLS empresariales con CA interna instalada en el SO. | P2 | Alto |
| 338 | `[x]` | Resumen visual de caché de red por dominio en «Mis datos» | Ver cuántos archivos y MB ocupa cada host en `net_cache/`. | P2 | Bajo |
| 339 | `[x]` | Aviso si `HTTPS_PROXY` está configurado pero no responde | Diferenciar falla del proxy corporativo de una caída general de internet en Diagnóstico. | P2 | Bajo |
| 340 | `[x]` | Políticas de solo lectura estricta para `registry.json` local (sin descargas automáticas) | Garantizar control total del usuario en entornos *air-gapped*. | P2 | Bajo |

### 9. Rendimiento, Recuperación y Accesibilidad (`Estabilidad`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 341 | `[x]` | Reintento automático silencioso si un Worker muere por OOM al volver de suspensión del SO | Detectar reactivación del equipo y reconstruir limpiamente la sesión activa. | P2 | Medio |
| 342 | `[x]` | Botón «Exportar paquete de diagnóstico (.zip)» sanitizado | Empaquetar `host.log`, versión del host y manifiestos (nunca DBs ni secretos) para soporte. | P2 | Medio |
| 343 | `[x]` | Limitar tamaño acumulado de logs rotativos (`host.log` + `.1` + `.2`, máx 6 MB) | Mantener más historial reciente acotando estrictamente el uso de disco. | P2 | Bajo |
| 344 | `[x]` | Soporte de navegación por encabezados y landmarks ARIA en todas las vistas declarativas | Asegurar que lectores de pantalla salten por `h1`/`h2`, `<nav>`, `<main>` y `<aside>` sin ambigüedad. | P2 | Bajo |
| 345 | `[x]` | Aviso de operación larga cancelada limpiamente sin mostrar error alarmante | Diferenciar `E_CANCELLED` (toast informativo neutro) de fallos reales (toast rojo). | P2 | Bajo |

### 10. DX, CLI, SDK Python y Ecosistema (`DX`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 346 | `[x]` | Subcomando `paltaforma doctor` en el CLI | Verificar versiones de Python, Node, Rust, `runtime-lock.json` y permisos del entorno local. | P2 | Bajo |
| 347 | `[x]` | Validador de migraciones SQLite en `paltaforma check` | Ejecutar las migraciones del módulo en una DB SQLite en memoria y verificar `PRAGMA foreign_key_check`. | P2 | Medio |
| 348 | `[x]` | Plantilla de documentación de usuario final generada con `paltaforma docs --user-guide` | Crear guía en español rioplatense con capturas sugeridas, vistas y respaldos de la app. | P2 | Bajo |
| 349 | `[x]` | Compatibilidad con paquetes multi-archivo (`src/*.py`) en `paltaforma new` y recarga dev | Facilitar módulos medianos organizados en varios submódulos Python limpios. | P2 | Medio |
| 350 | `[x]` | Banco de pruebas de rendimiento (*benchmark*) en `paltaforma-cli.py` | Medir tiempos de `init()`, `get_ui_schema()` y consultas SQLite clave del módulo. | P2 | Medio |

---

## Fase 8 — Accesibilidad profunda, ergonomía e internacionalización (351–400) — **50 / 50** (Prioridad: P3 Media)

### 1. Shell, Lanzador y Navegación (`Shell`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 351 | `[x]` | Selector de idioma de interfaz (`es-AR` rioplatense predeterminado, `es-ES`, `en`, `pt-BR`) | Internacionalizar las cadenas del shell manteniendo `es-AR` con voseo como idioma nativo principal. | P3 | Alto |
| 352 | `[x]` | Selector de formato regional independiente (moneda, separador decimal y primer día de semana) | Permitir usar interfaz en español con formato numérico `1.234,56` o `1,234.56` según preferencia. | P3 | Medio |
| 353 | `[x]` | Zoom rápido con `Ctrl++` / `Ctrl+-` / `Ctrl+0` sincronizado con `font_scale` | Ajustar la escala tipográfica global desde cualquier pantalla con el teclado. | P3 | Bajo |
| 354 | `[x]` | Tema sepia / cálido de lectura para sesiones nocturnas largas | Sumar una cuarta opción de tema suave además de Sistema, Claro y Oscuro. | P3 | Bajo |
| 355 | `[x]` | Barra de pestañas con scroll horizontal suave y botones `‹` / `›` en apps con > 8 vistas | Evitar que las pestañas se apilen en 3 renglones en ventanas angostas. | P3 | Bajo |

### 2. Paleta `Ctrl+K`, Atajos y Bandeja (`Atajos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 356 | `[x]` | Lectura en voz alta de la cantidad de resultados filtrados en `Ctrl+K` (`aria-live`) | Mejorar drásticamente el uso de la paleta rápida con NVDA, Orca y VoiceOver. | P3 | Bajo |
| 357 | `[x]` | Soporte de `Alt+Shift+1..9` para saltar directo a las apps favoritas del lanzador | Abrir tus aplicaciones más usadas con un solo acorde global. | P3 | Bajo |
| 358 | `[x]` | Modo de navegación de una sola tecla estilo Vim opcional (`j`/`k` en tablas y listas) | Preferencia opt-in para usuarios técnicos que prefieren navegar sin flechas. | P3 | Bajo |
| 359 | `[x]` | Mostrar vista previa de descripción completa al pie de `Ctrl+K` para el ítem resaltado | Aclarar exactamente qué hace cada comando antes de presionar `Enter`. | P3 | Bajo |
| 360 | `[x]` | Menú de acciones rápidas al hacer clic derecho sobre el botón «Apps» | Saltar directamente a cualquier app favorita o reciente sin cambiar de vista. | P3 | Bajo |

### 3. Controles, Formularios y Tablas (`Controles`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 361 | `[x]` | Resumen clicable de errores al principio del formulario al fallar el envío | Listar los campos inválidos con enlaces que enfocan directamente cada input. | P3 | Bajo |
| 362 | `[x]` | Etiquetas flotantes o ayuda contextual expandible (`x-help-markdown`) por campo | Explicar campos complejos (ej. alícuotas o fórmulas) con un botón `?` accesible. | P3 | Bajo |
| 363 | `[x]` | Modo tarjetas responsivo para `data_table` en ventanas muy angostas (< 640 px) | Convertir filas anchas en tarjetas legibles cuando la ventana ocupa media pantalla. | P3 | Medio |
| 364 | `[x]` | Resaltado de coincidencia de texto dentro de las celdas filtradas de `data_table` | Usar `<mark>` seguro sobre el término buscado para encontrar el dato al instante. | P3 | Bajo |
| 365 | `[x]` | Control `x-ui: "segmented"` para opciones mutuamente excluyentes cortas (2–4 ítems) | Alternativa visual más limpia y rápida que un `<select>` para filtros cortos. | P3 | Bajo |

### 4. Markdown, Redacción y Visualización (`Visualización`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 366 | `[x]` | Patrones de trama (*hatch patterns*) opcionales en gráficos SVG para daltonismo severo | Distinguir series por textura además de la paleta Okabe-Ito en modo alto contraste o blanco y negro. | P3 | Medio |
| 367 | `[x]` | Lectura de datos de gráfico en modo tabla accesible con un botón «Ver como tabla» | Permitir alternar cualquier gráfico `chart` a su tabla de valores numéricos exactos. | P3 | Bajo |
| 368 | `[x]` | Contador de palabras, caracteres y párrafos seleccionable en `markdown-editor` | Mostrar además el conteo específico del fragmento seleccionado cuando marcás texto. | P3 | Bajo |
| 369 | `[x]` | Botón «Limpiar formato» al pegar texto enriquecido en `markdown-editor` | Convertir automáticamente HTML pegado del portapapeles a Markdown limpio y seguro. | P3 | Medio |
| 370 | `[x]` | Soporte de fórmulas matemáticas simples o diagramas textuales en bloques cercados seguros | Renderizar bloques `csv` como tabla formateada dentro de vistas Markdown. | P3 | Medio |

### 5. Perfiles, SQLite y Respaldos `.appbackup` (`Datos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 371 | `[x]` | Nombres amigables de tamaño y fechas relativas localizadas (`Intl.RelativeTimeFormat`) | Mostrar «hace 3 días» o «ayer a las 18:20» en backups, historial y auditoría. | P3 | Bajo |
| 372 | `[x]` | Asistente paso a paso de recuperación tras un error de restauración | Explicar causas comunes (clave errónea, archivo truncado, app distinta) con acciones guiadas. | P3 | Bajo |
| 373 | `[x]` | Exportar backup en formato «Solo lectura / Auditoría» (DB + CSVs + PDF resumen) | Generar una carpeta entregable para contadores o clientes que no usan `paltaforma`. | P3 | Alto |
| 374 | `[x]` | Etiquetar automáticamente el perfil `default` según el uso elegido en el primer arranque | Permitir renombrar «Principal» desde el primer inicio si la app soporta perfiles. | P3 | Bajo |
| 375 | `[x]` | Comprobación de consistencia de claves foráneas (`PRAGMA foreign_key_check`) en «Mis datos» | Informar si alguna migración vieja dejó referencias huérfanas. | P3 | Bajo |

### 6. Typst, Plantillas, Vista Previa e Impresión (`Typst`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 376 | `[x]` | Verificador automático de accesibilidad PDF/UA-1 (título, idioma, encabezados) | Mostrar checklist verde antes de exportar en estándar `ua-1`. | P3 | Medio |
| 377 | `[x]` | Plantilla integrada `@platform/letter-official:1.0` con cabecera institucional formal | Formato listo para notas formales, expedientes o presentaciones administrativas. | P3 | Bajo |
| 378 | `[x]` | Ajustar tamaño base de fuente de impresión (`9pt`, `10pt`, `11pt`, `12pt`) en `print_profile.json` | Permitir imprimir documentos con letra grande para personas con baja visión. | P3 | Bajo |
| 379 | `[x]` | Escala de ajuste de impresión («Ajustar todo en 1 página de ancho») | Evitar que una tabla con 9 columnas se corte horizontalmente en papel A4. | P3 | Medio |
| 380 | `[x]` | Botón «Abrir guía rápida de sintaxis Typst» dentro del Gestor de plantillas | Referencia offline concisa de variables `data`, `meta`, tablas y funciones Typst más usadas. | P3 | Bajo |

### 7. Archivos, Carpetas `folder_id` y Drag & Drop (`Archivos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 381 | `[x]` | Mensajes descriptivos de error de firma mágica (magic bytes) en archivos rechazados | Indicar «El archivo tiene extensión `.png` pero su contenido parece JPEG o HTML» para evitar confusiones. | P3 | Bajo |
| 382 | `[x]` | Limpieza sugerida de archivos privados sin uso reciente (> 180 días) | Mostrar filtro «Antiguos» en «Mis datos» para liberar espacio manualmente. | P3 | Bajo |
| 383 | `[x]` | Soporte de nombres de archivo Unicode (tildes, ñ, espacios) al exportar en todos los SO | Normalizar Unicode (NFC) en `sanitize_suggested_name` preservando legibilidad en español. | P3 | Bajo |
| 384 | `[x]` | Anunciar por `aria-live` el progreso y finalización al arrastrar y soltar archivos | Garantizar accesibilidad completa en flujos de Drag & Drop. | P3 | Bajo |
| 385 | `[x]` | Botón alternativo «Elegir archivo desde teclado» siempre visible junto a zonas drop | Cumplir estrictamente WCAG 2.2 criterio 2.5.7 (Dragging Movements). | P3 | Bajo |

### 8. Red, Offline, Llavero y Privacidad (`Red`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 386 | `[x]` | Explicación visual del modelo de aislamiento («¿Qué puede ver esta app?») | Tarjeta pedagógica en Ajustes mostrando con íconos qué está aislado y qué está permitido. | P3 | Bajo |
| 387 | `[x]` | Modo «Verificación estricta de privacidad» que pausa cualquier petición no cacheada | Pedir confirmación antes de cada salida a internet para entornos ultra-sensibles. | P3 | Medio |
| 388 | `[x]` | Resaltar en el log de auditoría peticiones con estado `4xx` o `5xx` con ícono accesible | Identificar fallas de API rápidamente sin depender del color rojo. | P3 | Bajo |
| 389 | `[x]` | Permitir nombrar perfiles de credenciales personalizados con notas de expiración | Recordar cuándo vence un token OAuth o API key externa. | P3 | Bajo |
| 390 | `[x]` | Botón «Exportar declaración de privacidad de mis apps instaladas» | Generar un Markdown resumen con todos los permisos otorgados en el equipo. | P3 | Bajo |

### 9. Rendimiento, Recuperación y Accesibilidad (`Estabilidad`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 391 | `[x]` | Aviso claro si la aceleración de WebAssembly o memoria del WebView está degradada | Detectar entornos virtuales restringidos y sugerir modo de 1 Worker. | P3 | Bajo |
| 392 | `[x]` | Temporizador de notificación ajustable (`4 s`, `8 s`, `Manual`) para lectura sin apuro | Dar más tiempo a usuarios que leen con lupa o lector de pantalla para leer toasts. | P3 | Bajo |
| 393 | `[x]` | Historial de mensajes con búsqueda, filtro por nivel y filtro por aplicación | Encontrar rápidamente un aviso específico entre cientos de operaciones registradas. | P3 | Bajo |
| 394 | `[x]` | Botón «Silenciar esta categoría de aviso» en notificaciones informativas repetitivas | Reducir ruido visual en flujos automatizados. | P3 | Bajo |
| 395 | `[x]` | Prueba automática de contraste y foco en la suite Vitest del shell | Evitar regresiones de accesibilidad en futuros cambios de `styles.css`. | P3 | Medio |

### 10. DX, CLI, SDK Python y Ecosistema (`DX`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 396 | `[x]` | Plantilla de documentación bilingüe (`es-AR` / `en`) en `paltaforma docs` | Permitir `--lang es-AR` o `--lang en` al generar la ficha técnica del módulo. | P3 | Bajo |
| 397 | `[x]` | Linter de tamaño de payload JSON en `host_simulator.py` | Fallar en tests si una respuesta simulada excede el límite real de 2 MB del IPC. | P3 | Bajo |
| 398 | `[x]` | Linter de límite de filas (1.000) y timeout SQL en `host_simulator.py` | Reproducir fielmente en `pytest` las cotas reales del broker Rust. | P3 | Bajo |
| 399 | `[x]` | Comando `paltaforma init-workspace` para repositorios multi-módulo | Configurar estructura compartida con `scripts/`, `sdk/` y empaquetado de varios `.palta`. | P3 | Bajo |
| 400 | `[x]` | Esquema JSON Schema oficial para validar `module.toml` en VS Code (Even Better TOML) | Publicar `sdk/module-manifest.schema.json` para autocompletado y validación en vivo de manifiestos. | P3 | Bajo |

---

## Fase 9 — Diagnóstico proactivo, telemetría local y estabilidad (401–450) — **50 / 50** (Prioridad: P3 Media)

### 1. Shell, Lanzador y Navegación (`Shell`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 401 | `[x]` | Panel «Salud del sistema» en Preferencias (runtime, disco, red, llavero, tray) | Semáforo local 100% offline que resume en 5 líneas si todo el entorno está sano. | P3 | Bajo |
| 402 | `[x]` | Modo «Kiosco / App única» por línea de comandos (`--app <id> --profile <pid>`) | Abrir directamente una aplicación ocultando el lanzador para puestos de trabajo dedicados. | P3 | Medio |
| 403 | `[x]` | Exportar e importar `settings.json` de preferencias del host (sin rutas privadas) | Clonar tema, densidad, atajos y configuración de rendimiento en otra PC. | P3 | Bajo |
| 404 | `[x]` | Ver tamaño total ocupado en disco por cada app instalada desde el lanzador | Ordenar por tamaño o identificar qué aplicación consume más espacio total. | P3 | Bajo |
| 405 | `[x]` | Animación sutil y no bloqueante al cambiar entre vistas declarativas | Usar View Transitions API (cuando no hay `prefers-reduced-motion`) para transiciones fluidas. | P3 | Bajo |

### 2. Paleta `Ctrl+K`, Atajos y Bandeja (`Atajos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 406 | `[x]` | Acción «Abrir carpeta de datos de la app en modo soporte» desde Preferencias | Acceso rápido controlado para técnicos sin mezclar con el sandbox Python. | P3 | Bajo |
| 407 | `[x]` | Lanzar comando de diagnóstico rápido (`> salud`) directo desde `Ctrl+K` | Ejecutar chequeo de Pyodide, SQLite y DNS en un segundo. | P3 | Bajo |
| 408 | `[x]` | Mostrar en el menú de la bandeja si hay una actualización del host disponible | Aviso discreto sin interrumpir el trabajo con ventanas emergentes molestas. | P3 | Bajo |
| 409 | `[x]` | Soporte de `Ctrl+W` para cerrar la app activa y volver al lanzador (sin cerrar el host) | Comportamiento familiar de pestañas de escritorio. | P3 | Bajo |
| 410 | `[x]` | Botón «Registrar asociación `paltaforma://`» visible en Preferencias con estado actual | Permitir re-registrar el esquema en Linux/AppImage si se movió el binario de carpeta. | P3 | Bajo |

### 3. Controles, Formularios y Tablas (`Controles`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 411 | `[x]` | Indicador de «Guardado hace X s» en formularios con borrador activo | Dar tranquilidad explícita de que el borrador de sesión está resguardado. | P3 | Bajo |
| 412 | `[x]` | Opcionalmente persistir borradores cifrados en sesión para sobrevivir reinicio del Worker | Recuperar un formulario largo si el Worker Python se reinició tras un fallo. | P3 | Medio |
| 413 | `[x]` | Vista rápida de estadísticas de columna en `data_table` (mín, máx, suma, promedio, vacíos) | Tooltip o pie desplegable al inspeccionar cualquier columna numérica. | P3 | Bajo |
| 414 | `[x]` | Atajo `Ctrl+C` sobre una fila enfocada de `data_table` para copiarla en TSV | Copiar registros sin tener que buscar el botón «Copiar» al final de la fila. | P3 | Bajo |
| 415 | `[x]` | Control `x-ui: "json-viewer"` colapsable de solo lectura | Inspeccionar objetos estructurados o respuestas de API de forma limpia en vistas de detalle. | P3 | Bajo |

### 4. Markdown, Redacción y Visualización (`Visualización`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 416 | `[x]` | Gráfico de cascada (*waterfall*) en SVG para flujos de caja e ingresos/egresos | Visualizar con claridad cómo se compone un saldo final paso a paso. | P3 | Medio |
| 417 | `[x]` | Soporte de escala logarítmica opcional (`scale: "log"`) en gráficos de línea y barras | Evitar que un valor atípico aplaste el resto de las barras de un análisis. | P3 | Bajo |
| 418 | `[x]` | Exportar conjunto de datos de cualquier gráfico `chart` directamente a CSV | Descargar la serie exacta que alimenta el gráfico con un clic. | P3 | Bajo |
| 419 | `[x]` | Guardado rápido de borrador Markdown como archivo `.md` local | Botón «Descargar .md» en el editor Markdown para resguardar textos largos fuera de la app. | P3 | Bajo |
| 420 | `[x]` | Modo de comparación de 2 gráficos lado a lado en bloques `dashboard` | Disposición en grilla responsiva automática para paneles analíticos. | P3 | Bajo |

### 5. Perfiles, SQLite y Respaldos `.appbackup` (`Datos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 421 | `[x]` | Registro local de historial de respaldos realizados por perfil | Ver en «Mis datos» las últimas 10 fechas en que guardaste o restauraste un `.appbackup`. | P3 | Bajo |
| 422 | `[x]` | Alerta preventiva si el tamaño del archivo `-wal` crece de forma inusual | Ofrecer ejecutar un checkpoint `TRUNCATE` seguro en un clic. | P3 | Bajo |
| 423 | `[x]` | Analizador de índices y sugerencias (`EXPLAIN QUERY PLAN`) en modo desarrollador | Detectar consultas lentas sin índice durante pruebas con volúmenes reales. | P3 | Medio |
| 424 | `[x]` | Respaldo previo automático antes de desinstalar «conservando datos» | Ofrecer crear una copia `.appbackup` portable antes de quitar una aplicación. | P3 | Bajo |
| 425 | `[x]` | Limpieza programada de respaldos `.db` huérfanos de perfiles ya eliminados | Mantener el directorio `modules/` limpio sin archivos olvidados. | P3 | Bajo |

### 6. Typst, Plantillas, Vista Previa e Impresión (`Typst`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 426 | `[x]` | Medidor de tiempo de compilación Typst en el Gestor de plantillas | Detectar bucles o tablas excesivamente costosas al diseñar plantillas personalizadas. | P3 | Bajo |
| 427 | `[x]` | Botón «Restablecer membrete por defecto» en el modal de impresión | Limpiar rápidamente organización, subtítulo, pie y marca de agua en un clic. | P3 | Bajo |
| 428 | `[x]` | Verificar actualización/integridad de todos los paquetes `@preview/*` en un clic | Botón «Re-verificar todos los SHA-256» en el Gestor de plantillas. | P3 | Bajo |
| 429 | `[x]` | Eliminar paquetes `@preview/*` que ninguna aplicación instalada usa | Liberar espacio de `typst_packages/` desde el Gestor de plantillas. | P3 | Bajo |
| 430 | `[x]` | Soporte de códigos de barras 1D (Code 128 / EAN-13) en plantillas `@platform/*` | Imprimir etiquetas de inventario o comprobantes escaneables con lector de barras. | P3 | Medio |

### 7. Archivos, Carpetas `folder_id` y Drag & Drop (`Archivos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 431 | `[x]` | Reanudación visual con detalle de velocidad (`MB/s`) en descargas grandes | Mostrar progreso, tamaño descargado y tiempo restante estimado en la barra inferior. | P3 | Bajo |
| 432 | `[x]` | Filtro de extensiones interactivo al soltar carpetas en modo Drag & Drop | Indicar claramente que las carpetas se autorizan vía `folder_id` y no por drop directo. | P3 | Bajo |
| 433 | `[x]` | Botón «Verificar archivos rotos o vacíos» en el explorador de `files/` | Detectar adjuntos de 0 bytes dejados por importaciones interrumpidas. | P3 | Bajo |
| 434 | `[x]` | Límite configurable de tamaño de vista previa CSV (5 / 10 / 20 filas) | Permitir inspeccionar encabezados desplazados o filas de notas en CSVs bancarios. | P3 | Bajo |
| 435 | `[x]` | Soporte de archivos `.tsv` (separados por tabulación) en `preview_csv` y detección automática | Importar exportaciones de planillas científicas o administrativas sin renombrarlas a `.csv`. | P3 | Bajo |

### 8. Red, Offline, Llavero y Privacidad (`Red`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 436 | `[x]` | Historial persistente opcional (últimos 7 días) de auditoría de red rotativo | Permitir auditar actividad de red entre reinicios del host si el usuario activa la opción. | P3 | Medio |
| 437 | `[x]` | Contador visual de cuota de rate-limit restante por host en Ajustes | Ver si una app se acerca al tope de 30 req/min hacia una API externa. | P3 | Bajo |
| 438 | `[x]` | Soporte de botón «Copiar comando curl sanitizado» en el visor de auditoría | Reproducir fallas de endpoints públicos en terminal (omitiendo siempre headers de auth). | P3 | Bajo |
| 439 | `[x]` | Aviso si una app en `sandboxed_iframe` intenta acceder a una acción no declarada | Registrar intentos bloqueados de forma clara en el historial de mensajes y `host.log`. | P3 | Bajo |
| 440 | `[x]` | Panel de resumen de todos los permisos otorgados entre todas las apps instaladas | Auditar desde Preferencias del Host qué apps tienen acceso a red, carpetas o sidecars. | P3 | Medio |

### 9. Rendimiento, Recuperación y Accesibilidad (`Estabilidad`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 441 | `[x]` | Watchdog progresivo: aviso suave a los 10 s antes del banner de recuperación de 15 s | Informar «La operación está tardando más de lo habitual…» con botón «Cancelar» temprano. | P3 | Bajo |
| 442 | `[x]` | Telemetría 100% local de estabilidad (conteo de crashes y timeouts por app) | Mostrar en Preferencias si un módulo falla seguido y sugerir abrirlo en modo seguro. | P3 | Bajo |
| 443 | `[x]` | Reparación automática de `settings.json` corrupto con copia `.bak` | Si un corte de luz daña `settings.json`, respaldar el archivo dañado y regenerar defaults avisando al usuario. | P3 | Bajo |
| 444 | `[x]` | Guardado diferido (*debounced*) del tamaño y posición de ventana al moverla | Evitar perder la geometría si el proceso muere inesperadamente antes de `CloseRequested`. | P3 | Bajo |
| 445 | `[x]` | Validación de resolución multi-monitor al restaurar `window_state` | Recolocar la ventana en el monitor principal si el monitor secundario fue desconectado. | P3 | Medio |

### 10. DX, CLI, SDK Python y Ecosistema (`DX`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 446 | `[x]` | Subcomando `paltaforma logs` para leer y seguir `logs/host.log` en color desde terminal | Facilitar depuración rápida mientras desarrollás un módulo local. | P3 | Bajo |
| 447 | `[x]` | Perfilador de llamadas `host.*` en la Consola Python (conteo y latencia por capacidad) | Ver cuántas queries SQLite o llamadas `host.net` ejecuta cada acción de la app. | P3 | Medio |
| 448 | `[x]` | Generador de casos de prueba de fuzzing para `run_action` en `host_simulator.py` | Probar automáticamente payloads vacíos, nulos y strings largos contra cada acción del módulo. | P3 | Medio |
| 449 | `[x]` | Soporte de `pytest-asyncio` y cobertura (`coverage.py`) documentado en plantilla `paltaforma new` | Promover buenas prácticas de testing desde el minuto cero. | P3 | Bajo |
| 450 | `[x]` | Verificador de compatibilidad de versiones de `min_host_version` contra la API usada | Advertir en `paltaforma check` si el módulo usa funciones Fase 3 declarando `min_host_version = "0.1.0"`. | P3 | Bajo |

---

## Fase 10 — Ecosistema, automatización y DX de nivel profesional (451–500) — **50 / 50** (Prioridad: P4 Pulido)

### 1. Shell, Lanzador y Navegación (`Shell`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 451 | `[x]` | Barra lateral colapsable opcional para cambiar entre apps abiertas en 1 clic | Ideal para quienes trabajan todo el día alternando entre 3 o 4 módulos de `paltaforma`. | P4 | Medio |
| 452 | `[x]` | Pantalla de bienvenida con novedades (*What's New*) tras actualizar el host | Mostrar un resumen breve de mejoras al iniciar una nueva versión de `paltaforma`. | P4 | Bajo |
| 453 | `[x]` | Exportar catálogo personal de tus apps instaladas como lista compartible | Compartir fácilmente con un equipo qué módulos y versiones usan. | P4 | Bajo |
| 454 | `[x]` | Mini-buscador global entre apps instaladas (resultados combinados por nombre, vista y perfil) | Saltar directo a «Estudio › Facturas» desde el buscador principal del lanzador. | P4 | Medio |
| 455 | `[x]` | Soporte de temas personalizados mediante archivo local `theme.json` validado | Permitir a estudios y organizaciones ajustar su paleta corporativa de forma segura (solo colores CSS). | P4 | Medio |

### 2. Paleta `Ctrl+K`, Atajos y Bandeja (`Atajos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 456 | `[x]` | Macros de acciones encadenadas (*workflows* locales simples) lanzables desde `Ctrl+K` | Ej.: «Respaldar perfil + abrir reporte mensual» en un solo comando definido por el usuario. | P4 | Alto |
| 457 | `[x]` | Generador visual de enlaces `paltaforma://` con parámetros y botón «Probar ahora» | Construir deep-links para scripts externos o accesos directos sin armar URLs a mano. | P4 | Bajo |
| 458 | `[x]` | Acceso rápido desde la bandeja a «Crear nota / registro rápido» de tu app favorita | Disparar la vista principal de captura en menos de un segundo. | P4 | Medio |
| 459 | `[x]` | Historial navegable de búsquedas anteriores en `Ctrl+K` con `Alt+↑` / `Alt+↓` | Repetir filtros complejos en la paleta rápida sin volver a escribirlos. | P4 | Bajo |
| 460 | `[x]` | Compatibilidad con accesos directos con ícono `.ico` / `.icns` generado desde el PNG del módulo | Mejorar la integración nativa visual en escritorios de Windows y macOS además de Linux `.desktop`. | P4 | Medio |

### 3. Controles, Formularios y Tablas (`Controles`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 461 | `[x]` | Vista declarativa tipo tablero Kanban (`type: "kanban"`) | Organizar tareas, trámites o pedidos por columnas de estado movibles con teclado y mouse. | P4 | Alto |
| 462 | `[x]` | Vista declarativa tipo calendario mensual (`type: "calendar"`) | Mostrar vencimientos, turnos y recordatorios interactivos con clic para ver detalle. | P4 | Alto |
| 463 | `[x]` | Control `x-ui: "signature-pad"` (trazo simple a PNG) para conformidades locales | Capturar firma manuscrita con mouse/táctil y entregarla como imagen controlada. | P4 | Medio |
| 464 | `[x]` | Selector de plantillas de datos predeterminados por formulario (*presets de formulario*) | Guardar valores frecuentes de carga («Proveedor habitual A») y aplicarlos en un clic. | P4 | Medio |
| 465 | `[x]` | Comparador visual de dos filas seleccionadas en `data_table` | Seleccionar 2 registros y abrir un *drawer* comparando campo por campo sus diferencias. | P4 | Medio |

### 4. Markdown, Redacción y Visualización (`Visualización`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 466 | `[x]` | Modo presentación de diapositivas desde vistas `markdown` (separadas por `---`) | Presentar informes o minutas en pantalla completa con teclas `←` / `→`. | P4 | Medio |
| 467 | `[x]` | Soporte de diagramas declarativos simples (`flowchart` / `bar-race` en SVG puro seguro) | Visualizar flujos de proceso sin cargar librerías JS externas ni HTML no confiable. | P4 | Alto |
| 468 | `[x]` | Modo enfoque de párrafo (*focus mode*) en `markdown-editor` | Atenuar los párrafos que no estás editando para mantener la concentración al escribir. | P4 | Bajo |
| 469 | `[x]` | Metas de palabras/caracteres con barra de avance opcional en `markdown-editor` | Útil para redactar informes con extensión definida. | P4 | Bajo |
| 470 | `[x]` | Tablero personalizable: reordenar u ocultar tarjetas de un `dashboard` y recordar el layout | Adaptar los paneles de indicadores a lo que mirás primero cada mañana. | P4 | Medio |

### 5. Perfiles, SQLite y Respaldos `.appbackup` (`Datos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 471 | `[x]` | Asistente de migración de equipo («Empaquetar todo `paltaforma`») | Crear un único archivo cifrado con todas las apps, perfiles y preferencias para cambiar de PC. | P4 | Alto |
| 472 | `[x]` | Restauración completa de equipo desde paquete maestro | Reconstruir apps, perfiles, plantillas y ajustes en una instalación nueva en minutos. | P4 | Alto |
| 473 | `[x]` | Verificación programada mensual de integridad SQLite en segundo plano | Confirmar silenciosamente que ninguna base sufrió corrupción de disco y avisar solo si hay problemas. | P4 | Medio |
| 474 | `[x]` | Etiquetas de retención en backups automáticos (conservar 1 mensual + últimos 4 semanales) | Esquema GFS (abuelo-padre-hijo) local para protegerte incluso contra errores detectados tarde. | P4 | Medio |
| 475 | `[x]` | Exportar esquema SQLite documentado (`CREATE TABLE` + conteos) para auditorías externas | Facilitar migraciones o auditorías contables/técnicas sin exponer registros sensibles. | P4 | Bajo |

### 6. Typst, Plantillas, Vista Previa e Impresión (`Typst`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 476 | `[x]` | Estudio visual de diseño de membrete con drag & drop de posición del logo | Elegir alineación izquierda, centrada o derecha y tamaño del logo con vista en vivo. | P4 | Medio |
| 477 | `[x]` | Soporte de portada y tabla de contenidos automática en `@platform/report:1.0` | Activar con `include_cover: true` y `include_toc: true` para informes ejecutivos extensos. | P4 | Medio |
| 478 | `[x]` | Guardar múltiples membretes por perfil (ej. «Formal», «Borrador interno», «Sucursal 2») | Elegir qué membrete usar directamente desde la barra del modal de impresión. | P4 | Medio |
| 479 | `[x]` | Exportar página actual de la vista previa como imagen PNG | Compartir rápidamente un ticket o comprobante puntual por mensajería. | P4 | Bajo |
| 480 | `[x]` | Catálogo visual de ejemplos de las plantillas `@platform/*` con datos de muestra | Permitir explorar cómo se ve cada plantilla integrada antes de crear una personalizada. | P4 | Bajo |

### 7. Archivos, Carpetas `folder_id` y Drag & Drop (`Archivos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 481 | `[x]` | Observador de carpeta autorizada (*watch* opt-in con confirmación del usuario) | Detectar nuevos CSV o comprobantes guardados en una carpeta `folder_id` y ofrecer importarlos. | P4 | Alto |
| 482 | `[x]` | Conversión asistida de delimitador decimal (`,` ↔ `.`) en importación CSV | Evitar errores típicos entre planillas configuradas en inglés y en español rioplatense. | P4 | Medio |
| 483 | `[x]` | Plantilla CSV descargable generada automáticamente desde el formulario de importación | Botón «Descargar CSV de ejemplo» para que el usuario siempre tenga las columnas exactas. | P4 | Bajo |
| 484 | `[x]` | Limpieza segura con papelera temporal interna antes de borrar archivos privados | Recuperar un archivo de `files/` borrado por error durante los últimos 7 días. | P4 | Medio |
| 485 | `[x]` | Estadísticas de tipos de archivo (`.pdf`, `.csv`, `.png`) dentro de `files/` | Visualizar rápidamente qué clase de adjuntos ocupa más espacio en el perfil. | P4 | Bajo |

### 8. Red, Offline, Llavero y Privacidad (`Red`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 486 | `[x]` | Suscripción a múltiples catálogos firmados (`registry.json`) con claves minisign separadas | Permitir combinar catálogo oficial + catálogo interno de tu empresa o universidad. | P4 | Alto |
| 487 | `[x]` | Indicador de actualizaciones disponibles desde catálogos firmados configurados | Revisar versiones nuevas verificadas por minisign y SHA-256 con botón «Actualizar». | P4 | Alto |
| 488 | `[x]` | Aviso de verificación de firma al instalar un `.palta` acompañado de `.minisig` local | Mostrar insignia verde «Paquete firmado y verificado ✓» frente a paquetes locales sin firma. | P4 | Medio |
| 489 | `[x]` | Asistente visual de registro de reglas de red para entornos con proxy corporativo | Mostrar estado claro de conectividad y recomendaciones sin pedir editar variables de entorno a ciegas. | P4 | Bajo |
| 490 | `[x]` | Informe de privacidad anual/mensual local («Resumen de uso y permisos») | Vista amigable en Preferencias con datos 100% locales sobre tu actividad y respaldos. | P4 | Bajo |

### 9. Rendimiento, Recuperación y Accesibilidad (`Estabilidad`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 491 | `[x]` | Modo portátil (*portable mode*) cuando existe un archivo `paltaforma.portable` junto al ejecutable | Guardar `runtime/`, `modules/` y `config/` en la misma carpeta/pendrive para uso itinerante. | P4 | Medio |
| 492 | `[x]` | Asistente de primera ejecución guiado (*onboarding*) con elección de tema, densidad y carpeta de auto-respaldo | Dejar `paltaforma` listo a tu gusto en 3 pasos la primera vez que lo abrís. | P4 | Medio |
| 493 | `[x]` | Comprobación automática de salud de sidecars registrados al abrir Preferencias | Validar que cada binario en `sidecars.json` siga existiendo y manteniendo su SHA-256 intacto. | P4 | Bajo |
| 494 | `[x]` | Modo de pruebas de lectura con teclado (*keyboard focus debugger* para desarrolladores) | Resaltar visualmente el recorrido `Tab` para auditar accesibilidad de apps nuevas. | P4 | Bajo |
| 495 | `[x]` | Monitor histórico liviano de tiempos de respuesta por acción (últimos 50 eventos) | Detectar degradaciones de rendimiento a medida que crece una base SQLite con los años. | P4 | Bajo |

### 10. DX, CLI, SDK Python y Ecosistema (`DX`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 496 | `[x]` | Extensión liviana / configuración lista para VS Code (tareas de `check`, `test`, `pack` y `docs`) | Incluir `.vscode/tasks.json` y `.vscode/settings.json` opcional al correr `paltaforma new --vscode`. | P4 | Bajo |
| 497 | `[x]` | Subcomando `paltaforma sign <paquete.palta>` compatible con `minisign` | Integrar firma reproducible en el flujo oficial de publicación de módulos comunitarios. | P4 | Medio |
| 498 | `[x]` | Biblioteca de recetas de ejemplo (*cookbook*) ejecutable con `host_simulator.py` | Ejemplos mínimos listos para copiar de FTS5, CSV Windows-1252, Typst directo desde SQLite y sidecars. | P4 | Medio |
| 499 | `[x]` | Subcomando `paltaforma bundle-offline` para armar un kit instalable sin internet | Reunir el binario del host, los artefactos de `runtime-lock.json` y paquetes `.palta` elegidos en un directorio auditable. | P4 | Alto |
| 500 | `[x]` | Tablero de cumplimiento del contrato (`paltaforma audit-module <carpeta>`) | Puntaje de calidad integral (seguridad, accesibilidad, offline-first, tests, documentación y pesos) antes de distribuir un `.palta`. | P4 | Medio |

---

## Fase 11 — Heurísticas de usabilidad, jerarquía visual y flujo cognitivo (UI/UX Core) (501–550) — **0 / 50** (Prioridad: P1 Alta)

> [!TIP]
> Esta fase aplica directamente las **10 Heurísticas de Usabilidad de Nielsen**, la **Ley de Hick** (reducción de carga de decisión), la **Ley de Fitts** (objetivos de clic amplios y separación de acciones destructivas), los principios **Gestalt** de proximidad/región común y la **divulgación progresiva** (*progressive disclosure*) para reducir la fricción cognitiva de personas no técnicas.

### 1. Shell, Lanzador y Navegación (`Shell`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 501 | `[ ]` | Jerarquía estricta de un único botón primario (CTA) por pantalla y diálogo (*H4 Consistencia*) | Garantizar que cada modal y barra de vista destaque solo la acción principal con acento lleno, dejando acciones secundarias en estilo contorno/fantasma y destructivas separadas a la izquierda. | P1 | Bajo |
| 502 | `[ ]` | Estado vacío accionable (*actionable empty state*) en el lanzador y colecciones vacías (*H6 Reconocimiento*) | Cuando no hay apps instaladas o un filtro no devuelve resultados, mostrar pasos claros con botones directos («Instalar `.palta`», «Limpiar filtros» o «Explorar ejemplos»). | P1 | Bajo |
| 503 | `[ ]` | Divulgación progresiva (*progressive disclosure*) en Preferencias y Ajustes (*Ley de Hick / H8*) | Organizar paneles densos en nivel básico siempre visible (3–5 ajustes cotidianos) y bloque colapsable «Opciones avanzadas y diagnóstico» con contador de ajustes modificados. | P1 | Medio |
| 504 | `[ ]` | Desbordamiento adaptativo de pestañas de aplicación (`Más ▾`) en ventanas angostas (*H8 Minimalismo*) | Evitar barras de pestañas con scroll horizontal oculto agrupando las vistas excedentes en un menú accesible con indicador activo. | P1 | Medio |
| 505 | `[ ]` | Ubicación consistente de ayuda contextual (`?`) en la esquina superior de cada diálogo (*WCAG 2.2 SC 3.2.6*) | Presentar una explicación breve en lenguaje llano sobre qué hace esa pantalla y qué datos modifica antes de que tomes una decisión. | P1 | Bajo |

### 2. Paleta `Ctrl+K`, Atajos y Bandeja (`Atajos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 506 | `[ ]` | Pistas descubribles (*affordances*) de navegación al pie de `Ctrl+K` (*H6 Reconocimiento*) | Mostrar leyenda compacta `↑↓ navegar · ↵ ejecutar · Shift+↵ modo seguro · Esc cerrar` fija en el borde inferior de la paleta. | P1 | Bajo |
| 507 | `[ ]` | Agrupación visual con encabezados fijos y máximo de 5 sugerencias iniciales en `Ctrl+K` (*Ley de Hick*) | Mostrar al abrir la paleta únicamente las acciones recientes/contextuales más probables, expandiendo el catálogo completo a medida que escribís. | P1 | Bajo |
| 508 | `[ ]` | Detección preventiva de colisiones al personalizar atajos de teclado (*H5 Prevención de errores*) | Avisar en vivo si la combinación elegida ya pertenece a otro comando o choca con atajos estándar de edición (`Ctrl+C`, `Ctrl+Z`, `Ctrl+F`). | P1 | Bajo |
| 509 | `[ ]` | Vista previa del efecto de una macro antes de ejecutarla desde `Ctrl+K` (*H1 Visibilidad del estado*) | Mostrar los pasos numerados que correrá la macro y botón «Cancelar serie» entre pasos consecutivos. | P1 | Medio |
| 510 | `[ ]` | Etiquetas de estado verbalizadas en el menú de bandeja del sistema (*H2 Lenguaje del usuario*) | Reemplazar indicadores crípticos por frases claras («2 apps abiertas · Sin conexión · Último respaldo hoy 14:20»). | P1 | Bajo |

### 3. Controles, Formularios y Tablas (`Controles`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 511 | `[ ]` | Validación «premiar temprano, avisar tarde» (*reward early, punish late*) en formularios (*H5 / H9*) | No marcar errores rojos mientras escribís por primera vez: validar al salir del campo (`blur`), pero quitar el error en el mismo instante (`input`) en que el valor pasa a ser válido. | P1 | Medio |
| 512 | `[ ]` | Entradas con formato tolerante (*forgiving format inputs*) para importes, fechas y CUIT/IDs (*H5*) | Aceptar espacios, guiones o puntos pegados desde documentos (`20 12345678 9`, `$ 1.250,50`) y normalizarlos limpiamente sin rechazar la carga. | P1 | Medio |
| 513 | `[ ]` | Separar siempre el ejemplo de formato fuera del `placeholder` (*H10 / Accesibilidad cognitiva*) | Mantener visible una línea de ayuda persistente debajo de la etiqueta (ej. «Formato: AAAA-MM-DD») para que la pista no desaparezca apenas empezás a escribir. | P1 | Bajo |
| 514 | `[ ]` | Flujo «Guardar y cargar otro» opcional en vistas `form` de carga repetitiva (*H7 Eficiencia*) | Conservar campos de contexto marcados como fijos (ej. fecha o categoría) limpiando el resto y devolviendo el foco al primer campo editable. | P1 | Medio |
| 515 | `[ ]` | Barra de chips de filtros activos con limpieza individual y contador «Mostrando X de Y» en `data_table` (*H1 / H6*) | Hacer explícito por qué faltan filas en una tabla filtrada y permitir quitar cualquier filtro puntual con un clic o `Backspace`. | P1 | Bajo |

### 4. Markdown, Redacción y Visualización (`Visualización`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 516 | `[ ]` | Ancho de lectura óptimo (`65–72 caracteres`, `max-width: 70ch`) en vistas `markdown` (*Ergonomía tipográfica*) | Evitar renglones excesivamente largos en monitores panorámicos para reducir la fatiga ocular y los saltos de línea perdidos, manteniendo tablas anchas con scroll propio. | P1 | Bajo |
| 517 | `[ ]` | Tabla de contenidos lateral flotante (*scrollspy*) en documentos Markdown largos (*H6 Orientación*) | Resaltar automáticamente la sección visible actual y permitir saltar entre encabezados `H2`/`H3` sin perder el contexto. | P1 | Medio |
| 518 | `[ ]` | Etiquetas de datos directas opcionales en gráficos SVG de barras y dona (*Reducción de carga visual*) | Mostrar valores clave directamente sobre las barras/sectores cuando hay pocos ítems (≤ 8) para no obligar a recorrer con el mouse cada elemento ni cruzar miradas con la leyenda. | P1 | Bajo |
| 519 | `[ ]` | Barra contextual flotante sobre texto seleccionado en `markdown-editor` (*Ley de Fitts*) | Acercar acciones frecuentes (Negrita, Cursiva, Enlace, Código) a pocos píxeles del cursor sin exigir subir el mouse hasta la barra superior. | P1 | Medio |
| 520 | `[ ]` | Jerarquía visual de «KPI principal vs. secundarios» en tableros `dashboard` (*Gestalt / Escaneo en F*) | Permitir destacar 1–2 métricas críticas en tamaño mayor arriba a la izquierda siguiendo el patrón natural de lectura en F. | P1 | Bajo |

### 5. Perfiles, SQLite y Respaldos `.appbackup` (`Datos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 521 | `[ ]` | Resumen visual de impacto «Qué va a cambiar» antes de restaurar un `.appbackup` (*H5 Prevención*) | Mostrar comparativa lado a lado (registros actuales vs. registros del respaldo y fecha de cada uno) antes del botón final de restauración. | P1 | Medio |
| 522 | `[ ]` | Indicador semántico en lenguaje humano para antigüedad de respaldos (*H2 Mundo real*) | Acompañar fechas técnicas con estados claros («Al día · respaldado hoy», «Atención · hace 18 días», «Sin respaldo todavía»). | P1 | Bajo |
| 523 | `[ ]` | Deshacer cambio de perfil accidental con banner discreto de 6 segundos (*H3 Libertad del usuario*) | Al cambiar de perfil desde el selector, ofrecer un botón inmediato «Volver al perfil anterior» por si elegiste la opción equivocada. | P1 | Bajo |
| 524 | `[ ]` | Explicación guiada junto a indicadores de cuota SQLite cercana al límite (> 85%) (*H9 Recuperación*) | En lugar de esperar a un error `E_QUOTA_EXCEEDED`, mostrar tarjeta preventiva con acciones directas («Optimizar base» o «Exportar histórico a CSV»). | P1 | Bajo |
| 525 | `[ ]` | Asistente paso a paso con barra de progreso clara para fusión de tablas entre perfiles (*H1 / H5*) | Dividir «Origen → Selección de tablas → Vista previa de conteos → Confirmación» evitando formularios densos de un solo bloque. | P1 | Medio |

### 6. Typst, Plantillas, Vista Previa e Impresión (`Typst`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 526 | `[ ]` | Selector visual con miniaturas esquemáticas para tamaños de papel y orientación (*H6 Reconocimiento*) | Acompañar «A4 Vertical», «A4 Apaisado» y «Ticket 80 mm» con íconos proporcionales para evitar impresiones cortadas por confusión de orientación. | P1 | Bajo |
| 527 | `[ ]` | Guías visuales opcionales de márgenes seguros e área imprimible sobre la vista previa (*H5 Prevención*) | Superponer marco punteado sutil en la previsualización para detectar si un membrete o tabla queda demasiado cerca del borde físico. | P1 | Medio |
| 528 | `[ ]` | Mensajes de error Typst traducidos a sugerencias accionables para no programadores (*H9 Diagnóstico*) | Mapear errores frecuentes de sintaxis Typst (paréntesis sin cerrar, clave faltante en `data`) a una explicación clara en rioplatense junto a la línea exacta. | P1 | Medio |
| 529 | `[ ]` | Preselección inteligente de controles relevantes según la plantilla `@platform/*` activa (*Ley de Hick*) | Ocultar opciones que no aplican (por ejemplo, portada/TOC cuando elegís `@platform/receipt:1.0` en ticket térmico) para simplificar la barra lateral. | P1 | Bajo |
| 530 | `[ ]` | Confirmación de cambios sin guardar al cerrar el Gestor de Plantillas Typst (*H5 Prevención*) | Detectar si el código `.typ` en edición difiere de la versión guardada y ofrecer «Guardar cambios», «Descartar» o «Seguir editando». | P1 | Bajo |

### 7. Archivos, Carpetas `folder_id` y Drag & Drop (`Archivos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 531 | `[ ]` | Zona de soltado (*dropzone*) con estados visuales diferenciados: reposo, sobrevuelo válido y formato no admitido (*H1*) | Cambiar borde, ícono y microcopia en tiempo real al arrastrar archivos para anticipar qué pasará antes de soltar el botón del mouse. | P1 | Bajo |
| 532 | `[ ]` | Toast de «Deshacer borrado» inmediato al enviar un archivo privado a la papelera de 7 días (*H3*) | Permitir restaurar el archivo borrado en 1 clic desde la misma notificación sin navegar hasta la subsección de papelera. | P1 | Bajo |
| 533 | `[ ]` | Resumen visual de columnas mapeadas vs. pendientes en el importador CSV (*H6 / H5*) | Mostrar barra «4 de 4 columnas obligatorias listas ✓» y resaltar en ámbar únicamente las columnas que requieren tu atención. | P1 | Bajo |
| 534 | `[ ]` | Explicación explícita del motivo cuando un botón de escritura/importación está deshabilitado (*H1 / H9*) | Evitar botones deshabilitados «mudos»: acompañar con texto breve («Deshabilitado en Modo seguro de solo lectura» o «Falta elegir el archivo CSV»). | P1 | Bajo |
| 535 | `[ ]` | Migas de pan (*breadcrumbs*) clicables en el árbol de archivos privados `files/` (*H6 Orientación*) | Navegar carpetas jerárquicas (`Todo › 2026 › comprobantes`) subiendo a cualquier nivel con un clic. | P1 | Bajo |

### 8. Red, Offline, Llavero y Privacidad (`Red`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 536 | `[ ]` | Diseño por capas (*layered consent*) en el diálogo de permisos al instalar una app (*H8 / Comprensión*) | Mostrar arriba un resumen ejecutivo con íconos semánticos («100% Local» o «Conecta con 1 dominio») y debajo el desglose técnico auditable. | P1 | Bajo |
| 537 | `[ ]` | Diferenciación visual inequívoca entre «Sin internet físico» y «Modo sin conexión elegido por vos» (*H1*) | Usar tono neutro + interruptor rápido «Volver a conectar» cuando el modo offline fue activado manualmente, reservando alertas ámbar para caídas involuntarias. | P1 | Bajo |
| 538 | `[ ]` | Indicador claro de frescura de datos («Actualizado hace 10 min · desde caché local») en respuestas cacheadas (*H1*) | Evitar que tomes decisiones sobre cotizaciones o catálogos viejos sin saber cuándo se consultaron por última vez. | P1 | Bajo |
| 539 | `[ ]` | Agrupación visual del flujo en tarjetas de `native.exchange` con origen, filtro y destino alineados (*Gestalt*) | Representar la dirección de lectura `App Origen ──Solo lectura──▶ App Destino` con alto contraste y acción «Pausar» accesible sin ambigüedad. | P1 | Bajo |
| 540 | `[ ]` | Guía en línea paso a paso cuando el llavero del sistema operativo está bloqueado o ausente (*H9*) | Explicar cómo habilitar `Secret Service` / llavero local según tu escritorio Linux/Windows/macOS sin tecnicismos innecesarios. | P1 | Bajo |

### 9. Rendimiento, Recuperación y Accesibilidad (`Estabilidad`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 541 | `[ ]` | Esqueletos estructurales (*skeleton placeholders*) con altura reservada (`CLS = 0`) en cargas > 150 ms (*Umbral de Doherty*) | Evitar tanto parpadeos en operaciones instantáneas (< 150 ms) como saltos bruscos de pantalla cuando una tabla o tablero tarda en renderizar. | P1 | Medio |
| 542 | `[ ]` | Estructura canónica de errores en 3 partes: *qué ocurrió + causa probable + acción directa* (*H9*) | Unificar todos los banners y toasts de error para que nunca muestren códigos sueltos sin un paso concreto de resolución. | P1 | Medio |
| 543 | `[ ]` | Garantía de foco nunca tapado por barras fijas (*WCAG 2.2 SC 2.4.11 Focus Not Obscured*) | Configurar `scroll-margin-top` / `scroll-margin-bottom` en todos los controles interactivos considerando topbar, `header_actions` fijos y barra de estado inferior. | P1 | Bajo |
| 544 | `[ ]` | Preservar siempre los datos cargados en pantalla si una acción Python falla o vence por timeout (*H3 / H9*) | Asegurar que ningún error de red, SQLite o cancelación vacíe el formulario activo ni cierre el borrador del usuario. | P1 | Bajo |
| 545 | `[ ]` | Verbalización por etapas durante el primer arranque de Pyodide («1/3 Cargando motor · 2/3 Paquetes · 3/3 Iniciando app») (*H1*) | Reducir la incertidumbre percibida en arranques en frío reemplazando esperas genéricas por etapas comprensibles. | P1 | Bajo |

### 10. DX, CLI, SDK Python y Ecosistema (`DX`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 546 | `[ ]` | Reglas de linting heurístico UI/UX en `paltaforma check --strict` (*Consistencia de ecosistema*) | Advertir si un formulario supera 10 campos sin `x-section`/`stepper`, si hay múltiples CTAs ambiguos, o si faltan estados vacíos y textos de ayuda en campos con `pattern`. | P1 | Medio |
| 547 | `[ ]` | Guía de diseño de interfaces declarativas (`docs/UI-UX-GUIDELINES.md`) con patrones y antipatrones | Documentar para autores de Paltapps cómo redactar microcopia rioplatense, estructurar formularios, elegir gráficos adecuados y diseñar flujos accesibles. | P1 | Bajo |
| 548 | `[ ]` | Vista previa estática instantánea de esquemas UI en terminal/HTML (`paltaforma preview-schema --ux-audit`) | Mostrar mapa visual de jerarquía, conteo de controles por vista y tiempo estimado de completado de formularios. | P1 | Medio |
| 549 | `[ ]` | Plantillas de inicio en `paltaforma new` con estados vacíos accionables y validación amigable de fábrica | Hacer que todo módulo nuevo nazca aplicando buenas prácticas de diseño centrado en las personas desde el primer `main.py`. | P1 | Bajo |
| 550 | `[ ]` | Puntaje específico de Usabilidad y Ergonomía Cognitiva dentro de `paltaforma audit-module` | Evaluar densidad de vistas, legibilidad de etiquetas, cobertura de `undo_action` y claridad de mensajes en el reporte de auditoría. | P1 | Medio |

---

## Fase 12 — Microinteracciones accesibles, diseño adaptativo y WCAG 2.2 AA/AAA (551–600) — **0 / 50** (Prioridad: P2 Media-Alta)

> [!TIP]
> Esta fase profundiza en los criterios nuevos de **WCAG 2.2** (`2.5.7 Dragging Movements`, `2.5.8 Target Size`, `3.3.7 Redundant Entry`, `3.3.8 Accessible Authentication`), **continuidad espacial** respetuosa de `prefers-reduced-motion`, **sistemas de diseño basados en tokens** (grilla `4/8 px` y contraste perceptual) y adaptabilidad fluida en pantallas chicas o escaladas al `150%–200%`.

### 1. Shell, Lanzador y Navegación (`Shell`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 551 | `[ ]` | Alternativas de un solo clic para reordenar tarjetas favoritas sin arrastrar (*WCAG 2.2 SC 2.5.7*) | Mostrar botones discretos «Mover antes / Mover después» al enfocar con teclado o menú contextual, complementando el *Drag & Drop*. | P2 | Bajo |
| 552 | `[ ]` | Áreas táctiles/clicables mínimas garantizadas (`≥ 36×36 px` compacto / `≥ 44×44 px` cómodo) (*Ley de Fitts / WCAG 2.2 SC 2.5.8*) | Auditar y normalizar botones de cierre, chips de filtro, paginación y acciones de fila con separación segura mínima de `8 px` frente a acciones destructivas. | P2 | Medio |
| 553 | `[ ]` | Continuidad espacial sutil (`140 ms`) entre tarjeta del lanzador y vista de aplicación (*Motion con propósito*) | Orientar visualmente la transición lanzador ↔ app activa y desactivarla al 100% cuando el sistema o el usuario activan `prefers-reduced-motion`. | P2 | Bajo |
| 554 | `[ ]` | Reflujo fluido sin barras horizontales hasta ventanas de `640 px` o zoom del `200%` (*WCAG 1.4.10 Reflow*) | Garantizar que barras superiores, modales y paneles divididos colapsen a una sola columna legible en pantallas divididas a mitad de monitor. | P2 | Medio |
| 555 | `[ ]` | Grilla espacial estricta de `4 / 8 px` y escala tipográfica modular documentada en tokens CSS (*Ritmo visual*) | Unificar márgenes, rellenos internos y radios de borde en todo `styles.css` para lograr armonía visual entre el shell y los controles declarativos. | P2 | Medio |

### 2. Paleta `Ctrl+K`, Atajos y Bandeja (`Atajos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 556 | `[ ]` | Resaltado tipográfico de los caracteres exactos que coincidieron en la búsqueda difusa de `Ctrl+K` (*Feedback perceptual*) | Permitir entender de un vistazo por qué apareció cada resultado al escribir abreviaturas como `gast` o `resp`. | P2 | Bajo |
| 557 | `[ ]` | Modo «Acciones de la vista actual» priorizado con `Ctrl+.` (*Menú de acciones contextuales*) | Abrir la paleta filtrada exclusivamente a las acciones de la pestaña, fila o formulario donde tenés el foco. | P2 | Medio |
| 558 | `[ ]` | Retroalimentación háptica/visual inmediata al disparar un atajo global (`Ctrl+R`, `Alt+1..9`) (*H1 Visibilidad*) | Iluminar brevemente (`120 ms`) la pestaña o botón accionado por teclado para confirmar qué comando se ejecutó. | P2 | Bajo |
| 559 | `[ ]` | Agrupar comandos destructivos al final de `Ctrl+K` con confirmación inline sin cambio brusco de modal (*H5*) | Pedir `Enter de nuevo para confirmar` dentro del propio ítem destructivo evitando clics o `Enter` accidentales por memoria muscular. | P2 | Bajo |
| 560 | `[ ]` | Sincronización inmediata de etiquetas de idioma (`i18n`) en el menú nativo del System Tray | Reflejar cambios entre `es-AR`, `es-ES`, `en` y `pt-BR` también en las entradas de la bandeja del sistema sin reiniciar el host. | P2 | Bajo |

### 3. Controles, Formularios y Tablas (`Controles`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 561 | `[ ]` | Eliminación de entrada redundante entre pasos de `stepper` y formularios encadenados (*WCAG 2.2 SC 3.3.7*) | Permitir reutilizar o prellenar automáticamente datos ya ingresados en pasos previos del mismo flujo sin obligar a tipearlos dos veces. | P2 | Medio |
| 562 | `[ ]` | Menú de desborde accesible (`⋯`) cuando una fila de `data_table` declara más de 2 acciones (*Ley de Hick / H8*) | Mantener limpia la tabla mostrando la acción primaria visible y agrupando acciones secundarias/destructivas en un menú navegable con flechas. | P2 | Medio |
| 563 | `[ ]` | Redimensionado de columnas en `data_table` accesible tanto con mouse como con teclado (`Alt+←/→`) (*WCAG 2.2 SC 2.5.7*) | Ajustar el ancho de columnas con textos largos y recordar la preferencia por vista sin depender exclusivamente de arrastrar bordes finos. | P2 | Medio |
| 564 | `[ ]` | Alineación tabular numérica (`font-variant-numeric: tabular-nums`) garantizada en monedas, KPIs y duraciones | Asegurar que unidades, decimales y signos queden verticalmente alineados al comparar importes en columnas, tarjetas y repetidores. | P2 | Bajo |
| 565 | `[ ]` | Botones paso a paso (`−` / `+`) amplios en controles numéricos y de duración además de edición directa (*Ley de Fitts*) | Facilitar ajustes finos de cantidades o minutos con un solo clic sin exigir seleccionar dígitos pequeños. | P2 | Bajo |

### 4. Markdown, Redacción y Visualización (`Visualización`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 566 | `[ ]` | Botones equivalentes de un clic para ajustar la proporción del divisor en `markdown-editor` (`30/70`, `50/50`, `70/30`) (*WCAG 2.2 SC 2.5.7*) | Permitir redimensionar paneles divididos sin arrastrar la barra divisoria con precisión fina del puntero. | P2 | Bajo |
| 567 | `[ ]` | Navegación completa por teclado (`←` / `→`) entre puntos de datos de un gráfico SVG con anuncio `aria-live` (*Accesibilidad de datos*) | Permitir recorrer barras, puntos de línea o etapas de embudo con el teclado leyendo etiqueta, valor y variación sin abrir la tabla auxiliar. | P2 | Medio |
| 568 | `[ ]` | Resaltado cruzado (*cross-highlighting*) entre leyenda y serie activa en gráficos multiserie (*Gestalt*) | Atenuar temporalmente las demás series al pasar el mouse o enfocar un ítem de la leyenda para distinguir tendencias superpuestas. | P2 | Bajo |
| 569 | `[ ]` | Controles de tamaño de fuente y alto contraste propios dentro del modo presentación de diapositivas Markdown | Adaptar la legibilidad al proyectar informes en salas iluminadas o televisores lejanos con teclas `+` / `-` y `C`. | P2 | Bajo |
| 570 | `[ ]` | Indicador discreto de posición de lectura (barra superior de progreso `%`) en vistas `markdown` extensas (*H1*) | Orientar cuánto falta por leer en manuales, actas o dictámenes de varias pantallas de extensión. | P2 | Bajo |

### 5. Perfiles, SQLite y Respaldos `.appbackup` (`Datos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 571 | `[ ]` | Pegado sin restricciones y botón «Copiar frase generada» en campos de clave `.appbackup` (*WCAG 2.2 SC 3.3.8*) | Asegurar compatibilidad total con gestores de contraseñas sin bloquear `paste` ni exigir pruebas cognitivas de transcripción manual. | P2 | Bajo |
| 572 | `[ ]` | Línea de tiempo visual de puntos de restauración y respaldos del perfil en «Mis datos» (*H6 Reconocimiento*) | Visualizar cronológicamente migraciones, auto-respaldos GFS y respaldos manuales con etiquetas claras de tamaño y estado. | P2 | Medio |
| 573 | `[ ]` | Vista previa de las primeras 5 filas al explorar tablas en el asistente de respaldo selectivo (*H6*) | Ayudar a reconocer qué contiene cada tabla SQLite antes de decidir incluirla o excluirla de una restauración parcial. | P2 | Medio |
| 574 | `[ ]` | Tarjetas de resumen ejecutivo con semáforo visual al tope de «Mis datos» (Respaldo · Espacio · Integridad) (*Escaneo rápido*) | Responder en menos de 2 segundos las 3 preguntas principales del usuario antes de mostrar tablas y controles detallados. | P2 | Bajo |
| 575 | `[ ]` | Confirmación adaptativa proporcional al riesgo (*friction by risk level*) en operaciones de datos (*H5*) | Cero confirmación molesta en acciones reversibles, confirmación de 1 clic en cambios moderados y confirmación escrita solo en borrado irreversible. | P2 | Bajo |

### 6. Typst, Plantillas, Vista Previa e Impresión (`Typst`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 576 | `[ ]` | Panorámica (*pan*) cómoda con arrastrar o flechas cuando el zoom de Vista Previa supera `125%` | Inspeccionar detalles finos de tipografía, códigos QR y tablas densas sin barras de desplazamiento incómodas. | P2 | Bajo |
| 577 | `[ ]` | Botones claros de posición del logo (Izquierda / Centro / Derecha) sincronizados con el estudio visual (*WCAG 2.2 SC 2.5.7*) | Garantizar que todo ajuste espacial del membrete pueda hacerse tanto arrastrando como con botones segmentados accesibles. | P2 | Bajo |
| 578 | `[ ]` | Verificador automático de contraste legible al elegir color de acento personalizado para membretes PDF (*Legibilidad impresa*) | Avisar si el color elegido para encabezados o tablas tiene bajo contraste sobre papel blanco o al imprimirse en escala de grises. | P2 | Bajo |
| 579 | `[ ]` | Carrusel/grilla visual de tarjetas en el catálogo de plantillas `@platform/*` con caso de uso recomendado (*H6*) | Mostrar descripción breve («Ideal para tickets 80 mm», «Informe ejecutivo con índice») para elegir la plantilla correcta sin prueba y error. | P2 | Bajo |
| 580 | `[ ]` | Recordatorio no intrusivo de «Modo escala de grises activo» en el botón final de exportar/imprimir PDF (*H5*) | Evitar exportar por accidente un documento oficial en blanco y negro cuando quedó tildada la casilla de una impresión anterior. | P2 | Bajo |

### 7. Archivos, Carpetas `folder_id` y Drag & Drop (`Archivos`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 581 | `[ ]` | Previsualización en vivo del resultado numérico al activar el conversor decimal `,` ↔ `.` en CSV (*H1 / H5*) | Mostrar una columna «Antes → Después» (`1.250,50 → 1250.50`) sobre 3 filas reales antes de confirmar la importación. | P2 | Bajo |
| 582 | `[ ]` | Botón «Pegar archivo/tabla del portapapeles» visible junto a toda zona de Drag & Drop (*WCAG 2.2 SC 2.5.7*) | Ofrecer siempre una vía directa de teclado/clic equivalente a arrastrar desde otra ventana. | P2 | Bajo |
| 583 | `[ ]` | Agrupación temporal («Hoy», «Esta semana», «Anteriores») en el historial de archivos exportados (*H6*) | Encontrar más rápido el último informe o CSV generado sin leer marcas de tiempo completas. | P2 | Bajo |
| 584 | `[ ]` | Indicador de progreso byte a byte con botón «Cancelar» al exportar ZIPs grandes de `files/` (*H1 / H3*) | Mantener respuesta visual fluida cuando el perfil acumula cientos de megabytes en adjuntos privados. | P2 | Medio |
| 585 | `[ ]` | Sugerencia automática de limpieza cuando la papelera privada `.trash/` supera el 20% de la cuota (*H8*) | Ofrecer vaciar selectivamente la papelera antes de que un guardado nuevo falle por falta de espacio privado. | P2 | Bajo |

### 8. Red, Offline, Llavero y Privacidad (`Red`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 586 | `[ ]` | Resumen visual de «Permisos sin uso reciente» en Ajustes de la aplicación (*Principio de mínimo privilegio UX*) | Señalar amablemente permisos otorgados hace semanas que la app nunca utilizó por si preferís revocarlos. | P2 | Medio |
| 587 | `[ ]` | Comparador visual tipo «Antes / Después» de permisos al actualizar un paquete `.palta` (*H6 / H5*) | Resaltar en verde permisos eliminados y en ámbar permisos nuevos con íconos claros en el diálogo de actualización. | P2 | Bajo |
| 588 | `[ ]` | Botón «Copiar diagnóstico saneado» en 1 clic cuando falla el asistente de proxy o conectividad (*H9*) | Facilitar compartir el detalle técnico libre de secretos con el área de soporte o sistemas de tu organización. | P2 | Bajo |
| 589 | `[ ]` | Indicador de cuenta regresiva discreto antes de que se active la cortina de bloqueo por inactividad (*H1*) | Avisar 15 segundos antes de bloquear la pantalla para que puedas cancelar con cualquier tecla si estabas leyendo un informe. | P2 | Bajo |
| 590 | `[ ]` | Tarjetas de suscripción a catálogos `registry.json` con estado de última verificación y clave pública abreviada legible | Distinguir claramente catálogos oficiales de catálogos internos verificados con insignia consistente y fecha relativa. | P2 | Bajo |

### 9. Rendimiento, Recuperación y Accesibilidad (`Estabilidad`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 591 | `[ ]` | Verificador integrado de contraste WCAG AA/AAA (`≥ 4.5:1` texto normal / `≥ 7:1` alto contraste) al importar `theme.json` | Rechazar o corregir automáticamente combinaciones de colores personalizadas que vuelvan ilegible la interfaz. | P2 | Medio |
| 592 | `[ ]` | Pila acotada de notificaciones toast (máximo 2 visibles + contador agrupado) con pausa automática al pasar el mouse o enfocar (*WCAG 2.2.1*) | Evitar que múltiples avisos tapen botones de trabajo o desaparezcan mientras estás intentando leerlos o pulsar «Deshacer». | P2 | Medio |
| 593 | `[ ]` | Modo de densidad «Amplia / Táctil» adicional a Compacta y Cómoda en Preferencias (*Ergonomía universal*) | Pensado para pantallas táctiles, notebooks 2-en-1 o personas con dificultades motrices finas (`botones ≥ 48 px`). | P2 | Medio |
| 594 | `[ ]` | Restauración exacta del campo enfocado y selección al volver de un diálogo modal o cambio temporal de ventana (*Continuidad de tarea*) | Retomar la carga exactamente donde estabas sin perder el cursor dentro de formularios extensos. | P2 | Bajo |
| 595 | `[ ]` | Anuncios de lector de pantalla concisos y libres de ruido decorativo (auditoría `aria-hidden` en todos los símbolos Unicode) | Evitar que lectores NVDA/Orca/VoiceOver deletreen flechas o separadores decorativos (`──▶`, `•`, `✓`) en tarjetas y botones. | P2 | Bajo |

### 10. DX, CLI, SDK Python y Ecosistema (`DX`)
| # | Estado | Mejora | Descripción práctica | Prioridad | Esfuerzo |
| --- | --- | --- | --- | --- | --- |
| 596 | `[ ]` | Catálogo interactivo de patrones UI/UX dentro de `examples/kitchen-sink` (estados vacíos, *forgiving inputs*, deshacer y divulgación progresiva) | Convertir *Kitchen Sink* en referencia viva tanto de controles técnicos como de buenas prácticas de diseño de interfaz. | P2 | Medio |
| 597 | `[ ]` | Verificación automática de regresión de accesibilidad y tamaño de objetivos (`target-size`) en Vitest | Testear programáticamente etiquetas asociadas, roles ARIA, `aria-hidden` decorativo y ausencia de botones sin nombre accesible. | P2 | Medio |
| 598 | `[ ]` | Validador de contraste perceptual y tokens CSS en `scripts/paltaforma-cli.py doctor` / tests de contrato | Asegurar que futuros temas del shell (`light`, `dark`, `sepia`, acentos) nunca caigan por debajo del umbral WCAG AA. | P2 | Bajo |
| 599 | `[ ]` | Ayudantes declarativos tipados en `host_sdk` / `cookbook.py` para respuestas con `undo_action` y errores accionables | Facilitar que los desarrolladores Python implementen «Deshacer» y mensajes de error en 3 partes en dos líneas de código. | P2 | Bajo |
| 600 | `[ ]` | Lista de verificación pre-publicación centrada en el usuario (*UX Release Checklist*) integrada en `paltaforma docs` | Generar junto al manual una autoevaluación breve de claridad verbal, flujo de primer uso, recuperación ante errores y accesibilidad por teclado. | P2 | Bajo |
