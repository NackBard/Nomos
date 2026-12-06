import path from "node:path";
import * as vscode from "vscode";
import { describeSkip, paradigmName, ruleTitle } from "../core/l10n";
import type { CatalogRule, Translate } from "../core/l10n";
import type { AnalysisRun, Evidence, Finding, Module, SkippedRule } from "../core/model";
import { confidenceText, describeFinding, fileContext, filterFindings, formatMetrics, groupFindings, groupFindingsBy, groupSkipped, summarizeStyles } from "../core/views";
import type { FindingsFilter, FindingsGroupBy } from "../core/views";

export interface ModuleRef { language: string; root: string; module: string }
type Node = vscode.TreeItem & { children?: Node[]; moduleRef?: ModuleRef };

/** What the trees need to speak the interface language (D-052). */
export interface TreeTexts {
  t: Translate;
  rules: Map<string, CatalogRule>;
  /** Titles of the practices of a rule that the folder of the run does not choose. */
  unchosen(run: AnalysisRun, ruleId: string): string[];
}

function branch(label: string, description: string | undefined, children: Node[], icon?: string): Node {
  const item: Node = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Collapsed);
  item.description = description;
  item.children = children;
  if (icon) item.iconPath = new vscode.ThemeIcon(icon);
  return item;
}

function leaf(label: string, description?: string, tooltip?: string): Node {
  const item: Node = new vscode.TreeItem(label);
  item.description = description;
  item.tooltip = tooltip;
  return item;
}

export function locationOf(finding: Finding): { range: vscode.Range } {
  return { range: new vscode.Range(finding.startLine - 1, finding.startColumn - 1, finding.endLine - 1, finding.endColumn - 1) };
}

class Tree implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  protected roots: Node[] = [];

  protected refresh(roots: Node[]): void {
    this.roots = roots;
    this.changed.fire();
  }

  getTreeItem(element: Node): vscode.TreeItem {
    return element;
  }

  getChildren(element?: Node): Node[] {
    return element ? element.children ?? [] : this.roots;
  }
}

const levelIcons: Record<Finding["level"], string> = { error: "error", warning: "warning", note: "info" };

/** Categories of spec/rules; the English names are the ids, as before. */
function categoryName(category: string, t: Translate): string {
  const names: Record<string, string> = {
    Algorithms: t("Algorithms"), CleanCode: t("CleanCode"), Design: t("Design"), Maintainability: t("Maintainability"),
    Paradigm: t("Paradigm"), Patterns: t("Patterns"), Principles: t("Principles"), Security: t("Security"), Other: t("Other"),
  };
  return names[category] ?? category;
}

function findingNode(run: AnalysisRun, finding: Finding, t: Translate): Node {
  const item = leaf(finding.message, `${finding.ruleId} · ${confidenceText(finding.confidence, t)}`, describeFinding(finding, t));
  item.iconPath = new vscode.ThemeIcon(levelIcons[finding.level]);
  item.command = {
    command: "vscode.open",
    title: t("Open"),
    arguments: [vscode.Uri.file(path.join(run.root, finding.file)), { selection: locationOf(finding).range }],
  };
  return item;
}

