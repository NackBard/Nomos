import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import type { Config, SpecRule } from "./config.ts";
import { ordinal, specRules } from "./config.ts";
import { Coverage } from "./coverage.ts";
import { selfCalls, timeEstimates } from "./estimate.ts";
import type { Edge } from "./graph.ts";
import { buildGraphs, buildGraphsFromSummary, collectEdges, components } from "./graph.ts";
import {
  allocationDepth, atfd, cyclomatic, dit, halsteadVolume, hofOrder, isInstanceMethod, lambdaNesting, lcom4, lineSpan, maintainabilityIndex,
  maxNesting, memberUse, mostUsedForeign, parameterCount, round, spaceDegree, tcc, testedTypes, wmc,
} from "./metrics.ts";
import type { Evidence } from "./paradigms.ts";
import { activeParadigms, collectEvidence, pureFunctions } from "./paradigms.ts";
import type { Module, Place, Project } from "./project.ts";
import { extensions } from "./project.ts";
import type { Finding } from "./rules.ts";
import { Run, detectors, fingerprint, globalRules, normalizeFileTokens, sortFindings, supported } from "./rules.ts";
import { members, parameters, returnTypeName, satisfies } from "./structure.ts";
import type { SerializedDirectives } from "./suppress.ts";
import { Directives } from "./suppress.ts";

/** Protocol identity. */
export const analyzerName = "nomos-typescript";
export const analyzerVersion = "0.1.0";
const factsVersion = "1.3.0";
const manifestVersion = "1.3.0";

const languageNames: Record<string, string> = { typescript: "TypeScript", javascript: "JavaScript" };

/** The manifest of one language: the analyzer is one program with two registry entries (D-055, D-071). */
export function manifest(language: string): unknown {
  const byId = new Map(specRules().map((r) => [r.id, r]));
  return {
    name: analyzerName,
    language,
    version: analyzerVersion,
    schemaVersion: manifestVersion,
    paradigms: ["concurrency", "functional", "oop", "structural"],
    files: extensions[language].map((e) => `**/*${e}`),
    capabilities: { semantic: true, supportedRules: supported, partialAnalysis: false, sarif: true, incremental: true },
    rules: supported.map((id) => {
      const rule = byId.get(id)!;
      return { id, category: rule.category, paradigms: [...rule.paradigms].sort(ordinal), title: rule.title };
    }),
  };
}

interface Skipped { ruleId: string; module?: string; reason: string; message: string }

function notApplicable(paradigm: string): string {
  switch (paradigm) {
    case "oop": return "OOP rule not applicable: module has no classes";
    case "functional": return "Functional rule not applicable: module shows no functional style";
    case "structural": return "Structural rule not applicable: module has no free functions or branching";
    case "concurrency": return "Concurrency rule not applicable: module shows no concurrency primitives";
  }
  return `Rule for paradigm '${paradigm}' not applicable: no evidence of it in the module`;
}

function level(severity: string): string {
  return severity === "critical" ? "error" : severity === "info" ? "note" : "warning";
}

function score(config: Config, loc: number, findings: Finding[], categories: string[]) {
  const { scoring } = config;
  const weight = (category: string) => scoring.categoryWeights[category] ?? 1;
  const totalWeight = categories.reduce((sum, c) => sum + weight(c), 0);
  const kloc = Math.max(loc / 1000, scoring.minKloc);
  let total = 0;
  const list = categories.map((category) => {
    let penalty = 0;
    let own = 0;
    for (const f of findings) {
      if (f.category !== category) continue;
      own++;
      penalty += (scoring.severityPenalties[f.severity] ?? 0) * (scoring.confidenceFactors[f.confidence] ?? 0);
    }
    const value = 100 * Math.exp(-penalty / kloc / scoring.decayPerKloc);
    const share = totalWeight > 0 ? weight(category) / totalWeight : 0;
    total += value * share;
    return { category, score: round(value, 1), weight: round(share, 3), penalty: round(penalty, 2), findingCount: own };
  });
  return { score: total, categories: list, explanation: [`Weighted mean over ${categories.length} categories, normalized by ${kloc.toFixed(3)} KLOC.`] };
}

export interface Result { facts: string; partial: boolean }

export interface Options { root: string; sarif?: string; selected?: Set<string>; config: Config }

