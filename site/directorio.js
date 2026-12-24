(() => {
  const elSearch = document.getElementById("dir-search");
  const elPrivacy = document.getElementById("dir-privacy");
  const elCats = document.getElementById("dir-categories");
  const elGrid = document.getElementById("dir-grid");
  const elMeta = document.getElementById("dir-meta");
  const elBundle = document.getElementById("dir-bundle-banner");

  const tabApps = document.getElementById("tab-cat-apps");
  const tabTemplates = document.getElementById("tab-cat-templates");
  const tabExtensions = document.getElementById("tab-cat-extensions");

  let activeTab = "apps";
  let selectedCat = "ALL";
  let appsData = [];
  let templatesData = [];
  let templatesBundle = null;
  let extensionsData = [];
  let lastPublishedAt = "";

  function norm(str) {
    return String(str || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
  }

  function fmtBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function privacyLabel(level) {
    if (level === "solo_local") return "Solo local";
    if (level === "lan") return "Red LAN";
    return "Internet HTTPS";
  }

  function currentList() {
    if (activeTab === "templates") return templatesData;
    if (activeTab === "extensions") return extensionsData;
    return appsData;
  }

  function setTab(next) {
    activeTab = next;
    selectedCat = "ALL";
    for (const [id, btn] of [
      ["apps", tabApps],
      ["templates", tabTemplates],
      ["extensions", tabExtensions],
    ]) {
      const sel = id === next;
      btn.setAttribute("aria-selected", sel ? "true" : "false");
      btn.setAttribute("aria-pressed", sel ? "true" : "false");
    }
    elPrivacy.hidden = next !== "apps";
    renderCategories();
    renderBundleBanner();
    renderGrid();
  }

  function renderBundleBanner() {
    elBundle.replaceChildren();
    if (activeTab !== "templates" || !templatesBundle) {
      elBundle.hidden = true;
      return;
    }
    const row = document.createElement("div");
    row.className = "toolbar";
    row.style.justifyContent = "space-between";
    row.style.margin = "0";
    const info = document.createElement("div");
    const h = document.createElement("strong");
    h.textContent = "Paquete comunitario completo de plantillas (.zip verificable por SHA-256)";
    const sub = document.createElement("div");
    sub.className = "muted";
    sub.textContent = `Incluye ${templatesData.length} plantillas .typ · ${fmtBytes(templatesBundle.size_bytes)} · SHA-256: ${templatesBundle.sha256.slice(0, 16)}…`;
    info.append(h, sub);
    const dl = document.createElement("a");
    dl.className = "btn btn-sm btn-primary";
    dl.href = templatesBundle.file;
    dl.download = "";
    dl.textContent = "Descargar paquete completo (.zip)";
    row.append(info, dl);
    elBundle.appendChild(row);
    elBundle.hidden = false;
  }

  function renderCategories() {
    const items = currentList();
    const cats = [...new Set(items.map((a) => a.category).filter(Boolean))].sort();
    elCats.replaceChildren();
    const makeChip = (id, label) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip";
      btn.textContent = label;
      btn.setAttribute("aria-pressed", selectedCat === id ? "true" : "false");
      btn.addEventListener("click", () => {
        selectedCat = id;
        renderCategories();
        renderGrid();
      });
      return btn;
    };
    elCats.appendChild(makeChip("ALL", `Todas (${items.length})`));
    for (const c of cats) {
      elCats.appendChild(makeChip(c, c));
    }
  }

  function appendHashAndActions(card, sha256, href, dlLabel) {
    const hashEl = document.createElement("code");
    hashEl.className = "hash-code";
    hashEl.textContent = `SHA-256: ${sha256}`;

    const actions = document.createElement("div");
    actions.className = "hero-actions";
    const dl = document.createElement("a");
    dl.className = "btn btn-sm btn-primary";
    dl.href = href;
    dl.download = "";
    dl.textContent = dlLabel;

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn btn-sm";
    copyBtn.textContent = "Copiar SHA-256";
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(sha256);
        copyBtn.textContent = "Copiado ✓";
        setTimeout(() => {
          copyBtn.textContent = "Copiar SHA-256";
        }, 1800);
      } catch {
        // ignore
      }
    });

    actions.append(dl, copyBtn);
    card.append(hashEl, actions);
  }

  function renderGrid() {
    const q = norm(elSearch.value.trim());
    const priv = elPrivacy.value;
    elGrid.replaceChildren();

    const filtered = currentList().filter((item) => {
      if (selectedCat !== "ALL" && item.category !== selectedCat) return false;
      if (activeTab === "apps" && priv !== "all" && item.privacy_level !== priv) return false;
      if (!q) return true;
      const hay = norm(
        `${item.name} ${item.module_id || item.id || ""} ${item.summary} ${item.category} ${(item.keywords || item.tags || []).join(" ")}`
      );
      return hay.includes(q);
    });

    if (filtered.length === 0) {
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = "No encontramos recursos que coincidan con tu filtro.";
      elGrid.appendChild(p);
      return;
    }

    for (const item of filtered) {
      const card = document.createElement("article");
      card.className = "card";

      if (activeTab === "apps") {
        const head = document.createElement("div");
        head.className = "app-head";
        const img = document.createElement("img");
        img.src = item.icon_url;
        img.alt = "";
        const headInfo = document.createElement("div");
        const title = document.createElement("h3");
        title.textContent = item.name;
        const sub = document.createElement("span");
        sub.className = "muted";
        sub.textContent = `${item.module_id} · v${item.version}`;
        headInfo.append(title, sub);
        head.append(img, headInfo);

        const badges = document.createElement("div");
        badges.className = "badges";
        for (const [txt, cls] of [
          [item.category, "badge"],
          [privacyLabel(item.privacy_level), item.privacy_level === "solo_local" ? "badge badge-local" : "badge"],
          [fmtBytes(item.size_bytes), "badge"],
        ]) {
          const b = document.createElement("span");
          b.className = cls;
          b.textContent = txt;
          badges.appendChild(b);
        }

        const summary = document.createElement("p");
        summary.className = "muted";
        summary.style.margin = "0";
        summary.textContent = item.summary;

        const ul = document.createElement("ul");
        ul.className = "perm-list";
        for (const perm of item.permissions_summary || []) {
          const li = document.createElement("li");
          li.textContent = perm;
          ul.appendChild(li);
        }
        card.append(head, badges, summary, ul);
        appendHashAndActions(card, item.sha256, item.package_file, "Descargar .palta");
      } else if (activeTab === "templates") {
        const title = document.createElement("h3");
        title.style.margin = "0";
        title.textContent = item.name;
        const sub = document.createElement("span");
        sub.className = "muted";
        sub.textContent = `${item.id} · v${item.version} · ${item.author}`;
        const badges = document.createElement("div");
        badges.className = "badges";
        for (const txt of [item.category, `Papel: ${item.paper.toUpperCase()}`, fmtBytes(item.size_bytes)]) {
          const b = document.createElement("span");
          b.className = "badge";
          b.textContent = txt;
          badges.appendChild(b);
        }
        const summary = document.createElement("p");
        summary.className = "muted";
        summary.style.margin = "0";
        summary.textContent = item.summary;
        card.append(title, sub, badges, summary);
        appendHashAndActions(card, item.sha256, item.file, "Descargar plantilla .typ");
      } else {
        const title = document.createElement("h3");
        title.style.margin = "0";
        title.textContent = item.name;
        const sub = document.createElement("span");
        sub.className = "muted";
        sub.textContent = `${item.id} · v${item.version} · ${item.kind}`;
        const badges = document.createElement("div");
        badges.className = "badges";
        for (const txt of [item.category, `Confianza: ${item.trust_level}`, fmtBytes(item.size_bytes)]) {
          const b = document.createElement("span");
          b.className = "badge";
          b.textContent = txt;
          badges.appendChild(b);
        }
        const summary = document.createElement("p");
        summary.className = "muted";
        summary.style.margin = "0";
        summary.textContent = item.summary;
        card.append(title, sub, badges, summary);
        appendHashAndActions(card, item.sha256, item.file, "Descargar extensión");
      }

      elGrid.appendChild(card);
    }
  }

  tabApps.addEventListener("click", () => setTab("apps"));
  tabTemplates.addEventListener("click", () => setTab("templates"));
  tabExtensions.addEventListener("click", () => setTab("extensions"));
  elSearch.addEventListener("input", renderGrid);
  elPrivacy.addEventListener("change", renderGrid);

  Promise.all([
    fetch("apps-catalog.json").then((r) => r.json()).catch(() => ({ items: [] })),
    fetch("templates-catalog.json").then((r) => r.json()).catch(() => ({ items: [] })),
    fetch("extensions-catalog.json").then((r) => r.json()).catch(() => ({ items: [] })),
  ]).then(([apps, tpls, exts]) => {
    appsData = apps.items || [];
    templatesData = tpls.items || [];
    templatesBundle = tpls.bundle || null;
    extensionsData = exts.items || [];
    lastPublishedAt = apps.published_at || tpls.published_at || exts.published_at || "";

    tabApps.textContent = `Aplicaciones (${appsData.length})`;
    tabTemplates.textContent = `Plantillas Typst (${templatesData.length})`;
    tabExtensions.textContent = `Extensiones (${extensionsData.length})`;
    elMeta.textContent = `${appsData.length} app(s) · ${templatesData.length} plantilla(s) · ${extensionsData.length} extensión(es) · Actualizado: ${lastPublishedAt}`;
    renderCategories();
    renderBundleBanner();
    renderGrid();
  });
})();
