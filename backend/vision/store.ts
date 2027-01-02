/**
 * File Description: Keeps the owner's vision with its film (videos/<slug>/vision.json), stops a new film that has none, and
 * holds a run to the voice the owner chose.
 * Inputs and outputs: film slug and answers -> saved record; film slug -> the record, or an error with the questions to ask.
 * Used by: backend/vision/cli.ts, backend/mcp/visionTools.ts, backend/filmContext.ts, backend/pipeline/{run,director}.ts,
 * backend/cli.ts (produce), backend/filmApproval/record.ts, backend/server/routes/projects.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { NO_CHANNEL, VISION_QUESTIONS, VOICE_ANSWERS, YOU_DECIDE, parseVisionAnswers, questionList, visionAnswersSchema, voiceForShape, type VisionAnswers } from "../../src/vision";
import { listChannelProfiles } from "../channels/store";
import { writeJsonAtomic } from "../fsAtomic";
import { errorMessage, isFileNotFound } from "../fsErrors";
import { FILM_ID, hasFilm, packageDir } from "../pipeline/filmStore";
import { ProductionError } from "../pipeline/types";
import type { TtsBackendName } from "../tts";

/** Who wrote the answers down. The owner reads them back when approving the film. */
export const VISION_WRITERS = ["the owner in the Studio", "the owner in the terminal", "an agent"] as const;

const recordSchema = z.strictObject({
  schema: z.literal("aideos.vision/1"),
  film: z.string(),
  answers: visionAnswersSchema,
  writtenBy: z.enum(VISION_WRITERS),
  at: z.iso.datetime(),
});
export type FilmVision = z.infer<typeof recordSchema>;

// Locates the record in the writable film package.
export function visionPath(slug: string): string {
  return path.join(packageDir(slug), "vision.json");
}

// Reads a film's vision, or undefined when nobody asked yet.
export function readVision(slug: string): FilmVision | undefined {
  const file = visionPath(slug);
  try {
    const record = recordSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
    if (record.film !== slug) throw new Error(`it belongs to film "${record.film}"`);
    return record;
  } catch (error) {
    if (isFileNotFound(error)) return undefined;
    throw new Error(`Cannot use the vision of "${slug}" at ${file}: ${errorMessage(error)}`, { cause: error });
  }
}

// Checks answers against the questions and the channels that exist.
export function checkVision(answers: unknown): VisionAnswers {
  const checked = parseVisionAnswers(answers);
  const channels = listChannelProfiles().map((profile) => profile.slug);
  if (checked.channel !== NO_CHANNEL && !channels.includes(checked.channel)) {
    throw new Error(`"${checked.channel}" is not a channel. ${VISION_QUESTIONS.channel.ask} The owner picks one: ${[...channels, NO_CHANNEL].join(", ")}.`);
  }
  return checked;
}

// Saves the vision. Answers given now replace the saved ones; the others are kept.
export function saveVision(slug: string, answers: Partial<Record<keyof VisionAnswers, string>>, writtenBy: FilmVision["writtenBy"]): FilmVision {
  if (!FILM_ID.test(slug)) throw new Error(`"${slug}" is not a film name (lowercase letters, digits and dashes).`);
  const record: FilmVision = {
    schema: "aideos.vision/1", film: slug, answers: checkVision({ ...readVision(slug)?.answers, ...answers }), writtenBy, at: new Date().toISOString(),
  };
  writeJsonAtomic(visionPath(slug), record);
  return record;
}

// Stops a new film until the owner was asked. A film made before the vision step existed goes on without one.
export function requireVision(slug: string): FilmVision | undefined {
  const vision = readVision(slug);
  const startedBefore = hasFilm(slug) || fs.existsSync(path.join(packageDir(slug), "run-state.json"));
  if (vision || startedBefore) return vision;
  throw new ProductionError("intake", `needs_vision: nobody asked the owner what "${slug}" should be, so it cannot start. ` +
    `Ask the owner these questions in one message:\n${questionList()}\n` +
    `Then save the answers in the owner's own words, with "${YOU_DECIDE}" where the owner leaves it to you: aideos vision ${slug} --channel <answer> --voice <answer> ... (or the MCP tool aideos_save_vision). Then start again.`);
}

/** A synthesizer and one of its voices. A voice id means nothing to another synthesizer. */
interface Speaker {
  backend?: TtsBackendName;
  voice?: string;
}

/** What a run asks for: the voice it names, its channel's voice, and whether its shots are timed without a voice. */
export interface VoiceRequest {
  named: Speaker;
  fromChannel: Speaker;
  silent: boolean;
  /** Which shape this run is speaking ("long" by default, "reel" for the tall Short). */
  shape?: "long" | "reel";
}

// Returns the voice that fits the owner's answer, or refuses a run that would use another one.
export function voiceForVision(vision: FilmVision | undefined, { named, fromChannel, silent, shape = "long" }: VoiceRequest): Speaker & { notice?: string } {
  const refuse = (problem: string) => new ProductionError("intake", `The owner's answer about the voice does not fit this run: ${problem} If the owner changed their mind, save it: aideos vision ${vision?.film} --voice <answer>.`);
  // The channel's voice belongs to the channel's synthesizer.
  const speaker = (backend = named.backend ?? fromChannel.backend): Speaker =>
    ({ backend, voice: named.voice ?? (backend === fromChannel.backend ? fromChannel.voice : undefined) });
  const wanted = voiceForShape(vision?.answers, shape);
  if (!wanted) return speaker();
  if (silent !== (wanted === "no-voice")) {
    throw refuse(silent
      ? `they chose "${VOICE_ANSWERS[wanted]}", but its shots are timed without a voice.`
      : 'they chose no voice. Set voice "off" and a timeSource of shots in the production controls (aideos toolbox voice/none).');
  }
  switch (wanted) {
    case "no-voice":
      return {};
    case "cloned-voice":
      if (named.backend && named.backend !== "vcd") throw refuse(`they chose their cloned voice, not "${named.backend}". Leave --tts out.`);
      return speaker("vcd");
    case "other-voice": {
      const other = speaker();
      if (!other.backend || other.backend === "vcd") throw refuse("they chose another computer voice. Name it with --tts kokoro or say.");
      return other;
    }
    case "own-recording":
      return { ...speaker(), notice: "The owner will record the voice. Until they press Use for this film in the Studio's Voice Booth, any voice in this film only holds its place." };
  }
}
