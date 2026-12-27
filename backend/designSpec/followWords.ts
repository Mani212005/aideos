/**
 * File Description: Lets a design follow words that are spoken in another way: every cue that names a phrase of the old words names the new words in its place, so the design still builds.
 * Inputs and outputs: a design or a look plan as data, and the words of the scenes before and after -> the same data with its cues on the new words.
 * Used by: backend/spokenLine.ts.
 */

import { norm } from "../sceneKit/text";
import { PHRASE_CUE } from "./cues";

/** The words a scene says, as they were and as they are. */
export interface SceneWords {
  before: string;
  after: string;
}

// The longest phrase a cue is given when a shorter one says the same.
const LONGEST = 6;

const wordsOf = (text: string): string[] => text.split(/\s+/).map((word) => word.replace(/"/g, "")).filter((word) => norm(word));

// Where a phrase is first said, or -1.
function placeOf(words: readonly string[], phrase: readonly string[]): number {
  return words.findIndex((_, i) => phrase.length > 0 && phrase.every((word, k) => norm(words[i + k] ?? "") === norm(word)));
}

/** The words to name in the place of a phrase. One that is still said, or never was, stays as it is. `edge` is the end of the phrase that counts. */
export function followPhrase(phrase: string, { before, after }: SceneWords, edge: "start" | "end" = "start"): string {
  const [old, now, named] = [wordsOf(before), wordsOf(after), wordsOf(phrase)];
  const at = placeOf(old, named);
  if (at < 0 || now.length === 0 || placeOf(now, named) >= 0) return phrase;
  const most = Math.min(old.length, now.length), same = (i: number, j: number) => norm(old[i]) === norm(now[j]);
  let head = 0, tail = 0;
  while (head < most && same(head, head)) head += 1;
  while (tail < most - head && same(old.length - 1 - tail, now.length - 1 - tail)) tail += 1;
  // Words around the change keep their place, the ones in it are as far along in the new words as they were in the old ones.
  const [was, is] = [old.length - tail - head, now.length - tail - head];
  const place = (i: number, round: (value: number) => number) => (i <= head ? i : i >= old.length - tail ? i + now.length - old.length : head + round(((i - head) / was) * is));
  let from = Math.min(now.length - 1, place(at, Math.floor)), to = Math.max(from + 1, place(at + named.length, Math.ceil));
  if (edge === "start") to = Math.min(to, from + LONGEST);
  else from = Math.max(from, to - LONGEST);
  // A cue means the first time its phrase is said, so one that was said before gets longer until it is the only one.
  while (placeOf(now, now.slice(from, to)) !== from && (edge === "start" ? to < now.length : from > 0)) {
    if (edge === "start") to += 1;
    else from -= 1;
  }
  return now.slice(from, to).join(" ").replace(/[.,;:!?]+$/, "");
}

/** A design or a look plan with its cues on the new words. The cues name their scene; a scene of the look plan has its phrase beside its id. */
export function followWords<T>(value: T, scenes: ReadonlyMap<string, SceneWords>): T {
  const follow = (one: unknown): unknown => {
    if (typeof one === "string") {
      const { shot, phrase, at } = PHRASE_CUE.exec(one.trim())?.groups ?? {}, words = scenes.get(shot);
      return words && phrase ? one.replace(`"${phrase}"`, () => `"${followPhrase(phrase, words, at === "end" ? "end" : "start")}"`) : one;
    }
    if (Array.isArray(one)) return one.map(follow);
    if (typeof one !== "object" || one === null) return one;
    const next = Object.fromEntries(Object.entries(one).map(([key, inner]) => [key, follow(inner)]));
    const words = typeof next.id === "string" ? scenes.get(next.id) : undefined;
    return words && typeof next.cue === "string" ? { ...next, cue: followPhrase(next.cue, words) } : next;
  };
  return follow(value) as T;
}
