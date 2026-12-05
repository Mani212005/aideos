/**
 * File Description: The renderer choice for every render job. By default (`auto`) the native renderer draws every film its emitter supports in that format and its own loader accepts (`aideos-render check`, asked while the job prepares: a picture or SVG content it cannot draw yet) and whose layout fits (a `NativeUnsupportedError` raised while preparing, such as a Distribution taller than its panel), and Remotion renders everything else exactly as before, with every refusal reason logged. `AIDEOS_RENDERER=remotion` (or `--renderer remotion`) is the kill switch that keeps every film on Remotion; `AIDEOS_RENDERER=native` requires native and fails a film it cannot draw. A native failure on a film native accepted is an error, never a fallback. It also reads the `showRail` prop from Remotion's `--props` flag, so a manual render drops the chapter rail in either renderer.
 * Inputs and outputs: the requested mode (and a `--props` value), a film and a format, and factories for both renderers -> the chosen Renderer, its name and the refusal reasons (or a Renderer that makes that choice when the job prepares).
 * Used by: backend/pipeline/run.ts (render stage), backend/exportJobs.ts (studio Export), backend/geminiReview/render.ts (review and all-check renders), scripts/render_active.ts (`aideos render`, `aideos reel`), backend/rendererSelection.test.ts.
 */

import { environment } from "./env";
import { callerWorkingDirectory } from "./paths";

import fs from "node:fs";
import path from "node:path";

import type { Film } from "../src/dl/schema";
import { nativeSupport, NativeUnsupportedError, type NativeFormat } from "./renderIr/emit";
import { nativeBinaryProblem, NativeLoadRefusal } from "./nativeRenderer";
import type { Renderer, RenderRequest } from "./renderJob";

export type RendererName = "remotion" | "native";
/** `auto` picks native when it can draw the film, `remotion` is the kill switch, `native` requires native. */
export type RendererMode = "auto" | RendererName;

const MODES: readonly RendererMode[] = ["auto", "remotion", "native"];

/** Validates a mode name; an empty or missing value is `auto`. */
export function parseRendererMode(raw: string | undefined): RendererMode {
  const value = raw?.trim() || "auto";
  if (!(MODES as readonly string[]).includes(value)) throw new Error(`Unknown renderer "${value}": use auto, remotion or native`);
  return value as RendererMode;
}

/** Reads the renderer mode from `AIDEOS_RENDERER`; `auto` when unset. */
export function rendererModeFromEnv(env: NodeJS.ProcessEnv = environment): RendererMode {
  return parseRendererMode(env.AIDEOS_RENDERER);
}

/** Reads the requested mode from a `--renderer X` argument or `AIDEOS_RENDERER` (the argument wins); `auto` by default. */
export function requestedRenderer(argv: string[], env: NodeJS.ProcessEnv = environment): { name: RendererMode; rest: string[] } {
  const rest = [...argv];
  let raw = env.AIDEOS_RENDERER;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--renderer" || arg.startsWith("--renderer=")) {
      const value = arg === "--renderer" ? rest[i + 1] : arg.slice("--renderer=".length);
      if (value === undefined) throw new Error("--renderer needs a value: auto, remotion or native");
      raw = value;
      rest.splice(i, arg === "--renderer" ? 2 : 1);
      i--;
    }
  }
  return { name: parseRendererMode(raw), rest };
}

/**
 * Reads the `showRail` composition prop (`src/dl/runtime.ts`) from Remotion's `--props` flag, an inline JSON object or a path
 * to a JSON file resolved against `cwd`, read the way the Remotion CLI reads it, so the native renderer honours the same switch.
 * Undefined when no `--props` is given or it has no `showRail`; a malformed value throws rather than silently drawing the rail.
 */
export function requestedShowRail(argv: string[], cwd: string = callerWorkingDirectory()): boolean | undefined {
  let raw: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--props") {
      raw = argv[i + 1];
      if (raw === undefined) throw new Error("--props needs a value: a JSON object or a path to a JSON file");
      i++;
    } else if (arg.startsWith("--props=")) {
      raw = arg.slice("--props=".length);
    }
  }
  if (raw === undefined) return undefined;
  const file = path.resolve(cwd, raw);
  let props: unknown;
  try {
    props = JSON.parse(fs.existsSync(file) && fs.statSync(file).isFile() ? fs.readFileSync(file, "utf8") : raw);
  } catch {
    throw new Error(`--props is neither valid JSON nor a path to a JSON file: ${raw}`);
  }
  if (props === null || typeof props !== "object" || Array.isArray(props)) throw new Error(`--props must be a JSON object: ${raw}`);
  const value = (props as Record<string, unknown>).showRail;
  if (value !== undefined && typeof value !== "boolean") throw new Error(`--props showRail must be true or false, not ${JSON.stringify(value)}`);
  return value;
}

