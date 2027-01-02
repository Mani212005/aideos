/**
 * File Description: Command-line interface for `aideos audio fetch`, `verify`, `profile`, and `import`.
 * Inputs and outputs: CLI arguments -> downloads, validates, or imports audio library assets.
 * Used by: backend/cli.ts, bin/aideos.
 */

import { callerWorkingDirectory } from "../paths";
import { formatDurationSec } from "../formatDurationSec";

import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import type { AudioLibraryVerifyReport, AudioFetchItemResult } from "./library";
import type { AudioItem } from "./schema";

/** Loads the audio library implementation only when an audio command runs, so every other command starts without it. */
const loadLibrary = () => import("./library");

// Formats a byte count into a human-readable string.
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// Formats an AudioLibraryVerifyReport into human-readable terminal output.
export function formatVerifyReport(report: AudioLibraryVerifyReport): string {
  const lines: string[] = [];
  lines.push(`Audio library verification: ${report.ok ? "PASS" : "FAIL"}`);
  lines.push(`Cache location: ${path.relative(callerWorkingDirectory(), report.cacheDir) || report.cacheDir}`);
  lines.push("");

  for (const item of report.results) {
    const durStr = item.kind === "music" ? `, ${formatDurationSec(item.durationSec, "floor")}` : "";
    switch (item.status) {
      case "valid":
        lines.push(`  [ok]      ${item.id.padEnd(16)} (${item.filename}) - ${formatBytes(item.actualBytes ?? item.expectedBytes)}${durStr}`);
        break;
      case "missing":
        lines.push(`  [missing] ${item.id.padEnd(16)} (${item.filename}) - run "aideos audio fetch"`);
        break;
      case "mismatch":
        lines.push(`  [corrupt] ${item.id.padEnd(16)} (${item.filename}) - ${item.message}`);
        break;
      case "unavailable":
        lines.push(`  [manual]  ${item.id.padEnd(16)} (${item.filename}) - ${item.message}`);
        break;
    }
  }

  lines.push("");
  lines.push(
    `Summary: ${report.summary.total} total items (${report.summary.valid} valid, ${report.summary.missing} missing, ${report.summary.mismatch} mismatched, ${report.summary.unavailable} manual/unavailable)`
  );

  return lines.join("\n");
}

