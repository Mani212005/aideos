/**
 * File Description: What every agent working on a film must know first, whichever brief or prompt it reads. One place, so no
 * path can leave it out.
 * Inputs and outputs: film slug -> a Markdown section, or an empty string for a film made before the vision step; a brief ->
 * the same brief with that section under its title.
 * Used by: the look, design, Cinema and reel briefs, backend/designSpec/designer.ts, backend/pipeline/director.ts and backend/agentBridge/contextBuilder.ts.
 */

import { visionText } from "../src/vision";
import { readVision } from "./vision/store";

// Describes what the owner wants from this film.
export function filmContext(slug: string): string {
  const vision = readVision(slug);
  if (!vision) return "";
  return `## What the owner wants

The owner's own answers for this film. Every creative choice serves them. Where one says "You decide", choose on purpose and say why.

${visionText(vision.answers)}
`;
}

// Puts the film's context right under the title of a brief.
export function withFilmContext(slug: string, brief: string): string {
  const context = filmContext(slug);
  return context ? brief.replace(/^# .*\n/, (title) => `${title}\n${context}`) : brief;
}
