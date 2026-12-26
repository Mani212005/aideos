<!-- File Description: Explains the videos/ directory, where your own films live. Everything in it except this file is ignored by git. -->

# videos/

Your films live here, one folder each. Nothing in this folder is committed.

| File in `videos/<slug>/` | What it is |
| --- | --- |
| `film.json` | the film itself |
| `script.md`, `voiceover.wav`, `voiceover_words.json`, `captions.vtt` | script, narration and its word times |
| `approval.json` | your approval of channel, style and music |
| `design/`, `visuals/` | the look plan, the design and the artwork |
| `assets/`, `footage/`, `clips/` | your own material and generated footage |
| `reel/` | the shorter vertical cut |
| `renders/`, `review/` | drafts and what the checks found |

To keep films elsewhere, set `AIDEOS_VIDEOS_DIR`, and point the `public/videos` link at the same folder so the Studio finds their media.

On a fresh clone this folder is empty, and the Studio opens the films in `examples/`. [Making films](../docs/MAKING_FILMS.md) says how to start your own.
