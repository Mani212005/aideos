# Tested style recipes

A film is authored with exactly one of these three recipes, chosen and approved by the owner before authoring starts
(see [Film approval](../PRODUCTION_PIPELINE.md#film-approval-channel-style-and-music)). The recipes and their five
dials are defined in `src/styleRecipes.ts`; every dial value names the engine field that reads it.

Each strip shows three real frames. The two Cinema recipes are the Style Scout's own frames (the Studio's 3-Way Look
Test) of the committed `cartridge-swap` Cinema fixture. The canvas recipe is drawn by the native renderer from the
committed `hello-scene` example bound to the recipe's theme. Re-render all three with `aideos approval samples`.

## Swiss Poster Stage (`swiss-poster`)

Cinema direction. Bold multi-ground poster blocking on the 3D stage: signal orange, cobalt and warm cream.

![Swiss Poster Stage sample](swiss-poster.png)

## Obsidian Blueprint (`obsidian-blueprint`)

Cinema direction. Technical night studio on the 3D stage: deep graphite, cyan schematic and luminous ice.

![Obsidian Blueprint sample](obsidian-blueprint.png)

## Canvas Scene, Smooth Dark (`canvas-smooth-dark`)

Canvas direction. One continuous vector scene with SVG parts on the smooth dark ground and a single orange accent.

![Canvas Scene, Smooth Dark sample](canvas-smooth-dark.png)

## The five dials

| Dial | Swiss Poster Stage | Obsidian Blueprint | Canvas Scene, Smooth Dark |
| --- | --- | --- | --- |
| Medium and craft | Live stage 3D poster stage | Live stage 3D poster stage | One vector scene stage with SVG parts |
| Color and tonal treatment | Swiss Industrial 3D preset | Obsidian Blueprint preset | Smooth Dark ground, orange accent |
| Lighting and atmosphere | Studio key light (fixed today) | Studio key light (fixed today) | Flat vector light (fixed today) |
| Film and optical texture | Stage grain and cut flash (fixed today) | Stage grain and cut flash (fixed today) | Clean vector edges (fixed today) |
| Camera and composition | Scene program camera (fixed today) | Scene program camera (fixed today) | Camera poses planned in look.json |

"Fixed today" means the engine draws one behaviour for that dial, so the value cannot differ between recipes yet.
