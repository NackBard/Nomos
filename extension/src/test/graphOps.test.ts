import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDsm,
  detectUtilityHubs,
  extractEgoGraph,
  filterUtilityHubs,
  isLargeGraph,
  reduceTransitiveEdges,
  resolveDsmThreshold,
  resolveGraphView,
  resolveGraphViewMode,
} from "../core/graphOps";
import type { AnalysisRun, Facts } from "../core/model";
import { buildGraph } from "../core/views";
import type { Graph, GraphEdge, GraphNode } from "../core/views";

function makeNode(id: string, overrides: Partial<GraphNode> = {}): GraphNode {
  return {
    id,
    label: id,
    language: "toy",
    cycle: false,
    size: 10,
    layer: 0,
    role: "module",
    shape: "circle",
    ...overrides,
  };
}

function makeEdge(from: string, to: string, overrides: Partial<GraphEdge> = {}): GraphEdge {
  return {
    from,
    to,
    kind: "import",
    weight: 1,
    cycle: false,
    ...overrides,
  };
}

function makeRun(
  modules: { id: string; files: string[] }[],
  dependencies: { from: string; to: string; kind?: string; count?: number }[],
  cycles?: { level: "module" | "type"; members: string[] }[],
): AnalysisRun {
  const facts: Facts = {
    schemaVersion: "1.0.0",
    analyzer: { name: "toy", version: "1.0.0", language: "toy" },
    files: modules.flatMap((m) => m.files.map((p) => ({ path: p, loc: 10, lines: 12, module: m.id }))),
    modules: modules.map((m) => ({ id: m.id, name: m.id, files: m.files, loc: 10, metrics: {}, paradigmEvidence: [] })),
    types: [],
    functions: [],
    dependencies: dependencies.map((d) => ({
      from: d.from,
      to: d.to,
      kind: d.kind ?? "import",
      phase: "compile",
      count: d.count ?? 1,
    })),
    cycles,
    skippedRules: [],
    diagnostics: [],
  };
  return { language: "toy", root: ".", facts, findings: [], partial: false };
}

test("reduceTransitiveEdges removes transitive direct edges while preserving cycles", () => {
  const edges: GraphEdge[] = [
    makeEdge("A", "B"),
    makeEdge("B", "C"),
    makeEdge("C", "D"),
    makeEdge("A", "C"), // transitive via B
    makeEdge("A", "D"), // transitive via B -> C
    makeEdge("A", "D", { kind: "call" }), // also transitive
    // Cycle between X and Y must stay intact
    makeEdge("X", "Y", { cycle: true }),
    makeEdge("Y", "X", { cycle: true }),
    // Indirect cycle without explicit cycle flag (SCC)
    makeEdge("P", "Q"),
    makeEdge("Q", "R"),
    makeEdge("R", "P"),
  ];
  const result = reduceTransitiveEdges(edges);
  assert.equal(result.hiddenCount, 3);
  const kept = result.edges.map((e) => `${e.from}->${e.to}:${e.kind}`).sort();
  assert.deepEqual(kept, [
    "A->B:import",
    "B->C:import",
    "C->D:import",
    "P->Q:import",
    "Q->R:import",
    "R->P:import",
    "X->Y:import",
    "Y->X:import",
  ]);
});

