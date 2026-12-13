/**
 * File Description: Registers the `aideos blocking check|render` commands; each command loads its implementation only when it runs. `check` validates a blocking scene JSON; `render` draws its reference frames and PNG sequence with three.js in headless Chrome under the film's folder. Nothing here calls an image or video service: the connected agent feeds the reference frames to its own image tool.
 * Inputs and outputs: CLI arguments (a scene JSON file, a film id) -> validation issues or the written render folder on stdout; exit 1 on an invalid scene.
 * Used by: backend/cli.ts, bin/aideos (`aideos blocking check|render`).
 */

import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { environment } from "../env";
import { callerWorkingDirectory } from "../paths";
import { getVideosDir } from "../videoPackageLoader";

/** The directory relative file arguments resolve against: the shell directory bin/aideos was started from (AIDEOS_CALLER_CWD), else the process directory. */
function argumentBase(): string {
  return environment.AIDEOS_CALLER_CWD || callerWorkingDirectory();
}

/** Reads a scene file as JSON, or throws naming the file and what is wrong with it. */
function readSceneFile(file: string): unknown {
  const absolute = path.resolve(argumentBase(), file);
  if (!fs.existsSync(absolute)) throw new Error(`there is no scene file at ${absolute}`);
  try {
    return JSON.parse(fs.readFileSync(absolute, "utf8"));
  } catch (err) {
    throw new Error(`${absolute} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** The film a scene file belongs to when it lives at videos/<film>/..., else undefined. */
export function filmOfSceneFile(file: string): string | undefined {
  const relative = path.relative(getVideosDir(), path.resolve(argumentBase(), file));
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
  return relative.split(path.sep)[0];
}

/** Registers `blocking-check` and `blocking-render` on the backend CLI. */
export function registerBlockingCommands(program: Command): void {
  program
    .command("blocking-check")
    .description("Check a blocking scene JSON (aideos.blocking/1): set blocks, mannequins, light and camera keyframes. Prints the problems (field problems first, then the cross-field rules); exit 1 if any")
    .argument("<scene>", "path of the scene JSON file")
    .option("--json", "print the result as JSON")
    .action(async (file: string, options: { json?: boolean }) => {
      const { parseBlockingScene, formatBlockingIssues } = await import("./schema");
      const { sceneHash } = await import("./hash");
      const parsed = parseBlockingScene(readSceneFile(file));
      if (options.json) console.log(JSON.stringify(parsed.ok ? { ok: true, sceneHash: sceneHash(parsed.scene) } : { ok: false, issues: parsed.issues }, null, 2));
      else console.log(parsed.ok ? `PASS ${parsed.scene.name} (scene hash ${sceneHash(parsed.scene).slice(0, 12)}, ${parsed.scene.shots.length} shot(s))` : `FAIL\n${formatBlockingIssues(parsed.issues)}`);
      if (!parsed.ok) process.exitCode = 1;
    });

  program
    .command("blocking-render")
    .description("Render a blocking scene to reference frames (one per shot) and a PNG sequence under videos/<film>/blocking/<name>-<hash>/, for your own image tool to restyle")
    .argument("<scene>", "path of the scene JSON file")
    .option("--film <id>", "the film package to write under (default: the film folder the scene file sits in)")
    .option("--no-sequence", "draw only the reference frames, not the whole PNG sequence")
    .option("--json", "print the result as JSON")
    .action(async (file: string, options: { film?: string; sequence: boolean; json?: boolean }) => {
      const raw = readSceneFile(file);
      const film = options.film ?? filmOfSceneFile(file);
      if (!film) throw new Error("name the film to write under with --film <id> (the scene file is not inside a film package)");
      const { renderBlockingScene, BlockingSceneError } = await import("./render");
      try {
        const result = await renderBlockingScene(raw, { film, sequence: options.sequence });
        if (options.json) {
          console.log(JSON.stringify({ ok: true, film: result.film, dir: result.dir, sceneHash: result.sceneHash, outputHash: result.outputHash, manifestFile: result.manifestFile, references: result.references, sequenceFrameCount: result.sequenceFrameCount }, null, 2));
          return;
        }
        console.log(`Rendered ${result.manifest.name} (scene ${result.sceneHash.slice(0, 12)}, output ${result.outputHash.slice(0, 12)})`);
        console.log(`  folder    ${result.dir}`);
        console.log(`  manifest  ${result.manifestFile}`);
        for (const reference of result.references) console.log(`  reference ${reference.shotId}  ${reference.file}`);
        console.log(`  sequence  ${result.sequenceFrameCount} frame(s)`);
        console.log("Next: give each reference frame to your own image tool as the composition guide for that shot's start frame.");
      } catch (err) {
        if (!(err instanceof BlockingSceneError)) throw err;
        console.error(err.message);
        process.exitCode = 1;
      }
    });
}
