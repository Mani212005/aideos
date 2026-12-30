/**
 * File Description: Tests for Studio Test Swim: false-green guards, skipped-not-done summaries, untouched acceptance.json with restart persistence, filmMark staleness across drawings, strict agent observation parsing, read-only swim MCP tools plus filmMark mutation detection, format-specific duration, sleep wording, export pre-emption, and HTTP route guards.
 * Inputs and outputs: temporary directories and injected runner deps -> assertions covering every Test Swim contract and security boundary.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { FormatRoundRecord } from "../allCheck/types";
import { handleMcpRequest } from "../agentRun/mcpRoute";
import { agentRunner } from "../agentRun/runner";
import { applyEvents, readRecord } from "../filmAcceptance/store";
import type { ReviewReport } from "../review/types";
import { handleTestSwimRoute } from "../server/routes/testSwim";
import { guardStudioApiRequest } from "../studioApiGuard";
import { filmMark, type CheckOutcome } from "./studioCheck";
import { defaultFilmInfo, TestSwimRunner, type SavedTestSwimRecord, type TestSwimDeps } from "./testSwimRunner";
import {
  appendFallbackAgentOutput,
  detectSleepGap,
  estimateRemainingSec,
  initialSteps,
  nextTimingRecord,
  parseAgentObservation,
  sanitizeAgentText,
  summarizeMeasuredReport,
} from "./testSwimSanitize";
import { describeTestSwim, formatAboutTime } from "./testSwimVerdict";
import type { TestSwimSnapshot } from "./testSwimTypes";

function makeTempPkg(prefix = "aideos-swim-test-"): { root: string; pkgDir: string; filmFile: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const pkgDir = path.join(root, "demo-film");
  fs.mkdirSync(path.join(pkgDir, "all-check", "studio", "long", "evidence"), { recursive: true });
  const filmFile = path.join(pkgDir, "film.json");
  fs.writeFileSync(filmFile, JSON.stringify({ id: "demo-film", fps: 30, shots: [{ id: "s1", dur: 20 }] }));
  fs.writeFileSync(path.join(pkgDir, "all-check", "studio", "long", "stills.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  return { root, pkgDir, filmFile };
}

function makePassReport(sampleCount = 12): ReviewReport {
  return {
    schema: "aideos.review/1",
    subject: "demo-film",
    createdAt: "2026-12-30T10:00:00Z",
    video: { path: "long.mp4", durationSec: 20, width: 1920, height: 1080, fps: 30, hasAudio: true, audioDurationSec: 20 },
    sources: { film: "film.json", words: null, narrationTextOnly: false },
    passed: true,
    gateFailures: [],
    softFailures: [],
    meanScore: 4,
    recommendations: [],
    outDir: null,
    criteria: [
      { id: 1, key: "persistent-stage", name: "Stage", gate: true, status: "pass", score: 4, summary: "ok", metrics: {}, threshold: {}, evidence: [] },
      { id: 2, key: "camera", name: "Camera", gate: true, status: "pass", score: 4, summary: "ok", metrics: {}, threshold: {}, evidence: [] },
      { id: 3, key: "captions", name: "Captions", gate: true, status: "pass", score: 4, summary: "ok", metrics: { samples: sampleCount }, threshold: {}, evidence: [] },
      { id: 4, key: "readability", name: "Readability", gate: true, status: "pass", score: 4, summary: "ok", metrics: { samples: sampleCount }, threshold: {}, evidence: [] },
      { id: 5, key: "overlap", name: "Overlap", gate: true, status: "pass", score: 4, summary: "ok", metrics: {}, threshold: {}, evidence: [] },
      { id: 6, key: "audio-sync", name: "Audio sync", gate: true, status: "pass", score: 4, summary: "ok", metrics: {}, threshold: {}, evidence: [] },
    ],
  };
}

function makeRoundRecord(overrides?: Partial<FormatRoundRecord>): FormatRoundRecord {
  return {
    schema: "aideos.all-check.round/1",
    format: "long",
    round: 1,
    createdAt: "2026-12-30T10:00:00Z",
    filmHash: "hash-a",
    videoPath: "long.mp4",
    judge: { status: "not-judged", advisory: true },
    measured: { passed: true, gateFailures: [], softFailures: [], recommendations: [], reportPath: null },
    exportGate: { finished: true, problems: [] },
    frameCheck: { status: "clean", issues: [], stillsDir: ".", stills: [] },
    passed: true,
    failing: [],
    ...overrides,
  };
}

async function waitForPhase(
  runner: TestSwimRunner,
  filmId: string,
  format: "long" | "reel",
  phases: ReadonlyArray<TestSwimSnapshot["phase"]>,
): Promise<TestSwimSnapshot> {
  const cur = runner.getSnapshot(filmId, format);
  if (phases.includes(cur.phase)) return cur;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsub();
      reject(new Error(`Timed out waiting for phase ${phases.join("/")}, got ${runner.getSnapshot(filmId, format).phase}`));
    }, 3000);
    const unsub = runner.subscribe(filmId, format, (snap) => {
      if (phases.includes(snap.phase)) {
        clearTimeout(timer);
        unsub();
        resolve(snap);
      }
    });
  });
}

function createDiskBackedSwimStore(pkgDir: string): Pick<TestSwimDeps, "readSavedSwim" | "writeSavedSwim"> {
  const fileFor = (format: "long" | "reel") => path.join(pkgDir, "all-check", "studio", format, "test-swim.json");
  return {
    readSavedSwim: (_filmId, format) => {
      const file = fileFor(format);
      if (!fs.existsSync(file)) return null;
      return JSON.parse(fs.readFileSync(file, "utf8")) as SavedTestSwimRecord;
    },
    writeSavedSwim: (_filmId, format, record) => {
      const file = fileFor(format);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(record, null, 2));
    },
  };
}

test("sanitizeAgentText strips HTML, redacts dynamically built keys, and hides local home paths", () => {
  const fakeOpenAi = ["sk", "proj", "abc1234567890def"].join("-");
  const fakeGh = ["ghp", "1234567890abcdef1234"].join("_");
  const fakeGoogle = ["AIza", "SyA1234567890123456789012345"].join("");
  const fakeJwt = ["eyJ", "hbGciOiJIUzI1NiJ9", ".", "eyJzdWIiOiIxIn0", ".", "sig1234567890"].join("");
  const raw = `<script>alert(1)</script>At 0:18 \u2014 key=${fakeOpenAi} token ${fakeGh} ${fakeGoogle} ${fakeJwt} in /Users/someone/secret/file.txt\x07`;
  const clean = sanitizeAgentText(raw);
  assert.doesNotMatch(clean, /<script>/);
  assert.doesNotMatch(clean, /sk-proj/);
  assert.doesNotMatch(clean, /ghp_/);
  assert.doesNotMatch(clean, /AIza/);
  assert.doesNotMatch(clean, /eyJhbG/);
  assert.doesNotMatch(clean, /\/Users\/someone/);
  assert.doesNotMatch(clean, /\u2014/);
  assert.match(clean, /\[redacted\]/);
  assert.match(clean, /~\/secret\/file\.txt/);
});

test("false green guards: measured.error, missing report, and faults-only findings never end passed", async () => {
  const { root, pkgDir } = makeTempPkg();
  try {
    const baseDeps = (outcome: CheckOutcome): TestSwimDeps => ({
      now: () => Date.parse("2026-12-30T10:00:00Z"),
      timingFile: () => path.join(root, "timing.json"),
      filmInfo: () => ({ pkgDir, filmMark: "mark-1", durationSec: 20 }),
      ...createDiskBackedSwimStore(pkgDir),
      readyReviewer: async () => null,
      runStillsAgent: async () => { throw new Error("unexpected"); },
      stillExists: () => true,
      checkFilm: async (order): Promise<CheckOutcome> => { order.onStart(); return outcome; },
    });

    // Case 1: measured.error set -> failed, never passed.
    const r1 = new TestSwimRunner(baseDeps({
      faults: [],
      sheet: { file: path.join(pkgDir, "all-check", "studio", "long", "stills.jpg"), seconds: [5] },
      details: {
        record: makeRoundRecord({ measured: { passed: null, gateFailures: [], softFailures: [], recommendations: [], reportPath: null, error: "OCR tool crashed" } }),
        durationSec: 20,
        mp4Hash: "mp4-1",
        report: makePassReport(),
        evidenceFiles: {},
      },
    }));
    r1.start("demo-film", "long");
    const snap1 = await waitForPhase(r1, "demo-film", "long", ["failed", "passed", "problems"]);
    assert.equal(snap1.phase, "failed");
    assert.match(snap1.error ?? "", /OCR tool crashed/);

    // Case 2: report missing (null) -> failed, never passed.
    const r2 = new TestSwimRunner(baseDeps({
      faults: [],
      sheet: { file: path.join(pkgDir, "all-check", "studio", "long", "stills.jpg"), seconds: [5] },
      details: {
        record: makeRoundRecord(),
        durationSec: 20,
        mp4Hash: "mp4-2",
        report: null,
        evidenceFiles: {},
      },
    }));
    r2.start("demo-film", "long");
    const snap2 = await waitForPhase(r2, "demo-film", "long", ["failed", "passed", "problems"]);
    assert.equal(snap2.phase, "failed");
    assert.match(snap2.error ?? "", /did not finish/i);

    // Case 3: fault present ONLY in outcome.faults while report and exportGate look clean -> problems, never passed.
    const r3 = new TestSwimRunner(baseDeps({
      faults: ["Unmatched soundtrack fault at 0:11"],
      sheet: { file: path.join(pkgDir, "all-check", "studio", "long", "stills.jpg"), seconds: [5] },
      details: {
        record: makeRoundRecord(),
        durationSec: 20,
        mp4Hash: "mp4-3",
        report: makePassReport(),
        evidenceFiles: {},
      },
    }));
    r3.start("demo-film", "long");
    const snap3 = await waitForPhase(r3, "demo-film", "long", ["failed", "passed", "problems"]);
    assert.equal(snap3.phase, "problems");
    assert.equal(snap3.problems.length, 1);
    assert.match(snap3.problems[0].detail, /Unmatched soundtrack fault/);
    assert.equal(snap3.problems[0].momentSec, 11);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("skipped criteria stay skipped (never done or readable) and sample counts name frames, not captions", () => {
  const skippedReport = makePassReport(0);
  skippedReport.criteria = skippedReport.criteria.map((c) =>
    c.key === "captions" || c.key === "readability" || c.key === "overlap"
      ? { ...c, status: "skipped", score: null, summary: "OCR did not run on this Mac" }
      : c,
  );
  const skippedSummary = summarizeMeasuredReport(skippedReport, true);
  assert.equal(skippedSummary.captions?.state, "skipped");
  assert.doesNotMatch(skippedSummary.captions?.detail ?? "", /readable/i);
  assert.equal(skippedSummary.overlaps?.state, "skipped");

  const passedSummary = summarizeMeasuredReport(makePassReport(18), true);
  assert.equal(passedSummary.captions?.state, "done");
  assert.match(passedSummary.captions?.detail ?? "", /18 frames checked/);
  assert.doesNotMatch(passedSummary.captions?.detail ?? "", /18 captions/i);
});

test("acceptance.json stays byte-for-byte untouched after passed and failed swims, and problems survive restart", async () => {
  const { root, pkgDir } = makeTempPkg();
  try {
    // Seed an accepted export in acceptance.json and capture its exact bytes.
    applyEvents(pkgDir, "long", [
      { type: "rendered", filmHash: "exported-film-hash", mp4Hash: "exported-mp4-hash", at: "2026-12-30T09:00:00Z" },
      { type: "measured", mp4Hash: "exported-mp4-hash", passed: true, gateFailures: [], at: "2026-12-30T09:01:00Z" },
      { type: "approved", mp4Hash: "exported-mp4-hash", at: "2026-12-30T09:02:00Z" },
    ]);
    const acceptanceFile = path.join(pkgDir, "acceptance.json");
    const bytesBefore = fs.readFileSync(acceptanceFile);
    assert.equal(readRecord(pkgDir, "long").state, "accepted");

    let currentMark = "mark-v1";
    let mode: "pass" | "fail" = "pass";
    const makeDeps = (): TestSwimDeps => ({
      now: () => Date.parse("2026-12-30T10:00:00Z"),
      timingFile: () => path.join(root, "timing.json"),
      filmInfo: () => ({ pkgDir, filmMark: currentMark, durationSec: 20 }),
      ...createDiskBackedSwimStore(pkgDir),
      readyReviewer: async () => null,
      runStillsAgent: async () => { throw new Error("unexpected"); },
      stillExists: () => true,
      checkFilm: async (order): Promise<CheckOutcome> => {
        order.onStart();
        if (mode === "pass") {
          return {
            faults: [],
            sheet: { file: path.join(pkgDir, "all-check", "studio", "long", "stills.jpg"), seconds: [4, 12] },
            details: { record: makeRoundRecord(), durationSec: 20, mp4Hash: "draft-mp4-pass", report: makePassReport(), evidenceFiles: {} },
          };
        }
        const failReport = makePassReport();
        failReport.passed = false;
        failReport.gateFailures = ["overlap"];
        failReport.criteria = failReport.criteria.map((c) =>
          c.key === "overlap"
            ? { ...c, status: "fail", score: 1, summary: "Caption touches label", evidence: [{ t: 14.5, note: "Overlap at 0:14" }] }
            : c,
        );
        return {
          faults: ["overlap: Caption touches label"],
          sheet: { file: path.join(pkgDir, "all-check", "studio", "long", "stills.jpg"), seconds: [4, 12] },
          details: {
            record: makeRoundRecord({ measured: { passed: false, gateFailures: ["overlap"], softFailures: [], recommendations: [], reportPath: null } }),
            durationSec: 20,
            mp4Hash: "draft-mp4-fail",
            report: failReport,
            evidenceFiles: {},
          },
        };
      },
    });

    // 1. Run a passed swim -> acceptance.json byte-for-byte identical.
    const runner1 = new TestSwimRunner(makeDeps());
    runner1.start("demo-film", "long");
    const passedSnap = await waitForPhase(runner1, "demo-film", "long", ["passed"]);
    assert.equal(passedSnap.phase, "passed");
    assert.deepEqual(fs.readFileSync(acceptanceFile), bytesBefore, "passed swim must not modify acceptance.json");
    assert.equal(fs.existsSync(path.join(pkgDir, "owner-verdict.json")), false);

    // 2. Run a failed swim -> acceptance.json STILL byte-for-byte identical!
    mode = "fail";
    runner1.start("demo-film", "long");
    const failedSnap = await waitForPhase(runner1, "demo-film", "long", ["problems"]);
    assert.equal(failedSnap.phase, "problems");
    assert.equal(failedSnap.problems.length, 1);
    assert.deepEqual(fs.readFileSync(acceptanceFile), bytesBefore, "failed swim must not modify acceptance.json");
    assert.equal(readRecord(pkgDir, "long").state, "accepted");

    // 3. Simulate Studio restart with a fresh runner -> exact same problems restored, NOT an empty list.
    const restarted = new TestSwimRunner(makeDeps());
    const restoredSnap = restarted.getSnapshot("demo-film", "long");
    assert.equal(restoredSnap.phase, "problems");
    assert.equal(restoredSnap.problems.length, 1);
    assert.equal(restoredSnap.problems[0].criterion, "overlap");
    assert.equal(restoredSnap.problems[0].momentSec, 14.5);

    // 4. Changing filmMark turns the restored snapshot stale.
    currentMark = "mark-v2-drawing-edited";
    assert.equal(restarted.getSnapshot("demo-film", "long").phase, "stale");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("filmMark detects drawing changes even when film.json is untouched, and defaultFilmInfo uses format duration", () => {
  const prevVideosDir = process.env.AIDEOS_VIDEOS_DIR;
  const videosRoot = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-swim-mark-"));
  try {
    process.env.AIDEOS_VIDEOS_DIR = videosRoot;
    const slug = "mark-demo";
    const pkgDir = path.join(videosRoot, slug);
    fs.mkdirSync(path.join(pkgDir, "visuals"), { recursive: true });
    fs.mkdirSync(path.join(pkgDir, "reel"), { recursive: true });
    const baseFilm = {
      schemaVersion: "1.0.0",
      id: slug,
      title: "Mark Demo",
      fps: 30,
      accent: "#10B981",
      chapters: ["Part 1"],
      canvas: {
        nodes: [
          { id: "n1", label: "One", x: -200, y: 0, w: 200, h: 80 },
          { id: "n2", label: "Two", x: 200, y: 0, w: 200, h: 80 },
        ],
        edges: [{ from: "n1", to: "n2" }],
      },
      shots: [
        { id: "s1", dur: 40, look: "n1", move: "cut", stage: "anchor", drift: false, zoom: 1, blocks: [{ c: "TextReveal", text: "One", size: "headline" }] },
        { id: "s2", dur: 40, look: "n2", move: "pan", stage: "anchor", drift: false, zoom: 1, blocks: [{ c: "TextReveal", text: "Two", size: "headline" }] },
      ],
    };
    const shortFilm = {
      ...baseFilm,
      voiceover: { src: `videos/${slug}/reel/voiceover.wav`, volume: 1 },
      shots: [{ id: "s1", dur: 20, look: "n1", move: "cut", stage: "anchor", drift: false, zoom: 1, blocks: [{ c: "TextReveal", text: "Short", size: "headline" }] }],
    };
    fs.writeFileSync(path.join(pkgDir, "film.json"), JSON.stringify(baseFilm));
    fs.writeFileSync(path.join(pkgDir, "reel", "film.json"), JSON.stringify(shortFilm));
    fs.writeFileSync(path.join(pkgDir, "reel", "voiceover.wav"), Buffer.alloc(44));
    const svgPath = path.join(pkgDir, "visuals", "lamp.svg");
    fs.writeFileSync(svgPath, "<svg><circle r='10'/></svg>");

    const mark1 = filmMark(slug, "long");
    fs.writeFileSync(svgPath, "<svg><circle r='24'/></svg>");
    const mark2 = filmMark(slug, "long");
    assert.notEqual(mark1, mark2, "changing a drawing must change filmMark even when film.json did not change");

    const longInfo = defaultFilmInfo(slug, "long");
    const reelInfo = defaultFilmInfo(slug, "reel");
    assert.ok(longInfo && reelInfo);
    assert.ok(longInfo.durationSec >= 80, `expected long duration >= 80s, got ${longInfo.durationSec}`);
    assert.ok(reelInfo.durationSec <= 30, `expected reel duration <= 30s (not long 80s), got ${reelInfo.durationSec}`);
  } finally {
    if (prevVideosDir === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = prevVideosDir;
    fs.rmSync(videosRoot, { recursive: true, force: true });
  }
});

test("parseAgentObservation trusts ONLY OK / PROBLEM / NOTE prefixes and never guesses from words", () => {
  for (const benign of ["no visual issues", "the dark sky looks good", "nothing is missing"]) {
    const note = parseAgentObservation(benign, "n-1");
    assert.ok(note);
    assert.equal(note.kind, "note", `"${benign}" must be a plain note, never a problem`);
  }
  const ok = parseAgentObservation("OK 0:08 Clean frame and steady subject", "n-2");
  assert.equal(ok?.kind, "ok");
  assert.equal(ok?.momentSec, 8);

  const problem = parseAgentObservation("PROBLEM 0:18 The lighthouse lamp looks unlit against the story", "n-3");
  assert.equal(problem?.kind, "flag");
  assert.equal(problem?.momentSec, 18);
  assert.equal(problem?.text, "The lighthouse lamp looks unlit against the story");
});

test("swim MCP endpoint exposes ONLY read-only tools while reviewing and runner rejects agent file edits", async () => {
  const { root, pkgDir } = makeTempPkg();
  try {
    // 1. Verify ?swim=<filmId> returns 403 when inactive and ONLY 4 read-only tools when active.
    let activeFlag = false;
    const mcpRunner = agentRunner();
    const server = http.createServer((req, res) => {
      void handleMcpRequest(req, res, mcpRunner, undefined, (id) => activeFlag && id === "demo-film");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    const postMcp = async (urlPath: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> => {
      const response = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify(body),
      });
      const raw = await response.text();
      const dataLine = raw.split("\n").find((l) => l.startsWith("data: "));
      const json = JSON.parse(dataLine ? dataLine.slice(6) : raw || "{}") as Record<string, unknown>;
      return { status: response.status, json };
    };
    try {
      activeFlag = false;
      const inactive = await postMcp("/api/mcp?swim=demo-film", { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
      assert.equal(inactive.status, 403);

      activeFlag = true;
      const activeList = await postMcp("/api/mcp?swim=demo-film", { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
      assert.equal(activeList.status, 200);
      const tools = ((activeList.json.result as { tools?: Array<{ name: string }> })?.tools ?? []).map((t) => t.name).sort();
      assert.deepEqual(tools, ["aideos_edit_context", "aideos_find_in_file", "aideos_look_at_film", "aideos_read_file"]);

      const otherFilmCall = await postMcp("/api/mcp?swim=demo-film", {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "aideos_read_file", arguments: { filmId: "other-film", path: "film.json" } },
      });
      const callResult = otherFilmCall.json.result as { isError?: boolean; content?: Array<{ text?: string }> };
      assert.equal(callResult?.isError, true);
      assert.match(callResult?.content?.[0]?.text ?? "", /may not read "other-film"/);
    } finally {
      server.close();
    }

    // 2. Owner edits while drawing -> ends stale (never passed), stores the drawn mark, and keeps measured results.
    let drawMark = "mark-drawn";
    let drawHash = "hash-drawn";
    const drawEditRunner = new TestSwimRunner({
      now: () => Date.parse("2026-12-30T10:00:00Z"),
      timingFile: () => path.join(root, "timing.json"),
      filmInfo: () => ({ pkgDir, filmMark: drawMark, filmHash: drawHash, durationSec: 20 }),
      ...createDiskBackedSwimStore(pkgDir),
      readyReviewer: async () => null,
      runStillsAgent: async () => { throw new Error("unexpected"); },
      stillExists: () => true,
      checkFilm: async (order): Promise<CheckOutcome> => {
        order.onStart();
        // Owner clicks "Keep editing" and saves a new version while the renderer draws the old one.
        drawMark = "mark-edited-mid-draw";
        drawHash = "hash-edited-mid-draw";
        return {
          faults: [],
          sheet: { file: path.join(pkgDir, "all-check", "studio", "long", "stills.jpg"), seconds: [5] },
          details: { record: makeRoundRecord({ filmHash: "hash-drawn" }), durationSec: 20, mp4Hash: "mp4-1", report: makePassReport(), evidenceFiles: {} },
        };
      },
    });
    drawEditRunner.start("demo-film", "long");
    const drawEditSnap = await waitForPhase(drawEditRunner, "demo-film", "long", ["stale", "passed", "failed"]);
    assert.equal(drawEditSnap.phase, "stale", "editing while drawing must end stale, never passed");
    assert.equal(drawEditSnap.filmMark, "mark-drawn", "stored mark must be the film that was actually drawn");
    assert.ok(drawEditSnap.steps.some((s) => s.key === "captions" && s.state === "done"), "measured results are kept");
    assert.match(drawEditSnap.error ?? "", /changed while the check was running/i);

    // 3. Owner edits while the agent looks -> ends stale with neutral sentence, keeping measured results AND agent notes.
    let agentMark = "mark-before-agent";
    let sawActive = false;
    const agentEditRunner = new TestSwimRunner({
      now: () => Date.parse("2026-12-30T10:00:00Z"),
      timingFile: () => path.join(root, "timing.json"),
      filmInfo: () => ({ pkgDir, filmMark: agentMark, filmHash: "hash-a", durationSec: 20 }),
      ...createDiskBackedSwimStore(pkgDir),
      readyReviewer: async () => ({ seat: { agent: "claude" }, name: "Claude", model: "Sonnet" }),
      runStillsAgent: async () => {
        sawActive = agentEditRunner.isAgentReviewing("demo-film");
        agentMark = "mark-edited-during-agent";
        return {
          status: "done",
          name: "Claude",
          model: "Sonnet",
          note: null,
          messages: [{ id: "a1", momentSec: 5, text: "Clean frame", kind: "ok" }],
          problems: [],
        };
      },
      stillExists: () => true,
      checkFilm: async (order): Promise<CheckOutcome> => {
        order.onStart();
        return {
          faults: [],
          sheet: { file: path.join(pkgDir, "all-check", "studio", "long", "stills.jpg"), seconds: [5] },
          details: { record: makeRoundRecord({ filmHash: "hash-a" }), durationSec: 20, mp4Hash: "mp4-1", report: makePassReport(), evidenceFiles: {} },
        };
      },
    });
    agentEditRunner.start("demo-film", "long");
    const agentEditSnap = await waitForPhase(agentEditRunner, "demo-film", "long", ["stale", "failed", "passed"]);
    assert.equal(sawActive, true, "isAgentReviewing must be true while runStillsAgent executes");
    assert.equal(agentEditRunner.isAgentReviewing("demo-film"), false, "isAgentReviewing must clear afterwards");
    assert.equal(agentEditSnap.phase, "stale", "editing while agent looks must end stale, not failed or passed");
    assert.equal(agentEditSnap.filmMark, "mark-before-agent");
    assert.equal(agentEditSnap.agent.messages.length, 1, "agent notes are kept");
    assert.match(agentEditSnap.error ?? "", /changed while the check was running/i);
    assert.doesNotMatch(agentEditSnap.error ?? "", /review agent changed/i);

    // 4. Film waits behind an export and changes BEFORE onStart -> fresh check of the new film ends passed, NOT stale.
    let waitMark = "mark-before-export";
    let waitHash = "hash-before-export";
    const waitEditRunner = new TestSwimRunner({
      now: () => Date.parse("2026-12-30T10:00:00Z"),
      timingFile: () => path.join(root, "timing.json"),
      filmInfo: () => ({ pkgDir, filmMark: waitMark, filmHash: waitHash, durationSec: 20 }),
      ...createDiskBackedSwimStore(pkgDir),
      readyReviewer: async () => null,
      runStillsAgent: async () => { throw new Error("unexpected"); },
      stillExists: () => true,
      checkFilm: async (order): Promise<CheckOutcome> => {
        order.onWait("Waiting until the export is ready");
        // Owner edits the film while waiting behind the export, before drawing starts.
        waitMark = "mark-after-wait-edit";
        waitHash = "hash-after-wait-edit";
        order.onStart();
        return {
          faults: [],
          sheet: { file: path.join(pkgDir, "all-check", "studio", "long", "stills.jpg"), seconds: [5] },
          details: { record: makeRoundRecord({ filmHash: "hash-after-wait-edit" }), durationSec: 20, mp4Hash: "mp4-2", report: makePassReport(), evidenceFiles: {} },
        };
      },
    });
    waitEditRunner.start("demo-film", "long");
    const waitEditSnap = await waitForPhase(waitEditRunner, "demo-film", "long", ["passed", "stale", "failed"]);
    assert.equal(waitEditSnap.phase, "passed", "a film edited while waiting before onStart is fresh, not stale");
    assert.equal(waitEditSnap.filmMark, "mark-after-wait-edit");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("export pre-emption, busy lock, clean stop, sleep wording, ETA calibration, and HTTP route guards", async () => {
  const { root, pkgDir } = makeTempPkg();
  try {
    let releaseCheck: () => void = () => {};
    let aborted = false;
    let fakeNow = Date.parse("2026-12-30T10:00:00Z");

    const runner: TestSwimRunner = new TestSwimRunner({
      now: () => fakeNow,
      timingFile: () => path.join(root, "timing.json"),
      filmInfo: () => ({ pkgDir, filmMark: "mark-wait", durationSec: 60 }),
      ...createDiskBackedSwimStore(pkgDir),
      readyReviewer: async () => null,
      runStillsAgent: async () => { throw new Error("unexpected"); },
      stillExists: () => false,
      checkFilm: async (order): Promise<CheckOutcome> => {
        order.onWait("Waiting until the export is ready");
        await new Promise<void>((resolve) => {
          releaseCheck = resolve;
          order.signal.addEventListener("abort", () => { aborted = true; resolve(); }, { once: true });
        });
        return { refused: "The check was stopped." };
      },
    });

    const first = runner.start("demo-film", "long");
    assert.equal(first.busy, false);
    const waiting = await waitForPhase(runner, "demo-film", "long", ["waiting"]);
    assert.equal(waiting.waitReason, "Waiting until the export is ready");
    assert.equal(runner.start("other-film", "long").busy, true);

    runner.stop("demo-film", "long");
    releaseCheck();
    const stopped = await waitForPhase(runner, "demo-film", "long", ["stopped"]);
    assert.equal(stopped.phase, "stopped");
    assert.equal(aborted, true);

    // Sleep wording says "Stopped because your Mac slept", never "Paused".
    const sleepRunner = new TestSwimRunner({
      now: () => fakeNow,
      timingFile: () => path.join(root, "timing.json"),
      filmInfo: () => ({ pkgDir, filmMark: "mark-sleep", durationSec: 60 }),
      ...createDiskBackedSwimStore(pkgDir),
      readyReviewer: async () => null,
      runStillsAgent: async () => { throw new Error("unexpected"); },
      stillExists: () => false,
      checkFilm: async (order): Promise<CheckOutcome> => {
        order.onStart();
        await new Promise<void>((resolve) => {
          order.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { refused: "stopped" };
      },
    });
    sleepRunner.start("demo-film", "long");
    fakeNow += 30_000;
    const slept = await waitForPhase(sleepRunner, "demo-film", "long", ["slept"]);
    assert.match(slept.error ?? "", /Stopped because your Mac slept/i);
    assert.doesNotMatch(slept.error ?? "", /Paused/i);

    // ETA calibration & sleep gap detector.
    assert.equal(detectSleepGap(1000, 12_000), false);
    assert.equal(detectSleepGap(1000, 20_000), true);
    const t1 = nextTimingRecord(null, 60, 45, "2026-12-30T10:00:00Z");
    assert.equal(t1.samples, 1);
    assert.equal(t1.secPerFilmSec, 0.75);
    const est = estimateRemainingSec({ durationSec: 60, percent: 50, elapsedSec: 25, timing: t1 });
    assert.equal(est.approximate, false);
    assert.ok((est.seconds ?? 0) >= 20 && (est.seconds ?? 0) <= 30);

    // HTTP guard refuses foreign POST, and still route refuses path traversal.
    const foreignReq = {
      method: "POST",
      headers: { host: "127.0.0.1:3001", origin: "https://evil.example" },
      socket: { remoteAddress: "127.0.0.1" },
    } as unknown as IncomingMessage;
    const guard = guardStudioApiRequest(foreignReq, "/api/test-swim/demo-film");
    assert.equal(guard.allow, false);
    if (!guard.allow) assert.equal(guard.status, 403);

    let status = 200;
    let body = "";
    const fakeRes = {
      set statusCode(code: number) { status = code; },
      get statusCode() { return status; },
      setHeader() {},
      end(chunk?: string) { if (chunk) body += chunk; },
    } as unknown as ServerResponse;
    const stillReq = {
      method: "GET",
      url: "/api/test-swim/demo-film/still?format=long&file=../../etc/passwd",
    } as IncomingMessage;
    assert.equal(handleTestSwimRoute(stillReq, fakeRes, "/api/test-swim/demo-film/still"), true);
    assert.equal(status, 400);
    assert.match(body, /Invalid still/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function makeVerdictSnapshot(overrides: Partial<TestSwimSnapshot> = {}): TestSwimSnapshot {
  const doneSteps = initialSteps().map((s) => ({ ...s, state: "done" as const }));
  return {
    filmId: "demo-film",
    format: "long",
    phase: "passed",
    activeStep: null,
    activeDetail: null,
    percent: 100,
    momentSec: null,
    durationSec: 60,
    estimate: { seconds: 0, approximate: false },
    waitReason: null,
    filmMark: "mark-1",
    steps: doneSteps,
    problems: [],
    stillsSheetUrl: "/api/test-swim/demo-film/still?format=long&file=stills.jpg",
    agent: {
      status: "done",
      name: "Claude",
      model: "Opus",
      note: "Looked at 24 stills.",
      messages: [{ id: "a1", momentSec: 12, text: "Picture matches story.", kind: "ok" }],
    },
    error: null,
    startedAt: "2026-12-30T10:00:00Z",
    finishedAt: "2026-12-30T10:00:40Z",
    updatedAt: "2026-12-30T10:00:40Z",
    ...overrides,
  };
}

test("describeTestSwim and formatAboutTime: single honest verdict for all 8 states and no invented time", () => {
  // Never invent a time when estimate is null.
  assert.equal(formatAboutTime(null), null);
  assert.equal(formatAboutTime(null, " left"), null);
  assert.equal(formatAboutTime(42), "about 42 seconds");
  assert.equal(formatAboutTime(90, " left"), "about 1 min 30 sec left");

  // Running without estimate says "Working out the time" and "Swimming".
  const runningUnknown = describeTestSwim(
    makeVerdictSnapshot({ phase: "running", estimate: { seconds: null, approximate: true } }),
  );
  assert.equal(runningUnknown.headerLabel, "Swimming");
  assert.equal(runningUnknown.heading, "Working out the time");

  // Agent looking shows "Looking at the pictures" in both header and overlay with no countdown.
  const agentLooking = describeTestSwim(
    makeVerdictSnapshot({ phase: "agent", estimate: { seconds: 1, approximate: false } }),
  );
  assert.equal(agentLooking.headerLabel, "Looking at the pictures");
  assert.equal(agentLooking.heading, "Looking at the pictures");
  assert.equal(agentLooking.headerTone, "active");

  // Failed swim never silently reverts to plain "Test swim".
  const failedSwim = describeTestSwim(
    makeVerdictSnapshot({ phase: "failed", error: "Delivery refused" }),
  );
  assert.equal(failedSwim.headerLabel, "Check failed");
  assert.equal(failedSwim.headerTone, "danger");

  // Fresh Mac with no saved timing never invents a first guess; uses pure measured pace once >= 12% and >= 4s.
  assert.equal(estimateRemainingSec({ durationSec: 25, percent: 0, elapsedSec: 0, timing: null }).seconds, null);
  assert.equal(estimateRemainingSec({ durationSec: 25, percent: 5, elapsedSec: 2, timing: null }).seconds, null);
  assert.equal(estimateRemainingSec({ durationSec: 25, percent: 25, elapsedSec: 10, timing: null }).seconds, 30);

  // 1. Clean: every measured step and stills agent passed cleanly.
  const clean = describeTestSwim(makeVerdictSnapshot());
  assert.equal(clean.fullyClean, true);
  assert.equal(clean.headerLabel, "All clear");
  assert.equal(clean.headerTone, "ok");
  assert.equal(clean.heading, "Ready to go out");
  assert.equal(clean.exportHeading, "Ready to go out");

  // 2. Skipped measured check: never All clear / Ready to go out.
  const skippedSteps = initialSteps().map((s) =>
    s.key === "captions" ? { ...s, state: "skipped" as const, detail: "No OCR on this Mac" } : { ...s, state: "done" as const },
  );
  const skipped = describeTestSwim(makeVerdictSnapshot({ steps: skippedSteps }));
  assert.equal(skipped.fullyClean, false);
  assert.equal(skipped.headerLabel, "Passed \u00b7 skipped");
  assert.equal(skipped.headerTone, "warn");
  assert.equal(skipped.skippedMeasured.length, 1);
  assert.notEqual(skipped.heading, "Ready to go out");

  // 3. Failed step even if phase came back passed: never green All clear.
  const failedStepList = initialSteps().map((s) =>
    s.key === "voice" ? { ...s, state: "failed" as const, detail: "Sync script crashed" } : { ...s, state: "done" as const },
  );
  const failedStep = describeTestSwim(makeVerdictSnapshot({ steps: failedStepList }));
  assert.equal(failedStep.fullyClean, false);
  assert.equal(failedStep.headerLabel, "Incomplete");
  assert.equal(failedStep.headerTone, "warn");
  assert.equal(failedStep.failedSteps.length, 1);

  // 4. No signed-in agent: honest measured-only pass, not fullyClean.
  const noAgent = describeTestSwim(
    makeVerdictSnapshot({
      agent: { status: "no-agent", name: null, model: null, note: "No signed-in agent.", messages: [] },
    }),
  );
  assert.equal(noAgent.fullyClean, false);
  assert.equal(noAgent.headerLabel, "Checks clear");
  assert.equal(noAgent.heading, "Measured checks passed");
  assert.equal(noAgent.noAgent, true);

  // 5. Agent failed: Incomplete in warn tone, never green All clear.
  const agentFailed = describeTestSwim(
    makeVerdictSnapshot({
      agent: { status: "failed", name: "Claude", model: "Opus", note: "Timed out", messages: [] },
    }),
  );
  assert.equal(agentFailed.fullyClean, false);
  assert.equal(agentFailed.headerLabel, "Incomplete");
  assert.equal(agentFailed.headerTone, "warn");
  assert.equal(agentFailed.agentFailed, true);

  // 6. Advice only (blocks: false): warn tone "1 advice", never red "1 to fix".
  const adviceOnly = describeTestSwim(
    makeVerdictSnapshot({
      phase: "problems",
      problems: [
        {
          id: "adv-1",
          criterion: "pacing",
          blocks: false,
          momentSec: 12,
          title: "Picture holds still",
          detail: "Consider a gentle move.",
          fixJob: "flow",
          fixLabel: "Let Movement fix it",
        },
      ],
    }),
  );
  assert.equal(adviceOnly.fullyClean, false);
  assert.equal(adviceOnly.headerLabel, "1 advice");
  assert.equal(adviceOnly.headerTone, "warn");
  assert.equal(adviceOnly.blockingCount, 0);
  assert.equal(adviceOnly.adviceCount, 1);

  // 7. Blocking problem: danger tone "1 to fix".
  const blocking = describeTestSwim(
    makeVerdictSnapshot({
      phase: "problems",
      problems: [
        {
          id: "blk-1",
          criterion: "agent-visual",
          blocks: true,
          momentSec: 18,
          title: "Lamp is dark at 0:18",
          detail: "Light the lamp.",
          fixJob: "pictures",
          fixLabel: "Let Pictures fix it",
        },
      ],
    }),
  );
  assert.equal(blocking.fullyClean, false);
  assert.equal(blocking.headerLabel, "1 to fix");
  assert.equal(blocking.headerTone, "danger");
  assert.equal(blocking.blockingCount, 1);

  // 8. Stale: warn tone "Changed" and "Changed since the check".
  const stale = describeTestSwim(makeVerdictSnapshot({ phase: "stale" }));
  assert.equal(stale.fullyClean, false);
  assert.equal(stale.headerLabel, "Changed");
  assert.equal(stale.headerTone, "warn");
  assert.equal(stale.pill, "Changed since the check");
});

test("appendFallbackAgentOutput: sanitizes fallback output and never duplicates streamed notes", () => {
  const secretToken = ["sk", "fallback", "1234567890abcdef"].join("-");
  const rawFinal = [
    `OK 0:06 Opening looks crisp near /Users/someone/secret`,
    `PROBLEM 0:18 <b>Lamp unlit</b> token ${secretToken}`,
    `PROBLEM 0:18 <b>Lamp unlit</b> token ${secretToken}`,
    `No visual issues here at 0:22`,
  ].join("\n");

  const added: string[] = [];
  const collected = appendFallbackAgentOutput([], rawFinal, 24, (note) => added.push(note.text));
  assert.equal(collected.length, 3, "duplicate PROBLEM line must be deduplicated");
  assert.equal(added.length, 3);
  assert.equal(collected[0].kind, "ok");
  assert.ok(!collected[0].text.includes("/Users/someone"), "home path must be redacted");
  assert.equal(collected[1].kind, "flag");
  assert.equal(collected[1].momentSec, 18);
  assert.ok(!collected[1].text.includes("<b>"), "HTML must be stripped");
  assert.ok(!collected[1].text.includes(secretToken), "secret token must be redacted");
  assert.equal(collected[2].kind, "note", "unprefixed benign sentence stays note, never flag");

  // When lines were already streamed live, fallback output must NOT duplicate or re-add anything.
  const streamedAlready = [collected[0]];
  const afterStream = appendFallbackAgentOutput(streamedAlready, rawFinal, 24);
  assert.equal(afterStream.length, 1, "must not duplicate already-streamed output");
});

test("TestSwimRunner: resets timer and resumes cleanly after export pre-emption (even if export failed) and clears estimate during agent look", async () => {
  const { root, pkgDir } = makeTempPkg("aideos-swim-resume-");
  const timingFile = path.join(root, "timing.json");
  let clock = 1_000_000;
  let agentEstimateSeen: number | null | undefined = 999;
  try {
    const runner: TestSwimRunner = new TestSwimRunner({
      now: () => clock,
      timingFile: () => timingFile,
      filmInfo: () => ({ pkgDir, filmMark: "mark-ok", filmHash: "hash-a", durationSec: 20 }),
      readSavedSwim: () => null,
      writeSavedSwim: () => {},
      readyReviewer: async () => ({ seat: { agent: "claude" }, name: "Claude", model: "Opus" }),
      stillExists: () => true,
      runStillsAgent: async () => {
        agentEstimateSeen = runner.getSnapshot("demo-film", "long").estimate.seconds;
        return {
          status: "done",
          name: "Claude",
          model: "Opus",
          note: "Looked at 24 stills.",
          messages: [{ id: "a1", momentSec: 5, text: "Looks good.", kind: "ok" }],
          problems: [],
        };
      },
      checkFilm: async (order): Promise<CheckOutcome> => {
        // First start, then pre-empted by an export that fails 30s later, then restarted cleanly.
        order.onStart();
        order.onPercent(25);
        clock += 5_000;
        order.onWait("Waiting until the export is ready");
        clock += 30_000; // Export runs for 30s and fails; checkFilm restarts fresh.
        order.onStart();
        assert.equal(runner.getSnapshot("demo-film", "long").percent, 0, "restart after export must reset percent to 0");
        clock += 10_000;
        return {
          faults: [],
          sheet: { file: path.join(pkgDir, "all-check", "studio", "long", "stills.jpg"), seconds: [2, 5] },
          details: {
            record: makeRoundRecord(),
            durationSec: 20,
            mp4Hash: "m1",
            report: makePassReport(6),
            evidenceFiles: {},
          },
        };
      },
    });

    runner.start("demo-film", "long");
    await waitForPhase(runner, "demo-film", "long", ["passed"]);
    assert.equal(agentEstimateSeen, null, "agent phase must clear measured countdown estimate");
    // Timing calibration must reflect the 10s actual restarted check, NOT the 45s including the failed export wait.
    const savedTiming = JSON.parse(fs.readFileSync(timingFile, "utf8")) as { secPerFilmSec: number };
    assert.equal(savedTiming.secPerFilmSec, 0.5, "timing calibration must exclude time spent waiting behind an export");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
