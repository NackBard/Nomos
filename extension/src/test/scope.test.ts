import assert from "node:assert/strict";
import test from "node:test";
import type { AnalysisRun, Facts } from "../core/model";
import {
  DefaultExcludeGlobs,
  analyzerExcludeGlobs,
  externalPackagesByModule,
  filterRunScope,
  isGitignoredPath,
  parseGitignore,
  parseGitmodules,
  resolveExcludeSetting,
} from "../core/scope";

function makeThirdPartyRun(): AnalysisRun {
  const facts: Facts = {
    schemaVersion: "1.3.0",
    analyzer: { name: "toy", version: "1.0.0", language: "toy" },
    files: [
      { path: "src/app/main.toy", loc: 50, lines: 55, module: "MyApp" },
      { path: "src/core/engine.toy", loc: 40, lines: 45, module: "MyCore" },
      { path: "vendor/ThirdLib/client.toy", loc: 120, lines: 130, module: "ThirdLib" },
      { path: "vendor/ThirdLib.Fluent/builder.toy", loc: 80, lines: 90, module: "ThirdLib.Fluent" },
    ],
    modules: [
      { id: "MyApp", name: "MyApp", files: ["src/app/main.toy"], loc: 50, metrics: { ca: 0, ce: 2, instability: 1 }, paradigmEvidence: [] },
      { id: "MyCore", name: "MyCore", files: ["src/core/engine.toy"], loc: 40, metrics: { ca: 1, ce: 0, instability: 0 }, paradigmEvidence: [] },
      { id: "ThirdLib", name: "ThirdLib", files: ["vendor/ThirdLib/client.toy"], loc: 120, metrics: { ca: 2, ce: 1, instability: 0.33 }, paradigmEvidence: [] },
      { id: "ThirdLib.Fluent", name: "ThirdLib.Fluent", files: ["vendor/ThirdLib.Fluent/builder.toy"], loc: 80, metrics: { ca: 1, ce: 1, instability: 0.5 }, paradigmEvidence: [] },
    ],
    types: [
      { id: "MyApp.App", name: "App", module: "MyApp", kind: "class", location: { file: "src/app/main.toy", startLine: 1 }, metrics: {} },
      { id: "MyCore.Engine", name: "Engine", module: "MyCore", kind: "class", location: { file: "src/core/engine.toy", startLine: 1 }, metrics: {} },
      { id: "ThirdLib.Browser", name: "Browser", module: "ThirdLib", kind: "class", location: { file: "vendor/ThirdLib/client.toy", startLine: 1 }, metrics: {} },
      { id: "ThirdLib.Fluent.Builder", name: "Builder", module: "ThirdLib.Fluent", kind: "class", location: { file: "vendor/ThirdLib.Fluent/builder.toy", startLine: 1 }, metrics: {} },
    ],
    functions: [],
    dependencies: [
      { from: "MyApp.App", to: "MyCore.Engine", kind: "call", phase: "runtime", count: 2 },
      { from: "MyApp.App", to: "ThirdLib.Browser", kind: "call", phase: "runtime", count: 3 },
      { from: "ThirdLib.Browser", to: "ThirdLib.Fluent.Builder", kind: "call", phase: "runtime", count: 5 },
      { from: "ThirdLib.Fluent.Builder", to: "ThirdLib.Browser", kind: "type-ref", phase: "compile", count: 4 },
    ],
    cycles: [
      { level: "module", members: ["ThirdLib", "ThirdLib.Fluent"] },
      { level: "type", members: ["ThirdLib.Browser", "ThirdLib.Fluent.Builder"] },
    ],
    skippedRules: [],
    diagnostics: [],
  };

  return {
    language: "toy",
    root: ".",
    facts,
    findings: [
      {
        ruleId: "DES001", ruleTitle: "Coupling", category: "design", level: "warning", severity: "major",
        confidence: "high", message: "Own finding", explanation: "Own", file: "src/app/main.toy",
        startLine: 1, startColumn: 1, endLine: 1, endColumn: 5, module: "MyApp",
      },
      {
        ruleId: "DES001", ruleTitle: "Coupling", category: "design", level: "warning", severity: "major",
        confidence: "high", message: "Third-party finding", explanation: "Third-party", file: "vendor/ThirdLib/client.toy",
        startLine: 1, startColumn: 1, endLine: 1, endColumn: 5, module: "ThirdLib",
      },
    ],
    partial: false,
  };
}

