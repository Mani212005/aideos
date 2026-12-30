<!-- File Description: For people who change aideos: the layout of the code, the tests and CI, the native renderer and its document format, and running two copies side by side. -->

# Developing

[AGENTS.md](../AGENTS.md) holds the rules that tools cannot check, and it applies to people too. This page explains how things fit together.

## Layout

| Folder | What it is |
| --- | --- |
| `backend/` | the production pipeline, the commands (`cli.ts`), the checks, the MCP server |
| `backend/pipeline/run.ts` | `runProduction`, the one way from a script to finished videos |
| `backend/cinema/` | the shot-based Cinema films |
| `backend/renderIr/` | turns a film into the document the renderer reads |
| `src/dl/` | the film format (`schema.ts`), layout, captions, the scene compiler. Also runs in the browser |
| `native/` | the Rust renderer, encoder and document loader |
| `editor/` | the Studio, a React app served by Vite with the API as middleware, and the [front page](../editor/front/README.md) in `editor/front/` |
| `examples/` | small films that open on a fresh clone |
| `backend/testSupport/fixtures/` | everything tests need. Tests never read `videos/` |

A film flows one way: script, narration with word times, look plan, design, `film.json`, render document, frames, video. Narration sets the time; nothing later moves it.

## Checks

```bash
bun run ci static      # the static checks
bun run lint           # the same
bun run test           # unit and feature tests; not plain `bun test`, which skips the test setup
bun run test:journeys  # whole user journeys; needs the release build of native/
bun run smoke:studio   # the Studio in a real browser
```

`npm ci` and `npm run ci -- <job>` do the same without Bun. `package-lock.json` is the only lockfile for both.

`scripts/ci.ts` is the one list of what CI runs. A pull request needs the one check `all-green`. The slow jobs run in several parts at once; `scripts/ciJourneyShards.ts` divides them and needs no edit for a new test. The nightly run renders a whole film within limits on time, memory and disk.

A journey is a file in `backend/journeys/*.journey.ts`. It uses a real entry point the way a person does and checks what that person would see. Read `backend/journeys/harness.ts` first. A test file may run beside others only when it is listed in `scripts/testLanes.ts`, and only if it writes nothing in the checkout.

Films that a test needs are copied into a throwaway folder by `backend/testSupport/fixtureVideosDir.ts`, which also puts a fake voice service in place. No test reaches a real one.

## The renderer

`aideos-render` draws frame N of a document with Skia on the CPU. No clock, randomness, system font or network is involved, so the same frame always gives the same bytes. It also draws the Studio preview, so preview and export are the same picture. `aideos-encode` mixes the sound and writes the video through FFmpeg.

```bash
cargo build --locked --release --manifest-path native/Cargo.toml -p aideos-render -p aideos-encode
cargo test --locked --manifest-path native/Cargo.toml
native/target/release/aideos-render check film.ir.json --package videos/my-film     # load everything, draw nothing
native/target/release/aideos-render film.ir.json --frame 90 --format long --out frame.png
```

The first build downloads a prebuilt Skia. On Linux install `libfontconfig1-dev` first. Changing the features of `skia-safe` may leave no prebuilt binary for a platform. The optional features `gpu` and `wgpu-stage` draw on a graphics card and are held to the CPU picture within a small tolerance.

**The document** is `aideos.render/N`. `backend/renderIr/schema.ts` defines every version and `backend/renderIr/emit.ts` writes it. It is closed: an unknown field is an error, there are no defaults, and a newer version than the loader knows is refused. Each version adds to the one before, and the emitter writes the lowest version a film needs, so films that do not use a new feature stay byte for byte the same. To add a feature: add a version to the schema, run `bun run render-ir:schema`, read it in `native/aideos-render-ir`, draw it in `native/aideos-render/src/eval/` and `raster/`, and add a valid and an invalid fixture.

**Golden frames** are committed pictures that the renderer must match: `native/aideos-render/fixtures/golden/` and `backend/journeys/goldens/`. They are made and checked on Linux only, because macOS draws letters differently. After a change of the picture that someone looked at and wanted, remake them on Linux:

```bash
AIDEOS_NATIVE_GOLDEN_UPDATE=1 bun run test:journeys
bun run goldens:native:ir && AIDEOS_NATIVE_GOLDEN_UPDATE=1 cargo test --locked --manifest-path native/Cargo.toml -p aideos-render --test golden
```

## The Studio

`bun run editor` serves it on port 3001. `editor/src/state/useFilmProject.ts` owns the open film, the undo history and saving. Timeline changes go through `backend/timeline/`, pure functions that know nothing of React. Colours and spacing are tokens in `editor/src/styles/tokens.css`; restart Vite after you add one. The API answers writes only to a page opened on the same machine ([Hosting](HOSTING.md#studio-api-access)).

## Two copies on one machine

If you depend on aideos for your own films, keep a stable copy beside the one you change:

```bash
bun run release:setup -- --path "$HOME/aideos-stable"           # shows the plan
bun run release:setup -- --path "$HOME/aideos-stable" --apply
```

`aideos` then opens the stable copy on port 3001 (set `PORT` if you run `aideos-dev` beside it). Each has its own videos. `aideos which` says which one you are in, and `aideos-stable copy-film <slug>` copies a film over.

`bun run release -- <version> --acceptance <film package>` promotes `main` to stable. It runs CI, makes that film in both formats, reviews it and then waits until a person has watched both videos and typed the approval. `--dry-run` does everything but publish. To go back, stop stable and run `git switch --detach <older tag>` and `npm ci` in it.

## Many machines

`bun run farm -- worker` turns a machine into a render worker, `bun run farm -- submit <slug>` queues a film and `bun run farm -- status` shows the queue. It is a small SQLite queue under `~/.aideos/farm` (`AIDEOS_FARM_DIR`).
