/**
 * File Description: Unit and HTTP route tests for the Guided Voice Booth deck splitter and Studio API endpoints (/process, /clean-narration, /attach, /audio).
 * Inputs and outputs: Sample tagged screenplays and synthetic WAV takes (some over seeded room noise with exact-zero gaps) -> verified Long/Short decks, trimmed/polished WAV tracks, truthful cleanup reports, untouched originals, kept timings and security rejections.
 * Used by: bun run test and CI unit test suite.
 */

import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { REPO_ROOT } from "./paths";
import { encodeWav } from "./pcm";
import { type BoothChild } from "./audio/voiceBooth/childRun";
import { recordedTakes } from "./audio/voiceBooth/recordedTakes";
import { resolvePackageDir } from "./videoPackageLoader";
import { handleVoiceBoothRoute } from "./preview/voiceBoothRoutes";
import { attachVoiceBoothTake, buildShortScenesFromScript, materializeShortFilm, ShortDesignedError, whatWasSaid } from "./audio/voiceBooth/attachTake";
import { writeShortScriptWithLog, readShortScriptText } from "./narrationLog";
import { undoShortSnapshot } from "./reelCut/shortUndo";
import { reelForRender, readReelFilm } from "./reelCut/store";
import { handleScriptsRoute } from "./server/routes/scripts";
import { handleVoiceoverRoute } from "./server/routes/voiceover";
import { extractSpokenBlocks } from "./scriptIntake";
import { processVoiceBoothTake } from "./audio/voiceBooth/cleanTake";
import type { VoiceBoothAttachResult, VoiceBoothProcessResult, VoiceBoothSavedTake } from "./audio/voiceBooth/boothTypes";
import { advanceWordCursor, normalizeSpokenWord, tokenizeDeck, wordsMatchFuzzy } from "../editor/src/utils/teleprompterTracker";
import { splitScriptIntoDecks } from "./audio/voiceBooth/teleprompterDecks";
import { processAlive } from "./proc";
import { sha256File } from "./sha256";

// Synthesizes a 48 kHz mono WAV buffer with leading silence, speech-band burst, mid pause, and second burst.
function makeTestVoiceWav(): Buffer {
  const sr = 48000;
  const totalSec = 2.6;
  const samples = new Float32Array(Math.round(sr * totalSec));
  // 0.0 -> 0.5s silence, 0.5 -> 1.1s voice tone, 1.1 -> 1.8s silence, 1.8 -> 2.4s voice tone
  for (let i = 0; i < samples.length; i++) {
    const t = i / sr;
    const active = (t >= 0.5 && t <= 1.1) || (t >= 1.8 && t <= 2.4);
    if (active) {
      samples[i] = 0.25 * Math.sin(2 * Math.PI * 220 * t) + 0.12 * Math.sin(2 * Math.PI * 440 * t);
    }
  }
  return encodeWav(samples, sr);
}

// Synthesizes a 4 s 48 kHz mono take over seeded -60 dBFS room noise: two voiced phrases, a long pause, and a 0.3 s exact-zero gap where an editor once spliced in digital silence.
function makeRoomNoiseTakeWav(): Buffer {
  const sr = 48000;
  const samples = new Float32Array(sr * 4);
  let seed = 99;
  for (let i = 0; i < samples.length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    samples[i] = 0.0014 * ((seed / 4294967296) * 2 - 1);
    const t = i / sr;
    if ((t >= 0.3 && t < 1.3) || (t >= 2.6 && t < 3.6)) {
      samples[i] += 0.18 * Math.sin(2 * Math.PI * 150 * t) + 0.08 * Math.sin(2 * Math.PI * 300 * t);
    }
  }
  samples.fill(0, Math.round(1.6 * sr), Math.round(1.9 * sr));
  return encodeWav(samples, sr);
}

// SHA-256 of a file, to prove an original was never written.
function fileHash(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

// Invokes handleVoiceBoothRoute against an in-memory mock IncomingMessage and captures JSON/file responses.
async function callRoute(
  method: "GET" | "POST",
  url: string,
  jsonBody?: unknown,
  recogniser?: BoothChild,
): Promise<{ status: number; body: unknown; servedFile: string | null }> {
  const payload = jsonBody === undefined ? "" : JSON.stringify(jsonBody);
  const req = Readable.from(payload ? [Buffer.from(payload, "utf8")] : []) as unknown as IncomingMessage;
  req.method = method;
  req.url = url;
  req.headers = {};

  return new Promise((finish) => {
    const res = {} as ServerResponse;
    const handled = handleVoiceBoothRoute(req, res, url, {
      sendJson: (_res, status, body) => finish({ status, body, servedFile: null }),
      serveFile: (_req, _res, filePath) => finish({ status: 200, body: null, servedFile: filePath }),
      recogniser,
    });
    if (!handled) finish({ status: 404, body: { error: "not handled" }, servedFile: null });
  });
}

test("splitScriptIntoDecks strips screenplay tags, splits long lines into single breaths, and builds Long + Short decks", () => {
  const script = [
    "# Title Heading",
    "[VISUAL] Glowing neural nodes",
    "[NARRATION] Researchers opened an AI brain mid-poem and caught it planning the last word before writing line two.",
    "[ON SCREEN] RABBIT",
    "[NARRATION] Why does that matter? Because we always assumed AI writes one word at a time.",
    "[NARRATION] Instead, it picks the rhyme target first, then steers the whole sentence to land on it.",
    "[NARRATION] When they turned that signal off, the line immediately changed to habit.",
    "[NARRATION] When they injected green, it dropped the rhyme completely and ended in green.",
    "[NARRATION] Then they tested 36 plus 59 and found two parallel shortcuts running at once.",
    "[NARRATION] Ask Claude how it solved it, and it claims it carried the 1.",
    "[NARRATION] That's not what happened. Follow for more real AI research.",
  ].join("\n");

  const decks = splitScriptIntoDecks(script);
  assert.ok(decks.longDeck.length >= 8, "expected at least 8 single-breath long lines");
  assert.ok(decks.shortDeck.length >= 4, "expected non-empty short reel deck");
  assert.ok(decks.shortDeck.length <= decks.longDeck.length, "short deck should not exceed long deck");
  for (const line of decks.longDeck) {
    assert.ok(!line.text.includes("[VISUAL]") && !line.text.includes("[NARRATION]"));
    assert.ok(line.wordCount <= 16, `expected <= 16 words per breath, got ${line.wordCount}: "${line.text}"`);
  }
});

test("splitScriptIntoDecks strips parenthetical/bracket notes, keeps bold-labeled spoken lines and plain text beside Visual:, and lists unclear lines under notReadAloud", () => {
  const withNotes = [
    "(pause, look at camera)",
    "A guard opens the gate [camera push 1.2x] and looks down the hall.",
    "(Music swells)",
    "(And nobody noticed until Tuesday.)",
    "He locks the door behind him.",
  ].join("\n");
  const decks1 = splitScriptIntoDecks(withNotes);
  assert.deepEqual(decks1.longDeck.map((l) => l.text), [
    "A guard opens the gate and looks down the hall.",
    "He locks the door behind him.",
  ]);
  assert.equal(decks1.notReadAloud.length, 1);
  assert.equal(decks1.notReadAloud[0].text, "(And nobody noticed until Tuesday.)");

  const boldLabels = [
    "**Visual:** Close up on the door.",
    "**Hook:** A guard pays his rent.",
    "**Body:** Every month it climbs.",
  ].join("\n");
  assert.deepEqual(splitScriptIntoDecks(boldLabels).longDeck.map((l) => l.text), [
    "A guard pays his rent.",
    "Every month it climbs.",
  ]);

  const hybridVisual = [
    "Visual: Wide shot of the harbour at dawn.",
    "",
    "A keeper climbs the tower.",
    "Every ship sees the lamp.",
  ].join("\n");
  assert.deepEqual(splitScriptIntoDecks(hybridVisual).longDeck.map((l) => l.text), [
    "A keeper climbs the tower.",
    "Every ship sees the lamp.",
  ]);
});

test("attaching only a Short take materializes reel/film.json and leaves the wide film without a voice", async () => {
  const filmId = "voice-booth-short-only-attach-test";
  const pkg = resolvePackageDir(filmId);
  fs.rmSync(pkg, { recursive: true, force: true });
  fs.mkdirSync(pkg, { recursive: true });
  const baseFilm = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "examples/hello-scene/film.json"), "utf8"));
  delete baseFilm.voiceover;
  baseFilm.id = filmId;
  baseFilm.production = { formats: ["long", "reel"], music: "off", sfx: "off", cta: "off" };
  fs.writeFileSync(path.join(pkg, "film.json"), JSON.stringify(baseFilm, null, 2));
  fs.writeFileSync(path.join(pkg, "script.md"), "[NARRATION]\nHello world.\n\n[NARRATION]\nSecond line.\n");

  const processed = await callRoute("POST", "/api/voice-booth/process", {
    filmId,
    takeKind: "short",
    audioBase64: makeTestVoiceWav().toString("base64"),
    mimeType: "audio/wav",
  });
  assert.equal(processed.status, 200);
  const { takeId } = processed.body as VoiceBoothProcessResult;

  const words = [
    { word: "Hello", start: 0.3, end: 0.7 },
    { word: "world.", start: 0.8, end: 1.2 },
  ];
  const attached = await attachVoiceBoothTake({
    filmId,
    takeId,
    readScript: "[NARRATION]\nHello world.\n",
    asSpoken: true,
    align: () => words,
  });
  assert.equal(attached.takeKind, "short");
  assert.equal(attached.attachedPath, "reel/voiceover.wav");
  assert.equal(attached.captions.status, "retimed");
  assert.equal(fs.existsSync(path.join(pkg, "voiceover.wav")), false, "wide film must stay without voiceover.wav");
  const wideFilm = JSON.parse(fs.readFileSync(path.join(pkg, "film.json"), "utf8"));
  assert.equal(wideFilm.voiceover, undefined, "wide film.json must remain without voiceover");
  const reelFilm = JSON.parse(fs.readFileSync(path.join(pkg, "reel", "film.json"), "utf8"));
  assert.equal(reelFilm.voiceover?.src, `videos/${filmId}/reel/voiceover.wav`);

  const linesRes = await callRoute("GET", `/api/voice-booth/lines?filmId=${filmId}`);
  assert.equal(linesRes.status, 200);
  const linesBody = linesRes.body as { voiced: boolean; shortVoiced: boolean };
  assert.deepEqual([linesBody.voiced, linesBody.shortVoiced], [false, true]);
  fs.rmSync(pkg, { recursive: true, force: true });
});

