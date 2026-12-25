<!-- File Description: Verification evidence log for the vision step (the owner is asked what a new film should be before anything is planned). -->

# Verification Evidence: the owner's vision comes first

- **Date**: 2026-12-25
- **Branch / PR**: feat/vision (on top of feat/toolbox)
- **Scope**: `aideos vision`, MCP `aideos_save_vision`, the questions in the Start box, the `needs_vision` stop, the answers in every brief, and the owner's voice answer held by each run. Feature Map row: The owner's vision.
- **Risk tier**: Medium (it stops new films in `runProduction`, `runDirector` and `aideos produce`)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `aideos film` on a new name stops with the 8 questions; `aideos vision` answered at a real terminal and with flags; the same run then goes on to the approval step; a film started in the Studio in headless Chrome saved its answers |
| Property test for new invariants | N/A | Eight fixed questions |
| Differential test on replacement | N/A | Nothing is replaced |
| Expect / golden test for complex output | PASS | The saved command help gains one line (`vision`) |
| No sleeps in tests | PASS | none |
| No mocks of thing under test | PASS | real store, real pipeline entry points |
| Protected suites unloosened | PASS | Journey J3 gains steps and assertions; nothing is relaxed |
| Weak-test audit | N/A | none removed |
| Independent review | PASS | A separate agent found 8 defects and 5 smaller points; see below |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes |
| --- | --- | --- |
| `backend/vision/vision.test.ts`, `filmApproval`, `mcp`, `toolbox`, `voiceBoothRoutes`, `cli.expect`, `aideosLauncher` | PASS | |
| `backend/pipeline/pipeline.test.ts` | PASS | 52 |
| designer, reelCut, agentBridge, agentRun, lookPlan, director, studioApiGuard | 174 pass, 1 fail | The failure is older than this change and Mac only: `agentRun.test.ts` compares `/var/...` with `/private/var/...` |
| `backend/journeys/j3_studio_edit.journey.ts` | 3 pass, 2 fail | The changed journey passes: Start stays closed until a channel and a voice are picked, and the answers are on disk. "Apply Edits on an AI edit plan" and "an edit made while the connection is down" timed out waiting for the native preview to draw on this Mac, where the native renderer is not built; neither uses the Start box, and CI decides them |
| `tsc`, editor `tsc -b`, eslint, headers, tests wired | PASS | |

## Review findings

Fixed: a run could put the computer voice over the owner's own recording; a channel's voice id went to another synthesizer;
the server model and the reel brief did not get the answers; a silent run passed although a voice was chosen; unclear
messages for a too long answer and a channel mismatch; form messages were not announced to screen readers.

Left open, on purpose:
- "No channel" is accepted, but the approval step still needs a channel, which the owner confirms there. The plan step replaces that approval.
- The Words screen still preselects "My voice". The owner sees it and presses the button.
- `aideos direct` finds a voice conflict only after it has drafted the screenplay.
- A film made only with `aideos produce --out` has no package, so running it again asks the questions once.

## Fix attempts

- Attempts used: 1 / 3.

## Weak-test removals

- None.
