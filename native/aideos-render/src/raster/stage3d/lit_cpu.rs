//! File Description: CPU rasterizer for the Three stage's opt-in lit look (Render IR `/13`), matching the Vulkan passes in `lit.rs` and `lit.wgsl` without requiring a GPU or Vulkan driver so Apple Silicon Macs and headless hosts preview and export lit stages identically.
//! Inputs and outputs: a loaded lit `Stage3dScene`, its `Prepared` frame geometry and the frame size -> a premultiplied RGBA8 `Layer` carrying tone-mapped cel geometry, soft self-shadows and translucent backdrop shadows.
//! Used by: crate::raster::stage3d (`Stage3dScene::render_layer`).

use std::f32::consts::PI;

use aideos_render_ir::types::Side;

use super::dots::window_depth;
use super::light::{LightFrame, Lit, PCF_HALF_TAPS};
use super::setup::{Prepared, Tri};
use super::{pack_linear, Layer, Shading, Stage3dScene, SUBPIXEL};

/// Tile edge in pixels, matching `tiles.rs`.
const TILE: i32 = 32;
/// Slope-scaled depth bias applied when rasterizing the shadow map, matching `lit.rs`.
const SHADOW_SLOPE_SCALE: f64 = 1.5;

/// Rasterized orthographic shadow map for one frame of a lit stage.
struct ShadowMap {
    width: u32,
    height: u32,
    rows: [[f32; 4]; 3],
    inv_size: [f32; 2],
    tap_step: f32,
    normal_offset: f32,
    depth_bias: f32,
    reach: i32,
    depth: Vec<f32>,
}

impl ShadowMap {
    /// Builds the frame's shadow map from all shadow-casting cel triangles (excluding ink hulls).
    fn build(scene: &Stage3dScene, lit: &Lit, prep: &Prepared) -> Option<Self> {
        let inputs = prep.lit.as_ref()?;
        let mut casters: Vec<[f32; 3]> = Vec::new();
        for (index, drawable) in scene.drawables.iter().enumerate() {
            let world = &inputs.world[index];
            if drawable.ink_width.is_some() || world.is_empty() {
                continue;
            }
            for &vertex in &scene.parts[drawable.part].indices {
                let at = vertex as usize * 3;
                casters.push([world[at], world[at + 1], world[at + 2]]);
            }
        }
        let frame = lit.light.fit(casters.iter().copied())?;
        let mut map = Self::empty(&frame, lit.light.softness > 0.0);
        for tri in casters.chunks_exact(3) {
            map.raster_caster(tri[0], tri[1], tri[2]);
        }
        Some(map)
    }

    /// Allocates a clear shadow depth buffer for `frame`.
    fn empty(frame: &LightFrame, soft: bool) -> Self {
        let (width, height) = frame.size;
        Self {
            width,
            height,
            rows: frame.rows,
            inv_size: [1.0 / width as f32, 1.0 / height as f32],
            tap_step: frame.tap_step,
            normal_offset: frame.normal_offset,
            depth_bias: frame.depth_bias,
            reach: if soft { PCF_HALF_TAPS as i32 } else { 0 },
            depth: vec![1.0; width as usize * height as usize],
        }
    }

    /// Projects a world point into light clip space (`[-1, 1]` x/y, `[0, 1]` depth).
    #[inline(always)]
    fn light_clip(&self, world: [f32; 3]) -> [f32; 3] {
        let dot_row =
            |row: [f32; 4]| row[0] * world[0] + row[1] * world[1] + row[2] * world[2] + row[3];
        [
            dot_row(self.rows[0]),
            dot_row(self.rows[1]),
            dot_row(self.rows[2]),
        ]
    }

