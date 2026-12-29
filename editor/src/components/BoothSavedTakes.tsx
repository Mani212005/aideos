/**
 * File Description: Lists the saved Voice Booth takes for the film and Short, marking the ones in use.
 * Inputs and outputs: Film labels, saved takes and attachment controls -> summary and buttons to use a take.
 * Used by: editor/src/components/VoiceBoothModal.tsx.
 */

import { CheckCircle2 } from "lucide-react";
import { Badge, Button } from "./ui";
import type { ProcessedTake, useBoothTakes } from "./useBoothTakes";

interface BoothSavedTakesProps {
  filmName: string;
  primaryScript: string;
  shortScript: string;
  takes: Pick<ReturnType<typeof useBoothTakes>,
    "inUse" | "longTake" | "shortTake" | "processing" | "attachingTakeId" | "attachTake"
  >;
}

export function BoothSavedTakes({ filmName, primaryScript, shortScript, takes }: BoothSavedTakesProps) {
  const { inUse, longTake, shortTake, processing, attachingTakeId, attachTake } = takes;
  return (
    <div className="flex flex-col items-center gap-4 py-8 text-center">
      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-success/15 text-success">
        <CheckCircle2 className="h-7 w-7" />
      </span>
      <h3 className="font-title text-xl font-semibold text-ink">Takes saved</h3>
      <p className="max-w-md text-sm text-ink-soft">
        Every take is kept under its own name in {filmName}. Only takes marked "In use" below are the film's narration now.
      </p>
      <div className="mt-2 flex flex-col items-center gap-2">
        {[inUse.long, longTake, inUse.short, shortTake]
          .filter((take, i, all): take is ProcessedTake => take !== null && all.findIndex((t) => t?.takeId === take.takeId) === i)
          .map((take) => {
            const takeInUse = inUse[take.takeKind]?.takeId === take.takeId;
            return (
              <div key={take.takeId} className="flex flex-wrap items-center justify-center gap-2">
                <Badge tone={takeInUse ? "success" : "quiet"}>
                  {take.takeKind === "long" ? primaryScript : shortScript}: {take.metrics.masterDurationSec}s ({take.metrics.integratedLufs} LUFS)
                </Badge>
                {takeInUse ? (
                  <Badge tone="success">In use by {filmName}</Badge>
                ) : (
                  <>
                    <Badge tone="quiet">Not in use</Badge>
                    <Button
                      size="sm"
                      tone="ghost"
                      disabled={processing || attachingTakeId !== null}
                      onClick={() => void attachTake(take)}
                    >
                      Use for {filmName}
                    </Button>
                  </>
                )}
              </div>
            );
          })}
      </div>
    </div>
  );
}
