/**
 * File Description: Shows the Voice Booth microphone meter, tracking controls, teleprompter and recording actions for either deck.
 * Inputs and outputs: Deck, voice following state and recording callbacks -> live reading display and record, stop and upload controls.
 * Used by: editor/src/components/VoiceBoothModal.tsx.
 */

import { useRef } from "react";
import { Mic, Pause, Play, RotateCcw, Square, Upload } from "lucide-react";
import type { TeleprompterLine } from "../../../backend/audio/voiceBooth/teleprompterDecks";
import type { TrackingMode, useBoothVoiceFollowing } from "./useBoothVoiceFollowing";
import { cueBadgeTone, formatSec } from "./boothDisplay";
import { Badge, Button } from "./ui";

/** The choices as the page names them, each with a plain statement of where the voice goes. */
const TRACKING_CHOICES: Array<{ mode: TrackingMode; label: string; privacy: string }> = [
  { mode: "device", label: "Follow on this computer", privacy: "Follows your voice on this computer. For this, your voice is not sent to the internet." },
  { mode: "browser", label: "Follow with browser service", privacy: "Your browser sends your microphone audio to its speech service while you record. In Chrome that is Google." },
  { mode: "cadence", label: "Scroll at a set speed", privacy: "Scrolls at the speed you set. It does not listen to your voice." },
];

interface BoothRecordingProps {
  activeTakeKind: "long" | "short";
  activeDeck: TeleprompterLine[];
  primaryScript: string;
  shortScript: string;
  following: ReturnType<typeof useBoothVoiceFollowing>;
}

