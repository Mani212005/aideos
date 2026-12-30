/**
 * File Description: Tests for the rule that artwork stays with the words it was timed to when the owner cuts a film in the Studio, and that a design built again lands in the cut film at the same words.
 * Inputs and outputs: the designed fixture film and small films made here, edited with the Studio's own timeline steps -> assertions on where the artwork plays.
 * Used by: unit tests.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm } from "../src/dl/convertFilm";
import type { LayeredFilm } from "../src/dl/layeredSchema";
import { clockOf, followCut, timeMap } from "../src/dl/scene/followCut";
import type { SvgAnimationClip } from "../src/dl/scene/svgAnimation";
import { validateScene } from "../src/dl/scene/validateScene";
import { parseFilm, type Film } from "../src/dl/schema";
import { applyEditProgram } from "./editPlanner/interpreter";
import { editProgramSchema } from "./editPlanner/schema";
import { keepEdits, withUncutArtwork } from "./filmEdits";
import { rippleDeleteLayerClip, rippleTrimLayerClipEdge, splitLayerClipAtTime, trimLayerClipEdge } from "./timeline/layer_engine";
import { forAll, randInt } from "./testSupport/propertyTest";

const DESIGNED = parseFilm(JSON.parse(fs.readFileSync(path.join(__dirname, "testSupport/fixtures/packages/speculative-decoding-designed/film.json"), "utf8")));
type Scene = NonNullable<Film["scene"]>;

// Does one step on the timeline and folds it back into the film, as the Studio does.
const inStudio = (film: Film, step: (layered: LayeredFilm) => { film: LayeredFilm }): Film => parseFilm(JSON.parse(JSON.stringify(convertLayeredFilmToFilm(step(convertFilmToLayeredFilm(film)).film, film))));
// Takes a stretch out of a film, in seconds.
const cut = (film: Film, fromSec: number, toSec: number): Film => inStudio(film, (layered) => {
  const done = applyEditProgram(layered, editProgramSchema.parse([{ op: "trim_range", fromSec, toSec }]));
  assert.deepEqual(done.rejected, []);
  return done;
});
// Lists every motion of a scene as its start and length, by name.
const motions = (scene: Scene): Record<string, [number, number]> => Object.fromEntries([scene.background, ...scene.props].flatMap((asset) => (asset.animation?.clips ?? []).map((clip) => [`${asset.assetId}/${clip.clipId}`, [clip.startFrame, clip.durationFrames]])));

// A clip of one element, opacity 0 to 1 unless said otherwise.
const clip = (clipId: string, startFrame: number, durationFrames: number, more: Partial<SvgAnimationClip> = {}): SvgAnimationClip => ({ clipId, targets: [clipId], property: "opacity", from: 0, to: 1, startFrame, durationFrames, ...more });
// A spoken film of four scenes of three seconds at 30 frames a second, with one drawing and a camera.
function smallFilm(clips: SvgAnimationClip[], camera: Array<[frame: number, zoom: number]> = [[0, 1], [359, 1.1]]): Film {
  const [first] = DESIGNED.shots;
  return parseFilm(JSON.parse(JSON.stringify({
    ...DESIGNED, id: "small", soundtrack: undefined, audioClips: undefined, sfx: undefined, music: undefined,
    voiceover: { src: "videos/small/voice.wav", durationSec: 12 },
    shots: ["one", "two", "three", "four"].map((id) => ({ ...first, id, dur: 3, position: undefined, startSec: undefined, start: undefined, end: undefined, blocks: [{ c: "TextReveal", text: "A scene", size: "headline" }], scriptText: `Scene ${id}.` })),
    scene: {
      ...DESIGNED.scene!, durationFrames: 360, audioDurationMs: 12000, treatments: undefined,
      camera: { keyframes: camera.map(([frame, zoom]) => ({ frame, zoom, center: { x: 960, y: 960 } })) },
      background: { ...DESIGNED.scene!.background, animation: undefined },
      props: [{ assetId: "drawing", svgSource: "videos/small/visuals/drawing.svg", position: { x: 960, y: 960 }, scale: 1, rotation: 0, opacity: 1, animation: { timelineId: "drawing", clips } }],
    },
  })));
}
const placesOf = (film: Film) => Object.fromEntries(film.scene!.props[0].animation!.clips.map((one) => [one.clipId, [one.startFrame, one.durationFrames]]));

test("a film that is only opened, retitled or split keeps its artwork, also one that was cut before artwork followed a cut", () => {
  const cutLongAgo = { ...cut(DESIGNED, 9, 11), scene: DESIGNED.scene, artworkBeforeCut: undefined };
  for (const film of [DESIGNED, cutLongAgo]) {
    assert.deepEqual(inStudio(film, (layered) => ({ film: { ...layered, title: "Another title" } })).scene, film.scene);
    const shot = convertFilmToLayeredFilm(film).clips.find((one) => one.kind === "animation")!;
    const split = inStudio(film, (layered) => splitLayerClipAtTime(layered, shot.id, shot.position + 1));
    assert.deepEqual([split.scene, split.artworkBeforeCut], [film.scene, undefined]);
  }
});

test("after a cut every drawing plays at the word it was made for", () => {
  const after = cut(DESIGNED, 9, 11), [was, now] = [motions(DESIGNED.scene!), motions(after.scene!)];
  for (const [name, [start, length]] of Object.entries(was)) {
    if (start >= 330) assert.deepEqual(now[name], [start - 60, length], name);
    if (start + length <= 270) assert.deepEqual(now[name], [start, length], name);
  }
  assert.ok(Math.abs(after.scene!.durationFrames - (DESIGNED.scene!.durationFrames - 60)) <= 1, "the artwork is as long as the film");
  assert.deepEqual(validateScene(after.scene!).errors, []);
});

test("a drawing keeps its entrance across a cut, and one that came and went inside it is not shown", () => {
  const long = { property: "translateX", to: 90 } as const;
  const after = cut(smallFilm([
    clip("before", 30, 15),
    clip("into the cut", 115, 15),
    clip("inside", 130, 15),
    clip("across", 90, 150, long),
    clip("in", 125, 10, { targets: ["gone"] }), clip("out", 150, 10, { targets: ["gone"], from: 1, to: 0 }),
    clip("after", 240, 15),
  ]), 4, 6);
  assert.deepEqual(placesOf(after), { before: [30, 15], "into the cut": [115, 15], inside: [120, 15], across: [90, 90], out: [120, 10], after: [180, 15] });
  const gone = after.scene!.props[0].animation!.clips.find((one) => one.clipId === "out")!;
  assert.deepEqual([gone.from, gone.to], [0, 0]);
});

test("the camera follows the same rule and is never pulled faster than the design check allows", () => {
  const after = cut(smallFilm([], [[0, 1], [90, 1], [150, 1.2], [240, 1.2], [300, 1], [359, 1]]), 4, 6);
  const keys = after.scene!.camera!.keyframes.map(({ frame, zoom }) => [frame, zoom]);
  assert.deepEqual(keys, [[0, 1], [90, 1], [128, 1.2], [180, 1.2], [240, 1], [299, 1]]);
});

test("two cuts add up to the film cut in one go, and a cut put back gives the first artwork byte for byte", () => {
  const film = smallFilm([clip("a", 45, 15), clip("b", 200, 40, { property: "rotate", to: 30 }), clip("c", 300, 15)]);
  const once = cut(film, 1, 2), twice = cut(once, 4, 5);
  assert.deepEqual(placesOf(twice), { a: [30, 15], b: [140, 40], c: [240, 15] });
  assert.deepEqual(twice.artworkBeforeCut, once.artworkBeforeCut, "both are placed from the uncut artwork");

  // Trims the end of the voice and of its last scene together, and pulls both out again.
  const trim = (from: Film, delta: number) => inStudio(from, (layered) => ["clip-voiceover-spine", "clip-anim-four"].reduce((now, id) => rippleTrimLayerClipEdge(now.film, id, "right", delta), { film: layered }));
  const shorter = trim(film, -2);
  assert.notDeepEqual(shorter.scene, film.scene);
  assert.deepEqual(inStudio(shorter, (layered) => ({ film: { ...layered, title: "Another title" } })).audioClips, shorter.audioClips, "the next edit leaves the voice as short as it was made");
  const back = trim(shorter, 2);
  assert.equal(JSON.stringify(back.scene), JSON.stringify(film.scene));
  assert.equal(back.artworkBeforeCut, undefined);
});

test("artwork placed by hand after an old cut stays where the owner put it and only moves with a new cut", () => {
  const old = { ...cut(smallFilm([clip("a", 200, 15), clip("b", 280, 15)]), 1, 2), artworkBeforeCut: undefined };
  const owners = parseFilm({ ...old, scene: { ...old.scene!, props: old.scene!.props.map((asset) => ({ ...asset, animation: { ...asset.animation!, clips: [clip("a", 163, 15), clip("b", 251, 15)] } })) } });
  assert.deepEqual(placesOf(cut(owners, 1, 2)), { a: [133, 15], b: [221, 15] });

  // The same after a cut whose artwork did follow: the change by hand becomes the artwork the next cut starts from.
  const followed = cut(smallFilm([clip("a", 200, 15)]), 1, 2);
  followed.scene!.props[0].animation!.clips[0].startFrame = 163;
  assert.deepEqual(placesOf(cut(followed, 1, 2)), { a: [133, 15] });
});

test("a moved scene border moves no artwork, a pause makes it wait, and a cut inside the pause takes only the pause", () => {
  const film = smallFilm([clip("a", 45, 15), clip("ends", 160, 20), clip("b", 180, 15), clip("c", 300, 15)]);
  const border = inStudio(film, (layered) => {
    const shorter = trimLayerClipEdge(layered, "clip-anim-two", "right", -0.4).film;
    return { film: { ...shorter, clips: shorter.clips.map((one) => (one.id === "clip-anim-three" ? { ...one, position: one.position - 0.4, end: one.end + 0.4 } : one)) } };
  });
  assert.equal(border.shots[2].dur, 3.4);
  assert.deepEqual(border.scene, film.scene);

  // Splits everything at 6 s and moves the rest 2 s later.
  const paused = inStudio(film, (layered) => {
    const parts = applyEditProgram(layered, editProgramSchema.parse([{ op: "split_at", atSec: 6 }])).film;
    return { film: { ...parts, clips: parts.clips.map((one) => (one.position >= 6 ? { ...one, position: one.position + 2 } : one)) } };
  });
  assert.deepEqual(placesOf(paused), { a: [45, 15], ends: [160, 20], b: [240, 15], c: [360, 15] });
  assert.deepEqual(placesOf(cut(paused, 6.5, 7.5)), { a: [45, 15], ends: [160, 20], b: [210, 15], c: [330, 15] });
});

test("a scene removed from under a running voice leaves the artwork with its words", () => {
  const film = smallFilm([clip("a", 45, 15), clip("b", 200, 15)]);
  assert.deepEqual(placesOf(inStudio(film, (layered) => rippleDeleteLayerClip(layered, "clip-anim-two"))).b, [200, 15]);
  // In a film without a voice the scenes are the clock.
  const silent = { ...film, voiceover: undefined, production: { ...film.production, voice: "off" as const, timeSource: { kind: "shots" as const, seconds: [3, 3, 3, 3] } } };
  assert.deepEqual(placesOf(convertLayeredFilmToFilm(rippleDeleteLayerClip(convertFilmToLayeredFilm(silent), "clip-anim-two").film, silent)).b, [110, 15]);
});

test("captions with times of their own stay with the voice, also a line the owner wrote after a cut", () => {
  const vtt = (...lines: Array<[from: string, to: string, text: string]>) => ["WEBVTT", ...lines.map(([from, to, text]) => `00:00:${from} --> 00:00:${to}\n${text}`)].join("\n\n");
  const film: Film = { ...smallFilm([clip("a", 200, 15)]), captions: vtt(["01.000", "03.000", "one two three four"], ["03.200", "04.200", "all gone"], ["07.000", "08.000", "still here"]) };
  const once = cut(film, 2, 4.5);
  assert.equal(once.captions, vtt(["01.000", "02.000", "one two"], ["04.500", "05.500", "still here"]));
  const rewritten = { ...once, captions: once.captions!.replace("still here", "my own line") };
  assert.equal(cut(rewritten, 0, 1).captions, vtt(["00.000", "01.000", "one two"], ["03.500", "04.500", "my own line"]));
  const next = redesigned(film, [clip("a", 215, 15)]);
  assert.equal(rebuilt(film, once, next).film.captions, once.captions);
  assert.equal(rebuilt(film, rewritten, next).film.captions, rewritten.captions);
  assert.equal(cut(rebuilt(film, once, next).film, 0, 1).captions, vtt(["00.000", "01.000", "one two"], ["03.500", "04.500", "still here"]));
});

test("whatever is cut, in any order, the artwork is valid, no motion ends before it starts and every kept one starts on its word", () => {
  let cutFilms = 0;
  forAll("cuts", (rand) => Array.from({ length: randInt(rand, 1, 4) }, () => [randInt(rand, 0, 80), randInt(rand, 6, 40)] as const), (cuts) => {
    let film = DESIGNED;
    for (const [at, length] of cuts) {
      try {
        film = cut(film, at, at + length / 10);
      } catch (error) {
        // The film schema refuses a cut that leaves a sliver of a scene; any other failure (a crash in the code under test) is a failure of this test.
        if (!/^Invalid film:/.test(String((error as Error)?.message))) throw error;
      }
    }
    if (film === DESIGNED) return;
    cutFilms += 1;
    assert.deepEqual(validateScene(film.scene!).errors, []);
    assert.deepEqual(film.artworkBeforeCut?.scene, DESIGNED.scene);
    const map = timeMap(clockOf(DESIGNED), clockOf(film))!, now = motions(film.scene!);
    for (const [name, [start]] of Object.entries(motions(DESIGNED.scene!))) {
      if (now[name] && map.plays(start / 30)) assert.ok(Math.abs(now[name][0] - map.to(start / 30, "start") * 30) <= 1, `${name}: ${start} -> ${now[name][0]}`);
    }
  }, { cases: 60 });
  assert.ok(cutFilms >= 50, `only ${cutFilms} of 60 random cuts cut the film, so the checks above looked at too few`);
});

// Builds a design again over the owner's film, as the film store does.
function rebuilt(unedited: Film, owners: Film, next: Film) {
  const { film, uncut } = withUncutArtwork(owners);
  return keepEdits(unedited, film, next, { followCut: true, uncut });
}
// Changes one motion of the small film's drawing.
const redesigned = (film: Film, clips: SvgAnimationClip[]): Film => ({ ...film, scene: { ...film.scene!, props: film.scene!.props.map((asset) => ({ ...asset, animation: { ...asset.animation!, clips } })) } });

test("a new design lands in the cut film at the same words, twice the same", () => {
  const made = smallFilm([clip("a", 45, 15), clip("b", 200, 15)]), owners = cut(made, 1, 2);
  const next = redesigned(made, [clip("a", 45, 15), clip("b", 230, 30), clip("c", 300, 15)]);
  const built = rebuilt(made, owners, next);
  assert.deepEqual(built.clashes, []);
  assert.deepEqual(placesOf(built.film), { a: [30, 15], b: [200, 30], c: [270, 15] });
  assert.deepEqual(built.film.shots.map(({ dur }) => dur), owners.shots.map(({ dur }) => dur));
  assert.deepEqual(built.film.artworkBeforeCut?.scene, JSON.parse(JSON.stringify(next.scene)));

  const again = rebuilt(next, built.film, next);
  assert.equal(JSON.stringify(again.film.scene), JSON.stringify(built.film.scene));
});

test("a new design comes through every kind of edit, is the same when built twice, and leaves the film it was made from alone", () => {
  const made = smallFilm([clip("a", 45, 15), clip("b", 200, 15)]), next = redesigned(made, [clip("a", 45, 15), clip("b", 215, 15), clip("c", 320, 15)]);
  const split = (film: Film, atSec: number) => inStudio(film, (layered) => applyEditProgram(layered, editProgramSchema.parse([{ op: "split_at", atSec }])));
  const pause = (film: Film) => inStudio(split(film, 6), (layered) => ({ film: { ...layered, clips: layered.clips.map((one) => (one.position >= 6 ? { ...one, position: one.position + 2 } : one)) } }));
  const border = (film: Film) => inStudio(film, (layered) => ({ film: { ...layered, clips: layered.clips.map((one) => (one.id === "clip-anim-two" ? { ...one, end: one.end - 0.4 } : one.id === "clip-anim-three" ? { ...one, position: one.position - 0.4, end: one.end + 0.4 } : one)) } }));
  const edits: Array<[name: string, edit: (film: Film) => Film, places: Record<string, [number, number]>]> = [
    ["two cuts", (film) => cut(cut(film, 2.5, 3.5), 7, 8), { a: [45, 15], b: [185, 15], c: [260, 15] }],
    ["a cut and a split", (film) => split(cut(film, 2.5, 3.5), 5), { a: [45, 15], b: [185, 15], c: [290, 15] }],
    ["a moved scene border", border, { a: [45, 15], b: [215, 15], c: [320, 15] }],
    ["a pause", pause, { a: [45, 15], b: [275, 15], c: [380, 15] }],
    ["a removed scene", (film) => cut(film, 3, 6), { a: [45, 15], b: [125, 15], c: [230, 15] }],
  ];
  for (const [name, edit, places] of edits) {
    const owners = edit(made), before = JSON.stringify([made, owners, next]);
    const once = rebuilt(made, owners, next), twice = rebuilt(next, once.film, next);
    assert.deepEqual([once.clashes, placesOf(once.film)], [[], places], name);
    assert.deepEqual(once.film.shots.map(({ id, dur }) => [id, dur]), owners.shots.map(({ id, dur }) => [id, dur]), name);
    assert.equal(JSON.stringify(twice.film), JSON.stringify(once.film), `${name}: twice the same`);
    assert.equal(JSON.stringify([made, owners, next]), before, `${name}: the films it was made from are not touched`);
    assert.deepEqual(JSON.parse(JSON.stringify(rebuilt(next, once.film, made).film.scene)), JSON.parse(JSON.stringify(owners.scene)), `${name}: taking the design back gives the owner's film`);
  }
});

test("a new design also rights a film whose cut left the artwork behind, and leaves what the owner placed by hand", () => {
  const made = smallFilm([clip("a", 200, 15), clip("b", 280, 15)]);
  const old: Film = { ...cut(made, 1, 2), scene: made.scene, artworkBeforeCut: undefined };
  const next = redesigned(made, [clip("a", 200, 15), clip("b", 300, 15)]);
  assert.deepEqual(placesOf(rebuilt(made, old, next).film), { a: [170, 15], b: [270, 15] });

  const byHand = redesigned(old, [clip("a", 163, 15), clip("b", 280, 15)]);
  const built = rebuilt(made, byHand, next);
  assert.deepEqual(built.clashes, []);
  assert.deepEqual(placesOf(built.film), { a: [163, 15], b: [270, 15] });
});

test("only something new that lies wholly in the time taken out is refused, by its name and second", () => {
  const made = smallFilm([clip("a", 200, 15)]), owners = cut(made, 4, 6);
  const blink = { ...made.scene!.props[0], assetId: "blink", animation: { timelineId: "blink", clips: [clip("in", 125, 10, { targets: ["x"] }), clip("out", 150, 10, { targets: ["x"], from: 1, to: 0 })] } };
  const next: Film = { ...made, scene: { ...made.scene!, props: [...made.scene!.props, blink] } };
  const { clashes } = rebuilt(made, owners, next);
  assert.equal(clashes.length, 1);
  assert.match(clashes[0].part, /the drawing "blink" at 4\.2 s/);
  assert.doesNotMatch(clashes[0].todo ?? "", /undo the cut/i);
});

test("music and effects of a new design play at the times of the cut film", () => {
  const sound = (from: number, timeSec: number): Film["soundtrack"] => ({
    ...DESIGNED.soundtrack!, defaultScore: undefined, quiet: undefined, sfx: [{ item: "tick", src: "audio/tick.wav", timeSec, gainDb: 0 }],
    sections: [{ role: "explain", item: "song", src: "audio/song.wav", from, to: 12, offsetSec: 0, crossfadeSec: 0 }],
  } as Film["soundtrack"]);
  const film = smallFilm([clip("a", 200, 15)]);
  const made = parseFilm({ ...film, soundtrack: sound(0, 8) }), owners = cut(made, 4, 6);
  const { film: built, clashes } = rebuilt(made, owners, parseFilm({ ...film, soundtrack: sound(3, 9) }));
  assert.deepEqual(clashes, []);
  assert.deepEqual([built.soundtrack!.sections.map(({ from, to }) => [from, to]), built.soundtrack!.sfx.map((one) => one.timeSec)], [[[3, 10]], [7]]);
  assert.equal(built.audioClips?.some((one) => one.channel === "music"), false, "the pieces of the old music are gone");
});

test("3D stage object motions move with cuts, preserve undo across later edits, and stay valid at the end", () => {
  const base = smallFilm([], [[0, 1], [120, 1.2], [359, 1.2]]);
  const threeFilm = parseFilm({
    ...base,
    voiceover: undefined,
    production: { ...base.production, voice: "off", timeSource: { kind: "shots", seconds: [3, 3, 3, 3] } },
    captions: "WEBVTT\n\n00:00:04.000 --> 00:00:05.000\nBox spins now",
    scene: {
      ...base.scene!,
      renderer: "three",
      treatment: "cel-v1",
      sceneSize: { w: 1920, h: 1920 },
      props: base.scene!.props.map((p) => ({ ...p, plane: "foreground" })),
      stageObjects: [{
        id: "hero-box",
        shape: "box",
        size: [200, 200, 200],
        color: "#e63946",
        position: { x: 960, y: 960, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        motion: [
          { property: "rotateZ", from: 0, to: 90, startFrame: 120, durationFrames: 80 },
          { property: "scale", from: 1, to: 1.5, startFrame: 320, durationFrames: 30 },
        ],
      }],
    },
  });

  // Shorten shot 1 from 3s to 2s: camera key, caption and 3D rotateZ all move by 1s (30 frames).
  const shortened = followCut(threeFilm, {
    ...threeFilm,
    shots: [{ ...threeFilm.shots[0], dur: 2 }, ...threeFilm.shots.slice(1)],
  });
  assert.equal(shortened.scene!.camera!.keyframes[1].frame, 90);
  assert.equal(shortened.captions, "WEBVTT\n\n00:00:03.000 --> 00:00:04.000\nBox spins now");
  assert.deepEqual(
    shortened.scene!.stageObjects![0].motion!.map((m) => [m.property, m.startFrame, m.durationFrames]),
    [["rotateZ", 90, 80], ["scale", 290, 30]],
  );
  assert.deepEqual(validateScene(shortened.scene!).errors, []);

  // A second cut (shortening the last shot past the tail scale motion) composes cleanly from uncut artwork and keeps scale valid.
  const cutEnd = followCut(shortened, {
    ...shortened,
    shots: [...shortened.shots.slice(0, 3), { ...shortened.shots[3], dur: 1 }],
  });
  assert.deepEqual(cutEnd.artworkBeforeCut, shortened.artworkBeforeCut, "second cut still places from uncut artwork");
  assert.equal(cutEnd.scene!.stageObjects![0].motion![0].startFrame, 90);
  const tailScale = cutEnd.scene!.stageObjects![0].motion![1];
  assert.ok(tailScale.startFrame < cutEnd.scene!.durationFrames && tailScale.from > 0 && tailScale.to > 0);
  assert.deepEqual(validateScene(cutEnd.scene!).errors, []);

  // Restoring the original shot lengths brings stageObjects back byte for byte and clears artworkBeforeCut.
  const restored = followCut(cutEnd, { ...cutEnd, shots: threeFilm.shots });
  assert.equal(JSON.stringify(restored.scene), JSON.stringify(threeFilm.scene));
  assert.equal(restored.artworkBeforeCut, undefined);

  // Hand-editing a 3D motion after a cut stays as the new baseline for the next cut.
  const handEdited = parseFilm(JSON.parse(JSON.stringify(shortened)));
  handEdited.scene!.stageObjects![0].motion![0].startFrame = 105;
  const afterHandCut = followCut(handEdited, {
    ...handEdited,
    shots: [{ ...handEdited.shots[0], dur: 1 }, ...handEdited.shots.slice(1)],
  });
  assert.equal(afterHandCut.scene!.stageObjects![0].motion![0].startFrame, 75);

  // An in-and-out 3D motion pair wholly inside a removed stretch collapses cleanly without a phantom flash.
  const withPair = parseFilm({
    ...threeFilm,
    scene: {
      ...threeFilm.scene!,
      stageObjects: [{
        ...threeFilm.scene!.stageObjects![0],
        motion: [
          { property: "rotateZ", from: 0, to: 45, startFrame: 125, durationFrames: 10 },
          { property: "rotateZ", from: 45, to: 0, startFrame: 150, durationFrames: 10 },
        ],
      }],
    },
  });
  const pairCut = followCut(withPair, {
    ...withPair,
    shots: [withPair.shots[0], { ...withPair.shots[1], dur: 1 }, ...withPair.shots.slice(2)],
  });
  assert.equal(pairCut.scene!.stageObjects![0].motion!.length, 1);
  assert.deepEqual(
    [pairCut.scene!.stageObjects![0].motion![0].from, pairCut.scene!.stageObjects![0].motion![0].to],
    [0, 0],
  );
  assert.deepEqual(validateScene(pairCut.scene!).errors, []);
});
