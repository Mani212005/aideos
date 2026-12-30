/**
 * File Description: The verify stage of runProduction: holds every exported video (canvas or Cinema,
 * long or short) to the export gate, checks rendered dimensions, audio levels, duration, and story
 * silences, and writes contact sheets into the package's review folder.
 * Inputs and outputs: plain verify stage inputs (exported outputs, package dir, channel/production settings, progress callback) -> warnings produced by verification.
 * Used by: backend/pipeline/run.ts, backend/pipeline/pipeline.test.ts.
 */

import fsp from "fs/promises";
import path from "path";
import { CAPTION_FRAMES } from "../../src/dl/captionPlacement";
import type { ProductionControls } from "../../src/dl/productionControls";
import type { Film } from "../../src/dl/schema";
import { assertFilmFinished } from "../exportGate";
import { stageSegments, storyRanges } from "../stageTimeline";
import { analyseAudio, contactSheet, verifyCinemaOutput } from "./render";
import type { ProductionFormat, RenderedOutput } from "./types";

/** One exported video, with what its checks need: the canvas film it was drawn from (none for Cinema) and how long its story should run. */
export interface ExportedOutput {
  output: RenderedOutput;
  film?: Film;
  storySec: number;
  /** True when this run's render job already held the film to the export gate. */
  gated?: boolean;
}

/** Inputs for verifying exported outputs after rendering. */
export interface VerifyOutputsInput {
  outputs: ExportedOutput[];
  pkgDir: string;
  channelSlug?: string;
  production?: ProductionControls;
  allowSilencePauses?: boolean;
  silenceToleranceSec?: number;
  renderFrames?: [number, number];
  skipVerify?: boolean;
  onProgress: (message: string) => void;
}

interface SilenceCheck {
  format: ProductionFormat;
  silences: Array<{ startSec: number; durationSec: number }>;
  allowSilencePauses?: boolean;
  silenceToleranceSec?: number;
}

/**
 * Verifies every exported output: runs Cinema review or the canvas export gate (when not partial
 * and not already gated by the render job), checks dimensions, audio loudness, length and story
 * silences, and writes contact sheets. skipVerify only drops probing of canvas videos, never the gate.
 */
export async function verifyOutputs(input: VerifyOutputsInput): Promise<string[]> {
  const { outputs, pkgDir, channelSlug, production, allowSilencePauses, silenceToleranceSec, renderFrames, skipVerify, onProgress } = input;
  const warnings: string[] = [];
  for (const { output, film, gated } of outputs) {
    if (!film) {
      const unchecked = await verifyCinemaOutput(output, { channel: channelSlug, controls: production });
      if (unchecked.length) warnings.push(`${output.format}: the reviewer did not check ${unchecked.join(", ")}`);
    } else if (renderFrames) onProgress(`${output.format}: not checked by the export gate, because only frames ${renderFrames.join(" to ")} were rendered`);
    else if (!gated) await assertFilmFinished(film, output.format, (message) => onProgress(message));
  }
  if (skipVerify && outputs.every(({ film }) => film)) {
    onProgress("the probe of the rendered video was skipped at the caller's request");
    return warnings;
  }
  const reviewDir = path.join(pkgDir, "review");
  await fsp.mkdir(reviewDir, { recursive: true });
  for (const { output, film, storySec } of outputs) {
    const spec = CAPTION_FRAMES[output.format];
    if (output.width !== spec.width || output.height !== spec.height) {
      warnings.push(`${output.format} rendered at ${output.width}x${output.height}, expected ${spec.width}x${spec.height}`);
    }
    const audio = analyseAudio(output.path);
    const silence = { silences: audio.silences, allowSilencePauses, silenceToleranceSec };
    warnings.push(...(film
      ? deliveredOutputWarnings({ film, format: output.format, durationSec: output.durationSec, narrationSec: storySec, renderFrames, ...silence })
      : cinemaOutputWarnings({ format: output.format, durationSec: output.durationSec, storySec, ...silence })));
    if (audio.channels === 0) warnings.push(`${output.format} has no audio stream`);
    if (audio.peakDb > -0.5) warnings.push(`${output.format} peaks at ${audio.peakDb.toFixed(2)} dBFS; that is clipping territory`);

    contactSheet(output.path, path.join(reviewDir, `${output.format}-sheet.jpg`), { count: 12, columns: 4 });
    onProgress(`${output.format}: peak ${audio.peakDb.toFixed(1)} dBFS, contact sheet written`);
  }
  return warnings;
}

/**
 * The verify stage's length and silence findings for one rendered output. A full render runs the
 * narration plus the format's end card (src/dl/delivery.ts); a partial render (renderFrames) only
 * the window it was asked for. Only the story is held to having no long silence, because the end
 * card may be quiet by design.
 */
export function deliveredOutputWarnings(input: SilenceCheck & {
  film: Film;
  durationSec: number;
  narrationSec: number;
  renderFrames?: [number, number];
}): string[] {
  const { film, format, durationSec, narrationSec, silences, renderFrames, allowSilencePauses, silenceToleranceSec } = input;
  const warnings: string[] = [];
  const delivery = stageSegments(film, format);
  const cardSec = delivery.card ? delivery.card.durationInFrames / delivery.fps : 0;
  const expected = renderFrames ? (renderFrames[1] - renderFrames[0] + 1) / film.fps : narrationSec + cardSec;
  if (Math.abs(durationSec - expected) > 1.0) {
    warnings.push(
      `${format} runs ${durationSec.toFixed(2)}s but the ${film.production?.voice === "off" ? "authored timing" : "narration"}` +
        `${cardSec > 0 && !renderFrames ? ` plus the ${cardSec.toFixed(1)}s end card` : ""} is ` +
        `${expected.toFixed(2)}s${film.production?.voice === "off" ? "" : "; picture and voice are not the same length"}`,
    );
  }
  const storyEndFrame = delivery.segments[0].to;
  const storyEndSec = renderFrames
    ? Math.max(0, Math.min(renderFrames[1] + 1, storyEndFrame) - renderFrames[0]) / delivery.fps
    : storyEndFrame / delivery.fps;
  return [...warnings, ...longSilenceWarnings({ format, storyEndSec, silences, allowSilencePauses, silenceToleranceSec })];
}

// Finds the first silence inside the story that is too long to be a pause.
function longSilenceWarnings({ format, silences, storyEndSec, allowSilencePauses, silenceToleranceSec }: SilenceCheck & { storyEndSec: number }): string[] {
  const maxSilenceSec = allowSilencePauses ? Math.max(2.5, silenceToleranceSec ?? 2.5) : 2.5;
  const longSilence = storyRanges(silences.map((s) => ({ start: s.startSec, end: s.startSec + s.durationSec })), storyEndSec)
    .map((s) => ({ startSec: s.start, durationSec: s.end - s.start }))
    .find((s) => s.durationSec > maxSilenceSec);
  return longSilence ? [`${format} has ${longSilence.durationSec.toFixed(1)}s of silence at ${longSilence.startSec.toFixed(1)}s`] : [];
}

// The verify stage's length and silence findings for a Cinema video, whose program has no end card of its own.
function cinemaOutputWarnings({ durationSec, storySec, ...silence }: SilenceCheck & { durationSec: number; storySec: number }): string[] {
  return [
    ...(Math.abs(durationSec - storySec) > 1.0 ? [`${silence.format} runs ${durationSec.toFixed(2)}s but its Cinema timeline is ${storySec.toFixed(2)}s`] : []),
    ...longSilenceWarnings({ ...silence, storyEndSec: storySec }),
  ];
}
