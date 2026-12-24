/**
 * File Description: Unit and HTTP route tests for the Guided Voice Booth deck splitter and Studio API endpoints (/api/voice-booth/split, /process, /audio).
 * Inputs and outputs: Sample tagged screenplays and synthetic WAV takes -> verified Long/Short decks, trimmed/polished WAV tracks, and security rejections.
 * Used by: bun run test and CI unit test suite.
 */

import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { encodeWav } from "./pcm";
import { resolvePackageDir } from "./videoPackageLoader";
import { attachVoiceBoothTake, handleVoiceBoothRoute } from "./preview/voiceBoothRoutes";
import { advanceWordCursor, normalizeSpokenWord, tokenizeDeck, wordsMatchFuzzy } from "../editor/src/utils/teleprompterTracker";
import { splitScriptIntoDecks } from "../editor/src/utils/voiceBoothSplitter";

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

// Invokes handleVoiceBoothRoute against an in-memory mock IncomingMessage and captures JSON/file responses.
async function callRoute(
  method: "GET" | "POST",
  url: string,
  jsonBody?: unknown,
): Promise<{ status: number; body: unknown; servedFile: string | null }> {
  const payload = jsonBody === undefined ? "" : JSON.stringify(jsonBody);
  const req = Readable.from(payload ? [Buffer.from(payload, "utf8")] : []) as unknown as IncomingMessage;
  req.method = method;
  req.url = url;
  req.headers = {};

  return new Promise((resolve) => {
    let resolved = false;
    const finish = (out: { status: number; body: unknown; servedFile: string | null }) => {
      if (resolved) return;
      resolved = true;
      resolve(out);
    };
    const res = {} as ServerResponse;
    const handled = handleVoiceBoothRoute(req, res, url, {
      sendJson: (_res, status, body) => finish({ status, body, servedFile: null }),
      serveFile: (_req, _res, filePath) => finish({ status: 200, body: null, servedFile: filePath }),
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
  assert.equal(decks.longDeck[0].cue, "CURIOUS - LEAN IN");
  assert.equal(decks.longDeck[decks.longDeck.length - 1].cue, "PUNCHLINE");
  for (const line of decks.longDeck) {
    assert.ok(!line.text.includes("[VISUAL]") && !line.text.includes("[NARRATION]"));
    assert.ok(line.wordCount <= 16, `expected <= 16 words per breath, got ${line.wordCount}: "${line.text}"`);
  }
});

test("Voice Booth API routes split scripts, process Long and Short takes with adaptive polish, and serve WAVs safely", async () => {
  const splitRes = await callRoute("POST", "/api/voice-booth/split", {
    script: "[NARRATION] First hook line.\n[NARRATION] Final punchline!",
  });
  assert.equal(splitRes.status, 200);
  const splitData = splitRes.body as { longDeck: unknown[]; shortDeck: unknown[] };
  assert.equal(splitData.longDeck.length, 2);
  assert.equal(splitData.shortDeck.length, 2);

  const emptySplit = await callRoute("POST", "/api/voice-booth/split", { script: "   " });
  assert.equal(emptySplit.status, 400);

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
    metrics: { rawDurationSec: number; masterDurationSec: number; trimmedSec: number; roomNoiseMode: string; autoTrimMode: string; integratedLufs: number };
  };
  assert.equal(longData.metrics.roomNoiseMode, "quiet");
  assert.ok(longData.metrics.autoTrimMode === "whisper" || longData.metrics.autoTrimMode === "silence");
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
  const attached = attachVoiceBoothTake({ filmId, takeId, align: () => words });
  assert.equal(attached.captions.status, "saved");
  assert.equal(attached.captions.wordCount, 2);
  assert.ok(attached.keptPreviousPath);
  const kept = path.join(pkg, attached.keptPreviousPath ?? "");
  assert.deepEqual(fs.readFileSync(path.join(kept, "voiceover.wav")), earlier);
  assert.match(fs.readFileSync(path.join(kept, "captions.vtt"), "utf8"), /old/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(pkg, "voiceover_words.json"), "utf8")).words.length, 2);
  assert.match(fs.readFileSync(path.join(pkg, "captions.vtt"), "utf8"), /hello world\./);

  // Attaching the same take again replaces nothing, keeps nothing as earlier narration, and keeps the timings it already saved.
  const replacedRoot = path.join(pkg, "voice-booth", "replaced");
  const replacedBefore = fs.readdirSync(replacedRoot).sort();
  const again = attachVoiceBoothTake({ filmId, takeId, align: () => undefined });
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

  const aligned = attachVoiceBoothTake({ filmId, takeId: await takeIdFor(), align: () => [{ word: "hi", start: 0.5, end: 0.9 }] });
  const notAligned = attachVoiceBoothTake({ filmId, takeId: await takeIdFor(), align: () => undefined });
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
