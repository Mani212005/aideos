/**
 * File Description: The take list of generated clips. A connected agent (Codex, Antigravity, Claude) makes a clip for a shot with its own native video tool and hands the file to AIDeos; nothing here generates a video or calls a video service. `addClip` takes the file into the film's asset store byte for byte (so its master, poster, proxy and sound are made the same way as for any user asset) and writes one write-once record per take at `clips/<shot>/take-<N>.json` (prompt, tool, model, seed, take, sha256, size, date, who). A shot keeps every take it was handed (Try 1, Try 2, Final); a take number never holds two different files, and the same bytes are never two takes. `pinClipTake` chooses the take the film plays: it writes `clips/<shot>/pin.json` and wires the take's master through the one footage rule (`wireFootageIntoFilm`). A hand-over never declares rights: it records the provenance only, and the clip's rights stay unknown (so the rights gate refuses to render it) until the owner declares them through the owner path (`aideos assets rights <film> <assetId> --rights own`, or the studio). Every write to a shot's take records and pin runs under one per-shot lock, so concurrent hand-overs and pins never share a take number or overwrite a record.
 * Inputs and outputs: a film package, a shot id, a video file and its provenance -> the asset, the take record, an optional pin and the wired film; a package -> the take list of each shot.
 * Used by: backend/clips/commands.ts (`aideos clips add|list|pin`), backend/mcp/takeTools.ts (the MCP tools), backend/clips/clips.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import lockfile from "proper-lockfile";
import { z } from "zod";
import { assetFiles, assetIdSchema, sha256Schema, singleLine, type AssetRecord } from "../assets/schema";
import { acceptedExtension, readAsset, addAsset } from "../assets/store";
import { sha256FileStreamed } from "../sha256";
import { headEntry, readRightsLog } from "../assets/rights";
import { readFilm, wireFootageIntoFilm } from "../pipeline/filmStore";
import { writeJsonAtomic } from "../fsAtomic";

/** The schema tag of a take record. */
export const CLIP_SCHEMA = "aideos.clip/1";

/** The schema tag of a shot's pin. */
export const CLIP_PIN_SCHEMA = "aideos.clip-pin/1";

/** The folder of a package that holds the take records, one folder per shot. */
export const CLIPS_DIR = "clips";

/** The highest take number a shot may hold. */
export const MAX_TAKE = 999;

/** Longest prompt a take records, in characters. */
const MAX_PROMPT = 8000;

/** Why the take list said no. Each code is stable so the CLI, the MCP tools and the tests tell the reasons apart. */
export type ClipRefusalCode =
  | "bad-input"
  | "no-shot"
  | "not-a-video"
  | "sha-mismatch"
  | "take-conflict"
  | "duplicate-bytes"
  | "unknown-take"
  | "asset-unusable";

/** A refusal of the take list: the clip or the request cannot be taken, for the reason in the message. */
export class ClipRefusal extends Error {
  readonly code: ClipRefusalCode;

  constructor(code: ClipRefusalCode, reason: string) {
    super(reason);
    this.name = "ClipRefusal";
    this.code = code;
  }
}

/** A shot id as a folder name: letters, digits, dashes and underscores only, so it can never leave `clips/`. */
const SHOT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;


/** The record written for each take. */
export const clipTakeSchema = z.strictObject({
  schema: z.literal(CLIP_SCHEMA),
  film: z.string().min(1).max(80),
  shot: z.string().regex(SHOT_ID),
  take: z.number().int().min(1).max(MAX_TAKE),
  /** The exact prompt the agent gave its video tool. */
  prompt: z.string().min(1).max(MAX_PROMPT),
  /** The tool that made it (a label such as "codex-video" or "antigravity"). */
  tool: singleLine(64),
  model: singleLine(64).optional(),
  seed: singleLine(64).optional(),
  /** The asset the original went into (`assets/<assetId>/`). */
  assetId: assetIdSchema,
  /** The sha256 of the clip exactly as the agent made it. */
  sha256: sha256Schema,
  /** The sha256 of the master the renderer draws. */
  masterSha256: sha256Schema,
  width: z.number().int().min(1),
  height: z.number().int().min(1),
  durationSec: z.number().min(0),
  hasSound: z.boolean(),
  createdAt: z.iso.datetime(),
  addedBy: singleLine(64),
});

