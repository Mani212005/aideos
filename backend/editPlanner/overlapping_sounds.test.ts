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
import { layeredFilmProblems, newLayeredFilmProblems, validateLayeredFilm } from "../../src/dl/validateLayeredFilm";
import { buildEditContext } from "../editContext/buildEditContext";
import { applyEditProgram } from "./interpreter";
import { validateEditProgram } from "./validator";
import { describeChange } from "../studioChat/changes";
import type { EditOp } from "./schema";
import { closeAudioGapWithDependencies } from "../timeline/voiceover_engine";
import type { Clip } from "../../src/dl/layeredSchema";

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

test("shifting pre-existing overlapping subtitles with an earlier cut is accepted", () => {
  const base = loadFixtureFilm("fixture-canvas-a");
  const layered = convertFilmToLayeredFilm(base);
  layered.clips = layered.clips.filter((c) => c.layerId !== "layer-subtitles-main");
  layered.clips.push(
    { id: "sub-a", layerId: "layer-subtitles-main", position: 5, start: 0, end: 2.5, kind: "subtitle", payload: { text: "First" }, opacity: 1, volume: 1 },
    { id: "sub-b", layerId: "layer-subtitles-main", position: 6, start: 0, end: 2, kind: "subtitle", payload: { text: "Second" }, opacity: 1, volume: 1 },
  );

  const context = buildEditContext(layered, [], [], [], { fps: layered.fps, durationSec: 12, accent: layered.accent });
  const ops: EditOp[] = [{ op: "trim_range", fromSec: 0, toSec: 1 }];
  const checked = validateEditProgram(ops, context);
  assert.equal(checked.valid, true, checked.errors.join("\n"));

  const applied = applyEditProgram(layered, ops, context);
  assert.equal(applied.rejected.length, 0, applied.rejected.map((r) => r.reason).join("\n"));
  const subA = applied.film.clips.find((c) => c.id === "sub-a")!;
  const subB = applied.film.clips.find((c) => c.id === "sub-b")!;
  assert.equal(subA.position, 4);
  assert.equal(subB.position, 5, "a cut of 1 s before both subtitles moves each 1 s earlier, so their overlap stays as it was");

  // When both overlapping clips shift left by the exact same amount (timestamps change, overlap length unchanged), it is not a new problem.
  const shifted = structuredClone(layered);
  shifted.clips.find((c) => c.id === "sub-a")!.position = 4;
  shifted.clips.find((c) => c.id === "sub-b")!.position = 5;
  assert.equal(newLayeredFilmProblems(layeredFilmProblems(layered), layeredFilmProblems(shifted)).length, 0);
});

test("a cut in the middle of the film, before two overlapping subtitles, moves both by the cut and keeps their overlap", () => {
  const layered = convertFilmToLayeredFilm(loadFixtureFilm("fixture-canvas-a"));
  layered.clips = layered.clips.filter((c) => c.layerId !== "layer-subtitles-main");
  layered.clips.push(
    { id: "sub-a", layerId: "layer-subtitles-main", position: 5, start: 0, end: 2.5, kind: "subtitle", payload: { text: "First" }, opacity: 1, volume: 1 },
    { id: "sub-b", layerId: "layer-subtitles-main", position: 6, start: 0, end: 2, kind: "subtitle", payload: { text: "Second" }, opacity: 1, volume: 1 },
  );
  const context = buildEditContext(layered, [], [], [], { fps: layered.fps, durationSec: 12, accent: layered.accent });
  const applied = applyEditProgram(layered, [{ op: "trim_range", fromSec: 2, toSec: 3 }], context);
  assert.equal(applied.rejected.length, 0, applied.rejected.map((r) => r.reason).join("\n"));
  const at = (id: string) => applied.film.clips.find((c) => c.id === id)!.position;
  assert.deepEqual([at("sub-a"), at("sub-b")], [4, 5]);
});

