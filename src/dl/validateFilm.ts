/**
 * File Description: Comprehensive film validator that verifies schema version and
 * visual direction rules.
 * 100% pure TypeScript data validator with zero Node runtime imports.
 * Inputs and outputs: Film manifest object -> validation diagnostics against film invariants.
 * Used by: editor/src/state/useFilmProject.ts, scripts/validate_film.ts, backend/video_package.test.ts.
 */
import { parseFilm, type Film } from "./schema";

// Validates film schema version and visual direction invariants.
export function validateFilmAudioAndAssets(filmInput: unknown): Film {
  const film = parseFilm(filmInput);

  // 0. Schema version validation
  if (film.schemaVersion && !film.schemaVersion.startsWith("1.")) {
    throw new Error(`Unsupported film schemaVersion "${film.schemaVersion}". Expected semver major version 1.x.x`);
  }

  for (let sIdx = 0; sIdx < film.shots.length; sIdx++) {
    const shot = film.shots[sIdx];

    // Visual Direction Reasoned Rationale (Rule M4)
    if (shot.visualDirection) {
      if (shot.visualDirection.startsWith('Visual representation of narration segment: "')) {
        throw new Error(
          `TEMPLATE_VISUAL_DIRECTION: Shot ${sIdx} ("${shot.id}") visualDirection is a generic template string (Rule M4)`,
        );
      }
    }
  }

  return film;
}
