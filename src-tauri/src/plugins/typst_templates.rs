//! Plantillas Typst integradas (`@platform/*:1.0`) extraídas de `typst_pdf.rs`.

pub(crate) const TEMPLATE_TABLE_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  width: if is_ticket_80 { 80mm } else if is_ticket_58 { 58mm } else { auto },
  height: if is_ticket_80 or is_ticket_58 { auto } else { auto },
  flipped: is_landscape,
  margin: if is_ticket_80 { (x: 4mm, y: 6mm) } else if is_ticket_58 { (x: 3mm, y: 5mm) } else { (x: margin_x, y: margin_y) },
  header: render_page_header(),
  footer: render_page_footer(),
)

#if show_brand and (brand_org != "" or brand_logo != none) [
  #grid(
    columns: if brand_logo != none { (auto, 1fr) } else { (1fr,) },
    gutter: 8pt,
    align: horizon,
    ..if brand_logo != none { (image("/_assets/" + brand_logo, height: 11mm),) } else { () },
    [
      #if brand_org != "" [#text(size: 11pt, weight: "bold")[#brand_org]]
      #if brand_sub != "" [\ #text(size: 8.5pt, fill: luma(100))[#brand_sub]]
    ]
  )
  #line(length: 100%, stroke: 0.7pt + brand_accent)
  #v(3mm)
]

#let title_str = data.at("title", default: meta.title)
#text(size: 16pt, weight: "bold", fill: brand_accent)[#title_str]
#v(2mm)
#text(size: 8.5pt, fill: luma(100))[Fecha: #datetime.today().display("[year]-[month]-[day]")]
#v(4mm)

#let cols = data.at("columns", default: ())
#let rows = data.at("rows", default: ())
#let raw_align = data.at("align", default: ())
#let map_align(a) = if a == "right" { right } else if a == "center" { center } else { left }
#let aligns = if raw_align.len() == cols.len() { raw_align.map(map_align) } else { cols.map(_ => left) }

#if cols.len() > 0 {
  table(
    columns: cols.len(),
    align: aligns,
    stroke: (x: none, y: 0.5pt + luma(210)),
    inset: 6pt,
    table.header(
      ..cols.map(c => text(weight: "bold", fill: brand_accent)[#fmt_cell(c)])
    ),
    ..rows.flatten().map(c => fmt_cell(c))
  )
} else {
  [Sin datos para mostrar.]
}
#render_signature_block()
#render_qr_block()
"#;

pub(crate) const TEMPLATE_REPORT_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  flipped: is_landscape,
  margin: (x: margin_x, y: margin_y),
  header: render_page_header(),
  footer: render_page_footer(),
)

#if show_brand and (brand_org != "" or brand_logo != none) [
  #if brand_logo != none and brand_logo_align == "center" [
    #align(center)[
      #image("/_assets/" + brand_logo, height: brand_logo_height)
      #if brand_org != "" [\ #text(size: 11.5pt, weight: "bold")[#brand_org]]
      #if brand_sub != "" [\ #text(size: 8.5pt, fill: luma(100))[#brand_sub]]
    ]
  ] else if brand_logo != none and brand_logo_align == "right" [
    #grid(
      columns: (1fr, auto),
      gutter: 8pt,
      align: horizon,
      [
        #if brand_org != "" [#text(size: 11.5pt, weight: "bold")[#brand_org]]
        #if brand_sub != "" [\ #text(size: 8.5pt, fill: luma(100))[#brand_sub]]
      ],
      image("/_assets/" + brand_logo, height: brand_logo_height),
    )
  ] else [
    #grid(
      columns: if brand_logo != none { (auto, 1fr) } else { (1fr,) },
      gutter: 8pt,
      align: horizon,
      ..if brand_logo != none { (image("/_assets/" + brand_logo, height: brand_logo_height),) } else { () },
      [
        #if brand_org != "" [#text(size: 11.5pt, weight: "bold")[#brand_org]]
        #if brand_sub != "" [\ #text(size: 8.5pt, fill: luma(100))[#brand_sub]]
      ]
    )
  ]
  #line(length: 100%, stroke: 0.4pt + luma(200))
  #v(3mm)
]

