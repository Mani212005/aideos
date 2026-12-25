<!-- File Description: Verification record for the caption width parity test on Node versions where tsx cannot reload a module by its query. -->
# 2026-12-25: Caption width parity test on older Node

- **Branch / PR**: fm/caption-parity-fresh-module
- **Scope**: `backend/captionPlacement.test.ts`, test "review phrase measurement matches rendered word widths". No product code.
- **Risk tier**: Low

## Cause

The test measures the same words twice, once async and once sync, and imports the module again with `?independent=<time>` so the second measurement starts with an empty cache. tsx 4.23.1 honours such a query only from Node 22.22.3 (24.11.1, 25.1.0) on. On an older Node the import returns the module already in the require cache. GitHub runs this file with Bun, which honours the query, so it only failed on this Mac (Node 22.18.0).

## Change

The test removes the module from the require cache before it imports it again. Every assertion is as it was.

## Checks run

| Check | Result |
| --- | --- |
| The file on plain main `e8d84edd`, Node 22.18.0 | 40 pass, 1 fails |
| The file with the change, Node 22.18.0 | 41 pass |
| `ci.ts static` | Pass |

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | N/A | Test only |
| Property / differential / golden test | N/A | No new logic |
| No sleeps, no mocks of the thing under test | PASS | Both measurements are real |
| Protected suites unloosened | PASS | No assertion, tolerance or timeout changed |
| Weak-test audit | N/A | None removed |
| Fix attempts | 1 of 3 | |
| Independent review | PENDING | The author worked alone |
| Evidence log written | PASS | this file |
