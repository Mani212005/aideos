/**
 * File Description: Audio-first timing for scene films.
 * Every frame number in a scene film comes from the measured narration: shot spans are cut from
 * the segment offsets, and cues are aimed at spoken words by name. A re-recorded take therefore
 * retimes the whole picture instead of drifting away from it, and a rewritten line that drops a
 * cued word fails the build instead of silently mis-timing the film.
 * Inputs and outputs: word timings and cue definitions -> resolved frame cues locked to narration.
 * Used by: backend/designSpec/, backend/designCheck/designCheck.ts, backend/lookPlan/check.ts, backend/reelCut/build.ts, backend/testSupport/fixtures/stillTalking/scene.ts.
 */

import type { Film } from "../../src/dl/schema";
import type { TimedWord } from "../pcm";
import { FPS } from "../../src/dl/scene/projection";
import { phraseStarts, phraseWords } from "./text";

/** Measured narration for a film: one segment per shot, with word-level offsets. */
export interface NarrationTiming {
  totalDurationSec: number;
  segments: Array<{
    shotId: string;
    text: string;
    startSec: number;
    durationSec: number;
    words: Array<{ word: string; startSec: number; endSec: number }>;
  }>;
}

// Builds the kit's narration timing from a film's shots and its voiceover word offsets.
export function narrationTimingForFilm(film: Film, words: TimedWord[]): NarrationTiming {
  let cursor = 0;
  const segments = film.shots.map((shot) => {
    const startSec = cursor;
    cursor += shot.dur;
    // Word timestamps are rounded to milliseconds; give the rounded onset to the nearest shot boundary.
    const wordTimeRoundingSec = 0.0005;
    return {
      shotId: shot.id,
      text: shot.scriptText ?? "",
      startSec,
      durationSec: shot.dur,
      words: words
        .filter((w) => w.start >= startSec - wordTimeRoundingSec && w.start < cursor - wordTimeRoundingSec)
        .map((w) => ({ word: w.punctuated_word ?? w.word, startSec: w.start, endSec: w.end })),
    };
  });
  return { totalDurationSec: cursor, segments };
}

/** Frame spans of every shot, derived from the measured narration and nothing else. */
export interface ShotFrames {
  spans: Map<string, { from: number; to: number }>;
  durationFrames: number;
}

/** Turns measured narration offsets into contiguous, gap-free shot frame spans. */
export function shotFrames(timing: NarrationTiming, fps: number = FPS): ShotFrames {
  const spans = new Map<string, { from: number; to: number }>();
  let cursor = 0;
  for (const segment of timing.segments) {
    const to = Math.round((segment.startSec + segment.durationSec) * fps);
    spans.set(segment.shotId, { from: cursor, to });
    cursor = to;
  }
  return { spans, durationFrames: cursor };
}

/** Frame lookups a timeline is authored with. */
export interface Cues {
  /** Reel-only shot boundaries for explicitly dropped narration spans. */
  collapsed?: ReadonlyMap<string, number>;
  /** Frame at a fraction through a named shot. */
  at: (shotId: string, fraction?: number) => number;
  /** First frame of a named shot. */
  from: (shotId: string) => number;
  /** Frame one past the last frame of a named shot. */
  to: (shotId: string) => number;
  /** Frame a phrase is spoken at in a named shot; throws when the phrase is not in that shot. */
  word: (shotId: string, phrase: string, edge?: "start" | "end") => number;
  /** Like `word`, but throws when the phrase is spoken more than once in the shot, so a decisive moment never binds to a guess. */
  wordOnce: (shotId: string, phrase: string, edge?: "start" | "end") => number;
  durationFrames: number;
}

// The frame lookups of a film from its shots and the measured words of its narration.
export function cuesOfFilm(film: Film, words: TimedWord[], options: { collapsed?: ReadonlyMap<string, number> } = {}): Cues {
  return createCues(narrationTimingForFilm(film, words), film.fps, options);
}

// Builds the frame lookups for a film from its measured narration.
export function createCues(timing: NarrationTiming, fps: number = FPS, options: { collapsed?: ReadonlyMap<string, number> } = {}): Cues {
  const { spans, durationFrames } = shotFrames(timing, fps);
  for (const [id, frame] of options.collapsed ?? []) spans.set(id, { from: frame, to: frame });
  const at = (shotId: string, fraction = 0): number => {
    const span = spans.get(shotId);
    if (!span) throw new Error(`No shot "${shotId}" in the measured narration.`);
    return Math.round(span.from + (span.to - span.from) * fraction);
  };
  const bySegment = new Map(timing.segments.map((segment) => [segment.shotId, segment]));
  // Aiming a beat at a word rather than at a fraction of the shot keeps a cue on the thing being
  // said: the payoff word of a sentence is usually near its end, not its middle.
  // Finds every phrase occurrence so decisive cues can reject an ambiguous binding.
  const matches = (shotId: string, phrase: string): { segment: NarrationTiming["segments"][number]; wanted: string[]; starts: number[] } => {
    const segment = bySegment.get(shotId);
    if (!segment) throw new Error(`No shot "${shotId}" in the measured narration.`);
    const wanted = phraseWords(phrase);
    if (!wanted.length) throw new Error(`Cue phrase "${phrase}" in shot "${shotId}" must contain a spoken word.`);
    return { segment, wanted, starts: phraseStarts(segment.words, wanted) };
  };
  // Resolves the selected occurrence against measured word time at either edge.
  const frameOf = (segment: NarrationTiming["segments"][number], wanted: string[], start: number, edge: "start" | "end"): number => {
    const hit = edge === "start" ? segment.words[start] : segment.words[start + wanted.length - 1];
    return Math.round((edge === "start" ? hit.startSec : hit.endSec) * fps);
  };
  // Resolves a phrase to its first occurrence; `unique` refuses a phrase spoken more than once.
  const resolve = (shotId: string, phrase: string, edge: "start" | "end", unique: boolean): number => {
    const collapsed = options.collapsed?.get(shotId);
    if (collapsed !== undefined) return collapsed;
    const { segment, wanted, starts } = matches(shotId, phrase);
    if (starts.length === 0) throw new Error(`"${phrase}" is not spoken in shot "${shotId}": ${segment.text}`);
    if (unique && starts.length > 1) throw new Error(`"${phrase}" is spoken ${starts.length} times in shot "${shotId}" (ambiguous, at words ${starts.map((i) => i + 1).join(", ")}): use a longer phrase that is said only once`);
    return frameOf(segment, wanted, starts[0], edge);
  };
  // Preserves first-match behavior for ordinary visual cues that are not decisive events.
  const word = (shotId: string, phrase: string, edge: "start" | "end" = "start"): number => resolve(shotId, phrase, edge, false);
  // Requires a unique spoken phrase for an exact decisive event.
  const wordOnce = (shotId: string, phrase: string, edge: "start" | "end" = "start"): number => resolve(shotId, phrase, edge, true);
  return { at, from: (id) => at(id, 0), to: (id) => at(id, 1), word, wordOnce, durationFrames, collapsed: options.collapsed };
}
