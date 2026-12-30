/**
 * File Description: The structural contract of the Render IR, the versioned, data-only document between the TypeScript pipeline and the native renderer: `aideos.render/1` (SVG scene films), its strict superset `aideos.render/2` (adds the Three stage's `stage3d` node and the `mesh` asset) the strict superset `aideos.render/3` (adds a pinned picture), `aideos.render/4` (adds opt-in glyph tracks and a 2D shutter) its strict superset `aideos.render/5` (adds colour tracks and a stroke dash offset track on SVG elements, for the node-graph canvas of native Phase 2) its strict superset `aideos.render/6` (adds a native-only transition and seeded particle emitters) its strict superset `aideos.render/7` (adds the `underlay`, frame-space nodes drawn between the background and the stage, for the theme textures of native Phase 2) its strict superset `aideos.render/8` (svg nodes are allowed in the overlay, for the devices drawn in cards) its strict superset `aideos.render/9` (adds the pinned video asset and the video node drawn in frame space, and the text shadow, for footage), its strict superset `aideos.render/10` (adds the 3D projection of a stage svg node, for the node-graph camera angles), its strict superset `aideos.render/11` (image nodes are allowed in the overlay, drawn in frame space, for the editor's image overlay clips), its strict superset `aideos.render/12` (adds the optional clip box of a group, for footage heroes in an inset or anchored panel) and its strict superset `aideos.render/13` (adds the opt-in lit look of the Three stage: soft cast shadows of its directional light and a tone map). These zod schemas are the single source: `npm run render-ir:schema` turns them into the committed JSON Schemas the Rust loader embeds, so the two sides cannot describe different documents. Browser-safe (no Node imports).
 * Inputs and outputs: nothing at import time -> zod schemas and the TypeScript types inferred from them.
 * Used by: backend/renderIr/validate.ts, backend/renderIr/jsonSchema.ts, backend/renderIr/renderIr.test.ts.
 */

import { z } from "zod";
import { cutsSchema } from "../../src/dl/cameraCuts";
import { stageEffectsSchema, color, frame, keyframeSchema, glyphTrackSchema, filmEffectsSchema, MAX_FRAME } from "../../src/dl/filmEffects";
export { glyphTrackSchema, keyframeSchema, MAX_FRAME } from "../../src/dl/filmEffects";

/** The first version: SVG scene films (Phase 1). */
export const RENDER_IR_VERSION = "aideos.render/1";
/** The second version, a strict superset of `/1`: adds the `stage3d` stage node and the `mesh` asset (Phase 4). */
export const RENDER_IR_VERSION_2 = "aideos.render/2";
/** The third version, a strict superset of `/2`: adds the `image` stage node, a pinned picture placed on the stage (the illustrated stage, phase 1). */
export const RENDER_IR_VERSION_3 = "aideos.render/3";
/** The fifth version, a strict superset of `/4`: adds `colorTracks` (fill and stroke colours over time) and the `dashOffset` element track on svg nodes (native Phase 2, P2.2a). */
export const RENDER_IR_VERSION_5 = "aideos.render/5";
/** The fourth version adds opt-in 2D shutter sampling and shaped-glyph tracks. */
export const RENDER_IR_VERSION_4 = "aideos.render/4";
/** The sixth version, a strict superset of the fifth: adds the native-only transition and seeded particles. */
export const RENDER_IR_VERSION_EFFECTS = "aideos.render/6";
/** The seventh version, a strict superset of the sixth: adds the `underlay` (frame-space nodes under the stage; native Phase 2, P2.4a). */
const RENDER_IR_VERSION_7 = "aideos.render/7";
/** The eighth version, a strict superset of the seventh: the overlay may also hold svg nodes (devices drawn in a card; native Phase 2, P2.8). */
export const RENDER_IR_VERSION_8 = "aideos.render/8";
/** The ninth version, a strict superset of the eighth: footage (the video asset and node) and the text shadow (native Phase 2, P2.7). */
const RENDER_IR_VERSION_9 = "aideos.render/9";
/** The tenth version, a strict superset of `/9`: adds the optional 3D `projection` of a stage svg node (the node-graph camera angles, native Phase 2 P2.3). */
export const RENDER_IR_VERSION_10 = "aideos.render/10";
/** The eleventh version, a strict superset of `/10`: the overlay may also hold image nodes, drawn in frame space (the editor's image overlay clips, native Phase 2 P2.7b). */
export const RENDER_IR_VERSION_11 = "aideos.render/11";
/** The twelfth version, a strict superset of `/11`: adds the optional `clip` box of a group (a footage hero clipped to its inset or anchored panel, native Phase 2 P2.7c). */
const RENDER_IR_VERSION_12 = "aideos.render/12";
/** The thirteenth version, a strict superset of `/12`: adds the optional `lit` look of the Three stage (soft cast shadows of its directional light on the cast and on a backdrop plane, and a tone map), drawn only by the native Vulkan stage. */
export const RENDER_IR_VERSION_13 = "aideos.render/13";
/** Cut windows and stage transitions over titles. */
const RENDER_IR_VERSION_14 = "aideos.render/14";
/** Narrowed writer schema: drops unreachable options per path, requires explicit mesh part kind, and keeps /1 through /14 readable unchanged. */
export const RENDER_IR_VERSION_15 = "aideos.render/15";
/** Largest pixel dimension of a scene or a format. */
export const MAX_DIMENSION = 16_384;

/** Element and node ids: letters, digits, dot, underscore and hyphen, starting with a letter or digit. */
export const ID_PATTERN = "^[A-Za-z0-9][A-Za-z0-9._-]*$";
const count = z.number().int().min(1).max(MAX_FRAME);
const dimension = z.number().int().min(1).max(MAX_DIMENSION);
const unit = z.number().min(0).max(1);
const id = z.string().regex(new RegExp(ID_PATTERN));
const text = z.string().min(1);

/** Properties a node-level track may drive (scene units on the stage, render pixels in the overlay); `scaleX` and `scaleY` multiply `scale` on one axis. */
export const NODE_PROPERTIES = ["x", "y", "scale", "scaleX", "scaleY", "rotation", "opacity"] as const;
export const nodeTrackSchema = z.strictObject({
  property: z.enum(NODE_PROPERTIES),
  keyframes: z.array(keyframeSchema).min(1),
});

/** Properties a track may drive on one element inside an SVG asset (the scene engine's clip properties). */
export const ELEMENT_PROPERTIES = [
  "translateX", "translateY", "scale", "scaleX", "scaleY", "rotate", "opacity", "drawOn", "x1", "y1", "x2", "y2",
] as const;
export const elementTrackSchema = z.strictObject({
  /** Id of an element inside the SVG asset's own document. */
  target: text,
  property: z.enum(ELEMENT_PROPERTIES),
  /** Transform origin in the asset's coordinate space; only for scale and rotate properties. */
  origin: z.strictObject({ x: z.number(), y: z.number() }).optional(),
  keyframes: z.array(keyframeSchema).min(1),
});

/** One axis-aligned rectangle in render pixels. */
const box = z.strictObject({ x: z.number(), y: z.number(), w: z.number().min(0), h: z.number().min(0) });

