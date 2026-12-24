/**
 * File Description: Reads the numbers of linked films from YouTube's official read-only APIs, given a connection. Views, watch time and retention come from the YouTube Analytics API. Click rate comes from the YouTube Reporting API, which makes one file a day once a reporting job exists; the first read asks YouTube to start that job (it changes nothing viewers can see). There is no sign-in here: `youtubeConnection` is the one place it will plug in, and it answers null until then.
 * Inputs and outputs: a connection (access token and fetch) and linked records -> the same records with a new reading and click days, plus a plain note when click rate is not ready.
 * Used by: backend/youtube/cli.ts, backend/youtube/routes.ts.
 */

import { z } from "zod";
import { readReachCsv, toReading, type YoutubeRecord } from "./numbers";

const ANALYTICS = "https://youtubeanalytics.googleapis.com/v2/reports";
const REPORTING = "https://youtubereporting.googleapis.com/v1";
const REACH_REPORT = "channel_reach_basic_a1";
/** The longest one request may take. */
const REQUEST_MS = 30_000;

/** The read-only permission the sign-in must ask for. */
export const YOUTUBE_SCOPE = "https://www.googleapis.com/auth/yt-analytics.readonly";

/** What a sign-in will provide. */
export interface YoutubeConnection {
  accessToken: () => Promise<string>;
  fetch: typeof fetch;
}

/** Shown wherever numbers would be refreshed before a sign-in exists. */
export const NOT_CONNECTED = "YouTube is not connected. The sign-in step has not been built yet, so numbers cannot be refreshed.";

/** The signed-in connection, or null. The sign-in is not built, so this is always null today. */
export function youtubeConnection(): YoutubeConnection | null {
  return null;
}

// Sends one authorized request and returns the answer, with YouTube's own words when it refuses.
async function request(connection: YoutubeConnection, url: string, init: RequestInit = {}): Promise<Response> {
  const response = await connection.fetch(url, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${await connection.accessToken()}` },
    signal: AbortSignal.timeout(REQUEST_MS),
  });
  if (response.ok) return response;
  const reason = z.object({ error: z.object({ message: z.string() }) }).safeParse(await response.json().catch(() => null));
  throw new Error(`YouTube refused the request (${response.status})${reason.success ? `: ${reason.data.error.message}` : ""}`);
}

// Asks the Analytics API for metrics of one film between two days.
async function analytics(connection: YoutubeConnection, record: YoutubeRecord, through: string, metrics: string, dimensions?: string): Promise<unknown> {
  const query = new URLSearchParams({ ids: "channel==MINE", startDate: record.publishedOn, endDate: through, metrics, filters: `video==${record.videoId}` });
  if (dimensions) query.set("dimensions", dimensions);
  return (await request(connection, `${ANALYTICS}?${query}`)).json();
}

const jobsSchema = z.object({ jobs: z.array(z.object({ id: z.string(), reportTypeId: z.string() })).optional(), nextPageToken: z.string().optional() });
const reportsSchema = z.object({
  reports: z.array(z.object({ startTime: z.string(), createTime: z.string(), downloadUrl: z.string() })).optional(),
  nextPageToken: z.string().optional(),
});

// Reads every page of a Reporting API list.
async function pages<T extends { nextPageToken?: string }>(connection: YoutubeConnection, path: string, schema: z.ZodType<T>): Promise<T[]> {
  const all: T[] = [];
  let token: string | undefined;
  do {
    const page = schema.parse(await (await request(connection, `${REPORTING}/${path}${token ? `?pageToken=${encodeURIComponent(token)}` : ""}`)).json());
    all.push(page);
    token = page.nextPageToken;
  } while (token);
  return all;
}

// Downloads the newest version of every day's reach file and reads it. YouTube replaces a day by publishing it again, so the latest one wins.
async function readReach(connection: YoutubeConnection): Promise<{ films: Map<string, YoutubeRecord["reach"]>; note?: string }> {
  const films = new Map<string, YoutubeRecord["reach"]>();
  const job = (await pages(connection, "jobs", jobsSchema)).flatMap((page) => page.jobs ?? []).find((one) => one.reportTypeId === REACH_REPORT);
  if (!job) {
    await request(connection, `${REPORTING}/jobs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reportTypeId: REACH_REPORT, name: "AIDeos click rate" }) });
    return { films, note: "Click rate is not ready: YouTube was just asked to start the daily reach file, which takes up to 48 hours." };
  }
  const newest = new Map<string, { createTime: string; downloadUrl: string }>();
  for (const report of (await pages(connection, `jobs/${encodeURIComponent(job.id)}/reports`, reportsSchema)).flatMap((page) => page.reports ?? [])) {
    const known = newest.get(report.startTime);
    if (!known || Date.parse(report.createTime) > Date.parse(known.createTime)) newest.set(report.startTime, report);
  }
  if (newest.size === 0) return { films, note: "Click rate is not ready: YouTube has not made its first daily reach file yet." };
  for (const { downloadUrl } of newest.values()) {
    // The token goes only to Google's own API host, whatever address the answer names.
    if (!/^https:\/\/youtubereporting\.googleapis\.com\//.test(downloadUrl)) throw new Error("YouTube named a download address outside its reporting service");
    for (const [videoId, days] of readReachCsv(await (await request(connection, downloadUrl)).text())) films.set(videoId, { ...films.get(videoId), ...days });
  }
  return { films };
}

/** Reads the newest numbers of every linked film. A failed click-rate read never loses the views and retention; it is told in the note. */
export async function readNumbers(connection: YoutubeConnection, records: Map<string, YoutubeRecord>, now = new Date()): Promise<{ records: Map<string, YoutubeRecord>; note?: string }> {
  const through = now.toISOString().slice(0, 10);
  const updated = new Map<string, YoutubeRecord>();
  for (const [filmId, record] of records) {
    const totals = await analytics(connection, record, through, "views,averageViewDuration,averageViewPercentage");
    const retention = await analytics(connection, record, through, "audienceWatchRatio", "elapsedVideoTimeRatio");
    const reading = toReading(totals, retention, through, now.toISOString());
    updated.set(filmId, { ...record, readings: [...record.readings.filter((one) => one.through !== through), reading] });
  }
  let note: string | undefined;
  try {
    const reach = await readReach(connection);
    note = reach.note;
    for (const [filmId, record] of updated) updated.set(filmId, { ...record, reach: { ...record.reach, ...reach.films.get(record.videoId) } });
  } catch (error) {
    note = `Click rate could not be read: ${error instanceof Error ? error.message : String(error)}`;
  }
  return { records: updated, note };
}
