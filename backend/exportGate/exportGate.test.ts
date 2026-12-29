/**
 * File Description: The owner's export rules of 2026-12-22, one test per rule: a spoken call to action, a strong first 3 seconds, a pace limit, effects that can be heard on every visual event, and "not checked" never counting as a pass.
 * Inputs and outputs: synthetic facts, the canvas and Cinema fixtures -> assertions on gate reports and on a refused export.
 * Used by: npm test.
 */
import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { resolveCinemaTimeline } from "../cinema/cues";
import { loadCinemaManifest, loadTimedWords } from "../cinema/runner";
import { sha256FileStreamed } from "../sha256";
import { readPackageFilm } from "../pipeline/filmStore";
import { getVideosDir, resolvePackageDir } from "../videoPackageLoader";
import { createRenderJob } from "../renderJob";
import { renderFilmHash } from "../renderFilmHash";
import { loadFixtureFilm } from "../testSupport/fixtureFilms";
import type { SpokenSentence } from "./cta";
import type { VisualEvent } from "./events";
import { evaluateExportGate, formatGateReport, type GateCheckKey, type GateFacts, type GateReport } from "./gate";
import { ExportGateError, gateCinemaDraft, runExportGate } from "./index";
import type { StemLevels } from "./sound";

const STORY_SEC = 12;
const WINDOWS = STORY_SEC * 20;

// Builds sentences of a 12 second story that ends on the given line.
function spoken(last: string): SpokenSentence[] {
  return [
    { text: "A clock hand can hold the order of words.", startSec: 0.1, endSec: 4 },
    { text: "Each word spins its vector by its position.", startSec: 4.2, endSec: 8 },
    { text: last, startSec: 8.4, endSec: 11.8 },
  ];
}

// Builds the stems of a mix: steady voice and quiet music, with an effect of the given level at each time.
function stems(effectTimes: number[], effectDb: number): StemLevels {
  const effectsDb = new Array<number>(WINDOWS).fill(-90);
  for (const time of effectTimes) for (let i = 0; i < 3; i++) effectsDb[Math.floor(time * 20) + i] = effectDb;
  return { voiceDb: new Array<number>(WINDOWS).fill(-22), musicDb: new Array<number>(WINDOWS).fill(-42), effectsDb };
}

const CHANGES = [1, 2.2, 3.6, 5, 6.4, 7.8, 9.2, 10.6];
const cuts = (times: number[]): VisualEvent[] => times.map((timeSec) => ({ timeSec, kind: "scene" }));

// A short that meets every rule, with the given facts replaced.
function facts(over: Partial<GateFacts> = {}): GateFacts {
  return {
    subject: "Word order", title: "How AI knows word order", format: "reel", direction: "cinema", storySec: STORY_SEC,
    sentences: { value: spoken("Try spinning a word vector yourself and tell me what breaks.") },
    events: { value: cuts(CHANGES) }, captionSec: { value: [] },
    sound: { value: stems(CHANGES, -26) }, declaredEffects: null, delivery: { value: [] }, switchedOff: {}, ...over,
  };
}

// Returns one check of a report.
function check(report: GateReport, key: GateCheckKey) {
  return report.checks.find((item) => item.key === key)!;
}

test("owner rules 2026-12-22: a film that meets every rule is finished, long and short, canvas and cinema", () => {
  for (const format of ["long", "reel"] as const) {
    for (const direction of ["canvas", "cinema"] as const) {
      const report = evaluateExportGate(facts({ format, direction }));
      assert.equal(report.finished, true, JSON.stringify(report.checks));
    }
  }
});

