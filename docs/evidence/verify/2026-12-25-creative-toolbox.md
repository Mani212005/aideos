<!-- File Description: Verification evidence log for the creative toolbox (one list of every creative tool). -->

# Verification Evidence: the creative toolbox

- **Date**: 2026-12-25
- **Branch / PR**: feat/toolbox
- **Scope**: `aideos toolbox`, MCP `aideos_toolbox`, and a card beside every creative tool. Feature Map row: Creative toolbox. No film, render or gate changes.
- **Risk tier**: Low

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `./bin/aideos toolbox`, `toolbox imagery`, `toolbox mk-126`, `toolbox captions --json`, `toolbox zzz` (exit 1 with the list of areas) |
| Property test for new invariants | N/A | The invariant runs over every real entry, not generated ones |
| Differential test on replacement | N/A | Nothing is replaced |
| Expect / golden test for complex output | N/A | The list changes with every new tool, so a frozen copy would only be updated by hand |
| No sleeps in tests | PASS | none |
| No mocks of thing under test | PASS | the test reads the real tables, lens folders, library and characters |
| Protected suites unloosened | PASS | none touched |
| Weak-test audit | N/A | none removed |
| Independent review | PASS | A separate agent checked every entry against the code: 24 wrong or misleading entries and 2 code defects, all corrected; 5 findings spot-checked by hand |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes |
| --- | --- | --- |
| `tsx scripts/runTests.ts backend/toolbox/toolbox.test.ts backend/cinema/lenses/lenses.test.ts backend/mcp/mcp.test.ts backend/design_language_palette.test.ts backend/aideosLauncher.test.ts` | PASS | |
| A new theme `velvet` added to the film schema, no card | refused | `tsc`: does not satisfy `Record<... "velvet", ToolCard>` |
| A new lens folder `clay`, not registered | refused | "the lens "clay" is not registered, so the toolbox does not list it" |
| A new card file nobody gathers | refused | "backend/toolbox/catalog.ts does not gather it" |
| headers, tests wired, eslint, `typecheck_tracked`, editor `tsc -b` | PASS | |

The short list is 10 KB.

## Fix attempts

- Attempts used: 1 / 3 (the palette guard refused a colour value written into an entry; the value was removed).

## Weak-test removals

- None.

## Not checked

- Whether each entry stays true as the code changes: only review can tell.
- `imagery/own-clip` was not taken through a real export, so its entry says so and is marked "by hand".
- The full unit suite and the journeys were left to CI.

## Follow-up, 2026-12-26 (branch feat/toolbox-ties)

Two gaps the reader of PR 492 found, and the size of the short list.

- Broke each new link on purpose, then restored it. A new music choice and a new renderer effect (a document field and a text track) stop `tsc` with the missing card. A style moved to another ground or palette changes "by hand" on the right cards without an edit.
- The short list went from 10,104 to 8,748 bytes. Every tool that lost its line is still named in it, except the songs and the 18 designed sounds, which were only counted before too.
- `toolbox`, `cli.expect`, `mcp`: 11 pass, 0 fail. `tsc`, editor `tsc -b`, eslint, headers: pass.
