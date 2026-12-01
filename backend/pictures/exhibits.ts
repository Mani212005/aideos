/**
 * File Description: Stores and resolves supplied PNG exhibits and their source records inside a film package.
 * Inputs and outputs: original PNG bytes and attribution -> an immutable package entry and pinned raster source.
 * Used by: the picture CLI, design build and picture provenance checks.
 */

import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { exhibitIdSchema, rasterSourceSchema } from "../../src/dl/scene/schema";
import type { RasterSource } from "../../src/dl/scene/types";
import { decodePng, rasterFileProblems, readPngHeader, sha256Hex } from "./png";

export const exhibitRights = ["own", "public-release-chart", "open-license", "owner-approved-amber"] as const;

const sourceSchema = z.strictObject({
  url: z.url({ protocol: /^https?$/ }),
  owner: z.string().trim().min(1).max(64).refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value), "use a single-line publisher name"),
  capturedOn: z.iso.date(),
  rights: z.enum(exhibitRights),
  approval: z.string().trim().min(1).max(500).optional(),
}).refine(({ rights, approval }) => rights !== "owner-approved-amber" || approval !== undefined, {
  path: ["approval"],
  message: "record the owner's approval for this specific asset",
});

const recordSchema = z.strictObject({
  schema: z.literal("aideos.exhibit/1"),
  source: sourceSchema,
  sha256: rasterSourceSchema.shape.sha256,
  width: rasterSourceSchema.shape.width,
  height: rasterSourceSchema.shape.height,
});

export type ExhibitSource = z.input<typeof sourceSchema>;
type ExhibitRecord = z.infer<typeof recordSchema>;

/** Names the record and original relative to their film package. */
export function exhibitFiles(id: string): { png: string; record: string } {
  const folder = `evidence/${exhibitIdSchema.parse(id)}`;
  return { png: `${folder}/image.png`, record: `${folder}/source.json` };
}

/** Reads the complete source record or fails with its path and the validation error. */
function readRecord(file: string): ExhibitRecord {
  try {
    return recordSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (error) {
    throw new Error(`Invalid exhibit source record ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Publishes both files together and accepts an identical retry without replacing the original. */
export function storeExhibit(pkg: string, id: string, png: Uint8Array, source: ExhibitSource): ExhibitRecord {
  const files = exhibitFiles(id);
  const { width, height } = readPngHeader(png);
  const record = recordSchema.parse({ schema: "aideos.exhibit/1", source, sha256: sha256Hex(png), width, height });
  decodePng(png);
  const target = path.join(pkg, path.dirname(files.png));
  const evidenceDir = path.dirname(target);
  fs.mkdirSync(evidenceDir, { recursive: true });
  const staging = fs.mkdtempSync(path.join(evidenceDir, ".exhibit-"));
  try {
    fs.writeFileSync(path.join(staging, path.basename(files.png)), png);
    fs.writeFileSync(path.join(staging, path.basename(files.record)), JSON.stringify(record, null, 2) + "\n");
    try {
      fs.renameSync(staging, target);
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      const stored = readRecord(path.join(pkg, files.record));
      if (JSON.stringify(stored) !== JSON.stringify(record) || sha256Hex(fs.readFileSync(path.join(pkg, files.png))) !== record.sha256) {
        throw new Error(`Exhibit "${id}" already has different bytes or source details. Use a new exhibit id.`);
      }
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  return record;
}

/** Verifies that a design pin, its provenance and the original all agree before using an exhibit. */
export function resolveExhibit(pkg: string, slug: string, id: string, pin: string): { record: ExhibitRecord; raster: RasterSource } {
  const files = exhibitFiles(id);
  const record = readRecord(path.join(pkg, files.record));
  if (record.sha256 !== pin) {
    throw new Error(`Exhibit "${id}" has source record sha256 ${record.sha256}, but the design pins ${pin}.`);
  }
  const raster: RasterSource = {
    src: `videos/${slug}/${files.png}`,
    width: record.width,
    height: record.height,
    sha256: pin,
  };
  const problems = rasterFileProblems(id, raster, () => path.join(pkg, files.png));
  if (problems.length) throw new Error(problems.join("\n"));
  return { record, raster };
}
