/**
 * File Description: The YouTube numbers of one film: what is stored (views, how much of the film people watch, the retention curve, and click rate per day), and the pure readers of the two official answers they come from (a YouTube Analytics API result table, and the daily "reach" CSV of the YouTube Reporting API, the only official source of click rate). A number YouTube did not give stays null and is never guessed.
 * Inputs and outputs: raw API answers -> typed readings; a stored record -> the summary people see.
 * Used by: backend/youtube/reader.ts, backend/youtube/store.ts, backend/youtube/cli.ts, backend/youtube/routes.ts, editor/src/components/YouTubePanel.tsx (types).
 */

import { z } from "zod";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected a YYYY-MM-DD date");
const count = z.number().int().nonnegative();

/** One point of the retention curve: how far into the film (0 to 1), and views of that moment per view of the film (above 1 when people replay it). */
const retentionPointSchema = z.strictObject({ at: z.number().min(0).max(1), watching: z.number().nonnegative() });

/** What YouTube said about the film from its publish day up to one day. */
const readingSchema = z.strictObject({
  through: day,
  readAt: z.string(),
  views: count.nullable(),
  averageViewSeconds: z.number().nonnegative().nullable(),
  averageViewPercent: z.number().nonnegative().nullable(),
  retention: z.array(retentionPointSchema),
});

/** Thumbnail showings of one day, and the share of them that were clicked (0 to 1). */
const reachDaySchema = z.strictObject({ impressions: count, clickRate: z.number().min(0).max(1) });

export const youtubeRecordSchema = z.strictObject({
  schema: z.literal("aideos.youtube/1"),
  videoId: z.string().regex(/^[\w-]{11}$/, "a YouTube video id has 11 characters"),
  publishedOn: day,
  /** Newest last; one reading per `through` day. */
  readings: z.array(readingSchema),
  /** Click data by day. YouTube deletes its daily files after 60 days, so every day read is kept here. */
  reach: z.record(day, reachDaySchema),
});

export type YoutubeRecord = z.infer<typeof youtubeRecordSchema>;
export type YoutubeReading = z.infer<typeof readingSchema>;
export type RetentionPoint = z.infer<typeof retentionPointSchema>;
export type ReachDay = z.infer<typeof reachDaySchema>;

/** The numbers people see for one film. */
export interface YoutubeSummary {
  videoId: string;
  through: string | null;
  views: number | null;
  averageViewSeconds: number | null;
  averageViewPercent: number | null;
  retention: RetentionPoint[];
  impressions: number | null;
  /** Clicks per thumbnail showing (0 to 1) over the days that have click data. */
  clickRate: number | null;
  clickDays: { from: string; to: string } | null;
}

const resultTableSchema = z.object({
  columnHeaders: z.array(z.object({ name: z.string() })),
  rows: z.array(z.array(z.union([z.string(), z.number(), z.null()]))).optional(),
});

/** Reads the rows of an Analytics API answer by column name, so a changed column order cannot swap two numbers. No rows means YouTube has no data yet. */
export function readResultTable(answer: unknown): Array<Record<string, string | number | null>> {
  const table = resultTableSchema.parse(answer);
  return (table.rows ?? []).map((row) => {
    if (row.length !== table.columnHeaders.length) throw new Error(`a YouTube answer row has ${row.length} values for ${table.columnHeaders.length} columns`);
    return Object.fromEntries(table.columnHeaders.map((header, i) => [header.name, row[i]]));
  });
}

