/**
 * File Description: Persists derived reel films and resolves each delivery's film, words, look-plan provenance and source identity.
 * Inputs and outputs: package slug and derived Film -> reel manifest, generated shadow and checked delivery inputs with plan provenance.
 * Used by: reel build, production rendering, deterministic review and all-check.
 */
import fs from "node:fs";
import { prepareSoundtrack } from "../soundtrack";
import path from "node:path";
import { keepEffectRules, parseFilm, type Film } from "../../src/dl/schema";
import { resolvePackageDir } from "../videoPackageLoader";
import { DELIVERY_CONFIG, deliveryTimeline, type DeliveryConfig, type DeliveryFormat } from "../../src/dl/delivery";
import { filmFileRevision, readStoredFilm, replaceFilmFile } from "../pipeline/filmStore";
import { FILMS_DIR, filmModule } from "../pipeline/generatedFiles";
import { ProductionError } from "../pipeline/types";
import { parseReelBudget, type ReelBudget } from "./schema";
import {
  reelSourceFingerprintForDir,
  resolvePackageLookPlan,
  type FormatPlanSelection,
} from "./keptLook";

export type { FormatPlanSelection, FormatPlanSourceKind } from "./keptLook";

// Derives the writer's card reserve from the same rounded span Remotion delivers.
export function reelBudgetFor(film: Film, config: DeliveryConfig = DELIVERY_CONFIG): ReelBudget {
  const delivery = deliveryTimeline(film, "reel", { config });
  return parseReelBudget({ ...config.reel, endCardSec: (delivery.card?.durationInFrames ?? 0) / film.fps });
}

// Hashes the source bytes and delivery settings that can change a reel's narration or picture.
export function reelSourceFingerprint(slug: string): string {
  return reelSourceFingerprintForDir(resolvePackageDir(slug));
}

// Reads the derived reel film with the revision of its file, or null when the package has none.
export function readStoredReel(slug: string): { film: Film; rev: string } | null {
  const file = path.join(resolvePackageDir(slug), "reel/film.json"), rev = filmFileRevision(file);
  return rev === null ? null : { film: parseFilm(JSON.parse(fs.readFileSync(file, "utf8"))), rev };
}

// Writes only the derived reel manifest and shadow, without mutating the long owner record. With `baseRev`, a Short that has changed since is not overwritten.
export function writeReelFilm(slug: string, film: Film, baseRev?: string): Film {
  // The Short is scored from the long film, so its effects play the same way.
  const validated = parseFilm(keepEffectRules(prepareSoundtrack(parseFilm(film)), readStoredFilm(slug)?.film));
  if (validated.id !== slug) throw new Error(`reel film id must be ${slug}`);
  const dir = path.join(resolvePackageDir(slug), "reel");
  const file = path.join(dir, "film.json");
  replaceFilmFile(file, JSON.stringify(validated, null, 2) + "\n", baseRev ?? filmFileRevision(file), { name: `the Short of ${slug}` });
  fs.mkdirSync(FILMS_DIR, { recursive: true });
  fs.writeFileSync(path.join(FILMS_DIR, `${slug}.reel.ts`), filmModule(validated));
  return validated;
}

// Reads the derived reel film of a package, or null when it has none.
export function readReelFilm(slug: string): Film | null {
  return readStoredReel(slug)?.film ?? null;
}

