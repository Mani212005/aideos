/**
 * File Description: The rights record of user assets. Every asset has one of four rights states: `own` (the owner made it), `green` (licensed material on the owner's green list, with its licence, credit and source page), `unknown` (nothing declared, the default) or `blocked` (declared not usable). Each change is one line in the append-only `assets/rights-log.jsonl`: who set it, when, why and the source record, chained to the line before by a hash so an edit or a cut in the middle is found. The log is the authority; the `rights` field of `asset.json` is only a copy of its head, used for cards. Only `own` and `green` ever render (the gate is backend/assets/rightsGate.ts).
 * Inputs and outputs: a package, an asset id and a rights declaration -> a new log line and the updated asset.json copy; a package -> the verified log entries (or the line where the log is damaged); an asset id and a consent note -> the record with its faces consent note.
 * Used by: backend/assets/cli.ts (`aideos assets add --rights` and `aideos assets rights`), backend/assets/rightsGate.ts, backend/assets/rightsOutputs.ts, the rights tests.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import lockfile from "proper-lockfile";
import { z } from "zod";
import { AssetRefusal } from "./limits";
import { assetIdSchema, GREEN_BASES, singleLine, type AssetRecord } from "./schema";
import { readAsset, updateAssetRecord } from "./store";

/** The schema tag every rights log line carries. */
export const RIGHTS_ENTRY_SCHEMA = "aideos.rights-entry/1";

/** The log file, relative to a film package. */
export const RIGHTS_LOG_FILE = "assets/rights-log.jsonl";

/** The rights states of an asset. Only `own` and `green` may render. */
export const RIGHTS_CLASSES = ["own", "green", "unknown", "blocked"] as const;
export type RightsClass = (typeof RIGHTS_CLASSES)[number];

/** True for the two states that may render. */
export function rendersRights(state: RightsClass): boolean {
  return state === "own" || state === "green";
}

/** The hash a log's first line chains to. */
const GENESIS = "0".repeat(64);

/** The source record of a green item: where it came from and under what terms. */
export const greenSourceSchema = z
  .strictObject({
    basis: z.enum(GREEN_BASES),
    url: z.url({ protocol: /^https?$/ }),
    credit: singleLine(120),
    license: singleLine(120).optional(),
    capturedOn: z.iso.date(),
  })
  .refine(({ basis, license }) => basis !== "open-license" || license !== undefined, { path: ["license"], message: "an open-license source needs the licence name" });

export type GreenSource = z.infer<typeof greenSourceSchema>;

/** What a caller declares for an asset. Every field but the class is optional here; the class decides which are required. */
export interface RightsDeclaration {
  class: RightsClass;
  /** Why: a sentence. Defaults to a plain statement of the declaration for `own`, `unknown` and `blocked`. */
  reason?: string;
  /** The source record, required for `green` and refused for the other classes. */
  source?: unknown;
  /** Who is declaring (a person's name). Defaults to the operating system user. */
  by?: string;
  /** The way it was set: "cli" or "studio". */
  via?: "cli" | "studio";
}