test("detectUtilityHubs and filterUtilityHubs hide high-fanIn leaf hubs and preserve their links", () => {
  const nodes = [
    makeNode("App", { entry: true, layer: 0 }),
    makeNode("Auth", { layer: 1 }),
    makeNode("Orders", { layer: 1 }),
    makeNode("Billing", { layer: 1 }),
    makeNode("Reports", { layer: 1 }),
    makeNode("Logger", { layer: 2 }), // fanIn=5, fanOut=0 -> hub
    makeNode("Core", { layer: 2 }), // fanIn=4, fanOut=2 -> not a leaf hub
    makeNode("CycleHub", { layer: 2, cycle: true }), // in cycle -> never hidden
  ];
  const edges = [
    makeEdge("App", "Logger"),
    makeEdge("Auth", "Logger"),
    makeEdge("Orders", "Logger"),
    makeEdge("Billing", "Logger"),
    makeEdge("Reports", "Logger"),
    makeEdge("Auth", "Core"),
    makeEdge("Orders", "Core"),
    makeEdge("Billing", "Core"),
    makeEdge("Reports", "Core"),
    makeEdge("Core", "Logger"),
    makeEdge("Core", "CycleHub"),
    makeEdge("App", "CycleHub"),
    makeEdge("Auth", "CycleHub"),
    makeEdge("Orders", "CycleHub"),
    makeEdge("Billing", "CycleHub"),
  ];
  const graph: Graph = { nodes, edges };

  const hubs = detectUtilityHubs(graph, 4);
  assert.deepEqual([...hubs], ["Logger"]);

  const filtered = filterUtilityHubs(graph, 4);
  assert.deepEqual(filtered.hubIds, ["Logger"]);
  assert.equal(filtered.graph.nodes.some((n) => n.id === "Logger"), false);
  assert.equal(filtered.graph.edges.some((e) => e.to === "Logger"), false);
  assert.equal(filtered.hiddenNodes.length, 1);
  assert.equal(filtered.hiddenEdges.length, 6);

  // Keeping the focused or revealed node(s) overrides hub hiding for those nodes.
  const kept = filterUtilityHubs(graph, 4, "Logger");
  assert.equal(kept.hubIds.length, 0);
  assert.equal(kept.graph.nodes.length, nodes.length);

  const keptList = filterUtilityHubs(graph, 4, ["App", "Logger"]);
  assert.equal(keptList.hubIds.length, 0);
  assert.equal(keptList.graph.nodes.length, nodes.length);
});

test("extractEgoGraph supports 1-hop, 2-hop and blast radius modes", () => {
  const graph: Graph = {
    nodes: [makeNode("A"), makeNode("B"), makeNode("C"), makeNode("D"), makeNode("E"), makeNode("Z")],
    edges: [
      makeEdge("A", "B"), // A depends on B
      makeEdge("B", "C"), // B depends on C
      makeEdge("C", "D"), // C depends on D
      makeEdge("D", "E"), // D depends on E
    ],
  };

  assert.equal(extractEgoGraph(graph, "C", "all").nodes.length, 6);
  assert.deepEqual(extractEgoGraph(graph, "C", "1").nodes.map((n) => n.id).sort(), ["B", "C", "D"]);
  assert.deepEqual(extractEgoGraph(graph, "C", "2").nodes.map((n) => n.id).sort(), ["A", "B", "C", "D", "E"]);
  // Blast radius of D: D itself plus everything that directly or transitively depends on D (C, B, A), excluding E and Z.
  assert.deepEqual(extractEgoGraph(graph, "D", "blast").nodes.map((n) => n.id).sort(), ["A", "B", "C", "D"]);
  assert.deepEqual(
    extractEgoGraph(graph, "D", "blast").edges.map((e) => `${e.from}->${e.to}`).sort(),
    ["A->B", "B->C", "C->D"],
  );
});

test("buildDsm orders base layers first so direct deps fall below diagonal and cycles above", () => {
  const run = makeRun(
    [
      { id: "App", files: ["app/index.toy"] },
      { id: "Service", files: ["svc/service.toy"] },
      { id: "Repo", files: ["data/repo.toy"] },
      { id: "Util", files: ["util/util.toy"] },
    ],
    [
      { from: "App", to: "Service", kind: "call", count: 3 },
      { from: "Service", to: "Repo", kind: "call", count: 2 },
      { from: "Service", to: "Repo", kind: "type-ref", count: 1 },
      { from: "Repo", to: "Util", kind: "import", count: 4 },
      // Cycle between Service and Repo: Repo -> Service
      { from: "Repo", to: "Service", kind: "call", count: 1 },
    ],
    [{ level: "module", members: ["Service", "Repo"] }],
  );

  const dsm = buildDsm([run]);
  // Util is deepest base (layer 2), Service & Repo share cycle layer (layer 1), App is entry (layer 0).
  assert.equal(dsm.nodes[0].id, "Util");
  assert.equal(dsm.nodes[dsm.nodes.length - 1].id, "App");
  assert.equal(dsm.cycleNodeCount, 2);

  const idxOf = (id: string) => dsm.nodes.findIndex((n) => n.id === id);
  // App -> Service must be below the diagonal (row > col, backEdge = false).
  const appToSvc = dsm.cells.find((c) => c.row === idxOf("App") && c.col === idxOf("Service"));
  assert.ok(appToSvc);
  assert.equal(appToSvc.backEdge, false);
  assert.equal(appToSvc.weight, 3);

  // Service <-> Repo is a mutual cycle: one direction must sit above the diagonal (backEdge = true).
  const svcToRepo = dsm.cells.find((c) => c.row === idxOf("Service") && c.col === idxOf("Repo"));
  const repoToSvc = dsm.cells.find((c) => c.row === idxOf("Repo") && c.col === idxOf("Service"));
  assert.ok(svcToRepo && repoToSvc);
  assert.equal(svcToRepo.weight, 3);
  assert.deepEqual(svcToRepo.kinds, ["call", "type-ref"]);
  assert.equal(dsm.backEdgeCount, 1);
  assert.equal(svcToRepo.backEdge !== repoToSvc.backEdge, true);
});

