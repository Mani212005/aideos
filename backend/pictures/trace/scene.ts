/**
 * File Description: Check the scene functions and camera before starting Metal.
 * Inputs and outputs: Film-local source and JSON to a Metal namespace and bounded numeric uniforms.
 * Used by: the picture command and Studio drawing tool.
 */
import { z } from "zod";

export const MAX_SCENE_BYTES = 64 * 1024;
const coordinate = z.number().min(-10_000).max(10_000);
const point = z.tuple([coordinate, coordinate, coordinate]);
const positive = z.number().min(0.001).max(10_000);
const camera = z.strictObject({
  eye: point, target: point, aspect: z.enum(["16:9", "9:16"]).default("16:9"),
  lens: positive.min(0.2).max(20).default(2.4), roll: coordinate.default(0),
  aperture: z.number().min(0).max(5).default(0.06), focus: positive.optional(),
  exposure: positive.max(10).default(1), grain: z.number().min(0).max(0.08).default(0.012),
  glow: z.number().min(0).max(0.5).default(0.1), fog: z.number().min(0).max(1).default(0),
  samples: z.int().min(1).max(96).default(32), bounces: z.int().min(1).max(8).default(5),
  unit: positive.max(100).default(1), far: positive.default(100),
  steps: z.int().min(1).max(384).default(220), stride: positive.max(1).default(0.85),
  lights: z.int().min(1).max(32).default(1), params: z.array(coordinate).max(16).default([]),
  alpha: z.boolean().default(false), only: z.tuple([coordinate, positive]).optional(),
});

export function parseCamera(input: unknown, draft: boolean) {
  const parsed = camera.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`Invalid camera at ${issue.path.join(".") || "root"}. ${issue.message}`);
  }
  const c = parsed.data;
  const [x, y, z] = c.eye.map((v, i) => v - c.target[i]);
  if (Math.hypot(z, x * Math.cos(c.roll) - y * Math.sin(c.roll)) < 0.001)
    throw new Error("Move the eye sideways. The camera cannot look along its up axis or sit at its target.");
  if (c.only && c.only[0] >= c.only[1]) throw new Error("Give an increasing range of material IDs for the layer.");
  const [w, h] = c.aspect === "16:9" ? [1920, 1080] : [1080, 1920];
  const scale = draft ? 4 : 1;
  const samples = draft ? Math.min(c.samples, 6) : c.samples;
  const alpha = c.alpha || !!c.only;
  const p = new Array<number>(16).fill(0);
  p.splice(0, c.params.length, ...c.params);
  // float4 rows in transport.metal. Row 9 selects a half-open material range.
  const uniforms = [
    w, h, scale, 0, 0, 0, 0, 0, ...c.eye, c.lens, ...c.target, c.roll,
    c.aperture, c.focus ?? 0, c.exposure, c.fog, c.bounces, Number(alpha), 12, 2.2,
    ...p.slice(0, 12), ...(c.only ?? [0, 0]), 0, 0,
    c.unit, c.far, c.steps, c.stride, c.lights, 0, 0, 0, ...p.slice(12),
  ];
  return { ...c, width: w / scale, height: h / scale, samples, alpha, uniforms };
}

export type Camera = ReturnType<typeof parseCamera>;

// Reject spelling variants before the Metal preprocessor runs. Keep comments out of the compiler
// altogether, preserving line numbers for its diagnostics. Only the trusted tail can bind resources.
export function sceneFunctions(source: string): string {
  if (Buffer.byteLength(source) > MAX_SCENE_BYTES) throw new Error("Scene too large. Use at most 64 KiB of Metal source.");
  if (/[\\#]|%:|\?\?/.test(source)) throw new Error("Scene directives, includes and line splices are not allowed.");
  const code = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, " "));
  if (/[^\t\n\r -~]|["'`@[\]]|<:|:>|<%|%>|\/\*/.test(code))
    throw new Error("Use plain Metal functions without strings, attributes, arrays or file access.");
  if (/__|_aideos|\b(?:kernel|vertex|fragment|device|constant|threadgroup|threadgroup_imageblock|texture\w*|atomic\w*|asm|template|namespace|using|operator|reinterpret_cast|goto|while|do|_Pragma)\b/.test(code))
    throw new Error("Use value-only Metal scene functions. Kernels, buffers and unbounded loops are forbidden.");
  const checked = countedLoops(code);
  let depth = 0;
  for (const char of code) {
    if (char === "{") depth++;
    if (char === "}" && --depth < 0) break;
  }
  if (depth !== 0) throw new Error("The scene has unmatched braces.");
  for (const name of ["map", "mat", "sky", "light"]) {
    if (!new RegExp(`\\b${name}\\s*\\(`).test(code)) throw new Error(`The scene needs a ${name} function. See the beacon example.`);
  }
  // The sampler is visible only through picture(uv) in the material function.
  const material = checked.replace(/\bmat\s*\(/g, "mat(texture2d<float> _aideosAtlas, ")
    .replace(/\bpicture\s*\(/g, "samplePicture(_aideosAtlas, ");
  return `namespace scene {\n#line 1 "scene.metal"\n${material}\n}\n`;
}

// Use an inaccessible induction variable and expose a const copy. Neither pointer aliasing nor a
// helper that receives the scene's counter can change the number of iterations the GPU runs.
function countedLoops(code: string) {
  const header = /^for\s*\(\s*int\s+([a-zA-Z]\w*)\s*=\s*(-?\d{1,6})\s*;\s*\1\s*(<=?)\s*(-?\d{1,6})\s*;\s*\1\s*(?:\+\+|\+=\s*(\d{1,6}))\s*\)\s*\{/;
  const tokens = /\bfor\b|[{}]/g;
  const stack = [1];
  let out = "", last = 0;
  for (let token = tokens.exec(code); token; token = tokens.exec(code)) {
    if (token[0] === "}") { stack.pop(); continue; }
    const parents = stack.at(-1) ?? 1;
    if (token[0] === "{") { stack.push(parents); continue; }
    const match = header.exec(code.slice(token.index));
    if (!match) throw new Error("Use a counted loop like for (int i = 0; i < 4; i++) { ... } with literal limits.");
    const [loop, name, from, comparison, to, increment = "1"] = match;
    const step = Number(increment);
    const count = Math.ceil((Number(to) - Number(from) + Number(comparison === "<=")) / step);
    if (!step || count < 1 || count > 64 || count * parents > 256)
      throw new Error("Use 1 to 64 rounds per loop and at most 256 nested iterations.");
    const end = token.index + loop.length;
    let depth = 1, cursor = end;
    while (cursor < code.length && depth) {
      const ch = code[cursor++];
      if (ch === "{") depth++;
      if (ch === "}") depth--;
    }
    const writes = new RegExp(`(?:\\+\\+|--)\\s*\\b${name}\\b|\\b${name}\\s*(?:\\+\\+|--|[+*/%&|^-]?=(?!=)|<<=|>>=)`);
    if (writes.test(code.slice(end, cursor))) throw new Error("Do not change a loop counter in its body.");
    stack.push(parents * count);
    const counter = "_aideosIndex" + token.index;
    out += code.slice(last, token.index) + `for(int ${counter}=0; ${counter}<${count}; ${counter}++){ const int ${name}=${Number(from)}+${counter}*${step};`;
    last = tokens.lastIndex = end;
  }
  return out + code.slice(last);
}
