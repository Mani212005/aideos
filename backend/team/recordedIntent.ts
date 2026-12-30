/**
 * File Description: Pure detection helpers and outcome types for owner chat messages saying a voice recording is ready and for local disk-full errors. Kept free of audio/attach imports so TeamRunner stays free of import cycles.
 * Inputs and outputs: owner chat text or an error value -> boolean classification and RecordedAnswerOutcome type.
 * Used by: backend/team/recordedAnswer.ts, backend/team/teamRunner.ts, backend/team/routes.ts, and backend/team/recordedAnswer.test.ts.
 */

import type { VoiceBoothAttachResult } from "../audio/voiceBooth/boothTypes";
import type { LineToRecord } from "../ownVoice";

/** Plain actionable sentence returned whenever local storage runs out of space. */
export const DISK_FULL_MESSAGE = "Your disk is full. Free up disk space, then try again.";

/** Phrases that mean the owner wants to change words or re-record rather than use an existing take. */
const REJECT_RECORDING = /\b(?:don'?t use|do not use|record again|re-?record|retake|new take|rewrite|shorten|change (?:the |line )|make it (?:shorter|longer|funnier))\b/i;

/** Phrases that mean the owner has recorded their voice or wants the team to use the recording. */
const RECORDED_CONFIRMATION =
  /\b(?:i(?:'ve| have| already)?\s+recorded|already recorded|voice(?:over)?\s+(?:is\s+)?(?:recorded|done|ready|uploaded)|recording\s+(?:is\s+)?(?:done|ready|finished|there|uploaded)|done recording|finished recording|use (?:my |the )?(?:recording|voice|take)|take (?:my |the )?(?:recording|voice|take)|use it|go ahead with (?:my |the )?(?:recording|voice))\b/i;

/** True when the error indicates the local disk is out of space. */
export function isDiskFullError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  const message = error instanceof Error ? error.message : String(error ?? "");
  return code === "ENOSPC" || /\bENOSPC\b|no space left on device|disk(?: is)? full/i.test(message);
}

/** True when an owner's chat message says they already recorded the film or wants the team to use the recording. */
export function saysRecorded(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.endsWith("?")) return false;
  if (REJECT_RECORDING.test(trimmed)) return false;
  return RECORDED_CONFIRMATION.test(trimmed);
}

export type RecordedAnswerOutcome =
  | { status: "attached"; takeId: string; attached: VoiceBoothAttachResult }
  | { status: "missing_lines"; takeId: string; linesToRecord: LineToRecord[]; message: string }
  | { status: "needs_action"; takeId: string; message: string }
  | { status: "disk_full"; message: string }
  | { status: "no_takes" };
