<!-- File Description: Verification evidence log for a recorded effect is heard on its change. -->

# Verification Evidence: A recorded effect is heard on its change

- **Date**: 2026-12-25
- **Branch / PR**: fix/effects-start-on-the-change (stacked on fix/music-silent-tail)
- **Scope**: Effect clips in `backend/renderIr/emit.ts`, `onsetSec` in audio/library.json, `aideos audio profile`
- **Risk tier**: Medium

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `aideos audio profile --write` measured all 11 recorded effects from their real files: 0 to 0.3 s of near silence at the start. |
| Property test for new invariants | N/A | The new tests state the owner's rule directly |
| Differential test on replacement | N/A | Nothing is replaced |
| Expect / golden test for complex output | N/A | No new structured output |
| No sleeps in tests | PASS | None added |
| No mocks of thing under test | PASS | The real emitter and the real library |
| Protected suites unloosened | PASS | Existing emit and golden soundtrack assertions pass unchanged |
| Weak-test audit | N/A | None removed |
| Independent review | PENDING | Not run by the author; left to the PR review |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| new test in emit.test.ts, before the change | FAIL | the file starts playing at 0 ms, so its paper is heard late |
| emit, emit.expect, audioLibrary and soundtrack golden tests, bun 1.4.4 | 35 pass, 0 fail, 1 skipped | The test's bound was first written from a rough 0.3 s reading; the measured onset is 0.14 s, so the bound was set to 0.10 to 0.18 s before the first commit |
| npm run typecheck | PASS | 852 root files |

The full suite and the lint job were left to CI: this Mac allows one heavy job at a time.

## Fix attempts

- Attempts used: 0 / 3.

## Weak-test removals

- None.
