<!--
File Description: Reference for the native renderer `native/aideos-render` (R2 and R4 of Phase 1 of the native renderer plan): what it draws, how a frame is evaluated, the semantics it gives the parts of the Render IR that the IR leaves open, the SVG subset it supports, whole-film rendering and text measurement, the TypeScript emitter and the renderer every render job uses (native only, a film it cannot draw fails with every reason), the Three stage's Phase 4 steps (P4.1 carries it in `aideos.render/2`, P4.2 draws it for one performer in the cel treatment with the CPU rasterizer in `raster/stage3d/`, P4.3 draws several performers, Pip and Marlo, P4.4 draws the dots-v1 treatment; the optional Vulkan stage behind the `wgpu-stage` feature, and the opt-in lit look it alone draws, `aideos.render/13`), pictures (the illustrated stage, phase 1, `aideos.render/3`: drawing, the pin, the load check and fallback, parity and speed), opt-in 2D effects (`aideos.render/4`: glyph tracks and the shutter), Phase 2 (its steps; P2.1 draws the SVG filter subset of glows and drop shadows, with its parity; P2.2a carries colour and dash offset tracks in `aideos.render/5`, P2.2b emits the node-graph canvas, P2.2c draws flat node-graph films natively; P2.3 draws their camera angles, `aideos.render/10`; P2.7 draws footage, `aideos.render/9`, P2.7b the editor's clip lanes and footage sound, `aideos.render/11`, and P2.7c the anchored footage hero, `aideos.render/12`, and imported clips under a Three stage), determinism, the exact Skia dependency (pinned feature set, prebuilt binary, CI cache, source-build fallback) and the commands that build, test and run it.
-->

# Native renderer (`native/aideos-render`)

`aideos-render` evaluates a Render IR [`aideos.render/1` through `/10`](RENDER_IR.md) as a pure function of the frame
number and draws the frame with Skia. Skia's **CPU rasterizer is the deterministic reference**; an
optional GPU path draws the same frame through OpenGL. There is no browser, no DOM and no HTML.

