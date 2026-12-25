<!-- File Description: Verification evidence log for the design brief, the Cinema brief and the task prompts. -->

# Verification Evidence: briefs that hold everything a confined agent needs

- **Date**: 2026-12-26
- **Branch / PR**: soul/prompts, on soul/checks
- **Scope**: `backend/designSpec/brief.ts`, `backend/pipeline/cinema.ts` (`cinemaBrief`), `backend/lookPlan/brief.ts`, `backend/agentBridge/`, `backend/agentRun/prompt.ts`, `backend/scriptIntake.ts`, `backend/editPlanner/planner.ts`, `backend/reelCut/brief.ts`
- **Risk tier**: Medium

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `backend/cinema/production.test.ts` runs a Cinema film from brief to export. The journeys run in CI |
| Property test for new invariants | N/A | Text only |
| Differential test on replacement | N/A | New text, not a port |
| Expect / golden test for complex output | N/A | No golden covers these texts |
| No sleeps in tests | PASS | None added |
| No mocks of thing under test | PASS | The briefs are written and read for real, also through MCP |
| Protected suites unloosened | PASS | |
| Weak-test audit | N/A | None removed as weak |
| Independent review | PENDING | A separate reviewer reads the PR before it merges |
| Evidence log written | PASS | This file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `npm run typecheck` | PASS (exit 0) | 890 root files, no errors |
| `npx eslint` on the changed files, `check_headers` | PASS | |
| `node --test` agent bridge (one file at a time) | PASS | In parallel, two files share `.aideos_session.json` and one failed; the project's runner never runs them together |
| `node --test` agent run, design spec, script rules, theme | PASS but one | The Antigravity test compares `/var` with `/private/var` on a Mac. Fails the same without this change |
| `node --test` director, MCP, Cinema production, look plan, direction contract | PASS | 59 pass |
| `node --test` edit planner, reel cut | 71 pass, 1 fail | The Studio bundle test needs the editor's packages, which are not installed here. CI runs it |

## Fix attempts

- Attempts used: 1 / 3 (one designer test looked for a heading of the old brief).

## Weak-test removals

- None.
