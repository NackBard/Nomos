// Tools and prompts of the Nomos MCP server. Every tool reads the snapshot afresh, so it shows the last analysis.
// Results are deterministic JSON or text; tools never change files.
import fs from "node:fs";
import path from "node:path";
import type { AgentKind } from "../core/agents";
import { DefaultMaxCharacters, buildRequest } from "../core/agents";
import { changes } from "../core/git";
import type { FunctionEntity, Scope, Snapshot, TypeEntity } from "../core/model";
import type { Locale } from "../core/prompts";
import { allFunctions, changedFunctions, lastLine, ordinal, performanceCandidates, timeEstimate } from "../core/select";
import { diffSnapshot } from "../core/snapshot";
import type { AnalysisRun as ScoreRun } from "../../score/core/model";
import { analyse as analyseScore, hubs as scoreHubs } from "../../score/core/score";

export interface ToolDefinition { name: string; description: string; inputSchema: Record<string, unknown> }
export interface PromptDefinition { name: string; description: string; arguments: { name: string; description: string; required?: boolean }[] }
export interface ResourceDefinition { uri: string; name: string; description: string; mimeType: string }

type Args = Record<string, unknown>;

const scopeProperty = { type: "string", enum: ["changes", "all"], description: "\"changes\": what differs from the base commit (git); \"all\": the whole analyzed root" };
const baseProperty = { type: "string", description: "Commit or branch to compare with; by default the merge base with the default branch" };
const fileProperty = { type: "string", description: "Path relative to the analyzed root, forward slashes" };
const limitProperty = { type: "integer", minimum: 1, description: "Largest number of items to return" };