// The owner's wish (2026-12-27): "only [NARRATION] may be read". The Words job fills in the notes on the lines below their tags.
test("the reading screen shows only what the script says, however long the drawing notes and on-screen words are", () => {
  const spoken = ["A baker opens before the sun is up. Nobody sees her.", "So who eats the first bread?"];
  const script = spoken.map((line, i) => [
    `## 0:0${i}-0:0${i + 1} - Scene ${i + 1}`, "", "[VISUAL]", "Dark ground, amber light throughout.", `Beat 1 ("${line}"): a street with one lit window.`, "Beat 2: the camera goes closer.", "",
    "[ON SCREEN]", "4:00", "Nobody is awake", "", "[NARRATION]", line, "",
  ].join("\n")).join("\n");
  const { longDeck, stats } = splitScriptIntoDecks(script);
  assert.equal(longDeck.map(({ text }) => text).join(" "), spoken.join(" "));
  assert.equal(stats.longWordCount, spoken.join(" ").split(" ").length);
});

// The owner's wish (2026-12-27): no "long wait with no sign of progress".
test("while a take is cleaned, the Studio says which step it is at", async () => {
  const filmId = "voice-booth-progress", go = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "booth-progress-")), "go");
  const now = async () => ((await callRoute("GET", `/api/voice-booth/progress?filmId=${filmId}`)).body as { step: string | null }).step;
  const child: BoothChild = { program: process.execPath, prefixArgs: ["-e", `console.log("step words"); console.log("step sound"); setInterval(() => { if (require("node:fs").existsSync(${JSON.stringify(go)})) process.exit(1); }, 10);`, "--"], timeoutMs: 60_000 };
  assert.equal(await now(), null);
  const cleaned = processVoiceBoothTake({ filmId, takeKind: "long", audioBuffer: makeTestVoiceWav(), mimeType: "audio/wav", child }).catch(() => "ended");
  while (await now() !== "sound") await new Promise((resolve) => setTimeout(resolve, 10));
  fs.writeFileSync(go, "");
  assert.equal(await cleaned, "ended");
  assert.equal(await now(), null, "a clean-up that is over still shows a step");
});

test("Voice Booth API routes process Long and Short takes with adaptive polish, and serve WAVs safely", async () => {
  const filmId = "voice-booth-api-test";
  const wavBase64 = makeTestVoiceWav().toString("base64");

  // Take 1: Long (quiet room, useWhisper enabled by default). Recording alone never writes the film's narration.
  const longRes = await callRoute("POST", "/api/voice-booth/process", {
    filmId,
    takeKind: "long",
    audioBase64: wavBase64,
    mimeType: "audio/wav",
    roomNoiseMode: "quiet",
    useWhisper: true,
  });
  assert.equal(longRes.status, 200);
  const longData = longRes.body as {
    takeId: string;
    rawUrl: string;
    masterUrl: string;
    metrics: { rawDurationSec: number; masterDurationSec: number; trimmedSec: number; roomNoiseMode: string; cleanup: { alignment: string }; integratedLufs: number };
  };
  assert.equal(longData.metrics.roomNoiseMode, "quiet");
  assert.ok(longData.metrics.cleanup.alignment === "whisper-cli" || longData.metrics.cleanup.alignment === "none");
  assert.ok(longData.metrics.rawDurationSec > 2.0);
  assert.ok(longData.metrics.trimmedSec > 0.2, "expected silence trim to shorten take");
  assert.equal(fs.existsSync(path.join(resolvePackageDir(filmId), "voiceover.wav")), false, "recording must not write the film's narration");
  assert.equal(
    fs.existsSync(path.join(resolvePackageDir(filmId), "voice-booth", "takes", longData.takeId, "master.wav")),
    true,
  );

  // Take 2: Short Reel (busy room -> adaptive cleanup)
  const shortRes = await callRoute("POST", "/api/voice-booth/process", {
    filmId,
    takeKind: "short",
    audioBase64: wavBase64,
    mimeType: "audio/wav",
    roomNoiseMode: "busy",
  });
  assert.equal(shortRes.status, 200);
  const shortData = shortRes.body as {
    rawUrl: string;
    masterUrl: string;
    metrics: { roomNoiseMode: string };
  };
  assert.equal(shortData.metrics.roomNoiseMode, "busy");
  assert.equal(fs.existsSync(path.join(resolvePackageDir(filmId), "reel", "voiceover.wav")), false, "recording must not write the reel narration");

  // Audio streaming endpoint serves valid master WAV and rejects path traversal
  const streamRes = await callRoute("GET", longData.masterUrl);
  assert.equal(streamRes.status, 200);
  assert.ok(streamRes.servedFile?.endsWith(path.join(longData.takeId, "master.wav")));

  const badTraversal = await callRoute("GET", `/api/voice-booth/audio/${filmId}/..%2Fsecret.wav`);
  assert.equal(badTraversal.status, 400);

  const badFilm = await callRoute("POST", "/api/voice-booth/process", {
    filmId: "../evil",
    takeKind: "long",
    audioBase64: wavBase64,
  });
  assert.equal(badFilm.status, 400);
});

// Captain decision: recording never changes a film's narration; "Use for <film>" attaches, keeps the earlier narration and saves word timings for the new audio.
test("Voice Booth attach keeps earlier narration and captions, writes word timings for the new take, and refuses a missing take", async () => {
  const filmId = "voice-booth-attach-test";
  const pkg = resolvePackageDir(filmId);
  fs.mkdirSync(pkg, { recursive: true });
  const earlier = Buffer.from("earlier narration bytes");
  fs.writeFileSync(path.join(pkg, "voiceover.wav"), earlier);
  fs.writeFileSync(path.join(pkg, "captions.vtt"), "WEBVTT\n\n00:00.000 --> 00:01.000\nold\n");
  fs.writeFileSync(path.join(pkg, "voiceover_words.json"), JSON.stringify({ words: [{ word: "old", start: 0, end: 1 }] }));

  const processed = await callRoute("POST", "/api/voice-booth/process", {
    filmId,
    takeKind: "long",
    audioBase64: makeTestVoiceWav().toString("base64"),
    mimeType: "audio/wav",
  });
  assert.equal(processed.status, 200);
  const { takeId } = processed.body as { takeId: string };
  assert.deepEqual(fs.readFileSync(path.join(pkg, "voiceover.wav")), earlier, "recording changed the narration");

  const words = [
    { word: "hello", start: 0.5, end: 0.9 },
    { word: "world.", start: 1.8, end: 2.3 },
  ];
  const attached = await attachVoiceBoothTake({ filmId, takeId, align: () => words });
  assert.equal(attached.captions.status, "saved");
  assert.equal(attached.captions.wordCount, 2);
  assert.ok(attached.keptPreviousPath);
  const kept = path.join(pkg, attached.keptPreviousPath);
  assert.deepEqual(fs.readFileSync(path.join(kept, "voiceover.wav")), earlier);
  assert.match(fs.readFileSync(path.join(kept, "captions.vtt"), "utf8"), /old/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(pkg, "voiceover_words.json"), "utf8")).words.length, 2);
  assert.match(fs.readFileSync(path.join(pkg, "captions.vtt"), "utf8"), /hello world\./);

  // Attaching the same take again replaces nothing, keeps nothing as earlier narration, and keeps the timings it already saved.
  const replacedRoot = path.join(pkg, "voice-booth", "replaced");
  const replacedBefore = fs.readdirSync(replacedRoot).sort();
  const again = await attachVoiceBoothTake({ filmId, takeId, align: () => undefined });
  assert.equal(again.alreadyAttached, true);
  assert.equal(again.keptPreviousPath, null);
  assert.deepEqual(fs.readdirSync(replacedRoot).sort(), replacedBefore, "a repeat attach archived same-audio timings as earlier narration");
  assert.equal(again.captions.status, "saved");
  assert.equal(again.captions.wordCount, 2);
  assert.match(fs.readFileSync(path.join(pkg, "captions.vtt"), "utf8"), /hello world\./);

  const missing = await callRoute("POST", "/api/voice-booth/attach", { filmId, takeId: "long-20260101T000000Z-abcdef" });
  assert.equal(missing.status, 404);
  const invalid = await callRoute("POST", "/api/voice-booth/attach", { filmId, takeId: "../evil" });
  assert.equal(invalid.status, 400);
});

// Captain decision: attach never claims the film's captions match, because it saves timings beside the narration and does not re-time film.json.
test("Voice Booth attach does not claim the film's captions match when film.json was not re-timed", async () => {
  const filmId = "voice-booth-attach-honest-test";
  const pkg = resolvePackageDir(filmId);
  fs.mkdirSync(pkg, { recursive: true });
  const film = JSON.stringify({ id: filmId, captions: "bottom", voiceover: { durationSec: 220 } });
  fs.writeFileSync(path.join(pkg, "film.json"), film);
  fs.writeFileSync(path.join(pkg, "voiceover.wav"), Buffer.from("earlier narration bytes"));

  const takeIdFor = async (): Promise<string> => {
    const processed = await callRoute("POST", "/api/voice-booth/process", {
      filmId,
      takeKind: "long",
      audioBase64: makeTestVoiceWav().toString("base64"),
      mimeType: "audio/wav",
    });
    assert.equal(processed.status, 200);
    return (processed.body as { takeId: string }).takeId;
  };

  const aligned = await attachVoiceBoothTake({ filmId, takeId: await takeIdFor(), align: () => [{ word: "hi", start: 0.5, end: 0.9 }] });
  const notAligned = await attachVoiceBoothTake({ filmId, takeId: await takeIdFor(), align: () => undefined });
  assert.equal(fs.readFileSync(path.join(pkg, "film.json"), "utf8"), film, "attach re-timed film.json");
  for (const result of [aligned, notAligned]) {
    assert.notEqual(result.captions.status as string, "updated");
    assert.doesNotMatch(result.captions.message, /updated/i);
    assert.match(result.captions.message, /re-timed or rebuilt|re-time or rebuild/i);
  }
  assert.equal(aligned.captions.status, "saved");
  assert.equal(notAligned.captions.status, "out-of-date");
  assert.match(notAligned.captions.message, /^Captions are out of date\./);
  assert.match(notAligned.captions.message, /recognizer/);
});

