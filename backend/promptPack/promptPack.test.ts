/**
 * File Description: Tests of the prompt pack builder against a fixed screenplay. They encode the captain's 2026-12-13 decision that AIDeos must not call paid hosted image or video services: a connected agent uses its own image and video tools, so AIDeos hands it per-shot prompts (set and characters kept apart, a video prompt with a SOUND RULE and timed AUDIO lines, a take and cost log skeleton) as pure text. The expected text below is written out in full; the tests also hold the policy (no named artists, studios or brands, no text in pictures). Per the captain's 2026-12-13 review decisions, the set prompt carries no visual direction, a shot that names none of the given characters gets a set-alone start frame and a warning, and a blocking camera that runs past the shot is warned about.
 * Inputs and outputs: a fixed PromptPackInput -> exact prompts, timings, log skeletons and policy problems.
 * Used by: npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { buildPromptPack, DEFAULT_SOUND_RULE, type PromptPackInput } from "./promptPack";
import { NO_LOGO_RULE, NO_TEXT_RULE } from "../pictures/policy";

const STYLE = "Flat painterly illustration of ancient India, warm sandstone and gold, soft window light.";

/** The fixed screenplay: two shots in a palace hall with a king and an archer. */
const INPUT: PromptPackInput = {
  film: "palace-archery",
  title: "Palace archery",
  style: STYLE,
  setting: "A grand sandstone hall with a long row of carved pillars, lattice windows and a still pool.",
  characters: [
    { id: "king", label: "the king", description: "An elderly king in a green silk robe with a gold crown" },
    { id: "archer", label: "the archer", description: "A young archer in a saffron tunic holding a bow" },
  ],
  shots: [
    { id: "hall", durationSec: 4, chapter: "Hall", narration: "The court waits.", visual: "The king sits at the far end of the hall. Light falls through the lattice." },
    { id: "draw", durationSec: 3, narration: "She draws.", visual: "The archer draws the bow." },
  ],
  blocking: {
    name: "palace-hall",
    cast: [{ id: "king", label: "the king", color: "#2c8a4f" }, { id: "archer", label: "the archer", color: "#d9a21b" }],
    shots: {
      hall: { referenceFile: "blocking/palace-hall-abc/references/hall.png", fov: 50, keyframes: [{ t: 0, position: [0, 1.6, 20], lookAt: [0, 1.3, -5] }, { t: 4, position: [0, 1.1, 11], lookAt: [0, 1.3, -5] }] },
      draw: { referenceFile: "blocking/palace-hall-abc/references/draw.png", fov: 35, keyframes: [{ t: 0, position: [0, 1.5, 3], lookAt: [0, 1.4, -5] }] },
    },
  },
  takes: { hall: [{ take: 1, tool: "codex-video", model: "m1", seed: "7" }, { take: 2, tool: "codex-video", pinned: true }] },
};

test("prompt pack: the fixed screenplay gives the exact set prompt, with the place only and the fixed no-text and no-logo rules", () => {
  const hall = buildPromptPack(INPUT).shots[0];
  assert.equal(
    hall.image.set.prompt,
    [
      STYLE,
      "Empty establishing frame of the set: the place only, with no people, no figures, no creatures and no silhouettes.",
      "A grand sandstone hall with a long row of carved pillars, lattice windows and a still pool.",
      "Camera: push in over 4 s, fast start and a long settle (ease-out-expo), 50 degree vertical field of view.",
      "Match the layout, light and camera of the supplied blocking reference frame: its coloured mannequins only mark where people stand and are not drawn.",
      `${NO_TEXT_RULE} ${NO_LOGO_RULE}`,
    ].join("\n"),
  );
  assert.equal(hall.image.set.referenceImage, "blocking/palace-hall-abc/references/hall.png");
});

test("prompt pack: characters are separate prompts, only for those the shot names, with the blocking colour code", () => {
  const [hall, draw] = buildPromptPack(INPUT).shots;
  assert.deepEqual(hall.image.characters.map((c) => c.id), ["king"]);
  assert.deepEqual(draw.image.characters.map((c) => c.id), ["archer"]);
  assert.equal(
    hall.image.characters[0].prompt,
    [
      STYLE,
      "Character reference for the king: An elderly king in a green silk robe with a gold crown.",
      "One figure only, full body, relaxed neutral pose, plain neutral background, soft even light.",
      "In the blocking reference frame the green mannequin is the king.",
      `${NO_TEXT_RULE} ${NO_LOGO_RULE}`,
    ].join("\n"),
  );
  assert.ok(!hall.image.set.prompt.includes("elderly king"), "the set prompt never carries a character description");
});

test("prompt pack: the video prompt has the visual, a SOUND RULE line and timed AUDIO lines that span the shot", () => {
  const hall = buildPromptPack(INPUT).shots[0];
  assert.equal(
    hall.video.prompt,
    [
      STYLE,
      "The king sits at the far end of the hall. Light falls through the lattice.",
      "Camera: push in over 4 s, fast start and a long settle (ease-out-expo), 50 degree vertical field of view.",
      "Begin on the supplied start frame and keep its place, its characters and its light for the whole clip.",
      "Length: 4 s.",
      "",
      `SOUND RULE: ${DEFAULT_SOUND_RULE}`,
      "",
      "AUDIO:",
      "0-2 s: Foley and ambience that match: The king sits at the far end of the hall.",
      "2-4 s: Foley and ambience that match: Light falls through the lattice.",
      "",
      NO_TEXT_RULE,
    ].join("\n"),
  );
  assert.deepEqual(hall.video.audio.map((b) => b.atSec), [0, 2]);
  assert.equal(hall.video.startFrom, "image.startFrame");
  assert.ok(!hall.video.prompt.includes("The court waits"), "the narration is never in a prompt");
});

