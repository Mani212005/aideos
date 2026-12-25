<!-- File Description: Verification record for the guarded film write: no writer overwrites a film that changed since it was read. -->
# 2026-12-25: No writer silently erases another's edit

- **Branch / PR**: fm/guarded-film-write
- **Scope**: Feature Map rows "Two writers on one film" (new), Studio Cut / Edit, Agent Integration, production pipeline, all-check
- **Risk tier**: Medium. Every write of a film goes through the changed function.

## The fault, reproduced first

`backend/journeys/film_clash.journey.ts` on plain main `a569f578`, with the real MCP edit tool and the real Studio server on a scratch copy of hello-scene:

| Journey | Plain main | This branch |
| --- | --- | --- |
| The owner saves a new title and a new line while the agent plans a colour change | FAIL: the title is "Hello Scene" again | PASS: both edits are kept, the agent is told |
| The owner changes the same colour, or the length of a shot under a planned cut | FAIL: the agent's colour replaces the owner's | PASS: refused in plain words, the owner's version stays |
| A Studio save based on an older film | PASS (it had no test) | PASS |

## Checks run

| Check | Result |
| --- | --- |
| Four processes changing one film at once, 30 changes each | 114 of 120 landed and are on disk, 6 were refused with a message, none was lost |
| A process that writes the film in a loop, killed hard 12 times | `film.json` was whole every time; the next write works |
| 36 test files around the changed writers, each run alone | Pass, apart from the one below |
| `backend/pipeline/pipeline.test.ts` | 52 pass |
| `backend/captionPlacement.test.ts` | 40 pass, 1 fails: "review phrase measurement matches rendered word widths". Plain main fails the same way on this Mac (Node 22.18); #486 fixes it |
| A write by another process while the Studio server runs | The Studio's change stream reports it after 0.15 s, so the swap by rename is seen |
| `backend/journeys/j3_studio_edit.journey.ts` | Not finished on this Mac: it needs the native preview binary, which is not built here. GitHub builds it and runs the journey |
| `ci.ts static` | Pass |
| The lint rule on a probe file | It reports a `film.json` path in a string and in a template, and leaves a message that mentions film.json alone |
| A listed file that no longer names film.json | The lint run stops and names it |

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | Real MCP tool, real Studio server |
| Property / concurrency check | PASS | The four-process run above, by hand |
| Differential test on replacement | PASS | The same journey on plain main and on this branch |
| No sleeps in tests | PASS | The owner's save runs inside the planner's answer |
| No mocks of the thing under test | PASS | Only the language model's answer is fixed |
| Protected suites unloosened | PASS | No assertion, tolerance or timeout changed |
| Weak-test audit | N/A | None removed |
| Fix attempts | 1 of 3 | |
| Independent review | PENDING | The author worked alone |
| Evidence log written | PASS | this file |

## Not covered

- A design rebuild starts from `design/base-film.json`. It puts back the title and the shot texts of that film even when it starts from the newest one, so Studio edits made before a rebuild are still dropped. Shown by hand on this branch; it has another cause and needs its own decision.
- An agent that edits `film.json` in a text editor does not pass the store. The hand-edit check still finds such a change afterwards.
