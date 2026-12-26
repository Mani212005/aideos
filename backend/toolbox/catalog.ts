/**
 * File Description: The one list of every creative tool in aideos, gathered from the cards the tools carry where they are
 * defined, and the text an agent reads: the short list, one area, one tool, or the tools that match a search.
 * Inputs and outputs: the card tables, the lens registry, audio/library.json and the character library -> tool cards and text.
 * Used by: backend/toolbox/cli.ts, backend/mcp/toolboxTools.ts.
 */

import { BLOCK_CARDS, GROUND_CARDS, SCHEMA_CARDS } from "../../src/dl/schema.cards";
import { ENDING_CARDS } from "../../src/dl/delivery.cards";
import { SCENE_CARDS, TREATMENT_CARDS } from "../../src/dl/scene/scene.cards";
import { areaOf, CREATIVE_AREAS, type CreativeArea, type ToolCard, type ToolReach } from "../../src/toolbox/card";
import { audioItemCards, SOUND_CARDS } from "../audioLibrary/audio.cards";
import { loadAudioLibrary } from "../audioLibrary/library";
import { CINEMA_CARDS, CINEMA_PRESET_CARDS, DARKROOM_CARDS } from "../cinema/cinema.cards";
import { listLenses } from "../cinema/lenses/registry";
import { IMAGERY_CARDS } from "../imagery.cards";
import { availableCharacters } from "../characters/library";
import { NATIVE_EFFECT_CARDS, TRANSITION_CARDS } from "../renderIr/effects.cards";
import { SPEECH_CARDS, VOICE_CARDS } from "../voice.cards";

const AREAS = Object.keys(CREATIVE_AREAS) as CreativeArea[];

/** How each reach is marked in the short list, and said in full. A tool that works in every film needs no mark. */
const REACH_TEXT: Record<ToolReach, { mark: string; full: string }> = {
  film: { mark: "", full: "yes" },
  "by-hand": { mark: " [by hand]", full: "only with a step by hand" },
  none: { mark: " [not usable yet]", full: "not yet: no film can use it" },
};

// Builds one card per character of the library, from the character's own description.
function characterCards(): ToolCard[] {
  return availableCharacters().map(({ id, name, description }) => ({
    id: `characters/${id}`, name, does: description.split(/(?<=\.)\s/)[0] || name,
    goodFor: "a film that wants this person", notFor: "a different age, time or place than theirs",
    use: `character "${id}" in look.json and design.json; aideos character sheet ${id} shows them`,
    reach: "film", direction: "canvas", partOf: "characters/library",
  }));
}

// Gathers every card, in area order.
export function toolCards(): ToolCard[] {
  const all: ToolCard[] = [
    ...listLenses().map((lens) => lens.card),
    ...SCENE_CARDS, ...IMAGERY_CARDS, ...Object.values(TREATMENT_CARDS), ...DARKROOM_CARDS,
    ...Object.values(GROUND_CARDS), ...CINEMA_PRESET_CARDS, ...SCHEMA_CARDS, ...Object.values(BLOCK_CARDS), ...CINEMA_CARDS,
    ...Object.values(NATIVE_EFFECT_CARDS), ...Object.values(TRANSITION_CARDS), ...SPEECH_CARDS, ...Object.values(VOICE_CARDS), ...SOUND_CARDS, ...ENDING_CARDS,
    ...characterCards(), ...audioItemCards(loadAudioLibrary()),
  ];
  return AREAS.flatMap((area) => all.filter((card) => areaOf(card) === area));
}

/** The largest family whose members are still named in the short list; a larger one (the songs) is only counted. */
const NAMED_FAMILY_MAX = 12;

// Says which tools a family holds, so no agent misses one that has no line of its own.
function familyText(family: ToolCard, members: readonly ToolCard[]): string {
  if (!members.length) return "";
  if (members.length > NAMED_FAMILY_MAX) return ` ${members.length} to choose from.`;
  return ` One of: ${members.map((card) => card.id.slice(card.id.indexOf("/") + 1) + (card.reach === family.reach ? "" : REACH_TEXT[card.reach].mark)).join(", ")}.`;
}

// Writes one line per tool under its area.
function listLines(cards: readonly ToolCard[], everyCard: readonly ToolCard[]): string {
  return AREAS.flatMap((area) => {
    const rows = cards.filter((card) => areaOf(card) === area).map((card) => {
      const only = card.direction ? ` (${card.direction})` : "";
      return `- ${card.id}${only}${REACH_TEXT[card.reach].mark}: ${card.does}${familyText(card, everyCard.filter((other) => other.partOf === card.id))}`;
    });
    return rows.length ? [`\n${area}: ${CREATIVE_AREAS[area]}`, ...rows] : [];
  }).join("\n").trim();
}

// The short list every planning prompt carries: all tools, one line each.
export function shortToolList(cards: readonly ToolCard[] = toolCards()): string {
  return listLines(cards.filter((card) => !card.partOf), cards);
}

// Writes everything one card says.
function cardText(card: ToolCard): string {
  return [
    `${card.id} - ${card.name}`,
    `  ${card.does}`,
    `  Good for: ${card.goodFor}`,
    `  Not for: ${card.notFor}`,
    `  Use: ${card.use}`,
    ...(card.options ? [`  Choices: ${card.options.join(", ")}`] : []),
    ...(card.limits ? [`  Limits: ${card.limits}`] : []),
    `  Usable in a film: ${REACH_TEXT[card.reach].full}${card.direction ? `; ${card.direction} films only` : ""}`,
  ].join("\n");
}

// Finds the cards a question names: an area, a tool id, or else every tool whose text holds all the words. No question means all.
export function findTools(question = "", cards: readonly ToolCard[] = toolCards()): readonly ToolCard[] {
  const asked = question.trim().toLowerCase();
  if (!asked) return cards;
  const named = cards.filter((card) => card.id === asked || card.partOf === asked || areaOf(card) === asked);
  const words = asked.split(/\s+/);
  const found = named.length ? named : cards.filter((card) => {
    const text = [card.id, card.name, card.does, card.goodFor].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
  if (!found.length) throw new Error(`No tool matches "${question}". Areas: ${AREAS.join(", ")}.`);
  return found;
}

// Answers a question in text: the short list when nothing is asked, else the matching cards in full.
export function answerToolboxQuestion(question = "", cards: readonly ToolCard[] = toolCards()): string {
  if (question.trim()) return findTools(question, cards).map(cardText).join("\n\n");
  return `${shortToolList(cards)}\n\nAsk for an area (toolbox music), a tool (toolbox light/dots) or any words (toolbox horror) to see when to use it and how.`;
}
