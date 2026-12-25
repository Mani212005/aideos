<!-- File Description: How to host a read-only Studio on Cloudflare with its backend on Render, and what the Studio API allows from outside. -->

# Hosting

The hosted Studio is for looking, not for making: it opens films and plays them, and it refuses every write, upload, voice and export. Make films with a local Studio.

It has two parts. A Cloudflare Worker serves the built editor (`editor/dist`) and passes `/api/*`, `/videos/*` and example art on. A Docker container on Render runs the backend, FFmpeg and the native renderer, which draws the preview. The addresses in the files are this project's own; change them to yours.

## What you need

- A [Render](https://render.com) account and a free [Cloudflare](https://dash.cloudflare.com) account.
- No key: every [variable](#environment-variables) is optional for a Studio that is only looked at.

## 1. The backend on Render

Choose **New**, **Blueprint**, and connect your fork. Render reads `render.yaml`, asks for the optional secret values and builds the `Dockerfile`. Set `AIDEOS_PUBLIC_API_URL` to the address you get. `https://<your-service>.onrender.com/api/health` then answers `"status":"ok"`.

The free plan sleeps after 15 minutes without a visitor and needs about 50 seconds to wake. It has 512 MB of memory, so local Kokoro speech is skipped there.

## 2. The Studio on Cloudflare

`wrangler.jsonc` describes one Worker named `aideos`. Cloudflare serves the files of `editor/dist` itself. Any other
path runs `cloudflare/worker.ts`, which passes backend paths to Render and answers page addresses with the Studio page.
The Worker decides nothing about access: the backend does (see [Studio API access](#studio-api-access)). Set your Render
address in `BACKEND_ORIGIN` in `cloudflare/worker.ts`.

### By hand

Needs dependencies installed and Node 22. `whoami` shows the account that will be used.

```sh
npx wrangler@4.172.1 whoami
npm --prefix editor run build
npx wrangler@4.172.1 deploy
```

### From GitHub

`.github/workflows/hosting.yml` deploys `main` to the live address and gives each pull request of this repository its own
address, `https://pr-<number>-aideos.<account>.workers.dev`, shown in the job summary. Until both repository secrets exist
it only prints a notice and passes. It starts only when a file that can alter the Studio changed (`paths` in the workflow).
It is not part of `all-green`, so it never blocks a merge.

| Repository secret | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | A token from the Cloudflare dashboard with one permission: Account, Workers Scripts, Edit, on this account only |
| `CLOUDFLARE_ACCOUNT_ID` | The account ID shown by `wrangler whoami` |

### Roll back a release

`npx wrangler@4.172.1 rollback` puts the previous version back within seconds.

## Environment variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `GEMINI_API_KEY` | No | - | Google Gemini key for script intake, the director and the edit planner, which only a local Studio may use |
| `GOOGLE_API_KEY` | Alternative / No | - | Fallback Google GenAI and Cloud TTS API key |
| `AIDEOS_GEMINI_MODEL` | No | `gemini-3.5-flash` (`backend/modelClient.ts`) | Gemini text model for screenplay intake, the director and the edit planner |
| `AIDEOS_PUBLIC_API_URL` | No | `https://aideos-backend.onrender.com` | Public backend URL; its origin joins the CORS allowlist |
| `DEEPGRAM_API_KEY` | No | - | Deepgram API key for speech recognition and neural TTS |
| `AIDEOS_KOKORO` | No | - | Override container memory gate for local Kokoro TTS (1 to force enable, 0 to force disable) |
| `PORT` | No | `8080` (Docker) / `3001` (Dev) | Port for the backend server; a malformed value (not a whole number from 0 to 65535) fails Studio start with an error naming `PORT`, and unset, empty or `0` use the default |
| `HOST` | No | `127.0.0.1` (Dev) / `0.0.0.0` (Docker `--host 0.0.0.0`) | Bind address for the Studio server; defaults to loopback-only for safety (set `HOST=0.0.0.0` or pass `--host 0.0.0.0` to opt in to network interfaces) |
| `AIDEOS_ALLOWED_HOSTS` | No | `.onrender.com` | Comma-separated extra hostnames allowed by Vite in hosted deployments |
| `AIDEOS_ALLOWED_ORIGINS` | No | - | Comma-separated explicit origins (for example `https://aideos.example.workers.dev`; not needed for a site that passes `/api` through, as the Worker does) granted CORS by the Studio API; see [Studio API access](#studio-api-access) |
| `NODE_ENV` | No | `production` | Node environment |
| `WAN_GPU_HOST` | No | - | Remote GPU host for Wan2.1 video diffusion B-roll |
| `WAN_GPU_USER` | No | - | Remote GPU SSH user |
| `WAN_GPU_PASSWORD` | No | - | Remote GPU SSH password |

## Studio API access

`backend/studioApiGuard.ts` owns the contract; its header and function comments are authoritative.

- The server binds loopback (`127.0.0.1`) unless `HOST` is set. The Docker image passes `--host 0.0.0.0` explicitly.
- CORS is allowlist-only (never `*`): a local Studio page gets its own loopback origin, and hosted deployments get the origins in `AIDEOS_ALLOWED_ORIGINS` and `AIDEOS_PUBLIC_API_URL` plus their own HTTPS origin. Other preflights get 403 `origin_not_allowed`.
- Every non-GET API route except OPTIONS is refused with 403 `local_studio_required` unless the request is a same-origin loopback Studio page. This covers writes, voice synthesis and exports. GET and HEAD stay open.
- The acceptance check stays reachable on hosted deployments (foreign browser origins are refused). `/api/mcp` answers only an agent process on the studio's own machine, so a hosted deployment refuses it, and choosing the agent the studio runs (`/api/agent`) is a local write.
- The native preview POST routes (`/api/preview/session`, `/api/preview/caption-widths`) stay reachable on hosted deployments for an allowed browser origin; a request with no `Origin` header is refused with 403 `origin_not_allowed`. The hosted Studio requires the backend and the native renderer (`aideos-render`, built into the Docker image) because the Studio preview is drawn by it.
- Non-local write, export, upload, voice synthesis and edit requests are refused with 403 `local_studio_required`. This includes the routes that dispatch tasks to the agent (`/api/prompt-agent`, `/api/ai-edit`, project design and shot motion routes).
