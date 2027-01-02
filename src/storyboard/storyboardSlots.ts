/**
 * File Description: Pure browser-safe layout and plain-error helpers for the storyboard sheet: places saved frames at their true 1-based numbers for any board size (6, 10, 16, 30, or old one-per-scene boards), fills missing positions with planned moments and their spoken words, guarantees no number appears twice, selects the one style reference picture, and turns raw technical/model errors into one plain sentence.
 * Inputs and outputs: storyboard state, saved frames, planned count, planned moments, working flag, or raw error text -> ordered StoryboardSlot array, missing order numbers, style frame id, range strings, and plain error sentence.
 * Used by: backend/storyboard/storyboardStore.ts, backend/team/storyboardStop.ts, backend/server/routes/storyboard.ts, editor/src/components/storyboard/StoryboardView.tsx, backend/storyboard/storyboard.test.ts.
 */

import type {
  StoryboardFormat,
  StoryboardFrame,
  StoryboardPlannedScene,
  StoryboardSlot,
  StoryboardState,
} from "./storyboardTypes";

/** Upper safety bound on generated empty slots so corrupt files cannot exhaust memory. */
const MAX_DISPLAY_SLOTS = 200;

interface BuildStoryboardSlotsInput {
  state: StoryboardState;
  frames: readonly StoryboardFrame[];
  plannedCount?: number;
  plannedScenes?: readonly StoryboardPlannedScene[];
  working?: boolean;
}

/** Builds ordered storyboard slots with no duplicate numbers and empty places sitting at their true numbers. */
export function buildStoryboardSlots({
  state,
  frames,
  plannedCount,
  plannedScenes = [],
  working = false,
}: BuildStoryboardSlotsInput): StoryboardSlot[] {
  const byOrder = new Map<number, StoryboardFrame>();
  let maxFrameOrder = 0;
  for (const frame of frames) {
    if (!Number.isInteger(frame.order) || frame.order < 1 || frame.order > MAX_DISPLAY_SLOTS) continue;
    byOrder.set(frame.order, frame);
    if (frame.order > maxFrameOrder) maxFrameOrder = frame.order;
  }

  // Finalized or ready-to-review sheets show their saved frames in strict order without empty gaps.
  if (state === "review" || state === "approved" || state === "skipped") {
    return [...byOrder.entries()]
      .sort(([a], [b]) => a - b)
      .map(([order, frame]) => ({ kind: "frame", order, frame }));
  }

  const plannedByOrder = new Map<number, StoryboardPlannedScene>();
  let maxPlannedOrder = 0;
  for (const scene of plannedScenes) {
    if (!Number.isInteger(scene.order) || scene.order < 1 || scene.order > MAX_DISPLAY_SLOTS) continue;
    plannedByOrder.set(scene.order, scene);
    if (scene.order > maxPlannedOrder) maxPlannedOrder = scene.order;
  }

  const explicitPlanned =
    typeof plannedCount === "number" && Number.isInteger(plannedCount) && plannedCount > 0
      ? Math.min(MAX_DISPLAY_SLOTS, plannedCount)
      : 0;
  let totalSlots = explicitPlanned > 0
    ? Math.max(maxFrameOrder, explicitPlanned)
    : Math.max(maxFrameOrder, maxPlannedOrder);
  if (totalSlots === 0 && working && (state === "drawing" || state === "idle")) {
    totalSlots = 4;
  }
  totalSlots = Math.min(MAX_DISPLAY_SLOTS, totalSlots);

  const slots: StoryboardSlot[] = [];
  for (let order = 1; order <= totalSlots; order++) {
    const frame = byOrder.get(order);
    if (frame) {
      slots.push({ kind: "frame", order, frame });
      continue;
    }
    const planned = plannedByOrder.get(order);
    slots.push({
      kind: "empty",
      order,
      scriptLine: planned?.scriptLine ?? "",
      ...(planned ? { fromSec: planned.fromSec, toSec: planned.toSec } : {}),
    });
  }
  return slots;
}

/** Returns the 1-based numbers of empty slots in ascending order. */
export function missingStoryboardOrders(slots: readonly StoryboardSlot[]): number[] {
  const missing: number[] = [];
  for (const slot of slots) {
    if (slot.kind === "empty") missing.push(slot.order);
  }
  return missing;
}

/** Picks the single finished style picture that fixes characters and look, or null when only owner pictures exist. */
export function styleReferenceFrameId(frames: readonly StoryboardFrame[]): string | null {
  const explicit = frames.find((frame) => frame.styleReference === true);
  if (explicit) return explicit.id;
  const firstDrawn = [...frames]
    .sort((a, b) => a.order - b.order)
    .find((frame) => frame.source === "drawn");
  return firstDrawn?.id ?? null;
}

/** Formats sorted positive integers compactly (for example [1,2,3,4,7,8] -> "1-4, 7-8", [9,10,15,16] -> "9, 10, 15, 16"). */
export function formatOrderRanges(orders: readonly number[]): string {
  const sorted = [...new Set(orders.filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  if (sorted.length === 0) return "";
  const parts: string[] = [];
  let start = sorted[0];
  let end = sorted[0];
  const push = () => {
    if (end - start >= 2) parts.push(`${start}-${end}`);
    else if (end > start) parts.push(`${start}, ${end}`);
    else parts.push(`${start}`);
  };
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === end + 1) {
      end = sorted[i];
    } else {
      push();
      start = sorted[i];
      end = sorted[i];
    }
  }
  push();
  return parts.join(", ");
}

