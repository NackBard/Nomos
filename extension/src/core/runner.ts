import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ContractError, checkContract, parseJson } from "./contracts";
import { changedArgument } from "./incremental";
import { english } from "./l10n";
import type { Translate } from "./l10n";
import type { AnalysisRun, AnalyzerConfig, Facts, Workspace } from "./model";
import { readFindings, readRuleTitles } from "./sarif";

export const WorkspaceFileName = "nomos.json";
const DefaultTimeoutSeconds = 300;
const SuccessCode = 0;
const PartialCode = 4;

export interface Manifest {
  name: string;
  language: string;
  version: string;
  files?: string[];
  capabilities: { sarif?: boolean; incremental?: boolean };
}

export interface AnalyzeOptions {
  /** Cache directory passed via `--cache` when the analyzer declares `capabilities.incremental: true` (D-071). */
  cacheDir?: string;
  /** Changed paths relative to the analysis root passed via `--changed` when incremental is supported. */
  changedFiles?: readonly string[];
  /** Storage folder for long `@list.txt` changed-file lists; defaults to `cacheDir`. */
  changedStorage?: string;
  /** Previously read manifest to avoid re-running `<analyzer> manifest` on incremental saves. */
  manifest?: Manifest;
  /** Callback invoked once the manifest is available (useful for caching globs and capabilities). */
  onManifest?: (manifest: Manifest) => void;
}

/** Why an analyzer did not produce a result; the codes are those of docs/ARCHITECTURE.md. */
export class AnalyzerError extends Error {}

function codeMeaning(code: number | null, t: Translate): string {
  if (code === null) return t("stopped or timed out");
  const meanings: Record<number, string> = { 1: t("unexpected analyzer error"), 2: t("usage error"), 3: t("the input is not usable") };
  return meanings[code] ?? t("unknown exit code");
}

export function readWorkspace(folder: string): Workspace {
  const file = path.join(folder, WorkspaceFileName);
  return checkContract<Workspace>("nomos", parseJson(fs.readFileSync(file, "utf8"), WorkspaceFileName), WorkspaceFileName);
}

/**
 * Writes the chosen practices into the folder's nomos.json: undefined removes the field, so every rule runs.
 * The file is rewritten with two-space indentation; `practices` needs schemaVersion 1.1.0, so 1.0.0 is raised to it.
 */
export function writePractices(folder: string, practices: string[] | undefined): void {
  const file = path.join(folder, WorkspaceFileName);
  const workspace = parseJson(fs.readFileSync(file, "utf8"), WorkspaceFileName) as Record<string, unknown>;
  if (practices === undefined) {
    delete workspace.practices;
  } else {
    workspace.practices = practices;
    if (workspace.schemaVersion === "1.0.0") workspace.schemaVersion = "1.1.0";
  }
  fs.writeFileSync(file, JSON.stringify(workspace, null, 2) + "\n");
}

interface Exit { code: number | null; stdout: string; stderr: string }

function run(config: AnalyzerConfig, folder: string, args: string[], signal: AbortSignal | undefined, t: Translate): Promise<Exit> {
  return new Promise((resolve, reject) => {
    const [command, ...fixed] = config.command;
    const cwd = config.cwd ? path.resolve(folder, config.cwd) : folder;
    // spawn reports a missing working directory as a missing program; name the real cause.
    if (!fs.existsSync(cwd)) {
      reject(new AnalyzerError(t("{0}: cannot start \"{1}\": the working directory {2} does not exist", config.language, command, cwd)));
      return;
    }
    const child = spawn(command, [...fixed, ...args], {
      cwd,
      env: { ...process.env, ...config.env },
      signal,
    });
    // Not the timeout option of spawn: its timer outlives a command that cannot start and keeps the process alive.
    const timer = setTimeout(() => child.kill(), (config.timeoutSeconds ?? DefaultTimeoutSeconds) * 1000);
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (d: Buffer) => stdout.push(d));
    child.stderr.on("data", (d: Buffer) => stderr.push(d));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new AnalyzerError(t("{0}: cannot start \"{1}\": {2}", config.language, command, e.message)));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") });
    });
  });
}

const MaxCauseLines = 3;