/** A value that must be given for exactly the formats the document declares. */
const perFormat = <T extends z.ZodType>(inner: T) => z.strictObject({ long: inner.optional(), reel: inner.optional() });

/** A half-open span of frames `[fromFrame, toFrame)` in which a node is drawn. */
export const visibleSchema = z.strictObject({ fromFrame: frame, toFrame: count });

// Fields every node carries.
const nodeBase = {
  id,
  visible: visibleSchema.optional(),
  opacity: unit.optional(),
};

export const svgNodeSchema = z.strictObject({
  kind: z.literal("svg"),
  ...nodeBase,
  asset: id,
  x: z.number(),
  y: z.number(),
  scale: z.number().gt(0),
  rotation: z.number(),
  layer: z.number().int().min(-2147483648).max(2147483647),
  tracks: z.array(nodeTrackSchema),
  elementTracks: z.array(elementTrackSchema),
});

/** A vertical linear gradient across a box: offset 0 is the box top and 1 its bottom; offsets never decrease. */
export const gradientSchema = z.strictObject({
  stops: z.array(z.strictObject({ offset: unit, color })).min(2),
});

export const rectNodeSchema = z.strictObject({
  kind: z.literal("rect"),
  ...nodeBase,
  fill: color.optional(),
  /** Painted over `fill` and under `stroke`. */
  gradient: gradientSchema.optional(),
  stroke: z.strictObject({ color, width: z.number().gt(0) }).optional(),
  radius: z.number().min(0),
  tracks: z.array(nodeTrackSchema),
  placement: perFormat(box),
});

export const textNodeSchema = z.strictObject({
  kind: z.literal("text"),
  ...nodeBase,
  text,
  font: id,
  color,
  align: z.enum(["left", "center", "right"]),
  lineHeight: z.number().gt(0),
  letterSpacing: z.number(),
  tracks: z.array(nodeTrackSchema),
  placement: perFormat(z.strictObject({ x: z.number(), y: z.number(), w: z.number().min(0), h: z.number().min(0), fontSize: z.number().gt(0) })),
});

/** Text with optional glyph tracks, exclusive to /4. */
export const textNodeSchemaV4 = textNodeSchema.extend({ glyphTracks: z.array(glyphTrackSchema).optional() });

export const railNodeSchema = z.strictObject({
  kind: z.literal("rail"),
  ...nodeBase,
  font: id,
  ink: color,
  /** Colour of the chapter label and timestamp row (the bar's filled part is `ink`). */
  labelColor: color,
  accent: color,
  trackColor: color,
  scrim: color,
  chapters: z.array(z.strictObject({ title: text, startFrame: frame, endFrame: count })).min(1),
  /** Frames the reel's continuous bar fills over (the story, when an end card follows it); absent means the film duration. */
  progressFrames: count.optional(),
  placement: perFormat(z.strictObject({ x: z.number(), y: z.number(), w: z.number().min(0), h: z.number().min(0), fontSize: z.number().gt(0), scrimHeight: z.number().min(0) })),
});

export const captionsNodeSchema = z.strictObject({
  kind: z.literal("captions"),
  fitWords: z.boolean().optional(),
  ...nodeBase,
  font: id,
  color,
  highlightColor: color,
  backgroundColor: color,
  words: z.array(z.strictObject({ text, startFrame: frame, endFrame: count })),
  /** Owner-resolved card placement per format: from each span's first frame it holds until the next span. */
  placement: perFormat(z.strictObject({
    fontSize: z.number().gt(0),
    spans: z.array(z.strictObject({ fromFrame: frame, x: unit, y: unit, w: unit.optional() })).min(1),
  })),
});

const endCardLayout = z.strictObject({
  card: box,
  scale: z.number().gt(0),
  padX: z.number().min(0),
  padY: z.number().min(0),
  gap: z.number().min(0),
  radius: z.number().min(0),
  type: z.strictObject({ label: z.number().gt(0), headline: z.number().gt(0), chip: z.number().gt(0), handle: z.number().gt(0) }),
  chip: z.strictObject({ height: z.number().gt(0), padX: z.number().min(0), gap: z.number().min(0), icon: z.number().gt(0) }),
});

export const endCardNodeSchema = z.strictObject({
  kind: z.literal("endCard"),
  ...nodeBase,
  sansFont: id,
  monoFont: id,
  /** Face of the LIKE and SUBSCRIBE chip labels; absent means `monoFont`. */
  chipFont: id.optional(),
  fill: color,
  ink: color,
  dim: color,
  /** The panel, its 1 px border and the label and handle colour; each absent one is derived from `dim` and `ink`. */
  surface: color.optional(),
  hairline: color.optional(),
  muted: color.optional(),
  copy: z.strictObject({ label: text, headline: text, likeLabel: text, subscribeLabel: text, handle: text }),
  /** The frame the subscribe pill presses, from the spoken word or a fixed beat. */
  pressFrame: frame,
  layout: perFormat(endCardLayout),
});

/** A group (stage or overlay): a transform, an opacity and children drawn in order. */
export interface GroupNode {
  kind: "group";
  id: string;
  visible?: { fromFrame: number; toFrame: number };
  opacity?: number;
  x: number;
  y: number;
  scale: number;
  rotation: number;
  tracks: z.infer<typeof nodeTrackSchema>[];
  /** `/12`: the box, per format and in the group's own coordinates, outside which its children are not drawn (absent: no clip). */
  clip?: { long?: { x: number; y: number; w: number; h: number }; reel?: { x: number; y: number; w: number; h: number } };
  children: Node[];
}

export type Node =
  | ImageNode
  | VideoNode
  | Stage3dNode
  // The `/10` svg node: the `/5` node (the `/1` to `/3` node plus the dash offset track and colour tracks) plus the optional
  // projection, so one type reads every version.
  | z.infer<typeof svgNodeSchemaV10>
  | z.infer<typeof rectNodeSchema>
  // The `/9` text node: `/4`'s plus the optional shadow, so one type reads every version.
  | z.infer<typeof textNodeSchemaV9>
  | z.infer<typeof railNodeSchema>
  | z.infer<typeof captionsNodeSchema>
  | z.infer<typeof endCardNodeSchema>
  | GroupNode;

// The group node of one Render IR version: its children are that version's nodes, and `extra` adds fields before them
// (`/12`'s clip), in the order the committed JSON Schemas list them.
function groupSchemaOf<E extends z.ZodRawShape = Record<never, never>>(children: () => z.ZodType<Node>, extra: E = {} as E) {
  return z.strictObject({
    kind: z.literal("group"),
    ...nodeBase,
    x: z.number(),
    y: z.number(),
    scale: z.number().gt(0),
    rotation: z.number(),
    tracks: z.array(nodeTrackSchema),
    ...extra,
    get children(): z.ZodArray<z.ZodType<Node>> { return z.array(children()); },
  });
}

const groupNodeSchema = groupSchemaOf(() => nodeSchema);

/** Any node; `kind` selects the variant. */
export const nodeSchema: z.ZodType<Node> = z.discriminatedUnion("kind", [
  svgNodeSchema,
  rectNodeSchema,
  textNodeSchema,
  railNodeSchema,
  captionsNodeSchema,
  endCardNodeSchema,
  groupNodeSchema,
]);

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const assetBase = { id, path: z.string().min(1), sha256: sha256.optional() };

