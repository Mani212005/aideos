/**
 * File Description: The rights gate for user assets. It finds every user asset a film uses (a string that names `assets/<assetId>/...` in the film data, or an id of an asset the film's package holds), looks up each one's rights in the verified rights log, and refuses the film when any asset is not `own` or `green`: unknown, blocked, retired, missing, changed since it was declared, or covered by a damaged log; it also refuses an asset whose previews show faces until the owner's consent note for that exact file is recorded. The refusal names the asset, the shots that use it and the exact reason. A film that uses no user asset is not touched: no package folder is read.
 * Inputs and outputs: a film (parsed or raw JSON) -> the assets it uses, each with its rights, and the refusals (empty when the film may render).
 * Used by: backend/designCheck/designCheck.ts (the `rights` rule), backend/renderJob.ts (before any renderer starts), backend/assets/rightsOutputs.ts, the rights tests.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isSafeId } from "../studioRequest";
import { resolvePackageDir } from "../videoPackageLoader";
import { assetFiles, type AssetRecord } from "./schema";
import { headEntry, readRightsLog, rendersRights, type RightsClass, type RightsEntry, type RightsLog } from "./rights";
import { readAsset } from "./store";

/** One place in a film that names a user asset. */
export interface AssetUse {
  assetId: string;
  /** The film package that holds the asset (the film's own, or another film's when the path says so). */
  slug: string;
  /** The string as the film wrote it, or null when the film names the bare asset id. */
  src: string | null;
  /** Where in the film data, as a path such as `shots[2].analogyInset.src`. */
  where: string;
  /** The id of the shot the use sits in, or null when it is not inside a shot. */
  shotId: string | null;
  /** The in and out seconds the use carries (`in`/`out`, or a clip's `start`/`end`), or null. */
  in: number | null;
  out: number | null;
}

/** Why a film may not use an asset. */
export type RightsRefusalKind = "unknown" | "blocked" | "retired" | "missing" | "changed" | "log-damaged" | "faces-consent";

/** One asset a film uses, with what the rights log says about it. */
export interface AssessedAsset {
  assetId: string;
  slug: string;
  /** Null when the package has no such asset. */
  record: AssetRecord | null;
  /** The rights state the log gives it (`unknown` when nothing was declared). */
  state: RightsClass;
  /** The log line that gave it that state, or null. */
  entry: RightsEntry | null;
  uses: AssetUse[];
  /** The reason it may not render, or null when it may. */
  refusal: { kind: RightsRefusalKind; message: string } | null;
}

/** What the gate found in one film. */
export interface RightsAssessment {
  assets: AssessedAsset[];
  /** One line per refused asset, naming the asset, its shots and the reason. Empty when the film may render. */
  refusals: string[];
}

/** An asset path inside a film string: `assets/a-<12 hex>/`, optionally led by `videos/<slug>/`. */
const ASSET_PATH = /(?:(?:^|\/)videos\/([a-z0-9][a-z0-9-]*))?(?:^|\/)assets\/(a-[0-9a-f]{12})\//;

/** A string that is exactly an asset id. */
const BARE_ID = /^a-[0-9a-f]{12}$/;

/** True when the package holds an asset folder with this id (the cheap test for a bare id string). */
function packageHasAsset(slug: string, id: string): boolean {
  try {
    return fs.existsSync(path.join(resolvePackageDir(slug), assetFiles(id, "mp4", "video").record));
  } catch {
    return false;
  }
}

/** Reads the in and out seconds a film object next to a path carries. */
function span(holder: Record<string, unknown>): { in: number | null; out: number | null } {
  const pick = (...keys: string[]): number | null => {
    for (const key of keys) {
      const value = holder[key];
      if (typeof value === "number" && Number.isFinite(value)) return value;
    }
    return null;
  };
  return { in: pick("in", "start"), out: pick("out", "end") };
}

