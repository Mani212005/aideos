/**
 * File Description: Shared browser-safe types and constants for the film storyboard step between voice and filming: per-shape wide/tall dimensions, frame status, pinned comments, stale-line notices, and owner approval/skip states.
 * Inputs and outputs: none -> TypeScript types and constants shared by backend storyboard store/routes and editor StoryboardView.
 * Used by: backend/storyboard/storyboardStore.ts, backend/storyboard/svgRaster.ts, backend/team/storyboardStop.ts, backend/server/routes/storyboard.ts, editor/src/state/useStoryboard.ts, editor/src/components/storyboard/StoryboardView.tsx.
 */

export type StoryboardFormat = "long" | "reel";

/** Real still dimensions for each film shape (wide 16:9 and tall 9:16). */
export const STORYBOARD_DIMENSIONS: Record<StoryboardFormat, { width: number; height: number }> = {
  long: { width: 1280, height: 720 },
  reel: { width: 720, height: 1280 },
};

/** Maximum number of frames in one storyboard sheet (usually 6 to 16). */
export const MAX_STORYBOARD_FRAMES = 24;

/** Maximum characters in a single frame comment. */
export const MAX_STORYBOARD_COMMENT_CHARS = 1000;

/** After this many drawing failures the owner is offered "Make the film without a storyboard". */
export const STORYBOARD_SKIP_AFTER_FAILURES = 2;

export type StoryboardState = "idle" | "drawing" | "review" | "revising" | "approved" | "skipped" | "failed";

/** One planned scene from the film's script/voice timing, used to label empty storyboard slots in place. */
export interface StoryboardPlannedScene {
  /** 1-based scene number in the sheet. */
  order: number;
  /** Spoken words for this scene. */
  scriptLine: string;
  /** Start time in seconds. */
  fromSec: number;
  /** End time in seconds. */
  toSec: number;
}

/** One ordered tile on the storyboard sheet: either a saved picture or an empty planned scene. */
export type StoryboardSlot =
  | {
      kind: "frame";
      order: number;
      frame: StoryboardFrame;
    }
  | {
      kind: "empty";
      order: number;
      scriptLine: string;
      fromSec?: number;
      toSec?: number;
    };

/** A normalized point (0..100 percent) pinned on a storyboard picture. */
export interface StoryboardPin {
  x: number;
  y: number;
}

/** One owner comment attached to a storyboard picture. */
interface StoryboardComment {
  text: string;
  pin?: StoryboardPin;
  at: string;
}

/** One picture in a film's storyboard sheet, bound to its script line and time range. */
export interface StoryboardFrame {
  id: string;
  /** 1-based position in the sheet. */
  order: number;
  /** "owner" for pictures uploaded on the Start page ("Yours"), "drawn" for maker SVGs. */
  source: "drawn" | "owner";
  /** The script line or moment this picture illustrates. */
  scriptLine: string;
  /** Start time in seconds (from real voice timing, or script estimate when voice is off). */
  fromSec: number;
  /** End time in seconds. */
  toSec: number;
  /** Safe filename inside storyboard/<format>/frames/ for drawn SVGs. */
  svgFile?: string;
  /** Safe filename for the rendered still (under frames/ for drawn, or storyboard/owner/ for owner). */
  imageFile: string;
  /** SHA-256 hex digest of the stored still bytes (proves untouched frames stay identical byte for byte). */
  sha256: string;
  /** Revision round in which this frame was last drawn (round > 1 marks it "New"). */
  round: number;
  /** True on the one finished style picture that fixes characters and look for the film. */
  styleReference?: boolean;
  /** Optional owner comment requesting a change to this picture. */
  comment?: StoryboardComment;
}

/** Persisted storyboard document at <film>/storyboard/<format>/storyboard.json. */
export interface StoryboardDoc {
  version: 1;
  format: StoryboardFormat;
  state: StoryboardState;
  /** Current revision round (1 for initial draw, incremented on each owner revision request). */
  round: number;
  /** Expected total number of frames while drawing (used for honest progress display). */
  plannedCount?: number;
  /** Frame IDs currently requested for redraw during a revision round; untouched frames are locked. */
  pendingRevisionIds?: string[];
  /** Mark of script.md (or reel/script.md) when this storyboard was drawn or approved. */
  scriptRev: string;
  /** Mark of voice timing (voiceover_words.json or script estimate) when drawn or approved. */
  voiceRev: string;
  /** Number of drawing failures encountered for this format; at >= 2 the owner may skip. */
  failures: number;
  /** Plain failure sentence when state is "failed". */
  error?: string;
  /** ISO timestamp when approved or skipped by the owner. */
  decidedAt?: string;
  updatedAt: string;
  frames: StoryboardFrame[];
}

/** Stale-frame report when script or voice changed after the storyboard was drawn or approved. */
export interface StoryboardStaleInfo {
  /** True when script or voice changed since the storyboard was drawn. */
  changed: boolean;
  /** 1-based picture numbers whose script line or timing no longer fits. */
  frameNumbers: number[];
  /** Frame IDs that no longer fit. */
  frameIds: string[];
  /** Plain-language summary naming which pictures no longer fit. */
  message: string;
}

/** Live storyboard stop status returned to the Studio UI and TeamRunner. */
export interface StoryboardStop {
  format: StoryboardFormat;
  /** True only for new films started after this feature that are not designed or raw-clip films. */
  required: boolean;
  /** What stands before filming: "draw" (not drawn yet), "review" (waiting on owner), "ready" (approved/skipped/bypassed). */
  needs: "draw" | "review" | "ready";
  state: StoryboardState;
  round: number;
  plannedCount?: number;
  /** Planned scenes in order from the script so missing slots sit at their real numbers with their words. */
  plannedScenes?: StoryboardPlannedScene[];
  /** 1-based picture numbers not yet saved (for example [9, 10, 15, 16]). */
  missingOrders?: number[];
  /** True only when a team or chat run is actively drawing right now. */
  working?: boolean;
  /** ISO timestamp of the last storyboard change (used to notice a stalled draw honestly). */
  updatedAt?: string;
  drawnCount: number;
  pendingRevisionIds?: string[];
  failures: number;
  canSkip: boolean;
  error?: string;
  stale?: StoryboardStaleInfo;
  frames: StoryboardFrame[];
}
