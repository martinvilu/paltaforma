// Plantilla comunitaria: Ficha Técnica / Seguimiento de Caso
// Hereda tipografía y encabezado/pie de print_profile.json (sobrescribible con #set text / #set page).

#text(size: brand_font_size * brand_heading_scale * 1.2, weight: "bold", fill: brand_accent)[#fmt_cell(data.at("title", default: "Ficha de Seguimiento"))]
#v(3mm)
#let fields = data.at("fields", default: ())
#if fields.len() > 0 {
  table(
    columns: (32%, 68%),
    stroke: 0.5pt + luma(210),
    inset: 6pt,
    ..fields.map(f => (
      text(weight: "bold", fill: luma(60))[#fmt_cell(f.at("label", default: ""))],
      fmt_cell(f.at("value", default: "-")),
    )).flatten()
  )
}
#v(4mm)
#for sec in data.at("sections", default: ()) [
  #if sec.at("heading", default: none) != none [== #fmt_cell(sec.heading)]
  #if sec.at("body", default: none) != none [#par[#fmt_cell(sec.body)]]
]
#render_signature_block()