test("owner rule 1 of 2026-12-22: the narration ends on a spoken ask tied to this video, and the voice is really there", () => {
  const cases: Array<[string, RegExp]> = [
    ["At position three they spin like clocks.", /at 0:08\.4 .*does not ask the viewer.*record one closing sentence/],
    ["Like and subscribe for more.", /would fit the end of any video: rewrite it/],
  ];
  for (const [line, message] of cases) {
    const report = evaluateExportGate(facts({ sentences: { value: spoken(line) } }));
    assert.equal(report.finished, false);
    assert.match(check(report, "spoken-cta").failures.join(), message);
  }
  const silent = stems(CHANGES, -26);
  silent.voiceDb.fill(-90, Math.floor(8.4 * 20));
  const unspoken = evaluateExportGate(facts({ sound: { value: silent } }));
  assert.match(check(unspoken, "spoken-cta").failures.join(), /the voice is silent there: record it/);
});

test("owner rule 2 of 2026-12-22: the first 3 seconds hold two visual events and one impact that can be heard", () => {
  const late = CHANGES.slice(2);
  const slow = check(evaluateExportGate(facts({ events: { value: cuts(late) } })), "opening");
  assert.match(slow.failures.join(), /between 0:00\.0 and 0:03\.0, and the next one is at 0:03\.6: add two there/);
  const quiet = check(evaluateExportGate(facts({ sound: { value: stems(late, -26) } })), "opening");
  assert.match(quiet.failures.join(), /No impact sound can be heard between 0:00\.0 and 0:03\.0/);
});

test("owner rule 3 of 2026-12-22: the longest gap between visual events is about 3 s in a short and 5 s in a long film", () => {
  const events = { value: cuts([1, 2.2, 6.4, 10]) };
  const short = check(evaluateExportGate(facts({ events })), "pace");
  assert.match(short.failures.join(), /goes 4\.2 s without .* from 0:02\.2 to 0:06\.4, and the limit is about 3 s .*add one inside each stretch/);
  assert.equal(check(evaluateExportGate(facts({ events, format: "long" })), "pace").status, "pass");
  const still = check(evaluateExportGate(facts({ events: { value: cuts([1, 2.2, 8]) }, format: "long" })), "pace");
  assert.match(still.failures.join(), /the limit is about 5 s/);
});

test("reference reels, decision of 2026-12-24: something in a short changes every 1.5 s or faster, captions included", () => {
  const events = { value: cuts([1, 2.5, 5, 7.5, 10]) };
  assert.match(check(evaluateExportGate(facts({ events })), "pace").failures.join(), /reference reels change every 1\.5 s/);
  const captionSec = { value: [0.1, 1.8, 3.7, 6.2, 8.8, 11] };
  assert.equal(check(evaluateExportGate(facts({ events, captionSec })), "pace").status, "pass");
  assert.equal(check(evaluateExportGate(facts({ events, format: "long" })), "pace").status, "pass");
});

test("owner rule 4 of 2026-12-22: every visual event has an effect that can be heard next to voice and music", () => {
  const missing = check(evaluateExportGate(facts({ sound: { value: stems(CHANGES.slice(0, -1), -26) } })), "sound-effects");
  assert.match(missing.failures.join(), /1 of 8 visual events .* at 0:10\.6: add an effect there/);
  const buried = check(evaluateExportGate(facts({ sound: { value: stems(CHANGES, -45) } })), "sound-effects");
  assert.match(buried.failures.join(), /8 of 8 visual events have no sound effect a viewer can hear/);
});

