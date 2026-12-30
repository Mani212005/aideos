/**
 * File Description: What the Voice Booth knows of the lines of a film: the lines its script speaks, the lines of the Short's own cut, the ones the owner's voice still lacks, the spine of a narration and the reason a film cannot take the owner's recording.
 * Inputs and outputs: a package folder (script.md, reel/cut.json) or segments of a narration -> lines, lines still to record, a narration spine or a refusal text.
 * Used by: backend/preview/voiceBoothRoutes.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { splitScriptIntoSegments } from "../../audio";
import { assertFilmTakes, VoiceNotUsedError, type NarrationSpine } from "../../filmRetime";
import { linesToRecord, ownNarration, type LineToRecord } from "../../ownVoice";
import type { SegmentAudioInfo } from "../../pcm";
import type { Film } from "../../../src/dl/schema";

// The lines a script speaks, or none when it has none.
export function spokenLines(script: string | undefined): string[] {
  try {
    return script?.trim() ? splitScriptIntoSegments(script) : [];
  } catch {
    return [];
  }
}

// The spoken lines of the script a package has now.
export function filmLines(pkgDir: string): string[] {
  const file = path.join(pkgDir, "script.md");
  return fs.existsSync(file) ? spokenLines(fs.readFileSync(file, "utf8")) : [];
}

// The lines of the Short's own script (reel/script.md) or cut (reel/cut.json), or none when the Short plays the film's narration.
export function shortLines(pkgDir: string): string[] {
  const shortScript = path.join(pkgDir, "reel", "script.md");
  if (fs.existsSync(shortScript)) {
    return spokenLines(fs.readFileSync(shortScript, "utf8"));
  }
  try {
    const cut = JSON.parse(fs.readFileSync(path.join(pkgDir, "reel", "cut.json"), "utf8")) as { shots?: Array<{ narration?: string }> };
    return (cut.shots ?? []).flatMap(({ narration }) => (narration ? [narration] : []));
  } catch {
    return [];
  }
}

// The lines of the Short's cut that the owner's voice still lacks, marked as the Short's.
export function shortLinesToRecord(pkgDir: string, lines: string[]) {
  return linesToRecord(pkgDir, lines).map((entry) => ({ ...entry, short: true as const }));
}

// Every line the owner's voice still lacks: the script's, and the ones the Short's cut words differently.
export function allLinesToRecord(pkgDir: string): LineToRecord[] {
  return [...linesToRecord(pkgDir, filmLines(pkgDir)), ...shortLinesToRecord(pkgDir, shortLines(pkgDir))];
}

// What a film needs to know of a narration to follow it.
export function spineOf(segments: SegmentAudioInfo[], shotDurations: number[], totalSec: number): NarrationSpine {
  return { lines: segments.map((segment) => segment.text), startOffsets: segments.map((segment) => segment.startOffset), shotDurations, totalSec };
}

// Says why the film cannot take the owner's recording, before its voice is replaced; null when it can.
export function refusedRecording(film: Film | undefined, pkgDir: string, texts: string[]): string | null {
  if (!film) return null;
  const own = ownNarration(pkgDir, texts);
  try {
    assertFilmTakes(film, spineOf(own.segments, own.shotDurations, own.totalSec));
    return null;
  } catch (error) {
    if (error instanceof VoiceNotUsedError) return error.message;
    throw error;
  }
}
