/**
 * File Description: Who speaks a script, as the bar of the Script page asks it: the owner records it, or a voice makes it. The choice belongs to one script of one film, is remembered in the browser, and starts from what the owner answered when they started the film.
 * Inputs and outputs: a remembered choice and the film's narrator -> the choice to show; a choice -> the key it is remembered under.
 * Used by: editor/src/components/paper/PaperPage.tsx.
 */

/** "voice" is a made voice: the owner's cloned one, or the computer voice they picked. */
export type VoiceChoice = "record" | "voice";

/** Where the choice of one script is remembered. */
export function voiceChoiceKey(filmId: string, shape: "long" | "reel"): string {
  return `aideos_voice_choice:${filmId}:${shape}`;
}

/** The remembered choice; without one, what the start form's answer means. A film that was never asked records, as before. */
export function voiceChoiceOf(remembered: string | null, narrator: "owner" | "cloned" | "other" | undefined): VoiceChoice {
  if (remembered === "record" || remembered === "voice") return remembered;
  return narrator === "cloned" || narrator === "other" ? "voice" : "record";
}

/** How the bar names the voice side, and the voice it names beside it when that is not the owner's clone. */
export function madeVoiceName(voiceId: string, label: string): { side: string; speaks: string | null } {
  return voiceId.startsWith("vcd-")
    ? { side: "My cloned voice", speaks: null }
    : { side: "Computer voice", speaks: label.split(" (")[0] };
}
