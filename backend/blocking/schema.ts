/**
 * File Description: The aideos.blocking/1 scene schema: set blocks, proxy mannequins, light direction and per-shot camera keyframes, checked deterministically (strict keys, ranges, unique ids, keyframe order, a frame budget), plus the canonical form and content hash that name a render. Pure: no Node imports and no I/O.
 * Inputs and outputs: raw JSON written by an agent -> a typed scene with every default filled in, or a list of path-and-message issues; a scene -> its canonical JSON text, sha256 and per-shot frame plan.
 * Used by: backend/blocking/camera.ts, backend/blocking/render.ts, backend/blocking/commands.ts, backend/mcp/blockingTools.ts.
 */

import { z } from "zod";

/** The schema id every blocking scene declares. */
export const BLOCKING_SCHEMA_ID = "aideos.blocking/1";

/** Limits that keep a scene reviewable and a render small. */
export const BLOCKING_LIMITS = {
  /** Largest frame edge in pixels. */
  maxEdge: 1920,
  /** Smallest frame edge in pixels. */
  minEdge: 64,
  /** Most shots in one scene. */
  maxShots: 24,
  /** Most set blocks in one scene. */
  maxBlocks: 300,
  /** Most mannequins in one scene. */
  maxMannequins: 40,
  /** Most camera keyframes in one shot. */
  maxKeyframes: 32,
  /** Most frames (sequence plus references) one render may draw. */
  maxFrames: 720,
  /** Largest absolute world coordinate in metres. */
  maxCoordinate: 500,
} as const;

/** The camera easings a keyframe may name; ease-out-expo is the film's one curve. */
export const CAMERA_EASINGS = ["ease-out-expo", "linear"] as const;

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "a colour is written #rrggbb");
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "an id is lowercase letters, digits and dashes (at most 40)");
const coordinate = z.number().min(-BLOCKING_LIMITS.maxCoordinate).max(BLOCKING_LIMITS.maxCoordinate);
const vec3 = z.tuple([coordinate, coordinate, coordinate]);
const positive = (max: number) => z.number().positive().max(max);

const blockSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    id: slug,
    kind: z.literal("box"),
    /** Centre of the box in metres. */
    position: vec3,
    /** Full width (x), height (y) and depth (z) in metres. */
    size: z.tuple([positive(200), positive(200), positive(200)]),
    rotationYDeg: z.number().min(-360).max(360).default(0),
    color: hexColor,
    castShadow: z.boolean().default(true),
  }),
  z.strictObject({
    id: slug,
    kind: z.literal("cylinder"),
    /** Centre of the cylinder in metres. */
    position: vec3,
    radius: positive(100),
    height: positive(200),
    color: hexColor,
    castShadow: z.boolean().default(true),
  }),
]);

const mannequinSchema = z.strictObject({
  id: slug,
  /** Who this colour stands for, echoed in the manifest so a prompt can name the figure. */
  label: z.string().min(1).max(80).optional(),
  /** The point on the ground under the figure, in metres. */
  position: vec3,
  /** Which way the figure faces: 0 faces +z, 90 faces +x. */
  facingDeg: z.number().min(-360).max(360).default(0),
  /** Standing height in metres. */
  height: z.number().min(0.4).max(4).default(1.75),
  color: hexColor,
});

const keyframeSchema = z.strictObject({
  /** Seconds from the start of the shot. */
  t: z.number().min(0),
  position: vec3,
  lookAt: vec3,
  /** The curve of the move that leaves this keyframe for the next one. */
  easing: z.enum(CAMERA_EASINGS).default("ease-out-expo"),
});

const shotSchema = z.strictObject({
  id: slug,
  durationSec: z.number().min(0.1).max(60),
  /** The moment the start/reference frame is drawn at. */
  referenceSec: z.number().min(0).default(0),
  camera: z.strictObject({
    /** Vertical field of view in degrees. */
    fov: z.number().min(10).max(120).default(50),
    keyframes: z.array(keyframeSchema).min(1).max(BLOCKING_LIMITS.maxKeyframes),
  }),
});

const sceneSchema = z.strictObject({
  schema: z.literal(BLOCKING_SCHEMA_ID),
  name: slug,
  size: z.strictObject({
    width: z.number().int().min(BLOCKING_LIMITS.minEdge).max(BLOCKING_LIMITS.maxEdge),
    height: z.number().int().min(BLOCKING_LIMITS.minEdge).max(BLOCKING_LIMITS.maxEdge),
  }).default({ width: 360, height: 640 }),
  fps: z.number().int().min(1).max(60).default(24),
  background: hexColor.default("#8a7f90"),
  fog: z.strictObject({ color: hexColor, near: z.number().min(0).max(1000), far: z.number().positive().max(2000) }).optional(),
  ground: z.strictObject({ color: hexColor, size: positive(1000) }).default({ color: "#b8a79a", size: 40 }),
  light: z.strictObject({
    /** Where the light comes from, as a vector from the set toward the light: [-8, 12, 4] is a sun high up on the left. */
    direction: vec3,
    color: hexColor.default("#ffe2b0"),
    intensity: z.number().min(0).max(10).default(2.4),
    /** The soft sky and ground fill that keeps shadows from going black. */
    ambient: z.strictObject({ sky: hexColor, ground: hexColor, intensity: z.number().min(0).max(5) }).default({ sky: "#9fb4ff", ground: "#8a4030", intensity: 0.7 }),
  }),
  blocks: z.array(blockSchema).max(BLOCKING_LIMITS.maxBlocks).default([]),
  mannequins: z.array(mannequinSchema).max(BLOCKING_LIMITS.maxMannequins).default([]),
  shots: z.array(shotSchema).min(1).max(BLOCKING_LIMITS.maxShots),
});

