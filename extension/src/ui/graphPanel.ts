import { randomBytes } from "node:crypto";
import path from "node:path";
import * as vscode from "vscode";
import { analyzeArchitecture, resolveArchitecturePattern, resolveLayerRules } from "../core/architecture";
import type { ArchitectureReport } from "../core/architecture";
import { buildTypeArchitecture } from "../core/typeArchitecture";
import type { TypeGroupBy } from "../core/typeArchitecture";
import { externalPackagesByModule } from "../core/scope";
import { excludeModuleFlow } from "./excludeManager";
import { inspectCommand } from "../core/bundle";
import type { AnalysisRun } from "../core/model";
import {
  DefaultDsmThreshold,
  buildDsm,
  countModuleGraphSize,
  detectUtilityHubs,
  extractEgoGraph,
  filterUtilityHubs,
  isLargeGraph,
  reduceTransitiveEdges,
  resolveDsmThreshold,
  resolveGraphView,
  resolveGraphViewMode,
} from "../core/graphOps";
import type { EgoMode, ResolvedGraphView } from "../core/graphOps";
import { focusDiagram, moduleOfUtility, withClasses } from "../core/uml";
import { buildFocus, buildGraph, neighbourGroup } from "../core/views";
import type { GraphDirection, GraphEdge, GraphLevel, GraphNode } from "../core/views";
import { graphPage } from "./graphPage";
import { graphStrings } from "./graphStrings";
import { interfaceTranslator } from "./translate";
import type { GraphNodeInput } from "../core/aiContext";
import { askAiAboutArchitecture, askAiAboutGraphNode, copyArchitectureAiContext, copyGraphNodeAiContext } from "./aiBridge";
import { aiButtonVisibility } from "./aiAvailability";

let panel: vscode.WebviewPanel | undefined;
let level: GraphLevel = "module";
// The types level always shows one module or a pair of them; it stays remembered while the modules are shown.
let focus: { module: string; peer?: string } | undefined;
let runsOf: () => AnalysisRun[] = () => [];
// Types as UML classes; the choice stays while the user moves between modules.
let uml = false;
let stale = false;
// The compact view (D-064) and graph decluttering toggles are remembered across sessions.
const CompactKey = "nomos.graph.compact";
const TransitiveKey = "nomos.graph.hideTransitive";
const HubsKey = "nomos.graph.hideHubs";
const TypeViewKey = "nomos.graph.typeViewMode";
const TypeGroupKey = "nomos.graph.typeGroupBy";
type TypeViewMode = "architecture" | "graph" | "uml";
let memory: vscode.Memento | undefined;
let opened: string[] = [];
let closed: string[] = [];
/** Ego-graph focus state (Stage 29): keeps the focused node and depth across redraws on the same level. */
let egoCenter: string | undefined;
let egoMode: EgoMode = "all";
/** One-shot module target (and optional source file) to center and highlight on the module graph or DSM (Stage 22, 29, 32). */
let pendingReveal: { module: string; file?: string } | undefined;
/** Source file whose types are highlighted on the type level after "Types of this file" (Stage 32). */
let focusedFile: string | undefined;
/** Session answer to the large-project DSM prompt in `auto` mode (Stage 29). */
let sessionViewChoice: ResolvedGraphView | undefined;
let promptInFlight = false;
/** Last computed architecture report so AI actions in the Architecture View use the exact same snapshot. */
let lastArchReport: ArchitectureReport | undefined;
let excludedModulesOf: () => string[] = () => [];

export function setExcludedModulesProvider(provider: () => string[]): void {
  excludedModulesOf = provider;
}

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

async function resolveModuleView(runs: AnalysisRun[]): Promise<ResolvedGraphView | undefined> {
  const config = vscode.workspace.getConfiguration("nomos");
  const mode = resolveGraphViewMode(config.get("graph.viewMode", "architecture"));
  const threshold = resolveDsmThreshold(config.get("graph.dsmThreshold", DefaultDsmThreshold));
  const size = countModuleGraphSize(runs);
  const large = isLargeGraph(size.modules, size.edges, threshold);
  const decision = resolveGraphView(mode, large, sessionViewChoice);
  if (!decision.shouldPrompt) return decision.view;
  if (promptInFlight) return undefined;

  promptInFlight = true;
  try {
    const t = interfaceTranslator();
    const openDsm = t("Open DSM");
    const showGraphBtn = t("Show Graph");
    const alwaysDsm = t("Always DSM");
    const alwaysGraph = t("Always Graph");
    const answer = await vscode.window.showWarningMessage(
      t("This project is large ({0} modules, {1} links): the dependency graph may look crowded. Open the Dependency Structure Matrix (DSM) instead?", size.modules, size.edges),
      openDsm,
      showGraphBtn,
      alwaysDsm,
      alwaysGraph,
    );
    if (answer === openDsm) {
      sessionViewChoice = "dsm";
    } else if (answer === alwaysDsm) {
      sessionViewChoice = "dsm";
      await config.update("graph.viewMode", "dsm", vscode.ConfigurationTarget.Global);
    } else if (answer === alwaysGraph) {
      sessionViewChoice = "graph";
      await config.update("graph.viewMode", "graph", vscode.ConfigurationTarget.Global);
    } else {
      sessionViewChoice = "graph";
    }
    return sessionViewChoice;
  } finally {
    promptInFlight = false;
  }
}

