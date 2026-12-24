/**
 * File Description: Renderer-independent render lifecycle, delivery policy and output provenance.
 * Inputs and outputs: a film snapshot, renderer and cancellation -> a mastered, probed output and content sidecar (which names the renderer that drew it when the renderer says).
 * Used by: pipeline final renders, studio exports, review renders and the render CLI.
 */

import { createHash } from "node:crypto";
import { hashFile } from "./assets/store";
import fs from "node:fs";
import path from "node:path";
import lockfile from "proper-lockfile";
import type { Film } from "../src/dl/schema";
import type { ProductionFormat, RenderedOutput } from "./pipeline/types";
import { resolvePackageDir } from "./videoPackageLoader";
import { ensureRetimedAudio } from "./audio";
import { assertVideoDeliverable, declaredPlainGround } from "./deliveryGround";
import { masterAudio, type MasterResult } from "./masterAudio";
import { describeVideo } from "./pipeline/render";
import { deliverMaster, fileDigest, prepareDeliveryRoot } from "./deliveredMaster";
import { assertFilmFinished, type GateReport } from "./exportGate";
import { assertFilmRights } from "./assets/rightsGate";
import { buildRightsManifest, deriveHookRights, rightsManifestPath, writeRightsManifest, type RightsManifest } from "./assets/rightsOutputs";

export type RenderState =
  | "queued"
  | "preparing"
  | "rendering"
  | "mastering"
  | "probed"
  | "done"
  | "failed"
  | "cancelled";
export type RenderProfile = "draft" | "review" | "final";

/** Encoder policy shared with future native backends; adapters choose how to express it. */
export const RENDER_PROFILES = Object.freeze({
  draft: Object.freeze({
    intermediate: "lossless",
    codec: "h264",
    crf: 16,
    pixelFormat: "yuv420p",
    range: "limited",
    audioCodec: "aac",
    audioBitrate: 320_000,
  }),
  review: Object.freeze({
    intermediate: "lossless",
    codec: "h264",
    crf: 16,
    pixelFormat: "yuv420p",
    range: "limited",
    audioCodec: "aac",
    audioBitrate: 320_000,
  }),
  final: Object.freeze({
    intermediate: "lossless",
    codec: "h264",
    crf: 16,
    pixelFormat: "yuv420p",
    range: "limited",
    audioCodec: "aac",
    audioBitrate: 320_000,
  }),
});
export type RenderProfileSetting = keyof (typeof RENDER_PROFILES)["final"];

const NEXT: Partial<Record<RenderState, RenderState>> = {
  queued: "preparing",
  preparing: "rendering",
  rendering: "mastering",
  mastering: "probed",
  probed: "done",
};

/** Rejects impossible phase changes and makes terminal states immutable. */
export function transitionRenderJob(
  state: RenderState,
  next: RenderState,
): RenderState {
  if (
    !(state in NEXT) ||
    (next !== NEXT[state] && next !== "failed" && next !== "cancelled")
  ) {
    throw new Error(`Invalid RenderJob transition: ${state} -> ${next}`);
  }
  return next;
}

export interface RenderRequest {
  film: Film;
  format: ProductionFormat;
  outPath: string;
  profile: RenderProfile;
  frames?: [number, number];
  /** The source film's title for a finished cut published to the title library. */
  delivery?: { title: string };
  /** Publish to an explicitly chosen outPath without replacing: an identical existing render counts as done, different bytes are refused. */
  noReplace?: boolean;
}

export interface RenderContext {
  signal: AbortSignal;
  forceSignal: AbortSignal;
  onOutput: (text: string) => void;
}

