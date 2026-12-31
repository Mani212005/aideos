/**
 * File Description: Zero-shift Paper Cut audition footer rendered inside the Paper Page's existing footer slot: plays a 3-second window around the selected cut in "As cut" or "As filmed" mode and lets the owner keep or cut it back with one click.
 * Inputs and outputs: RawClipCutlist, selected cut, busy state and toggle/open-film callbacks -> inline 3-second splice audition bar.
 * Used by: editor/src/components/paper/PaperPage.tsx.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Pause, Play, RotateCcw, Scissors } from "lucide-react";
import { shortCutReason, type RawClipCut, type RawClipCutlist } from "../../../../backend/rawClip/cutlist";
import { Spinner } from "../ui";
import { formatClock } from "./paperModel";

interface PaperCutBarProps {
  cutlist: RawClipCutlist;
  selectedCut: RawClipCut | null;
  toggling: boolean;
  onToggleCut: (cutId: string) => void;
  onOpenFilm: () => void;
}

const AUDITION_HALF_SEC = 1.5;

/** Zero-shift footer bar for hearing a cut (3 s window: As cut vs As filmed) and taking it back in one click. */
export function PaperCutBar({ cutlist, selectedCut, toggling, onToggleCut, onOpenFilm }: PaperCutBarProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [mode, setMode] = useState<"cut" | "raw">("cut");
  const [playing, setPlaying] = useState(false);
  const [positionSec, setPositionSec] = useState(0);

  const windowRange = useMemo(() => {
    if (!selectedCut) {
      const dur = mode === "cut" ? cutlist.cleanedDurationSec : cutlist.rawDurationSec;
      return { start: 0, end: Math.max(0.5, dur) };
    }
    if (mode === "raw") {
      return {
        start: Math.max(0, selectedCut.start - AUDITION_HALF_SEC),
        end: Math.min(cutlist.rawDurationSec, selectedCut.end + AUDITION_HALF_SEC),
      };
    }
    return {
      start: Math.max(0, selectedCut.outputSec - AUDITION_HALF_SEC),
      end: Math.min(cutlist.cleanedDurationSec, selectedCut.outputSec + AUDITION_HALF_SEC),
    };
  }, [cutlist.cleanedDurationSec, cutlist.rawDurationSec, mode, selectedCut]);

  const audioSrc = `${mode === "cut" ? cutlist.masterAudioUrl : cutlist.rawAudioUrl}?v=${encodeURIComponent(cutlist.updatedAt)}`;

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.pause();
    setPlaying(false);
    setPositionSec(windowRange.start);
  }, [selectedCut?.id, mode, windowRange.start]);

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el) return;
    if (!el.paused) {
      el.pause();
      return;
    }
    const startAt = Math.min(Math.max(windowRange.start, 0), Math.max(0, (el.duration || windowRange.end) - 0.05));
    el.currentTime = startAt;
    setPositionSec(startAt);
    void el.play().catch(() => setPlaying(false));
  };

  const windowDur = Math.max(0.1, windowRange.end - windowRange.start);
  const progress = Math.max(0, Math.min(1, (positionSec - windowRange.start) / windowDur));

  return (
    <div className="pp-take" data-testid="pp-cut-bar">
      <audio
        ref={audioRef}
        src={audioSrc}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onTimeUpdate={(e) => {
          const cur = e.currentTarget.currentTime;
          setPositionSec(cur);
          if (selectedCut && cur >= windowRange.end) {
            e.currentTarget.pause();
            setPlaying(false);
          }
        }}
      />

      <div className="pp-take-label">
        <strong>{selectedCut ? shortCutReason(selectedCut) : "Rough cut"}</strong>
        <span>{selectedCut ? `${formatClock(selectedCut.start)} in clip` : `${formatClock(cutlist.cleanedDurationSec)} clean`}</span>
      </div>

      <div className="pp-seek">
        <button
          type="button"
          className="pp-play"
          onClick={togglePlay}
          data-testid="pp-cut-play"
          aria-label={playing ? "Pause cut preview" : "Hear cut"}
          title={selectedCut ? "Hear 3 seconds around this cut" : "Play clip"}
        >
          {playing ? <Pause className="h-4 w-4 fill-current" aria-hidden /> : <Play className="h-4 w-4 fill-current" aria-hidden />}
        </button>

        <div className="pp-cut-progress" aria-hidden="true">
          <div className="pp-cut-progress-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>

        <span className="pp-playtime">{formatClock(windowDur)}</span>
      </div>

      <div className="pp-selector" role="group" aria-label="Audition mode">
        <button
          type="button"
          aria-pressed={mode === "cut"}
          onClick={() => setMode("cut")}
          data-testid="pp-cut-mode-cut"
        >
          As cut
        </button>
        <button
          type="button"
          aria-pressed={mode === "raw"}
          onClick={() => setMode("raw")}
          data-testid="pp-cut-mode-raw"
        >
          As filmed
        </button>
      </div>

      <div className="pp-take-actions">
        {selectedCut ? (
          <button
            type="button"
            className="pp-btn"
            disabled={toggling}
            onClick={() => onToggleCut(selectedCut.id)}
            data-testid="pp-cut-toggle"
          >
            {toggling ? <Spinner /> : selectedCut.status === "cut" ? <RotateCcw className="h-4 w-4" aria-hidden /> : <Scissors className="h-4 w-4" aria-hidden />}
            <span>{selectedCut.status === "cut" ? "Keep it" : "Cut it"}</span>
          </button>
        ) : null}

        <button
          type="button"
          className="pp-primary"
          onClick={onOpenFilm}
          data-testid="pp-open-film"
        >
          <span>Open film</span>
          <ArrowRight className="h-4 w-4" aria-hidden />
        </button>
      </div>
    </div>
  );
}