export const tools: ToolDefinition[] = [
  {
    name: "nomos_overview",
    description: "Languages, sizes, health scores (statistics, not verdicts) and finding counts per rule of the last Nomos analysis.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "nomos_findings",
    description: "Heuristic findings of Nomos with confidence, message and explanation; filter by file, module, ruleId, category, level or confidence.",
    inputSchema: {
      type: "object",
      properties: {
        file: fileProperty,
        module: { type: "string", description: "Module id" },
        ruleId: { type: "string" },
        category: { type: "string", description: "Rule category (e.g. CleanCode, Design, Security)" },
        level: { type: "string", enum: ["error", "warning", "note"] },
        confidence: { type: "string", enum: ["high", "medium", "low"] },
        limit: limitProperty,
      },
      additionalProperties: false,
    },
  },
  {
    name: "nomos_functions",
    description: "Functions with their metrics (cyclomatic, maxNesting, lines, static time and memory estimates, and others), largest value of a metric first.",
    inputSchema: { type: "object", properties: { file: fileProperty, sortBy: { type: "string", description: "Metric to sort by, cyclomatic by default" }, limit: limitProperty }, additionalProperties: false },
  },
  {
    name: "nomos_types",
    description: "Types (classes, interfaces, structs, etc.) with their metrics (cbo, lcom4, dit, wmc, fields, methods) and hierarchy, largest value of sortBy first.",
    inputSchema: {
      type: "object",
      properties: {
        file: fileProperty,
        module: { type: "string", description: "Module id" },
        sortBy: { type: "string", description: "Metric to sort by, cbo by default" },
        limit: limitProperty,
      },
      additionalProperties: false,
    },
  },
  {
    name: "nomos_dependencies",
    description: "Incoming and outgoing dependencies of a module or type, plus transitive blast radius (all modules/types that directly or indirectly depend on the target).",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: "Module id or type id to inspect" },
        level: { type: "string", enum: ["module", "type"], description: "Graph granularity: module (default) or type" },
        includeExternal: { type: "boolean", description: "Include external dependencies (false by default)" },
        limit: limitProperty,
      },
      required: ["target"],
      additionalProperties: false,
    },
  },
  {
    name: "nomos_cycles",
    description: "Dependency cycles at module or type level, with participating nodes.",
    inputSchema: {
      type: "object",
      properties: {
        level: { type: "string", enum: ["module", "type"], description: "Filter by cycle level; both when absent" },
        language: { type: "string", description: "Filter by language; all when absent" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "nomos_diff",
    description: "Delta between the current and previous Nomos analysis: added and resolved findings, health and cycle changes.",
    inputSchema: {
      type: "object",
      properties: {
        language: { type: "string", description: "Filter by language; all when absent" },
        limit: limitProperty,
      },
      additionalProperties: false,
    },
  },
  {
    name: "nomos_paradigms",
    description: "Paradigms active in each module with the evidence found, and the rules skipped because their paradigm is absent.",
    inputSchema: { type: "object", properties: { module: { type: "string", description: "Module id; all modules when absent" } }, additionalProperties: false },
  },
  {
    name: "nomos_changes",
    description: "Files and line ranges changed against the base commit, and the analyzed functions they touch.",
    inputSchema: { type: "object", properties: { base: baseProperty }, additionalProperties: false },
  },
  {
    name: "nomos_hotspots",
    description: "Functions whose static estimates point at a cost: superlinear or exponential time, growing memory, allocation in loops. Estimates from code shape, not measurements.",
    inputSchema: { type: "object", properties: { scope: scopeProperty, base: baseProperty, limit: limitProperty }, additionalProperties: false },
  },
  {
    name: "nomos_score",
    description: "Architectural scores (stability, extensibility, conformance, maintainability, scalability), top score losses with module/component breakdown, and blast-radius hubs (spec/score.md; statistics, not verdicts).",
    inputSchema: {
      type: "object",
      properties: {
        language: { type: "string", description: "Filter by language; all when absent" },
        module: { type: "string", description: "Module id for detailed component breakdown; system summary when absent" },
        limit: limitProperty,
      },
      additionalProperties: false,
    },
  },
  {
    name: "nomos_source",
    description: "Lines of a source file under the analyzed root, numbered.",
    inputSchema: { type: "object", properties: { file: fileProperty, startLine: { type: "integer", minimum: 1 }, endLine: { type: "integer", minimum: 1 } }, required: ["file"], additionalProperties: false },
  },
];

const agentArguments = [
  { name: "scope", description: "\"changes\" (default for review) or \"all\" (default for performance)" },
  { name: "base", description: "Commit or branch to compare with; the merge base with the default branch by default" },
  { name: "question", description: "What else to look at or ask" },
];

export const prompts: PromptDefinition[] = [
  { name: "review", description: "Nomos Review: agreement of the code with its paradigms and with practices and approaches.", arguments: agentArguments },
  { name: "performance", description: "Nomos Performance: speed of functions and ways to optimize them.", arguments: agentArguments },
  { name: "architecture", description: "Nomos Architecture: dependency cycles, module stability, blast radius and decomposition.", arguments: agentArguments },
];

export const resources: ResourceDefinition[] = [
  { uri: "nomos://overview", name: "Nomos Overview", description: "Languages, sizes, cycles, health statistics and finding counts of the last analysis.", mimeType: "application/json" },
  { uri: "nomos://findings", name: "Nomos Findings", description: "Heuristic findings of the last analysis with confidence and explanations.", mimeType: "application/json" },
  { uri: "nomos://cycles", name: "Nomos Cycles", description: "Module and type dependency cycles of the last analysis.", mimeType: "application/json" },
  { uri: "nomos://diff", name: "Nomos Diff", description: "Delta between the current and previous Nomos analysis.", mimeType: "application/json" },
  { uri: "nomos://score", name: "Nomos Score", description: "Architectural scores, scalability, top score losses and blast-radius hubs.", mimeType: "application/json" },
];

export class ToolInputError extends Error {}

function text(value: Args, name: string): string | undefined {
  const v = value[name];
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string") throw new ToolInputError(`${name} must be a string`);
  return v;
}

function count(value: Args, name: string, fallback: number): number {
  const v = value[name] ?? fallback;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw new ToolInputError(`${name} must be a positive integer`);
  return v;
}

function scopeOf(value: Args, fallback: Scope): Scope {
  const v = text(value, "scope") ?? fallback;
  if (v !== "changes" && v !== "all") throw new ToolInputError("scope must be \"changes\" or \"all\"");
  return v;
}

const json = (value: unknown) => JSON.stringify(value, null, 2);

const round1 = (value: number | null | undefined): number | null => (typeof value === "number" && Number.isFinite(value) ? Math.round(value * 10) / 10 : null);

function toScoreRun(root: string, run: Snapshot["runs"][number]): ScoreRun {
  return {
    language: run.language,
    root,
    facts: {
      analyzer: run.facts.analyzer,
      files: run.facts.files,
      modules: run.facts.modules,
      types: run.facts.types,
      functions: run.facts.functions,
      dependencies: run.facts.dependencies ?? [],
      cycles: (run.facts.cycles ?? []).map((c) => ({ level: c.level === "module" ? "module" : "type", members: c.members ?? c.nodes ?? [] })),
      health: run.facts.health,
    },
    findings: run.findings.map((f) => ({
      ruleId: f.ruleId,
      category: f.category,
      severity: f.severity ?? (f.level === "error" ? "critical" : f.level === "warning" ? "major" : "minor"),
      confidence: f.confidence,
      message: f.message,
      file: f.file,
      startLine: f.startLine,
      endLine: f.endLine,
      module: f.module,
      entity: f.entity,
    })),
  };
}

function functionSummary(language: string, fn: FunctionEntity) {
  return { language, id: fn.id, name: fn.name, kind: fn.kind ?? "function", file: fn.location.file, startLine: fn.location.startLine, endLine: lastLine(fn.location, fn.metrics.lines), timeEstimate: timeEstimate(fn), metrics: fn.metrics };
}

function typeSummary(language: string, t: TypeEntity) {
  return {
    language,
    id: t.id,
    name: t.name,
    kind: t.kind ?? "type",
    module: t.module,
    ...(t.location ? { file: t.location.file, startLine: t.location.startLine } : {}),
    ...(t.extends?.length ? { extends: t.extends } : {}),
    ...(t.implements?.length ? { implements: t.implements } : {}),
    metrics: t.metrics,
  };
}

function flag(value: Args, name: string, fallback: boolean): boolean {
  const v = value[name];
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "boolean") throw new ToolInputError(`${name} must be a boolean`);
  return v;
}

/** Resolves a dependency endpoint (function, type or module id) to a module or type node id. */
function buildLevelEdges(snapshot: Snapshot, level: "module" | "type", includeExternal: boolean) {
  const edges: { language: string; from: string; to: string; kind: string; count: number; external: boolean }[] = [];
  for (const run of snapshot.runs) {
    const moduleIds = new Set(run.facts.modules.map((m) => m.id));
    const typeModule = new Map(run.facts.types.map((t) => [t.id, t.module]));
    const typeIds = new Set(run.facts.types.map((t) => t.id));
    const fnModule = new Map(run.facts.functions.map((f) => [f.id, f.module]));
    const fnType = new Map(run.facts.functions.filter((f) => f.type).map((f) => [f.id, f.type!]));
    const resolve = (id: string): string | undefined => {
      if (level === "module") return moduleIds.has(id) ? id : typeModule.get(id) ?? fnModule.get(id);
      return typeIds.has(id) ? id : fnType.get(id);
    };
    const folded = new Map<string, { language: string; from: string; to: string; kind: string; count: number; external: boolean }>();
    for (const d of run.facts.dependencies ?? []) {
      const ext = Boolean(d.external);
      if (ext && !includeExternal) continue;
      const from = resolve(d.from);
      const to = ext ? d.to : resolve(d.to);
      if (!from || !to || from === to) continue;
      const key = `${from}\0${to}\0${d.kind}\0${ext ? 1 : 0}`;
      const existing = folded.get(key);
      if (existing) existing.count += d.count ?? 1;
      else folded.set(key, { language: run.language, from, to, kind: d.kind, count: d.count ?? 1, external: ext });
    }
    edges.push(...folded.values());
  }
  return edges.sort((a, b) => ordinal(a.from, b.from) || ordinal(a.to, b.to) || ordinal(a.kind, b.kind));
}

function computeBlastRadius(edges: { from: string; to: string; external: boolean }[], target: string): string[] {
  const reverse = new Map<string, Set<string>>();
  for (const e of edges) {
    if (e.external) continue;
    let set = reverse.get(e.to);
    if (!set) reverse.set(e.to, (set = new Set()));
    set.add(e.from);
  }
  const visited = new Set<string>();
  const queue = [target];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const dep of reverse.get(cur) ?? []) {
      if (dep === target || visited.has(dep)) continue;
      visited.add(dep);
      queue.push(dep);
    }
  }
  return [...visited].sort(ordinal);
}

