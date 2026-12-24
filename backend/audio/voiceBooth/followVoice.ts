/**
 * File Description: Listens along on this machine while a Voice Booth take is recorded, so the teleprompter can follow the voice without a cloud service. It keeps the installed whisper-server running on a private local socket while audio keeps coming, and stops it when recording ends or no audio arrives for a while. The audio is passed on in memory and never written to disk.
 * Inputs and outputs: a short 16-bit WAV of the latest speech -> the words heard; the installed tools -> whether this can run here and why not.
 * Used by: backend/preview/voiceBoothRoutes.ts.
 */

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { localWhisperStatus } from "./localWhisper";

/** The server frees its memory (about 740 MB with the small model) after this long without audio. */
const IDLE_MS = 60_000;
/** The longest wait for the model to load, and for one answer. */
const READY_MS = 30_000;
const ANSWER_MS = 10_000;
/** Whisper's audio context for a window of up to 6 s (50 steps a second), which answers more than twice as fast as the full 30 s. */
const AUDIO_CONTEXT = 300;

interface Listener {
  child: ChildProcess;
  folder: string;
  socket: string;
  ready: Promise<void>;
}

let listener: Listener | null = null;
let idle: NodeJS.Timeout | undefined;

/** Whether the teleprompter can follow a voice on this machine, and the plain reason when it cannot. */
export function followVoiceStatus(): { available: boolean; reason?: string } {
  try {
    const { binary, model, reason } = localWhisperStatus("whisper-server");
    return binary && model ? { available: true } : { available: false, reason };
  } catch (error) {
    return { available: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Stops listening and frees the model's memory. */
export function stopFollowing(): void {
  clearTimeout(idle);
  const current = listener;
  listener = null;
  if (!current) return;
  current.child.kill("SIGKILL");
  fs.rmSync(current.folder, { recursive: true, force: true });
}

// Sends one request to the local whisper server and returns its status and body.
function ask(socketPath: string, options: http.RequestOptions, body: Buffer | undefined, timeoutMs: number): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const request = http.request({ socketPath, ...options }, (response) => {
      const parts: Buffer[] = [];
      response.on("data", (part: Buffer) => parts.push(part));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, text: Buffer.concat(parts).toString("utf8") }));
      response.on("error", reject);
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error("the local speech recognizer did not answer in time")));
    request.on("error", reject);
    request.end(body);
  });
}

// Waits until the server answers, or fails when its process ends first.
async function waitUntilReady(child: ChildProcess, socket: string): Promise<void> {
  let ended = false;
  child.once("exit", () => (ended = true));
  child.once("error", () => (ended = true));
  const deadline = Date.now() + READY_MS;
  while (Date.now() < deadline) {
    if (ended) throw new Error("the local speech recognizer stopped while starting");
    const answered = await ask(socket, { path: "/", method: "GET" }, undefined, 1000).then(() => true, () => false);
    if (answered) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the local speech recognizer did not start in time");
}

// Starts the server once and reuses it for every later window of the same take.
function startListening(): Listener {
  if (listener) return listener;
  const { binary, model, reason } = localWhisperStatus("whisper-server");
  if (!binary || !model) throw new Error(reason ?? "local speech recognition is not available");
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-follow-"));
  const socket = path.join(folder, "voice.sock");
  const child = spawn(binary, ["-m", model, "--host", socket, "-ac", String(AUDIO_CONTEXT), "-nt", "-sns", "-bs", "1"], { stdio: "ignore" });
  const started: Listener = { child, folder, socket, ready: waitUntilReady(child, socket) };
  listener = started;
  child.once("exit", () => {
    if (listener === started) stopFollowing();
  });
  return started;
}

// The studio must never leave the recognizer running behind it.
process.once("exit", stopFollowing);

/** Loads the recognizer and returns once it can answer, so a take does not start with a deaf teleprompter. */
export async function getReadyToFollow(): Promise<void> {
  await readyListener();
}

// The running recognizer, started when needed and ready to answer; every use restarts the idle clock.
async function readyListener(): Promise<Listener> {
  const current = startListening();
  clearTimeout(idle);
  idle = setTimeout(stopFollowing, IDLE_MS);
  idle.unref();
  try {
    await current.ready;
  } catch (error) {
    if (listener === current) stopFollowing();
    throw error;
  }
  return current;
}

/** The words in one short WAV, heard on this machine. */
export async function hearVoice(wav: Buffer): Promise<string> {
  const current = await readyListener();
  const boundary = "aideos-voice";
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="response_format"\r\n\r\njson\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice.wav"\r\nContent-Type: audio/wav\r\n\r\n`),
    wav,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const answer = await ask(current.socket, {
    path: "/inference",
    method: "POST",
    headers: { "Content-Type": `multipart/form-data; boundary=${boundary}`, "Content-Length": body.length },
  }, body, ANSWER_MS);
  const text = answer.status === 200 ? (JSON.parse(answer.text) as { text?: unknown }).text : undefined;
  if (typeof text !== "string") throw new Error(`the local speech recognizer answered ${answer.status} without words`);
  return text.replace(/\s+/g, " ").trim();
}
