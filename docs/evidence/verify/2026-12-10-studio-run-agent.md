<!-- File Description: Verification evidence log for the studio-run agent that replaces the agent link (MCP rework PR1). -->

# Verification Evidence: the studio runs your coding agent; the agent link is removed

- **Date**: 2026-12-10
- **Branch / PR**: `fm/aideos-mcp-rework`
- **Scope**: Feature Map rows "Agent Integration (MCP server, Agent Bridge, studio-run agent)" and "Hosted Studio Deployment & Owner Auth" (API guard). New `backend/agentRun/`. Changed: dispatcher, API guard, Agent sheet, Look Ask, `editor/vite.config.ts`. Deleted: `backend/agentLink/`, `scripts/aideos-connect.mjs`, the owner key.
- **Risk tier**: Medium (it replaces a user-facing connection flow; no render or output change)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | Local studio in Chrome: Agent sheet, choose Claude Code (model haiku), Look stage "Design with agent". A real `claude -p` run started at once, made 30+ aideos tool calls through the tokenless `/api/mcp`, and finished in about 3 min. The sheet showed the result and the activity. A studio opened by its network address now explains where to open it, instead of failing with "Origin is not allowed". |
| Property test for new invariants | N/A | No new pure math, parser or layout invariant. The runner is process orchestration, tested with real stand-in processes. |
| Differential test on replacement | N/A | This is a different design, not a port: pairing, tokens and long polling are removed rather than reimplemented. The per-agent confinement flags carried over from the connector are asserted directly. |
| Expect / golden test for complex output | N/A | No new complex structured output. |
| No sleeps in tests | PASS | Runner tests wait on `whenIdle()` and process exit; no fixed delays. |
| No mocks of thing under test | PASS | The real runner spawns stand-in agent programs on a temporary PATH with the real command lines. Those programs call the real MCP endpoint on a loopback HTTP server. |
| Protected suites unloosened | PASS | No assertion, tolerance, timeout or golden loosened. |
| Weak-test audit | PASS | Removals and replacements are listed below. |
| Independent review | PENDING | The no-mistakes pipeline reviews this change. |
| Evidence log written | PASS | This file. |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/runTests.ts backend/agentRun/agentRun.test.ts` | PASS (11/11) | Stand-in claude, agy and opencode programs; the real MCP endpoint |
| Same runner over autoPrompt, motionRequests, buildRecord, agent_script_rules, mcp, agentBridge, canvasLoop, agentRun | PASS (71/71) | |
| Same runner over agentRun, traceBus, canvasLoop, agentBridge after the trace step fix | PASS (45/45) | |
| Same runner over `backend/studioApiGuard.test.ts` (live studio server) | PASS (6/6) | `/api/agent` and `/api/mcp` against a real editor server |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/ci.ts static` | PASS (exit 0) | eslint, root tsc, oxlint, editor build (`tsc -b` and vite) |
| Full `backend/**` and `scripts/**` suite | INCOMPLETE (stopped at the 50 min timeout, 1,035 tests run) | Three failures, none in touched code: `assets.test.ts` undecodable message (this host's ffprobe), `agyProcess.test.ts` convergence under load, `pipeline.test.ts` ffprobe `ETIMEDOUT` under load. The disk briefly filled from other lanes during the first attempt. |

## Fix attempts

- `aideosLauncher.test.ts` "top-level help lists every real command": the list still held `connect`, a deleted command. The command was removed from the list (1/3).

## Test changes

- `backend/agentLink/agentLink.test.ts`: removed. It covered pairing, tokens, restarts, heartbeats and the connector, all deleted. Its real contracts moved to `backend/agentRun/agentRun.test.ts`: confinement flags, failure hints, the prompt mapping and the design file rules.
- `backend/agentBridge/autoPrompt.test.ts`: removed "a linked-agent task that never settles ...". It drove the deleted link channel. The same reuse-window rule is still covered by "a claimed-then-crashed task ...".
- `backend/agentBridge/traceBus.test.ts`: replaced "TaskQueue lifecycle events record steps". That test re-implemented the production listener inside the test. The new test drives the real `taskQueue` and checks one step per task that follows its lifecycle.
- `backend/studioApiGuard.test.ts`: dropped the pairing and claim cases for the removed routes. Added guard cases for the new `/api/agent` writes, and a live-server check: a local page reads and changes the agent, a foreign page cannot, and `/api/mcp` serves an agent process but refuses a browser page.
- `backend/aideosLauncher.test.ts`: `connect` is no longer a command, so it left the help list.
- `backend/agent_script_rules.test.ts`, `backend/designSpec/motionRequests.test.ts`, `backend/designSpec/buildRecord.test.ts`: renamed the channel (`agent_link` to `agent_run`) and the prompt helper.

## Weak-test removals

- `backend/agentBridge/traceBus.test.ts` "TaskQueue lifecycle events record steps on the unified trace bus": it re-implemented the production listener in the test, so it never exercised the real one. Replaced with a stronger test.

## Artifacts and links

- Critique and design: `data/aideos-mcp-rework/design.md` (Firstmate data dir).
- Reproduction and after screenshots and transcripts: `data/aideos-mcp-rework/repro/`.
