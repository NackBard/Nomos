// A snapshot folder holds the result of one analysis: <language>.facts.json with <language>.findings.json
// (written by the agents extension from the core) or <language>.sarif (written by nomos-ci). The MCP server reads it
// on every call, so it always sees the last analysis.
import fs from "node:fs";
import path from "node:path";
import type { Facts, Finding, LanguageRun, PracticeText, RuleText, Snapshot } from "./model";

export const SnapshotFileName = "snapshot.json";
const FactsSuffix = ".facts.json";
const FindingsSuffix = ".findings.json";
const SarifSuffix = ".sarif";
const RulesFileName = "rules.json";
const PracticesFileName = "practices.json";
const PreviousFolderName = "previous";

export interface LanguageDiff {
  language: string;
  added: Finding[];
  resolved: Finding[];
  unchangedCount: number;
  healthBefore?: number;
  healthAfter?: number;
  cyclesBefore: number;
  cyclesAfter: number;
}

export class SnapshotError extends Error {}

function readJson(file: string): any {
  // A file written by PowerShell redirection starts with a byte order mark.
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
}

/** Flattens a SARIF log of contracts/sarif-profile.md into findings. */
export function flattenSarif(log: any): Finding[] {
  const findings: Finding[] = [];
  for (const run of log?.runs ?? []) {
    const rules = new Map<string, any>((run.tool?.driver?.rules ?? []).map((r: any) => [r.id, r]));
    for (const result of run.results ?? []) {
      const rule = rules.get(result.ruleId);
      const physical = result.locations?.[0]?.physicalLocation;
      const region = physical?.region ?? {};
      const properties = result.properties ?? {};
      const startLine = region.startLine ?? 1;
      findings.push({
        ruleId: result.ruleId,
        ruleTitle: rule?.name ?? result.ruleId,
        category: rule?.properties?.category ?? "Other",
        level: result.level ?? "warning",
        confidence: properties.confidence ?? "low",
        message: result.message?.text ?? "",
        explanation: properties.explanation ?? "",
        file: physical?.artifactLocation?.uri ?? "",
        startLine,
        endLine: region.endLine ?? startLine,
        module: properties.module ?? "",
        entity: properties.entity,
        measured: properties.measured,
      });
    }
  }
  return findings;
}

function readRunsFrom(folder: string): LanguageRun[] {
  if (!fs.existsSync(folder)) return [];
  const names = fs.readdirSync(folder).sort();
  const factsFiles = names.filter((n) => n.endsWith(FactsSuffix));
  return factsFiles.map((name) => {
    const language = name.slice(0, -FactsSuffix.length);
    const facts = readJson(path.join(folder, name)) as Facts;
    const findingsFile = path.join(folder, language + FindingsSuffix);
    const sarifFile = path.join(folder, language + SarifSuffix);
    const findings = fs.existsSync(findingsFile) ? (readJson(findingsFile) as Finding[])
      : fs.existsSync(sarifFile) ? flattenSarif(readJson(sarifFile)) : [];
    return { language, facts, findings };
  });
}

/** Reads a snapshot folder; `root` overrides the root written in snapshot.json. */
export function readSnapshot(folder: string, root?: string): Snapshot {
  if (!fs.existsSync(folder)) throw new SnapshotError(`no analysis result in ${folder}: run the Nomos analysis first (VS Code, or nomos-ci --out ${folder})`);
  const names = fs.readdirSync(folder).sort();
  const runs = readRunsFrom(folder);
  if (!runs.length) throw new SnapshotError(`no *${FactsSuffix} in ${folder}: run the Nomos analysis first`);
  const info = names.includes(SnapshotFileName) ? readJson(path.join(folder, SnapshotFileName)) : {};
  const previousRuns = readRunsFrom(path.join(folder, PreviousFolderName));
  const optional = <T>(file: string): T[] => (names.includes(file) ? readJson(path.join(folder, file)) : []);
  return {
    root: path.resolve(root ?? info.root ?? path.dirname(path.resolve(folder))),
    runs,
    ...(previousRuns.length ? { previousRuns } : {}),
    rules: optional<RuleText>(RulesFileName),
    practices: optional<PracticeText>(PracticesFileName),
    ...(typeof info.analyzedAt === "string" ? { analyzedAt: info.analyzedAt } : {}),
    ...(typeof info.stale === "boolean" ? { stale: info.stale } : {}),
  };
}

