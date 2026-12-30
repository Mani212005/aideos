/**
 * File Description: Verifiable sidecar evidence writer and hash validator (aideos.cinema-evidence/1) stored alongside every rendered Cinema MP4.
 * Inputs and outputs: Rendered MP4 path, ResolvedCinemaTimeline, caption rects, HUD check summary, and audio/render telemetry -> cinema-evidence.json (edits, captions, cues, camera moves, music identity, mix levels, effect events and visual pacing, and the film's cadence and narration pauses).
 * Used by: backend/cinema/runner.ts, backend/cinema/cli.ts, backend/cinema/cinema.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import type { ResolvedCinemaTimeline } from "./cues";
import type { AudioMasterMetrics, CinemaEffectRecord, CinemaMixLevels, CinemaMusicRecord } from "./craft/audioSynth";
import type { HudCheckSummary } from "./craft/hudOverlay";
import type { ScreenRect } from "./craft/math3d";
import type { RenderStageMetrics } from "./craft/metalStage";
import type { DarkroomPresetId } from "./darkroom/presets";
import type { CinemaClaim, CueRef } from "./schema";
import { sha256File } from "../sha256";

/** Schema identifier for Cinema verifiable render sidecar evidence. */
export const CINEMA_EVIDENCE_SCHEMA = "aideos.cinema-evidence/1" as const;

/** Authored edit record written to cinema-evidence.json. */
export interface EvidenceEditRecord {
  index: number;
  frame: number;
  timeSec: number;
  fromShotId: string;
  toShotId: string;
  flashOnCut: boolean;
}

/** Resolved caption record with exact screen coordinates written to cinema-evidence.json. */
export interface EvidenceCaptionRecord {
  id: string;
  text: string;
  startSec: number;
  endSec: number;
  startFrame: number;
  endFrame: number;
  rect: { x: number; y: number; w: number; h: number };
}

/** Resolved cue-bound contact or audio event written to cinema-evidence.json. */
export interface EvidenceCueRecord {
  id: string;
  category: "contact" | "audio" | "camera";
  kind: string;
  shotId?: string;
  frame: number;
  timeSec: number;
  sourceCue: CueRef;
}

/** One applied camera move written to cinema-evidence.json. */
export interface EvidenceCameraMoveRecord {
  id: string;
  shotId: string;
  move: string;
  ease: string;
  direction: string | null;
  startSec: number;
  endSec: number;
  startFrame: number;
  endFrame: number;
  zoomRatio: number;
  travelWidth: number;
  peakSpeedWidthPerSec: number;
}

/** Visual pacing measured from the timeline (data, never pixels): event times, gaps and motion-covered stretches. */
export interface EvidencePacing {
  /** Event times in seconds: cuts, camera move starts, contacts and caption starts. */
  eventTimesSec: number[];
  eventCount: number;
  firstEventSec: number | null;
  eventsInFirst3Sec: number;
  medianGapSec: number | null;
  /** Longest stretch without a visual event, including the opening and the tail. */
  maxGapSec: number;
  /** Longest stretch with neither a visual event nor a camera move in progress. */
  maxStaticGapSec: number;
}

/** Complete verifiable sidecar evidence record written alongside every Cinema MP4. */
export interface CinemaEvidence {
  schema: typeof CINEMA_EVIDENCE_SCHEMA;
  direction: "cinema";
  generatedAt: string;
  filmId: string;
  title: string;
  mp4File: string;
  mp4Sha256: string;
  fps: number;
  width: number;
  height: number;
  frameCount: number;
  durationSec: number;
  rendererVersion: string;
  rendererBackend: "metal" | "software";
  atlasBackend?: "pillow" | "software";
  edits: EvidenceEditRecord[];
  captions: EvidenceCaptionRecord[];
  cues: EvidenceCueRecord[];
  camera: EvidenceCameraMoveRecord[];
  pacing: EvidencePacing;
  claims: CinemaClaim[];
  /** The film's cadence (frame rate and picture hold), from a channel rule or the run; absent when it has none. */
  cadence?: { id: string; fps: number; holdFrames: number };
  /** The film's narration pauses (as-spoken, tight or long), from a channel rule or the run; absent when it has none. */
  pauses?: string;
  /** The Darkroom finishing preset applied to the rendered video; absent when none was applied. */
  darkroom?: DarkroomPresetId;
  hudCheck: HudCheckSummary;
  audio: {
    sampleRate: number;
    integratedLufs: number;
    truePeakDbtp: number;
    voiceToBedDb: number;
    music: CinemaMusicRecord;
    mix: CinemaMixLevels;
    effects: CinemaEffectRecord[];
    /** Every planned sound (music or effect) the audio cache could not supply, and every effect the peak cap keeps from being heard. */
    warnings: string[];
  };
  performance: {
    binaryCompiled: boolean;
    coldCompileMs: number;
    shaderCompileMs: number;
    atlasUploadMs: number;
    totalRenderMs: number;
    exportFps: number;
    warmSeekP50Ms: number;
    warmSeekP95Ms: number;
  };
}

