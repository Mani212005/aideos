/**
 * File Description: Persistent store and brief generator for the per-shape storyboard step between voice and filming (<film>/storyboard/gate.json and <film>/storyboard/<format>/storyboard.json + frames/). Keeps wide and tall storyboards separate, enforces byte-for-byte preservation of uncommented frames on revision, detects stale frames when script or voice changes, and gates owner-only approval/skip actions.
 * Inputs and outputs: film id, format, SVG frames or owner actions -> atomic storyboard files on disk, stale-frame reports, and binding brief text for makers.
 * Used by: backend/team/storyboardStop.ts, backend/mcp/storyboardTools.ts, backend/server/routes/storyboard.ts, backend/server/routes/projects.ts, backend/filmContext.ts, backend/team/jobPrompt.ts, backend/studioChat/prompt.ts.
 */

import { pictureDirection } from "../pictures/trace/look";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { boundTheme, boundThemeName, filmAccent } from "../../src/projectTheme";
import { TYPEFACES } from "../../src/dl/tokens";
import {
  buildStoryboardSlots,
  formatOrderRanges,
  missingStoryboardOrders,
  plainStoryboardError,
} from "../../src/storyboard/storyboardSlots";
import {
  MAX_STORYBOARD_COMMENT_CHARS,
  MAX_STORYBOARD_FRAMES,
  STORYBOARD_DIMENSIONS,
  STORYBOARD_SKIP_AFTER_FAILURES,
  type StoryboardDoc,
  type StoryboardFormat,
  type StoryboardFrame,
  type StoryboardPin,
  type StoryboardPlannedScene,
  type StoryboardStaleInfo,
} from "../../src/storyboard/storyboardTypes";
import { traceBus } from "../agentBridge/traceBus";
import { formatDurationSec } from "../formatDurationSec";
import { writeFileAtomic, writeJsonAtomic } from "../fsAtomic";
import { readScriptText } from "../narrationLog";
import { packageDir, readPackageFilm } from "../pipeline/filmStore";
import { readReelFilm } from "../reelCut/store";
import { sha256Hex } from "../sha256";
import { scriptLines } from "../storyScript";
import { isSafeId, resolveInside } from "../studioRequest";
import { ownerStoryboardFilePath, readOwnerStoryboard } from "./ownerStoryboard";
import { renderStoryboardSvg } from "./svgRaster";

const SAFE_FRAME_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const SAFE_DRAWN_FILE = /^[a-z0-9][a-z0-9-]{0,47}\.(?:png|svg)$/;
const WORDS_PER_SEC_ESTIMATE = 2.5;
const STALE_TIMING_DRIFT_SEC = 1.5;

/** Refusal thrown for invalid storyboard operations, with HTTP status and plain message. */
export class StoryboardRefusal extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "StoryboardRefusal";
    this.status = status;
  }
}

const pinSchema = z.object({
  x: z.number().min(0).max(100),
  y: z.number().min(0).max(100),
});

const commentSchema = z.object({
  text: z.string().min(1).max(MAX_STORYBOARD_COMMENT_CHARS),
  pin: pinSchema.optional(),
  at: z.string(),
});

const frameSchema = z.object({
  id: z.string().regex(SAFE_FRAME_ID),
  order: z.number().int().min(1),
  source: z.enum(["drawn", "owner"]),
  scriptLine: z.string(),
  fromSec: z.number().min(0),
  toSec: z.number().min(0),
  svgFile: z.string().regex(SAFE_DRAWN_FILE).optional(),
  imageFile: z.string().min(1),
  sha256: z.string().min(1),
  round: z.number().int().min(1),
  styleReference: z.boolean().optional(),
  comment: commentSchema.optional(),
});

const docSchema = z.object({
  version: z.literal(1),
  format: z.enum(["long", "reel"]),
  state: z.enum(["idle", "drawing", "review", "revising", "approved", "skipped", "failed"]),
  round: z.number().int().min(1),
  plannedCount: z.number().int().min(1).optional(),
  pendingRevisionIds: z.array(z.string()).optional(),
  scriptRev: z.string(),
  voiceRev: z.string(),
  failures: z.number().int().min(0),
  error: z.string().optional(),
  decidedAt: z.string().optional(),
  updatedAt: z.string(),
  frames: z.array(frameSchema),
});

const gateSchema = z.object({
  version: z.literal(1),
  enabled: z.boolean(),
  createdAt: z.string(),
});

interface WordStamp {
  word?: string;
  text?: string;
  startSec?: number;
  endSec?: number;
  start?: number;
  end?: number;
}

/** One timed line from the script and voice (or script estimate when voice is off). */
interface StoryboardMoment {
  index: number;
  text: string;
  fromSec: number;
  toSec: number;
}

