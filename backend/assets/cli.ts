/**
 * File Description: The `aideos assets` commands. `add` takes video and image files into a film package as assets (original, master, sound, poster, contact sheet, proxy and record; `--rights <class>` declares their rights, default unknown which never renders), `rights` declares or shows the rights of one asset (the rights log), `list` prints the asset cards, and `retire` takes an asset out of use without deleting any file. A refusal prints its reason and the command exits 1 when any file was refused.
 * Inputs and outputs: a film id, file paths or an asset id -> assets under videos/<film>/assets/, lines on stdout (or JSON with --json).
 * Used by: backend/cli.ts (registerAssetCommands), bin/aideos (`aideos assets add|list|retire`), backend/clips/commands.ts (callerDirectory).
 */

import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { environment } from "../env";
import { callerWorkingDirectory } from "../paths";
import { AssetRefusal, formatBytes } from "./limits";
import type { RightsDeclaration, RightsEntry } from "./rights";
import { GREEN_BASES, type AssetRecord } from "./schema";

/** Loads the asset store and rights modules only when an assets command runs, so every other command starts without them. */
async function loadAssets() {
  const [pkg, rights, outputs, store] = await Promise.all([import("./package"), import("./rights"), import("./rightsOutputs"), import("./store")]);
  return { ...pkg, ...rights, ...outputs, ...store };
}

/** One line of an asset card: id, kind, size, length, sound and state. */
export function describeAsset(record: AssetRecord): string {
  const size = `${record.master.width}x${record.master.height}`;
  const length = record.kind === "video" ? `${record.master.durationSec.toFixed(1)}s ${record.master.fps}fps` : "still";
  const sound = record.kind === "video" ? (record.audio.present ? `sound ${record.audio.lufs === null ? "silent" : `${record.audio.lufs} LUFS`}` : "no sound") : "";
  return [record.id, record.kind, size, length, sound, formatBytes(record.bytes), `rights ${record.rights.class}`, record.retired ? "retired" : "", `"${record.originalName}"`].filter(Boolean).join("  ");
}

/** The options the rights flags set, as commander hands them over. */
interface RightsOptions {
  rights?: string;
  why?: string;
  by?: string;
  basis?: string;
  license?: string;
  credit?: string;
  url?: string;
  capturedOn?: string;
}

/** Adds the rights flags to a command (shared by `assets add` and `assets rights`). */
function withRightsFlags(command: Command): Command {
  return command
    .option("--rights <class>", "rights of the asset: own (you made it), green (licensed on the green list), blocked (not usable) or unknown (default, never renders)")
    .option("--why <text>", "why: one line kept in the rights log")
    .option("--by <name>", "who declares it (default: the operating system user)")
    .option("--basis <basis>", `green only: ${GREEN_BASES.join(" or ")}`)
    .option("--license <name>", "green only: the licence name (required for open-license)")
    .option("--credit <text>", "green only: the credit line to show (the owner or publisher)")
    .option("--url <url>", "green only: the page of the licence or release")
    .option("--captured-on <date>", "green only: the day the source was captured, YYYY-MM-DD (default: today)");
}

/** Builds the declaration the rights flags describe, or null when `--rights` was not given. The source flags are read only for green so a stray flag is refused, not ignored. */
async function declarationFrom(options: RightsOptions, via: "cli"): Promise<RightsDeclaration | null> {
  const { parseDeclaration, parseRightsClass } = await loadAssets();
  const sourceFlags = [options.basis, options.license, options.credit, options.url, options.capturedOn];
  if (options.rights === undefined) {
    if (options.why !== undefined || options.by !== undefined || sourceFlags.some((flag) => flag !== undefined)) {
      throw new AssetRefusal("bad-rights", "--why, --by and the green source flags (--basis, --license, --credit, --url, --captured-on) go with --rights");
    }
    return null;
  }
  const state = parseRightsClass(options.rights);
  if (state !== "green" && sourceFlags.some((flag) => flag !== undefined)) {
    throw new AssetRefusal("bad-rights", `the source flags (--basis, --license, --credit, --url, --captured-on) belong only to --rights green, not to ${state}`);
  }
  const source = state === "green"
    ? { basis: options.basis, url: options.url, credit: options.credit, ...(options.license !== undefined ? { license: options.license } : {}), capturedOn: options.capturedOn ?? new Date().toISOString().slice(0, 10) }
    : undefined;
  const declaration: RightsDeclaration = { class: state, via, ...(options.why !== undefined ? { reason: options.why } : {}), ...(options.by !== undefined ? { by: options.by } : {}), ...(source !== undefined ? { source } : {}) };
  parseDeclaration(declaration);
  return declaration;
}

/** Brings evidence/hook-rights.json in line with the asset rights after a change (criterion 15 reads it). A film that cannot be read leaves the file as it is and says so. */
async function refreshHookRights(pkg: string): Promise<void> {
  const { deriveHookRights } = await loadAssets();
  try {
    const file = path.join(pkg, "film.json");
    const result = deriveHookRights(JSON.parse(fs.readFileSync(file, "utf8")));
    if (result.problem) console.error(`note: ${result.problem}`);
  } catch (error) {
    console.error(`note: evidence/hook-rights.json was not refreshed (${error instanceof Error ? error.message : String(error)})`);
  }
}

