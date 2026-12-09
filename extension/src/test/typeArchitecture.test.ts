import assert from "node:assert/strict";
import test from "node:test";
import type { AnalysisRun, Facts } from "../core/model";
import { buildTypeArchitecture } from "../core/typeArchitecture";

function makeSampleRun(): AnalysisRun {
  const facts: Facts = {
    schemaVersion: "1.3.0",
    analyzer: { name: "toy", version: "1.0.0", language: "toy" },
    files: [
      { path: "src/app/controller.toy", loc: 40, lines: 45, module: "App" },
      { path: "src/app/contracts.toy", loc: 20, lines: 22, module: "App" },
      { path: "src/app/service.toy", loc: 60, lines: 65, module: "App" },
      { path: "src/app/models.toy", loc: 30, lines: 35, module: "App" },
      { path: "src/db/repo.toy", loc: 25, lines: 30, module: "Db" },
    ],
    modules: [
      { id: "App", name: "App", files: ["src/app/controller.toy", "src/app/contracts.toy", "src/app/service.toy", "src/app/models.toy"], loc: 150, metrics: {}, paradigmEvidence: [] },
      { id: "Db", name: "Db", files: ["src/db/repo.toy"], loc: 25, metrics: {}, paradigmEvidence: [] },
    ],
    types: [
      { id: "App.OrderController", name: "OrderController", module: "App", kind: "class", location: { file: "src/app/controller.toy", startLine: 1 }, metrics: { wmc: 8, cbo: 2, lines: 40 } },
      { id: "App.IOrderStore", name: "IOrderStore", module: "App", kind: "interface", isAbstract: true, location: { file: "src/app/contracts.toy", startLine: 1 }, metrics: { lines: 12 } },
      { id: "App.OrderEngine", name: "OrderEngine", module: "App", kind: "class", location: { file: "src/app/service.toy", startLine: 1 }, metrics: { wmc: 14, cbo: 3, lines: 50 } },
      { id: "App.OrderDto", name: "OrderDto", module: "App", kind: "record", location: { file: "src/app/models.toy", startLine: 1 }, metrics: { lines: 10 } },
      { id: "App.Status", name: "Status", module: "App", kind: "enum", location: { file: "src/app/models.toy", startLine: 15 }, metrics: { lines: 8 } },
      { id: "Db.OrderRepo", name: "OrderRepo", module: "Db", kind: "class", location: { file: "src/db/repo.toy", startLine: 1 }, metrics: { lines: 25 } },
    ],
    functions: [
      { id: "App.OrderController.Handle", name: "Handle", module: "App", type: "App.OrderController", kind: "method", location: { file: "src/app/controller.toy", startLine: 5 }, metrics: {} },
      { id: "App.OrderEngine.Process", name: "Process", module: "App", type: "App.OrderEngine", kind: "method", location: { file: "src/app/service.toy", startLine: 5 }, metrics: {} },
      { id: "App.formatOrder", name: "formatOrder", module: "App", kind: "function", location: { file: "src/app/service.toy", startLine: 55 }, metrics: {} },
    ],
    dependencies: [
      // Multiple dependency kinds between OrderController and OrderEngine (must merge into 1 edge!)
      { from: "App.OrderController", to: "App.OrderEngine", kind: "type-ref", phase: "compile", count: 2 },
      { from: "App.OrderController.Handle", to: "App.OrderEngine", kind: "call", phase: "runtime", count: 3 },
      // Bidirectional link between OrderEngine and IOrderStore (must merge into 1 bidirectional edge!)
      { from: "App.OrderEngine", to: "App.IOrderStore", kind: "inheritance", phase: "compile", count: 1 },
      { from: "App.IOrderStore", to: "App.OrderEngine", kind: "type-ref", phase: "compile", count: 1 },
      // Uses data and free function
      { from: "App.OrderEngine", to: "App.OrderDto", kind: "type-ref", phase: "compile", count: 1 },
      { from: "App.OrderEngine", to: "App.Status", kind: "type-ref", phase: "compile", count: 1 },
      { from: "App.OrderEngine.Process", to: "App.formatOrder", kind: "call", phase: "runtime", count: 1 },
      // Cross-module dependency to Db
      { from: "App.OrderEngine.Process", to: "Db.OrderRepo", kind: "call", phase: "runtime", count: 2 },
    ],
    cycles: [{ level: "type", members: ["App.OrderEngine", "App.IOrderStore"] }],
    skippedRules: [],
    diagnostics: [],
  };
  return { language: "toy", root: ".", facts, findings: [], partial: false };
}

