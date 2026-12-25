/**
 * File Description: The one place the YouTube sign-in is kept: the macOS Keychain. Other systems are refused. Only a test that talks to the stand-in Google uses a file (mode 0600, in AIDEOS_SECRETS_DIR). Never in the repository, a film or a log. The secret reaches the Keychain tool on its input, not on its command line, where other programs could read it, and that tool's own messages are never repeated because they can contain it.
 * Inputs and outputs: a small JSON text -> kept, read back or deleted.
 * Used by: backend/youtube/account.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { environment } from "../env";
import { spawnSyncBounded } from "../proc";
import { testServer } from "./google";

const SECURITY = "/usr/bin/security";
const ITEM = ["-s", "aideos-youtube", "-a", "sign-in"];
/** The Keychain tool's exit code for "there is no such item". */
const NO_ITEM = 44;
/** The Keychain tool cuts a longer input line in two, which would store half a secret. */
const MAX_LINE = 4000;
const KEYCHAIN_REFUSED = "The macOS Keychain did not answer. Unlock this Mac and try again.";

type Place = { kind: "keychain" } | { kind: "test-file"; dir: string } | { kind: "none"; why: string };

// Where a sign-in may be kept. A file is only for tests that talk to the stand-in Google, so a real sign-in can never land in one.
function place(): Place {
  const dir = environment.AIDEOS_SECRETS_DIR;
  if (testServer() !== null && dir) return { kind: "test-file", dir: path.resolve(dir) };
  if (dir) return { kind: "none", why: "AIDEOS_SECRETS_DIR is only for tests. Unset it, so the YouTube sign-in is kept in the macOS Keychain." };
  if (process.platform !== "darwin") return { kind: "none", why: "Connecting YouTube works on a Mac only, because the sign-in is kept in the macOS Keychain." };
  return { kind: "keychain" };
}

const secretFile = (dir: string) => path.join(dir, "youtube-sign-in.json");

// Runs the Keychain tool quietly.
function keychain(args: string[], input?: string) {
  return spawnSyncBounded(SECURITY, args, { encoding: "utf8", input, stdio: "pipe", timeout: 15_000 });
}

/** Refuses in one plain sentence when a sign-in cannot be kept safely here. */
export function requireVault(): void {
  const where = place();
  if (where.kind === "none") throw new Error(where.why);
}

/** The kept text, or null when there is none. Where nothing may be kept, there is none. */
export function readSecret(): string | null {
  const where = place();
  if (where.kind === "none") return null;
  if (where.kind === "keychain") {
    const found = keychain(["find-generic-password", ...ITEM, "-w"]);
    if (found.status === NO_ITEM) return null;
    if (found.status !== 0) throw new Error(KEYCHAIN_REFUSED);
    return found.stdout.trimEnd();
  }
  const file = secretFile(where.dir);
  const known = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!known) return null;
  if (!known.isFile() || (known.mode & 0o077) !== 0 || known.uid !== process.getuid?.()) throw new Error(`Other people could read ${file}. Run \`chmod 600\` on it, or delete it and connect YouTube again.`);
  return fs.readFileSync(file, "utf8");
}

/** Keeps the text (plain ASCII), replacing an earlier one. */
export function writeSecret(text: string): void {
  const where = place();
  if (where.kind === "none") throw new Error(where.why);
  if (where.kind === "keychain") {
    const line = `add-generic-password -U ${ITEM.join(" ")} -X ${Buffer.from(text, "ascii").toString("hex")}\n`;
    if (line.length > MAX_LINE) throw new Error("The YouTube sign-in is too long for the Keychain.");
    if (keychain(["-i"], line).status !== 0 || readSecret() !== text) throw new Error(KEYCHAIN_REFUSED);
    return;
  }
  fs.mkdirSync(where.dir, { recursive: true, mode: 0o700 });
  const file = secretFile(where.dir);
  const staged = `${file}.${process.pid}.tmp`;
  fs.rmSync(staged, { force: true });
  fs.writeFileSync(staged, text, { mode: 0o600, flag: "wx" });
  fs.renameSync(staged, file);
}

/** Deletes the kept text; nothing kept is fine. */
export function deleteSecret(): void {
  const where = place();
  if (where.kind === "none") return;
  if (where.kind === "test-file") return fs.rmSync(secretFile(where.dir), { force: true });
  const gone = keychain(["delete-generic-password", ...ITEM]);
  if (gone.status !== 0 && gone.status !== NO_ITEM) throw new Error(KEYCHAIN_REFUSED);
}
