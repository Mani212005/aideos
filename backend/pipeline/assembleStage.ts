/**
 * File Description: The assemble stage of runProduction: wires qualifying B-roll clips into the
 * long and reel films, updates the reel build status fingerprint, reports dropped clips, and
 * produces the deterministic input fingerprint parts for assembly resume checks.
 * Inputs and outputs: plain assemble stage inputs (slug, pkgDir, designFilm, expectedReel, brollClips, progress callback) -> assembled Film, optional updated reel Film, and warnings.
 * Used by: backend/pipeline/run.ts.
 */

import fs from "fs";
import path from "path";
import { withFootage } from "../../src/dl/footageWiring";
import type { Film } from "../../src/dl/schema";
import { recordReelStatus, type ReelBuildStatus } from "../reelCut/build";
import { reelSourceFingerprint, writeReelFilm } from "../reelCut/store";
import { changeFilm } from "./filmStore";
import type { BrollClip } from "./types";

/** Inputs for the canvas/hybrid assemble stage. */
export interface AssembleFilmInput {
  slug: string;
  pkgDir: string;
  designFilm: Film;
  expectedReel: Film | false;
  brollClips: BrollClip[];
  onProgress: (message: string) => void;
}

/** Result of the canvas/hybrid assemble stage. */
export interface AssembleFilmResult {
  film: Film;
  reelFilm?: Film;
  warnings: string[];
}

/** True when a b-roll clip is too short for its shot, so assembly leaves it out (and the warning says so). */
function clipFallsShort(clipSec: number, shotSec: number): boolean {
  return clipSec + 0.05 < shotSec;
}

// The film minus its derived end card line, for fingerprints of what the design produced.
function withoutEndCardVoice(film: Film): Film {
  const rest = { ...film };
  delete rest.endCardVoice;
  return rest;
}

/** Deterministically wires every qualifying B-roll clip into a film's matching shots. */
export function wireFootageClips(film: Film, brollClips: BrollClip[]): Film {
  return brollClips.reduce((current, clip) => {
    const shot = current.shots.find((candidate) => candidate.id === clip.shotId);
    if (!shot || clipFallsShort(clip.durationSec, shot.dur)) return current;
    const inset = shot.blocks.find((block) => block.c === "AnalogyInset");
    const caption = inset && "caption" in inset ? inset.caption : shot.ch ?? "";
    return withFootage(current, clip.shotId, clip.staticPath, caption);
  }, film);
}

/** Builds the ordered fingerprint inputs for the assemble stage. */
export function assemblyFingerprintParts(long: Film, reel: Film | false, brollClips: BrollClip[]): unknown[] {
  return [withoutEndCardVoice(long), reel && withoutEndCardVoice(reel), brollClips.map((clip) => clip.staticPath)];
}

/** Runs the assemble stage: validates clip coverage, wires footage into long and reel films, and updates reel status. */
export async function assembleFilm(input: AssembleFilmInput): Promise<AssembleFilmResult> {
  const { slug, pkgDir, designFilm, expectedReel, brollClips, onProgress } = input;
  const warnings: string[] = [];
  for (const clip of brollClips) {
    const shot = designFilm.shots.find((s) => s.id === clip.shotId);
    if (!shot) {
      warnings.push(`clip for "${clip.shotId}" has no matching shot and was not wired in`);
      continue;
    }
    if (clipFallsShort(clip.durationSec, shot.dur)) {
      warnings.push(
        `clip for "${clip.shotId}" is ${clip.durationSec.toFixed(2)}s but its shot runs ` +
          `${shot.dur.toFixed(2)}s; the tail would render black, so the clip was dropped`,
      );
    }
  }

  const film = await changeFilm(slug, (current) => wireFootageClips(current, brollClips), { owner: false, generated: true });
  let reelFilm: Film | undefined;
  if (expectedReel) {
    reelFilm = writeReelFilm(slug, { ...expectedReel, endCardVoice: film.endCardVoice });
    const status = JSON.parse(fs.readFileSync(path.join(pkgDir, "reel/status.json"), "utf8")) as ReelBuildStatus;
    recordReelStatus(slug, { ...status, fingerprint: reelSourceFingerprint(slug) });
  }
  const wired = film.shots.filter((s) => s.blocks.some((b) => b.c === "AnalogyInset" && Boolean(b.src))).length;
  onProgress(`${wired} shot(s) carry B-roll`);
  return { film, ...(reelFilm ? { reelFilm } : {}), warnings };
}