/** Self-contained serializable summary of one module (file), reused across incremental runs (D-071). */
export interface CachedModule {
  path: string;
  id: string;
  name: string;
  lines: number;
  loc: number;
  broken: boolean;
  directives: SerializedDirectives;
  normalizedTokens: { text: string; line: number }[];
  hasInterface: boolean;
  interfaceHash: string;
  hasClassWithoutTypeParams: boolean;
  hasGlobalAugmentation: boolean;
  /** Type unit ids and metadata needed for global graph & global rules. */
  typeMeta: { id: string; name: string; isAbstract: boolean; place: Place }[];
  /** Free function unit ids and metadata needed for global graph & global rules. */
  freeFnMeta: { id: string; place: Place }[];
  types: Record<string, unknown>[];
  functions: Record<string, unknown>[];
  edges: Edge[];
  evidence: Evidence[];
  activeParadigms: string[];
  localFindings: Finding[];
}

function moduleInterfaceInfo(m: Module): { hasInterface: boolean; interfaceHash: string } {
  const ifaces = m.types.filter((t) => t.kind === "interface" && t.typeParameters.length === 0 && t.members.length + t.methods.length > 0);
  if (ifaces.length === 0) return { hasInterface: false, interfaceHash: "" };
  const hash = createHash("sha256");
  for (const t of ifaces) {
    hash.update(t.id);
    hash.update("\0");
    for (const part of t.parts) {
      hash.update(part.getText(m.file.sf));
      hash.update("\0");
    }
  }
  return { hasInterface: true, interfaceHash: hash.digest("hex") };
}

