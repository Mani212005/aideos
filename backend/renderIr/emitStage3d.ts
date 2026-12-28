/**
 * File Description: Emits a 3D stage (`aideos.render/2` `stage3d` node plus its binary mesh file) from Three.js prop objects, reading back Three's own local transforms, materials (toon, basic, ink outline, polygonOffset), cel lights, and optional dots-v1 treatment (paper materials, ink swap, Poisson dot samples, prop edge lines, treatment spans) and opt-in `/13` lit look (soft cast shadows and ACES filmic tone mapping). Characters and face paint were removed; a scene carrying removed character fields is refused clearly.
 * Inputs and outputs: Three.js stage objects (`StageObjectEntry[]`) and stage options -> the `stage3d` node, mesh asset declaration and binary mesh bytes; or `stage3dCarryReasons` for a scene.
 * Used by: backend/renderIr/emit.ts, backend/renderIr/emitStageArt.ts (the Three stage type), backend/renderIr/emitSupport.ts (the carry reasons), backend/renderIr/stage3d.test.ts, backend/renderIr/dots.test.ts.
 */

import {
  AmbientLight,
  BackSide,
  DirectionalLight,
  DoubleSide,
  FrontSide,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshToonMaterial,
  Points,
  ShaderMaterial,
  type BufferGeometry,
  type Color,
  type Material,
  type Object3D,
  type Side,
} from "three";
import { addCelLights } from "../../src/dl/scene/stageMaterials";
import { buildDots, type DotsArt } from "../../src/dl/scene/materials/dots";
import { CEL_TREATMENT } from "../../src/dl/scene/rigs/registry";
import { STAGE_CAMERA_DEPTH, STAGE_CAMERA_FAR, STAGE_CAMERA_NEAR } from "../../src/dl/scene/projection";
import type { Scene } from "../../src/dl/scene/types";
import { encodeMesh, type MeshPartData } from "./mesh";
import { ID_PATTERN, type MeshAsset, type Stage3dNode, type StageMaterial } from "./schema";

/** One drawable's dots-v1 look as the schema holds it. */
type DotsLook = NonNullable<Stage3dNode["drawables"][number]["dots"]>;
/** The stage treatments by name. */
type Treatment = Stage3dNode["treatment"];

/** Where the emitter writes the stage's mesh file inside the render package. */
export const STAGE_MESH_PATH = "meshes/stage.mesh";
/** The mesh asset's id. */
export const STAGE_MESH_ID = "stage-mesh";

/** What the emitter produces for one Three stage. */
export interface EmittedStage3d {
  node: Stage3dNode;
  mesh: MeshAsset;
  meshBytes: Uint8Array;
}

/** One 3D object placed on the stage for emission into `stage3d`. */
export interface StageObjectEntry {
  id: string;
  root: Group;
  treatment?: Treatment;
  /** When true and dots-v1 is active, emits 1 px edge lines for meshes under this root. */
  propEdges?: boolean;
  /** Optional per-frame pose callback applied before sampling local transforms at frame `f`. */
  poseAt?: (frame: number) => void;
}

/** Options controlling stage-level treatment, spans and opt-in lit look for `emitStage3dObjects`. */
export interface EmitStage3dOptions {
  id?: string;
  treatment?: Treatment;
  spans?: Array<{ startFrame: number; endFrame: number; treatment: Treatment }>;
  lit?: Scene["lit"];
}

/** Lists every treatment the scene uses anywhere: the scene default and its spans. */
export function stageTreatments(scene: Scene): string[] {
  return [...new Set([scene.treatment ?? "cel-v1", ...(scene.treatments ?? []).map((s) => s.treatment)])];
}

/** Reasons the IR cannot carry this Three stage; empty means it can be emitted. */
export function stage3dCarryReasons(scene: Scene): string[] {
  const reasons: string[] = [];
  if (scene.cast?.length || scene.performances?.length) {
    reasons.push("characters were removed from aideos; character cast and receive performances are no longer supported");
  }
  if (scene.lit && stageTreatments(scene).includes("dots-v1")) {
    reasons.push("the lit look draws only cel-v1 stages; this stage uses dots-v1");
  }
  if (!reasons.length) {
    reasons.push("a Three stage with no 3D prop objects has nothing to draw");
  }
  return reasons;
}

const ID = new RegExp(ID_PATTERN);

