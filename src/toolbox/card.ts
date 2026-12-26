/**
 * File Description: The tool card: how a creative tool describes itself, in the same place it is defined. A card table is
 * typed with `satisfies Record<TheRealIds, ToolCard>`, so a new theme, block or preset without a card does not compile.
 * Inputs and outputs: none (types and the list of creative areas).
 * Used by: every card table (`*.cards.ts`, src/dl/cinemaPresets.ts, backend/cinema/darkroom/presets.ts, the lens
 * runners) and backend/toolbox/catalog.ts.
 */

import type { FilmDirection } from "../dl/productionControls";

/** The creative decisions of a film, in the order they are made, each with the question it answers. */
export const CREATIVE_AREAS = {
  look: "What kind of picture is this film made of?",
  light: "How is it lit and finished?",
  ground: "What does everything stand on, and in which colours?",
  type: "How do words look on screen?",
  characters: "Who, if anyone, do we follow?",
  imagery: "What do we show to make the idea visible?",
  camera: "How does the viewer move through it?",
  transitions: "How does one moment become the next?",
  motion: "How do things move?",
  captions: "How is the speech written on screen?",
  voice: "Who speaks?",
  music: "What plays under it?",
  effects: "Which sounds do things make?",
  silence: "Where is it quiet, and why?",
  ending: "How does it end?",
} as const;
export type CreativeArea = keyof typeof CREATIVE_AREAS;

/**
 * How far a tool is connected today:
 * `film` works in the normal path (a design, a manifest, a command or MCP tool an agent has);
 * `by-hand` needs a step outside that path (Studio only, or an edit of film.json);
 * `none` exists in the code but no film can use it yet.
 */
export type ToolReach = "film" | "by-hand" | "none";

/** What a creative tool says about itself. Every text is plain English for an agent that has never seen the code. */
export interface ToolCard {
  /** "<area>/<name>". The area decides where the tool is listed. */
  id: `${CreativeArea}/${string}`;
  name: string;
  /** One plain sentence. It is the tool's line in the short list, so it stays under 100 characters. */
  does: string;
  goodFor: string;
  notFor: string;
  /** Exactly how to use it: the field, command or MCP tool. */
  use: string;
  reach: ToolReach;
  /** Set when the tool works in one direction only. */
  direction?: FilmDirection;
  /** The values to choose from, read from the code that accepts them. */
  options?: readonly string[];
  limits?: string;
  /**
   * The family this tool belongs to (one song of the library, one of the ready grounds). A family takes one line in the
   * short list, which names its members. Give a new tool a family when it is another version of tools that exist, and a
   * line of its own only when it is a choice of its own.
   */
  partOf?: ToolCard["id"];
}

// Returns the area a card belongs to, which is the first part of its id.
export function areaOf(card: ToolCard): CreativeArea {
  return card.id.slice(0, card.id.indexOf("/")) as CreativeArea;
}
