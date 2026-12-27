/**
 * File Description: The vision answers of a test film on one channel, leaving every creative question to the film.
 * Inputs and outputs: a channel name -> the answers to the vision questions.
 * Used by: backend/testSupport/fixtureProduction.ts, backend/channels/rules.test.ts, backend/cinema/cadenceRule.test.ts, backend/cinema/pausesRule.test.ts.
 */

import { YOU_DECIDE, type VisionAnswers } from "../../src/vision";

/** Answers for a film on one channel. */
export function answersFor(channel: string): VisionAnswers {
  return { channel, voice: "cloned-voice", feeling: YOU_DECIDE, audience: YOU_DECIDE, style: YOU_DECIDE, music: YOU_DECIDE, shape: YOU_DECIDE, extra: YOU_DECIDE };
}