// Returns an IR id, refusing a name that the id pattern does not allow.
function irId(prefix: string, name: string): string {
  const out = `${prefix}.${name}`;
  if (!ID.test(out) || name === "") throw new Error(`stage object ${JSON.stringify(out)} has no usable IR id`);
  return out;
}

// Names three's face sidedness in IR words.
function sideName(s: Side): "front" | "back" | "double" {
  if (s === FrontSide) return "front";
  if (s === BackSide) return "back";
  if (s === DoubleSide) return "double";
  throw new Error(`unknown material side ${String(s)}`);
}

// Reads a material colour as three holds it (linear floats).
function rgb(c: Color): [number, number, number] {
  return [c.r, c.g, c.b];
}

// Maps one three material onto the IR's closed material kinds, refusing anything the stage does not use.
function stageMaterial(material: Material): StageMaterial {
  const offset = material.polygonOffset ? { polygonOffset: { factor: material.polygonOffsetFactor, units: material.polygonOffsetUnits } } : {};
  if (material instanceof ShaderMaterial) {
    const width = material.uniforms.w?.value as number | undefined;
    const colour = material.uniforms.c?.value as Color | undefined;
    if (typeof width !== "number" || !colour) throw new Error("a shader material other than the ink outline is on the stage");
    return { kind: "ink", color: rgb(colour), width, side: sideName(material.side), ...offset };
  }
  if (material instanceof MeshToonMaterial) return { kind: "toon", color: rgb(material.color), side: sideName(material.side), ...offset };
  if (material instanceof MeshBasicMaterial) {
    if (material.map) throw new Error("characters were removed from aideos; textured face materials are no longer supported");
    return { kind: "basic", color: rgb(material.color), side: sideName(material.side), ...offset };
  }
  throw new Error(`material ${material.type} is not drawn by the cel stage`);
}

// Reads the creation counter three gives every material (its runtime `id`, absent from the type declarations).
function materialId(mesh: Mesh): number {
  const id = (mesh.material as unknown as { id?: unknown }).id;
  if (typeof id !== "number") throw new Error(`mesh ${mesh.name}: its material has no creation id`);
  return id;
}

// Compares two transform samples exactly (bit for bit, so 0 and -0 differ as three's arithmetic would see them).
function same(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
}

