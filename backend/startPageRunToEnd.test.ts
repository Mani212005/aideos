/**
 * File Description: Server-level tests with fake agents proving every start-page "run to the end" promise (a through d) with the real one-worker session (#1161): one model starts work by itself without adopting a multi-model team, Auto + pasted script + cloned/Studio voice synthesizes voice automatically and runs straight to Export, Auto + own idea stops once at script (and own recording stops for script and recording) then runs to Export with no storyboard stop, and Tall + Wide with two different voices honor each shape independently in both directions without ever synthesizing an own-recording shape.
 * Inputs and outputs: real HTTP requests to /api/projects/new, /api/films/:film/team, /api/films/:film/work, /api/generate-voiceover, /api/voice-booth/attach, and /api/mcp with deterministic fake agents -> assertions on work states, seats, solo sessions, voice synthesis calls, refusals, and final Export stops.
 * Used by: npm test and CI unit job (backend/**\/*.test.ts).
 */

import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildStartSubmission,
  freshStartState,
  parseStartInput,
  type StartChannel,
  type StartState,
} from "../editor/src/components/shell/startConversationState";
import type { VoiceAnswer } from "../src/vision";
import { handleMcpRequest } from "./agentRun/mcpRoute";
import { AgentRunner } from "./agentRun/runner";
import type { runSeat } from "./agentRun/seatRun";
import { environment } from "./env";
import { packageDir, readStoredFilm, writeFilm } from "./pipeline/filmStore";
import { handleVoiceBoothRoute } from "./preview/voiceBoothRoutes";
import { readReelFilm, writeReelFilm } from "./reelCut/store";
import { readBody, sendJson } from "./server/http";
import { handleProjectsRoute } from "./server/routes/projects";
import { handleVoiceoverRoute } from "./server/routes/voiceover";
import { sha256File } from "./sha256";
import { tryUseRecordedTake } from "./team/recordedAnswer";
import { handleTeamRoute } from "./team/routes";
import { scriptStop } from "./team/scriptStop";
import { storyboardStop } from "./team/storyboardStop";
import { TeamRunner } from "./team/teamRunner";
import { TeamStore } from "./team/teamStore";
import type { Seat, Shape, Work } from "./team/types";
import { voiceWav } from "./testSupport/designedFilm";
import { rpc } from "./testSupport/teamDesk";
import { removeFilmPackage } from "./testSupport/writeFixtureFilm";
import { getVideosDir } from "./videoPackageLoader";

type Outcome = Awaited<ReturnType<typeof runSeat>>;

interface FakeTurn {
  workId: string;
  seat: Seat;
  mcpUrl: string;
  prompt: string;
  end: (output?: string) => void;
  call: (name: string, args: object) => ReturnType<typeof rpc>;
}

const CHANNELS: StartChannel[] = [];

const FINISHED_SCRIPT_LINES = [
  "Two thousand years ago, a sailor lost the coast in thick morning fog.",
  "He had no map and no stars, only a thin iron needle floating in still water.",
  "Inside that needle, billions of tiny magnets point the same way and feel the Earth turning.",
  "Deep under your feet, melted iron moves and turns the whole planet into one vast magnet.",
  "So the next time your phone points north, remember you are standing on a giant magnet.",
];
const FINISHED_SCRIPT = FINISHED_SCRIPT_LINES.join("\n\n");

const scriptOf = (...lines: string[]) =>
  lines.map((line, i) => `## Scene ${i + 1}\n\n[NARRATION]\n${line}\n`).join("\n").trim() + "\n";

