// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { createMessageHistory, renderHistoryList } from "../history";

describe("Message History (TCB)", () => {
  it("stores messages newest-first up to capacity and clears cleanly", () => {
    const hist = createMessageHistory(3);
    hist.add("info", "Uno", "App A");
    hist.add("success", "Dos", "App A");
    hist.add("warning", "Tres", "App B");
    hist.add("error", "Cuatro", "App B");

    expect(hist.count()).toBe(3);
    expect(hist.list().map((e) => e.message)).toEqual(["Cuatro", "Tres", "Dos"]);

    hist.clear();
    expect(hist.count()).toBe(0);
  });

  it("renders entries safely via textContent without executing raw HTML", () => {
    const hist = createMessageHistory();
    hist.add("error", "<img src=x onerror=alert(1)> Fallo", "Gestor");

    const container = document.createElement("div");
    renderHistoryList(document, container, hist.list());

    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)> Fallo");
    expect(container.textContent).toContain("Gestor");
  });
});