/** Walks film data and lists every place that names a user asset. Pure: it reads only the film (and, for a bare id, whether the package holds that asset). */
export function findAssetUses(film: unknown, filmSlug: string): AssetUse[] {
  const uses: AssetUse[] = [];
  const walk = (value: unknown, where: string, shotId: string | null, holder: Record<string, unknown> | null): void => {
    if (typeof value === "string") {
      const match = ASSET_PATH.exec(value);
      if (match) {
        const slug = match[1] ?? filmSlug;
        uses.push({ assetId: match[2], slug, src: value, where, shotId, ...span(holder ?? {}) });
      } else if (BARE_ID.test(value) && packageHasAsset(filmSlug, value)) {
        uses.push({ assetId: value, slug: filmSlug, src: null, where, shotId, ...span(holder ?? {}) });
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        const child = `${where}[${index}]`;
        const inShot = shotId === null && where === "shots" && item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string";
        walk(item, child, inShot ? (item as { id: string }).id : shotId, null);
      });
      return;
    }
    if (value && typeof value === "object") {
      const object = value as Record<string, unknown>;
      for (const [key, child] of Object.entries(object)) walk(child, where === "" ? key : `${where}.${key}`, shotId, object);
    }
  };
  walk(film, "", null, null);
  return uses;
}

/** The sha256 of a file, cached by path, size and modified time so a design check run again does not re-read a large master. */
const HASH_CACHE = new Map<string, string>();

/** Hashes a file (cached while it is unchanged). */
function cachedFileHash(file: string): string {
  const stats = fs.statSync(file);
  const key = `${file}\0${stats.size}\0${stats.mtimeMs}`;
  const known = HASH_CACHE.get(key);
  if (known) return known;
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.allocUnsafe(4 * 1024 * 1024);
    for (let read = fs.readSync(fd, buffer, 0, buffer.length, null); read > 0; read = fs.readSync(fd, buffer, 0, buffer.length, null)) hash.update(buffer.subarray(0, read));
  } finally {
    fs.closeSync(fd);
  }
  const digest = hash.digest("hex");
  HASH_CACHE.set(key, digest);
  return digest;
}

/** The places a refusal names, for example `shot s3 (shots[2].analogyInset.src), film videoClips[0].src`. */
function placesOf(uses: readonly AssetUse[]): string {
  const places = uses.map((use) => (use.shotId ? `shot ${use.shotId} (${use.where})` : use.where));
  return [...new Set(places)].join("; ");
}

