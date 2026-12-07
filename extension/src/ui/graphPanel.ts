import { randomBytes } from "node:crypto";
import path from "node:path";
import * as vscode from "vscode";
import { inspectCommand } from "../core/bundle";
import type { AnalysisRun } from "../core/model";
import { focusDiagram, moduleOfUtility, withClasses } from "../core/uml";
import { buildFocus, buildGraph, neighbourGroup } from "../core/views";
import type { GraphDirection, GraphLevel } from "../core/views";
import { graphPage } from "./graphPage";
import { graphStrings } from "./graphStrings";
import { interfaceTranslator } from "./translate";
import type { GraphNodeInput } from "../core/aiContext";
import { askAiAboutGraphNode, copyGraphNodeAiContext } from "./aiBridge";

let panel: vscode.WebviewPanel | undefined;
let level: GraphLevel = "module";
// The types level always shows one module or a pair of them; it stays remembered while the modules are shown.
let focus: { module: string; peer?: string } | undefined;
let runsOf: () => AnalysisRun[] = () => [];
// Types as UML classes; the choice stays while the user moves between modules.
let uml = false;
let stale = false;
// The compact view (D-064) is remembered across sessions; the folders the person opened, while the panel lives.
const CompactKey = "nomos.graph.compact";
let memory: vscode.Memento | undefined;
let opened: string[] = [];
/** One-shot module id to center and highlight on the module graph (Stage 22). */
let pendingReveal: string | undefined;

function page(webview: vscode.Webview, script: vscode.Uri): string {
  const t = interfaceTranslator();
  return graphPage(randomBytes(16).toString("hex"), webview.asWebviewUri(script).toString(), graphStrings(t), t.locale);
}

/** The command of an installed extension for a double click on a node (D-065), read anew: extensions come and go. */
function inspector(): string | undefined {
  return inspectCommand(vscode.extensions.all.map((e) => ({ id: e.id, extensionPath: e.extensionPath, packageJSON: e.packageJSON as unknown })));
}

function graphDirection(): GraphDirection {
  const value = vscode.workspace.getConfiguration("nomos").get<string>("graph.direction", "top-down");
  return value === "left-right" ? "left-right" : "top-down";
}

function send(): void {
  if (!panel) return;
  // A hidden page has no size to fit the graph to, so it gets the data when it is shown.
  stale = !panel.visible;
  if (stale) return;
  const t = interfaceTranslator();
  const shown = focus && buildFocus(runsOf(), focus.module, focus.peer, t);
  if (!shown) {
    focus = undefined;
    level = "module";
  }
  const compact = memory?.get<boolean>(CompactKey, true) ?? true;
  const direction = graphDirection();
  let graph = level === "type" && shown ? shown : buildGraph(runsOf(), compact ? { opened } : undefined, t);
  if (level === "type" && shown && uml && focus) {
    const classes = focusDiagram(runsOf(), focus.module, focus.peer);
    if (classes) graph = withClasses(shown, classes.diagram);
  }
  const reveal = level === "module" ? pendingReveal : undefined;
  pendingReveal = undefined;
  void panel.webview.postMessage({ type: "graph", level, focus, graph, uml, compact, direction, reveal, opened: opened.length, inspect: inspector() !== undefined, strings: graphStrings(t) });
}

/** The module or pair the types level of the graph shows, if any. */
export function graphFocus(): { module: string; peer?: string } | undefined {
  return panel && level === "type" ? focus : undefined;
}

/** Shows fresh facts in the open graph, if there is one. */
export function refreshGraph(): void {
  send();
}

/** Shows code in the group next to the graph, reusing its preview tab; with no such group the graph's group is split. */
export async function openNextToGraph(file: vscode.Uri, line: number, graph: vscode.ViewColumn | undefined): Promise<vscode.TextEditor> {
  const groups = vscode.window.tabGroups.all.map((g) => g.viewColumn);
  const viewColumn = neighbourGroup(groups, graph) ?? vscode.ViewColumn.Beside;
  return vscode.window.showTextDocument(file, { selection: new vscode.Range(line, 0, line, 0), viewColumn, preview: true });
}

