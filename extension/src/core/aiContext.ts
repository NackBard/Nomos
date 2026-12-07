/**
 * Compact structured Markdown context builders for external AI agents and VS Code Chat (Stage 26).
 * Pure data transformations over Nomos facts, findings, and Score problems — no VS Code API dependency.
 */
import type { AnalysisRun, Finding } from "./model";
import type { Locale } from "./l10n";

export interface CodeSnippet {
  file: string;
  startLine: number;
  endLine: number;
  code: string;
}

export interface ScoreProblemInput {
  module: string;
  name: string;
  score: string;
  component: string;
  value: number;
  lost: number;
  inputs?: Record<string, unknown>;
  locations?: { label: string; detail?: string; file?: string; line?: number; endLine?: number }[];
}

export interface GraphNodeInput {
  id: string;
  role?: string;
  language?: string;
}

const MaxSnippetLines = 40;
const MaxEdgesListed = 15;
const MaxFindingsListed = 5;

/** Slices a compact numbered code window around `[startLine, endLine]` (1-based). */
export function extractSnippet(content: string, file: string, startLine: number, endLine?: number): CodeSnippet {
  const all = content.split(/\r?\n/);
  const s = Math.max(1, startLine);
  const e = Math.max(s, endLine ?? s);
  const padBefore = 3;
  const padAfter = 5;
  let from = Math.max(1, s - padBefore);
  let to = Math.min(all.length, e + padAfter);
  if (to - from + 1 > MaxSnippetLines) {
    from = Math.max(1, s - 2);
    to = Math.min(all.length, from + MaxSnippetLines - 1);
  }
  const numbered = all.slice(from - 1, to).map((line, i) => `${from + i}: ${line}`).join("\n");
  return { file, startLine: from, endLine: to, code: numbered };
}

function formatModuleMetrics(run: AnalysisRun, moduleId: string): string | undefined {
  const mod = run.facts.modules.find((m) => m.id === moduleId);
  if (!mod?.metrics) return undefined;
  const parts: string[] = [];
  if (mod.metrics.ca !== undefined) parts.push(`Ca=${mod.metrics.ca}`);
  if (mod.metrics.ce !== undefined) parts.push(`Ce=${mod.metrics.ce}`);
  if (mod.metrics.instability !== undefined && mod.metrics.instability !== null) parts.push(`I=${mod.metrics.instability.toFixed(2)}`);
  if (mod.metrics.abstractness !== undefined && mod.metrics.abstractness !== null) parts.push(`A=${mod.metrics.abstractness.toFixed(2)}`);
  if (mod.metrics.distance !== undefined && mod.metrics.distance !== null) parts.push(`D=${mod.metrics.distance.toFixed(2)}`);
  return parts.length ? parts.join(", ") : undefined;
}

function moduleLinksSummary(run: AnalysisRun, moduleId: string): { incoming: string[]; outgoing: string[] } {
  const incoming = new Set<string>();
  const outgoing = new Set<string>();
  for (const edge of run.facts.dependencies) {
    if (edge.from === moduleId && edge.to !== moduleId) outgoing.add(`${edge.to} (${edge.kind})`);
    if (edge.to === moduleId && edge.from !== moduleId) incoming.add(`${edge.from} (${edge.kind})`);
  }
  return {
    incoming: [...incoming].sort().slice(0, MaxEdgesListed),
    outgoing: [...outgoing].sort().slice(0, MaxEdgesListed),
  };
}

function isInCycle(run: AnalysisRun, id: string): boolean {
  return (run.facts.cycles ?? []).some((c) => c.members.includes(id));
}

/** Compact Markdown context for a single Nomos finding. */
export function buildFindingContext(
  run: AnalysisRun,
  finding: Finding,
  snippet?: CodeSnippet,
  locale: Locale = "en",
): string {
  const lines: string[] = [];
  lines.push(`# Nomos finding: ${finding.ruleId} — ${finding.ruleTitle}`);
  lines.push("");
  lines.push(`- **File:** \`${finding.file}:${finding.startLine}${finding.endLine > finding.startLine ? `-${finding.endLine}` : ""}\``);
  if (finding.module) lines.push(`- **Module:** \`${finding.module}\`${isInCycle(run, finding.module) ? " (in cycle)" : ""}`);
  lines.push(`- **Language:** ${run.language}`);
  lines.push(`- **Category:** ${finding.category} | **Severity:** ${finding.severity} | **Confidence:** ${finding.confidence}`);
  const metrics = finding.module ? formatModuleMetrics(run, finding.module) : undefined;
  if (metrics) lines.push(`- **Module metrics:** ${metrics}`);
  lines.push("");
  lines.push(`**Message:** ${finding.message}`);
  if (finding.explanation) {
    lines.push("");
    lines.push(`**Explanation:** ${finding.explanation}`);
  }
  if (snippet?.code) {
    lines.push("");
    lines.push(`**Code (\`${snippet.file}:${snippet.startLine}-${snippet.endLine}\`):**`);
    lines.push("```");
    lines.push(snippet.code);
    lines.push("```");
  }
  lines.push("");
  lines.push(locale === "ru"
    ? `Разбери первопричину этой находки и предложи минимальный безопасный рефакторинг (или объясни, когда уместнее подавить её директивой \`nomos-disable-next-line ${finding.ruleId}\`).`
    : `Explain the root cause of this finding and suggest a minimal, safe refactoring (or explain when suppressing it with \`nomos-disable-next-line ${finding.ruleId}\` is more appropriate).`);
  return lines.join("\n");
}

