<!-- File Description: Verification evidence log for slice 2 of the user-assets feature (the rights record and gate). -->

# Verification Evidence: user assets, rights record and gate (slice 2)

- **Date**: 2026-12-06
- **Branch / PR**: fm/aideos-ua2-rights-gate (PR URL in the handoff)
- **Scope**: Feature Map row "User assets: rights record and gate" (new) and the slice 1 row (wording). Touched: `backend/assets/` (rights, rightsGate, rightsOutputs, cli, schema, limits), the design check (rule `rights`), `backend/renderJob.ts` (`checkRights`), `backend/farm/{submit,renderExecutor}.ts`, `bin/aideos`, docs.
- **Risk tier**: Medium (a new refusal in the render path and the farm submit path; no renderer, audio, camera, caption or font code touched; a film without user assets reads nothing from disk)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `rights.test.ts` runs the real CLI (`assets-add --rights`, `assets-rights`) and the real `createRenderJob` with stub renderer boundaries; also run by hand against a scratch videos directory: unknown and blocked refuse with the exact reason, own and green clear, hook-rights.json is derived |
| Property test for new invariants | PASS | `rights.test.ts` forAll over random declaration sequences: the head is the last state, asset.json copies it, an edit, removed line or swapped line before the last line is always found |
| Differential test on replacement | N/A | nothing replaced |
| Expect / golden test for complex output | PASS | the backend CLI help golden grew by the new `assets-rights` line and the `assets-add` description; the refusal texts are asserted exactly in `designCheck.test.ts` |
| No sleeps in tests | PASS | none introduced |
| No mocks of the thing under test | PASS | the real log, gate, design check and render job run; only the renderer, mastering and probe boundaries are stubbed in the render job test |
| Protected suites unloosened | PASS | no assertion, tolerance, timeout or golden loosened; no parity journey touched (no renderer change) |
| Weak-test audit | N/A | no test removed |
| Independent review | PENDING | no-mistakes pipeline |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/runTests.ts backend/assets/rights.test.ts` | PASS (7 of 7) | |
| `... backend/designCheck/designCheck.test.ts` | PASS (all, 5 new) | |
| `... renderJob, nativeRenderer, rendererSelection, exportJobs, remotionRenderer, exportEncodeProfile, assets, assets cli, review hook, farm tests` | PASS (126 of 126) | existing suites unchanged |
| `... backend/cli.expect.test.ts` (AIDEOS_UPDATE_EXPECT=1 once, then plain) | PASS | help golden +1 command line, +1 sentence |
| mutation: gate no longer refuses `unknown` | 4 tests FAIL | proves the tests catch a broken gate; reverted |
| `npm run lint` (scripts/ci.ts static) | PASS | eslint, tsc root, editor build, headers, tests wired |

## Fix attempts

- Attempts used: 0 / 3 (one test regex fixed while writing, not a product failure).

## Weak-test removals

None.

## Independent review

no-mistakes pipeline: pending.
