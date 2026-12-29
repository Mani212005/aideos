/**
 * File Description: Commander CLI subcommands for `aideos cinema` (render, shot, verify-determinism, hud-sheet).
 * Inputs and outputs: CLI flags and Cinema manifest paths -> rendered MP4s, contact/HUD sheets, determinism reports, and JSON summaries.
 * Used by: backend/cli.ts.
 */

import type { Command } from "commander";
import os from "node:os";
import path from "node:path";
import { callerWorkingDirectory } from "../paths";
import type { CinemaRenderBackend } from "./craft/metalStage";
import { DARKROOM_MANIFEST_VALUES, getDarkroomPreset, type DarkroomManifestChoice } from "./darkroom/presets";

// Resolves a caller-supplied path against the caller working directory.
function resolveInputPath(p: string): string {
  return path.isAbsolute(p) ? p : path.resolve(callerWorkingDirectory(), p);
}

// Validates the requested --backend option value.
function parseBackendOption(raw: string | undefined): CinemaRenderBackend {
  if (!raw || raw === "auto") return "auto";
  if (raw === "metal" || raw === "software") return raw;
  throw new Error(`Invalid --backend "${raw}". Expected auto, metal, or software.`);
}

// Parses the comma-separated --frames list; any entry that is not a frame index is an error, so the check never runs on frames nobody asked for.
function parseFramesOption(raw: string): number[] {
  return raw.split(",").map((entry) => {
    if (!/^\d+$/.test(entry.trim())) throw new Error(`Invalid --frames entry "${entry.trim()}". Expected comma-separated frame indices such as 0,29,30.`);
    return Number(entry.trim());
  });
}

// Parses an optional --darkroom preset flag cleanly ("none" turns off a manifest finish).
function parseDarkroomOption(raw: string | undefined): DarkroomManifestChoice | undefined {
  if (!raw) return undefined;
  return raw === "none" ? "none" : getDarkroomPreset(raw).id;
}

