<!-- File Description: How a film is made with aideos: the steps of a run, approval, the voice, the per-film settings, the reel, review, export and the MCP tools. -->

# Making films

A film is a folder of plain files, `videos/<slug>/`. Aideos turns a script into narration, the narration into exact timing, and a design into a picture for every frame. You can stop, change a file and run again: finished steps are reused.

## Before the first film

```bash
./scripts/install_aideos.sh
cargo build --locked --release --manifest-path native/Cargo.toml -p aideos-render -p aideos-encode
aideos audio fetch
```

The first command puts the `aideos` command in `~/.local/bin`. The second builds the renderer, which draws the preview and the export. The third downloads the music and sound effects a film needs. All three are done once.

## The steps

```bash
aideos vision my-film                                   # say what the film should be
aideos approval propose my-film --channel my-channel   # choose channel, style and music
aideos approval approve my-film                        # you confirm, here or with Approve in the Studio
aideos film --script-file script.md --title "My film" --slug my-film
aideos film --script-file script.md --title "My film" --slug my-film --final-export
```

`aideos direct "<topic>"` does the same from a topic: a language model writes the script first, using the [film guide](DIRECTOR_GUIDE.md).

| Step | What it does | What it writes |
| --- | --- | --- |
| intake | checks your answers and the approval, and reads the script | `script.md` |
| narrate | speaks the script and times every word | `voiceover.wav`, `voiceover_words.json`, `captions.vtt` |
| look | plans how the film looks | `design/look.json` |
| design | builds the scenes and checks them | `design/design.json`, `film.json` |
| reel | makes the vertical cut | `reel/film.json` |
| assemble | finalizes long and reel films | `film.json` |
| render | draws and masters each format | the finished videos |
| verify | probes the result and writes contact sheets | `review/` |

Without `--final-export` a run stops after `assemble` with a draft. Look at it in the Studio first.

**Exit code 3 means it is your turn, not that something broke.** The look, the design and the reel cut are written by you or by the agent that runs the command. The run prints which file to write, which brief explains it and which command checks it. Write it and run the same command again.

`--force <step>` runs one step and everything after it again. `--no-resume` starts over. A changed line of narration is recorded again on its own; the other lines are kept.

## What the film should be

A new film does not start before its owner was asked what it should be. All questions fit in one message: the channel, the voice, the feeling, the audience, the style, the music, the length and shape, and anything else. The Studio asks them under the story, `aideos vision <film>` asks them in a terminal or saves them from flags, and an agent uses `aideos_save_vision`. "You decide" is a fine answer, except for the channel and the voice.

A run without answers stops with `needs_vision` and the questions. It cannot use another voice than the one the owner chose. Every brief an agent reads opens with the answers. A film started before this step existed runs without them.

## The script

Plain paragraphs are fine. `#Start` and `#Conclusion` may mark the parts. The full form names a time, a picture and the words of each scene:

```markdown
## 0:00 - 0:12 - The problem
[VISUAL]
Two servers send the same message at once.
[NARRATION]
What happens when two servers speak at the same time?
[ON SCREEN]
Who goes first?
```

Only the narration is spoken.

## Approval

A film is not authored before a person approved its channel, its proposed approach (drawn or 3D stage, with a plain-word reason) and its music. There is no fixed menu of styles or locked palette: inside a film, any painted pictures, SVG drawings and 3D scenes may mix freely. An agent may propose; only `aideos approval approve` in an interactive terminal or the Approve button in Studio confirms. Make a channel with `aideos channel init` ([Channels](CHANNELS.md)).

## Voice of choice

