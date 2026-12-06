// The graph page without the VS Code API, so that it can also be rendered outside the editor for screenshots.
import type { GraphStrings } from "./graphStrings";
import type { Locale } from "../core/l10n";

// Medium tones that read on light and dark themes. Red stays for cycles; the last color covers all deeper layers.
const LAYER_COLORS = ["#2f9e8f", "#3f8fdc", "#7a6fe0", "#c060c8", "#e0a020", "#8a9a2c", "#c07a50", "#8a94a6"];
// One color per kind of dependency in the facts contract.
const EDGE_COLORS: Record<string, string> = { inheritance: "#e0559a", call: "#e0a020", "type-ref": "#3f9fe0", import: "#38b070" };
// Relations of the class diagram (spec/structure.md): the line and its ends say the kind, the color follows the graph's.
const UML_COLORS: Record<string, string> = {
  "uml-generalization": "#e0559a", "uml-realization": "#e0559a", "uml-embed": "#7a6fe0", "uml-association": "#3f9fe0", "uml-dependency": "#8a94a6",
};

/** The HTML of the graph page; `script` is the URI of media/graph.js as the page may load it. */
export function graphPage(nonce: string, script: string, strings: GraphStrings, locale: Locale): string {
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<title>Nomos graph</title>
<style nonce="${nonce}">
  html, body { height: 100%; margin: 0; overflow: hidden; color: var(--vscode-foreground); background: var(--vscode-editor-background); font: 12px var(--vscode-font-family); }
  #bar { position: fixed; top: 0; left: 0; right: 0; padding: 8px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; background: var(--vscode-editor-background); }
  button { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); border: 0; padding: 4px 10px; cursor: pointer; }
  button[aria-pressed="true"] { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
  button:disabled { opacity: .5; cursor: default; }
  #graph { width: 100%; height: 100%; display: block; cursor: grab; }
  .edge { fill: none; stroke: var(--vscode-foreground); stroke-opacity: .7; stroke-width: 1.25; pointer-events: none; vector-effect: non-scaling-stroke; }
  /* The kind of a link reads from its line, not from color alone: thick for inheritance, dashed for type use, dotted for imports. */
  .edge.kind-inheritance { stroke-width: 2.25; stroke-opacity: .9; }
  .edge.kind-type-ref { stroke-dasharray: 5 3; }
  .edge.kind-import { stroke-dasharray: 1.5 3; stroke-linecap: round; }
  .halo { fill: none; stroke: var(--vscode-errorForeground); stroke-opacity: .35; stroke-width: 7; pointer-events: none; vector-effect: non-scaling-stroke; }
  /* A compact filled arrowhead pointing to what is inherited, called or used (D-070). */
  .head { stroke: none; pointer-events: none; }
  .off { display: none; }
  .hit { fill: none; stroke: transparent; stroke-width: 12; pointer-events: stroke; vector-effect: non-scaling-stroke; }
  .hit.open { cursor: pointer; }
  .node { cursor: pointer; stroke: var(--vscode-editor-background); }
  .node.cycle { stroke: var(--vscode-errorForeground); }
  .node.selected { stroke: var(--vscode-focusBorder, var(--vscode-foreground)); }
  .node.peer { fill: var(--vscode-descriptionForeground); }
  .entry-ring { fill: none; stroke-opacity: .75; pointer-events: none; vector-effect: non-scaling-stroke; }
  text.peer { font-weight: 600; }
  text { fill: var(--vscode-foreground); text-anchor: middle; pointer-events: none; paint-order: stroke; stroke: var(--vscode-editor-background); stroke-width: 3px; }
  .dim { opacity: .12; }
  /* Edges skipping more than one level stay quiet until a connected node or level is focused (D-070). */
  .skip { opacity: .22; }
  .skip.near { opacity: 1; }
  .skip.dim { opacity: .06; }
  /* Level bands behind the graph (D-070). */
  .band-bg { fill: var(--vscode-foreground); fill-opacity: .025; pointer-events: none; }
  .band-bg.band-alt { fill-opacity: .05; }
  .band-bg.band-active { fill-opacity: .09; }
  .band-line { stroke: var(--vscode-foreground); stroke-opacity: .1; stroke-dasharray: 4 4; pointer-events: none; vector-effect: non-scaling-stroke; }
  .band-label { fill: var(--vscode-descriptionForeground); font-size: 11px; font-weight: 600; stroke: none; pointer-events: all; cursor: pointer; }
  .band-label:hover, .band-label.active { fill: var(--vscode-foreground); }
  /* The types a line reaches in a folded module: present, but quieter than the names of nodes. */
  text.via { fill-opacity: .55; stroke-width: 2px; stroke-opacity: .8; }
  .busy text.via { display: none; }
  .busy text.via.near { display: block; }
  .quiet text { display: none; }
  .quiet text.near { display: block; }
  #legend { display: flex; gap: 8px; flex-wrap: wrap; }
  #legend span { display: flex; gap: 4px; align-items: center; }
  #legend i { width: 10px; height: 10px; border-radius: 50%; }
  #legend i.cycle { box-sizing: border-box; border: 2px solid var(--vscode-errorForeground); }
  #legend i.entry { box-sizing: border-box; border: 1.5px solid var(--vscode-foreground); background: transparent; box-shadow: inset 0 0 0 2px var(--vscode-editor-background); background-color: var(--vscode-foreground); }
  #legend svg { width: 12px; height: 12px; fill: var(--vscode-foreground); }
  #legend button.link, #legend button.layer { display: flex; gap: 4px; align-items: center; padding: 2px 6px; color: var(--vscode-foreground); background: transparent; border: 1px solid transparent; }
  #legend button.link[aria-pressed="false"] { opacity: .45; text-decoration: line-through; }
  #legend button.layer[aria-pressed="true"] { border-color: var(--vscode-focusBorder, var(--vscode-button-background)); background: var(--vscode-button-secondaryBackground); }
  #legend button.link:hover, #legend button.layer:hover { border-color: var(--vscode-descriptionForeground); }
  #legend button.link svg { width: 30px; height: 12px; fill: none; }
  .dir-group { display: inline-flex; gap: 2px; }
  /* Bottom right: the left columns hold what everything depends on and are the fullest. */
  #relations { position: fixed; right: 8px; bottom: 8px; max-width: min(460px, 60vw); max-height: 45vh; overflow: auto; padding: 6px 10px; line-height: 1.5;
    background: var(--vscode-editor-background); border: 1px solid var(--vscode-descriptionForeground); border-radius: 3px; }
  #relations:empty { display: none; }
  #relations b { display: block; }
  #relations .verb { color: var(--vscode-descriptionForeground); }
  #relations .hint { color: var(--vscode-descriptionForeground); }
  #umlToggle, #compactToggle { display: flex; gap: 4px; align-items: center; cursor: pointer; }
  /* The compact view (D-064): a bundle and a trunk are neutral lines, as thick as what they hold; the badge counts the links. */
  .edge.bundle, .edge.trunk { stroke: var(--vscode-foreground); stroke-opacity: .6; }
  .head.bundle { fill: var(--vscode-foreground); fill-opacity: .85; }
  .badge { cursor: pointer; }
  #legend span.bundle svg { width: 30px; height: 12px; fill: none; }
  .badge circle { fill: var(--vscode-editor-background); stroke: var(--vscode-foreground); stroke-width: 1.25; vector-effect: non-scaling-stroke; }
  .badge text { stroke: none; font-weight: 600; }
  .badge:hover circle { fill: var(--vscode-button-secondaryBackground); }
  .node.folder { stroke-dasharray: 3 2; }
  .node.folder:not(.cycle) { stroke: var(--vscode-foreground); }
  [hidden] { display: none !important; }
  /* A UML class: a box in the background color, the header tinted with the color of its depth. */
  .class { cursor: pointer; }
  .class .box { fill: var(--vscode-editor-background); stroke-width: 1.5; }
  .class.cycle .box { stroke: var(--vscode-errorForeground); stroke-width: 3; }
  .class .band { fill-opacity: .28; stroke: none; }
  .class .separator { fill: none; stroke-width: 1; }
  .class .row { fill: transparent; stroke: none; }
  .class .row:hover { fill: var(--vscode-list-hoverBackground); }
  .class text { text-anchor: start; stroke: none; paint-order: normal; font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; pointer-events: none; }
  .class text.name { text-anchor: middle; font-weight: 600; font-size: 12px; }
  .class text.stereotype { text-anchor: middle; fill: var(--vscode-descriptionForeground); }
  .class text.abstract { font-style: italic; }
  .class text.static { text-decoration: underline; }
  .class text.more { fill: var(--vscode-descriptionForeground); }
  .edge.kind-uml-generalization, .edge.kind-uml-realization, .edge.kind-uml-embed, .edge.kind-uml-association, .edge.kind-uml-dependency { stroke-width: 1.5; stroke-opacity: .9; }
  .edge.kind-uml-realization, .edge.kind-uml-dependency { stroke-dasharray: 6 4; }
  .mark { stroke-width: 1.5; stroke-linejoin: miter; pointer-events: none; vector-effect: non-scaling-stroke; }
  .mark.hollow { fill: var(--vscode-editor-background); }
  .mark.open { fill: none; stroke-linecap: round; }
  text.role { font-size: 10px; fill-opacity: .85; stroke-width: 2px; }