    /// Rasterizes one caster triangle into the depth map (both faces, slope-biased).
    fn raster_caster(&mut self, p0: [f32; 3], p1: [f32; 3], p2: [f32; 3]) {
        let w = f64::from(self.width);
        let h = f64::from(self.height);
        let to_map = |p: [f32; 3]| {
            let c = self.light_clip(p);
            (
                (f64::from(c[0]) * 0.5 + 0.5) * w,
                (0.5 - f64::from(c[1]) * 0.5) * h,
                f64::from(c[2]),
            )
        };
        let (v0, mut v1, mut v2) = (to_map(p0), to_map(p1), to_map(p2));
        let mut area = (v1.0 - v0.0) * (v2.1 - v0.1) - (v1.1 - v0.1) * (v2.0 - v0.0);
        if area.abs() <= 1e-12 || !area.is_finite() {
            return;
        }
        if area < 0.0 {
            std::mem::swap(&mut v1, &mut v2);
            area = -area;
        }
        let inv_area = 1.0 / area;
        // Edge coefficients (a*x + b*y + c >= 0 inside for positive area).
        let (a0, b0, c0) = (v1.1 - v2.1, v2.0 - v1.0, v1.0 * v2.1 - v2.0 * v1.1);
        let (a1, b1, c1) = (v2.1 - v0.1, v0.0 - v2.0, v2.0 * v0.1 - v0.0 * v2.1);
        let (a2, b2, c2) = (v0.1 - v1.1, v1.0 - v0.0, v0.0 * v1.1 - v1.0 * v0.1);
        let dzdx = (a0 * v0.2 + a1 * v1.2 + a2 * v2.2) * inv_area;
        let dzdy = (b0 * v0.2 + b1 * v1.2 + b2 * v2.2) * inv_area;
        let slope_bias = SHADOW_SLOPE_SCALE * dzdx.abs().max(dzdy.abs());

        let min_x = (v0.0.min(v1.0).min(v2.0).floor() as i32).max(0);
        let max_x = (v0.0.max(v1.0).max(v2.0).floor() as i32).min(self.width as i32 - 1);
        let min_y = (v0.1.min(v1.1).min(v2.1).floor() as i32).max(0);
        let max_y = (v0.1.max(v1.1).max(v2.1).floor() as i32).min(self.height as i32 - 1);
        if min_x > max_x || min_y > max_y {
            return;
        }
        let stride = self.width as usize;
        for py in min_y..=max_y {
            let cy = f64::from(py) + 0.5;
            let cx0 = f64::from(min_x) + 0.5;
            let mut e0 = a0 * cx0 + b0 * cy + c0;
            let mut e1 = a1 * cx0 + b1 * cy + c1;
            let mut e2 = a2 * cx0 + b2 * cy + c2;
            let row = py as usize * stride;
            for px in min_x..=max_x {
                if e0 >= 0.0 && e1 >= 0.0 && e2 >= 0.0 {
                    let z = (e0 * v0.2 + e1 * v1.2 + e2 * v2.2) * inv_area + slope_bias;
                    if (0.0..=1.0).contains(&z) {
                        let z32 = z as f32;
                        let cell = &mut self.depth[row + px as usize];
                        if z32 < *cell {
                            *cell = z32;
                        }
                    }
                }
                e0 += a0;
                e1 += a1;
                e2 += a2;
            }
        }
    }

    /// Bilinear LessEqual depth comparison matching the WGSL `sampler_comparison` (ClampToEdge, Linear).
    #[inline(always)]
    fn sample_compare(&self, u: f32, v: f32, reference: f32) -> f32 {
        let w = self.width as i32;
        let h = self.height as i32;
        let fx = u.clamp(0.0, 1.0) * w as f32 - 0.5;
        let fy = v.clamp(0.0, 1.0) * h as f32 - 0.5;
        let x0 = fx.floor() as i32;
        let y0 = fy.floor() as i32;
        let tx = fx - x0 as f32;
        let ty = fy - y0 as f32;
        let ix0 = x0.clamp(0, w - 1) as usize;
        let ix1 = (x0 + 1).clamp(0, w - 1) as usize;
        let iy0 = y0.clamp(0, h - 1) as usize * self.width as usize;
        let iy1 = (y0 + 1).clamp(0, h - 1) as usize * self.width as usize;
        let cmp = |d: f32| if reference <= d { 1.0_f32 } else { 0.0_f32 };
        let c00 = cmp(self.depth[iy0 + ix0]);
        let c10 = cmp(self.depth[iy0 + ix1]);
        let c01 = cmp(self.depth[iy1 + ix0]);
        let c11 = cmp(self.depth[iy1 + ix1]);
        let top = c00 + (c10 - c00) * tx;
        let bot = c01 + (c11 - c01) * tx;
        top + (bot - top) * ty
    }

