<!-- File Description: Verification evidence log for keeping {written|spoken} respellings out of a film's captions. -->

# Verification Evidence: captions show the written spelling, not the respelling markup

- **Date**: 2026-12-25
- **Branch / PR**: fix/caption-respelling-markup
- **Scope**: `flattenScreenplay` in `backend/pipeline/design.ts` (Feature Map rows: Studio Words, Studio Captions)
- **Risk tier**: Low

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | A 56-beat film made through `runProduction` and `aideos design build`. Before: the drawn captions read `{ChatGPT|Chat G P T}`. After: `film.json` holds no respelling markup and the drawn captions read `ChatGPT`. The voice still says the respelling. |
| Property test for new invariants | N/A | No new invariant; the existing `stripSpokenMarkup` is reused |
| Differential test on replacement | N/A | Nothing is replaced |
| Expect / golden test for complex output | N/A | No new structured output |
| No sleeps in tests | N/A | No test changed |
| No mocks of thing under test | N/A | No test changed |
| Protected suites unloosened | PASS | No test or golden touched |
| Weak-test audit | N/A | None removed |
| Independent review | PENDING | Not run by the author; left to the PR review |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `npm run typecheck` | PASS (exit 0) | 847 tracked root files, no type errors |
| `node scripts/run.mjs scripts/runTests.ts` on `pipeline`, `design_jev`, `story_script` and `narrationPronunciation` tests | 86 pass, 2 fail | The two failures are the `CLI:` child-process cases of `backend/pipeline/pipeline.test.ts`. They fail the same way with this change removed. The machine has bun 1.2.20 and the repo pins 1.4.4, which is the suspected cause; CI runs the pinned version. |

## Fix attempts

- Attempts used: 0 / 3. The two failures are not caused by this change.

## Weak-test removals

- None.