export type BlockingScene = z.infer<typeof sceneSchema>;
export type BlockingShot = BlockingScene["shots"][number];
export type CameraKeyframe = BlockingShot["camera"]["keyframes"][number];
export type Vec3 = [number, number, number];

/** One problem found in a scene: where, and what is wrong. */
export interface BlockingIssue {
  path: string;
  message: string;
}

/** The outcome of checking a raw scene: the typed scene, or every issue found. */
export type BlockingParse = { ok: true; scene: BlockingScene; issues: [] } | { ok: false; scene?: undefined; issues: BlockingIssue[] };

/** Frames one shot draws: its duration at the scene's frame rate, at least one. */
export function shotFrameCount(shot: BlockingShot, fps: number): number {
  return Math.max(1, Math.round(shot.durationSec * fps));
}

/** Formats a zod path as a dotted path (a number is an array index). */
function formatPath(path: ReadonlyArray<PropertyKey>): string {
  return path.map(String).join(".") || "(scene)";
}

/** Finds the cross-field problems the field schemas cannot see: duplicate ids, keyframe order, degenerate cameras and the frame budget. */
function semanticIssues(scene: BlockingScene): BlockingIssue[] {
  const issues: BlockingIssue[] = [];
  const seen = (kind: string, ids: string[], base: string): void => {
    const first = new Map<string, number>();
    ids.forEach((id, index) => {
      if (first.has(id)) issues.push({ path: `${base}.${index}.id`, message: `duplicate ${kind} id "${id}" (also at index ${first.get(id)})` });
      else first.set(id, index);
    });
  };
  seen("block", scene.blocks.map((b) => b.id), "blocks");
  seen("mannequin", scene.mannequins.map((m) => m.id), "mannequins");
  seen("shot", scene.shots.map((s) => s.id), "shots");

  scene.shots.forEach((shot, s) => {
    const base = `shots.${s}`;
    const keys = shot.camera.keyframes;
    if (keys[0].t !== 0) issues.push({ path: `${base}.camera.keyframes.0.t`, message: "the first keyframe must be at t 0" });
    keys.forEach((key, k) => {
      if (k > 0 && key.t <= keys[k - 1].t) issues.push({ path: `${base}.camera.keyframes.${k}.t`, message: `keyframe times must strictly increase (${key.t} follows ${keys[k - 1].t})` });
      if (key.t > shot.durationSec) issues.push({ path: `${base}.camera.keyframes.${k}.t`, message: `keyframe at ${key.t}s is past the shot's ${shot.durationSec}s` });
      const [px, py, pz] = key.position;
      const [lx, ly, lz] = key.lookAt;
      const dx = lx - px, dy = ly - py, dz = lz - pz;
      if (Math.hypot(dx, dy, dz) < 0.05) issues.push({ path: `${base}.camera.keyframes.${k}.lookAt`, message: "the camera looks at its own position" });
      // A view straight up or down is parallel to the camera's up axis and has no defined roll.
      else if (Math.hypot(dx, dz) < 0.001 * Math.hypot(dx, dy, dz)) issues.push({ path: `${base}.camera.keyframes.${k}.lookAt`, message: "the camera looks straight up or down; offset lookAt sideways by a little" });
    });
    if (shot.referenceSec > shot.durationSec) issues.push({ path: `${base}.referenceSec`, message: `reference moment ${shot.referenceSec}s is past the shot's ${shot.durationSec}s` });
  });

  const [lx, ly, lz] = scene.light.direction;
  if (Math.hypot(lx, ly, lz) < 1e-6) issues.push({ path: "light.direction", message: "the light direction is the zero vector" });
  else if (ly <= 0) issues.push({ path: "light.direction", message: "the light must come from above the ground (y above 0)" });

  const frames = scene.shots.reduce((sum, shot) => sum + shotFrameCount(shot, scene.fps) + 1, 0);
  if (frames > BLOCKING_LIMITS.maxFrames) issues.push({ path: "shots", message: `the scene draws ${frames} frames (sequence plus one reference per shot); the limit is ${BLOCKING_LIMITS.maxFrames}. Shorten shots or lower fps` });
  return issues;
}

/** Checks a raw scene: strict keys and ranges first, then the cross-field rules. Deterministic: the same input always gives the same answer. */
export function parseBlockingScene(raw: unknown): BlockingParse {
  const parsed = sceneSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ path: formatPath(issue.path), message: issue.message })) };
  const issues = semanticIssues(parsed.data);
  return issues.length ? { ok: false, issues } : { ok: true, scene: parsed.data, issues: [] };
}

/** One line per issue, ready for a terminal or a tool result. */
export function formatBlockingIssues(issues: BlockingIssue[]): string {
  return issues.map((issue) => `${issue.path}: ${issue.message}`).join("\n");
}

/** Serialises a value with object keys sorted at every depth, so equal scenes give equal text whatever order their keys were written in. */
export function canonicalJson(value: unknown): string {
  const sort = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(sort);
    if (node && typeof node === "object") {
      return Object.fromEntries(Object.entries(node as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, child]) => [key, sort(child)]));
    }
    return node;
  };
  return JSON.stringify(sort(value));
}
