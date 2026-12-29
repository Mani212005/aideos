/**
 * File Description: High-level Cinema orchestration runner connecting cue resolution, camera moves, atlas building, library music and layered effects, Metal/software rendering, HUD checking, and evidence export. The film's cadence holds each drawn picture for its frame count, and its pauses re-time the narration's silences.
 * Inputs and outputs: Cinema manifest path, word timings, optional narration WAV, and render options -> MP4, WAV stems, contact sheets, and cinema-evidence.json.
 * Used by: backend/cinema/cli.ts, backend/cinema/cinema.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { decodeWav, type TimedWord } from "../pcm";
import { resolveCinemaTimeline, resolveFrameContext, type ResolvedCinemaTimeline } from "./cues";
import { buildCinemaAtlas, type BuiltAtlas } from "./craft/atlas";
import { renderCinemaSoundtrack, type AudioMasterMetrics } from "./craft/audioSynth";
import { loadCinemaSoundAssets } from "./craft/libraryAudio";
import {
  evaluateHudSafety,
  overlayHudZonesOnFrame,
  writeContactSheetJpeg,
  type HudCheckSummary,
  type SheetPanel,
} from "./craft/hudOverlay";
import { CinemaStageBuilder, type PackedFrame, type ScreenRect } from "./craft/math3d";
import { renderFrames, renderFramesToMp4, type CinemaRenderBackend, type RenderStageMetrics } from "./craft/metalStage";
import { applyDarkroomToRgbaBatch } from "./darkroom";
import {
  buildDarkroomFiltergraph,
  resolveDarkroomFinish,
  type DarkroomManifestChoice,
  type DarkroomPresetId,
} from "./darkroom/presets";
import { writeCinemaEvidence, type CinemaEvidence } from "./evidence";
import { quantizeNarrationPauses } from "./rhythm";
import { parseCinemaManifest, type CinemaManifest } from "./schema";
import { loadCinemaScene, type CinemaSceneProgram } from "./sceneProgram";
import { PAUSE_RESTS, type Cadence, type Pauses } from "../../src/dl/productionControls";

// Reads word timings from a JSON file accepting either `{ words: [...] }` or a bare TimedWord[].
export function loadTimedWords(wordsPath: string): TimedWord[] {
  const raw = JSON.parse(fs.readFileSync(wordsPath, "utf8")) as { words?: TimedWord[] } | TimedWord[];
  const list = Array.isArray(raw) ? raw : raw.words;
  if (!Array.isArray(list)) {
    throw new Error(`Expected word timings array in ${wordsPath}`);
  }
  return list;
}

// Loads a Cinema manifest JSON file and validates it against aideos.cinema/1.
export function loadCinemaManifest(manifestPath: string): CinemaManifest {
  const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as unknown;
  return parseCinemaManifest(raw);
}

export interface CinemaRenderOptions {
  sceneProgram?: CinemaSceneProgram;
  manifestPath: string;
  wordsPath?: string;
  wordsOverride?: TimedWord[];
  narrationWavPath?: string;
  outDir: string;
  mp4Name?: string;
  evidenceName?: string;
  backend?: CinemaRenderBackend;
  width?: number;
  height?: number;
  preferSoftwareAtlas?: boolean;
  generateSheets?: boolean;
  /** The film's cadence (a channel rule's, or the run's): frame rate and picture hold. Without it every frame is drawn. */
  cadence?: { id: Cadence; fps: number; holdFrames: number };
  /** The film's narration pauses (PAUSE_RESTS). Without them the manifest's score.quantizePauses decides. */
  pauses?: Pauses;
  /** Optional Darkroom finishing choice overriding manifest.darkroom (preset id or "none"). */
  darkroom?: DarkroomManifestChoice;
}

/** Complete artifact bundle produced by renderCinemaFilm. */
export interface CinemaRenderResult {
  timeline: ResolvedCinemaTimeline;
  atlas: BuiltAtlas;
  mp4Path: string;
  evidencePath: string;
  evidence: CinemaEvidence;
  contactSheetPath: string | null;
  hudSheetPath: string | null;
  audioMetrics: AudioMasterMetrics;
  renderMetrics: RenderStageMetrics;
  hudCheck: HudCheckSummary;
}

