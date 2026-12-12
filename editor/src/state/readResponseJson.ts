/**
 * File Description: Reads a Studio API response body as JSON while keeping the HTTP status usable on error pages.
 * Inputs and outputs: fetch Response -> parsed JSON body, or null for an error response whose body is not JSON.
 * Used by: readStory, the ScriptEditor narration poll, and the film load and save calls in useFilmProject.
 */

// A failed response with a non-JSON body (a proxy error page) yields null so the caller can name the status.
export async function readResponseJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch (error) {
    if (response.ok) throw error;
    return null;
  }
}