// Names each format's authoritative inputs and resolved look-plan provenance, using the long words and long plan for an identity reel.
export function formatInputs(slug: string, format: DeliveryFormat): { film: string; words: string; plan: FormatPlanSelection } {
  const pkg = resolvePackageDir(slug);
  if (cinemaInputs(slug, format).independent) throw new Error("Independent Cinema reel requires Cinema inputs");
  const reelFile = path.join(pkg, "reel/film.json");
  const longFile = path.join(pkg, "film.json");
  const long = fs.existsSync(longFile) ? parseFilm(JSON.parse(fs.readFileSync(longFile, "utf8"))) : null;
  if (format === "long") {
    return {
      film: longFile,
      words: path.join(pkg, "voiceover_words.json"),
      plan: resolvePackageLookPlan({ packageDir: pkg, format: "long", longFilm: long }),
    };
  }
  const identity = Boolean(long && deliveryTimeline(long, "reel").totalFrames / long.fps <= DELIVERY_CONFIG.reel.maxSec);
  if (identity && !long?.soundtrack?.defaultScore && !long?.beatTiming) {
    return {
      film: longFile,
      words: path.join(pkg, "voiceover_words.json"),
      plan: resolvePackageLookPlan({ packageDir: pkg, format: "reel", longFilm: long, reelFilm: long, isIdentityReel: true }),
    };
  }
  if (!fs.existsSync(reelFile)) throw new Error(`needs reel cut: derived reel film is missing for "${slug}"`);
  const film = parseFilm(JSON.parse(fs.readFileSync(reelFile, "utf8")));
  const isCut = film.voiceover?.src === `videos/${slug}/reel/voiceover.wav`;
  const plan = resolvePackageLookPlan({
    packageDir: pkg,
    format: "reel",
    longFilm: long,
    reelFilm: film,
    isIdentityReel: identity && !isCut,
  });
  return { film: reelFile, words: path.join(pkg, isCut ? "reel/voiceover_words.json" : "voiceover_words.json"), plan };
}

// Refuses an over-budget reel with measured overage and the shots a writer should shorten.
export function assertReelCap(film: Film, stage: "reel" | "render" = "reel", config: DeliveryConfig = DELIVERY_CONFIG): void {
  const delivery = deliveryTimeline(film, "reel", { config });
  const storySec = delivery.storyFrames / film.fps;
  const totalSec = delivery.totalFrames / film.fps;
  if (totalSec <= config.reel.maxSec) return;
  const longest = [...film.shots].sort((a, b) => b.dur - a.dur).slice(0, 3).map((s) => `${s.id} (${s.dur.toFixed(1)} s)`).join(", ");
  throw new ProductionError(stage, `reel runs ${totalSec.toFixed(3)} s (story ${storySec.toFixed(3)} s + end card ${(totalSec - storySec).toFixed(3)} s), ${(totalSec - config.reel.maxSec).toFixed(3)} s over the ${config.reel.maxSec.toFixed(1)} s cap; shorten ${longest}`);
}

// Checks a derived reel is current before any expensive renderer starts. Short films reuse the long, except when their score or their cuts on the beat depend on the length of the end card.
export function reelForRender(slug: string): Film {
  if (cinemaInputs(slug, "reel").independent) throw new ProductionError("render", "Independent Cinema reel requires aideos film --final-export");
  const pkg = resolvePackageDir(slug);
  const long = parseFilm(JSON.parse(fs.readFileSync(path.join(pkg, "film.json"), "utf8")));
  if (deliveryTimeline(long, "reel").totalFrames / long.fps <= DELIVERY_CONFIG.reel.maxSec && !long.soundtrack?.defaultScore && !long.beatTiming) return long;
  const statusFile = path.join(pkg, "reel/status.json");
  const status: unknown = fs.existsSync(statusFile) ? JSON.parse(fs.readFileSync(statusFile, "utf8")) : null;
  if (!status || typeof status !== "object" || !("state" in status) || status.state !== "passed" ||
    !("fingerprint" in status) || status.fingerprint !== reelSourceFingerprint(slug)) {
    throw new ProductionError("render", `needs reel cut: run aideos reel build ${slug}; the derived reel is missing, failed or stale`);
  }
  const inputs = formatInputs(slug, "reel");
  const film = parseFilm(JSON.parse(fs.readFileSync(inputs.film, "utf8")));
  assertReelCap(film, "render");
  return film;
}

// Selects an authored reel before any duration-based identity or derived-cut decision.
export function cinemaInputs(slug: string, format: DeliveryFormat) {
  const pkg = resolvePackageDir(slug);
  const independent = format === "reel" && fs.existsSync(path.join(pkg, "reel/cinema/manifest.json"));
  const dir = path.join(pkg, independent ? "reel/cinema" : "cinema");
  // A leftover derived cut must never supply the independent program's audio.
  const local = independent && (fs.existsSync(path.join(dir, "voiceover.wav")) || fs.existsSync(path.join(dir, "words.json")));
  return {
    independent, format, manifestPath: path.join(dir, "manifest.json"),
    narrationWavPath: path.join(local ? dir : pkg, "voiceover.wav"),
    wordsPath: local ? path.join(dir, "words.json") : path.join(pkg, "voiceover_words.json"),
  };
}
