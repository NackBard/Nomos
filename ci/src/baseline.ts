// Comparison with a previous run by the nomos/v1 fingerprint (contracts/sarif-profile.md) and architectural snapshot
// (D-074: scores, module cycles, blast-radius hubs). It says what changed; it does not judge whether the change is acceptable.
import type { Run } from "./run.ts";
import type { CycleSummary, HubSummary, LanguageArchitecture, ScoreSummary } from "./score.ts";

export interface Finding {
  language: string;
  fingerprint: string;
  ruleId: string;
  category: string;
  severity: string;
  confidence: string;
  message: string;
  explanation: string;
  file: string;
  line: number;
  module?: string;
  /** message.id and message.arguments of SARIF, for a report in another language (D-052); not part of the baseline. */
  template?: { id?: string; arguments?: string[] };
}

export interface Baseline {
  baselineVersion: 1 | 2;
  findings: { language: string; fingerprint: string; ruleId: string; message: string; file: string }[];
  /** Architectural snapshots per language (baselineVersion 2, D-074). */
  architecture?: LanguageArchitecture[];
}

export interface LanguageArchitectureDelta {
  language: string;
  current: LanguageArchitecture;
  previous?: LanguageArchitecture;
  scoreDelta: ScoreSummary;
  addedCycles: CycleSummary[];
  removedCycles: CycleSummary[];
  addedHubs: HubSummary[];
  removedHubs: HubSummary[];
}

export interface Comparison {
  added: Finding[];
  removed: Baseline["findings"];
  unchanged: number;
  architecture?: LanguageArchitectureDelta[];
}

const ordinal = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function diffNumber(after: number | null, before: number | null | undefined): number | null {
  if (after === null || before === null || before === undefined) return null;
  return Math.round((after - before) * 10) / 10;
}

export function findingsOf(run: Run): Finding[] {
  const log = run.sarif.runs[0];
  const rules: any[] = log.tool.driver.rules ?? [];
  return (log.results ?? []).map((result: any): Finding => {
    const place = result.locations?.[0]?.physicalLocation;
    return {
      language: run.language,
      fingerprint: result.partialFingerprints["nomos/v1"],
      ruleId: result.ruleId,
      category: rules[result.ruleIndex]?.properties?.category ?? "",
      severity: result.properties.severity,
      confidence: result.properties.confidence,
      message: result.message.text,
      explanation: result.properties.explanation,
      file: place?.artifactLocation?.uri ?? "",
      line: place?.region?.startLine ?? 0,
      module: result.properties.module,
      template: { id: result.message.id, arguments: result.message.arguments },
    };
  });
}

export function toBaseline(findings: Finding[], architecture?: LanguageArchitecture[]): Baseline {
  const entries = findings.map(({ language, fingerprint, ruleId, message, file }) => ({ language, fingerprint, ruleId, message, file }));
  entries.sort((a, b) => ordinal(a.language, b.language) || ordinal(a.file, b.file) || ordinal(a.fingerprint, b.fingerprint));
  if (!architecture) return { baselineVersion: 1, findings: entries };
  const sortedArch = [...architecture].sort((a, b) => ordinal(a.language, b.language));
  return { baselineVersion: 2, findings: entries, architecture: sortedArch };
}

export function compareArchitecture(
  current: LanguageArchitecture[],
  previous: LanguageArchitecture[] | undefined,
): LanguageArchitectureDelta[] {
  const prevByLang = new Map<string, LanguageArchitecture>((previous ?? []).map((a) => [a.language, a]));
  return [...current].sort((a, b) => ordinal(a.language, b.language)).map((cur) => {
    const prev = prevByLang.get(cur.language);
    const prevCycles = new Set((prev?.cycles ?? []).map((c) => c.key));
    const curCycles = new Set(cur.cycles.map((c) => c.key));
    const prevHubs = new Set((prev?.hubs ?? []).map((h) => h.id));
    const curHubs = new Set(cur.hubs.map((h) => h.id));
    return {
      language: cur.language,
      current: cur,
      previous: prev,
      scoreDelta: {
        overall: diffNumber(cur.scores.overall, prev?.scores.overall),
        stability: diffNumber(cur.scores.stability, prev?.scores.stability),
        extensibility: diffNumber(cur.scores.extensibility, prev?.scores.extensibility),
        conformance: diffNumber(cur.scores.conformance, prev?.scores.conformance),
        maintainability: diffNumber(cur.scores.maintainability, prev?.scores.maintainability),
        scalability: diffNumber(cur.scores.scalability, prev?.scores.scalability),
      },
      addedCycles: prev ? cur.cycles.filter((c) => !prevCycles.has(c.key)) : [],
      removedCycles: prev ? prev.cycles.filter((c) => !curCycles.has(c.key)) : [],
      addedHubs: prev ? cur.hubs.filter((h) => !prevHubs.has(h.id)) : [],
      removedHubs: prev ? prev.hubs.filter((h) => !curHubs.has(h.id)) : [],
    };
  });
}

/** Compares as multisets: two equal findings in a file have one fingerprint, and removing one of them is a change. */
export function compare(findings: Finding[], baseline: Baseline, architecture?: LanguageArchitecture[]): Comparison {
  const key = (x: { language: string; fingerprint: string }) => `${x.language}\0${x.fingerprint}`;
  const before = new Map<string, Baseline["findings"]>();
  for (const entry of baseline.findings) before.set(key(entry), [...(before.get(key(entry)) ?? []), entry]);
  const added: Finding[] = [];
  let unchanged = 0;
  for (const finding of findings) {
    const left = before.get(key(finding));
    if (left?.length) {
      left.pop();
      unchanged++;
    } else {
      added.push(finding);
    }
  }
  const archDelta = architecture && baseline.architecture ? compareArchitecture(architecture, baseline.architecture) : undefined;
  return { added, removed: [...before.values()].flat(), unchanged, ...(archDelta ? { architecture: archDelta } : {}) };
}
