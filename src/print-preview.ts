/**
 * Safe Print Preview renderer (SPEC.md §5.1).
 *
 * Security invariant:
 * Typst-generated SVGs are NEVER injected inline into the shell DOM (preventing SVG XSS/SMIL/script vectors).
 * Every page is rendered strictly as `<img src="blob:...">` using `image/svg+xml;charset=utf-8` Blob URLs,
 * and every Object URL is revoked on re-render or cleanup.
 */

export interface PreviewPage {
  page: number;
  svg: string;
}

export interface PreviewRendererHandle {
  renderPages(pages: PreviewPage[], totalCount: number): void;
  clear(): void;
}

export function createSafeSvgPreviewHost(
  doc: Document,
  container: HTMLElement,
  urlApi: Pick<typeof URL, "createObjectURL" | "revokeObjectURL"> = URL
): PreviewRendererHandle {
  let activeUrls: string[] = [];

  function revokeAll() {
    for (const u of activeUrls) {
      urlApi.revokeObjectURL(u);
    }
    activeUrls = [];
  }

  function clear() {
    revokeAll();
    container.replaceChildren();
  }

  function renderPages(pages: PreviewPage[], totalCount: number) {
    clear();
    if (pages.length === 0) {
      const empty = doc.createElement("p");
      empty.className = "muted";
      empty.textContent = "Sin páginas para previsualizar.";
      container.appendChild(empty);
      return;
    }

    for (const item of pages) {
      const figure = doc.createElement("figure");
      figure.className = "preview-page-card";

      const blob = new Blob([item.svg], { type: "image/svg+xml;charset=utf-8" });
      const blobUrl = urlApi.createObjectURL(blob);
      activeUrls.push(blobUrl);

      const img = doc.createElement("img");
      img.className = "preview-page-img";
      img.src = blobUrl;
      img.alt = `Página ${item.page} de ${totalCount}`;

      const cap = doc.createElement("figcaption");
      cap.className = "muted preview-page-caption";
      cap.textContent = `Página ${item.page} de ${totalCount}`;

      figure.append(img, cap);
      container.appendChild(figure);
    }
  }

  return { renderPages, clear };
}
