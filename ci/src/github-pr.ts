// Entry point for the Nomos GitHub Action (action.yml, D-074):
// 1) Optionally builds a base-ref baseline in a temporary git worktree for PR architectural delta.
// 2) Runs nomos-ci on the current checkout.
// 3) Posts or updates a single PR comment marked with <!-- nomos-pr-comment --> via GitHub REST API (no extra deps).
// Never fails a build on findings or score changes (D-021).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { main as runCli } from "./cli.ts";
import { PrCommentMarker } from "./pr.ts";

export interface UpsertCommentOptions {
  repository: string;
  prNumber: number;
  body: string;
  token: string;
  apiUrl?: string;
  fetchImpl?: typeof fetch;
}

/** Finds an existing Nomos PR comment by marker and updates it, or creates a new one. */
export async function upsertPrComment(options: UpsertCommentOptions): Promise<"created" | "updated"> {
  const apiUrl = (options.apiUrl || process.env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "");
  const doFetch = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${options.token}`,
    "User-Agent": "nomos-ci",
    "Content-Type": "application/json",
  };

  const listUrl = `${apiUrl}/repos/${options.repository}/issues/${options.prNumber}/comments?per_page=100`;
  const listRes = await doFetch(listUrl, { headers });
  if (!listRes.ok) {
    throw new Error(`Failed to list PR comments (${listRes.status} ${listRes.statusText})`);
  }
  const comments = (await listRes.json()) as { id: number; body?: string }[];
  const existing = comments.find((c) => typeof c.body === "string" && c.body.includes(PrCommentMarker));

  if (existing) {
    const patchUrl = `${apiUrl}/repos/${options.repository}/issues/comments/${existing.id}`;
    const patchRes = await doFetch(patchUrl, { method: "PATCH", headers, body: JSON.stringify({ body: options.body }) });
    if (!patchRes.ok) throw new Error(`Failed to update PR comment (${patchRes.status} ${patchRes.statusText})`);
    return "updated";
  }

  const postUrl = `${apiUrl}/repos/${options.repository}/issues/${options.prNumber}/comments`;
  const postRes = await doFetch(postUrl, { method: "POST", headers, body: JSON.stringify({ body: options.body }) });
  if (!postRes.ok) throw new Error(`Failed to create PR comment (${postRes.status} ${postRes.statusText})`);
  return "created";
}

export function resolvePrNumber(eventPath: string | undefined): number | undefined {
  if (!eventPath || !fs.existsSync(eventPath)) return undefined;
  try {
    const event = JSON.parse(fs.readFileSync(eventPath, "utf8")) as { pull_request?: { number?: number }; number?: number };
    const n = event.pull_request?.number ?? event.number;
    return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : undefined;
  } catch {
    return undefined;
  }
}

function git(args: string[], cwd: string): { ok: boolean; stdout: string; stderr: string } {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { ok: !res.error && res.status === 0, stdout: (res.stdout ?? "").trim(), stderr: (res.stderr ?? "").trim() };
}

function buildBaseBaseline(root: string, baseRef: string, commonArgs: string[], baselineFile: string): Promise<boolean> {
  return (async () => {
    const insideGit = git(["rev-parse", "--is-inside-work-tree"], root);
    if (!insideGit.ok) return false;

    let resolvedRef = baseRef;
    if (!git(["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`], root).ok) {
      git(["fetch", "--no-tags", "--depth=1", "origin", baseRef], root);
      if (git(["rev-parse", "--verify", "--quiet", `FETCH_HEAD^{commit}`], root).ok) {
        resolvedRef = "FETCH_HEAD";
      } else if (!git(["rev-parse", "--verify", "--quiet", `origin/${baseRef}^{commit}`], root).ok) {
        console.log(`note: base ref "${baseRef}" is not available locally; skipping architectural delta`);
        return false;
      } else {
        resolvedRef = `origin/${baseRef}`;
      }
    }

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nomos-base-"));
    const worktreeDir = path.join(tmp, "wt");
    const baseOutDir = path.join(tmp, "out");
    const added = git(["worktree", "add", "--detach", worktreeDir, resolvedRef], root);
    if (!added.ok) {
      console.log(`note: could not create git worktree for "${baseRef}": ${added.stderr}`);
      fs.rmSync(tmp, { recursive: true, force: true });
      return false;
    }

    try {
      const code = await runCli([...commonArgs, "--root", worktreeDir, "--out", baseOutDir, "--write-baseline", baselineFile]);
      return code === 0 && fs.existsSync(baselineFile);
    } finally {
      git(["worktree", "remove", "--force", worktreeDir], root);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  })();
}

async function runAction(): Promise<number> {
  const targetPath = path.resolve(process.env.INPUT_PATH || ".");
  const outDir = path.resolve(process.env.INPUT_OUT || ".nomos");
  const workspace = process.env.INPUT_WORKSPACE || "";
  const locale = process.env.INPUT_LOCALE || "en";
  const baseRef = process.env.INPUT_BASE_REF || "";
  const postComment = (process.env.INPUT_POST_COMMENT || "true").toLowerCase() !== "false";
  const analyzersDir = process.env.INPUT_ANALYZERS_DIR || "";
  const release = process.env.INPUT_RELEASE || "latest";
  const token = process.env.INPUT_TOKEN || process.env.GITHUB_TOKEN || "";
  if (token && !process.env.GITHUB_TOKEN) process.env.GITHUB_TOKEN = token;

  const commonArgs: string[] = ["--locale", locale];
  if (analyzersDir) {
    commonArgs.push("--analyzers-dir", analyzersDir);
  } else {
    commonArgs.push("--download-packs", "--release", release);
  }

  let baselineFile: string | undefined;
  const tmpBaselineDir = baseRef ? fs.mkdtempSync(path.join(os.tmpdir(), "nomos-baseline-")) : undefined;
  if (baseRef && tmpBaselineDir) {
    const candidate = path.join(tmpBaselineDir, "base.json");
    const ok = await buildBaseBaseline(targetPath, baseRef, commonArgs, candidate);
    if (ok) baselineFile = candidate;
  }

  const headArgs = [...commonArgs, "--root", targetPath, "--out", outDir];
  if (workspace) headArgs.push("--workspace", workspace);
  if (baselineFile) headArgs.push("--baseline", baselineFile);

  const exitCode = await runCli(headArgs);
  if (tmpBaselineDir) fs.rmSync(tmpBaselineDir, { recursive: true, force: true });

  const commentPath = path.join(outDir, "pr-comment.md");
  const commentBody = fs.existsSync(commentPath) ? fs.readFileSync(commentPath, "utf8") : "";

  if (process.env.GITHUB_STEP_SUMMARY && commentBody) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, commentBody + "\n");
  }
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `report-dir=${outDir}\ncomment-path=${commentPath}\n`);
  }

  const prNumber = resolvePrNumber(process.env.GITHUB_EVENT_PATH);
  const repository = process.env.GITHUB_REPOSITORY;
  if (postComment && prNumber && repository && token && commentBody) {
    try {
      const action = await upsertPrComment({ repository, prNumber, body: commentBody, token });
      console.log(`Nomos PR comment ${action} on ${repository}#${prNumber}`);
    } catch (err) {
      console.error(`warning: could not post PR comment: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return exitCode;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runAction().then((code) => {
    process.exitCode = code;
  });
}