test("resolveGraphView and isLargeGraph handle auto/graph/dsm modes and thresholds", () => {
  assert.equal(resolveGraphViewMode("dsm"), "dsm");
  assert.equal(resolveGraphViewMode("graph"), "graph");
  assert.equal(resolveGraphViewMode("auto"), "auto");
  assert.equal(resolveGraphViewMode("unknown"), "architecture");

  assert.equal(resolveDsmThreshold(25), 25);
  assert.equal(resolveDsmThreshold(5), 40); // below minimum 10 falls back to default
  assert.equal(resolveDsmThreshold("bad"), 40);

  assert.equal(isLargeGraph(39, 100, 40), false);
  assert.equal(isLargeGraph(40, 10, 40), true);
  assert.equal(isLargeGraph(20, 160, 40), true);

  // Small project in auto mode: render graph, do not prompt.
  assert.deepEqual(resolveGraphView("auto", false), { view: "graph", shouldPrompt: false });
  // Large project in auto mode without session choice: prompt user.
  assert.deepEqual(resolveGraphView("auto", true), { view: "graph", shouldPrompt: true });
  // Large project after user accepted DSM in session: render DSM without prompting again.
  assert.deepEqual(resolveGraphView("auto", true, "dsm"), { view: "dsm", shouldPrompt: false });
  // Large project after user declined DSM in session: render graph without prompting again.
  assert.deepEqual(resolveGraphView("auto", true, "graph"), { view: "graph", shouldPrompt: false });
  // Explicit settings never prompt.
  assert.deepEqual(resolveGraphView("dsm", false), { view: "dsm", shouldPrompt: false });
  assert.deepEqual(resolveGraphView("graph", true), { view: "graph", shouldPrompt: false });
  assert.deepEqual(resolveGraphView("architecture", true), { view: "architecture", shouldPrompt: false });
  assert.equal(resolveGraphViewMode("architecture"), "architecture");
});

test("buildGraph supports selective folder collapsing via Folding.closed", () => {
  const run = makeRun(
    [
      { id: "A", files: ["src/app/a.toy"] },
      { id: "B", files: ["src/app/b.toy"] },
      { id: "C", files: ["src/lib/c.toy"] },
      { id: "D", files: ["src/lib/d.toy"] },
    ],
    [
      { from: "A", to: "C" },
      { from: "B", to: "D" },
    ],
  );

  // Without closed folders, all 4 modules open (limit 30) and remember their foldable parent folder.
  const open = buildGraph([run], { opened: [] });
  assert.deepEqual(open.nodes.map((n) => n.id).sort(), ["A", "B", "C", "D"]);
  assert.equal(open.nodes.find((n) => n.id === "A")?.folder, "src/app");
  assert.equal(open.nodes.find((n) => n.id === "C")?.folder, "src/lib");

  // Selectively folding `src/lib` keeps `src/app` open while collapsing `src/lib/`.
  const selective = buildGraph([run], { opened: [], closed: ["src/lib"] });
  assert.deepEqual(selective.nodes.map((n) => n.id).sort(), ["A", "B", "src/lib/"]);
});