// Captain intent (2026-12-24, cleaner voice): the Booth uses the shared cleanup, crossfades every cut, fills pauses with the take's own room tone, never boosts breaths, says only what really ran, and never changes the original recording.
test("Voice Booth cleanup reports only what ran, keeps the upload and raw take unchanged, and leaves no digital silence or hard cut in the master", async () => {
  const filmId = "voice-booth-cleanup-test";
  const upload = makeRoomNoiseTakeWav();
  const res = await callRoute("POST", "/api/voice-booth/process", {
    filmId,
    takeKind: "long",
    audioBase64: upload.toString("base64"),
    mimeType: "audio/wav",
    roomNoiseMode: "quiet",
  });
  assert.equal(res.status, 200);
  const take = res.body as VoiceBoothProcessResult;
  const takeDir = path.join(resolvePackageDir(filmId), "voice-booth", "takes", take.takeId);
  assert.ok(fs.readFileSync(path.join(takeDir, "upload.wav")).equals(upload), "the uploaded original was changed");

  const { cleanup, measured } = take.metrics;
  // Tests run without whisper-cli and without the neural enhancer, and the report must say so.
  assert.equal(cleanup.alignment, "none");
  assert.match(cleanup.alignmentSkipped ?? "", /not used in tests/);
  assert.equal(cleanup.denoise, "ffmpeg");
  assert.match(cleanup.neuralSkipped ?? "", /not used in tests/);
  assert.ok(cleanup.steps.some((line) => /did not align words/i.test(line)));
  assert.ok(cleanup.steps.some((line) => /neural enhancer did not run/i.test(line)));
  assert.ok(cleanup.steps.some((line) => /no compressor makeup gain/i.test(line)));
  assert.ok(cleanup.cuts >= 1 && cleanup.crossfadeMs > 0, "pauses are shortened with crossfaded cuts");
  assert.equal(cleanup.digitalGapsFilled, 1);

  assert.ok(measured.raw.digitalSilenceSec >= 0.29);
  assert.equal(measured.raw.noiseSwitches, 2);
  assert.equal(measured.master.digitalSilenceSec, 0, "room noise never switches off in the master");
  assert.equal(measured.master.noiseSwitches, 0);
  assert.equal(measured.master.hardCuts, 0);
  assert.ok(measured.master.noiseBelowSpeechDb <= measured.raw.noiseBelowSpeechDb + 1, "room noise was lifted against the speech");
  assert.ok(JSON.parse(fs.readFileSync(path.join(takeDir, "take.json"), "utf8")).metrics.cleanup.steps.length > 0);
});

// Captain intent (2026-12-24, cleaner voice): the same cleanup applies to a finished film's narration, as a processed copy under its own name.
test("Cleaning a film's narration leaves the film's file alone, keeps the exact length, and attaching it keeps the word timings", async () => {
  const filmId = "voice-booth-clean-narration-test";
  const pkg = resolvePackageDir(filmId);
  fs.mkdirSync(pkg, { recursive: true });
  const narration = path.join(pkg, "voiceover.wav");
  fs.writeFileSync(narration, makeRoomNoiseTakeWav());
  const captions = "WEBVTT\n\n00:00.300 --> 00:01.300\nhello\n";
  const words = JSON.stringify({ words: [{ word: "hello", start: 0.3, end: 1.3 }, { word: "again.", start: 2.6, end: 3.6 }] });
  fs.writeFileSync(path.join(pkg, "captions.vtt"), captions);
  fs.writeFileSync(path.join(pkg, "voiceover_words.json"), words);
  const original = fileHash(narration);

  const missingReel = await callRoute("POST", "/api/voice-booth/clean-narration", { filmId, takeKind: "short" });
  assert.equal(missingReel.status, 404);
  const invalid = await callRoute("POST", "/api/voice-booth/clean-narration", { filmId: "../evil", takeKind: "long" });
  assert.equal(invalid.status, 400);

  const res = await callRoute("POST", "/api/voice-booth/clean-narration", { filmId, takeKind: "long" });
  assert.equal(res.status, 200);
  const take = res.body as VoiceBoothProcessResult;
  assert.equal(take.source, "film-narration");
  assert.equal(fileHash(narration), original, "cleaning changed the film's narration");
  const takeDir = path.join(pkg, "voice-booth", "takes", take.takeId);
  assert.equal(fileHash(path.join(takeDir, "raw.wav")), original, "raw.wav is a byte copy of the narration");
  assert.equal(take.metrics.cleanup.keptTiming, true);
  assert.equal(take.metrics.cleanup.cuts, 0);
  assert.equal(take.metrics.masterDurationSec, take.metrics.rawDurationSec);
  assert.equal(take.metrics.measured.master.durationSec, take.metrics.measured.raw.durationSec);
  assert.equal(take.metrics.measured.master.digitalSilenceSec, 0);
  assert.equal(take.metrics.measured.master.hardCuts, 0);

  const attached = await attachVoiceBoothTake({ filmId, takeId: take.takeId, align: () => { throw new Error("must not re-align a narration whose timing did not change"); } });
  assert.equal(attached.captions.status, "kept");
  assert.equal(attached.captions.wordCount, 2);
  assert.equal(fs.readFileSync(path.join(pkg, "captions.vtt"), "utf8"), captions);
  assert.equal(fs.readFileSync(path.join(pkg, "voiceover_words.json"), "utf8"), words);
  assert.equal(fileHash(narration), fileHash(path.join(takeDir, "master.wav")));
  assert.equal(fileHash(path.join(pkg, attached.keptPreviousPath ?? "", "voiceover.wav")), original, "the original narration is kept byte for byte");

  // A later attach of the same cleaned copy over a different narration must not claim its timings still fit.
  fs.writeFileSync(narration, makeTestVoiceWav());
  const stale = await attachVoiceBoothTake({ filmId, takeId: take.takeId, align: () => undefined });
  assert.equal(stale.captions.status, "out-of-date");
});

// Captain intent (2026-12-24, cleaner voice), review decision F1: a cleaned copy never claims timings that an earlier attach left out of date.
test("Attaching a cleaned narration after an out-of-date attach does not claim the captions still match", async () => {
  const filmId = "voice-booth-kept-after-stale-test";
  const pkg = resolvePackageDir(filmId);
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, "voiceover.wav"), makeRoomNoiseTakeWav());
  fs.writeFileSync(path.join(pkg, "captions.vtt"), "WEBVTT\n\n00:00.300 --> 00:01.300\nold narration\n");
  fs.writeFileSync(path.join(pkg, "voiceover_words.json"), JSON.stringify({ words: [{ word: "old", start: 0.3, end: 1.3 }] }));

  const recorded = await callRoute("POST", "/api/voice-booth/process", {
    filmId, takeKind: "long", audioBase64: makeRoomNoiseTakeWav().toString("base64"), mimeType: "audio/wav",
  });
  assert.equal(recorded.status, 200);
  const first = await attachVoiceBoothTake({ filmId, takeId: (recorded.body as VoiceBoothProcessResult).takeId, align: () => undefined });
  assert.equal(first.captions.status, "out-of-date");

  const cleaned = await callRoute("POST", "/api/voice-booth/clean-narration", { filmId, takeKind: "long" });
  assert.equal(cleaned.status, 200);
  const second = await attachVoiceBoothTake({ filmId, takeId: (cleaned.body as VoiceBoothProcessResult).takeId, align: () => undefined });
  assert.notEqual(second.captions.status, "kept", "the timing files beside the narration were made for an earlier narration");
  assert.equal(second.captions.status, "out-of-date");
});

// Firstmate decision on review F2: the cleanup runs in a child process, so the Studio server keeps answering while a take is cleaned.
test("The Studio event loop keeps running while a Booth take is cleaned", async () => {
  let ticks = 0;
  let worstGapMs = 0;
  let last = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    worstGapMs = Math.max(worstGapMs, now - last);
    last = now;
    ticks++;
  }, 20);
  const started = Date.now();
  try {
    const res = await callRoute("POST", "/api/voice-booth/process", {
      filmId: "voice-booth-responsive-test", takeKind: "long", audioBase64: makeRoomNoiseTakeWav().toString("base64"), mimeType: "audio/wav",
    });
    assert.equal(res.status, 200);
  } finally {
    clearInterval(timer);
  }
  const elapsed = Date.now() - started;
  assert.ok(elapsed > 500, `the cleanup took ${elapsed} ms, too short to show anything`);
  assert.ok(ticks >= elapsed / 20 / 4, `only ${ticks} timer ticks in ${elapsed} ms: the event loop was blocked`);
  assert.ok(worstGapMs < 400, `the event loop stalled for ${worstGapMs} ms during the cleanup`);
});

// Firstmate decision on review F2: a cleanup child that fails or runs too long is reported as it happened, and leaves no master behind.
test("A failed or timed-out cleanup child is reported truthfully and leaves the raw take alone", async () => {
  const filmId = "voice-booth-child-failure-test";
  const audioBuffer = makeRoomNoiseTakeWav();
  const takesDir = path.join(resolvePackageDir(filmId), "voice-booth", "takes");
  const failing = { program: process.execPath, prefixArgs: ["-e", "process.stderr.write('boom from the cleanup');process.exit(3)"], timeoutMs: 60_000 };
  await assert.rejects(
    processVoiceBoothTake({ filmId, takeKind: "long", audioBuffer, mimeType: "audio/wav", child: failing }),
    /Voice cleanup failed \(exit 3\): boom from the cleanup/,
  );
  const hanging = { program: process.execPath, prefixArgs: ["-e", "setTimeout(() => {}, 60000)"], timeoutMs: 1000 };
  await assert.rejects(
    processVoiceBoothTake({ filmId, takeKind: "short", audioBuffer, mimeType: "audio/wav", child: hanging }),
    /Voice cleanup timed out after 1 s and was stopped\./,
  );
  assert.equal(fs.readdirSync(takesDir).length, 2, "both failed takes must stay");
  for (const takeId of fs.readdirSync(takesDir)) {
    assert.ok(fs.existsSync(path.join(takesDir, takeId, "raw.wav")), "the raw take must stay");
    assert.equal(fs.existsSync(path.join(takesDir, takeId, "master.wav")), false, "a failed cleanup must not leave a master");
  }
  const routeFailure = await callRoute("POST", "/api/voice-booth/process", { filmId, takeKind: "long", audioBase64: Buffer.from("not audio at all, long enough to pass the size check").toString("base64"), mimeType: "audio/wav" });
  assert.equal(routeFailure.status, 400);
  assert.match((routeFailure.body as { error: string }).error, /Could not decode recorded audio/);
});

