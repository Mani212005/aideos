//! File Description: The Three stage's opt-in lit look (Render IR `/13` `lit`) as a reusable engine feature, independent of any rasterizer: `ShadowLight` is one directional light that casts soft shadows, and `ShadowLight::fit` turns the world points of whatever casts shadows in a frame into a `LightFrame`, the orthographic light frustum (three affine rows from world to light clip space), the shadow map's size in texels and the filter step and biases a shader needs for percentage-closer soft shadows. `Lit` is the loaded look of one stage: the light, the backdrop plane its shadows fall on, the tone map exposure and the linear light and material colours the lit shader reads. The Vulkan stage (`lit.rs`, `lit.wgsl`) draws it; the CPU stage refuses a lit stage by name.
//! Inputs and outputs: the node's `lit` block, its lights, toon ramp and drawables -> a `Lit`; a light and the casters' world points of one frame -> a `LightFrame`, or None when nothing casts.
//! Used by: crate::raster::stage3d (loads the look), crate::raster::stage3d::lit (the Vulkan lit passes). Another stage that wants soft cast shadows from one lamp builds a `ShadowLight` and calls `fit` the same way.

use aideos_render_ir::types::{LitToneMapping, StageLit};

/// The largest shadow map side, in texels.
pub const MAX_SHADOW_MAP: u32 = 2048;
/// The soft shadow filter is a (2 * PCF_HALF_TAPS + 1) square of bilinear depth comparisons spanning the penumbra radius.
pub const PCF_HALF_TAPS: u32 = 3;
/// Bounds are padded and snapped outward to multiples of this many stage units, so a moving cast keeps one frustum for many frames and the shadow edge does not shimmer.
const SNAP: f64 = 32.0;
/// Extra stage units around the casters, beyond the penumbra, so the filter never reads past the map's edge.
const PAD: f64 = 8.0;

/// One directional light that casts soft shadows.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ShadowLight {
    /// Unit direction toward the light, in world space.
    pub toward: [f64; 3],
    /// Penumbra radius in stage units: 0 is a hard edge.
    pub softness: f64,
    /// How much of the light a fully shadowed point loses (0 to 1).
    pub strength: f64,
}

/// The light's view of one frame: what a shadow pass rasterizes into and what a lit shader samples.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LightFrame {
    /// World point to light clip space, one affine row per axis (`dot([x, y, z, 1], row)`): x and y in -1 to 1 across the map, z in 0 (nearest the light) to 1.
    pub rows: [[f32; 4]; 3],
    /// Shadow map width and height in texels.
    pub size: (u32, u32),
    /// Stage units per texel (the same along both map axes).
    pub texel: f64,
    /// The filter's tap spacing in texels, so its taps span exactly the penumbra radius (0 for a hard shadow).
    pub tap_step: f32,
    /// How far a receiving point is pushed along its normal before the lookup, in stage units (keeps a lit surface from shadowing itself).
    pub normal_offset: f32,
    /// What is subtracted from a receiver's light depth before the comparison.
    pub depth_bias: f32,
}

impl ShadowLight {
    /// Builds a light from a direction toward it, refusing a direction with no length and out-of-range settings.
    pub fn new(toward: [f64; 3], softness: f64, strength: f64) -> Result<ShadowLight, String> {
        let len = (toward[0] * toward[0] + toward[1] * toward[1] + toward[2] * toward[2]).sqrt();
        if !(len > 0.0 && len.is_finite()) {
            return Err("the shadow light has no direction".into());
        }
        if !(softness.is_finite() && softness >= 0.0) {
            return Err(format!("a shadow softness of {softness} is not a length"));
        }
        if !(0.0..=1.0).contains(&strength) {
            return Err(format!("a shadow strength of {strength} is outside 0 to 1"));
        }
        Ok(ShadowLight {
            toward: [toward[0] / len, toward[1] / len, toward[2] / len],
            softness,
            strength,
        })
    }

    /// The light's right and up axes: an orthonormal frame around the direction toward it.
    fn basis(&self) -> ([f64; 3], [f64; 3]) {
        let l = self.toward;
        // World up unless the light is nearly overhead, then world z.
        let hint = if l[1].abs() > 0.99 {
            [0.0, 0.0, 1.0]
        } else {
            [0.0, 1.0, 0.0]
        };
        let right = normalize(cross(hint, l));
        let up = cross(l, right);
        (right, up)
    }

