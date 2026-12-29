/**
 * File Description: Where the scenes and the spoken words of a film lie in time, and the edges a marked part lands on, so that a part never starts or ends inside a word.
 * Inputs and outputs: a film -> its scenes and words in seconds, the edges of both, the nearest edge and the next one, and the words said in a part.
 * Used by: editor/src/state/useFilmComments.ts, editor/src/components/timeline/CalmTimeline.tsx, editor/src/components/comments/CommentCards.tsx.
 */

import { buildTimeline } from "../../../src/dl/camera";
import { generateWordsFromFilm } from "../../../src/dl/captionsParser";
import { DEFAULT_FPS } from "../../../src/dl/defaults";
import type { Film } from "../../../src/dl/schema";

/** A stretch of the film in seconds. */
export interface FilmPart {
  fromSec: number;
  toSec: number;
}

/** One scene, counted from 1, with the words spoken in it. */
export interface ScenePart extends FilmPart {
  id: string;
  number: number;
  words: string;
}

/** One spoken word. */
export interface WordPart extends FilmPart {
  text: string;
}

/** How near two edges may lie and still be the same one (seconds). */
const SAME_EDGE_SEC = 0.05;

/** The spoken words of a film in time. */
export function wordParts(film: Film): WordPart[] {
  const fps = film.fps || DEFAULT_FPS;
  return generateWordsFromFilm(film).map(({ text, startFrame, endFrame }) => ({ text, fromSec: startFrame / fps, toSec: endFrame / fps }));
}

/** The words whose middle lies in a part, as one line. */
export function saidIn(words: readonly WordPart[], { fromSec, toSec }: FilmPart): string {
  return words.filter((word) => {
    const middle = (word.fromSec + word.toSec) / 2;
    return middle >= fromSec && middle < toSec;
  }).map(({ text }) => text).join(" ");
}

/** The scenes of a film in time; none while the film has no timeline. */
export function sceneParts(film: Film, words: readonly WordPart[]): ScenePart[] {
  const fps = film.fps || DEFAULT_FPS;
  try {
    return buildTimeline(film, film.voiceover?.durationSec).map(({ shot, from, to }, index) => {
      const part = { fromSec: from / fps, toSec: to / fps };
      return { ...part, id: shot.id, number: index + 1, words: saidIn(words, part) };
    });
  } catch {
    return [];
  }
}

/** Every edge of a scene or a word, in order. */
export function edgesOf(scenes: readonly ScenePart[], words: readonly WordPart[]): number[] {
  return [...new Set([0, ...scenes.flatMap(({ fromSec, toSec }) => [fromSec, toSec]), ...words.flatMap(({ fromSec, toSec }) => [fromSec, toSec])])].sort((a, b) => a - b);
}

/** The edge nearest to a second; the second itself when it has none within `reach`. */
export function nearestEdge(edges: readonly number[], sec: number, reach = Infinity): number {
  const best = edges.reduce((held, edge) => (Math.abs(edge - sec) < Math.abs(held - sec) ? edge : held), edges[0] ?? sec);
  return Math.abs(best - sec) <= reach ? best : sec;
}

/** The next edge in a direction, or null at the end. */
export function nextEdge(edges: readonly number[], sec: number, direction: 1 | -1): number | null {
  const ahead = direction > 0 ? edges.find((edge) => edge > sec + SAME_EDGE_SEC) : edges.findLast((edge) => edge < sec - SAME_EDGE_SEC);
  return ahead ?? null;
}
