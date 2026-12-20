(() => {
  "use strict";

  const state = {
    currentFolderId: null,
    parentId: null,
    history: [],
    breadcrumbs: [{ id: null, name: "Início" }],
    folders: [],
    links: [],
    selected: null, // { type: "parent" | "folder" | "link", id: string | null }
    failedFavicons: new Set(), // URLs cujo download de favicon falhou
    toastTimer: null,
    modalOpen: false,
    modalCleanup: null,
  };

  const els = {
    btnBack: document.getElementById("btn-back"),
    btnNewFolder: document.getElementById("btn-new-folder"),
    breadcrumbs: document.getElementById("breadcrumbs"),
    files: document.getElementById("files"),
    statusCount: document.getElementById("status-count"),
    statusToast: document.getElementById("status-toast"),
    contextMenu: document.getElementById("context-menu"),
    modalBackdrop: document.getElementById("modal-backdrop"),
    modalToolbar: document.getElementById("modal-toolbar"),
    modalForm: document.getElementById("modal-form"),
    modalFields: document.getElementById("modal-fields"),
    modalError: document.getElementById("modal-error"),
    modalButtons: document.getElementById("modal-buttons"),
  };

  function api() {
    return window.pywebview && window.pywebview.api;
  }

  function showToast(message, isError = false) {
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
    }
    els.statusToast.textContent = message;
    els.statusToast.style.color = isError ? "#ff3b30" : "#0263e1";
    state.toastTimer = setTimeout(() => {
      els.statusToast.textContent = "";
    }, 2600);
  }

  function createGlobeSvg() {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 40 40");
    svg.setAttribute("class", "globe-fallback");
    svg.innerHTML = `
      <defs>
        <linearGradient id="appleGlobeGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#5AC8FA"/>
          <stop offset="100%" stop-color="#007AFF"/>
        </linearGradient>
      </defs>
      <circle cx="20" cy="20" r="18" fill="url(#appleGlobeGrad)"/>
      <ellipse cx="20" cy="20" rx="9" ry="18" fill="none" stroke="rgba(255,255,255,0.88)" stroke-width="1.6"/>
      <line x1="2" y1="20" x2="38" y2="20" stroke="rgba(255,255,255,0.88)" stroke-width="1.6"/>
      <line x1="20" y1="2" x2="20" y2="38" stroke="rgba(255,255,255,0.88)" stroke-width="1.6"/>
      <path d="M5 12 Q20 15 35 12" fill="none" stroke="rgba(255,255,255,0.82)" stroke-width="1.4"/>
      <path d="M5 28 Q20 25 35 28" fill="none" stroke="rgba(255,255,255,0.82)" stroke-width="1.4"/>
    `;
    return svg;
  }

  function createParentArrowSvg() {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "parent-badge");
    svg.innerHTML = `
      <path d="M9 10L5 6L9 2" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M5 6H14.5C17.5 6 19.5 8 19.5 11C19.5 14 17.5 16 14.5 16H9" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
    `;
    return svg;
  }

  // ==========================================================================
  // Navegação e Carregamento de Diretório
  // ==========================================================================

  async function loadDirectory(folderId = null, recordHistory = true) {
    const backend = api();
    if (!backend) return;

    if (recordHistory && folderId !== state.currentFolderId) {
      state.history.push(state.currentFolderId);
      if (state.history.length > 50) {
        state.history.shift();
      }
    }

    const data = await backend.get_directory(folderId);
    state.currentFolderId = data.current_folder_id;
    state.parentId = data.parent_id;
    state.breadcrumbs = data.breadcrumbs || [{ id: null, name: "Início" }];
    state.folders = data.folders || [];
    state.links = data.links || [];
    state.selected = null;

    renderAll();
  }

  async function goBack() {
    if (state.history.length > 0) {
      const prevId = state.history.pop();
      await loadDirectory(prevId, false);
      return;
    }
    if (state.currentFolderId !== null) {
      await loadDirectory(state.parentId, false);
    }
  }

  function updateBackButton() {
    const inSubfolder = state.currentFolderId !== null;
    els.btnBack.classList.toggle("hidden", !inSubfolder);
  }

  function renderBreadcrumbs() {
    els.breadcrumbs.innerHTML = "";
    state.breadcrumbs.forEach((crumb, idx) => {
      if (idx > 0) {
        const sep = document.createElement("span");
        sep.className = "breadcrumb-sep";
        sep.textContent = "›";
        els.breadcrumbs.appendChild(sep);
      }
      const isLast = idx === state.breadcrumbs.length - 1;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `breadcrumb-btn${isLast ? " current" : ""}`;
      btn.textContent = crumb.name;
      btn.title = crumb.name;
      if (!isLast) {
        btn.addEventListener("click", () => loadDirectory(crumb.id, true));
      }
      els.breadcrumbs.appendChild(btn);
    });
  }

  function renderStatusBar() {
    const total = state.folders.length + state.links.length;
    els.statusCount.textContent = total === 1 ? "1 item" : `${total} itens`;
  }

  function renderAll() {
    updateBackButton();
    renderBreadcrumbs();
    renderGrid();
    renderStatusBar();
  }

  // ==========================================================================
  // Seleção In-Place (sem reconstruir DOM no clique para preservar duplo clique)
  // ==========================================================================

  function sameSelection(a, b) {
    if (!a && !b) return true;
    if (!a || !b) return false;
    return a.type === b.type && a.id === b.id;
  }

  function selectItem(next) {
    if (sameSelection(state.selected, next)) return;

    const prevEl = els.files.querySelector(".file.active");
    if (prevEl) {
      prevEl.classList.remove("active");
    }

    state.selected = next;
    if (!next) return;

    const selector =
      next.type === "parent"
        ? '.file[data-type="parent"]'
        : `.file[data-type="${next.type}"][data-id="${CSS.escape(next.id)}"]`;
    const nextEl = els.files.querySelector(selector);
    if (nextEl) {
      nextEl.classList.add("active");
    }
  }

  // ==========================================================================
  // Renderização da Grelha Centralizada (#files)
  // ==========================================================================

  function buildFolderTile(folder) {
    const item = document.createElement("div");
    item.className = "file";
    item.dataset.type = "folder";
    item.dataset.id = folder.id;
    item.title = folder.name;

    const iconWrapper = document.createElement("div");
    iconWrapper.className = "icon-wrapper";
    const icon = document.createElement("div");
    icon.className = "folder icon";
    iconWrapper.appendChild(icon);

    const name = document.createElement("p");
    name.className = "name";
    name.textContent = folder.name;

    item.appendChild(iconWrapper);
    item.appendChild(name);

    item.addEventListener("click", (e) => {
      e.stopPropagation();
      closeContextMenu();
      selectItem({ type: "folder", id: folder.id });
    });

    item.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      closeContextMenu();
      loadDirectory(folder.id, true);
    });

    item.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      selectItem({ type: "folder", id: folder.id });
      openFolderContextMenu(e.clientX, e.clientY, folder);
    });

    return item;
  }

  function buildParentTile(parentId) {
    const item = document.createElement("div");
    item.className = "file";
    item.dataset.type = "parent";
    item.title = "Voltar ao nível anterior";

    const iconWrapper = document.createElement("div");
    iconWrapper.className = "icon-wrapper";
    const icon = document.createElement("div");
    icon.className = "parent icon";
    icon.appendChild(createParentArrowSvg());
    iconWrapper.appendChild(icon);

    const name = document.createElement("p");
    name.className = "name";
    name.textContent = "..";

    item.appendChild(iconWrapper);
    item.appendChild(name);

    item.addEventListener("click", (e) => {
      e.stopPropagation();
      closeContextMenu();
      selectItem({ type: "parent", id: parentId });
    });

    item.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      closeContextMenu();
      loadDirectory(parentId, true);
    });

    item.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      selectItem({ type: "parent", id: parentId });
      openContextMenu(e.clientX, e.clientY, [
        {
          label: "Abrir (Nível anterior)",
          action: () => loadDirectory(parentId, true),
        },
      ]);
    });

    return item;
  }

  function buildFaviconUrl(url) {
    return (
      "https://www.google.com/s2/favicons?sz=128&domain_url=" +
      encodeURIComponent(url)
    );
  }

  function setLinkCardImage(linkCard, url) {
    linkCard.innerHTML = "";
    if (!url || state.failedFavicons.has(url)) {
      linkCard.appendChild(createGlobeSvg());
      return;
    }
    const img = document.createElement("img");
    img.className = "link-favicon-img";
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = "";
    img.draggable = false;
    img.onerror = () => {
      state.failedFavicons.add(url);
      linkCard.innerHTML = "";
      linkCard.appendChild(createGlobeSvg());
    };
    img.src = buildFaviconUrl(url);
    linkCard.appendChild(img);
  }

  function buildLinkTile(link) {
    const item = document.createElement("div");
    item.className = "file";
    item.dataset.type = "link";
    item.dataset.id = link.id;
    item.title = `${link.title}\n${link.url}`;

    const iconWrapper = document.createElement("div");
    iconWrapper.className = "icon-wrapper";

    const icon = document.createElement("div");
    icon.className = "link icon";

    const linkCard = document.createElement("div");
    linkCard.className = "link-card";
    setLinkCardImage(linkCard, link.url);

    icon.appendChild(linkCard);
    iconWrapper.appendChild(icon);

    const name = document.createElement("p");
    name.className = "name";
    name.textContent = link.title;

    item.appendChild(iconWrapper);
    item.appendChild(name);

    item.addEventListener("click", (e) => {
      e.stopPropagation();
      closeContextMenu();
      selectItem({ type: "link", id: link.id });
    });

    item.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      closeContextMenu();
      openLinkInBrowser(link.url);
    });

    item.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      selectItem({ type: "link", id: link.id });
      openLinkContextMenu(e.clientX, e.clientY, link);
    });

    return item;
  }

  function renderGrid() {
    els.files.innerHTML = "";
    const fragment = document.createDocumentFragment();

    // Dentro de subpastas, mostra '..' no início
    if (state.currentFolderId !== null) {
      fragment.appendChild(buildParentTile(state.parentId));
    }

    state.folders.forEach((folder) => {
      fragment.appendChild(buildFolderTile(folder));
    });

    state.links.forEach((link) => {
      fragment.appendChild(buildLinkTile(link));
    });

    if (
      state.currentFolderId === null &&
      state.folders.length === 0 &&
      state.links.length === 0
    ) {
      const hint = document.createElement("div");
      hint.className = "empty-hint";
      hint.textContent =
        "Pasta vazia.\nClica com o botão direito para criar uma Nova Pasta ou Criar Link.";
      fragment.appendChild(hint);
    }

    els.files.appendChild(fragment);
  }

  // ==========================================================================
  // Menus de Contexto Flutuantes (Botão Direito)
  // ==========================================================================

  function closeContextMenu() {
    els.contextMenu.classList.add("hidden");
    els.contextMenu.innerHTML = "";
  }

  function openContextMenu(clientX, clientY, entries) {
    els.contextMenu.innerHTML = "";
    entries.forEach((entry) => {
      if (entry.divider) {
        const div = document.createElement("div");
        div.className = "context-menu-divider";
        els.contextMenu.appendChild(div);
        return;
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `context-menu-item${entry.danger ? " danger" : ""}`;

      const labelSpan = document.createElement("span");
      labelSpan.textContent = entry.label;
      btn.appendChild(labelSpan);

      if (entry.shortcut) {
        const sc = document.createElement("span");
        sc.className = "context-menu-shortcut";
        sc.textContent = entry.shortcut;
        btn.appendChild(sc);
      }

      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        closeContextMenu();
        entry.action();
      });
      els.contextMenu.appendChild(btn);
    });

    els.contextMenu.classList.remove("hidden");

    // Ajusta posição dentro dos limites da janela
    const menuRect = els.contextMenu.getBoundingClientRect();
    const maxX = Math.max(8, window.innerWidth - menuRect.width - 8);
    const maxY = Math.max(8, window.innerHeight - menuRect.height - 8);
    els.contextMenu.style.left = `${Math.min(clientX, maxX)}px`;
    els.contextMenu.style.top = `${Math.min(clientY, maxY)}px`;
  }

  function openFolderContextMenu(x, y, folder) {
    openContextMenu(x, y, [
      { label: "Abrir", action: () => loadDirectory(folder.id, true) },
      { divider: true },
      { label: "Renomear", action: () => openRenameFolderModal(folder) },
      {
        label: "Apagar",
        danger: true,
        action: () => openDeleteFolderModal(folder),
      },
    ]);
  }

  function openLinkContextMenu(x, y, link) {
    openContextMenu(x, y, [
      {
        label: "Abrir no Navegador",
        action: () => openLinkInBrowser(link.url),
      },
      {
        label: "Copiar URL",
        shortcut: "Ctrl+C",
        action: () => copyLinkUrl(link.url),
      },
      { divider: true },
      { label: "Editar", action: () => openEditLinkModal(link) },
      {
        label: "Apagar",
        danger: true,
        action: () => openDeleteLinkModal(link),
      },
    ]);
  }

  // ==========================================================================
  // Ações de Browser e Clipboard
  // ==========================================================================

  async function openLinkInBrowser(url) {
    const backend = api();
    if (!backend) return;
    await backend.open_url(url);
    showToast("A abrir link no navegador...");
  }

  async function copyLinkUrl(url) {
    const backend = api();
    let ok = false;
    if (backend) {
      ok = await backend.copy_to_clipboard(url);
    }
    if (!ok && navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(url);
        ok = true;
      } catch {
        ok = false;
      }
    }
    showToast(
      ok ? "URL copiado para a área de transferência!" : "Não foi possível copiar o URL.",
      !ok
    );
  }

  function getSelectedLink() {
    if (!state.selected || state.selected.type !== "link") return null;
    return state.links.find((l) => l.id === state.selected.id) || null;
  }

  // ==========================================================================
  // Modais estilo Apple
  // ==========================================================================

  function closeModal() {
    state.modalOpen = false;
    els.modalBackdrop.classList.add("hidden");
    els.modalBackdrop.setAttribute("aria-hidden", "true");
    els.modalFields.innerHTML = "";
    els.modalButtons.innerHTML = "";
    els.modalError.classList.add("hidden");
    els.modalError.textContent = "";
    els.modalForm.onsubmit = null;
    if (state.modalCleanup) {
      state.modalCleanup();
      state.modalCleanup = null;
    }
    els.files.focus();
  }

  function showModalError(msg) {
    els.modalError.textContent = msg;
    els.modalError.classList.remove("hidden");
  }

  function openFormModal({
    title,
    fields,
    submitLabel = "Guardar",
    danger = false,
    message = "",
    onSubmit,
  }) {
    closeContextMenu();
    state.modalOpen = true;
    els.modalToolbar.textContent = title;
    els.modalFields.innerHTML = "";
    els.modalButtons.innerHTML = "";
    els.modalError.classList.add("hidden");

    if (message) {
      const p = document.createElement("p");
      p.className = "confirm-message";
      p.textContent = message;
      els.modalFields.appendChild(p);
    }

    const inputs = {};
    let firstInput = null;
    fields.forEach((f) => {
      const group = document.createElement("div");
      group.className = "field-group";

      const label = document.createElement("label");
      label.className = "field-label";
      label.textContent = f.label;
      label.htmlFor = `modal-input-${f.name}`;

      const input = document.createElement("input");
      input.className = "field-input";
      input.id = `modal-input-${f.name}`;
      input.type = "text";
      input.placeholder = f.placeholder || "";
      input.value = f.value || "";

      group.appendChild(label);
      group.appendChild(input);
      els.modalFields.appendChild(group);

      inputs[f.name] = input;
      if (!firstInput) firstInput = input;
    });

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "dialog-button cancel";
    cancelBtn.textContent = "Cancelar";
    cancelBtn.addEventListener("click", closeModal);

    const submitBtn = document.createElement("button");
    submitBtn.type = "submit";
    submitBtn.className = `dialog-button ${danger ? "danger" : "save"}`;
    submitBtn.textContent = submitLabel;

    els.modalButtons.appendChild(cancelBtn);
    els.modalButtons.appendChild(submitBtn);

    els.modalForm.onsubmit = async (e) => {
      e.preventDefault();
      const values = {};
      Object.keys(inputs).forEach((k) => {
        values[k] = inputs[k].value.trim();
      });
      await onSubmit(values, inputs);
    };

    els.modalBackdrop.classList.remove("hidden");
    els.modalBackdrop.setAttribute("aria-hidden", "false");

    setTimeout(() => {
      if (firstInput) {
        firstInput.focus();
        firstInput.select();
      } else {
        submitBtn.focus();
      }
    }, 20);
  }

  function openNewFolderModal() {
    openFormModal({
      title: "Nova Pasta",
      submitLabel: "Criar",
      fields: [{ name: "name", label: "Nome da pasta", placeholder: "Ex: Projetos" }],
      onSubmit: async ({ name }, inputs) => {
        if (!name) {
          showModalError("Escreve um nome para a pasta.");
          inputs.name.focus();
          return;
        }
        const res = await api().create_folder(name, state.currentFolderId);
        if (!res.ok) {
          showModalError(res.error || "Erro ao criar pasta.");
          return;
        }
        closeModal();
        await loadDirectory(state.currentFolderId, false);
        selectItem({ type: "folder", id: res.folder.id });
        showToast(`Pasta "${res.folder.name}" criada.`);
      },
    });
  }

  function openRenameFolderModal(folder) {
    openFormModal({
      title: "Renomear Pasta",
      submitLabel: "Guardar",
      fields: [
        {
          name: "name",
          label: "Novo nome da pasta",
          value: folder.name,
          placeholder: "Nome da pasta",
        },
      ],
      onSubmit: async ({ name }, inputs) => {
        if (!name) {
          showModalError("O nome da pasta não pode estar vazio.");
          inputs.name.focus();
          return;
        }
        const res = await api().rename_folder(folder.id, name);
        if (!res.ok) {
          showModalError(res.error || "Erro ao renomear pasta.");
          return;
        }
        closeModal();
        await loadDirectory(state.currentFolderId, false);
        selectItem({ type: "folder", id: folder.id });
        showToast(`Pasta renomeada para "${name}".`);
      },
    });
  }

  async function openDeleteFolderModal(folder) {
    const info = await api().get_folder_delete_info(folder.id);
    const parts = [];
    if (info.subfolders > 0) {
      parts.push(info.subfolders === 1 ? "1 subpasta" : `${info.subfolders} subpastas`);
    }
    if (info.links > 0) {
      parts.push(info.links === 1 ? "1 link" : `${info.links} links`);
    }
    const extra =
      parts.length > 0
        ? `\n\nIsto também irá apagar ${parts.join(" e ")} no interior.`
        : "\n\nEsta ação não pode ser desfeita.";

    openFormModal({
      title: "Apagar Pasta",
      submitLabel: "Apagar",
      danger: true,
      fields: [],
      message: `Tens a certeza de que queres apagar a pasta "${folder.name}"?${extra}`,
      onSubmit: async () => {
        const res = await api().delete_folder(folder.id);
        if (!res.ok) {
          showModalError(res.error || "Erro ao apagar pasta.");
          return;
        }
        closeModal();
        await loadDirectory(state.currentFolderId, false);
        showToast(`Pasta "${folder.name}" apagada.`);
      },
    });
  }

  function openNewLinkModal() {
    openFormModal({
      title: "Criar Link",
      submitLabel: "Guardar",
      fields: [
        { name: "title", label: "Nome", placeholder: "Ex: GitHub" },
        { name: "url", label: "URL", placeholder: "https://github.com" },
      ],
      onSubmit: async ({ title, url }, inputs) => {
        if (!title) {
          showModalError("Escreve um nome para o link.");
          inputs.title.focus();
          return;
        }
        if (!url) {
          showModalError("Escreve o URL do site.");
          inputs.url.focus();
          return;
        }
        const res = await api().create_link(title, url, state.currentFolderId);
        if (!res.ok) {
          showModalError(res.error || "Erro ao guardar link.");
          return;
        }
        closeModal();
        await loadDirectory(state.currentFolderId, false);
        selectItem({ type: "link", id: res.link.id });
        showToast(`Link "${res.link.title}" guardado.`);
      },
    });
  }

  function openEditLinkModal(link) {
    openFormModal({
      title: "Editar Link",
      submitLabel: "Guardar",
      fields: [
        { name: "title", label: "Nome", value: link.title, placeholder: "Nome" },
        { name: "url", label: "URL", value: link.url, placeholder: "https://..." },
      ],
      onSubmit: async ({ title, url }, inputs) => {
        if (!title) {
          showModalError("O nome do link não pode estar vazio.");
          inputs.title.focus();
          return;
        }
        if (!url) {
          showModalError("O URL do link não pode estar vazio.");
          inputs.url.focus();
          return;
        }
        const res = await api().update_link(link.id, title, url);
        if (!res.ok) {
          showModalError(res.error || "Erro ao atualizar link.");
          return;
        }
        closeModal();
        await loadDirectory(state.currentFolderId, false);
        selectItem({ type: "link", id: link.id });
        showToast("Link atualizado.");
      },
    });
  }

  function openDeleteLinkModal(link) {
    openFormModal({
      title: "Apagar Link",
      submitLabel: "Apagar",
      danger: true,
      fields: [],
      message: `Tens a certeza de que queres apagar o link "${link.title}"?\n\nEsta ação não pode ser desfeita.`,
      onSubmit: async () => {
        const res = await api().delete_link(link.id);
        if (!res.ok) {
          showModalError(res.error || "Erro ao apagar link.");
          return;
        }
        closeModal();
        await loadDirectory(state.currentFolderId, false);
        showToast(`Link "${link.title}" apagado.`);
      },
    });
  }

  // ==========================================================================
  // Eventos Globais (Rato e Teclado)
  // ==========================================================================

  function setupGlobalEvents() {
    els.btnBack.addEventListener("click", goBack);
    els.btnNewFolder.addEventListener("click", openNewFolderModal);

    // Clique esquerdo no fundo branco: limpar seleção e fechar menu
    els.files.addEventListener("click", () => {
      closeContextMenu();
      selectItem(null);
    });

    // Clique direito no fundo branco: menu flutuante (Nova Pasta, Criar Link)
    els.files.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      selectItem(null);
      openContextMenu(e.clientX, e.clientY, [
        { label: "Nova Pasta", action: openNewFolderModal },
        { label: "Criar Link", action: openNewLinkModal },
      ]);
    });

    // Fecha menu de contexto ao clicar fora ou redimensionar
    document.addEventListener("click", (e) => {
      if (!els.contextMenu.contains(e.target)) {
        closeContextMenu();
      }
    });
    window.addEventListener("resize", closeContextMenu);
    window.addEventListener("blur", closeContextMenu);

    // Fechar modal clicando fora da caixa
    els.modalBackdrop.addEventListener("click", (e) => {
      if (e.target === els.modalBackdrop) {
        closeModal();
      }
    });

    // Atalhos de teclado: Ctrl+C, Enter, Escape, Alt+Left
    document.addEventListener("keydown", (e) => {
      if (state.modalOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          closeModal();
        }
        return;
      }

      const activeTag = document.activeElement
        ? document.activeElement.tagName.toLowerCase()
        : "";
      const inInput = activeTag === "input" || activeTag === "textarea";

      if (e.key === "Escape") {
        closeContextMenu();
        selectItem(null);
        return;
      }

      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        goBack();
        return;
      }

      if (!inInput && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
        const selectedLink = getSelectedLink();
        if (selectedLink) {
          e.preventDefault();
          copyLinkUrl(selectedLink.url);
        }
        return;
      }

      if (!inInput && e.key === "Enter" && state.selected) {
        e.preventDefault();
        if (state.selected.type === "parent" || state.selected.type === "folder") {
          loadDirectory(state.selected.id, true);
        } else if (state.selected.type === "link") {
          const link = getSelectedLink();
          if (link) openLinkInBrowser(link.url);
        }
      }
    });
  }

  // ==========================================================================
  // Inicialização com pywebview
  // ==========================================================================

  async function init() {
    setupGlobalEvents();
    if (api()) {
      await loadDirectory(null, false);
    } else {
      window.addEventListener(
        "pywebviewready",
        async () => {
          await loadDirectory(null, false);
        },
        { once: true }
      );
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