    /// Fits the light's orthographic frustum around the casters' world points; None when there are none.
    pub fn fit(&self, points: impl IntoIterator<Item = [f32; 3]>) -> Option<LightFrame> {
        let (right, up) = self.basis();
        let l = self.toward;
        let mut lo = [f64::INFINITY; 3];
        let mut hi = [f64::NEG_INFINITY; 3];
        for p in points {
            let p = [f64::from(p[0]), f64::from(p[1]), f64::from(p[2])];
            for (k, axis) in [right, up, l].iter().enumerate() {
                let v = dot(p, *axis);
                lo[k] = lo[k].min(v);
                hi[k] = hi[k].max(v);
            }
        }
        if !(lo.iter().chain(hi.iter()).all(|v| v.is_finite())) {
            return None;
        }
        let pad = PAD + 2.0 * self.softness;
        for k in 0..3 {
            lo[k] = ((lo[k] - pad) / SNAP).floor() * SNAP;
            hi[k] = ((hi[k] + pad) / SNAP).ceil() * SNAP;
        }
        let (span_x, span_y) = (hi[0] - lo[0], hi[1] - lo[1]);
        // The finest texel the map size allows, made coarser where the penumbra is wide: the filter then spans at most a few texels, so its taps blend smoothly.
        let texel = (span_x.max(span_y) / f64::from(MAX_SHADOW_MAP))
            .max(self.softness / f64::from(PCF_HALF_TAPS))
            .max(1e-3);
        let size = (
            ((span_x / texel).ceil() as u32).clamp(1, MAX_SHADOW_MAP),
            ((span_y / texel).ceil() as u32).clamp(1, MAX_SHADOW_MAP),
        );
        let (width, height) = (f64::from(size.0) * texel, f64::from(size.1) * texel);
        let depth = (hi[2] - lo[2]).max(1e-3);
        let row = |axis: [f64; 3], scale: f64, offset: f64| -> [f32; 4] {
            [
                (axis[0] * scale) as f32,
                (axis[1] * scale) as f32,
                (axis[2] * scale) as f32,
                offset as f32,
            ]
        };
        Some(LightFrame {
            rows: [
                row(right, 2.0 / width, -2.0 * lo[0] / width - 1.0),
                row(up, 2.0 / height, -2.0 * lo[1] / height - 1.0),
                // Depth grows away from the light: hi[2] (nearest the light) maps to 0.
                row(l, -1.0 / depth, hi[2] / depth),
            ],
            size,
            texel,
            tap_step: (self.softness / (f64::from(PCF_HALF_TAPS) * texel)) as f32,
            normal_offset: (1.5 * texel) as f32,
            depth_bias: (2.0 * texel / depth) as f32,
        })
    }
}

/// The loaded lit look of one stage.
#[cfg_attr(not(feature = "wgpu-stage"), allow(dead_code))]
pub(crate) struct Lit {
    pub light: ShadowLight,
    /// World z of the backdrop the shadows fall on.
    pub catcher_z: f64,
    pub exposure: f32,
    /// The directional and ambient light colours times their intensities, linear.
    pub direct: [f32; 3],
    pub ambient: [f32; 3],
    /// The toon ramp's texels as 0 to 1.
    pub ramp: Vec<f32>,
    /// Each drawable's linear diffuse colour (zero for a drawable that is not toon shaded).
    pub diffuse: Vec<[f32; 3]>,
}

impl Lit {
    /// Prepares the lit look from the node's block, its light direction, light colours, ramp and per-drawable diffuse colours.
    pub(crate) fn load(
        lit: &StageLit,
        toward: [f64; 3],
        (direct, ambient): ([f32; 3], [f32; 3]),
        ramp: &[f32],
        diffuse: Vec<[f32; 3]>,
    ) -> Result<Lit, String> {
        match lit.tone_mapping {
            LitToneMapping::AcesFilmic => {}
        }
        if !(lit.exposure.is_finite() && lit.exposure > 0.0) {
            return Err(format!("a lit exposure of {} is not drawn", lit.exposure));
        }
        Ok(Lit {
            light: ShadowLight::new(toward, lit.shadow.softness, lit.shadow.strength)?,
            catcher_z: lit.shadow.catcher_z,
            exposure: lit.exposure as f32,
            direct,
            ambient,
            ramp: ramp.to_vec(),
            diffuse,
        })
    }
}

/// The dot product of two vectors.
fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// The cross product of two vectors.
fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

