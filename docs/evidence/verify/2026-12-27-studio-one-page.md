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

Not tested: Safari, a real phone.

The four failures outside this change: two load tests of the render farm (`backend/farm/loadTest.test.ts`, too slow on this Mac), one frame sampler case (`backend/review/sampleFrames.test.ts`), and one caption study case because this Mac's ffmpeg has no `drawtext` filter. They were not run on main for comparison; All unit checks passed on GitHub at 6455017a.

## Trial with the real Claude

On a copy of one real film (152 seconds, 20 scenes) in a throwaway Studio of this branch. The requests were written down before the first run.

| What the owner does | Result |
| --- | --- |
| Click on a number, "Make this number bigger" | Right: only that number grew. 29 s. |
| Mark 0:38 to 0:46 with the keys, "Shorter pauses here" | Right: the one real pause got shorter, and Claude said why it left the others. 29 s. |
| C at 1:52, "Write 57 of 57 big here" | Right: there from 0.2 s after that moment. Claude said that it cannot keep it longer in a film of the older design. 50 s. |
| Two comments and "a bit less music" in one message | Right: all three done. |
| Undo of that message | Right: the same files as before, both comments open again, the earlier ones still ticked. |
| Write more while Claude works, with comments waiting | Nothing was lost, but nothing said why Send waits. Repaired: a line says it. |
| A comment in the tall film | Right. Claude said that the wide film changed too. |

Repaired after the trial: a pin hid what it was about, now its tip is on the spot; the hint at the pointer could stand in the corner; the length of a marked part broke into two lines; a piece of music showed its file name after a cut.

Known, older than this change: a new drawing counts as a change in every scene that shows it. So the card of a change names too many scenes ("Scenes 12 to 20" for one number), and a tick can be too generous in those scenes.

After the repairs and the merge of main at 82cf1793: lint, film_comments, j3_studio_edit, j13_caption_placement and the smoke check pass again.

## Independent review

Another agent session (the first mate) read the backend, comments, keys, chat and App at 6455017a and found nothing wrong. The repairs after the trial were read by the author only.

## Test changes

No assertion, timeout or tolerance changed. Each step below follows the owner's decisions of 27 December 2026 and is for the owner to confirm.

- `j3_studio_edit`, `j13_caption_placement`, `j15_legacy_sfx_preview`, `scripts/smoke_studio.ts`: press "Edit by hand" before using the layer timeline, because the calm timeline comes first.
- `scripts/smoke_studio.ts`: waits for the header instead of the bar of production stages, which no longer stands on every page.
- `film_comments` checks where a pin is by the middle of `[data-comment-pin]`. That mark now sits on the point of the comment, and the drawn pin stands above it with its tip there. The assertion is unchanged.
- `film_comments`: no Comment button is pressed first, because a click on the film is a comment; the card's button is called "Add" instead of "Save".
