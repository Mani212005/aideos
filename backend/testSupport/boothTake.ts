/**
 * File Description: A finished Voice Booth take made up for journeys: a tone for every word of the given lines, with the word times a recognizer would give.
 * Inputs and outputs: a film's package folder, a take id, lines and a tone -> master.wav and take.json in the take's folder, plus the audio and the word times.
 * Used by: backend/journeys/own_voice.journey.ts, backend/journeys/chat_spoken_words.journey.ts, backend/filmRetime.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { encodeWav } from "../pcm";

const RATE = 48000;

/**
 * Records made-up lines as a finished Booth take: each word is a 0.45 s tone, words start 0.5 s apart, lines 0.6 s more,
 * after a 0.3 s lead. Writes master.wav and take.json and returns the audio and the word times.
 */
export function boothTake(packageDir: string, takeId: string, lines: string[], hz: number) {
  const words: Array<{ word: string; start: number; end: number }> = [];
  let clock = 0.3;
  for (const line of lines) {
    for (const word of line.split(" ")) {
      words.push({ word, start: clock, end: clock + 0.45 });
      clock += 0.5;
    }
    clock += 0.6;
  }
  const samples = new Float32Array(Math.round(clock * RATE));
  for (const { start, end } of words) for (let i = Math.round(start * RATE); i < end * RATE; i += 1) samples[i] = 0.2 * Math.sin((2 * Math.PI * hz * i) / RATE);
  const dir = path.join(packageDir, "voice-booth", "takes", takeId);
  fs.mkdirSync(dir, { recursive: true });
  const master = encodeWav(samples, RATE);
  fs.writeFileSync(path.join(dir, "master.wav"), master);
  fs.writeFileSync(path.join(dir, "take.json"), JSON.stringify({ takeId, source: "recording" }));
  return { dir, master, words };
}
