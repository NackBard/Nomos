import type { AnalysisRun } from "./model";
import { buildGraph, moduleFolder } from "./views";
import type { Graph, GraphEdge, GraphNode } from "./views";

export type GraphViewMode = "auto" | "graph" | "dsm" | "architecture";
export type ResolvedGraphView = "graph" | "dsm" | "architecture";
export type EgoMode = "all" | "1" | "2" | "blast";

export const DefaultDsmThreshold = 40;

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Normalizes `nomos.graph.viewMode` from VS Code settings. */
export function resolveGraphViewMode(raw: unknown): GraphViewMode {
  if (raw === "auto" || raw === "graph" || raw === "dsm" || raw === "architecture") return raw;
  return "architecture";
}

/** Normalizes `nomos.graph.dsmThreshold` from VS Code settings. */
export function resolveDsmThreshold(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 10) return Math.floor(raw);
  return DefaultDsmThreshold;
}

/**
 * Checks whether a module graph is large enough to warrant offering the DSM matrix.
 * A graph is considered large when it reaches `threshold` modules or `threshold * 4` module edges.
 */
export function isLargeGraph(moduleCount: number, edgeCount: number, threshold: number = DefaultDsmThreshold): boolean {
  const limit = resolveDsmThreshold(threshold);
  return moduleCount >= limit || edgeCount >= limit * 4;
}

/**
 * Decides which view to render and whether to ask the user in `auto` mode.
 * In `auto` mode on a large graph without a session decision yet, `shouldPrompt` is true.
 */
export function resolveGraphView(
  mode: GraphViewMode,
  large: boolean,
  sessionChoice?: ResolvedGraphView,
): { view: ResolvedGraphView; shouldPrompt: boolean } {
  if (mode === "architecture") return { view: "architecture", shouldPrompt: false };
  if (mode === "dsm") return { view: "dsm", shouldPrompt: false };
  if (mode === "graph") return { view: "graph", shouldPrompt: false };
  if (!large) return { view: "graph", shouldPrompt: false };
  if (sessionChoice) return { view: sessionChoice, shouldPrompt: false };
  return { view: "graph", shouldPrompt: true };
}

/** Counts flat module nodes and inter-module edges across analysis runs. */
export function countModuleGraphSize(runs: AnalysisRun[]): { modules: number; edges: number } {
  const flat = buildGraph(runs, undefined);
  return { modules: flat.nodes.length, edges: flat.edges.length };
}

/** Strongly connected components (Tarjan) to protect intra-cycle edges from transitive reduction. */
function stronglyConnectedIds(edges: readonly GraphEdge[]): Map<string, number> {
  const adj = new Map<string, Set<string>>();
  const ids = new Set<string>();
  for (const e of edges) {
    ids.add(e.from);
    ids.add(e.to);
    let set = adj.get(e.from);
    if (!set) adj.set(e.from, (set = new Set()));
    set.add(e.to);
  }
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccOf = new Map<string, number>();
  let nextScc = 0;

  const visit = (v: string): void => {
    const idx = index.size;
    index.set(v, idx);
    low.set(v, idx);
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, index.get(w)!));
      }
    }
    if (low.get(v) !== index.get(v)) return;
    const comp = nextScc++;
    for (;;) {
      const w = stack.pop()!;
      onStack.delete(w);
      sccOf.set(w, comp);
      if (w === v) break;
    }
  };

  for (const id of ids) if (!index.has(id)) visit(id);
  return sccOf;
}

export interface TransitiveReductionResult {
  edges: GraphEdge[];
  hiddenCount: number;
}

/**
 * Removes transitive direct edges `A -> C` whenever another directed path `A -> ... -> C` of length >= 2 exists.
 * Edges marked as `cycle` or connecting nodes inside the same strongly connected component are always preserved.
 */
