// Plantilla comunitaria: Recibo de Honorarios Profesionales
// Hereda tipografía y encabezado/pie de print_profile.json.
// Para sobrescribir directamente en Typst, descomentá:
// #set text(font: "Linux Libertine", size: 10.5pt)
// #set page(header: align(right)[Mi encabezado propio])

#let title_str = data.at("title", default: "RECIBO DE HONORARIOS")
#align(center)[
  #text(size: brand_font_size * brand_heading_scale * 1.2, weight: "bold", fill: brand_accent)[#title_str]
  #if data.at("number", default: none) != none [\ #text(size: 9pt, fill: luma(90))[N.º #fmt_cell(data.number)]]
]
#v(4mm)
#rect(width: 100%, inset: 10pt, radius: 4pt, stroke: 0.7pt + brand_accent)[
  *Recibí de:* #fmt_cell(data.at("payer", default: "Cliente")) \
  *La suma de:* #fmt_cell(data.at("amount_text", default: data.at("total", default: "-"))) \
  *En concepto de:* #fmt_cell(data.at("concept", default: "Honorarios profesionales")) \
  *Fecha:* #fmt_cell(data.at("date", default: datetime.today().display("[day]/[month]/[year]")))
]
#v(4mm)
#let items = data.at("items", default: ())
#if items.len() > 0 {
  table(
    columns: (1fr, auto),
    align: (left, right),
    stroke: (x: none, y: 0.5pt + luma(200)),
    inset: 6pt,
    table.header(
      text(weight: "bold", fill: brand_accent)[Detalle],
      text(weight: "bold", fill: brand_accent)[Importe],
    ),
    ..items.map(it => (
      fmt_cell(it.at("description", default: "")),
      fmt_cell(it.at("amount", default: "")),
    )).flatten()
  )
}
#v(4mm)
#align(right)[
  #text(size: brand_font_size * 1.2, weight: "bold", fill: brand_accent)[TOTAL: #fmt_cell(data.at("total", default: "-"))]
]
#render_signature_block()
#render_qr_block()