// Returns the smallest rectangle covering both inputs (or the second when the first is absent).
function unionRect(a: ScreenRect | undefined, b: ScreenRect): ScreenRect {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

// Returns the frame whose picture a frame shows under a picture hold: each held picture starts on the shot's first frame,
// so a cut lands on its own frame and never shows the previous shot's picture.
export function heldFrame(frame: number, shotStartFrame: number, holdFrames: number): number {
  if (holdFrames <= 1 || frame <= shotStartFrame) return frame;
  return frame - ((frame - shotStartFrame) % holdFrames);
}

// Resolves what a frame shows under a picture hold: the context of its held frame (the frame itself without a hold).
export function heldFrameContext(timeline: ResolvedCinemaTimeline, frameIndex: number, holdFrames: number): ReturnType<typeof resolveFrameContext> {
  const own = resolveFrameContext(timeline, frameIndex);
  const held = heldFrame(frameIndex, own.shot.startFrame, holdFrames);
  return held === frameIndex ? own : resolveFrameContext(timeline, held);
}

// Evaluates a list of frame indices through the scene program and captures caption/focal screen rects.
// A picture hold above 1 (a cadence on twos or threes) draws each frame from its held frame's context,
// while the stage grain still changes every frame.
export function buildPackedFrames(
  timeline: ResolvedCinemaTimeline,
  scene: CinemaSceneProgram,
  atlas: BuiltAtlas,
  frameIndices: readonly number[],
  holdFrames = 1,
): {
  frames: PackedFrame[];
  captionRects: Record<string, ScreenRect>;
  focalRects: Record<string, ScreenRect>;
} {
  const frames: PackedFrame[] = [];
  const captionRects: Record<string, ScreenRect> = {};
  const focalRects: Record<string, ScreenRect> = {};

  for (const frameIndex of frameIndices) {
    const ctx = heldFrameContext(timeline, frameIndex, holdFrames);
    const stage = new CinemaStageBuilder(atlas.meta, frameIndex, timeline.manifest.width, timeline.manifest.height);
    stage.setCameraMove(ctx.camera);
    scene.renderFrame(ctx, stage, atlas.meta);
    const packed = stage.pack();
    frames.push(packed);

    if (ctx.activeCaption && packed.captionRect && !captionRects[ctx.activeCaption.id]) {
      captionRects[ctx.activeCaption.id] = packed.captionRect;
    }
    if (packed.focalRect) {
      // A camera move changes where the subject lands, so the HUD check sees the union over every frame of the shot.
      focalRects[ctx.shot.id] = unionRect(focalRects[ctx.shot.id], packed.focalRect);
    }
  }

  return { frames, captionRects, focalRects };
}

// Selects representative sample frame indices covering every shot and midpoint of key actions.
export function selectRepresentativeFrames(timeline: ResolvedCinemaTimeline): number[] {
  const picks = new Set<number>();
  for (const shot of timeline.shots) {
    const span = shot.frameCount;
    const mid = shot.startFrame + Math.floor(span * 0.55);
    picks.add(Math.min(shot.endFrame - 1, Math.max(shot.startFrame, mid)));
    if (span >= 45) {
      const early = shot.startFrame + Math.floor(span * 0.22);
      const late = shot.startFrame + Math.floor(span * 0.82);
      picks.add(Math.min(shot.endFrame - 1, early));
      picks.add(Math.min(shot.endFrame - 1, late));
    }
  }
  return [...picks].sort((a, b) => a - b);
}

// Prepares narration PCM and optionally applies BPM grid pause quantization. The film's pauses win over the manifest:
// `as-spoken` keeps the recorded silences, `tight` and `long` re-place them with their own rests.
export function prepareNarration(
  manifest: CinemaManifest,
  wordsInput: readonly TimedWord[],
  narrationWavPath?: string,
  pauses?: Pauses,
): { words: TimedWord[]; mono: Float32Array; sampleRate: number } {
  let mono: Float32Array;
  let sampleRate: number;
  if (narrationWavPath) {
    const decoded = decodeWav(fs.readFileSync(narrationWavPath));
    sampleRate = decoded.sampleRate;
    if (decoded.channels === 1) {
      mono = decoded.samples;
    } else {
      const frames = Math.floor(decoded.samples.length / decoded.channels);
      mono = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        mono[i] = decoded.samples[i * decoded.channels];
      }
    }
  } else {
    sampleRate = manifest.sampleRate;
    const estEnd = wordsInput.length > 0 ? Math.max(...wordsInput.map((w) => w.end)) + manifest.tailPadSec + 1.0 : 5;
    mono = new Float32Array(Math.max(1, Math.round(estEnd * sampleRate)));
    console.warn("No narration WAV file provided; the voice stem is silent.");
  }

  const rests = pauses && pauses !== "as-spoken" ? PAUSE_RESTS[pauses] : undefined;
  if (rests || (manifest.score.quantizePauses && pauses !== "as-spoken")) {
    const quantized = quantizeNarrationPauses(mono, sampleRate, wordsInput, {
      bpm: manifest.score.bpm,
      subdivision: manifest.score.pauseGridSubdivision,
      tailPadSec: manifest.tailPadSec,
      fps: manifest.fps,
      ...(rests ? { clauseRestSec: rests.clauseSec, sentenceRestSec: rests.sentenceSec } : {}),
    });
    return { words: quantized.words, mono: quantized.samples, sampleRate };
  }
  return { words: wordsInput.map((w) => ({ ...w })), mono, sampleRate };
}

