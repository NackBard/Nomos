// Pure language-agnostic incremental planning, run merging and cache/changed-list helpers (Stage 23.3, D-071).
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AnalysisRun } from "./model";

export interface IncrementalCandidate {
  folder: string;
  root: string;
  language: string;
  globs?: readonly string[];
  run?: AnalysisRun;
}

export interface AffectedAnalyzer {
  folder: string;
  root: string;
  language: string;
  /** Paths relative to `root` with `/` separators; empty means every file of the analyzer may be affected (e.g. nomos.json changed). */
  changedFiles: string[];
}

function ordinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function normalizeRelative(filePath: string): string {
  return filePath.replaceAll("\\", "/").replace(/^\.\//, "");
}

export function runKey(language: string, root: string): string {
  return `${language}\u0000${path.resolve(root)}`;
}

/** Matches a POSIX-normalized relative path against a manifest glob pattern (`** /`, `**`, `*`, `?`). */
export function globMatches(pattern: string, relativePath: string): boolean {
  const normalized = normalizeRelative(relativePath);
  let expression = normalizeRelative(pattern).replace(/[.+^${}()|[\]\\]/g, "\\$&");
  expression = expression
    .replaceAll("**/", "\u0000")
    .replaceAll("**", "\u0001")
    .replaceAll("*", "[^/]*")
    .replaceAll("?", "[^/]");
  expression = expression.replaceAll("\u0000", "(.*/)?").replaceAll("\u0001", ".*");
  return new RegExp(`^${expression}$`).test(normalized);
}

/**
 * Whether an analyzer may read `relativePath` (relative to its analysis root).
 * Checks the last analyzed file list first, then manifest/registry globs, and falls back conservatively
 * to true when an analyzer provides no `files` globs at all (manifest 1.0/1.1).
 */
export function analyzerMatchesFile(
  globs: readonly string[] | undefined,
  run: AnalysisRun | undefined,
  relativePath: string,
): boolean {
  const rel = normalizeRelative(relativePath);
  if (!rel || rel === ".." || rel.startsWith("../") || path.isAbsolute(relativePath)) return false;
  if (run?.facts.files.some((f) => normalizeRelative(f.path) === rel)) return true;
  if (globs && globs.length > 0) return globs.some((g) => globMatches(g, rel));
  return true;
}

/** Selects only the (folder, language) analyzers affected by `dirtyByFolder` or `fullFolders`. */
export function planAffected(
  candidates: readonly IncrementalCandidate[],
  dirtyByFolder: ReadonlyMap<string, ReadonlySet<string>>,
  fullFolders: ReadonlySet<string>,
): AffectedAnalyzer[] {
  const affected: AffectedAnalyzer[] = [];
  for (const candidate of candidates) {
    if (fullFolders.has(candidate.folder)) {
      affected.push({ folder: candidate.folder, root: candidate.root, language: candidate.language, changedFiles: [] });
      continue;
    }
    const dirty = dirtyByFolder.get(candidate.folder);
    if (!dirty || dirty.size === 0) continue;
    const matched = new Set<string>();
    for (const absPath of dirty) {
      const rel = normalizeRelative(path.relative(candidate.root, absPath));
      if (analyzerMatchesFile(candidate.globs, candidate.run, rel)) matched.add(rel);
    }
    if (matched.size > 0) {
      affected.push({
        folder: candidate.folder,
        root: candidate.root,
        language: candidate.language,
        changedFiles: [...matched].sort(ordinal),
      });
    }
  }
  return affected;
}

/**
 * Replaces only the runs belonging to `affectedKeys` with `fresh`, keeping unaffected languages intact
 * in their previous order and appending any newly added runs deterministically.
 */
export function mergeRuns(
  existing: readonly AnalysisRun[],
  fresh: readonly AnalysisRun[],
  affectedKeys: ReadonlySet<string>,
): AnalysisRun[] {
  const byKey = new Map(fresh.map((r) => [runKey(r.language, r.root), r]));
  const merged: AnalysisRun[] = [];
  const placed = new Set<string>();
  for (const old of existing) {
    const key = runKey(old.language, old.root);
    if (!affectedKeys.has(key)) {
      merged.push(old);
      continue;
    }
    const replacement = byKey.get(key);
    if (replacement) {
      merged.push(replacement);
      placed.add(key);
    }
  }
  for (const run of fresh) {
    const key = runKey(run.language, run.root);
    if (!placed.has(key)) merged.push(run);
  }
  return merged;
}

/** Deterministic cache directory for one analyzer in one folder inside globalStorage (never pollutes the project). */
export function analyzerCacheDir(storage: string, folder: string, language: string): string {
  const hash = createHash("sha256").update(path.resolve(folder)).digest("hex").slice(0, 16);
  return path.join(storage, "analyzer-cache", hash, language);
}

/** Formats `--changed` as an inline comma-separated list when short, or `@<file>` in storage for long lists. */
export function changedArgument(storage: string, key: string, files: readonly string[]): string {
  const sorted = [...new Set(files.map(normalizeRelative))].filter(Boolean).sort(ordinal);
  const inline = sorted.join(",");
  if (sorted.length <= 20 && inline.length <= 1024 && !sorted.some((f) => f.includes(",") || f.startsWith("@"))) {
    return inline;
  }
  const dir = path.join(storage, "changed");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${key}.txt`);
  fs.writeFileSync(file, sorted.join("\n") + "\n", "utf8");
  return `@${file}`;
}
