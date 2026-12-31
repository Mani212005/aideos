/**
 * File Description: Local Studio endpoints for channel brand facts and logos.
 * Inputs and outputs: Same-origin requests to JSON or a decoded PNG.
 * Used by: Studio server.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import sharp from "sharp";
import { isLocalStudioPage, isOwnerClick } from "../studioApiGuard";
import { readBody, sendJson } from "../server/http";
import { BrandConflict, createBrand, editBrand, listBrands, readBrand, readLogo } from "./brands";

const limit = 2 * 1024 * 1024;

async function logoBytes(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new RangeError();
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  const type = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (type === "image/svg+xml") {
    const svg = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
    // Only geometric shapes and literal paint. No CSS, references, entities or processing instructions.
    const markup = svg.replace(/xmlns=["']http:\/\/www\.w3\.org\/2000\/svg["']/, "");
    const unsupported = /<(?!\/?(?:svg|g|path|rect|circle|ellipse|polygon|polyline|line|title|desc)(?:\s|\/?>))/i;
    const active = /[&\\!?:]|\b(?:on\w+|href|style|src|base)\s*=|url\s*\(/i;
    if (!/^<svg[\s>]/.test(svg) || bytes.includes(0) || unsupported.test(markup) || active.test(markup)) throw new Error();
  } else if (!(type === "image/png" && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) &&
    !(type === "image/webp" && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP")) throw new Error();
  return sharp(bytes, { limitInputPixels: 16_000_000 }).resize(2048, 2048, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
}

async function respond(req: IncomingMessage, res: ServerResponse, slug?: string, logo?: string) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET") {
    if (!isLocalStudioPage(req) || req.headers["sec-fetch-site"] !== "same-origin") return sendJson(res, 403, { error: "Open local Studio." });
    if (slug && logo) {
      const bytes = readLogo(slug);
      if (!bytes) return sendJson(res, 404, { error: "No logo." });
      res.setHeader("Content-Security-Policy", "default-src 'none'");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Type", "image/png");
      res.end(bytes);
      return;
    }
    return sendJson(res, 200, slug ? readBrand(slug) : listBrands());
  }
  if (!isOwnerClick(req)) return sendJson(res, 403, { error: "Save from local Studio." });
  if (req.method === "POST" && logo) {
    const bytes = await logoBytes(req);
    return sendJson(res, 200, editBrand({ slug, revision: req.headers["if-match"] }, bytes));
  }
  if (!slug && req.method === "POST") return sendJson(res, 201, createBrand(await readBody(req)));
  if (!slug && req.method === "PUT") return sendJson(res, 200, editBrand(await readBody(req)));
  sendJson(res, 405, { error: "Unsupported method." });
}

export function handleBrandRoute(req: IncomingMessage, res: ServerResponse, url: string) {
  const match = /^\/api\/brands(?:\/([a-z0-9-]+)(\/logo)?)?$/.exec(url);
  if (!match) return false;
  void respond(req, res, match[1], match[2]).catch((error) => {
    if (error instanceof BrandConflict) return sendJson(res, 409, { error: error.message });
    if (error instanceof RangeError) return sendJson(res, 413, { error: "Choose a logo under 2 MB." });
    sendJson(res, 400, { error: "Could not read the brand or logo." });
  });
  return true;
}
