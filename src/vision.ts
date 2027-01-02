/**
 * File Description: The owner's vision of one film: the few questions asked before anything is planned, and what a complete
 * answer looks like. Every place that asks (the Studio start box, `aideos vision`, the MCP tool and the message of a
 * refused run) reads its questions from here.
 * Inputs and outputs: raw answers -> checked VisionAnswers, or an error that names each open question; answers -> plain text.
 * Used by: backend/vision/{store,cli}.ts, backend/mcp/visionTools.ts, backend/filmContext.ts, backend/server/routes/projects.ts, editor/src/components/shell/StartConversation.tsx.
 */

import { z } from "zod";

/** Who speaks, as the owner says it. */
export const VOICE_ANSWERS = {
  "own-recording": "I will record it myself",
  "cloned-voice": "My cloned voice",
  "other-voice": "Another computer voice",
  "no-voice": "No voice",
} as const;
export type VoiceAnswer = keyof typeof VOICE_ANSWERS;

/** The channel answer of a film that belongs to no channel. */
export const NO_CHANNEL = "none";

/** What is written down when the owner leaves a question to the agent. */
export const YOU_DECIDE = "You decide";

export interface VisionQuestion {
  ask: string;
  /** What a useful answer holds. */
  hint: string;
  /** The owner answers this one for every film: "You decide" is not accepted. */
  ownerOnly?: boolean;
}

/** The questions in the order they are asked. All of them fit in one message. */
export const VISION_QUESTIONS = {
  channel: { ask: "Which channel is it for?", hint: `a channel name, or "${NO_CHANNEL}"`, ownerOnly: true },
  voice: { ask: "Whose voice tells it?", hint: Object.entries(VOICE_ANSWERS).map(([id, label]) => `${id} (${label})`).join(", "), ownerOnly: true },
  feeling: { ask: "What should viewers feel, and do afterwards?", hint: "one feeling and one action" },
  audience: { ask: "Who is it for?", hint: "their age, what they know" },
  style: { ask: "Which style do you want?", hint: "what you love or hate, links, pictures" },
  music: { ask: "What music?", hint: "a mood, a song, or none" },
  shape: { ask: "How long, and wide or tall?", hint: "60 seconds, tall" },
  extra: { ask: "Anything else this film needs?", hint: "a name, a place, a joke, a date" },
} as const satisfies Record<string, VisionQuestion>;
export type VisionQuestionId = keyof typeof VISION_QUESTIONS;
export const VISION_QUESTION_IDS = Object.keys(VISION_QUESTIONS) as VisionQuestionId[];

/** What the owner may say about the ground. `any` takes an earlier `plain` back. */
export const GROUND_WISHES = ["plain", "any"] as const;
/** Tells an agent when to save it. */
export const GROUND_WISH = 'Only if the owner asks for a plain ground, save ground "plain" too';

/** The most characters in one answer. */
export const MAX_ANSWER_CHARS = 2000;

const answer = z.string().trim().min(1).max(MAX_ANSWER_CHARS);

const voiceEnum = z.enum(Object.keys(VOICE_ANSWERS) as [VoiceAnswer, ...VoiceAnswer[]]);

export const visionAnswersSchema = z.strictObject({
  channel: answer,
  voice: voiceEnum,
  /** Not a separate question: saved when Tall and Wide have different voices so each shape keeps its own voice. */
  shortVoice: voiceEnum.optional(),
  feeling: answer, audience: answer, style: answer, music: answer, shape: answer, extra: answer,
  /** Not a question: saved when the owner brings it up. */
  ground: z.enum(GROUND_WISHES).optional(),
} satisfies Record<VisionQuestionId | "ground" | "shortVoice", z.ZodType>);
export type VisionAnswers = z.infer<typeof visionAnswersSchema>;

/** The voice the owner chose for one shape ("long" or "reel"). */
export function voiceForShape(
  answers: Pick<VisionAnswers, "voice" | "shortVoice"> | undefined,
  shape: "long" | "reel" = "long",
): VoiceAnswer | undefined {
  if (!answers) return undefined;
  return shape === "reel" && answers.shortVoice ? answers.shortVoice : answers.voice;
}

/** The one format the owner's answer about the shape asks for, or undefined when it names both or neither. */
export function askedFormat({ shape }: Pick<VisionAnswers, "shape">): "long" | "reel" | undefined {
  const tall = /\b(tall|vertical|portrait|upright|9:16|shorts|reels?)\b/i.test(shape), wide = /\b(wide|horizontal|landscape|16:9)\b/i.test(shape);
  return tall === wide ? undefined : tall ? "reel" : "long";
}

// Lists questions as one numbered message, so the owner can answer them in one go.
export function questionList(ids: readonly VisionQuestionId[] = VISION_QUESTION_IDS): string {
  return ids.map((id, index) => {
    const question: VisionQuestion = VISION_QUESTIONS[id];
    return `${index + 1}. ${question.ask} (${id}: ${question.hint})${question.ownerOnly ? ' Needs a real answer, not "you decide".' : ""}`;
  }).join("\n");
}

// Checks a full set of answers. The error lists only the questions that are still open.
export function parseVisionAnswers(input: unknown): VisionAnswers {
  const result = visionAnswersSchema.safeParse(input);
  if (result.success) return result.data;
  const tooLong = result.error.issues.find((issue) => issue.code === "too_big");
  if (tooLong) throw new Error(`The answer to "${VISION_QUESTIONS[tooLong.path[0] as VisionQuestionId].ask}" is longer than ${MAX_ANSWER_CHARS} characters. Shorten it; long notes belong in the script.`);
  const problems = new Set(result.error.issues.flatMap((issue) => issue.code === "unrecognized_keys" ? issue.keys : [String(issue.path[0])]));
  const unknown = [...problems].filter((id) => !(id in VISION_QUESTIONS));
  if (unknown.length) throw new Error(`Not a vision question: ${unknown.join(", ")}. The questions are: ${VISION_QUESTION_IDS.join(", ")}.`);
  throw new Error(`Ask the owner these questions, then save the answers in the owner's own words. Where the owner leaves it to you, write "${YOU_DECIDE}".\n${
    questionList(VISION_QUESTION_IDS.filter((id) => problems.has(id)))}`);
}

// Writes answers as a plain list, for people and for the briefs agents read.
export function visionText(answers: VisionAnswers): string {
  return [
    ...VISION_QUESTION_IDS.map((id) => `- ${VISION_QUESTIONS[id].ask} ${id === "voice" ? VOICE_ANSWERS[answers.voice] : answers[id]}`),
    ...(answers.shortVoice && answers.shortVoice !== answers.voice ? [`- Voice for the tall Short: ${VOICE_ANSWERS[answers.shortVoice]}`] : []),
    ...(answers.ground === "plain" ? ["- The ground: plain, the owner asked for it."] : []),
  ].join("\n");
}
