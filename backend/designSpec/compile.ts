/**
 * File Description: Compiles a design spec into the film's scene.
 * Cues are resolved against the film's measured narration, clips and camera poses are added
 * through the kit's Timeline (so a snap, camera discontinuity or second origin is refused with
 * the element named), and the result is the film with its `scene`, `accent`, `design` provenance
 * and any per-shot block overrides applied.
 * Declared pictures (the illustrated stage) become raster assets from the pinned files build.ts resolves.
 * Pure: it reads nothing from disk, so the build step and the tests share it.
 * Inputs and outputs: shot specifications, visual cues, and layout geometry -> compiled scene and shot timelines.
 * Used by: backend/designSpec/designer.ts, backend/designSpec/designSpec.test.ts.
 */

import { cutProblem } from "../../src/dl/cameraCuts";
import { canvasEffectProblem } from "../../src/dl/filmEffects";
import { DEVICE_BLOCKS, type Film } from "../../src/dl/schema";
import type { CameraTrack, EnvironmentAsset, RasterSource, Scene, StageObject, StageObjectMotionClip } from "../../src/dl/scene/types";
import { DOT_RESOURCE_HASH } from "../../src/dl/scene/rigs/registry";
import { compileCameraTrack } from "../../src/dl/scene/cameraTrack";
import { stageViewport } from "../../src/dl/scene/projection";
import { adjustStageCameraForFormat, INSET_FORMAT_FRAMES } from "../../src/dl/fullScreenHeroLayout";
import { FPS, SCENE_SIZE, Timeline, createCues, narrationTimingForFilm, type Cues } from "../sceneKit";
import { resolveCue, collapsedCueShot } from "./cues";
import { DEFAULT_BACKGROUND_FILE, type DesignSpec, type SpecCamera, type SpecClip, type SpecStage3d } from "./spec";
import { resolveSoundtrack } from "./soundtrack";
import { planSpliceWindow, spacePosesAtCuts, SPLICE_EASING, type SpliceOptions } from "../reelCut/splice";
import { planStretchedGlides, type GlideShot } from "../reelCut/glide";
import type { TimedWord } from "../pcm";

/** Who produced a design, recorded on the film. */
export type DesignSource = "agent" | "server-model" | "hand-built";

