import type { AnalysisRun, Module } from "./model";
import { moduleFolder } from "./views";

export type ArchitecturePattern = "layered" | "onion" | "hexagonal" | "mvc" | "microkernel" | "pipeline";
export type ArchitecturePatternSetting = "auto" | ArchitecturePattern;
export type ArchitectureConfidence = "high" | "medium" | "low";
export type ViolationKind = "upward" | "outward" | "cross-adapter" | "cross-plugin" | "back-edge" | "cycle";
export type ClassificationSource = "rule" | "name" | "topology" | "unassigned";
export type LayerRules = Record<string, string>;

export const ArchitecturePatterns: readonly ArchitecturePattern[] = [
  "layered",
  "onion",
  "hexagonal",
  "mvc",
  "microkernel",
  "pipeline",
];

export const ProblemsMinFitScore = 65;
export const ProblemsMinCoverage = 50;

export interface ArchitectureModule {
  id: string;
  name: string;
  language: string;
  folder: string;
  role: string;
  source: ClassificationSource;
  matchedBy?: string;
  loc: number;
  ca: number;
  ce: number;
  abstractness: number | null;
  files: string[];
  inCycle: boolean;
  stageIndex?: number;
}

export interface ArchitectureEdge {
  from: string;
  to: string;
  fromRole: string;
  toRole: string;
  count: number;
  kinds: string[];
  violation?: ViolationKind;
  file?: string;
  line?: number;
}

export interface ArchitectureViolation {
  id: string;
  ruleId: "ARCH001";
  pattern: ArchitecturePattern;
  kind: ViolationKind;
  from: string;
  to: string;
  fromName: string;
  toName: string;
  fromRole: string;
  toRole: string;
  count: number;
  file?: string;
  line: number;
  language: string;
  confidence: ArchitectureConfidence;
}

export interface ArchitectureZone {
  id: string;
  order: number;
  modules: ArchitectureModule[];
}

export interface PatternScore {
  pattern: ArchitecturePattern;
  fitScore: number;
  coverage: number;
  compliance: number;
  violationsCount: number;
  namedCount: number;
}

export interface ArchitectureReport {
  pattern: ArchitecturePattern;
  requested: ArchitecturePatternSetting;
  mode: "auto" | "manual";
  fitScore: number;
  coverage: number;
  compliance: number;
  confidence: ArchitectureConfidence;
  publishToProblems: boolean;
  zones: ArchitectureZone[];
  modules: ArchitectureModule[];
  edges: ArchitectureEdge[];
  violations: ArchitectureViolation[];
  candidates: PatternScore[];
  totalModules: number;
  classifiedModules: number;
  totalEdges: number;
}

interface RawModule {
  id: string;
  name: string;
  language: string;
  folder: string;
  loc: number;
  ca: number;
  ce: number;
  abstractness: number | null;
  files: string[];
  inCycle: boolean;
  tokens: string[];
  searchText: string;
  pluginGroup: string;
}

interface RawEdge {
  from: string;
  to: string;
  count: number;
  kinds: string[];
  cycle: boolean;
  file?: string;
  line?: number;
  language: string;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/** Normalizes `nomos.architecture.pattern` from VS Code settings. */
export function resolveArchitecturePattern(raw: unknown): ArchitecturePatternSetting {
  if (typeof raw === "string" && (ArchitecturePatterns as readonly string[]).includes(raw)) {
    return raw as ArchitecturePattern;
  }
  return "auto";
}

/** Normalizes `nomos.architecture.layerRules` from VS Code settings. */
export function resolveLayerRules(raw: unknown): LayerRules {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: LayerRules = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim();
    const val = typeof v === "string" ? v.trim().toLowerCase() : "";
    if (key && val) result[key] = val;
  }
  return result;
}

/** Whether architecture violations should be emitted into VS Code Problems (D-076). */
export function shouldReportInProblems(report: Pick<ArchitectureReport, "mode" | "fitScore" | "coverage">): boolean {
  if (report.mode === "manual") return true;
  return report.fitScore >= ProblemsMinFitScore && report.coverage >= ProblemsMinCoverage;
}

function tokenize(text: string): string[] {
  const split = text
    .replaceAll("\\", "/")
    .replace(/([a-z0-9])([A-Z])/g, "$1/$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 0);
  return [...new Set(split)];
}

function extractPluginGroup(folder: string, id: string): string {
  const parts = (folder || id).replaceAll("\\", "/").split("/").filter(Boolean);
  const markers = new Set(["plugins", "plugin", "extensions", "extension", "addons", "addon", "analyzers", "analyzer", "providers", "provider", "packs", "pack", "drivers", "driver", "connectors", "connector"]);
  for (let i = 0; i < parts.length; i++) {
    if (markers.has(parts[i].toLowerCase()) && i + 1 < parts.length) {
      return parts.slice(0, i + 2).join("/").toLowerCase();
    }
  }
  return parts.length >= 2 ? parts.slice(0, 2).join("/").toLowerCase() : id.toLowerCase();
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/\u0000/g, ".*");
  return new RegExp(`(^|/)${escaped}(/|$)`, "i");
}

