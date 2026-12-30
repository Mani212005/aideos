/**
 * File Description: The owner's dedicated switch for sending short 3-second voice splice windows around cuts to Google Gemini so it can listen for clipped words or leftover repeats. Stored in `~/.aideos/settings/voice-ear-check.json` (or under AIDEOS_SETTINGS_DIR), separate from asset preview sheets, and off by default: missing, old-version or unreadable files always count as off so no voice audio leaves this computer until the owner turns it on.
 * Inputs and outputs: nothing or a new on/off value -> the current setting ({ allowed, changedAt, changedBy, source }).
 * Used by: backend/audio/voiceBooth/earCheck.ts, backend/preview/voiceBoothRoutes.ts, backend/audio/voiceBooth/earCheck.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { settingsDir } from "../../assets/previewSetting";
import { environment } from "../../env";
import { writeJsonAtomic } from "../../fsAtomic";

/** Short plain notice when the ear-check switch is off. */
export const EAR_CHECK_NOTICE_OFF =
  "Off by default. When on, about 3 seconds around each cut goes to Google Gemini, which listens for clipped words and repeats.";

/** Short plain notice when the ear-check switch is on (never begins with "Off..."). */
export const EAR_CHECK_NOTICE_ON =
  "On. About 3 seconds around each cut goes to Google Gemini, which listens for clipped words and repeats.";

/** Returns the plain notice matching the current switch state. */
export function earCheckNotice(allowed: boolean): string {
  return allowed ? EAR_CHECK_NOTICE_ON : EAR_CHECK_NOTICE_OFF;
}

const EAR_CHECK_SETTING_SCHEMA = "aideos.voice-ear-check/1";

const settingSchema = z.strictObject({
  schema: z.literal(EAR_CHECK_SETTING_SCHEMA),
  allowed: z.boolean(),
  changedAt: z.iso.datetime(),
  changedBy: z.string().min(1).max(64),
});

/** The ear-check switch as read: `source` says whether it came from disk, the default (no file yet) or an unreadable file (off). */
export interface EarCheckSetting {
  allowed: boolean;
  changedAt: string | null;
  changedBy: string | null;
  source: "file" | "default" | "unreadable";
}

/** Path of the dedicated ear-check settings file on this computer. */
export function earCheckSettingPath(env: NodeJS.ProcessEnv = environment): string {
  return path.join(settingsDir(env), "voice-ear-check.json");
}

/** Reads the ear-check switch. No file, another schema version, or an unreadable file always means off. */
export function readEarCheckSetting(file: string = earCheckSettingPath()): EarCheckSetting {
  if (!fs.existsSync(file)) return { allowed: false, changedAt: null, changedBy: null, source: "default" };
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (raw && typeof raw === "object" && !Array.isArray(raw) && (raw as { schema?: unknown }).schema !== EAR_CHECK_SETTING_SCHEMA) {
      return { allowed: false, changedAt: null, changedBy: null, source: "default" };
    }
    const parsed = settingSchema.parse(raw);
    return { allowed: parsed.allowed, changedAt: parsed.changedAt, changedBy: parsed.changedBy, source: "file" };
  } catch {
    return { allowed: false, changedAt: null, changedBy: null, source: "unreadable" };
  }
}

/** Saves the ear-check switch atomically and returns the stored state. */
export function writeEarCheckSetting(
  allowed: boolean,
  by: "studio" | "cli",
  file: string = earCheckSettingPath(),
  now: () => Date = () => new Date(),
): EarCheckSetting {
  const value = settingSchema.parse({
    schema: EAR_CHECK_SETTING_SCHEMA,
    allowed,
    changedAt: now().toISOString(),
    changedBy: by,
  });
  writeJsonAtomic(file, value);
  return { allowed, changedAt: value.changedAt, changedBy: by, source: "file" };
}
