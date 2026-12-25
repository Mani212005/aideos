/**
 * File Description: Emits the Render IR documents and artwork the native golden frames are rendered from (hello-scene, still-talking, the Three-stage character films iona-receive, pixels-stage-pip, pixels-stage-marlo and journey-three-characters, and the picture fixture pictures-stage, long and reel) into native/aideos-render/fixtures/golden/, plus cases.json naming the golden frames. Narration, music and effect clips are dropped from the committed IR (the frame raster never opens audio), so the files stay small; everything the picture depends on is the emitter's own output (for the Three-stage films that includes the stage3d node, its face programs and the mesh file).
 * Inputs and outputs: the committed example and fixture films, the release aideos-render binary (text measurement) -> native/aideos-render/fixtures/golden/<film>/render.<format>.json, visuals/*.svg, pictures/*.png and cases.json.
 * Used by: `npm run goldens:native:ir` (run before `AIDEOS_NATIVE_GOLDEN_UPDATE=1 cargo test ... --test golden`), docs/NATIVE_RENDERER.md.
 */

import "../backend/testSupport/fixtureVideosDir";
import fs from "node:fs";
import path from "node:path";
import { initChannelProfile } from "../backend/channels/store";
import { buildDesign } from "../backend/designSpec/build";
import { buildCharacterFilm, CHARACTER_FILM_SLUGS, type CharacterFilmSlug } from "../backend/testSupport/characterFilms";
import { readFilm } from "../backend/pipeline/filmStore";
import { reelForRender } from "../backend/reelCut/store";
import { emitFilmIr } from "../backend/nativeRenderer";
import { deliveryTimeline } from "../src/dl/delivery";
import type { NativeFormat } from "../backend/renderIr/emit";

const OUT = path.resolve(__dirname, "../native/aideos-render/fixtures/golden");

/** One film and the frames (as fractions of its story length) kept per format. */
const SPECS: Array<{ slug: string; frames: Record<NativeFormat, number[]>; build?: () => void }> = [
  { slug: "hello-scene", frames: { long: [0.1, 0.5, 0.9], reel: [0.5] } },
  { slug: "still-talking", frames: { long: [0.2, 0.6], reel: [0.4] } },
  // The Three-stage character films: design packages, built through the real buildDesign as the journeys do. P4.2 is the one-performer
  // iona-receive fixture; P4.3 adds Pip and Marlo as the performer and the three-character film (Iona, Pip and Marlo, each with a glider).
  { slug: "iona-receive", frames: { long: [0.1, 0.37, 0.6, 0.95], reel: [0.37, 0.8] }, build: buildIonaReceive },
  ...CHARACTER_FILM_SLUGS.map((slug: CharacterFilmSlug) => ({ slug, frames: { long: [0.1, 0.37, 0.6, 0.95], reel: [0.37, 0.8] }, build: () => void buildCharacterFilm(slug) })),
  // The illustrated stage's picture fixture (aideos.render/3): a generated-style plate and two objects with alpha, SVG labels and captions over them.
  { slug: "pictures-stage", frames: { long: [0.15, 0.45, 0.75, 0.95], reel: [0.45, 0.95] }, build: buildPicturesStage },
];

/** Builds the pictures-stage fixture package in place through the real design build (picture cache, pins and picture rules). */
function buildPicturesStage(): void {
  const built = buildDesign("pictures-stage", "hand-built");
  if (built.state !== "passed") throw new Error(`cannot build pictures-stage: ${JSON.stringify(built).slice(0, 500)}`);
}

/** Builds the iona-receive fixture package in place. */
function buildIonaReceive(): void {
  const built = buildDesign("iona-receive", "hand-built");
  if (built.state !== "passed") throw new Error(`cannot build iona-receive: ${JSON.stringify(built).slice(0, 500)}`);
}

/** Emits every IR and writes the files plus the case list. */
function main(): void {
  fs.rmSync(OUT, { recursive: true, force: true });
  // The end cards of the committed documents carry an invented handle, never the one of whoever runs this.
  initChannelProfile("golden", "tech-explainer", { youtubeHandle: "@my_channel" });
  const cases: Array<{ film: string; format: NativeFormat; ir: string; frames: number[] }> = [];
  for (const spec of SPECS) {
    spec.build?.();
    const base = readFilm(spec.slug);
    if (!base) throw new Error(`missing film ${spec.slug}`);
    const storyFrames = deliveryTimeline(base, "long").storyFrames;
    for (const format of ["long", "reel"] as const) {
      const film = format === "reel" ? reelForRender(spec.slug) : base;
      if (!film) throw new Error(`missing ${format} film for ${spec.slug}`);
      const { ir, files } = emitFilmIr(film, format);
      // The frame raster never opens audio: drop its assets and clips so the committed document stays small.
      const picture = { ...ir, assets: ir.assets.filter((a) => a.kind !== "audio"), audio: [] };
      const dir = path.join(OUT, spec.slug);
      fs.mkdirSync(path.join(dir, "visuals"), { recursive: true });
      const irName = `render.${format}.json`;
      fs.writeFileSync(path.join(dir, irName), `${JSON.stringify(picture)}\n`);
      for (const file of files) {
        if (file.path.startsWith("visuals/") && "text" in file) fs.writeFileSync(path.join(dir, file.path), file.text);
        // A picture is copied byte for byte (the renderer checks it against its pinned sha256); both formats share it.
        if (file.path.startsWith("pictures/") && "from" in file) {
          fs.mkdirSync(path.join(dir, "pictures"), { recursive: true });
          fs.copyFileSync(file.from, path.join(dir, file.path));
        }
        // The Three stage's mesh file is shared by both formats (the same bytes).
        if (file.path.startsWith("meshes/") && "bytes" in file) {
          fs.mkdirSync(path.join(dir, "meshes"), { recursive: true });
          fs.writeFileSync(path.join(dir, file.path), file.bytes);
        }
      }
      const frames = spec.frames[format].map((fraction) => Math.min(storyFrames - 1, Math.round(fraction * storyFrames)));
      cases.push({ film: spec.slug, format, ir: `${spec.slug}/${irName}`, frames });
    }
  }
  fs.writeFileSync(path.join(OUT, "cases.json"), `${JSON.stringify(cases, null, 2)}\n`);
  for (const c of cases) console.log(`${c.ir}: ${(fs.statSync(path.join(OUT, c.ir)).size / 1024).toFixed(0)} KiB, frames ${c.frames.join(", ")}`);
}

main();
