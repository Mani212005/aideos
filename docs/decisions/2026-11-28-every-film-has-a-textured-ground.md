<!-- File Description: Decision record for the owner's 2026-11-28 rule that every video stands on its own textured ground and never falls back to the plain default slate, enforced by the delivery gate's ground check. -->

# Every film stands on its own textured ground, never the plain default slate

- **Date**: 2026-11-28
- **Status**: In force (applies to every later video; the finished distillation and Riemann videos are not reworked)
- **Decided by**: owner ("For every video it is a different background. It did not have any texture. It was just plain black slate that is there by default, which I think is the wrong way to work. And it should have had some kind of background." For the next videos: a video must never silently fall back to a plain slate; every video gets its own textured background by design, chosen or generated per video and kept consistent inside the video, with a real test that fails if a render ends up with no background.)
- **Pull requests**: none yet

## Context

The two distillation films (and the two Riemann films before them) all ended up on a dark, featureless slate. Each film did declare a generated plate, but the picture rules appended "Keep the background plain" to every prompt, the plate included, and the workers asked for a "perfectly smooth" surface after a textured stone plate had failed the OCR rule on faint cracks. Films with no plate fall back to `visuals/canvas.svg`, one flat `#0A0A0B` rectangle the design build writes when a design names no background. No design check, look check or review criterion measured whether a ground existed or had any texture, so every gate passed.

## Decision

1. The plate gets its own prompt rule (`PLATE_RULES`): fine physical material texture across the whole surface at low contrast, with no marks that read as text. Objects keep the "plain or transparent background" rule.
2. The delivery gate gets a ground check, beside the music, sound effects and end-card check and with no escape flag: every render (`createRenderJob`: `aideos render` and `reel`, studio Export, the farm, `runProduction`, the Gemini review render) refuses a scene film whose ground is missing, an SVG ground that paints one flat colour (the default canvas or any copy of it), a plate whose fine texture is under a measured floor, any shot in either format where the ground is faded out or the camera sees past its edge on the stage square, or a ground the check cannot measure (an unreadable plate or SVG file, a plate that does not match its pin: it fails closed, never passes unseen); and a node-graph film whose theme draws no texture. The design build and `aideos design check` do not run it: engine and device fixtures are test inputs, not videos, and are never delivered.
3. Owner answers on the look plan the same day refine it: (D1) a background is required on every video, plain only with a written reason, so a design may declare `background: { "plain": "<one-line reason>" }`, the film carries it as `plainGround`, the gate accepts it and the render sidecar records it, and an empty reason is refused; (D2) backgrounds are drawn by code on every video and a generated picture is optional on top, so a code-drawn textured SVG ground is a real ground, drawn into pixels (`backend/designCheck/groundRaster.ts`) and held to the same texture floor as a plate. Each picture may also name the tool that really made it (`pictures.items[].tool`, overriding the film-wide label and recorded in its record), because the one film-wide label filed a Codex plate as Antigravity.
4. The test films that the journeys deliver stand on one shared, deterministic textured SVG ground (`backend/testSupport/texturedGround.ts`), and the native goldens of the four character films built from it were regenerated (only their ground changed).

## Why

- The owner's words: a plain default slate is the wrong way to work, and a render with no background must fail a real test.
- The texture floor is measured, not guessed. The texture measure is the median, over an 8 x 8 grid of tiles, of each tile's grey spread around a 7 pixel local mean (in grey levels). On the real plates it reads 0.44 to 1.05 for the smooth plates of the Riemann, distillation and loop films (the distill-short plate's one bright horizon line does not lift it, because the median ignores a single line), 2.21 for the textured Riemann stone plate and 3.88 for the synthetic fixture plate. The floor is 1.6, between the two groups.
- The label contrast and OCR rules are unchanged. Fine, even, low-contrast texture keeps labels readable and shows no letters; the plate rule asks for exactly that.

## Alternatives rejected

- **Give `smooth-dark` a texture, or change the default theme.** Left for the larger background and image-style design (a separate planning thread). This rule only stops the plain default from shipping silently.
- **A look plan `ground` field and a check that each film's ground differs from the last film's.** Same reason: that is part of the larger design.
- **Measure texture with the plain standard deviation of the high-pass image.** Rejected: one bright horizon line on a near-black plate (distill-short) lifts it above the textured stone plate, so a plain slate would pass.
- **Loosen the OCR or label contrast rules so textured plates pass more easily.** Rejected: never loosen a gate to get green.
- **Enforce the ground in the design build and `aideos design check`.** Rejected by Firstmate after measuring it: it failed a dozen engine and device fixtures that are test inputs, not videos, and would have meant regenerating Chrome and native goldens across them. The owner's ask is about delivered videos, so the rule sits where a film becomes a video, like the music rule.
- **A per-fixture opt-out.** Rejected: an opt-out is the loophole the owner asked to close. The one sanctioned exit is the owner's own: plain with a written reason, recorded.
- **Also enforce the ground at `aideos design build` now.** Not done in this change: the engine and device fixtures the build handles (and the `iona-receive` golden built from its committed package) still stand on the default canvas, so it would need a larger fixture and golden migration than the delivery gate did.
- **Re-render the finished videos.** Rejected: the owner scoped this to the next videos.

## Where it lives now

- Prompt rules: `backend/pictures/policy.ts` (`PLATE_RULES`, `composePicturePrompt(style, prompt, role)`), with the plate named by `design.json` `background.picture` in `backend/pictures/cli.ts` and `backend/pictures/cache.ts`.
- The check and its thresholds: `checkGround`, `plateTexture` and `PICTURE_THRESHOLDS.plateTextureMin` in `backend/designCheck/pictures.ts`, run by the delivery gate `assertVideoDeliverable` in `backend/deliveryGround.ts` (called from `backend/renderJob.ts`, `backend/pipeline/run.ts`, `backend/geminiReview/render.ts` and `scripts/farm.ts`); tests in `backend/deliveryGround.test.ts`.
- The plain-with-reason exit: `plainGround` in `src/dl/schema.ts`, `background.plain` in `backend/designSpec/spec.ts` (compiled in `backend/designSpec/compile.ts`), `declaredPlainGround` in `backend/deliveryGround.ts`, recorded by `backend/renderJob.ts`.
- The per-picture tool: `pictures.items[].tool` in `backend/designSpec/spec.ts`, `requestFor` in `backend/pictures/cache.ts`; tests in `backend/pictures/cache.test.ts`.
- The shared textured ground of the test films: `backend/testSupport/texturedGround.ts`, given by `backend/testSupport/characterFilms.ts` and `backend/journeys/ionaFilm.ts`.
- Documentation: [docs/GOOD_VIDEO.md "A textured ground"](../GOOD_VIDEO.md#a-textured-ground), [docs/DIRECTOR_GUIDE.md](../DIRECTOR_GUIDE.md) section 2.
- Related decisions: [2026-11-21-illustrated-stage-picture-format.md](2026-11-21-illustrated-stage-picture-format.md), [2026-10-25-never-loosen-tests.md](2026-10-25-never-loosen-tests.md).
