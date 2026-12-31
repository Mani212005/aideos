/**
 * File Description: The stage of the Render IR emitter's documents: the pictures and artwork under the overlay, for a scene film its SVG artwork, raster pictures (each pinned to its PNG) and Three stage under the scene's compiled camera, and for a node-graph film its canvas artwork under the flat or projected camera.
 * Inputs and outputs: the emit input, the scene or the node-graph canvas request, the frozen frame, the story and scene lengths and the fonts -> the part of a document that depends on its canvas (version, scene size, assets, camera, stage nodes and package files), or a refusal when a scene's artwork or timeline is not valid.
 * Used by: backend/renderIr/emit.ts (build).
 */
import type { Scene, EnvironmentAsset } from "../../src/dl/scene/types";
import { validateSvgTimeline } from "../../src/dl/scene/svgAnimation";
import { compileCameraTrack } from "../../src/dl/scene/cameraTrack";
import { compileScene } from "../../src/dl/scene/compile";
import { parseSvgDocument, collectSvgElementIds, dropRepeatedSvgIds } from "../../src/dl/scene/svgDocument";
import { adjustStageCameraForFormat } from "../../src/dl/fullScreenHeroLayout";
import { RENDER_IR_VERSION, RENDER_IR_VERSION_2, RENDER_IR_VERSION_3, RENDER_IR_VERSION_5, RENDER_IR_VERSION_10, type Node, type RenderIr, type Asset } from "./schema";
import { rasterElementIds } from "../../src/dl/scene/raster";
import { linearKeyframes } from "./irValues";
import { type EmittedStage3d } from "./emitStage3d";
import { emitNodeGraphCanvas } from "./emitNodeGraph";
import { elementTracks } from "./emitTracks";
import { FORMAT_SIZE, NativeUnsupportedError, type EmitInput, type PackageFile } from "./emitTypes";

/** The Render IR image asset id of a picture asset. */
const imageAssetId = (assetId: string) => `img-${assetId}`;

/** Where a picture is staged inside the render package: by its pinned sha256, so a picture used twice is copied once. */
const picturePackagePath = (sha256: string) => `pictures/${sha256}.png`;

/** The scene's stage nodes: background then props (or the `assets` given, for one plane of a Three film), each with its element tracks frozen after `lastFrame`. */
function stageNodes(scene: Scene, svgIds: Record<string, string[]>, lastFrame: number, assets = [scene.background, ...scene.props].filter(Boolean) as EnvironmentAsset[]): Node[] {
  const needsDense = assets.some((a) => (a.tracks ?? []).some((t) => t.keyframes.length > 0));
  // Asset-level tracks are Catmull-Rom curves the IR has no ease for: take them from the compiler, per frame.
  const compiled = needsDense ? compileScene(scene, { clockMs: 0, assetElementIds: svgIds }) : null;
  return assets.map((asset) => {
    const tracks = [];
    if (compiled) {
      const entity = (f: number) => compiled.frames[Math.min(f, lastFrame)].entities.find((e) => e.entityId === asset.assetId)!.transform;
      for (const [property, key] of [["x", "x"], ["y", "y"], ["scale", "scale"], ["rotation", "rotation"], ["opacity", "opacity"]] as const) {
        if ((asset.tracks ?? []).some((t) => t.trackId === key && t.keyframes.length > 0)) {
          tracks.push({ property, keyframes: linearKeyframes((f) => entity(f)[key], 0, lastFrame) });
        }
      }
    }
    // The placement of the artwork: the same fields, in the same order, for an svg node and for a picture.
    const placement = {
      x: asset.position.x,
      y: asset.position.y,
      scale: asset.scale ?? 1,
      rotation: asset.rotation ?? 0,
      ...(asset.opacity !== undefined && asset.opacity !== 1 ? { opacity: asset.opacity } : {}),
      layer: asset.layer ?? Math.round(asset.position.y),
    };
    if (asset.raster) {
      // A picture: the same placement and clips as an svg node, on its one element, drawn into its pixel box.
      return {
        kind: "image" as const,
        id: `asset-${asset.assetId}`,
        asset: imageAssetId(asset.assetId),
        ...placement,
        width: asset.raster.width,
        height: asset.raster.height,
        element: rasterElementIds(asset)[0],
        tracks,
        elementTracks: elementTracks(asset, lastFrame),
      };
    }
    return {
      kind: "svg" as const,
      id: `asset-${asset.assetId}`,
      asset: `svg-${asset.assetId}`,
      ...placement,
      tracks,
      elementTracks: elementTracks(asset, lastFrame),
    };
  });
}