export const assetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("svg"), ...assetBase, elementIds: z.array(text) }),
  z.strictObject({ kind: z.literal("font"), ...assetBase, family: text, weight: z.number().int().min(100).max(900) }),
  z.strictObject({ kind: z.literal("image"), ...assetBase, width: dimension, height: dimension }),
  z.strictObject({ kind: z.literal("audio"), ...assetBase }),
]);

export const audioClipSchema = z.strictObject({
  id,
  asset: id,
  startFrame: frame,
  durationFrames: count,
  sourceStartMs: z.number().min(0),
  gain: z.number().min(0).max(4),
  /** Optional gain envelope keyed in film frames (not clip-local); each value is a gain in [0, 4]. Empty means the static gain applies throughout. */
  gainEnvelope: z.array(keyframeSchema),
});

export const cameraSchema = z.strictObject({
  centerX: z.array(keyframeSchema).min(1),
  centerY: z.array(keyframeSchema).min(1),
  zoom: z.array(keyframeSchema).min(1),
  rotation: z.array(keyframeSchema).min(1),
});

const size = z.strictObject({ width: dimension, height: dimension });

/** The whole document. */
const renderIrSchema = z.strictObject({
  schema: z.literal(RENDER_IR_VERSION),
  film: z.strictObject({ id, fps: z.number().int().min(1).max(240), durationFrames: count }),
  /** The scene coordinate space the stage is composed in (square for scene films). */
  scene: size,
  /** Output formats; each shows a cover-fit window of the scene. At least one is required. */
  formats: perFormat(size),
  background: color,
  assets: z.array(assetSchema),
  camera: cameraSchema.optional(),
  /** Drawn in scene space under the camera, in order (then by svg `layer`). */
  stage: z.array(nodeSchema),
  /** Drawn in frame space (render pixels) above the stage, in order, with no camera. */
  overlay: z.array(nodeSchema),
  audio: z.array(audioClipSchema),
});

/** A loaded document of any version, typed as the `/14` superset (an older document never holds a later version's additions, and `/15` narrows branches without adding fields). */
export type RenderIr = Omit<z.infer<typeof renderIrSchemaV14>, "schema" | "underlay"> & { schema: RenderIrVersion; underlay?: z.infer<typeof renderIrSchemaV10>["underlay"] };
export type Asset = z.infer<typeof assetSchemaV9>;
export type Keyframe = z.infer<typeof keyframeSchema>;
export type FormatName = "long" | "reel";

// ---------------------------------------------------------------------------------------------
// aideos.render/2: the Three stage. Everything above is unchanged `/1`; `/2` adds what follows.
// ---------------------------------------------------------------------------------------------

const finite = z.number();
const vec3 = z.tuple([finite, finite, finite]);
const quaternion = z.tuple([finite, finite, finite, finite]);
/** A colour as three.js holds it on a material or light: linear-light red, green and blue in [0, 1]. */
const linearRgb = z.tuple([unit, unit, unit]);
/** Which faces a material draws: three's FrontSide, BackSide or DoubleSide. */
export const STAGE_SIDES = ["front", "back", "double"] as const;
const side = z.enum(STAGE_SIDES);

/** What a mesh part holds: `triangles` (the default: positions, normals, optional uvs, indexed triangles), `points` (a frozen dot sample field: positions, normals and a rank per vertex, no indices; the dots-v1 treatment) or `lines` (line segment end points, pairs of positions, no indices; the dots-v1 prop edges). */
export const MESH_PART_KINDS = ["triangles", "points", "lines"] as const;

/** One part of a mesh asset: its kind, vertex and index counts and whether it carries texture coordinates. */
export const meshPartSchema = z.strictObject({
  id,
  /** Absent means `triangles`. */
  kind: z.enum(MESH_PART_KINDS).optional(),
  vertices: count,
  /** Triangles: a whole number of triangles (a multiple of 3). Points and lines: 0. */
  indices: z.number().int().min(0).max(MAX_FRAME),
  uv: z.boolean(),
});

/** A binary mesh file: every part's positions, normals, uvs and indices. */
export const meshAssetSchema = z.strictObject({
  kind: z.literal("mesh"),
  ...assetBase,
  parts: z.array(meshPartSchema).min(1),
});

/** Polygon offset as three's material fields: depth pushed by `factor` times the slope plus `units` steps. */
const polygonOffsetSchema = z.strictObject({ factor: finite, units: finite });

/** How one drawable is shaded; every kind has a flat linear colour, `ink` is the inverted-hull outline. */
export const stageMaterialSchema = z.discriminatedUnion("kind", [
  /** MeshToonMaterial: the stage's lights banded through the `ramp` gradient. */
  z.strictObject({ kind: z.literal("toon"), color: linearRgb, side, polygonOffset: polygonOffsetSchema.optional() }),
  /** MeshBasicMaterial without a map: an unlit flat colour. */
  z.strictObject({ kind: z.literal("basic"), color: linearRgb, side, polygonOffset: polygonOffsetSchema.optional() }),
  /** The ink ShaderMaterial: the part's mesh pushed out along its normals by `width` (object units), one colour. */
  z.strictObject({ kind: z.literal("ink"), color: linearRgb, width: z.number().min(0), side, polygonOffset: polygonOffsetSchema.optional() }),
]);

/** A transform node of the stage graph: a static local transform (position, quaternion x y z w, uniform scale) under an optional parent listed before it. */
export const stageGraphNodeSchema = z.strictObject({
  id,
  parent: id.optional(),
  position: vec3,
  quaternion,
  scale: z.number().gt(0),
});

/** Dense per-frame local channels of one node: `sampleFrames` samples each, 3, 4 and 1 numbers per sample; an absent channel keeps the node's static value. */
export const stageTrackSchema = z.strictObject({
  node: id,
  position: z.array(finite).optional(),
  quaternion: z.array(finite).optional(),
  scale: z.array(finite).optional(),
});

/** The stage treatments the IR carries: the cel look and the dots-v1 stipple (materials/dots.ts). */
export const STAGE_TREATMENTS = ["cel-v1", "dots-v1"] as const;
const treatmentName = z.enum(STAGE_TREATMENTS);

/** What a drawable is drawn as while its treatment is dots-v1: the paper material three swaps in, as three holds it. */
export const dotsMaterialSchema = z.discriminatedUnion("kind", [
  /** The flat paper (MeshBasicMaterial, no map, no polygon offset): black paper, or white for a light fill. */
  z.strictObject({ kind: z.literal("basic"), color: linearRgb, side }),
  /** The ink hull with the dots ink colour (white, or black behind a light fill). */
  z.strictObject({ kind: z.literal("ink"), color: linearRgb, width: z.number().min(0), side }),
]);