/** Emits a `stage3d` node and its binary mesh file from Three.js prop objects, sampling frames 0 to `sampleFrames - 1`. */
export function emitStage3dObjects(entries: readonly StageObjectEntry[], sampleFrames: number, options: EmitStage3dOptions = {}): EmittedStage3d {
  if (!entries.length) throw new Error("a Three stage with no 3D prop objects has nothing to draw");
  if (!Number.isInteger(sampleFrames) || sampleFrames < 1) throw new Error(`sampleFrames ${sampleFrames} is not a positive whole number`);
  if (CEL_TREATMENT.colorSpace !== "srgb" || CEL_TREATMENT.toneMapping !== "none") throw new Error("the cel treatment's output is not the one the IR describes");
  const sceneTreatment: Treatment = options.treatment ?? "cel-v1";
  const allTreatments = new Set<Treatment>([
    sceneTreatment,
    ...(options.spans ?? []).map((s) => s.treatment),
    ...entries.map((e) => e.treatment ?? sceneTreatment),
  ]);
  const usesDots = allTreatments.has("dots-v1");
  if (options.lit && usesDots) throw new Error("the lit look draws only cel-v1 stages; this stage uses dots-v1");

  const objects: Array<{ object: Object3D; id: string; group: string }> = [];
  const seen = new Set<string>();
  const dotsByEntry = new Map<StageObjectEntry, DotsArt>();
  try {
    for (const entry of entries) {
      entry.root.traverse((o) => {
        const objectId = irId(`${entry.id}.${o instanceof Mesh ? "mesh" : "group"}`, o.name);
        if (seen.has(objectId)) throw new Error(`stage object id ${objectId} is used twice`);
        seen.add(objectId);
        objects.push({ object: o, id: objectId, group: entry.id });
      });
      const entryUsesDots = usesDots && (entry.treatment === "dots-v1" || sceneTreatment === "dots-v1" || (options.spans ?? []).some((s) => s.treatment === "dots-v1"));
      if (entryUsesDots) dotsByEntry.set(entry, buildDots(entry.root, entry.propEdges === true));
    }

    const parentOf = new Map(objects.map(({ object }) => [object, objects.find((o) => o.object === object.parent)?.id]));
    const samples = objects.map(() => ({ position: [] as number[][], quaternion: [] as number[][], scale: [] as number[] }));

    for (let f = 0; f < sampleFrames; f++) {
      for (const entry of entries) entry.poseAt?.(f);
      objects.forEach(({ object, id: objectId }, i) => {
        if (!object.visible) throw new Error(`stage object ${objectId} is hidden at frame ${f}; the IR draws every object`);
        const s = object.scale;
        if (!(s.x === s.y && s.y === s.z)) throw new Error(`stage object ${objectId} has a non-uniform scale`);
        samples[i].position.push(object.position.toArray());
        samples[i].quaternion.push(object.quaternion.toArray());
        samples[i].scale.push(s.x);
      });
    }

    const nodes: Stage3dNode["nodes"] = [];
    const channels: Stage3dNode["channels"] = [];
    objects.forEach(({ object, id: objectId }, i) => {
      const { position, quaternion, scale } = samples[i];
      const parent = parentOf.get(object);
      nodes.push({ id: objectId, ...(parent ? { parent } : {}), position: position[0] as [number, number, number], quaternion: quaternion[0] as [number, number, number, number], scale: scale[0] });
      const channel: Stage3dNode["channels"][number] = { node: objectId };
      if (position.some((p) => !same(p, position[0]))) channel.position = position.flat();
      if (quaternion.some((q) => !same(q, quaternion[0]))) channel.quaternion = quaternion.flat();
      if (scale.some((v) => !Object.is(v, scale[0]))) channel.scale = scale;
      if (channel.position || channel.quaternion || channel.scale) channels.push(channel);
    });

    const ids = new Map(objects.map(({ object, id: objectId }) => [object, objectId]));
    const meshes = objects.map(({ object }) => object).filter((o): o is Mesh => o instanceof Mesh);
    const order = [...meshes].sort((a, b) => materialId(a) - materialId(b));
    const partOf = new Map<BufferGeometry, string>();
    const parts: MeshPartData[] = [];
    const drawables: Stage3dNode["drawables"] = order.map((mesh) => {
      if (Array.isArray(mesh.material)) throw new Error(`mesh ${mesh.name} has several materials`);
      let part = partOf.get(mesh.geometry);
      if (part === undefined) {
        part = ids.get(mesh)!;
        partOf.set(mesh.geometry, part);
        parts.push(meshPart(part, mesh.geometry));
      }
      return { id: ids.get(mesh)!, node: ids.get(mesh)!, part, material: stageMaterial(mesh.material) };
    });

    const groups: NonNullable<Stage3dNode["groups"]> = [];
    if (dotsByEntry.size > 0) {
      const celOrder = new Map(order.map((m) => [m, materialId(m)]));
      const groupOf = new Map(objects.map(({ object, group }) => [object, group]));
      const dotted = new Set<string>();
      for (const [entry, dots] of dotsByEntry) {
        dots.setEnabled(true, 1080);
        groups.push({ id: entry.id, treatment: entry.treatment ?? sceneTreatment });
        dotted.add(entry.id);
      }
      const samplePart = new Map<BufferGeometry, string>();
      const edgePart = new Map<BufferGeometry, string>();
      order.forEach((mesh, i) => {
        const group = groupOf.get(mesh)!;
        const d = drawables[i];
        d.order = celOrder.get(mesh)!;
        if (!dotted.has(group)) return;
        d.group = group;
        d.dots = readDotsLook(mesh, d.id, parts, samplePart, edgePart);
      });
      const keys = drawables.flatMap((d) => [d.order!, d.dots?.order, d.dots?.edges?.order].filter((k): k is number => k !== undefined));
      const rank = new Map([...new Set(keys)].sort((a, b) => a - b).map((k, i) => [k, i]));
      for (const d of drawables) {
        d.order = rank.get(d.order!)!;
        if (d.dots) {
          d.dots.order = rank.get(d.dots.order)!;
          if (d.dots.edges) d.dots.edges.order = rank.get(d.dots.edges.order)!;
        }
      }
    }

    const lights = new Group();
    addCelLights(lights);
    const sun = lights.children.find((c): c is DirectionalLight => c instanceof DirectionalLight);
    const fill = lights.children.find((c): c is AmbientLight => c instanceof AmbientLight);
    if (!sun || !fill || lights.children.length !== 2) throw new Error("the cel lights are not one directional and one ambient light");

    const meshBytes = encodeMesh(parts);
    const mesh: MeshAsset = {
      kind: "mesh",
      id: STAGE_MESH_ID,
      path: STAGE_MESH_PATH,
      parts: parts.map((p) => ({ id: p.id, ...(p.kind && p.kind !== "triangles" ? { kind: p.kind } : {}), vertices: p.positions.length / 3, indices: p.indices.length, uv: p.uvs !== undefined })),
    };
    const node: Stage3dNode = {
      kind: "stage3d",
      id: options.id ?? "stage3d",
      mesh: STAGE_MESH_ID,
      treatment: sceneTreatment,
      ...(dotsByEntry.size > 0 ? { groups, ...(options.spans?.length ? { spans: options.spans.map((t) => ({ startFrame: t.startFrame, endFrame: t.endFrame, treatment: t.treatment })) } : {}) } : {}),
      projection: { cameraZ: STAGE_CAMERA_DEPTH, near: STAGE_CAMERA_NEAR, far: STAGE_CAMERA_FAR },
      lighting: {
        directional: { position: sun.position.toArray(), target: sun.target.position.toArray(), color: rgb(sun.color), intensity: sun.intensity },
        ambient: { color: rgb(fill.color), intensity: fill.intensity },
      },
      ramp: [...CEL_TREATMENT.ramp],
      output: { dpr: CEL_TREATMENT.dpr, antialias: CEL_TREATMENT.antialias, colorSpace: "srgb", toneMapping: "none", exposure: CEL_TREATMENT.exposure },
      sampleFrames,
      nodes,
      channels,
      drawables,
      ...(options.lit ? {
        lit: {
          shadow: { catcherZ: -options.lit.backdropDepth, softness: options.lit.softness, strength: options.lit.shadowStrength },
          toneMapping: "aces-filmic" as const,
          exposure: options.lit.exposure ?? 1,
        },
      } : {}),
    };
    return { node, mesh, meshBytes };
  } finally {
    for (const dots of dotsByEntry.values()) dots.dispose();
  }
}

