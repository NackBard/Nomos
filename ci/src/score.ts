// Architectural summary for nomos-ci: computes system scores (spec/score.md), module cycles and blast-radius hubs
// directly from facts and SARIF. Numbers with derivation, never verdicts (D-021, D-074).
import type { Finding } from "./baseline.ts";
import { findingsOf } from "./baseline.ts";
import type { Run } from "./run.ts";

export type ScoreKey = "stability" | "extensibility" | "conformance" | "maintainability";

export interface ScoreSummary {
  overall: number | null;
  stability: number | null;
  extensibility: number | null;
  conformance: number | null;
  maintainability: number | null;
  scalability: number | null;
}

export interface HubSummary {
  id: string;
  name: string;
  module: string;
  file?: string;
  line?: number;
  blastRadius: number;
  /** Share of other units reached by a change in this unit (0..1). */
  blastShare: number;
}

export interface CycleSummary {
  /** Deterministic key built from sorted module ids. */
  key: string;
  members: string[];
}

export interface LanguageArchitecture {
  language: string;
  modules: number;
  files: number;
  units: number;
  scores: ScoreSummary;
  cycles: CycleSummary[];
  hubs: HubSummary[];
}

const Half = { cbo: 10, wmc: 40, dit: 4, cyclomatic: 15 };
const SeverityPenalties: Record<string, number> = { info: 0, minor: 1, major: 3, critical: 8 };
const ConfidenceFactors: Record<string, number> = { low: 0.25, medium: 0.6, high: 1 };
const DecayPerKloc = 20;
const MinKloc = 0.2;
const CodeCategories = new Set(["Maintainability", "Algorithms"]);
const HubShare = 0.25;

const ordinal = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const soft = (x: number, half: number) => 100 / (1 + (Math.max(0, x) / half) ** 2);
const round1 = (value: number | null): number | null => (value === null ? null : Math.round(value * 10) / 10);

function mean(values: (number | null | undefined)[]): number | null {
  const known = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
}

function wmean(pairs: [number | null | undefined, number][]): number | null {
  let sum = 0;
  let weight = 0;
  for (const [value, w] of pairs) {
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    sum += value * w;
    weight += w;
  }
  return weight ? sum / weight : null;
}

