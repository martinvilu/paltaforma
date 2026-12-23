// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  renderDeclarativeForm,
  renderSafeMarkdown,
  renderSortableTable,
  sanitizeLinkHref,
} from "../declarative";

describe("Declarative UI Security & Accessibility (TCB)", () => {
  it("blocks raw HTML and javascript:/data: URIs in markdown", () => {
    expect(sanitizeLinkHref("https://paltaforma.org/docs")).toBe("https://paltaforma.org/docs");
    expect(sanitizeLinkHref("mailto:hola@ejemplo.org")).toBe("mailto:hola@ejemplo.org");
    expect(sanitizeLinkHref("javascript:alert(1)")).toBeNull();
    expect(sanitizeLinkHref("data:text/html,<script>alert(1)</script>")).toBeNull();

    const md = [
      "# Título <img src=x onerror=alert(1)>",
      "Texto con <script>alert('xss')</script> y [malo](javascript:alert(1)) y [bueno](https://ejemplo.org).",
    ].join("\n\n");

    const container = document.createElement("div");
    container.appendChild(renderSafeMarkdown(document, md));

    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    const links = Array.from(container.querySelectorAll("a"));
    expect(links).toHaveLength(1);
    expect(links[0].href).toBe("https://ejemplo.org/");
    expect(container.textContent).toContain("<script>alert('xss')</script>");
    expect(container.textContent).toContain("malo");
  });

  it("auto-releases file_handle on clear, replace, and unmount", async () => {
    let seq = 0;
    const released: string[] = [];
    const fileHost = {
      pickOpen: vi.fn(async () => {
        seq += 1;
        return {
          file_handle: `fh_${seq}`,
          display_name: `extracto_${seq}.csv`,
          extension: ".csv",
          size_bytes: 2048,
          mime_guess: "text/csv",
        };
      }),
      release: vi.fn(async (h: string) => {
        released.push(h);
      }),
    };

    const { element, cleanup } = renderDeclarativeForm(
      document,
      {
        properties: {
          archivo: {
            title: "Archivo CSV",
            "x-ui": "file-picker",
            "x-accept": [".csv"],
          },
        },
      },
      "Leer",
      fileHost,
      async () => {}
    );

    const pickBtn = element.querySelector("#field_archivo") as HTMLButtonElement;
    pickBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(element.textContent).toContain("extracto_1.csv · 2.0 KB");

    // Picking a second file releases fh_1 automatically
    pickBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(released).toEqual(["fh_1"]);

    // Unmounting releases fh_2 automatically
    await cleanup();
    expect(released).toEqual(["fh_1", "fh_2"]);
  });

  it("sorts table by reordering existing <tr> nodes and updating aria-sort", () => {
    const wrap = renderSortableTable(
      document,
      "Gastos",
      ["Concepto", "Monto"],
      [
        ["Internet", 42.5],
        ["Café", 5.0],
        ["Alquiler", 500.0],
      ]
    );
    const table = wrap.querySelector("table")!;
    const tbody = table.querySelector("tbody")!;
    const originalRows = Array.from(tbody.rows);
    const montoBtn = table.querySelectorAll("th button")[1] as HTMLButtonElement;

    montoBtn.click();
    expect(montoBtn.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
    expect(Array.from(tbody.rows).map((r) => r.cells[0].textContent)).toEqual([
      "Café",
      "Internet",
      "Alquiler",
    ]);
    // Exact same DOM <tr> elements were moved (not reconstructed)
    expect(tbody.rows[0]).toBe(originalRows[1]);

    montoBtn.click();
    expect(montoBtn.closest("th")?.getAttribute("aria-sort")).toBe("descending");
    expect(Array.from(tbody.rows).map((r) => r.cells[0].textContent)).toEqual([
      "Alquiler",
      "Internet",
      "Café",
    ]);
  });
});
