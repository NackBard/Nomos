// Auto-discovery of project languages, local analyzer bundles/packs and optional download of language packs from
// GitHub Releases (D-062, D-074). Knows no language names: all language metadata comes from packs.json and pack manifests.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AnalyzerEntry } from "./run.ts";

export interface RuntimeRequirement {
  name: string;
  environment?: string[];
  home?: string;
  path?: string[];
  check?: string[];
  installUrl?: string;
}

export interface BundledAnalyzer {
  language: string;
  command: string[];
  files: string[];
  runtime?: RuntimeRequirement;
  folder: string;
}

export interface KnownPack {
  name: string;
  analyzers: { language: string; files: string[] }[];
}

export interface SkippedAnalyzer {
  language: string;
  reason: string;
}

const packageRoot = path.resolve(import.meta.dirname, "..");
const DefaultIgnoredDirs = new Set([
  ".git", ".hg", ".svn", ".nomos", "node_modules", "dist", "out", "build", "target",
  "bin", "obj", "vendor", ".venv", "venv", "__pycache__", ".idea", ".vscode",
]);
const DefaultRepo = "honestarchitector/Nomos";

export function knownPacks(): KnownPack[] {
  const file = path.join(packageRoot, "packs.json");
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as KnownPack[]) : [];
}

/** Platform target string matching VS Code / Nomos package release assets. */
export function currentTarget(platform: string = process.platform, arch: string = process.arch): string {
  if (platform === "linux" && arch === "x64" && fs.existsSync("/etc/alpine-release")) return "alpine-x64";
  return `${platform}-${arch}`;
}

/** Converts a simple glob (like `**\/*.ext`) into a RegExp over `/`-separated relative paths. */
export function globToRegExp(pattern: string): RegExp {
  const norm = pattern.replaceAll("\\", "/");
  let re = "^";
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    if (ch === "*" && norm[i + 1] === "*") {
      if (norm[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (ch === "*") {
      re += "[^/]*";
    } else if (ch === "?") {
      re += "[^/]";
    } else if (".+^${}()|[]\\".includes(ch)) {
      re += "\\" + ch;
    } else {
      re += ch;
    }
  }
  return new RegExp(re + "$");
}

/** Lists relative `/`-separated file paths under root, skipping common build/VCS folders and extra excludes. */
export function walkProjectFiles(root: string, extraExclude: string[] = []): string[] {
  const excludeRes = extraExclude.map(globToRegExp);
  const files: string[] = [];
  const visit = (dir: string, rel: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (DefaultIgnoredDirs.has(entry.name)) continue;
        const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (excludeRes.some((r) => r.test(nextRel) || r.test(`${nextRel}/`))) continue;
        visit(path.join(dir, entry.name), nextRel);
      } else if (entry.isFile()) {
        const fileRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (excludeRes.some((r) => r.test(fileRel))) continue;
        files.push(fileRel);
      }
    }
  };
  visit(root, "");
  return files;
}

export function hasMatchingFiles(files: readonly string[], patterns: readonly string[]): boolean {
  const regexes = patterns.map(globToRegExp);
  return files.some((f) => regexes.some((r) => r.test(f)));
}

/** Extracts a .vsix (zip) archive into targetDir using built-in OS tools (zero npm dependencies). */
export function extractZip(archivePath: string, targetDir: string): void {
  fs.mkdirSync(targetDir, { recursive: true });
  const commands: [string, string[]][] = process.platform === "win32"
    ? [
        ["tar", ["-xf", archivePath, "-C", targetDir]],
        ["powershell", ["-NoProfile", "-Command", `Expand-Archive -LiteralPath '${archivePath.replaceAll("'", "''")}' -DestinationPath '${targetDir.replaceAll("'", "''")}' -Force`]],
      ]
    : [
        ["unzip", ["-oq", archivePath, "-d", targetDir]],
        ["tar", ["-xf", archivePath, "-C", targetDir]],
      ];
  let lastError = "no extractor succeeded";
  for (const [cmd, args] of commands) {
    const res = spawnSync(cmd, args, { encoding: "utf8" });
    if (!res.error && res.status === 0) return;
    lastError = res.error?.message ?? (res.stderr || `exit code ${res.status}`);
  }
  throw new Error(`failed to extract ${archivePath}: ${lastError}`);
}

function readPackManifest(packRoot: string): BundledAnalyzer[] {
  const pkgPath = path.join(packRoot, "package.json");
  if (!fs.existsSync(pkgPath)) return [];
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { nomos?: { analyzers?: Omit<BundledAnalyzer, "folder">[] } };
    const entries = pkg.nomos?.analyzers;
    if (!Array.isArray(entries)) return [];
    const folder = path.join(packRoot, "bundle");
    return entries.map((a) => ({ ...a, folder }));
  } catch {
    return [];
  }
}

