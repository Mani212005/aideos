<!--
File Description: Reference for the Aideos production pipeline - the single programmatic entry
point that takes a script to finished mp4s, the stages it moves through, how resuming works, and
the MCP tool surface that exposes the same thing to an agent.
Inputs and outputs: Production request and package files -> drafts, renders and evidence.
Used by: Directors and maintainers of the production pipeline.
-->

# Production pipeline

A production run plans the look, builds a scene film and renders both deliverable formats.
The default inline mode returns actionable authoring stops when no coding agent is listening.

```ts
import { runProduction } from "./backend/pipeline/run";

const result = await runProduction(
  { script, title: "Speculative Decoding", slug: "speculative-decoding", broll: true },
  (event) => console.log(event.stage, event.status, event.message, event.progress),
);

// Inspect result.status before consuming outputs; needs_look / needs_design include nextSteps.
result.outputs; // [{ format: "long", path: "videos/speculative-decoding/renders/long.mp4", ... }, ...]
```

The same thing from a terminal (without `--final-export` the CLI stops after `assemble` with a draft;
pass it only when the user explicitly asked for the final mp4s):

```bash
bun run backend -- film \
  --script-file videos/my-video/script.md \
  --title "My Video" \
  --slug my-video \
  --broll --formats long,reel --final-export
```

`runProduction` is the only entry point that needs to be called. Everything below it is an
implementation detail, and every type it takes or returns lives in `backend/pipeline/types.ts`.

## Film approval: channel, style and music

No film is authored until the owner approved its channel, its style recipe and its music. `runProduction` checks
`videos/<slug>/approval.json` (`backend/filmApproval/record.ts`) at intake, before anything is written, so `aideos
film`, `aideos direct`, `aideos produce` and the MCP `aideos_produce_film` tool all stop with a message that names what
is missing. `aideos direct` checks before its first screenplay draft, so the slug comes from `--slug` (or the title or
prompt) and is fixed before drafting. `aideos produce` checks before synthesis; its slug is `--slug`, else derived from
the first 30 characters of the script.

```bash
aideos approval recipes --channel mani-jos          # the tested recipes this channel allows
aideos approval propose my-film --channel mani-jos --recipe canvas-smooth-dark --music engine-score
aideos approval propose my-film --channel mani-jos --recipe canvas-smooth-dark --music custom-track --music-file bed.wav
aideos approval approve my-film                     # owner only: interactive terminal, type "approve my-film"
aideos approval show my-film
```

- A style recipe sets the five dials (medium and craft, color and tonal treatment, lighting and atmosphere, film and
  optical texture, camera and composition). Only three tested recipes exist (`src/styleRecipes.ts`), and each dial
  value names the engine field that reads it; a dial the engine cannot vary yet carries its one fixed behaviour.
- A channel that allows none of the tested recipes (no `live-stage` in its `allowedLenses`) is proposed the
  **legacy channel default**: no recipe, the channel's own lens and defaults. The owner approves it with the same
  `aideos approval approve`. A channel that allows a tested recipe must use one.
- Anyone, including an agent (`aideos_propose_film_approval` over MCP), can propose. Only `aideos approval approve` in
  an interactive terminal stamps the owner's name and time; no flag or MCP tool can. A new proposal replaces the
  approval, so the owner confirms again. A new proposal also replaces a record that fails to read (a copied film id or
  outdated dials) and prints its problem; intake still refuses such a record.
- The approved record owns the film: its channel, the recipe's direction, the music, the canvas theme (bound like a
  studio theme choice) or the Cinema look preset. Music is `engine-score` (the default soundtrack), `off`, or
  `custom-track` with one background-music file in `public/` (canvas styles only, since Cinema never plays a `public/`
  file). A run's `--music <file>` passes only when it matches the approved custom track, which a run without `--music`
  uses; `engine-score` and `off` refuse any `--music` file. `aideos produce` binds the approved theme and music too. A Cinema manifest must use the preset's
  exact palette and ground sequence (`cinema/BRIEF.md` lists them). A request that contradicts the record is refused.
- Repo-owned fixture films (tests, journeys, the release acceptance film and the studio smoke) set
  `ProductionRequest.exemptFromOwnerApproval`; tests use `backend/testSupport/fixtureProduction.ts`. The CLI and MCP
  never set it.

## Cinema drafts and independent reels

Canvas stays the default. For shot direction, pass `--direction cinema` to
`aideos direct`, `aideos film` or `aideos produce`, or set `direction` on the
production request or its production controls. Cinema defaults to long.
Use `--formats reel` for a portrait film or `--formats long,reel` for both.
The audio-first `produce` command uses `--format reel` or `--format both`.

1. Run without `--final-export`. After narration, `needs_cinema` (CLI exit 3)
   points to the package's `cinema/BRIEF.md`. The director reuses its saved
   screenplay for the same prompt and slug. Use `--no-resume` for a fresh draft.
2. Author `cinema/manifest.json` using `aideos.cinema/1`. Use a package-local
   scene module or a registered scene ID such as `cartridge-swap`. The cartridge
   fixture shows the cue syntax. Set `score.quantizePauses` and `score.bpm`
   to move clause pauses onto the beat. The source WAV and word file stay intact.
3. For two Cinema outputs, author a separate `reel/cinema/manifest.json`.
   This also overrides the usual Canvas reel cut, even on a short film.
   Use the same claim IDs, text, values and units as the long Cinema program.
   The reel uses the original narration unless both `reel/cinema/voiceover.wav`
   and `reel/cinema/words.json` are supplied together.
4. Repeat the command to validate the draft. With explicit export approval,
   pass `--final-export` (MCP `finalExport: true`). Each bundle under
   `renders/cinema/<format>/` contains the MP4, stems, contact and HUD sheets,
   retimed words, SHA-256 evidence and deterministic report. An explicit
   `--out` replaces the renders directory and refuses to overwrite a master.
   Use `aideos review <slug>` for the package or supply the MP4, `--direction cinema`,
   `--words` and `--evidence` for a custom output directory.

Every final export, canvas or Cinema, ends in one step (`finishOutputs` in `backend/pipeline/run.ts`): the
[export gate](EXPORT_GATE.md), then the probe of size, length, silence and level, and a contact sheet. A run is
`completed` only when the gate calls every output finished. A draft prints what the gate would refuse.
`skipVerify` drops the probe of a canvas video, never the gate.

### Cinema portrait frames use the whole frame

Owner decision 2026-12-25: a 9:16 Cinema reel keeps the platform HUD zones and the reel caption safe zone unchanged and
still fills the frame. The caption card is 52 px text (at 1080 wide) at the bottom of the reel caption safe zone, entrance rise included.
The subject fills the band from the top header down to the caption. Scene art with no text (the cartridge-swap workbench,
or extra keybed rows) fills `y = 62%..100%` under the platform chrome instead of bare ground. Nothing key goes below 62%.
`backend/cinema/portraitLayout.ts` places the caption and computes the bands; `backend/cinema/portraitLayout.test.ts`
holds the rule.

### Cinema camera moves, music and effects

- **Camera moves.** A shot's `camera` list declares `push`, `pull` or `pan` moves
  (`backend/cinema/camera.ts`). `amount` sets the push or pull zoom change (default 0.12).
  `direction` and `distance` (a share of the frame width, default 0.08) set a pan.
  `startCue` and `endCue` bind the move to the words it serves; they default to the shot's bounds.
  `ease` is `smooth` (default) or `expo`.
  The renderer applies the move on top of the scene's own camera, so every scene gets it without code.
  A finished move holds its framing until the cut. Moves compose inside a shot.
  The focal rect follows the move, so the HUD check sees where the subject lands.
  A move must be purposeful and not too fast: the zoom ratio, pan distance and peak zoom or pan speed are checked against `THRESHOLDS.camera`.
  `cameraIntent` stays a free-text label that no renderer reads.
- **Music.** `music: {"source": "library", "track": "<id>", "offsetSec", "gainDb"}` plays one
  hash-locked track from `audio/library.json`. The track is never looped, so it must cover the film from its offset
  plus 0.75 s of decode headroom; planning refuses a shorter track.
  When `music` is omitted, the default scorer (`backend/musicSelector.ts`, role `reel` or `explain`)
  picks a cached, credit-free track. Planning writes that choice into the package manifest with `chosenBy: "default-scorer"`.
  The procedural score plays only as a fallback when no eligible cached track exists; the render warns and the evidence records why.
