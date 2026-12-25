<!-- File Description: Verification evidence log for free grounds and typefaces (a new film stands on any chosen ground, and artwork uses every typeface that ships). -->

# Verification Evidence: free grounds and typefaces

- **Date**: 2026-12-26
- **Branch / PR**: feat/free-grounds-fonts (on top of soul/prompts)
- **Scope**: the ground rule for films with settings of their own, the typeface rule, the font files an export brings along, the refusal list `aideos design build` prints. Feature Map row: Review Gates, Design Check & All-Check.
- **Risk tier**: High (it decides what an export is refused for)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | See "Films made" |
| Property test for new invariants | N/A | A closed set of cases |
| Differential test on replacement | PASS | The older-film branch keeps its tests unchanged; a film started before is refused for a flat ground as it was |
| Expect / golden test for complex output | PASS | `backend/renderIr/emit.test.ts` pins the font files of an export |
| No sleeps in tests | PASS | none |
| No mocks of thing under test | PASS | real artwork files, real rules |
| Protected suites unloosened | PASS | no existing assertion changed |
| Weak-test audit | N/A | none removed |
| Independent review | PASS | Two rounds by separate agents; see below |
| Evidence log written | PASS | this file |

## Films made

One scratch film of 13 seconds, built with `aideos design build` from a fresh copy each time.

| Ground | Result |
| --- | --- |
| a flat pale sheet, words in Source Serif 4 | passes; stills of both formats looked at: ground and italic serif are drawn |
| none | written, with the warning that nobody chose a ground and how to choose one |
| a rectangle with opacity 0 | written, with the warning that the ground paints nothing |
| flat sheet, `font-style="italic"` on the words | refused, "Leave it out: Source Serif 4 is italic by itself" |

Seen on the stills: the strip under the picture keeps the theme's colour, so a pale ground on the dark theme gets a black strip. With `paper-white` the strip is light. The card and the design brief now say so.

Not run here: a whole rendered video, a Cinema film and a Studio session.

## Commands run and results

| Command | Result | Notes |
| --- | --- | --- |
| deliveryGround, deliveryGate, renderIr/emit, toolbox, designer, exportGate/gate, channel rules, designCheck, pictures, cli.expect | 104 pass, 0 fail | on the final code |
| `tsc`, editor `tsc -b`, eslint | PASS | |

Whole suites run on CI.

After this table the rule about reasons was added. Its run, on the final code: the same areas plus vision and MCP, 86 pass, 0 fail;
`tsc`, editor `tsc -b` and eslint PASS. The same scratch film, built with the real command:

| Who chose the flat ground | Result |
| --- | --- |
| an agent, no reason | passes with the advice to write one line as `why` |
| an agent, with `why` | passes, nothing said |
| the owner (`background: plain`), flat sheet or no artwork at all | passes, nothing said; the brief says "The owner asked for a plain ground" |
| the owner, but the artwork paints nothing | the build warns that delivery refuses it |

`aideos vision <film> --ground plain` saves the wish and shows it with the answers. `aideos channel rule <slug> ground "..." --set
background=plain` saves the rule, and `background=blue` is refused with the two words it accepts.

## Review findings

Fixed: the default theme and an empty ground passed; `background: "textured"` was ignored; a film that only listed the serif
as a fallback shipped its font file; root attributes of an SVG were judged although the renderer ignores them; the brief
stated the new rule to older films; the build warned about the long cut only and never about the ground; a shape with a
`<title>` and stacked see-through sheets were refused; older texts still asked every film for texture.

Left open, on purpose:
- The empty-ground check draws shapes. It does not read percent opacity, a colour with alpha, `display: none` inside `style`, or a gradient of clear stops. The pictures the owner approves show such a ground.
- An owner who picks only an accent on the default theme counts as having chosen the theme: the film stores one mark for both.
- The CSS shorthand `font:` is drawn in Geist without a word (older gap).

## Fix attempts

- Attempts used: 1 / 3.

## Weak-test removals

- None.