function matchRule(pattern: string, mod: RawModule): boolean {
  const norm = pattern.replaceAll("\\", "/").trim();
  if (!norm) return false;
  const targets = [mod.id, mod.name, mod.folder, ...mod.files.slice(0, 3)].filter(Boolean).map((s) => s.replaceAll("\\", "/"));
  if (norm.includes("*") || norm.includes("?")) {
    const re = globToRegExp(norm);
    return targets.some((t) => re.test(t));
  }
  const needle = norm.toLowerCase();
  return targets.some((t) => t.toLowerCase().includes(needle));
}

function normalizeRoleForPattern(rawRole: string, pattern: ArchitecturePattern): string | undefined {
  const r = rawRole.trim().toLowerCase().replace(/[\s_]+/g, "-");
  if (r === "shared" || r === "common" || r === "util" || r === "utils") return "shared";
  if (r === "unassigned" || r === "other" || r === "none") return "unassigned";

  switch (pattern) {
    case "layered":
      if (["presentation", "ui", "web", "api", "view", "cli", "frontend"].includes(r)) return "presentation";
      if (["application", "app", "service", "services", "usecase", "usecases"].includes(r)) return "application";
      if (["domain", "core", "model", "models", "business"].includes(r)) return "domain";
      if (["infrastructure", "infra", "data", "db", "persistence", "storage", "adapter", "adapters"].includes(r)) return "infrastructure";
      return undefined;
    case "onion":
      if (["adapters", "adapter", "ui", "web", "api", "presentation", "infrastructure", "infra", "external", "outer"].includes(r)) return "adapters";
      if (["application", "app", "service", "services", "usecase", "usecases", "ports"].includes(r)) return "application";
      if (["domain", "core", "model", "models", "inner"].includes(r)) return "domain";
      return undefined;
    case "hexagonal":
      if (["driving", "inbound", "primary", "ui", "web", "api", "presentation", "cli"].includes(r)) return "driving";
      if (["ports", "port", "spi", "contracts", "interfaces"].includes(r)) return "ports";
      if (["core", "domain", "application", "app", "service", "model"].includes(r)) return "core";
      if (["driven", "outbound", "secondary", "infrastructure", "infra", "db", "persistence", "storage"].includes(r)) return "driven";
      return undefined;
    case "mvc":
      if (["view", "views", "ui", "presentation", "template", "component"].includes(r)) return "view";
      if (["controller", "controllers", "viewmodel", "viewmodels", "presenter", "handler", "router"].includes(r)) return "controller";
      if (["model", "models", "domain", "data", "service", "core", "store"].includes(r)) return "model";
      return undefined;
    case "microkernel":
      if (["kernel", "core", "host", "engine", "runtime", "platform"].includes(r)) return "kernel";
      if (["plugin", "plugins", "extension", "extensions", "addon", "module", "provider", "adapter"].includes(r)) return "plugin";
      return undefined;
    case "pipeline": {
      const m = /^(?:stage[- ]?)?([1-6])$/.exec(r);
      if (m) return `stage-${m[1]}`;
      if (["ingest", "input", "source", "reader"].includes(r)) return "stage-1";
      if (["parse", "decode", "extract"].includes(r)) return "stage-2";
      if (["transform", "process", "analyze", "filter"].includes(r)) return "stage-3";
      if (["emit", "output", "sink", "writer", "render", "export"].includes(r)) return "stage-4";
      return undefined;
    }
  }
}

const SharedTokens = new Set([
  "shared", "common", "util", "utils", "helper", "helpers", "lib", "prelude",
  "support", "constants", "config", "configs", "logging", "logger", "telemetry", "types",
]);

const LayeredTokens: Record<string, Set<string>> = {
  presentation: new Set([
    "ui", "web", "http", "api", "rest", "graphql", "grpc", "controller", "controllers",
    "handler", "handlers", "route", "routes", "router", "view", "views", "page", "pages",
    "component", "components", "screen", "screens", "cli", "cmd", "presentation", "frontend",
    "endpoint", "endpoints", "webview",
  ]),
  application: new Set([
    "app", "application", "service", "services", "usecase", "usecases", "workflow", "workflows",
    "orchestrator", "facade", "command", "commands", "query", "queries", "mediator",
    "coordinator", "feature", "features", "interactor",
  ]),
  domain: new Set([
    "domain", "core", "model", "models", "entity", "entities", "aggregate", "aggregates",
    "valueobject", "policy", "policies", "rule", "rules", "spec", "business", "logic", "engine",
  ]),
  infrastructure: new Set([
    "infra", "infrastructure", "db", "database", "data", "dal", "repo", "repos", "repository",
    "repositories", "persistence", "storage", "store", "cache", "queue", "broker", "sql",
    "migration", "migrations", "client", "clients", "gateway", "gateways", "adapter", "adapters",
    "external", "io", "fs", "network", "transport", "mailer", "http-client",
  ]),
};

const OnionTokens: Record<string, Set<string>> = {
  adapters: new Set([...LayeredTokens.presentation, ...LayeredTokens.infrastructure, "driver", "drivers", "framework"]),
  application: new Set([...LayeredTokens.application, "port", "ports"]),
  domain: LayeredTokens.domain,
};

