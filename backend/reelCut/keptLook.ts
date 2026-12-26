/**
 * File Description: Narrows a look plan to the shots a cut reel keeps and resolves output-specific look plan provenance without inferring expected shots from rendered output.
 * Inputs and outputs: look plan, dropped shot ids, or package directory and format -> kept LookPlan and validated FormatPlanSelection provenance.
 * Used by: backend/reelCut/build.ts, backend/reelCut/store.ts, backend/review/source.ts.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DELIVERY_CONFIG, deliveryTimeline, type DeliveryFormat } from "../../src/dl/delivery";
import { parseFilm, type Film } from "../../src/dl/schema";
import { endCardHandleForDir } from "../channels/handle";
import { cueShot } from "../designSpec/cues";
import { safeParseLookPlan, type LookPlan } from "../lookPlan/schema";
import { narrationHash } from "./constraints";
import { reelCutSchema } from "./schema";

/** Provenance status of the look plan resolved for one output. */
export type FormatPlanSourceKind = "long" | "kept-from-cut" | "absent" | "missing-cut" | "stale-cut" | "invalid";

/** Resolved look plan and provenance metadata for one reviewed delivery format. */
export interface FormatPlanSelection {
  kind: FormatPlanSourceKind;
  lookPath: string | null;
  lookHash: string | null;
  cutPath: string | null;
  cutHash: string | null;
  plan: LookPlan | null;
  expectedShots: number | null;
  droppedShots?: string[];
  reason?: string;
}

// Computes the SHA-256 hex digest of a file's raw bytes.
function fileSha256(filePath: string): string {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

// Computes the reel source fingerprint for a package directory using the same inputs as reelSourceFingerprint.
export function reelSourceFingerprintForDir(pkgDir: string): string {
  const files = [
    "film.json",
    "narration.json",
    "voiceover_words.json",
    "reel/cut.json",
    "design/base-film.json",
    "design/design.json",
    "design/look.json",
  ];
  const visuals = path.join(pkgDir, "visuals");
  if (fs.existsSync(visuals)) {
    files.push(...fs.readdirSync(visuals).filter((f) => f.endsWith(".svg")).sort().map((f) => `visuals/${f}`));
  }
  // The handle now comes from the channel; hashing it in the config's place keeps every reel built before that current.
  const delivery = { ...DELIVERY_CONFIG, endCard: { ...DELIVERY_CONFIG.endCard, handle: endCardHandleForDir(pkgDir) } };
  const hash = createHash("sha256").update(JSON.stringify(delivery));
  for (const file of files) {
    hash.update(file);
    const absolute = path.join(pkgDir, file);
    hash.update(fs.existsSync(absolute) ? fs.readFileSync(absolute) : "missing");
  }
  return hash.digest("hex");
}

// Drops the planned states, camera poses and shot rows that belong to dropped shots; a cut that drops nothing returns the plan itself.
export function lookPlanForKeptShots(look: LookPlan, dropped: ReadonlySet<string>): LookPlan {
  if (!dropped.size) return look;
  const kept = <T extends { at: string }>(items: T[], shotOf: (at: string) => string | undefined): T[] =>
    items.filter((item) => { const shot = shotOf(item.at); return shot === undefined || !dropped.has(shot); });
  return {
    ...look,
    shots: look.shots.filter((shot) => !dropped.has(shot.id)),
    film: {
      ...look.film,
      cast: look.film.cast.map((item) => ({ ...item, changes: kept(item.changes, (at) => at) })),
      camera: kept(look.film.camera, cueShot),
    },
  } as LookPlan;
}

// Reads and parses a film.json if present; returns null when absent or invalid.
function tryReadFilm(filePath: string): Film | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return parseFilm(JSON.parse(fs.readFileSync(filePath, "utf8")));
  } catch {
    return null;
  }
}