// Rounds seconds to 4 decimals for stable evidence output.
function round4(value: number): number {
  return Number(value.toFixed(4));
}

// Measures visual pacing from the timeline: event gaps and the longest stretch with no event and no camera motion.
export function measureVisualPacing(timeline: ResolvedCinemaTimeline): EvidencePacing {
  const times = [
    ...timeline.edits.map((edit) => edit.timeSec),
    ...timeline.cameraMoves.map((move) => move.startSec),
    ...timeline.contacts.map((contact) => contact.timeSec),
    ...timeline.captions.map((caption) => caption.startSec),
  ]
    .filter((t) => t >= 0 && t <= timeline.durationSec)
    .sort((a, b) => a - b);
  const unique = times.filter((t, i) => i === 0 || t - times[i - 1] > 1e-6);
  const gaps: number[] = [];
  for (let i = 1; i < unique.length; i++) gaps.push(unique[i] - unique[i - 1]);
  const sortedGaps = [...gaps].sort((a, b) => a - b);
  const median =
    sortedGaps.length === 0
      ? null
      : sortedGaps.length % 2 === 1
        ? sortedGaps[(sortedGaps.length - 1) / 2]
        : 0.5 * (sortedGaps[sortedGaps.length / 2 - 1] + sortedGaps[sortedGaps.length / 2]);
  const bounds = [0, ...unique, timeline.durationSec];
  const motion = timeline.cameraMoves.map((move) => [move.startSec, move.endSec] as const).sort((a, b) => a[0] - b[0]);
  let maxGap = 0;
  let maxStatic = 0;
  for (let i = 1; i < bounds.length; i++) {
    const a = bounds[i - 1];
    const b = bounds[i];
    maxGap = Math.max(maxGap, b - a);
    // Walk the motion intervals across [a, b] and keep the longest uncovered piece.
    let cursor = a;
    for (const [m0, m1] of motion) {
      if (m1 <= cursor || m0 >= b) continue;
      maxStatic = Math.max(maxStatic, Math.max(0, m0 - cursor));
      cursor = Math.max(cursor, m1);
    }
    maxStatic = Math.max(maxStatic, Math.max(0, b - cursor));
  }
  const firstEvent = unique.find((t) => t > 0) ?? null;
  return {
    eventTimesSec: unique.map(round4),
    eventCount: unique.length,
    firstEventSec: firstEvent === null ? null : round4(firstEvent),
    eventsInFirst3Sec: unique.filter((t) => t < 3).length,
    medianGapSec: median === null ? null : round4(median),
    maxGapSec: round4(maxGap),
    maxStaticGapSec: round4(maxStatic),
  };
}

