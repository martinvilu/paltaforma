/**
 * Safe Print Preview renderer (SPEC.md §5.1 + QoL #51 Zoom & #52 Page Thumbnails).
 *
 * Security invariant:
 * Typst-generated SVGs are NEVER injected inline into the shell DOM (preventing SVG XSS/SMIL/script vectors).
 * Every page and every thumbnail is rendered strictly as `<img src="blob:...">` using
 * `image/svg+xml;charset=utf-8` Blob URLs, and every Object URL is revoked on re-render or cleanup.
 */

export interface PreviewPage {
  page: number;
  svg: string;
}

export type PreviewZoom = "fit" | "75" | "100" | "150";
export type PreviewLayoutMode = "single" | "two-up";

export interface PreviewRendererHandle {
  renderPages(pages: PreviewPage[], totalCount: number): void;
  setZoom(zoom: PreviewZoom): void;
  setLayoutMode(mode: PreviewLayoutMode): void;
  clear(): void;
}

export function createSafeSvgPreviewHost(
  doc: Document,
  container: HTMLElement,
  urlApi: Pick<typeof URL, "createObjectURL" | "revokeObjectURL"> = URL
): PreviewRendererHandle {
  let activeUrls: string[] = [];
  let currentZoom: PreviewZoom = "fit";
  let layoutMode: PreviewLayoutMode = "single";

  function applyLayoutMode() {
    const col = container.querySelector<HTMLElement>(".preview-pages-col");
    if (col) {
      col.classList.toggle("is-two-up", layoutMode === "two-up");
    }
  }

  function setLayoutMode(mode: PreviewLayoutMode) {
    layoutMode = mode;
    applyLayoutMode();
  }

  function revokeAll() {
    for (const u of activeUrls) {
      urlApi.revokeObjectURL(u);
    }
    activeUrls = [];
  }

  function applyZoomToImages() {
    const imgs = container.querySelectorAll<HTMLImageElement>(".preview-page-img");
    for (const img of imgs) {
      img.dataset.zoom = currentZoom;
      if (currentZoom === "fit") {
        img.style.width = "";
        img.style.maxWidth = "100%";
      } else {
        img.style.maxWidth = "none";
        img.style.width = `${currentZoom}%`;
      }
    }
  }

  function setZoom(zoom: PreviewZoom) {
    currentZoom = zoom;
    applyZoomToImages();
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

    const layout = doc.createElement("div");
    layout.className = pages.length > 1 ? "preview-layout has-thumbs" : "preview-layout";

    const thumbsNav = doc.createElement("nav");
    thumbsNav.className = "preview-thumbs";
    thumbsNav.setAttribute("aria-label", "Miniaturas de páginas");

    const pagesCol = doc.createElement("div");
    pagesCol.className = "preview-pages-col";

    for (const item of pages) {
      const blob = new Blob([item.svg], { type: "image/svg+xml;charset=utf-8" });
      const blobUrl = urlApi.createObjectURL(blob);
      activeUrls.push(blobUrl);

      const figure = doc.createElement("figure");
      figure.className = "preview-page-card";
      figure.dataset.page = String(item.page);

      const img = doc.createElement("img");
      img.className = "preview-page-img";
      img.src = blobUrl;
      img.alt = `Página ${item.page} de ${totalCount}`;

      const cap = doc.createElement("figcaption");
      cap.className = "muted preview-page-caption";
      cap.textContent = `Página ${item.page} de ${totalCount}`;

      figure.append(img, cap);
      pagesCol.appendChild(figure);

      // #52 Side thumbnail reusing the exact same blob URL (zero inline SVG)
      if (pages.length > 1) {
        const thumbBtn = doc.createElement("button");
        thumbBtn.type = "button";
        thumbBtn.className = "preview-thumb-btn";
        thumbBtn.setAttribute("aria-label", `Ir a página ${item.page}`);

        const thumbImg = doc.createElement("img");
        thumbImg.className = "preview-thumb-img";
        thumbImg.src = blobUrl;
        thumbImg.alt = "";

        const thumbNum = doc.createElement("span");
        thumbNum.className = "muted";
        thumbNum.textContent = String(item.page);

        thumbBtn.append(thumbImg, thumbNum);
        thumbBtn.addEventListener("click", () => {
          figure.scrollIntoView?.({ behavior: "smooth", block: "start" });
        });
        thumbsNav.appendChild(thumbBtn);
      }
    }

    if (pages.length > 1) {
      layout.append(thumbsNav, pagesCol);
    } else {
      layout.append(pagesCol);
    }
    container.appendChild(layout);
    applyZoomToImages();
    applyLayoutMode();
  }

  return { renderPages, setZoom, setLayoutMode, clear };
}
