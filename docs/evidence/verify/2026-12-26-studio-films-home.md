<!-- File Description: Verification evidence log for opening a film from the Films home, its address, its picture and the names of its scenes. -->

# Verification Evidence: a film is found by its title and picture, and opens as a film

- **Date**: 2026-12-26
- **Branch / PR**: feat/studio-films-home
- **Scope**: Films home, project loading, Studio Cut / Edit (scene names, choosing a scene), `/api/preview/picture`
- **Risk tier**: Medium (no film data changes)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PENDING | New J3 journey; it runs on GitHub, this Mac was reserved |
| Property test for new invariants | N/A | |
| Differential test on replacement | N/A | |
| No sleeps in tests | PASS | |
| No mocks of thing under test | PASS | |
| Protected suites unloosened | PASS | Changed selectors and one new rule are listed in the PR under "Test changes" |
| Independent review | PENDING | Not done |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| Journeys, unit suites, `tsc`, eslint | PENDING | On GitHub |
| By eye in a browser | PENDING | Before merge |

## Fix attempts

- None.

## Weak-test removals

- None.
