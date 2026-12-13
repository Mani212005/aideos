<!-- File Description: Verification evidence log for the prompt pack MCP tool (aideos_prompt_pack). -->

# Verification Evidence: prompt pack MCP tool

- **Date**: 2026-12-13
- **Branch / PR**: fm/aideos-prompt-pack-mcp
- **Scope**: Agent Integration (MCP server) row of the Feature Map: `backend/promptPack/`, `backend/mcp/promptPackTools.ts`, `backend/pictures/policy.ts` (two rules exported, an optional rule filter on `promptProblems`)
- **Risk tier**: Low (read-only tool, pure text, no network, no writes)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `backend/mcp/promptPackTools.test.ts` drives the real MCP server with an in-memory client over a real film package (shots, design.json, blocking render, takes), in the full and the confined toolset |
| Property test for new invariants | N/A | The builder is deterministic text; determinism is asserted by building the same input twice |
| Differential test on replacement | N/A | Nothing replaced |
| Expect / golden test for complex output | PASS | `backend/promptPack/promptPack.test.ts` writes out the expected set, character and video prompts in full |
| No sleeps in tests | PASS | none added |
| No mocks of thing under test | PASS | real builder, real loader, real MCP server |
| Protected suites unloosened | PASS | no assertion, tolerance, timeout or golden touched |
| Weak-test audit | N/A | none removed |
| Independent review | PENDING | the no-mistakes pipeline reviews the PR |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/runTests.ts backend/promptPack/promptPack.test.ts backend/mcp/promptPackTools.test.ts backend/mcp/mcp.test.ts backend/pictures/cache.test.ts backend/pictures/cli.test.ts` | PASS | 10 + 3 new tests and the existing MCP and pictures tests |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/ci.ts static` | PASS except eslint | file headers, tests wired, tsc, editor build, oxlint, ruff pass; eslint cannot start in this checkout (`eslint-plugin-react-hooks` is not installed, an environment gap that does not depend on this change) |

## Fix attempts

- Attempts used: 0 / 3 (one test regex was fixed in my own test on the first run).

## Weak-test removals

- None.

## Artifacts and links

- docs/PROMPT_PACK.md
