/**
 * File Description: Defines the 12-criterion good-video quality rubric, gate classifications,
 * structured JSON schemas, prompt templates, and timestamp evidence validation for Gemini review.
 * It also holds the prompt block of the supplemental, report-only retention check (criterion 17), which sits beside the 12 criteria and never changes their scores or the verdict.
 * Inputs and outputs: criterion definitions -> structured rubric schema, prompt text, and weights.
 * Used by: backend/geminiReview/geminiReview.ts, backend/geminiReview/retentionCheck.ts.
 */

import type { CriterionEvaluation } from "./types";
import { HOUSE_PACE } from "../../src/dl/pacingProfile";

export interface RubricCriterionDefinition {
  name: string;
  title: string;
  isGate: boolean;
  description: string;
  passTarget: string;
}

export const RUBRIC_CRITERIA: RubricCriterionDefinition[] = [
  {
    name: "persistent_stage",
    title: "One persistent stage",
    isGate: true,
    description:
      "One unified visual stage. Elements persist across beat boundaries rather than being wiped clean. Stage-clears must be <= 1 per 30s. No jump cuts between disconnected static layouts.",
    passTarget: "Stage-clears <= 1 per 30s; layout continuity maintained across beats",
  },
  {
    name: "carry_over_transformation",
    title: "Carry-over with transformation",
    isGate: false,
    description:
      "Elements carry over between beats and visibly change position, scale, shape, or role (e.g. points tilt into 3D layers, query drops layer to layer, graph slides and transforms into a pipeline card).",
    passTarget: `At least 1 transforming carry-over event per ${HOUSE_PACE.carryOverPerSec}s`,
  },
  {
    name: "visible_cause_effect",
    title: "Visible cause and effect",
    isGate: false,
    description:
      "Every narrated mechanism or action verb is paired with an animation starting within 0.4s of the spoken keyword that visibly moves or transforms the named object. A character performance may begin its anticipation earlier; its decisive moment (for a catch, the hand meeting the object) must land on the spoken keyword and its result must stay visible afterwards.",
    passTarget: "Animations directly depict the spoken action keywords in real time",
  },
  {
    name: "camera_purpose",
    title: "Camera that does something",
    isGate: true,
    description:
      `Purposeful camera movement (pan, zoom, tilt, payoff pull-back) with at least 1 move per ${HOUSE_PACE.cameraMovePerSec}s. Every move must change what is framed; no aimless drift or frantically fast pans (>20% width/sec).`,
    passTarget: `Purposeful framing changes >= 1 per ${HOUSE_PACE.cameraMovePerSec}s; smooth cinematic motion`,
  },
  {
    name: "bottom_captions",
    title: "Captions at placed position (default bottom)",
    isGate: true,
    description:
      "Burned-in captions located at the owner-declared card position (default: bottom 20-22% of the frame) for >= 95% of narrated time. Clean typography (>= 36px at 1080p), max 2 lines, no widows, exactly matching spoken voiceover words.",
    passTarget: "Present at declared position (default bottom) for >= 95% of speech; words synchronized",
  },
  {
    name: "readability",
    title: "Readability",
    isGate: true,
    description:
      "All on-screen text is legible (body text >= 24px, labels >= 20px at 1080p), high contrast (>= 4.5:1), and dwells on screen for >= 0.35s per word. No microscopic or unreadable text.",
    passTarget: "Zero unreadable text violations; contrast and dwell times met",
  },
  {
    name: "no_overlap_clipping",
    title: "No overlap or clipping",
    isGate: true,
    description:
      "Zero collisions between text blocks, zero text intersecting graphics, zero artwork clipped outside screen bounds, and all critical content respects safe margins (>= 96px at 1080p).",
    passTarget: "Zero text-text or text-art collisions; zero edge clippings",
  },
  {
    name: "audio_sync",
    title: "Audio sync",
    isGate: true,
    description:
      "Visual cues land within 120ms of spoken words. Shot transitions occur during natural speech pauses. The story (everything before the fixed end card) matches the voiceover audio duration within 100ms.",
    passTarget: "Cues aligned within 120ms; voiceover and video durations match",
  },
  {
    name: "pacing",
    title: "Pacing",
    isGate: false,
    description:
      `Dynamic visual rhythm at the brisk house pace: no static frame held unchanged for > ${HOUSE_PACE.storyHoldMaxSec}s in the story (the end card's held, dimmed final stage is intentional), mean beat length at most ${HOUSE_PACE.meanBeatMaxSec}s (shorter is fine), no dead air > ${HOUSE_PACE.deadAirMaxSec}s, narration delivery pace ${HOUSE_PACE.wpmTarget[0]}-${HOUSE_PACE.wpmTarget[1]} words per minute, every word still clearly intelligible.`,
    passTarget: `Continuous visual motion; no static freezes > ${HOUSE_PACE.storyHoldMaxSec}s; brisk but clear delivery`,
  },
  {
    name: "storyline",
    title: "Storyline",
    isGate: false,
    description:
      "Clear narrative arc: problem statement introduced upfront, each beat logically builds upon the previous one without disjointed leaps, the story concluding with an integrated payoff scene (the fixed like-and-subscribe end card after it is not the payoff).",
    passTarget: "Logical build; beats cannot be arbitrarily reordered; clear payoff",
  },
  {
    name: "accuracy_honesty",
    title: "Accuracy and honesty",
    isGate: false,
    description:
      "Every number, metric, and label shown on screen is spoken in the narration or clearly marked illustrative. Diagrams accurately portray the actual computational mechanism.",
    passTarget: "Zero ungrounded numbers or misleading visual claims",
  },
  {
    name: "audio_mix",
    title: "Loudness and mix",
    isGate: false,
    description:
      "Clean, professional audio mix: integrated loudness -14 to -18 LUFS, true peak <= -1 dBFS, zero audio clipping, background music ducked >= 12dB under voice, voice is crisp.",
    passTarget: "-14 to -18 LUFS; zero clipping; voiceover clearly intelligible",
  },
];

