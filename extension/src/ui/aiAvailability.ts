/**
 * Tracks whether a VS Code language model (vscode.lm) or a known AI assistant
 * extension is available, so Nomos can hide "AI context" / "Ask AI" buttons
 * cleanly when no AI agent is connected.
 */
import * as vscode from "vscode";
import type { AiButtonVisibility, AiSignals } from "../core/aiAvailability";
import { hasKnownAiExtension, resolveAiButtonsMode, resolveAiButtonVisibility } from "../core/aiAvailability";

let signals: AiSignals = { hasChatModels: false, hasAiExtension: false };

function detectExtensionSignal(): boolean {
  return hasKnownAiExtension(vscode.extensions.all.map((e) => e.id));
}

async function detectChatModelsSignal(): Promise<boolean> {
  try {
    const lm = (vscode as unknown as { lm?: { selectChatModels?: (selector?: Record<string, unknown>) => Thenable<readonly unknown[]> } }).lm;
    if (!lm?.selectChatModels) return false;
    const models = await lm.selectChatModels({});
    return Array.isArray(models) && models.length > 0;
  } catch {
    return false;
  }
}

export function aiButtonVisibility(): AiButtonVisibility {
  const mode = resolveAiButtonsMode(vscode.workspace.getConfiguration("nomos").get("ai.uiButtons", "auto"));
  return resolveAiButtonVisibility(mode, signals);
}

/**
 * Initializes reactive tracking of AI availability and returns a disposable.
 * Calls `onChange` whenever the detected availability changes.
 */
export function initAiAvailability(onChange: () => void): vscode.Disposable {
  const disposables: vscode.Disposable[] = [];
  let disposed = false;

  signals = { ...signals, hasAiExtension: detectExtensionSignal() };

  const refreshModels = async (): Promise<void> => {
    const next = await detectChatModelsSignal();
    if (disposed || next === signals.hasChatModels) return;
    signals = { ...signals, hasChatModels: next };
    onChange();
  };

  void refreshModels();

  const lm = (vscode as unknown as { lm?: { onDidChangeChatModels?: vscode.Event<void> } }).lm;
  if (lm?.onDidChangeChatModels) {
    disposables.push(lm.onDidChangeChatModels(() => { void refreshModels(); }));
  }

  disposables.push(
    vscode.extensions.onDidChange(() => {
      const next = detectExtensionSignal();
      if (next !== signals.hasAiExtension) {
        signals = { ...signals, hasAiExtension: next };
        onChange();
      }
      void refreshModels();
    }),
  );

  return {
    dispose: () => {
      disposed = true;
      for (const d of disposables) d.dispose();
    },
  };
}
