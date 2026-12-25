<!-- File Description: Verification evidence log for the checks that no longer force one taste. -->

# Verification Evidence: checks refuse mistakes, not styles

- **Date**: 2026-12-26
- **Branch / PR**: soul/checks, on soul/look
- **Scope**: Feature Map rows "Review Gates, Design Check & All-Check" and "User assets: rights record and gate": `backend/review/`, `backend/designCheck/`, `backend/pictures/`, `backend/assets/rightsOutputs.ts`
- **Risk tier**: High (review and design gates)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `stage_contracts` journey here; `aideos review` run by hand on two made videos. The other journeys run in CI |
| Property test for new invariants | N/A | No new pure math or parser |
| Differential test on replacement | N/A | Rules were removed, not ported |
| Expect / golden test for complex output | PENDING | `test_fixtures/expect/review/review-report.json` was edited by hand, because the FFmpeg on this Mac refuses the test's moving box. CI checks it |
| No sleeps in tests | PASS | None added |
| No mocks of thing under test | PASS | None added |
| Protected suites unloosened | PASS | Rules changed only by the owner's decisions of 2026-12-25. Each is listed under Test changes in the PR |
| Weak-test audit | N/A | None removed as weak |
| Independent review | PENDING | A separate reviewer reads the PR before it merges |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `npm run typecheck` | PASS (exit 0) | 890 root files, no errors |
| `npx eslint` on the changed files, `check_headers` | PASS | |
| `node --test backend/review/*.test.ts` | 86 pass, 5 fail | All 5 are FFmpeg on this Mac: no `drawtext`, and `drawbox` refuses a moving box |
| `aideos review` on a video that is blank from 9 to 12 s | Exit 1 expected | "No blank or broken frames" fails and names 9 s to 12.1 s |
| `aideos review` on a video that replaces its whole picture every 3 s | Gates pass | Still fails the pacing advice, which is no gate |
| `node --test` design check, direction contract, soundtrack | PASS | 64 pass |
| `node --test` assets, pictures, prompt pack | 73 pass, 1 fail | The failure is this Mac's FFmpeg refusing `-top 1` while making an interlaced clip |
| `node --test` design spec, stage timeline, all-check | PASS | 91 pass |
| `node --test` agent bridge, agent run, designer, script rules, theme | 103 pass, 1 fail | Antigravity test compares `/var` with `/private/var`. Fails the same without this change |
| `node --test` export gate, delivery, default soundtrack, reel cut | PASS | 61 pass |
| `stage_contracts` journey | PASS | 22 pass |

## Fix attempts

- Attempts used: 1 / 3 (one test still asked for a resting camera).

## Weak-test removals

- None.
