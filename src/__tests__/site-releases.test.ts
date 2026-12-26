// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

interface PaltaReleasesApi {
  detectVisitorPlatform: (ua?: string, plat?: string) => { os: string; arch: string; label: string };
  pickRecommendedInstaller: (
    catalog: Record<string, unknown>,
    visitor: { os: string; arch: string; label: string }
  ) => { file_name: string; download_url: string } | null;
  renderReleasesSection: (
    doc: Document,
    catalog: Record<string, unknown>,
    visitor: { os: string; arch: string; label: string }
  ) => void;
  loadAndRenderReleases: (
    doc: Document,
    fetchFn: (url: string) => Promise<{ ok: boolean; json: () => Promise<unknown> }>
  ) => Promise<Record<string, unknown>>;
}

async function loadSiteReleasesModule(): Promise<PaltaReleasesApi> {
  const fs = await import(/* @vite-ignore */ String("node:fs"));
  const path = await import(/* @vite-ignore */ String("node:path"));
  const src = fs.readFileSync(path.resolve("site", "releases.js"), "utf-8");
  (globalThis as Record<string, unknown>).__PALTA_RELEASES_TEST__ = true;
  const fn = new Function("globalThis", "window", "document", "module", src);
  const mod = { exports: {} as PaltaReleasesApi };
  fn(globalThis, window, document, mod);
  return mod.exports;
}

beforeEach(() => {
  document.body.innerHTML = `
    <a id="hero-download-btn" href="#descargar">Paso 1</a>
    <p id="hero-download-meta"></p>
    <div id="release-meta-banner"></div>
    <div id="releases-grid"></div>
  `;
});

describe("site/releases.js: integración de releases binarios como Paso 1 en GitHub Pages", () => {
  it("detecta SO del visitante y prioriza su instalador con SHA-256 en un release publicado", async () => {
    const api = await loadSiteReleasesModule();

    expect(api.detectVisitorPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Win32").os).toBe("windows");
    expect(api.detectVisitorPlatform("Mozilla/5.0 (X11; Linux x86_64)", "Linux x86_64").os).toBe("linux");
    expect(api.detectVisitorPlatform("Mozilla/5.0 (Macintosh; ARM64 Mac OS X)", "MacIntel")).toEqual({
      os: "macos",
      arch: "arm64",
      label: "macOS",
    });

    const catalog = {
      schema_version: 1,
      status: "published",
      repo: "martinvilu/paltaforma",
      version: "0.3.0",
      tag: "v0.3.0",
      published_at: "2026-12-26T12:00:00Z",
      release_url: "https://github.com/martinvilu/paltaforma/releases/tag/v0.3.0",
      releases_page_url: "https://github.com/martinvilu/paltaforma/releases",
      checksums_url: "https://github.com/martinvilu/paltaforma/releases/download/v0.3.0/SHA256SUMS.txt",
      platforms: {
        windows: {
          id: "windows",
          name: "Windows",
          requirements: "Windows 10/11",
          expected_formats: [".msi", ".exe"],
          installers: [
            {
              platform: "windows",
              arch: "x64",
              format: "msi",
              label: "Instalador Windows (.msi)",
              recommended: true,
              file_name: "paltaforma_0.3.0_x64.msi",
              download_url: "https://dl.example/win.msi",
              size_bytes: 12_582_912,
              sha256: "a".repeat(64),
            },
          ],
        },
        macos: {
          id: "macos",
          name: "macOS",
          requirements: "macOS 12+",
          expected_formats: [".dmg"],
          installers: [],
        },
        linux: {
          id: "linux",
          name: "Linux",
          requirements: "Ubuntu 22.04+",
          expected_formats: [".AppImage", ".deb"],
          installers: [
            {
              platform: "linux",
              arch: "x64",
              format: "appimage",
              label: "AppImage portable (.AppImage)",
              recommended: true,
              file_name: "paltaforma_0.3.0_amd64.AppImage",
              download_url: "https://dl.example/linux.AppImage",
              size_bytes: 18_874_368,
              sha256: "b".repeat(64),
            },
          ],
        },
      },
      assets: [{ file_name: "paltaforma_0.3.0_amd64.AppImage" }, { file_name: "paltaforma_0.3.0_x64.msi" }],
    };

    const visitor = { os: "linux", arch: "x64", label: "Linux" };
    api.renderReleasesSection(document, catalog, visitor);

    const heroBtn = document.getElementById("hero-download-btn") as HTMLAnchorElement;
    expect(heroBtn.href).toBe("https://dl.example/linux.AppImage");
    expect(heroBtn.textContent).toContain("Paso 1: Descargar para Linux (v0.3.0)");
    expect(document.getElementById("release-meta-banner")!.textContent).toContain("SHA256SUMS.txt");

    const cards = document.querySelectorAll<HTMLElement>("#releases-grid .release-card");
    expect(cards.length).toBe(3);
    // Linux card must be sorted first and marked recommended
    expect(cards[0].dataset.platform).toBe("linux");
    expect(cards[0].classList.contains("is-recommended")).toBe(true);
    expect(cards[0].querySelector("code.hash-code")!.textContent).toBe("b".repeat(64));
  });

  it("resuelve fallback limpio cuando releases.json está en estado pending y la API no tiene release", async () => {
    const api = await loadSiteReleasesModule();
    const res = await api.loadAndRenderReleases(document, async (url: string) => {
      if (url === "releases.json") {
        return {
          ok: true,
          json: async () => ({
            schema_version: 1,
            status: "pending",
            repo: "martinvilu/paltaforma",
            version: "0.3.0",
            tag: "v0.3.0",
            releases_page_url: "https://github.com/martinvilu/paltaforma/releases",
            platforms: {
              windows: { id: "windows", name: "Windows", requirements: "Win 10+", expected_formats: [".msi"], installers: [] },
              macos: { id: "macos", name: "macOS", requirements: "macOS 12+", expected_formats: [".dmg"], installers: [] },
              linux: { id: "linux", name: "Linux", requirements: "Linux x64", expected_formats: [".AppImage"], installers: [] },
            },
            assets: [],
          }),
        };
      }
      return { ok: false, json: async () => ({}) };
    });

    expect(res.status).toBe("pending");
    expect(document.getElementById("release-meta-banner")!.textContent).toContain("v0.3.0");
    expect(document.querySelectorAll("#releases-grid .release-card").length).toBe(3);
  });
});
