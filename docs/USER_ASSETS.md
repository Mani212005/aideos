<!-- File Description: How a user's own videos and images enter a film package as assets (slices 1 and 2 of the user-assets feature: the store, intake and rights gate). -->
# User assets: the asset store, intake and rights gate

A user puts their own videos and images into a film. Slice 1 stores and prepares them (no renderer change). Slice 2 adds the rights record and gate (the section "Rights" below). The director's use of assets and tagging are later slices. Version 1 is limited to the owner's own material and green-list material: anything else never renders.

## Commands

- `aideos assets add <film> <files...> [--rights <class> ...]` stores each file as an asset (video: mp4, mov, m4v, webm, mkv; image: png, jpg, jpeg, webp, and heic, heif, avif when the host ffmpeg decodes them). Exit code 1 when any file is refused; the reason is printed.
- `aideos assets rights <film> <assetId> [--rights <class> ...]` declares the rights of one asset (see Rights); without `--rights` it prints the asset's rights history.
- `aideos assets list <film> [--all] [--json]` prints the asset cards (with the rights state). Retired assets show only with `--all`.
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
| `asset.json` | the record, schema `aideos.asset/1` (`backend/assets/schema.ts`); tag slots (`cuts`, `segments`, `tags`, `audio.speech`) are empty until the tagging slice fills them; `rights` is a copy of the head of the rights log (`unknown` at intake) |

Everything is built in `assets/.incoming-*` and published by one rename, so a refused or interrupted add leaves nothing behind.

## Limits and refusals

2 GB or 10 minutes per file, 10 GB per package (`assets/` folder, retired assets included), and the disk must keep 1 GiB free after the work. A refusal carries a stable code (`backend/assets/limits.ts`): `missing`, `not-a-file`, `empty`, `too-large`, `too-long`, `package-full`, `disk-full`, `unsupported-type`, `undecodable`, `audio-only`, `bad-rotation`, `no-zscale`, `master-invalid`, `conflict`, `unknown-asset`, `bad-package`, `interrupted`, and for rights `bad-rights` (a declaration that is incomplete or not allowed), `rights-log-damaged` (the log fails its check, nothing is written) and `busy` (another command holds the film's rights lock).

HDR (PQ and HLG) is tone-mapped to BT.709 with the `zscale` filter (libzimg), or with a computed colour table and `lut3d` when ffmpeg has no `zscale`; with neither filter an HDR clip is refused with `no-zscale`. An interlaced clip that also carries a rotation is refused (`bad-rotation`).

## Proof that a master is drawable

`backend/assets/assets.test.ts` checks each source form against the loader's rules with an independent probe. `backend/journeys/user_asset_masters.journey.ts` wires every master into the footage-hero film and asks the native renderer's own loader (`aideos-render check`, Render IR /9 to /11) to accept it in both formats, and shows the loader refusing the unconverted HDR and non-square-pixel originals.

## Rights

Four states (`backend/assets/rights.ts`). Only `own` and `green` render.

| State | Meaning | What it needs |
| --- | --- | --- |
| `own` | the owner made it | a declaration (`--rights own`); who and when are recorded, `--why` adds the reason |
| `green` | licensed material on the owner's green list | the source record: `--basis open-license` (needs `--license`) or `public-release-chart`, `--credit`, `--url`, `--captured-on` (default today) |
| `unknown` | nothing declared (the default at intake) | nothing; it never renders |
| `blocked` | declared not usable (film, TV, music or news agency material) | `--why` (a default is written if omitted); it never renders |

There is no amber state for assets: amber material needs the owner's yes each time and is not allowed in version 1 (`--rights amber` is refused). The sound of a clip has no separate rights yet (footage sound is a later slice).

- **The log.** `assets/rights-log.jsonl` is append-only: one line per change with who, when, why, the sha256 of the original it was declared for and the source record. Each line carries the hash of the line before it, so an edit, a removed line or a moved line in the middle is found; cutting the last line cannot be found by a chain and is not detected. The log is the authority. The `rights` field of `asset.json` is a copy of its head; a copy that claims more than the log gives changes nothing. A damaged log clears no asset of that film and takes no more lines.
- **The gate.** `backend/assets/rightsGate.ts` finds every user asset a film uses (a string naming `assets/a-<12 hex>/...` in the film data, optionally led by `videos/<slug>/` to use another film's asset, which is then assessed in that film's package; or the bare id of an asset in the film's package) and refuses the film when an asset is `unknown`, `blocked`, retired, missing from the package, declared for a different file, or its master differs from the record. It runs in `aideos design check` (rule `rights`, error), in `createRenderJob` before any renderer starts (every render, draft or final), and in `submitFilmTask` for the farm (the worker has no package to read). The refusal names the asset, the shots that use it and the reason. A film that uses no user asset is not touched.
- **Manifest.** A render of a film that uses user assets writes `<output>.rights-manifest.json` beside the video: each asset with its hashes, rights class, who cleared it and when, source record, credit, and every place and in/out it was used. A render of a film without user assets removes a stale manifest.
- **Criterion 15.** `evidence/hook-rights.json` is derived from the same rights (on every rights change from the CLI and on every render, so entries of a film that stopped using assets are removed): an `own` or `green` asset is `green` unless the gate would refuse it (retired, changed or missing), a `blocked` one is `red`, an `unknown` or refused one has no entry (rights unclear). Derived entries carry `"derivedFrom": "asset-rights-log"`; entries written by hand for exhibits and plates are kept as they are.

Not in this slice: the studio screen for setting rights, open-license credits in `description-credits.txt` and the hero caption, the `screen`-flag reason and the `faces` consent note (both need the tagging slice), and footage sound rights.