/** One line of the rights history: the sequence, state, who, when and why. */
function describeRightsEntry(entry: RightsEntry): string {
  const source = entry.source ? `  ${entry.source.basis}: ${entry.source.credit}${entry.source.license ? `, ${entry.source.license}` : ""} (${entry.source.url})` : "";
  return `#${entry.seq}  ${entry.class}  by ${entry.by} on ${entry.at}  "${entry.reason}"${source}`;
}

/** The directory relative file arguments resolve against: the shell directory bin/aideos was started from (AIDEOS_CALLER_CWD), else the process directory. */
export function callerDirectory(): string {
  return environment.AIDEOS_CALLER_CWD || callerWorkingDirectory();
}

/** Registers `assets-add`, `assets-list` and `assets-retire` on the backend CLI. */
export function registerAssetCommands(program: Command): void {
  withRightsFlags(program
    .command("assets-add")
    .description("Add video and image files to a film as assets: the original is kept byte for byte, with a clean master, sound, poster, contact sheet, proxy and record. Rights are unknown (never rendered) unless --rights says otherwise")
    .argument("<film>", "film id under videos/")
    .argument("<files...>", "video (mp4, mov, m4v, webm, mkv) or image (png, jpg, webp, heic) files"))
    .option("--json", "print one JSON result per file")
    .action(async (film: string, files: string[], options: RightsOptions & { json?: boolean }) => {
      let failed = 0;
      const { addAsset, declareRights, writablePackageDir } = await loadAssets();
      try {
        const pkg = writablePackageDir(film);
        // The rights flags are checked before any file is taken in, so a bad flag leaves nothing behind.
        const declaration = await declarationFrom(options, "cli");
        for (const file of files) {
          try {
            const added = await addAsset(pkg, path.resolve(callerDirectory(), file), { addedBy: "cli" });
            const declared = declaration ? declareRights(pkg, added.record.id, declaration) : null;
            const record = declared?.record ?? added.record;
            if (declared?.changed) await refreshHookRights(pkg);
            if (options.json) console.log(JSON.stringify({ file, ok: true, created: added.created, asset: record }));
            else console.log(`${added.created ? "added" : "already there"}  ${describeAsset(record)}`);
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

  withRightsFlags(program
    .command("assets-rights")
    .description("Declare or show the rights of one asset. With --rights it appends a line to the rights log (who, when, why); without it, it prints the asset's rights history. Only own and green material renders")
    .argument("<film>", "film id under videos/")
    .argument("<assetId>", "the asset id, a- and 12 hex digits"))
    .option("--json", "print the history as JSON")
    .action(async (film: string, assetId: string, options: RightsOptions & { json?: boolean }) => {
      const { declareRights, historyOf, readAsset, readRightsLog, writablePackageDir } = await loadAssets();
      try {
        const pkg = writablePackageDir(film);
        const declaration = await declarationFrom(options, "cli");
        if (declaration) {
          const { entry, changed, record } = declareRights(pkg, assetId, declaration);
          if (changed) await refreshHookRights(pkg);
          if (options.json) console.log(JSON.stringify({ ok: true, changed, entry }));
          else console.log(`${changed ? "rights set" : "rights unchanged"}  ${describeAsset(record)}\n  ${describeRightsEntry(entry)}`);
          return;
        }
        const record = readAsset(pkg, assetId);
        if (!record) throw new AssetRefusal("unknown-asset", `this film has no asset ${assetId}`);
        const log = readRightsLog(pkg);
        const history = historyOf(log.entries, assetId);
        if (options.json) console.log(JSON.stringify({ asset: assetId, rights: history[history.length - 1]?.class ?? "unknown", history, problem: log.problem }, null, 2));
        else {
          console.log(describeAsset(record));
          for (const entry of history) console.log(`  ${describeRightsEntry(entry)}`);
          if (history.length === 0) console.log("  no rights declared: unknown, never renders");
          if (log.problem) console.error(`problem: the rights log is damaged (${log.problem})`);
        }
        if (log.problem) process.exitCode = 1;
      } catch (error) {
        if (!(error instanceof AssetRefusal)) throw error;
        console.error(`refused: ${error.message}`);
        process.exitCode = 1;
      }
    });

  program
    .command("assets-list")
    .description("List a film's assets (the cards the director reads); retired assets only with --all")
    .argument("<film>", "film id under videos/")
    .option("--all", "include retired assets")
    .option("--json", "print the records as JSON")
    .action(async (film: string, options: { all?: boolean; json?: boolean }) => {
      const { listAssets, writablePackageDir } = await loadAssets();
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
    .action(async (film: string, assetId: string) => {
      const { retireAsset, writablePackageDir } = await loadAssets();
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