/** A native renderer implements this contract without importing any capture-framework types. */
export interface Renderer {
  /** Which renderer drew the frames ("native"); recorded in the sidecar when known. */
  readonly name?: string;
  /** Identifies profile settings this adapter actually applies to its encoded output. */
  profileSettingsApplied?: Partial<Record<RenderProfileSetting, boolean>>;
  prepare?: (
    request: RenderRequest,
    context: RenderContext,
  ) => Promise<void> | void;
  checkDiskBudget: (
    request: RenderRequest,
    context: RenderContext,
  ) => Promise<void>;
  render: (request: RenderRequest, context: RenderContext) => Promise<void>;
  cleanup?: () => Promise<void> | void;
}

export interface RenderServices {
  checkDeliverable: (request: RenderRequest) => void;
  /** Refuses a film that uses a user asset whose rights are not own or green; returns the rights manifest to write beside the output, or null when the film uses no user asset. */
  checkRights?: (film: Film) => RightsManifest | null;
  checkBroll: (film: Film) => void;
  retimeAudio: (film: Film) => void;
  /** The export gate (docs/EXPORT_GATE.md): refuses a final export of a film that is not finished, before a frame is drawn. Returns its report, or null when the check ran elsewhere. */
  checkFinished: (request: RenderRequest, onLog?: (message: string) => void) => Promise<GateReport | null> | GateReport | null;
  master: (
    file: string,
    onLog?: (message: string) => void,
  ) => MasterResult | Promise<MasterResult>;
  probe: (
    format: ProductionFormat,
    file: string,
  ) => RenderedOutput | Promise<RenderedOutput>;
}

/** Refuses missing requested footage before invoking any renderer. */
export function assertBrollReady(film: Film): void {
  const pending = film.shots.filter(
    (shot) =>
      shot.needsFootage &&
      !fs.existsSync(
        path.join(resolvePackageDir(film.id), "footage", `${shot.id}.mp4`),
      ),
  );
  if (pending.length)
    throw new Error(
      `Cannot render video: GPU B-Roll footage is still pending for ${pending.length} shot(s) (${pending.map((shot) => shot.id).join(", ")}). Please complete B-roll generation first.`,
    );
}

const SERVICES: RenderServices = {
  checkDeliverable: ({ film, format }) => assertVideoDeliverable([{ film, format }]),
  checkRights: (film) => {
    const assessment = assertFilmRights(film);
    const manifest = buildRightsManifest(film.id, assessment);
    // Criterion 15 reads evidence/hook-rights.json, so it is refreshed from the same rights the gate just cleared.
    deriveHookRights(film, assessment);
    return manifest;
  },
  checkBroll: assertBrollReady,
  retimeAudio: ensureRetimedAudio,
  checkFinished: ({ film, format }, onLog) => assertFilmFinished(film, format, onLog),
  master: masterAudio,
  probe: describeVideo,
};

/** Hashes canonical film content so object key order does not change provenance. */
export function renderFilmHash(film: Film): string {
  return createHash("sha256")
    .update(
      JSON.stringify(film, (_key, value) => {
        if (value && typeof value === "object" && !Array.isArray(value))
          return Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, value[key]]),
          );
        return value;
      }),
    )
    .digest("hex");
}

// Verifies that this complete native export came from the film whose controls are being reviewed.
export async function matchesProductionRender(film: Film, file: string, format: ProductionFormat): Promise<boolean> {
  try {
    const record = JSON.parse(await fs.promises.readFile(`${file}.render.json`, "utf8"));
    return record.renderer === "native" && record.output?.format === format && record.frames === undefined &&
      record.filmHash === renderFilmHash(film) && typeof record.outputHash === "string" &&
      record.outputHash === await hashFile(file);
  } catch {
    return false;
  }
}

/** Polls interval between attempts to take a publication lock another job holds. */
const PUBLICATION_LOCK_POLL_MS = 25;

/** Longest time a crashed holder can block publication before its lock is reclaimed as stale. */
const PUBLICATION_LOCK_STALE_MS = 5000;

/** Sleeps for a while but wakes early, with the abort reason, when the signal aborts. */
function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

