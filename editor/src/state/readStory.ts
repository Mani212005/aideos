/**
 * File Description: Reads a Studio screenplay (Full film or Short) without treating a failed load as a blank draft.
 * Inputs and outputs: Film ID and format -> raw script text, parsed story sections, and Short script presence flag, or an actionable error.
 * Used by: Paper Page script hooks for initial load, revision updates and manual reload.
 */
import { scriptToStory, type StorySection } from "../../../backend/storyScript";
import { send } from "./ask";

export interface LoadedScript {
  script: string;
  sections: StorySection[];
  hasOwnShortScript: boolean;
}

// Reads the raw script text and parsed story sections for either the Full film or its Short.
export async function readScriptFile(filmId: string, format: "long" | "reel" = "long"): Promise<LoadedScript> {
  const qs = format === "reel" ? "?format=reel" : "";
  const data = await send<{ ok?: boolean; script?: unknown; hasOwnShortScript?: boolean }>(
    `/api/scripts/${filmId}${qs}`,
    undefined,
    (status) => `Could not load the screenplay (${status}).`,
  );
  if (!data.ok || typeof data.script !== "string") {
    throw new Error(data.error || "Could not load the screenplay.");
  }
  return {
    script: data.script,
    sections: data.script ? scriptToStory(data.script) : [],
    hasOwnShortScript: format === "reel" ? data.hasOwnShortScript === true : Boolean(data.script.trim()),
  };
}
