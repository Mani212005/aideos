/**
 * File Description: The soundtrack and end-card half of the delivery gate, browser-safe so the studio can list the gaps. Every delivered video carries music, sound effects and the call to action end card; this names what a film is missing in plain language. Real deliveries call the whole gate, `assertVideoDeliverable` in backend/deliveryGround.ts, which adds the film's own textured ground (Node only).
 * Inputs and outputs: Film and delivery format -> a list of missing requirements, or a thrown DeliveryRefusedError naming each one and how to fix it.
 * Used by: backend/deliveryGround.ts (the whole gate every render calls), editor/src/components/testSwim/TestSwimOverlay.tsx, backend/cli.ts, backend/deliveryGate.test.ts.
 */

import { deliveryTimeline, DELIVERY_CONFIG, type DeliveryConfig, type DeliveryFormat } from "../src/dl/delivery";
import { isVoiceoverClip, normalizeFilmSoundtrack, type Film } from "../src/dl/schema";
import { productionCaptionsOff } from "../src/dl/productionControls";

/** The things no video ships without: music, sound effects, the end card (this file) and its own textured ground (backend/deliveryGround.ts). */
export type DeliveryRequirement = "music" | "sound-effects" | "end-card" | "ground" | "voice" | "captions" | "format" | "timing";

/** One requirement a film does not meet in one format. */
export interface DeliveryGap {
  requirement: DeliveryRequirement;
  format: DeliveryFormat;
  message: string;
  /** The film holds what its settings switch off, where the other gaps of this kind are something missing. */
  unwanted?: true;
}

/** Thrown when a film would be delivered without music, sound effects, the end card or its own textured ground. */
export class DeliveryRefusedError extends Error {
  readonly gaps: DeliveryGap[];

  constructor(filmId: string, gaps: DeliveryGap[], explicitControls = false) {
    const requirements = [...new Set(gaps.map((gap) => gap.requirement))].join(", ");
    const prefix = explicitControls ? "" :
      "every video needs music, sound effects, the end card and its own textured ground, and this one is missing ";
    super(
      `Delivery refused for "${filmId}": ${prefix}${requirements}.\n` +
        gaps.map((gap) => `  - ${gap.message}`).join("\n"),
    );
    this.name = "DeliveryRefusedError";
    this.gaps = gaps;
  }
}

// Lists what one format of a film is missing among music, sound effects and the end card.
export function deliveryGaps(film: Film, format: DeliveryFormat, config: DeliveryConfig = DELIVERY_CONFIG): DeliveryGap[] {
  const soundtrack = normalizeFilmSoundtrack(film);
  const label = `"${film.id}" (${format})`;
  const gaps: DeliveryGap[] = [];
  const controls = film.production;
  const hasMusic = soundtrack.sections.length > 0 || Boolean(film.audioClips?.some((clip) => clip.channel === "music"));
  const hasEffects = soundtrack.sfx.length > 0 || Boolean(film.audioClips?.some((clip) => clip.channel === "sfx"));
  const delivery = deliveryTimeline(film, format, { config });
  if (controls?.music === "off" && hasMusic) {
    gaps.push({ requirement: "music", format, unwanted: true, message: `${label} declares music off but still has a music source.` });
  } else if (controls?.music !== "off" && !hasMusic) {
    gaps.push({
      requirement: "music",
      format,
      message: `${label} has no music. Run "aideos design build ${film.id}" to give it the default score, or author a soundtrack in design/design.json. If the audio library is not cached yet, run "aideos audio fetch" first.`,
    });
  }
  if (controls?.sfx === "off" && hasEffects) {
    gaps.push({ requirement: "sound-effects", format, unwanted: true, message: `${label} declares sound effects off but still has an effects source.` });
  } else if (controls?.sfx !== "off" && !hasEffects) {
    gaps.push({
      requirement: "sound-effects",
      format,
      message: `${label} has no sound effects. Run "aideos design build ${film.id}" to place the default effects, or author them in the soundtrack of design/design.json. If the audio library is not cached yet, run "aideos audio fetch" first.`,
    });
  }
  if (controls?.cta === "off" && film.endCardVoice) {
    gaps.push({ requirement: "end-card", format, message: `${label} declares the CTA off but still has a CTA voice line.` });
  } else if (controls?.cta !== "off" && !delivery.card) {
    gaps.push({
      requirement: "end-card",
      format,
      message: `${label} would be delivered without the end card, which every video must end with. The end card is compulsory and cannot be switched off per film; check endCard.enabled and endCard.durationSec in aideos.config.json (currently ${config.endCard.enabled ? "on" : "off"}, ${config.endCard.durationSec[format]}s).`,
    });
  }
  if (controls?.formats && !controls.formats.includes(format)) {
    gaps.push({ requirement: "format", format, message: `${label} was not selected in the film's production formats (${controls.formats.join(", ")}).` });
  }
  if (controls?.voice === "off" && (film.voiceover || film.endCardVoice || (film.scene && film.scene.audioSource !== "none") ||
      film.audioClips?.some(isVoiceoverClip))) {
    gaps.push({ requirement: "voice", format, message: `${label} declares voice off but still has a narration source.` });
  }
  if (controls?.voice === "on" && !film.voiceover?.src && !film.audioClips?.some(isVoiceoverClip)) {
    gaps.push({ requirement: "voice", format, message: `${label} declares voice on and requires a narration source.` });
  }
  const captionsOff = film.subtitles === false || film.captions === "off";
  if ((productionCaptionsOff(controls) && (!captionsOff || film.overlayClips?.some((clip) => clip.kind === "subtitle"))) ||
      (controls?.captions === "on" && captionsOff)) {
    gaps.push({ requirement: "captions", format, message: `${label} has a caption track that disagrees with the production control.` });
  }
  if (controls?.timeSource?.kind === "shots") {
    const seconds = controls.timeSource.seconds;
    if (seconds.length !== film.shots.length || film.shots.some((shot, index) => shot.dur !== seconds[index]) ||
        (film.scene && film.scene.durationFrames !== delivery.storyFrames)) {
      gaps.push({ requirement: "timing", format, message: `${label} does not match the authored shot durations.` });
    }
  }
  return gaps;
}

