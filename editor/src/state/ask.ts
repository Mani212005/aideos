/**
 * File Description: The one way the Studio page sends a request to the Studio server: it answers with the JSON that came back, or throws the sentence that says why not.
 * Inputs and outputs: a path, a method and an optional body -> the answer (typed by the caller), or an Error whose message the owner can read.
 * Used by: editor/src/state/useFilmTeam.ts, editor/src/components/team/WordsPage.tsx.
 */

import { readResponseJson } from "./readResponseJson";

/** Sends one request; answers with what came back, or throws the sentence that says why not. */
export async function ask<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  } catch {
    throw new Error("The Studio is not running.");
  }
  const answer = (await readResponseJson(res)) as (T & { error?: string }) | null;
  if (!res.ok || !answer) throw new Error(answer?.error ?? `The Studio did not answer (${res.status}).`);
  return answer;
}
