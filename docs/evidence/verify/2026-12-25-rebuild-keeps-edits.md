<!-- File Description: Verification record for keeping edits to a film through a design rebuild and a pipeline rerun, and for writing a film's copies inside the lock. -->
# 2026-12-25: A rebuild and a rerun keep what was edited

- **Branch / PR**: fm/rebuild-keeps-owner
- **Scope**: Feature Map row "Two writers on one film", design build, production pipeline
- **Risk tier**: High. Every design build and every rerun of a film goes through the changed code.

## The faults, reproduced first

| Case | Before | After |
| --- | --- | --- |
| The owner changes the title, a line and a heading in the Studio, then the agent builds a new design (real Studio server, real MCP tools) | The title and the texts go back to the old ones, the build says PASS | All three stay, the design is in, the agent is told what was kept |
| The agent's design changes the scene the owner changed | The owner's heading is replaced, the build says PASS | Refused: the message names the scene and shows both versions, `film.json` is untouched |
| The owner saves a title, then the pipeline runs again; the owner saves a line while it runs | The run stops because of the second save; without it the title was overwritten | Both stay |
| A new script changes the line the owner edited | The owner's line is replaced without a word | The run stops with both versions in the message, `film.json` is untouched |
| A second writer saves right after the first one's film was swapped in | The shadow copy names the first film, `film.json` holds the second | The second writer waits: all copies name the film on disk |

The rows were run on this Mac with the new tests, on the code before the change and on this branch. The last row puts only the old order of the writes back.

## Checks run

| Check | Result |
| --- | --- |
| `backend/journeys/film_clash.journey.ts` | 6 pass before the last fix below, and the lock journey on its own |
| The two rerun tests in `backend/pipeline/pipeline.test.ts` | Pass |
| Full related tests, type check, static checks, all journeys | On GitHub only: this Mac was kept quiet for the owner |

One existing test found a fault during the work: a scene split in the Studio made the next rebuild refuse (`captionPlacement.test.ts`, "design rebuild keeps locked and unlocked owner placements"). The build copied split scenes into its own film, so a split looked like a change made by both sides. The build no longer does that.

## Together with cutting on the beat (#482)

A cut that AIDeos moved to the beat is not an edit. Without that rule a rerun with new scene times was refused for a film with the option on. The rule holds for a cut moved by a production run and for one moved by `aideos beat`.

| `backend/beatTiming/beatTiming.test.ts`, new cases | Fails without |
| --- | --- |
| A film with cuts on the beat and a title from the owner gets new scene times from the script; the title stays | taking the moved cuts out before the comparison, and out of the record of the film without edits (each tried alone) |
| `aideos beat on` while somebody saves a title: both stay; a line in a moved scene: refused, the line stays | working the change out again on the newest film |
| The Short that follows the beat was changed meanwhile: it stays | the comparison before the write |

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | Real Studio server, real MCP tools, real pipeline run up to assembly |
| Property test for new invariants | NOT ADDED | The owner adds tests on request only |
| Differential test on replacement | PASS | The new tests on the old code, table above |
| No sleeps in tests | PASS | The second save starts inside the first one's write or the stage's own start event |
| Protected suites unloosened | PASS | No assertion, tolerance or timeout changed |
| Weak-test audit | N/A | None removed |
| Independent review | PENDING | The author worked alone |
| Evidence log written | PASS | this file |

## Not covered

- The Short is made again from its cut. An edit made to the Short alone is not compared with anything.
- A film built before this change has no record of the film without edits. Titles, lines and timing are still kept there. What a scene shows cannot be told from the old design: the new design replaces it, the message lists the scenes, and the film as it was is kept in `design/before-rebuild.json`.
- A clash found after a rerun has already compiled the script leaves the film without its artwork until the design is built again. The edits are in it.
