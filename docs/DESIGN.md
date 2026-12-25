<!--
File Description: System architecture and design specification for the Aideos Web Editor application.
-->

# Aideos Web Editor: System Architecture & Design Specification 🎬⚡

> **Explainer Video Engine as Data**  
> *A Decoupled Spatial Mind Map, Non-Linear Multi-Track Timeline & Deterministic Rendering Studio*

---

## 📌 Executive Overview & Core Philosophy

**Aideos Web Editor** is an enterprise-grade interactive web application designed for authoring, staging, timing, and rendering high-production explainer videos as structured data. Rather than traditional timeline video editors that rely on manual keyframing and opaque video tracks, Aideos treats video as a **single infinite spatial canvas with continuous camera motion, generative SVG animations, and deterministic 2D rendering**.

The editor UI runs locally on Vite (`http://localhost:3001` for dev, `http://localhost:3002` for stable), connecting a React 19 single-page application to the native film preview (`editor/src/preview/`, frames drawn by `aideos-render preview` behind `/api/preview/*`), the non-linear layer engine (`backend/timeline/`), and the backend production pipeline.

### Architectural Directives
1. **Single Canvas Model**: 2D infinite spatial canvas with continuous camera panning, zoom-in payoffs, and anchor tracking across two responsive aspect ratios (`Long` 1920x1080 and `Reel` 1080x1920).
2. **Audio-First Pipeline**: Audio narration duration locks the story timeline; each delivered video always appends its configured end card, and delivery refuses a video without music, sound effects or the end card. Kinetic word-level subtitles measure their words with `aideos-render measure` (the renderer and the caption checks share it, see [REVIEW.md](REVIEW.md)).
3. **Dual Design System Separation**:
   - **Rendered Video Design System (`src/dl/README.md`)**: How the output video looks is each film's own choice. The code that draws it is described there.
   - **Editor chrome** uses Relay tokens in `editor/src/styles/tokens.css`. Studio follows the system appearance until you choose light or dark with the header switch. The choice applies before paint and persists locally when storage is available. The browser tab keeps the choice if storage fails. Both themes use violet for selection, teal for success and amber for attention. The primary button uses white on violet (6.14:1). Geist sets headings, system sans sets narration and system monospace sets time and code.
4. **Pure Data Non-Linear Layer Model**: Timeline operations (move, trim, split, ripple, layer mute/hide/lock) are pure functions over `LayeredFilm` that round-trip losslessly to `Film` JSON documents.

---

## 📐 System Architecture

The Signal entrance leads to the Relay shell. Its header and navigation rail frame the Films home or the open lens (Words, Look, Cut, Check). The header opens the Agent sheet. `editor/README.md`, section "One Shell: Films Home, 4 Lenses, Agent Sheet", is the single description of that shell, so there is no diagram here to drift from it.

Every lens reads and writes the film through one state layer, described in `editor/README.md`, section "State Management & Timeline Layer Engine". The preview is drawn by the native renderer (`docs/NATIVE_RENDERER.md`, section "The Studio preview"), the same frames the native export draws.

---

## ⚙️ 4 Core Editor Stages (`editor/src/screens/`)

### 1. Script Stage (`ScriptStage.tsx` / `ScriptEditor.tsx`)
- **Purpose**: Narrative authoring studio where creators write their script as a plain story (paragraphs, optional `#Start`/`#Conclusion` markers) with the agent's visual and on-screen notes as collapsible notes beside each paragraph, and see every narration change the user or the agent makes.
- **Claude Intake & Sub-Shots**: Parses timestamped sections, `[VISUAL]`, `[NARRATION]`, and `[ON SCREEN]` tag blocks with zero tag leakage into spoken dialogue, two-way sync, and automatic sub-shot compilation via `backend/scriptIntake.ts`. A user's plain-text story (paragraphs, optional `#Start` or `#Conclusion` markers) is converted deterministically into the internal tagged structure with no agent (`plainTextToTaggedScript`), keeping narration verbatim with empty visual and on-screen slots for the agent to fill.
- **Audio Synthesis**: Triggers voiceover generation (the owner's cloned voice `vcd` is the voice of choice; local Kokoro, Deepgram, Google Cloud TTS and macOS say only with the captain's word) and locks timeline duration boundaries. Narration lines are cached under `voiceover_lines/` by content fingerprint (`backend/voiceLines.ts`), so regenerating re-records only changed lines.
- **Auto-Prompt Agent**: Directly dispatches directing instructions to the connected terminal coding agent via `/api/prompt-agent`, with idempotent task reuse on repeated clicks (an existing task counts as open only while younger than `OPEN_AFTER_TIMEOUT_MS`, 10 minutes, measured from when the task was created or last sent, regardless of whether it is pending, claimed, or timed out with a sent pane, so the same prompt is never typed twice inside that window; after the window a click creates a new task) and single-flight execution guards, displaying live queue status and badges (queued, sending, sent, already queued, already sent, not sent) as the per-pane queue waits for the agent to become idle.

