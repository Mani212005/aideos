/**
 * File Description: Re-freezes the stage dots-v1 resource hashes after a deliberate edit to a treatment engine file.
 * Inputs and outputs: the frozen file list below -> rewritten src/dl/scene/rigs/registry.ts hashes and identity hash.
 * Used by: contributors after changing dots-v1 treatment engine code (see src/dl/scene/rigs/NOTICE.md).
 */

import { REPO_ROOT as repositoryRoot } from "../backend/paths";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = repositoryRoot;
const REGISTRY = path.join(ROOT, "src/dl/scene/rigs/registry.ts");
/** Dots-v1 treatment engine files whose hashes are frozen in registry.ts. */
const DOT_ENGINE = ["src/dl/scene/materials/dotSamples.ts", "src/dl/scene/materials/dots.ts", "src/dl/scene/materials/treatment.ts"];

// Hashes one repo file's bytes.
const sha = (file: string): string => crypto.createHash("sha256").update(fs.readFileSync(path.join(ROOT, file))).digest("hex");
// Renders one frozen map as a TypeScript object literal.
const block = (files: string[]) => `{\n${files.map((f) => `  ${JSON.stringify(f)}: ${JSON.stringify(sha(f))}`).join(",\n")}\n}`;

// Rewrites the registry's dots hash constants, leaving CEL_TREATMENT untouched.
function main(): void {
  const source = fs.readFileSync(REGISTRY, "utf8");
  const dots = crypto.createHash("sha256").update(JSON.stringify(Object.fromEntries(DOT_ENGINE.map((f) => [f, sha(f)])))).digest("hex");
  const dotSource = `export const DOT_RESOURCE_HASH = "${dots}";\nexport const DOT_RESOURCES = ${block(DOT_ENGINE)} as const;`;
  const updated = source.includes("export const DOT_RESOURCE_HASH") ? source.replace(/export const DOT_RESOURCE_HASH = [\s\S]*$/, `${dotSource}\n`) : `${source}\n${dotSource}\n`;
  fs.writeFileSync(REGISTRY, updated);
  console.log(`dots identity ${dots}`);
}

main();
