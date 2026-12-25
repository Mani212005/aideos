/**
 * File Description: The typed contract for the Aideos production pipeline - the request that goes
 * in, the progress events that come out while it runs, the result it returns, and the stage-tagged
 * error it throws. Everything the CLI and the MCP server expose is expressed in these types, so a
 * caller can drive a whole film without knowing anything about the stages underneath.
 * Inputs and outputs: TypeScript definitions -> types for production requests, stages, events, and results.
 * Used by: backend/pipeline/run.ts, backend/pipeline/director.ts.
 */

import type { TtsBackendName } from "../tts";
import type { VcdLanguagePreference } from "../vcdClient";
import type { JudgeState } from "../lookPlan/contract";
import type { DesignLlmCaller, ReelDeliveryMode } from "./deliveryTypes";
import type { JudgeRunner } from "../visionJudge/types";
import type { ProductionControls } from "../../src/dl/productionControls";

/** The ordered stages a production run moves through. */
export const PRODUCTION_STAGES = [
  "intake",
  "narrate",
  "look",
  "design",
  "reel",
  "broll",
  "assemble",
  "render",
  "verify",
] as const;

export type ProductionStage = (typeof PRODUCTION_STAGES)[number];

/** Where an agent-facing run stops: a draft after assemble, unless the user asked for the final export or named a stage. */
export function draftStopAfter(stopAfter: ProductionStage | undefined, finalExport: boolean | undefined): ProductionStage | undefined {
  return stopAfter ?? (finalExport ? undefined : "assemble");
}

/** Which deliverable formats a run can produce. */
export type ProductionFormat = "long" | "reel";

/** Explicit delivery policies for look planning and picture design. */
export const DESIGN_MODES = ["inline", "agent", "server", "templates"] as const;
export type DesignMode = (typeof DESIGN_MODES)[number];

/** Everything a caller can ask the pipeline for. */
export interface ProductionRequest {
  direction?: ProductionControls["direction"];
  /** Optional local channel profile slug (~/.aideos/channels/<slug>) providing visual, audio, format, and review defaults. */
  channel?: string;
  /** Cinema exports require explicit consent even for direct programmatic callers. */
  finalExport?: boolean;
  /**
   * Skips the owner approval gate (backend/filmApproval/record.ts). Only repo-owned fixture films set it: tests,
   * journeys, the release sample and the studio smoke. The CLI and the MCP server never set or expose it, so every
   * film they author needs the owner's approved channel, style recipe and music first.
   */
  exemptFromOwnerApproval?: boolean;
  /** Narration script or Claude screenplay. The primary input. */
  script: string;
  /** Human-readable title; also the source of the package slug when none is given. */
  title?: string;
  /** Package slug under videos/. Derived from the title when omitted. */
  slug?: string;
  /** Which formats to render. Defaults to both for Canvas and long for Cinema. */
  formats?: ProductionFormat[];
  /** Explicit per-film controls. Omit on resume to reuse the saved controls. */
  production?: ProductionControls;
  /** Render only this inclusive frame range of each format (a short clip for CI and previews). Omit for the whole film. */
  renderFrames?: [number, number];
  /** Where the finished mp4s land as <slug>-<format>.mp4 instead of the title library; an existing file is never replaced. */
  outDir?: string;
  /** Publish full renders to the owner's title library unless outDir is set. Preview ranges use the internal render path. */
  deliver?: boolean;
  /** Generate B-roll footage on the GPU and wire it into the film. */
  broll?: boolean;
  /** Which VideoEngine renders B-roll. Defaults to ssh-wangp when broll is on. */
  brollEngine?: string;
  /** Cap on how many B-roll clips one run will generate. */
  brollMaxClips?: number;
  /** Length of each generated B-roll clip, in seconds. */
  brollSeconds?: number;
  /** Pin the speech synthesizer. Defaults to vcd (My voice, local cloned voice). */
  ttsBackend?: TtsBackendName;
  /** Voice id, interpreted by the chosen synthesizer. */
  voice?: string;
  /** Language preference for multi-language synthesizers such as vcd ("auto", "en", or "hi"). */
  language?: VcdLanguagePreference;
  /** Narration pace multiplier. Below 1 slows delivery. Defaults to 1. */
  speed?: number;
  /** Optional background music filename inside public/. */
  music?: string;
  /** Re-use completed stages from a previous run of the same slug. */
  resume?: boolean;
  /** Stages to re-run even when resuming. */
  force?: ProductionStage[];
  /**
   * Keep the narration a package already carries for this script when a resume finds a finished narrate
   * stage stamped by a different synthesizer, instead of narrating it again. Release acceptance sets it.
   * Defaults to false: a changed synthesizer setting re-synthesizes.
   */
  keepRecordedNarration?: boolean;
  /** Stop cleanly after this stage instead of running to the end. */
  stopAfter?: ProductionStage;
  /** Skip the final frame-and-audio inspection pass. */
  skipVerify?: boolean;
  /**
   * Preview sync flag (legacy option retained for caller compatibility; voiceover and captions
   * are resolved directly from videos/<slug>/ via the public/videos symlink).
   */
  syncToPreview?: boolean;
  /** Look and design delivery policy; defaults to inline with resumable needs-input results. */
  design?: DesignMode;
  /** Reel cut delivery; defaults to the design policy, with templates mapped to inline. */
  reel?: ReelDeliveryMode;
  /** Server reel writer injection; null disables model calls. */
  reelLlmCaller?: DesignLlmCaller | null;
  /** Narration injection for deterministic pipeline tests. */
  reelSynthesizer?: import("../endCard/voice").LineSynthesizer;
  /** Legacy alias: false selects templates. True uses the default inline policy. */
  bespoke?: boolean;
  /** Skip live agent delivery, including from deterministic tests. */
  skipAgent?: boolean;
  /** How long the design stage waits for the connected agent (default 20 minutes). */
  designAgentTimeoutMs?: number;
  /** Caller for server-mode look and design; null disables it. Defaults to the film's own agent session (else the videoModels.generation override). */
  designLlmCaller?: DesignLlmCaller | null;
  /** Renderer-independent visual judgment injection. */
  designJudgeRunner?: JudgeRunner;
  /** Writes chart contents from the narration; defaults to Gemini when configured, null for none. */
  deviceCaller?: import("./deviceData").DeviceLlmCaller | null;
}


