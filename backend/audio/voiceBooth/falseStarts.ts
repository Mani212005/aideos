/**
 * File Description: Finds the false starts of a reading by the script it was read from. The speaker goes back to an earlier word of the script and says it again; the last complete try of those words counts, and the earlier tries go with whatever was said between them ("sorry"). It needs no pause between the tries, because a recogniser's word times often touch. Pure: no I/O.
 * Inputs and outputs: the words heard and the lines that were read -> the stretches of words to take out.
 * Used by: backend/audio/voiceBooth/trimPlan.ts, backend/ownVoice.ts.
 */
import { likeness, lineUnits, SAME_WORD, transcriptWords, units } from "../../narrationLines";
import { DEFAULT_PRONUNCIATION_LEXICON } from "../../narrationPronunciation";

/** What going back in the script costs: more than one word heard by chance is worth, less than two. */
const GO_BACK = 3;
/** What it costs to say the last word once more. */
const SAY_TWICE = 2.2;
/** What a word that is not in the script costs, and a word of the script that is not said. */
const NOT_WRITTEN = 0.6;
const NOT_SAID = 0.5;
/** The most it costs to leave out a longer part. */
const PART_NOT_SAID = 6;
/** A later try may miss this many words of the earlier one and still be the complete one. */
const MAY_MISS = 1;
/** The share of an earlier try that has to be the script's words; below it the speaker said something of their own there. */
const WRITTEN_SHARE = 0.5;
/** The most unwritten words between a try and the next ("sorry, once more"). */
const MOST_BETWEEN = 5;
/** A broken-off try is followed by one that starts within this many words of the same place. */
const NEAR = 3;

/** Words [from, to) of a reading that a later try replaces. */
export interface FalseStart {
  from: number;
  to: number;
}

// The place in the script of every heard unit, or -1 for what is not written. The best way through the script may go back.
function placesInScript(script: ReturnType<typeof units>, heard: ReturnType<typeof units>): number[] {
  const m = script.length, width = m + 1;
  const known = new Map<string, Float64Array>();
  // How well a heard word fits every word of the script.
  const fits = (word: string): Float64Array => {
    let row = known.get(word);
    if (!row) known.set(word, row = Float64Array.from(script, ({ forms }) => {
      const alike = Math.max(...forms.map((form) => likeness(form, word)));
      return alike >= SAME_WORD ? 2 * alike : 0;
    }));
    return row;
  };
  let score = new Float64Array(width).fill(-Infinity);
  score[0] = 0;
  // Where each step came from: the pointer before it, and whether it said a word of the script.
  const from = heard.map(() => new Int32Array(width)), said = heard.map(() => new Uint8Array(width));
  for (const [i, unit] of heard.entries()) {
    const start = Float64Array.from(score), source = Int32Array.from({ length: width }, (_, p) => p);
    // Moves the pointer before the word is said.
    const move = (to: number, value: number, at: number) => { if (value > start[to]) [start[to], source[to]] = [value, at]; };
    let near = -Infinity, nearAt = 0, far = -Infinity, farAt = 0;
    for (let p = 0; p < width; p += 1) {
      move(p, near, nearAt);
      move(p, far - PART_NOT_SAID, farAt);
      if (score[p] > near) [near, nearAt] = [score[p], p];
      near -= NOT_SAID;
      if (score[p] > far) [far, farAt] = [score[p], p];
    }
    let later = -Infinity, laterAt = 0;
    for (let p = m; p >= 0; p -= 1) {
      move(p, later - GO_BACK, laterAt);
      if (p < m) move(p, score[p + 1] - SAY_TWICE, p + 1);
      if (score[p] > later) [later, laterAt] = [score[p], p];
    }
    const next = new Float64Array(width), row = fits(unit.forms[0]);
    for (let p = 0; p < width; p += 1) {
      next[p] = score[p] - NOT_WRITTEN;
      from[i][p] = p;
      if (p > 0 && row[p - 1] > 0 && start[p - 1] + row[p - 1] > next[p]) {
        next[p] = start[p - 1] + row[p - 1];
        from[i][p] = source[p - 1];
        said[i][p] = 1;
      }
    }
    score = next;
  }
  const places = heard.map(() => -1);
  let at = score.indexOf(Math.max(...score));
  for (let i = heard.length - 1; i >= 0; i -= 1) {
    if (said[i][at]) places[i] = at - 1;
    at = from[i][at];
  }
  return places;
}

