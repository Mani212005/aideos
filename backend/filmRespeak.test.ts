/**
 * File Description: A film that the owner cut and captioned by hand follows a line that is spoken again: the cuts, the caption breaks and the sounds stay where they were chosen, before the line in place and after it moved by one amount (owner's rule 2026-12-26: everything they edited stays).
 * Inputs and outputs: a made-up film with cut narration and its words -> the film after one line got longer.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { buildTimeline } from "../src/dl/camera";
import { parseVtt } from "../src/dl/captionsParser";
import type { Film } from "../src/dl/schema";
import { respeakFilm, RespeakError } from "./filmRespeak";
import type { TimedWord } from "./pcm";

// Words of half a second each, starting where the line starts.
const line = (text: string, start: number): TimedWord[] => text.split(" ").map((word, i) => ({ word, start: start + i * 0.5, end: start + i * 0.5 + 0.4 }));
const before = { words: [...line("one two three four", 0), ...line("the old line here", 2.5), ...line("nine ten eleven twelve", 5)], totalSec: 7.5 };
const after = { words: [...line("one two three four", 0), ...line("the new line is here now", 2.5), ...line("nine ten eleven twelve", 6)], totalSec: 8.5 };
const respoken = { before, after, lines: [{ before: "the old line here", after: "the new line is here now" }], version: "2" };
const voice = { src: "videos/f/voiceover.wav", volume: 1, speed: 1, channel: "voiceover" as const };

// The owner cut out "two three" (0.5 to 1.5) and the word "old" (3.0 to 3.5) of the narration, so the film is 1.5 s shorter.
const film = {
  id: "f", title: "F", fps: 30, chapters: ["a"], canvas: { nodes: [], edges: [] },
  voiceover: { src: voice.src, volume: 1, speed: 1, durationSec: 7.5, version: "1" },
  shots: [
    { id: "a", scriptText: "one two three four", position: 0, start: 0, end: 1.5, dur: 1.5, blocks: [] },
    { id: "b", scriptText: "the old line here", position: 1.5, start: 0, end: 2, dur: 2, blocks: [] },
    { id: "c", scriptText: "nine ten eleven twelve", position: 3.5, start: 0, end: 2.5, dur: 2.5, blocks: [] },
  ],
  audioClips: [
    { ...voice, id: "v1", position: 0, start: 0, end: 0.5 },
    { ...voice, id: "v2", position: 0.5, start: 1.5, end: 3 },
    { ...voice, id: "v3", position: 2, start: 3.5, end: 7.5 },
    { ...voice, id: "door", src: "media/door.wav", channel: "sfx" as const, position: 4, start: 0, end: 1 },
  ],
  captions: "WEBVTT\n\n00:00:00.000 --> 00:00:01.400\nOne, FOUR!\n\n00:00:01.500 --> 00:00:02.900\nthe line here\n\n00:00:03.500 --> 00:00:05.400\nnine ten\neleven twelve",
  soundtrack: { sections: [{ role: "hook", item: "x", from: 0, to: 6 }], sfx: [{ item: "y", timeSec: 0.7 }, { item: "z", timeSec: 3.6 }] },
} as unknown as Film;

test("a film cut by hand follows a longer line, and every cut, caption and sound the owner chose stays", () => {
  const next = respeakFilm(film, respoken);
  const near = (now: number | undefined, wanted: number, what: string) => assert.ok(Math.abs((now ?? NaN) - wanted) < 0.002, `${what}: ${now} instead of ${wanted}`);
  const clip = (id: string) => next.audioClips!.find((one) => one.id === id)!;
  assert.deepEqual([clip("v1").position, clip("v1").start, clip("v1").end], [0, 0, 0.5], "the owner's cut before the line changed");
  near(clip("v2").start, 1.5, "the start of the cut before the line");
  // The whole new line is heard, also where a word of the old one was cut out.
  near(clip("v3").start, clip("v2").end, "the new line is heard without a hole");
  near(clip("v3").position, clip("v2").position + clip("v2").end - clip("v2").start, "the pieces of the new line follow each other");
  near(clip("v3").end, 8.5, "the end of the narration");
  // The old line played for 1.4 s in the film, the new one plays for 2.9 s.
  const longer = 1.5;
  near(clip("door").position, 4 + longer, "the sound after the line");
  assert.deepEqual(next.shots.map((shot) => shot.scriptText), ["one two three four", "the new line is here now", "nine ten eleven twelve"]);
  near(next.shots[0].dur, 1.5, "the scene before");
  near(next.shots[1].dur, 2 + longer, "the scene of the line");
  near(next.shots[2].position, 3.5 + longer, "the scene after");
  near(next.shots[2].dur, 2.5, "the length of the scene after");
  assert.deepEqual(next.soundtrack!.sfx.map((effect) => effect.timeSec), [0.7, 3.6 + longer]);
  near(next.soundtrack!.sections[0].to, 6 + longer, "the end of the music");
  const cues = parseVtt(next.captions!);
  assert.equal(cues[0].text, "One, FOUR!", "the owner's own caption text is gone");
  assert.equal(cues.slice(1, -1).map((cue) => cue.text).join(" "), "the new line is here now");
  assert.equal(cues[cues.length - 1].text, "nine ten eleven twelve");
  near(cues[cues.length - 1].startSec, 3.5 + longer, "the caption after the line");
});

test("a line that was cut out of the film is not changed behind the owner's back", () => {
  const without = { ...film, audioClips: [{ ...voice, id: "v1", position: 0, start: 0, end: 2.4 }, { ...voice, id: "v2", position: 2.4, start: 5, end: 7.5 }] } as unknown as Film;
  assert.throws(() => respeakFilm(without, respoken), (error: Error) => error instanceof RespeakError && /cut out of the film/.test(error.message));
});

test("a film and its record without edits still have the same cuts after a line, so AIDeos does not take its own move for the owner's", () => {
  // The new recording leaves a longer pause before the line, and the cut lies in that pause.
  const late = { words: [...after.words.slice(0, 4), ...after.words.slice(4).map((word) => ({ ...word, start: word.start + 0.9, end: word.end + 0.9 }))], totalSec: after.totalSec + 0.9 };
  const { audioClips: _clips, captions: _captions, soundtrack: _sound, ...plain } = film;
  const cutAt = (sec: number) => ({ ...plain, shots: film.shots.map(({ position: _position, start: _start, end: _end, ...shot }, i) => ({ ...shot, dur: [sec, 5 - sec, 2.5][i] })) }) as unknown as Film;
  const cuts = (one: Film) => buildTimeline(one, one.voiceover?.durationSec).map(({ from, to }) => [from, to]);
  // The same cut, written a hundredth of a second apart.
  assert.deepEqual(cuts(cutAt(2.39)), cuts(cutAt(2.4)));
  const [edited, unedited] = [2.39, 2.4].map((sec) => respeakFilm(cutAt(sec), { ...respoken, after: late }));
  assert.deepEqual(cuts(edited), cuts(unedited));
});
