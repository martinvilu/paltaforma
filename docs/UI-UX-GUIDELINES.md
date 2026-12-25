# Guía de Diseño UI/UX y Ergonomía Cognitiva para Paltapps (`Fase 11`)

Esta guía reúne los patrones, heurísticas y convenciones de diseño de interfaz declarativa que sigue `paltaforma` para que cualquier aplicación (`.palta`) resulte clara, predecible, accesible y cómoda de usar por personas no técnicas.

---

## 1. Principios rectores

1. **Visibilidad del estado (`Nielsen H1` + Umbral de Doherty):** toda operación que demore más de `150 ms` reserva altura sin saltos de diseño (`CLS = 0`) mediante esqueletos accesibles (`aria-busy="true"`), y los procesos por etapas verbalizan el avance (`1/3`, `2/3`, `3/3`).
2. **Lenguaje del mundo real en español argentino rioplatense (`H2`):** usá voseo consistente y cercano (*guardá*, *elegí*, *revisá*, *podés*) evitando jerga interna del motor (`IPC`, `handle`, `worker`, `EOF`, `constraint`).
3. **Control y libertad de la persona usuaria (`H3`):** priorizá acciones reversibles con `undo_action` («Deshacer») antes que confirmaciones modales repetitivas, y nunca borres datos tipeados en pantalla si una acción falla.
4. **Un único CTA primario por pantalla (`H4` + `#501`):** cada vista o diálogo destaca una sola acción principal (`.btn-primary`). Las acciones secundarias usan contorno neutro y las destructivas se separan visualmente.
5. **Reducción de carga de decisión (`Ley de Hick` + `H8`):** mantené hasta 6 pestañas principales visibles (el shell agrupa el excedente en `Más ▾`) y usá divulgación progresiva (`x-section`, `x-steps` o bloques colapsables) cuando una tarea supera 10 campos.

---

## 2. Microcopia rioplatense y errores en 3 partes (`#542`)

| Evitá (antipatrón) | Preferí (patrón `paltaforma`) |
| --- | --- |
| `Error: E_QUOTA_EXCEEDED` | `Se alcanzó el límite de espacio asignado — Causa: la base del perfil llegó al tope. Acción sugerida: abrí Ajustes → Mis datos y optimizá la base.` |
| `Selecciona un archivo válido` | `Elegí un archivo CSV o arrastralo hasta este recuadro` |
| `Campo inválido (regex)` | `Revisá el formato del CUIT (ej.: 20-12345678-9)` |
| `Aceptar` / `OK` en borrados | `Mover a la papelera` (acompañado de botón `Deshacer`) |

Todo mensaje de error dirigido a quien usa la app debe responder tres preguntas concretas:
1. **Qué ocurrió** (sin códigos crípticos sueltos).
2. **Cuál es la causa probable** en términos cotidianos.
3. **Qué acción directa** permite destrabarlo ahora mismo.

---

## 3. Diseño ergonómico de formularios (`#511–#514`, `#544`, `#546`)

- **Validación «premiar temprano, avisar tarde» (`#511`):** el shell no interrumpe con bordes rojos mientras la persona está escribiendo por primera vez en un campo. Valida al salir del control (`blur`), pero limpia el error en el mismo instante (`input`) en que el valor pasa a ser válido.
- **Entradas con formato tolerante (*forgiving inputs*, `#512`):** declará `"x-forgiving": "tax_id" | "date" | "currency" | "number"` (o `"x-format": "cuit"`) para aceptar valores pegados con espacios, símbolos de moneda o barras (`20 12345678 9`, `25/12/2026`, `$ 1.250,50`) y normalizarlos sin rechazar la carga.
- **Pista de formato siempre visible fuera del `placeholder` (`#513`):** usá `"x-format-hint"` o `"description"` para que el formato esperado no desaparezca apenas empezás a escribir:
  ```python
  "cuit": {
      "type": "string",
      "title": "CUIT del proveedor",
      "pattern": r"^\d{2}-\d{8}-\d{1}$",
      "x-format": "cuit",
      "x-format-hint": "Formato: 20-12345678-9 (podés pegarlo con o sin guiones)",
  }
  ```
