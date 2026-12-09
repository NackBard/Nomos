// Visual architectural grouping for types inside a module (or between a pair of modules).
// Reads only facts — zero VS Code API and zero language-specific logic.
import { english } from "./l10n";
import type { Translate } from "./l10n";
import type { AnalysisRun, Entity, TypeEntity } from "./model";

export type TypeRole = "entrypoints" | "contracts" | "core" | "data" | "utilities" | "external";
export type TypeGroupBy = "role" | "file";

export interface TypeArchItem {
  id: string;
  name: string;
  language: string;
  module: string;
  kind: string;
  kindLabel: string;
  kindShort: string;
  role: TypeRole;
  isAbstract: boolean;
  isPeer: boolean;
  isFunction: boolean;
  inCycle: boolean;
  loc: number;
  inDegree: number;
  outDegree: number;
  file?: string;
  line?: number;
  metrics: { wmc?: number; cbo?: number; lcom4?: number; dit?: number };
}

export interface TypeArchZone {
  id: string;
  label?: string;
  order: number;
  colorRole: string;
  items: TypeArchItem[];
}

export interface TypeArchEdge {
  from: string;
  to: string;
  kinds: string[];
  primaryKind: string;
  weight: number;
  bidirectional: boolean;
  cycle: boolean;
  pair?: [string, string];
  via?: string[];
}

export interface TypeArchReport {
  module: string;
  moduleName: string;
  peer?: string;
  peerName?: string;
  groupBy: TypeGroupBy;
  zones: TypeArchZone[];
  items: TypeArchItem[];
  edges: TypeArchEdge[];
  cycleCount: number;
  totalTypes: number;
  totalEdges: number;
}

const ROLE_ORDER: Record<TypeRole, number> = {
  entrypoints: 0,
  contracts: 1,
  core: 2,
  data: 3,
  utilities: 4,
  external: 5,
};

const KIND_PRIORITY: Record<string, number> = {
  inheritance: 0,
  call: 1,
  "type-ref": 2,
  import: 3,
};

const CONTRACT_KINDS = new Set(["interface", "protocol", "trait", "delegate"]);
const DATA_KINDS = new Set(["enum", "record", "alias"]);

const ENTRYPOINT_TOKENS = new Set([
  "controller", "handler", "view", "panel", "command", "router", "endpoint",
  "provider", "manager", "app", "application", "server", "cli", "runner",
  "presenter", "viewmodel", "coordinator", "orchestrator", "usecase", "facade",
]);

const DATA_TOKENS = new Set([
  "dto", "model", "entity", "config", "configuration", "options", "option",
  "settings", "props", "state", "event", "error", "exception", "result",
  "report", "request", "response", "payload", "message", "record", "item",
  "entry", "row", "node", "edge", "info", "summary", "stats", "snapshot",
  "params", "args", "input", "output", "spec", "schema", "context", "metadata",
]);

const UTILITY_TOKENS = new Set(["util", "utils", "utility", "helper", "helpers", "common", "shared", "format", "formatter", "parser", "converter"]);

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function tokenize(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 0);
}

function kindShortOf(kind: string | undefined, isAbstract: boolean | undefined, isPeer: boolean, isFunction: boolean): string {
  if (isPeer) return "M";
  if (isFunction) return "ƒ";
  if (kind === "interface" || kind === "protocol" || kind === "trait") return "I";
  if (kind === "enum") return "E";
  if (kind === "struct") return "S";
  if (kind === "record") return "R";
  if (kind === "alias" || kind === "type") return "T";
  if (kind === "delegate") return "D";
  if (isAbstract) return "A";
  return "C";
}

function typeKindLabel(type: Entity, t: Translate): string {
  const kind = type.kind ?? "type";
  if (type.isAbstract && !CONTRACT_KINDS.has(kind)) {
    const abstract: Record<string, string> = { class: t("abstract class"), record: t("abstract record"), struct: t("abstract struct") };
    return abstract[kind] ?? t("abstract {0}", kind);
  }
  const names: Record<string, string> = {
    class: t("class"), struct: t("struct"), record: t("record"), enum: t("enum"), interface: t("interface"),
    protocol: t("protocol"), trait: t("trait"), type: t("type"), alias: t("alias"), delegate: t("delegate"),
  };
  return names[kind] ?? kind;
}

