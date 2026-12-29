/**
 * File Description: Tests for the YouTube numbers: reading the official answers, storing them in the film's package, weighting click rate, and refusing to refresh without a connection. The sample answers in backend/testSupport/fixtures/youtube/ follow the formats Google documents; nothing here signs in or touches the network.
 * Inputs and outputs: sample answers through a stand-in connection -> stored records and summaries.
 * Used by: bun run test (the captain asked for this feature to be tested with recorded sample data).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { getVideosDir } from "../videoPackageLoader";
import { formatSummary } from "./cli";
import { biggestDrop, readReachCsv, summarize, videoIdFrom } from "./numbers";
import { NOT_CONNECTED, youtubeConnection, type YoutubeConnection } from "./reader";
import { linkFilm, readRecord, refreshNumbers } from "./store";

const FILM = "youtube-numbers-test";
const VIDEO = "SampleVid01";

// One sample answer from the fixtures folder.
const sample = (name: string) => fs.readFileSync(path.join(__dirname, "../testSupport/fixtures/youtube", name), "utf8");

// A stand-in for YouTube that answers from the samples and remembers every request.
function standIn(options: { hasJob?: boolean; reports?: unknown[]; empty?: boolean; brokenReach?: boolean } = {}): { connection: YoutubeConnection; asked: string[] } {
  const asked: string[] = [];
  const respond = async (input: unknown, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    asked.push(`${init.method ?? "GET"} ${url.hostname}${url.pathname}`);
    assert.equal((init.headers as Record<string, string>).Authorization, "Bearer sample-token");
    if (url.hostname === "youtubeanalytics.googleapis.com") {
      assert.equal(url.searchParams.get("filters"), `video==${VIDEO}`);
      if (options.empty) return new Response(JSON.stringify({ columnHeaders: [{ name: "views" }] }));
      return new Response(sample(url.searchParams.get("dimensions") ? "retention.json" : "totals.json"));
    }
    if (options.brokenReach) return new Response(JSON.stringify({ error: { message: "quota used up" } }), { status: 403 });
    if (url.pathname.endsWith("/reports")) return new Response(JSON.stringify({ reports: options.reports ?? [] }));
    if (url.pathname.endsWith("/jobs")) {
      if (init.method === "POST") return new Response("{}");
      return new Response(JSON.stringify({ jobs: options.hasJob ? [{ id: "job-1", reportTypeId: "channel_reach_basic_a1" }] : [] }));
    }
    return new Response(sample(path.basename(url.pathname)));
  };
  return { connection: { accessToken: async () => "sample-token", fetch: respond as typeof fetch }, asked };
}

// One entry of the list of daily files.
const report = (day: string, createTime: string, file: string) => ({ startTime: `${day}T08:00:00Z`, createTime, downloadUrl: `https://youtubereporting.googleapis.com/v1/media/${file}` });

before(() => {
  fs.mkdirSync(path.join(getVideosDir(), FILM), { recursive: true });
  fs.writeFileSync(path.join(getVideosDir(), FILM, "film.json"), "{}");
});
after(() => fs.rmSync(path.join(getVideosDir(), FILM), { recursive: true, force: true }));

test("a video address of any common form gives its id, and other addresses give none", () => {
  for (const address of [VIDEO, `https://youtu.be/${VIDEO}?t=3`, `https://www.youtube.com/watch?v=${VIDEO}&list=x`, `https://youtube.com/shorts/${VIDEO}`]) assert.equal(videoIdFrom(address), VIDEO);
  for (const address of ["", "hello", `https://example.com/watch?v=${VIDEO}`, "https://youtu.be/short"]) assert.equal(videoIdFrom(address), null);
});

test("a linked film reads, stores and sums up views, retention and click rate", async () => {
  linkFilm(FILM, `https://youtu.be/${VIDEO}`, "2026-12-01");
  const { connection } = standIn({ hasJob: true, reports: [
    // The corrected file of the second day comes first in the list; it still has to win over the older one.
    report("2026-12-02", "2026-12-05T00:00:00Z", "reach-2026-12-02.csv"),
    report("2026-12-02", "2026-12-03T00:00:00Z", "outdated.csv"),
    report("2026-12-01", "2026-12-02T00:00:00Z", "reach-2026-12-01.csv"),
  ] });
  assert.deepEqual(await refreshNumbers(FILM, connection), { films: [FILM], note: undefined });
  const record = readRecord(FILM);
  assert.ok(record);
  const summary = summarize(record);
  assert.equal(summary.views, 12840);
  assert.equal(summary.averageViewSeconds, 104);
  assert.equal(summary.averageViewPercent, 47.83);
  assert.equal(summary.retention.length, 100);
  assert.equal(summary.impressions, 4000);
  // 80 clicks of 1000 showings and 120 of 3000: 200 of 4000, not the plain average of 8% and 4%.
  assert.ok(Math.abs((summary.clickRate ?? 0) - 0.05) < 1e-9);
  assert.deepEqual(summary.clickDays, { from: "2026-12-01", to: "2026-12-02" });
  const drop = biggestDrop(summary.retention);
  assert.ok(drop && drop.at > 0.05);
  assert.match(formatSummary(FILM, summary), /12,?840/);
});

test("a second read on the same day replaces that reading and keeps older click days", async () => {
  await refreshNumbers(FILM, standIn({ hasJob: true }).connection);
  const record = readRecord(FILM);
  assert.equal(record?.readings.length, 1);
  assert.equal(Object.keys(record?.reach ?? {}).length, 2);
});

test("linking another video never mixes or drops stored numbers", () => {
  assert.throws(() => linkFilm(FILM, "OtherVideo1", "2026-12-01"), /already has numbers/);
  assert.equal(linkFilm(FILM, VIDEO, "2026-12-01").readings.length, 1);
});

test("numbers YouTube did not give stay empty, and a failed click-rate read keeps the views", async () => {
  const early = await refreshNumbers(FILM, standIn({ empty: true }).connection);
  assert.match(early.note ?? "", /48 hours/);
  assert.equal(readRecord(FILM)?.readings[0].views, null);
  const broken = await refreshNumbers(FILM, standIn({ brokenReach: true }).connection);
  assert.match(broken.note ?? "", /quota used up/);
  assert.equal(readRecord(FILM)?.readings[0].views, 12840);
});

test("the first read asks YouTube once to start the daily click file", async () => {
  const { connection, asked } = standIn();
  await refreshNumbers(FILM, connection);
  assert.deepEqual(asked.filter((one) => one.startsWith("POST")), ["POST youtubereporting.googleapis.com/v1/jobs"]);
});

test("the token is never sent to an address outside YouTube's reporting service", async () => {
  const { connection, asked } = standIn({ hasJob: true, reports: [{ ...report("2026-12-01", "2026-12-02T00:00:00Z", "x"), downloadUrl: "https://example.com/x.csv" }] });
  assert.match((await refreshNumbers(FILM, connection)).note ?? "", /outside its reporting service/);
  assert.ok(asked.every((one) => !one.includes("example.com")));
});

test("a click rate in another unit is refused instead of shown 100 times too large", () => {
  assert.throws(() => readReachCsv(sample("reach-2026-12-01.csv").replace("0.08", "8.0")), /not a share from 0 to 1/);
});

test("without a sign-in nothing is read", async () => {
  assert.equal(youtubeConnection(), null);
  await assert.rejects(refreshNumbers(FILM), new Error(NOT_CONNECTED));
});
