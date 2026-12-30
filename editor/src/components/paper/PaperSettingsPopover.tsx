/**
 * File Description: Grouped Settings popover for the Paper Page: microphone and reading controls first, then choosing another voice to speak the open script, all in plain English.
 * Inputs and outputs: Microphone devices, voice-following state, room noise, upload/clean actions and TTS voice picker -> floating Settings popover anchored to the gear button.
 * Used by: editor/src/components/paper/PaperPage.tsx.
 */

import { useEffect, useState } from "react";
import { Loader2, Sparkles, Upload, Volume2, X } from "lucide-react";
import type { AudioInputDevice } from "../useBoothMicrophone";
import type { TrackingMode } from "../useBoothVoiceFollowing";
import type { FollowStatus } from "../../utils/followVoice";
import { getEarCheck, setEarCheck } from "../../state/panelRequests";
import { Button } from "../ui";

interface EarCheckReply {
  earCheck: { allowed: boolean; notice: string };
}

interface VoiceGroupOption {
  label: string;
  provider: string;
  voices: ReadonlyArray<{ id: string; name: string }>;
}

interface PaperSettingsPopoverProps {
  readOnly: boolean;
  isRecording: boolean;
  hasText: boolean;
  hasActiveVoice: boolean;
  activeShape: "long" | "reel";
  // Group 1: Microphone & reading
  devices: AudioInputDevice[];
  selectedDeviceId: string;
  onSelectDevice: (deviceId: string) => void;
  followEnabled: boolean;
  onToggleFollow: (enabled: boolean) => void;
  trackingMode: TrackingMode;
  onChooseTracking: (mode: TrackingMode) => void;
  followStatus: FollowStatus | null;
  speechSupported: boolean;
  cadenceWpm: number;
  onCadenceWpm: (wpm: number) => void;
  roomNoiseMode: "quiet" | "busy";
  onRoomNoiseMode: (mode: "quiet" | "busy") => void;
  processing: boolean;
  onUploadClick: () => void;
  onCleanCurrent: () => void;
  // Group 2: Other voices (TTS)
  voiceGroups: readonly VoiceGroupOption[];
  savedVoiceOnly: boolean;
  selectedVoice: string;
  selectedVoiceLabel: string;
  onPickVoice: (voice: string) => void;
  voiceProblem: string | null;
  voiceReady: boolean;
  tryingVoice: boolean;
  onTryVoiceAgain: () => void;
  generating: boolean;
  askToReplace: string | null;
  onCancelReplace: () => void;
  onSpeakScript: (replaceOwn?: boolean) => void;
  onClose: () => void;
}