/** The dots-v1 look of one drawable: its paper, its sort key, its stipple and (prop only) its edge lines. */
export const dotsLookSchema = z.strictObject({
  material: dotsMaterialSchema,
  /** three's creation id of the paper material: the opaque draw order is ascending by this key (the cel key is the drawable's own `order`). */
  order: z.number().int().min(0),
  /** The point sprite field of this drawable's mesh; absent when the drawable carries no dots (light fills). */
  samples: z.strictObject({
    /** A part id of kind `points`. */
    part: id,
    /** `1 - lightness` of the original material's linear colour: the dots shader's tone uniform. */
    tone: unit,
  }).optional(),
  /** Edge lines (white, 1 px, opaque) drawn on this drawable's mesh. */
  edges: z.strictObject({
    /** A part id of kind `lines`. */
    part: id,
    color: linearRgb,
    /** three's creation id of the line material: its opaque draw order. */
    order: z.number().int().min(0),
  }).optional(),
});

/** One mesh part drawn with one material at one node, in draw order. */
export const stageDrawableSchema = z.strictObject({
  id,
  node: id,
  /** A part id of the stage's mesh asset. */
  part: id,
  material: stageMaterialSchema,
  /** The treatment group (a stage object) this drawable belongs to; required with `dots`. */
  group: id.optional(),
  /** three's creation id of `material`: the opaque draw order key of the cel look. Present on every drawable of a document that uses dots-v1. */
  order: z.number().int().min(0).optional(),
  /** The drawable's dots-v1 look; absent on a drawable that is always cel. */
  dots: dotsLookSchema.optional(),
});

/** The treatment of one stage object group before the scene's spans: its own treatment, else the scene's. */
export const treatmentGroupSchema = z.strictObject({ id, treatment: treatmentName });

/** A scene treatment span: frames `startFrame` up to (not including) `endFrame` draw every group in `treatment` (`stageTreatmentAt`). */
export const treatmentSpanSchema = z.strictObject({
  startFrame: z.number().int().min(0).max(MAX_FRAME),
  endFrame: count,
  treatment: treatmentName,
});

/** The Three stage: an orthographic, lit cel scene drawn in the stage between the ground and foreground SVG planes. */
export const stage3dNodeSchema = z.strictObject({
  kind: z.literal("stage3d"),
  ...nodeBase,
  /** The mesh asset holding every drawable's part. */
  mesh: id,
  /** The scene's default treatment. A document without dots-v1 always says `cel-v1` and carries no groups or spans. */
  treatment: treatmentName,
  /** One entry per object group whose drawables carry `dots`; the treatment at frame f is the first span containing f, else the group's, else `treatment`. */
  groups: z.array(treatmentGroupSchema).optional(),
  spans: z.array(treatmentSpanSchema).optional(),
  /** The orthographic camera: at z = cameraZ looking down -z; its frustum comes from the document camera and the format. */
  projection: z.strictObject({ cameraZ: finite, near: z.number().gt(0), far: z.number().gt(0) }),
  lighting: z.strictObject({
    directional: z.strictObject({ position: vec3, target: vec3, color: linearRgb, intensity: z.number().min(0) }),
    ambient: z.strictObject({ color: linearRgb, intensity: z.number().min(0) }),
  }),
  /** The toon gradient's texels (0 to 255), sampled nearest. */
  ramp: z.array(z.number().int().min(0).max(255)).min(1),
  output: z.strictObject({
    dpr: z.number().gt(0),
    antialias: z.boolean(),
    colorSpace: z.literal("srgb"),
    toneMapping: z.literal("none"),
    exposure: z.number().gt(0),
  }),
  /** Samples every track holds; frame f reads sample min(f, sampleFrames - 1). */
  sampleFrames: count,
  nodes: z.array(stageGraphNodeSchema).min(1),
  channels: z.array(stageTrackSchema),
  drawables: z.array(stageDrawableSchema).min(1),
});

/** The Three stage of any version: `/13` adds only the optional `lit` look, so one type reads every version. */
export type Stage3dNode = z.infer<typeof stage3dNodeSchemaV13>;
export type StageMaterial = z.infer<typeof stageMaterialSchema>;
export type MeshAsset = z.infer<typeof meshAssetSchema>;

const groupNodeSchemaV2 = groupSchemaOf(() => nodeSchemaV2);

/** Any `/2` node; the stage3d node is allowed only at the top of the stage (a cross-reference rule). */
export const nodeSchemaV2: z.ZodType<Node> = z.discriminatedUnion("kind", [
  svgNodeSchema,
  rectNodeSchema,
  textNodeSchema,
  railNodeSchema,
  captionsNodeSchema,
  endCardNodeSchema,
  stage3dNodeSchema,
  groupNodeSchemaV2,
]);

export const assetSchemaV2 = z.discriminatedUnion("kind", [...assetSchema.options, meshAssetSchema]);

/** The whole `/2` document: `/1` plus the stage3d node and the mesh asset. */
const renderIrSchemaV2 = renderIrSchema.extend({
  schema: z.literal(RENDER_IR_VERSION_2),
  assets: z.array(assetSchemaV2),
  stage: z.array(nodeSchemaV2),
  overlay: z.array(nodeSchemaV2),
});

// ---------------------------------------------------------------------------------------------
// aideos.render/3: pictures on the stage. Everything above is unchanged `/2`; `/3` adds what follows.
// ---------------------------------------------------------------------------------------------

/** Element properties a picture's own track may drive: placement, scale, rotation and opacity (no stroke reveal, no line ends). */
export const IMAGE_ELEMENT_PROPERTIES = ["translateX", "translateY", "scale", "scaleX", "scaleY", "rotate", "opacity"] as const;

/**
 * A pinned picture placed on the stage like an svg node: `x`, `y`, `scale`, `rotation`, `layer` and node `tracks`
 * place it in scene space, then its own `elementTracks` (all on the one element `element`, the scene's clips on
 * the picture) move, scale, turn and fade it about its own origin, then the image asset is drawn into the box
 * `width` x `height` centred on that origin, stretched to fill, with straight alpha blended over what is below.
 */
export const imageNodeSchema = z.strictObject({
  kind: z.literal("image"),
  ...nodeBase,
  /** An `image` asset of this document. */
  asset: id,
  x: z.number(),
  y: z.number(),
  scale: z.number().gt(0),
  rotation: z.number(),
  layer: z.number().int().min(-2147483648).max(2147483647),
  /** The drawn size in the node's local units, centred on its origin. */
  width: z.number().gt(0),
  height: z.number().gt(0),
  /** The picture's element id: the one target its element tracks may name. */
  element: text,
  tracks: z.array(nodeTrackSchema),
  elementTracks: z.array(elementTrackSchema),
});

export type ImageNode = z.infer<typeof imageNodeSchema>;

const groupNodeSchemaV3 = groupSchemaOf(() => nodeSchemaV3);

/** Any `/3` node; an image node is drawn only on the stage (a cross-reference rule). */
export const nodeSchemaV3: z.ZodType<Node> = z.discriminatedUnion("kind", [
  svgNodeSchema,
  rectNodeSchema,
  textNodeSchema,
  railNodeSchema,
  captionsNodeSchema,
  endCardNodeSchema,
  stage3dNodeSchema,
  imageNodeSchema,
  groupNodeSchemaV3,
]);

/** The whole `/3` document: `/2` plus the image node. Its assets are `/2`'s (the image asset already exists in `/1`). */
export const renderIrSchemaV3 = renderIrSchemaV2.extend({
  schema: z.literal(RENDER_IR_VERSION_3),
  stage: z.array(nodeSchemaV3),
  overlay: z.array(nodeSchemaV3),
});


