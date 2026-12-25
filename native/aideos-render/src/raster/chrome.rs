//! File Description: Draws the film chrome of the overlay: the chapter rail (Film.tsx `Rail`), the kinetic captions (KineticSubtitles.tsx: a blurred-backdrop card with word karaoke, glow and the active word's spring settle) and the like-and-subscribe end card (EndCard.tsx: the dim, the staggered entrances, the chips and the subscribe press). Geometry comes from the IR's per-format placement and layout; the end card's surface, hairline and muted colours come from the IR when it carries them and are otherwise derived from its colours, as documented in docs/NATIVE_RENDERER.md.
//! Inputs and outputs: a canvas, the overlay context and a rail, captions or end card node -> pixels on the canvas; a captions node at a frame -> its card layout (the drawn card rectangle and phrase) and its words' widths, for the Studio preview.
//! Used by: crate::raster (overlay drawing, caption cards and caption word widths).

use aideos_render_ir::types::{CaptionsNode, EndCardNode, RailNode};
use skia_safe::canvas::SaveLayerRec;
use skia_safe::textlayout::TextAlign;
use skia_safe::{
    gradient::{shaders, Colors, Gradient, Interpolation},
    image_filters, paint, BlurStyle, Canvas, ClipOp, Color4f, MaskFilter, Paint, Path, Point,
    RRect, Rect, TileMode,
};

use crate::eval::{self, captions, Format};
use crate::svg::color::Rgba;

use super::text::{to_color, TextSpec};
use super::{ir_color, OverlayCtx};

/// A solid anti-aliased fill paint. A translucent colour is painted by a one-colour shader (`super::exact_colour`), which
/// Skia's CPU pipeline blends in floating point and rounds to the nearest level, as Chrome's compositor does; its 8-bit
/// blend of a plain translucent colour truncates, which leaves every flat dark pixel under it one level too dark.
fn fill(c: Rgba) -> Paint {
    let mut p = Paint::default();
    p.set_anti_alias(true);
    let colour = to_color(c);
    match super::exact_colour(colour) {
        Some(shader) => {
            p.set_shader(shader);
        }
        None => {
            p.set_color(colour);
        }
    }
    p
}

/// A plain anti-aliased colour paint, for blurred shadows (a shader under a blur mask costs a fifth more frame time than the level it gains).
fn plain(c: Rgba) -> Paint {
    let mut p = Paint::default();
    p.set_anti_alias(true);
    p.set_color(to_color(c));
    p
}

/// An anti-aliased stroke paint.
fn stroke(c: Rgba, width: f64) -> Paint {
    let mut p = fill(c);
    p.set_style(paint::Style::Stroke);
    p.set_stroke_width(width as f32);
    p
}

/// Draws a CSS-style outer box shadow of a rounded rect: offset, blurred, and not painted under the box.
fn box_shadow(canvas: &Canvas, rr: &RRect, dy: f64, blur: f64, color: Rgba) {
    canvas.save();
    canvas.clip_rrect(*rr, ClipOp::Difference, true);
    let mut p = plain(color);
    if blur > 0.0 {
        p.set_mask_filter(MaskFilter::blur(
            BlurStyle::Normal,
            (blur / 2.0) as f32,
            false,
        ));
    }
    canvas.draw_rrect(rr.with_offset((0.0, dy as f32)), &p);
    canvas.restore();
}

/// The key of a cached Gaussian shadow mask: the rounded rect's size, corner radius and fractional position, and the deviation, in 1/64 px.
type ShadowKey = (i64, i64, i64, i64, i64, i64);

