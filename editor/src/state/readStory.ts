/**
 * File Description: Reads a Studio screenplay without treating a failed load as a blank draft.
 * Inputs and outputs: Film ID -> editable story sections or an actionable error.
 * Used by: useScriptLoading for initial load, revision updates and manual reload.
 */
import { scriptToStory } from "../../../backend/storyScript";
import { send } from "./ask";

// Only a successful read can replace the current story, even when the script is empty.
export async function readStory(filmId: string) {
  const data = await send<{ ok?: boolean; script?: unknown }>(
    `/api/scripts/${filmId}`,
    undefined,
    (status) => `Could not load the screenplay (${status}).`,
  );
  if (!data.ok || typeof data.script !== "string") {
    throw new Error(data.error || "Could not load the screenplay.");
  }
  return data.script ? scriptToStory(data.script) : [];
}
