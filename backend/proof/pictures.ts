/**
 * File Description: Draws paired stored films with Studio and decodes the same frame from a native MP4.
 * Inputs and outputs: Fixture mutations and predicted IR values -> picture differences or a named failure.
 * Used by: The film and engine proof command.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildTimeline } from "../../src/dl/camera";
import { defaultTimelineLayers } from "../../src/dl/convertFilm";
import { cameraAngleSchema, type Film } from "../../src/dl/schema";
import { environment } from "../env";
import { createNativeRenderer, emitFilmIr } from "../nativeRenderer";
import { coverage, packages } from "./coverage";
import { obligations } from "./inventory";
import { cutsSchema } from "../../src/dl/cameraCuts";
import { readFilm, readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { createPreviewEngine } from "../preview/previewEngine";
import { difference, pixels, previewPixels } from "./pixels";
import type { RenderIr } from "../renderIr/schema";
import { createRenderJob } from "../renderJob";

import { checkLocks, placements, sizes } from "./captions";
import { retirements } from "./retired";
import { checkArtwork } from "./artwork";
import { checkBeatReport } from "./beatReport";
import { checkUndo } from "./undo";
import { initChannelProfile } from "../channels/store";
import { checkRules } from "./channel";
import { checkClaims } from "./claims";
import { checkCinema } from "./cinema";
import { checkCues } from "./cues";
import { DOT_RESOURCE_HASH } from "../../src/dl/scene/rigs/registry";
import { printed } from "./blocks";
import { footage } from "./footage";
import { emitters, particles, transitions } from "./effects";
import { grids, stage } from "./stage";
import { svg, checkSvg, svgCells, checkTrackTails } from "./svg";
import { raster, rasterCells, checkRaster } from "./raster";
import { windows } from "./cuts";
import { buildPicture } from "./design";
import { cells, checkTitles, rowHeight, titleBatch } from "./titles";

interface Picture {
  key: string;
  grid?: typeof grids[number];
  snapshot?: string;
  transition?: typeof transitions[number];
  design?: boolean;
  format?: "long" | "reel";
  also?: string[];
  slug: string;
  change: (film: Film, on: boolean) => void;
  present?: (ir: RenderIr) => boolean;
  frame: (ir: RenderIr) => number;
}

const cutPictures: Picture[] = [false, true].map(design => ({
  key: design ? "design.cuts" : "film.cuts", design, slug: "code-cards",
  change: (film, on) => {
    film.effects = { shutter: { samples: 2, angle: 90 } };
    film.cuts = windows.flatMap(w => on ? [w.after] : w.before ? [w.before] : []);
  },
  present: ir => ir.cuts?.length === windows.length,
  frame: () => windows[0].frame,
}));

const stagePictures: Picture[] = [false, true].flatMap(design => (["dots", "lit"] as const).map(look => ({
  key: design ? `design.stage3d.look="${look}"` : look === "dots" ? 'film.scene.treatment="dots-v1"' : "film.scene.lit",
  slug: "code-cards", design,
  change: (film: Film, on: boolean) => stage(film, on ? look : "cel"),
  present: (ir: RenderIr) => ir.stage.some(node => node.kind === "stage3d" && (look === "dots" ? node.treatment === "dots-v1" : !!node.lit)),
  frame: () => 40,
})));

const lightValues = { backdropDepth: 400, softness: 0, shadowStrength: 0, exposure: 2 };
const lights: Picture[] = (Object.keys(lightValues) as Array<keyof typeof lightValues>).map(field => ({
  key: "film.scene.lit." + field, slug: "code-cards",
  change: (film, on) => {
    stage(film, "lit");
    if (on) film.scene!.lit![field] = lightValues[field];
  },
  present: ir => ir.stage.some(n => n.kind === "stage3d" && n.lit && ({
    backdropDepth: -n.lit.shadow.catcherZ, softness: n.lit.shadow.softness,
    shadowStrength: n.lit.shadow.strength, exposure: n.lit.exposure,
  })[field] === lightValues[field]),
  frame: () => 40,
}));
const spans: Picture[] = (["cel-v1", "dots-v1"] as const).map(treatment => ({
  key: `film.scene.treatments[].treatment="${treatment}"`, slug: "code-cards",
  change: (film, on) => {
    stage(film, treatment === "cel-v1" ? "dots" : "cel");
    film.scene!.stageObjects = film.scene!.stageObjects!.slice(0, 1);
    film.scene!.treatmentResourceHash = DOT_RESOURCE_HASH;
    film.scene!.treatments = [{ startFrame: on ? 40 : 41, endFrame: on ? 42 : 43, treatment }];
  },
  present: ir => ir.stage.some(n => n.kind === "stage3d" && n.spans?.[0].startFrame === 40),
  frame: () => 40,
}));
const visibility: Picture[] = ["film.layers[].hidden", "film.shots[].layerId"].map(key => ({
  key, slug: "code-cards",
  change: (film, on) => {
    stage(film, "cel");
    const id = "layer-hidden-3d";
    film.layers = [...defaultTimelineLayers(), {
      id, number: 12, label: "First shot", locked: false, hidden: key.endsWith("hidden") ? on : true,
      muted: false, height: 56,
    }];
    if (key.endsWith("hidden") || on) film.shots[0].layerId = id;
  },
  present: ir => ir.stage.some(n => n.kind === "stage3d" && !!n.visible),
  frame: () => 20,
}));
stagePictures.push(...lights, ...spans, ...visibility);

const gridPictures: Picture[] = [false, true].flatMap(design => grids.map(grid => ({
  design, grid, slug: "code-cards", change: grid.change,
  key: (design ? "design.stage3d.objects" : "film.scene.stageObjects") + (grid.motion ? "[].motion" : ""),
  frame: () => 28,
})));

const effects: Picture[] = [false, true].flatMap(design => {
  const prefix = design ? "design.effects" : "film.effects";
  const common = { design, slug: "code-cards", frame: () => 40 };
  return [
    { ...common, key: prefix + ".particles", change: particles },
    ...transitions.map(transition => ({
      ...common, key: prefix + ".transition." + transition.field, change: transition.change, transition,
    })),
  ];
});

const angles: Picture[] = [false, true].flatMap(theme => {
  const key = theme ? "film.theme.cameraAngle" : "film.shots[].cameraAngle";
  return cameraAngleSchema.options.filter(a => a !== "flat").map((angle, index) => ({
    key: key + "=" + JSON.stringify(angle), slug: "node-graph-flat",
    also: index ? [] : [key, key + '="flat"'],
    change(film: Film, on: boolean) {
      const selected = on ? angle : "flat";
      if (theme) {
        film.theme!.cameraAngle = selected;
        film.shots[1].cameraAngle = "flat";
      } else film.shots[0].cameraAngle = selected;
    },
    present: (ir: RenderIr) => ir.stage.some(n => n.kind === "svg" && n.projection?.keyframes.some(k => k.ease === "hold")),
    frame: () => 48,
  }));
});

const pictures: Picture[] = [
  ...retirements, ...angles, ...footage, ...printed,
  { slug: "code-cards", key: "film.scene.props[].animation.clips[].origin", change: svg, frame: () => 28 },
  ...placements, ...sizes, ...effects,
  ...stagePictures, ...gridPictures,
  { key: "film.scene.props[].animation", slug: "code-cards", change: raster, frame: () => 28 },
  {
    key: "channel.publishing.youtubeHandle", slug: "code-cards",
    change: (_, on) => {
      initChannelProfile("proof-channel", "multi-style-lab", { force: true, youtubeHandle: on ? "@bluesky" : "@sunrise" });
    },
    present: ir => ir.overlay.some(n => n.kind === "endCard" && n.copy.handle === "@bluesky"),
    frame: ir => ir.film.durationFrames - 30,
  },
  ...cutPictures,
  {
    key: "film.effects.titles", slug: "code-cards", change: titleBatch,
    present: ir => ir.overlay.some(n => n.id === "effect-title-0" && n.kind === "text" && n.text === "W"),
    frame: () => 40,
  },
  {
    key: "design.effects.titles", slug: "code-cards", change: titleBatch, design: true,
    present: ir => ir.overlay.some(n => n.id === "effect-title-0" && n.kind === "text" && n.text === "W"),
    frame: () => 40,
  },
  {
    key: "film.effects.shutter", slug: "code-cards",
    change: (film, on) => { film.effects = on ? { shutter: { samples: 4, angle: 180 } } : undefined; },
    present: ir => ir.shutter?.angle === 180 && ir.shutter.samples === 4,
    frame: () => 50,
  },
  {
    key: "film.production.cta", slug: "code-cards",
    change: (film, on) => { film.production = { ...film.production, cta: on ? "on" : "off" }; },
    present: ir => ir.overlay.some(n => n.kind === "endCard"),
    frame: ir => ir.film.durationFrames - 30,
  },
  {
    key: "film.videoClips", slug: "imported-footage",
    change: (film, on) => {
      const clip = film.videoClips![0];
      film.audioClips = [];
      film.videoClips = on ? [{ ...clip, speed: 1, linkedClipId: undefined }] : [];
    },
    present: ir => ir.overlay.some(n => n.id === "video-clips" && n.kind === "group" && n.children.length > 0),
    frame: () => 30,
  },
];

type Sample = { still: Buffer; video: Buffer };
function checkRegion(before: Sample, after: Sample, left: number, top: number, width: number, height: number, field: string) {
  let signal = 0;
  let agreement = 0;
  for (let y = top; y < top + height; y++) {
    for (let i = (y * 320 + left) * 3; i < (y * 320 + left + width) * 3; i++) {
      const delta = after.still[i] - before.still[i];
      signal += delta * delta;
      agreement += delta * (after.video[i] - before.video[i]);
    }
  }
  assert(signal > 10000 && agreement > 0.7 * signal, field + " signal " + signal + " agreement " + agreement);
}

function expectations(proof: Picture) {
  const { key } = proof;
  const cuts = cutPictures.includes(proof);
  const fields: string[] = [];
  const regions: { x: number; y: number; w: number; h: number; name: string }[] = [];
  const add = (field: string) => fields.push(field);
  const region = (x: number, y: number, w: number, h: number, name: string) => regions.push({ x, y, w, h, name });
  if (proof.grid) {
    const fields = new Set<string>();
    for (const cell of proof.grid.cells) {
      const name = proof.design ? cell.field.replace(/\.[xyz]$/, "").replace("startFrame", "start").replace("durationFrames", "end") : cell.field;
      const field = key + "[]." + name;
      region(cell.x - 36, cell.y - 21, 72, 42, field);
      fields.add(field);
      fields.add(key + "[]." + name.split(/[.=]/)[0]);
    }
    for (const field of fields) add(field);
  }
  if (proof.transition) {
    if (proof.transition.field === "kind") add(key.slice(0, -5));
    for (const value of proof.transition.choices) add(key + "=" + JSON.stringify(value));
  }
  if (proof.change === particles) {
    for (const { column, row, field } of emitters) {
      const name = key + "[]." + field;
      region(column * 80, row * 60, 80, 60, name);
      add(name);
    }
  }
  if (proof.change === raster || proof.change === svg) {
    for (const cell of proof.change === raster ? rasterCells : svgCells) {
      const name = "film.scene.props[]." + cell.key;
      region(cell.x - 39, cell.y - 17, 78, 34, name);
      if (!cell.key.includes("trackId=")) add(name);
    }
    if (proof.change === raster) for (const field of ["tracks", "tracks[].trackId", "tracks[].keyframes", "animation.clips", "animation.clips[].property", "animation.clips[].easing"]) {
      add("film.scene.props[]." + field);
    }
  }
  add(key);
  for (const name of proof.also ?? []) add(name);
  if (proof === spans[1]) {
    for (const suffix of ["", "[].startFrame", "[].endFrame", "[].treatment"]) add("film.scene.treatments" + suffix);
  }
  if (key === 'film.scene.treatment="dots-v1"') {
    add("film.scene.treatment");
    add('film.scene.treatment="cel-v1"');
  }
  if (key === 'design.stage3d.look="dots"') {
    add("design.stage3d");
    add("design.stage3d.look");
    add('design.stage3d.look="cel"');
  }
  if (key === "channel.publishing.youtubeHandle") add("channel.publishing");
  if (cuts) {
    const all = windows.flatMap(w => w.before ? [w.before, w.after] : [w.after]);
    for (const field of obligations(key, cutsSchema, all)) add(field);
  }
  if (key === "film.production.cta") {
    add(key + '="on"');
    add(key + '="off"');
  }
  if (proof.change === titleBatch) {
    for (const path of ["glyphTracks", "glyphTracks[].property", "glyphTracks[].keyframes", "glyphTracks[].keyframes[].ease"]) {
      add(key + "[]." + path);
    }
    for (const cell of cells) {
      const field = cell.key.replace("film.effects.titles", key);
      region(cell.column * 80, cell.row * rowHeight, 80, rowHeight, field);
      add(field);
    }
  }
  if (proof.snapshot) add(proof.snapshot);
  return { fields, regions };
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-proof-"));
  environment.AIDEOS_VIDEOS_DIR = root;
  environment.AIDEOS_DELIVERY_DIR = root;
  environment.AIDEOS_CHANNELS_DIR = path.join(root, "channels");
  const irOnly = process.argv.includes("--ir-only");
  const preview = irOnly ? undefined : createPreviewEngine();
  const report = coverage();
  try {
    if (preview) report.checkCompatibility(root);
    else console.log("IR diagnostic only. Drawing and compatibility remain unproved.");
    report.checkFixtures(root);
    const failures: Error[] = [];
    for (const field of checkArtwork(failures)) report.proved(field);
    failures.push(...checkTrackTails());
    for (const key of [...checkRules(), ...checkLocks(), ...checkUndo(root), ...await checkBeatReport(), ...checkCues(root), ...await checkClaims()]) report.proved(key);
    if (preview) for (const key of await checkCinema(root)) report.proved(key);
    for (const proof of pictures) {
      const start = performance.now();
      const expected = expectations(proof);
      for (const field of expected.fields) report.scheduled(field);
      const { slug, key, format = "long" } = proof;
      const dir = path.join(root, slug);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.cpSync(path.join(packages, slug), dir, { recursive: true });
      const base = readFilm(slug)!;
      delete base.effects;
      base.production = { music: "off", sfx: "off" };
      base.plainGround = { reason: "Measure the foreground against a fixed ground." };
      if (stagePictures.includes(proof) || proof.grid) {
        base.shots = base.shots.slice(0, 4);
        base.chapters = [base.chapters[0]];
        base.scene!.durationFrames = 360;
        base.scene!.audioDurationMs = 12000;
      }
      const pair = [];
      let absent: RenderIr | undefined;
      const cuts = cutPictures.includes(proof);
      const probes = cuts ? windows : spans.includes(proof) ? [
        { frame: 40, key: "startFrame" }, { frame: 42, key: "endFrame" },
      ] : [{ frame: 0, key }];

      for (const on of [false, true]) {
        const next = structuredClone(base);
        proof.change(next, on);
        if (proof.design) buildPicture(next, printed.some(p => p === proof));
        else writeFilm(slug, next, { owner: true, baseRev: readStoredFilm(slug)!.rev });
        const film = readFilm(slug)!;
        const ir = emitFilmIr(film, format).ir;
        report.emitted(ir);
        if (proof.snapshot) {
          if (on) assert.deepEqual(ir, absent, key);
          else absent = ir;
        } else if (proof.change === svg) checkSvg(ir, next);
        else if (proof.transition) proof.transition.check(ir, on);
        else if (proof.change === particles) assert.deepEqual(ir.particles, emitters.map(e => on ? e.after : e.before), key);
        else if (proof.change === raster) checkRaster(ir, on);
        else if (proof.grid) {
          const node = ir.stage.find(n => n.kind === "stage3d");
          assert(node?.kind === "stage3d", key);
          for (const cell of proof.grid.cells) {
            const id = cell.id + ".group.root";
            assert(node.nodes.some(n => n.id === id), key + cell.field);
            if (cell.field.startsWith("property=")) assert.equal(node.channels.some(c => c.node === id), on, cell.field);
          }
        } else assert.equal(proof.present!(ir), on, key);
        if (visibility.includes(proof) && on) {
          const node = ir.stage.find(n => n.kind === "stage3d");
          assert(node?.kind === "stage3d", key);
          assert.deepEqual(node.visible, { fromFrame: buildTimeline(film)[1].from, toFrame: ir.film.durationFrames }, key);
        }
        if (proof.change === titleBatch) checkTitles(ir, on);
        const frame = proof.frame(ir);
        if (cuts) assert.deepEqual(ir.cuts, next.cuts, key);
        if (spans.includes(proof)) {
          const node = ir.stage.find(n => n.kind === "stage3d");
          assert(node?.kind === "stage3d");
          assert.deepEqual(node.spans, next.scene!.treatments, key);
        }
        if (!preview) continue;
        const disk = fs.statfsSync(root);
        assert(disk.bavail * disk.bsize >= 3.1 * 1024 ** 3, "Less than 3.1 GiB free");
        const session = await preview.openSession(film, format);
        assert(session.supported, JSON.stringify(session));
        const last = probes.at(-1)!.frame || frame;
        const outPath = path.join(root, "sample.mp4");
        await createRenderJob({ film, format, outPath, profile: "final", frames: [frame, last] }, createNativeRenderer()).run();
        const decoded = pixels(outPath, last - frame + 1);
        fs.rmSync(outPath);
        const samples = [];
        for (const probe of probes) {
          const time = probe.frame || frame;
          const still = previewPixels(root, (await preview.frame(session.session, time, { encoding: "png" })).bytes);
          const offset = (time - frame) * still.length;
          const video = decoded.subarray(offset, offset + still.length);
          const error = difference(still, video);
          assert(error < 4, `${probe.key}: preview/export error ${error}`);
          samples.push({ still, video });
        }
        pair.push(samples);
      }
      if (!preview) continue;
      if (proof.snapshot) {
        assert.deepEqual(pair[0][0].still, pair[1][0].still, key);
        assert.deepEqual(pair[0][0].video, pair[1][0].video, key);
        report.retiredArray(key, proof.snapshot);
        continue;
      }
      for (const [index, probe] of probes.entries()) {
        const [before, after] = pair.map(samples => samples[index]);
        const a = difference(before.still, after.still);
        const b = difference(before.video, after.video);
        assert(a > 0 && b > 0, `${key}: ${probe.key} did not change (preview ${a}, export ${b})`);
      }
      for (const { x, y, w, h, name } of expected.regions) checkRegion(pair[0][0], pair[1][0], x, y, w, h, name);
      for (const field of expected.fields) report.proved(field);
      console.log(key, Math.round(performance.now() - start), "ms");
    }
    report.finish(failures);
  } finally {
    preview?.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

void main();