function hasGlobalAugmentation(sf: ts.SourceFile): boolean {
  for (const st of sf.statements) {
    if (ts.isModuleDeclaration(st)) {
      if ((st.flags & ts.NodeFlags.GlobalAugmentation) !== 0 || ts.isStringLiteral(st.name) || (ts.isIdentifier(st.name) && st.name.text === "global")) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Extracts per-module facts, edges, paradigm evidence and local (non-global) findings for the modules in `p`
 * (or only those in `onlyModuleIds` when running incrementally).
 */
export function extractCachedModules(p: Project, options: Options, onlyModuleIds?: ReadonlySet<string>): CachedModule[] {
  const { config } = options;
  const edges = collectEdges(p);
  const graphs = buildGraphs(p, edges);
  const estimates = timeEstimates(p);
  const run = new Run(p, config, edges, graphs, estimates, onlyModuleIds);
  const pure = pureFunctions(p);
  const enabled = config.enabledParadigms();

  const evidence = new Map<string, Evidence[]>();
  const shown = new Map<string, string[]>();
  for (const m of p.modules) {
    if (onlyModuleIds && !onlyModuleIds.has(m.id)) continue;
    const ev = collectEvidence(p, m, pure);
    const active = activeParadigms(ev);
    evidence.set(m.id, ev);
    shown.set(m.id, active);
    run.active.set(m.id, new Set(active.filter((x) => enabled.has(x))));
  }

  const rules = specRules();
  const supportedSet = new Set(supported);
  const outside = config.outsidePractices();
  for (const rule of rules) {
    if (!supportedSet.has(rule.id) || globalRules.has(rule.id)) continue;
    const explicit = config.rules[rule.id]?.enabled;
    const byConfig = explicit === false || (options.selected !== undefined && !options.selected.has(rule.id));
    const practiceMessage = explicit === undefined ? outside?.get(rule.id) : undefined;
    const anyEnabled = rule.paradigms.length === 0 || rule.paradigms.some((x) => enabled.has(x));
    if (byConfig || practiceMessage || !anyEnabled) continue;
    run.rule = rule;
    run.ran.set(rule.id, rule);
    detectors[rule.id](run);
  }

  const edgesByModule = new Map<string, Edge[]>();
  for (const e of edges) {
    const modId = e.kind === "import" ? e.from : graphs.moduleOf.get(e.from)?.id;
    if (!modId) continue;
    if (onlyModuleIds && !onlyModuleIds.has(modId)) continue;
    const list = edgesByModule.get(modId);
    if (list) list.push(e);
    else edgesByModule.set(modId, [e]);
  }

  const findingsByFile = new Map<string, Finding[]>();
  for (const f of run.findings) {
    const list = findingsByFile.get(f.place.file);
    if (list) list.push(f);
    else findingsByFile.set(f.place.file, [f]);
  }

  const allTypes = p.allTypes();
  const result: CachedModule[] = [];
  for (const m of p.modules) {
    if (onlyModuleIds && !onlyModuleIds.has(m.id)) continue;
    const ifaceInfo = moduleInterfaceInfo(m);
    const types = m.types.map((t) => {
      const metrics: Record<string, number | null> = {
        lines: lineSpan(t.place),
        memberCount: t.members.length + t.methods.filter((x) => x.kind !== "accessor").length,
        methodCount: t.methods.filter((x) => x.kind === "method" || x.kind === "constructor").length,
        blastRadius: 0,
      };
      if (t.kind === "class") {
        metrics.dit = dit(p, t);
        metrics.cbo = run.cbo(t);
        metrics.lcom4 = lcom4(p, t);
        metrics.wmc = wmc(t);
        metrics.atfd = atfd(p, t);
        metrics.tcc = tcc(p, t);
      }
      const entry: Record<string, unknown> = { id: t.id, name: t.name, module: t.module.id, kind: t.kind, isAbstract: t.isAbstract, location: t.place };
      if (t.typeParameters.length > 0) entry.typeParameters = t.typeParameters;
      const own = members(p, t);
      if (own) entry.members = own;
      const implicit = satisfies(p, t, allTypes);
      if (implicit) entry.satisfies = implicit;
      entry.metrics = metrics;
      return entry;
    });

    const modFunctions = [...m.functions, ...m.types.flatMap((t) => t.methods)];
    const functions = modFunctions.map((f) => {
      const metrics: Record<string, number | null> = {
        cyclomatic: cyclomatic(f), maxNesting: maxNesting(f), parameterCount: parameterCount(f), lines: lineSpan(f.place),
        hofOrder: hofOrder(f), lambdaNesting: lambdaNesting(f), typeTests: testedTypes(p, f).length, blastRadius: 0,
        timeDegree: null, timeLogFactor: null, timeExponential: null, spaceDegree: null, allocationDepth: null, foreignMembers: null, ownMembers: null,
        halsteadVolume: null, maintainabilityIndex: null,
      };
      const volume = halsteadVolume(f);
      if (volume !== null) {
        metrics.halsteadVolume = round(volume, 4);
        metrics.maintainabilityIndex = round(maintainabilityIndex(f)!, 4);
      }
      const growth = estimates.get(f.id);
      if (growth) {
        metrics.timeExponential = growth.exponential ? 1 : 0;
        if (!growth.exponential) {
          metrics.timeDegree = growth.degree;
          metrics.timeLogFactor = growth.log;
        }
        metrics.spaceDegree = spaceDegree(f, selfCalls(p, f).length);
        metrics.allocationDepth = allocationDepth(f);
      }
      if (isInstanceMethod(f)) {
        metrics.foreignMembers = mostUsedForeign(p, f).members.length;
        metrics.ownMembers = memberUse(p, f).own.size;
      }
      const entry: Record<string, unknown> = { id: f.id, name: f.name, module: f.module.id };
      if (f.owner) entry.type = f.owner.id;
      entry.kind = f.kind;
      entry.visibility = f.visibility;
      entry.location = f.place;
      entry.parameters = parameters(f);
      const ret = returnTypeName(f);
      if (ret) entry.returnTypeName = ret;
      if (f.isStatic) entry.isStatic = true;
      if (f.isAbstract) entry.isAbstract = true;
      entry.metrics = metrics;
      return entry;
    });

    result.push({
      path: m.file.path,
      id: m.id,
      name: m.name,
      lines: m.file.lines,
      loc: m.file.loc,
      broken: m.file.broken,
      directives: m.file.directives.toJSON(),
      normalizedTokens: normalizeFileTokens(m.file),
      hasInterface: ifaceInfo.hasInterface,
      interfaceHash: ifaceInfo.interfaceHash,
      hasClassWithoutTypeParams: m.types.some((t) => t.kind === "class" && t.typeParameters.length === 0),
      hasGlobalAugmentation: hasGlobalAugmentation(m.file.sf),
      typeMeta: m.types.map((t) => ({ id: t.id, name: t.name, isAbstract: t.isAbstract, place: t.place })),
      freeFnMeta: m.functions.map((f) => ({ id: f.id, place: f.place })),
      types,
      functions,
      edges: edgesByModule.get(m.id) ?? [],
      evidence: evidence.get(m.id)!,
      activeParadigms: shown.get(m.id)!,
      localFindings: findingsByFile.get(m.file.path) ?? [],
    });
  }
  return result;
}

/**
 * Assembles the final deterministic facts and SARIF from a complete ordered list of `CachedModule`s.
 * Shared by both clean and incremental runs so their outputs are structurally guaranteed byte-identical (D-071).
 */
export function assembleResult(
  language: string,
  orderedModules: CachedModule[],
  configNotes: { level: string; message: string; file?: string; code?: string }[],
  options: Options,
): Result {
  const { config } = options;
  const enabled = config.enabledParadigms();
  let coverage: Coverage | undefined;
  const report = config.rules.MNT004?.threshold?.report;
  if (typeof report === "string" && report !== "") {
    try {
      coverage = Coverage.load(path.join(options.root, report));
    } catch {
      coverage = undefined;
    }
  }

  const allEdges = orderedModules.flatMap((m) => m.edges);
  // Build a lightweight project view so the global detectors in rules.ts run unmodified.
  const synthModules: any[] = [];
  const synthFiles: any[] = [];
  const synthTypes = new Map<string, any>();
  const synthFunctions = new Map<string, any>();
  const directivesByFile = new Map<string, Directives>();
  const moduleIdByFile = new Map<string, string>();
  for (const m of orderedModules) {
    const fileObj = { path: m.path, lines: m.lines, loc: m.loc, normalizedTokens: m.normalizedTokens };
    const modObj: any = { id: m.id, name: m.name, file: fileObj, types: [], functions: [] };
    for (const tm of m.typeMeta) {
      const tObj = { id: tm.id, name: tm.name, isAbstract: tm.isAbstract, place: tm.place, module: modObj };
      modObj.types.push(tObj);
      synthTypes.set(tm.id, tObj);
    }
    for (const fm of m.freeFnMeta) {
      const fObj = { id: fm.id, place: fm.place, module: modObj };
      modObj.functions.push(fObj);
      synthFunctions.set(fm.id, fObj);
    }
    synthModules.push(modObj);
    synthFiles.push(fileObj);
    directivesByFile.set(m.path, Directives.fromJSON(m.directives));
    moduleIdByFile.set(m.path, m.id);
  }
  const synthProject = {
    language,
    modules: synthModules,
    files: synthFiles,
    types: synthTypes,
    functions: synthFunctions,
    allTypes: () => [...synthTypes.values()].sort((a, b) => ordinal(a.id, b.id)),
  } as unknown as Project;

  const graphs = buildGraphsFromSummary(
    synthModules.map((m) => ({
      id: m.id,
      ref: m,
      unitIds: [...m.types.map((t: any) => t.id), ...m.functions.map((f: any) => f.id)],
    })),
    allEdges,
  );

  const run = new Run(synthProject, config, allEdges, graphs, new Map());
  run.coverage = coverage;
  for (const m of orderedModules) {
    run.active.set(m.id, new Set(m.activeParadigms.filter((x) => enabled.has(x))));
    for (const f of m.localFindings) run.findings.push({ ...f });
  }

  const rules = specRules();
  const supportedSet = new Set(supported);
  const outside = config.outsidePractices();
  const skips: Skipped[] = [];
  const categories = new Set<string>();
  const inputs: Record<string, boolean> = { "layer-config": config.layers.length > 0, "coverage-report": !!run.coverage };
  const languageName = languageNames[language];
  for (const rule of rules) {
    if (!supportedSet.has(rule.id)) {
      if (!rule.id.includes(".")) {
        skips.push({ ruleId: rule.id, reason: "not-supported", message: rule.id === "STR001" ? `${languageName} has no goto` : `Rule is not implemented for ${languageName}` });
      }
      continue;
    }
    const explicit = config.rules[rule.id]?.enabled;
    const byConfig = explicit === false || (options.selected !== undefined && !options.selected.has(rule.id));
    const practiceMessage = explicit === undefined ? outside?.get(rule.id) : undefined;
    const anyEnabled = rule.paradigms.length === 0 || rule.paradigms.some((x) => enabled.has(x));
    if (!anyEnabled) {
      skips.push({ ruleId: rule.id, reason: "disabled-by-config", message: `Rule needs paradigm ${[...rule.paradigms].sort(ordinal).join(" or ")}, which is off for this language; 'paradigms' in nomos.json selects them` });
    } else if (byConfig) {
      skips.push({ ruleId: rule.id, reason: "disabled-by-config", message: "Rule is off by nomos.json or by --rules" });
    } else if (practiceMessage) {
      skips.push({ ruleId: rule.id, reason: "disabled-by-config", message: practiceMessage });
    }
    if (byConfig || practiceMessage || !anyEnabled) continue;
    run.rule = rule;
    run.ran.set(rule.id, rule);
    categories.add(rule.category);
    if (globalRules.has(rule.id)) detectors[rule.id](run);
    for (const input of rule.requires ?? []) {
      if (!inputs[input]) skips.push({ ruleId: rule.id, reason: "missing-input", message: `Rule not applied: no ${input} in the configuration` });
    }
  }
  for (const rule of rules) {
    if (!supportedSet.has(rule.id) || rule.paradigms.length === 0) continue;
    const ran = run.ran.has(rule.id);
    for (const m of orderedModules) {
      const own = m.activeParadigms;
      const applies = rule.paradigms.some((x) => own.includes(x));
      const isActive = rule.paradigms.some((x) => own.includes(x) && enabled.has(x));
      if (!applies) skips.push({ ruleId: rule.id, module: m.id, reason: "paradigm-not-detected", message: notApplicable(rule.paradigms[0]) });
      else if (ran && !isActive) skips.push({ ruleId: rule.id, module: m.id, reason: "disabled-by-config", message: "Rule not applied: every paradigm the module shows for it is off for this language" });
    }
  }
  skips.sort((a, b) => ordinal(a.ruleId, b.ruleId) || ordinal(a.module ?? "", b.module ?? "") || ordinal(a.reason, b.reason));

  const sorted = sortFindings(run.findings);
  const findings = sorted.filter((f) => !directivesByFile.get(f.place.file)?.covers(f.rule, f.place.startLine));
  const suppressed = sorted.length - findings.length;
  for (const f of findings) if (!f.module && moduleIdByFile.has(f.place.file)) f.module = moduleIdByFile.get(f.place.file)!;
  const categoryList = [...categories].sort(ordinal);

  const diagnostics: { level: string; message: string; file?: string; code?: string }[] = [...configNotes];
  let partial = false;
  const files = orderedModules.map((m) => {
    const entry: Record<string, unknown> = { path: m.path, lines: m.lines, loc: m.loc };
    if (run.coverage) {
      const percent = run.coverage.percent(m.path);
      if (percent !== undefined) entry.coverage = percent;
    }
    entry.module = m.id;
    entry.parsed = !m.broken;
    if (m.broken) {
      partial = true;
      diagnostics.push({ level: "warning", message: "Syntax errors: declarations in this file may be missing from the facts.", file: m.path, code: "syntax-error" });
    }
    return entry;
  });
  if (suppressed > 0) diagnostics.push({ level: "info", message: `${suppressed} finding(s) suppressed by directives.`, code: "suppressed" });
  if (orderedModules.length === 0) diagnostics.push({ level: "info", message: `No ${languageName} files under the root outside dependency and build folders.`, code: "no-files" });

  let total = 0;
  let totalLoc = 0;
  const modules = orderedModules.map((m, idx) => {
    const loc = m.loc;
    const own = findings.filter((f) => f.module === m.id);
    const health = score(config, loc, own, categoryList);
    total += health.score * loc;
    totalLoc += loc;
    const { ca, ce, instability, abstractness, distance } = run.martin(synthModules[idx]);
    return {
      id: m.id, name: m.name, files: [m.path], loc,
      metrics: { ca, ce, instability, abstractness, distance },
      paradigmEvidence: m.evidence, activeParadigms: m.activeParadigms,
      health: { ...health, score: round(health.score, 1) },
    };
  });
  const projectScore = totalLoc > 0 ? total / totalLoc : 100;
  const projectCategories = categoryList.map((category) => score(config, Math.max(totalLoc, 1), findings.filter((f) => f.category === category), [category]).categories[0]);

  const types = orderedModules
    .flatMap((m) => m.types)
    .sort((a, b) => ordinal(String(a.id), String(b.id)))
    .map((entry) => {
      const metrics = { ...(entry.metrics as Record<string, number | null>), blastRadius: graphs.radius.get(String(entry.id)) ?? 0 };
      return { ...entry, metrics };
    });

  const functions = orderedModules
    .flatMap((m) => m.functions)
    .sort((a, b) => ordinal(String(a.id), String(b.id)))
    .map((entry) => {
      const unit = entry.type ? String(entry.type) : String(entry.id);
      const metrics = { ...(entry.metrics as Record<string, number | null>), blastRadius: graphs.radius.get(unit) ?? 0 };
      return { ...entry, metrics };
    });

  const merged = new Map<string, Record<string, unknown>>();
  for (const e of allEdges) {
    const phase = e.typeOnly ? "type-only" : "runtime";
    const key = `${e.from}\u0000${e.to}\u0000${e.kind}\u0000${phase}`;
    const seen = merged.get(key);
    if (seen) seen.count = (seen.count as number) + 1;
    else merged.set(key, { from: e.from, to: e.to, kind: e.kind, phase, external: e.external, stdlib: e.stdlib, count: 1, location: e.place });
  }
  const dependencies = [...merged.keys()].sort(ordinal).map((key) => merged.get(key)!);
  const cycles = [
    ...components(graphs.runtimeUnits).map((members) => ({ level: "type", members })),
    ...components(graphs.runtimeModules).map((members) => ({ level: "module", members })),
  ];

  const document: Record<string, unknown> = {
    schemaVersion: factsVersion,
    analyzer: { name: analyzerName, version: analyzerVersion, language, semantic: true },
    files, modules, types, functions, dependencies, cycles,
    health: { score: round(projectScore, 1), categories: projectCategories, explanation: [`Mean of ${modules.length} module score(s), weighted by lines of code (${totalLoc} total).`] },
    skippedRules: skips,
    diagnostics,
  };
  if (options.sarif) {
    fs.writeFileSync(options.sarif, sarif(findings));
    document.checks = { sarifFile: options.sarif, resultCount: findings.length };
  }
  return { facts: JSON.stringify(document, null, 2) + "\n", partial };
}

/** Runs the detectors and builds facts; SARIF goes to the file named in the options. */
export function analyze(p: Project, options: Options): Result {
  return assembleResult(p.language, extractCachedModules(p, options), p.notes, options);
}

/** The first key of a rule whose template a text was made from (spec/l10n.md). */
function keyOf(rule: SpecRule | undefined, template: string): string | undefined {
  return Object.entries(rule?.messages ?? {}).filter(([, m]) => m.text === template).map(([k]) => k).sort(ordinal)[0];
}

function sarif(findings: Finding[]): string {
  const byId = new Map(specRules().map((r) => [r.id, r]));
  const ids = [...supported].sort(ordinal);
  const index = new Map(ids.map((id, i) => [id, i]));
  const rules = ids.map((id) => {
    const rule = byId.get(id)!;
    const entry: Record<string, unknown> = {
      id, name: rule.title, shortDescription: { text: rule.description }, fullDescription: { text: rule.rationale },
      defaultConfiguration: { level: level(rule.severity) },
      properties: { category: rule.category, paradigms: [...rule.paradigms].sort(ordinal) },
    };
    if (rule.messages && Object.keys(rule.messages).length > 0) {
      entry.messageStrings = Object.fromEntries(Object.keys(rule.messages).sort(ordinal).map((k) => [k, { text: rule.messages![k].text }]));
    }
    return entry;
  });
  const results = findings.map((f) => {
    const rule = byId.get(f.rule);
    const properties: Record<string, unknown> = { severity: f.severity, confidence: f.confidence, explanation: f.explanation };
    if (f.module) properties.module = f.module;
    if (f.entity) properties.entity = f.entity;
    if (f.measured) properties.measured = f.measured;
    const explanationKey = keyOf(rule, f.explanationText.template);
    if (explanationKey) properties.explanationMessage = { id: explanationKey, arguments: f.explanationText.args };
    const message: Record<string, unknown> = { text: f.message };
    const messageKey = keyOf(rule, f.messageText.template);
    if (messageKey) {
      message.id = messageKey;
      message.arguments = f.messageText.args;
    }
    return {
      ruleId: f.rule, ruleIndex: index.get(f.rule), level: level(f.severity), message,
      locations: [{ physicalLocation: { artifactLocation: { uri: f.place.file }, region: { startLine: f.place.startLine, startColumn: f.place.startColumn, endLine: f.place.endLine, endColumn: f.place.endColumn } } }],
      partialFingerprints: { "nomos/v1": fingerprint(f) },
      properties,
    };
  });
  return JSON.stringify({
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [{ tool: { driver: { name: analyzerName, version: analyzerVersion, semanticVersion: analyzerVersion, rules } }, results }],
  }, null, 2) + "\n";
}
