<!-- File Description: Verification evidence log for the fourth slop-audit removal: unused options, unread values and checks that cannot fire. -->

# Verification Evidence: remove unused options, unread values and checks that cannot fire (slop audit, batch q4)

- **Date**: 2026-12-26
- **Branch / PR**: slop/q4-unused
- **Scope**: removals only, no behaviour change. Audio library, render farm cache, look evaluation, study, voice booth, native renderer sharing, test helpers.
- **Risk tier**: Low

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PENDING | GitHub runs the journeys on the PR. Not run on the Mac: the owner asked for no builds, tests or type checks there while the disk is almost full. |
| Property test for new invariants | N/A | No new invariant. |
| Differential test on replacement | N/A | Nothing is replaced. |
| Expect / golden test for complex output | PENDING | The committed goldens run in GitHub and must stay unchanged. |
| No sleeps in tests | PASS | None added. |
| No mocks of thing under test | PASS | None added. |
| Protected suites unloosened | PASS | No tolerance, timeout or golden changed. |
| Weak-test audit | PASS | One assertion in `backend/renderIr/emit.test.ts` is removed because the three above it assert the same. No test removed. |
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
