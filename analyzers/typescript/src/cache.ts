// Incremental file/module cache for nomos-typescript (Stage 23.3, D-071).
// Guarantees byte-identical facts and SARIF compared to a clean run, with transparent fallback on any doubt.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Config } from "./config.ts";
import { ordinal } from "./config.ts";
import type { CachedModule, Options, Result } from "./facts.ts";
import { analyzerVersion, assembleResult, extractCachedModules } from "./facts.ts";
import { Project } from "./project.ts";

const CacheFormatVersion = 1;

interface CachedEntry {
  fileHash: string;
  mtimeMs: number;
  size: number;
  tsconfig: string;
  module: CachedModule;
}

interface CacheState {
  formatVersion: number;
  analyzerVersion: string;
  language: string;
  configFingerprint: string;
  entries: Record<string, CachedEntry>;
}

/** Parses `--changed`: either `@path/to/list.txt` (one relative path per line) or a comma-separated list. */
export function parseChangedList(value: string | undefined): Set<string> {
  const result = new Set<string>();
  if (!value) return result;
  let items: string[];
  if (value.startsWith("@")) {
    const listFile = value.slice(1);
    if (!fs.existsSync(listFile)) return result;
    items = fs.readFileSync(listFile, "utf8").split(/\r?\n/);
  } else {
    items = value.split(",");
  }
  for (const raw of items) {
    const clean = raw.trim().replaceAll("\\", "/").replace(/^\.\//, "");
    if (clean) result.add(clean);
  }
  return result;
}

function sha256Buffer(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function cacheFilePath(cacheDir: string, root: string, language: string): string {
  const rootHash = sha256Buffer(path.resolve(root)).slice(0, 16);
  return path.join(cacheDir, `ts-v${CacheFormatVersion}-${language}-${rootHash}.json`);
}

function computeConfigFingerprint(
  root: string,
  language: string,
  config: Config,
  selected: Set<string> | undefined,
  discoveredConfigs: readonly string[],
): string {
  const hash = createHash("sha256");
  hash.update(`v=${CacheFormatVersion}\0av=${analyzerVersion}\0lang=${language}\0`);
  hash.update(JSON.stringify({
    scope: config.scope(),
    rules: config.rules,
    practices: config.practices ?? null,
    paradigms: config.paradigms,
    layers: config.layers,
    scoring: config.scoring,
    selected: selected ? [...selected].sort(ordinal) : null,
  }));
  for (const cfg of discoveredConfigs) {
    if (!cfg) continue;
    hash.update("\0cfg:");
    hash.update(path.relative(root, cfg).replaceAll("\\", "/"));
    hash.update("=");
    try {
      hash.update(sha256Buffer(fs.readFileSync(cfg)));
    } catch {
      hash.update("missing");
    }
  }
  const report = config.rules.MNT004?.threshold?.report;
  if (typeof report === "string" && report !== "") {
    const full = path.join(root, report);
    hash.update("\0cov:");
    try {
      hash.update(sha256Buffer(fs.readFileSync(full)));
    } catch {
      hash.update("missing");
    }
  }
  return hash.digest("hex");
}

function loadCache(file: string): CacheState | undefined {
  if (!fs.existsSync(file)) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<CacheState>;
    if (
      parsed.formatVersion !== CacheFormatVersion ||
      parsed.analyzerVersion !== analyzerVersion ||
      typeof parsed.configFingerprint !== "string" ||
      !parsed.entries ||
      typeof parsed.entries !== "object"
    ) {
      return undefined;
    }
    return parsed as CacheState;
  } catch {
    return undefined;
  }
}

function saveCache(file: string, state: CacheState): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state), "utf8");
  fs.renameSync(tmp, file);
}

function fileStatsAndHash(fullPath: string): { fileHash: string; mtimeMs: number; size: number } {
  const stat = fs.statSync(fullPath);
  return { fileHash: sha256Buffer(fs.readFileSync(fullPath)), mtimeMs: stat.mtimeMs, size: stat.size };
}

function checkFileChanged(
  fullPath: string,
  prev: CachedEntry | undefined,
  hinted: boolean,
): { changed: boolean; fileHash: string; mtimeMs: number; size: number; metaUpdated: boolean } {
  const stat = fs.statSync(fullPath);
  if (prev && !hinted && prev.mtimeMs === stat.mtimeMs && prev.size === stat.size) {
    return { changed: false, fileHash: prev.fileHash, mtimeMs: stat.mtimeMs, size: stat.size, metaUpdated: false };
  }
  const fileHash = sha256Buffer(fs.readFileSync(fullPath));
  if (prev && prev.fileHash === fileHash) {
    return { changed: false, fileHash, mtimeMs: stat.mtimeMs, size: stat.size, metaUpdated: prev.mtimeMs !== stat.mtimeMs || prev.size !== stat.size };
  }
  return { changed: true, fileHash, mtimeMs: stat.mtimeMs, size: stat.size, metaUpdated: true };
}

