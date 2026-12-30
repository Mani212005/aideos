/**
 * File Description: Voice Booth pop-up modal: lets the owner record Full film or Short alone in any order (also before any voice exists) for films with both shapes, keeps single-shape films question-free, shows only words to say with unclear lines recoverable in one click, offers a calm teleprompter with follow and room-noise controls behind Settings, and attaches takes explicitly via "Use for <film>".
 * Inputs and outputs: Open film metadata and toast/attach callbacks -> every take saved under its own name, and the film's narration changed only by "Use for <film>".
 * Used by: editor/src/App.tsx.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Mic,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import { useBoothVoiceFollowing } from "./useBoothVoiceFollowing";
import { BoothSetup } from "./BoothSetup";
import { BoothRecording, BoothRecordingControls } from "./BoothRecording";
import { formatSec } from "./boothDisplay";
import { CleaningSteps } from "./CleaningSteps";
import { BoothPreview } from "./BoothPreview";
import { BoothSavedTakes } from "./BoothSavedTakes";
import { useBoothTakes } from "./useBoothTakes";
import type { LineToRecord } from "../../../backend/ownVoice";
import type { SkippedSpokenLine } from "../../../backend/scriptIntake";
import { Badge, Button, Spinner } from "./ui";
import {
  decksFromSpokenBlocks,
  deckTiming,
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
  /** The film has both wide and Short shapes, so either can be recorded alone in any order. */
  withShort?: boolean;
  /** The team waits for this recording, so taking it lets them go on. */
  teamWaits: boolean;
  /** Called once a take is attached so Studio refreshes the film and shows the recorded shape. */
  onAttached?: (takeKind: "long" | "short") => void;
  onClose: () => void;
  onNotify: (tone: "success" | "warn" | "danger" | "info", message: string) => void;
}

// Re-inserts restored unclear lines into the spoken blocks in document order.
function blocksWithRestored(
  baseBlocks: readonly string[],
  skipped: readonly SkippedSpokenLine[],
  restoredIds: ReadonlySet<string>,
): { blocks: string[]; remaining: SkippedSpokenLine[] } {
  const toInsert = skipped.filter((item) => restoredIds.has(item.id));
  const remaining = skipped.filter((item) => !restoredIds.has(item.id));
  if (toInsert.length === 0) return { blocks: [...baseBlocks], remaining };
  const result: string[] = [];
  for (let i = 0; i <= baseBlocks.length; i++) {
    for (const item of toInsert) {
      if (item.insertIndex === i) result.push(item.text);
    }
    if (i < baseBlocks.length) result.push(baseBlocks[i]);
  }
  return { blocks: result, remaining };
}

// Turns a deck's lines into a tagged script string so attach knows exactly which lines were read.
function deckAsTaggedScript(deck: readonly TeleprompterLine[]): string {
  return deck.map((line) => `[NARRATION]\n${line.text}`).join("\n\n");
}

