/**
 * File Description: Says when each word of the recording is heard on the timeline, after every cut and move of the voice, and where the voice makes a pause. A cut in the voice belongs into such a pause.
 * Inputs and outputs: a layered film and the words of its recording -> the words at their times on the timeline; a moment -> the pause nearest to it.
 * Used by: backend/mcp/editTools.ts, backend/editPlanner/interpreter.ts.
 */

import { CONVERTED_LAYER_IDS } from "../../src/dl/convertFilm";
import type { Clip, LayeredFilm } from "../../src/dl/layeredSchema";
import type { TranscribedWord } from "../transcribe";

/** Shortest quiet between two words that counts as a pause (s). */
const MIN_PAUSE_SEC = 0.1;
/** Room a cut leaves to the word beside it, where the pause has it (s). */
const BREATH_SEC = 0.05;
/** A transcript is not more exact than this, so a cut this far into a word is at its edge (s). */
const EDGE_SEC = 0.02;

/** Whether a clip plays the recorded words. */
export function isVoiceClip(clip: Clip): boolean {
  return clip.kind === "audio" && (clip.layerId === CONVERTED_LAYER_IDS.voiceover || clip.layerId === CONVERTED_LAYER_IDS.footage);
}

/** Lists the words as they are heard on the timeline. A word that was cut out is not among them. */
export function spokenWords(film: LayeredFilm, recording: TranscribedWord[]): TranscribedWord[] {
  return film.clips.filter(isVoiceClip).flatMap((clip) => {
    const speed = (clip.kind === "audio" && clip.payload.speed) || 1;
    const at = (moment: number) => Number(Math.min(clip.position + clip.end - clip.start, Math.max(clip.position, clip.position + moment / speed - clip.start)).toFixed(3));
    return recording.filter(({ start, end }) => (start + end) / 2 > clip.start * speed && (start + end) / 2 < clip.end * speed).map((word) => ({ ...word, start: at(word.start), end: at(word.end) }));
  }).sort((a, b) => a.start - b.start);
}

/** The word a moment falls into, if it does. */
export function wordAt(words: TranscribedWord[], sec: number): TranscribedWord | undefined {
  return words.find(({ start, end }) => sec > start + EDGE_SEC && sec < end - EDGE_SEC);
}

/** The moment nearest to `sec` at which the voice pauses, no further away than `reach`. Throws a sentence that names the nearest pauses when there is none. */
export function pauseNear(words: TranscribedWord[], sec: number, reach: number): number {
  const edges = [{ end: 0 }, ...words].map(({ end }, i) => ({ from: end, to: words[i]?.start ?? Infinity }));
  const quiet = edges.filter(({ from, to }) => to - from >= MIN_PAUSE_SEC).map(({ from, to }) => {
    const breath = Math.min(BREATH_SEC, (to - from) / 2);
    return Math.min(to - breath, Math.max(from + (from === 0 ? 0 : breath), sec));
  });
  const near = quiet.sort((a, b) => Math.abs(a - sec) - Math.abs(b - sec));
  if (near.length > 0 && Math.abs(near[0] - sec) <= reach) return Number(near[0].toFixed(3));
  throw new Error(`The voice makes no pause near ${sec.toFixed(2)} s, so a cut there would fall into a word. The nearest pauses are at ${near.slice(0, 2).sort((a, b) => a - b).map((one) => `${one.toFixed(2)} s`).join(" and ")}. Use one of them, or tell the owner that the voice does not pause there.`);
}
