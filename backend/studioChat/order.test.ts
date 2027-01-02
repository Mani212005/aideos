/**
 * File Description: Tests for the opening order card of the Studio film chat: verifies that readFilmOrder reads only the real files handed to the model (vision, film production, channel look, owner storyboard, script), and that orderCardModel formats the model seat, folds long scripts cleanly, and copies the exact unfolded order.
 * Inputs and outputs: scratch film packages and channel profiles -> FilmOrder records and formatted card lines/previews/copy text.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { initChannelProfile, resolveChannelProfilePath } from "../channels/store";
import { EXPLAINER_RULES } from "../channels/rules";
import { settleFilm } from "../filmSettings";
import { writeFilm } from "../pipeline/filmStore";
import { plainTextToTaggedScript } from "../scriptIntake";
import { parseOwnerStoryboardUploads, saveOwnerStoryboard } from "../storyboard/ownerStoryboard";
import { saveVision } from "../vision/store";
import { readFilmOrder } from "./order";
import type { Connection } from "../agentRun/connectionTypes";
import type { Seat, Team } from "../team/types";
import {
  extractOrderScript,
  foldScript,
  formatOrderModel,
  isStartOrderWish,
  orderCopyText,
  orderLinesWithModel,
  START_WISH_PREFIX,
} from "../../editor/src/components/chat/orderCardModel";
import type { Film } from "../../src/dl/schema";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2m8AAAAASUVORK5CYII=",
  "base64",
);
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG.toString("base64")}`;

function minimalFilm(id: string, production?: Film["production"]): Film {
  return {
    id,
    title: "Test Film",
    fps: 30,
    chapters: ["Start"],
    canvas: {
      nodes: [
        { id: "intro", label: "Intro", x: -200, y: -100, w: 230, h: 110 },
        { id: "end", label: "End", x: 160, y: -100, w: 230, h: 70 },
      ],
      edges: [{ from: "intro", to: "end", dashed: false }],
    },
    shots: [
      { id: "shot-1", dur: 10, look: "intro", move: "cut", stage: "none", drift: false, zoom: 1, blocks: [] },
    ],
    ...(production ? { production } : {}),
  } as Film;
}

function withScratchEnv(t: test.TestContext): { videosDir: string; channelsDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-order-test-"));
  const videosDir = path.join(root, "videos");
  const channelsDir = path.join(root, "channels");
  fs.mkdirSync(videosDir, { recursive: true });
  fs.mkdirSync(channelsDir, { recursive: true });
  const prevVideos = process.env.AIDEOS_VIDEOS_DIR;
  const prevChannels = process.env.AIDEOS_CHANNELS_DIR;
  process.env.AIDEOS_VIDEOS_DIR = videosDir;
  process.env.AIDEOS_CHANNELS_DIR = channelsDir;
  t.after(() => {
    if (prevVideos === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = prevVideos;
    if (prevChannels === undefined) delete process.env.AIDEOS_CHANNELS_DIR;
    else process.env.AIDEOS_CHANNELS_DIR = prevChannels;
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { videosDir, channelsDir };
}

test("readFilmOrder returns undefined for a film without vision.json", (t) => {
  const { videosDir } = withScratchEnv(t);
  fs.mkdirSync(path.join(videosDir, "legacy-film"), { recursive: true });
  writeFilm("legacy-film", minimalFilm("legacy-film"), { owner: false, baseRev: null });
  assert.equal(readFilmOrder("legacy-film"), undefined);
});

test("readFilmOrder reflects exact choices for a no-channel film without inventing optional answers", (t) => {
  const { videosDir } = withScratchEnv(t);
  const pkg = path.join(videosDir, "plain-idea");
  fs.mkdirSync(pkg, { recursive: true });
  const answers = {
    channel: "none",
    voice: "own-recording" as const,
    feeling: "You decide",
    audience: "You decide",
    style: "You decide",
    music: "You decide",
    shape: "2 minutes, wide",
    extra: "You decide",
  };
  const production = settleFilm(answers, { formats: ["long"] }).controls;
  saveVision("plain-idea", answers, "the owner in the Studio");
  writeFilm("plain-idea", minimalFilm("plain-idea", production), { owner: false, baseRev: null });
  fs.writeFileSync(path.join(pkg, "script.md"), "Why does the sea stay salty?", "utf8");

  const order = readFilmOrder("plain-idea");
  assert.ok(order);
  assert.deepEqual(order.lines, [
    { label: "Format", value: "2 minutes, wide" },
    { label: "Voice", value: "I will record it myself" },
    { label: "Cuts", value: "Own pace" },
    { label: "Channel", value: "No channel" },
    { label: "Look", value: "You decide" },
  ]);
  assert.deepEqual(order.pictures, []);
  assert.equal(order.script, "Why does the sea stay salty?");
});

test("readFilmOrder unwraps empty auto-generated tags from plain-text script.md while keeping owner visual notes verbatim", (t) => {
  const { videosDir } = withScratchEnv(t);
  const answers = {
    channel: "none",
    voice: "own-recording" as const,
    feeling: "You decide",
    audience: "You decide",
    style: "You decide",
    music: "You decide",
    shape: "wide",
    extra: "You decide",
  };
  const production = settleFilm(answers, { formats: ["long"] }).controls;

  const plainPkg = path.join(videosDir, "auto-tagged");
  fs.mkdirSync(plainPkg, { recursive: true });
  saveVision("auto-tagged", answers, "the owner in the Studio");
  writeFilm("auto-tagged", minimalFilm("auto-tagged", production), { owner: false, baseRev: null });
  fs.writeFileSync(path.join(plainPkg, "script.md"), plainTextToTaggedScript("First paragraph.\n\nSecond paragraph."), "utf8");
  const plainOrder = readFilmOrder("auto-tagged");
  assert.ok(plainOrder);
  assert.equal(plainOrder.script, "First paragraph.\n\nSecond paragraph.");

  const taggedPkg = path.join(videosDir, "owner-tagged");
  fs.mkdirSync(taggedPkg, { recursive: true });
  saveVision("owner-tagged", answers, "the owner in the Studio");
  writeFilm("owner-tagged", minimalFilm("owner-tagged", production), { owner: false, baseRev: null });
  const authored = "## 0:00-0:10 - Opening\n\n[VISUAL]\nA bright harbor at dawn.\n\n[NARRATION]\nThe harbor wakes early.";
  fs.writeFileSync(path.join(taggedPkg, "script.md"), authored, "utf8");
  const taggedOrder = readFilmOrder("owner-tagged");
  assert.ok(taggedOrder);
  assert.equal(taggedOrder.script, authored);
});

test("readFilmOrder includes channel display name, Cinematic 3D look, cuts, filled demands, and uploaded pictures", (t) => {
  const { videosDir } = withScratchEnv(t);
  const { profile } = initChannelProfile("studio-lab", "tech-explainer", { displayName: "Studio Lab" });
  profile.rules = EXPLAINER_RULES;
  profile.brand = { look: "cinematic-3d" };
  fs.writeFileSync(resolveChannelProfilePath("studio-lab"), JSON.stringify(profile, null, 2), "utf8");

  const pkg = path.join(videosDir, "rich-film");
  fs.mkdirSync(pkg, { recursive: true });
  const answers = {
    channel: "studio-lab",
    voice: "cloned-voice" as const,
    feeling: "Curious and ready to try it",
    audience: "Curious beginners",
    style: "Warm amber key light",
    music: "Soft acoustic pulse",
    shape: "You decide",
    extra: "End with the three-step summary",
    ground: "plain" as const,
  };
  const production = settleFilm(answers, { formats: ["reel"], cutOnBeat: "on" }).controls;
  saveVision("rich-film", answers, "the owner in the Studio");
  writeFilm("rich-film", minimalFilm("rich-film", production), { owner: false, baseRev: null });
  const decoded = parseOwnerStoryboardUploads([
    { name: "chart-1.png", dataUrl: TINY_PNG_DATA_URL },
    { name: "chart-2.png", dataUrl: TINY_PNG_DATA_URL },
  ]);
  saveOwnerStoryboard("rich-film", decoded);

  const order = readFilmOrder("rich-film");
  assert.ok(order);
  assert.deepEqual(order.lines, [
    { label: "Format", value: "Tall (9:16)" },
    { label: "Voice", value: "My cloned voice" },
    { label: "Cuts", value: "On the beat, Quick pace, 30 fps" },
    { label: "Channel", value: "Studio Lab" },
    { label: "Look", value: "Cinematic 3D, Warm amber key light" },
    { label: "Feeling", value: "Curious and ready to try it" },
    { label: "Audience", value: "Curious beginners" },
    { label: "Music", value: "Soft acoustic pulse" },
    { label: "Notes", value: "End with the three-step summary" },
    { label: "Background", value: "Plain" },
  ]);
  assert.equal(order.pictures.length, 2);
  assert.deepEqual(order.pictures.map((p) => [p.order, p.name]), [
    [1, "chart-1.png"],
    [2, "chart-2.png"],
  ]);
});

test("orderCardModel extracts exact script, formats single or multi-model seats, folds long scripts, and copies full text", () => {
  const connections: Connection[] = [
    {
      id: "opencode",
      name: "OpenCode",
      installUrl: "https://opencode.ai",
      can: ["orchestrator", "script", "pictures", "flow", "review"],
      paints: false,
      checkedAt: "2027-01-02T00:00:00.000Z",
      enabled: true,
      state: "connected",
      models: [{ id: "opencode/crux-alpha-free", name: "Crux-Alpha Free", efforts: ["low", "medium", "high", "xhigh"], free: true }],
    },
    {
      id: "claude",
      name: "Claude",
      installUrl: "https://claude.ai",
      can: ["orchestrator", "script", "pictures", "flow", "review"],
      paints: false,
      checkedAt: "2027-01-02T00:00:00.000Z",
      enabled: true,
      state: "connected",
      models: [{ id: "opus", name: "Opus", efforts: ["medium", "high"] }],
    },
  ];
  const oneSeat: Seat = { agent: "opencode", model: "opencode/crux-alpha-free", effort: "xhigh" };
  const oneTeam: Team = {
    orchestrator: oneSeat,
    script: oneSeat,
    pictures: oneSeat,
    flow: oneSeat,
    review: oneSeat,
  };
  assert.equal(
    formatOrderModel(oneSeat, oneTeam, connections),
    "OpenCode \u00b7 Crux-Alpha Free \u00b7 Extra high",
  );

  const mixedTeam: Team = {
    ...oneTeam,
    review: { agent: "claude", model: "opus", effort: "high" },
  };
  const mixedLabel = formatOrderModel(oneSeat, mixedTeam, connections);
  assert.ok(mixedLabel);
  assert.match(mixedLabel, /Lead: OpenCode · Crux-Alpha Free · Extra high/);
  assert.match(mixedLabel, /Check: Claude · Opus · High/);

  const longScript = Array.from({ length: 10 }, (_, i) => `Line ${i + 1}: Explaining how memory works in detail.`).join("\n");
  assert.equal(isStartOrderWish(`${START_WISH_PREFIX}${longScript}`), true);
  assert.equal(extractOrderScript(`${START_WISH_PREFIX}${longScript}`, "fallback"), longScript);
  assert.equal(extractOrderScript(undefined, "fallback"), "fallback");

  const shortFold = foldScript("One short line.");
  assert.equal(shortFold.folded, false);
  assert.equal(shortFold.preview, "One short line.");

  const longFold = foldScript(longScript);
  assert.equal(longFold.folded, true);
  assert.equal(longFold.lineCount, 10);
  assert.ok(longFold.preview.endsWith("..."));
  assert.ok(!longFold.preview.includes("Line 10:"));

  const lines = orderLinesWithModel(
    {
      lines: [
        { label: "Format", value: "Wide (16:9)" },
        { label: "Look", value: "You decide" },
        { label: "Music", value: "Calm piano" },
      ],
      pictures: [{ order: 1, file: "01-abcdef123456.png", name: "chart.png" }],
      script: longScript,
      at: "2027-01-02T04:00:00.000Z",
    },
    "OpenCode \u00b7 Crux-Alpha Free \u00b7 Extra high",
  );
  assert.deepEqual(lines.map((l) => l.label), ["Format", "Look", "Model", "Music"]);

  const copied = orderCopyText(lines, [{ order: 1, file: "01-abcdef123456.png", name: "chart.png" }], longScript);
  assert.match(copied, /^Format: Wide \(16:9\)\nLook: You decide\nModel: OpenCode · Crux-Alpha Free · Extra high\nMusic: Calm piano\nPictures: 1\. chart\.png\n\nScript:\nLine 1:/);
  assert.ok(copied.includes("Line 10: Explaining how memory works in detail."), "copy text always holds the full unfolded script");
});