    /// PCF visibility from precomputed light UV and clip depth.
    #[inline(always)]
    fn visibility_uv(&self, uv_x: f32, uv_y: f32, clip_z: f32) -> f32 {
        if !(0.0..=1.0).contains(&uv_x) || !(0.0..=1.0).contains(&uv_y) {
            return 1.0;
        }
        let reference = (clip_z - self.depth_bias).min(1.0);
        let reach = self.reach;
        let step_x = self.inv_size[0] * self.tap_step;
        let step_y = self.inv_size[1] * self.tap_step;
        let mut sum = 0.0_f32;
        for j in -reach..=reach {
            let v = uv_y + j as f32 * step_y;
            for i in -reach..=reach {
                sum += self.sample_compare(uv_x + i as f32 * step_x, v, reference);
            }
        }
        let side = (2 * reach + 1) as f32;
        sum / (side * side)
    }

    /// Share of directional light reaching a world point, matching `lit.wgsl::visibility`.
    #[inline(always)]
    fn visibility(&self, world: [f32; 3], normal: [f32; 3]) -> f32 {
        let p = [
            world[0] + normal[0] * self.normal_offset,
            world[1] + normal[1] * self.normal_offset,
            world[2] + normal[2] * self.normal_offset,
        ];
        let clip = self.light_clip(p);
        self.visibility_uv(clip[0] * 0.5 + 0.5, 0.5 - clip[1] * 0.5, clip[2])
    }
}

/// Three's ACESFilmicToneMapping (RRT + ODT fit), matching `lit.wgsl::aces_filmic`.
#[inline(always)]
fn aces_filmic(value: [f32; 3], exposure: f32) -> [f32; 3] {
    let scale = exposure / 0.6;
    let x = [value[0] * scale, value[1] * scale, value[2] * scale];
    let v = [
        0.59719 * x[0] + 0.35458 * x[1] + 0.04823 * x[2],
        0.07600 * x[0] + 0.90834 * x[1] + 0.01566 * x[2],
        0.02840 * x[0] + 0.13383 * x[1] + 0.83777 * x[2],
    ];
    let mut r = [0.0_f32; 3];
    for c in 0..3 {
        let a = v[c] * (v[c] + 0.0245786) - 0.000090537;
        let b = v[c] * (0.983729 * v[c] + 0.432_951) + 0.238081;
        r[c] = a / b;
    }
    [
        (1.60475 * r[0] - 0.53108 * r[1] - 0.07367 * r[2]).clamp(0.0, 1.0),
        (-0.10208 * r[0] + 1.10813 * r[1] - 0.00605 * r[2]).clamp(0.0, 1.0),
        (-0.00327 * r[0] - 0.07276 * r[1] + 1.07602 * r[2]).clamp(0.0, 1.0),
    ]
}

/// Frame-level inputs shared across triangles while rasterizing a lit stage on CPU.
struct LitContext<'a> {
    scene: &'a Stage3dScene,
    lit: &'a Lit,
    shadow: Option<&'a ShadowMap>,
    prep: &'a Prepared,
}

/// One tile's top-left pixel origin and MSAA depth/colour sample buffers.
struct TileTarget<'a> {
    origin: (i32, i32),
    depth: &'a mut [f32],
    color: &'a mut [u32],
}

