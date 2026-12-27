/**
 * File Description: Sample-domain biquad filters for voice booth analysis.
 * Inputs and outputs: Filter shape, cutoff, Q and sample rate -> coefficients. Mono PCM and coefficients -> filtered PCM.
 * Used by: speechPauses.ts, voiceContinuity.ts and voiceTone.ts.
 */

// Filters one channel with a single biquad section.
export function biquad(input: Float32Array, [b0, b1, b2, a1, a2]: number[]): Float32Array {
  const out = new Float32Array(input.length);
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  for (let i = 0; i < input.length; i++) {
    const x = input[i];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    [x2, x1, y2, y1] = [x1, x, y1, y];
    out[i] = y;
  }
  return out;
}

// Normalized band-pass, low-pass or high-pass section with the usual audio cookbook formulas.
export function section(kind: "band" | "low" | "high", hz: number, q: number, rate: number): number[] {
  const w = (2 * Math.PI * Math.min(hz, rate * 0.45)) / rate;
  const alpha = Math.sin(w) / (2 * q);
  const cos = Math.cos(w);
  const a0 = 1 + alpha;
  const b = kind === "band" ? [alpha, 0, -alpha]
    : kind === "low" ? [(1 - cos) / 2, 1 - cos, (1 - cos) / 2] : [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
  return [...b, -2 * cos, 1 - alpha].map((x) => x / a0);
}
