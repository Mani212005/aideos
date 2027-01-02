/**
 * File Description: Tests for the teams at work, with stand-in makers that end when the test says so: how many run at once, one writer per file, stop, a maker that cannot go on, a question to the owner, and what a restarted Studio shows.
 * Inputs and outputs: work given to a team in scratch film folders -> assertions on the work list, its events and work.json.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import { TEST_VIDEOS_DIR } from "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import type { RunEvent } from "../agentRun/driver";
import { takeProgramSlot } from "../agentRun/programSlots";
import type { runSeat } from "../agentRun/seatRun";
import { TeamRunner, type SeatRefusal } from "./teamRunner";
import { TeamStore } from "./teamStore";
import { loadFixtureFilm } from "../testSupport/fixtureFilms";
import { writeFixtureFilm } from "../testSupport/writeFixtureFilm";
import type { Seat, Team, Work } from "./types";

type Outcome = Awaited<ReturnType<typeof runSeat>>;
const DONE: Outcome = { ok: true, cancelled: false, stop: "end_turn", exitCode: 0, output: "" };
const all = (seat: Seat): Team => ({ orchestrator: seat, script: seat, pictures: seat, flow: seat, review: seat });

// One turn a stand-in maker has been given; the test decides what it does and how it ends.
interface Turn {
  options: Parameters<typeof runSeat>[0];
  say: (event: RunEvent) => void;
  end: (outcome: Partial<Outcome>) => Promise<void>;
}

// Lets everything that is ready to go on do so.
const settled = () => new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)));

// How many of the three places are free now.
async function freePlaces(): Promise<number> {
  const look = new AbortController();
  let waited = 0;
  const asked = [1, 2, 3].map(() => takeProgramSlot(look.signal, { onWait: () => waited++ }));
  look.abort();
  for (const leave of await Promise.all(asked)) leave();
  return 3 - waited;
}

const REAL_TEAM: Team = { ...all({ agent: "claude", model: "opus" }), review: { agent: "claude", model: "sonnet" } };

// A film with a team of stand-ins. Defaults to a two-model team so multi-job Lead tests exercise a real team.
function team(t: test.TestContext, film: string, more: Partial<ConstructorParameters<typeof TeamRunner>[0]> = {}) {
  const folder = path.join(TEST_VIDEOS_DIR, film);
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "team.json"), JSON.stringify({ team: REAL_TEAM }));
  const teams = new TeamStore({ usualFile: path.join(folder, "usual.json"), everyone: () => ({ agent: "claude" }), refuseChoice: async () => null });
  const turns: Turn[] = [];
  const refused = new Map<string, SeatRefusal>();
  const world = { busy: null as string | null };
  const make = () => new TeamRunner({
    teams,
    runSeat: (options, say, _note, signal) => new Promise((resolve) => {
      const end = async (outcome: Partial<Outcome>) => { resolve({ ...DONE, ...outcome }); await settled(); };
      signal.addEventListener("abort", () => void end({ ok: false, cancelled: true, stop: "cancelled" }), { once: true });
      turns.push({ options, say, end });
    }),
    turn: { env: {}, timeoutMs: 1, killGraceMs: 1, cancelWaitMs: 1, idleTimeoutMs: 1, agyMarkerFile: "" },
    toolsUrl: (id) => `http://tools/?work=${id}`,
    refuseSeat: async (seat) => refused.get(seat.agent) ?? null,
    busyWith: () => world.busy,
    checkFilm: async () => ({ refused: "no film is drawn in this test" }),
    prompt: (_film, work) => `ORDER ${work.what}`,
    tmpDir: folder,
    ...more,
  });
  const runner = make();
  t.after(async () => {
    runner.stopAll(film);
    await runner.whenIdle();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  // Starts a job and waits until its maker has it or it stands in the row.
  const start = async (...job: Parameters<TeamRunner["start"]> extends [string, ...infer Rest] ? Rest : never) => { const work = await runner.start(film, ...job); await settled(); return work.id; };
  const state = (id: string) => runner.list(film).find((work) => work.id === id)!;
  return { runner, make, teams, turns, refused, world, start, state, folder };
}

test("Team at work: three agents at once with the other Studio tasks counted in, and never two Leads", async (t) => {
  const { runner, turns, start, state } = team(t, "work-three");
  const chatEnds = await takeProgramSlot(new AbortController().signal);
  const lead = await start("orchestrator", "lead the film");
  const second = await start("orchestrator", "and another wish");
  const script = await start("script", "write it");
  const pictures = await start("pictures", "draw it");
  assert.deepEqual([lead, second, script, pictures].map((id) => state(id).state), ["working", "waiting", "working", "waiting"], "the chat has the third place");

  chatEnds();
  chatEnds();
  await settled();
  assert.deepEqual([state(second).state, state(pictures).state], ["waiting", "working"], "the free place goes to a job, not to a second Lead");
  assert.equal(turns.length, 3);

  await turns[1].end({ output: Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n") });
  assert.equal(state(script).state, "done");
  assert.deepEqual(state(script).result!.split("\n"), Array.from({ length: 10 }, (_, i) => `line ${i + 21}`), "ten lines are handed over");
  assert.equal(state(second).state, "waiting");
  await turns[0].end({});
  assert.equal(state(second).state, "working", "the next Lead starts when the first is done");
  assert.equal(runner.stopAll("work-three"), 2);
});

test("Team at work: the owner's own chat message goes before waiting work, and is told that it waits", async (t) => {
  const { turns, start, state } = team(t, "work-chat-first");
  const jobs = [];
  for (const what of ["one", "two", "three", "four"]) jobs.push(await start("pictures", what));
  assert.equal(state(jobs[3]).state, "waiting");
  const order: string[] = [];
  const signal = new AbortController().signal;
  let told = 0;
  const messages = ["first message", "second message"].map((name) => takeProgramSlot(signal, { first: true, onWait: () => told++ }).then((leave) => { order.push(name); return leave; }));
  assert.equal(told, 2);
  await turns[0].end({});
  await turns[1].end({});
  assert.deepEqual([order, state(jobs[3]).state], [["first message", "second message"], "waiting"], "both messages came after the fourth job and before it");
  (await messages[0])();
  await settled();
  assert.equal(state(jobs[3]).state, "working");
  (await messages[1])();
});

test("Team at work: a file has one writer, and is free again however that work ended", async (t) => {
  const { runner, turns, start, state } = team(t, "work-files");
  const file = "design/design.json";
  for (const how of ["done", "crashed", "stopped"] as const) {
    const holder = await start("pictures", "first");
    const { end } = turns[turns.length - 1];
    const next = await start("flow", "second");
    assert.equal(runner.takeFile(holder, file), null);
    assert.equal(runner.takeFile(holder, "design/../design/design.json"), null, "its own file stays its own");
    assert.equal(runner.takeFile(next, file)?.what, "first", "the other one is told who has it");
    if (how === "stopped") runner.stop("work-files", holder);
    else await end(how === "done" ? {} : { ok: false, stop: "error", output: "boom" });
    await settled();
    assert.equal(state(holder).state, how === "crashed" ? "failed" : how);
    assert.equal(runner.takeFile(next, file), null, `free after the first was ${how}`);
    assert.throws(() => runner.takeFile(holder, file), /over/, "work that is over takes nothing");
    runner.stop("work-files", next);
    await settled();
  }
});

test("Team at work: work whose maker runs out waits with the reason, keeps its place, and goes on in the seat the owner gives it", async (t) => {
  const { runner, teams, turns, refused, start, state } = team(t, "work-empty");
  const id = await start("pictures", "draw the lighthouse");
  turns[0].say({ type: "session", id: "claude-session" });
  assert.equal(runner.takeFile(id, "visuals/house.svg"), null);
  const empty = { message: "Allowance empty, back at 09:30.", alternatives: [{ id: "agy" as const, name: "Gemini" }] };
  refused.set("claude", empty);
  assert.equal(runner.takeFile(id, "visuals/house.svg"), null);
  assert.equal(await freePlaces(), 2);
  await turns[0].end({ ok: false, stop: "error", hint: empty.message, alternatives: empty.alternatives });
  assert.equal(await freePlaces(), 3, "work that waits for its maker holds no place");
  assert.deepEqual({ state: state(id).state, now: state(id).now, alternatives: state(id).alternatives }, { state: "waiting", now: empty.message, alternatives: empty.alternatives });

  runner.reconsider();
  await settled();
  assert.equal(state(id).state, "waiting", "it looks again and never changes the maker by itself");
  assert.equal(turns.length, 1);
  await assert.rejects(runner.start("work-empty", "flow", "move it"), /Allowance empty, back at 09:30/, "new work for that maker is refused with the reason");

  await teams.save("work-empty", { team: { ...all({ agent: "claude" }), pictures: { agent: "agy", model: "flash" } } });
  runner.reconsider("work-empty");
  await settled();
  assert.deepEqual([state(id).state, state(id).seat, state(id).alternatives], ["working", { agent: "agy", model: "flash" }, undefined]);
  assert.deepEqual([turns[1].options.agent, turns[1].options.model, turns[1].options.conversation?.session, turns[1].options.prompt], ["agy", "flash", undefined, "ORDER draw the lighthouse"], "the new maker gets the whole order and not the other one's session");
  refused.clear();
  const other = await start("flow", "move it");
  assert.equal(runner.takeFile(other, "visuals/house.svg"), null, "the file was free while the first one waited");
  await turns[1].end({ output: "Drawn." });
  assert.equal(state(id).result, "Drawn.");
});

test("Team at work: a question waits for the owner without holding a place, and the answer goes on in the same session", async (t) => {
  const { runner, turns, start, state, make } = team(t, "work-asks");
  const heard: Work[][] = [];
  const deaf = runner.listen("work-asks", (work) => heard.push(work));
  const id = await start("script", "write it");
  turns[0].say({ type: "session", id: "s1" });
  turns[0].say({ type: "tool", id: "1", title: "read aideos_ask_owner.json", status: "in_progress" });
  assert.equal(state(id).now, "Thinking", "reading what a tool is for is not using it");
  runner.doing(id, "Drawing", "beat-04");
  assert.deepEqual([state(id).now, state(id).sceneId], ["Drawing", "beat-04"]);
  runner.ask(id, "Short or long?");
  assert.equal(runner.takeFile(id, "design/design.json"), null);
  await turns[0].end({});
  assert.equal(await freePlaces(), 3, "a question holds no place");
  const other = await start("flow", "move it");
  assert.equal(runner.takeFile(other, "design/design.json"), null, "and no file");
  runner.stop("work-asks", other);
  await settled();
  assert.deepEqual([state(id).state, state(id).question, runner.running(id)], ["needs_you", "Short or long?", null]);
  assert.ok(fs.existsSync(turns[0].options.scratch));

  assert.throws(() => runner.answer("work-asks", "nobody", "Short."), /no such work/);
  runner.answer("work-asks", id, "Short.");
  await settled();
  assert.deepEqual([turns[2].options.conversation?.session, turns[2].options.scratch], ["s1", turns[0].options.scratch]);
  assert.match(turns[2].options.prompt, /Short or long\?[^]*Short\./);
  await turns[2].end({});
  assert.ok(!fs.existsSync(turns[0].options.scratch), "its folder is removed at the end");
  assert.deepEqual(make().list("work-asks").find((work) => work.id === id)?.said?.map(({ text }) => text), ["Short."], "the owner's answer stays in the conversation, also after a restart");
  assert.deepEqual([...new Set(heard.map((work) => work[0].state))], ["waiting", "working", "needs_you", "done"]);
  deaf();
});

test("Team at work: a restarted Studio shows unfinished work as stopped, and somebody else on the film is named", async (t) => {
  const { make, turns, start, world, runner } = team(t, "work-again");
  const finished = await start("script", "write it");
  await turns[0].end({ output: "Written." });
  const open = await start("pictures", "draw it");
  world.busy = "Claude is answering in the chat of this film. The team can start afterwards.";
  await assert.rejects(runner.start("work-again", "flow", "move it"), /in the chat of this film/);

  const later = make().list("work-again");
  assert.deepEqual(later.map(({ id, state, result }) => [id, state, result]), [[finished, "done", "Written."], [open, "stopped", "The Studio was closed while this was not finished. What is in the film stays."]]);
  assert.equal(later[1].now, undefined);
});

test("Team at work: the Lead gives jobs, frees its place, and is called again with their notes; the owner is asked after the script and before the export", async (t) => {
  const { runner, turns, refused, start, state, teams } = team(t, "work-lead");
  await teams.save("work-lead", { team: { ...all({ agent: "claude" }), flow: { agent: "agy" } } });
  refused.set("agy", { message: "Gemini is not ticked.", alternatives: [] });
  const lead = await start("orchestrator", "Tell it for children.");
  turns[0].say({ type: "session", id: "lead-1" });
  await assert.rejects(runner.give(lead, "flow", "slower"), /Gemini is not ticked/, "the Lead is told why");
  const script = await runner.give(lead, "script", "simple words");
  await assert.rejects(runner.give(lead, "pictures", "bright"), /owner reads the script/);
  await turns[0].end({ output: "I gave the script." });
  assert.deepEqual([state(lead).state, state(lead).now, state(script.id).by, await freePlaces()], ["waiting", "Waiting for Words", lead, 2]);

  await turns[1].end({ output: "Ten short lines." });
  assert.deepEqual([state(lead).state, turns.length], ["needs_you", 2]);
  assert.match(state(lead).question!, /script is ready/);
  assert.throws(() => runner.agree("work-lead", lead, "other words"), /changed since you read them/);
  runner.agree("work-lead", lead, state(lead).script!.rev);
  await settled();
  assert.equal(turns[2].options.conversation?.session, "lead-1");
  assert.match(turns[2].options.prompt, /"script"[^]*\(done\)[^]*Ten short lines\.[^]*says yes/);

  await runner.give(lead, "pictures", "scene one");
  const second = await runner.give(lead, "pictures", "scene two");
  await turns[2].end({});
  await turns[3].end({ output: "One drawn." });
  assert.equal(state(lead).state, "waiting", "it is called once, when all are over");
  runner.stop("work-lead", second.id);
  await settled();
  assert.match(turns[5].options.prompt, /One drawn\.[^]*\(stopped\)/);
  assert.doesNotMatch(turns[5].options.prompt, /Ten short lines/, "a note is read once");
  await turns[5].end({ output: "Scene one is new." });
  assert.deepEqual([state(lead).state, state(lead).readyToExport, state(lead).result], ["needs_you", true, "Scene one is new."]);
  runner.answer("work-lead", lead, "Lovely.");
  await settled();
  await turns[6].end({ output: "Then it is finished." });
  assert.deepEqual([state(lead).state, state(lead).readyToExport], ["done", true], "it does not ask twice about the same film");
});

test("Team at work: a plain yes to the film ends the wish without calling the Lead again, and answers nothing else", async (t) => {
  const { runner, turns, start, state } = team(t, "work-yes");
  const lead = await start("orchestrator", "calmer");
  await runner.give(lead, "flow", "slower");
  await turns[1].end({});
  runner.ask(lead, "How slow?");
  await turns[0].end({});
  assert.throws(() => runner.agree("work-yes", lead), /not waiting for your yes/, "a question in words needs words");
  runner.answer("work-yes", lead, "Very.");
  await settled();
  await turns[2].end({ output: "It is slower." });
  assert.equal(state(lead).state, "needs_you");
  assert.equal(runner.agree("work-yes", lead).state, "done");
  await settled();
  assert.deepEqual([turns.length, state(lead).readyToExport, state(lead).result, state(lead).question], [3, true, "It is slower.", undefined]);
});

test("Team at work: when the Lead fails, its running jobs may end, waiting ones do not start, and the list says so", async (t) => {
  const { runner, turns, refused, start, state } = team(t, "work-lead-fails");
  const lead = await start("orchestrator", "calmer");
  const flow = await runner.give(lead, "flow", "slower"), pictures = await runner.give(lead, "pictures", "bright"), review = await runner.give(lead, "review", "look");
  await settled();
  refused.set("claude", { message: "Allowance empty.", alternatives: [] });
  await turns[2].end({ ok: false, stop: "error", hint: "Allowance empty.", alternatives: [] });
  assert.deepEqual([state(flow.id).state, state(pictures.id).state, state(review.id).state], ["working", "waiting", "waiting"]);
  await turns[0].end({ ok: false, stop: "error", output: "It broke." });
  assert.deepEqual([state(flow.id).state, state(pictures.id).state, state(review.id).state], ["working", "stopped", "stopped"]);
  assert.equal(state(lead).result, "It broke.\nStill at work: Movement. What they do stays in the film. Not started any more: Pictures and Check.");
  await turns[1].end({ output: "Slower." });
  assert.deepEqual([state(flow.id).state, state(lead).state, turns.length], ["done", "failed", 3]);
});

test("Team at work: with the owner's stops off the Lead goes on by itself and ends as ready to export; stopping it stops its jobs", async (t) => {
  const { runner, turns, start, state, teams } = team(t, "work-free");
  await teams.save("work-free", { stops: { afterScript: false, beforeExport: false } });
  const lead = await start("orchestrator", "make it");
  await runner.give(lead, "script", "write");
  await runner.give(lead, "pictures", "draw");
  await turns[1].end({ output: "Written." });
  await turns[0].end({});
  await turns[2].end({ output: "Drawn." });
  assert.equal(state(lead).state, "working");
  await turns[3].end({ output: "All done." });
  assert.deepEqual([state(lead).state, state(lead).readyToExport, state(lead).result], ["done", true, "All done."]);

  const next = await start("orchestrator", "again");
  const running = await runner.give(next, "flow", "move");
  await settled();
  await turns[4].end({});
  assert.equal(runner.stop("work-free", next), true);
  await settled();
  assert.deepEqual([state(next).state, state(running.id).state], ["stopped", "stopped"]);

  const greedy = await start("orchestrator", "too much");
  const asked = await Promise.allSettled(Array.from({ length: 14 }, () => runner.give(greedy, "review", "look")));
  assert.deepEqual([asked.filter(({ status }) => status === "fulfilled").length, runner.stopAll("work-free")], [12, 13]);
  await settled();
  assert.ok(runner.list("work-free").every((work) => work.state === "stopped" || work.state === "done"));
});

test("Team at work: what the owner writes while the Lead works is read at its next step, and the wish does not end before that", async (t) => {
  const { runner, turns, start, state } = team(t, "work-told");
  const lead = await start("orchestrator", "make it");
  assert.equal(runner.tell("work-told", "slower at the end", "m-one"), lead);
  assert.equal(runner.heard("work-told", lead, "m-one"), "unread");
  assert.equal(turns.length, 1, "no second Lead and no second turn beside the one that runs");

  await turns[0].end({ output: "Done." });
  assert.equal(state(lead).state, "working", "the Lead goes on instead of ending");
  assert.match(turns[1].options.prompt, /The owner wrote while the team was working:\nslower at the end/);
  assert.equal(runner.heard("work-told", lead, "m-one"), "read");

  await turns[1].end({ output: "Done." });
  assert.equal(state(lead).state, "done");
  assert.equal(runner.heard("work-told", lead, "m-one"), null);
  assert.equal(runner.tell("work-told", "one more", "m-two"), null, "no team is at the film any more");
});

test("Team at work: a check with no room on the disk waits, starts no agent meanwhile, and runs once there is room", async (t) => {
  let short: string | null = "The last check waits for space.";
  const { runner, turns, start, state } = team(t, "work-room", { roomShort: () => short, checkFilm: async () => ({ refused: "no room", shortOfRoom: true as const }) });
  writeFixtureFilm("work-room", loadFixtureFilm("fixture-canvas-a"));
  const lead = await start("orchestrator", "make it");
  assert.match(String(await runner.check(lead, "long")), /no room to draw it/);
  await turns[0].end({ output: "The film is made." });
  assert.deepEqual([state(lead).state, state(lead).now], ["waiting", "The last check waits for space."]);
  runner.reconsider();
  await settled();
  assert.equal(turns.length, 1, "no agent is started while there is still no room");

  short = null;
  runner.reconsider();
  await settled();
  assert.equal(state(lead).state, "working");
  assert.match(turns[1].options.prompt, /There is room on the disk again\. Check the film now\./);
});

test("Team at work: disk-low check refusal ends the running turn immediately, stops retry loops, and Check again spends no model time until room returns", async (t) => {
  const GB = 1024 ** 3;
  let freeBytes = Math.round(5.0 * GB);
  let checkCalls = 0;
  const fakeStatfs = () => ({ bsize: 4096, bavail: Math.floor(freeBytes / 4096) });
  const { lastCheckWaitsSentence } = await import("../diskRoom");
  const { runner, turns, start, state } = team(t, "work-room-stop", {
    roomShort: () => lastCheckWaitsSentence(60, fakeStatfs),
    checkFilm: async () => {
      checkCalls += 1;
      // Simulate disk dropping below the 3 GiB reserve during the check.
      freeBytes = Math.round(2.6 * GB);
      return {
        refused: "The film was not drawn: this Mac has 2.6 GB of free space, and the drawing with a safe rest needs 3.2 GB. Free some space and try again.",
        shortOfRoom: true as const,
      };
    },
  });
  writeFixtureFilm("work-room-stop", loadFixtureFilm("fixture-canvas-a"));
  const lead = await start("orchestrator", "make it");
  assert.equal(turns.length, 1);

  // Mid-render refusal must abort the running turn immediately without waiting for the model to end its own turn.
  await runner.check(lead, "long");
  const idle = await Promise.race([
    runner.whenIdle().then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 200)),
  ]);
  assert.equal(idle, true, "disk-low refusal must end the running turn immediately");
  assert.equal(checkCalls, 1);

  // A second check call must never run checkFilm again.
  await runner.check(lead, "long");
  assert.equal(checkCalls, 1);

  const waiting = state(lead);
  assert.equal(waiting.state, "waiting");
  assert.equal(waiting.needsRoom, true);
  assert.ok(waiting.now, "shows a plain sentence");
  assert.match(waiting.now!, /\d+\.\d GB/, "names how much space is missing");
  assert.match(waiting.now!, /film is safe/i, "reassures the owner that the film is safe");
  assert.doesNotMatch(waiting.now!, /\.\s+[A-Z]/, "one plain sentence only");

  // Clicking Check again while disk is still too full updates the missing space and spends zero model time.
  freeBytes = Math.round(2.9 * GB);
  const stillShort = runner.checkAgain("work-room-stop", lead);
  await settled();
  assert.equal(turns.length, 1, "model is not asked again while disk is still short");
  assert.equal(stillShort.state, "waiting");
  assert.equal(stillShort.needsRoom, true);
  assert.notEqual(stillShort.now, waiting.now, "missing-space figure reflects current free space");

  // Once space is freed, Check again resumes the check.
  freeBytes = Math.round(5.0 * GB);
  const resumed = runner.checkAgain("work-room-stop", lead);
  await settled();
  assert.equal(resumed.needsRoom, undefined);
  assert.equal(state(lead).state, "working");
  assert.equal(turns.length, 2);
  assert.match(turns[1].options.prompt, /There is room on the disk again\. Check the film now\./);

  // If disk is already short before the next check even starts, judge refuses immediately without calling checkFilm.
  freeBytes = Math.round(2.6 * GB);
  await runner.check(lead, "long");
  const idle2 = await Promise.race([
    runner.whenIdle().then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 200)),
  ]);
  assert.equal(idle2, true, "pre-check disk shortage must also end the turn immediately");
  assert.equal(checkCalls, 1, "renderer is not started when disk is already too full");
  assert.equal(state(lead).state, "waiting");
  assert.equal(state(lead).needsRoom, true);
});

test("Team at work: live official token usage updates per job without double-counting and persists in work.json", async (t) => {
  const { runner, turns, start, state, make } = team(t, "work-usage");
  const lead = await start("orchestrator", "make it");
  assert.equal(state(lead).usage, undefined);

  // Mid-turn snapshots replace each other within the same turn (no double-counting).
  turns[0].say({ type: "usage", usage: { total: 400 } });
  assert.deepEqual(state(lead).usage, { total: 400 });
  turns[0].say({ type: "usage", usage: { read: 1000, written: 120, thinking: 300, total: 1420 } });
  assert.deepEqual(state(lead).usage, { read: 1000, written: 120, thinking: 300, total: 1420 });

  // Hand off a child job with its own reported usage while Lead finishes turn 1.
  const picturesJob = await runner.give(lead, "pictures", "draw scene");
  turns[1].say({ type: "usage", usage: { read: 600, written: 90 } });
  await turns[0].end({ output: "Waiting on Pictures.", usage: { read: 1000, written: 120, thinking: 300, total: 1420 } });
  await turns[1].end({ output: "Pictures done.", usage: { read: 600, written: 90 } });
  assert.deepEqual(state(picturesJob.id).usage, { read: 600, written: 90 });

  // Lead's second turn adds onto turn 1 cleanly.
  assert.equal(turns.length, 3);
  turns[2].say({ type: "usage", usage: { read: 500, written: 80, total: 580 } });
  assert.deepEqual(state(lead).usage, { read: 1500, written: 200, thinking: 300, total: 2000 });
  await turns[2].end({ output: "All done.", usage: { read: 500, written: 80, total: 580 } });
  assert.deepEqual(state(lead).usage, { read: 1500, written: 200, thinking: 300, total: 2000 });

  // Restarting TeamRunner reloads persisted usage from work.json.
  const reloaded = make().list("work-usage");
  assert.deepEqual(reloaded.find((w) => w.id === lead)?.usage, { read: 1500, written: 200, thinking: 300, total: 2000 });
  assert.deepEqual(reloaded.find((w) => w.id === picturesJob.id)?.usage, { read: 600, written: 90 });
});