/**
 * Runs a full analysis and writes a fresh incremental cache when `cacheDir` is provided.
 */
function runFullAndCache(
  root: string,
  language: string,
  options: Options,
  cacheFile: string,
  configFingerprint: string,
): Result {
  const { include, exclude } = options.config.scope();
  const project = new Project(root, language);
  const discovered = project.discover(include, exclude);
  project.load(include, exclude);
  const extracted = extractCachedModules(project, options);
  const result = assembleResult(language, extracted, project.notes, options);

  const entries: Record<string, CachedEntry> = {};
  for (const mod of extracted) {
    const info = discovered.byRel.get(mod.path);
    if (!info) continue;
    const { fileHash, mtimeMs, size } = fileStatsAndHash(info.full);
    entries[mod.path] = { fileHash, mtimeMs, size, tsconfig: info.config ? path.relative(root, info.config).replaceAll("\\", "/") : "", module: mod };
  }
  try {
    saveCache(cacheFile, { formatVersion: CacheFormatVersion, analyzerVersion, language, configFingerprint, entries });
  } catch {
    // Cache persistence is best-effort; never fail analysis if cacheDir is read-only.
  }
  return result;
}

/**
 * Incremental analysis using `--cache` and optional `--changed` hint (D-071).
 * Re-parses only changed files and their reverse-dependency closure while producing full facts & SARIF
 * byte-for-byte identical to a clean run.
 */
