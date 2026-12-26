/**
 * File Description: The rights manifest (`<output>.rights-manifest.json`, beside each rendered video). It lists every asset the film used: its id, file hashes, rights class, who declared it and when (if anyone did), the source record and credit, and each place and in/out it was used.
 * Inputs and outputs: the gate's assessment of a film -> a manifest object and file.
 * Used by: backend/renderJob.ts (a manifest beside each output), the rights tests.
 */

import fs from "node:fs";
import { type AssessedAsset, type AssetUse, type RightsAssessment } from "./rightsGate";

/** The schema tag of a rights manifest. */
export const RIGHTS_MANIFEST_SCHEMA = "aideos.rights-manifest/1";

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
  /** Who declared it, when, why, and the source record of a green item; null when nothing was declared. */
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

/** Builds the manifest of a film that may render, or null when the film uses no user asset (then no manifest is written). */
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
