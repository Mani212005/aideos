/**
 * File Description: Verify the dedicated ear-check opt-in switch (off by default, separate from preview sheets), compact splice-window extraction, structured verdict parsing, truthful unavailable fallback, and Studio HTTP routes.
 * Inputs and outputs: Temporary settings files, synthetic WAV audio and fake EarCheckClient -> setting, splice-reel, verdict and route assertions.
 * Used by: bun scripts/bunTest.ts and CI.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { encodeWav } from "../../pcm";
import { handleVoiceBoothRoute } from "../../preview/voiceBoothRoutes";
import { buildSpliceReelWav, parseEarCheckReply, runEarCheck, type EarCheckClient } from "./earCheck";
import { EAR_CHECK_NOTICE, earCheckSettingPath, readEarCheckSetting, writeEarCheckSetting } from "./earCheckSetting";
import { RATE, type KeptSegment } from "./trimPlan";

test("ear-check switch defaults to off, rejects corrupt or legacy files, and writes atomically", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ear-check-setting-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = earCheckSettingPath({ AIDEOS_SETTINGS_DIR: dir });

  assert.equal(readEarCheckSetting(file).allowed, false);
  assert.equal(readEarCheckSetting(file).source, "default");

  // Legacy or corrupt settings file must always read as off.
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ schema: "aideos.voice-ear-check/0", allowed: true }));
  assert.equal(readEarCheckSetting(file).allowed, false);
  fs.writeFileSync(file, "{not valid json");
  assert.equal(readEarCheckSetting(file).allowed, false);
  assert.equal(readEarCheckSetting(file).source, "unreadable");

  const savedOn = writeEarCheckSetting(true, "studio", file);
  assert.equal(savedOn.allowed, true);
  assert.equal(readEarCheckSetting(file).allowed, true);
  const savedOff = writeEarCheckSetting(false, "studio", file);
  assert.equal(savedOff.allowed, false);
  assert.equal(readEarCheckSetting(file).allowed, false);
  assert.match(EAR_CHECK_NOTICE, /leave this computer/i);
});

test("buildSpliceReelWav extracts only short splice windows around cuts and never sends the whole recording", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ear-check-reel-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const wavPath = path.join(dir, "master.wav");
  // 20-second recording with 2 cuts at 6.0 s and 14.0 s -> reel should be ~6.35 s, far shorter than 20 s.
  const samples = Float32Array.from({ length: 20 * RATE }, (_, i) => 0.15 * Math.sin(2 * Math.PI * 220 * i / RATE));
  fs.writeFileSync(wavPath, encodeWav(samples, RATE));

  const { wav, seams } = buildSpliceReelWav(wavPath, [6.0, 14.0]);
  assert.equal(seams.length, 2);
  assert.equal(wav.toString("latin1", 0, 4), "RIFF");
  const reelSec = (wav.length - 44) / 2 / 16000;
  assert.ok(reelSec >= 6.0 && reelSec <= 6.8, `expected compact ~6.35 s splice reel, got ${reelSec.toFixed(2)} s`);
});

test("runEarCheck never calls model when off, parses verdicts when on, and never fakes checked on error", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ear-check-run-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const settingFile = path.join(dir, "voice-ear-check.json");
  const wavPath = path.join(dir, "master.wav");
  const samples = Float32Array.from({ length: 10 * RATE }, (_, i) => 0.15 * Math.sin(2 * Math.PI * 200 * i / RATE));
  fs.writeFileSync(wavPath, encodeWav(samples, RATE));
  const kept: KeptSegment[] = [
    { start: 0, end: 4, outputStart: 0, outputEnd: 4, crossfadeSec: 0 },
    { start: 5.5, end: 11.5, outputStart: 4, outputEnd: 10, crossfadeSec: 0.025 },
  ];

  let called = 0;
  const fakeClient: EarCheckClient = {
    name: "fake",
    model: "gemini-test",
    async checkSpliceWav() {
      called++;
      return JSON.stringify({
        cuts: [{ index: 1, clippedWord: true, leftoverRepeat: false, awkwardJump: false, note: "Word ending sounded slightly tight." }],
      });
    },
  };

  // Switch off (default): client must never be called.
  const off = await runEarCheck(wavPath, kept, { settingFile, client: fakeClient });
  assert.equal(off.status, "off");
  assert.equal(called, 0);

  // Switch on: client receives only compact WAV and verdict flags clippedWord as needs-ear.
  writeEarCheckSetting(true, "studio", settingFile);
  const checked = await runEarCheck(wavPath, kept, { settingFile, client: fakeClient });
  assert.equal(called, 1);
  assert.equal(checked.status, "checked");
  assert.equal(checked.flaggedCount, 1);
  assert.equal(checked.verdicts[0].verdict, "needs-ear");
  assert.equal(checked.verdicts[0].clippedWord, true);

  // Missing seam in reply defaults safely to needs-ear.
  const missing = parseEarCheckReply(JSON.stringify({ cuts: [] }), [{ index: 1, cutSec: 4, reelStartSec: 0, reelEndSec: 3 }]);
  assert.equal(missing[0].verdict, "needs-ear");

  // Client failure must report unavailable, never checked.
  const failingClient: EarCheckClient = {
    name: "fake",
    model: "gemini-test",
    async checkSpliceWav() { throw new Error("agy is not signed in"); },
  };
  const failed = await runEarCheck(wavPath, kept, { settingFile, client: failingClient });
  assert.equal(failed.status, "unavailable");
  assert.match(failed.reason ?? "", /not signed in/);
});

test("Studio /api/voice-booth/ear-check GET and POST routes persist the switch and validate input", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ear-check-route-"));
  const prevSettings = process.env.AIDEOS_SETTINGS_DIR;
  process.env.AIDEOS_SETTINGS_DIR = dir;
  t.after(() => {
    if (prevSettings === undefined) delete process.env.AIDEOS_SETTINGS_DIR;
    else process.env.AIDEOS_SETTINGS_DIR = prevSettings;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const callRoute = (method: "GET" | "POST", body?: unknown) => new Promise<{ status: number; json: Record<string, unknown> }>((resolve) => {
    const stream = Readable.from(body === undefined ? [] : [JSON.stringify(body)]);
    const req = Object.assign(stream, { method, url: "/api/voice-booth/ear-check", headers: {} }) as unknown as IncomingMessage;
    const res = {} as ServerResponse;
    const handled = handleVoiceBoothRoute(req, res, "/api/voice-booth/ear-check", {
      sendJson: (_r, status, payload) => resolve({ status, json: payload as Record<string, unknown> }),
      serveFile: () => {},
    });
    assert.equal(handled, true);
  });

  const initial = await callRoute("GET");
  assert.equal(initial.status, 200);
  assert.equal((initial.json.earCheck as { allowed: boolean }).allowed, false);

  const bad = await callRoute("POST", { allowed: "yes" });
  assert.equal(bad.status, 400);

  const on = await callRoute("POST", { allowed: true });
  assert.equal(on.status, 200);
  assert.equal((on.json.earCheck as { allowed: boolean }).allowed, true);

  const after = await callRoute("GET");
  assert.equal((after.json.earCheck as { allowed: boolean }).allowed, true);
});
