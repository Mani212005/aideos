/**
 * File Description: Renders the sample still of each tested style recipe so the owner can choose a style by eye before
 * approving a film. Each sample is one strip of three real frames. The two Cinema recipes come from the Style Scout
 * (the Studio's 3-Way Look Test engine, backend/preview/cinemaPreview.ts) run on the committed cartridge-swap Cinema
 * fixture; the canvas recipe comes from the native renderer drawing the committed hello-scene example bound to the
 * recipe's theme. Nothing here is mocked: the frames are the renderers' own output.
 * Inputs and outputs: an output directory (default docs/style-recipes) -> <recipe id>.png strips, three frames each.
 * Used by: backend/filmApproval/cli.ts (aideos approval samples).
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseFilm } from "../../src/dl/schema";
import { STYLE_RECIPES, recipeCanvasTheme, recipeCinemaPreset, type StyleRecipe } from "../../src/styleRecipes";
import { loadCinemaManifest, loadTimedWords } from "../cinema/runner";
import { environment } from "../env";
import { REPO_ROOT } from "../paths";
import { createCinemaPreviewEngine } from "../preview/cinemaPreview";
import { renderReviewStills } from "../sceneKit/reviewStills";

/** Where the committed sample strips live; aideos approval recipes prints these paths. */
export const STYLE_RECIPE_SAMPLES_DIR = path.join(REPO_ROOT, "docs", "style-recipes");

/** Width and height of one frame in a strip: the Style Scout's own wide thumbnail size. */
const FRAME_W = 480;
const FRAME_H = 270;

const CINEMA_FIXTURE = path.join(REPO_ROOT, "test_fixtures", "cinema", "cartridge-swap");
const CANVAS_EXAMPLE = path.join(REPO_ROOT, "examples", "hello-scene", "film.json");

// Returns the committed sample strip path of a recipe.
export function styleRecipeSamplePath(recipe: Pick<StyleRecipe, "id">, dir = STYLE_RECIPE_SAMPLES_DIR): string {
  return path.join(dir, `${recipe.id}.png`);
}

// Joins three frame PNGs side by side into one strip, each scaled to the Style Scout thumbnail size.
function writeStrip(frames: string[], target: string): void {
  if (frames.length !== 3) throw new Error(`a sample strip needs three frames, got ${frames.length}`);
  const scale = frames.map((_, index) => `[${index}:v]scale=${FRAME_W}:${FRAME_H}:flags=lanczos[f${index}]`).join(";");
  execFileSync("ffmpeg", [
    "-v", "error", "-y",
    ...frames.flatMap((frame) => ["-i", frame]),
    "-filter_complex", `${scale};[f0][f1][f2]hstack=inputs=3`,
    "-frames:v", "1", target,
  ]);
}

// Renders the Style Scout frames of both Cinema recipes from one seeded copy of the cartridge-swap fixture.
async function renderCinemaSamples(recipes: StyleRecipe[], outDir: string, work: string): Promise<string[]> {
  const videosDir = path.join(work, "videos");
  const slug = "style-recipe-sample";
  const pkg = path.join(videosDir, slug);
  fs.mkdirSync(path.join(pkg, "cinema"), { recursive: true });
  const manifest = loadCinemaManifest(path.join(CINEMA_FIXTURE, "manifest.json"));
  fs.writeFileSync(path.join(pkg, "cinema", "manifest.json"), JSON.stringify({ ...manifest, width: 1920, height: 1080 }, null, 2));
  fs.writeFileSync(path.join(pkg, "voiceover_words.json"), JSON.stringify({ words: loadTimedWords(path.join(CINEMA_FIXTURE, "words.json")) }, null, 2));

  const previous = environment.AIDEOS_VIDEOS_DIR;
  environment.AIDEOS_VIDEOS_DIR = videosDir;
  const engine = createCinemaPreviewEngine();
  try {
    const { cards } = await engine.generateLookTests(slug, "long");
    const written: string[] = [];
    for (const recipe of recipes) {
      const preset = recipeCinemaPreset(recipe);
      const card = cards.find((item) => item.preset.id === preset?.id);
      if (!card) throw new Error(`the Style Scout rendered no card for "${recipe.id}" (preset ${preset?.id ?? "none"})`);
      const frames = [...card.frames].sort((a, b) => a.slot - b.slot).map((frame) => {
        const file = path.join(work, `${recipe.id}-${frame.slot}.png`);
        fs.writeFileSync(file, Buffer.from(frame.dataUrl.replace(/^data:image\/png;base64,/, ""), "base64"));
        return file;
      });
      const target = styleRecipeSamplePath(recipe, outDir);
      writeStrip(frames, target);
      written.push(target);
    }
    return written;
  } finally {
    engine.close();
    if (previous === undefined) delete environment.AIDEOS_VIDEOS_DIR;
    else environment.AIDEOS_VIDEOS_DIR = previous;
  }
}

