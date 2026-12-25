/**
 * File Description: Gathers what the export gate needs to know about one export: from a canvas film's own data and the mixer its export uses, from a rendered Cinema video's signed evidence and stems, or from a Cinema draft's timeline before it is rendered.
 * Inputs and outputs: a Film and format, rendered Cinema files, or a Cinema timeline -> GateFacts.
 * Used by: backend/exportGate/index.ts.
 */

import fs from "node:fs";
import path from "node:path";
import type { Film } from "../../src/dl/schema";
import { normalizeFilmSoundtrack } from "../../src/dl/schema";
import { filmDirection, hasOwnSettings, type ProductionControls } from "../../src/dl/productionControls";
import { deliveryTimeline, type DeliveryFormat } from "../../src/dl/delivery";
import { resolveAudioSourcePath } from "../audio";
import type { ResolvedCinemaTimeline } from "../cinema/cues";
import { deliveryGaps } from "../deliveryGate";
import { groundGaps } from "../deliveryGround";
import { probeVideo } from "../media/probe";
import type { TimedWord } from "../pcm";
import { loadCinemaEvidence } from "../review/cinemaEvidence";
import { loadNarration, sentenceSpansFromWords } from "../review/speech";
import type { SpokenSentence } from "./cta";
import { evidenceEvents, filmCaptionTimes, filmEvents } from "./events";
import { silentMusicGap, type GateFacts, type Known } from "./gate";
import { measureFilmStems, measureStemFiles, type StemFiles, type StemLevels } from "./sound";

// Splits timed words into sentences, or says why that cannot be done.
export function sentencesOf(words: readonly TimedWord[]): Known<SpokenSentence[]> {
  if (words.length === 0) return { missing: "the narration has no words" };
  const spans = sentenceSpansFromWords(words);
  if (spans.length === 0) return { missing: "the narration's words carry no sentence punctuation, so its last sentence cannot be found" };
  return { value: spans.map(({ text, startSec, endSec }) => ({ text, startSec, endSec })) };
}

// Reads a word timing file into sentences.
function sentencesFromFile(file: string | null): Known<SpokenSentence[]> {
  if (!file || !fs.existsSync(file)) return { missing: `there are no word times for the narration${file ? ` (${file})` : ""}` };
  try {
    const narration = loadNarration(file);
    return narration.timed ? sentencesOf(narration.words) : { missing: `${file} has the text but no word times` };
  } catch (error) {
    return { missing: error instanceof Error ? error.message : String(error) };
  }
}

// Finds the word timings saved beside the narration a film plays.
export function filmWordsFile(film: Film): string | null {
  const src = film.voiceover?.src ?? film.audioClips?.find((clip) => (clip.channel ?? "voiceover") === "voiceover")?.src;
  if (!src) return null;
  try {
    const audio = resolveAudioSourcePath(src);
    return path.join(path.dirname(audio), `${path.basename(audio).replace(/\.[^.]+$/, "")}_words.json`);
  } catch {
    return null;
  }
}

// Reads the settings that switch a rule off for this film.
function switchedOff(controls: ProductionControls | undefined): GateFacts["switchedOff"] {
  const off = (part: string) => `${part} is off in this film's settings`;
  return {
    ...(controls?.voice === "off" ? { cta: off("the voice") } : controls?.cta === "off" ? { cta: off("the call to action") } : {}),
    ...(controls?.sfx === "off" ? { sfx: off("sound effects") } : {}),
    ...(controls?.tempo === "free" ? { tempo: "this film sets its own pace" } : {}),
  };
}

// Gathers the facts of a canvas film in one format. The sound is the export's own mix, so this runs before a frame is drawn.
export async function filmFacts(film: Film, format: DeliveryFormat, options: { words?: string; onProgress?: (message: string) => void } = {}): Promise<GateFacts> {
  const delivery = deliveryTimeline(film, format);
  const story = sentencesFromFile(options.words ?? filmWordsFile(film));
  const card = delivery.cardWords.length === 0 ? [] : [{
    text: delivery.cardWords.map((word) => word.text).join(" "),
    startSec: delivery.cardWords[0].startFrame / film.fps,
    endSec: delivery.cardWords[delivery.cardWords.length - 1].endFrame / film.fps,
  }];
  const effects = normalizeFilmSoundtrack(film).sfx.length + (film.audioClips ?? []).filter((clip) => clip.channel === "sfx").length;
  const measured = await measureFilmStems(film, format, options.onProgress);
  return {
    subject: film.title, title: film.title, format, direction: filmDirection(film),
    storySec: delivery.storyFrames / film.fps,
    sentences: "value" in story ? { value: [...story.value, ...card] } : story,
    events: { value: filmEvents(film, format) },
    captionSec: { value: filmCaptionTimes(film, format) },
    sound: "unavailable" in measured ? { missing: `the sound mix could not be measured (${measured.unavailable})` } : { value: measured },
    declaredEffects: effects,
    ...(film.soundtrack?.quiet ? { quiet: film.soundtrack.quiet } : {}),
    delivery: { value: [...deliveryGaps(film, format), ...groundGaps(film, format)].map((gap) => gap.message) },
    switchedOff: switchedOff(film.production),
  };
}

