// Renders the Score page outside VS Code and saves a screenshot (D-065, Stage 25).
//   npm run compile
//   node scripts/screenshot-score.mjs --facts <facts.json> [--sarif <file.sarif>] --out <file.png>
//        [--module <id>] [--tab overview|analytics] [--theme light] [--size 1500,900] [--locale ru]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const extension = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { scorePage } = require(path.join(extension, "out", "score", "ui", "page.js"));
const { scoreStrings } = require(path.join(extension, "out", "score", "ui", "strings.js"));
const { analyse } = require(path.join(extension, "out", "score", "core", "score.js"));
const { systemView, moduleView } = require(path.join(extension, "out", "score", "core", "dashboard.js"));
const { analyzeArchitecture, resolveArchitecturePattern } = require(path.join(extension, "out", "core", "architecture.js"));
const { readFindings } = require(path.join(extension, "out", "core", "sarif.js"));
const { localeOf, readBundle } = require(path.join(extension, "out", "core", "l10n.js"));
const { translator } = require(path.join(extension, "out", "score", "core", "l10n.js"));

const option = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const factsFile = option("facts"), out = option("out");
if (!factsFile || !out) {
  console.error("usage: node scripts/screenshot-score.mjs --facts <facts.json> [--sarif <file.sarif>] --out <file.png> [--module <id>] [--tab overview|analytics] [--theme light] [--size W,H] [--locale ru]");
  process.exit(2);
}

const facts = JSON.parse(fs.readFileSync(factsFile, "utf8").replace(/^\uFEFF/, ""));
const sarifFile = option("sarif");
const findings = sarifFile && fs.existsSync(sarifFile)
  ? readFindings(JSON.parse(fs.readFileSync(sarifFile, "utf8").replace(/^\uFEFF/, "")))
  : [];
const analysis = analyse({ language: facts.analyzer.language, root: ".", facts, findings });
const moduleId = option("module");
const data = moduleId ? moduleView(analysis, moduleId) : systemView(analysis);
if (!data) throw new Error(`module ${moduleId} is not in ${factsFile}`);
const archReport = analyzeArchitecture([{ language: facts.analyzer.language, root: ".", facts, findings, partial: false }], resolveArchitecturePattern(option("pattern") ?? "auto"));
if (archReport.totalModules > 0) {
  const modRole = moduleId ? archReport.modules.find((m) => m.id === moduleId)?.role : undefined;
  const relViolations = moduleId ? archReport.violations.filter((v) => v.from === moduleId || v.to === moduleId) : archReport.violations;
  data.architecture = {
    pattern: archReport.pattern,
    mode: archReport.mode,
    fitScore: archReport.fitScore,
    coverage: archReport.coverage,
    compliance: archReport.compliance,
    confidence: archReport.confidence,
    role: modRole,
    violations: relViolations.slice(0, 15).map((v) => ({
      id: v.id, kind: v.kind, from: v.from, to: v.to, fromName: v.fromName, toName: v.toName,
      fromRole: v.fromRole, toRole: v.toRole, count: v.count, file: v.file, line: v.line,
    })),
  };
}

const locale = localeOf(option("locale") ?? "en");
const t = translator(readBundle(path.join(extension, "l10n", `bundle.l10n.${locale}.json`)), locale);
const strings = scoreStrings(t);
const tab = option("tab") === "analytics" ? "analytics" : "overview";
const isLight = option("theme") === "light";
const theme = isLight
  ? { fg: "#1f1f1f", bg: "#ffffff", desc: "#616161", btn2: "#e5e5e5", btn2Fg: "#3b3b3b", link: "#005fb8", hover: "#f0f0f0" }
  : { fg: "#cccccc", bg: "#1f1f1f", desc: "#9d9d9d", btn2: "#313131", btn2Fg: "#cccccc", link: "#4daafc", hover: "#2a2d2e" };
const variables = `:root{--vscode-foreground:${theme.fg};--vscode-editor-background:${theme.bg};--vscode-descriptionForeground:${theme.desc};--vscode-button-secondaryBackground:${theme.btn2};--vscode-button-secondaryForeground:${theme.btn2Fg};--vscode-textLink-foreground:${theme.link};--vscode-list-hoverBackground:${theme.hover};--vscode-font-family:Segoe UI;--vscode-editor-font-family:Consolas}`;

const host = `
window.acquireVsCodeApi = () => ({ postMessage(message) {
  if (message.type === "ready") setTimeout(() => window.postMessage({ type: "score", data: ${JSON.stringify(data)}, strings: ${JSON.stringify(strings)}, runs: [${JSON.stringify(facts.analyzer.language)}], run: 0, tab: ${JSON.stringify(tab)} }, "*"), 0);
} });`;

const folder = path.resolve(path.dirname(out), "score-screenshot-page");
fs.mkdirSync(folder, { recursive: true });
fs.copyFileSync(path.join(extension, "media", "score.js"), path.join(folder, "score.js"));
const html = scorePage("n", "score.js", locale)
  .replace(`<style nonce="n">`, `<style nonce="n">${variables}\n`)
  .replace(`<body>`, `<body class="${isLight ? "vscode-light" : "vscode-dark"}">`)
  .replace(`<script nonce="n" src`, `<script nonce="n">${host}</script>\n<script nonce="n" src`);
const page = path.join(folder, "index.html");
fs.writeFileSync(page, html);

const browsers = [process.env.BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
const browser = browsers.find((b) => b && fs.existsSync(b));
if (!browser) throw new Error("no Edge or Chrome found; set BROWSER");
execFileSync(browser, ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--window-size=${option("size") ?? "1400,900"}`, "--virtual-time-budget=3000",
  `--screenshot=${path.resolve(out)}`, `--user-data-dir=${path.join(folder, "profile")}`, `file:///${page.replaceAll("\\", "/")}`], { stdio: "ignore" });
console.log(`${path.resolve(out)}: ${tab} (${locale}, ${isLight ? "light" : "dark"})`);
