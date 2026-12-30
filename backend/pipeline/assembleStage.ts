/**
 * File Description: The assemble stage of runProduction: finalizes the long and reel films with
 * end-card voice metadata, updates the reel build status fingerprint, and produces the
 * deterministic input fingerprint parts for assembly resume checks.
 * Inputs and outputs: plain assemble stage inputs (slug, pkgDir, designFilm, expectedReel, progress callback) -> assembled Film, optional updated reel Film, and warnings.
 * Used by: backend/pipeline/run.ts.
 */

import fs from "fs";
import path from "path";
import type { Film } from "../../src/dl/schema";
import { recordReelStatus, type ReelBuildStatus } from "../reelCut/build";
import { reelSourceFingerprint, writeReelFilm } from "../reelCut/store";
import { changeFilm } from "./filmStore";

/** Inputs for the canvas/hybrid assemble stage. */
export interface AssembleFilmInput {
  slug: string;
  pkgDir: string;
  designFilm: Film;
  expectedReel: Film | false;
  onProgress: (message: string) => void;
}

/** Result of the canvas/hybrid assemble stage. */
export interface AssembleFilmResult {
  film: Film;
  reelFilm?: Film;
  warnings: string[];
}

// The film minus its derived end card line, for fingerprints of what the design produced.
function withoutEndCardVoice(film: Film): Film {
  const rest = { ...film };
  delete rest.endCardVoice;
  return rest;
}

/** Builds the ordered fingerprint inputs for the assemble stage. */
export function assemblyFingerprintParts(long: Film, reel: Film | false): unknown[] {
  return [withoutEndCardVoice(long), reel && withoutEndCardVoice(reel), []];
}

/** Runs the assemble stage: persists the finalized long and reel films and updates reel status. */
export async function assembleFilm(input: AssembleFilmInput): Promise<AssembleFilmResult> {
  const { slug, pkgDir, expectedReel, onProgress } = input;
  const film = await changeFilm(slug, (current) => current, { owner: false, generated: true });
  let reelFilm: Film | undefined;
  if (expectedReel) {
    reelFilm = writeReelFilm(slug, { ...expectedReel, endCardVoice: film.endCardVoice });
    const status = JSON.parse(fs.readFileSync(path.join(pkgDir, "reel/status.json"), "utf8")) as ReelBuildStatus;
    recordReelStatus(slug, { ...status, fingerprint: reelSourceFingerprint(slug) });
  }
  const clips = film.shots.filter((s) => s.blocks.some((b) => b.c === "AnalogyInset" && Boolean(b.src))).length;
  onProgress(`${clips} shot(s) carry clips`);
  return { film, ...(reelFilm ? { reelFilm } : {}), warnings: [] };
}