// /4 adds an opt-in shutter and per-glyph tracks, preserving older closed schemas.
const groupNodeSchemaV4 = groupSchemaOf(() => nodeSchemaV4);

/** Nodes supported by /4, including text with shaped-glyph tracks. */
export const nodeSchemaV4: z.ZodType<Node> = z.discriminatedUnion("kind", [
  svgNodeSchema, rectNodeSchema, textNodeSchemaV4, railNodeSchema, captionsNodeSchema,
  endCardNodeSchema, stage3dNodeSchema, imageNodeSchema, groupNodeSchemaV4,
]);

/** The /4 document, with a bounded number of evenly spaced shutter samples. */
const renderIrSchemaV4 = renderIrSchemaV3.extend({
  schema: z.literal(RENDER_IR_VERSION_4),
  stage: z.array(nodeSchemaV4),
  overlay: z.array(nodeSchemaV4),
  shutter: filmEffectsSchema.shape.shutter,
});

// ---------------------------------------------------------------------------------------------
// aideos.render/5: colour and dash offset over time on SVG elements. Everything above is unchanged `/4`; `/5` adds
// what follows (native Phase 2, P2.2a: what the node-graph canvas animates that `/4` cannot carry).
// ---------------------------------------------------------------------------------------------

/** `/5` element properties: `/4`'s plus `dashOffset`, the element's `stroke-dashoffset` in its own user units (the travelling dashes of a node-graph edge). */
export const ELEMENT_PROPERTIES_V5 = [...ELEMENT_PROPERTIES, "dashOffset"] as const;
export const elementTrackSchemaV5 = elementTrackSchema.extend({ property: z.enum(ELEMENT_PROPERTIES_V5) });

/** How a colour track moves between two keyframes: straight to the next colour per channel, or held until it. */
export const COLOR_EASES = ["linear", "hold"] as const;
/** One colour keyframe: the colour at a frame, plus the easing of the segment that follows it. */
export const colorKeyframeSchema = z.strictObject({
  frame,
  color,
  ease: z.enum(COLOR_EASES).optional(),
});

/** The paints a colour track may drive. */
export const COLOR_PROPERTIES = ["fill", "stroke"] as const;
/**
 * The fill or stroke colour of one element over time. It replaces the element's own paint (so its children inherit it, as
 * a `fill` or `stroke` attribute would); between keyframes the red, green, blue and alpha channels move linearly in
 * straight (unpremultiplied) alpha, as Remotion's `interpolateColors` mixes them, or hold.
 */
export const colorTrackSchema = z.strictObject({
  /** Id of an element inside the SVG asset's own document. */
  target: text,
  property: z.enum(COLOR_PROPERTIES),
  keyframes: z.array(colorKeyframeSchema).min(1),
});

export type ColorTrack = z.infer<typeof colorTrackSchema>;
export type ColorKeyframe = z.infer<typeof colorKeyframeSchema>;

/** A `/5` svg node: `/4`'s plus the `dashOffset` element track and optional colour tracks (absent means none). */
export const svgNodeSchemaV5 = svgNodeSchema.extend({
  elementTracks: z.array(elementTrackSchemaV5),
  colorTracks: z.array(colorTrackSchema).optional(),
});

const groupNodeSchemaV5 = groupSchemaOf(() => nodeSchemaV5);

/** Any `/5` node: `/4`'s (text with glyph tracks) with the `/5` svg node. */
export const nodeSchemaV5: z.ZodType<Node> = z.discriminatedUnion("kind", [
  svgNodeSchemaV5,
  rectNodeSchema,
  textNodeSchemaV4,
  railNodeSchema,
  captionsNodeSchema,
  endCardNodeSchema,
  stage3dNodeSchema,
  imageNodeSchema,
  groupNodeSchemaV5,
]);

/** The whole `/5` document: `/4` (glyph tracks, the optional shutter) plus colour tracks and the dash offset track on svg nodes. */
const renderIrSchemaV5 = renderIrSchemaV4.extend({
  schema: z.literal(RENDER_IR_VERSION_5),
  stage: z.array(nodeSchemaV5),
  overlay: z.array(nodeSchemaV5),
});

/** Optional native-only effects. A transition reveals or covers the scene with a solid colour. */
export const renderIrSchemaEffects = renderIrSchemaV5.extend({
  schema: z.literal(RENDER_IR_VERSION_EFFECTS),
  transition: stageEffectsSchema.shape.transition,
  particles: filmEffectsSchema.shape.particles,
});

/**
 * The whole `/7` document: `/6` plus the `underlay`, drawn in frame space (render pixels, no camera) after the background
 * and before the stage, in order. It holds svg, image and group nodes; a theme texture that sits under the canvas (the
 * `blueprint-grid` and `subtle-dots` patterns of `Film.tsx`) is drawn there.
 */
const renderIrSchemaV7 = renderIrSchemaEffects.extend({
  schema: z.literal(RENDER_IR_VERSION_7),
  underlay: z.array(nodeSchemaV5),
});

/**
 * The whole `/8` document: `/7`'s structure unchanged (its overlay list already takes `/5` nodes); what changes is the rule
 * the validators apply, which now lets the overlay hold svg nodes, drawn in frame space above the stage (a device such as a
 * plot drawn in a card). Image and stage3d nodes stay out of the overlay.
 */
const renderIrSchemaV8 = renderIrSchemaV7.extend({
  schema: z.literal(RENDER_IR_VERSION_8),
});

// ---------------------------------------------------------------------------------------------
// aideos.render/9: footage. Everything above is unchanged `/8`; `/9` adds what follows (native Phase 2, P2.7: imported
// footage, decoded natively with the frame Remotion's compositor would show).
// ---------------------------------------------------------------------------------------------

/**
 * How a video's 8-bit 4:2:0 samples become RGB: the matrix (`bt601` or `bt709`) and the sample range (`limited` 16 to 235,
 * or `full` 0 to 255). The emitter resolves it as Remotion's compositor does, so the renderer never guesses.
 */
export const videoColorSchema = z.strictObject({ matrix: z.enum(["bt601", "bt709"]), range: z.enum(["limited", "full"]) });

/**
 * A pinned video file: its sha256 (required), its coded size in pixels, the number of frames it holds in presentation order,
 * and its colour conversion. The renderer refuses a file whose bytes, size, frame count or conversion differ.
 */
export const videoAssetSchema = z.strictObject({
  kind: z.literal("video"),
  id,
  path: z.string().min(1),
  sha256,
  width: dimension,
  height: dimension,
  frameCount: count,
  color: videoColorSchema,
});

/** `/9` assets: `/2`'s plus the video. */
export const assetSchemaV9 = z.discriminatedUnion("kind", [...assetSchemaV2.options, videoAssetSchema]);

/**
 * A video frame drawn in frame space (the overlay or the underlay): the asset's frame named by the `frames` track (a source
 * frame index in presentation order, rounded to the nearest whole frame and held inside the clip) is stretched over the
 * per-format `placement` box, under the node's own tracks and its opacity, like a rect's box.
 */