function metric(entity: { metrics?: Record<string, unknown> }, name: string): number | null {
  const value = entity.metrics?.[name];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function known(entities: { metrics?: Record<string, unknown> }[], name: string): number[] {
  return entities.map((e) => metric(e, name)).filter((v): v is number => v !== null);
}

function findingsScore(findings: Finding[], ran: string[], loc: number): number | null {
  if (!ran.length) return null;
  const kloc = Math.max(loc / 1000, MinKloc);
  const penalty = findings.reduce((sum, f) => sum + (SeverityPenalties[f.severity] ?? 0) * (ConfidenceFactors[f.confidence] ?? 0), 0);
  return 100 * Math.exp(-penalty / kloc / DecayPerKloc);
}

interface UnitNode {
  id: string;
  name: string;
  module: string;
  file?: string;
  line?: number;
}

interface UnitGraph {
  units: UnitNode[];
  out: number[][];
  in: number[][];
}

function buildUnitGraph(facts: any): UnitGraph {
  const types: any[] = facts.types ?? [];
  const functions: any[] = facts.functions ?? [];
  const raw: UnitNode[] = [
    ...types.map((t) => ({ id: t.id, name: t.name, module: t.module, file: t.location?.file, line: t.location?.startLine })),
    ...functions.filter((f) => !f.type).map((f) => ({ id: f.id, name: f.name, module: f.module, file: f.location?.file, line: f.location?.startLine })),
  ].sort((a, b) => ordinal(a.id, b.id));

  const index = new Map<string, number>();
  for (const [i, u] of raw.entries()) if (!index.has(u.id)) index.set(u.id, i);
  const memberType = new Map<string, string>(functions.filter((f) => f.type).map((f) => [f.id, f.type]));
  const unitOf = (id: string): number | undefined => {
    const own = index.get(id);
    if (own !== undefined) return own;
    const type = memberType.get(id);
    return type === undefined ? undefined : index.get(type);
  };

  const outSets = raw.map(() => new Set<number>());
  for (const d of facts.dependencies ?? []) {
    if (d.external) continue;
    const from = unitOf(d.from);
    const to = unitOf(d.to);
    if (from === undefined || to === undefined || from === to) continue;
    outSets[from].add(to);
  }
  const out = outSets.map((s) => [...s].sort((a, b) => a - b));
  const incoming: number[][] = raw.map(() => []);
  for (const [from, targets] of out.entries()) for (const to of targets) incoming[to].push(from);
  return { units: raw, out, in: incoming };
}

function reachCounts(adjacency: number[][]): number[] {
  const n = adjacency.length;
  const seen = new Int32Array(n).fill(-1);
  const stack = new Int32Array(n);
  const counts = new Array<number>(n).fill(0);
  for (let start = 0; start < n; start++) {
    let top = 0;
    let count = 0;
    seen[start] = start;
    stack[top++] = start;
    while (top > 0) {
      const u = stack[--top];
      for (const v of adjacency[u]) {
        if (seen[v] === start) continue;
        seen[v] = start;
        count++;
        stack[top++] = v;
      }
    }
    counts[start] = count;
  }
  return counts;
}

function percolationRobustness(graph: UnitGraph): number | null {
  const n = graph.units.length;
  if (!n) return null;
  const neighbours = graph.out.map((targets, u) => [...new Set([...targets, ...graph.in[u]])].sort((a, b) => a - b));
  const degree = neighbours.map((l) => l.length);
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => degree[b] - degree[a] || a - b);

  const parent = new Int32Array(n).fill(-1);
  const size = new Int32Array(n);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  let largest = 0;
  let sum = 0;
  for (let k = n - 1; k >= 0; k--) {
    const u = order[k];
    parent[u] = u;
    size[u] = 1;
    for (const v of neighbours[u]) {
      if (parent[v] === -1) continue;
      const a = find(u);
      const b = find(v);
      if (a === b) continue;
      const [big, small] = size[a] >= size[b] ? [a, b] : [b, a];
      parent[small] = big;
      size[big] += size[small];
    }
    largest = Math.max(largest, size[find(u)]);
    if (k >= 1) sum += largest / n;
  }
  return sum / n;
}

