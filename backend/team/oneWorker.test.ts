/**
 * File Description: Tests for one-worker mode: when every seat shares one maker and model, one session owns words, storyboard, pictures, movement, and check from start to end with all owner stops intact, no Lead or given jobs, and full backward compatibility with saved multi-job team work.
 * Inputs and outputs: one-worker and multi-model wishes over real HTTP/MCP tools -> assertions on tool access, single-session continuity, owner stops, undo, and legacy work.json loading.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { approveStoryboard, enableStoryboardGate, readStoryboard, requestStoryboardRevision, retryStoryboardInstructions, setStoryboardComment } from "../storyboard/storyboardStore";
import { voiceWav } from "../testSupport/designedFilm";
import { rpc, teamDesk } from "../testSupport/teamDesk";
import { jobPrompt } from "./jobPrompt";
import { resolveStoryboardFormat } from "./storyboardStop";
import { isOneWorkerTeam, type Seat, type Team, type Work } from "./types";
import { loadWork } from "./workStore";

const allSeats = (seat: Seat): Team => ({ orchestrator: seat, script: seat, pictures: seat, flow: seat, review: seat });
const scriptOf = (...lines: string[]) => lines.map((line, i) => `## Scene ${i + 1}\n\n[NARRATION]\n${line}\n`).join("\n").trim() + "\n";

const WIDE_SVG = (label: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080" width="1920" height="1080"><rect width="1920" height="1080" fill="#f7f2e8"/><rect x="160" y="160" width="1600" height="760" rx="28" fill="#ffffff" stroke="#1f2933" stroke-width="8"/><circle cx="520" cy="540" r="140" fill="#e06d53"/><text x="740" y="560" font-family="sans-serif" font-size="72" font-weight="700" fill="#1f2933">${label}</text></svg>`;

function speakFilm(film: string, folder: string): string[] {
  const stored = readStoredFilm(film)!;
  const lines = stored.film.shots.map((shot) => shot.scriptText!);
  let at = 0;
  const words = stored.film.shots.flatMap(({ dur, scriptText }) => {
    const said = scriptText!.split(" ");
    const from = at;
    const each = (dur - 0.4) / said.length;
    at += dur;
    return said.map((word, i) => ({ word, punctuated_word: word, start: from + i * each, end: from + (i + 1) * each }));
  });
  fs.writeFileSync(path.join(folder, "voiceover.wav"), voiceWav(at));
  fs.writeFileSync(path.join(folder, "voiceover_words.json"), JSON.stringify({ words }));
  fs.writeFileSync(path.join(folder, "narration.json"), JSON.stringify({ ttsBackend: "vcd", voice: "test-voice", speed: 1 }));
  writeFilm(
    film,
    { ...stored.film, voiceover: { src: `videos/${film}/voiceover.wav`, volume: 1, speed: 1, durationSec: at } },
    { owner: false, baseRev: stored.rev },
  );
  return lines;
}

test("isOneWorkerTeam: true only when every seat shares the same maker and model", () => {
  assert.equal(isOneWorkerTeam(allSeats({ agent: "opencode", model: "opencode/crux-alpha-free", effort: "xhigh" })), true);
  assert.equal(isOneWorkerTeam(allSeats({ agent: "claude" })), true);
  assert.equal(
    isOneWorkerTeam({
      ...allSeats({ agent: "opencode", model: "opencode/crux-alpha-free", effort: "xhigh" }),
      pictures: { agent: "opencode", model: "opencode/crux-alpha-free", effort: "medium" },
    }),
    true,
    "different thinking effort on the same maker and model is still one worker",
  );
  assert.equal(
    isOneWorkerTeam({
      ...allSeats({ agent: "claude", model: "opus" }),
      pictures: { agent: "claude", model: "sonnet" },
    }),
    false,
    "different models on the same maker make a real team",
  );
  assert.equal(
    isOneWorkerTeam({
      ...allSeats({ agent: "claude" }),
      review: { agent: "claude", model: "opus" },
    }),
    false,
    "default model vs explicit model counts as different models",
  );
  assert.equal(
    isOneWorkerTeam({
      ...allSeats({ agent: "claude" }),
      review: { agent: "agy" },
    }),
    false,
    "different makers make a real team",
  );
});

test("One worker: exposes all film tools directly, hides delegation tools, and refuses runner.give", async (t) => {
  const filmId = "solo-tools";
  const { give, runner, until } = await teamDesk(t, filmId, { prompt: jobPrompt }, { solo: true });
  const { work, turn } = await give(undefined, "Make a film about lighthouses.");

  assert.equal(work.solo, true);
  assert.match(turn.prompt, /You are the one model making the film/);
  assert.doesNotMatch(turn.prompt, /aideos_give_job/);

  const listed = await rpc(turn.mcpUrl, "tools/list");
  assert.equal(listed.status, 200);
  for (const required of [
    "aideos_write_script",
    "aideos_change_spoken_line",
    "aideos_storyboard_brief",
    "aideos_write_storyboard_frame",
    "aideos_finish_storyboard",
    "aideos_write_file",
    "aideos_change_file",
    "aideos_design_build",
    "aideos_edit_film",
    "aideos_undo_step",
    "aideos_check_film",
    "aideos_note_stills",
    "aideos_ask_owner",
  ]) {
    assert.ok(listed.tools.includes(required), `solo worker must have ${required}`);
  }
  assert.equal(listed.tools.includes("aideos_give_job"), false, "solo worker has no give_job tool");
  assert.equal(listed.tools.includes("aideos_job_result"), false, "solo worker has no job_result tool");

  await assert.rejects(
    () => runner.give(work.id, "pictures", "draw"),
    /only worker on this film/,
    "runner.give refuses solo work even if called directly",
  );

  turn.end("Answered your question.");
  await until((all) => all.length === 1 && all[0].state === "done");
});

test("One worker: keeps ONE session from script through storyboard, editing, and check with all three owner stops", async (t) => {
  const filmId = "solo-full-flow";
  const sessionsSent: Array<string | undefined> = [];
  const prompts: string[] = [];
  let pendingTurn: ((output?: string) => void) | null = null;
  let currentMcpUrl = "";
  let checkCount = 0;

  const { folder, runner, until, post } = await teamDesk(
    t,
    filmId,
    {
      prompt: jobPrompt,
      checkFilm: async () => {
        checkCount += 1;
        return { faults: [], sheet: { file: "/nowhere.jpg", seconds: [1, 3] } };
      },
      checkWaitMs: 30,
      runSeat: (options, say, _note, signal) =>
        new Promise((resolve) => {
          sessionsSent.push(options.conversation?.session);
          prompts.push(options.prompt);
          currentMcpUrl = options.mcpUrl;
          // Emit the same session id on the first turn, mirroring a real ACP/CLI driver.
          if (!options.conversation?.session) say({ type: "session", id: "solo-session-42" });
          const done = (output = "") => resolve({ ok: true, cancelled: false, stop: "end_turn", exitCode: 0, output });
          signal.addEventListener("abort", () => resolve({ ok: false, cancelled: true, stop: "cancelled", exitCode: 0, output: "" }), { once: true });
          pendingTurn = done;
        }),
    },
    { solo: true },
  );

  // Set up an undesigned film with storyboard gate and no voice yet.
  const stored = readStoredFilm(filmId)!;
  const { scene: _s, design: _d, voiceover: _v, ...plain } = stored.film;
  writeFilm(filmId, plain, { owner: false, baseRev: stored.rev });
  enableStoryboardGate(filmId);
  const lines = plain.shots.map((s) => s.scriptText!);
  const callTool = (name: string, args: object) => rpc(currentMcpUrl, "tools/call", { name, arguments: args });

  // Turn 1: Start wish -> writes script, blocked from jumping ahead to storyboard/visuals before owner yes.
  const started = await post("work", { text: "Make a calm explainer film." });
  assert.equal(started.status, 200);
  const wishId = (started.body as { work: Work }).work.id;
  await until((all) => all.length === 1 && all[0].state === "working");
  assert.equal(sessionsSent[0], undefined);

  const wrote = await callTool("aideos_write_script", { filmId, content: scriptOf(...lines) });
  assert.equal(wrote.isError, false, wrote.text);

  const jumpedToBoard = await callTool("aideos_write_storyboard_frame", {
    filmId,
    format: "long",
    id: "f1",
    order: 1,
    source: "drawn",
    svg: WIDE_SVG("Too Early"),
    scriptLine: lines[0],
    fromSec: 0,
    toSec: 3,
  });
  assert.equal(jumpedToBoard.isError, true, "cannot draw storyboard before owner approves script");
  assert.match(jumpedToBoard.text, /owner reads the script and says yes/);

  const jumpedToEdit = await callTool("aideos_write_file", { filmId, path: "visuals/early.svg", content: "<svg/>" });
  assert.equal(jumpedToEdit.isError, true, "cannot write visuals before owner approves script");

  pendingTurn!("Script written.");
  const [atScriptStop] = await until((all) => all[0].state === "needs_you");
  assert.ok(atScriptStop.script, "pauses at the script stop");
  assert.equal(runner.list(filmId).length, 1, "still only one Work item, zero given jobs");

  // Owner makes voice and clicks Yes -> Turn 2 resumes in the SAME session.
  speakFilm(filmId, folder);
  const agreedScript = await post(`work/${wishId}/answer`, { done: true, scriptRev: atScriptStop.script!.rev });
  assert.equal(agreedScript.status, 200);
  await until((all) => all[0].state === "working");
  assert.equal(sessionsSent[1], "solo-session-42", "turn 2 reuses the exact same session");
  assert.doesNotMatch(prompts[1], /skip the script job/i);

  // Blocked from rewriting script or building design before storyboard approval.
  const rewriteRefused = await callTool("aideos_write_script", { filmId, content: scriptOf(...lines) });
  assert.equal(rewriteRefused.isError, true);
  const buildBeforeBoard = await callTool("aideos_write_file", { filmId, path: "visuals/test.svg", content: "<svg/>" });
  assert.equal(buildBeforeBoard.isError, true);
  assert.match(buildBeforeBoard.text, /approve the storyboard/);

  // Draws storyboard frame and finishes -> pauses at storyboard stop.
  const drawnFrame = await callTool("aideos_write_storyboard_frame", {
    filmId,
    format: "long",
    id: "f1",
    order: 1,
    source: "drawn",
    svg: WIDE_SVG("Scene One"),
    scriptLine: lines[0],
    fromSec: 0,
    toSec: 3,
    plannedCount: 1,
  });
  assert.equal(drawnFrame.isError, false, drawnFrame.text);
  const finishedBoard = await callTool("aideos_finish_storyboard", { filmId, format: "long" });
  assert.equal(finishedBoard.isError, false, finishedBoard.text);

  pendingTurn!("Storyboard ready.");
  const [atBoardStop] = await until((all) => all[0].state === "needs_you");
  assert.equal(atBoardStop.storyboard?.state, "review");

  // Owner requests revision -> Turn 3 resumes SAME session with direct redraw instruction (no pictures job).
  setStoryboardComment(filmId, "long", "f1", "Make the circle blue");
  const rev = requestStoryboardRevision(filmId, "long");
  const revRes = await runner.storyboardChanged(filmId, "long", "revising", rev.commented);
  assert.equal(revRes.teamResumed, true);
  await until((all) => all[0].state === "working");
  assert.equal(sessionsSent[2], "solo-session-42", "turn 3 reuses the exact same session");
  assert.doesNotMatch(prompts[2], /pictures job/i);
  assert.match(prompts[2], /Redraw ONLY those exact picture IDs \(f1\)/);

  const redrawnFrame = await callTool("aideos_write_storyboard_frame", {
    filmId,
    format: "long",
    id: "f1",
    order: 1,
    source: "drawn",
    svg: WIDE_SVG("Scene One Blue"),
    scriptLine: lines[0],
    fromSec: 0,
    toSec: 3,
  });
  assert.equal(redrawnFrame.isError, false, redrawnFrame.text);
  assert.equal((await callTool("aideos_finish_storyboard", { filmId, format: "long" })).isError, false);
  pendingTurn!("Redrawn.");
  await until((all) => all[0].state === "needs_you");

  // Owner approves storyboard -> Turn 4 resumes SAME session, edits film and runs full check!
  approveStoryboard(filmId, "long");
  const appRes = await runner.storyboardChanged(filmId, "long", "approved");
  assert.equal(appRes.teamResumed, true);
  await until((all) => all[0].state === "working");
  assert.equal(sessionsSent[3], "solo-session-42", "turn 4 reuses the exact same session");

  const ctx = JSON.parse((await callTool("aideos_edit_context", { slug: filmId })).text) as { rev: string };
  const edited = await callTool("aideos_edit_film", {
    slug: filmId,
    rev: ctx.rev,
    request: "set title",
    plan: "Set a crisp title",
    ops: [{ op: "set_title", title: "Calm Light" }],
  });
  assert.equal(edited.isError, false, edited.text);

  const checked = await callTool("aideos_check_film", { filmId, format: "long" });
  assert.equal(checked.isError, false, checked.text);
  assert.match(checked.text, /tools found nothing/);
  const noted = await callTool("aideos_note_stills", { filmId, faults: [] });
  assert.equal(noted.isError, false, noted.text);
  assert.match(noted.text, /passes the check/);
  assert.equal(checkCount, 1);

  pendingTurn!("The film is ready.");
  const [atExportStop] = await until((all) => all[0].state === "needs_you");
  assert.equal(atExportStop.readyToExport, true, "pauses at before-export stop");
  assert.equal(atExportStop.check?.passed, true);
  assert.doesNotMatch(atExportStop.question ?? "", /The team/);

  // Owner says Yes -> ends done with no extra turn.
  const finalYes = await post(`work/${wishId}/answer`, { done: true });
  assert.equal(finalYes.status, 200);
  const finalList = runner.list(filmId);
  assert.equal(finalList.length, 1, "still only one work entry from start to end");
  assert.equal(finalList[0].state, "done");
  assert.equal(finalList[0].solo, true);
  assert.equal(finalList[0].readyToExport, true);
  assert.equal(sessionsSent.length, 4);
  assert.deepEqual(sessionsSent.slice(1), ["solo-session-42", "solo-session-42", "solo-session-42"]);
});

test("Old films with saved multi-job team work still open cleanly alongside new solo work", async (t) => {
  const filmId = "legacy-team-open";
  const { folder, make } = await teamDesk(t, filmId, {}, { solo: true });
  const legacy: Work[] = [
    {
      id: "lead-old-1",
      job: "orchestrator",
      seat: { agent: "opencode", model: "opencode/crux-alpha-free" },
      state: "done",
      what: "Old multi-job film",
      startedAt: "2026-12-28T10:00:00.000Z",
      endedAt: "2026-12-28T10:20:00.000Z",
      result: "All done.",
      readyToExport: true,
    },
    {
      id: "pic-old-1",
      job: "pictures",
      by: "lead-old-1",
      seat: { agent: "opencode", model: "opencode/crux-alpha-free" },
      state: "done",
      what: "Draw scene 1",
      startedAt: "2026-12-28T10:01:00.000Z",
      endedAt: "2026-12-28T10:15:00.000Z",
      result: "Scene 1 drawn.",
    },
    {
      id: "solo-new-1",
      job: "orchestrator",
      solo: true,
      seat: { agent: "opencode", model: "opencode/crux-alpha-free" },
      state: "working",
      what: "New one-worker wish",
      now: "Drawing",
      startedAt: "2027-01-02T09:00:00.000Z",
    },
  ];
  fs.writeFileSync(path.join(folder, "work.json"), JSON.stringify(legacy, null, 2));

  const loaded = loadWork(folder, "2027-01-02T09:30:00.000Z");
  assert.equal(loaded.length, 3);
  assert.equal(loaded[0].solo, undefined);
  assert.equal(loaded[1].by, "lead-old-1");
  assert.equal(loaded[2].solo, true);
  assert.equal(loaded[2].state, "stopped");

  const listed = make().list(filmId);
  assert.equal(listed.length, 3);
  assert.equal(listed[0].id, "lead-old-1");
  assert.equal(listed[2].solo, true);
});

test("One worker: stopping or ending mid-storyboard settles the board and retry keeps saved pictures", async (t) => {
  const filmId = "solo-board-interrupt";
  const { folder, give, runner, until } = await teamDesk(t, filmId, { prompt: jobPrompt }, { solo: true });
  const stored = readStoredFilm(filmId)!;
  const { scene: _s, design: _d, ...plain } = stored.film;
  writeFilm(filmId, plain, { owner: false, baseRev: stored.rev });
  const lines = speakFilm(filmId, folder);
  fs.writeFileSync(path.join(folder, "script.md"), scriptOf(...lines));
  enableStoryboardGate(filmId);

  const { work: started, turn } = await give(undefined, "Make the film.");
  assert.equal(started.solo, true);

  const saved = await rpc(turn.mcpUrl, "tools/call", {
    name: "aideos_write_storyboard_frame",
    arguments: {
      filmId,
      format: "long",
      id: "f1",
      order: 1,
      source: "drawn",
      svg: WIDE_SVG("Scene One"),
      scriptLine: lines[0],
      fromSec: 0,
      toSec: 3,
      plannedCount: 3,
    },
  });
  assert.equal(saved.isError, false, saved.text);
  assert.equal(readStoryboard(filmId, "long")?.state, "drawing");

  // Owner stops the solo worker mid-draw: storyboard must settle truthfully to "failed" with 0 failure count and saved frame intact.
  assert.equal(runner.stop(filmId, started.id), true);
  await until((all) => all[0]?.state === "stopped");
  const afterStop = readStoryboard(filmId, "long");
  assert.equal(afterStop?.state, "failed");
  assert.equal(afterStop?.failures, 0, "owner stop does not count as a draw failure");
  assert.equal(afterStop?.frames.length, 1, "saved picture is preserved");

  const retryNote = retryStoryboardInstructions(filmId, "long", { solo: true });
  assert.doesNotMatch(retryNote, /pictures job/i);
  assert.match(retryNote, /2 missing pictures \(2, 3\)/i);
});

test("One worker: needs_approval recording stop preserves solo mode", async (t) => {
  const filmId = "solo-raw-approval";
  const { folder, runner } = await teamDesk(
    t,
    filmId,
    {
      useRecording: async () => ({
        status: "needs_approval",
        takeId: "long-20270102T100000Z-raw111",
        message: "Listen to your recording first, then press Use this take.",
      }),
    },
    { solo: true },
  );
  const stored = readStoredFilm(filmId)!;
  const { voiceover: _v, ...unspoken } = stored.film;
  writeFilm(filmId, { ...unspoken, production: { narrator: "owner" } }, { owner: false, baseRev: stored.rev });
  const lines = stored.film.shots.map((s) => s.scriptText!);
  fs.writeFileSync(path.join(folder, "script.md"), scriptOf(...lines));
  const rawId = "long-20270102T100000Z-raw111";
  const rawDir = path.join(folder, "voice-booth", "takes", rawId);
  fs.mkdirSync(rawDir, { recursive: true });
  fs.writeFileSync(path.join(rawDir, "raw.wav"), voiceWav(4));
  fs.writeFileSync(
    path.join(rawDir, "take.json"),
    JSON.stringify({
      takeId: rawId,
      takeKind: "long",
      source: "recording",
      state: "raw",
      createdAt: "2027-01-02T10:00:00.000Z",
      rawDurationSec: 4,
    }),
  );

  const work = await runner.start(filmId, "orchestrator", "I already recorded the voice, make the film.");
  assert.equal(work.state, "needs_you");
  assert.equal(work.solo, true, "needs_approval stop keeps solo mode");
  assert.match(work.question ?? "", /Use this take/);
});

test("One worker: wide-only film stays wide when wish says 'short', and empty no-voice film writes script before storyboard", async (t) => {
  const filmId = "solo-wide-empty-novoice";
  const { folder } = await teamDesk(t, filmId, { prompt: jobPrompt }, { solo: true });
  const stored = readStoredFilm(filmId)!;
  const { scene: _s, design: _d, voiceover: _v, ...plain } = stored.film;
  writeFilm(
    filmId,
    { ...plain, production: { ...plain.production, voice: "off", formats: ["long"] } },
    { owner: false, baseRev: stored.rev },
  );
  fs.writeFileSync(path.join(folder, "script.md"), "", "utf8");
  enableStoryboardGate(filmId);

  const wish = "Write a short 3-scene script explaining why paper airplanes glide.";
  assert.equal(resolveStoryboardFormat(filmId, undefined, wish), "long", "wide-only film must not switch to reel on everyday word 'short'");

  const emptyWork: Work = {
    id: "w-empty-1",
    job: "orchestrator",
    solo: true,
    seat: { agent: "agy", model: "gemini-4-neon" },
    state: "working",
    what: wish,
  };
  const promptBeforeScript = jobPrompt(filmId, emptyWork);
  assert.doesNotMatch(promptBeforeScript, /Your step right now is ONLY the storyboard/, "must not jump straight to storyboard while script.md is empty");

  // Once script.md has real lines, jobPrompt switches to the wide storyboard step.
  fs.writeFileSync(path.join(folder, "script.md"), scriptOf("Air pushed under the wing creates lift."), "utf8");
  const promptAfterScript = jobPrompt(filmId, emptyWork);
  assert.match(promptAfterScript, /Your step right now is ONLY the storyboard for format "long"/);
});

test("One worker: aideos_design_check does not mark a film Checked when aideos_check_film is refused", async (t) => {
  const filmId = "solo-check-refused";
  const { folder, give, runner, until } = await teamDesk(
    t,
    filmId,
    {
      prompt: jobPrompt,
      checkFilm: async () => ({
        refused: "Delivery refused: missing music and sound effects.",
      }),
    },
    { solo: true },
  );
  const lines = speakFilm(filmId, folder);
  fs.writeFileSync(path.join(folder, "script.md"), scriptOf(...lines));

  const { work: started, turn } = await give(undefined, "Make the film.");
  assert.equal(started.solo, true);

  // Even if design_check succeeds and the full film check is refused by the delivery gate,
  // the work record must never claim checked: true.
  const designCheck = await rpc(turn.mcpUrl, "tools/call", {
    name: "aideos_design_check",
    arguments: { filmId },
  });
  assert.equal(designCheck.isError, false, designCheck.text);
  const checkOut = await rpc(turn.mcpUrl, "tools/call", {
    name: "aideos_check_film",
    arguments: { filmId, format: "long" },
  });
  assert.match(checkOut.text, /Delivery refused/i);

  turn.end("The full film check could not run because the delivery gate refused the film.");
  await until((all) => all[0]?.state === "needs_you" || all[0]?.state === "done");
  const saved = runner.list(filmId)[0];
  assert.equal(saved.checked, undefined, "aideos_design_check must not set work.checked");
  assert.equal(saved.check, undefined, "refused aideos_check_film must not leave a passed check");
});
