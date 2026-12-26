/**
 * File Description: Lists the scene, camera and major visual events of a film from its own timeline or shot manifest. Pixels are never compared: film grain hides a still shot from a frame difference.
 * Inputs and outputs: a canvas Film and format, or a render's cinema evidence -> visual events in seconds, and the moments they form.
 * Used by: backend/exportGate/facts.ts, backend/exportGate/gate.ts, backend/defaultSoundtrack.ts.
 */

import type { Film } from "../../src/dl/schema";
import { buildTimeline, shotAt } from "../../src/dl/camera";
import { deliveryTimeline, type DeliveryFormat } from "../../src/dl/delivery";
import type { CinemaEvidence } from "../review/cinemaEvidence";
import { filmCameraMoves } from "../review/source";
import { stageContactFrames } from "../stagePerformances";
import { buildCaptionPhrases } from "../../src/dl/captionPhrases";
import { resolveCaptionPlacement } from "../../src/dl/captionPlacement";
import { captionWordsForFilm } from "../../src/dl/captionsParser";
import { GATE_RULES } from "./rules";

/** What kind of change the viewer sees: a new scene, a camera move, an object that enters or travels, a text card or counter, or the end card. */
export type VisualEventKind = "scene" | "camera" | "object" | "card" | "end-card";

export interface VisualEvent {
  timeSec: number;
  kind: VisualEventKind;
}

/** Output sizes the camera is measured in, per format. */
const VIEWPORT = { long: { width: 1920, height: 1080 }, reel: { width: 1080, height: 1920 } } as const;

/** A clip slower than this is drift, not an event. */
const MAX_OBJECT_MOVE_SEC = 2.5;
/** Smallest share of the stage width an object travels to be a major event. */
const MIN_OBJECT_TRAVEL = 0.08;
/** Smallest size change of an object that is a major event. */
const MIN_OBJECT_SCALE = 1.25;
/** Smallest turn of an object, in degrees, that is a major event. */
const MIN_OBJECT_TURN = 45;
/** An object enters or leaves when its opacity crosses this much. */
const MIN_OPACITY_CHANGE = 0.5;

type Clip = NonNullable<NonNullable<Film["scene"]>["props"][number]["animation"]>["clips"][number];

// Whether one animation clip is a change the viewer cannot miss: an object enters, leaves, draws on, travels, grows or turns.
function isMajorClip(clip: Clip, fps: number, assetScale: number, stageWidth: number): boolean {
  if (clip.durationFrames / fps > MAX_OBJECT_MOVE_SEC) return false;
  const change = Math.abs(clip.to - clip.from);
  switch (clip.property) {
    case "opacity": return change >= MIN_OPACITY_CHANGE;
    case "drawOn": return change >= MIN_OPACITY_CHANGE;
    case "translateX":
    case "translateY": return (change * assetScale) / stageWidth >= MIN_OBJECT_TRAVEL;
    case "rotate": return change >= MIN_OBJECT_TURN;
    default: {
      if (!clip.property.startsWith("scale")) return false;
      const [small, large] = [Math.min(clip.from, clip.to), Math.max(clip.from, clip.to)];
      return large > 0 && (small <= 0 || large / small >= MIN_OBJECT_SCALE);
    }
  }
}

// Lists the visual events of a canvas film in one format, end card included.
export function filmEvents(film: Film, format: DeliveryFormat): VisualEvent[] {
  const events: VisualEvent[] = [];
  const fps = film.fps;
  for (const { shot, from } of buildTimeline(film, film.voiceover?.durationSec)) {
    // A cut replaces the picture of a node-graph film; on a scene film's one stage it only starts a chapter.
    if (shot.move === "cut" && !film.scene) events.push({ timeSec: from / fps, kind: "scene" });
    if (shot.blocks.some((block) => block.c !== "Kicker" && block.c !== "Divider")) events.push({ timeSec: from / fps, kind: "card" });
  }
  for (const move of filmCameraMoves(film, VIEWPORT[format]).moves) events.push({ timeSec: move.t, kind: "camera" });
  if (film.scene) {
    for (const asset of [...(film.scene.background ? [film.scene.background] : []), ...film.scene.props]) {
      for (const clip of asset.animation?.clips ?? []) {
        if (isMajorClip(clip, fps, asset.scale, film.scene.sceneSize.w)) events.push({ timeSec: clip.startFrame / fps, kind: "object" });
      }
    }
    for (const frame of stageContactFrames(film.scene)) events.push({ timeSec: frame / fps, kind: "object" });
  }
  for (const clip of film.videoClips ?? []) events.push({ timeSec: clip.position, kind: "scene" });
  const delivery = deliveryTimeline(film, format);
  if (delivery.card) events.push({ timeSec: delivery.card.from / fps, kind: "end-card" });
  return sorted(events);
}

// Lists the visual events a Cinema render recorded in its signed evidence: cuts, ground changes, physical contacts and camera moves.
export function evidenceEvents(evidence: CinemaEvidence): VisualEvent[] {
  return sorted([
    ...evidence.edits.map((edit): VisualEvent => ({ timeSec: edit.timeSec, kind: "scene" })),
    ...(evidence.groundShifts ?? []).map((shift): VisualEvent => ({ timeSec: shift.timeSec, kind: "scene" })),
    ...(evidence.cues ?? []).flatMap((cue): VisualEvent[] =>
      cue.category === "contact" ? [{ timeSec: cue.timeSec, kind: "object" }] : cue.category === "camera" ? [{ timeSec: cue.timeSec, kind: "camera" }] : []),
  ]);
}

// Lists when a new caption phrase appears in a canvas film. Unmeasured text breaks at pauses and punctuation only, so a real 9:16 caption changes at least this often.
export function filmCaptionTimes(film: Film, format: DeliveryFormat): number[] {
  const timeline = buildTimeline(film, film.voiceover?.durationSec);
  const { width, height } = VIEWPORT[format];
  return buildCaptionPhrases({
    words: captionWordsForFilm(film), fps: film.fps, width, format, fontSize: Math.round(Math.min(width, height) * 0.042),
    placementAt: (frame) => resolveCaptionPlacement(film, format, shotAt(timeline, frame)?.shot.id), measure: () => Number.NaN,
  }).map((phrase) => phrase.startFrame / film.fps);
}

// Returns the usual time between two changes of any kind on screen: half of the gaps are longer than this.
export function medianGap(times: readonly number[], endSec: number): number {
  const changes = [0];
  for (const time of [...times].sort((a, b) => a - b)) {
    if (time < endSec && time - changes[changes.length - 1] >= GATE_RULES.pace.sameChangeSec) changes.push(time);
  }
  const gaps = [...changes.slice(1), endSec].map((time, index) => time - changes[index]).sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];
}

// Orders events by time.
function sorted(events: VisualEvent[]): VisualEvent[] {
  return events.sort((a, b) => a.timeSec - b.timeSec);
}

/** Events so close together that the viewer sees one change and one sound covers them. */
export interface VisualMoment {
  timeSec: number;
  kinds: VisualEventKind[];
}

// Joins events into moments, leaving out the opening frame, which is where the film starts and not a change.
export function visualMoments(events: VisualEvent[]): VisualMoment[] {
  const moments: VisualMoment[] = [];
  for (const event of events) {
    if (event.timeSec <= GATE_RULES.opening.openingFrameSec) continue;
    const last = moments[moments.length - 1];
    if (last && event.timeSec - last.timeSec < GATE_RULES.momentSec) last.kinds.push(event.kind);
    else moments.push({ timeSec: event.timeSec, kinds: [event.kind] });
  }
  return moments;
}