const HexagonalTokens: Record<string, Set<string>> = {
  driving: new Set([
    "driving", "inbound", "primary", "ui", "web", "http", "api", "rest", "graphql", "grpc",
    "controller", "controllers", "handler", "handlers", "route", "routes", "cli", "cmd",
    "consumer", "listener", "view", "views", "webview", "endpoint", "endpoints",
  ]),
  ports: new Set(["port", "ports", "spi", "interface", "interfaces", "contract", "contracts", "boundary", "boundaries"]),
  core: new Set([...LayeredTokens.domain, ...LayeredTokens.application]),
  driven: new Set([
    "driven", "outbound", "secondary", "infra", "infrastructure", "db", "database", "repo", "repos",
    "repository", "repositories", "persistence", "storage", "store", "cache", "queue", "broker",
    "client", "clients", "gateway", "gateways", "external", "io", "fs", "mailer", "adapter", "adapters",
  ]),
};

const MvcTokens: Record<string, Set<string>> = {
  view: new Set([
    "view", "views", "ui", "template", "templates", "page", "pages", "component", "components",
    "screen", "screens", "widget", "widgets", "layout", "render", "renderer", "presentation", "webview",
  ]),
  controller: new Set([
    "controller", "controllers", "viewmodel", "viewmodels", "presenter", "presenters",
    "handler", "handlers", "route", "routes", "router", "action", "actions", "api", "http", "web",
  ]),
  model: new Set([
    "model", "models", "domain", "entity", "entities", "data", "store", "state",
    "repo", "repository", "repositories", "service", "services", "schema", "db", "core",
  ]),
};

const MicrokernelTokens: Record<string, Set<string>> = {
  plugin: new Set([
    "plugin", "plugins", "extension", "extensions", "addon", "addons", "analyzer", "analyzers",
    "provider", "providers", "driver", "drivers", "connector", "connectors", "middleware",
    "pack", "packs", "adapter", "adapters", "integration", "integrations", "contrib",
  ]),
  kernel: new Set([
    "kernel", "core", "host", "runtime", "engine", "platform", "registry", "loader",
    "bootstrap", "shell", "framework", "base", "hub", "dispatcher", "sdk",
  ]),
};

const PipelineStageTokens: { role: string; tokens: Set<string> }[] = [
  { role: "stage-1", tokens: new Set(["ingest", "ingestion", "input", "source", "sources", "reader", "readers", "lexer", "scanner", "fetch", "fetcher", "collector"]) },
  { role: "stage-2", tokens: new Set(["parse", "parser", "parsers", "decode", "decoder", "extract", "extractor", "loader", "normalize", "normalizer"]) },
  { role: "stage-3", tokens: new Set(["transform", "transformer", "process", "processor", "analyze", "analyzer", "filter", "filters", "compile", "compiler", "validate", "validator", "enrich", "stage"]) },
  { role: "stage-4", tokens: new Set(["emit", "emitter", "output", "sink", "sinks", "writer", "writers", "render", "renderer", "export", "exporter", "publish", "publisher", "format", "formatter", "report", "reporter"]) },
];

