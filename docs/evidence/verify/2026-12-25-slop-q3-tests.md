<!-- File Description: Verification evidence log for removing or repairing tests that stay green when the product code is broken. -->

# Verification Evidence: remove or repair tests that cannot fail (slop audit, batch q3)

- **Date**: 2026-12-25
- **Branch / PR**: slop/q3-tests
- **Scope**: six test files, no product code.
- **Risk tier**: Low

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | N/A | No product code changes. |
| Property test for new invariants | N/A | None. |
| Differential test on replacement | N/A | None. |
| Expect / golden test for complex output | N/A | None. |
| No sleeps in tests | PASS | None added. |
| No mocks of thing under test | PASS | None added. |
| Protected suites unloosened | PASS | No tolerance, timeout or golden of a kept test is loosened. The repaired test now fails on a break it missed before. |
| Weak-test audit | PASS | Each removal is listed below with its break. |
| Independent review | PASS | One agent found each item, a second tried to show it is needed, and the breaks were then run. |
| Evidence log written | PASS | This file. |

## Weak-test removals and repairs

For each one the product code was broken, the test file was run, and the code was restored.

| Test (file) | What I broke in the product code | What happened | Now |
|---|---|---|---|
| "captions keep the typed spelling", one line in three tests (`backend/narrationPronunciation.test.ts`) | `backend/audio.ts`: captions show the spoken form instead of the typed one | All three stayed green; the two `produceAudioPipeline` tests failed as they should | Three lines removed, the tests stay |
| "RunMachine: the table has no way out of a state except the declared ones" (`backend/pipeline/runMachine.test.ts`) | `backend/pipeline/runMachine.ts`: added an illegal way from `done` to `failed` | Stayed green, it compared the table with itself | Removed. The refusals are checked through the machine in the test above it |
| "sidecar distinguishes requested profile from probed output and unapplied settings" (`backend/renderJob.test.ts`) | `backend/renderJob.ts`: every "setting applied" flag is always false | Stayed green; "sidecar marks profile settings applied" failed as it should | Removed. Its one useful part, a probed stream that differs from the requested one, moved into the test that failed |
| "a job proceeds past an abandoned lock file before initialization" (`backend/renderJob.test.ts`) | `backend/renderJob.ts`: a stale lock is not taken back for an hour | Stayed green, it wrote a lock file that is no longer used; "a publication lock left by a crashed process" failed as it should | Removed |
| "satisfies all Aideos pacing and rhythm rules" (`backend/video_package.test.ts`) | `src/dl/schema.ts`: no 25 s limit, no rule for the first cut | Stayed green, it checked facts of a fixture | Removed |
| "2D spatial canvas graph has valid connected nodes and look references" (`backend/video_package.test.ts`) | `src/dl/schema.ts`: edges and looks may name unknown nodes | Stayed green | Removed |
| "voiceover_words.json and captions.vtt exist and have valid structure" (`backend/video_package.test.ts`) | `src/dl/captionsParser.ts`: captions lose their WEBVTT header | Stayed green, it read two committed fixture files | Removed |
| "every shot sits in a declared chapter and carries narration" (`backend/video_package.test.ts`) | `src/dl/schema.ts`: a film may have no chapters | Stayed green | Removed |
| "0.19 s of speech includes the window and its music gap is measured" (`backend/voiceActivity.test.ts`) | `src/dl/audio/voiceActivity.ts`: averages loudness the wrong way | Stayed green, the expected value came from the same broken function | Repaired: it now expects the hand-worked 11.7669 dB, and it failed with the same break |
| Needs list and `always()` rule of all-green (`scripts/ciJourneyShards.test.ts`) | `.github/workflows/ci.yml`: all-green runs only on success | `scripts/ci.test.ts` failed as it should, with the same two checks | Two repeated lines removed |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `scripts/runTests.ts <file>` with the code broken, one run per file | PASS | Results in the table above. |
| `scripts/runTests.ts <file>` with the code intact, after the edits | PASS for 5 of 6 files | `backend/renderJob.test.ts`: 27 pass, 1 fail. "separate render processes publish matching artifacts" fails on this Mac on the unchanged file too: Bun here is 1.2.20, the repo pins 1.4.4, and the child process cannot load its modules. GitHub runs the pinned version. |

## Fix attempts

- Attempts used: 0 / 3.