function shapeDir(filmId: string, format: StoryboardFormat): string {
  if (!isSafeId(filmId)) throw new StoryboardRefusal(400, `"${filmId}" is not a valid film id.`);
  return path.join(packageDir(filmId), "storyboard", format);
}

function storyboardFile(filmId: string, format: StoryboardFormat): string {
  return path.join(shapeDir(filmId, format), "storyboard.json");
}

function framesDir(filmId: string, format: StoryboardFormat): string {
  return path.join(shapeDir(filmId, format), "frames");
}

function gateFile(filmId: string): string {
  return path.join(packageDir(filmId), "storyboard", "gate.json");
}

/** Marks a newly started film so it pauses at the storyboard review step before filming. */
export function enableStoryboardGate(filmId: string): void {
  if (!isSafeId(filmId)) throw new StoryboardRefusal(400, `"${filmId}" is not a valid film id.`);
  writeJsonAtomic(gateFile(filmId), {
    version: 1,
    enabled: true,
    createdAt: new Date().toISOString(),
  });
}

/** Marks a newly started film in Auto mode so it runs past the storyboard stop straight to Export. */
export function disableStoryboardGate(filmId: string): void {
  if (!isSafeId(filmId)) throw new StoryboardRefusal(400, `"${filmId}" is not a valid film id.`);
  writeJsonAtomic(gateFile(filmId), {
    version: 1,
    enabled: false,
    createdAt: new Date().toISOString(),
  });
}

/** True only for films started after this feature that are not raw-clip films. */
export function hasStoryboardGate(filmId: string): boolean {
  if (!isSafeId(filmId)) return false;
  const pkg = packageDir(filmId);
  if (fs.existsSync(path.join(pkg, "raw-clip", "cutlist.json"))) return false;
  try {
    const raw = JSON.parse(fs.readFileSync(gateFile(filmId), "utf8")) as unknown;
    const parsed = gateSchema.safeParse(raw);
    return parsed.success && parsed.data.enabled === true;
  } catch {
    return false;
  }
}

// Reads the script text for the requested shape (reel/script.md falls back to script.md).
function shapeScriptText(filmId: string, format: StoryboardFormat): string {
  const pkg = packageDir(filmId);
  if (format === "reel") {
    const reelScript = readScriptText(path.join(pkg, "reel"));
    if (reelScript.trim()) return reelScript;
  }
  return readScriptText(pkg);
}

// Reads real voice word stamps for the requested shape, or empty when no voice exists.
function readVoiceWords(filmId: string, format: StoryboardFormat): WordStamp[] {
  const pkg = packageDir(filmId);
  const candidates =
    format === "reel"
      ? [path.join(pkg, "reel", "voiceover_words.json"), path.join(pkg, "voiceover_words.json")]
      : [path.join(pkg, "voiceover_words.json")];
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
      if (Array.isArray(raw)) return raw as WordStamp[];
      if (raw && typeof raw === "object" && Array.isArray((raw as { words?: unknown }).words)) {
        return (raw as { words: WordStamp[] }).words;
      }
    } catch {
      // Ignore corrupt word timing file and fall back to script estimate.
    }
  }
  return [];
}

function normalizeWords(text: string): string[] {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]+/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function wordStart(w: WordStamp): number {
  return typeof w.startSec === "number" ? w.startSec : typeof w.start === "number" ? w.start : 0;
}

function wordEnd(w: WordStamp): number {
  return typeof w.endSec === "number" ? w.endSec : typeof w.end === "number" ? w.end : wordStart(w) + 0.35;
}