// Names the records that travel beside a published MP4, in the order they are published.
function sidecarPaths(outPath: string): string[] {
  return [`${outPath}.master.json`, rightsManifestPath(outPath), `${outPath}.render.json`];
}

// Publishes an attempt to an explicitly chosen path without ever replacing an existing file or its records.
async function publishWithoutReplacing(request: RenderRequest, attemptPath: string): Promise<void> {
  const existing = fs.lstatSync(request.outPath, { throwIfNoEntry: false });
  const records = sidecarPaths(request.outPath).map((target, index) => ({ target, attempt: sidecarPaths(attemptPath)[index] }));
  const fresh = records.filter(({ attempt }) => fs.existsSync(attempt));
  if (!existing) {
    const orphan = records.find(({ target }) => fs.lstatSync(target, { throwIfNoEntry: false }));
    if (orphan) {
      throw new Error(`Refusing to publish ${request.outPath}: ${orphan.target} already exists beside a missing MP4; move it or choose another output directory`);
    }
    fs.renameSync(attemptPath, request.outPath);
  } else {
    if (!existing.isFile()) throw new Error(`Refusing to replace the existing ${request.outPath}: it is not a regular file`);
    const [kept, rendered] = [await fileDigest(request.outPath), await fileDigest(attemptPath)];
    if (kept !== rendered) {
      throw new Error(
        `Refusing to replace the existing ${request.outPath} with different bytes (kept sha256 ${kept.slice(0, 12)}, new render ${rendered.slice(0, 12)}); ` +
        "the existing file and its records were kept. Move it or choose another output directory",
      );
    }
  }
  // Identical bytes are already published, so only a record that is still missing is added.
  for (const { target, attempt } of fresh) {
    if (!fs.lstatSync(target, { throwIfNoEntry: false })) fs.renameSync(attempt, target);
  }
}

/**
 * Takes a cross-process publication lock with Node only (proper-lockfile), so it works on Linux and macOS
 * with no external binary. The holder keeps its lock fresh while alive; a crashed holder is reclaimed after
 * PUBLICATION_LOCK_STALE_MS, so an abandoned lock can neither block nor race a later publisher.
 */
