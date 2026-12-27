/**
 * File Description: The owner's switch for sending preview sheets of their clips to Google Gemini. It is one small file on this computer (`~/.aideos/settings/asset-previews.json`, or under AIDEOS_SETTINGS_DIR), shared by every checkout and film so turning it off anywhere stops every send. It is off by default: nothing leaves this computer until the owner turns it on once in the Studio (or with `aideos assets previews on`). A missing, old-version, unversioned or unreadable file counts as off, so an earlier default or a broken setting never sends anything.
 * Inputs and outputs: nothing or a new on/off value -> the current setting ({ allowed, changedAt, changedBy, source }).
 * Used by: backend/assets/tagging.ts, backend/assets/cli.ts (`aideos assets previews`), the studio asset routes in backend/server/routes/assets.ts, the tagging tests.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { environment } from "../env";

/** What the Studio and CLI say next to the switch: what is sent, to whom, and that it is off until turned on. */
export const PREVIEWS_NOTICE = "Off until you turn it on. When on, a sheet of small stills from each clip (up to 12 frames, never the video or its sound) is sent to Google Gemini to describe it. You can turn this off any time, and results stay on this computer so a clip is never sent twice.";

const PREVIEW_SETTING_SCHEMA = "aideos.asset-previews/2";

const settingSchema = z.strictObject({
  schema: z.literal(PREVIEW_SETTING_SCHEMA),
  allowed: z.boolean(),
  changedAt: z.iso.datetime(),
  changedBy: z.string().min(1).max(64),
});

/** The switch as read: `source` says whether it came from the file, the default (no file yet) or a file that could not be read (off). */
export interface PreviewSetting {
  allowed: boolean;
  changedAt: string | null;
  changedBy: string | null;
  source: "file" | "default" | "unreadable";
}

/** The folder of this computer's aideos settings. */
export function settingsDir(env: NodeJS.ProcessEnv = environment): string {
  return path.resolve(env.AIDEOS_SETTINGS_DIR || path.join(os.homedir(), ".aideos", "settings"));
}

/** The file of the previews switch. */
export function previewSettingPath(env: NodeJS.ProcessEnv = environment): string {
  return path.join(settingsDir(env), "asset-previews.json");
}

/** Reads the switch. No file, an old/unversioned file (not asked yet), or a file that does not parse means off. */
export function readPreviewSetting(file: string = previewSettingPath()): PreviewSetting {
  if (!fs.existsSync(file)) return { allowed: false, changedAt: null, changedBy: null, source: "default" };
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    // Settings files written before opt-in (aideos.asset-previews/1 or no schema) count as not asked yet.
    if (raw && typeof raw === "object" && !Array.isArray(raw) && (raw as { schema?: unknown }).schema !== PREVIEW_SETTING_SCHEMA) {
      return { allowed: false, changedAt: null, changedBy: null, source: "default" };
    }
    const parsed = settingSchema.parse(raw);
    return { allowed: parsed.allowed, changedAt: parsed.changedAt, changedBy: parsed.changedBy, source: "file" };
  } catch {
    return { allowed: false, changedAt: null, changedBy: null, source: "unreadable" };
  }
}

/** Sets the switch (by a temporary file and one rename) and returns it as now stored. */
export function writePreviewSetting(allowed: boolean, by: "studio" | "cli", file: string = previewSettingPath(), now: () => Date = () => new Date()): PreviewSetting {
  if (typeof allowed !== "boolean") throw new TypeError("the previews switch is true or false");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const value = settingSchema.parse({ schema: PREVIEW_SETTING_SCHEMA, allowed, changedAt: now().toISOString(), changedBy: by });
  const temp = `${file}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temp, file);
  return { allowed, changedAt: value.changedAt, changedBy: by, source: "file" };
}