/** Lifecycle of one stage within a run. */
export type StageStatus = "pending" | "running" | "done" | "skipped" | "failed" | "needs_input";

/** The persisted state of one stage; `skipped` exists only as a progress event. */
export type StageState = Exclude<StageStatus, "skipped">;

/** A progress event emitted as the run advances. */
export interface ProductionProgress {
  stage: ProductionStage;
  status: StageStatus;
  /** One human-readable line about what is happening. */
  message: string;
  /** 0..1 within the stage, when the stage can observe it. */
  progress?: number;
  /** Milliseconds since the run started. */
  elapsedMs: number;
}

/** What one stage did, recorded in the run state so a resume can skip it. */
export interface StageRecord {
  stage: ProductionStage;
  status: StageState;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  /** Fingerprint of the stage's inputs; a change invalidates the cached result. */
  fingerprint?: string;
  error?: string;
  /** Set only while the stage is running: which process and run own it. */
  owner?: { pid: number; runId: string };
}

/** The owner-facing record for a title-library master or revision. */
export interface DeliveryReceipt {
  title: string;
  path: string;
  sha256: string;
  durationSec: number;
  evidencePath: string;
}

/** One rendered deliverable. */
export interface RenderedOutput {
  format: ProductionFormat;
  path: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  sizeBytes: number;
  cinema?: { title: string; evidence: string; words: string; report: string; inputHash: string };
  delivery?: DeliveryReceipt;
  /** Codec facts read from the delivered video stream. */
  videoStream?: {
    codec: string;
    pixelFormat: string;
    colorRange: string;
  };
}

/** One generated B-roll clip and where it landed in the film. */
export interface BrollClip {
  shotId: string;
  prompt: string;
  path: string;
  /** Path relative to public/, which is what staticFile() resolves. */
  staticPath: string;
  durationSec: number;
  width: number;
  height: number;
}

/** Everything a finished run produced. */
export interface ProductionResult {
  status: "completed" | "stopped" | "needs_cinema" | "needs_look" | "needs_design" | "needs_reel_cut";
  /** Exact brief, authoring and check steps for a resumable stop. */
  nextSteps?: string[];
  slug: string;
  title: string;
  packageDir: string;
  filmPath: string;
  scriptPath: string;
  voiceoverPath: string | null;
  captionsPath: string | null;
  wordsPath: string | null;
  ttsBackend: string;
  durationSec: number;
  shotCount: number;
  brollClips: BrollClip[];
  outputs: RenderedOutput[];
  stages: StageRecord[];
  warnings: string[];
  /** Visual evidence is reported separately from a successful structural build. */
  designJudge?: JudgeState;
  /** Set when the caller asked the run to stop before the end; outputs may be empty. */
  stoppedAfter?: ProductionStage;
}

/** An error that knows which stage it came from, so a caller can report it honestly. */
export class ProductionError extends Error {
  readonly stage: ProductionStage;
  readonly cause?: unknown;

  /** Wraps a failure with the stage that produced it. */
  constructor(stage: ProductionStage, message: string, cause?: unknown) {
    super(`[${stage}] ${message}`);
    this.name = "ProductionError";
    this.stage = stage;
    this.cause = cause;
  }
}

/** Persisted between runs so `resume` can skip work that is already done. */
export interface RunState {
  production?: ProductionControls;
  designJudge?: JudgeState;
  slug: string;
  title: string;
  updatedAt: string;
  stages: StageRecord[];
  brollClips: BrollClip[];
  outputs: RenderedOutput[];
}
