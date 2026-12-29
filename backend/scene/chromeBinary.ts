/**
 * File Description: Locates the installed Chrome or Chromium binary every headless-Chrome caller launches, and builds the
 * arguments every launch starts from. Kept free of
 * React and rendering imports so cheap callers (the CI step list) can ask whether Chrome exists.
 * Inputs and outputs: AIDEOS_CHROME_PATH and the well-known install paths -> the binary path, or null when none is present; a caller's own flags -> the full argument list.
 * Used by: every headless-Chrome caller for the lookup, scripts/ci.ts, scripts/warmChrome.ts and, for the arguments, every file that launches Chrome.
 */

import { environment } from "../env";

import fs from "node:fs";

const CHROME_CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

/** Locates an installed Chrome or Chromium binary, or returns null when none is present. */
export function findChromeBinary(): string | null {
  const fromEnv = environment.AIDEOS_CHROME_PATH;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  return CHROME_CANDIDATES.find((candidate) => fs.existsSync(candidate)) ?? null;
}

/**
 * The arguments of a headless Chrome launch. On macOS Chrome asks the login keychain for its cookie key, and a launch that
 * cannot find one (another HOME) puts a "Keychain Not Found" dialog on the user's screen, so every launch uses a mock keychain.
 * Always passes --mute-audio so test Studios and automated browsers never play sound on the host speaker.
 */
export function headlessChromeArgs(args: string[]): string[] {
  return ["--headless=new", "--mute-audio", "--use-mock-keychain", "--password-store=basic", ...args];
}
