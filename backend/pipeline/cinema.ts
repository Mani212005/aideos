/**
 * File Description: Preflights narration-bound Cinema drafts and independent reel programs, and holds a manifest to
 * the Style Scout look preset of the film's approved style recipe.
 * Inputs and outputs: package inputs, requested format and approved look preset -> authoring instructions or validated timeline identity.
 * Used by: backend/pipeline/run.ts and backend/pipeline/render.ts.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { DELIVERY_CONFIG } from "../../src/dl/delivery";
import type { CinemaLookPreset } from "../../src/dl/cinemaPresets";
import { resolveCinemaTimeline } from "../cinema/cues";
import { loadCinemaScene } from "../cinema/sceneProgram";
import { loadCinemaManifest, loadTimedWords, prepareNarration } from "../cinema/runner";
import { cinemaInputs } from "../reelCut/store";
import { gateCinemaDraft } from "../exportGate";
import { inputNeeded } from "./runMachine";
import type { ProductionFormat } from "./types";

/** Changes when the soundtrack mixer changes what an unchanged manifest sounds like: 2 places effects against the voice, not the music. */
const CINEMA_MIX_VERSION = "cinema-mix/2";

// Describes the approved look preset for the brief: the exact palette and the ground each shot takes in turn.
function presetBriefSection(preset: CinemaLookPreset): string {
  return `
## Approved style: ${preset.name}

The owner approved this look. Use exactly this palette (no other keys) and give
shot N the ground groundSequence[N mod ${preset.groundSequence.length}]. The draft check refuses anything else.
palette: ${JSON.stringify(preset.palette)}
groundSequence: ${JSON.stringify(preset.groundSequence)}
`;
}

// Checks that a manifest uses the approved preset's palette exactly and cycles its ground sequence shot by shot.
export function cinemaPresetIssues(
  manifest: { palette: Record<string, unknown>; shots: Array<{ id: string; ground: string }> },
  preset: CinemaLookPreset,
): string[] {
  const issues: string[] = [];
  const same = (a: unknown, b: readonly number[]) =>
    Array.isArray(a) && a.length === b.length && a.every((value, index) => typeof value === "number" && Math.abs(value - b[index]) < 1e-6);
  for (const [key, rgb] of Object.entries(preset.palette)) {
    if (!same(manifest.palette[key], rgb)) issues.push(`palette.${key} must be ${JSON.stringify(rgb)}`);
  }
  for (const key of Object.keys(manifest.palette)) {
    if (!(key in preset.palette)) issues.push(`palette.${key} is not in the approved palette`);
  }
  manifest.shots.forEach((shot, index) => {
    const ground = preset.groundSequence[index % preset.groundSequence.length];
    if (shot.ground !== ground) issues.push(`shot ${shot.id} must use ground "${ground}", not "${shot.ground}"`);
  });
  return issues;
}

// Writes a package-local brief that stays useful across edits to the narration.
export function cinemaBrief(pkg: string, formats: ProductionFormat[], preset?: CinemaLookPreset) {
  const file = path.join(pkg, "cinema/BRIEF.md");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `# Cinema authoring brief

Read ../script.md and ../voiceover_words.json. Listen to ../voiceover.wav.
Author manifest.json using aideos.cinema/1 and a scene ID.
See backend/cinema/schema.ts and test_fixtures/cinema/cartridge-swap/manifest.json.
For a new subject put scene.ts or scene.mjs beside its manifest. Default-export
a CinemaSceneProgram with the same id, buildAtlasSpec(timeline) and
renderFrame(ctx, stage, atlas). Use @aideos/cinema/math3d for math helpers.
Only run trusted source. Omit the module to use a registered scene.
Requested formats: ${formats.join(", ")}. Compose long at 1920x1080 and reel at 1080x1920.
For a separately directed reel use ../reel/cinema/manifest.json with its own shots,
score and cues. Keep claims tied to the same sources. Supply words.json and
voiceover.wav together beside the reel manifest for its own narration.

Plan a visual metaphor, ground, typography, material, camera intent and editorial
bridge for each shot. Bind cuts, captions, contact and sound to spoken words.
Set score.quantizePauses and score.bpm to snap pauses without stretching speech.
Check HUD clearance and the opening hook.

The export gate refuses a film that breaks any of these (docs/EXPORT_GATE.md):
- The last thing the narration says asks the viewer to act and names this subject.
- The first 3 seconds hold two visual events after the opening frame (a cut or a
  contact) and one impact sound as loud as the voice.
- No stretch longer than about 3 seconds (reel) or 5 seconds (long) passes
  without a cut or a contact. List every one of them in shots or contacts.
- Every cut and contact has its own audio cue within half a second. autoCutSwish
  covers the cuts.
 Rerun the same command to validate
the draft. Only --final-export produces masters, stems, sheets and review reports.
${preset ? presetBriefSection(preset) : ""}`);
  return file;
}