/** Emits a validated Three-stage scene; character stages are refused clearly because characters were removed. */
export function emitStage3d(scene: Scene, _sampleFrames: number, _id = "stage3d"): EmittedStage3d {
  void _sampleFrames;
  void _id;
  throw new Error(stage3dCarryReasons(scene).join("; "));
}

// Reads one mesh's dots-v1 look from three's own objects (the dots art is switched on): its paper or ink material, its sort key, its sample field and its edge lines.
function readDotsLook(mesh: Mesh, drawableId: string, parts: MeshPartData[], samplePart: Map<BufferGeometry, string>, edgePart: Map<BufferGeometry, string>): DotsLook {
  const material = mesh.material;
  if (Array.isArray(material)) throw new Error(`mesh ${mesh.name} has several materials`);
  if (material instanceof ShaderMaterial) {
    const width = material.uniforms.w?.value as number | undefined;
    const colour = material.uniforms.c?.value as Color | undefined;
    if (typeof width !== "number" || !colour) throw new Error(`mesh ${mesh.name}: a shader material other than the ink outline is on the stage`);
    return { material: { kind: "ink", color: rgb(colour), width, side: sideName(material.side) }, order: materialId(mesh) };
  }
  if (!(material instanceof MeshBasicMaterial)) throw new Error(`mesh ${mesh.name}: the dots paper is not a basic material (${material.type})`);
  if (material.map) throw new Error(`mesh ${mesh.name}: characters were removed from aideos; textured face dots paper is no longer supported`);
  const side = sideName(material.side);
  const look: DotsLook = { material: { kind: "basic", color: rgb(material.color), side }, order: materialId(mesh) };
  const points = mesh.children.find((c): c is Points => c instanceof Points);
  if (!points || !(points.material instanceof ShaderMaterial)) throw new Error(`mesh ${mesh.name}: the dots art added no point field`);
  const u = points.material.uniforms;
  if (typeof u.tone?.value !== "number" || typeof u.lightFill?.value !== "number" || typeof u.doubleSided?.value !== "number") {
    throw new Error(`mesh ${mesh.name}: the dots shader uniforms are not the ones the IR carries`);
  }
  if ((u.doubleSided.value > 0.5) !== (side === "double")) throw new Error(`mesh ${mesh.name}: the dots shader's double sided flag disagrees with the paper's side`);
  const sampled = points.geometry.getAttribute("position");
  if (u.lightFill.value === 0 && sampled.count > 0) {
    let part = samplePart.get(mesh.geometry);
    if (part === undefined) {
      part = `${drawableId}.dots`;
      samplePart.set(mesh.geometry, part);
      parts.push(pointsPart(part, points.geometry));
    }
    look.samples = { part, tone: u.tone.value };
  }
  const lines = mesh.children.find((c): c is LineSegments => c instanceof LineSegments);
  if (lines && lines.material instanceof LineBasicMaterial && lines.geometry.getAttribute("position").count > 0) {
    let part = edgePart.get(mesh.geometry);
    if (part === undefined) {
      part = `${drawableId}.edges`;
      edgePart.set(mesh.geometry, part);
      parts.push(linesPart(part, lines.geometry));
    }
    look.edges = { part, color: rgb(lines.material.color), order: (lines.material as unknown as { id: number }).id };
  }
  return look;
}

