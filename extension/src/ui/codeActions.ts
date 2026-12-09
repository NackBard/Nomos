/**
 * Quick Fix Code Actions for Nomos diagnostics (Stage 26):
 * - Suppress a finding via `nomos-disable-next-line <ruleId>` (spec/suppressions.md) using VS Code's own language
 *   configuration so zero language names or extensions appear in the core extension.
 * - Jump to the module on the dependency graph or in Nomos Score.
 * - Copy AI context or ask a Nomos AI chat participant about the finding.
 */
import fs from "node:fs";
import path from "node:path";
import * as vscode from "vscode";
import type { AnalysisRun, Finding } from "../core/model";
import type { Translate } from "../core/l10n";
import { fileContext } from "../core/views";
import { aiButtonVisibility } from "./aiAvailability";
import { inferCommentSyntax, planDisableNextLine } from "../core/actions";
import type { CommentSyntax } from "../core/actions";

const commentSyntaxCache = new Map<string, CommentSyntax | null>();

function stripJsonComments(raw: string): string {
  // Strip block and line comments outside string literals so language-configuration.json parses cleanly.
  let out = "";
  let inString = false;
  let escape = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === "\"") inString = false;
      continue;
    }
    if (ch === "\"") {
      inString = true;
      out += ch;
    } else if (ch === "/" && next === "/") {
      while (i < raw.length && raw[i] !== "\n") i++;
      out += "\n";
    } else if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i++;
    } else {
      out += ch;
    }
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function commentSyntaxForLanguage(languageId: string): CommentSyntax | undefined {
  if (commentSyntaxCache.has(languageId)) return commentSyntaxCache.get(languageId) ?? undefined;
  for (const ext of vscode.extensions.all) {
    const languages = (ext.packageJSON as { contributes?: { languages?: { id?: string; configuration?: string }[] } } | undefined)?.contributes?.languages;
    if (!Array.isArray(languages)) continue;
    for (const lang of languages) {
      if (lang.id !== languageId || !lang.configuration) continue;
      try {
        const cfgPath = path.join(ext.extensionPath, lang.configuration);
        if (!fs.existsSync(cfgPath)) continue;
        const parsed = JSON.parse(stripJsonComments(fs.readFileSync(cfgPath, "utf8"))) as {
          comments?: { lineComment?: string; blockComment?: [string, string] };
        };
        const line = typeof parsed.comments?.lineComment === "string" && parsed.comments.lineComment.trim()
          ? parsed.comments.lineComment.trim()
          : undefined;
        const block = Array.isArray(parsed.comments?.blockComment) && parsed.comments.blockComment.length === 2
          ? parsed.comments.blockComment
          : undefined;
        if (line || block) {
          const found: CommentSyntax = { line, block };
          commentSyntaxCache.set(languageId, found);
          return found;
        }
      } catch {
        // Ignore malformed third-party language configurations and keep searching.
      }
    }
  }
  commentSyntaxCache.set(languageId, null);
  return undefined;
}

function ruleIdOf(diagnostic: vscode.Diagnostic): string | undefined {
  if (typeof diagnostic.code === "string") return diagnostic.code;
  if (diagnostic.code && typeof diagnostic.code === "object" && "value" in diagnostic.code) {
    return String(diagnostic.code.value);
  }
  return undefined;
}

function findMatchingFinding(runs: AnalysisRun[], filePath: string, ruleId: string, lineZeroBased: number): { run: AnalysisRun; finding: Finding } | undefined {
  const targetLine = lineZeroBased + 1;
  for (const run of runs) {
    const rel = path.relative(run.root, filePath).replaceAll("\\", "/");
    if (rel.startsWith("..")) continue;
    const match = run.findings.find((f) => f.file === rel && f.ruleId === ruleId && f.startLine === targetLine)
      ?? run.findings.find((f) => f.file === rel && f.ruleId === ruleId);
    if (match) return { run, finding: match };
  }
  return undefined;
}

export class NomosCodeActionProvider implements vscode.CodeActionProvider {
  static readonly providedCodeActionKinds = [vscode.CodeActionKind.QuickFix];

  constructor(
    private readonly runs: () => AnalysisRun[],
    private readonly t: Translate,
  ) {}

  provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range | vscode.Selection,
    context: vscode.CodeActionContext,
  ): vscode.CodeAction[] {
    const nomosDiagnostics = context.diagnostics.filter((d) => d.source === "nomos");
    if (!nomosDiagnostics.length) return [];

    const t = this.t;
    const allRuns = this.runs();
    const lines = document.getText().split(/\r?\n/);
    const syntax = commentSyntaxForLanguage(document.languageId) ?? inferCommentSyntax(lines);
    const actions: vscode.CodeAction[] = [];
    const seenRules = new Set<string>();

    for (const diagnostic of nomosDiagnostics) {
      const ruleId = ruleIdOf(diagnostic);
      if (!ruleId) continue;
      const key = `${ruleId}:${diagnostic.range.start.line}`;
      if (seenRules.has(key)) continue;
      seenRules.add(key);

      const planned = planDisableNextLine(lines, diagnostic.range.start.line, ruleId, syntax);
      if (planned) {
        const suppress = new vscode.CodeAction(
          t("Nomos: Suppress {0} on this line", ruleId),
          vscode.CodeActionKind.QuickFix,
        );
        suppress.diagnostics = [diagnostic];
        const edit = new vscode.WorkspaceEdit();
        if (planned.replace) {
          const lineRange = document.lineAt(planned.line).range;
          edit.replace(document.uri, lineRange, planned.text);
        } else {
          edit.insert(document.uri, new vscode.Position(planned.line, 0), planned.text);
        }
        suppress.edit = edit;
        actions.push(suppress);
      }

      const matched = findMatchingFinding(allRuns, document.uri.fsPath, ruleId, diagnostic.range.start.line);
      const ai = aiButtonVisibility();
      if (matched && (ai.askAi || ai.copyAi)) {
        if (ai.askAi) {
          const ask = new vscode.CodeAction(
            t("Nomos: Ask AI about {0}", ruleId),
            vscode.CodeActionKind.QuickFix,
          );
          ask.diagnostics = [diagnostic];
          ask.command = {
            command: "nomos.askAiFinding",
            title: ask.title,
            arguments: [matched],
          };
          actions.push(ask);
        }

        if (ai.copyAi) {
          const copy = new vscode.CodeAction(
            t("Nomos: Copy AI context for {0}", ruleId),
            vscode.CodeActionKind.QuickFix,
          );
          copy.diagnostics = [diagnostic];
          copy.command = {
            command: "nomos.copyAiFinding",
            title: copy.title,
            arguments: [matched],
          };
          actions.push(copy);
        }
      }
    }

    const ctx = fileContext(allRuns, (root) => path.relative(root, document.uri.fsPath));
    if (ctx?.module) {
      const target = { language: ctx.run.language, root: ctx.run.root, module: ctx.module.id };
      const graphAction = new vscode.CodeAction(t("Nomos: Show module on graph"), vscode.CodeActionKind.QuickFix);
      graphAction.diagnostics = nomosDiagnostics;
      graphAction.command = { command: "nomos.revealInGraph", title: graphAction.title, arguments: [target] };
      actions.push(graphAction);

      const scoreAction = new vscode.CodeAction(t("Nomos: Open module in Score"), vscode.CodeActionKind.QuickFix);
      scoreAction.diagnostics = nomosDiagnostics;
      scoreAction.command = { command: "nomos.openModuleScore", title: scoreAction.title, arguments: [target] };
      actions.push(scoreAction);
    }

    return actions;
  }
}
