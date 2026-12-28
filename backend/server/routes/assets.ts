/**
 * File Description: The Studio's asset routes: streamed upload of one user video or image into a film package, the asset list, the switch for preview sheets, background tagging and the faces consent note.
 * Inputs and outputs: Incoming HTTP requests under /api/assets/ -> JSON replies, or false when the request is not one of these.
 * Used by: backend/server/studioServer.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { AssetRefusal, type AssetRefusalCode } from "../../assets/limits";
import { writablePackageDir } from "../../assets/package";
import { PREVIEWS_NOTICE, readPreviewSetting, writePreviewSetting } from "../../assets/previewSetting";
import { recordFacesConsent } from "../../assets/rights";
import { listAssets } from "../../assets/store";
import { startTagJob, tagJobsOf } from "../../assets/tagJobs";
import { receiveAssetUpload } from "../../assets/upload";
import { readBody, sendJson } from "../http";

/** The HTTP status of an asset intake refusal: too large 413, no room 507, a name or file of the wrong kind 415, a missing film or asset 404, a clash 409, anything else 422. */
function assetRefusalStatus(code: AssetRefusalCode): number {
  switch (code) {
    case 'too-large':
      return 413;
    case 'disk-full':
    case 'package-full':
      return 507;
    case 'unsupported-type':
      return 415;
    case 'bad-package':
    case 'unknown-asset':
      return 404;
    case 'conflict':
      return 409;
    default:
      return 422;
  }
}

/** Answers one asset request and returns true, or returns false when the request is for another handler. */
export function handleAssetsRoute(req: IncomingMessage, res: ServerResponse, url: string): boolean {
  // Handle POST /api/assets/upload?film=<slug>&filename=<name> (a streamed upload of one user video or image into the film package's assets/)
  if (url === '/api/assets/upload' && req.method === 'POST') {
    const qs = new URL(req.url ?? '/', 'http://localhost').searchParams;
    void (async () => {
      try {
        const pkg = writablePackageDir(qs.get('film') ?? '');
        const declared = Number(req.headers['content-length']);
        const result = await receiveAssetUpload(req, { pkg, filename: qs.get('filename') ?? '', declaredBytes: Number.isFinite(declared) ? declared : undefined });
        // Tagging starts in the background: local scene cuts always; Google Gemini descriptions only after the owner turns previews on.
        const job = result.record.retired ? null : startTagJob(pkg, qs.get('film') ?? '', result.record.id);
        sendJson(res, result.created ? 201 : 200, { ok: true, created: result.created, asset: result.record, tagging: job });
      } catch (err) {
        if (err instanceof AssetRefusal) {
          res.setHeader('Connection', 'close');
          sendJson(res, assetRefusalStatus(err.code), { error: err.message, code: err.code });
        } else {
          sendJson(res, 500, { error: String(err) });
        }
      }
    })();
    return true;
  }

  // Handle GET /api/assets/list?film=<slug>[&all=1] (the asset cards of a film: records only, no media)
  if (url === '/api/assets/list' && req.method === 'GET') {
    try {
      const qs = new URL(req.url ?? '/', 'http://localhost').searchParams;
      const film = qs.get('film') ?? '';
      const listed = listAssets(writablePackageDir(film), { includeRetired: qs.get('all') === '1' });
      sendJson(res, 200, { ok: true, assets: listed.assets, problems: listed.problems, tagging: tagJobsOf(film), previews: { ...readPreviewSetting(), notice: PREVIEWS_NOTICE } });
    } catch (err) {
      if (err instanceof AssetRefusal) sendJson(res, assetRefusalStatus(err.code), { error: err.message, code: err.code });
      else sendJson(res, 500, { error: String(err) });
    }
    return true;
  }

  // Handle POST /api/assets/previews (the switch for sending clip preview sheets to Google; body {allowed: boolean})
  if (url === '/api/assets/previews' && req.method === 'POST') {
    void readBody(req).then((body: unknown) => {
      const allowed = (body as { allowed?: unknown } | null)?.allowed;
      if (typeof allowed !== 'boolean') {
        sendJson(res, 400, { error: 'allowed must be true or false' });
        return;
      }
      sendJson(res, 200, { ok: true, previews: { ...writePreviewSetting(allowed, 'studio'), notice: PREVIEWS_NOTICE } });
    }).catch((err) => sendJson(res, 500, { error: String(err) }));
    return true;
  }

  // Handle POST /api/assets/tag?film=<slug>&id=<assetId>[&retry=1] (start tagging one asset in the background; the list shows its state)
  if (url === '/api/assets/tag' && req.method === 'POST') {
    try {
      const qs = new URL(req.url ?? '/', 'http://localhost').searchParams;
      const film = qs.get('film') ?? '';
      const pkg = writablePackageDir(film);
      const id = qs.get('id') ?? '';
      if (!listAssets(pkg).assets.some((asset) => asset.id === id)) throw new AssetRefusal('unknown-asset', `this film has no asset ${id} in use`);
      sendJson(res, 202, { ok: true, tagging: startTagJob(pkg, film, id, { retry: qs.get('retry') === '1' }) });
    } catch (err) {
      if (err instanceof AssetRefusal) sendJson(res, assetRefusalStatus(err.code), { error: err.message, code: err.code });
      else sendJson(res, 500, { error: String(err) });
    }
    return true;
  }

  // Handle POST /api/assets/consent?film=<slug>&id=<assetId> {note} (the consent note an asset whose previews show faces needs before use)
  if (url === '/api/assets/consent' && req.method === 'POST') {
    const qs = new URL(req.url ?? '/', 'http://localhost').searchParams;
    void readBody(req).then((body: unknown) => {
      const note = (body as { note?: unknown } | null)?.note;
      const record = recordFacesConsent(writablePackageDir(qs.get('film') ?? ''), qs.get('id') ?? '', typeof note === 'string' ? note : '', undefined);
      sendJson(res, 200, { ok: true, asset: record });
    }).catch((err) => {
      if (err instanceof AssetRefusal) sendJson(res, assetRefusalStatus(err.code), { error: err.message, code: err.code });
      else sendJson(res, 500, { error: String(err) });
    });
    return true;
  }

  return false;
}
