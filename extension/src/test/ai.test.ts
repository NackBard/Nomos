import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildRequest } from "../ai/core/agents";
import { GitError, changes, parseUnifiedDiff } from "../ai/core/git";
import type { Facts, Finding, Snapshot } from "../ai/core/model";
import { changedFunctions, performanceCandidates, allFunctions, timeEstimate } from "../ai/core/select";
import { flattenSarif, readSnapshot, writeSnapshot } from "../ai/core/snapshot";
import { handle } from "../ai/mcp/server";

function temp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "nomos-agents-"));
}

const metrics = (m: Record<string, number>) => ({ cyclomatic: 1, lines: 3, timeDegree: 0, timeLogFactor: 0, timeExponential: 0, spaceDegree: 0, allocationDepth: 0, ...m });

function facts(): Facts {
  return {
    schemaVersion: "1.3.0",
    analyzer: { name: "fake", version: "0", language: "fake" },
    files: [{ path: "src/a.x", loc: 12, lines: 12, module: "src/a" }],
    modules: [{ id: "src/a", name: "a", files: ["src/a.x"], loc: 12, metrics: {}, paradigmEvidence: [{ paradigm: "functional", kind: "fp.pure-functions", count: 1 }], activeParadigms: ["functional"] }],
    types: [],
    functions: [
      { id: "src/a.first", name: "first", module: "src/a", kind: "function", location: { file: "src/a.x", startLine: 1, endLine: 3 }, metrics: metrics({}) },
      { id: "src/a.second", name: "second", module: "src/a", kind: "function", location: { file: "src/a.x", startLine: 5 }, metrics: metrics({ lines: 4, timeDegree: 2, cyclomatic: 3 }) },
      { id: "src/a.third", name: "third", module: "src/a", kind: "function", location: { file: "src/a.x", startLine: 10, endLine: 12 }, metrics: metrics({ timeExponential: 1 }) },
    ],
    skippedRules: [{ ruleId: "OOP001", module: "src/a", reason: "paradigm-not-detected", message: "no classes" }],
    health: { score: 90 },
  };
}

const finding: Finding = { ruleId: "ALG001", ruleTitle: "Time complexity estimate", category: "Algorithms", level: "note", confidence: "low", message: "second is likely O(n^2)", explanation: "nested loops", file: "src/a.x", startLine: 5, endLine: 5, module: "src/a", entity: "src/a.second" };

const source = ["fun first() {", "  return 1", "}", "", "fun second(xs) {", "  for x in xs", "    for y in xs", "}", "", "fun third(n) {", "  third(n-1) + third(n-2)", "}"].join("\n") + "\n";

function snapshot(root: string): Snapshot {
  return { root, runs: [{ language: "fake", facts: facts(), findings: [finding] }], rules: [{ id: "ALG001", title: "Time complexity estimate", description: "Estimates growth." }], practices: [] };
}

test("a unified diff gives new-side ranges, and a removal marks the line it happened at", () => {
  const diff = [
    "diff --git a/src/a.x b/src/a.x", "--- a/src/a.x", "+++ b/src/a.x",
    "@@ -5,0 +6,2 @@", "+a", "+b", "@@ -9 +11 @@", "-x", "+y", "@@ -20,3 +22,0 @@",
    "diff --git a/gone b/gone", "--- a/gone", "+++ /dev/null", "@@ -1 +0,0 @@",
  ].join("\n");
  assert.deepEqual([...parseUnifiedDiff(diff)], [["src/a.x", [{ start: 6, end: 7 }, { start: 11, end: 11 }, { start: 22, end: 22 }]]]);
});

test("changed functions are those that overlap a changed range; the end comes from lines when endLine is absent", () => {
  const s = snapshot("/r");
  assert.deepEqual(changedFunctions(s, [{ file: "src/a.x", ranges: [{ start: 8, end: 8 }] }]).map((x) => x.fn.name), ["second"]);
  assert.deepEqual(changedFunctions(s, [{ file: "src/a.x" }]).map((x) => x.fn.name), ["first", "second", "third"]);
  assert.deepEqual(changedFunctions(s, [{ file: "other" }]), []);
});

test("performance candidates go exponential first and skip constant functions", () => {
  assert.deepEqual(performanceCandidates(allFunctions(snapshot("/r"))).map((x) => x.fn.name), ["third", "second"]);
  assert.equal(timeEstimate(facts().functions[1]), "O(n^2)");
  assert.equal(timeEstimate(facts().functions[0]), "O(1)");
  assert.equal(timeEstimate(facts().functions[2]), "exponential");
});

