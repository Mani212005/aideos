/**
 * File Description: Inline take review bar that replaces the Paper Page footer in place (0 px height shift): play/pause, seekable waveform, Raw vs Studio Master switch, Retake, and Use for <film>.
 * Inputs and outputs: Processed take, compare mode, attach status and callbacks -> inline audio player and attach controls.
 * Used by: editor/src/components/paper/PaperPage.tsx.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Pause, Play, RotateCcw, Sparkles } from "lucide-react";
import type { ProcessedTake } from "../useBoothTakes";
import type { VoiceBoothAttachResult } from "../../../../backend/audio/voiceBooth/boothTypes";
import { Spinner } from "../ui";
import { formatClock, padLineNumber } from "./paperModel";

interface PaperTakeBarProps {
  take: Pick<ProcessedTake, "takeId" | "rawUrl" | "masterUrl"> & { metrics: Pick<ProcessedTake["metrics"], "rawDurationSec" | "masterDurationSec"> };
  /** True right after stopping a recording, before the owner allows processing. */
  rawTake?: boolean;
  /** Set for a made voice: there is no recording to polish, and going back drops it. */
  voiceName?: string;
  /** Asked before this voice replaces the owner's own recording. */
  replaceQuestion?: { text: string; onKeep: () => void; onReplace: () => void };
  takeNumber: number;
  filmName: string;
  teamWaits: boolean;
  compareMode: "raw" | "master";
  onCompareMode: (mode: "raw" | "master") => void;
  attaching: boolean;
  attached: VoiceBoothAttachResult | undefined;
  onRetake: () => void;
  onUse: () => void;
  onDone: () => void;
}

const BAR_COUNT = 64;

/** Generates deterministic raw and polished waveform bar heights seeded from take id when audio peaks are loading. */
function seedWaveBars(seed: string): Array<{ raw: number; master: number }> {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const bars: Array<{ raw: number; master: number }> = [];
  for (let i = 0; i < BAR_COUNT; i++) {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    const norm = ((h >>> 0) % 1000) / 1000;
    const env = Math.sin(((i + 0.5) / BAR_COUNT) * Math.PI);
    const raw = Math.round(6 + (0.25 + 0.75 * env) * (0.3 + 0.7 * norm) * 28);
    const master = Math.round(10 + (0.35 + 0.65 * env) * (0.45 + 0.55 * norm) * 24);
    bars.push({ raw, master });
  }
  return bars;
}