/** One line of the rights log. */
export const rightsEntrySchema = z
  .strictObject({
    schema: z.literal(RIGHTS_ENTRY_SCHEMA),
    /** 1 for the first line, then one more each line. */
    seq: z.number().int().min(1),
    at: z.iso.datetime(),
    by: singleLine(64),
    via: z.enum(["cli", "studio"]),
    assetId: assetIdSchema,
    /** The sha256 of the original this was declared for, so a different file under the same id never inherits it. */
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    class: z.enum(RIGHTS_CLASSES),
    reason: singleLine(500),
    source: greenSourceSchema.nullable(),
    /** The sha256 of the previous line's text (64 zeros for the first line). */
    prev: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .superRefine((entry, ctx) => {
    if (entry.class === "green" && entry.source === null) ctx.addIssue({ code: "custom", path: ["source"], message: "green material needs its source record (licence or release, credit and page)" });
    if (entry.class !== "green" && entry.source !== null) ctx.addIssue({ code: "custom", path: ["source"], message: "only green material carries a source record" });
  });

export type RightsEntry = z.infer<typeof rightsEntrySchema>;

/** The classes a person may type, for a refusal that lists them. */
const CLASS_LIST = RIGHTS_CLASSES.join(", ");

/** The default reason written when the caller gives none. */
const DEFAULT_REASON: Record<Exclude<RightsClass, "green">, string> = {
  own: "declared as the owner's own material",
  unknown: "no rights declared",
  blocked: "declared not usable",
};

/** The log file of a package. */
export function rightsLogPath(pkg: string): string {
  return path.join(pkg, RIGHTS_LOG_FILE);
}

/** The name recorded as the declarer when the caller gives none: the operating system user, else "owner". */
function defaultDeclarer(): string {
  try {
    return os.userInfo().username || "owner";
  } catch {
    return "owner";
  }
}

/** Checks a typed rights class and refuses anything else with a reason (amber and unknown words get a plain explanation). */
export function parseRightsClass(value: unknown): RightsClass {
  if ((RIGHTS_CLASSES as readonly unknown[]).includes(value)) return value as RightsClass;
  const word = typeof value === "string" ? value : String(value);
  if (/^amber$/i.test(word)) {
    throw new AssetRefusal("bad-rights", `"amber" is not a rights class for user assets: amber material needs the owner's yes each time and is never allowed in version 1. Use one of: ${CLASS_LIST}`);
  }
  throw new AssetRefusal("bad-rights", `"${word}" is not a rights class. Use one of: ${CLASS_LIST} (own: the owner made it; green: licensed on the green list; unknown: not declared, never renders; blocked: not usable)`);
}

/** Validates a declaration and turns it into the fields a log line carries (class, reason, source, by, via). Throws a `bad-rights` refusal that names what is missing. */
export function parseDeclaration(declaration: RightsDeclaration): Pick<RightsEntry, "class" | "reason" | "source" | "by" | "via"> {
  const state = parseRightsClass(declaration.class);
  let source: GreenSource | null = null;
  if (state === "green") {
    const parsed = greenSourceSchema.safeParse(declaration.source);
    if (!parsed.success) {
      const why = parsed.error.issues.map((issue) => `${issue.path.join(".") || "source"}: ${issue.message}`).join("; ");
      throw new AssetRefusal("bad-rights", `green needs the source record: --basis (${GREEN_BASES.join(" or ")}), --license (for open-license), --credit, --url and optionally --captured-on (${why})`);
    }
    source = parsed.data;
  } else if (declaration.source !== undefined && declaration.source !== null) {
    throw new AssetRefusal("bad-rights", `a source record belongs only to green material, not to ${state}`);
  }
  const reasonText = (declaration.reason ?? (state === "green" ? `${source?.basis} from ${source?.credit}` : DEFAULT_REASON[state])).trim();
  const reason = singleLine(500).safeParse(reasonText);
  if (!reason.success) throw new AssetRefusal("bad-rights", "the reason must be one line of 1 to 500 characters");
  const by = singleLine(64).safeParse((declaration.by ?? defaultDeclarer()).trim());
  if (!by.success) throw new AssetRefusal("bad-rights", "the name of who declares must be one line of 1 to 64 characters");
  return { class: state, reason: reason.data, source, by: by.data, via: declaration.via ?? "cli" };
}

/** The sha256 hex of a string, used to chain log lines. */
function lineHash(line: string): string {
  return crypto.createHash("sha256").update(line).digest("hex");
}

/** What reading a log found: the lines that verify, and the first problem when a line does not. */
export interface RightsLog {
  entries: RightsEntry[];
  /** Null when every line verifies; otherwise the line number and why it fails (every entry after it is untrusted and left out). */
  problem: string | null;
}

/** Reads and verifies the rights log of a package: each line must parse, count on from the line before and carry that line's hash. A missing log is an empty log. */
export function readRightsLog(pkg: string): RightsLog {
  const file = rightsLogPath(pkg);
  if (!fs.existsSync(file)) return { entries: [], problem: null };
  const text = fs.readFileSync(file, "utf8");
  const entries: RightsEntry[] = [];
  if (text === "") return { entries, problem: null };
  if (!text.endsWith("\n")) return { entries, problem: "the last line is not complete (the file does not end with a newline)" };
  const lines = text.slice(0, -1).split("\n");
  let previous = GENESIS;
  for (let index = 0; index < lines.length; index += 1) {
    const where = `line ${index + 1}`;
    let entry: RightsEntry;
    try {
      entry = rightsEntrySchema.parse(JSON.parse(lines[index]));
    } catch (error) {
      return { entries, problem: `${where} is not a valid rights entry (${error instanceof Error ? error.message.replace(/\s+/g, " ").slice(0, 160) : String(error)})` };
    }
    if (entry.seq !== index + 1) return { entries, problem: `${where} is numbered ${entry.seq}, expected ${index + 1} (a line was removed or moved)` };
    if (entry.prev !== previous) return { entries, problem: `${where} does not follow the line before it (the log was edited)` };
    entries.push(entry);
    previous = lineHash(lines[index]);
  }
  return { entries, problem: null };
}

/** The latest entry for an asset, or null when nothing was ever declared for it. */
export function headEntry(entries: readonly RightsEntry[], assetId: string): RightsEntry | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) if (entries[index].assetId === assetId) return entries[index];
  return null;
}

/** The whole history of one asset, oldest first. */
export function historyOf(entries: readonly RightsEntry[], assetId: string): RightsEntry[] {
  return entries.filter((entry) => entry.assetId === assetId);
}

/** The result of declaring rights. */
export interface DeclareResult {
  entry: RightsEntry;
  /** False when the asset already had exactly this declaration and nothing was written. */
  changed: boolean;
  record: AssetRecord;
}

