/**
 * File Description: Keeps a film's Short in step when cutting on the beat moves the long film's cuts, without narrating it again: only its picture and its music start move.
 * Inputs and outputs: film slug and the long film about to be saved -> the retimed Short, recorded as current.
 * Used by: backend/beatTiming/cli.ts and backend/server/studioFilms.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { deliveryTimeline } from "../../src/dl/delivery";
import { filmDirection } from "../../src/dl/productionControls";
import type { Film } from "../../src/dl/schema";
import { readFilm } from "../pipeline/filmStore";
import { buildReel, recordReelStatus, type ReelBuildStatus } from "../reelCut/build";
import { readStoredReel, reelForRender, reelSourceFingerprint, writeReelFilm } from "../reelCut/store";
import { resolvePackageDir } from "../videoPackageLoader";
import { applyBeatTiming } from "./apply";
import { setBeatCuts, wantsBeatCuts, withoutBeatTiming } from "./record";

/** Returns the film's Short when it is current, else null. */
export function readyReel(slug: string): Film | null {
  try { return reelForRender(slug); } catch { return null; }
}

// One Short is written at a time, so two quick saves end with the last one.
let queue: Promise<unknown> = Promise.resolve();

/**
 * Call it just before the long film is saved. Returns the work that brings the Short along after the save, or null when
 * the Short has nothing to follow: beats play no part, it was not current, or the save holds other edits that need a
 * real rebuild.
 */
export function shortAfterSave(slug: string, next: Film): (() => Promise<void>) | null {
  if (filmDirection(next) === "cinema") return null;
  const was = readFilm(slug);
  if (!was || (!was.beatTiming && !next.beatTiming)) return null;
  const statusFile = path.join(resolvePackageDir(slug), "reel/status.json");
  const status = fs.existsSync(statusFile) ? JSON.parse(fs.readFileSync(statusFile, "utf8")) as ReelBuildStatus : null;
  // Runs one job after the ones before it, whether or not they worked.
  const inTurn = (job: () => Promise<unknown>) => async () => { await (queue = queue.then(job, job)); };
  if (status?.mode !== "cut") {
    // A Short with every scene has the long film's narration, so building it again is quick. Without beats of its own it is the long film.
    return next.beatTiming || next.soundtrack?.defaultScore ? inTurn(() => buildReel(slug)) : null;
  }
  const before = readyReel(slug);
  // Compares two films by everything except the beat option.
  const plain = (film: Film) => JSON.stringify(setBeatCuts(withoutBeatTiming(film), false));
  if (!before || plain(was) !== plain(next)) return null;
  return inTurn(async () => {
    const now = readStoredReel(slug);
    if (!now || plain(now.film) !== plain(before)) throw new Error("the Short was changed meanwhile and stays as it is");
    const film = writeReelFilm(slug, await applyBeatTiming(setBeatCuts(withoutBeatTiming(now.film), wantsBeatCuts(next)), "reel"), { baseRev: now.rev });
    recordReelStatus(slug, { ...status, fingerprint: reelSourceFingerprint(slug), at: new Date().toISOString(), measuredSec: deliveryTimeline(film, "reel").totalFrames / film.fps });
  });
}