${LAYER_COLORS.map((color, i) => `  .layer-${i} { fill: ${color}; background: ${color}; }\n  .box-${i} { stroke: ${color}; }`).join("\n")}
${Object.entries(EDGE_COLORS).map(([kind, color]) => `  .kind-${kind} { stroke: ${color}; }\n  .head.kind-${kind} { fill: ${color}; stroke: none; }`).join("\n")}
${Object.entries(UML_COLORS).map(([kind, color]) => `  .kind-${kind} { stroke: ${color}; }\n  .mark.solid.kind-${kind} { fill: ${color}; }`).join("\n")}
</style>
</head>
<body>
<div id="bar"><button data-level="module">${escape(strings.modules)}</button><button data-level="type">${escape(strings.types)}</button><span class="dir-group"><button data-dir="top-down" title="${escape(strings.topDownHint)}">${escape(strings.topDown)}</button><button data-dir="left-right" title="${escape(strings.leftRightHint)}">${escape(strings.leftRight)}</button></span><label id="umlToggle" title="${escape(strings.umlHint)}" hidden><input type="checkbox" id="uml"><span> ${escape(strings.uml)}</span></label><label id="compactToggle" title="${escape(strings.compactHint)}"><input type="checkbox" id="compact" checked><span> ${escape(strings.compact)}</span></label><button id="fold" title="${escape(strings.foldHint)}" hidden>${escape(strings.fold)}</button><span id="info"></span><div id="legend" data-colors="${LAYER_COLORS.length}"></div></div>
<svg id="graph"></svg>
<div id="relations"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}

function escape(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
