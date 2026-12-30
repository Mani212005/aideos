/**
 * File Description: A small stage of individually moving props, shared by design and film proofs.
 * Inputs and outputs: A stored scene and a treatment -> positioned props and the matching design input.
 * Used by: backend/proof/pictures.ts.
 */
import type { Film } from "../../src/dl/schema";
import { DOT_RESOURCE_HASH } from "../../src/dl/scene/rigs/registry";
import { SVG_EASINGS } from "../../src/dl/scene/animationProperties";
import { STAGE_OBJECT_MOTION_PROPERTIES, STAGE_OBJECT_SHAPES } from "../../src/dl/scene/schema";
import type { StageObject } from "../../src/dl/scene/types";
import type { SpecStage3d } from "../designSpec/spec";

export function stage(film: Film, look: SpecStage3d["look"]) {
  const scene = film.scene!;
  scene.renderer = "three";
  scene.props = [];
  scene.treatment = look === "dots" ? "dots-v1" : "cel-v1";
  scene.treatmentResourceHash = look === "dots" ? DOT_RESOURCE_HASH : undefined;
  scene.lit = look === "lit" ? { backdropDepth: 160, softness: 14, shadowStrength: 0.45, exposure: 1 } : undefined;
  scene.stageObjects = STAGE_OBJECT_SHAPES.map((shape, index): StageObject => ({
    id: shape, shape, color: "#4A78B8",
    size: shape === "torus" ? [200, 45, 45] : [200, 200, 200],
    position: { x: 360 + index * 300, y: 960, z: 0 },
    rotation: { x: 20, y: 30, z: 0 },
    motion: [{ property: "rotateZ", from: 0, to: 70, startFrame: 0, durationFrames: 80, easing: "linear" }],
  }));
}

export function designStage(objects: StageObject[], look: SpecStage3d["look"]): SpecStage3d {
  return {
    look,
    objects: objects.map(({ id, shape, size, position, rotation, motion, color }) => ({
      id, shape, color, size: shape === "box" ? size : shape === "sphere" ? size[0] : [size[0], size[1]],
      position: [position.x, position.y, position.z], rotation: [rotation.x, rotation.y, rotation.z],
      motion: motion?.map(({ startFrame, durationFrames, ...clip }) => ({
        ...clip, start: startFrame, end: startFrame + durationFrames,
      })),
    })),
  };
}

type Edit = (object: StageObject, on: boolean) => void;
const geometry: Record<string, Edit> = {
  size: (o, on) => { if (on) o.size = [150, 90, 100]; },
  color: (o, on) => { if (on) o.color = "#CC3344"; },
};
for (const shape of STAGE_OBJECT_SHAPES) {
  geometry[`shape="${shape}"`] = (o, on) => {
    o.shape = on ? shape : shape === "box" ? "sphere" : "box";
    o.size = shape === "torus" ? [112, 24, 24] : [112, 112, 112];
  };
}
for (const axis of ["x", "y", "z"] as const) {
  geometry["position." + axis] = (o, on) => { if (on) o.position[axis] += axis === "z" ? 150 : 50; };
  geometry["rotation." + axis] = (o, on) => { if (on) o.rotation[axis] += 42; };
}
const animation: Record<string, Edit> = {
  from: (o, on) => { if (on) o.motion![0].from = 0; },
  to: (o, on) => { if (on) o.motion![0].to = -40; },
  startFrame: (o, on) => { if (on) o.motion![0].startFrame = 25; },
  durationFrames: (o, on) => { if (on) o.motion![0].durationFrames = 34; },
};
for (const property of STAGE_OBJECT_MOTION_PROPERTIES) {
  animation[`property="${property}"`] = (o, on) => {
    const clip = o.motion![0];
    clip.property = property;
    clip.from = property === "scale" ? 1 : 0;
    clip.to = property === "scale" ? 1.9 : property === "translateZ" ? 350 : 120;
    if (!on) delete o.motion;
  };
}
for (const easing of SVG_EASINGS) {
  animation[`easing="${easing}"`] = (o, on) => {
    o.motion![0].easing = on ? easing : easing === "linear" ? "hold" : "linear";
  };
}

export const grids = [geometry, animation].map((edits, index) => {
  const cells = Object.entries(edits).map(([field, edit], i) => ({
    field, edit, id: "cell-" + i, x: 40 + 80 * (i % 4), y: 24 + 44 * Math.floor(i / 4),
  }));
  return {
    cells,
    motion: index === 1,
    change(film: Film, on: boolean) {
      stage(film, "cel");
      film.scene!.stageObjects = cells.map(({ id, x, y, edit }) => {
        const object: StageObject = {
          id, shape: "box", size: [110, 80, 90], color: "#4A78B8",
          position: { x: x * 6, y: 960 + (y - 90) * 6, z: 0 },
          rotation: { x: 20, y: 30, z: 0 },
          motion: [{ property: "translateX", from: -60, to: 70, startFrame: 0, durationFrames: 80, easing: "linear" }],
        };
        if (!index) delete object.motion;
        edit(object, on);
        return object;
      });
      const depth = cells.find(c => c.field === "position.z" || c.field.includes("translateZ"))!;
      film.scene!.stageObjects.push({
        id: "screen", shape: "box", color: "#BB3322", size: [95, 100, 5],
        position: { x: depth.x * 6, y: 960 + (depth.y - 90) * 6, z: 85 },
        rotation: { x: 0, y: 0, z: 0 },
      });
    },
  };
});