// Maps the caption and focal rects of a film into the HUD safety check at the manifest's own size.
export function checkHud(
  manifest: CinemaManifest,
  captionRects: Record<string, ScreenRect>,
  focalRects: Record<string, ScreenRect>,
): HudCheckSummary {
  return evaluateHudSafety(
    manifest.width,
    manifest.height,
    Object.entries(captionRects).map(([id, rect]) => ({ id, rect })),
    Object.entries(focalRects).map(([id, rect]) => ({ id, rect })),
  );
}

// Renders the representative frames and writes the clean contact sheet and the HUD sheet beside them, scaling the virtual rects to the render size.
async function writeCinemaSheets(options: {
  manifest: CinemaManifest;
  frames: readonly PackedFrame[];
  sampledFrames: readonly number[];
  atlas: BuiltAtlas;
  width: number;
  height: number;
  backend?: CinemaRenderBackend;
  outDir: string;
  darkroom?: DarkroomPresetId;
}): Promise<{ contactSheetPath: string; hudSheetPath: string }> {
  const { manifest, frames, sampledFrames, atlas, width, height, backend, outDir, darkroom } = options;
  const samplePacked = sampledFrames.map((idx) => frames[idx]);
  const { rgbaFrames: rawRgbaFrames } = await renderFrames(samplePacked, {
    width,
    height,
    atlasMeta: atlas.meta,
    atlasRawPath: atlas.rawPath,
    backend,
  });
  const rgbaFrames = darkroom
    ? await applyDarkroomToRgbaBatch(rawRgbaFrames, width, height, darkroom)
    : rawRgbaFrames;

  const sx = width / manifest.width;
  const sy = height / manifest.height;
  const scaleRect = (r: ScreenRect | null): ScreenRect | null =>
    r
      ? {
          x: Math.round(r.x * sx),
          y: Math.round(r.y * sy),
          width: Math.round(r.width * sx),
          height: Math.round(r.height * sy),
        }
      : null;

  const cleanPanels: SheetPanel[] = rgbaFrames.map((rgba) => ({ rgba, width, height }));
  const hudPanels: SheetPanel[] = rgbaFrames.map((rgba, idx) => ({
    rgba: overlayHudZonesOnFrame(rgba, width, height, {
      captionRect: scaleRect(samplePacked[idx].captionRect),
      focalRect: scaleRect(samplePacked[idx].focalRect),
    }),
    width,
    height,
  }));

  const contactSheetPath = path.join(outDir, "contact-sheet.jpg");
  const hudSheetPath = path.join(outDir, "hud-sheet.jpg");
  writeContactSheetJpeg(cleanPanels, contactSheetPath);
  writeContactSheetJpeg(hudPanels, hudSheetPath);
  return { contactSheetPath, hudSheetPath };
}

