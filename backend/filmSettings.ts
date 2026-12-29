/**
 * File Description: Settles what a new film is held to, before anything is made. Nothing is imposed unless its channel asks
 * for it: no spoken request or end card, the voice as fast as it was spoken, and a pace of its own. A film started before
 * films had these settings keeps what it has, so the rules of its time still apply to it.
 * Inputs and outputs: a film's vision and the settings asked for -> complete production settings, and a note for each
 * setting a channel rule changed.
 * Used by: backend/pipeline/run.ts, backend/cli.ts (produce), backend/filmContext.ts and backend/server/routes/projects.ts (/api/projects/new).
 */

import { NO_CHANNEL, type VisionAnswers, type VoiceAnswer } from "../src/vision";
import { hasOwnSettings, type Narrator, type ProductionControls } from "../src/dl/productionControls";
import { channelRules, ruleSettings, RULE_SETTINGS, type ChannelRules, type RuleSettings } from "./channels/rules";
import { loadChannelProfile } from "./channels/store";
import { readFilm } from "./pipeline/filmStore";
import { savedProductionControls } from "./pipeline/runState";

/** What a film gets when neither its channel nor its plan says otherwise. */
const UNFORCED = { cta: "off", tempo: "free", narrationRate: 1 } as const satisfies RuleSettings;

/** The narrator each voice answer allows; a film without a voice has none. */
const NARRATORS: Record<VoiceAnswer, Narrator | undefined> = {
  "own-recording": "owner", "cloned-voice": "cloned", "other-voice": "other", "no-voice": undefined,
};

/** What a film is free of when its channel does not ask for it, in the words an agent reads. */
const NOT_ASKED: Partial<Record<keyof RuleSettings, string>> = {
  cta: "a closing request or an end card",
  tempo: "a change every few seconds, or a hit in the first three",
  narrationRate: "faster speech",
};

// Lists what no rule asks of the film, so a general guide does not bring it back.
export function notAskedText(rules: ChannelRules): string {
  const { settings } = ruleSettings(rules);
  const free = Object.entries(NOT_ASKED).filter(([key]) => settings[key as keyof RuleSettings] === undefined).map(([, text]) => text);
  return free.length ? `Not asked for on this film, whatever another text says: ${free.join("; ")}. Use them only if the film is better for it.` : "";
}

// Reads the rules of the channel the owner named; a film without a channel has none.
export function filmRules(answers: Pick<VisionAnswers, "channel">): ChannelRules {
  return answers.channel === NO_CHANNEL ? {} : channelRules(loadChannelProfile(answers.channel));
}

// True for a film started before films had settings of their own. Answers its owner gives later do not remake it.
export function startedBefore(slug: string): boolean {
  const film = readFilm(slug);
  const saved = savedProductionControls(slug);
  return Boolean(film ?? saved) && !hasOwnSettings(film?.production) && !hasOwnSettings(saved);
}

// The answers that settle a film: none for one started before, unless it starts over from nothing.
export function settlingAnswers(slug: string, vision: { answers: VisionAnswers } | undefined, startOver = false): VisionAnswers | undefined {
  return !startOver && startedBefore(slug) ? undefined : vision?.answers;
}

// Completes the settings of a film. A channel rule wins over what was asked, and says so; visual.cadence is the fallback when no rule or film request sets cadence.
export function settleFilm(answers: VisionAnswers | undefined, wanted: ProductionControls | undefined): { controls: ProductionControls | undefined; notes: string[] } {
  if (!answers) return { controls: wanted, notes: [] };
  const asked: ProductionControls | undefined = answers.ground === "plain" ? { ...wanted, background: "plain" } : wanted;
  const profile = answers.channel === NO_CHANNEL ? null : loadChannelProfile(answers.channel);
  const { settings, from } = ruleSettings(profile ? channelRules(profile) : {});
  const notes = RULE_SETTINGS
    .filter((key) => settings[key] !== undefined && asked?.[key] !== undefined && asked[key] !== settings[key])
    .map((key) => `${key} is ${settings[key]}, not ${typeof asked![key] === "object" ? "what this film asked" : asked![key]}: the ${from[key]} rule of channel "${answers.channel}" says so.`);
  const channelCadence = profile?.visual.cadence;
  return {
    controls: {
      ...UNFORCED,
      ...(channelCadence ? { cadence: channelCadence } : {}),
      ...asked,
      ...settings,
      narrator: NARRATORS[answers.voice],
    },
    notes,
  };
}