/** Computes the architectural snapshot (scores, module cycles and blast-radius hubs) for one analyzer run. */
export function summarizeArchitecture(run: Run): LanguageArchitecture {
  const facts = run.facts;
  const findings = findingsOf(run);
  const graph = buildUnitGraph(facts);
  const n = graph.units.length;
  const blast = reachCounts(graph.in);

  const rawCycles: any[] = facts.cycles ?? [];
  const moduleCycles: CycleSummary[] = rawCycles
    .filter((c) => c.level === "module" && Array.isArray(c.members) && c.members.length > 0)
    .map((c) => {
      const members = [...new Set<string>(c.members)].sort(ordinal);
      return { key: members.join(" <-> "), members };
    })
    .sort((a, b) => ordinal(a.key, b.key));
  const uniqueCycles = moduleCycles.filter((c, i) => i === 0 || c.key !== moduleCycles[i - 1].key);

  const typeCycles = rawCycles.filter((c) => c.level === "type" && Array.isArray(c.members));
  const inTypeCycle = new Set<string>(typeCycles.flatMap((c) => c.members));
  const inModuleCycle = new Set<string>(uniqueCycles.flatMap((c) => c.members));

  const ran: string[] = facts.health?.categories?.map((c: any) => c.category) ?? [...new Set(findings.map((f) => f.category))];
  const ranCode = ran.filter((c) => CodeCategories.has(c));
  const ranDesign = ran.filter((c) => !CodeCategories.has(c));

  const fileModule = new Map<string, string>((facts.files ?? []).map((f: any) => [f.path, f.module]));
  const findingsByModule = new Map<string, Finding[]>();
  for (const f of findings) {
    const mod = f.module || fileModule.get(f.file) || "";
    const list = findingsByModule.get(mod) ?? [];
    list.push(f);
    findingsByModule.set(mod, list);
  }

  const unitIndicesByModule = new Map<string, number[]>();
  for (const [i, u] of graph.units.entries()) {
    const list = unitIndicesByModule.get(u.module) ?? [];
    list.push(i);
    unitIndicesByModule.set(u.module, list);
  }

  const modules: any[] = [...(facts.modules ?? [])].sort((a, b) => ordinal(a.id, b.id));
  const types: any[] = facts.types ?? [];
  const functions: any[] = facts.functions ?? [];

  const moduleScores = modules.map((m) => {
    const modTypes = types.filter((t) => t.module === m.id);
    const modFns = functions.filter((f) => f.module === m.id);
    const own = unitIndicesByModule.get(m.id) ?? [];
    const modFindings = findingsByModule.get(m.id) ?? [];
    const D = metric(m, "distance");
    const oopActive = m.activeParadigms === undefined || (Array.isArray(m.activeParadigms) && m.activeParadigms.includes("oop"));
    const mainSeqApplies = D !== null && modTypes.length > 0 && oopActive;
    const cycled = inModuleCycle.has(m.id);
    const inCycles = own.filter((i) => inTypeCycle.has(graph.units[i].id)).length;
    const maxBlast = own.length ? Math.max(...own.map((i) => blast[i])) : null;
    const cbo = known(modTypes, "cbo");
    const lcom = known(modTypes, "lcom4");
    const wmc = known(modTypes, "wmc");
    const dit = known(modTypes, "dit");
    const weighted = (name: string, fn: (v: number) => number) =>
      modFns.map((e) => [metric(e, name) === null ? null : fn(metric(e, name)!), Math.max(1, metric(e, "lines") ?? 1)] as [number | null, number]);

    const stability = mean([
      mainSeqApplies ? 100 * (1 - D!) : null,
      cycled ? 0 : own.length ? 100 * (1 - inCycles / own.length) : null,
      n > 1 && maxBlast !== null ? 100 * (1 - maxBlast / (n - 1)) : null,
    ]);
    const extensibility = mean([
      mean(cbo.map((v) => soft(v, Half.cbo))),
      mean(lcom.map((v) => 100 / Math.max(1, v))),
      mean(wmc.map((v) => soft(v, Half.wmc))),
      mean(dit.map((v) => soft(v, Half.dit))),
    ]);
    const conformance = findingsScore(modFindings.filter((f) => !CodeCategories.has(f.category)), ranDesign, m.loc ?? 0);
    const maintainability = mean([
      wmean(weighted("maintainabilityIndex", (v) => v)),
      wmean(weighted("cyclomatic", (v) => soft(v, Half.cyclomatic))),
      findingsScore(modFindings.filter((f) => CodeCategories.has(f.category)), ranCode, m.loc ?? 0),
    ]);
    const overall = mean([stability, extensibility, conformance, maintainability]);
    return { loc: Math.max(1, m.loc ?? 0), stability, extensibility, conformance, maintainability, overall };
  });

  const largestCycle = typeCycles.reduce((max: number, c: any) => Math.max(max, c.members.length), 0);
  const propagationCost = n > 1 ? blast.reduce((a, b) => a + b, 0) / (n * (n - 1)) : null;
  const propagation = propagationCost === null ? null : 100 * (1 - propagationCost);
  const core = n ? 100 * (1 - largestCycle / n) : null;
  const robustness = percolationRobustness(graph);
  const decomposability = robustness === null ? null : 100 * (1 - 2 * robustness);
  const scalability = mean([propagation, core, decomposability]);

  const scores: ScoreSummary = {
    overall: round1(wmean(moduleScores.map((m) => [m.overall, m.loc]))),
    stability: round1(wmean(moduleScores.map((m) => [m.stability, m.loc]))),
    extensibility: round1(wmean(moduleScores.map((m) => [m.extensibility, m.loc]))),
    conformance: round1(wmean(moduleScores.map((m) => [m.conformance, m.loc]))),
    maintainability: round1(wmean(moduleScores.map((m) => [m.maintainability, m.loc]))),
    scalability: round1(scalability),
  };

  const hubs: HubSummary[] = n <= 1
    ? []
    : graph.units
        .map((u, i) => ({ ...u, blastRadius: blast[i], blastShare: Math.round((blast[i] / (n - 1)) * 1000) / 1000 }))
        .filter((h) => h.blastShare >= HubShare)
        .sort((a, b) => b.blastRadius - a.blastRadius || ordinal(a.id, b.id));

  return {
    language: run.language,
    modules: modules.length,
    files: (facts.files ?? []).length,
    units: n,
    scores,
    cycles: uniqueCycles,
    hubs,
  };
}
