<!-- File Description: Verification evidence log for the one-page Studio: chat, film and a calm timeline, edited by comments. -->

# Verification Evidence: the Studio on one page

- **Date**: 2026-12-27
- **Branch**: feat/studio-one-page
- **Scope**: the Studio's shell, films page, film page, chat and comments; comments on a marked part of the film and words sent beside comments (`backend/studioChat/`).
- **Risk tier**: Medium: it changes what the owner sees first and how a film is edited. The film format, the renderer and the exports are untouched.

## Commands run and results

All on the branch rebased onto main at e53be76c, with the renderer rebuilt, unless noted.

| Command | Result | Notes |
| --- | --- | --- |
| `npm run lint` | PASS | shellcheck and actionlint are not installed on this Mac; GitHub runs them. |
| Unit tests of `backend/studioChat`, `backend/team`, `backend/journeys` and `scripts` | PASS | 229 of 229. |
| `npm test` (whole suite, on the earlier base 51695830) | 5 FAILED of 2015 | One was this change (the unused-code count, fixed). The other four are in code this change does not touch, see below. |
| 11 Studio journeys | PASS | film_comments, j3_studio_edit, studio_read_only, connect_makers, voice_booth_keep_narration, studio_examples, chat_spoken_words, j13_caption_placement, film_clash, j15_legacy_sfx_preview, own_voice. |
| `scripts/smoke_studio.ts` | PASS | |
| Own walk in headless Chrome, light and dark, 1440x900 and 390x844 | PASS | A comment on a spot, a part marked with the keys, send, the change, Undo; no browser errors and nothing wider than the window. |

Not tested: Safari, a real phone, a real Claude (the journeys and the walk use a stand-in).

The four failures outside this change: two load tests of the render farm (`backend/farm/loadTest.test.ts`, too slow on this Mac), one frame sampler case (`backend/review/sampleFrames.test.ts`), and one caption study case because this Mac's ffmpeg has no `drawtext` filter. They were not run on main for comparison; GitHub's run decides.

## Independent review

PENDING: the author read the whole diff again; nobody else has.

## Test changes

No assertion, timeout or tolerance changed. Each step below follows the owner's decisions of 27 December 2026 and is for the owner to confirm.

- `j3_studio_edit`, `j13_caption_placement`, `j15_legacy_sfx_preview`, `scripts/smoke_studio.ts`: press "Edit by hand" before using the layer timeline, because the calm timeline comes first.
- `scripts/smoke_studio.ts`: waits for the header instead of the bar of production stages, which no longer stands on every page.
- `film_comments`: no Comment button is pressed first, because a click on the film is a comment; the card's button is called "Add" instead of "Save".
