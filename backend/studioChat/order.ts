/**
 * File Description: Builds the owner's first-page order for the film chat directly from the exact files the model receives (vision.json, film.json, channel profile, owner storyboard manifest, and script.md). Never invents a summary.
 * Inputs and outputs: a film id -> a FilmOrder with short labelled choices, uploaded pictures, and script text, or undefined when the film has no vision answers.
 * Used by: backend/studioChat/chat.ts, backend/studioChat/order.test.ts.
 */

import fs from "node:fs";
import type { Cadence, Pauses, ProductionControls } from "../../src/dl/productionControls";
import { NO_CHANNEL, VOICE_ANSWERS, YOU_DECIDE, type VisionAnswers } from "../../src/vision";
import type { ChannelProfile } from "../channels/schema";
import { loadChannelProfile, resolveChannelProfilePath } from "../channels/store";
import { filmBrandDefaults } from "../filmSettings";
import { filmFolder } from "../filmWatch/filmCopy";
import { readScriptText } from "../narrationLog";
import { readFilm } from "../pipeline/filmStore";
import { hasScreenplayTags } from "../scriptIntake";
import { readOwnerStoryboard } from "../storyboard/ownerStoryboard";
import { scriptToStory } from "../storyScript";
import { readVision } from "../vision/store";
import type { FilmOrder, FilmOrderLine } from "./types";

const CADENCE_LABEL: Record<Cadence, string> = {
  "smooth-60": "60 fps",
  "cinema-30": "30 fps",
  "on-2s": "On 2s",
  "on-3s": "On 3s",
};

const PAUSES_LABEL: Record<Pauses, string> = {
  tight: "Tight pauses",
  long: "Long pauses",
  "as-spoken": "As spoken",
};

// Loads a channel profile only when it still exists and is readable on disk.
function loadChannelSafely(channel: string): ChannelProfile | null {
  if (channel === NO_CHANNEL) return null;
  try {
    if (!fs.existsSync(resolveChannelProfilePath(channel))) return null;
    return loadChannelProfile(channel);
  } catch {
    return null;
  }
}

// Formats the settled format line from the owner's shape answer and film production formats.
function formatValue(answers: VisionAnswers, production: ProductionControls | undefined): string {
  const shape = answers.shape.trim();
  if (shape && shape !== YOU_DECIDE) return shape;
  const formats = production?.formats;
  if (formats?.length === 1) return formats[0] === "reel" ? "Tall (9:16)" : "Wide (16:9)";
  return "Wide and Tall";
}

// Formats the settled cuts/pace controls that were handed to the model, or null when none were settled.
function cutsValue(production: ProductionControls | undefined): string | null {
  if (!production) return null;
  const parts: string[] = [];
  if (production.cutOnBeat === "on") parts.push("On the beat");
  if (production.tempo === "quick") parts.push("Quick pace");
  if (production.cadence) parts.push(CADENCE_LABEL[production.cadence]);
  if (production.pauses) parts.push(PAUSES_LABEL[production.pauses]);
  if (parts.length > 0) return parts.join(", ");
  if (production.tempo === "free") return "Own pace";
  return null;
}

// Formats the look line from the channel's required brand look and any style the owner wrote.
function lookValue(answers: VisionAnswers, brandLook: string | undefined): string {
  const parts: string[] = [];
  if (brandLook === "cinematic-3d") parts.push("Cinematic 3D");
  const style = answers.style.trim();
  if (style && style !== YOU_DECIDE) parts.push(style);
  return parts.length > 0 ? parts.join(", ") : YOU_DECIDE;
}

// Safely reads script.md from the film package, unwrapping empty auto-generated tags from plain-text intake while keeping owner-authored tagged screenplays verbatim.
function readOrderScript(filmId: string): string {
  try {
    const raw = readScriptText(filmFolder(filmId)).trim();
    if (!raw || !hasScreenplayTags(raw)) return raw;
    const sections = scriptToStory(raw);
    const hasNotes = sections.some((section) =>
      section.paragraphs.some(
        (para) =>
          para.visual.some((line) => line.trim().length > 0) ||
          para.onScreen.some((line) => line.trim().length > 0),
      ),
    );
    if (hasNotes) return raw;
    const plain = sections
      .flatMap((section) => section.paragraphs.map((para) => para.narration.trim()))
      .filter(Boolean)
      .join("\n\n");
    return plain || raw;
  } catch {
    return "";
  }
}

/** Reads the exact first-page order handed to the model for one film, or undefined when no vision was saved. */
export function readFilmOrder(filmId: string): FilmOrder | undefined {
  let vision: ReturnType<typeof readVision>;
  try {
    vision = readVision(filmId);
  } catch {
    return undefined;
  }
  if (!vision) return undefined;

  const { answers } = vision;
  const film = readFilm(filmId);
  const production = film?.production;
  const profile = loadChannelSafely(answers.channel);
  const brand = filmBrandDefaults(profile, filmId);
  const channelLabel =
    answers.channel === NO_CHANNEL
      ? "No channel"
      : brand?.displayName || profile?.displayName || answers.channel;

  const voiceSummary =
    answers.shortVoice && answers.shortVoice !== answers.voice
      ? `Wide: ${VOICE_ANSWERS[answers.voice]}, Short: ${VOICE_ANSWERS[answers.shortVoice]}`
      : VOICE_ANSWERS[answers.voice];

  const lines: FilmOrderLine[] = [
    { label: "Format", value: formatValue(answers, production) },
    { label: "Voice", value: voiceSummary },
  ];

  const cuts = cutsValue(production);
  if (cuts) lines.push({ label: "Cuts", value: cuts });

  lines.push({ label: "Channel", value: channelLabel });
  lines.push({ label: "Look", value: lookValue(answers, brand?.look) });

  // Include every optional demand the owner explicitly filled in (never pad with "You decide").
  const optionalDemands: Array<[string, string]> = [
    ["Feeling", answers.feeling],
    ["Audience", answers.audience],
    ["Music", answers.music],
    ["Notes", answers.extra],
  ];
  for (const [label, raw] of optionalDemands) {
    const trimmed = raw.trim();
    if (trimmed && trimmed !== YOU_DECIDE) lines.push({ label, value: trimmed });
  }
  if (answers.ground === "plain") lines.push({ label: "Background", value: "Plain" });

  const storyboard = readOwnerStoryboard(filmId);
  const pictures = (storyboard?.items ?? []).map(({ order, file, name }) => ({ order, file, name }));

  return {
    lines,
    pictures,
    script: readOrderScript(filmId),
    at: vision.at,
  };
}
