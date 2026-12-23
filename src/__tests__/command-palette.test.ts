// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  bindCommandPalette,
  createPaletteUsageTracker,
  filterPaletteCommands,
  type PaletteCommand,
} from "../command-palette";

describe("Command Palette (Ctrl+K / Cmd+K — Phase 3 + QoL #11–#14)", () => {
  it("supports accent-insensitive fuzzy matching (#13), prefixes (#14), frequency (#11), and recents (#12)", () => {
    const cmds: PaletteCommand[] = [
      { id: "app:1", label: "Facturación y Comprobantes", category: "App", keywords: ["finanzas"], run: () => {} },
      { id: "prof:2", label: "Cambiar al perfil: Estudio", category: "Perfil", run: () => {} },
      { id: "view:3", label: "Ir a vista: Resúmenes", category: "Vista", run: () => {} },
      { id: "act:4", label: "Gestor de plantillas Typst", category: "Impresión", run: () => {} },
    ];

    // #13 Accent-insensitive search
    expect(filterPaletteCommands(cmds, "facturacion")[0].id).toBe("app:1");
    expect(filterPaletteCommands(cmds, "resumenes")[0].id).toBe("view:3");

    // #14 Prefix filters: @ profiles, # views, > actions
    expect(filterPaletteCommands(cmds, "@estudio").map((c) => c.id)).toEqual(["prof:2"]);
    expect(filterPaletteCommands(cmds, "#resumen").map((c) => c.id)).toEqual(["view:3"]);
    expect(filterPaletteCommands(cmds, ">typst").map((c) => c.id)).toEqual(["act:4"]);

    // #11 Frequency ranking & #12 Recent commands first when empty
    const tracker = createPaletteUsageTracker();
    tracker.record("act:4");
    tracker.record("act:4");
    tracker.record("prof:2");

    // Empty query puts most recent (prof:2) first, then act:4
    const emptyOrder = filterPaletteCommands(cmds, "", tracker).map((c) => c.id);
    expect(emptyOrder.slice(0, 2)).toEqual(["prof:2", "act:4"]);

    // With query matching both, higher frequency (act:4) ranks above prof:2
    const freqOrder = filterPaletteCommands(cmds, "a", tracker).map((c) => c.id);
    expect(freqOrder.indexOf("act:4")).toBeLessThan(freqOrder.indexOf("prof:2"));
  });

  it("navigates with ArrowDown/Enter and invokes selected command", () => {
    const dialog = document.createElement("dialog") as HTMLDialogElement;
    dialog.showModal = vi.fn(() => {
      dialog.setAttribute("open", "");
    });
    dialog.close = vi.fn(() => {
      dialog.removeAttribute("open");
    });
    const input = document.createElement("input");
    const list = document.createElement("ul");
    const runA = vi.fn();
    const runB = vi.fn();

    const palette = bindCommandPalette(document, dialog, input, list, () => [
      { id: "a", label: "Abrir A", category: "App", run: runA },
      { id: "b", label: "Abrir B", category: "App", run: runB },
    ]);

    palette.open();
    expect(list.querySelectorAll("li")).toHaveLength(2);

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

    expect(runA).not.toHaveBeenCalled();
    expect(runB).toHaveBeenCalledTimes(1);
    expect(dialog.close).toHaveBeenCalled();
  });
});
