// Renders the graph page outside VS Code and saves a screenshot, to check the layout with real facts (D-044, D-047).
//   npm run compile
//   node scripts/screenshot.mjs --facts <facts.json> --out <file.png> [--module <id> [--peer <id>]]
//        [--hover <node name>] [--hide <kind,kind>] [--theme light] [--size 1500,900] [--locale ru] [--uml]
//        [--flat] [--open <folder,folder>] [--limit N] [--expand]
// --flat draws without the compact view (D-064); --open opens folders, --limit changes how many nodes the compact
// graph keeps, --expand opens every bundle.
// Facts come from an analyzer: `dotnet bundle/csharp/nomos-csharp.dll analyze --root <project> > facts.json`
// (after `npm run package -- --bundle-only`). BROWSER overrides the path to Edge or Chrome.
// The page, graph.js and the data go to a folder next to the screenshot; nothing is written into the extension.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const extension = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { graphPage } = require(path.join(extension, "out", "ui", "graphPage.js"));
const { buildGraph, buildFocus } = require(path.join(extension, "out", "core", "views.js"));
const { analyzeArchitecture, resolveArchitecturePattern } = require(path.join(extension, "out", "core", "architecture.js"));
const { buildTypeArchitecture } = require(path.join(extension, "out", "core", "typeArchitecture.js"));
const { buildDsm, detectUtilityHubs, extractEgoGraph, filterUtilityHubs, reduceTransitiveEdges } = require(path.join(extension, "out", "core", "graphOps.js"));
const { focusDiagram, withClasses } = require(path.join(extension, "out", "core", "uml.js"));
const { graphStrings } = require(path.join(extension, "out", "ui", "graphStrings.js"));
const { localeOf, readBundle, translator } = require(path.join(extension, "out", "core", "l10n.js"));

const option = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const factsFile = option("facts"), out = option("out");
if (!factsFile || !out) {
  console.error("usage: node scripts/screenshot.mjs --facts <facts.json> --out <file.png> [--module <id> [--peer <id>]] [--hover <name>] [--hide <kinds>] [--theme light] [--size W,H] [--locale ru] [--uml]");
  process.exit(2);
}
const module = option("module"), peer = option("peer");

// PowerShell redirection writes a BOM.
const facts = JSON.parse(fs.readFileSync(factsFile, "utf8").replace(/^\uFEFF/, ""));
const runs = [{ language: facts.analyzer.language, root: ".", facts, findings: [], partial: false }];
// The page is in the language of --locale, from the same bundle VS Code would load (D-052).
const locale = localeOf(option("locale") ?? "en");
const t = translator(readBundle(path.join(extension, "l10n", `bundle.l10n.${locale}.json`)), locale);
const strings = graphStrings(t);
const compact = !process.argv.includes("--flat");
const direction = option("direction") === "left-right" ? "left-right" : "top-down";
const layerOpt = option("layer") ?? "";
const reveal = option("reveal") ?? "";
const revealFile = option("reveal-file") ?? "";
const highlightFile = option("highlight-file") ?? "";
const opened = (option("open") ?? "").split(",").filter(Boolean);
const limit = option("limit") ? Number(option("limit")) : undefined;
const dsmFlag = process.argv.includes("--dsm");
const archFlag = process.argv.includes("--arch");
const typeArchFlag = process.argv.includes("--type-arch") && Boolean(module);
const typeGroupBy = option("group-by") === "file" ? "file" : "role";
const archPattern = resolveArchitecturePattern(option("pattern") ?? "auto");
const hideTransitive = process.argv.includes("--transitive");
const hideHubs = process.argv.includes("--hubs");
const egoArg = option("ego") ?? "";
const [egoCenter, egoModeRaw] = egoArg ? egoArg.split(":") : [undefined, "all"];
const egoMode = egoModeRaw === "1" || egoModeRaw === "2" || egoModeRaw === "blast" ? egoModeRaw : "all";
const focusGraph = module ? buildFocus(runs, module, peer, t) : buildGraph(runs, compact ? { opened, limit } : undefined, t);
if (!focusGraph) throw new Error(`module ${module} is not in ${factsFile}`);
// --uml draws the types as UML classes, as the check box of the page does (spec/structure.md).
const uml = process.argv.includes("--uml") && Boolean(module);
let graph = uml ? withClasses(focusGraph, focusDiagram(runs, module, peer).diagram) : focusGraph;
let hubCount = 0, hiddenNodes = [], hiddenEdges = [], hiddenTransitive = 0;
if (!module) {
  hubCount = detectUtilityHubs(graph).size;
  if (hideHubs && hubCount > 0) {
    const keep = [egoCenter, reveal].filter(Boolean);
    const filtered = filterUtilityHubs(graph, undefined, keep);
    graph = filtered.graph;
    hiddenNodes = filtered.hiddenNodes;
    hiddenEdges = filtered.hiddenEdges;
  }
}
if (egoCenter && egoMode !== "all") {
  graph = extractEgoGraph(graph, egoCenter, egoMode);
}
if (hideTransitive && !uml) {
  const reduced = reduceTransitiveEdges(graph.edges);
  graph = { ...graph, edges: reduced.edges };
  hiddenTransitive = reduced.hiddenCount;
}
const dsm = dsmFlag ? buildDsm(runs) : undefined;
const archReport = archFlag ? analyzeArchitecture(runs, archPattern) : undefined;
const typeArchReport = typeArchFlag ? buildTypeArchitecture(runs, module, peer, typeGroupBy, t) : undefined;
const level = module ? "type" : "module";