// Compiles camera poses into a keyframe track: each pose becomes a Timeline.camera() move from the previous one.
function compileCamera(inputPoses: SpecCamera[], cues: Cues, errors: string[], splice?: SpliceOptions, glide?: { keptShots: readonly GlideShot[]; fps: number; holdPush?: number }): CameraTrack | undefined {
  // A spliced reel drops the poses of dropped shots: the camera eases between the kept poses instead of collapsing them onto one frame.
  const spliced = splice && cues.collapsed?.size;
  const poses = spliced ? inputPoses.filter((pose) => !collapsedCueShot(pose.at, cues)) : inputPoses;
  const resolved = spliced ? poses.map((pose) => {
    try { return Math.min(resolveCue(pose.at, cues), cues.durationFrames - 1); } catch { return undefined; }
  }) : [];
  // A glide the splice window cannot hold under the camera rule is stretched into the next kept shot, or reported when that shot has no room.
  const planned = spliced && splice.limits && glide ? planStretchedGlides({
    poses: poses.map((pose, i) => ({ id: pose.id ?? `camera-${i}`, center: [pose.center[0], pose.center[1]] as const, zoom: pose.zoom, ...(pose.easing ? { easing: pose.easing } : {}) })),
    frames: resolved, cuts: [...cues.collapsed!.values()], keptShots: glide.keptShots, totalFrames: cues.durationFrames, fps: glide.fps, sceneSize: SCENE_SIZE,
    limits: splice.limits, gap: splice.frames, ...(glide.holdPush !== undefined ? { holdPush: glide.holdPush } : {}),
  }) : undefined;
  // A failed plan reports its error and leaves the frames as authored; the compile then fails on that error alone.
  errors.push(...planned?.errors ?? []);
  const stretched = planned && !planned.errors.length ? planned.frames : undefined;
  const spaced = spliced ? spacePosesAtCuts(stretched ?? resolved, [...cues.collapsed!.values()], splice.frames) : new Map<number, number>();
  const timeline = new Timeline("camera", cues.durationFrames);
  const lastFrame = cues.durationFrames - 1;
  const seen = new Set<string>();
  let prev: { id: string; frame: number; pose: SpecCamera } | undefined;
  poses.forEach((pose, i) => {
    const id = pose.id ?? `camera-${i}`;
    if (seen.has(id)) errors.push(`camera pose "${id}" is declared twice`);
    seen.add(id);
    let frame: number;
    try {
      // A cue on the film's end resolves one past the last frame; the camera must arrive on a real one.
      frame = spaced.get(i) ?? stretched?.[i] ?? Math.min(resolveCue(pose.at, cues), lastFrame);
    } catch (err) {
      errors.push(`camera "${id}": ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (frame < 0) {
      errors.push(`camera "${id}": cue "${pose.at}" resolves to frame ${frame}, before the film starts`);
      return;
    }
    if (!prev) {
      if (pose.easing) errors.push(`camera "${id}": the first pose has no move to arrive by, so remove its easing`);
    } else {
      // Dropping a shot can merge two identical holds without creating a camera jump.
      if (cues.collapsed?.size && frame === prev.frame && pose.center[0] === prev.pose.center[0] && pose.center[1] === prev.pose.center[1] && pose.zoom === prev.pose.zoom && (pose.rotation ?? 0) === (prev.pose.rotation ?? 0)) return;
      if (frame <= prev.frame) {
        errors.push(`camera "${id}": cue "${pose.at}" is frame ${frame}, not after "${prev.id}" at frame ${prev.frame}; list poses in time order, each at least one frame apart`);
      } else {
        try {
          timeline.camera({
            id,
            from: { center: { x: prev.pose.center[0], y: prev.pose.center[1] }, zoom: prev.pose.zoom, rotation: prev.pose.rotation },
            to: { center: { x: pose.center[0], y: pose.center[1] }, zoom: pose.zoom, rotation: pose.rotation },
            start: prev.frame,
            end: frame,
            ...(pose.easing ? { easing: pose.easing } : {}),
          });
        } catch (err) {
          errors.push(`camera "${id}": ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    prev = { id, frame, pose };
  });
  return timeline.buildCamera();
}

// Fits one fixed, proportionally scaled plate over the camera's entire view in both formats.
function coverPlate(plate: RasterSource, camera: CameraTrack | undefined, frames: number, fps: number) {
  const track = compileCameraTrack(camera, Math.max(1, frames), SCENE_SIZE, fps);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { width, height } of Object.values(INSET_FORMAT_FRAMES)) {
    const { halfWidth, halfHeight } = stageViewport(width, height, SCENE_SIZE);
    for (const pose of track) {
      const { center, zoom, rotation } = adjustStageCameraForFormat(pose, width, height, SCENE_SIZE);
      // Rotate the viewport back into scene space and enclose its four corners.
      const radians = rotation * Math.PI / 180;
      const cos = Math.abs(Math.cos(radians)), sin = Math.abs(Math.sin(radians));
      const xRadius = (halfWidth * cos + halfHeight * sin) / zoom;
      const yRadius = (halfWidth * sin + halfHeight * cos) / zoom;
      left = Math.min(left, center.x - xRadius);
      right = Math.max(right, center.x + xRadius);
      top = Math.min(top, center.y - yRadius);
      bottom = Math.max(bottom, center.y + yRadius);
    }
  }
  return {
    position: { x: (left + right) / 2, y: (top + bottom) / 2 },
    scale: Math.max((right - left) / plate.width, (bottom - top) / plate.height),
  };
}

/** Fixed defaults for the lit look of a 3D stage (`look: "lit"`). */
const DEFAULT_LIT_LOOK = { backdropDepth: 160, softness: 14, shadowStrength: 0.45, exposure: 1 } as const;

// Normalizes a design object's shape size into the canonical [a, b, c] scene-unit triple.
function normalizeStage3dSize(id: string, shape: StageObject["shape"], size: SpecStage3d["objects"][number]["size"], errors: string[]): [number, number, number] {
  if (typeof size === "number") {
    if (shape === "torus") {
      const tube = Math.max(1, size * 0.3);
      return [size, tube, tube];
    }
    return [size, size, size];
  }
  if (shape === "box") {
    if (size.length === 3) return [size[0], size[1], size[2]];
    errors.push(`stage3d object "${id}": box size must be one number or [width, height, depth]`);
    return [size[0], size[1], size[0]];
  }
  if (shape === "sphere") {
    errors.push(`stage3d object "${id}": sphere size must be one diameter number`);
    return [size[0], size[0], size[0]];
  }
  if (size.length === 2) {
    return shape === "torus" ? [size[0], size[1], size[1]] : [size[0], size[1], size[0]];
  }
  errors.push(`stage3d object "${id}": ${shape} size must be one number or ${shape === "torus" ? "[diameter, tube]" : "[diameter, height]"}`);
  return [size[0], size[1], size[2]];
}

// Compiles design.json's optional `stage3d` block into scene-level Three stage fields.
function compileStage3d(stage3d: SpecStage3d, cues: Cues, errors: string[]): Pick<Scene, "renderer" | "treatment" | "treatmentResourceHash" | "lit" | "stageObjects"> {
  const seen = new Set<string>();
  const stageObjects: StageObject[] = stage3d.objects.map((obj) => {
    if (seen.has(obj.id)) errors.push(`stage3d object "${obj.id}" is declared twice`);
    seen.add(obj.id);
    const size = normalizeStage3dSize(obj.id, obj.shape, obj.size, errors);
    const motion: StageObjectMotionClip[] = [];
    for (const [i, clip] of (obj.motion ?? []).entries()) {
      try {
        const start = resolveCue(clip.start, cues);
        const end = resolveCue(clip.end, cues);
        if (start < 0 || start >= cues.durationFrames) {
          errors.push(`stage3d.${obj.id}.motion.${i}: cue "${clip.start}" resolves to frame ${start}, outside the film`);
          continue;
        }
        const dropped = start === end ? collapsedCueShot(clip.start, cues) ?? collapsedCueShot(clip.end, cues) : undefined;
        if (end <= start && !dropped) {
          errors.push(`stage3d.${obj.id}.motion.${i}: end cue "${clip.end}" (frame ${end}) must be after start cue "${clip.start}" (frame ${start})`);
          continue;
        }
        if (clip.property === "scale" && (clip.from <= 0 || clip.to <= 0)) {
          errors.push(`stage3d.${obj.id}.motion.${i}: scale values must be positive`);
          continue;
        }
        const startFrame = dropped ? Math.max(0, start - 1) : start;
        const endFrame = dropped ? Math.max(startFrame + 1, end) : end;
        motion.push({
          property: clip.property,
          from: clip.from,
          to: clip.to,
          startFrame,
          durationFrames: Math.max(1, endFrame - startFrame),
          ...(clip.easing ? { easing: clip.easing } : {}),
        });
      } catch (err) {
        errors.push(`stage3d.${obj.id}.motion.${i}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return {
      id: obj.id,
      shape: obj.shape,
      size,
      color: obj.color,
      position: { x: obj.position[0], y: obj.position[1], z: obj.position[2] ?? 0 },
      rotation: { x: obj.rotation?.[0] ?? 0, y: obj.rotation?.[1] ?? 0, z: obj.rotation?.[2] ?? 0 },
      ...(motion.length ? { motion } : {}),
    };
  });
  if (stage3d.look === "dots") {
    return { renderer: "three", treatment: "dots-v1", treatmentResourceHash: DOT_RESOURCE_HASH, stageObjects };
  }
  if (stage3d.look === "lit") {
    return { renderer: "three", treatment: "cel-v1", lit: { ...DEFAULT_LIT_LOOK }, stageObjects };
  }
  return { renderer: "three", treatment: "cel-v1", stageObjects };
}

// Compiles a spec onto a film. Returns the new film, or every error found (never a partial film).
export function compileDesign(
  film: Film,
  spec: DesignSpec,
  words: TimedWord[],
  source: DesignSource,
  options: { collapsed?: ReadonlyMap<string, number>; format?: "long" | "reel"; splice?: SpliceOptions; pictures?: Readonly<Record<string, RasterSource>> } = {},
): { film?: Film; errors: string[]; collapsedClips?: Array<{ asset: string; clipId: string; shotId: string; frame: number }> } {
  const errors: string[] = [];
  const problem = canvasEffectProblem({ ...film, direction: spec.direction ?? film.direction }, spec.effects ?? film.effects ?? spec.cuts ?? film.cuts, !!spec.camera?.some(p => p.rotation));
  if (problem) return { errors: [problem] };
  const collapsedClips: Array<{ asset: string; clipId: string; shotId: string; frame: number }> = [];
  const fps = film.fps ?? FPS;
  const cues = createCues(narrationTimingForFilm(film, words), fps, options);
  const pkg = `videos/${film.id}`;
  const cuts: Film["cuts"] = [];
  for (const cut of spec.cuts ?? []) {
    if (collapsedCueShot(cut.at, cues)) continue;
    try {
      cuts.push({ ...cut, at: resolveCue(cut.at, cues) });
    } catch (err) {
      errors.push(`cut "${cut.at}": ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const cutError = cutProblem(cuts, cues.durationFrames);
  if (cutError) errors.push(cutError);

  const assetIds = new Set<string>();
  for (const a of spec.assets) {
    if (assetIds.has(a.id)) errors.push(`asset "${a.id}" is declared twice`);
    assetIds.add(a.id);
  }
  for (const clip of spec.clips) {
    if (!assetIds.has(clip.asset)) errors.push(`clip "${clip.id}" animates unknown asset "${clip.asset}"`);
  }
  const shotIds = new Set(film.shots.map((s) => s.id));
  for (const id of Object.keys(spec.shots ?? {})) {
    if (!shotIds.has(id) && !options.collapsed?.has(id)) errors.push(`shots."${id}" overrides a shot the film does not have (shots: ${[...shotIds].join(", ")})`);
  }

  // A declared picture resolves to its pinned, cached file (build.ts); an unresolved one is an error, never a placeholder.
  const declaredPictures = new Set((("pictures" in spec ? spec.pictures?.items : undefined) ?? []).map((p) => p.id));
  const pictureSource = (where: string, id: string): RasterSource | undefined => {
    const source = Object.prototype.hasOwnProperty.call(options.pictures ?? {}, id) ? options.pictures?.[id] : undefined;
    if (!declaredPictures.has(id) && source?.exhibit?.id !== id) {
      errors.push(`${where} names picture "${id}", which design.json's pictures do not declare`);
      return undefined;
    }
    if (!source) errors.push(`${where}: picture "${id}" is not resolved; build designs through buildDesign, which reads the picture cache`);
    return source;
  };
  const props: EnvironmentAsset[] = spec.assets.filter((a) => "file" in a || "picture" in a).map((a) => {
    if (!("file" in a) && !("picture" in a)) throw new Error("a stage asset requires a file or a picture");
    const timeline = new Timeline(`${a.id}-motion`, cues.durationFrames);
    // Spliced reel state: per element slot, the value it holds, when its last kept clip ended and the dropped clips awaiting one eased carry.
    // Names the element slot a property writes (scale is tracked by its X slot).
    const slotKey = (target: string, property: string) => `${target}::${property === "scale" ? "scaleX" : property}`;
    const held = new Map<string, number>();
    const idleFrom = new Map<string, number>();
    type Pending = { target: string; property: SpecClip["property"]; from: number; to: number; cutFrame: number; origin?: SpecClip["origin"]; clips: Array<{ clip: SpecClip; shotId: string; frame: number; start: number; end: number }> };
    const pending = new Map<string, Pending>();
    // Slots that have a clip in the timeline, and slots whose dropped clips netted zero: a netted slot that never gets a clip must still hold its initial value.
    const written = new Set<string>();
    const netZero = new Map<string, Pending>();
    // Adds one clip as authored, tracking the value each of its slots now holds.
    const addClip = (clip: SpecClip, extra: { targets?: string[]; id?: string; from?: number; start: number; end: number; dropped?: boolean }) => {
      timeline.add({
        id: extra.id ?? clip.id,
        targets: extra.targets ?? clip.targets,
        property: clip.property,
        from: extra.from ?? clip.from,
        to: clip.to,
        start: extra.start,
        end: extra.end,
        ...(clip.easing ? { easing: clip.easing } : {}),
        ...(clip.stagger && !extra.dropped ? { stagger: clip.stagger } : {}),
        ...(clip.origin ? { origin: { x: clip.origin[0], y: clip.origin[1] } } : {}),
        ...(clip.allowJump ? { allowJump: true } : {}),
      });
      for (const target of extra.targets ?? clip.targets) {
        written.add(slotKey(target, clip.property));
        held.set(slotKey(target, clip.property), clip.to);
        idleFrom.set(slotKey(target, clip.property), Math.max(idleFrom.get(slotKey(target, clip.property)) ?? 0, extra.end + (clip.stagger && !extra.dropped ? clip.stagger * (clip.targets.length - 1) : 0)));
      }
    };
    // Settles a slot's dropped clips before the next kept clip: one eased carry in the idle gap, or the collapsed clips when no gap fits.
    // When no gap fits and the next kept clip leaves from the carried value, that clip absorbs the carry and starts from the pre-cut value (returned).
    const settle = (key: string, gapEnd: number, next?: SpecClip): number | undefined => {
      const carry = pending.get(key);
      if (!carry) return undefined;
      pending.delete(key);
      if (Math.abs(carry.to - carry.from) <= 1e-6) {
        held.set(key, carry.to);
        netZero.set(key, carry);
        return undefined;
      }
      const window = options.splice ? planSpliceWindow({ gapStart: idleFrom.get(key) ?? 0, gapEnd, cutFrame: carry.cutFrame, frames: options.splice.frames }) : undefined;
      if (window) {
        const first = carry.clips[0].clip;
        timeline.add({ id: `splice-${first.id}-${carry.target}`, targets: [carry.target], property: carry.property, from: carry.from, to: carry.to,
          start: window.start, end: window.end, easing: SPLICE_EASING, ...(carry.origin ? { origin: { x: carry.origin[0], y: carry.origin[1] } } : {}) });
        written.add(key);
        held.set(key, carry.to);
        idleFrom.set(key, window.end);
        return undefined;
      }
      if (options.splice && next && !next.allowJump && slotKey(carry.target, next.property) === key && Math.abs(next.from - carry.to) <= 1e-6) return carry.from;
      for (const entry of carry.clips) {
        const clipId = entry.clip.targets.length === 1 ? entry.clip.id : `${entry.clip.id}-${carry.target}`;
        collapsedClips.push({ asset: a.id, clipId, shotId: entry.shotId, frame: entry.frame });
        addClip(entry.clip, { targets: [carry.target], id: clipId, start: Math.max(0, entry.start - 1), end: Math.max(1, entry.end), dropped: true });
      }
    };
    for (const clip of spec.clips.filter((c) => c.asset === a.id)) {
      try {
        const start = resolveCue(clip.start, cues);
        const end = resolveCue(clip.end, cues);
        const dropped = start === end ? collapsedCueShot(clip.start, cues) ?? collapsedCueShot(clip.end, cues) : undefined;
        let absorbed: number | undefined;
        if (options.splice) {
          if (dropped && !clip.allowJump) {
            for (const target of clip.targets) {
              const key = slotKey(target, clip.property);
              const carry = pending.get(key) ?? { target, property: clip.property, from: held.get(key) ?? clip.from, to: clip.to, cutFrame: start, clips: [] };
              carry.to = clip.to;
              carry.cutFrame = start;
              if (clip.origin) carry.origin = clip.origin;
              carry.clips.push({ clip, shotId: dropped, frame: start, start, end });
              pending.set(key, carry);
            }
            continue;
          }
          for (const target of clip.targets) absorbed = settle(slotKey(target, clip.property), start, clip.targets.length === 1 ? clip : undefined) ?? absorbed;
        }
        // A hidden collapsed change still leaves its final value for the next shot. The design
        // checker rejects this one-frame representation whenever the change would be visible.
        if (dropped) collapsedClips.push({ asset: a.id, clipId: clip.id, shotId: dropped, frame: start });
        addClip(clip, { ...(absorbed !== undefined ? { from: absorbed } : {}), start: dropped ? Math.max(0, start - 1) : start, end: dropped ? Math.max(1, end) : end, dropped: !!dropped });
      } catch (err) {
        errors.push(`clip "${clip.id}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    try {
      for (const key of [...pending.keys()]) settle(key, cues.durationFrames);
    } catch (err) {
      errors.push(`asset "${a.id}" splice: ${err instanceof Error ? err.message : String(err)}`);
    }
    // A slot animated only inside dropped shots with zero net change has no clip, so the engine would show its SVG default (opacity 1) from frame 0.
    // One hold clip keeps the value the slot had before the cut.
    try {
      for (const [key, carry] of netZero) {
        if (written.has(key)) continue;
        timeline.add({ id: `hold-${carry.clips[0].clip.id}-${carry.target}`, targets: [carry.target], property: carry.property, from: carry.from, to: carry.from, start: 0, end: 1,
          ...(carry.origin ? { origin: { x: carry.origin[0], y: carry.origin[1] } } : {}) });
      }
    } catch (err) {
      errors.push(`asset "${a.id}" splice hold: ${err instanceof Error ? err.message : String(err)}`);
    }
    const built = timeline.build();
    const raster = "picture" in a && a.picture !== undefined ? pictureSource(`asset "${a.id}"`, a.picture) : undefined;
    return {
      assetId: a.id,
      ...(spec.stage3d ? { plane: a.plane ?? "background" } : a.plane ? { plane: a.plane } : {}),
      ...("file" in a && a.file !== undefined ? { svgSource: `${pkg}/${a.file}` } : {}),
      ...(raster ? { raster } : {}),
      ...(a.layer !== undefined ? { layer: a.layer } : {}),
      position: { x: a.position[0], y: a.position[1] },
      scale: a.scale,
      rotation: a.rotation,
      opacity: a.opacity,
      ...(built.clips.length ? { animation: built } : {}),
    };
  });

  const stage3dFields = spec.stage3d ? compileStage3d(spec.stage3d, cues, errors) : undefined;

  const keptShots = film.shots.filter((shot) => !cues.collapsed?.has(shot.id)).map((shot) => ({ id: shot.id, from: cues.from(shot.id), to: cues.to(shot.id) }));
  const keyframes = spec.camera ? compileCamera(spec.camera, cues, errors, options.splice, { keptShots, fps, holdPush: spec.holdPush }) : undefined;
  if (spec.holdPush !== undefined && !keyframes) errors.push("holdPush needs `camera` poses: a film with a fixed camera has no hold to push in on");
  const camera = keyframes && spec.holdPush !== undefined ? { ...keyframes, holdPush: spec.holdPush } : keyframes;

  if (errors.length) return { errors };

  const plate = spec.background && "picture" in spec.background ? pictureSource("background", spec.background.picture) : undefined;
  if (errors.length) return { errors };
  const placement = plate && spec.background && "fit" in spec.background
    ? coverPlate(plate, camera, cues.durationFrames, fps)
    : {
      position: { x: SCENE_SIZE.w / 2, y: SCENE_SIZE.h / 2 },
      scale: spec.background && "scale" in spec.background ? spec.background.scale : 4.8,
    };
  const groundReason = spec.background && ("plain" in spec.background ? spec.background.plain : spec.background.why);
  const background: EnvironmentAsset = {
    assetId: "background",
    ...(plate ? { raster: plate } : { svgSource: `${pkg}/${spec.background && "file" in spec.background ? spec.background.file : DEFAULT_BACKGROUND_FILE}` }),
    layer: 0,
    ...placement,
    rotation: 0,
    opacity: 1,
  };
  const scene: Scene = {
    schemaVersion: "1.0.0" as Scene["schemaVersion"],
    sceneId: film.id,
    fps,
    durationFrames: cues.durationFrames,
    audioSource: film.voiceover?.src ?? (film.production?.voice === "off" ? "none" : ""),
    audioDurationMs: Math.round((film.voiceover?.durationSec ?? cues.durationFrames / fps) * 1000),
    sceneSize: { ...SCENE_SIZE },
    ...(stage3dFields ?? {}),
    ...(camera ? { camera } : {}),
    background,
    props,
    actors: [],
  };

  let soundtrack = film.soundtrack;
  if (spec.soundtrack) {
    try {
      soundtrack = resolveSoundtrack(spec.soundtrack, cues, film, options.format ?? "long");
    } catch (err) {
      errors.push(`soundtrack: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (errors.length) return { errors };

  const shots = film.shots.map((shot) => {
    const override = spec.shots?.[shot.id];
    if (!override) return shot;
    if (!override.blocks) return override.stage ? { ...shot, stage: override.stage } : shot;
    // An anchor shot draws a panel over the scene; text cards keep the scene in view.
    const keepsChart = override.blocks.some((b) => b.c === "StatCounter" || (DEVICE_BLOCKS as readonly string[]).includes(b.c));
    const stage = override.stage ?? (override.blocks.length === 0 ? "none" : keepsChart ? shot.stage : "frame");
    return { ...shot, stage, blocks: override.blocks };
  });

  return {
    film: {
      ...film,
      ...(spec.accent ? { accent: spec.accent } : {}),
      ...(spec.cuts ? { cuts: cuts.length ? cuts : undefined } : {}),
      ...(spec.effects ? { effects: spec.effects } : {}),
      ...(spec.direction ? { direction: spec.direction } : {}),
      ...(soundtrack ? { soundtrack } : {}),
      scene,
      ...(groundReason ? { plainGround: { reason: groundReason } } : {}),
      shots,
      design: { source, brief: spec.brief },
    } as Film,
    errors: [],
    collapsedClips,
  };
}
