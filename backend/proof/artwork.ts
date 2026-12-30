/**
 * File Description: Restore original artwork after two cuts and preserve a newer owner's edit.
 * Inputs and outputs: Saved artwork, camera and caption timing -> exact recovery or a named stale record.
 * Used by: backend/proof/pictures.ts.
 */
import assert from "node:assert/strict";
import { soundtrackSchema, type Film } from "../../src/dl/schema";
import { SVG_ANIMATABLE_PROPERTIES, SVG_EASINGS } from "../../src/dl/scene/animationProperties";
import { followCut } from "../../src/dl/scene/followCut";
import { sceneSchema } from "../../src/dl/scene/schema";
import { withUncutArtwork } from "../filmEdits";
import { readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { obligations } from "./inventory";
import { raster } from "./raster";
import { grids, stage } from "./stage";
import { svg } from "./svg";

const slug = "code-cards";
const save = (film: Film) => {
  writeFilm(slug, film, { baseRev: readStoredFilm(slug)!.rev, owner: true });
  return readStoredFilm(slug)!.film;
};

function cut(before: Film, duration: number) {
  const after = structuredClone(before);
  after.shots[0].dur = duration;
  return save(followCut(before, after));
}

function checkClock(original: Film, keys: Set<string>) {
  const voice = structuredClone(original);
  const src = "videos/the-keeper-of-a-small/voiceover.wav";
  voice.captions = "WEBVTT\n\n00:00:04.000 --> 00:00:05.000\nBlue sky\n";
  voice.audioClips = [{ id: "line", src, position: 3, start: 2, end: 6, speed: 1.5, channel: "voiceover", volume: 1 }];
  const before = save(voice);
  const after = structuredClone(before);
  after.audioClips![0].position = 2;
  const moved = save(followCut(before, after));
  const clock = moved.artworkBeforeCut!.clock;
  assert.deepEqual(clock[0], { line: "voice", key: src, at: 3, from: 3, length: 4, speed: 1.5 });
  assert.deepEqual(clock[1], { line: "scene", key: before.shots[0].id, at: 0, from: 0, length: 3, speed: 1 });
  assert.match(moved.captions!, /00:00:03\.000 --> 00:00:04\.000/);
  assert.equal(withUncutArtwork(moved).film.captions, before.captions);
  const alternatives = { at: 2, from: 2, speed: 1, length: 0.5, key: "other", line: "scene" };
  for (const [field, value] of Object.entries(alternatives)) {
    const stale = structuredClone(moved);
    Object.assign(stale.artworkBeforeCut!.clock[0], { [field]: value });
    const read = withUncutArtwork(save(stale));
    assert.equal(read.uncut.captions, false, field);
    assert.equal(read.film.captions, moved.captions, field);
    keys.add("film.artworkBeforeCut.clock[]." + field);
  }
  keys.add("film.artworkBeforeCut.clock");
  for (const line of ["voice", "scene"]) keys.add(`film.artworkBeforeCut.clock[].line="${line}"`);
}

export function checkArtwork(failures: Error[]) {
  const original = readStoredFilm(slug)!.film;
  const keys = new Set<string>();
  const prefix = "film.artworkBeforeCut";
  const setups: ((film: Film) => void)[] = [
    film => stage(film, "cel"), film => stage(film, "lit"), film => stage(film, "dots"),
    ...grids.map(grid => (film: Film) => grid.change(film, true)),
    film => {
      raster(film, true);
      film.scene!.renderer = "svg";
      const [background, prop] = film.scene!.props.splice(0, 2);
      film.scene!.background = background;
      film.scene!.props.push(prop);
      for (const asset of [background, prop]) {
        asset.raster!.exhibit = { id: "chart", creditAssetId: "source" };
        asset.layer = 2;
      }
    },
    film => {
      svg(film, true);
      const scene = film.scene!;
      const background = scene.props.splice(1, 1)[0];
      scene.background = background;
      background.tracks = [{ trackId: "x", keyframes: [{ frame: 120, value: 480 }, { frame: 180, value: 600 }] }];
      background.animation = {
        timelineId: "background",
        clips: SVG_ANIMATABLE_PROPERTIES.map((property, index) => ({
          clipId: "motion-" + index, property, targets: [property === "drawOn" ? "b" : "a"],
          from: 0.5, to: 1, startFrame: 120 + index * 60, durationFrames: 30,
          easing: SVG_EASINGS[index % SVG_EASINGS.length], staggerFrames: 2,
          ...(property === "rotate" ? { origin: { x: 20, y: 10 } } : {}),
        })),
      };
    },
  ];
  try {
    checkClock(original, keys);
    for (const [i, setup] of setups.entries()) {
      const source = structuredClone(original);
      source.captions = "WEBVTT\n\n00:00:04.000 --> 00:00:05.000\nBlue sky\n";
      setup(source);
      const scene = source.scene!;
      source.soundtrack = soundtrackSchema.parse({ quiet: [{ timeSec: 4, why: "Leave room for the action" }] });
      if (scene.treatment === "dots-v1") scene.treatments = [
        { startFrame: 120, endFrame: 180, treatment: "cel-v1" },
        { startFrame: 180, endFrame: 240, treatment: "dots-v1" },
      ];
      if (i === 1 || i === 2) {
        scene.props = structuredClone(original.scene!.props);
        scene.background.plane = i === 1 ? "background" : "foreground";
        scene.props[0].plane = i === 1 ? "foreground" : "background";
      }
      scene.camera = {
        holdPush: 0.02,
        keyframes: SVG_EASINGS.map((easing, index) => ({
          frame: 120 + 90 * index, center: { x: 960 + index * 10, y: 960 }, zoom: 1 + index / 20, rotation: index, easing,
        })),
      };
      if (i === 0) scene.stageObjects![0].motion![0].startFrame = 120;
      const before = save(source);
      const first = cut(before, 2);
      assert.equal(first.scene!.camera!.keyframes[0].frame, 90);
      assert.match(first.captions!, /00:00:03\.000 --> 00:00:04\.000/);
      if (i === 0) {
        const start = first.scene!.stageObjects![0].motion![0].startFrame;
        if (start !== 90) failures.push(new Error(`film.scene.stageObjects[].motion[].startFrame: expected 90 after cut, got ${start}`));
      }
      const second = cut(first, 1);
      assert.equal(second.scene!.camera!.keyframes[0].frame, 60);
      assert.match(second.captions!, /00:00:02\.000 --> 00:00:03\.000/);
      assert.deepEqual(second.soundtrack?.quiet, [{ timeSec: 2, why: "Leave room for the action" }]);
      const reset = cut(second, 3);
      assert.deepEqual(reset.soundtrack?.quiet, before.soundtrack?.quiet);
      assert.equal(reset.artworkBeforeCut, undefined);
      assert.deepEqual(reset.scene, before.scene);
      const restored = withUncutArtwork(second);
      assert.deepEqual(restored.uncut, { scene: true, captions: true });
      assert.deepEqual(restored.film.scene, before.scene);
      assert.equal(restored.film.captions, before.captions);
      assert.equal(restored.film.artworkBeforeCut, undefined);

      // A later caption edit invalidates only captions. A newer scene wins over the saved scene.
      second.captions = "off";
      const changed = save(second);
      const partial = withUncutArtwork(changed);
      assert.deepEqual(partial.uncut, { scene: true, captions: false });
      assert.equal(partial.film.captions, "off");
      changed.scene!.camera!.keyframes[0].center.x += 70;
      const newer = save(changed);
      const result = withUncutArtwork(newer);
      assert.equal(result.uncut.scene, false);
      assert.deepEqual(result.film.scene, newer.scene);
      for (const key of obligations(prefix + ".scene", sceneSchema, restored.film.scene)) {
        // The default empty actor list is checked as a retirement, never a working setting.
        if (key !== prefix + ".scene.actors") keys.add(key);
      }
    }
  } finally {
    save(original);
  }
  for (const name of ["", ".scene", ".captions", ".quiet", ".quiet[].why", ".quiet[].timeSec"]) keys.add(prefix + name);
  return keys;
}
