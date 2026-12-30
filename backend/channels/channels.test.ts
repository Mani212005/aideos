/**
 * File Description: Unit, CLI smoke, and review silence-tolerance tests for the local multi-channel brand layer.
 * Inputs and outputs: temporary AIDEOS_CHANNELS_DIR folders and synthetic review inputs -> assertions on schema, templates, store, CLI, and silence gates.
 * Used by: bun run test (scripts/bunTest.ts).
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { environment } from "../env";
import { buildDirectorRequest, buildFilmProductionRequest } from "../cli";
import { evaluateCriteria, narrationFlow, type ReviewInputs } from "../review/criteria";
import type { RenderFacts } from "../review/renderFacts";
import type { VideoFacts } from "../review/types";
import {
  CHANNEL_TEMPLATE_IDS,
  assertValidChannelSlug,
  parseChannelProfile,
} from "./schema";
import {
  buildChannelDirectorNote,
  getChannelsDir,
  initChannelProfile,
  listChannelProfiles,
  loadChannelProfile,
  resolveChannelDefaults,
  updateChannelRules,
} from "./store";
import { createProfileFromTemplate } from "./templates/index";

const REPO_ROOT = path.resolve(__dirname, "../..");

// Runs a test callback with an isolated temporary AIDEOS_CHANNELS_DIR and restores the prior value afterwards.
function withTempChannelsDir<T>(fn: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-channels-test-"));
  const prev = environment.AIDEOS_CHANNELS_DIR;
  environment.AIDEOS_CHANNELS_DIR = dir;
  try {
    return fn(dir);
  } finally {
    if (prev === undefined) delete environment.AIDEOS_CHANNELS_DIR;
    else environment.AIDEOS_CHANNELS_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Builds minimal ReviewInputs with a configurable in-sentence pause to verify silence-gate tolerance.
function makeReviewInputsWithPause(pauseSec: number, overrides: Partial<ReviewInputs> = {}): ReviewInputs {
  const words = [
    { word: "The", start: 0.2, end: 0.4 },
    { word: "corridor", start: 0.45, end: 0.9 },
    { word: "fell", start: 0.95, end: 1.2 },
    { word: "quiet", start: 1.2 + pauseSec, end: 1.6 + pauseSec },
    { word: "outside.", start: 1.65 + pauseSec, end: 2.1 + pauseSec },
    { word: "Then", start: 2.4 + pauseSec, end: 2.7 + pauseSec },
    { word: "the", start: 2.75 + pauseSec, end: 2.9 + pauseSec },
    { word: "lantern", start: 2.95 + pauseSec, end: 3.4 + pauseSec },
    { word: "blinked.", start: 3.45 + pauseSec, end: 3.9 + pauseSec },
  ];
  const durationSec = 4.5 + pauseSec;
  const video: VideoFacts = {
    path: "synthetic-reel.mp4",
    width: 1080,
    height: 1920,
    fps: 30,
    durationSec,
    containerDurationSec: durationSec,
    audioDurationSec: durationSec,
    hasAudio: true,
  };
  const render: RenderFacts = {
    stageClearTimes: [],
    hardCutTimes: [],
    staticRuns: [],
    persistence: { median: 0.95, p10: 0.9, min: 0.88, weakest: [], samples: 30 },
    meanCoverage: 0.3,
    samples: [],
    ocrRan: false,
    stage: { storyOnly: false, measuredSec: durationSec, groundLevel: 0.1, captionCardExcluded: false },
  };
  return {
    format: "reel",
    direction: "cinema",
    video,
    render,
    film: null,
    narration: {
      timed: true,
      words,
      text: words.map((w) => w.word).join(" "),
    },
    loudness: { integratedLufs: -16, truePeakDb: -1.5 },
    silences: [{ start: 1.2, end: 1.2 + pauseSec }],
    ...overrides,
  };
}

// Runs the backend CLI in a subprocess against an isolated temporary AIDEOS_CHANNELS_DIR.
function runChannelCli(channelsDir: string, args: string[]) {
  return spawnSync("node", ["--import", "tsx", path.join(REPO_ROOT, "backend/cli.ts"), ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      AIDEOS_CHANNELS_DIR: channelsDir,
      NO_COLOR: "1",
    },
  });
}

test("channels schema validates built-in templates and enforces invariants", () => {
  for (const templateId of CHANNEL_TEMPLATE_IDS) {
    const profile = createProfileFromTemplate(`sample-${templateId}`, templateId);
    assert.equal(profile.schema, "aideos.channel/1");
    assert.equal(profile.publishing.youtubeHandle, undefined);
    assert.ok(profile.visual.allowedLenses.includes(profile.visual.defaultLens));
  }

  assert.equal(assertValidChannelSlug("my-channel-2"), "my-channel-2");
  assert.throws(() => assertValidChannelSlug("../escape"), /Invalid channel slug/);
  assert.throws(() => assertValidChannelSlug("Upper_Case"), /Invalid channel slug/);

  const badLens = createProfileFromTemplate("bad-lens", "tech-explainer");
  assert.throws(
    () =>
      parseChannelProfile({
        ...badLens,
        visual: { ...badLens.visual, defaultLens: "unknown-lens" },
      }),
    /Invalid channel profile/,
  );

  // Legacy saved channel files referencing removed lenses still open and resolve to live-stage.
  for (const legacyLens of ["expressive-2d", "miniature-set", "painters-desk", "darkroom"]) {
    const parsed = parseChannelProfile({
      ...badLens,
      visual: { ...badLens.visual, defaultLens: legacyLens, allowedLenses: [legacyLens, "darkroom"] },
    });
    assert.equal(parsed.visual.defaultLens, "live-stage");
    assert.deepEqual(parsed.visual.allowedLenses, ["live-stage"]);
  }

  // Legacy saved channel files carrying removed fields and removed lenses still open cleanly.
  const legacySaved = {
    schema: "aideos.channel/1",
    slug: "legacy-horror",
    displayName: "Legacy Horror",
    identityMode: "signature-world",
    description: "Saved before unused fields were removed",
    visual: {
      defaultLens: "painters-desk",
      allowedLenses: ["painters-desk", "darkroom"],
      cadence: "on-2s",
      darkroomPreset: "watercolor-paper",
      visualBibleDir: "visual-bible",
      defaultRecipe: "obsidian-blueprint",
    },
    audio: {
      voiceProvider: "vcd",
      voiceId: "my-voice",
      pacingMode: "atmospheric-silence",
      allowSilencePauses: true,
      musicMood: "dark-ambient-strings",
    },
    artSourcing: {
      mode: "agent-plus-api",
      optionalApiProvider: "legacy-provider",
    },
    format: {
      defaultAspect: "9:16",
      targetDurationSec: 75,
    },
    publishing: {
      youtubeHandle: "@legacy_horror",
      youtubeChannelId: "UC_LEGACY_0001",
      accountLabel: "legacy-account",
    },
    qualityRubric: {
      minSilenceToleranceSec: 4.5,
      requireVisualBible: true,
    },
  };
  const parsedLegacy = parseChannelProfile(legacySaved);
  assert.equal(parsedLegacy.visual.defaultLens, "live-stage");
  assert.deepEqual(parsedLegacy.visual.allowedLenses, ["live-stage"]);
  assert.equal(parsedLegacy.visual.defaultDirection, "cinema");
  assert.equal("defaultRecipe" in parsedLegacy.visual, false);
  assert.equal(parsedLegacy.visual.cadence, "on-2s");
  assert.equal(parsedLegacy.audio.allowSilencePauses, true);
  assert.equal(parsedLegacy.publishing.youtubeHandle, "@legacy_horror");
  assert.equal(parsedLegacy.qualityRubric.minSilenceToleranceSec, 4.5);
  assert.equal("artSourcing" in parsedLegacy, false);
  assert.equal("pacingMode" in parsedLegacy.audio, false);
  assert.equal("musicMood" in parsedLegacy.audio, false);
  assert.equal("targetDurationSec" in parsedLegacy.format, false);
  assert.equal("youtubeChannelId" in parsedLegacy.publishing, false);
  assert.equal("accountLabel" in parsedLegacy.publishing, false);
  assert.equal("requireVisualBible" in parsedLegacy.qualityRubric, false);
});

test("channels store initializes, lists, loads, and resolves defaults in AIDEOS_CHANNELS_DIR", () => {
  withTempChannelsDir((dir) => {
    assert.equal(getChannelsDir(), path.resolve(dir));
    assert.deepEqual(listChannelProfiles(), []);

    const lab = initChannelProfile("sample-lab", "multi-style-lab", {
      displayName: "Sample Lab",
      youtubeHandle: "@sample_lab",
      voiceProvider: "vcd",
      voiceId: "my-voice",
    });
    assert.equal(fs.existsSync(lab.profilePath), true);
    assert.equal(fs.existsSync(lab.visualBibleDir), true);
    assert.equal(fs.existsSync(path.join(lab.visualBibleDir, "README.md")), true);

    assert.throws(
      () => initChannelProfile("sample-lab", "multi-style-lab"),
      /already exists/,
    );

    const horror = initChannelProfile("sample-horror", "watercolor-horror");
    assert.equal(horror.profile.visual.defaultLens, "live-stage");
    assert.equal(horror.profile.visual.cadence, "on-2s");
    assert.equal(horror.profile.audio.allowSilencePauses, true);

    const listed = listChannelProfiles();
    assert.deepEqual(
      listed.map((p) => p.slug),
      ["sample-horror", "sample-lab"],
    );

    const loaded = loadChannelProfile("sample-lab");
    assert.equal(loaded.publishing.youtubeHandle, "@sample_lab");

    const horrorDefaults = resolveChannelDefaults("sample-horror");
    assert.equal(horrorDefaults.allowSilencePauses, true);
    assert.equal(horrorDefaults.silenceToleranceSec, 4.5);
    assert.equal(horrorDefaults.direction, "cinema");
    assert.equal(horrorDefaults.cadence, "on-2s");
    assert.deepEqual(horrorDefaults.formats, ["reel"]);
    assert.match(buildChannelDirectorNote(horrorDefaults.profile), /cadence=on-2s/);

    updateChannelRules("sample-horror", () => ({
      motion: { rule: "Smooth 60 for tests.", sets: { cadence: "smooth-60" } },
    }));
    assert.equal(resolveChannelDefaults("sample-horror").cadence, "smooth-60");

    const labDefaults = resolveChannelDefaults("sample-lab");
    assert.equal(labDefaults.allowSilencePauses, false);
    assert.equal(labDefaults.cadence, "cinema-30");
    assert.equal(labDefaults.ttsBackend, "vcd");
    assert.equal(labDefaults.voice, "my-voice");
  });
});

test("CLI channel init, list, and show work end to end against AIDEOS_CHANNELS_DIR", () => {
  withTempChannelsDir((dir) => {
    const emptyList = runChannelCli(dir, ["channel", "list"]);
    assert.equal(emptyList.status, 0, emptyList.stderr);
    assert.match(emptyList.stdout, /No channels found/);

    const init = runChannelCli(dir, [
      "channel",
      "init",
      "midnight-ink",
      "--template",
      "watercolor-horror",
      "--name",
      "Midnight Ink",
      "--handle",
      "@midnight_ink_test",
    ]);
    assert.equal(init.status, 0, init.stderr);
    assert.match(init.stdout, /Initialized channel "midnight-ink"/);

    const listed = runChannelCli(dir, ["channel", "list", "--json"]);
    assert.equal(listed.status, 0, listed.stderr);
    const parsedList = JSON.parse(listed.stdout) as { channels: Array<{ slug: string }> };
    assert.deepEqual(
      parsedList.channels.map((c) => c.slug),
      ["midnight-ink"],
    );

    const shown = runChannelCli(dir, ["channel", "show", "midnight-ink", "--json"]);
    assert.equal(shown.status, 0, shown.stderr);
    const parsedShow = JSON.parse(shown.stdout) as {
      profile: {
        slug: string;
        visual: { defaultLens: string; cadence: string };
        audio: { allowSilencePauses: boolean };
        publishing: { youtubeHandle?: string };
      };
    };
    assert.equal(parsedShow.profile.slug, "midnight-ink");
    assert.equal(parsedShow.profile.visual.defaultLens, "live-stage");
    assert.equal(parsedShow.profile.visual.cadence, "on-2s");
    assert.equal(parsedShow.profile.audio.allowSilencePauses, true);
    assert.equal(parsedShow.profile.publishing.youtubeHandle, "@midnight_ink_test");
  });
});

test("review silence gates honor allowSilencePauses for atmospheric channels without loosening defaults", () => {
  const pauseSec = 2.6;

  // Default behavior (no channel / allowSilencePauses unset): 2.6s mid-sentence pause fails both narration-flow gate and pacing dead-air check.
  const defaultInputs = makeReviewInputsWithPause(pauseSec);
  const defaultFlow = narrationFlow(defaultInputs);
  assert.equal(defaultFlow.status, "fail");
  const defaultPacing = evaluateCriteria(defaultInputs).find((c) => c.key === "pacing");
  assert.equal(defaultPacing?.status, "fail");

  // Watercolor-horror channel defaults (allowSilencePauses: true, silenceToleranceSec: 4.5): 2.6s dramatic pause passes both checks.
  const horrorInputs = makeReviewInputsWithPause(pauseSec, {
    channel: "watercolor-horror",
    allowSilencePauses: true,
    silenceToleranceSec: 4.5,
  });
  const horrorFlow = narrationFlow(horrorInputs);
  assert.equal(horrorFlow.status, "pass");
  assert.equal(horrorFlow.metrics.allowSilencePauses, true);
  const horrorPacing = evaluateCriteria(horrorInputs).find((c) => c.key === "pacing");
  assert.equal(horrorPacing?.metrics.deadAirStretches, 0);

  // Even with allowSilencePauses enabled, a broken 6.0s stall beyond silenceToleranceSec still fails the standing gate.
  const brokenInputs = makeReviewInputsWithPause(6.0, {
    channel: "watercolor-horror",
    allowSilencePauses: true,
    silenceToleranceSec: 4.5,
  });
  const brokenFlow = narrationFlow(brokenInputs);
  assert.equal(brokenFlow.status, "fail");
});

test("CLI request builders forward optional --channel slug cleanly", () => {
  const filmReq = buildFilmProductionRequest("# Demo\n## Opening\n[NARRATION] Hello world.", {
    channel: "watercolor-horror",
    resume: true,
    design: "inline",
    designTimeout: "20",
  });
  assert.equal(filmReq.channel, "watercolor-horror");

  const dirReq = buildDirectorRequest("Explain watercolor horror pacing", {
    channel: "watercolor-horror",
    maxAttempts: "3",
    resume: true,
    design: "inline",
    designTimeout: "20",
  });
  assert.equal(dirReq.channel, "watercolor-horror");
});