test("owner decision 2026-12-25: a change may be quiet on purpose, with a reason, but never the opening, a scene cut or the closing card, and never most of the film", () => {
  const object = (timeSec: number): VisualEvent => ({ timeSec, kind: "object" });
  const heard = [1, 2.2, 5, 9.2];
  const events: VisualEvent[] = [...cuts([1, 2.2, 5]), object(3.6), object(6.4), object(7.8), object(9.2), { timeSec: 10.6, kind: "end-card" as const }].sort((a, b) => a.timeSec - b.timeSec);
  const gate = (over: Partial<GateFacts>) => check(evaluateExportGate(facts({ format: "long", events: { value: events }, ...over })), "sound-effects");
  const quiet = [3.6, 6.4, 7.8].map((timeSec) => ({ timeSec, why: "shares the card sound before it" }));

  const calm = gate({ sound: { value: stems([...heard, 10.6], -26) }, quiet });
  assert.equal(calm.status, "pass", calm.failures.join());
  assert.match(calm.detail, /5 of 8 visual events .* 3 are quiet on purpose/);
  // Without the declaration the same silence is still a mistake.
  assert.match(gate({ sound: { value: stems([...heard, 10.6], -26) } }).failures.join(), /3 of 8 visual events/);
  // The closing card and a cut stay compulsory, declared or not.
  const why = "wanted silence";
  assert.match(gate({ sound: { value: stems([1, 2.2, 3.6, 6.4, 7.8, 9.2], -26) }, quiet: [{ timeSec: 5, why }, { timeSec: 10.6, why }] }).failures.join(), /2 of 8 .*0:05\.0.*0:10\.6/);
  // The opening hook too.
  assert.match(gate({ sound: { value: stems([5, 9.2, 10.6, 3.6, 6.4, 7.8], -26) }, quiet: [{ timeSec: 1, why }, { timeSec: 2.2, why }] }).failures.join(), /0:01\.0/);
  // Declaring nearly everything quiet is not a calm film, it is a film without sound design.
  const objects = CHANGES.map(object);
  const mute = gate({ events: { value: objects }, sound: { value: stems([1, 2.2], -26) }, quiet: CHANGES.slice(2).map((timeSec) => ({ timeSec, why })) });
  assert.match(mute.failures.join(), /6 of 8 visual events are declared quiet/);
});

test("owner rule 5 of 2026-12-22: what could not be checked is reported as not checked and never counts as a pass", () => {
  const missing = "the file is missing";
  const cases: Array<[Partial<GateFacts>, GateCheckKey[]]> = [
    [{ sentences: { missing } }, ["spoken-cta"]],
    [{ events: { missing } }, ["opening", "pace", "sound-effects"]],
    [{ sound: { missing } }, ["spoken-cta", "opening", "sound-effects"]],
    [{ delivery: { missing } }, ["delivery"]],
  ];
  for (const [over, keys] of cases) {
    const report = evaluateExportGate(facts(over));
    assert.equal(report.finished, false);
    assert.deepEqual(report.checks.filter((item) => item.status === "not_checked").map((item) => item.key), keys);
    for (const key of keys) assert.match(check(report, key).notChecked.join(), /the file is missing/);
  }
});

test("owner rules 2026-12-22: a canvas final export is refused before a frame is drawn, and a Cinema draft says what is wrong", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-export-gate-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let drawn = 0;
  const job = createRenderJob(
    { film: loadFixtureFilm("fixture-canvas-a"), format: "long", outPath: path.join(dir, "long.mp4"), profile: "final" },
    { checkDiskBudget: async () => {}, render: async () => { drawn++; } },
    // The gate under test is the real one; the checks before it have their own tests.
    { services: { checkDeliverable: () => {}, checkRights: () => null, checkFootage: () => {}, retimeAudio: () => {} } },
  );
  await assert.rejects(job.run(), (error: unknown) => error instanceof ExportGateError && /NOT FINISHED/.test(error.message));
  assert.equal(drawn, 0);

  const fixture = path.resolve(__dirname, "../testSupport/fixtures/cinema/cartridge-swap");
  const words = loadTimedWords(path.join(fixture, "words.json"));
  const draft = gateCinemaDraft(resolveCinemaTimeline(loadCinemaManifest(path.join(fixture, "manifest.json")), words), words, "reel");
  assert.equal(check(draft, "spoken-cta").status, "fail");
  assert.equal(draft.finished, false);
});

