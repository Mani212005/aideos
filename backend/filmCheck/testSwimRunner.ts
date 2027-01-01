/**
 * File Description: Stateful runner for Studio Test Swim: coordinates one real checkFilm() run at a time, streams live milestones and honest remaining-time estimates to SSE subscribers, detects laptop sleep, runs an optional read-only review agent over the 24 stills with strict output parsing, and persists the swim's own result in all-check/studio/<format>/test-swim.json without ever touching acceptance.json.
 * Inputs and outputs: filmId, format, and injected check/agent/storage deps -> TestSwimSnapshot updates, start/stop controls, and SSE subscriptions.
 * Used by: backend/server/routes/testSwim.ts, backend/agentRun/mcpRoute.ts, backend/filmCheck/testSwim.test.ts.
 */

import { readFilm } from "../pipeline/filmStore";
import { pictureDirection } from "../pictures/trace/look";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { connectionManager } from "../agentRun/connections";
import { CONNECTION_LABEL, type AgentId } from "../agentRun/connectionTypes";
import { agentRunner, RUN_LIMITS } from "../agentRun/runner";
import { runSeat } from "../agentRun/seatRun";
import { environment } from "../env";
import { writeJsonAtomic } from "../fsAtomic";
import { formatInputs } from "../reelCut/store";
import { sha256Hex } from "../sha256";
import { teamStore } from "../team/studioTeam";
import type { Seat } from "../team/types";
import { resolvePackageDir } from "../videoPackageLoader";
import { DEFAULT_FPS } from "../../src/dl/defaults";
import { deliveryTimeline } from "../../src/dl/delivery";
import { parseFilm } from "../../src/dl/schema";
import { SHEET } from "./lines";
import { checkFilm, filmMark, studioCheckDir, type CheckOrder, type CheckOutcome } from "./studioCheck";
import {
  appendFallbackAgentOutput,
  buildProblemsFromResults,
  detectSleepGap,
  estimateRemainingSec,
  initialSteps,
  nextTimingRecord,
  parseAgentObservation,
  sanitizeAgentText,
  summarizeMeasuredReport,
  type SwimTimingRecord,
} from "./testSwimSanitize";
import type {
  CheckStepKey,
  TestSwimAgentNote,
  TestSwimFormat,
  TestSwimPhase,
  TestSwimProblem,
  TestSwimSnapshot,
  TestSwimStepItem,
  WorkerProgress,
} from "./testSwimTypes";

const STEP_ORDER: ReadonlyArray<CheckStepKey> = [
  "render",
  "layout",
  "camera",
  "captions",
  "overlaps",
  "voice",
  "gate",
  "stills",
  "agent",
];

const SLEEP_WATCH_MS = 2000;
const MAX_AGENT_MESSAGES = 24;
const SWIM_STATE_FILE = "test-swim.json";
const SWIM_STATE_SCHEMA = "aideos.test-swim/1" as const;

/** Saved result of the most recent completed Test Swim in all-check/studio/<format>/test-swim.json. */
export interface SavedTestSwimRecord {
  schema: typeof SWIM_STATE_SCHEMA;
  filmId: string;
  format: TestSwimFormat;
  phase: Extract<TestSwimPhase, "passed" | "problems" | "failed" | "stale">;
  filmMark: string | null;
  durationSec: number;
  steps: TestSwimStepItem[];
  problems: TestSwimProblem[];
  stillsSheetUrl: string | null;
  agent: TestSwimSnapshot["agent"];
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
}

/** One signed-in reviewer seat ready to look at the 24 stills, or null when none is signed in. */
interface ReadyReviewer {
  seat: Seat;
  name: string;
  model: string;
}

/** Optional agent review pass over the 24-tile stills contact sheet. */
interface StillsAgentResult {
  status: "done" | "no-agent" | "failed";
  name: string | null;
  model: string | null;
  note: string | null;
  messages: TestSwimAgentNote[];
  problems: TestSwimProblem[];
}