R2 of Phase 1 added the evaluator and the raster, with a CLI that renders one frame to a PNG. R3 added the
encoder and audio mux (`native/aideos-encode`, [NATIVE_ENCODE.md](NATIVE_ENCODE.md)). R4 connects them:
`aideos-render video` renders a whole film to an mp4 through the R3 encoder, `aideos-render measure` gives
the TypeScript emitter the raster's own text metrics, and the emitter (`backend/renderIr/emit.ts`) turns a
scene film into the IR. Every render job (pipeline final render, studio Export, review and all-check renders,
`aideos render` and `aideos reel`) draws the film natively; a film the emitter or the loader refuses fails the job with
every reason (see [The renderer](#the-renderer); Remotion, which once rendered every other film, is gone). The crate knows nothing of the `RenderJob` state machine: the
adapter in `backend/nativeRenderer.ts` hands it an IR path, a package directory and a format.

## Opt-in 2D effects (`aideos.render/4`)

The native renderer accepts per-glyph tracks and a 2D shutter (2 to 16 samples) in `/4`. Shaped glyph
indices, sample placement, sharp chrome, and the explicit 3D and overlay-order restrictions are documented
in [Render IR effects](RENDER_IR.md#effects-aideosrender4). The film emitter and editor do not yet write or
preview those fields. Existing versions use the old integer frame path and keep their output unchanged.
Version `/6` adds native-only SkSL fade and wipe transitions and seeded scene-space particles. See [Render IR effects](RENDER_IR.md#native-transitions-and-particles-aideosrender6).

## Where things live

| Piece | Path |
| --- | --- |
| Frame evaluator (tracks, easing, camera spline, spring, element states, rail, end card) | `native/aideos-render/src/eval/mod.rs`, `track.rs`, `spring.rs` |
| Kinetic caption phrases (port of `captionPhrases.ts`) | `native/aideos-render/src/eval/captions.rs` |
| Retained SVG model and parser | `native/aideos-render/src/svg/mod.rs`, `color.rs` |
| SVG filter subset: the parsed filter (`svg/filter.rs`) and its Skia image filter (`raster/filter.rs`) | `native/aideos-render/src/svg/filter.rs`, `native/aideos-render/src/raster/filter.rs` |
| Raster: stage and overlay, SVG drawing, chrome (rail, captions, end card), fonts | `native/aideos-render/src/raster/` |
| Three stage rasterizer (graph pose, face painting, triangle setup, tile raster) | `native/aideos-render/src/raster/stage3d/` (`pose.rs`, `face.rs`, `setup.rs`, `tiles.rs`) |
| Optional Vulkan Three stage backend (feature `wgpu-stage`) | `native/aideos-render/src/raster/stage3d/wgpu.rs`, `stage.wgsl` |
| Public `Renderer` (asset loading, checks, picture decode and pin check, CPU render, PNG) | `native/aideos-render/src/renderer.rs`, `src/sha256.rs` |
| Footage (`/9`): pin and probe check, ffmpeg decode with accurate seek, the shared frame cache, the compositor's YUV to RGB conversion | `native/aideos-render/src/footage.rs` |
| The `/10` projection (a node-graph camera angle): the 4 x 4 through Skia's `M44`, Chrome's layer raster scale, tile grid and render pass bypass | `native/aideos-render/src/raster/projection.rs` |
| Optional GPU path (feature `gpu`) | `native/aideos-render/src/gpu.rs` |
| Whole-film render: worker threads, frames drawn straight to I420 on a reused raster surface, in-order hand-off to the R3 encoder, audio plan from the IR | `native/aideos-render/src/video.rs` |
| Text measurement for the emitter | `native/aideos-render/src/measure.rs` |
| CLI (`<ir> --frame`, `video`, `measure`, `check`) | `native/aideos-render/src/main.rs` |
| Vendored variable fonts (Geist, JetBrains Mono, and Source Serif 4 Italic for films that set the serif) | `native/fonts/` (provenance in its README) |
| The IR emitter (film.json to `aideos.render/1`, `/2` for a Three-stage film, `/3` for a film with pictures, `/9` for a film with a footage hero, `/10` for a node-graph film seen through a camera angle) | `backend/renderIr/emit.ts`, `backend/renderIr/emitStage3d.ts`, `backend/renderIr/emitFootage.ts`, `backend/renderIr/emitNodeGraph.ts` |
| RenderJob adapter | `backend/nativeRenderer.ts` |
| Linux fontconfig link shim | `native/aideos-render/build.rs` |
| Test package (vendored OFL fonts, artwork, IR) | `native/aideos-render/fixtures/package/` |
| Tests | `native/aideos-render/tests/` |

## Commands

```bash
cargo build --locked --manifest-path native/Cargo.toml -p aideos-render            # debug build
cargo build --locked --release --manifest-path native/Cargo.toml -p aideos-render  # release build
cargo test  --locked --manifest-path native/Cargo.toml                             # every native crate (what CI runs)
cargo test  --locked --manifest-path native/Cargo.toml -p aideos-render --features gpu   # also the GPU test (needs EGL)

native/target/release/aideos-render <ir.json> --frame N [--format long|reel] [--package DIR] \
    [--gpu] [--stage-backend cpu|vulkan|lavapipe] --out frame.png
native/target/release/aideos-render video <ir.json> --format long|reel --out film.mp4 [--package DIR] [--frames A-B] \
    [--profile draft|review|final] [--backend auto|software|vaapi|videotoolbox] [--threads N] [--encoder-threads N] \
    [--stage-backend cpu|vulkan|lavapipe]
native/target/release/aideos-render measure <request.json>
native/target/release/aideos-render check <ir.json> [--package DIR]    # load everything a render loads, draw nothing

aideos render                               # the active film, natively; a film it cannot draw fails with every reason
aideos render --props='{"showRail":false}'  # the same without the chapter rail
```

The CLI writes one PNG and prints one line (`wrote frame.png (1920x1080, long, frame 43, cpu) in 246 ms`).
Exit codes: 0 written, 1 the document, an asset or the frame was refused (the reason is on stderr), 2 a
usage mistake. `--package` defaults to the IR file's directory; every asset path resolves against it.
`bun run ci -- unit` runs the `cargo test` step (skipped with a reason on a laptop without cargo).

`--stage-backend` selects the Three-stage rasterizer for stills and video. CPU is the default. Build with
`cargo build --locked --release --manifest-path native/Cargo.toml -p aideos-render --features wgpu-stage`
to select `vulkan` for supported hardware or `lavapipe` for Mesa's software adapter. If the build or requested
driver is unavailable, the command exits with the reason before writing output. `AIDEOS_STAGE_BACKEND=vulkan`
also selects the stage for `aideos render` through its native subprocess. An explicit CLI option takes precedence.
The still command's `--gpu` flag selects the Skia compositor. The video command's `--backend` flag selects the encoder.

`video` loads the film once on the calling thread (so a bad document or asset fails before anything
starts), then N worker threads (default: the machine's parallelism) each open their own `Renderer` and reuse
their raster surface between frames. A selected Vulkan stage device is initialized once per video and shared
by all workers. Frames are converted to limited-range BT.709 I420 (2x2 averaged chroma; an opaque frame is converted from the surface's own pixels, a frame with translucent pixels through the straight-alpha copy, with the same bytes either way) and
hand them through a bounded reorder buffer to `aideos_encode::encode`, which pipes them to ffmpeg while
the next frames draw. The profile is the R3 policy: `final` is x264 CRF 16; `draft` and `review` use
VAAPI (or VideoToolbox) after the R3 conformance probe, else x264. The audio plan is built from the IR's
own audio clips (path, start, length, source offset, gain and its linear envelope; a mono source upmixed at -3.01 dB
per channel, as Remotion's Audio tag plays it), so the IR is the one description of the film; a non-linear gain
envelope is refused. A frame range shifts the audio with it.
It prints `frames D/T` lines and then one JSON report (frames, size, threads, encoder, wall time, fps).

`check` loads the IR and every asset it draws (SVG artwork, pinned pictures, fonts, the Three stage mesh) exactly as
a render does and draws nothing: it prints `ok <film> (<version>)` or exits 1 naming what it refuses. Every render
job asks it before rendering (see [The renderer](#the-renderer)).

`measure` takes `{fonts: [{id, path, family, weight}], runs: [{text, font, size, letterSpacing}],
metrics: [{font, size}]}` and prints `{widths, metrics: [{baseline, height, ascent, descent}]}`: each run's
single-line width (letter spacing follows every glyph, as in CSS) and each face's `line-height: normal`
metrics, in whole pixels as browsers round them.

## Review and design-check helpers (Slice 7 of the Remotion removal)

Four helpers that once shelled out to Remotion or headless Chrome run on the native tools. Remotion is gone; the two
width measurers keep headless Chrome as a fallback for a machine without the built binaries, and the two that depend on a
film have no fallback.

| Helper | Native route | Fallback |
| --- | --- | --- |
| `backend/review/captionMeasurements.ts` (caption word widths for owner-placed phrases) | `aideos-render measure` on `Geist-latin.ttf` at weight 700; each width is rounded up to 1/64 px as Chrome's layout units do | one bounded headless Chrome batch on the Geist files in `backend/review/fonts/` |
| `backend/sceneKit/measureWords.ts` (the `wordWidths.json` table) | `aideos-render measure` at 1000 px, weights 500 and 800 | headless Chrome canvas on the Google Fonts Geist |
| `backend/review/music.ts` (D6 narration and music stems) | `resolveAudio` split into two buses, mixed by `aideos-encode --mix-wav` | none: the result is unavailable with the reason |
| `backend/designCheck/stills.ts`, `backend/sceneKit/reviewStills.ts` (`aideos design check --stills`) | `aideos-render <ir> --frame N` on the emitted IR, resampled to the still scale with ffmpeg | none: the render throws, naming why |

The stems and stills use the native route only for a film the native renderer draws (`nativeSupport` accepts it in that
format), because those are the files the film ships as. A film it refuses is not delivered at all, so it has no stems
or stills, and the log names the refusals. Since slice 4 both mixers play a mono source at -3.01 dB
per channel (see [NATIVE_ENCODE.md](NATIVE_ENCODE.md#audio-plan)), so a native stem pair reads the narration as the
Remotion pair does.

## How a frame is drawn

1. **Background**: the IR `background` fills the frame.
2. **Stage**, in scene units under the camera: the frame centre, the cover fit
   `max(width / scene.width, height / scene.height)`, then the camera's rotation, zoom and centre
   (`projectStagePoint` in `src/dl/scene/projection.ts`). Stage siblings draw by svg or image `layer` (a group
   counts as 0), document order breaking ties, as SceneView sorts entities by layer.
3. **Overlay**, in frame pixels, in document order: groups, rects, text, the rail, captions, the end card.

An `svg` node is drawn like SceneView's entity: `translate(x, y) scale(s) rotate(r)` with its opacity as a
group, then the asset's root children in the asset's own coordinates (the root `<svg>` element's own
attributes and viewBox are not drawn, as in SceneView). Element states follow `svgReact.tsx`: the animated
transform is appended to the authored one (translate, then rotate and scale about the track origin), a
driven opacity replaces the authored attribute, `drawOn` dashes a stroke over its own length and a group's
`drawOn` reaches the strokeable shapes inside it, and `x1`/`y1`/`x2`/`y2` move a line. A compositing layer
is used only where the result needs one: a group (or node) below full opacity, or a shape that has both a
fill and a stroke below full opacity. An `image` node (a picture) is drawn the same way up to its element state,
then its decoded image fills its box (see [Pictures](#pictures-the-illustrated-stage-phase-1)).

### Evaluation

Every value is a pure function of `(IR, format, frame)`: integer delivered frames, f64 maths, no clock, nothing
carried between frames. With a shutter, 2D tracks also sample fractional frame times. Track semantics are the IR's (hold before the first keyframe and after the last,
the earlier keyframe's ease shapes a segment). The curves are the project's own, ported and checked against
the TypeScript on the same inputs (`tests/evaluator.rs`):

- `expoIn`, `expoOut`, `expoInOut`, `linear`, `hold`: `applySvgEasing` in `src/dl/scene/svgAnimation.ts`,
  same cubic-bezier solver and iteration counts.
- `spline`: the camera's monotone cubic (`compileCameraTrack` with `evaluateMonotoneSpline`): knots are all
  of the track's keyframes at `frame / (durationFrames - 1)`, padded flat to both ends; a segment whose two
  values are equal holds exactly.
- Element track values are quantized to 4 decimals (`-0` to `0`) and opacity and drawOn clamped to [0, 1],
  like the scene compiler. Camera and node tracks are not quantized, as in TypeScript.
- The caption word spring is Remotion's `spring` (damping 14, stiffness 260, mass 1) in closed form.

### Semantics this renderer gives where the IR is silent

`aideos.render/1` is unfrozen until R4 passes on Still Talking. These are the readings the renderer implements; R4 made some explicit
in the IR (a new field, never a quiet change) where parity with the Remotion render needs it.

| IR part | Reading |
| --- | --- |
| A node track and the static field it names (`x`, `y`, `scale`, `rotation`) | the track's value replaces the field; `opacity` multiplies the static `opacity`; `scaleX` and `scaleY` multiply `scale` on their axis |
| Tracks on `rect` and `text` (no static transform) | `x`, `y` offset the box in pixels; `scale`, `scaleX`, `scaleY` and `rotation` act about the box centre |
| `rect.gradient` | a vertical linear gradient from the box top (offset 0) to its bottom (offset 1), dithered as Chrome dithers a gradient (see [Fonts and text](#fonts-and-text)), painted over `fill` and under `stroke` |
| `scale` together with `scaleX` or `scaleY` on one element | `scale` sets both axes, an axis track wins on its axis |
| `text.letterSpacing` | ems (multiplied by the format's font size), like the CSS letter spacing the components use |
| `text` placement | laid out to the box width, top aligned at the box top; not clipped to the box height |
| Caption phrase end | trimmed to the next phrase's start when either phrase's span has a `w` (an owner-chosen card), as `buildCaptionPhrases` does for a non-default placement |
| Caption words not yet spoken | the primary colour at 38% (KineticSubtitles uses white at 38%) |
| Caption card | KineticSubtitles' card: 12 x 28 px padding, 16 px radius, 1 px white 12% border, the shadow (an exact Gaussian of deviation 16, cached per card size, since P2.7: Skia's three-box mask blur left the tail a few levels off, which shows over footage), a 16 px backdrop blur of what lies inside the card's border box mirrored across its edges, as Chrome blurs it (skipped while the phrase fades, as Chrome isolates a partly transparent element's backdrop), rows balanced to two lines; a content-sized card hugs its text: as wide as the phrase on one row, or, when it wraps, as wide as its widest balanced row rounded up (`captionHugWidth` in `src/dl/captionPhrases.ts`, the width Chrome gets as an explicit `width`), plus the fixed 58 px of padding and border, and never wider than 92% of the placement width; its edges snap to whole pixels as Chrome snaps a box (the left and right edges in the frame of the `translateX(-50%)` container, the top and bottom on the page); nothing is clipped to the card's content box, so the active word's spring scale and glow reach into the padding |
| Rail | the `scrim` colour fades out over the top 44% of `scrimHeight`; the label row is at the top of the box in `labelColor` and the bar at its bottom, filled in `ink` over `trackColor`; the reel's continuous bar fills over `progressFrames` (the film duration when absent); segment gap 8 px, bar 2 px (long) or 3 px (reel), scaled by width / 1920 (long) or width / 1080 (reel) like `useLayout().px`. `accent` is not drawn (Film.tsx fills with the label colour) |
| End card colours and faces | `surface`, `hairline`, `muted` and `chipFont` when the IR gives them (the emitter always does: the theme's surface, hairline and muted, JetBrains Mono 700 chips over a 400 label and handle); when absent, panel surface: the dim colour made opaque and mixed 6% toward `ink`; hairline: `ink` at 12%; label and handle: `ink` at 60%; chips in `monoFont`; LIKE outline: `ink` at 35%, a 2 px border added to the chip's width and content offset (the chip's width is auto); pill text: whichever of the opaque dim colour and `ink` contrasts more with `fill` (`readableInkOn`) |
| End card timing | EndCard.tsx: the dim settles over 600 ms from `visible.fromFrame`, parts enter 150 ms in on the one entrance (400 ms, 70 ms stagger, 12 px rise), the pill presses for 360 ms from `pressFrame` |

### Fonts and text

A font asset whose file is a variable font with a `wght` axis is instantiated at the asset's `weight`
(clamped to the axis), as a browser does for `font-weight`. The emitter declares one asset per weight, all
pointing at the same vendored file in `native/fonts/`: the exact Geist, JetBrains Mono and Source Serif 4 Italic `latin` files the
Remotion render loads from Google Fonts, unpacked from `woff2` because Skia's FreeType cannot read it.

Every typeface comes from a `font` asset of the IR (a vendored file in the package). On Linux they load
through Skia's FreeType manager with **no system font scan**, and text layout (Skia textlayout: HarfBuzz
shaping, ICU line breaking) runs with **font fallback disabled**, so a render never depends on the fonts
installed on the host and never touches the network. Each face is registered under its asset id, so a text
node's `font` names one exact file. Skia's paragraph painter always draws with slight hinting (turning hinting off in the paragraph style has no effect on it), while the Chrome render draws unhinted outlines, so `Text::paint` (`raster/text.rs`) reads the shaped runs back from the paragraph and draws the glyphs itself with hinting off, which is what makes a 45 px Geist capital 32 px tall as in Chrome (33 hinted). It also places text as Blink does: the font's ascent, descent and gap rounded to whole pixels, half the leading above the line rounded down, the baseline rounded to a whole pixel, a line's height the CSS line height (Skia rounds it up to a whole pixel), the letter spacing all after each glyph whatever the alignment (Skia puts half of it before a line, and drops that half again on a right-aligned or centred line narrower than its box, so the correction is made per line), the optional ligatures (`liga`, `clig`) off when the letter spacing is not zero as Blink turns them off (Geist joins "tt" and "ti": a spaced "transmitting" is 2 px wider without them) and CSS `text-shadow` order (the first shadow on top). A caption row keeps its fractional offset below the card top and only its baseline is rounded. SVG `<text>` is drawn with its baseline exactly on its `y` (`Text::paint_on_baseline`, unrounded; Skia's run origin sits on its own rounded ascent, so placing it from `alphabetic_baseline` drew it up to 0.5 px high, a whole pixel at a 2.2 camera zoom) and shares the unhinted glyphs and the letter spacing. Glyph masks get Chrome's text contrast and gamma (Chromium builds Skia for Linux with `SK_GAMMA_CONTRAST=0.2` and `SK_GAMMA_EXPONENT=1.2`; Skia's own defaults, 0.5 and sRGB, drew light text on a dark ground about 4% heavier): every frame surface, CPU and GPU, is made with those surface properties (`frame_surface_props`, `renderer.rs`). Translucent colour is blended as Chrome's compositor blends it, rounding to the nearest level, where Skia's 8-bit CPU blend truncates (a 55% dim of the canvas colour over the canvas colour came out one level too dark, which costs 0.005 SSIM on a flat dark frame): every translucent solid colour (the chrome's fills and strokes, the end card's full-frame dim and SVG fills and strokes) is painted by a one-colour shader that Skia blends in floating point. A half-float frame surface did the same for every layer but cost a quarter more CPU time, and the shader dim costs about 5 ms a frame. Compositing layers are restored the same way: a layer at partial opacity (a node's or group's opacity, a shape with both fill and stroke fading as one) or under a filter is restored with an identity runtime colour filter, so Skia blends it in floating point and rounds, as Chrome's GPU raster does; a plain restore went through Skia's legacy 8-bit sprite blitter, which truncates (`(d * (256 - a)) >> 8`), and drew a shadow or a faded card over the dark canvas one level too dark (black at alpha i/255 over `#0A0A0B` in a 35% layer: Chrome changes level at 37, 110 and 183, the plain restore at 3, 74, 148 and 219). The translucent solid colour is also rounded as Chrome rounds it: its premultiplied colour goes to 8 bits first, half up (Chrome's GPU raster draws a solid fill from 8-bit premultiplied colours), so `#0A0A0B` at alpha 128 adds 5, 5 and 6, where the float colour added 5, 5 and 5.5 and left the blue channel of a dark pixel one level off (`exact_colour`, `raster/mod.rs`). Gradients are dithered by `chrome_dither` (`raster/mod.rs`), not by Skia's own dither: Chrome's gradient noise is the 8 x 8 ordered matrix with its row bit taken from the device row alone (odd rows high, even rows low; a fit on 11,000 two-level patches of a Chrome frame found it in 22% of them and Skia's `x ^ y` checkerboard in 1%), added to the premultiplied colour before the blend. The matrix starts at the frame's corner, as for the page's root layer (a scene film's SVG assets, the text scrim, the rail scrim); the node-graph film's canvas keeps Skia's own dither, because its cards are layers of Chrome's own and a phase fitted on one fixture broke another (see [End card and gradient parity](#end-card-and-gradient-parity-aideos-native-text-endcard-parity)). A Three stage held under the end card is drawn through a 3 x 3 filter from the card's second frame on (`raster/hold.rs`, see [End card and gradient parity](#end-card-and-gradient-parity-aideos-native-text-endcard-parity)). SVG `<text>` resolves its `font-family` list against the
IR's font assets (generic `monospace` picks a family named "Mono", other generic names the first family
that is not); a family no asset provides is refused at load. On macOS Skia has no FreeType, so the platform
manager loads the same files and glyph rasterization is CoreText's: byte identity holds per platform, and
goldens and gates use the Linux CPU reference.

The test package vendors Geist SemiBold and Bold (from the `geist` npm package 1.3.1) and JetBrains Mono
Medium (release 2.304), both SIL Open Font License 1.1 (`fixtures/package/fonts/*-OFL.txt`).

### Supported SVG

Static scene artwork: `g`, `rect` (with `rx`/`ry`), `circle`, `ellipse`, `line`, `polyline`, `polygon`,
`path`, single-run `text`, `defs`, `linearGradient` and `radialGradient` (bounding-box or user-space units,
`gradientTransform`, spread methods, focal point, and geometry, units, transform, spread and stops inherited
through same-type `href` chains), `clipPath` (user-space
units), presentation attributes and `style` declarations (fill, stroke and their opacities, stroke width,
caps, joins, miter limit, dash array and offset, fill and clip rule, `color`/`currentColor`, opacity, display,
inherited visibility, font family, size and weight, text anchor, letter spacing), `transform` lists, CSS colours
(hex, `rgb()`/`rgba()`, named). `title`, `desc` and `metadata` are skipped.

**Filters (P2.1).** The glow and drop-shadow subset of SVG filters is drawn: `filter="url(#id)"` on any element,
and a `filter` with `feGaussianBlur` (one or two standard deviations, `edgeMode="none"`), `feOffset`, `feFlood`
(`flood-color`, `flood-opacity`), `feComposite` (`over`, `in`, `out`, `atop`, `xor`, `arithmetic`) and `feMerge`, with the
`SourceGraphic` and `SourceAlpha` inputs, named results, `color-interpolation-filters` (`linearRGB`, the initial
value, or `sRGB`; inherited from the filter's ancestors) and a region in bounding-box units (the default
-10%/-10%/120%/120%) or user units. It is drawn as Chrome's Blink builds it: the element (a group with its children,
a shape, or a text run) draws into a layer, SourceGraphic is that layer cropped to the region, every primitive is
cropped to the region, each input is converted into the primitive's colour space at 8 bits (as Chrome does, so a
dark gradient under a linearRGB filter posterises the same way), the last result is converted back to sRGB, and
the element's opacity applies after the filter. The region is resolved against the element's geometric bounding box
in its own space (the fill geometry, a group's the union of its children's), so a straight horizontal line under a
bounding-box filter has an empty region and draws nothing, exactly as in Chrome. Refused with the feature named:
every other primitive (`feColorMatrix`, `feBlend`, `feTurbulence`, lighting, ...), primitive subregions
(`x`/`y`/`width`/`height` on a primitive), `primitiveUnits="objectBoundingBox"`, a filter `href`, `edgeMode` other
than `none`, the `BackgroundImage`, `BackgroundAlpha`, `FillPaint` and `StrokePaint` inputs, a negative deviation, a
user-space region that leaves a side to the viewport, CSS filter functions (`filter="blur(4px)"`), a filter list or any text after the `url(#id)` reference (`filter="url(#a) url(#b)"`), a reference to a
missing filter, and a bounding-box filter on text (its box depends on the glyphs; a user-space region is drawn).
Parity with Remotion is in [P2.1 parity](#p21-svg-filters-glow-and-drop-shadow).

Rendering attributes whose behavior is not implemented are **refused at load with the attribute named**,
including `vector-effect`, `paint-order`, `mix-blend-mode`, `isolation`, `transform-origin`,
`transform-box`, `shape-rendering`, `text-rendering`, unsupported baseline and font style properties,
`text-decoration`, `writing-mode` and `direction`. Inert metadata attributes remain ignored.

Anything else is **refused at load with the element or attribute named**: filters outside the subset above, masks, markers, `use`,
`image`, `pattern`, `symbol`, `tspan`, SMIL, stylesheets, percentage geometry. Silently dropping part of an
asset would render a wrong frame with no sign of it. The loader also refuses an asset whose IR
`elementIds` name an element the artwork does not contain, a missing file, and a path that resolves outside
the package directory (including through a symlink).

## Native golden frames

`native/aideos-render/tests/golden.rs` holds the CPU raster's own reference frames. The set
covers the native-supported fixture films, `hello-scene`, `still-talking`, the Three-stage character films `iona-receive`, `pixels-stage-pip`, `pixels-stage-marlo` and `journey-three-characters` (the J5 film: Iona, Pip and Marlo, each with a glider) and `journey-j3-j4-dots` (the dots-v1 film), and `pictures-stage` (the illustrated stage's synthetic picture film, `/3`, its pinned PNGs in `<film>/pictures/`), in long and reel, at quarter scale (`fixtures/golden/frames/<film>/<format>-<frame>.png`, 480 x 270
or 270 x 480, a 4 x 4 box average of the 1920 x 1080 CPU frame). `fixtures/golden/<film>/render.<format>.json` are
the emitter's IR for those films with the audio clips dropped (the frame raster never opens audio), with the
artwork in `<film>/visuals/`; fonts come from `native/fonts/`. `MANIFEST.json` records the platform, the renderer
version, the Skia pin and the tolerance.

The test (run by `cargo test`, so by the CI unit job) renders each frame and requires a mean channel difference of
at most 0.05 and at most 0.1% of pixels more than 8 apart, the same strict tolerance as
`backend/journeys/nativeGoldens.ts`. It is verified on Linux only (macOS glyphs are CoreText's). To remake the set
after an intended change: `bun run goldens:native:ir` (needs the release binary; re-emits the IR) then
`AIDEOS_NATIVE_GOLDEN_UPDATE=1 cargo test --locked --manifest-path native/Cargo.toml -p aideos-render --test golden`,
which renders every frame twice and refuses to write a frame whose two renders differ. Never loosen the constants
in the test; the manifest check fails if they change without a new set.

The set was re-baselined on the native CPU reference after parity with Remotion was shown on the Phase 1 proof film
(below), with the same strict tolerance and never a looser one.

The parity journeys (attention arcs, text cards, plots, footage and the rest) compared every measured frame with a live
Remotion render until Remotion was removed. Their frames were then frozen as native goldens in `backend/journeys/goldens/`
from the last Remotion parity run, where every frame scored at least 0.995 SSIM against Remotion on the stage, and the
journeys now hold each frame to its golden at the same scale and strict tolerance (`backend/journeys/nativeGoldens.ts`;
remake with `AIDEOS_NATIVE_GOLDEN_UPDATE=1 bun run test:journeys` after a reviewed change). The audio parity journeys
hold the delivered track to the frozen measures of the last Remotion mix the same way (`backend/journeys/audioParity.ts`).

The cargo test draws the committed IR. `backend/journeys/native_character_goldens.journey.ts` (P4.5) reaches the same frames the way a user does: it builds each character film of the set (iona-receive, Pip, Marlo, the J5 film and the dots film) from its package, emits the IR with the production emitter, draws it with the release binary, box-averages 4 x 4 as the golden test does and compares with the committed frames at the strict tolerance, so an emitter change that moves a picture fails there even though the committed IR still renders.

### Phase 1 parity on claude-dreaming

The Phase 1 proof film is `claude-dreaming` (the captain's unfinished film; its package is gitignored and not
committed). It was rendered through the native renderer and through Remotion on the same machine, in both formats,
and compared frame by frame.

| Measure | Long | Reel |
| --- | --- | --- |
| SSIM mean | 0.99474 | 0.99358 |
| SSIM min | 0.98684 (frame 4617, end card) | 0.98746 (frame 4617, end card) |
| PSNR mean | 39.56 dB | 39.92 dB |
| PSNR min | 31.19 dB | 32.08 dB |
| Whole-command time, native | 2:43 | 2:43 |
| Whole-command time, Remotion | 13:14 | 13:22 |
| Gemini 3.8 Flash criteria mean, native | 9.37 | 9.42 |
| Gemini 3.8 Flash criteria mean, Remotion | 9.42 | 9.40 |

No frame has an SSIM under 0.98, the worst frames in both formats are the end card, and all four Gemini reviews
are ACCEPT. Machine load differed between the native and Remotion runs, so the times are indicative. The evidence
(README.md and completeness.md, which lists what the unfinished film still lacks) is in
`/home/mani/aideos-linux-home/data/aideos-phase1-dreaming-proof/`.

## Pictures (the illustrated stage, phase 1)

Phase 1 of the illustrated stage (one generated plate and a few generated objects on the one stage, every word,
line and motion still SVG; [GOOD_VIDEO.md](GOOD_VIDEO.md#pictures-the-illustrated-stage)) is drawn natively. A scene
asset with a `raster` source becomes an `image` node of an `aideos.render/3` document (a film with no picture stays
`/1` or `/2`, byte for byte), and its pinned PNG is staged at `pictures/<sha256>.png`.

**Loading.** Only the images an `image` node draws are opened. Each must be exactly the pinned bytes (its SHA-256,
computed by `src/sha256.rs`, must equal the asset's `sha256`) and decode to exactly the declared size, else the film is
refused at load naming the asset. The pixels are decoded once into the frame surface's own layout (N32,
premultiplied, no colour space, so no colour conversion per draw), marked opaque when every pixel is, with mipmaps
built once. The worker threads of `video` share one decoded set (`SharedAssets`, with the Three stage), so a film's
pictures cost their memory once, not once per thread.

**Drawing** follows SceneView's `<image preserveAspectRatio="none">`: the node placement (`translate`, `scale`,
`rotate`, node opacity as a group), the element state (translate, then rotate and scale about the track origin), the
element opacity as the paint's alpha, then the image stretched over `width` x `height` centred on the origin with its
straight alpha blended over the stage below; SVG layers above it and the whole overlay (captions, rail, end card) draw
over it. Sampling matches Chrome as measured in the Remotion render: bilinear when the picture is enlarged on screen
(closer to Chrome than Mitchell or Catmull-Rom cubics: 0.9966 to 0.9973 SSIM against 0.9959 to 0.9969 and 0.9954 to
0.9966) and bilinear on the nearest mipmap level when it is reduced (0.9976 to 0.9979 on the reduced object, the same
as blending two levels at about two thirds of its cost; with no mipmaps 0.988).

**Parity with Remotion** on the synthetic fixture film `pictures-stage` (a 48 px plate enlarged 40 times, a 32 px orb
and a 24 px chip with alpha, SVG labels and kinetic captions over them; every frame of the native goldens, both
formats): whole-frame SSIM 0.9959 to 0.9967 and stage SSIM (above the caption band) 0.9959 to 0.9972 with the
Mitchell enlargement first tried, 0.9966 to 0.9973 with bilinear; a 600 px object shown at a third of its size measured
0.9976 to 0.9979 on its crop. `backend/journeys/pictures_stage.journey.ts` gates the stage at SSIM 0.995 (the bar of
the reports above) and the native frames against their goldens at the strict tolerance.

**Reel cut.** A picture film whose reel must be cut (a long past the 179 s cap, so `aideos reel build` condenses the
narration instead of reusing the long) resolves its pictures the way the long design build does: `compileReel`
(`backend/reelCut/build.ts`) reads the shared `design/design.json` `pictures` block through `resolvePinnedPictures`, so the
reel names the same cached, sha256-pinned plate and objects as the long and refuses a missing, unapproved or changed
picture with the same message and fix. Nothing is generated there. An identity reel reuses the long film and needs no
step. `backend/reelCut/build.test.ts` builds the cut reel of the synthetic picture film (long past the cap, tighter narration)
and checks its pictures, its emission as `/3` image nodes and the refusals; `pictures_stage.journey.ts` draws that cut reel natively
and on Remotion and gates the stage at the same SSIM.

**Speed.** Measured on the Linux laptop (12 threads, x264 `final`, 480 frames of 1920 x 1080, alternating runs with a
pause between them because the laptop throttles under sustained load): the fixture layout with a realistic picture set
(one 1672 x 941 plate covering the frame, eight 1254 x 1254 objects with alpha, the generator's measured sizes) renders
at **42 to 52 fps**, against **99 to 107 fps** for the same layout drawn as SVG, and **12.4 fps** for Remotion on the same
picture film (PNG frames only, no encode). Drawing only, on one thread: 10 ms a frame without the pictures, about 12 ms
more for the enlarged full-frame plate (Skia's CPU bilinear cost per output pixel, the same through every draw path;
nearest sampling is 3.8 ms but breaks parity) and about 5 ms for the eight objects. So a picture film keeps about half
of the native speed and stays about 4 times faster than its Remotion fallback; the plate is the cost.

**Not drawn in phase 1** (phase 2): parallax (a depth factor per layer), masks, soft mattes and blend modes (a cut-out
with real transparency is the phase 1 route), and picture motion beyond placing, scaling, turning and fading. A raster
inside an SVG asset (`<image>`) is still refused at load, as before; the design check refuses it first.

## Determinism

- The CPU raster is the reference. `tests/render.rs` renders the same frame in two separate processes and
  requires byte-identical PNGs (long and reel), and requires a frame to render identically whatever frames
  the same renderer drew before it, and when drawn again.
- No clock, no randomness, no system fonts, no network. Anything iterated during drawing is ordered.
- The EGL/Skia GPU path uses a tolerance. `tests/gpu.rs` (with `--features gpu`) requires
  the GPU frame to stay within a mean channel difference of 1/255 of the CPU frame, with under 1% of pixels
  more than 8/255 apart (measured on the Intel Iris Xe laptop: mean 0.11, 0.03% of pixels).
- The wgpu stage test (`tests/golden.rs`, with `--features wgpu-stage`) holds the Vulkan stage to that same
  tolerance at full resolution. It uses the frame selections from the cel and dots character goldens in both
  formats, composites each through wgpu, and compares it with a fresh CPU render of the same frame.
  On Mesa lavapipe it also draws each frame on two independent devices and requires identical RGBA bytes. The
  quarter-scale committed goldens stay a CPU-only check under their own stricter bar.

## The Studio preview

The Studio editor's film preview is drawn by this renderer (slice 8 of the Remotion removal; the owner's decision: the
preview is native and the Studio requires its backend, hosted too). `aideos-render preview` (`src/preview.rs`) is a
long-lived worker on its own stdin and stdout: one JSON request line in, one JSON header line plus the bytes it
announces out. It loads a film once (`load`), draws any frame (`frame`: a lossless PNG, the export's own pixels, or a
scaled JPEG) or a run of frames in parallel on a pool of render threads that each hold their own renderer with the
shared assets and a raster surface they keep between frames (`frames`, for playback; one thread per core up to six, or `AIDEOS_PREVIEW_THREADS` on a small host; `Renderer::draw_reused`, shared with the export's video workers, draws into it, and a renderer panic drops the thread's surface). An opaque frame is scaled and encoded from the surface's own bytes, wrapped as straight alpha (the same bytes at full alpha; labelling them premultiplied makes Skia's scaler take another path and changes scaled JPEGs); a frame with translucent pixels is read back as straight alpha first. The header's `renderMs` covers the draw (plus that readback), `encodeMs` the rest; both are diagnostic. The worker reports the caption cards each frame draws from the drawing code's own layout,
mixes the film's audio with the export's audio plan and mixer (`audio`) and measures caption words in the captions'
font (`captionWidths`).

`backend/preview/` owns the worker (restarted after a crash), the sessions (a film as the editor shows it, in one
format, emitted by the export's emitter and staged in the server process's own temp directory) and the
`/api/preview/*` routes. A film `nativeSupport` or the loader refuses shows "cannot be previewed natively yet" with the
reasons; there is no fallback. `editor/src/preview/` holds `FilmPreviewCanvas` and the `PreviewController` (play,
pause, seek, frame events; the soundtrack, played through Web Audio, is the clock). The J3, J13, studio-edit and smoke
journeys hold the preview's canvas to the native export (at most 0.01% of pixels differing, SSIM at least 0.995, caption
ink within 2 px).

## The Skia dependency

**Crate:** `skia-safe` pinned to exactly `=0.157.0` (Skia milestone of that release, `skia-bindings`
0.157.0), features `gl`, `textlayout`, `embed-freetype`, plus the defaults (`binary-cache`,
`embed-icudtl`, `pdf`). That one feature set selects one prebuilt binary per target:

| Target | Prebuilt binary key (release `0.157.0` of `rust-skia/skia-binaries`) | Size |
| --- | --- | --- |
| x86_64 Linux (CI, the laptop) | `30669978c3f39a73e8a7-x86_64-unknown-linux-gnu-ftembed-ganesh-gl-jpegd-jpege-pdf-textlayout` | 21 MB |
| aarch64 Linux | `...-aarch64-unknown-linux-gnu-ftembed-ganesh-gl-jpegd-jpege-pdf-textlayout` | 21 MB |
| macOS (Apple silicon and Intel) | `...-{aarch64,x86_64}-apple-darwin-ganesh-gl-jpegd-jpege-pdf-textlayout` (macOS drops `ftembed`: no FreeType there) | 18 MB |

Changing any feature changes the key, and many combinations have **no** prebuilt (the plan's scout hit a 404
on its first combination), so change the feature list only together with this table. The GPU path is a
crate feature of `aideos-render` (`gpu`), not a Skia feature: it adds `khronos-egl` (libEGL loaded at run
time) and leaves the Skia binary unchanged.

**What links.** `libstdc++` and the system `fontconfig` (Skia's Linux font manager links it even though
the renderer never scans system fonts). FreeType, HarfBuzz, ICU (with its data embedded), libpng and zlib are
inside the Skia binary. No GL library is linked; `--features gpu` loads `libEGL.so.1` when a GPU render is
asked for. A Linux host with only the runtime fontconfig (`libfontconfig.so.1`, no `libfontconfig1-dev`)
cannot satisfy `-lfontconfig`; `build.rs` then links through a symlink to the runtime library in its
`OUT_DIR` and says so in a cargo warning, so no root access is needed.

**How the binary arrives.** On the first build, `skia-bindings`' build script downloads
`https://github.com/rust-skia/skia-binaries/releases/download/0.157.0/skia-binaries-<key>.tar.gz` and
unpacks it into `native/target/<profile>/build/skia-bindings-*/out/skia`. Nothing is installed globally.

**How CI caches it.** The `unit` job's "Restore the Rust build cache" step caches
`~/.cargo/registry`, `~/.cargo/git` and `native/target`, keyed by `native/Cargo.lock`. The unpacked binary
lives in `native/target`, so a cache hit needs no download; a lockfile change misses the cache and downloads
the 21 MB binary once. The cache step was added alongside the Rust test step in the existing `unit` job.

**Mirror or offline build.** `SKIA_BINARIES_URL` replaces the download URL template (`{tag}` and `{key}`
are substituted; `file://` works), for example
`SKIA_BINARIES_URL='file:///srv/skia/skia-binaries-{key}.tar.gz'` with the tarball above saved there.

**Source-build fallback.** When no prebuilt exists for a target or feature set, or with
`FORCE_SKIA_BUILD=1`, `skia-bindings` builds Skia from source: it fetches the Skia sources and their third
party dependencies, then runs GN and ninja. That needs `git`, `python3`, `ninja` and `clang` (C++17), takes
tens of minutes and several GB, and honours `SKIA_NINJA_COMMAND`, `SKIA_GN_COMMAND` and `SKIA_SOURCE_DIR`.
The source build has not been exercised for this crate; the prebuilt covers every target above.

## The emitter (R4)

`backend/renderIr/emit.ts` turns one format of a film into a validated IR, reading every number from the
modules the Remotion render reads, so the native picture follows the authored film rather than a second
description of it. One IR per (film, format): the delivered length, the end card and the overlay geometry
differ per format.

| Film part | IR |
| --- | --- |
| `film.scene` background and props | `svg` stage nodes at their position, scale, rotation, opacity and layer (`layer ?? round(y)`, as the compiler) |
| A picture (`raster` asset: the plate or a generated object) | an `image` stage node the same way, its box the PNG's pixel size, its one element the asset id, over an `image` asset carrying the pinned `sha256`; the document becomes `aideos.render/3` |
| Clip timelines | one element track per driven slot (`scale` writes `scaleX` and `scaleY`, as the compiler); each clip is one eased segment; a clip ended by an adjacent clip that continues from its end value stays one segment; a clip cut by a snapping clip or by the story's end is linear or held where that is exact, else per-frame keyframes. `emit.test.ts` checks every frame against `compileScene` |
| The camera (`compileCameraTrack`, including the hold push) | per-frame linear keyframes, compressed to where the slope changes |
| Asset-level Catmull-Rom tracks | per-frame keyframes from `compileScene` |
| The end card's freeze and slow push (`Film.tsx`), a shot's drift | the stage holds the story's last frame (a Three stage is drawn through a 3 x 3 filter from the card's second frame, see [End card and gradient parity](#end-card-and-gradient-parity-aideos-native-text-endcard-parity)); the push multiplies the camera zoom, and the text cards sit in one overlay group scaled about the frame centre |
| `frame` shots' `TextReveal` | a scrim band (`gradient` rect), one `text` node per word laid out like the flex row (greedy wrap; rows start at the block's left, as TextReveal's `flex-start` row does, and the block, as wide as its content up to the stage, is centred in the stage margins, so a wrapped headline starts at the stage's left edge) with the per-word entrance as per-frame `opacity` and `y` keyframes, the accent word's core and tail in their colours, and its underline as a rect whose `scaleX` and `x` keyframes draw it from the left, placed on whole pixels (the underline's `scaleX` is not a pure translation, so Blink rounds its paint offset and drops the fraction) |
| `StatCounter` | one group per value on screen (number, muted suffix baseline-aligned in the number's letter spacing, uppercase label), visible while that value shows, inside the block's entrance |
| The rail | `rail` with the label in the muted colour, the bar in ink, chapters spanning their shots, `progressFrames` set to the story; no rail node when the render asks for `showRail` false (Remotion's composition prop: `aideos render` and `aideos reel` read it from `--props` for either renderer), so the stage shows where the rail was, as Film.tsx draws it. `backend/journeys/rail_off.journey.ts` measures the light paper fixture with the rail off against Remotion on the stage and in the rail band |
| The end card | `endCard` with the `getEndCardLayout` geometry, the configured copy, `subscribePressFrame`, and the theme's surface, hairline, muted colour and faces |
| Burned-in kinetic captions (`KineticSubtitles`) | a `captions` node: the film's caption words plus the end card's spoken line, white text, the accent as the highlight, the component's `rgba(10, 15, 29, 0.88)` card (quantized to 8-bit alpha), Geist 600 (the component asks for 700, but `tokens.ts` loads Geist at 300 to 600 only, so Chrome draws the 600 face and the emitter matches the render), `round(min(width, height) * 0.042)` px, and one placement span per shot where the resolved `captionPlacement` changes (read at a phrase's first word, as `captionPlacementAt` does). Words starting after the delivered length are dropped and a word's end is capped at it |
| A full-screen footage hero (an AnalogyInset with `fullScreenHero` and a video `src`, P2.7) | in the shot's card group: the canvas colour, a `/9` `video` node at Blink's `object-fit: cover` rect whose `frames` track is the frame `<OffthreadVideo>` shows, the hero scrim as a `gradient` rect, and the uppercase mono caption as a `text` node with its text `shadow` (see [P2.7](#p27-footage-heroes)); on an `anchor` stage (P2.7c) the same nodes fill Film.tsx's anchored panel, one group per run of frames over which the panel's box holds, clipped to it by a `/12` group clip and faded with it (see [P2.7c](#p27c-anchored-heroes-and-clips-under-a-three-stage)) |
| The editor's overlay clips (`film.overlayClips`, Film.tsx `OverlayLayer`, P2.7b) | one group over the cards, pushed by the end card, holding each overlay in a group at its opacity over its Sequence (held under the end card when it covers the story's last frame): an image overlay as a `/11` `image` node over the pinned PNG or JPEG at the size Chrome gives the `<img>`, a headline as the TextReveal's word nodes in the overlay's box, a caption-size text or a standalone subtitle cue as a mono label `text` node (see [P2.7b](#p27b-clip-lanes-and-footage-sound)) |
| The frame's 1 px hairline | a stroked `rect` |
| Narration, end-card line, library music sections, library effects | audio clips with gain 1 and the level as a per-frame linear envelope: `voiceLevel`'s ramps; `mixSections`, `sectionEnvelope` and `speechGain` (ducking under the measured speech); `effectGain` with `effectDuckGain` (transition effects are ducked under the same speech; other effects keep their cap) |
| Footage sound (P2.7b): each unmuted imported video clip's own sound track and each footage hero's | audio clips at a constant gain (the clip's volume, the hero's 1): from the clip's trim (a sped up or slowed clip from the pitch-kept retimed copy `ensureRetimedAudio` writes), for the frames its Sequence is mounted before the end card (see [P2.7b](#p27b-clip-lanes-and-footage-sound)); a linked footage audio clip is a timeline clip like any other |
| Legacy and timeline audio (slice 4): `film.music` / `film.audio` beds, path-only soundtrack sections and effects, `film.sfx`, `film.audioClips` | audio clips with the same per-frame envelopes, resolved as `Soundtrack.tsx` plays them with the delivered compositions' props (`compositionMusicVolume`): the bed (the legacy music source, else the first path-only section) from frame 0 to the end of the video, `trimBefore` into its source, under `calculateDuckingVolume` (its 24-frame head, 45-frame tail and 0.25 duck under the legacy speech: the measured speech, else the voiceover clips, else the narrated shots, plus the end card's line); each timeline clip in its Sequence (`start` trims into the source, a retimed clip plays its `retimedSrc`), a music clip ducked the same way and run on under the end card when it reaches the story's end, every other channel on `voiceLevel`'s ramps at the narration volume; voiceover clips replace the spine; a primary music clip that repeats the bed plays once; a legacy effect at its own volume for its `durationSec` (1 s by default). Clip ids name the review bus (`voice-clip-`, `music-`) |

Text is measured with `aideos-render measure`, so layout and drawing share one set of metrics. The emitter
refuses (with every reason, `nativeSupport`) a scene asset with no SVG source, a chapter with no shots, imported video clips under a node-graph canvas (P2.7b and P2.7c: under a 2D scene's opaque canvas and under a Three stage's ground plane they never show, so only their sound is mixed; under a node-graph canvas they show through the cards' backdrop blur, which needs native backdrop blur), lower-third, kicker- and body-size text overlay clips (P2.7b), any AnalogyInset but a full-screen one playing a video on a `frame` or `anchor` stage (P2.7 and P2.7c; on a `none` stage it is not drawn, except the frames-directory hero, which stays refused; a hero on an `inset` stage is not a valid film), path-only music sections inside a library soundtrack (Remotion cannot play them either), an `inset` panel other than one holding one StatCounter, TokenStrip, LayerStack, Plot, ScaleBar, AttentionArcs, Distribution, MatrixGrid or VectorSpace in a film with a scene (P2.6a, P2.6b, P2.5b, P2.5c and P2.8a to P2.8d; the film schema refuses an inset in a node-graph film, so no such film exists; `anchor` panels are drawn since [P2.4d](#p24d-anchored-panels-and-a-three-stage-on-a-textured-theme)), more than one block per shot is drawn since P2.5g (any number of the blocks below, in any order, in the centred flex column of the panel), and blocks other than
`TextReveal`, `StatCounter`, `Body`, `TokenStrip`, `LayerStack`, `Plot`, `ScaleBar`, `AttentionArcs`, `Math`, `Distribution`, `MatrixGrid`, `VectorSpace`, `Kicker`, `Divider`, `IconLabel`, `ProgressBar`, `CodeBlock` and `Card` (the P2.8d serif blocks as listed under [P2.8d](#p28d-the-italic-serif-and-its-four-blocks); a `Body` of printable ASCII at a measured body size (P2.5g); a `TokenStrip` caption, an `AttentionArcs` note and a `Distribution` note of printable ASCII, wrapped to their column (P2.5g); a `LayerStack` whose label column fits beside the stack and whose bar text fits one line, with a prompt of printable ASCII, and whose bars (named: 28 px with a 6 px gap; anonymous: 3 px with a 3 px gap) fit its share of the column (P2.5g); the six P2.5f primitives as listed under [P2.5f](#p25f-the-structure-primitives-and-standalone-devices): printable ASCII text that fits its column on one line, a `Card` with its own tag, a `CodeBlock` with no tab and no trailing newline). Blocks on a `none` stage are not drawn by `Film.tsx` and do not count (P2.5e), except an `AnalogyInset`. Those stay on Remotion until their phase.

The film-only check also reports invalid scene animation timelines, picture animation properties the IR cannot
carry, asset IDs that cannot form IR IDs, and asset IDs shared by more than one asset. A rejected invalid
timeline may also fail in Remotion's scene compiler. The check does not read SVG source, evaluate Three-stage
data, validate the generated IR, or call the native measurer. Rejections that need those inputs still surface
during native preparation.

## The Three stage (Phase 4)

The captain approved native rendering of the Three-stage character films ("Start B now"). This reverses his
earlier decision that those films stay on Remotion until their phase. The design and measurements are in the
Phase 4 report (a native prototype drew the real iona-receive film at 3.5x to 6.7x Remotion's speed, whole-frame
SSIM 0.998). The captain's answers to its decisions: the parity gate is the strict golden tolerance against
**native** goldens, plus a per-frame SSIM report against Remotion as evidence (bar 0.995); a Remotion export stays
the oracle of the J3 Player-versus-export journeys until a WASM preview exists; no look change and no draft tier.
Remotion was the default and the kill switch for everything not yet native until slice 10 of the Remotion removal. The work landed in steps:

| Step | What | State |
| --- | --- | --- |
| P4.1 | `aideos.render/2` (the `stage3d` node and the `mesh` asset), its loaders and validators in TypeScript and Rust, the emitter (`backend/renderIr/emitStage3d.ts`), the mesh file codec and the reference pose (`backend/renderIr/stage3d.ts`) | done: nothing changes for users |
| P4.2 | the CPU rasterizer of the stage3d node and the first film (iona-receive, cel, one performer), native goldens and the parity report ([P4.2 parity on iona-receive](#p42-parity-on-iona-receive)) | done: `nativeSupport` accepts cel-v1 with one performer |
| P4.3 | several performers (the J5 film, Iona, Pip and Marlo each with a glider), Pip and Marlo as the performer: data and emitter work on the P4.2 rasterizer, native goldens for `pixels-stage-pip`, `pixels-stage-marlo` and `journey-three-characters`, and the parity report ([P4.3 parity on Pip, Marlo and J5](#p43-parity-on-pip-marlo-and-j5)) | done: `nativeSupport` accepts cel-v1 with any number of performers |
| P4.4 | the `dots-v1` treatment: the IR carries it (additive), the CPU rasterizer draws point sprites, edge lines and treatment spans, native goldens for the J3 and J4 film, and the parity report ([P4.4 parity on the dots film](#p44-parity-on-the-dots-film)) | done: `nativeSupport` accepts dots-v1 |
| P4.5 | journeys and goldens per the captain's decisions: what each engine-comparing journey compares once export is native ([P4.5 journeys](#p45-journeys-and-goldens)), and the native goldens of Pip, Marlo and the dots film reached through the emitter | done |

Since P4.2, `nativeSupport` accepts a Three-stage film in the cel treatment with one performer, and since P4.3 with
any number of performers, and since P4.4 the dots-v1 treatment too. Every other reason
`nativeSupport` lists is unchanged. The IR carries every performer in one `stage3d` node (the emitter builds each
performer and its prop as `ThreeStage` does, so ids are `<cast>.mesh.<name>` and `<cast>.group.<name>`, unique across
performers), so there is no development-only emit any more: what the IR carries the renderer draws.
A film without a Three stage is still emitted as `/1`, byte for byte as before.

For a Three film the emitter writes the stage as `SceneStage` draws it: a `ground-plane` group (the background
and `plane: "background"` props; props with no plane are not drawn on a Three film), the `stage3d` node, then a
`foreground-plane` group when there are `plane: "foreground"` props. The frame-scale drift is off for a Three film
(as `Film.tsx`), and the end card's slow push stays in the document camera's zoom (Remotion scales the whole
canvas about the frame centre; for the orthographic stage that is the same projection). The stage is sampled at
frames 0 to `min(storyFrames, scene.durationFrames) - 1` and holds after, which is what `ThreeStage` sees
through `Freeze` and its own clamp. `stage3d.test.ts` checks, for every frame of the iona-receive fixture (and every
fifth frame of the three-performer J5 film), that the world vertices posed from the IR equal the posed vertices
`prepareStageFacts` measures, bit for bit in f32.

### How the stage is drawn (P4.2)

`raster/stage3d/` is a small deterministic CPU z-buffer renderer, not a port of three.js: it draws exactly what the
cel treatment uses (orthographic camera, three-band toon, flat colours, one painted face texture per character,
inverted-hull ink outlines, the glider tip's polygon offset); the dots-v1 treatment is drawn on the same rasterizer ([How dots-v1 is drawn](#how-dots-v1-is-drawn-p44)). `draw_frame` draws the `stage3d` node in document
order between the SVG planes: the stage renders its own premultiplied RGBA layer under the document camera and
Skia composites it (at the node's opacity) over what the earlier planes drew.

| Step | Rule |
| --- | --- |
| Pose (`pose.rs`) | the graph's local transforms at sample `min(frame, sampleFrames - 1)`, `compose` and `multiply` in three r180's f64 arithmetic, `applyMatrix4` rounded to f32: the arithmetic `backend/renderIr/stage3d.ts` writes out and `stage3d.test.ts` checks against `prepareStageFacts` |
| Projection (`setup.rs`) | the document camera and cover fit exactly as `stagePointProjector` (so the stage lines up with the SVG planes), window depth `((cameraZ - z) - near) / (far - near)`, positions snapped to 4 sub-pixel bits (1/16 pixel) |
| Faces and culling | the winding of the snapped triangle, flipped by a mirroring world matrix, against the material's `side` |
| Coverage (`tiles.rs`) | exact i64 edge equations at the four MSAA samples (the GL standard pattern, flipped to y down), the top-left fill rule, z clip to the near and far planes |
| Depth | f32 buffer per sample, `LEQUAL`, polygon offset as `glPolygonOffset` (`factor * slope + units * 2^-24`); a pixel whose covered samples all fail depth is not shaded |
| Shading | once per pixel at its centre (no centroid): toon bands precomputed per material from the IR's lights and ramp (Lambert `diffuse / pi` times the lit directional plus the ambient light), back faces and `BackSide` flip the normal, flat colours for basic and ink, the face texture bilinear in linear light (sRGB8 decode table, clamp, flipY, no mipmaps); sRGB encode once to 8 bits |
| Resolve | the box average of the four 8-bit samples, rounded to nearest, premultiplied over a transparent clear |
| Faces (`face.rs`) | the recorded Canvas 2D program replayed into a Skia CPU surface (Skia is what Chrome's canvas draws with), painted on first use and cached per program, shared by every worker thread |

**Determinism.** Triangles keep the IR's drawable order and are binned into 32 x 32 pixel tiles in that order; a tile
reads only its own list and writes only its own pixels. There is no clock, randomness or thread-dependent state, so a
frame is the same bytes on every run, in any frame order and at any thread count. `tests/stage3d.rs` checks that on
synthetic scenes (a repeat render, frames backwards, four threads sharing one stage) and `video` shares the loaded
stage between its workers. The native goldens of the character films (see [Native golden frames](#native-golden-frames)) are Linux only, like the others.

**Limits.** One `stage3d` node, `cel-v1` and `dots-v1`, `dpr` 1, exposure 1, no tone mapping (the loader refuses the rest by name).
The opt-in lit look (`/13` `lit`) is drawn only by the Vulkan stage below; this CPU rasterizer refuses a lit stage by name.
A path in a face program is built in the user space current when it is filled, which is what the painter relies on.

### Vulkan stage

The `wgpu-stage` Cargo feature pins wgpu 30.0.2. An explicit `Renderer::with_stage_gpu` selects the Vulkan
stage rasterizer for cel-v1 and dots-v1. It uses the same prepared pose, position snapping, culling, material order,
toon bands, painted faces and point sprites as the CPU stage. A cropped RGBA8 target and depth attachment rasterize
the scene at the stage's sample count. The opaque draw covers cel, dots paper and prop edge lines, then instanced
sprites blend in their prepared far-first order using the stage's depth buffer with depth writes disabled. The fragment
shader computes each dot's radius and edge from the full-frame GL quad position. The resolved, premultiplied pixels
enter the existing Skia compositor at the stage node, so stage opacity, the SVG planes and frame chrome use the
same draw path.

The Vulkan target is flipped in y to align its sample coverage with the GL pattern. Depth interpolation follows the
Vulkan rasterizer. The CPU raster's SwiftShader depth rule for dots is documented below.

The test runs on Linux with Mesa's lavapipe Vulkan ICD by default. Set `AIDEOS_STAGE_TEST_ADAPTER=hardware`
to run the same full-resolution CPU comparison on a Vulkan hardware adapter. The required `lavapipe` CI job
uses only the lavapipe ICD and pins Mesa to `24.0.5-1ubuntu1`, LLVM to `1:17.0.6-9ubuntu1` and the Vulkan loader
to `1.3.275.0-1build1` from the Ubuntu 24.04 release archive. It compares each full-resolution GPU frame to its CPU
render and checks the ordered SHA-256 hashes of the lavapipe RGBA frames across two separate test processes.
Rust callers select the stage with `Renderer::with_stage_backend` for stills or `video::render_video_with_stage_backend` for video.

```bash
cargo test --locked --release --manifest-path native/Cargo.toml -p aideos-render \
  --features wgpu-stage --test golden wgpu_stage_matches_the_cpu_reference -- --nocapture
```

#### The lit look (`aideos.render/13`)

A stage3d node with `lit` (opt-in per film through `scene.lit`, see `docs/RENDER_IR.md`, "The lit look") is drawn by the
lit passes (`raster/stage3d/lit.rs` and `lit.wgsl`, made on the first lit frame) over the whole frame; a stage without it
never reaches them, so every other film's pixels are unchanged (the golden frames are byte-identical on the CPU, Vulkan
hardware and lavapipe stages). The light is reusable engine code (`raster/stage3d/light.rs`): `ShadowLight::new(toward,
softness, strength)` is one directional light, and `ShadowLight::fit(points)` turns the casters' world points of a frame
into a `LightFrame` (the orthographic light frustum as three affine rows to light clip space, the shadow map size, stage
units per texel, the filter's tap step and the normal and depth biases). Bounds are padded by the penumbra and snapped to
32 stage units, so a moving cast keeps one frustum for many frames; the texel is the finest the 2048 texel map allows and
never finer than a third of the penumbra radius.

| Step | Rule |
| --- | --- |
| Casters | every cel drawable's whole mesh (not culled by the camera or the frame), ink hulls excluded; depth only, both faces, slope-scaled depth bias |
| Lit triangles | the cel look's toon band (`cos * 0.5 + 0.5` into the ramp), its direct light times `1 - strength * (1 - visibility)`, plus the ambient light, Lambert `diffuse / pi`; flat and ink colours and painted faces are unlit as before |
| Visibility | a 7 x 7 square of bilinear depth comparisons (`textureSampleCompareLevel`) spanning the penumbra radius (one tap for a hard shadow), the receiver pushed 1.5 texels along its normal |
| Backdrop | a quad over the frame at the window depth of `catcherZ`, drawn after the cast with depth test and no depth write: premultiplied black at `strength * (1 - visibility)` |
| Tone map | three's `ACESFilmicToneMapping` at the look's exposure on every lit-stage colour, then the sRGB encode |

The same frame is byte-identical on a repeat render and across two lavapipe devices; lavapipe and the Intel hardware
adapter measured within 0.0005% of pixels of each other. Shadows fall on the backdrop plane, so they read on a light or
mid ground and barely show on a near-black one (there the look shows only as self-shadowing and contrast). The lit look does
not draw dots-v1 (refused), and the editor preview, which draws the CPU stage, refuses a lit film until it renders on Vulkan.
`wgpu_lit_look_only_darkens_the_ground_behind_the_cast` (`tests/golden.rs`, in the `wgpu_` CI job) draws the three-character
film lit on a recoloured light ground and requires every ground pixel to only darken, a real shadow behind the cast, and
identical bytes from a second lavapipe device.

### How dots-v1 is drawn (P4.4)

`materials/dots.ts` is the source of truth; the emitter reads its result off three's own objects (see
`docs/RENDER_IR.md`, "The dots-v1 treatment") and `raster/stage3d/dots.rs` draws it. Every rule of the point sprites
below was measured on Chrome's SwiftShader with standalone WebGL2 probes (the same shaders, a grid of points at
random sub-pixel positions, sizes and depths, 4x MSAA, `readPixels`), not assumed, and then confirmed on the real
film (frame 111, the 3D stage's mean absolute difference from Remotion fell to 0.02 of 255):

| Step | Rule |
| --- | --- |
| Treatment | per cast member and frame: the first scene span holding `min(frame, sampleFrames - 1)`, else the cast member's own treatment, else the scene's (`stageTreatmentAt`) |
| Draw order | opaque pass first: every drawable's triangles in the look in use (cel, dots paper, ink hull) and the prop's edge lines, ascending by three's material creation order (the IR carries the ranks of those ids); then the dots as three's transparent pass, objects far first by the window depth of their sample field's bounding box centre |
| Paper | flat `0x0a0a0b` (white for a light fill, the face texture through `smoothstep(0.06, 0.4, luma)` for the head), the original side, no polygon offset; the hull white or black |
| Vertex stage | per sample, in view space (the camera at the document camera's centre, rolling about z): lighting band of `dot(n, normalize(3, 6, 5))` (0.25, 0.58 or 0.93), `lod = clamp(ppu / 100, 0.18, 1)`, `density`, `coverage = smoothstep(rank - 0.1, rank + 0.1, density)`, the back face cull toward the camera origin, `size = max(1, clamp(ppu * 0.024, 2, 4.6) * sqrt(coverage))` (the GL point size range starts at 1), window depth minus `1e-6` |
| Sprite coverage | a sample is covered when it lies in `[round16(c - s/2), round16(c + s/2))` on both axes (GL window space, y up, 1/16 pixel units, `c` the unsnapped centre); 0 mismatches in 230,000 probe pixels |
| Fragment | shaded once per pixel at its centre: `r` from the point coordinate whose origin uses the centre snapped to 1/16 pixel; `edge = max(fwidth(r), 0.04)` with `fwidth` the COARSE derivative of the 2x2 quad (pairs of columns and of GL rows, read from the even GL row and even column); `alpha = 1 - smoothstep(0.5 - edge, 0.5, r)`, discarded below 0.01 |
| Depth and blend | per sample LEQUAL against the opaque depth buffer, the dots never write depth; `round(255 * (alpha + dst / 255 * (1 - alpha)))` per channel and layer, alpha included |
| Triangle depth in a dots document | SwiftShader evaluates a triangle's depth plane at the sample's x mirrored about the pixel centre; applied to documents that use dots-v1 only, so the cel documents' pictures stay as they were |
| Edge lines | opaque white, a width 1 rectangle around the segment with its four corners snapped to 1/16 pixel, depth interpolated along the segment, depth written |

**Determinism.** The sprites are prepared per frame in IR order, binned into the same 32 x 32 pixel tiles after the
triangles, and each tile draws its triangles then its sprites in that order, so a frame with dots is the same bytes
on every run and at every thread count (`tests/stage3d_dots.rs`, and every native golden).

### P4.2 parity on iona-receive

Two things are measured, and they are not the same gate. The strict golden tolerance gate is native against native
goldens (`cargo test`, `tests/golden.rs`). The SSIM figures are evidence against Remotion, not a gate: every frame of
both formats was measured (ffmpeg `ssim` and `psnr`, Remotion PNG sequence against the native PNGs, same machine).
The evidence is kept at `/home/mani/aideos-linux-home/data/aideos-native-p42-raster/ssim/` (`parity-long`,
`parity-reel`: `per-frame.json`, `summary.json` and the worst-frame side-by-sides).

| Measure | Long (480 frames) | Reel (390 frames) |
| --- | --- | --- |
| Whole-frame SSIM min | 0.97965 (frame 345, end card) | 0.98056 (frame 345, end card) |
| Whole-frame SSIM mean | 0.99067 | 0.99007 |
| Whole-frame PSNR min | 28.31 dB | 29.21 dB |
| Whole-frame PSNR mean | 35.46 dB | 37.07 dB |
| Story frames SSIM min | 0.99458 (frames 0-299) | 0.98923 |
| Story frames SSIM mean | 0.99642 | 0.99220 |
| Story frames PSNR min | 35.19 dB | |
| Story frames PSNR mean | 38.99 dB | |
| End card SSIM min | 0.97965 (frames 300-479) | 0.98056 |
| End card SSIM mean | 0.98110 | 0.98298 |
| Character crop only SSIM min | 0.99893 | 0.99848 |
| Character crop only SSIM mean | 0.99924 | 0.99894 |

The 0.995 bar is **not** met on whole frames: the long story minimum is 0.99458, the reel story minimum is 0.98923
and both end cards are below 0.99. The cause is the 2D text that is already native (the caption card width and
wrap, the rail and the end card text in native fonts against Chrome text, as in the Phase 1 parity on
claude-dreaming), not the stage. With the text out of the measure (the character crop, the stage isolated by
region) the SSIM is 0.9985 or higher, and the stage differs from Remotion only by thin edge lines. No threshold and
no golden was changed to reach these figures.

### P4.3 parity on Pip, Marlo and the J5 film

P4.3 changes no raster code: the P4.2 rasterizer already draws every performer the emitter writes (one `stage3d` node,
each performer's own objects, face texture and per-frame face program track, drawables ordered by material creation
as three sorts them, one depth buffer). Mirrored left and right parts are baked into the geometry (the mesh file holds
each shared geometry once) and the round eyes are ordinary face program ops, so both needed no renderer work. What P4.3
adds is the acceptance of several performers by `nativeSupport`, native goldens for `pixels-stage-pip`,
`pixels-stage-marlo` and `journey-three-characters` (the J5 film: Iona, Pip and Marlo, each with a glider) in the
native golden set, and this measurement. Same method and machine as P4.2 (every frame of both formats, ffmpeg `ssim`
and `psnr` for the whole frame; the stage crop and the rest of the frame are the 11 x 11 gaussian SSIM map averaged
over that region; the crop is the union of every performer's and prop's projected bounds over the story plus 24 px).
Evidence: `/home/mani/aideos-linux-home/data/aideos-native-p43-pip-marlo/parity/<film>-<format>/`.

| Film, format | Stage crop SSIM story min / mean | Whole frame story SSIM min / mean | Whole frame end card SSIM min / mean | Whole frame story PSNR min / mean (dB) |
| --- | --- | --- | --- | --- |
| J5 three characters, long | 0.99686 / 0.99714 | 0.99457 / 0.99642 | 0.97977 / 0.98113 | 35.17 / 38.95 |
| J5 three characters, reel | 0.99896 / 0.99914 | 0.98923 / 0.99220 | 0.98061 / 0.98302 | 34.20 / 38.69 |
| Pip, long | 0.99880 / 0.99915 | 0.99453 / 0.99637 | 0.97986 / 0.98124 | 35.16 / 38.93 |
| Pip, reel | 0.99886 / 0.99922 | 0.98914 / 0.99215 | 0.98071 / 0.98314 | 34.20 / 38.67 |
| Marlo, long | 0.99937 / 0.99951 | 0.99459 / 0.99643 | 0.97986 / 0.98124 | 35.19 / 39.01 |
| Marlo, reel | 0.99949 / 0.99963 | 0.98925 / 0.99222 | 0.98069 / 0.98310 | 34.22 / 38.76 |

The 3D stage crop meets the 0.995 bar on every story frame of all six runs. The whole-frame bar is not met, for the
same reason as at P4.2: the already-native 2D text (caption card width and wrap, rail, end card text in native fonts
against Chrome text; the rest of the frame outside the crop reaches 0.9858 at worst and the end card 0.9798), not the
stage. That is tracked as `aideos-native-2d-text-parity`. The end card frames carry the end card text inside the stage
crop's box, so the crop figure is only meaningful on story frames. Against the committed Remotion stage stills of
`test_fixtures/characters/stage-stills/`, native frame 111 of Pip and Marlo has a stage crop SSIM of 0.9997 to 0.9998
(whole frame 0.9956 long, 0.9887 reel). The strict golden tolerance is the gate for native against native goldens only
(`cargo test`); no threshold or golden was changed.

### P4.4 parity on the dots film

Same method and machine as P4.2 and P4.3 (every frame of both formats, ffmpeg `ssim` and `psnr` for the whole frame; the
stage crop and the rest of the frame are the 11 x 11 gaussian SSIM map averaged over that region; the crop is the union
of every performer's and prop's projected bounds over the story plus 24 px). Film: `journey-j3-j4-dots` (Iona in
dots-v1 beside a cel Iona with her own glider; `backend/testSupport/characterFilms.ts`). Evidence:
`/home/mani/aideos-linux-home/data/aideos-native-p44-dots/parity/journey-j3-j4-dots-<format>/`.

| Format | Stage crop SSIM story min / mean | Whole frame story SSIM min / mean | Whole frame end card SSIM min / mean | Story PSNR min / mean (dB) | End card PSNR min / mean (dB) |
| --- | --- | --- | --- | --- | --- |
| long (480) | 0.99981 / 0.99990 | 0.99465 / 0.99651 | 0.97856 / 0.98027 | 35.20 / 39.03 | 28.25 / 29.36 |
| reel (390) | 0.99981 / 0.99996 | 0.98931 / 0.99229 | 0.97986 / 0.98217 | 34.23 / 38.79 | 29.15 / 30.99 |

The 3D stage crop meets the 0.995 bar on every story frame of both formats (minimum 0.99981). The whole-frame bar is not met,
for the same reason as at P4.2 and P4.3: the already-native 2D text (caption card, rail and end card text in native fonts
against Chrome text), tracked as `aideos-native-2d-text-parity`; the end card frames carry text inside the crop box, which is
why the crop measure falls to 0.93 there. Getting the stage crop here took measured rules, written up in
[How dots-v1 is drawn](#how-dots-v1-is-drawn-p44): the first draw of the dots (rules taken from the shader source alone)
scored 0.9906 on the crop; the last two corrections (the derivative's reference row, and the x mirrored depth sample
positions) took one frame's mean absolute difference from Remotion from 1.13 to 0.02. No threshold and no golden was changed.

### 2D text parity with Chrome (aideos-native-2d-text-parity)

The follow-up the P4.2 to P4.4 parity notes above point to. Same method (every frame of both formats, ffmpeg `ssim` and
`psnr` on the whole frame against the Remotion PNG sequence). Seven causes were measured and fixed;
none changed a threshold, a Chrome golden or the film design language:

| Cause (measured) | Where | What Chrome does |
| --- | --- | --- |
| a 1 level dark bias on every flat dark pixel under a translucent layer (0.005 SSIM on the end card, about a fifth of its shortfall) | `raster/chrome.rs` | the compositor rounds to the nearest level (Skia's 8-bit blend truncates): every translucent solid colour, the end card dim included, is painted by a float shader |
| glyphs drawn with slight hinting (cap height 33 px at 45 px Geist, Chrome 32) | `raster/text.rs` | unhinted outlines, drawn by `Text::paint` |
| baselines on fractions of a pixel, line heights rounded up by Skia | `raster/text.rs` | ascent, descent and gap rounded, leading floored, baseline on a whole pixel, exact line height |
| letter spacing half before each glyph | `raster/text.rs` | all of it after each glyph (0.5 to 1.5 px on spaced labels) |
| the caption card narrower than Chrome's in the reel (since superseded: the card now hugs its widest row, see the Caption card row above) | `raster/chrome.rs` | `text-wrap: balance` kept the box at the capped width, so the card was measured at the capped width; the owner's V10 caption-hug feedback replaced that width in both renderers |
| the cut-off full stop (a clip to the card's content box) | `raster/chrome.rs` | no content-box clip: the spring scale and glow reach the padding |
| end card panel and chips: LIKE chip 4 px narrow, panel 2 px narrow, fractional box edges | `raster/chrome.rs` | borders add to auto widths, boxes pixel-snap, the entrance's fractional rise moves them after |

Whole-frame SSIM against Remotion, all frames (bar 0.995, before this change > after it), measured on the merged code
(SVG `<text>` keeps its unrounded baseline; the end card dim is painted in its IR colour by the float shader). Evidence:
`/home/mani/aideos-linux-home/data/aideos-native-2d-text-parity/` (`runG/parity/<film>-<format>/`, `deliver/`).

| Film, format | Story SSIM min | End card SSIM min | Frames under 0.995 |
| --- | --- | --- | --- |
| iona-receive, long / reel | 0.99458 > 0.99827 / 0.98923 > 0.99875 | 0.97965 > 0.99877 / 0.98056 > 0.99869 | 174 > 0 / 285 > 0 |
| journey-three-characters, long / reel | 0.99457 > 0.99828 / 0.98923 > 0.99875 | 0.97977 > 0.99875 / 0.98061 > 0.99877 | 174 > 0 / 285 > 0 |
| pixels-stage-pip, long / reel | 0.99453 > 0.99819 / 0.98914 > 0.99868 | 0.97986 > 0.99887 / 0.98071 > 0.99892 | 174 > 0 / 285 > 0 |
| pixels-stage-marlo, long / reel | 0.99459 > 0.99827 / 0.98925 > 0.99876 | 0.97986 > 0.99887 / 0.98069 > 0.99887 | 174 > 0 / 285 > 0 |
| journey-j3-j4-dots, long / reel | 0.99465 > 0.99835 / 0.98931 > 0.99883 | 0.97856 > 0.99779 / 0.97986 > 0.99748 | 174 > 0 / 287 > 0 |
| hello-scene, long / reel | 0.98740 > 0.99725 / 0.98495 > 0.99800 | 0.97945 > 0.99856 / 0.98033 > 0.99878 | 476 > 0 / 320 > 0 |
| still-talking (story frames 0-299 and the end card), long / reel | 0.98145 > 0.99325 / 0.98623 > 0.99540 | 0.97959 > 0.99267 / 0.98007 > 0.99551 | 480 > 68 / 389 > 0 |

The 0.995 bar is met on every frame of every film and format except the still-talking long cut, which has 68 of 480
frames under it (frames 0 to 25, 262 to 299 and 4621 to 4626, minimum 0.99267 at frame 4621; story minimum 0.99325); its
reel has 0 of 390 (minimum 0.99540). The minimum of every other row is 0.99725 or higher (hello-scene's story minimum
is 0.99725 long and 0.99800 reel). Those still-talking frames carry the film's own artwork (soft gradients and star
discs, blended through translucent SVG gradients and group opacity layers, where a half-float surface recovered most of
the gap) and moving text cards; on its story frames 74% to 82% of the SSIM loss is outside the text, and the text cards'
words sat about 1 px off Chrome's with heavier stems. Both were later traced and fixed (Chrome's text gamma and the
ligatures Blink turns off for letter-spaced text, [Fonts and text](#fonts-and-text)); the numbers in this table predate
those fixes. A half-float frame surface closed most of the artwork gap (still-talking long
50 frames under the bar, reel 0) but cost a quarter more CPU time, so it was not kept. Cost of the float-shader dim:
about 5 ms a frame on end card frames only (end card frames about 10% slower, story frames unchanged).

### Text parity follow-up (aideos-native-text-parity)

Measured again on main after the reel caption safe zone (#251), which had moved the reel captions and stage and taken
the reel story minimum of the character films from 0.9987 to 0.9971. Same method: every frame of both formats (still-talking:
story frames 0-299 and the end card), ffmpeg `ssim` on the whole frame against a fresh Remotion PNG sequence, the IR
emitted by each binary's own `measure`. Five text causes were measured and fixed (see [Fonts and text](#fonts-and-text)):

| Cause (measured) | What Chrome does |
| --- | --- |
| right-aligned and centred letter-spaced text ls/2 left (the rail timestamp, 1.1 px) | all of the letter spacing after each glyph; Skia drops its half shift on those lines, so the correction is per line |
| letter-spaced words up to 2 px narrow ("transmitting"), moving a whole text card row 1 px | Blink turns `liga` and `clig` off when the letter spacing is not zero |
| light text 3% to 7% heavier, accent text 2% lighter | text contrast 0.2 and gamma 1.2 (Chromium's Linux Skia build) |
| SVG text 1 px high at a 2.2 camera zoom | the baseline exactly on `y` |
| a caption card's second row 1 px high | the row keeps its fractional offset; only the baseline is rounded |

Whole-frame SSIM against Remotion, before > after (bar 0.995). No threshold, tolerance or Chrome golden changed; the
native goldens were remade from the renderer at the same strict tolerance because their text moved toward Chrome.
Evidence: `/home/mani/aideos-linux-home/data/aideos-native-text-parity/` (`before/`, `after/`, `handoff.md`).

| Film, format | Story SSIM min | End card SSIM min | Frames under 0.995 |
| --- | --- | --- | --- |
| hello-scene, long / reel | 0.99725 > 0.99894 / 0.99612 > 0.99917 | 0.99856 > 0.99911 / 0.99859 > 0.99918 | 0 > 0 / 0 > 0 |
| pixels-stage-pip, long / reel | 0.99820 > 0.99873 / 0.99707 > 0.99880 | 0.99887 > 0.99919 / 0.99850 > 0.99921 | 0 > 0 / 0 > 0 |
| journey-j3-j4-dots, long / reel | 0.99836 > 0.99888 / 0.99721 > 0.99896 | 0.99779 > 0.99826 / 0.99577 > 0.99577 | 0 > 0 / 0 > 0 |
| still-talking, long / reel | 0.99325 > 0.99383 / 0.99485 > 0.99515 | 0.99267 > 0.99617 / 0.99506 > 0.99660 | 69 > 49 / 2 > 0 |

Means rose on every row (hello-scene story 0.99795 > 0.99939 long, 0.99737 > 0.99947 reel). What is left is not text:
the 49 still-talking long frames (0 to 25 and 262 to 299) lose to the film's soft gradients and star discs (on its
worst end card frame 94% of the loss lies outside the text, and with gradient dithering off the native frame moves
further from Chrome, 0.99499 > 0.99362), and the dots reel end card minimum (frame 306) is the dots performer under the
end card's fading dim. Two tries were measured and dropped: whole-pixel glyph positioning (hello-scene 0.998 > 0.992)
and turning the gradient dither off.

### End card and gradient parity (aideos-native-text-endcard-parity)

Measured again on main at #352 (e270a978), where the 2D text of the sections above was already at Chrome's placement. Same
method: every frame of both formats (still-talking: story frames 0 to 539 and the end card; the 4621-frame story beyond
that was not compared), ffmpeg `ssim` on the whole frame against a fresh Remotion PNG sequence (two tabs, `AIDEOS_GL=swangle`,
`aideos-render measure` for the text metrics of the emitted IR). What was still under 0.995: the still-talking long cut
(56 of 720 compared frames, story minimum 0.99383), the dots film's end card (2 long and 3 reel frames, minimum 0.99324) and
the node-graph fixture `iona-receive` (204 of 300 long story frames; its reel is above the bar). None of it was text: on
the still-talking frames 79% to 90% of the SSIM loss lay in windows whose pixels differ by one or two levels, that is in
gradients and translucent fills, and the end card loss of the Three films was the held stage. Three causes were measured and fixed (a fourth, a dither phase for the node-graph cards, is described below and was not kept):

| Cause (measured) | Where | What Chrome does |
| --- | --- | --- |
| gradients dithered with another matrix (still-talking story frame 19: 51% of the windows one level apart, 70% of its loss) | `raster/mod.rs` `chrome_dither`, used by SVG gradient fills, `rect.gradient` and the rail scrim | the plain 8 x 8 ordered matrix, row bit from the device row alone, noise added to the premultiplied colour; Skia's CPU dither (`x ^ y`) makes a checkerboard. With it the band's blue channel was equal to Chrome's in every 8-row mean |
| a translucent solid fill one level off on one channel (the still-talking scrim: red and green +0.5, blue -0.06 on average) | `exact_colour` | the premultiplied colour is rounded to 8 bits, half up: `#0A0A0B` at 50% adds 5, 5, 6 (blue 5.52 > 6) |
| the held Three stage sharp under the end card (dots film frame 301: 0.99438) | `raster/hold.rs` | from the card's second frame the stage canvas is a bitmap drawn through the push's scale: a 3 x 3 filter, `[1 6 1] / 8` squared. Fitted by least squares on Chrome's frames 301, 302, 303 and 305 against its frame 300: centre 0.562, neighbours 0.09 to 0.10, corners 0.016, the same on every frame; vector parts of the scene are re-drawn sharp at the new scale and are not filtered |

Whole-frame SSIM against Remotion, before > after (bar 0.995). No threshold, tolerance, golden or Chrome reference changed:
the cargo golden test and the native golden journeys pass at the strict tolerance with the goldens as committed (their frames
do not move beyond it). Evidence: `/home/mani/aideos-linux-home/data/aideos-native-text-endcard-parity/` (`base/`, `v3/`, `v6/` per frame rows, `table.py`).

| Film, format | Story SSIM min / mean | End card SSIM min / mean | Frames under 0.995 |
| --- | --- | --- | --- |
| hello-scene, long / reel | 0.99894 > 0.99895 / 0.99918 > 0.99918 (mean 0.99940 > 0.99941 / 0.99948 > 0.99949) | 0.99934 > 0.99938 / 0.99936 > 0.99939 | 0 > 0 / 0 > 0 |
| pixels-stage-pip, long / reel | 0.99815 > 0.99816 / 0.99830 > 0.99830 | 0.99682 > 0.99719 / 0.99710 > 0.99746 (mean 0.99848 > 0.99894 / 0.99873 > 0.99909) | 0 > 0 / 0 > 0 |
| journey-j3-j4-dots, long / reel | 0.99831 > 0.99832 / 0.99847 > 0.99847 | 0.99429 > 0.99698 / 0.99324 > 0.99582 (mean 0.99742 > 0.99828 / 0.99680 > 0.99789) | 2 > 0 / 3 > 0 |
| still-talking (story frames 0 to 539 and the end card), long / reel | 0.99383 > 0.99766 / 0.99534 > 0.99791 (mean 0.99550 > 0.99803 / 0.99670 > 0.99858) | 0.99634 > 0.99692 / 0.99666 > 0.99695 | 56 > 0 / 0 > 0 |
| iona-receive (node graph), long / reel | 0.99420 > 0.99427 / 0.99771 > 0.99772 (mean 0.99489 > 0.99498 / 0.99819 > 0.99820) | 0.99566 > 0.99567 / 0.99848 > 0.99849 (mean 0.99803 > 0.99874 / 0.99925 > 0.99933) | 204 > 188 / 0 > 0 |

Every frame of every scene film and format is now at or above 0.995. The node-graph fixture `iona-receive` still has 188 of
its 300 long story frames under the bar (minimum 0.99427, glow halos and the card's diagonal gradient bands; it was 204 and
is not text). A dither phase for its cards (the matrix starting at the device pixel below the card's translation) raised every
sampled frame of it by 0.0007 and left 12 under the bar, but it dropped `node-graph-flat` long frame 250 of the protected
`node_graph_native.journey.ts` to 0.99489, so it was not kept: Chrome's layering of the node-graph cards needs a measurement on
more than one film first. The pip row and the 2D rows are unchanged where they have no gradient or translucent fill under the
change; the dots film changed on its end card only.

Two things the table does not hide. The Remotion sequence is not a clean reference for the end card of a Three film: Chrome
draws the stage resampled on every frame from the card's second one (cold stills of frames 301 to 305 all show the filter),
but the two-tab sequence returns some even frames sharp (dots long frame 302 is sharp in the sequence and filtered in a cold
still of the same frame). Native follows the cold stills, so on this sequence its even frames fall a little (dots long 302:
0.99922 > 0.99699) as its odd frames rise (301: 0.99438 > 0.99715); the table reports the minimum over both. And the text
scrim's gradient still differs from Chrome's by a level on about half of its pixels: in the flat part of the scrim (alpha
219/255 over the canvas, still-talking rows 452 to 483) Chrome's output sits about 0.3 level above the floating point blend
of the same colour, a constant that rounding the gradient's output to 8 bits did not reproduce (it made frames 0.002 worse).
That leaves the still-talking frames at 0.9977 or more.

### P4.5 journeys and goldens

The journeys that compared one engine with another were decided one by one, following the captain's answers (the strict
golden tolerance stays and is native against native, never loosened; a Remotion export stays the oracle of the J3
Player-versus-export journeys until a WASM preview exists; a new baseline on the native CPU reference is approved and
is not a looser tolerance). No existing assertion, tolerance, timeout or golden changed. Remotion was then still the
engine of every film the native renderer did not draw and the kill switch (`AIDEOS_RENDERER=remotion`), so the Remotion
checks stayed and the native ones were added beside them; slice 10 of the Remotion removal froze them as native goldens
and removed Remotion.

| Journey | Compared before (Remotion) | After P4.5 |
| --- | --- | --- |
| J1 "J3 determinism" (`j1_pipeline.journey.ts`) | a concurrent, out-of-order Remotion image sequence against each frame rendered cold by Remotion | unchanged, and a new native journey beside it: the real export job (`createNativeRenderer`) over the contact window at one raster thread and at three gives the same decoded frames (difference 0), and each is within 38 dB PSNR (the bar of `tests/video.rs`; measured 44.99 dB or more) of the same frame drawn cold and lossless by `aideos-render --frame`, with scrambled order and a repeated frame byte-identical |
| `character_pixels` Pip and Marlo stage stills | the Remotion stage at contact against the committed Remotion stills in both formats | unchanged (it checks the Remotion stage), and `native_character_goldens.journey.ts` holds the native raster of the same contact frames to the native goldens |
| J3 and J3/J4 Player against export (`j3_j5_stage`, `j3_j4_dots`) | the Player against a Remotion export | unchanged at P4.5: the Remotion export stayed the oracle while the Player ran three.js. Since slice 8 the preview is native ([The Studio preview](#the-studio-preview)) and the oracle is the native export |
| Native goldens (new, `native_character_goldens.journey.ts`) | not covered through the emitter | iona-receive, Pip, Marlo, the J5 film and the dots film, long and reel, every golden frame: built from the package, emitted, drawn by the binary and compared at the strict tolerance; the contact frame must be among the goldens |

The native goldens for Pip, Marlo, the J5 film and the dots film were added with P4.3 and P4.4 to the native golden set
(no new baseline is needed here: the frames did not change). Evidence for the PR is the per-frame whole-frame SSIM
against Remotion at every one of those golden frames (lowest 0.99833, bar 0.995) taken from the full-film runs of the
[2D text parity](#2d-text-parity-with-chrome-aideos-native-2d-text-parity) measurement on the merged renderer. The
native journeys need the release binary: they skip when it is not built, and fail when `CI=true` or
`AIDEOS_NATIVE_TESTS_REQUIRED=1`.

## Phase 2 (node-graph films and the rest)

Phase 2 of the native renderer plan moves what is still on Remotion: node-graph films, the other primitives, devices
and the inset stage, and imported footage. It lands in small steps, each drawn exactly or refused, with Remotion as
the fallback for everything not yet native:

| Step | What | State |
| --- | --- | --- |
| P2.1 | the SVG filter subset of glows and drop shadows (above), which the node-graph canvas uses for its live edges (`CanvasGraph.tsx`, `neonGlow`) and onto which a card's CSS `box-shadow` lowers; scene artwork with such a filter, refused by the loader before and so rendered on Remotion, is now drawn natively | done |
| P2.2a | `aideos.render/5`: colour tracks (fill and stroke, mixed per channel as Remotion's `interpolateColors`) and the `dashOffset` element track on svg nodes, what the node-graph canvas animates (card borders and labels, the edges' travelling packets): schema, loaders and validators in TypeScript and Rust, the evaluator and the raster ([RENDER_IR.md](RENDER_IR.md#colour-and-dash-offset-aideosrender5)); the P2.2b emitter writes it, opt-in | done: nothing changes for users |
| P2.2b | the node-graph canvas in the emitter, flat camera (`backend/renderIr/emitNodeGraph.ts`): `CanvasGraph` lowered to one generated SVG (cards with their 145 degree gradients, border, `box-shadow` list and `backdrop-filter` on the P2.1 filters, edges with the P2.1 glow, labels as SVG text laid out as the flex column lays them out) under the camera `camAt` solves, with arrival, activeness, the beacon pulse, the breathing glow and the travelling packets as element, colour and dash offset tracks ([P2.2b](#p22b-the-node-graph-canvas)); opt-in only (`nodeGraphCanvas`), so node-graph films stay on Remotion | done: nothing changes for users |
| P2.2c | `nativeSupport` accepts node-graph films with the flat camera (and `top-down`), behind the parity journey `backend/journeys/node_graph_native.journey.ts` at 0.995 on every measured frame against Remotion's Chrome (swangle); the gap it closed was not the blur but the layer composite (#324) and the TextReveal underline (#322) ([P2.2c](#p22c-node-graph-films-drawn-natively)) | done |
| P2.3 | the node-graph camera angles other than `flat` and `top-down` (`isometric`, `cinematic-tilt`, `low-angle`, `orbit`: CSS 3D perspective), Render IR `/10` (a 4 x 4 projection on the stage svg node with the layers Chrome composites under it), behind the node-graph parity journey for all six angles in both formats ([P2.3](#p23-the-node-graph-camera-angles)) | done |
| P2.4a | the `blueprint-grid` and `subtle-dots` theme textures, lowered to explicit shapes in the `aideos.render/7` underlay (frame space, under the stage), behind a parity journey ([P2.4a](#p24a-the-pattern-theme-textures)) | done |
| P2.4b | the `paper-fibers` texture of `paper-white`, `parchment` and `charcoal`: Chrome draws it as a flat darkening (the filter's `multiply` blend with the rect's black fill leaves no grain), lowered to that in the `/7` underlay, and a card's backdrop starts from the darkened canvas ([P2.4a](#p24a-the-pattern-theme-textures)) | done |
| P2.4c | a vector scene film on the plain theme canvas, behind a parity journey (a Three stage stays refused) ([P2.4c](#p24c-theme-textures-over-a-scene)) | done |
| P2.5a | the compiler's text card, a `TextReveal` headline followed by its `Body` support copy, with Chrome's `text-wrap: pretty` line breaking, behind a parity journey ([P2.5a](#p25a-body-copy-under-a-headline)) | done |
| P2.5b | the `TokenStrip` device, alone in an inset panel and under a headline on the frame stage (the compiler's device card), behind a parity journey ([P2.5b](#p25b-the-tokenstrip-device)) | done |
| P2.5c | the `LayerStack` device, alone in an inset panel and under a headline on the frame stage, behind a parity journey ([P2.5c](#p25c-the-layerstack-device)) | done |
| P2.5d | a `LayerStack` of 10 or more bars whose "k / n" counter gains a digit mid-sweep (the schema's default 32 bars), behind the same journey ([P2.5d](#p25d-the-layerstack-counter-gaining-a-digit)) | done |
| P2.5e | blocks on a `none` stage (never drawn by `Film.tsx`) no longer refuse a film, behind the node-graph journey ([P2.5e](#p25e-blocks-on-a-none-stage)) | done |
| P2.5f | the six simple structure primitives (Kicker, Divider, IconLabel, ProgressBar, CodeBlock, Card) alone or under a headline on the frame stage, and a Body, a TokenStrip, an unnamed LayerStack, a Plot, a ScaleBar and an AttentionArcs standing alone there, behind a parity journey ([P2.5f](#p25f-the-structure-primitives-and-standalone-devices)) | done |
| P2.5g | multi-block shots and the wrapping guards: the blocks of a panel stack in its flex column in any number and order (`emitColumn.ts`: natural blocks keep their height, a LayerStack, Plot, AttentionArcs, VectorSpace and ScaleBar share the rest), Body copy breaks lines at Chrome's break table for printable ASCII (`lineBreaks.ts`: hyphens, slashes, brackets, `?`), a TokenStrip caption, an AttentionArcs note and a Distribution note wrap to their column (`labelWrap.ts`), a LayerStack takes a prompt and a named stack sits on the frame stage, behind `backend/journeys/multi_block.journey.ts` ([P2.5g](#p25g-multi-block-shots-and-the-wrapping-guards)) | done |
| P2.4d | `anchor` panels over a scene and over a node-graph canvas (still, growing out of their seed, standing, shrinking back with their content clipped by a `/12` group clip, and under the end card), and a Three stage on a textured theme, behind a parity journey ([P2.4d](#p24d-anchored-panels-and-a-three-stage-on-a-textured-theme)) | done |
| P2.6a | the `inset` panel holding exactly one StatCounter on a cut shot that is not the first, in a film with a scene, behind a parity journey ([P2.6a](#p26a-the-inset-panel)) | done |
| P2.6b | the `inset` panel on the first shot, and one that opens on a camera move (its open and close fade, its content's delayed fade and entrance), behind the same journey ([P2.6b](#p26b-the-inset-panel-on-a-camera-move)) | done |
| P2.6 | devices in the inset, an inset with no block (an inset in a node-graph film is not a valid film: the film schema keeps the inset stage for scene films) | planned |
| P2.8a | Render IR `/8` (svg nodes in the overlay, a strict superset of `/7`) and the `Plot` device, alone in an inset and under a headline, behind a parity journey ([P2.8a](#p28a-render-ir-8-and-the-plot-device)) | done |
| P2.8b | the `ScaleBar` device, alone in an inset and under a headline, its svg at its pixel-snapped box, behind a parity journey ([P2.8b](#p28b-the-scalebar-device)) | done |
| P2.8c | the `AttentionArcs` device, alone in an inset and under a headline, behind a parity journey ([P2.8c](#p28c-the-attentionarcs-device)) | done |
| P2.8d | the italic serif (Source Serif 4 Italic, vendored under `native/fonts/`) and the four devices that set it: `Math`, `Distribution`, `MatrixGrid` and `VectorSpace`, behind four parity journeys ([P2.8d](#p28d-the-italic-serif-and-its-four-blocks)) | done |
| P2.8 | VectorSpace, Distribution, MatrixGrid and Math were the serif-font items; see P2.8d | done |
| P2.8e | overlapping node-graph cards (a later card's backdrop blur over the earlier card laid under it) and the remaining SVG filters (P2.1b: none needed, so none added), behind `backend/journeys/node_graph_blur.journey.ts` ([P2.8e](#p28e-overlapping-node-graph-cards-and-the-remaining-svg-filters)); Render IR stays `/12` | done |
| P2.8f | overlapping node-graph cards under the isometric, orbit, cinematic-tilt and low-angle cameras, and a chain of three overlapping cards on a flat or top-down camera, behind `backend/journeys/node_graph_blur.journey.ts`; the later card lit alone over its resting earlier card stays refused (measured and explained) ([P2.8f](#p28f-overlapping-cards-under-camera-angles-and-the-overlap-chain)); Render IR stays `/12` | done |
| P2.7a | Render IR `/9` (the pinned `video` asset, the `video` node drawn in frame space, the text shadow) and the full-screen footage hero: ffmpeg decode with accurate seek and the compositor's own conversion, frame-exact against Remotion's `<OffthreadVideo>`, behind a parity journey ([P2.7](#p27-footage-heroes)) | done |
| P2.7b | Render IR `/11` (image nodes in the overlay) and the editor's clip lanes: imported video clips in a 2D scene film (hidden under the scene's canvas, their sound mixed with trim, speed and volume), linked footage audio clips, footage heroes with sound, image overlays, headline and caption-size text overlays and standalone subtitle cues, behind a parity journey of picture and sound ([P2.7b](#p27b-clip-lanes-and-footage-sound)) | done |
| P2.7c | Render IR `/12` (the group clip) and a footage hero on an `anchor` stage (the anchored panel growing from its seed and closing, over a scene and over a node graph), imported video clips under a Three stage (hidden under its ground plane, their sound mixed), behind a parity journey of picture and sound ([P2.7c](#p27c-anchored-heroes-and-clips-under-a-three-stage)) | done |
| P2.7 | imported video clips under a node-graph canvas (a card's backdrop blur over the footage, with the node-graph blur slice), lower-third, kicker- and body-size text overlays, a still-image or frames-directory hero, the non-hero AnalogyInset | planned |

The paper-rip transition every node-graph film names by default was a retired no-op and is deleted (Remotion removal slice 9), so it needs no
native work. The editor preview is native since slice 8 ([The Studio preview](#the-studio-preview)).

### P2.2b the node-graph canvas

The emitter lowers `CanvasGraph.tsx` for the flat camera (and `top-down`, which draws the same); the other camera
angles (CSS 3D perspective) are drawn since [P2.3](#p23-the-node-graph-camera-angles). Each part is drawn as Chrome draws it, which the parity work below measured:
a CSS border of 1 px or more is drawn at a whole number of pixels rounded down (the card's `1.5px` border is 1 px), line
boxes keep their fractional height (`1.2` at 18 px is 21.6) while each glyph baseline is rounded to a whole pixel, a
painted box (the tag chip) is snapped to whole pixels, `box-shadow` is a Gaussian of deviation blur / 2 (fitted 20.25 for a
40 px shadow and 13.75 for 28 px against Remotion's Chrome), an outer shadow is cut out of the box and an inset one kept in
the padding box, and `backdrop-filter: blur(12px)` is a blurred copy (deviation 12) of what lies behind the card, the
canvas colour and the edges that pass under it, cut to the card (a lit card is 6 to 18% opaque, so it shows; since P2.2c only what is inside the card, mirrored at its edges, see below). The chip
asks for JetBrains Mono 600, which the deleted `remotionTokens.ts` did not load, so Chrome drew 700 and so does the canvas. Remotion's
`interpolateColors` (channels rounded, alpha to three decimals) is reproduced, one hold keyframe per change.

Every render job uses it for a node-graph film (the flat camera since P2.2c, every camera angle since P2.3; see below). Measured on
`test_fixtures/packages/node-graph-flat` (the sample explainer's canvas with only frame and none stages and one
TextReveal, so nothing else refuses it), native frames against Remotion's Chrome (swangle), SSIM by ffmpeg on the stage
(above the caption band), frames 20, 60, 100, 150, 250, 330, 420, 520 and every shot's midpoint 45, 255, 345, 435, 525,
both formats (26 frames): 26 at or above 0.995 once layers are restored with rounding (lowest long 250 0.99570; it was 24
of 26 before, evidence: `docs/evidence/verify/2026-11-26-native-layer-restore-rounding.md`). What remains below the
margin is the tails of the large blurs (glow, shadows and backdrop at 100 to 140 px on screen) about one level off over
wide dark areas, the CPU triple-box blur against Chrome's GPU Gaussian measured in P2.1, plus text anti-aliasing on dark
ground; one lit card's two shadows alone match at 0.9987.

Remotion's own render overflows a two-line label out of its 64 px card (`Multiscale Bottleneck` spills below it); the
canvas draws what Remotion draws, and changing the card is a design decision outside this renderer work.

### P2.2c node-graph films drawn natively

`nativeSupport` accepts a node-graph film (no `film.scene`) at any camera angle (P2.2c drew `flat` and `top-down`;
[P2.3](#p23-the-node-graph-camera-angles) added the other four), and everything else `nativeSupport` checks still applies (P2.2c drew only the
`smooth-dark` theme, which has no texture; [P2.4a](#p24a-the-pattern-theme-textures) added the blueprint grid and the dot matrix and P2.4b the paper grain; panels other than `frame` and `none`, blocks
other than TextReveal and StatCounter, several blocks in a shot and footage stay refused). Cards that overlap (the lit
card's 2% lift included) were refused here, for Chrome's `backdrop-filter` blurs the card behind into the card in front
(measured 0.990); [P2.8e](#p28e-overlapping-node-graph-cards-and-the-remaining-svg-filters) draws them. The journey `backend/journeys/node_graph_native.journey.ts` asks the renderer
choice for both formats of each fixture (native must be chosen; P2.5e added a third, below) and compares their frames with Remotion's stills at the
stage bar 0.995, none left out: `test_fixtures/packages/node-graph-flat` at 20, 45, 60, 100, 150, 250, 255, 330, 345, 420,
435, 520, 525 and an end-card frame, and `test_fixtures/packages/node-graph-cases` (a bright amber accent, small nodes at
a zoom of 9.3, cards 46 units apart, a StatCounter over the canvas) at every shot's midpoint, its lowest sweep frames and
an end-card frame. Every 15th frame of each whole delivered video, long and reel, was measured too: all at or above
0.995 against swangle (node-graph-flat: 95 frames, lowest long 270 at 0.99541; node-graph-cases: 88 frames, lowest long
345 at 0.99510).

A card's backdrop is drawn as Chrome draws it: Chrome blurs only what lies inside the card's border box, with mirrored
edges (measured: light just outside a card never reaches its backdrop, and a bar 6 to 12 px inside the edge reads 79 at
the edge, as a mirror gives, where a clamp would give 47). The canvas copies what is behind the card (the canvas colour
and the edges passing under it), clips the copy to the box, adds its mirror images across each edge and corner, blurs
that and clips it to the rounded box. Each copy draws only the edges that can reach the blur's filter region through it
(36 units, 3 x the 12 px deviation, from the box edge), so the many copies stay small and the pixels are the same. SVG `feGaussianBlur` itself ignores `edgeMode` in Chrome (none, mirror and
duplicate draw the same), so the native SVG subset still refuses it and the mirror is built from plain SVG.

What closed the gap was not the blur. The reference is Remotion's Chrome with `AIDEOS_GL=swangle` (CI and the goldens),
whose GPU raster blends a layer in floating point and rounds: native layer restores were truncating (fixed in #324), and
the TextReveal underline is placed on whole pixels as Blink paints it (#322). Measured against swangle: a CSS
`box-shadow` is an exact Gaussian of deviation blur / 2 with the deviation in device pixels capped at about 128 (a
40 px shadow at a 6.9 zoom, nominal 138, fits 127.5); an SVG `feGaussianBlur` is an exact Gaussian with no cap (fitted
138.0 for 138); native's CPU blur (Skia's three-box approximation) is slightly darker near the edge and lighter past
1.5 deviations (at 2 deviations 0.0157 against 0.0228). Neither is needed for the bar, and both would change how scene
artwork filters draw (P2.1), so a GPU-shaped Gaussian and the 128 px cap are left for a later step if a film needs them.
A default Remotion render (`AIDEOS_GL` unset, `angle`) on a host without a GPU falls back to Chrome's software raster,
which paints shadows and layers with Skia's truncating 8-bit blitters; native matches the swangle reference, not that
fallback.

### P2.3 the node-graph camera angles

`CanvasGraph` sees the canvas through a camera angle (`theme.cameraAngle`, or a shot's own `cameraAngle`): its frame-sized
outer div has a CSS `perspective` (about the frame centre) and its inner div the camera's `translate` and `scale` followed by
the angle's transform functions (`isometric`: 1600 px, `rotateX(26deg) rotateY(-14deg) rotateZ(3deg)`; `cinematic-tilt`:
1200 px, `rotateX(14deg) rotateZ(-3.5deg)`; `low-angle`: 1000 px, `rotateX(-18deg) translateY(25px)`; `orbit`: 1400 px and
a rotation that turns every frame). `camera.ts` keeps them as data (`cameraAngleView`), which CanvasGraph writes as CSS and
the emitter lowers to a column-major 4 x 4 (the CSS Transforms matrices, rotating about the canvas origin), so the two
cannot disagree. A shot's drift and the end card's push are 2D scales about the frame centre, which commute with the
perspective about the same point, so the IR camera keeps them; native composes perspective, camera, placement and the
angle's matrix with Skia's `M44`. The geometry matches the quads Chrome reports for its layers to the printed digit.

Drawing the canvas as vectors through that matrix is not what Chrome shows (measured 0.920 at the isometric close-ups):
Chrome composites each card and the edges' `<svg>` as layers of their own in the 3D context and stretches their textures
through the projection. The `/10` projection names those layers, and native draws each one the way the compositor does,
measured from DevTools traces of Remotion's own browser (cc layer snapshots, the recorded layer pictures and viz's render
passes and quads):

- **Raster scale.** A layer under a perspective is rastered at `cc::LayerImpl::GetIdealContentsScale`'s scale: the larger
  side of the projected unit square at the layer's origin, capped so five 256 pixel tiles cover the layer
  (`1270 / max(width, height)`), rounded to a whole number, at least 1. The edges' `<svg>` (about 864 units wide) is
  rastered at 1 at every zoom; a card at 2 to 5.
- **Bounds.** A card's layer is its border box grown by its box shadows (1.5 times the blur radius, moved by the offset): a
  resting card 36 units sideways, 28 above and 44 below, a lit one 60 sideways, 44 above and 76 below. The edges' layer is
  the `<svg>` box joined with each painted path as Blink bounds a stroked path (its tight box grown by half the stroke width
  times the miter limit, 4) and a live edge's filter region.
- **The card's render surface and its bypass.** A card has a `backdrop-filter`, so viz draws it through a render pass in the
  card's own plane, which under a perspective has one pixel per unit (`ComputeTransform2dScaleComponents` falls back to the
  device scale when the screen transform has perspective). Viz skips a pass that holds one quad and draws that tile
  straight through the projection (`SkiaRenderer::CanPassBeDrawnDirectly`), so a card whose visible part lies in one GPU
  raster tile keeps its raster scale (the wide shots), while one spanning several (a 4x card at a close-up spans three
  1408 x 288 tiles) goes through the one-pixel-per-unit pass and looks blocky on screen. Native reproduces the GPU tile size
  (`cc::TileSizeCalculator`: the viewport as the base tile, height divided by 1, 2 or 4 by the content width, one border
  texel, rounded to 32 then clamped to the content rounded to 64), the tile grid (`cc::TilingData`) and the card's visible
  rect (the viewport projected back onto the card's plane, enclosing whole units).

Measured against Remotion's Chrome (swangle), SSIM on the stage: on fixtures `node-graph-{top-down,isometric,cinematic-tilt,
low-angle,orbit}` (`node-graph-flat` seen through each angle), every 30th frame of both delivered videos is at or above 0.995:
lowest isometric 0.99600, cinematic-tilt 0.99648, low-angle 0.99742, orbit 0.99644 (all long frame 270, the lit card at a
6.8 zoom) and top-down 0.99542 (the flat path, as before); reel lowest 0.99705. Before the layers the isometric close-ups measured 0.920 to 0.949;
with layers but no surface rule 0.940; with a pass at every zoom the wide shots fell to 0.993. The journey
`backend/journeys/node_graph_native.journey.ts` asks the renderer choice for each angle fixture in both formats (native must be
chosen) and compares every shot's midpoint, the lowest frames of the sweep and an end-card frame at the stage bar.

Not modelled, because no measured frame needed it: the card's backdrop is still the P2.2c copy of what lies behind it in the
card's plane (Chrome reads it in screen space), and an edge whose paths would make the edges' layer too sparse is split into a
layer of its own in Chrome (`node-graph-flat`'s dashed long edge), which native keeps in the edges' layer at the same raster
scale of 1.

### P2.4a the pattern theme textures

`Film.tsx` draws the theme texture under the canvas, at the texture layer's opacity (`blueprint-grid` 0.45, `subtle-dots`
0.35), scaled with the canvas by the end card's push but not by the shot drift. The emitter lowers each pattern to
explicit shapes in one frame-sized SVG (`backend/renderIr/emitThemeTexture.ts`) and places it in the `aideos.render/7`
underlay, so the native renderer draws it between the background colour and the stage. A pattern tile in Chrome draws only
what lies inside the tile: a stroke centred on the tile's top and left edges keeps its inner half, so the blueprint
grid's 0.5 px minor lines are 0.25 px wide and its 1 px major lines 0.5 px wide, starting on the tile edge. Measured
alone against Remotion's Chrome (swangle), a whole frame of each texture: blueprint SSIM 0.99997, dots 0.99994, no
pixel more than one level apart. Under the end card's slow push Chrome resamples the texture layer (rastered once, scaled
with bilinear sampling) rather than redrawing it, so a top-level underlay group is drawn the same way (see
[RENDER_IR.md](RENDER_IR.md#the-underlay-aideosrender7)); before that the end-card frames of the blueprint fixture measured
0.990 to 0.995, after it 0.997 and above. The journey `backend/journeys/theme_textures.journey.ts` asks the renderer
choice for both formats of `test_fixtures/packages/node-graph-blueprint` and `node-graph-dots` (node-graph-flat on each
theme; native must be chosen), and since P2.4b `node-graph-paper` and `node-graph-charcoal`, and compares 21 frames of each
(20, 45, 150, 255, 345, 435, 525, 570, 600 and the end card's 660 and 749 long, 645 reel) with Remotion's stills at the
stage bar 0.995, none left out.

`paper-fibers` (P2.4b) is `feTurbulence` lit by `feDiffuseLighting` and then `feBlend mode="multiply" in="SourceGraphic"`,
where `SourceGraphic` is the rect's default black fill: black multiplied by anything is black, so Chrome draws no grain,
only the black rect at its 0.8 opacity in the 0.28 layer. Measured in Chrome on `paper-white`, `parchment` and `charcoal`:
one flat colour over the whole frame (248, 246, 240 becomes 193, 191, 187). It is lowered to exactly that: a black rect at
0.8 in a layer at 71/255, the 8-bit opacity Chrome composites (0.28 itself gives 192). A card's backdrop blurs what lies
behind it, so for these themes its copy starts from the darkened canvas, not the theme's canvas colour (that alone took
paper-white long 285 from 0.965 to 0.995). Every 15th frame of `node-graph-paper` and `node-graph-charcoal`, long and reel:
all at or above 0.995 (lowest 0.99513 and 0.99559).

Native theme textures apply to node-graph films. A [2D scene](#p24c-theme-textures-over-a-scene) and a
[Three stage](#p24d-anchored-panels-and-a-three-stage-on-a-textured-theme) use the plain theme canvas.

### P2.4c theme textures over a scene

Both renderers use the plain theme canvas under the assets of a 2D scene. `Film.tsx` skips its theme texture
layer for a 2D scene, and the native emitter omits the underlay. The authored ground stays in scene space, so
a landscape raster centered on the square can expose canvas at an edge in Long and below the raster in Reel.
The rail-off journey (`backend/journeys/rail_off.journey.ts`) also measures the band where the rail would sit.
The earlier emitter drew the theme texture there and reached SSIM 0.96886 against the plain canvas in Reel.

The scene textures journey (`backend/journeys/scene_textures.journey.ts`) pins native selection and compares
21 sampled frames each for the `scene-paper-white` and `scene-blueprint` SVG fixtures. An earlier comparison
against Remotion (swangle) sampled every 15th frame of both formats through the end card and measured
a minimum of 0.99847 across 118 frames. The journey also compares captioned scenes with a 1920 x 1080
raster on a 1920 x 1920 stage in `paper-white` and `charcoal`. The fixed crops (1920 x 780 for Long,
1080 x 1400 for Reel) include exposed canvas. The Reel crop includes the default caption card and rejects a
render with captions switched off. Every sampled native and Remotion pair must reach SSIM 0.995.

### P2.4d anchored panels and a Three stage on a textured theme

An `anchor` panel is the panel `Film.tsx`'s `Stage` grows out of the node a shot looks at (a node-graph film: the node's box
projected through the camera at the shot's last frame) or out of a scene film's frame (the stage card shrunk by 4% each side).
Its geometry and timing now live in one module, `src/dl/stagePanel.ts`, which `Film.tsx` and the emitter both read: the
border box at a frame (the stage card at rest; off a cut it grows from its seed with the ease-out-expo `open` over the camera
move and shrinks back with `close` over the shot's last 420 ms), its opacity (`min(1, 1.4 * open) * (1 - close)`), and its
content's fade (linear over the move's last 45%) and start. The footage hero's panel (P2.7c) reads the same module.

The emitter (`anchorPanel` in `emit.ts`, chrome in `emitPanel.ts`) cuts the shot's frames into runs over which the box and
the content's fade hold: one group per frame while the panel moves, one group while it stands. Each run paints the panel as
Chrome paints it, in Blink's pixel-snapped border box: the CSS drop shadow `0 16px 40px rgba(0, 0, 0, 0.35)` as a generated
SVG asset (the node-graph cards' outer-shadow filter: blurred at half the blur radius, offset and cut out of the rounded box),
the surface fill and the 1 px hairline border, then a scene film's text scrim and the shot's blocks laid out in that run's
content box (5 grid inside the border), all inside a `/12` group clip at the padding box (`overflow: hidden`). A column taller
than a shrinking panel overflows both ways, as Chrome's centred flex column does, and the clip cuts it. The panel's opacity is
one track on the whole panel, so shadow, face and content composite as one layer, as CSS opacity does. An anchored panel with
no block is drawn as its empty box.

Under an anchored panel a node-graph canvas dims to 0.28 (`canvasOpacity`), which made one more Chrome rule visible: an
element with `opacity` below 1 is the backdrop root of the `backdrop-filter`s inside it (CSS Filter Effects 2). While the canvas
is dimmed, a card's backdrop holds only what the canvas painted before it (the edges), not the colour under the canvas, so the
edge under a card shows through around its blurred copy. `emitNodeGraph.ts` hides the flat base of each backdrop copy on every
frame the canvas opacity is below 1 (before this, the shrinking `unet` panel of the fixture measured 0.9940 to 0.9954 on the
frames where it uncovers its node; after it, 0.9985 and above). Under a `frame` panel the canvas dims to 0.03, where the
difference is below one level.

A Three stage draws its ground plane (`SceneStage`'s first SVG plane, `transparentBackground` false) with the opaque theme
canvas over the whole frame, so the theme texture `Film.tsx` draws under it never shows: the native emitter writes no
underlay and the Three stage on a textured theme is drawn natively with the plain theme canvas, like a 2D scene
([P2.4c](#p24c-theme-textures-over-a-scene)).

An `inset` panel in a node-graph film stays refused: the film schema keeps the inset stage for scene films, so such a film
never parses and Remotion cannot render it either.

The journey `backend/journeys/anchor_inset.journey.ts` asks the renderer choice for both formats of three fixtures (native
must be chosen) and compares their frames with Remotion's stills (swangle) at the stage bar 0.995, none left out:
`test_fixtures/packages/anchor-panels` (a scene film: an anchored headline on the first shot, and a headline over a counter
growing on a pan, standing and shrinking back), `node-graph-anchors` (node-graph-flat with three anchored panels: a headline
over Body copy growing out of its node on a pan, a counter on a cut, and the last shot's headline growing on a zoom-out and
shrinking under the end card) and `three-blueprint` (the legacy-iona-p0 Three stage on the `blueprint` theme).
Measured against Remotion (swangle) on all 124 journey frames (43, 65 and 16): all at or above 0.995, lowest 0.99847 for
`anchor-panels` (long 264, the panel shrinking), 0.99609 for `node-graph-anchors` (long 90, the shot's first frame) and 0.99920
for `three-blueprint`. Two gaps found on the way lie outside this step and stay open: the headline "It used to be a U-Net."
measures 0.9914 against Chrome on a plain `frame` stage too (its words sit about a pixel left of Chrome's: headline
measurement), and a node-graph camera on the `payoff` node of node-graph-flat with no panel at all measures about 0.995 where
a lit curved edge crosses the card (the node-graph canvas). The fixture uses a measured headline and looks elsewhere.

### P2.5a Body copy under a headline

The compiler's text card is a headline and, when a beat has a second on-screen line, its support copy (`design.ts`
`buildTextBlocks`: a `TextReveal` then a `Body`). `Film.tsx` stacks them in the stage's centred column (a 2.5-grid gap,
`justify-content: center`). `Body` sets Geist 400 at the body size in the muted colour, left-aligned, in a box as wide as its
text up to its measure (680 px on the long frame, the stage on the reel) and centred, with `line-height` 1.5 and
`text-wrap: pretty`. Its line breaks are the hard part:

- Chrome's `text-wrap: pretty` is Blink's `ScoreLineBreaker`, ported in `backend/renderIr/bodyWrap.ts`: the greedy breaker, then,
  when the paragraph's last line is a single word narrower than a third of the line, a dynamic programme over the last four
  lines (squared slack per line, a free last line, a per-line penalty of `4 * width * size`, an orphan penalty on the last break),
  kept only when it finds as many lines; single precision as Blink.
- Remotion's Chrome runs with `--font-render-hinting=none`, so glyphs are placed at subpixels. Its Geist 400 advances at 24 px
  equal the native shaper's at 24 px, but at 33.6 px (the long frame's body size) they equal the native shaper's at 33.585 px
  (measured over every word prefix of 400 sentences: all 2402 within 1/64 px at 33.585, 37 at 33.6). The emitter measures the
  copy at that size for breaking and placing words (`CHROME_BODY_ADVANCE_SIZE`); a body size with no measured advance size is
  refused.
- Line-break differential against Remotion's Chrome (a probe page with the same CSS and launch flags): the same lines for all
  400 sentences in both formats, the pretty pass changing 87 of them on the long frame and 42 on the reel.

Each word is a text node at Chrome's position (the next word starts where the paragraph's width up to it, less its own width,
ends), and the block enters as one, 70 ms after the headline. The fixture `test_fixtures/packages/text-cards` (a scene film)
has three cards: copy the pretty pass re-breaks in both formats, a wrapping headline over four lines of copy, and one line of
copy. Measured against Remotion (swangle), 86 frames over both formats (every 10th frame across the cards, the shots around
them and the end card): all at or above 0.995, lowest 0.99848. The journey `backend/journeys/text_cards.journey.ts` pins native
selection and 27 of those frames. A `Body` on its own on the frame stage is native since [P2.5f](#p25f-the-structure-primitives-and-standalone-devices); any number of blocks per shot is native since [P2.5g](#p25g-multi-block-shots-and-the-wrapping-guards). The first version drew only white-space
line breaks between measured word shapes (each word, the copy split at white space, an optional opening `(`, `"` or `'`, then
letters and digits with optional internal groups of one `.`, `,` or `'`, then an optional closing mark and an optional single
trailing `. , ; : ! ?`), found by two differentials (400 generated sentences of letters, and 400 more with digits and the
punctuation, 397 carrying at least one: every word-prefix width within 1/64 px and the same line breaks in both formats). Since
P2.5g the Body breaks at Chrome's full break table for printable ASCII, so that word-shape refusal is gone.

### P2.5b the TokenStrip device

`TokenStrip` (devices.tsx) is a wrapping row of mono chips (0.9 of the body size, one grid by 1.5 grid of padding, a 1 px
border, the chip radius times 0.6, a one-grid gap) and an optional label-style caption two grids below. The block is as wide as
its widest content up to its column and centred in it; chips wrap greedily and sit at the left of each row. A sweep runs
linearly from the entrance's end to one camera move before the shot's end: a chip is off (sunken fill, rule border, muted text)
until the sweep reaches it, then on (an accent fill at 0.1 rising to 0.18 as the sweep crosses it, an accent border at 0.5,
ink text); a `lit` chip is on from the start at 0.22. The emitter draws each chip state as a group shown over its frames, the
rising fill as an opacity track. Two Blink details measured on the way:

- Blink paints a box's background and border pixel-snapped (each edge rounded to a whole pixel); unsnapped chips smeared the
  1 px border over two rows.
- Blink's `line-height: normal` is the rounded ascent plus the rounded descent: 28 px for JetBrains Mono at the reel's 21.6 px,
  where the native line metrics round the sum (29). With both, the lowest frame went from 0.99553 to 0.99833.

JetBrains Mono gives every Latin glyph a 0.6 em advance, so `nativeSupport` computes a caption's width without measuring.
A caption that would wrap was refused here and is drawn line by line since P2.5g. The fixture `test_fixtures/packages/token-strips` (a scene film) has a TokenStrip alone in an
inset that opens on a pan (eight chips, three `lit`, wrapping to two rows on the long frame) and a headline over a TokenStrip on
the frame stage. Measured against Remotion (swangle), 114 frames over both formats (every 6th frame through both strips, the
shots around them and the end card): all at or above 0.995, lowest 0.99833. The journey
`backend/journeys/token_strips.journey.ts` pins native selection and 33 of those frames. A TokenStrip alone on the frame stage is native since P2.5f, and with any other blocks and a wrapping caption of printable ASCII since P2.5g.

### P2.5c the LayerStack device

`LayerStack` (devices.tsx) grows (`flex: 1`) into all the height its column leaves: alone in an inset it fills the panel's
content box, and under a headline the column has no free space to centre, so the headline sits at the stage's top and the
stack fills the rest below the 2.5-grid gap. It is a stack of equal bars (`flex: 1`; a 6 px gap and a 28 px minimum for named
layers, 3 px and 3 px for an anonymous `count`) 640 px wide for named layers or 460 px otherwise, at most 80% or 60% of the
column, beside a label column (the top label, the lit step as "k / n" in the accent, the bottom label, spread top to bottom),
the two centred together with a 2.5-grid gap. A linear sweep over the shot lights one bar at a time (from the bottom for named
layers, from the top otherwise), marked by a 5 x 10 px accent tab 14 px to the stack's left. Named bars carry their label and
dimension in mono at 0.85 of the body size. The emitter draws each bar unlit before and after its lit step and lit within it,
and the counter and tab once per step; bar boxes are pixel-snapped and mono lines use Blink's `line-height: normal`, as P2.5b
measured. The fixture `test_fixtures/packages/layer-stacks` (a scene film) has five named layers alone in an inset that opens
on a pan and a headline over an anonymous stack (eight bars in P2.5c, twelve since [P2.5d](#p25d-the-layerstack-counter-gaining-a-digit)). Measured against Remotion (swangle), 114 frames over both formats
(every 6th frame through both stacks, the shots around them and the end card): all at or above 0.995, lowest 0.99840. The
journey `backend/journeys/layer_stacks.journey.ts` pins native selection and 33 of those frames (39 since P2.5d). A LayerStack alone on the frame
stage is native since P2.5f (unnamed layers only), and with any other blocks, a prompt and named layers since P2.5g. A LayerStack stays refused when its stack, 2.5-grid gap
and label column (the widest of the top label, the bottom label and the "n / n" counter, mono at the label size plus 0.14 em
letter spacing) exceed the column, because Remotion then shrinks the stack, and one with a named bar whose label, a grid and
its dimension (mono at 0.85 of the body size) exceed the bar's content width, because the text overflows or wraps; neither is
measured against Remotion. A LayerStack of 10 or more bars whose counter gains a digit at 10 was refused here and is drawn since P2.5d. A named LayerStack in an inset whose bars' minimum heights (28 px each with a 6 px gap) exceed
the panel's content height (the region less the border and 3 grid of padding on each side) is refused, because Remotion's panel
clips the overflow. A named LayerStack under a headline on the frame stage is drawn since P2.5g. Since P2.5g every LayerStack,
named or anonymous (a `count` stack: 3 px bars with 3 px gaps), is also checked against its share of the panel's column, and one whose
minimum height exceeds it is refused (its bars would overflow into the next block). `emit.test.ts` asserts each refusal by its reason.

### P2.5d the LayerStack counter gaining a digit

The LayerStack's label column is `flex: none`, as wide as its widest line at each step, and the stack and column are centred
together, so when the "k / n" counter gains a digit at k = 10 (and is the column's widest line) the column widens by one label
character and the whole stack moves left by half of it. The emitter draws the stack once per column width, each over the
frames that width holds (one width, as before P2.5d, emits the same document). Chrome's JetBrains Mono advance at the long
frame's 16.8 px label size is 0.09% narrower than the native shaper's (it equals the native shaper's at 16.7813 px, measured over
300-glyph runs; 12 px is exact), and here that decides the pixel snapping: the stack's left edge after the shift is 676.53 in
Chrome (snapped to 677) but 676.49 with native widths (676), which put 24 frames under the bar (lowest 0.99335). Label widths in
the column are measured at Chrome's advance size (`CHROME_MONO_ADVANCE_SIZE`). The layer-stacks fixture's device card now has
twelve bars with short labels, so its counter reaches 10 mid-shot (frame 426). Measured against Remotion (swangle), 142 frames
over both formats (the P2.5c sweep plus every 2nd frame 430 to 470): all at or above 0.995, lowest 0.99840. The journey adds
frames 426, 440 and 460.

### P2.5e blocks on a none stage

`Film.tsx`'s `Stage` returns nothing for a shot whose stage is `none`, so that shot's blocks never reach the frame; the
screenplay compiler (`backend/scriptIntake.ts`) still leaves its primitive blocks (a CodeBlock, a ProgressBar, a Kicker and
so on) on the first shot of every other segment, which it gives a `none` stage. `nativeSupport` no longer refuses a film for a
block it would never draw. Two things on a `none` shot stay refused: an `AnalogyInset` (its full-screen hero played from a
frames directory is overlaid by `Film.tsx` on any stage) and footage. The fixture `test_fixtures/packages/node-graph-quiet-blocks`
is node-graph-flat with a CodeBlock, a ProgressBar, and a Kicker, Divider and IconLabel on its `none` shots. Measured against
Remotion (swangle), every 15th frame of both formats through the end card (90 frames): all at or above 0.995, lowest 0.99541,
as node-graph-flat itself measures. The journey `backend/journeys/node_graph_native.journey.ts` adds the fixture with 16 frames.

### P2.5f the structure primitives and standalone devices

`backend/renderIr/emitCards.ts` lowers `Kicker`, `Divider`, `IconLabel`, `ProgressBar`, `CodeBlock` and `Card` (primitives.tsx), alone or as the support block under a headline on the `frame` stage. Each is a block-level flex item of the stage's centred column: it shrinks to its max-content width, is centred in the stage and has its natural height (the headline pair's 2.5-grid gap and centring are `columnTops`, which now asks `simpleBlockLayout` for the block's height). One entering group (the rise of 12 px and the fade) holds the nodes; every box is placed at Blink's pixel snapping.

| Block | What is drawn |
| --- | --- |
| `Kicker` | the 9 px accent square (radius 2) and the uppercase label (mono, letter spacing 0.14 em, accent), centred on the row |
| `Divider` | nothing: it is a 1 px box with no content, which a centred column shrinks to no width, so only its height and its 1-grid margins take room |
| `IconLabel` | the 22 px box (1 px `rule(2)` border, radius 0.7 chip) with its 8 px accent square, and the muted mono caption-size label |
| `ProgressBar` | the muted uppercase label and the accent percentage (space-between, so the block is as wide as the two), the 4 px `rule()` track with its accent fill growing over 900 ms (the track's pill clip: a rounded left cap, a square right end short of full width, drawn as two rects) and the optional chapter ticks (flex-sized spans, accent up to the value); one group per (percentage, snapped fill width) state. With no label the block has no width and draws nothing |
| `CodeBlock` | the surface, the 1 px `rgba(245, 245, 245, 0.10)` border (radius inner + 4), the optional caption (muted, caption size) and language (accent, fixed 10 px, uppercase; alone it sits at the start) header and one mono line per code line. Remotion paints the code in the ink colour alone, so there are no syntax token colours to draw |
| `Card` | its CSS box shadows as a generated svg (the P2.1 outer shadow filters, the glow under the drop shadow for an active card), the surface (an active card an accent wash), the border (Chrome draws the `1.5px` border at 1 px), the 9 px bold mono tag chip, the 600 weight title and the optional muted body |

Refused, with a reason, instead of guessed: text outside printable ASCII (Chrome would use a fallback face), a `Card` with no `tag` (its default tag opens with a symbol glyph from a fallback font), a block wider than its column (Chrome would wrap or clip it, found when the emitter measures), a `CodeBlock` with a tab or a trailing newline, text of white space only (Chrome lays it out as an empty box; a `CodeBlock`'s code is exempt), and more than 12 chapters. A `CodeBlock` caption and language are collapsed and trimmed as Chrome does. The device blocks that stood alone were refused as "not measured": a `Body`, a `TokenStrip`, an unnamed `LayerStack`, a `Plot`, a `ScaleBar` and an `AttentionArcs` on their own on the frame stage are measured now and drawn (a named `LayerStack` on the frame stage was refused here and is drawn since P2.5g).

`src/dl/primitives.tsx`'s `CodeBlock` set its code in the `code` element, whose user-agent `monospace` family replaced the `pre`'s JetBrains Mono, so Remotion drew it in whichever fixed-width face the host's fontconfig names. The element now sets the design language's mono (`MONO`), the face the native renderer draws; before that the two differed in glyph shapes (stage SSIM 0.9973, centre 0.9924 on the multi-line block) and the result depended on the host.

The fixture `test_fixtures/packages/code-cards` has one frame shot for each of the above (alone and under a headline, an idle and an active Card, three CodeBlock headers, three ProgressBars) and for the six standalone devices. Measured against Remotion (swangle), 60 frames of each format (each shot 10, 45 and 85 frames in): all at or above 0.995, lowest 0.99920 (reel frame 445). The journey `backend/journeys/code_cards.journey.ts` holds every one of them.

### P2.5g multi-block shots and the wrapping guards

Film.tsx puts a panel's blocks in one flex column (centred, `gap` 2.5 grid, children centred across). `backend/renderIr/emitColumn.ts` solves it for any number of blocks in any order: a block of natural height (TextReveal, Body, TokenStrip, Math, Distribution, MatrixGrid, StatCounter, the six P2.5f primitives) keeps it, and a `flex: 1` block (LayerStack, Plot, AttentionArcs, VectorSpace, and the ScaleBar with its 260 px cap) takes an equal share of what is left, a capped one stopping at its cap. A column of natural blocks taller than the panel (Chrome overflows it both ways), a MatrixGrid or Distribution larger than its panel and a LayerStack whose bars (28 px with a 6 px gap when named, 3 px with a 3 px gap when anonymous) do not fit its share are refused when the shot is emitted (`NativeUnsupportedError`, so the film stays on Remotion). The emitted IR of every earlier fixture is byte-identical.

Body copy breaks at Chrome's break table, `backend/renderIr/lineBreaks.ts`: between two non-space printable ASCII characters a line may end only after `?` (before anything but a closing or terminal mark, a quote or `/`), after `-` (before anything but a terminal or closing mark, `/` or `$`; before a digit only when a letter or digit precedes the hyphen), and after a closing or other mark before an opening bracket or `<`; a line always may end after a space and never before one. The table was read off Chrome's own layout (a 1 px wide box makes every break opportunity end a line) over every ASCII pair and triple, 25000 four-character strings and 15000 word-shape strings, 434179 pairs with no difference. The Body lays out the pieces between those breaks (a hyphenated word may break after its hyphen, `text-wrap: pretty` unchanged), so the measured-word-shape refusal is gone; text outside printable ASCII stays refused. The body sizes are the two a format has (24 and 33.6 px), both measured, so the size guard cannot fire.

A TokenStrip caption, an AttentionArcs note and a Distribution note are label-style blocks as wide as their column: one that does not fit wraps with Blink's greedy breaker over the same table (`labelWrap.ts`), line by line, and the block grows by the lines. A LayerStack prompt is the same label above the stack row. Only the inset panel's narrow column makes a schema-valid caption (60 characters at most) wrap.

Still refused, with their reasons: a LayerStack whose stack, gap and label column are wider than the column (Chrome shrinks the stack) or whose bar text does not fit one line; a Body with any character outside printable ASCII, even when it fits one line (white space is only space, tab and newline, so a no-break or other Unicode space is such a character); and a multi-block inset panel, which the schema does not allow (an inset carries exactly one device). The fixture `test_fixtures/packages/multi-blocks` has 28 frame shots of two to four blocks (five of them Body paragraphs full of hyphens, slashes, brackets and `?`) and four inset shots (a wrapping TokenStrip caption, AttentionArcs note and Distribution note, and a LayerStack with a prompt); `backend/journeys/multi_block.journey.ts` pins native selection and every measured frame at SSIM 0.995 or better in both formats.

### P2.8a Render IR /8 and the Plot device

The svg devices (Plot, ScaleBar, AttentionArcs, VectorSpace, Distribution) are SVG elements inside a card or an inset, which
the Render IR could not hold: svg nodes belonged to the stage. `aideos.render/8` (Firstmate decision 042) is `/7`'s structure
with one rule changed: the overlay may also hold svg nodes, drawn in frame pixels where they sit in the overlay's order (see
`docs/RENDER_IR.md`). The renderer draws them with the stage's svg drawing; the unsupported-version example moved to `/9`.

`Plot` (primitives.tsx) is a 520 x 300 SVG: three quarter grid lines, the axes, a Catmull-Rom curve through the points (the
spline moved to `src/dl/plotSpline.ts`, shared by the component and the emitter), dashed by its numeric length and drawn on
by its dash offset over 2600 ms (ease-out-expo), a dot that travels along it, and mono labels at 11 units. It grows (`flex: 1`)
into the height its column leaves, like a LayerStack, and the SVG scales to fit (`preserveAspectRatio` meet). The emitter
generates its asset (`backend/renderIr/emitPlot.ts`) and places it as an svg node in the card, at the meet scale and offset,
with dash offset, translate and opacity element tracks. Chrome clips an svg element's content to its own box: a width-limited
plot's y label (drawn left of the axis, at x < 0 in plot units) was cut to "tency" in Chrome and drawn whole natively, so the
asset clips its content to the element's box in plot units (a `clipPath`). The fixture `test_fixtures/packages/plots` (a scene
film) has a Plot alone in an inset that opens on a pan and a headline over a Plot on the frame stage. Measured against Remotion
(swangle), every 4th frame through both draw-ons plus the shots around them and the end card: all at or above 0.995, lowest
0.99831 (re-measured on 120 frames after P2.8b put the svg's box on a whole pixel, see [P2.8b](#p28b-the-scalebar-device); 0.99834
before). The journey `backend/journeys/plots.journey.ts` pins native selection and 39 frames. A Plot alone on the frame stage is native since P2.5f, and with any other blocks since P2.5g.

### P2.8b the ScaleBar device

`ScaleBar` (devices.tsx) is a 520 x 150 SVG: an axis with ticks and mono tick labels, and a bar 5 tall with rounded ends (a
rect with `rx` 2.5) that grows with the shot's sweep (`useSweep`, linear) times its value, its label riding the bar's end. It
grows (`flex: 1`) up to a 260 px `max-height`, so the column centres it (with its headline, as a text card's column does), and
the SVG fits the box as `preserveAspectRatio` meet does. The emitter (`backend/renderIr/emitScaleBar.ts`) draws the bar's pill
as a 5-unit stroke with round caps along its centre line, revealed by its dash offset (exactly the grown pill; hidden while the
bar has no width), and moves the label by an x translation. Measured on the way: Blink paints a replaced element (the svg) at its
pixel-snapped box, so the viewBox mapping starts on a whole pixel; drawn from the fractional column position, the long device
card measured 0.99408, snapped 0.99866. The snap is shared with Plot (its frame-card frames rose, its lowest is 0.99831). The
fixture `test_fixtures/packages/scale-bars` (a scene film) has a ScaleBar alone in an inset that opens on a pan and a headline
over a ScaleBar. Measured against Remotion (swangle), every 4th frame through both shots plus the shots around them and the end
card (162 frames): all at or above 0.995, lowest 0.99848. The journey `backend/journeys/scale_bars.journey.ts` pins native
selection and 39 frames.

### P2.8c the AttentionArcs device

`AttentionArcs` (devices.tsx) is a 560 x 240 SVG: a baseline, the tokens in mono 16 (the focus in the accent), and one arc per
link (the strongest in the accent at 2 units, the rest in the rule colour at 1.2 units, at falling opacity), each drawn on with
`pathLength={1}`, a unit dash and a dash offset of `1 - EXPO(p)` as the shot's sweep reaches it; an optional note in the label
style sits a grid below the SVG. It grows (`flex: 1`) into the height its column leaves, like a Plot. The emitter
(`backend/renderIr/emitAttentionArcs.ts`) dashes each arc by its measured length (a fine sampling of the cubic, with a gap
longer than the arc) and offsets it by that length times `1 - EXPO(p)`, the same visible fraction; the note is a text node. A
note that would wrap in its column is refused (the TokenStrip caption rule). The fixture `test_fixtures/packages/attention-arcs`
(a scene film) has an AttentionArcs with a note alone in an inset that opens on a pan and a headline over an AttentionArcs.
Measured against Remotion (swangle), every 4th frame through both shots plus the shots around them and the end card (162
frames): all at or above 0.995, lowest 0.99751 (the inset opening). The journey `backend/journeys/attention_arcs.journey.ts`
pins native selection and 41 frames.

VectorSpace and Distribution were first refused for their italic serif; [P2.8d](#p28d-the-italic-serif-and-its-four-blocks) vendors that face and draws them.

### P2.8d the italic serif and its four blocks

The Chrome path set `SERIF` in Source Serif 4 italic, loaded through `@remotion/google-fonts/SourceSerif4` (in `src/dl/remotionTokens.ts`, since deleted)
(weights 400 and 600, `latin` subset). Google serves it as one variable `woff2` (`wght` 200 to 900) for every weight; every block
that sets it inherits weight 400. The owner chose to keep that face (option A) and bundle it: `native/fonts/SourceSerif4-Italic-latin.ttf`
is that file unpacked to sfnt (provenance, hash and the licence in `native/fonts/README.md` and `SourceSerif4-OFL.txt`; the SIL Open
Font License 1.1 allows bundling). A film that uses the serif declares one font asset `serif-400` (family "Source Serif 4"); a film
that does not has an unchanged document. Chrome's advances for the face need no corrected size (unlike Geist at 33.6 px): the native
shaper's widths gave every line break and position the first time.

- **Math** (`emitMath.ts`): a flex row, the mono "MATH" label and the equation baseline-aligned (Blink floors the half leading above
  a line to a whole pixel). The equation is shaped as one run; each word, and each `*accent*` piece of it, is placed at the prefix
  width of the whole run (kerning across pieces included), and lines break greedily at spaces where a line would overrun the room
  the label leaves (`emitSerifFlow.ts`). Alone, or under a headline, on the frame stage.
- **Distribution** (`emitDistribution.ts`): the serif prompt (the blank in ink), the bar rows, the "sampled" chip (label and serif
  winner baseline-aligned) and the note. Blink snaps every box, so each growing fill is one snapped rect per distinct width, shown
  for the frames that width lasts. In an inset, under a headline, or alone.
- **MatrixGrid** (`emitMatrixGrid.ts`): the serif "A", the cells (each drawn unlit then lit at its sweep frame, snapped) between two
  rule borders, and the labels column, one flex row centred in its panel.
- **VectorSpace** (`emitVectorSpace.ts`): a generated svg like Plot (520 x 320 units, meet fit, snapped box); the point and arrow
  labels are serif svg text, the arrow draws on by its dash offset.

Refused, with the reason in `nativeSupport`: any text outside printable ASCII (the vendored face is the latin subset and font
fallback is off), a Math or prompt word with an internal hyphen or slash (Chrome's UAX 14 breaker may wrap inside it), a Distribution
label wider than its 90 px column, a Distribution note that would wrap, ragged MatrixGrid rows. Refused at layout (a
`NativeUnsupportedError`, which fails the render job): a Distribution or MatrixGrid that does not fit its panel (Chrome clips it).

Measured against Remotion (swangle), the stage crop, journeys `math_lines`, `distribution_bars`, `matrix_grids` and `vector_spaces`
(each 31 frames per format: the cards entering and settled, the shots around them and the end card; fixtures `math-lines`,
`distributions`, `matrix-grids`, `vector-spaces`): Math lowest 0.99852, Distribution 0.99831, MatrixGrid 0.99835,
VectorSpace 0.99832; a tight crop of the device region alone stays at or above 0.9986.

### P2.8e overlapping node-graph cards and the remaining SVG filters

Slice 5c of the Remotion removal. Two items, one drawn and one measured and left alone.

**Overlapping cards (P2.8).** A card's `backdrop-filter: blur(12px)` blurs everything Chrome painted before it, so a card laid
over an earlier card blurs that card. The emitter already drew the canvas colour and the edges behind each card (clipped to the
box and mirrored at its edges, blurred, cut to the rounded box). `emitNodeGraphCanvas` now draws each card through
`drawCard(index, prefix)`, and an earlier card that overlaps a later one (the lit card's 2% lift counts) is drawn into the later
card's backdrop copy as well, whole (its shadows, backdrop, surface, border, chip and text, with its own entrance and lift tracks
under an id prefix, as the edges already were), one overlapped earlier card at most per card in P2.8e ([P2.8f](#p28f-overlapping-cards-under-camera-angles-and-the-overlap-chain) owns the current limits). Only the first drawing of a
card defines the filters, clips and gradients; its copies share them. The copy is also un-lifted: the lit card's 2% scale carries
its clip and mirror lines but not what lies behind it (Chrome blurs the canvas as it is), so the copy carries the inverse scale
about the card's centre. No Skia `save_layer` backdrop is needed: the SVG clip, mirror and `feGaussianBlur` that already draw the
edges draw the card too, so `native/aideos-render` and the Render IR (still `/12`) are unchanged. Before it, the card was left
out of the backdrop and the lit frames of the overlap fixture measured 0.9906 to 0.9914; with it 0.9947 and up in the worst case.

`backend/journeys/node_graph_blur.journey.ts` (fixture `test_fixtures/packages/node-graph-overlap`: an Encoder card 140 units tall
under a Decoder card, then the Encoder lit alone, with the end card) compares the stage with Remotion's `swangle` Chrome at
45, 120, 135, 195, 225, 255, 285, 315, 345, 405 and 440 in both formats, and asserts the renderer choice is native for both. Lowest
scores: long 0.99552 (frame 120, a shot without the overlap), 0.99593 on the overlap frames; reel 0.99644. The same layout seen
through a perspective angle (isometric and orbit) measured 0.9965 to 0.9984 in scratch runs only, which no committed journey repeated then, so it was
not claimed ([P2.8f](#p28f-overlapping-cards-under-camera-angles-and-the-overlap-chain) measures it).

**Still refused.** P2.8e drew a card over one earlier card on a flat or top-down camera only. The cases it left on Remotion (overlap under the other camera angles, the later card lit alone over its resting earlier card, a card over more than one earlier card, a chain of three) are measured, drawn or refused with their reasons in [P2.8f](#p28f-overlapping-cards-under-camera-angles-and-the-overlap-chain), which owns the current rules.

**SVG filters (P2.1b).** The filter subset is unchanged: `feGaussianBlur`, `feOffset`, `feFlood`, `feComposite` and `feMerge`. No
scene, primitive or device in the repository needs `feColorMatrix`, `feBlend` or `feTurbulence`: the only use is the paper grain
of `Film.tsx`, which Chrome draws as a flat darkening and `emitThemeTexture.ts` already lowers (P2.4b), and `svgDocument.ts` merely
allows the tags in a scene asset (no committed asset uses them; the renderer's own refusal tests use `feColorMatrix` and
`feTurbulence` on purpose). None was added speculatively; an asset that uses one is still refused by the loader with its reason.

### P2.8f overlapping cards under camera angles and the overlap chain

Slice 5d of the Remotion removal: the overlap cases P2.8e left on Remotion, measured one by one. The emitter is unchanged
(`drawCard` already drew a card's backdrop copy, nested, under any projection); only `nodeGraphCanvasReasons` changed, and it
admits exactly the shapes a committed journey measures. `native/aideos-render` and the Render IR (`/12`) are unchanged.

**Camera angles.** `node_graph_blur.journey.ts` adds `test_fixtures/packages/node-graph-overlap-isometric`, `-orbit`,
`-cinematic-tilt` and `-low-angle` (the `node-graph-overlap` film under each theme angle) and compares the stage with Remotion's
`swangle` Chrome at 45, 135, 195, 210, 225, 255, 270, 285, 315, 330, 345, 360, 405 and 440 in both formats: every shot's midpoint,
the overlap shot's arrival and hold, the lowest frames of a sweep of every 15th frame and one frame of the end card. The sweep
(every 15th frame of both formats, 312 frames over the four angles) found no frame under 0.995; its lowest were 0.99652
(cinematic-tilt reel 360, the cut into the end shot) and 0.99684 (cinematic-tilt long 330). Overlapping cards are drawn under
every angle, whether the theme or a shot sets it.

**The overlap chain.** `test_fixtures/packages/node-graph-overlap-chain` adds a Head card over the Decoder card, which lies over
the Encoder card, and a shot that lights all three, so the Head card's backdrop draws the Decoder card with its own backdrop of
the Encoder card (91 card drawings, a 3.7 MB long IR). It is measured at 45, 120, 135, 150, 225, 285, 315, 330, 345, 405, 450, 495
and 530 in both formats; the sweep of every 15th frame found no frame under 0.995 (lowest 0.99552 at long 120, a shot without
the overlap, as on the flat fixture; 0.99604 on the chain shot). `nodeGraphCanvasReasons` now refuses by shape instead of the
`MAX_CARD_DRAWINGS` count of P2.8e: a card over more than one earlier card (naming them), a chain of more than three cards, and
a chain of three seen through any angle other than flat or top-down (measured on a flat camera only).

**The later card lit alone stays refused.** A shot that lights the later card alone over its resting earlier card measures, on
the flat close-up of `node-graph-overlap` with the `back-lit` shot looking at the Decoder instead, 0.99474, 0.99512, 0.99491 and
0.99466 at long 285, 315, 330 and 345 (reel 0.99687 and up); the same shot with the cards apart measures 0.99624 to 0.99633. The
cause is not the backdrop's geometry: a blur deviation 2% smaller (the lift taken out of it) or the copy left un-lifted moves
the score by under 0.0001, and leaving the copy's resting shadow out lowers it. Region by region, the loss sits in the resting
Encoder card's own 145 degree gradient where the close-up zooms it to about 7 pixels per unit (0.9936 against 0.9988 for the
canvas there with the cards apart) and in the blurred Encoder seen through the lit Decoder's 6 to 18% accent fill (0.9922 against
0.9951). Both are smooth ramps where the two rasters differ by about one 8-bit level in a different pattern: Chrome's GPU raster
dithers each gradient with its ordered matrix in the card's own render surface before compositing it, and blurs a backdrop of
this radius (a deviation near 85 pixels) at a downscaled resolution and scales it back bilinearly, while the native raster
dithers on the frame and blurs at full resolution. Matching that is a change to how the Rust raster draws every gradient and
large blur, which every measured film depends on, so it is not made here: `nodeGraphCanvasReasons` keeps refusing that shot
under every angle with the cards, the shot and the measured numbers named, and the film stays on Remotion.

### P2.6a the inset panel

`Film.tsx` draws an `inset` shot's panel in the format's inset region (`getInsetRegion`): a box filled with the theme's
surface colour, a 1 px hairline border, the card radius, no shadow, and its content centred in a column padded by 3 grid.
The render sizes the panel border-box (measured: its border box is exactly the region, 1152 to 1823 on the long frame) and
centres the counter in the region; treating it as content-box drew the counter 25 px low and the panel 2 px wide (0.987).
The emitter draws the panel as two rects (the fill over the border box, the hairline on its band) and lays the
StatCounter out in the column's content box (the region less the border and the padding on every side). It is drawn on a
measured form only: a film with a scene, holding exactly one block, a StatCounter. P2.6a measured it on a shot that is
not the first and whose move is `cut`; [P2.6b](#p26b-the-inset-panel-on-a-camera-move) added the first shot and the camera
move. Every other inset form is refused with a reason naming `stage "inset"`: an inset with no block, an inset in a
node-graph film (no scene), and an inset holding anything but a StatCounter (none of these is measured against Remotion
yet). The journey `backend/journeys/inset_panel.journey.ts` asks
the renderer choice for both formats of `test_fixtures/packages/inset-stage` (native must be chosen) and compares 21 frames
(the shot before, the counter shot counting and landed, the shot after and the end card) with Remotion's stills at 0.995,
none left out. Every 15th frame of the delivered video, long and reel (59 frames): all at or above 0.995, lowest 0.99847.

### P2.6b the inset panel on a camera move

A compiled film opens every inset shot on a `pan` unless it starts a chapter, so the cut form of P2.6a alone rarely applies.
`Film.tsx` draws a panel on a shot that is not a cut and not the first with an opacity of `min(1, 1.4 * open) * (1 - close)`,
`open` the ease-out-expo over the camera move (900 ms) from the shot's start and `close` the same ease over its last 420 ms; its
content column fades in linearly from 55% of the move to its end, and the blocks start their own entrance when that fade
starts. The first shot is drawn still, as a cut. The emitter gives the card group the panel's opacity as a dense track (held at
the shot's last frame under the end card) and the blocks a content group with the column's fade, both composited as rounded
layers the way Chrome composites nested opacity; a cut keeps the P2.6a document byte for byte. The fixture
`test_fixtures/packages/inset-moves` holds a first-shot inset on a cut and an inset on a `pan` that opens, counts and closes.
Measured against Remotion (swangle), 76 frames over both formats (every second frame of the open and the close, a spread and
the end card): all at or above 0.995, lowest 0.99847; mid-fade pixels agree exactly (the panel at 152: 15, 15, 17 in both).
The journey `backend/journeys/inset_panel.journey.ts` adds the fixture with 33 frames. An inset with no block, an inset in a
node-graph film and an inset holding anything but one StatCounter stay refused.

### P2.7 footage heroes

A shot that plays footage is a `frame` shot whose blocks start with a full-screen `AnalogyInset` (`fullScreenHero`, a video
`src`): `footageWiring.ts` wires every finished B-roll clip and every clip a user imports into its shot this way. `Film.tsx`
gives it the whole frame (no margins, no panel): the canvas colour, the clip through `<OffthreadVideo>` with `object-fit:
cover` and `object-position: 50% 45%` in a Sequence that starts with the shot, the top and bottom scrim of
`getFullScreenHeroLayout`, and the caption, an uppercase mono label (`label(14)`, `inkAt(0.72)`, a `0 2px 12px` text shadow
in the canvas colour at 0.9) in the top margin, or in the bottom one when the burned-in caption card sits in the top half.
The hero covers the shot's other blocks, and the shot drifts like any other. The emitter (`backend/renderIr/emitFootage.ts`)
writes it into the shot's card group as a canvas rect, a `/9` `video` node, the scrim as a `gradient` rect and a `text` node
with its `shadow`; the clip is staged in the package as `footage/<sha256>.<ext>` and pinned. Each part was measured against
Remotion's own pieces:

- **Which frame.** `<OffthreadVideo>` asks its compositor for the time `frame / fps` into the Sequence; the compositor
  returns the frame whose presentation time is nearest (the later one on a tie, the last frame past the end), comparing in
  the stream's time base. Measured on clips at 12.5, 15, 16, 24 and 29.97 fps in a 30 fps film, ties included (a 15 fps
  clip lands every other film frame exactly between two source frames). The emitter computes the same choice from the
  clip's probed presentation times and writes it as the node's `frames` track, so the renderer only decodes a named frame.
- **Decoding.** `native/aideos-render/src/footage.rs` runs ffmpeg as a subprocess and reads raw 4:2:0 frames (the
  decoder's own output, bit-exact by the codec's specification); a frame out of order is an accurate seek to the middle
  between it and the frame before (so the first frame ffmpeg keeps is exactly the one asked for), `-fps_mode passthrough`
  (`-vsync` before ffmpeg 5.1) keeps a variable frame rate's frames as they are, and one decoder and a frame cache per clip
  (128 MB, at least 16 frames) serve every worker thread of `video`.
- **Colour.** The compositor converts with swscale: BT.709 for a tagged BT.709 clip, BT.601 for a tagged BT.601 one
  (smpte170m, bt470bg), and for an untagged clip BT.709 from 720 rows up, BT.601 below; a full-range clip (`yuvj420p` or
  tagged `pc`) is always BT.601 full range. The renderer converts itself with swscale's SIMD arithmetic (each term a 16-bit
  multiply-high of the sample shifted left by 3 against the 3.13 coefficient, the sum saturated, one chroma sample per
  2 x 2 block), which equals ffmpeg on all 16.7 million (Y, U, V) triples in each mode (`tests/footage.rs`) and was bit
  for bit the compositor's frame on every clip measured (832 x 480, 1278 x 720, 1280 x 718, 1920 x 1080, 576 x 1024, full and
  limited range, tagged and untagged, after a seek), so the result does not depend on the ffmpeg version installed.
- **Placement.** Blink paints the frame image into `LayoutSize::FitToAspectRatio`'s cover size in LayoutUnits, offset by
  the truncated percentage of the leftover space, pixel-snapped (`ToPixelSnappedRect`): a 832 x 480 clip covers the long
  frame at (0, -12) 1920 x 1107 and the reel at (-1124, 0) 3328 x 1920. Sampled bilinearly, as Chrome samples the enlarged
  image: without the scrim and the chrome the long frame matched at SSIM 0.99995 and the reel at 0.9998 (Mitchell, Catmull-Rom
  and nearest measured further off).
- **Refused at load** (the film goes to Remotion with the reason): a file whose bytes, size, frame count or colour
  conversion differ from the IR, a pixel format other than 8-bit 4:2:0, an HDR or other non-SDR transfer, primaries or matrix (Remotion tone-maps them), a
  rotation, a non-square sample aspect ratio, an odd size, more than one video stream, a first frame not at time 0.
  `nativeSupport` refuses the hero forms not measured: a still image or a frames directory as its source, a `delayFrames`
  start, a hero on a stage other than `frame` or `anchor` (an `inset` hero is not a valid film), two AnalogyInsets in a shot, a caption that would wrap, and a caption that
  would change margins inside its shot.

Over footage the burned-in caption card showed two approximations that a plain canvas hides: its `box-shadow` (`0 12px 32px`
at 45% black) was Skia's three-box mask blur, whose tail sits a few levels off Chrome's exact Gaussian over bright footage
(reel hero frames 0.984 to 0.988), and its backdrop blur sampled everything behind the card with clamped edges, where Chrome
blurs only the card's border box, mirrored. The card now draws the shadow as an exact Gaussian (deviation 16, the kernel to
three deviations, cached per card size) and the backdrop as Chrome does; the native goldens are unchanged.

The fixture `test_fixtures/packages/footage-hero` (a scene film on smooth-dark) holds a B-roll-shaped hero (832 x 480, 16 fps,
untagged, a lavfi Mandelbrot zoom), a text card, and an imported-shaped hero (1280 x 720, 24 fps, tagged BT.709, lavfi
`testsrc2`) as the last shot, held under the end card; both clips are generated (`footage/README.md` has the commands).
Measured against Remotion (swangle), every 10th frame from 0 to 470 in both formats: all at or above 0.995, lowest reel 390 at
0.99816 (96 frames, with the gradient dither of #363); before that dither every 10th frame of both whole videos measured at least 0.99532 (104 frames).
The journey `backend/journeys/footage_hero.journey.ts` pins native selection and 37 frames.
Footage costs speed: the long cut renders at 24 frames a second (41 for the same film without footage), memory unchanged.

Not native yet (P2.7, next): a still-image or frames-directory hero and the AnalogyInset that is not full-screen. The editor's
clip lanes and footage with sound are drawn since P2.7b, and a hero on an `anchor` stage since P2.7c, below. A hero on an
`inset` stage stays refused: the film schema keeps the inset region for one device or counter, so Remotion refuses the film too.

### P2.7b clip lanes and footage sound

The editor's clip lanes (`film.videoClips`, `film.overlayClips`, a footage audio clip linked to a video clip) and footage that
has a sound track are drawn and mixed natively. Each part was read from what Remotion's own pieces do:

- **Imported video clips.** Film.tsx `ImportedVideoLayer` paints each clip first, an `object-fit: cover` `<OffthreadVideo>` in
  its own Sequence, and makes the film's own ground transparent. A 2D scene's SceneView then paints its opaque canvas over the
  whole frame, so in a scene film the clips never show, in either renderer, and the emitter draws nothing for them (measured:
  every frame of the fixture at or above 0.9985 with the clips playing under the scene). Under a node-graph canvas they do show,
  and each card's `backdrop-filter` blurs them, which the canvas emitter, drawing a card's backdrop as its own opaque canvas
  colour and edges, cannot do: those films (and a Three stage over clips, not measured) stay on Remotion with the reason.
- **Their sound.** An `<OffthreadVideo>` registers its sound track on every frame it is mounted unless it is muted or its volume
  is 0, whether or not its picture shows, and Remotion plays it from its first media time (the trim) for that many frames, at
  its constant volume, through `atempo` at its playback rate, a mono track upmixed with `-ac 2` (the -3.01 dB pan law the native
  mixer gives every clip). The emitter writes an audio clip per unmuted clip with a sound track: its volume as the gain, from
  the trim, and for a sped up or slowed clip from the pitch-kept retimed copy `ensureRetimedAudio` writes (now for imported
  clips too), from the trim's place in it. A full-screen footage hero's `<OffthreadVideo>` is the same at volume 1, from its
  shot's first frame. A footage audio clip linked to a video clip (the editor's import puts the sound on the footage audio lane
  too) is a timeline clip like any other, so a clip's sound plays twice when its lane and its picture both play it, as it does on
  Remotion (a known Remotion behaviour, kept for parity).
- **Under the end card.** Film.tsx freezes the story at its last frame (`<Freeze>`). Remotion clears the registered media after
  every frame and an `<OffthreadVideo>` registers again only when a value it reads changes, which under the freeze none does:
  footage sound stops where the end card starts. With several browser tabs, a tab that reaches an end card frame from an
  unfrozen one registers it once more, so Remotion's own result leaks one frame or more of footage sound into the card,
  depending on which tab rendered what (one frame, 33 ms, on the fixture at the default concurrency; none in one tab). The native
  mixer cuts every footage sound at the end card, Remotion's one-tab result.
- **Overlay clips.** Film.tsx `OverlayLayer` draws each overlay over the stage and the cards, under the rail, the end card and
  the captions, in its own Sequence at its opacity, inside the end card's freeze and push. An image overlay is an `<img>` with
  `max-width` and `max-height` at 60% of the frame (its natural size scaled down, never up, to fit both, its aspect kept),
  scaled by its payload's `scale`, centred on its fractional `x`, `y` point (the box's `translate(-50%, -50%)` and its even
  `0 6%` padding centre the flex item on the point even when it overflows) or, without one, centred across the frame with its
  bottom at 90% of the height. It is a `/11` image node over the pinned PNG or JPEG; a file Chrome would draw differently from
  its samples (an embedded colour profile, a gamma chunk or chromaticities, an EXIF rotation, an animated PNG, a 16-bit PNG,
  a CMYK JPEG) or another format is refused (`backend/renderIr/imageFacts.ts` reads the header). A headline overlay is the
  TextReveal's word nodes laid out in the overlay's box (the frame inside the padding, or from the point to the frame's right
  edge, centred on the point), entering from the overlay's first frame; a caption-size overlay and a standalone subtitle cue are
  the mono label (`layout.label()`, `inkAt(0.8)`) centred the same way. Refused: a lower-third card and kicker- and body-size
  text (not measured yet), a caption that would wrap, a headline word wider than its box, and a headline still entering when the
  end card freezes the story.

The fixture `test_fixtures/packages/imported-footage` (a 2D scene film on smooth-dark with a transparent ground artwork) holds
three imported clips with sound (a 24 fps stereo clip trimmed by 1 s and sped up 1.5 times with its linked audio clip at that
speed, a 16 fps mono clip slowed to 0.75 at 70% opacity, the stereo clip again trimmed and linked, running past the story), a
text card, a footage hero playing the mono clip with its sound as the last shot, two image overlays (a PNG placed, a JPEG in
the bottom band), a third held under the end card, a bottom-band and a placed headline, a caption-size text and a subtitle cue;
the clips are generated (`footage/README.md` has the commands). Measured against Remotion (swangle):
the 16 measured frames of each format (before the clips, over each clip and overlay, the hero's first frames and drift, the
story's last frame and the end card) all at or above 0.995, lowest long 359 at 0.99567 (the image held into the end card over
the hero) and long 340 at 0.99589; the delivered audio of each format (Remotion's in one tab) at peak -9.47 / -9.47 dBFS,
-15.20 / -15.20 LUFS and RMS -19.79 / -19.80 dBFS (long; reel -19.00 / -19.01), every steady half second within 0.00 dB and
every ramp within 0.09 dB, envelope correlation 0.99998.
The journey `backend/journeys/imported_footage.journey.ts` pins native selection, 32 frames and the delivered audio of both
formats at the slice 4 bars (`backend/journeys/audioParity.ts`).

### P2.7c anchored heroes and clips under a Three stage

Slice 1c draws two footage forms that P2.7b left on Remotion.

**A footage hero on an `anchor` stage.** Film.tsx's `Stage` gives a hero shot (`hasHero`) a panel with no border, radius, fill
or padding, whose `overflow: hidden` clips the hero: on an `anchor` stage that panel grows from its seed (a scene film: the frame
shrunk by 4% each side; a node-graph film: the box of the nodes the shot looks at, projected through the camera at the shot's
last frame) to the whole frame with the ease-out-expo `open` over the camera move, and back over the shot's last 420 ms; off a
cut its opacity is `min(1, 1.4 * open) * (1 - close)`. `heroPanelAt` (`backend/renderIr/emitFootage.ts`) reproduces that box
per frame, and the emitter writes the hero's usual nodes (canvas colour, `video` node, scrim, caption) into it: the media rect
is Blink's `object-fit: cover` rect in the panel laid out in LayoutUnits from the panel's corner, the caption sits at the
margins from the panel's corner, and the panel's pixel-snapped box clips them through the `/12` group clip (omitted when the
box is the whole frame, so a cut writes no clip and stays `/9` or `/11`). Each run of frames over which the box holds is one
group with the panel's opacity as a track. A caption that would wrap in the narrowest panel of the shot is refused.

**A footage hero on an `inset` stage stays refused**: `src/dl/schema.ts` keeps the inset region for one device or counter
("never a card or a full-screen hero"), so the film is invalid and Remotion refuses it too; there is nothing to measure.

**Imported video clips under a Three stage.** `SceneStage` draws the ground plane (the scene SVG with its opaque canvas
fill, covering the whole frame) under the Three canvas, so imported clips never show there, as under a 2D scene; only their
sound is mixed (P2.7b). **Imported clips under a node-graph canvas stay refused**: the canvas has no ground, so the footage
shows through each translucent card, whose `backdrop-filter: blur(12px)` blurs it; drawing that needs native backdrop blur
of the frame below a card (with Chrome's mirrored edges), the node-graph blur slice.

Fixtures: `test_fixtures/packages/footage-hero-stages` (a 2D scene film: an anchored hero growing over a pan and closing, a text
card, an anchored hero on a cut, a spine shot, an anchored hero as the last shot held under the end card; footage-hero's
synthetic clips), `footage-hero-stages-graph` (the same shots over a node-graph canvas, the panels growing from the projected
node boxes) and `three-stage-clips` (the legacy-iona-p0 Three film with imported-footage's two clips with sound, one sped up
1.5 times, one slowed to 0.75 at 70% opacity). Measured against Remotion (swangle), stage crop: the anchored heroes at or above
0.995 on every measured frame of both films and formats, lowest long frame 48 (the first panel growing) at 0.99707 over the
scene and 0.99537 over the node graph; the Three film at 0.99914 or above; its delivered audio at peak -20.00 / -19.97 dBFS,
-21.40 / -21.40 LUFS and RMS -27.78 / -27.78 dBFS (long; reel -26.88 / -26.88), every steady and ramp half second within
0.00 dB, envelope correlation 0.99998. The journey `backend/journeys/footage_stages.journey.ts` pins native selection, 60
frames of the anchored films, 16 of the Three film and its delivered audio at the slice 4 bars.

### P2.1 SVG filters: glow and drop shadow

Measured on the Linux laptop against Remotion's own Chrome (its pinned `chrome-headless-shell` with the `swangle` GL
flags the journeys use), whole 1920 x 1080 frames, SSIM by ffmpeg:

| Artwork | SSIM | Same artwork without its filters (the anti-aliasing floor) |
| --- | --- | --- |
| The node-graph edge glow (`neonGlow`) on curved, dashed and straight edges | 0.99965 | 0.99996 |
| Drop shadows and an accent glow on cards (translucent gradient fill, group opacity, scaled, rotated) | 0.99844 | 0.99982 |
| The same two at a 2.2 camera zoom | 0.99979 and 0.99502 | 0.99995 and 0.99931 |
| Saturated colour blocks blurred in linearRGB and sRGB, an anisotropic blur, arithmetic and xor composites | 0.99631 | 0.99988 |
| A blur under its own `clip-path` and under an ancestor's (the filter runs before the clip, as in Chrome) | 0.99981 | - |

The blur is Skia's CPU Gaussian with the standard deviation as sigma and transparent edges; Remotion's Chrome blurs on
its GPU raster path, so a blur edge differs by at most 7 levels (sigma 2) and 2 to 5 levels at larger sigmas,
measured on a white bar over black; a filter layer in half float changed nothing, so the difference is the kernel,
not precision. Inside a dark card under a linearRGB filter both renderers posterise the same way (Chrome converts at
8 bits too); what differs there is where the gradient's dither crosses a level. `backend/journeys/svg_filters.journey.ts`
gives a copy of the picture fixture the edge glow and a shadowed card, checks the renderer choice draws it natively,
and gates three frames (long 135 and 285, reel 285) at the stage SSIM bar of 0.995 against Remotion: native measured
0.99752 to 0.99764, and the same frames drawn without the filters 0.99195 to 0.99259, so the gate fails if the filters
stop being drawn.

## The renderer

Every render job draws with the native renderer (`createNativeRenderer`, `backend/nativeRenderer.ts`): the
pipeline's render stage (`backend/pipeline/run.ts`), the studio Export (`backend/exportJobs.ts`), the review and
all-check render (`backend/geminiReview/render.ts`) and `aideos render` / `aideos reel` (`scripts/render_active.ts`,
whose `--props='{"showRail":false}'` draws the film without the chapter rail). Remotion, which rendered every film the
native renderer refused until slice 10 of the Remotion removal, is gone, and with it the `AIDEOS_RENDERER` switch.
While the job prepares, on the film the job actually renders (after the studio's preparation), the binary must be built
(`native/target/release/aideos-render`, or `AIDEOS_RENDER_BIN`), `nativeSupport` and the emitter must accept the film in
that format (a `NativeUnsupportedError` otherwise, which includes layout the measurer refuses, such as a Distribution
taller than its panel) and the native loader must accept the staged package (`aideos-render check`; a
`NativeLoadRefusal` otherwise). Any refusal fails the job before a frame is drawn, with every reason.

A failure of the native renderer on a film it accepted fails the job too. A refusal at load is not acceptance: before
the illustrated stage, a PNG wrapped inside an SVG asset passed the design check, was sent to the native renderer and
failed there. Now the design check refuses it, and if such a film is rendered anyway the native loader's refusal
(`unsupported element <image>`) fails the job while it prepares, before any frame
(`backend/journeys/pictures_stage.journey.ts` reproduces it end to end). The job sidecar (`<output>.render.json`)
records the renderer that drew the file (`renderer`), next to the profile settings it applied.

**Encoder policy.** The job's profile decides the encode (the R3 policy in [NATIVE_ENCODE.md](NATIVE_ENCODE.md)):
the pipeline's render stage, the studio Export and `aideos render` are `final` (x264 CRF 16, yuv420p, limited
range); the review and all-check render is `review` (VAAPI or VideoToolbox after the conformance probe, else x264).

The native adapter (`backend/nativeRenderer.ts`)
implements the RenderJob `Renderer` interface: `prepare` emits the IR, stages the package (IR, artwork, pictures,
fonts, hard-linked audio) inside the job's attempt directory and runs `aideos-render check` on it (a refusal is a
`NativeLoadRefusal`), `checkDiskBudget` needs room for the mp4 plus
the shared 3 GiB reserve (no frame images are written), and `render` runs `aideos-render video` through the
shared subprocess runner, which owns cancellation and the disk watchdog. The job's delivery checks,
mastering, probe and sidecar are shared; the sidecar records the CRF as applied only when x264 encoded. The
studio's progress bar reads the binary's `frames D/T` lines (a frame counts once it is encoded).

**Which films are native today.** Every film `nativeSupport` accepts, which since P4.2 includes the one-performer cel
Three-stage character film, since P4.3 the cel films with several performers (Pip, Marlo and the J5 film) and since P4.4
the dots-v1 films (the J3 and J4 film), and since P2.2c and P2.3 node-graph films at every camera angle. The other
refusals listed in [The emitter](#the-emitter-r4) cannot be rendered. A journey's render job needs the release binary
built (the CI journeys job builds it); the preview-versus-export journeys compare the native preview with the native export ([The Studio preview](#the-studio-preview)).

## Not yet native

Node-graph films whose shot lights a later card alone over its resting earlier card (measured under the bar, see [P2.8f](#p28f-overlapping-cards-under-camera-angles-and-the-overlap-chain)), with a card over more than one earlier card or a chain of more than three overlapping cards, or with a chain of three seen through a perspective angle (flat and angled node-graph films are native since P2.2c and P2.3, overlapping cards on a flat or top-down camera since [P2.8e](#p28e-overlapping-node-graph-cards-and-the-remaining-svg-filters), under every angle and as a chain of three since P2.8f), devices other than the TokenStrip and the LayerStack ([P2.5b](#p25b-the-tokenstrip-device), [P2.5c](#p25c-the-layerstack-device)), inset forms other than the measured ones ([P2.6a](#p26a-the-inset-panel), [P2.6b](#p26b-the-inset-panel-on-a-camera-move)), panel stages other than `frame`, `anchor` ([P2.4d](#p24d-anchored-panels-and-a-three-stage-on-a-textured-theme)) and the measured inset, and footage other than the full-screen and anchored hero and the clip lanes ([P2.7](#p27-footage-heroes) draws that one, [P2.7b](#p27b-clip-lanes-and-footage-sound) the clip lanes and footage sound and [P2.7c](#p27c-anchored-heroes-and-clips-under-a-three-stage) the anchored hero and the clips under a Three stage; Phase 2; its first steps, P2.1
and P2.2a, draw the SVG filter subset of glows and drop shadows and the colour and dash offset tracks of `aideos.render/5`; P2.2b emits the flat-camera node-graph canvas, P2.2c draws flat node-graph films natively and P2.3 their camera angles, see [Phase 2](#phase-2-node-graph-films-and-the-rest)), GPU encoding of
whole films (the GPU path renders stills), the editor preview, the Node addon, effects such as the paper curl,
and nothing of the Three stage any more: the cel stage with any number of performers is carried by
`aideos.render/2` since P4.1 and drawn since P4.2 and P4.3, and dots-v1 is carried and drawn since P4.4. Pictures are
drawn since `/3` (placing, scaling, turning and fading; parallax, masks and blend modes are phase 2). `audio` assets
and `image` assets no image node draws are not opened by the frame raster.
