/**
 * File Description: Pure TypeScript 3D math, transform stack, and packed binary frame builder for the Cinema optical stage.
 * Inputs and outputs: Director-authored 3D boxes, cameras, manifest camera moves, and 2D screen overlays -> packed binary frame packets and screen rect metadata.
 * Used by: backend/cinema/runner.ts, backend/preview/cinemaPreview.ts, backend/cinema/craft/metalStage.ts, backend/cinema/craft/softwareStage.ts, backend/cinema/scenes/cartridgeSwap.ts.
 */

/** 3D vector tuple [x, y, z]. */
export type Vec3 = readonly [number, number, number];

/** 3x3 row-major rotation/basis matrix stored as 9 numbers. */
export type Mat3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

/** Normalized RGB color [r, g, b] in [0, 1]. */
export type Rgb = readonly [number, number, number];

/** Rectangular region inside the texture atlas (pixels). */
export interface AtlasRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Packed texture atlas index mapping string keys to pixel rectangles. */
export interface AtlasMeta {
  width: number;
  height: number;
  entries: Record<string, AtlasRect>;
}

/** Screen-space rectangle in virtual reference pixels (top-left origin). */
export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Camera and optical post-processing parameters for one frame. */
export interface CameraOptions {
  bg?: Rgb;
  zoom?: number;
  rx?: number;
  ry?: number;
  rz?: number;
  cx?: number;
  cy?: number;
  dist?: number;
  dof?: number;
  focus?: number;
  glow?: number;
  cutFlash?: number;
  timeSec?: number;
  /** Soft cast shadows from the key lamp: 0 (default) is off, 1 removes all direct light inside a full shadow. Software stage only for now. */
  shadow?: number;
  /** Apparent size of the key lamp as penumbra width per unit of occluder distance (0 gives hard shadows). */
  lampSize?: number;
}

/** Options for adding a 3D box instance. */
export interface BoxOptions {
  tex?: string;
  rot?: Mat3;
  shine?: number;
  /** Lightens the four side walls toward white, like the paler core of cut card (0 to 1, default 0). Software stage only for now. */
  edgeLift?: number;
}

/** Options for adding a 2D screen-space overlay quad. */
export interface LayerOptions {
  key?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color: Rgb;
  angle?: number;
  alpha?: number;
}

/** Options for placing aspect-preserving text from the atlas. */
export interface TextOptions {
  x?: number;
  y: number;
  h?: number;
  maxWidth?: number;
  color?: Rgb;
  angle?: number;
  alpha?: number;
}

/** Options for placing an animated headline + optional monospace eyebrow. */
export interface HeadlineOptions {
  subKey?: string;
  color?: Rgb;
  y?: number;
  h?: number;
  maxWidth?: number;
  age: number;
}

/** Options for placing a burned-in phrase caption with matte backdrop. */
export interface CaptionOptions {
  y?: number;
  maxHeight?: number;
  maxWidth?: number;
  x?: number;
  padX?: number;
  padY?: number;
  bgColor?: Rgb;
  textColor?: Rgb;
  age: number;
}

/** Binary packet and metadata produced by CinemaStageBuilder for one frame. */
export interface PackedFrame {
  frameIndex: number;
  boxCount: number;
  overlayCount: number;
  /** Complete wire packet: int32[2] counts + float32[24] params + float32[24*boxes] + float32[24*overlays]. */
  buffer: Buffer;
  /** Resolved screen-space caption rectangle when a caption was drawn on this frame. */
  captionRect: ScreenRect | null;
  /** Optional focal subject bounds hint for HUD overlap verification. */
  focalRect: ScreenRect | null;
}

/**
 * Manifest camera move applied on top of the scene's own camera at pack time (structurally equal to
 * CameraMoveState in backend/cinema/camera.ts; kept local so scene modules bundle with this file alone).
 */
export interface StageCameraMove {
  zoom: number;
  panX: number;
  panY: number;
}

/** 3x3 identity matrix. */
export const IDENTITY_MAT3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** Zero 3D vector. */
export const ZERO_VEC3: Vec3 = [0, 0, 0];

// Linearly interpolates between a and b by t.
export function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

