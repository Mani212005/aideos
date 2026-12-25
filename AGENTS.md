<!--
File Description: What a strong developer would get wrong when changing the aideos code. Nothing about making films belongs here.
-->

# Changing aideos

**Making a film, not changing the code?** Stop reading. Start with `aideos film --script-file <file>` or `aideos direct "<wish>"`. The run tells you every next step. Export only when the owner says so.

Checks and types enforce most rules, and their messages explain them. This file holds only what they cannot tell you.

## Before you write
- One door for each kind of file. Read and write a film only through `backend/pipeline/filmStore.ts`, and find its folder with `backend/videoPackageLoader.ts`. Never build a path under `videos/` yourself.
- `videos/` holds the owner's private films. Never commit them, copy them into tests or let a test touch them. Tests use `test_fixtures/`.
- Extend the one that exists: `backend/scriptIntake.ts` parses screenplays, `runProduction` in `backend/pipeline/run.ts` makes films, `backend/exportGate/` decides whether a film is finished, `src/dl/captionPlacement.ts` places captions, `src/dl/fullScreenHeroLayout.ts` owns the safe areas.
- A command, a Studio route and an MCP tool only translate. The rule lives in one function that all of them call.
- Check the shape of data where it comes in, then trust it.
- Put states and steps in a table, not in flags. Pass outside effects in as arguments.
- "Not checked" is never a pass. Say what was missing.
- A new export path goes through the export gate.

## Copy these
| Work | File |
|---|---|
| States and steps | `backend/pipeline/runMachine.ts` |
| A Studio route | `backend/preview/cinemaRoutes.ts` |
| Safe file writes | `backend/clips/clips.ts` |
| A quality rule | `backend/exportGate/gate.ts` with `rules.ts` |
| Editor state | `editor/src/state/filmSyncMachine.ts` |
| Calling another program | `backend/proc.ts` |
| A renderer feature | `native/aideos-render/src/eval/mod.rs` |

Do not copy `editor/vite.config.ts` or `backend/cli.ts`. They are too long, and they write films past the store.

## Traps
- Code in `src/dl/`, `backend/scriptIntake.ts`, `backend/editContext/`, `backend/editPlanner/interpreter.ts` and `backend/timeline/voiceover_engine.ts` also runs in the browser. Import no Node modules there.
- The editor build compiles backend code with stricter rules. It refuses enums, namespaces, constructor parameter properties and dynamic imports without a file extension. The root type check does not notice.
- `backend/` files that the dev server loads run as ES modules. A bare `require.main === module` breaks them.
- `src/dl/films/`, `src/dl/activeFilm.ts` and `svgSources.generated.ts` are generated. Run `bun run ensure:generated` instead of editing them.
- `src/dl/camera.ts` rounds the running total of the timeline, not each shot. Rounding each shot lets picture and voice drift apart.
- Join narration as samples (`backend/pcm.ts`), never as encoded files.
- After you edit an engine file listed in `src/dl/scene/rigs/registry.ts`, run `bunx tsx scripts/freeze_stage_resources.ts`.
- In the editor, change a film only with `commit(nextFilm, label)`. One gesture is one undo step. Use colour tokens, never hex values.
- Saved films must keep rendering the same. Change what new films get, and keep the reader for old ones.

## Tests
- Add a test only when the owner asks for it, when the owner states a new rule, or when you fix a bug someone hit. For a bug, first reproduce it the way that person met it.
- Never loosen, re-point or delete a check to make a run pass. If you think a test is wrong, say so in the pull request under "Test changes".
- A flaky test has a cause. Find it. A retry or a longer wait is not a fix.
- `bun run lint` runs the static checks of CI. Run it before you push.

## Writing
- Use plain words. Never use long dashes. In code that must handle one, write `\u2014` or `\u2013`.
- Start each code file with the three-line header its neighbours have.
- Add a line here only if a strong developer would get it wrong without it and no check can say it. Never add a rule about how films should look or sound, or an order to read another file.