test("parseGitignore respects line order and ! negations without wiping the project", () => {
  const rules = parseGitignore(`
# Ignore root everything except src
/*
!/src/
packages/
*.generated.toy
!src/keep.generated.toy
`);
  assert.equal(isGitignoredPath("packages/pkg/a.toy", rules), true);
  assert.equal(isGitignoredPath("src/app/main.toy", rules), false);
  assert.equal(isGitignoredPath("src/a.generated.toy", rules), true);
  assert.equal(isGitignoredPath("src/keep.generated.toy", rules), false);

  // When negations exist, catch-all rules before the negation must NOT be exported to analyzers[].exclude.
  const exported = analyzerExcludeGlobs({ excludeGlobs: [...DefaultExcludeGlobs], gitignoreRules: rules, submoduleGlobs: [] });
  assert.ok(!exported.includes("*"));
  assert.ok(!exported.includes("**/*"));
  assert.ok(!exported.includes("**/packages/**"), "DefaultExcludeGlobs must not exclude packages/ globally");
});

test("parseGitmodules extracts submodule paths as globs", () => {
  const globs = parseGitmodules(`
[submodule "deps/third"]
  path = deps/third
  url = https://example.com/third.git
[submodule "ext"]
  path = "external/lib/"
`);
  assert.deepEqual(globs, ["deps/third/**", "external/lib/**"]);
});

test("filterRunScope strips third-party modules, findings, cycles and inter-package links, while keeping externalPackagesByModule", () => {
  const raw = makeThirdPartyRun();
  const rules = {
    excludeGlobs: resolveExcludeSetting(undefined),
    gitignoreRules: [],
    submoduleGlobs: [],
  };
  const { run, excludedModules } = filterRunScope(raw, rules);

  assert.deepEqual(excludedModules, ["ThirdLib", "ThirdLib.Fluent"]);
  assert.deepEqual(run.facts.modules.map((m) => m.id), ["MyApp", "MyCore"]);
  assert.deepEqual(run.facts.types.map((t) => t.id), ["MyApp.App", "MyCore.Engine"]);
  assert.equal(run.findings.length, 1);
  assert.equal(run.findings[0].module, "MyApp");
  assert.equal(run.facts.cycles?.length, 0);

  // ThirdLib <-> ThirdLib.Fluent links are completely gone; MyApp -> ThirdLib became external: true.
  assert.equal(run.facts.dependencies.length, 2);
  const extDep = run.facts.dependencies.find((d) => d.external);
  assert.ok(extDep);
  assert.equal(extDep.from, "MyApp.App");
  assert.equal(extDep.to, "ThirdLib");

  // Ca / Ce recomputed for remaining modules (MyApp now has Ce = 1, only MyCore).
  const myApp = run.facts.modules.find((m) => m.id === "MyApp")!;
  assert.equal(myApp.metrics.ce, 1);
  assert.equal(myApp.metrics.ca, 0);

  // External packages map reports ThirdLib for MyApp cleanly.
  assert.deepEqual(externalPackagesByModule([run]), { MyApp: ["ThirdLib"] });
});

test("restoring an exclusion rule from rawRuns brings modules back immediately", () => {
  const raw = makeThirdPartyRun();
  const emptyRules = { excludeGlobs: [], gitignoreRules: [], submoduleGlobs: [] };
  const { run, excludedModules } = filterRunScope(raw, emptyRules);
  assert.deepEqual(excludedModules, []);
  assert.equal(run.facts.modules.length, 4);
});
