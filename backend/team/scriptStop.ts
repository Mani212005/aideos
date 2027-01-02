/**
 * File Description: What the owner's yes to a script means at this moment: which words it belongs to, and what is missing before the team may go on. The team never makes a voice; the owner reads the words and starts it, or records it.
 * Inputs and outputs: a film -> the mark of its script, whether the voice says it, and what the owner does first.
 * Used by: backend/team/teamRunner.ts, backend/server/routes/scripts.ts.
 */

import { recordedTakes } from "../audio/voiceBooth/recordedTakes";
import { readScriptText } from "../narrationLog";
import { linesToRecord, ownVoiceState } from "../ownVoice";
import { packageDir, readPackageFilm, readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { readReelFilm } from "../reelCut/store";
import { isDesigned } from "../scriptToFilm";
import { hasVoice, unspokenLines } from "../spokenLine";
import { scriptLines } from "../storyScript";
import { readVision } from "../vision/store";
import { narratorForShape, voiceOffForShape, withoutVoice } from "../../src/dl/productionControls";
import { voiceForShape } from "../../src/vision";
import type { Film } from "../../src/dl/schema";
import type { ScriptStop } from "./types";
import { sha256Hex } from "../sha256";

/** What the owner is asked, by what has to come before the yes. */
const QUESTION: Record<ScriptStop["needs"], string> = {
  voice: "The script is ready. Read it, and make the voice when you like the words; then the team goes on. Or say what should change.",
  recording: "The script is ready. Your own voice speaks this film, so please record these lines; then the team goes on. Or say what should change.",
  nothing: "The script is ready. Shall the team go on with it, or what should change?",
};
const WIDE_WAITS = "Your Short has its voice. The wide film waits for your recording of its lines; then the team makes it.";
const RECORDED = "You have recorded this film. Take your recording, and the team goes on with it.";
const RAW_RECORDED = "Your recording is saved, not processed yet. Listen to it below and choose Use this take or Record again.";
const OFFERED = "New words wait in the chat, each with its own button. When you have decided, shall the team go on, or what should change?";

/** The mark of the words of a script. The page that shows them carries it back with the owner's yes. */
export function scriptMark(script: string): string {
  return sha256Hex(script).slice(0, 16);
}

// True when the owner chose "No voice" and the film was given none since. Films started before the Studio marked them say it only here.
function askedForNoVoice(filmId: string, film: Film): boolean {
  return !film.voiceover?.src && readVision(filmId)?.answers.voice === "no-voice";
}

/** Marks a film as voiceless when its owner asked for no voice and it does not say so yet. */
export function markVoiceless(filmId: string): void {
  const stored = readStoredFilm(filmId);
  if (!stored || stored.film.production?.voice === "off" || !askedForNoVoice(filmId, stored.film)) return;
  writeFilm(filmId, withoutVoice(stored.film), { owner: false, baseRev: stored.rev });
}

/**
 * Looks how the script of a film stands now, for the wish that makes one shape of it; without one, for the film itself. A film
 * wanted in both shapes never goes on to its wide film on the Short's voice alone, and honors each shape's own chosen voice.
 */
export function scriptStop(filmId: string, shape: "long" | "reel" = "long"): ScriptStop {
  const pkgDir = packageDir(filmId), film = readPackageFilm(filmId), script = readScriptText(pkgDir);
  const rev = scriptMark(script);
  const hasDesign = film !== null && isDesigned(film);
  const visionAnswers = readVision(filmId)?.answers;
  // Without a film there is only an idea.
  if (!film) return { rev, needs: "nothing", hasDesign, spoken: false };
  const waiting = recordedTakes(pkgDir);
  const reelFilm = readReelFilm(filmId);
  const shortOnly = film.production?.formats?.length === 1 && film.production.formats[0] === "reel";
  const effectiveShape: "long" | "reel" = shortOnly ? "reel" : shape;
  const shapeVoice = voiceForShape(visionAnswers, effectiveShape);
  const shapeNarrator = narratorForShape(film.production, effectiveShape);

  // A Short-only film stores its primary voice on root film.json (when a wide-style take or voice was attached) or reel/film.json.
  if (shortOnly) {
    const shortHasDesign = hasDesign || Boolean(reelFilm && isDesigned(reelFilm));
    const hasRootVoice = hasVoice(filmId);
    const hasReelVoice = Boolean(reelFilm?.voiceover?.src);
    if (film.production?.voice === "off" || voiceOffForShape(film.production, "reel") || (!hasRootVoice && !hasReelVoice && shapeVoice === "no-voice")) {
      return { rev, needs: "nothing", hasDesign: shortHasDesign, spoken: false };
    }
    const unspoken = hasRootVoice ? unspokenLines(filmId) : [];
    const rootSpoken = hasRootVoice && unspoken.length === 0;
    const shortOwn = ownVoiceState(pkgDir, "short") !== null;
    const rootOwn = ownVoiceState(pkgDir) !== null;
    const takes = waiting.length ? { takes: waiting } : {};
    if (shapeNarrator === "owner" || shapeVoice === "own-recording" || shortOwn || rootOwn) {
      if (hasReelVoice && shortOwn) return { rev, needs: "nothing", hasDesign: shortHasDesign, spoken: true };
      const lines = linesToRecord(pkgDir, scriptLines(script)).map(({ text }) => text);
      if (rootSpoken && lines.length === 0) return { rev, needs: "nothing", hasDesign: shortHasDesign, spoken: true };
      return { rev, needs: "recording", hasDesign: shortHasDesign, spoken: rootSpoken, ...(lines.length ? { lines } : {}), ...takes };
    }
    if (hasReelVoice || rootSpoken) return { rev, needs: "nothing", hasDesign: shortHasDesign, spoken: true };
    return { rev, needs: "voice", hasDesign: shortHasDesign, spoken: false, ...(unspoken.length ? { lines: unspoken } : {}), ...takes };
  }

  // The Short of a both-shapes film always uses reel/film.json and its own Short voice setting, never wide voiceover.
  if (effectiveShape === "reel") {
    const shortHasDesign = Boolean(reelFilm && isDesigned(reelFilm));
    if (voiceOffForShape(film.production, "reel") || (!reelFilm?.voiceover?.src && shapeVoice === "no-voice")) {
      return { rev, needs: "nothing", hasDesign: shortHasDesign, spoken: false };
    }
    const shortVoiced = Boolean(reelFilm?.voiceover?.src);
    const shortOwn = ownVoiceState(pkgDir, "short") !== null;
    const shortTakes = waiting.filter(({ id }) => id.startsWith("short-"));
    const shortTakesObj = shortTakes.length ? { takes: shortTakes } : {};
    if (shapeNarrator === "owner" || shapeVoice === "own-recording" || shortOwn) {
      if (shortVoiced && shortOwn) return { rev, needs: "nothing", hasDesign: shortHasDesign, spoken: true };
      const lines = scriptLines(script);
      return { rev, needs: "recording", hasDesign: shortHasDesign, spoken: false, ...(lines.length ? { lines } : {}), ...shortTakesObj };
    }
    if (shortVoiced) return { rev, needs: "nothing", hasDesign: shortHasDesign, spoken: true };
    return { rev, needs: "voice", hasDesign: shortHasDesign, spoken: false, ...shortTakesObj };
  }

  // Wide shape ("long")
  if (film.production?.voice === "off" || askedForNoVoice(filmId, film)) return { rev, needs: "nothing", hasDesign, spoken: false };
  const shortRecorded = Boolean(reelFilm?.voiceover?.src) && ownVoiceState(pkgDir, "short") !== null;
  const voiced = hasVoice(filmId), unspoken = voiced ? unspokenLines(filmId) : [], spoken = voiced && unspoken.length === 0;
  // The Short's recordings are no help to a wide film once the Short has its voice.
  const wide = shortRecorded ? (waiting.filter(({ id }) => !id.startsWith("short-"))) : waiting;
  const takes = wide.length ? { takes: wide } : {};
  const wideChosenNonOwner = film.production?.narrator === "cloned" || film.production?.narrator === "other";
  const wideWantsOwner =
    shapeNarrator === "owner" ||
    shapeVoice === "own-recording" ||
    ownVoiceState(pkgDir) !== null ||
    (!wideChosenNonOwner && ownVoiceState(pkgDir, "short") !== null);
  if (wideWantsOwner) {
    const lines = linesToRecord(pkgDir, scriptLines(script)).map(({ text }) => text);
    const chosen = film.production?.narrator !== "owner" && !ownVoiceState(pkgDir);
    if (spoken && (chosen || lines.length === 0)) return { rev, needs: "nothing", hasDesign, spoken };
    return { rev, needs: "recording", hasDesign, spoken, ...(lines.length ? { lines } : {}), ...takes, ...(shortRecorded ? { shortSpoken: true as const } : {}) };
  }
  return spoken ? { rev, needs: "nothing", hasDesign, spoken } : { rev, needs: "voice", hasDesign, spoken, ...(unspoken.length ? { lines: unspoken } : {}), ...takes };
}

/** The question that belongs to it. */
export function scriptQuestion({ needs, spoken, takes, shortSpoken }: ScriptStop): string {
  if (takes) return takes[0]?.raw ? RAW_RECORDED : RECORDED;
  if (shortSpoken) return WIDE_WAITS;
  return needs === "nothing" && spoken ? OFFERED : QUESTION[needs];
}

/** What a Lead has to know about recordings that wait, so it never asks for what is there already; empty when none do. */
export function recordingsNote(filmId: string, shape?: "long" | "reel"): string {
  const { takes } = scriptStop(filmId, shape);
  if (!takes) return "";
  const list = takes.map(({ at, sec, heard, raw }) => `- ${new Date(at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}, ${sec} seconds${raw ? ", raw take waiting for owner approval before processing" : heard ? `, begins "${heard}"` : ""}`).join("\n");
  return `The owner has recorded this film already. These recordings are here and no voice of the film uses them yet, newest first:\n${list}\nNever ask them to record again, and do not have the words written again unless they ask for other words. When you end your turn, the Studio shows them these recordings in this conversation with a button that takes one; you are called again when the film speaks with it. Until then nobody draws or moves anything.`;
}

/** Why the owner's yes cannot count, in a sentence, or null when it does. `asked` is what the owner was shown, `read` the mark of the words they said yes to. */
export function refuseYes(asked: ScriptStop, now: ScriptStop, read: string | undefined): string | null {
  // In a film that is spoken already, only the owner's own buttons change the words.
  const ownDecision = asked.needs === "nothing" && asked.spoken && now.spoken;
  if (read !== now.rev && !ownDecision) return "The words changed since you read them. Please read them again.";
  if (now.needs === "voice") return now.lines ? `The voice of this film does not say this yet: ${named(now.lines)}. Make the voice again, then the team goes on.` : "This film has no voice yet. Make the voice first, then the team goes on.";
  if (now.needs === "recording") return `Your recording does not say this yet: ${named(now.lines ?? [])}. Record it first, then the team goes on.`;
  return null;
}

// Names lines in a sentence, the long ones cut.
function named(lines: string[]): string {
  const some = lines.slice(0, 3).map((line) => `"${line.length > 90 ? `${line.slice(0, 87).trimEnd()}...` : line}"`).join(", ");
  return lines.length > 3 ? `${some} and ${lines.length - 3} more` : some;
}