function extractRawData(runs: readonly AnalysisRun[]): { modules: RawModule[]; edges: RawEdge[] } {
  const modules: RawModule[] = [];
  const edgeMap = new Map<string, { from: string; to: string; count: number; kinds: Set<string>; cycle: boolean; file?: string; line?: number; language: string }>();
  const seenMod = new Set<string>();

  for (const run of runs) {
    const { language, facts } = run;
    const cycles = (facts.cycles ?? []).filter((c) => c.level === "module").map((c) => new Set(c.members));
    const known = new Set(facts.modules.map((m) => m.id));
    const modById = new Map<string, Module>(facts.modules.map((m) => [m.id, m]));
    const owners = new Map<string, string>();
    const entityLoc = new Map<string, { file: string; line: number }>();

    for (const e of [...facts.types, ...facts.functions]) {
      owners.set(e.id, e.module);
      if (e.location?.file) {
        entityLoc.set(e.id, { file: e.location.file, line: Math.max(1, e.location.startLine || 1) });
      }
    }

    for (const m of facts.modules) {
      if (seenMod.has(m.id)) continue;
      seenMod.add(m.id);
      const folder = moduleFolder(m.files);
      const searchText = [m.id, m.name, folder].filter(Boolean).join("/");
      modules.push({
        id: m.id,
        name: m.name,
        language,
        folder,
        loc: m.loc,
        ca: typeof m.metrics.ca === "number" ? m.metrics.ca : 0,
        ce: typeof m.metrics.ce === "number" ? m.metrics.ce : 0,
        abstractness: typeof m.metrics.abstractness === "number" ? m.metrics.abstractness : null,
        files: [...m.files].sort(compare),
        inCycle: cycles.some((c) => c.has(m.id)),
        tokens: tokenize(searchText),
        searchText,
        pluginGroup: extractPluginGroup(folder, m.id),
      });
    }

    const resolveUnit = (id: string): string | undefined => (known.has(id) ? id : owners.get(id));

    for (const dep of facts.dependencies) {
      if (dep.external || dep.stdlib) continue;
      const from = resolveUnit(dep.from);
      const to = resolveUnit(dep.to);
      if (!from || !to || from === to) continue;

      const key = `${from}\u0000${to}`;
      let agg = edgeMap.get(key);
      const depLoc = dep.location?.file
        ? { file: dep.location.file, line: Math.max(1, dep.location.startLine || 1) }
        : entityLoc.get(dep.from);

      if (!agg) {
        const fallbackFile = modById.get(from)?.files[0];
        agg = {
          from,
          to,
          count: 0,
          kinds: new Set<string>(),
          cycle: cycles.some((c) => c.has(from) && c.has(to)),
          file: depLoc?.file ?? fallbackFile,
          line: depLoc?.line ?? 1,
          language,
        };
        edgeMap.set(key, agg);
      } else if (depLoc && (!agg.file || agg.line === 1)) {
        agg.file = depLoc.file;
        agg.line = depLoc.line;
      }
      agg.count += dep.count ?? 1;
      if (dep.kind) agg.kinds.add(dep.kind);
    }
  }

  // Recompute exact Ca/Ce from internal edges when missing in metrics.
  const inDeg = new Map<string, number>();
  const outDeg = new Map<string, number>();
  for (const e of edgeMap.values()) {
    outDeg.set(e.from, (outDeg.get(e.from) ?? 0) + 1);
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
  }
  for (const m of modules) {
    if (m.ca === 0 && (inDeg.get(m.id) ?? 0) > 0) m.ca = inDeg.get(m.id)!;
    if (m.ce === 0 && (outDeg.get(m.id) ?? 0) > 0) m.ce = outDeg.get(m.id)!;
  }

  modules.sort((a, b) => compare(a.id, b.id));
  const edges: RawEdge[] = [...edgeMap.values()]
    .map((e) => ({
      from: e.from,
      to: e.to,
      count: e.count,
      kinds: [...e.kinds].sort(compare),
      cycle: e.cycle,
      file: e.file,
      line: e.line,
      language: e.language,
    }))
    .sort((a, b) => compare(a.from, b.from) || compare(a.to, b.to));

  return { modules, edges };
}

/** Longest topological layer from entry nodes (condensing SCCs so cycles share a layer). */
function computeTopoLayers(modules: readonly RawModule[], edges: readonly RawEdge[]): Map<string, number> {
  const ids = modules.map((m) => m.id);
  const adj = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of edges) adj.get(e.from)?.push(e.to);

  // Tarjan SCC on forward edges
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccOf = new Map<string, number>();
  const sccs: string[][] = [];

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
    const compId = sccs.length;
    const members: string[] = [];
    for (;;) {
      const w = stack.pop()!;
      onStack.delete(w);
      sccOf.set(w, compId);
      members.push(w);
      if (w === v) break;
    }
    sccs.push(members);
  };

  for (const id of ids) if (!index.has(id)) visit(id);

  // Build DAG of SCCs (Tarjan yields reverse topological order, so iterating in reverse is topological order).
  const sccIn = new Map<number, Set<number>>();
  for (let i = 0; i < sccs.length; i++) sccIn.set(i, new Set());
  for (const e of edges) {
    const a = sccOf.get(e.from);
    const b = sccOf.get(e.to);
    if (a !== undefined && b !== undefined && a !== b) {
      sccIn.get(b)!.add(a);
    }
  }

  const sccLayer = new Map<number, number>();
  for (let i = sccs.length - 1; i >= 0; i--) {
    let best = 0;
    for (const pred of sccIn.get(i)!) {
      best = Math.max(best, (sccLayer.get(pred) ?? 0) + 1);
    }
    sccLayer.set(i, best);
  }

  const result = new Map<string, number>();
  for (const id of ids) {
    result.set(id, sccLayer.get(sccOf.get(id)!) ?? 0);
  }
  return result;
}

