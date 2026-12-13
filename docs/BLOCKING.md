# Blocking kit: reference frames for your own image tool

A shot made with a picture or video model needs a composition: where each figure stands, where the light falls and how
the camera moves. The blocking kit gives the connected agent that composition as a grey-box 3D render. The agent writes a
small JSON scene, aideos draws it with three.js in headless Chrome, and the agent gives the reference frames to its own
image tool. aideos draws only the grey boxes; it calls no image service, no video service and no network
(see `docs/GOOD_VIDEO.md`, "Where pictures come from").

```
agent writes scene.json  ->  aideos blocking render  ->  videos/<film>/blocking/<name>-<hash>/
                                                         references/<shot>.png   (one start frame per shot, a copy of its frame 1)
                                                         frames/<shot>/0001.png  (the camera move, at the scene fps)
                                                         scene.json, manifest.json
agent gives references/<shot>.png to its own image tool as the composition guide for that shot's start frame
```

## Commands

- `aideos blocking check <scene.json> [--json]` checks a scene and prints the problems (exit 1 if any) or the content hash.
- `aideos blocking render <scene.json> [--film <id>] [--json]` draws the reference frames and the whole PNG sequence. The
  film defaults to the `videos/<film>/` folder the scene file sits in.
- MCP (the full toolset and the studio's confined toolset): `aideos_blocking_check` with a `scene` object and
  `aideos_blocking_render` with `filmId` and `scene`. The tool draws the same files as the command and returns their
  absolute paths.

## The scene (`aideos.blocking/1`)

Units are metres, `y` is up. A mannequin at `facingDeg` 0 faces `+z`; 90 faces `+x`.

```json
{
  "schema": "aideos.blocking/1",
  "name": "palace-hall",
  "size": { "width": 360, "height": 640 },
  "fps": 24,
  "background": "#8a7f90",
  "fog": { "color": "#8a7f90", "near": 14, "far": 40 },
  "ground": { "color": "#b8a79a", "size": 40 },
  "light": { "direction": [-8, 12, 4], "color": "#ffe2b0", "intensity": 2.4 },
  "blocks": [
    { "id": "carpet", "kind": "box", "position": [0, 0.02, 4], "size": [2, 0.04, 22], "color": "#a01830", "castShadow": false },
    { "id": "pool", "kind": "cylinder", "position": [0, 0.15, -2], "radius": 3.2, "height": 0.3, "color": "#4aa7a8" },
    { "id": "pillar-left", "kind": "box", "position": [-6, 4.5, 5.5], "size": [1.1, 9, 1.1], "color": "#c9674a" }
  ],
  "mannequins": [
    { "id": "king", "label": "the king", "position": [-1.2, 0, -5.2], "facingDeg": 5, "color": "#2c8a4f" },
    { "id": "archer", "label": "the archer", "position": [0, 0, -5.2], "facingDeg": 0, "color": "#d9a21b" }
  ],
  "shots": [
    {
      "id": "wide-push",
      "durationSec": 3,
      "camera": {
        "fov": 50,
        "keyframes": [
          { "t": 0, "position": [0.8, 1.6, 20], "lookAt": [0, 1.3, -5] },
          { "t": 3, "position": [0, 1.1, 11], "lookAt": [0, 1.3, -5] }
        ]
      }
    }
  ]
}
```

- **Light.** `light.direction` points from the set toward the light (here a sun high up on the left and in front). It must
  have `y` above 0. `light.ambient` (`sky`, `ground`, `intensity`) is the soft fill that keeps shadows from going black.
  A row of thin boxes between the light and the floor casts a lattice shadow.
- **Mannequins.** A capsule body, a round head and a small dark nose block that shows which way the figure faces. The body
  takes the colour of `color`, so a colour code survives into the picture; `label` says whom it stands for and is copied
  into the manifest `cast` list, so a prompt can say "the green figure is the king".
- **Camera.** Keyframes start at `t` 0, strictly increase and stay inside the shot's `durationSec`; the camera holds the
  last keyframe after it. Every move between keyframes eases with ease-out-expo (the film's own `EXPO` curve from
  `src/dl/motion.ts`). A single keyframe is a locked-off shot. `fov` is the vertical field of view in degrees.
- **Fog.** `fog.near` must be less than `fog.far`.
- **Frames.** Sequence frame `n` shows time `(n - 1) / fps` of its shot and there are `round(durationSec * fps)` of them.
  The reference frame is the shot's start frame: a byte-for-byte copy of sequence frame 1 (`t` 0), not drawn twice.
- **Limits.** At most 24 shots, 300 blocks, 40 mannequins, 32 keyframes per shot and 720 sequence frames in all, each
  frame edge between 64 and 1920 px. A scene that breaks a rule is refused with the path of every
  problem: field problems (keys, ranges, colours) come first, and the cross-field rules (duplicate ids, keyframe order, a
  camera that looks at itself or straight up or down, a light below the horizon, fog near not before fog far, the frame
  budget) once the fields are valid.

## Reproducible by content hash

The scene is parsed, every default is filled in and its keys are sorted; the sha256 of that text is the **scene hash**, and
the render folder is `videos/<film>/blocking/<name>-<first 12 hex of the hash>/`. Key order and spelled-out defaults never
change it. `manifest.json` records the scene hash, an **output hash** (sha256 over the scene hash and every PNG's path and
sha256, in path order), the sha256 of each reference frame and of each shot's sequence, the camera of each reference frame
and the mannequin colour code. Rendering the same scene again draws byte-identical pictures on the same machine and browser
(software WebGL), and writes the same folder: the new render is staged beside it and renamed into place, replacing the
earlier one, and a render of the same scene that lands first in between is kept. A changed scene writes a new folder beside it. The renderer is the one the
character sheets use (esbuild-bundled page, headless Chrome, swiftshader), so it needs the same Chrome
(`AIDEOS_CHROME_PATH` or a standard install).

## Worked example

`docs/evidence/blocking/palace-hall.json` is a three-shot scene (a dolly push, an over-the-shoulder drift and a held close-up) and
`docs/evidence/blocking/contact-sheet.png` is what `aideos blocking render` drew from it: the three reference frames on top and
the push's frames below, which show ease-out-expo covering most of the move in the first half second.

## What this is not

It is not the Three stage (an orthographic cel stage for data-driven characters) and does not touch the native renderer.
It generates no image and no video; styling the reference frame and turning it into motion is the connected agent's own
tool's job, and the result comes back through `aideos pictures add` or `aideos assets add`.
