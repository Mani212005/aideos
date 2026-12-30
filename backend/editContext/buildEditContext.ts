/**
 * File Description: Assembles the compact EditContext an AI edit request will be planned against
 * (Phase 2): the transcript with word timings, filler and silence spans, the current timeline
 * state, and film metadata. Pure and synchronous so the planner prompt is built from one
 * fully-formed, testable object rather than re-deriving state ad hoc at request time.
 * Inputs and outputs: film, transcript words, and silence/filler spans -> assembled EditContext data structure.
 * Used by: backend/editContext/editContext.test.ts, backend/mcp/editTools.ts.
 */

import type { LayeredFilm } from "../../src/dl/layeredSchema";
import type { CaptionPlacementByFormat, ThemeConfig } from "../../src/dl/schema";
import type { TranscribedWord } from "../transcribe";
import type { FillerSpan } from "./detectFillers";
import type { SilenceWindow } from "./detectSilences";

export interface EditContextLaneSummary {
  id: string;
  label: string;
  number: number;
  hidden: boolean;
  muted: boolean;
  locked: boolean;
}

export interface EditContextClipSummary {
  id: string;
  kind: string;
  layerId: string;
  position: number;
  start: number;
  end: number;
  speed?: number;
  linkedClipId?: string | null;
  captionShot?: { id: string; captionPlacement?: CaptionPlacementByFormat };
}

export type FilmBackgroundSource = "drawn" | "cinema" | "footage";

export interface EditContextMeta {
  fps: number;
  format?: "long" | "reel";
  durationSec?: number;
  accent?: string;
  theme?: ThemeConfig;
  captionPlacement?: CaptionPlacementByFormat;
  /** Present when film.theme does not control this film's background (drawn scene, Cinema manifest, or full-bleed footage). */
  backgroundSource?: FilmBackgroundSource;
}

export interface EditContext {
  /** Full transcript, one entry per spoken word with its time on the timeline. */
  transcript: TranscribedWord[];
  /** The same words at their times in the recording, from which a program of several steps finds them again after each step. */
  recording?: TranscribedWord[];
  fillers: FillerSpan[];
  silences: SilenceWindow[];
  lanes: EditContextLaneSummary[];
  clips: EditContextClipSummary[];
  meta: EditContextMeta;
}

/**
 * Builds the context object an edit planner reasons over: everything it needs to know about the
 * spoken transcript, the detected fillers and dead air, and the current timeline, in one place.
 */
export function buildEditContext(
  layeredFilm: LayeredFilm,
  transcript: TranscribedWord[],
  fillers: FillerSpan[],
  silences: SilenceWindow[],
  meta: EditContextMeta,
  recording?: TranscribedWord[],
): EditContext {
  const lanes: EditContextLaneSummary[] = layeredFilm.layers.map((layer) => ({
    id: layer.id,
    label: layer.label,
    number: layer.number,
    hidden: layer.hidden,
    muted: layer.muted,
    locked: layer.locked,
  }));

  const clips: EditContextClipSummary[] = layeredFilm.clips.map((clip) => ({
    id: clip.id,
    kind: clip.kind,
    layerId: clip.layerId,
    position: clip.position,
    start: clip.start,
    end: clip.end,
    ...(clip.kind === "audio" && clip.payload.speed ? { speed: clip.payload.speed } : {}),
    ...(clip.kind === "animation" && "shotId" in clip.payload ? { captionShot: { id: clip.payload.shotId, captionPlacement: "captionPlacement" in clip.payload ? clip.payload.captionPlacement : undefined } } : {}),
    ...(clip.linkedClipId ? { linkedClipId: clip.linkedClipId } : {}),
  }));

  return { transcript, ...(recording ? { recording } : {}), fillers, silences, lanes, clips, meta: { ...meta, ...(layeredFilm.captionPlacement ? { captionPlacement: layeredFilm.captionPlacement } : {}) } };
}
