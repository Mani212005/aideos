/**
 * File Description: The one way the Studio page sends a request to the Studio server: it answers with the JSON that came back, or throws the sentence that says why not. A person never reads the browser's own text and never nothing: no connection says "The Studio is not running.", an answer that cannot be read says "The Studio did not answer (status).", a refused request says what the server said, else the sentence of the place that asked.
 * Inputs and outputs: a path, a method and an optional body -> the answer (typed by the caller), or an Error whose message the owner can read.
 * Used by: editor/src/state/useFilmTeam.ts, editor/src/state/useConnections.ts, editor/src/state/useAgentStatus.ts, editor/src/state/useFilmChat.ts, editor/src/components/chat/ApprovalCard.tsx, editor/src/components/team/WordsPage.tsx, editor/src/components/YouTubePanel.tsx, editor/src/components/YouTubeAccount.tsx, editor/src/utils/followVoice.ts, editor/src/components/cinema/CinemaShotInspector.tsx, editor/src/components/cinema/CinemaLookScout.tsx.
 */

/** What a person reads when there is no connection to the Studio. */
const NOT_RUNNING = "The Studio is not running.";

/** The sentence for an answer that cannot be read, or a refusal that says nothing: that the Studio did not answer (with the status). */
export function noAnswerSentence(status: number, answer: { error?: string } | null): string {
  return answer?.error || `The Studio did not answer (${status}).`;
}

/** The words "the Studio answered (status)" of the YouTube panels, to pass as the sentence of the place. */
export function answered(status: number): string {
  return `the Studio answered ${status}`;
}

/** The sentence the voice follower shows for an answer that is no good: what the server said went wrong, or the status it answered with. */
export function answeredSentence(status: number, answer: { error?: string }): string {
  return answer.error ?? answered(status);
}

/** The sentence the Cinema panels show for an answer that is no good: what the server said went wrong, or the HTTP status. */
export function httpSentence(status: number, answer: { error?: string }): string {
  return answer.error ?? `HTTP ${status}`;
}

/** What a place says when the server refuses and says nothing: fixed words, or words that name the status. */
export type OwnSentence = string | ((status: number) => string);

/** One answer: whether it was good, its status, and its JSON (null when the body is empty or is not JSON, for example a proxy page). */
export interface Reply<T> {
  ok: boolean;
  status: number;
  data: (T & { error?: string }) | null;
}

/** The JSON request that most places send: a method and a body. */
export function jsonInit(method: string, body: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

/** Sends one request and reads the answer whatever its status; throws "The Studio is not running." when there is no connection (a stopped request is passed on as it is). */
export async function reply<T = unknown>(path: string, init?: RequestInit): Promise<Reply<T>> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new Error(NOT_RUNNING);
  }
  let data: Reply<T>["data"] = null;
  try {
    data = JSON.parse(await res.text()) as Reply<T>["data"];
  } catch {
    // Not JSON: the status says what happened.
  }
  return { ok: res.ok, status: res.status, data };
}

/** What a refused request says: the server's own text (an empty text counts as none), else the sentence of the place, else that the Studio did not answer. */
export function refusalSentence(refused: { status: number; data: { error?: string } | null }, own?: OwnSentence): string {
  return refused.data?.error || (typeof own === "function" ? own(refused.status) : own) || noAnswerSentence(refused.status, null);
}

/** The JSON of a good answer; throws the sentence that says why not for a refusal or for an answer that cannot be read. */
export function answerOf<T>(answer: Reply<T>, own?: OwnSentence): T & { error?: string } {
  if (!answer.ok) throw new Error(refusalSentence(answer, own));
  if (answer.data === null) throw new Error(noAnswerSentence(answer.status, null));
  return answer.data;
}

/** The sentence the Cinema panels show for an answer that is no good: what the server said went wrong, or the HTTP status. */
export function httpSentence(status: number, answer: { error?: string }): string {
  return answer.error ?? `HTTP ${status}`;
}

/** Sends one request; answers with what came back, or throws the sentence that says why not. */
export async function send<T>(path: string, init?: RequestInit, own?: OwnSentence): Promise<T & { error?: string }> {
  return answerOf(await reply<T>(path, init), own);
}

/** Sends one JSON request; answers with what came back, or throws the sentence that says why not. */
export async function ask<T>(path: string, method = "GET", body?: unknown, own?: OwnSentence): Promise<T> {
  return send<T>(path, body === undefined ? { method } : jsonInit(method, body), own);
}