// One number of a row, or null when YouTube left it out.
function numberOf(row: Record<string, string | number | null> | undefined, name: string): number | null {
  const value = row?.[name];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Makes one reading from the two Analytics API answers of a film. */
export function toReading(totals: unknown, retention: unknown, through: string, readAt: string): YoutubeReading {
  const total = readResultTable(totals)[0];
  const points = readResultTable(retention).flatMap((row) => {
    const at = numberOf(row, "elapsedVideoTimeRatio");
    const watching = numberOf(row, "audienceWatchRatio");
    return at === null || watching === null ? [] : [{ at, watching }];
  });
  return readingSchema.parse({
    through,
    readAt,
    views: numberOf(total, "views"),
    averageViewSeconds: numberOf(total, "averageViewDuration"),
    averageViewPercent: numberOf(total, "averageViewPercentage"),
    retention: points.sort((a, b) => a.at - b.at),
  });
}

/** Reads one `channel_reach_basic_a1` file: video id -> day -> showings and click rate. */
export function readReachCsv(csv: string): Map<string, Record<string, ReachDay>> {
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim() !== "");
  const names = (lines.shift() ?? "").split(",").map((name) => name.trim());
  const column = (name: string) => {
    const at = names.indexOf(name);
    if (at < 0) throw new Error(`the YouTube reach file has no "${name}" column`);
    return at;
  };
  const [date, video, shown, rate] = ["date", "video_id", "video_thumbnail_impressions", "video_thumbnail_impressions_ctr"].map(column);
  const films = new Map<string, Record<string, ReachDay>>();
  for (const line of lines) {
    const cells = line.split(",").map((cell) => cell.trim());
    const on = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(cells[date] ?? "");
    const clickRate = Number(cells[rate]);
    if (!on || cells.length !== names.length) throw new Error(`the YouTube reach file has a row that cannot be read: ${line.slice(0, 80)}`);
    // YouTube documents this column as clicks divided by impressions. A larger value would mean another unit, and guessing could be wrong by 100 times.
    if (!(clickRate >= 0 && clickRate <= 1)) throw new Error(`the YouTube reach file gives a click rate of ${cells[rate]}, not a share from 0 to 1`);
    const days = films.get(cells[video]) ?? {};
    days[`${on[1]}-${on[2]}-${on[3]}`] = reachDaySchema.parse({ impressions: Number(cells[shown]), clickRate });
    films.set(cells[video], days);
  }
  return films;
}

/** The newest numbers of a film, with click rate weighted by how often the thumbnail was shown each day. */
export function summarize(record: YoutubeRecord): YoutubeSummary {
  const latest = record.readings[record.readings.length - 1] as YoutubeReading | undefined;
  const days = Object.keys(record.reach).sort();
  const impressions = days.reduce((sum, on) => sum + record.reach[on].impressions, 0);
  const clicks = days.reduce((sum, on) => sum + record.reach[on].impressions * record.reach[on].clickRate, 0);
  return {
    videoId: record.videoId,
    through: latest?.through ?? null,
    views: latest?.views ?? null,
    averageViewSeconds: latest?.averageViewSeconds ?? null,
    averageViewPercent: latest?.averageViewPercent ?? null,
    retention: latest?.retention ?? [],
    impressions: days.length ? impressions : null,
    clickRate: impressions > 0 ? clicks / impressions : null,
    clickDays: days.length ? { from: days[0], to: days[days.length - 1] } : null,
  };
}

/** Where the film loses the most viewers over one twentieth of its length, after the opening (which always falls): the position and the share lost, or null without a curve. */
export function biggestDrop(retention: RetentionPoint[]): { at: number; lost: number } | null {
  const step = Math.max(1, Math.round(retention.length / 20));
  let worst: { at: number; lost: number } | null = null;
  for (let i = step; i + step < retention.length; i++) {
    const lost = retention[i].watching - retention[i + step].watching;
    if (lost > 0 && (!worst || lost > worst.lost)) worst = { at: retention[i].at, lost };
  }
  return worst;
}

/** The video id inside a YouTube address (watch, youtu.be, shorts, live, embed) or a bare id; null when there is none. */
export function videoIdFrom(text: string): string | null {
  const value = text.trim();
  if (/^[\w-]{11}$/.test(value)) return value;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^(www|m|music)\./, "");
    const id = host === "youtu.be" ? url.pathname.slice(1)
      : host !== "youtube.com" ? null
      : url.searchParams.get("v") ?? /^\/(?:shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[1];
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}
