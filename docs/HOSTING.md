<!-- File Description: How to host the front page and a read-only Studio on Cloudflare with its backend on Render, and what the Studio API allows from outside. -->

# Hosting

The hosted Studio is for looking, not for making: it opens films and plays them, and it refuses every write, upload, voice and export. Make films with a local Studio.

It has two parts. A Cloudflare Worker serves the [front page](../editor/front/README.md) at `/` and the built editor at `/studio/`, and passes `/api/*`, `/videos/*` and example art on. A Docker container on Render runs the backend, FFmpeg and the native renderer, which draws the preview. The addresses in the files are this project's own; change them to yours.

## What you need

- A [Render](https://render.com) account and a free [Cloudflare](https://dash.cloudflare.com) account.
- No key: every [variable](#environment-variables) is optional for a Studio that is only looked at.

## 1. The backend on Render

Choose **New**, **Blueprint**, and connect your fork. Render reads `render.yaml`, asks for the optional secret values and builds the `Dockerfile`. Set `AIDEOS_PUBLIC_API_URL` to the address you get. `https://<your-service>.onrender.com/api/health` then answers `"status":"ok"`.

The free plan sleeps after 15 minutes without a visitor and needs about 50 seconds to wake. It has 512 MB of memory, so local Kokoro speech is skipped there.

## 2. The front page and the Studio on Cloudflare

`deploy/wrangler.jsonc` describes one Worker named `aideos`. It binds the custom domain `aideos.dev` while keeping `workers_dev` and pull-request previews active so old addresses keep working. Cloudflare serves the files of `editor/front/dist` itself: the
front page build puts itself and the built Studio (`editor/dist`) there, including the unhashed link-preview image at `/og.jpg` (from `public/og.jpg`, 1200x630, under 300 KB). Any other path runs `deploy/cloudflare/worker.ts`, which
passes backend paths to Render, returns 404 for missing file paths, and answers page addresses with the Studio page (under `/studio`) or the front page.
The Worker decides nothing about access: the backend does (see [Studio API access](#studio-api-access)). Set your Render
address in `BACKEND_ORIGIN` in `deploy/cloudflare/worker.ts`.

### Forwarding `www.aideos.dev`

Static files such as `/` are served straight from Cloudflare assets without running `deploy/cloudflare/worker.ts`, and forcing every request through the site Worker would spend free quota. A separate tiny Worker named `aideos-www` (`deploy/wrangler.www.jsonc`, `deploy/cloudflare/www.ts`) binds the custom domain `www.aideos.dev` with `workers_dev` and `preview_urls` off, and answers every request with a permanent 301 redirect to `https://aideos.dev` keeping the path and query string.

### Link previews

Both the front page (`https://aideos.dev/`) and the Studio page (`https://aideos.dev/studio/`) declare `og:image` and `twitter:image` at the stable URL `https://aideos.dev/og.jpg` with `summary_large_image` cards, width, height and alt text. Each page declares its own title, `og:url` and canonical address.

### By hand

Needs dependencies installed and Node 22. `whoami` shows the account that will be used.

```sh
npx wrangler@4.172.1 whoami
npm --prefix editor run build
npm --prefix editor run build:front
npx wrangler@4.172.1 deploy --config deploy/wrangler.jsonc
npx wrangler@4.172.1 deploy --config deploy/wrangler.www.jsonc
```

### From GitHub

`.github/workflows/hosting.yml` deploys `main` to the live address and gives each pull request of this repository its own
address, `https://pr-<number>-aideos.<account>.workers.dev`, shown in the job summary. Until both repository secrets exist
it only prints a notice and passes. It starts only when a file that can alter the front page or the Studio changed (`paths` in the workflow).
It is not part of `all-green`, so it never blocks a merge.

| Repository secret | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | A token from the Cloudflare dashboard with one permission: Account, Workers Scripts, Edit, on this account only |
| `CLOUDFLARE_ACCOUNT_ID` | The account ID shown by `wrangler whoami` |

### Roll back a release

`npx wrangler@4.172.1 rollback --config deploy/wrangler.jsonc` puts the previous version back within seconds.

## Environment variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `AIDEOS_PUBLIC_API_URL` | No | `https://aideos-backend.onrender.com` | Public backend URL; its origin joins the CORS allowlist |
| `DEEPGRAM_API_KEY` | No | - | Deepgram API key for speech recognition and neural TTS |
| `AIDEOS_KOKORO` | No | - | Override container memory gate for local Kokoro TTS (1 to force enable, 0 to force disable) |
| `PORT` | No | `8080` (Docker) / `3001` (Dev) | Port for the backend server; a malformed value (not a whole number from 0 to 65535) fails Studio start with an error naming `PORT`, and unset, empty or `0` use the default |
| `HOST` | No | `127.0.0.1` (Dev) / `0.0.0.0` (Docker `--host 0.0.0.0`) | Bind address for the Studio server; defaults to loopback-only for safety (set `HOST=0.0.0.0` or pass `--host 0.0.0.0` to opt in to network interfaces) |
| `AIDEOS_ALLOWED_HOSTS` | No | `.onrender.com` | Comma-separated extra hostnames allowed by Vite in hosted deployments |
| `AIDEOS_ALLOWED_ORIGINS` | No | - | Comma-separated explicit origins (for example `https://aideos.example.workers.dev`; not needed for a site that passes `/api` through, as the Worker does) granted CORS by the Studio API; see [Studio API access](#studio-api-access) |
| `NODE_ENV` | No | `production` | Node environment |

## Studio API access

`backend/studioApiGuard.ts` owns the contract; its header and function comments are authoritative.

- The server binds loopback (`127.0.0.1`) unless `HOST` is set. The Docker image passes `--host 0.0.0.0` explicitly.
- CORS is allowlist-only (never `*`): a local Studio page gets its own loopback origin, and hosted deployments get the origins in `AIDEOS_ALLOWED_ORIGINS` and `AIDEOS_PUBLIC_API_URL` plus their own HTTPS origin. Other preflights get 403 `origin_not_allowed`.
- Every non-GET API route except OPTIONS is refused with 403 `local_studio_required` unless the request is a same-origin loopback Studio page. This covers writes, voice synthesis and exports. GET and HEAD stay open.
- The acceptance check stays reachable on hosted deployments (foreign browser origins are refused). `/api/mcp` answers only an agent process on the studio's own machine, so a hosted deployment refuses it, and choosing the agent the studio runs (`/api/agent`) is a local write.
- The native preview POST routes (`/api/preview/session`, `/api/preview/caption-widths`) stay reachable on hosted deployments for an allowed browser origin; a request with no `Origin` header is refused with 403 `origin_not_allowed`. The hosted Studio requires the backend and the native renderer (`aideos-render`, built into the Docker image) because the Studio preview is drawn by it.
- Non-local write, export, upload, voice synthesis and edit requests are refused with 403 `local_studio_required`. This includes the routes that dispatch tasks to the agent (`/api/chat`, project design and shot motion routes).