// The one pattern for a concrete timestamp ("0:14", "0:32-0:38", "1:02:05"); it has no g flag, so test() keeps no state.
const TIMESTAMP_REGEX = /\b\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:-|to)\s*\d{1,2}:\d{2}(?::\d{2})?)?\b/i;

// Whether a text holds at least one concrete timestamp reference.
export function containsTimestamp(text: unknown): boolean {
  return typeof text === "string" && TIMESTAMP_REGEX.test(text);
}

// Validates that each criterion in the review contains at least one concrete timestamp reference.
export function validateCriterionTimestamps(criteria: CriterionEvaluation[]): { valid: boolean; missing: string[] } {
  const missing: string[] = [];

  for (const crit of criteria) {
    const hasEvidenceArray =
      Array.isArray(crit.evidenceTimestamps) &&
      crit.evidenceTimestamps.some((ts) => ts && typeof ts === "string" && TIMESTAMP_REGEX.test(ts.trim()));

    const hasTimestampInReason = typeof crit.reason === "string" && TIMESTAMP_REGEX.test(crit.reason);

    if (!hasEvidenceArray && !hasTimestampInReason) {
      missing.push(crit.name || crit.title || "unnamed criterion");
    }
  }

  return {
    valid: missing.length === 0,
    missing,
  };
}

/** The five yes/no points of the retention check, in the order the prompt lists them. */
export const RETENTION_POINT_KEYS = ["a_open_loop", "b_build", "c_payoff", "d_worth_it", "e_closed"] as const;

// The supplemental, report-only retention check (criterion 17) the reviewer answers beside the 12 criteria. The reviewer watches cold and cites its own timestamps; nothing self-reported by the film is injected. The pass rule is computed by backend/geminiReview/retentionCheck.ts, never by the model.
export const RETENTION_CHECK_PROMPT = `RETENTION CHECK (criterion 17, supplemental, report-only; does NOT change the 12 criteria scores or verdict):
Judge the video strictly as a viewer watching cold. Return a top-level "retentionCheck" object with 5 yes/no points (each MUST cite a timestamp; a point without a timestamp counts as false):
- a_open_loop: Does the video create a clear question, promise, challenge, mystery or outcome worth staying for early (within the first 8 s / by sentence 3 for a Short or reel; within the opening beat / first 15 s for a long film)?
- b_build: Does every section either raise curiosity or deliver real value (no filler, throat-clearing or dead middle)? If false, cite the timestamp of the weak section.
- c_payoff: Does the video clearly answer or fulfil the opening promise before the end card?
- d_worth_it: Is the payoff genuine value proportional to the tease, with no artificial delay, clickbait inflation or spoken filler stalling the answer?
- e_closed: Are all opened loops closed before the end card (and in a reel, does any twist come after the answer rather than replacing it)?
Pass rule (computed by tool, not model): score >= 4 of 5 AND c_payoff === true AND d_worth_it === true. Log any clickbait, filler or unclosed loop in "feedback" with its timestamp.`;

