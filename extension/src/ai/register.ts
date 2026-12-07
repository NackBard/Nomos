// Built-in AI assistants and MCP server (D-063, D-073): chat participants (@nomos-review, @nomos-perf, @nomos-arch),
// command-based Markdown reports via vscode.lm (no external SDK or API keys), and the zero-dependency MCP server.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as vscode from "vscode";
import type { AnalysisRun } from "../core/model";
import { interfaceTranslator } from "../ui/translate";
import type { AgentKind, AgentSummary } from "./core/agents";
import { buildRequest } from "./core/agents";
import { GitError } from "./core/git";
import type { PracticeText, RuleText, Scope, Snapshot } from "./core/model";
import type { Locale } from "./core/prompts";
import { ordinal } from "./core/select";
import { SnapshotError, writeSnapshot } from "./core/snapshot";
import { BackendError } from "./llm/backend";
import { VsCodeLmBackend } from "./llm/vscodeLm";

const McpProviderId = "nomos.mcp";
const SnapshotsFolder = "mcp-snapshots";

export interface AiHostApi {
  runs(): AnalysisRun[];
  previousRuns?(): AnalysisRun[];
  isStale?(): boolean;
  onDidAnalyze: vscode.Event<void>;
}

function locale(): Locale {
  return vscode.env.language.toLowerCase().startsWith("ru") ? "ru" : "en";
}

function settings(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration("nomos.ai");
}

function readCatalog<T>(file: string): T[] {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T[];
  } catch {
    return [];
  }
}

