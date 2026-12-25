<!--
File Description: Step-by-step deployment guide for hosting Aideos on Cloudflare (Frontend Studio) and Render (Backend & Video Compiler).
-->

# Aideos Hosting and Deployment Runbook

This runbook details how to deploy Aideos live across **Cloudflare Workers** (Frontend Studio SPA) and **Render** (Backend API, Agent Compiler, and native Video Pipeline).

---

## 1. Architecture & Two-Service Topology

Aideos runs as a decoupled two-service architecture:

```
+-------------------------------------------------------------+
|            Cloudflare Worker (Frontend Studio)              |
|  - Static React / Vite SPA built from editor/               |
|  - High-performance global CDN distribution                 |
|  - Passes /api/*, /videos/*, /.tmp_audio/* and example art  |
|    (/examples/<slug>/visuals/*) to the Render backend       |
+------------------------------+------------------------------+
                               |
                               | (Proxied HTTP & SSE Streams)
                               v
+-------------------------------------------------------------+
|                  Render (Backend & Compiler)                |
|  - Docker Container running Node.js 22 on Debian Bookworm   |
|  - Chromium, FFmpeg, native renderer, Asian/Emoji fonts     |
|  - Google GenAI Agent Compiler & Script Intake              |
|  - Native video rendering and waveform extraction engine    |
|  - Health check endpoint: /api/health                       |
+-------------------------------------------------------------+
```

---

## 2. Prerequisites & Credentials

Before deploying, ensure you have:

1. **Render Account**: Access to [render.com](https://render.com).
2. **Cloudflare Account**: The free plan of [cloudflare.com](https://dash.cloudflare.com).
3. **Required API Keys**:
   - `GEMINI_API_KEY` (or `GOOGLE_API_KEY`): Required for AI agent compiler, script intake, director prose transform, and Jev semantic primitive compilation.
4. **Optional API Keys, Secrets & GPU Settings**:
   - `AIDEOS_PUBLIC_API_URL`: Public address of the backend; its origin joins the CORS allowlist (e.g. `https://aideos-backend.onrender.com`).
   - `DEEPGRAM_API_KEY`: For fast cloud-based word-level audio transcription and TTS.
   - `WAN_GPU_HOST`, `WAN_GPU_USER`, `WAN_GPU_PASSWORD`: For remote GPU Wan2.1 diffusion B-roll generation.

---

## 3. Step 1: Deploy Backend to Render

### Option A: Using Render Blueprint (Recommended)

1. Log into your Render dashboard.
2. Click **New +** -> **Blueprint**.
3. Connect the `aideos` GitHub repository.
4. Render will detect `render.yaml` automatically.
5. In the service setup screen, fill in the secret environment variables (`GEMINI_API_KEY`, etc.).
6. Click **Apply**.
7. Once the build finishes, copy your Render service URL (e.g. `https://aideos-backend.onrender.com`).

### Option B: Manual Web Service Creation

1. In Render dashboard, click **New +** -> **Web Service**.
2. Connect the `aideos` repository.
3. Configure the following settings:
   - **Name**: `aideos-backend`
   - **Language**: `Docker`
   - **Branch**: `main` (or your deployment branch)
   - **Dockerfile Path**: `./Dockerfile`
   - **Docker Context**: `.`
   - **Instance Type**: `Free`
   - **Health Check Path**: `/api/health`
4. Under **Environment Variables**, add:
   - `NODE_ENV`: `production`
   - `PORT`: `8080`
   - `GEMINI_API_KEY`: `<your-gemini-api-key>`
   - *(Optional)* `DEEPGRAM_API_KEY`, `WAN_GPU_*`
5. Click **Create Web Service**.
6. Wait for deployment to complete and copy the backend URL (`https://<your-service>.onrender.com`).

---

## 4. Step 2: Deploy the Studio to Cloudflare

Live address: <https://aideos.joshi-mani212005.workers.dev>

`wrangler.jsonc` describes one Worker named `aideos`. Cloudflare serves the files of `editor/dist` itself. Any other
path runs `cloudflare/worker.ts`, which passes backend paths to Render and answers page addresses with the Studio page.
The Worker decides nothing about access: the backend does (see [Studio API access](#studio-api-access)). If the Render
address changes, change `BACKEND_ORIGIN` in `cloudflare/worker.ts`.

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

### Free plan limits

From Cloudflare's own pages, read on 2026-12-25:
[Workers](https://developers.cloudflare.com/workers/platform/limits/),
[static files](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/),
[previews](https://developers.cloudflare.com/workers/previews/).

| Limit | Free plan | The Studio |
|---|---|---|
| Requests for built files | free, not counted | 9 files, 0.9 MB in all |
| Requests that run the Worker | 100,000 per day for the whole account, reset at midnight UTC | API calls, preview pictures, unknown addresses |
| CPU per Worker request | 10 ms | waiting for Render does not count |
| One file | 25 MiB | largest is 0.75 MB |
| Upload size | 100 MB | the hosted Studio refuses uploads |
| Previews per Worker | 100, then the oldest is removed | one per pull request |
| Deploys per day | no limit listed | |

Past 100,000 requests in a day the Studio page still opens, but its API calls fail until midnight UTC. All Workers in the
account share that number. Builds run on GitHub Actions, not on Cloudflare's build minutes.

### Roll back a release

`npx wrangler@4.172.1 rollback` puts the previous version back within seconds.

### The move from Vercel

`"git": { "deploymentEnabled": false }` in `vercel.json` stops Vercel from building pull requests and `main`, so its check
no longer appears. The Vercel project stays. <https://aideos.vercel.app> keeps serving its last build and keeps passing API
calls to Render, but no longer follows `main`.

To go back to Vercel:

1. Remove the `git` block from `vercel.json` on `main`. Vercel builds that commit, subject to its daily deploy limit.
2. Set the GitHub homepage back: `gh repo edit Mani212005/aideos --homepage https://aideos.vercel.app`.
3. Delete `.github/workflows/hosting.yml` if Cloudflare should stop following `main`.

The backend needs no change in either direction: it accepts both addresses.

### Why the backend stays on Render

It does not fit Cloudflare's free plan. The backend is a Docker container with FFmpeg, Chromium and the native renderer.
Cloudflare Containers need the paid Workers plan, and a free Worker gets 10 ms of CPU per request, 128 MB of memory, and
cannot start other programs. Moving it would mean paying, or dropping the preview pictures and rewriting every read route
over files bundled at build time.

---

## 5. Step 3: Verification & Smoke Testing

1. **Verify Backend Health**:
   - Open `https://<your-render-service>.onrender.com/api/health` in your browser.
   - Expected response: `{"status":"ok","service":"aideos-backend","uptime":...,"timestamp":"..."}`.
2. **Verify Film Registry**:
   - Open `https://aideos.joshi-mani212005.workers.dev/api/films`.
   - Expected response: JSON list of available film package slugs (e.g. `["hello-scene", ...]`).
3. **Verify Interactive Studio**:
   - Open `https://aideos.joshi-mani212005.workers.dev`.
   - The Studio Editor should load cleanly with the 2D infinite spatial canvas and playback controls.
   - Switch stages (Words, Look, Cut, Check) to confirm live UI functionality.
   - Test screenplay generation to verify Gemini API integration.

---

## 6. Environment Variables Reference

| Variable | Required | Default | Description |
|---|---|---|---|
| `GEMINI_API_KEY` | Yes | - | Google Gemini API key for agent compilation |
| `GOOGLE_API_KEY` | Alternative / No | - | Fallback Google GenAI and Cloud TTS API key |
| `AIDEOS_GEMINI_MODEL` | No | `gemini-3.5-flash` (`backend/modelClient.ts`) | Gemini text model for screenplay intake, the director and the edit planner; not the video review model (see the next row) |
| `AIDEOS_GEMINI_REVIEW_MODEL` | No | `videoModels.reviewer.model` in `aideos.config.json` | agy CLI model catalog ID for video quality review loop; see [review model policy](REVIEW.md#5-video-model-policy) |
| `AIDEOS_PUBLIC_API_URL` | No | `https://aideos-backend.onrender.com` | Public backend URL; its origin joins the CORS allowlist |
| `DEEPGRAM_API_KEY` | No | - | Deepgram API key for speech recognition and neural TTS |
| `AIDEOS_KOKORO` | No | - | Override container memory gate for local Kokoro TTS (1 to force enable, 0 to force disable) |
| `PORT` | No | `8080` (Docker) / `3001` (Dev) | Port for the backend server; a malformed value (not a whole number from 0 to 65535) fails Studio start with an error naming `PORT`, and unset, empty or `0` use the default |
| `HOST` | No | `127.0.0.1` (Dev) / `0.0.0.0` (Docker `--host 0.0.0.0`) | Bind address for the Studio server; defaults to loopback-only for safety (set `HOST=0.0.0.0` or pass `--host 0.0.0.0` to opt in to network interfaces) |
| `AIDEOS_ALLOWED_HOSTS` | No | `.onrender.com` | Comma-separated extra hostnames allowed by Vite in hosted deployments |
| `AIDEOS_ALLOWED_ORIGINS` | No | - | Comma-separated explicit origins (for example `https://aideos.joshi-mani212005.workers.dev`; not needed for a site that passes `/api` through, as the Worker does) granted CORS by the Studio API; see [Studio API access](#studio-api-access) |
| `NODE_ENV` | No | `production` | Node environment |
| `WAN_GPU_HOST` | No | - | Remote GPU host for Wan2.1 video diffusion B-roll |
| `WAN_GPU_USER` | No | - | Remote GPU SSH user |
| `WAN_GPU_PASSWORD` | No | - | Remote GPU SSH password |

### Studio API access

`backend/studioApiGuard.ts` owns the contract; its header and function comments are authoritative.

- The server binds loopback (`127.0.0.1`) unless `HOST` is set. The Docker image passes `--host 0.0.0.0` explicitly.
- CORS is allowlist-only (never `*`): a local Studio page gets its own loopback origin, and hosted deployments get the origins in `AIDEOS_ALLOWED_ORIGINS` and `AIDEOS_PUBLIC_API_URL` plus their own HTTPS origin. Other preflights get 403 `origin_not_allowed`.
- Every non-GET API route except OPTIONS is refused with 403 `local_studio_required` unless the request is a same-origin loopback Studio page. This covers writes, voice synthesis and exports. GET and HEAD stay open.
- The acceptance check stays reachable on hosted deployments (foreign browser origins are refused). `/api/mcp` answers only an agent process on the studio's own machine, so a hosted deployment refuses it, and choosing the agent the studio runs (`/api/agent`) is a local write.
- The native preview POST routes (`/api/preview/session`, `/api/preview/caption-widths`) stay reachable on hosted deployments for an allowed browser origin; a request with no `Origin` header is refused with 403 `origin_not_allowed`. The hosted Studio requires the backend and the native renderer (`aideos-render`, built into the Docker image) because the Studio preview is drawn by it.
- Non-local write, export, upload, voice synthesis and edit requests are refused with 403 `local_studio_required`. This includes the routes that dispatch tasks to the agent (`/api/prompt-agent`, `/api/ai-edit`, project design and shot motion routes). The hosted access model is an open decision, so no hosted route beyond the list above is opened by this guard.

---

## 7. Free-Tier Capabilities and Constraints

When hosting on Render's free tier, keep the following considerations in mind:

1. **Cold Starts**:
   - Free instances on Render spin down after 15 minutes of inactivity. The first request after dormancy takes ~50 seconds to wake the container.
2. **Memory and CPU Limits**:
   - Free tier provides 512 MB RAM and 0.1 CPU.
   - **Interactive Studio, Script Intake, Audio Sync & Canvas**: Read-only browsing works on a hosted deployment; coding agents run only with a local Studio. Writes, edits, uploads, exports and agent dispatch from a non-local origin are refused with 403 (see [Studio API access](#studio-api-access)).
   - **Full MP4 Rendering**: The Studio export route is refused on a hosted deployment, so the sizing note below applies to local or self-run renders. Native rendering runs `aideos-render` and FFmpeg. On 512 MB RAM, rendering full-length 1080p videos may run slowly or encounter memory constraints. For heavy video rendering workloads, upgrading the Render instance to Starter (512MB-1GB) or Standard (2GB+) is recommended.
3. **Speech Synthesis**:
   - On a hosted deployment `/api/generate-voiceover` is refused with 403 `local_studio_required` ([Studio API access](#studio-api-access)) while the hosted access decision is open. The memory gate and fallback below apply to a Studio server reached from a local origin.
   - Local Kokoro TTS requires ~400 MB of ONNX model runtime memory, so on hosts with under 1.5 GB RAM (such as the Render 512 MB free tier), the studio voiceover synthesis route (`/api/generate-voiceover` via `backend/voiceSynthesis.ts`) automatically skips local Kokoro to prevent out-of-memory container crashes. It seamlessly falls back to cloud TTS (`DEEPGRAM_API_KEY` or `GOOGLE_API_KEY`). On memory-constrained hosts without cloud API keys, synthesis returns an HTTP 503 with per-provider failure reasons rather than an opaque 502/500 crash.
