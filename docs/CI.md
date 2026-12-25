<!--
File Description: How aideos is checked - the one command that owns every CI step, what each job and test layer covers, how to add a journey test, how golden frames are made, and which user journeys and risks each test protects.
-->

# CI and tests

**`bun run ci`** (`node scripts/run.mjs scripts/ci.ts`, which runs it on Bun) runs the static, unit and journey checks. GitHub Actions and a contributor's laptop use the job
definitions in `scripts/ci.ts`; the local validation tool (`.no-mistakes.yaml`) selects only the
`static` job. Platform-dependent steps can be skipped locally with a reason.
Add a portable check to `scripts/ci.ts` and it becomes part of the matching job everywhere that job runs.
The dedicated lavapipe job installs its pinned Vulkan software driver on an Ubuntu runner.

```bash
bun run ci                      # runs static, unit and journeys locally
bun run ci static unit          # named jobs only
bun run ci --list               # every job and the exact command of every step
bun run ci journeys --bail      # stop at the first failing step instead of running them all
bun run ci journeys --shard 2/4 # one quarter of the journeys, exactly what CI shard 2 runs
bun run ci unit --shard 1/3     # one third of the unit job
```

A job runs all of its steps even after one fails, then prints a timing table (and writes it to the
GitHub job summary), so one run reports every problem.