test("buildTypeArchitecture classifies types into colored role zones and eliminates multi-edges", () => {
  const report = buildTypeArchitecture([makeSampleRun()], "App", undefined, "role");
  assert.ok(report);
  assert.equal(report.module, "App");
  assert.equal(report.totalTypes, 6); // 5 types + 1 free function

  const roleOf = (id: string) => report.items.find((i) => i.id === id)?.role;
  assert.equal(roleOf("App.OrderController"), "entrypoints");
  assert.equal(roleOf("App.IOrderStore"), "contracts");
  assert.equal(roleOf("App.OrderEngine"), "core");
  assert.equal(roleOf("App.OrderDto"), "data");
  assert.equal(roleOf("App.Status"), "data");
  assert.equal(roleOf("App.formatOrder"), "utilities");
  assert.equal(roleOf("Db"), "external");

  // All 6 zones are present and non-empty.
  assert.deepEqual(report.zones.map((z) => z.id), ["entrypoints", "contracts", "core", "data", "utilities", "external"]);

  // Multi-edges between OrderController and OrderEngine collapsed into 1 edge with merged kinds & weight.
  const ctrlEngine = report.edges.filter((e) => (e.from === "App.OrderController" && e.to === "App.OrderEngine") || (e.from === "App.OrderEngine" && e.to === "App.OrderController"));
  assert.equal(ctrlEngine.length, 1);
  assert.deepEqual(ctrlEngine[0].kinds, ["call", "type-ref"]);
  assert.equal(ctrlEngine[0].primaryKind, "call");
  assert.equal(ctrlEngine[0].weight, 5);
  assert.equal(ctrlEngine[0].bidirectional, false);

  // Mutual link between OrderEngine and IOrderStore collapsed into 1 bidirectional cycle edge.
  const cycleEdge = report.edges.find((e) => (e.from === "App.OrderEngine" && e.to === "App.IOrderStore") || (e.from === "App.IOrderStore" && e.to === "App.OrderEngine"));
  assert.ok(cycleEdge);
  assert.equal(cycleEdge.bidirectional, true);
  assert.equal(cycleEdge.cycle, true);
  assert.equal(cycleEdge.primaryKind, "inheritance");
  assert.equal(report.cycleCount, 1);

  // Strictly <= 1 edge per unordered pair of items.
  const pairKeys = report.edges.map((e) => (e.from < e.to ? `${e.from}|${e.to}` : `${e.to}|${e.from}`));
  assert.equal(new Set(pairKeys).size, pairKeys.length);
});

test("buildTypeArchitecture supports grouping by file and side-by-side module pairs", () => {
  const run = makeSampleRun();
  const byFile = buildTypeArchitecture([run], "App", undefined, "file");
  assert.ok(byFile);
  assert.equal(byFile.groupBy, "file");
  assert.ok(byFile.zones.some((z) => z.id === "file:src/app/models.toy" && z.items.length === 2));
  assert.equal(byFile.zones[byFile.zones.length - 1].id, "external");

  const pair = buildTypeArchitecture([run], "App", "Db", "role");
  assert.ok(pair);
  assert.equal(pair.peer, "Db");
  assert.equal(pair.zones.length, 2);
  assert.equal(pair.zones[0].label, "App");
  assert.equal(pair.zones[1].label, "Db");
  assert.equal(pair.edges.length, 1);
});
