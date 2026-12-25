/**
 * File Description: The one place the YouTube sign-in is kept: the macOS Keychain, or a file only the owner can read (mode 0600) on Linux and wherever AIDEOS_SECRETS_DIR is set. Never in the repository, a film or a log. The secret reaches the Keychain tool on its input, not on its command line, where other programs could read it, and that tool's own messages are never repeated because they can contain it.
 * Inputs and outputs: a small JSON text -> kept, read back or deleted.
 * Used by: backend/youtube/account.ts.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { environment } from "../env";
import { spawnSyncBounded } from "../proc";

const SECURITY = "/usr/bin/security";
const ITEM = ["-s", "aideos-youtube", "-a", "sign-in"];
/** The Keychain tool's exit code for "there is no such item". */
const NO_ITEM = 44;
/** The Keychain tool cuts a longer input line in two, which would store half a secret. */
const MAX_LINE = 4000;
const KEYCHAIN_REFUSED = "The macOS Keychain did not answer. Unlock this Mac and try again.";

// The folder of the secret file, or null when the Keychain is used.
function secretsDir(): string | null {
  if (environment.AIDEOS_SECRETS_DIR) return path.resolve(environment.AIDEOS_SECRETS_DIR);
  if (process.platform === "darwin") return null;
  if (process.platform === "win32") throw new Error("Connecting YouTube works on macOS and Linux only.");
  return path.join(os.homedir(), ".config", "aideos");
}

const secretFile = (dir: string) => path.join(dir, "youtube-sign-in.json");

// Runs the Keychain tool quietly.
function keychain(args: string[], input?: string) {
  return spawnSyncBounded(SECURITY, args, { encoding: "utf8", input, stdio: "pipe", timeout: 15_000 });
}

/** The kept text, or null when there is none. */
export function readSecret(): string | null {
  const dir = secretsDir();
  if (dir === null) {
    const found = keychain(["find-generic-password", ...ITEM, "-w"]);
    if (found.status === NO_ITEM) return null;
    if (found.status !== 0) throw new Error(KEYCHAIN_REFUSED);
    return found.stdout.trimEnd();
  }
  const file = secretFile(dir);
  const known = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!known) return null;
  if (!known.isFile() || (known.mode & 0o077) !== 0 || known.uid !== process.getuid?.()) throw new Error(`Other people could read ${file}. Run \`chmod 600\` on it, or delete it and connect YouTube again.`);
  return fs.readFileSync(file, "utf8");
}

/** Keeps the text (plain ASCII), replacing an earlier one. */
export function writeSecret(text: string): void {
  const dir = secretsDir();
  if (dir === null) {
    const line = `add-generic-password -U ${ITEM.join(" ")} -X ${Buffer.from(text, "ascii").toString("hex")}\n`;
    if (line.length > MAX_LINE) throw new Error("The YouTube sign-in is too long for the Keychain.");
    if (keychain(["-i"], line).status !== 0 || readSecret() !== text) throw new Error(KEYCHAIN_REFUSED);
    return;
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = secretFile(dir);
  const staged = `${file}.${process.pid}.tmp`;
  fs.rmSync(staged, { force: true });
  fs.writeFileSync(staged, text, { mode: 0o600, flag: "wx" });
  fs.renameSync(staged, file);
}

/** Deletes the kept text; nothing kept is fine. */
export function deleteSecret(): void {
  const dir = secretsDir();
  if (dir !== null) return fs.rmSync(secretFile(dir), { force: true });
  const gone = keychain(["delete-generic-password", ...ITEM]);
  if (gone.status !== 0 && gone.status !== NO_ITEM) throw new Error(KEYCHAIN_REFUSED);
}