export function analyzeWithCache(
  root: string,
  language: string,
  options: Options,
  cacheDir: string,
  changedHint: ReadonlySet<string>,
): Result {
  const { include, exclude } = options.config.scope();
  const probe = new Project(root, language);
  const discovered = probe.discover(include, exclude);
  const configFingerprint = computeConfigFingerprint(root, language, options.config, options.selected, discovered.configs);
  const cacheFile = cacheFilePath(cacheDir, root, language);
  const cached = loadCache(cacheFile);

  if (!cached || cached.language !== language || cached.configFingerprint !== configFingerprint) {
    return runFullAndCache(root, language, options, cacheFile, configFingerprint);
  }

  // 1. Detect deleted, added, and content/moduleId/tsconfig-changed files.
  const deletedRels = new Set<string>();
  for (const rel of Object.keys(cached.entries)) {
    if (!discovered.byRel.has(rel)) deletedRels.add(rel);
  }

  const changedRels = new Set<string>();
  const freshMeta = new Map<string, { fileHash: string; mtimeMs: number; size: number; tsconfig: string }>();
  let anyMetaUpdated = false;
  for (const df of discovered.files) {
    const prev = cached.entries[df.rel];
    const tsconfigRel = df.config ? path.relative(root, df.config).replaceAll("\\", "/") : "";
    const status = checkFileChanged(df.full, prev, changedHint.has(df.rel));
    freshMeta.set(df.rel, { fileHash: status.fileHash, mtimeMs: status.mtimeMs, size: status.size, tsconfig: tsconfigRel });
    if (status.metaUpdated) anyMetaUpdated = true;
    if (status.changed || !prev || prev.module.id !== df.moduleId || prev.tsconfig !== tsconfigRel) {
      changedRels.add(df.rel);
    }
  }

  // 2. Exact cache hit: zero content/file-set changes.
  if (changedRels.size === 0 && deletedRels.size === 0) {
    const orderedModules = discovered.files.map((df) => cached.entries[df.rel].module);
    const configNotes = probe.collectConfigNotes(discovered);
    if (anyMetaUpdated) {
      for (const df of discovered.files) {
        const meta = freshMeta.get(df.rel)!;
        cached.entries[df.rel].mtimeMs = meta.mtimeMs;
        cached.entries[df.rel].size = meta.size;
      }
      try { saveCache(cacheFile, cached); } catch { /* best-effort */ }
    }
    return assembleResult(language, orderedModules, configNotes, options);
  }

  // 3. Fallback when deleted/changed files had global augmentations or deleted files had interfaces (structural typing `satisfies`).
  for (const rel of deletedRels) {
    const prev = cached.entries[rel]?.module;
    if (prev?.hasGlobalAugmentation || prev?.hasInterface) {
      return runFullAndCache(root, language, options, cacheFile, configFingerprint);
    }
  }
  for (const rel of changedRels) {
    if (cached.entries[rel]?.module.hasGlobalAugmentation) {
      return runFullAndCache(root, language, options, cacheFile, configFingerprint);
    }
  }

  // 4. Reverse-dependency BFS over cached edges: every module that directly or transitively depends on a changed/deleted module.
  const relByModuleId = new Map<string, string>();
  const relByUnitId = new Map<string, string>();
  for (const [rel, entry] of Object.entries(cached.entries)) {
    relByModuleId.set(entry.module.id, rel);
    for (const t of entry.module.typeMeta) relByUnitId.set(t.id, rel);
    for (const f of entry.module.freeFnMeta) relByUnitId.set(f.id, rel);
  }
  const reverseDeps = new Map<string, Set<string>>();
  for (const [rel, entry] of Object.entries(cached.entries)) {
    for (const e of entry.module.edges) {
      if (e.external) continue;
      const targetRel = e.kind === "import" ? relByModuleId.get(e.to) : relByUnitId.get(e.to);
      if (!targetRel || targetRel === rel) continue;
      const set = reverseDeps.get(targetRel);
      if (set) set.add(rel);
      else reverseDeps.set(targetRel, new Set([rel]));
    }
  }

  const dirtyRels = new Set<string>(changedRels);
  const queue = [...changedRels, ...deletedRels];
  const visited = new Set<string>(queue);
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const dependent of reverseDeps.get(current) ?? []) {
      if (visited.has(dependent)) continue;
      visited.add(dependent);
      if (discovered.byRel.has(dependent)) {
        dirtyRels.add(dependent);
        queue.push(dependent);
      }
    }
  }

  // If almost every file is dirty anyway, a single full pass is simpler and avoids extra work.
  if (discovered.files.length > 4 && dirtyRels.size >= Math.ceil(discovered.files.length * 0.75)) {
    return runFullAndCache(root, language, options, cacheFile, configFingerprint);
  }

  // 5. Partial load & extraction for dirtyRels; only pull untouched interface files when a dirty module actually has a class needing `satisfies`.
  let freshByRel = new Map<string, CachedModule>();
  if (dirtyRels.size > 0) {
    const dirtyModuleIds = new Set<string>([...dirtyRels].map((rel) => discovered.byRel.get(rel)!.moduleId));
    let sub = new Project(root, language);
    sub.loadSubset(discovered, dirtyRels, new Set());
    const needsExtraInterfaces = sub.modules.some(
      (m) => dirtyModuleIds.has(m.id) && m.types.some((t) => t.kind === "class" && t.typeParameters.length === 0),
    );
    if (needsExtraInterfaces) {
      const loadedRels = new Set(sub.files.map((f) => f.path));
      const extraInterfaceRels = new Set<string>();
      for (const [rel, entry] of Object.entries(cached.entries)) {
        if (!loadedRels.has(rel) && discovered.byRel.has(rel) && entry.module.hasInterface) {
          extraInterfaceRels.add(rel);
        }
      }
      if (extraInterfaceRels.size > 0) {
        sub = new Project(root, language);
        sub.loadSubset(discovered, dirtyRels, extraInterfaceRels);
      }
    }
    const extracted = extractCachedModules(sub, options, dirtyModuleIds);
    for (const mod of extracted) freshByRel.set(mod.path, mod);

    // Safety check: new global augmentation or changed/new interface affects untouched classes (`satisfies`).
    const hasUntouchedClass = discovered.files.some((df) => !dirtyRels.has(df.rel) && cached.entries[df.rel]?.module.hasClassWithoutTypeParams);
    for (const mod of extracted) {
      if (mod.hasGlobalAugmentation) {
        return runFullAndCache(root, language, options, cacheFile, configFingerprint);
      }
      const prev = cached.entries[mod.path]?.module;
      const ifaceChanged = (!prev && mod.hasInterface) || (prev && (prev.hasInterface !== mod.hasInterface || prev.interfaceHash !== mod.interfaceHash));
      if (ifaceChanged && hasUntouchedClass) {
        return runFullAndCache(root, language, options, cacheFile, configFingerprint);
      }
    }
  }

  // 6. Merge fresh modules with cached untouched modules and run the shared global assembly.
  const nextEntries: Record<string, CachedEntry> = {};
  const orderedModules: CachedModule[] = [];
  for (const df of discovered.files) {
    const meta = freshMeta.get(df.rel)!;
    const mod = freshByRel.get(df.rel) ?? cached.entries[df.rel]?.module;
    if (!mod) {
      return runFullAndCache(root, language, options, cacheFile, configFingerprint);
    }
    orderedModules.push(mod);
    nextEntries[df.rel] = { fileHash: meta.fileHash, mtimeMs: meta.mtimeMs, size: meta.size, tsconfig: meta.tsconfig, module: mod };
  }
  const configNotes = probe.collectConfigNotes(discovered);
  const result = assembleResult(language, orderedModules, configNotes, options);
  try {
    saveCache(cacheFile, { formatVersion: CacheFormatVersion, analyzerVersion, language, configFingerprint, entries: nextEntries });
  } catch {
    // Best-effort cache write.
  }
  return result;
}
