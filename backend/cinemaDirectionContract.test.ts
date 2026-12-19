/**
 * File Description: Unit tests for the opt-in direction: "cinema" contract across film schema, production controls, delivery gates, soundtrack SFX clustering, and cinema look brief/checker.
 * Inputs and outputs: synthetic canvas and cinema films, soundtracks and look plans -> validation and gate assertions.
 * Used by: npm test (discovered by glob).
 */

import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import test from "node:test";
import { filmDirection, productionControlsSchema } from "../src/dl/productionControls";
import { parseFilm, soundtrackMixDefault, type Film } from "../src/dl/schema";
import { loadAudioLibrary } from "./audioLibrary/library";
import { allowsClusteredSfx, deliveryGaps } from "./deliveryGate";
import { assertVideoDeliverable, groundGaps } from "./deliveryGround";
import { checkSoundtrack } from "./designCheck/soundtrack";
import { EXAMPLE_CINEMA_LOOK_PLAN, renderLookBrief } from "./lookPlan/brief";
import { checkLookPlan } from "./lookPlan/check";
import { renderLookMd } from "./lookPlan/render";
import { loadFixtureFilm } from "./testSupport/fixtureFilms";

// Builds a minimal scored film on a flat theme so direction controls whether single-textured-ground applies.
function baseScoredFilm(overrides: Partial<Film> = {}): Film {
  const fixture = loadFixtureFilm("fixture-canvas-a");
  return parseFilm({
    ...fixture,
    theme: { ...fixture.theme, background: "smooth-dark" },
    voiceover: { src: "voiceover.wav", volume: 1, durationSec: 20 },
    music: { src: "videos/x/audio/music.wav", volume: 1, duckUnderVoiceover: true },
    sfx: [{ src: "videos/x/audio/pop.wav", timeSec: 1, volume: 1 }],
    ...overrides,
  });
}

test("cinema direction schema: defaults to canvas and accepts opt-in cinema fields", () => {
  const defaultFilm = baseScoredFilm();
  assert.equal(filmDirection(defaultFilm), "canvas");

  const cinemaFilm = baseScoredFilm({
    direction: "cinema",
    declaredEdits: [{ timeSec: 4.5, kind: "cut", shotId: "s2" }],
    cinemaEvidence: "cinema-evidence.json",
    production: { direction: "cinema", background: "multi-ground" },
  });
  assert.equal(filmDirection(cinemaFilm), "cinema");
  assert.equal(cinemaFilm.declaredEdits?.length, 1);

  const controls = productionControlsSchema.parse({ direction: "cinema", background: "multi-ground" });
  assert.equal(controls.direction, "cinema");
  assert.equal(controls.background, "multi-ground");
});

test("cinema delivery gates: allows multi-ground color blocking while keeping objective delivery checks strict", () => {
  // Canvas default refuses smooth-dark (no texture)
  const canvasFilm = baseScoredFilm();
  assert.equal(groundGaps(canvasFilm, "reel").length, 1);

  // Cinema permits multi-ground without a single textured ground
  const cinemaFilm = baseScoredFilm({ direction: "cinema" });
  assert.deepEqual(groundGaps(cinemaFilm, "long"), []);
  assert.deepEqual(groundGaps(cinemaFilm, "reel"), []);
  assertVideoDeliverable([{ film: cinemaFilm, format: "long" }, { film: cinemaFilm, format: "reel" }]);

  // Objective controls (missing music/sfx or voice mismatch) still fail in cinema
  const silentCinema = baseScoredFilm({ direction: "cinema", music: undefined, sfx: undefined });
  const gaps = deliveryGaps(silentCinema, "reel");
  assert.deepEqual(gaps.map((g) => g.requirement), ["music", "sound-effects"]);
});

