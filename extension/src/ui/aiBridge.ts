/**
 * Bridge from Nomos UI surfaces (Inspector, Score, Graph, Code Actions) to VS Code Chat and external AI agents
 * via clipboard (Stage 26).
 */
import fs from "node:fs";
import path from "node:path";
import * as vscode from "vscode";
import type { AnalysisRun, Finding } from "../core/model";
import type { Translate } from "../core/l10n";
import type { CodeSnippet, GraphNodeInput, ScoreProblemInput } from "../core/aiContext";
import { buildFindingContext, buildGraphNodeContext, buildScoreProblemContext, extractSnippet } from "../core/aiContext";

function readSnippet(root: string, file: string | undefined, startLine?: number, endLine?: number): CodeSnippet | undefined {
  if (!file || !startLine) return undefined;
  try {
    const full = path.join(root, file);
    const content = fs.readFileSync(full, "utf8");
    return extractSnippet(content, file, startLine, endLine);
  } catch {
    return undefined;
  }
}

export async function copyMarkdownToClipboard(markdown: string, t: Translate): Promise<void> {
  await vscode.env.clipboard.writeText(markdown);
  void vscode.window.showInformationMessage(t("Copied Nomos AI context to clipboard."));
}

/**
 * Opens VS Code Chat pre-filled with a Nomos participant query. If Chat is not available in this editor,
 * falls back to copying the full structured context to the clipboard.
 */
export async function openAiChat(participant: "nomos-review" | "nomos-arch" | "nomos-perf", query: string, fallbackMarkdown: string, t: Translate): Promise<void> {
  try {
    await vscode.commands.executeCommand("workbench.action.chat.open", { query: `@${participant} ${query}` });
  } catch {
    await vscode.env.clipboard.writeText(fallbackMarkdown);
    void vscode.window.showInformationMessage(t("VS Code Chat is not available. Copied Nomos AI context to clipboard instead."));
  }
}

export async function copyFindingAiContext(run: AnalysisRun, finding: Finding, t: Translate): Promise<void> {
  const snippet = readSnippet(run.root, finding.file, finding.startLine, finding.endLine);
  const md = buildFindingContext(run, finding, snippet, t.locale);
  await copyMarkdownToClipboard(md, t);
}

export async function askAiAboutFinding(run: AnalysisRun, finding: Finding, t: Translate): Promise<void> {
  const snippet = readSnippet(run.root, finding.file, finding.startLine, finding.endLine);
  const md = buildFindingContext(run, finding, snippet, t.locale);
  const participant = finding.category === "algorithms" ? "nomos-perf"
    : finding.category === "design" || finding.category === "paradigms" ? "nomos-arch"
    : "nomos-review";
  const prompt = t("Explain {0} in {1}:{2} ({3}) and suggest a minimal refactoring.", finding.ruleId, finding.file, finding.startLine, finding.message);
  await openAiChat(participant, prompt, md, t);
}

export async function copyScoreProblemAiContext(run: AnalysisRun, problem: ScoreProblemInput, t: Translate): Promise<void> {
  const first = problem.locations?.find((l) => l.file);
  const snippet = readSnippet(run.root, first?.file, first?.line, first?.endLine);
  const md = buildScoreProblemContext(run, problem, snippet, t.locale);
  await copyMarkdownToClipboard(md, t);
}

export async function askAiAboutScoreProblem(run: AnalysisRun, problem: ScoreProblemInput, t: Translate): Promise<void> {
  const first = problem.locations?.find((l) => l.file);
  const snippet = readSnippet(run.root, first?.file, first?.line, first?.endLine);
  const md = buildScoreProblemContext(run, problem, snippet, t.locale);
  const prompt = t("Analyze the {0} problem in module {1} (−{2} pts) and suggest a refactoring plan.", problem.component, problem.name, problem.lost.toFixed(1));
  await openAiChat("nomos-arch", prompt, md, t);
}

export async function copyGraphNodeAiContext(run: AnalysisRun, node: GraphNodeInput, t: Translate): Promise<void> {
  const md = buildGraphNodeContext(run, node, t.locale);
  await copyMarkdownToClipboard(md, t);
}

export async function askAiAboutGraphNode(run: AnalysisRun, node: GraphNodeInput, t: Translate): Promise<void> {
  const md = buildGraphNodeContext(run, node, t.locale);
  const prompt = t("Analyze dependencies and coupling of {0} and suggest how to simplify them or break cycles.", node.id);
  await openAiChat("nomos-arch", prompt, md, t);
}
