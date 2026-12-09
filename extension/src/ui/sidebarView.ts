import { randomBytes } from "node:crypto";
import path from "node:path";
import * as vscode from "vscode";
import type { RunDelta } from "../core/cache";
import type { DetectedPack } from "../core/bundle";
import type { Locale, Translate } from "../core/l10n";
import type { AnalysisRun, Finding } from "../core/model";
import { confidenceText, fileContext, formatMetrics } from "../core/views";
import { changes as gitChanges } from "../ai/core/git";
import { aiButtonVisibility } from "./aiAvailability";

const ordinal = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export interface SidebarFindingItem {
  root: string;
  language: string;
  file: string;
  shortFile: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  ruleId: string;
  ruleTitle: string;
  category: string;
  level: Finding["level"];
  severity: string;
  confidence: Finding["confidence"];
  confidenceLabel: string;
  message: string;
  explanation: string;
  module: string;
  inGitChanges: boolean;
}

export interface SidebarFileInfo {
  file: string;
  name: string;
  language: string;
  root: string;
  module?: string;
  moduleName?: string;
  moduleMetrics?: string;
  loc: number;
  types: number;
  functions: number;
  inCycle: boolean;
  findings: SidebarFindingItem[];
}

export interface SidebarOnboarding {
  packs: DetectedPack[];
}

export interface SidebarPayload {
  analyzed: boolean;
  stale: boolean;
  hasScore: boolean;
  gitAvailable: boolean;
  onboarding?: SidebarOnboarding;
  delta?: { added: number; resolved: number };
  currentFile?: SidebarFileInfo;
  findings: SidebarFindingItem[];
  strings: Record<string, string>;
}

export interface SidebarCallbacks {
  onAnalyze(): void;
  onAnalyzeChanged(): void;
  onShowGraph(): void;
  onRevealInGraph(target: { language: string; root: string; module: string }): void;
  onOpenScore(target: { language: string; root: string; module: string }): void;
  onCopyAiFinding(item: SidebarFindingItem): void;
  onAskAiFinding(item: SidebarFindingItem): void;
  onInstallPack(packId: string): void;
}

function shortPath(file: string): string {
  const parts = file.split("/");
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : file;
}

function toItem(run: AnalysisRun, f: Finding, t: Translate, changedFiles?: Set<string>): SidebarFindingItem {
  return {
    root: run.root,
    language: run.language,
    file: f.file,
    shortFile: shortPath(f.file),
    startLine: f.startLine,
    startColumn: f.startColumn,
    endLine: f.endLine,
    endColumn: f.endColumn,
    ruleId: f.ruleId,
    ruleTitle: f.ruleTitle,
    category: f.category,
    level: f.level,
    severity: f.severity,
    confidence: f.confidence,
    confidenceLabel: confidenceText(f.confidence, t),
    message: f.message,
    explanation: f.explanation,
    module: f.module,
    inGitChanges: changedFiles?.has(f.file) ?? false,
  };
}

function collectGitChangedFiles(runs: AnalysisRun[]): { available: boolean; byRoot: Map<string, Set<string>> } {
  const byRoot = new Map<string, Set<string>>();
  let available = false;
  const base = vscode.workspace.getConfiguration("nomos").get<string>("ai.base", "").trim() || undefined;
  const seen = new Set<string>();
  for (const run of runs) {
    if (seen.has(run.root)) continue;
    seen.add(run.root);
    try {
      const diff = gitChanges(run.root, base);
      available = true;
      byRoot.set(run.root, new Set(diff.files.map((f) => f.file)));
    } catch {
      // Not a git repository or git is unavailable: hide the Git filter gracefully.
    }
  }
  return { available, byRoot };
}