#let title_str = data.at("title", default: meta.title)
#let include_cover = data.at("include_cover", default: false)
#let include_toc = data.at("include_toc", default: false)

#if include_cover [
  #v(28mm)
  #align(center)[
    #text(size: 24pt, weight: "bold")[#title_str]
    #if data.at("subtitle", default: none) != none [
      #v(4mm)
      #text(size: 13pt, fill: luma(90))[#data.subtitle]
    ]
    #v(10mm)
    #line(length: 45%, stroke: 0.8pt + luma(160))
    #v(6mm)
    #if brand_org != "" [#text(size: 11pt, weight: "semibold")[#brand_org] \ ]
    #text(size: 9.5pt, fill: luma(100))[Fecha: #datetime.today().display("[year]-[month]-[day]")]
  ]
  #pagebreak()
] else [
  #text(size: 18pt, weight: "bold")[#title_str]
  #if data.at("subtitle", default: none) != none [
    \ #text(size: 11pt, fill: luma(90))[#data.subtitle]
  ]
  #v(2mm)
  #text(size: 8.5pt, fill: luma(100))[Fecha: #datetime.today().display("[year]-[month]-[day]")]
  #v(5mm)
]

#if include_toc [
  #outline(title: [Índice de contenidos], indent: 1.2em)
  #v(5mm)
  #line(length: 100%, stroke: 0.4pt + luma(210))
  #v(4mm)
]

#let kpis = data.at("kpis", default: ())
#if kpis.len() > 0 {
  grid(
    columns: calc.min(kpis.len(), 4),
    gutter: 8pt,
    ..kpis.map(k => rect(
      width: 100%,
      inset: 8pt,
      radius: 4pt,
      stroke: 0.6pt + luma(200),
      [
        #text(size: 8pt, fill: luma(100))[#fmt_cell(k.at("label", default: ""))] \
        #text(size: 13pt, weight: "bold")[#fmt_cell(k.at("value", default: ""))]
      ]
    ))
  )
  v(5mm)
}

#for sec in data.at("sections", default: ()) {
  if sec.at("heading", default: none) != none {
    heading(level: 2)[#fmt_cell(sec.heading)]
  }
  if sec.at("body", default: none) != none {
    par[#fmt_cell(sec.body)]
  }
  let tbl = sec.at("table", default: none)
  if tbl != none {
    let cols = tbl.at("columns", default: ())
    let rows = tbl.at("rows", default: ())
    if cols.len() > 0 {
      table(
        columns: cols.len(),
        stroke: (x: none, y: 0.5pt + luma(210)),
        inset: 6pt,
        table.header(..cols.map(c => text(weight: "bold")[#fmt_cell(c)])),
        ..rows.flatten().map(c => fmt_cell(c))
      )
    }
  }
  v(3mm)
}
#render_signature_block()
#render_qr_block()
"#;

pub(crate) const TEMPLATE_RECEIPT_1_0: &str = r#"
#set page(
  width: if is_ticket_80 { 80mm } else if is_ticket_58 { 58mm } else { 148mm },
  height: if is_ticket_80 or is_ticket_58 { auto } else { 210mm },
  margin: if is_ticket_58 { (x: 3mm, y: 5mm) } else if is_ticket_80 { (x: 4mm, y: 6mm) } else { (x: 12mm, y: 12mm) },
)
#set text(size: if is_ticket_58 { 7.5pt } else if is_ticket_80 { 8.5pt } else { 9.5pt })

#let issuer = data.at("issuer", default: if show_brand and brand_org != "" { brand_org } else { meta.title })
#align(center)[
  #if show_brand and brand_logo != none [
    #image("/_assets/" + brand_logo, height: 10mm)
    #v(1.5mm)
  ]
  #text(weight: "bold", size: 11pt)[#fmt_cell(issuer)]
  #if data.at("issuer_sub", default: brand_sub) != "" [\ #text(size: 8pt, fill: luma(90))[#fmt_cell(data.at("issuer_sub", default: brand_sub))]]
]
#v(2mm)
#line(length: 100%, stroke: (dash: "dashed", thickness: 0.5pt))
#v(1.5mm)

#if data.at("receipt_number", default: none) != none [
  *Comprobante:* #fmt_cell(data.receipt_number) \
]
*Fecha:* #data.at("date", default: datetime.today().display("[year]-[month]-[day]")) \
#if data.at("customer", default: none) != none [
  *Cliente:* #fmt_cell(data.customer) \
]
#v(2mm)

