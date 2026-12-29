/**
 * File Description: Refuses tracked personal film packages, generated film sources, literal long dashes, and code-generated audible audio in non-test product sources.
 * Inputs and outputs: Git index -> policy violations and an exit status.
 * Used by: the static CI job and scripts/check_tracked_sources.test.ts.
 */

import path from "node:path";
import { REPO_ROOT } from "../backend/paths";
import { execFileSyncBounded, spawnSyncBounded } from "../backend/proc";

const packageFiles = [
  "videos/",
  "src/dl/films/",
  "src/dl/activeFilm.ts",
  "src/dl/scene/assets/svgSources.generated.ts",
  ":(exclude)videos/.gitkeep",
  ":(exclude)videos/README.md",
];

/** Pathspecs covering non-test product code where synthesized audio is forbidden. */
const PRODUCT_AUDIO_PATHS = [
  "backend/",
  "src/",
  "editor/src/",
  ":(exclude)*.test.ts",
  ":(exclude)*.test.tsx",
  ":(exclude)*.journey.ts",
  ":(exclude)backend/journeys/",
  ":(exclude)backend/testSupport/",
  // One-time DeepFilterNet Python installer self-test in os.tmpdir(); never played or written to a film or Studio.
  ":(exclude)backend/audio/voiceBooth/setupEnhancer.ts",
];

/** Audio-pipeline files where direct sinusoidal PCM generation (Math.sin with 2 * Math.PI * freq * t) must never return. */
const AUDIO_MIXER_PATHS = [
  "backend/cinema/craft/audioSynth.ts",
  "backend/cinema/soundDesign.ts",
  "backend/cinema/runner.ts",
  "backend/tts.ts",
  "backend/audio.ts",
  "backend/masterAudio.ts",
  "backend/defaultSoundtrack.ts",
];

/** Returns every staged path reserved for local packages or generated output. */
function trackedPackageFiles(root: string): string[] {
  return execFileSyncBounded("git", ["ls-files", "--cached", "-z", "--", ...packageFiles], {
    cwd: root,
    encoding: "utf8",
  }).split("\0").filter(Boolean);
}

/** Runs `git grep --cached -Ilz` and returns matching tracked paths cleanly. */
function gitGrepFiles(root: string, grepArgs: readonly string[], paths: readonly string[]): string[] {
  const result = spawnSyncBounded("git", ["grep", "--cached", "-Ilz", ...grepArgs, "--", ...paths], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  if (result.status === 1) return [];
  if (result.status !== 0) throw new Error(result.stderr.trim() || "git grep could not check the index");
  return result.stdout.split("\0").filter(Boolean);
}

/** Lists tracked text with a raw en dash or em dash without printing the text itself. */
function trackedLongDashFiles(root: string): string[] {
  return gitGrepFiles(root, ["-e", "\u2013", "-e", "\u2014"], ["."]);
}

/** Refuses code-generated audible audio in non-test product code (oscillators, lavfi tone/noise synths, afplay, test voice imports, or PCM tone loops). */
function trackedSynthesizedAudioFiles(root: string): string[] {
  const general = gitGrepFiles(
    root,
    [
      "-E",
      "-e", "createOscillator\\(",
      "-e", "\\bafplay\\b",
      "-e", "sine=frequency|aevalsrc|anoisesrc",
      "-e", "synthesizeCadenceNarration|synthesizeScore|cadenceVoice",
    ],
    PRODUCT_AUDIO_PATHS,
  );
  const mixerSin = gitGrepFiles(
    root,
    ["-E", "-e", "Math\\.sin\\(.*2[[:space:]]*\\*[[:space:]]*Math\\.PI"],
    AUDIO_MIXER_PATHS,
  );
  return [...new Set([...general, ...mixerSin])].sort();
}

/** Inspects the index without opening local package files or following working-tree symlinks. */
export function checkTrackedSources(root: string): string[] {
  return [
    ...trackedPackageFiles(root).map((file) => `${JSON.stringify(file)}: personal and generated film files must stay untracked`),
    ...trackedLongDashFiles(root).map((file) => `${JSON.stringify(file)}: use a hyphen or a Unicode escape for a long dash`),
    ...trackedSynthesizedAudioFiles(root).map((file) => `${JSON.stringify(file)}: non-test code must not synthesize audible sound for films or Studio`),
  ];
}

/** Reports repository policy violations and sets the static check's exit code. */
function main(): void {
  const violations = checkTrackedSources(REPO_ROOT);
  if (violations.length > 0) {
    console.error(`[tracked-sources] ${violations.join("\n[tracked-sources] ")}`);
    process.exitCode = 1;
    return;
  }
  console.log("[tracked-sources] The Git index contains no personal film files, generated film sources, raw long dashes or synthesized product audio.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) main();
