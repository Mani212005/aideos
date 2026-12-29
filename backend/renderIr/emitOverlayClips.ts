/**
 * File Description: The editor's standalone overlay clips in the Render IR emitter (native Phase 2 step P2.7b). Film.tsx's
 * `OverlayLayer` draws each `film.overlayClips` entry above the stage (under the chapter rail, the end card and the captions), in
 * its own Sequence, at its opacity, inside the end card's freeze and push: an image overlay is an `<img>` fitted inside 60% of the
 * frame on each axis (`object-fit: contain`, its natural aspect), scaled by its payload's `scale` about its centre, centred on its
 * fractional `x`, `y` point or, without one, centred across the frame with its bottom at 90% of the height. An image overlay
 * becomes an `/11` image node in the overlay, over its pinned file. A text overlay sits in the same box: a headline (TextReveal) or a
 * caption-size label, and a standalone subtitle cue as that label; the emitter lays its text out (`text`, given by the caller).
 * Lower-third cards and kicker- and body-size text are listed as not drawn natively yet. Pure functions; each image's bytes are
 * read by the caller.
 * Inputs and outputs: a film, a format, its delivery numbers and an image prober -> the overlay group, its image assets and package
 * files, and the reasons a film's overlay clips are not drawn natively yet.
 * Used by: backend/renderIr/emit.ts (build), backend/renderIr/emitSupport.ts (nativeSupport), backend/renderIr/emitTextReveal.ts (the text overlay's box), backend/renderIr/emitTypes.ts (the prober type).
 */

import type { Film, OverlayClip } from "../../src/dl/schema";
import { filmLaneState, layerIdForOverlayKind } from "../../src/dl/convertFilm";
import { linearKeyframes } from "./irValues";
import type { ImageFacts } from "./imageFacts";
import type { Asset, Node } from "./schema";

/** What the emitter needs to know about an image overlay's file, read by the caller (backend/nativeRenderer.ts `probeImage`). */
export interface ImageProbe {
  /** The file's sha256, the pin the renderer checks. */
  sha256: string;
  /** Its format and pixel size, or why it is not drawn natively. */
  facts: ImageFacts;
}

/** Reads an image by its repo-relative path. */
export type ImageProber = (repoRelative: string) => ImageProbe;

/** Raised when an overlay image cannot be drawn natively (the render is refused with the reason). */
export type OverlayRefusal = (reasons: string[]) => Error;

/** Why the film's overlay clips are not drawn natively (empty when every one is), from the film alone. */
export function overlayClipReasons(film: Film): string[] {
  const reasons: string[] = [];
  for (const clip of film.overlayClips ?? []) {
    if (clip.kind !== "text") continue;
    if (clip.payload.lowerThird || clip.payload.subtitle) reasons.push(`overlay clip ${clip.id}: a lower-third overlay card is not drawn natively yet`);
    else if (clip.payload.size === "kicker" || clip.payload.size === "body") reasons.push(`overlay clip ${clip.id}: a ${clip.payload.size}-size text overlay is not drawn natively yet`);
  }
  return reasons;
}

/**
 * The box a text overlay's content is laid out in (Film.tsx `OverlayLayer`'s flex row, `padding: 0 6%`): with an `x` it is
 * centred on the point and as wide as the absolutely placed box can shrink to (from the point to the frame's right edge, less the
 * padding); without one it spans the frame inside the padding. `anchorY` is the content's centre (with a point) or its bottom.
 */
export function overlayTextBox(clip: OverlayClip, width: number, height: number): { x: number; w: number; anchorY: number; centred: boolean } {
  const payload = clip.payload as { x?: number; y?: number };
  if (payload.x !== undefined) {
    const w = width - payload.x * width - 0.12 * width;
    return { x: payload.x * width - w / 2, w, anchorY: (payload.y ?? 0.5) * height, centred: true };
  }
  return { x: 0.06 * width, w: 0.88 * width, anchorY: 0.9 * height, centred: false };
}

/** The package path of an overlay image: by its pinned sha256 and its format, so an image used twice is staged once. */
export function overlayImagePackagePath(sha256: string, format: "png" | "jpeg"): string {
  return `pictures/${sha256}.${format === "png" ? "png" : "jpg"}`;
}

/** The frames an overlay's Sequence shows on, read through the end card's freeze (the story's last frame holds to the end of the video); null when it never shows. */
export function overlaySpan(clip: OverlayClip, fps: number, storyFrames: number, totalFrames: number): { from: number; to: number } | null {
  const from = Math.round(clip.position * fps);
  const end = from + Math.max(1, Math.round((clip.end - clip.start) * fps));
  const storyLast = Math.max(0, storyFrames - 1);
  if (from > storyLast || from >= totalFrames) return null;
  return { from, to: end > storyLast ? totalFrames : Math.min(end, totalFrames) };
}