function graphStringsForPanel(t: ReturnType<typeof interfaceTranslator>): ReturnType<typeof graphStrings> {
  const strings = graphStrings(t);
  const ai = aiButtonVisibility();
  return {
    ...strings,
    copyAi: ai.copyAi ? strings.copyAi : "",
    askAi: ai.askAi ? strings.askAi : "",
  };
}

async function send(): Promise<void> {
  if (!panel) return;
  // A hidden page has no size to fit the graph to, so it gets the data when it is shown.
  stale = !panel.visible;
  if (stale) return;
  const t = interfaceTranslator();
  const runs = runsOf();
  const shown = focus && buildFocus(runs, focus.module, focus.peer, t);
  if (!shown) {
    focus = undefined;
    level = "module";
  }

  if (level === "module" && runs.length) {
    const view = await resolveModuleView(runs);
    if (!view || !panel || !panel.visible) return;
    if (view === "dsm") {
      panel.title = t("Nomos: Dependency Matrix (DSM)");
      const dsm = buildDsm(runs);
      const reveal = pendingReveal?.module;
      const revealFile = pendingReveal?.file;
      pendingReveal = undefined;
      void panel.webview.postMessage({
        type: "dsm",
        viewMode: "dsm",
        dsm,
        reveal,
        revealFile,
        inspect: inspector() !== undefined,
        strings: graphStringsForPanel(t),
      });
      return;
    }
    if (view === "architecture") {
      panel.title = t("Nomos: Architecture View");
      const config = vscode.workspace.getConfiguration("nomos");
      const pattern = resolveArchitecturePattern(config.get("architecture.pattern", "auto"));
      const layerRules = resolveLayerRules(config.get("architecture.layerRules", {}));
      const report = analyzeArchitecture(runs, pattern, layerRules);
      lastArchReport = report;
      const reveal = pendingReveal?.module;
      const revealFile = pendingReveal?.file;
      pendingReveal = undefined;
      void panel.webview.postMessage({
        type: "architecture",
        viewMode: "architecture",
        report,
        externalPackages: externalPackagesByModule(runs),
        excludedCount: excludedModulesOf().length,
        reveal,
        revealFile,
        inspect: inspector() !== undefined,
        strings: graphStringsForPanel(t),
      });
      return;
    }
  }

  if (level === "type" && focus && shown) {
    const rawTypeView = memory?.get<string>(TypeViewKey, "architecture");
    const typeViewMode: TypeViewMode = rawTypeView === "graph" || rawTypeView === "uml" ? rawTypeView : "architecture";
    uml = typeViewMode === "uml";
    if (typeViewMode === "architecture") {
      const rawGroup = memory?.get<string>(TypeGroupKey, "role");
      const groupBy: TypeGroupBy = rawGroup === "file" ? "file" : "role";
      const report = buildTypeArchitecture(runs, focus.module, focus.peer, groupBy, t);
      if (report) {
        panel.title = t("Nomos: Type Architecture");
        void panel.webview.postMessage({
          type: "typeArchitecture",
          viewMode: "type-arch",
          report,
          highlightFile: focusedFile,
          inspect: inspector() !== undefined,
          strings: graphStringsForPanel(t),
        });
        return;
      }
    }
  }

  panel.title = t("Nomos: Dependency Graph");
  const compact = memory?.get<boolean>(CompactKey, true) ?? true;
  const hideTransitive = memory?.get<boolean>(TransitiveKey, false) ?? false;
  const hideHubs = memory?.get<boolean>(HubsKey, false) ?? false;
  const direction = graphDirection();
  let graph = level === "type" && shown ? shown : buildGraph(runs, compact ? { opened, closed } : undefined, t);
  if (level === "type" && shown && uml && focus) {
    const classes = focusDiagram(runs, focus.module, focus.peer);
    if (classes) graph = withClasses(shown, classes.diagram);
  }

  // Utility hubs filtering applies on the module level only.
  let hubCount = 0;
  let hiddenNodes: GraphNode[] = [];
  let hiddenEdges: GraphEdge[] = [];
  if (level === "module") {
    const detected = detectUtilityHubs(graph);
    hubCount = detected.size;
    if (hideHubs && hubCount > 0) {
      const keep = [egoCenter, pendingReveal?.module].filter((id): id is string => Boolean(id));
      const filtered = filterUtilityHubs(graph, undefined, keep);
      graph = filtered.graph;
      hiddenNodes = filtered.hiddenNodes;
      hiddenEdges = filtered.hiddenEdges;
    }
  }

  // Ego-graph subgraph extraction around the selected node.
  if (egoCenter && egoMode !== "all") {
    if (graph.nodes.some((n) => n.id === egoCenter)) {
      graph = extractEgoGraph(graph, egoCenter, egoMode);
    } else {
      egoCenter = undefined;
      egoMode = "all";
    }
  }

  // Transitive edge reduction (non-UML graphs).
  let hiddenTransitive = 0;
  if (hideTransitive && !(level === "type" && uml)) {
    const reduced = reduceTransitiveEdges(graph.edges);
    graph = { ...graph, edges: reduced.edges };
    hiddenTransitive = reduced.hiddenCount;
  }

  const reveal = level === "module" ? pendingReveal?.module : undefined;
  const revealFile = level === "module" ? pendingReveal?.file : undefined;
  const highlightFile = level === "type" ? focusedFile : undefined;
  pendingReveal = undefined;
  void panel.webview.postMessage({
    type: "graph",
    viewMode: level === "type" ? (uml ? "type-uml" : "type-graph") : "graph",
    level,
    focus,
    graph,
    externalPackages: level === "module" ? externalPackagesByModule(runs) : {},
    excludedCount: excludedModulesOf().length,
    uml,
    compact,
    direction,
    reveal,
    revealFile,
    highlightFile,
    opened: opened.length + closed.length,
    hideTransitive,
    hiddenTransitive,
    hideHubs,
    hubCount,
    hiddenNodes,
    hiddenEdges,
    egoCenter,
    egoMode,
    inspect: inspector() !== undefined,
    strings: graphStringsForPanel(t),
  });
}

