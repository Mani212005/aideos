/**
 * File Description: Preflights narration-bound Cinema drafts and independent reel programs.
 * Inputs and outputs: package inputs and requested format -> authoring instructions or validated timeline identity.
 * Used by: backend/pipeline/run.ts and backend/pipeline/render.ts.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { DELIVERY_CONFIG } from "../../src/dl/delivery";
import { resolveCinemaTimeline } from "../cinema/cues";
import { getCinemaScene, loadCinemaManifest, loadTimedWords, prepareNarration } from "../cinema/runner";
import { cinemaInputs } from "../reelCut/store";
import { inputNeeded } from "./runMachine";
import type { ProductionFormat } from "./types";

// Writes a package-local brief that stays useful across edits to the narration.
export function cinemaBrief(pkg: string, formats: ProductionFormat[]) {
  const file = path.join(pkg, "cinema/BRIEF.md");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `# Cinema authoring brief

Read ../script.md and ../voiceover_words.json. Listen to ../voiceover.wav.
Author manifest.json using aideos.cinema/1 and a registered scene program.
See backend/cinema/schema.ts and test_fixtures/cinema/cartridge-swap/manifest.json.
The scene key selects a CinemaSceneProgram registered in backend/cinema/runner.ts.
For new subjects, write and register a scene module using the craft kit before resuming.
Requested formats: ${formats.join(", ")}. Compose long at 1920x1080 and reel at 1080x1920.
For a separately directed reel use ../reel/cinema/manifest.json with its own shots,
score and cues. Keep claims tied to the same sources. Supply words.json and
voiceover.wav together beside the reel manifest for its own narration.

Plan a visual metaphor, ground, typography, material, camera intent and editorial
bridge for each shot. Bind cuts, captions, contact and sound to spoken words.
Set score.quantizePauses and score.bpm to snap pauses without stretching speech.
Check HUD clearance and the opening hook. Rerun the same command to validate
the draft. Only --final-export produces masters, stems, sheets and review reports.
`);
  return file;
}

// Validates registered shots and resolves the exact post-quantization timeline before export.
export function planCinema(slug: string, format: ProductionFormat, requireIndependent = false) {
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
  getCinemaScene(manifest.scene);
  const sourceWords = loadTimedWords(wordsPath);
  if (!sourceWords.length || sourceWords.some((word, index) => !Number.isFinite(word.start) || !Number.isFinite(word.end) ||
    word.start < 0 || word.end <= word.start || (index > 0 && word.start < sourceWords[index - 1].start))) {
    throw new Error(`Invalid Cinema word timings in ${wordsPath}`);
  }
  const { words } = prepareNarration(manifest, sourceWords, narrationWavPath);
  const timeline = resolveCinemaTimeline(manifest, words);
  if (format === "reel" && timeline.durationSec > DELIVERY_CONFIG.reel.maxSec) throw new Error("Cinema reel exceeds the reel duration cap");
  const hash = createHash("sha256").update(JSON.stringify([format, inputs.independent, manifest, words]));
  hash.update(fs.readFileSync(narrationWavPath));
  return { ...inputs, inputHash: hash.digest("hex"), shotCount: timeline.shots.length, durationSec: timeline.durationSec };
}

export type CinemaPlan = Exclude<ReturnType<typeof planCinema>, { kind: "needs_input" }>;
