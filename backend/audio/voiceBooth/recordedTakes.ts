/**
 * File Description: The recordings of the owner that wait to be used in a film: saved in the Voice Booth (raw takes waiting for processing approval, or cleaned takes ready to attach) and not part of the film's voice yet.
 * Inputs and outputs: a package folder -> the takes, raw takes and script-matching processed takes first and then newest first, each with when it was made, how long it is, whether it is still raw, and how it begins.
 * Used by: backend/team/scriptStop.ts, backend/team/recordedAnswer.ts, backend/audio/voiceBooth/cleanTake.ts, and backend/preview/voiceBoothRoutes.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { hearLines } from "../../narrationLines";
import { DEFAULT_PRONUNCIATION_LEXICON } from "../../narrationPronunciation";
import { readJson, usedTakes } from "../../ownVoice";
import type { RecordedTake } from "../../team/types";
import { sameBytes, voiceBoothTakesDir } from "./attachedTake";
import type { VoiceBoothProcessMetrics, VoiceBoothSavedTake, VoiceBoothShapeTake } from "./boothTypes";
import { filmLines, shortLines } from "./filmLines";

interface StoredTakeMeta {
  source?: string;
  state?: string;
  takeNumber?: number;
  createdAt?: string;
  cleanedFrom?: string;
  rawDurationSec?: number;
  metrics?: VoiceBoothProcessMetrics;
}

// Finds the latest attach log entry for one shape (long or short), returning the chosen takeId and timestamp if readable.
function latestAttachedForShape(pkgDir: string, takeKind: "long" | "short"): { takeId: string; at: string } | null {
  const logPath = path.join(pkgDir, "voice-booth", "attach-log.jsonl");
  if (!fs.existsSync(logPath)) return null;
  let last: { takeId: string; at: string } | null = null;
  try {
    const lines = fs.readFileSync(logPath, "utf8").split(/\r?\n/).filter((l) => l.trim().length > 0);
    for (const line of lines) {
      const entry = JSON.parse(line) as { takeId?: unknown; takeKind?: unknown; at?: unknown };
      if (entry.takeKind === takeKind && typeof entry.takeId === "string" && typeof entry.at === "string") {
        last = { takeId: entry.takeId, at: entry.at };
      }
    }
  } catch {
    return null;
  }
  return last;
}

// True when a take's master.wav holds the exact bytes currently serving as the shape's voiceover.wav.
function isAttachedToShape(pkgDir: string, takeId: string, takeKind: "long" | "short"): boolean {
  const voice = takeKind === "short" ? path.join(pkgDir, "reel", "voiceover.wav") : path.join(pkgDir, "voiceover.wav");
  const master = voiceBoothTakesDir(pkgDir, takeId, "master.wav");
  return fs.existsSync(voice) && fs.existsSync(master) && sameBytes(voice, master);
}

/**
 * Returns the takes of `takeKind` waiting for review on the Script page, ordered oldest-to-newest with each take's
 * real 1-based number (persisted or assigned chronologically so after a reload the third take is Take 03, not Take 01).
 * Once the newest take of that shape is attached (in use), returns an empty list so the resting Record footer stays calm.
 */
export function shapeTakes(pkgDir: string, filmId: string, takeKind: "long" | "short"): VoiceBoothShapeTake[] {
  const root = voiceBoothTakesDir(pkgDir);
  if (!fs.existsSync(root)) return [];
  const used = usedTakes(pkgDir);
  const lastAttached = latestAttachedForShape(pkgDir, takeKind);
  const prefix = `${takeKind}-`;
  const all = fs.readdirSync(root)
    .filter((id) => id.startsWith(prefix))
    .map((id) => {
      const takeDir = path.join(root, id);
      const take = readJson<StoredTakeMeta>(path.join(takeDir, "take.json"));
      const hasRaw = fs.existsSync(path.join(takeDir, "raw.wav"));
      const hasMaster = fs.existsSync(path.join(takeDir, "master.wav"));
      return { id, take, hasRaw, hasMaster };
    })
    .filter(({ take, hasRaw, hasMaster }) => take?.source === "recording" && typeof take.createdAt === "string" && (hasRaw || hasMaster))
    .sort((a, b) => a.take!.createdAt!.localeCompare(b.take!.createdAt!) || a.id.localeCompare(b.id));

  if (all.length === 0) return [];
  const replaced = new Set(all.map(({ take }) => take?.cleanedFrom).filter((v): v is string => typeof v === "string"));

  // Assign real 1-based numbers across all recording takes of this shape.
  const numbered = all.map((entry, idx) => ({
    ...entry,
    takeNumber:
      typeof entry.take?.takeNumber === "number" && Number.isInteger(entry.take.takeNumber) && entry.take.takeNumber > 0
        ? entry.take.takeNumber
        : idx + 1,
    inUse: used.has(entry.id) || isAttachedToShape(pkgDir, entry.id, takeKind) || lastAttached?.takeId === entry.id,
  }));

  const newest = numbered[numbered.length - 1];
  // Once the newest take is already in use, leave the Script page at the calm resting Record bar.
  if (!newest || newest.inUse) return [];

  // Only show unattached takes from the current round (after the last accepted take of this shape, if any).
  const lastUsedIdx = numbered.reduce((acc, entry, idx) => (entry.inUse ? idx : acc), -1);
  const pending = numbered.slice(lastUsedIdx + 1).filter(({ id, inUse }) => !inUse && !replaced.has(id));

  return pending.flatMap(({ id, take, hasRaw, hasMaster, takeNumber }): VoiceBoothShapeTake[] => {
    const base = `/api/voice-booth/audio/${encodeURIComponent(filmId)}/${id}`;
    if (hasMaster && take?.metrics) {
      return [{
        filmId,
        takeId: id,
        takeKind,
        takeNumber,
        source: "recording",
        state: "processed",
        createdAt: take.createdAt!,
        rawUrl: `${base}/raw.wav`,
        masterUrl: `${base}/master.wav`,
        metrics: take.metrics,
      }];
    }
    if (!hasRaw) return [];
    return [{
      filmId,
      takeId: id,
      takeKind,
      takeNumber,
      source: "recording",
      state: "raw",
      createdAt: take!.createdAt!,
      rawUrl: `${base}/raw.wav`,
      rawDurationSec: typeof take?.rawDurationSec === "number" && Number.isFinite(take.rawDurationSec) ? take.rawDurationSec : 0,
    }];
  });
}

