/**
 * File Description: Behavioural tests of the film acceptance machine (audit machine M4): the pure state transitions
 * (including impossible ones), the persisted record, the all-check rounds that feed it, and the
 * design-build guard that refuses to silently drop a hand-edited film.json. Uses tiny synthetic packages and stub
 * renders only: no model, no render and no network.
 * Inputs and outputs: events, stub round dependencies and fixture packages -> assertions on states, files and errors.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getVideosDir } from "../videoPackageLoader";
import type { ReviewReport } from "../review/types";
import { recordFrameCheck, recordRoundAcceptance, runRound, type RoundDeps } from "../allCheck/round";
import { allCheckDir, type AllCheckConfig } from "../allCheck/types";
import { encodeWav } from "../pcm";
import { buildDesign } from "../designSpec/build";
import { readFilm } from "../pipeline/filmStore";
import { writeFixtureFilm as writeFilm } from "../testSupport/writeFixtureFilm";
import { checkView } from "./checkView";
import {
  classifyFilmEdit,
  currentDraws,
  effectiveState,
  filmDifferences,
  ImpossibleTransitionError,
  initialRecord,
  transition,
  type AcceptanceEvent,
  type AcceptanceRecord,
  type JudgeDraw,
} from "./machine";
import { acceptancePath, applyEvents, filmEditState, hashFileOrNull, noteFilmWrite, readAcceptance, readRecord } from "./store";

const AT = "2026-11-13T00:00:00.000Z";
const FILM = "film-hash-1";
const MP4 = "mp4-hash-1";

// A draw of the given bytes.
function draw(key: string, passed: boolean, over: Partial<JudgeDraw> = {}): JudgeDraw {
  return { key, mp4Hash: MP4, score: passed ? 9.3 : 8.6, verdict: passed ? "ACCEPT" : "REVISE", gatesPassed: true, passed, at: AT, ...over };
}

// Runs a list of events through the machine from an empty record.
function run(events: AcceptanceEvent[], start: AcceptanceRecord = initialRecord("long")): AcceptanceRecord {
  return events.reduce(transition, start);
}

const RENDERED: AcceptanceEvent = { type: "rendered", filmHash: FILM, mp4Hash: MP4, at: AT };
const MEASURED_OK: AcceptanceEvent = { type: "measured", mp4Hash: MP4, passed: true, gateFailures: [], at: AT };

test("machine: the happy path walks unreviewed to accepted, and every step is a named state", () => {
  let record = initialRecord("long");
  assert.equal(record.state, "unreviewed");
  record = transition(record, RENDERED);
  assert.equal(record.state, "rendered");
  record = transition(record, MEASURED_OK);
  assert.equal(record.state, "measured-passed");
  record = transition(record, { type: "judged", draw: draw("round-1", true) });
  assert.equal(record.state, "judged");
  record = transition(record, { type: "approved", mp4Hash: MP4, at: AT });
  assert.equal(record.state, "accepted");
  assert.equal(effectiveState(record, FILM), "accepted");
});

test("machine: measured gates decide first, so a passing review cannot rescue failed measured checks", () => {
  const record = run([RENDERED, { type: "measured", mp4Hash: MP4, passed: false, gateFailures: ["captions"], at: AT }, { type: "judged", draw: draw("round-1", true) }]);
  assert.equal(record.state, "measured-failed");
  assert.throws(() => transition(record, { type: "approved", mp4Hash: MP4, at: AT }), ImpossibleTransitionError);
});

test("machine: a REVISE verdict stays visible without blocking approval after measured checks pass", () => {
  const record = run([RENDERED, MEASURED_OK, { type: "judged", draw: draw("round-1", false) }]);
  assert.equal(record.state, "judged");
  assert.equal(currentDraws(record)[0].verdict, "REVISE");
  assert.equal(transition(record, { type: "approved", mp4Hash: MP4, at: AT }).state, "accepted");
});

test("machine: impossible transitions throw and name the state and the event", () => {
  const fresh = initialRecord("long");
  assert.throws(() => transition(fresh, MEASURED_OK), /measured while unreviewed: no rendered video/);
  assert.throws(() => transition(fresh, { type: "approved", mp4Hash: MP4, at: AT }), ImpossibleTransitionError);
  const rendered = transition(fresh, RENDERED);
  assert.throws(() => transition(rendered, { type: "approved", mp4Hash: MP4, at: AT }), /approval needs passed measured gates/);
  assert.throws(() => transition(rendered, { type: "revoked", mp4Hash: MP4, at: AT }), /only an accepted record can be revoked/);
  assert.throws(() => transition(rendered, { ...MEASURED_OK, mp4Hash: "other-bytes" } as AcceptanceEvent), /holds/, "evidence about other bytes never lands on these bytes");
  assert.equal(rendered.state, "rendered", "a refused event leaves the record as it was");
});

test("machine: a re-review of unchanged bytes is a recorded second draw, and replaying a draw is not a second draw", () => {
  let record = run([RENDERED, MEASURED_OK, { type: "judged", draw: draw("round-1", true) }, { type: "approved", mp4Hash: MP4, at: AT }]);
  assert.equal(record.state, "accepted");
  // The same render in the next round keeps the first draw.
  record = transition(record, RENDERED);
  assert.equal(record.state, "accepted", "rendering identical bytes again does not erase what was learned");
  record = transition(record, { type: "judged", draw: draw("round-2", false) });
  assert.equal(currentDraws(record).length, 2, "both draws are kept");
  assert.equal(record.state, "accepted", "advice cannot revoke approval of these bytes");
  assert.equal(record.drawsDisagree, true);
  assert.equal(record.approved, true);
  const replayed = transition(record, { type: "judged", draw: draw("round-2", false) });
  assert.equal(currentDraws(replayed).length, 2);
});

test("machine: review history is append-only beyond fifty draws", () => {
  let record = run([RENDERED, MEASURED_OK]);
  for (let i = 0; i < 60; i++) {
    record = transition(record, { type: "judged", draw: draw(`round-${i}`, i % 2 === 0) });
  }
  assert.equal(record.judged.length, 60);
  assert.equal(record.judged[0].key, "round-0", "the first draw remains in the append-only history");
  assert.equal(record.judged[59].key, "round-59", "the newest draw remains in the history");
  assert.equal(record.drawsDisagree, true);
  assert.equal(record.state, "judged", "a negative draw is advisory");
});

test("machine: new bytes start without evidence, and draws of the old bytes stay as history but do not decide", () => {
  const first = run([RENDERED, MEASURED_OK, { type: "judged", draw: draw("round-1", true) }]);
  const second = transition(first, { type: "rendered", filmHash: "film-hash-2", mp4Hash: "mp4-hash-2", at: AT });
  assert.equal(second.state, "rendered");
  assert.equal(second.measured, null);
  assert.equal(second.judged.length, 1, "the history is kept");
  assert.equal(currentDraws(second).length, 0, "but it is not evidence about the new bytes");
});

test("machine: a changed film makes reviewed bytes stale, and restoring the reviewed film revives the verdict", () => {
  const accepted = run([RENDERED, MEASURED_OK, { type: "judged", draw: draw("round-1", true) }, { type: "approved", mp4Hash: MP4, at: AT }]);
  assert.equal(effectiveState(accepted, FILM), "accepted");
  assert.equal(effectiveState(accepted, "film-hash-edited"), "stale");
  assert.equal(effectiveState(accepted, null), "stale", "a missing film is not the reviewed film");
  assert.equal(effectiveState(accepted, FILM), "accepted");
  assert.equal(effectiveState(initialRecord("long"), "anything"), "unreviewed");
});

test("checkView: a film no judge has seen reports not-judged in every state, even when measured gates pass or the film is accepted", () => {
  const unreviewed = initialRecord("long");
  assert.equal(checkView(null, FILM).judge.status, "not-judged");
  assert.equal(checkView(unreviewed, FILM).judge.status, "not-judged");

  const measuredPass = run([RENDERED, MEASURED_OK]);
  const passView = checkView(measuredPass, FILM);
  assert.equal(passView.state, "pass");
  assert.equal(passView.judge.status, "not-judged");

  const accepted = transition(measuredPass, { type: "approved", mp4Hash: MP4, at: AT });
  const okView = checkView(accepted, FILM);
  assert.equal(okView.state, "ok");
  assert.equal(okView.judge.status, "not-judged");

  const judged = transition(measuredPass, { type: "judged", draw: draw("round-1", true) });
  assert.equal(checkView(judged, FILM).judge.status, "judged");

  // Re-rendering new bytes leaves prior judge draws as history only; the new bytes are not judged.
  const rerendered = run(
    [
      { type: "rendered", filmHash: "film-hash-2", mp4Hash: "mp4-hash-2", at: AT },
      { type: "measured", mp4Hash: "mp4-hash-2", passed: true, gateFailures: [], at: AT },
    ],
    judged,
  );
  assert.equal(checkView(rerendered, "film-hash-2").judge.status, "not-judged");
});

test("machine: hand edits are told apart from tool writes, and an unknown history is never called an edit", () => {
  assert.equal(classifyFilmEdit([], "h1"), "untracked");
  assert.equal(classifyFilmEdit(["h1", "h2"], "h2"), "clean");
  assert.equal(classifyFilmEdit(["h1", "h2"], "h3"), "hand-edited");
  assert.equal(classifyFilmEdit(["h1"], null), "untracked");
  assert.deepEqual(filmDifferences({ title: "a", shots: [{ id: "s1", dur: 1 }, { id: "s2", dur: 2 }] }, { title: "b", shots: [{ id: "s1", dur: 1 }, { id: "s2", dur: 3 }, { id: "s3" }] }), ['field "title"', "shot order", 'shot "s2"', 'shot "s3"']);
  assert.deepEqual(filmDifferences({ title: "a", shots: [] }, { title: "a", shots: [] }), []);
  assert.deepEqual(filmDifferences({ shots: [{ id: "a" }, { id: "b" }] }, { shots: [{ id: "b" }, { id: "a" }] }), ["shot order"]);
});

// Makes a throwaway package folder with the given film text.
function makePackage(slug: string, filmText = JSON.stringify({ id: slug, title: slug })): string {
  const dir = path.join(getVideosDir(), slug);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "film.json"), filmText);
  return dir;
}

test("store: events persist per format, a refused event saves nothing, and a corrupt file reads as empty", () => {
  const dir = makePackage("acc-store");
  try {
    assert.equal(readRecord(dir, "long").state, "unreviewed");
    applyEvents(dir, "long", [RENDERED, MEASURED_OK]);
    assert.equal(readRecord(dir, "long").state, "measured-passed");
    assert.equal(readRecord(dir, "reel").state, "unreviewed", "formats are separate records");
    const before = fs.readFileSync(acceptancePath(dir), "utf8");
    assert.throws(() => applyEvents(dir, "long", [{ type: "judged", draw: draw("round-1", true) }, { type: "approved", mp4Hash: "wrong", at: AT }]), ImpossibleTransitionError);
    assert.equal(fs.readFileSync(acceptancePath(dir), "utf8"), before, "a batch with an impossible event is all-or-nothing");
    fs.writeFileSync(acceptancePath(dir), "{not json");
    assert.deepEqual(readAcceptance(dir), { schema: "aideos.acceptance/1", toolWrites: [], formats: {} });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("store: film.json written by the tools is clean, an edit by hand is flagged, and restoring a tool-written film is clean again", () => {
  const slug = "acc-ledger";
  const dir = makeRunPackage(slug);
  try {
    assert.equal(filmEditState(dir), "untracked", "a package with no ledger is never accused of a hand edit");
    const film = readFilm(slug);
    assert.ok(film);
    writeFilm(slug, { ...film, title: "Ledger" });
    assert.equal(filmEditState(dir), "clean");
    const written = fs.readFileSync(path.join(dir, "film.json"), "utf8");
    fs.writeFileSync(path.join(dir, "film.json"), written.replace('"Ledger"', '"Fixed by hand"'));
    assert.equal(filmEditState(dir), "hand-edited");
    fs.writeFileSync(path.join(dir, "film.json"), written);
    assert.equal(filmEditState(dir), "clean", "a rollback to a film a tool wrote is not a hand edit");
    noteFilmWrite(dir, "x");
    assert.equal(readAcceptance(dir).toolWrites.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(allCheckDir(slug), { recursive: true, force: true });
  }
});

// Stub round dependencies: renders fixed bytes, returns the given measured result.
function stubRound(over: { measuredOk?: boolean } = {}): RoundDeps {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "acceptance-render-"));
  return {
    render: async (slug, format) => {
      const file = path.join(tmp, `${slug}-${format}.mp4`);
      fs.writeFileSync(file, `video-${format}`);
      return file;
    },
    measure: async (req) => {
      fs.mkdirSync(req.outDir, { recursive: true });
      fs.writeFileSync(path.join(req.outDir, "review.json"), "{}");
      const passed = over.measuredOk ?? true;
      return { passed, gateFailures: passed ? [] : ["overlap"], softFailures: [], recommendations: [], criteria: [] } as unknown as ReviewReport;
    },
    durationOf: () => 10,
    still: (_video, _t, out) => {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, "jpg");
      return out;
    },
    onProgress: () => {},
  };
}

// Writes a package and an all-check run config for it.
function makeRunPackage(slug: string): string {
  const dir = makePackage(slug, JSON.stringify({
    id: slug, title: slug, fps: 30, chapters: ["Chapter"],
    canvas: { nodes: [{ id: "a", label: "A", x: 0, y: 0 }, { id: "b", label: "B", x: 200, y: 0 }], edges: [{ from: "a", to: "b" }] },
    shots: [{ id: "a", dur: 10, stage: "none", look: "a", move: "cut" }],
    voiceover: { src: `videos/${slug}/voiceover.wav` },
  }));
  fs.writeFileSync(path.join(dir, "voiceover.wav"), "RIFF");
  const config: AllCheckConfig = { schema: "aideos.all-check.config/1", slug, rounds: 4, agent: "agy", startedAt: AT, studioWasRunning: false };
  fs.mkdirSync(allCheckDir(slug), { recursive: true });
  fs.writeFileSync(path.join(allCheckDir(slug), "config.json"), JSON.stringify(config));
  return dir;
}

test("all-check: a passing round is accepted only after the frame check, even when not judged, and replaying the round withdraws the approval but keeps the measured evidence", async () => {
  const slug = "acc-round";
  const dir = makeRunPackage(slug);
  try {
    const [long] = await runRound({ slug, format: "long" }, stubRound());
    const filmHash = hashFileOrNull(path.join(dir, "film.json"));
    assert.equal(long.judge.status, "not-judged");
    assert.equal(readRecord(dir, "long").state, "measured-passed", "measured passed and not judged, frame check still pending");

    recordFrameCheck({ slug, round: long.round, format: "long", issues: [] });
    const accepted = readRecord(dir, "long");
    assert.equal(accepted.state, "accepted");
    assert.equal(accepted.filmHash, filmHash, "the approval is keyed to the exact film bytes");
    assert.equal(accepted.mp4Hash, hashFileOrNull(long.videoPath));

    // Replaying the round records a new measurement, which asks for a new look: the approval is withdrawn and the measured evidence stays.
    recordRoundAcceptance(slug, long);
    const replayed = readRecord(dir, "long");
    assert.deepEqual({ state: replayed.state, approved: replayed.approved }, { state: "measured-passed", approved: false });
    assert.equal(replayed.measured?.passed, true);
    assert.equal(replayed.mp4Hash, hashFileOrNull(long.videoPath));
    assert.equal(replayed.filmHash, filmHash);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(allCheckDir(slug), { recursive: true, force: true });
  }
});

test("all-check: a frame-check issue after approval revokes it back to measured-passed", async () => {
  const slug = "acc-redraw";
  const dir = makeRunPackage(slug);
  try {
    const [first] = await runRound({ slug, format: "long" }, stubRound());
    recordFrameCheck({ slug, round: first.round, format: "long", issues: [] });
    assert.equal(readRecord(dir, "long").state, "accepted");

    recordFrameCheck({ slug, round: first.round, format: "long", issues: ["12s: text clipped"] });
    assert.equal(readRecord(dir, "long").state, "measured-passed", "approval is withdrawn while the measured evidence stays");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(allCheckDir(slug), { recursive: true, force: true });
  }
});

test("all-check: failed measured gates leave the bytes measured-failed", async () => {
  const slug = "acc-measured";
  const dir = makeRunPackage(slug);
  try {
    const [rec] = await runRound({ slug, format: "long" }, stubRound({ measuredOk: false }));
    assert.equal(readRecord(dir, "long").state, "measured-failed");
    assert.equal(readRecord(dir, "long").measured?.gateFailures[0], "overlap");
    recordFrameCheck({ slug, round: rec.round, format: "long", issues: [] });
    assert.equal(readRecord(dir, "long").state, "measured-failed", "a clean frame check does not approve failed measured gates");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(allCheckDir(slug), { recursive: true, force: true });
  }
});

// Copies the designed fixture package under a new slug, without its look plan.
function designedPackage(slug: string): string {
  const dir = path.join(getVideosDir(), slug);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.cpSync(path.join(getVideosDir(), "speculative-decoding-designed"), dir, { recursive: true });
  fs.rmSync(path.join(dir, "design/look.json"), { force: true });
  fs.rmSync(path.join(dir, "acceptance.json"), { force: true });
  const film = { ...JSON.parse(fs.readFileSync(path.join(dir, "film.json"), "utf8")), id: slug };
  fs.writeFileSync(path.join(dir, "film.json"), JSON.stringify(film));
  const base = { ...JSON.parse(fs.readFileSync(path.join(dir, "design/base-film.json"), "utf8")), id: slug };
  fs.writeFileSync(path.join(dir, "design/base-film.json"), JSON.stringify(base));
  return dir;
}

test("design build: a hand-edited film.json is not silently dropped by a rebuild", () => {
  const slug = "acc-rebuild";
  const dir = designedPackage(slug);
  try {
    // A package with no tool-write history is built as before.
    const first = buildDesign(slug);
    assert.equal(first.state, "passed", JSON.stringify(first.errors));
    assert.equal(filmEditState(dir), "clean", "the build's own write is recorded as a tool write");

    // An unchanged film rebuilds without a word.
    assert.equal(buildDesign(slug).state, "passed");

    // A fix made by hand (as an all-check agent does) is refused, and the message names what would be lost.
    const built = JSON.parse(fs.readFileSync(path.join(dir, "film.json"), "utf8"));
    fs.writeFileSync(path.join(dir, "film.json"), JSON.stringify({ ...built, title: "Approved hand fix" }, null, 2));
    const refused = buildDesign(slug);
    assert.equal(refused.state, "failed");
    assert.match(refused.errors.join(" "), /edited by hand.*would drop: field "title".*restore film\.json from design\/base-film\.json/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "film.json"), "utf8")).title, "Approved hand fix", "a refused build leaves the hand fix on disk");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("design build: in a hand-saved film the way its effects play is not taken for an edit, and it stays", () => {
  const slug = "acc-effect-rules";
  const dir = designedPackage(slug);
  try {
    // The mixer measures the narration, so a film with effects needs a file of it.
    fs.writeFileSync(path.join(dir, "voiceover.wav"), encodeWav(new Float32Array(24_000).map((_, i) => 0.2 * Math.sin(i / 20)), 24_000));
    const base = JSON.parse(fs.readFileSync(path.join(dir, "design/base-film.json"), "utf8"));
    const start = JSON.stringify({ ...base, voiceover: { ...base.voiceover, src: `videos/${slug}/voiceover.wav` } });
    for (const file of ["film.json", "design/base-film.json"]) fs.writeFileSync(path.join(dir, file), start);
    // The design writes the effects, so every build makes them anew by today's rules.
    const design = JSON.parse(fs.readFileSync(path.join(dir, "design/design.json"), "utf8"));
    fs.writeFileSync(path.join(dir, "design/design.json"), JSON.stringify({ ...design, soundtrack: { sfx: [{ item: "typewriter-click", at: "beat-02" }] } }));
    const first = buildDesign(slug);
    assert.equal(first.state, "passed", JSON.stringify([first.errors, first.findings.filter((finding) => finding.severity === "error")]));

    // A film finished before the effect rules changed plays its effects the old way.
    const film = JSON.parse(fs.readFileSync(path.join(dir, "film.json"), "utf8"));
    Object.assign(film.soundtrack.mix, { effectCutsFrom: "request", effectStart: "file" });
    fs.writeFileSync(path.join(dir, "film.json"), JSON.stringify(film));
    assert.equal(filmEditState(dir), "hand-edited");
    const again = buildDesign(slug);
    assert.equal(again.state, "passed", JSON.stringify(again.errors));
    assert.equal(readFilm(slug)!.soundtrack!.mix.effectStart, "file", "the finished film keeps its sound");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Found while the test above was written: such a film stopped the rebuild.
test("design build: a film whose soundtrack names no mix is rebuilt, and the usual mix is not taken for a clash", () => {
  const slug = "acc-no-mix";
  const dir = designedPackage(slug);
  try {
    fs.writeFileSync(path.join(dir, "voiceover.wav"), encodeWav(new Float32Array(24_000).map((_, i) => 0.2 * Math.sin(i / 20)), 24_000));
    for (const file of ["film.json", "design/base-film.json"]) {
      const film = JSON.parse(fs.readFileSync(path.join(dir, "design/base-film.json"), "utf8"));
      fs.writeFileSync(path.join(dir, file), JSON.stringify({ ...film, voiceover: { ...film.voiceover, src: `videos/${slug}/voiceover.wav` }, soundtrack: { sections: [], sfx: [{ item: "typewriter-click", timeSec: 1, gainDb: 0 }] } }));
    }
    const status = buildDesign(slug);
    assert.equal(status.state, "passed", JSON.stringify(status.errors));
    assert.equal(readFilm(slug)!.soundtrack!.mix.duckDb, -18);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("design build: an edit the rebuild would reproduce anyway is not a loss and does not block it", () => {
  const slug = "acc-same";
  const dir = designedPackage(slug);
  try {
    assert.equal(buildDesign(slug).state, "passed");
    // Same content, different whitespace: the hash changed, nothing would be dropped.
    const text = fs.readFileSync(path.join(dir, "film.json"), "utf8");
    fs.writeFileSync(path.join(dir, "film.json"), JSON.stringify(JSON.parse(text), null, 4));
    assert.equal(filmEditState(dir), "hand-edited");
    const again = buildDesign(slug);
    assert.equal(again.state, "passed", JSON.stringify(again.errors));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
