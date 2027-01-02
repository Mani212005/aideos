/**
 * File Description: Tries processed Voice Booth takes newest-first when the owner says in chat that they recorded the film, returning a concrete attach, missing-lines, no-takes, or disk-full outcome.
 * Inputs and outputs: film id and optional recogniser/aligner -> RecordedAnswerOutcome.
 * Used by: backend/team/routes.ts, backend/team/studioTeam.ts, and backend/team/recordedAnswer.test.ts.
 */

import { attachVoiceBoothTake } from "../audio/voiceBooth/attachTake";
import type { VoiceBoothAligner } from "../audio/voiceBooth/boothTypes";
import type { BoothChild } from "../audio/voiceBooth/childRun";
import { recordedTakes } from "../audio/voiceBooth/recordedTakes";
import type { LineToRecord } from "../ownVoice";
import { packageDir } from "../pipeline/filmStore";
import { DISK_FULL_MESSAGE, isDiskFullError, type RecordedAnswerOutcome } from "./recordedIntent";

const RAW_APPROVAL_MESSAGE =
  "Your recording is saved, not processed yet. Listen to it below and choose Use this take or Record again.";

/**
 * Tries to attach a usable unattached recording for `filmId`, checking newest takes first.
 * Never processes or attaches a raw take that the owner has not allowed to process yet.
 * If the newest take is incomplete, checks earlier processed takes for a complete recording before reporting missing lines.
 */
export async function tryUseRecordedTake(
  filmId: string,
  opts: { recogniser?: BoothChild; align?: VoiceBoothAligner; kind?: "long" | "short" } = {},
): Promise<RecordedAnswerOutcome> {
  const takes = recordedTakes(packageDir(filmId)).filter(({ id }) => !opts.kind || id.startsWith(`${opts.kind}-`));
  if (takes.length === 0) return { status: "no_takes" };

  if (takes[0].raw) {
    return { status: "needs_approval", takeId: takes[0].id, message: RAW_APPROVAL_MESSAGE };
  }

  let bestMissing: { takeId: string; linesToRecord: LineToRecord[]; message: string } | null = null;
  let lastNeedsAction: { takeId: string; message: string } | null = null;

  for (const take of takes) {
    if (take.raw) continue;
    try {
      const attached = await attachVoiceBoothTake({
        filmId,
        takeId: take.id,
        asSpoken: true,
        onlyScript: true,
        ...(opts.recogniser ? { recogniser: opts.recogniser } : {}),
        ...(opts.align ? { align: opts.align } : {}),
      });
      if (!attached.linesToRecord?.length && attached.captions.status !== "waiting") {
        return { status: "attached", takeId: take.id, attached };
      }
      if (attached.linesToRecord?.length) {
        if (!bestMissing || attached.linesToRecord.length < bestMissing.linesToRecord.length) {
          bestMissing = { takeId: take.id, linesToRecord: attached.linesToRecord, message: attached.captions.message };
        }
      } else {
        lastNeedsAction ??= { takeId: take.id, message: attached.captions.message };
      }
    } catch (error) {
      if (isDiskFullError(error)) {
        return { status: "disk_full", message: DISK_FULL_MESSAGE };
      }
      lastNeedsAction ??= { takeId: take.id, message: error instanceof Error ? error.message : String(error) };
    }
  }

  if (bestMissing) return { status: "missing_lines", ...bestMissing };
  const waitingRaw = takes.find((take) => take.raw);
  if (waitingRaw) return { status: "needs_approval", takeId: waitingRaw.id, message: RAW_APPROVAL_MESSAGE };
  if (lastNeedsAction) return { status: "needs_action", ...lastNeedsAction };
  return { status: "no_takes" };
}

/** Uses a waiting recording of one shape of a film, and says whether that shape now speaks with it. */
export async function shapeTakeOf(filmId: string, shape: "long" | "reel", opts: { recogniser?: BoothChild; align?: VoiceBoothAligner } = {}): Promise<boolean> {
  return (await tryUseRecordedTake(filmId, { ...opts, kind: shape === "reel" ? "short" : "long" })).status === "attached";
}