// Writes a finished silent WAV + matching word timings to simulate computer voice synthesis without external API calls.
function writeFakeComputerVoice(filmId: string, shape: Shape, voiceAnswer: Exclude<VoiceAnswer, "own-recording" | "no-voice">): void {
  const pkgDir = packageDir(filmId);
  const scriptFile = shape === "reel" && fs.existsSync(path.join(pkgDir, "reel", "script.md"))
    ? path.join(pkgDir, "reel", "script.md")
    : path.join(pkgDir, "script.md");
  const rawScript = fs.existsSync(scriptFile) ? fs.readFileSync(scriptFile, "utf8") : "";
  const lines = rawScript
    .split(/\n+/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("##") && !l.startsWith("[") && !l.startsWith("<!--"));
  let clock = 0.25;
  const words = (lines.length ? lines : ["Spoken narration."]).flatMap((line) => {
    const out = line.split(/\s+/).map((word, i) => ({
      word,
      start: clock + i * 0.4,
      end: clock + i * 0.4 + 0.35,
    }));
    clock = out[out.length - 1].end + 0.4;
    return out;
  });
  const wav = voiceWav(Math.max(2, clock));
  const voiceId = voiceAnswer === "cloned-voice" ? "vcd-test-clone" : "studio-voice-1";

  if (shape === "reel") {
    const reelDir = path.join(pkgDir, "reel");
    fs.mkdirSync(reelDir, { recursive: true });
    fs.writeFileSync(path.join(reelDir, "voiceover.wav"), wav);
    fs.writeFileSync(path.join(reelDir, "voiceover_words.json"), JSON.stringify({ words }));
    const existing = readReelFilm(filmId) ?? readStoredFilm(filmId)!.film;
    writeReelFilm(filmId, {
      ...existing,
      voiceover: { src: `videos/${filmId}/reel/voiceover.wav`, volume: 1, durationSec: clock, voice: voiceId },
    });
    return;
  }

  fs.writeFileSync(path.join(pkgDir, "voiceover.wav"), wav);
  fs.writeFileSync(path.join(pkgDir, "voiceover_words.json"), JSON.stringify({ words }));
  const stored = readStoredFilm(filmId)!;
  writeFilm(
    filmId,
    {
      ...stored.film,
      voiceover: { src: `videos/${filmId}/voiceover.wav`, volume: 1, durationSec: clock, voice: voiceId },
    },
    { owner: false, baseRev: stored.rev },
  );
}

// Writes a finished silent recording take into voice-booth/takes/<takeId>/.
function seedSilentTake(folder: string, takeId: string, lines: string[]) {
  let clock = 0.3;
  const words = lines.flatMap((line) => {
    const out = line.split(/\s+/).map((word, i) => ({ word, start: clock + i * 0.45, end: clock + i * 0.45 + 0.4 }));
    clock = out[out.length - 1].end + 0.5;
    return out;
  });
  const dir = path.join(folder, "voice-booth", "takes", takeId);
  const master = path.join(dir, "master.wav");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(master, voiceWav(clock));
  fs.writeFileSync(
    path.join(dir, "take.json"),
    JSON.stringify({
      takeId,
      source: "recording",
      createdAt: "2027-01-02T10:00:00.000Z",
      metrics: { masterDurationSec: clock },
    }),
  );
  fs.writeFileSync(path.join(dir, "words.json"), JSON.stringify({ masterSha256: sha256File(master), words }));
}

