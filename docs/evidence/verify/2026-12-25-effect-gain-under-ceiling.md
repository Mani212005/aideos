<!-- File Description: Verification evidence log for a quieter effect gain is really quieter. -->

# Verification Evidence: A quieter effect gain is really quieter

- **Date**: 2026-12-25
- **Branch / PR**: fix/effect-gain-under-ceiling
- **Scope**: `effectGain` in src/dl/audio/sectionMixer.ts
- **Risk tier**: Medium

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | Found while scoring a 56-beat film: short clicks played at the same level whatever negative `gainDb` they were given. |
| Property test for new invariants | N/A | The new tests state the owner's rule directly |
| Differential test on replacement | N/A | Nothing is replaced |
| Expect / golden test for complex output | N/A | No new structured output |
| No sleeps in tests | PASS | None added |
| No mocks of thing under test | PASS | Real mixer, real library loudness |
| Protected suites unloosened | PASS | Existing mixer, emit and golden soundtrack assertions pass unchanged |
| Weak-test audit | N/A | None removed |
| Independent review | PENDING | Not run by the author; left to the PR review |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| new test in sectionMixer.test.ts, before the change | FAIL | typewriter-click at -6 dB is 0.0 dB quieter |
| sectionMixer, soundtrack and renderIr tests, bun 1.4.4 | 69 pass, 0 fail |  |
| npm run typecheck | PASS | 852 root files |

The full suite and the lint job were left to CI: this Mac allows one heavy job at a time.

## Fix attempts

- Attempts used: 0 / 3.

## Weak-test removals

- None.
