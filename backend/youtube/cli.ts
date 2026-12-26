/**
 * File Description: The `aideos youtube` commands: `link` ties a film to its published video, `numbers` shows the stored views, watch time, retention and click rate of one film or all of them, `connect`, `status` and `disconnect` manage the owner's read-only sign-in, and `refresh` reads new numbers.
 * Inputs and outputs: film ids, YouTube addresses and Google's app file -> readable tables or JSON on stdout; exit code 1 with the reason when something cannot be done.
 * Used by: backend/cli.ts, bin/aideos.
 */

import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { environment } from "../env";
import { callerWorkingDirectory } from "../paths";
import { biggestDrop, summarize, type YoutubeSummary } from "./numbers";

// Runs one command and turns a failure into a plain message and exit code 1.
async function run(action: () => void | Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

// A share (0 to 1) as a percentage, or a dash when YouTube gave none.
function percent(share: number | null, digits = 1): string {
  return share === null ? "-" : `${(share * 100).toFixed(digits)}%`;
}

/** One film's numbers as readable lines. */
export function formatSummary(filmId: string, summary: YoutubeSummary): string {
  if (summary.through === null && summary.clickRate === null) return `${filmId}  (${summary.videoId})\n  no numbers read yet`;
  const drop = biggestDrop(summary.retention);
  return [
    `${filmId}  (${summary.videoId})  through ${summary.through ?? "-"}`,
    `  views          ${summary.views === null ? "-" : summary.views.toLocaleString("en-US")}`,
    `  watched        ${percent(summary.averageViewPercent === null ? null : summary.averageViewPercent / 100)} of the film${summary.averageViewSeconds === null ? "" : `, ${Math.round(summary.averageViewSeconds)} s on average`}`,
    `  click rate     ${percent(summary.clickRate)}${summary.impressions === null ? "" : ` of ${summary.impressions.toLocaleString("en-US")} thumbnail showings`}${summary.clickDays ? `, ${summary.clickDays.from} to ${summary.clickDays.to}` : ""}`,
    ...(drop ? [`  biggest drop   ${percent(drop.lost, 0)} of viewers right after ${percent(drop.at, 0)} of the film`] : []),
  ].join("\n");
}

/** Registers the `youtube` command group. */
export function registerYoutubeCommands(program: Command): void {
  const youtube = program.command("youtube").description("Link films to their YouTube videos and show views, retention and click rate");
  youtube.command("link <film> <address>").description("Tie a film to its YouTube video (address or 11 character id)").requiredOption("--published <YYYY-MM-DD>", "the day it was published")
    .action((film: string, address: string, options: { published: string }) => run(async () => {
      const { linkFilm } = await import("./store");
      const record = linkFilm(film, address, options.published);
      console.log(`${film} is linked to video ${record.videoId}, published ${record.publishedOn}`);
    }));
  youtube.command("numbers [film]").description("Show the stored numbers of one film, or of every linked film").option("--json", "print JSON")
    .action((film: string | undefined, options: { json?: boolean }) => run(async () => {
      const { linkedFilms, readRecord } = await import("./store");
      const record = film === undefined ? null : readRecord(film);
      if (film !== undefined && !record) throw new Error(`"${film}" is not linked to a YouTube video`);
      const films = film !== undefined && record ? new Map([[film, record]]) : linkedFilms();
      const summaries = [...films].map(([id, one]) => ({ film: id, ...summarize(one) }));
      if (options.json) console.log(JSON.stringify(summaries, null, 2));
      else console.log(summaries.length ? summaries.map(({ film: id, ...one }) => formatSummary(id, one)).join("\n\n") : "No film is linked to a YouTube video yet.");
    }));
  youtube.command("connect").description("Connect your YouTube channel, read-only, by signing in on Google's page in your own browser").option("--client <file>", "the JSON file Google gives for a Desktop app (needed the first time)")
    .action((options: { client?: string }) => run(async () => {
      const [{ saveClientFile, startSignIn }, { spawnSyncBounded }] = await Promise.all([import("./account"), import("../proc")]);
      if (options.client) saveClientFile(fs.readFileSync(path.resolve(environment.AIDEOS_CALLER_CWD || callerWorkingDirectory(), options.client), "utf8"));
      const attempt = await startSignIn();
      console.log(`Sign in on the Google page in your browser. If it did not open, use this address:\n${attempt.url}`);
      if (process.platform === "darwin") spawnSyncBounded("open", [attempt.url], { stdio: "ignore" });
      console.log(`Connected to ${await attempt.done}. Read the numbers with: aideos youtube refresh`);
    }));
  youtube.command("status").description("Say whether YouTube is connected")
    .action(() => run(async () => {
      const [{ accountStatus }, { NOT_CONNECTED }] = await Promise.all([import("./account"), import("./reader")]);
      const { channel, ended, endsAt } = accountStatus();
      console.log(channel === null ? ended ?? NOT_CONNECTED : `Connected to ${channel}${endsAt ? `, until ${endsAt.slice(0, 10)}` : ""}`);
    }));
  youtube.command("disconnect").description("Cancel the sign-in at Google and delete it from this machine").option("--forget-app", "delete Google's app file too")
    .action((options: { forgetApp?: boolean }) => run(async () => {
      const { disconnect } = await import("./account");
      console.log(await disconnect(options.forgetApp));
    }));
  youtube.command("refresh [film]").description("Read new numbers from YouTube (connect first)")
    .action((film: string | undefined) => run(async () => {
      const { refreshNumbers } = await import("./store");
      const { films, note } = await refreshNumbers(film);
      console.log(`Read new numbers for ${films.join(", ")}`);
      if (note) console.log(note);
    }));
}