export const videoNodeSchema = z.strictObject({
  kind: z.literal("video"),
  ...nodeBase,
  /** A `video` asset of this document. */
  asset: id,
  /** The source frame shown at each film frame, keyed in film frames like every other track. */
  frames: z.array(keyframeSchema).min(1),
  tracks: z.array(nodeTrackSchema),
  placement: perFormat(box),
});

export type VideoNode = z.infer<typeof videoNodeSchema>;

/** A CSS `text-shadow`: one copy of the run in `color`, offset by `dx`, `dy` render pixels and blurred by the CSS `blur` radius. */
export const textShadowSchema = z.strictObject({ dx: z.number(), dy: z.number(), blur: z.number().min(0), color });

/** A `/9` text node: `/4`'s plus an optional text shadow. */
export const textNodeSchemaV9 = textNodeSchemaV4.extend({ shadow: textShadowSchema.optional() });

const groupNodeSchemaV9 = groupSchemaOf(() => nodeSchemaV9);

/** Any `/9` node: `/5`'s with the video node and the shadowed text node; a video node is drawn only in frame space (a cross-reference rule). */
export const nodeSchemaV9: z.ZodType<Node> = z.discriminatedUnion("kind", [
  svgNodeSchemaV5,
  rectNodeSchema,
  textNodeSchemaV9,
  railNodeSchema,
  captionsNodeSchema,
  endCardNodeSchema,
  stage3dNodeSchema,
  imageNodeSchema,
  videoNodeSchema,
  groupNodeSchemaV9,
]);

/** The whole `/9` document: `/8` plus the video asset and node and the text shadow. */
const renderIrSchemaV9 = renderIrSchemaV8.extend({
  schema: z.literal(RENDER_IR_VERSION_9),
  assets: z.array(assetSchemaV9),
  underlay: z.array(nodeSchemaV9),
  stage: z.array(nodeSchemaV9),
  overlay: z.array(nodeSchemaV9),
});

// ---------------------------------------------------------------------------------------------
// aideos.render/10: the node-graph camera angles. Everything above is unchanged `/9`; `/10` adds what follows (native Phase 2,
// P2.3: CanvasGraph's CSS `perspective` and `rotateX` / `rotateY` / `rotateZ` / `translateY` camera angles, as 4 x 4 matrices).
// ---------------------------------------------------------------------------------------------

/**
 * One keyframe of a stage svg node's 3D projection: the CSS `perspective` distance in frame pixels (0: none), taken about the
 * frame centre after the camera, and the 3D transform the asset's own coordinates go through before the node placement and
 * the camera (CSS `matrix3d()` order: 16 numbers, column-major). Between keyframes each number moves linearly, or holds.
 */
export const projectionKeyframeSchema = z.strictObject({
  frame,
  perspective: z.number().min(0),
  matrix: z.array(z.number()).length(16),
  ease: z.enum(COLOR_EASES).optional(),
});

/**
 * A top-level element of the asset that Chrome composites as its own layer under the projection: it is rastered flat, in the
 * asset's units over its bounds at that frame, at the whole-number scale Chrome's compositor picks for a layer under a
 * perspective (`cc::LayerImpl::GetIdealContentsScale`), then the texture is drawn through the projection with bilinear
 * sampling. The element's own scale and opacity tracks apply to the layer as a whole, at that draw.
 */
export const projectionLayerSchema = z.strictObject({
  element: id,
  /** The layer's bounds over time (they follow what the element paints, such as a lit card's larger shadow), each held until the next. */
  bounds: z.array(z.strictObject({ frame, x: z.number(), y: z.number(), width: z.number().gt(0), height: z.number().gt(0) })).min(1),
  /**
   * The layer is drawn through a render surface of its own (Chrome gives one to an element with a `backdrop-filter`): the
   * texture is first drawn flat into the surface, which under a perspective has one pixel per unit (cc falls back to the
   * device scale), and that surface is drawn through the projection. Absent means false.
   */
  surface: z.boolean().optional(),
});

/** A stage svg node's 3D projection: its keyframes and the composited layers its top-level elements form (absent: none). */
export const projectionSchema = z.strictObject({
  keyframes: z.array(projectionKeyframeSchema).min(1),
  layers: z.array(projectionLayerSchema).optional(),
});

export type Projection = z.infer<typeof projectionSchema>;
export type ProjectionKeyframe = z.infer<typeof projectionKeyframeSchema>;
export type ProjectionLayer = z.infer<typeof projectionLayerSchema>;

/** A `/10` svg node: `/5`'s plus the optional projection (a cross-reference rule keeps it on the stage). */
export const svgNodeSchemaV10 = svgNodeSchemaV5.extend({ projection: projectionSchema.optional() });

const groupNodeSchemaV10 = groupSchemaOf(() => nodeSchemaV10);

/** Any `/10` node: `/9`'s with the `/10` svg node. */
export const nodeSchemaV10: z.ZodType<Node> = z.discriminatedUnion("kind", [
  svgNodeSchemaV10,
  rectNodeSchema,
  textNodeSchemaV9,
  railNodeSchema,
  captionsNodeSchema,
  endCardNodeSchema,
  stage3dNodeSchema,
  imageNodeSchema,
  videoNodeSchema,
  groupNodeSchemaV10,
]);

/** The whole `/10` document: `/9` plus the projection of stage svg nodes. */
const renderIrSchemaV10 = renderIrSchemaV9.extend({
  schema: z.literal(RENDER_IR_VERSION_10),
  underlay: z.array(nodeSchemaV10),
  stage: z.array(nodeSchemaV10),
  overlay: z.array(nodeSchemaV10),
});

// ---------------------------------------------------------------------------------------------
// aideos.render/11: image overlays. `/10`'s structure unchanged; what changes is the rule the validators apply, which now
// lets the overlay hold image nodes, drawn in frame space above the stage (native Phase 2, P2.7b: the editor's image overlay
// clips, Film.tsx `OverlayLayer`). A picture there is placed, scaled and faded like a stage picture, in render pixels.
// ---------------------------------------------------------------------------------------------

/** The whole `/11` document: `/10`'s structure; the overlay may also hold image nodes (a cross-reference rule). */
const renderIrSchemaV11 = renderIrSchemaV10.extend({
  schema: z.literal(RENDER_IR_VERSION_11),
});

// ---------------------------------------------------------------------------------------------
// aideos.render/12: group clips. Everything above is unchanged `/11`; `/12` adds the optional `clip` of a group (native Phase 2,
// P2.7c: a footage hero on an `inset` or `anchor` stage fills its panel, and Film.tsx's panel clips the hero's `object-fit:
// cover` frame image and its caption with `overflow: hidden`).
// ---------------------------------------------------------------------------------------------

const groupNodeSchemaV12 = groupSchemaOf(() => nodeSchemaV12, {
  /** The box, per format and in the group's own coordinates (after its placement and tracks), outside which its children are not drawn. */
  clip: perFormat(box).optional(),
});

/** Any `/12` node: `/10`'s with the group that may clip. */
export const nodeSchemaV12: z.ZodType<Node> = z.discriminatedUnion("kind", [
  svgNodeSchemaV10,
  rectNodeSchema,
  textNodeSchemaV9,
  railNodeSchema,
  captionsNodeSchema,
  endCardNodeSchema,
  stage3dNodeSchema,
  imageNodeSchema,
  videoNodeSchema,
  groupNodeSchemaV12,
]);