/** Runs a tool; a wrong argument throws ToolInputError, a missing snapshot SnapshotError, a git problem GitError. */
export function callTool(name: string, args: Args, snapshot: () => Snapshot): string {
  switch (name) {
    case "nomos_overview": {
      const s = snapshot();
      const diffs = new Map(diffSnapshot(s).map((d) => [d.language, d]));
      return json({
        root: path.basename(s.root),
        ...(s.analyzedAt ? { analyzedAt: s.analyzedAt } : {}),
        ...(s.stale !== undefined ? { stale: s.stale } : {}),
        note: "Statistics and heuristic observations, not verdicts.",
        languages: s.runs.map((run) => {
          const byRule: Record<string, number> = {};
          for (const f of run.findings) byRule[f.ruleId] = (byRule[f.ruleId] ?? 0) + 1;
          const d = diffs.get(run.language);
          return {
            language: run.language,
            files: run.facts.files.length,
            modules: run.facts.modules.length,
            types: run.facts.types.length,
            functions: run.facts.functions.length,
            cycles: run.facts.cycles?.length ?? 0,
            health: run.facts.health,
            findingsByRule: Object.fromEntries(Object.keys(byRule).sort(ordinal).map((k) => [k, byRule[k]])),
            ...(d ? { diff: { added: d.added.length, resolved: d.resolved.length } } : {}),
          };
        }),
      });
    }
    case "nomos_findings": {
      const file = text(args, "file");
      const module = text(args, "module");
      const ruleId = text(args, "ruleId");
      const category = text(args, "category");
      const level = text(args, "level");
      const confidence = text(args, "confidence");
      const limit = count(args, "limit", 200);
      const found = snapshot().runs.flatMap((run) => run.findings.map((f) => ({ language: run.language, ...f })))
        .filter((f) => (!file || f.file === file) && (!module || f.module === module) && (!ruleId || f.ruleId === ruleId)
          && (!category || f.category === category) && (!level || f.level === level) && (!confidence || f.confidence === confidence))
        .sort((a, b) => ordinal(a.file, b.file) || a.startLine - b.startLine || ordinal(a.ruleId, b.ruleId));
      return json({ total: found.length, findings: found.slice(0, limit) });
    }
    case "nomos_functions": {
      const file = text(args, "file");
      const sortBy = text(args, "sortBy") ?? "cyclomatic";
      const limit = count(args, "limit", 50);
      const found = allFunctions(snapshot()).filter((s) => !file || s.fn.location.file === file)
        .sort((a, b) => (b.fn.metrics[sortBy] ?? -Infinity) - (a.fn.metrics[sortBy] ?? -Infinity) || ordinal(a.fn.id, b.fn.id));
      return json({ total: found.length, sortBy, functions: found.slice(0, limit).map((s) => functionSummary(s.language, s.fn)) });
    }
    case "nomos_types": {
      const file = text(args, "file");
      const module = text(args, "module");
      const sortBy = text(args, "sortBy") ?? "cbo";
      const limit = count(args, "limit", 50);
      const found = snapshot().runs.flatMap((run) => run.facts.types.map((t) => ({ language: run.language, t })))
        .filter((x) => (!file || x.t.location?.file === file) && (!module || x.t.module === module))
        .sort((a, b) => (b.t.metrics[sortBy] ?? -Infinity) - (a.t.metrics[sortBy] ?? -Infinity) || ordinal(a.t.id, b.t.id));
      return json({ total: found.length, sortBy, types: found.slice(0, limit).map((x) => typeSummary(x.language, x.t)) });
    }
    case "nomos_dependencies": {
      const target = text(args, "target");
      if (!target) throw new ToolInputError("target is required");
      const levelRaw = text(args, "level") ?? "module";
      if (levelRaw !== "module" && levelRaw !== "type") throw new ToolInputError("level must be \"module\" or \"type\"");
      const includeExternal = flag(args, "includeExternal", false);
      const limit = count(args, "limit", 100);
      const edges = buildLevelEdges(snapshot(), levelRaw, includeExternal);
      const outgoing = edges.filter((e) => e.from === target);
      const incoming = edges.filter((e) => e.to === target);
      const blastRadius = computeBlastRadius(edges, target);
      return json({
        target,
        level: levelRaw,
        outgoingTotal: outgoing.length,
        incomingTotal: incoming.length,
        outgoing: outgoing.slice(0, limit),
        incoming: incoming.slice(0, limit),
        blastRadiusCount: blastRadius.length,
        blastRadius: blastRadius.slice(0, limit),
      });
    }
    case "nomos_cycles": {
      const level = text(args, "level");
      if (level && level !== "module" && level !== "type") throw new ToolInputError("level must be \"module\" or \"type\"");
      const language = text(args, "language");
      const cycles = snapshot().runs
        .filter((run) => !language || run.language === language)
        .flatMap((run) => (run.facts.cycles ?? [])
          .filter((c) => !level || c.level === level)
          .map((c) => {
            const nodes = c.members ?? c.nodes ?? [];
            return { language: run.language, level: c.level, size: nodes.length, nodes };
          }))
        .sort((a, b) => b.size - a.size || ordinal(a.language, b.language) || ordinal(a.nodes[0] ?? "", b.nodes[0] ?? ""));
      return json({ total: cycles.length, cycles });
    }
    case "nomos_diff": {
      const language = text(args, "language");
      const limit = count(args, "limit", 100);
      const s = snapshot();
      const diffs = diffSnapshot(s).filter((d) => !language || d.language === language);
      if (!diffs.length) {
        return json({ hasPrevious: false, note: "No previous analysis snapshot available to compare against.", languages: [] });
      }
      return json({
        hasPrevious: true,
        languages: diffs.map((d) => ({
          language: d.language,
          addedTotal: d.added.length,
          resolvedTotal: d.resolved.length,
          unchangedCount: d.unchangedCount,
          healthBefore: d.healthBefore,
          healthAfter: d.healthAfter,
          cyclesBefore: d.cyclesBefore,
          cyclesAfter: d.cyclesAfter,
          added: d.added.slice(0, limit),
          resolved: d.resolved.slice(0, limit),
        })),
      });
    }
    case "nomos_paradigms": {
      const module = text(args, "module");
      const s = snapshot();
      return json(s.runs.map((run) => ({
        language: run.language,
        modules: run.facts.modules.filter((m) => !module || m.id === module)
          .map((m) => ({ id: m.id, activeParadigms: m.activeParadigms ?? [], evidence: m.paradigmEvidence })),
        skippedRules: run.facts.skippedRules.filter((r) => !module || !r.module || r.module === module),
      })));
    }
    case "nomos_changes": {
      const s = snapshot();
      const found = changes(s.root, text(args, "base"));
      return json({
        base: found.baseDescription,
        files: found.files,
        functions: changedFunctions(s, found.files).map((sel) => functionSummary(sel.language, sel.fn)),
      });
    }
    case "nomos_hotspots": {
      const s = snapshot();
      const scope = scopeOf(args, "all");
      const limit = count(args, "limit", 20);
      const pool = scope === "changes" ? changedFunctions(s, changes(s.root, text(args, "base")).files) : allFunctions(s);
      const found = performanceCandidates(pool);
      return json({
        note: "Static estimates from the shape of the code (spec/metrics.md); nothing was run.",
        total: found.length,
        functions: found.slice(0, limit).map((sel) => ({ ...functionSummary(sel.language, sel.fn), findings: sel.findings.map((f) => `${f.ruleId}: ${f.message}`) })),
      });
    }
    case "nomos_score": {
      const language = text(args, "language");
      const moduleId = text(args, "module");
      const limit = count(args, "limit", 15);
      const s = snapshot();
      const languages = s.runs
        .filter((run) => !language || run.language === language)
        .map((run) => {
          const analysis = analyseScore(toScoreRun(s.root, run));
          const n = analysis.graph.ids.length;
          const hubList = scoreHubs(analysis).slice(0, limit).map((u) => ({
            id: analysis.graph.ids[u.index],
            name: analysis.graph.names[u.index] ?? analysis.graph.ids[u.index],
            module: analysis.graph.modules[u.index] ?? "",
            kind: analysis.graph.isType[u.index] ? "type" : "function",
            ...(analysis.graph.files[u.index] ? { file: analysis.graph.files[u.index], line: analysis.graph.lines[u.index] } : {}),
            blastRadius: u.blastRadius,
            share: n > 1 ? Math.round((u.blastRadius / (n - 1)) * 1000) / 1000 : 0,
            fanOut: u.fanOut,
            inCycle: u.inCycle,
          }));
          const losses = analysis.losses
            .filter((l) => !moduleId || l.module === moduleId)
            .slice(0, limit)
            .map((l) => ({ module: l.module, score: l.score, component: l.component, value: round1(l.value), lost: round1(l.lost), inputs: l.inputs }));
          const modules = moduleId
            ? analysis.modules.filter((m) => m.id === moduleId).map((m) => ({
              id: m.id, loc: m.loc, overall: round1(m.overall), zone: m.zone, inModuleCycle: m.inModuleCycle,
              ca: m.ca, ce: m.ce, instability: round1(m.instability), abstractness: round1(m.abstractness), distance: round1(m.distance),
              scores: m.scores.map((sc) => ({ key: sc.key, value: round1(sc.value), components: sc.components.map((c) => ({ key: c.key, value: round1(c.value), inputs: c.inputs })) })),
            }))
            : [...analysis.modules]
              .sort((a, b) => (a.overall ?? Infinity) - (b.overall ?? Infinity) || ordinal(a.id, b.id))
              .slice(0, limit)
              .map((m) => ({
                id: m.id, loc: m.loc, overall: round1(m.overall), zone: m.zone, inModuleCycle: m.inModuleCycle,
                scores: Object.fromEntries(m.scores.map((sc) => [sc.key, round1(sc.value)])),
              }));
          return {
            language: run.language,
            system: {
              overall: round1(analysis.system.overall),
              loc: analysis.system.loc,
              scores: Object.fromEntries(analysis.system.scores.map((sc) => [sc.key, round1(sc.value)])),
            },
            scalability: {
              value: round1(analysis.scalability.value),
              propagation: round1(analysis.scalability.propagation),
              core: round1(analysis.scalability.core),
              decomposability: round1(analysis.scalability.decomposability),
              propagationCost: analysis.scalability.propagationCost === null ? null : Math.round(analysis.scalability.propagationCost * 1000) / 1000,
              largestCycle: analysis.scalability.largestCycle,
              criticalShare: analysis.scalability.criticalShare === null ? null : Math.round(analysis.scalability.criticalShare * 1000) / 1000,
            },
            topLosses: losses,
            hubs: hubList,
            modules,
          };
        });
      return json({
        note: "Scores and decompositions from spec/score.md — statistics for navigation, not verdicts (D-021).",
        languages,
      });
    }
    case "nomos_source": {
      const file = text(args, "file");
      if (!file) throw new ToolInputError("file is required");
      const root = snapshot().root;
      const full = path.resolve(root, file);
      const outside = (from: string, to: string) => path.relative(from, to).startsWith("..") || path.isAbsolute(path.relative(from, to));
      if (outside(root, full)) throw new ToolInputError("file must be under the analyzed root");
      if (!fs.existsSync(full)) throw new ToolInputError(`no file ${file}`);
      // A link inside the root may point outside it (D-069).
      if (outside(fs.realpathSync(root), fs.realpathSync(full))) throw new ToolInputError("file must be under the analyzed root");
      const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
      const start = count(args, "startLine", 1);
      const end = Math.min(count(args, "endLine", lines.length), lines.length, start + 1999);
      return lines.slice(start - 1, end).map((line, i) => `${start + i}| ${line}`).join("\n");
    }
    default:
      throw new ToolInputError(`unknown tool ${name}`);
  }
}

