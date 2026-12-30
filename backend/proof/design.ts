/**
 * File Description: Rebuild a fixture through the public design compiler before reading its stored film.
 * Inputs and outputs: A silent fixture and the authored effects or cuts -> a checked design build.
 * Used by: backend/proof/pictures.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { Film } from "../../src/dl/schema";
import { buildDesign, buildFaults } from "../designSpec/build";
import type { DesignSpec } from "../designSpec/spec";
import { designStage } from "./stage";
import { packageDir, readStoredFilm, writeFilm } from "../pipeline/filmStore";

export function buildPicture(film: Film, overrideOpening = false) {
  const { effects, cuts, ...base } = film;
  const opening = base.shots[0];
  const shots = overrideOpening ? { [opening.id]: { stage: "frame" as const, blocks: opening.blocks } } : undefined;
  if (shots) {
    base.shots = base.shots.map((shot, i) => i ? shot : { ...shot, stage: "none", blocks: [] });
  }
  const scene = base.scene;
  const stage3d = scene?.renderer === "three" && scene.stageObjects
    ? designStage(scene.stageObjects, scene.lit ? "lit" : scene.treatment === "dots-v1" ? "dots" : "cel") : undefined;
  if (stage3d) delete base.scene;
  const slug = base.id;
  base.captions = "off";
  base.production = {
    ...base.production, voice: "off", tempo: "free",
    timeSource: { kind: "shots", seconds: base.shots.map(s => s.dur) },
  };
  writeFilm(slug, base, { baseRev: readStoredFilm(slug)!.rev, owner: true, generated: true });
  const dir = path.join(packageDir(slug), "design");
  fs.mkdirSync(dir, { recursive: true });
  const design = {
    brief: { concept: "Compare letters against the rack." },
    background: { plain: "Measure the foreground." },
    stage3d, assets: stage3d ? [] : [{ id: "rack", file: "visuals/rack.svg", position: [960, 960], scale: 1, opacity: 1, rotation: 0 }],
    clips: [], effects, cuts, shots,
  } satisfies DesignSpec;
  fs.writeFileSync(path.join(dir, "design.json"), JSON.stringify(design));
  const result = buildDesign(slug);
  assert.equal(result.state, "passed", buildFaults(result).join("\n"));
}
