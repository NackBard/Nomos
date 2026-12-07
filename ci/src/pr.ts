// Compact Markdown summary for pull request comments (D-074): Score delta, new/gone module cycles,
// new blast-radius hubs and new high-confidence findings. Statistics and heuristics, never verdicts (D-021).
import type { Comparison, Finding, LanguageArchitectureDelta } from "./baseline.ts";
import { findingsOf } from "./baseline.ts";
import type { SkippedAnalyzer } from "./discover.ts";
import type { Translate } from "./l10n.ts";
import { findingText, translator } from "./l10n.ts";
import type { Run, RunFailure } from "./run.ts";
import type { LanguageArchitecture } from "./score.ts";

export const PrCommentMarker = "<!-- nomos-pr-comment -->";
const MaxPrFindings = 20;
const MaxPrHubs = 10;
const severityOrder = ["critical", "major", "minor", "info"];
const ordinal = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("\n", " ");

function formatScore(value: number | null, delta?: number | null): string {
  if (value === null) return "–";
  const base = String(Math.round(value * 10) / 10);
  if (delta === undefined || delta === null || delta === 0) return base;
  const sign = delta > 0 ? "+" : "";
  return `${base} (${sign}${Math.round(delta * 10) / 10})`;
}

function formatPct(share: number): string {
  return `${Math.round(share * 100)}%`;
}

function severityWord(value: string, t: Translate): string {
  const words: Record<string, string> = {
    critical: t("critical"),
    major: t("major"),
    minor: t("minor"),
    info: t("info"),
  };
  return words[value] ?? value;
}

function sortFindings(list: Finding[]): Finding[] {
  return [...list].sort((a, b) =>
    severityOrder.indexOf(a.severity) - severityOrder.indexOf(b.severity) ||
    ordinal(a.file, b.file) ||
    a.line - b.line ||
    ordinal(a.ruleId, b.ruleId) ||
    ordinal(a.message, b.message),
  );
}

export interface PrCommentInput {
  runs: Run[];
  architecture: LanguageArchitecture[];
  failures: RunFailure[];
  skipped?: SkippedAnalyzer[];
  comparison?: Comparison;
}

