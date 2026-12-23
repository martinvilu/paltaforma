// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  clearAllFormDrafts,
  renderDeclarativeForm,
  renderSortableTable,
} from "../controls";

describe("Category 3 QoL: Forms (#21–#24) & Tables (#25–#30)", () => {
  it("validates inline in Rioplatense Spanish (#21), persists session drafts (#22), resets with confirmation (#23), and submits via Ctrl+Enter (#24)", async () => {
    clearAllFormDrafts();
    const submitted: Array<Record<string, unknown>> = [];
    const schema = {
      required: ["cliente", "correo", "monto"],
      properties: {
        cliente: { type: "string", title: "Cliente", minLength: 3, default: "" },
        correo: { type: "string", title: "Correo", format: "email", default: "" },
        monto: { type: "number", title: "Monto", minimum: 10, default: "" },
      },
    };
    const fileHost = { pickOpen: vi.fn(async () => null), release: vi.fn(async () => {}) };

    // Mount form 1
    const f1 = renderDeclarativeForm(
      document,
      schema,
      "Guardar",
      fileHost,
      async (p) => {
        submitted.push(p);
      },
      { draftKey: "app:default:form1" }
    );

    // #21 Submit empty -> blocks submission and renders inline Rioplatense errors + aria-invalid
    f1.element.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(submitted).toHaveLength(0);
    const errors = Array.from(f1.element.querySelectorAll(".field-error"))
      .filter((e) => !(e as HTMLElement).hidden)
      .map((e) => e.textContent);
    expect(errors).toContain("Este campo es obligatorio.");
    expect(f1.element.querySelector("#field_cliente")?.getAttribute("aria-invalid")).toBe("true");

    // Type partial draft and unmount/remount (#22)
    const cli = f1.element.querySelector("#field_cliente") as HTMLInputElement;
    cli.value = "Estudio Norte";
    cli.dispatchEvent(new Event("input", { bubbles: true }));

    const f2 = renderDeclarativeForm(
      document,
      schema,
      "Guardar",
      fileHost,
      async (p) => {
        submitted.push(p);
      },
      { draftKey: "app:default:form1" }
    );
    expect((f2.element.querySelector("#field_cliente") as HTMLInputElement).value).toBe(
      "Estudio Norte"
    );
    expect((f2.element.querySelector(".draft-banner") as HTMLElement).hidden).toBe(false);

    // #23 Reset button requires two-step confirmation
    const resetBtn = Array.from(f2.element.querySelectorAll("button")).find(
      (b) => b.textContent === "Limpiar formulario"
    )!;
    resetBtn.click();
    expect(resetBtn.textContent).toBe("¿Confirmar limpieza?");
    expect((f2.element.querySelector("#field_cliente") as HTMLInputElement).value).toBe(
      "Estudio Norte"
    );
    resetBtn.click();
    expect((f2.element.querySelector("#field_cliente") as HTMLInputElement).value).toBe("");

    // Fill valid values and submit via Ctrl+Enter (#24)
    const cli2 = f2.element.querySelector("#field_cliente") as HTMLInputElement;
    const mail2 = f2.element.querySelector("#field_correo") as HTMLInputElement;
    const monto2 = f2.element.querySelector("#field_monto") as HTMLInputElement;
    cli2.value = "Estudio Sur";
    mail2.value = "hola@estudio.ar";
    monto2.value = "1500";
    cli2.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));

    expect(submitted).toEqual([
      { cliente: "Estudio Sur", correo: "hola@estudio.ar", monto: 1500 },
    ]);
  });

  it("supports column picker (#25), clipboard copy (#26), es-AR formats (#27), row_actions (#28), filtered CSV export (#29), and detail drawer (#30)", async () => {
    const copied: string[] = [];
    const exported: Array<{ csv: string; name: string }> = [];
    const rowActs: Array<{ action: string; payload: any }> = [];

    const tbl = renderSortableTable(
      document,
      "Ventas",
      [
        { key: "id", label: "ID" },
        { key: "fecha", label: "Fecha", format: "date" },
        { key: "monto", label: "Monto", format: "currency", currency: "ARS" },
        { key: "tasa", label: "Tasa", format: "percent" },
      ],
      [
        ["V-1", "2026-12-23", 1250.5, 0.21],
        ["V-2", "2026-12-24", 500, 0.1],
      ],
      {
        storageKey: "test-ventas",
        rowActions: [{ label: "Editar", action: "editar_venta", id_column: 0, tone: "primary" }],
        onRowAction: (action, payload) => {
          rowActs.push({ action, payload });
        },
        onCopy: (text) => {
          copied.push(text);
        },
        onExportCsv: (csv, name) => {
          exported.push({ csv, name });
        },
      }
    );

    // #27 Formatted currency & percent cells retain raw numeric dataset.value and right alignment
    const firstRow = tbl.querySelectorAll<HTMLTableRowElement>("tbody tr")[0];
    expect(firstRow.cells[2].dataset.value).toBe("1250.5");
    expect(firstRow.cells[2].classList.contains("cell-num")).toBe(true);
    expect(firstRow.cells[3].textContent).toContain("%");

    // #25 Hide column 3 ("Tasa") via column picker
    const colChecks = tbl.querySelectorAll<HTMLInputElement>(".column-picker input[type='checkbox']");
    expect(colChecks).toHaveLength(4);
    colChecks[3].checked = false;
    colChecks[3].dispatchEvent(new Event("change"));
    expect(firstRow.cells[3].hidden).toBe(true);

    // #26 Copy row button copies visible columns as TSV
    const copyBtn = Array.from(firstRow.querySelectorAll("button")).find(
      (b) => b.textContent === "Copiar"
    )!;
    copyBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain("V-1");
    expect(copied[0].split("\t")).toHaveLength(3); // hidden col omitted

    // #28 Declarative row action fires with id and row map
    const editBtn = Array.from(firstRow.querySelectorAll("button")).find(
      (b) => b.textContent === "Editar"
    )!;
    editBtn.click();
    expect(rowActs).toHaveLength(1);
    expect(rowActs[0].action).toBe("editar_venta");
    expect(rowActs[0].payload.id).toBe("V-1");

    // #29 Filter to only V-2 and export visible CSV
    const filter = tbl.querySelector(".table-filter") as HTMLInputElement;
    filter.value = "V-2";
    filter.dispatchEvent(new Event("input"));
    const exportBtn = Array.from(tbl.querySelectorAll("button")).find(
      (b) => b.textContent === "Exportar CSV visible"
    )!;
    exportBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(exported).toHaveLength(1);
    expect(exported[0].csv).toContain("V-2");
    expect(exported[0].csv).not.toContain("V-1");
    expect(exported[0].csv).not.toContain("Tasa");

    // #30 Detail drawer displays ALL columns (including hidden "Tasa") without clearing filter
    const detailBtn = Array.from(tbl.querySelectorAll("tbody tr")[1].querySelectorAll("button")).find(
      (b) => b.textContent === "Detalle"
    )!;
    detailBtn.click();
    const drawer = tbl.querySelector(".detail-drawer") as HTMLElement;
    expect(drawer.hidden).toBe(false);
    expect(drawer.textContent).toContain("V-2");
    expect(drawer.textContent).toContain("Tasa");
    expect(filter.value).toBe("V-2");
  });
});
