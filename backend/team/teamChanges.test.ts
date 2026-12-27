/**
 * File Description: Tests for what a team changes in a film, with two jobs at work at once: each job's change is taken back alone or with the Lead's whole wish, an edit of the owner is never lost, a design no build has used does not stay behind, and a job that must wait for another one is told so. Real tools over HTTP, a stand-in maker.
 * Inputs and outputs: jobs on a copy of a designed film -> assertions on the film's files, the work list and the answers.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { DEFAULT_CAPTION_PLACEMENT_BY_FORMAT } from "../../src/dl/captionPlacement";
import { readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { sendMessage, undoMessage } from "../studioChat/chat";
import { readConversation, takeSnapshot, writeConversation } from "../studioChat/store";
import { designedFilm, filesOf } from "../testSupport/designedFilm";
import { teamDesk } from "../testSupport/teamDesk";
import { teamRunner } from "./studioTeam";

interface Design { accent?: string; camera: Array<{ at: string; zoom?: number }> }
const CHIP = "visuals/chip.svg";

// A designed film with a team, and the changes two jobs make in these tests: one redraws the chip, the other moves the camera and builds.
async function desk(t: test.TestContext) {
  const { film, pkg } = designedFilm(t);
  const team = await teamDesk(t, film);
  const read = (rel: string) => fs.readFileSync(path.join(pkg, rel), "utf8");
  type Job = Awaited<ReturnType<typeof team.give>>;
  const redraw = async (job: Job, mark = "redrawn") => {
    const answer = await job.call("aideos_change_file", { filmId: film, path: CHIP, changes: [{ old: "</svg>", new: `<!-- ${mark} --></svg>` }] });
    assert.equal(answer.isError, false, answer.text);
  };
  const moveCamera = async (job: Job, zoom = 1.06) => {
    const design = JSON.parse(read("design/design.json")) as Design;
    design.camera[2].zoom = zoom;
    assert.equal((await job.call("aideos_write_file", { filmId: film, path: "design/design.json", content: JSON.stringify(design, null, 2) })).isError, false);
    const built = await job.call("aideos_design_build", { filmId: film });
    assert.match(built.text, /PASS/);
  };
  const end = async (job: Job) => {
    job.turn.end("Done.");
    return (await team.until((all) => all.some(({ id, state }) => id === job.work.id && state !== "working"))).find(({ id }) => id === job.work.id)!;
  };
  const stored = () => readStoredFilm(film)!;
  const zoomed = () => stored().film.scene!.camera!.keyframes.some(({ zoom }) => zoom === 1.06);
  // The owner saves something of their own.
  const save = (change: object) => writeFilm(film, { ...stored().film, ...change }, { owner: true, baseRev: stored().rev });
  return { ...team, film, pkg, read, redraw, moveCamera, end, stored, zoomed, save };
}

test("two jobs at once: each is taken back alone, and in the end the film is as it was, byte for byte", async (t) => {
  const { pkg, give, redraw, moveCamera, end, post, read, zoomed } = await desk(t);
  const before = filesOf(pkg);
  const pictures = await give("pictures", "redraw the chip"), flow = await give("flow", "come closer");
  await redraw(pictures);
  await moveCamera(flow);
  await redraw(pictures, "and again");
  assert.match((await post(`work/${flow.work.id}/undo`)).body.error, /team is working on this film now/);
  const [drawn, moved] = [await end(pictures), await end(flow)];
  assert.ok(drawn.change && moved.change);

  assert.equal((await post(`work/${pictures.work.id}/undo`)).body.work.change.undone, true);
  assert.equal(read(CHIP), Buffer.from(before[CHIP], "base64").toString());
  assert.equal(zoomed(), true, "the other job's change stays");
  assert.equal((await post(`work/${flow.work.id}/undo`)).status, 200);
  assert.deepEqual(filesOf(pkg), { ...before, "work.json": filesOf(pkg)["work.json"] });
  assert.match((await post(`work/${flow.work.id}/undo`)).body.error, /nothing to take back/);
});

test("the Lead's whole wish is taken back at once, and what the owner edited meanwhile stays", async (t) => {
  const { film, give, redraw, moveCamera, end, post, read, zoomed, save, stored, until, turns, runner } = await desk(t);
  const chip = read(CHIP), camera = stored().film.scene!.camera;
  const lead = await give(undefined, "calmer");
  const jobs = [];
  for (const job of ["pictures", "flow"] as const) {
    const { id } = await runner.give(lead.work.id, job, job);
    await until((all) => all.some((one) => one.id === id && one.state === "working"));
    const turn = turns.find(({ mcpUrl }) => mcpUrl.endsWith(id))!;
    jobs.push({ work: runner.given(lead.work.id, id)!, turn, call: turn.call });
  }
  const [pictures, flow] = jobs;
  await redraw(pictures);
  save({ title: "Saved between the two" });
  await moveCamera(flow);
  await end(pictures);
  await end(flow);
  lead.turn.end("All given.");
  await until((all) => all[0].state === "working" && turns.length === 4);
  turns[3].end("Finished.");
  await until((all) => all[0].state === "needs_you");
  save({ accent: "#123456" });

  const { status, body } = await post(`work/${lead.work.id}/undo`);
  assert.equal(status, 200, body.error);
  assert.equal(read(CHIP), chip);
  assert.equal(zoomed(), false);
  assert.deepEqual(stored().film.scene!.camera, camera);
  assert.deepEqual([stored().film.title, stored().film.accent], ["Saved between the two", "#123456"]);
  assert.deepEqual(runner.list(film).map(({ change }) => change?.undone), [true, true, true]);
});

test("a caption place the team moved goes back, although the owner changed the title since", async (t) => {
  const { film, give, end, post, runner, stored, save } = await desk(t);
  const place = stored().film.captionPlacement;
  const flow = await give("flow", "captions lower");
  const moved = { ...DEFAULT_CAPTION_PLACEMENT_BY_FORMAT.long, y: 0.5 };
  await runner.change(flow.work.id, "aideos_edit_film", () => writeFilm(film, { ...stored().film, captionPlacement: { ...place, long: moved } }, { owner: false, agentEdit: true, baseRev: stored().rev }), () => false);
  assert.equal(stored().film.captionPlacement?.long?.y, 0.5);
  await end(flow);
  save({ title: "Another title" });
  assert.equal((await post(`work/${flow.work.id}/undo`)).status, 200);
  assert.deepEqual([stored().film.captionPlacement, stored().film.title], [place, "Another title"]);
});

test("where the owner changed the same thing, nothing is taken back and that thing is named", async (t) => {
  const { pkg, give, redraw, moveCamera, end, post } = await desk(t);
  const pictures = await give("pictures", "redraw the chip"), flow = await give("flow", "come closer");
  await redraw(pictures);
  await moveCamera(flow);
  await end(pictures);
  await end(flow);
  const file = path.join(pkg, CHIP);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("</svg>", "<!-- the owner's --></svg>"));
  const now = filesOf(pkg);
  const refused = await post(`work/${pictures.work.id}/undo`);
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /Nothing was taken back[^]*the drawing "chip"/);
  assert.deepEqual(filesOf(pkg), now);
  assert.equal((await post(`work/${flow.work.id}/undo`)).status, 200, "the other job is not in the way");
  assert.match(fs.readFileSync(file, "utf8"), /redrawn[^]*the owner's/);
});

test("an edit of the same thing in the middle of a job is remembered: that job is not taken back over it", async (t) => {
  const { pkg, give, redraw, end, post } = await desk(t);
  const pictures = await give("pictures", "redraw the chip");
  await redraw(pictures);
  const file = path.join(pkg, CHIP);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("redrawn", "the owner's"));
  await redraw(pictures, "more");
  assert.deepEqual((await end(pictures)).change?.blocked, ['the drawing "chip"']);
  assert.match((await post(`work/${pictures.work.id}/undo`)).body.error, /the drawing "chip"/);
  assert.match(fs.readFileSync(file, "utf8"), /the owner's[^]*more/);
});

test("a design no build has used goes back when its job is stopped, fails or ends; new drawings stay for the next job", async (t) => {
  const { film, give, end, post, read, until } = await desk(t);
  const design = read("design/design.json");
  const bad = design.replace('"at": "beat-03"', '"at": "no-such-beat"');
  const write = (job: Awaited<ReturnType<typeof give>>, rel: string, content: string) => job.call("aideos_write_file", { filmId: film, path: rel, content });

  const stopped = await give("flow", "stop me");
  await write(stopped, "design/design.json", bad);
  await post(`work/${stopped.work.id}/stop`);
  await until((all) => all[0].state === "stopped");
  assert.equal(read("design/design.json"), design);

  const failing = await give("flow", "build it");
  await write(failing, "design/design.json", bad);
  assert.match((await failing.call("aideos_design_build", { filmId: film })).text, /FAIL[^]*were taken back/);
  assert.equal(read("design/design.json"), design);
  await end(failing);

  const forgetful = await give("pictures", "forget the build");
  await write(forgetful, "visuals/boat.svg", "<svg/>");
  await write(forgetful, "design/design.json", bad);
  assert.match((await end(forgetful)).result!, /taken back/, "whoever goes on is told");
  assert.equal(read("design/design.json"), design);
  assert.equal(read("visuals/boat.svg"), "<svg/>");
});

test("a film that is deleted while its team works stops nothing else", async (t) => {
  const { pkg, give, redraw, until, post } = await desk(t);
  const pictures = await give("pictures", "redraw the chip");
  await redraw(pictures);
  t.mock.method(console, "error", () => {});
  fs.rmSync(pkg, { recursive: true, force: true });
  pictures.turn.end("Done.");
  assert.notEqual((await until(([one]) => one.state !== "working"))[0].state, "working");
  assert.equal((await post(`work/${pictures.work.id}/undo`)).status, 404);
});

test("only one job at a time changes a film, and the other is told to wait; another film goes on", async (t) => {
  const { film, give, runner, read } = await desk(t);
  const other = await teamDesk(t, `${film}-other`);
  const elsewhere = await other.give("pictures", "somewhere else");
  const flow = await give("flow", "a long build"), pictures = await give("pictures", "redraw the chip");
  const chip = read(CHIP);
  let ready = (): void => {};
  const long = runner.change(flow.work.id, "aideos_design_build", () => new Promise<void>((resolve) => { ready = resolve; }), () => false);
  await new Promise((resolve) => setImmediate(resolve));

  const change = { filmId: film, path: CHIP, changes: [{ old: "</svg>", new: "<!-- now --></svg>" }] };
  const waits = await pictures.call("aideos_change_file", change);
  assert.deepEqual([waits.isError, /^Wait: the flow job is changing the film right now/.test(waits.text)], [false, true], waits.text);
  assert.equal(read(CHIP), chip);
  assert.equal((await elsewhere.call("aideos_write_file", { filmId: `${film}-other`, path: "visuals/query.svg", content: "<svg/>" })).text.startsWith("Wait"), false);

  const soon = pictures.call("aideos_change_file", change);
  ready();
  await long;
  assert.match((await soon).text, /^Changed 1 place/, "it goes on as soon as the other one is ready");
});

test("the chat leaves a film to its team while they work, and its Undo does not take a team's later change along", async (t) => {
  const { film } = designedFilm(t);
  const team = teamRunner();
  const working = t.mock.method(team, "workingOn", () => "The team is working on this film now: Flow (Gemini).");
  const chat = { chatAgent: () => ({ agent: "claude" }), hasAsyncDecide: () => false } as unknown as Parameters<typeof sendMessage>[2];
  assert.throws(() => sendMessage(film, { id: "m-team-1", text: "faster", pictures: [] }, chat), /working on this film now: Flow \(Gemini\)\. Do this when they are ready/);
  assert.equal(readConversation(film).messages.length, 0, "the message is not taken");
  working.mock.restore();

  const { rev } = readStoredFilm(film)!;
  writeConversation(film, { version: 1, messages: [{ id: "m-1", at: "2026-12-27T01:00:00Z", endedAt: "2026-12-27T01:01:00Z", text: "x", pictures: [], state: "answered", change: { title: "Scene 1", fromSec: 0, toSec: 1, afterRev: rev } }] });
  takeSnapshot(film, "m-1");
  t.mock.method(team, "list", () => [{ id: "w", job: "pictures", seat: { agent: "claude" }, state: "done", what: "", endedAt: "2026-12-27T02:00:00Z", change: { title: "Scene 2", fromSec: 1, toSec: 2 } }]);
  assert.throws(() => undoMessage(film, "m-1"), /changed again after this/);
});
