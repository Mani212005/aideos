/**
 * File Description: An in-memory S3-compatible object store double with asynchronous existence checks, streamed downloads and conditional creation by content key.
 * Inputs and outputs: digests, bytes and small test files -> stored objects and read streams.
 * Used by: backend/farm/farm.test.ts.
 */

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { MissingBlobError, type ObjectStore, type PutResult } from "../farm/contentStore";
import type { Digest } from "../farm/taskSpec";

/** Creates a shared object store with no paths mounted on the workers. */
export function createS3ObjectStoreDouble() {
  const objects = new Map<string, Buffer>();

  /** Uses the same content-addressed key layout as the local store. */
  const key = (digest: Digest): string => `objects/${digest.slice(0, 2)}/${digest}`;

  /** Stores one immutable value with the semantics of a conditional object put. */
  async function putBytes(bytes: Uint8Array | string): Promise<PutResult> {
    const body = Buffer.from(bytes);
    const digest = createHash("sha256").update(body).digest("hex");
    const existed = objects.has(key(digest));
    if (!existed) objects.set(key(digest), body);
    return { digest, size: body.length, existed };
  }

  return {
    putBytes,

    /** Uploads a test file. */
    async putFile(file: string): Promise<PutResult> {
      return putBytes(await readFile(file));
    },

    /** Models a HEAD request. */
    async has(digest: Digest): Promise<boolean> {
      return objects.has(key(digest));
    },

    /** Models a GET request with a fresh stream for each reader. */
    async readStream(digest: Digest): Promise<Readable> {
      const body = objects.get(key(digest));
      if (!body) throw new MissingBlobError(digest);
      return Readable.from([Buffer.from(body)]);
    },

    /** Simulates an object removed by the storage operator. */
    deleteObject(digest: Digest): boolean {
      return objects.delete(key(digest));
    },
  } satisfies ObjectStore & { deleteObject(digest: Digest): boolean };
}
