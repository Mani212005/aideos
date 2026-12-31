/**
 * File Description: The streamed studio upload of a user asset. The request body (the raw bytes of one file, not base64 in JSON) is written straight to a temporary file inside the film package while it is counted, refused as soon as it passes the 2 GB per-file limit (or when the announced length already does), then handed to the asset store, which moves it in as the write-once original. Memory stays flat whatever the size, and the studio server keeps answering while the master is built.
 * Inputs and outputs: a request body stream, the film package, the file name and the announced length -> the asset record (or an AssetRefusal that names the reason; the temporary file is removed).
 * Used by: backend/server/routes/assets.ts (POST /api/assets/upload), the upload tests.
 */

import fs from "node:fs";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AssetRefusal, ASSET_LIMITS, checkFileBytes, formatBytes, type AssetLimits } from "./limits";
import { freeDiskBytes } from "../farm/resources";
import { acceptedExtension, addAsset, assetsDir, type AddAssetResult } from "./store";

/** What the studio route passes in. */
export interface ReceiveUploadOptions {
  pkg: string;
  signal?: AbortSignal;
  videoCopies?: number;
  /** The file name the browser sent (decides the extension; recorded as the original name). */
  filename: string;
  /** The Content-Length the request announced, when it did. */
  declaredBytes?: number;
  limits?: AssetLimits;
  freeBytes?: (dir: string) => number;
}

/** Streams one uploaded file into the film package as an asset. Refuses an unsupported name, an announced or actual size over the limit and a full disk before or while reading; removes its temporary file whatever happens. */
export async function receiveAssetUpload(body: AsyncIterable<Buffer | string>, options: ReceiveUploadOptions): Promise<AddAssetResult> {
  const limits = options.limits ?? ASSET_LIMITS;
  const freeBytes = options.freeBytes ?? freeDiskBytes;
  const { extension } = acceptedExtension(options.filename);
  if (options.declaredBytes !== undefined) checkFileBytes(options.declaredBytes, limits);
  const root = assetsDir(options.pkg);
  fs.mkdirSync(root, { recursive: true });
  const free = freeBytes(root);
  const announced = options.declaredBytes ?? 0;
  if (free < announced + limits.diskReserveBytes) {
    throw new AssetRefusal("disk-full", `not enough free disk for this upload: ${formatBytes(announced)} plus ${formatBytes(limits.diskReserveBytes)} kept free are needed and ${formatBytes(free)} is free`);
  }
  const incoming = fs.mkdtempSync(path.join(root, ".incoming-upload-"));
  const file = path.join(incoming, `upload.${extension}`);
  let received = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      if (received > limits.maxFileBytes) callback(new AssetRefusal("too-large", `the upload passed the ${formatBytes(limits.maxFileBytes)} limit per file`));
      else callback(null, chunk);
    },
  });
  try {
    await pipeline(body as AsyncIterable<Buffer>, counter, fs.createWriteStream(file, { flags: "wx" }), { signal: options.signal });
    if (received === 0) throw new AssetRefusal("empty", `${options.filename} arrived empty`);
    return await addAsset(options.pkg, file, { limits, freeBytes, signal: options.signal, videoCopies: options.videoCopies, consume: true, originalName: options.filename, addedBy: "studio" });
  } finally {
    fs.rmSync(incoming, { recursive: true, force: true });
  }
}
