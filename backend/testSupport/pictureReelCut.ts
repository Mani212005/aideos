/**
 * File Description: Test fixture for a picture film whose reel must be cut: copies the synthetic pictures-stage package (tiny generated PNGs, pinned in its design.json, never real art) into a fresh package, builds its design, stretches it past the reel cap and writes a checked cut with measured-style narration stubs. Also holds the shared narration stub that gives exact shot boundaries and word times, and the silent WAV that stands in for a fixture's missing recording.
 * Inputs and outputs: a new slug -> a built long film, a reel cut file and a narrator stub that needs no TTS or network.
 * Used by: backend/reelCut/build.test.ts, backend/journeys/pictures_stage.journey.ts and backend/journeys/svg_filters.journey.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { resolvePackageDir } from "../videoPackageLoader";
import { parseFilm, type Film } from "../../src/dl/schema";
import { buildCaptionsVtt, type ProduceAudioResult } from "../audio";
import { buildDesign } from "../designSpec/build";
import { readFilm } from "../pipeline/filmStore";
import { createReelContext } from "../reelCut/constraints";
import type { ReelCut } from "../reelCut/schema";
import { FAKE_OWNER_BACKEND_NAME, FAKE_OWNER_VOICE_ID } from "./fakeVcd";
import { loadFixtureFilm } from "./fixtureFilms";

const FIXTURE = path.resolve(__dirname, "../../test_fixtures/packages/pictures-stage");
const SPLICE_SOURCE = path.resolve(__dirname, "../../test_fixtures/packages/speculative-decoding-designed");
/** How many times the fixture's 10 s story is stretched, so its reel (story plus end card) is over the 179 s cap and must be cut. */
const STRETCH = 20;
/** The reel's narration per shot: tighter than the long's, still speaking every phrase the design's clips are cued to. */
const TIGHT_NARRATION: Record<string, string> = { plate: "One dark stage holds every piece.", orb: "An orb arrives and settles.", chip: "Then a chip joins the orb on the stage." };
/** The measured length of each reel shot, in seconds. */
const REEL_SHOT_SECONDS = [3, 3, 4];

/** Writes a silent 8 kHz WAV narration of `seconds` (the fixture package has no recording). */
export function silentWav(file: string, seconds: number): void {
  const n = Math.round(8000 * seconds);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + n, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(8000, 24); h.writeUInt32LE(8000, 28); h.writeUInt16LE(1, 32); h.writeUInt16LE(8, 34); h.write("data", 36); h.writeUInt32LE(n, 40);
  fs.writeFileSync(file, Buffer.concat([h, Buffer.alloc(n, 128)]));
}

/** Makes a narration result with exact shot boundaries and evenly spaced words for the real cue matcher. */
export function narration(texts: string[], durations: number[], dir = ""): ProduceAudioResult {
  let cursor = 0;
  const segments = texts.map((text, index) => {
    const startOffset = cursor, duration = durations[index];
    const tokens = text.split(/\s+/);
    const words = tokens.map((word, k) => ({ word, punctuated_word: word, start: k * duration / tokens.length, end: (k + 1) * duration / tokens.length }));
    cursor += duration;
    return { text, duration, startOffset, words, utterances: [] };
  });
  const words = segments.flatMap((s) => s.words.map((w) => ({ ...w, start: s.startOffset + w.start, end: s.startOffset + w.end })));
  return { segments, words, shotDurations: durations, totalAudioDuration: cursor,
    captionsVttContent: buildCaptionsVtt(words), ttsBackend: FAKE_OWNER_BACKEND_NAME, voice: FAKE_OWNER_VOICE_ID, speed: 0.75,
    voiceoverPath: path.join(dir, "voiceover.wav"), wordsPath: path.join(dir, "voiceover_words.json"), captionsPath: path.join(dir, "captions.vtt") };
}

/** Copies the picture fixture into a fresh package named `slug` and builds its design through the real picture cache, pins and rules. */
export function picturePackage(slug: string): { pkg: string; long: Film } {
  const pkg = resolvePackageDir(slug);
  fs.rmSync(pkg, { recursive: true, force: true });
  fs.cpSync(FIXTURE, pkg, { recursive: true });
  const filmFile = path.join(pkg, "film.json");
  fs.writeFileSync(filmFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(filmFile, "utf8")), id: slug }));
  const built = buildDesign(slug, "hand-built");
  if (built.state !== "passed") throw new Error(`the picture fixture "${slug}" does not build: ${built.errors.join("; ")}`);
  const long = readFilm(slug);
  if (!long) throw new Error(`the picture fixture "${slug}" wrote no film`);
  return { pkg, long };
}