/// Shades one pixel of a lit triangle from its barycentric coordinates, matching `lit.wgsl::lit_fragment`.
fn shade_lit(ctx: &LitContext<'_>, t: &Tri, lam: [f32; 3]) -> u32 {
    let di = t.drawable as usize;
    let d = &ctx.scene.drawables[di];
    let color = match &d.shading {
        Shading::Flat { .. } => ctx.lit.diffuse[di],
        Shading::Toon { .. } => {
            let normals = &ctx.prep.normals[di];
            let mut n = [0.0_f32; 3];
            for k in 0..3 {
                n[k] = lam[0] * normals[t.v[0] as usize * 3 + k]
                    + lam[1] * normals[t.v[1] as usize * 3 + k]
                    + lam[2] * normals[t.v[2] as usize * 3 + k];
            }
            let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt().max(1e-12);
            let mut normal = [n[0] / len, n[1] / len, n[2] / len];
            if d.side == Side::Back || (d.side == Side::Double && !t.front) {
                normal = [-normal[0], -normal[1], -normal[2]];
            }
            let l = ctx.scene.light_dir;
            let cosine = normal[0] * l[0] + normal[1] * l[1] + normal[2] * l[2];
            let count = ctx.lit.ramp.len();
            let band = (((cosine * 0.5 + 0.5) * count as f32).floor() as i32)
                .clamp(0, count as i32 - 1) as usize;
            let ramp = ctx.lit.ramp[band];
            let vis = match (ctx.shadow, ctx.prep.lit.as_ref()) {
                (Some(map), Some(inputs)) => {
                    let world_verts = &inputs.world[di];
                    let mut world = [0.0_f32; 3];
                    for k in 0..3 {
                        world[k] = lam[0] * world_verts[t.v[0] as usize * 3 + k]
                            + lam[1] * world_verts[t.v[1] as usize * 3 + k]
                            + lam[2] * world_verts[t.v[2] as usize * 3 + k];
                    }
                    map.visibility(world, normal)
                }
                _ => 1.0,
            };
            let shade = 1.0 - ctx.lit.light.strength as f32 * (1.0 - vis);
            let diff = ctx.lit.diffuse[di];
            [
                diff[0] * (ramp * shade * ctx.lit.direct[0] + ctx.lit.ambient[0]) / PI,
                diff[1] * (ramp * shade * ctx.lit.direct[1] + ctx.lit.ambient[1]) / PI,
                diff[2] * (ramp * shade * ctx.lit.direct[2] + ctx.lit.ambient[2]) / PI,
            ]
        }
    };
    pack_linear(aces_filmic(color, ctx.lit.exposure))
}

