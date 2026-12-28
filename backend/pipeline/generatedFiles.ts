/**
 * File Description: Generates legacy film modules and bundled SVG sources for local packages.
 * Inputs and outputs: video package manifests and SVGs -> generated TypeScript shadow files.
 * Used by: scripts/ensure_generated.ts and backend/pipeline/filmStore.ts.
 */

import { REPO_ROOT as repositoryRoot } from "../paths";

import fs from "fs";
import path from "path";
import { dropLegacyFilmBlocks, type Film } from "../../src/dl/schema";
import { listVideoPackages, resolvePackageDir } from "../videoPackageLoader";
import { buildSvgSources } from "../scene/buildSvgSources";

/** Repo root, resolved from this module so the pipeline works from any cwd. */
export const ROOT = repositoryRoot;
export const FILMS_DIR = path.join(ROOT, "src/dl/films");
/** The schema's own id rule, which also makes path traversal unrepresentable. */
export const FILM_ID = /^[a-z0-9-]+$/;

/** `kv-cache` becomes `kvCacheFilm`: film ids may contain dashes, identifiers may not. */
export function exportName(id: string): string {
  const camel = id.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
  const identifier = `${camel}Film`;
  return /^[0-9]/.test(identifier) ? `_${identifier}` : identifier;
}

/** The generated shadow module: pure data behind a type-only import. */
export function filmModule(film: Film): string {
  return `import type { Film } from "../schema";\n\nexport const ${exportName(film.id)}: Film = ${JSON.stringify(film, null, 2)};\n`;
}

/** Reads the film back out of a shadow module `filmModule` wrote; throws when the text is not one. */
export function filmFromModule(text: string): Film {
  const json = /=\s*(\{[\s\S]*\})\s*;/.exec(text)?.[1];
  if (!json) throw new Error("not a generated film module");
  return dropLegacyFilmBlocks(JSON.parse(json) as Film);
}

/** Writes a file only when its text differs, so an idle rebuild never makes Vite hot-reload. */
function writeIfChanged(file: string, text: string): boolean {
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
  return true;
}

/** Refreshes legacy modules and SVG assets without changing the active film. */
export function ensureGenerated(): { shadows: number; svgAssets: number } {
  let shadows = 0;
  for (const slug of listVideoPackages()) {
    if (!FILM_ID.test(slug)) continue;
    const file = path.join(resolvePackageDir(slug), "film.json");
    if (!fs.existsSync(file)) continue;
    let film: Film;
    try {
      // The shadow is typed as Film, so block kinds the schema retired are dropped as parsing drops them.
      film = dropLegacyFilmBlocks(JSON.parse(fs.readFileSync(file, "utf8")) as Film);
    } catch {
      continue;
    }
    if (film.id !== slug) continue;
    if (writeIfChanged(path.join(FILMS_DIR, `${slug}.ts`), filmModule(film))) shadows++;
  }
  // A shadow whose package is gone (a deleted video, or a test fixture from an earlier run) would
  // still be listed by the studio, so only shadows of packages on disk are kept. A reel shadow
  // (<slug>.reel.ts) is no longer made, so one left from before goes too.
  const available = new Set(listVideoPackages());
  if (fs.existsSync(FILMS_DIR)) {
    for (const file of fs.readdirSync(FILMS_DIR)) {
      if (file.endsWith(".reel.ts") || (file.endsWith(".ts") && !available.has(file.replace(/\.ts$/, "")))) fs.rmSync(path.join(FILMS_DIR, file), { force: true });
    }
  }
  return { shadows, svgAssets: buildSvgSources() };
}
