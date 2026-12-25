<!-- File Description: End-to-end architecture and video production workflow specification for Aideos. -->

# Aideos: Complete Architecture & Video Production Workflow

This document details the complete end-to-end workflow of the Aideos Explainer Video Engine, explaining the 4 core design language axioms, the 5-stage automated audio-first produce pipeline, the interactive web studio, and video rendering.

---

## 1. The 4 Fundamental Design Language Axioms

Aideos is engineered around 4 strict architectural invariants:

1. **Films are Pure Data (`videos/<slug>/film.json`, with generated `src/dl/films/*.ts` shadows)**:
   - No React runtime logic, side-effects, or random math inside film definitions. Every film is a pure, serializable JSON data structure conforming strictly to `filmSchema` (`src/dl/schema.ts`).
2. **Master Clock Audio Spine**:
   - Story duration is never guessed. The synthesized voiceover audio is the master clock for the story, and total shot durations must sum to the voiceover length within $\pm 50\text{ms}$. Each delivered format always appends its configured end card after the story; no film can disable it.
3. **Derived Camera Framing**:
   - The virtual camera never uses hardcoded pixel offsets. Viewport centers, zoom factors, and bounding boxes are mathematically derived from continuous 2D node coordinates $(x, y, w, h)$ on the spatial canvas graph.
4. **Declared Palette with Semantic Theme Tokens**:
   - Colors map to semantic tokens (`canvas`, `surface`, `ink`, `muted`, `hairline`, `accent`) with a measured contrast floor. Switching themes (e.g. Archival Paper, Blueprint, Charcoal, Warm Editorial) recolors scenes and cards with measured contrast and harmony.

---

## Compulsory finishing steps (every video)

Three things are part of making every video, not options. Delivery is refused with a plain-language message naming the missing piece when a Long or a Reel lacks any of them (`backend/deliveryGate.ts`, `aideos design build` (which warns), `runProduction` before any frame renders, `bun run render`, the all-check render and the Studio export). A fourth check, the film's own textured ground, sits beside them in the same delivery gate; [GOOD_VIDEO.md "A textured ground"](GOOD_VIDEO.md#a-textured-ground) owns it.

