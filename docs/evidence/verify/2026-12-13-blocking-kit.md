<!-- File Description: Verification evidence log for the blocking kit (aideos blocking check|render and the aideos_blocking_* MCP tools). -->

# Verification Evidence: Blocking kit for the connected agent's own image tool

- **Date**: 2026-12-13
- **Branch / PR**: fm/aideos-blocking-kit (PR opened by the no-mistakes pipeline)
- **Scope**: new `backend/blocking/`, `backend/mcp/blockingTools.ts`, CLI and `bin/aideos` wiring, `docs/BLOCKING.md`; Feature Map row "Blocking kit" (Agent Integration and Picture Layer rows untouched)
- **Risk tier**: Low (new opt-in command and two new MCP tools; no existing renderer, stage or pipeline code changed)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `bin/aideos blocking check` and `blocking render` run from another directory against a throwaway videos dir; `blockingMcp.test.ts` calls both tools over the MCP transport and renders in real headless Chrome |
| Property test for new invariants | N/A | The invariants are deterministic rules with fixed examples (keyframe order, ids, frame budget); no generator-based invariant was added |
| Differential test on replacement | N/A | Nothing replaced; the scout prototype was only the starting point |
| Expect / golden test for complex output | PASS | The canonical scene hash is pinned; the pixels are asserted equal across two renders (same output hash), not pinned to a golden, because software WebGL output can differ between machines |
| No sleeps in tests | PASS | none added |
| No mocks of thing under test | PASS | the real validator, camera solver, three.js page and Chrome run; nothing is injected |
| Protected suites unloosened | PASS | no existing test, golden or tolerance touched |
| Weak-test audit | N/A | no removals |
| Independent review | PENDING | the no-mistakes pipeline reviews the diff |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/runTests.ts backend/blocking/blocking.test.ts backend/blocking/blockingMcp.test.ts backend/mcp/mcp.test.ts backend/agent_script_rules.test.ts` | PASS (exit 0) | 22 tests, 0 failed, 0 skipped |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/ci.ts static` | PASS (exit 0) | headers, test wiring, eslint, tsc, editor build (it caught an extensionless dynamic import and the DOM page imported by a Node file; both fixed), ruff |
| `bin/aideos blocking render docs/evidence/blocking/palace-hall.json --film <film>` | PASS (exit 0) | `docs/evidence/blocking/contact-sheet.png` |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/runTests.ts backend/blocking/blocking.test.ts backend/blocking/blockingMcp.test.ts backend/mcp/mcp.test.ts` (after review round 1) | PASS (exit 0) | 32 tests, 0 failed, 0 skipped; real headless Chrome renders |

## Fix attempts

- Attempts used: 1 / 3 for each of: the editor build rejecting `import("../blocking/render")` (esbuild is a development dependency, so it is now loaded lazily inside render.ts and the tool imports render.ts statically) and the editor build type-checking `page.ts` (shared types moved to `pageTypes.ts`).

## Review round 1 changes

- Removed by captain decision: the references-only mode (`--no-sequence`, the MCP `sequence` option), the `linear` camera easing and the per-keyframe `easing` field, and `referenceSec`. Every render now writes the reference frames and the PNG sequence; the reference is a copy of sequence frame 1 (t 0); camera moves are ease-out-expo only.
- A second render of the same scene is staged beside the content-hash folder and renamed into place, so it replaces the earlier render and never fails with ENOTEMPTY.
- New check: `fog.near` must be less than `fog.far`.
- The studio's confined toolset no longer tells the agent to open the reference PNGs (it has no file-read tool); both tools stay registered.
- The pinned fixture scene hash changed because the parsed scene no longer carries the `easing` and `referenceSec` defaults. `palace-hall.json` never set either field, and the render is unchanged (ease-out-expo was the default), so the contact sheet stays valid.

## Weak-test removals

- Dropped only assertions of removed behaviour: the linear-easing leg, the `referenceSec` default and range rule, the references-only render and the MCP `sequence` call. The three-keyframe test now checks both legs on ease-out-expo.

## Artifacts and links

- `docs/evidence/blocking/contact-sheet.png`, `docs/evidence/blocking/palace-hall.json`
