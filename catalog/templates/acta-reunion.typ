// Plantilla comunitaria: Acta de Reunión
// Hereda tipografía y encabezado/pie de print_profile.json (sobrescribible con #set text / #set page).

#let title_str = data.at("title", default: "Acta de Reunión")
#text(size: brand_font_size * brand_heading_scale * 1.25, weight: "bold", fill: brand_accent)[#title_str]
#v(2mm)
#text(size: 9pt, fill: luma(90))[
  *Fecha:* #fmt_cell(data.at("date", default: datetime.today().display("[day]/[month]/[year]")))
  #if data.at("location", default: none) != none [ · *Lugar:* #fmt_cell(data.location)]
]
#v(4mm)

#let attendees = data.at("attendees", default: ())
#if attendees.len() > 0 [
  == Asistentes
  #for a in attendees [ - #fmt_cell(a) \ ]
  #v(3mm)
]

== Temas tratados
#for sec in data.at("sections", default: ()) [
  #if sec.at("heading", default: none) != none [=== #fmt_cell(sec.heading)]
  #if sec.at("body", default: none) != none [#par[#fmt_cell(sec.body)]]
]

#let actions = data.at("commitments", default: ())
#if actions.len() > 0 [
  #v(3mm)
  == Compromisos y próximos pasos
  #table(
    columns: (1fr, auto, auto),
    stroke: (x: none, y: 0.5pt + luma(200)),
    inset: 6pt,
    table.header(
      text(weight: "bold")[Tarea],
      text(weight: "bold")[Responsable],
      text(weight: "bold")[Vencimiento],
    ),
    ..actions.map(c => (
      fmt_cell(c.at("task", default: "")),
      fmt_cell(c.at("owner", default: "-")),
      fmt_cell(c.at("due", default: "-")),
    )).flatten()
  )
]
#render_signature_block()
