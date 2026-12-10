import fs from "node:fs";
import path from "node:path";
import * as vscode from "vscode";
import {
  DefaultExcludeGlobs,
  parseGitignore,
  parseGitmodules,
  resolveExcludeSetting,
} from "../core/scope";
import type { ScopeRules } from "../core/scope";
import { interfaceTranslator } from "./translate";

/** Reads `nomos.exclude`, `.gitignore` (when enabled) and `.gitmodules` (when enabled) for a workspace folder. */
export function readFolderScopeRules(folder: string): ScopeRules {
  const cfg = vscode.workspace.getConfiguration("nomos", vscode.Uri.file(folder));
  const excludeGlobs = resolveExcludeSetting(cfg.get("exclude", DefaultExcludeGlobs));
  const respectGitignore = cfg.get<boolean>("respectGitignore", true);
  const excludeGitSubmodules = cfg.get<boolean>("excludeGitSubmodules", true);

  let gitignoreRules: ScopeRules["gitignoreRules"] = [];
  if (respectGitignore) {
    const gitignorePath = path.join(folder, ".gitignore");
    if (fs.existsSync(gitignorePath)) {
      try {
        gitignoreRules = parseGitignore(fs.readFileSync(gitignorePath, "utf8"));
      } catch {
        gitignoreRules = [];
      }
    }
  }

  let submoduleGlobs: string[] = [];
  if (excludeGitSubmodules) {
    const gitmodulesPath = path.join(folder, ".gitmodules");
    if (fs.existsSync(gitmodulesPath)) {
      try {
        submoduleGlobs = parseGitmodules(fs.readFileSync(gitmodulesPath, "utf8"));
      } catch {
        submoduleGlobs = [];
      }
    }
  }

  return { excludeGlobs, gitignoreRules, submoduleGlobs };
}

function configTargetForExclude(): vscode.ConfigurationTarget {
  return vscode.workspace.workspaceFolders?.length
    ? vscode.ConfigurationTarget.Workspace
    : vscode.ConfigurationTarget.Global;
}

/**
 * Interactive one-click flow to exclude a module or its parent folder from analysis.
 * Saves into Workspace `nomos.exclude` and offers an Undo toast.
 */
export async function excludeModuleFlow(target: { module: string; folder?: string; label?: string }): Promise<void> {
  const t = interfaceTranslator();
  const label = target.label || target.module;
  const folder = (target.folder || "").replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
  const topFolder = folder ? folder.split("/")[0] : "";

  const choices: (vscode.QuickPickItem & { pattern: string })[] = [];
  if (folder) {
    choices.push({
      pattern: `${folder}/**`,
      label: `$(folder) ${t("Exclude folder {0}/**", folder)}`,
      detail: t("Hides all modules and findings under {0}/", folder),
    });
  }
  if (topFolder && topFolder !== folder) {
    choices.push({
      pattern: `${topFolder}/**`,
      label: `$(folder-library) ${t("Exclude top folder {0}/**", topFolder)}`,
      detail: t("Hides all modules and findings under {0}/", topFolder),
    });
  }
  choices.push({
    pattern: target.module,
    label: `$(symbol-module) ${t("Exclude only module {0}", label)}`,
    detail: t("Hides this module and its findings from graphs, Score, and Problems"),
  });

  const picked = await vscode.window.showQuickPick(choices, {
    title: t("Exclude from Nomos analysis"),
    placeHolder: t("Choose what to exclude for {0}", label),
  });
  if (!picked) return;

  const cfg = vscode.workspace.getConfiguration("nomos");
  const current = resolveExcludeSetting(cfg.get("exclude", DefaultExcludeGlobs));
  if (current.includes(picked.pattern)) return;

  const next = [...current, picked.pattern];
  const targetScope = configTargetForExclude();
  await cfg.update("exclude", next, targetScope);

  const undo = t("Undo");
  const manage = t("Manage exclusions");
  void vscode.window
    .showInformationMessage(t("Excluded \"{0}\" from Nomos analysis.", picked.pattern), undo, manage)
    .then(async (answer) => {
      if (answer === undo) {
        const latest = resolveExcludeSetting(vscode.workspace.getConfiguration("nomos").get("exclude", DefaultExcludeGlobs));
        await vscode.workspace.getConfiguration("nomos").update(
          "exclude",
          latest.filter((p) => p !== picked.pattern),
          targetScope,
        );
      } else if (answer === manage) {
        await vscode.commands.executeCommand("nomos.manageExcludes");
      }
    });
}

/**
 * Interactive manager to inspect and restore excluded paths/modules, toggle `.gitignore` / `.gitmodules`,
 * or reset exclusions to defaults. Prompts to re-analyze when a restored rule was excluded before analysis.
 */
