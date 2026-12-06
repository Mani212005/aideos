<!-- File Description: How a user's own videos and images enter a film package as assets (slice 1 of the user-assets feature: the store and intake only). -->
# User assets: the asset store and intake

A user puts their own videos and images into a film. This first slice only stores and prepares them: no renderer change, no director change, no rights gate (a later slice) and no tagging (a later slice). Version 1 is limited to the owner's own material and green-list material.

## Commands

- `aideos assets add <film> <files...>` stores each file as an asset (video: mp4, mov, m4v, webm, mkv; image: png, jpg, jpeg, webp, and heic, heif, avif when the host ffmpeg decodes them). Exit code 1 when any file is refused; the reason is printed.
- `aideos assets list <film> [--all] [--json]` prints the asset cards. Retired assets show only with `--all`.
- `aideos assets retire <film> <assetId>` sets `retired: true` in the record. No file is ever deleted by intake.
- Studio: `POST /api/assets/upload?film=<slug>&filename=<name>` takes the raw file bytes as the body (streamed to disk, no base64) and `GET /api/assets/list?film=<slug>[&all=1]` lists the records (retired ones only with `all=1`). `POST /api/media/upload` (the timeline media bin) now refuses to overwrite: the same bytes reuse the file, different bytes under a taken name are stored as `<stem>-<8 hex of sha256>.<ext>`.

## What is stored

`videos/<film>/assets/<assetId>/`, where `assetId` is `a-` plus the first 12 hex digits of the original's sha256, so adding the same bytes again is a no-op.

| File | What |
| --- | --- |
| `original.<ext>` | the file byte for byte, never rewritten |
| `master.mp4` | what the native footage loader draws: H.264 8-bit 4:2:0, rotation baked in, square pixels, even size, long edge at most 1920, first frame at time 0, one video stream, no audio, HDR tone-mapped to BT.709 SDR, every frame kept at its own time |
| `master.png` | for an image: 8-bit PNG turned upright by its EXIF orientation, long edge at most 4096 (the picture layer reads it like an exhibit) |
| `sound.wav` | only when the original has sound: 48 kHz PCM, lined up with the master's time 0 |
| `poster.jpg`, `sheet.jpg` | one frame and a 4 x 3 contact sheet |
| `proxy.mp4` | 540p copy for scrubbing in the studio (video only) |
| `asset.json` | the record, schema `aideos.asset/1` (`backend/assets/schema.ts`); tag slots (`cuts`, `segments`, `tags`, `audio.speech`) are empty and `rights` is `unknown` until later slices fill them |

Everything is built in `assets/.incoming-*` and published by one rename, so a refused or interrupted add leaves nothing behind.

## Limits and refusals

2 GB or 10 minutes per file, 10 GB per package (`assets/` folder, retired assets included), and the disk must keep 1 GiB free after the work. A refusal carries a stable code (`backend/assets/limits.ts`): `missing`, `not-a-file`, `empty`, `too-large`, `too-long`, `package-full`, `disk-full`, `unsupported-type`, `undecodable`, `audio-only`, `bad-rotation`, `no-zscale`, `master-invalid`, `conflict`, `unknown-asset`, `bad-package`, `interrupted`.

HDR needs an ffmpeg with the `zscale` filter (libzimg); without it an HDR clip is refused with `no-zscale`. An interlaced clip that also carries a rotation is refused (`bad-rotation`).

## Proof that a master is drawable

`backend/assets/assets.test.ts` checks each source form against the loader's rules with an independent probe. `backend/journeys/user_asset_masters.journey.ts` wires every master into the footage-hero film and asks the native renderer's own loader (`aideos-render check`, Render IR /9 to /11) to accept it in both formats, and shows the loader refusing the unconverted HDR and non-square-pixel originals.
