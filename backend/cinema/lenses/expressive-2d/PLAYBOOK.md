# Lens 02: Expressive 2D (`expressive-2d`)

## What this Lens is for
Hand-drawn stick figures, whiteboard explainers, chalkboard derivations, and sketchbook doodles rendered with progressive stroke draw-on and organic line boil updated `on-2s` or `on-3s`.

## Surface Styles
- `whiteboard`: crisp dry-erase board with vivid marker ink and subtle board texture
- `chalkboard`: deep matte slate with textured chalk-dust strokes
- `sketchbook`: warm cream paper with fountain-ink lines and highlighter accents

## Primitives Available
- `stickFigure`: poseable character with `pose` (`idle`, `wave`, `point-right`, `point-left`, `think`, `celebrate`), facial `expression`, and optional doodle prop (`lightbulb`, `question`, `check`, `cross`)
- `polyline`, `circle`, `box`, `arrow`: progressive draw-on shapes with `startSec` and `durationSec`
- `label`: hand-lettered callout text drawn progressively with vector strokes (zero external font dependencies)

## Reference shots
- `references/whiteboard-explainer.json`: 3-second whiteboard stick-figure + arrow + callout draw-on
- `references/chalkboard-formula.json`: 3-second chalkboard equation + doodle check proof
- `references/sketchbook-idea.json`: 3-second sketchbook lightbulb realization on-3s