// Resolves the authoritative look plan and provenance for a package output (long, identity reel, or derived cut reel).
export function resolvePackageLookPlan(options: {
  packageDir: string;
  format: DeliveryFormat;
  longFilm?: Film | null;
  reelFilm?: Film | null;
  isIdentityReel?: boolean;
}): FormatPlanSelection {
  const { packageDir, format } = options;
  const lookPath = path.join(packageDir, "design", "look.json");
  if (!fs.existsSync(lookPath)) {
    return { kind: "absent", lookPath: null, lookHash: null, cutPath: null, cutHash: null, plan: null, expectedShots: null };
  }
  const lookHash = fileSha256(lookPath);
  let longLook: LookPlan;
  try {
    const parsed = safeParseLookPlan(JSON.parse(fs.readFileSync(lookPath, "utf8")));
    if (!parsed.success) {
      return {
        kind: "invalid",
        lookPath,
        lookHash,
        cutPath: null,
        cutHash: null,
        plan: null,
        expectedShots: null,
        reason: "design/look.json failed schema validation",
      };
    }
    longLook = parsed.data;
  } catch (err) {
    return {
      kind: "invalid",
      lookPath,
      lookHash,
      cutPath: null,
      cutHash: null,
      plan: null,
      expectedShots: null,
      reason: `could not read design/look.json: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (format === "long") {
    return {
      kind: "long",
      lookPath,
      lookHash,
      cutPath: null,
      cutHash: null,
      plan: longLook,
      expectedShots: longLook.shots.length,
    };
  }

  const longFilm = options.longFilm !== undefined ? options.longFilm : tryReadFilm(path.join(packageDir, "film.json"));
  const cutPath = path.join(packageDir, "reel", "cut.json");
  const hasCutFile = fs.existsSync(cutPath);
  const statusPath = path.join(packageDir, "reel", "status.json");
  let statusObj: { state?: unknown; mode?: unknown; fingerprint?: unknown } | null = null;
  if (fs.existsSync(statusPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(statusPath, "utf8"));
      if (raw && typeof raw === "object") statusObj = raw as { state?: unknown; mode?: unknown; fingerprint?: unknown };
    } catch {
      statusObj = null;
    }
  }

  const fitsCap = Boolean(longFilm && deliveryTimeline(longFilm, "reel").totalFrames / longFilm.fps <= DELIVERY_CONFIG.reel.maxSec);
  const usesCutAudio = Boolean(options.reelFilm?.voiceover?.src?.endsWith("/reel/voiceover.wav"));
  const identityReel = options.isIdentityReel ?? (
    (fitsCap && !usesCutAudio && statusObj?.mode !== "cut" && !hasCutFile) ||
    statusObj?.mode === "identity"
  );

  if (identityReel) {
    return {
      kind: "long",
      lookPath,
      lookHash,
      cutPath: null,
      cutHash: null,
      plan: longLook,
      expectedShots: longLook.shots.length,
    };
  }

  if (!hasCutFile) {
    return {
      kind: "missing-cut",
      lookPath,
      lookHash,
      cutPath: null,
      cutHash: null,
      plan: null,
      expectedShots: null,
      reason: "derived reel is missing reel/cut.json; expected kept shots cannot be inferred from the rendered film",
    };
  }

  const cutHash = fileSha256(cutPath);
  let cutRaw: unknown;
  try {
    cutRaw = JSON.parse(fs.readFileSync(cutPath, "utf8"));
  } catch (err) {
    return {
      kind: "invalid",
      lookPath,
      lookHash,
      cutPath,
      cutHash,
      plan: null,
      expectedShots: null,
      reason: `could not parse reel/cut.json: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const parsedCut = reelCutSchema.safeParse(cutRaw);
  if (!parsedCut.success) {
    return {
      kind: "invalid",
      lookPath,
      lookHash,
      cutPath,
      cutHash,
      plan: null,
      expectedShots: null,
      reason: "reel/cut.json failed schema validation",
    };
  }
  const cut = parsedCut.data;

  if (!longFilm) {
    return {
      kind: "stale-cut",
      lookPath,
      lookHash,
      cutPath,
      cutHash,
      plan: null,
      expectedShots: null,
      reason: "long film.json is missing or unreadable; cannot validate reel/cut.json hashes",
    };
  }

  // Validate reel/cut.json shot coverage, order, and long narration hashes against film.json.
  const longIds = longFilm.shots.map((s) => s.id);
  const longHashById = new Map(longFilm.shots.map((s) => [s.id, narrationHash(s.scriptText ?? "")]));
  const staleReasons: string[] = [];
  const cutIds = cut.shots.map((s) => s.id);
  if (cutIds.length !== longIds.length || cutIds.some((id, idx) => id !== longIds[idx])) {
    staleReasons.push(`shot list differs from film.json (${cutIds.length} in cut vs ${longIds.length} in long)`);
  }
  const badHashes: string[] = [];
  for (const [id, expectedHash] of longHashById.entries()) {
    if (cut.long.shots[id] !== expectedHash) badHashes.push(id);
  }
  const extraHashIds = Object.keys(cut.long.shots).filter((id) => !longHashById.has(id));
  if (badHashes.length) {
    staleReasons.push(`long narration hash mismatch on ${badHashes.slice(0, 4).join(", ")}${badHashes.length > 4 ? ` (+${badHashes.length - 4} more)` : ""}`);
  }
  if (extraHashIds.length) {
    staleReasons.push(`unknown long hash shot(s): ${extraHashIds.slice(0, 4).join(", ")}`);
  }
  if (statusObj && statusObj.state === "failed") {
    staleReasons.push("reel/status.json records a failed reel build");
  } else if (statusObj && statusObj.state === "passed" && typeof statusObj.fingerprint === "string") {
    const currentFingerprint = reelSourceFingerprintForDir(packageDir);
    if (statusObj.fingerprint !== currentFingerprint) {
      staleReasons.push("reel/status.json fingerprint is stale against current package sources");
    }
  }

  if (staleReasons.length) {
    return {
      kind: "stale-cut",
      lookPath,
      lookHash,
      cutPath,
      cutHash,
      plan: null,
      expectedShots: null,
      reason: `reel/cut.json is stale: ${staleReasons.join("; ")}`,
    };
  }

  const dropped = new Set(cut.shots.flatMap((entry) => ("drop" in entry ? [entry.id] : [])));
  const keptPlan = lookPlanForKeptShots(longLook, dropped);
  return {
    kind: "kept-from-cut",
    lookPath,
    lookHash,
    cutPath,
    cutHash,
    plan: keptPlan,
    expectedShots: keptPlan.shots.length,
    droppedShots: [...dropped],
  };
}
