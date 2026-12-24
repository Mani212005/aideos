/**
 * File Description: Measures the voice, music and effects stems of a finished mix and answers the export gate's sound questions: does the voice sound here, is an effect heard here, is there an impact. Levels are taken above 150 Hz, which is what a phone speaker plays.
 * Inputs and outputs: a canvas film mixed by the native mixer, or three stem files -> level windows; level windows -> yes or no answers.
 * Used by: backend/exportGate/facts.ts, backend/exportGate/gate.ts.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Film } from "../../src/dl/schema";
import type { DeliveryFormat } from "../../src/dl/delivery";
import { levels, mixStemNatively, nativeStemBlocker, type Stem } from "../review/music";
import { GATE_RULES } from "./rules";

const RULES = GATE_RULES.sound;
const SAMPLE_RATE = 48_000;

/** The three stems of one mix as RMS levels in dB, one per 50 ms window from 0 s. */
export interface StemLevels {
  voiceDb: number[];
  musicDb: number[];
  effectsDb: number[];
}

/** Stem files of one render, at the levels they have in the mix. */
export interface StemFiles {
  voice: string;
  music: string;
  effects: string;
}

// Measures three stem files.
export async function measureStemFiles(files: StemFiles): Promise<StemLevels> {
  const read = (file: string) => levels(file, Math.round(SAMPLE_RATE * RULES.windowSec), { highpassHz: RULES.highpassHz });
  return { voiceDb: await read(files.voice), musicDb: await read(files.music), effectsDb: await read(files.effects) };
}

// Mixes a canvas film's stems with the mixer its export uses and measures them; returns the reason when that cannot run.
export async function measureFilmStems(film: Film, format: DeliveryFormat, onProgress?: (message: string) => void): Promise<StemLevels | { unavailable: string }> {
  const blocker = nativeStemBlocker(film, format);
  if (blocker) return { unavailable: blocker };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-gate-stems-"));
  try {
    const files = {} as Record<Stem, string>;
    for (const stem of ["narration", "music", "effects"] as const) {
      onProgress?.(`mixing the ${format} ${stem} stem`);
      files[stem] = path.join(work, `${stem}.wav`);
      await mixStemNatively(film, format, stem, files[stem], work);
    }
    return await measureStemFiles({ voice: files.narration, music: files.music, effects: files.effects });
  } catch (error) {
    return { unavailable: error instanceof Error ? error.message.slice(-600) : String(error) };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

// Returns the window index that holds a time.
function windowAt(timeSec: number): number {
  return Math.max(0, Math.floor(timeSec / RULES.windowSec + 1e-6));
}

// Returns the narration's usual level: the median of the windows in which the voice sounds, or null for a silent voice.
export function voiceLevel(sound: StemLevels): number | null {
  const sounding = sound.voiceDb.filter((db) => db > RULES.silenceDb + 15).sort((a, b) => a - b);
  return sounding.length ? sounding[Math.floor(sounding.length / 2)] : null;
}

// Returns the share of a time span in which the voice sounds.
export function voicedShare(sound: StemLevels, startSec: number, endSec: number): number {
  const windows = sound.voiceDb.slice(windowAt(startSec), Math.max(windowAt(startSec) + 1, windowAt(endSec)));
  return windows.length ? windows.filter((db) => db > RULES.silenceDb + 15).length / windows.length : 0;
}

// Returns the level of the voice and music together in one window.
function restLevel(sound: StemLevels, index: number): number {
  return 10 * Math.log10(10 ** ((sound.voiceDb[index] ?? -120) / 10) + 10 ** ((sound.musicDb[index] ?? -120) / 10));
}

// Whether a viewer hears an effect in one window: near enough to what plays at that instant and to the narration's usual level.
function heardIn(sound: StemLevels, index: number, voiceDb: number): boolean {
  const effect = sound.effectsDb[index] ?? -Infinity;
  return effect >= restLevel(sound, index) - RULES.maxUnderMixDb && effect >= voiceDb - RULES.maxUnderVoiceDb;
}

// Whether an effect is heard around a visual event.
export function effectHeardAt(sound: StemLevels, timeSec: number): boolean {
  const voice = voiceLevel(sound) ?? -20;
  for (let index = windowAt(timeSec - RULES.leadSec); index <= windowAt(timeSec + RULES.lagSec); index++) if (heardIn(sound, index, voice)) return true;
  return false;
}

// Finds the first impact inside a span: a sound that jumps up fast, is heard, and is nearly as loud as the narration.
export function findImpact(sound: StemLevels, startSec: number, endSec: number): number | null {
  const voice = voiceLevel(sound) ?? -20;
  const back = Math.round(RULES.impactRiseSec / RULES.windowSec);
  for (let index = windowAt(startSec); index < windowAt(endSec); index++) {
    const level = sound.effectsDb[index] ?? -Infinity;
    if (level < voice - RULES.impactMaxUnderVoiceDb || !heardIn(sound, index, voice)) continue;
    const before = index === 0 ? -Infinity : Math.min(...sound.effectsDb.slice(Math.max(0, index - back), index));
    if (level - before >= RULES.impactRiseDb) return index * RULES.windowSec;
  }
  return null;
}

// Whether a stem sounds at all.
export function stemSounds(levelsDb: number[]): boolean {
  return levelsDb.some((db) => db > RULES.silenceDb);
}