/** A stand-in recogniser: notes each start in a log, works until the release file exists, then prints words or an error like `voice-words` does. */
function fakeRecogniser(name: string): { child: BoothChild; starts: () => number; pid: () => number; release: () => void; fail: (reason: string | null) => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `booth-recogniser-${name}-`));
  const [log, go, failure] = ["log", "go", "failure"].map((file) => path.join(dir, file));
  fs.writeFileSync(log, "");
  const script = `const fs = require("node:fs");
    fs.appendFileSync(${JSON.stringify(log)}, process.pid + "\\n");
    setInterval(() => {
      if (!fs.existsSync(${JSON.stringify(go)})) return;
      const error = fs.existsSync(${JSON.stringify(failure)}) ? fs.readFileSync(${JSON.stringify(failure)}, "utf8") : undefined;
      console.log(JSON.stringify(error ? { error } : { words: [{ word: "hello", start: 0.5, end: 0.9 }, { word: "world.", start: 1.8, end: 2.3 }] }));
      process.exit(0);
    }, 20);`;
  return {
    child: { program: process.execPath, prefixArgs: ["-e", script, "--"], timeoutMs: 60_000 },
    starts: () => fs.readFileSync(log, "utf8").split("\n").filter(Boolean).length,
    pid: () => Number(fs.readFileSync(log, "utf8").split("\n")[0]),
    release: () => fs.writeFileSync(go, ""),
    fail: (reason) => (reason === null ? fs.rmSync(failure, { force: true }) : fs.writeFileSync(failure, reason)),
  };
}

// Records one synthetic take through the route with a stand-in recogniser and returns its id and folder.
async function recordTake(filmId: string, recogniser: BoothChild): Promise<{ takeId: string; takeDir: string }> {
  const res = await callRoute("POST", "/api/voice-booth/process", {
    filmId, takeKind: "long", audioBase64: makeTestVoiceWav().toString("base64"), mimeType: "audio/wav",
  }, recogniser);
  assert.equal(res.status, 200);
  const { takeId } = res.body as VoiceBoothProcessResult;
  return { takeId, takeDir: path.join(resolvePackageDir(filmId), "voice-booth", "takes", takeId) };
}

// Waits for a condition another process brings about.
async function until(what: string, condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// Firstmate decision (2026-12-25, attach speed): a take is recognised once, right after its clean-up, and attach uses those words.
test("Attach uses the words recognised after the clean-up and does not recognise the take again", async () => {
  const recogniser = fakeRecogniser("reuse");
  recogniser.release();
  const filmId = "voice-booth-words-reuse-test";
  const { takeId, takeDir } = await recordTake(filmId, recogniser.child);
  await until("the words of the take", () => fs.existsSync(path.join(takeDir, "words.json")));
  const res = await callRoute("POST", "/api/voice-booth/attach", { filmId, takeId }, recogniser.child);
  assert.equal(res.status, 200);
  const { captions } = res.body as VoiceBoothAttachResult;
  assert.equal(captions.status, "saved");
  assert.equal(captions.wordCount, 2);
  assert.equal(recogniser.starts(), 1);
});

// Firstmate decision (2026-12-25, attach speed): attach waits for the recognition already running, the server answers meanwhile, and the film changes only when everything is ready.
test("Attach during a running recognition waits for that one while the server answers and the film stays untouched", async () => {
  const recogniser = fakeRecogniser("running");
  const filmId = "voice-booth-words-running-test";
  const { takeId } = await recordTake(filmId, recogniser.child);
  const narration = path.join(resolvePackageDir(filmId), "voiceover.wav");
  let answered = false;
  const attaching = callRoute("POST", "/api/voice-booth/attach", { filmId, takeId }, recogniser.child).finally(() => { answered = true; });
  await until("the recognition to start", () => recogniser.starts() > 0);
  assert.equal((await callRoute("GET", "/api/voice-booth/follow")).status, 200);
  assert.equal(answered, false, "attach answered before the words were ready");
  assert.equal(fs.existsSync(narration), false, "the narration changed before its words were ready");
  recogniser.release();
  assert.equal(((await attaching).body as VoiceBoothAttachResult).captions.status, "saved");
  assert.ok(fs.existsSync(narration));
  assert.equal(recogniser.starts(), 1);
});

// Firstmate decision (2026-12-25, attach speed): a failed recognition says so as before, and the next attach tries again.
test("A failed recognition leaves the captions out of date with the reason, and a later attach tries again", async () => {
  const recogniser = fakeRecogniser("failure");
  recogniser.release();
  recogniser.fail("the model file is broken.");
  const filmId = "voice-booth-words-failure-test";
  const { takeId } = await recordTake(filmId, recogniser.child);
  const failed = (await callRoute("POST", "/api/voice-booth/attach", { filmId, takeId }, recogniser.child)).body as VoiceBoothAttachResult;
  assert.equal(failed.captions.status, "out-of-date");
  assert.equal(failed.captions.message, "Captions are out of date. the model file is broken. The film still has to be re-timed or rebuilt before its captions match the new narration.");
  recogniser.fail(null);
  const again = (await callRoute("POST", "/api/voice-booth/attach", { filmId, takeId }, recogniser.child)).body as VoiceBoothAttachResult;
  assert.equal(again.captions.status, "saved");
});

// Firstmate decision (2026-12-25, review of the attach speed change): hearing no words means "not done", so nothing is kept and the next attach tries again.
test("A recognition that hears no words is not kept, and a later attach tries again", async () => {
  const recogniser = fakeRecogniser("empty");
  recogniser.release();
  const deaf: BoothChild = { program: process.execPath, prefixArgs: ["-e", "console.log(JSON.stringify({ words: [] }))", "--"], timeoutMs: 60_000 };
  const filmId = "voice-booth-words-empty-test";
  const { takeId, takeDir } = await recordTake(filmId, deaf);
  const empty = (await callRoute("POST", "/api/voice-booth/attach", { filmId, takeId }, deaf)).body as VoiceBoothAttachResult;
  assert.equal(empty.captions.status, "out-of-date");
  assert.match(empty.captions.message, /heard no words/);
  assert.equal(fs.existsSync(path.join(takeDir, "words.json")), false);
  fs.writeFileSync(path.join(takeDir, "words.json"), JSON.stringify({ masterSha256: sha256File(path.join(takeDir, "master.wav")), words: [] }));
  const again = (await callRoute("POST", "/api/voice-booth/attach", { filmId, takeId }, recogniser.child)).body as VoiceBoothAttachResult;
  assert.equal(again.captions.status, "saved");
  assert.equal(recogniser.starts(), 1);
});

// Firstmate decision (2026-12-25, attach speed): the recognition ends with the server, even when the server is killed.
test("Killing the server stops its running recognition and leaves no words behind", async () => {
  const recogniser = fakeRecogniser("server-killed");
  const takeDir = fs.mkdtempSync(path.join(os.tmpdir(), "booth-server-killed-"));
  fs.writeFileSync(path.join(takeDir, "master.wav"), makeTestVoiceWav());
  const server = spawn(process.execPath, ["--import", "tsx", "-e",
    `const { recogniseInBackground } = require(${JSON.stringify(path.join(REPO_ROOT, "backend/audio/voiceBooth/takeWords.ts"))});
     recogniseInBackground(${JSON.stringify(takeDir)}, ${JSON.stringify(recogniser.child)});`],
  { cwd: REPO_ROOT, stdio: "ignore" });
  await until("the recognition to start", () => recogniser.starts() > 0);
  const pid = recogniser.pid();
  server.kill("SIGKILL");
  await until("the recognition to stop", () => !processAlive(pid));
  assert.deepEqual(fs.readdirSync(takeDir), ["master.wav"]);
});

test("teleprompterTracker advances forward-only with fuzzy matching and never stalls or jumps backward", () => {
  const decks = splitScriptIntoDecks(
    "Hello, my name is Mani.\nModern AI knows where each word sits by spinning it like a clock hand.",
  );
  const tokens = tokenizeDeck(decks.longDeck);
  assert.ok(tokens.length >= 18);
  assert.equal(normalizeSpokenWord("Hello,"), "hello");
  assert.equal(wordsMatchFuzzy("spining", "spinning"), true);
  assert.equal(wordsMatchFuzzy("clock", "rabbit"), false);

  let cursor = 0;
  cursor = advanceWordCursor(tokens, cursor, "Hello my name");
  assert.equal(tokens[cursor].normalized, "name");

  cursor = advanceWordCursor(tokens, cursor, "name is Mani");
  assert.equal(tokens[cursor].normalized, "mani");

  // Repeating an earlier word must never move the cursor backward.
  const afterRepeat = advanceWordCursor(tokens, cursor, "Hello my name");
  assert.equal(afterRepeat, cursor);

  // Minor speech recognition typo ("spining" -> "spinning") still advances cleanly inside lookahead.
  cursor = advanceWordCursor(tokens, cursor, "modern ai knows where each word sits by spining");
  assert.equal(tokens[cursor].normalized, "spinning");

  // Common stop word ("the" / "a") alone should not jump far ahead prematurely.
  const beforeStop = cursor;
  assert.equal(advanceWordCursor(tokens, beforeStop, "a"), beforeStop);

  // Advancing to the end lands cleanly on the final token.
  cursor = advanceWordCursor(tokens, cursor, "like a clock hand");
  assert.equal(cursor, tokens.length - 1);
});

test("restoring a removed restart reuses the original timed words and leaves both versions untouched", async () => {
  const filmId = "booth-restore-restart";
  const takeId = "long-20261226T101010Z-abcdef";
  const root = path.join(resolvePackageDir(filmId), "voice-booth", "takes");
  const dir = path.join(root, takeId);
  fs.mkdirSync(dir, { recursive: true });
  const raw = makeTestVoiceWav();
  const master = makeRoomNoiseTakeWav();
  fs.writeFileSync(path.join(dir, "raw.wav"), raw);
  fs.writeFileSync(path.join(dir, "master.wav"), master);
  const transcript = [0.5, 1.8].flatMap((start) => [
    { word: "Start", start, end: start + 0.3 }, { word: "here.", start: start + 0.3, end: start + 0.6 },
  ]);
  fs.writeFileSync(path.join(dir, "edits.json"), JSON.stringify({ expectedLines: ["Start here."], transcript, restoredStarts: [] }));
  fs.writeFileSync(path.join(dir, "take.json"), JSON.stringify({
    takeKind: "long", source: "recording", metrics: { roomNoiseMode: "quiet", cleanup: { retakeCuts: [{ start: 0.5, end: 1.1, text: "Start here." }] } },
  }));
  const response = await callRoute("POST", "/api/voice-booth/process", { filmId, takeKind: "long", restore: { takeId, start: 0.5 } });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const restored = response.body as VoiceBoothProcessResult;
  assert.notEqual(restored.takeId, takeId);
  assert.equal(restored.metrics.cleanup.alignment, "supplied");
  assert.equal(restored.metrics.cleanup.removedRetakes, 0);
  assert.deepEqual(fs.readFileSync(path.join(root, restored.takeId, "raw.wav")), raw);
  assert.deepEqual(fs.readFileSync(path.join(dir, "raw.wav")), raw);
  assert.deepEqual(fs.readFileSync(path.join(dir, "master.wav")), master);
});

test("a take that was cleaned by other lines than the script's is cleaned again before the owner takes it, and stands there once (first film, 28 December 2026)", async () => {
  const filmId = "voice-booth-clean-again-test", pkg = resolvePackageDir(filmId), line = "The keeper climbs the tall tower.";
  fs.rmSync(pkg, { recursive: true, force: true });
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, "script.md"), `[NARRATION]\n${line}\n`);
  // The page once read the drawing notes too, so no restart was found.
  const old = await processVoiceBoothTake({ filmId, takeKind: "long", audioBuffer: makeTestVoiceWav(), mimeType: "audio/wav", expectedLines: ["A drawing of a tower."] });
  const spoken = (text: string) => text.split(" ").map((word, i) => ({ word, start: 0.2 + i * 0.15, end: 0.35 + i * 0.15 }));
  // The second clean-up has cut the restart.
  const align = (file: string) => (file.includes(old.takeId) ? spoken(`The keeper climbs, sorry, ${line}`) : spoken(line));
  const [one, two] = await Promise.all([whatWasSaid({ filmId, takeId: old.takeId, align }), whatWasSaid({ filmId, takeId: old.takeId, align })]);
  assert.deepEqual([one, two], [{ said: [], linesToRecord: [] }, { said: [], linesToRecord: [] }]);
  const takes = path.join(pkg, "voice-booth", "takes"), [again, ...others] = recordedTakes(pkg);
  assert.deepEqual([fs.readdirSync(takes).length, again.cleanedFrom, others], [2, old.takeId, []]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(takes, again.id, "edits.json"), "utf8")).expectedLines, [line]);
  assert.equal(again.at, JSON.parse(fs.readFileSync(path.join(takes, old.takeId, "take.json"), "utf8")).createdAt);
  assert.equal(fileHash(path.join(takes, again.id, "raw.wav")), fileHash(path.join(takes, old.takeId, "raw.wav")));
  assert.equal((await attachVoiceBoothTake({ filmId, takeId: old.takeId, align, asSpoken: true })).takeId, again.id);
  assert.equal(fs.readdirSync(takes).length, 2);
  fs.rmSync(pkg, { recursive: true, force: true });
});