- **Carga repetitiva eficiente (`#514`):** en formularios de carga diaria (comprobantes, asientos, inventario), habilitá `"x-save-and-new": True` en `input_schema` y marcá los campos de contexto con `"x-sticky": True` (ej. fecha o categoría) para habilitar el botón **«Guardar y cargar otro»**.
- **Agrupación cognitiva (`#546`):** si un formulario supera **10 campos**, dividilo con `"x-section"` o en pasos con `"x-steps"` (`stepper`). `paltaforma check --strict` advierte automáticamente cuando detecta formularios extensos sin agrupar o campos con `pattern` sin pista de formato.

---

## 4. Estados vacíos accionables y reversibilidad (`#502`, `#532`, `#549`)

- Nunca devuelvas una tabla o panel vacío con un simple `Sin datos`. Indicá por qué está vacío y cuál es el primer paso concreto:
  ```python
  return {
      "type": "table",
      "columns": ["Fecha", "Concepto", "Importe"],
      "rows": rows,
      "empty_message": "Todavía no registraste gastos este mes. Usá la pestaña «Nuevo gasto» o importá un CSV.",
  }
  ```
- Siempre que una acción modifique o borre un registro, devolvé `undo_action` y `undo_payload` en la notificación para habilitar el botón **«Deshacer»** en un clic:
  ```python
  return {
      "type": "notification",
      "level": "success",
      "message": f"Comprobante #{comp_id} archivado.",
      "undo_action": "restaurar_comprobante",
      "undo_payload": {"id": comp_id},
      "refresh_views": ["listado"],
  }
  ```

---

## 5. Visualización de datos y lectura cómoda (`#516–#520`)

- **Ancho de lectura óptimo (`#516`):** las vistas `markdown` limitan la prosa a `65–72` caracteres (`max-width: 70ch`) para evitar fatiga visual en monitores anchos, conservando scroll horizontal independiente en tablas anchas.
- **Jerarquía en tableros `dashboard` (`#520`):** marcá `primary: True` en 1 o 2 métricas principales (`cards`) para destacarlas arriba a la izquierda siguiendo el patrón natural de escaneo en F.
- **Etiquetas directas en gráficos (`#518`):** en gráficos de barras o dona con `≤ 8` categorías, el shell muestra los valores directamente junto a cada barra/sector para evitar cruces visuales con la leyenda (podés desactivarlo con `"show_values": False` si preferís un gráfico minimalista).
- **Título accesible obligatorio (`#300`):** todo bloque `chart`, `funnel`, `gauge` o `calendar_heatmap` debe incluir `"title"` descriptivo para lectores de pantalla.

---

## 6. Accesibilidad WCAG 2.2 y herramientas de verificación UX

- **Foco visible y nunca tapado (`WCAG 2.2 SC 2.4.11`, `#543`):** todos los controles interactivos respetan márgenes de desplazamiento (`scroll-margin-top` / `scroll-margin-bottom`) frente a barras fijas y barra de estado.
- **Ayuda contextual consistente (`WCAG 2.2 SC 3.2.6`, `#505`):** los diálogos del host incluyen el botón `?` en la cabecera; en campos complejos de tu módulo podés sumar `"x-help-markdown"` para desplegar ayuda breve en el lugar exacto.
- **Comandos de auditoría UX antes de publicar un `.palta`:**
  ```bash
  # 1. Linting estricto de manifiesto, seguridad AST, voseo y heurísticas UI/UX (#546)
  python3 scripts/paltaforma-cli.py check --strict mi-modulo/

  # 2. Mapa de jerarquía de vistas, conteo de controles y tiempo estimado de carga (#548)
  python3 scripts/paltaforma-cli.py preview-schema --ux-audit mi-modulo/

  # 3. Tablero integral 0–100 con puntaje de Usabilidad y Ergonomía Cognitiva (#550)
  python3 scripts/paltaforma-cli.py audit-module mi-modulo/
  ```