/** Compact Markdown context for a Nomos Score key problem. */
export function buildScoreProblemContext(
  run: AnalysisRun,
  problem: ScoreProblemInput,
  snippet?: CodeSnippet,
  locale: Locale = "en",
): string {
  const lines: string[] = [];
  lines.push(`# Nomos Score problem: ${problem.component} (−${problem.lost.toFixed(1)} pts)`);
  lines.push("");
  lines.push(`- **Module:** \`${problem.name}\` (\`${problem.module}\`)${isInCycle(run, problem.module) ? " — in cycle" : ""}`);
  lines.push(`- **Language:** ${run.language}`);
  lines.push(`- **Dimension:** ${problem.score} | **Component score:** ${Math.round(problem.value)}/100`);
  const metrics = formatModuleMetrics(run, problem.module);
  if (metrics) lines.push(`- **Module metrics:** ${metrics}`);
  if (problem.inputs && Object.keys(problem.inputs).length) {
    const summary = Object.entries(problem.inputs)
      .filter(([, v]) => v !== null && v !== undefined && typeof v !== "object")
      .map(([k, v]) => `${k}=${typeof v === "number" ? Number(v.toFixed(2)) : String(v)}`)
      .join(", ");
    if (summary) lines.push(`- **Inputs:** ${summary}`);
  }
  if (problem.locations?.length) {
    lines.push("");
    lines.push("**Top locations:**");
    for (const loc of problem.locations.slice(0, 8)) {
      const place = loc.file ? ` (\`${loc.file}${loc.line ? `:${loc.line}` : ""}\`)` : "";
      const detail = loc.detail ? ` — ${loc.detail}` : "";
      lines.push(`- ${loc.label}${detail}${place}`);
    }
  }
  const links = moduleLinksSummary(run, problem.module);
  if (links.incoming.length || links.outgoing.length) {
    lines.push("");
    if (links.outgoing.length) lines.push(`**Depends on (${links.outgoing.length}):** ${links.outgoing.join(", ")}`);
    if (links.incoming.length) lines.push(`**Depended on by (${links.incoming.length}):** ${links.incoming.join(", ")}`);
  }
  if (snippet?.code) {
    lines.push("");
    lines.push(`**Code (\`${snippet.file}:${snippet.startLine}-${snippet.endLine}\`):**`);
    lines.push("```");
    lines.push(snippet.code);
    lines.push("```");
  }
  lines.push("");
  lines.push(locale === "ru"
    ? "Предложи конкретный план рефакторинга для этой архитектурной проблемы и снижения потерь баллов."
    : "Suggest a concrete refactoring plan to address this architectural issue and recover the lost score points.");
  return lines.join("\n");
}

/** Compact Markdown context for a node selected on the dependency graph. */
export function buildGraphNodeContext(
  run: AnalysisRun,
  node: GraphNodeInput,
  locale: Locale = "en",
): string {
  const lines: string[] = [];
  const role = node.role ?? "node";
  lines.push(`# Nomos dependency ${role}: ${node.id}`);
  lines.push("");
  lines.push(`- **Language:** ${run.language}`);
  const inCycle = isInCycle(run, node.id);
  if (inCycle) lines.push(`- **Cycle:** participates in a dependency cycle`);
  const modMetrics = formatModuleMetrics(run, node.id);
  if (modMetrics) {
    lines.push(`- **Module metrics:** ${modMetrics}`);
  } else {
    const type = run.facts.types.find((t) => t.id === node.id);
    if (type) {
      if (type.location) {
        const range = type.location.endLine && type.location.endLine > type.location.startLine
          ? `${type.location.startLine}-${type.location.endLine}`
          : String(type.location.startLine);
        lines.push(`- **File:** \`${type.location.file}:${range}\``);
      }
      lines.push(`- **Module:** \`${type.module}\``);
      const m = type.metrics;
      if (m) {
        const parts = [
          m.wmc !== undefined && m.wmc !== null ? `WMC=${m.wmc}` : undefined,
          m.cbo !== undefined && m.cbo !== null ? `CBO=${m.cbo}` : undefined,
          m.lcom4 !== undefined && m.lcom4 !== null ? `LCOM4=${m.lcom4}` : undefined,
          m.dit !== undefined && m.dit !== null ? `DIT=${m.dit}` : undefined,
        ].filter(Boolean);
        if (parts.length) lines.push(`- **Type metrics:** ${parts.join(", ")}`);
      }
    }
  }
  const links = moduleLinksSummary(run, node.id);
  if (links.outgoing.length) {
    lines.push("");
    lines.push(`**Outgoing dependencies (${links.outgoing.length}):** ${links.outgoing.join(", ")}`);
  }
  if (links.incoming.length) {
    lines.push("");
    lines.push(`**Incoming dependencies (${links.incoming.length}):** ${links.incoming.join(", ")}`);
  }
  const relatedFindings = run.findings.filter((f) => f.module === node.id || f.entity === node.id).slice(0, MaxFindingsListed);
  if (relatedFindings.length) {
    lines.push("");
    lines.push(`**Findings (${relatedFindings.length}):**`);
    for (const f of relatedFindings) {
      lines.push(`- \`${f.ruleId}\` (\`${f.file}:${f.startLine}\`): ${f.message}`);
    }
  }
  lines.push("");
  lines.push(locale === "ru"
    ? "Проанализируй связность и зависимости этого узла; предложи, как уменьшить зацепление или разорвать цикл, если он есть."
    : "Analyze the coupling and dependencies of this node and suggest how to reduce coupling or break cycles if present.");
  return lines.join("\n");
}