test("a cut before two overlapping sound effects moves both by the cut and keeps their overlap", () => {
  const layered = convertFilmToLayeredFilm(filmWithCloseSfx());
  const sounds = (film: typeof layered) => film.clips.filter((c) => c.id.startsWith("clip-soundtrack-sfx-")).map((c) => ({ id: c.id, position: c.position, end: Number((c.position + c.end - c.start).toFixed(3)) }));
  const before = sounds(layered);
  assert.equal(before.length, 2);
  assert.ok(before[1].position < before[0].end, "the two sounds overlap before the cut");
  const context = buildEditContext(layered, [], [], [], { fps: layered.fps, durationSec: 12, accent: layered.accent });
  const applied = applyEditProgram(layered, [{ op: "trim_range", fromSec: 0, toSec: 1 }], context);
  assert.equal(applied.rejected.length, 0, applied.rejected.map((r) => r.reason).join("\n"));
  assert.deepEqual(sounds(applied.film), before.map((s) => ({ id: s.id, position: Number((s.position - 1).toFixed(3)), end: Number((s.end - 1).toFixed(3)) })));
});

test("a ripple still pushes apart an overlap that it makes itself", () => {
  const layered = convertFilmToLayeredFilm(loadFixtureFilm("fixture-canvas-a"));
  layered.clips = layered.clips.filter((c) => c.layerId !== "layer-subtitles-main");
  layered.clips.push(
    { id: "sub-in-gap", layerId: "layer-subtitles-main", position: 3, start: 0, end: 1, kind: "subtitle", payload: { text: "In the gap" }, opacity: 1, volume: 1 },
    { id: "sub-after", layerId: "layer-subtitles-main", position: 4.5, start: 0, end: 1, kind: "subtitle", payload: { text: "After" }, opacity: 1, volume: 1 },
  );
  // Closing 2 s at 2 s lands the first subtitle at 2 s and would put the second at 2.5 s, over it: a new overlap, so it waits until 3 s.
  const { film } = closeAudioGapWithDependencies(layered, 2, 2);
  const at = (id: string) => film.clips.find((c) => c.id === id)!.position;
  assert.equal(at("sub-in-gap"), 2);
  assert.equal(at("sub-after"), 3);
});

// A film whose lane holds two clips that overlap from 6 s to 7.5 s: the first from 5 s to 7.5 s, the second from 6 s to 8 s.
function overlappingPair(layerId: string, kind: "subtitle" | "audio") {
  const layered = convertFilmToLayeredFilm(loadFixtureFilm("fixture-canvas-a"));
  layered.clips = layered.clips.filter((c) => c.layerId !== layerId);
  const clip = (id: string, position: number, end: number, name: string): Clip => kind === "subtitle"
    ? { id, layerId, position, start: 0, end, kind: "subtitle", payload: { text: name }, opacity: 1, volume: 1 }
    : { id, layerId, position, start: 0, end, kind: "audio", payload: { src: `media/${name}.wav`, channel: "music" }, opacity: 1, volume: 1 };
  layered.clips.push(clip("pair-a", 5, 2.5, "First"), clip("pair-b", 6, 2, "Second"));
  return layered;
}

// Cuts [from, to] and returns each piece on the lane as [which clip it came from, start, end], sorted.
function cutPieces(layerId: string, kind: "subtitle" | "audio", from: number, to: number) {
  const layered = overlappingPair(layerId, kind);
  const context = buildEditContext(layered, [], [], [], { fps: layered.fps, durationSec: 12, accent: layered.accent });
  const applied = applyEditProgram(layered, [{ op: "trim_range", fromSec: from, toSec: to }], context);
  assert.equal(applied.rejected.length, 0, applied.rejected.map((r) => r.reason).join("\n"));
  return applied.film.clips
    .filter((c) => c.layerId === layerId)
    .map((c) => [c.id.startsWith("pair-a") ? "First" : "Second", c.position, Number((c.position + c.end - c.start).toFixed(3))] as const)
    .sort((x, y) => x[0].localeCompare(y[0]) || x[1] - y[1]);
}

test("a cut through both overlapping subtitles is accepted and every piece lies at its time", () => {
  assert.deepEqual(cutPieces("layer-subtitles-main", "subtitle", 6.5, 7), [["First", 5, 6.5], ["First", 6.5, 7], ["Second", 6, 6.5], ["Second", 6.5, 7.5]]);
});