/** Decides whether one asset may render, from its record and the verified log. */
function assessAsset(slug: string, assetId: string, uses: AssetUse[], logs: Map<string, RightsLog>): AssessedAsset {
  const places = placesOf(uses);
  const refuse = (kind: RightsRefusalKind, message: string, base: Partial<AssessedAsset> = {}): AssessedAsset => ({
    assetId, slug, record: null, state: "unknown", entry: null, uses, ...base, refusal: { kind, message },
  });
  let pkg: string;
  try {
    pkg = resolvePackageDir(slug);
  } catch {
    return refuse("missing", `Asset ${assetId} is used in ${places} but "${slug}" is not a film package, so it has no rights record. Take the asset out of the film.`);
  }
  let record: AssetRecord | null;
  try {
    record = readAsset(pkg, assetId);
  } catch (error) {
    return refuse("missing", `Asset ${assetId} is used in ${places} but its record cannot be read (${error instanceof Error ? error.message : String(error)}). Take the asset out of the film or restore its asset.json.`);
  }
  if (!record) return refuse("missing", `Asset ${assetId} is used in ${places} but film "${slug}" holds no such asset, so it has no rights record. Add the file with aideos assets add ${slug} <file> or take it out of the film.`);
  const name = `${assetId} ("${record.originalName}")`;
  if (!logs.has(slug)) logs.set(slug, readRightsLog(pkg));
  const log = logs.get(slug) as RightsLog;
  const base = { record };
  if (log.problem) return refuse("log-damaged", `Asset ${name} is used in ${places} but the rights log of film "${slug}" is damaged (${log.problem}), so no asset of this film can be cleared. Restore assets/rights-log.jsonl from a copy.`, base);
  const entry = headEntry(log.entries, assetId);
  const state: RightsClass = entry?.class ?? "unknown";
  const withRights = { ...base, state, entry };
  // The log decides. A copy in asset.json that claims more than the log gives is named, so it is not mistaken for a clearance.
  const claim = record.rights.class !== state && rendersRights(record.rights.class) ? ` (asset.json says ${record.rights.class}, but only the rights log counts)` : "";
  if (record.retired) return refuse("retired", `Asset ${name} is used in ${places} but it is retired (taken out of use). Take it out of the film.`, withRights);
  if (!entry || state === "unknown") {
    return refuse("unknown", `Asset ${name} is used in ${places} but its rights are unknown${claim}: nothing declares it as your own material or as green-listed licensed material, and only those render. Declare it with: aideos assets rights ${slug} ${assetId} --rights own (or --rights green with --basis, --license, --credit and --url), or take it out of the film.`, withRights);
  }
  if (state === "blocked") {
    return refuse("blocked", `Asset ${name} is used in ${places} but its rights are blocked${claim} (${entry.reason}; set by ${entry.by} on ${entry.at.slice(0, 10)}). Blocked material never renders. Take it out of the film.`, withRights);
  }
  if (entry.sha256 !== record.sha256) {
    return refuse("changed", `Asset ${name} is used in ${places} but its rights were declared for a different file (sha256 ${entry.sha256.slice(0, 12)}, the asset is ${record.sha256.slice(0, 12)}). Declare the rights again with aideos assets rights ${slug} ${assetId}.`, withRights);
  }
  const files = assetFiles(assetId, record.extension, record.kind);
  const master = path.join(pkg, files.master);
  let masterSha: string | null = null;
  try {
    masterSha = fs.existsSync(master) ? cachedFileHash(master) : null;
  } catch {
    masterSha = null;
  }
  if (masterSha !== record.master.sha256) {
    return refuse("changed", `Asset ${name} is used in ${places} but its working copy ${files.master} ${masterSha === null ? "is missing" : "differs from the sha256 in its record"}, so the file that would render is not the file that was cleared. Add the original again or take it out of the film.`, withRights);
  }
  if (record.vision && record.vision.assetSha256 === record.sha256 && record.vision.faces > 0 && !(record.facesConsent && record.facesConsent.sha256 === record.sha256)) {
    const faces = record.vision.faces;
    return refuse("faces-consent", `Asset ${name} is used in ${places} but its previews show ${faces} ${faces === 1 ? "face" : "faces"}, and no consent note is recorded. Write one (that the people shown agreed to be in this film, or that the face is your own) with: aideos assets consent ${slug} ${assetId} --note "<note>", or in the Studio under Your clips, or take it out of the film.`, withRights);
  }
  return { assetId, slug, record, state, entry, uses, refusal: null };
}

/** The slug of a film (its `id`), or null when the data has none. */
function filmSlugOf(film: unknown): string | null {
  const id = (film as { id?: unknown } | null)?.id;
  return typeof id === "string" && isSafeId(id) ? id : null;
}

/**
 * Assesses the rights of every user asset a film uses. A film that names no asset returns at once with nothing read from disk
 * (a bare asset id is looked up in the film's package only when the film's own data holds a string shaped like one).
 */
export function assessFilmRights(film: unknown): RightsAssessment {
  const slug = filmSlugOf(film);
  const uses = slug ? findAssetUses(film, slug) : [];
  if (uses.length === 0) return { assets: [], refusals: [] };
  const grouped = new Map<string, AssetUse[]>();
  for (const use of uses) grouped.set(`${use.slug}\0${use.assetId}`, [...(grouped.get(`${use.slug}\0${use.assetId}`) ?? []), use]);
  const logs = new Map<string, RightsLog>();
  const assets = [...grouped.values()].map((group) => assessAsset(group[0].slug, group[0].assetId, group, logs));
  return { assets, refusals: assets.flatMap((asset) => (asset.refusal ? [asset.refusal.message] : [])) };
}

/** Throws one error that lists every refusal, for the render path. Returns the assessment when the film may render. */
export function assertFilmRights(film: unknown): RightsAssessment {
  const assessment = assessFilmRights(film);
  if (assessment.refusals.length > 0) {
    const many = assessment.refusals.length;
    throw new Error(`Cannot render video: ${many} user asset${many === 1 ? " is" : "s are"} not cleared for use (only own and green-listed material renders).\n${assessment.refusals.map((line) => `- ${line}`).join("\n")}`);
  }
  return assessment;
}
