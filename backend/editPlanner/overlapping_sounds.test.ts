/**
 * File Description: Tests that sound effects may overlap on the effects lane, that edits are refused only for problems the edit itself introduces (not pre-existing overlapping subtitles), that new video clip overlaps remain refused, and that soundtrack round-tripping stays faithful across a colour change.
 * Inputs and outputs: synthetic films with overlapping sfx cues, overlapping subtitles, and video clips -> validator, interpreter, and round-trip assertions.
 * Used by: npm test (found by glob).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { loadFixtureFilm } from "../testSupport/fixtureFilms";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm } from "../../src/dl/convertFilm";
import { parseFilm, type Film } from "../../src/dl/schema";
import { validateLayeredFilm } from "../../src/dl/validateLayeredFilm";
import { buildEditContext } from "../editContext/buildEditContext";
import { applyEditProgram } from "./interpreter";
import { validateEditProgram } from "./validator";
import type { EditOp } from "./schema";

function filmWithCloseSfx(): Film {
  const base = loadFixtureFilm("fixture-canvas-a");
  return parseFilm({
    ...base,
    accent: "#E8431F",
    soundtrack: {
      sections: [
        {
          role: "explain",
          item: "mk-554",
          sha256: "05663a088b7e268a97afe7d3f10d9390d7c10cca273fa5aca1a0e57b6fc8210d",
          from: 0,
          to: 10,
          offsetSec: 0,
          crossfadeSec: 2,
          sourceChannels: 2,
          volume: 0.8,
          duckUnderVoiceover: true,
        },
      ],
      sfx: [
        {
          item: "switch-click",
          sha256: "f8bcc70fca395b92ab2ef111ef874bf38c8659bc574452341f4e30bef4ec2397",
          timeSec: 3.867,
          gainDb: -2,
          event: "scene-clip",
          volume: 1,
        },
        {
          item: "paper-slide",
          sha256: "2e945267f56208884153867d062838888e6bddc92b512e130aa9566255ad36bb",
          timeSec: 4.633,
          gainDb: 0,
          event: "scene-clip",
          volume: 0.75,
        },
      ],
    },
  });
}

test("overlapping soundtrack sound effects allow set_accent and round-trip without adding or losing fields", () => {
  const film = filmWithCloseSfx();
  const layered = convertFilmToLayeredFilm(film);
  assert.doesNotThrow(() => validateLayeredFilm(layered));

  const context = buildEditContext(layered, [], [], [], { fps: film.fps, durationSec: 12, accent: film.accent });
  const ops: EditOp[] = [{ op: "set_accent", hex: "#22C55E" }];
  const checked = validateEditProgram(ops, context);
  assert.equal(checked.valid, true, checked.errors.join("\n"));

  const applied = applyEditProgram(layered, ops, context);
  assert.equal(applied.rejected.length, 0, applied.rejected.map((r) => r.reason).join("\n"));
  assert.equal(applied.film.accent, "#22C55E");

  const back = convertLayeredFilmToFilm(applied.film, film);
  assert.equal(back.accent, "#22C55E");
  assert.deepEqual(back.soundtrack, film.soundtrack);
});

test("pre-existing overlapping subtitles do not block set_accent", () => {
  const base = loadFixtureFilm("fixture-canvas-a");
  const layered = convertFilmToLayeredFilm(base);
  const subLayer = layered.layers.find((l) => l.id === "layer-subtitles-main");
  assert.ok(subLayer, "expected default subtitles lane");
  layered.clips.push(
    { id: "sub-a", layerId: subLayer.id, position: 1, start: 0, end: 2.5, kind: "subtitle", payload: { text: "First" }, opacity: 1, volume: 1 },
    { id: "sub-b", layerId: subLayer.id, position: 2, start: 0, end: 2, kind: "subtitle", payload: { text: "Second" }, opacity: 1, volume: 1 },
  );

  const context = buildEditContext(layered, [], [], [], { fps: layered.fps, durationSec: 12, accent: layered.accent });
  const ops: EditOp[] = [{ op: "set_accent", hex: "#22C55E" }];
  const checked = validateEditProgram(ops, context);
  assert.equal(checked.valid, true, checked.errors.join("\n"));

  const applied = applyEditProgram(layered, ops, context);
  assert.equal(applied.rejected.length, 0, applied.rejected.map((r) => r.reason).join("\n"));
  assert.equal(applied.film.accent, "#22C55E");
  assert.ok(applied.film.clips.some((c) => c.id === "sub-a"));
  assert.ok(applied.film.clips.some((c) => c.id === "sub-b"));
});

test("an edit that creates a new video clip overlap is still refused even when subtitles already overlap", () => {
  const base = loadFixtureFilm("fixture-canvas-a");
  const layered = convertFilmToLayeredFilm(base);
  layered.layers.push({ id: "layer-video", label: "Video", number: 50, hidden: false, muted: false, locked: false, height: 48 });
  layered.clips.push(
    { id: "sub-a", layerId: "layer-subtitles-main", position: 1, start: 0, end: 2.5, kind: "subtitle", payload: { text: "First" }, opacity: 1, volume: 1 },
    { id: "sub-b", layerId: "layer-subtitles-main", position: 2, start: 0, end: 2, kind: "subtitle", payload: { text: "Second" }, opacity: 1, volume: 1 },
    { id: "clip-video-0", layerId: "layer-video", position: 0, start: 0, end: 2, kind: "video", payload: { src: "media/a.mp4" }, opacity: 1, volume: 1 },
    { id: "clip-video-1", layerId: "layer-video", position: 2, start: 0, end: 4, kind: "video", payload: { src: "media/b.mp4" }, opacity: 1, volume: 1 },
    { id: "clip-video-2", layerId: "layer-video", position: 6, start: 0, end: 4, kind: "video", payload: { src: "media/c.mp4" }, opacity: 1, volume: 1 },
  );

  const context = buildEditContext(layered, [], [], [], { fps: layered.fps, durationSec: 12, accent: layered.accent });
  const ops: EditOp[] = [{ op: "reorder_segments", order: ["clip-video-2", "clip-video-0"] }];
  const checked = validateEditProgram(ops, context);
  assert.equal(checked.valid, false);
  assert.ok(checked.errors.some((e) => /Rule 4 violation.*layer-video/.test(e)), checked.errors.join("\n"));

  const applied = applyEditProgram(layered, ops, context);
  assert.equal(applied.applied.length, 0);
  assert.ok(applied.rejected.some((r) => /Rule 4 violation.*layer-video/.test(r.reason)));
});