// The Voice Booth modal with Full film / Short selection, calm teleprompter and A/B polish preview.
export function VoiceBoothModal({
  open,
  filmId,
  filmTitle,
  shortOnly = false,
  withShort = false,
  teamWaits,
  onAttached,
  onClose,
  onNotify,
}: VoiceBoothModalProps) {
  const [step, setStep] = useState<BoothStep>("setup");
  const [scriptText, setScriptText] = useState("");
  const [baseDecks, setBaseDecks] = useState<VoiceBoothDecks | null>(null);
  const [filmShortLines, setFilmShortLines] = useState<string[]>([]);
  const [restoredSkippedIds, setRestoredSkippedIds] = useState<Set<string>>(() => new Set());
  const [recordChoice, setRecordChoice] = useState<"long" | "short">("long");
  const [selectedShortIndices, setSelectedShortIndices] = useState<Set<number>>(() => new Set());
  const [longVoiced, setLongVoiced] = useState(false);
  const [shortVoiced, setShortVoiced] = useState(false);
  /** Whether the film has no voice at all yet; null until the Studio has answered. */
  const [firstTime, setFirstTime] = useState<boolean | null>(null);

  const filmName = filmTitle || filmId;
  const primaryFormat = shortOnly ? "Short" : "Full film";
  const firstVoice = firstTime === true && !shortOnly;
  const primaryScript = firstVoice && !withShort ? filmName : `${filmName} (${primaryFormat})`;
  const shortScript = `${filmName} (Short)`;
  const hasOwnShortScript = filmShortLines.length > 0;

  // Apply any restored "Not read aloud" lines to produce the live decks.
  const effectiveDecks = useMemo<VoiceBoothDecks | null>(() => {
    if (!baseDecks) return null;
    if (restoredSkippedIds.size === 0) return baseDecks;
    const { blocks, remaining } = blocksWithRestored(baseDecks.spokenBlocks, baseDecks.notReadAloud, restoredSkippedIds);
    return decksFromSpokenBlocks(blocks, {
      notReadAloud: remaining,
      shortScriptLines: hasOwnShortScript ? filmShortLines : undefined,
    });
  }, [baseDecks, restoredSkippedIds, hasOwnShortScript, filmShortLines]);

  const longDeck = useMemo(() => effectiveDecks?.longDeck ?? [], [effectiveDecks]);
  const shortDeck = useMemo(() => {
    if (!effectiveDecks) return [];
    if (hasOwnShortScript) return effectiveDecks.shortDeck;
    return longDeck
      .filter((_, idx) => selectedShortIndices.has(idx))
      .map((line, pos) => ({ ...line, id: `short-${pos + 1}` }));
  }, [effectiveDecks, hasOwnShortScript, longDeck, selectedShortIndices]);

  const longStats = useMemo(() => deckTiming(longDeck), [longDeck]);
  const shortStats = useMemo(() => deckTiming(shortDeck), [shortDeck]);
  const notReadAloud = effectiveDecks?.notReadAloud ?? [];

  const activeTakeKind: "long" | "short" = step === "record-short" || step === "preview-short" ? "short" : "long";
  const activeDeck: TeleprompterLine[] = useMemo(
    () => (activeTakeKind === "short" ? shortDeck : longDeck),
    [activeTakeKind, shortDeck, longDeck],
  );
  const longReadScript = useMemo(
    () => (restoredSkippedIds.size > 0 ? deckAsTaggedScript(longDeck) : scriptText),
    [restoredSkippedIds.size, longDeck, scriptText],
  );
  const shortReadScript = useMemo(
    () => deckAsTaggedScript(shortDeck),
    [shortDeck],
  );

  const following = useBoothVoiceFollowing(open, step === "record-long" || step === "record-short" ? step : null, activeDeck);
  const { microphone, trackingMode, startVoiceTracking, setCadencePaused, resetPosition } = following;
  const { isRecording, roomNoiseMode, setMicError, startCapture, stopRecording } = microphone;

  const takes = useBoothTakes({
    filmId,
    filmName,
    primaryScript,
    shortScript,
    longReadScript,
    shortReadScript,
    activeDeck,
    roomNoiseMode,
    setStep,
    onAttached: (kind) => {
      if (kind === "short") setShortVoiced(true);
      else setLongVoiced(true);
      onAttached?.(kind);
    },
    onNotify,
    onClose,
  });
  const {
    processing, restoring, longTake, setLongTake, shortTake, setCompareMode,
    attachedByTake, linesToRecord, setLinesToRecord, attachingTakeId,
    uploadAndProcessTake, cleanCurrentNarration, attachTake,
  } = takes;

  // Apply parsed decks and seed default Short line selections.
  const applyParsedDecks = useCallback((text: string, ownShort: string[]) => {
    const parsed = text.trim() || ownShort.length > 0
      ? splitScriptIntoDecks(text, { shortScriptLines: ownShort.length > 0 ? ownShort : undefined })
      : null;
    setBaseDecks(parsed);
    setRestoredSkippedIds(new Set());
    setSelectedShortIndices(new Set(parsed?.shortIndices ?? []));
    return parsed;
  }, []);

  // Sync script text and film voice status when opening the modal for a film.
  useEffect(() => {
    if (!open) return;
    setStep("setup");
    setRecordChoice("long");
    resetPosition();
    setMicError(null);
    setCompareMode("master");
    setCadencePaused(false);
    setLinesToRecord([]);
    setFirstTime(null);
    let here = true;
    const lines = fetch(`/api/voice-booth/lines?filmId=${encodeURIComponent(filmId)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ linesToRecord?: LineToRecord[]; voiced?: boolean; shortVoiced?: boolean; shortLines?: string[] }>) : null))
      .catch(() => null);
    const script = fetch(`/api/scripts/${encodeURIComponent(filmId)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ script?: string }>) : null))
      .then((data) => (typeof data?.script === "string" ? data.script : ""))
      .catch(() => "");
    void Promise.all([lines, script]).then(([film, text]) => {
      if (!here) return;
      const ownShort = Array.isArray(film?.shortLines) ? film.shortLines : [];
      setFilmShortLines(ownShort);
      setLinesToRecord(film?.linesToRecord ?? []);
      setLongVoiced(film?.voiced === true);
      setShortVoiced(film?.shortVoiced === true);
      setScriptText(text);
      const read = applyParsedDecks(text, ownShort);
      setFirstTime(film?.voiced === false && film?.shortVoiced !== true && Boolean(read?.longDeck.length));
    });
    return () => { here = false; };
  }, [open, filmId, applyParsedDecks, resetPosition, setMicError, setCadencePaused, setCompareMode, setLinesToRecord]);

  const handleScriptChange = useCallback((text: string) => {
    setScriptText(text);
    applyParsedDecks(text, filmShortLines);
  }, [applyParsedDecks, filmShortLines]);

  const handlePutBackSkipped = useCallback((id: string) => {
    setRestoredSkippedIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      if (baseDecks && !hasOwnShortScript) {
        const { blocks } = blocksWithRestored(baseDecks.spokenBlocks, baseDecks.notReadAloud, next);
        const updated = decksFromSpokenBlocks(blocks);
        setSelectedShortIndices(new Set(updated.shortIndices));
      }
      return next;
    });
  }, [baseDecks, hasOwnShortScript]);

  const handleToggleShortLine = useCallback((index: number) => {
    setSelectedShortIndices((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }, []);

  // Starts reading a deck from its first word on the teleprompter.
  const beginReading = useCallback((target: "record-long" | "record-short") => {
    resetPosition();
    setStep(target);
  }, [resetPosition]);

  // Puts only the lines that still need the owner's voice on the teleprompter.
  const recordOnly = useCallback((lines: LineToRecord[]) => {
    const script = lines.map(({ text }) => `[NARRATION]\n${text}`).join("\n\n");
    setScriptText(script);
    applyParsedDecks(script, []);
    setLongTake(null);
    beginReading("record-long");
  }, [applyParsedDecks, beginReading, setLongTake]);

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
  const useOrLeave = !previewTake ? null : attachedByTake[previewTake.takeId] ? (
    <Button tone="primary" onClick={onClose}>Return to Studio</Button>
  ) : (
    <Button tone="primary" disabled={processing || attachingTakeId !== null} onClick={() => void attachTake(previewTake)}>
      {attachingTakeId === previewTake.takeId ? <Spinner /> : <CheckCircle2 className="h-4 w-4" />}
      <span>{teamWaits ? "Use it, the team goes on" : `Use for ${filmName}`}</span>
    </Button>
  );
  const stepIndex =
    step === "setup" ? 1
    : step === "record-long" || step === "record-short" ? 2
    : 3;

  const setupTarget: "record-long" | "record-short" = withShort && recordChoice === "short" ? "record-short" : "record-long";
  const setupDeck = setupTarget === "record-short" ? shortDeck : longDeck;
  const setupEstSec = setupTarget === "record-short" ? shortStats.estimatedSec : longStats.estimatedSec;
  const startLabel = withShort
    ? recordChoice === "short" ? "Start Short" : "Start Full film"
    : firstVoice ? "Start" : `Start (${primaryFormat})`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Guided Voice Booth"
      className="fixed inset-0 z-50 flex items-center justify-center bg-matte/80 p-2 backdrop-blur-sm sm:p-4"
    >
      <div className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-line bg-paper text-ink shadow-xl">
        {/* Header */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-line bg-paper-2 px-4 py-3 sm:px-5 sm:py-3.5">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-select-tint text-select">
              <Mic className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h2 className="truncate font-title text-base font-semibold text-ink">
                Voice Booth - {filmTitle || filmId}
              </h2>
              <p className="truncate text-xs text-ink-soft">
                {withShort
                  ? "Record the Full film, the Short, or both in any order"
                  : firstVoice ? "Read your lines, and the film gets your voice" : `${primaryFormat} script and recording`}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <div className="hidden shrink-0 items-center gap-1.5 whitespace-nowrap md:flex">
              {[
                { n: 1, label: "1. Script" },
                { n: 2, label: "2. Record" },
                { n: 3, label: "3. Polish" },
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

        {/* Open-film strip: shown when the film already has a voice */}
        {firstVoice ? null : (
          <div
            data-testid="vb-open-film"
            className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-sunken px-4 py-2 text-xs text-ink sm:px-6"
          >
            <span className="font-semibold">Open film: {filmName}</span>
            {filmName !== filmId && <span className="font-mono text-ink-soft">{filmId}</span>}
            <span className="text-ink-soft">
              Recording never changes this film's narration. Every take is kept under its own name until you choose Use for {filmName}.
            </span>
            {step === "setup" && (longVoiced || shortVoiced) && (
              <span className="ml-auto flex flex-wrap items-center gap-2">
                {longVoiced && (
                  <Button
                    size="sm"
                    tone="ghost"
                    data-testid="vb-clean-narration"
                    disabled={processing}
                    onClick={() => void cleanCurrentNarration("long")}
                    title="Make a cleaned copy of the narration this film already uses, same timing"
                  >
                    {processing ? <Spinner /> : <Sparkles className="h-4 w-4" />}
                    <span>Clean current narration</span>
                  </Button>
                )}
                {withShort && shortVoiced && (
                  <Button
                    size="sm"
                    tone="ghost"
                    disabled={processing}
                    onClick={() => void cleanCurrentNarration("short")}
                    title="Make a cleaned copy of this film's Short narration (reel/voiceover.wav), same timing"
                  >
                    <span>Clean Short narration</span>
                  </Button>
                )}
              </span>
            )}
          </div>
        )}

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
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
              primaryScript={primaryScript}
              primaryFormat={primaryFormat}
              withShort={withShort}
              recordChoice={recordChoice}
              onRecordChoice={setRecordChoice}
              longDeck={longDeck}
              shortDeck={shortDeck}
              longStats={longStats}
              shortStats={shortStats}
              hasOwnShortScript={hasOwnShortScript}
              selectedShortIndices={selectedShortIndices}
              onToggleShortLine={handleToggleShortLine}
              notReadAloud={notReadAloud}
              onPutBackSkipped={handlePutBackSkipped}
              longVoiced={longVoiced}
              shortVoiced={shortVoiced}
              onScriptChange={handleScriptChange}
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
            <BoothPreview
              step={step}
              previewTake={previewTake}
              filmId={filmId}
              filmName={filmName}
              primaryScript={primaryScript}
              shortScript={shortScript}
              takes={takes}
            />
          )}

          {step === "done" && (
            <BoothSavedTakes
              filmName={filmName}
              primaryScript={primaryScript}
              shortScript={shortScript}
              takes={takes}
            />
          )}
        </div>

        {/* Footer actions */}
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-line bg-paper-2 px-4 py-3 sm:px-6 sm:py-4">
          {step === "setup" && (
            <>
              <span className="text-xs text-ink-soft">
                {setupDeck.length > 0
                  ? `About ${formatSec(setupEstSec)} to read.`
                  : "Your recording is saved as a separate take."}
              </span>
              <Button
                tone="primary"
                data-testid="vb-start-recording"
                disabled={setupDeck.length === 0}
                onClick={() => beginReading(setupTarget)}
              >
                <span>{startLabel}</span>
                <ArrowRight className="h-4 w-4" />
              </Button>
            </>
          )}

          {(step === "record-long" || step === "record-short") && (
            <Button tone="ghost" disabled={isRecording || processing} onClick={() => setStep("setup")}>
              Back to script
            </Button>
          )}

          {restoring !== null && (
            <span role="status" className="text-sm text-ink-soft">
              Restoring the reading at {restoring.toFixed(1)}s in a new take...
            </span>
          )}

          {step === "preview-long" && !processing && (
            <>
              <Button tone="ghost" onClick={() => beginReading("record-long")}>
                <RotateCcw className="h-4 w-4" />
                <span>{firstVoice ? "Record again" : shortOnly ? "Re-record Short" : "Re-record Full film"}</span>
              </Button>
              {withShort && (
                <Button tone="ghost" onClick={() => beginReading("record-short")}>
                  <span>Record Short</span>
                  <ArrowRight className="h-4 w-4" />
                </Button>
              )}
              {useOrLeave}
            </>
          )}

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
              <Button tone="ghost" onClick={() => beginReading("record-short")}>
                <RotateCcw className="h-4 w-4" />
                <span>Record Short again</span>
              </Button>
              {withShort && (
                <Button tone="ghost" onClick={() => beginReading("record-long")}>
                  <span>Record Full film</span>
                  <ArrowRight className="h-4 w-4" />
                </Button>
              )}
              {(longTake || shortTake) && (
                <Button tone="ghost" onClick={() => setStep("done")}>All takes</Button>
              )}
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
