# Contributing to Aideos

Thanks for helping make Aideos better. Before editing code, read [`AGENTS.md`](../AGENTS.md) for repository rules and conventions.

## Prerequisites

- **Bun**: the version pinned in `.bun-version` (default JavaScript toolchain)
- **Node.js**: v22.5 or newer (required by the Studio server, CLI launcher and `npm` fallback path)
- **FFmpeg**: required for audio normalization and video encoding
- **Tesseract OCR** with English data for picture tests
- **Rust** via rustup for native tests and the release binaries used by the unit suite
- **Ruff**, **ShellCheck** and **actionlint** for full local lint coverage

## Set up

Clone the repository and install dependencies for both the root and `editor/` packages:

```bash
git clone https://github.com/Mani212005/aideos.git
cd aideos
bun install
```

`bun install` reads `package-lock.json` and `editor/package-lock.json` (the only lockfiles; `bunfig.toml` keeps `bun.lock` off) and generates the runtime film modules. If you prefer npm, run `npm ci`.

## Run

Validate the example film package:

```bash
bun run validate -- examples/hello-scene/film.json
```

Launch Aideos Studio locally at `http://localhost:3001`:

```bash
bun run editor
```

## Test and lint

Run the static checks (headers, wiring, ESLint, TypeScript, editor build, Ruff, ShellCheck, actionlint, knip):

```bash
bun run lint
```

For the full suite, use Ubuntu 24.04 with the distribution packages `ffmpeg` and `tesseract-ocr`, as in CI. Build the native release binaries first. For a quick check, run just the last command.

```bash
cargo build --release --locked --manifest-path native/Cargo.toml
bun run test
bun scripts/bunTest.ts scripts/ci.test.ts
```

Run the native Rust tests when changing `native/`. Two footage tests compare exact FFmpeg output and can differ on macOS.

```bash
cargo test --locked --manifest-path native/Cargo.toml
```

List every command GitHub Actions runs for a pull request (`bun run ci` runs them all):

```bash
bun run ci -- --list
```

## Open a pull request

1. Create a short-lived branch from `main` and keep each pull request focused on one change.
2. Start every new code file with the three-line header (`File Description:`, `Inputs and outputs:`, `Used by:`).
3. Use a Conventional Commit PR title (`feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `ci`, `chore`, `style`, `build`, `revert`), for example `fix(studio): keep caption drag inside the safe zone`. [`docs/CHANGELOG.md`](CHANGELOG.md) is generated from PR titles by `git-cliff`; never edit `docs/CHANGELOG.md` by hand.
4. Use plain ASCII hyphens (`-`) rather than em dashes in prose, comments and commit messages.
5. Never commit personal films under `videos/` or touch `videos/` from tests (use `backend/testSupport/fixtures/`).
6. Run `bun run lint` and relevant tests locally before pushing, and make sure the `all-green` CI check passes.
