//! File Description: The resample Chrome gives the held Three stage under the end card. Film.tsx scales the story by a slow push through the card, and the stage is a WebGL canvas (a bitmap the compositor samples), so from the card's second frame its pixels are drawn through a 3 x 3 filter, separable `1 6 1 / 8`, where the vector parts of the scene are drawn sharp again at the new scale. Measured on the dots film (Chrome's frame 300 sharp, frames 301 to 305 against it: the fitted kernel is `[0.125 0.75 0.125]` squared on every one, the centre 0.562, the four neighbours 0.09 to 0.10, the corners 0.016).
//! Inputs and outputs: a premultiplied RGBA8 stage layer -> the same layer filtered, grown by one pixel on every side so the content's edge blurs outward.
//! Used by: crate::raster (the Three stage node, in end card frames).

use super::stage3d::Layer;

/// Returns `layer` filtered by the separable `1 6 1 / 8` kernel on all four premultiplied channels, one pixel larger on every side, rounded to the nearest level once.
pub(crate) fn resample_held_stage(layer: Layer) -> Layer {
    let (w, h) = (layer.width as usize, layer.height as usize);
    if w == 0 || h == 0 || layer.rgba.len() != w * h * 4 {
        return layer;
    }
    let (ow, oh) = (w + 2, h + 2);
    // Horizontal pass: weights 1 6 1 (sum 8), kept exact in u16 (at most 255 * 8).
    let mut across = vec![0u16; ow * h * 4];
    for y in 0..h {
        for ox in 0..ow {
            for c in 0..4 {
                let at = |sx: isize| -> u16 {
                    if sx < 0 || sx >= w as isize {
                        0
                    } else {
                        u16::from(layer.rgba[(y * w + sx as usize) * 4 + c])
                    }
                };
                let sx = ox as isize - 1;
                across[(y * ow + ox) * 4 + c] = at(sx - 1) + 6 * at(sx) + at(sx + 1);
            }
        }
    }
    // Vertical pass: weights 1 6 1 again (total divisor 64), rounded to nearest.
    let mut rgba = vec![0u8; ow * oh * 4];
    for oy in 0..oh {
        for ox in 0..ow {
            for c in 0..4 {
                let at = |sy: isize| -> u32 {
                    if sy < 0 || sy >= h as isize {
                        0
                    } else {
                        u32::from(across[(sy as usize * ow + ox) * 4 + c])
                    }
                };
                let sy = oy as isize - 1;
                let sum = at(sy - 1) + 6 * at(sy) + at(sy + 1);
                rgba[(oy * ow + ox) * 4 + c] = ((sum + 32) >> 6) as u8;
            }
        }
    }
    Layer {
        x: layer.x - 1,
        y: layer.y - 1,
        width: ow as u32,
        height: oh as u32,
        rgba,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One opaque pixel spreads over its 3 x 3 neighbourhood as the `1 6 1` kernel squared over 64: 36, 6 and 1, rounded to nearest.
    #[test]
    fn one_pixel_spreads_as_the_squared_kernel() {
        let layer = Layer {
            x: 10,
            y: 20,
            width: 1,
            height: 1,
            rgba: vec![255, 128, 0, 255],
        };
        let out = resample_held_stage(layer);
        assert_eq!((out.x, out.y, out.width, out.height), (9, 19, 3, 3));
        let alpha = |x: usize, y: usize| out.rgba[(y * 3 + x) * 4 + 3];
        assert_eq!(
            (alpha(1, 1), alpha(0, 1), alpha(1, 0), alpha(0, 0)),
            (143, 24, 24, 4)
        );
        let red = |x: usize, y: usize| out.rgba[(y * 3 + x) * 4];
        assert_eq!(red(1, 1), 143);
    }

    /// A flat opaque layer keeps its level away from its edge, so only the content's boundary softens.
    #[test]
    fn a_flat_interior_keeps_its_level() {
        let layer = Layer {
            x: 0,
            y: 0,
            width: 5,
            height: 5,
            rgba: vec![200; 5 * 5 * 4],
        };
        let out = resample_held_stage(layer);
        assert_eq!(out.width, 7);
        assert_eq!(out.rgba[(3 * 7 + 3) * 4], 200);
    }
}
