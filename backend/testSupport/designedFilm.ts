/**
 * File Description: A designed film for tests that build a film again: a copy of the fixture with narration that can be read, built once with today's rules, and every file a rebuild can touch.
 * Inputs and outputs: a test -> the film's id and folder, removed after the test; a film's folder -> its files by path.
 * Used by: backend/studioChat/chatRebuild.test.ts, backend/team/teamChanges.test.ts, backend/team/scriptJob.test.ts.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type test from "node:test";
import type { Film } from "../../src/dl/schema";
import { buildDesign } from "../designSpec/build";
import { FILMS_DIR } from "../pipeline/filmStore";
import { filmFrom } from "./fixtureFilms";

/** Narration that can be read: quiet, or a steady tone in place of somebody who speaks all the time. */
export function voiceWav(seconds: number, level = 0): Buffer {
  const samples = Buffer.alloc(Math.round(seconds * 8000) * 2);
  for (let at = 0; at < samples.length; at += 2) samples.writeInt16LE(at % 32 < 16 ? level : -level, at);
  const wav = Buffer.alloc(44);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + samples.length, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(samples.length, 40);
  return Buffer.concat([wav, samples]);
}

/** Copies the designed fixture film under its own id, with narration that can be read, and builds it once with today's rules. */
export function designedFilm(t: test.TestContext) {
  const { id, pkg } = filmFrom(t, "speculative-decoding-designed", "chat-rebuild");
  t.after(() => fs.rmSync(path.join(FILMS_DIR, `${id}.ts`), { force: true }));
  for (const name of ["look.json", "status.json"]) fs.rmSync(path.join(pkg, "design", name), { force: true });
  fs.mkdirSync(path.join(pkg, "assets"), { recursive: true });
  fs.writeFileSync(path.join(pkg, "assets/voice.wav"), voiceWav(1));
  for (const file of ["film.json", "design/base-film.json"].map((name) => path.join(pkg, name))) {
    const film = JSON.parse(fs.readFileSync(file, "utf8").split("speculative-decoding-designed").join(id)) as Film;
    if (film.voiceover) film.voiceover.src = `videos/${id}/assets/voice.wav`;
    fs.writeFileSync(file, JSON.stringify(film, null, 2));
  }
  const built = buildDesign(id, "agent");
  assert.equal(built.state, "passed", built.errors.join("\n"));
  return { film: id, pkg };
}

/** Every file a rebuild can touch, by its path. */
export function filesOf(pkg: string): Record<string, string> {
  const dirs = ["", "design", "visuals", "visuals/generated"].filter((dir) => fs.existsSync(path.join(pkg, dir)));
  return Object.fromEntries(dirs.flatMap((dir) => fs.readdirSync(path.join(pkg, dir), { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(json|svg|png)$/.test(entry.name) && !["plan-ledger.json", "acceptance.json"].includes(entry.name))
    .map((entry) => [path.join(dir, entry.name), fs.readFileSync(path.join(pkg, dir, entry.name)).toString("base64")])));
}