/** The false starts of a reading, in order. A repetition that is written so stays, and so does what the speaker added of their own. */
export function falseStarts(words: ReadonlyArray<{ word: string }>, lines: readonly string[]): FalseStart[] {
  const script = lines.flatMap((text, line) => lineUnits(text, line, DEFAULT_PRONUNCIATION_LEXICON));
  // The transcript words, each with the recognised word it came from.
  const owner = words.flatMap(({ word }, i) => transcriptWords(word).map(() => i));
  const heard = units(words.flatMap(({ word }) => transcriptWords(word)), -1);
  if (script.length === 0 || heard.length === 0) return [];
  const places = placesInScript(script, heard);
  // Runs that only go forward through the script.
  const runs: Array<Array<{ at: number; place: number }>> = [];
  places.forEach((place, at) => {
    if (place < 0) return;
    const run = runs[runs.length - 1];
    if (run && run[run.length - 1].place < place) run.push({ at, place });
    else runs.push([{ at, place }]);
  });
  // One word far from its own place is chance; the same word twice in a row is not.
  const sameWord = (a: number, b: number) => heard[a].forms[0] === heard[b].forms[0];
  const real = runs.filter((run, r) => r === 0 || run.length > 1 || (sameWord(run[0].at, run[0].at - 1) && places[run[0].at - 1] === run[0].place));
  const out: FalseStart[] = [];
  const dropped: Array<[number, number]> = [];
  // Takes heard units [a, b) out.
  const drop = (a: number, b: number) => {
    if (b <= a) return;
    dropped.push([a, b]);
    out.push({ from: owner[heard[a].from], to: b < heard.length ? owner[heard[b].from] : words.length });
  };
  // Counts remaining (not yet dropped) heard units strictly between two unit indices.
  const unwrittenBetween = (after: number, before: number): number => {
    let count = 0;
    for (let u = after + 1; u < before; u += 1) {
      if (!dropped.some(([a, b]) => u >= a && u < b)) count += 1;
    }
    return count;
  };
  // Stops a cut where an already-dropped try starts, so consecutive restarts stay separate and restorable.
  const stopBeforeDropped = (after: number, before: number): number =>
    dropped.reduce((stop, [a]) => (a > after && a < stop ? a : stop), before);
  // Whether these words were a try at the script, said just before the run that tries it again.
  const isTry = (said: Array<{ at: number; place: number }>, retry: Array<{ at: number; place: number }>, following?: Array<{ at: number; place: number }>): boolean => {
    const [next, then] = retry, last = said[said.length - 1], between = unwrittenBetween(last.at, next.at);
    // One word counts when it comes again at once, or after one other word when the script goes on from there ("as the, as a").
    if (said.length === 1) return sameWord(last.at, next.at) && (between === 0 || (between === 1 && then?.at === next.at + 1 && then.place === next.place + 1));
    // A restart replaces a try that started near the same place in the script, not stray words matched deep inside an unstarted later line.
    if (said[0].place - next.place > NEAR) return false;
    // Words the next try never comes to were no try at the same place.
    const reach = retry[retry.length - 1].place;
    if (said.filter(({ place }) => place <= reach).length < WRITTEN_SHARE * said.length) return false;
    // Words of the speaker's own that only use the same words again ("the old lamp, and that is the lamp of his father") replace nothing.
    const again = retry.filter(({ place }) => place <= last.place);
    if (again.length === 0 || again.length <= WRITTEN_SHARE * (again[again.length - 1].at - next.at + 1)) return false;
    // An inserted clause that echoes a phrase and adds several unwritten words before resuming ("because the tall tower stands above the fog, before...") is no restart.
    const after = retry.find(({ place }) => place > last.place);
    if (after && unwrittenBetween(again[again.length - 1].at, after.at) > 2) return false;
    // Stray words matched deep in an unstarted later line (the next run starts much earlier in the script) are an ad-lib, not a retake.
    if (!after && following !== undefined && next.place - following[0].place > NEAR) return false;
    return said.length / (last.at - said[0].at + 1) >= WRITTEN_SHARE && between <= MOST_BETWEEN;
  };
  let kept = real[0] ?? [];
  real.slice(1).forEach((run, r) => {
    const first = run[0].place, end = kept[kept.length - 1].place, next = real[r + 2];
    const before = kept.filter(({ place }) => place >= first), again = run.filter(({ place }) => place <= end);
    if (before.length - again.length <= MAY_MISS) {
      if (isTry(before, run, next)) drop(before[0].at, stopBeforeDropped(before[before.length - 1].at, run[0].at));
      kept = [...kept.filter(({ place }) => place < first), ...run];
      return;
    }
    // The earlier try is the complete one. The later goes when it was broken off for another, or only says the end once more.
    const last = again[again.length - 1];
    const wholeEnd = last !== undefined && again.length >= WRITTEN_SHARE * (last.place - first + 1) && again.length >= WRITTEN_SHARE * (last.at - run[0].at + 1);
    const brokenOff = next !== undefined && Math.abs(next[0].place - first) <= NEAR && isTry(run, next, real[r + 3]);
    if (brokenOff) drop(run[0].at, next[0].at);
    else if (wholeEnd && end - last.place <= MAY_MISS && run.length > again.length) drop(run[0].at, last.at + 1);
    if (run.length > again.length) kept = [...kept, ...run.slice(again.length)];
  });
  // A cut that contains earlier cuts swallows them; adjacent tries stay separate so each can be restored on its own.
  const merged: FalseStart[] = [];
  for (const cut of out.filter(({ from, to }) => to > from).sort((a, b) => a.from - b.from || b.to - a.to)) {
    const last = merged[merged.length - 1];
    if (last && cut.from < last.to) last.to = Math.max(last.to, cut.to);
    else merged.push({ ...cut });
  }
  return merged;
}