test("a cut through both overlapping sounds on a music lane is accepted and every piece lies at its time", () => {
  assert.deepEqual(cutPieces("layer-audio-music", "audio", 6.5, 7), [["First", 5, 6.5], ["First", 6.5, 7], ["Second", 6, 6.5], ["Second", 6.5, 7.5]]);
});

test("a cut through only the first of two overlapping subtitles is accepted and both keep their overlap", () => {
  assert.deepEqual(cutPieces("layer-subtitles-main", "subtitle", 5.2, 5.6), [["First", 5, 5.2], ["First", 5.2, 7.1], ["Second", 5.6, 7.6]]);
});

test("pieces of split clips count as the clips they came from: their old overlap is no new problem, a longer one or one with another clip is", () => {
  const before = overlappingPair("layer-subtitles-main", "subtitle");
  const piecesWith = (...clips: Array<[id: string, position: number, dur: number]>) => {
    const after = structuredClone(before);
    after.clips = after.clips.filter((c) => c.layerId !== "layer-subtitles-main");
    for (const [id, position, dur] of clips) after.clips.push({ id, layerId: "layer-subtitles-main", position, start: 0, end: dur, kind: "subtitle", payload: { text: id }, opacity: 1, volume: 1 });
    return newLayeredFilmProblems(layeredFilmProblems(before), layeredFilmProblems(after)).map((p) => p.message);
  };
  assert.deepEqual(piecesWith(["pair-a-a0abc", 5, 1.5], ["pair-a-b0abc-b0abd", 6.5, 0.5], ["pair-b-a0abc", 6, 0.5], ["pair-b-b0abc-b0abd", 6.5, 1]), []);
  assert.equal(piecesWith(["pair-a-a0abc", 4, 2.5], ["pair-b-a0abc", 4.5, 2]).length, 1, "the pieces now overlap 2 s, longer than the 1.5 s before");
  assert.equal(piecesWith(["pair-a-a0abc", 5, 1.5], ["other", 6, 1]).length, 1, "a piece over a clip it never overlapped is a new problem");
});

test("after an uneven cut through an overlapping pair, the film holds no new problem against itself and later edits are accepted", () => {
  const layered = overlappingPair("layer-subtitles-main", "subtitle");
  const edit = (film: typeof layered, ops: EditOp[]) => {
    const context = buildEditContext(film, [], [], [], { fps: film.fps, durationSec: 12, accent: film.accent });
    const checked = validateEditProgram(ops, context);
    assert.equal(checked.valid, true, checked.errors.join("\n"));
    const applied = applyEditProgram(film, ops, context);
    assert.equal(applied.rejected.length, 0, applied.rejected.map((r) => r.reason).join("\n"));
    return applied.film;
  };
  // Cutting 7.2-7.3 s leaves two piece overlaps of one pair: about 1.2 s before the cut and 0.2 s after it.
  const cut = edit(layered, [{ op: "trim_range", fromSec: 7.2, toSec: 7.3 }]);
  const problems = layeredFilmProblems(cut);
  assert.equal(problems.filter((p) => p.key.startsWith("Rule 4:")).length, 2);
  assert.deepEqual(newLayeredFilmProblems(problems, problems), []);
  edit(cut, [{ op: "set_accent", hex: "#22C55E" }]);
  edit(cut, [{ op: "trim_range", fromSec: 6.2, toSec: 6.3 }]);
});

