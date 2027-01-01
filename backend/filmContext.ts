/**
 * File Description: What every agent working on a film must know first, whichever brief or prompt it reads. One place, so no
 * path can leave it out.
 * Inputs and outputs: film slug -> the parts, or their joined text, all empty for a film made before the vision step; a
 * brief -> the same brief with that text under its title.
 * Used by: the look, design, Cinema and reel briefs, backend/designSpec/designer.ts, backend/pipeline/director.ts, backend/agentBridge/contextBuilder.ts and backend/team/jobPrompt.ts.
 */

import { pictureDirection } from "./pictures/trace/look";
import fs from "node:fs";
import type { StoryboardFormat } from "../src/storyboard/storyboardTypes";
import { NO_CHANNEL, YOU_DECIDE, visionText } from "../src/vision";
import { channelRules, rulesText } from "./channels/rules";
import type { ChannelProfile } from "./channels/schema";
import { loadChannelProfile, resolveChannelProfilePath } from "./channels/store";
import { filmBrandDefaults, notAskedText, startedBefore } from "./filmSettings";
import { ownerStoryboardBriefText } from "./storyboard/ownerStoryboard";
import { approvedStoryboardBriefText } from "./storyboard/storyboardStore";
import { readVision } from "./vision/store";

/** The parts, each as plain Markdown without a heading, and empty when there is nothing to say. */
interface FilmContext {
  vision: string;
  channelRules: string;
}

// Loads a channel profile when it still exists on disk; a removed or moved channel falls back to frozen film brand facts.
function loadChannelProfileIfPresent(channel: string): ChannelProfile | null {
  if (channel === NO_CHANNEL) return null;
  if (!fs.existsSync(resolveChannelProfilePath(channel))) return null;
  return loadChannelProfile(channel);
}

// Reads what the owner wants from this film and what its channel fixes.
function filmContext(slug: string): FilmContext {
  const answers = readVision(slug)?.answers;
  if (!answers) return { vision: "", channelRules: pictureDirection(filmBrandDefaults(null, slug)) };
  const profile = loadChannelProfileIfPresent(answers.channel);
  const rules = profile ? channelRules(profile) : {};
  const brand = filmBrandDefaults(profile, slug);
  const direction = pictureDirection(brand);
  const handle =
    brand?.endCard?.handle?.trim() ||
    brand?.handles?.youtube?.trim() ||
    profile?.brand?.endCard?.handle?.trim() ||
    profile?.brand?.handles?.youtube?.trim() ||
    profile?.publishing.youtubeHandle?.trim() ||
    "";
  const displayName = profile?.displayName ?? brand?.displayName;
  const channelSlug = profile?.slug ?? brand?.slug;
  const channelIdentity = displayName || channelSlug || handle
    ? `Channel settings: ${displayName ? `"${displayName}"` : "configured channel"}${channelSlug ? ` (slug "${channelSlug}")` : ""}${handle ? `, end card handle ${handle}` : ""}.${handle ? " Use that configured handle on the end card; do not ask the owner to confirm it against the channel slug." : ""}`
    : "";
  return {
    vision: `The owner's own answers for this film. Every creative choice serves them. Where one says "${YOU_DECIDE}", choose on purpose and say why.\n\n${visionText(answers)}`,
    channelRules: [
      channelIdentity, direction,
      brand ? `Optional brand facts for this film (advisory only): ${JSON.stringify({ ...brand, look: undefined })}` : "",
      rulesText(rules) || (direction ? "" : "This channel has no rules. Everything is open."),
      startedBefore(slug) ? "" : notAskedText(rules, Boolean(direction)),
    ].filter(Boolean).join("\n\n"),
  };
}

// Joins the parts under their headings, for any brief or prompt.
export function filmContextText(slug: string, format?: StoryboardFormat): string {
  const { vision, channelRules } = filmContext(slug);
  const storyboard = ownerStoryboardBriefText(slug);
  const approvedStoryboard = approvedStoryboardBriefText(slug, format);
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