/** Computes current script revision, voice timing revision, and timed lines for a shape. */
export function storyboardTimingState(
  filmId: string,
  format: StoryboardFormat,
): { scriptRev: string; voiceRev: string; moments: StoryboardMoment[]; hasVoiceTiming: boolean } {
  const script = shapeScriptText(filmId, format);
  const scriptRev = sha256Hex(script).slice(0, 16);
  const lines = scriptLines(script);
  const words = readVoiceWords(filmId, format);

  if (words.length > 0 && lines.length > 0) {
    const moments: StoryboardMoment[] = [];
    let cursor = 0;
    const lastWordEnd = wordEnd(words[words.length - 1]);
    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i].trim();
      const count = Math.max(1, normalizeWords(lineText).length);
      const startIdx = Math.min(cursor, words.length - 1);
      const endIdx = i === lines.length - 1 ? words.length - 1 : Math.min(words.length - 1, Math.max(startIdx, cursor + count - 1));
      const fromSec = Number(wordStart(words[startIdx]).toFixed(2));
      const toSec = Number(Math.max(fromSec + 0.5, i === lines.length - 1 ? lastWordEnd : wordEnd(words[endIdx])).toFixed(2));
      moments.push({ index: i + 1, text: lineText, fromSec, toSec });
      cursor = Math.min(words.length, endIdx + 1);
    }
    const voiceRev = sha256Hex(JSON.stringify(moments.map((m) => [m.fromSec, m.toSec, m.text]))).slice(0, 16);
    return { scriptRev, voiceRev, moments, hasVoiceTiming: true };
  }

  // Fallback: voice-off or unvoiced film timed deterministically by script word count (or shot durations).
  const film = format === "reel" ? (readReelFilm(filmId) ?? readPackageFilm(filmId)) : readPackageFilm(filmId);
  const moments: StoryboardMoment[] = [];
  let t = 0;
  if (lines.length > 0) {
    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i].trim();
      const wordCount = Math.max(2, normalizeWords(lineText).length);
      const dur = Number(Math.max(2, wordCount / WORDS_PER_SEC_ESTIMATE).toFixed(2));
      moments.push({ index: i + 1, text: lineText, fromSec: Number(t.toFixed(2)), toSec: Number((t + dur).toFixed(2)) });
      t += dur;
    }
  } else if (film?.shots?.length) {
    for (let i = 0; i < film.shots.length; i++) {
      const shot = film.shots[i];
      const text = shot.scriptText?.trim() || shot.ch || `Scene ${i + 1}`;
      moments.push({ index: i + 1, text, fromSec: Number(t.toFixed(2)), toSec: Number((t + shot.dur).toFixed(2)) });
      t += shot.dur;
    }
  }
  const voiceRev = sha256Hex(`script-timed:${JSON.stringify(moments)}`).slice(0, 16);
  return { scriptRev, voiceRev, moments, hasVoiceTiming: false };
}

/** Returns the film's planned scenes in 1-based order for filling empty storyboard slots and briefs. */
export function plannedStoryboardScenes(filmId: string, format: StoryboardFormat): StoryboardPlannedScene[] {
  const { moments } = storyboardTimingState(filmId, format);
  return moments.map((m) => ({
    order: m.index,
    scriptLine: m.text,
    fromSec: m.fromSec,
    toSec: m.toSec,
  }));
}