/** Stretches a built picture film past the reel cap (each shot, the scene and the narration length) and records the long voice the reel narrates in. */
export function stretchPastReelCap(slug: string, long: Film): Film {
  const stretched: Film = { ...long, shots: long.shots.map((s) => ({ ...s, dur: s.dur * STRETCH })),
    scene: long.scene && { ...long.scene, durationFrames: long.scene.durationFrames * STRETCH, audioDurationMs: long.scene.audioDurationMs * STRETCH },
    voiceover: long.voiceover && { ...long.voiceover, durationSec: (long.voiceover.durationSec ?? 10) * STRETCH } };
  const pkg = resolvePackageDir(slug);
  fs.writeFileSync(path.join(pkg, "film.json"), JSON.stringify(stretched));
  fs.writeFileSync(path.join(pkg, "narration.json"), JSON.stringify({ ttsBackend: FAKE_OWNER_BACKEND_NAME, voice: FAKE_OWNER_VOICE_ID, speed: 0.75 }));
  return stretched;
}

/** Writes the checked reel cut (every shot kept, tightened narration) and returns the narrator stub that measures it. */
export function writePictureCut(slug: string, long: Film): (script: string, dir: string) => Promise<ProduceAudioResult> {
  const context = createReelContext({ film: long });
  const cut: ReelCut = { schema: "aideos.reelcut/1", source: "agent", long: { shots: Object.fromEntries(context.shots.map((s) => [s.id, s.hash])) },
    shots: long.shots.map((s) => ({ id: s.id, narration: TIGHT_NARRATION[s.id] })) };
  fs.mkdirSync(path.join(resolvePackageDir(slug), "reel"), { recursive: true });
  fs.writeFileSync(path.join(resolvePackageDir(slug), "reel/cut.json"), JSON.stringify(cut));
  return async (script, dir) => narration(script.split("\n").filter((line) => Object.values(TIGHT_NARRATION).includes(line)), REEL_SHOT_SECONDS, dir);
}

/** Zero-padded shot id for a one-based index in the synthetic splice fixtures. */
export const spliceShotId = (n: number): string => `s${String(n).padStart(2, "0")}`;

/** Number-free narration line for a splice fixture shot so reel number checks stay out of the way. */
const spliceShotLine = (n: number): string =>
  `The cargo ${["crosses", "leaves", "reaches", "passes", "climbs", "skips"][n % 6]} the ${["road", "gate", "bridge", "hill", "bank", "bay"][n % 6]} while the reader waits patiently here.`;

/** Resets a splice fixture package, copies its SVGs and builds the base film and narration stub. */
export function setupSplicePackage(slug: string, shotCount: number, longShotSec = 10): { pkg: string; base: Film; audio: ProduceAudioResult } {
  const pkg = resolvePackageDir(slug);
  fs.rmSync(pkg, { recursive: true, force: true });
  fs.mkdirSync(path.join(pkg, "visuals"), { recursive: true });
  for (const file of ["canvas", "road", "memory"]) fs.copyFileSync(path.join(SPLICE_SOURCE, `visuals/${file}.svg`), path.join(pkg, `visuals/${file}.svg`));
  const template = parseFilm(loadFixtureFilm("fixture-canvas-a"));
  const base: Film = { ...template, id: slug, scene: undefined, voiceover: { src: `videos/${slug}/voiceover.wav`, volume: 1, durationSec: shotCount * longShotSec },
    shots: Array.from({ length: shotCount }, (_, i) => ({ ...template.shots[0], id: spliceShotId(i + 1), dur: longShotSec, look: "all", stage: "none" as const, blocks: [], scriptText: spliceShotLine(i) })) };
  const audio = narration(base.shots.map((s) => s.scriptText ?? ""), base.shots.map((s) => s.dur));
  return { pkg, base, audio };
}

/** Builds a checked reel cut that drops the given one-based shot indices, with an optional splice setting. */
export function cutDropping(long: Film, drops: number[], splice?: ReelCut["splice"]): ReelCut {
  const context = createReelContext({ film: long });
  return { schema: "aideos.reelcut/1", source: "agent", long: { shots: Object.fromEntries(context.shots.map((s) => [s.id, s.hash])) }, ...(splice ? { splice } : {}),
    shots: context.shots.map((s, i) => drops.includes(i + 1) ? { id: s.id, drop: true as const, reason: "restates the previous shot" } : { id: s.id, narration: s.narration }) };
}
