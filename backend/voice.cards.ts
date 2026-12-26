/**
 * File Description: Tool cards of who can speak in a film: the owner's own recording, the synthesizers of backend/tts.ts, and
 * the pace and pauses of speech.
 * Inputs and outputs: none (data) -> tool cards.
 * Used by: backend/toolbox/catalog.ts.
 */

import type { ToolCard } from "../src/toolbox/card";
import type { TtsBackendName } from "./tts";

const OTHER_VOICE = "The design check refuses any voice but the owner's unless the owner allows it (AIDEOS_ALLOW_OTHER_VOICE=1).";

/** One card per synthesizer. `tone` is a test signal, never a voice. */
export const VOICE_CARDS = {
  vcd: {
    id: "voice/cloned", name: "The owner's cloned voice",
    does: "Speaks the script in the owner's voice, made by computer.",
    goodFor: "regular films when there is no time to record", notFor: "whispers, laughter, big feelings",
    use: '--tts vcd, or ttsBackend "vcd"', reach: "film", limits: "Needs the local voice service running. English and Hindi.",
  },
  kokoro: {
    id: "voice/kokoro", name: "Neutral local voices",
    does: "Clear studio-like voices that are nobody in particular.",
    goodFor: "a second character, a neutral narrator, drafts", notFor: "the owner's personal channel",
    use: "--tts kokoro --voice <id>", reach: "by-hand", limits: OTHER_VOICE,
  },
  google: {
    id: "voice/google", name: "Google voices",
    does: "Warm commercial narrator voices from Google's service.",
    goodFor: "a distinct narrator for one channel", notFor: "offline work",
    use: "--tts google --voice <id>", reach: "by-hand", limits: `Needs a Google key. ${OTHER_VOICE}`,
  },
  say: {
    id: "voice/robot", name: "Computer voice",
    does: "The Mac's plain robotic voice.",
    goodFor: "a machine speaking as a character, quick drafts", notFor: "a narrator",
    use: "--tts say --voice <name>", reach: "by-hand", limits: `Mac only. ${OTHER_VOICE}`,
  },
} satisfies Record<Exclude<TtsBackendName, "tone">, ToolCard>;

export const SPEECH_CARDS: readonly ToolCard[] = [
  {
    id: "voice/own-recording", name: "The owner's own recording",
    does: "The owner reads the script in the Studio's Voice Booth, which cleans the sound.",
    goodFor: "stories, humour, trust, anything that needs real feeling", notFor: "runs with nobody at the desk",
    use: "ask the owner to record in the Studio's Voice Booth and press Use for this film",
    reach: "by-hand", limits: "Needs the owner and a microphone. The film is not re-timed to the recording yet, and aideos film stops rather than replace it, so finish the film in the Studio.",
  },
  {
    id: "voice/none", name: "No voice",
    does: "Picture, music and sound tell it alone.",
    goodFor: "moods, music films, loops", notFor: "explanations",
    use: 'voice "off" with timeSource { "kind": "shots", "seconds": [...] } in the production controls, captions "off" in look.json, and no narration in the script', reach: "film", direction: "canvas",
  },
  {
    id: "voice/pace", name: "Speaking pace",
    does: "Slower or faster speech.",
    goodFor: "slow for dread and wonder, fast for lists and jokes", notFor: "fixing a script that is too long",
    use: "speed on aideos_produce_film, or --speed (0.5 to 2)", reach: "by-hand", limits: "Changes the neutral local voices only. The owner's cloned voice always plays 1.2 times faster than it was spoken.",
  },
  {
    id: "voice/said-differently", name: "Say it differently",
    does: "Writes a word one way and speaks it another.",
    goodFor: "names, brands, acronyms", notFor: "ordinary words",
    use: "{written|spoken} in the narration", reach: "film",
  },
  {
    id: "silence/long-pause", name: "Long pause",
    does: "Lets a gap in the speech stay empty.",
    goodFor: "fear, awe, a hard truth, a joke's timing", notFor: "a gap nobody planned",
    use: "an own recording cleaned with aideos voice-clean --keep-timing, and allowSilencePauses in the channel's profile", reach: "by-hand",
    limits: "The Voice Booth and the computer voices shorten long pauses. The channel setting only stops the warnings.",
  },
  {
    id: "silence/tight", name: "No dead air",
    does: "Sentences follow each other closely.",
    goodFor: "news, lessons, short videos", notFor: "horror, bedtime stories, grief",
    use: "automatic; for recordings use aideos_edit_film (remove_dead_air)", reach: "film",
  },
];
