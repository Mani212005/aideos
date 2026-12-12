/**
 * File Description: Reads a Studio screenplay without treating a failed load as a blank draft.
 * Inputs and outputs: Script API response -> editable story sections or an actionable error.
 * Used by: ScriptEditor initial load, revision updates and manual reload.
 */
import { scriptToStory } from "../../../backend/storyScript";
import { readResponseJson } from "./readResponseJson";

// Only a successful read can replace the current story, even when the script is empty.
export async function readStory(response: Response) {
  const data = (await readResponseJson(response)) as { ok?: boolean; script?: unknown; error?: string } | null;
  if (!response.ok || !data?.ok || typeof data.script !== "string") {
    throw new Error(data?.error || (response.ok ? "Could not load the screenplay." : `Could not load the screenplay (${response.status}).`));
  }
  return data.script ? scriptToStory(data.script) : [];
}