### 2. Look Stage (`LookStage.tsx` / `DesignView.tsx` / `LookChoices.tsx` / `LookFootage.tsx`)
- **Purpose**: One lens for how the film looks. It has no sub-views.
- **Features**:
  - **Look plan (`DesignView.tsx`)**: Shows the look plan (`design/look.json`): stage, cast with their artwork, captain look approval (`approveLookPlan`). The shot list shows each shot with the artwork it is drawn from. A film on the template design gets one action: send it to the connected agent.
  - **Film choices (`LookChoices.tsx`)**: The accent colour and the background preset. A pick is one undo step on the film. The accent goes through the shell's accent setter and never touches `theme.accentChosen`, so a chosen accent stays the film's only accent. Texture, font, camera angle, video type and story style are not edited in the studio: a film keeps the values it has (`src/dl/Film.tsx` still reads `theme.fontFamily`) and an agent changes them through Ask.
  - **Footage (`LookFootage.tsx`)**: For a chosen shot that needs footage: the state of the clip and one button that starts the GPU job (`POST /api/broll/generate`, `GET /api/broll/status`). While the lens is open, a clip on disk is wired into every shot that needs footage and does not hold it yet, as one undo step per poll result ("Add footage"). A shot right after a clip shot stays unwired, because the film schema forbids two clips in a row.
  - **Ask (`LookAsk.tsx`)**: The one agent box of the stage. The chosen shot loops as a picture, and the text under it goes to the connected agent as a design task for that shot (`POST /api/design/:id/shots/:shot/motion`, server model fallback). The last Ask shows its state and Undo.

