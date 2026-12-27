/**
 * File Description: Builds the generated, gitignored files (first made for Remotion's CLI bundle, which is gone; only the
 * active-film pointer still reads them): one shadow module per video package (src/dl/films/<slug>.ts), the bundled SVG
 * source map and src/dl/activeFilm.ts. Personal videos live in videos/ (or AIDEOS_VIDEOS_DIR) and
 * are never committed, so none of these can be committed either; `ensureGenerated` rebuilds all of
 * them from whatever packages are on disk, falling back to the committed examples/ on a fresh
 * clone. It is run by npm's postinstall and by the pre-hooks of every script that bundles them.
 * Deliberately free of the trace bus and the model clients so a bare install can run it.
 * Inputs and outputs: video package manifests and SVGs -> generated TypeScript shadow files.
 * Used by: scripts/ensure_generated.ts, scripts/render_active.ts, backend/pipeline/filmStore.ts, backend/reelCut/store.ts, backend/allCheck/best.ts, backend/lessons/verdict.ts, editor/vite.config.ts, backend/server/routes/design.ts, backend/server/routes/projects.ts.
 */

import { environment } from "../env";
import { REPO_ROOT as repositoryRoot } from "../paths";

import fs from "fs";
import path from "path";
import { dropLegacyFilmBlocks, type Film } from "../../src/dl/schema";
import { getVideosDir, listVideoPackages, resolvePackageDir } from "../videoPackageLoader";
import { buildSvgSources } from "../scene/buildSvgSources";
import { deliveryTimeline, DELIVERY_CONFIG } from "../../src/dl/delivery";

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

/** The generated module that points Remotion's CLI render at one film. */
function activeFilmModule(slug: string): string {
  const file = path.join(resolvePackageDir(slug), "film.json");
  const long = JSON.parse(fs.readFileSync(file, "utf8")) as Film;
  const identity = deliveryTimeline(long, "reel").totalFrames / long.fps <= DELIVERY_CONFIG.reel.maxSec && !long.beatTiming;
  const hasReel = !identity && fs.existsSync(path.join(resolvePackageDir(slug), "reel/film.json"));
  const scope = environment.AIDEOS_VIDEOS_DIR ? "// AIDEOS_VIDEOS_DIR\n" : "";
  return `${scope}import { ${exportName(slug)} } from "./films/${slug}";
${hasReel ? `import { ${exportName(slug)} as reelFilm } from "./films/${slug}.reel";` : ""}
import type { Film } from "./schema";

export const ACTIVE_FILM: Film = ${exportName(slug)};
export const ACTIVE_REEL_FILM: Film = ${hasReel ? "reelFilm" : "ACTIVE_FILM"};
`;
}

/** Writes a file only when its text differs, so an idle rebuild never makes Vite hot-reload. */
function writeIfChanged(file: string, text: string): boolean {
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
  return true;
}

/**
 * Rebuilds every generated, gitignored file from the packages on disk: one shadow module per
 * package (src/dl/films/<slug>.ts), the bundled SVG source map, and an activeFilm.ts when none
 * exists. Safe to run at any time; a fresh clone gets the committed example, an owner gets all
 * of their videos. Shadows with no package behind them are removed. Packages whose film.json does
 * not parse are skipped, never fatal.
 */
export function ensureGenerated(): { shadows: number; svgAssets: number; activeFilm: string } {
  const activeFile = path.join(ROOT, "src/dl/activeFilm.ts");
  const source = fs.existsSync(activeFile) ? fs.readFileSync(activeFile, "utf8") : "";
  const activeId = readActiveFilmId();
  const protectedSlug = !environment.AIDEOS_VIDEOS_DIR && source.startsWith("// AIDEOS_VIDEOS_DIR\n")
    ? activeId ?? undefined : undefined;
  let shadows = 0;
  let firstPersonal: string | null = null;
  let firstExample: string | null = null;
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
    if (file.startsWith(getVideosDir() + path.sep)) firstPersonal ??= slug;
    else firstExample ??= slug;
    if (slug === protectedSlug) continue;
    if (writeIfChanged(path.join(FILMS_DIR, `${slug}.ts`), filmModule(film))) shadows++;
    const reelFile = path.join(resolvePackageDir(slug), "reel/film.json");
    if (fs.existsSync(reelFile)) {
      try {
        const reel = dropLegacyFilmBlocks(JSON.parse(fs.readFileSync(reelFile, "utf8")) as Film);
        if (reel.id === slug && writeIfChanged(path.join(FILMS_DIR, `${slug}.reel.ts`), filmModule(reel))) shadows++;
      } catch { /* An invalid derived film is refused by the render guard. */ }
    } else fs.rmSync(path.join(FILMS_DIR, `${slug}.reel.ts`), { force: true });
  }
  // A shadow whose package is gone (a deleted video, or a test fixture from an earlier run) would
  // still be listed by the studio, so only shadows of packages on disk are kept.
  const available = new Set(listVideoPackages());
  if (protectedSlug) available.add(protectedSlug);
  if (fs.existsSync(FILMS_DIR)) {
    for (const file of fs.readdirSync(FILMS_DIR)) {
      if (file.endsWith(".ts") && !available.has(file.replace(/(?:\.reel)?\.ts$/, ""))) fs.rmSync(path.join(FILMS_DIR, file), { force: true });
    }
  }
  const svgAssets = buildSvgSources();

  let activeFilm = "";
  if (!protectedSlug && activeId && fs.existsSync(path.join(FILMS_DIR, `${activeId}.ts`))) {
    activeFilm = activeId;
  } else if (firstPersonal ?? firstExample) {
    activeFilm = (firstPersonal ?? firstExample) as string;
  }
  if (activeFilm && !protectedSlug) setActiveFilm(activeFilm);
  return { shadows, svgAssets, activeFilm };
}

/** The film id src/dl/activeFilm.ts points at, or null when the file or its import line is missing. */
export function readActiveFilmId(): string | null {
  const activeFile = path.join(ROOT, "src/dl/activeFilm.ts");
  if (!fs.existsSync(activeFile)) return null;
  return /from\s+["']\.\/films\/([a-z0-9-]+)["']/.exec(fs.readFileSync(activeFile, "utf8"))?.[1] ?? null;
}

/** Points src/dl/activeFilm.ts at a package so Remotion's CLI render bundles that film. */
export function setActiveFilm(slug: string): void {
  if (!FILM_ID.test(slug)) throw new Error(`invalid film id "${slug}"`);
  writeIfChanged(path.join(ROOT, "src/dl/activeFilm.ts"), activeFilmModule(slug));
}
