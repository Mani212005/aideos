/**
 * File Description: The two records written from the rights of the user assets a film uses. The rights manifest (`<output>.rights-manifest.json`, beside each rendered video) lists every asset the film used: its id, file hashes, rights class, who cleared it and when, the source record and credit, and each place and in/out it was used. `evidence/hook-rights.json` is derived from the same truth, so review criterion 15 reads the asset rights instead of a hand-written file: an own or green asset is `green`, a blocked one is `red`, an unknown one has no entry (rights unclear). Entries that did not come from assets are kept as written.
 * Inputs and outputs: the gate's assessment of a film -> a manifest object and file, and an updated evidence/hook-rights.json in the film's package.
 * Used by: backend/renderJob.ts (a manifest beside each output and a refreshed hook-rights.json), backend/assets/cli.ts (hook-rights.json after a rights change), the rights tests.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolvePackageDir } from "../videoPackageLoader";
import type { PictureRight } from "../review/source";
import { assessFilmRights, type AssessedAsset, type AssetUse, type RightsAssessment } from "./rightsGate";

/** The schema tag of a rights manifest. */
export const RIGHTS_MANIFEST_SCHEMA = "aideos.rights-manifest/1";

/** The marker on a hook-rights entry that this file wrote from asset rights (so a later refresh can replace or drop it). */
const DERIVED_MARKER = "asset-rights-log";

/** One use of an asset in the manifest. */
export interface ManifestUse {
  where: string;
  shot: string | null;
  src: string | null;
  in: number | null;
  out: number | null;
}

/** One asset in the manifest. */
export interface ManifestAsset {
  id: string;
  film: string;
  originalName: string;
  kind: "video" | "image";
  /** The sha256 of the original and of the master that rendered. */
  sha256: string;
  masterSha256: string;
  rights: string;
  /** Who cleared it, when, why, and the source record of a green item; null when nothing was declared. */
  declaredBy: string | null;
  declaredAt: string | null;
  reason: string | null;
  source: unknown;
  /** The credit line of a green item, or null. */
  credit: string | null;
  uses: ManifestUse[];
}

/** The rights manifest of one render. */
export interface RightsManifest {
  schema: typeof RIGHTS_MANIFEST_SCHEMA;
  filmId: string;
  assets: ManifestAsset[];
}

/** Maps an use to its manifest line. */
function manifestUse(use: AssetUse): ManifestUse {
  return { where: use.where, shot: use.shotId, src: use.src, in: use.in, out: use.out };
}

/** Maps one assessed asset to its manifest line (the record is present for every asset that passed the gate). */
function manifestAsset(asset: AssessedAsset): ManifestAsset {
  const record = asset.record;
  return {
    id: asset.assetId,
    film: asset.slug,
    originalName: record?.originalName ?? "",
    kind: record?.kind ?? "video",
    sha256: record?.sha256 ?? "",
    masterSha256: record?.master.sha256 ?? "",
    rights: asset.state,
    declaredBy: asset.entry?.by ?? null,
    declaredAt: asset.entry?.at ?? null,
    reason: asset.entry?.reason ?? null,
    source: asset.entry?.source ?? null,
    credit: asset.entry?.source?.credit ?? null,
    uses: asset.uses.map(manifestUse),
  };
}

/** Builds the manifest of a cleared assessment, or null when the film uses no user asset (then no manifest is written). */
export function buildRightsManifest(filmId: string, assessment: RightsAssessment): RightsManifest | null {
  if (assessment.assets.length === 0) return null;
  return {
    schema: RIGHTS_MANIFEST_SCHEMA,
    filmId,
    assets: [...assessment.assets].sort((a, b) => a.slug.localeCompare(b.slug) || a.assetId.localeCompare(b.assetId)).map(manifestAsset),
  };
}

/** The manifest file that sits beside a rendered output. */
export function rightsManifestPath(outPath: string): string {
  return `${outPath}.rights-manifest.json`;
}

/** Writes the manifest as JSON next to a file path of the caller's choosing. */
export function writeRightsManifest(file: string, manifest: RightsManifest): void {
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
}

/** The hook-rights entry for an asset's state, or null when the state has none (unknown reads as "rights unclear"). */
function hookEntry(asset: AssessedAsset): { rights: PictureRight; note: string } | null {
  const entry = asset.entry;
  if (asset.state === "blocked") return { rights: "red", note: `blocked: ${entry?.reason ?? "declared not usable"}` };
  if (asset.refusal) return null;
  if (asset.state === "own") return { rights: "green", note: `own: ${entry?.reason ?? "declared own"} (declared by ${entry?.by} on ${entry?.at.slice(0, 10)})` };
  if (asset.state === "green" && entry?.source) return { rights: "green", note: `${entry.source.basis}: ${entry.source.credit}${entry.source.license ? `, ${entry.source.license}` : ""} (${entry.source.url})` };
  return null;
}

/** What refreshing hook-rights.json did. */
export interface HookRightsResult {
  /** True when the file was written (its content changed). */
  written: boolean;
  /** Why the file was left alone, when it was. */
  problem: string | null;
}

/**
 * Derives `evidence/hook-rights.json` from the rights of the assets the film uses. Each path the film uses an asset by becomes an
 * entry keyed by that path, marked as derived; earlier derived entries are replaced, entries that are not marked (written by hand
 * for exhibits and plates) stay as they are. An existing file that is not valid JSON is left alone and reported.
 */
export function deriveHookRights(film: unknown, assessment: RightsAssessment = assessFilmRights(film)): HookRightsResult {
  const filmId = (film as { id?: unknown })?.id;
  if (typeof filmId !== "string") return { written: false, problem: null };
  let pkg: string;
  try {
    pkg = resolvePackageDir(filmId);
  } catch {
    return { written: false, problem: null };
  }
  const file = path.join(pkg, "evidence", "hook-rights.json");
  type Entry = Record<string, unknown>;
  let existing: { pictures?: Record<string, Entry>; [key: string]: unknown } = {};
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
      existing = parsed;
    } catch (error) {
      return { written: false, problem: `evidence/hook-rights.json is not valid JSON (${error instanceof Error ? error.message : String(error)}); it was left as it is` };
    }
  }
  const kept: Record<string, Entry> = {};
  let dropped = 0;
  for (const [src, entry] of Object.entries(existing.pictures ?? {})) {
    if (entry && typeof entry === "object" && (entry as Entry).derivedFrom === DERIVED_MARKER) {
      dropped += 1;
      continue;
    }
    kept[src] = entry;
  }
  const derived: Record<string, Entry> = {};
  for (const asset of assessment.assets) {
    const entry = hookEntry(asset);
    if (!entry) continue;
    for (const use of asset.uses) if (use.src) derived[use.src] = { ...entry, derivedFrom: DERIVED_MARKER };
  }
  if (Object.keys(derived).length === 0 && dropped === 0) return { written: false, problem: null };
  const next = { ...existing, pictures: { ...kept, ...derived } };
  const nextText = `${JSON.stringify(next, null, 2)}\n`;
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === nextText) return { written: false, problem: null };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(temp, nextText);
  fs.renameSync(temp, file);
  return { written: true, problem: null };
}