// Spins up a real local Studio HTTP server (projects + team + voiceover + voice-booth + MCP) backed by fake agents.
async function startFakeServer(
  t: test.TestContext,
  options: { soloSeat?: Seat } = {},
) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-start-run-"));
  const videosDir = getVideosDir();
  const channelsDir = path.join(tmp, "channels");
  fs.mkdirSync(channelsDir, { recursive: true });
  const beforeFilms = new Set(fs.existsSync(videosDir) ? fs.readdirSync(videosDir) : []);

  const prevChannels = environment.AIDEOS_CHANNELS_DIR;
  environment.AIDEOS_CHANNELS_DIR = channelsDir;

  const soloSeat: Seat = options.soloSeat ?? { agent: "claude", model: "opus" };
  const store = new TeamStore({
    usualFile: path.join(tmp, "usual.json"),
    everyone: () => soloSeat,
    refuseChoice: async () => null,
  });

  const turns: FakeTurn[] = [];
  const synthesized: Array<{ filmId: string; shape: Shape; voice: Exclude<VoiceAnswer, "own-recording" | "no-voice"> }> = [];
  let base = "";

  const runner = new TeamRunner({
    teams: store,
    runSeat: ({ agent, model, effort, mcpUrl, prompt }, _say, _note, signal) =>
      new Promise((resolve) => {
        const workId = new URL(mcpUrl).searchParams.get("work") ?? "";
        const end = (outcome: Partial<Outcome>) =>
          resolve({ ok: true, cancelled: false, stop: "end_turn", exitCode: 0, output: "", ...outcome });
        signal.addEventListener("abort", () => end({ ok: false, cancelled: true, stop: "cancelled" }), { once: true });
        turns.push({
          workId,
          seat: { agent, ...(model ? { model } : {}), ...(effort ? { effort } : {}) },
          mcpUrl,
          prompt,
          end: (output) => end({ output }),
          call: (name, args) => rpc(mcpUrl, "tools/call", { name, arguments: args }),
        });
      }),
    turn: { env: {}, timeoutMs: 1, killGraceMs: 1, cancelWaitMs: 1, idleTimeoutMs: 1, agyMarkerFile: "" },
    toolsUrl: (id) => `${base}/api/mcp?work=${id}`,
    refuseSeat: async () => null,
    busyWith: () => null,
    checkFilm: async () => ({ refused: "no render in unit test" }),
    useRecording: tryUseRecordedTake,
    synthesizeVoice: async (filmId, shape, voice) => {
      synthesized.push({ filmId, shape, voice });
      writeFakeComputerVoice(filmId, shape, voice);
    },
    prompt: (_film, work) => work.what,
    tmpDir: tmp,
    changeWaitMs: 30,
  });

  const chat = new AgentRunner(path.join(tmp, "agent.json"));
  const server = http.createServer((req, res) => {
    const rawUrl = req.url ?? "/";
    const pathname = rawUrl.split("?")[0];
    if (pathname === "/api/mcp") {
      void handleMcpRequest(req, res, chat, () => runner);
      return;
    }
    if (handleProjectsRoute(req, res, pathname)) return;
    if (handleTeamRoute(req, res, pathname, { readBody, sendJson, isLocal: () => true, store, runner })) return;
    if (handleVoiceoverRoute(req, res, pathname)) return;
    if (handleVoiceBoothRoute(req, res, pathname, { sendJson, serveFile: () => sendJson(res, 404, {}), team: runner })) return;
    sendJson(res, 404, { error: "not found" });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  t.after(async () => {
    const createdFilms = fs.existsSync(videosDir)
      ? fs
          .readdirSync(videosDir)
          .filter((entry) => !entry.startsWith(".") && !beforeFilms.has(entry) && fs.statSync(path.join(videosDir, entry)).isDirectory())
      : [];
    for (const entry of createdFilms) {
      runner.stopAll(entry);
    }
    await runner.whenIdle();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const entry of createdFilms) {
      removeFilmPackage(entry);
    }
    if (prevChannels === undefined) delete environment.AIDEOS_CHANNELS_DIR;
    else environment.AIDEOS_CHANNELS_DIR = prevChannels;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const postJson = async (urlPath: string, body: unknown) => {
    const res = await fetch(`${base}${urlPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  const getJson = async (urlPath: string) => {
    const res = await fetch(`${base}${urlPath}`);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  const waitForWork = async (filmId: string, predicate: (all: Work[]) => boolean, timeoutMs = 4000): Promise<Work[]> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const all = runner.list(filmId);
      if (predicate(all)) return all;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`Timed out waiting for work on ${filmId}: ${JSON.stringify(runner.list(filmId))}`);
  };

  const waitForTurn = async (workId: string, minCount = 1, timeoutMs = 4000): Promise<FakeTurn> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const matching = turns.filter((turn) => turn.workId === workId);
      if (matching.length >= minCount) return matching[matching.length - 1];
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`Timed out waiting for turn #${minCount} of work ${workId}`);
  };

  // Drives a solo one-worker directly through drawing visuals without stopping at storyboard.
  const finishSoloVisuals = async (filmId: string, leadId: string, shape: Shape = "long", turnNumber = 1) => {
    const turn = await waitForTurn(leadId, turnNumber);
    const wrote = await turn.call("aideos_write_file", {
      filmId,
      path: shape === "reel" ? "visuals/short-card.svg" : "visuals/wide-card.svg",
      content: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><circle cx='50' cy='50' r='30' fill='#e07a5f'/></svg>",
    });
    assert.equal(wrote.isError, false, `solo write visual should be allowed without storyboard stop: ${wrote.text}`);
    turn.end(`Finished ${shape} film.`);
  };

  return { videosDir, runner, turns, synthesized, postJson, getJson, waitForWork, waitForTurn, finishSoloVisuals };
}

test("a. One model chosen starts work by itself on Make the film as a single worker without adopting a multi-model team", async (t) => {
  // Verify StartConversation hands the wish whenever a maker is connected (not only when who === "team").
  const src = fs.readFileSync(
    path.join(process.cwd(), "editor", "src", "components", "shell", "StartConversation.tsx"),
    "utf8",
  );
  assert.match(src, /onStarted\(created,\s*agent\s*\?\s*submission\.teamWish\s*:\s*null/);
  assert.doesNotMatch(src, /who === "team" \? submission\.teamWish/);

  const soloSeat: Seat = { agent: "codex", model: "gpt-5.4" };
  const srv = await startFakeServer(t, { soloSeat });
  const state: StartState = {
    ...freshStartState(),
    text: "Why do stars twinkle at night?",
    formats: ["wide"],
    answers: { shape: "ok", time_wide: 60, voice_wide: "none", channel: "none", look: "cine", guess: "ok", mode: "auto" },
  };
  const sub = buildStartSubmission(state, CHANNELS);

  const created = await srv.postJson("/api/projects/new", {
    id: "case-a-one-model",
    title: "Why do stars twinkle",
    script: state.text,
    autoCompile: true,
    vision: sub.vision,
    storyboardMode: sub.storyboardMode,
  });
  assert.equal(created.status, 200);

  // One-model mode never calls PUT /api/films/:id/team (usual: true); it starts work directly.
  const started = await srv.postJson("/api/films/case-a-one-model/work", { text: `Make a film from this:\n\n${sub.teamWish}` });
  assert.equal(started.status, 200);
  const lead = started.body.work as Work;
  assert.equal(lead.solo, true, "one chosen model runs as a single worker in one session");

  const teamInfo = await srv.getJson("/api/films/case-a-one-model/team");
  assert.equal(teamInfo.body.chosen, false, "one-model film must not adopt a multi-model team");
  assert.deepEqual((teamInfo.body.team as Record<string, Seat>).orchestrator, soloSeat);
  assert.deepEqual((teamInfo.body.team as Record<string, Seat>).pictures, soloSeat);

  await srv.waitForWork("case-a-one-model", (all) => all[0]?.id === lead.id && all[0]?.state === "working");
  const leadTurn = await srv.waitForTurn(lead.id);
  assert.deepEqual(leadTurn.seat, soloSeat, "one-model worker must run on the single chosen model");
  await srv.finishSoloVisuals("case-a-one-model", lead.id, "long", 1);
  const done = await srv.waitForWork("case-a-one-model", (all) => all[0]?.state === "needs_you");
  assert.equal(done[0].readyToExport, true);
});

test("b. Auto + finished pasted script + cloned or Studio voice synthesizes voice automatically and runs straight to Export", async (t) => {
  const srv = await startFakeServer(t);

  for (const voiceChoice of ["clone", "studio"] as const) {
    const filmId = `case-b-auto-${voiceChoice}`;
    const expectedVoice = voiceChoice === "clone" ? "cloned-voice" : "other-voice";
    const parsed = parseStartInput(FINISHED_SCRIPT, freshStartState(), undefined, CHANNELS).state;
    assert.equal(parsed.script, true, "pasted script must be recognized");

    const state: StartState = {
      ...parsed,
      formats: ["wide"],
      answers: { shape: "ok", voice_wide: voiceChoice, channel: "none", look: "cine", guess: "ok", mode: "auto" },
    };
    const sub = buildStartSubmission(state, CHANNELS);
    assert.equal(sub.scriptAccepted, true, `Auto + pasted script + ${voiceChoice} must set scriptAccepted=true`);
    assert.equal(sub.storyboardMode, "auto");

    const created = await srv.postJson("/api/projects/new", {
      id: filmId,
      title: `Case B ${voiceChoice}`,
      script: state.text,
      autoCompile: true,
      vision: sub.vision,
      storyboardMode: sub.storyboardMode,
    });
    assert.equal(created.status, 200);
    assert.equal(storyboardStop(filmId, "long").required, false, "Auto mode must disable storyboard stop");

    const started = await srv.postJson(`/api/films/${filmId}/work`, {
      text: `Make a film from this:\n\n${sub.teamWish}`,
      scriptAccepted: true,
    });
    assert.equal(started.status, 200);
    const lead = started.body.work as Work;

    // Voice was synthesized automatically before the worker started, with zero script stop.
    assert.ok(
      srv.synthesized.some((s) => s.filmId === filmId && s.shape === "long" && s.voice === expectedVoice),
      `expected automatic voice synthesis for ${expectedVoice}`,
    );
    assert.equal(scriptStop(filmId, "long").needs, "nothing");

    await srv.waitForWork(filmId, (all) => all.find((w) => w.id === lead.id)?.state === "working");
    const firstTurn = await srv.waitForTurn(lead.id);
    // Rewriting the pasted script must be refused because scriptAccepted=true.
    const refusedScript = await firstTurn.call("aideos_write_script", { filmId, content: scriptOf("Rewritten line.") });
    assert.equal(refusedScript.isError, true, "pasted script in Auto mode must refuse script rewrites");

    // In Auto mode (storyboard gate off), calling aideos_storyboard_brief must not enter storyboard drawing state.
    const skippedSb = await firstTurn.call("aideos_storyboard_brief", { filmId, format: "long" });
    assert.match(skippedSb.text, /Auto mode/i);
    assert.equal(fs.existsSync(path.join(packageDir(filmId), "storyboard", "long", "storyboard.json")), false);

    await srv.finishSoloVisuals(filmId, lead.id, "long", 1);

    const finalWork = await srv.waitForWork(filmId, (all) => all.find((w) => w.id === lead.id)?.state === "needs_you");
    const finalLead = finalWork.find((w) => w.id === lead.id)!;
    assert.equal(finalLead.readyToExport, true, "Auto + pasted script must run straight to Export stop");
    assert.equal(finalLead.script, undefined, "must not pause at script");
    assert.equal(finalLead.storyboard, undefined, "must not pause at storyboard");
  }
});

test("c. Auto + own idea stops once at script then runs to Export; Auto + own recording stops for script and recording then runs to Export", async (t) => {
  const srv = await startFakeServer(t);

  // Part 1: Auto + own idea + cloned voice -> ONE yes to script, then straight to Export (no storyboard stop).
  const ideaId = "case-c-idea-auto";
  const ideaState: StartState = {
    ...freshStartState(),
    text: "How do lighthouses guide ships in fog?",
    formats: ["wide"],
    answers: { shape: "ok", time_wide: 60, voice_wide: "clone", channel: "none", look: "cine", guess: "ok", mode: "auto" },
  };
  const ideaSub = buildStartSubmission(ideaState, CHANNELS);
  assert.equal(ideaSub.scriptAccepted, false, "own idea must still stop once at script");
  assert.equal(ideaSub.storyboardMode, "auto");

  assert.equal(
    (await srv.postJson("/api/projects/new", {
      id: ideaId,
      title: "Lighthouse Idea",
      script: ideaState.text,
      autoCompile: true,
      vision: ideaSub.vision,
      storyboardMode: ideaSub.storyboardMode,
    })).status,
    200,
  );
  const ideaStart = await srv.postJson(`/api/films/${ideaId}/work`, { text: `Make a film from this:\n\n${ideaSub.teamWish}` });
  const ideaLead = ideaStart.body.work as Work;
  await srv.waitForWork(ideaId, (all) => all[0]?.state === "working");

  const ideaTurn1 = await srv.waitForTurn(ideaLead.id, 1);
  await ideaTurn1.call("aideos_read_file", { filmId: ideaId, path: "script.md" });
  const wroteScript = await ideaTurn1.call("aideos_write_script", {
    filmId: ideaId,
    content: `## Scene 1\n\n[VISUAL]\nA tall lighthouse beam cutting through coastal fog.\n\n[NARRATION]\n${ideaState.text}\n`,
  });
  assert.equal(wroteScript.isError, false, wroteScript.text);
  // Trying to draw visuals before the owner says yes to the script must be refused.
  const refusedEarlyVisual = await ideaTurn1.call("aideos_write_file", {
    filmId: ideaId,
    path: "visuals/early.svg",
    content: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'/>",
  });
  assert.equal(refusedEarlyVisual.isError, true, "must not draw before the owner says yes to the script");
  ideaTurn1.end("Wrote script for your review.");

  const atScriptStop = await srv.waitForWork(ideaId, (all) => all.find((w) => w.id === ideaLead.id)?.state === "needs_you");
  const waitingIdea = atScriptStop.find((w) => w.id === ideaLead.id)!;
  assert.equal(waitingIdea.script?.needs, "voice", "own idea with cloned voice pauses once at script");

  // Owner approves script once (makes voice + clicks Yes).
  writeFakeComputerVoice(ideaId, "long", "cloned-voice");
  const yesRes = await srv.postJson(`/api/films/${ideaId}/work/${ideaLead.id}/answer`, {
    done: true,
    scriptRev: waitingIdea.script!.rev,
  });
  assert.equal(yesRes.status, 200);

  await srv.waitForWork(ideaId, (all) => all.find((w) => w.id === ideaLead.id)?.state === "working");
  await srv.finishSoloVisuals(ideaId, ideaLead.id, "long", 2);

  const ideaEnd = await srv.waitForWork(ideaId, (all) => all.find((w) => w.id === ideaLead.id)?.state === "needs_you");
  assert.equal(ideaEnd.find((w) => w.id === ideaLead.id)?.readyToExport, true, "after one script yes, runs straight to Export");
  assert.equal(ideaEnd.find((w) => w.id === ideaLead.id)?.storyboard, undefined, "no storyboard stop in Auto mode");

  // Part 2: Auto + own idea + own recording -> script, recording, then straight to Export (no storyboard stop).
  const ownId = "case-c-own-recording-auto";
  const ownState: StartState = {
    ...freshStartState(),
    text: "Harbor lamp story in my own voice",
    formats: ["wide"],
    answers: { shape: "ok", time_wide: 60, voice_wide: "own", channel: "none", look: "cine", guess: "ok", mode: "auto" },
  };
  const ownSub = buildStartSubmission(ownState, CHANNELS);
  assert.equal(
    (await srv.postJson("/api/projects/new", {
      id: ownId,
      title: "Harbor Own Voice",
      script: ownState.text,
      autoCompile: true,
      vision: ownSub.vision,
      storyboardMode: ownSub.storyboardMode,
    })).status,
    200,
  );
  const ownStart = await srv.postJson(`/api/films/${ownId}/work`, { text: `Make a film from this:\n\n${ownSub.teamWish}` });
  const ownLead = ownStart.body.work as Work;
  await srv.waitForWork(ownId, (all) => all[0]?.state === "working");

  const ownTurn1 = await srv.waitForTurn(ownLead.id, 1);
  await ownTurn1.call("aideos_read_file", { filmId: ownId, path: "script.md" });
  const wroteOwnScript = await ownTurn1.call("aideos_write_script", {
    filmId: ownId,
    content: `## Scene 1\n\n[VISUAL]\nA harbor keeper lighting the brass lamp before dawn.\n\n[NARRATION]\n${ownState.text}\n`,
  });
  assert.equal(wroteOwnScript.isError, false, wroteOwnScript.text);
  ownTurn1.end("Script ready to record.");

  const atRecordingStop = await srv.waitForWork(ownId, (all) => all.find((w) => w.id === ownLead.id)?.state === "needs_you");
  assert.equal(atRecordingStop.find((w) => w.id === ownLead.id)?.script?.needs, "recording", "must stop for owner recording");

  // Owner records and attaches take via /api/voice-booth/attach -> resumes and runs straight to Export.
  const takeId = "long-20270102T100000Z-aaa111";
  seedSilentTake(packageDir(ownId), takeId, [ownState.text]);
  const attached = await srv.postJson("/api/voice-booth/attach", { filmId: ownId, takeId, asSpoken: true });
  assert.equal(attached.status, 200, JSON.stringify(attached.body));
  assert.equal(attached.body.teamGoesOn, true);

  await srv.waitForWork(ownId, (all) => all.find((w) => w.id === ownLead.id)?.state === "working");
  await srv.finishSoloVisuals(ownId, ownLead.id, "long", 2);

  const ownEnd = await srv.waitForWork(ownId, (all) => all.find((w) => w.id === ownLead.id)?.state === "needs_you");
  assert.equal(ownEnd.find((w) => w.id === ownLead.id)?.readyToExport, true, "after recording, runs straight to Export");
  assert.equal(ownEnd.find((w) => w.id === ownLead.id)?.storyboard, undefined, "no storyboard stop in Auto mode");
});

test("d. Tall and Wide with two different voices honor each shape independently in both directions", async (t) => {
  const srv = await startFakeServer(t);
  const parsed = parseStartInput(FINISHED_SCRIPT, freshStartState(), undefined, CHANNELS).state;

  // Direction 1: Short = I record it (own), Wide = cloned voice.
  const dir1Id = "case-d-short-own-wide-clone";
  const dir1State: StartState = {
    ...parsed,
    formats: ["tall", "wide"],
    answers: { shape: "ok", voice_tall: "own", voice_wide: "clone", channel: "none", look: "cine", guess: "ok", mode: "auto" },
  };
  const dir1Sub = buildStartSubmission(dir1State, CHANNELS);
  assert.equal(dir1Sub.vision.voice, "cloned-voice");
  assert.equal(dir1Sub.vision.shortVoice, "own-recording");

  assert.equal(
    (await srv.postJson("/api/projects/new", {
      id: dir1Id,
      title: "Dir1 Mixed Voices",
      script: dir1State.text,
      autoCompile: true,
      vision: dir1Sub.vision,
      storyboardMode: dir1Sub.storyboardMode,
    })).status,
    200,
  );
  // Direct computer voice synthesis for the Short MUST be refused because Short is own-recording.
  const refusedShortTts = await srv.postJson("/api/generate-voiceover", {
    projectId: dir1Id,
    format: "reel",
    script: FINISHED_SCRIPT,
    voice: "vcd-test-clone",
  });
  assert.equal(refusedShortTts.status, 409, "Short own-recording must refuse computer voiceover generation");
  assert.equal(refusedShortTts.body.code, "own_recording");
  assert.equal(scriptStop(dir1Id, "long").needs, "voice");
  assert.equal(scriptStop(dir1Id, "reel").needs, "recording");

  const dir1Start = await srv.postJson(`/api/films/${dir1Id}/work`, {
    text: `Make a film from this:\n\n${dir1Sub.teamWish}`,
    scriptAccepted: true,
  });
  assert.equal(dir1Start.status, 200);
  const dir1WideLead = dir1Start.body.work as Work;

  // Only Wide is synthesized with cloned voice; Short is NEVER synthesized.
  assert.deepEqual(
    srv.synthesized.filter((s) => s.filmId === dir1Id).map((s) => [s.shape, s.voice]),
    [["long", "cloned-voice"]],
  );
  await srv.waitForWork(dir1Id, (all) => all.find((w) => w.id === dir1WideLead.id)?.state === "working");
  await srv.finishSoloVisuals(dir1Id, dir1WideLead.id, "long", 1);

  // Once Wide finishes, TeamRunner automatically stops for the Short's recording (never synthesizes Short!).
  const dir1AfterWide = await srv.waitForWork(
    dir1Id,
    (all) => all.some((w) => w.job === "orchestrator" && w.makes === "reel" && w.state === "needs_you"),
  );
  const dir1ShortLead = dir1AfterWide.find((w) => w.job === "orchestrator" && w.makes === "reel")!;
  assert.equal(dir1ShortLead.script?.needs, "recording", "Short must stop for owner recording");
  assert.equal(
    srv.synthesized.some((s) => s.filmId === dir1Id && s.shape === "reel"),
    false,
    "Short must NEVER be synthesized with Wide's cloned voice",
  );
  assert.equal(fs.existsSync(path.join(packageDir(dir1Id), "reel", "voiceover.wav")), false);

  // Attaching the owner's Short recording resumes the Short worker and finishes at Export.
  const shortTakeId = "short-20270102T100500Z-bbb111";
  seedSilentTake(packageDir(dir1Id), shortTakeId, FINISHED_SCRIPT_LINES);
  const attachShort = await srv.postJson("/api/voice-booth/attach", { filmId: dir1Id, takeId: shortTakeId, asSpoken: true });
  assert.equal(attachShort.status, 200, JSON.stringify(attachShort.body));
  assert.equal(attachShort.body.teamGoesOn, true);

  await srv.waitForWork(dir1Id, (all) => all.find((w) => w.id === dir1ShortLead.id)?.state === "working");
  await srv.finishSoloVisuals(dir1Id, dir1ShortLead.id, "reel", 1);
  const dir1Done = await srv.waitForWork(dir1Id, (all) => all.find((w) => w.id === dir1ShortLead.id)?.state === "needs_you");
  assert.equal(dir1Done.find((w) => w.id === dir1ShortLead.id)?.readyToExport, true);

  // Direction 2 (the other way round): Wide = I record it (own), Short = cloned voice.
  const dir2Id = "case-d-wide-own-short-clone";
  const dir2State: StartState = {
    ...parsed,
    formats: ["tall", "wide"],
    answers: { shape: "ok", voice_tall: "clone", voice_wide: "own", channel: "none", look: "cine", guess: "ok", mode: "auto" },
  };
  const dir2Sub = buildStartSubmission(dir2State, CHANNELS);
  assert.equal(dir2Sub.vision.voice, "own-recording");
  assert.equal(dir2Sub.vision.shortVoice, "cloned-voice");

  assert.equal(
    (await srv.postJson("/api/projects/new", {
      id: dir2Id,
      title: "Dir2 Mixed Voices",
      script: dir2State.text,
      autoCompile: true,
      vision: dir2Sub.vision,
      storyboardMode: dir2Sub.storyboardMode,
    })).status,
    200,
  );
  // Direct computer voice synthesis for Wide MUST be refused because Wide is own-recording.
  const refusedWideTts = await srv.postJson("/api/generate-voiceover", {
    projectId: dir2Id,
    format: "long",
    script: FINISHED_SCRIPT,
    voice: "vcd-test-clone",
  });
  assert.equal(refusedWideTts.status, 409, "Wide own-recording must refuse computer voiceover generation");
  assert.equal(refusedWideTts.body.code, "own_recording");
  assert.equal(scriptStop(dir2Id, "long").needs, "recording");
  assert.equal(scriptStop(dir2Id, "reel").needs, "voice");

  const dir2Start = await srv.postJson(`/api/films/${dir2Id}/work`, {
    text: `Make a film from this:\n\n${dir2Sub.teamWish}`,
    scriptAccepted: true,
  });
  assert.equal(dir2Start.status, 200);
  const dir2WideLead = dir2Start.body.work as Work;
  // Wide immediately pauses for owner recording and NEVER calls synthesizeVoice for Wide.
  assert.equal(dir2WideLead.state, "needs_you");
  assert.equal(dir2WideLead.script?.needs, "recording");
  assert.equal(
    srv.synthesized.some((s) => s.filmId === dir2Id && s.shape === "long"),
    false,
    "Wide must NEVER be synthesized with Short's cloned voice",
  );

  // Owner records Wide and attaches it -> Wide builds -> hands off to Short -> Short synthesizes cloned voice automatically and runs to Export.
  const wideTakeId = "long-20270102T101000Z-ccc222";
  seedSilentTake(packageDir(dir2Id), wideTakeId, FINISHED_SCRIPT_LINES);
  const attachWide = await srv.postJson("/api/voice-booth/attach", { filmId: dir2Id, takeId: wideTakeId, asSpoken: true });
  assert.equal(attachWide.status, 200, JSON.stringify(attachWide.body));
  assert.equal(attachWide.body.teamGoesOn, true);

  await srv.waitForWork(dir2Id, (all) => all.find((w) => w.id === dir2WideLead.id)?.state === "working");
  await srv.finishSoloVisuals(dir2Id, dir2WideLead.id, "long", 1);

  const dir2ShortWorking = await srv.waitForWork(
    dir2Id,
    (all) => all.some((w) => w.job === "orchestrator" && w.makes === "reel" && w.state === "working"),
  );
  const dir2ShortLead = dir2ShortWorking.find((w) => w.job === "orchestrator" && w.makes === "reel")!;
  assert.deepEqual(
    srv.synthesized.filter((s) => s.filmId === dir2Id).map((s) => [s.shape, s.voice]),
    [["reel", "cloned-voice"]],
    "only Short should be synthesized with cloned voice; Wide must stay the owner's recording",
  );

  await srv.finishSoloVisuals(dir2Id, dir2ShortLead.id, "reel", 1);
  const dir2Done = await srv.waitForWork(dir2Id, (all) => all.find((w) => w.id === dir2ShortLead.id)?.state === "needs_you");
  assert.equal(dir2Done.find((w) => w.id === dir2ShortLead.id)?.readyToExport, true);
});
