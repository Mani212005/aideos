/**
 * File Description: The `aideos assets` commands. `add` takes video and image files into a film package as assets (original, master, sound, poster, contact sheet, proxy and record; `--rights <class>` notes their rights, and `blocked` keeps them out of every film), `rights` declares or shows the rights of one asset (the rights log), `list` prints the asset cards, `retire` takes an asset out of use without deleting any file, `tag` finds scene cuts and (only after previews are turned on) has the preview sheet described, `consent` records the faces consent note, and `previews` shows or sets the switch for sending preview sheets to Google Gemini. A refusal prints its reason and the command exits 1 when any file was refused.
 * Inputs and outputs: a film id, file paths or an asset id -> assets under videos/<film>/assets/, lines on stdout (or JSON with --json).
 * Used by: backend/cli.ts (registerAssetCommands), bin/aideos (`aideos assets add|list|retire|rights|tag|consent|previews`), backend/clips/commands.ts (callerDirectory).
 */

import path from "node:path";
import type { Command } from "commander";
import { environment } from "../env";
import { callerWorkingDirectory } from "../paths";
import { AssetRefusal, formatBytes } from "./limits";
import type { RightsDeclaration, RightsEntry } from "./rights";
import { GREEN_BASES, type AssetRecord } from "./schema";
import { currentFacesConsent, currentVision } from "./vision";

/** Loads the asset store and rights modules only when an assets command runs, so every other command starts without them. */
async function loadAssets() {
  const [pkg, rights, outputs, store, tagging, setting] = await Promise.all([import("./package"), import("./rights"), import("./rightsOutputs"), import("./store"), import("./tagging"), import("./previewSetting")]);
  return { ...pkg, ...rights, ...outputs, ...store, ...tagging, ...setting };
}

/** One line of an asset card: id, kind, size, length, sound and state. */
export function describeAsset(record: AssetRecord): string {
  const size = `${record.master.width}x${record.master.height}`;
  const length = record.kind === "video" ? `${record.master.durationSec.toFixed(1)}s ${record.master.fps}fps` : "still";
  const sound = record.kind === "video" ? (record.audio.present ? `sound ${record.audio.lufs === null ? "silent" : `${record.audio.lufs} LUFS`}` : "no sound") : "";
  return [record.id, record.kind, size, length, sound, formatBytes(record.bytes), `rights ${record.rights.class}`, record.retired ? "retired" : "", `"${record.originalName}"`].filter(Boolean).join("  ");
}

/** The tagging lines of an asset card: cuts, the model's description, faces and the consent note. */
export function describeTags(record: AssetRecord): string[] {
  const lines: string[] = [];
  if (record.cutScan) lines.push(`  cuts: ${record.cuts.length === 0 ? "none" : record.cuts.map((cut) => `${cut}s`).join(", ")} (${record.segments.length} segment${record.segments.length === 1 ? "" : "s"})`);
  const v = currentVision(record);
  if (v) {
    lines.push(`  description (model-written${v.reusedFrom ? `, copied from ${v.reusedFrom.film}` : ""}): ${v.description}`);
    if (record.tags.length > 0) lines.push(`  tags: ${record.tags.join(", ")}`);
    const extras = [v.onScreenText.present ? `on-screen text "${v.onScreenText.text}"` : "", v.screen ? "shows a screen" : "", v.logos.length ? `logos ${v.logos.join(", ")}` : ""].filter(Boolean);
    if (extras.length) lines.push(`  ${extras.join("; ")}`);
    if (v.faces > 0) {
      const note = currentFacesConsent(record);
      const consent = note ? `consent note by ${note.by}: "${note.note}"` : "NO consent note yet: this clip cannot be used until one is written";
      lines.push(`  faces: ${v.faces}; ${consent}`);
    } else lines.push("  faces: none seen");
  } else if (record.visionAttempt) lines.push(`  description: the last send failed (${record.visionAttempt.error})`);
  return lines;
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
    .option("--rights <class>", "rights of the asset: blocked (never renders), own (you made it), green (licensed, with its source and credit) or unknown (default)")
    .option("--why <text>", "why: one line kept in the rights log")
    .option("--by <name>", "who declares it (default: the operating system user)")
    .option("--basis <basis>", `green only: ${GREEN_BASES.join(" or ")}`)
    .option("--license <name>", "green only: the licence name (required for open-license)")
    .option("--credit <text>", "green only: the credit line to show (the owner or publisher)")
    .option("--url <url>", "green only: the page of the licence or release")
    .option("--captured-on <date>", "green only: the day the source was captured, YYYY-MM-DD (default: today)");
}

