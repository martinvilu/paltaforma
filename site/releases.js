/**
 * Integración de releases binarios multiplataforma en GitHub Pages (`site/releases.json`).
 * Construye todo el DOM de forma segura (sin `innerHTML`) y permite importación directa en tests.
 */

(function initPaltaReleases(globalScope) {
  function detectVisitorPlatform(uaRaw, platformRaw) {
    const ua = String(uaRaw || (typeof navigator !== "undefined" ? navigator.userAgent : "")).toLowerCase();
    const plat = String(platformRaw || (typeof navigator !== "undefined" ? navigator.platform : "")).toLowerCase();
    const combined = `${ua} ${plat}`;
    if (combined.includes("win")) {
      return { os: "windows", arch: "x64", label: "Windows" };
    }
    if (combined.includes("mac") || combined.includes("darwin")) {
      const isArm = combined.includes("arm") || combined.includes("aarch64");
      return { os: "macos", arch: isArm ? "arm64" : "x64", label: "macOS" };
    }
    if (combined.includes("linux") || combined.includes("x11")) {
      return { os: "linux", arch: "x64", label: "Linux" };
    }
    return { os: "unknown", arch: "x64", label: "tu sistema" };
  }

  function formatSize(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return "";
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function classifyAssetClient(fileName) {
    const low = String(fileName || "").toLowerCase();
    if (low === "sha256sums.txt" || low === "releases-manifest.json" || /\.(sig|minisig|json|txt)$/.test(low)) {
      return null;
    }
    const arch = low.includes("aarch64") || low.includes("arm64") ? "arm64" : low.includes("universal") ? "universal" : "x64";
    if (low.endsWith(".msi")) return { platform: "windows", arch, format: "msi", label: "Instalador Windows (.msi)", recommended: true };
    if (low.endsWith(".exe")) return { platform: "windows", arch, format: "exe", label: "Instalador NSIS (.exe)", recommended: false };
    if (low.endsWith(".dmg")) {
      const archLbl = arch === "arm64" ? "Apple Silicon (M1–M4)" : arch === "universal" ? "Universal" : "Intel (x64)";
      return { platform: "macos", arch, format: "dmg", label: `Imagen macOS ${archLbl} (.dmg)`, recommended: true };
    }
    if (low.endsWith(".appimage")) return { platform: "linux", arch, format: "appimage", label: "AppImage portable (.AppImage)", recommended: true };
    if (low.endsWith(".deb")) return { platform: "linux", arch, format: "deb", label: "Paquete Debian / Ubuntu (.deb)", recommended: false };
    if (low.endsWith(".rpm")) return { platform: "linux", arch, format: "rpm", label: "Paquete Fedora / openSUSE (.rpm)", recommended: false };
    return null;
  }

  function mergeGithubReleaseIntoCatalog(baseCatalog, ghRelease) {
    if (!ghRelease || !ghRelease.tag_name || !Array.isArray(ghRelease.assets)) return baseCatalog;
    const platforms = {
      windows: { ...(baseCatalog.platforms?.windows || { id: "windows", name: "Windows", requirements: "", expected_formats: [] }), installers: [] },
      macos: { ...(baseCatalog.platforms?.macos || { id: "macos", name: "macOS", requirements: "", expected_formats: [] }), installers: [] },
      linux: { ...(baseCatalog.platforms?.linux || { id: "linux", name: "Linux", requirements: "", expected_formats: [] }), installers: [] },
    };
    const assets = [];
    let checksumsUrl = null;
    for (const raw of ghRelease.assets) {
      const name = String(raw.name || "");
      const dl = String(raw.browser_download_url || "");
      if (!name || !dl) continue;
      if (name.toLowerCase() === "sha256sums.txt") {
        checksumsUrl = dl;
        continue;
      }
      const meta = classifyAssetClient(name);
      if (!meta) continue;
      const item = {
        ...meta,
        file_name: name,
        download_url: dl,
        size_bytes: Number(raw.size) || 0,
        sha256: null,
      };
      assets.push(item);
      if (platforms[meta.platform]) platforms[meta.platform].installers.push(item);
    }
    if (assets.length === 0) return baseCatalog;
    return {
      ...baseCatalog,
      status: "published",
      version: String(ghRelease.tag_name).replace(/^v/i, ""),
      tag: String(ghRelease.tag_name),
      published_at: ghRelease.published_at || null,
      release_url: ghRelease.html_url || baseCatalog.release_url,
      checksums_url: checksumsUrl,
      prerelease: Boolean(ghRelease.prerelease),
      platforms,
      assets,
    };
  }

  function pickRecommendedInstaller(catalog, visitor) {
    if (!catalog || catalog.status !== "published" || !visitor || visitor.os === "unknown") return null;
    const plat = catalog.platforms?.[visitor.os];
    const list = Array.isArray(plat?.installers) ? plat.installers : [];
    if (list.length === 0) return null;
    return (
      list.find((it) => it.recommended && it.arch === visitor.arch) ||
      list.find((it) => it.recommended) ||
      list[0]
    );
  }

  function renderReleasesSection(doc, catalog, visitor) {
    const metaEl = doc.getElementById("release-meta-banner");
    const gridEl = doc.getElementById("releases-grid");
    const heroBtn = doc.getElementById("hero-download-btn");
    const heroSub = doc.getElementById("hero-download-meta");
    if (!gridEl) return;

    const isPublished = catalog?.status === "published" && Array.isArray(catalog.assets) && catalog.assets.length > 0;
    const rec = pickRecommendedInstaller(catalog, visitor);

    if (heroBtn) {
      if (isPublished && rec) {
        heroBtn.href = rec.download_url;
        heroBtn.textContent = `Paso 1: Descargar para ${visitor.label} (${catalog.tag})`;
      } else if (isPublished) {
        heroBtn.href = "#descargar";
        heroBtn.textContent = `Paso 1: Descargar paltaforma ${catalog.tag}`;
      } else {
        heroBtn.href = "#descargar";
        heroBtn.textContent = `Paso 1: Descargar paltaforma v${catalog?.version || "1.0.0"}`;
      }
    }

    if (heroSub) {
      if (isPublished && rec) {
        const sz = formatSize(rec.size_bytes);
        heroSub.textContent = `Recomendado: ${rec.file_name}${sz ? ` (${sz})` : ""} · Verificado con SHA-256`;
      } else if (isPublished) {
        heroSub.textContent = `Versión ${catalog.tag} disponible para Windows, macOS y Linux con verificación SHA-256.`;
      } else {
        heroSub.textContent = `Instaladores para Windows, macOS y Linux vía GitHub Releases (v${catalog?.version || "1.0.0"}).`;
      }
    }

    if (metaEl) {
      metaEl.replaceChildren();
      const left = doc.createElement("div");
      const title = doc.createElement("strong");
      title.textContent = isPublished
        ? `Último release publicado: paltaforma ${catalog.tag}`
        : `Release v${catalog?.version || "1.0.0"} listo para publicar vía CI`;
      left.appendChild(title);

      const sub = doc.createElement("div");
      sub.className = "muted";
      if (isPublished && catalog.published_at) {
        const dt = new Date(catalog.published_at);
        const dateStr = Number.isNaN(dt.getTime())
          ? String(catalog.published_at)
          : dt.toLocaleDateString("es-AR", { year: "numeric", month: "short", day: "numeric" });
        sub.textContent = `Publicado el ${dateStr} · ${catalog.assets.length} instalador(es) nativos para escritorio.`;
      } else {
        sub.textContent =
          "Al crear un tag v* (por ejemplo v1.0.0) o ejecutar el workflow Release Binarios, GitHub Actions compila y publica automáticamente los binarios acá.";
      }
      left.appendChild(sub);

      const links = doc.createElement("div");
      links.className = "hero-actions";

      const relLink = doc.createElement("a");
      relLink.className = "btn btn-sm";
      relLink.href = (isPublished ? catalog.release_url : catalog?.releases_page_url) || "https://github.com/martinvilu/paltaforma/releases";
      relLink.target = "_blank";
      relLink.rel = "noopener noreferrer";
      relLink.textContent = isPublished ? "Notas de la versión en GitHub" : "Ver GitHub Releases";
      links.appendChild(relLink);

      if (catalog?.checksums_url) {
        const sumsLink = doc.createElement("a");
        sumsLink.className = "btn btn-sm";
        sumsLink.href = catalog.checksums_url;
        sumsLink.target = "_blank";
        sumsLink.rel = "noopener noreferrer";
        sumsLink.textContent = "SHA256SUMS.txt";
        links.appendChild(sumsLink);
      }

      const jsonLink = doc.createElement("a");
      jsonLink.className = "btn btn-sm";
      jsonLink.href = "releases.json";
      jsonLink.textContent = "releases.json";
      links.appendChild(jsonLink);

      metaEl.append(left, links);
    }

    gridEl.replaceChildren();
    const order = ["windows", "macos", "linux"];
    const orderedPlatforms = order.slice().sort((a, b) => {
      if (a === visitor?.os) return -1;
      if (b === visitor?.os) return 1;
      return 0;
    });

    for (const key of orderedPlatforms) {
      const pdata = catalog?.platforms?.[key];
      if (!pdata) continue;
      const isMine = visitor?.os === key;

      const card = doc.createElement("article");
      card.className = isMine ? "card release-card is-recommended" : "card release-card";
      card.dataset.platform = key;

      const header = doc.createElement("header");
      header.className = "release-card-head";
      const h3 = doc.createElement("h3");
      h3.textContent = pdata.name;
      header.appendChild(h3);

      const badge = doc.createElement("span");
      badge.className = isMine ? "badge badge-local" : "badge";
      badge.textContent = isMine ? "Recomendado para tu sistema" : (pdata.expected_formats || []).join(" · ");
      header.appendChild(badge);
      card.appendChild(header);

      const req = doc.createElement("p");
      req.className = "muted";
      req.textContent = pdata.requirements || "";
      card.appendChild(req);

      const installers = Array.isArray(pdata.installers) ? pdata.installers : [];
      const footer = doc.createElement("footer");
      footer.className = "release-installers";

      if (installers.length > 0) {
        for (const inst of installers) {
          const row = doc.createElement("div");
          row.className = "release-installer-row";

          const a = doc.createElement("a");
          a.className = inst.recommended && isMine ? "btn btn-primary btn-sm" : "btn btn-sm";
          a.href = inst.download_url;
          const sz = formatSize(inst.size_bytes);
          a.textContent = `${inst.label}${sz ? ` · ${sz}` : ""}`;
          row.appendChild(a);

          if (inst.sha256) {
            const det = doc.createElement("details");
            det.className = "release-sha-details";
            const sum = doc.createElement("summary");
            sum.textContent = "Ver SHA-256";
            const code = doc.createElement("code");
            code.className = "hash-code";
            code.textContent = inst.sha256;
            det.append(sum, code);
            row.appendChild(det);
          }

          footer.appendChild(row);
        }
      } else {
        const pendingNote = doc.createElement("p");
        pendingNote.className = "muted release-pending-note";
        pendingNote.textContent = `Formatos generados por CI: ${(pdata.expected_formats || []).join(", ")}.`;
        footer.appendChild(pendingNote);

        const ghBtn = doc.createElement("a");
        ghBtn.className = isMine ? "btn btn-primary btn-sm" : "btn btn-sm";
        ghBtn.href = catalog?.releases_page_url || "https://github.com/martinvilu/paltaforma/releases";
        ghBtn.target = "_blank";
        ghBtn.rel = "noopener noreferrer";
        ghBtn.textContent = `Ir a Releases (${pdata.name})`;
        footer.appendChild(ghBtn);
      }

      card.appendChild(footer);
      gridEl.appendChild(card);
    }
  }

  async function loadAndRenderReleases(doc, fetchFn) {
    const doFetch = fetchFn || (typeof fetch === "function" ? fetch.bind(globalScope) : null);
    const visitor = detectVisitorPlatform();
    let catalog = {
      schema_version: 1,
      status: "pending",
      repo: "martinvilu/paltaforma",
      version: "1.0.0",
      tag: "v1.0.0",
      releases_page_url: "https://github.com/martinvilu/paltaforma/releases",
      platforms: {
        windows: { id: "windows", name: "Windows", requirements: "Windows 10 / 11 (64 bits)", expected_formats: [".msi", ".exe"], installers: [] },
        macos: { id: "macos", name: "macOS", requirements: "macOS 12+ (Apple Silicon y Intel)", expected_formats: [".dmg (arm64)", ".dmg (x64)"], installers: [] },
        linux: { id: "linux", name: "Linux", requirements: "Ubuntu 22.04+, Debian 12+, Fedora (x86_64)", expected_formats: [".AppImage", ".deb", ".rpm"], installers: [] },
      },
      assets: [],
    };

    if (doFetch) {
      try {
        const res = await doFetch("releases.json");
        if (res && res.ok) {
          catalog = await res.json();
        }
      } catch {
        // fallback al objeto base
      }

      if (catalog.status !== "published" && catalog.repo) {
        try {
          const live = await doFetch(`https://api.github.com/repos/${catalog.repo}/releases/latest`, {
            headers: { Accept: "application/vnd.github+json" },
          });
          if (live && live.ok) {
            const ghData = await live.json();
            catalog = mergeGithubReleaseIntoCatalog(catalog, ghData);
          }
        } catch {
          // mantener estado estático offline-safe
        }
      }
    }

    renderReleasesSection(doc, catalog, visitor);
    return catalog;
  }

  const api = {
    detectVisitorPlatform,
    formatSize,
    classifyAssetClient,
    mergeGithubReleaseIntoCatalog,
    pickRecommendedInstaller,
    renderReleasesSection,
    loadAndRenderReleases,
  };

  globalScope.PaltaReleases = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }

  if (typeof document !== "undefined" && !globalScope.__PALTA_RELEASES_TEST__) {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => {
        void loadAndRenderReleases(document);
      });
    } else {
      void loadAndRenderReleases(document);
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
