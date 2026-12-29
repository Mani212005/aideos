/**
 * File Description: The requests the Edit-stage panels send to the Studio (clips, reel, soundtrack, footage, media bin, agent cancel, Cinema, Design, YouTube), each one a plain function so the words a person reads can be tested. Each one says its own sentence for a refusal that says nothing; the rest (no connection, an answer that cannot be read) is said by state/ask.ts.
 * Inputs and outputs: ids, files and bodies -> the JSON the Studio answered (typed by the caller), or an Error whose message the owner can read.
 * Used by: editor/src/components/DesignView.tsx, editor/src/state/useDesignOverview.ts, editor/src/components/cinema/CinemaShotInspector.tsx, CinemaLookScout.tsx, UserAssetsPanel.tsx, ReelPanel.tsx, SoundtrackPanel.tsx, LookFootage.tsx, AssetBin.tsx, YouTubePanel.tsx, YouTubeAccount.tsx, shell/AgentSheet.tsx.
 */

import { answerOf, jsonInit, noAnswerSentence, reply, send } from "./ask";

/** The clips of one film with the previews switch. */
export function listAssets<T>(filmId: string): Promise<T> {
  return send<T>(`/api/assets/list?film=${encodeURIComponent(filmId)}`, undefined, "Your clips could not be listed.");
}

/** Turns the previews switch on or off. */
export function setAssetPreviews<T>(allowed: boolean): Promise<T> {
  return send<T>("/api/assets/previews", jsonInit("POST", { allowed }), "The switch could not be saved.");
}

/** Adds one clip to the film. */
export async function uploadAsset(filmId: string, file: File): Promise<void> {
  await send(`/api/assets/upload?film=${encodeURIComponent(filmId)}&filename=${encodeURIComponent(file.name)}`, { method: "POST", body: file }, `${file.name} could not be added.`);
}

/** Starts (or retries) the tagging of one clip. */
export async function tagAsset(filmId: string, id: string, retry: boolean): Promise<void> {
  await send(`/api/assets/tag?film=${encodeURIComponent(filmId)}&id=${encodeURIComponent(id)}${retry ? "&retry=1" : ""}`, { method: "POST" }, "Tagging could not start.");
}

/** Saves the faces consent note of one clip. */
export async function saveAssetConsent(filmId: string, id: string, note: string): Promise<void> {
  await send(`/api/assets/consent?film=${encodeURIComponent(filmId)}&id=${encodeURIComponent(id)}`, jsonInit("POST", { note }), "The note could not be saved.");
}

/** The stage in brackets that the server puts before an error is for the command line. */
function withoutStage(sentence: string): string {
  return sentence.replace(/^\[\w+\] /, "");
}

/** Reads (or, with `rebuild`, builds) the reel of one film. */
export async function reelOf<T>(filmId: string, rebuild: boolean): Promise<T> {
  const answer = await reply<T>(`/api/reel/${encodeURIComponent(filmId)}`, rebuild ? { method: "POST" } : undefined);
  try {
    return answerOf(answer, (status) => `Reel request failed (${status}).`);
  } catch (error) {
    throw new Error(withoutStage(error instanceof Error ? error.message : String(error)));
  }
}

/** Asks the Studio for one change of the soundtrack; answers the JSON for the caller to check. */
export function changeSoundtrack(filmId: string, body: unknown): Promise<Record<string, unknown>> {
  return send<Record<string, unknown>>(`/api/soundtrack/${filmId}`, jsonInit("POST", body));
}

/** Asks the Studio for the address of one audio-library track to audition. */
export function previewTrack(item: string): Promise<Record<string, unknown>> {
  return send<Record<string, unknown>>(`/api/audio-library/${encodeURIComponent(item)}/preview`, { method: "POST" });
}

/** Starts the footage job of one shot. */
export async function startFootage(body: unknown): Promise<void> {
  const answer = await reply<{ ok?: boolean }>("/api/broll/generate", jsonInit("POST", body));
  const data = answerOf(answer);
  if (data.ok === false) throw new Error(data.error || noAnswerSentence(answer.status, null));
}

/** Adds one file to the media bin; answers the asset it became. */
export function uploadMedia<T>(filename: string, base64Data: string): Promise<T> {
  return send<T>("/api/media/upload", jsonInit("POST", { filename, base64Data }), "Upload failed");
}

/** Stops the task the agent is running. */
export async function cancelAgent(): Promise<void> {
  await send("/api/agent/cancel", { method: "POST" });
}

/** What the Design view shows of one film. */
export function designOverview<T>(filmId: string, signal: AbortSignal): Promise<T> {
  return send<T>(`/api/design/${filmId}`, { signal });
}

/** Posts to a design action and returns its JSON body; a refusal says its reason first, then its error text. */
export async function postDesignAction<T>(path: string, body: unknown): Promise<T> {
  const answer = await reply<T & { reason?: string }>(`/api/design/${path}`, jsonInit("POST", body));
  if (!answer.ok && answer.data?.reason) throw new Error(answer.data.reason);
  return answerOf(answer);
}

/** The resolved Cinema project of a film (what it is, its timeline, its manifest). */
export function cinemaProject<T>(body: unknown, signal?: AbortSignal): Promise<T> {
  return send<T>("/api/cinema/project", { ...jsonInit("POST", body), signal });
}

/** Renders one Cinema shot. */
export function cinemaShotRender<T>(body: unknown): Promise<T> {
  return send<T>("/api/cinema/shot-render", jsonInit("POST", body));
}

/** Renders or retrieves a cached real PNG still for one Cinema shot. */
export function cinemaShotStill<T>(body: unknown, signal?: AbortSignal): Promise<T> {
  return send<T>("/api/cinema/shot-still", { ...jsonInit("POST", body), signal });
}

/** Renders the look tests of a Cinema manifest. */
export function cinemaLookTests<T>(body: unknown): Promise<T> {
  return send<T>("/api/cinema/look-tests", jsonInit("POST", body));
}

/** Asks one YouTube route for its state (a body makes it one step). */
export function youtubeStep<T>(path: string, init?: RequestInit): Promise<T> {
  return send<T>(path, init, (status) => `the Studio answered ${status}`);
}
