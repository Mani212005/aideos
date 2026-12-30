/**
 * File Description: Command-line interface for `aideos beat`: puts a finished film's cuts on the beat of its music, takes that back, or shows how the cuts sit.
 * Inputs and outputs: film slug and an optional on or off -> the saved film (and its Short when it has one) and a list of cuts with their distance from the beat.
 * Used by: backend/cli.ts, bin/aideos.
 */

import fs from "node:fs";
import type { Command } from "commander";
import type { DeliveryFormat } from "../../src/dl/delivery";
import { filmDirection } from "../../src/dl/productionControls";
import type { Film } from "../../src/dl/schema";
import type { CinemaManifest } from "../cinema/schema";
import type { OffBeatReason } from "./plan";

/** Why a cut stays off the beat, in the owner's words. */
const REASONS: Record<OffBeatReason, string> = {
  voice: "the voice needs it here",
  "too-far": "no beat close enough",
  "no-beat": "the music plays no steady beat here",
  check: "moving it would break the design",
};

// Prints how far each cut of one cut of the film is from the beat.
async function report(label: string, film: Film, format: DeliveryFormat): Promise<void> {
  const { beatDistances } = await import("./apply");
  console.log(`${label}: cut on the beat is ${film.production?.cutOnBeat === "on" ? "on" : "off"}`);
  if (filmDirection(film) !== "cinema" && !film.soundtrack?.sections.length) {
    console.log("  This film has no music from the audio library yet.");
    return;
  }
  const why = new Map((film.beatTiming?.cuts ?? []).map((cut) => [cut.shot, cut.why]));
  for (const { shot, frame, offMs } of await beatDistances(film, format)) {
    const reason = why.get(shot);
    console.log(`  ${(frame / film.fps).toFixed(2).padStart(7)} s  ${shot.padEnd(18)} ${offMs === null ? "no beat to hear" : `${offMs > 0 ? "+" : ""}${offMs} ms from the beat`}${reason ? ` (${REASONS[reason]})` : ""}`);
  }
}

// Prints how far each shot cut of one Cinema manifest is from its library track's beat.
async function reportCinema(label: string, manifest: CinemaManifest, words: Parameters<typeof import("./cinema").cinemaBeatDistances>[0]["words"]): Promise<void> {
  const { cinemaBeatDistances } = await import("./cinema");
  console.log(`${label}: cut on the beat is ${manifest.beatTiming ? "on" : "off"}`);
  const why = new Map((manifest.beatTiming?.cuts ?? []).map((cut) => [cut.shot, cut.why]));
  for (const { shot, frame, offMs } of await cinemaBeatDistances({ manifest, words })) {
    const reason = why.get(shot);
    console.log(`  ${(frame / manifest.fps).toFixed(2).padStart(7)} s  ${shot.padEnd(18)} ${offMs === null ? "no beat to hear" : `${offMs > 0 ? "+" : ""}${offMs} ms from the beat`}${reason ? ` (${REASONS[reason]})` : ""}`);
  }
}

// Applies or removes cut-on-the-beat on every Cinema manifest present in a Cinema package and prints its cut distances.
async function runCinemaBeatCommand(slug: string, state?: "on" | "off", film?: Film): Promise<void> {
  const { applyCinemaBeatTiming, loadCinemaBeatContext, saveCinemaManifestAtomic, withoutCinemaBeatTiming } = await import("./cinema");
  const { cinemaInputs } = await import("../reelCut/store");
  const targets: Array<{ label: string; format: DeliveryFormat }> = [];
  if (film?.cinema?.manifest || fs.existsSync(cinemaInputs(slug, "long").manifestPath)) targets.push({ label: "Long", format: "long" });
  const reelInputs = cinemaInputs(slug, "reel");
  if (film?.cinema?.reelManifest || (reelInputs.independent && fs.existsSync(reelInputs.manifestPath))) targets.push({ label: "Short", format: "reel" });
  if (targets.length === 0) throw new Error(`No Cinema manifest found for "${slug}".`);

  for (const { label, format } of targets) {
    const ctx = loadCinemaBeatContext(slug, format, film);
    if (!ctx) continue;
    let manifest = ctx.manifest;
    if (state) {
      let note = "";
      manifest = state === "on"
        ? await applyCinemaBeatTiming({
            manifest: ctx.manifest,
            words: ctx.words,
            narrationWavPath: ctx.narrationWavPath,
            format,
            controls: film?.production,
            onNote: (message) => { note = message; },
          })
        : withoutCinemaBeatTiming(ctx.manifest);
      if (state === "on" && !manifest.beatTiming) throw new Error(note);
      saveCinemaManifestAtomic(ctx.manifestPath, manifest);
    }
    await reportCinema(label, manifest, ctx.words);
  }
}

