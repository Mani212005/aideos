/**
 * File Description: Tiny Cloudflare Worker that permanently redirects www.aideos.dev to https://aideos.dev, keeping the path and query string.
 * Inputs and outputs: any request to www.aideos.dev -> 301 redirect to https://aideos.dev with the same pathname and search.
 * Used by: deploy/wrangler.www.jsonc (wrangler deploy --config deploy/wrangler.www.jsonc) and scripts/cloudflare_workers.test.ts.
 */

export default {
  fetch(request: Request): Response {
    const url = new URL(request.url);
    return Response.redirect(`https://aideos.dev${url.pathname}${url.search}`, 301);
  },
};