/**
 * The first stderr line, then the error lines of stdout. A command that builds the analyzer before
 * running it may print the real cause to stdout and only a summary to stderr.
 */
function failureDetail(exit: Exit): string {
  const lines = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  const summary = lines(exit.stderr).slice(0, 1);
  const causes = [...new Set(lines(exit.stdout).filter((l) => /\berror\b/i.test(l)))]
    .filter((l) => !summary.includes(l))
    .slice(0, MaxCauseLines);
  return [...summary, ...causes].join(" | ");
}

function failure(config: AnalyzerConfig, command: string, exit: Exit, t: Translate): AnalyzerError {
  const detail = failureDetail(exit);
  const message = t("{0}: \"{1}\" exited with {2} ({3})", config.language, command, String(exit.code), codeMeaning(exit.code, t));
  return new AnalyzerError(`${message}${detail ? `: ${detail}` : ""}`);
}

export async function readManifest(config: AnalyzerConfig, folder: string, signal?: AbortSignal, t: Translate = english): Promise<Manifest> {
  const exit = await run(config, folder, ["manifest"], signal, t);
  if (exit.code !== SuccessCode) throw failure(config, "manifest", exit, t);
  const manifest = checkContract<Manifest>("manifest", parseJson(exit.stdout, `${config.language} manifest`), `${config.language} manifest`);
  if (manifest.language !== config.language) throw new ContractError(`manifest language "${manifest.language}" differs from the configured "${config.language}"`);
  return manifest;
}

/**
 * Runs one analyzer over the workspace root. The SARIF path is relative so facts carry no absolute path.
 * `configFile` is the workspace file to pass with --config; by default the folder's nomos.json, if there is one.
 * Errors about starting the analyzer are in the interface language; contract violations, addressed to analyzer authors, in English.
 */
export async function analyze(
  config: AnalyzerConfig,
  folder: string,
  workspace: Workspace,
  signal?: AbortSignal,
  configFile?: string,
  t: Translate = english,
  options?: AnalyzeOptions,
): Promise<AnalysisRun> {
  const manifest = options?.manifest ?? (await readManifest(config, folder, signal, t));
  options?.onManifest?.(manifest);
  const workingDirectory = config.cwd ? path.resolve(folder, config.cwd) : folder;
  const root = path.resolve(folder, workspace.root ?? ".");
  const sarifRelative = path.posix.join(".nomos", `${config.language}.sarif`);
  const sarifFile = path.join(workingDirectory, sarifRelative);
  const wantsSarif = manifest.capabilities.sarif !== false;
  const workspaceFile = configFile ?? path.join(folder, WorkspaceFileName);
  // Without nomos.json and without chosen practices (bundled analyzers, D-046) the analyzer runs on its defaults.
  const args = ["analyze", "--root", root, ...(fs.existsSync(workspaceFile) ? ["--config", workspaceFile] : [])];
  if (wantsSarif) {
    fs.mkdirSync(path.dirname(sarifFile), { recursive: true });
    fs.rmSync(sarifFile, { force: true });
    args.push("--sarif", sarifRelative);
  }
  if (manifest.capabilities.incremental === true && options?.cacheDir) {
    args.push("--cache", options.cacheDir);
    if (options.changedFiles && options.changedFiles.length > 0) {
      const storageDir = options.changedStorage ?? options.cacheDir;
      args.push("--changed", changedArgument(storageDir, `${config.language}-${path.basename(options.cacheDir)}`, options.changedFiles));
    }
  }

  const exit = await run(config, folder, args, signal, t);
  if (exit.code !== SuccessCode && exit.code !== PartialCode) throw failure(config, "analyze", exit, t);
  const facts = checkContract<Facts>("facts", parseJson(exit.stdout, `${config.language} facts`), `${config.language} facts`);
  if (facts.analyzer.language !== config.language) throw new ContractError(`facts language "${facts.analyzer.language}" differs from the configured "${config.language}"`);
  const sarif = wantsSarif ? parseJson(fs.readFileSync(sarifFile, "utf8"), `${config.language} SARIF`) : undefined;
  const findings = wantsSarif ? readFindings(sarif, `${config.language} SARIF`) : [];
  return { language: config.language, root, facts, findings, partial: exit.code === PartialCode, ruleTitles: readRuleTitles(sarif) };
}
