# Lens 01: Live Stage (`live-stage`)

## What this Lens is for
Code-first 3D optical geometry, Swiss poster typography, kinetic cards, library music and recorded foley effects (see `docs/PRODUCTION_PIPELINE.md`, "Cinema camera moves, music and effects") rendered through the Cinema Metal/software stage (`backend/cinema/`).

## When to pick `live-stage`
- Explainer videos with crisp hardware, diagrams, charts, data cards, and bold Swiss typography.
- Shots that need exact cue-bound camera moves, depth of field, and zero-latency procedural motion.

## What to supply
- A validated `aideos.cinema/1` `manifest.json`
- Either a registered scene ID or a package-local `scene.ts` / `scene.mjs` beside the manifest
- Word timings (`words.json`) and optional narration WAV

## Reference shots
- `references/cartridge-swap-ref.json`: 3-second hardware adapter latch proof
- `references/kinetic-poster-ref.json`: 3-second Swiss poster color-block proof
