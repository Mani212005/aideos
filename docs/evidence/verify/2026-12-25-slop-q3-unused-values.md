<!-- File Description: Verification evidence log for the third slop-audit removal: dead code, unused options and values nobody reads. -->

# Verification Evidence: remove dead code, unused options and unread values (slop audit, batch q3)

- **Date**: 2026-12-25
- **Branch / PR**: slop/q3-dead-code
- **Scope**: removals only, no behaviour change. Cinema sound and stage helpers, narration assembly and voice service client, render process, scene SVG helpers, video package loader.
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
| Protected suites unloosened | PASS | No tolerance, timeout or golden changed. Two assertions now reach the same code through a function that is still in use (see below). |
| Weak-test audit | N/A | No test removed. |
| Independent review | PASS | Each item was found by one agent and defended by a second that tried to show it is needed; a third agent made the edits and the audit lead read the whole diff and searched for leftover callers. |
| Evidence log written | PASS | This file. |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `git grep` for every removed name | PASS | The review found one leftover (a test fixture that writes `boxCount`), so that item was put back. |
| `git diff --check` | PASS (exit 0) | No whitespace errors. |
| GitHub checks | PENDING | Lint, types, unit tests, native tests and journeys run on the PR. |

## Test changes

- `backend/vcdClient.test.ts`: the hung voice discovery is now reached through `synthesizeWithVcd` without a voice id, because the test-only `listVcdVoices` is gone. The assertion is the same.
- `backend/scene/svgAnimation.test.ts`: the node is found with `doc.children.find`, because the test-only `findSvgNodeById` is gone. The assertions on the node are the same.
- `backend/preview/cinemaPreview.test.ts`: the fake response no longer records headers that no test read.

## Fix attempts

- Attempts used: 0 / 3.
