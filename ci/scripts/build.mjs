// Copies the JSON schemas needed by nomos-ci and compiles TypeScript sources into dist/ for npm packaging / npx.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ciDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoContracts = path.resolve(ciDir, "../contracts");
const localContracts = path.join(ciDir, "contracts");

fs.mkdirSync(localContracts, { recursive: true });
for (const file of ["nomos.schema.json", "facts.schema.json"]) {
  fs.copyFileSync(path.join(repoContracts, file), path.join(localContracts, file));
}

const tsc = path.join(ciDir, "node_modules", "typescript", "bin", "tsc");
const res = spawnSync(process.execPath, [tsc, "-p", "tsconfig.build.json"], { cwd: ciDir, stdio: "inherit" });
if (res.status !== 0) process.exit(res.status ?? 1);
