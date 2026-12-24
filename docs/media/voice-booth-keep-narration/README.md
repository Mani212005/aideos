# Voice Booth keeps every take and never changes the open film's narration

Real Studio screenshots (headless Chrome, 1440 x 900) on a throwaway copy of `hello-scene`
that already has narration. All audio is a synthetic tone; no owner recording is used.

| Before (main) | After |
| --- | --- |
| ![Before: setup does not name the open film](before-1-setup-no-open-film.png) | ![After: setup names the open film](after-1-setup-open-film.png) |
| ![Before: recording a take replaced voiceover.wav](before-2-take-recorded-film-narration-replaced.png) | ![After: the take is saved on its own, narration unchanged](after-2-take-saved-not-attached.png) |
| | ![After: Use for the film keeps the earlier narration and flags stale captions](after-3-attached-kept-earlier-captions-stale.png) |

Measured on disk in that run (SHA-256 of `hello-scene/voiceover.wav`):

- start: `9b6671ae...`
- before the fix, after recording take 1 only: `e008a707...` (the film's narration was replaced)
- after the fix, after recording take 1 and a retake: `9b6671ae...` (unchanged)
- after "Use for Hello Scene": the retake's cleaned file, with `9b6671ae...` kept under `voice-booth/replaced/`