// Runs the complete Cinema production pipeline: cues -> atlas -> audio stems -> MP4 -> contact/HUD sheets -> evidence.
export async function renderCinemaFilm(options: CinemaRenderOptions): Promise<CinemaRenderResult> {
  const manifest = loadCinemaManifest(options.manifestPath);
  const cadence = options.cadence;
  if (cadence && manifest.fps !== cadence.fps) {
    throw new Error(`The film's cadence ${cadence.id} renders at ${cadence.fps} fps, but ${options.manifestPath} sets fps ${manifest.fps}.`);
  }
  const wordsPath = options.wordsPath ?? path.join(path.dirname(options.manifestPath), "words.json");
  const rawWords = options.wordsOverride ?? loadTimedWords(wordsPath);
  const scene = options.sceneProgram ?? (await loadCinemaScene(options.manifestPath, manifest.scene)).program;

  const outDir = path.resolve(options.outDir);
  fs.mkdirSync(outDir, { recursive: true });

  const { words, mono, sampleRate } = prepareNarration(manifest, rawWords, options.narrationWavPath, options.pauses);
  const timeline = resolveCinemaTimeline(manifest, words);
  fs.writeFileSync(path.join(outDir, "rendered-words.json"), JSON.stringify({ words }, null, 2) + "\n");
  const atlasSpec = scene.buildAtlasSpec(timeline);
  const atlas = buildCinemaAtlas(atlasSpec, path.join(outDir, "atlas"), {
    preferSoftware: options.preferSoftwareAtlas,
  });

  const allFrameIndices = Array.from({ length: timeline.frameCount }, (_, i) => i);
  const { frames, captionRects, focalRects } = buildPackedFrames(timeline, scene, atlas, allFrameIndices, cadence?.holdFrames ?? 1);

  const width = options.width ?? manifest.width;
  const height = options.height ?? manifest.height;

  const hudCheck = checkHud(manifest, captionRects, focalRects);

  const stemsDir = path.join(outDir, "stems");
  const audioMetrics = renderCinemaSoundtrack(timeline, mono, sampleRate, stemsDir, loadCinemaSoundAssets(timeline));

  const darkroom = resolveDarkroomFinish(options.darkroom ?? manifest.darkroom).preset ?? undefined;
  const mp4Name = options.mp4Name ?? `${manifest.id}.mp4`;
  const mp4Path = path.join(outDir, mp4Name);
  const renderMetrics = await renderFramesToMp4(frames, audioMetrics.stems.masterPath, mp4Path, {
    width,
    height,
    fps: timeline.fps,
    atlasMeta: atlas.meta,
    atlasRawPath: atlas.rawPath,
    backend: options.backend,
    ...(darkroom ? { videoFilter: buildDarkroomFiltergraph(darkroom) } : {}),
  });

  let contactSheetPath: string | null = null;
  let hudSheetPath: string | null = null;
  if (options.generateSheets !== false) {
    ({ contactSheetPath, hudSheetPath } = await writeCinemaSheets({
      manifest, frames, sampledFrames: selectRepresentativeFrames(timeline), atlas, width, height, backend: options.backend, outDir, darkroom,
    }));
  }

  const evidencePath = path.join(outDir, options.evidenceName ?? (mp4Name.replace(/\.mp4$/i, "") === manifest.id ? "cinema-evidence.json" : `${mp4Name.replace(/\.mp4$/i, "")}.cinema-evidence.json`));
  const evidence = writeCinemaEvidence({
    mp4Path,
    width,
    height,
    evidencePath,
    timeline,
    captionRects,
    hudCheck,
    audioMetrics,
    renderMetrics,
    atlasBackend: atlas.backend,
    cadence,
    pauses: options.pauses,
    darkroom,
  });

  return {
    timeline,
    atlas,
    mp4Path,
    evidencePath,
    evidence,
    contactSheetPath,
    hudSheetPath,
    audioMetrics,
    renderMetrics,
    hudCheck,
  };
}