export function reduceTransitiveEdges(edges: readonly GraphEdge[]): TransitiveReductionResult {
  if (edges.length < 3) return { edges: [...edges], hiddenCount: 0 };

  const sccOf = stronglyConnectedIds(edges);
  const adj = new Map<string, Set<string>>();
  for (const e of edges) {
    if (e.from === e.to) continue;
    let set = adj.get(e.from);
    if (!set) adj.set(e.from, (set = new Set()));
    set.add(e.to);
  }

  // Pairwise reachability via an intermediate node: does u reach v without using direct edge (u, v)?
  const redundantPairs = new Set<string>();
  const checkedPairs = new Set<string>();

  const hasIndirectPath = (u: string, v: string): boolean => {
    const direct = adj.get(u);
    if (!direct || direct.size < 2) return false;
    const visited = new Set<string>([u]);
    const queue: string[] = [];
    for (const next of direct) {
      if (next === v) continue;
      visited.add(next);
      queue.push(next);
    }
    for (let head = 0; head < queue.length; head++) {
      const cur = queue[head];
      const neighbors = adj.get(cur);
      if (!neighbors) continue;
      if (neighbors.has(v)) return true;
      for (const next of neighbors) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    return false;
  };

  const kept: GraphEdge[] = [];
  let hiddenCount = 0;

  for (const e of edges) {
    const sameScc = sccOf.get(e.from) !== undefined && sccOf.get(e.from) === sccOf.get(e.to);
    if (e.cycle || sameScc || e.from === e.to) {
      kept.push(e);
      continue;
    }
    const pairKey = `${e.from}\u0000${e.to}`;
    if (!checkedPairs.has(pairKey)) {
      checkedPairs.add(pairKey);
      if (hasIndirectPath(e.from, e.to)) redundantPairs.add(pairKey);
    }
    if (redundantPairs.has(pairKey)) {
      hiddenCount++;
    } else {
      kept.push(e);
    }
  }

  return { edges: kept, hiddenCount };
}

export interface UtilityHubsResult {
  graph: Graph;
  hubIds: string[];
  hiddenNodes: GraphNode[];
  hiddenEdges: GraphEdge[];
}

/**
 * Identifies leaf/near-leaf utility hubs: non-cycle, non-entry, non-folder nodes with high unique fanIn
 * and minimal unique fanOut (<= 1).
 */
export function detectUtilityHubs(graph: Graph, minFanIn?: number): Set<string> {
  const incoming = new Map<string, Set<string>>();
  const outgoing = new Map<string, Set<string>>();
  for (const n of graph.nodes) {
    incoming.set(n.id, new Set());
    outgoing.set(n.id, new Set());
  }
  for (const e of graph.edges) {
    if (e.from === e.to) continue;
    outgoing.get(e.from)?.add(e.to);
    incoming.get(e.to)?.add(e.from);
  }
  const threshold = minFanIn ?? Math.max(4, Math.min(8, Math.ceil(graph.nodes.length * 0.2)));
  const hubs = new Set<string>();
  for (const n of graph.nodes) {
    if (n.role === "folder" || n.cycle || n.entry) continue;
    const fanIn = incoming.get(n.id)?.size ?? 0;
    const fanOut = outgoing.get(n.id)?.size ?? 0;
    if (fanIn >= threshold && fanOut <= 1) hubs.add(n.id);
  }
  return hubs;
}

/** Removes detected utility hubs from the graph while preserving them for hover/relations inspection. */
export function filterUtilityHubs(graph: Graph, minFanIn?: number, keepIds?: string | readonly string[]): UtilityHubsResult {
  const hubs = detectUtilityHubs(graph, minFanIn);
  if (typeof keepIds === "string") hubs.delete(keepIds);
  else if (keepIds) for (const id of keepIds) hubs.delete(id);
  if (!hubs.size) {
    return { graph, hubIds: [], hiddenNodes: [], hiddenEdges: [] };
  }
  const hiddenNodes: GraphNode[] = [];
  const keptNodes: GraphNode[] = [];
  for (const n of graph.nodes) {
    if (hubs.has(n.id)) hiddenNodes.push(n);
    else keptNodes.push(n);
  }
  const hiddenEdges: GraphEdge[] = [];
  const keptEdges: GraphEdge[] = [];
  for (const e of graph.edges) {
    if (hubs.has(e.from) || hubs.has(e.to)) hiddenEdges.push(e);
    else keptEdges.push(e);
  }
  return {
    graph: { ...graph, nodes: keptNodes, edges: keptEdges },
    hubIds: [...hubs].sort(compare),
    hiddenNodes,
    hiddenEdges,
  };
}

/**
 * Extracts a focused subgraph around `centerId`:
 * - `"all"`: full graph unchanged
 * - `"1"`: center + direct neighbors (1 hop in either direction)
 * - `"2"`: center + nodes within 2 hops in either direction
 * - `"blast"`: center + all nodes that directly or transitively depend on `centerId`
 */
export function extractEgoGraph(graph: Graph, centerId: string, mode: EgoMode): Graph {
  if (mode === "all") return graph;
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  if (!nodeMap.has(centerId)) return graph;

  const kept = new Set<string>([centerId]);

  if (mode === "blast") {
    // Incoming edges: `from` depends on `to`. Changing `centerId` impacts every `from` that reaches `centerId`.
    const dependents = new Map<string, string[]>();
    for (const e of graph.edges) {
      let list = dependents.get(e.to);
      if (!list) dependents.set(e.to, (list = []));
      list.push(e.from);
    }
    const queue = [centerId];
    for (let i = 0; i < queue.length; i++) {
      for (const dep of dependents.get(queue[i]) ?? []) {
        if (!kept.has(dep)) {
          kept.add(dep);
          queue.push(dep);
        }
      }
    }
  } else {
    const maxDepth = mode === "1" ? 1 : 2;
    const undirected = new Map<string, string[]>();
    for (const e of graph.edges) {
      let a = undirected.get(e.from);
      if (!a) undirected.set(e.from, (a = []));
      a.push(e.to);
      let b = undirected.get(e.to);
      if (!b) undirected.set(e.to, (b = []));
      b.push(e.from);
    }
    const queue: { id: string; depth: number }[] = [{ id: centerId, depth: 0 }];
    for (let i = 0; i < queue.length; i++) {
      const { id, depth } = queue[i];
      if (depth >= maxDepth) continue;
      for (const next of undirected.get(id) ?? []) {
        if (!kept.has(next)) {
          kept.add(next);
          queue.push({ id: next, depth: depth + 1 });
        }
      }
    }
  }

  return {
    ...graph,
    nodes: graph.nodes.filter((n) => kept.has(n.id)),
    edges: graph.edges.filter((e) => kept.has(e.from) && kept.has(e.to)),
  };
}

export interface DsmNode {
  id: string;
  label: string;
  language: string;
  layer: number;
  cycle: boolean;
  size: number;
  fanIn: number;
  fanOut: number;
  entry?: boolean;
  folder?: string;
}

export interface DsmCell {
  row: number;
  col: number;
  weight: number;
  kinds: string[];
  cycle: boolean;
  /** True when row < col (upper triangle): cycle or upward/back dependency against topological layer order. */
  backEdge: boolean;
}

export interface DsmData {
  nodes: DsmNode[];
  cells: DsmCell[];
  totalWeight: number;
  backEdgeCount: number;
  cycleNodeCount: number;
}

/**
 * Builds a Dependency Structure Matrix (DSM) from module facts.
 * Rows and columns are ordered from base layers (highest `layer` index) to entry points (`layer === 0`),
 * so normal downward dependencies (`row -> col`, i.e., `from` depends on `to`) appear below the diagonal (`row > col`),
 * while cycles and upward dependencies appear above the diagonal (`row < col`).
 */
export function buildDsm(runs: AnalysisRun[]): DsmData {
  const flat = buildGraph(runs, undefined);
  const folderById = new Map<string, string>();
  for (const run of runs) {
    for (const m of run.facts.modules) {
      folderById.set(m.id, moduleFolder(m.files));
    }
  }

  const fanIn = new Map<string, Set<string>>();
  const fanOut = new Map<string, Set<string>>();
  for (const n of flat.nodes) {
    fanIn.set(n.id, new Set());
    fanOut.set(n.id, new Set());
  }
  for (const e of flat.edges) {
    if (e.from === e.to) continue;
    fanOut.get(e.from)?.add(e.to);
    fanIn.get(e.to)?.add(e.from);
  }

  const nodes: DsmNode[] = flat.nodes.map((n) => ({
    id: n.id,
    label: n.label,
    language: n.language,
    layer: n.layer,
    cycle: n.cycle,
    size: n.size,
    fanIn: fanIn.get(n.id)?.size ?? 0,
    fanOut: fanOut.get(n.id)?.size ?? 0,
    entry: n.entry,
    folder: folderById.get(n.id) || undefined,
  }));

  // Topological order: base dependencies first (higher layer -> lower index), entry points last (layer 0 -> higher index).
  // Within the same layer, cluster by folder, then higher fanIn first, then label/id Ordinal.
  nodes.sort((a, b) =>
    b.layer - a.layer
    || compare(a.folder ?? "", b.folder ?? "")
    || b.fanIn - a.fanIn
    || compare(a.label, b.label)
    || compare(a.id, b.id));

  const indexOf = new Map<string, number>();
  nodes.forEach((n, i) => indexOf.set(n.id, i));

  const cellMap = new Map<string, { row: number; col: number; weight: number; kinds: Set<string>; cycle: boolean }>();
  for (const e of flat.edges) {
    const row = indexOf.get(e.from);
    const col = indexOf.get(e.to);
    if (row === undefined || col === undefined || row === col) continue;
    const key = `${row}:${col}`;
    let entry = cellMap.get(key);
    if (!entry) {
      entry = { row, col, weight: 0, kinds: new Set(), cycle: false };
      cellMap.set(key, entry);
    }
    entry.weight += e.weight;
    entry.kinds.add(e.kind);
    entry.cycle ||= e.cycle;
  }

  const cells: DsmCell[] = [...cellMap.values()]
    .sort((a, b) => a.row - b.row || a.col - b.col)
    .map((c) => ({
      row: c.row,
      col: c.col,
      weight: c.weight,
      kinds: [...c.kinds].sort(compare),
      cycle: c.cycle,
      backEdge: c.row < c.col,
    }));

  const totalWeight = cells.reduce((sum, c) => sum + c.weight, 0);
  const backEdgeCount = cells.filter((c) => c.backEdge).length;
  const cycleNodeCount = nodes.filter((n) => n.cycle).length;

  return { nodes, cells, totalWeight, backEdgeCount, cycleNodeCount };
}