test("SARIF is flattened with confidence and explanation", () => {
  const log = { version: "2.1.0", runs: [{ tool: { driver: { rules: [{ id: "R1", name: "Rule", properties: { category: "Design" } }] } }, results: [{ ruleId: "R1", level: "note", message: { text: "m" }, locations: [{ physicalLocation: { artifactLocation: { uri: "f" }, region: { startLine: 4 } } }], properties: { confidence: "high", explanation: "e", module: "mod" } }] }] };
  assert.deepEqual(flattenSarif(log), [{ ruleId: "R1", ruleTitle: "Rule", category: "Design", level: "note", confidence: "high", message: "m", explanation: "e", file: "f", startLine: 4, endLine: 4, module: "mod", entity: undefined, measured: undefined }]);
});

test("a snapshot written by the extension reads back, and nomos-ci output reads too", () => {
  const dir = temp();
  writeSnapshot(dir, snapshot("/some/root"));
  const back = readSnapshot(dir);
  assert.equal(back.root, path.resolve("/some/root"));
  assert.equal(back.runs[0].findings[0].ruleId, "ALG001");
  assert.equal(back.rules[0].id, "ALG001");

  const ci = path.join(temp(), ".nomos");
  fs.mkdirSync(ci);
  fs.writeFileSync(path.join(ci, "fake.facts.json"), "﻿" + JSON.stringify(facts()));
  fs.writeFileSync(path.join(ci, "fake.sarif"), JSON.stringify({ version: "2.1.0", runs: [] }));
  const read = readSnapshot(ci);
  assert.equal(read.root, path.dirname(ci));
  assert.deepEqual(read.runs[0].findings, []);
});

test("the review context shows paradigms, findings, rules and numbered code, and names what did not fit", () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src/a.x"), source);
  const full = buildRequest("review", snapshot(root), { scope: "all", maxCharacters: 100_000, locale: "ru" });
  assert.match(full.system, /Answer in Russian/);
  assert.match(full.system, /never verdicts/);
  assert.match(full.user, /src\/a \(fake\): active functional; evidence fp\.pure-functions×1/);
  assert.match(full.user, /OOP001 skipped \(paradigm-not-detected\)/);
  assert.match(full.user, /ALG001 — Time complexity estimate/);
  assert.match(full.user, /^6 \|   for x in xs$/m);
  assert.deepEqual(full.summary.omitted, []);
  assert.equal(full.summary.included, 3);

  const small = buildRequest("review", snapshot(root), { scope: "all", maxCharacters: full.user.length - 100, locale: "en" });
  assert.ok(small.summary.omitted.length > 0);
  assert.match(small.user, /did not fit into the context/);
});

test("the changes scope compares with git, marks changed lines and counts untracked files whole", () => {
  const root = temp();
  const run = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  run("init", "-q", "-b", "main");
  run("config", "user.email", "test@example.com");
  run("config", "user.name", "test");
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src/a.x"), source);
  run("add", ".");
  run("commit", "-q", "-m", "one");
  fs.writeFileSync(path.join(root, "src/a.x"), source.replace("  for y in xs", "  for y in ys"));
  fs.writeFileSync(path.join(root, "src/new.x"), "new\n");

  const found = changes(root);
  assert.equal(found.baseDescription, "HEAD (uncommitted changes)");
  assert.deepEqual(found.files, [{ file: "src/a.x", ranges: [{ start: 7, end: 7 }] }, { file: "src/new.x" }]);

  const request = buildRequest("performance", snapshot(root), { scope: "changes", maxCharacters: 100_000, locale: "en" });
  assert.equal(request.summary.functions, 1);
  assert.match(request.user, /^7\*\|     for y in ys$/m);
  assert.match(request.user, /^6 \|   for x in xs$/m);
  assert.match(request.system, /Only the changed code/);
});

test("git runs no program named by the repository's config, and a base cannot be an option", () => {
  const root = temp();
  const marker = path.join(temp(), "ran").replaceAll("\\", "/");
  const run = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  run("init", "-q", "-b", "main");
  run("config", "user.email", "test@example.com");
  run("config", "user.name", "test");
  fs.writeFileSync(path.join(root, "a.x"), "one\n");
  run("add", ".");
  run("commit", "-q", "-m", "one");
  run("config", "core.fsmonitor", `echo > "${marker}"`);
  // The check means something only if plain git runs the monitor here.
  run("status", "--porcelain");
  assert.ok(fs.existsSync(marker), "plain git status runs core.fsmonitor");
  fs.rmSync(marker);

  fs.writeFileSync(path.join(root, "a.x"), "two\n");
  assert.deepEqual(changes(root).files, [{ file: "a.x", ranges: [{ start: 1, end: 1 }] }]);
  assert.ok(!fs.existsSync(marker));
  assert.throws(() => changes(root, "--output=x"), GitError);
});