// Re-renders a single named shot quickly into its own MP4 clip and contact sheet.
export async function renderCinemaShot(options: {
  sceneProgram?: CinemaSceneProgram;
  manifestPath: string;
  shotId: string;
  wordsPath?: string;
  narrationWavPath?: string;
  outDir: string;
  backend?: CinemaRenderBackend;
  width?: number;
  height?: number;
  /** Frames each drawn picture is held (the film's cadence); 1 draws every frame. */
  holdFrames?: number;
  /** The film's narration pauses, applied to the source words and the recording together, as in the film. */
  pauses?: Pauses;
  /** Optional Darkroom finishing choice overriding manifest.darkroom (preset id or "none"). */
  darkroom?: DarkroomManifestChoice;
}): Promise<{
  shotId: string;
  startFrame: number;
  endFrame: number;
  frameCount: number;
  mp4Path: string;
  renderMetrics: RenderStageMetrics;
}> {
  const manifest = loadCinemaManifest(options.manifestPath);
  const wordsPath = options.wordsPath ?? path.join(path.dirname(options.manifestPath), "words.json");
  const rawWords = loadTimedWords(wordsPath);
  const scene = options.sceneProgram ?? (await loadCinemaScene(options.manifestPath, manifest.scene)).program;
  const outDir = path.resolve(options.outDir);
  fs.mkdirSync(outDir, { recursive: true });

  const { words, mono, sampleRate } = prepareNarration(manifest, rawWords, options.narrationWavPath, options.pauses);
  const timeline = resolveCinemaTimeline(manifest, words);
  const shot = timeline.shots.find((s) => s.id === options.shotId);
  if (!shot) {
    throw new Error(`Unknown shot "${options.shotId}". Available shots: ${timeline.shots.map((s) => s.id).join(", ")}`);
  }

  const atlas = buildCinemaAtlas(scene.buildAtlasSpec(timeline), path.join(outDir, "atlas"));
  const indices = Array.from({ length: shot.frameCount }, (_, i) => shot.startFrame + i);
  const { frames } = buildPackedFrames(timeline, scene, atlas, indices, options.holdFrames ?? 1);

  const stemsDir = path.join(outDir, "stems");
  const audioMetrics = renderCinemaSoundtrack(timeline, mono, sampleRate, stemsDir, loadCinemaSoundAssets(timeline));
  const width = options.width ?? manifest.width;
  const height = options.height ?? manifest.height;
  const mp4Path = path.join(outDir, `${manifest.id}-${shot.id}.mp4`);
  const darkroom = resolveDarkroomFinish(options.darkroom ?? manifest.darkroom).preset ?? undefined;

  const renderMetrics = await renderFramesToMp4(frames, audioMetrics.stems.masterPath, mp4Path, {
    width,
    height,
    fps: timeline.fps,
    atlasMeta: atlas.meta,
    atlasRawPath: atlas.rawPath,
    backend: options.backend,
    ...(darkroom ? { videoFilter: buildDarkroomFiltergraph(darkroom) } : {}),
  });

  return {
    shotId: shot.id,
    startFrame: shot.startFrame,
    endFrame: shot.endFrame,
    frameCount: shot.frameCount,
    mp4Path,
    renderMetrics,
  };
}