test("gate checks a finished scene MP4 against its film and rejects mismatched bytes", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scene-gate-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, "Final.mp4");
  fs.copyFileSync(path.join(resolvePackageDir("footage-hero"), "footage/broll-16fps.mp4"), target);
  const film = readPackageFilm("hello-scene");
  assert.ok(film);
  const record = {
    filmId: film.id, filmHash: renderFilmHash(film), renderer: "native", profile: "final",
    output: { format: "long" }, outputHash: await sha256FileStreamed(target),
  };
  await assert.rejects(runExportGate({ target }), /--film/);
  fs.writeFileSync(`${target}.render.json`, JSON.stringify({ ...record, filmHash: "stale" }));
  await assert.rejects(runExportGate({ target }), /current film does not match/);
  fs.writeFileSync(`${target}.render.json`, JSON.stringify(record));
  const [report] = await runExportGate({ target });
  assert.equal(report.direction, "canvas");
  assert.equal(report.subject, film.title);
  assert.deepEqual(report, (await runExportGate({ target: film.id, format: "long" }))[0]);
  fs.appendFileSync(target, "changed");
  await assert.rejects(runExportGate({ target }), /does not match/);
});

// Creates a minimal film package in the throwaway videos dir whose own gate checks all pass.
function writePassingScenePackage(t: test.TestContext, slug: string) {
  const base = readPackageFilm("hello-scene");
  assert.ok(base);
  const reason = "fixture for gate hash test";
  const film = {
    ...base,
    id: slug,
    subtitles: false,
    plainGround: { reason },
    production: { voice: "off" as const, captions: "off" as const, cta: "off" as const, music: "off" as const, sfx: "off" as const, tempo: "free" as const, background: { plain: reason } },
  };
  const pkg = path.join(getVideosDir(), slug);
  fs.rmSync(pkg, { recursive: true, force: true });
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, "film.json"), JSON.stringify(film, null, 2));
  t.after(() => fs.rmSync(pkg, { recursive: true, force: true }));
  return film;
}

test("gate never reports an older render record without outputHash as finished", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scene-gate-no-hash-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, "Old.mp4");
  fs.copyFileSync(path.join(resolvePackageDir("footage-hero"), "footage/broll-16fps.mp4"), target);
  const film = writePassingScenePackage(t, `gate-no-hash-${process.pid}-${Date.now()}`);
  const [byName] = await runExportGate({ target: film.id, format: "long" });
  assert.equal(byName.finished, true, formatGateReport(byName));

  const recordWithoutHash = {
    filmId: film.id, filmHash: renderFilmHash(film), renderer: "native", profile: "final",
    output: { format: "long" },
  };
  fs.writeFileSync(`${target}.render.json`, JSON.stringify(recordWithoutHash));

  // The untouched MP4 has no outputHash, so the gate cannot check the video: not finished, with the reason in the report, the text and the CLI.
  const [report] = await runExportGate({ target });
  assert.equal(report.finished, false, "must not be finished");
  assert.ok(report.videoNotChecked, "must carry videoNotChecked");
  assert.match(report.videoNotChecked, /film data was checked/i);
  assert.match(report.videoNotChecked, /video file could not be/i);
  assert.match(report.videoNotChecked, /no (?:video )?hash/i);
  assert.match(report.videoNotChecked, /render.*again/i);

  const text = formatGateReport(report);
  assert.match(text, /^NOT FINISHED:/);
  assert.ok(text.includes(report.videoNotChecked), "plain text must explain why");

  const cliJson = spawnSync(
    path.resolve(__dirname, "../../bin/aideos"),
    ["gate", target, "--json"],
    { encoding: "utf8", env: { ...process.env } },
  );
  assert.equal(cliJson.status, 1, `CLI exit code must be 1, got ${cliJson.status}: ${cliJson.stderr}`);
  const parsed = JSON.parse(cliJson.stdout) as GateReport[];
  assert.equal(parsed[0].finished, false);
  assert.equal(parsed[0].videoNotChecked, report.videoNotChecked);

  const cliText = spawnSync(
    path.resolve(__dirname, "../../bin/aideos"),
    ["gate", target],
    { encoding: "utf8", env: { ...process.env } },
  );
  assert.equal(cliText.status, 1, `CLI text exit code must be 1, got ${cliText.status}: ${cliText.stderr}`);
  assert.match(cliText.stdout, /^NOT FINISHED:/);
  assert.ok(cliText.stdout.includes(report.videoNotChecked), "CLI plain text must explain why");

});