#let items = data.at("items", default: ())
#if items.len() > 0 {
  table(
    columns: (1fr, auto, auto),
    align: (left, right, right),
    stroke: (x: none, y: 0.4pt + luma(210)),
    inset: 3pt,
    table.header(
      text(weight: "bold")[Detalle],
      text(weight: "bold")[Cant.],
      text(weight: "bold")[Importe],
    ),
    ..items.map(it => (
      fmt_cell(it.at("description", default: "")),
      fmt_cell(it.at("qty", default: 1)),
      fmt_cell(it.at("amount", default: "")),
    )).flatten()
  )
}

#v(2mm)
#line(length: 100%, stroke: 0.6pt)
#v(1.5mm)
#if data.at("subtotal", default: none) != none [
  Subtotal #h(1fr) #fmt_cell(data.subtotal) \
]
#if data.at("tax", default: none) != none [
  Impuestos #h(1fr) #fmt_cell(data.tax) \
]
#text(weight: "bold", size: 10.5pt)[
  TOTAL #h(1fr) #fmt_cell(data.at("total", default: "-"))
]
#v(3mm)
#let notes = data.at("footer", default: if show_brand and brand_footer != "" { brand_footer } else { "Documento no válido como factura." })
#align(center)[#text(size: 7.5pt, fill: luma(100))[#fmt_cell(notes)]]
#render_signature_block()
#render_qr_block()
"#;

pub(crate) const TEMPLATE_LETTER_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  flipped: is_landscape,
  margin: (x: 24mm, y: 24mm),
  header: render_page_header(),
  footer: render_page_footer(),
)
#set par(justify: true)

#if show_brand and (brand_org != "" or brand_logo != none) [
  #grid(
    columns: if brand_logo != none { (auto, 1fr) } else { (1fr,) },
    gutter: 10pt,
    align: horizon,
    ..if brand_logo != none { (image("/_assets/" + brand_logo, height: 12mm),) } else { () },
    [
      #if brand_org != "" [#text(size: 12pt, weight: "bold")[#brand_org]]
      #if brand_sub != "" [\ #text(size: 9pt, fill: luma(100))[#brand_sub]]
    ]
  )
  #line(length: 100%, stroke: 0.5pt + luma(200))
  #v(5mm)
]

#align(right)[
  #data.at("place_and_date", default: datetime.today().display("[year]-[month]-[day]"))
]
#v(5mm)

#if data.at("recipient", default: none) != none [
  *Para:* #fmt_cell(data.recipient) \
]
#if data.at("subject", default: none) != none [
  *Asunto:* #fmt_cell(data.subject) \
]
#v(4mm)

#if data.at("greeting", default: none) != none [
  #fmt_cell(data.greeting)
  #v(3mm)
]

#for p in data.at("paragraphs", default: ()) [
  #par[#fmt_cell(p)]
  #v(2.5mm)
]

#if data.at("body", default: none) != none [
  #par[#fmt_cell(data.body)]
  #v(3mm)
]

#if data.at("closing", default: none) != none [
  #v(4mm)
  #fmt_cell(data.closing)
]
#if data.at("signature", default: none) != none [
  #v(10mm)
  *#fmt_cell(data.signature)*
]
#render_signature_block()
#render_qr_block()
"#;

/// Fase 3 #126: Built-in professional invoice / quote template with subtotals & IVA
pub(crate) const TEMPLATE_INVOICE_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  flipped: is_landscape,
  margin: (x: margin_x, y: margin_y),
  footer: context [
    #set text(size: 8pt, fill: luma(110))
    #if show_brand and brand_footer != "" [#brand_footer] else [#meta.title]
    #if show_page_numbers [#h(1fr) Página #counter(page).display("1 de 1", both: true)]
  ],
)
#set text(size: 9.5pt)

