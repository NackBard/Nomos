import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as vscode from "vscode";
import { createHash } from "node:crypto";
import { analyzeArchitecture, resolveArchitecturePattern, resolveLayerRules, shouldReportInProblems } from "./core/architecture";
import { BundleFolderName, PacksFileName, collectRegistry, detectWorkspacePacks, findRuntime, implicitWorkspace, inspectCommand, launchConfig, missingPacks, readPacks, readRegistry, selectBundled, writeWorkspaceFile } from "./core/bundle";
import type { DetectedPack, Registry, RuntimeHost, RuntimeRequirement } from "./core/bundle";
import { diffRuns, formatDelta, loadSnapshotData, saveSnapshot, snapshotPath } from "./core/cache";
import type { RunDelta } from "./core/cache";
import { analyzerCacheDir, mergeRuns, planAffected, runKey } from "./core/incremental";
import type { AffectedAnalyzer, IncrementalCandidate } from "./core/incremental";
import type { AnalysisRun, AnalyzerConfig, Finding, Workspace } from "./core/model";
import { RulesFileName, localeOf, localizeFinding, readRules } from "./core/l10n";
import type { Translate } from "./core/l10n";
import { PracticesFileName, choiceToStore, describePractices, practiceText, readPractices, unchosenPractices } from "./core/practices";
import { WorkspaceFileName, analyze, readWorkspace, writePractices } from "./core/runner";
import type { Manifest } from "./core/runner";
import { analyzerExcludeGlobs, filterRunScope } from "./core/scope";
import { confidenceText, fileContext, findModuleTarget, lensesFor, resolveCodeLensMode } from "./core/views";
import type { RevealTarget } from "./core/views";
import { exportClassDiagram } from "./ui/exportDiagram";
import type { DiagramTarget } from "./ui/exportDiagram";
import { openGraphWindow, refreshGraph, revealModuleInGraph, setExcludedModulesProvider, showGraph } from "./ui/graphPanel";
import { showSettingsMenu } from "./ui/settingsMenu";
import { maybeOfferTutorial, showTutorial } from "./ui/tutorialPanel";
import { manageExcludesFlow, readFolderScopeRules } from "./ui/excludeManager";
import { interfaceTranslator } from "./ui/translate";
import { SidebarViewProvider } from "./ui/sidebarView";
import type { SidebarFindingItem } from "./ui/sidebarView";
import { NomosCodeActionProvider } from "./ui/codeActions";
import { askAiAboutFinding, copyFindingAiContext } from "./ui/aiBridge";
import { initAiAvailability } from "./ui/aiAvailability";
import { ScorePanel } from "./score/panel";
import type { ScoreInspectTarget } from "./score/panel";
import { registerAi } from "./ai/register";
import { ParadigmsTree, locationOf } from "./ui/trees";
import type { ModuleRef, TreeTexts } from "./ui/trees";

/** Language packs the person declined to be asked about again, kept in globalState (D-062). */
const DeclinedPacksKey = "nomos.declinedPacks";

/** What the end-to-end test and the agents/score extensions read (D-063, D-065); the extension has no other public surface. */
export interface NomosApi { runs(): AnalysisRun[]; previousRuns?(): AnalysisRun[]; isStale?(): boolean; errors(): string[]; registry(): Registry; onDidAnalyze: vscode.Event<void> }

const severities: Record<Finding["level"], vscode.DiagnosticSeverity> = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  note: vscode.DiagnosticSeverity.Information,
};

/** How findings look in the editor (`nomos.diagnostics`); undefined means they are not shown there, only in the tree. */
function diagnosticSeverity(finding: Finding): vscode.DiagnosticSeverity | undefined {
  switch (vscode.workspace.getConfiguration("nomos").get<string>("diagnostics", "hint")) {
    case "off": return undefined;
    case "information": return vscode.DiagnosticSeverity.Information;
    case "level": return severities[finding.level];
    default: return vscode.DiagnosticSeverity.Hint;
  }
}

function registrySignature(reg: Registry): string {
  return reg.analyzers
    .map((a) => `${a.language}\u0000${a.folder ?? ""}\u0000${a.command.join("\u0001")}`)
    .sort()
    .join("\n");
}

function workspaceFolders(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
}

/** One analyzer to run in one folder; preparing it may ask for a runtime, so it is deferred and fails on its own. */
interface Planned { language: string; folder: string; prepare(): Promise<{ config: AnalyzerConfig; workspace: Workspace; configFile?: string }> }

const SaveDebounceMs = 400;

function manifestKey(folder: string, language: string): string {
  return `${language}\u0000${path.resolve(folder)}`;
}

/** Practices chosen for a folder without nomos.json (D-050); undefined means every practice. */
function settingPractices(folder: string): string[] | undefined {
  const value = vscode.workspace.getConfiguration("nomos", vscode.Uri.file(folder)).get<string[] | null>("practices");
  return Array.isArray(value) ? value : undefined;
}

/** The practices that apply in a folder: nomos.json decides when present, the setting otherwise. */
function folderPractices(folder: string): string[] | undefined {
  return fs.existsSync(path.join(folder, WorkspaceFileName)) ? readWorkspace(folder).practices : settingPractices(folder);
}

async function hasFiles(folder: string, globs: string[]): Promise<boolean> {
  for (const glob of globs) {
    if ((await vscode.workspace.findFiles(new vscode.RelativePattern(folder, glob), undefined, 1)).length) return true;
  }
  return false;
}

function toDiagnostic(finding: Finding, severity: vscode.DiagnosticSeverity, t: Translate): vscode.Diagnostic {
  const { range } = locationOf(finding);
  const diagnostic = new vscode.Diagnostic(range, t("{0} (heuristic, {1} confidence)", finding.message, confidenceText(finding.confidence, t)), severity);
  diagnostic.source = "nomos";
  diagnostic.code = finding.ruleId;
  return diagnostic;
}