/** Reads a film shape's persisted storyboard document, or null when none exists yet. */
export function readStoryboard(filmId: string, format: StoryboardFormat): StoryboardDoc | null {
  if (!isSafeId(filmId)) return null;
  const file = storyboardFile(filmId, format);
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    const parsed = docSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function saveStoryboardDoc(filmId: string, doc: StoryboardDoc): StoryboardDoc {
  const next: StoryboardDoc = {
    ...doc,
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(storyboardFile(filmId, doc.format), next);
  traceBus.notifyStoryboardChanged(filmId, doc.format);
  return next;
}

/** Resolves a storyboard frame's image file safely (supporting both drawn PNGs and owner pictures). */
export function storyboardFrameImagePath(filmId: string, format: StoryboardFormat, file: string): string | null {
  if (!isSafeId(filmId) || !file) return null;
  if (SAFE_DRAWN_FILE.test(file)) {
    const target = resolveInside(framesDir(filmId, format), file);
    if (target && fs.existsSync(target)) return target;
  }
  return ownerStoryboardFilePath(filmId, file);
}

/** Starts or resets a storyboard drawing pass while preserving failure counts. */
export function beginStoryboardDraw(
  filmId: string,
  format: StoryboardFormat,
  plannedCount?: number,
): StoryboardDoc {
  const existing = readStoryboard(filmId, format);
  const { scriptRev, voiceRev } = storyboardTimingState(filmId, format);
  const isRevising = existing?.state === "revising" && Boolean(existing.pendingRevisionIds?.length);
  const doc: StoryboardDoc = {
    version: 1,
    format,
    state: isRevising ? "revising" : "drawing",
    round: existing?.round ?? 1,
    ...(plannedCount ? { plannedCount } : existing?.plannedCount ? { plannedCount: existing.plannedCount } : {}),
    ...(isRevising && existing?.pendingRevisionIds ? { pendingRevisionIds: existing.pendingRevisionIds } : {}),
    scriptRev,
    voiceRev,
    failures: existing?.failures ?? 0,
    updatedAt: new Date().toISOString(),
    frames: existing?.frames ?? [],
  };
  return saveStoryboardDoc(filmId, doc);
}

export interface WriteStoryboardFrameInput {
  id: string;
  order: number;
  scriptLine: string;
  fromSec: number;
  toSec: number;
  source: "drawn" | "owner";
  svg?: string;
  ownerFile?: string;
  plannedCount?: number;
  styleReference?: boolean;
}

/** Validates, rasterizes (for drawn frames), and saves one storyboard frame atomically. */
export async function writeStoryboardFrame(
  filmId: string,
  format: StoryboardFormat,
  input: WriteStoryboardFrameInput,
): Promise<{ doc: StoryboardDoc; frame: StoryboardFrame }> {
  if (!SAFE_FRAME_ID.test(input.id)) {
    throw new StoryboardRefusal(400, `"${input.id}" is not a valid storyboard frame id (use lowercase letters, digits, dashes).`);
  }
  if (!Number.isInteger(input.order) || input.order < 1 || input.order > MAX_STORYBOARD_FRAMES) {
    throw new StoryboardRefusal(400, `Picture order must be between 1 and ${MAX_STORYBOARD_FRAMES}.`);
  }
  if (input.toSec < input.fromSec) {
    throw new StoryboardRefusal(400, `End time (${input.toSec}s) cannot be before start time (${input.fromSec}s).`);
  }

  let doc = readStoryboard(filmId, format);
  const timing = storyboardTimingState(filmId, format);
  if (!doc || doc.state === "idle" || doc.state === "failed") {
    doc = beginStoryboardDraw(filmId, format, input.plannedCount);
  }
  if (doc.state === "approved" || doc.state === "skipped") {
    throw new StoryboardRefusal(409, "This storyboard is already finalized. Wait for the owner to request changes.");
  }

  // Enforce strict byte-for-byte lock on untouched frames during a revision round.
  if (doc.state === "revising") {
    const allowed = doc.pendingRevisionIds ?? [];
    if (!allowed.includes(input.id)) {
      throw new StoryboardRefusal(
        409,
        `Picture "${input.id}" was not commented on and must stay untouched. Only redraw: ${allowed.join(", ")}.`,
      );
    }
    const atOrder = doc.frames.find((f) => f.order === input.order && f.id !== input.id);
    if (atOrder && !allowed.includes(atOrder.id)) {
      throw new StoryboardRefusal(
        409,
        `Picture ${input.order} ("${atOrder.id}") was not commented on and must stay untouched.`,
      );
    }
  }

  let frame: StoryboardFrame;
  if (input.source === "owner") {
    const ownerManifest = readOwnerStoryboard(filmId);
    const matched = ownerManifest?.items.find((item) => item.file === input.ownerFile);
    const ownerPath = matched ? ownerStoryboardFilePath(filmId, matched.file) : null;
    if (!matched || !ownerPath) {
      throw new StoryboardRefusal(400, `Owner storyboard picture "${input.ownerFile ?? ""}" was not found.`);
    }
    const bytes = fs.readFileSync(ownerPath);
    frame = {
      id: input.id,
      order: input.order,
      source: "owner",
      scriptLine: input.scriptLine.trim(),
      fromSec: Number(input.fromSec.toFixed(2)),
      toSec: Number(input.toSec.toFixed(2)),
      imageFile: matched.file,
      sha256: sha256Hex(bytes),
      round: doc.round,
      ...(input.styleReference ? { styleReference: true } : {}),
    };
  } else {
    if (!input.svg || !input.svg.trim()) {
      throw new StoryboardRefusal(400, "Drawn storyboard frames require SVG markup.");
    }
    const rendered = await renderStoryboardSvg(input.svg, format);
    const dir = framesDir(filmId, format);
    fs.mkdirSync(dir, { recursive: true });
    const svgFile = `${input.id}.svg`;
    const pngFile = `${input.id}.png`;
    const svgPath = resolveInside(dir, svgFile);
    const pngPath = resolveInside(dir, pngFile);
    if (!svgPath || !pngPath) {
      throw new StoryboardRefusal(400, "Invalid storyboard frame path.");
    }
    writeFileAtomic(svgPath, input.svg);
    writeFileAtomic(pngPath, rendered.png);
    frame = {
      id: input.id,
      order: input.order,
      source: "drawn",
      scriptLine: input.scriptLine.trim(),
      fromSec: Number(input.fromSec.toFixed(2)),
      toSec: Number(input.toSec.toFixed(2)),
      svgFile,
      imageFile: pngFile,
      sha256: rendered.sha256,
      round: doc.round,
      ...(input.styleReference ? { styleReference: true } : {}),
    };
  }

  const nextFrames = [...doc.frames.filter((f) => f.id !== frame.id && f.order !== frame.order), frame].sort(
    (a, b) => a.order - b.order,
  );
  const nextDoc = saveStoryboardDoc(filmId, {
    ...doc,
    ...(input.plannedCount ? { plannedCount: input.plannedCount } : {}),
    scriptRev: timing.scriptRev,
    voiceRev: timing.voiceRev,
    frames: nextFrames,
  });
  return { doc: nextDoc, frame };
}

/** Marks the current drawing or revision pass complete so the owner can review the sheet. */
export function finishStoryboardDraw(filmId: string, format: StoryboardFormat): StoryboardDoc {
  const doc = readStoryboard(filmId, format);
  if (!doc || doc.frames.length === 0) {
    throw new StoryboardRefusal(400, "Draw at least one storyboard picture before finishing.");
  }
  if (doc.state === "revising") {
    const missing = (doc.pendingRevisionIds ?? []).filter((id) => {
      const frame = doc.frames.find((f) => f.id === id);
      return !frame || frame.round < doc.round;
    });
    if (missing.length > 0) {
      throw new StoryboardRefusal(
        409,
        `These requested pictures have not been redrawn yet: ${missing.join(", ")}. Redraw each one first.`,
      );
    }
  }
  const timing = storyboardTimingState(filmId, format);
  const nextDoc: StoryboardDoc = {
    ...doc,
    state: "review",
    scriptRev: timing.scriptRev,
    voiceRev: timing.voiceRev,
    updatedAt: new Date().toISOString(),
    frames: doc.frames.map((frame, i) => ({ ...frame, order: i + 1 })),
  };
  delete nextDoc.pendingRevisionIds;
  delete nextDoc.error;
  return saveStoryboardDoc(filmId, nextDoc);
}

/** Records a failed storyboard drawing attempt and increments the failure counter. */
export function recordStoryboardFailure(filmId: string, format: StoryboardFormat, message: string): StoryboardDoc {
  const existing = readStoryboard(filmId, format);
  const timing = storyboardTimingState(filmId, format);
  const next: StoryboardDoc = {
    version: 1,
    format,
    state: "failed",
    round: existing?.round ?? 1,
    ...(existing?.plannedCount ? { plannedCount: existing.plannedCount } : {}),
    ...(existing?.pendingRevisionIds?.length ? { pendingRevisionIds: existing.pendingRevisionIds } : {}),
    scriptRev: existing?.scriptRev ?? timing.scriptRev,
    voiceRev: existing?.voiceRev ?? timing.voiceRev,
    failures: (existing?.failures ?? 0) + 1,
    error: plainStoryboardError(message),
    updatedAt: new Date().toISOString(),
    frames: existing?.frames ?? [],
  };
  return saveStoryboardDoc(filmId, next);
}

/**
 * Transitions an active storyboard draw or revision to "failed" once nothing is working any more.
 * Returns null if the storyboard is not currently in "drawing" or "revising" (idempotent).
 */
export function interruptStoryboardDraw(
  filmId: string,
  format: StoryboardFormat,
  message: string,
  options: { countFailure?: boolean } = {},
): StoryboardDoc | null {
  const existing = readStoryboard(filmId, format);
  if (!existing || (existing.state !== "drawing" && existing.state !== "revising")) return null;
  const next: StoryboardDoc = {
    ...existing,
    state: "failed",
    failures: existing.failures + (options.countFailure === false ? 0 : 1),
    error: plainStoryboardError(message),
    updatedAt: new Date().toISOString(),
  };
  return saveStoryboardDoc(filmId, next);
}

/** Builds plain retry instructions that preserve safe pictures and ask only for the missing ones. */
export function retryStoryboardInstructions(
  filmId: string,
  format: StoryboardFormat,
  options: { solo?: boolean } = {},
): string {
  const shapeLabel = format === "reel" ? "the Short" : "the wide film";
  const solo = options.solo === true;
  const doc = readStoryboard(filmId, format);
  if (doc?.pendingRevisionIds?.length) {
    const ids = doc.pendingRevisionIds.join(", ");
    return `Resume redrawing ONLY the requested storyboard ${doc.pendingRevisionIds.length === 1 ? "picture" : "pictures"} (${ids}) for ${shapeLabel}${solo ? "" : " with the pictures job"}, keeping every other picture untouched, then call aideos_finish_storyboard.`;
  }
  const plannedScenes = plannedStoryboardScenes(filmId, format);
  const frames = doc?.frames ?? [];
  if (frames.length === 0) {
    return `Draw the storyboard for ${shapeLabel}${solo ? "" : " with the pictures job"}.`;
  }
  const slots = buildStoryboardSlots({
    state: "drawing",
    frames,
    plannedCount: doc?.plannedCount,
    plannedScenes,
  });
  const safeOrders = slots.filter((s) => s.kind === "frame").map((s) => s.order);
  const missing = missingStoryboardOrders(slots);
  const safeRange = formatOrderRanges(safeOrders);
  if (missing.length > 0) {
    const drawPart = solo
      ? `Draw only the ${missing.length} missing ${missing.length === 1 ? "picture" : "pictures"} (${missing.join(", ")}) for ${shapeLabel}, then call aideos_finish_storyboard.`
      : `Give ONLY the pictures job to draw the ${missing.length} missing ${missing.length === 1 ? "picture" : "pictures"} (${missing.join(", ")}) for ${shapeLabel}, then call aideos_finish_storyboard.`;
    return `Keep the ${safeOrders.length} saved storyboard ${safeOrders.length === 1 ? "picture" : "pictures"} (${safeRange}) untouched. ${drawPart}`;
  }
  const checkPart = solo
    ? "Check them and call aideos_finish_storyboard."
    : "Give ONLY the pictures job to check them and call aideos_finish_storyboard.";
  return `All ${safeOrders.length} storyboard pictures (${safeRange}) for ${shapeLabel} are already saved. ${checkPart}`;
}

/** Owner-only: saves or removes a comment (with optional pin) on one storyboard picture. */
export function setStoryboardComment(
  filmId: string,
  format: StoryboardFormat,
  frameId: string,
  text: string,
  pin?: StoryboardPin | null,
): StoryboardDoc {
  const doc = readStoryboard(filmId, format);
  if (!doc) throw new StoryboardRefusal(404, "There is no storyboard for this film yet.");
  if (doc.state === "drawing" || doc.state === "revising") {
    throw new StoryboardRefusal(409, "Wait until the pictures finish drawing before commenting.");
  }
  const idx = doc.frames.findIndex((f) => f.id === frameId);
  if (idx < 0) throw new StoryboardRefusal(404, `Picture "${frameId}" was not found.`);
  const trimmed = text.trim();
  const nextFrames = doc.frames.map((frame, i) => {
    if (i !== idx) return frame;
    if (!trimmed) {
      const rest = { ...frame };
      delete rest.comment;
      return rest;
    }
    const cleanPin =
      pin && Number.isFinite(pin.x) && Number.isFinite(pin.y)
        ? { x: Math.max(0, Math.min(100, Number(pin.x.toFixed(2)))), y: Math.max(0, Math.min(100, Number(pin.y.toFixed(2)))) }
        : undefined;
    return {
      ...frame,
      comment: {
        text: trimmed.slice(0, MAX_STORYBOARD_COMMENT_CHARS),
        ...(cleanPin ? { pin: cleanPin } : {}),
        at: new Date().toISOString(),
      },
    };
  });
  return saveStoryboardDoc(filmId, { ...doc, frames: nextFrames });
}

/** Owner-only: starts a targeted revision round for ONLY the commented pictures. */
export function requestStoryboardRevision(
  filmId: string,
  format: StoryboardFormat,
): { doc: StoryboardDoc; commented: StoryboardFrame[] } {
  const doc = readStoryboard(filmId, format);
  if (!doc) throw new StoryboardRefusal(404, "There is no storyboard for this film yet.");
  const commented = doc.frames.filter((f) => Boolean(f.comment?.text.trim()));
  if (commented.length === 0) {
    throw new StoryboardRefusal(400, "Add a comment on at least one picture first.");
  }
  const next: StoryboardDoc = {
    ...doc,
    state: "revising",
    round: doc.round + 1,
    pendingRevisionIds: commented.map((f) => f.id),
    updatedAt: new Date().toISOString(),
  };
  delete next.error;
  return { doc: saveStoryboardDoc(filmId, next), commented };
}

/** Owner-only: approves the storyboard so filming may begin. */
export function approveStoryboard(filmId: string, format: StoryboardFormat): StoryboardDoc {
  const doc = readStoryboard(filmId, format);
  if (!doc || doc.frames.length === 0) {
    throw new StoryboardRefusal(409, "There is no finished storyboard to approve yet.");
  }
  if (doc.state === "drawing" || doc.state === "revising") {
    throw new StoryboardRefusal(409, "Wait until the storyboard finishes drawing before approving.");
  }
  const next: StoryboardDoc = {
    ...doc,
    state: "approved",
    decidedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  delete next.pendingRevisionIds;
  delete next.error;
  return saveStoryboardDoc(filmId, next);
}

/** Owner-only: skips the storyboard step after drawing has failed at least twice. */
export function skipStoryboard(filmId: string, format: StoryboardFormat): StoryboardDoc {
  const doc = readStoryboard(filmId, format);
  if (!doc || doc.failures < STORYBOARD_SKIP_AFTER_FAILURES) {
    throw new StoryboardRefusal(
      409,
      `You can make the film without a storyboard only after drawing fails ${STORYBOARD_SKIP_AFTER_FAILURES} times.`,
    );
  }
  const next: StoryboardDoc = {
    ...doc,
    state: "skipped",
    decidedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  delete next.pendingRevisionIds;
  delete next.error;
  return saveStoryboardDoc(filmId, next);
}

/** Owner-only: retries drawing after a failure (keeps the failure count), or starts drawing on an empty board. */
export function retryStoryboard(filmId: string, format: StoryboardFormat): StoryboardDoc {
  if (!hasStoryboardGate(filmId)) enableStoryboardGate(filmId);
  const doc = readStoryboard(filmId, format);
  const timing = storyboardTimingState(filmId, format);
  const next: StoryboardDoc = {
    version: 1,
    format,
    state: doc?.pendingRevisionIds?.length ? "revising" : "drawing",
    round: doc?.round ?? 1,
    ...(doc?.plannedCount ? { plannedCount: doc.plannedCount } : {}),
    ...(doc?.pendingRevisionIds?.length ? { pendingRevisionIds: doc.pendingRevisionIds } : {}),
    scriptRev: timing.scriptRev,
    voiceRev: timing.voiceRev,
    failures: doc?.failures ?? 0,
    updatedAt: new Date().toISOString(),
    frames: doc?.frames ?? [],
  };
  return saveStoryboardDoc(filmId, next);
}

// Formats picture numbers into a natural sentence: "Picture 3", "Pictures 2 and 5", "Pictures 1, 3 and 4".
function formatPictureNumbers(nums: number[]): string {
  if (nums.length === 1) return `Picture ${nums[0]}`;
  if (nums.length === 2) return `Pictures ${nums[0]} and ${nums[1]}`;
  return `Pictures ${nums.slice(0, -1).join(", ")} and ${nums[nums.length - 1]}`;
}

/** Checks whether script or voice changes made any storyboard pictures out of date without deleting anything. */
export function detectStaleFrames(filmId: string, format: StoryboardFormat, doc: StoryboardDoc): StoryboardStaleInfo | undefined {
  if (doc.frames.length === 0) return undefined;
  const live = storyboardTimingState(filmId, format);
  const scriptChanged = live.scriptRev !== doc.scriptRev;
  const voiceChanged = live.voiceRev !== doc.voiceRev;
  if (!scriptChanged && !voiceChanged) return undefined;

  const liveNorm = live.moments.map((m) => ({
    ...m,
    norm: normalizeWords(m.text).join(" "),
  }));

  const staleNums: number[] = [];
  const staleIds: string[] = [];

  for (const frame of doc.frames) {
    const fNorm = normalizeWords(frame.scriptLine).join(" ");
    if (!fNorm) continue;
    const match = liveNorm.find(
      (m) => m.norm === fNorm || (fNorm.length >= 12 && (m.norm.includes(fNorm) || fNorm.includes(m.norm))),
    );
    const drifted =
      !match ||
      Math.abs(match.fromSec - frame.fromSec) > STALE_TIMING_DRIFT_SEC ||
      Math.abs(match.toSec - frame.toSec) > STALE_TIMING_DRIFT_SEC;
    if (drifted) {
      staleNums.push(frame.order);
      staleIds.push(frame.id);
    }
  }

  const whatChanged = scriptChanged && voiceChanged ? "The script and voice changed." : scriptChanged ? "The script changed." : "The voice timing changed.";
  const fitVerb = staleNums.length === 1 ? "fits" : "fit";
  const detail =
    staleNums.length > 0
      ? `${whatChanged} ${formatPictureNumbers(staleNums)} no longer ${fitVerb} the current words or timing. Nothing was removed.`
      : `${whatChanged} Check the pictures to make sure they still fit. Nothing was removed.`;

  return {
    changed: true,
    frameNumbers: staleNums,
    frameIds: staleIds,
    message: detail,
  };
}

/** Drawing brief for the maker when drawing or revising a shape's storyboard. */
export function storyboardBriefText(filmId: string, format: StoryboardFormat): string {
  const film = format === "reel" ? (readReelFilm(filmId) ?? readPackageFilm(filmId)) : readPackageFilm(filmId);
  const title = film?.title ?? filmId;
  const { width, height } = STORYBOARD_DIMENSIONS[format];
  const shapeLabel = format === "reel" ? `tall 9:16 Short (${width}x${height})` : `wide 16:9 film (${width}x${height})`;
  const chosenTheme = film ? boundTheme(film) : null;
  const accent = film ? filmAccent(film) : "#a63d2f";
  const themeLine = chosenTheme
    ? `Theme: "${boundThemeName(chosenTheme.background)}" with accent ${chosenTheme.accent}.`
    : `Accent colour: ${accent}.`;
  const timing = storyboardTimingState(filmId, format);
  const momentsText =
    timing.moments.length > 0
      ? timing.moments
          .map((m) => `- ${m.index}. [${formatDurationSec(m.fromSec)} - ${formatDurationSec(m.toSec)}] (${m.fromSec}s..${m.toSec}s): "${m.text}"`)
          .join("\n")
      : "- (No script lines yet; illustrate the core idea of the film.)";

  const owner = readOwnerStoryboard(filmId);
  const ownerSection =
    owner && owner.items.length > 0
      ? `\n\n## The owner's own pictures\nThe owner gave these pictures for the film. Place each picture at the moment where it fits the narration (or in the order the owner asked for) using source: "owner" and its ownerFile, and draw new SVG pictures for the other scenes:\n${owner.items.map((item) => `- ${item.order}. ownerFile: "${item.file}" (${item.name})`).join("\n")}`
      : "";

  const doc = readStoryboard(filmId, format);
  const revisionSection =
    doc?.state === "revising" && doc.pendingRevisionIds?.length
      ? `\n\n## Requested changes (revision round ${doc.round})\nONLY redraw the pictures listed below. Never rewrite any other picture - untouched pictures are locked byte for byte:\n${doc.frames
          .filter((f) => doc.pendingRevisionIds?.includes(f.id))
          .map((f) => {
            const pinText = f.comment?.pin ? ` (pointed at ${Math.round(f.comment.pin.x)}% from left, ${Math.round(f.comment.pin.y)}% from top)` : "";
            return `- Picture ${f.order} (id: "${f.id}", ${f.fromSec}s..${f.toSec}s, line: "${f.scriptLine}"): owner asked "${f.comment?.text ?? ""}"${pinText}`;
          })
          .join("\n")}`
      : "";

  let missingSection = "";
  if (doc && doc.frames.length > 0 && doc.state !== "revising" && doc.state !== "approved" && doc.state !== "skipped") {
    const plannedScenes = timing.moments.map((m) => ({
      order: m.index,
      scriptLine: m.text,
      fromSec: m.fromSec,
      toSec: m.toSec,
    }));
    const slots = buildStoryboardSlots({
      state: "drawing",
      frames: doc.frames,
      plannedCount: doc.plannedCount,
      plannedScenes,
    });
    const safeOrders = slots.filter((s) => s.kind === "frame").map((s) => s.order);
    const missingSlots = slots.filter((s): s is Extract<typeof s, { kind: "empty" }> => s.kind === "empty");
    if (missingSlots.length > 0) {
      const missingList = missingSlots
        .map((s) => {
          const timeText =
            typeof s.fromSec === "number" && typeof s.toSec === "number"
              ? ` [${formatDurationSec(s.fromSec)} - ${formatDurationSec(s.toSec)}] (${s.fromSec}s..${s.toSec}s)`
              : "";
          return `- Picture ${s.order}${timeText}: ${s.scriptLine ? `"${s.scriptLine}"` : "(missing scene)"}`;
        })
        .join("\n");
      missingSection = `\n\n## Already safe (do not redraw)\nPictures ${formatOrderRanges(safeOrders)} are already saved. Keep them untouched.\n\n## Missing pictures to draw now\nDraw ONLY these ${missingSlots.length} missing ${missingSlots.length === 1 ? "picture" : "pictures"}, then call \`aideos_finish_storyboard\`:\n${missingList}`;
    }
  }

  const safeNote =
    format === "reel"
      ? "Keep the main subject inside x 60..660, y 140..1020 (clear of the bottom caption band and edges)."
      : "Keep the main subject inside x 80..1200, y 60..580 (clear of the bottom caption band and edges).";

  const direction = pictureDirection(film?.production?.brand);
  return `# Storyboard Brief: ${title} (${filmId}, ${shapeLabel})${direction ? "\n\n" + direction : ""}

## Goal
Draw one clear, visual storyboard picture for each important moment of the script (usually 6 to 16 pictures). Call \`aideos_write_storyboard_frame\` for each picture in order, then call \`aideos_finish_storyboard\` and stop so the owner can review the sheet.

## Visual & quality rules (enforced automatically)
- Shape: exact \`viewBox="0 0 ${width} ${height}"\` for this ${shapeLabel}.
- One clear visual idea per picture.
- ${themeLine} Fonts: ${TYPEFACES.join(", ")}.
- Big, bold shapes and labels readable at a quarter of the width (minimum font size 24px wide / 22px tall).
- No walls of text (short labels only, under 25 words per picture).
- No placeholder boxes or words like "TBD", "placeholder", or "insert image".
- ${safeNote}
- Static SVG only: no \`<script>\`, \`<foreignObject>\`, \`<image>\`, animations, or external URLs.
- Empty or nearly empty pictures and text running out of the frame are automatically refused.

## Script & timing (${timing.hasVoiceTiming ? "real voice" : "timed by script"})
${momentsText}${ownerSection}${missingSection}${revisionSection}`;
}

/** Binding approved storyboard summary included in film briefs once the owner approves a shape. */
export function approvedStoryboardBriefText(filmId: string, format?: StoryboardFormat): string {
  const formats: StoryboardFormat[] = format ? [format] : ["long", "reel"];
  const blocks: string[] = [];
  for (const fmt of formats) {
    const doc = readStoryboard(filmId, fmt);
    if (!doc || doc.state !== "approved" || doc.frames.length === 0) continue;
    const label = fmt === "reel" ? "tall Short (9:16)" : "wide film (16:9)";
    const lines = doc.frames
      .map(
        (f) =>
          `${f.order}. [${formatDurationSec(f.fromSec)} - ${formatDurationSec(f.toSec)}] (${f.source === "owner" ? "Owner's picture" : f.svgFile ?? f.imageFile}): "${f.scriptLine}"`,
      )
      .join("\n");
    blocks.push(
      `The owner approved this storyboard for the ${label}. The finished film's shots MUST follow these pictures in order and timing. Call aideos_get_storyboard (format: "${fmt}") to view the approved stills:\n\n${lines}`,
    );
  }
  return blocks.join("\n\n");
}