test("nomos_source does not follow a link out of the analyzed root", () => {
  const root = temp();
  const outside = temp();
  fs.writeFileSync(path.join(outside, "secret"), "secret\n");
  try {
    fs.symlinkSync(outside, path.join(root, "link"), "junction");
  } catch {
    return; // No right to make links here.
  }
  writeSnapshot(path.join(root, ".snap"), snapshot(root));
  const answer = handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "nomos_source", arguments: { file: "link/secret" } } },
    { snapshot: path.join(root, ".snap"), root, locale: "en" }) as any;
  assert.equal(answer.result.isError, true);
  assert.match(answer.result.content[0].text, /under the analyzed root/);
});

test("the MCP server answers initialize, lists tools and prompts, and reports a missing analysis as a tool error", () => {
  const options = { snapshot: path.join(temp(), "none"), locale: "en" as const };
  const init = handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, options) as any;
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(handle({ jsonrpc: "2.0", method: "notifications/initialized" }, options), undefined);
  const list = handle({ jsonrpc: "2.0", id: 2, method: "tools/list" }, options) as any;
  assert.ok(list.result.tools.some((tool: any) => tool.name === "nomos_hotspots"));
  assert.ok(list.result.tools.some((tool: any) => tool.name === "nomos_score"));
  const prompts = handle({ jsonrpc: "2.0", id: 3, method: "prompts/list" }, options) as any;
  assert.deepEqual(prompts.result.prompts.map((p: any) => p.name), ["review", "performance", "architecture"]);
  const resources = handle({ jsonrpc: "2.0", id: 6, method: "resources/list" }, options) as any;
  assert.deepEqual(resources.result.resources.map((r: any) => r.uri), ["nomos://overview", "nomos://findings", "nomos://cycles", "nomos://diff", "nomos://score"]);
  const pkgVersion = (JSON.parse(fs.readFileSync(path.resolve(__dirname, "..", "..", "package.json"), "utf8")) as { version: string }).version;
  assert.equal(init.result.serverInfo.version, pkgVersion);
  const call = handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nomos_overview", arguments: {} } }, options) as any;
  assert.equal(call.result.isError, true);
  assert.match(call.result.content[0].text, /run the Nomos analysis first/);
  const unknown = handle({ jsonrpc: "2.0", id: 5, method: "nope" }, options) as any;
  assert.equal(unknown.error.code, -32601);
});

test("the MCP server over stdio serves tools and the performance prompt from a snapshot", async () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src/a.x"), source);
  const dir = path.join(root, ".nomos");
  writeSnapshot(dir, snapshot(root));
  const server = spawn(process.execPath, [path.join(__dirname, "..", "ai", "mcp", "server.js"), "--snapshot", dir], { stdio: ["pipe", "pipe", "inherit"] });
  const answers: any[] = [];
  let buffer = "";
  const done = new Promise<void>((resolve) => server.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    answers.push(...lines.filter(Boolean).map((l) => JSON.parse(l)));
    if (answers.length === 4) resolve();
  }));
  const send = (message: object) => server.stdin.write(JSON.stringify(message) + "\n");
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "nomos_hotspots", arguments: { limit: 1 } } });
  send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "nomos_source", arguments: { file: "../outside" } } });
  send({ jsonrpc: "2.0", id: 4, method: "prompts/get", params: { name: "performance", arguments: {} } });
  await done;
  server.kill();
  assert.equal(answers[0].result.protocolVersion, "2024-11-05");
  const hotspots = JSON.parse(answers[1].result.content[0].text);
  assert.equal(hotspots.total, 2);
  assert.equal(hotspots.functions[0].name, "third");
  assert.equal(answers[2].result.isError, true);
  assert.match(answers[3].result.messages[0].content.text, /Nomos Performance/);
  assert.match(answers[3].result.messages[0].content.text, /src\/a\.third/);
});

