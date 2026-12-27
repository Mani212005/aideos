/**
 * File Description: Recognises the words of cleaned Voice Booth takes in a child process, one take at a time, and keeps them with the take. It starts after a clean-up, so "Use for <film>" finds the words ready; a take someone waits for goes before takes nobody asked for.
 * Inputs and outputs: a take folder with master.wav -> words.json in that folder (the words and the SHA-256 of the master they were heard in), or the reason they could not be made.
 * Used by: backend/preview/voiceBoothRoutes.ts.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TranscribedWord } from "../../transcribe";
import { cliChild, probeAudioDurationSecAsync, runAsync, type BoothChild } from "./childRun";
import { localWhisperStatus } from "./localWhisper";

/** The words of one take, bound to the exact master they were heard in. */
export interface TakeWords {
  masterSha256: string;
  words: TranscribedWord[];
}

interface Recognition {
  takeDir: string;
  child: BoothChild;
  /** True once somebody waits for the words. */
  wanted: boolean;
  stop: AbortController;
  done: Promise<TakeWords>;
  resolve: (words: TakeWords) => void;
  reject: (reason: unknown) => void;
}

/** Longer than the 10 minutes localWhisper gives whisper-cli, so its own message is the one reported. */
const RECOGNITION_TIMEOUT_MS = 12 * 60_000;

/** Oldest first. */
const waiting: Recognition[] = [];
let running: Recognition | null = null;
let recording = false;

/** SHA-256 of a file's bytes. */
export function sha256File(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

// The words kept with a take, when they were heard in the master it has now.
function storedWords(takeDir: string): TakeWords | undefined {
  try {
    const stored = JSON.parse(fs.readFileSync(path.join(takeDir, "words.json"), "utf8")) as TakeWords;
    if (stored.words.length > 0 && stored.masterSha256 === sha256File(path.join(takeDir, "master.wav"))) return stored;
  } catch {
    // No words yet, or unreadable ones: they are made again.
  }
  return undefined;
}

// Hears one take in a child process, on a scratch copy so recognition files never land in the take folder.
async function recognise(job: Recognition): Promise<TakeWords> {
  const scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), "voice-booth-align-"));
  try {
    const copy = path.join(scratch, "take.wav");
    await fs.promises.copyFile(path.join(job.takeDir, "master.wav"), copy, fs.constants.COPYFILE_FICLONE);
    const masterSha256 = sha256File(copy);
    const duration = await probeAudioDurationSecAsync(copy);
    const stdout = await runAsync(job.child.program, [...job.child.prefixArgs, copy, "--duration", String(duration)],
      { timeoutMs: job.child.timeoutMs, signal: job.stop.signal, endWithServer: scratch }, "Word recognition");
    const answer = JSON.parse(stdout.slice(stdout.indexOf("{"))) as { words?: TranscribedWord[]; error?: string };
    if (!answer.words?.length) throw new Error(answer.error ?? "The recognizer heard no words in this take..");
    const result = { masterSha256, words: answer.words };
    const staging = path.join(job.takeDir, `words.json.${process.pid}.tmp`);
    try {
      fs.writeFileSync(staging, JSON.stringify(result));
      fs.renameSync(staging, path.join(job.takeDir, "words.json"));
    } catch (err) {
      // Whoever waits still gets the words; a later attach makes them again.
      console.warn(`[voice-booth] Could not keep the words of ${path.basename(job.takeDir)}: ${err instanceof Error ? err.message : String(err)}`);
      fs.rmSync(staging, { force: true });
    }
    return result;
  } finally {
    await fs.promises.rm(scratch, { recursive: true, force: true });
  }
}

// Runs the next recognition: first the ones somebody waits for, then the newest take, but none in the background while a new take is made.
function next(): void {
  const wanted = waiting.find((job) => job.wanted);
  if (running) {
    if (wanted && !running.wanted) running.stop.abort();
    return;
  }
  const job = wanted ?? (recording ? undefined : waiting[waiting.length - 1]);
  if (!job) return;
  waiting.splice(waiting.indexOf(job), 1);
  running = job;
  job.stop = new AbortController();
  void recognise(job)
    .then(job.resolve, (err: unknown) => {
      if (job.stop.signal.aborted) waiting.unshift(job);
      else job.reject(err);
    })
    .finally(() => {
      running = null;
      next();
    });
}

// The one recognition of a take: the running or waiting one, or a new one. Undefined when this machine has no recogniser.
function recognitionOf(takeDir: string, child?: BoothChild): Recognition | undefined {
  const current = running?.takeDir === takeDir ? running : waiting.find((job) => job.takeDir === takeDir);
  if (current) return current;
  if (!child) {
    const { binary, model } = localWhisperStatus();
    if (!binary || !model) return undefined;
  }
  const job = { takeDir, child: child ?? cliChild("voice-words", RECOGNITION_TIMEOUT_MS), wanted: false } as Recognition;
  job.done = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }));
  // A background failure has nobody to tell; an attach that waits still sees it.
  job.done.catch(() => {});
  waiting.push(job);
  return job;
}

/** Starts hearing a cleaned take in the background, and tells when its words are there. Never throws: an attach tries again and reports what is wrong. */
export function recogniseInBackground(takeDir: string, child?: BoothChild, heard: () => void = () => {}): void {
  recording = false;
  try {
    recognitionOf(takeDir, child)?.done.then(heard, () => {});
  } catch {
    // For example an unreadable AIDEOS_WHISPER_MODEL.
  }
  next();
}

/** Sets background recognition aside while a new take is recorded or cleaned, so it slows neither; it goes on after that clean-up. */
export function setRecognitionAside(): void {
  recording = true;
  if (running && !running.wanted) running.stop.abort();
}

/** The words of a take: the kept ones, the running recognition's, or a new recognition's. Undefined when this machine has no recogniser. */
export async function wordsOfTake(takeDir: string, child?: BoothChild): Promise<TakeWords | undefined> {
  const stored = storedWords(takeDir);
  if (stored) return stored;
  const job = recognitionOf(takeDir, child);
  if (!job) return undefined;
  job.wanted = true;
  next();
  return job.done;
}