/** The outcome of a choice: which renderer draws the film and, when Remotion does in `auto`, every reason native could not. */
export interface RendererChoice {
  name: RendererName;
  renderer: Renderer;
  fallbackReason?: string;
}

/** Picks the renderer for one film and format. Only the chosen factory runs. */
export function selectRenderer(
  film: Film,
  format: NativeFormat,
  requested: RendererMode,
  factories: { remotion: () => Renderer; native: () => Renderer },
  checks: { binaryProblem?: () => string | null } = {},
): RendererChoice {
  if (requested === "remotion") return { name: "remotion", renderer: factories.remotion() };
  const reasons = nativeSupport(film, format);
  const binary = (checks.binaryProblem ?? nativeBinaryProblem)();
  if (binary) reasons.push(binary);
  if (reasons.length === 0) return { name: "native", renderer: factories.native() };
  if (requested === "native") {
    throw new Error(`AIDEOS_RENDERER=native: the native renderer cannot render "${film.id}" (${format}): ${reasons.join("; ")}`);
  }
  return { name: "remotion", renderer: factories.remotion(), fallbackReason: reasons.join("; ") };
}

/** One line that says which renderer draws a film and why, for the caller's log. */
export function describeChoice(choice: RendererChoice, film: Film, format: NativeFormat): string {
  if (choice.name === "native") return `${format}: native renderer draws "${film.id}"`;
  return choice.fallbackReason
    ? `${format}: Remotion renders "${film.id}"; the native renderer cannot: ${choice.fallbackReason}`
    : `${format}: Remotion renders "${film.id}" (AIDEOS_RENDERER=remotion)`;
}

/**
 * A Renderer that makes the choice when the job prepares, so it sees the film the job actually renders (after the
 * studio's `prepareFilm`), then hands every step to the chosen renderer unchanged. Its `name` and
 * `profileSettingsApplied` are the chosen renderer's, so the job's sidecar records what really drew the film.
 */
export function createSelectedRenderer(options: {
  mode: RendererMode;
  remotion: () => Renderer;
  native: () => Renderer;
  /** Receives the choice before anything renders. */
  onChoice?: (choice: RendererChoice, message: string) => void;
  binaryProblem?: () => string | null;
}): Renderer {
  let chosen: Renderer | undefined;
  /** The chosen renderer, or an error when a step runs before `prepare`. */
  const active = (): Renderer => {
    if (!chosen) throw new Error("the renderer was used before the job prepared it");
    return chosen;
  };
  return {
    get name() {
      return chosen?.name;
    },
    get profileSettingsApplied() {
      return chosen?.profileSettingsApplied;
    },
    /**
     * Chooses for this request's film and format, then prepares the chosen renderer. In `auto`, a film the native
     * loader refuses while preparing (before any frame) is rendered on Remotion instead, with the refusal as the reason.
     */
    async prepare(request: RenderRequest, context) {
      let choice = selectRenderer(request.film, request.format, options.mode, options, { binaryProblem: options.binaryProblem });
      chosen = choice.renderer;
      if (choice.name === "native" && options.mode === "auto") {
        try {
          await chosen.prepare?.(request, context);
          options.onChoice?.(choice, describeChoice(choice, request.film, request.format));
          return;
        } catch (error) {
          // Layout refuses what only the measurer can see (a Distribution taller than its panel) the same way the loader refuses a document.
          if (!(error instanceof NativeLoadRefusal) && !(error instanceof NativeUnsupportedError)) throw error;
          await chosen.cleanup?.();
          choice = { name: "remotion", renderer: options.remotion(), fallbackReason: `the native loader refused it: ${error.message}` };
          chosen = choice.renderer;
        }
      }
      options.onChoice?.(choice, describeChoice(choice, request.film, request.format));
      await chosen.prepare?.(request, context);
    },
    /** Delegates to the chosen renderer. */
    checkDiskBudget(request, context) {
      return active().checkDiskBudget(request, context);
    },
    /** Delegates to the chosen renderer; a native failure stays a failure. */
    render(request, context) {
      return active().render(request, context);
    },
    /** Delegates to the chosen renderer when one was chosen. */
    async cleanup() {
      await chosen?.cleanup?.();
    },
  };
}