// The VS Code theme variables the page uses, for the default dark and light themes.
const theme = option("theme") === "light"
  ? { fg: "#1f1f1f", bg: "#ffffff", desc: "#717171", err: "#e51400", focus: "#005fb8", btn: "#005fb8", btnFg: "#fff", btn2: "#e5e5e5", btn2Fg: "#3b3b3b" }
  : { fg: "#cccccc", bg: "#1f1f1f", desc: "#9d9d9d", err: "#f85149", focus: "#3794ff", btn: "#0078d4", btnFg: "#fff", btn2: "#313131", btn2Fg: "#cccccc" };
const variables = `:root{--vscode-foreground:${theme.fg};--vscode-editor-background:${theme.bg};--vscode-descriptionForeground:${theme.desc};--vscode-errorForeground:${theme.err};--vscode-focusBorder:${theme.focus};--vscode-button-background:${theme.btn};--vscode-button-foreground:${theme.btnFg};--vscode-button-secondaryBackground:${theme.btn2};--vscode-button-secondaryForeground:${theme.btn2Fg};--vscode-font-family:Segoe UI;--vscode-editor-font-family:Consolas}`;

// Stands in for the extension: answers the page's first request with the graph, then clicks the legend and hovers a node.
const hide = (option("hide") ?? "").split(",").filter(Boolean);
const hover = option("hover") ?? "";
const payload = typeArchFlag
  ? { type: "typeArchitecture", report: typeArchReport, highlightFile: highlightFile || undefined, inspect: true, strings }
  : archFlag
    ? { type: "architecture", report: archReport, reveal: reveal || undefined, revealFile: revealFile || undefined, inspect: true, strings }
    : dsmFlag
      ? { type: "dsm", dsm, reveal: reveal || undefined, revealFile: revealFile || undefined, inspect: true, strings }
      : { type: "graph", level, focus: module ? { module, peer } : undefined, graph, uml, compact, direction, reveal: reveal || undefined, revealFile: revealFile || undefined, highlightFile: highlightFile || undefined, opened: opened.length, hideTransitive, hiddenTransitive, hideHubs, hubCount, hiddenNodes, hiddenEdges, egoCenter: egoCenter || undefined, egoMode, inspect: true, strings };
const host = `
window.acquireVsCodeApi = () => ({ postMessage(message) {
  if (message.type === "level") setTimeout(() => window.postMessage(${JSON.stringify(payload)}, "*"), 0);
} });
window.addEventListener("load", () => setTimeout(() => {
  for (const kind of ${JSON.stringify(hide.map((kind) => strings.kinds[kind]?.name ?? kind))}) [...document.querySelectorAll("#legend button.link")].find((b) => b.textContent === kind)?.click();
  const layerSpec = ${JSON.stringify(layerOpt)};
  if (layerSpec) {
    const parts = layerSpec.split("-").map((s) => s.trim()).filter(Boolean);
    const btn = (k) => document.querySelector(\`#legend button.layer[data-layer="\${k}"]\`);
    if (parts[0]) btn(parts[0])?.click();
    if (parts[1]) btn(parts[1])?.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
  }
  const name = ${JSON.stringify(hover)};
  // A bundle's mark holds its number; opening one draws the lines again, so the marks are looked up after each click.
  const closed = () => [...document.querySelectorAll("g.badge")].find((g) => /^[0-9]+$/.test(g.querySelector("text")?.textContent ?? ""));
  for (let mark = closed(); ${process.argv.includes("--expand")} && mark; mark = closed()) mark.dispatchEvent(new MouseEvent("click"));
  if (name) [...document.querySelectorAll("path.node, g.class")].find((p) => p.querySelector("title").textContent.split(" (")[0].endsWith(name))?.dispatchEvent(new MouseEvent("mouseenter"));
}, 300));`;

const folder = path.resolve(path.dirname(out), "screenshot-page");
fs.mkdirSync(folder, { recursive: true });
fs.copyFileSync(path.join(extension, "media", "graph.js"), path.join(folder, "graph.js"));
const html = graphPage("n", "graph.js", strings, locale)
  .replace(`<style nonce="n">`, `<style nonce="n">${variables}\n`)
  .replace(`<script nonce="n" src`, `<script nonce="n">${host}</script>\n<script nonce="n" src`);
const page = path.join(folder, "index.html");
fs.writeFileSync(page, html);

const browsers = [process.env.BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
const browser = browsers.find((b) => b && fs.existsSync(b));
if (!browser) throw new Error("no Edge or Chrome found; set BROWSER");
execFileSync(browser, ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--window-size=${option("size") ?? "1500,900"}`, "--virtual-time-budget=3000",
  `--screenshot=${path.resolve(out)}`, `--user-data-dir=${path.join(folder, "profile")}`, `file:///${page.replaceAll("\\", "/")}`], { stdio: "ignore" });
console.log(`${path.resolve(out)}: ${graph.nodes.length} nodes, ${graph.edges.length} edges`);