// Verifies byte-for-byte determinism between sequential and shuffled random-order rendering across cut boundaries.
export async function verifyCinemaDeterminism(options: {
  manifestPath: string;
  wordsPath?: string;
  frames?: number[];
  backend?: CinemaRenderBackend;
  width?: number;
  height?: number;
  workDir: string;
}): Promise<{
  passed: boolean;
  checkedFrames: number[];
  mismatches: number[];
  sequentialMetrics: RenderStageMetrics;
  randomMetrics: RenderStageMetrics;
}> {
  const manifest = loadCinemaManifest(options.manifestPath);
  const wordsPath = options.wordsPath ?? path.join(path.dirname(options.manifestPath), "words.json");
  const rawWords = loadTimedWords(wordsPath);
  const { program: scene } = await loadCinemaScene(options.manifestPath, manifest.scene);
  const timeline = resolveCinemaTimeline(manifest, rawWords);
  const atlas = buildCinemaAtlas(scene.buildAtlasSpec(timeline), path.join(options.workDir, "atlas"));

  // Default frames straddle the primary edit cut (N-1, N, N+1) plus start and end frames.
  const cutFrame = timeline.edits.length > 0 ? timeline.edits[timeline.edits.length - 1].frame : Math.min(1, timeline.frameCount - 1);
  const defaultFrames = [
    Math.max(0, cutFrame - 1),
    cutFrame,
    Math.min(timeline.frameCount - 1, cutFrame + 1),
  ];
  const checkedFrames = options.frames && options.frames.length > 0 ? options.frames : defaultFrames;
  const shuffledOrder =
    checkedFrames.length >= 3
      ? [checkedFrames[2], checkedFrames[0], checkedFrames[1], ...checkedFrames.slice(3)]
      : [...checkedFrames].reverse();

  const width = options.width ?? 360;
  const height = options.height ?? 640;

  const seqPacked = buildPackedFrames(timeline, scene, atlas, checkedFrames).frames;
  const rndPacked = buildPackedFrames(timeline, scene, atlas, shuffledOrder).frames;

  const seqRes = await renderFrames(seqPacked, {
    width,
    height,
    atlasMeta: atlas.meta,
    atlasRawPath: atlas.rawPath,
    backend: options.backend,
  });

  const rndRes = await renderFrames(rndPacked, {
    width,
    height,
    atlasMeta: atlas.meta,
    atlasRawPath: atlas.rawPath,
    backend: options.backend,
  });

  const rndByFrame = new Map<number, Buffer>();
  shuffledOrder.forEach((fIdx, i) => rndByFrame.set(fIdx, rndRes.rgbaFrames[i]));

  const mismatches: number[] = [];
  checkedFrames.forEach((fIdx, i) => {
    const seqBuf = seqRes.rgbaFrames[i];
    const rndBuf = rndByFrame.get(fIdx)!;
    if (Buffer.compare(seqBuf, rndBuf) !== 0) {
      mismatches.push(fIdx);
    }
  });

  return {
    passed: mismatches.length === 0,
    checkedFrames,
    mismatches,
    sequentialMetrics: seqRes.metrics,
    randomMetrics: rndRes.metrics,
  };
}

// Generates a platform HUD proof sheet and returns programmatic overlap results for a Cinema manifest.
export async function generateCinemaHudSheet(options: {
  manifestPath: string;
  wordsPath?: string;
  outDir: string;
  backend?: CinemaRenderBackend;
  width?: number;
  height?: number;
}): Promise<{
  hudSheetPath: string;
  contactSheetPath: string;
  hudCheck: HudCheckSummary;
  sampledFrames: number[];
}> {
  const manifest = loadCinemaManifest(options.manifestPath);
  const wordsPath = options.wordsPath ?? path.join(path.dirname(options.manifestPath), "words.json");
  const rawWords = loadTimedWords(wordsPath);
  const { program: scene } = await loadCinemaScene(options.manifestPath, manifest.scene);
  const timeline = resolveCinemaTimeline(manifest, rawWords);

  const outDir = path.resolve(options.outDir);
  fs.mkdirSync(outDir, { recursive: true });
  const atlas = buildCinemaAtlas(scene.buildAtlasSpec(timeline), path.join(outDir, "atlas"));

  const allIndices = Array.from({ length: timeline.frameCount }, (_, i) => i);
  const { frames, captionRects, focalRects } = buildPackedFrames(timeline, scene, atlas, allIndices);
  const hudCheck = checkHud(manifest, captionRects, focalRects);

  const width = options.width ?? manifest.width;
  const height = options.height ?? manifest.height;
  const sampledFrames = selectRepresentativeFrames(timeline);
  const { contactSheetPath, hudSheetPath } = await writeCinemaSheets({
    manifest, frames, sampledFrames, atlas, width, height, backend: options.backend, outDir,
  });

  return { hudSheetPath, contactSheetPath, hudCheck, sampledFrames };
}