/** Loads analyzer registry entries from a directory containing analyzers.json, unpacked packs, or .vsix files. */
export function loadAnalyzersFromDir(dir: string): BundledAnalyzer[] {
  if (!dir || !fs.existsSync(dir)) return [];
  const result: BundledAnalyzer[] = [];
  const seen = new Set<string>();
  const add = (entry: BundledAnalyzer) => {
    if (seen.has(entry.language)) return;
    seen.add(entry.language);
    result.push(entry);
  };

  // 1. Direct analyzers.json (e.g. extension/bundle/analyzers.json)
  const direct = path.join(dir, "analyzers.json");
  if (fs.existsSync(direct)) {
    try {
      const reg = JSON.parse(fs.readFileSync(direct, "utf8")) as { analyzers?: Omit<BundledAnalyzer, "folder">[] };
      for (const a of reg.analyzers ?? []) add({ ...a, folder: dir });
    } catch {
      // ignore invalid registry
    }
  }

  // 2. Direct package.json with nomos.analyzers
  for (const a of readPackManifest(dir)) add(a);

  // 3. Subdirectories (unpacked VSIX packs: <subpack>/extension/package.json or <subpack>/package.json)
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch {
    return result;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === ".extracted") continue;
      for (const a of readPackManifest(path.join(full, "extension"))) add(a);
      for (const a of readPackManifest(full)) add(a);
    } else if (entry.isFile() && entry.name.endsWith(".vsix")) {
      const target = path.join(dir, ".extracted", entry.name.replace(/\.vsix$/i, ""));
      if (!fs.existsSync(path.join(target, "extension", "package.json"))) {
        try {
          extractZip(full, target);
        } catch {
          continue;
        }
      }
      for (const a of readPackManifest(path.join(target, "extension"))) add(a);
    }
  }
  return result;
}

function programIn(folder: string, home: string, platform: string = process.platform): string {
  const separator = platform === "win32" ? "\\" : "/";
  const base = folder.replace(/[\\/]+$/, "");
  return base + separator + home.split("/").join(separator) + (platform === "win32" ? ".exe" : "");
}

function usable(program: string, args: string[]): boolean {
  const res = spawnSync(program, args, { encoding: "utf8", timeout: 15_000 });
  return !res.error && res.status === 0;
}

/** Resolves an analyzer's runtime requirement from environment variables and PATH (without VS Code). */
export function resolveRuntime(requirement: RuntimeRequirement, bundleDir: string): string | undefined {
  const check = (requirement.check ?? []).map((part) => part.replaceAll("${bundle}", bundleDir));
  if (requirement.home) {
    for (const envName of requirement.environment ?? []) {
      const home = process.env[envName];
      if (!home?.trim()) continue;
      const candidate = programIn(home.trim(), requirement.home);
      if (usable(candidate, check)) return candidate;
    }
  }
  for (const program of requirement.path ?? []) {
    if (usable(program, check)) return program;
  }
  return undefined;
}

export function materializeCommand(analyzer: BundledAnalyzer, runtimePath?: string): string[] {
  return analyzer.command.map((part) => {
    let value = part.replaceAll("${bundle}", analyzer.folder).replaceAll("${node}", process.execPath);
    if (runtimePath) value = value.replaceAll("${runtime}", runtimePath);
    return value;
  });
}

export interface DownloadOptions {
  repo?: string;
  release?: string;
  cacheDir?: string;
  token?: string;
}

/** Downloads and extracts missing language packs (.vsix) from GitHub Releases into cacheDir. */
export async function downloadPacks(packNames: string[], options: DownloadOptions = {}): Promise<string> {
  const repo = options.repo || process.env.NOMOS_RELEASE_REPO || DefaultRepo;
  const release = options.release || "latest";
  const cacheDir = options.cacheDir || process.env.NOMOS_CACHE_DIR || path.join(os.homedir(), ".nomos", "packs", release);
  fs.mkdirSync(cacheDir, { recursive: true });

  const missing = packNames.filter((name) => !fs.existsSync(path.join(cacheDir, name, "extension", "package.json")));
  if (!missing.length) return cacheDir;

  const endpoint = release === "latest"
    ? `https://api.github.com/repos/${repo}/releases/latest`
    : `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(release)}`;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "nomos-ci",
  };
  const token = options.token || process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(endpoint, { headers });
  if (!response.ok) {
    throw new Error(`GitHub release lookup failed (${response.status} ${response.statusText}) at ${endpoint}`);
  }
  const data = (await response.json()) as { assets?: { name: string; browser_download_url: string }[] };
  const assets = data.assets ?? [];
  const target = currentTarget();

  for (const packName of missing) {
    const asset =
      assets.find((a) => a.name.startsWith(`${packName}-${target}-`) && a.name.endsWith(".vsix")) ??
      assets.find((a) => a.name.startsWith(`${packName}-`) && a.name.endsWith(".vsix"));
    if (!asset) continue;
    const vsixPath = path.join(cacheDir, asset.name);
    const dl = await fetch(asset.browser_download_url, { headers: token ? { Authorization: `Bearer ${token}`, "User-Agent": "nomos-ci" } : { "User-Agent": "nomos-ci" } });
    if (!dl.ok) throw new Error(`Failed to download ${asset.name} (${dl.status})`);
    const buffer = Buffer.from(await dl.arrayBuffer());
    fs.writeFileSync(vsixPath, buffer);
    const extractTo = path.join(cacheDir, packName);
    extractZip(vsixPath, extractTo);
    fs.rmSync(vsixPath, { force: true });
  }
  return cacheDir;
}