/** Levels of facts diagnostics; the message itself is the analyzer's. */
function levelName(level: string, t: Translate): string {
  const names: Record<string, string> = { info: t("info"), warning: t("warning"), error: t("error") };
  return names[level] ?? level;
}

class MetricLens implements vscode.CodeLensProvider {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;

  constructor(private readonly runs: () => AnalysisRun[], private readonly t: Translate) {}

  refresh(): void {
    this.changed.fire();
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const mode = resolveCodeLensMode(vscode.workspace.getConfiguration("nomos").get("codeLens", "notable"));
    if (mode === "off") return [];
    const t = this.t;
    const tooltip = t("Open in Nomos Score");
    return this.runs().flatMap((run) => {
      const file = path.relative(run.root, document.uri.fsPath).replaceAll("\\", "/");
      return lensesFor(run.facts, file, mode).map((lens) => {
        const line = Math.min(lens.line - 1, document.lineCount - 1);
        return new vscode.CodeLens(new vscode.Range(line, 0, line, 0), {
          title: lens.text,
          tooltip,
          command: "nomos.inspectScore",
          arguments: [{ language: run.language, root: run.root, role: "type", id: lens.entityId }],
        });
      });
    });
  }
}

export function activate(context: vscode.ExtensionContext): NomosApi {
  let rawRuns: AnalysisRun[] = [];
  let runs: AnalysisRun[] = [];
  let previousRuns: AnalysisRun[] = [];
  let excludedModules: string[] = [];
  let lastDeltas: RunDelta[] = [];

  function applyScope(source: AnalysisRun[]): AnalysisRun[] {
    const hidden = new Set<string>();
    const scoped = source.map((run) => {
      const result = filterRunScope(run, readFolderScopeRules(run.root));
      for (const m of result.excludedModules) hidden.add(m);
      return result.run;
    });
    excludedModules = [...hidden].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return scoped;
  }
  setExcludedModulesProvider(() => excludedModules);
  let stale = false;
  let errors: string[] = [];
  let running: AbortController | undefined;
  const manifestCache = new Map<string, Manifest>();
  const globsByRunKey = new Map<string, string[]>();
  const dirtyByFolder = new Map<string, Set<string>>();
  const dirtyAllFolders = new Set<string>();
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  const output = vscode.window.createOutputChannel("Nomos");
  const analyzedEvent = new vscode.EventEmitter<void>();
  const diagnostics = vscode.languages.createDiagnosticCollection("nomos");
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left);
  status.command = "nomos.analyze";
  const paradigms = new ParadigmsTree();
  const t = interfaceTranslator();
  const lenses = new MetricLens(() => runs, t);
  let detectedPacks: DetectedPack[] = [];
  const findSidebarFinding = (item: SidebarFindingItem): { run: AnalysisRun; finding: Finding } | undefined => {
    const run = runs.find((r) => r.language === item.language && r.root === item.root);
    if (!run) return undefined;
    const finding = run.findings.find((f) => f.file === item.file && f.startLine === item.startLine && f.ruleId === item.ruleId)
      ?? run.findings.find((f) => f.file === item.file && f.ruleId === item.ruleId);
    return finding ? { run, finding } : undefined;
  };
  const sidebar = new SidebarViewProvider(context.extensionUri, localeOf(vscode.env.language), {
    onAnalyze: () => { void vscode.commands.executeCommand("nomos.analyze"); },
    onAnalyzeChanged: () => { void vscode.commands.executeCommand("nomos.analyzeChanged"); },
    onShowGraph: () => { void vscode.commands.executeCommand("nomos.showGraph"); },
    onRevealInGraph: (target) => { void vscode.commands.executeCommand("nomos.revealInGraph", target); },
    onOpenScore: (target) => { void vscode.commands.executeCommand("nomos.openModuleScore", target); },
    onCopyAiFinding: (item) => {
      const matched = findSidebarFinding(item);
      if (matched) void copyFindingAiContext(matched.run, matched.finding, t);
    },
    onAskAiFinding: (item) => {
      const matched = findSidebarFinding(item);
      if (matched) void askAiAboutFinding(matched.run, matched.finding, t);
    },
    onInstallPack: (packId) => { void installLanguagePack(packId); },
  });
  const bundleFolder = context.asAbsolutePath(BundleFolderName);
  const storage = context.globalStorageUri.fsPath;
  const runtimes = new Map<string, Promise<string>>();
  const catalog = readPractices(context.asAbsolutePath(PracticesFileName));
  const rules = readRules(context.asAbsolutePath(RulesFileName));
  const knownPacks = readPacks(context.asAbsolutePath(PacksFileName));
  /** Packs offered in this session, so that each analysis does not ask again. */
  const offered = new Set<string>();
  /** Packs that would analyze files found by the last analysis, for the status bar tooltip. */
  let missingIds = new Set<string>();
  /** Whether an analysis has run, so that a change of extensions before it starts nothing. */
  let analyzed = false;
  const scorePanel = new ScorePanel({
    extensionUri: context.extensionUri,
    locale: localeOf(vscode.env.language),
    t,
    runs: () => runs,
    previousRuns: () => previousRuns,
    analyze: analyzeAll,
    revealInGraph: async (target) => { await vscode.commands.executeCommand("nomos.revealInGraph", target); },
  });
  const texts: TreeTexts = { t, rules, unchosen: (run, ruleId) => unchosenPractices(catalog, folderPractices(run.root), ruleId, t) };
  /** Practices per analyzed folder, for the status bar tooltip. */
  let practiceLines: string[] = [];

  /**
   * The program a runtime requirement names. A required runtime comes from its extension, installed on the person's
   * consent; an optional one (with `path`) is the extension's answer for the folder or a program in PATH (D-057).
   */
  function runtimePath(requirement: RuntimeRequirement, language: string, folder: string, bundle: string): Promise<string> {
    const optional = requirement.path !== undefined;
    // The whole requirement is the key: runtimes found in PATH have no extension or command, and two of them must not share one.
    const key = JSON.stringify(requirement) + (optional ? "\n" + folder : "");
    const known = runtimes.get(key);
    if (known) return known;
    const pending = optional ? optionalRuntime(requirement, language, folder, bundle) : requiredRuntime(requirement, language);
    runtimes.set(key, pending);
    pending.catch(() => runtimes.delete(key));
    return pending;
  }

  async function requiredRuntime(requirement: RuntimeRequirement, language: string): Promise<string> {
    if (!vscode.extensions.getExtension((requirement.extension ?? ""))) {
      const install = t("Install");
      const choice = await vscode.window.showInformationMessage(
        t("Nomos needs {0} to analyze the {1} files of this workspace. The extension {2} provides it.", requirement.name, language, (requirement.extension ?? "")), install);
      if (choice !== install) throw new Error(t("{0}: skipped, {1} is not available (the extension {2} was not installed)", language, requirement.name, (requirement.extension ?? "")));
      await vscode.commands.executeCommand("workbench.extensions.installExtension", (requirement.extension ?? ""));
    }
    // A just-installed extension reaches the extension host a little later; its commands exist only after that.
    const provider = await installedExtension(requirement.extension ?? "", 60000);
    if (!provider) throw new Error(t("{0}: skipped, {1} is not available (the extension {2} was not installed)", language, requirement.name, (requirement.extension ?? "")));
    await provider.activate();
    const result = await vscode.commands.executeCommand<Record<string, unknown> | undefined>(
      requirement.command ?? "", { ...requirement.argument, requestingExtensionId: context.extension.id });
    const value = requirement.resultField ? result?.[requirement.resultField] : result;
    if (typeof value !== "string" || !value) throw new Error(t("{0}: {1} did not provide {2}", language, requirement.extension ?? "", requirement.name));
    return value;
  }

  /** The extension once VS Code has loaded it, or undefined after the timeout. */
  function installedExtension(id: string, timeout: number): Promise<vscode.Extension<unknown> | undefined> {
    const present = vscode.extensions.getExtension(id);
    if (present) return Promise.resolve(present);
    return new Promise((resolve) => {
      const done = (extension: vscode.Extension<unknown> | undefined): void => { clearTimeout(timer); listener.dispose(); resolve(extension); };
      const listener = vscode.extensions.onDidChange(() => { const loaded = vscode.extensions.getExtension(id); if (loaded) done(loaded); });
      const timer = setTimeout(() => done(vscode.extensions.getExtension(id)), timeout);
    });
  }

  async function optionalRuntime(requirement: RuntimeRequirement, language: string, folder: string, bundle: string): Promise<string> {
    const host: RuntimeHost = {
      hasExtension: (id) => vscode.extensions.getExtension(id) !== undefined,
      execute: (command, argument) => Promise.resolve(vscode.commands.executeCommand(command, { ...argument, requestingExtensionId: context.extension.id })),
      setting: (key, folder) => vscode.workspace.getConfiguration(undefined, vscode.Uri.file(folder)).get(key),
      environment: (name) => process.env[name],
      usable: (program, args) => new Promise((resolve) => execFile(program, args, { timeout: 20000, windowsHide: true }, (error) => resolve(!error))),
    };
    const found = await findRuntime(requirement, folder, host, bundle);
    if (found) return found;
    const open = t("Open download page");
    const programs = (requirement.path ?? []).join(", ");
    const message = requirement.extension
      ? t("Nomos needs {0} to analyze the {1} files of this workspace. Neither the extension {2} nor PATH ({3}) gives one.", requirement.name, language, requirement.extension, programs)
      : t("Nomos needs {0} to analyze the {1} files of this workspace. None of the settings and variables {2} nor PATH ({3}) gives one.",
        requirement.name, language, [...(requirement.settings ?? []), ...(requirement.environment ?? [])].join(", "), programs);
    void vscode.window.showWarningMessage(message, ...(requirement.installUrl ? [open] : [])).then((choice) => {
      if (choice === open && requirement.installUrl) void vscode.env.openExternal(vscode.Uri.parse(requirement.installUrl));
    });
    throw new Error(t("{0}: skipped, {1} was not found", language, requirement.name));
  }

  /** The analyzers of the installed language packs, then those of the core's own bundle (D-062). */
  function registry(): Registry {
    const extensions = vscode.extensions.all.map((e) => ({ id: e.id, extensionPath: e.extensionPath, packageJSON: e.packageJSON as unknown }));
    return collectRegistry(extensions, readRegistry(bundleFolder), bundleFolder);
  }
  let lastRegistryKey = registrySignature(registry());

  async function installLanguagePack(packId: string): Promise<void> {
    try {
      await vscode.commands.executeCommand("workbench.extensions.installExtension", packId);
    } catch (error) {
      // Not in the Marketplace, or no network: say so instead of failing silently.
      const vsix = t("Install from VSIX…");
      const answer = await vscode.window.showWarningMessage(
        t("Nomos could not install the language pack {0}: {1}. It can be installed from a VSIX file.", packId, error instanceof Error ? error.message : String(error)), vsix);
      if (answer === vsix) await vscode.commands.executeCommand("workbench.extensions.action.installVSIX");
    }
  }

  /** Scans workspace folders for known language packs without running any analyzer (Stage 26, D-042). */
  async function refreshOnboarding(): Promise<void> {
    const folders = workspaceFolders();
    if (!folders.length || runs.length) return;
    const publisher = String((context.extension.packageJSON as { publisher?: string }).publisher ?? "");
    const installedIds = vscode.extensions.all.map((e) => e.id);
    const currentRegistry = registry();
    const merged = new Map<string, DetectedPack>();
    for (const folder of folders) {
      const found = await detectWorkspacePacks(knownPacks, publisher, installedIds, currentRegistry, (globs) => hasFiles(folder, globs));
      for (const pack of found) {
        const prev = merged.get(pack.id);
        if (!prev) {
          merged.set(pack.id, { ...pack, languages: [...pack.languages] });
        } else {
          for (const lang of pack.languages) if (!prev.languages.includes(lang)) prev.languages.push(lang);
          prev.installed = prev.installed && pack.installed;
        }
      }
    }
    detectedPacks = [...merged.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (!runs.length) refreshSidebar();
  }

  /** Offers the known packs whose files the folder has; each pack once a session, never after "Don't ask again". */
  async function offerPacks(folder: string, installed: Registry): Promise<void> {
    const publisher = String((context.extension.packageJSON as { publisher?: string }).publisher);
    const missing = await missingPacks(knownPacks, publisher, vscode.extensions.all.map((e) => e.id), installed, (globs) => hasFiles(folder, globs));
    for (const pack of missing) {
      missingIds.add(pack.id);
      const declined = context.globalState.get<string[]>(DeclinedPacksKey, []);
      if (offered.has(pack.id) || declined.includes(pack.id)) continue;
      offered.add(pack.id);
      const install = t("Install");
      const never = t("Don't ask again");
      void vscode.window.showInformationMessage(t("Nomos can analyze the {0} files of this workspace with the language pack {1}.", pack.languages.join(", "), pack.id), install, never)
        .then(async (choice) => {
          // Installing changes the extensions; the listener below analyzes again.
          if (choice === install) await installLanguagePack(pack.id);
          else if (choice === never) await context.globalState.update(DeclinedPacksKey, [...declined, pack.id]);
        });
    }
  }

  /** nomos.json decides when present; otherwise the installed analyzers that find their files (D-046, D-062). */
  async function plan(folder: string): Promise<Planned[]> {
    if (fs.existsSync(path.join(folder, WorkspaceFileName))) {
      const workspace = readWorkspace(folder);
      return workspace.analyzers.map((config) => ({ language: config.language, folder, prepare: async () => ({ config, workspace }) }));
    }
    const installed = registry();
    await offerPacks(folder, installed);
    const selected = await selectBundled(installed, (globs) => hasFiles(folder, globs));
    return selected.map((analyzer) => ({
      language: analyzer.language,
      folder,
      prepare: async () => {
        const runtime = analyzer.runtime ? await runtimePath(analyzer.runtime, analyzer.language, folder, analyzer.folder ?? bundleFolder) : undefined;
        const config = launchConfig(analyzer, bundleFolder, storage, runtime);
        const practices = settingPractices(folder);
        const excludes = analyzerExcludeGlobs(readFolderScopeRules(folder));
        const workspace = implicitWorkspace(config, practices, excludes);
        if (practices === undefined && excludes.length === 0) return { config, workspace };
        // Without nomos.json the chosen practices and exclude globs reach the analyzer through a workspace file of our own (D-050).
        const key = createHash("sha256").update(folder).digest("hex").slice(0, 16) + "-" + analyzer.language;
        return { config, workspace, configFile: writeWorkspaceFile(workspace, storage, key) };
      },
    }));
  }

  /** Findings in the editor; the setting only changes how they look, so a change needs no new analysis. */
  function showDiagnostics(): void {
    diagnostics.clear();
    const config = vscode.workspace.getConfiguration("nomos");
    const look = config.get<string>("diagnostics", "hint");
    if (look === "off") return;
    const includeInfo = config.get<boolean>("diagnostics.includeInfo", false);
    const byFile = new Map<string, vscode.Diagnostic[]>();
    for (const run of runs) {
      for (const finding of run.findings) {
        if (!includeInfo && finding.severity === "info") continue;
        const severity = diagnosticSeverity(finding);
        if (severity === undefined) return;
        const uri = vscode.Uri.file(path.join(run.root, finding.file));
        const list = byFile.get(uri.toString()) ?? [];
        list.push(toDiagnostic({ ...finding, file: uri.fsPath }, severity, t));
        byFile.set(uri.toString(), list);
      }
    }
    // Architecture pattern deviations (ARCH001, D-076): only in manual mode or auto with high confidence.
    if (runs.length) {
      const pattern = resolveArchitecturePattern(config.get("architecture.pattern", "auto"));
      const layerRules = resolveLayerRules(config.get("architecture.layerRules", {}));
      const archReport = analyzeArchitecture(runs, pattern, layerRules);
      if (shouldReportInProblems(archReport)) {
        const archSeverity = look === "level" ? vscode.DiagnosticSeverity.Warning
          : look === "information" ? vscode.DiagnosticSeverity.Information
            : vscode.DiagnosticSeverity.Hint;
        for (const v of archReport.violations) {
          if (!v.file) continue;
          const run = runs.find((r) => r.language === v.language) ?? runs[0];
          if (!run) continue;
          const uri = vscode.Uri.file(path.join(run.root, v.file));
          const line = Math.max(0, v.line - 1);
          const range = new vscode.Range(line, 0, line, 0);
          const message = t(
            "Architecture ({0}): {1} from {2} ({3}) to {4} ({5}) (heuristic, {6} confidence)",
            archReport.pattern,
            v.kind,
            v.fromName,
            v.fromRole,
            v.toName,
            v.toRole,
            confidenceText(v.confidence, t),
          );
          const diag = new vscode.Diagnostic(range, message, archSeverity);
          diag.source = "nomos";
          diag.code = v.ruleId;
          const list = byFile.get(uri.toString()) ?? [];
          list.push(diag);
          byFile.set(uri.toString(), list);
        }
      }
    }
    for (const [uri, list] of byFile) diagnostics.set(vscode.Uri.parse(uri), list);
  }

  function scoreInspector(): string | undefined {
    return inspectCommand(vscode.extensions.all.map((e) => ({ id: e.id, extensionPath: e.extensionPath, packageJSON: e.packageJSON as unknown })));
  }

  function activeEditorPath(): string | undefined {
    return vscode.window.activeTextEditor?.document.uri.scheme === "file" ? vscode.window.activeTextEditor.document.uri.fsPath : undefined;
  }

  function updateFileContext(active: string | undefined): void {
    void vscode.commands.executeCommand("setContext", "nomos.hasScore", true);
    const hasFileModule = Boolean(active && fileContext(runs, (root) => path.relative(root, active))?.module);
    void vscode.commands.executeCommand("setContext", "nomos.hasFileModule", hasFileModule);
  }

  function refreshSidebar(): void {
    const active = activeEditorPath();
    updateFileContext(active);
    sidebar.update(runs, active, lastDeltas, stale, true, t, runs.length ? undefined : { packs: detectedPacks });
  }

  function refreshCurrentFile(): void {
    const active = activeEditorPath();
    updateFileContext(active);
    sidebar.updateCurrentFile(runs, active, t);
  }

  function snapshotGlobs(): Record<string, string[]> {
    const record: Record<string, string[]> = {};
    for (const [key, globs] of globsByRunKey) if (globs.length) record[key] = globs;
    return record;
  }

  function rememberManifest(folder: string, root: string, manifest: Manifest): void {
    manifestCache.set(manifestKey(folder, manifest.language), manifest);
    if (manifest.files?.length) globsByRunKey.set(runKey(manifest.language, root), manifest.files);
  }

  function folderOfPath(filePath: string): string | undefined {
    const resolved = path.resolve(filePath);
    let best: string | undefined;
    for (const folder of workspaceFolders()) {
      const rel = path.relative(folder, resolved);
      if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
        if (!best || folder.length > best.length) best = folder;
      }
    }
    return best;
  }

  function candidatesForFolder(folder: string): IncrementalCandidate[] {
    if (fs.existsSync(path.join(folder, WorkspaceFileName))) {
      try {
        const workspace = readWorkspace(folder);
        const root = path.resolve(folder, workspace.root ?? ".");
        return workspace.analyzers.map((a) => {
          const key = runKey(a.language, root);
          const run = runs.find((r) => runKey(r.language, r.root) === key);
          const globs = manifestCache.get(manifestKey(folder, a.language))?.files ?? globsByRunKey.get(key);
          return { folder, root, language: a.language, globs, run };
        });
      } catch {
        return [];
      }
    }
    const root = path.resolve(folder);
    return registry().analyzers.map((a) => {
      const key = runKey(a.language, root);
      const run = runs.find((r) => runKey(r.language, r.root) === key);
      return { folder, root, language: a.language, globs: a.files, run };
    });
  }

  function pendingAffected(): AffectedAnalyzer[] {
    const candidates = workspaceFolders().flatMap((folder) => candidatesForFolder(folder));
    return planAffected(candidates, dirtyByFolder, dirtyAllFolders);
  }

  function hasPendingDirty(): boolean {
    return dirtyAllFolders.size > 0 || [...dirtyByFolder.values()].some((set) => set.size > 0);
  }

  function updateStatus(planned = runs.length): void {
    const total = runs.reduce((sum, run) => sum + run.findings.length, 0);
    const scores = runs.filter((r) => r.facts.health).map((r) => `${r.language} ${r.facts.health!.score}`).join(", ");
    if (planned === 0) {
      // "0 findings" here would read as a clean result although nothing ran.
      status.command = "nomos.analyze";
      status.text = `$(telescope) ${t("Nomos: nothing to analyze")}`;
      status.tooltip = [t("No folder has a nomos.json or files that an installed analyzer reads. Click to analyze again."),
        ...(missingIds.size ? [t("Language packs for the files found: {0}", [...missingIds].join(", "))] : [])].join("\n");
    } else {
      const affectedLanguages = stale ? [...new Set(pendingAffected().map((a) => a.language))] : [];
      status.command = stale && affectedLanguages.length ? "nomos.analyzeChanged" : "nomos.analyze";
      const counted = total === 1 ? t("Nomos: {0} finding", total) : t("Nomos: {0} findings", total);
      const totalDelta = lastDeltas.reduce((sum, d) => sum + d.findingsDelta, 0);
      const deltaMark = lastDeltas.length && totalDelta !== 0 ? ` (${formatDelta(totalDelta)})` : "";
      const staleMark = stale ? ` · ${t("stale")}` : "";
      status.text = `${stale ? "$(history)" : "$(telescope)"} ${counted}${deltaMark}${scores ? ` · ${t("health {0}", scores)}` : ""}${staleMark}`;
      const deltaLines = lastDeltas.map((d) =>
        t("{0}: findings {1}, LOC {2}, cycles {3}", d.language, formatDelta(d.findingsDelta), formatDelta(d.locDelta), formatDelta(d.cyclesDelta)));
      const staleTip = affectedLanguages.length
        ? t("Files changed since the last analysis ({0}). Click to update changed languages.", affectedLanguages.join(", "))
        : t("Files changed since the last analysis. Click to analyze again.");
      status.tooltip = [
        stale ? staleTip : t("Statistics for your own analysis, not a verdict. Click to analyze again."),
        ...deltaLines,
        ...practiceLines,
      ].join("\n");
    }
    status.show();
  }

  function publish(planned = runs.length): void {
    showDiagnostics();
    refreshSidebar();
    paradigms.update(runs, texts);
    lenses.refresh();
    refreshGraph();
    scorePanel.refresh();
    updateStatus(planned);
  }

  async function analyzeAll(): Promise<void> {
    // The analyzers are commands of nomos.json and programs named by workspace settings: never in an untrusted folder.
    // package.json already keeps the extension off there; this guards against being called anyway (D-069).
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage(t("Nomos analyzes only a trusted folder: it runs the commands of nomos.json and programs named by the workspace settings."));
      return;
    }
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
    dirtyByFolder.clear();
    dirtyAllFolders.clear();
    manifestCache.clear();
    running?.abort();
    const controller = new AbortController();
    running = controller;
    const fresh: AnalysisRun[] = [];
    const failures: string[] = [];
    let planned = 0;
    missingIds = new Set<string>();
    if (!analyzed) void vscode.commands.executeCommand("setContext", "nomos.analyzed", true);
    analyzed = true;
    const lines: string[] = [];
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: t("Nomos: analyzing") }, async () => {
      for (const folder of workspaceFolders()) {
        try {
          const chosen = describePractices(catalog, folderPractices(folder), t);
          lines.push(workspaceFolders().length > 1 ? t("Practices in {0}: {1}", path.basename(folder), chosen) : t("Practices: {0}", chosen));
          for (const item of await plan(folder)) {
            planned++;
            try {
              const { config, workspace, configFile } = await item.prepare();
              const root = path.resolve(folder, workspace.root ?? ".");
              const run = await analyze(config, folder, workspace, controller.signal, configFile, t, {
                cacheDir: analyzerCacheDir(storage, folder, item.language),
                changedStorage: storage,
                onManifest: (manifest) => rememberManifest(folder, root, manifest),
              });
              fresh.push({ ...run, findings: run.findings.map((finding) => localizeFinding(finding, rules, t.locale)) });
              for (const d of run.facts.diagnostics) output.appendLine(`${run.language}: ${levelName(d.level, t)}: ${d.file ? `${d.file}: ` : ""}${d.message}`);
            } catch (e) {
              failures.push((e as Error).message);
            }
          }
        } catch (e) {
          planned++;
          failures.push((e as Error).message);
        }
      }
    });
    if (running !== controller) return;
    running = undefined;
    const scopedFresh = applyScope(fresh);
    if (runs.length) {
      previousRuns = runs;
      lastDeltas = diffRuns(previousRuns, scopedFresh);
    }
    stale = hasPendingDirty();
    rawRuns = fresh;
    runs = scopedFresh;
    errors = failures;
    practiceLines = lines;
    const folders = workspaceFolders();
    if (folders.length && fresh.length) {
      try { saveSnapshot(snapshotPath(storage, folders), fresh, snapshotGlobs()); } catch { /* cache is best-effort */ }
    }
    publish(planned);
    analyzedEvent.fire();
    for (const message of failures) {
      output.appendLine(`${levelName("error", t)}: ${message}`);
      void vscode.window.showErrorMessage(`Nomos: ${message}`);
    }
    const partial = fresh.filter((r) => r.partial).map((r) => r.language);
    if (partial.length) void vscode.window.showWarningMessage(t("Nomos: partial result for {0}: some files were not parsed. See the Nomos output.", partial.join(", ")));
  }

  /** Re-runs only the analyzers whose files changed, preserving unaffected languages (Stage 23.3, D-071). */
  async function analyzeIncremental(): Promise<void> {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage(t("Nomos analyzes only a trusted folder: it runs the commands of nomos.json and programs named by the workspace settings."));
      return;
    }
    if (!runs.length) {
      await analyzeAll();
      return;
    }
    const affected = pendingAffected();
    if (!affected.length) {
      dirtyByFolder.clear();
      dirtyAllFolders.clear();
      stale = false;
      updateStatus();
      return;
    }
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
    // Snapshot and clear pending dirty state so edits made during the run are queued for the next cycle.
    const byFolder = new Map<string, Map<string, AffectedAnalyzer>>();
    for (const item of affected) {
      const map = byFolder.get(item.folder) ?? new Map<string, AffectedAnalyzer>();
      map.set(item.language, item);
      byFolder.set(item.folder, map);
    }
    dirtyByFolder.clear();
    dirtyAllFolders.clear();

    running?.abort();
    const controller = new AbortController();
    running = controller;
    const fresh: AnalysisRun[] = [];
    const succeededKeys = new Set<string>();
    const failures: string[] = [];
    const langsLabel = [...new Set(affected.map((a) => a.language))].join(", ");

    await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: t("Nomos: updating {0}", langsLabel) }, async () => {
      for (const [folder, targets] of byFolder) {
        try {
          const plannedItems = await plan(folder);
          for (const item of plannedItems) {
            const target = targets.get(item.language);
            if (!target) continue;
            try {
              const { config, workspace, configFile } = await item.prepare();
              const root = path.resolve(folder, workspace.root ?? ".");
              const cachedManifest = manifestCache.get(manifestKey(folder, item.language));
              const run = await analyze(config, folder, workspace, controller.signal, configFile, t, {
                cacheDir: analyzerCacheDir(storage, folder, item.language),
                changedFiles: target.changedFiles,
                changedStorage: storage,
                manifest: cachedManifest,
                onManifest: (manifest) => rememberManifest(folder, root, manifest),
              });
              fresh.push({ ...run, findings: run.findings.map((finding) => localizeFinding(finding, rules, t.locale)) });
              succeededKeys.add(runKey(run.language, run.root));
              for (const d of run.facts.diagnostics) output.appendLine(`${run.language}: ${levelName(d.level, t)}: ${d.file ? `${d.file}: ` : ""}${d.message}`);
            } catch (e) {
              failures.push((e as Error).message);
            }
          }
        } catch (e) {
          failures.push((e as Error).message);
        }
      }
    });
    if (running !== controller) return;
    running = undefined;
    const mergedRaw = mergeRuns(rawRuns.length ? rawRuns : runs, fresh, succeededKeys);
    const merged = applyScope(mergedRaw);
    previousRuns = runs;
    lastDeltas = diffRuns(previousRuns, merged);
    rawRuns = mergedRaw;
    runs = merged;
    errors = failures;
    stale = hasPendingDirty();
    const folders = workspaceFolders();
    if (folders.length && merged.length) {
      try { saveSnapshot(snapshotPath(storage, folders), merged, snapshotGlobs()); } catch { /* cache is best-effort */ }
    }
    publish(merged.length);
    analyzedEvent.fire();
    for (const message of failures) {
      output.appendLine(`${levelName("error", t)}: ${message}`);
      void vscode.window.showErrorMessage(`Nomos: ${message}`);
    }
    const partial = fresh.filter((r) => r.partial).map((r) => r.language);
    if (partial.length) void vscode.window.showWarningMessage(t("Nomos: partial result for {0}: some files were not parsed. See the Nomos output.", partial.join(", ")));
  }

  function scheduleIncremental(): void {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      void analyzeIncremental();
    }, SaveDebounceMs);
  }

  function recordFileChanges(filePaths: readonly string[]): void {
    let anyRelevant = false;
    for (const rawPath of filePaths) {
      if (!rawPath) continue;
      const normalized = rawPath.replaceAll("\\", "/");
      if (normalized.includes("/.nomos/") || normalized.endsWith("/.nomos")) continue;
      const folder = folderOfPath(rawPath);
      if (!folder) continue;
      if (path.basename(rawPath) === WorkspaceFileName && path.resolve(path.dirname(rawPath)) === path.resolve(folder)) {
        dirtyAllFolders.add(folder);
        for (const key of [...manifestCache.keys()]) if (key.endsWith(`\u0000${path.resolve(folder)}`)) manifestCache.delete(key);
        anyRelevant = true;
        continue;
      }
      const candidates = candidatesForFolder(folder);
      const probe = new Map<string, Set<string>>([[folder, new Set([rawPath])]]);
      if (planAffected(candidates, probe, new Set()).length === 0) continue;
      const set = dirtyByFolder.get(folder) ?? new Set<string>();
      set.add(rawPath);
      dirtyByFolder.set(folder, set);
      anyRelevant = true;
    }
    if (!anyRelevant) return;
    if (vscode.workspace.getConfiguration("nomos").get<boolean>("analyzeOnSave", false)) {
      if (runs.length) scheduleIncremental();
      else void analyzeAll();
    } else if (runs.length) {
      stale = true;
      updateStatus();
      refreshSidebar();
    }
  }

  /** Lets the person tick the practices to look at; the choice goes to nomos.json when the folder has one, else to the settings. */
  async function choosePractices(): Promise<void> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const target = folders.length > 1 ? await vscode.window.showWorkspaceFolderPick({ placeHolder: t("Folder whose practices to choose") }) : folders[0];
    if (!target) return;
    const folder = target.uri.fsPath;
    const hasFile = fs.existsSync(path.join(folder, WorkspaceFileName));
    const current = new Set(folderPractices(folder) ?? catalog.map((p) => p.id));
    const items = catalog.map((p) => ({ label: practiceText(p, t).title, description: p.id, detail: practiceText(p, t).description, picked: current.has(p.id), id: p.id }));
    const picked = await vscode.window.showQuickPick(items, {
      canPickMany: true,
      title: t("Nomos: practices to look at"),
      placeHolder: t("Rules of unticked practices do not run; metrics are shown either way"),
    });
    if (!picked) return;
    const chosen = choiceToStore(catalog, picked.map((p) => p.id));
    if (hasFile) {
      const write = t("Write to nomos.json");
      const answer = await vscode.window.showInformationMessage(t("{0} has nomos.json, which decides its practices. Write the choice into it?", path.basename(folder)), { modal: true }, write);
      if (answer !== write) return;
      writePractices(folder, chosen);
      await analyzeAll();
    } else {
      // The configuration listener runs the analysis.
      await vscode.workspace.getConfiguration("nomos", target.uri).update("practices", chosen, vscode.ConfigurationTarget.WorkspaceFolder);
    }
  }

  // Opening the side bar starts nothing: the analysis and the graph run only from their buttons (D-042).
  const sidebarRegistration = vscode.window.registerWebviewViewProvider("nomos.sidebar", sidebar, { webviewOptions: { retainContextWhenHidden: true } });
  refreshSidebar();

  function extractModuleRef(arg: unknown): ModuleRef | undefined {
    if (!arg || typeof arg !== "object") return undefined;
    const node = arg as { moduleRef?: ModuleRef; language?: string; root?: string; module?: string };
    if (node.moduleRef) return node.moduleRef;
    if (node.module) {
      const run = runs.find((r) => (!node.language || r.language === node.language) && r.facts.modules.some((m) => m.id === node.module));
      if (run) return { language: run.language, root: run.root, module: node.module };
    }
    return undefined;
  }

  context.subscriptions.push(
    output, analyzedEvent, diagnostics, status, sidebarRegistration,
    initAiAvailability(() => {
      refreshSidebar();
      refreshGraph();
      scorePanel.refresh();
    }),
    { dispose: () => { if (saveTimer) clearTimeout(saveTimer); } },
    vscode.window.registerTreeDataProvider("nomos.paradigms", paradigms),
    vscode.languages.registerCodeLensProvider({ scheme: "file" }, lenses),
    vscode.languages.registerCodeActionsProvider(
      { scheme: "file" },
      new NomosCodeActionProvider(() => runs, t),
      { providedCodeActionKinds: NomosCodeActionProvider.providedCodeActionKinds },
    ),
    vscode.window.onDidChangeActiveTextEditor(() => refreshCurrentFile()),
    vscode.commands.registerCommand("nomos.askAiFinding", (arg?: { run: AnalysisRun; finding: Finding }) => {
      if (arg?.run && arg.finding) void askAiAboutFinding(arg.run, arg.finding, t);
    }),
    vscode.commands.registerCommand("nomos.copyAiFinding", (arg?: { run: AnalysisRun; finding: Finding }) => {
      if (arg?.run && arg.finding) void copyFindingAiContext(arg.run, arg.finding, t);
    }),
    vscode.commands.registerCommand("nomos.analyze", analyzeAll),
    vscode.commands.registerCommand("nomos.analyzeChanged", analyzeIncremental),
    vscode.commands.registerCommand("nomos.showGraph", () => showGraph(context, () => runs)),
    vscode.commands.registerCommand("nomos.openGraphWindow", () => openGraphWindow(context, () => runs)),
    vscode.commands.registerCommand("nomos.showScore", () => scorePanel.showSystem()),
    vscode.commands.registerCommand("nomos.openScoreWindow", () => scorePanel.openWindow()),
    vscode.commands.registerCommand("nomos.inspectScore", (target?: ScoreInspectTarget) => scorePanel.inspect(target)),
    vscode.commands.registerCommand("nomos.choosePractices", choosePractices),
    vscode.commands.registerCommand("nomos.settings", () => showSettingsMenu(context.extension.id)),
    vscode.commands.registerCommand("nomos.showTutorial", () => showTutorial(context)),
    vscode.commands.registerCommand("nomos.manageExcludes", () => manageExcludesFlow(
      () => runs.reduce((sum, r) => sum + r.facts.modules.length, 0),
      () => excludedModules,
    )),
    vscode.commands.registerCommand("nomos.exportClassDiagram", (target?: DiagramTarget) => exportClassDiagram(runs, target)),
    vscode.commands.registerCommand("nomos.revealInGraph", (arg?: unknown) => {
      const ref = extractModuleRef(arg);
      const explicit: RevealTarget | undefined = ref
        ? { language: ref.language, module: ref.module }
        : arg && typeof arg === "object"
          ? (arg as RevealTarget)
          : undefined;
      const active = vscode.window.activeTextEditor?.document.uri.scheme === "file" ? vscode.window.activeTextEditor.document.uri.fsPath : undefined;
      const resolved = findModuleTarget(runs, explicit, active ? (root) => path.relative(root, active) : undefined);
      if (!resolved) {
        void vscode.window.showInformationMessage(runs.length ? t("This file is not part of the last analysis.") : t("No data yet: run Nomos: Analyze Workspace."));
        return;
      }
      revealModuleInGraph(context, () => runs, resolved);
    }),
    vscode.commands.registerCommand("nomos.openModuleScore", async (arg?: unknown) => {
      const ref = extractModuleRef(arg);
      if (!ref) return;
      const command = scoreInspector();
      if (command && command !== "nomos.inspectScore") {
        await vscode.commands.executeCommand(command, { language: ref.language, root: ref.root, role: "module", id: ref.module });
      } else {
        await scorePanel.inspect({ language: ref.language, root: ref.root, role: "module", id: ref.module });
      }
    }),
    // A language pack installed, removed, enabled or disabled changes what can run (D-062).
    vscode.extensions.onDidChange(() => {
      const nextKey = registrySignature(registry());
      if (nextKey === lastRegistryKey) return;
      lastRegistryKey = nextKey;
      if (!runs.length) void refreshOnboarding();
      if (analyzed && !running) void analyzeAll();
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("nomos.practices")) void analyzeAll();
      if (event.affectsConfiguration("nomos.diagnostics")) showDiagnostics();
      // The metrics above the code appear or go at once, without a new analysis.
      if (event.affectsConfiguration("nomos.codeLens")) lenses.refresh();
      if (event.affectsConfiguration("nomos.graph.direction") || event.affectsConfiguration("nomos.graph.viewMode") || event.affectsConfiguration("nomos.graph.dsmThreshold")) {
        refreshGraph(event.affectsConfiguration("nomos.graph.viewMode") || event.affectsConfiguration("nomos.graph.dsmThreshold"));
      }
      if (event.affectsConfiguration("nomos.architecture.pattern") || event.affectsConfiguration("nomos.architecture.layerRules")) {
        showDiagnostics();
        refreshGraph();
        scorePanel.refresh();
      }
      if (event.affectsConfiguration("nomos.ai.uiButtons")) {
        refreshSidebar();
        refreshGraph();
        scorePanel.refresh();
      }
      if (
        event.affectsConfiguration("nomos.exclude")
        || event.affectsConfiguration("nomos.respectGitignore")
        || event.affectsConfiguration("nomos.excludeGitSubmodules")
      ) {
        if (rawRuns.length) {
          runs = applyScope(rawRuns);
          publish(runs.length);
          analyzedEvent.fire();
        }
      }
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (document.uri.scheme === "file") recordFileChanges([document.uri.fsPath]);
    }),
    vscode.workspace.onDidCreateFiles((event) => {
      recordFileChanges(event.files.filter((u) => u.scheme === "file").map((u) => u.fsPath));
    }),
    vscode.workspace.onDidDeleteFiles((event) => {
      recordFileChanges(event.files.filter((u) => u.scheme === "file").map((u) => u.fsPath));
    }),
    vscode.workspace.onDidRenameFiles((event) => {
      recordFileChanges(event.files.flatMap((pair) => [pair.oldUri, pair.newUri]).filter((u) => u.scheme === "file").map((u) => u.fsPath));
    }),
  );

  let restoredFromCache = false;
  // Restore the last analysis from globalStorage on startup without running any analyzer (Stage 23.1, D-042).
  const folders = workspaceFolders();
  if (vscode.workspace.isTrusted && folders.length) {
    const cached = loadSnapshotData(snapshotPath(storage, folders));
    if (cached?.runs.length) {
      restoredFromCache = true;
      rawRuns = cached.runs;
      runs = applyScope(rawRuns);
      if (cached.fileGlobs) {
        for (const [key, globs] of Object.entries(cached.fileGlobs)) globsByRunKey.set(key, globs);
      }
      analyzed = true;
      void vscode.commands.executeCommand("setContext", "nomos.analyzed", true);
      publish(runs.length);
      analyzedEvent.fire();
    } else {
      void refreshOnboarding();
    }
  } else {
    void refreshOnboarding();
  }

  if (context.extensionMode !== vscode.ExtensionMode.Test && folders.length > 0 && !restoredFromCache) {
    maybeOfferTutorial(context);
  }

  const api: NomosApi = { runs: () => runs, previousRuns: () => previousRuns, isStale: () => stale, errors: () => errors, registry, onDidAnalyze: analyzedEvent.event };
  registerAi(context, api);
  return api;
}

export function deactivate(): void {}

