<!-- File Description: Verification evidence log for the front page taking the place of the Studio's wave page. -->

# Verification Evidence: front page in the Studio

- **Date**: 2026-12-27
- **Branch**: fm/front-replaces-wave
- **Scope**: the Studio's bare address and its logo lead to the front page; the wave page and its colours are gone.
- **Risk tier**: Medium: it changes the first thing a local Studio shows. A merge deploys nothing while the Cloudflare repository secrets are not set.

## Commands run and results

| Command | Result | Notes |
| --- | --- | --- |
| `npm run lint` (the static CI job) | PASS | Includes both builds. shellcheck and actionlint are not installed on this Mac; GitHub runs them. |
| `scripts/smoke_studio.ts` | PASS | With a renderer built on 25 December; the first run stopped at the preview because this checkout had none. |
| `studio_read_only`, `studio_examples` journeys | PASS | 4 of 4. |
| Local Studio in headless Chrome, 1440x900 | PASS | `/` shows the front page at `/front/` in 3D; Explore more opens the films; Back from the front page returns to the lens. |
| Logo with an unsaved edit | PASS | A new accent colour was in `film.json` when the front page opened. |
| Hosted build in the Cloudflare Worker (`wrangler dev`) | PASS | `/studio/` leads to `/`; `/?film=hello-scene#cut` still opens the Studio; no browser errors. |

Not tested: Safari, a phone, the other journeys on this Mac (GitHub runs them).

## Test changes

- `scripts/smoke_studio.ts` clicked "Explore more" on the wave page, which is gone by the owner's decision of 27 December 2026. It now waits for the front page and follows its "Explore more"; everything after it is unchanged.