async function acquirePublicationLock(
  outPath: string,
  signal: AbortSignal,
): Promise<() => Promise<void>> {
  const target = `${path.resolve(outPath)}.publish.lock`;
  for (;;) {
    signal.throwIfAborted();
    try {
      const release = await lockfile.lock(target, {
        // The target is only a name: it need not exist, and the lock lives in its own sibling directory.
        realpath: false,
        lockfilePath: `${target}.d`,
        stale: PUBLICATION_LOCK_STALE_MS,
        // A lost lock must not kill the render server; the publication steps are short renames.
        onCompromised: () => {},
      });
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        try {
          await release();
        } catch (error) {
          // The lock was reclaimed as stale while we held it: nothing is left to release.
          if ((error as NodeJS.ErrnoException).code !== "ERELEASED") throw error;
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ELOCKED") throw error;
      await abortableDelay(PUBLICATION_LOCK_POLL_MS, signal);
    }
  }
}

/** Creates a single-use job; cancellation waits for backend teardown before discarding partial output. */
export function createRenderJob(
  input: RenderRequest,
  renderer: Renderer,
  options: {
    prepareFilm?: (film: Film) => Promise<Film>;
    onState?: (state: RenderState) => void;
    onMaster?: (master: MasterResult, film: Film) => void;
    onOutput?: (text: string) => void;
    onLog?: (message: string) => void;
    services?: Partial<RenderServices>;
  } = {},
) {
  const request = structuredClone(input);
  const services = { ...SERVICES, ...options.services };
  const controller = new AbortController();
  const forceController = new AbortController();
  const context: RenderContext = {
    signal: controller.signal,
    forceSignal: forceController.signal,
    onOutput: options.onOutput ?? (() => {}),
  };
  let cleaned = false;
  let state: RenderState = "queued";
  let running:
    | Promise<{
        output: RenderedOutput;
        master: MasterResult;
        filmHash: string;
      }>
    | undefined;

  /** Publishes only validated lifecycle transitions. */
  const move = (next: RenderState): void => {
    state = transitionRenderJob(state, next);
    options.onState?.(state);
  };

  /** Stops between asynchronous phases as well as inside a cooperative backend. */
  const checkCancelled = (): void => controller.signal.throwIfAborted();

  /** Releases backend resources at most once, including a failing cleanup. */
  const cleanup = async (): Promise<void> => {
    if (cleaned) return;
    cleaned = true;
    await renderer.cleanup?.();
  };

  /** Executes the shared delivery steps exactly once for this immutable input snapshot. */
  const execute = async () => {
    let attemptDir: string | undefined;
    let attemptRequest = request;
    try {
      checkCancelled();
      if (request.delivery && (request.profile !== "final" || request.frames)) {
        throw new Error("Title delivery requires a complete final render");
      }
      // A title library that delivery cannot use fails now with its reason, not after the full render.
      if (request.delivery) prepareDeliveryRoot();
      if (request.format !== "long" && request.format !== "reel")
        throw new Error(
          `Invalid format "${request.format}". Supported formats are: long, reel`,
        );
      if (!Object.prototype.hasOwnProperty.call(RENDER_PROFILES, request.profile))
        throw new Error(`Invalid render profile "${request.profile}"`);
      move("preparing");
      if (options.prepareFilm)
        request.film = structuredClone(await options.prepareFilm(request.film));
      checkCancelled();
      services.checkDeliverable(request);
      const rightsManifest = services.checkRights?.(request.film) ?? null;
      services.checkBroll(request.film);
      services.retimeAudio(request.film);
      // A frame window or a draft is not an export of the film, so only a complete final render is held to the gate.
      const gate = request.profile === "final" && !request.frames ? await services.checkFinished(request, options.onLog) : null;
      checkCancelled();
      fs.mkdirSync(path.dirname(request.outPath), { recursive: true });
      attemptDir = fs.mkdtempSync(
        path.join(
          path.dirname(request.outPath),
          `.${path.basename(request.outPath)}.job-`,
        ),
      );
      attemptRequest = {
        ...request,
        outPath: path.join(attemptDir, path.basename(request.outPath)),
      };
      await renderer.prepare?.(attemptRequest, context);
      checkCancelled();
      await renderer.checkDiskBudget(attemptRequest, context);
      checkCancelled();
      const filmHash = renderFilmHash(request.film);
      move("rendering");
      checkCancelled();
      await renderer.render(attemptRequest, context);
      checkCancelled();
      if (!fs.existsSync(attemptRequest.outPath))
        throw new Error(
          `Render failed to create output file at ${attemptRequest.outPath}`,
        );
      move("mastering");
      checkCancelled();
      const master = await services.master(attemptRequest.outPath, options.onLog);
      checkCancelled();
      options.onMaster?.(master, request.film);
      const probed = await services.probe(request.format, attemptRequest.outPath);
      let output: RenderedOutput = { ...probed, path: request.outPath };
      checkCancelled();
      move("probed");
      checkCancelled();
      fs.writeFileSync(
        `${attemptRequest.outPath}.render.json`,
        JSON.stringify(
          {
            filmId: request.film.id,
            filmHash,
            ...(request.film.production ? {
              production: request.film.production,
              outputHash: await hashFile(attemptRequest.outPath),
              ...(request.frames ? { frames: request.frames } : {}),
            } : {}),
            ...(renderer.name ? { renderer: renderer.name } : {}),
            // A plain ground declared on purpose is delivered only with its written reason, recorded here.
            ...(declaredPlainGround(request.film) ? { plainGround: { reason: declaredPlainGround(request.film) } } : {}),
            ...(gate ? { gate } : {}),
            profile: request.profile,
            profilePolicy: RENDER_PROFILES[request.profile],
            profileSettingsApplied: Object.fromEntries(
              Object.keys(RENDER_PROFILES[request.profile]).map((setting) => [
                setting,
                renderer.profileSettingsApplied?.[
                  setting as RenderProfileSetting
                ] ?? false,
              ]),
            ),
            output,
          },
          null,
          2,
        ) + "\n",
      );
      if (rightsManifest) writeRightsManifest(rightsManifestPath(attemptRequest.outPath), rightsManifest);
      await cleanup();
      checkCancelled();
      if (request.delivery) {
        const delivered = await deliverMaster(request.film.id, request.delivery.title, attemptRequest.outPath, request.format, controller.signal);
        output = delivered;
        if (request.film.production) {
          const { delivery, ...facts } = delivered;
          const record = JSON.parse(fs.readFileSync(`${attemptRequest.outPath}.render.json`, "utf8")) as Record<string, unknown>;
          fs.writeFileSync(`${delivered.path}.render.json`, JSON.stringify({ ...record, outputHash: delivery.sha256, output: facts }, null, 2) + "\n");
        }
        fs.rmSync(attemptDir, { recursive: true, force: true });
        move("done");
        return { output, master, filmHash };
      }
      const releasePublication = await acquirePublicationLock(
        request.outPath,
        controller.signal,
      );
      try {
        checkCancelled();
        if (request.noReplace) {
          await publishWithoutReplacing(request, attemptRequest.outPath);
        } else {
          const attemptMasterReport = `${attemptRequest.outPath}.master.json`;
          if (fs.existsSync(attemptMasterReport))
            fs.renameSync(attemptMasterReport, `${request.outPath}.master.json`);
          else fs.rmSync(`${request.outPath}.master.json`, { force: true });
          // A render that uses user assets leaves the list of what was cleared beside it; one that does not leaves no stale list from an earlier render.
          if (rightsManifest)
            fs.renameSync(rightsManifestPath(attemptRequest.outPath), rightsManifestPath(request.outPath));
          else fs.rmSync(rightsManifestPath(request.outPath), { force: true });
          fs.renameSync(
            `${attemptRequest.outPath}.render.json`,
            `${request.outPath}.render.json`,
          );
          fs.renameSync(attemptRequest.outPath, request.outPath);
        }
      } finally {
        await releasePublication();
      }
      fs.rmSync(attemptDir, { recursive: true, force: true });
      move("done");
      return { output, master, filmHash };
    } catch (error) {
      await cleanup().catch((cleanupError) => {
        console.warn("[Render] Cleanup also failed", cleanupError);
      });
      move(controller.signal.aborted ? "cancelled" : "failed");
      if (attemptDir) fs.rmSync(attemptDir, { recursive: true, force: true });
      throw error;
    }
  };

  return {
    /** Returns the current lifecycle state. */
    get state(): RenderState {
      return state;
    },
    /** Starts the job, or returns the original execution when called again. */
    run() {
      return (running ??= Promise.resolve().then(execute));
    },
    /** Cancels once and waits for the backend to release its resources. */
    async cancel(): Promise<void> {
      if (state === "done" || state === "failed" || state === "cancelled")
        return;
      controller.abort(new Error("Render cancelled"));
      if (!running) running = Promise.resolve().then(execute);
      // The run caller receives the rejection. Cancellation waits for cleanup without reporting an expected abort twice.
      await running.catch((error) => {
        if (error !== controller.signal.reason && error?.name !== "AbortError") {
          console.warn("[Render] Job failed while cancelling", error);
        }
      });
    },
    /** Immediately signals the renderer tree during process shutdown. */
    forceCancel(): void {
      if (state === "done" || state === "failed" || state === "cancelled")
        return;
      forceController.abort();
      controller.abort(new Error("Render cancelled"));
      if (!running) running = Promise.resolve().then(execute);
    },
  };
}