export async function manageExcludesFlow(
  getModuleCount: () => number,
  getExcludedModules: () => string[],
): Promise<void> {
  const t = interfaceTranslator();
  const defaultSet = new Set(DefaultExcludeGlobs);
  const targetScope = configTargetForExclude();

  for (;;) {
    const cfg = vscode.workspace.getConfiguration("nomos");
    const current = resolveExcludeSetting(cfg.get("exclude", DefaultExcludeGlobs));
    const respectGitignore = cfg.get<boolean>("respectGitignore", true);
    const excludeSubmodules = cfg.get<boolean>("excludeGitSubmodules", true);
    const customRules = current.filter((p) => !defaultSet.has(p));
    const builtInRules = current.filter((p) => defaultSet.has(p));
    const hiddenModules = getExcludedModules();
    const on = t("on"), off = t("off");

    type Item = vscode.QuickPickItem & { action?: string; pattern?: string };
    const items: Item[] = [];

    if (customRules.length > 0) {
      items.push({ label: t("Custom exclusions (click to restore)"), kind: vscode.QuickPickItemKind.Separator });
      for (const p of customRules) {
        items.push({
          action: "remove",
          pattern: p,
          label: `$(close) ${p}`,
          description: t("restore"),
          detail: t("Remove this rule from nomos.exclude to include it in analysis again"),
        });
      }
    }

    if (builtInRules.length > 0) {
      items.push({ label: t("Built-in third-party exclusions (click to restore)"), kind: vscode.QuickPickItemKind.Separator });
      for (const p of builtInRules) {
        items.push({
          action: "remove",
          pattern: p,
          label: `$(package) ${p}`,
          description: t("default · restore"),
        });
      }
    }

    items.push({ label: t("Automatic scope rules"), kind: vscode.QuickPickItemKind.Separator });
    items.push({
      action: "toggleGitignore",
      label: `$(git-branch) ${t("Respect .gitignore")}`,
      description: respectGitignore ? on : off,
      detail: t("Automatically skip paths ignored by the repository .gitignore"),
    });
    items.push({
      action: "toggleSubmodules",
      label: `$(repo-forked) ${t("Exclude git submodules (.gitmodules)")}`,
      description: excludeSubmodules ? on : off,
      detail: t("Automatically skip paths declared in .gitmodules"),
    });

    items.push({ label: t("Actions"), kind: vscode.QuickPickItemKind.Separator });
    items.push({
      action: "add",
      label: `$(add) ${t("Add exclude pattern…")}`,
      detail: t("Add a folder glob (e.g. libs/**) or module name to nomos.exclude"),
    });
    items.push({
      action: "reset",
      label: `$(discard) ${t("Reset exclusions to defaults")}`,
      detail: t("Restore the default third-party folder list"),
    });

    if (hiddenModules.length > 0) {
      items.push({ label: t("Currently hidden modules ({0})", hiddenModules.length), kind: vscode.QuickPickItemKind.Separator });
      for (const mod of hiddenModules.slice(0, 15)) {
        items.push({ label: `$(eye-closed) ${mod}`, description: t("hidden") });
      }
    }

    const picked = await vscode.window.showQuickPick(items, {
      title: t("Nomos: Excluded paths & modules"),
      placeHolder: t("Click a rule to restore it, or toggle automatic exclusions"),
    });
    if (!picked || !picked.action) return;

    const beforeCount = getModuleCount();
    let restoredSomething = false;

    if (picked.action === "remove" && picked.pattern) {
      await cfg.update("exclude", current.filter((p) => p !== picked.pattern), targetScope);
      restoredSomething = true;
    } else if (picked.action === "toggleGitignore") {
      await cfg.update("respectGitignore", !respectGitignore, targetScope);
      if (respectGitignore) restoredSomething = true;
    } else if (picked.action === "toggleSubmodules") {
      await cfg.update("excludeGitSubmodules", !excludeSubmodules, targetScope);
      if (excludeSubmodules) restoredSomething = true;
    } else if (picked.action === "add") {
      const value = await vscode.window.showInputBox({
        title: t("Add exclude pattern"),
        prompt: t("Enter a glob (e.g. libs/**) or exact module name to exclude"),
        placeHolder: "third_party/**",
      });
      const trimmed = value?.trim().replaceAll("\\", "/");
      if (trimmed && !current.includes(trimmed)) {
        await cfg.update("exclude", [...current, trimmed], targetScope);
      }
    } else if (picked.action === "reset") {
      await cfg.update("exclude", undefined, targetScope);
      restoredSomething = true;
    }

    if (restoredSomething) {
      // Give configuration listener a tick to re-apply scope on rawRuns.
      await new Promise((r) => setTimeout(r, 80));
      if (getModuleCount() <= beforeCount) {
        const reanalyze = t("Re-analyze workspace");
        void vscode.window
          .showInformationMessage(
            t("Exclusion updated. Re-analyze the workspace to include files that were skipped during the previous run."),
            reanalyze,
          )
          .then((ans) => {
            if (ans === reanalyze) void vscode.commands.executeCommand("nomos.analyze");
          });
      }
    }
  }
}
