/**
 * File Description: Tests for the whole check of a film in the hands of its team: the review has it drawn only when the cheap look is clean, sees how far it is, gets the faults, and says what the stills show; three checks for one wish, one at a time, waiting while the owner exports, and none of a film that changed since. A fault seen once stays open until it is seen to be gone or the owner leaves it. Real tools over HTTP; the drawing itself is a stand-in, or the real program where nothing has to be drawn.
 * Inputs and outputs: review jobs on a small film -> assertions on the answers, the work list and what is stopped.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { createExportJobs } from "../exportJobs";
import { checkFilm, type CheckOrder, type CheckOutcome } from "../filmCheck/studioCheck";
import { checkFilmDesignById } from "../designCheck/designCheck";
import { readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { sharedPreviewEngine } from "../preview/previewRoutes";
import { designedFilm } from "../testSupport/designedFilm";
import { teamDesk } from "../testSupport/teamDesk";
import { loadWork } from "./workStore";

// The renderer that draws the places of earlier faults runs until it is closed, and this process with it.
after(() => sharedPreviewEngine().close());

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
  await until((all) => all[1].now === "Reading what the check found");
  assert.match((await call("aideos_check_film", { filmId })).text, /captions: cut off at 0:12[^]*these seconds, row by row: 2, 7\.5\./);
  assert.match((await call("aideos_note_stills", { filmId, faults: [{ atSec: 4, what: "text over the lamp" }] })).text, /2 faults are open/);
  await call("aideos_check_film", { filmId });
  assert.equal(drawn.length, 1, "the same film is not drawn twice");
  turn.end("Two faults.");
  await until((all) => all[1].state === "done");
  const kept = loadWork(folder, "later").find(({ id }) => id === work.id)!.check!;
  assert.deepEqual([kept.state, kept.passed, kept.looked, kept.faults], ["done", false, true, ["captions: cut off at 0:12", "Second 4: text over the lamp (fault 1)"]]);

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
  const filmId = "check-three", { give, giveFor, runner, drawn, until, post } = await desk(t, filmId);
  const lead = await give(undefined, "much is new");
  // Has a review of the Lead check the film once, after a change so there is something to check.
  const review = async () => {
    const { film, rev } = readStoredFilm(filmId)!;
    writeFilm(filmId, { ...film, title: `Change ${rev}` }, { owner: true, baseRev: rev });
    const { work: { id }, turn } = await giveFor(lead, "review", "check"), before = drawn.length;
    const answer = await turn.call("aideos_check_film", { filmId });
    return { answer, turn, end: async (outcome: CheckOutcome) => {
      drawn[before].end(outcome);
      const last = await turn.call("aideos_check_film", { filmId });
      turn.end("Checked.");
      await until((all) => all.some((one) => one.id === id && one.state === "done"));
      return last;
    } };
  };
  assert.match((await (await review()).end({ refused: "The owner is exporting" })).text, /being checked: 0 %/);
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

test("the Lead is told every fault of the check, also when the review's note is too long to be handed on whole", async (t) => {
  const filmId = "check-handed-on", { give, giveFor, drawn, until, turns } = await desk(t, filmId);
  const lead = await give(undefined, "check it");
  const { work: { id }, turn: review } = await giveFor(lead, "review", "check all of it");
  lead.turn.end("Given.");
  await review.call("aideos_check_film", { filmId });
  drawn[0].end({ faults: ["captions: cut off at 0:12"], sheet: NONE });
  await review.call("aideos_check_film", { filmId });
  await review.call("aideos_note_stills", { filmId, faults: [{ atSec: 6.6, what: "a line is cut off at both edges" }] });
  review.end(["Fault 1, the worst: a line is cut off.", ...Array.from({ length: 7 }, (_, i) => `Remark ${i}.`)].join("\n\n"));
  const calls = () => turns.filter(({ mcpUrl }) => mcpUrl.endsWith(lead.work.id));
  await until(() => calls().length === 2);
  assert.match(calls()[1].prompt, /- captions: cut off at 0:12\n- Second 6\.6: a line is cut off at both edges/);
  assert.match(calls()[1].prompt, /Fault 1, the worst/, "empty lines do not push the start of a short note out");
  assert.match((await calls()[1].call("aideos_job_result", { filmId, id })).text, /- Second 6\.6: a line is cut off at both edges/);
});

test("after a review ends, the Lead is told how many full checks were used and how many remain", async (t) => {
  const filmId = "check-budget-note", { give, giveFor, drawn, until, turns } = await desk(t, filmId);
  const lead = await give(undefined, "make and check it");
  // First review finishes without running a full check (e.g. stopped early on cheap look).
  const firstReview = await giveFor(lead, "review", "check all of it");
  lead.turn.end("Given.");
  firstReview.turn.end("Cheap look found a missing picture.");
  const leadCalls = () => turns.filter(({ mcpUrl }) => mcpUrl.endsWith(lead.work.id));
  await until(() => leadCalls().length === 2);
  assert.match(leadCalls()[1].prompt, /Full film checks used so far: 0 of 3 \(3 remaining\)/);

  // Second review completes one full check; Lead sees 1 of 3 used (2 remaining).
  const secondReview = await giveFor(lead, "review", "check all of it again");
  leadCalls()[1].end("Given again.");
  await secondReview.turn.call("aideos_check_film", { filmId });
  drawn[0].end({ faults: [], sheet: NONE });
  await secondReview.turn.call("aideos_check_film", { filmId });
  await secondReview.turn.call("aideos_note_stills", { filmId, faults: [] });
  secondReview.turn.end("Clean.");
  await until(() => leadCalls().length === 3);
  assert.match(leadCalls()[2].prompt, /Full film checks used so far: 1 of 3 \(2 remaining\)/);
});

test("a fault seen earlier in a wish stays open until a check of the changed film sees it gone, whatever else the check says", async (t) => {
  const filmId = "check-again", { give, giveFor, runner, drawn, until } = await desk(t, filmId);
  const lead = await give(undefined, "check it");
  // Has the Lead give a review that checks the film; returns what the check told it.
  const review = async () => {
    const { work: { id }, turn } = await giveFor(lead, "review", "check"), before = drawn.length;
    await turn.call("aideos_check_film", { filmId });
    drawn[before].end({ faults: [], sheet: NONE });
    const told = (await turn.call("aideos_check_film", { filmId })).text;
    const note = async (answer: object) => {
      const { text } = await turn.call("aideos_note_stills", { filmId, faults: [], ...answer });
      return { text, check: runner.list(filmId).find((one) => one.id === id)!.check! };
    };
    return { told, note, end: async () => { turn.end("Checked."); await until((all) => all.some((one) => one.id === id && one.state === "done")); } };
  };
  const first = await review();
  assert.equal((await first.note({ faults: [{ atSec: 6.6, what: "a line is cut off" }, { atSec: 9, what: "an empty picture" }] })).check.passed, false);
  await first.end();

  const second = await review();
  assert.match(second.told, /- Second 6\.6: a line is cut off \(fault 1\)\n- Second 9: an empty picture \(fault 2\)/);
  const silent = await second.note({});
  assert.equal(silent.check.passed, false, "a fault without an answer is open");
  assert.match(silent.check.faults.join("\n"), /fault 1\), seen earlier and nobody has said/);
  const same = await second.note({ earlier: [{ fault: 1, now: "gone" }, { fault: 2, now: "gone" }] });
  assert.match(same.text, /1 and 2 cannot be gone: the film is the same/);
  assert.equal(same.check.passed, false);
  await second.end();

  const { film, rev } = readStoredFilm(filmId)!;
  writeFilm(filmId, { ...film, title: "Repaired" }, { owner: true, baseRev: rev });
  const third = await review();
  const half = await third.note({ earlier: [{ fault: 1, now: "gone" }, { fault: 2, now: "still there" }] });
  assert.deepEqual([half.check.passed, half.check.faults], [false, ["Second 9: an empty picture (fault 2), still there"]]);
  await third.end();
});

test("only an answer of the owner to a question that names a fault leaves it as it is", async (t) => {
  const filmId = "check-left", { give, drawn, until, runner, post, turns } = await desk(t, filmId);
  const { work, call, turn } = await give("review", "check");
  await call("aideos_check_film", { filmId });
  drawn[0].end({ faults: [], sheet: NONE });
  await call("aideos_check_film", { filmId });
  await call("aideos_note_stills", { filmId, faults: [{ atSec: 4, what: "small letters" }] });
  assert.match((await call("aideos_ask_owner", { filmId, question: "May it stay?", mayStay: [7] })).text, /no open fault 7/);
  // Asks the owner, gives their answer, and says what the film's next check finds open.
  const asked = async (from: typeof turn, mayStay: number[], text: string) => {
    await from.call("aideos_ask_owner", { filmId, question: "What shall we do?", mayStay });
    from.end("");
    const question = (await until((all) => all[0].state === "needs_you"))[0].question!;
    await post(`work/${work.id}/answer`, { text });
    await until((all) => all[0].state === "working");
    return question;
  };
  const now = () => turns.filter(({ mcpUrl }) => mcpUrl.endsWith(work.id)).slice(-1)[0];
  const open = () => runner.list(filmId)[0].check!.faults.length;
  assert.doesNotMatch(await asked(turn, [], "Leave them."), /fault 1/);
  await now().call("aideos_note_stills", { filmId, faults: [] });
  assert.equal(open(), 1, "a question that names no fault leaves none");
  assert.match(await asked(now(), [1], "Do what you think is right."), /Second 4: small letters \(fault 1\)/);
  assert.match(now().prompt, /did not leave these/);
  await now().call("aideos_note_stills", { filmId, faults: [] });
  assert.equal(open(), 1, "a general answer leaves none");
  await asked(now(), [1], "Leave them.");
  assert.match((await now().call("aideos_note_stills", { filmId, faults: [] })).text, /passes the check/);
});

test("a fault from the cheap look is asked for by the first check of the whole film", async (t) => {
  const filmId = "check-cheap-look", { give, drawn } = await desk(t, filmId);
  const { call } = await give("review", "look");
  assert.match((await call("aideos_note_stills", { filmId, faults: [{ atSec: 5, what: "cut off" }], format: "long" })).text, /Noted for the next check/);
  await call("aideos_check_film", { filmId });
  drawn[0].end({ faults: [], sheet: NONE });
  assert.match((await call("aideos_check_film", { filmId })).text, /Second 5: cut off \(fault 1\)/);
  assert.match((await call("aideos_note_stills", { filmId, faults: [] })).text, /1 fault is open/);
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

// A Studio's exports with a renderer that draws until the test says it is over.
function exportsOf(folder: string, filmId: string) {
  let finish = (): void => {};
  const renderer = () => ({ checkDiskBudget: async () => {}, render: () => new Promise<void>((_, fail) => { finish = () => fail(new Error("over")); }) });
  const jobs = createExportJobs({ renderer, services: { checkDeliverable: () => {}, checkFootage: () => {}, retimeAudio: () => {}, checkFinished: () => null } });
  return () => {
    const { id } = jobs.start({ film: readStoredFilm(filmId)!.film, filmId, format: "long", filmTitle: "x", fps: 30, durationInFrames: 1, filename: "x.mp4", outPath: path.join(folder, "x.mp4") }).job;
    return async () => {
      finish();
      await jobs.cancel(id);
    };
  };
}

test("one call waits while the owner exports, and the check begins by itself when the export is over", async (t) => {
  const filmId = "check-waits", { folder, give, runner, until } = await teamDesk(t, filmId, { checkFilm, checkWaitMs: 60_000 });
  const { work, call } = await give("review", "check");
  const over = exportsOf(folder, filmId)();
  let answered = false;
  const answer = call("aideos_check_film", { filmId }).finally(() => { answered = true; });
  const [waits] = await until((all) => all[0].now === "Waiting until the export is ready");
  assert.deepEqual([waits.check?.state, waits.check?.waits, answered], ["running", "Waiting until the export is ready", false]);
  // An edit during the export is part of the film that is checked.
  const { film, rev } = readStoredFilm(filmId)!;
  writeFilm(filmId, { ...film, title: "Edited meanwhile" }, { owner: true, baseRev: rev });
  await over();
  await until((all) => all[0].now === "Checking the film, 0 %");
  // This film has no music and no end card, so it is refused before anything is drawn, and the reason comes back.
  assert.match((await answer).text, /^The film could not be checked: ./);
  assert.equal(runner.running(work.id) !== null, true);
});

test("the real program: an export of the owner breaks off a check, which begins anew after it; another check waits its turn, and Stop ends the waiting", async (t) => {
  const filmId = "check-real", { folder } = await teamDesk(t, filmId);
  // One check, with what it told on the way.
  const check = () => {
    const said: string[] = [], stop = new AbortController();
    return { said, stop, outcome: checkFilm({ film: filmId, format: "long", round: 1, signal: stop.signal, onPercent: () => {}, onWait: (why) => said.push(why), onStart: () => said.push("start") }) };
  };
  const [first, second, third] = [check(), check(), check()];
  third.stop.abort();
  assert.deepEqual(await third.outcome, { refused: "The check was stopped." });
  const over = exportsOf(folder, filmId)();
  for (const end = Date.now() + 20_000; first.said.length < 2 && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(first.said, ["start", "Waiting until the export is ready"]);
  await over();
  for (const { outcome } of [first, second]) assert.match(((await outcome) as { refused: string }).refused, /^The film could not be checked: ./);
  assert.deepEqual([first.said.filter((one) => one === "start").length, second.said[0], second.said.filter((one) => one === "start").length], [2, "Waiting until another film is checked", 1]);
  assert.equal(fs.existsSync(path.join(folder, "renders")), false, "nothing lies where the owner's videos are");
});
