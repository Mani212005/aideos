<!-- File Description: Architectural overview, design system guide, and stage reference for the Aideos Web Editor client. -->

# Aideos Web Editor

The Aideos Web Editor is an interactive web studio for authoring, arranging, timing, and previewing motion-graphic explainer films as pure data documents. It connects a React 19 single-page application directly to the native-renderer preview (`backend/preview/`, see `docs/NATIVE_RENDERER.md`, section "The Studio preview"), the non-linear timeline layer engine, and the backend production pipeline.

---

## 🎨 Design System (Relay)

The editor chrome uses a dedicated design system, entirely decoupled from the rendered video design language in `src/dl/README.md`. Its rules (light and dark themes, the matte, spacing, focus, motion and loading states) live in [docs/DESIGN.md](../docs/DESIGN.md), and its values live in `src/styles/tokens.css`. The prefix `nb` is a historical name and has no style meaning.

- **Film accent**: The film's own accent (`theme.accentChosen`) is bound inline by the components that draw it, such as the AI edit Plan button. It is not an editor token.
- **Shared Primitives (`src/components/ui/`)**: All components consume handcrafted UI primitives (`Button`, `Panel`, `Field`, `Feedback`, `Badge`, `Tabs`, `Toolbar`, `Skeleton`, `ThemeToggle`) styled via CSS variables in `src/styles/tokens.css`, configured in `tailwind.config.js`, with focus, interaction, entrance and skeleton motion in `src/components/ui/motion.css`.

---

## 🧭 One Shell: Films Home, 4 Lenses, Agent Sheet

The root URL opens Signal (`screens/Signal.tsx`). **Explore more** opens Films and starts project loading. Links to Films and individual stages bypass Signal. The wave pauses in a hidden tab and stays still with reduced motion.

The Relay header holds the link back to Signal, the title of the film, Undo, Redo, Agent, Save and Export. Returning to Signal keeps the project and undo history open. The navigation rail (`components/shell/LensBar.tsx`, aria-label "Production stages") holds Films and the four lenses, with the theme switch below. It becomes a row in narrow windows. The surface is the Films home (`components/shell/FilmsHome.tsx`: every film by its title with a small picture (`/api/preview/picture`) and its state chip, and the Start box, `StartBox.tsx`: one story field and a Start button that names the film from the first words) or one of 4 lenses in `src/screens/`: Words, Look, Cut and Check. A film with a voice opens in Cut, one without in Words. The address names the open film, so `/?film=<id>#cut` opens it anywhere. The ids in the URL hash are `films`, `script`, `look`, `cut` and `review`. Scenes are named by number and first words (`utils/sceneName.ts`), never by their stored id. The old `#edit`, `#motion` and `#captions` links open Cut, Look and Cut. The Agent sheet (`components/shell/AgentSheet.tsx`) links an agent, shows its live work and the last task. There is no right inspector, shot inspector, transition editor or New project dialog:

1. **Script (`ScriptStage.tsx` / `ScriptEditor.tsx`)**: Story-first paragraph authoring with collapsible visual and on-screen notes, visible narration change list, a mark on each line the film does not say yet, plain written words with the way the voice says them below, zero-leakage spoken dialogue extraction, per-line TTS voiceover generation (Kokoro, Deepgram, Google Cloud TTS, macOS say), and Auto-Prompt agent dispatching with live queue delivery tracking. A repeated Auto-Prompt click reuses the open task; an existing task counts as open only while younger than `OPEN_AFTER_TIMEOUT_MS` (10 minutes, `backend/agentBridge/paneDelivery.ts`, measured from when the task was created or last sent) regardless of whether it is pending, claimed, or timed out with a sent pane, after which a click creates a new task.
2. **Look (`LookStage.tsx` / `DesignView.tsx` / `LookAsk.tsx` / `LookChoices.tsx` / `LookFootage.tsx`)**: One lens, no sub-views: the look plan (`DesignView.tsx`: stage, cast, captain approval via `approveLookPlan`, the shots with their artwork), the film's accent and background (`LookChoices.tsx`) and the footage action for a shot that needs footage (`LookFootage.tsx`). Ask (`LookAsk.tsx`) is the one agent box: it shows the chosen shot as a looping picture and sends the text to the connected agent as a design task for that shot, with the state of the last Ask and Undo.
3. **Cut (`EditStage.tsx` / `TimelineEditor.tsx` / `captions/CaptionObject.tsx`)**: Multi-track non-linear timeline editor with audio waveform visualizations, track controls (lock, mute, hide), captions as a direct-manipulation object in the preview (click to select, drag for the whole video), magnetic ripple editing (R), linked audio-video clip trimming, clip panel on the right (select a clip for its numbers; a caption word clip edits its text), and a footer with the clip and lane count. Audio imported from the asset bin goes to the Music lane, creating it when needed, so it does not ripple narration on the Voiceover lane. Music lane audio plays at a reduced level in the preview and is dynamically ducked under narration in rendered output.
4. **Check (`CheckStage.tsx` / `CheckExport.tsx`)**: one lens that answers whether the film can go out. It shows the state of the film (Draft, Fail, Pass, Old, OK), the 6 hard gates and the reviewer score against the 9.0 bar from `acceptance.json` (`backend/filmAcceptance/checkView.ts`), a fix list, and Export (Export, Start, Cancel, Download) with the real renderer progress.

---

## ⚙️ State Management & Timeline Layer Engine

- **Project State (`src/state/useFilmProject.ts`)**: Manages the open `Film` document, automated background saving to `videos/<slug>/film.json`, and an atomic single-transaction labelled undo/redo history.
- **Layered Timeline Bridge (`src/state/useLayeredTimeline.ts`)**: Converts `Film` into a `LayeredFilm`, applies pure engine mutations (including magnetic ripple trims and ripple deletes) via `backend/timeline/layer_engine.ts`, and folds changes back losslessly using `convertLayeredFilmToFilm(layered, baseFilm)`.
- **Pure Pointer-Drag Machine (`backend/timeline/drag_machine.ts`)**: Pure state machine managing timeline gestures (`move`, `trim-start`, `trim-end`, `scrub`, `marquee`) with pixel-based drag thresholds, Escape-key cancel recovery, and zero sticky-drag states.
- **Audio Peak Extraction (`src/components/timeline/useAudioPeaks.ts`)**: Fetches pre-computed waveform envelope peaks from `/api/audio/peaks` with fallback to in-browser Web Audio API decoding without pulling Node child processes into the browser bundle.
- **Agent sheet (`src/components/shell/AgentSheet.tsx`)**: Picks the coding agent the studio runs for its design tasks (nothing to pair or keep alive; see [Studio-run agent](../docs/WORKFLOW.md#studio-run-agent)), shows the running task with Cancel and the last result, and subscribes to Server-Sent Events (`/api/agent/trace`) while open to show the work of the agent and the pipeline (queued, running, done, failed).
- **Film chat (`src/components/chat/`, `src/state/useFilmChat.ts`, `backend/studioChat/`)**: The one place to talk to the agent, docked beside the film in every lens. Each message that changes the film is one undo step. See [Film chat](../docs/WORKFLOW.md#film-chat-the-one-place-to-talk-to-the-agent).
- **Terminal Agent Prompt Queue (`src/state/paneDelivery.ts`, `backend/agentBridge/paneDelivery.ts`)**: Tracks live Auto-Prompt terminal delivery status via `/api/prompt-agent/queue`, polling state transitions (queued, sending, sent, failed, duplicate) as the backend waits for the terminal agent to become idle before typing.
- **Auto-Prompt State & Single-Flight Guard (`src/state/autoPromptState.ts`)**: Pure state rules for the Auto-Prompt button, dropping concurrent duplicate clicks while a request is in flight (`createSingleFlight`) and resolving delivery badge labels and tones (`autoPromptBadge`).

---

## 🚀 Development Commands

```bash
# Start Vite dev server for the editor
bun run dev

# Run oxlint across editor sources
bun run lint

# Build production bundle with TypeScript typecheck
bun run build
```