/** Context of the active editor file: its module, cycle status, quick actions and file findings (Stage 21). */
export class CurrentFileTree extends Tree {
  update(runs: AnalysisRun[], activeFile: string | undefined, { t }: TreeTexts, scoreCommand: string | undefined): void {
    if (!runs.length) {
      this.refresh([]);
      return;
    }
    const ctx = activeFile ? fileContext(runs, (root) => path.relative(root, activeFile)) : undefined;
    if (!ctx) {
      const hint = leaf(t("Open a file from the analyzed workspace"));
      hint.iconPath = new vscode.ThemeIcon("info");
      this.refresh([hint]);
      return;
    }
    const items: Node[] = [];
    if (ctx.module) {
      const mod = leaf(ctx.module.name, formatMetrics(ctx.module.metrics, undefined, t) || ctx.run.language, `${ctx.module.id} (${ctx.run.language})`);
      mod.iconPath = new vscode.ThemeIcon("symbol-namespace");
      mod.contextValue = "nomos.module";
      mod.moduleRef = { language: ctx.run.language, root: ctx.run.root, module: ctx.module.id };
      items.push(mod);
    }
    const fileItem = leaf(
      path.basename(ctx.file),
      t("{0} LOC · {1} types · {2} functions", ctx.loc ?? 0, ctx.types, ctx.functions),
      ctx.file,
    );
    fileItem.iconPath = new vscode.ThemeIcon("file-code");
    items.push(fileItem);

    if (ctx.inCycle) {
      const cyc = leaf(t("In a module cycle"));
      cyc.iconPath = new vscode.ThemeIcon("warning");
      items.push(cyc);
    }

    if (ctx.module) {
      const graphAction = leaf(t("Show on graph"));
      graphAction.iconPath = new vscode.ThemeIcon("type-hierarchy");
      graphAction.command = {
        command: "nomos.revealInGraph",
        title: t("Show on graph"),
        arguments: [{ language: ctx.run.language, module: ctx.module.id }],
      };
      items.push(graphAction);

      if (scoreCommand) {
        const scoreAction = leaf(t("Open in Score"));
        scoreAction.iconPath = new vscode.ThemeIcon("dashboard");
        scoreAction.command = {
          command: scoreCommand,
          title: t("Open in Score"),
          arguments: [{ language: ctx.run.language, root: ctx.run.root, role: "module", id: ctx.module.id }],
        };
        items.push(scoreAction);
      }
    }

    if (!ctx.findings.length) {
      const none = leaf(t("No findings in this file"));
      none.iconPath = new vscode.ThemeIcon("check");
      items.push(none);
    } else {
      const list = branch(t("File findings"), String(ctx.findings.length), ctx.findings.map((f) => findingNode(ctx.run, f, t)), "list-unordered");
      list.collapsibleState = vscode.TreeItemCollapsibleState.Expanded;
      items.push(list);
    }
    this.refresh(items);
  }
}

/** All findings with switchable grouping (module / file / category / rule) and level/confidence filters (Stage 21). */
export class FindingsTree extends Tree {
  update(runs: AnalysisRun[], texts: TreeTexts, groupBy: FindingsGroupBy = "module", filter: FindingsFilter = {}): void {
    const { t } = texts;
    const titles = new Map(runs.flatMap((run) => Object.entries(run.ruleTitles ?? {})));
    if (groupBy === "module") {
      this.refresh(runs.flatMap((run) => groupFindings(filterFindings(run.findings, filter)).map((module) => {
        const metrics = run.facts.modules.find((m) => m.id === module.module)?.metrics;
        const categories = module.categories.map((c) => branch(categoryName(c.key, t), String(c.items.length), c.items.map((f) => findingNode(run, f, t))));
        const node = branch(module.module, String(module.total), categories, "symbol-namespace");
        node.contextValue = "nomos.module";
        node.moduleRef = { language: run.language, root: run.root, module: module.module };
        if (metrics) node.tooltip = formatMetrics(metrics, undefined, t);
        return node;
      })));
      return;
    }
    this.refresh(runs.flatMap((run) => groupFindingsBy(filterFindings(run.findings, filter), groupBy).map((group) => {
      const children = group.items.map((f) => findingNode(run, f, t));
      if (groupBy === "file") {
        const node = branch(path.basename(group.key), `${group.items.length} · ${path.dirname(group.key) === "." ? "" : path.dirname(group.key)}`.replace(/ · $/, ""), children, "file-code");
        node.tooltip = group.key;
        return node;
      }
      if (groupBy === "category") {
        return branch(categoryName(group.key, t), String(group.items.length), children, "tag");
      }
      const title = ruleTitle(group.key, texts.rules, t.locale, titles.get(group.key));
      const node = branch(group.key, title ? `${title} · ${group.items.length}` : String(group.items.length), children, "law");
      node.tooltip = title ? `${group.key}: ${title}` : group.key;
      return node;
    })));
  }
}

function rules(n: number, t: Translate): string {
  return n === 1 ? t("{0} rule", n) : t("{0} rules", n);
}

function modules(n: number, t: Translate): string {
  return n === 1 ? t("{0} module", n) : t("{0} modules", n);
}