/** Inline Take review bar inside the Paper Page's fixed-height footer. */
export function PaperTakeBar({
  take,
  rawTake = false,
  takeNumber,
  voiceName,
  replaceQuestion,
  filmName,
  teamWaits,
  compareMode,
  onCompareMode,
  attaching,
  attached,
  onRetake,
  onUse,
  onDone,
}: PaperTakeBarProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(() =>
    Math.max(0.5, take.metrics.masterDurationSec || take.metrics.rawDurationSec || 1),
  );
  const src = rawTake || compareMode === "raw" ? take.rawUrl : take.masterUrl;
  const bars = useMemo(() => seedWaveBars(take.takeId), [take.takeId]);

  useEffect(() => {
    setDuration(Math.max(0.5, compareMode === "master" ? take.metrics.masterDurationSec : take.metrics.rawDurationSec || 1));
  }, [compareMode, take.metrics.masterDurationSec, take.metrics.rawDurationSec]);

  // Preserve playback position and playing state when toggling Raw vs Studio Master.
  const resumeRef = useRef<{ time: number; shouldPlay: boolean }>({ time: 0, shouldPlay: false });
  const switchMode = (next: "raw" | "master") => {
    if (next === compareMode) return;
    const el = audioRef.current;
    resumeRef.current = {
      time: el ? el.currentTime : currentTime,
      shouldPlay: el ? !el.paused : false,
    };
    onCompareMode(next);
  };

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    const onLoaded = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) setDuration(el.duration);
      const { time, shouldPlay } = resumeRef.current;
      if (time > 0 && Number.isFinite(el.duration)) {
        el.currentTime = Math.min(time, el.duration);
      }
      resumeRef.current = { time: 0, shouldPlay: false };
      if (shouldPlay) {
        void el.play().catch(() => setPlaying(false));
      }
    };
    el.addEventListener("loadedmetadata", onLoaded);
    return () => el.removeEventListener("loadedmetadata", onLoaded);
  }, [src]);

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      if (el.ended || el.currentTime >= duration - 0.05) el.currentTime = 0;
      void el.play().catch(() => setPlaying(false));
    } else {
      el.pause();
    }
  };

  const seekTo = (sec: number) => {
    const el = audioRef.current;
    setCurrentTime(sec);
    if (el) el.currentTime = sec;
  };

  const progressRatio = duration > 0 ? currentTime / duration : 0;

  if (replaceQuestion) {
    return (
      <div className="pp-take pp-asks" role="alert" data-testid="ask-replace-recording">
        <p className="pp-question">{replaceQuestion.text}</p>
        <div className="pp-take-actions">
          <button type="button" className="pp-btn" onClick={replaceQuestion.onReplace}>Replace with {voiceName}</button>
          <button type="button" className="pp-primary" onClick={replaceQuestion.onKeep}>Keep my recording</button>
        </div>
      </div>
    );
  }

  return (
    <div className="pp-take" data-testid="pp-take-bar">
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setCurrentTime(duration);
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) {
            setDuration(e.currentTarget.duration);
          }
        }}
      />

      <div className={voiceName ? "pp-take-label pp-named" : "pp-take-label"}>
        <strong>{voiceName ?? `Take ${padLineNumber(takeNumber)}`}</strong>
        <span>{attached ? "In use" : rawTake ? "Raw take" : voiceName ? "Listen first" : "Polish"}</span>
      </div>

      <div className="pp-seek">
        <button
          type="button"
          className="pp-play"
          onClick={togglePlay}
          aria-label={playing ? "Pause" : "Play"}
          title={playing ? "Pause" : "Play"}
        >
          {playing ? <Pause className="h-4 w-4 fill-current" aria-hidden /> : <Play className="h-4 w-4 fill-current" aria-hidden />}
        </button>

        <div className="pp-wave" aria-hidden="false">
          {bars.map((bar, idx) => (
            <i
              key={idx}
              className={idx / BAR_COUNT < progressRatio ? "pp-past" : undefined}
              style={{ height: `${rawTake || compareMode === "raw" ? bar.raw : bar.master}px` }}
            />
          ))}
          <input
            type="range"
            aria-label="Playback position"
            min={0}
            max={duration}
            step={0.01}
            value={Math.min(currentTime, duration)}
            onChange={(e) => seekTo(Number(e.target.value))}
          />
        </div>

        <span className="pp-playtime">
          {formatClock(playing || currentTime > 0 ? currentTime : duration)}
        </span>
      </div>

      {voiceName || rawTake ? <span /> : <div className="pp-selector" role="group" aria-label="Polish">
        <button
          type="button"
          aria-pressed={compareMode === "raw"}
          onClick={() => switchMode("raw")}
        >
          Raw
        </button>
        <button
          type="button"
          aria-pressed={compareMode === "master"}
          onClick={() => switchMode("master")}
        >
          <Sparkles className="h-3.5 w-3.5 text-select" aria-hidden />
          <span>Studio Master</span>
        </button>
      </div>}

      <div className="pp-take-actions">
        <button
          type="button"
          className="pp-btn"
          disabled={attaching}
          onClick={onRetake}
          data-testid={rawTake ? "pp-record-again" : undefined}
          aria-label={voiceName ? "Back" : rawTake ? "Record again" : "Retake"}
          title={voiceName ? "Go back to the script" : "Record another take (this one stays saved)"}
        >
          <RotateCcw className="h-4 w-4" aria-hidden />
          <span className={rawTake ? undefined : "pp-retake-label"}>{voiceName ? "Back" : rawTake ? "Record again" : "Retake"}</span>
        </button>

        {attached ? (
          <button
            type="button"
            className="pp-primary"
            onClick={onDone}
            data-testid="pp-take-done"
          >
            <Check className="h-4 w-4" aria-hidden />
            <span>Back to film</span>
          </button>
        ) : rawTake ? (
          <button
            type="button"
            className="pp-primary"
            disabled={attaching}
            onClick={onUse}
            data-testid="pp-use-this-take"
          >
            <span>Use this take</span>
          </button>
        ) : (
          <button
            type="button"
            className="pp-primary"
            disabled={attaching}
            onClick={onUse}
            data-testid="pp-use-take"
          >
            {attaching ? <Spinner /> : null}
            <span>{teamWaits ? "Use it, the team goes on" : `Use for ${filmName}`}</span>
          </button>
        )}
      </div>
    </div>
  );
}
