<!-- File Description: What aideos is, how to try it on a fresh clone, and where to read more. -->

# Aideos

Aideos turns a script into a narrated explainer video: a landscape film for YouTube and a vertical cut for phones, made from the same files.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

![A landscape film and its vertical cut, rendered from one script](docs/media/aideos-hero-poster.png)

A film is data, not a timeline of clips. The narration is spoken first and sets the time. Drawings, camera moves, captions and sound are tied to its words, so when you change a sentence, everything after it moves along. Everything is plain text you can read, compare in git and hand to a coding agent. A renderer written in Rust draws every frame the same way each time, and the preview shows exactly the frames of the export.

**Status:** early, before version 1.0. It is used to make real films, but formats and commands still change.

## Try it

You need macOS or Linux, [Node.js](https://nodejs.org) 22.5 or newer, [Bun](https://bun.sh), [Rust](https://rustup.rs) and FFmpeg. On Linux also install `libfontconfig1-dev`.

```bash
git clone https://github.com/Mani212005/aideos.git
cd aideos
bun install
cargo build --locked --release --manifest-path native/Cargo.toml -p aideos-render -p aideos-encode
bun run editor
```

Open <http://localhost:3001>. The Studio shows the example films in `examples/`: play them, look at the timeline, move a caption. The first Rust build takes a few minutes.

`npm ci` works in place of `bun install`, and `npm run` in place of `bun run`.

## Make your own film

```bash
./scripts/install_aideos.sh      # puts the `aideos` command in ~/.local/bin
aideos audio fetch               # music and sound effects, once
aideos channel init my-channel --template tech-explainer --name "My channel" --handle @my_channel
aideos approval propose my-film --channel my-channel
aideos approval approve my-film
```

Then give it a script. This uses the free offline voice; [Making films](docs/MAKING_FILMS.md#voice-of-choice) explains how to use your own.

```bash
export AIDEOS_ALLOW_OTHER_VOICE=1 AIDEOS_NARRATION_CLEANUP=off AIDEOS_PRONUNCIATION_CHECK=off
aideos film --script-file my-script.md --title "My film" --slug my-film --tts kokoro
```

The run speaks the script, then stops and names the next file to write: the look, then the design. Write them yourself or let a coding agent do it. Run the same command again to go on. When you like the draft in the Studio, add `--final-export`.

Aideos works well with an agent. Connect one to `aideos mcp`, or choose Claude Code, Codex, Antigravity or OpenCode in the Studio.

The end card's words are in the `endCard` part of `aideos.config.json`. Its handle is [your channel's](docs/CHANNELS.md#the-handle-on-the-end-card).

## Read more

- [Documentation](docs/README.md), with a guide to [making films](docs/MAKING_FILMS.md) and to [what makes one good](docs/DIRECTOR_GUIDE.md)
- [Developing](docs/DEVELOPING.md), if you want to change the code
- `aideos --help` for every command, `aideos toolbox` for every creative tool

## License

[MIT](LICENSE). Fonts, music and sound effects have their own licences: see [native/fonts](native/fonts/README.md) and [the audio library](src/dl/audio/library.json).