The only exception is a film whose explicit [production controls](PRODUCTION_PIPELINE.md#opt-in-production-controls) select `music: "off"`, `sfx: "off"` or `cta: "off"`. The gate then refuses that film if it still carries the switched-off source. Films without production controls keep all three steps.

1. **Music**: a soundtrack for the whole delivered video. Author it in the `soundtrack` block of `design/design.json`, or let `aideos design build <film>` assign the deterministic default score from the audio library.
2. **Sound effects**: effects on real visual events (chapter cuts, counters, cards, the end card). Author them in the same block, or let `aideos design build <film>` place the default effects.
3. **The call to action end card**: appended after the story in both formats by delivery itself, with its copy and length from `aideos.config.json`. `aideos end-card <film> off` is refused, and an old per-film `endCard.enabled: false` is ignored; only `cta: "off"` in the film's production controls removes it.

Run `aideos audio fetch` once before the first design build, because the default music and effects only use verified cached library items; without the cache the gate refuses the film and says so.

---

## The voice of choice (every video)

Every narrated video uses the owner's cloned voice (the local `vcd` service, Studio keys `vcd-my-voice` and `vcd-my-voice-hi`). It is the default and the voice of choice for every worker, run and test; no worker may swap to another voice without the captain's word, and a missing service fails plainly instead of changing voice. Start it with `vcd serve` on the Linux machine (loopback only), or from another machine through an SSH tunnel, `ssh -N -L 8740:127.0.0.1:8740 <the Linux machine>`. Tests use a deterministic fake of the service that reports the owner voice. The design check (also run by the design stage and the reel build) fails a film narrated by another voice unless the captain allowed it with `AIDEOS_ALLOW_OTHER_VOICE=1`. Details: [Voice of choice](PRODUCTION_PIPELINE.md#voice-of-choice).

---

## 2. End-to-End Workflow Diagram

```
┌──────────────────────────────────────────────────────────────────────────────┐
│  STAGE 1: SCREENPLAY                                                         │
│  • Raw Prompt / Technical Topic -> Director drafts a Claude screenplay       │
│  • Or your own story: plain paragraphs (#Start, #Conclusion markers ok)      │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │ Script Text
                                       ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│  STAGE 2: AUDIO-FIRST TIMING SPINE ENGINE                                    │
│  • Shot-scoped segmentation & owner-voice (vcd) audio synthesis              │
│  • Silence trimming & chapter-aware pauses (see Production Pipeline)         │
│  • Word-level forced timestamp alignment -> captions.vtt                     │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │ Master Audio Duration & Captions
                                       ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│  STAGE 3: SEMANTIC VISUAL SYNC & 7-RULE PACING GATE                          │
│  • Evaluates narration meaning at each second -> Selects visual blocks        │
│  • Enforces Pacing Gate: Max 25s hold, no consecutive repeats, 60s breathers │
│  • Emits the shot list in film.json (durations, camera moves, and stages)    │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │ Verified Shotlist
                                       ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│  STAGE 4: SPATIAL CANVAS GRAPH & SCENE ASSEMBLY                              │
│  • Computes 2D node coordinates (x, y, w, h) & directed edges               │
│  • Assembles visual devices, camera framing, and canvas stations             │
│  • Compiles authoritative film.json data model and syncs activeFilm.ts       │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │ Compiled Film Data
                                       ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│  STAGE 5: NATIVE RENDER ENGINE & INTERACTIVE STUDIO                          │
│  • Web Editor UI (dev: 3001, stable: 3002): Words, Look, Cut, Check lenses   │
│  • Landscape Long Master (<Title>.mp4, 1920x1080 @ 30 FPS)                  │
│  • Vertical Reel Master (<Title> - Vertical.mp4, 1080x1920 @ 30 FPS)       │
│  • Kinetic Subtitle Karaoke + Dynamic Audio Music Ducking                    │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Step-by-Step Pipeline Execution

### Stage 1: Screenplay (`backend/pipeline/director.ts`, `backend/scriptIntake.ts`)
1. **Intake**: Receives a technical topic (`aideos direct "<prompt>"`), the user's own plain-text story, or a hand-written Claude screenplay (`aideos film --script`). A plain-text story is converted to the internal tagged form by Aideos itself (`plainTextToTaggedScript`, deterministic, no agent); the agent only fills the visual and on-screen slots.
2. **Director Draft**: For a topic, an LLM briefed on [docs/DIRECTOR_GUIDE.md](DIRECTOR_GUIDE.md) drafts a screenplay, and `backend/scriptIntake.ts` validates it before production starts.
3. **Output**: `videos/<slug>/script.md` containing the timestamped beats with visual direction, narration, and on-screen text.

### Stage 2: Audio Synthesis & Alignment (`backend/audio.ts`, `backend/pcm.ts`, `backend/tts.ts`)
1. **Shot-Scoped Segmentation**: Splits script text by Claude screenplay tags (`[NARRATION]`), paragraphs, or explicit shot arrays into discrete shot-scoped narration segments without slicing internal sentence punctuation or leaking visual tags.
2. **TTS Synthesis & Chunking**: Synthesizes speech per shot segment via the owner's cloned voice through the local `vcd` service (the voice of choice and the default; fails plainly when it is not reachable, never swaps voices), or, only with the captain's word, Kokoro-82M ONNX (offline, default speed 1.05, the smallest step that clears the house pace floor), Google Cloud Neural Audio, or macOS say using whole-sentence splitting and the standing pronunciation lexicon. Each narration line is stored under `videos/<slug>/voiceover_lines/` keyed by a content fingerprint (its words plus the voice, pace, any time-stretch rate, pronunciation lexicon digest and chunk limit, `backend/voiceLines.ts`), so regenerating re-records only changed lines and reuses every other recording.
3. **Sample-Domain Assembly & Normalization**: Trims silence samples from Float32 buffers, applies short boundary fades to eliminate stitch clicks, inserts exact whole-sample pauses between shot boundaries, normalizes peak amplitude, applies loudness normalization to -16 integrated LUFS (-1 dB true peak), and stages the narration. Local voice cleanup and the standing flow and pronunciation checks then run on the final audio before `voiceover.wav` is published (see [PRODUCTION_PIPELINE.md](PRODUCTION_PIPELINE.md#narration)).
4. **Alignment & Cues**: Derives exact word-level millisecond start/end timestamps, written to `captions.vtt` and `voiceover_words.json`.

### Stage 3: Semantic Visual Choice (`backend/pipeline/design.ts`, `backend/jev.ts`)
1. **Semantic Match**: Inspects each spoken sentence to determine the best visual presentation:
   - Showing code or terminal commands -> `CodeBlock`
   - Explaining memory allocation or arrays -> `MatrixGrid`
   - Highlighting big performance numbers -> `StatCounter`
   - Showing token sequences -> `TokenStrip`
2. **Custom SVG Animation (`src/dl/scene/`)**:
   - For custom vector scenes, animates static SVG documents via declarative element-level timelines (`src/dl/scene/svgAnimation.ts`).
3. **Pacing Invariant Verification (`src/dl/schema.ts`, `scripts/validate_film.ts`)**:
   - First shot must cut (`move: "cut"`).
   - No device hold exceeds 25 seconds.
   - No consecutive repeats of the same device block without a canvas/text reset.
   - Viewer receives a text beat breather every 60-90 seconds.

### Stage 4: Spatial Graph & Canvas Layout (`backend/renderIr/emitNodeGraph.ts`)
1. **2D Node Layout**: Positions concept nodes on the continuous spatial graph with bounding boxes $(x, y, w, h)$.
2. **Camera Framing**: Solves continuous camera framing and zoom targets across canvas nodes.
3. **Package Assembly**: Assembles self-contained video package under `videos/<slug>/` (`film.json`, `script.md`, `voiceover.wav`, `voiceover_lines/`, `narration_log.json`, `footage/`, `visuals/`) loaded by `backend/videoPackageLoader.ts`.

### Stage 5: Native Video Rendering (`backend/nativeRenderer.ts`, `native/aideos-render`)
1. **Formats**:
   - `Long`: 1920x1080 landscape video for YouTube, desktop, and documentation.
   - `Reel`: 1080x1920 vertical format for mobile, TikTok, and social shorts.
2. **Audio Stack**:
   - <a id="2-soundtrack-mixing"></a>The emitter's audio resolution (`resolveAudio` in `backend/renderIr/emit.ts`), mixed by `aideos-encode`, is shared by the Studio preview and rendered output. The shared voice activity timeline drives music ducking and music review windows; see [Audio Library and Management Commands](AUDIO_LIBRARY.md#2-soundtrack-mixing) for its speech, pause, and gap behavior. Layered timeline conversions preserve soundtrack metadata alongside explicit audio clips.
   - Kinetic Subtitles: Synchronized word-level karaoke text reveal across Long and Reel, using the active theme accent. Captions default to the bottom; owner placements can vary by format and shot. See [caption placement](../src/dl/README.md#owner-caption-cards). Captions can also be disabled with "off".

3. **Autonomous Production Pipeline (`backend/pipeline/run.ts`, `backend/pipeline/director.ts`)**:
   - See [docs/PRODUCTION_PIPELINE.md](PRODUCTION_PIPELINE.md) and [docs/DIRECTOR_GUIDE.md](DIRECTOR_GUIDE.md) for the unified entry points coordinating intake, narrate, look, design, b-roll, assemble, render, and verify, or auto-prompting a film directly from a natural language topic.

---

## 4. Interactive Web Studio Workflow (`editor/`)

The Aideos Web Studio runs locally on `http://localhost:3001` for dev and `http://localhost:3002` for stable (launched with `bun run editor` or the channel launchers; see [Local releases](RELEASES.md)). The root URL opens the Signal entrance, whose **Explore more** leads into one shell (see `editor/README.md`): a Films home (every film with its state chip, and the Start box: the story and a few questions about what the owner wants; it names the film from the first words and opens Words) and a 4-lens editing interface (Words, Look, Cut, Check) with an Agent sheet in the header:

1. **Stage 1: Script (`ScriptStage.tsx`)**: Write the story as plain paragraphs (the tagged form stays internal, and Aideos converts plain text itself, never an agent), with the agent's visual and on-screen notes as collapsible notes beside each paragraph, a visible narration change list, automatic sub-shot compilation and per-line multi-provider TTS voiceover generation that re-records only changed lines (My voice via local `vcd`, Kokoro, Deepgram, Google Cloud TTS, macOS say).
2. **Stage 2: Look (`LookStage.tsx`)**: one lens with Ask (`LookAsk.tsx`, one box under the chosen shot's picture), the look plan (`DesignView.tsx`: stage, cast, captain approval via `approveLookPlan`, the shots with their artwork), the film's accent and background (`LookChoices.tsx`) and the footage action for a shot that needs footage (`LookFootage.tsx`).
3. **Stage 3: Cut (`EditStage.tsx`, hash `#cut`)**: Non-linear multi-track timeline displaying audio waveforms, track controls (lock, mute, hide), clip dragging with sticky snapping, a clip panel (a selected caption word clip shows one text control to edit that word), and model-driven AI edit panel connected to Agent Bridge. Its Reel controls show delivered length against the 179-second cap, the kept/dropped shots and condensed narration, backend reel checks, and a 9:16 preview; owners can rebuild through the existing reel delivery path.
4. **Stage 4: Check (`CheckStage.tsx`)**: The state of the film, the 6 hard gates and the 9.0 bar from `acceptance.json`, a fix list, and Export in the same lens.
5. **Persistent Preview & Controls**: Native-renderer preview (`backend/preview/`, at `film.fps`, standard 30 FPS) with 16:9 Long and 9:16 Vertical Reel aspect ratio toggling, transport controls, and live studio hot-reload reflecting agent updates in real time.
6. **Studio Export (`CheckExport.tsx`, `useExportJob.ts`)**: The header Export button and the header progress chip open the Check lens. In the lens, Export arms the export and shows Start. When a fix item refuses the export (footage, a hidden visual lane, missing music, sound effects or end card), Export is disabled and the reason shows beside it. Nothing renders until Start is pressed. Progress follows actual renderer frame counts, Cancel stops the render and deletes the partial video at any time, and a finished render shows an explicit Download button (no automatic download). A failed export keeps its full log under a Log fold. The verdict above it comes from `POST /api/acceptance/:id`, which answers with the Check view of the posted film. It shows the state word, the 6 gates and the score against the 9.0 bar. See [Review](REVIEW.md#3-the-whole-check-in-a-background-agent-aideos-all-check) for acceptance record semantics.
7. **Read-only Studio (`editor/src/state/studioAccess.ts`, `LocalStudioGuide.tsx`)**: A page that `/api/agent` does not report as local (a Tailscale or other network address, or a hosted deployment) shows a persistent Read-only banner. Save, undo and redo, Export, the Start box, Ask, agent dispatch and other editing controls are disabled, and edits are dropped before they reach history. Browsing, playback, seeking and hosted-safe previews keep working; a refused preview says to open Studio on the local machine instead of offering Retry. The banner and the Agent sheet say how to edit: when the page address names a port, open `http://localhost:<port>/` in a browser on the computer running that Studio; otherwise, or from another computer, run `aideos studio` on your own computer and open the local URL it prints. The server guard stays the enforcement ([Studio API access](DEPLOY_HOSTING.md#studio-api-access)).

---

### Final delivery

Studio Start, `aideos render`, `aideos reel` and the default `--final-export` path publish to
`~/Movies/AIDeos/<Title>/`. The first landscape file is `<Title>.mp4` and the first short is
`<Title> - Vertical.mp4`. Changed MP4s go in `Versions/` with their full SHA-256 in the filename.
An identical export reuses its existing path. If two titles resolve to the same portable
directory name, the second uses a stable suffix derived from its film ID and title.
The MP4 carries the original title. A film with production controls also gets `<file>.render.json`
beside its master, recording the delivered bytes, so `aideos review` can match the master to its film.

Studio's Delivery receipt and the terminal output give the exact title, absolute path,
SHA-256, runtime and evidence location. Evidence is under the library's hidden `.aideos/evidence/`
directory. Drafts, source assets and review contact sheets remain in the video package. Set
`AIDEOS_DELIVERY_DIR` to use a different library root. The library volume must support hard links
(for example ext4, btrfs or APFS); on a volume that refuses them, delivery stops with
`DELIVERY_VOLUME_UNSUPPORTED` and leaves existing files untouched. Delivery does not follow a
symbolic link at the library root: before rendering it stops with `DELIVERY_ROOT_SYMLINK`, names the
real folder, and asks you to set `AIDEOS_DELIVERY_DIR` to it.

`aideos film` and `aideos direct` with `--out <dir>` (MCP `outDir`) skip the library and write
`<slug>-<format>.mp4` into that directory instead. They never replace an existing file or its
records. A rerun that renders identical bytes counts as done and only adds records that are still
missing. Different bytes are refused and the existing file is kept. Records left beside a moved
MP4 are refused too.

`aideos review <slug>` and `aideos all-check <slug> --skip-render` use the most recent output of
each format: the latest title delivery or the newer package render. A delivery only counts while
the file at its recorded path still matches the receipt's SHA-256.

Mirror the library to the same location on the Mac by preserving the receipt's relative path
and checking its SHA-256 on both machines. Include `.aideos/titles/` when mirroring into a library
that will accept later exports, so each directory keeps its recorded ownership. Keep any
existing file whose checksum differs from the manifest.

## 5. CLI Commands Reference

| Command | Action | Output Artifact |
| :--- | :--- | :--- |
| `aideos` | Asks which coding agent to connect first, then starts the web studio and opens it in the browser | `http://localhost:3002/` (stable) or `http://localhost:3001/` (dev); see [Local releases](RELEASES.md) |
| `aideos-dev` | Launches updating dev studio on reserved dev port | `http://localhost:3001/`; see [Local releases](RELEASES.md) |
| `aideos-stable` | Launches stable studio or copies films into stable | `http://localhost:3002/`; see [Local releases](RELEASES.md) |
| `aideos version / which` | Shows channel, release tag, commit and checkout path | Terminal output; see [Local releases](RELEASES.md) |
| `aideos exit` | Gracefully stops the active channel's dev server | Terminal output |
| `aideos validate` | Runs strict schema & pacing validation | Runsheet & status in terminal |
| `aideos look brief <film>` | Writes look planning brief answering the 6 look questions | `videos/<film>/design/LOOK_BRIEF.md` |
| `aideos study <mp4...> [--name <n>] [--into <film>]` | Measures local reference videos as numbers only (two methods per pixel metric, disagreements excluded) and writes a style bible plus a look seed proposal; local files only, never downloads ([STUDY.md](STUDY.md)) | `.frames/study/<name>/<reference>/bible.json, bible.md, seed.json, seed.md` (and `design/look.seed.json` with `--into`) |
| `aideos compare <ours.mp4> <ref.mp4> [--out <dir>] [--send-to <film>]` | Compares one of our videos with a local reference as numbers only: a labelled contact sheet and a metric diff where only deltas both videos agree on (two methods each) are stated; `--send-to` types the summary into the originating agent session through the all-check feedback route, starting no agent ([COMPARE.md](COMPARE.md)) | `compare-<ours>-vs-<ref>/contact-sheet.png, diff.md, summary.md, compare.json` next to our video |
| `aideos look check <film> [--json]` | Validates look.json against schema and semantic rules; writes LOOK.md on PASS | `videos/<film>/design/LOOK.md` |
| `aideos design brief <film>` | Writes bespoke design brief for scene compilation | `videos/<film>/design/BRIEF.md` |
| `aideos design check <film>` | Validates bespoke film design and renders review stills | Terminal report, `.frames/<film>/` |
| `aideos design build <film> [--source agent\|server-model\|hand-built] [--request <id>]` | Compiles bespoke design and writes film on PASS (`--request` records the build as the answer to that open design request; see the [production pipeline reference](PRODUCTION_PIPELINE.md#resuming)), completing the compulsory music and sound effects with the default soundtrack, and warning while the film is not deliverable | `videos/<film>/film.json` (including the default music and effects), `reel/film.json` when a derived reel exists, `renders/description-credits.txt`, `design/status.json` |
| `aideos render` | Renders and delivers a landscape master | Title library (1920x1080) |
| `aideos reel` | Renders and delivers a vertical short | Title library (1080x1920) |
| `aideos reel brief <film> [--max-sec <seconds>] [--target-sec <seconds>]` | Writes the condensed narration brief with locks, hashes and motion budgets | `videos/<film>/reel/REEL_BRIEF.md` |
| `aideos reel check <film> [--max-sec <seconds>] [--target-sec <seconds>] [--json]` | Checks the authored reel cut without changing source data; see the [production pipeline reference](PRODUCTION_PIPELINE.md#reel-cut-delivery) for limits | Terminal report |
| `aideos reel build <film> [--delivery <mode>]` | Compiles condensed reel cut into derived reel film and audio | `videos/<film>/reel/film.json`, `voiceover.wav`, `status.json` |
| `aideos end-card <film> on` | Re-stamps the compulsory end card on one film (`off` is refused; use `cta: "off"` in the production controls instead) | Updated `videos/<film>/film.json` |
| `aideos studio` | Opens the Studio with no terminal agent | Studio browser tab (localhost:3001) |
| `aideos test` | Executes full automated verification suite | Test TAP results |
| `aideos produce` | Runs audio-first produce pipeline | `voiceover.wav`, `captions.vtt`, `film.ts` |
| `aideos direct "<prompt>" [--final-export]` | Auto-prompt: LLM director plans and produces a draft film from a prompt, stopping after `assemble`; `--final-export` (only when the user explicitly asked) also renders and verifies | Draft: `videos/<slug>/film.json`, narration and design. Final export: title library (or `<outDir>/<slug>-<format>.mp4` when `--out` is set) |
| `aideos review <slug\|mp4> [--format <format>]` | Runs deterministic quality review checks (default reviews every rendered format) | `<out>/review.json`, `review.reel.json`, evidence stills |
| `aideos gate <slug\|mp4> [--format <format>]` | Says whether a film is finished, and in plain sentences what stops it ([export gate](EXPORT_GATE.md)) | Terminal report; exit 1 when not finished |
| `aideos gemini-review <mp4>` | Evaluates video against 12-criterion rubric via Gemini 3.8 Flash (agy) | Terminal score & verdict, JSON |
| `aideos all-check <slug>` | Full check and repair, fixed by your own agent session (long and reel, 9.0+ bar) | `videos/<slug>/all-check/`, final MP4s |
| `aideos verdict <slug> [publish\|fix\|reject] [--note "..."] [--json]` | Records the owner's own watch verdict on a film (`fix` stores `publish-after-fixes`), or shows the saved one when no decision is given; automated checks never write it | `videos/<slug>/owner-verdict.json` |
| `aideos film [--final-export]` (or `bun run backend -- film`) | Autonomous pipeline (intake, narrate, look, design, reel, b-roll, assemble), stopping at a draft; `--final-export` (only when the user explicitly asked) also runs render and verify | Draft: `videos/<slug>/film.json`, narration and design. Final export: title library (or `<outDir>/<slug>-<format>.mp4` when `--out` is set) |
| `bun run validate:film <path>` | Standalone invariant validator for arbitrary film manifests | Runsheet & status in terminal |
| `bun run backend -- mcp` | Starts Model Context Protocol (MCP) server over stdio | MCP stdio interface |
| `bun run release <version>` | Runs full acceptance and promotes an approved stable release | Promoted tag and stable branch; see [Local releases](RELEASES.md) |
| `bun run release:setup` | Sets up independent local stable clone and channel launchers | Cloned stable checkout and launchers; see [Local releases](RELEASES.md) |

Reel-cut behavior, delivery modes, timing limits, shot-drop rules and review guidance are documented in [the production pipeline reference](PRODUCTION_PIPELINE.md#reel-cut-delivery).

## Agent integration detail (moved from AGENTS.md)

### AI Video Editing Core (Phases 2-4)

- `backend/editPlanner/schema.ts` defines the closed Zod discriminated union `EditOp` representing the entire editing vocabulary (text overlays, lower-thirds, slides, caption track, filler word removal, dead air removal, range trim, splitting, moving clips, clip speed, volume, mute/hide lanes, accent, theme, reordering). Unknown op kinds are rejected.
- `backend/editPlanner/validator.ts`'s `validateEditProgram(ops, context)` enforces semantic timeline bounds, entity references, and runs a dry-run simulation against `validateLayeredFilm`.
- `backend/editPlanner/interpreter.ts`'s `applyEditProgram(film, ops, context)` is a pure transactional interpreter mapping `EditOp[]` to timeline and voiceover engine operations with atomic rollback on failure. Supports `add_lower_third` for broadcast-style name/role callout cards, and synchronous video/audio clip speed adjustments.
- `backend/editPlanner/planner.ts`'s `planEdits(request, context, llmCaller)` uses a 3-attempt validate-then-repair loop feeding validation errors back to the model, returning `{ plan, ops }`.
- `backend/editPlanner/provenanceLog.ts`'s `appendEditProvenanceRecord` / `readEditProvenanceLog` records an append-only JSON Lines audit trail to `videos/<slug>/edit_log.jsonl` capturing natural-language requests, generated plans, resolved ops, repair attempts, dry-run status, and source tags, queryable via `GET /api/edit-log` and MCP tool `aideos_list_edit_log`. A missing log reads as empty history and an unparseable line is skipped with a warning; any other read failure (for example a permission error) is thrown to the caller.
- `editor/src/components/OnCanvasAiEditor.tsx` renders the model-driven AI edit panel with dry-run-then-apply UX, folding committed edits through `convertLayeredFilmToFilm` for a single undo step.

### Connected Agent Bridge Hub (Phase 2)

- `backend/agentBridge/` is the single authoritative hub for multi-channel outbound dispatch to connected AI coding agents.
- `backend/agentBridge/dispatcher.ts`'s `dispatchTask` sends rich context payloads (script, audio timings, film manifest, director invariants) to the studio-run agent when one is chosen and the task is a design task, else across Channel A (Firstmate steering inbox `FIRSTMATE_STEERING_INBOX` / `AIDEOS_AGENT_INBOX`), Channel B (MCP pull queue `aideos_get_pending_tasks`), and Channel C (tmux / local task file `.aideos_task.md`).
- Hybrid Fallback (Decision 1): Unclaimed pending tasks trigger in-process fallback execution after `DEFAULT_AGENT_TIMEOUT_MS` (15s) timeout, defused when an agent claims the task via `aideos_claim_task` or `taskQueue.claimTask`.

### Studio-run agent

- The studio runs the owner's coding agent itself, once per task (`backend/agentRun/runner.ts`). The header's Agent sheet (`editor/src/components/shell/AgentSheet.tsx`) lists the agent programs found on `PATH` (Claude Code, Codex, Antigravity, OpenCode) and keeps the choice, with an optional model, in `.aideos/agent.json` (`GET`, `PUT` and `DELETE /api/agent`; `POST /api/agent/cancel` stops a run). Only a local Studio page can choose; on any other page the sheet shows the local Studio guidance described in [section 4](#4-interactive-web-studio-workflow-editor).
- `dispatchTask` hands a design task (`design_film`) to that agent when one is chosen, and then skips tmux and the inbox so nothing runs twice. Only design tasks go to the studio-run agent: its tools reach design files (and the film's picture and clip takes) only, so every other task type (reel cut, frame review, scene builds, directives) goes to the inbox, tmux or task file as when no agent is chosen. The task starts at once in an empty scratch folder, through the driver that fits the agent (`backend/agentRun/driver.ts`): Antigravity over the Agent Client Protocol (ACP, `backend/agentRun/acpDriver.ts`), the other agents as one headless command (`backend/agentRun/oneShotDriver.ts`). Tasks run one at a time, in order. Status is the process itself (idle, or running task X since T), and the task queue follows it: claimed at start, completed or failed at exit. The sheet shows the running task with Cancel, the last result (the output tail and a model or login hint), and the tool calls the run made. An ACP run also streams the agent's messages, tool calls and refused requests to the trace bus as it goes.
- The agent is confined to the aideos MCP tools served statelessly at `POST /api/mcp` (`backend/agentRun/mcpRoute.ts`, `createMcpServer({ remote: true })`, which drops the production-run tools; design file access is limited by `backend/mcp/designTools.ts`, and the take tools in `backend/mcp/takeTools.ts` read only the plain clip or PNG file the agent names by absolute path and write only the film's clip take records and pins, its asset store, its picture cache, the pin of a declared picture in design.json and a pinned clip's footage wiring in the film). The endpoint needs no token: it answers only a process on the studio's machine, so its URL never goes stale. It refuses a browser `Origin` or proxy forwarding headers, which means a hosted deployment refuses it. Confinement per agent (`backend/agentRun/agents.ts`):
  - Claude runs with `--tools ""` and `--strict-mcp-config`.
  - Codex runs with `--sandbox read-only`.
  - Antigravity runs as `agy acp --sandbox` from its row in the ACP launch table (`backend/agentRun/launchTable.ts`, which also holds its minimum version, sign-in method and sign-in hint). The client advertises no file access and no terminal, hands the aideos endpoint over in `session/new` (never in Antigravity's global MCP config) and keeps the session in mode `default`. The approval policy (`backend/agentRun/acpPolicy.ts`) allows each aideos tool call once and refuses every other permission request (shell, file edits, other MCP servers, web fetches); the refusal shows in the activity line and the trace. The studio only loads the owner's stored sign-in (ACP `authenticate`, on Linux, with display and browser variables removed so it cannot open a sign-in page); a signed-out agent ends the run with the hint to run `agy login`. Earlier versions wrote an `aideos` server into Antigravity's global MCP config; the first Antigravity task removes that stale loopback entry once (`backend/agentRun/agyMigration.ts`) and leaves any other `aideos` entry in place with a note.
  - OpenCode runs with edit, bash and webfetch denied.
- The agent runs on the owner's local CLI login. Its environment drops the variables that would replace that login with an API key, a token or another auth mode (`agentEnvironment` in `backend/agentRun/agents.ts` lists them per agent). Project and region selectors such as `GOOGLE_CLOUD_PROJECT` pass through.
- Each agent process starts in its own process group (on Windows, its process tree; `backend/agentRun/processGroup.ts`). Cancel and the 30 minute limit stop the whole group: SIGTERM, then SIGKILL after 5 seconds. An ACP run is first asked to stop with `session/cancel` and gets 10 seconds to end by itself before its group is stopped, and an ACP agent silent for 15 minutes is stopped as dead. Studio shutdown (SIGINT, SIGTERM, SIGHUP or exit) kills the group at once. No child outlives the task.
- The Look stage's Ask (`editor/src/components/LookAsk.tsx`, `backend/designSpec/motionRequests.ts`): an Ask for one shot is a shot-focused `design_film` task to the connected agent (server model fallback via `designWithServerModel`), logged with a snapshot of the design it replaced (`design/motion-requests.json`, `design/history/`) for Undo. A failing build only settles a request once the agent's task has ended, because agents iterate. Tests inject `dispatch`.
- The studio keeps its stage in the URL hash, and `buildSvgSources` only rewrites the generated index when artwork changed: a design build otherwise made Vite reload the page and threw the user back to the first stage.
- The hosted Studio is built with `npm --prefix editor run build` (`tsc -b` over `editor/tsconfig.node.json` too), which checks every backend module the dev server reaches with `erasableSyntaxOnly` and ESM module rules: no constructor parameter properties, enums or namespaces, and no extensionless dynamic `import()` in backend code. It is in the lint gate; `tsc --noEmit -p editor` alone does not catch these.
- Asset `svgSource` paths are repo-relative; the Node resolvers fall back to the repo root because the editor server's cwd is `editor/`.

### Live Real-Time Agent Trace Telemetry (Phase 3)

- `backend/agentBridge/traceBus.ts` is the in-process event bus collecting trace steps from external coding agents, the bridge dispatcher, and in-process pipeline stages (AI-edit planner, neural TTS, GPU B-roll, invariant validation).
- Server endpoints in `editor/vite.config.ts`: `GET /api/agent/trace` streams live trace steps to the studio via Server-Sent Events (SSE), and `DELETE /api/agent/trace` clears trace history.
- MCP tool `aideos_report_step` in `backend/mcp/server.ts` enables connected coding agents to report reasoning, tool calls, and invariant checks into the unified trace timeline.
- The Agent sheet (`editor/src/components/shell/AgentSheet.tsx`) renders live SSE telemetry (queued, running, done, failed) while it is open, and an honest empty state when idle.

### Bi-Directional Canvas & Edit Loop (Phase 4)

- User actions across the two canvas surfaces (On-Canvas AI-edit requests in `editor/src/components/OnCanvasAiEditor.tsx`; the Review Critique Studio is gone) dispatch tasks with rich video context to the connected coding agent via `backend/agentBridge/dispatcher.ts` and emit live telemetry steps to `traceBus`.
- Instant studio hot-reload: When `videos/<slug>/film.json` is modified on disk by an agent or written via `backend/pipeline/filmStore.ts` / `writeFilm`, `traceBus.notifyFilmUpdated` broadcasts `event: film_updated` over the SSE `/api/agent/trace` stream. `editor/src/state/useFilmProject.ts` receives the event and updates the open film live without a manual refresh.
- `backend/agentBridge/canvasLoop.test.ts` covers the complete bi-directional loop, fallback handling, and instant studio update path.
