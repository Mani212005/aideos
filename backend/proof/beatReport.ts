/**
 * File Description: Read reasons for off-beat cuts through the actual beat command.
 * Inputs and outputs: Saved shot ids and reasons -> the explanation printed beside each matching cut.
 * Used by: backend/journeys/formatReaders.journey.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";
import { soundtrackSchema } from "../../src/dl/schema";
import { registerBeatCommand } from "../beatTiming/cli";
import { readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { cinemaInputs } from "../reelCut/store";

const reasons = [
  ["voice", "the voice needs it here"],
  ["too-far", "no beat close enough"],
  ["no-beat", "the music plays no steady beat here"],
  ["check", "moving it would break the design"],
] as const;

async function report(slug: string) {
  const program = new Command();
  registerBeatCommand(program);
  const lines: string[] = [];
  const log = console.log;
  try {
    console.log = (...values) => lines.push(values.join(" "));
    await program.parseAsync(["beat", slug], { from: "user" });
  } finally {
    console.log = log;
  }
  return lines;
}

export async function checkBeatReport() {
  const keys: string[] = [];
  for (const family of ["film", "cinema"]) {
    const slug = family === "film" ? "code-cards" : "beat-report";
    const ids = readStoredFilm("code-cards")!.film.shots.slice(0, 5).map(s => s.id);
    for (const shift of [0, 1]) {
      const cuts = reasons.map(([why], i) => ({ why, shot: ids[1 + (i + shift) % reasons.length] }));
      if (family === "film") {
        const { film, rev } = readStoredFilm(slug)!;
        const src = "videos/the-keeper-of-a-small/voiceover.wav";
        film.soundtrack = soundtrackSchema.parse({ sections: [{ src, item: src, to: 1 }] });
        film.beatTiming = { cuts, changed: [] };
        writeFilm(slug, film, { owner: true, baseRev: rev });
      } else {
        const { manifestPath } = cinemaInputs(slug, "long");
        fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
        fs.writeFileSync(manifestPath, JSON.stringify({
          schema: "aideos.cinema/1", id: slug, title: "Timing", scene: "cartridge-swap",
          shots: ids.map((id, sec) => ({ id, ground: "ink", startCue: { kind: "time", sec }, endCue: { kind: "time", sec: sec + 1 } })),
          beatTiming: { cuts, changed: [] },
        }));
      }
      const lines = await report(slug);
      for (const [i, cut] of cuts.entries()) {
        const matches = lines.filter(line => line.endsWith(`(${reasons[i][1]})`));
        assert.equal(matches.length, 1, lines.join("\n"));
        assert.equal(matches[0].trim().split(/\s+/)[2], cut.shot, matches[0]);
      }
    }
    const base = family + ".beatTiming.cuts";
    keys.push(base, base + "[].shot", base + "[].why", ...reasons.map(([why]) => base + '[].why="' + why + '"'));
  }
  return keys;
}
