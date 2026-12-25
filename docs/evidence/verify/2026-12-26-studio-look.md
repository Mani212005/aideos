<!-- File Description: Verification evidence log for the pictures of the scenes in Look and the removal of its second Ask box. -->

# Verification Evidence: Look shows how each scene really looks, and has no second box to ask in

- **Date**: 2026-12-26
- **Branch / PR**: feat/studio-look
- **Scope**: Studio Look, `/api/preview/picture`, the Films home picture (same component)
- **Risk tier**: Medium (no film data changes)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PENDING | `studio_examples` and `studio_read_only`; they run on GitHub, this Mac was reserved |
| Property test for new invariants | N/A | |
| Differential test on replacement | N/A | |
| No sleeps in tests | PASS | |
| No mocks of thing under test | PASS | |
| Protected suites unloosened | PASS | The changed steps are listed in the PR under "Test changes" |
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