function matchTokens(tokens: readonly string[], table: Record<string, Set<string>>, order: readonly string[]): { role: string; token: string } | undefined {
  let bestRole: string | undefined;
  let bestScore = 0;
  let bestToken = "";

  for (const role of order) {
    const set = table[role];
    if (!set) continue;
    let score = 0;
    let matched = "";
    for (const tok of tokens) {
      if (set.has(tok)) {
        score++;
        if (!matched) matched = tok;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestRole = role;
      bestToken = matched;
    }
  }
  return bestRole ? { role: bestRole, token: bestToken } : undefined;
}

function classifyByName(mod: RawModule, pattern: ArchitecturePattern): { role: string; matchedBy: string } | undefined {
  if (pattern === "pipeline") {
    for (const stage of PipelineStageTokens) {
      const hit = mod.tokens.find((t) => stage.tokens.has(t));
      if (hit) return { role: stage.role, matchedBy: hit };
    }
    const sharedHit = mod.tokens.find((t) => SharedTokens.has(t));
    if (sharedHit) return { role: "shared", matchedBy: sharedHit };
    return undefined;
  }

  let match: { role: string; token: string } | undefined;
  switch (pattern) {
    case "layered":
      match = matchTokens(mod.tokens, LayeredTokens, ["domain", "application", "presentation", "infrastructure"]);
      break;
    case "onion":
      match = matchTokens(mod.tokens, OnionTokens, ["domain", "application", "adapters"]);
      break;
    case "hexagonal":
      match = matchTokens(mod.tokens, HexagonalTokens, ["ports", "driving", "driven", "core"]);
      break;
    case "mvc":
      match = matchTokens(mod.tokens, MvcTokens, ["controller", "view", "model"]);
      break;
    case "microkernel":
      match = matchTokens(mod.tokens, MicrokernelTokens, ["plugin", "kernel"]);
      break;
  }
  if (match) return { role: match.role, matchedBy: match.token };

  const sharedHit = mod.tokens.find((t) => SharedTokens.has(t));
  if (sharedHit) return { role: "shared", matchedBy: sharedHit };
  return undefined;
}

function classifyByTopology(
  mod: RawModule,
  pattern: ArchitecturePattern,
  topoLayers: Map<string, number>,
  maxTopoLayer: number,
  medianCa: number,
  totalModules: number,
): { role: string; matchedBy: string } | undefined {
  // Isolated modules with no edges cannot be classified by topology.
  if (mod.ca === 0 && mod.ce === 0) return undefined;

  // High fan-in leaf utilities → shared (unless microkernel kernel).
  if (pattern !== "microkernel" && mod.ce === 0 && mod.ca >= Math.max(3, Math.ceil(totalModules * 0.25)) && (mod.abstractness ?? 0) < 0.4) {
    return { role: "shared", matchedBy: "Ca/Ce" };
  }

  switch (pattern) {
    case "layered": {
      if (mod.ca === 0 && mod.ce > 0) return { role: "presentation", matchedBy: "entry" };
      if (mod.ce === 0 && mod.ca > 0) return { role: "infrastructure", matchedBy: "leaf" };
      if ((mod.abstractness ?? 0) >= 0.4 && mod.ca >= mod.ce) return { role: "domain", matchedBy: "abstractness" };
      if (mod.ca > 0 && mod.ce > 0) return { role: "application", matchedBy: "bridge" };
      return undefined;
    }
    case "onion": {
      if (mod.ce === 0 && mod.ca > 0) return { role: "domain", matchedBy: "center" };
      if (mod.ca === 0 && mod.ce > 0) return { role: "adapters", matchedBy: "outer" };
      if ((mod.abstractness ?? 0) >= 0.4 && mod.ca >= mod.ce) return { role: "domain", matchedBy: "abstractness" };
      if (mod.ca > 0 && mod.ce > 0) return { role: "application", matchedBy: "middle" };
      return undefined;
    }
    case "hexagonal": {
      if ((mod.abstractness ?? 0) >= 0.5 && mod.ca >= 2) return { role: "ports", matchedBy: "abstractness" };
      if (mod.ca === 0 && mod.ce > 0) return { role: "driving", matchedBy: "entry" };
      if (mod.ce === 0 && mod.ca > 0) return { role: "core", matchedBy: "center" };
      return undefined;
    }
    case "mvc": {
      if (mod.ce === 0 && mod.ca > 0) return { role: "model", matchedBy: "leaf" };
      if (mod.ca === 0 && mod.ce > 0) return { role: "view", matchedBy: "entry" };
      if (mod.ca > 0 && mod.ce > 0) return { role: "controller", matchedBy: "mediator" };
      return undefined;
    }
    case "microkernel": {
      if (mod.ca >= Math.max(2, medianCa * 2) && mod.ca > mod.ce) return { role: "kernel", matchedBy: "hub" };
      if (mod.ca <= 1 && mod.ce > 0) return { role: "plugin", matchedBy: "satellite" };
      return undefined;
    }
    case "pipeline": {
      const layer = topoLayers.get(mod.id) ?? 0;
      const stages = clamp(maxTopoLayer + 1, 2, 6);
      const bucket = maxTopoLayer === 0 ? 1 : clamp(Math.floor((layer / (maxTopoLayer + 1)) * stages) + 1, 1, stages);
      return { role: `stage-${bucket}`, matchedBy: `layer ${layer + 1}` };
    }
  }
}

function zoneOrderFor(pattern: ArchitecturePattern, rolesPresent: readonly string[]): string[] {
  switch (pattern) {
    case "layered": return ["presentation", "application", "domain", "infrastructure", "shared", "unassigned"];
    case "onion": return ["adapters", "application", "domain", "shared", "unassigned"];
    case "hexagonal": return ["driving", "ports", "core", "driven", "shared", "unassigned"];
    case "mvc": return ["view", "controller", "model", "shared", "unassigned"];
    case "microkernel": return ["kernel", "plugin", "shared", "unassigned"];
    case "pipeline": {
      const stages = rolesPresent
        .filter((r) => r.startsWith("stage-"))
        .sort((a, b) => Number(a.slice(6)) - Number(b.slice(6)));
      const uniqueStages = [...new Set(stages.length ? stages : ["stage-1", "stage-2", "stage-3"])];
      return [...uniqueStages, "shared", "unassigned"];
    }
  }
}

function detectViolation(
  pattern: ArchitecturePattern,
  from: ArchitectureModule,
  to: ArchitectureModule,
  rawEdge: RawEdge,
  pluginGroupOf: Map<string, string>,
): ViolationKind | undefined {
  if (from.role === "unassigned" || to.role === "unassigned") return undefined;
  if (from.role === to.role) {
    if (pattern === "microkernel" && from.role === "plugin") {
      const gFrom = pluginGroupOf.get(from.id);
      const gTo = pluginGroupOf.get(to.id);
      if (gFrom !== gTo) return "cross-plugin";
    }
    if (pattern === "pipeline" && rawEdge.cycle) return "cycle";
    return undefined;
  }

  // Shared modules must not depend on non-shared layers.
  if (from.role === "shared") {
    if (pattern === "onion" || pattern === "hexagonal" || pattern === "microkernel") return "outward";
    if (pattern === "pipeline") return "back-edge";
    return "upward";
  }
  if (to.role === "shared") return undefined;

  switch (pattern) {
    case "layered": {
      const rank: Record<string, number> = { presentation: 0, application: 1, domain: 2, infrastructure: 3 };
      const rFrom = rank[from.role];
      const rTo = rank[to.role];
      if (rFrom !== undefined && rTo !== undefined && rFrom > rTo) return "upward";
      return undefined;
    }
    case "onion": {
      const rank: Record<string, number> = { adapters: 0, application: 1, domain: 2 };
      const rFrom = rank[from.role];
      const rTo = rank[to.role];
      if (rFrom !== undefined && rTo !== undefined && rFrom > rTo) return "outward";
      return undefined;
    }
    case "hexagonal": {
      if ((from.role === "driving" && to.role === "driven") || (from.role === "driven" && to.role === "driving")) {
        return "cross-adapter";
      }
      if ((from.role === "core" || from.role === "ports") && (to.role === "driving" || to.role === "driven")) {
        return "outward";
      }
      return undefined;
    }
    case "mvc": {
      if (from.role === "model" && (to.role === "view" || to.role === "controller")) return "upward";
      return undefined;
    }
    case "microkernel": {
      if (from.role === "kernel" && to.role === "plugin") return "outward";
      return undefined;
    }
    case "pipeline": {
      if (rawEdge.cycle) return "cycle";
      const sFrom = from.stageIndex ?? 0;
      const sTo = to.stageIndex ?? 0;
      if (sFrom > 0 && sTo > 0 && sFrom > sTo) return "back-edge";
      return undefined;
    }
  }
}

interface EvaluatedPattern {
  score: PatternScore;
  zones: ArchitectureZone[];
  modules: ArchitectureModule[];
  edges: ArchitectureEdge[];
  violations: ArchitectureViolation[];
}

function evaluatePattern(
  pattern: ArchitecturePattern,
  rawModules: readonly RawModule[],
  rawEdges: readonly RawEdge[],
  sortedRules: readonly [string, string][],
  topoLayers: Map<string, number>,
  maxTopoLayer: number,
  medianCa: number,
): EvaluatedPattern {
  const pluginGroupOf = new Map<string, string>(rawModules.map((m) => [m.id, m.pluginGroup]));
  const archModules: ArchitectureModule[] = [];
  let namedCount = 0;

  for (const m of rawModules) {
    let role: string | undefined;
    let source: ClassificationSource = "unassigned";
    let matchedBy: string | undefined;

    // 1. User layerRules (highest priority).
    for (const [ruleKey, ruleRole] of sortedRules) {
      if (matchRule(ruleKey, m)) {
        const normalized = normalizeRoleForPattern(ruleRole, pattern);
        if (normalized) {
          role = normalized;
          source = "rule";
          matchedBy = ruleKey;
          break;
        }
      }
    }

    // 2. Built-in token dictionary.
    if (!role) {
      const byName = classifyByName(m, pattern);
      if (byName) {
        role = byName.role;
        source = "name";
        matchedBy = byName.matchedBy;
      }
    }

    // 3. Topological fallback.
    if (!role) {
      const byTopo = classifyByTopology(m, pattern, topoLayers, maxTopoLayer, medianCa, rawModules.length);
      if (byTopo) {
        role = byTopo.role;
        source = "topology";
        matchedBy = byTopo.matchedBy;
      }
    }

    if (!role) {
      role = "unassigned";
      source = "unassigned";
    }
    if (source === "rule" || source === "name") namedCount++;

    const stageMatch = /^stage-(\d+)$/.exec(role);
    archModules.push({
      id: m.id,
      name: m.name,
      language: m.language,
      folder: m.folder,
      role,
      source,
      ...(matchedBy ? { matchedBy } : {}),
      loc: m.loc,
      ca: m.ca,
      ce: m.ce,
      abstractness: m.abstractness,
      files: m.files,
      inCycle: m.inCycle,
      ...(stageMatch ? { stageIndex: Number(stageMatch[1]) } : {}),
    });
  }

  const modById = new Map<string, ArchitectureModule>(archModules.map((m) => [m.id, m]));
  const archEdges: ArchitectureEdge[] = [];
  const rawViolations: Omit<ArchitectureViolation, "confidence">[] = [];
  let checkedEdges = 0;
  let violationEdges = 0;

  for (const e of rawEdges) {
    const from = modById.get(e.from);
    const to = modById.get(e.to);
    if (!from || !to) continue;

    const violation = detectViolation(pattern, from, to, e, pluginGroupOf);
    if (from.role !== "unassigned" && to.role !== "unassigned") {
      checkedEdges++;
      if (violation) violationEdges++;
    }

    archEdges.push({
      from: e.from,
      to: e.to,
      fromRole: from.role,
      toRole: to.role,
      count: e.count,
      kinds: e.kinds,
      ...(violation ? { violation } : {}),
      ...(e.file ? { file: e.file } : {}),
      ...(e.line ? { line: e.line } : {}),
    });

    if (violation) {
      rawViolations.push({
        id: `${pattern}:${violation}:${e.from}->${e.to}`,
        ruleId: "ARCH001",
        pattern,
        kind: violation,
        from: e.from,
        to: e.to,
        fromName: from.name,
        toName: to.name,
        fromRole: from.role,
        toRole: to.role,
        count: e.count,
        ...(e.file ? { file: e.file } : {}),
        line: e.line ?? 1,
        language: e.language,
      });
    }
  }

  const totalModules = archModules.length;
  const classifiedModules = archModules.filter((m) => m.role !== "unassigned").length;
  const coverage = totalModules ? Math.round((classifiedModules / totalModules) * 100) : 0;
  const compliance = checkedEdges ? Math.round(((checkedEdges - violationEdges) / checkedEdges) * 100) : (totalModules ? 100 : 0);
  const namedScore = totalModules ? Math.round((namedCount / totalModules) * 100) : 0;

  // Structural signature adjustment so auto-detection distinguishes patterns honestly.
  const roleCounts = new Map<string, number>();
  for (const m of archModules) roleCounts.set(m.role, (roleCounts.get(m.role) ?? 0) + 1);
  const primaryRoles = [...roleCounts.keys()].filter((r) => r !== "shared" && r !== "unassigned");

  let signatureAdj = 0;
  if (primaryRoles.length < 2) {
    signatureAdj -= 35;
  } else {
    switch (pattern) {
      case "hexagonal": {
        const hasPorts = (roleCounts.get("ports") ?? 0) > 0;
        const hasBothAdapters = (roleCounts.get("driving") ?? 0) > 0 && (roleCounts.get("driven") ?? 0) > 0;
        if (hasPorts && hasBothAdapters) signatureAdj += 12;
        else if (hasPorts || hasBothAdapters) signatureAdj += 4;
        else signatureAdj -= 14;
        break;
      }
      case "onion": {
        const hasDomain = (roleCounts.get("domain") ?? 0) > 0;
        const hasApp = (roleCounts.get("application") ?? 0) > 0;
        const hasAdapters = (roleCounts.get("adapters") ?? 0) > 0;
        if (hasDomain && hasApp && hasAdapters) {
          // Bonus when domain stays inward (zero outward links from domain).
          const domainOutward = rawViolations.some((v) => v.fromRole === "domain");
          signatureAdj += domainOutward ? -4 : 8;
        } else {
          signatureAdj -= 8;
        }
        break;
      }
      case "layered": {
        const hasInfra = (roleCounts.get("infrastructure") ?? 0) > 0;
        const hasPres = (roleCounts.get("presentation") ?? 0) > 0;
        const hasDomain = (roleCounts.get("domain") ?? 0) > 0;
        if (hasPres && hasInfra && (hasDomain || (roleCounts.get("application") ?? 0) > 0)) {
          // Bonus when domain/app flows down into infrastructure (classic N-tier).
          const flowsToInfra = archEdges.some((e) => (e.fromRole === "domain" || e.fromRole === "application") && e.toRole === "infrastructure");
          signatureAdj += flowsToInfra ? 10 : 4;
        } else {
          signatureAdj -= 6;
        }
        break;
      }
      case "mvc": {
        const hasView = (roleCounts.get("view") ?? 0) > 0;
        const hasCtrl = (roleCounts.get("controller") ?? 0) > 0;
        const hasModel = (roleCounts.get("model") ?? 0) > 0;
        if (hasView && hasCtrl && hasModel) signatureAdj += 10;
        else if ((hasView || hasCtrl) && hasModel) signatureAdj += 2;
        else signatureAdj -= 12;
        break;
      }
      case "microkernel": {
        const kernels = roleCounts.get("kernel") ?? 0;
        const plugins = roleCounts.get("plugin") ?? 0;
        const namedKernelOrPlugin = archModules.some((m) => (m.role === "kernel" || m.role === "plugin") && (m.source === "name" || m.source === "rule"));
        if (kernels >= 1 && plugins >= 2 && namedKernelOrPlugin) signatureAdj += 12;
        else if (kernels >= 1 && plugins >= 2) signatureAdj += 2;
        else signatureAdj -= 16;
        break;
      }
      case "pipeline": {
        const stageCount = primaryRoles.filter((r) => r.startsWith("stage-")).length;
        const cycleRatio = totalModules ? archModules.filter((m) => m.inCycle).length / totalModules : 0;
        const namedStages = archModules.filter((m) => m.role.startsWith("stage-") && (m.source === "name" || m.source === "rule")).length;
        if (stageCount >= 3 && cycleRatio < 0.1 && namedStages >= 2) signatureAdj += 12;
        else if (stageCount >= 3 && cycleRatio === 0 && maxTopoLayer >= 2) signatureAdj += 2;
        else signatureAdj -= 14;
        break;
      }
    }
  }

  let fitScore = totalModules
    ? Math.round(clamp(0.45 * compliance + 0.30 * coverage + 0.25 * namedScore + signatureAdj, 0, 100))
    : 0;
  if (primaryRoles.length < 2) fitScore = Math.min(fitScore, 40);

  const confidence: ArchitectureConfidence =
    fitScore >= ProblemsMinFitScore && coverage >= ProblemsMinCoverage ? "high"
      : fitScore >= 45 && coverage >= 35 ? "medium"
        : "low";

  const violations: ArchitectureViolation[] = rawViolations
    .map((v) => ({ ...v, confidence }))
    .sort((a, b) => b.count - a.count || compare(a.from, b.from) || compare(a.to, b.to));

  const zoneOrder = zoneOrderFor(pattern, [...roleCounts.keys()]);
  const zones: ArchitectureZone[] = zoneOrder.map((id, order) => ({
    id,
    order,
    modules: archModules.filter((m) => m.role === id).sort((a, b) => compare(a.folder, b.folder) || compare(a.name, b.name) || compare(a.id, b.id)),
  }));

  return {
    score: {
      pattern,
      fitScore,
      coverage,
      compliance,
      violationsCount: violations.length,
      namedCount,
    },
    zones,
    modules: archModules,
    edges: archEdges,
    violations,
  };
}

/**
 * Analyzes module architecture across one or more analysis runs using the requested pattern (or auto-detection).
 * Works purely on top of facts.json with zero language-specific logic (D-076).
 */
export function analyzeArchitecture(
  runs: readonly AnalysisRun[],
  requested: ArchitecturePatternSetting = "auto",
  layerRules: LayerRules = {},
): ArchitectureReport {
  const { modules: rawModules, edges: rawEdges } = extractRawData(runs);
  const topoLayers = computeTopoLayers(rawModules, rawEdges);
  let maxTopoLayer = 0;
  for (const l of topoLayers.values()) if (l > maxTopoLayer) maxTopoLayer = l;

  const sortedCa = rawModules.map((m) => m.ca).sort((a, b) => a - b);
  const medianCa = sortedCa.length ? sortedCa[Math.floor(sortedCa.length / 2)] : 0;

  // Longer / more specific rules win first; ties broken by Ordinal.
  const sortedRules = Object.entries(layerRules)
    .filter(([k, v]) => k.trim().length > 0 && v.trim().length > 0)
    .sort((a, b) => b[0].length - a[0].length || compare(a[0], b[0]));

  const evaluated = new Map<ArchitecturePattern, EvaluatedPattern>();
  for (const p of ArchitecturePatterns) {
    evaluated.set(p, evaluatePattern(p, rawModules, rawEdges, sortedRules, topoLayers, maxTopoLayer, medianCa));
  }

  const candidates = [...evaluated.values()]
    .map((e) => e.score)
    .sort((a, b) =>
      b.fitScore - a.fitScore
      || b.namedCount - a.namedCount
      || b.compliance - a.compliance
      || ArchitecturePatterns.indexOf(a.pattern) - ArchitecturePatterns.indexOf(b.pattern),
    );

  const mode: "auto" | "manual" = requested === "auto" ? "auto" : "manual";
  const chosenPattern: ArchitecturePattern = mode === "manual" ? requested as ArchitecturePattern : (candidates[0]?.pattern ?? "layered");
  const chosen = evaluated.get(chosenPattern)!;

  const confidence: ArchitectureConfidence =
    chosen.score.fitScore >= ProblemsMinFitScore && chosen.score.coverage >= ProblemsMinCoverage ? "high"
      : chosen.score.fitScore >= 45 && chosen.score.coverage >= 35 ? "medium"
        : "low";

  const classifiedModules = chosen.modules.filter((m) => m.role !== "unassigned").length;
  const report: ArchitectureReport = {
    pattern: chosenPattern,
    requested,
    mode,
    fitScore: chosen.score.fitScore,
    coverage: chosen.score.coverage,
    compliance: chosen.score.compliance,
    confidence,
    publishToProblems: shouldReportInProblems({ mode, fitScore: chosen.score.fitScore, coverage: chosen.score.coverage }),
    zones: chosen.zones,
    modules: chosen.modules,
    edges: chosen.edges,
    violations: chosen.violations,
    candidates,
    totalModules: chosen.modules.length,
    classifiedModules,
    totalEdges: chosen.edges.length,
  };

  return report;
}