export interface DiscoverOptions {
  root: string;
  exclude?: string[];
  analyzersDirs?: string[];
  download?: boolean;
  release?: string;
  cacheDir?: string;
  token?: string;
}

export interface DiscoverResult {
  analyzers: AnalyzerEntry[];
  skipped: SkippedAnalyzer[];
  detectedLanguages: string[];
}

/**
 * Discovers which languages exist in `root`, resolves their bundled/pack analyzers (downloading missing packs if
 * requested), checks required runtimes, and returns ready-to-run AnalyzerEntry definitions.
 */
export async function discoverAnalyzers(options: DiscoverOptions): Promise<DiscoverResult> {
  const root = path.resolve(options.root);
  const projectFiles = walkProjectFiles(root, options.exclude);
  const packs = knownPacks();

  const searchDirs: string[] = [];
  for (const d of options.analyzersDirs ?? []) if (d && fs.existsSync(d)) searchDirs.push(path.resolve(d));
  if (process.env.NOMOS_ANALYZERS_DIR && fs.existsSync(process.env.NOMOS_ANALYZERS_DIR)) {
    searchDirs.push(path.resolve(process.env.NOMOS_ANALYZERS_DIR));
  }
  // Dev fallback: sibling extension/bundle or extension/dist when running from the Nomos repo itself.
  for (const sibling of [path.resolve(packageRoot, "../extension/bundle"), path.resolve(packageRoot, "../extension/packs")]) {
    if (fs.existsSync(sibling)) searchDirs.push(sibling);
  }
  const defaultCache = options.cacheDir || process.env.NOMOS_CACHE_DIR || path.join(os.homedir(), ".nomos", "packs", options.release || "latest");
  if (fs.existsSync(defaultCache)) searchDirs.push(defaultCache);

  const loadAll = (dirs: string[]): Map<string, BundledAnalyzer> => {
    const map = new Map<string, BundledAnalyzer>();
    for (const dir of dirs) {
      for (const a of loadAnalyzersFromDir(dir)) {
        if (!map.has(a.language)) map.set(a.language, a);
      }
    }
    return map;
  };

  let registry = loadAll(searchDirs);

  // Determine which known packs match files in this project.
  const matchedPacks = packs.filter((p) => p.analyzers.some((a) => hasMatchingFiles(projectFiles, a.files)));
  const neededPackNames = matchedPacks
    .filter((p) => p.analyzers.some((a) => hasMatchingFiles(projectFiles, a.files) && !registry.has(a.language)))
    .map((p) => p.name);

  if (options.download && neededPackNames.length) {
    const downloadedDir = await downloadPacks(neededPackNames, {
      release: options.release,
      cacheDir: options.cacheDir,
      token: options.token,
    });
    if (!searchDirs.includes(downloadedDir)) searchDirs.push(downloadedDir);
    registry = loadAll(searchDirs);
  }

  const detectedLanguages: string[] = [];
  const analyzers: AnalyzerEntry[] = [];
  const skipped: SkippedAnalyzer[] = [];

  // Match against every analyzer available in registry (including custom analyzers in analyzers.json not listed in packs.json).
  const candidateLanguages = new Map<string, string[]>();
  for (const p of packs) {
    for (const a of p.analyzers) candidateLanguages.set(a.language, a.files);
  }
  for (const [lang, a] of registry) {
    if (!candidateLanguages.has(lang)) candidateLanguages.set(lang, a.files);
  }

  for (const [language, patterns] of [...candidateLanguages.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!hasMatchingFiles(projectFiles, patterns)) continue;
    detectedLanguages.push(language);
    const bundled = registry.get(language);
    if (!bundled) {
      skipped.push({ language, reason: "analyzer pack not installed (pass --download-packs or --analyzers-dir)" });
      continue;
    }
    let runtimePath: string | undefined;
    if (bundled.runtime) {
      runtimePath = resolveRuntime(bundled.runtime, bundled.folder);
      if (!runtimePath) {
        skipped.push({ language, reason: `runtime not found: ${bundled.runtime.name}` });
        continue;
      }
    }
    analyzers.push({
      language,
      command: materializeCommand(bundled, runtimePath),
      cwd: root,
    });
  }

  return { analyzers, skipped, detectedLanguages };
}