/** The whole `/12` document: `/11` plus the group clip. */
const renderIrSchemaV12 = renderIrSchemaV11.extend({
  schema: z.literal(RENDER_IR_VERSION_12),
  underlay: z.array(nodeSchemaV12),
  stage: z.array(nodeSchemaV12),
  overlay: z.array(nodeSchemaV12),
});

// ---------------------------------------------------------------------------------------------
// aideos.render/13: the lit look of the Three stage. Everything above is unchanged `/12`; `/13` adds the optional `lit` of a
// stage3d node: the stage's own directional light casts soft shadows on the cast and on a backdrop plane, and the stage's colour
// is tone mapped. It is opt-in per film and drawn only by the native Vulkan stage (the CPU stage refuses it by name).
// ---------------------------------------------------------------------------------------------

/** The lit look: soft cast shadows of the stage's directional light, and a tone map. */
export const stageLitSchema = z.strictObject({
  shadow: z.strictObject({
    /** World z of the backdrop plane the shadows fall on, behind the cast (the camera looks down -z from `projection.cameraZ`). */
    catcherZ: finite,
    /** Penumbra radius in stage units: 0 is a hard edge. */
    softness: z.number().min(0).max(200),
    /** How much of the directional light a fully shadowed point loses, and how dark a full shadow is on the backdrop (0 to 1). */
    strength: unit,
  }),
  /** three's `ACESFilmicToneMapping`, applied to the stage's lit colour before the sRGB encode. */
  toneMapping: z.literal("aces-filmic"),
  /** three's `toneMappingExposure`. */
  exposure: z.number().gt(0).max(8),
});

/** The `/13` Three stage: `/2`'s node plus the optional lit look. */
export const stage3dNodeSchemaV13 = stage3dNodeSchema.extend({
  /** The opt-in lit look; absent means the stage draws exactly as before. */
  lit: stageLitSchema.optional(),
});

const groupNodeSchemaV13 = groupSchemaOf(() => nodeSchemaV13, { clip: perFormat(box).optional() });

/** Any `/13` node: `/12`'s with the Three stage that may be lit. */
export const nodeSchemaV13: z.ZodType<Node> = z.discriminatedUnion("kind", [
  svgNodeSchemaV10,
  rectNodeSchema,
  textNodeSchemaV9,
  railNodeSchema,
  captionsNodeSchema,
  endCardNodeSchema,
  stage3dNodeSchemaV13,
  imageNodeSchema,
  videoNodeSchema,
  groupNodeSchemaV13,
]);

/** The whole `/13` document: `/12` plus the stage's lit look. */
const renderIrSchemaV13 = renderIrSchemaV12.extend({
  schema: z.literal(RENDER_IR_VERSION_13),
  underlay: z.array(nodeSchemaV13),
  stage: z.array(nodeSchemaV13),
  overlay: z.array(nodeSchemaV13),
});

const renderIrSchemaV14 = renderIrSchemaV13.extend({
  schema: z.literal(RENDER_IR_VERSION_14),
  cuts: cutsSchema.optional(),
  transition: filmEffectsSchema.shape.transition,
});

// ---------------------------------------------------------------------------------------------
// aideos.render/15: narrowed writer schema. Older versions `/1` through `/14` above stay
// untouched so every previously saved engine file still validates and draws identically.
// ---------------------------------------------------------------------------------------------

/** A keyframe whose segment is always linear (camera tracks, audio gain envelopes, scene node tracks, video frames). */
const linearKeyframeSchema = z.strictObject({
  frame,
  value: z.number(),
  ease: z.literal("linear").optional(),
});

/** A keyframe whose segment is linear or held (overlay node tracks). */
const linearOrHoldKeyframeSchema = z.strictObject({
  frame,
  value: z.number(),
  ease: z.enum(["linear", "hold"]).optional(),
});

/** A scene animation keyframe (the five scene eases, never `spline`). */
const sceneKeyframeSchema = z.strictObject({
  frame,
  value: z.number(),
  ease: z.enum(["linear", "hold", "expoIn", "expoOut", "expoInOut"]).optional(),
});

/** Node tracks on SVG and image nodes: transform/opacity only (no scaleX/scaleY) and linear keyframes. */
const sceneNodeTrackSchemaV15 = z.strictObject({
  property: z.enum(["x", "y", "scale", "rotation", "opacity"]),
  keyframes: z.array(linearKeyframeSchema).min(1),
});

/** Node tracks on overlay rects, text and groups: drops unreachable `scaleY` and uses linear/hold easing. */
const overlayNodeTrackSchemaV15 = z.strictObject({
  property: z.enum(["x", "y", "scale", "scaleX", "rotation", "opacity"]),
  keyframes: z.array(linearOrHoldKeyframeSchema).min(1),
});

/** Image element track properties really emitted in `/15` (no `drawOn`, line endpoints, or uniform `scale`). */
const IMAGE_ELEMENT_PROPERTIES_V15 = ["translateX", "translateY", "scaleX", "scaleY", "rotate", "opacity"] as const;

const imageElementTrackSchemaV15 = z.strictObject({
  target: text,
  property: z.enum(IMAGE_ELEMENT_PROPERTIES_V15),
  origin: z.strictObject({ x: z.number(), y: z.number() }).optional(),
  keyframes: z.array(sceneKeyframeSchema).min(1),
});

const svgNodeSchemaV15 = z.strictObject({
  kind: z.literal("svg"),
  id,
  opacity: unit.optional(),
  asset: id,
  x: z.number(),
  y: z.number(),
  scale: z.number().gt(0),
  rotation: z.number(),
  layer: z.number().int().min(-2147483648).max(2147483647),
  tracks: z.array(sceneNodeTrackSchemaV15),
  elementTracks: z.array(elementTrackSchemaV5),
  colorTracks: z.array(colorTrackSchema).optional(),
  projection: projectionSchema.optional(),
});

const imageNodeSchemaV15 = z.strictObject({
  kind: z.literal("image"),
  id,
  opacity: unit.optional(),
  asset: id,
  x: z.number(),
  y: z.number(),
  scale: z.number().gt(0),
  rotation: z.number(),
  layer: z.number().int().min(-2147483648).max(2147483647),
  width: z.number().gt(0),
  height: z.number().gt(0),
  element: text,
  tracks: z.array(sceneNodeTrackSchemaV15),
  elementTracks: z.array(imageElementTrackSchemaV15),
});

const videoNodeSchemaV15 = z.strictObject({
  kind: z.literal("video"),
  id,
  asset: id,
  frames: z.array(linearKeyframeSchema).min(1),
  tracks: z.array(z.never()).max(0),
  placement: perFormat(box),
});

const rectNodeSchemaV15 = z.strictObject({
  kind: z.literal("rect"),
  id,
  visible: visibleSchema.optional(),
  fill: color.optional(),
  gradient: gradientSchema.optional(),
  stroke: z.strictObject({ color, width: z.number().gt(0) }).optional(),
  radius: z.number().min(0),
  tracks: z.array(overlayNodeTrackSchemaV15),
  placement: perFormat(box),
});

