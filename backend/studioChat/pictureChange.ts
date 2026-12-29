/**
 * File Description: Compares the pictures of two versions of a film, moment by moment: what is drawn inside the frame, where, and how strongly. A drawing counts only while it is seen, and artwork that only followed a cut is the same picture at another time.
 * Inputs and outputs: the film before and after with their drawings -> the stretches of the film after in which its picture is another one, in frames.
 * Used by: backend/studioChat/changes.ts.
 */

import { isDeepStrictEqual } from "node:util";
import type { Film } from "../../src/dl/schema";
import { INSET_FORMAT_FRAMES } from "../../src/dl/fullScreenHeroLayout";
import type { CompiledEntity, CompiledFrame } from "../../src/dl/scene/compile";
import type { Scene } from "../../src/dl/scene/types";
import { followCut } from "../../src/dl/scene/followCut";
import { identitySvgElementState, type SvgElementState } from "../../src/dl/scene/svgAnimation";
import { parseSvgDocument, type SvgNode } from "../../src/dl/scene/svgDocument";
import { projectedSvgParts, sceneToFrame } from "../designCheck/insetRegion";
import { compileStageLayer } from "../stageTimeline";

/** A stretch of the film in frames. */
export interface Span {
  from: number;
  to: number;
}

/** The drawings of a film by file name. */
export type Drawings = ReadonlyMap<string, string>;

/** Frames between two looks at the picture. */
const STEP = 3;
/** Every part of a drawing. */
const ALL = "all";

// A drawing without the groups the other version does not know and that only carry a name: they change nothing by themselves, they are there to be moved.
function withoutNewGroups(nodes: SvgNode[], other: string): SvgNode[] {
  return nodes.flatMap((node) => {
    const children = withoutNewGroups(node.children, other), { id, ...looks } = node.attrs;
    return node.tag === "g" && id && Object.keys(looks).length === 0 && !other.includes(`id="${id}"`) ? children : [{ ...node, children }];
  });
}

// The motion of a part, or undefined while it stands where it was drawn. The point it turns around counts only while it is turned.
function motionOf(state: SvgElementState | undefined): SvgElementState | undefined {
  if (!state) return undefined;
  const turned = state.scaleX !== 1 || state.scaleY !== 1 || state.rotate !== 0;
  const motion = turned ? state : { ...state, originX: 0, originY: 0 };
  return isDeepStrictEqual(motion, identitySvgElementState()) ? undefined : motion;
}

// Names the parts of a drawing that were drawn anew: the nearest name around each difference.
function redrawnParts(before: string | undefined, now: string | undefined): Set<string> | typeof ALL {
  if (before === undefined || now === undefined) return ALL;
  const parts = new Set<string | undefined>();
  const compare = (a: SvgNode, b: SvgNode, around?: string): void => {
    const name = a.attrs.id === b.attrs.id ? b.attrs.id ?? around : around;
    if (!isDeepStrictEqual({ ...a, children: [] }, { ...b, children: [] })) return void parts.add(name);
    if (isDeepStrictEqual(a, b)) return;
    const only = (mine: SvgNode[], other: SvgNode[]) => mine.filter((one) => !other.some((node) => isDeepStrictEqual(one, node)));
    const [gone, fresh] = [only(a.children, b.children), only(b.children, a.children)];
    if (gone.length === fresh.length && gone.length > 0) gone.forEach((node, i) => compare(node, fresh[i], name));
    else if (gone.length === 0 && fresh.length > 0) fresh.forEach((node) => parts.add(node.attrs.id ?? name));
    else parts.add(name); // Something is gone, or the same parts are in another order.
  };
  try {
    const [a, b] = [[before, now], [now, before]].map(([source, other]): SvgNode => {
      const { children, ...attrs } = parseSvgDocument(source);
      return { tag: "svg", attrs: { box: JSON.stringify(attrs) }, children: withoutNewGroups(children, other) };
    });
    compare(a, b);
  } catch {
    return ALL;
  }
  return parts.has(undefined) ? ALL : new Set([...parts].filter((name) => name !== undefined));
}

