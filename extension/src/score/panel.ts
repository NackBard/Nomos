// Integrated Nomos Score dashboard panel (D-065, D-072): runs inside the core extension over its live runs and deltas.
import { randomBytes } from "node:crypto";
import path from "node:path";
import * as vscode from "vscode";
import type { ModuleView, SystemView } from "./core/dashboard";
import { moduleOfTarget, moduleView, systemView } from "./core/dashboard";
import type { Locale, Translate } from "./core/l10n";
import type { AnalysisRun as ScoreRun } from "./core/model";
import { ordinal } from "./core/model";
import type { Analysis } from "./core/score";
import { analyse } from "./core/score";
import { scorePage } from "./ui/page";
import { scoreStrings } from "./ui/strings";
import type { AnalysisRun as CoreRun } from "../core/model";
import { analyzeArchitecture, resolveArchitecturePattern, resolveLayerRules } from "../core/architecture";
import type { ArchitectureReport } from "../core/architecture";
import type { ScoreProblemInput } from "../core/aiContext";
import { askAiAboutArchitecture, askAiAboutScoreProblem, copyArchitectureAiContext, copyScoreProblemAiContext } from "../ui/aiBridge";
import { aiButtonVisibility } from "../ui/aiAvailability";

const PanelType = "nomos.scoreDashboard";

export interface ScoreInspectTarget { language?: string; root?: string; role?: string; id?: string }

type Shown = { view: "system" } | { view: "module"; module: string; selected?: string };

export interface ScorePanelHost {
  extensionUri: vscode.Uri;
  locale: Locale;
  t: Translate;
  runs(): CoreRun[];
  previousRuns(): CoreRun[];
  analyze(): Promise<void>;
  revealInGraph(target: { language: string; module: string }): Promise<void>;
}

function toScoreRun(run: CoreRun): ScoreRun {
  return {
    language: run.language,
    root: run.root,
    facts: run.facts as unknown as ScoreRun["facts"],
    findings: run.findings.map((f) => ({
      ruleId: f.ruleId,
      category: f.category,
      severity: f.severity,
      confidence: f.confidence,
      message: f.message,
      file: f.file,
      startLine: f.startLine,
      endLine: f.endLine,
      module: f.module,
      entity: f.entity,
    })),
  };
}

export class ScorePanel {
  private panel: vscode.WebviewPanel | undefined;
  private shown: Shown = { view: "system" };
  private runIndex = 0;
  private coreRuns: CoreRun[] = [];
  private prevCoreRuns: CoreRun[] = [];
  private runs: ScoreRun[] = [];
  private readonly scoreRunCache = new WeakMap<CoreRun, ScoreRun>();
  private readonly analysisCache = new WeakMap<CoreRun, Analysis>();
  private lastArchReport: ArchitectureReport | undefined;
  private stale = false;

  constructor(private readonly host: ScorePanelHost) {}

  /** Reloads data from the core after an analysis finishes. */
  refresh(): void {
    this.load();
    this.send();
  }

  private scoreRunFor(core: CoreRun): ScoreRun {
    let cached = this.scoreRunCache.get(core);
    if (!cached) {
      cached = toScoreRun(core);
      this.scoreRunCache.set(core, cached);
    }
    return cached;
  }

  private analyseCore(core: CoreRun): Analysis {
    let cached = this.analysisCache.get(core);
    if (!cached) {
      cached = analyse(this.scoreRunFor(core));
      this.analysisCache.set(core, cached);
    }
    return cached;
  }

  private load(): void {
    this.coreRuns = [...this.host.runs()].sort((a, b) => ordinal(a.language, b.language) || ordinal(a.root, b.root));
    this.prevCoreRuns = this.host.previousRuns();
    this.runs = this.coreRuns.map((r) => this.scoreRunFor(r));
    if (this.runIndex >= this.runs.length) this.runIndex = 0;
  }

  private analysisOf(index: number): Analysis | undefined {
    const core = this.coreRuns[index];
    return core ? this.analyseCore(core) : undefined;
  }

  private previousOf(index: number): Analysis | undefined {
    const core = this.coreRuns[index];
    if (!core) return undefined;
    const match = this.prevCoreRuns.find((p) => p.language === core.language && p.root === core.root);
    return match ? this.analyseCore(match) : undefined;
  }

