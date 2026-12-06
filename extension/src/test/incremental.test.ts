import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { diffRuns, loadSnapshotData, saveSnapshot, snapshotPath } from "../core/cache";
import { analyzerCacheDir, analyzerMatchesFile, changedArgument, globMatches, mergeRuns, planAffected, runKey } from "../core/incremental";
import type { AnalysisRun, Facts } from "../core/model";
import { analyze } from "../core/runner";

function tempDir(prefix = "nomos-inc-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function fakeRun(language: string, root: string, files: string[], loc = 10, findings = 0): AnalysisRun {
  const facts: Facts = {
    schemaVersion: "1.3.0",
    analyzer: { name: `nomos-${language}`, version: "0.1.0", language },
    files: files.map((p) => ({ path: p, lines: loc, loc, module: "m", parsed: true })),
    modules: [{ id: "m", name: "m", files, loc, metrics: { ca: 0, ce: 0, instability: null, abstractness: null, distance: null }, activeParadigms: [], paradigmEvidence: [] }],
    types: [],
    functions: [],
    dependencies: [],
    cycles: [],
    skippedRules: [],
    diagnostics: [],
  };
  return {
    language,
    root: path.resolve(root),
    facts,
    findings: Array.from({ length: findings }, (_, i) => ({
      ruleId: "CC001", ruleTitle: "Long method", category: "CleanCode", level: "warning", severity: "minor", confidence: "high",
      message: `finding ${i}`, explanation: "why", file: files[0] ?? "a.toy", startLine: 1, startColumn: 1, endLine: 1, endColumn: 2, module: "m",
    })),
    partial: false,
    ruleTitles: {},
  };
}

test("globMatches matches nested and root paths with POSIX or Windows separators", () => {
  assert.equal(globMatches("**/*.toy", "src/sub/a.toy"), true);
  assert.equal(globMatches("**/*.toy", "a.toy"), true);
  assert.equal(globMatches("**/*.toy", "src\\sub\\a.toy"), true);
  assert.equal(globMatches("**/*.toy", "src/sub/a.other"), false);
  assert.equal(globMatches("src/*.toy", "src/a.toy"), true);
  assert.equal(globMatches("src/*.toy", "src/sub/a.toy"), false);
});

test("analyzerMatchesFile checks analyzed files, manifest globs, and falls back conservatively without globs", () => {
  const run = fakeRun("alpha", "/ws", ["src/a.alp"]);
  assert.equal(analyzerMatchesFile(["**/*.alp"], run, "src/a.alp"), true);
  assert.equal(analyzerMatchesFile(["**/*.alp"], run, "src/new.alp"), true);
  assert.equal(analyzerMatchesFile(["**/*.alp"], run, "README.md"), false);
  assert.equal(analyzerMatchesFile(["**/*.alp"], run, "../outside.alp"), false);
  // Old analyzer without manifest.files conservatively matches any file inside root.
  assert.equal(analyzerMatchesFile(undefined, run, "src/unknown.ext"), true);
  // Previously analyzed file matches even if globs do not list it.
  assert.equal(analyzerMatchesFile(["**/*.other"], run, "src/a.alp"), true);
});

test("planAffected selects only languages touched by dirty files, ignores unrelated files, and selects all on fullFolders", () => {
  const folder = path.resolve("/workspace");
  const alphaRun = fakeRun("alpha", folder, ["src/a.alp"]);
  const betaRun = fakeRun("beta", folder, ["pkg/b.bet"]);
  const candidates = [
    { folder, root: folder, language: "alpha", globs: ["**/*.alp"], run: alphaRun },
    { folder, root: folder, language: "beta", globs: ["**/*.bet"], run: betaRun },
  ];

  // Unrelated file touches no analyzer.
  const dirtyDoc = new Map([[folder, new Set([path.join(folder, "README.md")])]]);
  assert.deepEqual(planAffected(candidates, dirtyDoc, new Set()), []);

  // Editing an alpha file only schedules alpha with its relative changed path.
  const dirtyAlpha = new Map([[folder, new Set([path.join(folder, "src", "a.alp"), path.join(folder, "README.md")])]]);
  assert.deepEqual(planAffected(candidates, dirtyAlpha, new Set()), [
    { folder, root: folder, language: "alpha", changedFiles: ["src/a.alp"] },
  ]);

  // Editing nomos.json marks the whole folder and selects every analyzer with empty changedFiles.
  assert.deepEqual(planAffected(candidates, new Map(), new Set([folder])), [
    { folder, root: folder, language: "alpha", changedFiles: [] },
    { folder, root: folder, language: "beta", changedFiles: [] },
  ]);
});