test("making an existing overlapping subtitle pair overlap more is refused", () => {
  const base = loadFixtureFilm("fixture-canvas-a");
  const before = convertFilmToLayeredFilm(base);
  before.clips = before.clips.filter((c) => c.layerId !== "layer-subtitles-main");
  before.clips.push(
    { id: "sub-a", layerId: "layer-subtitles-main", position: 5, start: 0, end: 2.5, kind: "subtitle", payload: { text: "First" }, opacity: 1, volume: 1 },
    { id: "sub-b", layerId: "layer-subtitles-main", position: 6, start: 0, end: 2, kind: "subtitle", payload: { text: "Second" }, opacity: 1, volume: 1 },
  );

  const after = structuredClone(before);
  after.clips.find((c) => c.id === "sub-a")!.end = 3; // overlap grows from 1.5s to 2.0s

  const added = newLayeredFilmProblems(layeredFilmProblems(before), layeredFilmProblems(after));
  assert.equal(added.length, 1);
  assert.match(added[0].message, /Rule 4 violation.*sub-a.*sub-b.*layer-subtitles-main/);

  // Same overlap lengthened through an edit op (reorder_segments moves sub-b from 6s to 5s, growing sub-a/sub-b overlap from 1.5s to 2.0s).
  const withAnchor = structuredClone(before);
  withAnchor.clips.push(
    { id: "sub-x", layerId: "layer-subtitles-main", position: 5, start: 0, end: 0.5, kind: "subtitle", payload: { text: "Anchor" }, opacity: 1, volume: 1 },
  );
  const anchorCtx = buildEditContext(withAnchor, [], [], [], { fps: withAnchor.fps, durationSec: 12, accent: withAnchor.accent });
  const longerOps: EditOp[] = [{ op: "reorder_segments", order: ["sub-b", "sub-x"] }];
  const checked = validateEditProgram(longerOps, anchorCtx);
  assert.equal(checked.valid, false);
  assert.ok(checked.errors.some((e) => /Rule 4 violation.*sub-a.*sub-b|Rule 4 violation.*sub-b.*sub-a/.test(e)), checked.errors.join("\n"));

  const applied = applyEditProgram(withAnchor, longerOps, anchorCtx);
  assert.equal(applied.applied.length, 0);
  assert.ok(applied.rejected.some((r) => /Rule 4 violation.*sub-a.*sub-b|Rule 4 violation.*sub-b.*sub-a/.test(r.reason)));

  // A 0.004s jitter stays within the 5 ms epsilon and is ignored.
  const jitter = structuredClone(before);
  jitter.clips.find((c) => c.id === "sub-a")!.end = 2.504;
  assert.equal(newLayeredFilmProblems(layeredFilmProblems(before), layeredFilmProblems(jitter)).length, 0);
});

test("set_accent on a film with close sfx and unrounded shot durations keeps dur exact and reports only The colours", () => {
  const base = filmWithCloseSfx();
  const unroundedDur = 1.1666666666666667;
  const film = parseFilm({
    ...base,
    shots: base.shots.map((shot, i) => (i === 0 ? { ...shot, dur: unroundedDur } : shot)),
    soundtrack: {
      ...base.soundtrack!,
      library: "abc123",
      speech: [{ startSec: 0.1, endSec: 5 }],
      speechSource: "src123",
      narrationPeakDb: -4.1,
    },
  });
  const layered = convertFilmToLayeredFilm(film);
  const context = buildEditContext(layered, [], [], [], { fps: film.fps, durationSec: 12, accent: film.accent });
  const applied = applyEditProgram(layered, [{ op: "set_accent", hex: "#15803D" }], context);
  assert.equal(applied.rejected.length, 0);

  const after = convertLayeredFilmToFilm(applied.film, film);
  assert.equal(after.shots[0].dur, unroundedDur, "untouched shot must keep its exact original floating-point dur");

  const change = describeChange(film, after);
  assert.ok(change);
  assert.equal(change.title, "The colours");
  assert.equal(change.fromSec, 0);
  assert.ok(change.toSec > 0);
  assert.deepEqual(change.stretches, []);
});

test("moving a scene later or changing a trim start at the same length is still named by describeChange", () => {
  const base = filmWithCloseSfx();
  const moved = parseFilm({
    ...base,
    shots: base.shots.map((shot, i) => (i === 1 ? { ...shot, position: (shot.position ?? base.shots[0].dur) + 1 } : shot)),
  });
  const movedChange = describeChange(base, moved);
  assert.ok(movedChange);
  assert.match(movedChange.title, /Scene 2/);

  const retrimmed = parseFilm({
    ...base,
    shots: base.shots.map((shot, i) => (i === 1 ? { ...shot, start: 1, end: 1 + shot.dur } : shot)),
  });
  const retrimmedChange = describeChange(base, retrimmed);
  assert.ok(retrimmedChange);
  assert.match(retrimmedChange.title, /Scene 2/);
});
