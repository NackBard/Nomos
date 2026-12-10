// Analysis scope filtering: excludes third-party / vendored / gitignored / submodule paths
// without any VS Code API or language-specific logic.
import { globMatches } from "./incremental";
import type { AnalysisRun, Dependency, Module } from "./model";
import { moduleFolder } from "./views";

/** Language-agnostic third-party and vendored directories excluded by default. */
export const DefaultExcludeGlobs: readonly string[] = [
  "**/vendor/**",
  "**/third_party/**",
  "**/third-party/**",
  "**/externals/**",
  "**/submodules/**",
  "**/bower_components/**",
  "**/.venv/**",
  "**/venv/**",
  "**/Pods/**",
];

export interface GitignoreRule {
  pattern: string;
  negated: boolean;
  directoryOnly: boolean;
  anchored: boolean;
}

export interface ScopeRules {
  excludeGlobs: string[];
  gitignoreRules: GitignoreRule[];
  submoduleGlobs: string[];
}

export interface ScopedRunResult {
  run: AnalysisRun;
  excludedModules: string[];
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePath(value: string): string {
  return value.replaceAll("\\", "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

/** Parses `.gitmodules` and returns `path/**` globs for every declared git submodule. */
export function parseGitmodules(content: string): string[] {
  const globs: string[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = /^path\s*=\s*(.+)$/i.exec(line);
    if (!match) continue;
    const p = normalizePath(match[1].trim().replace(/^["']|["']$/g, "")).replace(/\/+$/, "");
    if (p) globs.push(`${p}/**`);
  }
  return [...new Set(globs)].sort(compare);
}

/** Parses `.gitignore` preserving line order and `!` negations. */
export function parseGitignore(content: string): GitignoreRule[] {
  const rules: GitignoreRule[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    let negated = false;
    let body = trimmed;
    if (body.startsWith("!")) {
      negated = true;
      body = body.slice(1).trim();
    }
    if (!body) continue;
    const directoryOnly = body.endsWith("/");
    if (directoryOnly) body = body.slice(0, -1);
    const anchored = body.startsWith("/");
    if (anchored) body = body.slice(1);
    body = body.replaceAll("\\", "/");
    if (!body) continue;
    rules.push({ pattern: body, negated, directoryOnly, anchored });
  }
  return rules;
}

function gitignoreRuleToGlobs(rule: GitignoreRule): string[] {
  const hasSlash = rule.pattern.includes("/");
  const base = rule.anchored || hasSlash ? rule.pattern : `**/${rule.pattern}`;
  if (rule.directoryOnly) return [`${base}/**`];
  return [base, `${base}/**`];
}

function matchesGitignoreRule(filePath: string, rule: GitignoreRule): boolean {
  const norm = normalizePath(filePath);
  for (const glob of gitignoreRuleToGlobs(rule)) {
    if (globMatches(glob, norm)) return true;
  }
  return false;
}

/** Evaluates `.gitignore` rules in order (later `!` negations un-ignore earlier matches). */
export function isGitignoredPath(filePath: string, rules: readonly GitignoreRule[]): boolean {
  if (!rules.length) return false;
  let ignored = false;
  for (const rule of rules) {
    if (matchesGitignoreRule(filePath, rule)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

/** Normalizes the `nomos.exclude` setting safely. */
export function resolveExcludeSetting(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DefaultExcludeGlobs];
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim().replaceAll("\\", "/");
    if (trimmed) out.push(trimmed);
  }
  return [...new Set(out)];
}

/**
 * Exports safe positive glob patterns to pass to analyzers via `analyzers[].exclude`.
 * Any `.gitignore` rule that could be overridden by a later `!` negation is skipped here
 * and handled accurately by `filterRunScope` in the extension core.
 */
export function analyzerExcludeGlobs(rules: ScopeRules): string[] {
  const out = new Set<string>();
  for (const g of rules.excludeGlobs) {
    // Module-name-only rules (no slash and no wildcard) are handled in scope filtering; path globs go to analyzers too.
    if (g.includes("/") || g.includes("*")) out.add(g);
  }
  for (const g of rules.submoduleGlobs) out.add(g);

  const hasNegations = rules.gitignoreRules.some((r) => r.negated);
  if (!hasNegations) {
    for (const r of rules.gitignoreRules) {
      for (const g of gitignoreRuleToGlobs(r)) out.add(g);
    }
  } else {
    // Only export positive gitignore rules that appear AFTER the last negation,
    // or specific non-wildcard directory rules that are not catch-all (`*`).
    const lastNegIdx = rules.gitignoreRules.map((r) => r.negated).lastIndexOf(true);
    rules.gitignoreRules.forEach((r, idx) => {
      if (r.negated) return;
      if (idx > lastNegIdx) {
        for (const g of gitignoreRuleToGlobs(r)) out.add(g);
      }
    });
  }
  return [...out].sort(compare);
}

/** Tests whether a relative file path is excluded by `ScopeRules`. */
export function isPathExcluded(filePath: string, rules: ScopeRules): boolean {
  const norm = normalizePath(filePath);
  if (rules.submoduleGlobs.some((g) => globMatches(g, norm))) return true;
  if (rules.excludeGlobs.some((g) => (g.includes("/") || g.includes("*")) && globMatches(g, norm))) return true;
  if (isGitignoredPath(norm, rules.gitignoreRules)) return true;
  return false;
}

/** Tests whether a module is excluded by path globs, `.gitignore`, `.gitmodules`, or an explicit module id/name rule. */
export function isModuleExcluded(mod: Module, rules: ScopeRules): boolean {
  for (const pattern of rules.excludeGlobs) {
    if (pattern === mod.id || pattern === mod.name) return true;
    if (!pattern.includes("/") && pattern.includes("*") && (globMatches(pattern, mod.id) || globMatches(pattern, mod.name))) {
      return true;
    }
  }
  if (mod.files.length > 0 && mod.files.every((f) => isPathExcluded(f, rules))) return true;
  const folder = moduleFolder(mod.files);
  if (folder && isPathExcluded(`${folder}/__probe__`, rules)) return true;
  return false;
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Filters an `AnalysisRun` according to `ScopeRules`:
 * - removes excluded modules, files, types, functions, findings, and cycles touching excluded items;
 * - drops all links originating from excluded modules (including links between third-party packages);
 * - converts user -> excluded links into `external: true` dependencies so callers keep external package visibility;
 * - recomputes `ca`, `ce` and `instability` on remaining modules from remaining internal dependencies.
 */
export function filterRunScope(run: AnalysisRun, rules: ScopeRules): ScopedRunResult {
  const hasAnyRule = rules.excludeGlobs.length > 0 || rules.gitignoreRules.length > 0 || rules.submoduleGlobs.length > 0;
  if (!hasAnyRule) return { run, excludedModules: [] };

  const { facts } = run;
  const excludedModuleIds = new Set<string>();
  const excludedModuleNames = new Map<string, string>();
  for (const mod of facts.modules) {
    if (isModuleExcluded(mod, rules)) {
      excludedModuleIds.add(mod.id);
      excludedModuleNames.set(mod.id, mod.name);
    }
  }

  const excludedFiles = new Set<string>();
  for (const f of facts.files) {
    if (isPathExcluded(f.path, rules) || (f.module && excludedModuleIds.has(f.module))) {
      excludedFiles.add(f.path);
    }
  }

  if (excludedModuleIds.size === 0 && excludedFiles.size === 0) {
    return { run, excludedModules: [] };
  }

  const excludedUnitToPackage = new Map<string, string>();
  for (const [id, name] of excludedModuleNames) excludedUnitToPackage.set(id, name);

  const keptTypes = facts.types.filter((t) => {
    const out = excludedModuleIds.has(t.module) || (t.location?.file !== undefined && excludedFiles.has(t.location.file));
    if (out) excludedUnitToPackage.set(t.id, excludedModuleNames.get(t.module) ?? t.module);
    return !out;
  });
  const keptFunctions = facts.functions.filter((f) => {
    const out = excludedModuleIds.has(f.module) || (f.location?.file !== undefined && excludedFiles.has(f.location.file));
    if (out) excludedUnitToPackage.set(f.id, excludedModuleNames.get(f.module) ?? f.module);
    return !out;
  });

  const keptModules = facts.modules
    .filter((m) => !excludedModuleIds.has(m.id))
    .map((m) => {
      const files = m.files.filter((f) => !excludedFiles.has(f));
      return files.length === m.files.length ? m : { ...m, files };
    })
    .filter((m) => m.files.length > 0 || facts.modules.find((orig) => orig.id === m.id)?.files.length === 0);

  const keptModuleIds = new Set(keptModules.map((m) => m.id));
  const keptFiles = facts.files.filter((f) => !excludedFiles.has(f.path) && (!f.module || keptModuleIds.has(f.module)));

  const keptDependencies: Dependency[] = [];
  for (const dep of facts.dependencies) {
    if (excludedUnitToPackage.has(dep.from)) continue;
    const excludedTargetPkg = excludedUnitToPackage.get(dep.to);
    if (excludedTargetPkg) {
      keptDependencies.push({
        ...dep,
        to: excludedTargetPkg,
        external: true,
        stdlib: false,
      });
      continue;
    }
    keptDependencies.push(dep);
  }

  const keptCycles = facts.cycles?.filter((c) => {
    if (c.level === "module") return c.members.every((id) => keptModuleIds.has(id));
    return c.members.every((id) => !excludedUnitToPackage.has(id));
  });

  const keptFindings = run.findings.filter(
    (f) => !excludedModuleIds.has(f.module) && !excludedFiles.has(f.file) && !isPathExcluded(f.file, rules),
  );

  // Recompute Ca / Ce / instability for remaining modules from remaining internal dependencies.
  const ownerModule = new Map<string, string>();
  for (const m of keptModules) ownerModule.set(m.id, m.id);
  for (const t of keptTypes) ownerModule.set(t.id, t.module);
  for (const f of keptFunctions) ownerModule.set(f.id, f.module);

  const outPairs = new Map<string, Set<string>>();
  const inPairs = new Map<string, Set<string>>();
  for (const m of keptModules) {
    outPairs.set(m.id, new Set());
    inPairs.set(m.id, new Set());
  }
  for (const dep of keptDependencies) {
    if (dep.external) continue;
    const fromMod = ownerModule.get(dep.from);
    const toMod = ownerModule.get(dep.to);
    if (!fromMod || !toMod || fromMod === toMod) continue;
    outPairs.get(fromMod)?.add(toMod);
    inPairs.get(toMod)?.add(fromMod);
  }

  const updatedModules = keptModules.map((m) => {
    const ca = inPairs.get(m.id)?.size ?? 0;
    const ce = outPairs.get(m.id)?.size ?? 0;
    const total = ca + ce;
    const instability = total > 0 ? round(ce / total) : null;
    return {
      ...m,
      metrics: {
        ...m.metrics,
        ca,
        ce,
        instability,
      },
    };
  });

  const excludedModules = [...excludedModuleIds].sort(compare);
  return {
    run: {
      ...run,
      facts: {
        ...facts,
        files: keptFiles,
        modules: updatedModules,
        types: keptTypes,
        functions: keptFunctions,
        dependencies: keptDependencies,
        ...(keptCycles !== undefined ? { cycles: keptCycles } : {}),
      },
      findings: keptFindings,
    },
    excludedModules,
  };
}

function packageLabelOf(target: string): string {
  const cleaned = target.replaceAll("\\", "/").trim();
  if (!cleaned) return cleaned;
  // Scoped packages (@scope/pkg/sub -> @scope/pkg) or slash paths (pkg/sub -> pkg)
  if (cleaned.includes("/")) {
    const parts = cleaned.split("/").filter(Boolean);
    if (parts[0]?.startsWith("@") && parts.length >= 2) return `${parts[0]}/${parts[1]}`;
    return parts[0] ?? cleaned;
  }
  // Dotted namespaces (Pkg.Sub.Type -> Pkg.Sub when >= 3 segments, or Pkg)
  const dots = cleaned.split(".").filter(Boolean);
  if (dots.length >= 3) return `${dots[0]}.${dots[1]}`;
  return dots[0] ?? cleaned;
}

/**
 * Collects unique non-stdlib external package names referenced by each module,
 * for clean display in the module info card without cluttering the graph canvas.
 */
export function externalPackagesByModule(runs: readonly AnalysisRun[]): Record<string, string[]> {
  const map = new Map<string, Set<string>>();
  for (const { facts } of runs) {
    const owner = new Map<string, string>();
    for (const m of facts.modules) owner.set(m.id, m.id);
    for (const t of facts.types) owner.set(t.id, t.module);
    for (const f of facts.functions) owner.set(f.id, f.module);

    for (const dep of facts.dependencies) {
      if (!dep.external || dep.stdlib) continue;
      const modId = owner.get(dep.from);
      if (!modId) continue;
      const pkg = packageLabelOf(dep.to);
      if (!pkg) continue;
      let set = map.get(modId);
      if (!set) map.set(modId, (set = new Set()));
      set.add(pkg);
    }
  }

  const result: Record<string, string[]> = {};
  for (const [modId, pkgs] of map) {
    if (pkgs.size > 0) result[modId] = [...pkgs].sort(compare);
  }
  return result;
}