function classifyTypeRole(
  type: TypeEntity,
  methodCount: number,
  inDegree: number,
  outDegree: number,
): TypeRole {
  const kind = type.kind ?? "class";
  if (CONTRACT_KINDS.has(kind) || type.isAbstract) return "contracts";
  if (DATA_KINDS.has(kind)) return "data";

  const tokens = tokenize(type.name);
  const last = tokens[tokens.length - 1] ?? "";
  if (ENTRYPOINT_TOKENS.has(last)) return "entrypoints";
  if (UTILITY_TOKENS.has(last)) return "utilities";
  if (DATA_TOKENS.has(last) && methodCount <= 2) return "data";

  // Structural classification from topology & behavior (language-agnostic).
  if (inDegree === 0 && outDegree > 0) return "entrypoints";
  if (methodCount === 0 && outDegree === 0) return "data";
  if (methodCount === 0 && (type.members?.length ?? 0) > 0) return "data";
  return "core";
}

function primaryKindOf(kinds: Iterable<string>): string {
  let best = "";
  let bestRank = Number.POSITIVE_INFINITY;
  for (const k of kinds) {
    const r = KIND_PRIORITY[k] ?? 99;
    if (r < bestRank || (r === bestRank && compare(k, best) < 0)) {
      best = k;
      bestRank = r;
    }
  }
  return best || "type-ref";
}

/**
 * Builds the architectural zone view for types of one module (or a pair of modules).
 * Guarantees at most one edge per unordered pair of items (zero multi-edges).
 */