/**
 * The stage of a Three film, as SceneStage draws it: the ground plane (the background and `plane: "background"`
 * props), the Three stage, then the foreground plane (`plane: "foreground"` props over a transparent background).
 * Props with no plane are not drawn on a Three film. The renderer draws stage siblings of equal layer in document
 * order, and groups and the stage3d node count as layer 0, so the planes keep this order.
 */
function threeStageNodes(scene: Scene, svgIds: Record<string, string[]>, lastFrame: number, stage3d: EmittedStage3d): Node[] {
  const group = (id: string, children: Node[]): Node => ({ kind: "group", id, x: 0, y: 0, scale: 1, rotation: 0, tracks: [], children });
  const ground = [scene.background, ...scene.props.filter((p) => p.plane === "background")].filter(Boolean) as EnvironmentAsset[];
  const foreground = scene.props.filter((p) => p.plane === "foreground");
  return [
    group("ground-plane", stageNodes(scene, svgIds, lastFrame, ground)),
    stage3d.node,
    ...(foreground.length ? [group("foreground-plane", stageNodes(scene, svgIds, lastFrame, foreground))] : []),
  ];
}

/** Whether a scene places any picture (raster asset), which makes its document `aideos.render/3`. */
function hasPictures(scene: Scene): boolean {
  return [scene.background, ...scene.props].some((a) => a?.raster !== undefined);
}

/** The part of a document that depends on what the film's canvas is: its version, scene size, assets, camera and stage. */
interface StagePart {
  schema: RenderIr["schema"];
  sceneSize: { width: number; height: number };
  assets: Asset[];
  camera: NonNullable<RenderIr["camera"]>;
  /** Clockwise camera roll in degrees at film frame `f` (zero when the camera does not roll). */
  rotationAt: (frame: number) => number;
  stage: Node[];
  files: PackageFile[];
}

