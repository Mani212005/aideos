/**
 * File Description: Unit and integration tests for the visual storyboard step between voice and filming: SVG safety/quality/rasterization, legacy/designed/raw-clip exemptions, per-shape wide/tall independence, byte-for-byte revision locking, 2-failure owner-only skip, non-destructive stale-line detection, voice-off script timing, owner-click HTTP guards, restart recovery, and TeamRunner enforcement.
 * Inputs and outputs: synthetic SVG strings, isolated fixture film packages, HTTP requests, and stubbed TeamRunner turns -> assertions covering all storyboard rules.
 * Used by: npm test (backend/**\/*.test.ts).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { newProjectFilmTheme } from "../../src/projectTheme";
import { filmContextText } from "../filmContext";
import { registerDesignTools } from "../mcp/designTools";
import { buildNewProjectFilm } from "../newProjectFilm";
import { packageDir, readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { writeReelFilm } from "../reelCut/store";
import { handleStoryboardRoute } from "../server/routes/storyboard";
import { sha256Hex } from "../sha256";
import { storyboardQuestion, storyboardStop } from "../team/storyboardStop";
import { TeamRefusal } from "../team/teamStore";
import { TeamRunner } from "../team/teamRunner";
import { jobPrompt } from "../team/jobPrompt";
import { teamDesk } from "../testSupport/teamDesk";
import { parseOwnerStoryboardUploads, saveOwnerStoryboard } from "./ownerStoryboard";
import {
  approveStoryboard,
  beginStoryboardDraw,
  enableStoryboardGate,
  finishStoryboardDraw,
  hasStoryboardGate,
  interruptStoryboardDraw,
  plannedStoryboardScenes,
  readStoryboard,
  recordStoryboardFailure,
  requestStoryboardRevision,
  retryStoryboard,
  retryStoryboardInstructions,
  setStoryboardComment,
  skipStoryboard,
  storyboardBriefText,
  storyboardTimingState,
  writeStoryboardFrame,
} from "./storyboardStore";
import { renderStoryboardSvg, StoryboardSvgRefusal, validateStoryboardSvg } from "./svgRaster";
import {
  buildStoryboardSlots,
  formatOrderRanges,
  hasNewStoryboardActivity,
  missingStoryboardOrders,
  plainStoryboardError,
  STORYBOARD_STALL_NOTICE_MS,
  storyboardChangeKey,
  storyboardInitiallySeenKey,
  storyboardStallNotice,
  styleReferenceFrameId,
} from "../../src/storyboard/storyboardSlots";
import type { StoryboardFrame, StoryboardPlannedScene, StoryboardState } from "../../src/storyboard/storyboardTypes";
import { forAll, pick, randInt } from "../testSupport/propertyTest";
import { chatPrompt } from "../studioChat/prompt";

function wideSvg(label: string, accent = "#a63d2f"): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">
    <rect x="0" y="0" width="1280" height="720" fill="#fbf7f1" />
    <rect x="96" y="110" width="480" height="440" rx="28" fill="${accent}" />
    <circle cx="910" cy="330" r="170" fill="#1d1917" />
    <text x="140" y="290" font-size="64" font-weight="700" fill="#fffcf8">${label}</text>
  </svg>`;
}

function tallSvg(label: string, accent = "#2e8fd6"): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 1280">
    <rect x="0" y="0" width="720" height="1280" fill="#fbf7f1" />
    <rect x="80" y="200" width="560" height="460" rx="28" fill="${accent}" />
    <circle cx="360" cy="890" r="160" fill="#1d1917" />
    <text x="120" y="420" font-size="56" font-weight="700" fill="#fffcf8">${label}</text>
  </svg>`;
}

function makeFilmDir(slug: string, opts: { gated?: boolean; voiceOff?: boolean; script?: string; withVoice?: boolean } = {}): string {
  const dir = packageDir(slug);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const script = opts.script ?? "Opening hook on the sunlit table.\n\nA close look at the gears turning inside.\n\nFinal takeaway with a clean callout.";
  fs.writeFileSync(path.join(dir, "script.md"), script, "utf8");
  if (opts.withVoice) {
    fs.writeFileSync(path.join(dir, "voiceover.wav"), Buffer.from("RIFF0000WAVE"), "utf8");
    fs.writeFileSync(
      path.join(dir, "voiceover_words.json"),
      JSON.stringify({
        words: [
          { word: "Opening", start: 0, end: 0.6 },
          { word: "hook", start: 0.6, end: 1.1 },
          { word: "on", start: 1.1, end: 1.4 },
          { word: "the", start: 1.4, end: 1.7 },
          { word: "sunlit", start: 1.7, end: 2.3 },
          { word: "table.", start: 2.3, end: 3.0 },
          { word: "A", start: 3.3, end: 3.5 },
          { word: "close", start: 3.5, end: 3.8 },
          { word: "look", start: 3.8, end: 4.3 },
          { word: "at", start: 4.3, end: 4.5 },
          { word: "the", start: 4.5, end: 4.8 },
          { word: "gears", start: 4.8, end: 5.4 },
          { word: "turning", start: 5.4, end: 6.0 },
          { word: "inside.", start: 6.0, end: 6.8 },
          { word: "Final", start: 7.2, end: 7.6 },
          { word: "takeaway", start: 7.6, end: 8.5 },
          { word: "with", start: 8.5, end: 8.9 },
          { word: "a", start: 8.9, end: 9.1 },
          { word: "clean", start: 9.1, end: 9.7 },
          { word: "callout.", start: 9.7, end: 10.6 },
        ],
      }),
      "utf8",
    );
  }
  const baseFilm = buildNewProjectFilm({
    id: slug,
    title: "Test Storyboard Film",
    theme: newProjectFilmTheme(undefined, undefined),
    storyScript: script,
    autoCompile: false,
  });
  writeFilm(
    slug,
    {
      ...baseFilm,
      ...(opts.withVoice ? { voiceover: { src: "voiceover.wav", voice: "af_heart", volume: 1 } } : {}),
      ...(opts.voiceOff ? { production: { ...baseFilm.production, voice: "off" } } : {}),
    },
    { owner: false, baseRev: null },
  );
  if (opts.gated) enableStoryboardGate(slug);
  return dir;
}

async function callActionRoute(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  teamStub?: { storyboardChanged: TeamRunner["storyboardChanged"] },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  const req = Readable.from([payload]) as unknown as IncomingMessage;
  req.method = "POST";
  req.url = url;
  req.headers = {
    host: "127.0.0.1:4197",
    "content-type": "application/json",
    "content-length": String(payload.length),
    ...headers,
  };
  (req as unknown as { socket: { remoteAddress: string } }).socket = { remoteAddress: "127.0.0.1" };
  let status = 0;
  let parsed: Record<string, unknown> = {};
  let done!: () => void;
  const finished = new Promise<void>((resolve) => {
    done = resolve;
  });
  const res = { setHeader: () => undefined } as unknown as ServerResponse;
  const handled = handleStoryboardRoute(req, res, url, {
    sendJson: (_res, s, data) => {
      status = s;
      parsed = (data ?? {}) as Record<string, unknown>;
      done();
    },
    serveFile: () => {
      status = 200;
      done();
    },
    team: () =>
      teamStub ?? {
        storyboardChanged: async () => ({ teamResumed: false, teamStarted: false }),
      },
  });
  assert.equal(handled, true);
  await finished;
  return { status, body: parsed };
}

function expectSvgRefused(svg: string, format: "long" | "reel", pattern: RegExp): void {
  assert.throws(
    () => validateStoryboardSvg(svg, format),
    (err: unknown) =>
      err instanceof StoryboardSvgRefusal &&
      err.reasons.some((r) => pattern.test(r)),
  );
}

test("validateStoryboardSvg and renderStoryboardSvg accept crisp wide/tall drawings and refuse bad ones", async () => {
  const okWide = await renderStoryboardSvg(wideSvg("Step 1"), "long");
  assert.equal(okWide.width, 1280);
  assert.equal(okWide.height, 720);
  assert.equal(okWide.png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(okWide.sha256, sha256Hex(okWide.png));

  const okTall = await renderStoryboardSvg(tallSvg("Short 1"), "reel");
  assert.equal(okTall.width, 720);
  assert.equal(okTall.height, 1280);

  // Wrong aspect ratio (wide SVG for tall reel)
  expectSvgRefused(wideSvg("Wrong"), "reel", /aspect ratio/i);

  // Empty / nearly empty SVG
  const emptySvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect x="0" y="0" width="1280" height="720" fill="#fbf7f1" /></svg>`;
  expectSvgRefused(emptySvg, "long", /empty/i);

  // Placeholder text
  expectSvgRefused(wideSvg("Placeholder TBD"), "long", /placeholder/i);

  // Text running out of frame
  const overflowSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">
    <rect x="0" y="0" width="1280" height="720" fill="#fbf7f1" />
    <rect x="80" y="100" width="420" height="400" fill="#a63d2f" />
    <text x="1180" y="360" font-size="64" fill="#1d1917">This headline runs far past the edge</text>
  </svg>`;
  expectSvgRefused(overflowSvg, "long", /runs out of the frame/i);

  // Tiny unreadable text
  const tinySvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">
    <rect x="0" y="0" width="1280" height="720" fill="#fbf7f1" />
    <rect x="80" y="100" width="420" height="400" fill="#a63d2f" />
    <text x="120" y="300" font-size="10" fill="#1d1917">Microscopic note</text>
  </svg>`;
  expectSvgRefused(tinySvg, "long", /too small/i);

  // Wall of text
  const wallText = Array.from({ length: 45 }, (_, i) => `word${i}`).join(" ");
  const wallSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">
    <rect x="0" y="0" width="1280" height="720" fill="#fbf7f1" />
    <rect x="80" y="100" width="420" height="400" fill="#a63d2f" />
    <text x="100" y="200" font-size="24" fill="#1d1917">${wallText}</text>
  </svg>`;
  expectSvgRefused(wallSvg, "long", /wall of text/i);

  // Forbidden script tag / image / external URL
  const unsafeSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><script>alert(1)</script><image href="https://example.com/a.png" width="500" height="500" /><a href="https://example.com"><rect x="100" y="100" width="400" height="400" fill="#a63d2f" /></a></svg>`;
  expectSvgRefused(unsafeSvg, "long", /<script>/i);
  expectSvgRefused(unsafeSvg, "long", /<image>/i);
  expectSvgRefused(unsafeSvg, "long", /external/i);

  // Visually flat monochrome raster (shapes painted identical color as background)
  const flatSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">
    <rect x="0" y="0" width="1280" height="720" fill="#fbf7f1" />
    <rect x="100" y="100" width="900" height="500" fill="#fbf7f1" />
  </svg>`;
  await assert.rejects(() => renderStoryboardSvg(flatSvg, "long"), StoryboardSvgRefusal);
});

test("Adjustment 1: existing films, designed films, and raw-clip films are never stopped", () => {
  // 1) Existing film (no gate.json)
  const legacy = "sb-legacy-film";
  makeFilmDir(legacy, { gated: false, withVoice: true });
  const legacyStop = storyboardStop(legacy, "long");
  assert.equal(legacyStop.required, false);
  assert.equal(legacyStop.needs, "ready");

  // 2) New gated film IS stopped
  const gated = "sb-gated-film";
  const gatedDir = makeFilmDir(gated, { gated: true, withVoice: true });
  const gatedStop = storyboardStop(gated, "long");
  assert.equal(gatedStop.required, true);
  assert.equal(gatedStop.needs, "draw");

  // 3) Designed film is never stopped even with gate.json
  const storedGated = readStoredFilm(gated)!;
  writeFilm(
    gated,
    {
      ...storedGated.film,
      design: { source: "agent" },
    },
    { owner: false, baseRev: storedGated.rev },
  );
  assert.equal(storyboardStop(gated, "long").required, false);
  assert.equal(storyboardStop(gated, "long").needs, "ready");

  // 4) Raw-clip film is never stopped even with gate.json
  const rawSlug = "sb-raw-clip-film";
  const rawDir = makeFilmDir(rawSlug, { gated: true, withVoice: true });
  fs.mkdirSync(path.join(rawDir, "raw-clip"), { recursive: true });
  fs.writeFileSync(path.join(rawDir, "raw-clip", "cutlist.json"), "{}", "utf8");
  assert.equal(storyboardStop(rawSlug, "long").required, false);
  assert.equal(storyboardStop(rawSlug, "long").needs, "ready");

  fs.rmSync(packageDir(legacy), { recursive: true, force: true });
  fs.rmSync(gatedDir, { recursive: true, force: true });
  fs.rmSync(rawDir, { recursive: true, force: true });
});

test("Adjustments 2, 3, 5 + byte-for-byte revision lock, owner pictures, voice-off timing, and restart recovery", async (t) => {
  const slug = "sb-full-flow";
  const dir = makeFilmDir(slug, { gated: true, withVoice: true });
  try {
    // Save one owner storyboard picture so we test "Yours" standing in its place
    const ownerPng = (await renderStoryboardSvg(wideSvg("Owner Sketch", "#1e5c43"), "long")).png;
    const ownerUploads = parseOwnerStoryboardUploads([
      { name: "sketch.png", dataUrl: `data:image/png;base64,${ownerPng.toString("base64")}` },
    ]);
    const ownerSaved = saveOwnerStoryboard(slug, ownerUploads);

    // Draw 3 wide frames: #1 owner, #2 drawn, #3 drawn
    beginStoryboardDraw(slug, "long", 3);
    await writeStoryboardFrame(slug, "long", {
      id: "f1",
      order: 1,
      source: "owner",
      ownerFile: ownerSaved.items[0].file,
      scriptLine: "Opening hook on the sunlit table.",
      fromSec: 0,
      toSec: 3,
      plannedCount: 3,
    });
    const f2First = await writeStoryboardFrame(slug, "long", {
      id: "f2",
      order: 2,
      source: "drawn",
      svg: wideSvg("Gears V1"),
      scriptLine: "A close look at the gears turning inside.",
      fromSec: 3.1,
      toSec: 6.8,
      plannedCount: 3,
    });
    const f3First = await writeStoryboardFrame(slug, "long", {
      id: "f3",
      order: 3,
      source: "drawn",
      svg: wideSvg("Takeaway V1"),
      scriptLine: "Final takeaway with a clean callout.",
      fromSec: 7.0,
      toSec: 10.6,
      plannedCount: 3,
    });
    finishStoryboardDraw(slug, "long");

    const f3Path = path.join(dir, "storyboard", "long", "frames", f3First.frame.imageFile);
    const f3BytesBefore = fs.readFileSync(f3Path);
    assert.equal(storyboardStop(slug, "long").state, "review");
    assert.equal(storyboardStop(slug, "long").needs, "review");

    // Restart recovery leaves "review" untouched on a fresh TeamRunner (simulating Studio restart)
    const restartDesk = await teamDesk(t, slug);
    restartDesk.runner.list(slug);
    assert.equal(readStoryboard(slug, "long")?.state, "review");

    // Owner comments on picture #2 with a pin and requests revision
    setStoryboardComment(slug, "long", "f2", "Make the gear larger", { x: 64.5, y: 42.1 });
    const rev = requestStoryboardRevision(slug, "long");
    assert.equal(rev.commented.length, 1);
    assert.equal(rev.doc.round, 2);
    assert.equal(rev.doc.state, "revising");

    // Untouched frame f3 cannot be overwritten during revision
    await assert.rejects(
      () =>
        writeStoryboardFrame(slug, "long", {
          id: "f3",
          order: 3,
          source: "drawn",
          svg: wideSvg("Illegal overwrite"),
          scriptLine: "Final takeaway with a clean callout.",
          fromSec: 7.0,
          toSec: 10.6,
        }),
      /must stay untouched/i,
    );

    // Finishing before redrawing f2 is refused
    assert.throws(() => finishStoryboardDraw(slug, "long"), /have not been redrawn yet/i);

    // Redraw ONLY f2
    const f2Redrawn = await writeStoryboardFrame(slug, "long", {
      id: "f2",
      order: 2,
      source: "drawn",
      svg: wideSvg("Bigger Gears V2", "#2e8fd6"),
      scriptLine: "A close look at the gears turning inside.",
      fromSec: 3.1,
      toSec: 6.8,
    });
    finishStoryboardDraw(slug, "long");

    const afterRev = storyboardStop(slug, "long");
    assert.equal(afterRev.state, "review");
    assert.equal(afterRev.round, 2);
    assert.equal(afterRev.frames[0].source, "owner");
    assert.equal(afterRev.frames[0].round, 1);
    assert.equal(afterRev.frames[1].round, 2);
    assert.notEqual(f2Redrawn.frame.sha256, f2First.frame.sha256);
    assert.equal(afterRev.frames[2].round, 1);
    assert.equal(afterRev.frames[2].sha256, f3First.frame.sha256);
    assert.deepEqual(fs.readFileSync(f3Path), f3BytesBefore);

    // Owner approves wide storyboard; context now contains binding Approved storyboard
    approveStoryboard(slug, "long");
    assert.equal(storyboardStop(slug, "long").needs, "ready");
    assert.match(filmContextText(slug), /Approved storyboard/);

    // Adjustment 3: Short ("reel") still has its own independent storyboard
    fs.mkdirSync(path.join(dir, "reel"), { recursive: true });
    fs.writeFileSync(path.join(dir, "reel", "script.md"), "Fast vertical hook.\n\nQuick payoff.", "utf8");
    const reelBase = buildNewProjectFilm({
      id: slug,
      title: "Test Short",
      theme: newProjectFilmTheme(undefined, undefined),
      storyScript: "Fast vertical hook.\n\nQuick payoff.",
      autoCompile: false,
    });
    writeReelFilm(slug, reelBase);
    const reelStop = storyboardStop(slug, "reel");
    assert.equal(reelStop.required, true);
    assert.equal(reelStop.needs, "draw");
    assert.equal(reelStop.frames.length, 0);

    // Adjustment 2: Drawing failures on reel; skip blocked at 1 failure, allowed at 2 failures
    recordStoryboardFailure(slug, "reel", "First failure");
    assert.equal(storyboardStop(slug, "reel").canSkip, false);
    assert.throws(() => skipStoryboard(slug, "reel"), /fails 2 times/i);

    recordStoryboardFailure(slug, "reel", "Second failure");
    assert.equal(storyboardStop(slug, "reel").canSkip, true);
    skipStoryboard(slug, "reel");
    assert.equal(storyboardStop(slug, "reel").state, "skipped");
    assert.equal(storyboardStop(slug, "reel").needs, "ready");

    // Adjustment 5: Changing script line 2 after approval reports stale picture #2 without deleting anything
    fs.writeFileSync(
      path.join(dir, "script.md"),
      "Opening hook on the sunlit table.\n\nCompletely different middle scene about solar sails.\n\nFinal takeaway with a clean callout.",
      "utf8",
    );
    const staleStop = storyboardStop(slug, "long");
    assert.equal(staleStop.stale?.changed, true);
    assert.deepEqual(staleStop.stale?.frameNumbers, [2]);
    assert.equal(staleStop.frames.length, 3);

    // Studio restart during an active draw marks it failed (retryable)
    beginStoryboardDraw(slug, "reel", 4);
    const restartDesk2 = await teamDesk(t, slug);
    restartDesk2.runner.list(slug);
    assert.equal(readStoryboard(slug, "reel")?.state, "failed");
    retryStoryboard(slug, "reel");
    assert.equal(readStoryboard(slug, "reel")?.state, "drawing");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Voice-off film gets timed by script and pauses at the storyboard stop", () => {
  const slug = "sb-voice-off";
  const dir = makeFilmDir(slug, { gated: true, voiceOff: true, withVoice: false });
  try {
    const timing = storyboardTimingState(slug, "long");
    assert.equal(timing.hasVoiceTiming, false);
    assert.equal(timing.moments.length, 3);
    assert.ok(timing.moments[0].toSec > timing.moments[0].fromSec);
    assert.ok(timing.moments[2].toSec > timing.moments[1].toSec);
    const stop = storyboardStop(slug, "long");
    assert.equal(stop.required, true);
    assert.equal(stop.needs, "draw");
    assert.match(storyboardBriefText(slug, "long"), /timed by script/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("HTTP storyboard action routes refuse agents and allow owner clicks only", async () => {
  const slug = "sb-http-guard";
  const dir = makeFilmDir(slug, { gated: true, withVoice: true });
  try {
    await writeStoryboardFrame(slug, "long", {
      id: "f1",
      order: 1,
      source: "drawn",
      svg: wideSvg("Guard Test"),
      scriptLine: "Opening hook on the sunlit table.",
      fromSec: 0,
      toSec: 3,
    });
    finishStoryboardDraw(slug, "long");

    // Agent/curl call without Origin + Sec-Fetch-Site is refused with 403
    const agentAttempt = await callActionRoute(`/api/films/${slug}/storyboard/long/approve`, {}, {});
    assert.equal(agentAttempt.status, 403);
    assert.equal(storyboardStop(slug, "long").state, "review");

    // Owner click in local Studio (Origin + Sec-Fetch-Site: same-origin) succeeds
    const ownerComment = await callActionRoute(
      `/api/films/${slug}/storyboard/long/comment`,
      { frameId: "f1", text: "Brighter sky", pin: { x: 25, y: 20 } },
      { origin: "http://127.0.0.1:4197", "sec-fetch-site": "same-origin" },
    );
    assert.equal(ownerComment.status, 200);
    assert.equal(readStoryboard(slug, "long")?.frames[0].comment?.text, "Brighter sky");

    const ownerApprove = await callActionRoute(
      `/api/films/${slug}/storyboard/long/approve`,
      {},
      { origin: "http://127.0.0.1:4197", "sec-fetch-site": "same-origin" },
    );
    assert.equal(ownerApprove.status, 200);
    assert.equal(storyboardStop(slug, "long").state, "approved");

    // Path traversal on frame GET route is refused
    let getStatus = 0;
    const req = {
      method: "GET",
      url: `/api/films/${slug}/storyboard/long/frames/..%2F..%2Ffilm.json`,
      headers: { host: "127.0.0.1:4197" },
      socket: { remoteAddress: "127.0.0.1" },
    } as unknown as IncomingMessage;
    const res = { setHeader: () => undefined } as unknown as ServerResponse;
    handleStoryboardRoute(req, res, req.url!, {
      sendJson: (_r, s) => {
        getStatus = s;
      },
      serveFile: () => {
        getStatus = 200;
      },
    });
    assert.ok(getStatus === 400 || getStatus === 404);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("TeamRunner stops between voice and filming for gated films, refuses flow before approval, and resumes on owner approve", async (t) => {
  const slug = "sb-team-runner";
  const dir = makeFilmDir(slug, { gated: true, withVoice: true });
  let leadTurns = 0;
  const desk = await teamDesk(t, slug, {
    prompt: (film, work) => jobPrompt(film, work),
    runSeat: async ({ prompt }) => {
      if (prompt.includes("You lead the film.")) {
        leadTurns += 1;
        const activeLead = desk.runner.list(slug).find((w) => w.job === "orchestrator" && w.state === "working")!;
        if (leadTurns === 1) {
          // Attempting to start flow before storyboard approval must be refused
          await assert.rejects(
            () => desk.runner.give(activeLead.id, "flow", "Animate scenes"),
            (err: unknown) => err instanceof TeamRefusal && err.status === 409 && /storyboard/i.test(err.message),
          );
          await desk.runner.give(activeLead.id, "pictures", "Draw the storyboard for the wide film.");
          return { ok: true, output: "Asked pictures to draw the storyboard.", cancelled: false, stop: "end_turn", exitCode: 0 };
        }
        // After owner approval, Lead's prompt carries the binding approved storyboard ONCE and can give flow
        const matches = prompt.match(/APPROVED STORYBOARD/g) ?? [];
        assert.equal(matches.length, 1, "APPROVED STORYBOARD must appear exactly once in jobPrompt");
        await desk.runner.give(activeLead.id, "flow", "Animate the approved storyboard scenes.");
        return { ok: true, output: "Storyboard approved, handed off to flow.", cancelled: false, stop: "end_turn", exitCode: 0 };
      }
      if (prompt.includes("Your job right now is ONLY the storyboard")) {
        await writeStoryboardFrame(slug, "long", {
          id: "f1",
          order: 1,
          source: "drawn",
          svg: wideSvg("Team Picture 1"),
          scriptLine: "Opening hook on the sunlit table.",
          fromSec: 0,
          toSec: 3,
        });
        finishStoryboardDraw(slug, "long");
        return { ok: true, output: "Storyboard drawn.", cancelled: false, stop: "end_turn", exitCode: 0 };
      }
      return { ok: true, output: "Flow finished.", cancelled: false, stop: "end_turn", exitCode: 0 };
    },
  });
  const runner = desk.runner;
  try {
    await runner.start(slug, "orchestrator", "Make the film from my script and my voice.", undefined, {
      scriptAccepted: true,
    });
    await runner.whenIdle();

    // Lead must be paused in needs_you waiting on the owner's storyboard click
    const pausedLead = runner.list(slug).find((w) => w.job === "orchestrator")!;
    assert.equal(pausedLead.state, "needs_you");
    assert.equal(pausedLead.storyboard?.format, "long");
    assert.equal(pausedLead.storyboard?.state, "review");
    assert.equal(pausedLead.question, storyboardQuestion(storyboardStop(slug, "long")));

    // Owner approves the storyboard -> TeamRunner resumes Lead and runs flow
    approveStoryboard(slug, "long");
    const resumed = await runner.storyboardChanged(slug, "long", "approved");
    assert.equal(resumed.teamResumed, true);
    await runner.whenIdle();

    const finalWork = runner.list(slug);
    assert.equal(finalWork.some((w) => w.job === "flow" && w.state === "done"), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function callStandaloneDesignBuild(filmId: string): Promise<{ isError: boolean; text: string }> {
  const server = new McpServer({ name: "test", version: "1.0.0" });
  registerDesignTools(server);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  try {
    const res = await client.callTool({ name: "aideos_design_build", arguments: { filmId } });
    const content = (res.content as Array<{ type: string; text?: string }>) ?? [];
    const text = content.map((c) => c.text ?? "").join("\n");
    return { isError: Boolean(res.isError), text };
  } finally {
    await client.close();
    await server.close();
  }
}

test("MCP aideos_design_build respects Short-only and both-shapes storyboard approvals", async (t) => {
  // 1) Short-only film (production.formats = ["reel"]): refused before reel approval, allowed after reel approval with NO wide storyboard.
  const shortSlug = "sb-short-only-build";
  const shortDir = makeFilmDir(shortSlug, { gated: true, withVoice: true });
  const storedShort = readStoredFilm(shortSlug)!;
  writeFilm(
    shortSlug,
    { ...storedShort.film, production: { ...storedShort.film.production, formats: ["reel"] } },
    { owner: false, baseRev: storedShort.rev },
  );
  fs.mkdirSync(path.join(shortDir, "reel"), { recursive: true });
  fs.writeFileSync(path.join(shortDir, "reel", "script.md"), "Vertical hook.\n\nQuick payoff.", "utf8");
  writeReelFilm(shortSlug, {
    ...buildNewProjectFilm({
      id: shortSlug,
      title: "Short Only",
      theme: newProjectFilmTheme(undefined, undefined),
      storyScript: "Vertical hook.\n\nQuick payoff.",
      autoCompile: false,
    }),
    voiceover: { src: "voiceover.wav", voice: "af_heart", volume: 1 },
  });

  // 2) Both-shapes film (production.formats = ["long", "reel"]): Short team allowed once reel is approved even if wide is unapproved; Wide team still blocked.
  const bothSlug = "sb-both-shapes-build";
  const bothDir = makeFilmDir(bothSlug, { gated: true, withVoice: true });
  const storedBoth = readStoredFilm(bothSlug)!;
  writeFilm(
    bothSlug,
    { ...storedBoth.film, production: { ...storedBoth.film.production, formats: ["long", "reel"] } },
    { owner: false, baseRev: storedBoth.rev },
  );
  fs.mkdirSync(path.join(bothDir, "reel"), { recursive: true });
  fs.writeFileSync(path.join(bothDir, "reel", "script.md"), "Short opener.\n\nShort closer.", "utf8");
  writeReelFilm(bothSlug, {
    ...buildNewProjectFilm({
      id: bothSlug,
      title: "Both Shapes Short",
      theme: newProjectFilmTheme(undefined, undefined),
      storyScript: "Short opener.\n\nShort closer.",
      autoCompile: false,
    }),
    voiceover: { src: "voiceover.wav", voice: "af_heart", volume: 1 },
  });

  try {
    // Short-only: refused BEFORE reel storyboard approval (standalone caller)
    const beforeShort = await callStandaloneDesignBuild(shortSlug);
    assert.equal(beforeShort.isError, true);
    assert.match(beforeShort.text, /has not approved the storyboard/i);

    // Draw & approve ONLY the reel storyboard (wide storyboard never exists)
    await writeStoryboardFrame(shortSlug, "reel", {
      id: "r1",
      order: 1,
      source: "drawn",
      svg: tallSvg("Short Hook"),
      scriptLine: "Vertical hook.",
      fromSec: 0,
      toSec: 3,
    });
    finishStoryboardDraw(shortSlug, "reel");
    approveStoryboard(shortSlug, "reel");

    // Standalone caller on Short-only film: must NOT be refused by storyboard gate now!
    const afterShort = await callStandaloneDesignBuild(shortSlug);
    assert.doesNotMatch(afterShort.text, /has not approved the storyboard/i);

    // Real team job MCP call on Short-only film (even with generic job prompt that does not say "short"): allowed!
    const shortDesk = await teamDesk(t, shortSlug);
    await shortDesk.runner.start(shortSlug, "pictures", "Build the visuals.", undefined, { scriptAccepted: true });
    await shortDesk.until((w) => w.some((x) => x.state === "working"));
    const shortJobBuild = await shortDesk.turns[0].call("aideos_design_build", { filmId: shortSlug });
    const shortJobText = JSON.stringify(shortJobBuild);
    assert.doesNotMatch(shortJobText, /has not approved the storyboard/i);
    shortDesk.turns[0].end("done");
    await shortDesk.runner.whenIdle();

    // Both-shapes film: standalone refused when neither shape approved
    const bothNeither = await callStandaloneDesignBuild(bothSlug);
    assert.equal(bothNeither.isError, true);
    assert.match(bothNeither.text, /has not approved the storyboard/i);

    // Approve ONLY reel storyboard on both-shapes film (long stays unapproved)
    await writeStoryboardFrame(bothSlug, "reel", {
      id: "r1",
      order: 1,
      source: "drawn",
      svg: tallSvg("Both Reel"),
      scriptLine: "Short opener.",
      fromSec: 0,
      toSec: 3,
    });
    finishStoryboardDraw(bothSlug, "reel");
    approveStoryboard(bothSlug, "reel");

    // Short team job (makes: "reel") calling real MCP aideos_design_build: allowed even though wide storyboard is unapproved!
    const bothDesk = await teamDesk(t, bothSlug);
    await bothDesk.runner.start(bothSlug, "pictures", "Build visuals.", undefined, { scriptAccepted: true, makes: "reel" });
    await bothDesk.until((w) => w.some((x) => x.state === "working"));
    const reelBuildRes = await bothDesk.turns[0].call("aideos_design_build", { filmId: bothSlug });
    assert.doesNotMatch(JSON.stringify(reelBuildRes), /has not approved the storyboard/i);
    bothDesk.turns[0].end("done");
    await bothDesk.runner.whenIdle();

    // Wide team job (makes: "long") calling real MCP aideos_design_build: STILL refused because wide storyboard is not approved!
    await bothDesk.runner.start(bothSlug, "pictures", "Build visuals.", undefined, { scriptAccepted: true, makes: "long" });
    await bothDesk.until((w) => w.filter((x) => x.state === "working").length === 1);
    const wideBuildRes = await bothDesk.turns[1].call("aideos_design_build", { filmId: bothSlug });
    assert.match(JSON.stringify(wideBuildRes), /has not approved the storyboard/i);
    bothDesk.turns[1].end("done");
    await bothDesk.runner.whenIdle();

    // Verify jobPrompt includes APPROVED STORYBOARD once for the reel job and NOT for the unapproved wide job
    const reelWork = bothDesk.runner.list(bothSlug).find((w) => w.makes === "reel")!;
    const wideWork = bothDesk.runner.list(bothSlug).find((w) => w.makes === "long")!;
    const reelPrompt = jobPrompt(bothSlug, reelWork);
    const widePrompt = jobPrompt(bothSlug, wideWork);
    assert.equal((reelPrompt.match(/APPROVED STORYBOARD/g) ?? []).length, 1);
    assert.match(reelPrompt, /tall Short \(9:16\)/);
    assert.equal((widePrompt.match(/APPROVED STORYBOARD/g) ?? []).length, 0);
  } finally {
    fs.rmSync(shortDir, { recursive: true, force: true });
    fs.rmSync(bothDir, { recursive: true, force: true });
  }
});

test("Unicode scripts (Hindi and Korean) keep real word counts for timing and stale detection", async () => {
  const slug = "sb-unicode-words";
  const hindiLine = "सुबह की ठंडी हवा पहाड़ी के ऊपर से धीरे धीरे बहती है।"; // 12 words
  const koreanLine = "밝은 아침 바람이 푸른 언덕 위로 부드럽게 불어옵니다."; // 7 words
  const dir = makeFilmDir(slug, {
    gated: true,
    voiceOff: true,
    withVoice: false,
    script: `${hindiLine}\n\n${koreanLine}`,
  });
  try {
    const timing = storyboardTimingState(slug, "long");
    assert.equal(timing.moments.length, 2);
    // 12 words at 2.5 wps = 4.8s (must NOT collapse to the 2s 1-word floor!)
    const hindiDur = timing.moments[0].toSec - timing.moments[0].fromSec;
    const koreanDur = timing.moments[1].toSec - timing.moments[1].fromSec;
    assert.ok(hindiDur >= 4.0, `Expected Hindi 12-word line duration >= 4.0s, got ${hindiDur}s`);
    assert.ok(koreanDur >= 2.5, `Expected Korean 7-word line duration >= 2.5s, got ${koreanDur}s`);

    // Draw storyboard and then edit ONLY the Korean line -> must flag ONLY Picture 2 as stale!
    await writeStoryboardFrame(slug, "long", {
      id: "u1",
      order: 1,
      source: "drawn",
      svg: wideSvg("Hindi Scene"),
      scriptLine: hindiLine,
      fromSec: timing.moments[0].fromSec,
      toSec: timing.moments[0].toSec,
    });
    await writeStoryboardFrame(slug, "long", {
      id: "u2",
      order: 2,
      source: "drawn",
      svg: wideSvg("Korean Scene"),
      scriptLine: koreanLine,
      fromSec: timing.moments[1].fromSec,
      toSec: timing.moments[1].toSec,
    });
    finishStoryboardDraw(slug, "long");

    fs.writeFileSync(
      path.join(dir, "script.md"),
      `${hindiLine}\n\n저녁 노을이 바다 위로 천천히 내려앉습니다.`,
      "utf8",
    );
    const staleStop = storyboardStop(slug, "long");
    assert.equal(staleStop.stale?.changed, true);
    assert.deepEqual(staleStop.stale?.frameNumbers, [2]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("buildStoryboardSlots property: never duplicates numbers, places empty slots at true missing orders with planned words", () => {
  const states: StoryboardState[] = ["idle", "drawing", "revising", "failed", "review", "approved", "skipped"];
  forAll(
    "storyboard slot numbering and uniqueness",
    (rand) => {
      const state = pick(rand, states);
      const sceneCount = randInt(rand, 0, 35);
      const plannedScenes: StoryboardPlannedScene[] = Array.from({ length: sceneCount }, (_, i) => ({
        order: i + 1,
        scriptLine: `Scene ${i + 1} spoken words`,
        fromSec: i * 4,
        toSec: (i + 1) * 4,
      }));
      const plannedCount = rand() < 0.7 ? randInt(rand, 1, 35) : undefined;
      const frameCount = randInt(rand, 0, 20);
      const frames: StoryboardFrame[] = Array.from({ length: frameCount }, (_, i) => ({
        id: `f-${i}`,
        order: randInt(rand, 1, 35),
        source: rand() < 0.35 ? "owner" : "drawn",
        scriptLine: `Drawn ${i}`,
        fromSec: i * 3,
        toSec: (i + 1) * 3,
        imageFile: `f-${i}.png`,
        sha256: `sha-${i}`,
        round: 1,
      }));
      return { state, frames, plannedCount, plannedScenes, working: rand() < 0.5 };
    },
    (input) => {
      const slots = buildStoryboardSlots(input);
      const orders = slots.map((s) => s.order);
      // Every order number is strictly increasing and unique.
      for (let i = 1; i < orders.length; i++) {
        assert.ok(orders[i] > orders[i - 1], `Duplicate or out-of-order slot: ${JSON.stringify(orders)}`);
      }
      assert.equal(new Set(orders).size, orders.length);

      const expectedFrameOrders = new Set(input.frames.map((f) => f.order));
      const actualFrameOrders = new Set(slots.filter((s) => s.kind === "frame").map((s) => s.order));
      assert.deepEqual(actualFrameOrders, expectedFrameOrders);

      if (input.state !== "review" && input.state !== "approved" && input.state !== "skipped") {
        // Every number 1..slots.length appears exactly once.
        assert.deepEqual(orders, Array.from({ length: slots.length }, (_, i) => i + 1));
        const missing = missingStoryboardOrders(slots);
        assert.equal(missing.length + actualFrameOrders.size, slots.length);
        for (const slot of slots) {
          if (slot.kind !== "empty") continue;
          assert.equal(actualFrameOrders.has(slot.order), false);
          const planned = input.plannedScenes.find((p) => p.order === slot.order);
          assert.equal(slot.scriptLine, planned?.scriptLine ?? "");
        }
      }
    },
    { cases: 200 },
  );

  // Exact Captain regression case: 1..8 and 11..14 drawn out of 16 -> missing are 9, 10, 15, 16 in place.
  const plannedScenes: StoryboardPlannedScene[] = Array.from({ length: 16 }, (_, i) => ({
    order: i + 1,
    scriptLine: `Line for scene ${i + 1}`,
    fromSec: i * 5,
    toSec: (i + 1) * 5,
  }));
  const drawnOrders = [1, 2, 3, 4, 5, 6, 7, 8, 11, 12, 13, 14];
  const frames: StoryboardFrame[] = drawnOrders.map((order) => ({
    id: `scene-${order}`,
    order,
    source: [5, 7, 11, 12, 13, 14].includes(order) ? "owner" : "drawn",
    scriptLine: `Line for scene ${order}`,
    fromSec: (order - 1) * 5,
    toSec: order * 5,
    imageFile: `scene-${order}.png`,
    sha256: `sha-${order}`,
    round: 1,
  }));
  const slots = buildStoryboardSlots({ state: "failed", frames, plannedCount: 16, plannedScenes, working: false });
  assert.deepEqual(slots.map((s) => s.order), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  assert.deepEqual(missingStoryboardOrders(slots), [9, 10, 15, 16]);
  assert.equal(slots[8].kind === "empty" && slots[8].scriptLine, "Line for scene 9");
  assert.equal(slots[9].kind === "empty" && slots[9].scriptLine, "Line for scene 10");
  assert.equal(slots[14].kind === "empty" && slots[14].scriptLine, "Line for scene 15");
  assert.equal(slots[15].kind === "empty" && slots[15].scriptLine, "Line for scene 16");
  assert.equal(formatOrderRanges(drawnOrders), "1-8, 11-14");

  // 30-frame long film board works without truncating at 24.
  const longSlots = buildStoryboardSlots({ state: "drawing", frames: [frames[0]], plannedCount: 30, working: true });
  assert.equal(longSlots.length, 30);
  assert.equal(missingStoryboardOrders(longSlots).length, 29);

  // Style reference selection: explicit flag wins, otherwise first drawn frame, null if only owner pictures.
  assert.equal(styleReferenceFrameId(frames), "scene-1");
  assert.equal(
    styleReferenceFrameId(frames.map((f) => (f.id === "scene-4" ? { ...f, styleReference: true } : f))),
    "scene-4",
  );
  assert.equal(
    styleReferenceFrameId(frames.filter((f) => f.source === "owner")),
    null,
  );

  // Plain error sanitizer strips raw model notes, tool names, and schema/Zod noise using the shared translator.
  assert.equal(
    plainStoryboardError("Wave 1 worked: scenes 4 through 8 saved. I'll check for clobbering.\nstopped: the agent ran past its time limit or went silent"),
    "The model stopped because it ran out of time or went silent.",
  );
  assert.equal(
    plainStoryboardError("ZodError: invalid_type at path [\"frames\", 0, \"order\"]"),
    "The model hit a check failure while updating the film and stopped.",
  );
  assert.equal(
    plainStoryboardError("aideos_write_storyboard_frame failed: viewBox mismatch"),
    "The model hit a check failure while updating the film and stopped.",
  );
  assert.equal(
    plainStoryboardError("The Studio was restarted while the storyboard was drawing."),
    "The Studio closed before this finished.",
  );

  // Stall notice appears plainly after 90s without drawing progress and disappears when not working.
  const baseMs = Date.parse("2027-01-02T10:00:00.000Z");
  assert.equal(
    storyboardStallNotice({
      state: "drawing",
      working: true,
      updatedAt: "2027-01-02T10:00:00.000Z",
      nowMs: baseMs + STORYBOARD_STALL_NOTICE_MS - 1000,
      safeCount: 0,
      totalPlanned: 16,
    }),
    null,
  );
  assert.match(
    storyboardStallNotice({
      state: "drawing",
      working: true,
      updatedAt: "2027-01-02T10:00:00.000Z",
      nowMs: baseMs + 180_000,
      safeCount: 0,
      totalPlanned: 16,
    })!,
    /has not drawn a picture yet \(quiet for 3 minutes\).*press Stop/i,
  );
  assert.match(
    storyboardStallNotice({
      state: "drawing",
      working: true,
      updatedAt: "2027-01-02T10:00:00.000Z",
      nowMs: baseMs + 125_000,
      safeCount: 4,
      totalPlanned: 16,
    })!,
    /No new picture has arrived for 2 minutes\. 4 of 16 pictures are safe\./,
  );
  assert.equal(
    storyboardStallNotice({
      state: "failed",
      working: false,
      updatedAt: "2027-01-02T10:00:00.000Z",
      nowMs: baseMs + 300_000,
      safeCount: 4,
      totalPlanned: 16,
    }),
    null,
  );
});

test("Dead drawing work settles cleanly, retry draws only missing scenes, and owner pictures never start or replace a storyboard", async (t) => {
  const slug = "sb-truth-and-missing";
  const lines = [
    "Light carries real momentum even without mass.",
    "A thin reflective sail catches sunlight in open space.",
    "Solar pressure weakens with the square of distance.",
    "Near Jupiter the sunlight is twenty-five times dimmer.",
    "Laser arrays on Earth could boost sails past Pluto.",
    "Sunlight alone turns space into a wind-filled sea.",
  ];
  const dir = makeFilmDir(slug, { gated: true, voiceOff: true, withVoice: false, script: lines.join("\n\n") });
  try {
    // 1) Saving owner pictures never creates or starts a storyboard on its own.
    const ownerPng = (await renderStoryboardSvg(wideSvg("Owner Chart", "#1e5c43"), "long")).png;
    saveOwnerStoryboard(
      slug,
      parseOwnerStoryboardUploads([{ name: "chart.png", dataUrl: `data:image/png;base64,${ownerPng.toString("base64")}` }]),
    );
    assert.equal(readStoryboard(slug, "long"), null, "owner pictures alone must not start a storyboard");

    // 2) Draw frames 1, 2, 5, 6 out of 6 (leaving 3 and 4 missing), stuck in "drawing".
    beginStoryboardDraw(slug, "long", 6);
    for (const order of [1, 2, 5, 6]) {
      await writeStoryboardFrame(slug, "long", {
        id: `scene-${order}`,
        order,
        source: "drawn",
        svg: wideSvg(`Scene ${order}`),
        scriptLine: lines[order - 1],
        fromSec: (order - 1) * 4,
        toSec: order * 4,
        plannedCount: 6,
      });
    }
    assert.equal(readStoryboard(slug, "long")?.state, "drawing");
    assert.equal(plannedStoryboardScenes(slug, "long").length, 6);

    // 3) GET /api/films/:filmId/storyboard reconciles orphaned "drawing" state when nothing is working (e.g. chat died or restart).
    let getStatus = 0;
    let getBody: Record<string, unknown> = {};
    const req = {
      method: "GET",
      url: `/api/films/${slug}/storyboard?format=long`,
      headers: { host: "127.0.0.1:4197" },
      socket: { remoteAddress: "127.0.0.1" },
    } as unknown as IncomingMessage;
    const res = { setHeader: () => undefined } as unknown as ServerResponse;
    handleStoryboardRoute(req, res, req.url!, {
      sendJson: (_r, s, data) => {
        getStatus = s;
        getBody = (data ?? {}) as Record<string, unknown>;
      },
      serveFile: () => undefined,
      activeWork: () => ({ live: false, working: false, lastReason: "Chat turn ended with an error." }),
    });
    assert.equal(getStatus, 200);
    const settledStop = getBody.stop as ReturnType<typeof storyboardStop>;
    assert.equal(settledStop.state, "failed");
    assert.equal(settledStop.working, false);
    assert.equal(settledStop.error, "Chat turn ended with an error.");
    assert.deepEqual(settledStop.missingOrders, [3, 4]);
    assert.equal(settledStop.plannedScenes?.length, 6);
    assert.equal(readStoryboard(slug, "long")?.state, "failed");

    // 4) Retry instructions and brief keep safe frames untouched and name ONLY missing scenes 3 and 4.
    const retryPrompt = retryStoryboardInstructions(slug, "long");
    assert.match(retryPrompt, /Keep the 4 saved storyboard pictures \(1, 2, 5, 6\) untouched/);
    assert.match(retryPrompt, /draw the 2 missing pictures \(3, 4\)/);
    const brief = storyboardBriefText(slug, "long");
    assert.match(brief, /## Already safe \(do not redraw\)/);
    assert.match(brief, /## Missing pictures to draw now/);
    assert.match(brief, /Picture 3[\s\S]*Solar pressure weakens/);
    assert.match(brief, /Picture 4[\s\S]*Near Jupiter/);

    // 5) POST /retry refused by team must not leave storyboard stuck in "drawing".
    const refusedRetry = await callActionRoute(
      `/api/films/${slug}/storyboard/long/retry`,
      {},
      { origin: "http://127.0.0.1:4197", "sec-fetch-site": "same-origin" },
      {
        storyboardChanged: async () => ({
          teamResumed: false,
          teamStarted: false,
          refused: "No maker is connected right now.",
        }),
      },
    );
    assert.equal(refusedRetry.status, 200);
    assert.equal(readStoryboard(slug, "long")?.state, "failed");
    assert.equal(readStoryboard(slug, "long")?.error, "No maker is connected right now.");

    // 6) TeamRunner stopping a pictures job settles "drawing" to "failed" instead of leaving spinners forever.
    beginStoryboardDraw(slug, "long", 6);
    const desk = await teamDesk(t, slug, {
      runSeat: async () => ({ ok: true, output: "Stopped early.", cancelled: true, stop: "cancelled", exitCode: 0 }),
    });
    await desk.runner.start(slug, "pictures", "Draw missing storyboard scenes.");
    await desk.runner.whenIdle();
    assert.equal(readStoryboard(slug, "long")?.state, "failed");

    // 7) interruptStoryboardDraw is idempotent when already failed or approved.
    assert.equal(interruptStoryboardDraw(slug, "long", "Again"), null);

    // 8) Chat prompt with pasted reference pictures explicitly tells the agent not to start or replace a storyboard.
    const stored = readStoredFilm(slug)!;
    const promptWithRef = chatPrompt(
      stored.film,
      {
        id: "m-ref",
        at: new Date().toISOString(),
        text: "Use this chart in scene 5.",
        pictures: [{ kind: "reference", file: "ref.png" }],
        state: "working",
      },
      [],
      false,
    );
    assert.match(promptWithRef, /never start or replace a storyboard/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("storyboardChanged queues revise/approve while solo worker is still finishing its turn after aideos_finish_storyboard", async (t) => {
  const slug = "sb-revise-race";
  const dir = makeFilmDir(slug, { gated: true, voiceOff: true, withVoice: false });
  let releaseClosingWords!: () => void;
  const holdClosingWords = new Promise<void>((resolve) => {
    releaseClosingWords = resolve;
  });
  let turnCount = 0;
  let sawReviseInSecondTurn = false;
  const desk = await teamDesk(t, slug, {
    runSeat: async ({ prompt }) => {
      turnCount += 1;
      if (turnCount === 1) {
        // Solo worker draws 2 frames and calls finishStoryboardDraw, then pauses before returning its closing summary.
        await writeStoryboardFrame(slug, "long", {
          id: "f1",
          order: 1,
          source: "drawn",
          svg: wideSvg("First 1"),
          scriptLine: "Opening hook on the sunlit table.",
          fromSec: 0,
          toSec: 3,
          plannedCount: 2,
        });
        await writeStoryboardFrame(slug, "long", {
          id: "f2",
          order: 2,
          source: "drawn",
          svg: wideSvg("First 2"),
          scriptLine: "A close look at the gears turning inside.",
          fromSec: 3,
          toSec: 7,
          plannedCount: 2,
        });
        finishStoryboardDraw(slug, "long");
        await holdClosingWords;
        return { ok: true, output: "Storyboard is ready for review.", cancelled: false, stop: "end_turn", exitCode: 0 };
      }
      // Second turn in the same session MUST receive the queued revision note and redraw ONLY f2.
      sawReviseInSecondTurn = /redraw only those exact picture ids \(f2\)/i.test(prompt);
      await writeStoryboardFrame(slug, "long", {
        id: "f2",
        order: 2,
        source: "drawn",
        svg: wideSvg("Redrawn 2", "#2e8fd6"),
        scriptLine: "A close look at the gears turning inside.",
        fromSec: 3,
        toSec: 7,
        plannedCount: 2,
      });
      finishStoryboardDraw(slug, "long");
      return { ok: true, output: "Redrew f2 only.", cancelled: false, stop: "end_turn", exitCode: 0 };
    },
  }, { solo: true });
  try {
    await desk.runner.start(slug, "orchestrator", "Make the wide film.", undefined, { scriptAccepted: true });
    // Wait until turn 1 has written review state while still in "working" state.
    const deadline = Date.now() + 5000;
    while (readStoryboard(slug, "long")?.state !== "review" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(readStoryboard(slug, "long")?.state, "review");

    // Owner comments on f2 and clicks "Change 1 picture" BEFORE turn 1 finishes streaming its closing words!
    setStoryboardComment(slug, "long", "f2", "Make the gears larger", { x: 50, y: 50 });
    const { commented } = requestStoryboardRevision(slug, "long");
    const changed = await desk.runner.storyboardChanged(slug, "long", "revising", commented);
    assert.equal(changed.teamResumed, true, "revising while worker is still wrapping up must queue onto the open worker");

    // Now turn 1 finishes its closing words -> must immediately run turn 2 to redraw f2 instead of dying!
    releaseClosingWords();
    await desk.runner.whenIdle();

    assert.equal(turnCount, 2, "worker must run a second turn for the queued revision");
    assert.equal(sawReviseInSecondTurn, true, "second turn must receive the revision instructions");
    const finalDoc = readStoryboard(slug, "long")!;
    assert.equal(finalDoc.state, "review", "revision must complete in review state, never failed");
    assert.equal(finalDoc.round, 2);
  } finally {
    releaseClosingWords();
    desk.runner.stopAll(slug);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("GET /api/films/:example/storyboard returns idle stop for read-only example films without throwing", () => {
  // Uses a committed read-only example film (hello-scene) with NO activeWork override so
  // liveFilmWorkActivity runs for real - it must never throw on readConversation(exampleFilm).
  const req = {
    method: "GET",
    url: "/api/films/hello-scene/storyboard?format=long",
    headers: { host: "127.0.0.1:3001" },
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as import("node:http").IncomingMessage;
  let status = 0;
  let body: unknown = null;
  const res = {
    setHeader() {},
  } as unknown as import("node:http").ServerResponse;

  const handled = handleStoryboardRoute(req, res, req.url!, {
    sendJson(_res, code, data) {
      status = code;
      body = data;
    },
    serveFile() {
      throw new Error("unexpected serveFile");
    },
  });

  assert.equal(handled, true);
  assert.equal(status, 200);
  const parsed = body as { ok?: boolean; stop?: { needs?: string; state?: string } };
  assert.equal(parsed.ok, true);
  assert.equal(parsed.stop?.needs, "ready");
  assert.equal(parsed.stop?.state, "idle");
});

test("quiet Storyboard tab mark appears for new activity while elsewhere and clears when visited", () => {
  const empty = { format: "long" as const, state: "idle" as const, round: 1, frames: [] };
  assert.equal(storyboardChangeKey(empty), null);
  assert.equal(hasNewStoryboardActivity(empty, null, false), false);

  const review = {
    format: "long" as const,
    state: "review" as const,
    round: 1,
    frames: [{ id: "f1", order: 1, source: "drawn" as const, scriptLine: "Hi", file: "f1.png", width: 1280, height: 720, sha256: "a", round: 1, updatedAt: "2027-01-02T00:00:00Z" }],
  };
  assert.equal(storyboardInitiallySeenKey(review), null);
  assert.equal(hasNewStoryboardActivity(review, null, false), true, "mark shows while owner is on Script or Film");
  assert.equal(hasNewStoryboardActivity(review, null, true), false, "mark hides while owner is on Storyboard");

  const seenReview = storyboardChangeKey(review);
  assert.equal(hasNewStoryboardActivity(review, seenReview, false), false, "mark stays clear after visiting until something changes");

  const approved = { ...review, state: "approved" as const };
  assert.equal(storyboardInitiallySeenKey(approved), storyboardChangeKey(approved), "already-approved film opens quietly");
  assert.equal(hasNewStoryboardActivity(approved, storyboardInitiallySeenKey(approved), false), false);

  const staleApproved = { ...approved, stale: { changed: true } };
  assert.equal(hasNewStoryboardActivity(staleApproved, storyboardInitiallySeenKey(approved), false), true, "stale change re-triggers quiet mark");
});

test("voice-off film wish does not mention a voice and empty-board retry enables the storyboard gate", async (t) => {
  const slug = "sb-voice-off-empty-draw";
  const dir = makeFilmDir(slug, { gated: false, voiceOff: true, withVoice: false });
  const desk = await teamDesk(t, slug, {
    runSeat: async () => {
      await writeStoryboardFrame(slug, "long", {
        id: "v1",
        order: 1,
        source: "drawn",
        svg: wideSvg("Silent Scene"),
        scriptLine: "Scene one.",
        fromSec: 0,
        toSec: 3,
      });
      finishStoryboardDraw(slug, "long");
      return { ok: true, output: "Done.", cancelled: false, stop: "end_turn", exitCode: 0 };
    },
  }, { solo: true });
  try {
    assert.equal(hasStoryboardGate(slug), false);
    retryStoryboard(slug, "long");
    assert.equal(hasStoryboardGate(slug), true, "clicking Draw storyboard on an empty board enables the gate");

    await desk.runner.storyboardChanged(slug, "long", "retry");
    await desk.runner.whenIdle();

    const leads = desk.runner.list(slug).filter((w) => w.job === "orchestrator");
    assert.equal(leads.length, 1);
    assert.equal(leads[0].what, "Make the film from my script.");
    assert.doesNotMatch(leads[0].what, /voice/i);
    assert.equal(readStoryboard(slug, "long")?.state, "review");
  } finally {
    desk.runner.stopAll(slug);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