// Clamps a number to [0, 1].
export function sat(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

// Hermite smoothstep easing over [0, 1].
export function smoothstep(t: number): number {
  const q = sat(t);
  return q * q * (3 - 2 * q);
}

// Exponential mechanical latch ease-out over [0, 1].
export function snap(t: number): number {
  return 1 - Math.pow(2, -9 * sat(t));
}

// Deterministic pseudo-random scalar in [0, 1) from integer grid coordinates.
export function detRand(x: number, y: number): number {
  const raw = Math.sin(x * 45.2 + y * 9.7 + 12.5) * 3453.92;
  return raw - Math.floor(raw);
}

// Builds a 3x3 Z-Y-X Euler rotation matrix matching the Metal stage basis convention.
export function rotXYZ(rx = 0, ry = 0, rz = 0): Mat3 {
  const a = Math.cos(rx);
  const b = Math.sin(rx);
  const c = Math.cos(ry);
  const d = Math.sin(ry);
  const e = Math.cos(rz);
  const f = Math.sin(rz);
  return [
    e * c, e * d * b - f * a, e * d * a + f * b,
    f * c, f * d * b + e * a, f * d * a - e * b,
    -d,    c * b,             c * a,
  ];
}

// Multiplies two 3x3 row-major matrices (A * B).
export function mat3Mul(a: Mat3, b: Mat3): Mat3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

// Multiplies a 3x3 row-major matrix by a 3D column vector (M * v).
export function mat3Vec(m: Mat3, v: Vec3): [number, number, number] {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

// Scales an RGB color by a scalar factor.
export function scaleRgb(rgb: Rgb, k: number): [number, number, number] {
  return [rgb[0] * k, rgb[1] * k, rgb[2] * k];
}

// Computes the exact screen-space bounding rectangle of an atlas caption box in virtual coordinates.
export function computeCaptionRect(
  atlas: AtlasMeta,
  key: string,
  options: {
    x?: number;
    y?: number;
    maxHeight?: number;
    maxWidth?: number;
    padX?: number;
    padY?: number;
  } = {},
): ScreenRect {
  const entry = atlas.entries[key];
  if (!entry) {
    throw new Error(`Caption atlas key "${key}" not found.`);
  }
  const cx = options.x ?? 540;
  const cy = options.y ?? 1110;
  const maxHeight = options.maxHeight ?? 50;
  const maxWidth = options.maxWidth ?? 720;
  const padX = options.padX ?? 64;
  const padY = options.padY ?? 40;
  const aspect = entry.w / Math.max(1, entry.h);
  const textH = Math.min(maxHeight, maxWidth / aspect);
  const textW = textH * aspect;
  const boxW = textW + padX;
  const boxH = textH + padY;
  return {
    x: Math.round(cx - boxW / 2),
    y: Math.round(cy - boxH / 2),
    width: Math.round(boxW),
    height: Math.round(boxH),
  };
}

/** Ergonomic per-frame builder emitting packed 3D box instances and 2D screen overlays for Metal or software rendering. */
export class CinemaStageBuilder {
  private readonly atlas: AtlasMeta;
  readonly refWidth: number;
  readonly refHeight: number;
  private readonly frameIndex: number;
  private currentRot: Mat3;
  private currentTrans: [number, number, number];
  private readonly params: Float32Array;
  private readonly boxes: number[];
  private readonly overlays: number[];
  private captionRect: ScreenRect | null;
  private focalRect: ScreenRect | null;
  private cameraMove: StageCameraMove;

  // Initializes a clean frame stage bound to an atlas and virtual resolution (default 1080x1920).
  constructor(atlas: AtlasMeta, frameIndex: number, refWidth = 1080, refHeight = 1920) {
    this.atlas = atlas;
    this.frameIndex = frameIndex;
    this.refWidth = refWidth;
    this.refHeight = refHeight;
    this.currentRot = IDENTITY_MAT3;
    this.currentTrans = [0, 0, 0];
    this.params = new Float32Array(24);
    this.boxes = [];
    this.overlays = [];
    this.captionRect = null;
    this.focalRect = null;
    this.cameraMove = { zoom: 1, panX: 0, panY: 0 };
    this.cam({});
  }

  // Configures the camera pose, perspective zoom, backdrop color, DOF focus plane, and cut flash.
  cam(opts: CameraOptions): void {
    const bg: Rgb = opts.bg ?? [0.052, 0.055, 0.068];
    const zoom = opts.zoom ?? 1;
    const rx = opts.rx ?? 0;
    const ry = opts.ry ?? 0;
    const rz = opts.rz ?? 0;
    const cx = opts.cx ?? this.refWidth * 0.5;
    const cy = opts.cy ?? this.refHeight * 0.427;
    const dist = opts.dist ?? 10;
    const dof = opts.dof ?? 2;
    const focus = opts.focus ?? 0;
    const glow = opts.glow ?? 0.065;
    const cutFlash = opts.cutFlash ?? 0;
    const timeSec = opts.timeSec ?? 0;
    const shadow = Math.max(0, Math.min(1, opts.shadow ?? 0));
    const lampSize = Math.max(0, opts.lampSize ?? 0.05);

    this.currentRot = rotXYZ(rx, ry, rz);
    this.currentTrans = [0, 0, 0];

    const halfW = this.refWidth * 0.5;
    const halfH = this.refHeight * 0.5;

    // c[0]: dist, focalScale, offsetX, offsetY
    this.params[0] = dist;
    this.params[1] = 4.45 * zoom;
    this.params[2] = (cx - halfW) / halfW;
    this.params[3] = (cy - halfH) / halfW;
    // c[1]: bgTop rgb, glow
    this.params[4] = bg[0] * 1.08;
    this.params[5] = bg[1] * 1.08;
    this.params[6] = bg[2] * 1.08;
    this.params[7] = glow;
    // c[2]: bgBottom rgb, unused
    this.params[8] = bg[0] * 0.72;
    this.params[9] = bg[1] * 0.72;
    this.params[10] = bg[2] * 0.72;
    this.params[11] = 0;
    // c[3]: timeSec, focusDist, dofStrength, cutFlash
    this.params[12] = timeSec;
    this.params[13] = dist - focus;
    this.params[14] = dof;
    this.params[15] = cutFlash;
    // c[4]: atlasWidth, atlasHeight, refWidth, refHeight
    this.params[16] = this.atlas.width;
    this.params[17] = this.atlas.height;
    this.params[18] = this.refWidth;
    this.params[19] = this.refHeight;
    // c[5]: key-lamp shadow strength, lamp size, reserved, reserved
    this.params[20] = shadow;
    this.params[21] = shadow > 0 ? lampSize : 0;
    this.params[22] = 0;
    this.params[23] = 0;
  }

  // Runs a drawing callback inside a nested local-to-world transform frame and restores the parent transform afterward.
  withTransform(pos: Vec3, rot: Mat3, fn: () => void): void {
    const prevRot = this.currentRot;
    const prevTrans: [number, number, number] = [this.currentTrans[0], this.currentTrans[1], this.currentTrans[2]];
    const delta = mat3Vec(prevRot, pos);
    this.currentTrans = [prevTrans[0] + delta[0], prevTrans[1] + delta[1], prevTrans[2] + delta[2]];
    this.currentRot = mat3Mul(prevRot, rot);
    try {
      fn();
    } finally {
      this.currentRot = prevRot;
      this.currentTrans = prevTrans;
    }
  }

  // Emits a single beveled 3D box instance with optional atlas-printed front face.
  box(pos: Vec3, dims: Vec3, color: Rgb, opts: BoxOptions = {}): void {
    const r = opts.rot ?? IDENTITY_MAT3;
    const shine = opts.shine ?? 0.65;
    const edgeLift = Math.max(0, Math.min(1, opts.edgeLift ?? 0));
    const worldPos = mat3Vec(this.currentRot, pos);
    const px = worldPos[0] + this.currentTrans[0];
    const py = worldPos[1] + this.currentTrans[1];
    const pz = worldPos[2] + this.currentTrans[2];

    const basis = mat3Mul(this.currentRot, r);
    const hx = dims[0] * 0.5;
    const hy = dims[1] * 0.5;
    const hz = dims[2] * 0.5;

    // Columns of basis scaled by half-extents (matches swapaxes(M@r,-1,-2) * d * 0.5 in prototype).
    const xAxis0 = basis[0] * hx;
    const xAxis1 = basis[3] * hx;
    const xAxis2 = basis[6] * hx;
    const yAxis0 = basis[1] * hy;
    const yAxis1 = basis[4] * hy;
    const yAxis2 = basis[7] * hy;
    const zAxis0 = basis[2] * hz;
    const zAxis1 = basis[5] * hz;
    const zAxis2 = basis[8] * hz;

    let uvx = 0;
    let uvy = 0;
    let uvw = 0;
    let uvh = 0;
    if (opts.tex) {
      const entry = this.atlas.entries[opts.tex];
      if (!entry) {
        throw new Error(`Box texture key "${opts.tex}" not found in atlas.`);
      }
      uvx = entry.x;
      uvy = entry.y;
      uvw = entry.w;
      uvh = entry.h;
    }

    this.boxes.push(
      px, py, pz, edgeLift,
      xAxis0, xAxis1, xAxis2, 0,
      yAxis0, yAxis1, yAxis2, 0,
      zAxis0, zAxis1, zAxis2, 0,
      color[0], color[1], color[2], shine,
      uvx, uvy, uvw, uvh,
    );
  }

  // Emits an industrial slotted machine screw at local coordinates (x, y, z).
  screw(x: number, y: number, z: number, size = 0.11, silver: Rgb = [0.65, 0.71, 0.78], ink: Rgb = [0.052, 0.055, 0.068]): void {
    this.box([x, y, z], [size, size, 0.034], silver, { rot: rotXYZ(0, 0, 0.78), shine: 0.9 });
    this.box([x, y, z + 0.019], [size * 0.84, size * 0.17, 0.01], ink, { rot: rotXYZ(0, 0, 0.39), shine: 0.3 });
  }

  // Emits a crisp unblurred 2D screen-space quad or atlas print.
  layer(opts: LayerOptions): void {
    const alpha = opts.alpha ?? 1;
    if (alpha <= 0 || Math.min(opts.w, opts.h) < 0.2) return;
    const angle = opts.angle ?? 0;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);

    let uvx = 0;
    let uvy = 0;
    let uvw = 0;
    let uvh = 0;
    if (opts.key) {
      const entry = this.atlas.entries[opts.key];
      if (!entry) {
        throw new Error(`Overlay atlas key "${opts.key}" not found in atlas.`);
      }
      uvx = entry.x;
      uvy = entry.y;
      uvw = entry.w;
      uvh = entry.h;
    }

    this.overlays.push(
      opts.x, opts.y, opts.w, opts.h,
      ca, sa, 0, 0,
      -sa, ca, 0, 0,
      0, 0, 0, 0,
      opts.color[0], opts.color[1], opts.color[2], alpha,
      uvx, uvy, uvw, uvh,
    );
  }

  // Places aspect-preserving lettering from the atlas centered at (x, y).
  text(key: string, opts: TextOptions): ScreenRect {
    const entry = this.atlas.entries[key];
    if (!entry) {
      throw new Error(`Text atlas key "${key}" not found in atlas.`);
    }
    const aspect = entry.w / Math.max(1, entry.h);
    const maxW = opts.maxWidth ?? 820;
    const h = Math.min(opts.h ?? 100, maxW / aspect);
    const w = h * aspect;
    const x = opts.x ?? this.refWidth * 0.5;
    const y = opts.y;
    this.layer({
      key,
      x,
      y,
      w,
      h,
      color: opts.color ?? [0.99, 0.939, 0.813],
      angle: opts.angle ?? 0,
      alpha: opts.alpha ?? 1,
    });
    return {
      x: Math.round(x - w / 2),
      y: Math.round(y - h / 2),
      width: Math.round(w),
      height: Math.round(h),
    };
  }

  // Places an animated Swiss poster headline with optional monospace eyebrow.
  headline(key: string, opts: HeadlineOptions): void {
    const v = snap(opts.age / 0.42);
    const color = opts.color ?? [0.99, 0.939, 0.813];
    const y = opts.y ?? 285;
    const h = opts.h ?? 126;
    const maxWidth = opts.maxWidth ?? 800;
    if (opts.subKey) {
      this.text(opts.subKey, {
        y: y - h * 0.5 - 44 + 16 * (1 - v),
        h: 32,
        maxWidth: 780,
        color,
        alpha: v,
      });
    }
    this.text(key, {
      y: y + 54 * (1 - v),
      h: h * (1.08 - 0.08 * v),
      maxWidth,
      color,
      alpha: 0.2 + 0.8 * v,
    });
  }

  // Places a HUD-safe phrase caption with dark pill matte and records its exact bounding rect.
  caption(key: string, opts: CaptionOptions): ScreenRect {
    const rect = computeCaptionRect(this.atlas, key, {
      x: opts.x,
      y: opts.y,
      maxHeight: opts.maxHeight,
      maxWidth: opts.maxWidth,
      padX: opts.padX,
      padY: opts.padY,
    });
    const rise = 11 * (1 - snap(opts.age / 0.22));
    const cx = rect.x + rect.width * 0.5;
    const cy = rect.y + rect.height * 0.5 + rise;
    const bgColor = opts.bgColor ?? [0.052, 0.055, 0.068];
    const textColor = opts.textColor ?? [0.99, 0.939, 0.813];

    this.layer({
      x: cx,
      y: cy,
      w: rect.width,
      h: rect.height,
      color: bgColor,
      alpha: 0.94,
    });
    this.text(key, {
      x: cx,
      y: cy,
      h: opts.maxHeight ?? 50,
      maxWidth: opts.maxWidth ?? 720,
      color: textColor,
      alpha: 1,
    });
    this.captionRect = rect;
    return rect;
  }

  // Records the shot's primary focal subject region in virtual reference pixels for HUD safety verification.
  setFocalRect(rect: ScreenRect): void {
    this.focalRect = rect;
  }

  // Sets the manifest camera move (push, pull or pan) the renderer applies over the scene's camera for this frame.
  setCameraMove(move: StageCameraMove): void {
    if (!Number.isFinite(move.zoom) || move.zoom <= 0 || !Number.isFinite(move.panX) || !Number.isFinite(move.panY)) {
      throw new Error(`Invalid camera move state zoom=${move.zoom} panX=${move.panX} panY=${move.panY}`);
    }
    this.cameraMove = { zoom: move.zoom, panX: move.panX, panY: move.panY };
  }

  // Returns the camera params with the manifest move applied: zoom scales about the projection centre and pan shifts it.
  private movedParams(): Float32Array {
    const { zoom, panX, panY } = this.cameraMove;
    if (zoom === 1 && panX === 0 && panY === 0) return this.params;
    const halfW = this.refWidth * 0.5;
    const moved = new Float32Array(this.params);
    moved[1] = this.params[1] * zoom;
    moved[2] = this.params[2] + panX / halfW;
    moved[3] = this.params[3] + panY / halfW;
    return moved;
  }

  // Maps the scene's focal rect through the camera move so HUD checks see where the subject really lands on screen.
  private movedFocalRect(): ScreenRect | null {
    const rect = this.focalRect;
    const { zoom, panX, panY } = this.cameraMove;
    if (!rect || (zoom === 1 && panX === 0 && panY === 0)) return rect;
    const halfW = this.refWidth * 0.5;
    const halfH = this.refHeight * 0.5;
    const centerX = halfW + this.params[2] * halfW;
    const centerY = halfH + this.params[3] * halfW;
    const x0 = centerX + (rect.x - centerX) * zoom + panX;
    const y0 = centerY + (rect.y - centerY) * zoom + panY;
    return { x: Math.round(x0), y: Math.round(y0), width: Math.round(rect.width * zoom), height: Math.round(rect.height * zoom) };
  }

  // Packs the frame into the exact binary layout expected by stage.mm and softwareStage.ts.
  pack(): PackedFrame {
    const boxCount = this.boxes.length / 24;
    const overlayCount = this.overlays.length / 24;
    const totalBytes = 8 + 96 + (boxCount + overlayCount) * 96;
    const buffer = Buffer.allocUnsafe(totalBytes);

    buffer.writeInt32LE(boxCount, 0);
    buffer.writeInt32LE(overlayCount, 4);

    const floatView = new Float32Array(buffer.buffer, buffer.byteOffset + 8, 24 + this.boxes.length + this.overlays.length);
    floatView.set(this.movedParams(), 0);
    if (this.boxes.length > 0) {
      floatView.set(this.boxes, 24);
    }
    if (this.overlays.length > 0) {
      floatView.set(this.overlays, 24 + this.boxes.length);
    }

    return {
      frameIndex: this.frameIndex,
      boxCount,
      overlayCount,
      buffer,
      captionRect: this.captionRect,
      focalRect: this.movedFocalRect(),
    };
  }
}