/** The stage of a scene film: its SVG artwork and pictures (or Three stage) under the scene's compiled camera. */
export function sceneStagePart(input: EmitInput, scene: Scene, frozen: (f: number) => number, storyLast: number, last: number, frameScale: (f: number) => number, fonts: Asset[], stage3d?: EmittedStage3d): StagePart {
  const { format } = input;
  const { width, height } = FORMAT_SIZE[format];
  const fps = input.film.fps;
  // The scene holds its own last frame.
  const sceneLast = Math.min(storyLast, scene.durationFrames - 1);
  const svgIds: Record<string, string[]> = {};
  const assets: Asset[] = [];
  const files: PackageFile[] = [];
  for (const a of [scene.background, ...scene.props].filter(Boolean) as EnvironmentAsset[]) {
    if (a.raster) {
      svgIds[a.assetId] = rasterElementIds(a);
      const path = picturePackagePath(a.raster.sha256);
      assets.push({ kind: "image", id: imageAssetId(a.assetId), path, sha256: a.raster.sha256, width: a.raster.width, height: a.raster.height });
      // The approved file itself, byte for byte: the renderer checks it against the pinned sha256. A picture two props share is staged once.
      if (!files.some((f) => f.path === path)) files.push({ path, from: input.resolvePath(a.raster.src) });
      continue;
    }
    const written = a.svgSource ? input.svgSources[a.svgSource] : undefined;
    if (written === undefined) throw new NativeUnsupportedError([`asset ${a.assetId} has no SVG source`]);
    // A drawing saved with a part name used twice is still shown: the renderer is given each name once.
    const source = dropRepeatedSvgIds(written);
    svgIds[a.assetId] = collectSvgElementIds(parseSvgDocument(source));
    assets.push({ kind: "svg", id: `svg-${a.assetId}`, path: `visuals/${a.assetId}.svg`, elementIds: svgIds[a.assetId] });
    files.push({ path: `visuals/${a.assetId}.svg`, text: source });
  }
  // Validates each timeline exactly as the compiler does (unknown targets, overlaps), without compiling frames.
  for (const a of [scene.background, ...scene.props].filter(Boolean) as EnvironmentAsset[]) {
    const errors = a.animation ? validateSvgTimeline(a.animation, { durationFrames: scene.durationFrames, availableElementIds: svgIds[a.assetId] }) : [];
    if (errors.length) throw new Error(`asset ${a.assetId}: ${errors.map((e) => `[${e.clipId}] ${e.message}`).join("; ")}`);
  }

  const cam = compileCameraTrack(scene.camera, scene.durationFrames, scene.sceneSize, fps);
  const camAt = (f: number) => adjustStageCameraForFormat(cam[Math.min(frozen(f), sceneLast)], width, height, scene.sceneSize);
  const camera = {
    centerX: linearKeyframes((f) => camAt(f).center.x, 0, last),
    centerY: linearKeyframes((f) => camAt(f).center.y, 0, last),
    zoom: linearKeyframes((f) => camAt(f).zoom * frameScale(f), 0, last),
    rotation: linearKeyframes((f) => camAt(f).rotation, 0, last),
  };
  return {
    // A film with a picture is `/3`; else a film with a Three stage is `/2`; any other film stays `/1`, byte for byte what it was before `/2` existed.
    schema: hasPictures(scene) ? RENDER_IR_VERSION_3 : stage3d ? RENDER_IR_VERSION_2 : RENDER_IR_VERSION,
    sceneSize: { width: scene.sceneSize.w, height: scene.sceneSize.h },
    assets: [...assets, ...fonts, ...(stage3d ? [stage3d.mesh] : [])],
    camera,
    rotationAt: (f) => camAt(f).rotation,
    stage: stage3d ? threeStageNodes(scene, svgIds, sceneLast, stage3d) : stageNodes(scene, svgIds, sceneLast),
    files,
  };
}

/** The stage of a node-graph film (P2.2b): its canvas as one generated SVG asset under the flat camera, as `/5` (colour and dash offset tracks). */
export function nodeGraphStagePart(input: Parameters<typeof emitNodeGraphCanvas>[0] & { fonts: Asset[] }): StagePart {
  const canvas = emitNodeGraphCanvas(input);
  return {
    // A camera angle other than flat needs the projection `/10` adds.
    schema: canvas.projection ? RENDER_IR_VERSION_10 : RENDER_IR_VERSION_5,
    // The scene is the size of the format, so the camera's cover fit is 1 and its zoom is the canvas's pixels per unit.
    sceneSize: { width: input.width, height: input.height },
    assets: [{ kind: "svg", id: "svg-canvas", path: "visuals/canvas.svg", elementIds: canvas.elementIds }, ...input.fonts],
    camera: canvas.camera,
    rotationAt: () => 0,
    stage: [{
      kind: "svg", id: "canvas", asset: "svg-canvas", x: 0, y: 0, scale: 1, rotation: 0, layer: 0,
      tracks: [{ property: "opacity", keyframes: canvas.opacity }],
      elementTracks: canvas.elementTracks,
      colorTracks: canvas.colorTracks,
      ...(canvas.projection ? { projection: canvas.projection } : {}),
    }],
    files: [{ path: "visuals/canvas.svg", text: canvas.svg }],
  };
}