/** The module or pair the types level of the graph shows, if any. */
export function graphFocus(): { module: string; peer?: string } | undefined {
  return panel && level === "type" ? focus : undefined;
}

/** Shows fresh facts in the open graph, if there is one. */
export function refreshGraph(resetViewChoice = false): void {
  if (resetViewChoice) sessionViewChoice = undefined;
  void send();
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
    closed = [];
    egoCenter = undefined;
    egoMode = "all";
    pendingReveal = undefined;
    focusedFile = undefined;
    sessionViewChoice = undefined;
  });
  panel.onDidChangeViewState(() => {
    if (stale) void send();
  });
  panel.webview.onDidReceiveMessage(async (message: {
    type: string;
    level?: GraphLevel;
    module?: string;
    peer?: string;
    language?: string;
    file?: string;
    line?: number;
    on?: boolean;
    folder?: string;
    role?: string;
    id?: string;
    direction?: GraphDirection;
    node?: GraphNodeInput;
    egoMode?: EgoMode;
    egoCenter?: string;
    pattern?: string;
    violationId?: string;
    mode?: string;
    groupBy?: string;
    label?: string;
  }) => {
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
      void send();
    } else if (message.type === "compact") {
      await context.globalState.update(CompactKey, message.on === true);
      void send();
    } else if (message.type === "transitive") {
      await context.globalState.update(TransitiveKey, message.on === true);
      void send();
    } else if (message.type === "hubs") {
      await context.globalState.update(HubsKey, message.on === true);
      void send();
    } else if (message.type === "ego") {
      egoMode = message.egoMode === "1" || message.egoMode === "2" || message.egoMode === "blast" ? message.egoMode : "all";
      egoCenter = egoMode === "all" ? undefined : message.egoCenter;
      void send();
    } else if (message.type === "unfold" && message.folder !== undefined) {
      const target = message.folder;
      closed = closed.filter((f) => f !== target && !target.startsWith(`${f}/`));
      if (!opened.includes(target)) opened.push(target);
      void send();
    } else if (message.type === "foldFolder" && message.folder !== undefined) {
      const target = message.folder;
      opened = opened.filter((f) => f !== target && !f.startsWith(`${target}/`));
      if (!closed.includes(target)) closed.push(target);
      void send();
    } else if (message.type === "fold") {
      opened = [];
      closed = [];
      void send();
    } else if (message.type === "uml") {
      uml = message.on === true;
      await context.globalState.update(TypeViewKey, uml ? "uml" : "graph");
      void send();
    } else if (message.type === "viewMode" && (message.mode === "architecture" || message.mode === "graph" || message.mode === "dsm")) {
      const cfg = vscode.workspace.getConfiguration("nomos");
      const seen = cfg.inspect("graph.viewMode");
      const target = seen?.workspaceFolderValue !== undefined
        ? vscode.ConfigurationTarget.WorkspaceFolder
        : seen?.workspaceValue !== undefined
          ? vscode.ConfigurationTarget.Workspace
          : vscode.ConfigurationTarget.Global;
      sessionViewChoice = undefined;
      await cfg.update("graph.viewMode", message.mode, target);
      void send();
    } else if (message.type === "typeViewMode" && (message.mode === "type-arch" || message.mode === "type-graph" || message.mode === "type-uml")) {
      const next: TypeViewMode = message.mode === "type-uml" ? "uml" : message.mode === "type-graph" ? "graph" : "architecture";
      uml = next === "uml";
      await context.globalState.update(TypeViewKey, next);
      void send();
    } else if (message.type === "typeGroupBy" && (message.groupBy === "role" || message.groupBy === "file")) {
      await context.globalState.update(TypeGroupKey, message.groupBy);
      void send();
    } else if (message.type === "excludeModule" && message.module) {
      await excludeModuleFlow({ module: message.module, folder: message.folder, label: message.label });
    } else if (message.type === "manageExcludes") {
      await vscode.commands.executeCommand("nomos.manageExcludes");
    } else if (message.type === "level") {
      level = message.level === "type" && focus ? "type" : "module";
      if (level === "type" && focus) focus = { module: focus.module };
      if (level === "module") focusedFile = undefined;
      egoCenter = undefined;
      egoMode = "all";
      void send();
    } else if (message.type === "focus" && message.module) {
      focus = { module: message.module, peer: message.peer };
      focusedFile = undefined;
      level = "type";
      egoCenter = undefined;
      egoMode = "all";
      void send();
    } else if (message.type === "focusFile" && message.module && message.file) {
      focus = { module: message.module };
      focusedFile = message.file;
      level = "type";
      egoCenter = undefined;
      egoMode = "all";
      void send();
    } else if (message.type === "archPattern" && typeof message.pattern === "string") {
      const nextPattern = resolveArchitecturePattern(message.pattern);
      const cfg = vscode.workspace.getConfiguration("nomos");
      const seen = cfg.inspect("architecture.pattern");
      const target = seen?.workspaceFolderValue !== undefined
        ? vscode.ConfigurationTarget.WorkspaceFolder
        : seen?.workspaceValue !== undefined
          ? vscode.ConfigurationTarget.Workspace
          : vscode.ConfigurationTarget.Global;
      await cfg.update("architecture.pattern", nextPattern, target);
      void send();
    } else if ((message.type === "archCopyAi" || message.type === "archAskAi") && lastArchReport) {
      const violation = message.violationId ? lastArchReport.violations.find((v) => v.id === message.violationId) : undefined;
      const t = interfaceTranslator();
      if (message.type === "archCopyAi") await copyArchitectureAiContext(runs(), lastArchReport, violation, t);
      else await askAiAboutArchitecture(runs(), lastArchReport, violation, t);
    } else if (message.type === "open" && message.file) {
      const run = runs().find((r) => r.language === message.language);
      if (!run) return;
      const line = Math.max((message.line ?? 1) - 1, 0);
      await openNextToGraph(vscode.Uri.file(path.join(run.root, message.file)), line, panel?.viewColumn);
    }
  });
}

/** Opens the module graph (or DSM), unfolds the target module's folder if needed, and centers + highlights the node (Stage 22, 29, 32). */
export function revealModuleInGraph(context: vscode.ExtensionContext, runs: () => AnalysisRun[], target: { module: string; folder: string; file?: string }): void {
  if (target.folder) {
    closed = closed.filter((f) => f !== target.folder && !target.folder.startsWith(`${f}/`));
    if (!opened.includes(target.folder)) opened.push(target.folder);
  }
  level = "module";
  focusedFile = undefined;
  egoCenter = undefined;
  egoMode = "all";
  pendingReveal = { module: target.module, file: target.file };
  const existed = panel !== undefined;
  showGraph(context, runs, false);
  if (existed) void send();
}

/** Moves the graph out of the main window, which keeps the whole screen for the code. */
export async function openGraphWindow(context: vscode.ExtensionContext, runs: () => AnalysisRun[]): Promise<void> {
  showGraph(context, runs);
  await vscode.commands.executeCommand("workbench.action.moveEditorToNewWindow");
}
