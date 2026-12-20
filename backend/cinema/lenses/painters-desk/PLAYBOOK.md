# Lens 04: Painter's Desk (`painters-desk`)

## What this Lens is for
Watercolor, anime background art, paper-cut dioramas, and multi-layered illustrated plates animated with genuine 2.5D parallax camera moves, rack focus, paper-cut drop shadows, brush/ink reveal wipes, and held-frame cadence (`on-2s` / `on-3s`).

## How artwork arrives (D5: Agent-Handover Default)
- **Default (`agent-handover`):** The agent supplies local illustrated plate files (`PNG`, `WebP`, or `SVG`) in `plates[]`. Zero mandatory API keys.
- **Optional opt-in hook:** Pass a `plateProvider` in `LensRenderRequest` to generate plates on demand when a plate specifies `prompt` instead of a local `path`.

## Authoring a `painters-desk` shot
1. Order `plates[]` from back (`z < 0`, e.g. `-0.8`) to front (`z > 0`, e.g. `+0.4`). Focal subject sits at `z: 0`.
2. Set `camera` (`zoomStart -> zoomEnd`, `panXStart -> panXEnd`, `panYStart -> panYEnd`, `tiltDegStart -> tiltDegEnd`, `focusZStart -> focusZEnd`).
3. Add `shadow` for tactile paper-cut depth and `reveal` (`brush-left`, `brush-right`, `ink-bloom`, `fade`) for painterly entrances.
4. Set `cadence: "on-2s"` or `"on-3s"` on animated plate sequences (`frames[]`) or subtle hand-painted jitter while keeping camera moves silky smooth at 30 fps.
5. Finish with `darkroomPreset: "watercolor-paper"` or `"35mm-warm"`.

## Reference shots
- `references/watercolor-parallax.json`: 3-second multi-plane watercolor push-in with ink-bloom reveal
- `references/papercut-diorama.json`: 3-second layered paper-cut shadow diorama
- `references/anime-rack-focus.json`: 3-second foreground-to-background rack focus pan
