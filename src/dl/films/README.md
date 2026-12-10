<!--
File Description: Explains src/dl/films/, a folder of generated film modules that is gitignored apart from this note.
-->

# src/dl/films/

Generated. Each `<slug>.ts` is a shadow of `videos/<slug>/film.json` (or `examples/<slug>/film.json`),
and `<slug>.reel.ts` is a shadow of `videos/<slug>/reel/film.json`,
made for Remotion's CLI, which bundled code, not a JSON path (no renderer reads them since Remotion's
removal; `src/dl/activeFilm.ts` still names the active film through them). Do not edit them and do not commit
them: `bun run ensure:generated` (`scripts/ensure_generated.ts`) rewrites any that are missing or
stale, and `backend/pipeline/filmStore.ts`'s `writeFilm` keeps them in step on every save.