// Validates the scene program and resolves the exact post-quantization timeline before export.
export async function planCinema(slug: string, format: ProductionFormat, requireIndependent = false, preset?: CinemaLookPreset) {
  const inputs = cinemaInputs(slug, format);
  const { manifestPath, wordsPath, narrationWavPath } = inputs;
  if (!fs.existsSync(manifestPath) || (requireIndependent && !inputs.independent)) {
    const name = requireIndependent ? "reel/cinema/manifest.json" : "cinema/manifest.json";
    return inputNeeded("needs_cinema", ["Read cinema/BRIEF.md.", `Author ${name} and rerun the same command.`], `Missing ${name}`);
  }
  const manifest = loadCinemaManifest(manifestPath);
  if (format === "long" ? manifest.width <= manifest.height : manifest.height <= manifest.width) {
    throw new Error(`${format} requires a ${format === "long" ? "landscape" : "portrait"} Cinema manifest. Check --formats.`);
  }
  const presetIssues = preset ? cinemaPresetIssues(manifest, preset) : [];
  if (presetIssues.length) {
    throw new Error(`${manifestPath} leaves the approved "${preset!.name}" look: ${presetIssues.join("; ")}. See the approved style in cinema/BRIEF.md.`);
  }
  if (inputs.independent) {
    const source = cinemaInputs(slug, "long").manifestPath;
    if (fs.existsSync(source)) {
      const original = loadCinemaManifest(source);
      for (const claim of manifest.claims) {
        if (!original.claims.some((item) => item.id === claim.id && item.value === claim.value &&
          item.unit === claim.unit && item.text === claim.text)) throw new Error(`Unverified reel claim: ${claim.id}`);
      }
    }
  }
  const scene = await loadCinemaScene(manifestPath, manifest.scene);
  const sourceWords = loadTimedWords(wordsPath);
  if (!sourceWords.length || sourceWords.some((word, index) => !Number.isFinite(word.start) || !Number.isFinite(word.end) ||
    word.start < 0 || word.end <= word.start || (index > 0 && word.start < sourceWords[index - 1].start))) {
    throw new Error(`Invalid Cinema word timings in ${wordsPath}`);
  }
  const { words } = prepareNarration(manifest, sourceWords, narrationWavPath);
  const timeline = resolveCinemaTimeline(manifest, words);
  if (format === "reel" && timeline.durationSec > DELIVERY_CONFIG.reel.maxSec) throw new Error("Cinema reel exceeds the reel duration cap");
  const draftGate = gateCinemaDraft(timeline, words, format);
  // The mix is made by code, so its version is part of what an earlier render was made from.
  const hash = createHash("sha256").update(JSON.stringify([CINEMA_MIX_VERSION, format, inputs.independent, manifest, words, scene.hash]));
  hash.update(fs.readFileSync(narrationWavPath));
  return { ...inputs, sceneProgram: scene.program, inputHash: hash.digest("hex"), title: manifest.title, draftGate, shotCount: timeline.shots.length, durationSec: timeline.durationSec };
}

export type CinemaPlan = Exclude<Awaited<ReturnType<typeof planCinema>>, { kind: "needs_input" }>;