/** Builds the declaration the rights flags describe, or null when `--rights` was not given. The source flags are read only for green so a stray flag is refused, not ignored. */
async function declarationFrom(options: RightsOptions): Promise<RightsDeclaration | null> {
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
  const declaration: RightsDeclaration = { class: state, ...(options.why !== undefined ? { reason: options.why } : {}), ...(options.by !== undefined ? { by: options.by } : {}), ...(source !== undefined ? { source } : {}) };
  parseDeclaration(declaration);
  return declaration;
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
    .description("Add video and image files to a film as assets: the original is kept byte for byte, with a clean master, sound, poster, contact sheet, proxy and record. They need no rights declaration to render; --rights blocked keeps one out")
    .argument("<film>", "film id under videos/")
    .argument("<files...>", "video (mp4, mov, m4v, webm, mkv) or image (png, jpg, webp, heic) files"))
    .option("--json", "print one JSON result per file")
    .action(async (film: string, files: string[], options: RightsOptions & { json?: boolean }) => {
      let failed = 0;
      const { addAsset, declareRights, writablePackageDir } = await loadAssets();
      try {
        const pkg = writablePackageDir(film);
        // The rights flags are checked before any file is taken in, so a bad flag leaves nothing behind.
        const declaration = await declarationFrom(options);
        for (const file of files) {
          try {
            const added = await addAsset(pkg, path.resolve(callerDirectory(), file), { addedBy: "cli" });
            const declared = declaration ? declareRights(pkg, added.record.id, declaration) : null;
            const record = declared?.record ?? added.record;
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
    .description("Declare or show the rights of one asset. With --rights it appends a line to the rights log (who, when, why); without it, it prints the asset's rights history. Only an asset marked blocked is kept out of a film")
    .argument("<film>", "film id under videos/")
    .argument("<assetId>", "the asset id, a- and 12 hex digits"))
    .option("--json", "print the history as JSON")
    .action(async (film: string, assetId: string, options: RightsOptions & { json?: boolean }) => {
      const { declareRights, historyOf, readAsset, readRightsLog, writablePackageDir } = await loadAssets();
      try {
        const pkg = writablePackageDir(film);
        const declaration = await declarationFrom(options);
        if (declaration) {
          const { entry, changed, record } = declareRights(pkg, assetId, declaration);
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
          if (history.length === 0) console.log("  no rights declared");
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
          for (const asset of assets) {
            console.log(describeAsset(asset));
            for (const line of describeTags(asset)) console.log(line);
          }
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
    .command("assets-tag")
    .description("Tag a film's assets: find scene cuts and segments (local, always) and, only while previews are on, send each clip's small preview sheet (up to 12 stills, never the video or its sound) to Google Gemini to describe it. A clip already described is never sent again")
    .argument("<film>", "film id under videos/")
    .argument("[assetIds...]", "the assets to tag (default: every asset in use)")
    .option("--no-previews", "find cuts only and send nothing, whatever the previews switch says")
    .option("--retry", "send again a clip whose last send failed")
    .option("--json", "print one JSON result per asset")
    .action(async (film: string, assetIds: string[], options: { previews?: boolean; retry?: boolean; json?: boolean }) => {
      const { listAssets, readPreviewSetting, tagAsset, writablePackageDir } = await loadAssets();
      let failed = 0;
      try {
        const pkg = writablePackageDir(film);
        const ids = assetIds.length > 0 ? assetIds : listAssets(pkg).assets.map((asset) => asset.id);
        if (ids.length === 0) console.log(`no assets in ${film}`);
        const setting = readPreviewSetting();
        if (options.previews !== false && setting.allowed && !options.json) console.log("Previews are on: a sheet of small stills from each clip not yet described is sent to Google Gemini (never the video or its sound). Turn this off with: aideos assets previews off");
        for (const id of ids) {
          try {
            const outcome = await tagAsset(pkg, id, { previews: options.previews === false ? false : undefined, retry: options.retry, onWait: options.json ? undefined : () => console.log(`${id}  waiting: another run (the Studio or another command) is tagging this file`) });
            if (options.json) console.log(JSON.stringify({ asset: id, ok: true, cuts: outcome.cuts, vision: outcome.vision, sent: outcome.sent, error: outcome.error, record: outcome.record }));
            else {
              const sheet = outcome.sent ? `one ${outcome.sent.width}x${outcome.sent.height} sheet of ${outcome.sent.tiles} stills (${Math.round(outcome.sent.bytes / 1024)} KB)` : "";
              const sent = !outcome.sent ? "sent nothing" : outcome.vision === "failed" ? `handed ${sheet} to the vision client; no description came back` : `sent ${sheet}`;
              console.log(`${id}  cuts ${outcome.cuts}, description ${outcome.vision}: ${sent}${outcome.error ? ` (${outcome.error})` : ""}`);
              for (const line of describeTags(outcome.record)) console.log(line);
            }
            if (outcome.vision === "failed") failed += 1;
          } catch (error) {
            if (!(error instanceof AssetRefusal)) throw error;
            failed += 1;
            if (options.json) console.log(JSON.stringify({ asset: id, ok: false, code: error.code, reason: error.message }));
            else console.error(`refused  ${id}: ${error.message}`);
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
    .command("assets-consent")
    .description("Record the consent note an asset needs when its previews show faces: that the people shown agreed to be in this film, or that the face is your own. Until it exists the rights gate refuses the asset")
    .argument("<film>", "film id under videos/")
    .argument("<assetId>", "the asset id, a- and 12 hex digits")
    .requiredOption("--note <text>", "the consent note, one line")
    .option("--by <name>", "who writes it (default: the operating system user)")
    .action(async (film: string, assetId: string, options: { note: string; by?: string }) => {
      const { recordFacesConsent, writablePackageDir } = await loadAssets();
      try {
        const record = recordFacesConsent(writablePackageDir(film), assetId, options.note, options.by);
        console.log(`consent noted  ${describeAsset(record)}`);
        for (const line of describeTags(record)) console.log(line);
      } catch (error) {
        if (!(error instanceof AssetRefusal)) throw error;
        console.error(`refused: ${error.message}`);
        process.exitCode = 1;
      }
    });

  program
    .command("assets-previews")
    .description("Show or set the switch for sending a sheet of small stills from each clip to Google Gemini (off by default). Off sends nothing")
    .argument("[state]", "on or off (omit to show the current state)")
    .action(async (state: string | undefined) => {
      const { PREVIEWS_NOTICE, previewSettingPath, readPreviewSetting, writePreviewSetting } = await loadAssets();
      if (state !== undefined && state !== "on" && state !== "off") {
        console.error(`refused: "${state}" is not on or off`);
        process.exitCode = 1;
        return;
      }
      const setting = state === undefined ? readPreviewSetting() : writePreviewSetting(state === "on", "cli");
      const how = setting.source === "default" ? "default, off until you turn it on" : setting.source === "unreadable" ? `the setting file ${previewSettingPath()} cannot be read, so previews are off` : `set by ${setting.changedBy} on ${setting.changedAt}`;
      console.log(`previews ${setting.allowed ? "on" : "off"} (${how})`);
      console.log(PREVIEWS_NOTICE);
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
