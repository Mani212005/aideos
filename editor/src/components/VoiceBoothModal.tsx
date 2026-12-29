/**
 * File Description: Voice Booth pop-up modal: one script and one recording, and a second one for the Short of a film that has its voice already, with a hands-free teleprompter that follows the voice on this computer (or through the browser's speech service when chosen), WPM cadence scrolling, 48 kHz studio mic capture, Raw vs Studio Master preview with what the cleanup really did and measured before/after levels, and a cleaned copy of the film's current narration.
 * Inputs and outputs: Open film metadata and toast callback -> every take (and every cleaned narration copy) saved under its own name, and the film's narration changed only by the explicit "Use for <film>" action.
 * Used by: editor/src/App.tsx.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Mic,
  RotateCcw,
  Sparkles,
  Volume2,
  X,
} from "lucide-react";
import { useBoothVoiceFollowing } from "./useBoothVoiceFollowing";
import { BoothSetup } from "./BoothSetup";
import { BoothRecording, BoothRecordingControls } from "./BoothRecording";
import { formatSec } from "./boothDisplay";
import { CleaningSteps } from "./CleaningSteps";
import { SaidLines } from "./team/TakeRecording";
import { useBoothTakes, type MeasuredAudio, type ProcessedTake } from "./useBoothTakes";
import type { LineToRecord } from "../../../backend/ownVoice";
import { Badge, Button, Spinner } from "./ui";
import {
  splitScriptIntoDecks,
  type TeleprompterLine,
  type VoiceBoothDecks,
} from "../../../backend/audio/voiceBooth/teleprompterDecks";

type BoothStep = "setup" | "record-long" | "preview-long" | "record-short" | "preview-short" | "done";

/** Props for the Studio Voice Booth pop-up modal. */
export interface VoiceBoothModalProps {
  open: boolean;
  filmId: string;
  filmTitle: string;
  shortOnly?: boolean;
  /** The film has its voice and is made wide too, so its Short may get a recording of its own. */
  withShort?: boolean;
  /** The team waits for this recording, so taking it lets them go on. */
  teamWaits: boolean;
  onClose: () => void;
  onNotify: (tone: "success" | "warn" | "danger" | "info", message: string) => void;
}