export function BoothRecording({
  activeTakeKind, activeDeck, primaryScript, shortScript, following,
}: BoothRecordingProps) {
  const {
    microphone, speechSupported, trackingMode, followStatus, followError, voiceTrackActive,
    chooseTracking, cadenceWpm, setCadenceWpm, cadencePaused, setCadencePaused,
    activeWordIndex, setActiveWordIndex, activeLineIndex, tokensByLine, lineRefs, resetPosition,
  } = following;
  const { isRecording, recordElapsedSec, micLevel, roomNoiseMode, setRoomNoiseMode, micError } = microphone;

  return (
    <div className="flex flex-col gap-4">
      {/* Top status strip: Take indicator + Room Noise + Tracking Mode + Live VU Meter */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-paper-2 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={activeTakeKind === "long" ? "select" : "warn"}>
            {activeTakeKind === "long" ? primaryScript : shortScript}
          </Badge>
          <button
            type="button"
            onClick={() => setRoomNoiseMode((m) => (m === "quiet" ? "busy" : "quiet"))}
            className="rounded-md border border-line bg-sunken px-2.5 py-1 text-xs font-medium text-ink transition hover:bg-sunken-2"
            title="Click to toggle room noise cleanup mode"
          >
            {roomNoiseMode === "quiet" ? "Quiet Room" : "Busy Room - Adaptive Cleanup Ready"}
          </button>
        </div>

        <div className="flex items-center gap-3">
          <span className="text-xs font-medium text-ink-soft">Mic</span>
          <div className="h-2.5 w-28 overflow-hidden rounded-full bg-sunken-2">
            <div
              className="h-full rounded-full bg-success transition-all duration-75"
              style={{ width: `${Math.round(micLevel * 100)}%` }}
            />
          </div>
          {isRecording && (
            <span className="font-mono text-xs font-semibold text-danger tabular-nums">
              REC {formatSec(recordElapsedSec)}
            </span>
          )}
        </div>
      </div>

      {/* How the script moves, and where the voice goes for it */}
      <div data-testid="vb-follow" className="flex flex-col gap-2 rounded-lg border border-line bg-paper-2 px-4 py-3">
        <div role="group" aria-label="How the script follows you" className="flex flex-wrap items-center gap-2">
          {TRACKING_CHOICES.map((choice) => {
            const unavailable = (choice.mode === "device" && !followStatus?.available) || (choice.mode === "browser" && !speechSupported);
            return (
              <Button
                key={choice.mode}
                size="sm"
                tone={trackingMode === choice.mode ? "select" : "ghost"}
                aria-pressed={trackingMode === choice.mode}
                disabled={unavailable}
                onClick={() => chooseTracking(choice.mode)}
              >
                <span>{choice.label}</span>
              </Button>
            );
          })}
          {isRecording && trackingMode !== "cadence" && (
            <Badge tone={voiceTrackActive ? "success" : "quiet"}>{voiceTrackActive ? "Listening" : "Getting ready"}</Badge>
          )}
        </div>
        <p data-testid="vb-follow-privacy" className="text-xs text-ink">
          {TRACKING_CHOICES.find((choice) => choice.mode === trackingMode)?.privacy}
        </p>
        {followStatus && !followStatus.available && (
          <p className="text-xs text-ink-soft">
            Following on this computer is not available{followStatus.reason ? `: ${followStatus.reason}` : ""}.
          </p>
        )}
        {followError && <p role="alert" className="text-xs font-semibold text-warn">{followError}</p>}
      </div>

      {/* Scroll speed, when the script scrolls at a set speed */}
      {trackingMode === "cadence" && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-sunken px-4 py-2 text-xs text-ink">
          <div className="flex items-center gap-3">
            <span className="font-medium text-ink-soft">Scroll Speed</span>
            <input
              type="range"
              min={110}
              max={220}
              step={5}
              value={cadenceWpm}
              onChange={(ev) => setCadenceWpm(Number(ev.target.value))}
              aria-label="Teleprompter WPM speed"
              className="w-32 accent-primary"
            />
            <span className="font-mono tabular-nums">{cadenceWpm} WPM</span>
          </div>
          <Button
            size="sm"
            tone="ghost"
            onClick={() => setCadencePaused((p) => !p)}
            disabled={!isRecording}
          >
            {cadencePaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            <span>{cadencePaused ? "Resume (Space)" : "Pause (Space)"}</span>
          </Button>
        </div>
      )}

      {micError && (
        <div role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-2.5 text-xs text-danger">
          {micError}
        </div>
      )}

      {/* Continuous full-script hands-free karaoke teleprompter */}
      <div
        aria-label="Continuous teleprompter script"
        className="h-[340px] overflow-y-auto scroll-smooth rounded-xl bg-matte px-8 py-12 text-matte-text sm:h-[380px]"
      >
        {activeDeck.length > 0 ? (
          <div className="mx-auto flex max-w-2xl flex-col gap-8">
            {activeDeck.map((line, lIdx) => {
              const lineTokens = tokensByLine[lIdx] ?? [];
              const isCurrentLine = lIdx === activeLineIndex;
              const isPastLine = lIdx < activeLineIndex;
              return (
                <div
                  key={line.id}
                  ref={(el) => {
                    lineRefs.current[lIdx] = el;
                  }}
                  className={`flex flex-col gap-2 rounded-lg px-4 py-3 transition-opacity duration-200 ${
                    isCurrentLine ? "bg-matte-text/5" : isPastLine ? "opacity-55" : "opacity-95"
                  }`}
                >
                  <div>
                    <Badge tone={cueBadgeTone(line.cue)}>{line.cue}</Badge>
                  </div>
                  <p className="font-title text-2xl font-medium leading-loose tracking-normal sm:text-3xl sm:leading-loose">
                    {lineTokens.map((tok) => {
                      const isCurrentWord = tok.globalIndex === activeWordIndex;
                      const isSpoken = tok.globalIndex < activeWordIndex;
                      return (
                        <span
                          key={tok.globalIndex}
                          onClick={() => {
                            if (!isRecording) setActiveWordIndex(tok.globalIndex);
                          }}
                          className={`mr-2 inline-block rounded px-1 transition-colors duration-150 ${
                            isCurrentWord
                              ? "bg-primary text-primary-ink shadow-xs"
                              : isSpoken
                                ? "text-matte-text/35"
                                : "text-matte-text"
                          } ${isRecording ? "" : "cursor-pointer hover:bg-matte-text/10"}`}
                        >
                          {tok.display}
                        </span>
                      );
                    })}
                  </p>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-center text-sm text-matte-text/70">No lines in deck.</p>
        )}
      </div>

      {/* Reassuring hands-free hint + reset-to-top button */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft">
        <p>
          Hands-free mode: just speak naturally - no clicking needed. Stumbled? Pause half a second and repeat the line.
        </p>
        <Button
          size="sm"
          tone="ghost"
          disabled={activeWordIndex === 0}
          onClick={resetPosition}
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span>Reset to Top</span>
        </Button>
      </div>
    </div>
  );
}

interface BoothRecordingControlsProps {
  isRecording: boolean;
  startRecording: () => void;
  stopRecording: () => void;
  onUpload: (file: File) => void;
}

export function BoothRecordingControls({
  isRecording, startRecording, stopRecording, onUpload,
}: BoothRecordingControlsProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  return (
    <div className="flex flex-row-reverse flex-wrap items-center gap-3">
      <Button
        size="lg"
        tone={isRecording ? "danger" : "primary"}
        onClick={() => {
          if (isRecording) stopRecording();
          else void startRecording();
        }}
      >
        {isRecording ? <Square className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
        <span>{isRecording ? "Stop & Polish Take" : "Start Recording (R)"}</span>
      </Button>

      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*"
        className="hidden"
        onChange={(ev) => {
          const file = ev.target.files?.[0];
          if (file) onUpload(file);
          ev.target.value = "";
        }}
      />
      <Button
        size="md"
        tone="ghost"
        disabled={isRecording}
        onClick={() => fileInputRef.current?.click()}
        title="Upload a pre-recorded audio file instead of using the microphone"
      >
        <Upload className="h-4 w-4" />
        <span>Upload Audio File</span>
      </Button>
    </div>
  );
}