/** Renders a concise, deterministic PR comment with architectural delta and high-confidence new findings. */
export function renderPrComment(input: PrCommentInput, t: Translate = translator("en")): string {
  const { runs, architecture, failures, skipped = [], comparison } = input;
  const text = (f: Finding) => findingText(f.ruleId, f.template, f.message, t.locale);
  const deltaByLang = new Map<string, LanguageArchitectureDelta>((comparison?.architecture ?? []).map((d) => [d.language, d]));
  const allFindings = runs.flatMap(findingsOf);

  const highConfNew = sortFindings(
    (comparison ? comparison.added : allFindings).filter((f) => f.confidence === "high" && f.severity !== "info"),
  );
  const highConfNewByLang = new Map<string, number>();
  for (const f of highConfNew) highConfNewByLang.set(f.language, (highConfNewByLang.get(f.language) ?? 0) + 1);

  const out: string[] = [PrCommentMarker, `## ${t("Nomos — Architectural Summary")}`, ""];

  if (!architecture.length) {
    out.push(t("No supported source files were analyzed."), "");
  } else {
    const head = [
      t("Language"),
      t("Score"),
      t("Stability"),
      t("Extensibility"),
      t("Conformance"),
      t("Maintainability"),
      t("Scalability"),
      t("Cycles"),
      comparison ? t("New high-conf.") : t("High-conf."),
    ];
    out.push(`| ${head.join(" | ")} |`, `|${head.map(() => "---|").join("")}`);
    for (const arch of [...architecture].sort((a, b) => ordinal(a.language, b.language))) {
      const d = deltaByLang.get(arch.language);
      const cycleDelta = d ? d.addedCycles.length - d.removedCycles.length : 0;
      const cycleText = cycleDelta === 0
        ? String(arch.cycles.length)
        : `${arch.cycles.length} (${cycleDelta > 0 ? "+" : ""}${cycleDelta})`;
      const row = [
        arch.language,
        formatScore(arch.scores.overall, d?.scoreDelta.overall),
        formatScore(arch.scores.stability, d?.scoreDelta.stability),
        formatScore(arch.scores.extensibility, d?.scoreDelta.extensibility),
        formatScore(arch.scores.conformance, d?.scoreDelta.conformance),
        formatScore(arch.scores.maintainability, d?.scoreDelta.maintainability),
        formatScore(arch.scores.scalability, d?.scoreDelta.scalability),
        cycleText,
        String(highConfNewByLang.get(arch.language) ?? 0),
      ];
      out.push(`| ${row.map(cell).join(" | ")} |`);
    }
    out.push("");
  }

  // Module cycles section
  if (comparison?.architecture) {
    const addedCycles = comparison.architecture.flatMap((d) => d.addedCycles.map((c) => ({ lang: d.language, key: c.key })));
    const removedCycles = comparison.architecture.flatMap((d) => d.removedCycles.map((c) => ({ lang: d.language, key: c.key })));
    if (addedCycles.length || removedCycles.length) {
      out.push(`### ${t("Module cycles delta")}`, "");
      for (const c of addedCycles) out.push(`- \`+\` **${c.lang}**: \`${c.key}\``);
      for (const c of removedCycles) out.push(`- \`-\` **${c.lang}**: \`${c.key}\``);
      out.push("");
    }
  } else {
    const cycles = architecture.flatMap((a) => a.cycles.map((c) => ({ lang: a.language, key: c.key })));
    if (cycles.length) {
      out.push(`### ${t("Module cycles")}`, "");
      for (const c of cycles.slice(0, 10)) out.push(`- **${c.lang}**: \`${c.key}\``);
      out.push("");
    }
  }

  // Blast-radius hubs section
  if (comparison?.architecture) {
    const addedHubs = comparison.architecture.flatMap((d) => d.addedHubs.map((h) => ({ lang: d.language, hub: h })));
    if (addedHubs.length) {
      out.push(`### ${t("New high blast-radius hubs")}`, "");
      for (const { lang, hub } of addedHubs.slice(0, MaxPrHubs)) {
        const where = hub.file ? `${hub.file}${hub.line ? `:${hub.line}` : ""}` : hub.module;
        out.push(`- **${lang}** \`${hub.name}\` (\`${where}\`) — ${formatPct(hub.blastShare)} (${hub.blastRadius})`);
      }
      out.push("");
    }
  } else {
    const hubs = architecture.flatMap((a) => a.hubs.map((h) => ({ lang: a.language, hub: h })));
    if (hubs.length) {
      out.push(`### ${t("High blast-radius hubs")}`, "");
      for (const { lang, hub } of hubs.slice(0, MaxPrHubs)) {
        const where = hub.file ? `${hub.file}${hub.line ? `:${hub.line}` : ""}` : hub.module;
        out.push(`- **${lang}** \`${hub.name}\` (\`${where}\`) — ${formatPct(hub.blastShare)} (${hub.blastRadius})`);
      }
      out.push("");
    }
  }

  // New high-confidence findings
  if (highConfNew.length) {
    const title = comparison ? t("New high-confidence findings") : t("High-confidence findings");
    out.push(`### ${title}`, "");
    const head = [t("Severity"), t("Rule"), t("Place"), t("Message")];
    out.push(`| ${head.join(" | ")} |`, `|${head.map(() => "---|").join("")}`);
    for (const f of highConfNew.slice(0, MaxPrFindings)) {
      out.push(`| ${[severityWord(f.severity, t), f.ruleId, `\`${f.file}:${f.line}\``, text(f)].map(cell).join(" | ")} |`);
    }
    if (highConfNew.length > MaxPrFindings) {
      out.push("", t("Shown {0} of {1} high-confidence findings.", MaxPrFindings, highConfNew.length));
    }
    out.push("");
  }

  if (comparison) {
    out.push(t("Findings delta — New: {0}. Gone: {1}. Unchanged: {2}.", comparison.added.length, comparison.removed.length, comparison.unchanged), "");
  }

  if (skipped.length) {
    out.push(`> ${t("Skipped analyzers: {0}", skipped.map((s) => `${s.language} (${s.reason})`).join("; "))}`, "");
  }
  if (failures.length) {
    out.push(`> ${t("Analyzers that did not finish")}: ${failures.map((f) => `${f.language} (${f.message})`).join("; ")}`, "");
  }

  out.push(`_${t("Nomos reports statistics and heuristics, not verdicts.")}_`, "");
  return out.join("\n");
}
