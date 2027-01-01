/**
 * File Description: Tests that encode the owner's rule of 2026-12-25: nothing about a new film is planned before the owner
 * was asked what it should be, in one message; the channel and the voice need a real answer for every film; and a film
 * made before this step existed still runs.
 * Inputs and outputs: throwaway channels and film packages -> assertions on the refusal, the saved answers and the voice used.
 * Used by: bun run test / npm test (backend glob).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import "../testSupport/fixtureVideosDir";
import { askedFormat, VISION_QUESTIONS, YOU_DECIDE } from "../../src/vision";
import { initChannelProfile, readChannelProfile } from "../channels/store";
import { writeDesignBrief } from "../designSpec/brief";
import { environment } from "../env";
import { filmContextText } from "../filmContext";
import { runDirector } from "../pipeline/director";
import { packageDir } from "../pipeline/filmStore";
import { runProduction } from "../pipeline/run";
import { jobPrompt } from "../team/jobPrompt";
import type { Work } from "../team/types";
import { answerFixtureVision, runFixtureProduction } from "../testSupport/fixtureProduction";
import { loadFixtureFilm } from "../testSupport/fixtureFilms";
import { writeFixtureFilm } from "../testSupport/writeFixtureFilm";
import { readVision, requireVision, saveVision, voiceForVision } from "./store";

const channels = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-vision-test-"));
const previousChannels = environment.AIDEOS_CHANNELS_DIR;
environment.AIDEOS_CHANNELS_DIR = channels;
initChannelProfile("story-lab", "multi-style-lab");

const slugs: string[] = [];
// Names a film nobody made yet, removed when the tests end.
function newFilm(): string {
  const slug = `vision-${Date.now().toString(36)}-${slugs.length}`;
  slugs.push(slug);
  return slug;
}

after(() => {
  for (const slug of slugs) fs.rmSync(packageDir(slug), { recursive: true, force: true });
  fs.rmSync(channels, { recursive: true, force: true });
  if (previousChannels === undefined) delete environment.AIDEOS_CHANNELS_DIR;
  else environment.AIDEOS_CHANNELS_DIR = previousChannels;
});

const LEFT_TO_AGENT = { feeling: YOU_DECIDE, audience: YOU_DECIDE, style: YOU_DECIDE, music: YOU_DECIDE, shape: YOU_DECIDE, extra: YOU_DECIDE };

test("a new film stops, before anything is written, with every question to ask", async () => {
  const slug = newFilm();
  const asksEverything = (error: unknown) => {
    assert.match(String(error), /needs_vision/);
    for (const question of Object.values(VISION_QUESTIONS)) assert.ok(String(error).includes(question.ask), `the message leaves out "${question.ask}"`);
    return true;
  };
  await assert.rejects(runProduction({ script: "A cache keeps answers close.", slug }), asksEverything);
  await assert.rejects(runDirector({ prompt: "a film about caches", slug, generateScreenplay: () => assert.fail("a script was drafted before the owner was asked") }), asksEverything);
  assert.equal(fs.existsSync(packageDir(slug)), false);
});

test("the owner may leave a choice to the agent, except the channel and the voice", () => {
  const slug = newFilm();
  assert.throws(() => saveVision(slug, LEFT_TO_AGENT, "an agent"), (error: Error) =>
    error.message.includes(VISION_QUESTIONS.channel.ask) && error.message.includes(VISION_QUESTIONS.voice.ask) && !error.message.includes(VISION_QUESTIONS.music.ask));
  assert.throws(() => saveVision(slug, { ...LEFT_TO_AGENT, channel: YOU_DECIDE, voice: "cloned-voice" }, "an agent"), /is not a channel.*story-lab, none/);
  assert.throws(() => saveVision(slug, { ...LEFT_TO_AGENT, channel: "story-lab", voice: YOU_DECIDE }, "an agent"), /Whose voice/);
  assert.equal(readVision(slug), undefined, "a refused answer was saved");

  saveVision(slug, { ...LEFT_TO_AGENT, channel: "story-lab", voice: "own-recording" }, "an agent");
  saveVision(slug, { music: "slow piano" }, "an agent");
  assert.equal(readVision(slug)?.answers.channel, "story-lab", "changing one answer lost another");
  assert.match(filmContextText(slug), /slow piano/, "agents are not told the answer");
});

// The owner's wish (2026-12-27): a film planned tall has one script and one recording, so it is made in that shape alone.
test("the answer about the shape says when a film has only one", () => {
  const asked = ["About 2 minutes, tall", "60 seconds, vertical", "3 minutes, wide", "90 seconds, wide and tall", "a short film", "You decide"].map((shape) => askedFormat({ shape }));
  assert.deepEqual(asked, ["reel", "reel", "long", undefined, undefined, undefined]);
});

test("a run cannot use another voice than the one the owner chose", () => {
  const slug = newFilm();
  answerFixtureVision(slug);
  const cloned = readVision(slug);
  const kokoroChannel = { backend: "kokoro", voice: "af_heart" } as const;
  assert.deepEqual(voiceForVision(cloned, { named: {}, fromChannel: kokoroChannel, silent: false }), { backend: "vcd", voice: undefined }, "a channel's voice went to another synthesizer");
  assert.throws(() => voiceForVision(cloned, { named: { backend: "kokoro" }, fromChannel: {}, silent: false }), /their cloned voice/);
  assert.throws(() => voiceForVision(cloned, { named: {}, fromChannel: {}, silent: true }), /timed without a voice/);
  assert.throws(() => voiceForVision(saveVision(slug, { voice: "other-voice" }, "an agent"), { named: {}, fromChannel: { backend: "vcd" }, silent: false }), /another computer voice/);
  assert.throws(() => voiceForVision(saveVision(slug, { voice: "no-voice" }, "an agent"), { named: {}, fromChannel: {}, silent: false }), /no voice/);
});

test("a run never replaces the owner's own recording with a computer voice", async () => {
  const slug = newFilm();
  const take = path.join(packageDir(slug), "voice-booth", "takes", "long-20261225T100000Z-abc123");
  fs.mkdirSync(take, { recursive: true });
  for (const file of [path.join(take, "master.wav"), path.join(packageDir(slug), "voiceover.wav")]) fs.writeFileSync(file, "the owner's voice");
  await assert.rejects(runFixtureProduction({ script: "## 0:00 - Kite\n[NARRATION] A kite is afraid of the wind.", slug, stopAfter: "narrate" }), /the owner's own recording/);
  assert.equal(fs.readFileSync(path.join(packageDir(slug), "voiceover.wav"), "utf8"), "the owner's voice");
});

test("a film made before the vision step still runs without one", () => {
  const slug = newFilm();
  fs.mkdirSync(packageDir(slug), { recursive: true });
  fs.writeFileSync(path.join(packageDir(slug), "film.json"), "{}");
  assert.equal(requireVision(slug), undefined);
  assert.equal(filmContextText(slug), "");
});

test("team prompts and design brief carry the channel end-card handle, handle precedence, missing-channel fallback, and the owner's own visual words", () => {
  // Use a dedicated channel slug so the shared story-lab fixture is never mutated.
  initChannelProfile("harbor-handle-lab", "multi-style-lab");
  const { filePath, raw } = readChannelProfile("harbor-handle-lab");
  const publishing = (raw.publishing as Record<string, unknown> | undefined) ?? {};
  fs.writeFileSync(filePath, JSON.stringify({
    ...raw,
    publishing: { ...publishing, youtubeHandle: "@HarborLabFallback" },
    brand: { handles: { youtube: "@HarborLabYT" }, endCard: { handle: "@HarborEndCard" } },
  }, null, 2));

  const slug = newFilm();
  writeFixtureFilm(slug, { ...loadFixtureFilm("fixture-canvas-a"), id: slug });
  const styleWords = "Rich painted architectural diagrams with warm depth, never bare flat outline icons";
  saveVision(slug, { ...LEFT_TO_AGENT, channel: "harbor-handle-lab", voice: "own-recording", style: styleWords }, "the owner in the Studio");

  const ctx = filmContextText(slug);
  assert.match(ctx, /@HarborEndCard/, "brand.endCard.handle must take precedence over publishing.youtubeHandle");
  assert.match(ctx, /do not ask the owner to confirm it against the channel slug/i);
  assert.ok(ctx.includes(styleWords));

  const makeWork = (job: Work["job"]): Work => ({
    id: `w-${job}`,
    job,
    seat: { agent: "claude" },
    what: "Make the film",
    state: "working",
    startedAt: new Date().toISOString(),
  });
  for (const job of ["orchestrator", "pictures", "review"] as const) {
    const prompt = jobPrompt(slug, makeWork(job));
    assert.match(prompt, /@HarborEndCard/, `${job} prompt must include configured end-card handle`);
    assert.ok(prompt.includes(styleWords), `${job} prompt must carry the owner's verbatim visual words`);
  }
  const reviewPrompt = jobPrompt(slug, makeWork("review"));
  assert.match(reviewPrompt, /bare flat icons on empty black.*real fault for pictures/i);
  assert.match(reviewPrompt, /do not flag the channel's configured end-card handle/i);

  const briefPath = writeDesignBrief(slug);
  const brief = fs.readFileSync(briefPath, "utf8");
  assert.ok(brief.includes(styleWords), "design BRIEF.md must carry the owner's visual words");
  assert.match(brief, /rather than bare flat outline icons floating on an empty black background/i);

  // If a channel profile is later removed from disk, team prompts must not crash and still carry vision + frozen brand facts.
  const frozenSlug = newFilm();
  const baseFilm = loadFixtureFilm("fixture-canvas-a");
  writeFixtureFilm(frozenSlug, {
    ...baseFilm,
    id: frozenSlug,
    production: {
      ...baseFilm.production,
      brand: { displayName: "Frozen Channel", slug: "harbor-handle-lab", endCard: { handle: "@FrozenHandle" } },
    },
  });
  saveVision(frozenSlug, { ...LEFT_TO_AGENT, channel: "harbor-handle-lab", voice: "own-recording", style: styleWords }, "the owner in the Studio");
  fs.rmSync(path.dirname(filePath), { recursive: true, force: true });
  const missingChannelPrompt = jobPrompt(frozenSlug, makeWork("orchestrator"));
  assert.match(missingChannelPrompt, /@FrozenHandle/, "frozen brand handle must survive channel removal");
  assert.ok(missingChannelPrompt.includes(styleWords), "vision style must survive channel removal");
});
