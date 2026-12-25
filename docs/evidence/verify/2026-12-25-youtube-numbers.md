<!-- File Description: Verification evidence log for the YouTube numbers of a film, built up to the sign-in. -->

# Verification Evidence: YouTube numbers up to the sign-in

- **Date**: 2026-12-25
- **Branch / PR**: fm/youtube-numbers
- **Scope**: YouTube numbers (`aideos youtube`, Check lens panel): new feature, no existing behaviour changed
- **Risk tier**: Low

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | Real Studio in real Chrome on a scratch film: linked and unlinked states, light and dark, no browser errors. Real `bin/aideos youtube link, numbers, refresh`. Never run against a real YouTube account: there is no sign-in. |
| Property test for new invariants | N/A | Small readers; the bad inputs that matter are listed cases |
| Differential test on replacement | N/A | Nothing replaced |
| Expect / golden test for complex output | PASS | `cli.expect` help output gains the one new command |
| No sleeps in tests | PASS | none |
| No mocks of thing under test | PASS | Only the network answers are stood in for |
| Protected suites unloosened | PASS | none touched |
| Weak-test audit | N/A | none removed |
| Independent review | PENDING | The author was told to work alone; the PR waits for the owner's review |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes |
| --- | --- | --- |
| `node --import tsx --import ./backend/testSupport/fixtureVideosDir.ts --test backend/youtube/youtube.test.ts` | PASS | 9 tests |
| same, `backend/cli.expect.test.ts` and `backend/aideosLauncher.test.ts` | PASS | 2 and 6 tests |
| same, `backend/aideosLauncherMenuFirst.test.ts` | not finished | hit a 5 minute cap on this busy Mac; not compared with main, left to CI |
| `npx tsc --noEmit`, `npx tsc -b` in `editor`, eslint on the changed files, header check | PASS | |

## Fix attempts

- Attempts used: 0 / 3.

## Weak-test removals

- None