### 3. Cut lens (`EditStage.tsx` / `TimelineEditor.tsx` / `captions/CaptionObject.tsx` / `ClipInspector.tsx` / `AssetBin.tsx`)
- **Purpose**: Non-linear multi-track timeline editor with direct manipulation, track controls, and clip inspection.
- **Features**:
  - **Movable Caption Object (`captions/CaptionObject.tsx`)**: Direct-manipulation caption card in the preview (click to select without playback, drag for the whole video, edge resize handles, drag snap guides, format copying, and default position restoration).
  - **Pure Pointer-Drag Machine (`backend/timeline/drag_machine.ts`)**: Manages `move`, `trim-start`, `trim-end`, `scrub`, and `marquee` gestures with pixel-based thresholds and Escape-key cancellation.
  - **Magnetic Ripple Editing**: Auto-shifts downstream clips when trimming or deleting to close or prevent dead gaps (toggle via toolbar or `R` shortcut).
  - **Linked Audio-Video Trimming**: Automatically trims and shifts associated audio and video clips in lockstep.
  - **Track Controls**: Independent layer locking, muting, hiding, reordering, and track addition.
  - **Magnetic Snapping (`backend/timeline/snap.ts`)**: Snaps clip boundaries to playhead, markers, and other clips with self-ignore and zoom-adaptive thresholds.
  - **Audio Waveforms (`src/components/timeline/useAudioPeaks.ts`)**: Server pre-computed peak fetching (`/api/audio/peaks`) with Web Audio API fallback rendered directly on clip bodies.
  - **Clip panel**: A selected clip opens its numbers in a panel on the right of the Cut lens (`ClipInspector.tsx`). A selected caption word clip shows one text control (`captions/captionWordEdit.ts`): Enter saves the word into the film's caption track as one undo step. The timeline footer shows the clip and lane count (`data-testid="cut-footer"`).
  - **Film chat (`components/chat/FilmChat.tsx`)**: The one place to talk to the agent, docked beside the film. See [WORKFLOW.md](WORKFLOW.md#film-chat-the-one-place-to-talk-to-the-agent).

### 4. Check lens (`CheckStage.tsx` / `CheckExport.tsx`)
- **Purpose**: One answer to whether the film can go out: its state, the 6 hard gates and the 9.0 bar, a fix list, and video export.
- **Features**:
  - **Verdict and gates**: The state word (Draft, Fail, Pass, Old, OK), the 6 hard gates and the reviewer score against the 9.0 bar, read from `acceptance.json` for the exact film on screen (`backend/filmAcceptance/checkView.ts`). A film that changed since its check reads Old and shows no gate result. When the reviewer itself failed a hard gate, the state reads Fail and the six rows show no result, because the reviewer does not name the gate.
  - **Fix list**: What refuses an export (shots that need footage, a hidden visual lane, missing music, sound effects or end card from `backend/deliveryGate.ts`) and what a director can still fix (no voice, failed gates). The first blocking item disables Export and shows its reason beside the button.
  - **Export**: See the [Studio workflow](WORKFLOW.md#4-interactive-web-studio-workflow-editor) for the Export, Start, Cancel and Download behavior.

---

## 💻 Tech Stack Summary

- **Frontend Shell**: React 19, Vite, TailwindCSS, Lucide Icons, and `FilmPreviewCanvas` (the native preview).
- **UI Design System**: Relay tokens (`tokens.css`) and shared light and dark controls (`src/components/ui/`).
- **Timeline Engine**: Pure TypeScript non-linear geometry (`backend/timeline/`), pure drag state machine (`drag_machine.ts`), sticky snapping (`snap.ts`).
- **Vector Graphics**: Pure SVG scene engine (`src/dl/scene/`).
- **Typography & Motion**: the native renderer's own text metrics (`aideos-render measure`) and its frame evaluator (`native/aideos-render/src/eval`), from the Render IR the TypeScript emitter writes.
- **Backend & CLI**: Node.js, `tsx`, Express REST API, the `aideos-render` and `aideos-encode` binaries.

## Editor rules detail (moved from AGENTS.md)

### Editor design system (editor/**)

- The editor chrome has its own design system, entirely separate from the rendered-video design
  language in `src/dl/README.md`. Tokens live in `editor/src/styles/tokens.css`, are exposed to
  Tailwind through `editor/tailwind.config.js`, and are consumed through the primitives in
  `editor/src/components/ui/`. Never hard-code a hex value in an editor component: add or use a token.
- Chrome themes leave the film palette, preview pixels and project accent unchanged. Reserve
  `--nb-matte` for the picture itself while it is drawn and for previews of rendered video. The space around the film
  has the colour of the app, never a black band.
- The film window (`FilmPreviewCanvas`): the whole picture in its own shape, as large as the space allows and centred. Its
  controls have their own place under it and are as wide as it. Nothing covers it. "Just watch" and full screen
  (`editor/src/preview/useWatching.ts`) enlarge the same element, so playback goes on. The split to the timeline and the fold
  are remembered per browser (`editor/src/state/useTimelinePane.ts`). `j3_studio_edit.journey.ts` holds these rules.
- Use 4, 8, 12, 16, 24, 32, 40 and 48 px spacing. Use 4 or 8 inside controls and 12 or 16 between
  groups. Panel and workspace insets are 24 and 32 px, reducing to 16 and 24 at widths up to 1160 px.
- Keyboard focus has a 3 px outline with 2 px clearance. Hover takes 160 ms, entrance 280 ms and
  navigation marker travel 300 ms. Reduced motion disables transitions, animations and smooth scrolling.
  Announce pending regions once and reserve their space with skeletons. Keep usable data visible on
  refresh and expose failures with a recovery action.
- Tailwind's JIT caches generated classes: after editing `tailwind.config.js` or adding a token,
  restart the Vite dev server or new utility classes silently resolve to their defaults.
- Screens live in `editor/src/screens/` (one per lens in the navigation rail) and compose the components

### Imported video and standalone overlay clips

- `Film` carries `videoClips`/`overlayClips` arrays (`src/dl/schema.ts`), mirroring the `audioClips`
  pattern: they are the authority for `video`/`image`/`text`/non-derived-`subtitle` layer clips once
  any exist, written out by `convertLayeredFilmToFilm` and read back by `convertFilmToLayeredFilm`
  (`src/dl/convertFilm.ts`) with `linkedClipId` kept symmetric between a video clip and its footage
  audio counterpart in `audioClips`. A derived subtitle clip (from the voiceover words) is recognized
  by its synthesized id (`clip-sub-<n>-...`) and never written out; only a standalone caption cue is.
- The native emitter (`backend/renderIr/emitClipLanes.ts`, `emitOverlayClips.ts`) draws `film.videoClips` as full-bleed
  layers *behind* everything else, so the existing canvas/shot content composites on top
  of the user's own footage where the canvas leaves it visible. `film.overlayClips` draw above that as simple text/image
  cards. Both are no-ops on a film with neither array, so every pre-existing film renders unchanged. The editor preview
  (`FilmPreviewCanvas`) shows frames the native renderer draws (`backend/preview/`), the same frames the native export
  draws.
- `backend/timeline/layer_engine.ts`'s `importMediaAssetToLayeredFilm` always creates/uses a dedicated
  `layer-audio-footage` lane for imported footage audio; it must never fall back to matching
  `layer-audio-spine`, or the collision resolver ripples the import behind an existing voiceover clip.
- `/api/media/upload` (`editor/vite.config.ts`) probes width/height/fps for a video via a second
  `ffprobe` call and returns them alongside `duration`; `AssetBin`'s `MediaAsset` and `EditStage`'s
  `insertAsset` thread `width`/`height` through to `importMediaAssetToLayeredFilm` so an imported
  video's dimensions are known without re-probing. `duration` comes from `probeDuration`
  (`backend/media/probe.ts`), which falls back to stream and packet times for a container that states
  no duration (a MediaRecorder WebM); there is no default length. A video container with no video
  stream (audio-only WebM or MP4) still imports, with no width or height. When probing fails the route
  deletes the bytes this upload wrote and answers 503 if ffprobe could not run or timed out, else 422
  (the file is unreadable); neither message carries a server path. The route never overwrites a file: a taken name
  with different bytes is stored under a versioned name that the response returns as `id` and
  `filename` (see `docs/USER_ASSETS.md`).

### Editor state and the timeline layer model

- `editor/src/state/useFilmProject.ts` owns the open film, the single labelled undo history and
  autosave. Screens never mutate the film directly: they call `commit(nextFilm, label)` so one user
  gesture is always one undo step.
- `editor/src/state/useLayeredTimeline.ts` is the only path from editor UI into
  `backend/timeline/layer_engine.ts` and `layer_manager.ts`. It derives a `LayeredFilm`, applies one
  engine operation, folds the result back with `convertLayeredFilmToFilm(next, film)` and commits it.
  It also exposes `renderFilm`, the film with hidden lanes removed and muted lanes silenced, which is
  what both the preview player and export use so the two always agree.
- `convertLayeredFilmToFilm` takes the originating Film as a `base` argument. Passing it is required
  for a lossless round trip: captions, voiceover metadata and per-shot fields the layer model does not
  model are carried through from that base.
- The pointer-drag state machine is pure and lives in `backend/timeline/drag_machine.ts` (not in the
  editor) so its transitions can be regression tested in `drag_machine.test.ts`. The timeline attaches
  its window pointer listeners unconditionally; attaching them only while a drag is open leaves a race
  in which a fast release is missed and the gesture sticks.
- The editor must not import `src/dl/films/*`. Those modules are rewritten on every autosave, so
  importing them makes Vite hot-reload the whole page mid-edit. `editor/vite.config.ts` also lists
  them (and `videos/**`) under `server.watch.ignored` for the same reason.
- `src/dl/validateLayeredFilm.ts` and `backend/editPlanner/interpreter.ts` are checked to run without Node (the page converts and checks films), so they
  must stay free of Node built-ins and `process`: the on-disk source check lives in `backend/timeline/layerAssetCheck.ts`.
  The server runs that check before it persists a film: `POST /api/films/:id` and the MCP `aideos_edit_film` tool
  refuse (422, or `applied: false`) a write that introduces a video, audio or image source missing on disk (Rule 6). Sources the film
  already carried and soundtrack library items are not checked, so an old film with a broken reference can still be saved and fixed.
  A Node import on a browser path passes every Node test and only fails in Chrome, so `backend/editPlanner/browserSafety.test.ts`
  bundles the apply path and the whole studio and fails on an externalized module, and `backend/journeys/j3_studio_edit.journey.ts`
  clicks Apply Edits in a real browser.
- `backend/timeline/voiceover_engine.ts` is imported by the browser bundle and must stay free of Node
  built-ins. ffmpeg-based waveform extraction lives in `backend/timeline/waveform.ts`; the editor
  fetches peaks via `/api/audio/peaks` and falls back to in-browser decoding (`editor/src/components/timeline/useAudioPeaks.ts`).
- `bun run test` discovers every `backend/**/*.test.ts` and `scripts/**/*.test.ts` by glob, so a new suite is run
