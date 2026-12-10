/**
 * File Description: Reads the render options a manual render takes on its command line: the `--props` flag whose `showRail` switch draws the film without the chapter rail.
 * Inputs and outputs: the command's arguments and working directory -> the requested `showRail` value, or an error naming a malformed one.
 * Used by: scripts/render_active.ts (`aideos render`, `aideos reel`), backend/renderArgs.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { callerWorkingDirectory } from "./paths";

/**
 * Reads the `showRail` switch from the `--props` flag of `aideos render` and `aideos reel`: an inline JSON object or a path
 * to a JSON file resolved against `cwd` (the flag and its reading are the ones the Remotion CLI had, so existing commands keep
 * working). Undefined when no `--props` is given or it has no `showRail`; a malformed value throws rather than silently drawing the rail.
 */
export function requestedShowRail(argv: string[], cwd: string = callerWorkingDirectory()): boolean | undefined {
  let raw: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--props") {
      raw = argv[i + 1];
      if (raw === undefined) throw new Error("--props needs a value: a JSON object or a path to a JSON file");
      i++;
    } else if (arg.startsWith("--props=")) {
      raw = arg.slice("--props=".length);
    }
  }
  if (raw === undefined) return undefined;
  const file = path.resolve(cwd, raw);
  let props: unknown;
  try {
    props = JSON.parse(fs.existsSync(file) && fs.statSync(file).isFile() ? fs.readFileSync(file, "utf8") : raw);
  } catch {
    throw new Error(`--props is neither valid JSON nor a path to a JSON file: ${raw}`);
  }
  if (props === null || typeof props !== "object" || Array.isArray(props)) throw new Error(`--props must be a JSON object: ${raw}`);
  const value = (props as Record<string, unknown>).showRail;
  if (value !== undefined && typeof value !== "boolean") throw new Error(`--props showRail must be true or false, not ${JSON.stringify(value)}`);
  return value;
}