// Copies a dot sample field (positions, normals, ranks) as a points part.
function pointsPart(id: string, geometry: BufferGeometry): MeshPartData {
  const position = geometry.getAttribute("position"), normal = geometry.getAttribute("normal"), rank = geometry.getAttribute("rank");
  for (const [name, attr, size] of [["position", position, 3], ["normal", normal, 3], ["rank", rank, 1]] as const) {
    if (!attr || attr.itemSize !== size || !(attr.array instanceof Float32Array) || attr.array.length !== attr.count * size || ("isInterleavedBufferAttribute" in attr)) throw new Error(`points ${id}: ${name} is not a plain f32 attribute`);
  }
  if (normal.count !== position.count || rank.count !== position.count) throw new Error(`points ${id}: attribute counts differ`);
  return { id, kind: "points", positions: Float32Array.from(position.array as Float32Array), normals: Float32Array.from(normal.array as Float32Array), ranks: Float32Array.from(rank.array as Float32Array), indices: new Uint32Array(0) };
}

// Copies edge line segments (pairs of end points) as a lines part.
function linesPart(id: string, geometry: BufferGeometry): MeshPartData {
  const position = geometry.getAttribute("position");
  if (!position || position.itemSize !== 3 || !(position.array instanceof Float32Array) || position.array.length !== position.count * 3 || ("isInterleavedBufferAttribute" in position) || position.count % 2 !== 0 || geometry.getIndex()) throw new Error(`lines ${id}: the edge geometry is not plain, non-indexed f32 segments`);
  return { id, kind: "lines", positions: Float32Array.from(position.array as Float32Array), normals: new Float32Array(0), indices: new Uint32Array(0) };
}

// Copies one geometry's attributes as the mesh file stores them; unindexed geometry gets sequential indices (the same triangles).
function meshPart(id: string, geometry: BufferGeometry): MeshPartData {
  const position = geometry.getAttribute("position"), normal = geometry.getAttribute("normal"), uv = geometry.getAttribute("uv");
  for (const [name, attr, size] of [["position", position, 3], ["normal", normal, 3], ["uv", uv, 2]] as const) {
    if (name === "uv" && !attr) continue;
    if (!attr || attr.itemSize !== size || !(attr.array instanceof Float32Array) || attr.array.length !== attr.count * size || ("isInterleavedBufferAttribute" in attr)) throw new Error(`part ${id}: ${name} is not a plain f32 attribute`);
  }
  if (normal.count !== position.count || (uv && uv.count !== position.count)) throw new Error(`part ${id}: attribute counts differ`);
  if (geometry.morphAttributes.position || geometry.groups.length > 1) throw new Error(`part ${id}: morphs and geometry groups are not drawn by the cel stage`);
  const index = geometry.getIndex();
  const indices = index ? Uint32Array.from(index.array as ArrayLike<number>) : Uint32Array.from({ length: position.count }, (_, i) => i);
  return {
    id,
    positions: Float32Array.from(position.array as Float32Array),
    normals: Float32Array.from(normal.array as Float32Array),
    ...(uv ? { uvs: Float32Array.from(uv.array as Float32Array) } : {}),
    indices,
  };
}
