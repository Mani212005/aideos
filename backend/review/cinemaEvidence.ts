/**
 * File Description: Loads and verifies cinema-evidence.json sidecar files against the reviewed MP4's SHA-256 digest.
 * Inputs and outputs: MP4 path and optional sidecar path -> verified declared edits, per-phrase caption rectangles, and rejection status for stale or invalid sidecars.
 * Used by: backend/review/review.ts, backend/review/renderFacts.ts, backend/review/criteria.ts.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { CaptionRect } from "../../src/dl/fullScreenHeroLayout";
import { filmDirectionSchema } from "../../src/dl/productionControls";

/** One declared transition inside a cinema-evidence sidecar. */
export const cinemaEvidenceEditSchema = z.object({
  timeSec: z.number().min(0),
  kind: z.enum(["cut", "dissolve", "camera-cut", "wipe", "match-cut"]).default("cut").optional(),
  shotId: z.string().min(1).optional(),
  note: z.string().max(200).optional(),
});

/** One scheduled caption phrase with its resolved pixel rectangle in the rendered output frame. */
export const cinemaEvidenceCaptionSchema = z.object({
  startSec: z.number().min(0),
  endSec: z.number().min(0),
  text: z.string().min(1),
  rect: z.object({
    x: z.number().finite(),
    y: z.number().finite(),
    w: z.number().positive().finite(),
    h: z.number().positive().finite(),
  }),
}).superRefine((entry, ctx) => {
  if (entry.endSec <= entry.startSec) {
    ctx.addIssue({ code: "custom", path: ["endSec"], message: "caption endSec must be greater than startSec" });
  }
});

/** Validated schema for cinema-evidence.json sidecar files bound to a rendered MP4 by SHA-256. */
export const cinemaEvidenceSchema = z.object({
  schema: z.literal("aideos.cinema-evidence/1"),
  mp4Sha256: z.string().regex(/^[0-9a-f]{64}$/i, "mp4Sha256 must be a 64-character hex SHA-256 digest"),
  direction: filmDirectionSchema.optional(),
  format: z.enum(["long", "reel"]).optional(),
  edits: z.array(cinemaEvidenceEditSchema).default([]),
  captions: z.array(cinemaEvidenceCaptionSchema).optional(),
  /** Contacts, camera moves and sound cues at their rendered times; the export gate reads them as visual events and declared effects. */
  cues: z.array(z.object({
    category: z.string().min(1),
    kind: z.string().min(1).optional(),
    timeSec: z.number().min(0),
  })).optional(),
  groundShifts: z.array(z.object({
    timeSec: z.number().min(0),
    ground: z.string().max(80).optional(),
  })).optional(),
});

export type CinemaEvidenceEdit = z.infer<typeof cinemaEvidenceEditSchema>;
export type CinemaEvidenceCaption = z.infer<typeof cinemaEvidenceCaptionSchema>;
export type CinemaEvidence = z.infer<typeof cinemaEvidenceSchema>;

/** Verification outcome when loading a cinema-evidence sidecar for a reviewed MP4. */
export type CinemaEvidenceLoadResult =
  | { status: "absent"; path: null; evidence: null }
  | { status: "verified"; path: string; evidence: CinemaEvidence; actualSha256: string; declaredSha256: string }
  | { status: "stale"; path: string; evidence: null; actualSha256: string; declaredSha256: string; reason: string }
  | { status: "invalid"; path: string; evidence: null; reason: string };

// Streams a file through SHA-256 without loading large rendered MP4s into memory at once.
export function computeFileSha256Async(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

// Finds an explicit or colocated cinema-evidence sidecar path beside a rendered MP4.
export function discoverCinemaEvidencePath(mp4Path: string, explicitPath?: string | null): string | null {
  if (explicitPath) return path.resolve(explicitPath);
  const resolved = path.resolve(mp4Path);
  const stem = resolved.replace(/\.[^.]+$/, "");
  const byStem = `${stem}.cinema-evidence.json`;
  if (fs.existsSync(byStem)) return byStem;
  const inDir = path.join(path.dirname(resolved), "cinema-evidence.json");
  if (fs.existsSync(inDir)) return inDir;
  return null;
}

// Loads a cinema-evidence.json sidecar and rejects it when schema validation fails or its MP4 SHA-256 mismatches.
export async function loadCinemaEvidence(
  mp4Path: string,
  explicitPath?: string | null,
): Promise<CinemaEvidenceLoadResult> {
  const candidate = discoverCinemaEvidencePath(mp4Path, explicitPath);
  if (!candidate) return { status: "absent", path: null, evidence: null };
  if (!fs.existsSync(candidate)) {
    return { status: "invalid", path: candidate, evidence: null, reason: `cinema-evidence sidecar not found at ${candidate}` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(candidate, "utf8"));
  } catch (err) {
    return {
      status: "invalid",
      path: candidate,
      evidence: null,
      reason: `could not parse cinema-evidence sidecar: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const parsed = cinemaEvidenceSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      status: "invalid",
      path: candidate,
      evidence: null,
      reason: `cinema-evidence sidecar schema error (${issue?.path.join(".") || "root"}): ${issue?.message ?? "invalid"}`,
    };
  }
  const actualSha256 = (await computeFileSha256Async(mp4Path)).toLowerCase();
  const declaredSha256 = parsed.data.mp4Sha256.toLowerCase();
  if (actualSha256 !== declaredSha256) {
    return {
      status: "stale",
      path: candidate,
      evidence: null,
      actualSha256,
      declaredSha256,
      reason: `cinema-evidence sidecar is stale: mp4Sha256 ${declaredSha256.slice(0, 12)} does not match reviewed MP4 ${actualSha256.slice(0, 12)}`,
    };
  }
  return {
    status: "verified",
    path: candidate,
    evidence: parsed.data,
    actualSha256,
    declaredSha256,
  };
}

// Builds sample-time caption rectangle and scheduled-text lookups from verified cinema-evidence caption cues.
export function captionLookupFromEvidence(evidence: CinemaEvidence): {
  rectAt: ((t: number) => CaptionRect | undefined) | undefined;
  textAt: ((t: number) => string | undefined) | undefined;
} {
  const cues = evidence.captions;
  if (!cues || cues.length === 0) return { rectAt: undefined, textAt: undefined };
  const findCue = (t: number) => cues.find((c) => t >= c.startSec - 0.01 && t < c.endSec + 0.01);
  return {
    rectAt: (t: number) => findCue(t)?.rect,
    textAt: (t: number) => findCue(t)?.text,
  };
}