test("cinema soundtrack check: allows closely timed authored SFX clusters while canvas keeps 5s/8s and 0.5s floors", () => {
  const library = loadAudioLibrary();
  const sfxItems = library.items.filter((item) => item.kind === "sfx" && item.licence.attribution === null);
  assert.ok(sfxItems.length >= 2, "audio library needs at least two attribution-free sfx items");
  const cluster = [
    { item: sfxItems[0].id, timeSec: 1.0, gainDb: -6, volume: 1 },
    { item: sfxItems[1].id, timeSec: 1.05, gainDb: -6, volume: 1 },
    { item: sfxItems[0].id, timeSec: 1.12, gainDb: -6, volume: 1 },
    { item: sfxItems[1].id, timeSec: 1.25, gainDb: -6, volume: 1 },
    { item: sfxItems[0].id, timeSec: 2.0, gainDb: -6, volume: 1 },
  ];

  // Canvas refuses the clustered SFX
  const canvasFilm = baseScoredFilm({
    soundtrack: { sections: [], speech: [], mix: soundtrackMixDefault, sfx: cluster, credits: [] },
  });
  assert.equal(allowsClusteredSfx(canvasFilm), false);
  const canvasFindings: Parameters<typeof checkSoundtrack>[1] = [];
  checkSoundtrack(canvasFilm, canvasFindings, { formats: ["reel"], library });
  assert.ok(canvasFindings.some((f) => /0\.5s|density too high/.test(f.message)));

  // Cinema accepts the closely timed authored SFX cluster
  const cinemaFilm = baseScoredFilm({
    direction: "cinema",
    soundtrack: { sections: [], speech: [], mix: soundtrackMixDefault, sfx: cluster, credits: [] },
  });
  assert.equal(allowsClusteredSfx(cinemaFilm), true);
  const cinemaFindings: Parameters<typeof checkSoundtrack>[1] = [];
  checkSoundtrack(cinemaFilm, cinemaFindings, { formats: ["reel"], library });
  assert.deepEqual(cinemaFindings, [], cinemaFindings.map((f) => f.message).join("\n"));

  // Cinema still rejects unknown SFX library items (objective check stays strict)
  const badCinema = baseScoredFilm({
    direction: "cinema",
    soundtrack: {
      sections: [],
      speech: [],
      mix: soundtrackMixDefault,
      sfx: [{ item: "nonexistent-sfx-item", timeSec: 1.0, gainDb: 0, volume: 1 }],
      credits: [],
    },
  });
  const badFindings: Parameters<typeof checkSoundtrack>[1] = [];
  checkSoundtrack(badCinema, badFindings, { formats: ["reel"], library });
  assert.ok(badFindings.some((f) => /does not exist in the audio library/.test(f.message)));
});

test("cinema look brief and checker: generates cinema-native brief and permits non-wide cinema camera openings", () => {
  const cinemaFilm = baseScoredFilm({ direction: "cinema" });
  const cinemaBrief = renderLookBrief(cinemaFilm);
  assert.match(cinemaBrief, /# Cinema Look Brief:/);
  assert.match(cinemaBrief, /Visual metaphor per shot/);
  assert.match(cinemaBrief, /Chromatic rhythm/);
  assert.match(cinemaBrief, /Typography hierarchy/);
  assert.match(cinemaBrief, /Tactile materiality/);
  assert.match(cinemaBrief, /Optical polish/);
  assert.match(cinemaBrief, /Shot-to-shot editorial bridges/);
  assert.ok(!cinemaBrief.includes("Never clear or jump between disconnected stages"));

  // Canvas brief stays untouched
  const canvasBrief = renderLookBrief(baseScoredFilm());
  assert.match(canvasBrief, /# Look Brief:/);
  assert.match(canvasBrief, /The 6 Look Questions to Answer/);

  // EXAMPLE_CINEMA_LOOK_PLAN passes checkLookPlan even with macro start and close-up end
  const report = checkLookPlan(EXAMPLE_CINEMA_LOOK_PLAN, "cinema-test");
  assert.equal(report.ok, true, JSON.stringify(report.findings));

  // Rendering LOOK.md for cinema includes direction, chromatic rhythm, materiality, optical polish and editorial bridges
  const md = renderLookMd(EXAMPLE_CINEMA_LOOK_PLAN as Parameters<typeof renderLookMd>[0], "Cinema Test");
  assert.match(md, /\*\*Direction\*\*: `cinema`/);
  assert.match(md, /\*\*Chromatic Rhythm\*\*:/);
  assert.match(md, /bridge:/);
});