The owner names the voice of each new film ([what the film should be](#what-the-film-should-be)), and the design check holds the film to it. A film from before that question is held to your cloned voice. The cloned voice speaks through a voice service (`vcd`) on `127.0.0.1:8740`. If it runs on another machine, open a tunnel: `ssh -N -L 8740:127.0.0.1:8740 <that machine>`. When the service cannot be reached the run stops with a plain reason. It never changes to another voice by itself.

Without a cloned voice, choose the offline Kokoro voice, which needs no key, and say that you mean it:

```bash
export AIDEOS_ALLOW_OTHER_VOICE=1
aideos film --script-file script.md --title "My film" --slug my-film --tts kokoro
```

macOS `say` works the same way. `tone` is a silent placeholder for tests.

After narration the final sound is checked. No sentence may hold a gap over 0.35 s. Then the computer listens to it: every line of the script must be said once and in full, and names must be said correctly. A line fails only when a second listen agrees. A clean-up of the voice runs before them. Both outside tools are yours to install or to switch off; a run stops and says so when one is missing:

- Clean-up: `AIDEOS_NARRATION_CLEANUP_CMD` holds a local command with `{in}` and `{out}`, or `AIDEOS_NARRATION_CLEANUP=off`.
- Listening: `AIDEOS_STT_PYTHON` is a Python with Whisper, or `AIDEOS_PRONUNCIATION_CHECK=off`.

## Settings of one film

Music, sound effects and a chosen ground are part of every film. Export refuses a film that lacks one. A new film has no closing request, no end card, no faster speech and no forced pace, unless its [channel rules](CHANNELS.md#rules-every-film-follows) or its own settings ask for them. A film started before keeps the end card and the rules of its time. To change a setting, pass a settings file with `--production production.json`:

```json
{ "captions": "off", "cta": "off", "background": { "plain": "The film is about empty space." }, "formats": ["long"] }
```

| Setting | Values |
| --- | --- |
| `direction` | `canvas` (one drawn world, the default) or `cinema` (separate shots) |
| `formats` | `["long"]`, `["reel"]` or both |
| `voice`, `captions`, `music`, `sfx`, `cta`, `chapterRail` | `on` or `off` |
| `tempo` | `quick`: a strong first 3 seconds and a change with a sound every few seconds. `free`: the film sets its own pace |
| `narrationRate` | how fast the voice plays; 1 is as spoken. `--speed` sets it too |
| `cadence` | Cinema only: `smooth-60`, `cinema-30`, `on-2s` or `on-3s` (frame rate and how many frames each picture is held) |
| `pauses` | Cinema only: `as-spoken`, `tight` or `long` (the silences between spoken clauses; speech is never stretched) |
| `timeSource` | `{ "kind": "narration" }`, or `{ "kind": "shots", "seconds": [4, 6, 5] }` for a film without a voice |
| `background` | `"plain"` (you want it plain), `"textured"`, `"multi-ground"` or `{ "plain": "<reason>" }` |
| `cutOnBeat` | `on` moves cuts to the beat of the music ([how](AUDIO_LIBRARY.md#cutting-on-the-beat)) |

A channel rule wins over a setting here, and the run says so. `narrator` is the owner's answer about the voice and cannot be set here. A Cinema film always plays music and sound effects.

A new film may stand on any ground somebody chose, also a flat one. An agent that picks a ground without texture writes one line why; without it the design check gives advice and the film goes on. When the owner asks for a plain ground, nobody writes a reason: save it for one film with `aideos vision <film> --ground plain`, or for a channel with a rule that sets `background=plain`. Export refuses a ground nobody chose and one that paints nothing. A film started before 2026-12-25, and one set to `"textured"`, needs texture you can see.

The end card's words are in `aideos.config.json`. Its handle is [the channel's](CHANNELS.md#the-handle-on-the-end-card).

## Cinema films

With `--direction cinema` the run stops after narration and points to `cinema/BRIEF.md`. Write `cinema/manifest.json`; put your own scene code beside it as `scene.ts` if you need it. That code runs on your machine without a sandbox, so only render packages you trust. `aideos cinema shot <manifest> <shot>` draws one shot again.

## The reel

A film whose full length is at most 179 s is also delivered upright as it is. A longer film needs a shorter narration:

```bash
aideos reel brief my-film    # writes reel/REEL_BRIEF.md
aideos reel check my-film    # checks the reel/cut.json you wrote
aideos reel build my-film
```

`cut.json` lists every shot in order, with shorter words or a reason to drop it.

## Check, export and publish

```bash
aideos design check my-film --stills   # problems in the design, and still pictures to look at
aideos gate my-film                    # is it finished, and if not, why?
aideos review my-film                  # measures the rendered video, with evidence frames
aideos all-check my-film               # renders, reviews and has your agent fix it, in rounds
```

`aideos review` needs FFmpeg and Tesseract. Exit code 0 means every hard check passed, 1 that one failed, 2 that it could not run. A check it could not measure is reported as not checked, never as passed. Every limit is in `backend/review/thresholds.ts`.

Finished videos go to `~/Movies/AIDeos/<Title>/` (`AIDEOS_DELIVERY_DIR` moves it) and are never overwritten: a changed video goes to `Versions/`. `--out <dir>` writes somewhere else.

To learn from a video you like, measure it. `aideos study reference.mp4` and `aideos compare ours.mp4 reference.mp4` read local files and state a number only when two different methods agree. They measure craft, never a person's identity or voice.

## Working with an agent

Point an agent at `aideos mcp` (stdio). The Studio can also run Claude Code, Codex, Antigravity or OpenCode for you: tick it on the Connect screen. The main tools:

| Tool | Use |
| --- | --- |
| `aideos_produce_film`, `aideos_run_status` | start a run and follow it; `finalExport` only when the user asks for the final video |
| `aideos_save_vision` | save what the owner wants, before anything is planned |
| `aideos_propose_film_approval` | propose channel, style and music |
| `aideos_look_brief`, `aideos_look_check` | the look plan |
| `aideos_design_brief`, `aideos_design_build`, `aideos_design_check` | the design |
| `aideos_read_file`, `aideos_write_file` | the look, the design and the artwork of a film |
| `aideos_edit_film` | change a film in plain words |
| `aideos_add_clip`, `aideos_add_picture`, `aideos_pin_take` | hand over media the agent made ([your own material](USER_ASSETS.md)) |

The Studio, the command line and agents may write the same film at once. A write based on an old version is refused with `stale_revision` instead of erasing the newer one.

## Your edits stay

`aideos design build` and a new run make the film again from its script and design. What was changed in the film since then goes back in, and the answer names what was kept. If the script or the design now changes the same thing, nothing is written, and the message shows both versions. New artwork does not fit a film that was cut in the Studio: undo the cut, build again, and then make the cut once more.

A film from before this was recorded has no such memory. Its first rebuild keeps the title, the lines and the timing. A changed picture or heading looks like the old design there, so the new design replaces it: the message names everything it replaced, and the film as it was is kept in `design/before-rebuild.json`.

The Short follows the same rules. It takes over the title, the headings and what a scene shows when you change them in the long film, and a change made only in `reel/film.json` stays when the Short is built again. Its cut, its spoken lines and its timing are its own (`reel/cut.json`).

### Camera roll and stage effects

For a canvas film, in design.json, add `rotation` in clockwise degrees to a camera pose. Omit it for zero roll. Add an optional `effects` object alongside `camera`. Studio and export draw the same tracks.

```json
{
  "effects": {
    "shutter": { "samples": 8, "angle": 180 },
    "transition": { "kind": "fade", "direction": "in", "startFrame": 0, "durationFrames": 15, "color": "#122035" },
    "particles": [{
      "seed": 328, "count": 180, "startFrame": 0, "lifetimeFrames": 25,
      "x": 960, "y": 960, "velocityX": 0, "velocityY": 0,
      "spread": 42, "gravity": 0, "radius": 5, "color": "#FFCC69"
    }],
    "titles": [{
      "text": "GO", "fromFrame": 0, "toFrame": 60,
      "x": 0.5, "y": 0.5, "size": 0.17, "color": "#FFFAEF",
      "glyphTracks": [{
        "glyph": 1, "property": "y",
        "keyframes": [{ "frame": 0, "value": 60, "ease": "expoOut" }, { "frame": 15, "value": 0 }]
      }]
    }]
  }
}
```

All frame numbers start at zero. A title disappears at `toFrame`. Its centre uses fractions of the frame and its size a fraction of the shorter side. Count shaped glyphs from zero in paint order. Animate x and y in pixels, rotation in degrees, scale or opacity. Give every keyframe except the last an ease.

Particles move in scene units per frame. Gravity changes vertical speed each frame. A 2D shutter takes 2 to 16 samples over an angle up to 360 degrees. Captions, rail and end card stay sharp. One fade or wipe per film covers (out) or reveals (in) the stage beneath overlays.

![Clockwise camera roll with moving letters and particles, sharp and blurred above, fade and wipe below](evidence/film-effects.jpg)

### Move the whole picture across a cut

On a 2D canvas, add `cuts` alongside `camera` in design.json. Make the artwork, footage or titles switch at `at`, the first frame of the incoming shot. A shot name or a phrase cue works here too. The saved film uses frame numbers.

```json
{
  "cuts": [
    { "at": 30, "radiusFrames": 8, "move": { "kind": "flip", "axis": "y", "direction": "cw" } },
    { "at": 60, "radiusFrames": 12, "move": { "kind": "pull-out", "target": [0.5, 0.5], "zoom": 16 } },
    { "at": 90, "radiusFrames": 5, "move": { "kind": "whip-pan", "direction": "right" } }
  ]
}
```

The first move starts on frame 22 and settles on frame 38. Use axis `x` to turn over a horizontal edge. Only the pull-out starts at the cut itself. It opens from the target detail to the full frame over the next 12 frames. Coordinates are fractions of width and height measured from the upper left. Keep each coordinate strictly between zero and one.

List cuts in time order and keep their windows apart. Camera cuts move titles and footage with the picture and leave captions, the chapter rail and the end card sharp. Each move uses 12 shutter samples at 300 degrees unless the film sets its own shutter. For the separate fade or wipe, set `effects.transition.coverTitles` to true to include titles and footage.

Use `aideos toolbox transitions/cuts` for the complete set, including roll, fly-through, filmstrip wipe, match cut, light leak and opening the lens from black. Old films still open without the retired per-shot transition hints.
