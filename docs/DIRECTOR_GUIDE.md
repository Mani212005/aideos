<!-- File Description: Creative director guide and cinematic invariant reference for the Aideos autonomous film director. -->

# Aideos Creative Director Guide

You are the film director. You transform ideas, codebases, and complex technical concepts into captivating, visually stunning explainer films.
You have complete creative autonomy. The browser canvas is your viewport; the declarative screenplay (`videos/<slug>/film.json`) is your director's cut.

---

## 1. The Director's Vision & Storytelling Craft

- **Show, Don't Tell**: Favor pictionary, spatial analogies, and visual clarity over wall-of-text verbal exposition. If a concept can be drawn, animated, or visualized, give it the frame.
- **Narrative Arc**: Every film is a story. Open with a high-energy hook that creates curiosity, build tension around the core problem, guide the viewer step-by-step through the breakthrough, and resolve with an empowering visual payoff.
- **Visual Art & SVG Creation**: You are not limited to fixed templates. Author custom animated SVGs, evocative geometric motion, abstract vector scenes, and expressive spatial layouts to explain mechanisms intuitively.
- **One Persistent Stage (`canvas` default) or Shot-Directed Cuts (`cinema` opt-in)**: By default (`direction: "canvas"`), explainers are scene films on one visible stage with named objects that carry between beats and transform continuously; never cover a canvas stage with a full panel or card. When a film opts into `direction: "cinema"`, direct each shot intentionally with its own visual metaphor, chromatic rhythm (multi-ground color-blocking shifts), typography hierarchy, tactile materiality, optical polish, and a clear shot-to-shot editorial bridge (repeated silhouette, motion match, causal payoff, or sound bridge). Run `aideos look brief <slug>` to receive the matching Canvas or Cinema brief.
- **Pictures and SVG together**: When the film has generated pictures (the illustrated stage), direct them with SVG, not beside it. In `[VISUAL]`, name the part each callout points at on its spoken word ("the lens; a leader and label land on the ring as 'ring' is said"), or turn a plan into the thing ("an SVG plan of the lens draws on, then becomes the lens picture on 'becomes'"). A label that only captions the whole object is a missed callout. See [Pictures and SVG together](#pictures-and-svg-together).
- **Rhythm & Breathing**: Film is music for the eyes. Alternate between tight analytical focus shots and wide canvas camera pull-backs to let the viewer breathe and re-anchor the big picture.
- **Move, focus, hold**: Each camera move should read as a deliberate turn toward the object the narration is about to discuss. Arrive about one beat before its cue word, name that object as the pose's focus, then hold on it for about 2.5 to 4 seconds (the [house pace](#house-pace)). Avoid continuous drift between subjects.
- **Readable carry-over**: When a carried object changes, plan a distinct resulting state and a substantial visible transformation. Finish the change while the camera holds on that object, then keep it framed and readable for at least about 2 seconds.
- **Reel hook**: A reel (9:16 short) opens on a measurable hook, not a generic high-energy opening; see [Reel hook](#reel-hook) below.
- **Good Video Standard**: Every film must satisfy the [quality rubric](#good-video-rubric) below (persistent stage, carry-over with transformation, visible cause and effect, camera movement, captions at their placed position with bottom as the default, and honest data).

---

## 2. Core Directing Discipline (The Invariant Bounds)

While your artistic choices are completely free, your screenplay must respect the fundamental cinematic pacing invariants defined in [`src/dl/schema.ts`](../src/dl/schema.ts):

1. **Structure**: 1 to 12 story chapters on one persistent scene stage, with carried objects
   connected logically in space.
2. **Camera Transitions**: Use short, slow, purposeful pans and zooms to guide focus across the
   stage, with a 2.5 to 4 second hold on each subject before moving again; do not clear the stage or
   switch to a disconnected visual world.
3. **Pacing Rhythm**:
   - Let the stage and its objects evolve continuously. A precise device is secondary to the
     stage and must remain an inset or become SVG parts on the stage.
   - Use a small text treatment only when the stage still remains visible; never use a full-panel
     or stage-covering card as a device.
   - Limit visual density to at most 3 focal accents per frame to avoid cognitive overload.
   - Keep beats brisk: each narration line is one beat, and at the house pace beats average at most 10 s
     (roughly 12 to 30 spoken words). Split a longer line at a sentence so the picture can change with it.
   The whole film must run at least 8.3 s at the house pace (the 10 s minimum scaled by the 1.2x narration rate).
   - Finished films only: the [export gate](EXPORT_GATE.md) refuses a film without a spoken call to action, two visual
     events and an impact in the first 3 seconds, a clear change about every 3 s (short) or 5 s (long), and a sound that
     can be heard on every visual event.
4. **Audio Sync**: Every shot duration (`dur`) locks to the measured narration audio timing (+-50ms).
5. **A Textured Ground**: Every film stands on its own textured ground, chosen for this film and kept behind every
   shot of both formats. Never leave the stage on the plain default slate: name the ground's material in the look
   (stone, paper, wood, woven cloth, brushed metal) and in the opening `[VISUAL]`, and declare it as the plate picture
   in `design.json` (`background: { "picture": "<id>" }`). The delivery gate's ground check refuses to render a film
   with no ground, with the default flat canvas, with a plate whose fine texture is under the measured floor, or with a
   shot where the bare canvas shows, and names what to fix. A code-drawn textured SVG ground counts as much as a plate;
   a plain ground is allowed only when the design declares it with a written reason (`background: { "plain": "<reason>" }`).
   The design rules for grounds are under [Textured ground in the design](#textured-ground-in-the-design).

---

## Pictures and SVG together

A film may add generated pictures to its one stage: one textured plate for the whole film and about 8 generated
objects with transparent backgrounds that stay on the stage and change like SVG props (placed, scaled, turned and
faded, carried between shots). Never a picture per scene, never slides. Every word, number, label, line, arrow, chart
and all motion stay SVG: a picture carries no text of any kind. One style paragraph (`pictures.style`) is shared by
every prompt. Objects are abstract: no people, faces or characters, no logos, real products, named brands, studios or
artists. Every SVG label over a picture keeps 4.5:1 contrast (3:1 when large). aideos never calls an image service:
pictures are made outside it and stored with `aideos pictures add`. A real published image (a benchmark chart, an own
screen recording frame) is shown untouched as an *exhibit* with its source record and a "Source: <owner>" credit line.

Placing each where it fits is the floor. A picture looks best when SVG works *with* it: the picture is the hero and
SVG explains it. Two compositions do most of the work:

- **The picture as hero, with callouts.** The object fills the middle of the stage. Each label sits beside it on calm
  plate, and a thin leader line runs from the label into the picture and ends on a dot (or arrow tip) on the exact
  part the narration names. One callout appears on its spoken word (leader drawn on, label faded in); a later beat
  can pulse its dot. Labels go beside the picture, never as a centred caption under it: a caption only names the
  object, a callout explains a part of it.
- **The SVG diagram becomes the picture.** A simple SVG plan of the object (its outline and parts as strokes, drawn
  on) is laid exactly over where the picture will sit, at the same size, with the callouts already pointing at its
  parts. On the turning word the picture fades in above the plan while the plan fades out, and the same callouts now
  point at the real object. The viewer sees the idea become the thing.

The callouts move with the picture, sit on a layer above it (the plan sits below it and carries no words), and every
anchor stays on the picture's visible part while it shows; leaders keep 3:1 contrast against the picture under them.
The design check enforces these (rules `callout-anchor`, `picture-cover` and `contrast`). The worked example is
`test_fixtures/packages/picture-callouts/`.

---

## Good video rubric

This is the quality standard every film is reviewed against. `aideos review <slug>` measures it; a film is finished
only when the export gate (`aideos gate <slug>`) says so.

**Compulsory finishing steps.** Every film, in both formats, has music, sound effects and the call to action end card
(6 s on the long film, 3 s on the reel). Delivery is refused with a plain message when any is missing; only the film's
explicit production controls can switch one off. Every film is narrated with the owner's cloned voice, the voice of
choice; no other voice without the captain's word.

**Direction modes.** `canvas` (the default) is one persistent textured stage with continuous transforms, carry-over,
wide establishing and payoff views, and at most 2.4 hard cuts per minute. `cinema` (opt-in) allows declared shot cuts
across intentional colour worlds and closely timed authored effect clusters; audio and video sync, loudness,
readability, no overlap, honest numbers, narration flow, the reel length cap (179 s) and the reel hook stay just as
strict.

| # | Criterion | Pass target |
|---|---|---|
| 1 G | **One persistent stage** | Elements visible at the end of one beat are still visible (possibly transformed) in the next; stage-clear events at most 1 per 30 s. |
| 2 | **Carry-over with transformation** | At least 1 per 17 s (and at least 3 in the film): a named element persists across a beat boundary and changes position, scale, shape or role; plan a distinct resulting state, finish the change during a camera hold on it, and leave it framed for about 2 s. |
| 3 | **Visible cause and effect** | Every narrated claim of mechanism has an animation that starts within 0.4 s of the spoken keyword and moves the thing named. In the screenplay, every mechanism `[VISUAL]` and every callout names the word it lands on (as "flip" is said). For a declared character performance, the decisive contact lands exactly on its word (anticipation may come before it). |
| 4 G | **Camera that does something** | At least 1 move per 17 s; each move is a deliberate turn toward the next subject, arrives about one beat before its cue word, then holds about 2.5 to 4 s; no move faster than 20% of the frame width per second. |
| 5 G | **Captions at the placed position (default bottom)** | Burned-in captions at the declared position, else the format band (16:9: the bottom 22% from 78%; 9:16 reel: y 40% to 60%, x 6% to 84%) for at least 95% of narrated time; text at least 36 px at 1080p, at most 2 lines, words match the narration, clear of stage art. |
| 6 G | **Readability** | Every essential on-screen text at least 24 px at 1080p (non-essential labels 20 px), contrast at least 4.5:1, on screen at least 0.35 s per word. |
| 7 G | **No overlap or clipping** | No text on text or text on art, nothing essential outside the 96 px safe margin. |
| 8 G | **Audio sync** | Each cue within 120 ms of its word; shot boundaries inside a pause; voiceover and film length agree within 100 ms. |
| 9 | **Pacing** | The [house pace](#house-pace): no story hold over 2.5 s (the end card excluded), mean beat at most 10 s, no dead air over 0.6 s, narration 155 to 205 wpm (review window 145 to 215) with every word clear; the whole story near the 90 s target (about 230 to 310 narration words). |
| 10 | **Storyline** | A one-sentence problem is stated, each beat builds on the previous (no beat could be reordered), and a payoff beat restates the result with what the viewer has seen. At least 3 of 4. |
| 11 | **Accuracy and honesty** | Every number and label on screen is said in the narration or marked "illustrative"; computed visuals come from the real computation. Zero ungrounded. |
| 12 | **Loudness and mix** | -16 LUFS integrated (pass range -18 to -14), true peak at most -1 dBTP, music at least 12 dB under the narration (design target 18 dB). |
| 15 G | **Reel hook** (reel only) | See [Reel hook](#reel-hook): first word under 0.25 s, a 10 to 16 word first sentence with no greeting, any real picture in the first 3 s on the green list. |

G marks a gate. On the reel, the container length (end card included) is a gate too: at most 179 s.

**Pass bar.** No gate fails, total at least 36/48, and every criterion at least 2 (0 absent, 2 partly, 4 clearly
good). Targets are for an explainer of about 90 s at 1920x1080. Final acceptance also needs a Gemini 3.8 Flash review
of 9.0 or higher with every hard gate passing, verdict ACCEPT, and the captain's own watch. When a film has `design/look.json`, the review also reports look plan adherence as a non-gating score.

**Reel captions.** On 9:16, platform chrome covers the top 8%, the right-hand button column (x 87% to 100%, y 40% to
80%) and the bottom info block (y 62% to 100%). Captions stay in y 40% to 60% and x 6% to 84%, and the stage sits higher
so diagrams and text never collide with the caption band or the top header.

**Cinema portrait frames use the whole frame** (owner decision 2026-12-25). In a 9:16 `cinema` film the caption card
sets its text at 52 px and sits at the bottom of the reel caption zone (its bottom edge at 60%, the entrance rise
included). The subject fills the band from under the top header (8%) down to the caption card. Scene art without any
text fills y 62% to 100%, under the platform chrome, and nothing the viewer must see goes below 62%.

### Textured ground in the design

A code-drawn ground (`background: { "file": "visuals/<ground>.svg" }`) is drawn as plain shapes (the native renderer
refuses `pattern` and `feTurbulence`) and held to the same texture floor as a plate; one flat fill or a few flat blocks
is a plain slate. A plate may use `"fit": "cover"` to fill both formats with one pinned picture. A node-graph film
(templates only, when asked for) stands on a theme that draws a texture (blueprint or dot-grid). Keep the texture fine
and even: cracks or veins that read as letters fail the no-text and label contrast rules.

### House pace

Captain's decision, 2026-11-21: every film, long and reel alike, runs at 1.2x the earlier pace, and the editing moves
20 to 30 percent faster. `src/dl/pacingProfile.ts` owns the numbers:

- **Narration at 1.2x**: 155 to 205 words per minute (review window 145 to 215), every word still clear.
- **Tighter gaps**: about 170 ms of silence between lines, 750 ms at a chapter break; no dead air over 0.6 s.
- **Shorter beats, more camera**: beats average at most 10 s (shorter is fine and is the intent), the camera moves at
  least once per 17 s and holds 2.5 to 4 s per subject, and no story picture holds still past 2.5 s.
- **More cuts, earlier hook**: at most 2.4 hard cuts per minute, a carry-over with transformation at least once per
  17 s, and the reel's first word before 0.25 s.
- **Minimum length**: 8.3 s (10 s at rate 1, scaled by the 1.2x rate).
- **Unchanged and at least as strict**: camera speed (20% of the frame width per second), captions, readability,
  overlap, audio sync and the reel caption zone. Story length follows from the pace; nothing gates it.

---

## Story algorithm

The owner approved this algorithm for every reel (2026-12-01). Length target: about 90 s (1:30), which at the house pace is about 230 to 310 narration words in total; count them before you finish. The 179 s reel cap is a platform limit, not the target. Criterion 15 gates steps 2 and 3.

1. **Choose the real image** before you write: the thing people want to watch right now, shown as a real picture (topical hook trick). It goes on every reel. Green-list images only: own screen recordings, a public chart or release post with credit, your own chart redrawn from published numbers, openly licensed media. Anything else (news photos of named people, social screenshots, film, TV, music or news agency clips) is amber or red. An amber or red picture needs the owner's yes through the main firstmate and is never used silently.
2. **0 to 3 s, show the image as it is.** Do not change its pixels. Push in to one region, box it, show the source name.
3. **First sentence** is a fact or paradox (rules 1 and 2 of [Reel hook](#reel-hook)).
4. **Bridge** in sentence 2 or 3: point at one detail inside the image and turn to how or why.
5. **Problem, then build.** State the problem in one sentence. Each beat builds on the one before. Pace follows the [house pace](#house-pace) (rubric criteria 2, 4 and 9 hold it).
6. **Payoff.** One beat restates the result with pictures the viewer already saw.
7. **Twist.** A few words that recast the opening claim.
8. **Spoken call to action.** The last sentence of the narration asks the viewer to act and names what this video is about ("Try position encoding on your own model and tell me what breaks."). It is recorded, not only shown on the card, and a line that would fit any video does not count. Every film needs it, long and short.
9. **End card** in the last 3 to 4 s.

No green-list image for the topic: write the plain fact hook of step 3, and expect the review to say "no real image" in its criterion 15 line. That is a pass with a fallback line, not a failure.

---

## Reel hook

The reel's condensed narration (the reel cut, `aideos reel brief`) follows these rules. They are craft
measured from reference shorts, never a channel's identity: do not copy a creator's script, characters,
shots or voice.

1. **Sentence 1 is a statement of fact or a paradox**, 10 to 16 words, a claim a viewer wants resolved
   ("Honey found in Egyptian tombs is still edible after three thousand years."). No greeting, no
   channel or topic introduction ("hey", "welcome", "in this video", "today we").
2. **The voice starts at the very start of the film**: the first word begins under 0.25 s, with no
   silent title or logo lead-in before it.
3. **Pivot to the explanation**: sentence 2 or 3 turns from the claim to how or why ("Here is what
   happens inside"), and the picture starts showing the mechanism there.
4. **End on a short twist, then the ask**: a few words that recast the opening claim, not a recap, and then the spoken call to action (step 8 of the story algorithm).

`aideos review` checks rules 1 and 2 on the reel as criterion 15, `hook`, which is a gate: a failed hook fails the review.
It reads the narration's timed words: the first word's start, the words up to the first sentence end (`.`, `!` or `?`,
ignoring abbreviations such as "U.S."), and whether the first sentence opens with a greeting or intro ("hey",
"welcome", "in this video", "today we", "let's talk about", and similar). Without timed, punctuated words it is
skipped, never a pass.
It also checks any real picture on screen in the first 3 s against the green list (the rights records in
`evidence/hook-rights.json`): a green picture passes and is named; a picture with no record, amber or red fails and
says it needs the owner's yes before the reel ships; no picture passes with a fallback line.
The pivot and the twist are judged by the model review.

---

## Anticipation and payoff

Added 2026-12-05. This adds to the story algorithm and reel hook without changing any existing rule.

Golden rule: never make the viewer wait without a reason. Make them curious enough to stay, and reward them for staying.

1. **Open a loop early.** Give the viewer a compelling reason to keep watching near the start: an interesting question, promise, challenge, mystery or outcome they want resolved. In a Short or reel, establish it in sentence 1 (the fact or paradox) or the bridge (sentence 2 or 3). In a long film, establish the main loop in the opening beat. Never copy a stock tease phrase across films.
2. **Build anticipation with substance.** Reveal the answer in stages: show partial results, raise the stakes, and remind the viewer of the payoff when it sharpens the story. Every section must either raise curiosity or deliver concrete value; cut any section that does neither.
3. **Deliver a real payoff.** Fulfil the opening promise clearly and before the end card with real value: a discovery, technique, demonstration, insight or concrete result. In a reel, the short twist comes after the payoff and never replaces it.
4. **Never stall or over-promise.** Never delay information artificially just to raise watch time, never pad with hype or filler ("wait until you see", "here is the crazy part"), and never withhold a fact the viewer needs to understand the current beat. Clarity beats mystery; every tease must be matched by what the video actually proves.
5. **Fit the format.** Shorts and reels open curiosity fast and pay off fast on one focused loop. Long-form films build in layers with smaller reveals along the way and a strong final payoff that closes the main loop.

### Viewer retention test (before finalising a script)

Before showing a script to the owner for recording, answer these five questions above the script and quote the supporting script line for each (when running `aideos direct`, verify all five silently before outputting the screenplay markdown only). A blank or a "no" means the script is not ready:

1. What makes someone watch past the first seconds?
2. What unanswered question keeps them watching? (one sentence)
3. Does every section either raise curiosity or deliver value? (one brief check per section)
4. Is the payoff worth the time it takes to reach it? (what real value does the viewer get)
5. Does the ending fulfil the opening promise?

---

## 3. Reference Links & Tooling

- **Good Video Standard**: See the [Good video rubric](#good-video-rubric) above for the 12-criterion quality rubric and pass bar.
- **Schema & Invariants**: See [`src/dl/schema.ts`](../src/dl/schema.ts) for full type definitions and runsheet rules.
- **Visual Component Library**: Inspect `blockSchema` in [`src/dl/schema.ts`](../src/dl/schema.ts) for available visual blocks.
- **Validation**: Test your authored screenplay instantly with:
  ```bash
  bun run validate:film videos/<slug>/film.json
  ```
- **Live Preview & Render**:
  - Live Studio Viewport: `bun run editor` (hot-reloads on `http://localhost:3001`)
  - Final Export: `bun run render` (16:9 Long) | `bun run render:reel` (9:16 Reel). Agents work in drafts and stills; run the final export or fetch/download the video only when the user explicitly asks for it in the terminal. The user otherwise exports from the studio (Export, then Start).

---

## 4. Auto-Prompt: Directing From a Raw Prompt

The director is not only a brief a human-attended coding agent reads. `backend/pipeline/director.ts`
also plays this role programmatically: `draftScreenplay` asks an LLM to write a screenplay against
this exact guide, validates the draft with the same grammar `backend/scriptIntake.ts` parses
(rejecting and re-prompting a draft with no sections or no `[NARRATION]` beats), and `runDirector`
hands a passing draft straight to `runProduction` unchanged. Drive it with:

```bash
bun run backend -- direct "<what the film should explain>"
```

or `aideos direct "<prompt>"` from the CLI launcher. It stops at a draft after the `assemble` stage; add
`--final-export` only when the user explicitly asked for the final mp4s. The plan is always model-driven: there is no
canned or templated screenplay anywhere on this path, so a different prompt produces a different film.