Every step has a bun form (the default) and an npm form; `AIDEOS_TOOLCHAIN=npm npx tsx scripts/ci.ts <job>`
runs the npm form. See [Toolchain switch (bun or npm)](#toolchain-switch-bun-or-npm).

## Jobs

| Job | Steps | Runs |
| --- | --- | --- |
| `changes` | `scripts/ciChanges.mjs`: lists changed files grouped by area, decides whether `journeys` is needed on a pull request and why, and reports a shadow PR risk rating | every PR and push to main |
| `static` | file headers, every test file is wired, eslint (src, backend, scripts, `editor/src`, `editor/vite.config.ts`, `test_fixtures/stillTalking`), `tsc` root (`scripts/typecheck_tracked.ts`: the root tsconfig's own files and options, narrowed to git-tracked files, so untracked or gitignored scratch such as film packages under `videos/` never fails lint, CI or a release), oxlint editor, editor build (`tsc -b` plus vite), `ruff check`, `ruff format --check` | every PR and push to main |
| `unit` (2 shards) | the two shards split these between them (see [Shards](#shards)): warm the system Chrome (`scripts/warmChrome.ts`), `bun run test` (every `*.test.ts` under `backend/` and `scripts/`, found by glob), native Render IR and renderer tests (`cargo test --locked --manifest-path native/Cargo.toml`), `validate` on the example film, `design:check` on the fixture packages, `eval:look` (every committed look plan parses), `performance:check` | every PR and push to main |
| `lavapipe` | install the pinned Mesa driver, LLVM and Vulkan loader, compare wgpu stage frames to fresh full-resolution CPU renders, and compare the frame hashes from two test processes | every PR and push to main |
| `journeys` (4 shards) | each shard: install ffmpeg, tesseract and the browser libraries (the pictures journey needs tesseract for the OCR design rule), restore the Rust cache and build the release `aideos-render` (the render jobs of the Three-stage journeys, cel or dots-v1, one performer or several, draw natively), warm the system Chrome (`scripts/warmChrome.ts`), `bun run test:journeys` (real pipeline, character and Three-stage checks, and real renders, including browser journeys for AI edit apply, new-project script save, and screenplay input gating; any todo case fails the job) and `bun run smoke:studio` (real studio: scrub, split, undo and redo, autosave, reload); the four shards split these between them (see [Shards](#shards)) | every push to main, and every PR except one that only changes docs, skills or license |
| `nightly` | `scripts/nightly_budget.ts`: the whole Iona film, wide and reel, drawn by the native renderer, with budgets on wall time, peak memory, peak temp disk and output size | 03:17 UTC and on demand, never on a PR |
| `hosted studio` | `.github/workflows/hosting.yml`, outside `all-green`: builds the Studio and deploys it to Cloudflare; only a notice until its secrets exist ([DEPLOY_HOSTING.md](DEPLOY_HOSTING.md#from-github)) | a PR of this repository (preview) or push to main (live) that changes a file the Studio is built from |
| `all-green` | requires `changes`, `static`, `unit` and `lavapipe` to succeed. Every journey shard must succeed when `changes` classifies journeys as needed. Otherwise a skipped journeys job is accepted. | every PR and push, the one check to require |

Reviewers that need a login (agy, Gemini, the all-check loop) are not part of CI. Their gate is
the measured `aideos review` and the Gemini round described in [REVIEW.md](REVIEW.md), run by the
author before handoff.

Layers, from cheapest to dearest: static, unit and property tests (the maths on generated input),
feature tests with good and bad fixtures, headless journeys (below), regression (golden frames, plus
a journey case for each bug the captain or a user reported), and the captain's eye for art, which no test can replace.

`bun run test:live` opts into the Deepgram audio, live TTS narration and SVG frame-strip checks (provider credentials required for Deepgram); these are excluded from CI. `test:visual` still runs the SVG strip alone.

The seven character and Three-stage suites run unchanged under `backend/journeys/`:

| Previous unit file | Journey file |
| --- | --- |
| `backend/characters/journeys.test.ts` | `backend/journeys/characters.journey.ts` |
| `backend/characters/pixels.test.ts` | `backend/journeys/character_pixels.journey.ts` |
| `backend/characters/retarget.test.ts` | `backend/journeys/character_retarget.journey.ts` |
| `backend/characters/dotsPixels.test.ts` | `backend/journeys/character_dots_pixels.journey.ts` |
| `backend/performance/stage.test.ts` | `backend/journeys/stage_contracts.journey.ts` |
| `backend/review/stageTruth.test.ts` | `backend/journeys/stage_review_truth.journey.ts` |
| `backend/pipeline/characterResume.test.ts` | `backend/journeys/character_resume.journey.ts` |

Both `test:journeys` and `scripts/ci.ts` select every `backend/journeys/**/*.journey.ts`, and the workflow journeys job invokes that same CI job on every main push and every PR that is not skipped by the `changes` job (see [Changed files and skipped jobs](#changed-files-and-skipped-jobs)), as six parallel shards that together select the same files. Their assertions, thresholds and timeouts are preserved.

### Files that run side by side

`scripts/bunTest.ts` starts one bun process per test file. A file that is not listed in `scripts/testLanes.ts` has the
checkout to itself: many tests rewrite `src/dl/films/`, `src/dl/activeFilm.ts`, `state/` or the studio's vite cache. The
listed files then run together, one per core and at most four at once.

A file may be listed only when it writes nothing in the checkout or in a shared folder of the home directory, and uses no
fixed port or shared process. The first list comes from run 51738278038, which looked for changed files in the checkout after
every single test file, and runs 51749999018 and 51776409814, which watched the home and temp folders while each listed file ran. Listed files finish
about 3 times sooner together on a 4-core runner. The npm path still runs every file alone.

### Shards

The `unit` job is a matrix of two legs and the `journeys` job of four. Each leg runs `bun run ci <job> --shard <i>/<n>`;
`<n>` is `strategy.job-total`, so the shard count is the matrix and nowhere else. `scripts/ciJourneyShards.ts` plans the
split and is the single place to read it:

* **What is split**: every test file of the job found on disk, plus each of its other steps (the studio smoke, the cargo
  tests, the fixture checks) as one more item. Each item runs in exactly one shard. A file is never split.
* **How**: longest first, greedy. Each item goes to the shard that is then the shortest (ties to the lowest shard). Files that
  run alone add up; files that run side by side count as 1.3 times their longest file or a third of their sum, whichever is more.
  There is no clock, random or network input, so every leg computes the same plan.
* **Weights**: seconds per file and step from one run. A file with no entry still runs at a default weight, so a new test is
  never skipped; the tables only improve balance. When a cost changes a lot, update its entry from a CI log.
* **Guarantees** (`scripts/ciJourneyShards.test.ts`): over the real file lists every file and step runs in one shard and no
  other, for 1 to 8 shards; the shards plan within 10% of each other; a bad `--shard` value fails loudly; an empty shard is
  skipped and never falls back to a bare test runner that would run everything; each matrix is exactly `1..N`.
* **Failures**: `fail-fast` is off, so a failing shard does not cancel the others and every shard keeps its evidence. A failed
  or cancelled leg makes the job's result non-success and so fails `all-green`. Evidence uploads on failure as
  `journeys-evidence-<shard>`. The `timeout-minutes` of both jobs are unchanged and nothing is retried.
* **Branch protection** requires only `all-green`, so the leg names are not required checks and can change without touching
  protection.
* **Why these counts**: each shard pays over a minute of setup and takes one of the 40 jobs GitHub runs at once for all pull requests
  together. Two unit and four journey shards keep a pull request at 10 jobs; more shards shorten a single run but queue the others.

## Setup that every job shares

* Every workflow job uses Node 22 and installs through the `.github/actions/install-dependencies` composite
  action (on the default bun path it also installs the Bun of `.bun-version` and runs `bun install`, see
  [Toolchain switch (bun or npm)](#toolchain-switch-bun-or-npm)). On the npm path it restores `node_modules` and `editor/node_modules` from one cache keyed on the OS, the CPU, the
  exact Node version, both `package.json` files, both lockfiles and `.npmrc`, then runs only
  `npx tsx scripts/ensure_generated.ts`. On a miss it runs `npm ci` (npm cache keyed on both lockfiles) and saves the
  cache right after the install, before any step writes into `node_modules`. The bun path does the same under its own key. Why: the `npm ci` step took 39 to
  63 s per job (median 41 s) in GitHub job step timings of real runs on `main` (run ids 44886280947,
  44893547868, 44897331283, 44899769863, 44902106289); the bun evaluation report
  (`data/aideos-bun-evaluation/report.md`, section 1b) recorded 11 to 24 s on 15 Nov and 41 to 64 s on 17 to
  19 Nov with unchanged lockfiles. The effect of the cache is expected, not yet measured: confirm it with this
  pull request's own CI runs by comparing the `Install dependencies` step time per job (the `npm ci` step
  before; the cache restore plus `ensure:generated` after) over at least 3 runs. A pull request branch cannot
  read a cache that another pull request created, so its first run is a miss; caches made by `main` are
  readable everywhere. Jobs that render
  install `ffmpeg` (the journeys shards also install the headless Chrome libraries). APT packages
  are cached across runs under `/home/runner/.apt-cache` with retry-hardened installs through one composite action, `.github/actions/setup-apt` (detailed under
  [Runner hardening and red-main alert](#runner-hardening-and-red-main-alert)).
* The `unit` job restores the Cargo registry and `native/target` cache through the `.github/actions/restore-rust-cache` composite action (key: OS, the exact `rustc` version and `native/Cargo.lock`; the `release` cache serves the `journeys` shards and the nightly, `unit` has its own `test` cache because it also holds the debug test build, and `lavapipe` has a `wgpu-stage` cache for its release Vulkan tests), builds the release
  `aideos-render` and `aideos-encode` (the review and design-check helpers measure caption words, draw design-check stills and mix D6 stems with them), runs the Rust
  Render IR and renderer tests, and installs `tesseract-ocr` so OCR features run without skipping.
* The `journeys` shards get the release binaries from `.github/actions/build-native`. It keeps the two finished files under a key of
  the OS, the exact `rustc` version and every file under `native/`, with no fallback key: the same source restores them, any change
  there builds them again from the `release` cache above.
* The `unit` job and every `journeys` shard start by warming the system Chrome (`scripts/warmChrome.ts`): it reads
  Chrome's install folder once and makes one headless launch, and prints both timings. On a fresh
  GitHub runner the first launch of `/usr/bin/google-chrome` took a median 8 s and up to 34 s, while
  every later launch took under a second (85 unit jobs, November 2026), so the test that happened to
  launch Chrome first failed its own startup deadline (caption measurement's 25 s `ETIMEDOUT`, the
  character browser's 30 s DevTools port wait). No test deadline was changed; the one-time cost now
  happens before any test runs.
* The J13 caption journey (CI runs 43421951050, 43421991249, 43427291149) and the J3 Apply Edits
  journey (run 43421951050) failed for a different cause: since #207 the studio header said Saved
  while a save was still in flight, so a journey that waited for Saved then read the previous
  `film.json` (or, in J3, a missing `edit_log.jsonl`). In CI J13 failed 0 of 59 runs before #207 and
  3 of 22 after. Locally, holding each film save 600 ms server-side at probability 0.35, J13 failed
  6 of 6 runs before the fix and passed 6 of 6 after; an unconditional 600 ms hold failed 1 of 1
  before and passed 4 of 4 after. The header now says Saving until the save lands, and Apply Edits
  confirms only after its save and edit-log record land. No journey assertion, timeout or wait changed.
* Skipped tests in any test runner are captured and reported honestly as `NOT COVERED (skipped)` in
  the timing summary and job summary, not as passes. In CI a skipped test also fails its step, because CI installs every tool
  a test needs. A test that must skip there needs its exact name and a reason in `ALLOWED_CI_SKIPS` (`scripts/ci.ts`).
* Renders draw on the native renderer's CPU reference raster, so their pixels do not depend on a GPU or the runner.
  The nightly job builds the release binaries first, as the `journeys` shards do (the same `release` cache).
* J9 requires four independent cold native renders of Still Talking Long frame 2773 (each from its own staged
  package and process) to have exactly zero changed pixels; no retry or tolerance is involved. The old Chromium
  frame harness (Remotion view capture) that once produced two raster variants of that frame is gone.
* `ruff` is pinned (`RUFF_VERSION` in `scripts/ci.ts` and in `ci.yml`); locally the step uses an
  installed `ruff`, `python3 -m ruff` or `uvx ruff@<pinned>`, and is skipped with a reason (never
  silently passed) when none exists. CI always runs it.
* Failing frames, reports and studio screenshots land under `.ci-artifacts/`. Artifact uploads use
  `include-hidden-files: true` so `.ci-artifacts` directories are uploaded reliably. The journeys artifact
  uploads on failure, one artifact per shard (`journeys-evidence-1` to `journeys-evidence-3`); the nightly budget report uploads on every run.

## Toolchain switch (bun or npm)

`AIDEOS_TOOLCHAIN` (read only by `scripts/toolchain.ts`) picks the JavaScript toolchain of every CI step.
Unset, the runner picks the default: `bun run <script>` takes the full Bun path, `npm run <script>` takes the npm path,
and a plain shell or CI step takes Bun. `bun` and `npm` force one path. The npm path is the one that ran before the flip
(npm installs, `tsx` on Node, `node --test`), kept so the flip is reversible. Any other value fails the run.

| Where | Back to npm | Return to bun |
| --- | --- | --- |
| GitHub CI, every run | repository variable `AIDEOS_TOOLCHAIN=npm` (Settings, Secrets and variables, Actions, Variables) | delete the variable or set it to `bun` |
| GitHub CI, one run | Actions, CI (or Nightly render budget), Run workflow, `toolchain: npm` | the input defaults to `bun` |
| A laptop | `npm ci`, then `npm run ci -- <job>` (or `AIDEOS_TOOLCHAIN=npm npx tsx scripts/ci.ts <job>`) | `bun install`, then `bun run ci <job>` |
| The local validation tool | `.no-mistakes.yaml` runs the bun form, and the npm form (with a message) on a machine without bun | |

The package.json toolchain scripts (`ci`, `lint`, `test*`, `goldens:native:ir`, `eval:*`, `performance:*`, `typecheck`,
`smoke:studio`, `ensure:generated` and their pre-hooks) start `node scripts/run.mjs <file.ts>`, which runs the file on
Bun under `bun run` and on `tsx` under `npm run`, so neither runner needs the other installed. The test scripts go
through `scripts/runTests.ts`, which runs the test command of the active toolchain (`bun run test` runs
`scripts/bunTest.ts`, never plain `bun test`, which is Bun's own runner without the aideos test setup; `npm test` runs
`node --test`). The npm forms in `scripts/ci.ts` and the workflows spell the program out (`npx tsx <file>`, the
`node --test` command of `scripts/toolchain.ts`) and keep working as before. The scripts
of the product runtime (`backend`, `validate`, `review`, `design:check`, `render`, `render:reel`,
`farm`, `release`) run on Node through `tsx` under either runner, and so do the
editor's `dev` and `build` pre-hooks.

What the bun path changes, step by step:

* **Install.** `oven-sh/setup-bun` installs the Bun of `.bun-version`, then `bun install --frozen-lockfile
  --ignore-scripts` (root, then `--cwd editor`) and `bun scripts/ensure_generated.ts`. Bun reads the same
  `package-lock.json` files; `bunfig.toml` stops it from writing a `bun.lock`, so there is one lockfile and
  nothing can drift. `--ignore-scripts` skips the root `postinstall` (its two commands run as above, the editor
  one frozen) and dependency install scripts, which bun does not trust anyway (`onnxruntime-node`, `protobufjs`,
  `@google/genai`; none is needed, and `.npmrc` is not read by bun). The installed tree has the same package
  versions as npm's except the optional `@emnapi/runtime`, which bun leaves out. node_modules is cached under its own key (`bun-node-modules-...`).
  A fresh `bun install --frozen-lockfile` gives the same tree every time (three fresh installs on the Linux
  fleet machine listed the same 696 package directories and versions).
* **The root postinstall** (`scripts/postinstall.mjs`, plain JavaScript) installs editor/ with the package
  manager that is installing the root: `bun install --cwd editor --no-save` and `bun scripts/ensure_generated.ts`
  under `bun install`, `npm --prefix editor ci` and `tsx scripts/ensure_generated.ts` under `npm ci` (the
  Dockerfile and `scripts/release.ts` install with npm). `--no-save` because the root `bunfig.toml` does
  not reach `editor/`, and a plain `bun install --cwd editor` would write `editor/bun.lock`.
* **Scripts.** Every `npx tsx <file>` step runs `bun <file>` on the Bun runtime; eslint, `tsc -b` and
  `vite build` run through `bun x --bun --no-install`. The editor build is two steps on this path (`tsc -b`,
  then `vite build`). The `ensure generated files` steps (before the studio smoke, in the shard that runs it)
  run on both paths, where the npm path used to run the `presmoke:studio` pre-hook. `bunfig.toml` turns off bun's automatic `.env` loading (Node never loads it; the CLI
  loads its own) and its auto-install of missing packages.
* **Tests.** `bun test` is not a drop-in for `node --test`, so the bun path runs every test command through
  `scripts/bunTest.ts`. It expands the same globs (`backend/**/*.test.ts` and `scripts/**/*.test.ts`, the
  journey and golden globs), sorted, and runs **`bun test --timeout=0 --preload
  backend/testSupport/bunTestEnv.ts --preload backend/testSupport/fixtureVideosDir.ts --reporter=junit
  <file>` once per file**, each in its own process. The files listed in `scripts/testLanes.ts` were measured to
  write nothing in the checkout and run up to four at once; every other file then runs alone, as `node --test
  --test-concurrency=1` does. It prints bun's own output, a per-file line and a summary (`# tests`, `# pass`,
  `# fail`, `# skipped`, `# todo`, failed files), and writes the TODO and skipped names CI reports (the
  `ciTodoReporter.cjs` JSON). A file fails when its process exits non-zero, writes no JUnit report or
  reports a failure.

Where `bun test` differs from `node --test`, and what the bun path does about it:

| `bun test` by default | `node --test` | bun path |
| --- | --- | --- |
| every file in one process | one process per file | one `bun test` process per file |
| 5 s per-test timeout | no timeout | `--timeout=0` (no timeout) |
| no `NODE_TEST_CONTEXT` | `NODE_TEST_CONTEXT=child-v8` in each file process; production code reads it to keep agents, the vision judge, tmux and the Jev device caller off | `bunTestEnv.ts` sets it (after loading `node:test`, which would otherwise switch bun to its child event stream). Without it `pipeline.test.ts` took 395 s instead of 34 s |
| `NODE_ENV=test`, inherited by children | `NODE_ENV` untouched | `bunTestEnv.ts` puts back the runner's own value |
| loads `.env`, `.env.test` | loads nothing | `env = false` in `bunfig.toml` |
| ignores `NODE_OPTIONS` | children get the fake voice service through `NODE_OPTIONS` | `voiceOfChoiceChildEnv` also sets `BUN_OPTIONS=--preload <fakeVcdPreload.ts>` |
| a `todo` test's body never runs | it runs and its result is ignored | the same outcome: any todo fails CI |

`process.execPath` is `bun` inside a bun test, so a test that spawns `process.execPath --import tsx
backend/cli.ts` runs the CLI on Bun too.

Measured on the Linux fleet machine (12 cores, shared; load 3.5 to 11), same commit, one run each: the unit
suite took 594 s on `node --test` (1792 tests reported: 1791 pass, 1 skipped, 0 fail) and 492 s on the bun
path (1793 tests: 1792 pass, 1 skipped, 0 fail). The per-test name sets are identical apart from
`runStep reports failed, passed and skipped honestly...` in `scripts/ci.test.ts`: Node ran it but never
received its result, because the next test replaced `process.stdout.write`, the channel a `node --test` file
process reports through. That test now passes its writes through, and Node counts all 18 tests of the file.
The CI before and after numbers are in the pull request that added the switch.

Where Node or npm stays, and why:

| Where | What runs | Why |
| --- | --- | --- |
| `package-lock.json`, `editor/package-lock.json`, `.npmrc` | the one lockfile per package; `.npmrc` for npm only | bun reads `package-lock.json` but cannot write it, and the npm path needs it for a reproducible `npm ci`. A `bun.lock` would be a second lockfile that can drift. Change a dependency with `npm install <pkg>` (it updates the lockfile), then `bun install` |
| `scripts/postinstall.mjs` npm branch | `npm --prefix editor ci` | `npm ci` runs the root postinstall on the npm path, the Dockerfile and the release install |
| `Dockerfile`, `render.yaml` | `npm ci`, the editor build and the vite server on Node | the hosted backend and its deploys; the `node:22` image has no bun, and a deploy cannot be verified from a pull request |
| `scripts/release.ts`, `scripts/releaseGateInputs.ts` | `npm ci` in the stable clone, `npm run ci` as the release gate (which, through `scripts/run.mjs` and `activeToolchain`, runs the npm path on Node with no bun) | the publish step; the gate command is part of the recorded gate configuration (`ciInputs`), so changing it stops `--resume-gates` from reusing a CI gate an earlier attempt passed |
| `bin/aideos` (product launcher), `editor/package.json` `dev` and `build` pre-hooks | the CLI with `tsx` on Node, `npm run validate`, `render`, `backend` and the studio server through `npm run dev` | the product runtime, not the toolchain: the shipped CLI and the studio server run on Node; `aideos test` and `aideos lint` run `npm test` and `npm run lint` (the scripts pick the toolchain from the runner) because the stable-channel and Docker installs use `npm ci` and may have no bun on PATH |
| `backend/testSupport/studioDriver.ts` | `npx vite` (and `npm --prefix editor ci` when editor/ has no node_modules) | the studio smoke and journeys start the studio the way a user does, on Node |
| the `changes` job | `node scripts/ciChanges.mjs` | dependency free and needs no install; Node is on every runner |

## Changed files and skipped jobs

The first job in `.github/workflows/ci.yml` is `changes`. It runs `scripts/ciChanges.mjs` (a dependency-free
script) to inspect pull request changes using `git diff --name-only --no-renames "$BASE_SHA...$HEAD_SHA"`.

* **Area-grouped summary**: Changed files are grouped by area (backend, editor, src, docs, scripts,
  .github, root) with file counts and path lists published to the GitHub Actions job summary.
* **Job decisions (gating)**: Classifies whether a pull request needs the `journeys` suite, and
  `ci.yml` skips it when the classifier marks it `false` (the `journeys` job has `needs: changes` and
  `if: needs.changes.outputs.journeys == 'true'`). `static`, `unit`, `lavapipe` and `changes` always run. A job is skippable only
  when its result cannot depend on the changed paths:
  * `journeys` skips only for documentation (`*.md` other than the runtime-read `docs/DIRECTOR_GUIDE.md`,
    `characters/README.md` and anything under `test_fixtures/`, `examples/`, `backend/journeys/`), `LICENSE` and
    `.agents/skills/`. `backend/allCheck/` and `backend/geminiReview/` do **not** skip it: the journeys import
    `backend/geminiReview/facts`.
  * Pushes to main, manual runs, a git error, an empty diff and diffs over 300 files run everything, as does any
    unknown path and any change under `.github/` or to a lockfile.
  * `all-green` still runs on every run (`if: always()`), requires `changes`, `static`, `unit` and `lavapipe` to succeed, and
    accepts a skipped `journeys` only when the `changes` output for it is `false`. A skipped job
    with no such output, a failed or cancelled job, or a failed `changes` job fails it.
* **PR risk rating (D5 shadow mode)**: Classifies the risk level of the pull request into `High`,
  `Medium`, or `Low` and reports the rating along with specific triggered reasons in the job summary.
  The rating is computed from rules and operates in shadow mode alongside no-mistakes: it does not
  gate, skip, or fail any jobs.
  * **High risk triggers**:
    * Touches render code: `backend/pipeline/render*`, `native/**`
    * Touches stage or scene code: `src/dl/scene/**`, `src/dl/Scene*`, `test_fixtures/stillTalking/**`
    * Touches golden regression code or baselines: `backend/journeys/goldens/**`, `backend/journeys/nativeGoldens.ts`
    * Touches CI workflows: `.github/**`
    * Touches dependencies or lockfiles: `package.json`, `package-lock.json`, `editor/package.json`, `editor/package-lock.json`
    * Touches security-sensitive server routes in `editor/vite.config.ts`
    * Touches more than N files (threshold N = 25, calibrated to the 75th percentile of the last 37 PR file counts)
    * Non-PR events (pushes to main, manual workflow dispatches), empty diffs, or git diff errors default to High
  * **Low risk triggers**:
    * Documentation-only changes (`docs/**`, `*.md`, `LICENSE*`)
  * **Medium risk**:
    * All other standard pull requests that do not match High or Low risk rules
* **Fail-safe defaults**: Any condition other than a clean pull request (pushes to main, manual dispatch,
  git diff errors, empty diffs, or diffs over 300 files) defaults to running all jobs.

## Runner hardening and red-main alert

* **APT caching and retry with timeouts**: Every apt install in `ci.yml` and `nightly.yml` goes through the one `.github/actions/setup-apt` composite action (inputs: `packages`, and `allow-downgrades` for the `lavapipe` job's pinned versions older than the runner image). The `unit`, `journeys` and nightly jobs restore
  and save `/home/runner/.apt-cache` via `actions/cache@v4`; the action installs with `-o Dir::Cache::Archives=/home/runner/.apt-cache`.
  The action uses three attempts, 80-second per-command timeouts, 20-second HTTP and HTTPS request
  timeouts, increasing 20/40-second backoff, and `-o Acquire::Retries=3`. When the runner's mirror list
  uses Azure's Ubuntu archive, the step adds `archive.ubuntu.com` as a lower-priority fallback. Each
  apt step has its own `timeout-minutes: 10`, which fits the 540-second worst-case retry budget.
  The action ends by giving the cache directory back to the runner user: apt runs as root and left a root-owned `lock` and `partial/`, which made the post-job cache save fail with `tar: Permission denied` so the apt cache never saved.
* **Red-main alert**: `.github/workflows/main-red-alert.yml` runs on `workflow_run` when the CI workflow
  completes on the main branch. On failure, timed_out, or cancelled conclusions it opens or updates a single
  GitHub issue (`CI: main branch failure`) naming the failing run URL and commit SHA, preventing unnoticed red builds.
  When CI completes with `success` on the current `main` HEAD commit, the `resolve` job automatically closes any open
  `CI: main branch failure` issue with the green run URL and commit SHA.

Rendering tests rewrite the generated `src/dl/activeFilm.ts`, so they run one at a time
(see [Files that run side by side](#files-that-run-side-by-side)) and every harness restores the file afterwards. Check disk first: the
journey harness refuses to start below 3 GiB free (`AIDEOS_JOURNEY_MIN_FREE_GIB`), and the pipeline
refuses a render that would eat into that reserve (`RENDER_DISK_LOW`). The native renderer writes no
frame images: a render job holds only its staged package (the Render IR, artwork, fonts and narration,
hard-linked where the filesystem allows) and the mp4 it encodes. So the disk check of the native
renderer (`checkDiskBudget` in `backend/nativeRenderer.ts`) needs room for a bound on the encoded file
(`estimateOutputBytes`: 40 Mbit/s for the range's length plus 64 MiB; CRF 16 at 1080p rarely exceeds
40 Mbit/s) plus the 3 GiB reserve under the output folder, and refuses the render before it starts when
that does not fit, naming the frames, the space needed and the space free; render a shorter range
(`renderFrames`) or free space when it refuses. During rendering, a watchdog (`runRenderCommand` in
`backend/renderProcess.ts`) stops the process and removes its owned temp directory if the temp or
output disk falls below the reserve. J12 renders a real window and holds the estimate to at least the
peak bytes the render directory reached. There is no override variable: tests inject `statfs`.
A final export then checks the title library volume again before it publishes (`deliverMaster` in
`backend/deliveredMaster.ts`): it refuses with `RENDER_DISK_LOW` unless the library has room for the
finished MP4 plus the same 3 GiB reserve, and leaves existing library files untouched.

## User journeys and what protects each

| Journey | Protected by | Layer |
| --- | --- | --- |
| J1 make a film with a character end to end | `j1_pipeline.journey.ts`: the PR journey runs the real `runProduction` with the iona-receive fixture, renders wide and reel around the contact frame, and checks output metadata and a drawn frame; a frame of the native export is a pure function of its frame number (one and three raster threads give the same frames, each within 38 dB of the frame drawn cold); `native_character_goldens.journey.ts` draws every character film of the native golden set from its package through the emitter and compares it with the committed native frames at the strict tolerance; nightly renders the full film with budgets | journey, nightly |
| J2 narration changes after design, stale work not reused | `j2_retime.journey.ts`: the real pipeline re-narrates with words inserted before "catches", the compiled contact follows the new word, design and render rerun into a new reel and the measured review finds the contact on the word; `backend/journeys/stage_review_truth.journey.ts` (a contact off its word fails adherence even if the recorded cue frame is edited); `backend/pipeline/pipeline.test.ts` (retime refreshes base-film, forced upstream reopens downstream) | journey, feature |
| J3 scrub, save, reload, preview equals export | `scripts/smoke_studio.ts` (keyboard scrub forwards and back with exact frame readout, same picture on return, split, one undo or redo per Cmd/Ctrl+Z, autosave, reload keeps the edit); `j3_studio_edit.journey.ts` (real Chrome: Look keeps its Tailwind layout and theme when the editor server is launched from outside `editor/`; a message in the film chat changes the film through the real tools, is logged, survives a reload and is taken back by one Undo, with a stand-in `claude` on the PATH; the film is whole, as large as the space allows and uncovered at five window sizes in both formats, also folded, after the split is dragged, after a reload and in Just watch; a scene of a film with sound effects is deleted and the edit is saved; a film is picked by its title and picture, opens as a film at its own address, and shows the scene that is chosen; a new project's script saves and survives a reload; story inputs remain unavailable until the stored script has loaded); `backend/editPlanner/browserSafety.test.ts` (the apply path bundles for a browser and runs with no Node built-ins, and the real studio bundle has no externalized Node module); export-versus-cold equality (wide and reel); `j3_j5_stage.journey.ts` compares a fresh native Studio preview's first contact-frame draw and later seeks with natively exported PNGs in both formats (at most 0.01% of pixels differing and SSIM at least 0.995; the preview is drawn by the native renderer, see [NATIVE_RENDERER.md](NATIVE_RENDERER.md#the-studio-preview)); the smoke and `j3_studio_edit` hold the Studio's own preview canvas to the native export of the same frame at SSIM 0.995 | journey |
| J4 reel crop keeps character and prop clear of captions | `j1_pipeline.journey.ts`: projected character and prop bounds, every frame from approach to recovery, inside the frame and above the caption band in wide and reel; glider attached at the decisive frame; `j4_character_crops.journey.ts` covers Iona, Pip and Marlo with inset and out-of-bounds negatives, and committed Pip and Marlo wide/reel stills are checked by `backend/journeys/character_pixels.journey.ts` | journey, browser pixels |
| J5 second and third character, same action | `j3_j5_stage.journey.ts` runs Iona, Pip and Marlo together through look check, design build, compilation and 13-frame wide/reel production renders; same-frame preview captures hide each object in turn and require attributable pixel changes inside its projected bounds in both formats. Negative checks reject missing props and actor pixels that overlap a hidden prop crop. Unit/property coverage remains in `backend/characters/` | unit, journey |
| J6 resume reopens exactly the right stages | `j6_resume.journey.ts`: an unchanged rerun reuses every production stage and the reel byte for byte, a package character edit reruns design through verify and the new art is in the pixels; `backend/journeys/character_resume.journey.ts` (look hash and design fingerprint carry the character); `pipeline.test.ts`; `renderFrames` is part of the render fingerprint | journey, feature |
| J7 reviews see the 3D stage truthfully | `j7_review_truth.journey.ts`: film facts and shared stage truth project the whole film timeline into wide and reel crops, with contact on the word, camera in that crop and unmeasured craft; `backend/journeys/stage_review_truth.journey.ts` (per-format presence and camera, hidden cast, plain-word facts); `stage_contracts.journey.ts`; `geminiReview.test.ts` | journey, feature |
| J8 failures give a named error | `j8_failures.journey.ts`: a phrase not spoken, an unknown shot and missing artwork are each named and write no film; a failed design stops the run with no mp4; unreachable targets fail the build and leave finite evaluator output; missing character resources and duplicate decisive phrases are refused by name; `j3_j5_stage.journey.ts` disables WebGL in real Chrome and checks that the native preview still draws the exact frame (the native export needs no WebGL) | journey |
| J9 existing SVG and template films render unchanged | `j9_template.journey.ts` (real pipeline, templates), `j9_svg_repeatability.journey.ts` (exact equality of Still Talking frame 2773 across cold native renders), and the native goldens (`cargo test` golden set and `backend/journeys/goldens/`) | journey, golden |
| J10 an agent authors from the docs, bad input names the field | `j8_failures.journey.ts` checks bad values in design.json, look.json and character specs through their public validators; `schemaIssues.test.ts` covers nested unions, unknown fields, required values and version tags | unit, journey |
| J11 a contributor opens a PR and the suite reproduces locally | `bun run ci`, `scripts/ci.test.ts` (workflows only call real jobs, every job is run by a workflow, least privilege) | static |
| J12 a long render never fills the disk | the native estimate against a real native render's peak bytes and its refusal on a disk too small (`j12_render_disk.journey.ts`), the refusal of an unbuilt binary and a full disk (`nativeRenderer.test.ts`), temp-leak and size assertions in `j1_pipeline.journey.ts`, nightly peak-temp budget | unit, journey, nightly |
| J13 captions: click-select, move, resize, lock, undo, default position, reload, preview equals export | `j13_caption_placement.journey.ts`: clicks the captions (selects, does not play), checks the ring hugs the rendered card, drags for the whole video, resizes, locks (owner can still drag), undoes, restores the default position and reloads in both formats, then checks the native preview's caption ink bounds against the native PNG and MP4 export within 2 px and the whole preview frame against the native PNG at SSIM 0.995 | journey |
| J16 Voice Booth never overwrites another film's narration | `voice_booth_keep_narration.journey.ts`: records a take and a retake (synthetic audio, uploaded through the Booth in real Chrome) while a film with its own narration is open; the Booth names the open film before recording, the film's `voiceover.wav` and `reel/voiceover.wav` stay byte for byte, both takes keep their own raw and cleaned files, then "Use for <film>" attaches the cleaned take, keeps the earlier narration, says the captions are out of date when no local recognizer is installed and that the film still has to be re-timed or rebuilt (never "Captions updated"); `backend/voiceBoothRoutes.test.ts` covers the word timings and captions an attach saves | journey, unit |

### Risks and the check that watches them

| Risk | Check |
| --- | --- |
| overfitting to Iona | `backend/journeys/character_retarget.journey.ts` checks named characters and randomized proportions through the same action (J5); the J4 crop journey checks full evaluated silhouettes for Iona, Pip and Marlo; see [the character-engine risk plan](CHARACTER_ENGINE.md#risks-this-part-must-hold) |
| pixel tests flaky across machines | the native goldens are drawn on the CPU reference raster, made and verified on Linux, and validated by drawing every frame twice before it is written |
| out-of-order frame rendering | J3 seek-order test: concurrent export frames equal cold single-frame renders |
| blank first frame / resource races | J1 asserts the contact frame is drawn (luma spread), not flat; unit `J8` cases name the missing resource |
| preview versus export drift | studio picture equality on return (smoke); export-vs-cold equality, including scrambled repeated frame requests (J3); composition-sized preview-vs-export comparison in both formats, including a cold first contact frame and forward, reverse and repeated seeks (J3) |
| checks that pass on SVG-only evidence | J4 reads the projected 3D mesh bounds, not SVG; J7 review presence, contact and camera come from the stage measured per output, never from SVG clips or the recorded cue |
| unreachable targets giving NaN | J8: finite numbers and a failed critique by name |
| cue binding, missing or duplicate phrase | J8: missing phrase, unknown shot and duplicate decisive phrase name the cue and shot; a unique longer phrase resolves successfully |
| render weight and memory | nightly budget: measured 313 s, 2.2 GB RSS, 0.5 GB temp on a Mac |
| CI slowness, logins | parallel jobs, caches, no login-only reviewer in CI |

## How to add a journey test

A journey drives a real entry point the way a user or an agent does and asserts what they would
see. Put it in `backend/journeys/<name>.journey.ts` (the `test:journeys` script finds it by glob;
`scripts/check_tests_wired.ts` fails CI for a test file nothing would run).

```ts
import { journey, probeVideo, decodeFrame, frameStats } from "./harness";
import { produceIona } from "./ionaFilm";

journey("J99 what the user does, in words", async (ctx) => {
  const { result, contactFrame } = await produceIona("journey-example", { windowFrames: 15 });
  const out = result.outputs.find((o) => o.format === "reel")!;
  ctx.keep(out.path); // copied to .ci-artifacts/ if this journey fails
  assert.equal(probeVideo(out.path).height, 1920);
  assert.ok(frameStats(decodeFrame(out.path, { frame: 15, scaleWidth: 480 })).stddev > 8);
});
```

* `journey()` checks disk headroom, gives you a private `ctx.workDir`, restores
  `src/dl/activeFilm.ts`, and saves everything you `ctx.keep()` when the body throws.
* Packages are made in a throwaway videos folder (`backend/testSupport/fixtureVideosDir.ts`);
  never touch `videos/`. Slugs must be unique per journey.
* `produceIona(slug, { windowFrames })` runs the real author-then-resume flow and renders only the
  contact frame plus and minus N, so a journey costs seconds. `ionaFilm.ts` also exports
  `journeyRequest` (the request every journey shares), `writeIonaDesign` (write the fixture look
  and design, with an edit hook for breaking them) and `retargetShotIds`.
* For exact pixels use `stageNativePackage` and `renderNativeFrame` from `nativeFrames.ts` (one cold
  `aideos-render` frame per process, lossless PNG), and hold a frame to a committed golden with
  `matchNativeGolden` from `nativeGoldens.ts`.
* Renders use the native renderer, so build `aideos-render` and `aideos-encode` before running a journey.
* Prefer structural assertions (bounds, ownership, counts, error text naming the field) over image
  comparisons. A pixel assertion needs a deterministic reason to be equal.
* Journey todos are forbidden: the structured reporter lists them by name and fails the job.
  Record intentionally excluded scope in this document instead of adding a passing placeholder.
* Studio journeys use `backend/testSupport/studioDriver.ts` (`startEditor`, `StudioPage`: real key presses,
  clicks, typing, element screenshots, `intercept` to answer a model-backed `/api/*` call from the test,
  `hold` to pause an `/api/*` request in flight, error collection, and timeout diagnostics reporting the
  last probe failure and page state) and live next to `scripts/smoke_studio.ts` or in `backend/journeys/` (a studio journey
  fails instead of skipping when `AIDEOS_SMOKE_REQUIRED=1`, which CI sets).
* Never paste a real narration, key or personal video into a fixture; add small fixtures under
  `test_fixtures/`.

## Golden frames

Two committed golden sets hold the native renderer, the engine every export uses:

* `native/aideos-render/tests/golden.rs` (`cargo test`, in the `unit` job) draws the committed Render IR of hello-scene,
  still-talking, the Three-stage films and the pictures fixture, described in
  [NATIVE_RENDERER.md](NATIVE_RENDERER.md#native-golden-frames).
* `backend/journeys/goldens/` holds the frames of the parity journeys (attention arcs, text cards, plots, footage and
  the rest), which once compared every measured frame with a live Remotion render. They were frozen from the last
  Remotion parity run, where every frame scored at least 0.995 SSIM against Remotion on the stage (the bar of the
  native parity reports); the numbers are in the pull request that froze them. Each journey now emits its film with the
  production emitter, draws every measured frame with the release binary, box-averages it 4 x 4 and holds it to its
  golden at the strict golden tolerance (`backend/journeys/nativeGoldens.ts`: mean difference at most 0.05, at most
  0.1% of pixels changed by more than 8). The audio parity journeys hold the delivered mp4's track to the committed
  measures of the last Remotion mix (`<case>/<format>.audio.json`, `backend/journeys/audioParity.ts`) at the slice 4 bars.

Both sets are made and verified on Linux (macOS glyphs are CoreText's). After a reviewed picture or sound change, remake
the journey goldens with `AIDEOS_NATIVE_GOLDEN_UPDATE=1 bun run test:journeys` (every frame is drawn twice and must
match exactly before it is written; each case folder is rewritten whole) and commit them with the change. Never
loosen the tolerance to make a run green.

## Branch protection (proposal, not applied)

Require the single check **`all-green`** (it fails unless every job above succeeded, every journeys shard included, or was skipped by the `changes` job because nothing it covers changed).
The nightly workflow is not a check. Branch protection is a
repository setting and is left to the captain.

## Cost

Standard GitHub-hosted `ubuntu-24.04` runners, free for a public repository. The PR jobs run in
parallel, so wall time is the slowest job; each job's measured time is in the pull request
description and in the timing table at the end of every run.

## Known gaps (found while building this suite)

The journey suite has **zero todo cases**. CI enforces that count and includes it in the timing
summary. J3, J5, J8 and J10 are enforced by the journeys above.

The preview comparison uses `editor/journeys/player.html`, the editor's own `FilmPreviewCanvas` at
composition size. The test seeks via an ordinary button, waits for the canvas to hold that exact
frame, and reads the canvas pixels. It compares them with a cold native export frame as full-frame
lossless PNGs with at most 0.01% of pixels differing by more than one channel level, and SSIM at
least 0.995. This route avoids responsive studio scaling and controls contaminating the picture; the
separate studio smoke journey covers ordinary editing and persistence. It does not claim parity
for audio mixing or every optional overlay/media combination.

Unavailable WebGL is covered by the real Chrome `--disable-webgl` journey in
`j3_j5_stage.journey.ts`; it checks that the native preview, which
needs no WebGL, draws the exact frame. The stage's
readiness and failure contract is documented in [THREE_STAGE_P0.md](THREE_STAGE_P0.md).

Remaining scope:

* Review does not support windowed excerpts; with film data, its stage facts describe the whole film timeline.
* `J1 full-film measured review and captain watch` are not part of the pull-request excerpt or
  nightly budget job; the separate real-film task owns those checks.
* Legacy `any` annotations remain in the shrink-only `LEGACY_ANY` ledger in `eslint.config.mjs`.
  The eslint step covers `editor/src` and `editor/vite.config.ts`; `editor/vite.config.ts` is itself
  a ledger entry (26 `any`), to be typed as its routes move out of it.

## Studio browser smoke check (moved from AGENTS.md)

### Smoke check

- `bun run smoke:studio` (`scripts/smoke_studio.ts`) starts the editor dev server, loads the studio in headless Chrome over the DevTools protocol and fails on a blank page, an uncaught exception, a `console.error`, or a Vite client error. It is part of CI's journeys job. Unit tests run in Node and cannot see browser-only crashes such as a Node built-in leaking into the client bundle (the blank studio after #43). It skips with a warning when no Chrome is installed; set `AIDEOS_SMOKE_REQUIRED=1` to make that a failure.
