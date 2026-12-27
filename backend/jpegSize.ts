/**
 * File Description: Reads the pixel size of a JPEG from its frame header without decoding it. Strict: fill bytes and standalone markers are skipped, a truncated segment or a scan before any frame header gives null.
 * Inputs and outputs: the bytes of a file -> its width and height, or null when they are not a JPEG with a readable frame header.
 * Used by: backend/mcp/takeTools.ts, backend/assets/previews.ts.
 */

/** Reads width and height from a JPEG's SOF marker, or null when the bytes are not a JPEG or the header cannot be read. */
export function jpegSize(bytes: Buffer): { width: number; height: number } | null {
  const size = bytes.length;
  if (size < 2 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset < size) {
    if (bytes[offset] !== 0xff) return null;
    // Skip fill 0xFF bytes before the marker code.
    let code = 0xff;
    while (code === 0xff && offset + 1 < size) {
      offset += 1;
      code = bytes[offset];
    }
    offset += 1;
    if (code === 0xd9 || code === 0xda) return null; // EOI or SOS before SOF
    if (code === 0x01 || (code >= 0xd0 && code <= 0xd7)) continue; // standalone markers
    if (offset + 2 > size) return null;
    const segmentLen = bytes.readUInt16BE(offset);
    if (segmentLen < 2 || offset + segmentLen > size) return null;
    // SOF0-SOF15 except DHT (C4), JPG (C8), DAC (CC).
    if (code >= 0xc0 && code <= 0xcf && code !== 0xc4 && code !== 0xc8 && code !== 0xcc) {
      if (offset + 7 > size) return null;
      return { height: bytes.readUInt16BE(offset + 3), width: bytes.readUInt16BE(offset + 5) };
    }
    offset += segmentLen;
  }
  return null;
}
