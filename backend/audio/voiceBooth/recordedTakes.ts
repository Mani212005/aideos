/**
 * File Description: The recordings of the owner that wait to be used in a film: made in the Voice Booth, cleaned, and not part of the film's voice yet.
 * Inputs and outputs: a package folder -> the takes, newest first, each with when it was made, how long it is and how it begins.
 * Used by: backend/team/scriptStop.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { usedTakes } from "../../ownVoice";
import type { RecordedTake } from "../../team/types";

/** How many of the first words of a take tell the owner which one it is. */
const FIRST_WORDS = 14;

// Reads a JSON file of a take, or undefined when it is not there or half written.
function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

/** The takes of the whole film that the owner recorded and nothing uses yet, newest first. A take that was cleaned again stands there once, as it is now. */
export function recordedTakes(pkgDir: string): RecordedTake[] {
  const root = path.join(pkgDir, "voice-booth", "takes");
  if (!fs.existsSync(root)) return [];
  const used = usedTakes(pkgDir);
  const all = fs.readdirSync(root).filter((id) => id.startsWith("long-")).map((id) => ({
    id, take: readJson<{ source?: string; createdAt?: string; cleanedFrom?: string; metrics?: { masterDurationSec?: number } }>(path.join(root, id, "take.json")),
  }));
  const replaced = new Set(all.map(({ take }) => take?.cleanedFrom));
  return all.filter(({ id }) => !used.has(id) && !replaced.has(id)).flatMap(({ id, take }): RecordedTake[] => {
    if (take?.source !== "recording" || !take.createdAt || !fs.existsSync(path.join(root, id, "master.wav"))) return [];
    const words = readJson<{ words?: Array<{ word: string; punctuated_word?: string }> }>(path.join(root, id, "words.json"))?.words ?? [];
    const heard = words.slice(0, FIRST_WORDS).map((word) => word.punctuated_word ?? word.word).join(" ").replace(/"/g, "");
    return [{ id, at: take.createdAt, sec: Math.round(take.metrics?.masterDurationSec ?? 0), ...(take.cleanedFrom ? { cleanedFrom: take.cleanedFrom } : {}), ...(heard ? { heard: words.length > FIRST_WORDS ? `${heard}...` : heard } : {}) }];
  }).sort((one, other) => other.at.localeCompare(one.at));
}
