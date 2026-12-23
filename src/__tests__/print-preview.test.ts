// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createSafeSvgPreviewHost } from "../print-preview";

describe("Safe Print Preview Host (SPEC.md §5.1)", () => {
  it("renders Typst SVGs strictly as <img src='blob:...'> with zero inline <svg> and revokes URLs", () => {
    const container = document.createElement("div");
    let seq = 0;
    const created: string[] = [];
    const revoked: string[] = [];

    const mockUrl = {
      createObjectURL: vi.fn(() => {
        seq += 1;
        const u = `blob:paltaforma/page-${seq}`;
        created.push(u);
        return u;
      }),
      revokeObjectURL: vi.fn((u: string) => {
        revoked.push(u);
      }),
    };

    const host = createSafeSvgPreviewHost(document, container, mockUrl);
    host.renderPages(
      [
        { page: 1, svg: "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>" },
        { page: 2, svg: "<svg xmlns='http://www.w3.org/2000/svg'><rect width='10' height='10'/></svg>" },
      ],
      2
    );

    // Security invariant: ZERO inline <svg> or <script> elements in shell DOM
    expect(container.querySelectorAll("svg")).toHaveLength(0);
    expect(container.querySelectorAll("script")).toHaveLength(0);

    const imgs = container.querySelectorAll("img");
    expect(imgs).toHaveLength(2);
    expect(imgs[0].src).toBe("blob:paltaforma/page-1");
    expect(imgs[1].src).toBe("blob:paltaforma/page-2");
    expect(created).toEqual(["blob:paltaforma/page-1", "blob:paltaforma/page-2"]);

    // Clearing revokes all Object URLs
    host.clear();
    expect(revoked).toEqual(["blob:paltaforma/page-1", "blob:paltaforma/page-2"]);
    expect(container.children).toHaveLength(0);
  });
});