// Registers the audio command group on the Aideos CLI program.
export function registerAudioCommands(program: Command): void {
  const audio = program
    .command("audio")
    .description("Manage and verify the shared background music and sound effects library");

  audio
    .command("fetch")
    .description("Download audio library assets into the shared cache and verify SHA256 hashes")
    .option("--item <id>", "fetch a single item by id")
    .option("--force", "re-download and overwrite files even if already present in cache")
    .option("--json", "print fetch report as JSON")
    .action(
      async (options: {
        item?: string;
        force?: boolean;
        json?: boolean;
      }) => {
        const { loadAudioLibrary, fetchAudioLibrary } = await loadLibrary();
        const library = loadAudioLibrary();

        const report = await fetchAudioLibrary(library, {
          force: options.force,
          itemId: options.item,
          onProgress: (res: AudioFetchItemResult) => {
            if (!options.json) {
              if (res.status === "downloaded") {
                console.log(`  [downloaded] ${res.id.padEnd(16)} -> ${res.filename} (${formatBytes(res.bytes)})`);
              } else if (res.status === "skipped") {
                console.log(`  [cached]     ${res.id.padEnd(16)} -> ${res.filename} (${res.message})`);
              } else if (res.status === "manual") {
                console.log(`  [manual]     ${res.id.padEnd(16)} -> ${res.message}`);
              } else if (res.status === "failed") {
                console.log(`  [FAILED]     ${res.id.padEnd(16)} -> ${res.message}`);
              }
            }
          },
        });

        if (options.json) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log("");
          console.log(
            `Fetch complete: ${report.summary.downloaded} downloaded, ${report.summary.skipped} already cached, ${report.summary.manual} manual/pending, ${report.summary.failed} failed (${report.summary.total} total).`
          );
          if (report.summary.failed > 0) {
            const failedIds = report.results.filter((r) => r.status === "failed").map((r) => r.id);
            console.log(`Failed items: ${failedIds.join(", ")} (${report.summary.requiredFailed} required).`);
          }
          console.log(`Cache: ${report.cacheDir}`);
        }

        if (!report.ok) {
          process.exitCode = 1;
        }
      }
    );

  audio
    .command("verify")
    .description("Verify cached audio assets against library SHA256 hash locks")
    .option("--json", "print verification report as JSON")
    .option("--item <id>", "verify a single item by id")
    .action(async (options: { json?: boolean; item?: string }) => {
      const { loadAudioLibrary, verifyAudioLibrary } = await loadLibrary();
      const library = loadAudioLibrary();
      const filteredLibrary = options.item
        ? {
            ...library,
            items: library.items.filter((i) => i.id === options.item),
          }
        : library;

      if (options.item && filteredLibrary.items.length === 0) {
        throw new Error(`Audio item "${options.item}" not found in library manifest`);
      }

      const report = verifyAudioLibrary(filteredLibrary);

      if (options.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(formatVerifyReport(report));
      }

      if (!report.ok) {
        process.exitCode = 1;
      }
    });

  audio
    .command("profile")
    .description("Measure how much each cached music bed competes with narration (speech-band share and swells) and where its music ends, and where each recorded effect starts to sound")
    .option("--item <id>", "profile a single music item or recorded effect by id")
    .option("--write", "store the measurements on the manifest (src/dl/audio/library.json)")
    .action(async (options: { item?: string; write?: boolean }) => {
      const { loadAudioLibrary, verifyAudioItem, getAudioItemCachePath, getDefaultLibraryPath } = await loadLibrary();
      const { measureMusicProfile, measureEffectOnset, measureEffectMaxRms50Db } = await import("./musicProfile");
      const library = loadAudioLibrary();
      const items = library.items.filter((item) => (item.kind === "music" || item.foley) && (!options.item || item.id === options.item));
      if (options.item && items.length === 0) throw new Error(`"${options.item}" is not a music item or a recorded effect of the library manifest`);
      const measured = new Map<string, Pick<AudioItem, "profile" | "onsetSec"> & { maxRms50Db?: number }>();
      for (const item of items) {
        if (verifyAudioItem(item).status !== "valid") {
          console.log(`  [skipped] ${item.id.padEnd(16)} not in the cache or not verified; run "aideos audio fetch"`);
          process.exitCode = 1;
          continue;
        }
        if (item.kind === "sfx") {
          const cachePath = getAudioItemCachePath(item);
          const onsetSec = await measureEffectOnset(cachePath);
          const maxRms50Db = await measureEffectMaxRms50Db(cachePath);
          measured.set(item.id, { onsetSec, maxRms50Db });
          console.log(`  [profiled] ${item.id.padEnd(16)} starts to sound at ${onsetSec} s, loudest 50 ms ${maxRms50Db.toFixed(1)} dB`);
          continue;
        }
        const profile = await measureMusicProfile(getAudioItemCachePath(item));
        measured.set(item.id, { profile });
        const biggest = profile.swells.reduce((max, swell) => Math.max(max, swell.riseDb), 0);
        console.log(`  [profiled] ${item.id.padEnd(16)} speech band ${profile.midrangeDb.toFixed(1)} dB, ${profile.swells.length} swells, largest +${biggest.toFixed(1)} dB, music ends at ${profile.endSec} s of ${item.durationSec} s`);
      }
      if (!options.write) return;
      const file = getDefaultLibraryPath();
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { items: Array<{ id: string; loudness?: Record<string, number> }> };
      for (const item of raw.items) {
        const update = measured.get(item.id);
        if (!update) continue;
        const { maxRms50Db, ...topLevel } = update;
        Object.assign(item, topLevel);
        if (maxRms50Db !== undefined && item.loudness) {
          item.loudness.maxRms50Db = maxRms50Db;
        }
      }
      fs.writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`);
      console.log(`Wrote ${measured.size} measurements to ${file}`);
    });

  audio
    .command("import")
    .description("Import a manual audio file (e.g. YouTube Audio Library) into the shared cache")
    .argument("<id>", "Audio library item ID")
    .argument("<file>", "Local file path to the audio file")
    .action(async (id: string, file: string) => {
      const { importManualAudioItem } = await loadLibrary();
      const imported = importManualAudioItem(id, file);
      console.log(`Successfully imported ${imported.item.id} (${imported.item.title}) into cache.`);
      console.log(`Path: ${imported.cachePath}`);
      console.log(`SHA256: ${imported.sha256}`);
    });
}
