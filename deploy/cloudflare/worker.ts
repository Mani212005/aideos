/**
 * File Description: The Cloudflare Worker of the front page and the hosted Studio: it passes backend paths to Render, adds HTTP byte-range support to static MP4 assets so video seeking works, and answers the page addresses the built files do not cover.
 * Inputs and outputs: a request routed to the Worker -> the Render backend's response, a full or 206 Partial Content MP4 response, the front page, the Studio page, or a 404.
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
/** Built files. A missing one is a 404: a page in its place would run as a broken script or picture. */
const FILE_PATH = /^\/assets\/|\/[^/]+\.[a-z0-9]{1,8}$/i;
/** Built MP4 assets routed through the Worker so Range seeking works on hosts whose asset store answers only 200. */
const MP4_ASSET_PATH = /^\/assets\/.+\.mp4$/;

/** Parses a single HTTP byte-range header (bytes=start-end, bytes=start-, bytes=-suffix) against a known file length. */
function parseByteRange(header: string, total: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || total <= 0) return null;
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return null;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    return { start: Math.max(0, total - suffix), end: total - 1 };
  }
  const start = Number(rawStart);
  const end = rawEnd ? Math.min(total - 1, Number(rawEnd)) : total - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= total || end < start) return null;
  return { start, end };
}

/** Streams only bytes [start, end] inclusive from an upstream body without buffering the whole file in Worker memory. */
function sliceStream(body: ReadableStream<Uint8Array>, start: number, end: number): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        const chunkStart = offset;
        const chunkEnd = offset + value.byteLength - 1;
        offset += value.byteLength;
        if (chunkEnd < start) continue;
        const sliceStart = Math.max(0, start - chunkStart);
        const sliceEnd = Math.min(value.byteLength, end - chunkStart + 1);
        controller.enqueue(sliceStart === 0 && sliceEnd === value.byteLength ? value : value.subarray(sliceStart, sliceEnd));
        if (chunkEnd >= end) {
          await reader.cancel();
          controller.close();
          return;
        }
        return;
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

/** Serves a static MP4 asset with Accept-Ranges and 206 Partial Content so browsers start fast and seek to any moment. */
async function serveMp4Asset(request: Request, env: Env): Promise<Response> {
  const asset = await env.ASSETS.fetch(new Request(request.url, { method: "GET" }));
  if (!asset.ok) return asset;

  const headers = new Headers(asset.headers);
  headers.set("Accept-Ranges", "bytes");
  const rangeHeader = request.headers.get("Range");

  const declaredLength = Number(headers.get("Content-Length"));
  const hasLength = Number.isSafeInteger(declaredLength) && declaredLength > 0;

  if (request.method === "HEAD") {
    if (hasLength) {
      await asset.body?.cancel();
      return new Response(null, { status: 200, headers });
    }
    const buf = await asset.arrayBuffer();
    headers.set("Content-Length", String(buf.byteLength));
    return new Response(null, { status: 200, headers });
  }

  if (!rangeHeader) {
    return new Response(asset.body, { status: 200, headers });
  }

  let total = declaredLength;
  let buffered: ArrayBuffer | null = null;
  if (!hasLength) {
    buffered = await asset.arrayBuffer();
    total = buffered.byteLength;
  }

  const parsed = parseByteRange(rangeHeader, total);
  if (!parsed) {
    await asset.body?.cancel();
    headers.set("Content-Range", `bytes */${total}`);
    headers.delete("Content-Length");
    return new Response(null, { status: 416, headers });
  }

  const length = parsed.end - parsed.start + 1;
  headers.set("Content-Range", `bytes ${parsed.start}-${parsed.end}/${total}`);
  headers.set("Content-Length", String(length));

  if (buffered) {
    return new Response(buffered.slice(parsed.start, parsed.end + 1), { status: 206, headers });
  }
  if (!asset.body) {
    return new Response(null, { status: 206, headers });
  }
  const stream = parsed.start === 0 && parsed.end === total - 1 ? asset.body : sliceStream(asset.body, parsed.start, parsed.end);
  return new Response(stream, { status: 206, headers });
}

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
    if (MP4_ASSET_PATH.test(url.pathname) && (request.method === "GET" || request.method === "HEAD")) {
      return serveMp4Asset(request, env);
    }
    if (FILE_PATH.test(url.pathname)) return new Response("Not found\n", { status: 404 });
    return env.ASSETS.fetch(new Request(new URL(STUDIO_PATH.test(url.pathname) ? "/studio/" : "/", url), request));
  },
};
