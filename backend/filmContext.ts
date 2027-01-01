/**
 * File Description: What every agent working on a film must know first, whichever brief or prompt it reads. One place, so no
 * path can leave it out.
 * Inputs and outputs: film slug -> the parts, or their joined text, all empty for a film made before the vision step; a
 * brief -> the same brief with that text under its title.
 * Used by: the look, design, Cinema and reel briefs, backend/designSpec/designer.ts, backend/pipeline/director.ts and backend/agentBridge/contextBuilder.ts.
 */

import { NO_CHANNEL, YOU_DECIDE, visionText } from "../src/vision";
import { rulesText } from "./channels/rules";
import { loadChannelProfile } from "./channels/store";
import { filmBrandDefaults, filmRules, notAskedText, startedBefore } from "./filmSettings";
import { ownerStoryboardBriefText } from "./storyboard/ownerStoryboard";
import { approvedStoryboardBriefText } from "./storyboard/storyboardStore";
import { readVision } from "./vision/store";

/** The parts, each as plain Markdown without a heading, and empty when there is nothing to say. */
interface FilmContext {
  vision: string;
  channelRules: string;
}

// Reads what the owner wants from this film and what its channel fixes.
function filmContext(slug: string): FilmContext {
  const answers = readVision(slug)?.answers;
  if (!answers) return { vision: "", channelRules: "" };
  const rules = filmRules(answers);
  const brand = filmBrandDefaults(answers.channel === NO_CHANNEL ? null : loadChannelProfile(answers.channel), slug);
  return {
    vision: `The owner's own answers for this film. Every creative choice serves them. Where one says "${YOU_DECIDE}", choose on purpose and say why.\n\n${visionText(answers)}`,
    channelRules: [brand ? `Optional brand facts for this film (advisory only): ${JSON.stringify(brand)}` : "", rulesText(rules) || "This channel has no rules. Everything is open.", startedBefore(slug) ? "" : notAskedText(rules)].filter(Boolean).join("\n\n"),
  };
}

// Joins the parts under their headings, for any brief or prompt.
export function filmContextText(slug: string): string {
  const { vision, channelRules } = filmContext(slug);
  const storyboard = ownerStoryboardBriefText(slug);
  const approvedStoryboard = approvedStoryboardBriefText(slug);
  return [
    ["What the owner wants", vision],
    ["Rules of this channel", channelRules],
    ["The owner's storyboard", storyboard],
    ["Approved storyboard", approvedStoryboard],
  ]
    .filter(([, text]) => text)
    .map(([heading, text]) => `## ${heading}\n\n${text}\n`)
    .join("\n");
}

// Puts the film's context right under the title of a brief.
export function withFilmContext(slug: string, brief: string): string {
  const context = filmContextText(slug);
  return context ? brief.replace(/^# .*\n/, (title) => `${title}\n${context}`) : brief;
}
