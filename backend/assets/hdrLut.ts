/**
 * File Description: Computes the colour table that turns an HDR picture into BT.709 SDR, for an ffmpeg without the zscale filter. It does the same steps as the zscale chain in master.ts: PQ or HLG to display light, BT.2020 to BT.709 primaries, hable tone mapping for a 1000 nit picture, BT.1886 gamma. ffmpeg applies the table with its built-in lut3d filter.
 * Inputs and outputs: an HDR transfer ("smpte2084" or "arib-std-b67") -> the text of a .cube table from BT.2020 R'G'B' to BT.709 R'G'B'; one HDR colour -> its SDR colour.
 * Used by: backend/assets/master.ts.
 */

/** The two HDR transfers a clip can carry, as ffprobe names them. */
export type HdrTransfer = "smpte2084" | "arib-std-b67";

type Rgb = [number, number, number];

/** Points along each side of the table: enough to stay within one 8-bit step of the exact maths. */
const TABLE_SIZE = 65;
/** Light level (nits) that counts as 1.0, and the brightest level kept, in that unit: what ffmpeg's tonemap filter assumes for a clip without light-level data. */
const REFERENCE_NITS = 100;
const PEAK = 10;
/** Linear BT.2020 to linear BT.709. */
const BT2020_TO_BT709: Rgb[] = [[1.660491, -0.587641, -0.07285], [-0.12455, 1.1329, -0.008349], [-0.018151, -0.100579, 1.11873]];

// Light in nits of one PQ (SMPTE ST 2084) signal value.
function pqNits(signal: number): number {
  const root = Math.max(signal, 0) ** (32 / 2523);
  return 10_000 * (Math.max(root - 3424 / 4096, 0) / (2413 / 128 - (2392 / 128) * root)) ** (16384 / 2610);
}

// Scene light (0 to 1) of one HLG (ARIB STD-B67) signal value.
function hlgScene(signal: number): number {
  return signal <= 0.5 ? (signal * signal) / 3 : (Math.exp((signal - 0.55991073) / 0.17883277) + 0.28466892) / 12;
}

// Display light in nits of an HDR signal colour; HLG gets the system gamma of a 1000 nit display.
function displayNits(transfer: HdrTransfer, signal: Rgb): Rgb {
  if (transfer === "smpte2084") return signal.map(pqNits) as Rgb;
  const scene = signal.map(hlgScene) as Rgb;
  const luma = 0.2627 * scene[0] + 0.678 * scene[1] + 0.0593 * scene[2];
  return scene.map((value) => 1000 * value * luma ** 0.2) as Rgb;
}

// The hable film curve ffmpeg's tonemap filter uses.
function hable(x: number): number {
  return (x * (0.15 * x + 0.05) + 0.004) / (x * (0.15 * x + 0.5) + 0.06) - 0.02 / 0.3;
}

/** The BT.709 signal colour (0 to 1) an HDR signal colour (BT.2020, 0 to 1) becomes. */
export function hdrToSdr(transfer: HdrTransfer, signal: Rgb): Rgb {
  const light = displayNits(transfer, signal);
  const linear = BT2020_TO_BT709.map((row) => (row[0] * light[0] + row[1] * light[1] + row[2] * light[2]) / REFERENCE_NITS);
  const brightest = Math.max(...linear, 1e-6);
  const gain = hable(brightest) / hable(PEAK) / brightest;
  return linear.map((value) => Math.min(1, Math.max(0, value * gain)) ** (1 / 2.4)) as Rgb;
}

/** The whole conversion as the text of a .cube table (red changes fastest, as the format asks). */
export function hdrToSdrCube(transfer: HdrTransfer): string {
  const lines = [`LUT_3D_SIZE ${TABLE_SIZE}`];
  const last = TABLE_SIZE - 1;
  for (let b = 0; b < TABLE_SIZE; b++) {
    for (let g = 0; g < TABLE_SIZE; g++) {
      for (let r = 0; r < TABLE_SIZE; r++) lines.push(hdrToSdr(transfer, [r / last, g / last, b / last]).map((value) => value.toFixed(6)).join(" "));
    }
  }
  return `${lines.join("\n")}\n`;
}
