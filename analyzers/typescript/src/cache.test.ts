import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { analyzeWithCache, parseChangedList } from "./cache.ts";
import { Config } from "./config.ts";
import { analyze, manifest } from "./facts.ts";
import { Project } from "./project.ts";

function setupProject(files: Record<string, string>): { root: string; cacheDir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomos-ts-cache-"));
  const root = path.join(dir, "proj");
  const cacheDir = path.join(dir, "cache");
  fs.mkdirSync(root, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  return { root, cacheDir };
}

function cleanRun(root: string, language = "typescript", config?: Config, selected?: Set<string>): { facts: string; sarif: string; partial: boolean } {
  const sarifFile = path.join(os.tmpdir(), `nomos-ts-clean-${process.pid}-${Math.random().toString(36).slice(2)}.sarif`);
  try {
    const cfg = config ?? new Config({}, language);
    const { include, exclude } = cfg.scope();
    const p = new Project(root, language);
    p.load(include, exclude);
    const res = analyze(p, { root, sarif: sarifFile, selected, config: cfg });
    return { facts: res.facts, sarif: fs.readFileSync(sarifFile, "utf8"), partial: res.partial };
  } finally {
    fs.rmSync(sarifFile, { force: true });
  }
}

function cachedRun(
  root: string,
  cacheDir: string,
  changed: string[] = [],
  language = "typescript",
  config?: Config,
  selected?: Set<string>,
): { facts: string; sarif: string; partial: boolean } {
  const sarifFile = path.join(os.tmpdir(), `nomos-ts-cached-${process.pid}-${Math.random().toString(36).slice(2)}.sarif`);
  try {
    const cfg = config ?? new Config({}, language);
    const res = analyzeWithCache(root, language, { root, sarif: sarifFile, selected, config: cfg }, cacheDir, new Set(changed));
    return { facts: res.facts, sarif: fs.readFileSync(sarifFile, "utf8"), partial: res.partial };
  } finally {
    fs.rmSync(sarifFile, { force: true });
  }
}

/** Compares facts and SARIF byte-for-byte ignoring only the temporary sarifFile path echoed in facts.checks. */
function assertByteIdentical(actual: { facts: string; sarif: string; partial: boolean }, expected: { facts: string; sarif: string; partial: boolean }, label: string): void {
  const norm = (text: string) => text.replace(/"sarifFile": "[^"]*"/, '"sarifFile": "<SARIF>"');
  assert.equal(actual.partial, expected.partial, `${label}: partial mismatch`);
  assert.equal(norm(actual.facts), norm(expected.facts), `${label}: facts differ`);
  assert.equal(actual.sarif, expected.sarif, `${label}: sarif differs`);
}

test("manifest declares contract 1.3.0 with capabilities.incremental = true", () => {
  const tsManifest = manifest("typescript") as any;
  const jsManifest = manifest("javascript") as any;
  assert.equal(tsManifest.schemaVersion, "1.3.0");
  assert.equal(tsManifest.capabilities.incremental, true);
  assert.equal(jsManifest.schemaVersion, "1.3.0");
  assert.equal(jsManifest.capabilities.incremental, true);
});

test("parseChangedList accepts comma-separated lists and @file lists", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nomos-ts-list-"));
  try {
    assert.deepEqual([...parseChangedList("a.ts, ./src\\b.ts ")].sort(), ["a.ts", "src/b.ts"]);
    const listFile = path.join(dir, "changed.txt");
    fs.writeFileSync(listFile, "x/y.ts\n\n./z.ts\n", "utf8");
    assert.deepEqual([...parseChangedList(`@${listFile}`)].sort(), ["x/y.ts", "z.ts"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("incremental cache matches clean runs byte-for-byte across leaf edits, dependency edits, interfaces, additions, deletions, clones and fallbacks", () => {
  const { root, cacheDir } = setupProject({
    "core/base.ts": "export interface Greeter { greet(name: string): string }\nexport function helper(x: number): number { return x + 1; }\n",
    "core/service.ts": "import { helper } from './base';\nexport class Service {\n  greet(name: string): string { return `${name}:${helper(1)}`; }\n}\n",
    "leaf/a.ts": "import { Service } from '../core/service';\nexport function runA(s: Service): string {\n  let out = '';\n  for (let i = 0; i < 3; i++) { out = s.greet(String(i)); }\n  return out;\n}\n",
    "leaf/b.ts": "export function pureB(n: number): number { return n * 2; }\n",
    "leaf/c.ts": "export function pureC(n: number): number { return n * 3; }\n",
    "leaf/d.ts": "export function pureD(n: number): number { return n * 4; }\n",
  });
  const parentDir = path.dirname(root);
  try {
    // 1. Cold cache run
    assertByteIdentical(cachedRun(root, cacheDir), cleanRun(root), "cold cache");

    // 2. Warm cache hit (no changes)
    assertByteIdentical(cachedRun(root, cacheDir), cleanRun(root), "warm hit");

    // 3. Leaf edit with --changed (does not touch core or other leaves)
    fs.writeFileSync(path.join(root, "leaf/b.ts"), "export function pureB(n: number): number {\n  if (n > 0) { if (n > 1) { if (n > 2) { if (n > 3) { return n; } } } }\n  return n * 2;\n}\n");
    assertByteIdentical(cachedRun(root, cacheDir, ["leaf/b.ts"]), cleanRun(root), "leaf edit");

    // 4. Edit without --changed hint (external edit detected via stat/sha256)
    fs.writeFileSync(path.join(root, "leaf/c.ts"), "export function pureC(n: number): number { return n + 100; }\n");
    assertByteIdentical(cachedRun(root, cacheDir, []), cleanRun(root), "external edit without --changed");

    // 5. Dependency edit invalidates reverse dependents (core/base -> core/service -> leaf/a)
    fs.writeFileSync(path.join(root, "core/base.ts"), "export interface Greeter { greet(name: string): string }\nexport function helper(x: number): number { let s = 0; for (let i = 0; i < x; i++) { for (let j = 0; j < x; j++) { s += i + j; } } return s; }\n");
    assertByteIdentical(cachedRun(root, cacheDir, ["core/base.ts"]), cleanRun(root), "dependency edit with reverse closure");

    // 6. Interface change affects `satisfies` of untouched classes
    fs.writeFileSync(path.join(root, "core/base.ts"), "export interface Greeter { greet(name: string): string; bye(): void }\nexport function helper(x: number): number { return x + 1; }\n");
    assertByteIdentical(cachedRun(root, cacheDir, ["core/base.ts"]), cleanRun(root), "interface change (satisfies)");

    // 7. File addition causing moduleId collision (leaf/d.ts + leaf/d.tsx)
    fs.writeFileSync(path.join(root, "leaf/d.tsx"), "export function pureD2(n: number): number { return n * 5; }\n");
    assertByteIdentical(cachedRun(root, cacheDir, ["leaf/d.tsx"]), cleanRun(root), "moduleId collision addition");

    // 8. File deletion
    fs.rmSync(path.join(root, "leaf/d.tsx"));
    assertByteIdentical(cachedRun(root, cacheDir, ["leaf/d.tsx"]), cleanRun(root), "file deletion");

    // 9. Cross-file duplicate tokens (MNT003) between cached and newly edited files
    const longBody = Array.from({ length: 30 }, (_, i) => `  const v${i} = (a + ${i}) * (b - ${i});`).join("\n") + "\n  return v0 + v29;\n";
    fs.writeFileSync(path.join(root, "leaf/b.ts"), `export function f1(a: number, b: number): number {\n${longBody}}\n`);
    assertByteIdentical(cachedRun(root, cacheDir, ["leaf/b.ts"]), cleanRun(root), "seed clone source");
    fs.writeFileSync(path.join(root, "leaf/c.ts"), `export function f2(x: number, y: number): number {\n${longBody.replaceAll("a", "x").replaceAll("b", "y")}}\n`);
    assertByteIdentical(cachedRun(root, cacheDir, ["leaf/c.ts"]), cleanRun(root), "cross-file MNT003 clone detection");

    // 10. Config / selected rules change invalidates cache transparently
    const subset = new Set(["CC001", "MNT001"]);
    assertByteIdentical(cachedRun(root, cacheDir, [], "typescript", undefined, subset), cleanRun(root, "typescript", undefined, subset), "selected rules change");

    // 11. Corrupted cache file falls back cleanly
    for (const f of fs.readdirSync(cacheDir)) fs.writeFileSync(path.join(cacheDir, f), "{corrupt json", "utf8");
    assertByteIdentical(cachedRun(root, cacheDir), cleanRun(root), "corrupted cache fallback");
  } finally {
    fs.rmSync(parentDir, { recursive: true, force: true });
  }
});

test("incremental cache works byte-identically for JavaScript projects", () => {
  const { root, cacheDir } = setupProject({
    "lib.js": "function add(a, b) { return a + b; }\nmodule.exports = { add };\n",
    "app.js": "const { add } = require('./lib.js');\nfunction main() { return add(1, 2); }\nmodule.exports = { main };\n",
    "other.js": "function noop() { return 0; }\nmodule.exports = { noop };\n",
  });
  const parentDir = path.dirname(root);
  try {
    assertByteIdentical(cachedRun(root, cacheDir, [], "javascript"), cleanRun(root, "javascript"), "js cold");
    fs.writeFileSync(path.join(root, "other.js"), "function noop(x) { return x ? 1 : 0; }\nmodule.exports = { noop };\n");
    assertByteIdentical(cachedRun(root, cacheDir, ["other.js"], "javascript"), cleanRun(root, "javascript"), "js incremental edit");
  } finally {
    fs.rmSync(parentDir, { recursive: true, force: true });
  }
});
