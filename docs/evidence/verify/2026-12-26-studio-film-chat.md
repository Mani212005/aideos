<!-- File Description: Verification evidence log for the Studio's film chat. -->

# Verification Evidence: one place to talk to Claude in the Studio

- **Date**: 2026-12-26
- **Branch / PR**: feat/studio-ask-claude
- **Scope**: Film chat (new Feature Map row), Studio Cut / Edit (the AI box and its planner are removed), studio-run agent, MCP edit tools
- **Risk tier**: High (an agent changes films)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PENDING | J3 and J13 are rewritten for the panel and run on GitHub. By hand: the real Claude and headless Chrome, see below |
| Property test for new invariants | N/A | No new pure math or parser |
| Differential test on replacement | N/A | The planner is removed, not ported; the interpreter and validator are unchanged |
| Expect / golden test for complex output | N/A | No new rendered output |
| No sleeps in tests | PASS | The stand-in claude has two short waits of its own, to be caught while it works; the tests wait on state |
| No mocks of thing under test | PASS | Only the `claude` program is a stand-in; runner, endpoint, tools, store and film write are real |
| Protected suites unloosened | PASS | J3 and J13 check the replacement of the removed box; see Test changes in the PR |
| Weak-test audit | PASS | See removals |
| Independent review | PENDING | Not done; the author worked without a second agent |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `scripts/runTests.ts backend/studioChat/chat.test.ts` | PASS | 9 tests |
| `scripts/runTests.ts` on mcp, agentRun, traceBus, studioApiGuard, studioRequestLive | PASS | after the fixes below |
| `tsc --noEmit` (root, editor app, editor node), eslint on changed files, `check_tests_wired` | PASS | |
| Real Claude, copy of a 56-scene film, "Make the fish 20 percent bigger here" | PASS | It said that this needs a rebuild, changed nothing, and offered the fish everywhere |
| Real Claude, "Yes, bigger everywhere is fine" | PASS | 17 s; only `fish.svg` differs, `film.json` is byte for byte the same, `chapterRail` stays off |
| Headless Chrome, light and dark, 1440 x 900 | PASS | Undo, Stop, an added picture, ready answers, pointing at a spot; no console errors |

## Fix attempts

- The change card named more than was changed (defaults and places written out by the first save): fixed in `changes.ts`, 2 of 3 attempts.
- An Undo of an older drawing change would have taken a newer one with it: found by reading, fixed, and covered by a test.

## Weak-test removals

- `backend/editPlanner/planner.test.ts`: its subject, the server-side planner with a model key, is gone.