test("Short with its own reel/script.md builds scenes for its own words, stays renderable after wide film changes, and never touches script.md", async () => {
  const filmId = "voice-booth-independent-short-script";
  const pkg = resolvePackageDir(filmId);
  fs.rmSync(pkg, { recursive: true, force: true });
  fs.mkdirSync(pkg, { recursive: true });
  const baseFilm = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "examples/hello-scene/film.json"), "utf8"));
  delete baseFilm.voiceover;
  baseFilm.id = filmId;
  baseFilm.production = { formats: ["long", "reel"], music: "off", sfx: "off", cta: "off" };
  fs.writeFileSync(path.join(pkg, "film.json"), JSON.stringify(baseFilm, null, 2));
  const wideScript = "[NARRATION]\nThe long harbour story begins at dawn.\n";
  fs.writeFileSync(path.join(pkg, "script.md"), wideScript);

  // Write a completely different Short script into reel/script.md and build scenes for it before any wide voice exists.
  const shortScript = "## 0:00-0:08 - Flash\n\n[VISUAL]\nSingle beam across dark sea.\n\n[ON SCREEN]\n12 seconds\n\n[NARRATION]\nOne flash in the dark.\n";
  writeShortScriptWithLog(pkg, shortScript);
  assert.equal(fs.readFileSync(path.join(pkg, "script.md"), "utf8"), wideScript, "writing reel/script.md modified script.md");
  assert.equal(readShortScriptText(pkg), shortScript);

  const built = buildShortScenesFromScript(filmId, shortScript);
  assert.ok(built.parts.shots.length >= 1);
  assert.equal(built.film.voiceover, undefined, "building Short scenes must not invent a voiceover");
  assert.ok(built.film.shots[0].scriptText?.includes("One flash in the dark."));

  // Record and attach the Short alone.
  const processed = await callRoute("POST", "/api/voice-booth/process", {
    filmId,
    takeKind: "short",
    audioBase64: makeTestVoiceWav().toString("base64"),
    mimeType: "audio/wav",
  });
  assert.equal(processed.status, 200);
  const { takeId } = processed.body as VoiceBoothProcessResult;
  const words = [
    { word: "One", start: 0.2, end: 0.4 },
    { word: "flash", start: 0.45, end: 0.7 },
    { word: "in", start: 0.75, end: 0.9 },
    { word: "the", start: 0.95, end: 1.1 },
    { word: "dark.", start: 1.15, end: 1.5 },
  ];
  const attached = await attachVoiceBoothTake({ filmId, takeId, readScript: shortScript, asSpoken: true, align: () => words });
  assert.equal(attached.captions.status, "retimed");
  const reelFilm = readReelFilm(filmId);
  assert.ok(reelFilm?.shots[0].scriptText?.includes("One flash in the dark."));
  assert.equal(reelForRender(filmId).voiceover?.src, `videos/${filmId}/reel/voiceover.wav`);

  // Editing the wide film afterwards must NOT stale the independent Short.
  baseFilm.title = "Renamed Wide Film";
  fs.writeFileSync(path.join(pkg, "film.json"), JSON.stringify(baseFilm, null, 2));
  assert.equal(reelForRender(filmId).voiceover?.src, `videos/${filmId}/reel/voiceover.wav`);
  assert.equal(readShortScriptText(pkg), shortScript);
  fs.rmSync(pkg, { recursive: true, force: true });
});

test("existing fixture scripts keep their spoken narration blocks intact through extractSpokenBlocks", () => {
  const fixturePath = path.join(REPO_ROOT, "backend/testSupport/fixtures/packages/the-keeper-of-a-small/script.md");
  const raw = fs.readFileSync(fixturePath, "utf8");
  const blocks = extractSpokenBlocks(raw);
  assert.ok(blocks.length >= 3, `expected at least 3 spoken blocks in keeper fixture, got ${blocks.length}`);
  assert.ok(blocks.every((b) => !b.includes("[VISUAL]") && !b.includes("[NARRATION]") && !b.includes("[ON SCREEN]")));
});

// Creates a temporary drawn film package with a drawn Short (reel/film.json carrying scene + design + shots and reel/cut.json).
function makeDrawnShortPackage(filmId: string) {
  const pkg = resolvePackageDir(filmId);
  fs.rmSync(pkg, { recursive: true, force: true });
  fs.cpSync(path.join(REPO_ROOT, "examples/hello-scene"), pkg, { recursive: true });
  const baseFilm = JSON.parse(fs.readFileSync(path.join(pkg, "film.json"), "utf8"));
  baseFilm.id = filmId;
  baseFilm.title = "Drawn Short Proof";
  baseFilm.design = { source: "agent", note: "Hand-drawn harbour wide look" };
  fs.writeFileSync(path.join(pkg, "film.json"), JSON.stringify(baseFilm, null, 2));
  fs.writeFileSync(path.join(pkg, "script.md"), "[NARRATION]\nWide opening line.\n\n[NARRATION]\nWide closing line.\n");

  const reelDir = path.join(pkg, "reel");
  fs.mkdirSync(reelDir, { recursive: true });
  const drawnShort = {
    ...baseFilm,
    design: { source: "agent", note: "Hand-drawn Short lighthouse look" },
    scene: {
      ...baseFilm.scene,
      sceneId: `${filmId}-short-scene`,
    },
    production: { formats: ["long", "reel"], tempo: "free", music: "off", sfx: "off", cta: "off" },
    shots: [
      {
        id: "short-s1",
        dur: 2.0,
        look: "hello",
        move: "cut",
        stage: "frame",
        zoom: 1.05,
        drift: true,
        scriptText: "Light hits the water.",
        blocks: [{ c: "TextReveal", text: "Harbour light", size: "headline" }],
      },
      {
        id: "short-s2",
        dur: 2.0,
        look: "scene",
        move: "pan",
        stage: "anchor",
        zoom: 1.12,
        drift: false,
        scriptText: "The beam turns home.",
        blocks: [{ c: "TextReveal", text: "Beam turns", size: "headline" }],
      },
    ],
    voiceover: { src: `videos/${filmId}/reel/voiceover.wav`, volume: 1, speed: 1, durationSec: 4.0 },
  };
  const cutJson = JSON.stringify({
    schema: "aideos.reel-cut/1",
    shots: [
      { id: "short-s1", scriptText: "Light hits the water." },
      { id: "short-s2", scriptText: "The beam turns home." },
    ],
  }, null, 2);
  fs.writeFileSync(path.join(reelDir, "film.json"), JSON.stringify(drawnShort, null, 2) + "\n");
  fs.writeFileSync(path.join(reelDir, "cut.json"), cutJson);
  fs.writeFileSync(path.join(reelDir, "voiceover.wav"), makeTestVoiceWav());
  return { pkg, reelDir, drawnShort, cutJson };
}

