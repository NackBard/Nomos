import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { interfaceTranslator } from "./translate";
import { tutorialPage, tutorialStrings } from "./tutorialPage";

const TutorialPromptedKey = "nomos.tutorialPrompted";

const AllowedCommands = new Set([
  "nomos.analyze",
  "nomos.showGraph",
  "nomos.revealInGraph",
  "nomos.showScore",
  "nomos.settings",
]);

let panel: vscode.WebviewPanel | undefined;

/** Opens (or focuses) the interactive Nomos Quick Tour webview panel. */
export function showTutorial(context: vscode.ExtensionContext): void {
  if (panel) {
    panel.reveal(vscode.ViewColumn.Active);
    return;
  }
  const t = interfaceTranslator();
  const strings = tutorialStrings(t);
  panel = vscode.window.createWebviewPanel(
    "nomos.tutorial",
    strings.pageTitle,
    { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
    { enableScripts: true, retainContextWhenHidden: true },
  );
  panel.iconPath = vscode.Uri.joinPath(context.extensionUri, "media", "icon.svg");
  panel.webview.html = tutorialPage(randomBytes(16).toString("hex"), strings, t.locale);

  panel.onDidDispose(() => {
    panel = undefined;
  });

  panel.webview.onDidReceiveMessage(async (message: { type?: string; command?: string }) => {
    if (message.type === "close") {
      panel?.dispose();
    } else if (message.type === "run" && typeof message.command === "string" && AllowedCommands.has(message.command)) {
      await vscode.commands.executeCommand(message.command);
    }
  });
}

/**
 * On the very first activation of Nomos, gently asks whether the user wants to open the Quick Tour.
 * Never opens a tab without explicit user consent and never asks twice.
 */
export function maybeOfferTutorial(context: vscode.ExtensionContext): void {
  if (context.globalState.get<boolean>(TutorialPromptedKey, false)) return;
  void context.globalState.update(TutorialPromptedKey, true);
  const t = interfaceTranslator();
  const start = t("Start tour");
  const later = t("Not now");
  void vscode.window
    .showInformationMessage(
      t("Welcome to Nomos! Would you like to take a short interactive tour of Architecture View, metrics, and Score?"),
      start,
      later,
    )
    .then((choice) => {
      if (choice === start) showTutorial(context);
    });
}
