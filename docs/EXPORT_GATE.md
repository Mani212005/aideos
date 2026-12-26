<!-- File Description: The export gate: the one quality gate every aideos export must pass, what it checks, where it runs and what it cannot see. -->

# Export gate

A film is finished when the export gate says so, and in no other way. The gate covers canvas and Cinema films, long and short. The rules are the owner's of 2026-12-22. The code is `backend/exportGate/`; every number is in `backend/exportGate/rules.ts`.

```bash
aideos gate <slug>                    # every format the film delivers
aideos gate <slug> --format reel
aideos gate video.mp4                 # keep video.mp4.render.json beside the scene export
aideos gate video.mp4 --film film.json  # supply the original film if the record is missing
aideos gate video.mp4 --words words.json --title "What it is about" --voice voice.wav --music music.wav --effects fx.wav
```

Exit code 0: finished. 1: not finished. 2: the gate could not run.

## The rules

| Check | Long | Short (reel) |
| --- | --- | --- |
| Spoken call to action | One of the last 4 spoken sentences asks the viewer to act, names this video's subject, and the voice sounds there | the same |
| First 3 seconds | At least 2 visual events after the opening frame, and one impact sound within 10 dB of the narration | the same |
| Pace | No stretch over about 5 s without a cut, camera move or major object change | About 3 s; and half of all changes on screen, captions and card swaps included, come within 1.5 s of the last one |
| Sound effects | Every visual event has an effect that can be heard beside the voice and music, or is listed as quiet on purpose | the same |
| Delivery rules | Canvas: music, effects, end card and a chosen ground. Cinema: signed evidence and music that sounds | the same |

- The 1.5 s number comes from the four readable reference reels (study of 2026-12-24): something on screen changes every 1.3 to 1.5 s there. The study covers reels only, so a long film has no such limit. The reels use no camera pushes and no separate effects; for those the craft playbook rule holds.
- Visual events less than 0.5 s apart are one moment, and one effect covers them.
- A small change may be quiet on purpose (owner decision of 2026-12-25: a sound on every change makes a busy film). The film lists each one with its reason in `soundtrack.quiet` (`design.json`: `{ "at": <cue>, "why": "shares the paper slide before it" }`). The first 3 seconds, scene cuts and the end card always need a sound, and at most two visual events in three may be quiet. The report says how many were.
- There is no upper limit on how many effects a film uses. The design check still refuses several effects piled on one moment, two effects closer than 0.5 s and more than 4 effect families.

## Which films they hold

The first four checks hold only where they are asked for. A channel asks with a rule (`aideos channel rule <slug> --explainer`, [Channels](CHANNELS.md#rules-every-film-follows)): `cta on` for the spoken request and end card, `tempo quick` for the first 3 seconds, the pace and a sound on every change. A new film on any other channel is free of them. A film started before this choice existed keeps every check, and so does a video checked by its path, because it names no film.

## Results

- `pass`: measured and good.
- `FAIL`: each problem is one plain sentence: what is wrong, where in the video, what to change.
- `NOT CHECKED`: something the check needs is missing (word times, stems, signed evidence, the native mixer). It never counts as a pass, so the film is not finished.
- `switched off`: this film is not asked for it, by the film's [production controls](MAKING_FILMS.md#settings-of-one-film) (`voice`, `cta`, `sfx` or `tempo`). It is shown and does not block.

## Where it runs

| Export | When | On a problem |
| --- | --- | --- |
| Canvas: `aideos render`, `aideos reel`, `film`, `direct`, `produce`, Studio Export | In the render job (`backend/renderJob.ts`), before a frame is drawn: the sound is mixed by the native mixer the export uses | The job fails with the sentences |
| Canvas on the farm | At submission (`scripts/farm.ts`) | Nothing is queued |
| Cinema: `film`, `direct`, `produce` | On the draft (what it already breaks is printed, and a final export is refused), then on the rendered video with its stems | The run fails; `export-gate.json` beside the video holds the report |
| `aideos cinema render` | After the render | The report is printed; the command makes a proof, not a finished film |
| `aideos all-check` | Every round | The round does not pass |

A passing canvas export records the report in `<video>.render.json` under `gate`. A production run that reuses an earlier video holds it to the gate again. A frame window (`renderFrames`) or a draft is not an export, so it is not held to the gate, and the run says so.

`aideos review` measures other things and does not say that a film is finished. It names every gate it could not measure as `not checked`.

## How it knows

- **Visual events** come from the film's timeline (cuts, cards, camera moves, object clips, prop contacts) or the shot manifest (cuts and contacts in the signed evidence). Pixels are never compared: film grain hides a still shot from a frame difference. So an event must be declared: a Cinema scene that changes something inside a shot lists it in `contacts`.
- **Sound** is measured on the separate voice, music and effects stems, above 150 Hz, which is what a phone speaker plays.
- **The call to action** is read from the narration's word times, and the voice stem must sound during that sentence. It is not checked by speech recognition, and it reads English only: another language is reported as not checked.

## Making a film that passes

- The director prompt and both briefs ask for these rules.
- Canvas: the default effects put one on every visual event (`backend/defaultSoundtrack.ts`), and an impact on the first event of the opening.
- Cinema: effects are mixed against the voice, not the music. Before, they were held 18 dB under the voice together with the music, and most could not be heard. Every cut, camera move and contact gets recorded foley automatically, leveled under the speech; `score.autoCutSwish` no longer adds a synth swish (owner, 2026-12-24).