// The Voice Booth modal with continuous hands-free karaoke teleprompter and A/B polish preview.
export function VoiceBoothModal({
  open,
  filmId,
  filmTitle,
  shortOnly = false,
  withShort = false,
  teamWaits,
  onClose,
  onNotify,
}: VoiceBoothModalProps) {
  const [step, setStep] = useState<BoothStep>("setup");
  const [scriptText, setScriptText] = useState("");
  const [decks, setDecks] = useState<VoiceBoothDecks | null>(null);
  /** Whether the film gets its first voice from its own script; null until the Studio has said so, and the Booth opens then. */
  const [firstTime, setFirstTime] = useState<boolean | null>(null);

  const filmName = filmTitle || filmId;
  const primaryFormat = shortOnly ? "Short" : "Full film";
  // A film that gets its first voice has one script and one recording: only its lines and Start are shown.
  const firstVoice = firstTime === true && !shortOnly;
  const primaryScript = firstVoice ? filmName : `${filmName} (${primaryFormat})`;
  const shortScript = `${filmName} (Short)`;
  const activeTakeKind: "long" | "short" = step === "record-short" || step === "preview-short" ? "short" : "long";
  const activeDeck: TeleprompterLine[] = useMemo(
    () => (activeTakeKind === "short" ? (decks?.shortDeck ?? []) : (decks?.longDeck ?? [])),
    [activeTakeKind, decks],
  );
  const following = useBoothVoiceFollowing(open, step === "record-long" || step === "record-short" ? step : null, activeDeck);
  const { microphone, trackingMode, startVoiceTracking, setCadencePaused, resetPosition } = following;
  const { isRecording, roomNoiseMode, setMicError, startCapture, stopRecording } = microphone;

  const {
    processing, restoring, longTake, setLongTake, shortTake, compareMode, setCompareMode,
    attachedByTake, inUse, linesToRecord, setLinesToRecord, attachingTakeId,
    uploadAndProcessTake, cleanCurrentNarration, attachTake,
  } = useBoothTakes({
    filmId, filmName, primaryScript, shortScript, scriptText, activeDeck, roomNoiseMode, setStep, onNotify, onClose,
  });

  // Sync script text when opening the modal for a film.
  useEffect(() => {
    if (!open) return;
    setStep("setup");
    resetPosition();
    setMicError(null);
    setCompareMode("master");
    setCadencePaused(false);
    setLinesToRecord([]);
    setFirstTime(null);
    let here = true;
    // The hosted preview has no Booth routes: there the whole page stands as for a film with a voice.
    const lines = fetch(`/api/voice-booth/lines?filmId=${encodeURIComponent(filmId)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ linesToRecord?: LineToRecord[]; voiced?: boolean }>) : null))
      .catch(() => null);
    const script = fetch(`/api/scripts/${encodeURIComponent(filmId)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ script?: string }>) : null))
      .then((data) => (typeof data?.script === "string" ? data.script : ""))
      // Without a script from the Studio the owner can still paste one.
      .catch(() => "");
    void Promise.all([lines, script]).then(([film, text]) => {
      if (!here) return;
      const read = text.trim() ? splitScriptIntoDecks(text) : null;
      setLinesToRecord(film?.linesToRecord ?? []);
      setScriptText(text);
      setDecks(read);
      setFirstTime(film?.voiced === false && Boolean(read?.longDeck.length));
    });
    return () => { here = false; };
  }, [open, filmId, resetPosition, setMicError, setCadencePaused, setCompareMode, setLinesToRecord]);

  // Starts reading a deck from its first word on the teleprompter.
  const beginReading = useCallback((target: "record-long" | "record-short") => {
    resetPosition();
    setStep(target);
  }, [resetPosition]);

  // Puts only the lines that still need the owner's voice on the teleprompter.
  const recordOnly = useCallback((lines: LineToRecord[]) => {
    const script = lines.map(({ text }) => `[NARRATION] ${text}`).join("\n\n");
    setScriptText(script);
    setDecks(splitScriptIntoDecks(script));
    setLongTake(null);
    beginReading("record-long");
  }, [beginReading, setLongTake]);

  // A recording follows the selected deck and becomes a take of that kind.
  const startRecording = useCallback(() => {
    if (isRecording || processing) return;
    setCadencePaused(false);
    return startCapture(() => startVoiceTracking(trackingMode), (blob) => void uploadAndProcessTake(blob, activeTakeKind));
  }, [isRecording, processing, startCapture, startVoiceTracking, trackingMode, uploadAndProcessTake, activeTakeKind, setCadencePaused]);

  // Handles keyboard shortcuts (R = record/stop, Space = pause/resume cadence scroll, Escape = close).
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      const inInput = target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT");
      if (ev.key === "Escape" && !isRecording && !processing) {
        onClose();
        return;
      }
      if (inInput) return;
      if (step !== "record-long" && step !== "record-short") return;

      if (ev.code === "Space" && trackingMode === "cadence") {
        ev.preventDefault();
        setCadencePaused((p) => !p);
      } else if (ev.key === "r" || ev.key === "R") {
        ev.preventDefault();
        if (isRecording) stopRecording();
        else void startRecording();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, step, isRecording, processing, trackingMode, startRecording, stopRecording, onClose, setCadencePaused]);

  if (!open || firstTime === null) return null;

  const previewTake = step === "preview-short" ? shortTake : longTake;
  // The one step after a recording: the film takes it, and then the Booth is through.
  const useOrLeave = !previewTake ? null : attachedByTake[previewTake.takeId] ? (
    <Button tone="primary" onClick={onClose}>Return to Studio</Button>
  ) : (
    <Button tone="primary" disabled={processing || attachingTakeId !== null} onClick={() => void attachTake(previewTake)}>
      {attachingTakeId === previewTake.takeId ? <Spinner /> : <CheckCircle2 className="h-4 w-4" />}
      <span>{teamWaits && previewTake.takeKind === "long" ? "Use it, the team goes on" : `Use for ${filmName}`}</span>
    </Button>
  );
  const stepIndex =
    step === "setup" ? 1
    : step === "record-long" ? 2
    : step === "preview-long" ? 3
    : 4;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Guided Voice Booth"
      className="fixed inset-0 z-50 flex items-center justify-center bg-matte/80 p-4 backdrop-blur-sm"
    >
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-line bg-paper text-ink shadow-xl">
        {/* Header with explicit flex separation so step pills and X close button never collide */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-line bg-paper-2 px-5 py-3.5">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-select-tint text-select">
              <Mic className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h2 className="truncate font-title text-base font-semibold text-ink">
                Voice Booth - {filmTitle || filmId}
              </h2>
              <p className="truncate text-xs text-ink-soft">
                {firstVoice ? "Read your lines, and the film gets your voice" : `${primaryFormat} script and recording`}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <div className="hidden shrink-0 items-center gap-1.5 whitespace-nowrap md:flex">
              {[
                { n: 1, label: "1. Script" },
                { n: 2, label: "2. Record" },
                { n: 3, label: "3. Polish" },
                ...(!withShort ? [] : [{ n: 4, label: "4. Short" }]),
              ].map((item) => (
                <Badge
                  key={item.n}
                  tone={stepIndex === item.n ? "select" : stepIndex > item.n ? "success" : "quiet"}
                >
                  {item.label}
                </Badge>
              ))}
            </div>

            <Button
              tone="ghost"
              size="sm"
              iconOnly
              className="ml-1 shrink-0"
              onClick={onClose}
              disabled={isRecording || processing}
              aria-label="Close Voice Booth"
              title="Close Voice Booth"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </header>

        {/* Open-film strip: shown on every step of a film that has a voice, so it is clear which film a take could be attached to, and that recording alone changes nothing */}
        {firstVoice ? null : <div
          data-testid="vb-open-film"
          className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-sunken px-6 py-2 text-xs text-ink"
        >
          <span className="font-semibold">Open film: {filmName}</span>
          {filmName !== filmId && <span className="font-mono text-ink-soft">{filmId}</span>}
          <span className="text-ink-soft">
            Recording never changes this film's narration. Every take is kept under its own name until you choose Use for {filmName}.
          </span>
          {step === "setup" && (
            <span className="ml-auto flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                tone="ghost"
                data-testid="vb-clean-narration"
                disabled={processing}
                onClick={() => void cleanCurrentNarration("long")}
                title="Make a cleaned copy of the narration this film already uses: room tone instead of digital silence, quieter breaths, less noise, same timing"
              >
                {processing ? <Spinner /> : <Sparkles className="h-4 w-4" />}
                <span>Clean current narration</span>
              </Button>
              {withShort && (<Button
                size="sm"
                tone="ghost"
                disabled={processing}
                onClick={() => void cleanCurrentNarration("short")}
                title="Make a cleaned copy of this film's reel narration (reel/voiceover.wav), same timing"
              >
                <span>Clean reel narration</span>
              </Button>)}
            </span>
          )}
        </div>}

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-6">
          {linesToRecord.length > 0 && step !== "record-long" && step !== "record-short" && (
            <div data-testid="vb-lines-to-record" className="mb-5 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-line bg-paper-2 p-4">
              <div className="min-w-0 flex-1 basis-64">
                <p className="text-sm font-semibold text-ink">
                  {linesToRecord.length === 1 ? "One line still needs your voice." : `${linesToRecord.length} lines still need your voice.`} The rest of your recording stays as it is.
                </p>
                <ul className="mt-2 flex flex-col gap-1.5 text-xs text-ink">
                  {linesToRecord.map(({ line, text, why, short }) => (
                    <li key={`${short ? "short" : "film"}-${line}`}>
                      <span className="font-semibold">{short ? "Short, line" : "Line"} {line}</span> {why}: {text}
                    </li>
                  ))}
                </ul>
              </div>
              <Button tone="primary" disabled={processing} onClick={() => recordOnly(linesToRecord)}>
                <Mic className="h-4 w-4" />
                <span>{linesToRecord.length === 1 ? "Record this line" : "Record these lines"}</span>
              </Button>
            </div>
          )}
          {step === "setup" && !processing && (
            <BoothSetup
              firstVoice={firstVoice}
              scriptText={scriptText}
              decks={decks}
              primaryScript={primaryScript}
              primaryFormat={primaryFormat}
              shortScript={shortScript}
              withShort={withShort}
              onScriptChange={(text) => {
                setScriptText(text);
                setDecks(splitScriptIntoDecks(text));
              }}
            />
          )}

          {processing && restoring === null && <CleaningSteps filmId={filmId} />}

          {(step === "record-long" || step === "record-short") && !processing && (
            <BoothRecording
              activeTakeKind={activeTakeKind}
              activeDeck={activeDeck}
              primaryScript={primaryScript}
              shortScript={shortScript}
              following={following}
            />
          )}

          {(step === "preview-long" || step === "preview-short") && previewTake && (
            <div className="flex flex-col gap-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-title text-lg font-semibold text-ink">
                    {previewTake.source === "film-narration"
                      ? `Cleaned ${step === "preview-long" ? "Narration" : "Reel Narration"}`
                      : `${step === "preview-long" ? primaryScript : shortScript} - polished`}
                  </h3>
                  <p className="text-xs text-ink-soft">
                    Compare Raw vs Studio Master before moving on.
                  </p>
                </div>
                <Badge tone="success">Saved as its own take</Badge>
              </div>

              {!!previewTake.metrics.cleanup.retakeCuts?.length && (
                <section className="rounded-xl border border-line p-4">
                  <h4 className="text-sm font-semibold">Removed restarts ({previewTake.metrics.cleanup.retakeCuts.length})</h4>
                  <p className="mt-1 text-xs text-ink-soft">Times refer to the original recording. Restoring a restart saves a new take.</p>
                  <ul className="mt-2 max-h-48 overflow-y-auto">
                    {previewTake.metrics.cleanup.retakeCuts.map(({ start, end, text }) => (
                      <li key={start} className="flex items-center gap-3 border-t border-line py-2 text-xs">
                        <span className="shrink-0 font-mono">{start.toFixed(1)}s - {end.toFixed(1)}s</span>
                        <span className="min-w-0 flex-1 break-words">{text}</span>
                        <Button size="sm" tone="ghost" disabled={processing || attachingTakeId !== null}
                          onClick={() => void uploadAndProcessTake({ takeId: previewTake.takeId, start }, previewTake.takeKind)}>
                          {restoring === start ? <Spinner /> : "Restore"}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <div
                data-testid="vb-attach"
                className="flex flex-col gap-3 rounded-xl border border-line bg-paper-2 p-4"
              >
                {(() => {
                  const attached = attachedByTake[previewTake.takeId];
                  const reelWord = previewTake.takeKind === "short" ? "reel narration (reel/voiceover.wav)" : "narration (voiceover.wav)";
                  if (!attached) {
                    return (
                      <div className="flex flex-col gap-2">
                        {previewTake.takeKind === "long" && previewTake.source === "recording" ? <SaidLines filmId={filmId} takeId={previewTake.takeId} /> : null}
                        <p className="text-xs text-ink-soft">
                          Take <span className="font-mono">{previewTake.takeId}</span> is saved in {filmName} under voice-booth/takes.
                          {" "}{filmName}'s {reelWord} has not changed. Using this take replaces it; any earlier narration is kept.
                        </p>
                      </div>
                    );
                  }
                  return (
                    <div data-testid="vb-attached" className="flex flex-col gap-1.5 text-xs text-ink">
                      <p className={attached.linesToRecord?.length ? "font-semibold text-ink" : "font-semibold text-success"}>
                        {attached.linesToRecord?.length
                          ? `Your lines are kept. ${filmName} still has its earlier voice.`
                          : attached.alreadyAttached
                          ? `${filmName} already uses this take (${attached.attachedPath}).`
                          : `${filmName} now uses this take as ${attached.attachedPath}.`}
                      </p>
                      {attached.keptPreviousPath && (
                        <p>
                          Earlier narration kept in <span className="font-mono">{attached.keptPreviousPath}</span>.
                        </p>
                      )}
                      {!attached.linesToRecord?.length && (
                        <p role="alert" className={attached.captions.status === "retimed" ? "text-ink" : "font-semibold text-warn"}>
                          {attached.captions.message}
                        </p>
                      )}
                    </div>
                  );
                })()}
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-line bg-paper-2 p-3">
                  <p className="text-xs text-ink-soft">Raw to Clean</p>
                  <p className="mt-1 font-mono text-sm font-semibold text-ink">
                    {previewTake.metrics.rawDurationSec}s to {previewTake.metrics.masterDurationSec}s
                  </p>
                </div>
                <div className="rounded-lg border border-line bg-paper-2 p-3">
                  <p className="text-xs text-ink-soft">{previewTake.metrics.cleanup.keptTiming ? "Timing" : "Silence Trimmed"}</p>
                  <p className="mt-1 font-mono text-sm font-semibold text-success">
                    {previewTake.metrics.cleanup.keptTiming
                      ? "Unchanged"
                      : previewTake.metrics.trimmedSec > 0 ? `-${previewTake.metrics.trimmedSec}s` : "None"}
                  </p>
                </div>
                <div className="rounded-lg border border-line bg-paper-2 p-3">
                  <p className="text-xs text-ink-soft">Denoise Engine</p>
                  <p className="mt-1 text-sm font-semibold text-ink" title={previewTake.metrics.cleanup.neuralSkipped}>
                    {previewTake.metrics.cleanup.denoise === "neural"
                      ? `Neural (${previewTake.metrics.cleanup.neuralDevice ?? "local"})`
                      : `FFmpeg (${previewTake.metrics.cleanup.ffmpegStrength ?? "adaptive"})`}
                  </p>
                </div>
                <div className="rounded-lg border border-line bg-paper-2 p-3">
                  <p className="text-xs text-ink-soft">Broadcast Level</p>
                  <p className="mt-1 font-mono text-sm font-semibold text-ink">
                    {previewTake.metrics.integratedLufs} LUFS
                  </p>
                </div>
              </div>

              {previewTake.metrics.cleanup.denoise !== "neural" && (
                <p role="status" data-testid="vb-simple-cleanup" className="text-xs font-semibold text-warn">
                  Simpler cleanup used: {previewTake.metrics.cleanup.neuralSkipped ?? "the neural enhancer did not run"}. Room noise and echo are reduced less than usual.
                </p>
              )}

              <div data-testid="vb-cleanup" className="grid gap-3 rounded-xl border border-line bg-paper-2 p-4 md:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <p className="text-xs font-semibold text-ink">What the cleanup did</p>
                  <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-ink-soft">
                    {previewTake.metrics.cleanup.steps.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
                <table className="self-start text-xs text-ink">
                  <thead>
                    <tr className="text-ink-soft">
                      <th className="py-1 pr-3 text-left font-medium">Measured</th>
                      <th className="py-1 pr-3 text-right font-medium">Raw</th>
                      <th className="py-1 text-right font-medium">Master</th>
                    </tr>
                  </thead>
                  <tbody className="font-mono">
                    {(
                      [
                        ["Room noise below speech", (m: MeasuredAudio) => `${m.noiseBelowSpeechDb} dB`],
                        ["Breaths below speech", (m: MeasuredAudio) => (m.breathBelowSpeechDb === null ? "none found" : `${m.breathBelowSpeechDb} dB`)],
                        ["Digital silence", (m: MeasuredAudio) => `${m.digitalSilenceSec} s`],
                        ["Noise on/off switches", (m: MeasuredAudio) => String(m.noiseSwitches)],
                        ["Hard cuts (clicks)", (m: MeasuredAudio) => String(m.hardCuts)],
                      ] as Array<[string, (m: MeasuredAudio) => string]>
                    ).map(([label, show]) => (
                      <tr key={label} className="border-t border-line">
                        <td className="py-1 pr-3 font-sans text-ink-soft">{label}</td>
                        <td className="py-1 pr-3 text-right">{show(previewTake.metrics.measured.raw)}</td>
                        <td className="py-1 text-right">{show(previewTake.metrics.measured.master)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-col gap-3 rounded-xl border border-line bg-paper-2 p-5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                    <Volume2 className="h-4 w-4 text-select" />
                    <span>Instant A/B Preview</span>
                  </div>
                  <div className="flex items-center gap-1 rounded-lg bg-sunken p-1">
                    <Button
                      size="sm"
                      tone={compareMode === "raw" ? "select" : "ghost"}
                      onClick={() => setCompareMode("raw")}
                    >
                      Raw
                    </Button>
                    <Button
                      size="sm"
                      tone={compareMode === "master" ? "primary" : "ghost"}
                      onClick={() => setCompareMode("master")}
                    >
                      Studio Master
                    </Button>
                  </div>
                </div>
                <audio
                  key={`${previewTake.takeKind}-${compareMode}-${previewTake.masterUrl}`}
                  controls
                  className="w-full"
                  src={compareMode === "master" ? previewTake.masterUrl : previewTake.rawUrl}
                />
              </div>
            </div>
          )}

          {step === "done" && (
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
          )}
        </div>

        {/* Footer actions */}
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-line bg-paper-2 px-6 py-4">
          {step === "setup" && (
            <>
              <span className="text-xs text-ink-soft">
                {firstVoice && decks ? `About ${formatSec(decks.stats.estimatedLongSec)} to read.` : "Your recording is saved as a separate take."}
              </span>
              <Button
                tone="primary"
                disabled={!decks || decks.longDeck.length === 0}
                onClick={() => beginReading("record-long")}
              >
                <span>{firstVoice ? "Start" : `Start Take 1 (${primaryFormat})`}</span>
                <ArrowRight className="h-4 w-4" />
              </Button>
            </>
          )}

          {step === "record-long" && (
            <>
              <Button tone="ghost" disabled={isRecording || processing} onClick={() => setStep("setup")}>
                Back to script
              </Button>
            </>
          )}

          {restoring !== null && <span role="status" className="text-sm text-ink-soft">Restoring the reading at {restoring.toFixed(1)}s in a new take...</span>}
          {step === "preview-long" && !processing && (
            <>
              <Button
                tone="ghost"
                onClick={() => beginReading("record-long")}
              >
                <RotateCcw className="h-4 w-4" />
                <span>{firstVoice ? "Record again" : shortOnly ? "Re-record Short" : "Re-record Long film"}</span>
              </Button>
              {!withShort ? null : (<Button
                tone="ghost"
                onClick={() => beginReading("record-short")}
              >
                <span>Record Short</span>
                <ArrowRight className="h-4 w-4" />
              </Button>)}
              {useOrLeave}
            </>
          )}

          {step === "record-short" && (
            <>
              <Button
                tone="ghost"
                disabled={isRecording || processing}
                onClick={() => setStep(longTake ? "preview-long" : "setup")}
              >
                Back
              </Button>
            </>
          )}

          {/* Always in view, however small the window: Record or Stop, and a file instead of the microphone */}
          {(step === "record-long" || step === "record-short") && !processing && (
            <BoothRecordingControls
              isRecording={isRecording}
              startRecording={startRecording}
              stopRecording={stopRecording}
              onUpload={(file) => void uploadAndProcessTake(file, activeTakeKind)}
            />
          )}

          {step === "preview-short" && !processing && (
            <>
              <Button
                tone="ghost"
                onClick={() => beginReading("record-short")}
              >
                <RotateCcw className="h-4 w-4" />
                <span>Record Short again</span>
              </Button>
              <Button tone="ghost" onClick={() => setStep("done")}>All takes</Button>
              {useOrLeave}
            </>
          )}

          {step === "done" && (
            <>
              <Button tone="ghost" onClick={() => setStep("setup")}>
                Record Another Session
              </Button>
              <Button tone="primary" onClick={onClose}>
                Return to Studio
              </Button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
