// Draws the directed layered dependency graph (D-070). Everything shown comes from facts.
(function () {
  const vscode = acquireVsCodeApi();
  const svg = document.getElementById("graph");
  const info = document.getElementById("info");
  const ns = "http://www.w3.org/2000/svg";
  const bar = document.getElementById("bar");
  const legend = document.getElementById("legend");
  const colors = Number(legend.dataset.colors);
  const backModulesBtn = document.getElementById("backModules");
  const crumbEl = document.getElementById("crumb");
  const viewModeSelect = document.getElementById("viewMode");
  const typeGroupBySelect = document.getElementById("typeGroupBy");
  const displayMenu = document.getElementById("displayMenu");
  const displaySummary = document.getElementById("displaySummary");
  const dirGroup = document.getElementById("dirGroup");
  const dirButtons = [...document.querySelectorAll("button[data-dir]")];
  const dsmContainer = document.getElementById("dsm");
  const archContainer = document.getElementById("arch");
  const archPatternSelect = document.getElementById("archPattern");
  const archLinksToggle = document.getElementById("archLinksToggle");
  const archAllLinksCheck = document.getElementById("archAllLinks");
  const transitiveBox = document.getElementById("transitiveToggle");
  const transitiveCheck = document.getElementById("transitive");
  const hubsBox = document.getElementById("hubsToggle");
  const hubsCheck = document.getElementById("hubs");
  const egoSelect = document.getElementById("egoSelect");
  const relations = document.getElementById("relations");
  const searchInput = document.getElementById("search");
  let viewKind = "graph";
  let currentLevel = "module";
  let dsmState = null;
  let archState = null;
  let typeArchState = null;
  let archShowAllLinks = false;
  let externalPackages = {};
  let excludedCount = 0;
  const archExpandedFolders = new Set();
  const typeArchExpandedFiles = new Set();
  let hideTransitiveOn = false;
  let hiddenTransitiveCount = 0;
  let hideHubsOn = false;
  let hubCount = 0;
  let hiddenHubNodes = [];
  let hiddenHubEdges = [];
  let egoCenterId = null;
  let egoMode = "all";
  let view = { x: 0, y: 0, k: 1 };
  let searchQuery = "";
  let root;
  let marks = [];
  let links = [];
  let focused = false;
  let direction = "top-down";
  const isTD = () => direction === "top-down";
  // Focused level or inclusive range { from, to }, toggled from the legend or band headers (D-070).
  let levelRange = null;
  let hoveredId = null;
  let selectedId = null;
  let revealedModuleId = null;
  let revealedFile = null;
  let highlightFile = null;
  let spotlight = null;
  let bandItems = [];
  let layerButtons = [];
  // Kinds of links switched off in the legend; kept across redraws.
  const hidden = new Set();
  // Texts come from the host with the data, in the interface language (src/ui/graphStrings.ts, D-052).
  let S = null;
  // Fills a template: {n} is argument n, {n|one|few|many} a word form for the number in argument n (spec/l10n.md).
  const fmt = (template, ...args) => template.replace(/\{\{|\}\}|\{(\d+)(?:\|([^{}]*))?\}/g, (whole, index, forms) => {
    if (whole === "{{") return "{";
    if (whole === "}}") return "}";
    const value = args[Number(index)];
    if (value === undefined) return whole;
    if (forms === undefined) return String(value);
    const n = Number(value);
    const m = Math.abs(n) % 100;
    const form = !Number.isInteger(n) ? 1 : m % 10 === 1 && m !== 11 ? 0 : m % 10 >= 2 && m % 10 <= 4 && (m < 12 || m > 14) ? 1 : 2;
    return forms.split("|")[form] ?? "";
  });
  // How a link reads from each end; its kind shows in the line (CSS), its direction in a fin.
  const kindOf = (kind) => S.kinds[kind] ?? { name: kind, out: kind, in: fmt(S.otherFrom, kind) };
  // Above this many nodes labels appear only near the pointer until the view is zoomed in.
  const CROWDED = 60;
  // Above this many named lines the names appear only on the links of the node under the pointer.
  const NAMED = 12;
  // Distance between layers and nodes along the main and cross axes for both orientations (D-070).
  const COLUMN = 210;
  const ROW = 50;
  const LAYER_TD = 135;
  const COL_TD = 190;
  const LARGEST = 15;
  const LABEL_ROOM = ROW - 2 * LARGEST - 4;
  // Distance between the lanes of links that leave one side of a node, and the most they may spread in total.
  const LANE = 14;
  const LANES_SPREAD = 3 * ROW;
  // Space a waypoint of a long link takes in its layer: room for its line and a gap to the next one.
  const WAYPOINT = 18;
  const WAYPOINT_TD = 24;
  // UML classes (spec/structure.md): boxes keep their size in the diagram, like a drawing, and take the room they need.
  const BOX_GAP_X = 110;
  const BOX_GAP_Y = 34;
  const BOX_PAD = 7;
  const BOX_LINE = 15;
  const BOX_MIN = 90;
  const BOX_MAX = 380;
  // A compartment longer than this shows its first lines and "+N" for the rest.
  const BOX_ROWS = 8;
  let umlOn = false;
  let boxes = [];
  // The compact view (D-064): links of several kinds between two nodes are one line, a bundle, that opens on a click;
  // links of one kind both ways are one line with an arrow each way; lines from the types of the focused module to another
  // module meet in a trunk; the host folds modules into folders.
  const compactBox = document.getElementById("compactToggle");
  const compactCheck = document.getElementById("compact");
  const foldButton = document.getElementById("fold");
  let compactOn = true;
  // An installed extension takes double clicks on nodes (D-065): a single click then waits out the double click's pause.
  let inspectOn = false;
  let pendingClick;
  const DOUBLE_CLICK_MS = 250;
  function clicked(action) {
    clearTimeout(pendingClick);
    if (inspectOn) pendingClick = setTimeout(action, DOUBLE_CLICK_MS);
    else action();
  }
  function inspect(node) {
    clearTimeout(pendingClick);
    if (inspectOn && node.role !== "folder") vscode.postMessage({ type: "inspect", language: node.language, role: node.role, id: node.id });
  }
  // Bundles the person opened, by pair of nodes; Escape closes them all.
  const expanded = new Set();
  // A trunk gathers at least TRUNK_MIN lines that reach one side of a module, TRUNK before the module.
  const TRUNK_MIN = 3;
  const TRUNK = 70;
  // What the lines are drawn from: a switch in the legend or an opened bundle redraws the lines, not the layout.
  let scene = null;
  let nodeItems = [];
  let linkItems = [];
  // Room a node takes along the cross axis (within a layer) and along the main axis (layer thickness).
  const crossOf = (node) => isTD()
    ? (node.waypoint ? WAYPOINT_TD : node.box ? node.box.w + BOX_GAP_X * 0.55 : COL_TD)
    : (node.waypoint ? WAYPOINT : node.box ? node.box.h + BOX_GAP_Y : ROW);
  const mainOf = (node) => isTD()
    ? (node.box ? node.box.h + BOX_GAP_Y + 55 : LAYER_TD)
    : (node.box ? node.box.w + BOX_GAP_X : COLUMN);
  const mainStep = () => (isTD() ? LAYER_TD : COLUMN);
  const crossStep = () => (isTD() ? COL_TD : ROW);
  const waypointStep = () => (isTD() ? WAYPOINT_TD : WAYPOINT);

  function element(name, attributes, parent) {
    const node = document.createElementNS(ns, name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    parent.appendChild(node);
    return node;
  }

  // Parts of the graph that share no edge, largest first; lone nodes are returned apart, they have no order to show.
  function components(nodes, around) {
    const seen = new Set();
    const groups = [];
    const lone = [];
    for (const start of nodes) {
      if (seen.has(start.id)) continue;
      seen.add(start.id);
      const members = [start];
      for (const member of members) {
        for (const next of around.get(member.id)) {
          if (!seen.has(next.id)) { seen.add(next.id); members.push(next); }
        }
      }
      if (members.length === 1) lone.push(start);
      else groups.push(members);
    }
    groups.sort((a, b) => b.length - a.length);
    return { groups, lone };
  }

  // Orders each column by the mean position of the neighbours, which removes most crossings.
  function orderColumns(columns, around) {
    const place = new Map();
    const remember = (column) => column.forEach((n, i) => place.set(n.id, i - (column.length - 1) / 2));
    columns.forEach(remember);
    const score = (node) => {
      const known = around.get(node.id).map((n) => place.get(n.id));
      return known.length ? known.reduce((sum, p) => sum + p, 0) / known.length : place.get(node.id);
    };
    for (let sweep = 0; sweep < 12; sweep++) {
      const order = sweep % 2 ? [...columns].reverse() : columns;
      for (const column of order) {
        const scores = new Map(column.map((n) => [n.id, score(n)]));
        column.sort((a, b) => scores.get(a.id) - scores.get(b.id));
        remember(column);
      }
    }
  }

  // Entry points at layer 0 (top in top-down, left in left-right), base dependencies at the far end (D-070).
  // A layer taller/wider than `limit` folds along the main axis, keeping its order.
  function placeGroup(members, around, limit, offset, tracks) {
    const columns = [];
    for (const node of members) (columns[node.layer] ??= []).push(node);
    const filled = columns.map((col, layer) => col && { layer, nodes: col }).filter(Boolean);
    orderColumns(filled.map((c) => c.nodes), around);
    const shape = (column) => {
      const real = column.filter((n) => !n.waypoint);
      const wide = Math.max(1, Math.ceil(real.length / limit));
      const cell = Math.max(crossStep(), ...real.map(crossOf));
      const extent = wide > 1 ? Math.ceil(real.length / wide) * cell : column.reduce((sum, n) => sum + crossOf(n), 0);
      return { wide, extent, cell, across: Math.max(mainStep(), ...real.map(mainOf)) };
    };
    const crossMax = Math.max(...filled.map((c) => shape(c.nodes).extent));
    for (const { layer, nodes: column } of filled) {
      const { wide, extent, cell } = shape(column);
      const track = tracks.get(layer);
      const first = offset + (crossMax - extent) / 2;
      if (wide > 1) {
        const real = column.filter((n) => !n.waypoint);
        const ways = column.filter((n) => n.waypoint);
        const subStep = (track.end - track.start) / wide;
        real.forEach((node, i) => {
          node._main = track.start + (i % wide + 0.5) * subStep;
          node._cross = first + (Math.floor(i / wide) + 0.5) * cell;
        });
        ways.forEach((node, i) => {
          node._main = track.start + subStep;
          node._cross = first + ((i + 0.5) * extent) / ways.length;
        });
        column.folded = true;
      } else {
        let pos = first;
        for (const node of column) {
          node._main = (track.start + track.end) / 2;
          node._cross = pos + crossOf(node) / 2;
          pos += crossOf(node);
        }
      }
    }
    straighten(filled.map((c) => c.nodes), around);
    return { crossSize: crossMax };
  }

  /**
   * Moves waypoints towards the line between their neighbours along the cross axis, so a long link runs straight and
   * its curve is symmetric, not bent wherever the ordering happened to put it.
   */
  function straighten(columns, around) {
    const mean = (node) => {
      const cs = around.get(node.id).map((n) => n._cross);
      return cs.reduce((sum, c) => sum + c, 0) / cs.length;
    };
    const gap = (a, b) => (crossOf(a) + crossOf(b)) / 2;
    const wp = waypointStep();
    for (let pass = 0; pass < 16; pass++) {
      for (const column of pass % 2 ? [...columns].reverse() : columns) {
        if (column.folded) continue;
        for (let i = 0; i < column.length; ) {
          if (!column[i].waypoint) { i++; continue; }
          let j = i;
          while (j < column.length && column[j].waypoint) j++;
          const run = column.slice(i, j);
          const above = column[i - 1], below = column[j];
          const cs = run.map(mean);
          const lo = above ? above._cross + gap(above, run[0]) : -Infinity;
          const hi = below ? below._cross - gap(below, run[run.length - 1]) : Infinity;
          const forward = () => {
            let limit = lo;
            for (let k = 0; k < cs.length; k++) {
              cs[k] = Math.max(cs[k], limit);
              limit = cs[k] + wp;
            }
          };
          forward();
          let limit = hi;
          for (let k = cs.length - 1; k >= 0; k--) {
            cs[k] = Math.min(cs[k], limit);
            limit = cs[k] - wp;
          }
          forward();
          run.forEach((node, k) => (node._cross = cs[k]));
          i = j;
        }
      }
    }
  }

  /**
   * A link that skips columns gets a waypoint in every column it crosses. Waypoints are ordered and placed like nodes,
   * so the link keeps a row of its own there instead of running through a node that happens to sit in its way.
   * Returns, per edge, the points it passes from its source to its target.
   */
  function addWaypoints(edges, index, all) {
    return edges.map((edge, i) => {
      const a = index.get(edge.from), b = index.get(edge.to);
      const route = [a];
      const step = a.layer > b.layer ? -1 : 1;
      for (let layer = a.layer + step; layer !== b.layer && Math.abs(a.layer - b.layer) > 1; layer += step) {
        const point = { id: `\u0000${i}:${layer}`, layer, waypoint: true };
        all.push(point);
        route.push(point);
      }
      route.push(b);
      return route;
    });
  }

  function layout(nodes, edges, aspect) {
    const index = new Map(nodes.map((n) => [n.id, n]));
    const all = [...nodes];
    const routes = addWaypoints(edges, index, all);
    const around = new Map(all.map((n) => [n.id, []]));
    for (const route of routes) {
      for (let i = 1; i < route.length; i++) {
        around.get(route[i - 1].id).push(route[i]);
        around.get(route[i].id).push(route[i - 1]);
      }
    }
    const { groups, lone } = components(all, around);
    const mean = (f) => nodes.reduce((sum, n) => sum + f(n), 0) / nodes.length;
    const effAspect = isTD() ? 1 / Math.max(aspect, 0.25) : aspect;
    const limit = umlOn
      ? Math.max(3, Math.round(Math.sqrt((nodes.length * mean(mainOf)) / (mean(crossOf) * effAspect))))
      : isTD()
        ? Math.max(8, Math.round(Math.sqrt(nodes.length * mainStep() / (crossStep() * effAspect))))
        : Math.max(12, Math.round(Math.sqrt(nodes.length * mainStep() / (crossStep() * effAspect))));

    // Shared layer tracks across all connected components so every node of layer k aligns in band k (D-070).
    const layerSpan = new Map();
    for (const group of groups) {
      const byLayer = new Map();
      for (const node of group) {
        if (!byLayer.has(node.layer)) byLayer.set(node.layer, []);
        byLayer.get(node.layer).push(node);
      }
      for (const [layer, col] of byLayer) {
        const real = col.filter((n) => !n.waypoint);
        const wide = Math.max(1, Math.ceil(real.length / limit));
        const across = Math.max(mainStep(), ...real.map(mainOf));
        layerSpan.set(layer, Math.max(layerSpan.get(layer) ?? 0, wide * across));
      }
    }
    const sortedLayers = [...layerSpan.keys()].sort((a, b) => a - b);
    const tracks = new Map();
    let mainCursor = 0;
    for (const layer of sortedLayers) {
      const span = layerSpan.get(layer);
      tracks.set(layer, { layer, start: mainCursor, end: mainCursor + span });
      mainCursor += span;
    }

    let crossCursor = 0;
    const crossGap = isTD() ? COL_TD * 0.6 : ROW;
    for (const group of groups) {
      const size = placeGroup(group, around, limit, crossCursor, tracks);
      crossCursor += size.crossSize + crossGap;
    }
    const groupCrossExtent = Math.max(crossCursor - (groups.length ? crossGap : 0), crossStep() * 3);

    // Project (main, cross) to (x, y) for all connected nodes and waypoints.
    for (const group of groups) {
      for (const node of group) {
        node.x = isTD() ? node._cross : node._main;
        node.y = isTD() ? node._main : node._cross;
      }
    }

    // Stretch short left-right graphs vertically to use the page height; top-down already balances naturally.
    if (!isTD() && !umlOn && groups.length) {
      const connected = groups.flat();
      const ys = connected.map((n) => n.y);
      const tall = Math.max(...ys) - Math.min(...ys) + ROW;
      const stretch = Math.min(3, (mainCursor + COLUMN / 2) / aspect / tall);
      if (stretch > 1) {
        for (const node of connected) node.y *= stretch;
        crossCursor *= stretch;
      }
    }

    // Build visual band rectangles for connected layers.
    const bands = [];
    if (groups.length) {
      const connected = groups.flat();
      const padLo = isTD() ? 90 : 40;
      const padHi = isTD() ? 40 : 30;
      const crossMin = Math.min(...connected.map((n) => (isTD() ? n.x : n.y))) - (isTD() ? COL_TD / 2 : ROW / 2) - padLo;
      const crossMax = Math.max(...connected.map((n) => (isTD() ? n.x : n.y))) + (isTD() ? COL_TD / 2 : ROW / 2) + padHi;
      for (const layer of sortedLayers) {
        const tr = tracks.get(layer);
        bands.push({ layer, start: tr.start, end: tr.end, crossStart: crossMin, crossEnd: crossMax });
      }
    }

    // Standalone nodes (no links) sit in a dedicated band after the connected graph.
    let loneBand = null;
    if (lone.length) {
      const across = Math.max(isTD() ? COL_TD : COLUMN, ...lone.map((n) => (n.box ? n.box.w + BOX_GAP_X * 0.6 : isTD() ? COL_TD : COLUMN)));
      const cell = Math.max(isTD() ? LAYER_TD * 0.75 : ROW, ...lone.map((n) => (n.box ? n.box.h + BOX_GAP_Y : isTD() ? LAYER_TD * 0.75 : ROW)));
      const span = isTD() ? Math.max(groupCrossExtent, across * 4) : Math.max(mainCursor, COLUMN * 4);
      const perRow = Math.max(1, Math.floor(span / across));
      const baseTop = isTD() ? mainCursor + (groups.length ? 30 : 0) : (groups.length ? crossCursor + ROW : 0);
      const baseLeft = isTD() && bands.length ? bands[0].crossStart + 50 : 0;
      lone.forEach((node, i) => {
        node.lone = true;
        node.x = baseLeft + (i % perRow + 0.5) * across;
        node.y = baseTop + (Math.floor(i / perRow) + 0.5) * cell;
      });
      const rowsUsed = Math.ceil(lone.length / perRow);
      loneBand = {
        standalone: true,
        x: Math.min(...lone.map((n) => n.x)) - across / 2,
        y: baseTop,
        w: Math.max(perRow * across, bands.length && isTD() ? bands[0].crossEnd - bands[0].crossStart : mainCursor),
        h: rowsUsed * cell,
      };
    }

    return { index, routes, bands, loneBand };
  }

  function polygon(x, y, r, corners, turn) {
    const points = [];
    for (let i = 0; i < corners; i++) {
      const angle = turn + (i * 2 * Math.PI) / corners;
      points.push(`${x + r * Math.cos(angle)} ${y + r * Math.sin(angle)}`);
    }
    return `M${points.join("L")}Z`;
  }

  function roundSquare(x, y, r) {
    const side = r * 0.9, corner = r * 0.4;
    return `M${x - side + corner} ${y - side}H${x + side - corner}Q${x + side} ${y - side} ${x + side} ${y - side + corner}V${y + side - corner}Q${x + side} ${y + side} ${x + side - corner} ${y + side}H${x - side + corner}Q${x - side} ${y + side} ${x - side} ${y + side - corner}V${y - side + corner}Q${x - side} ${y - side} ${x - side + corner} ${y - side}Z`;
  }

  function shapePath(shape, x, y, r) {
    switch (shape) {
      case "triangle": return polygon(x, y, r * 1.2, 3, -Math.PI / 2);
      case "diamond": return polygon(x, y, r * 1.25, 4, 0);
      case "square": return polygon(x, y, r * 1.2, 4, Math.PI / 4);
      case "rounded": return roundSquare(x, y, r);
      case "hexagon": return polygon(x, y, r * 1.1, 6, 0);
      case "pentagon": return polygon(x, y, r * 1.1, 5, -Math.PI / 2);
      case "dot": return `M${x - r / 2} ${y}a${r / 2} ${r / 2} 0 1 0 ${r} 0a${r / 2} ${r / 2} 0 1 0 ${-r} 0Z`;
      default: return `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
    }
  }

  function radius(node) {
    return 5 + Math.min(6, Math.sqrt(Math.max(node.size, 1)) / 3);
  }

  // A compact filled arrowhead pointing along (ux, uy) (D-070).
  function arrowPath(tip, ux, uy, length) {
    const width = length * 0.52;
    const bx = tip.x - ux * length, by = tip.y - uy * length;
    const nx = tip.x - ux * length * 0.78, ny = tip.y - uy * length * 0.78;
    return `M${tip.x} ${tip.y}L${bx - uy * width} ${by + ux * width}L${nx} ${ny}L${bx + uy * width} ${by - ux * width}Z`;
  }

  // ---- UML classes -----------------------------------------------------------------------------------------------

  const measure = document.createElement("canvas").getContext("2d");
  const codeFont = () => getComputedStyle(document.body).getPropertyValue("--vscode-editor-font-family").trim() || "monospace";

  // Cuts a line to the widest box with an ellipsis; the tooltip of the class keeps the whole text.
  function fit(text, font, room) {
    measure.font = font;
    if (measure.measureText(text).width <= room) return text;
    let cut = text.length;
    while (cut > 1 && measure.measureText(text.slice(0, cut) + "…").width > room) cut--;
    return text.slice(0, cut) + "…";
  }

  // A compartment of at most BOX_ROWS lines: the first ones and "+N" for the rest.
  function compartment(members) {
    if (members.length <= BOX_ROWS) return members;
    return [...members.slice(0, BOX_ROWS - 1), { text: `+${members.length - BOX_ROWS + 1}`, more: true }];
  }

  /** Size and lines of a class box: a header with the stereotype and name, then attributes and operations. */
  function classBox(c) {
    const code = `11px ${codeFont()}`;
    const head = `600 12px ${codeFont()}`;
    const lines = [];
    let y = BOX_PAD;
    if (c.stereotype) { lines.push({ text: `«${c.stereotype}»`, y: (y += BOX_LINE), cls: "stereotype", font: code }); }
    lines.push({ text: c.name, y: (y += BOX_LINE), cls: `name${c.isAbstract ? " abstract" : ""}`, font: head });
    const header = (y += BOX_PAD);
    const separators = [];
    for (const part of [c.attributes, c.operations]) {
      if (!part.length) continue;
      separators.push(y);
      y += BOX_PAD / 2;
      for (const m of compartment(part)) {
        const cls = m.more ? "more" : `${m.isStatic ? "static" : ""}${m.isAbstract ? " abstract" : ""}`.trim();
        lines.push({ text: m.text, y: (y += BOX_LINE), cls: `member ${cls}`, font: code, member: m.more ? undefined : m });
      }
      y += BOX_PAD;
    }
    measure.font = head;
    let w = BOX_MIN;
    for (const line of lines) {
      measure.font = line.font;
      w = Math.max(w, measure.measureText(line.text).width + 2 * BOX_PAD + 2);
    }
    w = Math.min(Math.ceil(w), BOX_MAX);
    for (const line of lines) line.text = fit(line.text, line.font, w - 2 * BOX_PAD);
    return { w, h: Math.max(y, header), header, lines, separators };
  }

  function drawClass(node, parent, open) {
    const { w, h, header, lines, separators } = node.box;
    const layer = Math.min(node.layer, colors - 1);
    const g = element("g", { class: `class${node.cycle ? " cycle" : ""}`, transform: `translate(${node.x - w / 2} ${node.y - h / 2})` }, parent);
    element("rect", { class: `box box-${layer}`, width: w, height: h, rx: 3 }, g);
    element("path", { class: `band layer-${layer}`, d: `M0 ${header}V3Q0 0 3 0H${w - 3}Q${w} 0 ${w} 3V${header}Z` }, g);
    for (const y of separators) element("path", { class: `separator box-${layer}`, d: `M0 ${y}H${w}` }, g);
    for (const line of lines) {
      // An operation with a place is its own target: its line opens the method, the rest of the box opens the class.
      const at = line.member?.file ? line.member : undefined;
      if (at) {
        const row = element("rect", { class: "row", x: 1, y: line.y - BOX_LINE + 1, width: w - 2, height: BOX_LINE }, g);
        element("title", {}, row).textContent = line.member.text;
        row.addEventListener("click", (event) => {
          event.stopPropagation();
          open({ file: at.file, line: at.line });
        });
      }
      const centred = !line.cls.startsWith("member");
      const text = element("text", { class: line.cls, x: centred ? w / 2 : BOX_PAD, y: line.y - 3.5 }, g);
      text.textContent = line.text;
    }
    const c = node.uml;
    element("title", {}, g).textContent = [`${node.id} (${node.kind})`, ...c.attributes.map((m) => m.text), ...c.operations.map((m) => m.text)].join("\n");
    return g;
  }

  // The end of a UML relation (spec/structure.md): a hollow triangle at the general type, a filled diamond at the owner
  // of an embedded part, an open arrow at the target of an association or dependency. Sizes are those of the drawing.
  function relationMarks(kind, start, su, end, eu, scale = 1) {
    const marks = [];
    const at = (p, u, along, across) => `${p.x - u.x * along - u.y * across} ${p.y - u.y * along + u.x * across}`;
    const size = 11 * scale, half = 6 * scale;
    if (kind === "uml-generalization" || kind === "uml-realization") {
      marks.push({ d: `M${end.x} ${end.y}L${at(end, eu, size, half)}L${at(end, eu, size, -half)}Z`, cls: "hollow" });
    } else if (kind === "uml-embed") {
      const back = { x: -su.x, y: -su.y };
      marks.push({ d: `M${start.x} ${start.y}L${at(start, back, size * 0.8, half * 0.8)}L${at(start, back, size * 1.6, 0)}L${at(start, back, size * 0.8, -half * 0.8)}Z`, cls: "solid" });
    }
    if (kind === "uml-association" || kind === "uml-dependency") {
      marks.push({ d: `M${at(end, eu, size, half)}L${end.x} ${end.y}L${at(end, eu, size, -half)}`, cls: "open" });
    }
    return marks;
  }

  function unit(dx, dy) {
    const length = Math.hypot(dx, dy) || 1;
    return { x: dx / length, y: dy / length };
  }

  function apply() {
    root.setAttribute("transform", `translate(${view.x} ${view.y}) scale(${view.k})`);
    // Zooming out moves nodes closer but keeps them and their labels readable.
    const size = 1 / Math.min(view.k, 1);
    root.classList.toggle("quiet", marks.length > CROWDED && view.k < 1);
    for (const { node, circle, ring, label } of marks) {
      const r = node.role === "module" && focused ? LARGEST : Math.min(radius(node) * size, LARGEST);
      node.r = r;
      circle.setAttribute("d", shapePath(node.shape, node.x, node.y, r));
      circle.setAttribute("data-r", r);
      const emphasized = node.cycle || node.id === selectedId || Boolean(highlightFile && node.file === highlightFile);
      circle.setAttribute("stroke-width", (emphasized ? 3 : 1) * size);
      if (ring) {
        ring.setAttribute("d", shapePath(node.shape, node.x, node.y, r + 3.5 * size));
        ring.setAttribute("stroke-width", 1.5 * size);
      }
      // The label sits under the node; its size stops growing where it would reach the node of the next row.
      const font = Math.min(12 * size, LABEL_ROOM);
      label.setAttribute("x", node.x);
      label.setAttribute("y", node.y + r + font);
      label.setAttribute("font-size", font);
    }
    if (spotlight?.node) {
      const n = spotlight.node;
      const r = (n.r ?? LARGEST) + 5 * size;
      const pathD = shapePath(n.shape, n.x, n.y, r);
      spotlight.ring.setAttribute("d", pathD);
      spotlight.ring.setAttribute("stroke-width", 2.2 * size);
      spotlight.beacon.setAttribute("d", pathD);
      spotlight.beacon.setAttribute("stroke-width", 2.5 * size);
    }
    for (const item of bandItems) {
      if (item.label) item.label.setAttribute("font-size", Math.min(11 * size, 16));
    }
    for (const { fins, badge, via, viaAt } of links) {
      const length = 7.5 * size;
      for (const { el, at, ux, uy } of fins) el.setAttribute("d", arrowPath({ x: at.x + (ux * length) / 2, y: at.y + (uy * length) / 2 }, ux, uy, length));
      if (badge) {
        badge.circle.setAttribute("r", Math.min(7 * size, LARGEST));
        badge.label.setAttribute("font-size", Math.min(9 * size, LABEL_ROOM));
      }
      if (!via) continue;
      const { at: mid, ux, uy } = viaAt;
      // The name runs along the line, on its upper side, and is never upside down.
      let angle = (Math.atan2(uy, ux) * 180) / Math.PI;
      if (angle > 90) angle -= 180;
      if (angle < -90) angle += 180;
      const turn = (angle * Math.PI) / 180;
      const gap = 3 * size;
      const x = mid.x + Math.sin(turn) * gap, y = mid.y - Math.cos(turn) * gap;
      via.setAttribute("x", x);
      via.setAttribute("y", y);
      via.setAttribute("font-size", Math.min(8.5 * size, LABEL_ROOM));
      via.setAttribute("transform", `rotate(${angle} ${x} ${y})`);
    }
  }

  function setKind(kind, shown) {
    if (shown) hidden.delete(kind);
    else hidden.add(kind);
    // A hidden kind leaves a bundle, which may then be a single link: the lines are drawn again.
    drawLinks();
  }

  function updateEgoUI() {
    const activeNodeId = egoCenterId ?? selectedId;
    const show = viewKind === "graph" && activeNodeId !== null;
    if (!egoSelect) return;
    egoSelect.hidden = !show;
    if (!show) return;
    egoSelect.value = egoMode;
  }

  function syncToolbarNav(lvl, activeMode, crumbText) {
    currentLevel = lvl;
    if (backModulesBtn) {
      backModulesBtn.hidden = lvl !== "type";
      backModulesBtn.textContent = S.backToModules;
      backModulesBtn.title = S.backToModulesHint;
    }
    if (crumbEl) {
      crumbEl.hidden = lvl !== "type" || !crumbText;
      crumbEl.textContent = crumbText || "";
      crumbEl.title = crumbText || "";
    }
    if (viewModeSelect) {
      viewModeSelect.title = S.viewModeHint;
      const opts = lvl === "type"
        ? [
            { value: "type-arch", label: S.viewTypeArchitecture },
            { value: "type-graph", label: S.viewTypeGraph },
            { value: "type-uml", label: S.viewTypeUml },
          ]
        : [
            { value: "architecture", label: S.viewArchitecture },
            { value: "graph", label: S.viewGraph },
            { value: "dsm", label: S.viewDsm },
          ];
      viewModeSelect.replaceChildren();
      for (const o of opts) {
        const opt = document.createElement("option");
        opt.value = o.value;
        opt.textContent = o.label;
        viewModeSelect.appendChild(opt);
      }
      viewModeSelect.value = activeMode;
    }
  }

  function updateDisplayMenuBadge() {
    if (!displayMenu || !displaySummary) return;
    const activeCount = (hideTransitiveOn ? 1 : 0) + (hideHubsOn ? 1 : 0);
    displayMenu.classList.toggle("has-active", activeCount > 0);
    displaySummary.textContent = activeCount > 0 ? `${S.displayMenu} (${activeCount})` : S.displayMenu;
    displaySummary.title = S.displayMenuHint;
  }

  function requestEgo(centerId, mode) {
    egoMode = mode;
    egoCenterId = mode === "all" ? null : centerId;
    vscode.postMessage({ type: "ego", egoMode: mode, egoCenter: egoCenterId ?? undefined });
  }

  // The links of one node, one line each, so that "who inherits, calls or uses whom" reads without following curves.
  function describe(node, graph) {
    const names = new Map(graph.nodes.map((n) => [n.id, n.label]));
    for (const h of hiddenHubNodes) names.set(h.id, h.label);
    const hubIds = new Set(hiddenHubNodes.map((h) => h.id));
    const lines = [];
    const allEdges = hiddenHubEdges.length ? [...graph.edges, ...hiddenHubEdges] : graph.edges;
    for (const edge of allEdges) {
      if (hidden.has(edge.kind)) continue;
      const outgoing = edge.from === node.id;
      if (!outgoing && edge.to !== node.id) continue;
      const other = outgoing ? edge.to : edge.from;
      const via = edge.via ?? (edge.label ? [`${edge.label}${edge.many ? " [*]" : ""}`] : undefined);
      const suffix = hubIds.has(other) ? ` [${S.utilityHubTag}]` : "";
      lines.push({ order: `${outgoing ? 0 : 1}${edge.kind}${names.get(other)}${edge.label ?? ""}`, verb: outgoing ? kindOf(edge.kind).out : kindOf(edge.kind).in, arrow: outgoing ? "→" : "←", name: `${names.get(other) ?? other}${suffix}`, via, weight: edge.weight });
    }
    lines.sort((x, y) => (x.order < y.order ? -1 : x.order > y.order ? 1 : 0));
    relations.replaceChildren();
    const headRow = relations.appendChild(document.createElement("div"));
    headRow.className = "rel-head";
    const head = headRow.appendChild(document.createElement("b"));
    head.textContent = node.kind ? `${node.id} (${node.kind})` : node.id;
    const actions = headRow.appendChild(document.createElement("span"));
    actions.className = "rel-actions";
    if (node.role === "module" && compactOn && node.folder) {
      const foldBtn = actions.appendChild(document.createElement("button"));
      foldBtn.type = "button";
      foldBtn.className = "rel-btn";
      foldBtn.textContent = fmt(S.foldFolderBtn, node.folder.slice(node.folder.lastIndexOf("/") + 1));
      foldBtn.title = S.foldFolderHint;
      foldBtn.addEventListener("click", () => vscode.postMessage({ type: "foldFolder", folder: node.folder }));
    }
    if (node.role === "module" && S.excludeModuleBtn) {
      const exBtn = actions.appendChild(document.createElement("button"));
      exBtn.type = "button";
      exBtn.className = "rel-btn";
      exBtn.textContent = S.excludeModuleBtn;
      exBtn.title = S.excludeModuleTip;
      exBtn.addEventListener("click", () => vscode.postMessage({ type: "excludeModule", module: node.id, folder: node.folder, label: node.label }));
    }
    if (node.role !== "folder") {
      const ego1Btn = actions.appendChild(document.createElement("button"));
      ego1Btn.type = "button";
      ego1Btn.className = "rel-btn";
      ego1Btn.textContent = S.ego1;
      ego1Btn.title = S.egoHint;
      ego1Btn.addEventListener("click", () => requestEgo(node.id, "1"));
      const blastBtn = actions.appendChild(document.createElement("button"));
      blastBtn.type = "button";
      blastBtn.className = "rel-btn";
      blastBtn.textContent = S.egoBlast;
      blastBtn.title = S.egoHint;
      blastBtn.addEventListener("click", () => requestEgo(node.id, "blast"));
      const payload = { id: node.id, role: node.role, language: node.language };
      if (S.copyAi) {
        const copyBtn = actions.appendChild(document.createElement("button"));
        copyBtn.type = "button";
        copyBtn.className = "rel-btn";
        copyBtn.textContent = S.copyAi;
        copyBtn.title = S.copyAiTip || "";
        copyBtn.addEventListener("click", () => vscode.postMessage({ type: "copyAi", node: payload }));
      }
      if (S.askAi) {
        const askBtn = actions.appendChild(document.createElement("button"));
        askBtn.type = "button";
        askBtn.className = "rel-btn";
        askBtn.textContent = S.askAi;
        askBtn.title = S.askAiTip || "";
        askBtn.addEventListener("click", () => vscode.postMessage({ type: "askAi", node: payload }));
      }
    }
    if (revealedFile && node.id === revealedModuleId && node.role === "module") {
      appendFileBanner(relations, node.id, revealedFile);
    }
    if (!lines.length) {
      const none = relations.appendChild(document.createElement("div"));
      none.className = "hint";
      none.textContent = S.noLinks;
    }
    for (const line of lines) {
      const row = relations.appendChild(document.createElement("div"));
      const verb = row.appendChild(document.createElement("span"));
      verb.className = "verb";
      verb.textContent = `${line.verb} ${line.arrow} `;
      row.append(`${line.name}${line.via?.length ? `: ${line.via.join(", ")}` : ""}${line.weight > 1 ? ` (${line.weight})` : ""}`);
    }
    if (node.role === "module" && externalPackages[node.id]?.length && S.externalPackagesLabel) {
      const extRow = relations.appendChild(document.createElement("div"));
      const extLabel = extRow.appendChild(document.createElement("span"));
      extLabel.className = "verb";
      extLabel.textContent = `${S.externalPackagesLabel}: `;
      extRow.appendChild(document.createTextNode(externalPackages[node.id].join(", ")));
    }
  }

  function inLevelRange(layer) {
    return levelRange !== null && layer >= levelRange.from && layer <= levelRange.to;
  }

  function updateLevelUI() {
    for (const btn of layerButtons) {
      const k = Number(btn.dataset.layer);
      btn.setAttribute("aria-pressed", String(inLevelRange(k)));
    }
    for (const item of bandItems) {
      const active = inLevelRange(item.layer);
      item.bg.classList.toggle("band-active", active);
      if (item.label) item.label.classList.toggle("active", active);
    }
  }

  function selectLevel(k, extend) {
    if (extend && levelRange) {
      levelRange = { from: Math.min(levelRange.from, k), to: Math.max(levelRange.to, k) };
    } else if (levelRange && levelRange.from === k && levelRange.to === k) {
      levelRange = null;
    } else {
      levelRange = { from: k, to: k };
    }
    updateLevelUI();
    updateHighlight();
  }

  function showLegend(graph) {
    const { nodes, edges, groups } = graph;
    legend.replaceChildren();
    layerButtons = [];
    const add = (mark, text) => {
      const entry = document.createElement("span");
      const dot = entry.appendChild(document.createElement("i"));
      dot.className = mark;
      entry.append(text);
      legend.appendChild(entry);
    };
    if (groups) {
      groups.forEach((name, i) => add(`layer-${i}`, name));
    } else {
      legend.append(S.levels);
      const present = [...new Set(nodes.filter((n) => !n.lone).map((n) => n.layer))].sort((a, b) => a - b);
      const layers = present.length ? present : [...new Set(nodes.map((n) => n.layer))].sort((a, b) => a - b);
      for (const layer of layers) {
        const btn = legend.appendChild(document.createElement("button"));
        btn.className = "layer";
        btn.dataset.layer = String(layer);
        btn.title = S.levelHint;
        btn.setAttribute("aria-pressed", String(inLevelRange(layer)));
        const dot = btn.appendChild(document.createElement("i"));
        dot.className = `layer-${Math.min(layer, colors - 1)}`;
        btn.append(String(layer));
        btn.addEventListener("click", (event) => selectLevel(layer, event.shiftKey));
        layerButtons.push(btn);
      }
    }
    if (nodes.some((n) => n.entry)) add("entry", S.entryLegend);
    if (nodes.some((n) => n.cycle)) add("cycle", S.cycle);
    // Each kind of link is a switch: hiding the others leaves, for example, the inheritance hierarchy alone.
    for (const kind of [...new Set(edges.map((e) => e.kind))].sort()) {
      const toggle = legend.appendChild(document.createElement("button"));
      toggle.className = "link";
      toggle.title = fmt(S.toggleKind, kindOf(kind).name);
      toggle.setAttribute("aria-pressed", String(!hidden.has(kind)));
      const sample = element("svg", { viewBox: "0 0 30 12" }, toggle);
      if (kind.startsWith("uml-")) {
        element("path", { d: "M2 6H28", class: `edge kind-${kind}` }, sample);
        for (const mark of relationMarks(kind, { x: 2, y: 6 }, { x: 1, y: 0 }, { x: 28, y: 6 }, { x: 1, y: 0 }, 0.6)) element("path", { d: mark.d, class: `mark ${mark.cls} kind-${kind}` }, sample);
      } else {
        element("path", { d: "M1 6H22", class: `edge kind-${kind}` }, sample);
        element("path", { d: arrowPath({ x: 22, y: 6 }, 1, 0, 6), class: `head kind-${kind}` }, sample);
      }
      toggle.append(kindOf(kind).name);
      toggle.addEventListener("click", () => {
        const shown = hidden.has(kind);
        setKind(kind, shown);
        toggle.setAttribute("aria-pressed", String(shown));
      });
    }
    const shapes = new Map(nodes.filter((n) => n.kind && !n.box).map((n) => [n.kind, n.shape]));
    for (const kind of [...shapes.keys()].sort()) {
      const entry = document.createElement("span");
      const icon = element("svg", { viewBox: "0 0 24 24" }, entry);
      element("path", { d: shapePath(shapes.get(kind), 12, 12, 9) }, icon);
      entry.append(kind);
      legend.appendChild(entry);
    }
  }

  /**
   * A lane for each end of each link. The links that leave a node on one side are ordered by the height of the node at
   * their other end and spread apart, so they leave side by side, not on top of each other, and do not cross near the
   * node. Parallel links of different kinds keep the same order at both ends. `start` stays inside the node, `bend`
   * pulls the curve into its lane.
   */
  function assignLanes(items) {
    const td = isTD();
    const sides = new Map();
    const lanes = items.map(() => ({ a: { start: 0, bend: 0 }, b: { start: 0, bend: 0 } }));
    const add = (node, side, entry) => {
      const key = `${node.id}\u0000${side}`;
      if (!sides.has(key)) sides.set(key, { node, side, entries: [] });
      sides.get(key).entries.push(entry);
    };
    // Links between two nodes of one layer (members of a cycle) become brackets outside the layer.
    const brackets = new Map();
    items.forEach((item, i) => {
      const route = item.route;
      const a = route[0], next = route[1], b = route[route.length - 1], previous = route[route.length - 2];
      const sameMain = td ? a.y === b.y : a.x === b.x;
      if (route.length === 2 && sameMain) {
        const key = [a.id, b.id].sort().join("\u0000");
        if (!brackets.has(key)) brackets.set(key, []);
        brackets.get(key).push({ lane: lanes[i], kind: item.kind, index: i });
        return;
      }
      const sideA = td ? (a.y <= next.y ? 1 : -1) : (a.x <= next.x ? 1 : -1);
      const sideB = td ? (previous.y <= b.y ? -1 : 1) : (previous.x <= b.x ? -1 : 1);
      add(a, sideA, { lane: lanes[i].a, other: next, kind: item.kind, index: i, item, into: false });
      add(b, sideB, { lane: lanes[i].b, other: previous, kind: item.kind, index: i, item, into: true });
    });
    // In the compact view the lines that reach one side of another module from the types of the focused one meet in a
    // trunk in front of it. UML relations keep their own ends: the end is what says their kind.
    const trunks = [];
    for (const { node, side, entries } of sides.values()) {
      if (!compactOn || !focused || node.role !== "module" || entries.length < TRUNK_MIN || entries.some((e) => e.kind.startsWith("uml-"))) continue;
      const join = td ? { x: node.x, y: node.y + side * TRUNK } : { x: node.x + side * TRUNK, y: node.y };
      for (const entry of entries) entry.lane.join = join;
      trunks.push({ node, side, join, entries: entries.splice(0) });
    }
    for (const { node, entries } of sides.values()) {
      entries.sort((p, q) => td
        ? (p.other.x - q.other.x || p.other.y - q.other.y || (p.kind < q.kind ? -1 : p.kind > q.kind ? 1 : 0) || p.index - q.index)
        : (p.other.y - q.other.y || p.other.x - q.other.x || (p.kind < q.kind ? -1 : p.kind > q.kind ? 1 : 0) || p.index - q.index));
      const step = entries.length > 1 ? Math.min(LANE, LANES_SPREAD / (entries.length - 1)) : 0;
      const inside = node.box
        ? (td ? node.box.w / 2 - 6 : node.box.h / 2 - 6)
        : (node.role === "module" && focused ? LARGEST : radius(node)) * 0.6;
      entries.forEach((entry, rank) => {
        const offset = (rank - (entries.length - 1) / 2) * step;
        entry.lane.bend = offset;
        entry.lane.start = Math.max(-inside, Math.min(inside, node.box ? offset : offset * 0.4));
      });
    }
    for (const entries of brackets.values()) {
      entries.sort((p, q) => (p.kind < q.kind ? -1 : p.kind > q.kind ? 1 : 0) || p.index - q.index);
      entries.forEach((entry, rank) => (entry.lane.bracket = rank));
    }
    return { lanes, trunks };
  }

  // Where a line meets a node on the side facing the given way: the centre of a dot, the border of a class.
  const edgeX = (node, way) => node.x + (node.box ? (way >= 0 ? 1 : -1) * node.box.w / 2 : 0);
  const edgeY = (node, way) => node.y + (node.box ? (way >= 0 ? 1 : -1) * node.box.h / 2 : 0);

  function curveThrough(path, lane) {
    const td = isTD();
    // A line that joins a trunk ends at the joint instead of the node.
    const route = lane.a.join || lane.b.join ? path.map((p, i) => (i === 0 && lane.a.join) || (i === path.length - 1 && lane.b.join) || p) : path;
    const last = route.length - 2;
    if (last === 0 && lane.bracket !== undefined) {
      const [from, to] = route;
      if (td) {
        const reach = 28 + Math.abs(to.x - from.x) * 0.25 + lane.bracket * LANE;
        const a = { x: from.x + (from.box ? lane.bracket * 6 - 6 : 0), y: edgeY(from, -1) };
        const b = { x: to.x + (to.box ? lane.bracket * 6 + 6 : 0), y: edgeY(to, -1) };
        return [{ start: a, c1: { x: a.x, y: a.y - reach }, c2: { x: b.x, y: b.y - reach }, end: b }];
      }
      const reach = 28 + Math.abs(to.y - from.y) * 0.3 + lane.bracket * LANE;
      const a = { x: edgeX(from, -1), y: from.y + (from.box ? lane.bracket * 6 - 6 : 0) };
      const b = { x: edgeX(to, -1), y: to.y + (to.box ? lane.bracket * 6 + 6 : 0) };
      return [{ start: a, c1: { x: a.x - reach, y: a.y }, c2: { x: b.x - reach, y: b.y }, end: b }];
    }
    if (last === 0) {
      const [from, to] = route;
      if (td) {
        const way = from.y <= to.y ? 1 : -1;
        const start = { x: from.x + lane.a.start, y: edgeY(from, way) };
        const end = { x: to.x + lane.b.start, y: edgeY(to, -way) };
        const bend = Math.max(Math.abs(end.y - start.y) / 2, 36);
        const near = way * bend;
        return [{
          start,
          c1: { x: from.x + lane.a.bend, y: start.y + near },
          c2: { x: to.x + lane.b.bend, y: end.y - near },
          end,
        }];
      }
      const way = from.x <= to.x ? 1 : -1;
      const start = { x: edgeX(from, way), y: from.y + lane.a.start };
      const end = { x: edgeX(to, -way), y: to.y + lane.b.start };
      const bend = Math.max(Math.abs(end.x - start.x) / 2, 40);
      const near = way * bend;
      return [{
        start,
        c1: { x: start.x + near, y: from.y + lane.a.bend },
        c2: { x: end.x - near, y: to.y + lane.b.bend },
        end,
      }];
    }
    const tangent = (i) => {
      if (i === 0) return td ? { x: 0, y: route[1].y - route[0].y } : { x: route[1].x - route[0].x, y: 0 };
      if (i === route.length - 1) return td ? { x: 0, y: route[i].y - route[i - 1].y } : { x: route[i].x - route[i - 1].x, y: 0 };
      return { x: (route[i + 1].x - route[i - 1].x) / 2, y: (route[i + 1].y - route[i - 1].y) / 2 };
    };
    return route.slice(0, -1).map((from, k) => {
      const to = route[k + 1];
      const out = tangent(k), into = tangent(k + 1);
      if (td) {
        return {
          start: { x: from.x + (k === 0 ? lane.a.start : 0), y: k === 0 ? edgeY(from, to.y - from.y) : from.y },
          c1: { x: from.x + out.x / 3 + (k === 0 ? lane.a.bend : 0), y: from.y + out.y / 3 },
          c2: { x: to.x - into.x / 3 + (k === last ? lane.b.bend : 0), y: to.y - into.y / 3 },
          end: { x: to.x + (k === last ? lane.b.start : 0), y: k === last ? edgeY(to, from.y - to.y) : to.y },
        };
      }
      return {
        start: { x: k === 0 ? edgeX(from, to.x - from.x) : from.x, y: from.y + (k === 0 ? lane.a.start : 0) },
        c1: { x: from.x + out.x / 3, y: from.y + out.y / 3 + (k === 0 ? lane.a.bend : 0) },
        c2: { x: to.x - into.x / 3, y: to.y - into.y / 3 + (k === last ? lane.b.bend : 0) },
        end: { x: k === last ? edgeX(to, from.x - to.x) : to.x, y: to.y + (k === last ? lane.b.start : 0) },
      };
    });
  }

  // A point along a route (0 at its start, 1 at its end, by pieces) and the unit direction there. The middle of a route
  // with an even number of pieces is its central waypoint.
  function pointAt(segments, t) {
    const scaled = Math.min(t * segments.length, segments.length - 1e-9);
    const { start: s, c1, c2, end: e } = segments[Math.floor(scaled)];
    const u = scaled - Math.floor(scaled), v = 1 - u;
    const at = {
      x: v * v * v * s.x + 3 * v * v * u * c1.x + 3 * v * u * u * c2.x + u * u * u * e.x,
      y: v * v * v * s.y + 3 * v * v * u * c1.y + 3 * v * u * u * c2.y + u * u * u * e.y,
    };
    const dx = 3 * v * v * (c1.x - s.x) + 6 * v * u * (c2.x - c1.x) + 3 * u * u * (e.x - c2.x);
    const dy = 3 * v * v * (c1.y - s.y) + 6 * v * u * (c2.y - c1.y) + 3 * u * u * (e.y - c2.y);
    const direction = unit(dx, dy);
    return { at, ux: direction.x, uy: direction.y };
  }

  function appendFileBanner(container, moduleId, file) {
    const banner = container.appendChild(document.createElement("div"));
    banner.className = "rel-file";
    const label = banner.appendChild(document.createElement("span"));
    label.textContent = fmt(S.fromFile, file);
    label.title = file;
    if (S.typesOfFile) {
      const btn = banner.appendChild(document.createElement("button"));
      btn.type = "button";
      btn.className = "rel-btn";
      btn.textContent = S.typesOfFile;
      btn.title = fmt(S.typesOfFileHint, file);
      btn.addEventListener("click", () => vscode.postMessage({ type: "focusFile", module: moduleId, file }));
    }
  }

  function setSelected(node, pulse = false) {
    selectedId = node ? node.id : null;
    for (const m of marks) {
      const active = Boolean(node && m.node.id === node.id);
      m.circle.classList.toggle("selected", active);
      m.label.classList.toggle("selected-label", active || Boolean(highlightFile && m.node.file === highlightFile));
    }
    if (spotlight) {
      spotlight.ring.remove();
      spotlight.beacon.remove();
      spotlight = null;
    }
    if (node && !node.box && root) {
      const ring = element("path", { class: "reveal-ring" }, root);
      const beacon = element("path", { class: pulse ? "reveal-beacon pulse" : "reveal-beacon" }, root);
      spotlight = { ring, beacon, node };
    }
  }

  function updateHighlight() {
    const items = everything();
    const activeId = hoveredId ?? selectedId;
    if (activeId !== null) {
      for (const item of items) {
        const near = item.ids.has(activeId);
        const isNeighbor = Boolean(item.ownId && near && item.ownId !== activeId);
        item.element.classList.toggle("dim", !near);
        item.element.classList.toggle("near", near);
        item.element.classList.toggle("neighbor", isNeighbor);
      }
      return;
    }
    if (searchQuery && scene) {
      const q = searchQuery.toLowerCase();
      const matched = new Set(scene.graph.nodes.filter((n) => (n.label ?? "").toLowerCase().includes(q) || n.id.toLowerCase().includes(q)).map((n) => n.id));
      for (const item of items) {
        let near = false;
        for (const id of matched) if (item.ids.has(id)) { near = true; break; }
        item.element.classList.toggle("dim", !near);
        item.element.classList.toggle("near", near);
        item.element.classList.remove("neighbor");
      }
      return;
    }
    if (levelRange !== null) {
      for (const item of items) {
        const near = item.layers ? item.layers.some((l) => inLevelRange(l)) : false;
        item.element.classList.toggle("dim", !near);
        item.element.classList.toggle("near", near);
        item.element.classList.remove("neighbor");
      }
      return;
    }
    if (highlightFile && focused && scene) {
      const matched = new Set(scene.graph.nodes.filter((n) => n.file === highlightFile).map((n) => n.id));
      if (matched.size) {
        for (const item of items) {
          const isSelf = Boolean(item.ownId && matched.has(item.ownId));
          let near = isSelf;
          if (!near) {
            for (const id of matched) if (item.ids.has(id)) { near = true; break; }
          }
          const isNeighbor = Boolean(item.ownId && near && !isSelf);
          item.element.classList.toggle("dim", !near);
          item.element.classList.toggle("near", near);
          item.element.classList.toggle("neighbor", isNeighbor);
        }
        return;
      }
    }
    for (const item of items) {
      item.element.classList.remove("dim", "near", "neighbor");
    }
  }

  function title(level, focus) {
    if (level !== "type") return S.moduleHint;
    return focus.peer ? `${focus.module} ↔ ${focus.peer}` : focus.module;
  }

  // The links between the same two nodes, both ways. They share one route, so a bundle opens in place, without a new layout.
  function pairsOf(edges) {
    const pairs = new Map();
    for (const edge of edges) {
      const key = edge.from < edge.to ? `${edge.from}\u0000${edge.to}` : `${edge.to}\u0000${edge.from}`;
      if (!pairs.has(key)) pairs.set(key, { key, from: edge.from, to: edge.to, edges: [] });
      pairs.get(key).edges.push(edge);
    }
    return [...pairs.values()];
  }

  const EDGE_KIND_PRIORITY = { inheritance: 0, call: 1, "type-ref": 2, import: 3 };
  const UML_KIND_PRIORITY = { "uml-embed": 0, "uml-generalization": 1, "uml-realization": 2, "uml-association": 3, "uml-dependency": 4 };

  // What is drawn for a pair: strictly at most one line per pair of nodes (no multi-edges).
  // All link kinds and directions stay listed in the tooltip and relations panel.
  function shapesOf(pair) {
    const visible = pair.edges.filter((e) => !hidden.has(e.kind));
    if (!visible.length) return { items: [], open: false };
    const uml = visible.filter((e) => e.kind.startsWith("uml-"));
    const rest = visible.filter((e) => !e.kind.startsWith("uml-"));
    const items = [];
    if (uml.length) {
      const sorted = [...uml].sort((a, b) => (UML_KIND_PRIORITY[a.kind] ?? 99) - (UML_KIND_PRIORITY[b.kind] ?? 99));
      const primary = sorted[0];
      items.push({
        pair,
        edges: uml,
        from: primary.from,
        to: primary.to,
        route: primary.from === pair.from ? pair.route : [...pair.route].reverse(),
        kind: primary.kind,
        forward: true,
        backward: false,
      });
    } else if (rest.length) {
      const sorted = [...rest].sort((a, b) => (EDGE_KIND_PRIORITY[a.kind] ?? 99) - (EDGE_KIND_PRIORITY[b.kind] ?? 99));
      const primary = sorted[0];
      const forward = rest.some((e) => e.from === pair.from);
      const backward = rest.some((e) => e.from !== pair.from);
      items.push({
        pair,
        edges: rest,
        from: pair.from,
        to: pair.to,
        route: pair.route,
        kind: primary.kind,
        forward,
        backward,
        bundle: false,
      });
    }
    return { items, open: false };
  }

  const weightOf = (edges) => edges.reduce((sum, e) => sum + e.weight, 0);
  // Subtle logarithmic stroke width (1.3px–3.4px) so heavy links stand out without overwhelming the canvas.
  const thickness = (weight) => (1.3 + Math.min(2.1, Math.log2(Math.max(weight, 1)) * 0.35)).toFixed(2);

  function linkLine(edge) {
    const { index } = scene;
    return `${index.get(edge.from).label} ${kindOf(edge.kind).out} ${index.get(edge.to).label}${edge.weight > 1 ? ` (${edge.weight})` : ""}${edge.via?.length ? `: ${edge.via.join(", ")}` : ""}`;
  }

  // A round mark on a line with a number or a sign; it scales like the nodes (apply).
  function badgeAt(at, text, hint, onClick, parts) {
    const g = element("g", { class: "badge" }, scene.headLayer);
    const circle = element("circle", { cx: at.x, cy: at.y }, g);
    const label = element("text", { x: at.x, y: at.y, "dominant-baseline": "central" }, g);
    label.textContent = text;
    element("title", {}, g).textContent = hint;
    g.addEventListener("pointerdown", (event) => event.stopPropagation());
    g.addEventListener("click", (event) => {
      event.stopPropagation();
      onClick();
    });
    parts.push(g);
    return { circle, label };
  }

  function drawItem(item, segments) {
    const { index, lineLayer, headLayer, graph } = scene;
    const d = `M${segments[0].start.x} ${segments[0].start.y}` + segments.map((s) => `C${s.c1.x} ${s.c1.y} ${s.c2.x} ${s.c2.y} ${s.end.x} ${s.end.y}`).join("");
    const edge = item.edges[0];
    const fromNode = index.get(item.from), toNode = index.get(item.to);
    const skip = !graph.groups && Math.abs(fromNode.layer - toNode.layer) > 1;
    const skipCls = skip ? " skip" : "";
    const pair = item.edges.find((e) => e.pair)?.pair;
    const parts = [];
    // A cycle keeps the line of its kind and gets a red underlay.
    if (item.edges.some((e) => e.cycle)) parts.push(element("path", { d, class: `halo${skipCls}` }, lineLayer));
    const line = element("path", { d, class: `${item.bundle ? "edge bundle" : `edge kind-${item.kind}`}${skipCls}` }, lineLayer);
    if (!item.kind.startsWith("uml-")) {
      const totalWeight = weightOf(item.edges);
      if (totalWeight > 1) line.style.strokeWidth = thickness(totalWeight);
    }
    const hit = element("path", { d, class: item.bundle || pair ? "hit open" : "hit" }, lineLayer);
    parts.push(line, hit);
    const fins = [];
    let badge, via, viaAt;
    if (item.kind.startsWith("uml-")) {
      // A UML relation says what it is at its ends.
      const first = segments[0], last = segments[segments.length - 1];
      const su = unit(first.c1.x - first.start.x, first.c1.y - first.start.y);
      const eu = unit(last.end.x - last.c2.x, last.end.y - last.c2.y);
      for (const mark of relationMarks(edge.kind, first.start, su, last.end, eu)) parts.push(element("path", { d: mark.d, class: `mark ${mark.cls} kind-${edge.kind}${skipCls}` }, headLayer));
      const name = edge.label ?? (edge.kind === "uml-embed" ? "«embed»" : undefined);
      if (name) {
        // The role name sits near the end it names, above the line, with the multiplicity of a collection: two links
        // to one class end close together, and separate labels for the multiplicity would stack on each other.
        const anchor = edge.kind === "uml-embed" ? { x: first.start.x + su.x * 34, y: first.start.y + su.y * 34 } : { x: last.end.x - eu.x * 26, y: last.end.y - eu.y * 26 };
        const role = element("text", { class: `role${skipCls}`, x: anchor.x, y: anchor.y - 5 }, headLayer);
        role.textContent = edge.many ? `${name} [*]` : name;
        parts.push(role);
      }
    } else {
      // Filled arrowhead shifted towards the target so direction reads at a glance without colliding with labels (D-070).
      const spots = item.bundle ? [0.7, 0.3] : item.forward && item.backward ? [0.62, 0.38] : [item.spot ?? 0.62, item.spot ?? 0.38];
      const fin = (t, way) => {
        const { at, ux, uy } = pointAt(segments, t);
        const el = element("path", { class: `${item.bundle ? "head bundle" : `head kind-${item.kind}`}${skipCls}` }, headLayer);
        parts.push(el);
        fins.push({ el, at, ux: ux * way, uy: uy * way });
      };
      if (item.forward) fin(spots[0], 1);
      if (item.backward) fin(spots[1], -1);
    }
    const text = item.edges.map(linkLine).join("\n") + (item.bundle ? `\n${S.openBundle}` : pair ? `\n${S.openPair}` : "");
    element("title", {}, hit).textContent = text;
    const openBundle = () => {
      expanded.add(item.pair.key);
      drawLinks();
    };
    if (item.bundle) {
      badge = badgeAt(pointAt(segments, 0.5).at, String(item.edges.length), text, openBundle, parts);
      if (skip) parts[parts.length - 1].classList.add("skip");
      hit.addEventListener("click", openBundle);
    } else if (pair) {
      hit.addEventListener("click", () => vscode.postMessage({ type: "focus", module: pair[0], peer: pair[1] }));
    }
    // A line to a folded module says which of its types it reaches (or which come from it), faintly, above the arrow.
    if (item.edges.length === 1 && edge.via?.length) {
      via = element("text", { class: `via${skipCls}` }, headLayer);
      via.textContent = edge.via.length > 2 ? `${edge.via.slice(0, 2).join(", ")} +${edge.via.length - 2}` : edge.via.join(", ");
      viaAt = pointAt(segments, item.spot ?? 0.5);
      parts.push(via);
    }
    links.push({ fins, badge, via, viaAt });
    const ids = new Set([item.from, item.to]);
    const layers = [fromNode.layer, toNode.layer];
    for (const part of parts) linkItems.push({ element: part, ids, layers });
  }

  // The common part of the lines that meet in front of a module: from the joint to the module, an arrow for each way they go.
  function drawTrunk({ node, side, join, entries }) {
    const td = isTD();
    const { lineLayer, headLayer, index } = scene;
    const d = `M${join.x} ${join.y}L${node.x} ${node.y}`;
    const items = entries.map((e) => e.item);
    const edges = items.flatMap((i) => i.edges);
    const parts = [];
    if (edges.some((e) => e.cycle)) parts.push(element("path", { d, class: "halo" }, lineLayer));
    const line = element("path", { d, class: "edge trunk" }, lineLayer);
    line.style.strokeWidth = thickness(weightOf(edges));
    const hit = element("path", { d, class: "hit" }, lineLayer);
    parts.push(line, hit);
    element("title", {}, hit).textContent = [fmt(S.trunk, node.label, items.length), ...edges.map(linkLine)].join("\n");
    const inward = entries.some((e) => (e.into && e.item.forward) || (!e.into && e.item.backward));
    const outward = entries.some((e) => (!e.into && e.item.forward) || (e.into && e.item.backward));
    const fins = [];
    const at = (t) => ({ x: join.x + (node.x - join.x) * t, y: join.y + (node.y - join.y) * t });
    for (const [go, t, way] of [[inward, inward && outward ? 0.35 : 0.45, -side], [outward, inward && outward ? 0.6 : 0.45, side]]) {
      if (!go) continue;
      const el = element("path", { class: "head bundle" }, headLayer);
      parts.push(el);
      fins.push({ el, at: at(t), ux: td ? 0 : way, uy: td ? way : 0 });
    }
    links.push({ fins });
    const ids = new Set([node.id, ...items.flatMap((i) => [i.from, i.to])]);
    const layers = [...new Set([node.layer, ...items.flatMap((i) => [index.get(i.from).layer, index.get(i.to).layer])])];
    for (const part of parts) linkItems.push({ element: part, ids, layers });
  }

  function drawLinks() {
    if (!scene) return;
    scene.lineLayer.replaceChildren();
    scene.headLayer.replaceChildren();
    links = [];
    linkItems = [];
    const items = [];
    const opened = [];
    for (const pair of scene.pairs) {
      const { items: shapes, open } = shapesOf(pair);
      if (open && shapes.length) opened.push({ pair, item: shapes.find((s) => s.badgeSpot !== undefined) ?? shapes[0] });
      items.push(...shapes);
    }
    const { lanes, trunks } = assignLanes(items);
    const drawn = new Map();
    items.forEach((item, i) => {
      const segments = curveThrough(item.route, lanes[i]);
      drawn.set(item, segments);
      drawItem(item, segments);
    });
    for (const trunk of trunks) drawTrunk(trunk);
    // An opened bundle keeps a mark on its first line that bundles it again.
    for (const { pair, item } of opened) {
      const parts = [];
      const badge = badgeAt(pointAt(drawn.get(item), item.badgeSpot ?? 0.5).at, "−", S.closeBundle, () => {
        expanded.delete(pair.key);
        drawLinks();
      }, parts);
      links.push({ fins: [], badge });
      const layers = [scene.index.get(pair.from).layer, scene.index.get(pair.to).layer];
      for (const part of parts) linkItems.push({ element: part, ids: new Set([pair.from, pair.to]), layers });
    }
    updateHighlight();
    apply();
  }

  function drawBands(bands, loneBand, graph, bandLayer) {
    bandItems = [];
    const td = isTD();
    bands.forEach((band, idx) => {
      const x = td ? band.crossStart : band.start;
      const y = td ? band.start : band.crossStart;
      const w = td ? band.crossEnd - band.crossStart : band.end - band.start;
      const h = td ? band.end - band.start : band.crossEnd - band.crossStart;
      const bg = element("rect", { class: `band-bg${idx % 2 ? " band-alt" : ""}`, x, y, width: w, height: h, rx: 4 }, bandLayer);
      if (idx > 0) {
        if (td) element("line", { class: "band-line", x1: x, y1: y, x2: x + w, y2: y }, bandLayer);
        else element("line", { class: "band-line", x1: x, y1: y, x2: x, y2: y + h }, bandLayer);
      }
      const hasEntry = !graph.groups && graph.nodes.some((n) => !n.lone && n.layer === band.layer && n.entry);
      const caption = graph.groups
        ? (graph.groups[band.layer] ?? fmt(S.levelLabel, band.layer))
        : hasEntry ? `${fmt(S.levelLabel, band.layer)} · ${S.entry}` : fmt(S.levelLabel, band.layer);
      const lx = td ? x + 12 : x + w / 2;
      const ly = td ? y + 18 : y + 18;
      const label = element("text", { class: "band-label", x: lx, y: ly, style: td ? "text-anchor: start" : "text-anchor: middle" }, bandLayer);
      label.textContent = caption;
      if (!graph.groups) {
        element("title", {}, label).textContent = S.levelHint;
        label.addEventListener("pointerdown", (event) => event.stopPropagation());
        label.addEventListener("click", (event) => {
          event.stopPropagation();
          selectLevel(band.layer, event.shiftKey);
        });
      }
      bandItems.push({ layer: band.layer, bg, label });
    });
    if (loneBand) {
      element("rect", { class: "band-bg", x: loneBand.x, y: loneBand.y, width: loneBand.w, height: loneBand.h, rx: 4 }, bandLayer);
      const label = element("text", { class: "band-label", x: loneBand.x + 10, y: loneBand.y + 16, style: "text-anchor: start; cursor: default" }, bandLayer);
      label.textContent = S.standalone;
    }
    updateLevelUI();
  }

  const everything = () => [...nodeItems, ...linkItems];

  function draw(level, focus, graph, opened, reveal, revealFile, activeHighlightFile) {
    viewKind = "graph";
    dsmState = null;
    archState = null;
    typeArchState = null;
    dsmContainer.hidden = true;
    dsmContainer.replaceChildren();
    archContainer.hidden = true;
    archContainer.replaceChildren();
    if (archPatternSelect) archPatternSelect.hidden = true;
    if (typeGroupBySelect) typeGroupBySelect.hidden = true;
    if (archLinksToggle) archLinksToggle.hidden = true;
    if (displayMenu) {
      displayMenu.hidden = false;
      displayMenu.open = false;
    }
    svg.hidden = false;
    revealedModuleId = reveal ?? null;
    revealedFile = revealFile ?? null;
    highlightFile = level === "type" ? (activeHighlightFile ?? null) : null;
    spotlight = null;
    focused = level === "type";
    syncToolbarNav(level, focused ? (umlOn ? "type-uml" : "type-graph") : "graph", focused ? title(level, focus) : "");
    if (dirGroup) dirGroup.hidden = false;
    dirButtons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.dir === direction)));
    compactBox.hidden = focused;
    compactCheck.checked = compactOn;
    foldButton.hidden = focused || !compactOn || !opened;
    transitiveBox.hidden = focused && umlOn;
    transitiveCheck.checked = hideTransitiveOn;
    transitiveBox.lastChild.textContent = ` ${hiddenTransitiveCount > 0 ? fmt(S.hideTransitiveCount, hiddenTransitiveCount) : S.hideTransitive}`;
    hubsBox.hidden = focused || (hubCount === 0 && !hideHubsOn);
    hubsCheck.checked = hideHubsOn;
    hubsBox.lastChild.textContent = ` ${hubCount > 0 ? fmt(S.hideHubsCount, hubCount) : S.hideHubs}`;
    updateDisplayMenuBadge();
    for (const node of graph.nodes) if (node.uml) node.box = classBox(node.uml);
    svg.replaceChildren();
    const cyclic = graph.nodes.filter((n) => n.cycle).length;
    info.textContent = fmt(S.summary, title(level, focus), graph.nodes.length, graph.edges.length, cyclic);
    root = element("g", {}, svg);
    marks = [];
    boxes = [];
    links = [];
    nodeItems = [];
    linkItems = [];
    bandItems = [];
    scene = null;
    levelRange = null;
    hoveredId = null;
    selectedId = egoCenterId;
    expanded.clear();
    legend.replaceChildren();
    updateEgoUI();
    if (!graph.nodes.length) {
      info.textContent = focused ? fmt(S.noTypeLinks, title(level, focus)) : S.noData;
      return;
    }
    root.classList.toggle("busy", graph.edges.filter((e) => e.via?.length).length > NAMED);
    root.classList.toggle("dense", graph.nodes.length > 35 || graph.edges.length > 100);
    const box = svg.getBoundingClientRect();
    const top = bar.getBoundingClientRect().bottom;
    // The layout places one route per pair of nodes; the links of a pair follow it in lanes.
    const pairs = pairsOf(graph.edges);
    const { index, routes, bands, loneBand } = layout(graph.nodes, pairs, box.width / Math.max(box.height - top, 1) || 1.5);
    pairs.forEach((pair, i) => (pair.route = routes[i]));
    showLegend(graph);
    relations.replaceChildren();
    const hint = relations.appendChild(document.createElement("div"));
    hint.className = "hint";
    hint.textContent = (graph.nodes.some((n) => n.box) ? S.umlPointHint : S.pointHint) + (inspectOn ? ` ${S.inspectHint}` : "");
    // Bands under lines, lines under heads, heads under nodes.
    const bandLayer = element("g", {}, root);
    drawBands(bands, loneBand, graph, bandLayer);
    scene = { graph, pairs, index, lineLayer: element("g", {}, root), headLayer: element("g", {}, root) };
    for (const node of graph.nodes) {
      const neighbours = new Set([node.id]);
      for (const edge of graph.edges) {
        if (edge.from === node.id) neighbours.add(edge.to);
        if (edge.to === node.id) neighbours.add(edge.from);
      }
      const peer = focused && node.role === "module";
      const layerIdx = Math.min(node.layer, colors - 1);
      const color = peer ? "peer" : `layer-${layerIdx}`;
      const layers = node.lone ? [] : [node.layer];
      const open = (at) => clicked(() => vscode.postMessage(node.role === "folder" ? { type: "unfold", folder: node.folder }
        : node.role === "module" ? { type: "focus", module: node.id }
        : { type: "open", language: node.language, file: at?.file ?? node.file, line: at?.line ?? node.line }));
      if (node.box) {
        const box = drawClass(node, root, open);
        if (highlightFile && node.file === highlightFile) box.classList.add("file-match");
        boxes.push(box);
        nodeItems.push({ element: box, ids: neighbours, layers, ownId: node.id });
        box.addEventListener("mouseenter", () => { hoveredId = node.id; updateHighlight(); describe(node, graph); });
        box.addEventListener("mouseleave", () => { hoveredId = null; updateHighlight(); });
        box.addEventListener("click", () => open());
        box.addEventListener("dblclick", () => inspect(node));
        continue;
      }
      const isFileMatch = Boolean(highlightFile && node.file === highlightFile);
      const ring = node.entry ? element("path", { class: `entry-ring box-${layerIdx}` }, root) : null;
      const circle = element("path", { class: `node ${color}${node.cycle ? " cycle" : ""}${node.role === "folder" ? " folder" : ""}${isFileMatch ? " file-match" : ""}` }, root);
      element("title", {}, circle).textContent = (node.kind ? `${node.id} (${node.kind})` : node.id) + (node.entry ? ` · ${S.entryLegend}` : "") + (node.role === "folder" ? `\n${S.openFolder}` : "");
      const labelCls = [peer ? "peer" : "", isFileMatch ? "selected-label" : ""].filter(Boolean).join(" ");
      const label = element("text", labelCls ? { class: labelCls } : {}, root);
      label.textContent = node.label;
      marks.push({ node, circle, ring, label });
      if (ring) nodeItems.push({ element: ring, ids: neighbours, layers, ownId: node.id });
      nodeItems.push({ element: circle, ids: neighbours, layers, ownId: node.id }, { element: label, ids: neighbours, layers, ownId: node.id });
      circle.addEventListener("mouseenter", () => { hoveredId = node.id; updateHighlight(); describe(node, graph); });
      circle.addEventListener("mouseleave", () => { hoveredId = null; updateHighlight(); });
      circle.addEventListener("click", () => open());
      circle.addEventListener("dblclick", () => inspect(node));
    }
    // Waypoints and bands define the bounds the initial view fits to.
    const points = [...graph.nodes, ...routes.flat()];
    const halfW = (n) => (n.box ? n.box.w / 2 + 30 : (isTD() ? COL_TD / 2 : COLUMN / 2) + 20);
    const above = (n) => (n.box ? n.box.h / 2 + 24 : 44);
    const below = (n) => (n.box ? n.box.h / 2 + 20 : ROW / 2 + 40);
    let left = Math.min(...points.map((n) => n.x - halfW(n))), right = Math.max(...points.map((n) => n.x + halfW(n)));
    let upper = Math.min(...points.map((n) => n.y - above(n))), lower = Math.max(...points.map((n) => n.y + below(n)));
    for (const band of bands) {
      if (isTD()) {
        left = Math.min(left, band.crossStart - 16);
        right = Math.max(right, band.crossEnd + 16);
        upper = Math.min(upper, band.start - 16);
        lower = Math.max(lower, band.end + 16);
      } else {
        left = Math.min(left, band.start - 16);
        right = Math.max(right, band.end + 16);
        upper = Math.min(upper, band.crossStart - 16);
        lower = Math.max(lower, band.crossEnd + 16);
      }
    }
    const availW = Math.max(box.width - 24, 100);
    const availH = Math.max(box.height - top - 24, 100);
    view.k = Math.min(availW / (right - left), availH / (lower - upper), 1.5);
    view.x = box.width / 2 - view.k * (left + right) / 2;
    view.y = top + 12 + availH / 2 - view.k * (upper + lower) / 2;
    const revealed = reveal ? index.get(reveal) : (egoCenterId ? index.get(egoCenterId) : undefined);
    if (revealed) {
      setSelected(revealed, Boolean(reveal));
      if (reveal) {
        view.k = Math.min(1.2, Math.max(view.k, 0.9));
        view.x = box.width / 2 - view.k * revealed.x;
        view.y = top + 12 + availH / 2 - view.k * revealed.y;
      }
      describe(revealed, graph);
      updateEgoUI();
    } else if (highlightFile && focused) {
      const matchedNodes = graph.nodes.filter((n) => n.file === highlightFile);
      const banner = document.createElement("div");
      banner.className = "rel-file";
      const span = banner.appendChild(document.createElement("span"));
      span.textContent = matchedNodes.length
        ? fmt(S.fileTypesBanner, highlightFile, matchedNodes.length)
        : fmt(S.fileTypesNone, highlightFile);
      span.title = highlightFile;
      relations.prepend(banner);
      if (matchedNodes.length && graph.nodes.length > 15) {
        const cx = matchedNodes.reduce((sum, n) => sum + n.x, 0) / matchedNodes.length;
        const cy = matchedNodes.reduce((sum, n) => sum + n.y, 0) / matchedNodes.length;
        view.k = Math.min(1.15, Math.max(view.k, 0.85));
        view.x = box.width / 2 - view.k * cx;
        view.y = top + 12 + availH / 2 - view.k * cy;
      }
    }
    drawLinks();
  }

  // ---- Dependency Structure Matrix (DSM, Stage 29) --------------------------------------------------------------

  function describeDsmModule(dsm, idx) {
    const node = dsm.nodes[idx];
    relations.replaceChildren();
    const headRow = relations.appendChild(document.createElement("div"));
    headRow.className = "rel-head";
    const head = headRow.appendChild(document.createElement("b"));
    head.textContent = `${idx + 1}. ${node.id}`;
    const actions = headRow.appendChild(document.createElement("span"));
    actions.className = "rel-actions";
    const payload = { id: node.id, role: "module", language: node.language };
    if (S.copyAi) {
      const copyBtn = actions.appendChild(document.createElement("button"));
      copyBtn.type = "button";
      copyBtn.className = "rel-btn";
      copyBtn.textContent = S.copyAi;
      copyBtn.title = S.copyAiTip || "";
      copyBtn.addEventListener("click", () => vscode.postMessage({ type: "copyAi", node: payload }));
    }
    if (S.askAi) {
      const askBtn = actions.appendChild(document.createElement("button"));
      askBtn.type = "button";
      askBtn.className = "rel-btn";
      askBtn.textContent = S.askAi;
      askBtn.title = S.askAiTip || "";
      askBtn.addEventListener("click", () => vscode.postMessage({ type: "askAi", node: payload }));
    }
    if (revealedFile && node.id === revealedModuleId) {
      appendFileBanner(relations, node.id, revealedFile);
    }
    const outCells = dsm.cells.filter((c) => c.row === idx);
    const inCells = dsm.cells.filter((c) => c.col === idx);
    if (!outCells.length && !inCells.length) {
      const none = relations.appendChild(document.createElement("div"));
      none.className = "hint";
      none.textContent = S.noLinks;
      return;
    }
    for (const c of outCells) {
      const row = relations.appendChild(document.createElement("div"));
      const verb = row.appendChild(document.createElement("span"));
      verb.className = "verb";
      verb.textContent = `${S.dsmDependsOn} → `;
      const target = dsm.nodes[c.col];
      row.append(`${target.label} (${c.weight})${c.backEdge ? ` · ${S.cycle}` : ""}`);
    }
    for (const c of inCells) {
      const row = relations.appendChild(document.createElement("div"));
      const verb = row.appendChild(document.createElement("span"));
      verb.className = "verb";
      verb.textContent = `${S.dsmDependedBy} ← `;
      const source = dsm.nodes[c.row];
      row.append(`${source.label} (${c.weight})${c.backEdge ? ` · ${S.cycle}` : ""}`);
    }
  }

  function describeDsmCell(dsm, cell) {
    const from = dsm.nodes[cell.row];
    const to = dsm.nodes[cell.col];
    relations.replaceChildren();
    const head = relations.appendChild(document.createElement("b"));
    head.textContent = `${from.id} → ${to.id}`;
    const detail = relations.appendChild(document.createElement("div"));
    const kindNames = cell.kinds.map((k) => kindOf(k).name).join(", ");
    detail.textContent = `${kindNames} (${cell.weight})${cell.backEdge ? ` · ${S.dsmBack}` : ""}`;
  }

  function updateDsmSearch() {
    if (!dsmState) return;
    const { dsm, rowHeaders, colHeaders, cellGrid } = dsmState;
    const q = searchQuery.toLowerCase();
    const matched = new Set();
    if (q) {
      dsm.nodes.forEach((n, i) => {
        if (n.label.toLowerCase().includes(q) || n.id.toLowerCase().includes(q)) matched.add(i);
      });
    }
    const filtering = Boolean(q);
    dsm.nodes.forEach((_, i) => {
      const dim = filtering && !matched.has(i);
      rowHeaders[i].classList.toggle("dsm-dim", dim);
      colHeaders[i].classList.toggle("dsm-dim", dim);
    });
    for (let r = 0; r < dsm.nodes.length; r++) {
      for (let c = 0; c < dsm.nodes.length; c++) {
        const dim = filtering && !matched.has(r) && !matched.has(c);
        cellGrid[r][c].classList.toggle("dsm-dim", dim);
      }
    }
  }

  function selectDsmIndex(idx) {
    if (!dsmState) return;
    const { dsm, rowHeaders, colHeaders, cellGrid } = dsmState;
    rowHeaders.forEach((h) => h.classList.remove("dsm-selected"));
    colHeaders.forEach((h) => h.classList.remove("dsm-selected"));
    for (const row of cellGrid) for (const td of row) td.classList.remove("dsm-selected-line");
    if (idx < 0 || idx >= dsm.nodes.length) return;
    rowHeaders[idx].classList.add("dsm-selected");
    colHeaders[idx].classList.add("dsm-selected");
    for (let i = 0; i < dsm.nodes.length; i++) {
      cellGrid[idx][i].classList.add("dsm-selected-line");
      cellGrid[i][idx].classList.add("dsm-selected-line");
    }
    rowHeaders[idx].scrollIntoView({ block: "center", inline: "center" });
    describeDsmModule(dsm, idx);
  }

  function drawDsm(dsm, reveal, revealFile) {
    viewKind = "dsm";
    scene = null;
    archState = null;
    typeArchState = null;
    archContainer.hidden = true;
    archContainer.replaceChildren();
    if (archPatternSelect) archPatternSelect.hidden = true;
    if (typeGroupBySelect) typeGroupBySelect.hidden = true;
    if (archLinksToggle) archLinksToggle.hidden = true;
    if (displayMenu) {
      displayMenu.hidden = true;
      displayMenu.open = false;
    }
    if (egoSelect) egoSelect.hidden = true;
    syncToolbarNav("module", "dsm", "");
    revealedModuleId = reveal ?? null;
    revealedFile = revealFile ?? null;
    highlightFile = null;
    spotlight = null;
    svg.hidden = true;
    svg.replaceChildren();
    dsmContainer.hidden = false;
    dsmContainer.replaceChildren();

    info.textContent = dsm.nodes.length
      ? fmt(S.dsmSummary, dsm.nodes.length, dsm.cells.length, dsm.backEdgeCount)
      : S.dsmNoData;

    legend.replaceChildren();
    const addLegend = (cls, text) => {
      const entry = document.createElement("span");
      const dot = entry.appendChild(document.createElement("i"));
      dot.className = cls;
      entry.append(text);
      legend.appendChild(entry);
    };
    addLegend("dsm-fwd", S.dsmForward);
    addLegend("dsm-back", S.dsmBack);
    addLegend("dsm-diag", S.dsmDiagonal);

    relations.replaceChildren();
    const hint = relations.appendChild(document.createElement("div"));
    hint.className = "hint";
    hint.textContent = S.dsmHint + (inspectOn ? ` ${S.inspectHint}` : "");

    dsmContainer.style.top = `${bar.getBoundingClientRect().bottom}px`;

    if (!dsm.nodes.length) {
      dsmState = null;
      return;
    }

    const cellLookup = new Map();
    for (const c of dsm.cells) cellLookup.set(`${c.row}:${c.col}`, c);

    const table = document.createElement("table");
    table.className = "dsm-table";
    const thead = table.appendChild(document.createElement("thead"));
    const headRow = thead.appendChild(document.createElement("tr"));
    const corner = headRow.appendChild(document.createElement("th"));
    corner.className = "dsm-corner";
    corner.textContent = `${S.modules} (${dsm.nodes.length})`;

    const colHeaders = [];
    const rowHeaders = [];
    const cellGrid = Array.from({ length: dsm.nodes.length }, () => []);
    let crossRow = -1, crossCol = -1;

    const setCross = (r, c) => {
      if (crossRow >= 0) {
        rowHeaders[crossRow].classList.remove("dsm-cross");
        for (const td of cellGrid[crossRow]) td.classList.remove("dsm-cross");
      }
      if (crossCol >= 0) {
        colHeaders[crossCol].classList.remove("dsm-cross");
        for (let i = 0; i < dsm.nodes.length; i++) cellGrid[i][crossCol].classList.remove("dsm-cross");
      }
      crossRow = r;
      crossCol = c;
      if (r >= 0) {
        rowHeaders[r].classList.add("dsm-cross");
        for (const td of cellGrid[r]) td.classList.add("dsm-cross");
      }
      if (c >= 0) {
        colHeaders[c].classList.add("dsm-cross");
        for (let i = 0; i < dsm.nodes.length; i++) cellGrid[i][c].classList.add("dsm-cross");
      }
    };

    dsm.nodes.forEach((node, colIdx) => {
      const th = headRow.appendChild(document.createElement("th"));
      th.className = `dsm-col${node.cycle ? " cycle" : ""}`;
      th.title = `${colIdx + 1}. ${node.id}`;
      const inner = th.appendChild(document.createElement("div"));
      inner.textContent = `${colIdx + 1}. ${node.label}`;
      th.addEventListener("mouseenter", () => { setCross(-1, colIdx); describeDsmModule(dsm, colIdx); });
      th.addEventListener("mouseleave", () => setCross(-1, -1));
      th.addEventListener("click", () => clicked(() => vscode.postMessage({ type: "focus", module: node.id })));
      th.addEventListener("dblclick", () => inspect({ id: node.id, role: "module", language: node.language }));
      colHeaders.push(th);
    });

    const tbody = table.appendChild(document.createElement("tbody"));
    dsm.nodes.forEach((node, rowIdx) => {
      const tr = tbody.appendChild(document.createElement("tr"));
      const th = tr.appendChild(document.createElement("th"));
      th.className = `dsm-row${node.cycle ? " cycle" : ""}`;
      th.title = `${rowIdx + 1}. ${node.id}`;
      const idxSpan = th.appendChild(document.createElement("span"));
      idxSpan.className = "dsm-idx";
      idxSpan.textContent = String(rowIdx + 1);
      const dot = th.appendChild(document.createElement("span"));
      dot.className = `dsm-dot layer-${Math.min(node.layer, colors - 1)}`;
      th.append(node.label);
      th.addEventListener("mouseenter", () => { setCross(rowIdx, -1); describeDsmModule(dsm, rowIdx); });
      th.addEventListener("mouseleave", () => setCross(-1, -1));
      th.addEventListener("click", () => clicked(() => vscode.postMessage({ type: "focus", module: node.id })));
      th.addEventListener("dblclick", () => inspect({ id: node.id, role: "module", language: node.language }));
      rowHeaders.push(th);

      dsm.nodes.forEach((colNode, colIdx) => {
        const td = tr.appendChild(document.createElement("td"));
        td.className = "dsm-cell";
        const cell = cellLookup.get(`${rowIdx}:${colIdx}`);
        if (rowIdx === colIdx) {
          td.classList.add("diag");
          td.textContent = "·";
          td.title = node.id;
        } else if (cell) {
          if (cell.backEdge) td.classList.add(cell.weight >= 5 ? "back-hi" : "back");
          else td.classList.add(cell.weight >= 8 ? "fwd-hi" : cell.weight >= 3 ? "fwd-med" : "fwd");
          td.textContent = String(cell.weight);
          td.title = `${node.label} → ${colNode.label} (${cell.weight})${cell.backEdge ? ` · ${S.dsmBack}` : ""}`;
          td.addEventListener("click", () => vscode.postMessage({ type: "focus", module: node.id, peer: colNode.id }));
        }
        td.addEventListener("mouseenter", () => {
          setCross(rowIdx, colIdx);
          if (cell) describeDsmCell(dsm, cell);
          else describeDsmModule(dsm, rowIdx);
        });
        td.addEventListener("mouseleave", () => setCross(-1, -1));
        cellGrid[rowIdx].push(td);
      });
    });

    dsmContainer.appendChild(table);
    dsmState = { dsm, rowHeaders, colHeaders, cellGrid };

    if (reveal) {
      const idx = dsm.nodes.findIndex((n) => n.id === reveal);
      if (idx >= 0) selectDsmIndex(idx);
    }
    if (searchQuery) updateDsmSearch();
  }

  // Architecture View (Stage 33, D-076)
  const ARCH_ROLE_COLORS = {
    presentation: "#3b8eea",
    driving: "#3b8eea",
    view: "#3b8eea",
    adapters: "#3b8eea",
    application: "#8175e8",
    controller: "#8175e8",
    ports: "#8175e8",
    domain: "#2bb39a",
    core: "#2bb39a",
    model: "#2bb39a",
    kernel: "#2bb39a",
    infrastructure: "#e6a23c",
    driven: "#e6a23c",
    plugin: "#e6a23c",
    shared: "#7c8b9e",
    unassigned: "#8a94a6",
  };
  const STAGE_COLORS = ["#3b8eea", "#2bb39a", "#8175e8", "#e6a23c", "#c768d0", "#85b83b"];

  function archRoleColor(role) {
    if (ARCH_ROLE_COLORS[role]) return ARCH_ROLE_COLORS[role];
    const m = /^stage-(\d+)$/.exec(role);
    if (m) return STAGE_COLORS[(Number(m[1]) - 1) % STAGE_COLORS.length];
    return "#7c8b9e";
  }

  function archRoleName(role) {
    if (S?.archRoles?.[role]) return S.archRoles[role];
    const m = /^stage-(\d+)$/.exec(role);
    if (m && S?.archStage) return fmt(S.archStage, m[1]);
    return role;
  }

  function archPatternName(pattern) {
    return S?.archPatterns?.[pattern] ?? pattern;
  }

  function buildZoneTiles(zone, reveal) {
    const mods = zone.modules;
    if (mods.length <= 14) return mods.map((m) => ({ kind: "module", id: m.id, label: m.name, mod: m, memberIds: [m.id] }));
    const byFolder = new Map();
    for (const m of mods) {
      const f = m.folder || "";
      let list = byFolder.get(f);
      if (!list) byFolder.set(f, (list = []));
      list.push(m);
    }
    const tiles = [];
    for (const [folder, list] of byFolder.entries()) {
      const key = `${zone.id}:${folder}`;
      const containsReveal = Boolean(reveal && list.some((m) => m.id === reveal));
      if (folder && list.length >= 3 && !archExpandedFolders.has(key) && !containsReveal) {
        const shortName = folder.split("/").slice(-2).join("/");
        tiles.push({
          kind: "folder",
          id: `folder:${key}`,
          folderKey: key,
          label: fmt(S.archFolderChip, shortName, list.length),
          memberIds: list.map((m) => m.id),
          mods: list,
        });
      } else {
        for (const m of list) tiles.push({ kind: "module", id: m.id, label: m.name, mod: m, memberIds: [m.id] });
      }
    }
    return tiles;
  }

  function layoutTilesInBox(tiles, boxX, boxY, boxW, headerH, pad) {
    const tileH = 26;
    const gapX = 8;
    const gapY = 8;
    const innerW = Math.max(140, boxW - pad * 2);
    const cols = Math.max(1, Math.min(tiles.length || 1, Math.floor((innerW + gapX) / 142)));
    const tileW = Math.min(188, Math.floor((innerW - gapX * (cols - 1)) / cols));
    const placed = [];
    tiles.forEach((tile, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = boxX + pad + col * (tileW + gapX);
      const y = boxY + headerH + row * (tileH + gapY);
      placed.push({ tile, x, y, w: tileW, h: tileH, cx: x + tileW / 2, cy: y + tileH / 2 });
    });
    const rows = Math.max(1, Math.ceil(tiles.length / cols));
    const height = headerH + rows * tileH + Math.max(0, rows - 1) * gapY + pad;
    return { placed, height };
  }

  function drawArchFlowArrow(parent, x1, y1, x2, y2) {
    element("line", { x1, y1, x2, y2, class: "arch-flow-arrow" }, parent);
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const s = 6;
    const px = -uy * (s * 0.55);
    const py = ux * (s * 0.55);
    element("polygon", {
      class: "arch-flow-head",
      points: `${x2},${y2} ${x2 - ux * s + px},${y2 - uy * s + py} ${x2 - ux * s - px},${y2 - uy * s - py}`,
    }, parent);
  }

  function drawArchEdgePath(parent, x1, y1, x2, y2, cls, bend, bidirectional = false, weight = 1) {
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy) || 1;
    const nx = -dy / dist;
    const ny = dx / dist;
    const curve = Math.min(64, Math.max(18, dist * 0.16)) * bend;
    const cx = mx + nx * curve;
    const cy = my + ny * curve;
    const d = `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
    const path = element("path", { d, class: `arch-edge ${cls}` }, parent);
    if (weight > 1 && !cls.includes("violation")) {
      path.style.strokeWidth = (1.25 + Math.min(1.95, Math.log2(weight) * 0.32)).toFixed(2);
    }
    const makeHead = (tipBaseX, tipBaseY, fromX, fromY) => {
      const tx = tipBaseX - fromX;
      const ty = tipBaseY - fromY;
      const tlen = Math.hypot(tx, ty) || 1;
      const ux = tx / tlen;
      const uy = ty / tlen;
      const tipX = tipBaseX - ux * 4;
      const tipY = tipBaseY - uy * 4;
      const s = cls.includes("violation") ? 8 : 6;
      const px = -uy * (s * 0.52);
      const py = ux * (s * 0.52);
      return element("polygon", {
        class: `arch-edge-head ${cls}`,
        points: `${tipX},${tipY} ${tipX - ux * s + px},${tipY - uy * s + py} ${tipX - ux * s - px},${tipY - uy * s - py}`,
      }, parent);
    };
    const head = makeHead(x2, y2, cx, cy);
    const head2 = bidirectional ? makeHead(x1, y1, cx, cy) : null;
    return { path, head, head2 };
  }

  function describeArchModule(report, mod) {
    relations.replaceChildren();
    const head = relations.appendChild(document.createElement("div"));
    head.className = "rel-head";
    const titleEl = head.appendChild(document.createElement("b"));
    titleEl.textContent = mod.name;
    const actions = head.appendChild(document.createElement("div"));
    actions.className = "rel-actions";
    const typesBtn = actions.appendChild(document.createElement("button"));
    typesBtn.type = "button";
    typesBtn.className = "rel-btn";
    typesBtn.textContent = S.archOpenTypes;
    typesBtn.addEventListener("click", () => vscode.postMessage({ type: "focus", module: mod.id }));
    if (inspectOn) {
      const scoreBtn = actions.appendChild(document.createElement("button"));
      scoreBtn.type = "button";
      scoreBtn.className = "rel-btn";
      scoreBtn.textContent = S.archOpenScore;
      scoreBtn.addEventListener("click", () => vscode.postMessage({ type: "inspect", language: mod.language, role: "module", id: mod.id }));
    }
    if (S.excludeModuleBtn) {
      const exBtn = actions.appendChild(document.createElement("button"));
      exBtn.type = "button";
      exBtn.className = "rel-btn";
      exBtn.textContent = S.excludeModuleBtn;
      exBtn.title = S.excludeModuleTip;
      exBtn.addEventListener("click", () => vscode.postMessage({ type: "excludeModule", module: mod.id, folder: mod.folder, label: mod.name }));
    }
    if (S.copyAi) {
      const copyBtn = actions.appendChild(document.createElement("button"));
      copyBtn.type = "button";
      copyBtn.className = "rel-btn";
      copyBtn.textContent = S.copyAi;
      copyBtn.title = S.copyAiTip;
      copyBtn.addEventListener("click", () => vscode.postMessage({ type: "copyAi", node: { id: mod.id, label: mod.name, language: mod.language, role: "module" } }));
    }
    if (S.askAi) {
      const askBtn = actions.appendChild(document.createElement("button"));
      askBtn.type = "button";
      askBtn.className = "rel-btn";
      askBtn.textContent = S.askAi;
      askBtn.title = S.askAiTip;
      askBtn.addEventListener("click", () => vscode.postMessage({ type: "askAi", node: { id: mod.id, label: mod.name, language: mod.language, role: "module" } }));
    }

    if (revealedFile && mod.id === revealedModuleId) {
      appendFileBanner(relations, mod.id, revealedFile);
    }

    const meta = relations.appendChild(document.createElement("div"));
    meta.className = "hint";
    meta.textContent = `${fmt(S.archRoleLabel, archRoleName(mod.role))}${mod.matchedBy ? ` (${mod.matchedBy})` : ""} · Ca=${mod.ca}, Ce=${mod.ce}`;

    const outEdges = report.edges.filter((e) => e.from === mod.id);
    const inEdges = report.edges.filter((e) => e.to === mod.id);
    const nameOf = (id) => report.modules.find((m) => m.id === id)?.name ?? id;

    if (outEdges.length) {
      const line = relations.appendChild(document.createElement("div"));
      const verb = line.appendChild(document.createElement("span"));
      verb.className = "verb";
      verb.textContent = `${S.dsmDependsOn}: `;
      line.appendChild(document.createTextNode(outEdges.map((e) => `${nameOf(e.to)}${e.violation ? " ⚠" : ""}`).join(", ")));
    }
    if (inEdges.length) {
      const line = relations.appendChild(document.createElement("div"));
      const verb = line.appendChild(document.createElement("span"));
      verb.className = "verb";
      verb.textContent = `${S.dsmDependedBy}: `;
      line.appendChild(document.createTextNode(inEdges.map((e) => `${nameOf(e.from)}${e.violation ? " ⚠" : ""}`).join(", ")));
    }
    if (!outEdges.length && !inEdges.length) {
      const none = relations.appendChild(document.createElement("div"));
      none.className = "hint";
      none.textContent = S.noLinks;
    }
    if (externalPackages[mod.id]?.length && S.externalPackagesLabel) {
      const extRow = relations.appendChild(document.createElement("div"));
      const extLabel = extRow.appendChild(document.createElement("span"));
      extLabel.className = "verb";
      extLabel.textContent = `${S.externalPackagesLabel}: `;
      extRow.appendChild(document.createTextNode(externalPackages[mod.id].join(", ")));
    }

    const hint = relations.appendChild(document.createElement("div"));
    hint.className = "hint";
    hint.textContent = inspectOn ? `${S.archHint} ${S.inspectHint}` : S.archHint;
  }

  function updateArchHighlight() {
    if (!archState) return;
    const { tileItems, edgeItems, selectedModId, hoveredModId, activeViolationId } = archState;
    const activeId = hoveredModId ?? selectedModId;
    const q = searchQuery.toLowerCase();

    const connected = new Set();
    if (activeId) {
      connected.add(activeId);
      for (const e of edgeItems) {
        if (e.fromIds.has(activeId) || e.toIds.has(activeId)) {
          for (const id of e.fromIds) connected.add(id);
          for (const id of e.toIds) connected.add(id);
        }
      }
    }
    if (activeViolationId) {
      for (const e of edgeItems) {
        if (e.violationId === activeViolationId) {
          for (const id of e.fromIds) connected.add(id);
          for (const id of e.toIds) connected.add(id);
        }
      }
    }

    for (const t of tileItems) {
      const matchesSearch = !q || t.label.toLowerCase().includes(q) || t.memberIds.some((id) => id.toLowerCase().includes(q));
      const isSelected = Boolean(selectedModId && t.memberIds.includes(selectedModId));
      const inFocus = connected.size ? t.memberIds.some((id) => connected.has(id)) : true;
      t.g.classList.toggle("selected", isSelected);
      t.g.classList.toggle("arch-dim", (q && !matchesSearch) || (connected.size > 0 && !inFocus));
    }

    for (const e of edgeItems) {
      const touchesActive = Boolean(activeId && (e.fromIds.has(activeId) || e.toIds.has(activeId)));
      const isActiveV = Boolean(activeViolationId && e.violationId === activeViolationId);
      if (e.isViolation) {
        const show = !activeViolationId || isActiveV;
        e.path.style.display = "";
        e.head.style.display = "";
        e.path.classList.toggle("hl", isActiveV || touchesActive);
        e.path.classList.toggle("arch-dim", !show || (activeId && !touchesActive && !isActiveV));
        e.head.classList.toggle("arch-dim", !show || (activeId && !touchesActive && !isActiveV));
      } else {
        const visible = archShowAllLinks || touchesActive;
        e.path.style.display = visible ? "" : "none";
        e.head.style.display = visible ? "" : "none";
        if (e.head2) e.head2.style.display = visible ? "" : "none";
        e.path.classList.toggle("near", touchesActive);
        e.head.classList.toggle("near", touchesActive);
        if (e.head2) e.head2.classList.toggle("near", touchesActive);
        e.path.classList.toggle("arch-dim", visible && activeId && !touchesActive);
        e.head.classList.toggle("arch-dim", visible && activeId && !touchesActive);
        if (e.head2) e.head2.classList.toggle("arch-dim", visible && activeId && !touchesActive);
      }
    }
  }

  function drawArchitecture(report, reveal, revealFile) {
    viewKind = "architecture";
    scene = null;
    dsmState = null;
    typeArchState = null;
    revealedModuleId = reveal ?? null;
    revealedFile = revealFile ?? null;
    highlightFile = null;
    spotlight = null;
    svg.hidden = true;
    svg.replaceChildren();
    dsmContainer.hidden = true;
    dsmContainer.replaceChildren();
    archContainer.hidden = false;
    archContainer.replaceChildren();
    relations.replaceChildren();

    syncToolbarNav("module", "architecture", "");
    if (typeGroupBySelect) typeGroupBySelect.hidden = true;
    if (displayMenu) {
      displayMenu.hidden = true;
      displayMenu.open = false;
    }
    if (egoSelect) egoSelect.hidden = true;
    legend.replaceChildren();

    if (archPatternSelect) {
      archPatternSelect.hidden = false;
      archPatternSelect.title = S.archPatternHint;
      const opts = [...archPatternSelect.options];
      for (const opt of opts) {
        opt.textContent = opt.value === "auto" ? `${S.archAuto} (${archPatternName(report.pattern)})` : archPatternName(opt.value);
      }
      archPatternSelect.value = report.requested;
    }
    if (archLinksToggle) {
      archLinksToggle.hidden = false;
      archLinksToggle.title = S.archAllLinksHint;
      archLinksToggle.lastChild.textContent = ` ${S.archAllLinks}`;
      archAllLinksCheck.checked = archShowAllLinks;
    }

    info.textContent = fmt(S.archSummary, archPatternName(report.pattern), report.fitScore, report.violations.length);

    if (!report.modules.length) {
      const empty = archContainer.appendChild(document.createElement("div"));
      empty.className = "arch-canvas";
      empty.textContent = S.archNoData;
      return;
    }

    const canvasWrap = archContainer.appendChild(document.createElement("div"));
    canvasWrap.className = "arch-canvas";
    const archSvg = element("svg", { class: "arch-svg" }, canvasWrap);

    const zonesLayer = element("g", {}, archSvg);
    const flowLayer = element("g", {}, archSvg);
    const edgesLayer = element("g", {}, archSvg);
    const tilesLayer = element("g", {}, archSvg);

    const violationCountByMod = new Map();
    for (const v of report.violations) {
      violationCountByMod.set(v.from, (violationCountByMod.get(v.from) ?? 0) + 1);
      violationCountByMod.set(v.to, (violationCountByMod.get(v.to) ?? 0) + 1);
    }

    const zoneById = new Map(report.zones.map((z) => [z.id, z]));
    const visibleZones = report.zones.filter((z) => z.modules.length > 0 || (z.id !== "unassigned" && z.id !== "shared"));
    const zoneBoxes = [];
    const tileItems = [];
    const modToTile = new Map();

    const registerZone = (zone, x, y, w, h, rx, placed) => {
      const color = archRoleColor(zone.id);
      const isUnassigned = zone.id === "unassigned";
      element("rect", {
        x, y, width: w, height: h, rx,
        class: isUnassigned ? "arch-zone-bg unassigned" : "arch-zone-bg",
        fill: color, stroke: color,
      }, zonesLayer);
      const title = element("text", { x: x + 14, y: y + 20, class: "arch-zone-title", fill: color }, zonesLayer);
      title.textContent = archRoleName(zone.id);
      const count = element("text", { x: x + w - 14, y: y + 20, class: "arch-zone-count" }, zonesLayer);
      count.textContent = String(zone.modules.length);
      const zonePrefix = `${zone.id}:`;
      const hasExpanded = [...archExpandedFolders].some((k) => k.startsWith(zonePrefix));
      if (hasExpanded) {
        const collapseBtn = element("text", { x: x + w - 42, y: y + 20, class: "arch-zone-collapse" }, zonesLayer);
        collapseBtn.textContent = S.archCollapseZone;
        collapseBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          for (const k of [...archExpandedFolders]) if (k.startsWith(zonePrefix)) archExpandedFolders.delete(k);
          drawArchitecture(report, archState?.selectedModId ?? undefined, revealedFile ?? undefined);
        });
      }
      zoneBoxes.push({ id: zone.id, x, y, w, h });

      for (const p of placed) {
        const g = element("g", { class: "arch-tile" }, tilesLayer);
        if (p.tile.kind === "folder") g.classList.add("folder-chip");
        const vCount = p.tile.memberIds.reduce((sum, id) => sum + (violationCountByMod.get(id) ?? 0), 0);
        if (vCount > 0) g.classList.add("has-violation");
        element("rect", { x: p.x, y: p.y, width: p.w, height: p.h, rx: 6 }, g);
        const dotColor = p.tile.mod?.inCycle ? "var(--vscode-errorForeground)" : color;
        element("circle", { cx: p.x + 11, cy: p.cy, r: 3.5, fill: dotColor }, g);
        const maxChars = Math.max(8, Math.floor((p.w - (vCount > 0 ? 44 : 26)) / 6.6));
        const label = p.tile.label.length > maxChars ? `${p.tile.label.slice(0, maxChars - 1)}…` : p.tile.label;
        const text = element("text", { x: p.x + 20, y: p.cy + 4 }, g);
        text.textContent = label;
        const titleNode = element("title", {}, g);
        titleNode.textContent = p.tile.kind === "folder" ? p.tile.memberIds.join("\n") : `${p.tile.mod.id} (${archRoleName(zone.id)})`;

        if (vCount > 0) {
          element("rect", { x: p.x + p.w - 22, y: p.y + 5, width: 16, height: 16, rx: 8, class: "tile-badge-bg" }, g);
          const badge = element("text", { x: p.x + p.w - 14, y: p.y + 16.5, class: "tile-badge" }, g);
          badge.textContent = String(vCount);
        }

        if (reveal && p.tile.memberIds.includes(reveal)) {
          element("rect", {
            x: p.x - 3, y: p.y - 3, width: p.w + 6, height: p.h + 6, rx: 8,
            class: "reveal-beacon pulse",
          }, g);
        }

        const item = { ...p, g, label: p.tile.label, memberIds: p.tile.memberIds, tile: p.tile };
        tileItems.push(item);
        for (const id of p.tile.memberIds) modToTile.set(id, item);
      }
    };

    const W = 820;
    const PAD = 14;
    const HEADER = 32;
    let totalW = W;
    let totalH = 120;

    const placeBottomExtras = (startY, width) => {
      let y = startY;
      for (const extraId of ["shared", "unassigned"]) {
        const z = zoneById.get(extraId);
        if (!z || !z.modules.length) continue;
        const tiles = buildZoneTiles(z, reveal);
        const lay = layoutTilesInBox(tiles, 20, y, width, HEADER, PAD);
        registerZone(z, 20, y, width, lay.height, 12, lay.placed);
        y += lay.height + 14;
      }
      return y;
    };

    if (report.pattern === "onion") {
      // Concentric nested rounded frames: Adapters (outer) -> Application (middle) -> Domain (inner)
      const adapters = zoneById.get("adapters") ?? { id: "adapters", order: 0, modules: [] };
      const application = zoneById.get("application") ?? { id: "application", order: 1, modules: [] };
      const domain = zoneById.get("domain") ?? { id: "domain", order: 2, modules: [] };

      const outerW = W;
      const midW = outerW - 44;
      const innerW = midW - 44;

      const domLay = layoutTilesInBox(buildZoneTiles(domain, reveal), 20 + 44, 0, innerW, HEADER, PAD);
      const appTopLay = layoutTilesInBox(buildZoneTiles(application, reveal), 20 + 22, 0, midW, HEADER, PAD);
      const adpTopLay = layoutTilesInBox(buildZoneTiles(adapters, reveal), 20, 0, outerW, HEADER, PAD);

      const adpY = 20;
      const appY = adpY + adpTopLay.height + 8;
      const domY = appY + appTopLay.height + 8;
      const domH = Math.max(76, domLay.height);
      const appH = (domY - appY) + domH + 18;
      const adpH = (appY - adpY) + appH + 18;

      const adpPlaced = layoutTilesInBox(buildZoneTiles(adapters, reveal), 20, adpY, outerW, HEADER, PAD).placed;
      const appPlaced = layoutTilesInBox(buildZoneTiles(application, reveal), 20 + 22, appY, midW, HEADER, PAD).placed;
      const domPlaced = layoutTilesInBox(buildZoneTiles(domain, reveal), 20 + 44, domY, innerW, HEADER, PAD).placed;

      registerZone(adapters, 20, adpY, outerW, adpH, 24, adpPlaced);
      registerZone(application, 20 + 22, appY, midW, appH, 18, appPlaced);
      registerZone(domain, 20 + 44, domY, innerW, domH, 14, domPlaced);

      totalH = placeBottomExtras(adpY + adpH + 16, outerW) + 20;
      totalW = outerW + 40;
    } else if (report.pattern === "hexagonal") {
      // Three-column composition: Driving -> [Ports / Core] <- Driven
      const driving = zoneById.get("driving") ?? { id: "driving", order: 0, modules: [] };
      const ports = zoneById.get("ports") ?? { id: "ports", order: 1, modules: [] };
      const core = zoneById.get("core") ?? { id: "core", order: 2, modules: [] };
      const driven = zoneById.get("driven") ?? { id: "driven", order: 3, modules: [] };

      const sideW = 240;
      const centerW = 300;
      const gap = 28;
      const xLeft = 20;
      const xCenter = xLeft + sideW + gap;
      const xRight = xCenter + centerW + gap;

      const drLay = layoutTilesInBox(buildZoneTiles(driving, reveal), xLeft, 20, sideW, HEADER, PAD);
      const poLay = layoutTilesInBox(buildZoneTiles(ports, reveal), xCenter, 20, centerW, HEADER, PAD);
      const coY = 20 + poLay.height + 14;
      const coLay = layoutTilesInBox(buildZoneTiles(core, reveal), xCenter, coY, centerW, HEADER, PAD);
      const dnLay = layoutTilesInBox(buildZoneTiles(driven, reveal), xRight, 20, sideW, HEADER, PAD);

      const centerH = poLay.height + 14 + coLay.height;
      const rowH = Math.max(drLay.height, centerH, dnLay.height, 140);

      registerZone(driving, xLeft, 20, sideW, rowH, 14, drLay.placed);
      registerZone(ports, xCenter, 20, centerW, poLay.height, 14, poLay.placed);
      registerZone(core, xCenter, coY, centerW, Math.max(coLay.height, rowH - poLay.height - 14), 18, coLay.placed);
      registerZone(driven, xRight, 20, sideW, rowH, 14, dnLay.placed);

      drawArchFlowArrow(flowLayer, xLeft + sideW + 3, 20 + rowH / 2, xCenter - 3, 20 + rowH / 2);
      drawArchFlowArrow(flowLayer, xRight - 3, 20 + rowH / 2, xCenter + centerW + 3, 20 + rowH / 2);

      const fullW = sideW * 2 + centerW + gap * 2;
      totalH = placeBottomExtras(20 + rowH + 16, fullW) + 20;
      totalW = fullW + 40;
    } else if (report.pattern === "mvc") {
      // Top row: View <-> Controller, Bottom: Model
      const viewZ = zoneById.get("view") ?? { id: "view", order: 0, modules: [] };
      const ctrlZ = zoneById.get("controller") ?? { id: "controller", order: 1, modules: [] };
      const modelZ = zoneById.get("model") ?? { id: "model", order: 2, modules: [] };

      const colW = (W - 28) / 2;
      const vLay = layoutTilesInBox(buildZoneTiles(viewZ, reveal), 20, 20, colW, HEADER, PAD);
      const cLay = layoutTilesInBox(buildZoneTiles(ctrlZ, reveal), 20 + colW + 28, 20, colW, HEADER, PAD);
      const topH = Math.max(vLay.height, cLay.height, 100);
      const mY = 20 + topH + 22;
      const mLay = layoutTilesInBox(buildZoneTiles(modelZ, reveal), 20, mY, W, HEADER, PAD);

      registerZone(viewZ, 20, 20, colW, topH, 14, vLay.placed);
      registerZone(ctrlZ, 20 + colW + 28, 20, colW, topH, 14, cLay.placed);
      registerZone(modelZ, 20, mY, W, Math.max(90, mLay.height), 14, mLay.placed);

      drawArchFlowArrow(flowLayer, 20 + colW + 4, 20 + topH / 2, 20 + colW + 24, 20 + topH / 2);
      drawArchFlowArrow(flowLayer, 20 + colW / 2, 20 + topH + 3, 20 + colW / 2, mY - 3);
      drawArchFlowArrow(flowLayer, 20 + colW + 28 + colW / 2, 20 + topH + 3, 20 + colW + 28 + colW / 2, mY - 3);

      totalH = placeBottomExtras(mY + Math.max(90, mLay.height) + 16, W) + 20;
      totalW = W + 40;
    } else if (report.pattern === "microkernel") {
      // Top: Plugins, Center/Bottom: Core / Kernel (arrows point inward: Plugins -> Kernel)
      const plugins = zoneById.get("plugin") ?? { id: "plugin", order: 1, modules: [] };
      const kernel = zoneById.get("kernel") ?? { id: "kernel", order: 0, modules: [] };

      const pLay = layoutTilesInBox(buildZoneTiles(plugins, reveal), 20, 20, W, HEADER, PAD);
      const kY = 20 + Math.max(96, pLay.height) + 24;
      const kLay = layoutTilesInBox(buildZoneTiles(kernel, reveal), 20 + 60, kY, W - 120, HEADER, PAD);

      registerZone(plugins, 20, 20, W, Math.max(96, pLay.height), 16, pLay.placed);
      registerZone(kernel, 20 + 60, kY, W - 120, Math.max(90, kLay.height), 18, kLay.placed);

      drawArchFlowArrow(flowLayer, 20 + W / 2, 20 + Math.max(96, pLay.height) + 3, 20 + W / 2, kY - 3);

      totalH = placeBottomExtras(kY + Math.max(90, kLay.height) + 16, W) + 20;
      totalW = W + 40;
    } else if (report.pattern === "pipeline") {
      // Horizontal stages left -> right
      const stages = visibleZones.filter((z) => z.id.startsWith("stage-"));
      const colW = Math.max(175, Math.min(220, Math.floor((W - Math.max(0, stages.length - 1) * 24) / Math.max(1, stages.length))));
      const gap = 24;
      let maxH = 120;
      const stageLayouts = stages.map((z, idx) => {
        const x = 20 + idx * (colW + gap);
        const lay = layoutTilesInBox(buildZoneTiles(z, reveal), x, 20, colW, HEADER, PAD);
        maxH = Math.max(maxH, lay.height);
        return { z, x, lay };
      });
      stageLayouts.forEach(({ z, x, lay }, idx) => {
        registerZone(z, x, 20, colW, maxH, 12, lay.placed);
        if (idx + 1 < stageLayouts.length) {
          drawArchFlowArrow(flowLayer, x + colW + 3, 20 + maxH / 2, x + colW + gap - 3, 20 + maxH / 2);
        }
      });
      const fullW = Math.max(W, stages.length * colW + Math.max(0, stages.length - 1) * gap);
      totalH = placeBottomExtras(20 + maxH + 16, fullW) + 20;
      totalW = fullW + 40;
    } else {
      // Layered (N-tier): vertical bands top -> bottom
      const mainZones = visibleZones.filter((z) => z.id !== "shared" && z.id !== "unassigned");
      let y = 20;
      mainZones.forEach((z, idx) => {
        const lay = layoutTilesInBox(buildZoneTiles(z, reveal), 20, y, W, HEADER, PAD);
        const h = Math.max(76, lay.height);
        registerZone(z, 20, y, W, h, 12, lay.placed);
        if (idx + 1 < mainZones.length) {
          drawArchFlowArrow(flowLayer, 20 + W / 2, y + h + 2, 20 + W / 2, y + h + 18);
        }
        y += h + 20;
      });
      totalH = placeBottomExtras(y, W) + 20;
      totalW = W + 40;
    }

    archSvg.setAttribute("viewBox", `0 0 ${totalW} ${totalH}`);
    archSvg.setAttribute("width", String(totalW));
    archSvg.setAttribute("height", String(totalH));

    // Draw edges between placed tiles — strictly at most one edge per unordered pair of tiles (no multi-edges).
    const edgeItems = [];
    const violationByPair = new Map(report.violations.map((v) => [`${v.from}\u0000${v.to}`, v]));
    const tilePairs = new Map();
    for (const e of report.edges) {
      const a = modToTile.get(e.from);
      const b = modToTile.get(e.to);
      if (!a || !b || a === b) continue;
      const ordered = a.tile.id < b.tile.id;
      const key = ordered ? `${a.tile.id}\u0000${b.tile.id}` : `${b.tile.id}\u0000${a.tile.id}`;
      const isViolation = Boolean(e.violation);
      const v = violationByPair.get(`${e.from}\u0000${e.to}`);
      let entry = tilePairs.get(key);
      if (!entry) {
        entry = { a, b, forward: true, backward: false, isViolation, violationId: v?.id ?? null, weight: e.count ?? 1 };
        tilePairs.set(key, entry);
      } else {
        if (entry.a === a) entry.forward = true;
        else entry.backward = true;
        entry.weight += e.count ?? 1;
        if (isViolation && !entry.isViolation) {
          entry.a = a;
          entry.b = b;
          entry.isViolation = true;
          entry.violationId = v?.id ?? null;
        }
      }
    }

    let edgeIdx = 0;
    for (const entry of tilePairs.values()) {
      const bend = (edgeIdx++ % 2 === 0 ? 1 : -1) * (entry.isViolation ? 1.15 : 0.75);
      const bidirectional = !entry.isViolation && entry.forward && entry.backward;
      const { path, head, head2 } = drawArchEdgePath(
        edgesLayer,
        entry.a.cx,
        entry.a.cy,
        entry.b.cx,
        entry.b.cy,
        entry.isViolation ? "violation" : "normal",
        bend,
        bidirectional,
        entry.weight,
      );
      edgeItems.push({
        path,
        head,
        head2,
        isViolation: entry.isViolation,
        violationId: entry.violationId,
        fromIds: new Set(entry.a.memberIds),
        toIds: new Set(entry.b.memberIds),
      });
    }

    archState = {
      report,
      tileItems,
      edgeItems,
      selectedModId: reveal ?? null,
      hoveredModId: null,
      activeViolationId: null,
    };

    // Wire tile interactions
    for (const item of tileItems) {
      item.g.addEventListener("mouseenter", () => {
        if (!archState) return;
        archState.hoveredModId = item.memberIds[0];
        updateArchHighlight();
        if (item.tile.kind === "module") describeArchModule(report, item.tile.mod);
      });
      item.g.addEventListener("mouseleave", () => {
        if (!archState) return;
        archState.hoveredModId = null;
        updateArchHighlight();
      });
      item.g.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (item.tile.kind === "folder") {
          archExpandedFolders.add(item.tile.folderKey);
          drawArchitecture(report, archState?.selectedModId ?? undefined, revealedFile ?? undefined);
          return;
        }
        if (!archState) return;
        archState.selectedModId = item.tile.mod.id;
        archState.activeViolationId = null;
        updateArchHighlight();
        describeArchModule(report, item.tile.mod);
      });
      item.g.addEventListener("dblclick", (ev) => {
        ev.stopPropagation();
        if (item.tile.kind !== "module") return;
        vscode.postMessage({ type: "focus", module: item.tile.mod.id });
      });
    }

    canvasWrap.addEventListener("click", () => {
      if (!archState) return;
      archState.selectedModId = null;
      archState.activeViolationId = null;
      relations.replaceChildren();
      updateArchHighlight();
    });

    // Right side panel: pattern summary + clickable violations list
    const sidePanel = archContainer.appendChild(document.createElement("aside"));
    sidePanel.className = "arch-panel";

    const pHead = sidePanel.appendChild(document.createElement("div"));
    pHead.className = "arch-panel-head";
    const pTitle = pHead.appendChild(document.createElement("div"));
    pTitle.className = "arch-panel-title";
    const titleSpan = pTitle.appendChild(document.createElement("span"));
    titleSpan.textContent = `${archPatternName(report.pattern)} (${report.mode === "auto" ? S.archAutoDetected : S.archManualMode})`;
    const conf = pTitle.appendChild(document.createElement("span"));
    conf.className = `arch-conf ${report.confidence}`;
    conf.textContent = S.archConfidence?.[report.confidence] ?? report.confidence;

    const pMeta = pHead.appendChild(document.createElement("div"));
    pMeta.className = "arch-panel-meta";
    pMeta.textContent = fmt(S.archFitBadge, report.fitScore, report.coverage, report.compliance);

    if (S.copyAi || S.askAi || excludedCount > 0) {
      const pActions = pHead.appendChild(document.createElement("div"));
      pActions.className = "arch-panel-actions";
      if (S.copyAi) {
        const copyOverviewBtn = pActions.appendChild(document.createElement("button"));
        copyOverviewBtn.type = "button";
        copyOverviewBtn.textContent = S.copyAi;
        copyOverviewBtn.title = S.copyAiTip;
        copyOverviewBtn.addEventListener("click", () => vscode.postMessage({ type: "archCopyAi" }));
      }
      if (S.askAi) {
        const askOverviewBtn = pActions.appendChild(document.createElement("button"));
        askOverviewBtn.type = "button";
        askOverviewBtn.textContent = S.askAi;
        askOverviewBtn.title = S.askAiTip;
        askOverviewBtn.addEventListener("click", () => vscode.postMessage({ type: "archAskAi" }));
      }
      if (excludedCount > 0 && S.excludedCountBadge) {
        const exBadge = pActions.appendChild(document.createElement("button"));
        exBadge.type = "button";
        exBadge.textContent = fmt(S.excludedCountBadge, excludedCount);
        exBadge.title = S.excludedCountTip;
        exBadge.addEventListener("click", () => vscode.postMessage({ type: "manageExcludes" }));
      }
    }

    if (report.classifiedModules === 0 || report.totalModules <= 3) {
      const hintBox = sidePanel.appendChild(document.createElement("div"));
      hintBox.className = "arch-hint-box";
      const hintText = hintBox.appendChild(document.createElement("div"));
      hintText.textContent = S.archSmallHint;
      const switchBtn = hintBox.appendChild(document.createElement("button"));
      switchBtn.type = "button";
      switchBtn.textContent = S.archSwitchToGraph;
      switchBtn.addEventListener("click", () => vscode.postMessage({ type: "viewMode", mode: "graph" }));
    }

    if (!report.violations.length) {
      const ok = sidePanel.appendChild(document.createElement("div"));
      ok.className = "arch-ok";
      ok.textContent = S.archNoViolations;
    } else {
      const vHeading = sidePanel.appendChild(document.createElement("div"));
      vHeading.style.fontWeight = "600";
      vHeading.style.marginBottom = "8px";
      vHeading.textContent = fmt(S.archViolationsTitle, report.violations.length);

      const vList = sidePanel.appendChild(document.createElement("div"));
      vList.className = "arch-v-list";

      for (const v of report.violations) {
        const card = vList.appendChild(document.createElement("div"));
        card.className = "arch-v-item";
        const route = card.appendChild(document.createElement("div"));
        route.className = "arch-v-route";
        route.textContent = `${v.fromName} → ${v.toName}`;

        const meta = card.appendChild(document.createElement("div"));
        meta.className = "arch-v-meta";
        const kindLabel = S.archViolationKinds?.[v.kind] ?? v.kind;
        meta.textContent = `${kindLabel} · ${archRoleName(v.fromRole)} → ${archRoleName(v.toRole)} (${v.count})`;

        const btns = card.appendChild(document.createElement("div"));
        btns.className = "arch-v-btns";

        if (v.file) {
          const codeBtn = btns.appendChild(document.createElement("button"));
          codeBtn.type = "button";
          codeBtn.textContent = `${S.archOpenCode} :${v.line}`;
          codeBtn.title = `${v.file}:${v.line}`;
          codeBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            vscode.postMessage({ type: "open", language: v.language, file: v.file, line: v.line });
          });
        }

        const pairBtn = btns.appendChild(document.createElement("button"));
        pairBtn.type = "button";
        pairBtn.textContent = S.archOpenPair;
        pairBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          vscode.postMessage({ type: "focus", module: v.from, peer: v.to });
        });

        if (S.copyAi) {
          const aiBtn = btns.appendChild(document.createElement("button"));
          aiBtn.type = "button";
          aiBtn.textContent = S.copyAi;
          aiBtn.title = S.copyAiTip;
          aiBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            vscode.postMessage({ type: "archCopyAi", violationId: v.id });
          });
        }

        if (S.askAi) {
          const chatBtn = btns.appendChild(document.createElement("button"));
          chatBtn.type = "button";
          chatBtn.textContent = S.askAi;
          chatBtn.title = S.askAiTip;
          chatBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            vscode.postMessage({ type: "archAskAi", violationId: v.id });
          });
        }

        card.addEventListener("mouseenter", () => {
          if (!archState) return;
          archState.activeViolationId = v.id;
          updateArchHighlight();
        });
        card.addEventListener("mouseleave", () => {
          if (!archState) return;
          archState.activeViolationId = null;
          updateArchHighlight();
        });
        card.addEventListener("click", () => {
          if (!archState) return;
          archState.activeViolationId = archState.activeViolationId === v.id ? null : v.id;
          archState.selectedModId = v.from;
          updateArchHighlight();
          const targetTile = modToTile.get(v.from);
          if (targetTile) targetTile.g.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
        });
      }
    }

    if (reveal) {
      const mod = report.modules.find((m) => m.id === reveal);
      const tile = modToTile.get(reveal);
      if (mod) describeArchModule(report, mod);
      if (tile) tile.g.scrollIntoView({ block: "center", inline: "center" });
    }
    updateArchHighlight();
  }

  // --- Type Architecture View (colored zones for types inside a module or a pair) ---
  const TYPE_ROLE_COLORS = {
    entrypoints: "#3b8eea",
    contracts: "#2bb39a",
    core: "#8175e8",
    data: "#e6a23c",
    utilities: "#85b83b",
    external: "#7c8b9e",
  };

  function typeRoleColor(role) {
    return TYPE_ROLE_COLORS[role] ?? "#7c8b9e";
  }

  function typeZoneLabel(zone) {
    if (zone.label) return zone.label;
    return S?.typeRoles?.[zone.id] ?? zone.id;
  }

  function buildTypeZoneTiles(zone, activeHighlightFile) {
    const items = zone.items;
    if (items.length <= 16) {
      return items.map((it) => ({ kind: "type", id: it.id, label: it.name, item: it, memberIds: [it.id] }));
    }
    const byFile = new Map();
    for (const it of items) {
      const f = it.file || "";
      let list = byFile.get(f);
      if (!list) byFile.set(f, (list = []));
      list.push(it);
    }
    const tiles = [];
    for (const [filePath, list] of byFile.entries()) {
      const key = `${zone.id}:${filePath}`;
      const containsHighlight = Boolean(activeHighlightFile && list.some((it) => it.file === activeHighlightFile));
      if (filePath && list.length >= 3 && !typeArchExpandedFiles.has(key) && !containsHighlight) {
        const shortName = filePath.split("/").slice(-1)[0];
        tiles.push({
          kind: "file",
          id: `file:${key}`,
          fileKey: key,
          label: fmt(S.typeArchFileChip, shortName, list.length),
          memberIds: list.map((it) => it.id),
          items: list,
        });
      } else {
        for (const it of list) tiles.push({ kind: "type", id: it.id, label: it.name, item: it, memberIds: [it.id] });
      }
    }
    return tiles;
  }

  function describeTypeArchItem(report, item) {
    relations.replaceChildren();
    const head = relations.appendChild(document.createElement("div"));
    head.className = "rel-head";
    const heading = head.appendChild(document.createElement("b"));
    heading.textContent = `${item.name} (${item.kindLabel})`;

    const actions = head.appendChild(document.createElement("span"));
    actions.className = "rel-actions";

    if (item.isPeer) {
      const pairBtn = actions.appendChild(document.createElement("button"));
      pairBtn.className = "rel-btn";
      pairBtn.type = "button";
      pairBtn.textContent = fmt(S.typeArchOpenPeer, report.moduleName, item.name);
      pairBtn.addEventListener("click", () => vscode.postMessage({ type: "focus", module: report.module, peer: item.id }));
    } else if (item.file) {
      const codeBtn = actions.appendChild(document.createElement("button"));
      codeBtn.className = "rel-btn";
      codeBtn.type = "button";
      codeBtn.textContent = item.line ? `${S.archOpenCode} :${item.line}` : S.archOpenCode;
      codeBtn.title = item.line ? `${item.file}:${item.line}` : item.file;
      codeBtn.addEventListener("click", () => vscode.postMessage({ type: "open", language: item.language, file: item.file, line: item.line ?? 1 }));
    }

    if (S.copyAi) {
      const copyBtn = actions.appendChild(document.createElement("button"));
      copyBtn.className = "rel-btn";
      copyBtn.type = "button";
      copyBtn.textContent = S.copyAi;
      copyBtn.title = S.copyAiTip;
      copyBtn.addEventListener("click", () => vscode.postMessage({
        type: "copyAi",
        node: { id: item.id, label: item.name, language: item.language, role: item.isPeer ? "module" : "type", file: item.file, line: item.line },
      }));
    }
    if (S.askAi) {
      const askBtn = actions.appendChild(document.createElement("button"));
      askBtn.className = "rel-btn";
      askBtn.type = "button";
      askBtn.textContent = S.askAi;
      askBtn.title = S.askAiTip;
      askBtn.addEventListener("click", () => vscode.postMessage({
        type: "askAi",
        node: { id: item.id, label: item.name, language: item.language, role: item.isPeer ? "module" : "type", file: item.file, line: item.line },
      }));
    }

    const meta = relations.appendChild(document.createElement("div"));
    meta.className = "hint";
    const roleLabel = S?.typeRoles?.[item.role] ?? item.role;
    const metricParts = [];
    if (item.metrics?.wmc !== undefined) metricParts.push(`WMC ${item.metrics.wmc}`);
    if (item.metrics?.cbo !== undefined) metricParts.push(`CBO ${item.metrics.cbo}`);
    if (item.metrics?.lcom4 !== undefined) metricParts.push(`LCOM4 ${item.metrics.lcom4}`);
    if (item.metrics?.dit !== undefined) metricParts.push(`DIT ${item.metrics.dit}`);
    meta.textContent = [roleLabel, item.file, metricParts.join(" · ")].filter(Boolean).join(" · ");

    const itemById = new Map(report.items.map((x) => [x.id, x]));
    const nameOf = (id) => itemById.get(id)?.name ?? id;
    const outLinks = [];
    const inLinks = [];
    for (const e of report.edges) {
      const kindsText = e.kinds.map((k) => kindOf(k).name).join(", ");
      const viaText = e.via?.length ? ` (${e.via.slice(0, 2).join(", ")}${e.via.length > 2 ? ` +${e.via.length - 2}` : ""})` : "";
      if (e.from === item.id) {
        outLinks.push(`${nameOf(e.to)} [${kindsText}]${viaText}${e.cycle ? " ⚠" : ""}`);
        if (e.bidirectional) inLinks.push(`${nameOf(e.to)} [${kindsText}]${viaText}${e.cycle ? " ⚠" : ""}`);
      } else if (e.to === item.id) {
        inLinks.push(`${nameOf(e.from)} [${kindsText}]${viaText}${e.cycle ? " ⚠" : ""}`);
        if (e.bidirectional) outLinks.push(`${nameOf(e.from)} [${kindsText}]${viaText}${e.cycle ? " ⚠" : ""}`);
      }
    }

    if (outLinks.length) {
      const line = relations.appendChild(document.createElement("div"));
      const verb = line.appendChild(document.createElement("span"));
      verb.className = "verb";
      verb.textContent = `${fmt(S.typeArchOutgoing, outLinks.length)}: `;
      line.appendChild(document.createTextNode(outLinks.join(", ")));
    }
    if (inLinks.length) {
      const line = relations.appendChild(document.createElement("div"));
      const verb = line.appendChild(document.createElement("span"));
      verb.className = "verb";
      verb.textContent = `${fmt(S.typeArchIncoming, inLinks.length)}: `;
      line.appendChild(document.createTextNode(inLinks.join(", ")));
    }
    if (!outLinks.length && !inLinks.length) {
      const none = relations.appendChild(document.createElement("div"));
      none.className = "hint";
      none.textContent = S.noLinks;
    }

    const hint = relations.appendChild(document.createElement("div"));
    hint.className = "hint";
    hint.textContent = inspectOn ? `${S.typeArchHint} ${S.inspectHint}` : S.typeArchHint;
  }

  function updateTypeArchHighlight() {
    if (!typeArchState) return;
    const { tileItems, edgeItems, selectedItemId, hoveredItemId } = typeArchState;
    const activeId = hoveredItemId ?? selectedItemId;
    const q = searchQuery.toLowerCase();

    const connected = new Set();
    if (activeId) {
      connected.add(activeId);
      for (const e of edgeItems) {
        if (e.fromIds.has(activeId) || e.toIds.has(activeId)) {
          for (const id of e.fromIds) connected.add(id);
          for (const id of e.toIds) connected.add(id);
        }
      }
    }

    for (const t of tileItems) {
      const matchesSearch = !q || t.label.toLowerCase().includes(q) || t.memberIds.some((id) => id.toLowerCase().includes(q));
      const isSelected = Boolean(selectedItemId && t.memberIds.includes(selectedItemId));
      const inFocus = connected.size ? t.memberIds.some((id) => connected.has(id)) : true;
      t.g.classList.toggle("selected", isSelected);
      t.g.classList.toggle("arch-dim", (q && !matchesSearch) || (connected.size > 0 && !inFocus));
    }

    for (const e of edgeItems) {
      const touchesActive = Boolean(activeId && (e.fromIds.has(activeId) || e.toIds.has(activeId)));
      if (e.isCycle) {
        e.path.style.display = "";
        e.head.style.display = "";
        if (e.head2) e.head2.style.display = "";
        e.path.classList.toggle("hl", touchesActive);
        e.path.classList.toggle("arch-dim", Boolean(activeId && !touchesActive));
        e.head.classList.toggle("arch-dim", Boolean(activeId && !touchesActive));
        if (e.head2) e.head2.classList.toggle("arch-dim", Boolean(activeId && !touchesActive));
      } else {
        const visible = archShowAllLinks || touchesActive;
        e.path.style.display = visible ? "" : "none";
        e.head.style.display = visible ? "" : "none";
        if (e.head2) e.head2.style.display = visible ? "" : "none";
        e.path.classList.toggle("near", touchesActive);
        e.head.classList.toggle("near", touchesActive);
        if (e.head2) e.head2.classList.toggle("near", touchesActive);
        e.path.classList.toggle("arch-dim", Boolean(visible && activeId && !touchesActive));
        e.head.classList.toggle("arch-dim", Boolean(visible && activeId && !touchesActive));
        if (e.head2) e.head2.classList.toggle("arch-dim", Boolean(visible && activeId && !touchesActive));
      }
    }
  }

  function drawTypeArchitecture(report, activeHighlightFile) {
    viewKind = "typeArchitecture";
    scene = null;
    dsmState = null;
    archState = null;
    revealedModuleId = null;
    revealedFile = null;
    highlightFile = activeHighlightFile ?? null;
    spotlight = null;
    svg.hidden = true;
    svg.replaceChildren();
    dsmContainer.hidden = true;
    dsmContainer.replaceChildren();
    archContainer.hidden = false;
    archContainer.replaceChildren();
    relations.replaceChildren();

    const crumbLabel = report.peerName ? `${report.moduleName} ↔ ${report.peerName}` : report.moduleName;
    syncToolbarNav("type", "type-arch", crumbLabel);
    if (archPatternSelect) archPatternSelect.hidden = true;
    if (typeGroupBySelect) {
      typeGroupBySelect.hidden = Boolean(report.peer);
      typeGroupBySelect.title = S.typeGroupByHint;
      const opts = [...typeGroupBySelect.options];
      for (const opt of opts) {
        opt.textContent = opt.value === "file" ? S.typeGroupByFile : S.typeGroupByRole;
      }
      typeGroupBySelect.value = report.groupBy;
    }
    if (archLinksToggle) {
      archLinksToggle.hidden = false;
      archLinksToggle.title = S.archAllLinksHint;
      archLinksToggle.lastChild.textContent = ` ${S.archAllLinks}`;
      archAllLinksCheck.checked = archShowAllLinks;
    }
    if (displayMenu) {
      displayMenu.hidden = true;
      displayMenu.open = false;
    }
    if (egoSelect) egoSelect.hidden = true;
    legend.replaceChildren();

    info.textContent = fmt(S.typeArchSummary, crumbLabel, report.totalTypes, report.totalEdges, report.cycleCount);

    if (!report.items.length) {
      const empty = archContainer.appendChild(document.createElement("div"));
      empty.className = "arch-canvas";
      empty.textContent = S.typeArchNoData;
      return;
    }

    const canvasWrap = archContainer.appendChild(document.createElement("div"));
    canvasWrap.className = "arch-canvas";
    const archSvg = element("svg", { class: "arch-svg" }, canvasWrap);

    const zonesLayer = element("g", {}, archSvg);
    const edgesLayer = element("g", {}, archSvg);
    const tilesLayer = element("g", {}, archSvg);

    const tileItems = [];
    const itemToTile = new Map();

    const registerTypeZone = (zone, x, y, w, h, rx, placed) => {
      const color = typeRoleColor(zone.colorRole);
      const isExternal = zone.id === "external";
      element("rect", {
        x, y, width: w, height: h, rx,
        class: isExternal ? "arch-zone-bg unassigned" : "arch-zone-bg",
        fill: color, stroke: color,
      }, zonesLayer);
      const zTitle = element("text", { x: x + 14, y: y + 20, class: "arch-zone-title", fill: color }, zonesLayer);
      zTitle.textContent = typeZoneLabel(zone);
      const zCount = element("text", { x: x + w - 14, y: y + 20, class: "arch-zone-count" }, zonesLayer);
      zCount.textContent = String(zone.items.length);
      const zonePrefix = `${zone.id}:`;
      const hasExpanded = [...typeArchExpandedFiles].some((k) => k.startsWith(zonePrefix));
      if (hasExpanded) {
        const collapseBtn = element("text", { x: x + w - 42, y: y + 20, class: "arch-zone-collapse" }, zonesLayer);
        collapseBtn.textContent = S.archCollapseZone;
        collapseBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          for (const k of [...typeArchExpandedFiles]) if (k.startsWith(zonePrefix)) typeArchExpandedFiles.delete(k);
          drawTypeArchitecture(report, activeHighlightFile);
        });
      }

      for (const p of placed) {
        const g = element("g", { class: "arch-tile" }, tilesLayer);
        if (p.tile.kind === "file") g.classList.add("folder-chip");
        const hasCycle = p.tile.kind === "type" && p.tile.item.inCycle;
        const isFileMatch = Boolean(activeHighlightFile && p.tile.kind === "type" && p.tile.item.file === activeHighlightFile);
        if (hasCycle) g.classList.add("has-violation");
        if (isFileMatch) g.classList.add("file-match");
        element("rect", { x: p.x, y: p.y, width: p.w, height: p.h, rx: 6 }, g);

        let textOffset = 9;
        if (p.tile.kind === "type") {
          element("rect", {
            x: p.x + 5,
            y: p.y + 5,
            width: 16,
            height: 16,
            rx: 4,
            class: "tile-kind-bg",
            style: `fill: ${color}`,
          }, g);
          const kText = element("text", {
            x: p.x + 13,
            y: p.y + 13,
            "dominant-baseline": "central",
            class: "tile-kind",
          }, g);
          kText.textContent = p.tile.item.kindShort;
          textOffset = 26;
        }

        const maxChars = Math.max(7, Math.floor((p.w - textOffset - 10) / 6.7));
        const text = p.tile.label.length > maxChars ? `${p.tile.label.slice(0, maxChars - 1)}…` : p.tile.label;
        const lbl = element("text", { x: p.x + textOffset, y: p.y + p.h / 2 + 4 }, g);
        lbl.textContent = text;

        const tooltip = p.tile.kind === "type"
          ? `${p.tile.item.name} (${p.tile.item.kindLabel})${p.tile.item.file ? `\n${p.tile.item.file}${p.tile.item.line ? `:${p.tile.item.line}` : ""}` : ""}`
          : p.tile.label;
        element("title", {}, g).textContent = tooltip;

        const entry = { g, tile: p.tile, x: p.x, y: p.y, w: p.w, h: p.h, cx: p.x + p.w / 2, cy: p.y + p.h / 2, label: p.tile.label, memberIds: p.tile.memberIds };
        tileItems.push(entry);
        for (const id of p.tile.memberIds) itemToTile.set(id, entry);
      }
    };

    const HEADER = 32;
    const PAD = 12;
    const W = 760;
    let totalW = W + 40;
    let totalH = 400;

    if (report.peer && report.zones.length === 2) {
      // Side-by-side pair of modules
      const colW = 370;
      const gap = 40;
      const z0 = report.zones[0];
      const z1 = report.zones[1];
      const l0 = layoutTilesInBox(buildTypeZoneTiles(z0, activeHighlightFile), 20, 20, colW, HEADER, PAD);
      const l1 = layoutTilesInBox(buildTypeZoneTiles(z1, activeHighlightFile), 20 + colW + gap, 20, colW, HEADER, PAD);
      const h = Math.max(120, l0.height, l1.height);
      registerTypeZone(z0, 20, 20, colW, h, 12, l0.placed);
      registerTypeZone(z1, 20 + colW + gap, 20, colW, h, 12, l1.placed);
      totalW = colW * 2 + gap + 40;
      totalH = h + 40;
    } else {
      let y = 20;
      for (const zone of report.zones) {
        const lay = layoutTilesInBox(buildTypeZoneTiles(zone, activeHighlightFile), 20, y, W, HEADER, PAD);
        const h = Math.max(70, lay.height);
        registerTypeZone(zone, 20, y, W, h, 12, lay.placed);
        y += h + 16;
      }
      totalH = y + 20;
    }

    archSvg.setAttribute("viewBox", `0 0 ${totalW} ${totalH}`);
    archSvg.setAttribute("width", String(totalW));
    archSvg.setAttribute("height", String(totalH));

    // Draw edges (already deduplicated to <= 1 edge per unordered pair in buildTypeArchitecture,
    // and deduplicated again across folded file chips).
    const edgeItems = [];
    const chipPairs = new Map();
    for (const e of report.edges) {
      const a = itemToTile.get(e.from);
      const b = itemToTile.get(e.to);
      if (!a || !b || a === b) continue;
      const ordered = a.tile.id < b.tile.id;
      const key = ordered ? `${a.tile.id}\u0000${b.tile.id}` : `${b.tile.id}\u0000${a.tile.id}`;
      let entry = chipPairs.get(key);
      if (!entry) {
        entry = { a, b, bidirectional: e.bidirectional, isCycle: e.cycle, weight: e.weight ?? 1 };
        chipPairs.set(key, entry);
      } else {
        if (entry.a !== a) entry.bidirectional = true;
        entry.bidirectional ||= e.bidirectional;
        entry.isCycle ||= e.cycle;
        entry.weight += e.weight ?? 1;
      }
    }

    let edgeIdx = 0;
    for (const entry of chipPairs.values()) {
      const bend = (edgeIdx++ % 2 === 0 ? 1 : -1) * (entry.isCycle ? 1.15 : 0.72);
      const { path, head, head2 } = drawArchEdgePath(
        edgesLayer,
        entry.a.cx,
        entry.a.cy,
        entry.b.cx,
        entry.b.cy,
        entry.isCycle ? "violation" : "normal",
        bend,
        entry.bidirectional,
        entry.weight,
      );
      edgeItems.push({
        path,
        head,
        head2,
        isCycle: entry.isCycle,
        fromIds: new Set(entry.a.memberIds),
        toIds: new Set(entry.b.memberIds),
      });
    }

    typeArchState = {
      report,
      tileItems,
      edgeItems,
      selectedItemId: null,
      hoveredItemId: null,
    };

    for (const item of tileItems) {
      item.g.addEventListener("mouseenter", () => {
        if (!typeArchState) return;
        typeArchState.hoveredItemId = item.memberIds[0];
        updateTypeArchHighlight();
        if (item.tile.kind === "type") describeTypeArchItem(report, item.tile.item);
      });
      item.g.addEventListener("mouseleave", () => {
        if (!typeArchState) return;
        typeArchState.hoveredItemId = null;
        updateTypeArchHighlight();
      });
      item.g.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (item.tile.kind === "file") {
          typeArchExpandedFiles.add(item.tile.fileKey);
          drawTypeArchitecture(report, activeHighlightFile);
          return;
        }
        if (!typeArchState) return;
        typeArchState.selectedItemId = item.tile.item.id;
        updateTypeArchHighlight();
        describeTypeArchItem(report, item.tile.item);
      });
      item.g.addEventListener("dblclick", (ev) => {
        ev.stopPropagation();
        if (item.tile.kind !== "type") return;
        if (item.tile.item.isPeer) {
          vscode.postMessage({ type: "focus", module: report.module, peer: item.tile.item.id });
        } else if (inspectOn) {
          vscode.postMessage({ type: "inspect", language: item.tile.item.language, role: "type", id: item.tile.item.id });
        } else if (item.tile.item.file) {
          vscode.postMessage({ type: "open", language: item.tile.item.language, file: item.tile.item.file, line: item.tile.item.line ?? 1 });
        }
      });
    }

    canvasWrap.addEventListener("click", () => {
      if (!typeArchState) return;
      typeArchState.selectedItemId = null;
      relations.replaceChildren();
      updateTypeArchHighlight();
    });

    // Right side panel: module summary + type cycles list
    const sidePanel = archContainer.appendChild(document.createElement("aside"));
    sidePanel.className = "arch-panel";

    const pHead = sidePanel.appendChild(document.createElement("div"));
    pHead.className = "arch-panel-head";
    const pTitle = pHead.appendChild(document.createElement("div"));
    pTitle.className = "arch-panel-title";
    const titleSpan = pTitle.appendChild(document.createElement("span"));
    titleSpan.textContent = crumbLabel;

    const pMeta = pHead.appendChild(document.createElement("div"));
    pMeta.className = "arch-panel-meta";
    pMeta.textContent = fmt(S.typeArchSummary, S.viewTypeArchitecture, report.totalTypes, report.totalEdges, report.cycleCount);

    if (activeHighlightFile) {
      const matched = report.items.filter((it) => it.file === activeHighlightFile).length;
      const banner = sidePanel.appendChild(document.createElement("div"));
      banner.className = "arch-hint-box";
      banner.textContent = matched > 0 ? fmt(S.fileTypesBanner, activeHighlightFile, matched) : fmt(S.fileTypesNone, activeHighlightFile);
    }

    const cycleEdges = report.edges.filter((e) => e.cycle);
    if (!cycleEdges.length) {
      const ok = sidePanel.appendChild(document.createElement("div"));
      ok.className = "arch-ok";
      ok.textContent = S.typeArchNoCycles;
    } else {
      const cHeading = sidePanel.appendChild(document.createElement("div"));
      cHeading.style.fontWeight = "600";
      cHeading.style.marginBottom = "8px";
      cHeading.textContent = fmt(S.typeArchCyclesTitle, cycleEdges.length);

      const cList = sidePanel.appendChild(document.createElement("div"));
      cList.className = "arch-v-list";
      const byId = new Map(report.items.map((x) => [x.id, x]));
      for (const e of cycleEdges) {
        const aItem = byId.get(e.from);
        const bItem = byId.get(e.to);
        const card = cList.appendChild(document.createElement("div"));
        card.className = "arch-v-item";
        const route = card.appendChild(document.createElement("div"));
        route.className = "arch-v-route";
        route.textContent = `${aItem?.name ?? e.from} ${e.bidirectional ? "↔" : "→"} ${bItem?.name ?? e.to}`;
        const meta = card.appendChild(document.createElement("div"));
        meta.className = "arch-v-meta";
        meta.textContent = e.kinds.map((k) => kindOf(k).name).join(", ");
        card.addEventListener("click", () => {
          if (!typeArchState || !aItem) return;
          typeArchState.selectedItemId = aItem.id;
          updateTypeArchHighlight();
          describeTypeArchItem(report, aItem);
          const targetTile = itemToTile.get(aItem.id);
          if (targetTile) targetTile.g.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
        });
      }
    }

    archContainer.style.top = `${bar.getBoundingClientRect().bottom}px`;
    updateTypeArchHighlight();
  }

  function clearSelection() {
    if (selectedId === null && egoCenterId === null && revealedFile === null) return;
    revealedModuleId = null;
    revealedFile = null;
    setSelected(null, false);
    updateEgoUI();
    updateHighlight();
    apply();
  }

  svg.addEventListener("wheel", (event) => {
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
    view.x = event.offsetX - (event.offsetX - view.x) * factor;
    view.y = event.offsetY - (event.offsetY - view.y) * factor;
    view.k *= factor;
    apply();
  }, { passive: false });

  let drag = null;
  let dragged = false;
  svg.addEventListener("pointerdown", (event) => { drag = { x: event.clientX - view.x, y: event.clientY - view.y, sx: event.clientX, sy: event.clientY }; dragged = false; });
  window.addEventListener("pointerup", () => { drag = null; });
  window.addEventListener("pointermove", (event) => {
    if (!drag) return;
    if (Math.hypot(event.clientX - drag.sx, event.clientY - drag.sy) > 4) dragged = true;
    view.x = event.clientX - drag.x;
    view.y = event.clientY - drag.y;
    apply();
  });
  svg.addEventListener("click", (event) => {
    if (!dragged && event.target === svg) clearSelection();
  });

  if (backModulesBtn) {
    backModulesBtn.addEventListener("click", () => vscode.postMessage({ type: "level", level: "module" }));
  }
  if (viewModeSelect) {
    viewModeSelect.addEventListener("change", () => {
      const val = viewModeSelect.value;
      if (currentLevel === "type") {
        vscode.postMessage({ type: "typeViewMode", mode: val });
      } else {
        vscode.postMessage({ type: "viewMode", mode: val });
      }
    });
  }
  if (typeGroupBySelect) {
    typeGroupBySelect.addEventListener("change", () => {
      vscode.postMessage({ type: "typeGroupBy", groupBy: typeGroupBySelect.value });
    });
  }
  dirButtons.forEach((b) => b.addEventListener("click", () => vscode.postMessage({ type: "direction", direction: b.dataset.dir })));
  compactCheck.addEventListener("change", () => vscode.postMessage({ type: "compact", on: compactCheck.checked }));
  transitiveCheck.addEventListener("change", () => vscode.postMessage({ type: "transitive", on: transitiveCheck.checked }));
  hubsCheck.addEventListener("change", () => vscode.postMessage({ type: "hubs", on: hubsCheck.checked }));
  if (egoSelect) {
    egoSelect.addEventListener("change", () => {
      const mode = egoSelect.value;
      const center = egoCenterId ?? selectedId;
      if (mode === "all" || center) requestEgo(center, mode);
    });
  }
  foldButton.addEventListener("click", () => vscode.postMessage({ type: "fold" }));
  if (archPatternSelect) {
    archPatternSelect.addEventListener("change", () => vscode.postMessage({ type: "archPattern", pattern: archPatternSelect.value }));
  }
  if (archAllLinksCheck) {
    archAllLinksCheck.addEventListener("change", () => {
      archShowAllLinks = archAllLinksCheck.checked;
      if (viewKind === "typeArchitecture") updateTypeArchHighlight();
      else updateArchHighlight();
    });
  }
  document.addEventListener("click", (event) => {
    if (displayMenu && displayMenu.open && !displayMenu.contains(event.target)) {
      displayMenu.open = false;
    }
  });
  window.addEventListener("keydown", (event) => {
    const inInput = document.activeElement && (document.activeElement.tagName === "INPUT" || document.activeElement.tagName === "SELECT");
    if (currentLevel === "type" && !inInput && ((event.altKey && event.key === "ArrowLeft") || event.key === "Backspace")) {
      event.preventDefault();
      vscode.postMessage({ type: "level", level: "module" });
      return;
    }
    if (event.key !== "Escape") return;
    if (displayMenu && displayMenu.open) {
      displayMenu.open = false;
    } else if (viewKind === "typeArchitecture" && typeArchState?.selectedItemId) {
      typeArchState.selectedItemId = null;
      relations.replaceChildren();
      updateTypeArchHighlight();
    } else if (viewKind === "architecture" && (archState?.selectedModId || archState?.activeViolationId)) {
      archState.selectedModId = null;
      archState.activeViolationId = null;
      relations.replaceChildren();
      updateArchHighlight();
    } else if (egoMode !== "all") {
      requestEgo(null, "all");
    } else if (expanded.size) {
      expanded.clear();
      drawLinks();
    } else if (selectedId !== null) {
      clearSelection();
    } else if (levelRange !== null) {
      levelRange = null;
      updateLevelUI();
      updateHighlight();
    }
  });
  window.addEventListener("message", (event) => {
    if (event.data.type === "architecture") {
      S = event.data.strings;
      inspectOn = event.data.inspect === true;
      externalPackages = event.data.externalPackages ?? {};
      excludedCount = event.data.excludedCount ?? 0;
      if (searchInput && S.searchPlaceholder) searchInput.placeholder = S.searchPlaceholder;
      drawArchitecture(event.data.report, event.data.reveal, event.data.revealFile);
      return;
    }
    if (event.data.type === "typeArchitecture") {
      S = event.data.strings;
      inspectOn = event.data.inspect === true;
      if (searchInput && S.searchPlaceholder) searchInput.placeholder = S.searchPlaceholder;
      drawTypeArchitecture(event.data.report, event.data.highlightFile);
      return;
    }
    if (event.data.type === "dsm") {
      S = event.data.strings;
      inspectOn = event.data.inspect === true;
      if (searchInput && S.searchPlaceholder) searchInput.placeholder = S.searchPlaceholder;
      drawDsm(event.data.dsm, event.data.reveal, event.data.revealFile);
      return;
    }
    if (event.data.type !== "graph") return;
    S = event.data.strings;
    externalPackages = event.data.externalPackages ?? {};
    excludedCount = event.data.excludedCount ?? 0;
    umlOn = event.data.uml === true;
    compactOn = event.data.compact !== false;
    hideTransitiveOn = event.data.hideTransitive === true;
    hiddenTransitiveCount = event.data.hiddenTransitive ?? 0;
    hideHubsOn = event.data.hideHubs === true;
    hubCount = event.data.hubCount ?? 0;
    hiddenHubNodes = event.data.hiddenNodes ?? [];
    hiddenHubEdges = event.data.hiddenEdges ?? [];
    egoCenterId = event.data.egoCenter ?? null;
    egoMode = event.data.egoMode ?? "all";
    inspectOn = event.data.inspect === true;
    direction = event.data.direction === "left-right" ? "left-right" : "top-down";
    compactBox.title = S.compactHint;
    compactBox.lastChild.textContent = ` ${S.compact}`;
    transitiveBox.title = S.hideTransitiveHint;
    hubsBox.title = S.hideHubsHint;
    if (egoSelect) {
      egoSelect.title = S.egoSelectHint;
      for (const opt of egoSelect.options) {
        opt.textContent = opt.value === "1" ? S.ego1 : opt.value === "2" ? S.ego2 : opt.value === "blast" ? S.egoBlast : S.egoAll;
      }
    }
    foldButton.textContent = S.fold;
    foldButton.title = S.foldHint;
    dirButtons.forEach((b) => {
      b.textContent = b.dataset.dir === "left-right" ? S.leftRight : S.topDown;
      b.title = b.dataset.dir === "left-right" ? S.leftRightHint : S.topDownHint;
    });
    if (searchInput && S.searchPlaceholder) searchInput.placeholder = S.searchPlaceholder;
    draw(event.data.level, event.data.focus, event.data.graph, event.data.opened ?? 0, event.data.reveal, event.data.revealFile, event.data.highlightFile);
  });
  if (searchInput) {
    searchInput.addEventListener("input", () => {
      searchQuery = searchInput.value.trim();
      if (viewKind === "dsm") updateDsmSearch();
      else if (viewKind === "architecture") updateArchHighlight();
      else if (viewKind === "typeArchitecture") updateTypeArchHighlight();
      else updateHighlight();
    });
    searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        searchInput.value = "";
        searchQuery = "";
        searchInput.blur();
        if (viewKind === "dsm") updateDsmSearch();
        else if (viewKind === "architecture") updateArchHighlight();
        else if (viewKind === "typeArchitecture") updateTypeArchHighlight();
        else updateHighlight();
      } else if (event.key === "Enter" && searchQuery) {
        const q = searchQuery.toLowerCase();
        if (viewKind === "dsm" && dsmState) {
          const idx = dsmState.dsm.nodes.findIndex((n) => n.label.toLowerCase().includes(q) || n.id.toLowerCase().includes(q));
          if (idx >= 0) selectDsmIndex(idx);
        } else if (viewKind === "architecture" && archState) {
          const found = archState.report.modules.find((m) => m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q));
          if (found) {
            archState.selectedModId = found.id;
            updateArchHighlight();
            describeArchModule(archState.report, found);
          }
        } else if (viewKind === "typeArchitecture" && typeArchState) {
          const found = typeArchState.report.items.find((it) => it.name.toLowerCase().includes(q) || it.id.toLowerCase().includes(q));
          if (found) {
            typeArchState.selectedItemId = found.id;
            updateTypeArchHighlight();
            describeTypeArchItem(typeArchState.report, found);
          }
        } else if (scene) {
          const found = scene.graph.nodes.find((n) => (n.label ?? "").toLowerCase().includes(q) || n.id.toLowerCase().includes(q));
          if (found) {
            setSelected(found, false);
            updateEgoUI();
            updateHighlight();
            describe(found, scene.graph);
            const rect = svg.getBoundingClientRect();
            view.x = rect.width / 2 - found.x * view.k;
            view.y = rect.height / 2 - found.y * view.k;
            apply();
          }
        }
      }
    });
  }
  vscode.postMessage({ type: "level", level: "module" });
})();