/** Outside effects passed in so tests run cleanly without spawning renders or agents. */
export interface TestSwimDeps {
  checkFilm: (order: CheckOrder) => Promise<CheckOutcome>;
  now: () => number;
  timingFile: () => string;
  filmInfo: (filmId: string, format: TestSwimFormat) => { pkgDir: string; filmMark: string | null; filmHash?: string | null; durationSec: number } | null;
  readSavedSwim: (filmId: string, format: TestSwimFormat) => SavedTestSwimRecord | null;
  writeSavedSwim: (filmId: string, format: TestSwimFormat, record: SavedTestSwimRecord) => void;
  readyReviewer: (filmId: string) => Promise<ReadyReviewer | null>;
  runStillsAgent: (input: {
    filmId: string;
    format: TestSwimFormat;
    sheetPath: string;
    seconds: number[];
    reviewer: ReadyReviewer;
    signal: AbortSignal;
    onNote: (note: TestSwimAgentNote) => void;
  }) => Promise<StillsAgentResult>;
  stillExists: (filmId: string, format: TestSwimFormat) => boolean;
}

function defaultTimingFile(): string {
  const home = environment.HOME || os.homedir();
  return path.join(home, ".aideos", "test-swim-timing.json");
}

function readTiming(file: string): SwimTimingRecord | null {
  try {
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<SwimTimingRecord>;
    if (
      parsed.schema === "aideos.test-swim-timing/1" &&
      typeof parsed.samples === "number" &&
      typeof parsed.secPerFilmSec === "number" &&
      parsed.secPerFilmSec > 0
    ) {
      return parsed as SwimTimingRecord;
    }
  } catch {
    // Missing or unreadable timing file falls back to baseline.
  }
  return null;
}

function writeTiming(file: string, record: SwimTimingRecord): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJsonAtomic(file, record);
  } catch {
    // Calibration save failure never breaks a film check.
  }
}

function defaultReadSavedSwim(filmId: string, format: TestSwimFormat): SavedTestSwimRecord | null {
  try {
    const file = path.join(studioCheckDir(filmId, format), SWIM_STATE_FILE);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<SavedTestSwimRecord>;
    if (parsed.schema !== SWIM_STATE_SCHEMA || !Array.isArray(parsed.steps) || !Array.isArray(parsed.problems)) {
      return null;
    }
    return parsed as SavedTestSwimRecord;
  } catch {
    return null;
  }
}

function defaultWriteSavedSwim(filmId: string, format: TestSwimFormat, record: SavedTestSwimRecord): void {
  try {
    const dir = studioCheckDir(filmId, format);
    fs.mkdirSync(dir, { recursive: true });
    writeJsonAtomic(path.join(dir, SWIM_STATE_FILE), record);
  } catch {
    // State save failure never crashes an active check.
  }
}

// Resolves whether the review seat has a signed-in, enabled agent ready right now.
async function defaultReadyReviewer(filmId: string): Promise<ReadyReviewer | null> {
  try {
    const team = (() => {
      try { return teamStore().read(filmId).team; } catch { return teamStore().usual(); }
    })();
    const seat = team.review;
    const connections = await connectionManager().list();
    const conn = connections.find((c) => c.id === seat.agent);
    if (!conn || !conn.enabled || conn.state !== "connected") return null;
    const modelObj = seat.model ? conn.models.find((m) => m.id === seat.model) : conn.models[0];
    const name = conn.name || CONNECTION_LABEL[seat.agent as AgentId];
    const model = sanitizeAgentText(modelObj?.name || seat.model || name);
    return { seat, name: sanitizeAgentText(name), model };
  } catch {
    return null;
  }
}