export function registerAi(context: vscode.ExtensionContext, api: AiHostApi): void {
  const t = interfaceTranslator();
  const storage = path.join(context.globalStorageUri.fsPath, SnapshotsFolder);
  const mcpChanged = new vscode.EventEmitter<void>();

  /** One snapshot per analyzed root, with the rule and practice texts of the core. */
  function snapshots(): Snapshot[] {
    const extPath = context.extensionPath;
    const rules = readCatalog<RuleText>(path.join(extPath, "rules.json"));
    const practices = readCatalog<PracticeText>(path.join(extPath, "practices.json"));
    const analyzedAt = new Date().toISOString();
    const stale = api.isStale?.() ?? false;
    const prevByRoot = new Map<string, Snapshot["runs"]>();
    for (const run of api.previousRuns?.() ?? []) {
      const list = prevByRoot.get(run.root) ?? [];
      list.push({ language: run.language, facts: run.facts as unknown as Snapshot["runs"][number]["facts"], findings: run.findings });
      prevByRoot.set(run.root, list);
    }
    const byRoot = new Map<string, Snapshot>();
    for (const run of api.runs()) {
      const prev = prevByRoot.get(run.root);
      const snapshot = byRoot.get(run.root) ?? { root: run.root, runs: [], ...(prev?.length ? { previousRuns: prev } : {}), rules, practices, analyzedAt, stale };
      snapshot.runs.push({ language: run.language, facts: run.facts as unknown as Snapshot["runs"][number]["facts"], findings: run.findings });
      byRoot.set(run.root, snapshot);
    }
    return [...byRoot.values()].sort((a, b) => ordinal(a.root, b.root));
  }

  function folderOf(root: string): string {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(root));
    return folder?.uri.fsPath ?? root;
  }

  function snapshotFolder(folder: string): string {
    return path.join(storage, createHash("sha256").update(folder).digest("hex").slice(0, 16));
  }

  function saveSnapshots(): void {
    if (!vscode.workspace.isTrusted) return;
    for (const snapshot of snapshots()) writeSnapshot(snapshotFolder(folderOf(snapshot.root)), snapshot);
    mcpChanged.fire();
  }

  async function currentSnapshot(): Promise<Snapshot> {
    if (!vscode.workspace.isTrusted) throw new BackendError(t("Nomos AI assistants work only in a trusted folder."));
    let found = snapshots();
    if (!found.length) {
      await vscode.commands.executeCommand("nomos.analyze");
      found = snapshots();
    } else if (api.isStale?.()) {
      await vscode.commands.executeCommand("nomos.analyzeChanged");
      found = snapshots();
    }
    if (!found.length) throw new SnapshotError(t("Nomos has no analysis of this workspace: nothing to look at. See the Nomos status bar item."));
    saveSnapshots();
    const active = vscode.window.activeTextEditor?.document.uri.fsPath;
    return found.find((s) => active && !path.relative(s.root, active).startsWith("..")) ?? found[0];
  }

  function createBackend(model?: vscode.LanguageModelChat): VsCodeLmBackend {
    return new VsCodeLmBackend(
      model,
      settings().get<string>("modelFamily", ""),
      t("No language model is available in VS Code. Install a provider such as GitHub Copilot, or connect an external agent to the Nomos MCP server."),
    );
  }

  function summaryText(kind: AgentKind, summary: AgentSummary): string {
    const scope = summary.scope === "changes"
      ? t("Changed code against {0}: {1} files.", summary.baseDescription ?? "", summary.changedFiles)
      : t("All analyzed code.");
    const what = kind === "review" ? t("Functions to review: {0}, in the context: {1}.", summary.functions, summary.included)
      : kind === "architecture" ? t("Related functions: {0}, in the context: {1}.", summary.functions, summary.included)
      : t("Functions to estimate: {0}, in the context: {1}.", summary.functions, summary.included);
    const omitted = summary.omitted.length ? " " + t("{0} did not fit into the context (setting nomos.ai.contextCharacters).", summary.omitted.length) : "";
    return `${scope} ${what}${omitted}`;
  }

  function scopeSetting(kind: AgentKind): Scope {
    const key = kind === "review" ? "review.scope" : kind === "architecture" ? "architecture.scope" : "performance.scope";
    const value = settings().get<string>(key, kind === "review" ? "changes" : "all");
    return value === "all" ? "all" : "changes";
  }

  async function prepare(kind: AgentKind, scope: Scope, question: string | undefined, show: (text: string) => void) {
    const snapshot = await currentSnapshot();
    const request = buildRequest(kind, snapshot, {
      scope,
      base: settings().get<string>("base", "") || undefined,
      maxCharacters: settings().get<number>("contextCharacters", 200_000),
      locale: locale(),
      question,
    });
    show(`_${summaryText(kind, request.summary)}_\n\n`);
    const hasModules = snapshot.runs.some((r) => r.facts.modules.length > 0);
    if (!request.summary.functions && !(kind === "architecture" && scope === "all" && hasModules)) {
      show(scope === "changes" ? t("No analyzed function overlaps the changes. Analyze again after saving, or use the scope \"all\".") : t("No function to look at."));
      return undefined;
    }
    return request;
  }

  function problemText(e: unknown): string {
    if (e instanceof BackendError || e instanceof GitError || e instanceof SnapshotError) return e.message;
    if (e instanceof vscode.LanguageModelError) return t("The language model returned an error: {0}", e.message);
    return t("Unexpected error: {0}", (e as Error).message ?? String(e));
  }

  function participant(kind: AgentKind): vscode.ChatRequestHandler {
    return async (request, _context, stream, token) => {
      const scope: Scope = request.command === "changes" || request.command === "all" ? request.command : scopeSetting(kind);
      try {
        stream.progress(t("Collecting the Nomos analysis…"));
        const built = await prepare(kind, scope, request.prompt, (text) => stream.markdown(text));
        if (!built) return {};
        const model = createBackend(request.model);
        await model.send(built.system, built.user, (text) => stream.markdown(text), token);
        return {};
      } catch (e) {
        return { errorDetails: { message: problemText(e) } };
      }
    };
  }

  async function runCommand(kind: AgentKind): Promise<void> {
    const fallback = scopeSetting(kind);
    const changed: vscode.QuickPickItem & { scope: Scope } = { label: t("Changed code"), description: t("against git"), scope: "changes" };
    const all: vscode.QuickPickItem & { scope: Scope } = { label: t("All code"), description: t("the whole analyzed root"), scope: "all" };
    const items = fallback === "all" ? [all, changed] : [changed, all];
    const picked = await vscode.window.showQuickPick(items, { placeHolder: t("What should the agent look at?") });
    if (!picked) return;
    const title = kind === "review" ? t("Nomos Review") : kind === "architecture" ? t("Nomos Architecture") : t("Nomos Performance");
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true }, async (_progress, token) => {
      let text = `# ${title}\n\n`;
      try {
        const built = await prepare(kind, picked.scope, undefined, (part) => (text += part));
        if (built) {
          const model = createBackend();
          await model.send(built.system, built.user, (part) => (text += part), token);
        }
      } catch (e) {
        text += `\n\n> ${problemText(e)}`;
      }
      const document = await vscode.workspace.openTextDocument({ language: "markdown", content: text });
      await vscode.window.showTextDocument(document, { preview: false });
    });
  }

  function registerMcp(): void {
    const lm = vscode.lm as typeof vscode.lm & { registerMcpServerDefinitionProvider?: typeof vscode.lm.registerMcpServerDefinitionProvider };
    if (!lm.registerMcpServerDefinitionProvider) return;
    const server = context.asAbsolutePath(path.join("out", "mcp", "server.js"));
    const version = String(context.extension.packageJSON.version ?? "0.0.0");
    context.subscriptions.push(lm.registerMcpServerDefinitionProvider(McpProviderId, {
      onDidChangeMcpServerDefinitions: mcpChanged.event,
      provideMcpServerDefinitions: () => (vscode.workspace.workspaceFolders ?? []).map((folder) =>
        new vscode.McpStdioServerDefinition(`Nomos (${folder.name})`, process.execPath,
          [server, "--snapshot", snapshotFolder(folder.uri.fsPath), "--root", folder.uri.fsPath, "--locale", locale()],
          { ELECTRON_RUN_AS_NODE: "1" }, version)),
    }));
  }

  const icon = vscode.Uri.joinPath(context.extensionUri, "media", "icon-128-min.png");
  if (vscode.chat?.createChatParticipant) {
    const review = vscode.chat.createChatParticipant("nomos.review", participant("review"));
    const performance = vscode.chat.createChatParticipant("nomos.performance", participant("performance"));
    const architecture = vscode.chat.createChatParticipant("nomos.architecture", participant("architecture"));
    review.iconPath = performance.iconPath = architecture.iconPath = icon;
    context.subscriptions.push(review, performance, architecture);
  }

  context.subscriptions.push(
    mcpChanged,
    api.onDidAnalyze(() => saveSnapshots()),
    vscode.commands.registerCommand("nomos.ai.review", () => runCommand("review")),
    vscode.commands.registerCommand("nomos.ai.performance", () => runCommand("performance")),
    vscode.commands.registerCommand("nomos.ai.architecture", () => runCommand("architecture")),
  );
  registerMcp();
  if (api.runs().length) saveSnapshots();
}
