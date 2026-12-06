/**
 * File Description: Reads the EXIF orientation of a JPEG (the tag a phone sets instead of turning the pixels) and names the ffmpeg filters that turn the picture upright, so an image master is always the picture as people see it.
 * Inputs and outputs: JPEG bytes -> an orientation number 1 to 8 (1 when there is none); an orientation -> an ffmpeg filter list.
 * Used by: backend/assets/master.ts.
 */

/** Reads the EXIF orientation (1 to 8) from the start of a JPEG file's bytes, or 1 when the file is not a JPEG or states none. */
export function jpegOrientation(bytes: Uint8Array): number {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 256 * 1024));
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return 1;
  let at = 2;
  while (at + 4 <= buf.length && buf[at] === 0xff) {
    const marker = buf[at + 1];
    if (marker === 0xda || marker === 0xd9) break;
    const length = buf.readUInt16BE(at + 2);
    if (length < 2) break;
    if (marker === 0xe1 && buf.toString("latin1", at + 4, at + 10) === "Exif\0\0") {
      return tiffOrientation(buf.subarray(at + 10, at + 2 + length));
    }
    at += 2 + length;
  }
  return 1;
}

// Reads the orientation tag (0x0112) from the first image directory of a TIFF block, or 1 when it is missing or malformed.
function tiffOrientation(tiff: Buffer): number {
  if (tiff.length < 8) return 1;
  const little = tiff.toString("latin1", 0, 2) === "II";
  if (!little && tiff.toString("latin1", 0, 2) !== "MM") return 1;
  const u16 = (offset: number) => (little ? tiff.readUInt16LE(offset) : tiff.readUInt16BE(offset));
  const u32 = (offset: number) => (little ? tiff.readUInt32LE(offset) : tiff.readUInt32BE(offset));
  const directory = u32(4);
  if (directory + 2 > tiff.length) return 1;
  const entries = u16(directory);
  for (let i = 0; i < entries; i++) {
    const entry = directory + 2 + i * 12;
    if (entry + 12 > tiff.length) return 1;
    if (u16(entry) === 0x0112) {
      const value = u16(entry + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

/** The ffmpeg filters that turn a picture with this EXIF orientation upright (none for 1). */
export function orientationFilters(orientation: number): string[] {
  switch (orientation) {
    case 2: return ["hflip"];
    case 3: return ["hflip", "vflip"];
    case 4: return ["vflip"];
    case 5: return ["transpose=0"];
    case 6: return ["transpose=1"];
    case 7: return ["transpose=3"];
    case 8: return ["transpose=2"];
    default: return [];
  }
}