/** Registers `aideos beat` on the Aideos CLI program. */
export function registerBeatCommand(program: Command): void {
  program
    .command("beat")
    .description("Put a film's cuts on the beat of its music, take that back, or show how its cuts sit")
    .argument("<film>", "film package slug")
    .argument("[state]", "on or off; leave it out to only show the cuts")
    .action(async (slug: string, state?: string) => {
      if (state !== undefined && state !== "on" && state !== "off") throw new Error('Say "on" or "off", or leave it out to only show the cuts.');
      const { changeFilm, readFilm } = await import("../pipeline/filmStore");
      const { applyBeatTiming } = await import("./apply");
      const { setBeatCuts, withoutBeatTiming } = await import("./record");
      const { readyReel, shortAfterSave } = await import("./reel");
      const { cinemaInputs } = await import("../reelCut/store");
      let film = readFilm(slug);
      const hasDiskCinema = fs.existsSync(cinemaInputs(slug, "long").manifestPath) || fs.existsSync(cinemaInputs(slug, "reel").manifestPath);
      if (!film) {
        if (!hasDiskCinema) throw new Error(`film "${slug}" was not found`);
        await runCinemaBeatCommand(slug, state);
        return;
      }

      if (filmDirection(film) === "cinema") {
        const primaryFormat: DeliveryFormat =
          film.cinema?.manifest || fs.existsSync(cinemaInputs(slug, "long").manifestPath) ? "long" : "reel";
        if (state) {
          let note = "";
          film = await changeFilm(slug, async (current) => {
            const switched = setBeatCuts(withoutBeatTiming(current), state === "on");
            const next = state === "on" ? await applyBeatTiming(switched, primaryFormat, (message) => { note = message; }) : switched;
            if (state === "on" && !next.beatTiming) throw new Error(note);
            return next;
          }, { owner: true });
          const { saveCinemaManifestAtomic, loadCinemaBeatContext, applyCinemaBeatTiming, withoutCinemaBeatTiming } = await import("./cinema");
          const { parseCinemaManifest } = await import("../cinema/schema");
          const primaryEmbedded = primaryFormat === "reel" ? film.cinema?.reelManifest : film.cinema?.manifest;
          const primaryPath = cinemaInputs(slug, primaryFormat).manifestPath;
          if (primaryEmbedded) {
            saveCinemaManifestAtomic(primaryPath, parseCinemaManifest(primaryEmbedded));
          } else if (state === "off" && fs.existsSync(primaryPath)) {
            const diskCtx = loadCinemaBeatContext(slug, primaryFormat);
            if (diskCtx?.manifest.beatTiming) saveCinemaManifestAtomic(primaryPath, withoutCinemaBeatTiming(diskCtx.manifest));
          }
          // Also keep an independent Short manifest in step when long is primary.
          const reelInputs = cinemaInputs(slug, "reel");
          if (primaryFormat === "long" && reelInputs.independent && fs.existsSync(reelInputs.manifestPath)) {
            const reelCtx = loadCinemaBeatContext(slug, "reel", film);
            if (reelCtx) {
              const nextReel = state === "on"
                ? await applyCinemaBeatTiming({ manifest: reelCtx.manifest, words: reelCtx.words, narrationWavPath: reelCtx.narrationWavPath, format: "reel", controls: film.production })
                : withoutCinemaBeatTiming(reelCtx.manifest);
              saveCinemaManifestAtomic(reelCtx.manifestPath, nextReel);
            }
          }
        }
        await report(primaryFormat === "long" ? "Long" : "Short", film, primaryFormat);
        const reelInputs = cinemaInputs(slug, "reel");
        if (primaryFormat === "long" && reelInputs.independent && fs.existsSync(reelInputs.manifestPath)) {
          const { loadCinemaBeatContext } = await import("./cinema");
          const reelCtx = loadCinemaBeatContext(slug, "reel");
          if (reelCtx) await reportCinema("Short", reelCtx.manifest, reelCtx.words);
        }
        return;
      }

      if (state) {
        let note = "";
        let followShort: ReturnType<typeof shortAfterSave> = null;
        // Worked out again on the newest film when somebody saved it meanwhile, so nobody's edit is lost.
        film = await changeFilm(slug, async (current) => {
          const switched = setBeatCuts(withoutBeatTiming(current), state === "on");
          const next = state === "on" ? await applyBeatTiming(switched, "long", (message) => { note = message; }) : switched;
          if (state === "on" && !next.beatTiming) throw new Error(note);
          followShort = shortAfterSave(slug, next);
          return next;
        }, { owner: true });
        await (followShort as ReturnType<typeof shortAfterSave>)?.();
      }

      await report("Long", film, "long");
      const reel = readyReel(slug);
      if (reel) await report("Short", reel, "reel");
      else console.log(`Short: not built for this film as it is now. Run: aideos reel build ${slug}`);
    });
}