const TECHNICAL_OR_MODEL_NOISE =
  /\b(aideos_[a-z_]+|zod|schema|stack|exception|typeerror|syntaxerror|enoent|eacces|http\s+\d{3}|clobbering|wave\s+\d+|i'll|i will|let me|json|viewbox|svg)\b|[{}[\]<>`]|\/[a-z0-9_.-]+\/[a-z0-9_.-]+/i;

/** Turns any raw model note, timeout, or schema error into one short plain sentence. */
export function plainStoryboardError(raw?: string): string {
  const cleaned = (raw ?? "").trim();
  if (!cleaned) return "Drawing stopped before all pictures were finished.";

  const lower = cleaned.toLowerCase();
  if (lower.includes("studio was closed") || lower.includes("studio was restarted") || lower.includes("studio closed")) {
    return "The Studio closed before drawing finished.";
  }
  if (lower.includes("enospc") || lower.includes("disk") && (lower.includes("full") || lower.includes("space") || lower.includes("room"))) {
    return "The disk ran out of space before drawing finished.";
  }
  if (lower.includes("time limit") || lower.includes("timed out") || lower.includes("timeout") || lower.includes("went silent") || lower.includes("stopped responding")) {
    return "The maker stopped responding before drawing finished.";
  }
  if (lower.includes("allowance") || lower.includes("quota") || lower.includes("rate limit") || lower.includes("credit") || lower.includes("signed out") || lower.includes("no maker") || lower.includes("not connected") || lower.includes("not ticked")) {
    return "The maker could not keep going right now.";
  }
  if (lower.includes("stopped") || lower.includes("cancelled") || lower.includes("canceled") || lower.includes("aborted")) {
    return "Drawing was stopped before all pictures were finished.";
  }
  if (cleaned.includes("\n") || cleaned.length > 140 || TECHNICAL_OR_MODEL_NOISE.test(cleaned)) {
    return "Drawing stopped before all pictures were finished.";
  }
  return cleaned.endsWith(".") || cleaned.endsWith("!") || cleaned.endsWith("?") ? cleaned : `${cleaned}.`;
}

/** How long a drawing/revising pass can go without saving a picture before warning the owner plainly. */
export const STORYBOARD_STALL_NOTICE_MS = 90_000;

/** Returns a plain warning when a model has gone quiet while drawing without saving a picture, else null. */
export function storyboardStallNotice(input: {
  state: StoryboardState;
  working: boolean;
  updatedAt?: string;
  nowMs: number;
  safeCount: number;
  totalPlanned: number;
  thresholdMs?: number;
}): string | null {
  if (!input.working) return null;
  if (input.state !== "drawing" && input.state !== "revising") return null;
  if (!input.updatedAt) return null;
  const lastMs = Date.parse(input.updatedAt);
  if (!Number.isFinite(lastMs)) return null;
  const elapsedMs = input.nowMs - lastMs;
  const threshold = input.thresholdMs ?? STORYBOARD_STALL_NOTICE_MS;
  if (elapsedMs < threshold) return null;

  const mins = Math.floor(elapsedMs / 60_000);
  const quietFor = mins <= 1 ? "over a minute" : `${mins} minutes`;
  if (input.safeCount <= 0) {
    return `The model has not drawn a picture yet (quiet for ${quietFor}). You can keep waiting, press Stop, or switch models in the chat.`;
  }
  const safeText =
    input.totalPlanned > input.safeCount
      ? `${input.safeCount} of ${input.totalPlanned} pictures are safe.`
      : `${input.safeCount} ${input.safeCount === 1 ? "picture is" : "pictures are"} safe.`;
  return `No new picture has arrived for ${quietFor}. ${safeText} You can keep waiting, press Stop, or switch models in the chat.`;
}

export interface StoryboardBadgeInput {
  format: StoryboardFormat;
  state: StoryboardState;
  round: number;
  frames: readonly { id: string }[];
  error?: string;
  stale?: { changed: boolean };
}

/** Stable key for meaningful storyboard updates shown to the owner on the Storyboard tab mark. */
export function storyboardChangeKey(stop: StoryboardBadgeInput | null | undefined): string | null {
  if (!stop) return null;
  if (stop.state === "idle" && stop.frames.length === 0 && !stop.stale?.changed && !stop.error) {
    return null;
  }
  return `${stop.format}:${stop.state}:r${stop.round}:f${stop.frames.length}:${stop.stale?.changed ? "stale" : "ok"}:${stop.error ?? ""}`;
}

/**
 * Initial seen-key when opening a film: already-approved or skipped boards start quietly without a new-item mark
 * unless they are stale, whereas active drawing, review, or stopped boards show the quiet mark until visited.
 */
export function storyboardInitiallySeenKey(stop: StoryboardBadgeInput | null | undefined): string | null {
  if (!stop) return null;
  if ((stop.state === "approved" || stop.state === "skipped") && !stop.stale?.changed) {
    return storyboardChangeKey(stop);
  }
  return null;
}

/** True when the Storyboard tab should show its quiet new-item mark while the owner is on another tab. */
export function hasNewStoryboardActivity(
  stop: StoryboardBadgeInput | null | undefined,
  seenKey: string | null,
  onStoryboardTab: boolean,
): boolean {
  if (onStoryboardTab) return false;
  const current = storyboardChangeKey(stop);
  if (!current) return false;
  return current !== seenKey;
}
