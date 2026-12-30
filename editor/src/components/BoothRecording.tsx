/**
 * File Description: Calm Voice Booth recording screen: the script is the main thing (large, one breath per line, current line clear, the rest quiet), while microphone level, recording time and stop stay in view and follow mode and room noise live behind one Settings control.
 * Inputs and outputs: Deck, voice following state and recording callbacks -> live reading display and record, stop and upload controls.
 * Used by: editor/src/components/VoiceBoothModal.tsx.
 */

import { useRef, useState } from "react";
import { Mic, Pause, Play, RotateCcw, Settings, Square, Upload } from "lucide-react";
import type { TeleprompterLine } from "../../../backend/audio/voiceBooth/teleprompterDecks";
import type { TrackingMode, useBoothVoiceFollowing } from "./useBoothVoiceFollowing";
import { formatSec } from "./boothDisplay";
import { Badge, Button, cn } from "./ui";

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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const {
    microphone, speechSupported, trackingMode, followStatus, followError, voiceTrackActive,
    chooseTracking, cadenceWpm, setCadenceWpm, cadencePaused, setCadencePaused,
    activeWordIndex, setActiveWordIndex, activeLineIndex, tokensByLine, lineRefs, resetPosition,
  } = following;
  const { isRecording, recordElapsedSec, micLevel, roomNoiseMode, setRoomNoiseMode, micError } = microphone;

  return (
    <div className="flex flex-col gap-3">
      {/* Compact top bar: shape + Settings toggle on left; live mic level + time always in view on right */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-paper-2 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={activeTakeKind === "long" ? "select" : "warn"}>
            {activeTakeKind === "long" ? primaryScript : shortScript}
          </Badge>
          <Button
            size="sm"
            tone={settingsOpen ? "select" : "ghost"}
            aria-expanded={settingsOpen}
            aria-controls="vb-recording-settings"
            data-testid="vb-settings-toggle"
            onClick={() => setSettingsOpen((open) => !open)}
          >
            <Settings className="h-3.5 w-3.5" aria-hidden />
            <span>Settings</span>
          </Button>
          {isRecording && trackingMode !== "cadence" && (
            <Badge tone={voiceTrackActive ? "success" : "quiet"}>
              {voiceTrackActive ? "Listening" : "Getting ready"}
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2" aria-label="Microphone level">
            <span className="text-xs font-medium text-ink-soft">Mic</span>
            <div className="h-2.5 w-24 overflow-hidden rounded-full bg-sunken-2 sm:w-28">
              <div
                className="h-full rounded-full bg-success transition-all duration-75"
                style={{ width: `${Math.round(micLevel * 100)}%` }}
              />
            </div>
          </div>
          <span
            data-testid="vb-rec-timer"
            className={cn(
              "font-mono text-xs font-semibold tabular-nums",
              isRecording ? "text-danger" : "text-ink-soft",
            )}
          >
            {isRecording ? `REC ${formatSec(recordElapsedSec)}` : formatSec(recordElapsedSec)}
          </span>
        </div>
      </div>

      {/* Follow mode and room noise live behind one Settings control */}
      {settingsOpen && (
        <div
          id="vb-recording-settings"
          data-testid="vb-follow"
          className="flex flex-col gap-3 rounded-lg border border-line bg-paper-2 px-4 py-3"
        >
          <div className="flex flex-col gap-2">
            <span className="text-xs font-semibold text-ink">How the script follows you</span>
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
            </div>
            <p data-testid="vb-follow-privacy" className="text-xs text-ink-soft">
              {TRACKING_CHOICES.find((choice) => choice.mode === trackingMode)?.privacy}
            </p>
            {followStatus && !followStatus.available && (
              <p className="text-xs text-ink-soft">
                Following on this computer is not available{followStatus.reason ? `: ${followStatus.reason}` : ""}.
              </p>
            )}
          </div>

          {trackingMode === "cadence" && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3 text-xs text-ink">
              <div className="flex items-center gap-3">
                <span className="font-medium text-ink-soft">Scroll speed</span>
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

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
            <span className="text-xs font-semibold text-ink">Room noise</span>
            <button
              type="button"
              onClick={() => setRoomNoiseMode((m) => (m === "quiet" ? "busy" : "quiet"))}
              className="rounded-md border border-line bg-sunken px-2.5 py-1 text-xs font-medium text-ink transition hover:bg-sunken-2"
              title="Click to toggle room noise cleanup mode"
            >
              {roomNoiseMode === "quiet" ? "Quiet Room" : "Busy Room - Adaptive Cleanup Ready"}
            </button>
          </div>
        </div>
      )}

      {followError && (
        <p role="alert" className="rounded-lg border border-warn/40 bg-warn/10 px-4 py-2 text-xs font-semibold text-warn">
          {followError}
        </p>
      )}

      {micError && (
        <div role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-2.5 text-xs text-danger">
          {micError}
        </div>
      )}

      {/* Main reading canvas: large, calm, one breath per line, current line clear, the rest quiet */}
      <div
        aria-label="Continuous teleprompter script"
        className="h-[44vh] min-h-[260px] max-h-[520px] overflow-y-auto scroll-smooth rounded-xl bg-matte px-5 py-10 text-matte-text sm:h-[52vh] sm:px-10 sm:py-14"
      >
        {activeDeck.length > 0 ? (
          <div className="mx-auto flex max-w-3xl flex-col gap-6 sm:gap-8">
            {activeDeck.map((line, lIdx) => {
              const lineTokens = tokensByLine[lIdx] ?? [];
              const isCurrentLine = lIdx === activeLineIndex;
              const isNextLine = lIdx === activeLineIndex + 1;
              const isPastLine = lIdx < activeLineIndex;
              return (
                <div
                  key={line.id}
                  ref={(el) => {
                    lineRefs.current[lIdx] = el;
                  }}
                  className={cn(
                    "rounded-lg px-4 py-3 transition-opacity duration-200 sm:px-6 sm:py-4",
                    isCurrentLine
                      ? "bg-matte-text/[0.08] opacity-100 ring-1 ring-matte-text/15"
                      : isPastLine
                        ? "opacity-20"
                        : isNextLine
                          ? "opacity-50"
                          : "opacity-30",
                  )}
                >
                  <p
                    className={cn(
                      "font-title font-medium tracking-normal",
                      isCurrentLine
                        ? "text-xl leading-[1.45] sm:text-[36px] sm:leading-[1.4]"
                        : "text-lg leading-[1.45]",
                    )}
                  >
                    {lineTokens.map((tok) => {
                      const isCurrentWord = tok.globalIndex === activeWordIndex;
                      const isSpoken = tok.globalIndex < activeWordIndex;
                      return (
                        <span
                          key={tok.globalIndex}
                          onClick={() => {
                            if (!isRecording) setActiveWordIndex(tok.globalIndex);
                          }}
                          className={cn(
                            "mr-2 inline-block rounded px-1 transition-colors duration-150",
                            isCurrentWord
                              ? "bg-primary text-primary-ink shadow-sm"
                              : isSpoken
                                ? "text-matte-text/45"
                                : "text-matte-text",
                            !isRecording && "cursor-pointer hover:bg-matte-text/10",
                          )}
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

      {/* Quiet bottom helper row */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft">
        <p>
          Speak naturally. Stumbled? Pause half a second and say the line again.
        </p>
        <div className="flex items-center gap-2">
          {trackingMode === "cadence" && isRecording && (
            <Button size="sm" tone="ghost" onClick={() => setCadencePaused((p) => !p)}>
              {cadencePaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
              <span>{cadencePaused ? "Resume" : "Pause"}</span>
            </Button>
          )}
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