// Registers the `cinema` subcommand tree on the root Aideos CLI program.
export function registerCinemaCommands(program: Command): void {
  const cinema = program
    .command("cinema")
    .description("Render, inspect, and verify cue-bound code-first Cinema shot films (aideos.cinema/1)");

  cinema
    .command("render")
    .description("Render a complete Cinema manifest into an H.264/AAC MP4, stems, contact sheets, and cinema-evidence.json")
    .argument("<manifest>", "path to aideos.cinema/1 manifest JSON")
    .option("--words <file>", "word timings JSON (defaults to words.json beside manifest)")
    .option("--narration <wav>", "optional narration WAV file (synthesizes cadence narration if omitted)")
    .option("--out <dir>", "output directory", "out/cinema")
    .option("--name <file>", "output MP4 filename (defaults to <manifest.id>.mp4)")
    .option("--backend <mode>", "renderer backend: auto, metal, or software", "auto")
    .option("--width <px>", "override output width")
    .option("--height <px>", "override output height")
    .option("--darkroom <preset>", `apply a Darkroom finishing preset (${DARKROOM_MANIFEST_VALUES.join("|")})`)
    .option("--no-sheets", "skip generating contact-sheet.jpg and hud-sheet.jpg")
    .option("--json", "print machine-readable JSON output")
    .action(
      async (
        manifest: string,
        opts: {
          words?: string;
          narration?: string;
          out: string;
          name?: string;
          backend: string;
          width?: string;
          height?: string;
          darkroom?: string;
          sheets: boolean;
          json?: boolean;
        },
      ) => {
        const { renderCinemaFilm } = await import("./runner");
        const res = await renderCinemaFilm({
          manifestPath: resolveInputPath(manifest),
          wordsPath: opts.words ? resolveInputPath(opts.words) : undefined,
          narrationWavPath: opts.narration ? resolveInputPath(opts.narration) : undefined,
          outDir: resolveInputPath(opts.out),
          mp4Name: opts.name,
          backend: parseBackendOption(opts.backend),
          width: opts.width ? Number(opts.width) : undefined,
          height: opts.height ? Number(opts.height) : undefined,
          darkroom: parseDarkroomOption(opts.darkroom),
          generateSheets: opts.sheets,
        });
        const { formatGateReport, gateCinemaRender } = await import("../exportGate/index.js");
        const gate = await gateCinemaRender({
          mp4: res.mp4Path, evidence: res.evidencePath, words: path.join(path.dirname(res.mp4Path), "rendered-words.json"),
          title: res.timeline.manifest.title, format: res.evidence.width < res.evidence.height ? "reel" : "long",
        });
        if (opts.json) {
          console.log(
            JSON.stringify(
              {
                mp4Path: res.mp4Path,
                gate,
                evidencePath: res.evidencePath,
                contactSheetPath: res.contactSheetPath,
                hudSheetPath: res.hudSheetPath,
                audioMetrics: res.audioMetrics,
                renderMetrics: res.renderMetrics,
                hudCheck: res.hudCheck,
              },
              null,
              2,
            ),
          );
          return;
        }
        console.log(`Rendered ${res.mp4Path}`);
        console.log(
          `  backend=${res.renderMetrics.backend} frames=${res.timeline.frameCount} (${res.timeline.durationSec.toFixed(2)}s) exportFps=${res.renderMetrics.exportFps}`,
        );
        console.log(
          `  audio: ${res.audioMetrics.integratedLufs} LUFS, peak ${res.audioMetrics.truePeakDbtp} dBTP, voice-to-bed ${res.audioMetrics.voiceToBedDb} dB`,
        );
        console.log(
          `  HUD check: ${res.hudCheck.passed ? "PASS" : "FAIL"} (captionCollisions=${res.hudCheck.captionCollisions}, focalCollisions=${res.hudCheck.focalCollisions})`,
        );
        console.log(`  evidence: ${res.evidencePath}`);
        console.log(formatGateReport(gate));
      },
    );

  cinema
    .command("shot")
    .description("Re-render a single named shot from a Cinema manifest for instant iteration")
    .argument("<manifest>", "path to aideos.cinema/1 manifest JSON")
    .argument("<shotId>", "shot id declared in the manifest")
    .option("--words <file>", "word timings JSON (defaults to words.json beside manifest)")
    .option("--narration <wav>", "optional narration WAV file")
    .option("--out <dir>", "output directory", "out/cinema-shot")
    .option("--backend <mode>", "renderer backend: auto, metal, or software", "auto")
    .option("--width <px>", "override output width")
    .option("--height <px>", "override output height")
    .option("--darkroom <preset>", `apply a Darkroom finishing preset (${DARKROOM_MANIFEST_VALUES.join("|")})`)
    .option("--json", "print machine-readable JSON output")
    .action(
      async (
        manifest: string,
        shotId: string,
        opts: {
          words?: string;
          narration?: string;
          out: string;
          backend: string;
          width?: string;
          height?: string;
          darkroom?: string;
          json?: boolean;
        },
      ) => {
        const { renderCinemaShot } = await import("./runner");
        const res = await renderCinemaShot({
          manifestPath: resolveInputPath(manifest),
          shotId,
          wordsPath: opts.words ? resolveInputPath(opts.words) : undefined,
          narrationWavPath: opts.narration ? resolveInputPath(opts.narration) : undefined,
          outDir: resolveInputPath(opts.out),
          backend: parseBackendOption(opts.backend),
          width: opts.width ? Number(opts.width) : undefined,
          height: opts.height ? Number(opts.height) : undefined,
          darkroom: parseDarkroomOption(opts.darkroom),
        });
        if (opts.json) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        console.log(
          `Rendered shot "${res.shotId}" [${res.startFrame}, ${res.endFrame}) (${res.frameCount} frames) -> ${res.mp4Path}`,
        );
      },
    );

  cinema
    .command("verify-determinism")
    .description("Verify byte-for-byte frame equality between sequential and random-order rendering across cut boundaries")
    .argument("<manifest>", "path to aideos.cinema/1 manifest JSON")
    .option("--words <file>", "word timings JSON (defaults to words.json beside manifest)")
    .option("--frames <list>", "comma-separated frame indices to compare")
    .option("--backend <mode>", "renderer backend: auto, metal, or software", "auto")
    .option("--width <px>", "verification render width", "540")
    .option("--height <px>", "verification render height", "960")
    .option("--json", "print machine-readable JSON output")
    .action(
      async (
        manifest: string,
        opts: {
          words?: string;
          frames?: string;
          backend: string;
          width: string;
          height: string;
          json?: boolean;
        },
      ) => {
        const frameList = opts.frames ? parseFramesOption(opts.frames) : undefined;
        const workDir = path.join(os.tmpdir(), `aideos-cinema-det-${process.pid}-${Date.now()}`);
        const { verifyCinemaDeterminism } = await import("./runner");
        const res = await verifyCinemaDeterminism({
          manifestPath: resolveInputPath(manifest),
          wordsPath: opts.words ? resolveInputPath(opts.words) : undefined,
          frames: frameList,
          backend: parseBackendOption(opts.backend),
          width: Number(opts.width),
          height: Number(opts.height),
          workDir,
        });
        if (opts.json) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(
            `Determinism ${res.passed ? "PASS" : "FAIL"} on frames [${res.checkedFrames.join(", ")}] (backend=${res.sequentialMetrics.backend}, mismatches=${res.mismatches.length})`,
          );
        }
        if (!res.passed) {
          process.exitCode = 1;
        }
      },
    );

  cinema
    .command("hud-sheet")
    .description("Generate a platform HUD overlay proof sheet and check caption/focal clearance")
    .argument("<manifest>", "path to aideos.cinema/1 manifest JSON")
    .option("--words <file>", "word timings JSON (defaults to words.json beside manifest)")
    .option("--out <dir>", "output directory", "out/cinema-hud")
    .option("--backend <mode>", "renderer backend: auto, metal, or software", "auto")
    .option("--width <px>", "render width")
    .option("--height <px>", "render height")
    .option("--json", "print machine-readable JSON output")
    .action(
      async (
        manifest: string,
        opts: {
          words?: string;
          out: string;
          backend: string;
          width?: string;
          height?: string;
          json?: boolean;
        },
      ) => {
        const { generateCinemaHudSheet } = await import("./runner");
        const res = await generateCinemaHudSheet({
          manifestPath: resolveInputPath(manifest),
          wordsPath: opts.words ? resolveInputPath(opts.words) : undefined,
          outDir: resolveInputPath(opts.out),
          backend: parseBackendOption(opts.backend),
          width: opts.width ? Number(opts.width) : undefined,
          height: opts.height ? Number(opts.height) : undefined,
        });
        if (opts.json) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(`HUD sheet: ${res.hudSheetPath}`);
          console.log(`Contact sheet: ${res.contactSheetPath}`);
          console.log(
            `HUD check: ${res.hudCheck.passed ? "PASS" : "FAIL"} (captionCollisions=${res.hudCheck.captionCollisions}, focalCollisions=${res.hudCheck.focalCollisions})`,
          );
        }
        if (!res.hudCheck.passed) {
          process.exitCode = 1;
        }
      },
    );
}
