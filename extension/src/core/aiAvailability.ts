/**
 * Pure logic deciding whether AI action buttons ("AI context" and "Ask AI")
 * should be shown in Nomos UI surfaces and Quick Fixes.
 */

export type AiButtonsMode = "auto" | "always" | "never";

export interface AiSignals {
  /** At least one chat model is available via vscode.lm.selectChatModels(). */
  readonly hasChatModels: boolean;
  /** At least one known AI coding assistant extension is installed in the editor. */
  readonly hasAiExtension: boolean;
}

export interface AiButtonVisibility {
  readonly copyAi: boolean;
  readonly askAi: boolean;
}

/**
 * Well-known VS Code / fork AI assistant extensions (some of which do not
 * register a provider in vscode.lm, so checking extension IDs helps in auto mode).
 */
export const KNOWN_AI_EXTENSION_IDS: readonly string[] = [
  "github.copilot-chat",
  "github.copilot",
  "saoudrizwan.claude-dev",
  "rooveterinaryinc.roo-cline",
  "continue.continue",
  "anthropic.claude-code",
  "codeium.codeium",
  "sourcegraph.cody-ai",
  "supermaven.supermaven",
  "kilocode.kilo-code",
  "google.geminicodeassist",
  "amazonwebservices.amazon-q-vscode",
];

const KNOWN_AI_SET = new Set(KNOWN_AI_EXTENSION_IDS.map((id) => id.toLowerCase()));

export function resolveAiButtonsMode(raw: unknown): AiButtonsMode {
  return raw === "always" || raw === "never" || raw === "auto" ? raw : "auto";
}

export function hasKnownAiExtension(installedExtensionIds: readonly string[]): boolean {
  for (const id of installedExtensionIds) {
    if (KNOWN_AI_SET.has(id.toLowerCase())) return true;
  }
  return false;
}

export function resolveAiButtonVisibility(mode: AiButtonsMode, signals: AiSignals): AiButtonVisibility {
  if (mode === "never") return { copyAi: false, askAi: false };
  if (mode === "always") return { copyAi: true, askAi: true };
  return {
    copyAi: signals.hasChatModels || signals.hasAiExtension,
    askAi: signals.hasChatModels,
  };
}