const MISSING: Partial<Record<DeliveryRequirement, { says: string; ask?: string }>> = {
  music: { says: "No music.", ask: "add music" },
  "sound-effects": { says: "No sound effects.", ask: "add sound effects" },
  "end-card": { says: "No end card. Every film ends with one, and it is switched off in the settings of this aideos." },
  ground: { says: "The background behind the pictures is not ready: choose a look for it.", ask: "choose a background look that shows texture" },
  voice: { says: "The voice does not fit what this film asks for.", ask: "make the voice fit what I chose for this film" },
  captions: { says: "The captions do not fit what this film asks for.", ask: "make the captions fit what I chose for this film" },
  format: { says: "This film was not planned in this shape. Switch between Wide and Tall at the top.", ask: "make this film ready in this shape too" },
  timing: { says: "The scene lengths no longer match the planned ones.", ask: "bring the scene lengths back to the planned ones" },
};

// One gap in the owner's words, and what to ask the agent for when the agent can mend it.
function plainGap({ requirement, unwanted }: DeliveryGap): { says: string; ask?: string } {
  if (unwanted) {
    const what = requirement === "music" ? "music" : "sound effects";
    return { says: `This film was planned without ${what}, but still has some.`, ask: `take the ${what} out` };
  }
  return MISSING[requirement]!;
}

/** A refused export as the Studio says it: what is missing in plain words, and the message for the chat when the agent can mend it. */
export function studioRefusal(gaps: DeliveryGap[]): { message: string; ask?: string } {
  const plain = gaps.map(plainGap);
  const asks = [...new Set(plain.flatMap(({ ask }) => (ask ? [ask] : [])))];
  return {
    message: [...new Set(plain.map(({ says }) => says))].join(" "),
    ...(asks.length ? { ask: `Get this film ready to export: ${asks.join(", ")}.` } : {}),
  };
}

/** One Studio Check-lens fix item derived from the delivery gate gaps. */
export interface DeliveryFixItem {
  id: string;
  text: string;
  blocks: true;
  go?: { target: "cut"; label: string };
  /** What to ask the agent for, when it can mend this. */
  ask?: string;
}

/** Formats delivery gate gaps for the Studio Check lens: missing music/sfx grouped, missing end card plain, and every other gap (voice, captions, format, timing) shown as its own blocking item with its own message. */
export function deliveryFixItems(film: Film, format: DeliveryFormat, config: DeliveryConfig = DELIVERY_CONFIG): DeliveryFixItem[] {
  let gaps: DeliveryGap[];
  try {
    gaps = deliveryGaps(film, format, config);
  } catch {
    // A film the timeline cannot measure has no delivery answer here; the validation item says why.
    return [];
  }
  const items: DeliveryFixItem[] = [];
  const missingMusic = gaps.find((g) => g.requirement === "music" && film.production?.music !== "off");
  const missingSfx = gaps.find((g) => g.requirement === "sound-effects" && film.production?.sfx !== "off");
  const missingEndCard = gaps.find((g) => g.requirement === "end-card" && film.production?.cta !== "off");
  if (missingMusic || missingSfx) {
    const text = missingMusic && missingSfx ? "No music or sound effects." : missingMusic ? "No music." : "No sound effects.";
    const { ask } = studioRefusal([missingMusic, missingSfx].flatMap((gap) => (gap ? [gap] : [])));
    items.push({ id: "sound", text, blocks: true, go: { target: "cut", label: "Film" }, ask });
  }
  if (missingEndCard) {
    items.push({ id: "end-card", text: plainGap(missingEndCard).says, blocks: true });
  }
  const handled = new Set([missingMusic, missingSfx, missingEndCard].filter(Boolean));
  for (const gap of gaps) {
    if (handled.has(gap)) continue;
    // These messages name no command; the film's own ground is judged only at export (backend/deliveryGround.ts).
    items.push({ id: `delivery-${gap.requirement}-${gap.format}`, text: gap.message, blocks: true, ask: studioRefusal([gap]).ask });
  }
  return items;
}

// Throws a DeliveryRefusedError when any of the given film cuts is missing music, sound effects or the end card (the browser-safe half; deliveries call assertVideoDeliverable in backend/deliveryGround.ts).
export function assertDeliverable(cuts: Array<{ film: Film; format: DeliveryFormat }>): void {
  const gaps = cuts.flatMap(({ film, format }) => deliveryGaps(film, format));
  if (gaps.length > 0) throw new DeliveryRefusedError(cuts[0].film.id, gaps, cuts.some(({ film }) => Boolean(film.production)));
}