/// Rasterizes one lit triangle into one tile's MSAA sample buffers.
fn raster_lit_triangle(ctx: &LitContext<'_>, t: &Tri, tile: &mut TileTarget<'_>) {
    let samples = ctx.scene.samples;
    let count = samples.len();
    let (x0, x1) = (t.x0.max(tile.origin.0), t.x1.min(tile.origin.0 + TILE - 1));
    let (y0, y1) = (t.y0.max(tile.origin.1), t.y1.min(tile.origin.1 + TILE - 1));
    let step = [t.a[0] * SUBPIXEL, t.a[1] * SUBPIXEL, t.a[2] * SUBPIXEL];
    for py in y0..=y1 {
        let mut e = [[0i64; 3]; 4];
        for (s, &(sx, sy)) in samples.iter().enumerate() {
            let (px, py_fixed) = (i64::from(x0) * SUBPIXEL + sx, i64::from(py) * SUBPIXEL + sy);
            for (i, v) in e[s].iter_mut().enumerate() {
                *v = t.a[i] * px + t.b[i] * py_fixed + t.c[i];
            }
        }
        for px in x0..=x1 {
            let mut mask = 0u32;
            for (s, es) in e.iter().take(count).enumerate() {
                if (es[0] | es[1] | es[2]) >= 0 {
                    mask |= 1 << s;
                }
            }
            if mask != 0 {
                let base = (((py - tile.origin.1) * TILE + (px - tile.origin.0)) as usize) * count;
                let mut pass = 0u32;
                let mut zs = [0f32; 4];
                for s in 0..count {
                    if mask >> s & 1 == 0 {
                        continue;
                    }
                    let w0 = (e[s][0] + t.off[0]) as f64;
                    let w1 = (e[s][1] + t.off[1]) as f64;
                    let w2 = (e[s][2] + t.off[2]) as f64;
                    let z = (w0 * t.z[0] + w1 * t.z[1] + w2 * t.z[2]) * t.inv_area;
                    if !(0.0..=1.0).contains(&z) {
                        continue;
                    }
                    let zt = (z + t.bias).clamp(0.0, 1.0) as f32;
                    if zt <= tile.depth[base + s] {
                        pass |= 1 << s;
                        zs[s] = zt;
                    }
                }
                if pass != 0 {
                    let (cx, cy) = (
                        i64::from(px) * SUBPIXEL + SUBPIXEL / 2,
                        i64::from(py) * SUBPIXEL + SUBPIXEL / 2,
                    );
                    let mut lam = [0f32; 3];
                    for (i, v) in lam.iter_mut().enumerate() {
                        *v = ((t.a[i] * cx + t.b[i] * cy + t.c[i] + t.off[i]) as f64 * t.inv_area)
                            as f32;
                    }
                    let rgba = shade_lit(ctx, t, lam);
                    for (s, &z) in zs.iter().enumerate().take(count) {
                        if pass >> s & 1 == 1 {
                            tile.depth[base + s] = z;
                            tile.color[base + s] = rgba;
                        }
                    }
                }
            }
            for es in e.iter_mut().take(count) {
                for (v, st) in es.iter_mut().zip(step) {
                    *v += st;
                }
            }
        }
    }
}

/// Affine map from frame pixel `(px, py)` to shadow-map `(u, v, clip_z)` on the backdrop plane `z = catcher_z`.
struct CatcherMap {
    /// Light `(u, v, clip_z)` at `(0.5, 0.5)`.
    origin: [f64; 3],
    /// Change per +1 pixel in x.
    dx: [f64; 3],
    /// Change per +1 pixel in y.
    dy: [f64; 3],
    /// Window depth of the backdrop plane.
    catcher_depth: f32,
}

impl CatcherMap {
    /// Builds the affine pixel-to-light map from the frame's four backdrop corners.
    fn new(
        scene: &Stage3dScene,
        lit: &Lit,
        shadow: &ShadowMap,
        corners: &[[f64; 2]; 4],
        width: u32,
        height: u32,
    ) -> Self {
        let eval_world = |wx: f64, wy: f64| {
            let clip = shadow.light_clip([wx as f32, wy as f32, lit.catcher_z as f32]);
            [
                f64::from(clip[0]) * 0.5 + 0.5,
                0.5 - f64::from(clip[1]) * 0.5,
                f64::from(clip[2]),
            ]
        };
        let tl = eval_world(corners[0][0], corners[0][1]);
        let tr = eval_world(corners[1][0], corners[1][1]);
        let bl = eval_world(corners[2][0], corners[2][1]);
        let inv_w = 1.0 / f64::from(width);
        let inv_h = 1.0 / f64::from(height);
        let dx = [
            (tr[0] - tl[0]) * inv_w,
            (tr[1] - tl[1]) * inv_w,
            (tr[2] - tl[2]) * inv_w,
        ];
        let dy = [
            (bl[0] - tl[0]) * inv_h,
            (bl[1] - tl[1]) * inv_h,
            (bl[2] - tl[2]) * inv_h,
        ];
        let origin = [
            tl[0] + 0.5 * (dx[0] + dy[0]),
            tl[1] + 0.5 * (dx[1] + dy[1]),
            tl[2] + 0.5 * (dx[2] + dy[2]),
        ];
        Self {
            origin,
            dx,
            dy,
            catcher_depth: window_depth(&scene.camera, lit.catcher_z) as f32,
        }
    }

