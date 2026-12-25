/**
 * File Description: The real vision client: it sends one preview sheet to the asset vision model (Gemini through the signed-in agy CLI; the model is assetVision.model in aideos.config.json or AIDEOS_ASSET_VISION_MODEL, read through backend/aideosConfig.ts). It runs agy itself with the sheet written alone into a fresh temporary folder that becomes agy's whole workspace, so the clip, its sound and every other file stay out of reach; the folder is removed afterwards and agy is stopped after 240 seconds. agy holds its own sign-in; this code never reads, prints, logs or stores a key.
 * Inputs and outputs: a VisionSheet and the prompt -> the model's raw reply text taken from agy's JSON envelope (or an error that says in one plain sentence why agy could not answer).
 * Used by: backend/assets/tagging.ts (default client), backend/assets/cli.ts, the studio asset routes.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assetVisionModel } from "../aideosConfig";
import type { VisionClient, VisionSheet } from "./vision";

/** How long one description may take before agy is stopped (seconds). */
const DESCRIBE_TIMEOUT_SECONDS = 240;

/** Extra time agy gets past its own print timeout to report it before the process group is killed (seconds). */
const KILL_GRACE_SECONDS = 15;

/** The most output kept from agy; a reply about one sheet is far smaller. */
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/** The instruction that keeps agy to the one picture. */
const WORKSPACE_RULE = "Look at the image file sheet.jpg in this folder. It is the only file you may read. Do not run commands, do not write files and do not open any other path.";

/** Turns an agy failure into one plain sentence the owner can act on (the raw text stays only when it matches no known case). */
export function plainAgyError(message: string, model: string): string {
  if (/not recognized as a known model|invalid model selection/i.test(message)) return `agy on this computer does not offer the model "${model}"; set assetVision.model in aideos.config.json or AIDEOS_ASSET_VISION_MODEL to one that "agy models" lists`;
  if (/not authenticated|not signed in/i.test(message)) return "agy is not signed in on this computer; run agy login";
  if (/quota|rate limit|RESOURCE_EXHAUSTED|429/i.test(message)) return "the Gemini quota is used up or rate limited; try again later";
  if (/not found on PATH|ENOENT/i.test(message)) return "agy is not installed on this computer";
  if (/timed out|timeout/i.test(message)) return `Gemini did not answer within ${DESCRIBE_TIMEOUT_SECONDS} seconds`;
  return message.replace(/\s+/g, " ").slice(0, 300);
}

/** Reads agy's `--output-format json` envelope: the reply text, or an error carrying agy's own message. */
export function agyReplyText(stdout: string): string {
  let envelope: unknown;
  try {
    envelope = JSON.parse(stdout);
  } catch {
    throw new Error(`agy did not print its JSON reply: ${stdout.trim().slice(0, 300) || "no output"}`);
  }
  const reply = (envelope && typeof envelope === "object" ? envelope : {}) as { status?: unknown; error?: unknown; response?: unknown; structured_output?: unknown };
  if (reply.status === "ERROR") throw new Error(typeof reply.error === "string" && reply.error.trim() ? reply.error : "agy reported an error without a message");
  if (reply.structured_output && typeof reply.structured_output === "object") return JSON.stringify(reply.structured_output);
  if (typeof reply.response === "string" && reply.response.trim()) return reply.response;
  throw new Error("agy returned an empty reply");
}

/** The words of a failed agy run: the message of its own JSON error envelope when it printed one, else its output. */
function agyFailureText(stdout: string, stderr: string, code: number | null): string {
  try {
    const envelope = JSON.parse(stdout) as { status?: unknown; error?: unknown } | null;
    if (envelope?.status === "ERROR" && typeof envelope.error === "string" && envelope.error.trim()) return envelope.error;
  } catch {
    // Plain text output has no envelope; fall through to the raw words.
  }
  return `agy exited with code ${code ?? "unknown"}: ${(stderr || stdout).trim()}`;
}

/** Runs agy once in `cwd` and resolves with its standard output; any failure rejects with agy's own words. */
function runAgy(args: readonly string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("agy", args, { cwd, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    // Stops agy and anything it started, so a hung run cannot outlive its time limit.
    const killGroup = () => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, (DESCRIBE_TIMEOUT_SECONDS + KILL_GRACE_SECONDS) * 1000);
    // Keeps at most MAX_OUTPUT_BYTES of one stream.
    const collect = (sofar: string, chunk: Buffer) => (sofar.length >= MAX_OUTPUT_BYTES ? sofar : sofar + chunk.toString("utf8"));
    child.stdout.on("data", (chunk: Buffer) => { stdout = collect(stdout, chunk); });
    child.stderr.on("data", (chunk: Buffer) => { stderr = collect(stderr, chunk); });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`agy timed out after ${DESCRIBE_TIMEOUT_SECONDS} seconds`));
      if (/print timeout after/i.test(`${stdout}\n${stderr}`)) return reject(new Error("agy timed out"));
      if (code === 0) resolve(stdout);
      else reject(new Error(agyFailureText(stdout, stderr, code)));
    });
  });
}

/** Builds the agy vision client for the asset vision model (or `model` when given). */
export function agyVisionClient(model?: string): VisionClient {
  const chosen = assetVisionModel(model);
  return {
    name: "agy",
    model: chosen,
    async describeSheet(sheet: VisionSheet, prompt: string): Promise<string> {
      if (sheet.jpeg[0] !== 0xff || sheet.jpeg[1] !== 0xd8) throw new Error("only a JPEG preview sheet may be sent");
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-asset-sheet-"));
      try {
        fs.writeFileSync(path.join(dir, "sheet.jpg"), sheet.jpeg);
        const args = [
          "-p", `${WORKSPACE_RULE}\n\n${prompt}`,
          "--model", chosen,
          "--print-timeout", `${DESCRIBE_TIMEOUT_SECONDS}s`,
          "--output-format", "json",
          "--sandbox",
          "--dangerously-skip-permissions",
        ];
        return agyReplyText(await runAgy(args, dir));
      } catch (error) {
        throw new Error(plainAgyError(error instanceof Error ? error.message : String(error), chosen));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
