/**
 * File Description: Shows a saved Voice Booth take, its cleanup measurements and the raw and mastered recordings.
 * Inputs and outputs: Selected take, film labels and take controls -> preview, attachment status, comparison and restore actions.
 * Used by: editor/src/components/VoiceBoothModal.tsx.
 */

import { Volume2 } from "lucide-react";
import { SaidLines } from "./team/TakeRecording";
import { Badge, Button, Spinner } from "./ui";
import type { MeasuredAudio, ProcessedTake, useBoothTakes } from "./useBoothTakes";

interface BoothPreviewProps {
  step: "preview-long" | "preview-short";
  previewTake: ProcessedTake;
  filmId: string;
  filmName: string;
  primaryScript: string;
  shortScript: string;
  takes: Pick<ReturnType<typeof useBoothTakes>,
    "processing" | "restoring" | "compareMode" | "setCompareMode" | "attachedByTake" | "attachingTakeId" | "uploadAndProcessTake"
  >;
}

export function BoothPreview({
  step, previewTake, filmId, filmName, primaryScript, shortScript, takes,
}: BoothPreviewProps) {
  const {
    processing, restoring, compareMode, setCompareMode, attachedByTake, attachingTakeId, uploadAndProcessTake,
  } = takes;

  return (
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
  );
}
