// Plantilla comunitaria: Presupuesto Comercial
// Hereda tipografía y encabezado/pie de print_profile.json (sobrescribible con #set text / #set page).

#grid(
  columns: (1fr, auto),
  align: top,
  [
    #text(size: brand_font_size * brand_heading_scale * 1.25, weight: "bold", fill: brand_accent)[PRESUPUESTO]
    #if brand_org != "" [\ #text(weight: "bold")[#brand_org]]
    #if brand_sub != "" [\ #text(size: 8.5pt, fill: luma(95))[#brand_sub]]
  ],
  align(right)[
    *N.º:* #fmt_cell(data.at("quote_number", default: "P-0001")) \
    *Fecha:* #fmt_cell(data.at("date", default: datetime.today().display("[day]/[month]/[year]"))) \
    *Validez:* #fmt_cell(data.at("valid_days", default: "15 días"))
  ]
)
#v(4mm)
#line(length: 100%, stroke: 0.6pt + brand_accent)
#v(3mm)
*Destinatario:* #fmt_cell(data.at("customer", default: "Cliente"))
#v(4mm)

#let items = data.at("items", default: ())
#if items.len() > 0 {
  table(
    columns: (1fr, auto, auto, auto),
    align: (left, right, right, right),
    stroke: (x: none, y: 0.5pt + luma(205)),
    inset: 6pt,
    table.header(
      text(weight: "bold", fill: brand_accent)[Descripción],
      text(weight: "bold", fill: brand_accent)[Cant.],
      text(weight: "bold", fill: brand_accent)[Unitario],
      text(weight: "bold", fill: brand_accent)[Subtotal],
    ),
    ..items.map(it => (
      fmt_cell(it.at("description", default: "")),
      fmt_cell(it.at("qty", default: 1)),
      fmt_cell(it.at("unit_price", default: "")),
      fmt_cell(it.at("subtotal", default: "")),
    )).flatten()
  )
}
#v(4mm)
#align(right)[
  #text(size: brand_font_size * 1.2, weight: "bold", fill: brand_accent)[TOTAL ESTIMADO: #fmt_cell(data.at("total", default: "-"))]
]
#if data.at("notes", default: none) != none [
  #v(4mm)
  #text(size: 8.5pt, fill: luma(90))[#fmt_cell(data.notes)]
]
#render_signature_block()
#render_qr_block()
