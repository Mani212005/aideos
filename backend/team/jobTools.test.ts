/**
 * File Description: Tests for a job of the team as its agent and the Studio page meet it, over HTTP with a stand-in maker: which tools each job has, that it stays in its film and out of files somebody else is writing, and the addresses that give, watch, answer and stop work.
 * Inputs and outputs: MCP calls and requests to the work addresses on scratch film folders -> assertions on the answers, the stream and the film's files.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { rpc, teamDesk } from "../testSupport/teamDesk";
import { JOBS } from "./types";

test("Tools of a job: only its own ones, and only while it works", async (t) => {
  const { give, until } = await teamDesk(t, "tools-each");
  const has: Record<string, string[]> = {};
  for (const job of JOBS) {
    const { work, turn } = await give(job, "do it");
    has[job] = (await rpc(turn.mcpUrl, "tools/list")).tools;
    turn.end("Done.");
    await until((all) => all.some((one) => one.id === work.id && one.state === "done"));
    assert.equal((await rpc(turn.mcpUrl, "tools/list")).status, 403, "work that is over has no tools");
  }
  const changing = ["aideos_write_file", "aideos_design_build", "aideos_edit_film", "aideos_add_picture", "aideos_trace_picture", "aideos_add_clip", "aideos_pin_take"];
  const changes = Object.fromEntries(Object.entries(has).map(([job, tools]) => [job, changing.filter((name) => tools.includes(name))]));
  assert.deepEqual(changes, {
    orchestrator: [],
    script: [],
    pictures: ["aideos_write_file", "aideos_design_build", "aideos_add_picture", "aideos_trace_picture", "aideos_add_clip", "aideos_pin_take"],
    flow: ["aideos_write_file", "aideos_design_build", "aideos_edit_film"],
    review: [],
  });
  assert.deepEqual(JOBS.filter((job) => has[job].includes("aideos_give_job")), ["orchestrator"], "only the Lead gives jobs");
  for (const tools of Object.values(has)) assert.ok(tools.includes("aideos_read_file") && tools.includes("aideos_ask_owner"));
});

test("Tools of a job: another film is refused, and so is a file somebody else is writing until they are done", async (t) => {
  const { folder, give, until } = await teamDesk(t, "tools-files");
  const pictures = await give("pictures", "draw the lighthouse");
  const flow = await give("flow", "let it turn");
  const drawing = { filmId: "tools-files", path: "visuals/lighthouse.svg", content: "<svg/>" };

  const other = await pictures.call("aideos_write_file", { ...drawing, filmId: "tools-each" });
  assert.deepEqual([other.isError, /may not touch "tools-each"/.test(other.text)], [true, true]);
  assert.match((await pictures.call("aideos_edit_film", { slug: "tools-files" })).text, /not found/, "a tool of another job is not there");

  assert.equal((await pictures.call("aideos_write_file", drawing)).isError, false);
  assert.deepEqual((await until((all) => all[0].now !== "Thinking")).map(({ now }) => now), ["Drawing and arranging", "Thinking"], "the owner reads what it really does");
  const taken = await flow.call("aideos_write_file", { ...drawing, path: "./visuals/lighthouse.svg", content: "<svg>flow</svg>" });
  assert.ok(taken.isError);
  assert.match(taken.text, /pictures job is writing visuals\/lighthouse\.svg now \("draw the lighthouse"\)/);
  assert.equal(fs.readFileSync(path.join(folder, drawing.path), "utf8"), "<svg/>");

  pictures.turn.end("Drawn.");
  await until((all) => all[0].state === "done");
  assert.equal((await flow.call("aideos_write_file", { ...drawing, content: "<svg>flow</svg>" })).isError, false);
});

test("Tools of a job: nobody builds the film with a design somebody else is still writing", async (t) => {
  const { folder, give, until } = await teamDesk(t, "tools-build");
  const flow = await give("flow", "let it turn");
  const pictures = await give("pictures", "draw the lighthouse");
  const filmId = "tools-build";
  assert.equal((await flow.call("aideos_write_file", { filmId, path: "design/design.json", content: "{}" })).isError, false);
  assert.equal((await pictures.call("aideos_write_file", { filmId, path: "visuals/lighthouse.svg", content: "<svg/>" })).isError, false);

  const film = fs.readFileSync(path.join(folder, "film.json"), "utf8");
  const refused = await pictures.call("aideos_design_build", { filmId });
  assert.ok(refused.isError);
  assert.match(refused.text, /^Nothing was changed: the flow job is writing design\/design\.json now \("let it turn"\)/);
  assert.equal(fs.readFileSync(path.join(folder, "film.json"), "utf8"), film);
  assert.equal(fs.readFileSync(path.join(folder, "design/design.json"), "utf8"), "{}", "the other one's design is still there");

  assert.match((await flow.call("aideos_design_build", { filmId })).text, /FAIL/, "whoever writes the design builds it");
  flow.turn.end("Half done.");
  await until((all) => all[0].state === "done");
  assert.doesNotMatch((await pictures.call("aideos_design_build", { filmId })).text, /is writing/, "and so does the other one afterwards");
});

test("Work addresses: text goes to the Lead, a question comes to the page, the answer goes on, and stop ends it", async (t) => {
  const { owner, post, give, until, turns } = await teamDesk(t, "work-page");
  const lead = await give(undefined, "Make it calmer.");
  assert.deepEqual([lead.work.job, lead.turn.prompt], ["orchestrator", "Make it calmer."]);

  await lead.call("aideos_ask_owner", { filmId: "work-page", question: "Slower, or quieter?" });
  lead.turn.end("I asked.");
  assert.equal((await until(([one]) => one.state === "needs_you"))[0].question, "Slower, or quieter?");
  assert.equal((await post(`work/${lead.work.id}/answer`, { text: "Slower." })).body.work.state, "waiting");
  await until(([one]) => one.state === "working");
  assert.match(turns[1].prompt, /Slower\./);
  assert.equal((await post(`work/${lead.work.id}/answer`, { text: "Slower." })).status, 409, "it is not asking any more");

  const given = await turns[1].call("aideos_give_job", { filmId: "work-page", job: "flow", what: "Slower." });
  const id = /id ([0-9a-f-]+)/.exec(given.text)![1];
  assert.match((await turns[1].call("aideos_job_result", { filmId: "work-page", id })).text, /^Movement: w/);
  assert.ok((await turns[1].call("aideos_give_job", { filmId: "work-page", job: "orchestrator", what: "You lead." })).isError, "a Lead makes no Leads");
  await post(`work/${id}/stop`);
  await until((all) => all[1].state === "stopped");

  await give("review", "Look at it.");
  assert.deepEqual((await post(`work/${lead.work.id}/stop`)).body, { stopped: 1 });
  assert.deepEqual((await until(([one]) => one.state === "stopped")).map(({ state }) => state), ["stopped", "stopped", "working"]);
  assert.deepEqual((await post(`work/${lead.work.id}/stop`)).body, { stopped: 0 });
  assert.deepEqual((await post("work/stop")).body, { stopped: 1 });

  assert.equal((await post("work", { text: "  " })).status, 400);
  assert.equal((await post("work", { text: "x", agent: "agy" })).status, 400, "nobody chooses the maker with the text");
  owner.local = false;
  assert.equal((await post("work", { text: "x" })).status, 403);
});

test("B1: flow and pictures jobs can undo their own steps, show hidden lanes, and remove added clips without clobbering owner edits", async (t) => {
  const { folder, give, until } = await teamDesk(t, "agent-self-undo");
  const filmId = "agent-self-undo";

  // 1. Flow job hides subtitles, shows them again, adds a text overlay, removes it, then makes a mistake and undoes it with aideos_undo_step.
  const flow = await give("flow", "adjust subtitles and titles");
  const readCtx = async () => JSON.parse((await flow.call("aideos_edit_context", { slug: filmId })).text) as {
    rev: string;
    lanes: Array<{ id: string; hidden: boolean }>;
    clips: Array<{ id: string; kind: string }>;
  };

  let ctx = await readCtx();
  const hideRes = JSON.parse((await flow.call("aideos_edit_film", {
    slug: filmId, rev: ctx.rev, request: "hide subtitles", plan: "Hide subtitle lane",
    ops: [{ op: "hide_lane", laneId: "layer-subtitles-main", hidden: true }],
  })).text) as { applied: boolean };
  assert.equal(hideRes.applied, true);
  ctx = await readCtx();
  assert.equal(ctx.lanes.find((l) => l.id === "layer-subtitles-main")?.hidden, true);

  const showRes = JSON.parse((await flow.call("aideos_edit_film", {
    slug: filmId, rev: ctx.rev, request: "show subtitles", plan: "Show subtitle lane again",
    ops: [{ op: "hide_lane", laneId: "layer-subtitles-main", hidden: false }],
  })).text) as { applied: boolean };
  assert.equal(showRes.applied, true);
  ctx = await readCtx();
  assert.equal(ctx.lanes.find((l) => l.id === "layer-subtitles-main")?.hidden, false, "flow job must be able to show the subtitle lane again");

  // Add a text overlay and delete it via remove_clip.
  const addText = JSON.parse((await flow.call("aideos_edit_film", {
    slug: filmId, rev: ctx.rev, request: "add text", plan: "Add overlay text",
    ops: [{ op: "add_text_overlay", text: "Mistake", startSec: 0, endSec: 2 }],
  })).text) as { applied: boolean };
  assert.equal(addText.applied, true);
  ctx = await readCtx();
  const textClip = ctx.clips.find((c) => c.kind === "text");
  assert.ok(textClip, "added text clip must appear in edit context");

  const delText = JSON.parse((await flow.call("aideos_edit_film", {
    slug: filmId, rev: ctx.rev, request: "remove text", plan: "Delete the overlay text",
    ops: [{ op: "remove_clip", clipId: textClip.id }],
  })).text) as { applied: boolean };
  assert.equal(delText.applied, true);
  ctx = await readCtx();
  assert.equal(ctx.clips.some((c) => c.id === textClip.id), false, "remove_clip must delete the text clip");

  // Make a title mistake and take it back with aideos_undo_step.
  const originalTitle = (JSON.parse(fs.readFileSync(path.join(folder, "film.json"), "utf8")) as { title: string }).title;
  const wrongTitle = JSON.parse((await flow.call("aideos_edit_film", {
    slug: filmId, rev: ctx.rev, request: "wrong title", plan: "Set wrong title",
    ops: [{ op: "set_title", title: "Accidental Title" }],
  })).text) as { applied: boolean };
  assert.equal(wrongTitle.applied, true);
  assert.equal((JSON.parse(fs.readFileSync(path.join(folder, "film.json"), "utf8")) as { title: string }).title, "Accidental Title");

  const undone = await flow.call("aideos_undo_step", { slug: filmId });
  assert.equal(undone.isError, false, undone.text);
  assert.equal((JSON.parse(fs.readFileSync(path.join(folder, "film.json"), "utf8")) as { title: string }).title, originalTitle, "aideos_undo_step must revert the flow job's last edit");

  // Pending unbuilt design files stay pending (not promoted to goodDesign) after undoing an unrelated film edit.
  const unbuiltPath = path.join(folder, "design/design.json");
  assert.equal((await flow.call("aideos_write_file", { filmId, path: "design/design.json", content: "{\"unbuilt\":true}" })).isError, false);
  ctx = await readCtx();
  assert.equal((JSON.parse((await flow.call("aideos_edit_film", {
    slug: filmId, rev: ctx.rev, request: "temp title", plan: "Set temporary title",
    ops: [{ op: "set_title", title: "Temp Title" }],
  })).text) as { applied: boolean }).applied, true);
  assert.equal((await flow.call("aideos_undo_step", { slug: filmId })).isError, false);

  // If someone else edits film.json after the flow job's step, aideos_undo_step refuses cleanly instead of clobbering.
  ctx = await readCtx();
  assert.equal((JSON.parse((await flow.call("aideos_edit_film", {
    slug: filmId, rev: ctx.rev, request: "another title", plan: "Set another title",
    ops: [{ op: "set_title", title: "Agent Title" }],
  })).text) as { applied: boolean }).applied, true);
  const ownerFilm = JSON.parse(fs.readFileSync(path.join(folder, "film.json"), "utf8")) as { title: string };
  ownerFilm.title = "Owner Saved Title";
  fs.writeFileSync(path.join(folder, "film.json"), JSON.stringify(ownerFilm, null, 2));
  const refusedUndo = await flow.call("aideos_undo_step", { slug: filmId });
  assert.equal(refusedUndo.isError, true, "aideos_undo_step must refuse when someone else changed film.json");
  assert.equal((JSON.parse(fs.readFileSync(path.join(folder, "film.json"), "utf8")) as { title: string }).title, "Owner Saved Title");

  flow.turn.end("Cleaned up.");
  await until((all) => all[0].state === "done");
  assert.equal(fs.existsSync(unbuiltPath), false, "unbuilt design/design.json must still be taken back when the job ends");

  // 2. Pictures job writes a drawing and undoes it with aideos_undo_step.
  const pictures = await give("pictures", "try a drawing");
  const svgPath = path.join(folder, "visuals/trial.svg");
  assert.equal(fs.existsSync(svgPath), false);
  const wrote = await pictures.call("aideos_write_file", { filmId, path: "visuals/trial.svg", content: "<svg/>" });
  assert.equal(wrote.isError, false);
  assert.equal(fs.existsSync(svgPath), true);

  const undonePic = await pictures.call("aideos_undo_step", { slug: filmId });
  assert.equal(undonePic.isError, false, undonePic.text);
  assert.equal(fs.existsSync(svgPath), false, "aideos_undo_step must remove a newly created drawing");

  // Undoing when nothing is left returns a clean error.
  const nothingLeft = await pictures.call("aideos_undo_step", { slug: filmId });
  assert.equal(nothingLeft.isError, true);

  pictures.turn.end("Done.");
  await until((all) => all[1].state === "done");
});
