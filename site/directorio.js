(() => {
  const elSearch = document.getElementById("dir-search");
  const elPrivacy = document.getElementById("dir-privacy");
  const elCats = document.getElementById("dir-categories");
  const elGrid = document.getElementById("dir-grid");
  const elMeta = document.getElementById("dir-meta");

  let allApps = [];
  let selectedCat = "ALL";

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

  function renderCategories() {
    const cats = [...new Set(allApps.map((a) => a.category).filter(Boolean))].sort();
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
    elCats.appendChild(makeChip("ALL", `Todas (${allApps.length})`));
    for (const c of cats) {
      elCats.appendChild(makeChip(c, c));
    }
  }

  function renderGrid() {
    const q = norm(elSearch.value.trim());
    const priv = elPrivacy.value;
    elGrid.replaceChildren();

    const filtered = allApps.filter((a) => {
      if (selectedCat !== "ALL" && a.category !== selectedCat) return false;
      if (priv !== "all" && a.privacy_level !== priv) return false;
      if (!q) return true;
      const hay = norm(
        `${a.name} ${a.module_id} ${a.summary} ${a.category} ${(a.keywords || []).join(" ")}`
      );
      return hay.includes(q);
    });

    if (filtered.length === 0) {
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = "No encontramos Paltapps que coincidan con tu filtro.";
      elGrid.appendChild(p);
      return;
    }

    for (const app of filtered) {
      const card = document.createElement("article");
      card.className = "card";

      const head = document.createElement("div");
      head.className = "app-head";
      const img = document.createElement("img");
      img.src = app.icon_url;
      img.alt = "";
      const headInfo = document.createElement("div");
      const title = document.createElement("h3");
      title.textContent = app.name;
      const sub = document.createElement("span");
      sub.className = "muted";
      sub.textContent = `${app.module_id} · v${app.version}`;
      headInfo.append(title, sub);
      head.append(img, headInfo);

      const badges = document.createElement("div");
      badges.className = "badges";
      const bCat = document.createElement("span");
      bCat.className = "badge";
      bCat.textContent = app.category;
      const bPriv = document.createElement("span");
      bPriv.className = app.privacy_level === "solo_local" ? "badge badge-local" : "badge";
      bPriv.textContent = privacyLabel(app.privacy_level);
      const bSize = document.createElement("span");
      bSize.className = "badge";
      bSize.textContent = fmtBytes(app.size_bytes);
      badges.append(bCat, bPriv, bSize);

      const summary = document.createElement("p");
      summary.className = "muted";
      summary.style.margin = "0";
      summary.textContent = app.summary;

      const ul = document.createElement("ul");
      ul.className = "perm-list";
      for (const perm of app.permissions_summary || []) {
        const li = document.createElement("li");
        li.textContent = perm;
        ul.appendChild(li);
      }

      const hashEl = document.createElement("code");
      hashEl.className = "hash-code";
      hashEl.textContent = `SHA-256: ${app.sha256}`;

      const actions = document.createElement("div");
      actions.className = "hero-actions";
      const dl = document.createElement("a");
      dl.className = "btn btn-sm btn-primary";
      dl.href = app.package_file;
      dl.download = "";
      dl.textContent = "Descargar .palta";

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn btn-sm";
      copyBtn.textContent = "Copiar SHA-256";
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(app.sha256);
          copyBtn.textContent = "Copiado ✓";
          setTimeout(() => {
            copyBtn.textContent = "Copiar SHA-256";
          }, 1800);
        } catch {
          // ignore
        }
      });

      actions.append(dl, copyBtn);
      card.append(head, badges, summary, ul, hashEl, actions);
      elGrid.appendChild(card);
    }
  }

  elSearch.addEventListener("input", renderGrid);
  elPrivacy.addEventListener("change", renderGrid);

  fetch("paltapps-metadata.json")
    .then((r) => r.json())
    .then((data) => {
      allApps = data.paltapps || [];
      elMeta.textContent = `${allApps.length} Paltapp(s) disponibles · Host v${data.host_version} · Actualizado: ${data.published_at}`;
      renderCategories();
      renderGrid();
    })
    .catch(() => {
      elMeta.textContent =
        "No se pudo cargar paltapps-metadata.json. Generá la metadata con scripts/build-pages-directory.py.";
    });
})();
