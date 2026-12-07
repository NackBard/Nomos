// Bundles the extension entrypoint and the standalone MCP server with esbuild (D-073).
// Tests still run on `tsc -p .` output; `vsce package` ships only the two self-contained bundles.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

await build({
  entryPoints: [path.join(root, "src", "extension.ts")],
  outfile: path.join(root, "out", "extension.js"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["vscode"],
  minify: true,
  keepNames: true,
});

const mcpOut = path.join(root, "out", "mcp", "server.js");
await build({
  entryPoints: [path.join(root, "src", "ai", "mcp", "server.ts")],
  outfile: mcpOut,
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  minify: true,
  keepNames: true,
});

// Ensure executable bit on POSIX for bin/nomos-mcp.
try {
  fs.chmodSync(mcpOut, 0o755);
} catch {
  // ignore on Windows
}

console.log("bundled out/extension.js and out/mcp/server.js");
