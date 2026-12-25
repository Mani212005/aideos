/**
 * File Description: Verifiable sidecar evidence writer and hash validator (aideos.cinema-evidence/1) stored alongside every rendered Cinema MP4.
 * Inputs and outputs: Rendered MP4 path, ResolvedCinemaTimeline, caption rects, HUD check summary, and audio/render telemetry -> cinema-evidence.json (edits, captions, cues, camera moves, music identity, mix levels, effect events and visual pacing).
 * Used by: backend/cinema/runner.ts, backend/cinema/cli.ts, backend/cinema/cinema.test.ts.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ResolvedCinemaTimeline } from "./cues";
import type { AudioMasterMetrics, CinemaEffectRecord, CinemaMixLevels, CinemaMusicRecord } from "./craft/audioSynth";
import type { HudCheckSummary } from "./craft/hudOverlay";
import type { ScreenRect } from "./craft/math3d";
import type { RenderStageMetrics } from "./craft/metalStage";
import type { CinemaClaim, CueRef } from "./schema";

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
  edits: EvidenceEditRecord[];
  captions: EvidenceCaptionRecord[];
  cues: EvidenceCueRecord[];
  camera: EvidenceCameraMoveRecord[];
  pacing: EvidencePacing;
  claims: CinemaClaim[];
  hudCheck: HudCheckSummary;
  audio: {
    sampleRate: number;
    integratedLufs: number;
    truePeakDbtp: number;
    voiceToBedDb: number;
    music: CinemaMusicRecord;
    mix: CinemaMixLevels;
    effects: CinemaEffectRecord[];
    /** Every planned sound (music or effect) the audio cache could not supply. */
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

// Computes the SHA-256 hex digest of a file on disk.
export function computeFileSha256(filePath: string): string {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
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
  width?: number;
  height?: number;
  evidencePath?: string;
  timeline: ResolvedCinemaTimeline;
  captionRects: Record<string, ScreenRect>;
  hudCheck: HudCheckSummary;
  audioMetrics: AudioMasterMetrics;
  renderMetrics: RenderStageMetrics;
}): { evidence: CinemaEvidence; evidencePath: string } {
  const { mp4Path, timeline, captionRects, hudCheck, audioMetrics, renderMetrics } = params;
  const evidencePath = params.evidencePath ?? path.join(path.dirname(mp4Path), "cinema-evidence.json");
  const mp4Sha256 = computeFileSha256(mp4Path);

  const width = params.width ?? timeline.manifest.width;
  const height = params.height ?? timeline.manifest.height;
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
    edits,
    captions,
    cues,
    camera,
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
  return { evidence, evidencePath };
}

// Verifies that cinema-evidence.json matches the current SHA-256 digest of its target MP4.
export function verifyCinemaEvidence(mp4Path: string, evidencePath: string): { ok: boolean; reason?: string; evidence: CinemaEvidence } {
  const evidence = JSON.parse(fs.readFileSync(evidencePath, "utf8")) as CinemaEvidence;
  if (evidence.schema !== CINEMA_EVIDENCE_SCHEMA) {
    return { ok: false, reason: `Unexpected evidence schema "${String(evidence.schema)}"`, evidence };
  }
  const actualHash = computeFileSha256(mp4Path);
  if (actualHash !== evidence.mp4Sha256) {
    return {
      ok: false,
      reason: `MP4 SHA-256 mismatch: evidence recorded ${evidence.mp4Sha256}, actual is ${actualHash}`,
      evidence,
    };
  }
  return { ok: true, evidence };
}
