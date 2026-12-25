/**
 * File Description: The tagging pass of a user asset. It finds the scene cuts of the master (deterministic, local, always) and the segments they make, each with a small poster; then, only when the owner's previews switch is on, it describes the asset by sending one small preview sheet (never the clip, never its sound) through an injected vision client. Results are saved in the asset's own record and keyed by the file's sha256, so the same clip is never sent twice: an asset already described is kept, the same file already described in another film is copied from there, and a send that failed is not retried unless the owner asks. When the description reports faces, the rights gate refuses the asset until the owner writes a consent note (backend/assets/rights.ts recordFacesConsent).
 * Inputs and outputs: a package, an asset id and options (client, switch, retry, clock) -> the updated record and what happened (cuts found or kept; description sent, kept, reused, off, failed or held after a failure; the facts of what was sent).
 * Used by: backend/assets/cli.ts (`aideos assets tag`), the studio asset routes in editor/vite.config.ts, the tagging tests.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getVideosDir } from "../videoPackageLoader";
import { buildSegmentPosters, CUT_METHOD, findCuts, frameSeconds, segmentsFromCuts } from "./cuts";
import { AssetRefusal } from "./limits";
import { readPreviewSetting, type PreviewSetting } from "./previewSetting";
import { buildTagSheet, checkTagSheet, chooseTagTiles, type TagSheetFacts, type TagTile } from "./previews";
import { assetFiles, assetIdSchema, parseAssetRecord, type AssetRecord, type AssetVision } from "./schema";
import { readAsset, updateAssetRecord } from "./store";
import { parseVisionReply, VISION_PROMPT_VERSION, visionPrompt, type VisionClient } from "./vision";

/** What the description step did. */
export type VisionOutcome = "sent" | "kept" | "reused" | "off" | "failed" | "held";

/** What one tagging run did and what it sent. */
export interface TagOutcome {
  record: AssetRecord;
  cuts: "found" | "kept";
  vision: VisionOutcome;
  /** The facts of the one sheet sent in this run, or null when nothing was sent. */
  sent: TagSheetFacts | null;
  /** Why the description failed (vision "failed") or is held (vision "held"). */
  error?: string;
}

/** What the caller may set. Every field has a default for real use; tests pass a fake client, a switch value and a clock. */
export interface TagOptions {
  /** The vision client, or a function that builds it only when a sheet is really sent (default: the agy client). */
  client?: VisionClient | (() => VisionClient | Promise<VisionClient>);
  /** The previews switch, or a function that reads it (default: the owner's setting file, read again right before sending). */
  previews?: boolean | (() => PreviewSetting);
  /** Send again although an earlier send of this file failed (the owner's explicit retry). */
  retry?: boolean;
  now?: () => Date;
  /** The folder of film packages searched for the same file already described (default: getVideosDir()). */
  videosDir?: string;
}

/** Tagging runs in this process, by file sha256, so two requests for the same clip never send it twice at once. */
const running = new Map<string, Promise<unknown>>();

// Reads the switch the caller chose: a fixed value, a reader, or the owner's file.
function previewsAllowed(option: TagOptions["previews"]): boolean {
  if (typeof option === "boolean") return option;
  return (option ?? readPreviewSetting)().allowed;
}

// Builds the vision client the caller chose, or the real agy client.
async function resolveClient(option: TagOptions["client"]): Promise<VisionClient> {
  if (typeof option === "function") return option();
  if (option) return option;
  const { agyVisionClient } = await import("./visionAgy.js");
  return agyVisionClient();
}

/** True when a record already holds a description of exactly its own file made with the current prompt. */
export function hasCurrentVision(record: AssetRecord): boolean {
  return record.vision !== undefined && record.vision.assetSha256 === record.sha256 && record.vision.promptVersion === VISION_PROMPT_VERSION;
}

/** True when the record's previews report faces and no consent note for this exact file exists yet. */
export function needsFacesConsent(record: AssetRecord): boolean {
  return hasCurrentVision(record) && (record.vision as AssetVision).faces > 0 && !(record.facesConsent && record.facesConsent.sha256 === record.sha256);
}