/** How many of the first words of a take tell the owner which one it is. */
const FIRST_WORDS = 14;

// Whether a take says at least one line of the script it was recorded for; a film without one takes any.
function saysScript(lines: readonly string[], words: ReadonlyArray<{ word: string }>): boolean {
  if (lines.length === 0) return true;
  return hearLines([...lines], words.map(({ word }) => word).join(" "), DEFAULT_PRONUNCIATION_LEXICON).some(({ fault }) => fault?.kind !== "missing");
}

/**
 * The takes of the film or its Short that the owner recorded and nothing uses yet: those that say the script before those that
 * do not, each newest first, so a later test is never what is offered first. A take that was cleaned again stands there once,
 * as it is now.
 */
export function recordedTakes(pkgDir: string): RecordedTake[] {
  const root = voiceBoothTakesDir(pkgDir);
  if (!fs.existsSync(root)) return [];
  const used = usedTakes(pkgDir);
  const all = fs.readdirSync(root).filter((id) => id.startsWith("long-") || id.startsWith("short-")).map((id) => ({
    id, take: readJson<{ source?: string; createdAt?: string; cleanedFrom?: string; rawDurationSec?: number; metrics?: { masterDurationSec?: number } }>(path.join(root, id, "take.json")),
  }));
  const replaced = new Set(all.map(({ take }) => take?.cleanedFrom));
  const scripts = { long: filmLines(pkgDir), short: shortLines(pkgDir) }, other = new Set<string>();
  return all
    .filter(({ id }) => !used.has(id) && !replaced.has(id) && !isAttachedToShape(pkgDir, id, id.startsWith("short-") ? "short" : "long"))
    .flatMap(({ id, take }): RecordedTake[] => {
    if (take?.source !== "recording" || !take.createdAt) return [];
    const hasMaster = fs.existsSync(path.join(root, id, "master.wav"));
    if (!hasMaster) {
      if (!fs.existsSync(path.join(root, id, "raw.wav"))) return [];
      return [{ id, at: take.createdAt, sec: Math.round(take.rawDurationSec ?? 0), raw: true as const }];
    }
    const words = readJson<{ words?: Array<{ word: string; punctuated_word?: string }> }>(path.join(root, id, "words.json"))?.words ?? [];
    const heard = words.slice(0, FIRST_WORDS).map((word) => word.punctuated_word ?? word.word).join(" ").replace(/"/g, "");
    if (!saysScript(scripts[id.startsWith("short-") ? "short" : "long"], words)) other.add(id);
    return [{ id, at: take.createdAt, sec: Math.round(take.metrics?.masterDurationSec ?? 0), ...(take.cleanedFrom ? { cleanedFrom: take.cleanedFrom } : {}), ...(heard ? { heard: words.length > FIRST_WORDS ? `${heard}...` : heard } : {}) }];
  }).sort((first, second) => Number(other.has(first.id)) - Number(other.has(second.id)) || second.at.localeCompare(first.at));
}

/**
 * Returns the newest take of `takeKind` when it is still an unapproved raw take on disk (never resurrecting an older raw take
 * once a newer take of the same shape has been processed or used).
 */
export function pendingRawTake(pkgDir: string, filmId: string, takeKind: "long" | "short"): VoiceBoothSavedTake | null {
  const root = voiceBoothTakesDir(pkgDir);
  if (!fs.existsSync(root)) return null;
  const used = usedTakes(pkgDir);
  const prefix = `${takeKind}-`;
  const candidates = fs.readdirSync(root)
    .filter((id) => id.startsWith(prefix))
    .map((id) => ({
      id,
      take: readJson<{ source?: string; state?: string; createdAt?: string; rawDurationSec?: number }>(path.join(root, id, "take.json")),
      hasRaw: fs.existsSync(path.join(root, id, "raw.wav")),
      hasMaster: fs.existsSync(path.join(root, id, "master.wav")),
    }))
    .filter(({ take, hasRaw, hasMaster }) => take?.source === "recording" && typeof take.createdAt === "string" && (hasRaw || hasMaster))
    .sort((a, b) => b.take!.createdAt!.localeCompare(a.take!.createdAt!) || b.id.localeCompare(a.id));

  const newest = candidates[0];
  if (!newest || newest.hasMaster || !newest.hasRaw || newest.take?.state === "processed" || used.has(newest.id)) {
    return null;
  }
  return {
    filmId,
    takeId: newest.id,
    takeKind,
    source: "recording",
    state: "raw",
    createdAt: newest.take!.createdAt!,
    rawUrl: `/api/voice-booth/audio/${encodeURIComponent(filmId)}/${newest.id}/raw.wav`,
    rawDurationSec: typeof newest.take?.rawDurationSec === "number" && Number.isFinite(newest.take.rawDurationSec) ? newest.take.rawDurationSec : 0,
  };
}
