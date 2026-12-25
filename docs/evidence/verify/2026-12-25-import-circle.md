<!-- File Description: Verification record for breaking the one run-time import circle and for the check that keeps new ones out. -->
# 2026-12-25: No import circles

- **Branch / PR**: fm/import-circle
- **Scope**: design check, design build, review, export gate, CI static job. Code moves only, no rule changes
- **Risk tier**: Low

Ten production files loaded each other in a circle: `designCheck` -> `designSpec/compile` -> `designSpec/soundtrack` -> `review/source` -> `reelCut/keptLook` -> `reelCut/constraints` -> `reelCut/motion` -> `designCheck`. Three things that both sides need now lie below them:

| Moved | From | To |
| --- | --- | --- |
| `stagePerformances`, `stageContactFrames`, `PerformanceFacts` | `backend/review/source.ts` | `backend/stagePerformances.ts` (new) |
| `narrationTimingForFilm` | `backend/designSpec/compile.ts` | `backend/sceneKit/timing.ts` |
| `DEFAULT_BACKGROUND_FILE` | `backend/designSpec/compile.ts` | `backend/designSpec/spec.ts` |

## Checks run

| Check | Result |
| --- | --- |
| `scripts/check_import_circles.ts` before the move | Fails: one circle of 10 files, the same ones the architecture document names |
| The same after the move | Passes: 646 files, no circle |
| The same with an import from `sceneKit/timing.ts` to `designCheck.ts` put in on purpose | Fails and shows the way around |
| `npx tsc --noEmit`, eslint on the touched folders | Pass |
| All tests | On GitHub, the Mac is kept free for the owner |

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | N/A | No behaviour changes; the journeys run on GitHub |
| Property test, golden test | N/A | Code moves; the existing suites and goldens cover them |
| Protected suites unloosened | PASS | Three test files import from the new place, nothing else changed in them |
| Weak-test audit | N/A | None removed |
| Independent review | PENDING | The author worked alone |
| Evidence log written | PASS | this file |

## Not covered

The check reads imports that load with the file. An import made inside a function loads later and is not counted, so a circle through one is not reported.