export type ClipTake = z.infer<typeof clipTakeSchema>;

/** The shot's pin: which take the film plays. */
export const clipPinSchema = z.strictObject({
  schema: z.literal(CLIP_PIN_SCHEMA),
  shot: z.string().regex(SHOT_ID),
  take: z.number().int().min(1).max(MAX_TAKE),
  assetId: assetIdSchema,
  sha256: sha256Schema,
  pinnedAt: z.iso.datetime(),
});

export type ClipPin = z.infer<typeof clipPinSchema>;

/** What the agent hands over with one clip. */
export interface ClipHandover {
  shot: string;
  /** Absolute path of the video file exactly as the agent's tool returned it. */
  file: string;
  prompt: string;
  tool: string;
  model?: string;
  seed?: string | number;
  /** Which try this is. Default: one more than the highest take the shot holds. */
  take?: number;
  /** The sha256 the agent expects the file to have; a different file is refused. */
  sha256?: string;
  /** Also choose this take for the film. */
  pin?: boolean;
  /** Who hands it over (shown in the record). Default "agent". */
  addedBy?: string;
}

/** What `addClip` did. */
export interface AddClipResult {
  take: ClipTake;
  /** False when this exact clip was already stored as this take and nothing was written. */
  created: boolean;
  /** True when the film now plays this take. */
  pinned: boolean;
  /** Why a requested pin was refused after the take was stored (the take stays stored, unpinned; no pin is written and the film is unchanged), or null. */
  pinError: string | null;
  /** The rights class of the asset after the call ("unknown" when nobody declared any; a hand-over never declares rights, and only "blocked" keeps the clip out of the film). */
  rights: string;
}

/** One take of a shot as listed, with whether it is the pinned one and whether its asset is still usable. */
export interface ListedTake extends ClipTake {
  pinned: boolean;
  /** "ok", or why the take can no longer play: its asset is missing, retired or changed. */
  state: "ok" | "asset missing" | "asset retired" | "asset changed";
}

/** One shot's take list. */
export interface ShotTakes {
  shot: string;
  pinnedTake: number | null;
  takes: ListedTake[];
}

/** One active pinned clip take ready to wire into a film during a design build. */
interface ActiveClipPin {
  shot: string;
  take: number;
  assetId: string;
  sha256: string;
  /** Repo-relative path to the pinned take's master video (`videos/<film>/assets/<id>/master.mp4`). */
  master: string;
}

/** Active pinned clip takes of a package and any pins skipped because their take or asset is no longer usable. */
interface PackageClipPins {
  active: ActiveClipPin[];
  skipped: Array<{ shot: string; take: number; reason: string }>;
}

// The take-record path of a shot and take, relative to the package.
function takeFile(shot: string, take: number): string {
  return `${CLIPS_DIR}/${shot}/take-${take}.json`;
}

// The pin path of a shot, relative to the package.
function pinFile(shot: string): string {
  return `${CLIPS_DIR}/${shot}/pin.json`;
}

/** How long a hand-over waits for another hand-over or pin of the same shot to finish, in milliseconds. */
const SHOT_LOCK_WAIT_MS = 10 * 60 * 1000;