/** Looks through the other film packages for the same file (same id and sha256) already described with the current prompt. */
export function findDescribedTwin(record: AssetRecord, pkg: string, videosDir: string = getVideosDir()): { film: string; twin: AssetRecord } | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(videosDir, { withFileTypes: true });
  } catch {
    return null;
  }
  const own = path.resolve(pkg);
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const other = path.join(videosDir, entry.name);
    if (path.resolve(other) === own) continue;
    const file = path.join(other, assetFiles(record.id, record.extension, record.kind).record);
    if (!fs.existsSync(file)) continue;
    try {
      const twin = parseAssetRecord(fs.readFileSync(file, "utf8"), file);
      if (twin.sha256 === record.sha256 && hasCurrentVision(twin)) return { film: entry.name, twin };
    } catch {
      // A twin whose record cannot be read is simply not used.
    }
  }
  return null;
}

// Finds the cuts and segments of an asset (with a poster each) unless the record already has them from the same method.
async function ensureCuts(pkg: string, record: AssetRecord, now: () => Date): Promise<{ record: AssetRecord; found: boolean }> {
  if (record.cutScan?.method === CUT_METHOD && record.segments.length > 0) return { record, found: false };
  const files = assetFiles(record.id, record.extension, record.kind);
  if (record.kind === "image") {
    const next = updateAssetRecord(pkg, record.id, (current) => ({ ...current, cuts: [], cutScan: { method: CUT_METHOD, at: now().toISOString() }, segments: [{ in: 0, out: 0, poster: files.poster }] }));
    return { record: next, found: true };
  }
  const master = path.join(pkg, files.master);
  const { cuts, frameTimes } = await findCuts(master);
  const duration = record.master.durationSec;
  const spans = segmentsFromCuts(cuts, duration);
  // Posters are built in a fresh folder and swapped in whole, so a rescan never leaves an old poster behind.
  const target = path.join(pkg, files.segments);
  const staging = fs.mkdtempSync(path.join(pkg, files.folder, ".segments-"));
  try {
    const names = await buildSegmentPosters(master, staging, spans, frameTimes);
    const retired = `${target}.old-${process.pid}-${Date.now()}`;
    if (fs.existsSync(target)) fs.renameSync(target, retired);
    fs.renameSync(staging, target);
    fs.rmSync(retired, { recursive: true, force: true });
    const segments = spans.map((span, i) => ({ in: span.in, out: span.out, poster: `${files.segments}/${names[i]}` }));
    const next = updateAssetRecord(pkg, record.id, (current) => ({ ...current, cuts, cutScan: { method: CUT_METHOD, at: now().toISOString() }, segments }));
    return { record: next, found: true };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

// Writes the preview sheet of an asset and returns its bytes, facts and tiles. A still image sends its existing small sheet.
async function prepareSheet(pkg: string, record: AssetRecord): Promise<{ jpeg: Buffer; facts: TagSheetFacts; tiles: TagTile[] }> {
  const files = assetFiles(record.id, record.extension, record.kind);
  if (record.kind === "image") {
    const jpeg = fs.readFileSync(path.join(pkg, files.sheet));
    return { jpeg, facts: checkTagSheet(jpeg, 1), tiles: [{ frame: 0, seconds: 0, segment: 0 }] };
  }
  const master = path.join(pkg, files.master);
  const tiles = chooseTagTiles(record.segments, frameSeconds(master));
  const out = path.join(pkg, files.tagSheet);
  const temp = `${out}.${process.pid}.tmp.jpg`;
  try {
    await buildTagSheet(master, temp, tiles);
    fs.renameSync(temp, out);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  const jpeg = fs.readFileSync(out);
  return { jpeg, facts: checkTagSheet(jpeg, tiles.length), tiles };
}

// Runs the tagging pass once (callers go through tagAsset, which keeps one run per file at a time).
async function tagOnce(pkg: string, id: string, options: TagOptions): Promise<TagOutcome> {
  const now = options.now ?? (() => new Date());
  const start = readAsset(pkg, id);
  if (!start) throw new AssetRefusal("unknown-asset", `this film has no asset ${id}`);
  if (start.retired) throw new AssetRefusal("unknown-asset", `asset ${id} is retired (taken out of use), so it is not tagged`);
  const scanned = await ensureCuts(pkg, start, now);
  let record = scanned.record;
  const cuts = scanned.found ? "found" : "kept";

  if (hasCurrentVision(record)) return { record, cuts, vision: "kept", sent: null };
  if (!previewsAllowed(options.previews)) return { record, cuts, vision: "off", sent: null };

  const twin = findDescribedTwin(record, pkg, options.videosDir);
  if (twin) {
    const vision = twin.twin.vision as AssetVision;
    const sameSegments = twin.twin.segments.length === record.segments.length && twin.twin.segments.every((s, i) => s.in === record.segments[i].in && s.out === record.segments[i].out);
    record = updateAssetRecord(pkg, id, (current) => ({
      ...current,
      vision: { ...vision, reusedFrom: { film: twin.film, assetId: assetIdSchema.parse(twin.twin.id) } },
      tags: twin.twin.tags,
      segments: current.segments.map((segment, i) => {
        const line = sameSegments ? twin.twin.segments[i].description : undefined;
        const { description: _old, ...rest } = segment;
        return line ? { ...rest, description: line } : rest;
      }),
      visionAttempt: undefined,
    }));
    return { record, cuts, vision: "reused", sent: null };
  }

  if (record.visionAttempt && record.visionAttempt.assetSha256 === record.sha256 && !options.retry) {
    return { record, cuts, vision: "held", sent: null, error: `an earlier send failed (${record.visionAttempt.error}); it is sent again only when you ask` };
  }

  const sheet = await prepareSheet(pkg, record);
  // The owner may have switched previews off while the sheet was being made: read the switch again right before sending.
  if (!previewsAllowed(options.previews)) return { record, cuts, vision: "off", sent: null };
  const client = await resolveClient(options.client);
  const sentAt = now().toISOString();
  const sheetFacts = { sha256: hashBytes(sheet.jpeg), bytes: sheet.facts.bytes, width: sheet.facts.width, height: sheet.facts.height, tiles: sheet.facts.tiles };
  let result: ReturnType<typeof parseVisionReply>;
  try {
    const reply = await client.describeSheet({ jpeg: sheet.jpeg, width: sheet.facts.width, height: sheet.facts.height, tiles: sheet.facts.tiles }, visionPrompt(sheet.facts.tiles));
    result = parseVisionReply(reply, sheet.tiles);
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").slice(0, 480);
    record = updateAssetRecord(pkg, id, (current) => ({ ...current, visionAttempt: { at: sentAt, assetSha256: current.sha256, sheet: sheetFacts, error: message } }));
    return { record, cuts, vision: "failed", sent: sheet.facts, error: message };
  }
  record = updateAssetRecord(pkg, id, (current) => ({
    ...current,
    vision: {
      by: "model",
      client: client.name.slice(0, 40) || "client",
      model: client.model.slice(0, 80) || "model",
      promptVersion: VISION_PROMPT_VERSION,
      assetSha256: current.sha256,
      sheet: sheetFacts,
      sentAt,
      description: result.description,
      faces: result.faces,
      onScreenText: result.onScreenText,
      screen: result.screen,
      logos: result.logos,
      focus: result.focus,
    },
    tags: result.tags,
    segments: current.segments.map((segment, i) => {
      const { description: _old, ...rest } = segment;
      const line = result.segments.get(i);
      return line ? { ...rest, description: line } : rest;
    }),
    visionAttempt: undefined,
  }));
  return { record, cuts, vision: "sent", sent: sheet.facts };
}

// The sha256 hex of some bytes.
function hashBytes(bytes: Buffer): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

/**
 * Tags one asset: scene cuts and segments (local), then a description of its preview sheet when previews are on and the file was
 * never described. Two calls for the same file in this process run one after the other, so the second finds the first's result.
 */
export async function tagAsset(pkg: string, id: string, options: TagOptions = {}): Promise<TagOutcome> {
  const record = readAsset(pkg, id);
  if (!record) throw new AssetRefusal("unknown-asset", `this film has no asset ${id}`);
  const key = record.sha256;
  const before = running.get(key) ?? Promise.resolve();
  const run = before.catch(() => undefined).then(() => tagOnce(pkg, id, options));
  running.set(key, run);
  try {
    return await run;
  } finally {
    if (running.get(key) === run) running.delete(key);
  }
}

/** True while this process is tagging the file with this sha256 (for the Studio's busy state). */
export function isTagging(sha256: string): boolean {
  return running.has(sha256);
}
