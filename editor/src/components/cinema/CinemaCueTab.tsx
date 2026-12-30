/**
 * File Description: Cue tab of the Cinema Shot Inspector: word-cue offset slider and nudge controls, fixed-start info, and tactile sound accent gain sliders.
 * Inputs and outputs: Selected shot timing, cue details, shot audio cues, draft state, and commit callbacks -> Cue tab controls.
 * Used by: editor/src/components/cinema/CinemaShotInspector.tsx.
 */

import { Volume2 } from "lucide-react";
import type { CueRef } from "../../../../backend/cinema/schema";
import type { CinemaProjectSnapshot } from "../../../../backend/preview/cinemaPreview";
import { cn } from "../ui";
import { CINEMA_FOCUS_RING } from "./cinemaInspectorShared";
import { formatAudioCueLabel, formatCueShort } from "./cinemaPanelLogic";

type ResolvedTimeline = NonNullable<CinemaProjectSnapshot["timeline"]>;
type ResolvedShot = ResolvedTimeline["shots"][number];
type ResolvedAudioCue = ResolvedTimeline["audioCues"][number];

interface CinemaCueTabProps {
  selectedShot: ResolvedShot;
  isWordCued: boolean;
  displayedCue: CueRef | null;
  wordCueOffset: number;
  shotAudioCues: ResolvedAudioCue[];
  draftAudioGains: Record<string, number>;
  readOnly: boolean;
  onDraftCueOffsetChange: (value: number | null) => void;
  onCommitWordCueOffset: (nextOffsetSec: number) => void;
  onDraftAudioGainChange: (cueId: string, nextVal: number) => void;
  onCommitAudioGain: (cueId: string, originalGain: number, nextGain: number) => void;
}

// Cue tab controls: word-cue offset nudging and per-shot sound accent volume sliders.
export function CinemaCueTab({
  selectedShot,
  isWordCued,
  displayedCue,
  wordCueOffset,
  shotAudioCues,
  draftAudioGains,
  readOnly,
  onDraftCueOffsetChange,
  onCommitWordCueOffset,
  onDraftAudioGainChange,
  onCommitAudioGain,
}: CinemaCueTabProps) {
  return (
    <>
      {isWordCued && displayedCue ? (
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[12px] font-medium text-ink-soft">
              {formatCueShort(displayedCue)}
            </span>
            <span className="shrink-0 font-mono text-[11px] text-ink tabular-nums">
              {selectedShot.startSec.toFixed(2)}s
            </span>
          </div>

          <input
            type="range"
            data-testid="cinema-cue-slider"
            disabled={readOnly}
            min={-1}
            max={1}
            step={0.05}
            value={wordCueOffset}
            aria-label="Cue offset in seconds"
            onChange={(e) => onDraftCueOffsetChange(Number(e.target.value))}
            onPointerUp={(e) => {
              onCommitWordCueOffset(Number(e.currentTarget.value));
              onDraftCueOffsetChange(null);
            }}
            onKeyUp={(e) => {
              onCommitWordCueOffset(Number(e.currentTarget.value));
              onDraftCueOffsetChange(null);
            }}
            className="nb-range w-full disabled:cursor-not-allowed disabled:opacity-50"
          />

          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-ink-soft tabular-nums">
              Length {selectedShot.durationSec.toFixed(2)}s
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="cinema-cue-minus"
                disabled={readOnly || wordCueOffset <= -1}
                onClick={() => onCommitWordCueOffset(wordCueOffset - 0.1)}
                aria-label="Nudge cue 0.10 seconds earlier"
                title="Start 0.10s earlier"
                className={cn(
                  "inline-flex h-6 items-center justify-center rounded-[5px] border border-line bg-paper-2 px-1.5 font-mono text-[11px] font-semibold text-ink hover:bg-sunken disabled:opacity-40",
                  CINEMA_FOCUS_RING,
                )}
              >
                -0.10
              </button>
              <button
                type="button"
                data-testid="cinema-cue-reset"
                disabled={readOnly || Math.abs(wordCueOffset) < 0.005}
                onClick={() => onCommitWordCueOffset(0)}
                aria-label="Reset cue offset"
                title="Reset cue offset to 0.00s"
                className={cn(
                  "inline-flex h-6 items-center justify-center rounded-[5px] border border-line bg-paper-2 px-1.5 font-mono text-[11px] font-semibold text-ink hover:bg-sunken disabled:opacity-40",
                  CINEMA_FOCUS_RING,
                )}
              >
                Reset
              </button>
              <button
                type="button"
                data-testid="cinema-cue-plus"
                disabled={readOnly || wordCueOffset >= 1}
                onClick={() => onCommitWordCueOffset(wordCueOffset + 0.1)}
                aria-label="Nudge cue 0.10 seconds later"
                title="Start 0.10s later"
                className={cn(
                  "inline-flex h-6 items-center justify-center rounded-[5px] border border-line bg-paper-2 px-1.5 font-mono text-[11px] font-semibold text-ink hover:bg-sunken disabled:opacity-40",
                  CINEMA_FOCUS_RING,
                )}
              >
                +0.10
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-ink-soft">
              {displayedCue ? formatCueShort(displayedCue) : "Fixed start"}
            </span>
            <span className="font-mono text-[11px] text-ink tabular-nums">
              {selectedShot.startSec.toFixed(2)}s &middot; {selectedShot.durationSec.toFixed(2)}s
            </span>
          </div>
          <p className="m-0 text-[12px] leading-relaxed text-ink-soft">
            {selectedShot.startSec === 0
              ? "This shot opens the film at 0.00s. Switch to a word-cued shot to nudge its cut."
              : "This shot starts on a fixed cue rather than a spoken word."}
          </p>
        </div>
      )}

      {/* Tactile sound accents bound inside this shot */}
      {shotAudioCues.length > 0 ? (
        <div className="mt-0.5 flex flex-col gap-2 border-t border-line pt-2.5">
          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-ink-soft">
            <Volume2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
            Sound accents
          </span>
          {shotAudioCues.map((cue) => {
            const val = draftAudioGains[cue.id] ?? cue.gain;
            const label = formatAudioCueLabel(cue.id, cue.kind);
            return (
              <div key={cue.id} className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                  <span className="truncate text-ink">
                    {label} <span className="text-ink-soft">{cue.timeSec.toFixed(2)}s</span>
                  </span>
                  <span className="shrink-0 tabular-nums text-ink-soft">{Math.round(val * 100)}%</span>
                </div>
                <input
                  type="range"
                  disabled={readOnly}
                  min={0}
                  max={2}
                  step={0.05}
                  value={val}
                  aria-label={`${label} volume`}
                  onChange={(e) => {
                    onDraftAudioGainChange(cue.id, Number(e.target.value));
                  }}
                  onPointerUp={(e) => {
                    onCommitAudioGain(cue.id, cue.gain, Number(e.currentTarget.value));
                  }}
                  onKeyUp={(e) => {
                    onCommitAudioGain(cue.id, cue.gain, Number(e.currentTarget.value));
                  }}
                  className="nb-range w-full disabled:cursor-not-allowed disabled:opacity-50"
                />
              </div>
            );
          })}
        </div>
      ) : null}
    </>
  );
}
