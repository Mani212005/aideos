# Prompt pack: prompts for the agent's own image and video tools

AIDeos never calls an image or video service (`docs/GOOD_VIDEO.md`, "Where pictures come from"). A connected agent
(Codex, Antigravity, Claude) already has native image and video tools, so AIDeos gives it the text to run on them:
the MCP tool `aideos_prompt_pack`. It is read-only (nothing is written, nothing leaves the machine) and is in both the
full toolset and the studio's confined toolset.

```
film package (shots, design.json style, blocking render, clips takes)
   -> aideos_prompt_pack { filmId, style?, setting?, characters?, soundRule?, audio? }
   -> per shot: image.set, image.characters[], image.startFrame, video.prompt, log
agent runs the prompts on its own tools
   -> hands the files back through AIDeos's hand-over tools when its AIDeos exposes them, then fills log.entry for each take
```

## What it reads

- **Shots** from `film.json`: the main shots (layer 0), each with its `dur`, `scriptText` (the narration) and `visualDirection`.
- **Style** from `design/design.json` `pictures.style`, unless the agent passes `style`. Pasted at the top of every prompt.
- **Blocking** from the newest `blocking/<name>-<hash>/manifest.json`: each shot's start frame (given as an absolute path,
  because the videos folder can move with `AIDEOS_VIDEOS_DIR`), the camera move from `scene.json` and the colour code of
  the mannequins (a hex code is named as a plain colour word). Optional: a missing or unreadable render means no blocking.
- **Takes** from `clips/<shot>/take-<N>.json` and `pin.json`, so the log continues the take numbers. Optional.

The agent passes what the screenplay cannot say: `setting` (one paragraph about the place), `characters` (id, label,
description) and optionally `soundRule` and timed `audio` lines per shot.

## What it writes (per shot)

| Field | Content |
| --- | --- |
| `image.set` | The place only: the style, the setting paragraph, the camera and the no-people rule, never the visual direction (it names the characters). The set, never the characters, as the reference reel asks its model. Points at the blocking reference frame (`referenceImage`) when one exists. |
| `image.characters` | One prompt per character the shot names (matched by label or id in the shot's visual and narration), kept apart from the set. |
| `image.startFrame` | Joins the set image and the character references into the shot's first frame, with the same `referenceImage`. A shot that names none of the given characters starts from the set image alone (and is listed in `warnings`). |
| `video.prompt` | The visual, the camera (its kind and the keyframe span, with any hold before or after; a blocking camera that runs past the shot is listed in `warnings`), then `SOUND RULE:` and timed `AUDIO:` lines (`0-2 s: ...`) in the structure of the reel. |
| `log` | The takes already handed over, the next take number and a blank entry (tool, model, seed, credits, cost, verdict, notes) for the agent to fill. |

The default SOUND RULE asks for room tone and foley only, with no speech and no music, because AIDeos lays the
narration and the music. Without `audio`, the AUDIO lines are one per sentence of the visual direction, spread over the shot. Audio lines for an id
that is not a shot of the film are not used and are listed in `warnings`.
Narration is kept in the pack for the agent but is never put in a prompt.

## Policy

The words that came from the film or the agent (style, setting, sound rule, character labels and descriptions, visual
directions, audio lines) are checked with `backend/pictures/policy.ts`: no logos or brand marks, no named
brands, studios or artists, no text in a picture. Every image prompt also ends with the fixed no-text and no-logo
rules. A shot film has people, so the "no people" rule of the illustrated stage does not apply here. A breach is listed
in `problems`; the pack is still returned so the agent can fix the screenplay. Missing pieces (no visual direction, no
style, no characters) are listed in `warnings` and never invented.
