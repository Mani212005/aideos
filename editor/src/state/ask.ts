/**
 * File Description: The one way the Studio page sends a request to the Studio server: it answers with the JSON that came back, or throws the sentence that says why not.
 * Inputs and outputs: a path, a method and an optional body -> the answer (typed by the caller), or an Error whose message the owner can read.
 * Used by: editor/src/state/useFilmTeam.ts, editor/src/state/useConnections.ts, editor/src/state/useAgentStatus.ts, editor/src/state/useFilmChat.ts, editor/src/components/chat/ApprovalCard.tsx, editor/src/components/team/WordsPage.tsx, editor/src/components/YouTubePanel.tsx, editor/src/components/YouTubeAccount.tsx, editor/src/utils/followVoice.ts, editor/src/components/cinema/CinemaShotInspector.tsx, editor/src/components/cinema/CinemaLookScout.tsx.
 */

import { readResponseJson } from "./readResponseJson";

/** The sentence for an answer that is no good: what the server said went wrong, or that the Studio did not answer (with the status). */
export function noAnswerSentence(status: number, answer: { error?: string } | null): string {
  return answer?.error ?? `The Studio did not answer (${status}).`;
}

/** The sentence the YouTube panels and the voice follower show for an answer that is no good: what the server said went wrong, or the status it answered with. */
export function answeredSentence(status: number, answer: { error?: string }): string {
  return answer.error ?? `the Studio answered ${status}`;
}

/** The sentence the Cinema panels show for an answer that is no good: what the server said went wrong, or the HTTP status. */
export function httpSentence(status: number, answer: { error?: string }): string {
  return answer.error ?? `HTTP ${status}`;
}

/** Sends one request; answers with what came back, or throws the sentence that says why not. */
export async function ask<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  } catch {
    throw new Error("The Studio is not running.");
  }
  const answer = (await readResponseJson(res)) as (T & { error?: string }) | null;
  if (!res.ok || !answer) throw new Error(noAnswerSentence(res.status, answer));
  return answer;
}
