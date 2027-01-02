/**
 * File Description: Unit tests for the Film page processing screen state table: verifies every production state, honest step derivation without fake percentages, rough-draft toggling, Short-only and both-shapes handling, designed-film preservation, disk-full detection, and Studio restart recovery.
 * Inputs and outputs: synthetic film manifests and team Work lists -> assertions on FilmScreenState mode, kind, steps, and next actions.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import assert from "node:assert/strict";
import test from "node:test";
import type { Work } from "./team/types";
import type { Wish } from "../editor/src/state/useFilmTeam";
import {
  buildProcessingSteps,
  deriveFilmScreen,
  isAutomaticSimpleFilm,
  isDiskFullError,
  isStudioRestarted,
  makeFilmWishPrompt,
  type FilmProcessingInput,
} from "../editor/src/components/film/filmProcessingState";

const SEAT = { agent: "claude" as const };

function simpleFilm(overrides: Partial<FilmProcessingInput["film"]> = {}): FilmProcessingInput["film"] {
  return {
    id: "lighthouse-story",
    title: "Lighthouse",
    shots: [
      { id: "s1", dur: 5, look: "s1", move: "cut", stage: "frame", zoom: 1, drift: true, scriptText: "The harbor is quiet.", blocks: [] },
      { id: "s2", dur: 5, look: "s2", move: "pan", stage: "frame", zoom: 1, drift: true, scriptText: "A keeper lights the lamp.", blocks: [] },
    ],
    voiceover: { src: "videos/lighthouse-story/voiceover.wav", volume: 1, speed: 1, durationSec: 10 },
    ...overrides,
  };
}

function work(overrides: Partial<Work>): Work {
  return {
    id: "w-lead",
    job: "orchestrator",
    seat: SEAT,
    state: "working",
    what: "Design the film",
    startedAt: "2026-12-30T10:00:00.000Z",
    ...overrides,
  };
}

function baseInput(overrides: Partial<FilmProcessingInput> = {}): FilmProcessingInput {
  return {
    film: simpleFilm(),
    reelFilm: null,
    format: "long",
    shortOnly: false,
    formatReady: true,
    otherFormatReady: false,
    linesToRecordCount: 0,
    openWish: null,
    latestWish: null,
    hasMaker: true,
    makerMissing: false,
    makerConnecting: false,
    fault: null,
    watchingRoughDraft: false,
    readyDismissedForWishId: null,
    seenWorkingWishId: null,
    ...overrides,
  };
}

test("automatic simple film vs designed film detection", () => {
  assert.equal(isAutomaticSimpleFilm(simpleFilm()), true);
  assert.equal(isAutomaticSimpleFilm(simpleFilm({ scene: { schemaVersion: "1.0.0", sceneId: "x", fps: 30, durationFrames: 300, audioSource: "none", audioDurationMs: 10000, sceneSize: { w: 1920, h: 1080 }, background: { assetId: "bg", svgSource: "bg.svg", position: { x: 0, y: 0 }, scale: 1, rotation: 0, opacity: 1 }, props: [], actors: [] } })), false);
  assert.equal(isAutomaticSimpleFilm(simpleFilm({ design: { source: "templates" } as NonNullable<FilmProcessingInput["film"]["design"]> })), false);
});

test("automatic simple film is never presented as the finished result while team works, and offers Watch the rough draft", () => {
  const wish: Wish = {
    lead: work({ state: "waiting", now: "Waiting for Pictures" }),
    jobs: [
      work({ id: "w-pic", by: "w-lead", job: "pictures", state: "working", now: "Drawing and arranging", sceneId: "s1" }),
    ],
  };
  const screen = deriveFilmScreen(baseInput({ openWish: wish, latestWish: wish }));
  assert.equal(screen.mode, "processing");
  assert.equal(screen.view.kind, "working");
  assert.equal(screen.view.headline, "Drawing and arranging");
  assert.equal(screen.view.activeSceneId, "s1");
  assert.equal(screen.view.checkPercent, undefined, "never invents a percentage when no measured check is running");
  assert.equal(screen.view.canWatchRoughDraft, true);
  assert.deepEqual(
    screen.view.steps.map((s) => [s.id, s.state]),
    [
      ["script", "done"],
      ["voice", "done"],
      ["pictures", "active"],
      ["flow", "pending"],
      ["review", "pending"],
    ],
  );

  // Clicking Watch the rough draft enters the editor with a live status banner to return.
  const rough = deriveFilmScreen(baseInput({ openWish: wish, latestWish: wish, watchingRoughDraft: true }));
  assert.equal(rough.mode, "editor");
  assert.equal(rough.roughDraftBanner?.working, true);
  assert.match(rough.roughDraftBanner?.status ?? "", /Drawing and arranging/);
});

test("only a real running FilmCheck reports a measured percent", () => {
  const wish: Wish = {
    lead: work({ state: "waiting", now: "Waiting for Check" }),
    jobs: [
      work({ id: "w-pic", by: "w-lead", job: "pictures", state: "done", change: { title: "3 scenes drawn", fromSec: 0, toSec: 10 } }),
      work({ id: "w-flow", by: "w-lead", job: "flow", state: "done", change: { title: "Camera moves", fromSec: 0, toSec: 10 } }),
      work({
        id: "w-rev",
        by: "w-lead",
        job: "review",
        state: "working",
        now: "Checking the film, 45 %",
        check: { format: "long", state: "running", percent: 45, round: 1, at: "2026-12-30T10:02:00.000Z", faults: [], looked: false, passed: false, mark: "abc" },
      }),
    ],
  };
  const screen = deriveFilmScreen(baseInput({ openWish: wish, latestWish: wish }));
  assert.equal(screen.mode, "processing");
  assert.equal(screen.view.checkPercent, 45);
  assert.deepEqual(
    screen.view.steps.map((s) => [s.id, s.state, s.percent]),
    [
      ["script", "done", undefined],
      ["voice", "done", undefined],
      ["pictures", "done", undefined],
      ["flow", "done", undefined],
      ["review", "active", 45],
    ],
  );
});

test("finished film shows 'Your film is ready' only when checked, and says so honestly when unchecked", () => {
  const checkedWish: Wish = {
    lead: work({ state: "needs_you", readyToExport: true }),
    jobs: [
      work({ id: "w-pic", by: "w-lead", job: "pictures", state: "done" }),
      work({ id: "w-flow", by: "w-lead", job: "flow", state: "done" }),
      work({ id: "w-rev", by: "w-lead", job: "review", state: "done" }),
    ],
  };
  const designed = simpleFilm({ design: { source: "agent" } as NonNullable<FilmProcessingInput["film"]["design"]> });
  const ready = deriveFilmScreen(baseInput({ film: designed, openWish: checkedWish, latestWish: checkedWish }));
  assert.equal(ready.mode, "processing");
  assert.equal(ready.view.kind, "ready");
  assert.equal(ready.view.headline, "Your film is ready");
  assert.equal(ready.view.checked, true);

  const watched = deriveFilmScreen(baseInput({ film: designed, openWish: checkedWish, latestWish: checkedWish, readyDismissedForWishId: "w-lead" }));
  assert.equal(watched.mode, "editor");
  assert.equal(watched.roughDraftBanner, undefined);

  // Clicking Watch on a finished wish enters the editor even if the film only had scene/visual edits without design metadata.
  const watchedSimple = deriveFilmScreen(baseInput({ openWish: null, latestWish: { ...checkedWish, lead: { ...checkedWish.lead, state: "done" } }, readyDismissedForWishId: "w-lead" }));
  assert.equal(watchedSimple.mode, "editor");

  // When review did not run, never call it "Your film is ready" and never label Check "Skipped".
  const uncheckedWish: Wish = {
    lead: work({ state: "needs_you", readyToExport: true }),
    jobs: [
      work({ id: "w-pic", by: "w-lead", job: "pictures", state: "done" }),
      work({ id: "w-flow", by: "w-lead", job: "flow", state: "done" }),
    ],
  };
  const unchecked = deriveFilmScreen(baseInput({ film: designed, openWish: uncheckedWish, latestWish: uncheckedWish }));
  assert.equal(unchecked.mode, "processing");
  assert.equal(unchecked.view.kind, "ready");
  assert.equal(unchecked.view.checked, false);
  assert.match(unchecked.view.headline, /not checked yet/i);
  const checkStep = unchecked.view.steps.find((s) => s.id === "review")!;
  assert.equal(checkStep.detail, "Not checked yet");
  assert.notEqual(checkStep.detail, "Skipped");

  // Regression (#1139): if a wish finished (readyToExport) without Pictures or Movement running and the film is still undesigned,
  // Studio must NEVER say "Your film is built" while Pictures and Movement say "Not run".
  const unbuiltTeamWish: Wish = {
    lead: work({ state: "needs_you", readyToExport: true }),
    jobs: [work({ id: "w-script", by: "w-lead", job: "script", state: "done" })],
  };
  const unbuiltTeam = deriveFilmScreen(baseInput({ film: simpleFilm(), openWish: unbuiltTeamWish, latestWish: unbuiltTeamWish }));
  assert.equal(unbuiltTeam.mode, "processing");
  assert.equal(unbuiltTeam.view.kind, "ready");
  assert.doesNotMatch(unbuiltTeam.view.headline, /your film is built/i);
  assert.doesNotMatch(unbuiltTeam.view.detail, /the scenes are built/i);
  assert.match(unbuiltTeam.view.headline, /not built yet/i);
  assert.equal(unbuiltTeam.view.steps.find((s) => s.id === "pictures")?.detail, "Not run");
  assert.equal(unbuiltTeam.view.steps.find((s) => s.id === "flow")?.detail, "Not run");

  // Solo worker whose wish finished without designing scenes must also never claim Pictures/Movement are Done or "Your film is built".
  const unbuiltSoloWish: Wish = {
    lead: work({ state: "needs_you", solo: true, readyToExport: true }),
    jobs: [],
  };
  const unbuiltSolo = deriveFilmScreen(baseInput({ film: simpleFilm(), openWish: unbuiltSoloWish, latestWish: unbuiltSoloWish }));
  assert.equal(unbuiltSolo.mode, "processing");
  assert.equal(unbuiltSolo.view.kind, "ready");
  assert.doesNotMatch(unbuiltSolo.view.headline, /your film is built/i);
  assert.equal(unbuiltSolo.view.steps.find((s) => s.id === "pictures")?.detail, "Not run");
  assert.equal(unbuiltSolo.view.steps.find((s) => s.id === "flow")?.detail, "Not run");
});

test("every non-working state has one clear kind and next action: no maker, lines missing, failed, disk full, stopped, Studio restarted, no voice", () => {
  // No maker signed in
  const noMaker = deriveFilmScreen(baseInput({ hasMaker: false, makerMissing: true }));
  assert.equal(noMaker.mode, "processing");
  assert.equal(noMaker.view.kind, "no_maker");
  assert.equal(noMaker.view.canWatchRoughDraft, true);

  // Maker out of allowance or balance / team refusal stands on the screen with Manage makers
  const outOfAllowance = deriveFilmScreen(baseInput({ teamRefused: "Claude is out of allowance. Switch makers or wait until it resets." }));
  assert.equal(outOfAllowance.mode, "processing");
  assert.equal(outOfAllowance.view.kind, "maker_blocked");
  assert.match(outOfAllowance.view.detail, /allowance/i);
  assert.equal(outOfAllowance.view.canManageMakers, true);

  const noMoney = deriveFilmScreen(baseInput({ makerTrouble: "No balance left on your OpenCode account." }));
  assert.equal(noMoney.mode, "processing");
  assert.equal(noMoney.view.kind, "maker_blocked");
  assert.match(noMoney.view.detail, /balance/i);
  assert.equal(noMoney.view.canManageMakers, true);

  // A line still needs recording
  const missingLine = deriveFilmScreen(baseInput({ linesToRecordCount: 1 }));
  assert.equal(missingLine.mode, "processing");
  assert.equal(missingLine.view.kind, "lines_missing");
  assert.match(missingLine.view.headline, /One line still needs your voice/);

  // Work failed
  const failedWish: Wish = { lead: work({ state: "failed", result: "Connection timed out." }), jobs: [] };
  const failed = deriveFilmScreen(baseInput({ latestWish: failedWish }));
  assert.equal(failed.mode, "processing");
  assert.equal(failed.view.kind, "failed");
  assert.equal(failed.view.errorDetail, "Connection timed out.");

  // Disk full
  assert.equal(isDiskFullError("ENOSPC: no space left on device, write"), true);
  const diskWish: Wish = { lead: work({ state: "failed", result: "ENOSPC: no space left on device" }), jobs: [] };
  const diskFull = deriveFilmScreen(baseInput({ latestWish: diskWish }));
  assert.equal(diskFull.mode, "processing");
  assert.equal(diskFull.view.kind, "disk_full");
  assert.match(diskFull.view.headline, /disk is full/i);

  // Studio restarted
  const restartedLead = work({ state: "stopped", result: "The Studio was closed while this was not finished. What is in the film stays." });
  assert.equal(isStudioRestarted(restartedLead), true);
  const restarted = deriveFilmScreen(baseInput({ latestWish: { lead: restartedLead, jobs: [] } }));
  assert.equal(restarted.mode, "processing");
  assert.equal(restarted.view.kind, "restarted");

  // Stopped by owner
  const stopped = deriveFilmScreen(baseInput({ latestWish: { lead: work({ state: "stopped" }), jobs: [] } }));
  assert.equal(stopped.mode, "processing");
  assert.equal(stopped.view.kind, "stopped");

  // No voice yet (both shapes: other shape ready)
  const noWideVoice = deriveFilmScreen(baseInput({ format: "long", formatReady: false, otherFormatReady: true }));
  assert.equal(noWideVoice.mode, "processing");
  assert.equal(noWideVoice.view.kind, "no_voice");
  assert.equal(noWideVoice.view.headline, "The wide film has no voice yet");

  // Ready to make (maker connected, no wish started yet)
  const readyToMake = deriveFilmScreen(baseInput());
  assert.equal(readyToMake.mode, "processing");
  assert.equal(readyToMake.view.kind, "ready_to_make");
});

test("already designed film opens directly in the Film editor (does not redo design)", () => {
  const designed = simpleFilm({ design: { source: "agent" } as NonNullable<FilmProcessingInput["film"]["design"]> });
  const screen = deriveFilmScreen(baseInput({ film: designed }));
  assert.equal(screen.mode, "editor");
  assert.equal(screen.roughDraftBanner, undefined);
});

test("makeFilmWishPrompt returns a short plain owner sentence with no internal team instructions", () => {
  const shortOnlyPrompt = makeFilmWishPrompt("reel", true);
  assert.equal(shortOnlyPrompt, "Make my Short from my script and my voice.");

  const shortOfBothPrompt = makeFilmWishPrompt("reel", false);
  assert.equal(shortOfBothPrompt, "Make the Short from my script and my voice.");

  const widePrompt = makeFilmWishPrompt("long", false);
  assert.equal(widePrompt, "Make the film from my script and my voice.");

  const voiceOffShortOnly = makeFilmWishPrompt("reel", true, true);
  assert.equal(voiceOffShortOnly, "Make my Short from my script.");

  const voiceOffShortOfBoth = makeFilmWishPrompt("reel", false, true);
  assert.equal(voiceOffShortOfBoth, "Make the Short from my script.");

  const voiceOffWide = makeFilmWishPrompt("long", false, true);
  assert.equal(voiceOffWide, "Make the film from my script.");

  for (const text of [shortOnlyPrompt, shortOfBothPrompt, widePrompt, voiceOffShortOnly, voiceOffShortOfBoth, voiceOffWide]) {
    assert.doesNotMatch(text, /Do not run|script\.md|script job/i);
  }
  for (const text of [voiceOffShortOnly, voiceOffShortOfBoth, voiceOffWide]) {
    assert.doesNotMatch(text, /voice/i);
  }
});

test("buildProcessingSteps handles stuck maker alternatives and questions honestly", () => {
  const wish: Wish = {
    lead: work({ state: "waiting", now: "Waiting for Pictures" }),
    jobs: [
      work({
        id: "w-pic",
        by: "w-lead",
        job: "pictures",
        state: "waiting",
        now: "Claude is out of allowance.",
        alternatives: [{ id: "codex", name: "ChatGPT" }],
      }),
    ],
  };
  const steps = buildProcessingSteps({ activeFilm: simpleFilm(), formatReady: true, linesToRecordCount: 0, wish });
  const pic = steps.find((s) => s.id === "pictures")!;
  assert.equal(pic.state, "needs_you");
  assert.match(pic.detail, /allowance/);

  const screen = deriveFilmScreen(baseInput({ openWish: wish, latestWish: wish }));
  assert.equal(screen.mode, "processing");
  assert.equal(screen.view.stuck?.alternatives[0]?.id, "codex");
  assert.notEqual(screen.view.detail, screen.view.stuck?.reason, "stuck reason is shown once inside the callout, not repeated in the header detail");

  const longQuestion = "Which framing should open scene one so viewers notice the lens before the coast?";
  const askingWish: Wish = {
    lead: work({ state: "needs_you", question: longQuestion, choices: ["Wide harbor view", "Tight brass lens view"] }),
    jobs: [],
  };
  const askingScreen = deriveFilmScreen(baseInput({ openWish: askingWish, latestWish: askingWish }));
  assert.equal(askingScreen.mode, "processing");
  assert.equal(askingScreen.view.asking?.question, longQuestion);
  assert.notEqual(askingScreen.view.detail, longQuestion, "B3: long question is shown once in the question card, not duplicated in the header detail");
});

test("solo film never says Checked and ready without a passed full check, and finished Pictures says Done", () => {
  const designed = simpleFilm({ design: { source: "agent" } as NonNullable<FilmProcessingInput["film"]["design"]> });
  const longChange = { title: "The whole film, 1 scene taken out, the music and sound effects adjusted", fromSec: 0, toSec: 10 };

  // Serious bug #1: a solo run that passed static design_check (checked: true) but whose full check never ran or was refused
  // must NEVER display "Checked and ready" or Check: "Checked".
  const soloDesignCheckedOnly: Wish = {
    lead: work({ state: "needs_you", solo: true, readyToExport: true, checked: true, change: longChange }),
    jobs: [],
  };
  const screen = deriveFilmScreen(baseInput({ film: designed, openWish: soloDesignCheckedOnly, latestWish: soloDesignCheckedOnly }));
  assert.equal(screen.mode, "processing");
  assert.equal(screen.view.kind, "ready");
  assert.equal(screen.view.checked, false, "static design_check must not make the film look checked");
  assert.doesNotMatch(screen.view.detail, /Checked and ready/i);
  assert.match(screen.view.headline, /not checked yet/i);
  assert.equal(screen.view.steps.find((s) => s.id === "review")?.detail, "Not checked yet");
  // Bug #5: Pictures must say "Done", never a truncated change-summary sentence.
  assert.equal(screen.view.steps.find((s) => s.id === "pictures")?.detail, "Done");
  assert.equal(screen.view.steps.find((s) => s.id === "flow")?.detail, "Done");

  // Team mode Pictures step must also say "Done" rather than the verbose change title.
  const teamDoneWish: Wish = {
    lead: work({ state: "needs_you", readyToExport: true }),
    jobs: [
      work({ id: "w-pic", by: "w-lead", job: "pictures", state: "done", change: longChange }),
      work({ id: "w-flow", by: "w-lead", job: "flow", state: "done", change: longChange }),
      work({
        id: "w-rev",
        by: "w-lead",
        job: "review",
        state: "done",
        check: { format: "long", state: "done", round: 1, at: "2027-01-02T10:00:00.000Z", faults: [], looked: true, passed: true, mark: "m1" },
      }),
    ],
  };
  const teamScreen = deriveFilmScreen(baseInput({ film: designed, openWish: teamDoneWish, latestWish: teamDoneWish }));
  assert.equal(teamScreen.mode, "processing");
  assert.equal(teamScreen.view.steps.find((s) => s.id === "pictures")?.detail, "Done");
  assert.equal(teamScreen.view.steps.find((s) => s.id === "flow")?.detail, "Done");
  assert.equal(teamScreen.view.steps.find((s) => s.id === "review")?.detail, "Checked");

  // Solo run with a real passed full check DOES show "Your film is ready" / "Checked and ready" / Check: "Checked".
  const soloFullyChecked: Wish = {
    lead: work({
      state: "needs_you",
      solo: true,
      readyToExport: true,
      change: longChange,
      check: { format: "long", state: "done", round: 1, at: "2027-01-02T10:05:00.000Z", faults: [], looked: true, passed: true, mark: "m2" },
    }),
    jobs: [],
  };
  const ready = deriveFilmScreen(baseInput({ film: designed, openWish: soloFullyChecked, latestWish: soloFullyChecked }));
  assert.equal(ready.mode, "processing");
  assert.equal(ready.view.checked, true);
  assert.equal(ready.view.headline, "Your film is ready");
  assert.match(ready.view.detail, /Checked and ready/);
  assert.equal(ready.view.steps.find((s) => s.id === "pictures")?.detail, "Done");
  assert.equal(ready.view.steps.find((s) => s.id === "review")?.detail, "Checked");
});

test("a work item waiting for disk space surfaces needsRoom instead of maker-stuck", () => {
  const wish: Wish = {
    lead: work({
      state: "waiting",
      solo: true,
      needsRoom: true,
      now: "Free about 0.8 GB on this Mac to run the final check; your film is safe.",
    }),
    jobs: [],
  };
  const screen = deriveFilmScreen(baseInput({ openWish: wish, latestWish: wish }));
  assert.equal(screen.mode, "processing");
  assert.equal(screen.view.kind, "working");
  assert.equal(screen.view.stuck, undefined, "disk wait must not show Manage makers");
  assert.equal(screen.view.headline, "Not enough disk space");
  assert.equal(screen.view.detail, "Free about 0.8 GB on this Mac to run the final check; your film is safe.");
  assert.equal(screen.view.needsRoom?.work.id, "w-lead");
  assert.match(screen.view.needsRoom?.reason ?? "", /0\.8 GB.*film is safe/i);
});