/** Signs of paradigms of spec/paradigms.md; English keeps the analyzer's own description. */
function evidenceName(evidence: Evidence, t: Translate): string {
  if (t.locale === "en") return evidence.description ?? evidence.kind;
  const names: Record<string, string> = {
    "oop.classes": t("classes with methods or fields"),
    "oop.mutable-state-classes": t("classes with mutable instance state"),
    "oop.inheritance": t("project types inheriting project types"),
    "oop.abstractions": t("interfaces and abstract classes"),
    "fp.pure-functions": t("functions that provably have no effects (conservative)"),
    "fp.higher-order": t("functions taking or returning functions"),
    "fp.lambdas": t("lambdas passed as arguments"),
    "fp.immutable-types": t("types without mutable state"),
    "str.free-functions": t("functions outside types"),
    "str.control-flow": t("functions with branches or loops"),
    "str.global-state": t("module-level variables and static mutable state"),
  };
  return names[evidence.kind] ?? evidence.description ?? evidence.kind;
}

/** One row per reason, in the analyzer's words or, in another language, by the reason code; the rules are one level down. */
function skipNodes(run: AnalysisRun, skipped: SkippedRule[], titles: Map<string, string>, texts: TreeTexts): Node[] {
  const { t } = texts;
  const said = skipped.map((s) => ({ ...s, message: describeSkip(s, texts.rules, t, texts.unchosen(run, s.ruleId)) }));
  return groupSkipped(said).map((group) => {
    const children = group.rules.map((id) => leaf(id, ruleTitle(id, texts.rules, t.locale, titles.get(id))));
    const node = branch(group.message, rules(group.rules.length, t), children, "circle-slash");
    node.tooltip = group.message;
    return node;
  });
}

/** What the module shows and which rules it did not get. No skips are said aloud, so an absent reason is not a mystery. */
function moduleNode(run: AnalysisRun, module: Module, everywhere: number, titles: Map<string, string>, texts: TreeTexts): Node {
  const { t } = texts;
  const own = run.facts.skippedRules.filter((s) => s.module === module.id);
  const reasons = skipNodes(run, own, titles, texts);
  if (!reasons.length) {
    const none = leaf(t("No rules skipped in this module"), undefined, everywhere ? t("Rules skipped for the whole project are listed separately ({0}).", everywhere) : undefined);
    none.iconPath = new vscode.ThemeIcon("check");
    reasons.push(none);
  }
  const evidence = module.paradigmEvidence.map((e) => leaf(evidenceName(e, t), `${e.count} · ${paradigmName(e.paradigm, t)}`, [e.kind, ...(e.examples ?? [])].join("\n")));
  const description = own.length ? t("{0} skipped", rules(new Set(own.map((s) => s.ruleId)).size, t)) : undefined;
  return branch(module.name, description, [...reasons, ...evidence], "symbol-namespace");
}

/** Language, then style, then module: a module is listed once, under the style its code shows. */
function languageNode(run: AnalysisRun, titles: Map<string, string>, texts: TreeTexts): Node {
  const { t } = texts;
  const { skippedRules } = run.facts;
  const summary = summarizeStyles(run.facts);
  const general = skippedRules.filter((s) => !s.module);
  const generalRules = new Set(general.map((s) => s.ruleId)).size;
  const nodes = (ids: string[]) => ids.map((id) => moduleNode(run, run.facts.modules.find((m) => m.id === id)!, generalRules, titles, texts));
  const children = summary.styles.map((style) => branch(style.paradigms.map((p) => paradigmName(p, t)).join(" + ") || t("no active paradigm"), modules(style.modules.length, t), nodes(style.modules), "symbol-class"));
  if (summary.unreported.length) children.push(branch(t("Not reported by the analyzer"), modules(summary.unreported.length, t), nodes(summary.unreported), "question"));
  if (general.length) children.push(branch(t("Skipped for the whole project"), rules(generalRules, t), skipNodes(run, general, titles, texts), "circle-slash"));
  const node = branch(run.language, modules(summary.total, t), children, "graph");
  node.collapsibleState = vscode.TreeItemCollapsibleState.Expanded;
  return node;
}

/** Styles of the code and the rules that were not applied, with reasons. It reads facts and judges nothing. */
export class ParadigmsTree extends Tree {
  update(runs: AnalysisRun[], texts: TreeTexts): void {
    const titles = new Map(runs.flatMap((run) => Object.entries(run.ruleTitles ?? {})));
    this.refresh(runs.map((run) => languageNode(run, titles, texts)));
  }
}
