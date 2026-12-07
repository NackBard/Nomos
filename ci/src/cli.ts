#!/usr/bin/env node
// nomos-ci: runs Nomos analyzers without an IDE (with or without nomos.json, D-074) and writes facts, SARIF,
// Markdown/HTML reports, architectural summary and PR comment.
// The exit code never depends on findings or on the score (D-021): 0 means the reports are complete.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Baseline } from "./baseline.ts";
import { compare, findingsOf, toBaseline } from "./baseline.ts";
import type { SkippedAnalyzer } from "./discover.ts";
import { discoverAnalyzers } from "./discover.ts";
import { isLocale, translator } from "./l10n.ts";
import { renderPrComment } from "./pr.ts";
import { renderHtml, renderMarkdown } from "./report.ts";
import type { Run, RunFailure } from "./run.ts";
import { readWorkspaceConfig, runAnalyzers } from "./run.ts";
import { summarizeArchitecture } from "./score.ts";

const usage =
  "Usage: nomos-ci [--workspace nomos.json] [--root <dir>] [--out .nomos] [--baseline <file>] " +
  "[--write-baseline <file>] [--pr-comment <file>] [--analyzers-dir <dir>] [--download-packs] " +
  "[--release <tag>] [--cache-dir <dir>] [--locale en|ru]";

const ValueFlags = new Set([
  "workspace", "root", "out", "baseline", "write-baseline", "pr-comment",
  "analyzers-dir", "release", "cache-dir", "locale",
]);
const BoolFlags = new Set(["download-packs", "help"]);

interface CliOptions {
  workspace?: string;
  root: string;
  out: string;
  baseline?: string;
  writeBaseline?: string;
  prComment?: string;
  analyzersDir?: string;
  downloadPacks: boolean;
  release?: string;
  cacheDir?: string;
  locale: string;
  help: boolean;
}

function parse(args: string[]): CliOptions | undefined {
  const options: CliOptions = { root: ".", out: ".nomos", locale: "en", downloadPacks: false, help: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-h" || arg === "--help") {
      options.help = true;
      continue;
    }
    if (!arg.startsWith("--")) return undefined;
    const name = arg.slice(2);
    if (BoolFlags.has(name)) {
      if (name === "download-packs") options.downloadPacks = true;
      continue;
    }
    if (!ValueFlags.has(name) || args[i + 1] === undefined) return undefined;
    const value = args[++i];
    switch (name) {
      case "workspace": options.workspace = value; break;
      case "root": options.root = value; break;
      case "out": options.out = value; break;
      case "baseline": options.baseline = value; break;
      case "write-baseline": options.writeBaseline = value; break;
      case "pr-comment": options.prComment = value; break;
      case "analyzers-dir": options.analyzersDir = value; break;
      case "release": options.release = value; break;
      case "cache-dir": options.cacheDir = value; break;
      case "locale": options.locale = value; break;
    }
  }
  return options;
}

export async function main(args: string[]): Promise<number> {
  const options = parse(args);
  if (options?.help) {
    console.log(usage);
    return 0;
  }
  if (!options || !isLocale(options.locale)) {
    console.error(usage);
    return 2;
  }
  // Only the reports change with the locale; facts, SARIF, the baseline and the exit code do not (D-052).
  const t = translator(options.locale);

  let runs: Run[] = [];
  let failures: RunFailure[] = [];
  let skipped: SkippedAnalyzer[] = [];

  const explicitWorkspace = options.workspace;
  if (explicitWorkspace && !fs.existsSync(explicitWorkspace)) {
    console.error(`error: workspace file not found: ${explicitWorkspace}`);
    return 3;
  }

  const candidateWorkspace = explicitWorkspace ?? path.join(path.resolve(options.root), "nomos.json");
  const hasWorkspace = fs.existsSync(candidateWorkspace);

  if (hasWorkspace) {
    const ws = readWorkspaceConfig(candidateWorkspace);
    if (ws.analyzers.length > 0) {
      ({ runs, failures } = runAnalyzers(ws.root, ws.analyzers, options.out, { configFile: ws.path, baseFolder: ws.folder }));
    } else {
      const discovered = await discoverAnalyzers({
        root: ws.root,
        exclude: ws.exclude,
        analyzersDirs: options.analyzersDir ? [options.analyzersDir] : [],
        download: options.downloadPacks,
        release: options.release,
        cacheDir: options.cacheDir,
      });
      skipped = discovered.skipped;
      ({ runs, failures } = runAnalyzers(ws.root, discovered.analyzers, options.out, { configFile: ws.path, baseFolder: ws.root }));
    }
  } else {
    const resolvedRoot = path.resolve(options.root);
    if (!fs.existsSync(resolvedRoot)) {
      console.error(`error: root folder not found: ${options.root}`);
      return 3;
    }
    const discovered = await discoverAnalyzers({
      root: resolvedRoot,
      analyzersDirs: options.analyzersDir ? [options.analyzersDir] : [],
      download: options.downloadPacks,
      release: options.release,
      cacheDir: options.cacheDir,
    });
    skipped = discovered.skipped;
    ({ runs, failures } = runAnalyzers(resolvedRoot, discovered.analyzers, options.out, { baseFolder: resolvedRoot }));
  }

  fs.mkdirSync(options.out, { recursive: true });
  const findings = runs.flatMap(findingsOf);
  const architecture = runs.map(summarizeArchitecture);
  const comparison = options.baseline && fs.existsSync(options.baseline)
    ? compare(findings, JSON.parse(fs.readFileSync(options.baseline, "utf8")) as Baseline, architecture)
    : undefined;
  if (options.baseline && !comparison) console.error(`note: no baseline at ${options.baseline}, nothing to compare with`);

  fs.writeFileSync(path.join(options.out, "report.md"), renderMarkdown(runs, failures, comparison, t));
  fs.writeFileSync(path.join(options.out, "report.html"), renderHtml(runs, failures, comparison, t));
  const prComment = renderPrComment({ runs, architecture, failures, skipped, comparison }, t);
  fs.writeFileSync(path.join(options.out, "pr-comment.md"), prComment);
  if (options.prComment) {
    fs.mkdirSync(path.dirname(path.resolve(options.prComment)), { recursive: true });
    fs.writeFileSync(options.prComment, prComment);
  }
  fs.writeFileSync(
    path.join(options.out, "summary.json"),
    JSON.stringify({ architecture, skipped, ...(comparison ? { comparison } : {}) }, null, 2) + "\n",
  );
  if (comparison) fs.writeFileSync(path.join(options.out, "diff.json"), JSON.stringify(comparison, null, 2) + "\n");
  if (options.writeBaseline) {
    fs.mkdirSync(path.dirname(path.resolve(options.writeBaseline)), { recursive: true });
    fs.writeFileSync(options.writeBaseline, JSON.stringify(toBaseline(findings, architecture), null, 2) + "\n");
  }

  for (const run of runs) {
    const arch = architecture.find((a) => a.language === run.language);
    console.log(
      `${run.language}: health ${run.facts.health?.score ?? "-"}, score ${arch?.scores.overall ?? "-"}, ${findingsOf(run).length} findings${run.partial ? " (partial)" : ""}`,
    );
  }
  for (const s of skipped) console.log(`skipped: ${s.language}: ${s.reason}`);
  if (comparison) console.log(`baseline: ${comparison.added.length} new, ${comparison.removed.length} gone, ${comparison.unchanged} unchanged`);
  for (const failure of failures) console.error(`error: ${failure.language}: ${failure.message}`);
  return failures.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