#let issuer = data.at("issuer", default: if show_brand and brand_org != "" { brand_org } else { meta.title })
#grid(
  columns: (1fr, auto),
  align: top,
  [
    #if show_brand and brand_logo != none [#image("/_assets/" + brand_logo, height: 12mm) #v(2mm)]
    #text(size: 14pt, weight: "bold")[#fmt_cell(issuer)]
    #if data.at("issuer_sub", default: brand_sub) != "" [\ #text(size: 8.5pt, fill: luma(95))[#fmt_cell(data.at("issuer_sub", default: brand_sub))]]
    #if data.at("issuer_tax_id", default: none) != none [\ CUIT: #fmt_cell(data.issuer_tax_id)]
  ],
  align(right)[
    #rect(inset: 8pt, radius: 4pt, stroke: 0.7pt + luma(160))[
      #text(size: 12pt, weight: "bold")[#fmt_cell(data.at("doc_type", default: "PRESUPUESTO"))] \
      *N.º:* #fmt_cell(data.at("invoice_number", default: "0001-00000001")) \
      *Fecha:* #fmt_cell(data.at("date", default: datetime.today().display("[year]-[month]-[day]")))
    ]
  ]
)
#v(4mm)
#line(length: 100%, stroke: 0.5pt + luma(190))
#v(3mm)

#if data.at("customer", default: none) != none [
  *Cliente:* #fmt_cell(data.customer)
  #if data.at("customer_tax_id", default: none) != none [ · *CUIT/DNI:* #fmt_cell(data.customer_tax_id)]
  #if data.at("customer_address", default: none) != none [\ *Domicilio:* #fmt_cell(data.customer_address)]
  #v(4mm)
]

#let items = data.at("items", default: ())
#if items.len() > 0 {
  table(
    columns: (1fr, auto, auto, auto),
    align: (left, right, right, right),
    stroke: (x: none, y: 0.5pt + luma(210)),
    inset: 6pt,
    table.header(
      text(weight: "bold")[Descripción],
      text(weight: "bold")[Cant.],
      text(weight: "bold")[Precio unit.],
      text(weight: "bold")[Subtotal],
    ),
    ..items.map(it => (
      fmt_cell(it.at("description", default: "")),
      fmt_cell(it.at("qty", default: 1)),
      fmt_cell(it.at("unit_price", default: "")),
      fmt_cell(it.at("subtotal", default: it.at("amount", default: ""))),
    )).flatten()
  )
}

#v(5mm)
#align(right)[
  #rect(width: 68mm, inset: 8pt, radius: 4pt, stroke: 0.5pt + luma(200))[
    #if data.at("subtotal", default: none) != none [Subtotal #h(1fr) #fmt_cell(data.subtotal) \ ]
    #if data.at("iva_label", default: none) != none or data.at("iva", default: none) != none [
      #fmt_cell(data.at("iva_label", default: "IVA (21%)")) #h(1fr) #fmt_cell(data.at("iva", default: "-")) \
    ]
    #line(length: 100%, stroke: 0.5pt + luma(160))
    #v(1.5mm)
    #text(size: 11.5pt, weight: "bold")[TOTAL #h(1fr) #fmt_cell(data.at("total", default: "-"))]
  ]
]
#if data.at("notes", default: none) != none [
  #v(6mm)
  #text(size: 8.5pt, fill: luma(90))[#fmt_cell(data.notes)]
]
#render_signature_block()
#render_qr_block()
"#;

/// Fase 3 #127: Built-in adhesive label grid template (e.g. 3×8, 2×5)
pub(crate) const TEMPLATE_LABELS_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  flipped: is_landscape,
  margin: (x: 8mm, y: 10mm),
)
#set text(size: 8.5pt)

#let cols = calc.max(1, calc.min(6, int(data.at("columns", default: 3))))
#let labels = data.at("labels", default: ())