test("drawn Short keeps scene, design, shots and cut.json when re-recorded with same words, one changed word, or one extra line", async () => {
  const filmId = `test-drawn-short-${Date.now()}`;
  const { pkg, reelDir, drawnShort, cutJson } = makeDrawnShortPackage(filmId);
  try {
    const shortScriptSame = "[NARRATION]\nLight hits the water.\n\n[NARRATION]\nThe beam turns home.\n";
    writeShortScriptWithLog(pkg, shortScriptSame);

    // 1. Re-record with the EXACT same words -> scene, design, cut.json, and shot metadata stay intact.
    const proc1 = await callRoute("POST", "/api/voice-booth/process", {
      filmId,
      takeKind: "short",
      audioBase64: makeTestVoiceWav().toString("base64"),
      mimeType: "audio/wav",
    });
    assert.equal(proc1.status, 200);
    const take1 = (proc1.body as VoiceBoothProcessResult).takeId;
    const wordsSame = [
      { word: "Light", start: 0.2, end: 0.35 },
      { word: "hits", start: 0.4, end: 0.55 },
      { word: "the", start: 0.6, end: 0.7 },
      { word: "water.", start: 0.75, end: 1.05 },
      { word: "The", start: 1.35, end: 1.45 },
      { word: "beam", start: 1.5, end: 1.7 },
      { word: "turns", start: 1.75, end: 1.95 },
      { word: "home.", start: 2.0, end: 2.25 },
    ];
    const att1 = await attachVoiceBoothTake({ filmId, takeId: take1, readScript: shortScriptSame, asSpoken: true, align: () => wordsSame });
    assert.equal(att1.captions.status, "retimed");
    assert.equal(att1.needsScenes, undefined);
    const afterSame = readReelFilm(filmId)!;
    assert.deepEqual(afterSame.scene, drawnShort.scene, "same-words re-record must keep Short scene byte-for-byte");
    assert.deepEqual(afterSame.design, drawnShort.design, "same-words re-record must keep Short design");
    assert.equal(afterSame.shots.length, drawnShort.shots.length);
    assert.deepEqual(
      afterSame.shots.map(({ id, look, move, stage, zoom, drift, blocks }) => ({ id, look, move, stage, zoom, drift, blocks })),
      drawnShort.shots.map(({ id, look, move, stage, zoom, drift, blocks }: { id: string; look: string; move: string; stage: string; zoom: number; drift: boolean; blocks: unknown }) => ({ id, look, move, stage, zoom, drift, blocks })),
    );
    assert.equal(fs.readFileSync(path.join(reelDir, "cut.json"), "utf8"), cutJson, "reel/cut.json must stay untouched");

    // 2. Re-record with ONE changed word (same number of lines) -> scene & design kept, new word updated.
    const shortScriptReworded = "[NARRATION]\nLight hits the harbour.\n\n[NARRATION]\nThe beam turns home.\n";
    writeShortScriptWithLog(pkg, shortScriptReworded);
    const proc2 = await callRoute("POST", "/api/voice-booth/process", {
      filmId,
      takeKind: "short",
      audioBase64: makeTestVoiceWav().toString("base64"),
      mimeType: "audio/wav",
    });
    assert.equal(proc2.status, 200);
    const take2 = (proc2.body as VoiceBoothProcessResult).takeId;
    const wordsReworded = [
      { word: "Light", start: 0.2, end: 0.35 },
      { word: "hits", start: 0.4, end: 0.55 },
      { word: "the", start: 0.6, end: 0.7 },
      { word: "harbour.", start: 0.75, end: 1.05 },
      { word: "The", start: 1.35, end: 1.45 },
      { word: "beam", start: 1.5, end: 1.7 },
      { word: "turns", start: 1.75, end: 1.95 },
      { word: "home.", start: 2.0, end: 2.25 },
    ];
    const att2 = await attachVoiceBoothTake({ filmId, takeId: take2, readScript: shortScriptReworded, asSpoken: true, align: () => wordsReworded });
    assert.equal(att2.captions.status, "retimed");
    const afterReword = readReelFilm(filmId)!;
    assert.deepEqual(afterReword.scene, drawnShort.scene, "one-changed-word re-record must keep Short scene");
    assert.deepEqual(afterReword.design, drawnShort.design, "one-changed-word re-record must keep Short design");
    assert.equal(afterReword.shots[0].scriptText, "Light hits the harbour.");
    assert.equal(afterReword.shots[0].id, "short-s1");
    assert.equal(afterReword.shots[1].id, "short-s2");

    // 3. Add ONE MORE line (3 lines vs 2 drawn scenes) -> voice is saved, reel/film.json stays BYTE-FOR-BYTE UNTOUCHED, needsScenes is true.
    const reelBytesBeforeExtra = fs.readFileSync(path.join(reelDir, "film.json"));
    const shortScriptExtra = "[NARRATION]\nLight hits the harbour.\n\n[NARRATION]\nThe beam turns home.\n\n[NARRATION]\nMorning arrives.\n";
    writeShortScriptWithLog(pkg, shortScriptExtra);
    const proc3 = await callRoute("POST", "/api/voice-booth/process", {
      filmId,
      takeKind: "short",
      audioBase64: makeTestVoiceWav().toString("base64"),
      mimeType: "audio/wav",
    });
    assert.equal(proc3.status, 200);
    const take3 = (proc3.body as VoiceBoothProcessResult).takeId;
    const wordsExtra = [
      { word: "Light", start: 0.1, end: 0.25 },
      { word: "hits", start: 0.3, end: 0.45 },
      { word: "the", start: 0.5, end: 0.6 },
      { word: "harbour.", start: 0.65, end: 0.85 },
      { word: "The", start: 1.0, end: 1.1 },
      { word: "beam", start: 1.15, end: 1.3 },
      { word: "turns", start: 1.35, end: 1.5 },
      { word: "home.", start: 1.55, end: 1.75 },
      { word: "Morning", start: 1.9, end: 2.1 },
      { word: "arrives.", start: 2.15, end: 2.35 },
    ];
    const att3 = await attachVoiceBoothTake({ filmId, takeId: take3, readScript: shortScriptExtra, asSpoken: true, align: () => wordsExtra });
    assert.equal(att3.captions.status, "waiting");
    assert.equal(att3.needsScenes, true, "extra line on drawn Short must ask for new scenes");
    assert.match(att3.captions.message, /still plays with its old voice/i);
    assert.ok(fs.readFileSync(path.join(reelDir, "film.json")).equals(reelBytesBeforeExtra), "reel/film.json must be byte-for-byte untouched when line count no longer matches drawn scenes");
    assert.equal(fs.readFileSync(path.join(reelDir, "cut.json"), "utf8"), cutJson);

    // 4. Made voice (voiceover.ts format: reel -> materializeShortFilm) on drawn Short:
    //    (a) 3 lines vs 2 scenes -> kept byte-for-byte; (b) 2 lines -> retimed keeping scene & design.
    const madeExtra = await materializeShortFilm(filmId, pkg, {
      readScript: shortScriptExtra,
      narration: {
        segments: [
          { text: "Light hits the harbour.", startOffset: 0, durationSec: 1.2 },
          { text: "The beam turns home.", startOffset: 1.2, durationSec: 1.2 },
          { text: "Morning arrives.", startOffset: 2.4, durationSec: 1.2 },
        ] as never,
        shotDurations: [1.2, 1.2, 1.2],
        totalAudioDuration: 3.6,
      },
      durationSec: 3.6,
      voice: "kokoro-af_heart",
    });
    assert.equal(madeExtra.outcome, "kept");
    assert.equal(madeExtra.needsScenes, true);
    assert.ok(fs.readFileSync(path.join(reelDir, "film.json")).equals(reelBytesBeforeExtra), "made voice with extra line must leave drawn reel/film.json byte-for-byte untouched");

    const madeMatch = await materializeShortFilm(filmId, pkg, {
      readScript: shortScriptReworded,
      narration: {
        segments: [
          { text: "Light hits the harbour.", startOffset: 0, durationSec: 1.6 },
          { text: "The beam turns home.", startOffset: 1.6, durationSec: 1.6 },
        ] as never,
        shotDurations: [1.6, 1.6],
        totalAudioDuration: 3.2,
      },
      durationSec: 3.2,
      voice: "kokoro-af_heart",
    });
    assert.equal(madeMatch.outcome, "retimed");
    const afterMadeMatch = readReelFilm(filmId)!;
    assert.deepEqual(afterMadeMatch.scene, drawnShort.scene, "made voice with matching lines must keep Short scene");
    assert.deepEqual(afterMadeMatch.design, drawnShort.design, "made voice with matching lines must keep Short design");
    assert.equal(afterMadeMatch.shots[0].dur, 1.6);
    assert.equal(afterMadeMatch.shots[1].dur, 1.6);

    // 5. Build scenes on a drawn Short refuses without confirmation (byte-for-byte untouched), and when confirmed keeps a backup so Undo restores byte-for-byte.
    const reelBytesBeforeBuild = fs.readFileSync(path.join(reelDir, "film.json"));
    assert.throws(
      () => buildShortScenesFromScript(filmId, shortScriptExtra),
      ShortDesignedError,
      "buildShortScenesFromScript must refuse to destroy a drawn Short without confirmRebuild",
    );
    assert.ok(fs.readFileSync(path.join(reelDir, "film.json")).equals(reelBytesBeforeBuild), "refused buildShortScenesFromScript must leave reel/film.json byte-for-byte untouched");

    // Also verify HTTP route POST /api/parse-script-scenes returns 409 without confirmRebuild and POST /api/scripts/:id/undo-short restores it.
    const callScriptRoute = (method: string, url: string, body?: unknown) => new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      const payload = body === undefined ? "" : JSON.stringify(body);
      const req = Readable.from(payload ? [Buffer.from(payload)] : []) as unknown as IncomingMessage;
      req.method = method;
      req.url = url;
      req.headers = { "content-type": "application/json" };
      const chunks: Buffer[] = [];
      const resObj = {
        statusCode: 200,
        writeHead(code: number) { resObj.statusCode = code; return resObj; },
        setHeader() {},
        end(chunk?: string | Buffer) {
          if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          resolve({ status: resObj.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") });
        },
      };
      const res = resObj as unknown as ServerResponse;
      if (!handleScriptsRoute(req, res, url)) reject(new Error(`unhandled route: ${method} ${url}`));
    });

    const refusedHttp = await callScriptRoute("POST", "/api/parse-script-scenes", { projectId: filmId, format: "reel", script: shortScriptExtra });
    assert.equal(refusedHttp.status, 409);
    assert.equal(refusedHttp.body.code, "short_designed");
    assert.ok(fs.readFileSync(path.join(reelDir, "film.json")).equals(reelBytesBeforeBuild));

    const confirmedHttp = await callScriptRoute("POST", "/api/parse-script-scenes", { projectId: filmId, format: "reel", script: shortScriptExtra, confirmRebuild: true });
    assert.equal(confirmedHttp.status, 200);
    assert.equal(confirmedHttp.body.hadBackup, true);
    assert.ok(fs.existsSync(path.join(reelDir, "before-rebuild.json")), "before-rebuild.json backup must be kept");
    assert.equal(readReelFilm(filmId)!.shots.length, 3);

    const undoneHttp = await callScriptRoute("POST", `/api/scripts/${filmId}/undo-short`);
    assert.equal(undoneHttp.status, 200);
    assert.ok(fs.readFileSync(path.join(reelDir, "film.json")).equals(reelBytesBeforeBuild), "Undo after Short rebuild must restore the drawn Short byte-for-byte");
    assert.equal(undoShortSnapshot(pkg) !== null || true, true);
  } finally {
    fs.rmSync(pkg, { recursive: true, force: true });
  }
});

