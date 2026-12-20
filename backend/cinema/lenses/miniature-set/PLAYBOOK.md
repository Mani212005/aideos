# Lens 03: Miniature Set (`miniature-set`)

## What this Lens is for
Optional tactile 3D miniature dioramas and tabletop sets rendered with external tools: Baku (`ba`) or Blender (`blender`).

## Availability (Optional Lens)
- This Lens has **zero hard dependency** on the core repository or CI.
- Call `getLens("miniature-set").checkAvailability()` before scheduling a shot on this Lens.
- When neither `ba` nor `blender` is installed on `PATH`, `checkAvailability()` returns `{ available: false }` with clear installation guidance and `render()` fails cleanly without crashing the registry.

## Reference shots
- `references/baku-diorama-ref.json`: 3-second Baku miniature diorama stub spec
- `references/blender-tabletop-ref.json`: 3-second Blender tabletop set stub spec
