/**
 * File Description: The Studio's narration voice: the default voice, the recording key shared by cache lookups, status checks and synthesis, the film's narration rate, and the voice an existing project chose before.
 * Inputs and outputs: voice ids, film ids and package folders -> voice keys, rates and the detected voice id or null.
 * Used by: backend/server/routes/scripts.ts, backend/server/routes/voiceover.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { lexiconVoiceKey } from "../audio";
import { DEFAULT_PRONUNCIATION_LEXICON } from "../narrationPronunciation";
import { readFilm } from "../pipeline/filmStore";
import { VCD_DEFAULT_VOICE_KEY, VCD_HINDI_VOICE_KEY } from "../vcdClient";
import { pacedVoiceKey, studioSpeakersKey, unpacedVoiceKey, voiceLinesDir } from "../voiceLines";
import { NARRATION_RATE } from "../../src/dl/pacingProfile";
import type { Film } from "../../src/dl/schema";
import { warnOnReadFailure } from "./studioFilms";

// The voice the studio narrates with when a request does not name one (owner's cloned voice).
export const DEFAULT_VOICE_KEY = VCD_DEFAULT_VOICE_KEY;

// Builds the same recording key for Studio cache lookups, status checks and fresh synthesis.
export function studioLineCacheKey(speakers: string[], isClonedVoice: boolean, rate: number): string {
  const voiceKey = isClonedVoice ? speakers[0] : studioSpeakersKey(speakers);
  return pacedVoiceKey(lexiconVoiceKey(voiceKey, DEFAULT_PRONUNCIATION_LEXICON), rate);
}

// How fast the narration of a film plays: its own rate, or the house rate for a film from before it had one.
export function filmNarrationRate(filmId: string): number {
  return readFilm(filmId)?.production?.narrationRate ?? NARRATION_RATE;
}

// Maps a stored narration backend or voiceLines voiceKey back to a Studio voice selector id.
function mapStoredVoiceToStudioId(raw: string): string | null {
  const key = unpacedVoiceKey(raw.trim());
  if (!key) return null;
  if (key === VCD_DEFAULT_VOICE_KEY || key === VCD_HINDI_VOICE_KEY) return key;
  if (key.startsWith('vcd:')) return key.endsWith(':hi') ? VCD_HINDI_VOICE_KEY : VCD_DEFAULT_VOICE_KEY;
  const head = key.split('|')[0];
  if (head.startsWith('kokoro-') || head.startsWith('aura-') || head.startsWith('macos-')) return head;
  if (head.startsWith('kokoro:')) return `kokoro-${head.slice('kokoro:'.length)}`;
  if (head.startsWith('say:')) return `macos-${head.slice('say:'.length).toLowerCase()}`;
  return null;
}

// Detects the voice an existing project previously chose, or null for a new project without prior narration.
export function detectProjectVoice(pkgDir: string, film: Film | null): string | null {
  if (film?.voiceover?.voice && film.voiceover.voice.trim()) {
    return film.voiceover.voice.trim();
  }
  const narrationPath = path.join(pkgDir, 'narration.json');
  if (fs.existsSync(narrationPath)) {
    try {
      const narration = JSON.parse(fs.readFileSync(narrationPath, 'utf8')) as { ttsBackend?: string; voice?: string | null };
      if (typeof narration.ttsBackend === 'string') {
        const mapped = mapStoredVoiceToStudioId(narration.ttsBackend);
        if (mapped) return mapped;
      }
    } catch (error) {
      warnOnReadFailure(narrationPath, error);
    }
  }
  const linesDir = voiceLinesDir(pkgDir);
  if (fs.existsSync(linesDir)) {
    try {
      const files = fs
        .readdirSync(linesDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => ({ file: path.join(linesDir, f), mtime: fs.statSync(path.join(linesDir, f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      for (const entry of files) {
        try {
          const meta = JSON.parse(fs.readFileSync(entry.file, 'utf8')) as { voiceKey?: string };
          if (typeof meta.voiceKey === 'string') {
            const mapped = mapStoredVoiceToStudioId(meta.voiceKey);
            if (mapped) return mapped;
          }
        } catch (error) {
          warnOnReadFailure(entry.file, error);
        }
      }
    } catch (error) {
      warnOnReadFailure(linesDir, error);
    }
  }
  return brandVoiceKey(film);
}

export function brandVoiceKey(film: Film | null): string | null {
  const voice = film?.production?.brand?.voice;
  if (voice?.provider === "kokoro" && film?.production?.narrator !== "other") return null;
  return voice ? mapStoredVoiceToStudioId(`${voice.provider}:${voice.id}`) : null;
}