export function buildTypeArchitecture(
  runs: AnalysisRun[],
  moduleId: string,
  peerId?: string,
  groupBy: TypeGroupBy = "role",
  translate: Translate = english,
): TypeArchReport | undefined {
  const run = runs.find((r) => r.facts.modules.some((m) => m.id === moduleId));
  if (!run || (peerId && !run.facts.modules.some((m) => m.id === peerId))) return undefined;

  const { language, facts } = run;
  const modMeta = facts.modules.find((m) => m.id === moduleId)!;
  const peerMeta = peerId ? facts.modules.find((m) => m.id === peerId) : undefined;

  const typeCycles = (facts.cycles ?? []).filter((c) => c.level === "type").map((c) => new Set(c.members));
  const moduleCycles = (facts.cycles ?? []).filter((c) => c.level === "module").map((c) => new Set(c.members));
  const inTypeCycle = (id: string) => typeCycles.some((c) => c.has(id));
  const typesInSameCycle = (a: string, b: string) => typeCycles.some((c) => c.has(a) && c.has(b));
  const modulesInSameCycle = (a: string, b: string) => moduleCycles.some((c) => c.has(a) && c.has(b));

  // Count non-accessor, non-lambda methods per type.
  const methodsPerType = new Map<string, number>();
  const unitOf = new Map<string, string>();
  const unitModule = new Map<string, string>();
  const typeById = new Map<string, TypeEntity>();
  const freeFuncById = new Map<string, Entity>();

  for (const t of facts.types) {
    unitOf.set(t.id, t.id);
    unitModule.set(t.id, t.module);
    typeById.set(t.id, t);
  }
  for (const f of facts.functions) {
    if (f.type) {
      unitOf.set(f.id, f.type);
      if (f.kind !== "accessor" && f.kind !== "lambda") {
        methodsPerType.set(f.type, (methodsPerType.get(f.type) ?? 0) + 1);
      }
      continue;
    }
    unitOf.set(f.id, f.id);
    unitModule.set(f.id, f.module);
    freeFuncById.set(f.id, f);
  }

  const names = new Map<string, string>([
    ...facts.types.map((t): [string, string] => [t.id, t.name]),
    ...facts.functions.map((f): [string, string] => [f.id, f.name]),
  ]);
  const nameOf = (id: string) => names.get(id) ?? id;

  // Directed raw links collected first so we can compute degrees and merge multi-edges cleanly.
  const shownIds = new Set<string>(peerId ? [] : facts.types.filter((t) => t.module === moduleId).map((t) => t.id));
  const peerModules = new Set<string>();

  interface PairAgg {
    from: string;
    to: string;
    forward: boolean;
    backward: boolean;
    kinds: Set<string>;
    weight: number;
    cycle: boolean;
    pair?: [string, string];
    via: Set<string>;
  }
  const pairEdges = new Map<string, PairAgg>();
  const inDeg = new Map<string, number>();
  const outDeg = new Map<string, number>();
  const directedSeen = new Set<string>();

  const recordEdge = (
    from: string,
    to: string,
    kind: string,
    count: number | undefined,
    cycle: boolean,
    pair?: [string, string],
    via?: string,
  ): void => {
    const dirKey = `${from}\u0000${to}`;
    if (!directedSeen.has(dirKey)) {
      directedSeen.add(dirKey);
      outDeg.set(from, (outDeg.get(from) ?? 0) + 1);
      inDeg.set(to, (inDeg.get(to) ?? 0) + 1);
    }
    const ordered = from < to;
    const key = ordered ? `${from}\u0000${to}` : `${to}\u0000${from}`;
    let agg = pairEdges.get(key);
    if (!agg) {
      agg = {
        from,
        to,
        forward: true,
        backward: false,
        kinds: new Set<string>(),
        weight: 0,
        cycle: false,
        pair,
        via: new Set<string>(),
      };
      pairEdges.set(key, agg);
    } else {
      if (agg.from === from) agg.forward = true;
      else agg.backward = true;
      if (!agg.pair && pair) agg.pair = pair;
    }
    agg.kinds.add(kind);
    agg.weight += count ?? 1;
    agg.cycle ||= cycle;
    if (via) agg.via.add(via);
  };

  for (const dep of facts.dependencies) {
    if (dep.external) continue;
    const from = unitOf.get(dep.from);
    const to = unitOf.get(dep.to);
    if (!from || !to || from === to) continue;
    const a = unitModule.get(from);
    const b = unitModule.get(to);
    if (!a || !b) continue;
    if (peerId) {
      if ((a !== moduleId || b !== peerId) && (a !== peerId || b !== moduleId)) continue;
      recordEdge(from, to, dep.kind, dep.count, typesInSameCycle(from, to));
      shownIds.add(from).add(to);
    } else if (a === moduleId && b === moduleId) {
      recordEdge(from, to, dep.kind, dep.count, typesInSameCycle(from, to));
      shownIds.add(from).add(to);
    } else if (a === moduleId) {
      recordEdge(from, b, dep.kind, dep.count, modulesInSameCycle(a, b), [moduleId, b], nameOf(to));
      shownIds.add(from);
      peerModules.add(b);
    } else if (b === moduleId) {
      recordEdge(a, to, dep.kind, dep.count, modulesInSameCycle(a, b), [moduleId, a], nameOf(from));
      shownIds.add(to);
      peerModules.add(a);
    }
  }

  // Also include free functions of this module even if unlinked only when module has no types at all.
  if (!peerId && shownIds.size === 0) {
    for (const f of freeFuncById.values()) {
      if (f.module === moduleId) shownIds.add(f.id);
    }
  }

  const items: TypeArchItem[] = [];
  for (const id of [...shownIds].sort(compare)) {
    const t = typeById.get(id);
    if (t) {
      const m = t.metrics;
      const inD = inDeg.get(id) ?? 0;
      const outD = outDeg.get(id) ?? 0;
      const role = classifyTypeRole(t, methodsPerType.get(id) ?? 0, inD, outD);
      items.push({
        id: t.id,
        name: t.name,
        language,
        module: t.module,
        kind: t.kind ?? "class",
        kindLabel: typeKindLabel(t, translate),
        kindShort: kindShortOf(t.kind, t.isAbstract, false, false),
        role,
        isAbstract: t.isAbstract === true,
        isPeer: false,
        isFunction: false,
        inCycle: inTypeCycle(t.id),
        loc: typeof m.lines === "number" ? m.lines : 1,
        inDegree: inD,
        outDegree: outD,
        file: t.location?.file,
        line: t.location?.startLine,
        metrics: {
          ...(typeof m.wmc === "number" ? { wmc: m.wmc } : {}),
          ...(typeof m.cbo === "number" ? { cbo: m.cbo } : {}),
          ...(typeof m.lcom4 === "number" ? { lcom4: m.lcom4 } : {}),
          ...(typeof m.dit === "number" ? { dit: m.dit } : {}),
        },
      });
      continue;
    }
    const f = freeFuncById.get(id);
    if (f) {
      items.push({
        id: f.id,
        name: f.name,
        language,
        module: f.module,
        kind: "function",
        kindLabel: translate("function"),
        kindShort: kindShortOf(undefined, false, false, true),
        role: "utilities",
        isAbstract: false,
        isPeer: false,
        isFunction: true,
        inCycle: false,
        loc: typeof f.metrics.lines === "number" ? f.metrics.lines : 1,
        inDegree: inDeg.get(id) ?? 0,
        outDegree: outDeg.get(id) ?? 0,
        file: f.location?.file,
        line: f.location?.startLine,
        metrics: {},
      });
    }
  }

  for (const m of facts.modules) {
    if (!peerModules.has(m.id)) continue;
    items.push({
      id: m.id,
      name: m.name,
      language,
      module: m.id,
      kind: "module",
      kindLabel: translate("module"),
      kindShort: kindShortOf(undefined, false, true, false),
      role: "external",
      isAbstract: false,
      isPeer: true,
      isFunction: false,
      inCycle: modulesInSameCycle(moduleId, m.id),
      loc: m.loc,
      inDegree: inDeg.get(m.id) ?? 0,
      outDegree: outDeg.get(m.id) ?? 0,
      metrics: {},
    });
  }

  const edges: TypeArchEdge[] = [...pairEdges.values()]
    .map((agg): TypeArchEdge => {
      const kinds = [...agg.kinds].sort(compare);
      const via = agg.via.size > 0 ? [...agg.via].sort(compare) : undefined;
      return {
        from: agg.from,
        to: agg.to,
        kinds,
        primaryKind: primaryKindOf(kinds),
        weight: agg.weight,
        bidirectional: agg.forward && agg.backward,
        cycle: agg.cycle,
        ...(agg.pair ? { pair: agg.pair } : {}),
        ...(via ? { via } : {}),
      };
    })
    .sort((a, b) => compare(a.from, b.from) || compare(a.to, b.to));

  const zones: TypeArchZone[] = [];
  if (peerId && peerMeta) {
    const leftItems = items.filter((i) => i.module === moduleId).sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id));
    const rightItems = items.filter((i) => i.module === peerId).sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id));
    if (leftItems.length) zones.push({ id: `mod:${moduleId}`, label: modMeta.name, order: 0, colorRole: "entrypoints", items: leftItems });
    if (rightItems.length) zones.push({ id: `mod:${peerId}`, label: peerMeta.name, order: 1, colorRole: "contracts", items: rightItems });
  } else if (groupBy === "file") {
    const byFile = new Map<string, TypeArchItem[]>();
    const peers: TypeArchItem[] = [];
    for (const item of items) {
      if (item.isPeer) {
        peers.push(item);
        continue;
      }
      const key = item.file || "";
      let list = byFile.get(key);
      if (!list) byFile.set(key, (list = []));
      list.push(item);
    }
    const paletteRoles = ["entrypoints", "contracts", "core", "data", "utilities"];
    const sortedFiles = [...byFile.keys()].sort(compare);
    sortedFiles.forEach((filePath, idx) => {
      const list = byFile.get(filePath)!.sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id));
      const short = filePath ? filePath.split("/").slice(-2).join("/") : modMeta.name;
      zones.push({
        id: `file:${filePath || "root"}`,
        label: short,
        order: idx,
        colorRole: paletteRoles[idx % paletteRoles.length],
        items: list,
      });
    });
    if (peers.length) {
      peers.sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id));
      zones.push({ id: "external", order: sortedFiles.length, colorRole: "external", items: peers });
    }
  } else {
    const byRole = new Map<TypeRole, TypeArchItem[]>();
    for (const item of items) {
      let list = byRole.get(item.role);
      if (!list) byRole.set(item.role, (list = []));
      list.push(item);
    }
    const roles: TypeRole[] = ["entrypoints", "contracts", "core", "data", "utilities", "external"];
    for (const role of roles) {
      const list = byRole.get(role);
      if (!list || list.length === 0) continue;
      list.sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id));
      zones.push({ id: role, order: ROLE_ORDER[role], colorRole: role, items: list });
    }
  }

  return {
    module: moduleId,
    moduleName: modMeta.name,
    ...(peerId && peerMeta ? { peer: peerId, peerName: peerMeta.name } : {}),
    groupBy: peerId ? "role" : groupBy,
    zones,
    items,
    edges,
    cycleCount: edges.filter((e) => e.cycle).length,
    totalTypes: items.filter((i) => !i.isPeer).length,
    totalEdges: edges.length,
  };
}
