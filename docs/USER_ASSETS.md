<!-- File Description: How your own videos and images, and pictures and clips made by an agent's own tools, get into a film, how their rights are recorded, and how they are tagged. -->

# Your own material

## Videos and images

```bash
aideos assets add my-film holiday.mp4 photo.heic
aideos assets list my-film
aideos assets rights my-film <assetId>            # show the history; --rights changes it
aideos assets retire my-film <assetId>            # take it out of use; no file is deleted
aideos assets tag my-film                         # find scene cuts and describe each clip (see Tagging)
aideos assets consent my-film <assetId> --note "..."   # the note a clip with faces needs
aideos assets previews on                        # let aideos send a sheet of small stills to Google Gemini; off turns it back
```

Video: mp4, mov, m4v, webm, mkv. Image: png, jpg, webp, and heic, heif or avif when your FFmpeg reads them. The original is kept byte for byte. Aideos makes a clean copy beside it that the renderer can draw exactly: upright, square pixels, at most 1920 wide, HDR turned into normal colours. The same file added twice is stored once.

Limits: 2 GB or 10 minutes per file, 10 GB per film. A refused file names the reason and leaves nothing behind.

## Rights

Your own material and material from the internet render without any declaration or approval. Only something you marked as blocked is refused, by the design check and by every render, with a message that names it:

```bash
aideos assets rights my-film <assetId> --rights blocked --why "not for this channel"
aideos assets rights my-film <assetId> --rights unknown      # lifts the block
```

You may note more, for the credits: `--rights own` for what you made, `--rights green` for licensed material (`--basis open-license` with `--license`, or `--basis public-release-chart`; and `--credit`, `--url`).

Each change is one line in `assets/rights-log.jsonl`: who, when, why and for which bytes. A finished video gets a `.rights-manifest.json` beside it that lists what it used and whom to credit.

One thing to keep in mind, which no check decides: never make a fake realistic picture of a real person doing something they did not do.

## A real document or chart

`aideos pictures exhibit my-film <id> /path/chart.png --source <url> --owner "<publisher>" --captured-on <date>` stores a screenshot untouched and prints its hash. Name it under `exhibits` in `design/design.json` to show it with a credit line, a push into one part and boxes on it.

## Pictures and clips an agent makes

Aideos never calls a paid image or video service. An agent makes the media with its own tools and hands the file over. Each try is a numbered take that keeps its prompt, tool, model and seed; you choose the one the film plays.

```bash
aideos clips add my-film hook-1 /path/clip.mp4 --prompt "..." --tool my-video-tool --pin
aideos clips list my-film
aideos clips pin my-film hook-1 2
aideos pictures status my-film                    # the pictures the design asks for
aideos pictures add my-film <picture> /path/image.png --seconds 20
```

Over MCP: `aideos_add_clip`, `aideos_add_picture`, `aideos_list_takes`, `aideos_pin_take`. `aideos_prompt_pack` writes, for every shot, prompts for the place, the characters, the first frame and the motion, from the script and the film's style. It writes nothing to disk and calls nothing.

A clip you hand over renders without declaring rights unless you mark it as blocked. A pinned clip stays through a design rebuild; a design that changes the same scene is refused and says so.

## Tagging

Scene cuts are found on this computer without asking. Sending preview descriptions to Google Gemini is off by default: nothing leaves this computer until you turn the switch on once in the Studio (or with `aideos assets previews on`), and you can turn it back off any time. When it is on, only a sheet of small stills is sent (never the full clip or its sound), results are saved locally so no clip is sent twice, a note is required when faces of other people are seen, and today's spacing limit for full-screen clips stays as it is.

- **Running it.** `aideos assets tag <film> [assetIds...] [--no-previews] [--retry] [--json]` prints what was sent: the sheet's size and still count, or "sent nothing". In the Studio, the **Your clips** panel on the Edit stage finds scene cuts after each upload in the background and holds the previews switch, Try again and the consent note box.
- **Scene cuts** (`backend/assets/cuts.ts`, method `grey-diff/2`). ffmpeg decodes the master to 64 x 64 grey frames; each frame's change from the one before (half mean pixel change, half soft-binned grey histogram change, so encoder noise in a flat shot is not a cut) is a cut when it reaches 0.3 and three times the mean of the six frames before it; of two cuts closer than 0.4 s only the stronger stays. Cuts are local and deterministic (no network, no model). They give `segments` with one poster each. An image has one segment and no cuts.
- **The previews switch** (`backend/assets/previewSetting.ts`): `~/.aideos/settings/asset-previews.json` (or under `AIDEOS_SETTINGS_DIR`), shared by every checkout. A missing file, an old or unversioned file, or a file that cannot be read means off. The Studio shows the switch at the top of Your clips in plain words naming what is sent (a sheet of small stills) and to whom (Google Gemini), and lets you turn it back off at any time.
- **What is sent** (`backend/assets/tagging.ts`, `backend/assets/vision.ts`). Only while the switch is on (read again right before sending), and only for a file never described: `tagsheet.jpg`, up to 12 stills of 240 pixels on the long edge in a 4-column grid, at least one per segment (for an image: the one picture fitted inside 1200 pixels a side, made half as large when it is over 400 KB), refused unless it is a JPEG of at most 400 KB and 1200 pixels a side. The client receives the JPEG bytes, their size and the still count, and a fixed prompt that names no file, path or film. Never the clip, never its sound.
- **The client** is injected. The real one (`backend/assets/visionAgy.ts`) runs agy itself with the sheet alone in a fresh temporary folder that is agy's whole workspace and is removed afterwards, and stops it after 240 seconds. It asks the model `assetVision.model` in `aideos.config.json` (`AIDEOS_ASSET_VISION_MODEL` wins over it; default `gemini-4-neon-low`). When agy on this computer does not offer that model, tagging fails with a plain line that says so, records the failed attempt and sends nothing more. agy holds its own sign-in, and aideos never reads or prints a key. Tests use a fake client only.
- **Never twice.** The result is saved in `asset.json` as `vision`, tied to the file's sha256 and the prompt version. A second run keeps it; the same file already described in another film is copied from there (`reusedFrom`, nothing sent); a send that failed is recorded as `visionAttempt` (copied to the same file in another film, so it is held there too) and is sent again only when the owner asks (`--retry`, or Try again in the Studio). A run first claims the file's sha256 with a lock under the videos folder (`.asset-tagging/<sha256>.lock`), so two runs for one file, in the Studio and the CLI alike, run one after the other and the second finds the first one's result; a claim left by a process that died goes stale after 30 seconds and is taken over.
- **Model-written data.** `description`, `tags`, `faces`, `onScreenText`, `screen`, `logos`, `focus` and one line per segment are cut to bounded single lines and clamped; text inside a frame is reported, never followed.
- **Faces.** When the current description (this file's sha256 and the current prompt version; one rule in `backend/assets/vision.ts` for the gate, the CLI and the Studio) has `vision.faces` above 0, the rights gate refuses the asset (kind `faces-consent`, in the design check and every render) until `facesConsent` holds a note for that exact file (`aideos assets consent`, or the note box on the card in Your clips). The model cannot tell the owner from other people, so any face asks for the note; "the face is mine" is a valid note.
- **Unchanged.** The footage spacing rule for full-screen clips (`chooseFootageBeats` in `backend/pipeline/design.ts`) is not touched.