/** Whether two entries declare the same thing (class, reason and source), ignoring who and when. */
function sameDeclaration(a: Pick<RightsEntry, "class" | "reason" | "source">, b: Pick<RightsEntry, "class" | "reason" | "source">): boolean {
  return a.class === b.class && a.reason === b.reason && JSON.stringify(a.source) === JSON.stringify(b.source);
}

/** Rewrites the rights copy in asset.json under the record's own lock (the caller also holds the log lock), keeping every other field as it is now, so a retire or a tagging result that landed earlier is never lost. */
function writeRecordCopy(pkg: string, assetId: string, entry: RightsEntry): AssetRecord {
  return updateAssetRecord(pkg, assetId, (record) => ({ ...record, rights: { class: entry.class, seq: entry.seq } }));
}

/** Takes the one lock that serialises writers of a package's log (a dot name, so it never shows as an asset). */
function lockLog(pkg: string): () => void {
  const file = rightsLogPath(pkg);
  try {
    return lockfile.lockSync(file, { realpath: false, lockfilePath: path.join(path.dirname(file), ".rights-log.lock"), stale: 10_000 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOCKED") throw new AssetRefusal("busy", "another command is changing this film's rights right now; try again in a moment");
    throw error;
  }
}

/**
 * Declares the rights of an asset: validates the declaration, appends one line to the log (under a lock, chained to the line before)
 * and then updates the copy in asset.json. Declaring what the asset already has changes nothing. Refuses an unknown asset, a damaged
 * log (nothing is appended to a chain that does not verify) and a declaration that lacks what its class needs.
 */
export function declareRights(pkg: string, assetId: string, declaration: RightsDeclaration, now: () => Date = () => new Date()): DeclareResult {
  const fields = parseDeclaration(declaration);
  if (!readAsset(pkg, assetId)) throw new AssetRefusal("unknown-asset", `this film has no asset ${assetId}`);
  fs.mkdirSync(path.dirname(rightsLogPath(pkg)), { recursive: true });
  const release = lockLog(pkg);
  try {
    const record = readAsset(pkg, assetId);
    if (!record) throw new AssetRefusal("unknown-asset", `this film has no asset ${assetId}`);
    const log = readRightsLog(pkg);
    if (log.problem) throw new AssetRefusal("rights-log-damaged", `the rights log of this film is damaged: ${log.problem}. Nothing was written; restore assets/rights-log.jsonl from a copy before declaring more rights`);
    const head = headEntry(log.entries, assetId);
    if (head && head.sha256 === record.sha256 && sameDeclaration(head, fields)) {
      const synced = record.rights.class === head.class && record.rights.seq === head.seq ? record : writeRecordCopy(pkg, assetId, head);
      return { entry: head, changed: false, record: synced };
    }
    const text = fs.existsSync(rightsLogPath(pkg)) ? fs.readFileSync(rightsLogPath(pkg), "utf8") : "";
    const lastLine = text === "" ? null : text.slice(0, -1).split("\n").pop() ?? null;
    const entry = rightsEntrySchema.parse({
      schema: RIGHTS_ENTRY_SCHEMA,
      seq: log.entries.length + 1,
      at: now().toISOString(),
      assetId,
      sha256: record.sha256,
      ...fields,
      prev: lastLine === null ? GENESIS : lineHash(lastLine),
    });
    fs.appendFileSync(rightsLogPath(pkg), `${JSON.stringify(entry)}\n`, { flag: "a" });
    return { entry, changed: true, record: writeRecordCopy(pkg, assetId, entry) };
  } finally {
    release();
  }
}

/**
 * Records the owner's faces consent note on an asset: that the people whose faces its previews show agreed to be in the film, or
 * that the face is the owner's own. The note is tied to the asset's sha256 so a different file never inherits it. Writing the same
 * note again changes nothing. Refuses an unknown asset and a note that is not one line of 1 to 500 characters.
 */
export function recordFacesConsent(pkg: string, assetId: string, note: string, by?: string, now: () => Date = () => new Date()): AssetRecord {
  const text = singleLine(500).safeParse(typeof note === "string" ? note.trim() : "");
  if (!text.success) throw new AssetRefusal("bad-rights", "the consent note must be one line of 1 to 500 characters, for example: everyone shown agreed to be in this film");
  const who = singleLine(64).safeParse((by ?? defaultDeclarer()).trim());
  if (!who.success) throw new AssetRefusal("bad-rights", "the name of who writes the note must be one line of 1 to 64 characters");
  return updateAssetRecord(pkg, assetId, (record) => {
    if (record.facesConsent && record.facesConsent.sha256 === record.sha256 && record.facesConsent.note === text.data) return null;
    return { ...record, facesConsent: { note: text.data, by: who.data, at: now().toISOString(), sha256: record.sha256 } };
  });
}