  private runLabels(): string[] {
    const roots = new Set(this.runs.map((r) => r.root));
    return this.runs.map((r) => (roots.size > 1 ? `${r.language} · ${path.basename(r.root)}` : r.language));
  }

  private send(): void {
    if (!this.panel) return;
    this.stale = !this.panel.visible;
    if (this.stale) return;
    const rawStrings = scoreStrings(this.host.t);
    const ai = aiButtonVisibility();
    const strings = {
      ...rawStrings,
      copyAi: ai.copyAi ? rawStrings.copyAi : "",
      askAi: ai.askAi ? rawStrings.askAi : "",
    };
    const analysis = this.analysisOf(this.runIndex);
    const previous = this.previousOf(this.runIndex);
    let data: SystemView | ModuleView | undefined;
    let missing: string | undefined;
    const coreRun = this.coreRuns[this.runIndex];
    const config = vscode.workspace.getConfiguration("nomos");
    const archReport = coreRun
      ? analyzeArchitecture(
        [coreRun],
        resolveArchitecturePattern(config.get("architecture.pattern", "auto")),
        resolveLayerRules(config.get("architecture.layerRules", {})),
      )
      : undefined;
    this.lastArchReport = archReport;

    if (analysis && this.shown.view === "module") {
      const mv = moduleView(analysis, this.shown.module, this.shown.selected, previous);
      if (!mv) missing = this.shown.module;
      else {
        if (archReport && archReport.totalModules > 0) {
          const mod = archReport.modules.find((m) => m.id === mv.module.id);
          mv.architecture = {
            pattern: archReport.pattern,
            mode: archReport.mode,
            fitScore: archReport.fitScore,
            coverage: archReport.coverage,
            compliance: archReport.compliance,
            confidence: archReport.confidence,
            role: mod?.role,
            violations: archReport.violations
              .filter((v) => v.from === mv.module.id || v.to === mv.module.id)
              .slice(0, 15)
              .map((v) => ({
                id: v.id,
                kind: v.kind,
                from: v.from,
                to: v.to,
                fromName: v.fromName,
                toName: v.toName,
                fromRole: v.fromRole,
                toRole: v.toRole,
                count: v.count,
                file: v.file,
                line: v.line,
              })),
          };
        }
        data = mv;
      }
    } else if (analysis) {
      data = systemView(analysis, previous);
      if (archReport && archReport.totalModules > 0) {
        data.architecture = {
          pattern: archReport.pattern,
          mode: archReport.mode,
          fitScore: archReport.fitScore,
          coverage: archReport.coverage,
          compliance: archReport.compliance,
          confidence: archReport.confidence,
          violations: archReport.violations.slice(0, 20).map((v) => ({
            id: v.id,
            kind: v.kind,
            from: v.from,
            to: v.to,
            fromName: v.fromName,
            toName: v.toName,
            fromRole: v.fromRole,
            toRole: v.toRole,
            count: v.count,
            file: v.file,
            line: v.line,
          })),
        };
      }
    }
    const { t } = this.host;
    this.panel.title = this.shown.view === "module" && data ? t("Score: {0}", (data as ModuleView).module.name) : t("Nomos: Score");
    void this.panel.webview.postMessage({ type: "score", data, missing, runs: this.runLabels(), run: this.runIndex, strings });
  }