#if labels.len() > 0 {
  grid(
    columns: range(cols).map(_ => 1fr),
    gutter: 4mm,
    ..labels.map(item => rect(
      width: 100%,
      inset: 6pt,
      radius: 3pt,
      stroke: 0.4pt + luma(195),
      [
        #text(weight: "bold", size: 9.5pt)[#fmt_cell(item.at("title", default: ""))]
        #if item.at("subtitle", default: none) != none [\ #text(size: 8pt, fill: luma(85))[#fmt_cell(item.subtitle)]]
        #if item.at("code", default: none) != none [\ #text(size: 8pt)[#fmt_cell(item.code)]]
        #if item.at("price", default: none) != none [\ #align(right)[#text(weight: "bold", size: 10pt)[#fmt_cell(item.price)]]]
      ]
    ))
  )
} else {
  [Sin etiquetas para imprimir.]
}
"#;

/// Fase 6 #278: Built-in landscape certificate / diploma / constancia template
pub(crate) const TEMPLATE_CERTIFICATE_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  flipped: true,
  margin: (x: 16mm, y: 14mm),
  header: none,
  footer: none,
)
#set text(size: 11pt)

#rect(
  width: 100%,
  height: 100%,
  inset: 12mm,
  radius: 6pt,
  stroke: 2pt + brand_accent,
  [
    #align(center)[
      #if show_brand and brand_logo != none [#image("/_assets/" + brand_logo, height: 14mm) #v(3mm)]
      #if data.at("institution", default: brand_org) != "" [
        #text(size: 11pt, weight: "bold", fill: luma(85))[#fmt_cell(data.at("institution", default: brand_org))]
        #v(3mm)
      ]
      #text(size: 24pt, weight: "bold", fill: brand_accent)[#fmt_cell(data.at("heading", default: "CERTIFICADO"))]
      #v(2mm)
      #line(length: 45%, stroke: 1pt + brand_accent)
      #v(6mm)
      #text(size: 11pt, fill: luma(80))[#fmt_cell(data.at("lead_in", default: "Se deja constancia de que"))]
      #v(3mm)
      #text(size: 20pt, weight: "bold")[#fmt_cell(data.at("recipient", default: "Titular"))]
      #v(5mm)
      #block(width: 82%)[
        #text(size: 11.5pt)[#fmt_cell(data.at("body", default: ""))]
      ]
      #if data.at("details", default: none) != none [
        #v(4mm)
        #text(size: 9.5pt, fill: luma(90))[#fmt_cell(data.details)]
      ]
    ]
    #v(1fr)
    #grid(
      columns: (1fr, 1fr),
      align: (left + bottom, right + bottom),
      [
        #text(size: 9.5pt, fill: luma(80))[
          #fmt_cell(data.at("place_date", default: datetime.today().display("[day]/[month]/[year]")))
        ]
        #if data.at("code", default: none) != none [\ #text(size: 8pt, fill: luma(110))[Código: #fmt_cell(data.code)]]
      ],
      [
        #align(right)[
          #render_signature_block()
          #if data.at("signer_name", default: none) != none [
            #v(1mm)
            #line(length: 55mm, stroke: 0.6pt + luma(140))
            #text(size: 9.5pt, weight: "bold")[#fmt_cell(data.signer_name)]
            #if data.at("signer_role", default: none) != none [\ #text(size: 8.5pt, fill: luma(95))[#fmt_cell(data.signer_role)]]
          ]
        ]
      ]
    )
    #render_qr_block()
  ]
)
"#;

/// Fase 6 #279: Built-in printable monthly calendar / agenda template
pub(crate) const TEMPLATE_CALENDAR_1_0: &str = r#"
#let month_title = data.at("month_name", default: meta.title)
#let year_val = data.at("year", default: 2026)
#let first_wd = calc.max(0, calc.min(6, int(data.at("first_weekday", default: 0))))
#let days_total = calc.max(28, calc.min(31, int(data.at("days_in_month", default: 30))))
#let events = data.at("events", default: ())

