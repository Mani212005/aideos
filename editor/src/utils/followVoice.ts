/**
 * File Description: Follows a voice on this computer for the Voice Booth teleprompter: takes the last few seconds of the microphone stream that is already being recorded, sends them to the Studio's own server, and reports the words heard. No cloud speech service is used.
 * Inputs and outputs: the live microphone MediaStream -> one onReady call, onWords calls with the latest words, or one onFailure call; returns a function that stops it.
 * Used by: editor/src/components/VoiceBoothModal.tsx.
 */

import { answeredSentence } from "../state/ask";

const ROUTE = "/api/voice-booth/follow";
/** The recognizer reads 16 kHz audio. */
const SAMPLE_RATE = 16_000;
/** Samples one analyser holds (about 2 s); two in a row give a window of about 4 s. */
const HALF_WINDOW = 32_768;
/** Pause between two windows, so the recognizer never runs without a break. */
const REST_MS = 250;
/** Quieter than this (RMS) counts as nobody speaking, and nothing is sent. */
const SPEECH_RMS = 0.004;

/** Whether this Studio can follow a voice on its own machine, with the reason when it cannot. */
export interface FollowStatus {
  available: boolean;
  reason?: string;
}

/** Asks the Studio whether on-device following can run; any failure counts as not available. */
export async function readFollowStatus(): Promise<FollowStatus> {
  try {
    const response = await fetch(ROUTE);
    if (!response.ok) return { available: false };
    return (await response.json()) as FollowStatus;
  } catch {
    return { available: false };
  }
}

/** Loads the recognizer on the Studio's machine and resolves when it can listen; rejects with the reason when it cannot. */
export async function getReadyToFollow(signal?: AbortSignal): Promise<void> {
  const response = await fetch(ROUTE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ getReady: true }),
    signal,
  });
  if (response.ok) return;
  const answer = (await response.json().catch(() => ({}))) as { error?: string };
  throw new Error(answeredSentence(response.status, answer));
}

// Packs samples as a 16-bit mono WAV in base64.
function wavBase64(samples: Float32Array): string {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => [...value].forEach((char, i) => view.setUint8(at + i, char.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, i) => view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32_767), true));
  let binary = "";
  for (let at = 0; at < bytes.length; at += 8192) binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(binary);
}

/** Starts following the voice in a live microphone stream; `onReady` is called once it really listens. Call the returned function to stop. */
export function followVoiceOnDevice(stream: MediaStream, onReady: () => void, onWords: (words: string) => void, onFailure: (reason: string) => void): () => void {
  let stopped = false;
  let timer: number | undefined;
  const abort = new AbortController();
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  const source = context.createMediaStreamSource(stream);
  const latest = context.createAnalyser();
  const earlier = context.createAnalyser();
  latest.fftSize = HALF_WINDOW;
  earlier.fftSize = HALF_WINDOW;
  const delay = context.createDelay(HALF_WINDOW / SAMPLE_RATE);
  delay.delayTime.value = HALF_WINDOW / SAMPLE_RATE;
  source.connect(latest);
  source.connect(delay).connect(earlier);
  const samples = new Float32Array(HALF_WINDOW * 2);

  // Stops the loop, releases the audio graph and lets the Studio free the recognizer.
  const stop = () => {
    if (stopped) return;
    stopped = true;
    window.clearTimeout(timer);
    abort.abort();
    void context.close().catch(() => {});
    void fetch(ROUTE, { method: "DELETE", keepalive: true }).catch(() => {});
  };

  // Ends following after an error and says why, unless it was stopped on purpose.
  const fail = (error: unknown) => {
    if (stopped) return;
    stop();
    onFailure(error instanceof Error ? error.message : String(error));
  };

  // Sends the newest window when someone is speaking, then plans the next one.
  const listen = async () => {
    earlier.getFloatTimeDomainData(samples.subarray(0, HALF_WINDOW));
    latest.getFloatTimeDomainData(samples.subarray(HALF_WINDOW));
    const recent = samples.subarray(HALF_WINDOW);
    const rms = Math.sqrt(recent.reduce((sum, sample) => sum + sample * sample, 0) / recent.length);
    if (rms >= SPEECH_RMS) {
      try {
        const response = await fetch(ROUTE, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ audioBase64: wavBase64(samples) }),
          signal: abort.signal,
        });
        const answer = (await response.json()) as { text?: string; error?: string };
        if (stopped) return;
        if (!response.ok) throw new Error(answeredSentence(response.status, answer));
        if (answer.text) onWords(answer.text);
      } catch (error) {
        fail(error);
        return;
      }
    }
    timer = window.setTimeout(() => void listen(), REST_MS);
  };
  getReadyToFollow(abort.signal).then(() => {
    if (stopped) return;
    onReady();
    void listen();
  }, fail);
  return stop;
}
