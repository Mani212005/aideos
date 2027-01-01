/**
 * File Description: Verify the dedicated ear-check opt-in switch (off by default, separate from preview sheets), risk-prioritized compact splice-window extraction, structured verdict parsing, background take.json updates, truthful unavailable fallback, and Studio HTTP route guards (isLocalStudioPage / isOwnerClick).
 * Inputs and outputs: Temporary settings files, synthetic WAV audio and fake EarCheckClient -> setting, splice-reel, verdict, background update and route guard assertions.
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
import { readTakeEarCheck, startEarCheckInBackground } from "./cleanTake";
import { buildSpliceReelWav, parseEarCheckReply, prioritizeCutSeams, runEarCheck, type EarCheckClient } from "./earCheck";
import { EAR_CHECK_NOTICE_OFF, EAR_CHECK_NOTICE_ON, earCheckNotice, earCheckSettingPath, readEarCheckSetting, writeEarCheckSetting } from "./earCheckSetting";
import { RATE, type KeptSegment, type TrimReport } from "./trimPlan";

test("ear-check switch defaults to off, rejects corrupt or legacy files, writes atomically, and uses state-appropriate short copy", (t) => {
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

  assert.equal(earCheckNotice(false), EAR_CHECK_NOTICE_OFF);
  assert.equal(earCheckNotice(true), EAR_CHECK_NOTICE_ON);
  assert.match(EAR_CHECK_NOTICE_OFF, /^Off by default\./);
  assert.ok(!EAR_CHECK_NOTICE_ON.startsWith("Off"), "on notice must not begin with Off");
});

test("buildSpliceReelWav extracts compact windows and prioritizeCutSeams picks retakes and fillers ahead of plain pauses", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ear-check-reel-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const wavPath = path.join(dir, "master.wav");
  // 40-second recording with 18 cuts: first 12 are plain silence pauses, last 6 are 3 fillers + 3 retakes.
  const samples = Float32Array.from({ length: 40 * RATE }, (_, i) => 0.15 * Math.sin(2 * Math.PI * 220 * i / RATE));
  fs.writeFileSync(wavPath, encodeWav(samples, RATE));

  const kept: KeptSegment[] = [];
  const cuts: NonNullable<TrimReport["cuts"]> = [];
  for (let i = 0; i < 19; i++) {
    const srcStart = i * 2.5;
    const srcEnd = srcStart + 2.0;
    const outStart = i * 2.0;
    kept.push({ start: srcStart, end: srcEnd, outputStart: outStart, outputEnd: outStart + 2.0, crossfadeSec: i > 0 ? 0.025 : 0 });
    if (i < 18) {
      const kind = i >= 15 ? "retake" : i >= 12 ? "filler" : "pause";
      cuts.push({ start: srcEnd, end: srcEnd + 0.5, kind, text: `${kind} ${i + 1}`, reason: kind });
    }
  }

  const { selected, cutsTotal } = prioritizeCutSeams(kept, cuts);
  assert.equal(cutsTotal, 18);
  assert.equal(selected.length, 12);
  assert.equal(selected.filter((c) => c.risk === "retake").length, 3);
  assert.equal(selected.filter((c) => c.risk === "filler").length, 3);
  assert.equal(selected.filter((c) => c.risk === "pause").length, 6);
  // Selected seams remain in chronological output order.
  for (let i = 1; i < selected.length; i++) assert.ok(selected[i].cutSec > selected[i - 1].cutSec);

  const { wav, seams } = buildSpliceReelWav(wavPath, [6.0, 14.0]);
  assert.equal(seams.length, 2);
  assert.equal(wav.toString("latin1", 0, 4), "RIFF");
  const reelSec = (wav.length - 44) / 2 / 16000;
  assert.ok(reelSec >= 6.0 && reelSec <= 6.8, `expected compact ~6.35 s splice reel, got ${reelSec.toFixed(2)} s`);
});

test("runEarCheck obeys switch, carries cutsTotal, never fakes checked on error, and updates take.json in background", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ear-check-run-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const settingFile = path.join(dir, "voice-ear-check.json");
  const wavPath = path.join(dir, "master.wav");
  const samples = Float32Array.from({ length: 40 * RATE }, (_, i) => 0.15 * Math.sin(2 * Math.PI * 200 * i / RATE));
  fs.writeFileSync(wavPath, encodeWav(samples, RATE));

  const kept: KeptSegment[] = [];
  const cuts: NonNullable<TrimReport["cuts"]> = [];
  for (let i = 0; i < 19; i++) {
    kept.push({ start: i * 2.5, end: i * 2.5 + 2.0, outputStart: i * 2.0, outputEnd: i * 2.0 + 2.0, crossfadeSec: i > 0 ? 0.025 : 0 });
    if (i < 18) cuts.push({ start: i * 2.5 + 2.0, end: i * 2.5 + 2.5, kind: i >= 15 ? "retake" : "pause", text: "cut", reason: "cut" });
  }

  let called = 0;
  const fakeClient: EarCheckClient = {
    name: "fake",
    model: "gemini-test",
    async checkSpliceWav() {
      called++;
      return JSON.stringify({
        cuts: Array.from({ length: 12 }, (_, idx) => ({
          index: idx + 1,
          clippedWord: idx === 11,
          leftoverRepeat: false,
          awkwardJump: false,
          note: idx === 11 ? "Word ending sounded tight." : "Clean.",
        })),
      });
    },
  };

  // Switch off (default): client must never be called.
  const off = await runEarCheck(wavPath, kept, { settingFile, client: fakeClient, cuts });
  assert.equal(off.status, "off");
  assert.equal(off.cutsTotal, 18);
  assert.equal(called, 0);

  // Switch on: client checks 12 of 18 cuts, prioritizing the 3 retakes, and carries cutsTotal = 18.
  writeEarCheckSetting(true, "studio", settingFile);
  const checked = await runEarCheck(wavPath, kept, { settingFile, client: fakeClient, cuts });
  assert.equal(called, 1);
  assert.equal(checked.status, "checked");
  assert.equal(checked.cutsTotal, 18);
  assert.equal(checked.verdicts.length, 12);
  assert.equal(checked.flaggedCount, 1);
  assert.equal(checked.verdicts[11].verdict, "needs-ear");

  // Background helper updates take.json atomically with "Checked 12 of 18 cuts by ear (retakes and fillers first): 1 need your ear."
  const takeFile = path.join(dir, "take.json");
  const trimReport: TrimReport = {
    rawDurationSec: 47,
    cleanedDurationSec: 38,
    removedFillers: 0,
    removedRetakes: 3,
    trimmedSilenceSec: 6,
    keptSegments: kept,
    cuts,
  };
  fs.writeFileSync(takeFile, JSON.stringify({ metrics: { cleanup: { earCheck: { status: "checking", cutsTotal: 18, verdicts: [], flaggedCount: 0 }, steps: [] } } }));
  const running = startEarCheckInBackground(dir, wavPath, trimReport, { settingFile, client: fakeClient });
  assert.equal(readTakeEarCheck(dir).earCheck?.status, "checking");
  assert.match(readTakeEarCheck(dir).steps.at(-1)!, /^Checking up to 12 of 18 cuts/);
  const bgResult = await running;
  assert.equal(bgResult.status, "checked");
  const persisted = JSON.parse(fs.readFileSync(takeFile, "utf8")) as { metrics: { cleanup: { earCheck: { status: string; cutsTotal: number }; steps: string[] } } };
  assert.equal(persisted.metrics.cleanup.earCheck.status, "checked");
  assert.equal(persisted.metrics.cleanup.earCheck.cutsTotal, 18);
  assert.ok(persisted.metrics.cleanup.steps.some((s) => s.includes("Checked 12 of 18 cuts by ear (retakes and fillers first): 1 need your ear.")));

  fs.writeFileSync(takeFile, JSON.stringify({ metrics: { cleanup: {
    earCheck: { status: "checking", cutsTotal: 5, verdicts: [], flaggedCount: 0 }, steps: [],
  } } }));
  const five = startEarCheckInBackground(dir, wavPath, { ...trimReport, keptSegments: kept.slice(0, 6) }, { settingFile, client: fakeClient });
  assert.match(readTakeEarCheck(dir).steps.at(-1)!, /^Checking 5 cuts by ear/);
  await five;

  // Missing seam in reply defaults safely to needs-ear.
  const missing = parseEarCheckReply(JSON.stringify({ cuts: [] }), [{ index: 1, cutSec: 4, risk: "retake", reelStartSec: 0, reelEndSec: 3 }]);
  assert.equal(missing[0].verdict, "needs-ear");

  // Client failure must report unavailable, never checked.
  const failingClient: EarCheckClient = {
    name: "fake",
    model: "gemini-test",
    async checkSpliceWav() { throw new Error("agy is not signed in"); },
  };
  const failed = await runEarCheck(wavPath, kept, { settingFile, client: failingClient, cuts });
  assert.equal(failed.status, "unavailable");
  assert.equal(failed.cutsTotal, 18);
  assert.match(failed.reason ?? "", /not signed in/);
});

test("Studio /api/voice-booth/ear-check refuses non-local GET and non-owner-click POST with 403, and persists owner clicks", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ear-check-route-"));
  const prevSettings = process.env.AIDEOS_SETTINGS_DIR;
  process.env.AIDEOS_SETTINGS_DIR = dir;
  t.after(() => {
    if (prevSettings === undefined) delete process.env.AIDEOS_SETTINGS_DIR;
    else process.env.AIDEOS_SETTINGS_DIR = prevSettings;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const callRoute = (
    method: "GET" | "POST",
    options: { url?: string; body?: unknown; headers?: Record<string, string>; remoteAddress?: string } = {},
  ) => new Promise<{ status: number; json: Record<string, unknown> }>((resolve) => {
    const url = options.url ?? "/api/voice-booth/ear-check";
    const stream = Readable.from(options.body === undefined ? [] : [JSON.stringify(options.body)]);
    const req = Object.assign(stream, {
      method,
      url,
      headers: options.headers ?? {},
      socket: { remoteAddress: options.remoteAddress ?? "127.0.0.1" },
    }) as unknown as IncomingMessage;
    const res = {} as ServerResponse;
    const handled = handleVoiceBoothRoute(req, res, url, {
      sendJson: (_r, status, payload) => resolve({ status, json: payload as Record<string, unknown> }),
      serveFile: () => {},
    });
    assert.equal(handled, true);
  });

  // 1. Hosted / proxied GET is refused with 403 (isLocalStudioPage).
  const remoteGet = await callRoute("GET", {
    headers: { host: "studio.example.com", "x-forwarded-host": "studio.example.com" },
    remoteAddress: "203.0.113.10",
  });
  assert.equal(remoteGet.status, 403);

  const remoteTakeGet = await callRoute("GET", {
    url: "/api/voice-booth/ear-check/take?filmId=demo&takeId=long-20261230T000000Z-abc123",
    headers: { host: "127.0.0.1:4179", "x-forwarded-for": "203.0.113.10" },
    remoteAddress: "127.0.0.1",
  });
  assert.equal(remoteTakeGet.status, 403);

  // 2. Agent / script POST without browser same-origin headers is refused with 403 (isOwnerClick) and leaves disk off.
  const agentPost = await callRoute("POST", {
    body: { allowed: true },
    headers: { host: "127.0.0.1:4179" },
    remoteAddress: "127.0.0.1",
  });
  assert.equal(agentPost.status, 403);

  const crossSitePost = await callRoute("POST", {
    body: { allowed: true },
    headers: { host: "127.0.0.1:4179", origin: "http://127.0.0.1:4179", "sec-fetch-site": "cross-site" },
    remoteAddress: "127.0.0.1",
  });
  assert.equal(crossSitePost.status, 403);
  assert.equal(readEarCheckSetting(earCheckSettingPath({ AIDEOS_SETTINGS_DIR: dir })).allowed, false);

  // 3. Genuine local Studio GET + owner-click POST succeed and return state-matched notice text.
  const localGetHeaders = { host: "127.0.0.1:4179" };
  const ownerClickHeaders = {
    host: "127.0.0.1:4179",
    origin: "http://127.0.0.1:4179",
    "sec-fetch-site": "same-origin",
  };

  const previousVideos = process.env.AIDEOS_VIDEOS_DIR;
  process.env.AIDEOS_VIDEOS_DIR = dir;
  t.after(() => {
    if (previousVideos === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = previousVideos;
  });
  const takeId = "long-20261230T000000Z-abc123";
  const folder = path.join(dir, "demo", "voice-booth", "takes", takeId);
  fs.mkdirSync(folder, { recursive: true });
  const cleanup = {
    earCheck: { status: "checking", cutsTotal: 5, flaggedCount: 0, verdicts: [] },
    steps: ["Sound cleaned.", "Checking up to 12 of 5 cuts by ear in the background; you can use this take now."],
  };
  fs.writeFileSync(path.join(folder, "take.json"), JSON.stringify({ metrics: { cleanup } }));
  const restarted = await callRoute("GET", {
    headers: localGetHeaders, url: `/api/voice-booth/ear-check/take?filmId=demo&takeId=${takeId}`,
  });
  assert.equal(restarted.status, 200);
  assert.equal((restarted.json.earCheck as { status: string }).status, "unavailable");
  assert.deepEqual(restarted.json.steps, ["Sound cleaned.", "Not checked by ear. The background check stopped."]);

  const initial = await callRoute("GET", { headers: localGetHeaders });
  assert.equal(initial.status, 200);
  assert.equal((initial.json.earCheck as { allowed: boolean }).allowed, false);
  assert.equal((initial.json.earCheck as { notice: string }).notice, EAR_CHECK_NOTICE_OFF);

  const bad = await callRoute("POST", { body: { allowed: "yes" }, headers: ownerClickHeaders });
  assert.equal(bad.status, 400);

  const on = await callRoute("POST", { body: { allowed: true }, headers: ownerClickHeaders });
  assert.equal(on.status, 200);
  assert.equal((on.json.earCheck as { allowed: boolean }).allowed, true);
  assert.equal((on.json.earCheck as { notice: string }).notice, EAR_CHECK_NOTICE_ON);

  const after = await callRoute("GET", { headers: localGetHeaders });
  assert.equal((after.json.earCheck as { allowed: boolean }).allowed, true);
  assert.equal((after.json.earCheck as { notice: string }).notice, EAR_CHECK_NOTICE_ON);
});
