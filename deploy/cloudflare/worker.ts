/**
 * File Description: The Cloudflare Worker of the front page and the hosted Studio: it passes backend paths to Render and answers the page addresses the built files do not cover.
 * Inputs and outputs: a request no file in editor/front/dist answered -> the Render backend's response, the front page, the Studio page, or a 404.
 * Used by: deploy/wrangler.jsonc (wrangler deploy and wrangler preview).
 */

/** The parts of the Cloudflare static assets binding this Worker uses. */
interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

const BACKEND_ORIGIN = "https://aideos-backend.onrender.com";
const BACKEND_PATH = /^\/(?:(?:api|videos|\.tmp_audio)|examples\/[^/]+\/visuals)(?:\/|$)/;
/** Page addresses of the Studio. Every other page address belongs to the front page. */
const STUDIO_PATH = /^\/studio(?:\/|$)/;
/** Built files. A missing one is a 404: a page in its place would run as a broken script. */
const FILE_PATH = /^\/(?:assets\/|favicon\.ico$|robots\.txt$)/;

// Passes a request to the backend, which decides access itself (backend/studioApiGuard.ts).
function passToBackend(request: Request, url: URL): Promise<Response> {
  const headers = new Headers(request.headers);
  // The guard compares the browser's Origin with this header, so it is always the address the browser used and never the caller's own value.
  headers.set("X-Forwarded-Host", url.host);
  const target = new URL(url.pathname + url.search, BACKEND_ORIGIN);
  // no-store: by default Cloudflare keeps pictures and audio at the edge for hours, which would show old artwork.
  return fetch(new Request(target, new Request(request, { headers })), { cache: "no-store", redirect: "manual" });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (BACKEND_PATH.test(url.pathname)) return passToBackend(request, url);
    if (FILE_PATH.test(url.pathname)) return new Response("Not found\n", { status: 404 });
    return env.ASSETS.fetch(new Request(new URL(STUDIO_PATH.test(url.pathname) ? "/studio/" : "/", url), request));
  },
};