  private openPanel(preserveFocus = false): vscode.WebviewPanel {
    if (this.panel) {
      this.panel.reveal(undefined, preserveFocus);
      return this.panel;
    }
    const { t } = this.host;
    const media = vscode.Uri.joinPath(this.host.extensionUri, "media");
    const created = vscode.window.createWebviewPanel(
      PanelType,
      t("Nomos: Score"),
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus },
      { enableScripts: true, localResourceRoots: [media], retainContextWhenHidden: true },
    );
    created.webview.html = scorePage(
      randomBytes(16).toString("hex"),
      created.webview.asWebviewUri(vscode.Uri.joinPath(media, "score.js")).toString(),
      this.host.locale,
    );
    created.iconPath = vscode.Uri.joinPath(media, "icon.svg");
    created.onDidDispose(() => (this.panel = undefined));
    created.onDidChangeViewState(() => {
      if (this.stale) this.send();
    });
    created.webview.onDidReceiveMessage(async (message: { type: string; id?: string; index?: number; file?: string; line?: number; endLine?: number; module?: string; problem?: ScoreProblemInput; violationId?: string }) => {
      if (message.type === "ready") this.send();
      else if (message.type === "system") {
        this.shown = { view: "system" };
        this.send();
      } else if (message.type === "module" && message.id) {
        this.shown = { view: "module", module: message.id };
        this.send();
      } else if (message.type === "run" && typeof message.index === "number") {
        this.runIndex = Math.max(0, Math.min(this.runs.length - 1, message.index));
        this.shown = { view: "system" };
        this.send();
      } else if (message.type === "revealInGraph" && message.module && this.runs[this.runIndex]) {
        await this.host.revealInGraph({ language: this.runs[this.runIndex].language, module: message.module });
      } else if (message.type === "copyAi" && message.problem && this.coreRuns[this.runIndex]) {
        await copyScoreProblemAiContext(this.coreRuns[this.runIndex], message.problem, this.host.t);
      } else if (message.type === "askAi" && message.problem && this.coreRuns[this.runIndex]) {
        await askAiAboutScoreProblem(this.coreRuns[this.runIndex], message.problem, this.host.t);
      } else if ((message.type === "archCopyAi" || message.type === "archAskAi") && this.lastArchReport && this.coreRuns[this.runIndex]) {
        const violation = message.violationId ? this.lastArchReport.violations.find((v) => v.id === message.violationId) : undefined;
        if (message.type === "archCopyAi") await copyArchitectureAiContext([this.coreRuns[this.runIndex]], this.lastArchReport, violation, this.host.t);
        else await askAiAboutArchitecture([this.coreRuns[this.runIndex]], this.lastArchReport, violation, this.host.t);
      } else if (message.type === "open" && message.file && this.runs[this.runIndex]) {
        const uri = vscode.Uri.file(path.join(this.runs[this.runIndex].root, message.file));
        const column = created.viewColumn === vscode.ViewColumn.One ? vscode.ViewColumn.Beside : vscode.ViewColumn.One;
        const doc = await vscode.workspace.openTextDocument(uri);
        const startLine = Math.min(Math.max((message.line ?? 1) - 1, 0), Math.max(doc.lineCount - 1, 0));
        const endLine = message.endLine && message.endLine >= (message.line ?? 1)
          ? Math.min(message.endLine - 1, Math.max(doc.lineCount - 1, 0))
          : startLine;
        const range = new vscode.Range(startLine, 0, endLine, doc.lineAt(endLine).text.length);
        const editor = await vscode.window.showTextDocument(doc, { selection: range, viewColumn: column, preview: true });
        editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
      }
    });
    this.panel = created;
    return created;
  }

  private async ensureReady(): Promise<boolean> {
    this.load();
    if (this.runs.length) return true;
    await this.host.analyze();
    this.load();
    return this.runs.length > 0;
  }

  async showSystem(): Promise<void> {
    await this.ensureReady();
    this.shown = { view: "system" };
    this.openPanel();
    this.send();
  }

  async openWindow(): Promise<void> {
    await this.showSystem();
    await vscode.commands.executeCommand("workbench.action.moveEditorToNewWindow");
  }

  async inspect(target?: ScoreInspectTarget): Promise<void> {
    if (!(await this.ensureReady())) {
      this.openPanel();
      this.send();
      return;
    }
    if (target?.id && target.role !== "folder") {
      const index = this.runs.findIndex((r) => r.language === target.language && (!target.root || r.root === target.root));
      const at = index >= 0 ? index : this.runIndex;
      const analysis = this.analysisOf(at);
      const found = analysis && moduleOfTarget(analysis, target.id);
      if (found) {
        this.runIndex = at;
        this.shown = { view: "module", module: found.module, selected: found.unit };
        this.openPanel(true);
        this.send();
        return;
      }
    }
    this.shown = { view: "system" };
    this.openPanel();
    this.send();
  }
}
