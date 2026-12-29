/**
 * File Description: Preflights narration-bound Cinema drafts and independent reel programs, records the film's music
 * choice in its manifest, and holds a manifest to the Style Scout look preset of the film's approved style recipe and to
 * the frame rate of the film's cadence; the film's pauses re-time the narration before the timeline is resolved.
 * Inputs and outputs: package inputs, requested format and approved look preset -> authoring instructions or validated
 * timeline identity, hashed with the cache-verified sound plan (the manifest gains the default scorer's library track when it named none).
 * Used by: backend/pipeline/run.ts and backend/pipeline/render.ts.
 */
import { CADENCE_SPECS, PAUSE_RESTS, type Cadence, type ProductionControls } from "../../src/dl/productionControls";
import { withFilmContext } from "../filmContext";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { DELIVERY_CONFIG } from "../../src/dl/delivery";
import type { CinemaLookPreset } from "../../src/dl/cinemaPresets";
import { loadAudioLibrary, verifyAudioItem } from "../audioLibrary/library";
import { applyCinemaBeatTiming, saveCinemaManifestAtomic, withoutCinemaBeatTiming } from "../beatTiming/cinema";
import { resolveCinemaTimeline, type ResolvedCinemaTimeline } from "../cinema/cues";
import { resolveCinemaMusic } from "../cinema/soundDesign";
import { cinemaSoundPlanIdentity } from "../cinema/craft/libraryAudio";
import { loadCinemaScene } from "../cinema/sceneProgram";
import { loadCinemaManifest, loadTimedWords, prepareNarration } from "../cinema/runner";
import { cinemaInputs } from "../reelCut/store";
import { gateCinemaDraft } from "../exportGate";
import { cinemaSwitchedOff } from "../exportGate/facts";
import { cinemaManifestSchema } from "../cinema/schema";
import { resolveDarkroomFinish, type DarkroomPresetId } from "../cinema/darkroom/presets";
import { schemaText } from "../schemaText";
import { shortToolList } from "../toolbox/catalog";
import { filmGuide } from "../filmGuide";
import { inputNeeded } from "./runMachine";
import type { ProductionFormat } from "./types";

/**
 * Changes when the soundtrack mixer changes what an unchanged manifest sounds like: 2 placed effects against the voice, not
 * the music; 3 lays recorded foley on every visual event, each leveled under the speech, and plays library music;
 * 4 levels each effect on what the export gate measures (its sound above 150 Hz, in the gate's window around the event)
 * and raises it until the gate hears it against the voice at that instant.
 */
export const CINEMA_MIX_VERSION = "cinema-mix/4";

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

// Returns the frame rate and picture hold of the film's cadence (a channel rule's, or the run's), or undefined without one.
export function filmCadence(controls: ProductionControls | undefined): { id: Cadence; fps: number; holdFrames: number } | undefined {
  return controls?.cadence ? { id: controls.cadence, ...CADENCE_SPECS[controls.cadence] } : undefined;
}

// Tells the author the film's cadence, or nothing when the film has none.
function cadenceSection(controls: ProductionControls | undefined): string {
  const cadence = filmCadence(controls);
  if (!cadence) return "";
  const hold = cadence.holdFrames > 1 ? `, and each drawn picture is held ${cadence.holdFrames} frames` : "";
  return `\nThis film's cadence is fixed at ${cadence.id}: set \`"fps": ${cadence.fps}\` in the manifest${hold}. The check refuses another frame rate.\n`;
}

// Tells the author how the film's pauses (a channel rule's, or the run's) shape the narration, or nothing without them.
function pausesSection(controls: ProductionControls | undefined): string {
  const pauses = controls?.pauses;
  if (!pauses) return "";
  if (pauses === "as-spoken") return "\nThis film keeps the narration's pauses as spoken: `score.quantizePauses` has no effect.\n";
  const rests = PAUSE_RESTS[pauses];
  return `\nThis film's pauses are fixed at ${pauses}: each pause of 0.28 s or more becomes a ${rests.clauseSec} s rest, and each sentence end a ${rests.sentenceSec} s rest, snapped to the beat grid of \`score.bpm\`. Cues bound to words move with them; the film's length changes.\n`;
}

