/**
 * File Description: Reads the render options a manual render takes on its command line: an optional named film slug (positional or `--film`), `--channel`, and `--props` whose `showRail` switch draws the film without the chapter rail, plus resolving the target film without switching the active film.
 * Inputs and outputs: the command's arguments and working directory -> parsed render options, the requested `showRail` value, and the resolved `{ slug, film }` target, or an error naming a malformed one.
 * Used by: scripts/render_active.ts (`aideos render`, `aideos reel`), backend/renderArgs.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import type { Film } from "../src/dl/schema";
import { callerWorkingDirectory } from "./paths";
import { readFilm, readPackageFilm } from "./pipeline/filmStore";
import { ensureGenerated, FILM_ID } from "./pipeline/generatedFiles";

/** Parsed command-line options for `aideos render` / `aideos reel` / `scripts/render_active.ts`. */
export interface RenderCliOptions {
  /** Named film slug to render without touching activeFilm.ts; undefined renders the active film. */
  film?: string;
  channel?: string;
  propArgs: string[];
}

// Records a requested film slug, refusing invalid ids or two film names in one call.
function acceptFilmSlug(current: string | undefined, value: string): string {
  if (!value) throw new Error("Missing film slug after --film");
  if (!FILM_ID.test(value)) throw new Error(`Invalid film id "${value}": lowercase letters, digits and dashes only`);
  if (current !== undefined) throw new Error(`Film specified twice: "${current}" and "${value}"`);
  return value;
}

/**
 * Parses and validates render arguments, accepting an optional positional `<film>` or `--film <slug>`,
 * `--props`, and `--channel`, so mistyped flags are never silently ignored.
 */
export function parseRenderOptions(argv: string[]): RenderCliOptions {
  let film: string | undefined;
  let channel: string | undefined;
  const propArgs: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--props") {
      if (i + 1 >= argv.length) throw new Error("Missing value after --props");
      propArgs.push(arg, argv[++i]);
    } else if (arg.startsWith("--props=")) {
      propArgs.push(arg);
    } else if (arg === "--channel") {
      if (i + 1 >= argv.length) throw new Error("Missing channel slug after --channel");
      channel = argv[++i];
    } else if (arg.startsWith("--channel=")) {
      channel = arg.slice("--channel=".length);
    } else if (arg === "--film") {
      if (i + 1 >= argv.length) throw new Error("Missing film slug after --film");
      film = acceptFilmSlug(film, argv[++i]);
    } else if (arg.startsWith("--film=")) {
      film = acceptFilmSlug(film, arg.slice("--film=".length));
    } else if (!arg.startsWith("-")) {
      film = acceptFilmSlug(film, arg);
    } else {
      throw new Error(
        `Unknown render argument "${arg}": accepted arguments are [film], --film <slug>, --props (for example --props='{"showRail":false}'), and --channel <slug>`,
      );
    }
  }
  return { film, channel, propArgs };
}

/**
 * Resolves the film to render: when `requestedSlug` is given, loads that package directly without touching
 * `src/dl/activeFilm.ts`; when omitted, falls back to the active film.
 */
export function resolveRenderTarget(
  requestedSlug?: string,
  { activeSlug = () => ensureGenerated().activeFilm }: { activeSlug?: () => string } = {},
): { slug: string; film: Film } {
  if (requestedSlug !== undefined) {
    if (!FILM_ID.test(requestedSlug)) throw new Error(`Invalid film id "${requestedSlug}": lowercase letters, digits and dashes only`);
    const film = readPackageFilm(requestedSlug);
    if (!film) throw new Error(`No film found for "${requestedSlug}"`);
    return { slug: requestedSlug, film };
  }
  const slug = activeSlug();
  if (!slug) throw new Error("No active film found. Ensure a video package exists in videos/ or examples/.");
  const film = readFilm(slug);
  if (!film) throw new Error(`No film found for "${slug}"`);
  return { slug, film };
}

/**
 * Reads the `showRail` switch from the `--props` flag of `aideos render` and `aideos reel`: an inline JSON object or a path
 * to a JSON file resolved against `cwd` (the flag and its reading are the ones the Remotion CLI had, so existing commands keep
 * working). Undefined when no `--props` is given or it has no `showRail`; a malformed value throws rather than silently drawing the rail.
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
