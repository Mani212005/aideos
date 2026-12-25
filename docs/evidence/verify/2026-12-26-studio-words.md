<!-- File Description: Verification evidence log for what the Words lens says about recorded lines and pronunciation marks. -->

# Verification Evidence: Words says what is true about the voice

- **Date**: 2026-12-26
- **Branch / PR**: feat/studio-words
- **Scope**: Studio Words, `/api/narration/<id>`, media files served to a HEAD request
- **Risk tier**: Medium (typing in a paragraph goes through a new function)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PENDING | On GitHub, this Mac was reserved |
| Cause found on the owner's film | PASS | All 56 lines are in the voice of the film; the lens called every one "needs recording" because it asked only about the voice chosen in the menu. A HEAD request for the voice file was answered with the web page, so no length was shown |
| Tests for the change | PENDING | Two in `backend/story_script.test.ts` |
| Protected suites unloosened | PASS | |
| Independent review | PENDING | Not done |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| Unit suites, journeys, `tsc`, eslint | PENDING | On GitHub |
| By eye in a browser | PENDING | Before merge |

## Fix attempts

- None.

## Weak-test removals

- None.