function writeRunsTo(folder: string, runs: LanguageRun[]): void {
  fs.mkdirSync(folder, { recursive: true });
  for (const name of fs.readdirSync(folder)) {
    if (name.endsWith(FactsSuffix) || name.endsWith(FindingsSuffix)) fs.rmSync(path.join(folder, name), { force: true });
  }
  for (const run of runs) {
    fs.writeFileSync(path.join(folder, run.language + FactsSuffix), JSON.stringify(run.facts) + "\n");
    fs.writeFileSync(path.join(folder, run.language + FindingsSuffix), JSON.stringify(run.findings) + "\n");
  }
}

/** Writes a snapshot folder, replacing the languages of an earlier one. */
export function writeSnapshot(folder: string, snapshot: Snapshot): void {
  writeRunsTo(folder, snapshot.runs);
  const write = (name: string, value: unknown) => fs.writeFileSync(path.join(folder, name), JSON.stringify(value) + "\n");
  write(SnapshotFileName, {
    root: snapshot.root,
    ...(snapshot.analyzedAt ? { analyzedAt: snapshot.analyzedAt } : {}),
    ...(snapshot.stale !== undefined ? { stale: snapshot.stale } : {}),
  });
  const prevFolder = path.join(folder, PreviousFolderName);
  if (snapshot.previousRuns?.length) writeRunsTo(prevFolder, snapshot.previousRuns);
  else if (fs.existsSync(prevFolder)) fs.rmSync(prevFolder, { recursive: true, force: true });
  if (snapshot.rules.length) write(RulesFileName, snapshot.rules);
  if (snapshot.practices.length) write(PracticesFileName, snapshot.practices);
}

function findingKey(f: Finding): string {
  return `${f.ruleId}\0${f.file}\0${f.entity ?? f.module}\0${f.message}`;
}

function sortFindings(list: Finding[]): Finding[] {
  return [...list].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.startLine - b.startLine || (a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0)));
}

/** Computes added and resolved findings against previousRuns, per language. */
export function diffSnapshot(snapshot: Snapshot): LanguageDiff[] {
  if (!snapshot.previousRuns?.length) return [];
  const prevByLang = new Map(snapshot.previousRuns.map((r) => [r.language, r]));
  const diffs: LanguageDiff[] = [];
  for (const cur of snapshot.runs) {
    const prev = prevByLang.get(cur.language);
    if (!prev) continue;
    const prevCounts = new Map<string, number>();
    for (const f of prev.findings) prevCounts.set(findingKey(f), (prevCounts.get(findingKey(f)) ?? 0) + 1);
    const added: Finding[] = [];
    let unchangedCount = 0;
    for (const f of cur.findings) {
      const k = findingKey(f);
      const left = prevCounts.get(k) ?? 0;
      if (left > 0) {
        prevCounts.set(k, left - 1);
        unchangedCount++;
      } else {
        added.push(f);
      }
    }
    const curCounts = new Map<string, number>();
    for (const f of cur.findings) curCounts.set(findingKey(f), (curCounts.get(findingKey(f)) ?? 0) + 1);
    const resolved: Finding[] = [];
    for (const f of prev.findings) {
      const k = findingKey(f);
      const left = curCounts.get(k) ?? 0;
      if (left > 0) curCounts.set(k, left - 1);
      else resolved.push(f);
    }
    diffs.push({
      language: cur.language,
      added: sortFindings(added),
      resolved: sortFindings(resolved),
      unchangedCount,
      healthBefore: prev.facts.health?.score,
      healthAfter: cur.facts.health?.score,
      cyclesBefore: prev.facts.cycles?.length ?? 0,
      cyclesAfter: cur.facts.cycles?.length ?? 0,
    });
  }
  return diffs;
}
