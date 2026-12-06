// Persistence of the last analysis in globalStorage and before/after deltas without verdicts (Stage 23.1, 23.2, D-021).
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AnalysisRun } from "./model";

export interface WorkspaceSnapshot {
  version: 1;
  runs: AnalysisRun[];
  /** Optional manifest file globs keyed by `${language}\0${resolvedRoot}`, used for incremental matching after restart (Stage 23.3). */
  fileGlobs?: Record<string, string[]>;
}

export interface RunDelta {
  language: string;
  root: string;
  findingsBefore: number;
  findingsAfter: number;
  findingsDelta: number;
  modulesBefore: number;
  modulesAfter: number;
  locBefore: number;
  locAfter: number;
  locDelta: number;
  cyclesBefore: number;
  cyclesAfter: number;
  cyclesDelta: number;
}

/** Deterministic path for a workspace's cached snapshot inside globalStorage. */
export function snapshotPath(storage: string, folders: readonly string[]): string {
  const key = [...folders].map((f) => path.resolve(f)).sort().join("\n");
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 16);
  return path.join(storage, "snapshots", `${hash}.json`);
}

export function saveSnapshot(file: string, runs: AnalysisRun[], fileGlobs?: Record<string, string[]>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload: WorkspaceSnapshot = fileGlobs && Object.keys(fileGlobs).length > 0 ? { version: 1, runs, fileGlobs } : { version: 1, runs };
  fs.writeFileSync(file, JSON.stringify(payload), "utf8");
}

/** Returns cached runs and optional file globs when the snapshot exists and matches version 1; otherwise undefined. */
export function loadSnapshotData(file: string): { runs: AnalysisRun[]; fileGlobs?: Record<string, string[]> } | undefined {
  if (!fs.existsSync(file)) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<WorkspaceSnapshot>;
    if (parsed.version !== 1 || !Array.isArray(parsed.runs)) return undefined;
    return { runs: parsed.runs, fileGlobs: parsed.fileGlobs };
  } catch {
    return undefined;
  }
}

/** Returns cached runs when the snapshot exists and matches version 1; otherwise undefined. */
export function loadSnapshot(file: string): AnalysisRun[] | undefined {
  return loadSnapshotData(file)?.runs;
}

function runKey(run: AnalysisRun): string {
  return `${run.language}\u0000${run.root}`;
}

function totalLoc(run: AnalysisRun): number {
  return run.facts.modules.reduce((sum, m) => sum + m.loc, 0);
}

function cycleCount(run: AnalysisRun): number {
  return (run.facts.cycles ?? []).length;
}

/** Pure numeric deltas between two snapshots of matching (language, root) runs — no verdicts (D-021). */
export function diffRuns(before: readonly AnalysisRun[], after: readonly AnalysisRun[]): RunDelta[] {
  const prev = new Map(before.map((r) => [runKey(r), r]));
  const deltas: RunDelta[] = [];
  for (const run of after) {
    const old = prev.get(runKey(run));
    if (!old) continue;
    const locBefore = totalLoc(old);
    const locAfter = totalLoc(run);
    const cyclesBefore = cycleCount(old);
    const cyclesAfter = cycleCount(run);
    deltas.push({
      language: run.language,
      root: run.root,
      findingsBefore: old.findings.length,
      findingsAfter: run.findings.length,
      findingsDelta: run.findings.length - old.findings.length,
      modulesBefore: old.facts.modules.length,
      modulesAfter: run.facts.modules.length,
      locBefore,
      locAfter,
      locDelta: locAfter - locBefore,
      cyclesBefore,
      cyclesAfter,
      cyclesDelta: cyclesAfter - cyclesBefore,
    });
  }
  return deltas;
}

export function formatDelta(n: number): string {
  return n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "0";
}
