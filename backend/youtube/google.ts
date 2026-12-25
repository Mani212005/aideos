/**
 * File Description: What aideos knows about Google's side of the YouTube connection: the official addresses, the two read-only permissions it may ask for, and one plain sentence for every way Google can refuse. AIDEOS_YOUTUBE_TEST_SERVER points all addresses at a stand-in server for tests; it must be on this machine and needs AIDEOS_SECRETS_DIR, so the owner's real sign-in can never be sent to it.
 * Inputs and outputs: a request to Google -> its answer, or a YoutubeProblem that says in one sentence what happened and what to do.
 * Used by: backend/youtube/account.ts, backend/youtube/reader.ts, backend/youtube/vault.ts.
 */

import { z } from "zod";
import { environment } from "../env";

/** The only permissions aideos asks for. Both can only read, and neither covers revenue. */
export const YOUTUBE_SCOPES = ["https://www.googleapis.com/auth/youtube.readonly", "https://www.googleapis.com/auth/yt-analytics.readonly"] as const;

/** Google's page that turns on the three YouTube services in one go. */
export const ENABLE_SERVICES_PAGE = "https://console.cloud.google.com/flows/enableapi?apiid=youtube.googleapis.com,youtubeanalytics.googleapis.com,youtubereporting.googleapis.com";

/** The longest one request may take. */
const REQUEST_MS = 30_000;

const PROBLEMS = {
  "not-connected": "YouTube is not connected. Press Connect YouTube in the Studio's Check lens, or run `aideos youtube connect`.",
  "no-client": "Google's app file is missing. Choose it in the Studio's Check lens, or run `aideos youtube connect --client <file>`; docs/YOUTUBE_NUMBERS.md says how to get it.",
  "bad-client": "This is not the file Google gives for a Desktop app. Download the JSON file of a client with the type Desktop app and choose that one.",
  "client-gone": "Google does not accept this app file any more. Download a new one from Google and choose it.",
  "still-connected": "Disconnect YouTube before choosing another app file.",
  denied: "You did not allow access on the Google page, so nothing was connected. Connect again if that was a mistake.",
  "missing-permission": "Google did not give exactly the two read-only permissions, so nothing was connected. Connect again and leave both boxes ticked.",
  "no-channel": "The account you chose has no YouTube channel, so nothing was connected. Connect again and choose the account of your channel.",
  "timed-out": "The sign-in was not finished within 10 minutes. Connect again when you are ready.",
  cancelled: "The sign-in was stopped, so nothing was connected.",
  expired: "The sign-in ran out, which Google does after 7 days for an app in test mode. Connect YouTube again; the numbers already read are kept.",
  revoked: "Google no longer accepts this sign-in, most likely because access was removed in the Google account. Connect YouTube again; the numbers already read are kept.",
  offline: "Google could not be reached. Check the internet connection and try again.",
  "daily-limit": "YouTube's free daily limit is used up. It starts again at midnight Pacific time, so try again tomorrow.",
  "too-fast": "YouTube asked for a short pause. Try again in a few minutes.",
  "services-off": `The YouTube services are not turned on in your Google project. Turn them on at ${ENABLE_SERVICES_PAGE} and try again in a few minutes.`,
  "google-down": "Google has a problem on its side right now. Try again later.",
} as const;

export type ProblemKind = keyof typeof PROBLEMS;

/** A known way the connection can fail, told in plain words. */
export class YoutubeProblem extends Error {
  readonly kind: ProblemKind;

  constructor(kind: ProblemKind) {
    super(PROBLEMS[kind]);
    this.name = "YoutubeProblem";
    this.kind = kind;
  }
}

/** The stand-in server of a test, or null for the real Google. */
export function testServer(): string | null {
  const address = environment.AIDEOS_YOUTUBE_TEST_SERVER;
  if (!address) return null;
  const url = new URL(address);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") throw new Error("AIDEOS_YOUTUBE_TEST_SERVER must be an http://127.0.0.1 address");
  if (!environment.AIDEOS_SECRETS_DIR) throw new Error("AIDEOS_YOUTUBE_TEST_SERVER needs AIDEOS_SECRETS_DIR, so a real sign-in is never used in a test");
  return url.origin;
}

/** Where each Google service answers. */
export function googleAddresses() {
  const server = testServer();
  return {
    signIn: server ? `${server}/o/oauth2/v2/auth` : "https://accounts.google.com/o/oauth2/v2/auth",
    token: `${server ?? "https://oauth2.googleapis.com"}/token`,
    revoke: `${server ?? "https://oauth2.googleapis.com"}/revoke`,
    channels: `${server ?? "https://www.googleapis.com"}/youtube/v3/channels`,
    analytics: `${server ?? "https://youtubeanalytics.googleapis.com"}/v2/reports`,
    reporting: `${server ?? "https://youtubereporting.googleapis.com"}/v1`,
  };
}

const refusalSchema = z.object({
  error: z.object({
    message: z.string().optional(),
    status: z.string().optional(),
    errors: z.array(z.object({ reason: z.string().optional() })).optional(),
    details: z.array(z.object({ reason: z.string().optional() })).optional(),
  }),
});

// Turns a refused request into the sentence that fits it, or into Google's own words when the case is unknown.
async function refusal(response: Response): Promise<Error> {
  const text = await response.text().catch(() => "");
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Some refusals are not JSON; the status still tells the case.
  }
  const error = refusalSchema.safeParse(body).data?.error;
  const reasons = [...(error?.errors ?? []), ...(error?.details ?? [])].map((one) => one.reason);
  const has = (...names: string[]) => names.some((name) => reasons.includes(name));
  if (response.status === 401) return new YoutubeProblem("revoked");
  if (has("SERVICE_DISABLED", "accessNotConfigured")) return new YoutubeProblem("services-off");
  if (has("quotaExceeded", "dailyLimitExceeded")) return new YoutubeProblem("daily-limit");
  if (response.status === 429 || has("rateLimitExceeded", "userRateLimitExceeded", "RATE_LIMIT_EXCEEDED")) return new YoutubeProblem(/per ?day/i.test(text) ? "daily-limit" : "too-fast");
  if (response.status >= 500) return new YoutubeProblem("google-down");
  return new Error(`YouTube refused the request (${response.status})${error?.message ? `: ${error.message}` : ""}`);
}

/** Sends one request to Google; a missing network becomes one plain sentence. The answer may still be a refusal. */
export async function askGoogle(url: string, init: RequestInit = {}, send: typeof fetch = fetch): Promise<Response> {
  try {
    return await send(url, { ...init, signal: AbortSignal.timeout(REQUEST_MS) });
  } catch {
    // A runtime's own network errors differ between Node and Bun, and all of them mean no answer came.
    throw new YoutubeProblem("offline");
  }
}

/** Sends one request with an access token and returns the answer; a refusal is thrown in plain words. */
export async function askWithToken(url: string, accessToken: string, init: RequestInit = {}, send: typeof fetch = fetch): Promise<Response> {
  const response = await askGoogle(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${accessToken}` } }, send);
  if (!response.ok) throw await refusal(response);
  return response;
}
