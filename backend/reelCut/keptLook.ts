/**
 * File Description: Narrows a look plan to the shots a cut reel keeps and resolves output-specific look plan provenance without inferring expected shots from rendered output.
 * Inputs and outputs: look plan, dropped shot ids, or package directory and format -> kept LookPlan and validated FormatPlanSelection provenance.
 * Used by: backend/reelCut/build.ts, backend/reelCut/store.ts, backend/review/source.ts.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DELIVERY_CONFIG, fitsReel, type DeliveryFormat } from "../../src/dl/delivery";
import { parseFilm, type Film } from "../../src/dl/schema";
import { endCardHandleForDir } from "../channels/handle";
import { cueShot } from "../designSpec/cues";
import { safeParseLookPlan, type LookPlan } from "../lookPlan/schema";
import { narrationHash } from "./constraints";
import { reelCutSchema } from "./schema";
import { sha256File } from "../sha256";

/** Provenance status of the look plan resolved for one output. */
export type FormatPlanSourceKind = "long" | "kept-from-cut" | "absent" | "missing-cut" | "stale-cut" | "invalid";

/** Resolved look plan and provenance metadata for one reviewed delivery format. */
export interface FormatPlanSelection {
  kind: FormatPlanSourceKind;
  lookHash: string | null;
  cutHash: string | null;
  plan: LookPlan | null;
  expectedShots: number | null;
  reason?: string;
}

// Computes the reel source fingerprint for a package directory using the same inputs as reelSourceFingerprint.
export function reelSourceFingerprintForDir(pkgDir: string): string {
  const hasOwnScript = fs.existsSync(path.join(pkgDir, "reel", "script.md"));
  const hasCut = fs.existsSync(path.join(pkgDir, "reel", "cut.json"));
  // An independent Short with its own script (and no cut derived from the long film) tracks its own script and audio,
  // so recording or editing the wide film never stales the Short.
  const files = hasOwnScript && !hasCut
    ? ["reel/script.md", "reel/narration.json", "reel/voiceover_words.json"]
    : [
        "film.json",
        "narration.json",
        "voiceover_words.json",
        "reel/cut.json",
        "reel/script.md",
        "design/base-film.json",
        "design/design.json",
        "design/look.json",
      ];
  if (!(hasOwnScript && !hasCut)) {
    const visuals = path.join(pkgDir, "visuals");
    if (fs.existsSync(visuals)) {
      files.push(...fs.readdirSync(visuals).filter((f) => f.endsWith(".svg")).sort().map((f) => `visuals/${f}`));
    }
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
    return { kind: "absent", lookHash: null, cutHash: null, plan: null, expectedShots: null };
  }
  const lookHash = sha256File(lookPath);
  // A look plan that cannot be used for this format, and why.
  const failed = (kind: Exclude<FormatPlanSourceKind, "absent" | "long" | "kept-from-cut">, reason: string, cutHash: string | null = null): FormatPlanSelection =>
    ({ kind, lookHash, cutHash, plan: null, expectedShots: null, reason });
  let longLook: LookPlan;
  try {
    const parsed = safeParseLookPlan(JSON.parse(fs.readFileSync(lookPath, "utf8")));
    if (!parsed.success) {
      return failed("invalid", "design/look.json failed schema validation");
    }
    longLook = parsed.data;
  } catch (err) {
    return failed("invalid", `could not read design/look.json: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (format === "long") {
    return {
      kind: "long",
      lookHash,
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
  let statusUnreadable = false;
  if (fs.existsSync(statusPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(statusPath, "utf8"));
      if (raw && typeof raw === "object") statusObj = raw as { state?: unknown; mode?: unknown; fingerprint?: unknown };
    } catch {
      statusUnreadable = true;
    }
  }

  const fitsCap = Boolean(longFilm && fitsReel(longFilm));
  const usesCutAudio = Boolean(options.reelFilm?.voiceover?.src?.endsWith("/reel/voiceover.wav"));
  const identityReel = options.isIdentityReel ?? (
    (fitsCap && !usesCutAudio && statusObj?.mode !== "cut" && !hasCutFile) ||
    statusObj?.mode === "identity"
  );

  if (identityReel) {
    return {
      kind: "long",
      lookHash,
      cutHash: null,
      plan: longLook,
      expectedShots: longLook.shots.length,
    };
  }

  if (!hasCutFile) {
    if (fs.existsSync(path.join(packageDir, "reel", "script.md"))) {
      return { kind: "absent", lookHash: null, cutHash: null, plan: null, expectedShots: null };
    }
    return failed("missing-cut", "derived reel is missing reel/cut.json; expected kept shots cannot be inferred from the rendered film");
  }

  const cutHash = sha256File(cutPath);
  let cutRaw: unknown;
  try {
    cutRaw = JSON.parse(fs.readFileSync(cutPath, "utf8"));
  } catch (err) {
    return failed("invalid", `could not parse reel/cut.json: ${err instanceof Error ? err.message : String(err)}`, cutHash);
  }
  const parsedCut = reelCutSchema.safeParse(cutRaw);
  if (!parsedCut.success) {
    return failed("invalid", "reel/cut.json failed schema validation", cutHash);
  }
  const cut = parsedCut.data;

  if (!longFilm) {
    return failed("stale-cut", "long film.json is missing or unreadable; cannot validate reel/cut.json hashes", cutHash);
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
  if (statusUnreadable) {
    staleReasons.push("reel/status.json is unreadable, so the reel build cannot be checked");
  } else if (statusObj && statusObj.state === "failed") {
    staleReasons.push("reel/status.json records a failed reel build");
  } else if (statusObj && statusObj.state === "passed" && typeof statusObj.fingerprint === "string") {
    const currentFingerprint = reelSourceFingerprintForDir(packageDir);
    if (statusObj.fingerprint !== currentFingerprint) {
      staleReasons.push("reel/status.json fingerprint is stale against current package sources");
    }
  }

  if (staleReasons.length) {
    return failed("stale-cut", `reel/cut.json is stale: ${staleReasons.join("; ")}`, cutHash);
  }

  const dropped = new Set(cut.shots.flatMap((entry) => ("drop" in entry ? [entry.id] : [])));
  const keptPlan = lookPlanForKeptShots(longLook, dropped);
  return {
    kind: "kept-from-cut",
    lookHash,
    cutHash,
    plan: keptPlan,
    expectedShots: keptPlan.shots.length,
  };
}