// Runs the signed-in review agent over the 24-tile stills sheet using ONLY read-only MCP tools (?swim=<filmId>).
async function defaultRunStillsAgent(input: {
  filmId: string;
  format: TestSwimFormat;
  sheetPath: string;
  seconds: number[];
  reviewer: ReadyReviewer;
  signal: AbortSignal;
  onNote: (note: TestSwimAgentNote) => void;
}): Promise<StillsAgentResult> {
  const { filmId, format, sheetPath, seconds, reviewer, signal, onNote } = input;
  const times = seconds.map((s) => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`).join(", ");
  const prompt = [
    `Inspect the 24 stills contact sheet at ${sheetPath} for film "${filmId}" (${format}).`,
    ...[pictureDirection(readFilm(filmId)?.production?.brand)].filter(Boolean),
    `Stills in reading order are at: ${times}.`,
    `This review is strictly read-only. Never edit or write any files.`,
    `Measured checks (captions, overlaps, camera, audio sync, export gate) already ran on this Mac.`,
    `Write at most 6 lines using ONLY one of these exact prefixes per line:`,
    `OK <m:ss or -> <one plain sentence>`,
    `PROBLEM <m:ss or -> <one plain sentence>`,
    `NOTE <m:ss or -> <one plain sentence>`,
    `Use PROBLEM only for a real visual flaw a program cannot measure (wrong picture for the story, unlit subject, awkward crop, visual glitch).`,
    `No markdown, no HTML, no file paths, no long dashes.`,
  ].join("\n");

  const messages: TestSwimAgentNote[] = [];
  let lineBuffer = "";
  let msgCount = 0;

  const flushLine = (raw: string): void => {
    if (messages.length >= MAX_AGENT_MESSAGES) return;
    const note = parseAgentObservation(raw, `agent-${++msgCount}`);
    if (!note) return;
    messages.push(note);
    onNote(note);
  };

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-swim-agent-"));
  try {
    const baseMcp = agentRunner().mcpUrl() ?? "http://127.0.0.1:0/api/mcp";
    const mcpUrl = `${baseMcp}?swim=${encodeURIComponent(filmId)}`;
    const outcome = await runSeat(
      {
        agent: reviewer.seat.agent,
        model: reviewer.seat.model,
        effort: reviewer.seat.effort,
        prompt,
        mcpUrl,
        scratch,
        conversation: {},
        env: { ...environment },
        ...RUN_LIMITS,
        agyMarkerFile: path.resolve(__dirname, "../../.aideos/agy-global-mcp-cleaned"),
      },
      (event) => {
        if (event.type !== "text") return;
        lineBuffer += event.text;
        const parts = lineBuffer.split("\n");
        lineBuffer = parts.pop() ?? "";
        for (const part of parts) flushLine(part);
      },
      () => {},
      signal,
    );
    if (lineBuffer.trim()) flushLine(lineBuffer);
    // Fallback for drivers that only populate outcome.output after exit: parses through the exact same sanitizer and never duplicates streamed lines.
    if (messages.length === 0 && outcome.output.trim()) {
      const merged = appendFallbackAgentOutput(messages, outcome.output, MAX_AGENT_MESSAGES, onNote);
      messages.splice(0, messages.length, ...merged);
    }
    if (!outcome.ok && !outcome.cancelled) {
      return {
        status: "failed",
        name: reviewer.name,
        model: reviewer.model,
        note: sanitizeAgentText(outcome.hint || "The review agent could not look at the stills."),
        messages,
        problems: [],
      };
    }
    const problems: TestSwimProblem[] = messages
      .filter((m) => m.kind === "flag")
      .map((m, idx) => ({
        id: `agent-flag-${idx + 1}`,
        criterion: "visual-stills",
        blocks: false,
        momentSec: m.momentSec,
        title: m.text.length > 88 ? `${m.text.slice(0, 85).trimEnd()}...` : m.text,
        detail: m.text,
        fixJob: "pictures",
        fixLabel: "Let Pictures fix it",
      }));
    return {
      status: "done",
      name: reviewer.name,
      model: reviewer.model,
      note: messages.length ? null : "Stills looked clean.",
      messages,
      problems,
    };
  } catch (err) {
    return {
      status: "failed",
      name: reviewer.name,
      model: reviewer.model,
      note: sanitizeAgentText(err instanceof Error ? err.message : "Could not run stills review."),
      messages,
      problems: [],
    };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** Reads the authoritative film of the requested format (reel or long) so Short films use their own duration and filmMark covers drawings too. */
export function defaultFilmInfo(filmId: string, format: TestSwimFormat): { pkgDir: string; filmMark: string | null; filmHash: string | null; durationSec: number } | null {
  try {
    const pkgDir = resolvePackageDir(filmId);
    const filmFile = formatInputs(filmId, format).film;
    if (!fs.existsSync(filmFile)) return null;
    const raw = fs.readFileSync(filmFile);
    const film = parseFilm(JSON.parse(raw.toString("utf8")));
    const fps = film.fps > 0 ? film.fps : DEFAULT_FPS;
    const delivery = deliveryTimeline(film, format);
    const durationSec = Number((delivery.totalFrames / fps).toFixed(2));
    return { pkgDir, filmMark: filmMark(filmId, format), filmHash: sha256Hex(raw), durationSec };
  } catch {
    return null;
  }
}

function realTestSwimDeps(): TestSwimDeps {
  return {
    checkFilm,
    now: () => Date.now(),
    timingFile: defaultTimingFile,
    filmInfo: defaultFilmInfo,
    readSavedSwim: defaultReadSavedSwim,
    writeSavedSwim: defaultWriteSavedSwim,
    readyReviewer: defaultReadyReviewer,
    runStillsAgent: defaultRunStillsAgent,
    stillExists: (filmId, format) => {
      try {
        return fs.existsSync(path.join(studioCheckDir(filmId, format), SHEET));
      } catch {
        return false;
      }
    },
  };
}

type Listener = (snapshot: TestSwimSnapshot) => void;

function keyOf(filmId: string, format: TestSwimFormat): string {
  return `${filmId}:${format}`;
}

function advanceSteps(steps: TestSwimStepItem[], activeKey: CheckStepKey, activeDetail?: string): TestSwimStepItem[] {
  const activeIdx = STEP_ORDER.indexOf(activeKey);
  return steps.map((step) => {
    const idx = STEP_ORDER.indexOf(step.key);
    if (idx < activeIdx) return { ...step, state: step.state === "failed" ? "failed" : "done" };
    if (idx === activeIdx) return { ...step, state: "active", ...(activeDetail ? { detail: activeDetail } : {}) };
    return { ...step, state: "pending" };
  });
}

function toSavedRecord(snapshot: TestSwimSnapshot): SavedTestSwimRecord | null {
  if (snapshot.phase !== "passed" && snapshot.phase !== "problems" && snapshot.phase !== "failed" && snapshot.phase !== "stale") return null;
  return {
    schema: SWIM_STATE_SCHEMA,
    filmId: snapshot.filmId,
    format: snapshot.format,
    phase: snapshot.phase,
    filmMark: snapshot.filmMark,
    durationSec: snapshot.durationSec,
    steps: snapshot.steps,
    problems: snapshot.problems,
    stillsSheetUrl: snapshot.stillsSheetUrl,
    agent: snapshot.agent,
    error: snapshot.error,
    startedAt: snapshot.startedAt,
    finishedAt: snapshot.finishedAt,
    updatedAt: snapshot.updatedAt,
  };
}

/** Manages Studio Test Swim runs, live SSE listeners, sleep detection, and reload-safe snapshots. */
export class TestSwimRunner {
  private readonly deps: TestSwimDeps;
  private readonly snapshots = new Map<string, TestSwimSnapshot>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly anyListeners = new Set<Listener>();
  private active: { key: string; filmId: string; format: TestSwimFormat; abort: AbortController; slept: boolean } | null = null;
  private agentReviewFilmId: string | null = null;
  private roundCounter = 0;

  constructor(deps: TestSwimDeps = realTestSwimDeps()) {
    this.deps = deps;
  }

  /** True only while Test Swim is actively running its read-only stills review agent on this film. */
  isAgentReviewing(filmId: string): boolean {
    return this.agentReviewFilmId === filmId;
  }

  /** Returns the current snapshot for a film and format, reconciling against filmMark (film.json + drawings) on disk. */
  getSnapshot(filmId: string, format: TestSwimFormat): TestSwimSnapshot {
    const key = keyOf(filmId, format);
    const info = this.deps.filmInfo(filmId, format);
    const timing = readTiming(this.deps.timingFile());
    const nowIso = new Date(this.deps.now()).toISOString();
    const durationSec = info?.durationSec ?? 60;
    const existing = this.snapshots.get(key);

    if (existing) {
      const isTerminal = existing.phase === "passed" || existing.phase === "problems";
      if (isTerminal && existing.filmMark && info?.filmMark && existing.filmMark !== info.filmMark) {
        const stale: TestSwimSnapshot = {
          ...existing,
          phase: "stale",
          updatedAt: nowIso,
          estimate: estimateRemainingSec({ durationSec, percent: 0, elapsedSec: 0, timing }),
        };
        this.snapshots.set(key, stale);
        return stale;
      }
      return existing;
    }

    // Fresh page load or Studio restart: restore the swim's own saved record (never touching acceptance.json).
    const saved = this.deps.readSavedSwim(filmId, format);
    if (saved) {
      const changedSince =
        (saved.phase === "passed" || saved.phase === "problems") &&
        Boolean(saved.filmMark && info?.filmMark && saved.filmMark !== info.filmMark);
      const phase: TestSwimPhase = changedSince ? "stale" : saved.phase;
      const restored: TestSwimSnapshot = {
        filmId,
        format,
        phase,
        filmMark: saved.filmMark,
        durationSec: info?.durationSec ?? saved.durationSec,
        percent: phase === "passed" || phase === "problems" ? 100 : 0,
        activeStep: null,
        momentSec: saved.problems[0]?.momentSec ?? null,
        activeDetail: null,
        waitReason: null,
        error: saved.error,
        estimate: phase === "stale" || phase === "failed"
          ? estimateRemainingSec({ durationSec, percent: 0, elapsedSec: 0, timing })
          : { seconds: 0, approximate: false },
        steps: saved.steps,
        problems: saved.problems,
        stillsSheetUrl: saved.stillsSheetUrl ?? (this.deps.stillExists(filmId, format)
          ? `/api/test-swim/${encodeURIComponent(filmId)}/still?format=${format}&file=${SHEET}`
          : null),
        agent: saved.agent,
        startedAt: saved.startedAt,
        finishedAt: saved.finishedAt,
        updatedAt: saved.updatedAt,
      };
      this.snapshots.set(key, restored);
      return restored;
    }

    return {
      filmId,
      format,
      phase: "idle",
      filmMark: info?.filmMark ?? null,
      durationSec,
      percent: 0,
      activeStep: null,
      momentSec: null,
      activeDetail: null,
      waitReason: null,
      error: null,
      estimate: estimateRemainingSec({ durationSec, percent: 0, elapsedSec: 0, timing }),
      steps: initialSteps(),
      problems: [],
      stillsSheetUrl: this.deps.stillExists(filmId, format)
        ? `/api/test-swim/${encodeURIComponent(filmId)}/still?format=${format}&file=${SHEET}`
        : null,
      agent: { status: "pending", name: null, model: null, note: null, messages: [] },
      startedAt: null,
      finishedAt: null,
      updatedAt: nowIso,
    };
  }

  /** Subscribes to live snapshot updates for one film and format. Returns an unsubscribe function. */
  subscribe(filmId: string, format: TestSwimFormat, listener: Listener): () => void {
    const key = keyOf(filmId, format);
    let set = this.listeners.get(key);
    if (!set) {
      set = new Set();
      this.listeners.set(key, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) this.listeners.delete(key);
    };
  }

  /** Subscribes to live snapshot updates for every film and format. Returns an unsubscribe function. */
  subscribeAll(listener: Listener): () => void {
    this.anyListeners.add(listener);
    return () => {
      this.anyListeners.delete(listener);
    };
  }

  /** Starts a real Test Swim run for one film and format. Returns busy=true when another swim is already running. */
  start(filmId: string, format: TestSwimFormat): { busy: boolean; snapshot: TestSwimSnapshot } {
    const key = keyOf(filmId, format);
    if (this.active) {
      const current = this.getSnapshot(this.active.filmId, this.active.format);
      return { busy: true, snapshot: this.active.key === key ? current : this.getSnapshot(filmId, format) };
    }

    const info = this.deps.filmInfo(filmId, format);
    const nowMs = this.deps.now();
    const nowIso = new Date(nowMs).toISOString();
    const durationSec = info?.durationSec ?? 60;
    const timing = readTiming(this.deps.timingFile());

    if (!info) {
      const failed: TestSwimSnapshot = {
        ...this.getSnapshot(filmId, format),
        phase: "failed",
        error: `Film "${filmId}" was not found for ${format} format.`,
        updatedAt: nowIso,
      };
      this.publish(key, failed);
      return { busy: false, snapshot: failed };
    }

    const abort = new AbortController();
    const activeRun = { key, filmId, format, abort, slept: false };
    this.active = activeRun;

    const initial: TestSwimSnapshot = {
      filmId,
      format,
      phase: "running",
      filmMark: info.filmMark,
      durationSec,
      percent: 1,
      activeStep: "render",
      momentSec: 0,
      activeDetail: "Preparing preview copy",
      waitReason: null,
      error: null,
      estimate: estimateRemainingSec({ durationSec, percent: 1, elapsedSec: 0, timing }),
      steps: advanceSteps(initialSteps(), "render", "Preparing preview copy"),
      problems: [],
      stillsSheetUrl: null,
      agent: { status: "pending", name: null, model: null, note: null, messages: [] },
      startedAt: nowIso,
      finishedAt: null,
      updatedAt: nowIso,
    };
    this.publish(key, initial);
    void this.execute(activeRun, info.filmMark, info.filmHash ?? null, durationSec, nowMs, timing);
    return { busy: false, snapshot: initial };
  }

  /** Stops an active Test Swim cleanly and cleans up its worker process. */
  stop(filmId: string, format: TestSwimFormat): TestSwimSnapshot {
    const key = keyOf(filmId, format);
    if (this.active && this.active.key === key) {
      this.active.abort.abort();
    }
    return this.getSnapshot(filmId, format);
  }

  /** Stops any active Test Swim when the Studio server exits. */
  stopAll(): void {
    this.active?.abort.abort();
  }

  private publish(key: string, snapshot: TestSwimSnapshot): void {
    this.snapshots.set(key, snapshot);
    const saved = toSavedRecord(snapshot);
    if (saved) this.deps.writeSavedSwim(snapshot.filmId, snapshot.format, saved);
    const set = this.listeners.get(key);
    if (set) {
      for (const listener of set) listener(snapshot);
    }
    for (const listener of this.anyListeners) listener(snapshot);
  }

  private update(key: string, patch: (current: TestSwimSnapshot) => TestSwimSnapshot): void {
    const current = this.snapshots.get(key);
    if (!current) return;
    this.publish(key, patch(current));
  }

  private async execute(
    run: { key: string; filmId: string; format: TestSwimFormat; abort: AbortController; slept: boolean },
    startFilmMark: string | null,
    startFilmHash: string | null,
    durationSec: number,
    startedMs: number,
    timing: SwimTimingRecord | null,
  ): Promise<void> {
    const { key, filmId, format, abort } = run;
    // Mark and manifest hash of the film this check ACTUALLY drew; refreshed in onStart whenever a run begins or restarts after waiting.
    let drawnMark = startFilmMark;
    let drawnFilmHash = startFilmHash;
    let runStartedMs = startedMs;
    let lastTickMs = this.deps.now();
    const sleepTimer = setInterval(() => {
      const nowMs = this.deps.now();
      if (detectSleepGap(lastTickMs, nowMs)) {
        run.slept = true;
        abort.abort();
      }
      lastTickMs = nowMs;
    }, SLEEP_WATCH_MS);

    try {
      const round = ++this.roundCounter;
      const outcome = await this.deps.checkFilm({
        film: filmId,
        format,
        round,
        signal: abort.signal,
        onWait: (why) => {
          this.update(key, (cur) => ({
            ...cur,
            phase: "waiting",
            waitReason: sanitizeAgentText(why),
            updatedAt: new Date(this.deps.now()).toISOString(),
          }));
        },
        onStart: () => {
          const startedInfo = this.deps.filmInfo(filmId, format);
          if (startedInfo) {
            drawnMark = startedInfo.filmMark;
            drawnFilmHash = startedInfo.filmHash ?? null;
          }
          runStartedMs = this.deps.now();
          this.update(key, (cur) => ({
            ...cur,
            phase: "running",
            filmMark: drawnMark,
            percent: 0,
            activeStep: "render",
            activeDetail: "Preparing preview copy",
            momentSec: 0,
            waitReason: null,
            error: null,
            steps: initialSteps(),
            estimate: estimateRemainingSec({ durationSec, percent: 0, elapsedSec: 0, timing }),
            updatedAt: new Date(runStartedMs).toISOString(),
          }));
        },
        onPercent: (percent) => {
          const elapsedSec = Math.max(0, (this.deps.now() - runStartedMs) / 1000);
          this.update(key, (cur) => ({
            ...cur,
            phase: "running",
            waitReason: null,
            percent,
            estimate: estimateRemainingSec({ durationSec, percent, elapsedSec, timing }),
            updatedAt: new Date(this.deps.now()).toISOString(),
          }));
        },
        onProgress: (progress: WorkerProgress) => {
          const elapsedSec = Math.max(0, (this.deps.now() - runStartedMs) / 1000);
          this.update(key, (cur) => ({
            ...cur,
            phase: "running",
            waitReason: null,
            percent: progress.percent,
            activeStep: progress.step,
            momentSec: progress.momentSec,
            activeDetail: progress.detail ? sanitizeAgentText(progress.detail) : cur.activeDetail,
            estimate: estimateRemainingSec({ durationSec, percent: progress.percent, elapsedSec, timing }),
            steps: advanceSteps(cur.steps, progress.step, progress.detail),
            updatedAt: new Date(this.deps.now()).toISOString(),
          }));
        },
      });

      const nowMs = this.deps.now();
      const nowIso = new Date(nowMs).toISOString();

      if (run.slept) {
        this.update(key, (cur) => ({
          ...cur,
          phase: "slept",
          activeStep: null,
          waitReason: null,
          error: "Stopped because your Mac slept. Start the test swim again.",
          finishedAt: nowIso,
          updatedAt: nowIso,
        }));
        return;
      }

      if (abort.signal.aborted) {
        this.update(key, (cur) => ({
          ...cur,
          phase: "stopped",
          activeStep: null,
          waitReason: null,
          finishedAt: nowIso,
          updatedAt: nowIso,
        }));
        return;
      }

      if ("refused" in outcome) {
        this.update(key, (cur) => ({
          ...cur,
          phase: "failed",
          activeStep: null,
          waitReason: null,
          error: sanitizeAgentText(outcome.refused),
          finishedAt: nowIso,
          updatedAt: nowIso,
        }));
        return;
      }

      // Guard against false green: if measuring errored or produced no report, the swim failed.
      const details = outcome.details;
      const measureError = details?.record.measured.error ?? null;
      if (!details || measureError || !details.report) {
        const reason = sanitizeAgentText(
          measureError || outcome.faults[0] || "The measured check did not finish, so the film could not be cleared.",
        );
        this.update(key, (cur) => ({
          ...cur,
          phase: "failed",
          filmMark: startFilmMark,
          activeStep: null,
          waitReason: null,
          error: reason,
          finishedAt: nowIso,
          updatedAt: nowIso,
        }));
        return;
      }

      // Save real timing calibration for future honest estimates on this Mac.
      const elapsedSec = Math.max(1, (nowMs - runStartedMs) / 1000);
      const actualDuration = details.durationSec ?? durationSec;
      writeTiming(this.deps.timingFile(), nextTimingRecord(timing, actualDuration, elapsedSec, nowIso));

      const stillUrlFor = (framePath: string): string | undefined => {
        const saved = details.evidenceFiles[framePath];
        return saved ? `/api/test-swim/${encodeURIComponent(filmId)}/still?format=${format}&file=${encodeURIComponent(saved)}` : undefined;
      };
      const measuredProblems = buildProblemsFromResults({
        report: details.report,
        exportGateProblems: details.record.exportGate?.problems ?? [],
        faults: outcome.faults,
        stillUrlFor,
      });
      const summaryMap = summarizeMeasuredReport(details.report, details.record.exportGate ? details.record.exportGate.finished : null);
      const stillsSheetUrl = `/api/test-swim/${encodeURIComponent(filmId)}/still?format=${format}&file=${SHEET}`;

      const completedLocalSteps: TestSwimStepItem[] = initialSteps().map((step) => {
        if (step.key === "agent") return { ...step, state: "pending" };
        if (step.key === "render") return { ...step, state: "done", detail: "Preview copy ready" };
        if (step.key === "stills") return { ...step, state: "done", detail: `${outcome.sheet.seconds.length || 24} stills ready` };
        const info = summaryMap[step.key];
        if (info) return { ...step, state: info.state, detail: info.detail };
        return { ...step, state: "skipped", detail: "Not measured" };
      });

      // Optional read-only reviewer agent pass over the 24 stills.
      const reviewer = await this.deps.readyReviewer(filmId);
      let agentResult: StillsAgentResult;

      if (!reviewer) {
        agentResult = {
          status: "no-agent",
          name: null,
          model: null,
          note: "No signed-in agent was available to look at the pictures.",
          messages: [],
          problems: [],
        };
      } else {
        this.update(key, (cur) => ({
          ...cur,
          phase: "agent",
          percent: 96,
          activeStep: "agent",
          momentSec: outcome.sheet.seconds[0] ?? null,
          activeDetail: `${reviewer.name} is looking at 24 stills`,
          estimate: { seconds: null, approximate: true },
          durationSec: actualDuration,
          stillsSheetUrl,
          steps: completedLocalSteps.map((s) => (s.key === "agent" ? { ...s, state: "active", detail: `${reviewer.name} \u00b7 ${reviewer.model}` } : s)),
          problems: measuredProblems,
          agent: { status: "running", name: reviewer.name, model: reviewer.model, note: null, messages: [] },
          updatedAt: new Date(this.deps.now()).toISOString(),
        }));

        this.agentReviewFilmId = filmId;
        try {
          agentResult = await this.deps.runStillsAgent({
            filmId,
            format,
            sheetPath: outcome.sheet.file,
            seconds: outcome.sheet.seconds,
            reviewer,
            signal: abort.signal,
            onNote: (note) => {
              this.update(key, (cur) => ({
                ...cur,
                momentSec: note.momentSec ?? cur.momentSec,
                agent: { ...cur.agent, messages: [...cur.agent.messages, note].slice(-MAX_AGENT_MESSAGES) },
                updatedAt: new Date(this.deps.now()).toISOString(),
              }));
            },
          });
        } finally {
          this.agentReviewFilmId = null;
        }
      }

      const endIso = new Date(this.deps.now()).toISOString();
      if (run.slept) {
        this.update(key, (cur) => ({
          ...cur,
          phase: "slept",
          activeStep: null,
          error: "Stopped because your Mac slept. Start the test swim again.",
          finishedAt: endIso,
          updatedAt: endIso,
        }));
        return;
      }
      if (abort.signal.aborted) {
        this.update(key, (cur) => ({ ...cur, phase: "stopped", activeStep: null, finishedAt: endIso, updatedAt: endIso }));
        return;
      }

      const allProblems = [...measuredProblems, ...agentResult.problems];
      const finalSteps: TestSwimStepItem[] = completedLocalSteps.map((s) =>
        s.key !== "agent"
          ? s
          : {
              ...s,
              state: agentResult.status === "done" ? "done" : agentResult.status === "no-agent" ? "skipped" : "failed",
              detail: agentResult.note ?? (agentResult.name ? `${agentResult.name} \u00b7 ${agentResult.model}` : undefined),
            },
      );

      // Compare the film that was actually drawn (taken in onStart and recorded by the worker) against what is on disk now.
      // If the film changed while drawing or during the picture look, keep the measured results and agent notes, but mark "stale" (never "passed").
      const endInfo = this.deps.filmInfo(filmId, format);
      const hashMismatch = Boolean(drawnFilmHash && details.record.filmHash && details.record.filmHash !== drawnFilmHash);
      const markChanged = Boolean(drawnMark && endInfo?.filmMark && endInfo.filmMark !== drawnMark);
      const changedWhileRunning = hashMismatch || markChanged;

      const passed = outcome.faults.length === 0 && allProblems.length === 0;
      const finalPhase: TestSwimPhase = changedWhileRunning ? "stale" : passed ? "passed" : "problems";

      this.update(key, (cur) => ({
        ...cur,
        phase: finalPhase,
        filmMark: drawnMark,
        durationSec: actualDuration,
        percent: 100,
        activeStep: null,
        momentSec: allProblems[0]?.momentSec ?? null,
        activeDetail: null,
        waitReason: null,
        error: changedWhileRunning ? "The film changed while the check was running." : null,
        estimate: changedWhileRunning
          ? estimateRemainingSec({ durationSec: actualDuration, percent: 0, elapsedSec: 0, timing })
          : { seconds: 0, approximate: false },
        steps: finalSteps,
        problems: allProblems,
        stillsSheetUrl,
        agent: {
          status: agentResult.status,
          name: agentResult.name,
          model: agentResult.model,
          note: agentResult.note,
          messages: agentResult.messages,
        },
        finishedAt: endIso,
        updatedAt: endIso,
      }));
    } catch (err) {
      const endIso = new Date(this.deps.now()).toISOString();
      this.update(key, (cur) => ({
        ...cur,
        phase: "failed",
        activeStep: null,
        waitReason: null,
        error: sanitizeAgentText(err instanceof Error ? err.message : String(err)),
        finishedAt: endIso,
        updatedAt: endIso,
      }));
    } finally {
      clearInterval(sleepTimer);
      this.agentReviewFilmId = null;
      if (this.active === run) this.active = null;
    }
  }
}

let sharedRunner: TestSwimRunner | null = null;

/** Returns the shared Studio Test Swim runner. */
export function testSwimRunner(): TestSwimRunner {
  sharedRunner ??= new TestSwimRunner();
  return sharedRunner;
}
