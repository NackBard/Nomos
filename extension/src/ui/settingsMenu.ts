import * as vscode from "vscode";
import { resolveAiButtonsMode } from "../core/aiAvailability";
import { resolveArchitecturePattern } from "../core/architecture";
import { resolveGraphViewMode } from "../core/graphOps";
import { resolveCodeLensMode } from "../core/views";
import { interfaceTranslator } from "./translate";

/** Where a setting is written: where it is already set for this workspace, otherwise for the user. */
function targetOf(key: string): vscode.ConfigurationTarget {
  const seen = vscode.workspace.getConfiguration("nomos").inspect(key);
  if (seen?.workspaceFolderValue !== undefined) return vscode.ConfigurationTarget.WorkspaceFolder;
  if (seen?.workspaceValue !== undefined) return vscode.ConfigurationTarget.Workspace;
  return vscode.ConfigurationTarget.Global;
}

async function update(key: string, value: unknown): Promise<void> {
  await vscode.workspace.getConfiguration("nomos").update(key, value, targetOf(key));
}

/**
 * A short menu of the settings a person changes most (metrics above the code, how findings look, analysis on save),
 * with the practices and the full settings one step away. It stays open until Escape, so several can be changed.
 */
export async function showSettingsMenu(extensionId: string): Promise<void> {
  const t = interfaceTranslator();
  const lensModes: Record<string, { label: string; detail: string }> = {
    notable: { label: t("Notable only"), detail: t("Functions and types with higher complexity or coupling.") },
    all: { label: t("All functions and types"), detail: t("Metrics above every function and type.") },
    off: { label: t("Hidden"), detail: t("No CodeLens above the code.") },
  };
  const looks: Record<string, { label: string; detail: string }> = {
    hint: { label: t("Faint hints"), detail: t("Dots under the code; not in the Problems panel.") },
    information: { label: t("Underlined"), detail: t("Blue underlines, listed in the Problems panel.") },
    level: { label: t("By the rule's level"), detail: t("Yellow warnings and red errors as the rule says, in the Problems panel.") },
    off: { label: t("Hidden in the editor"), detail: t("Only in the Findings view.") },
  };
  const graphViews: Record<string, { label: string; detail: string }> = {
    architecture: { label: t("Architecture view"), detail: t("Show modules grouped by architectural pattern layers and highlight direction violations.") },
    graph: { label: t("Dependency graph"), detail: t("Always draw the directed layered graph.") },
    dsm: { label: t("DSM matrix"), detail: t("Always show the Dependency Structure Matrix.") },
    auto: { label: t("Auto (ask on large projects)"), detail: t("Shows the graph; offers the DSM matrix when the project exceeds the threshold.") },
  };
  const archPatterns: Record<string, { label: string; detail: string }> = {
    auto: { label: t("Auto-detect"), detail: t("Detect the closest structural pattern from module names and topology.") },
    layered: { label: t("Layered (N-tier)"), detail: t("Presentation → Application → Domain → Infrastructure → Shared") },
    onion: { label: t("Onion / Clean"), detail: t("Adapters/UI → Application → Domain + Shared") },
    hexagonal: { label: t("Hexagonal (Ports & Adapters)"), detail: t("Driving → Ports / Core ← Driven + Shared") },
    mvc: { label: t("MVC / MVVM"), detail: t("View ↔ Controller/ViewModel → Model + Shared") },
    microkernel: { label: t("Microkernel (Core + Plugins)"), detail: t("Central Kernel with independent Plugins around it") },
    pipeline: { label: t("Pipes & Filters (Pipeline)"), detail: t("Unidirectional processing stages Stage 1 → Stage 2 → …") },
  };
  const aiButtonsModes: Record<string, { label: string; detail: string }> = {
    auto: { label: t("Auto (when AI agent is connected)"), detail: t("Show AI context and Ask AI buttons only when a chat model or AI extension is detected.") },
    always: { label: t("Always show"), detail: t("Always show AI context and Ask AI buttons (for example, to paste context into external AI tools).") },
    never: { label: t("Hidden"), detail: t("Hide AI context and Ask AI buttons in panels and Quick Fixes.") },
  };
  const on = t("on"), off = t("off");
  for (;;) {
    const settings = vscode.workspace.getConfiguration("nomos");
    const lens = resolveCodeLensMode(settings.get("codeLens", "notable"));
    const look = settings.get<string>("diagnostics", "hint");
    const onSave = settings.get<boolean>("analyzeOnSave", false);
    const graphView = resolveGraphViewMode(settings.get("graph.viewMode", "architecture"));
    const archPattern = resolveArchitecturePattern(settings.get("architecture.pattern", "auto"));
    const aiButtons = resolveAiButtonsMode(settings.get("ai.uiButtons", "auto"));
    const items: (vscode.QuickPickItem & { id: string })[] = [
      { id: "codeLens", label: `$(symbol-numeric) ${t("Metrics above the code")}`, description: (lensModes[lens] ?? lensModes.notable).label, detail: t("CodeLens above functions and types.") },
      { id: "diagnostics", label: `$(eye) ${t("Findings in the editor")}`, description: (looks[look] ?? looks.hint).label, detail: t("The Findings view lists them in every case.") },
      { id: "graphView", label: `$(type-hierarchy) ${t("Dependency graph view")}`, description: (graphViews[graphView] ?? graphViews.auto).label, detail: t("Switch between the graph, DSM matrix and Architecture view.") },
      { id: "archPattern", label: `$(layers) ${t("Architecture pattern")}`, description: (archPatterns[archPattern] ?? archPatterns.auto).label, detail: t("Pattern lens for Architecture view, Problems (ARCH001) and Score.") },
      { id: "aiButtons", label: `$(sparkle) ${t("AI buttons")}`, description: (aiButtonsModes[aiButtons] ?? aiButtonsModes.auto).label, detail: t("Show or hide AI context and Ask AI buttons in panels and Quick Fixes.") },
      { id: "analyzeOnSave", label: `$(save) ${t("Analyze after saving")}`, description: onSave ? on : off, detail: t("Runs the analysis again after a file is saved.") },
      { id: "practices", label: `$(checklist) ${t("Practices…")}`, detail: t("Which rules run; metrics are shown either way.") },
      { id: "excludes", label: `$(exclude) ${t("Excluded paths & modules…")}`, detail: t("Inspect, exclude, or restore third-party folders, .gitignore, and submodules.") },
      { id: "tutorial", label: `$(book) ${t("Quick Tour…")}`, detail: t("Open the interactive step-by-step introduction to Nomos.") },
      { id: "all", label: `$(settings-gear) ${t("All Nomos settings…")}` },
    ];
    const picked = await vscode.window.showQuickPick(items, { title: t("Nomos: Settings"), placeHolder: t("Choose a setting to change") });
    if (!picked) return;
    if (picked.id === "codeLens") {
      const choice = await vscode.window.showQuickPick(
        Object.entries(lensModes).map(([id, m]) => ({ id, label: m.label, detail: m.detail, description: id === lens ? t("current") : undefined })),
        { title: t("Metrics above the code") });
      if (choice && choice.id !== lens) await update("codeLens", choice.id);
    } else if (picked.id === "graphView") {
      const choice = await vscode.window.showQuickPick(
        Object.entries(graphViews).map(([id, v]) => ({ id, label: v.label, detail: v.detail, description: id === graphView ? t("current") : undefined })),
        { title: t("Dependency graph view") });
      if (choice && choice.id !== graphView) await update("graph.viewMode", choice.id);
    } else if (picked.id === "archPattern") {
      const choice = await vscode.window.showQuickPick(
        Object.entries(archPatterns).map(([id, p]) => ({ id, label: p.label, detail: p.detail, description: id === archPattern ? t("current") : undefined })),
        { title: t("Architecture pattern") });
      if (choice && choice.id !== archPattern) await update("architecture.pattern", choice.id);
    } else if (picked.id === "aiButtons") {
      const choice = await vscode.window.showQuickPick(
        Object.entries(aiButtonsModes).map(([id, m]) => ({ id, label: m.label, detail: m.detail, description: id === aiButtons ? t("current") : undefined })),
        { title: t("AI buttons") });
      if (choice && choice.id !== aiButtons) await update("ai.uiButtons", choice.id);
    } else if (picked.id === "analyzeOnSave") await update("analyzeOnSave", !onSave);
    else if (picked.id === "diagnostics") {
      const choice = await vscode.window.showQuickPick(
        Object.entries(looks).map(([id, l]) => ({ id, label: l.label, detail: l.detail, description: id === look ? t("current") : undefined })),
        { title: t("Findings in the editor") });
      if (choice && choice.id !== look) await update("diagnostics", choice.id);
    } else if (picked.id === "practices") {
      await vscode.commands.executeCommand("nomos.choosePractices");
      return;
    } else if (picked.id === "excludes") {
      await vscode.commands.executeCommand("nomos.manageExcludes");
      return;
    } else if (picked.id === "tutorial") {
      await vscode.commands.executeCommand("nomos.showTutorial");
      return;
    } else {
      await vscode.commands.executeCommand("workbench.action.openSettings", `@ext:${extensionId}`);
      return;
    }
  }
}