- **Effects.** Every visual event gets an effect event of recorded foley (`backend/cinema/soundDesign.ts`); there is no switch to turn it off.
  Only library items marked `foley` are used, and never a synthesized sound (the owner's 2026-12-24 call):
  - every cut gets a paper or whoosh transition, plus a second, different one 6 dB under it when the library has one;
  - a flash cut also gets a recorded impact;
  - every camera move gets a paper or whoosh effect;
  - every contact gets a latch or click;
  - the first event inside 3 s also carries the hook impact.
  `score.autoCutSwish` no longer adds a synth swish.
  Authored `audioCues` ride on the event they land on, and their `gain` becomes a relative layer weight.
  Author them as `"kind": "foley"` with a library `role` (`latch`, `click`, `impact`, `paper`): the cue plays a
  cache-verified foley item with that role, picked deterministically per film and cue, aligned on its onset.
  The older cue kinds (`clack`, `swish`, `sub`, `bell`, `arpeggio`, `paperFeed`, `latchChime`) are synthesized;
  the agent brief steers authors away from them and the planner never picks them.
- **Missing sounds.** When the audio cache lacks an item a film needs (library music, a foley item for an event's
  roles, a foley cue's role or the hook impact), the render prints a console warning that names it and
  `aideos audio fetch`, and `cinema-evidence.json` lists the warnings under `audio.warnings`. The render does not stop.
  An event the cache cannot voice stays in the plan with no sound, is never counted audible, and makes
  `mix.allEffectsAudible` false.
  Each event is leveled as a whole to a target of -6 to -10 dB relative to the narration's speech RMS. Effects are not ducked.
  Music sits `THRESHOLDS.loudness.musicUnderVoiceTargetDb` under speech and rises 8 dB in speech gaps.
- **Evidence.** `cinema-evidence.json` records:
  - the applied camera moves;
  - visual pacing from the timeline (event gaps, and the longest stretch with no event and no camera motion);
  - the music identity;
  - the delivered stem levels;
  - each effect event's measured level against `THRESHOLDS.cinemaSound.effectAudibleMinDb`;
  - every missing-sound warning.

### Package-local Cinema scenes

Place one regular file, `scene.ts` or `scene.mjs`, beside each manifest that
needs a custom scene. Long and reel resolve their own modules independently.
The default export implements `CinemaSceneProgram` in `backend/cinema/sceneProgram.ts`.
Its `id` must match the manifest's `scene`. Use `buildAtlasSpec(timeline)` for
text and textures, and `renderFrame(ctx, stage, atlas)` for each frame. Keep
frames deterministic and independent of playback order. The bundler supports
the math helpers from `@aideos/cinema/math3d`. Bundle other logic in the file.

Only draft or render packages whose code you trust. The module executes in
the host process during draft validation and rendering, without a sandbox.
A broken local module stops production even if the ID is registered. Omit
the module to use the registry. Changing the compiled scene invalidates the
render cache for that format. Reviewing an existing MP4 uses its evidence
without executing the scene.

## Stages

| Stage      | What it does                                                                        | What it writes                                     |
| ---------- | ----------------------------------------------------------------------------------- | -------------------------------------------------- |
| `intake`   | Refuses a film without the owner's approved channel, style and music; converts plain-text stories or parses screenplays; rejects an empty script | `videos/<slug>/script.md`                           |
| `narrate`  | Synthesizes narration and derives the timing spine every later stage is locked to     | `voiceover.wav`, `captions.vtt`, `voiceover_words.json`, `narration.json`, `voiceover_lines/` |
| `look`     | Writes the measured look brief and validates the plan through the selected delivery mode | `design/LOOK_BRIEF.md`, `look.json`, `LOOK.md` |
| `design`   | Compiles treatments from the accepted look and builds a checked scene design | `design/BRIEF.md`, `base-film.json`, `status.json`, `film.json` and its shadow |
| `reel`     | Builds condensed reel narration and a derived film with checked shot drops, or reuses the long for an identity reel | `videos/<slug>/reel/film.json`, `status.json`, and its `src/dl/films/<slug>.reel.ts` shadow; cut mode also writes reel narration and word timings |
| `broll`    | Renders GPU footage for the flagged shots and fetches the clips                       | `videos/<slug>/footage/<shotId>.mp4`                |
| `assemble` | Wires each clip into its shot as a full-screen inset                                 | `film.json` and its `src/dl/films/<slug>.ts` shadow |
| `render`   | Runs each requested format through the shared RenderJob lifecycle and its selected renderer, then measures and masters each MP4 audio track | `videos/<slug>/renders/<format>.mp4`, `<format>.mp4.master.json`, `<format>.mp4.render.json`, `description-credits.txt` by default |
| `verify`   | Probes the rendered files and writes contact sheets across the whole duration         | `videos/<slug>/review/<format>-sheet.jpg`          |

At the synthesis boundary, the shared line classifier assigns every line a marker, timestamp, tag, heading,
prose, blank, or note class, then applies the corresponding screenplay or story transition table. A short prose
line of at most six words with no ending punctuation followed by lowercase prose is reported as a possible continued fragment in either
dialect; it stays prose and its narration is unchanged. A bare story heading above a paragraph is reported and
used as the section title, while screenplay narration that begins with its section title is an error.
`assertScriptReadyForSynthesis` is the shared guard: `produceAudioPipeline` calls it at the start of the
pipeline's narrate stage, including on resumed forced narration, and Studio voiceover routes check through the
same assertion before invoking TTS. Title leaks stop with an error; notices travel through progress or response data.

Progress arrives through the second argument to `runProduction`: one `ProductionProgress` per
event, carrying the stage, its status, a human-readable message, an optional 0..1 fraction within
the stage, and milliseconds since the run began.

Rendered paths are returned in `result.outputs`. By default they are written inside the video
package at `videos/<slug>/renders/<format>.mp4`. With `ProductionRequest.deliver` (CLI `--final-export`,
MCP `finalExport`), full renders are published to the title library instead and each output carries a
`delivery` receipt; see [Final delivery](WORKFLOW.md#final-delivery). When `ProductionRequest.outDir` is set,
each file is written as `<outDir>/<slug>-<format>.mp4` instead, without replacing an existing file (see
[Final delivery](WORKFLOW.md#final-delivery) for reruns).

The shared render lifecycle, profile policy, cancellation behavior, and render sidecar format are
documented in the [RenderJob reference](RENDER_JOB.md). The render stage draws every format with the native
renderer; a film it cannot draw fails the stage with every reason ([The renderer](NATIVE_RENDERER.md#the-renderer)).

After each render, the master stage measures the delivered MP4 with `ebur128` and targets -16 LUFS
integrated within 0.5 LU and true peak at or below -1 dBTP. If limiting is needed, it encodes an AAC
candidate while copying the video stream, remeasures that encoded MP4, adjusts gain from its measured
loudness, and tightens the limiter if encoded true peak remains above -1 dBTP. It retries up to five
times. Only a candidate meeting both targets replaces the original render; otherwise mastering fails
and the original is retained. The per-format `.master.json` records the measurement and result. If the
source has no measurable audible loudness, mastering is skipped, the original render is retained, and
the pipeline reports a warning. The render stage also writes
`description-credits.txt` from required attributions across the delivered Long and Reel soundtracks;
it is empty when no credits are required.

A failure throws a `ProductionError` whose `stage` field names where it happened, so a caller
never has to guess which part of the chain broke. An authoring stop returns a result instead:
`status: "needs_look"`, `"needs_design"`, or `"needs_reel_cut"`, with `nextSteps` naming the brief, the file to write,
the check command, and the instruction to rerun. Both `film` and `direct` exit with code 3.

## Look and design delivery

`ProductionRequest.design` and `--design <mode>` use the same policy for look and design:

| Mode | Behavior |
| --- | --- |
| `inline` (default) | Deliver through the studio-run agent, a recorded tmux pane, or steering inbox and wait for validated output. With no listener or a timeout, return the authoring stop to the invoking agent. |
| `agent` | Require a delivered coding agent; missing delivery or a timeout fails the stage. |
| `server` | Ask the film's recorded originating Claude session model (else the optional `videoModels.generation` override) for JSON, validate, and feed errors back for bounded retries. An exhausted retry returns an authoring stop. When the recorded harness is not Claude, its model is unusable, or no model is known, server-side generation is unavailable: one notice line is printed and delivery falls back to the session (agent or inline stop) instead of failing. See [REVIEW.md](REVIEW.md#5-video-model-policy). |
| `templates` | Explicitly compile a node-graph template film, stamped `design.source = "templates"`. |

`--no-bespoke` and `bespoke: false` select templates. Other modes never fall through to templates.
Server generation uses the Claude CLI in text-only print mode, with tools disabled. The injected
`designLlmCaller` handles both look and design for deterministic tests; `skipAgent` disables live delivery.

Every explainer gets a persistent scene. The look's scene shots suppress cards, scene+card shots
keep short copy over the stage, and device shots use the named device in an inset. Device data
still has to pass the narration honesty checks; a refused device keeps the scene plus its card copy
and records a warning in `design/visual-choices.json`.

`aideos look check` checks look shot and cast beat ids against `film.json`, cue phrases against each
shot's narration, each character performance's `character` (`{id, version, hash}`: it must resolve
to a checked spec at that version; a changed hash within the version is a warning and design and
render rebuild), its decisive shot and its one-to-one match with a design performance, and cast ids against `design.json` asset ids or SVG element ids when those inputs
exist. It reports which checks are waiting on inputs that are not available yet. Cast ids use
lowercase letters, digits, and hyphens, and one id can be represented by elements across several
design assets. The palette allows the locked colours plus the film's one accent: when a project carries a theme the user chose at creation (`theme.accentChosen: true`), `aideos design check` rejects assets drawing in the default purple or any other chromatic colour, and rejects a `look.json` or `design.json` that replaces the chosen accent.

`aideos design build` checks a package's look when one exists: shot coverage, declared cast in artwork,
changing SVG clips on carried objects inside scene shots starting within 0.4s of their spoken cue,
matching inset device overrides and camera keyframes within the existing 1.5-second cue tolerance. For a declared Three performance, anticipation
must start before its decisive word and the evaluated contact must land on that word; no clip at the
cue is required. Builds record provenance in `design/status.json`,
defaulting CLI builds to `hand-built` (`--source <who>` overrides). Older packages without a look can
still build directly; new production runs require one before design. A design rebuild refuses to overwrite
differences from a hand-edited `film.json`; move the edit into `design/design.json` or the builder, or
restore the manifest from `design/base-film.json` to knowingly start over.

Each build with a valid look records `design/plan-ledger.json` (also returned as `status.ledger`):
cast, carried changes, camera poses, performances, device shots and scene cue motion move from
`planned` to `bound`, then `realized`, or to `dropped` with an actionable reason. A dropped item
fails the build without replacing the film. An honesty-refused device must be authored honestly
or removed from the look plan; its text fallback no longer fulfills a planned device.

Design delivery exposes `judge: passed | failed | skipped` separately from structural build status.
Failed visual judgment returns `needs_design`. Skipped judgment remains unjudged and is reported
in production results as `designJudge: skipped`, including resumed runs; it does not claim a visual
pass. The pure contract in `backend/lookPlan/contract.ts` consumes evidence without capturing or
rendering frames, so another renderer can use the same acceptance policy.

## Soundtrack

Music and sound effects are compulsory on every video, and so is the end card, unless the film's [production controls](#opt-in-production-controls) switch one off (see [Compulsory finishing steps](WORKFLOW.md#compulsory-finishing-steps-every-video)). `runProduction` checks every requested format before the first frame renders and refuses, with a `ProductionError` at the render stage whose message names what is missing and the command that fixes it. The design stage warns when it could not assign the default music and effects (for example when the audio library is not cached).

`Film.soundtrack` records music sections, measured narration intervals, mix levels,
sound effects, and credits. The native emitter resolves them into the audio plan `aideos-encode` mixes (`resolveAudio` in `backend/renderIr/emit.ts`), and the Studio preview mixes the same audio plan natively (`docs/NATIVE_RENDERER.md`, section "The Studio preview"). The [workflow soundtrack overview](WORKFLOW.md#2-soundtrack-mixing) links to the full
[Audio Library and Management Commands](AUDIO_LIBRARY.md#2-soundtrack-mixing) reference. Use
`aideos audio fetch` to download listed assets, `aideos audio verify` to check the cache, and
`aideos audio import <id> <file>` to import a manual asset. Manifest entries can include SHA256
hashes to lock asset identity. The reference covers the manifest, mix behavior, chapter breath timing,
and speech measurements.

The look and design stages rebuild the film from the screenplay, and each carries the existing film's bound theme and accent (`film.theme`), authored `soundtrack` (unless it is a generated default score), `music` and legacy `sfx` onto the rebuilt film when the rebuild has none, so a film with only legacy effects still passes the delivery check and the project's chosen theme remains binding across recompiles.

The `soundtrack` block in `design/design.json` authors cue-based music sections and effects; where it is absent or incomplete, the default score and default effects fill in the music and the effects separately.
`aideos design check` validates the authored soundtrack; Studio edits are checked before they are
committed to the Long film. A design-authored soundtrack resolves its cues against Reel timing. If
there is no authored soundtrack in `design.json`, an existing `film.soundtrack` carries into the
Reel, while a generated default score is recomputed for Reel timing. Reel builds map standalone
clips through kept shots and retime, trim, and split linked video audio to follow its video. Loose
audio clips keep their source timing.

For default scoring, cache behavior, and soundtrack authoring and checks, see [Audio Library and
Management Commands](AUDIO_LIBRARY.md#2-soundtrack-mixing).

## Reel cut delivery

`ProductionRequest.reel` governs reel delivery in the API. It defaults to the design policy, with templates mapped to inline. The `film` CLI uses inline reel delivery by default; `aideos reel build` exposes an explicit `--delivery` option:

| Mode | Behavior |
| --- | --- |
| `inline` (CLI default) | Return `status: "needs_reel_cut"` with actionable next steps. This mode does not dispatch to an agent or wait for output. |
| `agent` | Dispatch the reel-cut task to a connected coding agent and wait for validated output. Feed check and cap failures back for up to three attempts; missing delivery or a timeout fails the stage. |
| `server` | Ask the film's recorded originating session model (else the optional generation override) to write or repair `cut.json`, feeding check and cap failures back for up to three attempts. With no usable server-side model it falls back to the `needs_reel_cut` stop instead of failing. |

The Reel is a separate 9:16 delivery made from the Long film's picture and design. If the Long delivery, including its Reel end card, is at most 179 seconds, it is an identity reel and reuses the Long narration. Otherwise, the cut has condensed narration for the kept shots and uses the Long narration backend, voice, and speed. The hard cap is 179 seconds for the full delivery; the end card counts toward it. The default writing target is 170 seconds, also counting the card. The defaults and end-card span come from `src/dl/delivery.ts` and `backend/reelCut/schema.ts`.

### Author and check a cut

Reel cuts support scene and node-graph films; legacy actor films are not supported. `aideos reel brief <slug>` reads the Long film and available design and look plans, then writes `videos/<slug>/reel/REEL_BRIEF.md`. The brief lists each shot's source narration hash, exact phrases to retain, visible text and numbers, motion floor, and whether the shot is decisive. The editable source is `videos/<slug>/reel/cut.json` with schema `aideos.reelcut/1`: include every Long shot exactly once and in order, either with condensed narration or an explicit drop and reason. Preserve the first-shot hook, last-shot payoff, decisive performances, locked phrases, and every on-screen number that remains visible (a label that was shown at the end of the previous shot and is gone within 0.5 s of the cut is that shot's exit fade, so the next shot need not say it). Condense across shots before dropping one.

`aideos reel check <slug>` is deterministic and read-only. It checks the cut schema, shot coverage and order, stale Long narration hashes, phrase locks, spoken numbers, drops, the estimated full-delivery budget, and each shot's camera motion floor. New content words trigger warnings for owner review. A kept shot with imported media also warns that numbers inside that media are not checked and must be reviewed by the owner; other failed constraints are errors. A passing estimate does not replace the measured build check: synthesis supplies actual shot durations, then design and delivery checks run against the compiled Reel. AI-authored cuts can render before the captain records approval; approval is optional and does not gate rendering. These authoring rules and checks landed in [merged PR 134](https://github.com/Mani212005/aideos/pull/134).

### Build and review

The build uses a valid cut to synthesize condensed narration, retime the shared design and picture, check the compiled Reel design, and write the derived package under `videos/<slug>/reel/`. Reel captions use the new narration while film-level and kept-shot owner placements carry over from Long. Shared design cues resolve against Reel word timings, and end cues resolve to the Reel story end. The chapter rail is renumbered to the kept shots (`backend/reelCut/chapters.ts`): the reel lists only the Long chapters that still have a kept shot, the first kept shot of each is its chapter cut, and a kept cut that continues a chapter becomes a pan, so a dropped chapter or opening shot never shifts or empties the rail labels. A design that declares `pictures` resolves them for the reel from the same pinned cache as the Long (sha256 pin checked, same refusal messages); the reel never generates a picture. Dropped scene shots collapse to zero-length cue spans; if that would collapse a visible animation into a snap, the design check fails and names the shot and element. **Splice (opt-in).** Add `"splice": {}` to `cut.json` (optional `"frames"`, 6 to 45, default 18; constants in `backend/reelCut/splice.ts`) to make dropped shots smooth instead of collapsed. Without it nothing changes. With it, the reel compile: (1) removes the camera poses whose cue names a dropped shot, so the camera eases between the kept poses, and pulls the earlier of two kept poses back when they would land on the same frame at a cut; (2) carries each element's net change across a dropped span as one `expoInOut` clip, placed in that element's idle gap (after the cut, else before it, 6 frames at least); (2a) when an element's dropped clips net to zero and it has no other clip, adds a one-frame hold clip at frame 0 with the value it had before the cut, so it does not fall back to its SVG default (opacity 1) from the first frame; (3) when the element is never idle, lets the next kept clip on that slot start from the pre-cut value, so the change is absorbed into its own easing; (4) stretches a camera glide the window cannot hold: when the move between the two kept poses around a dropped span would break the camera rule in the window (speed, acceleration or zoom step, the design check's own limits), the earlier pose keeps its frame, the later pose arrives as many frames later as the limits need (monotone spline, at rest at both ends, no easing key), and the move finishes inside the next kept shot instead of snapping or being squeezed. A later hold pose of the same state moves just past the arrival. The next kept shot must keep the camera hold share (30 %) and the frames its own next move needs; when it cannot, the compile fails with an error naming that shot and the missing frames, and nothing is loosened. A move that fits the window is left as in (1). When no gap fits and no kept clip can absorb the change, the collapsed clip stays and the unchanged design check reports the snap. A cut that drops nothing compiles identically. The reel build checks the look contract against the kept shots only: planned cast states, camera poses and shot rows of dropped shots are not part of the reel (`backend/reelCut/keptLook.ts`), and no contract rule is relaxed. The reel check still estimates each kept shot's motion floor from the Long camera; the measured design check after synthesis is the gate for the spliced camera path, so a spliced reel whose kept poses sit too close together fails there with the camera rule, not silently. A failed or stale build records its status and cannot be used for rendering. With the default inline delivery, an over-cap film without a valid cut returns `needs_reel_cut` and next steps; agent and server modes can author or repair the cut. The production pipeline's `reel` stage does the same work as `aideos reel build` and can make an identity reel without a cut.

```bash
# Write the brief and validate an authored cut. The maximum can be lowered below 179 seconds.
aideos reel brief <slug> [--max-sec 179] [--target-sec 170]
aideos reel check <slug> [--max-sec 179] [--target-sec 170] [--json]

# Build an identity reel or compile a checked cut.
aideos reel build <slug> [--delivery inline|agent|server]

# Run production through both output formats. The film CLI uses inline reel delivery by default
# and stops at a draft after assemble; --final-export (only on the user's explicit ask) renders them.
bun run backend -- film --script-file videos/<slug>/script.md \
  --title "<title>" --slug <slug> --formats long,reel --final-export

# Review every rendered format, or request the Reel alone.
aideos review <slug>
aideos review <slug> --format reel
```

`aideos review` writes a separate measured report and evidence for each rendered format. Read the Reel report (`review.reel.json`) for Reel-specific facts, including the delivered-length gate; the review command defaults to every rendered format. See [Review](REVIEW.md) for the criteria, artifacts, and review workflow. This measured review is separate from the optional Gemini visual review and from captain approval of the cut.

Studio's Edit-stage Reel controls are described in the [Studio workflow](WORKFLOW.md#4-interactive-web-studio-workflow-editor). The reel rebuild endpoint rejects example-package writes. Like every other mutating, voice synthesis and export route, it accepts requests only from a same-origin loopback Studio page; see [Studio API access](DEPLOY_HOSTING.md#studio-api-access). This is a local-origin guard, not user authentication.

Standalone `videoClips` and `overlayClips` are mapped from source time onto the reel timeline through the kept shots and capped to each shot's shortened narration duration. A clip spanning dropped shots is split into one clip per kept contiguous portion, and clips with no retained portion are omitted. Linked imported-audio clips are retimed, trimmed and split to match their video clips; other `audioClips` keep their source timing.

This clip retiming behavior was added in [merged PR 153](https://github.com/Mani212005/aideos/pull/153). Default Reel soundtrack scoring is documented in [Audio Library and Management Commands](AUDIO_LIBRARY.md#2-soundtrack-mixing) and [merged PR 159](https://github.com/Mani212005/aideos/pull/159); this section does not duplicate the scoring rules.

The reel stage fingerprints the long film, narration and word timings, reel cut, design inputs and artwork, and delivery settings. Changes to those inputs invalidate the derived reel. The cut records a narration hash for each long shot; when a long narration line changes, the reel check marks that shot stale until its reel line and source hash are rewritten.

## Resuming

Every stage records a fingerprint of its inputs in `videos/<slug>/run-state.json`. On the next run
with the same slug, a stage whose fingerprint still matches and whose outputs are still on disk is
skipped. Change the script and narration re-runs (caching lines under `videos/<slug>/voiceover_lines/` so only changed lines are re-recorded); change nothing and a crashed run picks up where
it stopped. `resume: false` ignores the cache entirely, and `force: ["design"]` re-runs one stage
while reusing earlier stages and invalidating every later stage.

The stage states and their legal transitions are one table in `backend/pipeline/runMachine.ts`
(`pending`, `running`, `done`, `failed`, `needs_input`); an impossible transition throws a named
error. Every transition, `running` included, is saved to `run-state.json` before the work continues
(`backend/pipeline/runState.ts`, atomic write), so a killed run leaves `running` on disk, and the next
run reports it, marks the stage failed (interrupted) and runs it again. A `running` stage owned by
another live run refuses the new run as already in flight. A `run-state.json` that cannot be read is
moved to `run-state.corrupt-<time>.json` and reported as a warning, not silently replaced. A stage
that needs authoring input ends in `needs_input`; it is a state, not an exception.

An agent's design answer is checked against the build record, not the status file's modification
time. A design task (pipeline or studio motion request) is opened as `design/request.json` before the
agent is asked. The agent answers it with `aideos design build <film> --request <id>` or the
`aideos_design_build` tool's `requestId`; the build records that id and a hash of its inputs in
`design/status.json`. A waiter accepts a passing build that carries its request id; the input hash
is recorded as information (authored inputs only) and is not compared. A
rebuild of identical inputs retains the recorded request attribution. Look-plan delivery uses a
changed content digest to detect a new `look.json`; reel-cut delivery retains its existing file-time
check.

A package that already carries its narration (`voiceover.wav`, `captions.vtt`, `voiceover_words.json`
and `narration.json`, for example a recorded voice, or a package copied without `run-state.json`)
keeps it: when `run-state.json` has no narrate record and the stored segments' text equals the
script's spoken text, the narrate stage resumes the files as is and reports that it is using the
recorded narration (`backend/pipeline/recordedNarration.ts`). Synthesizing again would replace the
voice and move every cue a hand-built design was timed to. Edit the script or `force: ["narrate"]`
to re-narrate deliberately.

**The owner's own recording (2026-12-25 decision).** A narration recorded in the Voice Booth and attached with "Use for
<film>" is never replaced by another voice on a rerun, whatever synthesizer setting, `--no-resume` or `force` is passed.
`produceAudioPipeline` is the one place that decides it (`keptOwnNarration` in `backend/audio.ts`, `backend/ownVoice.ts`), so
every caller keeps it. `voice-booth/own-voice.json` remembers which part of which take speaks each line. An unchanged script
uses the take sample for sample. A changed line stops the run and is named; a take of only that line is joined into the old
recording inside the pauses. Leaving out whole sentences needs no new recording. A Short cut from the film is spoken by the
same recording. The Studio's voice button asks before it replaces the recording, and keeps a copy.

By default a narrate record that carries a fingerprint is trusted: a changed `--tts`, `--voice`,
`--speed` or `--language` re-synthesizes. The request option `keepRecordedNarration` (default false)
widens the keep to a finished (`done`) narrate record stamped by another synthesizer, so the package's
own voice stays whatever synthesizer settings the run passes. An interrupted or failed narrate stage
always runs again. Only release acceptance (`scripts/release.ts`) sets it.

The look fingerprint includes script and measured durations. The design fingerprint includes the
look hash (look.json plus the content of every character it names, `lookPlanFingerprint`) plus the
design spec, its artwork, the narration word timings of a stage design and each character spec it
resolves, so authoring edits and character edits reopen design and invalidate later stages while
intake, narration and look are reused. A cached design is rebuilt under the source recorded on the
film (`agent`, `server-model` or `hand-built`), so an unchanged rerun writes the identical film and
reuses assembly and the render. Verify always probes the outputs again. Resuming also revalidates the plan
and rebuilds existing design.json: a missing or invalid artifact cannot reuse a completed stage.
Whenever design recompiles, it refreshes base-film.json so a prior snapshot cannot restore old
narration, timing or treatments.

`stopAfter` returns `status: "stopped"` after a named stage, which is how you inspect the film design before
paying for GPU time or a render.

## Auto-prompt: producing from a raw prompt

`backend/pipeline/director.ts`'s `runDirector` is the entry point above `runProduction` for when
there is no screenplay yet, only an idea. It drafts one with an LLM briefed on
[`docs/DIRECTOR_GUIDE.md`](DIRECTOR_GUIDE.md), validates the draft against the same grammar
`backend/scriptIntake.ts` parses, retries a rejected draft with the specific reason fed back to the
model, and hands a passing draft to `runProduction` unchanged:

```bash
bun run backend -- direct "Why attention scales quadratically" --broll --formats long,reel
```

`aideos direct "<prompt>"` does the same from the CLI launcher. Both stop at a draft after `assemble`;
add `--final-export` only when the user explicitly asked for the final mp4s. The plan is always model-driven, so there is no canned screenplay in the path.

## Narration

`backend/audio.ts` synthesizes each shot's narration sentence by sentence, assembles the pieces in the sample domain,
and returns the exact timing spine the film is built from. Each segment is split into whole sentences
(`splitSentencesForTTS` in `backend/narrationFlow.ts`, breaking an over-long sentence only at clause boundaries before
word fallback) so every sentence is synthesized whole and pauses sit only at sentence, clause, segment and chapter
boundaries. Before text is sent to the synthesizer, `toSpokenForm` (`backend/narrationPronunciation.ts`) applies the
standing pronunciation lexicon (`DEFAULT_PRONUNCIATION_LEXICON`: OpenAI, Anthropic, DeepSeek, Llama, Codex, Claude,
Gemini, GPU, H100, H800, LLM, Riemann, Euler and similar, plus any inline `{written|spoken}` overrides) while keeping
written spellings untouched in `captions.vtt`, `voiceover_words.json` and `narration.json`. Each narration line is
stored under `videos/<slug>/voiceover_lines/` keyed by a content fingerprint (its words plus the voice, speed,
pronunciation lexicon digest, chunk limit and sample rate; see `backend/voiceLines.ts`), so regenerating voice-over
re-records only changed lines (or lines affected by a lexicon update) and reuses every other recording untouched.
Recordings no current line uses are pruned for the same voice at any time-stretch rate or lexicon digest, so switching the rate
retires the other rate's recordings (and re-records the lines if you switch back). Trimming, engine mid-sentence pause
compaction (`compactInternalPauses`), boundary fades, gap insertion and peak normalization all happen on samples rather
than on encoded files, so the reported segment and sentence offsets are exact and nothing is stitched across a
sample-rate or channel-layout mismatch. After loudness normalization, local post-synthesis voice cleanup (`applyNarrationCleanup` in
`backend/narrationCleanup.ts`) runs as the last audio processing step on the generated `voiceover.wav` only (never on
reference voice recordings and never via a hosted service). It is ON by default through a local command template taking
`{in}` and `{out}` (`AIDEOS_NARRATION_CLEANUP_CMD` or `narrationCleanup.command` in `aideos.config.json`), fails plainly
naming the setting when unconfigured rather than silently skipping, can be turned off with
`AIDEOS_NARRATION_CLEANUP=off` (or `narrationCleanup.enabled: false`), and replaces `voiceover.wav` in place so only
the cleaned narration is kept (no plain-and-cleaned pair). Then two standing checks run on the **final cleaned**
`voiceover.wav` before the run advances to rendering: (1) `checkNarrationFlow` (`backend/narrationFlow.ts`) measures the
final audio against every sentence span using the shared voice-activity floor and fails with `NarrationFlowError` if
any silence strictly inside a sentence exceeds `0.35 s`, and (2) `checkNarrationPronunciation`
(`backend/narrationPronunciation.ts`, `backend/narrationTranscribe.py`) transcribes the final WAV offline with local
Whisper (`$AIDEOS_STT_PYTHON` or `python3`; headless build hosts have no audio output, so offline speech recognition is
how every lexicon word is verified before delivery) and fails with `PronunciationCheckError` if any lexicon word is
misheard or missing, or any script line is missing, cut off or said twice, when a second listen to just that line agrees (see [NATURAL_NARRATION.md](NATURAL_NARRATION.md); a missing local Whisper engine fails plainly naming `AIDEOS_STT_PYTHON`; `AIDEOS_PRONUNCIATION_CHECK=off`
turns the check off and is recorded as `disabled`; the speechless tone backend is recorded as `not_applicable`). Cleanup that
changes the narration length by more than 0.05 s fails, and the narration is published to `voiceover.wav` only after cleanup
and both checks pass; the Studio `/api/generate-voiceover` route runs the same `verifyAndPublishNarration` step and returns its
`cleanup`, `flowCheck` and `pronunciationCheck` reports in the 200 response (and in `narration.json` for the cloned voice). The
default pause is 170 ms between narration segments and 750 ms before a segment that opens a new
chapter (the house pace gaps, `HOUSE_PACE` in `src/dl/pacingProfile.ts`). For tagged screenplays, chapter boundaries are inferred from narration-bearing sections;
scene-film voiceover beats can provide chapter names explicitly. Both pause lengths and explicit
chapter-start flags can be overridden through the audio options. The longer chapter breath gives
later music changes room to land between spoken lines. The assembled audio is then normalized to
-16 integrated LUFS with -1 dB true-peak headroom via FFmpeg
loudnorm to satisfy the review loudness standard without changing its duration. Audio shorter than
3 s (the end card's spoken line) is padded to loudnorm's three-second window, normalized with 0.5 dB more
true-peak headroom, and trimmed back to its exact sample length, so a short clip is not left near silent
(`normalizeNarrationLoudness` in `backend/audio.ts`). See
`backend/pcm.ts` for the sample-domain helpers and `backend/voiceover_stutter.test.ts` for the
defect classes that are held closed by regression tests.

The film's shot lengths are written in whole milliseconds from the narration's own segment offsets
(`shotDurationsOnMillisecondGrid`), not by rounding each shot's duration on its own: independent
rounding adds up to half a millisecond per shot, so a long film would run behind its recorded voice
and a design cue on the first word of a later shot would resolve to nothing. Summed up to any shot,
the lengths land exactly on that shot's narrated start, the same millisecond its first word is
timed on.

### Voice of choice

The owner's cloned voice is the voice of choice: every film is narrated with it, by every worker, in every
run and test. Backends live in `backend/tts.ts` and the default is `vcd` (My voice, Studio keys `vcd-my-voice`
and `vcd-my-voice-hi`), served by the local `vcd` service on loopback (`backend/vcdClient.ts`, `voiceClone`
in `aideos.config.json`; `AIDEOS_VCD_URL`, `AIDEOS_VCD_VOICE_ID` and `AIDEOS_VCD_LANGUAGE` override it,
`--language auto|en|hi` per run). When the service is not reachable the run fails with a plain reason and
never swaps to another voice. The voice is never guessed: a configured value matches an enrolled id exactly first,
then a unique exact name (a name shared by several enrollments fails with `ambiguous_voice`; set the exact id); with none configured, the one voice named `my-voice` or `me` is used; anything else
fails listing the enrolled choices. One `timeoutMs` deadline bounds a whole vcd synthesis (discovery, submit retries,
polling, audio download). It is 5 minutes per narration line by default; set `AIDEOS_VCD_LINE_TIMEOUT_SECONDS` (a number
of seconds above 0, up to 86400) to raise it on a busy machine. A bad value fails the line with a plain
`invalid_config` message instead of being ignored. `backend/httpDeadline.ts` holds the shared, injectable deadline policy that also bounds
speech-provider and audio library download requests. No worker may switch to another voice (Kokoro, Google, Deepgram, macOS `say` or
the `tone` placeholder) without the captain's word.

Starting the voice service:

- On the Linux machine that holds the enrolled voice: run `vcd serve`. It listens on `127.0.0.1:8740` only.
- From any other machine: open an SSH tunnel to that service and leave it running,
  `ssh -N -L 8740:127.0.0.1:8740 <the Linux machine>`. Aideos talks only to loopback addresses (it refuses any
  other URL), so the tunnel is the one way to reach a remote service. Voice recordings and enrolled-voice data
  never leave the Linux machine and are never committed.
- Check it with `curl -s http://127.0.0.1:8740/v1/voices`, which lists the enrolled voice names and ids (no audio).

Tests and CI have no voice service and no recordings. The `bun run test` preload (`backend/testSupport/fixtureVideosDir.ts`)
installs a deterministic fake of the service (`backend/testSupport/fakeVcd.ts`): it answers the same loopback API on
the default address, reports the owner voice id and the real `vcd:<voice id>:<language>` backend name, so cache
fingerprints and `narration.json` carry the real shapes, and returns a quiet tone sized from the word count, never
speech. A test never reaches a real service and never commits voice audio.

To make the voice sound less robotic, a line can be spoken as several takes and a selector can keep the most natural one
(`takeSelector` on `ProduceAudioOptions`, cached under a key that carries the selector; a backend without
`synthesizeTake` makes one take per line); the blind A/B listening test the owner judges a voice with is defined there
too. See [Natural narration](NATURAL_NARRATION.md).

The design check (rule `voice-of-choice`) fails when a package's `narration.json` records any narrator other
than the voice of choice (`vcd`), or records none (a missing or non-string `ttsBackend`). It runs in
`aideos design check <film>`, in the design stage of `runProduction` (`buildDesign`) and in the reel build, so a
film narrated by another voice is not built or rendered. Only the captain may allow one, by setting
`AIDEOS_ALLOW_OTHER_VOICE=1` for the run, which downgrades the finding to a warning that stays in the report.

Other backends exist only for the captain's explicit choice. Kokoro-82M runs locally through ONNX with no
API key and is configured with a default pace multiplier of 1.05 (`DEFAULT_KOKORO_SPEED`:
the smallest 0.05 step whose fixture take clears the house pace wpm floor, measured; `AIDEOS_TTS_SPEED` or `--speed` overrides);
`AIDEOS_TTS` or the `ttsBackend` option pins `kokoro`, `google`, `say` or the offline `tone`
placeholder instead. A backend without its own speaking-rate setting (`vcd`, `google`, `say`, `tone`) is
re-paced to the house narration rate line by line with a pitch-preserving time-stretch (`timeStretch` in
`backend/pcm.ts`, `narrationRate` on `ProduceAudioOptions`), and the rate is part of each line's cache key. Kokoro runs in a separate process (`backend/kokoroWorker.mjs`) because it
resolves its voice files relative to its own module directory and because the ONNX thread pool
aborts the process on teardown when loaded inside the TypeScript loader.

## B-roll

In explicit templates mode, shots are flagged for footage by a `[VISUAL]` beat containing a footage marker (`B-roll:`,
`footage`, `live action`, `cinematic plate`). The design stage only accepts a beat whose narration
fits inside one clip with a second to spare - a clip shorter than its shot renders black for the
remainder - and spreads the remaining budget across the film rather than bunching clips together.

Rendering runs through `backend/engine/`; see `backend/engine/RUNBOOK.md` for the GPU box. Verify
the loop before a full run:

```bash
bun run backend -- engine-test "<prompt>" --engine ssh-wangp --seconds 5
```

Look-planned films reserve the footage treatment until framed b-roll is supported; their stage stays visible.

The assemble stage drops any clip that came back shorter than its shot and records a warning rather
than shipping a black tail.

## MCP server

```bash
bun run backend -- mcp        # stdio transport
```

Tools:

| Tool                     | Purpose                                                                    |
| ------------------------ | -------------------------------------------------------------------------- |
| `aideos_produce_film`    | Start a run. Returns a `runId` immediately.                                 |
| `aideos_propose_film_approval` | Propose a film's channel, style recipe and music; only the owner approves it ([Film approval](#film-approval-channel-style-and-music)). |
| `aideos_run_status`      | Poll a run: current stage, progress, recent messages, and the final result.  |
| `aideos_list_runs`       | Every run this server process has started.                                  |
| `aideos_list_films`      | Video packages on disk, with shot count, duration and B-roll status.        |
| `aideos_get_film`        | The validated film manifest for one package.                               |
| `aideos_edit_film`       | Plan and execute natural-language edits on a video package with rollback.   |
| `aideos_list_edit_log`   | Return the full provenance audit trail for a film's AI edit operations.    |
| `aideos_get_pending_tasks`| Fetch pending directing, voiceover, screenplay, and editing tasks.         |
| `aideos_claim_task`      | Claim a pending task to begin execution and prevent hybrid fallback.       |
| `aideos_complete_task`   | Mark a claimed agent task as completed with summary and execution results. |
| `aideos_report_step`     | Report execution step, tool call, or validation check to live Agent Trace. |
| `aideos_look_brief`      | Fetch the look planning brief for a film package before creating picture assets. |
| `aideos_look_check`      | Validate design/look.json and write design/LOOK.md.                         |
| `aideos_design_brief`    | Fetch the design brief for a film package.                                 |
| `aideos_read_file`       | Read a film look plan, design spec, SVG visual, or status JSON file.        |
| `aideos_write_file`      | Write design/look.json, design.json or visuals SVG in a film package.      |
| `aideos_design_build`    | Compile design.json, run design checks, and write the passing film.        |
| `aideos_design_check`    | Run design checks (schema, palette, accent, typography, pacing, honest numbers). |
| `aideos_frame_stills`    | Fetch sampled 1920x1080 review stills as images with frame metadata.       |
| `aideos_submit_frame_review` | Submit notes, suggestions, and image-text similarity scores.           |
| `aideos_blocking_check`  | Validate a grey-box blocking scene (see `docs/BLOCKING.md`).                |
| `aideos_blocking_render` | Render a blocking scene's reference frames for your own image tool (see `docs/BLOCKING.md`). |
| `aideos_add_clip`        | Hand over a clip made with the agent's own video tool as a take of a shot (prompt, tool, model, seed, take; `pin` wires it). |
| `aideos_add_picture`     | Hand over a PNG made with the agent's own image tool as a declared picture (model, seed, take, the prompt it used). |
| `aideos_list_takes`      | List the takes of a shot's clips or of one declared picture, with the pinned one marked. |
| `aideos_pin_take`        | Choose the take the film uses: wires a clip take into its shot, or pins a picture take in design.json. |
| `aideos_prompt_pack`     | Read-only per-shot image and video prompts for the agent's own tools ([PROMPT_PACK.md](PROMPT_PACK.md)). |

The four take tools exist because aideos never calls a paid image or video service: the connected agent (Codex, Antigravity, Claude) already has native generation tools, so it makes the media itself and hands the file over. A hand-over names an absolute path of a plain file on the agent's machine (a link, a relative path, a file of the wrong type or a file that is not decodable is refused), the sha256 can be passed so a changed file is refused, and a take number never holds two different files. A hand-over records provenance only and never declares rights: a handed-over clip stays `unknown`, and the film does not render it, until the owner declares it (`aideos assets rights <film> <assetId> --rights own`, or the studio); `aideos_add_clip` and `aideos_pin_take` return a `rightsNotice` saying so while it is still needed. When a hand-over asks for `pin` and the pin is refused (for example by the footage rules of the film), the take is still stored: `aideos_add_clip` and `aideos_add_picture` return `stored: true`, `pinned: false` and the reason in `pinError` (with `ok: false`) instead of a bare error, no pin is written and the film is unchanged; `aideos clips add --pin` and `aideos pictures add --pin` print the same and exit 1. They are in the confined toolset the studio serves to the agent it runs. The same operations are `aideos clips add|list|pin` and `aideos pictures add|takes|pin-take` in the shell.

`aideos_produce_film` (and its CLI forms `aideos film` and `aideos direct`, whose flag is `--final-export`) is a draft by default: without `finalExport: true` the run stops after the `assemble` stage, and the agent checks its work with stills. Set `finalExport` only when the user explicitly asked for the final export in the terminal; the user otherwise exports from the studio (Export, then Start, with Cancel available at any time and an explicit Download button when it finishes).

A full render takes tens of minutes, so `aideos_produce_film` never blocks: it starts the run in
the background and hands back a `runId` for the caller to poll. The design mode defaults to `inline`.
When authoring is needed, `aideos_run_status` reports `status: "needs_look"`, `"needs_design"`, or `"needs_reel_cut"` alongside
actionable `nextSteps`. For `needs_look`, call `aideos_look_brief`, write `design/look.json` with
`aideos_write_file`, validate with `aideos_look_check`, then call `aideos_produce_film` again with the same
slug. For `needs_design`, read `design/BRIEF.md`, write `design/design.json` and its SVGs, compile with
`aideos_design_build`, then rerun `aideos_produce_film`. For `needs_reel_cut`, read `reel/REEL_BRIEF.md`, write
`reel/cut.json`, validate with `aideos reel check <slug>`, compile with `aideos reel build <slug>`, and rerun.
Run records live in the server process, so
`aideos_run_status` only knows about runs that process started; the durable record is
`videos/<slug>/run-state.json`, which is also what makes a restarted run resumable.

## Verification

The `verify` stage probes each rendered file with ffprobe, measures audio levels and silence with
ffmpeg, and writes a twelve-frame contact sheet sampled evenly across the whole duration to
`videos/<slug>/review/`. It records warnings rather than failing, so a run always produces something
to look at: wrong frame size, a picture length that differs by more than a second from the
narration plus that format's end card (`src/dl/delivery.ts`), a missing audio stream,
clipping, or more than two and a half seconds of silence during the story.

`analyseAudio` and `contactSheet` in `backend/pipeline/render.ts` are exported, so the same checks
can be run against any file.

## Opt-in production controls

`aideos film --script-file screenplay.md --production production.json` takes an optional JSON file
for the film. `aideos direct` takes the same flag. For `aideos_produce_film`, pass the object as
`production`. A normal resume takes the saved choices when the object is omitted. A new object
replaces the previous choices, and `--no-resume` with no object starts from the defaults.

```json
{
  "timeSource": { "kind": "shots", "seconds": [4, 6, 5] },
  "voice": "off",
  "captions": "off",
  "music": "on",
  "sfx": "off",
  "background": "textured",
  "cta": "off",
  "chapterRail": "off",
  "cutOnBeat": "on",
  "formats": ["long"]
}
```

Shot timing uses one duration in seconds per screenplay section in document order. Tag the sections
as `## SHOT 1 - Title`, `## SHOT 2 - Title`, and so on. Use `[VISUAL]` and `[ON SCREEN]` in each shot.
Intake refuses a shot-timed script with `[NARRATION]` text, which includes every plain-text story,
because voice-off films would drop those words. Move them into `[ON SCREEN]` or select narration timing.
Shot timing and `voice: "off"` are selected together. Narrated productions use
`{ "kind": "narration" }` or omit the time source. Voice-off films have no narration captions.
Time motion for shot-timed films with frame or shot cues such as `beat-02+15`.

Supply a score with `--music` or author the soundtrack in the design. The default scorer fills
missing enabled music and effects. An explicit off choice is checked against the manifest at delivery.
Select a plain ground with `{ "plain": "Your reason for a solid ground." }`. A textured ground uses
the existing texture and coverage check. An omitted CTA uses the shared settings. Selecting
`cta: "off"` delivers the story without extra CTA frames. `formats` accepts `long`, `reel`, or both.
`cutOnBeat: "on"` moves scene cuts to the beat of the music where the voice leaves room; it is off by
default ([Cutting on the beat](AUDIO_LIBRARY.md#cutting-on-the-beat)).

Run `aideos all-check <slug>` to review the selected outputs (round order: [REVIEW.md](REVIEW.md#3-the-whole-check-in-your-own-agent-session-aideos-all-check), step 4). Reviews of an explicitly disabled
caption track verify the native render sidecar against the film and the complete MP4. Gemini also
checks the picture and sound, including visible cue timing against the music in a music-led cut.
Keep the render sidecar with the export when passing the MP4 to a separate measured review.

## Two writers on one film

The Studio, the command line, the pipeline and agents all write `videos/<slug>/film.json`, sometimes at the same time.
`backend/pipeline/filmStore.ts` is the only door:

- **A write names the film it started from.** `writeFilm` takes `baseRev`, the revision `readStoredFilm` returned, or `null` for a new film. When the film on disk has changed since, it throws `StaleFilmError` and writes nothing. The film on disk always stays.
- **A change that takes time goes through `changeFilm`.** It takes a function from film to film. When someone else saved meanwhile, it makes the change again on their film, unless both touched the same part. Then it throws `StaleFilmError` and names that part.
- **A planned edit counts the timeline as one part** (`planned: true`). Its times were chosen on the old timeline, so any other change to shots, clips, captions or sound is a clash. The MCP tool `aideos_edit_film` works this way: it answers `applied: false` with `code: "stale_revision"`, or applies the edit and says in `warnings` what someone else changed.
- **The Studio routes that take a film take its `baseRev` too** and answer 409 `stale_revision` with the film on disk.
- **The file is swapped in whole**, by a temporary file and a rename, so a reader or a crash never meets half a film.
- **A rebuild and a rerun keep every edit.** `aideos design build`, the MCP build tool and a rerun of the pipeline make the film anew from its script and design. `design/unedited-film.json` holds the film as AIDeos would have it if nobody had edited it. `backend/filmEdits.ts` compares that with the film on disk and puts every difference back into the new film, also one saved while the run was working. Writes that are AIDeos's own work say so with `generated: true`; every other write counts as an edit. Music AIDeos chose and cuts it moved to the beat are its own work whoever switched them on: they are taken out before the comparison and worked out again.
- **A clash stops the build or the run.** When the script or the design now changes the same thing as an edit, nothing is written, and the message names the scene and shows both versions. A cut in the Studio clashes with artwork that is timed to the film before the cut; to get new artwork, undo the cut, build again, and then make the cut once more.
- A film made before this record existed is compared with `design/base-film.json`. What a design writes (what a scene shows and its layout, the artwork, the camera moves, which music and effects play) cannot be told from an edit there: the new design replaces it, the message names everything it replaced, and the film as it was is kept in `design/before-rebuild.json`. The loudness of the mix stays, because no design writes it. After the first rebuild or rerun the film has its record, and nothing has to be guessed again.
- When the folder of a film was deleted, its generated copy in `src/dl/films/` does not count: a film made again under that name starts fresh.
- An all-check round that scored lower does not roll the film back when someone edited it while the round ran.

ESLint refuses a `film.json` path outside the store. `LEGACY_FILM_PATHS` in `eslint.config.mjs` lists the files that still
build one; the list only shrinks.

## Preserve owner caption placement

`film.captionPlacement` and `shot.captionPlacement` hold independent `long` and `reel` cards.
Each card records normalized `x` (centre), `y` (top), `w` (width), and `locked`.
Missing placement fields use the format default card (centred bottom in `long`, the reel caption safe zone in `reel`). See [owner caption cards in `src/dl/README.md`](../src/dl/README.md#owner-caption-cards) for card geometry, auto-width behavior, and selection ring details. Explicit `w` values from 0 through 1 are clamped by format to the
minimum and maximum; omitted `w` remains auto-sized. A shot exception overrides its film-wide card only in the specified format, and the
renderer fixes placement and wrapping at each phrase's start.

Both film writers use `carryCaptionPlacement` in `src/dl/captionPlacement.ts`. Rebuilds preserve
omitted entries and cannot change locked entries. The studio's save endpoint is the owner writer,
so the studio owner may move or reset a locked caption, including through undo. The existing studio
endpoint trusts its local editor caller and has no separate authorization layer. Locks bind checked
agent edits and rebuilds, not owner writes. A rebuild that removes a shot with an owner exception
fails with `caption-placement` and names the shot instead of losing the exception.

Agents and the MCP AI edit flow use `set_caption_placement` through the transactional edit
interpreter. The operation takes `format`, `scope` (`{kind:"film"}` or `{kind:"shot",shotId}`),
and `placement` (`{x,y,w}` or `{preset:"top"|"middle"|"bottom"}`). Locked targets are refused.

## Agent rules detail (moved from AGENTS.md)

### Claude screenplay intake

- `backend/scriptIntake.ts` is the single source of truth for parsing/serializing Claude-style screenplays (`## timestamp - Title` headers, with a range or a single start timestamp such as `## 0:30 - The Problem`, never leaked into the chapter title, `[VISUAL]`/`[NARRATION]`/`[ON SCREEN]` tag blocks, plus legacy `VO:`/`Voiceover:`/`Narrator:` conventions), extracting zero-leakage spoken narration, deterministically converting a user's plain-text story (paragraphs plus `#Start`/`#Conclusion` style markers) into the internal tagged form via `plainTextToTaggedScript` (tagged scripts pass through unchanged, `[VISUAL]`/`[ON SCREEN]` slots start empty, and agents fill only those), and compiling sub-shots and animated primitive blocks (`TextReveal`, `StatCounter`, `CodeBlock`, `Card`, `Divider`, `IconLabel`, `ProgressBar`) for Remotion, picking each primitive with the deterministic `heuristicPrimitiveSelection` from `backend/jev.ts`.
- Jev is asked once per film, not once per beat: `backend/jev.ts`'s `prefetchShotVisualAnswers` sends every beat in one batched request and `resolveShotVisual` gates each answer against the beat's live state. Never call `selectShotVisual` in a per-beat loop; it remains the path for a single decision and for test mocks.
- `bun run eval:visuals [-- --jev]` scores shot-visual choice on the labelled beats in `backend/eval/shot_visual_cases.json` (heuristic, raw Jev, and what ships after gating and grounding). Re-run it before changing a threshold, the criteria wording or the model, and add a labelled case only for a bad pick the captain identified, with his label.
- It has no Node-only imports, so `editor/src/components/ScriptEditor.tsx` (browser bundle), `editor/vite.config.ts` (dev server), and `backend/audio.ts` all import it directly instead of re-implementing screenplay parsing. Extend this module rather than adding another parser copy.

### Transcription and edit context

- `backend/transcribe.ts` holds the `TranscribedWord` type (the existing `WordInfo` plus a
  per-word `confidence` and a `filler` flag) and `readTranscriptWords`. No transcription runs in this repo: the Deepgram and
  Whisper transcribe function and `writeImportWords` were removed once nothing but tests called them.
  `readTranscriptWords` loads a package's `import_words.json` (`{words: TranscribedWord[]}`), else its
  `voiceover_words.json`, and returns a warning instead of an empty list when a file exists but is unusable.
  `backend/mcp/server.ts` and the studio `/api/ai-edit` route use it.
- `backend/editContext/` holds the pure signal-detection and context-assembly modules
  `detectFillers`, `detectSilences` and `buildEditContext`, each taking plain data and a
  `TranscribedWord[]`/`LayeredFilm` and returning a typed result with no I/O. `detectFillers`
  always flags a fixed strong-filler lexicon ("um", "uh", ...) and only flags a context-dependent
  word or phrase ("like", "you know") when the ASR backend's own confidence for every word in the
  span falls below a threshold, so a clearly-spoken "I like this" is never touched.
- `backend/audio.ts`'s `resolveAudioSourcePath` resolves candidates against both the caller's
  working directory (`callerWorkingDirectory()` in `backend/paths.ts`) and `REPO_ROOT` (also from
  `backend/paths.ts`, computed from the module location). The editor dev server is launched with
  `cd editor && bun run dev`, so its working directory is `editor/`, not the repo root every other
  caller (the pipeline CLI, `bun run test`) runs from; a cwd-only lookup silently failed to find any
  asset resolved from inside the editor (media upload playback, footage audio peaks, and now
  transcription) whenever the source was a relative path like `media/<file>`. Any new code that
  resolves a repo-relative asset path from within `editor/vite.config.ts` should reuse this helper
  rather than building its own working-directory-relative lookup. ESLint (`eslint.config.mjs`)
  rejects raw `process.env` and `process.cwd()` outside `backend/env.ts` and `backend/paths.ts`:
  read environment values through `environment` from `backend/env.ts`, the Studio port through
  `resolveStudioPort`, and the repo root, caller directory, `DEFAULT_FPS` and `DEFAULT_STUDIO_PORT`
  through `backend/paths.ts`.

### Production pipeline notes

- `backend/pipeline/run.ts`'s `runProduction` is the one programmatic entry point from a script to finished mp4s (intake, narrate, look, design, reel, b-roll, assemble, render, verify), with typed progress, per-stage resume via `videos/<slug>/run-state.json`, and stage-tagged errors. `backend/mcp/server.ts` exposes the same thing as MCP tools over stdio. Both are documented in [docs/PRODUCTION_PIPELINE.md](PRODUCTION_PIPELINE.md); drive a film through `runProduction`.
- `backend/pipeline/director.ts`'s `runDirector` is the auto-prompt entry point above `runProduction`: it drafts a screenplay from a raw prompt with an LLM briefed on [docs/DIRECTOR_GUIDE.md](DIRECTOR_GUIDE.md), validates the draft with `backend/scriptIntake.ts`'s own parser (retrying a rejected draft with the specific reason fed back), then hands a passing draft to `runProduction` unchanged. A user's plain-text story is converted deterministically by `plainTextToTaggedScript`, never reformatted by a model. `generateScreenplay` is the injection point tests use instead of a real model call; the real path always calls the model, so the plan is never a canned or templated screenplay. Reachable via `bun run backend -- direct "<prompt>"` or `aideos direct "<prompt>"`; like `aideos film` it stops at a draft after `assemble` unless `--final-export` is passed.
- The render stage's disk guard and its fixed PNG settings are documented in [docs/CI.md](CI.md).
- Narration is assembled in the sample domain (`backend/pcm.ts`), never by concatenating encoded files: trim, boundary fade, exact gap insertion and peak normalization on Float32 samples. That is what keeps segment offsets exact and boundaries click-free, and `backend/voiceover_stutter.test.ts` holds each defect class closed. Speech synthesis backends live in `backend/tts.ts`; `vcd` (My voice) is the default, Kokoro is the explicit offline option, and Kokoro runs in a separate process (`backend/kokoroWorker.mjs`) because its voice-file resolution and ONNX thread pool both break under the TypeScript loader.
- Components must read colour through `useTokens()` from `src/dl/theme.ts`, not the module-level `PALETTE`/`rule()` constants: those are derived from the paper-white theme and paint near-black text on the dark canvases every film actually uses. `useLayout().label()` now resolves its muted colour from the rendering theme too, so mono labels are correct without each call site overriding `color`.
- `src/dl/camera.ts` rounds cumulative timeline position, not individual shot durations, and `CanvasGraph`'s camera transform needs `transform-origin: 0 0` to agree with `solveCam`/`projectBox`. Both are load-bearing for audio-visual sync and framing; see the comments at each site before changing them.
- Voiceover audio and captions are resolved directly within each video package under `videos/<slug>/` (accessible via the tracked `public/videos` symlink). `produceAudioPipeline` (`backend/audio.ts`) writes `voiceover.wav`, `captions.vtt`, and `voiceover_words.json` directly into the package directory without copying into `public/`, keeping `public/` limited to tracked files.
- Library-backed soundtrack behavior and audio commands are documented in [Audio Library and Management Commands](AUDIO_LIBRARY.md#2-soundtrack-mixing).

- `/api/generate-voiceover` synthesizes through `backend/voiceSynthesis.ts` (Kokoro, Deepgram, Google, `say`). Kokoro holds ~400 MB, so it is skipped on hosts under 1.5 GB (`AIDEOS_KOKORO=1/0` overrides): loading it in the studio server OOM-killed the 512 MB Render free container and every request 502'd. Studio Kokoro never loads in the server process: it runs in the shared `backend/kokoroWorker.mjs` worker (one per server, started on first use and again after it dies) at an explicit pace of 1.0 (`STUDIO_KOKORO_SPEED`, not the pipeline's `DEFAULT_KOKORO_SPEED`), with text split to `KOKORO_MAX_CHARS` per request. A line that a fallback provider spoke is cached under the voice keys of the voices that spoke its sentences, in sentence order, never under the requested one, and the reply lists those voices in `otherVoices`. The `narration.json` that a cloned-voice Studio recording writes records the voice that spoke as `ttsBackend` (`narratingVoiceKey` in `backend/voiceLines.ts`), not the requested one: the one voice when a single voice spoke every line, and when several did, the requested voice if it spoke any line, otherwise the voice with the most lines (a tie goes to the one that spoke first). Per-line truth stays in the line cache. A total failure returns 503 with per-provider reasons.

### Jev shot-visual choice

- `backend/jev.ts` is the single shared decision client (CHOICE plus confidence gating plus heuristic fallback): `selectShotVisual` (Text/StatCounter/TokenStrip/Plot/MatrixGrid/Distribution/LayerStack/ScaleBar). Do not fork a second client; reuse its endpoint/timeout/mock shape.
- `backend/pipeline/design.ts`'s `compileFilmFromScreenplayAsync` is the compile path: model-authored visuals validated against `blockSchema`, footage precedence preserved. `backend/pipeline/run.ts` design stage uses it.
- The Jev endpoint is text-only (no image input), so it cannot judge rendered stills. SVG asset routing is deliberately not part of this compile path yet. Rendered frames are judged after the design by the vision judge (see below), which gives Jev text only.

### Long dashes and screenplay parsing

- `backend/scriptIntake.ts` legitimately matches literal em/en dash characters as part of normalizing user-authored screenplay input (e.g. bare timestamp headers like "0:00" through "0:20" followed by a dash-separated title). To keep the module free of literal dash bytes while preserving that behavior, it and its test (`backend/claude_script_intake.test.ts`) use `\u2014`/`\u2013` escapes inside regex and template-literal fixtures instead of the raw characters. Follow the same pattern (escape sequence, not raw character) whenever dash-handling code or its test fixtures genuinely need to represent an em/en dash.