/// A vector scaled to unit length.
fn normalize(v: [f64; 3]) -> [f64; 3] {
    let len = dot(v, v).sqrt();
    [v[0] / len, v[1] / len, v[2] / len]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A small deterministic generator (SplitMix64), so every case can be replayed from its seed.
    struct Rng(u64);

    impl Rng {
        fn next(&mut self) -> f64 {
            self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
            let mut z = self.0;
            z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
            ((z ^ (z >> 31)) >> 11) as f64 / (1u64 << 53) as f64
        }

        fn range(&mut self, lo: f64, hi: f64) -> f64 {
            lo + (hi - lo) * self.next()
        }
    }

    /// Applies one light clip row to a world point.
    fn apply(row: [f32; 4], p: [f32; 3]) -> f64 {
        f64::from(row[0]) * f64::from(p[0])
            + f64::from(row[1]) * f64::from(p[1])
            + f64::from(row[2]) * f64::from(p[2])
            + f64::from(row[3])
    }

    /// For random lights and casts, every caster lands inside the shadow map with the whole penumbra around it, the depth range
    /// holds every caster, the map never exceeds its size limit, and the filter's taps span exactly the penumbra radius.
    #[test]
    fn the_fitted_frustum_holds_every_caster_and_its_penumbra() {
        for seed in 0..400u64 {
            let mut rng = Rng(seed);
            let toward = [
                rng.range(-1.0, 1.0),
                rng.range(-1.0, 1.0),
                rng.range(0.05, 1.0),
            ];
            let softness = if seed % 5 == 0 {
                0.0
            } else {
                rng.range(0.0, 60.0)
            };
            let light =
                ShadowLight::new(toward, softness, rng.next()).expect("a light with a direction");
            let centre = [
                rng.range(-3000.0, 3000.0),
                rng.range(-3000.0, 3000.0),
                rng.range(-500.0, 500.0),
            ];
            let spread = rng.range(1.0, 2500.0);
            let count = 1 + (rng.next() * 200.0) as usize;
            let points: Vec<[f32; 3]> = (0..count)
                .map(|_| {
                    [
                        (centre[0] + rng.range(-spread, spread)) as f32,
                        (centre[1] + rng.range(-spread, spread)) as f32,
                        (centre[2] + rng.range(-spread, spread) * 0.2) as f32,
                    ]
                })
                .collect();
            let frame = light.fit(points.iter().copied()).expect("points fit");
            assert!(
                (1..=MAX_SHADOW_MAP).contains(&frame.size.0)
                    && (1..=MAX_SHADOW_MAP).contains(&frame.size.1),
                "seed {seed}: map size {:?}",
                frame.size
            );
            let half = (
                f64::from(frame.size.0) * frame.texel / 2.0,
                f64::from(frame.size.1) * frame.texel / 2.0,
            );
            for p in &points {
                let (x, y, z) = (
                    apply(frame.rows[0], *p),
                    apply(frame.rows[1], *p),
                    apply(frame.rows[2], *p),
                );
                // Room for the penumbra on every side, in stage units (f32 rows: allow a hair of rounding).
                let tolerance = 1e-3 * half.0.max(half.1) + 1e-3;
                assert!(
                    (1.0 - x.abs()) * half.0 + tolerance >= softness,
                    "seed {seed}: x {x} leaves no room for the penumbra"
                );
                assert!(
                    (1.0 - y.abs()) * half.1 + tolerance >= softness,
                    "seed {seed}: y {y} leaves no room for the penumbra"
                );
                assert!(
                    (-1e-4..=1.0 + 1e-4).contains(&z),
                    "seed {seed}: depth {z} outside the light's range"
                );
            }
            let span = f64::from(frame.tap_step) * f64::from(PCF_HALF_TAPS) * frame.texel;
            assert!(
                (span - softness).abs() <= 1e-3 * softness.max(1.0),
                "seed {seed}: taps span {span}, softness {softness}"
            );
        }
    }

    /// A light with no direction, a negative softness or a strength outside 0 to 1 is refused by name.
    #[test]
    fn a_bad_light_is_refused() {
        assert!(ShadowLight::new([0.0; 3], 1.0, 0.5)
            .unwrap_err()
            .contains("no direction"));
        assert!(ShadowLight::new([0.0, 1.0, 1.0], -1.0, 0.5)
            .unwrap_err()
            .contains("softness"));
        assert!(ShadowLight::new([0.0, 1.0, 1.0], 1.0, 1.5)
            .unwrap_err()
            .contains("strength"));
    }
}
