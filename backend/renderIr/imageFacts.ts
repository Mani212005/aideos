/**
 * File Description: Reads what the native renderer needs to know about a still image file from its bytes alone (no decoding): its
 * format (PNG or JPEG, the two the native image loader decodes), its pixel size, and whether Chrome would draw it differently from
 * its raw samples (an embedded colour profile or gamma that Chrome colour-manages, an EXIF orientation Chrome applies, an animated
 * PNG, a CMYK JPEG), which the native loader does not reproduce. Pure and browser-safe.
 * Inputs and outputs: an image file's bytes -> its format and size, or why it is not drawn natively.
 * Used by: backend/nativeRenderer.ts (probeImage), backend/renderIr/emitOverlayClips.ts (the reasons it reports).
 */

/** A still image file as the native renderer sees it, or the reason it is not drawn natively. */
export type ImageFacts =
  | { ok: true; format: "png" | "jpeg"; width: number; height: number }
  | { ok: false; reason: string };

/** Reads a big-endian unsigned 16-bit value. */
function u16be(b: Uint8Array, at: number): number {
  return (b[at] << 8) | b[at + 1];
}

/** Reads a big-endian unsigned 32-bit value. */
function u32be(b: Uint8Array, at: number): number {
  return ((b[at] << 24) >>> 0) + ((b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]);
}

/** The four-character code at an offset. */
function tag(b: Uint8Array, at: number, length = 4): string {
  return String.fromCharCode(...b.subarray(at, at + length));
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The PNG chunks that make Chrome draw other colours than the raw samples (a profile, a gamma or chromaticities) or animate it. */
const PNG_REFUSED_CHUNKS: Record<string, string> = {
  iCCP: "an embedded colour profile, which Chrome colour-manages",
  gAMA: "a gamma chunk, which Chrome colour-manages",
  cHRM: "chromaticities, which Chrome colour-manages",
  acTL: "animation (an APNG), which Chrome plays",
};

/** Reads a PNG's IHDR and walks its chunks for the ones Chrome would draw differently. */
function pngFacts(b: Uint8Array): ImageFacts {
  if (b.length < 33 || tag(b, 12) !== "IHDR") return { ok: false, reason: "it is not a readable PNG (no IHDR chunk)" };
  const width = u32be(b, 16), height = u32be(b, 20);
  const bitDepth = b[24];
  if (bitDepth > 8) return { ok: false, reason: `its ${bitDepth}-bit samples are not drawn natively (8-bit PNG only)` };
  for (let at = 8; at + 8 <= b.length;) {
    const length = u32be(b, at);
    const type = tag(b, at + 4);
    if (PNG_REFUSED_CHUNKS[type]) return { ok: false, reason: `it carries ${PNG_REFUSED_CHUNKS[type]}` };
    if (type === "IDAT" || type === "IEND") break;
    at += 12 + length;
  }
  if (!(width > 0 && height > 0)) return { ok: false, reason: "it has no pixel size" };
  return { ok: true, format: "png", width, height };
}

/** The EXIF orientation of an APP1 segment's TIFF block (1 when absent or unreadable). */
function exifOrientation(b: Uint8Array, start: number, end: number): number {
  if (end - start < 14 || tag(b, start, 4) !== "Exif") return 1;
  const tiff = start + 6;
  const little = tag(b, tiff, 2) === "II";
  const read16 = (at: number) => (little ? b[at] | (b[at + 1] << 8) : u16be(b, at));
  const read32 = (at: number) => (little ? (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16)) + ((b[at + 3] << 24) >>> 0) : u32be(b, at));
  const ifd = tiff + read32(tiff + 4);
  if (ifd + 2 > end) return 1;
  const count = read16(ifd);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) break;
    if (read16(entry) === 0x0112) return read16(entry + 8);
  }
  return 1;
}

/** Walks a JPEG's markers to its frame header, refusing a colour profile, an EXIF rotation or CMYK samples on the way. */
function jpegFacts(b: Uint8Array): ImageFacts {
  for (let at = 2; at + 4 <= b.length;) {
    if (b[at] !== 0xff) return { ok: false, reason: "it is not a readable JPEG (a marker is missing)" };
    const marker = b[at + 1];
    if (marker === 0xff) { at += 1; continue; }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { at += 2; continue; }
    const length = u16be(b, at + 2);
    const body = at + 4, end = at + 2 + length;
    if (marker === 0xe2 && tag(b, body, 11) === "ICC_PROFILE") return { ok: false, reason: "it carries an embedded colour profile, which Chrome colour-manages" };
    if (marker === 0xe1) {
      const orientation = exifOrientation(b, body, end);
      if (orientation !== 1) return { ok: false, reason: `its EXIF orientation ${orientation}, which Chrome applies, is not drawn natively` };
    }
    // A start-of-frame marker (C0 to CF but for the DHT, JPG and DAC markers) holds the size and the component count.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = u16be(b, body + 1), width = u16be(b, body + 3), components = b[body + 5];
      if (components !== 1 && components !== 3) return { ok: false, reason: `its ${components} colour components (CMYK) are not drawn natively` };
      if (!(width > 0 && height > 0)) return { ok: false, reason: "it has no pixel size" };
      return { ok: true, format: "jpeg", width, height };
    }
    if (marker === 0xda) break;
    at = end;
  }
  return { ok: false, reason: "it is not a readable JPEG (no frame header)" };
}

/** What the native renderer needs to know about an image file, read from its bytes. */
export function imageFacts(bytes: Uint8Array): ImageFacts {
  if (PNG_SIGNATURE.every((v, i) => bytes[i] === v)) return pngFacts(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpegFacts(bytes);
  return { ok: false, reason: "it is neither a PNG nor a JPEG, the formats the native renderer decodes" };
}
