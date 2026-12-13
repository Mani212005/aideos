# Prompt pack: prompts for the agent's own image and video tools

AIDeos never calls an image or video service (`docs/GOOD_VIDEO.md`, "Where pictures come from"). A connected agent
(Codex, Antigravity, Claude) already has native image and video tools, so AIDeos gives it the text to run on them:
the MCP tool `aideos_prompt_pack`. It is read-only (nothing is written, nothing leaves the machine) and is in both the
full toolset and the studio's confined toolset.

```
film package (shots, design.json style, blocking render, clips takes)
   -> aideos_prompt_pack { filmId, style?, setting?, characters?, soundRule?, audio?, blocking?, format? }
   -> per shot: image.set, image.characters[], image.startFrame, video.prompt, log
agent runs the prompts on its own tools
   -> aideos_add_picture / aideos_add_clip (hand the files back), then fills log.entry for each take
```

## What it reads

- **Shots** from `film.json`: the main shots (layer 0), each with its `dur`, `scriptText` (the narration) and `visualDirection`.
- **Style** from `design/design.json` `pictures.style`, unless the agent passes `style`. Pasted at the top of every prompt.
- **Blocking** from the newest `blocking/<name>-<hash>/manifest.json` (or the folder named by `blocking`): each shot's start
  frame path, the camera move from `scene.json` and the colour code of the figures. Optional.
- **Takes** from `clips/<shot>/take-<N>.json` and `pin.json`, so the log continues the take numbers. Optional.

The agent passes what the screenplay cannot say: `setting` (one paragraph about the place), `characters` (id, label,
description) and optionally `soundRule` and timed `audio` lines per shot.

## What it writes (per shot)

| Field | Content |
| --- | --- |
| `image.set` | The place only: no people, no figures. The set, never the characters, as the reference reel asks its model. Names the grey-box reference frame when one exists. |
| `image.characters` | One prompt per character the shot names (matched by label or id in the shot's visual and narration), kept apart from the set. |
| `image.startFrame` | Joins the set image and the character references into the shot's first frame. |
| `video.prompt` | The visual, the camera, then `SOUND RULE:` and timed `AUDIO:` lines (`0-2 s: ...`) in the structure of the reel. |
| `log` | The takes already handed over, the next take number and a blank entry (tool, model, seed, credits, cost, verdict, notes) for the agent to fill. |

The default SOUND RULE asks for room tone and foley only, with no speech and no music, because AIDeos lays the
narration and the music. Without `audio`, the AUDIO lines are one per sentence of the visual direction, spread over the shot.
Narration is kept in the pack for the agent but is never put in a prompt.

## Policy

The words that came from the film are checked with `backend/pictures/policy.ts`: no logos or brand marks, no named
brands, studios or artists, no text in a picture. Every image prompt also ends with the fixed no-text and no-logo
rules. A shot film has people, so the "no people" rule of the illustrated stage does not apply here. A breach is listed
in `problems`; the pack is still returned so the agent can fix the screenplay. Missing pieces (no visual direction, no
style, no characters) are listed in `warnings` and never invented.
