/**
 * File Description: Command-line interface for `aideos beat`: puts a finished film's cuts on the beat of its music, takes that back, or shows how the cuts sit.
 * Inputs and outputs: film slug and an optional on or off -> the saved film (and its Short when it has one) and a list of cuts with their distance from the beat.
 * Used by: backend/cli.ts, bin/aideos.
 */

import type { Command } from "commander";
import type { DeliveryFormat } from "../../src/dl/delivery";
import type { BeatTiming, Film } from "../../src/dl/schema";

/** Why a cut stays off the beat, in the owner's words. */
const REASONS: Record<NonNullable<BeatTiming["cuts"][number]["why"]>, string> = {
  voice: "the voice needs it here",
  "too-far": "no beat close enough",
  "no-beat": "the music plays no steady beat here",
  check: "moving it would break the design",
};

// Prints how far each cut of one cut of the film is from the beat.
async function report(label: string, film: Film, format: DeliveryFormat): Promise<void> {
  const { beatDistances } = await import("./apply");
  console.log(`${label}: cut on the beat is ${film.production?.cutOnBeat === "on" ? "on" : "off"}`);
  if (!film.soundtrack?.sections.length) { console.log("  This film has no music from the audio library yet."); return; }
  const why = new Map((film.beatTiming?.cuts ?? []).map((cut) => [cut.shot, cut.why]));
  for (const { shot, frame, offMs } of await beatDistances(film, format)) {
    const reason = why.get(shot);
    console.log(`  ${(frame / film.fps).toFixed(2).padStart(7)} s  ${shot.padEnd(18)} ${offMs === null ? "no beat to hear" : `${offMs > 0 ? "+" : ""}${offMs} ms from the beat`}${reason ? ` (${REASONS[reason]})` : ""}`);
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
      let film = readFilm(slug);
      if (!film) throw new Error(`film "${slug}" was not found`);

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