/** The names of the drawings that differ. */
export function redrawn([before, now]: readonly [Drawings, Drawings]): string[] {
  return [...new Set([...before.keys(), ...now.keys()])].filter((name) => before.get(name) !== now.get(name));
}

/** The stretches of the film after in which its picture differs from the film before. A film whose pictures cannot be worked out counts as changed from start to end. */
export function changedPictures(before: Film, after: Film, drawings: readonly [Drawings, Drawings]): Span[] {
  const scene = after.scene, end = scene?.durationFrames ?? 0;
  const other = new Map(redrawn(drawings).map((name) => [name, redrawnParts(drawings[0].get(name), drawings[1].get(name))]));
  if (!scene || !before.scene) return isDeepStrictEqual(before.scene, scene) ? [] : [{ from: 0, to: end }];
  // The artwork of the film before, where it followed the scenes and the voice to their new times, and where it stood.
  const followed = followCut(before, { ...after, scene: before.scene, artworkBeforeCut: before.artworkBeforeCut }).scene!;
  const olds = followed === before.scene ? [followed] : [followed, before.scene];
  if (other.size === 0 && olds.some((old) => isDeepStrictEqual(old, scene))) return [];
  let now: CompiledFrame[], versions: Array<{ old: Scene; frames: CompiledFrame[] }>;
  try {
    now = compileStageLayer(scene).frames;
    versions = olds.map((old) => ({ old, frames: compileStageLayer(old).frames }));
  } catch {
    return [{ from: 0, to: end }];
  }
  const anew = ({ svgSource }: CompiledEntity) => other.get(svgSource?.split("/").pop() ?? "");
  // Whether one object looks another way in a frame of this size at two moments.
  const looksOther = ({ width, height }: { width: number; height: number }, old: Scene, a: CompiledFrame, b: CompiledFrame, id: string): boolean => {
    const [x, y] = [a, b].map(({ entities }) => entities.find(({ entityId }) => entityId === id));
    const sameCamera = isDeepStrictEqual(a.camera, b.camera);
    const states = [x?.elementStates ?? {}, y?.elementStates ?? {}];
    const moved = Object.keys({ ...states[0], ...states[1] }).filter((name) => !isDeepStrictEqual(motionOf(states[0][name]), motionOf(states[1][name])));
    const placed = (one?: CompiledEntity) => one && [one.svgSource, one.raster, one.transform];
    const parts = y && anew(y);
    const whole = !sameCamera || !isDeepStrictEqual(placed(x), placed(y)) || parts === ALL;
    if (!whole && moved.length === 0 && !parts) return false;
    // What is drawn inside the frame, as far as it can differ.
    const drawn = (frame: CompiledFrame, from: Scene, one: CompiledEntity | undefined, targets?: ReadonlySet<string>) =>
      one ? projectedSvgParts(one, sceneToFrame(frame, from, width, height), undefined, { includeAncestry: true, targets })
        .filter(({ bounds }) => bounds.x1 > 0 && bounds.y1 > 0 && bounds.x0 < width && bounds.y0 < height)
        .map(({ ancestors, ...part }) => [one.svgSource, one.raster, one.transform.opacity, part, ancestors?.flatMap((name) => motionOf(one.elementStates?.[name]) ?? [])]) : [];
    if (parts && drawn(b, scene, y, parts === ALL ? undefined : parts).length > 0) return true;
    const targets = whole ? undefined : new Set(moved);
    return !isDeepStrictEqual(drawn(a, old, x, targets), drawn(b, scene, y, targets));
  };
  const spans: Span[] = [];
  for (let frame = 0; frame < end; frame += STEP) {
    const b = now[frame];
    const isOther = versions.every(({ old, frames }) => {
      const a = frames[Math.min(frame, frames.length - 1)], ids = [...new Set([...a.entities, ...b.entities].map(({ entityId }) => entityId))];
      return Object.values(INSET_FORMAT_FRAMES).some((format) => ids.some((id) => looksOther(format, old, a, b, id)));
    });
    if (!isOther) continue;
    const last = spans[spans.length - 1];
    if (last && last.to === frame - STEP + 1) last.to = frame + 1;
    else spans.push({ from: frame, to: frame + 1 });
  }
  return spans;
}