test("prompt pack: the agent's own audio beats and sound rule replace the derived ones, in time order", () => {
  const pack = buildPromptPack({
    ...INPUT,
    soundRule: "Exactly two ceremonial sounds: one conch blast and one drum hit.",
    audio: { hall: [{ atSec: 2.5, sound: "One deep drum hit." }, { atSec: 0, sound: "One conch blast." }] },
  });
  const video = pack.shots[0].video.prompt;
  assert.match(video, /SOUND RULE: Exactly two ceremonial sounds: one conch blast and one drum hit\.\n/);
  assert.match(video, /AUDIO:\n0-2\.5 s: One conch blast\.\n2\.5-4 s: One deep drum hit\.\n/);
});

test("prompt pack: the log skeleton continues the take numbers already handed over and leaves unknowns null", () => {
  const [hall, draw] = buildPromptPack(INPUT).shots;
  assert.equal(hall.log.nextTake, 3);
  assert.deepEqual(hall.log.handedOver.map((t) => [t.take, t.pinned ?? false]), [[1, false], [2, true]]);
  assert.deepEqual(hall.log.entry, { take: 3, tool: null, model: null, seed: null, credits: null, cost: null, verdict: null, notes: "" });
  assert.equal(draw.log.nextTake, 1);
});

test("prompt pack: the same input always gives the same pack", () => {
  assert.deepEqual(buildPromptPack(INPUT), buildPromptPack(JSON.parse(JSON.stringify(INPUT))));
});

test("prompt pack: a named studio, a brand or text in a picture is reported as a policy problem, but people are allowed", () => {
  const pack = buildPromptPack({
    ...INPUT,
    style: "In the style of Pixar, warm light.",
    shots: [{ id: "hall", durationSec: 4, visual: "A king stands beside a banner with the words WELCOME written on it." }],
  });
  const fields = pack.problems.map((p) => `${p.shot ?? "film"}:${p.field}`);
  assert.ok(fields.includes("film:style"), "the style paragraph names a studio");
  assert.ok(fields.includes("hall:visual"), "the visual asks for words in the picture");
  const people = buildPromptPack({ ...INPUT, shots: [{ id: "hall", durationSec: 4, visual: "A king and a crowd of men and women sit in the hall." }] });
  assert.deepEqual(people.problems, [], "a shot film has people in it");
});

test("prompt pack: a shot with no visual direction and a film with no style or characters are warned about, never invented", () => {
  const pack = buildPromptPack({ film: "bare", shots: [{ id: "a", durationSec: 2, narration: "Hello." }] });
  assert.equal(pack.style, null);
  assert.equal(pack.shots[0].visual, null);
  assert.match(pack.warnings.join("\n"), /shot "a" has no visual direction/);
  assert.match(pack.warnings.join("\n"), /no style paragraph/);
  assert.match(pack.warnings.join("\n"), /no characters were given/);
  assert.deepEqual(pack.shots[0].image.characters, []);
});

test("prompt pack: a repeated shot id or a zero duration is refused", () => {
  assert.throws(() => buildPromptPack({ film: "x", shots: [{ id: "a", durationSec: 1 }, { id: "a", durationSec: 1 }] }), /repeated/);
  assert.throws(() => buildPromptPack({ film: "x", shots: [{ id: "a", durationSec: 0 }] }), /duration/);
  assert.throws(() => buildPromptPack({ film: "x", shots: [] }), /at least one shot/);
});

test("prompt pack: a shot that names none of the given characters gets a set-alone start frame, no character lines in its video prompt and a warning", () => {
  const pack = buildPromptPack({ ...INPUT, shots: [{ id: "hall", durationSec: 4, visual: "Light falls through the lattice." }] });
  const hall = pack.shots[0];
  assert.deepEqual(hall.image.characters, []);
  assert.equal(
    hall.image.startFrame.prompt,
    [
      STYLE,
      "Compose the start frame of the shot from the set image alone: the place as in the set image.",
      "The shot: Light falls through the lattice.",
      "Camera: push in over 4 s, fast start and a long settle (ease-out-expo), 50 degree vertical field of view.",
      "Match the layout, light and camera of the supplied blocking reference frame: its coloured mannequins only mark where people stand and are not drawn.",
      `${NO_TEXT_RULE} ${NO_LOGO_RULE}`,
    ].join("\n"),
  );
  assert.match(hall.video.prompt, /\nBegin on the supplied start frame and keep its place and its light for the whole clip\.\n/);
  assert.match(pack.warnings.join("\n"), /shot "hall" names none of the given characters/);
});

test("prompt pack: a blocking camera that runs past the film shot is warned about by shot, not clamped", () => {
  const pack = buildPromptPack({ ...INPUT, shots: [{ id: "hall", durationSec: 3, visual: "The king sits at the far end of the hall." }] });
  assert.match(pack.warnings.join("\n"), /the blocking camera of shot "hall" runs to 4 s, past the shot's 3 s/);
  assert.match(pack.shots[0].camera ?? "", /^push in over 4 s/);
});
