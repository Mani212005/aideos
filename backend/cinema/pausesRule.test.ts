/**
 * File Description: Tests that encode the owner's decision of 2026-12-27 for narration pauses: a channel imposes nothing
 * unless its rule says so, and a silence rule that sets pauses really changes a Cinema film (the rests between its spoken
 * clauses and so its length), without stretching a word.
 * Inputs and outputs: throwaway channels, vision answers, the cartridge-swap Cinema manifest and synthetic word timings ->
 * assertions on the settled controls, the prepared narration and the brief.
 * Used by: bun run test / npm test (backend glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { YOU_DECIDE, type VisionAnswers } from "../../src/vision";
import { environment } from "../env";
import { REPO_ROOT } from "../paths";
import type { TimedWord } from "../pcm";
import { initChannelProfile, updateChannelRules } from "../channels/store";
import { settleFilm } from "../filmSettings";
import { cinemaBrief } from "../pipeline/cinema";
import { prepareNarration } from "./runner";
import { parseCinemaManifest } from "./schema";

const channels = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-pauses-rule-"));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-pauses-pkg-"));
const previous = environment.AIDEOS_CHANNELS_DIR;
environment.AIDEOS_CHANNELS_DIR = channels;
initChannelProfile("slow", "tech-explainer");
updateChannelRules("slow", () => ({ silence: { rule: "Let each line land.", sets: { pauses: "long" } } }));
initChannelProfile("plain", "tech-explainer");

after(() => {
  fs.rmSync(channels, { recursive: true, force: true });
  fs.rmSync(scratch, { recursive: true, force: true });
  if (previous === undefined) delete environment.AIDEOS_CHANNELS_DIR;
  else environment.AIDEOS_CHANNELS_DIR = previous;
});

const RAW_MANIFEST = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "test_fixtures/cinema/cartridge-swap/manifest.json"), "utf8"));
const manifest = (quantizePauses: boolean) => parseCinemaManifest({ ...RAW_MANIFEST, score: { ...RAW_MANIFEST.score, quantizePauses } });

// Three spoken clauses: a pause of 0.4 s after "twice", then a sentence end after "order." and 0.5 s of silence.
const WORDS: TimedWord[] = [
  ["I", 0.1, 0.2], ["was", 0.22, 0.4], ["charged", 0.42, 0.8], ["twice", 0.82, 1.2],
  ["for", 1.6, 1.75], ["one", 1.77, 1.95], ["order.", 1.97, 2.4],
  ["Swap", 2.9, 3.2], ["the", 3.22, 3.3], ["adapter", 3.32, 3.9],
].map(([word, start, end]) => ({ word: word as string, start: start as number, end: end as number }));

// The silences after the first and the second clause, in seconds.
function rests(words: readonly TimedWord[]): [number, number] {
  return [words[4].start - words[3].end, words[7].start - words[6].end];
}

function answers(channel: string): VisionAnswers {
  return { channel, voice: "cloned-voice", feeling: YOU_DECIDE, audience: YOU_DECIDE, style: YOU_DECIDE, music: YOU_DECIDE, shape: YOU_DECIDE, extra: YOU_DECIDE };
}

test("owner decision 2026-12-27: a channel sets narration pauses only through a rule, and the rule wins over a run", () => {
  assert.equal(settleFilm(answers("slow"), undefined).controls?.pauses, "long");
  assert.equal(settleFilm(answers("plain"), undefined).controls?.pauses, undefined, "a channel without the rule imposed pauses");
  assert.equal(settleFilm(answers("plain"), { pauses: "tight" }).controls?.pauses, "tight");
  const asked = settleFilm(answers("slow"), { pauses: "tight" });
  assert.equal(asked.controls?.pauses, "long");
  assert.match(asked.notes.join(), /pauses is long, not tight: the silence rule of channel "slow"/);
});

test("owner decision 2026-12-27: long and tight pauses re-time only the silences, and as-spoken keeps them", () => {
  const spoken = prepareNarration(manifest(false), WORDS).words;
  assert.deepEqual(rests(spoken).map((sec) => Number(sec.toFixed(2))), [0.4, 0.5], "without pauses the narration is as spoken");

  const long = prepareNarration(manifest(false), WORDS, undefined, "long");
  const tight = prepareNarration(manifest(false), WORDS, undefined, "tight");
  const [longClause, longSentence] = rests(long.words);
  const [tightClause, tightSentence] = rests(tight.words);
  // The beat grid of 128 bpm on eighths is 0.234 s, so each rest lands within half a step of the rule's length.
  assert.ok(Math.abs(longClause - 0.55) <= 0.12 && Math.abs(longSentence - 1.35) <= 0.12, `long rests ${longClause}, ${longSentence}`);
  assert.ok(tightClause < 0.3 && tightSentence < 0.4, `tight rests ${tightClause}, ${tightSentence}`);
  assert.ok(long.mono.length / long.sampleRate > tight.mono.length / tight.sampleRate + 1, "long pauses make the film longer");
  for (const words of [long.words, tight.words]) {
    words.forEach((word, i) => assert.equal(Number((word.end - word.start).toFixed(3)), Number((WORDS[i].end - WORDS[i].start).toFixed(3)), `"${word.word}" was stretched`));
  }

  const asked = prepareNarration(manifest(true), WORDS).words;
  assert.notDeepEqual(asked, spoken, "the manifest's own quantizePauses re-times the narration");
  assert.deepEqual(prepareNarration(manifest(true), WORDS, undefined, "as-spoken").words, spoken, "as-spoken beats the manifest");
});

test("owner decision 2026-12-27: the Cinema brief names the pauses only when the film has them", () => {
  const withLong = fs.readFileSync(cinemaBrief(path.join(scratch, "long"), ["reel"], undefined, { pauses: "long" }), "utf8");
  assert.match(withLong, /pauses are fixed at long: each pause of 0.28 s or more becomes a 0.55 s rest, and each sentence end a 1.35 s rest/);
  const asSpoken = fs.readFileSync(cinemaBrief(path.join(scratch, "spoken"), ["reel"], undefined, { pauses: "as-spoken" }), "utf8");
  assert.match(asSpoken, /keeps the narration's pauses as spoken/);
  const without = fs.readFileSync(cinemaBrief(path.join(scratch, "without"), ["reel"], undefined, {}), "utf8");
  assert.doesNotMatch(without, /pauses are fixed|pauses as spoken/);
});