/** Reads a Nomos MCP resource by URI. */
export function readResource(uri: string, snapshot: () => Snapshot): { uri: string; mimeType: string; text: string } {
  const map: Record<string, string> = {
    "nomos://overview": "nomos_overview",
    "nomos://findings": "nomos_findings",
    "nomos://cycles": "nomos_cycles",
    "nomos://diff": "nomos_diff",
    "nomos://score": "nomos_score",
  };
  const tool = map[uri];
  if (!tool) throw new ToolInputError(`unknown resource ${uri}`);
  return { uri, mimeType: "application/json", text: callTool(tool, {}, snapshot) };
}

/** The text of a prompt: the agent's instructions followed by its context, as one user message. */
export function getPrompt(name: string, args: Args, snapshot: () => Snapshot, locale: Locale): string {
  if (name !== "review" && name !== "performance" && name !== "architecture") throw new ToolInputError(`unknown prompt ${name}`);
  const kind: AgentKind = name;
  const request = buildRequest(kind, snapshot(), {
    scope: scopeOf(args, kind === "review" ? "changes" : "all"),
    base: text(args, "base"),
    question: text(args, "question"),
    maxCharacters: DefaultMaxCharacters,
    locale,
  });
  return `${request.system}\n\n---\n\n${request.user}`;
}