#align(center)[
  #text(size: 15pt, weight: "bold", fill: brand_accent)[#fmt_cell(month_title) #fmt_cell(year_val)]
  #if data.at("subtitle", default: none) != none [\ #text(size: 9.5pt, fill: luma(95))[#fmt_cell(data.subtitle)]]
]
#v(4mm)

#let headers = ("Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom")
#let total_cells = first_wd + days_total
#let padded_cells = int(calc.ceil(total_cells / 7.0) * 7)

#table(
  columns: (1fr, 1fr, 1fr, 1fr, 1fr, 1fr, 1fr),
  stroke: 0.5pt + luma(195),
  inset: 4pt,
  table.header(
    ..headers.map(h => align(center)[#text(weight: "bold", size: 8.5pt, fill: brand_accent)[#h]])
  ),
  ..range(padded_cells).map(idx => {
    let day = idx - first_wd + 1
    if day < 1 or day > days_total {
      block(height: 22mm, width: 100%)[]
    } else {
      let day_events = events.filter(ev => int(ev.at("day", default: -1)) == day)
      block(height: 22mm, width: 100%)[
        #text(weight: "bold", size: 8.5pt)[#str(day)]
        #for ev in day_events.slice(0, calc.min(day_events.len(), 3)) [
          \ #text(size: 7pt, fill: luma(55))[• #fmt_cell(ev.at("title", default: ""))]
        ]
      ]
    }
  })
)
#if data.at("notes", default: none) != none [
  #v(4mm)
  #text(size: 8.5pt, fill: luma(85))[#fmt_cell(data.notes)]
]
"#;

/// Fase 7 #329: Built-in visual product/price catalog grid grouped by category
pub(crate) const TEMPLATE_CATALOG_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  flipped: is_landscape,
  margin: (x: margin_x, y: margin_y),
  header: render_page_header(),
  footer: render_page_footer(),
)

#let title_str = data.at("title", default: meta.title)
#text(size: brand_font_size * brand_heading_scale * 1.25, weight: "bold", fill: brand_accent)[#title_str]
#if data.at("subtitle", default: none) != none [
  \ #text(size: brand_font_size * 0.95, fill: luma(95))[#fmt_cell(data.subtitle)]
]
#v(4mm)

#let cols = calc.max(1, calc.min(4, int(data.at("columns", default: 3))))
#let items = data.at("items", default: ())
#if items.len() > 0 {
  grid(
    columns: range(cols).map(_ => 1fr),
    gutter: 4mm,
    ..items.map(it => rect(
      width: 100%,
      inset: 8pt,
      radius: 4pt,
      stroke: 0.6pt + luma(200),
      [
        #if it.at("category", default: none) != none [
          #text(size: 7.5pt, weight: "bold", fill: brand_accent)[#fmt_cell(it.category)] \
        ]
        #text(weight: "bold")[#fmt_cell(it.at("name", default: it.at("title", default: "Producto")))]
        #if it.at("sku", default: none) != none [\ #text(size: 7.5pt, fill: luma(110))[Código: #fmt_cell(it.sku)]]
        #if it.at("description", default: none) != none [\ #text(size: 8.5pt, fill: luma(80))[#fmt_cell(it.description)]]
        #v(2mm)
        #align(right)[
          #text(size: brand_font_size * 1.15, weight: "bold", fill: brand_accent)[#fmt_cell(it.at("price", default: "-"))]
        ]
      ]
    ))
  )
} else {
  [Sin artículos en el catálogo.]
}
#render_signature_block()
#render_qr_block()
"#;

/// Fase 8 #377: Built-in formal institutional letter template (`@platform/letter-official:1.0`)
pub(crate) const TEMPLATE_LETTER_OFFICIAL_1_0: &str = r#"
#set page(
  paper: if is_ticket_80 or is_ticket_58 { "a4" } else { base_paper },
  margin: (top: 22mm, bottom: 20mm, x: 22mm),
  header: render_page_header(),
  footer: render_page_footer(),
)

