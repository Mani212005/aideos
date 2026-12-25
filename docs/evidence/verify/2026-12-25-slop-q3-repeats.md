<!-- File Description: Verification evidence log for the third slop-audit removal: repeated helpers and guards that cannot fire. -->

# Verification Evidence: merge repeated helpers and drop guards that cannot fire (slop audit, batch q3)

- **Date**: 2026-12-25
- **Branch / PR**: slop/q3-repeats
- **Scope**: design check SVG geometry, spline segment search, SVG document cache, typecheck script, five test files.
- **Risk tier**: Low

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PENDING | GitHub runs the journeys on the PR. Not run on the Mac: the owner asked for no builds, tests or type checks there while the disk is almost full. |
| Property test for new invariants | N/A | No new invariant. |
| Differential test on replacement | N/A | The merged copies were compared line by line; the statements moved unchanged. |
| Expect / golden test for complex output | PENDING | The committed goldens run in GitHub and must stay unchanged. |
| No sleeps in tests | PASS | None added. |
| No mocks of thing under test | PASS | None added. |
| Protected suites unloosened | PASS | No tolerance, timeout or golden changed. `scripts/ci.test.ts` is stricter: it now fails when no growing backoff is found. |
| Weak-test audit | N/A | No test removed. |
| Independent review | PASS | Each item was found by one agent and defended by a second that tried to show it is needed; a third agent made the edits and the audit lead read the whole diff. |
| Evidence log written | PASS | This file. |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `git grep` for every removed name | PASS | No caller left. |
| `git diff --check` | PASS (exit 0) | No whitespace errors. |
| GitHub checks | PENDING | Lint, types, unit tests, native tests and journeys run on the PR. |

## Fix attempts

- Attempts used: 0 / 3.