/**
 * The size Chrome gives an `<img>` with `max-width` and `max-height` in pixels and no other size: its natural size, scaled down
 * (never up) to fit both limits with its aspect kept (CSS 2.1 section 10.4's table for replaced elements).
 */
export function fittedImageSize(naturalW: number, naturalH: number, maxW: number, maxH: number): { w: number; h: number } {
  const fit = Math.min(1, maxW / naturalW, maxH / naturalH);
  if (fit >= 1) return { w: naturalW, h: naturalH };
  return maxW / naturalW <= maxH / naturalH ? { w: maxW, h: (maxW * naturalH) / naturalW } : { w: (maxH * naturalW) / naturalH, h: maxH };
}

/**
 * The overlay clips layer (Film.tsx `OverlayLayer`): one group pushed about the frame centre by the end card's hold scale, holding
 * each overlay in order, at its opacity: an image as an image node centred where Chrome centres the `<img>` and scaled by its
 * payload's `scale`, text as the caller lays it out. Throws the refusal for an image the native renderer does not draw. Null when
 * no overlay shows.
 */
export function overlayClipLayer(input: {
  film: Film;
  format: "long" | "reel";
  width: number;
  height: number;
  fps: number;
  storyFrames: number;
  totalFrames: number;
  holdScale: (frame: number) => number;
  probe: ImageProber;
  /** Lays out a text or subtitle overlay's content in frame pixels (its entrance keyed in film frames from the overlay's first). */
  text: (clip: Extract<OverlayClip, { kind: "text" | "subtitle" }>, id: string, span: { from: number; to: number }) => Node[];
  resolvePath: (repoRelative: string) => string;
  refuse: OverlayRefusal;
}): { node: Node; assets: Asset[]; files: Array<{ path: string; from: string }> } | null {
  const { film, width, height } = input;
  const lanes = filmLaneState(film);
  const assets: Asset[] = [];
  const files: Array<{ path: string; from: string }> = [];
  const children: Node[] = [];
  (film.overlayClips ?? []).forEach((clip, i) => {
    if (lanes.isHidden(clip.layerId ?? layerIdForOverlayKind(clip.kind))) return;
    const span = overlaySpan(clip, input.fps, input.storyFrames, input.totalFrames);
    if (!span) return;
    const opacity = clip.opacity ?? 1;
    const group = (content: Node[]): Node => ({
      kind: "group", id: `overlay-clip-${i}`, visible: { fromFrame: span.from, toFrame: span.to }, x: 0, y: 0, scale: 1, rotation: 0, tracks: [],
      ...(opacity !== 1 ? { opacity } : {}),
      children: content,
    });
    if (clip.kind !== "image") {
      children.push(group(input.text(clip, `overlay-clip-${i}`, span)));
      return;
    }
    const probe = input.probe(clip.payload.src);
    if (!probe.facts.ok) throw input.refuse([`overlay clip ${clip.id}: its image ${clip.payload.src}: ${probe.facts.reason}`]);
    const { format: kind, width: iw, height: ih } = probe.facts;
    const assetId = `img-overlay-${probe.sha256.slice(0, 16)}`;
    if (!assets.some((a) => a.id === assetId)) {
      const path = overlayImagePackagePath(probe.sha256, kind);
      assets.push({ kind: "image", id: assetId, path, sha256: probe.sha256, width: iw, height: ih });
      files.push({ path, from: input.resolvePath(clip.payload.src) });
    }
    const { w, h } = fittedImageSize(iw, ih, width * 0.6, height * 0.6);
    // With an `x` the box is centred on the point (`translate(-50%, -50%)`, the padding even on both sides, the flex item centred
    // in it even when it overflows); without one it spans the frame, the image centred across it and its bottom at 90%.
    const placed = clip.payload.x !== undefined;
    const cx = placed ? clip.payload.x! * width : width / 2;
    const cy = placed ? (clip.payload.y ?? 0.5) * height : height * 0.9 - h / 2;
    children.push(group([{
      kind: "image", id: `overlay-clip-${i}-image`, asset: assetId, x: cx, y: cy, scale: clip.payload.scale ?? 1, rotation: 0, layer: 0,
      width: w, height: h, element: "image", tracks: [], elementTracks: [],
    }]));
  });
  if (children.length === 0) return null;
  const s = input.holdScale;
  const last = input.totalFrames - 1;
  return {
    node: {
      kind: "group", id: "overlay-clips", x: 0, y: 0, scale: 1, rotation: 0,
      tracks: [
        { property: "scale", keyframes: linearKeyframes(s, 0, last) },
        { property: "x", keyframes: linearKeyframes((f) => (width / 2) * (1 - s(f)), 0, last) },
        { property: "y", keyframes: linearKeyframes((f) => (height / 2) * (1 - s(f)), 0, last) },
      ],
      children,
    },
    assets,
    files,
  };
}
