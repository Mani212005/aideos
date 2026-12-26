<!-- File Description: How your own videos and images, and pictures and clips made by an agent's own tools, get into a film, and how their rights are recorded. -->

# Your own material

## Videos and images

```bash
aideos assets add my-film holiday.mp4 photo.heic
aideos assets list my-film
aideos assets rights my-film <assetId>            # show the history; --rights changes it
aideos assets retire my-film <assetId>            # take it out of use; no file is deleted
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