// Reads the same for Cinema, which held every rule until films had settings of their own: an older film is still held to all.
export function cinemaSwitchedOff(controls: ProductionControls | undefined): GateFacts["switchedOff"] {
  return hasOwnSettings(controls) ? switchedOff(controls) : {};
}

/** The files of one rendered Cinema video. */
export interface CinemaRender {
  mp4: string;
  title: string;
  format: DeliveryFormat;
  /** Signed evidence; found beside the video when not given. */
  evidence?: string;
  words?: string;
  stems?: StemFiles;
  /** The film's settings. Without them the video is held to every rule. */
  controls?: ProductionControls;
}

// Names the stem files the Cinema renderer writes beside its video.
export function cinemaStems(mp4: string): StemFiles {
  const dir = path.join(path.dirname(mp4), "stems");
  return { voice: path.join(dir, "narration.wav"), music: path.join(dir, "music.wav"), effects: path.join(dir, "fx.wav") };
}

// Measures the stems of a rendered video, or says which are missing.
async function measureRender(files: StemFiles): Promise<Known<StemLevels>> {
  const absent = Object.entries(files).filter(([, file]) => !fs.existsSync(file)).map(([name]) => name);
  if (absent.length) return { missing: `the separate ${absent.join(", ")} audio of this video was not kept, so its sound cannot be measured` };
  try {
    return { value: await measureStemFiles(files) };
  } catch (error) {
    return { missing: `the sound could not be measured (${error instanceof Error ? error.message.slice(-300) : String(error)})` };
  }
}

// Gathers the facts of a rendered Cinema video from its signed evidence, word times and stems.
export async function cinemaFacts(render: CinemaRender): Promise<GateFacts> {
  const evidence = await loadCinemaEvidence(render.mp4, render.evidence);
  const sound = await measureRender(render.stems ?? cinemaStems(render.mp4));
  const unsigned = evidence.status === "absent" ? "this video has no evidence file that lists its cuts" : evidence.status === "verified" ? "" : evidence.reason;
  return {
    subject: render.title || path.basename(render.mp4), title: render.title, format: render.format, direction: "cinema",
    storySec: probeVideo(render.mp4).durationSec,
    sentences: sentencesFromFile(render.words ?? null),
    events: evidence.status === "verified" ? { value: evidenceEvents(evidence.evidence) } : { missing: unsigned },
    captionSec: evidence.status !== "verified" ? { missing: unsigned } : evidence.evidence.captions
      ? { value: evidence.evidence.captions.map((caption) => caption.startSec) } : { missing: "its evidence file does not list the captions" },
    sound,
    declaredEffects: null,
    delivery: evidence.status === "stale" || evidence.status === "invalid"
      ? { value: [`The evidence file does not belong to this video (${unsigned}): render it again.`] }
      : unsigned ? { missing: unsigned } : "missing" in sound ? { missing: `music: ${sound.missing}` } : { value: silentMusicGap(sound.value) },
    switchedOff: cinemaSwitchedOff(render.controls),
  };
}

// Gathers what a Cinema draft already shows before it is rendered; its sound is not known yet.
export function cinemaDraftFacts(timeline: ResolvedCinemaTimeline, words: readonly TimedWord[], format: DeliveryFormat, controls?: ProductionControls): GateFacts {
  const missing = "the film is not rendered yet";
  return {
    subject: timeline.manifest.title, title: timeline.manifest.title, format, direction: "cinema",
    storySec: timeline.durationSec,
    sentences: sentencesOf(words),
    events: { value: evidenceEvents({
      schema: "aideos.cinema-evidence/1", mp4Sha256: "",
      edits: timeline.edits.map((edit) => ({ timeSec: edit.timeSec })),
      cues: [
        ...timeline.contacts.map((contact) => ({ category: "contact", timeSec: contact.timeSec })),
        ...timeline.cameraMoves.map((move) => ({ category: "camera", timeSec: move.startSec })),
      ],
    }) },
    captionSec: { value: timeline.captions.map((caption) => caption.startSec) },
    sound: { missing }, declaredEffects: null, delivery: { missing }, switchedOff: cinemaSwitchedOff(controls),
  };
}
