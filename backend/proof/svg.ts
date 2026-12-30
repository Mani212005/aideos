/**
 * File Description: Probe line endpoints, path reveal, local pivots, stagger and whole-asset motion.
 * Inputs and outputs: Fixture artwork in a 4-by-5 grid -> field-specific tracks and sample windows.
 * Used by: backend/proof/pictures.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { Film } from "../../src/dl/schema";
import { SCENE_TRACK_IDS } from "../../src/dl/scene/schema";
import type { EnvironmentAsset, SvgAnimationClip } from "../../src/dl/scene/types";
import { emitFilmIr } from "../nativeRenderer";
import { packageDir, readStoredFilm, writeFilm } from "../pipeline/filmStore";
import type { RenderIr } from "../renderIr/schema";

const artwork = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-120 -70 240 140">
<line id="a" x1="-90" y1="-30" x2="90" y2="30" stroke="#ed2360" stroke-width="18"/>
<path id="b" d="M-90 40 L10 30 L90 -40" fill="none" stroke="#239FDD" stroke-width="14"/>
</svg>`;
const endpoints = { x1: -90, y1: -30, x2: 90, y2: 30 };
const edits: Record<string, (clip: SvgAnimationClip, on: boolean) => void> = {
  'property="drawOn"': (clip, on) => Object.assign(clip, { targets: ["b"], property: "drawOn", from: on ? 0 : 1, to: 1 }),
  from: (clip, on) => { if (on) clip.from = -90; },
  to: (clip, on) => { if (on) clip.to = -70; },
  startFrame: (clip, on) => { if (on) clip.startFrame = 27; },
  durationFrames: (clip, on) => { if (on) clip.durationFrames = 30; },
  targets: (clip, on) => { if (on) clip.targets = ["b"]; },
  staggerFrames: (clip, on) => { clip.targets = ["a", "b"]; clip.staggerFrames = on ? 28 : 0; },
};
for (const property of Object.keys(endpoints) as (keyof typeof endpoints)[]) {
  edits[`property="${property}"`] = (clip, on) => {
    clip.property = property;
    clip.from = endpoints[property];
    clip.to = on ? -clip.from : clip.from;
  };
}
for (const axis of ["x", "y"] as const) {
  edits["origin." + axis] = (clip, on) => {
    clip.property = "rotate";
    clip.origin = { x: 0, y: 0 };
    if (on) clip.origin[axis] = 60;
  };
}
const clips = Object.keys(edits);
export const svgCells = [
  ...clips.map(field => "animation.clips[]." + field),
  ...SCENE_TRACK_IDS.map(track => "tracks[].trackId=" + track),
  "tracks[].keyframes[].frame", "tracks[].keyframes[].value",
].map((key, i) => ({ key, x: 40 + i % 4 * 80, y: 18 + Math.floor(i / 4) * 36, id: "line-" + i }));
assert(svgCells.length <= 20);

export function svg(film: Film, on: boolean) {
  const scene = film.scene!;
  const svgSource = path.posix.join(path.posix.dirname(scene.props[0].svgSource!), "proof-lines.svg");
  fs.writeFileSync(path.join(packageDir(film.id), "visuals", path.basename(svgSource)), artwork);
  scene.props = svgCells.map(({ x, y, id, key }, i): EnvironmentAsset => {
    const asset: EnvironmentAsset = {
      assetId: id, svgSource, position: { x: x * 6, y: 960 + (y - 90) * 6 },
      scale: 1, rotation: 0, opacity: 0.89,
    };
    if (i < clips.length) {
      const clip: SvgAnimationClip = {
        clipId: id, targets: ["a"], property: "translateX", from: 0, to: 95,
        startFrame: 0, durationFrames: 64, easing: "linear",
      };
      edits[clips[i]](clip, on);
      asset.animation = { timelineId: id, clips: [clip] };
    } else {
      const trackId = SCENE_TRACK_IDS[i - clips.length] ?? "x";
      const start = trackId === "x" || trackId === "y" ? asset.position[trackId] : asset[trackId];
      const end = trackId === "scale" || trackId === "opacity" ? 0.3 : start + 80;
      if (on || !key.includes("trackId")) asset.tracks = [{ trackId, keyframes: [
        { frame: 0, value: start },
        { frame: on && key.endsWith(".frame") ? 28 : 64, value: on && key.endsWith(".value") ? start - 80 : end },
      ] }];
    }
    return asset;
  });
}

export function checkSvg(ir: RenderIr, film: Film) {
  for (const prop of film.scene!.props) {
    const node = ir.stage.find(n => n.id === "asset-" + prop.assetId);
    assert(node?.kind === "svg", prop.assetId);
    assert.equal(node.opacity, prop.opacity);
    assert.deepEqual(node.tracks.map(t => t.property), prop.tracks?.map(t => t.trackId) ?? []);
    for (const clip of prop.animation?.clips ?? []) {
      for (const [index, target] of clip.targets.entries()) {
        const track: (typeof node.elementTracks)[number] | undefined = node.elementTracks.find(t => t.target === target && t.property === clip.property);
        const frame = clip.startFrame + index * (clip.staggerFrames ?? 0);
        assert.deepEqual(track?.origin, clip.origin, prop.assetId);
        assert.deepEqual(track?.keyframes, [
          { frame, value: clip.from, ease: clip.easing }, { frame: frame + clip.durationFrames, value: clip.to },
        ], prop.assetId);
      }
    }
  }
}

// The padded spline can dip below zero long after two valid keys.
// Keep each failure independent so neither property can mask the other.
export function checkTrackTails() {
  const slug = "code-cards";
  const errors: Error[] = [];
  for (const trackId of ["scale", "opacity"]) {
    const { film, rev } = readStoredFilm(slug)!;
    film.scene!.props[0].tracks = [{ trackId, keyframes: [{ frame: 0, value: 1 }, { frame: 64, value: 0.1 }] }];
    writeFilm(slug, film, { owner: true, baseRev: rev });
    try {
      const node = emitFilmIr(readStoredFilm(slug)!.film, "long").ir.stage.find(n => n.id === "asset-" + film.scene!.props[0].assetId);
      assert(node?.kind === "svg");
      const track = node.tracks.find(t => t.property === trackId);
      assert(track && track.keyframes.some(k => k.frame === 64 && Math.abs(k.value - 0.1) < 1e-8));
      assert(track.keyframes.every(k => k.frame < 64 || Math.abs(k.value - 0.1) < 1e-8));
    } catch (error) {
      errors.push(new Error(`film.scene.props[].tracks ${trackId}: ${String(error).slice(0, 300)}`));
    }
  }
  return errors;
}