// Builds the detailed prompt for single video evaluation against the 12-criterion rubric.
export function buildSingleVideoReviewPrompt(
  videoPathOrFeedback?: string,
  reAskFeedbackOrReviewJson?: string,
  deterministicReviewJsonOrFacts?: string,
  deterministicFactsText?: string,
): string {
  let videoPath: string | undefined;
  let reAskFeedback: string | undefined;
  let deterministicReviewJson: string | undefined;
  let factsText = deterministicFactsText;

  const isVideo =
    typeof videoPathOrFeedback === "string" &&
    (videoPathOrFeedback.endsWith(".mp4") ||
      videoPathOrFeedback.includes("/") ||
      videoPathOrFeedback.includes("\\"));

  if (isVideo) {
    videoPath = videoPathOrFeedback;
    reAskFeedback = reAskFeedbackOrReviewJson;
    deterministicReviewJson = deterministicReviewJsonOrFacts;
  } else {
    reAskFeedback = videoPathOrFeedback;
    deterministicReviewJson = reAskFeedbackOrReviewJson;
    factsText = deterministicReviewJsonOrFacts;
  }

  const criteriaText = RUBRIC_CRITERIA.map(
    (c, i) => `${i + 1}. [${c.isGate ? "HARD GATE" : "CRITERION"}] ${c.title} (key: "${c.name}"):\n` +
      `   Requirement: ${c.description}\n` +
      `   Pass Target: ${c.passTarget}`,
  ).join("\n\n");

  const reAskNote = reAskFeedback
    ? `\n\nCRITICAL PREVIOUS ERROR: Your previous response was rejected because the following criteria lacked timestamp evidence:\n${reAskFeedback}\nYou MUST provide specific timestamps (e.g. "0:14", "0:32-0:38") for EVERY single criterion in the evidenceTimestamps array and reason text.\n`
    : "";

  const deterministicNote = deterministicReviewJson
    ? `\n\nPRE-MEASURED DETERMINISTIC REVIEW FACTS:\nA deterministic quality check was performed prior to this review:\n${deterministicReviewJson}\nFactor these measured facts into your evaluation of layout persistence, captions, safe-area bounds, and audio sync.\n`
    : "";

  const factsNote = factsText
    ? `\n\n${factsText}\n`
    : "";

  const videoDirective = videoPath
    ? `Watch and inspect the complete local video file at: ${videoPath} with audio. Base your evaluation strictly on what you visually see and hear in the video; do not look for, open, or read any other files or source code. DO NOT write or run scripts. DO NOT extract frames. ONLY watch the video and return the required JSON.`
    : `Watch the complete video carefully with audio. DO NOT run any tools. DO NOT write or run scripts. ONLY watch the video and return the required JSON.`;

  return `You are an expert video director and technical judge reviewing an animated explainer video.
${videoDirective} Evaluate it decisively against the following 12 quality criteria:

${criteriaText}

SCORING AND VERDICT RULES:
1. Provide an overall score out of 10.0 (decimals allowed, e.g. 7.5, 9.2).
2. For EACH of the 12 criteria, provide:
   - "name": the exact criterion key (e.g. "persistent_stage")
   - "title": human-readable title
   - "isGate": boolean (true for the 6 hard gates: persistent_stage, camera_purpose, bottom_captions, readability, no_overlap_clipping, audio_sync)
   - "score": score from 0.0 to 10.0
   - "passed": boolean (true if meets the pass target, false if defective)
   - "evidenceTimestamps": array of timestamps (e.g. ["0:04", "0:25-0:31"]) citing exactly where in the video you observed this behavior. YOU MUST PROVIDE REAL TIMESTAMPS FOR EVERY CRITERION.
   - "reason": concise explanation citing what occurs at those timestamps.
3. Verdict rule:
   - If overallScore >= 9.0 AND all 6 hard gates passed (isGate=true criteria have passed=true and score >= 6.0), the verdict is "ACCEPT".
   - Otherwise, the verdict is "REVISE". Be strict, objective, and decisive.
4. Provide prioritized, constructive, and concrete feedback in "feedback":
   - For each issue, specify priority ("high", "medium", "low"), approximate timestamp, the specific issue observed, and the concrete recommended action for the AI animator/agent.
LOOK PLAN CHECK (unscored): If the deterministic facts include a LOOK PLAN SHOTS strip, compare each listed shot's planned treatment, carried objects, and cue with what you see. Ask: "For each listed shot, does the video show what the plan says carries the beat? Cite timestamps for every mismatch." Put each observed mismatch in feedback with a timestamp. Do not add a criterion or change any of the 12 criterion scores or the verdict based on the plan.
${RETENTION_CHECK_PROMPT}
${factsNote}${deterministicNote}${reAskNote}
Return ONLY valid JSON matching this schema:
{
  "overallScore": number,
  "verdict": "ACCEPT" | "REVISE",
  "summary": string,
  "criteria": [
    {
      "name": string,
      "title": string,
      "isGate": boolean,
      "score": number,
      "passed": boolean,
      "evidenceTimestamps": string[],
      "reason": string
    }
  ],
  "feedback": [
    {
      "priority": "high" | "medium" | "low",
      "timestamp": string,
      "issue": string,
      "recommendation": string
    }
  ],
  "retentionCheck": {
    "a_open_loop": { "answer": boolean, "timestamp": string },
    "b_build": { "answer": boolean, "timestamp": string },
    "c_payoff": { "answer": boolean, "timestamp": string },
    "d_worth_it": { "answer": boolean, "timestamp": string },
    "e_closed": { "answer": boolean, "timestamp": string }
  }
}`;
}