// Lists what the export gate will hold this film to, or nothing when its channel asks for none of it.
function gateSection(controls: ProductionControls | undefined): string {
  const off = cinemaSwitchedOff(controls);
  const rules = [
    ...(off.cta ? [] : ["- The last thing the narration says asks the viewer to act and names this subject."]),
    ...(off.tempo ? [] : [`- The first 3 seconds hold two visual events after the opening frame (a cut, a
  contact or a camera move) and one impact sound as loud as the voice.
- No stretch longer than about 3 seconds (reel) or 5 seconds (long) passes
  without a cut, a contact or a camera move. List every one of them in shots,
  contacts or camera.
- Every cut, camera move and contact has its own sound within half a second. The
  automatic recorded foley covers them, and the hook gets the impact.`]),
  ];
  return rules.length ? `The export gate refuses a film that breaks any of these:\n${rules.join("\n")}\n` : "";
}

// Tells the author the channel's default Darkroom finish, or nothing without one.
function darkroomSection(channelDarkroom: DarkroomPresetId | undefined): string {
  if (!channelDarkroom) return "";
  return `\nThis channel's default Darkroom finish is \`${channelDarkroom}\`. Set \`"darkroom"\` in \`cinema/manifest.json\` to choose another finish, or \`"none"\` to turn it off.\n`;
}

// Writes cinema/BRIEF.md. It shows no sample manifest, because agents copy the look of a sample, and names no file a confined agent cannot read.
export function cinemaBrief(pkg: string, formats: ProductionFormat[], preset?: CinemaLookPreset, controls?: ProductionControls, channelDarkroom?: DarkroomPresetId) {
  const file = path.join(pkg, "cinema/BRIEF.md");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, withFilmContext(path.basename(pkg), `# Cinema brief

${filmGuide()}

## This film

This film is cut from shots on a 3D stage. Read \`script.md\` and \`voiceover_words.json\` in the film's folder, and listen to \`voiceover.wav\` if you can. Plan every shot first: what we see happen, why this picture, how it arrives from the shot before, and the spoken word it lands on. Then write \`cinema/manifest.json\`.

- Formats: ${formats.join(", ")}. Long is 1920x1080, reel is 1080x1920.
- A tall film with its own shots has its own manifest, \`reel/cinema/manifest.json\`. For its own narration, put \`words.json\` and \`voiceover.wav\` beside it, both together.
- Every number on screen is said in the narration.
${preset ? presetBriefSection(preset) : ""}${cadenceSection(controls)}${pausesSection(controls)}${darkroomSection(channelDarkroom)}
## Every tool there is

${shortToolList()}

For how a tool works and where it stops: \`aideos toolbox <area, tool or word>\`.

## The format of manifest.json

Cues tie cuts, captions, contacts and sounds to spoken words. Choose your own palette and score; the defaults are only there to keep old films rendering.

\`\`\`text
${schemaText(cinemaManifestSchema)}
\`\`\`

- \`camera\`: a push or pull has an \`amount\` (0.12 is 12 percent closer or wider), a pan has a \`direction\` and a \`distance\` in frame widths. Its cues say when it starts and ends; without them it lasts the whole shot.
- \`contacts\`: the moments something touches, lands or changes.
- \`music\`: a track id from \`aideos toolbox music\`. Leave it out and a scorer picks one.
- \`audioCues\`: every cut, camera move and contact already gets a recorded sound. For another one use \`kind: "foley"\` and a \`role\`. If a check says a sound is missing, run \`aideos audio fetch\`.
- \`score.quantizePauses\` with \`score.bpm\` moves pauses onto the beat without changing the speech.

## Your own objects

Objects, words and light for a new subject live in \`scene.ts\` or \`scene.mjs\` beside the manifest. That needs a shell. Default-export \`{ id, buildAtlasSpec(timeline), renderFrame(ctx, stage, atlas) }\` with the manifest's \`scene\` as its id. The only import allowed is \`@aideos/cinema/math3d\`. Without this file a film can only reuse a finished scene, and a finished scene tells its own story.

## Check

Run the same command again to check the draft. Only \`--final-export\` makes the finished video, so leave it out until the owner asks.

${gateSection(controls)}`));
  return file;
}