/** Calm, grouped Settings popover anchored above the bottom-right gear button. */
export function PaperSettingsPopover({
  readOnly,
  isRecording,
  hasText,
  hasActiveVoice,
  activeShape,
  devices,
  selectedDeviceId,
  onSelectDevice,
  followEnabled,
  onToggleFollow,
  trackingMode,
  onChooseTracking,
  followStatus,
  speechSupported,
  cadenceWpm,
  onCadenceWpm,
  roomNoiseMode,
  onRoomNoiseMode,
  processing,
  onUploadClick,
  onCleanCurrent,
  voiceGroups,
  savedVoiceOnly,
  selectedVoice,
  selectedVoiceLabel,
  onPickVoice,
  voiceProblem,
  voiceReady,
  tryingVoice,
  onTryVoiceAgain,
  generating,
  askToReplace,
  onCancelReplace,
  onSpeakScript,
  onClose,
}: PaperSettingsPopoverProps) {
  const [earCheck, setEarCheckState] = useState<{ allowed: boolean; notice: string } | null>(null);
  const [savingEarCheck, setSavingEarCheck] = useState(false);
  const [earCheckError, setEarCheckError] = useState<string | null>(null);

  useEffect(() => {
    if (readOnly) return;
    let active = true;
    void getEarCheck<EarCheckReply>()
      .then((body) => {
        if (active) {
          setEarCheckState(body.earCheck);
          setEarCheckError(null);
        }
      })
      .catch((error: unknown) => {
        if (active) setEarCheckError(error instanceof Error ? error.message : String(error));
      });
    return () => { active = false; };
  }, [readOnly]);

  const toggleEarCheck = (allowed: boolean) => {
    setSavingEarCheck(true);
    setEarCheckError(null);
    void setEarCheck<EarCheckReply>(allowed)
      .then((body) => setEarCheckState(body.earCheck))
      .catch((error: unknown) => setEarCheckError(error instanceof Error ? error.message : String(error)))
      .finally(() => setSavingEarCheck(false));
  };

  return (
    <aside
      className="pp-pop"
      role="dialog"
      aria-label="Settings"
      data-testid="pp-settings-popover"
      style={{ right: 18, bottom: 94 }}
    >
      <div className="pp-pop-heading">
        <h2>Settings</h2>
        <button type="button" className="pp-btn pp-btn-icon" onClick={onClose} aria-label="Close settings" title="Close">
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>

      {/* Group 1: Microphone & reading */}
      <p className="pp-pop-group-label">Microphone and reading</p>

      <label className="mb-2.5 flex flex-col gap-1 text-xs font-medium text-ink-soft">
        <span>Microphone</span>
        <select
          aria-label="Microphone"
          disabled={isRecording}
          value={selectedDeviceId}
          onChange={(e) => onSelectDevice(e.target.value)}
          className="w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-xs text-ink outline-hidden focus:border-select"
        >
          <option value="">Built-in / Default mic</option>
          {devices.map((dev) => (
            <option key={dev.deviceId} value={dev.deviceId}>
              {dev.label}
            </option>
          ))}
        </select>
      </label>

      <label className="pp-setting">
        <span>Follow my reading</span>
        <input
          type="checkbox"
          role="switch"
          className="pp-switch"
          checked={followEnabled}
          onChange={(e) => onToggleFollow(e.target.checked)}
        />
      </label>

      {followEnabled && (
        <div className="mb-2 flex flex-col gap-2 rounded-lg border border-line bg-sunken p-2.5">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="How the script follows you">
            <Button
              size="xs"
              tone={trackingMode === "device" ? "select" : "ghost"}
              disabled={!followStatus?.available}
              onClick={() => onChooseTracking("device")}
            >
              On this computer
            </Button>
            <Button
              size="xs"
              tone={trackingMode === "browser" ? "select" : "ghost"}
              disabled={!speechSupported}
              onClick={() => onChooseTracking("browser")}
            >
              Browser speech
            </Button>
            <Button
              size="xs"
              tone={trackingMode === "cadence" ? "select" : "ghost"}
              onClick={() => onChooseTracking("cadence")}
            >
              Set speed
            </Button>
          </div>

          {trackingMode === "cadence" && (
            <div className="flex items-center gap-2 text-xs text-ink-soft">
              <span>Speed</span>
              <input
                type="range"
                min={110}
                max={220}
                step={5}
                value={cadenceWpm}
                onChange={(e) => onCadenceWpm(Number(e.target.value))}
                aria-label="Reading speed in words per minute"
                className="nb-range flex-1"
              />
              <span className="font-mono tabular-nums text-ink">{cadenceWpm}</span>
            </div>
          )}

          <p className="pp-tip">
            {trackingMode === "device"
              ? "Listens on this computer only. Click any line to jump."
              : trackingMode === "browser"
                ? "Uses your browser's speech service. Click any line to jump."
                : "Moves down the page at your chosen pace. Click any line to jump."}
          </p>
        </div>
      )}

      <label className="pp-setting">
        <span>Reduce room noise</span>
        <input
          type="checkbox"
          role="switch"
          className="pp-switch"
          checked={roomNoiseMode === "busy"}
          onChange={(e) => onRoomNoiseMode(e.target.checked ? "busy" : "quiet")}
        />
      </label>

      {!readOnly && (
        <>
          <label className="pp-setting">
            <span>Ear-check on cuts</span>
            <input
              type="checkbox"
              role="switch"
              className="pp-switch"
              data-testid="pp-ear-check-switch"
              disabled={!earCheck || savingEarCheck}
              checked={earCheck?.allowed ?? false}
              onChange={(e) => toggleEarCheck(e.target.checked)}
            />
          </label>
          <p className="pp-tip mb-2" data-testid="pp-ear-check-notice">
            {earCheck?.notice ?? "Off by default. When on, about 3 seconds around each cut goes to Google Gemini, which listens for clipped words and repeats."}
          </p>
          {earCheckError ? (
            <p role="alert" data-testid="pp-ear-check-error" className="pp-tip mb-2 text-danger">
              {earCheckError}
            </p>
          ) : null}
        </>
      )}

      {!readOnly && (
        <div className="mt-1.5 flex flex-wrap gap-2">
          <Button
            size="xs"
            tone="ghost"
            disabled={isRecording || processing}
            onClick={onUploadClick}
            data-testid="pp-upload-audio"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden />
            <span>Upload audio</span>
          </Button>
          {hasActiveVoice && (
            <Button
              size="xs"
              tone="ghost"
              disabled={isRecording || processing}
              onClick={onCleanCurrent}
              data-testid="vb-clean-narration"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden />
              <span>Clean current voice</span>
            </Button>
          )}
        </div>
      )}

      <hr className="pp-pop-sep" />

      {/* Group 2: Choose another voice (TTS) */}
      <p className="pp-pop-group-label">Other voices</p>
      <p className="pp-tip mb-2">
        {activeShape === "reel"
          ? "Have another voice read this Short instead of recording."
          : "Have another voice read this film instead of recording."}
      </p>

      <select
        disabled={readOnly || generating}
        value={selectedVoice}
        onChange={(e) => onPickVoice(e.target.value)}
        aria-label="Narration voice"
        data-testid="voice-selector"
        className="mb-2.5 w-full rounded-lg border border-line bg-paper px-2.5 py-2 text-xs text-ink outline-hidden focus:border-select"
      >
        {voiceGroups.map(({ label, provider, voices }) => (
          <optgroup key={provider} label={label}>
            {voices.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </optgroup>
        ))}
        {savedVoiceOnly && (
          <optgroup label="Saved voice">
            <option value={selectedVoice}>{selectedVoice}</option>
          </optgroup>
        )}
      </select>

      {voiceProblem && (
        <div className="mb-2.5 flex flex-col gap-2 rounded-lg border border-warn/40 bg-warn/10 p-2.5 text-xs text-ink" role="status" data-testid="vcd-unavailable-notice">
          <strong className="font-semibold">My voice cannot speak now</strong>
          <p className="m-0 text-ink-soft leading-relaxed">{voiceProblem}</p>
          <Button size="xs" onClick={onTryVoiceAgain} disabled={tryingVoice}>
            {tryingVoice ? "Trying..." : "Try again"}
          </Button>
        </div>
      )}

      {voiceReady && (
        <div className="mb-2.5 rounded-lg border border-line bg-success/15 px-2.5 py-1.5 text-xs text-ink" data-testid="vcd-ready-notice">
          My voice is ready.
        </div>
      )}

      {askToReplace ? (
        <div role="alert" data-testid="ask-replace-recording" className="flex flex-col gap-2 rounded-lg border border-line bg-sunken p-2.5 text-xs text-ink">
          <p className="m-0 leading-relaxed">{askToReplace}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="xs" tone="primary" onClick={onCancelReplace}>Keep my recording</Button>
            <Button size="xs" tone="ghost" onClick={() => onSpeakScript(true)}>Replace with {selectedVoiceLabel}</Button>
          </div>
        </div>
      ) : (
        <Button
          size="sm"
          tone="default"
          disabled={readOnly || generating || isRecording || !hasText}
          onClick={() => onSpeakScript(false)}
          data-testid="pp-make-voice"
          className="w-full justify-center"
        >
          {generating ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Volume2 className="h-3.5 w-3.5" aria-hidden />}
          <span>{generating ? "Making voice..." : "Make voice from script"}</span>
        </Button>
      )}
    </aside>
  );
}
