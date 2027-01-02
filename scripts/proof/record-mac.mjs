#!/usr/bin/env node
/**
 * File Description: Thin plain-Node launcher for scripts/proof/record-mac.ts via scripts/run.mjs so contributors keep running `node scripts/proof/record-mac.mjs` while the recorder imports shared TypeScript Chrome flags directly from backend/scene/chromeBinary.ts.
 * Inputs and outputs: CLI arguments for the Mac proof recorder -> forwarded through scripts/run.mjs to scripts/proof/record-mac.ts with inherited stdio and exit code.
 * Used by: Contributors and docs/PR_PROOF.md (`node scripts/proof/record-mac.mjs [--keep-home] <scenario.sh> [out/proof.mp4]`).
 */

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const runScript = path.resolve(here, "..", "run.mjs");
const target = path.join(here, "record-mac.ts");
const result = spawnSync(process.execPath, [runScript, target, ...process.argv.slice(2)], {
  stdio: "inherit",
  cwd: process.cwd(),
});
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