#let inst_name = data.at("institution", default: if brand_org != "" { brand_org } else { "Institución / Estudio" })
#let inst_area = data.at("department", default: brand_sub)
#let doc_ref = data.at("reference", default: "")
#let doc_city_date = data.at("city_date", default: data.at("date", default: ""))
#let recipient_name = data.at("recipient", default: "")
#let recipient_role = data.at("recipient_role", default: "")
#let subject_line = data.at("subject", default: data.at("title", default: meta.title))

#grid(
  columns: (auto, 1fr),
  column-gutter: 8pt,
  align: horizon,
  [
    #if show_brand and brand_logo != none {
      image("/_assets/" + brand_logo, height: 14mm)
    }
  ],
  [
    #text(size: brand_font_size * 1.25, weight: "bold", fill: brand_accent)[#inst_name]
    #if inst_area != "" [\ #text(size: brand_font_size * 0.88, fill: luma(85))[#inst_area]]
  ]
)
#v(2mm)
#line(length: 100%, stroke: 1.2pt + brand_accent)
#v(4mm)

#grid(
  columns: (1fr, auto),
  [
    #if doc_ref != "" [*Ref. / Expte.:* #doc_ref]
  ],
  [
    #if doc_city_date != "" [#doc_city_date]
  ]
)
#v(5mm)

#if recipient_name != "" [
  *Sr./Sra. #recipient_name* \
  #if recipient_role != "" [#recipient_role \ ]
  S / D
  #v(5mm)
]

= #subject_line
#v(3mm)

#let paragraphs = data.at("paragraphs", default: ())
#if paragraphs.len() > 0 {
  for p in paragraphs [
    #fmt_cell(p)
    #v(2.5mm)
  ]
} else if data.at("body", default: none) != none [
  #fmt_cell(data.body)
]

#v(8mm)
#let closing = data.at("closing", default: "Sin otro particular, saludo a Ud. muy atentamente.")
#closing
#v(10mm)

#align(right)[
  #render_signature_block()
  #if data.at("sender", default: none) != none [
    *#fmt_cell(data.sender)* \
  ]
  #if data.at("sender_role", default: none) != none [
    #text(size: brand_font_size * 0.9, fill: luma(80))[#fmt_cell(data.sender_role)]
  ]
]
#render_qr_block()
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_templates_are_non_empty_and_expose_standard_page_and_blocks() {
        let all: &[(&str, &str)] = &[
            ("table", TEMPLATE_TABLE_1_0),
            ("report", TEMPLATE_REPORT_1_0),
            ("receipt", TEMPLATE_RECEIPT_1_0),
            ("letter", TEMPLATE_LETTER_1_0),
            ("invoice", TEMPLATE_INVOICE_1_0),
            ("labels", TEMPLATE_LABELS_1_0),
            ("certificate", TEMPLATE_CERTIFICATE_1_0),
            ("calendar", TEMPLATE_CALENDAR_1_0),
            ("catalog", TEMPLATE_CATALOG_1_0),
            ("letter-official", TEMPLATE_LETTER_OFFICIAL_1_0),
        ];

        for (name, tpl) in all {
            assert!(
                !tpl.trim().is_empty(),
                "template {name} should not be empty"
            );
            if *name == "calendar" {
                assert!(
                    tpl.contains("#table("),
                    "template calendar should render a calendar grid #table("
                );
            } else {
                assert!(
                    tpl.contains("#set page("),
                    "template {name} should configure #set page("
                );
            }
            assert!(
                tpl.contains("data.at("),
                "template {name} should read structured fields via data.at("
            );
        }

        // Key document templates support signature & QR helper blocks
        for (name, tpl) in [
            ("table", TEMPLATE_TABLE_1_0),
            ("report", TEMPLATE_REPORT_1_0),
            ("receipt", TEMPLATE_RECEIPT_1_0),
            ("invoice", TEMPLATE_INVOICE_1_0),
            ("catalog", TEMPLATE_CATALOG_1_0),
            ("letter-official", TEMPLATE_LETTER_OFFICIAL_1_0),
        ] {
            assert!(
                tpl.contains("#render_signature_block()") && tpl.contains("#render_qr_block()"),
                "template {name} should include signature and QR blocks"
            );
        }
    }
}
