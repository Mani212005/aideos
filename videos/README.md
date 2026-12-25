<!--
File Description: Explains the videos/ directory, where your own video packages live. Everything in it except this file is gitignored.
-->

# videos/

This folder holds **your** videos. Nothing in it is committed: whoever forks the repo makes their own.

Each video is a self-contained package, `videos/<slug>/`:

- `film.json`: the authoritative manifest (see `backend/videoPackageLoader.ts`)
- `script.md`, `voiceover.wav`, `voiceover_words.json`, `captions.vtt`
- `approval.json`: the owner's approval of the film's channel, style recipe and music (`aideos approval`); authoring refuses to start without it
- `voiceover_lines/`: per-line recordings keyed by content fingerprint so only changed lines are re-recorded
- `narration_log.json`: visible narration change list tracking added, edited, or removed lines across edits
- `footage/<shotId>.mp4`: generated B-roll
- `visuals/*.svg` and `design/`: scene artwork and the design spec
- `reel/`: `reel/REEL_BRIEF.md`, `reel/cut.json`, derived `reel/film.json`, `reel/voiceover.wav`, `reel/voiceover_words.json`, and `reel/status.json` for condensed reel cuts

Keep your videos somewhere else entirely by setting `AIDEOS_VIDEOS_DIR` (absolute, or relative to the
repo root), for example `AIDEOS_VIDEOS_DIR=~/aideos-videos`. If you do, also point the `public/videos`
symlink at it so the studio's `/videos/...` URLs find your media.

A fresh clone has no packages here and falls back to `examples/hello-scene`, a tiny scene film that
opens in studio and editor out of the box. Generated, gitignored files derived from your packages (`src/dl/films/*.ts`,
`src/dl/activeFilm.ts`, `src/dl/scene/assets/svgSources.generated.ts`) are rebuilt by
`bun run ensure:generated`, which `bun install` and the test, lint, editor and render scripts run for you.

## Per-video package layout (moved from AGENTS.md)

### Package layout, generated files and fixtures

- Personal videos are never committed. Every video is a self-contained package under `videos/<slug>/` (the whole tree is gitignored, `AIDEOS_VIDEOS_DIR` moves it anywhere, a relative value resolves against the repo root): `film.json` (authoritative manifest; see `backend/videoPackageLoader.ts`), `script.md`, `voiceover.wav` + `voiceover_words.json`, `footage/<shotId>.mp4` (GPU B-roll), `visuals/`, `design/`, and `renders/`. Whoever forks the repo makes their own. Only the tiny packages under `examples/` ship (`hello-scene`, `diagram-parts`): a read-only fallback for every slug that no personal package shadows, so Films, Look and `readFilm` open them even when `videos/` is empty. Never read or write a path under `videos/` directly: use `getVideosDir()`/`resolvePackageDir()`/`resolveRepoAssetPath()` from `backend/videoPackageLoader.ts` (or `filmStore.ts`'s `readFilm`/`writeFilm`).
- Tests never touch personal videos. `bun run test` preloads `backend/testSupport/fixtureVideosDir.ts`, which points `AIDEOS_VIDEOS_DIR` at a throwaway copy of `test_fixtures/packages/` per test process (a test run on its own imports the same module first). Small canvas films for model tests are `test_fixtures/films/*.json` via `backend/testSupport/fixtureFilms.ts`. Add fixtures there, never copy a real video in.
- Generated and gitignored: `src/dl/films/<slug>.ts` (a shadow of each package's `film.json`, made for Remotion's CLI, which bundled code, not a JSON path; no renderer reads them since Remotion's removal), `src/dl/activeFilm.ts` (which package `aideos render` renders) and `src/dl/scene/assets/svgSources.generated.ts` (every package's SVGs inlined). `backend/pipeline/generatedFiles.ts`'s `ensureGenerated` rebuilds all three from the packages on disk, rewriting only what changed; `bun install` (postinstall) and the pre-hooks of `test`, `lint`, `editor`, the editor's `dev`, `render`, `smoke:studio` run it (`bun run ensure:generated`), so a fresh clone works from the example alone and a drifted shadow heals itself. Never hand-edit the shadows; write films with `backend/pipeline/filmStore.ts`'s `readFilm`/`writeFilm`/`wireFootageIntoFilm`, which the studio server (`editor/vite.config.ts`) also calls. `tsconfig.json` excludes `src/dl/films` so one owner's invalid film cannot fail lint for everyone.
- `public/videos` is a tracked symlink to `../videos` (point it at `AIDEOS_VIDEOS_DIR` if you set one). Vite's own `publicDir` static serving won't follow it (its `sirv`-based middleware does a realpath containment check), so `editor/vite.config.ts` serves `/videos/*` with an explicit range-aware middleware (personal dir first, then `examples/`). `staticFile('videos/<slug>/...')` resolves through that same URL path for both the editor's Remotion `<Player>` preview and any consumer that fetches it directly. The editor build (`npm run build` in `editor/`) leaves `public/videos` out of `editor/dist`, because Vite's own public copy would follow the symlink and copy every package; the dev and preview servers serve them from disk instead.
- Also gitignored: `public/film.json`, `public/captions*.vtt`, `public/media/`, `public/*.png` (except the favicon), `src/voiceover.wav`, `.lavish/` and all `*.mp3 *.wav *.mp4 *.mov *.m4a`. Git history from before this change still holds old videos; it was deliberately not rewritten.
