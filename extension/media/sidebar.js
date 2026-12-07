// Nomos sidebar webview: Current file card + interactive Findings explorer with instant search and pill filters.
(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById("app");

  const PAGE_SIZE = 50;
  let data = null;
  let activeTab = "file";
  let levelFilter = "all";
  let showInfo = false;
  let highMedOnly = false;
  let gitOnly = false;
  let groupBy = "file";
  let query = "";
  let visibleLimit = PAGE_SIZE;
  let searchTimer = null;
  const collapsed = new Set();
  const expandedWhy = new Set();

  function el(tag, attrs, parent, text) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === "class") node.className = v;
        else node.setAttribute(k, String(v));
      }
    }
    if (text !== undefined) node.textContent = String(text);
    if (parent) parent.appendChild(node);
    return node;
  }

  function fill(template, value) {
    return String(template || "").replace("{0}", String(value));
  }

  function findingKey(f) {
    return `${f.file}:${f.startLine}:${f.ruleId}:${f.message}`;
  }

  function openFinding(f) {
    vscode.postMessage({
      type: "open",
      root: f.root,
      file: f.file,
      startLine: f.startLine,
      startColumn: f.startColumn,
      endLine: f.endLine,
      endColumn: f.endColumn,
    });
  }

  function renderFindingCard(parent, f, S, showFile) {
    const key = findingKey(f);
    const card = el("div", { class: `finding level-${f.level}` }, parent);
    card.addEventListener("click", () => openFinding(f));

    const top = el("div", { class: "finding-top" }, card);
    el("span", { class: "rule-id" }, top, f.ruleId);
    el("span", { class: "rule-title", title: f.ruleTitle }, top, f.ruleTitle);
    el("span", { class: "conf" }, top, f.confidenceLabel);

    el("div", { class: "finding-msg" }, card, f.message);

    if (expandedWhy.has(key) && f.explanation) {
      el("div", { class: "finding-exp" }, card, f.explanation);
    }

    const foot = el("div", { class: "finding-foot" }, card);
    const loc = showFile ? `${f.shortFile}:${f.startLine}` : `:${f.startLine}`;
    el("span", { class: "finding-loc", title: `${f.file}:${f.startLine}` }, foot, loc);
    const footActions = el("span", { class: "foot-actions" }, foot);
    if (S.copyAi) {
      const copyBtn = el("button", { class: "why-btn", type: "button", title: S.copyAiTip }, footActions, S.copyAi);
      copyBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        vscode.postMessage({ type: "copyAi", finding: f });
      });
    }
    if (S.askAi) {
      const askBtn = el("button", { class: "why-btn", type: "button", title: S.askAiTip }, footActions, S.askAi);
      askBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        vscode.postMessage({ type: "askAi", finding: f });
      });
    }
    if (f.explanation) {
      const why = el("button", { class: "why-btn", type: "button" }, footActions, expandedWhy.has(key) ? S.hideWhy : S.why);
      why.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (expandedWhy.has(key)) expandedWhy.delete(key);
        else expandedWhy.add(key);
        render();
      });
    }
  }

  function filterBase(list) {
    return list.filter((f) => {
      if (!showInfo && f.severity === "info") return false;
      if (highMedOnly && f.confidence === "low") return false;
      if (gitOnly && !f.inGitChanges) return false;
      return true;
    });
  }

  function filterList(list) {
    const q = query.trim().toLowerCase();
    return filterBase(list).filter((f) => {
      if (levelFilter !== "all" && f.level !== levelFilter) return false;
      if (!q) return true;
      return f.message.toLowerCase().includes(q)
        || f.ruleId.toLowerCase().includes(q)
        || f.ruleTitle.toLowerCase().includes(q)
        || f.file.toLowerCase().includes(q)
        || f.module.toLowerCase().includes(q);
    });
  }

  function groupKeyOf(f) {
    if (groupBy === "module") return f.module || f.shortFile;
    if (groupBy === "rule") return `${f.ruleId} · ${f.ruleTitle}`;
    if (groupBy === "category") return f.category;
    return f.shortFile;
  }

  function render() {
    if (!data) return;
    const S = data.strings;
    const activeEl = document.activeElement;
    const keepSearchFocus = activeEl && activeEl.id === "nomos-search";
    const selStart = keepSearchFocus ? activeEl.selectionStart : null;

    app.textContent = "";

    if (!data.analyzed) {
      const empty = el("div", { class: "empty-card" }, app);
      el("p", {}, empty, S.welcome);
      const packs = data.onboarding?.packs ?? [];
      if (packs.length) {
        const sec = el("div", { class: "pack-section" }, empty);
        el("div", { class: "pack-title" }, sec, S.detectedLanguages);
        const list = el("div", { class: "pack-list" }, sec);
        for (const pack of packs) {
          const row = el("div", { class: "pack-row" }, list);
          el("span", { class: "pack-langs", title: pack.id }, row, pack.languages.join(", "));
          if (pack.installed) {
            el("span", { class: "pack-ready" }, row, `✓ ${S.packReady}`);
          } else {
            const inst = el("button", { class: "btn btn-secondary btn-xs", type: "button", title: pack.id }, row, S.install);
            inst.addEventListener("click", () => vscode.postMessage({ type: "installPack", packId: pack.id }));
          }
        }
        if (packs.every((p) => !p.installed)) {
          el("p", {}, sec, S.installPacksHint);
        }
      }
      const btn = el("button", { class: "btn btn-primary", type: "button" }, empty, S.analyze);
      btn.addEventListener("click", () => vscode.postMessage({ type: "analyze" }));
      return;
    }

    if (data.stale) {
      const stale = el("div", { class: "stale-row" }, app);
      el("span", {}, stale, S.staleNotice);
      const upd = el("button", { class: "btn btn-primary", type: "button" }, stale, S.updateChanged);
      upd.addEventListener("click", () => vscode.postMessage({ type: "analyzeChanged" }));
    }

    // Current file card
    const fc = el("div", { class: "file-card" }, app);
    const cf = data.currentFile;
    if (!cf) {
      el("div", { class: "file-sub" }, fc, S.openFileHint);
      const actions = el("div", { class: "actions" }, fc);
      el("button", { class: "btn btn-secondary", type: "button" }, actions, S.graph)
        .addEventListener("click", () => vscode.postMessage({ type: "showGraph" }));
    } else {
      const head = el("div", { class: "file-head" }, fc);
      const left = el("div", { style: "min-width:0;flex:1" }, head);
      el("div", { class: "file-name", title: cf.file }, left, cf.name);
      const subParts = [cf.moduleName || cf.module, cf.moduleMetrics].filter(Boolean);
      if (subParts.length) el("div", { class: "file-sub", title: cf.module || cf.file }, left, subParts.join(" · "));
      el("span", { class: "lang-badge" }, head, cf.language);

      if (cf.inCycle && cf.module) {
        const cyc = el("div", { class: "cycle-banner", title: S.showOnGraph }, fc);
        el("span", {}, cyc, `⚠ ${S.inCycle}`);
        el("span", {}, cyc, "→");
        cyc.addEventListener("click", () => vscode.postMessage({ type: "revealInGraph", language: cf.language, root: cf.root, module: cf.module }));
      }

      const stats = el("div", { class: "stats" }, fc);
      for (const [val, lbl] of [[cf.loc, S.loc], [cf.types, S.types], [cf.functions, S.functions]]) {
        const box = el("div", { class: "stat" }, stats);
        el("div", { class: "stat-val" }, box, val);
        el("div", { class: "stat-lbl" }, box, lbl);
      }

      if (cf.module) {
        const actions = el("div", { class: "actions" }, fc);
        el("button", { class: "btn btn-secondary", type: "button" }, actions, S.showOnGraph)
          .addEventListener("click", () => vscode.postMessage({ type: "revealInGraph", language: cf.language, root: cf.root, module: cf.module }));
        if (data.hasScore) {
          el("button", { class: "btn btn-secondary", type: "button" }, actions, S.openScore)
            .addEventListener("click", () => vscode.postMessage({ type: "openScore", language: cf.language, root: cf.root, module: cf.module }));
        }
      }
    }

    // Tabs: This file vs All findings
    if (!cf && activeTab === "file") activeTab = "all";
    const tabs = el("div", { class: "tabs" }, app);
    const fileCount = cf ? filterBase(cf.findings).length : 0;
    const allCount = filterBase(data.findings).length;
    for (const [id, label, count] of [["file", S.tabFile, fileCount], ["all", S.tabAll, allCount]]) {
      const btn = el("button", { class: `tab${activeTab === id ? " active" : ""}`, type: "button" }, tabs);
      el("span", {}, btn, label);
      el("span", { class: "tab-count" }, btn, count);
      btn.addEventListener("click", () => {
        activeTab = id;
        visibleLimit = PAGE_SIZE;
        render();
      });
    }

    if (data.delta && (data.delta.added > 0 || data.delta.resolved > 0)) {
      const bar = el("div", { class: "delta-bar" }, app);
      if (data.delta.added > 0) el("span", { class: "delta-add" }, bar, fill(S.added, data.delta.added));
      if (data.delta.resolved > 0) el("span", { class: "delta-fix" }, bar, fill(S.resolved, data.delta.resolved));
    }

    // Search + filter pills
    const controls = el("div", { class: "controls" }, app);
    const search = el("input", { id: "nomos-search", class: "search", type: "search", placeholder: S.searchPlaceholder, value: query }, controls);
    search.addEventListener("input", () => {
      query = search.value;
      visibleLimit = PAGE_SIZE;
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        searchTimer = null;
        render();
      }, 120);
    });

    const filterRow = el("div", { class: "filter-row" }, controls);
    for (const [lvl, label] of [["all", S.all], ["error", S.errors], ["warning", S.warnings], ["note", S.notes]]) {
      const p = el("button", { class: `pill${levelFilter === lvl ? " active" : ""}`, type: "button" }, filterRow, label);
      p.addEventListener("click", () => {
        levelFilter = lvl;
        visibleLimit = PAGE_SIZE;
        render();
      });
    }

    if (activeTab === "all") {
      const sel = el("select", { class: "group-select" }, filterRow);
      for (const [val, label] of [["file", S.groupFile], ["module", S.groupModule], ["rule", S.groupRule], ["category", S.groupCategory]]) {
        const opt = el("option", { value: val }, sel, label);
        if (val === groupBy) opt.selected = true;
      }
      sel.addEventListener("change", () => {
        groupBy = sel.value;
        visibleLimit = PAGE_SIZE;
        render();
      });
    }

    const extraRow = el("div", { class: "filter-row" }, controls);
    const confPill = el("button", { class: `pill${highMedOnly ? " active" : ""}`, type: "button" }, extraRow, S.highMedConfidence);
    confPill.addEventListener("click", () => {
      highMedOnly = !highMedOnly;
      visibleLimit = PAGE_SIZE;
      render();
    });
    if (data.gitAvailable) {
      const gitPill = el("button", { class: `pill${gitOnly ? " active" : ""}`, type: "button" }, extraRow, S.gitChangesOnly);
      gitPill.addEventListener("click", () => {
        gitOnly = !gitOnly;
        visibleLimit = PAGE_SIZE;
        render();
      });
    }
    const source = activeTab === "file" ? (cf ? cf.findings : []) : data.findings;
    const infoCount = source.filter((f) => f.severity === "info").length;
    if (infoCount > 0 || showInfo) {
      const infoPill = el("button", { class: `pill${showInfo ? " active" : ""}`, type: "button" }, extraRow, fill(S.showInfoPatterns, infoCount));
      infoPill.addEventListener("click", () => {
        showInfo = !showInfo;
        visibleLimit = PAGE_SIZE;
        render();
      });
    }

    // Findings list (paginated to keep DOM fast on large repositories)
    const visible = filterList(source);
    const page = visible.slice(0, visibleLimit);
    const remaining = visible.length - page.length;
    const list = el("div", { class: "list" }, app);

    if (!visible.length) {
      const hasActiveFilter = Boolean(query) || levelFilter !== "all" || highMedOnly || gitOnly;
      el("div", { class: "muted" }, list, activeTab === "file" && !hasActiveFilter ? S.noFileFindings : S.noFindings);
    } else if (activeTab === "file") {
      for (const f of page) renderFindingCard(list, f, S, false);
    } else {
      const groups = new Map();
      for (const f of page) {
        const k = groupKeyOf(f);
        let arr = groups.get(k);
        if (!arr) groups.set(k, (arr = []));
        arr.push(f);
      }
      for (const [gKey, items] of groups) {
        const isClosed = collapsed.has(gKey);
        const head = el("div", { class: "group-head" }, list);
        el("span", {}, head, `${isClosed ? "▸" : "▾"} ${gKey}`);
        el("span", {}, head, items.length);
        head.addEventListener("click", () => {
          if (collapsed.has(gKey)) collapsed.delete(gKey);
          else collapsed.add(gKey);
          render();
        });
        if (!isClosed) {
          const box = el("div", { class: "group-items" }, list);
          for (const f of items) renderFindingCard(box, f, S, groupBy !== "file");
        }
      }
    }

    if (remaining > 0) {
      const more = el("button", { class: "btn btn-secondary show-more", type: "button" }, list, fill(S.showMore, remaining));
      more.addEventListener("click", () => {
        visibleLimit += PAGE_SIZE;
        render();
      });
    }

    if (keepSearchFocus) {
      const next = document.getElementById("nomos-search");
      if (next) {
        next.focus();
        if (selStart !== null) next.setSelectionRange(selStart, selStart);
      }
    }
  }

  window.addEventListener("message", (event) => {
    const msg = event.data;
    if (msg.type === "sidebar:data" || msg.type === "sidebar") {
      data = msg.data;
      visibleLimit = PAGE_SIZE;
      render();
    } else if (msg.type === "sidebar:file" && data) {
      data = { ...data, currentFile: msg.currentFile };
      if (activeTab === "file") visibleLimit = PAGE_SIZE;
      render();
    }
  });
  vscode.postMessage({ type: "ready" });
})();
