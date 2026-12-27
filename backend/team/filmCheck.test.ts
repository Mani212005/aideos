/**
 * File Description: Tests for the whole check of a film in the hands of its team: the review has it drawn only when the cheap look is clean, sees how far it is, gets the faults, and says what the stills show; three checks for one wish, one at a time, never beside an export of the owner, and none of a film that changed since. Real tools over HTTP; the drawing itself is a stand-in, or the real program where nothing has to be drawn.
 * Inputs and outputs: review jobs on a small film -> assertions on the answers, the work list and what is stopped.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createExportJobs } from "../exportJobs";
import { checkFilm, type CheckOrder, type CheckOutcome } from "../filmCheck/studioCheck";
import { checkFilmDesignById } from "../designCheck/designCheck";
import { readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { designedFilm } from "../testSupport/designedFilm";
import { teamDesk } from "../testSupport/teamDesk";
import { loadWork } from "./workStore";

const NONE = { file: "/nowhere.jpg", seconds: [] };

// A desk whose film is drawn when the test says so.
async function desk(t: test.TestContext, film: string) {
  const drawn: Array<{ order: CheckOrder; end: (outcome: CheckOutcome) => void }> = [];
  const draw = (order: CheckOrder) => new Promise<CheckOutcome>((resolve) => {
    order.signal.addEventListener("abort", () => resolve({ refused: "stopped" }), { once: true });
    drawn.push({ order, end: resolve });
  });
  const team = await teamDesk(t, film, { checkFilm: draw, checkWaitMs: 30 });
  assert.deepEqual(checkFilmDesignById(film).findings.filter(({ severity }) => severity === "error"), [], "the small film has no cheap faults");
  return { ...team, drawn };
}

test("the review sees how far the check is, gets the faults, and says what the stills show; it stays in the work list", async (t) => {
  const filmId = "check-one", { folder, give, runner, drawn, until } = await desk(t, filmId);
  const flow = await give("flow", "x");
  assert.match((await flow.call("aideos_check_film", { filmId })).text, /not found/);
  const { work, call, turn } = await give("review", "check all of it");
  assert.match((await call("aideos_note_stills", { filmId, faults: [] })).text, /no check of the film/);
  assert.match((await call("aideos_check_film", { filmId })).text, /being checked: 0 %/);
  drawn[0].order.onPercent(41);
  assert.match((await call("aideos_check_film", { filmId })).text, /being checked: 41 %/);
  assert.equal(runner.list(filmId)[1].now, "Checking the film, 41 %");
  assert.equal(drawn.length, 1, "asking again draws nothing again");
  const sheet = path.join(folder, "sheet.jpg");
  fs.writeFileSync(sheet, "picture");
  drawn[0].end({ faults: ["captions: cut off at 0:12"], sheet: { file: sheet, seconds: [2, 7.5] } });
  assert.match((await call("aideos_check_film", { filmId })).text, /captions: cut off at 0:12[^]*these seconds, row by row: 2, 7\.5\./);
  assert.equal(runner.list(filmId)[1].now, "Reading what the check found");
  assert.match((await call("aideos_note_stills", { filmId, faults: [{ atSec: 4, what: "text over the lamp" }] })).text, /2 faults are open/);
  await call("aideos_check_film", { filmId });
  assert.equal(drawn.length, 1, "the same film is not drawn twice");
  turn.end("Two faults.");
  await until((all) => all[1].state === "done");
  const kept = loadWork(folder, "later").find(({ id }) => id === work.id)!.check!;
  assert.deepEqual([kept.state, kept.passed, kept.looked, kept.faults], ["done", false, true, ["captions: cut off at 0:12", "Second 4: text over the lamp"]]);

  const { film, rev } = readStoredFilm(filmId)!;
  writeFilm(filmId, { ...film, title: "Another title" }, { owner: true, baseRev: rev });
  assert.equal(runner.list(filmId)[1].check?.state, "old");
});

test("a film without faults passes only after somebody looked at the stills; one that changed meanwhile was not checked", async (t) => {
  const filmId = "check-clean", { give, runner, drawn } = await desk(t, filmId);
  const { call } = await give("review", "check");
  await call("aideos_check_film", { filmId, format: "long" });
  drawn[0].end({ faults: [], sheet: NONE });
  assert.match((await call("aideos_check_film", { filmId })).text, /tools found nothing/);
  assert.equal(runner.list(filmId)[0].check?.passed, false);
  assert.match((await call("aideos_note_stills", { filmId, faults: [] })).text, /passes the check/);
  assert.equal(runner.list(filmId)[0].check?.passed, true);

  const { film, rev } = readStoredFilm(filmId)!;
  writeFilm(filmId, { ...film, title: "One" }, { owner: true, baseRev: rev });
  await call("aideos_check_film", { filmId });
  const now = readStoredFilm(filmId)!;
  writeFilm(filmId, { ...now.film, title: "Two" }, { owner: true, baseRev: now.rev });
  drawn[1].end({ faults: [], sheet: NONE });
  assert.match((await call("aideos_note_stills", { filmId, faults: [] })).text, /no check of the film as it is now/);
});

test("three checks for one wish, counted over all its reviews; what was not carried out does not count, and the owner's answer gives three more", async (t) => {
  const filmId = "check-three", { give, runner, drawn, until, turns, post } = await desk(t, filmId);
  const lead = await give(undefined, "much is new");
  // Has a review of the Lead check the film once, after a change so there is something to check.
  const review = async () => {
    const { film, rev } = readStoredFilm(filmId)!;
    writeFilm(filmId, { ...film, title: `Change ${rev}` }, { owner: true, baseRev: rev });
    const { id } = await runner.give(lead.work.id, "review", "check");
    await until((all) => all.some((one) => one.id === id && one.state === "working"));
    const turn = turns.find(({ mcpUrl }) => mcpUrl.endsWith(id))!, before = drawn.length;
    const answer = await turn.call("aideos_check_film", { filmId });
    return { answer, turn, end: async (outcome: CheckOutcome) => {
      drawn[before].end(outcome);
      const last = await turn.call("aideos_check_film", { filmId });
      turn.end("Checked.");
      await until((all) => all.some((one) => one.id === id && one.state === "done"));
      return last;
    } };
  };
  assert.match((await (await review()).end({ refused: "The owner is exporting" })).text, /being checked|exporting/);
  for (let i = 0; i < 3; i++) await (await review()).end({ faults: ["x"], sheet: NONE });
  const fourth = await review();
  assert.match(fourth.answer.text, /checked 3 times for this wish/);
  fourth.turn.end("Stopped.");
  runner.ask(lead.work.id, "One fault is open at second 12. Shall I go on?");
  lead.turn.end("");
  await until((all) => all[0].state === "needs_you");
  await post(`work/${lead.work.id}/answer`, { text: "Yes." });
  await until((all) => all[0].state === "working");
  assert.match((await review()).answer.text, /being checked/);
});

test("Stop ends a check at once", async (t) => {
  const filmId = "check-stop", { give, runner, drawn } = await desk(t, filmId);
  const { work, call } = await give("review", "check");
  await call("aideos_check_film", { filmId });
  runner.stop(filmId, work.id);
  assert.equal(drawn[0].order.signal.aborted, true);
  await runner.whenIdle();
  assert.deepEqual([runner.list(filmId)[0].state, runner.list(filmId)[0].check], ["stopped", undefined]);
});

test("a film with faults that show without drawing it is not drawn", async (t) => {
  const { film: filmId, pkg } = designedFilm(t);
  let draws = 0;
  const { give } = await teamDesk(t, filmId, { checkFilm: async () => { draws++; return { faults: [], sheet: NONE }; } });
  fs.rmSync(path.join(pkg, "visuals/chip.svg"));
  const { call } = await give("review", "check");
  const answer = await call("aideos_check_film", { filmId });
  assert.match(answer.text, /Nothing was drawn yet[^]*chip/);
  assert.equal(draws, 0);
});

test("the real program: an export of the owner goes first and ends a check that runs", async (t) => {
  const filmId = "check-real", { folder } = await teamDesk(t, filmId);
  const order = (signal = new AbortController().signal): CheckOrder => ({ film: filmId, format: "long", round: 1, signal, onPercent: () => {} });
  let finish = (): void => {};
  const renderer = () => ({ checkDiskBudget: async () => {}, render: () => new Promise<void>((_, fail) => { finish = () => fail(new Error("over")); }) });
  const jobs = createExportJobs({ renderer, services: { checkDeliverable: () => {}, checkBroll: () => {}, retimeAudio: () => {}, checkFinished: () => null } });
  const start = () => jobs.start({ film: readStoredFilm(filmId)!.film, filmId, format: "long", filmTitle: "x", fps: 30, durationInFrames: 1, filename: "x.mp4", outPath: path.join(folder, "x.mp4") }).job;
  const running = checkFilm(order());
  assert.deepEqual(await checkFilm(order()), { refused: "Another film is being checked now, and only one can be drawn at a time. Call this again later." });
  const { id } = start();
  assert.match(((await running) as { refused: string }).refused, /owner is exporting/);
  assert.match(((await checkFilm(order())) as { refused: string }).refused, /owner is exporting/);
  finish();
  await jobs.cancel(id);
  // This film has no music and no end card, so it is refused before anything is drawn, and the reason comes back.
  assert.match(((await checkFilm(order())) as { refused: string }).refused, /^The film could not be checked: ./);
  assert.equal(fs.existsSync(path.join(folder, "renders")), false, "nothing lies where the owner's videos are");
});
