// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { bindCommandPalette, filterPaletteCommands, type PaletteCommand } from "../command-palette";

describe("Command Palette (Ctrl+K / Cmd+K — Phase 3)", () => {
  it("filters commands by multiple space-separated keywords", () => {
    const cmds: PaletteCommand[] = [
      { id: "1", label: "Gestor de Gastos", category: "App", keywords: ["finanzas"], run: () => {} },
      { id: "2", label: "Estudio & Comprobantes", category: "App", keywords: ["ticket"], run: () => {} },
      { id: "3", label: "Gestor de plantillas Typst", category: "Acción", run: () => {} },
    ];
    expect(filterPaletteCommands(cmds, "gestor")).toHaveLength(2);
    expect(filterPaletteCommands(cmds, "gestor typst")).toHaveLength(1);
    expect(filterPaletteCommands(cmds, "ticket")[0].id).toBe("2");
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