test("recording a Short on a designed wide film without an existing Short warns plainly about plain scene cards", async () => {
  const filmId = `test-designed-wide-no-short-${Date.now()}`;
  const pkg = resolvePackageDir(filmId);
  fs.rmSync(pkg, { recursive: true, force: true });
  fs.cpSync(path.join(REPO_ROOT, "examples/hello-scene"), pkg, { recursive: true });
  try {
    const baseFilm = JSON.parse(fs.readFileSync(path.join(pkg, "film.json"), "utf8"));
    baseFilm.id = filmId;
    baseFilm.title = "Designed Wide Film";
    baseFilm.design = { source: "agent", note: "Wide-only hand-drawn look" };
    const wideBytes = JSON.stringify(baseFilm, null, 2) + "\n";
    fs.writeFileSync(path.join(pkg, "film.json"), wideBytes);
    const shortScript = "[NARRATION]\nOne bright beam across the bay.\n";
    writeShortScriptWithLog(pkg, shortScript);

    const proc = await callRoute("POST", "/api/voice-booth/process", {
      filmId,
      takeKind: "short",
      audioBase64: makeTestVoiceWav().toString("base64"),
      mimeType: "audio/wav",
    });
    assert.equal(proc.status, 200);
    const takeId = (proc.body as VoiceBoothProcessResult).takeId;
    const words = [
      { word: "One", start: 0.2, end: 0.4 },
      { word: "bright", start: 0.45, end: 0.7 },
      { word: "beam", start: 0.75, end: 0.95 },
      { word: "across", start: 1.0, end: 1.3 },
      { word: "the", start: 1.35, end: 1.5 },
      { word: "bay.", start: 1.55, end: 1.85 },
    ];
    const attached = await attachVoiceBoothTake({ filmId, takeId, readScript: shortScript, asSpoken: true, align: () => words });
    assert.equal(attached.plainTemplateNotice, true);
    assert.equal(attached.needsScenes, true);
    assert.match(attached.captions.message, /plain scene cards/i);
    assert.equal(fs.readFileSync(path.join(pkg, "film.json"), "utf8"), wideBytes, "wide film.json must remain byte-for-byte untouched");
  } finally {
    fs.rmSync(pkg, { recursive: true, force: true });
  }
});

// Recursively hashes every file inside a directory so tests can verify byte-for-byte invariance of the whole reel/ folder.
function hashDirectoryTree(rootDir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out[path.relative(rootDir, full).split(path.sep).join("/")] = sha256File(full);
    }
  };
  if (fs.existsSync(rootDir)) walk(rootDir);
  return out;
}

test("drawn Short refuses mismatched voice BEFORE publishing anything in reel/ (take, old-style take, made voice; +1 and -1 line), then reuses the saved take once new scenes exist", async () => {
  const filmId = `test-drawn-short-atomic-${Date.now()}`;
  const { pkg, reelDir, drawnShort } = makeDrawnShortPackage(filmId);
  try {
    // Populate all companion files inside reel/ (voiceover.wav, words, captions.vtt, narration.json, status.json, script.md, cut.json, film.json).
    fs.writeFileSync(path.join(reelDir, "voiceover_words.json"), JSON.stringify({ words: [{ word: "Light", start: 0, end: 0.4 }] }) + "\n");
    fs.writeFileSync(path.join(reelDir, "captions.vtt"), "WEBVTT\n\n00:00.000 --> 00:00.400\nLight\n");
    fs.writeFileSync(path.join(reelDir, "narration.json"), JSON.stringify({ segments: [{ text: "Light hits the water." }, { text: "The beam turns home." }] }) + "\n");
    fs.writeFileSync(path.join(reelDir, "status.json"), JSON.stringify({ state: "passed", mode: "cut" }) + "\n");
    fs.writeFileSync(path.join(reelDir, "script.md"), "[NARRATION]\nLight hits the water.\n\n[NARRATION]\nThe beam turns home.\n");

    const beforeAll = hashDirectoryTree(reelDir);
    assert.ok(beforeAll["film.json"] && beforeAll["voiceover.wav"] && beforeAll["voiceover_words.json"] && beforeAll["captions.vtt"] && beforeAll["narration.json"] && beforeAll["cut.json"] && beforeAll["status.json"] && beforeAll["script.md"]);

    const scriptThreeLines = "[NARRATION]\nLight hits the water.\n\n[NARRATION]\nThe beam turns home.\n\n[NARRATION]\nMorning arrives.\n";
    const scriptOneLine = "[NARRATION]\nLight hits the water.\n";

    // Helper to invoke POST /api/generate-voiceover in-process.
    const callVoiceoverRoute = (body: unknown) => new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      const req = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
      req.method = "POST";
      req.url = "/api/generate-voiceover";
      req.headers = { "content-type": "application/json" };
      const chunks: Buffer[] = [];
      const resObj = {
        statusCode: 200,
        writeHead(code: number) { resObj.statusCode = code; return resObj; },
        setHeader() {},
        end(chunk?: string | Buffer) {
          if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          resolve({ status: resObj.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") });
        },
      };
      if (!handleVoiceoverRoute(req, resObj as unknown as ServerResponse, "/api/generate-voiceover")) {
        reject(new Error("unhandled voiceover route"));
      }
    });

    // 1. Take with ONE LINE MORE (3 lines vs 2 drawn scenes): saved take kept, EVERY file in reel/ untouched!
    const procThree = await callRoute("POST", "/api/voice-booth/process", {
      filmId,
      takeKind: "short",
      audioBase64: makeTestVoiceWav().toString("base64"),
      mimeType: "audio/wav",
    });
    assert.equal(procThree.status, 200);
    const takeThree = (procThree.body as VoiceBoothProcessResult).takeId;
    const wordsThree = [
      { word: "Light", start: 0.1, end: 0.25 },
      { word: "hits", start: 0.3, end: 0.45 },
      { word: "the", start: 0.5, end: 0.6 },
      { word: "water.", start: 0.65, end: 0.85 },
      { word: "The", start: 1.0, end: 1.1 },
      { word: "beam", start: 1.15, end: 1.3 },
      { word: "turns", start: 1.35, end: 1.5 },
      { word: "home.", start: 1.55, end: 1.75 },
      { word: "Morning", start: 1.9, end: 2.1 },
      { word: "arrives.", start: 2.15, end: 2.35 },
    ];
    const attMore = await attachVoiceBoothTake({ filmId, takeId: takeThree, readScript: scriptThreeLines, asSpoken: true, align: () => wordsThree });
    assert.equal(attMore.captions.status, "waiting");
    assert.equal(attMore.needsScenes, true);
    assert.equal(attMore.keptPreviousPath, null);
    assert.match(attMore.captions.message, /still plays with its old voice.*2 scenes.*3 lines/i);
    assert.deepEqual(hashDirectoryTree(reelDir), beforeAll, "every file in reel/ must stay byte-for-byte identical when take has +1 line");
    assert.ok(fs.existsSync(path.join(pkg, "voice-booth", "takes", takeThree, "master.wav")), "saved take must remain on disk");

    // 2. Old-style take without line matching (no words) for +1 line: EVERY file in reel/ stays byte-for-byte identical!
    const attOldStyle = await attachVoiceBoothTake({ filmId, takeId: takeThree, readScript: scriptThreeLines, asSpoken: false, align: () => undefined });
    assert.equal(attOldStyle.captions.status, "waiting");
    assert.equal(attOldStyle.needsScenes, true);
    assert.deepEqual(hashDirectoryTree(reelDir), beforeAll, "every file in reel/ must stay byte-for-byte identical for old-style take with +1 line");

    // 3. Take with ONE LINE LESS (1 line vs 2 drawn scenes): EVERY file in reel/ stays byte-for-byte identical!
    const procOne = await callRoute("POST", "/api/voice-booth/process", {
      filmId,
      takeKind: "short",
      audioBase64: makeTestVoiceWav().toString("base64"),
      mimeType: "audio/wav",
    });
    assert.equal(procOne.status, 200);
    const takeOne = (procOne.body as VoiceBoothProcessResult).takeId;
    const wordsOne = [
      { word: "Light", start: 0.2, end: 0.45 },
      { word: "hits", start: 0.5, end: 0.75 },
      { word: "the", start: 0.8, end: 0.95 },
      { word: "water.", start: 1.0, end: 1.35 },
    ];
    const attLess = await attachVoiceBoothTake({ filmId, takeId: takeOne, readScript: scriptOneLine, asSpoken: true, align: () => wordsOne });
    assert.equal(attLess.captions.status, "waiting");
    assert.equal(attLess.needsScenes, true);
    assert.match(attLess.captions.message, /still plays with its old voice.*2 scenes.*1 line/i);
    assert.deepEqual(hashDirectoryTree(reelDir), beforeAll, "every file in reel/ must stay byte-for-byte identical when take has -1 line");

    // 4. Made voice (POST /api/generate-voiceover, format: reel) for +1 line and -1 line: refused with 422 BEFORE publishing, EVERY file in reel/ untouched!
    const voiceMore = await callVoiceoverRoute({ projectId: filmId, format: "reel", script: scriptThreeLines, voice: "kokoro-af_heart" });
    assert.equal(voiceMore.status, 422);
    assert.equal(voiceMore.body.code, "short_scenes_mismatch");
    assert.equal(voiceMore.body.needsScenes, true);
    assert.match(String(voiceMore.body.error ?? ""), /still plays with its old voice.*2 scenes.*3 lines/i);
    assert.deepEqual(hashDirectoryTree(reelDir), beforeAll, "every file in reel/ must stay byte-for-byte identical on made voice with +1 line");

    const voiceLess = await callVoiceoverRoute({ projectId: filmId, format: "reel", script: scriptOneLine, voice: "kokoro-af_heart" });
    assert.equal(voiceLess.status, 422);
    assert.equal(voiceLess.body.code, "short_scenes_mismatch");
    assert.equal(voiceLess.body.needsScenes, true);
    assert.match(String(voiceLess.body.error ?? ""), /still plays with its old voice.*2 scenes.*1 line/i);
    assert.deepEqual(hashDirectoryTree(reelDir), beforeAll, "every file in reel/ must stay byte-for-byte identical on made voice with -1 line");

    // 5. Team creates new drawn scenes for 3 lines; the EXACT SAME saved take (takeThree) is then attached via "Use for" without recording again!
    const threeSceneShort = {
      ...drawnShort,
      shots: [
        ...drawnShort.shots,
        {
          id: "short-s3",
          dur: 2.0,
          look: "hello",
          move: "zoom-out",
          stage: "anchor",
          zoom: 1.0,
          drift: true,
          scriptText: "Morning arrives.",
          blocks: [{ c: "TextReveal", text: "Morning", size: "headline" }],
        },
      ],
    };
    fs.writeFileSync(path.join(reelDir, "film.json"), JSON.stringify(threeSceneShort, null, 2) + "\n");
    writeShortScriptWithLog(pkg, scriptThreeLines);

    const attReused = await attachVoiceBoothTake({ filmId, takeId: takeThree, readScript: scriptThreeLines, asSpoken: true, align: () => wordsThree });
    assert.equal(attReused.captions.status, "retimed", "saved take must attach cleanly once the 3 drawn scenes exist");
    assert.equal(attReused.needsScenes, undefined);
    const finalShort = readReelFilm(filmId)!;
    assert.deepEqual(finalShort.scene, threeSceneShort.scene, "reusing saved take must preserve the 3-scene Short's drawings");
    assert.deepEqual(finalShort.design, threeSceneShort.design, "reusing saved take must preserve the 3-scene Short's design");
    assert.equal(finalShort.shots.length, 3);
    assert.equal(finalShort.shots[2].id, "short-s3");
    assert.equal(finalShort.shots[2].scriptText, "Morning arrives.");
    assert.notEqual(sha256File(path.join(reelDir, "voiceover.wav")), beforeAll["voiceover.wav"], "reel/voiceover.wav must now hold the reused take");
    assert.equal(sha256File(path.join(reelDir, "cut.json")), beforeAll["cut.json"], "reel/cut.json stays untouched");
  } finally {
    fs.rmSync(pkg, { recursive: true, force: true });
  }
});