function sidebarHtml(nonce: string, scriptUri: string, locale: Locale): string {
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">
  :root {
    --card: color-mix(in srgb, var(--vscode-sideBar-background) 88%, var(--vscode-foreground) 12%);
    --card-2: color-mix(in srgb, var(--vscode-sideBar-background) 94%, var(--vscode-foreground) 6%);
    --line: color-mix(in srgb, var(--vscode-foreground) 12%, transparent);
    --err: var(--vscode-errorForeground, #e66767);
    --warn: var(--vscode-editorWarning-foreground, #e0a020);
    --info: var(--vscode-editorInfo-foreground, #3b8eea);
    --ok: #2bb39a;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; color: var(--vscode-foreground); background: transparent; font: 12px/1.45 var(--vscode-font-family, system-ui, sans-serif); }
  #app { padding: 8px 10px 24px; display: flex; flex-direction: column; gap: 10px; }
  .empty-card { background: var(--card-2); border: 1px solid var(--line); border-radius: 8px; padding: 14px 12px; display: flex; flex-direction: column; gap: 10px; }
  .empty-card p { margin: 0; color: var(--vscode-descriptionForeground); }
  .pack-section { display: flex; flex-direction: column; gap: 6px; padding-top: 4px; border-top: 1px solid var(--line); }
  .pack-title { font-size: 11px; font-weight: 600; color: var(--vscode-foreground); }
  .pack-list { display: flex; flex-direction: column; gap: 5px; }
  .pack-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 7px; border-radius: 6px; background: color-mix(in srgb, var(--vscode-sideBar-background) 60%, transparent); border: 1px solid var(--line); }
  .pack-langs { font-weight: 500; font-size: 11.5px; word-break: break-word; }
  .pack-ready { font-size: 10.5px; font-weight: 600; color: var(--ok); flex-shrink: 0; }
  .btn-xs { padding: 2px 7px; font-size: 10.5px; border-radius: 5px; flex-shrink: 0; }
  .btn { border: 0; border-radius: 6px; padding: 6px 10px; font: inherit; font-weight: 500; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 5px; transition: filter .12s ease; }
  .btn:hover { filter: brightness(1.08); }
  .btn-primary { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
  .btn-secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); padding: 4px 8px; font-size: 11px; }
  .file-card { background: var(--card-2); border: 1px solid var(--line); border-radius: 8px; padding: 10px; display: flex; flex-direction: column; gap: 8px; }
  .file-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 6px; }
  .file-name { font-weight: 600; font-size: 13px; word-break: break-word; }
  .file-sub { font-size: 11px; color: var(--vscode-descriptionForeground); word-break: break-word; margin-top: 1px; }
  .lang-badge { flex-shrink: 0; font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; padding: 2px 6px; border-radius: 999px; background: color-mix(in srgb, var(--vscode-foreground) 12%, transparent); color: var(--vscode-foreground); }
  .cycle-banner { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 5px 8px; border-radius: 6px; font-size: 11px; font-weight: 500;
    background: color-mix(in srgb, var(--err) 14%, transparent); color: var(--err); border: 1px solid color-mix(in srgb, var(--err) 35%, transparent); cursor: pointer; }
  .cycle-banner:hover { background: color-mix(in srgb, var(--err) 22%, transparent); }
  .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
  .stat { background: color-mix(in srgb, var(--vscode-sideBar-background) 60%, transparent); border: 1px solid var(--line); border-radius: 6px; padding: 5px 6px; text-align: center; }
  .stat-val { font-size: 14px; font-weight: 600; font-variant-numeric: tabular-nums; line-height: 1.2; }
  .stat-lbl { font-size: 10px; color: var(--vscode-descriptionForeground); }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; }
  .stale-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 8px; border-radius: 6px; font-size: 11px;
    background: color-mix(in srgb, var(--warn) 14%, transparent); border: 1px solid color-mix(in srgb, var(--warn) 30%, transparent); }
  .tabs { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; background: var(--card-2); padding: 3px; border-radius: 7px; border: 1px solid var(--line); }
  .tab { border: 0; border-radius: 5px; padding: 5px 6px; font: inherit; font-size: 11px; font-weight: 500; cursor: pointer; background: transparent; color: var(--vscode-descriptionForeground); display: flex; align-items: center; justify-content: center; gap: 5px; }
  .tab.active { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  .tab-count { font-size: 10px; font-variant-numeric: tabular-nums; padding: 0 5px; border-radius: 999px; background: color-mix(in srgb, currentColor 16%, transparent); }
  .delta-bar { display: flex; gap: 8px; font-size: 11px; font-variant-numeric: tabular-nums; color: var(--vscode-descriptionForeground); padding: 0 2px; }
  .delta-add { color: var(--err); font-weight: 600; }
  .delta-fix { color: var(--ok); font-weight: 600; }
  .controls { display: flex; flex-direction: column; gap: 6px; }
  .search { width: 100%; padding: 5px 8px; border-radius: 6px; font: inherit; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--line)); outline: none; }
  .search:focus { border-color: var(--vscode-focusBorder); }
  .filter-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
  .pill { border: 1px solid var(--line); border-radius: 999px; padding: 2px 8px; font: inherit; font-size: 11px; background: transparent; color: var(--vscode-descriptionForeground); cursor: pointer; }
  .pill.active { background: color-mix(in srgb, var(--vscode-button-background) 22%, transparent); border-color: var(--vscode-button-background); color: var(--vscode-foreground); font-weight: 500; }
  .group-select { margin-left: auto; font: inherit; font-size: 11px; padding: 2px 6px; border-radius: 5px; color: var(--vscode-dropdown-foreground); background: var(--vscode-dropdown-background); border: 1px solid var(--vscode-dropdown-border, var(--line)); }
  .list { display: flex; flex-direction: column; gap: 6px; }
  .group-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 4px 4px 2px; font-size: 11px; font-weight: 600; color: var(--vscode-descriptionForeground); cursor: pointer; user-select: none; }
  .group-head:hover { color: var(--vscode-foreground); }
  .group-items { display: flex; flex-direction: column; gap: 6px; }
  .finding { position: relative; background: var(--card-2); border: 1px solid var(--line); border-left: 3px solid var(--info); border-radius: 7px; padding: 7px 9px; cursor: pointer; display: flex; flex-direction: column; gap: 4px; transition: background .12s ease, border-color .12s ease; }
  .finding:hover { background: var(--vscode-list-hoverBackground); }
  .finding.level-error { border-left-color: var(--err); }
  .finding.level-warning { border-left-color: var(--warn); }
  .finding.level-note { border-left-color: var(--info); }
  .finding-top { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
  .rule-id { font-family: var(--vscode-editor-font-family, monospace); font-size: 10px; font-weight: 600; padding: 1px 5px; border-radius: 4px; background: color-mix(in srgb, var(--vscode-foreground) 10%, transparent); }
  .rule-title { font-size: 11px; color: var(--vscode-descriptionForeground); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0; }
  .conf { font-size: 10px; color: var(--vscode-descriptionForeground); }
  .finding-msg { font-size: 12px; color: var(--vscode-foreground); word-break: break-word; }
  .finding-exp { font-size: 11px; color: var(--vscode-descriptionForeground); border-top: 1px solid var(--line); padding-top: 4px; margin-top: 2px; word-break: break-word; }
  .finding-foot { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11px; color: var(--vscode-descriptionForeground); }
  .finding-loc { font-family: var(--vscode-editor-font-family, monospace); font-size: 10.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .foot-actions { display: inline-flex; align-items: center; gap: 8px; flex-shrink: 0; }
  .why-btn { border: 0; background: transparent; color: var(--vscode-textLink-foreground); font: inherit; font-size: 10.5px; padding: 0; cursor: pointer; flex-shrink: 0; }
  .why-btn:hover { text-decoration: underline; }
  .show-more { width: 100%; margin-top: 4px; }
  .muted { color: var(--vscode-descriptionForeground); font-size: 12px; text-align: center; padding: 14px 8px; }
</style>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

export class SidebarViewProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private payload: SidebarPayload | undefined;
  private gitByRoot = new Map<string, Set<string>>();

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly locale: Locale,
    private readonly callbacks: SidebarCallbacks,
  ) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    const media = vscode.Uri.joinPath(this.extensionUri, "media");
    webviewView.webview.options = { enableScripts: true, localResourceRoots: [media] };
    const scriptUri = webviewView.webview.asWebviewUri(vscode.Uri.joinPath(media, "sidebar.js")).toString();
    webviewView.webview.html = sidebarHtml(randomBytes(16).toString("hex"), scriptUri, this.locale);
    webviewView.webview.onDidReceiveMessage(async (msg: {
      type: string;
      root?: string;
      file?: string;
      startLine?: number;
      startColumn?: number;
      endLine?: number;
      endColumn?: number;
      language?: string;
      module?: string;
      finding?: SidebarFindingItem;
      packId?: string;
    }) => {
      if (msg.type === "ready") {
        this.push();
      } else if (msg.type === "analyze") {
        this.callbacks.onAnalyze();
      } else if (msg.type === "analyzeChanged") {
        this.callbacks.onAnalyzeChanged();
      } else if (msg.type === "showGraph") {
        this.callbacks.onShowGraph();
      } else if (msg.type === "revealInGraph" && msg.language && msg.root && msg.module) {
        this.callbacks.onRevealInGraph({ language: msg.language, root: msg.root, module: msg.module });
      } else if (msg.type === "openScore" && msg.language && msg.root && msg.module) {
        this.callbacks.onOpenScore({ language: msg.language, root: msg.root, module: msg.module });
      } else if (msg.type === "copyAi" && msg.finding) {
        this.callbacks.onCopyAiFinding(msg.finding);
      } else if (msg.type === "askAi" && msg.finding) {
        this.callbacks.onAskAiFinding(msg.finding);
      } else if (msg.type === "installPack" && msg.packId) {
        this.callbacks.onInstallPack(msg.packId);
      } else if (msg.type === "open" && msg.root && msg.file) {
        const uri = vscode.Uri.file(path.join(msg.root, msg.file));
        const doc = await vscode.workspace.openTextDocument(uri);
        const sLine = Math.min(Math.max((msg.startLine ?? 1) - 1, 0), Math.max(doc.lineCount - 1, 0));
        const eLine = Math.min(Math.max((msg.endLine ?? msg.startLine ?? 1) - 1, sLine), Math.max(doc.lineCount - 1, 0));
        const range = new vscode.Range(sLine, Math.max((msg.startColumn ?? 1) - 1, 0), eLine, doc.lineAt(eLine).text.length);
        const editor = await vscode.window.showTextDocument(doc, { selection: range, preview: true });
        editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
      }
    });
    webviewView.onDidDispose(() => (this.view = undefined));
    this.push();
  }

  private buildCurrentFile(runs: AnalysisRun[], activeFile: string | undefined, t: Translate): SidebarFileInfo | undefined {
    const ctx = activeFile && runs.length ? fileContext(runs, (root) => path.relative(root, activeFile)) : undefined;
    if (!ctx) return undefined;
    return {
      file: ctx.file,
      name: path.basename(ctx.file),
      language: ctx.run.language,
      root: ctx.run.root,
      module: ctx.module?.id,
      moduleName: ctx.module?.name,
      moduleMetrics: ctx.module ? formatMetrics(ctx.module.metrics, undefined, t) : undefined,
      loc: ctx.loc ?? 0,
      types: ctx.types,
      functions: ctx.functions,
      inCycle: ctx.inCycle,
      findings: ctx.findings.map((f) => toItem(ctx.run, f, t, this.gitByRoot.get(ctx.run.root))),
    };
  }

  /** Lightweight update on active editor switch: sends only currentFile without re-running git or resending all findings. */
  updateCurrentFile(runs: AnalysisRun[], activeFile: string | undefined, t: Translate): void {
    if (!this.payload) return;
    const currentFile = this.buildCurrentFile(runs, activeFile, t);
    this.payload = { ...this.payload, currentFile };
    if (this.view) {
      void this.view.webview.postMessage({ type: "sidebar:file", currentFile });
    }
  }

  update(
    runs: AnalysisRun[],
    activeFile: string | undefined,
    deltas: RunDelta[],
    stale: boolean,
    hasScore: boolean,
    t: Translate,
    onboarding?: SidebarOnboarding,
  ): void {
    const git = runs.length ? collectGitChangedFiles(runs) : { available: false, byRoot: new Map<string, Set<string>>() };
    this.gitByRoot = git.byRoot;
    const currentFile = this.buildCurrentFile(runs, activeFile, t);

    const allFindings = runs
      .flatMap((run) => run.findings.map((f) => toItem(run, f, t, git.byRoot.get(run.root))))
      .sort((a, b) => ordinal(a.file, b.file) || a.startLine - b.startLine || ordinal(a.ruleId, b.ruleId));

    const findingsDelta = deltas.reduce((sum, d) => sum + d.findingsDelta, 0);
    const added = findingsDelta > 0 ? findingsDelta : 0;
    const resolved = findingsDelta < 0 ? -findingsDelta : 0;

    this.payload = {
      analyzed: runs.length > 0,
      stale,
      hasScore,
      gitAvailable: git.available,
      onboarding,
      delta: deltas.length ? { added, resolved } : undefined,
      currentFile,
      findings: allFindings,
      strings: {
        welcome: t("Nomos runs nothing until you ask. Analyze the workspace to see metrics, findings and the dependency graph."),
        detectedLanguages: t("Detected in this workspace:"),
        packReady: t("Ready"),
        install: t("Install"),
        installPacksHint: t("Install a language pack above to analyze its files."),
        analyze: t("Analyze Workspace"),
        updateChanged: t("Update changed"),
        staleNotice: t("Files changed since last analysis"),
        openFileHint: t("Open a file from the analyzed workspace to see its metrics and findings."),
        inCycle: t("In a module cycle"),
        showOnGraph: t("Show on graph"),
        openScore: t("Open in Score"),
        graph: t("Graph"),
        loc: t("LOC"),
        types: t("Types"),
        functions: t("Functions"),
        tabFile: t("This file"),
        tabAll: t("All findings"),
        searchPlaceholder: t("Search findings, files, rules…"),
        all: t("All"),
        errors: t("Errors"),
        warnings: t("Warnings"),
        notes: t("Notes"),
        highMedConfidence: t("High + medium"),
        gitChangesOnly: t("Git changes"),
        showInfoPatterns: t("Info ({0})"),
        groupFile: t("By file"),
        groupModule: t("By module"),
        groupRule: t("By rule"),
        groupCategory: t("By category"),
        noFileFindings: t("No findings in this file."),
        noFindings: t("No findings match the filter."),
        why: t("Why?"),
        hideWhy: t("Hide"),
        copyAi: aiButtonVisibility().copyAi ? t("AI context") : "",
        askAi: aiButtonVisibility().askAi ? t("Ask AI") : "",
        copyAiTip: t("Copy compact structured context for any AI agent"),
        askAiTip: t("Open VS Code Chat with Nomos AI assistant"),
        added: t("+{0} new"),
        resolved: t("−{0} resolved"),
        showMore: t("Show more ({0} remaining)"),
      },
    };
    this.push();
  }

  private push(): void {
    if (!this.view || !this.payload) return;
    void this.view.webview.postMessage({ type: "sidebar:data", data: this.payload });
  }
}