test("gate keeps the hash check unchanged: passes when valid", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scene-gate-hash-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, "Hashed.mp4");
  fs.copyFileSync(path.join(resolvePackageDir("footage-hero"), "footage/broll-16fps.mp4"), target);
  const film = writePassingScenePackage(t, `gate-with-hash-${process.pid}-${Date.now()}`);
  const record = {
    filmId: film.id, filmHash: renderFilmHash(film), renderer: "native", profile: "final",
    output: { format: "long" }, outputHash: await sha256FileStreamed(target),
  };
  fs.writeFileSync(`${target}.render.json`, JSON.stringify(record));
  const [byPath] = await runExportGate({ target });
  const [byName] = await runExportGate({ target: film.id, format: "long" });
  assert.equal(byPath.finished, true, formatGateReport(byPath));
  assert.equal(byPath.videoNotChecked, undefined);
  assert.deepEqual(byPath, byName);

  const cliPass = spawnSync(
    path.resolve(__dirname, "../../bin/aideos"),
    ["gate", target],
    { encoding: "utf8", env: { ...process.env } },
  );
  assert.equal(cliPass.status, 0, cliPass.stderr);
  assert.match(cliPass.stdout, /^FINISHED:/);

});

test("gate verifies a finished canvas MP4 rendered without film.production, both in place and when delivered", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scene-gate-render-"));
  const deliveryDir = path.join(dir, "delivery");
  const prevDelivery = process.env.AIDEOS_DELIVERY_DIR;
  process.env.AIDEOS_DELIVERY_DIR = deliveryDir;
  t.after(() => {
    if (prevDelivery === undefined) delete process.env.AIDEOS_DELIVERY_DIR;
    else process.env.AIDEOS_DELIVERY_DIR = prevDelivery;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const sampleMp4 = path.join(resolvePackageDir("footage-hero"), "footage/broll-16fps.mp4");
  const film = readPackageFilm("hello-scene");
  assert.ok(film);
  assert.equal(film.production, undefined, "hello-scene has no production block");

  const fakeNative = {
    name: "native",
    checkDiskBudget: async () => {},
    render: async ({ outPath }: { outPath: string }) => {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.copyFileSync(sampleMp4, outPath);
    },
  };
  const services = {
    checkDeliverable: () => {},
    checkRights: () => null,
    checkFootage: () => {},
    retimeAudio: () => {},
    checkFinished: () => null,
    master: async () => ({ status: "skipped" as const, reason: "test" }),
    probe: (format: "long" | "reel", file: string) => ({
      format,
      path: file,
      width: 1920,
      height: 1080,
      fps: 30,
      durationSec: 12,
      sizeBytes: fs.statSync(file).size,
    }),
  };

  // Direct render to package renders/long.mp4 must write outputHash so gate checks it as canvas with verified video bytes.
  const directOut = path.join(dir, "long.mp4");
  await createRenderJob({ film, format: "long", outPath: directOut, profile: "final" }, fakeNative, { services }).run();
  const [directReport] = await runExportGate({ target: directOut });
  assert.equal(directReport.direction, "canvas");
  assert.equal(directReport.videoNotChecked, undefined, "direct render record must include outputHash");

  // Delivered master in the title library must also get its .render.json sidecar with outputHash so gate checks it as canvas.
  const deliveredJob = await createRenderJob(
    { film, format: "long", outPath: path.join(dir, "deliver-long.mp4"), profile: "final", delivery: { title: film.title } },
    fakeNative,
    { services },
  ).run();
  const [deliveredReport] = await runExportGate({ target: deliveredJob.output.path });
  assert.equal(deliveredReport.direction, "canvas");
  assert.equal(deliveredReport.videoNotChecked, undefined, "delivered master must carry .render.json with outputHash");
});
