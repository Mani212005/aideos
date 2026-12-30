/**
 * File Description: Persists derived reel films and resolves each delivery's film, words, look-plan provenance and source identity.
 * Inputs and outputs: package slug and derived Film -> reel manifest and checked delivery inputs with plan provenance.
 * Used by: reel build, production rendering, deterministic review and all-check.
 */
import fs from "node:fs";
import path from "node:path";
import { parseFilm, type Film } from "../../src/dl/schema";
import { filmHasTiming } from "../../src/dl/productionControls";
import { resolvePackageDir } from "../videoPackageLoader";
import { DELIVERY_CONFIG, deliveryTimeline, fitsReel, reelIsLongFilm, type DeliveryConfig, type DeliveryFormat } from "../../src/dl/delivery";
import { withoutBeatTiming } from "../beatTiming/record";
import { writeJsonAtomic } from "../fsAtomic";
import { describeClashes, keepEdits, uneditedAfterOwnWork, withoutGenerated, type EditClash } from "../filmEdits";
import { asStored, filmFileRevision, reelFilmFilePath, readStoredFilm, replaceFilmFile } from "../pipeline/filmStore";
import { ProductionError } from "../pipeline/types";
import { parseReelBudget, type ReelBudget } from "./schema";
import {
  reelSourceFingerprintForDir,
  resolvePackageLookPlan,
  type FormatPlanSelection,
} from "./keptLook";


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
  const file = reelFilmFilePath(resolvePackageDir(slug)), rev = filmFileRevision(file);
  return rev === null ? null : { film: parseFilm(JSON.parse(fs.readFileSync(file, "utf8"))), rev };
}

// Reads the long film a Short is scored from: the effects of the Short play the way they do there.
const longFilm = (slug: string) => readStoredFilm(slug)?.film;

// Names the record of the Short as AIDeos made it, without anybody's edits.
const uneditedReelPath = (slug: string) => path.join(resolvePackageDir(slug), "reel/unedited-film.json");

/** Reads the Short as AIDeos would have it without anybody's edits, or null when that was never recorded. */
export function readUneditedReel(slug: string): Film | null {
  try {
    return JSON.parse(fs.readFileSync(uneditedReelPath(slug), "utf8")) as Film;
  } catch {
    // Without a readable record an edit cannot be told from AIDeos's own work; withShortEdits then keeps a copy.
    return null;
  }
}

/** Copy of a Short as it was before the first rebuild that had no record of it. */
const REEL_BEFORE_REBUILD = "reel/before-rebuild.json";

/** The Short was edited, and the newly made one changes the same thing. The film of the Short stays as it is. */
export class ShortClashError extends ProductionError {
  /** Why the Short cannot be exported now and what to do, in one sentence. */
  readonly stop: string;

  // Says that first, then shows both versions and names the files.
  constructor(slug: string, clashes: EditClash[]) {
    const stop = `This Short cannot be exported yet, because ${clashes.map((clash) => clash.part).join(" and ")} was changed both in the Short and in the new cut or design: keep one of the two versions and build the Short again.`;
    super("reel", `${stop}\nBoth versions: ${describeClashes(clashes).join("; ")}.\nTo keep the edit, put it into reel/cut.json or design/design.json. To take the new version, undo the edit in reel/film.json. Then run aideos reel build ${slug}. Until then the film of the Short stays as it is.`);
    this.name = "ShortClashError";
    this.stop = stop;
  }
}

/** A newly made Short with the edits of the one on disk in it. */
export interface RemadeReel {
  film: Film;
  /** Revision of the Short the edits were read from; null when there was none. */
  rev: string | null;
  /** What to tell whoever builds it, in plain words. */
  notes: string[];
}

