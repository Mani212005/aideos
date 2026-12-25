<!-- File Description: Verification evidence log for the look plan and its brief (first part of the briefs change). -->

# Verification Evidence: one look brief, and a look check that refuses only what cannot be built

- **Date**: 2026-12-26
- **Branch / PR**: soul/look, on feat/channel-rules (#503)
- **Scope**: Feature Map row "Studio Look": `backend/lookPlan/`, `backend/schemaText.ts`, `backend/characters/library.ts`, `docs/DIRECTOR_GUIDE.md`
- **Risk tier**: Medium

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PENDING | The journeys run in CI, not on this Mac |
| Property test for new invariants | N/A | No new pure math or parser |
| Differential test on replacement | N/A | The brief is new text, not a port |
| Expect / golden test for complex output | N/A | No golden covers the brief |
| No sleeps in tests | PASS | None added |
| No mocks of thing under test | PASS | The brief and the check run for real, also through MCP |
| Protected suites unloosened | PASS | Look rules that forced one taste are gone by the owner's decision of 2026-12-25, listed under Test changes in the PR |
| Weak-test audit | N/A | None removed as weak |
| Independent review | PENDING | A separate reviewer reads the PR before it merges |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `npm run typecheck` | PASS (exit 0) | 893 root files, no errors |
| `npx tsx scripts/check_headers.ts` | PASS (exit 0) | 1010 files |
| `npx eslint` on the files changed against main | FAIL | One error, `backend/vision/store.ts:74`, from the vision branch below this one. None in this change |
| `node --test` on the director, vision, channels, look plan, theme, MCP, direction contract and toolbox tests | PASS | 93 pass, 0 fail |

## Fix attempts

- Attempts used: 1 / 3 (the MCP test still looked for a heading of the old brief).

## Weak-test removals

- None.
