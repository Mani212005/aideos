<!-- File Description: What aideos is, how to try it on a fresh clone, and where to read more. -->

# Aideos

Aideos turns a topic or script into a narrated explainer video, ready as both a landscape film and a vertical cut from the same plain-text files.

[![Watch the Aideos intro video](docs/media/aideos-intro-poster.png)](#)

## What you can do with it

- Turn a script or topic into a finished landscape video for YouTube and a vertical cut for phones.
- Edit a sentence in the narration and watch the drawings, camera moves, captions, and sound shift with it.
- Preview the exact frames that will be exported before you render the final video.
- Use your own voice, or start offline with the built-in Kokoro voice.
- Keep separate looks, voices, and rules for each channel you publish.
- Track every film in git because the script, design, and timeline are plain text.

## Quick start

Aideos runs on macOS and Linux. Install Node.js 22.5 or newer, Bun, Rust, and FFmpeg first. On Linux, also install `libfontconfig1-dev`.

```bash
git clone https://github.com/Mani212005/aideos.git
cd aideos
bun install
cargo build --locked --release --manifest-path native/Cargo.toml -p aideos-render -p aideos-encode
bun run editor
```

Open `http://localhost:3001`. The Studio loads the example films in `examples/` so you can play them, inspect the timeline, and move captions right away.

The first Rust build takes a few minutes. If you prefer npm, use `npm ci` and `npm run` instead of `bun install` and `bun run`.

When you are ready to make your own film, install the CLI and run the first steps:

```bash
./scripts/install_aideos.sh
aideos audio fetch
aideos channel init my-channel --template tech-explainer --name "My channel" --handle @my_channel
aideos film --script-file my-script.md --title "My film" --slug my-film --tts kokoro
```

See [Making films](docs/MAKING_FILMS.md) for the full flow, approvals, and voice options.

## How it works

A film is data, not a pile of video clips. Narration is recorded first and sets the timing for everything else.

A team of AI agents handles the work using your own subscriptions: connect an agent over MCP with `aideos mcp`, or pick Claude Code, Codex, Antigravity, or OpenCode inside the Studio. The agents write the script, plan the look, build the scenes, and prepare the vertical cut. A deterministic Rust renderer draws every frame, so the preview and the export match.

Aideos is early software before version 1.0. It is used to make real films, and formats and commands still evolve.

## Read more

- [Documentation](docs/README.md) for the full index
- [Making films](docs/MAKING_FILMS.md) for scripts, voices, settings, and export
- [Film guide](docs/DIRECTOR_GUIDE.md) for what makes a film worth watching
- [Developing](docs/DEVELOPING.md) for code layout, tests, and the renderer
- [Contributing](CONTRIBUTING.md) if you want to help improve Aideos

## License

[MIT](LICENSE). Bundled fonts, music, and sound effects have their own licences: see [native/fonts](native/fonts/README.md) and [audio/library.json](audio/library.json).
