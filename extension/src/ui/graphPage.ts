// The graph page without the VS Code API, so that it can also be rendered outside the editor for screenshots.
import type { GraphStrings } from "./graphStrings";
import type { Locale } from "../core/l10n";

// Medium tones that read on light and dark themes. Red stays for cycles; the last color covers all deeper layers.
const LAYER_COLORS = ["#2bb39a", "#3b8eea", "#8175e8", "#c768d0", "#e6a23c", "#85b83b", "#d97c4a", "#7c8b9e"];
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
  #bar { position: fixed; top: 0; left: 0; right: 0; z-index: 5; padding: 8px 12px; display: flex; flex-wrap: wrap; gap: 6px 8px; align-items: center;
    background: color-mix(in srgb, var(--vscode-editor-background) 88%, transparent); backdrop-filter: blur(8px);
    border-bottom: 1px solid color-mix(in srgb, var(--vscode-foreground) 10%, transparent); }
  button { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); border: 1px solid transparent; border-radius: 6px; padding: 4px 10px; cursor: pointer; font: inherit; transition: background .12s ease, border-color .12s ease; }
  button:hover:not(:disabled) { filter: brightness(1.08); }
  button[aria-pressed="true"] { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
  button:disabled { opacity: .45; cursor: default; }
  #search { color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, color-mix(in srgb, var(--vscode-foreground) 16%, transparent)); border-radius: 6px; padding: 4px 8px; font: inherit; width: 150px; outline: none; }
  #search:focus { border-color: var(--vscode-focusBorder); }
  #info { color: var(--vscode-descriptionForeground); font-size: 11px; }
  #graph { width: 100%; height: 100%; display: block; cursor: grab;
    background-image: radial-gradient(color-mix(in srgb, var(--vscode-foreground) 10%, transparent) 1px, transparent 1px);
    background-size: 20px 20px; }
  .edge { fill: none; stroke: var(--vscode-foreground); stroke-opacity: .72; stroke-width: 1.4; pointer-events: none; vector-effect: non-scaling-stroke; transition: opacity .15s ease; }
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
  .node { cursor: pointer; stroke: var(--vscode-editor-background); filter: drop-shadow(0 2px 4px rgba(0, 0, 0, .24)); transition: opacity .15s ease; }
  .node.cycle { stroke: var(--vscode-errorForeground); }
  .node.selected { stroke: var(--vscode-focusBorder, #3b8eea); filter: drop-shadow(0 0 8px color-mix(in srgb, var(--vscode-focusBorder, #3b8eea) 65%, transparent)); }
  .node.file-match { stroke: var(--vscode-focusBorder, #3b8eea); filter: drop-shadow(0 0 6px color-mix(in srgb, var(--vscode-focusBorder, #3b8eea) 55%, transparent)); }
  .node.peer { fill: var(--vscode-descriptionForeground); }
  .entry-ring { fill: none; stroke-opacity: .8; pointer-events: none; vector-effect: non-scaling-stroke; transition: opacity .15s ease; }
  .reveal-ring { fill: none; stroke: var(--vscode-focusBorder, #3b8eea); stroke-opacity: .95; pointer-events: none; vector-effect: non-scaling-stroke; }
  .reveal-beacon { fill: none; stroke: var(--vscode-focusBorder, #3b8eea); stroke-opacity: 0; pointer-events: none; vector-effect: non-scaling-stroke; transform-box: fill-box; transform-origin: center; }
  .reveal-beacon.pulse { animation: nomos-pulse 1.1s ease-out 3; }
  @keyframes nomos-pulse {
    0% { stroke-opacity: .88; transform: scale(1); }
    100% { stroke-opacity: 0; transform: scale(2.15); }
  }
  text.peer { font-weight: 600; }
  text.selected-label { font-weight: 700; }
  text { fill: var(--vscode-foreground); text-anchor: middle; pointer-events: none; paint-order: stroke; stroke: var(--vscode-editor-background); stroke-width: 3.5px; stroke-linejoin: round; transition: opacity .15s ease; }
  .dim { opacity: .12; }
  .neighbor { opacity: .72; }
  /* Edges skipping more than one level stay quiet until a connected node or level is focused (D-070). */
  .skip { opacity: .22; }
  .dense .skip { opacity: .08; }
  .dense .edge { stroke-opacity: .52; }
  .skip.near, .dense .skip.near { opacity: 1; }
  .skip.dim, .dense .skip.dim { opacity: .05; }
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
  .quiet text.near, .quiet text.selected-label { display: block; }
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
  #relations { position: fixed; right: 12px; bottom: 12px; max-width: min(460px, 60vw); max-height: 45vh; overflow: auto; padding: 10px 14px; line-height: 1.55;
    background: color-mix(in srgb, var(--vscode-editor-background) 92%, transparent); backdrop-filter: blur(8px);
    border: 1px solid color-mix(in srgb, var(--vscode-foreground) 16%, transparent); border-radius: 10px; box-shadow: 0 8px 24px rgba(0, 0, 0, .25); }
  #relations:empty { display: none; }
  #relations .rel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
  #relations .rel-actions { display: inline-flex; gap: 4px; flex-shrink: 0; }
  #relations .rel-btn { padding: 2px 7px; font-size: 11px; border-radius: 5px; }
  #relations .rel-file { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 4px 0 6px; padding: 4px 8px; border-radius: 6px; font-size: 11px;
    background: color-mix(in srgb, var(--vscode-focusBorder, #3b8eea) 14%, transparent); border: 1px solid color-mix(in srgb, var(--vscode-focusBorder, #3b8eea) 36%, transparent); }
  #relations .rel-file span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #relations b { display: block; word-break: break-word; }
  #relations .verb { color: var(--vscode-descriptionForeground); }
  #relations .hint { color: var(--vscode-descriptionForeground); }
  #umlToggle, #compactToggle, #transitiveToggle, #hubsToggle, #archLinksToggle { display: flex; gap: 5px; align-items: center; cursor: pointer; }
  #viewMode, #archPattern, #typeGroupBy, #egoSelect { color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground)); background: var(--vscode-dropdown-background, var(--vscode-input-background)); border: 1px solid var(--vscode-dropdown-border, color-mix(in srgb, var(--vscode-foreground) 18%, transparent)); border-radius: 6px; padding: 3px 8px; font: inherit; cursor: pointer; outline: none; }
  #viewMode:focus, #archPattern:focus, #typeGroupBy:focus, #egoSelect:focus { border-color: var(--vscode-focusBorder); }
  #backModules { font-weight: 600; background: color-mix(in srgb, var(--vscode-button-background) 18%, var(--vscode-editor-background)); border: 1px solid color-mix(in srgb, var(--vscode-button-background) 45%, transparent); color: var(--vscode-foreground); }
  #backModules:hover { background: color-mix(in srgb, var(--vscode-button-background) 30%, var(--vscode-editor-background)); }
  #crumb { font-weight: 600; color: var(--vscode-foreground); padding: 2px 6px; border-radius: 5px; background: color-mix(in srgb, var(--vscode-foreground) 8%, transparent); max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #displayMenu { position: relative; }
  #displayMenu > summary { list-style: none; color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); border: 1px solid transparent; border-radius: 6px; padding: 4px 10px; cursor: pointer; user-select: none; display: inline-flex; align-items: center; gap: 5px; }
  #displayMenu > summary::-webkit-details-marker { display: none; }
  #displayMenu > summary::after { content: "▾"; font-size: 10px; opacity: .75; }
  #displayMenu[open] > summary { border-color: var(--vscode-focusBorder); }
  #displayMenu.has-active > summary { border-color: color-mix(in srgb, var(--vscode-focusBorder, #3b8eea) 65%, transparent); }
  .menu-pop { position: absolute; top: calc(100% + 6px); left: 0; min-width: 220px; z-index: 20; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px;
    background: var(--vscode-editor-background); border: 1px solid color-mix(in srgb, var(--vscode-foreground) 18%, transparent); border-radius: 8px; box-shadow: 0 10px 28px rgba(0, 0, 0, .32); }
  .menu-row { display: flex; align-items: center; gap: 6px; padding-bottom: 6px; border-bottom: 1px solid color-mix(in srgb, var(--vscode-foreground) 10%, transparent); }
  .arch-tile.file-match rect:first-of-type { stroke: var(--vscode-focusBorder, #3b8eea); stroke-width: 2.2; fill: color-mix(in srgb, var(--vscode-focusBorder, #3b8eea) 16%, var(--vscode-editor-background)); }
  .arch-tile text.tile-kind { font-size: 9.5px; font-weight: 700; text-anchor: middle; fill: #fff; pointer-events: none; stroke: none; }
  .arch-tile rect.tile-kind-bg { stroke: none !important; pointer-events: none; }
  .arch-hint-box { padding: 8px 10px; border-radius: 8px; font-size: 11px; color: var(--vscode-descriptionForeground); background: color-mix(in srgb, var(--vscode-foreground) 5%, transparent); border: 1px solid color-mix(in srgb, var(--vscode-foreground) 12%, transparent); display: flex; flex-direction: column; gap: 6px; margin-bottom: 10px; }
  /* Architecture View (Stage 33, D-076). */
  #arch { position: fixed; left: 0; right: 0; bottom: 0; top: 44px; display: flex; overflow: hidden; }
  .arch-canvas { flex: 1 1 auto; overflow: auto; padding: 16px 20px 80px; box-sizing: border-box;
    background-image: radial-gradient(color-mix(in srgb, var(--vscode-foreground) 8%, transparent) 1px, transparent 1px);
    background-size: 20px 20px; }
  .arch-svg { display: block; margin: 0 auto; overflow: visible; }
  .arch-zone-bg { fill-opacity: .09; stroke-width: 1.5; stroke-opacity: .55; transition: fill-opacity .15s ease, stroke-opacity .15s ease; }
  .arch-zone-bg.unassigned { fill-opacity: .04; stroke-dasharray: 5 4; stroke-opacity: .35; }
  .arch-zone-title { font-size: 12px; font-weight: 700; text-anchor: start; stroke: none; pointer-events: none; }
  .arch-zone-count { font-size: 10.5px; font-weight: 500; text-anchor: end; fill: var(--vscode-descriptionForeground); stroke: none; pointer-events: none; }
  .arch-zone-collapse { font-size: 10.5px; font-weight: 600; text-anchor: end; fill: var(--vscode-focusBorder, #3b8eea); stroke: none; pointer-events: all; cursor: pointer; }
  .arch-zone-collapse:hover { text-decoration: underline; }
  .arch-flow-arrow { fill: none; stroke: var(--vscode-descriptionForeground); stroke-opacity: .42; stroke-width: 1.5; stroke-dasharray: 3 3; pointer-events: none; }
  .arch-flow-head { fill: var(--vscode-descriptionForeground); fill-opacity: .5; pointer-events: none; }
  .arch-tile { cursor: pointer; transition: opacity .15s ease; }
  .arch-tile rect { fill: color-mix(in srgb, var(--vscode-editor-background) 92%, var(--vscode-foreground) 8%); stroke: color-mix(in srgb, var(--vscode-foreground) 22%, transparent); stroke-width: 1.1; transition: stroke .12s ease, fill .12s ease; }
  .arch-tile:hover rect { stroke: var(--vscode-focusBorder, #3b8eea); fill: color-mix(in srgb, var(--vscode-focusBorder, #3b8eea) 12%, var(--vscode-editor-background)); }
  .arch-tile.selected rect { stroke: var(--vscode-focusBorder, #3b8eea); stroke-width: 2.2; fill: color-mix(in srgb, var(--vscode-focusBorder, #3b8eea) 18%, var(--vscode-editor-background)); filter: drop-shadow(0 0 7px color-mix(in srgb, var(--vscode-focusBorder, #3b8eea) 55%, transparent)); }
  .arch-tile.has-violation rect { stroke: color-mix(in srgb, var(--vscode-errorForeground) 70%, transparent); }
  .arch-tile.folder-chip rect { stroke-dasharray: 4 2; fill: color-mix(in srgb, var(--vscode-editor-background) 86%, var(--vscode-foreground) 14%); }
  .arch-tile text { font-size: 11px; font-weight: 500; text-anchor: start; stroke: none; pointer-events: none; fill: var(--vscode-foreground); }
  .arch-tile.selected text { font-weight: 700; }
  .arch-tile rect.tile-badge-bg { fill: var(--vscode-errorForeground); stroke: none; }
  .arch-tile .tile-badge { font-size: 9.5px; font-weight: 700; text-anchor: middle; fill: #fff; }
  .arch-dim { opacity: .2; }
  .arch-edge { fill: none; pointer-events: none; transition: opacity .15s ease; }
  .arch-edge.normal { stroke: var(--vscode-descriptionForeground); stroke-opacity: .42; stroke-width: 1.25; }
  .arch-edge.normal.near { stroke: var(--vscode-focusBorder, #3b8eea); stroke-opacity: .88; stroke-width: 1.8; }
  .arch-edge.violation { stroke: var(--vscode-errorForeground); stroke-opacity: .85; stroke-width: 2.1; stroke-dasharray: 6 3; }
  .arch-edge.violation.hl { stroke-opacity: 1; stroke-width: 3; stroke-dasharray: none; }
  .arch-edge-head.normal { fill: var(--vscode-descriptionForeground); fill-opacity: .5; pointer-events: none; }
  .arch-edge-head.normal.near { fill: var(--vscode-focusBorder, #3b8eea); fill-opacity: .95; }
  .arch-edge-head.violation { fill: var(--vscode-errorForeground); fill-opacity: .95; pointer-events: none; }
  .arch-panel { width: 320px; min-width: 260px; max-width: 38vw; flex: 0 0 auto; overflow-y: auto; padding: 12px 14px 80px; box-sizing: border-box;
    border-left: 1px solid color-mix(in srgb, var(--vscode-foreground) 12%, transparent);
    background: color-mix(in srgb, var(--vscode-editor-background) 96%, var(--vscode-foreground) 4%); }
  .arch-panel-head { display: flex; flex-direction: column; gap: 6px; padding-bottom: 10px; margin-bottom: 10px; border-bottom: 1px solid color-mix(in srgb, var(--vscode-foreground) 10%, transparent); }
  .arch-panel-title { font-size: 13px; font-weight: 700; display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .arch-panel-meta { font-size: 11px; color: var(--vscode-descriptionForeground); }
  .arch-conf { display: inline-block; padding: 1px 6px; border-radius: 999px; font-size: 10px; font-weight: 600; }
  .arch-conf.high { background: color-mix(in srgb, #2bb39a 22%, transparent); color: #2bb39a; }
  .arch-conf.medium { background: color-mix(in srgb, #e6a23c 22%, transparent); color: #e6a23c; }
  .arch-conf.low { background: color-mix(in srgb, var(--vscode-descriptionForeground) 20%, transparent); color: var(--vscode-descriptionForeground); }
  .arch-panel-actions { display: flex; gap: 6px; flex-wrap: wrap; }
  .arch-v-list { display: flex; flex-direction: column; gap: 8px; }
  .arch-v-item { padding: 8px 10px; border-radius: 8px; border: 1px solid color-mix(in srgb, var(--vscode-errorForeground) 32%, transparent);
    background: color-mix(in srgb, var(--vscode-errorForeground) 6%, var(--vscode-editor-background)); cursor: pointer; transition: border-color .12s ease, background .12s ease; }
  .arch-v-item:hover, .arch-v-item.active { border-color: var(--vscode-errorForeground); background: color-mix(in srgb, var(--vscode-errorForeground) 12%, var(--vscode-editor-background)); }
  .arch-v-route { font-weight: 600; font-size: 11.5px; word-break: break-word; }
  .arch-v-meta { font-size: 10.5px; color: var(--vscode-descriptionForeground); margin-top: 2px; }
  .arch-v-btns { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 6px; }
  .arch-v-btns button { padding: 2px 6px; font-size: 10.5px; border-radius: 4px; }
  .arch-ok { padding: 10px 12px; border-radius: 8px; font-size: 11.5px; color: #2bb39a;
    background: color-mix(in srgb, #2bb39a 12%, transparent); border: 1px solid color-mix(in srgb, #2bb39a 35%, transparent); }
  .ego-group { display: inline-flex; gap: 2px; align-items: center; }
  .ego-group button { padding: 3px 8px; font-size: 11px; }
  /* Dependency Structure Matrix (DSM, Stage 29). */
  #dsm { position: fixed; left: 0; right: 0; bottom: 0; top: 44px; overflow: auto; padding: 14px 18px 80px; box-sizing: border-box; }
  .dsm-table { border-collapse: separate; border-spacing: 2px; font-size: 11px; }
  .dsm-table th, .dsm-table td { padding: 0; text-align: center; vertical-align: middle; }
  .dsm-corner { position: sticky; top: 0; left: 0; z-index: 4; background: var(--vscode-editor-background); text-align: left !important; padding: 4px 8px !important; color: var(--vscode-descriptionForeground); font-weight: 500; }
  .dsm-col { position: sticky; top: 0; z-index: 3; background: var(--vscode-editor-background); width: 26px; min-width: 26px; max-width: 26px; height: 118px; vertical-align: bottom !important; cursor: pointer; user-select: none; }
  .dsm-col > div { writing-mode: vertical-rl; transform: rotate(180deg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-height: 110px; padding: 4px 2px; margin: 0 auto; color: var(--vscode-foreground); font-weight: 500; }
  .dsm-col.cycle > div, .dsm-row.cycle { color: var(--vscode-errorForeground); }
  .dsm-row { position: sticky; left: 0; z-index: 2; background: var(--vscode-editor-background); text-align: left !important; white-space: nowrap; padding: 2px 10px 2px 6px !important; cursor: pointer; user-select: none; font-weight: 500; max-width: 240px; overflow: hidden; text-overflow: ellipsis; }
  .dsm-idx { display: inline-block; min-width: 20px; text-align: right; margin-right: 6px; color: var(--vscode-descriptionForeground); font-variant-numeric: tabular-nums; }
  .dsm-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; vertical-align: middle; }
  .dsm-cell { width: 24px; height: 24px; min-width: 24px; border-radius: 4px; font-size: 10px; font-weight: 600; font-variant-numeric: tabular-nums; background: color-mix(in srgb, var(--vscode-foreground) 4%, transparent); transition: opacity .12s ease, outline-color .12s ease; }
  .dsm-cell.diag { background: color-mix(in srgb, var(--vscode-foreground) 12%, transparent); color: var(--vscode-descriptionForeground); }
  .dsm-cell.fwd { background: color-mix(in srgb, #2b8eea 26%, var(--vscode-editor-background)); color: var(--vscode-foreground); cursor: pointer; }
  .dsm-cell.fwd-med { background: color-mix(in srgb, #2b8eea 48%, var(--vscode-editor-background)); color: #fff; cursor: pointer; }
  .dsm-cell.fwd-hi { background: color-mix(in srgb, #2b8eea 72%, var(--vscode-editor-background)); color: #fff; cursor: pointer; }
  .dsm-cell.back { background: color-mix(in srgb, var(--vscode-errorForeground) 38%, var(--vscode-editor-background)); color: var(--vscode-foreground); cursor: pointer; box-shadow: inset 0 0 0 1px var(--vscode-errorForeground); }
  .dsm-cell.back-hi { background: color-mix(in srgb, var(--vscode-errorForeground) 70%, var(--vscode-editor-background)); color: #fff; cursor: pointer; box-shadow: inset 0 0 0 1px var(--vscode-errorForeground); }
  .dsm-hl { outline: 1.5px solid var(--vscode-focusBorder, var(--vscode-foreground)); outline-offset: -1px; }
  .dsm-cross { background-color: color-mix(in srgb, var(--vscode-foreground) 10%, transparent); }
  .dsm-row.dsm-cross, .dsm-col.dsm-cross { background: color-mix(in srgb, var(--vscode-foreground) 12%, var(--vscode-editor-background)); }
  .dsm-row.dsm-selected, .dsm-col.dsm-selected { background: color-mix(in srgb, var(--vscode-focusBorder, var(--vscode-button-background)) 28%, var(--vscode-editor-background)); box-shadow: inset 0 0 0 1.5px var(--vscode-focusBorder, var(--vscode-button-background)); }
  .dsm-cell.dsm-selected-line { outline: 1px solid color-mix(in srgb, var(--vscode-focusBorder, var(--vscode-button-background)) 32%, transparent); outline-offset: -1px; }
  .dsm-cell.dsm-selected-line:not(.fwd):not(.fwd-med):not(.fwd-hi):not(.back):not(.back-hi) { background-color: color-mix(in srgb, var(--vscode-focusBorder, var(--vscode-button-background)) 14%, var(--vscode-editor-background)); }
  .dsm-dim { opacity: .22; }
  #legend i.dsm-fwd { border-radius: 3px; background: color-mix(in srgb, #2b8eea 55%, var(--vscode-editor-background)); }
  #legend i.dsm-back { border-radius: 3px; background: color-mix(in srgb, var(--vscode-errorForeground) 65%, var(--vscode-editor-background)); }
  #legend i.dsm-diag { border-radius: 3px; background: color-mix(in srgb, var(--vscode-foreground) 18%, var(--vscode-editor-background)); }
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
  .class { cursor: pointer; filter: drop-shadow(0 2px 6px rgba(0, 0, 0, .2)); transition: opacity .15s ease; }
  .class .box { fill: var(--vscode-editor-background); stroke-width: 1.5; }
  .class.cycle .box { stroke: var(--vscode-errorForeground); stroke-width: 3; }
  .class.file-match .box { stroke: var(--vscode-focusBorder, #3b8eea); stroke-width: 2.8; filter: drop-shadow(0 0 6px color-mix(in srgb, var(--vscode-focusBorder, #3b8eea) 50%, transparent)); }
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
<div id="bar"><button id="backModules" title="${escape(strings.backToModulesHint)}" hidden>${escape(strings.backToModules)}</button><span id="crumb" hidden></span><select id="viewMode" title="${escape(strings.viewModeHint)}"><option value="architecture">${escape(strings.viewArchitecture)}</option><option value="graph">${escape(strings.viewGraph)}</option><option value="dsm">${escape(strings.viewDsm)}</option></select><select id="archPattern" title="${escape(strings.archPatternHint)}" hidden><option value="auto">${escape(strings.archAuto)}</option><option value="layered">${escape(strings.archPatterns.layered)}</option><option value="onion">${escape(strings.archPatterns.onion)}</option><option value="hexagonal">${escape(strings.archPatterns.hexagonal)}</option><option value="mvc">${escape(strings.archPatterns.mvc)}</option><option value="microkernel">${escape(strings.archPatterns.microkernel)}</option><option value="pipeline">${escape(strings.archPatterns.pipeline)}</option></select><select id="typeGroupBy" title="${escape(strings.typeGroupByHint)}" hidden><option value="role">${escape(strings.typeGroupByRole)}</option><option value="file">${escape(strings.typeGroupByFile)}</option></select><input id="search" type="search" placeholder="${escape(strings.searchPlaceholder)}" autocomplete="off"><label id="archLinksToggle" title="${escape(strings.archAllLinksHint)}" hidden><input type="checkbox" id="archAllLinks"><span> ${escape(strings.archAllLinks)}</span></label><select id="egoSelect" title="${escape(strings.egoSelectHint)}" hidden><option value="all">${escape(strings.egoAll)}</option><option value="1">${escape(strings.ego1)}</option><option value="2">${escape(strings.ego2)}</option><option value="blast">${escape(strings.egoBlast)}</option></select><details id="displayMenu" hidden><summary id="displaySummary" title="${escape(strings.displayMenuHint)}">${escape(strings.displayMenu)}</summary><div class="menu-pop"><div class="menu-row"><span class="dir-group" id="dirGroup"><button data-dir="top-down" title="${escape(strings.topDownHint)}">${escape(strings.topDown)}</button><button data-dir="left-right" title="${escape(strings.leftRightHint)}">${escape(strings.leftRight)}</button></span></div><label id="compactToggle" title="${escape(strings.compactHint)}"><input type="checkbox" id="compact" checked><span> ${escape(strings.compact)}</span></label><button id="fold" title="${escape(strings.foldHint)}" hidden>${escape(strings.fold)}</button><label id="transitiveToggle" title="${escape(strings.hideTransitiveHint)}"><input type="checkbox" id="transitive"><span> ${escape(strings.hideTransitive)}</span></label><label id="hubsToggle" title="${escape(strings.hideHubsHint)}" hidden><input type="checkbox" id="hubs"><span> ${escape(strings.hideHubs)}</span></label></div></details><span id="info"></span><div id="legend" data-colors="${LAYER_COLORS.length}"></div></div>
<svg id="graph"></svg>
<div id="dsm" hidden></div>
<div id="arch" hidden></div>
<div id="relations"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}

function escape(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