test("mergeRuns replaces only affected languages and preserves unaffected runs and deltas", () => {
  const folder = path.resolve("/workspace");
  const alphaOld = fakeRun("alpha", folder, ["a.alp"], 100, 3);
  const betaOld = fakeRun("beta", folder, ["b.bet"], 200, 5);
  const alphaNew = fakeRun("alpha", folder, ["a.alp"], 120, 1);

  const affected = new Set([runKey("alpha", folder)]);
  const merged = mergeRuns([alphaOld, betaOld], [alphaNew], affected);
  assert.equal(merged.length, 2);
  assert.equal(merged[0], alphaNew);
  assert.equal(merged[1], betaOld);

  const deltas = diffRuns([alphaOld, betaOld], merged);
  const alphaDelta = deltas.find((d) => d.language === "alpha")!;
  const betaDelta = deltas.find((d) => d.language === "beta")!;
  assert.equal(alphaDelta.findingsDelta, -2);
  assert.equal(alphaDelta.locDelta, 20);
  assert.equal(betaDelta.findingsDelta, 0);
  assert.equal(betaDelta.locDelta, 0);
});

test("changedArgument uses inline comma list when short and @file when long", () => {
  const storage = tempDir();
  try {
    assert.equal(changedArgument(storage, "k1", ["b.toy", "a.toy", "a.toy"]), "a.toy,b.toy");
    const many = Array.from({ length: 25 }, (_, i) => `dir/file_${String(i).padStart(2, "0")}.toy`);
    const arg = changedArgument(storage, "k2", many);
    assert.ok(arg.startsWith("@"));
    const lines = fs.readFileSync(arg.slice(1), "utf8").trim().split("\n");
    assert.deepEqual(lines, many);
  } finally {
    fs.rmSync(storage, { recursive: true, force: true });
  }
});

test("saveSnapshot and loadSnapshotData persist optional fileGlobs alongside runs", () => {
  const storage = tempDir();
  try {
    const folder = path.resolve("/workspace");
    const file = snapshotPath(storage, [folder]);
    const run = fakeRun("alpha", folder, ["a.alp"]);
    const globs = { [runKey("alpha", folder)]: ["**/*.alp"] };
    saveSnapshot(file, [run], globs);
    const loaded = loadSnapshotData(file);
    assert.ok(loaded);
    assert.equal(loaded.runs.length, 1);
    assert.deepEqual(loaded.fileGlobs, globs);
  } finally {
    fs.rmSync(storage, { recursive: true, force: true });
  }
});

test("runner passes --cache and --changed only when manifest declares capabilities.incremental: true", async () => {
  const dir = tempDir();
  try {
    const argsLog = path.join(dir, "args.json");
    const fakeAnalyzer = path.join(dir, "fake.cjs");
    fs.writeFileSync(fakeAnalyzer, `
const fs = require("node:fs");
const args = process.argv.slice(2);
const incremental = process.env.TEST_INCREMENTAL === "1";
if (args[0] === "manifest") {
  process.stdout.write(JSON.stringify({
    name: "fake-analyzer",
    language: "toy",
    version: "0.1.0",
    schemaVersion: incremental ? "1.3.0" : "1.2.0",
    paradigms: [],
    files: ["**/*.toy"],
    capabilities: { semantic: false, supportedRules: [], sarif: false, ...(incremental ? { incremental: true } : {}) },
    rules: [],
  }));
  process.exit(0);
}
fs.writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify(args));
process.stdout.write(JSON.stringify({
  schemaVersion: "1.3.0",
  analyzer: { name: "fake-analyzer", version: "0.1.0", language: "toy", semantic: false },
  files: [], modules: [], types: [], functions: [], dependencies: [], cycles: [], skippedRules: [], diagnostics: [],
}));
`);
    const cacheDir = analyzerCacheDir(dir, dir, "toy");
    const ws = { schemaVersion: "1.0.0", analyzers: [] as any[] };

    // 1. Analyzer without incremental: neither --cache nor --changed is passed.
    await analyze(
      { language: "toy", command: [process.execPath, fakeAnalyzer], env: { TEST_INCREMENTAL: "0" } },
      dir,
      ws,
      undefined,
      undefined,
      undefined,
      { cacheDir, changedFiles: ["a.toy"], changedStorage: dir },
    );
    const nonIncArgs = JSON.parse(fs.readFileSync(argsLog, "utf8")) as string[];
    assert.equal(nonIncArgs.includes("--cache"), false);
    assert.equal(nonIncArgs.includes("--changed"), false);

    // 2. Analyzer with incremental: true receives both --cache and --changed.
    let capturedIncremental = false;
    await analyze(
      { language: "toy", command: [process.execPath, fakeAnalyzer], env: { TEST_INCREMENTAL: "1" } },
      dir,
      ws,
      undefined,
      undefined,
      undefined,
      {
        cacheDir,
        changedFiles: ["a.toy"],
        changedStorage: dir,
        onManifest: (m) => { capturedIncremental = m.capabilities.incremental === true; },
      },
    );
    const incArgs = JSON.parse(fs.readFileSync(argsLog, "utf8")) as string[];
    assert.equal(capturedIncremental, true);
    assert.equal(incArgs[incArgs.indexOf("--cache") + 1], cacheDir);
    assert.equal(incArgs[incArgs.indexOf("--changed") + 1], "a.toy");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