// Runs one change to a shot's take records or pin while holding the shot's cross-process lock, so writers of one shot run one at a time.
async function withShotLock<T>(pkg: string, shot: string, body: () => Promise<T> | T): Promise<T> {
  const target = path.join(pkg, CLIPS_DIR, shot);
  const deadline = Date.now() + SHOT_LOCK_WAIT_MS;
  let release: () => Promise<void>;
  for (;;) {
    try {
      release = await lockfile.lock(target, { realpath: false, lockfilePath: path.join(pkg, `.clip-${shot}.lock`), stale: 10_000, onCompromised: () => {} });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ELOCKED") throw error;
      if (Date.now() > deadline) throw new Error(`shot "${shot}" is still busy with another hand-over or pin after ${SHOT_LOCK_WAIT_MS / 1000}s; try again`, { cause: error });
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  try {
    return await body();
  } finally {
    await release().catch(() => {});
  }
}

// Checks a shot id is safe as a folder name; refuses anything else.
function checkShotId(shot: string): void {
  if (!SHOT_ID.test(shot)) throw new ClipRefusal("bad-input", `"${shot}" is not a shot id (letters, digits, dashes and underscores)`);
}

// Checks a whole-number take; refuses 0, negatives, fractions and anything over the limit.
function checkTake(take: number): void {
  if (!Number.isInteger(take) || take < 1 || take > MAX_TAKE) throw new ClipRefusal("bad-input", `take must be a whole number from 1 to ${MAX_TAKE}, got ${take}`);
}

// Cleans a one-line field (tool, model, seed) or refuses it.
function oneLine(name: string, value: string | number | undefined, required: boolean): string | undefined {
  const text = value === undefined ? "" : String(value).trim();
  if (text === "") {
    if (required) throw new ClipRefusal("bad-input", `${name} is required (say which tool made the clip)`);
    return undefined;
  }
  if (!singleLine(64).safeParse(text).success) throw new ClipRefusal("bad-input", `${name} must be one line of at most 64 characters`);
  return text;
}

// Reads one take record file, or null when it is missing; a record that does not validate is an error naming the file.
function readTake(pkg: string, shot: string, take: number): ClipTake | null {
  const file = path.join(pkg, takeFile(shot, take));
  if (!fs.existsSync(file)) return null;
  try {
    return clipTakeSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (error) {
    throw new Error(`Invalid clip take record ${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

// Reads a shot's pin, or null when it has none or the file does not validate.
function readPin(pkg: string, shot: string): ClipPin | null {
  try {
    return clipPinSchema.parse(JSON.parse(fs.readFileSync(path.join(pkg, pinFile(shot)), "utf8")));
  } catch {
    return null;
  }
}

// The take numbers a shot holds, ascending.
function takeNumbers(pkg: string, shot: string): number[] {
  const dir = path.join(pkg, CLIPS_DIR, shot);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .map((name) => /^take-([0-9]+)\.json$/.exec(name))
    .flatMap((m) => (m ? [Number(m[1])] : []))
    .sort((a, b) => a - b);
}

/** How a take's asset stands now: playable, or why not. */
function assetState(pkg: string, take: ClipTake): ListedTake["state"] {
  const asset: AssetRecord | null = readAsset(pkg, take.assetId);
  if (!asset) return "asset missing";
  if (asset.retired) return "asset retired";
  if (asset.sha256 !== take.sha256 || asset.master.sha256 !== take.masterSha256) return "asset changed";
  return "ok";
}

/** The take lists of a package: every shot that holds takes (or just `onlyShot`), each take with its pin and asset state. */
export function listClipTakes(pkg: string, onlyShot?: string): ShotTakes[] {
  if (onlyShot !== undefined) checkShotId(onlyShot);
  const root = path.join(pkg, CLIPS_DIR);
  const shots = onlyShot !== undefined
    ? [onlyShot]
    : fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && SHOT_ID.test(e.name)).map((e) => e.name).sort() : [];
  const lists: ShotTakes[] = [];
  for (const shot of shots) {
    const pin = readPin(pkg, shot);
    const takes: ListedTake[] = [];
    for (const number of takeNumbers(pkg, shot)) {
      const record = readTake(pkg, shot, number);
      if (!record) continue;
      takes.push({ ...record, pinned: pin?.take === record.take && pin.sha256 === record.sha256, state: assetState(pkg, record) });
    }
    if (takes.length > 0 || onlyShot !== undefined) lists.push({ shot, pinnedTake: takes.find((t) => t.pinned)?.take ?? null, takes });
  }
  return lists;
}

/** Reads every active `clips/<shot>/pin.json` whose take record and asset are still usable, plus any skipped pins with why. */
export function activeClipPins(pkg: string, film: string): PackageClipPins {
  const root = path.join(pkg, CLIPS_DIR);
  if (!fs.existsSync(root)) return { active: [], skipped: [] };
  const shots = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && SHOT_ID.test(e.name)).map((e) => e.name).sort();
  const active: ActiveClipPin[] = [];
  const skipped: PackageClipPins["skipped"] = [];
  for (const shot of shots) {
    const pin = readPin(pkg, shot);
    if (!pin) continue;
    let record: ClipTake | null;
    try {
      record = readTake(pkg, shot, pin.take);
    } catch {
      skipped.push({ shot, take: pin.take, reason: "take record is invalid" });
      continue;
    }
    if (!record || record.sha256 !== pin.sha256) {
      skipped.push({ shot, take: pin.take, reason: "pinned take no longer matches its record" });
      continue;
    }
    const state = assetState(pkg, record);
    if (state !== "ok") {
      skipped.push({ shot, take: pin.take, reason: state });
      continue;
    }
    const asset = readAsset(pkg, record.assetId) as AssetRecord;
    const master = `videos/${film}/${assetFiles(asset.id, asset.extension, asset.kind).master}`;
    active.push({ shot, take: pin.take, assetId: record.assetId, sha256: record.sha256, master });
  }
  return { active, skipped };
}

// The rights class an asset has now: the head of the rights log when it was declared for these bytes, else unknown.
function rightsClassOf(pkg: string, asset: AssetRecord): string {
  const head = headEntry(readRightsLog(pkg).entries, asset.id);
  return head && head.sha256 === asset.sha256 ? head.class : "unknown";
}

/**
 * Takes one clip a connected agent made into a film: validates the request, checks the file against the hash the agent
 * expects, and then, holding the shot's lock, picks the take number, stores the file as an asset and writes the take record.
 * Rights are never declared here: the asset keeps whatever the owner declared for its bytes, unknown until then.
 * When `pin` is asked but the pin is refused (for example by the film's footage rules), the take stays stored and the result
 * reports it unpinned with the reason in `pinError`; no pin is written and the film is unchanged.
 * Handing the same clip over again as the same take changes nothing; a different file for a taken number, the same bytes under
 * a second number, a shot the film does not have and a file that is not a video are refused with a ClipRefusal. Asset-store
 * refusals (an undecodable, too long or too large file) pass through as AssetRefusal.
 */
export async function addClip(pkg: string, film: string, input: ClipHandover): Promise<AddClipResult> {
  checkShotId(input.shot);
  const prompt = input.prompt.trim();
  if (prompt === "") throw new ClipRefusal("bad-input", "prompt is required (the exact prompt the agent gave its video tool)");
  if (prompt.length > MAX_PROMPT) throw new ClipRefusal("bad-input", `prompt is ${prompt.length} characters; the limit is ${MAX_PROMPT}`);
  if (/[^\P{Cc}\n\r\t]/u.test(prompt)) throw new ClipRefusal("bad-input", "prompt holds control characters");
  const tool = oneLine("tool", input.tool, true) as string;
  const model = oneLine("model", input.model, false);
  const seed = oneLine("seed", input.seed, false);
  if (input.take !== undefined) checkTake(input.take);
  if (input.sha256 !== undefined && !sha256Schema.safeParse(input.sha256).success) throw new ClipRefusal("bad-input", "sha256 must be 64 lowercase hex digits");
  const filmData = readFilm(film);
  if (!filmData) throw new ClipRefusal("bad-input", `no film found for "${film}"`);
  if (!filmData.shots.some((s) => s.id === input.shot)) {
    throw new ClipRefusal("no-shot", `film "${film}" has no shot "${input.shot}" (shots: ${filmData.shots.map((s) => s.id).join(", ")})`);
  }
  if (!fs.existsSync(input.file) || !fs.statSync(input.file).isFile()) throw new ClipRefusal("bad-input", `there is no file at ${input.file}`);
  if (acceptedExtension(input.file).kind !== "video") throw new ClipRefusal("not-a-video", `${path.basename(input.file)} is an image; a clip is a video file (mp4, mov, m4v, webm or mkv)`);

  const sha256 = await sha256FileStreamed(input.file);
  if (input.sha256 !== undefined && input.sha256 !== sha256) {
    throw new ClipRefusal("sha-mismatch", `the file has sha256 ${sha256}, not the ${input.sha256} the hand-over expected; it was not stored (the file changed or is not the one the agent made)`);
  }

  const addedBy = oneLine("addedBy", input.addedBy ?? "agent", true) as string;

  return withShotLock(pkg, input.shot, async () => {
    const existing = takeNumbers(pkg, input.shot).map((n) => readTake(pkg, input.shot, n)).filter((t): t is ClipTake => t !== null);
    const sameBytes = existing.find((t) => t.sha256 === sha256);
    const highest = existing.reduce((max, t) => Math.max(max, t.take), 0);
    const number = input.take ?? sameBytes?.take ?? highest + 1;
    checkTake(number);
    const held = existing.find((t) => t.take === number);
    if (held && held.sha256 !== sha256) {
      throw new ClipRefusal("take-conflict", `take ${number} of shot "${input.shot}" already holds a different clip (sha256 ${held.sha256}); this file is sha256 ${sha256}. Originals are never overwritten: hand it over as take ${highest + 1} (or leave the take out)`);
    }
    if (sameBytes && sameBytes.take !== number) {
      throw new ClipRefusal("duplicate-bytes", `this exact clip (sha256 ${sha256}) is already take ${sameBytes.take} of shot "${input.shot}"; a take is a different try, so it is not stored again as take ${number}`);
    }

    const asset = (await addAsset(pkg, input.file, { addedBy })).record;
    let take = held;
    const created = take === undefined;
    if (!take) {
      take = clipTakeSchema.parse({
        schema: CLIP_SCHEMA,
        film,
        shot: input.shot,
        take: number,
        prompt,
        tool,
        ...(model ? { model } : {}),
        ...(seed ? { seed } : {}),
        assetId: asset.id,
        sha256,
        masterSha256: asset.master.sha256,
        width: asset.master.width,
        height: asset.master.height,
        durationSec: asset.master.durationSec,
        hasSound: asset.audio.present,
        createdAt: new Date().toISOString(),
        addedBy,
      });
      writeJsonAtomic(path.join(pkg, takeFile(input.shot, number)), take);
    }
    let pinError: string | null = null;
    if (input.pin === true) {
      try {
        pinHeld(pkg, film, input.shot, number);
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        pinError = error.message;
      }
    }
    const pinned = readPin(pkg, input.shot)?.take === number;
    return { take, created, pinned, pinError, rights: rightsClassOf(pkg, asset) };
  });
}

/**
 * Chooses the take the film plays for a shot: holding the shot's lock, checks the take's asset is still the one recorded (not
 * missing, retired or changed), wires the take's master into the shot through the one footage rule, then writes the shot's pin.
 * Pinning the take that is already pinned rewires it (so a rebuilt design gets its clip back). Throws a ClipRefusal for an
 * unknown take or an unusable asset.
 */
export async function pinClipTake(pkg: string, film: string, shot: string, take: number): Promise<ClipPin> {
  checkShotId(shot);
  checkTake(take);
  return withShotLock(pkg, shot, () => pinHeld(pkg, film, shot, take));
}

// Pins a take while the caller already holds the shot's lock.
function pinHeld(pkg: string, film: string, shot: string, take: number): ClipPin {
  const record = readTake(pkg, shot, take);
  if (!record) {
    const held = takeNumbers(pkg, shot);
    throw new ClipRefusal("unknown-take", `shot "${shot}" has no take ${take} (takes: ${held.length > 0 ? held.join(", ") : "none yet"})`);
  }
  const state = assetState(pkg, record);
  if (state !== "ok") throw new ClipRefusal("asset-unusable", `take ${take} of shot "${shot}" cannot play: its ${state}`);
  const asset = readAsset(pkg, record.assetId) as AssetRecord;
  const master = `videos/${film}/${assetFiles(asset.id, asset.extension, asset.kind).master}`;
  wireFootageIntoFilm(film, shot, master, "");
  const pin: ClipPin = clipPinSchema.parse({ schema: CLIP_PIN_SCHEMA, shot, take, assetId: record.assetId, sha256: record.sha256, pinnedAt: new Date().toISOString() });
  writeJsonAtomic(path.join(pkg, pinFile(shot)), pin);
  return pin;
}

/** One line per take of a shot: the try label, its state, the tool, model and seed, size and length, and its sha256. */
export function describeTakes(list: ShotTakes): string[] {
  if (list.takes.length === 0) return [`shot ${list.shot}: no takes yet`];
  const last = list.takes[list.takes.length - 1].take;
  return list.takes.map((t) => {
    const label = t.pinned ? "pinned " : t.take === last ? "latest " : "kept   ";
    const bits = [`shot ${list.shot}`, `take ${t.take}`, label, `${t.tool}${t.model ? ` ${t.model}` : ""}${t.seed ? ` seed ${t.seed}` : ""}`, `${t.width}x${t.height} ${t.durationSec.toFixed(1)}s`, t.state === "ok" ? "" : t.state, `sha256 ${t.sha256}`];
    return bits.filter(Boolean).join("  ");
  });
}
