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
| A design rebuild with the option on: the owner's title and heading, the new design and the cuts on the beat are all in the film (2026-12-26) | not tried yet |
| `aideos beat on` while somebody saves a title: both stay; a line in a moved scene: refused, the line stays | working the change out again on the newest film |
| The Short that follows the beat was changed meanwhile: it stays | the comparison before the write |

## Trial on copies of two of the owner's films (2026-12-26)

One film from October (43 scenes) and one from November (25 scenes), copied outside the library. Each copy got five edits: the title, one line, one heading, a cut of 2 s, and one change of what a scene shows. No render, no voice service, network blocked.

| Case | Title | Line | Heading | Cut | What a scene shows |
| --- | --- | --- | --- | --- | --- |
| Rebuild of a film that has its record | stayed | stayed | stayed | stayed | stayed |
| The same, and the design changes another scene | stayed | stayed | stayed | stayed | stayed |
| The same, and the design changes that heading | stayed | stayed | stopped, scene named | stayed | stayed |
| First rebuild of an old film, with the cut | stopped as a whole: the cut is named, nothing written | | | | |
| First rebuild of an old film, without a cut | stayed | stayed | replaced and named | - | replaced and named |
| Rerun, same script, film has its record (November film) | stayed | stayed | stayed | stayed | stayed |
| Rerun, same script, old film (November film) | stayed | stayed | replaced and named | stayed | replaced and named |
| Rerun, the script changes the same line (November film) | stopped as a whole: the line is named with both versions, nothing written | | | | |

For each first rebuild, everything that differs between the film before and after was listed: only named parts changed (and the version stamp of the audio library).

Four faults came out of it, all fixed here:

- The camera moves, the artwork and the layout of an old film were replaced without being named. Now everything is named.
- A rerun of a film with chosen music was refused after a cut, because AIDeos measures the narration again on each save and took its own measurement for an edit.
- The first rebuild of an old film with music in its design was always refused, because of the version stamp of the audio library and the loudness of the mix.
- (Found by another worker.) A film made again after its folder was deleted stopped with "no such file ... before-rebuild.json", because its generated copy still existed.

What the copies needed first: neither film passes today's design check, edited or not, so a rebuild of the real ones is refused and writes nothing. The October copy got slow camera moves, the November copy was built without its look plan and with the setting that allows another narrator. The October film's script no longer compiles under today's rules, so its reruns stopped before anything was written.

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
- A film built before this change has no record of the film without edits. Titles, lines, timing and the loudness of the mix are still kept there. What a design writes cannot be told from an edit: the new design replaces it, the message names it, and the film as it was is kept in `design/before-rebuild.json`.
- After a cut in the Studio, a rebuild with new artwork is refused as long as the cut is there, because the artwork is timed to the film before the cut. The message says what to do: undo the cut in the Studio, build again, and then make the cut once more. Texts of the design still go in. Moving new artwork along with the cut is a follow-up.
- A clash found after a rerun has already compiled the script leaves the film without its artwork until the design is built again. The edits are in it.