/** Puts what was changed in the Short alone into a Short AIDeos made anew, before its music is chosen. Refused when both changed the same thing. */
export function withShortEdits(slug: string, made: Film): RemadeReel {
  const stored = readStoredReel(slug);
  if (!stored) return { film: made, rev: null, notes: [] };
  const now = withoutGenerated(withoutBeatTiming(stored.film)), next = asStored(made, longFilm(slug)), recorded = readUneditedReel(slug);
  if (!recorded) {
    const replaced = keepEdits(next, now, next).kept;
    if (replaced.length === 0) return { film: made, rev: stored.rev, notes: [] };
    fs.copyFileSync(reelFilmFilePath(resolvePackageDir(slug)), path.join(resolvePackageDir(slug), REEL_BEFORE_REBUILD));
    return { film: made, rev: stored.rev, notes: [`this Short was last built before AIDeos kept a record of edits, so it cannot tell whether these were its own work or an edit: ${replaced.join(", ")}. The new Short replaced them. The Short as it was is in videos/${slug}/${REEL_BEFORE_REBUILD}`] };
  }
  const { film, kept, clashes } = keepEdits(withoutGenerated(recorded), now, next);
  if (clashes.length > 0) throw new ShortClashError(slug, clashes);
  return { film, rev: stored.rev, notes: kept.length > 0 ? [`kept what was edited in the Short: ${kept.join(", ")}`] : [] };
}

/** How a Short is written: which Short the write is based on (the one on disk now when left out), and the Short without edits when it was made anew. */
export interface WriteReelOptions { baseRev?: string | null; unedited?: Film }

// Writes only the derived reel manifest and its record of the Short without edits, without mutating the long owner record. With `baseRev`, a Short that has changed since is not overwritten.
export function writeReelFilm(slug: string, film: Film, { baseRev, unedited }: WriteReelOptions = {}): Film {
  const validated = asStored(film, longFilm(slug));
  if (validated.id !== slug) throw new Error(`reel film id must be ${slug}`);
  const dir = path.join(resolvePackageDir(slug), "reel");
  const file = path.join(dir, "film.json");
  const before = readStoredReel(slug), known = readUneditedReel(slug);
  const record = unedited ? asStored(unedited, validated) : known && before ? uneditedAfterOwnWork(known, before.film, validated) : null;
  replaceFilmFile(file, JSON.stringify(validated, null, 2) + "\n", baseRev === undefined ? before?.rev ?? null : baseRev, {
    name: `the Short of ${slug}`,
    afterWrite: () => {
      if (record) writeJsonAtomic(uneditedReelPath(slug), record);
    },
  });
  return validated;
}

// Reads the derived reel film of a package, or null when it has none.
export function readReelFilm(slug: string): Film | null {
  return readStoredReel(slug)?.film ?? null;
}

/** True when a package has its own derived Short manifest backed by an actual reel/voiceover.wav file on disk. */
export function hasOwnShortFilm(pkg: string, slug: string): boolean {
  const reelFile = reelFilmFilePath(pkg);
  if (!fs.existsSync(reelFile) || !fs.existsSync(path.join(pkg, "reel", "voiceover.wav"))) return false;
  try {
    const reel = parseFilm(JSON.parse(fs.readFileSync(reelFile, "utf8")));
    return reel.voiceover?.src === `videos/${slug}/reel/voiceover.wav`;
  } catch {
    return false;
  }
}

// Names each format's authoritative inputs and resolved look-plan provenance, using the long words and long plan for an identity reel.
export function formatInputs(slug: string, format: DeliveryFormat): { film: string; words: string; plan: FormatPlanSelection } {
  const pkg = resolvePackageDir(slug);
  if (cinemaInputs(slug, format).independent) throw new Error("Independent Cinema reel requires Cinema inputs");
  const reelFile = reelFilmFilePath(pkg);
  const longFile = path.join(pkg, "film.json");
  const long = fs.existsSync(longFile) ? parseFilm(JSON.parse(fs.readFileSync(longFile, "utf8"))) : null;
  if (format === "long") {
    return {
      film: longFile,
      words: path.join(pkg, "voiceover_words.json"),
      plan: resolvePackageLookPlan({ packageDir: pkg, format: "long", longFilm: long }),
    };
  }
  const ownShort = hasOwnShortFilm(pkg, slug);
  const identity = Boolean(long && filmHasTiming(long) && !ownShort && fitsReel(long));
  if (long && filmHasTiming(long) && !ownShort && reelIsLongFilm(long)) {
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
  const ownShort = hasOwnShortFilm(pkg, slug);
  if (filmHasTiming(long) && !ownShort && reelIsLongFilm(long)) return long;
  const statusFile = path.join(pkg, "reel/status.json");
  const status: unknown = fs.existsSync(statusFile) ? JSON.parse(fs.readFileSync(statusFile, "utf8")) : null;
  if (status && typeof status === "object" && "stop" in status && typeof status.stop === "string") throw new ProductionError("render", status.stop);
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
