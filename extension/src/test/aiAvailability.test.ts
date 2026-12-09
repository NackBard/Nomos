import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hasKnownAiExtension, resolveAiButtonsMode, resolveAiButtonVisibility } from "../core/aiAvailability";

describe("aiAvailability", () => {
  it("resolves mode with safe auto fallback", () => {
    assert.equal(resolveAiButtonsMode("auto"), "auto");
    assert.equal(resolveAiButtonsMode("always"), "always");
    assert.equal(resolveAiButtonsMode("never"), "never");
    assert.equal(resolveAiButtonsMode("unknown"), "auto");
    assert.equal(resolveAiButtonsMode(undefined), "auto");
  });

  it("detects known AI extensions case-insensitively", () => {
    assert.equal(hasKnownAiExtension([]), false);
    assert.equal(hasKnownAiExtension(["ms-dotnettools.csharp", "golang.go"]), false);
    assert.equal(hasKnownAiExtension(["GitHub.copilot-chat"]), true);
    assert.equal(hasKnownAiExtension(["saoudrizwan.claude-dev"]), true);
    assert.equal(hasKnownAiExtension(["anthropic.claude-code"]), true);
  });

  it("hides both buttons in auto mode when no AI agent is connected", () => {
    assert.deepEqual(
      resolveAiButtonVisibility("auto", { hasChatModels: false, hasAiExtension: false }),
      { copyAi: false, askAi: false },
    );
  });

  it("shows only copyAi in auto mode when an AI extension exists without vscode.lm models", () => {
    assert.deepEqual(
      resolveAiButtonVisibility("auto", { hasChatModels: false, hasAiExtension: true }),
      { copyAi: true, askAi: false },
    );
  });

  it("shows both buttons in auto mode when vscode.lm chat models are available", () => {
    assert.deepEqual(
      resolveAiButtonVisibility("auto", { hasChatModels: true, hasAiExtension: false }),
      { copyAi: true, askAi: true },
    );
  });

  it("respects explicit always and never overrides", () => {
    assert.deepEqual(
      resolveAiButtonVisibility("always", { hasChatModels: false, hasAiExtension: false }),
      { copyAi: true, askAi: true },
    );
    assert.deepEqual(
      resolveAiButtonVisibility("never", { hasChatModels: true, hasAiExtension: true }),
      { copyAi: false, askAi: false },
    );
  });
});
