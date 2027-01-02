/**
 * File Description: Settles what a new film is held to, before anything is made. Nothing is imposed unless its channel asks
 * for it: no spoken request or end card, the voice as fast as it was spoken, and a pace of its own. A film started before
 * films had these settings keeps what it has, so the rules of its time still apply to it.
 * Inputs and outputs: a film's vision and the settings asked for -> complete production settings, and a note for each
 * setting a channel rule changed.
 * Used by: backend/pipeline/run.ts, backend/cli.ts (produce), backend/filmContext.ts and backend/server/routes/projects.ts (/api/projects/new).
 */

import fs from "node:fs";
import { NO_CHANNEL, type VisionAnswers, type VoiceAnswer } from "../src/vision";
import { CADENCE_SPECS, hasOwnSettings, type Cadence, type Narrator, type ProductionControls } from "../src/dl/productionControls";
import { channelRules, ruleSettings, RULE_SETTINGS, type ChannelRules, type RuleSettings } from "./channels/rules";
import type { ChannelProfile } from "./channels/schema";
import { loadChannelProfile } from "./channels/store";
import { readFilm } from "./pipeline/filmStore";
import { savedProductionControls } from "./pipeline/runState";
import type { ProductionFormat } from "./pipeline/types";
import { cinemaInputs } from "./reelCut/store";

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
  palette: "a single-accent colour limit",
};

// Lists what no rule asks of the film, so a general guide does not bring it back.
export function notAskedText(rules: ChannelRules, hasPicturePace = false): string {
  const { settings } = ruleSettings(rules);
  const free = Object.entries(NOT_ASKED).filter(([key]) => !(hasPicturePace && key === "tempo") && settings[key as keyof RuleSettings] === undefined).map(([, text]) => text);
  return free.length ? `Not asked for on this film, whatever another text says: ${free.join("; ")}. Use them only if the film is better for it.` : "";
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

// Reads an explicit positive numeric fps from a Cinema manifest file on disk, or undefined when absent or unreadable.
function readExplicitManifestFps(manifestPath: string): number | undefined {
  if (!fs.existsSync(manifestPath)) return undefined;
  try {
    const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const fps = (raw as Record<string, unknown>).fps;
    return typeof fps === "number" && Number.isFinite(fps) && fps > 0 ? fps : undefined;
  } catch {
    return undefined;
  }
}

// Lists distinct explicit fps values declared on existing Cinema manifests for a film package.
export function existingCinemaManifestFps(slug: string, formats: readonly ProductionFormat[] = ["long", "reel"]): number[] {
  const seen = new Set<number>();
  for (const format of formats) {
    const fps = readExplicitManifestFps(cinemaInputs(slug, format).manifestPath);
    if (fps !== undefined) seen.add(fps);
  }
  return [...seen];
}

// True when a channel's visual.cadence fallback does not conflict with an existing Cinema manifest's own frame rate.
export function canApplyFallbackCadence(cadence: Cadence, manifestFps: number | readonly number[] | undefined): boolean {
  if (manifestFps === undefined) return true;
  const expected = CADENCE_SPECS[cadence].fps;
  return Array.isArray(manifestFps) ? manifestFps.every((fps) => fps === expected) : manifestFps === expected;
}

// Only a new film reads live facts. A saved film without a brand stays that way.
export function filmBrandDefaults(profile: ChannelProfile | null, resumeSlug?: string): ProductionControls["brand"] {
  if (resumeSlug) {
    const film = readFilm(resumeSlug);
    if (film) return film.production?.brand;
    const saved = savedProductionControls(resumeSlug);
    if (saved) return saved.brand;
  }
  if (!profile?.brand) return undefined;
  const { brand, displayName, slug, publishing } = profile;
  return {
    ...brand, displayName, slug,
    endCard: { handle: brand.handles?.youtube ?? publishing.youtubeHandle ?? "", ...brand.endCard },
  };
}

// Completes the settings of a film. A channel rule wins over what was asked, and says so; visual.cadence is the fallback when no rule or film request sets cadence and no existing manifest declares another fps.
export function settleFilm(
  answers: VisionAnswers | undefined,
  wanted: ProductionControls | undefined,
  options?: { resumeSlug?: string; manifestFps?: number | readonly number[] },
): { controls: ProductionControls | undefined; notes: string[] } {
  if (!answers) return { controls: wanted, notes: [] };
  const noMusic = /^(?:none|no music)$/i.test(answers.music.trim());
  const asked: ProductionControls | undefined =
    answers.ground === "plain" || (noMusic && wanted?.music === undefined)
      ? { ...wanted, ...(answers.ground === "plain" ? { background: "plain" as const } : {}), ...(noMusic && wanted?.music === undefined ? { music: "off" as const } : {}) }
      : wanted;
  const profile = answers.channel === NO_CHANNEL ? null : loadChannelProfile(answers.channel);
  const { settings, from } = ruleSettings(profile ? channelRules(profile) : {});
  const notes = RULE_SETTINGS
    .filter((key) => settings[key] !== undefined && asked?.[key] !== undefined && asked[key] !== settings[key])
    .map((key) => `${key} is ${settings[key]}, not ${typeof asked![key] === "object" ? "what this film asked" : asked![key]}: the ${from[key]} rule of channel "${answers.channel}" says so.`);
  const brand = wanted?.brand ?? filmBrandDefaults(profile, options?.resumeSlug);
  const hasCard = brand?.endCard && (brand.endCard.handle || Object.keys(brand.endCard).some(key => key !== "handle"));
  const channelCadence = profile?.visual.cadence;
  const fallbackCadence = channelCadence && canApplyFallbackCadence(channelCadence, options?.manifestFps) ? channelCadence : undefined;
  const shortVoiceDiffers = Boolean(answers.shortVoice && answers.shortVoice !== answers.voice);
  const shortNarrator = shortVoiceDiffers && answers.shortVoice ? NARRATORS[answers.shortVoice] : undefined;
  const shortVoice = shortVoiceDiffers ? (answers.shortVoice === "no-voice" ? ("off" as const) : ("on" as const)) : undefined;
  return {
    controls: {
      ...UNFORCED,
      ...(brand ? { brand } : {}),
      ...(hasCard ? { cta: "on" as const } : {}),
      ...(fallbackCadence ? { cadence: fallbackCadence } : {}),
      ...asked,
      ...settings,
      ...(brand?.look === "cinematic-3d" ? { direction: "canvas", chapterRail: asked?.chapterRail ?? "off" } as const : {}),
      narrator: NARRATORS[answers.voice],
      ...(shortNarrator ? { shortNarrator } : {}),
      ...(shortVoice ? { shortVoice } : {}),
    },
    notes,
  };
}
