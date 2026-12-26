<!-- File Description: Verification evidence log for the front page at the address of the hosted Studio. -->

# Verification Evidence: front page

- **Date**: 2026-12-27
- **Branch / PR**: fm/front-page
- **Scope**: new `editor/front`, its Vite config, the hosted layout (front page at `/`, Studio at `/studio/`), the checks that cover them. The local Studio is unchanged.
- **Risk tier**: Medium: the next deployment changes the live address. A merge alone deploys nothing until the Cloudflare repository secrets exist.

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | The built site ran in the Cloudflare Worker (`wrangler dev`) with headless Chrome: 1440x900, 1280x720 and 390x844, day and night, reduced motion, and without 3D graphics. |
| Property test for new invariants | N/A | No new pure logic. |
| Differential test on replacement | PASS | Screenshots at 15 scroll stops, compared by eye with the approved prototype. |
| Expect / golden test for complex output | N/A | No goldens touched. |
| No sleeps in tests | N/A | No tests added. |
| Protected suites unloosened | PASS | No test changed. |
| Evidence log written | PASS | This file. |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| `npm run lint` | PASS after fixes | First run: one header and two unused exports, fixed. shellcheck and actionlint are not installed on this Mac; GitHub runs them. |
| Worker addresses | PASS | `/` and `/hello` front page; `/studio` to `/studio/`; `/studio/abc` Studio; `/assets/x.js` 404; `/api/health` from the backend. |
| Old Studio bookmarks | PASS | `/#cut` and `/?film=hello-scene#voice-booth` open the Studio; `/#agents` stays on the front page. |
| Keyboard | PASS | Tab reaches every link and button; Skip, film strip, Escape, Copy and the night button work. |
| Slow network (about 0.7 MB a second) | PASS after a fix | The first build showed blank paper with pale words while loading. Now the headline stands in dark ink and turns pale as the paint arrives. |
| Smoothness | PASS | About 60 frames a second at every size; no sideways scrolling. |

Not tested: Safari, a real phone, a screen reader.

## Fix attempts

- Attempts used: 2 / 3.