test("MCP architecture tools, diff, resources and architecture prompt work deterministically", () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src/a.x"), source);
  const base = snapshot(root);
  const prev = snapshot(root);
  prev.runs[0].findings = [
    ...prev.runs[0].findings,
    {
      ruleId: "OLD001", ruleTitle: "Old", category: "Design", level: "warning", confidence: "high",
      message: "resolved issue", explanation: "was fixed", file: "src/a.x", startLine: 1, endLine: 1, module: "src/a",
    },
  ];
  base.runs[0].facts.modules.push({ id: "src/b", name: "b", files: ["src/b.x"], loc: 10, metrics: { instability: 0.8, afferentCoupling: 1, efferentCoupling: 4 }, paradigmEvidence: [] });
  base.runs[0].facts.modules.push({ id: "src/c", name: "c", files: ["src/c.x"], loc: 10, metrics: { instability: 0.2 }, paradigmEvidence: [] });
  base.runs[0].facts.types.push({ id: "src/a.Hub", name: "Hub", module: "src/a", kind: "class", location: { file: "src/a.x", startLine: 1 }, metrics: { cbo: 9, lcom4: 3 } });
  base.runs[0].facts.dependencies = [
    { from: "src/b", to: "src/a", kind: "import", count: 2 },
    { from: "src/c", to: "src/b", kind: "import", count: 1 },
    { from: "src/a", to: "src/b", kind: "call", count: 1 },
    { from: "src/a", to: "ext/pkg", kind: "import", external: true },
  ];
  base.runs[0].facts.cycles = [{ level: "module", nodes: ["src/a", "src/b"] }];
  base.previousRuns = prev.runs;
  base.analyzedAt = "2026-12-06T18:00:00.000Z";
  base.stale = false;

  const dir = path.join(root, ".snap");
  writeSnapshot(dir, base);
  const options = { snapshot: dir, root, locale: "en" as const };

  const deps = JSON.parse((handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "nomos_dependencies", arguments: { target: "src/a" } } }, options) as any).result.content[0].text);
  assert.equal(deps.incomingTotal, 1);
  assert.equal(deps.outgoingTotal, 1);
  assert.deepEqual(deps.blastRadius, ["src/b", "src/c"]);

  const cycles = JSON.parse((handle({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "nomos_cycles", arguments: { level: "module" } } }, options) as any).result.content[0].text);
  assert.equal(cycles.total, 1);
  assert.deepEqual(cycles.cycles[0].nodes, ["src/a", "src/b"]);

  const types = JSON.parse((handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "nomos_types", arguments: { sortBy: "cbo" } } }, options) as any).result.content[0].text);
  assert.equal(types.types[0].id, "src/a.Hub");

  const diff = JSON.parse((handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nomos_diff", arguments: {} } }, options) as any).result.content[0].text);
  assert.equal(diff.hasPrevious, true);
  assert.equal(diff.languages[0].resolvedTotal, 1);
  assert.equal(diff.languages[0].resolved[0].ruleId, "OLD001");

  const filtered = JSON.parse((handle({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "nomos_findings", arguments: { module: "src/a", category: "Algorithms", confidence: "low" } } }, options) as any).result.content[0].text);
  assert.equal(filtered.total, 1);

  const res = handle({ jsonrpc: "2.0", id: 6, method: "resources/read", params: { uri: "nomos://cycles" } }, options) as any;
  assert.equal(res.result.contents[0].uri, "nomos://cycles");
  assert.equal(JSON.parse(res.result.contents[0].text).total, 1);

  const prompt = handle({ jsonrpc: "2.0", id: 7, method: "prompts/get", params: { name: "architecture", arguments: { scope: "all" } } }, options) as any;
  const text: string = prompt.result.messages[0].content.text;
  assert.match(text, /Nomos Architecture/);
  assert.match(text, /src\/a -> src\/b/);
  assert.match(text, /src\/a\.Hub/);

  const score = JSON.parse((handle({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "nomos_score", arguments: {} } }, options) as any).result.content[0].text);
  assert.equal(score.languages.length, 1);
  assert.equal(score.languages[0].language, "fake");
  assert.equal(typeof score.languages[0].system.overall, "number");
  assert.ok(Array.isArray(score.languages[0].topLosses));
  assert.ok(Array.isArray(score.languages[0].hubs));

  const scoreMod = JSON.parse((handle({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "nomos_score", arguments: { module: "src/a" } } }, options) as any).result.content[0].text);
  assert.equal(scoreMod.languages[0].modules.length, 1);
  assert.equal(scoreMod.languages[0].modules[0].id, "src/a");
  assert.ok(Array.isArray(scoreMod.languages[0].modules[0].scores));

  const scoreRes = handle({ jsonrpc: "2.0", id: 10, method: "resources/read", params: { uri: "nomos://score" } }, options) as any;
  assert.equal(scoreRes.result.contents[0].uri, "nomos://score");
  assert.equal(JSON.parse(scoreRes.result.contents[0].text).languages[0].language, "fake");
});
