/**
 * File Description: Text tab of the Cinema Shot Inspector: caption height readout with reset and editable list of caption lines in the shot.
 * Inputs and outputs: Shot captions, active caption index, height/danger status, draft state, and edit callbacks -> Text tab controls.
 * Used by: editor/src/components/cinema/CinemaShotInspector.tsx.
 */

import type { CinemaProjectSnapshot } from "../../../../backend/preview/cinemaPreview";
import { cn } from "../ui";
import { CinemaCaptionInput } from "./CinemaCaptionInput";
import { CINEMA_FOCUS_RING, type CaptionDraft } from "./cinemaInspectorShared";

type ResolvedCaption = NonNullable<CinemaProjectSnapshot["timeline"]>["captions"][number];

interface CinemaTextTabProps {
  shotCaptions: ResolvedCaption[];
  activeCapIdx: number;
  liveCaptionY: number;
  committedCaptionY: number;
  defaultCaptionY: number;
  activeCaptionDanger: boolean;
  readOnly: boolean;
  draftCaption: CaptionDraft | null;
  onResetCaptionY: () => void;
  onSelectCaption: (index: number) => void;
  onDraftCaptionChange: (draft: CaptionDraft | null) => void;
  onCommitCaption: (captionId: string, originalText: string, nextText: string) => void;
}

// Text tab controls: caption height readout, reset action, and per-line inline caption inputs.
export function CinemaTextTab({
  shotCaptions,
  activeCapIdx,
  liveCaptionY,
  committedCaptionY,
  defaultCaptionY,
  activeCaptionDanger,
  readOnly,
  draftCaption,
  onResetCaptionY,
  onSelectCaption,
  onDraftCaptionChange,
  onCommitCaption,
}: CinemaTextTabProps) {
  if (shotCaptions.length === 0) {
    return <p className="m-0 text-[12px] text-ink-soft">No captions in this shot.</p>;
  }

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-medium text-ink-soft">Caption height</span>
        <div className="flex items-center gap-2">
          <span
            data-testid="cinema-text-height-readout"
            className={cn(
              "font-mono text-[11px] tabular-nums",
              activeCaptionDanger ? "font-semibold text-danger-text" : "text-ink",
            )}
          >
            {liveCaptionY}px
          </span>
          {committedCaptionY !== defaultCaptionY && !readOnly ? (
            <button
              type="button"
              onClick={onResetCaptionY}
              className={cn(
                "inline-flex h-5 items-center rounded border border-line bg-paper-2 px-1.5 font-mono text-[10px] text-ink-soft hover:bg-sunken hover:text-ink",
                CINEMA_FOCUS_RING,
              )}
            >
              Reset
            </button>
          ) : null}
        </div>
      </div>
      <p className="m-0 text-[11px] text-ink-soft">
        Drag grip on picture or use arrow keys.
      </p>

      <div className="flex flex-col gap-2 pt-0.5">
        {shotCaptions.map((cap, idx) => {
          const isCurrent = idx === activeCapIdx;
          return (
            <div key={cap.id} className="flex flex-col gap-1">
              <label
                htmlFor={`cinema-cap-line-${cap.id}`}
                className="font-mono text-[10px] text-ink-soft tabular-nums"
              >
                {shotCaptions.length > 1 ? `Line ${idx + 1} \u00b7 ` : ""}
                {cap.startSec.toFixed(2)}s - {cap.endSec.toFixed(2)}s
              </label>
              <CinemaCaptionInput
                id={`cinema-cap-line-${cap.id}`}
                captionId={cap.id}
                savedText={cap.text}
                draftCaption={draftCaption}
                disabled={readOnly}
                onFocus={() => onSelectCaption(idx)}
                onDraftChange={onDraftCaptionChange}
                onCommitCaption={onCommitCaption}
                className={cn(
                  "w-full rounded-[5px] border bg-paper-2 px-2 py-1.5 font-sans text-[12.5px] text-ink focus:border-select focus:outline-hidden disabled:cursor-not-allowed disabled:opacity-60",
                  isCurrent ? "border-select/60" : "border-line",
                )}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