    /// Evaluates light `(u, v, clip_z)` at integer pixel `(px, py)`.
    #[inline(always)]
    fn at(&self, px: i32, py: i32) -> [f64; 3] {
        let x = f64::from(px);
        let y = f64::from(py);
        [
            self.origin[0] + x * self.dx[0] + y * self.dy[0],
            self.origin[1] + x * self.dx[1] + y * self.dy[1],
            self.origin[2] + x * self.dx[2] + y * self.dy[2],
        ]
    }

    /// True when the tile's corners on the backdrop plane can overlap the shadow map's `[0, 1]^2` UV box.
    fn tile_overlaps(&self, tx: i32, ty: i32, width: i32, height: i32) -> bool {
        let x0 = tx * TILE;
        let y0 = ty * TILE;
        let x1 = (x0 + TILE - 1).min(width - 1);
        let y1 = (y0 + TILE - 1).min(height - 1);
        let mut min_u = f64::INFINITY;
        let mut max_u = f64::NEG_INFINITY;
        let mut min_v = f64::INFINITY;
        let mut max_v = f64::NEG_INFINITY;
        for (px, py) in [(x0, y0), (x1, y0), (x0, y1), (x1, y1)] {
            let p = self.at(px, py);
            min_u = min_u.min(p[0]);
            max_u = max_u.max(p[0]);
            min_v = min_v.min(p[1]);
            max_v = max_v.max(p[1]);
        }
        max_u >= 0.0 && min_u <= 1.0 && max_v >= 0.0 && min_v <= 1.0
    }
}