thread_local! {
    /// The Gaussian shadow images drawn most recently (a caption card keeps its size for a whole phrase).
    static SHADOW_MASKS: std::cell::RefCell<Vec<(ShadowKey, skia_safe::Image)>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Draws a CSS outer box shadow the way Chrome's GPU raster draws it: the rounded rect's anti-aliased coverage blurred by an
/// exact Gaussian (deviation blur / 2, the kernel to three deviations, normalized), offset by `dy`, in `color`, and not
/// painted under the box. Skia's CPU mask blur approximates the Gaussian with three box passes, whose tails differ from
/// Chrome's by a few levels; that is invisible over a plain canvas but not over footage (the caption card over a footage
/// hero). The blurred image is cached per shape; a canvas that is not a pure translation keeps the mask blur.
fn gaussian_box_shadow(canvas: &Canvas, rr: &RRect, dy: f64, blur: f64, color: Rgba) {
    let m = canvas.local_to_device_as_3x3();
    if blur <= 0.0 || !m.is_translate() {
        box_shadow(canvas, rr, dy, blur, color);
        return;
    }
    let sigma = blur / 2.0;
    let reach = (3.0 * sigma).ceil() as i32;
    let rect = rr.rect().with_offset((0.0, dy as f32));
    let (fx, fy) = (
        f64::from(rect.left()).fract(),
        f64::from(rect.top()).fract(),
    );
    let (w, h) = (f64::from(rect.width()), f64::from(rect.height()));
    let radius = f64::from(rr.radii(skia_safe::rrect::Corner::UpperLeft).x);
    let lu = |v: f64| (v * 64.0).round() as i64;
    let key: ShadowKey = (lu(w), lu(h), lu(radius), lu(fx), lu(fy), lu(sigma));
    let c = to_color(color);
    let image = SHADOW_MASKS.with(|cache| {
        if let Some((_, img)) = cache.borrow().iter().find(|(k, _)| *k == key) {
            return Some(img.clone());
        }
        let img = gaussian_shadow_image(w, h, radius, fx, fy, sigma, reach, c)?;
        let mut cache = cache.borrow_mut();
        if cache.len() >= 8 {
            cache.remove(0);
        }
        cache.push((key, img.clone()));
        Some(img)
    });
    let Some(image) = image else {
        box_shadow(canvas, rr, dy, blur, color);
        return;
    };
    canvas.save();
    canvas.clip_rrect(*rr, ClipOp::Difference, true);
    let origin = (
        rect.left().floor() - reach as f32,
        rect.top().floor() - reach as f32,
    );
    canvas.draw_image(&image, origin, Some(&super::rounding_layer_paint(1.0)));
    canvas.restore();
}

/// Builds the premultiplied image of one Gaussian box shadow: the rounded rect (w x h, its top-left at the fraction fx, fy
/// of a pixel past `reach`) rasterized with anti-aliasing, blurred by the separable normalized Gaussian of deviation `sigma`
/// out to `reach` pixels, times the shadow colour, each pixel rounded to 8 bits.
#[allow(clippy::too_many_arguments)]
fn gaussian_shadow_image(
    w: f64,
    h: f64,
    radius: f64,
    fx: f64,
    fy: f64,
    sigma: f64,
    reach: i32,
    c: skia_safe::Color,
) -> Option<skia_safe::Image> {
    let (iw, ih) = (
        (w + fx).ceil() as i32 + 2 * reach,
        (h + fy).ceil() as i32 + 2 * reach,
    );
    let info = skia_safe::ImageInfo::new_a8((iw, ih));
    let mut surface = skia_safe::surfaces::raster(&info, None, None)?;
    let mut p = Paint::default();
    p.set_anti_alias(true);
    let shape = Rect::from_xywh(
        (f64::from(reach) + fx) as f32,
        (f64::from(reach) + fy) as f32,
        w as f32,
        h as f32,
    );
    surface
        .canvas()
        .draw_rrect(RRect::new_rect_xy(shape, radius as f32, radius as f32), &p);
    let (uw, uh) = (iw as usize, ih as usize);
    let mut cover = vec![0u8; uw * uh];
    if !surface.read_pixels(&info, &mut cover, uw, (0, 0)) {
        return None;
    }
    let kernel: Vec<f64> = (-reach..=reach)
        .map(|x| (-(f64::from(x) * f64::from(x)) / (2.0 * sigma * sigma)).exp())
        .collect();
    let total: f64 = kernel.iter().sum();
    let kernel: Vec<f64> = kernel.iter().map(|k| k / total).collect();
    let r = reach as usize;
    let mut rows = vec![0f64; uw * uh];
    for y in 0..uh {
        for x in 0..uw {
            let mut acc = 0.0;
            for (i, k) in kernel.iter().enumerate() {
                let sx = x as isize + i as isize - r as isize;
                if sx >= 0 && (sx as usize) < uw {
                    acc += k * f64::from(cover[y * uw + sx as usize]);
                }
            }
            rows[y * uw + x] = acc / 255.0;
        }
    }
    let (ca, cr, cg, cb) = (
        f64::from(c.a()) / 255.0,
        f64::from(c.r()),
        f64::from(c.g()),
        f64::from(c.b()),
    );
    let rgba = skia_safe::ColorType::N32 == skia_safe::ColorType::RGBA8888;
    let mut pixels = vec![0u8; uw * uh * 4];
    for y in 0..uh {
        for x in 0..uw {
            let mut acc = 0.0;
            for (i, k) in kernel.iter().enumerate() {
                let sy = y as isize + i as isize - r as isize;
                if sy >= 0 && (sy as usize) < uh {
                    acc += k * rows[sy as usize * uw + x];
                }
            }
            let a = acc * ca;
            let q = |v: f64| (v * a).round().clamp(0.0, 255.0) as u8;
            let (pr, pg, pb, pa) = (q(cr), q(cg), q(cb), q(255.0));
            let o = (y * uw + x) * 4;
            pixels[o..o + 4].copy_from_slice(&if rgba {
                [pr, pg, pb, pa]
            } else {
                [pb, pg, pr, pa]
            });
        }
    }
    let out = skia_safe::ImageInfo::new(
        (iw, ih),
        skia_safe::ColorType::N32,
        skia_safe::AlphaType::Premul,
        None,
    );
    skia_safe::images::raster_from_data(&out, skia_safe::Data::new_copy(&pixels), uw * 4)
}

/// Draws the chapter rail: its scrim, the chapter label and timestamp, and the chapter bar.
pub fn draw_rail(canvas: &Canvas, ctx: &OverlayCtx, node: &RailNode) {
    if !eval::is_visible(node.visible.as_ref(), ctx.frame) || node.chapters.is_empty() {
        return;
    }
    let Some(b) = ctx.format.pick(&node.placement) else {
        return;
    };
    let progress_frames = node.progress_frames.map_or(ctx.dur(), |f| f.0);
    let state = eval::rail_state(&node.chapters, ctx.fps(), ctx.frame, progress_frames);
    let (w, h) = (f64::from(ctx.width), f64::from(ctx.height));
    let k = ctx.k();
    super::with_opacity(canvas, node.opacity.unwrap_or(1.0), || {
        // The scrim: opaque for the band the rail sits in, then faded out upward.
        let scrim = ir_color(&node.scrim);
        let top = h - b.scrim_height;
        let colors = [
            Color4f::new(scrim.r, scrim.g, scrim.b, 0.0),
            Color4f::new(scrim.r, scrim.g, scrim.b, scrim.a),
            Color4f::new(scrim.r, scrim.g, scrim.b, scrim.a),
        ];
        let pos = [0.0f32, 0.44, 1.0];
        let gradient = Gradient::new(
            Colors::new(&colors, Some(&pos), TileMode::Clamp, None),
            Interpolation::default(),
        );
        if let Some(shader) =
            shaders::linear_gradient(((0.0, top as f32), (0.0, h as f32)), &gradient, None)
        {
            let mut p = Paint::default();
            p.set_shader(super::chrome_dither(
                shader,
                &canvas.local_to_device_as_3x3(),
                (0.0, 0.0),
            ));
            canvas.draw_rect(
                Rect::from_xywh(0.0, top as f32, w as f32, b.scrim_height as f32),
                &p,
            );
        }
        // The label row: chapter name on the left, timestamp on the right.
        let ink = ir_color(&node.ink);
        let label_color = ir_color(&node.label_color);
        let row = |text: &str, align: TextAlign| {
            let spec = TextSpec {
                text,
                font: &node.font,
                size: b.font_size,
                color: label_color,
                letter_spacing: 0.14 * b.font_size,
                line_height: None,
                align,
                shadows: Vec::new(),
            };
            ctx.l
                .fonts
                .paragraph(&spec, b.w as f32)
                .paint(canvas, (b.x as f32, b.y as f32));
        };
        row(&state.label, TextAlign::Left);
        row(&state.stamp, TextAlign::Right);
        // The bar at the bottom of the box: chapter segments in the long cut, one continuous bar in a reel.
        let track = ir_color(&node.track_color);
        match ctx.format {
            Format::Long => {
                let n = node.chapters.len() as f64;
                let gap = 8.0 * k;
                let thick = 2.0 * k;
                let seg = ((b.w - gap * (n - 1.0)) / n).max(0.0);
                for i in 0..node.chapters.len() {
                    let x = b.x + i as f64 * (seg + gap);
                    let color = if i <= state.chapter_index { ink } else { track };
                    let r = Rect::from_xywh(
                        x as f32,
                        (b.y + b.h - thick) as f32,
                        seg as f32,
                        thick as f32,
                    );
                    canvas.draw_rect(r, &fill(color));
                }
            }
            Format::Reel => {
                let thick = 3.0 * k;
                let radius = (2.0 * k) as f32;
                let y = (b.y + b.h - thick) as f32;
                let whole = RRect::new_rect_xy(
                    Rect::from_xywh(b.x as f32, y, b.w as f32, thick as f32),
                    radius,
                    radius,
                );
                canvas.draw_rrect(whole, &fill(track));
                let done = (b.w * state.progress) as f32;
                if done > 0.0 {
                    let filled = RRect::new_rect_xy(
                        Rect::from_xywh(b.x as f32, y, done, thick as f32),
                        radius,
                        radius,
                    );
                    canvas.draw_rrect(filled, &fill(ink));
                }
            }
        }
    });
}

/// Splits a phrase's word widths into rows: the stored breaks for a fixed card, else balanced to fit `inner`.
fn caption_rows(widths: &[f64], fixed_breaks: Option<&[usize]>, inner: f64) -> Vec<(usize, usize)> {
    let n = widths.len();
    let breaks: Vec<usize> = match fixed_breaks {
        Some(b) => b.to_vec(),
        None => {
            let total: f64 = widths.iter().sum();
            if total <= inner || n < 2 {
                Vec::new()
            } else {
                // Two rows as even as they can be (CSS `text-wrap: balance`), else greedy rows.
                let best = (1..n)
                    .map(|i| {
                        let a: f64 = widths[..i].iter().sum();
                        (i, a.max(total - a), a <= inner && total - a <= inner)
                    })
                    .filter(|(_, _, fits)| *fits)
                    .min_by(|x, y| x.1.total_cmp(&y.1));
                match best {
                    Some((i, _, _)) => vec![i],
                    None => {
                        let mut out = Vec::new();
                        let mut used = 0.0;
                        for (i, w) in widths.iter().enumerate() {
                            if used > 0.0 && used + w > inner {
                                out.push(i);
                                used = 0.0;
                            }
                            used += w;
                        }
                        out
                    }
                }
            }
        }
    };
    let mut rows = Vec::new();
    let mut start = 0;
    for b in breaks.into_iter().chain(std::iter::once(n)) {
        if b > start {
            rows.push((start, b));
            start = b;
        }
    }
    rows
}

/// Card padding in CSS pixels: vertical (SUBTITLE_CARD_PADDING_Y) and horizontal.
const CAPTION_PAD_Y: f64 = 12.0;
const CAPTION_PAD_X: f64 = 28.0;
/// Caption line height as a multiple of the font size (SUBTITLE_LINE_HEIGHT).
const CAPTION_LINE_HEIGHT: f64 = 1.35;

/// The kinetic captions' card laid out at one frame: everything drawing the card reads, computed once by the same
/// code for the pixels and for the preview's caption box, so the box the editor rings is the card that was drawn.
pub(crate) struct CaptionLayout {
    cf: captions::CaptionFrame,
    size: f64,
    primary: Rgba,
    highlight: Rgba,
    word_widths: Vec<f64>,
    wrapped_words: Vec<String>,
    boxes: Vec<f64>,
    rows: Vec<(usize, usize)>,
    row_widths: Vec<f64>,
    row_heights: Vec<f64>,
    card_w: f64,
    left: f64,
    box_top: f64,
    rr: RRect,
    /// The shown phrase's first and last frame (inclusive) and its words as one line of text.
    pub phrase_start_frame: u32,
    pub phrase_end_frame: u32,
    pub phrase_text: String,
    /// The shown phrase's words, in order, and the card's opacity (its fade times the node's opacity).
    pub word_texts: Vec<String>,
    pub opacity: f64,
}

impl CaptionLayout {
    /// The card's drawn rectangle in frame pixels (left, top, right, bottom), after Chrome's pixel snapping.
    pub fn card_rect(&self) -> (f32, f32, f32, f32) {
        let r = self.rr.rect();
        (r.left, r.top, r.right, r.bottom)
    }

    /// Where each word of the shown phrase is painted: its left edge and the top of its line, in frame pixels, in word
    /// order. Drawing places the words from it and the preview reports its word boxes from it, so the two never disagree.
    fn word_origins(&self) -> Vec<(f64, f64)> {
        let content_left = self.left + 1.0 + CAPTION_PAD_X;
        let content_w = self.card_w - 2.0 - 2.0 * CAPTION_PAD_X;
        let mut out = vec![(0.0, 0.0); self.cf.words.len()];
        let mut row_top = self.box_top + 1.0 + CAPTION_PAD_Y;
        for (r, (a, b)) in self.rows.iter().enumerate() {
            let mut x = content_left + (content_w - self.row_widths[r]) / 2.0;
            // A row keeps its fractional offset below the snapped card top; `Text::paint` rounds the baseline, as Blink does.
            let y = row_top + 4.0;
            for i in *a..*b {
                out[i] = (x + captions::WORD_MARGIN_X / 2.0, y);
                x += self.boxes[i];
            }
            row_top += self.row_heights[r];
        }
        out
    }

    /// Each word's box as painted before its spring scale (left, top, right, bottom in frame pixels), in word order.
    pub fn word_boxes(&self) -> Vec<(f32, f32, f32, f32)> {
        self.word_origins()
            .iter()
            .zip(&self.word_widths)
            .map(|(&(x, y), &w)| {
                (
                    x as f32,
                    y as f32,
                    (x + w) as f32,
                    (y + self.size * CAPTION_LINE_HEIGHT) as f32,
                )
            })
            .collect()
    }
}

/// Lays out the kinetic captions' visible phrase at the frame, or None when no card shows.
pub(crate) fn caption_layout<'n>(
    ctx: &OverlayCtx,
    node: &'n CaptionsNode,
) -> Option<CaptionLayout> {
    if !eval::is_visible(node.visible.as_ref(), ctx.frame) {
        return None;
    }
    let placement = ctx.format.pick(&node.placement)?;
    let phrases = ctx.l.phrases.get(&(node.id.clone(), ctx.format))?;
    let cf = captions::caption_frame(&node.words, phrases, ctx.fps(), ctx.frame)?;
    let phrase = &phrases[cf.phrase_index];
    let span = &placement.spans[phrase.span_index];
    let (w, h) = (f64::from(ctx.width), f64::from(ctx.height));
    let card = captions::card_width(span, w, ctx.format);
    let size = placement.font_size;
    let primary = ir_color(&node.color);
    let highlight = ir_color(&node.highlight_color);
    let spec_for = |text: &'n str| -> TextSpec<'n> {
        TextSpec {
            text: "",
            font: &node.font,
            size,
            color: primary,
            letter_spacing: 0.0,
            line_height: Some(CAPTION_LINE_HEIGHT),
            align: TextAlign::Left,
            shadows: Vec::new(),
        }
        .with_text(text)
    };
    let natural_word_widths: Vec<f64> = cf
        .words
        .iter()
        .map(|wf| ctx.l.fonts.measure(&spec_for(&node.words[wf.index].text)))
        .collect();
    let max_word_width = (card.inner_width - captions::WORD_MARGIN_X).max(0.0);
    let word_widths: Vec<f64> = natural_word_widths
        .iter()
        .map(|width| width.min(max_word_width))
        .collect();
    let wrapped_words: Vec<String> = cf
        .words
        .iter()
        .enumerate()
        .map(|(i, wf)| {
            let text = &node.words[wf.index].text;
            if natural_word_widths[i] > max_word_width {
                text.chars()
                    .map(|character| format!("{character}\u{200b}"))
                    .collect::<Vec<_>>()
                    .concat()
            } else {
                text.clone()
            }
        })
        .collect();
    let word_heights: Vec<f64> = wrapped_words
        .iter()
        .enumerate()
        .map(|(i, text)| {
            let spec = TextSpec {
                text,
                font: &node.font,
                size,
                color: primary,
                letter_spacing: 0.0,
                line_height: Some(CAPTION_LINE_HEIGHT),
                align: TextAlign::Left,
                shadows: Vec::new(),
            };
            f64::from(
                ctx.l
                    .fonts
                    .paragraph(&spec, word_widths[i].max(1.0) as f32)
                    .height(),
            )
        })
        .collect();
    let boxes: Vec<f64> = word_widths
        .iter()
        .map(|ww| ww + captions::WORD_MARGIN_X)
        .collect();
    let fixed_breaks = card.fixed.then_some(phrase.line_breaks.as_slice());
    let rows = caption_rows(&boxes, fixed_breaks, card.inner_width);
    let row_widths: Vec<f64> = rows
        .iter()
        .map(|(a, b)| boxes[*a..*b].iter().sum())
        .collect();
    let base_row_h = size * CAPTION_LINE_HEIGHT + 8.0;
    let row_heights: Vec<f64> = rows
        .iter()
        .map(|(a, b)| {
            word_heights[*a..*b]
                .iter()
                .map(|height| height + 8.0)
                .fold(base_row_h, f64::max)
        })
        .collect();
    // A content-sized card hugs its text: one row is as wide as its words, and a phrase that wraps is as wide as its
    // widest balanced row, rounded up (src/dl/captionPhrases.ts `captionHugWidth`), plus the fixed horizontal padding and
    // border. It never exceeds 92% of the placement width.
    let widest_row = row_widths.iter().copied().fold(0.0, f64::max);
    let card_w = if card.fixed {
        card.width
    } else {
        let hug = if rows.len() > 1 {
            widest_row.ceil()
        } else {
            widest_row
        };
        (hug + 2.0 * CAPTION_PAD_X + 2.0).min(card.width * 0.92)
    };
    let card_h = 2.0 * CAPTION_PAD_Y + 2.0 + row_heights.iter().sum::<f64>();
    let left = span.x * w - card_w / 2.0;
    let top = span.y * h;
    // Chrome pixel-snaps a box's edges. The card is centred in a container that `translateX(-50%)` moves by a fractional
    // amount, so its left and right edges snap in the container's frame and stay fractional on the page; the top and
    // bottom snap on the page.
    let local_left = (card.width - card_w) / 2.0;
    let (snap_l, snap_r) = (local_left.round(), (local_left + card_w).round());
    let box_left = span.x * w - card.width / 2.0 + snap_l;
    let (box_top, box_bottom) = (top.round(), (top + card_h).round());
    let rr = RRect::new_rect_xy(
        Rect::from_ltrb(
            box_left as f32,
            box_top as f32,
            (box_left + snap_r - snap_l) as f32,
            box_bottom as f32,
        ),
        16.0,
        16.0,
    );
    let phrase_text = (phrase.start_index..=phrase.end_index)
        .map(|i| node.words[i].text.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    let word_texts = cf
        .words
        .iter()
        .map(|wf| node.words[wf.index].text.clone())
        .collect();
    let opacity = cf.opacity * node.opacity.unwrap_or(1.0);
    Some(CaptionLayout {
        word_texts,
        opacity,
        phrase_start_frame: phrase.start_frame,
        phrase_end_frame: phrase.end_frame,
        phrase_text,
        cf,
        size,
        primary,
        highlight,
        word_widths,
        wrapped_words,
        boxes,
        rows,
        row_widths,
        row_heights,
        card_w,
        left,
        box_top,
        rr,
    })
}

/// The natural single-line width of each text in a captions node's font at its size in one format, measured by the
/// fonts that draw the captions: the widths the editor's caption object lays phrases out with. None when the node has no placement in the format.
pub(crate) fn caption_word_widths(
    fonts: &super::text::Fonts,
    node: &CaptionsNode,
    format: Format,
    texts: &[String],
) -> Option<Vec<f64>> {
    let placement = format.pick(&node.placement)?;
    Some(
        texts
            .iter()
            .map(|text| {
                fonts.measure(&TextSpec {
                    text,
                    font: &node.font,
                    size: placement.font_size,
                    color: ir_color(&node.color),
                    letter_spacing: 0.0,
                    line_height: Some(CAPTION_LINE_HEIGHT),
                    align: TextAlign::Left,
                    shadows: Vec::new(),
                })
            })
            .collect(),
    )
}

/// Draws the kinetic captions' visible phrase, if any, at the frame.
pub fn draw_captions(canvas: &Canvas, ctx: &OverlayCtx, node: &CaptionsNode) {
    let Some(layout) = caption_layout(ctx, node) else {
        return;
    };
    let origins = layout.word_origins();
    let CaptionLayout {
        cf,
        size,
        primary,
        highlight,
        word_widths,
        wrapped_words,
        rows,
        rr,
        ..
    } = layout;
    let opacity = cf.opacity * node.opacity.unwrap_or(1.0);
    super::with_opacity(canvas, opacity, || {
        gaussian_box_shadow(
            canvas,
            &rr,
            12.0,
            32.0,
            Rgba {
                r: 0.0,
                g: 0.0,
                b: 0.0,
                a: 0.45,
            },
        );
        // Chrome's backdrop blur sees the stage only when no partial opacity isolates the card, and it blurs only what lies
        // inside the card's border box, mirrored across its edges (as measured for the node-graph cards' backdrop): over a
        // plain canvas that is the same as blurring everything behind, over footage it is not.
        if opacity >= 1.0 {
            canvas.save();
            canvas.clip_rrect(rr, ClipOp::Intersect, true);
            let inside = image_filters::crop(rr.rect(), TileMode::Mirror, None);
            if let Some(blur) = image_filters::blur((16.0, 16.0), TileMode::Decal, inside, None) {
                canvas.save_layer(&SaveLayerRec::default().backdrop(&blur));
                canvas.restore();
            }
            canvas.restore();
        }
        canvas.draw_rrect(rr, &fill(ir_color(&node.background_color)));
        canvas.draw_rrect(
            rr.with_inset((0.5, 0.5)),
            &stroke(
                Rgba {
                    r: 1.0,
                    g: 1.0,
                    b: 1.0,
                    a: 0.12,
                },
                1.0,
            ),
        );
        // The words are clipped to the card, not to its content box: the active word's spring scale and glow reach into the
        // padding as they do in Chrome, but an oversized word can never leave the card (a glow that Chrome lets past the card
        // edge is cut there, which is a few levels at most).
        canvas.save();
        canvas.clip_rrect(rr, ClipOp::Intersect, true);
        for (a, b) in rows.iter() {
            for i in *a..*b {
                let (wx, y) = origins[i];
                let wf = cf.words[i];
                let (color, shadows) = match wf.role {
                    captions::WordRole::Active => (
                        highlight,
                        vec![
                            (
                                highlight.with_alpha_scaled(f64::from(0x88u8) / 255.0),
                                0.0,
                                0.0,
                                20.0,
                            ),
                            (
                                Rgba {
                                    r: 0.0,
                                    g: 0.0,
                                    b: 0.0,
                                    a: 0.8,
                                },
                                0.0,
                                2.0,
                                6.0,
                            ),
                        ],
                    ),
                    captions::WordRole::Past => (
                        primary,
                        vec![(
                            Rgba {
                                r: 0.0,
                                g: 0.0,
                                b: 0.0,
                                a: 0.5,
                            },
                            0.0,
                            2.0,
                            4.0,
                        )],
                    ),
                    captions::WordRole::Future => (Rgba { a: 0.38, ..primary }, Vec::new()),
                };
                let spec = TextSpec {
                    text: &wrapped_words[i],
                    font: &node.font,
                    size,
                    color,
                    letter_spacing: 0.0,
                    line_height: Some(CAPTION_LINE_HEIGHT),
                    align: TextAlign::Left,
                    shadows,
                };
                let paragraph = ctx.l.fonts.paragraph(&spec, word_widths[i] as f32);
                let ww = word_widths[i];
                canvas.save();
                // The word scales about its own centre, as a CSS transform on an inline block does.
                let (cx, cy) = (
                    (wx + ww / 2.0) as f32,
                    (y + size * CAPTION_LINE_HEIGHT / 2.0) as f32,
                );
                canvas.translate((cx, cy));
                canvas.scale((wf.scale as f32, wf.scale as f32));
                canvas.translate((-cx, -cy));
                paragraph.paint(canvas, (wx as f32, y as f32));
                canvas.restore();
            }
        }
        canvas.restore();
    });
}

impl<'a> TextSpec<'a> {
    /// The same spec with different text.
    fn with_text(self, text: &'a str) -> TextSpec<'a> {
        TextSpec { text, ..self }
    }
}

/// Relative luminance of a colour (WCAG 2), ignoring alpha.
fn luminance(c: Rgba) -> f64 {
    let ch = |v: f32| {
        let v = f64::from(v);
        if v <= 0.03928 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    };
    0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b)
}

/// WCAG contrast ratio of two colours.
fn contrast(a: Rgba, b: Rgba) -> f64 {
    let (la, lb) = (luminance(a), luminance(b));
    (la.max(lb) + 0.05) / (la.min(lb) + 0.05)
}

/// Mixes `a` toward `b` by `t`, opaque.
fn mix(a: Rgba, b: Rgba, t: f32) -> Rgba {
    Rgba {
        r: a.r + (b.r - a.r) * t,
        g: a.g + (b.g - a.g) * t,
        b: a.b + (b.b - a.b) * t,
        a: 1.0,
    }
}

/// The outline thumbs-up icon on a 24 unit grid (EndCard.tsx).
const THUMBS_UP: &[&str] = &[
    "M7 10v11",
    "M15 5.9 14 10h5.8a2 2 0 0 1 1.9 2.6l-2.3 7.9A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.8a2 2 0 0 0 1.8-1.1L12 2a3.1 3.1 0 0 1 3 3.9Z",
];
/// The bell icon on a 24 unit grid (EndCard.tsx).
const BELL: &[&str] = &[
    "M10.3 21a2 2 0 0 0 3.4 0",
    "M3.3 15.3A1 1 0 0 0 4 17h16a1 1 0 0 0 .7-1.7C19.4 14 18 12.5 18 8A6 6 0 0 0 6 8c0 4.5-1.4 6-2.7 7.3",
];

/// Strokes a 24-unit icon at (x, y) with the given pixel size and colour.
fn draw_icon(canvas: &Canvas, paths: &[&str], x: f64, y: f64, size: f64, color: Rgba) {
    canvas.save();
    canvas.translate((x as f32, y as f32));
    canvas.scale(((size / 24.0) as f32, (size / 24.0) as f32));
    let mut p = stroke(color, 2.0);
    p.set_stroke_cap(paint::Cap::Round);
    p.set_stroke_join(paint::Join::Round);
    for d in paths {
        if let Some(path) = Path::from_svg(d) {
            canvas.draw_path(&path, &p);
        }
    }
    canvas.restore();
}

/// Draws the end card: the dim over the held stage, then the card with its entering parts and the press.
pub fn draw_end_card(canvas: &Canvas, ctx: &OverlayCtx, node: &EndCardNode) {
    if !eval::is_visible(node.visible.as_ref(), ctx.frame) {
        return;
    }
    let Some(geo) = ctx.format.pick(&node.layout) else {
        return;
    };
    let from = node.visible.as_ref().map_or(0, |v| v.from_frame.0);
    let st = eval::end_card_state(from, node.press_frame.0, ctx.fps(), ctx.frame);
    let (w, h) = (f64::from(ctx.width), f64::from(ctx.height));
    let k = ctx.k();
    let fonts = &ctx.l.fonts;
    let dim = ir_color(&node.dim);
    let ink = ir_color(&node.ink);
    let accent = ir_color(&node.fill);
    let canvas_rgb = Rgba { a: 1.0, ..dim };
    // The IR's explicit colours, else derived from the dim and ink: see docs/NATIVE_RENDERER.md.
    let surface = node
        .surface
        .as_deref()
        .map_or_else(|| mix(canvas_rgb, ink, 0.06), ir_color);
    let hairline = node
        .hairline
        .as_deref()
        .map_or(Rgba { a: 0.12, ..ink }, ir_color);
    let muted = node
        .muted
        .as_deref()
        .map_or(Rgba { a: 0.6, ..ink }, ir_color);
    let chip_font = node.chip_font.as_deref().unwrap_or(&node.mono_font);
    let pill_ink = if contrast(accent, canvas_rgb) > contrast(accent, ink) {
        canvas_rgb
    } else {
        ink
    };

    super::with_opacity(canvas, node.opacity.unwrap_or(1.0), || {
        canvas.draw_rect(
            Rect::from_xywh(0.0, 0.0, w as f32, h as f32),
            &fill(dim.with_alpha_scaled(st.dim)),
        );
        let text = |t: String, font: &str, size: f64, spacing_em: f64, line: f64, color: Rgba| {
            let spec = TextSpec {
                text: "",
                font,
                size,
                color,
                letter_spacing: spacing_em * size,
                line_height: Some(line),
                align: TextAlign::Left,
                shadows: Vec::new(),
            };
            fonts.paragraph(&TextSpec { text: &t, ..spec }, f32::INFINITY)
        };
        let label = text(
            node.copy.label.to_uppercase(),
            &node.mono_font,
            geo.type_sizes.label,
            0.14,
            1.4,
            muted,
        );
        let headline = text(
            node.copy.headline.clone(),
            &node.sans_font,
            geo.type_sizes.headline,
            -0.025,
            1.06,
            ink,
        );
        let like = text(
            node.copy.like_label.to_uppercase(),
            chip_font,
            geo.type_sizes.chip,
            0.08,
            1.0,
            ink,
        );
        let sub = text(
            node.copy.subscribe_label.to_uppercase(),
            chip_font,
            geo.type_sizes.chip,
            0.08,
            1.0,
            pill_ink,
        );
        let has_handle = !node.copy.handle.trim().is_empty();
        let handle = text(
            node.copy.handle.clone(),
            &node.mono_font,
            geo.type_sizes.handle,
            0.04,
            1.4,
            muted,
        );
        let chip_w = |p: &crate::raster::text::Text| {
            2.0 * geo.chip.pad_x
                + geo.chip.icon
                + geo.chip.icon * 0.36
                + f64::from(p.max_intrinsic_width())
        };
        // The outlined LIKE chip has a 2 px border on top of its padding (the chip's width is auto, its box-sizing border-box only fixes the height).
        let (like_w, sub_w) = (chip_w(&like) + 2.0 * CHIP_BORDER, chip_w(&sub));
        let chips_w = like_w + geo.chip.gap + sub_w;
        let pw = |p: &crate::raster::text::Text| f64::from(p.max_intrinsic_width());
        let content_w = pw(&label)
            .max(pw(&headline))
            .max(chips_w)
            .max(if has_handle { pw(&handle) } else { 0.0 });
        let mut content_h = f64::from(label.height())
            + geo.gap
            + f64::from(headline.height())
            + geo.gap * 1.4
            + geo.chip.height;
        if has_handle {
            content_h += geo.gap + f64::from(handle.height());
        }
        // The panel's 1 px hairline border adds to its padded content (box-sizing: border-box only caps it at the card).
        let panel_w = (content_w + 2.0 * geo.pad_x + 2.0).min(geo.card.w);
        let panel_h = (content_h + 2.0 * geo.pad_y + 2.0).min(geo.card.h);
        let px = geo.card.x + (geo.card.w - panel_w) / 2.0;
        let py = geo.card.y + (geo.card.h - panel_h) / 2.0;
        let cx = px + panel_w / 2.0;
        // Chrome pixel-snaps the panel's box in its own frame, then the entrance's `translateY` moves it by a fraction.
        let panel = RRect::new_rect_xy(
            Rect::from_ltrb(
                px.round() as f32,
                (py.round() + st.panel.rise) as f32,
                (px + panel_w).round() as f32,
                ((py + panel_h).round() + st.panel.rise) as f32,
            ),
            geo.radius as f32,
            geo.radius as f32,
        );
        super::with_opacity(canvas, st.panel.opacity, || {
            box_shadow(
                canvas,
                &panel,
                16.0 * k,
                40.0 * k,
                Rgba {
                    a: 0.45,
                    ..canvas_rgb
                },
            );
            canvas.draw_rrect(panel, &fill(surface));
            canvas.draw_rrect(panel.with_inset((0.5, 0.5)), &stroke(hairline, 1.0));
            let mut y = py + (panel_h - content_h) / 2.0;
            // Each part enters on its own stagger, centred in the panel.
            let part = |p: &crate::raster::text::Text, y: f64, e: eval::Entrance| {
                super::with_opacity(canvas, e.opacity, || {
                    // The text snaps to the pixel grid in its own frame; the entrance's fractional rise moves it after that.
                    canvas.save();
                    canvas.translate((0.0, (st.panel.rise + e.rise) as f32));
                    p.paint(canvas, ((cx - pw(p) / 2.0) as f32, y as f32));
                    canvas.restore();
                });
            };
            part(&label, y, st.label);
            y += f64::from(label.height()) + geo.gap;
            part(&headline, y, st.headline);
            y += f64::from(headline.height()) + geo.gap * 1.4;
            let chips_y = y;
            let chips_rise = st.panel.rise + st.chips.rise;
            super::with_opacity(canvas, st.chips.opacity, || {
                let lx = cx - chips_w / 2.0;
                draw_chip(
                    canvas, &like, lx, chips_y, chips_rise, like_w, geo, THUMBS_UP, ink, None, 1.0,
                );
                let sx = lx + like_w + geo.chip.gap;
                let ring = Rgba {
                    a: (0.28 * st.press) as f32,
                    ..accent
                };
                let scale = 1.0 - 0.06 * st.press;
                draw_chip(
                    canvas,
                    &sub,
                    sx,
                    chips_y,
                    chips_rise,
                    sub_w,
                    geo,
                    BELL,
                    pill_ink,
                    Some((accent, ring, 10.0 * k * st.press)),
                    scale,
                );
            });
            y += geo.chip.height;
            if has_handle {
                part(&handle, y + geo.gap, st.handle);
            }
        });
    });
}

/// The border width of the outlined end card chip in CSS pixels.
const CHIP_BORDER: f64 = 2.0;

/// Draws one end card chip: an outlined chip, or a filled pill with a press ring and scale.
#[allow(clippy::too_many_arguments)]
fn draw_chip(
    canvas: &Canvas,
    label: &crate::raster::text::Text,
    x: f64,
    y: f64,
    rise: f64,
    w: f64,
    geo: &aideos_render_ir::types::EndCardLayout,
    icon: &[&str],
    ink: Rgba,
    pill: Option<(Rgba, Rgba, f64)>,
    scale: f64,
) {
    let hgt = geo.chip.height;
    let r = (hgt / 2.0) as f32;
    // Chrome pixel-snaps the chip's box and its icon in their own frame; the entrance's rise and the press scale move them after.
    let (left, top) = (x.round(), y.round());
    let (right, bottom) = ((x + w).round(), (y + hgt).round());
    let rect = Rect::from_ltrb(left as f32, top as f32, right as f32, bottom as f32);
    canvas.save();
    canvas.translate((0.0, rise as f32));
    let (cx, cy) = (((left + right) / 2.0) as f32, ((top + bottom) / 2.0) as f32);
    canvas.translate((cx, cy));
    canvas.scale((scale as f32, scale as f32));
    canvas.translate((-cx, -cy));
    let rr = RRect::new_rect_xy(rect, r, r);
    match pill {
        Some((fill_color, ring, spread)) => {
            if spread > 0.0 && ring.a > 0.0 {
                let outer = rr.with_outset((spread as f32, spread as f32));
                canvas.save();
                canvas.clip_rrect(rr, ClipOp::Difference, true);
                canvas.draw_rrect(outer, &fill(ring));
                canvas.restore();
            }
            canvas.draw_rrect(rr, &fill(fill_color));
        }
        None => {
            canvas.draw_rrect(
                rr.with_inset((1.0, 1.0)),
                &stroke(Rgba { a: 0.35, ..ink }, 2.0),
            );
        }
    }
    let border = if pill.is_none() { CHIP_BORDER } else { 0.0 };
    let icon_x = x + border + geo.chip.pad_x;
    draw_icon(
        canvas,
        icon,
        icon_x.round(),
        y + (hgt - geo.chip.icon) / 2.0,
        geo.chip.icon,
        ink,
    );
    let text_x = icon_x + geo.chip.icon + geo.chip.icon * 0.36;
    label.paint(
        canvas,
        Point::new(
            text_x as f32,
            (y + (hgt - f64::from(label.height())) / 2.0) as f32,
        ),
    );
    canvas.restore();
}