// Renders a canvas recipe's strip: the hello-scene example bound to the recipe's theme, one native still per shot.
async function renderCanvasSample(recipe: StyleRecipe, outDir: string, work: string): Promise<string> {
  const theme = recipeCanvasTheme(recipe);
  if (!theme) throw new Error(`recipe "${recipe.id}" names no canvas theme`);
  const source = JSON.parse(fs.readFileSync(CANVAS_EXAMPLE, "utf8"));
  // The design check holds a bound film's artwork to its one accent, so the example's SVGs are drawn with the
  // recipe's accent in place of their own (from copies in the work folder; the committed example is untouched).
  const visuals = path.join(work, `${recipe.id}-visuals`);
  fs.mkdirSync(visuals, { recursive: true });
  const ownAccent = new RegExp(String(source.accent).replace("#", "#?"), "gi");
  const rebind = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(rebind);
    if (!node || typeof node !== "object") return node;
    return Object.fromEntries(Object.entries(node).map(([key, value]) => {
      if (key !== "svgSource" || typeof value !== "string") return [key, rebind(value)];
      const copy = path.join(visuals, path.basename(value));
      fs.writeFileSync(copy, fs.readFileSync(path.join(REPO_ROOT, value), "utf8").replace(ownAccent, theme.accent));
      return [key, copy];
    }));
  };
  const film = parseFilm({
    ...(rebind(source) as object),
    accent: theme.accent,
    theme: { ...source.theme, background: theme.id, accent: theme.accent, accentChosen: true },
  });
  let startSec = 0;
  const picks = film.shots.slice(0, 3).map((shot, index) => {
    const frame = Math.round((startSec + shot.dur * 0.6) * film.fps);
    startSec += shot.dur;
    return { composition: "Long" as const, frame, name: `${recipe.id}-${index}` };
  });
  const stillsDir = path.join(work, recipe.id);
  await renderReviewStills(film, picks, stillsDir, 0.5);
  const target = styleRecipeSamplePath(recipe, outDir);
  writeStrip(picks.map((pick) => path.join(stillsDir, `${pick.name}.png`)), target);
  return target;
}

// Renders every tested recipe's sample strip into outDir and returns the written paths in recipe order.
export async function renderStyleRecipeSamples(outDir = STYLE_RECIPE_SAMPLES_DIR): Promise<string[]> {
  fs.mkdirSync(outDir, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-style-samples-"));
  try {
    const cinema = STYLE_RECIPES.filter((recipe) => recipe.direction === "cinema");
    const written = new Map<string, string>();
    const cinemaPaths = await renderCinemaSamples(cinema, outDir, work);
    cinema.forEach((recipe, index) => written.set(recipe.id, cinemaPaths[index]));
    for (const recipe of STYLE_RECIPES.filter((item) => item.direction === "canvas")) {
      written.set(recipe.id, await renderCanvasSample(recipe, outDir, work));
    }
    return STYLE_RECIPES.map((recipe) => written.get(recipe.id)!);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
