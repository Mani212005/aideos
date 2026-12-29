<!-- File Description: What aideos is, how to open the Studio, and where to read more. -->

<div align="center">

# aideos.

Ideas in. Films out.

You type an idea, a team of AI agents writes, draws, voices and edits the film, and you finish it in one page.

[![Silent preview of the aideos intro film showing the wordmark, a scan, a shop scene, and camera moves](docs/media/aideos-intro-preview.gif)](docs/media/aideos-intro.mp4)

[Watch the film, 56 seconds, with sound](docs/media/aideos-intro.mp4)

</div>

## Watch what happens

- **Say your idea.** Type what the film should explain, pick your channel and voice, and press Start.
- **The team makes it.** A lead and four specialists write the words, draw the scenes, animate them, and check the finished frames.
- **You finish it in the Studio.** Play the draft, click any moment to ask for a change in plain words, or adjust the timeline by hand.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/studio-dark.webp">
  <img alt="The aideos Studio showing a film preview, the chat pane on the left, and the timeline below." src="docs/media/studio-light.webp">
</picture>

## Why it is different

- **Wide and tall from one story.** Switch between landscape for YouTube and vertical for phones without rebuilding the film.
- **Change one sentence and the film follows.** Narration is recorded first and sets the timing for drawings, captions, camera moves, and sound.
- **The preview is the export.** A deterministic Rust renderer draws every frame, so what you watch in the Studio is the exact video you export.
- **Your own voice in the Voice Booth.** Record lines directly inside the Studio; change one sentence later and re-record only that line.
- **Your own AI subscriptions.** Runs on your computer with the Claude, ChatGPT, Gemini, or OpenCode accounts you already have.
- **Edit in words or by hand.** Click the film to ask for a change, or drag shots and captions directly on the timeline.

## Start

aideos runs on macOS and Linux. Install Node.js 22.5 or newer, Bun, Rust, and FFmpeg first. On Linux, also install `libfontconfig1-dev`.

```bash
git clone https://github.com/Mani212005/aideos.git
cd aideos
bun install
cargo build --locked --release --manifest-path native/Cargo.toml -p aideos-render -p aideos-encode
bun run editor
```

Open `http://localhost:3001`, type your idea, and press Start. Before the team can run, connect at least one AI agent in the Studio: Claude, ChatGPT, Gemini, or OpenCode (each needs its own CLI installed and signed in; OpenCode signs in from a terminal with `opencode auth login`).

Prefer the terminal? See [Making films](docs/MAKING_FILMS.md) for the command-line flow, approvals, and voice settings.

## Meet the team

| Role | What it does |
| --- | --- |
| **Lead** | Coordinates the film from your idea to export |
| **Words** | Writes and revises the narration script |
| **Pictures** | Draws scenes and artwork in the film's style |
| **Movement** | Animates shots, camera moves, and pacing |
| **Check** | Reviews the rendered frames and flags issues before export |

## Status

aideos is early software before version 1.0. It is used to make real films, and formats and commands still change.

## Read more

- [Documentation](docs/README.md)
- [Making films](docs/MAKING_FILMS.md)
- [Film guide](docs/DIRECTOR_GUIDE.md)
- [Developing](docs/DEVELOPING.md)
- [Contributing](CONTRIBUTING.md)

## License

[MIT](LICENSE). Bundled fonts, music, and sound effects have their own licences: see [native/fonts](native/fonts/README.md) and [audio/library.json](audio/library.json).
