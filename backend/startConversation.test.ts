/**
 * File Description: Tests the conversational start page parser, step ordering, Short 3-minute rule, pasted script handling, channel look skipping, always-asked storyboard-or-auto choice, and real HTTP delivery of every answer into vision.json, film.json, storyboard/gate.json, and filmContextText.
 * Inputs and outputs: synthetic ideas, pasted scripts, channel profiles, and local HTTP requests -> assertions on parsed state, step flow, and persisted film settings.
 * Used by: npm test and CI unit job.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  SHORT_MAX_SEC,
  SHORT_RULE_NOTE,
  buildStartSubmission,
  freshStartState,
  nextStep,
  parseStartInput,
  popHistory,
  pushHistory,
  stepsFor,
  stopSummaryText,
  type StartChannel,
} from "../editor/src/components/shell/startConversationState";
import { createBrand } from "./channels/brands";
import { environment } from "./env";
import { filmContextText } from "./filmContext";
import { readPackageFilm } from "./pipeline/filmStore";
import { handleProjectsRoute } from "./server/routes/projects";
import { storyboardStop } from "./team/storyboardStop";
import { readVision } from "./vision/store";

const CHANNELS: StartChannel[] = [
  { slug: "north-star", displayName: "North Star", look: "cinematic-3d", description: "Always Cinematic 3D" },
  { slug: "chalk-lab", displayName: "Chalk Lab", look: null, description: "Clean diagrams" },
];

const LONG_SCRIPT = [
  "Two thousand years ago, a sailor lost the coast in the thick morning fog.",
  "He had no map and no stars, only a thin iron needle floating inside a bowl of still water.",
  "Inside that needle, billions of tiny magnets point the same way and feel the Earth turning beneath them.",
  "Deep under your feet, melted iron moves and turns the whole planet into one vast magnet.",
  "So the next time your phone points north, remember you are standing on a magnet.",
].join("\n\n");

test("start conversation parses everything in one go, skips channel-fixed look, and keeps mode when not said", () => {
  const { state } = parseStartInput(
    "Make a tall Short and a wide video about how a compass finds north, in my cloned voice, for North Star. Auto mode.",
    freshStartState(),
    undefined,
    CHANNELS,
  );
  assert.deepEqual(state.formats, ["tall", "wide"]);
  assert.equal(state.answers.voice_tall, "clone");
  assert.equal(state.answers.voice_wide, "clone");
  assert.equal(state.answers.channel, "north-star");
  assert.equal(state.answers.look, "cine");
  assert.equal(state.answers.mode, "auto");
  assert.ok(!stepsFor(state, CHANNELS).includes("look"), "channel with fixed look must skip look step");
  assert.equal(nextStep(state, CHANNELS), "time");
});

test("start conversation clamps a Short past 3:00 with the rule note and leaves wide unrestricted", () => {
  const opening = parseStartInput("How does a compass work?", freshStartState(), undefined, CHANNELS).state;
  const shaped = { ...opening, formats: ["tall", "wide"] as ("tall" | "wide")[], answers: { shape: "ok" as const } };
  const overShort = parseStartInput("5 minutes for the short and 18 minutes for the wide one", shaped, "time", CHANNELS);
  assert.equal(overShort.matched, true);
  assert.equal(overShort.state.answers.time_tall, SHORT_MAX_SEC);
  assert.equal(overShort.state.answers.time_wide, 18 * 60);
  assert.equal(overShort.state.note, SHORT_RULE_NOTE);
});

test("pasted finished script skips length question and keeps exact words", () => {
  const { state } = parseStartInput(LONG_SCRIPT, freshStartState(), undefined, CHANNELS);
  assert.equal(state.script, true);
  const withShape = { ...state, formats: ["wide"] as ("tall" | "wide")[], answers: { shape: "ok" as const } };
  assert.ok(!stepsFor(withShape, CHANNELS).includes("time_wide"), "pasted script must not ask length");
  assert.equal(nextStep(withShape, CHANNELS), "voice_wide");
});

test("storyboard-or-auto is always asked even when recording own voice, and history pops cleanly", () => {
  let state = parseStartInput("Why does ice float?", freshStartState(), undefined, CHANNELS).state;
  state = {
    ...pushHistory(state),
    formats: ["tall"],
    answers: { shape: "ok", time_tall: 60, voice_tall: "own", channel: "none", look: "paper", guess: "ok" },
  };
  assert.equal(nextStep(state, CHANNELS), "mode");
  assert.equal(stopSummaryText({ ...state, answers: { ...state.answers, mode: "auto" } }), "The script, your recording, then Export");
  assert.equal(stopSummaryText({ ...state, answers: { ...state.answers, mode: "show" } }), "The script, your recording, the storyboard, then Export");
  const back = popHistory(state);
  assert.ok(back);
  assert.deepEqual(back.formats, []);
});

test("real /api/vision/channels and /api/projects/new carry every start-page answer including auto vs show storyboard mode", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-start-conv-"));
  const videosDir = path.join(tmp, "videos");
  const channelsDir = path.join(tmp, "channels");
  fs.mkdirSync(videosDir, { recursive: true });
  fs.mkdirSync(channelsDir, { recursive: true });
  const prevVideos = environment.AIDEOS_VIDEOS_DIR;
  const prevChannels = environment.AIDEOS_CHANNELS_DIR;
  environment.AIDEOS_VIDEOS_DIR = videosDir;
  environment.AIDEOS_CHANNELS_DIR = channelsDir;

  createBrand({ displayName: "North Star", brand: { look: "cinematic-3d" } });

  const server = http.createServer((req, res) => {
    const url = (req.url ?? "/").split("?")[0];
    if (!handleProjectsRoute(req, res, url)) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevVideos === undefined) delete environment.AIDEOS_VIDEOS_DIR;
    else environment.AIDEOS_VIDEOS_DIR = prevVideos;
    if (prevChannels === undefined) delete environment.AIDEOS_CHANNELS_DIR;
    else environment.AIDEOS_CHANNELS_DIR = prevChannels;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  // 1. /api/vision/channels exposes the channel's fixed look and sampleFilmIds.
  const chRes = await fetch(`${origin}/api/vision/channels`);
  assert.equal(chRes.status, 200);
  const chData = (await chRes.json()) as { channels: StartChannel[] };
  assert.equal(chData.channels.length, 1);
  assert.equal(chData.channels[0].slug, "north-star");
  assert.equal(chData.channels[0].look, "cinematic-3d");

  // 2. Auto mode + own voice + Short-only disables storyboard gate while keeping own-voice narrator and reel format.
  const autoState = {
    ...freshStartState(),
    text: "How does a compass needle find north?",
    formats: ["tall"] as ("tall" | "wide")[],
    answers: {
      shape: "ok" as const,
      time_tall: 180,
      voice_tall: "own" as const,
      channel: "north-star",
      look: "cine" as const,
      guess: "ok" as const,
      mode: "auto" as const,
    },
    guess: { who: "Curious hikers", feel: "Surprised, then subscribe", music: "Gentle strings" },
  };
  const autoSub = buildStartSubmission(autoState, chData.channels);
  const autoRes = await fetch(`${origin}/api/projects/new`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "compass-auto",
      title: "Compass Auto",
      script: autoState.text,
      autoCompile: true,
      vision: autoSub.vision,
      storyboardMode: autoSub.storyboardMode,
    }),
  });
  assert.equal(autoRes.status, 200);
  assert.equal(storyboardStop("compass-auto", "reel").required, false, "auto mode must disable storyboard gate");
  const autoFilm = readPackageFilm("compass-auto");
  assert.deepEqual(autoFilm?.production?.formats, ["reel"]);
  assert.equal(autoFilm?.production?.narrator, "owner");
  assert.equal(autoFilm?.production?.brand?.look, "cinematic-3d");
  const autoVision = readVision("compass-auto")?.answers;
  assert.equal(autoVision?.audience, "Curious hikers");
  assert.equal(autoVision?.feeling, "Surprised, then subscribe");
  assert.equal(autoVision?.music, "Gentle strings");
  assert.match(filmContextText("compass-auto"), /Auto \(run straight through/);

  // 3. Storyboard-first mode enables storyboard gate and dual formats leave formats unset (both).
  const showState = {
    ...freshStartState(),
    text: LONG_SCRIPT,
    script: true,
    formats: ["tall", "wide"] as ("tall" | "wide")[],
    answers: {
      shape: "ok" as const,
      voice_tall: "own" as const,
      voice_wide: "clone" as const,
      channel: "none",
      look: "dark" as const,
      guess: "ok" as const,
      mode: "show" as const,
    },
  };
  const showSub = buildStartSubmission(showState, chData.channels);
  const showRes = await fetch(`${origin}/api/projects/new`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "compass-show",
      title: "Compass Show",
      script: showState.text,
      autoCompile: true,
      vision: showSub.vision,
      storyboardMode: showSub.storyboardMode,
    }),
  });
  assert.equal(showRes.status, 200);
  assert.equal(storyboardStop("compass-show", "long").required, true, "show mode must enable storyboard gate");
  assert.equal(storyboardStop("compass-show", "reel").required, true);
  const showFilm = readPackageFilm("compass-show");
  assert.equal(showFilm?.production?.formats, undefined, "both shapes should leave formats open for both");
  assert.equal(showFilm?.production?.narrator, "cloned");
  assert.equal(showFilm?.production?.shortNarrator, "owner");
  const showContext = filmContextText("compass-show");
  assert.match(showContext, /Dark glass/);
  assert.match(showContext, /Short \(9:16\): as long as the pasted script, I record it/);
  assert.match(showContext, /Wide film \(16:9\): as long as the pasted script, My cloned voice/);
  assert.match(showContext, /keep every spoken word exactly as written/);
});

test("start conversation microphone uses Studio on-device recognizer only and never falls back to browser SpeechRecognition", () => {
  const src = fs.readFileSync(
    path.join(process.cwd(), "editor", "src", "components", "shell", "StartConversation.tsx"),
    "utf8",
  );
  assert.match(src, /followVoiceOnDevice/);
  assert.match(src, /readFollowStatus/);
  assert.match(src, /followAvailable \?/);
  assert.doesNotMatch(src, /SpeechRecognition|webkitSpeechRecognition/);
});
