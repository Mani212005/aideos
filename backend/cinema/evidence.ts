/**
 * File Description: Verifiable sidecar evidence writer and hash validator (aideos.cinema-evidence/1) stored alongside every rendered Cinema MP4.
 * Inputs and outputs: Rendered MP4 path, ResolvedCinemaTimeline, caption rects, HUD check summary, and audio/render telemetry -> cinema-evidence.json.
 * Used by: backend/cinema/runner.ts, backend/cinema/cli.ts, backend/cinema/cinema.test.ts.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ResolvedCinemaTimeline } from "./cues";
import type { AudioMasterMetrics } from "./craft/audioSynth";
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
  category: "contact" | "audio";
  kind: string;
  shotId?: string;
  frame: number;
  timeSec: number;
  sourceCue: CueRef;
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
  claims: CinemaClaim[];
  hudCheck: HudCheckSummary;
  audio: {
    sampleRate: number;
    integratedLufs: number;
    truePeakDbtp: number;
    voiceToBedDb: number;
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
  ];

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
    claims: timeline.manifest.claims,
    hudCheck,
    audio: {
      sampleRate: audioMetrics.sampleRate,
      integratedLufs: audioMetrics.integratedLufs,
      truePeakDbtp: audioMetrics.truePeakDbtp,
      voiceToBedDb: audioMetrics.voiceToBedDb,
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
