<!--
File Description: Architecture and authoring guide for the AIDeos v2 Pluggable 5-Lens Engine and Darkroom finishing pass.
-->

# AIDeos v2: Pluggable 5-Lens Engine & Darkroom

AIDeos v2 evolves the live Cinema engine into a **pluggable, style-agnostic 5-Lens architecture** without breaking existing `live-stage` scenes or tests (Decision D6).

## Folder Convention (One Small Folder per Lens)

Every Lens lives under `backend/cinema/lenses/<lens-id>/` and ships exactly 4 things:

1. `PLAYBOOK.md` - 1-page plain-English authoring guide so any agent immediately knows what to make.
2. `kit/` - reusable primitives, motion helpers, brush/stroke/parallax utilities.
3. `runner.ts` - standard render runner implementing `LensAdapter`.
4. `references/` - 2-3 tiny 3-second reference shot specs.

## Registered Lenses

| # | Lens ID | Style & Craft | Availability |
|---|---|---|---|
| 01 | `live-stage` | Code-first 3D optical geometry, Swiss poster typography, motion graphics (wraps existing Cinema engine cleanly) | Built-in (Metal / software) |
| 02 | `expressive-2d` | Stick figures, whiteboard, chalkboard, sketchbook doodles, progressive stroke draw-on, `on-2s` / `on-3s` line boil | Built-in (pure TS + FFmpeg) |
| 03 | `miniature-set` | Tactile 3D dioramas via Baku (`ba`) or Blender (`blender`) | Optional (runtime availability check, zero hard dependency) |
| 04 | `painters-desk` | Watercolor, anime, paper-cut, illustrated plates with 2.5D multi-plane parallax, rack focus, shadows, brush/ink reveals, `on-2s`/`on-3s` cadence | Built-in (pure TS + FFmpeg) |

*(Lens 05 is reserved for future live-action / archival footage workflows.)*

## Agent-Handover Default (Decision D5)

`painters-desk` consumes local illustrated plates (`PNG`, `WebP`, or `SVG`) supplied directly by the agent (`agent-handover`, zero mandatory API keys). If a workflow opts into external image generation, pass a `LensPlateProvider` on `LensRenderRequest.plateProvider` so plates with `prompt` resolve through that hook without hard-coding any vendor into core.

## Shared Darkroom Finishing Pass (`backend/cinema/darkroom/`)

Any Lens render can pass `darkroomPreset` (or call `applyDarkroomPass` directly) to unify mixed-lens cuts in color, grain, and vignette:

- `clean` - subtle broadcast micro-contrast and polish
- `35mm-warm` - warm highlight rolloff, organic film grain, gentle optical vignette
- `watercolor-paper` - warm lifted cream paper tone, painterly saturation, fine paper-tooth grain
- `noir-grain` - high-contrast low-saturation silver-halide grade with 35mm grain and vignette
- `chalk-board` - deep matte slate contrast, bright chalk pop, fine dust grain

## Programmatic Usage

```ts
import { getLens, listLenses, applyDarkroomPass } from "./backend/cinema/lenses";

const lenses = listLenses();
const desk = getLens("painters-desk");
const result = await desk.render({
  spec: myParallaxSpec,
  outDir: "videos/v2-lens-proofs/painters-desk",
  darkroomPreset: "watercolor-paper",
});
```
