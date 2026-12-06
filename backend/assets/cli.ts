/**
 * File Description: The `aideos assets` commands. `add` takes video and image files into a film package as assets (original, master, sound, poster, contact sheet, proxy and record), `list` prints the asset cards, and `retire` takes an asset out of use without deleting any file. A refusal prints its reason and the command exits 1 when any file was refused.
 * Inputs and outputs: a film id, file paths or an asset id -> assets under videos/<film>/assets/, lines on stdout (or JSON with --json).
 * Used by: backend/cli.ts (registerAssetCommands), bin/aideos (`aideos assets add|list|retire`).
 */

import path from "node:path";
import type { Command } from "commander";
import { environment } from "../env";
import { callerWorkingDirectory } from "../paths";
import { AssetRefusal, formatBytes } from "./limits";
import { writablePackageDir } from "./package";
import { addAsset, listAssets, retireAsset } from "./store";
import type { AssetRecord } from "./schema";

/** One line of an asset card: id, kind, size, length, sound and state. */
export function describeAsset(record: AssetRecord): string {
  const size = `${record.master.width}x${record.master.height}`;
  const length = record.kind === "video" ? `${record.master.durationSec.toFixed(1)}s ${record.master.fps}fps` : "still";
  const sound = record.kind === "video" ? (record.audio.present ? `sound ${record.audio.lufs === null ? "silent" : `${record.audio.lufs} LUFS`}` : "no sound") : "";
  return [record.id, record.kind, size, length, sound, formatBytes(record.bytes), record.retired ? "retired" : "", `"${record.originalName}"`].filter(Boolean).join("  ");
}

/** The directory relative file arguments resolve against: the shell directory bin/aideos was started from (AIDEOS_CALLER_CWD), else the process directory. */
function callerDirectory(): string {
  return environment.AIDEOS_CALLER_CWD || callerWorkingDirectory();
}

/** Registers `assets-add`, `assets-list` and `assets-retire` on the backend CLI. */
export function registerAssetCommands(program: Command): void {
  program
    .command("assets-add")
    .description("Add video and image files to a film as assets: the original is kept byte for byte, with a clean master, sound, poster, contact sheet, proxy and record")
    .argument("<film>", "film id under videos/")
    .argument("<files...>", "video (mp4, mov, m4v, webm, mkv) or image (png, jpg, webp, heic) files")
    .option("--json", "print one JSON result per file")
    .action(async (film: string, files: string[], options: { json?: boolean }) => {
      let failed = 0;
      try {
        const pkg = writablePackageDir(film);
        for (const file of files) {
          try {
            const { record, created } = await addAsset(pkg, path.resolve(callerDirectory(), file), { addedBy: "cli" });
            if (options.json) console.log(JSON.stringify({ file, ok: true, created, asset: record }));
            else console.log(`${created ? "added" : "already there"}  ${describeAsset(record)}`);
          } catch (error) {
            if (!(error instanceof AssetRefusal)) throw error;
            failed += 1;
            if (options.json) console.log(JSON.stringify({ file, ok: false, code: error.code, reason: error.message }));
            else console.error(`refused  ${file}: ${error.message}`);
          }
        }
      } catch (error) {
        if (!(error instanceof AssetRefusal)) throw error;
        console.error(`refused: ${error.message}`);
        failed += 1;
      }
      if (failed > 0) process.exitCode = 1;
    });

  program
    .command("assets-list")
    .description("List a film's assets (the cards the director reads); retired assets only with --all")
    .argument("<film>", "film id under videos/")
    .option("--all", "include retired assets")
    .option("--json", "print the records as JSON")
    .action((film: string, options: { all?: boolean; json?: boolean }) => {
      try {
        const { assets, problems } = listAssets(writablePackageDir(film), { includeRetired: options.all });
        if (options.json) console.log(JSON.stringify({ assets, problems }, null, 2));
        else {
          for (const asset of assets) console.log(describeAsset(asset));
          for (const problem of problems) console.error(`problem: ${problem}`);
          if (assets.length === 0) console.log(`no assets in ${film}`);
        }
        if (problems.length > 0) process.exitCode = 1;
      } catch (error) {
        if (!(error instanceof AssetRefusal)) throw error;
        console.error(`refused: ${error.message}`);
        process.exitCode = 1;
      }
    });

  program
    .command("assets-retire")
    .description("Take an asset out of use: sets retired in its record and deletes nothing")
    .argument("<film>", "film id under videos/")
    .argument("<assetId>", "the asset id, a- and 12 hex digits")
    .action((film: string, assetId: string) => {
      try {
        const record = retireAsset(writablePackageDir(film), assetId);
        console.log(`retired  ${describeAsset(record)} (its files stay in videos/${film}/assets/${record.id}/)`);
      } catch (error) {
        if (!(error instanceof AssetRefusal)) throw error;
        console.error(`refused: ${error.message}`);
        process.exitCode = 1;
      }
    });
}