// Builds the watch phase evaluation prompt for a single video in pairwise cross-review.
export function buildPairwiseWatchPrompt(videoPath?: string): string {
  const locationContext = videoPath
    ? `Watch and inspect the complete local video file at: ${videoPath} with audio. Base your evaluation strictly on what you visually see and hear in the video; do not look for, open, or read any other files or source code. DO NOT write or run scripts. DO NOT extract frames. ONLY watch the video and return the required JSON.`
    : `Watch the video in this directory with audio. DO NOT run any tools. DO NOT write or run scripts. ONLY watch the video and return the required JSON.`;

  return `Evaluate the video against the 12-criterion quality rubric (e.g. unified persistent stage, carry-over and transformation, purposeful camera motion, readable captions at their placed position (default bottom), audio sync).\n${locationContext}\nProduce a detailed report: provide an overall rating (0-10), what you like, what you dislike, and what you are neutral on. Cite specific timestamps for your points.`;
}

// Builds the exchange phase prompt for scoring the other video based on its evaluation report.
export function buildPairwiseExchangePrompt(otherVideoName: string, otherReport: object): string {
  return `You have watched your video. Here is the evaluation report for the OTHER video (${otherVideoName}):\n${JSON.stringify(otherReport, null, 2)}\n\nCompare the other video's report to the video you watched. Give the OTHER video a rating (0-10) and brief reasoning.`;
}

export const SINGLE_REVIEW_JSON_SCHEMA = {
  type: "object",
  properties: {
    overallScore: { type: "number" },
    verdict: { type: "string", enum: ["ACCEPT", "REVISE"] },
    summary: { type: "string" },
    criteria: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          title: { type: "string" },
          isGate: { type: "boolean" },
          score: { type: "number" },
          passed: { type: "boolean" },
          evidenceTimestamps: {
            type: "array",
            items: { type: "string" },
          },
          reason: { type: "string" },
        },
        required: [
          "name",
          "title",
          "isGate",
          "score",
          "passed",
          "evidenceTimestamps",
          "reason",
        ],
      },
    },
    feedback: {
      type: "array",
      items: {
        type: "object",
        properties: {
          priority: { type: "string", enum: ["high", "medium", "low"] },
          timestamp: { type: "string" },
          issue: { type: "string" },
          recommendation: { type: "string" },
        },
        required: ["priority", "issue", "recommendation"],
      },
    },
    // Supplemental and report-only (criterion 17): optional, so a reply without it is still a valid review.
    retentionCheck: {
      type: "object",
      properties: Object.fromEntries(
        RETENTION_POINT_KEYS.map((key) => [
          key,
          {
            type: "object",
            properties: { answer: { type: "boolean" }, timestamp: { type: "string" } },
            required: ["answer", "timestamp"],
          },
        ]),
      ),
    },
  },
  required: ["overallScore", "verdict", "summary", "criteria", "feedback"],
};

export const PAIRWISE_WATCH_JSON_SCHEMA = {
  type: "object",
  properties: {
    rating: { type: "number" },
    likes: { type: "array", items: { type: "string" } },
    dislikes: { type: "array", items: { type: "string" } },
    neutral: { type: "array", items: { type: "string" } },
    timestamps: { type: "array", items: { type: "string" } },
  },
  required: ["rating", "likes", "dislikes", "neutral", "timestamps"],
  additionalProperties: false,
};

export const PAIRWISE_EXCHANGE_JSON_SCHEMA = {
  type: "object",
  properties: {
    otherVideoRating: { type: "number" },
    reasoning: { type: "string" },
  },
  required: ["otherVideoRating", "reasoning"],
  additionalProperties: false,
};
