<!--
File Description: Documentation for the Video Design Language implementation (the pure modules in src/dl that the native Render IR emitter reads), covering color tokens, typography, motion grammar, and camera continuity.
-->

# Video Design Language - implementation

Implements the Video Design Language specification across color tokens, typography, motion grammar, and camera continuity.

Compositions: **Long** (1920x1080) and **Reel** (1080x1920). For Reel cut
behavior, identity deliveries, and delivered-length limits, see the
[production pipeline reference](../../docs/PRODUCTION_PIPELINE.md#reel-cut-delivery).

| Spec section          | Here                                            |
| --------------------- | ----------------------------------------------- |
| §01 Color             | `tokens.ts` - `PALETTE`, themes + derivation helpers (pure); `theme.ts` - `useTokens()` for `SceneView` |
| §02 Type              | `tokens.ts` - `SCALE`, `layoutFor().type()` (pure); the fonts are vendored in `native/fonts` |
| §03 Motion grammar    | `motion.ts` - `EXPO`, `MS` (pure)                |
| §04 Primitives        | drawn by the native emitter, `backend/renderIr/emit*.ts` |
| §05 Stations          | `stagePanel.ts` (the panel the emitter draws a shot's blocks in) |
| §06 Camera/continuity | `camera.ts` (the emitter lowers it for scene and node-graph films) |
| §07 Device library    | drawn by the native emitter, `backend/renderIr/emit*.ts` |
| Custom SVG animation  | `scene/` - see [scene/README.md](scene/README.md)  |
| Sparse performances   | `performance/` - see [performance/README.md](performance/README.md) |
| §08 Runsheet          | `schema.ts` `superRefine` + `scripts/validate_film.ts` |
| §09 Schema contract   | `schema.ts`                                      |

## The three rules that hold it together

1. **Shots reference nodes, not coordinates.** `solveCam` fits the camera to the
   bounding box of whatever a shot names. Move a node or reorder the script and
   every shot re-frames itself.
2. **Order defines stagger.** A block's index among its siblings is its only
   timing input. No block declares its own delay.
3. **Format solves framing.** Both compositions solve their framing from the
   same canvas. Checked reel cuts can derive a shorter shot list; see the
   [production pipeline reference](../../docs/PRODUCTION_PIPELINE.md#reel-cut-delivery)
   for supported film types and cut behavior.

A held camera can be made to breathe with the opt-in `holdPush` (1 to 3 percent of zoom over a hold, off by
default): `scene.camera.holdPush` for a scene film, `shot.holdPush` for a node-graph shot. Both read one
definition in `holdPush.ts`, so preview and export agree; see the camera section of
[scene/README.md](scene/README.md#scene-camera) for the rules it keeps.

Shot start times are *derived* from durations, so a scene cannot start before
the previous one ends - that failure mode is unrepresentable rather than
validated.

## Working on it

```bash
bun run validate        # ~2s: schema + runsheet rules, and prints the runsheet
npx tsx backend/sceneKit/reviewFrames.ts <slug>  # review stills -> .frames/<slug>/review/
aideos studio           # the Studio (localhost:3001) with the native preview
```

`validate` enforces §08 as rules rather than advice: no device holds past
25s, never the same device twice in a row, a text beat every 60-90s, a return
to the canvas every 90s, and at most three accents in a frame.

## Adding capability

- **A new block:** add it to `blockSchema`, then lower it in the native Render IR
  emitter (`backend/renderIr/`, see `docs/NATIVE_RENDERER.md`) and list it in
  its supported blocks. A block the emitter does not draw is refused with a
  reason (`nativeSupport`), never rendered as an empty frame.
- **A new film:** create a standalone video package under `videos/<slug>/`
  (`film.json`, `script.md`, `voiceover.wav`, `footage/`, `visuals/`),
  or copy `examples/hello-scene/`. The shadow module in `src/dl/films/<slug>.ts`
  is generated automatically by `bun run ensure:generated`.

## Deliberately not implemented

- **No shadows, no grain, no vignette.** Depth is a hairline and a lift in
  surface value.

## Known limit

A wide system map in a 9:16 frame letterboxes - the canvas is shaped as a
compromise between the two aspect ratios, but a 2.5:1 graph will always leave
vertical space in a reel. The alternative is authoring a second canvas, which
§06 rule 05 forbids.

## Owner caption cards

The shared caption geometry is `captionPlacement.ts`. Film and shot placements are optional and
independent in `long` and `reel`; absence uses the format default: the bottom card in `long` (zero pixel changes)
and the `REEL_CAPTION_SAFE_ZONE` card in `reel` (see Frame safe areas below). A saved reel placement that is exactly the
retired default (`x 0.5`, `y 0.78`) is not an owner choice: `migrateLegacyReelPlacement` resolves it to the reel default in the
renderer, the design check and the Gemini review facts. Any other saved placement renders as saved, and the placement check flags it
when it leaves the format bounds.
An absent `w` keeps the legacy content-sized card, including after Lock or movement. That card hugs its text: when a phrase wraps, `captionPhrases.ts` `captionHugWidth` sets its width to the widest balanced row plus the fixed 58 px inset (28 px padding and 1 px border each side), never over 92% of the placement width, and the native renderer draws the same width (`native/aideos-render/src/raster/chrome.rs`). Collision checks
reserve the full 86% default band; the Studio selection ring hugs the card that was actually rendered.
Explicit `w` values from 0 through 1 are clamped to the format's minimum and maximum. An omitted
`w` remains auto-sized. Existing saved widths remain fixed, including an explicit width of 86%.
`captionPhrases.ts` fixes each phrase's placement at its first word and splits a narrowed card
into at most two measured lines. The font size stays fixed. The studio overlay is outside the preview canvas;
its drafts and the export use the same composition.
For CanvasGraph films, the design check reports that owner-positioned cards were not checked against
graph art because its 3D projection is deliberately out of scope for the collision geometry. Review
of the placed position (where Review checks the placed card) remains the safety net for CanvasGraph films;
scene-art and posed-character collision checks remain active.

In Edit, choose Wide or Reel and click the captions in the preview (or the toolbar **Captions** button).
The captions are an object, not a mode: hovering draws a ring, a click selects them (pausing first if the
video is playing) and rings the whole rendered card with a handle on each side, and a drag moves them.
A click on empty video deselects, and Esc does too. One position applies to the whole video in that format;
Wide and Reel keep independent positions and **Copy to Wide** / **Copy to Reel** writes one to the other. A drop saves one
undo step. Snap guides and the unsafe areas of the frame appear only while dragging, snapping within 6 screen
pixels; hold Alt to bypass. An auto-width card can move sideways only as far as its reserved band allows
(up and down are free), and the strip says so: narrow the card with its side handles to move it sideways.
The strip under the preview also offers **Center**, **Default position** (back to the format default position and
automatic width), **Lock** and, when a shot has its own position written by an agent, **Follow whole video**.
The Studio no longer creates per-shot positions; existing ones still render and can be cleared. **Lock** only
stops checked agent edits and rebuilds: Studio saves are trusted owner writes, so you can still drag a
locked caption.

Tab focuses the captions and Enter selects them. Arrow keys nudge by 0.5% (bursts merge into one undo
step), Shift increases the step to 5%, Alt + Left/Right changes width, and L toggles lock. Esc cancels
a drag. Touch uses the same path: tap selects, a press and move drags after a 4 px slop.
Owner-placed caption phrases are measured with `aideos-render measure` on the vendored Geist (see [REVIEW.md](../../docs/REVIEW.md) for the Chrome fallback).

The same `carryCaptionPlacement` helper carries an existing film's legacy `endCard` entry
through rebuilds. The end card is compulsory on every delivered video unless the film's production controls
select `cta: "off"` (`aideos end-card <film> off` is refused; see [Compulsory finishing steps](../../docs/WORKFLOW.md#compulsory-finishing-steps-every-video)).

## Frame safe areas and the palette guard (moved from AGENTS.md)

### Frame safe areas

- `src/dl/fullScreenHeroLayout.ts` owns all `fullScreenHero` geometry and is the single
  definition of `SUBTITLE_BAND_TOP_RATIO` (0.78 for widescreen 16:9, aligned with `CAPTION_SAFE_SQUARE` in the scene engine) and `REEL_CAPTION_SAFE_ZONE` (`y 40-60%`, `defaultY = 0.50`, `x 6-84%`, `centerX = 0.45`, `width = 0.78`, plus `REEL_STAGE_CENTER_Y_RATIO = 0.29` so vertical 9:16 reels shift stage art cleanly above captions and clear of Shorts/Reels/TikTok chrome). Both
  hero paths (the full-screen `AnalogyInset` and the frames-directory hero), the kinetic captions, `captionPlacement.ts`, the Render IR emitter, the native renderer and measured review derive their placement and exclusion zones from these constants. Put new frame-safe-area geometry
  there rather than re-deriving it in an emitter: it is a plain module, which is what makes it unit testable in
  `backend/fullScreenHeroLayout.test.ts`.
- A device beat shares a scene film's stage instead of covering it: `stage: "inset"` (scene films only, exactly one device or counter) draws the device in `getInsetRegion(format, w, h)` (right third in the long cut, middle-upper band `y 27-47%` in the reel, floor derived from each format's caption band) and never dims the scene. The design check's `inset` rule (`backend/designCheck/insetRegion.ts`) fails any visible scene art in that region while the shot plays, measured per drawn element through the compiled scene and camera in both formats. An anchor panel in a scene film grows from its own centre, not from the hidden node graph. `test_fixtures/packages/inset-stage/` is the worked example. Every panel's box, opacity and content timing (frame, inset, anchor and full-screen hero) is defined once in `src/dl/stagePanel.ts`, which the native emitter reads: change panel geometry there.
- `backend/design_language_palette.test.ts` walks `src/dl/**` and fails on colour literals
  outside the locked palette (6-digit hex, 3-digit hex and `rgb()`/`rgba()` alike) or on
  typefaces other than Geist and JetBrains Mono. Files that predate the guard are listed in its
  `KNOWN_DRIFT` ledger, which is shrink-only: a listed file that becomes clean fails the test
  until it is removed from the list. Subtrees with their own enforcement (`films/`, `scene/`,
  `tokens.ts`) are excluded and say why in the file.
