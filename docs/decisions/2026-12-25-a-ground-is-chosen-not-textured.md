<!-- File Description: Decision record: a new film may stand on any ground its design chose, also a flat one; the default slate nobody chose is still refused. -->

# A new film may stand on any ground somebody chose

- **Date**: 2026-12-25
- **Status**: Waits for the owner's word. It would amend [Every film stands on its own textured ground](2026-11-28-every-film-has-a-textured-ground.md) for films started since 2026-12-25
- **Decided by**: agent (check 7 of the rule audit the owner asked for)
- **Pull requests**: none yet

## Context

In November the owner objected to a plain slate "that is there by default". The check answered with texture, so every film has to look like stone or paper, and one that wants an empty page or a clear sky is refused unless it writes a reason, which gives it the near-black canvas only.

## Decision

A film with settings of its own fails the ground check when nobody chose its ground: no ground, the default canvas, or the theme every new film is given. A flat colour, a smooth plate and a chosen theme pass. A ground that paints nothing, fades out, ends inside the picture or cannot be read is still refused. A film that asks for `background: "textured"`, and a film started before, keep the November rule.

## Why

The point behind the November decision is to choose on purpose, and that part stays.

## Alternatives rejected

- **Ask for a written reason for each flat ground.** The film plan will hold the reason for every choice, so a second place for it would drift.

## Where it lives now

- `flatGroundAllowed` in `src/dl/productionControls.ts`, `themeWasChosen` in `src/projectTheme.ts`, `checkGround` in `backend/designCheck/pictures.ts` and `groundGaps` in `backend/deliveryGround.ts`, tested in `backend/deliveryGround.test.ts`.