/// Draws a lit Three stage frame on CPU into a premultiplied RGBA8 layer covering all touched tiles.
pub(crate) fn draw(
    scene: &Stage3dScene,
    lit: &Lit,
    prep: &Prepared,
    width: u32,
    height: u32,
) -> Option<Layer> {
    let shadow = ShadowMap::build(scene, lit, prep);
    let catcher = match (&shadow, prep.lit.as_ref()) {
        (Some(map), Some(inputs)) if lit.light.strength > 0.0 => Some(CatcherMap::new(
            scene,
            lit,
            map,
            &inputs.corners,
            width,
            height,
        )),
        _ => None,
    };
    let w = width as i32;
    let h = height as i32;
    let all_tx = (w + TILE - 1) / TILE;
    let all_ty = (h + TILE - 1) / TILE;

    // Find tiles touched by triangles or by the backdrop shadow catcher.
    let mut tx0 = i32::MAX;
    let mut ty0 = i32::MAX;
    let mut tx1 = i32::MIN;
    let mut ty1 = i32::MIN;
    for t in &prep.tris {
        tx0 = tx0.min(t.x0 / TILE);
        ty0 = ty0.min(t.y0 / TILE);
        tx1 = tx1.max(t.x1 / TILE);
        ty1 = ty1.max(t.y1 / TILE);
    }
    let mut catcher_tiles = vec![false; (all_tx * all_ty) as usize];
    if let Some(cm) = &catcher {
        for ty in 0..all_ty {
            for tx in 0..all_tx {
                if cm.tile_overlaps(tx, ty, w, h) {
                    catcher_tiles[(ty * all_tx + tx) as usize] = true;
                    tx0 = tx0.min(tx);
                    ty0 = ty0.min(ty);
                    tx1 = tx1.max(tx);
                    ty1 = ty1.max(ty);
                }
            }
        }
    }
    if tx0 > tx1 || ty0 > ty1 {
        return None;
    }

    let bx0 = tx0 * TILE;
    let by0 = ty0 * TILE;
    let bx1 = ((tx1 + 1) * TILE - 1).min(w - 1);
    let by1 = ((ty1 + 1) * TILE - 1).min(h - 1);
    let tiles_w = (tx1 - tx0 + 1) as usize;
    let tiles_h = (ty1 - ty0 + 1) as usize;
    let mut bins: Vec<Vec<u32>> = vec![Vec::new(); tiles_w * tiles_h];
    for (i, t) in prep.tris.iter().enumerate() {
        for ty in t.y0 / TILE..=t.y1 / TILE {
            for tx in t.x0 / TILE..=t.x1 / TILE {
                bins[(ty - ty0) as usize * tiles_w + (tx - tx0) as usize].push(i as u32);
            }
        }
    }

    let (lw, lh) = ((bx1 - bx0 + 1) as usize, (by1 - by0 + 1) as usize);
    let mut rgba = vec![0u8; lw * lh * 4];
    let count = scene.samples.len();
    let mut depth = vec![1.0_f32; (TILE * TILE) as usize * count];
    let mut color = vec![0u32; (TILE * TILE) as usize * count];
    let strength = lit.light.strength as f32;

    let ctx = LitContext {
        scene,
        lit,
        shadow: shadow.as_ref(),
        prep,
    };

    for ty in ty0..=ty1 {
        for tx in tx0..=tx1 {
            let slot = (ty - ty0) as usize * tiles_w + (tx - tx0) as usize;
            let list = &bins[slot];
            let has_catcher = catcher_tiles[(ty * all_tx + tx) as usize];
            if list.is_empty() && !has_catcher {
                continue;
            }
            let origin = (tx * TILE, ty * TILE);
            depth.fill(1.0);
            color.fill(0);
            {
                let mut target = TileTarget {
                    origin,
                    depth: &mut depth,
                    color: &mut color,
                };
                for &i in list {
                    raster_lit_triangle(&ctx, &prep.tris[i as usize], &mut target);
                }
            }
            if has_catcher {
                if let (Some(map), Some(cm)) = (&shadow, &catcher) {
                    let max_ly = (by1 - origin.1 + 1).min(TILE);
                    let max_lx = (bx1 - origin.0 + 1).min(TILE);
                    for ly in 0..max_ly {
                        let py = origin.1 + ly;
                        let mut p = cm.at(origin.0, py);
                        for lx in 0..max_lx {
                            let base = ((ly * TILE + lx) as usize) * count;
                            let mut any_behind = false;
                            for s in 0..count {
                                if cm.catcher_depth <= depth[base + s] {
                                    any_behind = true;
                                    break;
                                }
                            }
                            if any_behind {
                                let vis = map.visibility_uv(p[0] as f32, p[1] as f32, p[2] as f32);
                                let alpha = strength * (1.0 - vis);
                                if alpha > 0.0 {
                                    let a_u8 = (alpha.clamp(0.0, 1.0) * 255.0).round() as u32;
                                    if a_u8 > 0 {
                                        let shadow_px = a_u8 << 24;
                                        for s in 0..count {
                                            if cm.catcher_depth <= depth[base + s] {
                                                color[base + s] = shadow_px;
                                            }
                                        }
                                    }
                                }
                            }
                            p[0] += cm.dx[0];
                            p[1] += cm.dx[1];
                            p[2] += cm.dx[2];
                        }
                    }
                }
            }
            for ly in 0..TILE {
                let py = origin.1 + ly;
                if py < by0 || py > by1 {
                    continue;
                }
                for lx in 0..TILE {
                    let px = origin.0 + lx;
                    if px < bx0 || px > bx1 {
                        continue;
                    }
                    let base = ((ly * TILE + lx) as usize) * count;
                    let mut sum = [0u32; 4];
                    for s in 0..count {
                        let c = color[base + s];
                        for (k, acc) in sum.iter_mut().enumerate() {
                            *acc += (c >> (8 * k)) & 0xff;
                        }
                    }
                    let out = ((py - by0) as usize * lw + (px - bx0) as usize) * 4;
                    for k in 0..4 {
                        rgba[out + k] = ((sum[k] + count as u32 / 2) / count as u32) as u8;
                    }
                }
            }
        }
    }

    Some(Layer {
        x: bx0,
        y: by0,
        width: lw as u32,
        height: lh as u32,
        rgba,
    })
}
