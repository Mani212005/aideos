/**
 * File Description: Content hashes for a blocking scene and its rendered files, so a render's folder name and manifest prove which scene and which pixels they hold.
 * Inputs and outputs: a validated scene or a list of file hashes -> lowercase sha256 hex strings.
 * Used by: backend/blocking/render.ts, backend/mcp/blockingTools.ts, backend/blocking/commands.ts, backend/blocking/blocking.test.ts.
 */

import { sha256Hex } from "../sha256";
import { canonicalJson } from "../canonicalJson";
import type { BlockingScene } from "./schema";

/** The content hash of a scene: sha256 of its canonical JSON, so key order and spelled-out defaults never change it. */
export function sceneHash(scene: BlockingScene): string {
  return sha256Hex(canonicalJson(scene));
}

/** The hash of a whole render: the scene hash plus every output file's path and sha256 in path order. */
export function outputHash(scene: string, files: Array<{ file: string; sha256: string }>): string {
  const lines = [...files].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0)).map((entry) => `${entry.file} ${entry.sha256}`);
  return sha256Hex(`${scene}\n${lines.join("\n")}\n`);
}