// Builds and writes cinema-evidence.json beside a rendered Cinema MP4.
export function writeCinemaEvidence(params: {
  mp4Path: string;
  width: number;
  height: number;
  evidencePath: string;
  timeline: ResolvedCinemaTimeline;
  captionRects: Record<string, ScreenRect>;
  hudCheck: HudCheckSummary;
  audioMetrics: AudioMasterMetrics;
  renderMetrics: RenderStageMetrics;
  atlasBackend?: "pillow" | "software";
  cadence?: CinemaEvidence["cadence"];
  pauses?: string;
  darkroom?: DarkroomPresetId;
}): CinemaEvidence {
  const { mp4Path, width, height, evidencePath, timeline, captionRects, hudCheck, audioMetrics, renderMetrics, atlasBackend, cadence, pauses, darkroom } = params;
  const mp4Sha256 = sha256File(mp4Path);

  const sx = width / timeline.manifest.width;
  const sy = height / timeline.manifest.height;
  const edits: EvidenceEditRecord[] = timeline.edits.map((e) => ({
    index: e.index,
    frame: e.frame,
    timeSec: Number(e.timeSec.toFixed(4)),
    fromShotId: e.fromShotId,
    toShotId: e.toShotId,
    flashOnCut: e.flashOnCut,
  }));

  const captions: EvidenceCaptionRecord[] = timeline.captions.map((c) => {
    const rect = captionRects[c.id];
    if (!rect) {
      throw new Error(`Missing resolved screen rectangle for caption "${c.id}".`);
    }
    return {
      id: c.id,
      text: c.text,
      startSec: Number(c.startSec.toFixed(4)),
      endSec: Number(c.endSec.toFixed(4)),
      startFrame: c.startFrame,
      endFrame: c.endFrame,
      rect: { x: rect.x * sx, y: rect.y * sy, w: rect.width * sx, h: rect.height * sy },
    };
  });

  const cues: EvidenceCueRecord[] = [
    ...timeline.contacts.map((c) => ({
      id: c.id,
      category: "contact" as const,
      kind: "contact",
      shotId: c.shotId,
      frame: c.frame,
      timeSec: Number(c.timeSec.toFixed(4)),
      sourceCue: c.sourceCue,
    })),
    ...timeline.audioCues.map((a) => ({
      id: a.id,
      category: "audio" as const,
      kind: a.kind,
      frame: a.frame,
      timeSec: Number(a.timeSec.toFixed(4)),
      sourceCue: a.sourceCue,
    })),
    // The export gate reads camera moves from here as visual events (backend/exportGate/events.ts).
    ...timeline.cameraMoves.map((move) => ({
      id: move.id,
      category: "camera" as const,
      kind: move.move,
      shotId: move.shotId,
      frame: move.startFrame,
      timeSec: Number(move.startSec.toFixed(4)),
      sourceCue: { kind: "time" as const, sec: Number(move.startSec.toFixed(4)) },
    })),
  ];

  const camera: EvidenceCameraMoveRecord[] = timeline.cameraMoves.map((move) => ({
    id: move.id,
    shotId: move.shotId,
    move: move.move,
    ease: move.ease,
    direction: move.direction,
    startSec: round4(move.startSec),
    endSec: round4(move.endSec),
    startFrame: move.startFrame,
    endFrame: move.endFrame,
    zoomRatio: round4(move.zoomRatio),
    travelWidth: round4(move.travelWidth),
    peakSpeedWidthPerSec: move.peakSpeedWidthPerSec,
  }));

  const evidence: CinemaEvidence = {
    schema: CINEMA_EVIDENCE_SCHEMA,
    direction: "cinema",
    generatedAt: new Date().toISOString(),
    filmId: timeline.manifest.id,
    title: timeline.manifest.title,
    mp4File: path.basename(mp4Path),
    mp4Sha256,
    fps: timeline.fps,
    width,
    height,
    frameCount: timeline.frameCount,
    durationSec: Number(timeline.durationSec.toFixed(4)),
    rendererVersion: renderMetrics.rendererVersion,
    rendererBackend: renderMetrics.backend,
    ...(atlasBackend ? { atlasBackend } : {}),
    edits,
    captions,
    cues,
    camera,
    ...(cadence ? { cadence: { id: cadence.id, fps: cadence.fps, holdFrames: cadence.holdFrames } } : {}),
    ...(pauses ? { pauses } : {}),
    ...(darkroom ? { darkroom } : {}),
    pacing: measureVisualPacing(timeline),
    claims: timeline.manifest.claims,
    hudCheck,
    audio: {
      sampleRate: audioMetrics.sampleRate,
      integratedLufs: audioMetrics.integratedLufs,
      truePeakDbtp: audioMetrics.truePeakDbtp,
      voiceToBedDb: audioMetrics.voiceToBedDb,
      music: audioMetrics.music,
      mix: audioMetrics.mix,
      effects: audioMetrics.effects,
      warnings: audioMetrics.warnings,
    },
    performance: {
      binaryCompiled: renderMetrics.binaryCompiled,
      coldCompileMs: renderMetrics.coldCompileMs,
      shaderCompileMs: renderMetrics.shaderCompileMs,
      atlasUploadMs: renderMetrics.atlasUploadMs,
      totalRenderMs: renderMetrics.totalRenderMs,
      exportFps: renderMetrics.exportFps,
      warmSeekP50Ms: renderMetrics.warmSeekP50Ms,
      warmSeekP95Ms: renderMetrics.warmSeekP95Ms,
    },
  };

  fs.mkdirSync(path.dirname(evidencePath), { recursive: true });
  fs.writeFileSync(evidencePath, JSON.stringify(evidence, null, 2), "utf8");
  return evidence;
}