const textNodeSchemaV15 = z.strictObject({
  kind: z.literal("text"),
  id,
  visible: visibleSchema.optional(),
  text,
  font: id,
  color,
  align: z.enum(["left", "center"]),
  lineHeight: z.number().gt(0),
  letterSpacing: z.number(),
  tracks: z.array(overlayNodeTrackSchemaV15),
  placement: perFormat(z.strictObject({ x: z.number(), y: z.number(), w: z.number().min(0), h: z.number().min(0), fontSize: z.number().gt(0) })),
  glyphTracks: z.array(glyphTrackSchema).optional(),
  shadow: textShadowSchema.optional(),
});

const railNodeSchemaV15 = z.strictObject({
  kind: z.literal("rail"),
  id,
  visible: visibleSchema.optional(),
  font: id,
  ink: color,
  labelColor: color,
  accent: color,
  trackColor: color,
  scrim: color,
  chapters: z.array(z.strictObject({ title: text, startFrame: frame, endFrame: count })).min(1),
  progressFrames: count.optional(),
  placement: perFormat(z.strictObject({ x: z.number(), y: z.number(), w: z.number().min(0), h: z.number().min(0), fontSize: z.number().gt(0), scrimHeight: z.number().min(0) })),
});

const captionsNodeSchemaV15 = z.strictObject({
  kind: z.literal("captions"),
  fitWords: z.boolean().optional(),
  id,
  font: id,
  color,
  highlightColor: color,
  backgroundColor: color,
  words: z.array(z.strictObject({ text, startFrame: frame, endFrame: count })),
  placement: perFormat(z.strictObject({
    fontSize: z.number().gt(0),
    spans: z.array(z.strictObject({ fromFrame: frame, x: unit, y: unit, w: unit.optional() })).min(1),
  })),
});

const endCardNodeSchemaV15 = z.strictObject({
  kind: z.literal("endCard"),
  id,
  visible: visibleSchema.optional(),
  sansFont: id,
  monoFont: id,
  chipFont: id.optional(),
  fill: color,
  ink: color,
  dim: color,
  surface: color.optional(),
  hairline: color.optional(),
  muted: color.optional(),
  copy: z.strictObject({ label: text, headline: text, likeLabel: text, subscribeLabel: text, handle: text }),
  pressFrame: frame,
  layout: perFormat(endCardLayout),
});

const stageMaterialSchemaV15 = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("toon"), color: linearRgb, side: z.literal("front") }),
  z.strictObject({ kind: z.literal("ink"), color: linearRgb, width: z.number().min(0), side: z.literal("back") }),
]);

const stageDrawableSchemaV15 = stageDrawableSchema.extend({
  material: stageMaterialSchemaV15,
});

const stage3dNodeSchemaV15 = z.strictObject({
  kind: z.literal("stage3d"),
  id,
  visible: visibleSchema.optional(),
  mesh: id,
  treatment: treatmentName,
  groups: z.array(treatmentGroupSchema).optional(),
  spans: z.array(treatmentSpanSchema).optional(),
  projection: stage3dNodeSchema.shape.projection,
  lighting: stage3dNodeSchema.shape.lighting,
  ramp: stage3dNodeSchema.shape.ramp,
  output: stage3dNodeSchema.shape.output,
  sampleFrames: count,
  nodes: z.array(stageGraphNodeSchema).min(1),
  channels: z.array(stageTrackSchema),
  drawables: z.array(stageDrawableSchemaV15).min(1),
  lit: stageLitSchema.optional(),
});

const groupNodeSchemaV15 = z.strictObject({
  kind: z.literal("group"),
  ...nodeBase,
  x: z.number(),
  y: z.number(),
  scale: z.number().gt(0),
  rotation: z.number(),
  tracks: z.array(overlayNodeTrackSchemaV15),
  clip: perFormat(box).optional(),
  get children(): z.ZodArray<z.ZodType<Node>> { return z.array(nodeSchemaV15); },
});

const nodeSchemaV15: z.ZodType<Node> = z.discriminatedUnion("kind", [
  svgNodeSchemaV15,
  rectNodeSchemaV15,
  textNodeSchemaV15,
  railNodeSchemaV15,
  captionsNodeSchemaV15,
  endCardNodeSchemaV15,
  stage3dNodeSchemaV15,
  imageNodeSchemaV15,
  videoNodeSchemaV15,
  groupNodeSchemaV15,
]) as unknown as z.ZodType<Node>;

const meshPartSchemaV15 = z.strictObject({
  id,
  kind: z.enum(MESH_PART_KINDS),
  vertices: count,
  indices: z.number().int().min(0).max(MAX_FRAME),
  uv: z.boolean(),
});

const meshAssetSchemaV15 = z.strictObject({
  kind: z.literal("mesh"),
  ...assetBase,
  parts: z.array(meshPartSchemaV15).min(1),
});

const assetSchemaV15 = z.discriminatedUnion("kind", [
  ...assetSchema.options,
  meshAssetSchemaV15,
  videoAssetSchema,
]);

const audioClipSchemaV15 = z.strictObject({
  id,
  asset: id,
  startFrame: frame,
  durationFrames: count,
  sourceStartMs: z.number().min(0),
  gain: z.number().min(0).max(4),
  gainEnvelope: z.array(linearKeyframeSchema),
});

const cameraSchemaV15 = z.strictObject({
  centerX: z.array(linearKeyframeSchema).min(1),
  centerY: z.array(linearKeyframeSchema).min(1),
  zoom: z.array(linearKeyframeSchema).min(1),
  rotation: z.array(linearKeyframeSchema).min(1),
});

const renderIrSchemaV15 = z.strictObject({
  schema: z.literal(RENDER_IR_VERSION_15),
  film: renderIrSchema.shape.film,
  scene: size,
  formats: perFormat(size),
  background: color,
  assets: z.array(assetSchemaV15),
  camera: cameraSchemaV15.optional(),
  underlay: z.array(nodeSchemaV15),
  stage: z.array(nodeSchemaV15),
  overlay: z.array(nodeSchemaV15),
  audio: z.array(audioClipSchemaV15),
  shutter: filmEffectsSchema.shape.shutter,
  cuts: cutsSchema.optional(),
  transition: filmEffectsSchema.shape.transition,
  particles: filmEffectsSchema.shape.particles,
});

/** In release order. Each document declares its own exact version in its schema field. */
export const RENDER_IR_SCHEMAS = [
  renderIrSchema,
  renderIrSchemaV2,
  renderIrSchemaV3,
  renderIrSchemaV4,
  renderIrSchemaV5,
  renderIrSchemaEffects,
  renderIrSchemaV7,
  renderIrSchemaV8,
  renderIrSchemaV9,
  renderIrSchemaV10,
  renderIrSchemaV11,
  renderIrSchemaV12,
  renderIrSchemaV13,
  renderIrSchemaV14,
  renderIrSchemaV15,
] as const;

export const RENDER_IR_VERSIONS = RENDER_IR_SCHEMAS.map((document) => document.shape.schema.value);
export type RenderIrVersion = (typeof RENDER_IR_VERSIONS)[number];
