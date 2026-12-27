/**
 * File Description: The keyframes of the Render IR emitter: turns the animation clips of one SVG asset into the IR element tracks (the latest started clip governs a slot, values hold before the first and after the last, evaluated up to the stage's last frame), and samples an IR track at a frame with the R2 evaluator's semantics.
 * Inputs and outputs: an environment asset (or the bindings of one element slot) and the stage's last frame -> element tracks of keyframes; a keyframe list and a frame -> the track's value there.
 * Used by: backend/renderIr/emit.ts (stageNodes), backend/renderIr/emit.test.ts and backend/renderIr/emitNodeGraph.test.ts (sampleTrack).
 */

import type { EnvironmentAsset } from "../../src/dl/scene/types";
import { applySvgEasing, type SvgAnimationClip, type SvgEasing } from "../../src/dl/scene/svgAnimation";
import { ELEMENT_PROPERTIES, type Keyframe } from "./schema";

/** One clip bound to one of its targets, as the scene compiler schedules it. */
interface Binding {
  clip: SvgAnimationClip;
  start: number;
  end: number;
}

/** The clip's value for one target at a frame: `from` before, `to` after, eased between (svgAnimation.ts). */
function bindingValue(b: Binding, f: number): number {
  if (f <= b.start) return b.clip.from;
  if (f >= b.end) return b.clip.to;
  return b.clip.from + (b.clip.to - b.clip.from) * applySvgEasing(b.clip.easing, (f - b.start) / b.clip.durationFrames);
}

/** The IR ease of a clip easing (the compiler's default is ease-out-expo). */
function irEase(easing: SvgEasing | undefined): NonNullable<Keyframe["ease"]> {
  return easing ?? "expoOut";
}

/**
 * Turns the bindings driving one element slot into keyframes that reproduce the compiler's governing
 * rule exactly (the latest started binding governs; values hold before the first and after the last),
 * evaluated only up to `lastFrame` (the stage holds that frame afterwards). The scene validator forbids
 * overlapping clips on one slot, so a binding is cut short only by an adjacent clip that starts the frame
 * it ends, or by `lastFrame`. Each binding stays one eased segment wherever that is exact; otherwise the
 * part that plays is written as per-frame linear keyframes.
 */
export function slotKeyframes(bindings: Binding[], lastFrame: number): Keyframe[] {
  const sorted = bindings
    .map((b, i) => ({ b, i }))
    .sort((x, y) => x.b.start - y.b.start || x.i - y.i)
    .map((x) => x.b);
  // For equal starts only the last listed binding ever governs.
  const governing = sorted.filter((b, i) => i === sorted.length - 1 || sorted[i + 1].start !== b.start);
  const keys: Keyframe[] = [];
  const push = (frame: number, value: number, ease?: Keyframe["ease"]) => {
    const last = keys[keys.length - 1];
    if (last && frame <= last.frame) return;
    keys.push(ease ? { frame, value, ease } : { frame, value });
  };
  // Before any binding starts the compiler holds the first binding's start value.
  const first = governing[0];
  if (first.start > 0 && first.start <= lastFrame && sorted[0].clip.from !== first.clip.from) push(first.start - 1, sorted[0].clip.from, "hold");
  for (let i = 0; i < governing.length; i++) {
    const b = governing[i];
    if (b.start > lastFrame) break;
    const nextBinding = governing[i + 1];
    const nextStart = nextBinding ? nextBinding.start : Number.POSITIVE_INFINITY;
    // The first frame this binding no longer decides (the next binding, or the stage's hold).
    const stop = Math.min(nextStart, lastFrame + 1);
    const ease = irEase(b.clip.easing);
    if (b.end < stop) {
      // It plays out: its eased segment, then its end value held until the next binding.
      push(b.start, b.clip.from, ease);
      push(b.end, b.clip.to, "hold");
    } else if (b.end === nextStart && nextStart <= lastFrame && nextBinding.clip.from === b.clip.to) {
      // An adjacent clip continues from this one's end value: its own keyframe closes this segment exactly.
      push(b.start, b.clip.from, ease);
    } else if (ease === "linear" || ease === "hold") {
      // Cut by the stage hold or a snapping clip: a straight or held segment ends exactly at its last value.
      const lastPlayed = stop - 1;
      push(b.start, b.clip.from, ease === "hold" ? "hold" : "linear");
      if (lastPlayed > b.start) push(lastPlayed, bindingValue(b, lastPlayed), "hold");
    } else {
      // An eased segment cut short: per-frame values over the part that plays, then held.
      for (let f = b.start; f < stop; f++) push(f, bindingValue(b, f), f === stop - 1 ? "hold" : "linear");
    }
  }
  if (keys.length === 0) return [{ frame: 0, value: sorted[0].clip.from }];
  delete keys[keys.length - 1].ease;
  return keys;
}

/** The IR element tracks of one asset's animation timeline, up to `lastFrame`. */
export function elementTracks(asset: EnvironmentAsset, lastFrame: number) {
  const clips = asset.animation?.clips ?? [];
  const slots = new Map<string, { target: string; slot: string; bindings: Binding[] }>();
  const origins = new Map<string, { x: number; y: number }>();
  for (const clip of clips) {
    clip.targets.forEach((target, i) => {
      if (clip.origin) origins.set(target, clip.origin);
      const start = clip.startFrame + (clip.staggerFrames ?? 0) * i;
      const binding = { clip, start, end: start + clip.durationFrames };
      for (const slot of clip.property === "scale" ? ["scaleX", "scaleY"] : [clip.property]) {
        const key = `${target}\u0000${slot}`;
        const entry = slots.get(key) ?? { target, slot, bindings: [] };
        entry.bindings.push(binding);
        slots.set(key, entry);
      }
    });
  }
  return [...slots.values()].map(({ target, slot, bindings }) => {
    const origin = origins.get(target);
    const takesOrigin = slot === "scaleX" || slot === "scaleY" || slot === "rotate";
    const property = ELEMENT_PROPERTIES.find((p) => p === slot);
    if (!property) throw new Error(`asset ${asset.assetId}: clip property ${slot} has no Render IR element property`);
    return {
      target,
      property,
      ...(origin && takesOrigin ? { origin: { x: origin.x, y: origin.y } } : {}),
      keyframes: slotKeyframes(bindings, lastFrame),
    };
  });
}

/** Exposed for tests: an IR track's value at a frame, with the R2 evaluator's semantics for the eases the emitter writes. */
export function sampleTrack(keys: Keyframe[], frame: number): number {
  if (frame <= keys[0].frame) return keys[0].value;
  const lastKey = keys[keys.length - 1];
  if (frame >= lastKey.frame) return lastKey.value;
  let i = 0;
  while (keys[i + 1].frame <= frame) i++;
  const a = keys[i];
  const b = keys[i + 1];
  const t = (frame - a.frame) / (b.frame - a.frame);
  const ease = a.ease === "spline" ? "linear" : a.ease;
  return a.value + (b.value - a.value) * applySvgEasing(ease as SvgEasing, t);
}