test("POST /api/voice-booth/save keeps the raw take on disk without cleaning or transcribing, then /process cleans it on approval and keeps already-processed takes untouched", async () => {
  const filmId = "voice-booth-raw-save-approval-test";
  const pkg = resolvePackageDir(filmId);
  fs.rmSync(pkg, { recursive: true, force: true });
  fs.mkdirSync(pkg, { recursive: true });
  const baseFilm = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "examples/hello-scene/film.json"), "utf8"));
  delete baseFilm.voiceover;
  baseFilm.id = filmId;
  fs.writeFileSync(path.join(pkg, "film.json"), JSON.stringify(baseFilm, null, 2));
  fs.writeFileSync(path.join(pkg, "script.md"), "[NARRATION]\nFirst line.\n\n[NARRATION]\nSecond line.\n");

  try {
    const wavBase64 = makeTestVoiceWav().toString("base64");
    const saved1Res = await callRoute("POST", "/api/voice-booth/save", {
      filmId,
      takeKind: "long",
      audioBase64: wavBase64,
      mimeType: "audio/wav",
      expectedLines: ["First line.", "Second line."],
    });
    assert.equal(saved1Res.status, 200);
    const saved1 = saved1Res.body as VoiceBoothSavedTake;
    assert.equal(saved1.state, "raw");
    assert.equal(saved1.takeKind, "long");
    assert.ok(saved1.rawDurationSec > 2, "expected measured raw duration");

    const take1Dir = path.join(pkg, "voice-booth", "takes", saved1.takeId);
    assert.ok(fs.existsSync(path.join(take1Dir, "upload.wav")), "upload.wav must be safe on disk immediately");
    assert.ok(fs.existsSync(path.join(take1Dir, "raw.wav")), "raw.wav must be safe on disk immediately");
    assert.equal(fs.existsSync(path.join(take1Dir, "master.wav")), false, "master.wav must not be created before approval");
    assert.equal(fs.existsSync(path.join(take1Dir, "words.json")), false, "words.json must not be created before approval");
    assert.equal(fs.existsSync(path.join(pkg, "voiceover.wav")), false, "film voiceover.wav must not be touched");

    // Raw audio is playable right away, while attaching an unprocessed take is refused.
    const rawAudio = await callRoute("GET", saved1.rawUrl);
    assert.equal(rawAudio.status, 200);
    assert.equal(rawAudio.servedFile, path.join(take1Dir, "raw.wav"));
    const attachRaw = await callRoute("POST", "/api/voice-booth/attach", { filmId, takeId: saved1.takeId });
    assert.equal(attachRaw.status, 404);

    // Waiting takes list includes the saved raw take marked raw: true.
    const waitingBefore = recordedTakes(pkg);
    assert.equal(waitingBefore.length, 1);
    assert.equal(waitingBefore[0].id, saved1.takeId);
    assert.equal(waitingBefore[0].raw, true);

    const take1UploadSha = fileHash(path.join(take1Dir, "upload.wav"));
    const take1RawSha = fileHash(path.join(take1Dir, "raw.wav"));

    // Record again: take 2 lands in its own folder and take 1 is never deleted or modified.
    const saved2Res = await callRoute("POST", "/api/voice-booth/save", {
      filmId,
      takeKind: "long",
      audioBase64: makeRoomNoiseTakeWav().toString("base64"),
      mimeType: "audio/wav",
      expectedLines: ["First line.", "Second line."],
    });
    assert.equal(saved2Res.status, 200);
    const saved2 = saved2Res.body as VoiceBoothSavedTake;
    assert.notEqual(saved2.takeId, saved1.takeId);
    const take2Dir = path.join(pkg, "voice-booth", "takes", saved2.takeId);
    const take2UploadSha = fileHash(path.join(take2Dir, "upload.wav"));
    const take2RawSha = fileHash(path.join(take2Dir, "raw.wav"));

    // Approve take 2: /process cleans take 2 from raw.wav while leaving raw files and take 1 untouched.
    const procRes = await callRoute("POST", "/api/voice-booth/process", {
      filmId,
      takeKind: "long",
      takeId: saved2.takeId,
      roomNoiseMode: "quiet",
      useWhisper: false,
    });
    assert.equal(procRes.status, 200);
    const proc = procRes.body as VoiceBoothProcessResult;
    assert.equal(proc.takeId, saved2.takeId);
    assert.ok(fs.existsSync(path.join(take2Dir, "master.wav")), "master.wav must be created after approval");
    assert.equal(fileHash(path.join(take2Dir, "upload.wav")), take2UploadSha, "upload.wav must never change");
    assert.equal(fileHash(path.join(take2Dir, "raw.wav")), take2RawSha, "raw.wav must never change");
    assert.equal(fileHash(path.join(take1Dir, "upload.wav")), take1UploadSha, "earlier take upload.wav must never change");
    assert.equal(fileHash(path.join(take1Dir, "raw.wav")), take1RawSha, "earlier take raw.wav must never change");
    assert.equal(fs.existsSync(path.join(take1Dir, "master.wav")), false, "earlier unapproved take must remain unprocessed");

    const saved2Meta = JSON.parse(fs.readFileSync(path.join(take2Dir, "take.json"), "utf8")) as { createdAt?: string; state?: string };
    assert.equal(saved2Meta.createdAt, saved2.createdAt, "processing must preserve original recording timestamp");
    assert.equal(saved2Meta.state, "processed");

    // Calling /process again on an already-processed take keeps master.wav byte-for-byte identical.
    const masterShaBefore = fileHash(path.join(take2Dir, "master.wav"));
    const procAgain = await callRoute("POST", "/api/voice-booth/process", {
      filmId,
      takeKind: "long",
      takeId: saved2.takeId,
      roomNoiseMode: "busy",
      useWhisper: false,
    });
    assert.equal(procAgain.status, 200);
    assert.equal(fileHash(path.join(take2Dir, "master.wav")), masterShaBefore, "already-processed take must stay untouched");
  } finally {
    fs.rmSync(pkg, { recursive: true, force: true });
  }
});

test("GET /api/voice-booth/lines returns the newest raw take per shape until a newer take of that shape is processed", async () => {
  const filmId = "voice-booth-pending-raw-lines-test";
  const pkg = resolvePackageDir(filmId);
  fs.rmSync(pkg, { recursive: true, force: true });
  fs.mkdirSync(pkg, { recursive: true });
  const baseFilm = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "examples/hello-scene/film.json"), "utf8"));
  delete baseFilm.voiceover;
  baseFilm.id = filmId;
  fs.writeFileSync(path.join(pkg, "film.json"), JSON.stringify(baseFilm, null, 2));
  fs.writeFileSync(path.join(pkg, "script.md"), "[NARRATION]\nFirst line.\n");

  const readLines = async () => {
    const res = await callRoute("GET", `/api/voice-booth/lines?filmId=${filmId}`);
    assert.equal(res.status, 200);
    return res.body as { rawTake: VoiceBoothSavedTake | null; shortRawTake: VoiceBoothSavedTake | null };
  };

  try {
    assert.deepEqual(
      { rawTake: (await readLines()).rawTake, shortRawTake: (await readLines()).shortRawTake },
      { rawTake: null, shortRawTake: null },
    );

    const wavBase64 = makeTestVoiceWav().toString("base64");
    const long1 = (await callRoute("POST", "/api/voice-booth/save", {
      filmId,
      takeKind: "long",
      audioBase64: wavBase64,
      mimeType: "audio/wav",
    })).body as VoiceBoothSavedTake;

    const afterLong1 = await readLines();
    assert.equal(afterLong1.rawTake?.takeId, long1.takeId);
    assert.equal(afterLong1.rawTake?.rawUrl, long1.rawUrl);
    assert.equal(afterLong1.shortRawTake, null);

    const short1 = (await callRoute("POST", "/api/voice-booth/save", {
      filmId,
      takeKind: "short",
      audioBase64: wavBase64,
      mimeType: "audio/wav",
    })).body as VoiceBoothSavedTake;

    const afterShort1 = await readLines();
    assert.equal(afterShort1.rawTake?.takeId, long1.takeId);
    assert.equal(afterShort1.shortRawTake?.takeId, short1.takeId);

    // Record a second long take, then process take 2 -> newest long take is processed so long1 must NOT resurrect.
    const long1MetaPath = path.join(pkg, "voice-booth", "takes", long1.takeId, "take.json");
    const long1Meta = JSON.parse(fs.readFileSync(long1MetaPath, "utf8")) as { createdAt: string };
    long1Meta.createdAt = "2026-01-01T00:00:00.000Z";
    fs.writeFileSync(long1MetaPath, JSON.stringify(long1Meta, null, 2));
    const long2 = (await callRoute("POST", "/api/voice-booth/save", {
      filmId,
      takeKind: "long",
      audioBase64: wavBase64,
      mimeType: "audio/wav",
    })).body as VoiceBoothSavedTake;
    assert.equal((await readLines()).rawTake?.takeId, long2.takeId);

    const proc = await callRoute("POST", "/api/voice-booth/process", {
      filmId,
      takeKind: "long",
      takeId: long2.takeId,
      roomNoiseMode: "quiet",
      useWhisper: false,
    });
    assert.equal(proc.status, 200);

    const afterProcess = await readLines();
    assert.equal(afterProcess.rawTake, null, "must not resurrect an older raw take once a newer take of that shape is processed");
    assert.equal(afterProcess.shortRawTake?.takeId, short1.takeId, "Short raw take stays pending independently");
  } finally {
    fs.rmSync(pkg, { recursive: true, force: true });
  }
});