/** Opens the graph in a tab of its own, next to the code; the page asks for a level and receives only data from facts. */
export function showGraph(context: vscode.ExtensionContext, runs: () => AnalysisRun[], preserveFocus = false): void {
  runsOf = runs;
  memory = context.globalState;
  if (panel) {
    panel.reveal(undefined, preserveFocus);
    return;
  }
  const media = vscode.Uri.joinPath(context.extensionUri, "media");
  panel = vscode.window.createWebviewPanel("nomos.graph", interfaceTranslator()("Nomos: Dependency Graph"), { viewColumn: vscode.ViewColumn.Beside, preserveFocus }, { enableScripts: true, localResourceRoots: [media], retainContextWhenHidden: true });
  panel.webview.html = page(panel.webview, vscode.Uri.joinPath(media, "graph.js"));
  panel.iconPath = vscode.Uri.joinPath(media, "icon.svg");
  panel.onDidDispose(() => {
    panel = undefined;
    opened = [];
    pendingReveal = undefined;
  });
  panel.onDidChangeViewState(() => {
    if (stale) send();
  });
  panel.webview.onDidReceiveMessage(async (message: { type: string; level?: GraphLevel; module?: string; peer?: string; language?: string; file?: string; line?: number; on?: boolean; folder?: string; role?: string; id?: string; direction?: GraphDirection; node?: GraphNodeInput }) => {
    if (message.type === "inspect" && message.id) {
      const command = inspector();
      const root = runs().find((r) => r.language === message.language)?.root;
      // A module's utility (D-066) is no entity of the facts: the module stands for it.
      if (command) await vscode.commands.executeCommand(command, { language: message.language, root, role: message.role, id: moduleOfUtility(message.id) });
    } else if ((message.type === "copyAi" || message.type === "askAi") && message.node?.id) {
      const run = runs().find((r) => !message.node!.language || r.language === message.node!.language) ?? runs()[0];
      if (!run) return;
      const node: GraphNodeInput = { ...message.node, id: moduleOfUtility(message.node.id) };
      const t = interfaceTranslator();
      if (message.type === "copyAi") await copyGraphNodeAiContext(run, node, t);
      else await askAiAboutGraphNode(run, node, t);
    } else if (message.type === "direction" && (message.direction === "top-down" || message.direction === "left-right")) {
      await vscode.workspace.getConfiguration("nomos").update("graph.direction", message.direction, vscode.ConfigurationTarget.Global);
      send();
    } else if (message.type === "compact") {
      await context.globalState.update(CompactKey, message.on === true);
      send();
    } else if (message.type === "unfold" && message.folder !== undefined) {
      if (!opened.includes(message.folder)) opened.push(message.folder);
      send();
    } else if (message.type === "fold") {
      opened = [];
      send();
    } else if (message.type === "uml") {
      uml = message.on === true;
      send();
    } else if (message.type === "level") {
      level = message.level === "type" && focus ? "type" : "module";
      if (level === "type" && focus) focus = { module: focus.module };
      send();
    } else if (message.type === "focus" && message.module) {
      focus = { module: message.module, peer: message.peer };
      level = "type";
      send();
    } else if (message.type === "open" && message.file) {
      const run = runs().find((r) => r.language === message.language);
      if (!run) return;
      const line = Math.max((message.line ?? 1) - 1, 0);
      await openNextToGraph(vscode.Uri.file(path.join(run.root, message.file)), line, panel?.viewColumn);
    }
  });
}

/** Opens the module graph, unfolds the target module's folder if needed, and centers + highlights the node (Stage 22). */
export function revealModuleInGraph(context: vscode.ExtensionContext, runs: () => AnalysisRun[], target: { module: string; folder: string }): void {
  if (target.folder && !opened.includes(target.folder)) opened.push(target.folder);
  level = "module";
  pendingReveal = target.module;
  const existed = panel !== undefined;
  showGraph(context, runs, false);
  if (existed) send();
}

/** Moves the graph out of the main window, which keeps the whole screen for the code. */
export async function openGraphWindow(context: vscode.ExtensionContext, runs: () => AnalysisRun[]): Promise<void> {
  showGraph(context, runs);
  await vscode.commands.executeCommand("workbench.action.moveEditorToNewWindow");
}
