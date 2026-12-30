/**
 * File Description: Catalog of voices available for script narration (owner cloned voice, local Kokoro neural, Deepgram Aura, and macOS system voices).
 * Inputs and outputs: Voice id -> display label and grouped picker options.
 * Used by: editor/src/components/paper/usePaperScripts.ts and editor/src/components/paper/PaperSettingsPopover.tsx.
 */

interface VoiceOption {
  id: string;
  name: string;
  provider: string;
}

const VOICES: readonly VoiceOption[] = [
  { id: "vcd-my-voice", name: "My voice", provider: "My Cloned Voice" },
  { id: "vcd-my-voice-hi", name: "My voice (Hindi / Hinglish)", provider: "My Cloned Voice" },

  { id: "kokoro-am_adam", name: "Kokoro: Adam (Crisp Explainer - Male)", provider: "Kokoro Neural" },
  { id: "kokoro-af_heart", name: "Kokoro: Heart (Default Narrative - Female)", provider: "Kokoro Neural" },
  { id: "kokoro-af_bella", name: "Kokoro: Bella (Warm Narrative - Female)", provider: "Kokoro Neural" },
  { id: "kokoro-af_sarah", name: "Kokoro: Sarah (Clear Professional - Female)", provider: "Kokoro Neural" },
  { id: "kokoro-am_michael", name: "Kokoro: Michael (Deep Narrative - Male)", provider: "Kokoro Neural" },
  { id: "kokoro-af_nicole", name: "Kokoro: Nicole (Dynamic Tech - Female)", provider: "Kokoro Neural" },
  { id: "kokoro-am_echo", name: "Kokoro: Echo (Cinematic - Male)", provider: "Kokoro Neural" },

  { id: "aura-helios-en", name: "Deepgram: Helios (Tech Lead - Male)", provider: "Deepgram Aura" },
  { id: "aura-asteria-en", name: "Deepgram: Asteria (Clear Narrative - Female)", provider: "Deepgram Aura" },
  { id: "aura-luna-en", name: "Deepgram: Luna (Warm Explainer - Female)", provider: "Deepgram Aura" },
  { id: "aura-orion-en", name: "Deepgram: Orion (Deep Narrative - Male)", provider: "Deepgram Aura" },
  { id: "aura-arcas-en", name: "Deepgram: Arcas (Calm Technical - Male)", provider: "Deepgram Aura" },
  { id: "aura-angus-en", name: "Deepgram: Angus (Dynamic Fast - Male)", provider: "Deepgram Aura" },
  { id: "aura-athena-en", name: "Deepgram: Athena (Polished Corporate - Female)", provider: "Deepgram Aura" },

  { id: "macos-daniel", name: "macOS: Daniel (UK English Male)", provider: "macOS System" },
  { id: "macos-samantha", name: "macOS: Samantha (US English Female)", provider: "macOS System" },
  { id: "macos-alex", name: "macOS: Alex (US Classic Male)", provider: "macOS System" },
  { id: "macos-eddy", name: "macOS: Eddy (UK English Male)", provider: "macOS System" },
  { id: "macos-flo", name: "macOS: Flo (UK English Female)", provider: "macOS System" },
];

const VOICE_GROUP_HEADERS = [
  { label: "My own voice", provider: "My Cloned Voice" },
  { label: "Kokoro Local Neural (ONNX)", provider: "Kokoro Neural" },
  { label: "Deepgram Aura Neural", provider: "Deepgram Aura" },
  { label: "macOS System High-Definition", provider: "macOS System" },
] as const;

export const VOICE_GROUPS = VOICE_GROUP_HEADERS.map(({ label, provider }) => ({
  label,
  provider,
  voices: VOICES.filter((voice) => voice.provider === provider),
}));

export function voiceLabelOf(voiceId: string): string {
  return VOICES.find((v) => v.id === voiceId)?.name ?? voiceId;
}

export function isKnownVoice(voiceId: string): boolean {
  return VOICES.some((v) => v.id === voiceId);
}