// Validates the scene program and resolves the exact post-quantization timeline before export.
export async function planCinema(
  slug: string,
  format: ProductionFormat,
  requireIndependent = false,
  preset?: CinemaLookPreset,
  controls?: ProductionControls,
  channelDarkroom?: DarkroomPresetId,
) {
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
  const cadence = filmCadence(controls);
  if (cadence && manifest.fps !== cadence.fps) {
    throw new Error(`${manifestPath} sets fps ${manifest.fps}, but this film's cadence is ${cadence.id}, which renders at ${cadence.fps} fps. Set "fps": ${cadence.fps}.`);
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
  const pauses = controls?.pauses;
  const { words } = prepareNarration(manifest, sourceWords, narrationWavPath, pauses);
  let timeline = resolveCinemaTimeline(manifest, words);
  if (recordCinemaMusicChoice(manifestPath, timeline)) {
    timeline = resolveCinemaTimeline(loadCinemaManifest(manifestPath), words);
  }
  if (controls?.cutOnBeat === "on") {
    const timed = await applyCinemaBeatTiming({
      manifest: timeline.manifest,
      words,
      narrationWavPath,
      format,
      controls,
    });
    if (JSON.stringify(timed) !== JSON.stringify(timeline.manifest)) {
      saveCinemaManifestAtomic(manifestPath, timed);
      timeline = resolveCinemaTimeline(timed, words);
    }
  } else if (controls?.cutOnBeat === "off" && timeline.manifest.beatTiming) {
    const restored = withoutCinemaBeatTiming(timeline.manifest);
    saveCinemaManifestAtomic(manifestPath, restored);
    timeline = resolveCinemaTimeline(restored, words);
  }
  if (format === "reel" && timeline.durationSec > DELIVERY_CONFIG.reel.maxSec) throw new Error("Cinema reel exceeds the reel duration cap");
  const darkroom = resolveDarkroomFinish(timeline.manifest.darkroom, channelDarkroom).preset ?? undefined;
  const draftGate = gateCinemaDraft(timeline, words, format, controls);
  // The mix is made by code and the cache-verified library, so its version and sound plan are part of what an earlier render was made from.
  // A cadence, pauses or darkroom join the list only when the film has them, so a film without them keeps the identity it always had.
  const hash = createHash("sha256").update(JSON.stringify([
    CINEMA_MIX_VERSION, format, inputs.independent, timeline.manifest, words, scene.hash,
    ...(cadence ? [cadence] : []),
    ...(pauses ? [{ pauses }] : []),
    ...(darkroom ? [{ darkroom }] : []),
  ]));
  hash.update(cinemaSoundPlanIdentity(timeline));
  hash.update(fs.readFileSync(narrationWavPath));
  return {
    ...inputs, sceneProgram: scene.program, inputHash: hash.digest("hex"), title: manifest.title, draftGate,
    shotCount: timeline.shots.length, durationSec: timeline.durationSec,
    ...(cadence ? { cadence } : {}),
    ...(pauses ? { pauses } : {}),
    ...(darkroom ? { darkroom } : {}),
  };
}

// Checks the manifest's music choice against the cached library and, when it names none, writes the default scorer's pick into it; returns true when it wrote.
export function recordCinemaMusicChoice(manifestPath: string, timeline: ResolvedCinemaTimeline): boolean {
  const decision = resolveCinemaMusic({
    manifest: timeline.manifest,
    durationSec: timeline.durationSec,
    meanShotSec: timeline.shots.length ? timeline.durationSec / timeline.shots.length : null,
    library: loadAudioLibrary().items,
    isCached: (item) => verifyAudioItem(item).status === "valid",
  });
  if (timeline.manifest.music || decision.source !== "library") return false;
  const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
  raw.music = decision.choice;
  fs.writeFileSync(manifestPath, JSON.stringify(raw, null, 2) + "\n");
  return true;
}

export type CinemaPlan = Exclude<Awaited<ReturnType<typeof planCinema>>, { kind: "needs_input" }>;
