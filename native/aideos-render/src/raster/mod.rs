//! File Description: Draws one evaluated frame of a Render IR onto a Skia canvas: the background, the `/7` underlay (svg, image and group nodes in frame pixels, no camera), the stage (SVG assets, pictures and groups in scene space, under the camera and the format's cover fit, as SceneStage and SceneView do; a `/10` svg node with a projection through its 3D matrix and the perspective, its layers composited as Chrome does, in `projection`), then the overlay in frame pixels (groups, rects, text, from `/8` svg nodes, from `/9` video nodes, from `/11` image nodes, and the chapter rail, kinetic captions and end card in `chrome`). Opt-in seeded particles and SkSL transitions are evaluated per sample. The opt-in 2D shutter accumulates fractional samples and draws chrome once at the delivered frame. Translucent fills and every compositing layer's restore blend in floating point and round, as the reference Chrome's GPU raster does (Skia's 8-bit legacy blitters truncate). Drawing depends only on the IR, assets and frame number.
//! Inputs and outputs: a canvas, the loaded film (`Loaded`), a format, a frame number and the frame size -> pixels on the canvas; the same inputs -> the caption cards the frame draws (for the Studio preview).
//! Used by: crate::renderer (CPU raster and the optional GPU surface).

pub mod chrome;
mod cuts;
pub mod effects;
pub mod filter;
mod hold;
pub mod projection;
pub mod stage3d;
pub mod svg;
pub mod text;

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;

use aideos_render_ir::types::{
    Align, GroupNode, ImageNode, Node, RectNode, RenderIr, Stage3dNode, SvgNode, TextNode,
    VideoNode,
};
use skia_safe::gradient::{shaders, Colors, Gradient, Interpolation};
use skia_safe::textlayout::TextAlign;
use skia_safe::{
    images, paint, surfaces, AlphaType, Canvas, Color4f, ColorType, Data, FilterMode, Image,
    ImageInfo, Matrix, MipmapMode, Paint, RRect, Rect, SamplingOptions, TileMode,
};

use crate::eval::{self, captions::Phrase, CameraPose, Format, NodeTransform};
use crate::renderer::RenderError;
use crate::svg::color::ir_color;
use crate::svg::SvgDocument;

use self::text::{to_color, Fonts, TextSpec};

/// A film ready to draw: the IR and everything loaded for it.
pub struct Loaded {
    pub ir: RenderIr,
    /// Parsed SVG assets by asset id.
    pub svgs: BTreeMap<String, SvgDocument>,
    /// Decoded pictures (with mipmaps) by image asset id, for the image nodes that draw them (`aideos.render/3`); shared between renderers of one film.
    pub images: Arc<BTreeMap<String, Image>>,
    /// Opened footage by video asset id, for the video nodes that draw it (`aideos.render/9`); shared between renderers of one film, so each clip has one decoder and frame cache.
    pub videos: Arc<BTreeMap<String, crate::footage::Footage>>,
    /// Verified audio asset paths by asset id (canonical path inside the package, pinned sha256 already checked); shared between worker renderers and `audio_plan` so one engine run hashes each audio file once.
    pub audio: Arc<BTreeMap<String, PathBuf>>,
    pub fonts: Fonts,
    /// Caption phrases by (captions node id, format), computed once at load.
    pub phrases: BTreeMap<(String, Format), Vec<Phrase>>,
    /// The Three stage (`aideos.render/2`), shared between renderers of one film so its painted faces are painted once.
    pub stage3d: Option<Arc<stage3d::Stage3dScene>>,
    /// Optional stage rasterizer. Skia still draws and composites the surrounding frame.
    #[cfg(feature = "wgpu-stage")]
    pub(crate) stage_gpu: Option<Arc<stage3d::StageGpu>>,
}

/// What drawing a stage node needs besides the node: the frame's size and the camera pose of the frame.
struct StageView {
    format: Format,
    width: u32,
    height: u32,
    pose: CameraPose,
}

/// A caption card a frame draws, in frame pixels after pixel snapping, with the phrase it shows: what the editor rings.
#[derive(Debug, Clone, PartialEq)]
pub struct CaptionCard {
    pub left: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
    /// The shown phrase's first and last frame (inclusive).
    pub phrase_start_frame: u32,
    pub phrase_end_frame: u32,
    /// The shown phrase's words as one line of text.
    pub text: String,
    /// Each word as painted before its spring scale: (left, top, right, bottom) in frame pixels and its text, in order.
    pub words: Vec<((f32, f32, f32, f32), String)>,
    /// The card's opacity at this frame (its fade in and out times the node's opacity).
    pub opacity: f64,
}

/// Lays out the caption cards a frame of one format draws (one per visible captions node) without drawing anything, through the same layout code as the pixels.
pub fn caption_cards(
    l: &Loaded,
    format: Format,
    frame: u32,
    width: u32,
    height: u32,
) -> Vec<CaptionCard> {
    let ctx = OverlayCtx {
        l,
        format,
        frame,
        time: f64::from(frame),
        width,
        height,
    };
    l.ir.overlay
        .iter()
        .filter_map(|node| match node {
            Node::Captions(c) => chrome::caption_layout(&ctx, c),
            _ => None,
        })
        .map(|layout| {
            let (left, top, right, bottom) = layout.card_rect();
            let words = layout
                .word_boxes()
                .into_iter()
                .zip(layout.word_texts.iter().cloned())
                .collect();
            CaptionCard {
                words,
                opacity: layout.opacity,
                left,
                top,
                right,
                bottom,
                phrase_start_frame: layout.phrase_start_frame,
                phrase_end_frame: layout.phrase_end_frame,
                text: layout.phrase_text,
            }
        })
        .collect()
}

/// The widths of `texts` in the film's captions font and size for one format (see `chrome::caption_word_widths`), or None when the film has no captions in that format.
pub fn caption_word_widths(l: &Loaded, format: Format, texts: &[String]) -> Option<Vec<f64>> {
    l.ir.overlay.iter().find_map(|node| match node {
        Node::Captions(c) => chrome::caption_word_widths(&l.fonts, c, format, texts),
        _ => None,
    })
}

/// Draws a whole frame of one format at `width` x `height` pixels.
pub fn draw_frame(
    canvas: &Canvas,
    l: &Loaded,
    format: Format,
    frame: u32,
    width: u32,
    height: u32,
) -> Result<(), RenderError> {
    let cut =
        l.ir.cuts
            .iter()
            .flatten()
            .find(|c| frame >= c.at.0 - c.lead_frames() && frame < c.at.0 + c.radius_frames.0);
    let Some(shutter) =
        l.ir.shutter
            .as_ref()
            .or(cut.map(|_| &cuts::DEFAULT_SHUTTER))
    else {
        return draw_frame_at(
            canvas,
            l,
            format,
            frame,
            f64::from(frame),
            width,
            height,
            true,
        );
    };
    if !((2..=16).contains(&shutter.samples.0)
        && shutter.angle.is_finite()
        && 0.0 < shutter.angle
        && shutter.angle <= 360.0)
    {
        return Err(RenderError::Unsupported(
            "shutter needs 2 to 16 samples and an angle in (0, 360]".into(),
        ));
    }
    let surface_info = ImageInfo::new_n32_premul((width as i32, height as i32), None);
    let mut surface = surfaces::raster(
        &surface_info,
        None,
        Some(&crate::renderer::frame_surface_props()),
    )
    .ok_or_else(|| RenderError::Skia("cannot create shutter surface".into()))?;
    let mut sum = vec![0u16; width as usize * height as usize * 4];
    // Draw a stationary side once. With an explicit shutter, sample the moving artwork too.
    let mut sides = cut
        .map(|c| cuts::Sides::new(c, &surface_info, l, format, frame))
        .transpose()?;
    let count = shutter.samples.0;
    for i in 0..count {
        let offset = ((f64::from(i) + 0.5) / f64::from(count) - 0.5) * shutter.angle / 360.0;
        let time =
            (f64::from(frame) + offset).clamp(0.0, f64::from(l.ir.film.duration_frames.0) - 1e-9);
        if let Some(sides) = &mut sides {
            sides.draw(surface.canvas(), time)?;
        } else {
            draw_frame_at(
                surface.canvas(),
                l,
                format,
                frame,
                time,
                width,
                height,
                false,
            )?;
        }
        let pixmap = surface
            .peek_pixels()
            .ok_or_else(|| RenderError::Skia("cannot access shutter sample".into()))?;
        let stride = pixmap.row_bytes();
        let bytes = pixmap
            .bytes()
            .ok_or_else(|| RenderError::Skia("cannot read shutter sample".into()))?;
        let row_len = width as usize * 4;
        for row in 0..height as usize {
            for (total, pixel) in sum[row * row_len..(row + 1) * row_len]
                .iter_mut()
                .zip(&bytes[row * stride..row * stride + row_len])
            {
                *total += u16::from(*pixel);
            }
        }
    }
    let divisor = count as u16;
    let averaged: Vec<u8> = sum
        .iter()
        .map(|total| ((*total + divisor / 2) / divisor) as u8)
        .collect();
    let image =
        images::raster_from_data(&surface_info, Data::new_copy(&averaged), width as usize * 4)
            .ok_or_else(|| RenderError::Skia("cannot wrap shutter image".into()))?;
    canvas.clear(skia_safe::Color::TRANSPARENT);
    canvas.draw_image(&image, (0.0, 0.0), None);
    let ctx = OverlayCtx {
        l,
        format,
        frame,
        time: f64::from(frame),
        width,
        height,
    };
    for node in &l.ir.overlay {
        if is_chrome(node) {
            draw_overlay_node(canvas, &ctx, node)?;
        }
    }
    Ok(())
}

/// Draws a single fractional 2D sample while keeping chrome on the delivered frame.
#[allow(clippy::too_many_arguments)]
fn draw_frame_at(
    canvas: &Canvas,
    l: &Loaded,
    format: Format,
    frame: u32,
    time: f64,
    width: u32,
    height: u32,
    include_chrome: bool,
) -> Result<(), RenderError> {
    canvas.clear(to_color(ir_color(&l.ir.background)));
    let pose = eval::camera_at(&l.ir, time);
    let view = StageView {
        format,
        width,
        height,
        pose,
    };
    let fit = eval::cover_fit(&l.ir, width, height) as f32;
    // `/7`: the underlay is drawn in frame pixels, with no camera, between the background and the stage.
    if let Some(underlay) = &l.ir.underlay {
        for node in stage_order(underlay) {
            match node {
                Node::Group(g) => draw_underlay_layer(canvas, l, g, time, frame, &view)?,
                other => draw_stage_node(canvas, l, other, time, frame, &view)?,
            }
        }
    }
    canvas.save();
    // Frame centre, cover fit, then the camera: rotate, zoom and bring its centre to the origin.
    canvas.translate((width as f32 / 2.0, height as f32 / 2.0));
    canvas.scale((fit, fit));
    canvas.rotate(pose.rotation as f32, None);
    canvas.scale((pose.zoom as f32, pose.zoom as f32));
    canvas.translate((-pose.center_x as f32, -pose.center_y as f32));
    for node in stage_order(&l.ir.stage) {
        draw_stage_node(canvas, l, node, time, frame, &view)?;
    }
    if let Some(emitters) = &l.ir.particles {
        effects::draw_particles(canvas, emitters, time);
    }
    canvas.restore();
    let (over, under) = match &l.ir.transition {
        Some(t) if t.cover_titles == Some(true) => (Some(t), None),
        other => (None, other.as_ref()),
    };
    if let Some(t) = under {
        effects::draw_transition(canvas, t, time, width, height)?;
    }
    let ctx = OverlayCtx {
        l,
        format,
        frame,
        time,
        width,
        height,
    };
    if let Some(t) = over {
        for node in l.ir.overlay.iter().filter(|n| !is_chrome(n)) {
            draw_overlay_node(canvas, &ctx, node)?;
        }
        effects::draw_transition(canvas, t, time, width, height)?;
        if include_chrome {
            for node in l.ir.overlay.iter().filter(|n| is_chrome(n)) {
                draw_overlay_node(canvas, &ctx, node)?;
            }
        }
        return Ok(());
    }
    for node in &l.ir.overlay {
        if include_chrome || !is_chrome(node) {
            draw_overlay_node(canvas, &ctx, node)?;
        }
    }
    Ok(())
}

/// Identifies the sharp overlay chrome composited once after shutter accumulation.
fn is_chrome(node: &Node) -> bool {
    matches!(node, Node::Rail(_) | Node::Captions(_) | Node::EndCard(_))
}

thread_local! {
    /// The one-colour shader `exact_colour` builds from (compiled once per thread).
    static SOLID_COLOUR: Option<skia_safe::RuntimeEffect> = skia_safe::RuntimeEffect::make_for_shader("uniform float4 c; half4 main(float2 p) { return half4(c); }", None).ok();
}

/// A shader that paints one translucent colour, or None for an opaque or fully transparent colour (a plain paint is exact
/// there). Skia's CPU pipeline blends a plain translucent colour in 8 bits with truncation, one level darker than Chrome's
/// rounding compositor on a flat dark pixel (0.005 SSIM); a runtime-effect shader is blended in floating point and rounded.
/// The premultiplied colour is rounded to 8 bits first (half up), as Chrome's GPU raster draws a translucent solid fill from
/// 8-bit premultiplied vertex colours: a #0A0A0B fill at 50% adds 5, 5, 6 (not 5, 5, 5.5), which moved a dark pixel's blue
/// level by one on the still-talking scrim (frame 19 SSIM 0.99685 > 0.99776).
pub(crate) fn exact_colour(colour: skia_safe::Color) -> Option<skia_safe::Shader> {
    if colour.a() == 255 || colour.a() == 0 {
        return None;
    }
    let a = f32::from(colour.a()) / 255.0;
    let q = |c: u8| (f32::from(c) * f32::from(colour.a()) / 255.0 + 0.5).floor() / 255.0;
    let premul = [q(colour.r()), q(colour.g()), q(colour.b()), a];
    let uniform: Vec<u8> = premul.iter().flat_map(|v| v.to_le_bytes()).collect();
    SOLID_COLOUR.with(|effect| {
        effect
            .as_ref()
            .and_then(|e| e.make_shader(skia_safe::Data::new_copy(&uniform), &[], None))
    })
}

thread_local! {
    /// The Bayer dither wrapper `chrome_dither` builds from (compiled once per thread).
    static CHROME_DITHER: Option<skia_safe::RuntimeEffect> = skia_safe::RuntimeEffect::make_for_shader(
        "uniform shader g; uniform float3x3 m;\n\
         half4 main(float2 p) {\n\
             half4 c = g.eval(p);\n\
             float2 d = floor((m * float3(p, 1.0)).xy);\n\
             float xa = mod(d.x, 2.0); float xb = mod(floor(d.x / 2.0), 2.0); float xc = mod(floor(d.x / 4.0), 2.0);\n\
             float ya = mod(d.y, 2.0); float yb = mod(floor(d.y / 2.0), 2.0); float yc = mod(floor(d.y / 4.0), 2.0);\n\
             float v = ya * 32.0 + xa * 16.0 + yb * 8.0 + xb * 4.0 + yc * 2.0 + xc;\n\
             half n = half((v / 64.0 - 63.0 / 128.0) / 255.0);\n\
             return half4(clamp(c.rgb + half3(n), half3(0.0), half3(c.a)), c.a);\n\
         }", None).ok();
}

/// Wraps a gradient shader so it is dithered the way Chrome's GPU raster dithers it: the 8 x 8 ordered matrix with
/// the row bit taken from the device row alone (Chrome's output measured on a gradient: odd rows high, even rows low), not
/// Skia's CPU matrix, which takes it from `x ^ y` and makes a checkerboard. The noise (-63/128 to +63/128 of one level)
/// is added to the premultiplied colour before the blend, as Skia's own dither stage does. `ctm` is the canvas matrix
/// the shader is drawn under (the matrix follows device pixels, starting at the device origin: Chrome dithers in its
/// raster layer's own pixels, and every caller is in the root layer). Returns the shader unchanged when the effect is
/// missing.
pub(crate) fn chrome_dither(
    shader: skia_safe::Shader,
    ctm: &skia_safe::Matrix,
) -> skia_safe::Shader {
    let mut m = [0.0f32; 9];
    ctm.get_9(&mut m);
    // Skia's 3x3 is row-major (scaleX, skewX, transX / skewY, scaleY, transY / persp); SkSL float3x3 is column-major.
    let column_major = [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
    let uniform: Vec<u8> = column_major.iter().flat_map(|v| v.to_le_bytes()).collect();
    CHROME_DITHER
        .with(|e| {
            e.as_ref().and_then(|e| {
                e.make_shader(
                    skia_safe::Data::new_copy(&uniform),
                    &[skia_safe::runtime_effect::ChildPtr::Shader(shader.clone())],
                    None,
                )
            })
        })
        .unwrap_or(shader)
}

thread_local! {
    /// The identity colour filter `rounding_layer_paint` puts on a layer's restore (compiled once per thread).
    static IDENTITY_FILTER: Option<skia_safe::RuntimeEffect> = skia_safe::RuntimeEffect::make_for_color_filter("half4 main(half4 c) { return c; }", None).ok();
}

/// The paint a compositing layer is restored with at `alpha`. Skia restores a plain layer through its legacy 8-bit sprite
/// blitter, which truncates (`(d * (256 - a)) >> 8`); the reference Chrome (swangle, GPU raster) blends a layer in floating
/// point and rounds. An identity runtime colour filter sends the restore through the float pipeline, which rounds as it does.
pub(crate) fn rounding_layer_paint(alpha: f32) -> skia_safe::Paint {
    let mut paint = skia_safe::Paint::default();
    paint.set_alpha_f(alpha);
    if let Some(filter) = IDENTITY_FILTER.with(|e| {
        e.as_ref()
            .and_then(|e| e.make_color_filter(skia_safe::Data::new_empty(), None))
    }) {
        paint.set_color_filter(filter);
    }
    paint
}

/// Stage siblings in drawing order: by svg or image `layer` (groups count as layer 0), document order breaking ties.
fn stage_order(nodes: &[Node]) -> Vec<&Node> {
    let mut ordered: Vec<&Node> = nodes.iter().collect();
    ordered.sort_by_key(|n| match n {
        Node::Svg(s) => s.layer,
        Node::Image(i) => i.layer,
        _ => 0,
    });
    ordered
}

/// Applies a placed node's transform: translate, scale (uniform times the per-axis factors), then rotation in degrees.
pub(crate) fn apply_placement(canvas: &Canvas, t: &NodeTransform) {
    canvas.translate((t.x as f32, t.y as f32));
    canvas.scale(((t.scale * t.scale_x) as f32, (t.scale * t.scale_y) as f32));
    canvas.rotate(t.rotation as f32, None);
}

/// Runs `body` inside a group opacity: a layer when it is partial, nothing at all when it is zero.
pub(crate) fn with_opacity(canvas: &Canvas, opacity: f64, body: impl FnOnce()) {
    if opacity <= 0.0 {
        return;
    }
    if opacity < 1.0 {
        canvas.save_layer(
            &skia_safe::canvas::SaveLayerRec::default()
                .paint(&rounding_layer_paint(opacity as f32)),
        );
        body();
        canvas.restore();
    } else {
        body();
    }
}

/// [`with_opacity`] for a body that can fail; the layer is restored before the error is returned.
fn try_with_opacity(
    canvas: &Canvas,
    opacity: f64,
    body: impl FnOnce() -> Result<(), RenderError>,
) -> Result<(), RenderError> {
    let mut result = Ok(());
    with_opacity(canvas, opacity, || result = body());
    result
}

/// Draws one stage node in scene space.
fn draw_stage_node(
    canvas: &Canvas,
    l: &Loaded,
    node: &Node,
    time: f64,
    frame: u32,
    view: &StageView,
) -> Result<(), RenderError> {
    let dur = l.ir.film.duration_frames.0;
    match node {
        // `/10`: an svg node seen through a 3D camera angle.
        Node::Svg(n) if n.projection.is_some() => {
            return projection::draw_projected_svg_node(
                canvas,
                l,
                n,
                frame,
                time,
                (view.width, view.height),
            )
        }
        Node::Svg(n) => draw_svg_node(canvas, l, n, frame, time),
        Node::Image(n) => draw_image_node(canvas, l, n, frame, time),
        // A video node is drawn in frame pixels; the loader allows it only in the underlay (and the overlay), never the stage.
        Node::Video(n) => return draw_video_node(canvas, l, n, view.format, frame, time),
        Node::Stage3d(n) => return draw_stage3d_node(canvas, l, n, frame, view),
        Node::Group(g) => {
            if !eval::is_visible(g.visible.as_ref(), frame) {
                return Ok(());
            }
            let t = group_transform(g, time, dur);
            canvas.save();
            apply_placement(canvas, &t);
            let result = try_with_opacity(canvas, t.opacity, || {
                stage_order(&g.children)
                    .into_iter()
                    .try_for_each(|child| draw_stage_node(canvas, l, child, time, frame, view))
            });
            canvas.restore();
            return result;
        }
        // The loader refuses overlay kinds on the stage.
        _ => {}
    }
    Ok(())
}

/// Draws a top-level `/7` underlay group as Chrome composites a layer it does not re-raster when it scales: the children
/// are drawn in frame pixels without the group's transform, then the result is placed through the transform (scale, x, y,
/// rotation) with bilinear sampling at the group's opacity. A theme texture under the end card's 1% push is drawn this way
/// (redrawing its 0.25 px lines at the new scale measured SSIM 0.960 against Chrome, resampling 0.996). At the identity
/// transform the children are drawn directly, which gives the same pixels.
fn draw_underlay_layer(
    canvas: &Canvas,
    l: &Loaded,
    g: &GroupNode,
    time: f64,
    frame: u32,
    view: &StageView,
) -> Result<(), RenderError> {
    if !eval::is_visible(g.visible.as_ref(), frame) {
        return Ok(());
    }
    let t = group_transform(g, time, l.ir.film.duration_frames.0);
    if t.opacity <= 0.0 {
        return Ok(());
    }
    let identity = t.x == 0.0
        && t.y == 0.0
        && t.scale * t.scale_x == 1.0
        && t.scale * t.scale_y == 1.0
        && t.rotation == 0.0;
    if identity {
        return try_with_opacity(canvas, t.opacity, || {
            stage_order(&g.children)
                .into_iter()
                .try_for_each(|child| draw_stage_node(canvas, l, child, time, frame, view))
        });
    }
    let info = skia_safe::ImageInfo::new_n32_premul((view.width as i32, view.height as i32), None);
    let mut layer = canvas
        .new_surface(&info, None)
        .or_else(|| skia_safe::surfaces::raster(&info, None, None))
        .ok_or_else(|| RenderError::Skia("cannot allocate the underlay layer".into()))?;
    for child in stage_order(&g.children) {
        draw_stage_node(layer.canvas(), l, child, time, frame, view)?;
    }
    let image = layer.image_snapshot();
    canvas.save();
    apply_placement(canvas, &t);
    let sampling =
        skia_safe::SamplingOptions::new(skia_safe::FilterMode::Linear, skia_safe::MipmapMode::None);
    canvas.draw_image_with_sampling_options(
        &image,
        (0.0, 0.0),
        sampling,
        Some(&rounding_layer_paint(t.opacity as f32)),
    );
    canvas.restore();
    Ok(())
}

/// Draws the Three stage: the rasterizer renders its own layer under the document camera, composited over what the canvas holds in frame pixels (the camera transform the SVG planes use is set aside), at the node's opacity.
fn draw_stage3d_node(
    canvas: &Canvas,
    l: &Loaded,
    n: &Stage3dNode,
    frame: u32,
    view: &StageView,
) -> Result<(), RenderError> {
    if !eval::is_visible(n.visible.as_ref(), frame) {
        return Ok(());
    }
    let opacity = n.opacity.unwrap_or(1.0);
    if opacity <= 0.0 {
        return Ok(());
    }
    let Some(scene) = &l.stage3d else {
        return Err(RenderError::Unsupported(format!(
            "stage3d node {:?} was not prepared at load",
            n.id
        )));
    };
    let size = (
        f64::from(l.ir.scene.width.0),
        f64::from(l.ir.scene.height.0),
    );
    let cpu = || scene.render_layer(frame, &view.pose, size, view.width, view.height);
    #[cfg(feature = "wgpu-stage")]
    let layer = match &l.stage_gpu {
        Some(gpu) => gpu.render_layer(scene, frame, &view.pose, size, (view.width, view.height)),
        None => cpu(),
    };
    #[cfg(not(feature = "wgpu-stage"))]
    let layer = cpu();
    let layer = layer.map_err(|e| RenderError::Stage3d(format!("{}: {e}", n.id)))?;
    let Some(layer) = layer else {
        return Ok(());
    };
    // Past the end card's first frame Chrome draws the held stage canvas through the push's scale transform, which resamples it.
    let layer = if end_card_resamples_stage(l, frame) {
        hold::resample_held_stage(layer)
    } else {
        layer
    };
    let info = ImageInfo::new(
        (layer.width as i32, layer.height as i32),
        ColorType::RGBA8888,
        AlphaType::Premul,
        None,
    );
    let image =
        images::raster_from_data(&info, Data::new_copy(&layer.rgba), layer.width as usize * 4)
            .ok_or_else(|| RenderError::Skia("cannot wrap the Three stage layer".into()))?;
    canvas.save();
    canvas.reset_matrix();
    let mut paint = Paint::default();
    paint.set_alpha_f(opacity as f32);
    canvas.draw_image(&image, (layer.x as f32, layer.y as f32), Some(&paint));
    canvas.restore();
    Ok(())
}

/// Whether `frame` lies past the first frame of an end card: the slow push (`Film.tsx`) is then a scale other than one, and the
/// compositor samples the held stage canvas through it (`hold::resample_held_stage`). The card's first frame has scale exactly one.
fn end_card_resamples_stage(l: &Loaded, frame: u32) -> bool {
    l.ir.overlay.iter().any(|n| match n {
        Node::EndCard(e) => e.visible.as_ref().is_some_and(|v| frame > v.from_frame.0),
        _ => false,
    })
}

/// A group's resolved transform at a frame.
fn group_transform(g: &GroupNode, time: f64, dur: u32) -> NodeTransform {
    let base = NodeTransform::placed(g.x, g.y, g.scale, g.rotation);
    eval::placed_transform_at(base, g.opacity, &g.tracks, time, dur)
}

/// Draws an SVG asset placed on the stage with its element states for the frame.
pub(crate) fn draw_svg_node(canvas: &Canvas, l: &Loaded, n: &SvgNode, frame: u32, time: f64) {
    if !eval::is_visible(n.visible.as_ref(), frame) {
        return;
    }
    let Some(doc) = l.svgs.get(&n.asset) else {
        return;
    };
    let dur = l.ir.film.duration_frames.0;
    let base = NodeTransform::placed(n.x, n.y, n.scale, n.rotation);
    let t = eval::placed_transform_at(base, n.opacity, &n.tracks, time, dur);
    let states = eval::element_states_at(n, time, dur);
    canvas.save();
    apply_placement(canvas, &t);
    with_opacity(canvas, t.opacity, || {
        svg::draw_document(
            canvas,
            &svg::SvgDraw {
                doc,
                states: &states,
                fonts: &l.fonts,
                chrome_dither: dithers_like_chrome(n),
            },
        );
    });
    canvas.restore();
}

/// Whether a stage node's gradients are dithered with Chrome's matrix from the frame's corner. A scene film's assets are drawn in
/// the page's root layer, where it starts there (still-talking: phase 0 on every asset gradient). The node-graph film's canvas
/// (the emitter's `canvas` node) keeps Skia's own dither: its cards are layers of their own in Chrome, and the phase that gained
/// 0.0007 SSIM on the iona-receive fixture (the device pixel below each card's translation) dropped `node-graph-flat` long frame 250
/// of `node_graph_native.journey.ts` to 0.99489, under its 0.995 bar.
fn dithers_like_chrome(n: &SvgNode) -> bool {
    n.id != "canvas"
}

/// How a picture is sampled at a given device scale, matched to how Chrome paints an SVG `<image>` in the
/// Remotion render: bilinear when the picture is enlarged (measured closer to Chrome than Mitchell or
/// Catmull-Rom cubics), bilinear on the nearest mipmap level when it is reduced (the same measured parity
/// as blending two levels, at about two thirds of the cost; without mipmaps parity falls to 0.988 SSIM).
fn image_sampling(device_scale: f64) -> SamplingOptions {
    if device_scale > 1.0 {
        SamplingOptions::new(FilterMode::Linear, MipmapMode::None)
    } else {
        SamplingOptions::new(FilterMode::Linear, MipmapMode::Nearest)
    }
}

/// Draws a picture placed on the stage: the node placement, then its element state about its origin, then the image
/// stretched over the `width` x `height` box centred there, with straight alpha blended over what is below (SceneView's
/// `<image preserveAspectRatio="none">`). Opacity is the node's (a layer, like an svg node) times the element's own.
fn draw_image_node(canvas: &Canvas, l: &Loaded, n: &ImageNode, frame: u32, time: f64) {
    if !eval::is_visible(n.visible.as_ref(), frame) {
        return;
    }
    let Some(image) = l.images.get(&n.asset) else {
        return;
    };
    let dur = l.ir.film.duration_frames.0;
    let base = NodeTransform::placed(n.x, n.y, n.scale, n.rotation);
    let t = eval::placed_transform_at(base, n.opacity, &n.tracks, time, dur);
    let state = eval::element_states_of_at(&n.element_tracks, time, dur)
        .remove(&n.element)
        .unwrap_or_default();
    let element_opacity = state.opacity.unwrap_or(1.0);
    if element_opacity <= 0.0 {
        return;
    }
    canvas.save();
    apply_placement(canvas, &t);
    with_opacity(canvas, t.opacity, || {
        canvas.save();
        canvas.concat(&svg::state_matrix(&state));
        let dst = Rect::from_xywh(
            (-n.width / 2.0) as f32,
            (-n.height / 2.0) as f32,
            n.width as f32,
            n.height as f32,
        );
        // Device pixels per image pixel along the smaller axis decide enlarging against reducing.
        let m = canvas.local_to_device_as_3x3();
        let axis = |a: f32, b: f32| f64::from(a).hypot(f64::from(b));
        let device_scale = (axis(m.scale_x(), m.skew_y()) * n.width / f64::from(image.width()))
            .min(axis(m.skew_x(), m.scale_y()) * n.height / f64::from(image.height()));
        let mut paint = Paint::default();
        paint.set_anti_alias(true);
        paint.set_alpha_f(element_opacity as f32);
        canvas.draw_image_rect_with_sampling_options(
            image,
            None,
            dst,
            image_sampling(device_scale),
            &paint,
        );
        canvas.restore();
    });
    canvas.restore();
}

/// What every overlay draw needs.
pub struct OverlayCtx<'a> {
    pub l: &'a Loaded,
    pub format: Format,
    pub frame: u32,
    pub time: f64,
    pub width: u32,
    pub height: u32,
}

impl OverlayCtx<'_> {
    /// The film length in frames.
    pub fn dur(&self) -> u32 {
        self.l.ir.film.duration_frames.0
    }

    /// The film's frame rate.
    pub fn fps(&self) -> u32 {
        self.l.ir.film.fps.0
    }

    /// The format's pixel scale against its reference width (1920 long, 1080 reel), as `useLayout().px`.
    pub fn k(&self) -> f64 {
        let reference = match self.format {
            Format::Long => 1920.0,
            Format::Reel => 1080.0,
        };
        f64::from(self.width) / reference
    }
}

/// Draws one overlay node in frame pixels; only a video node can fail (its frame could not be decoded).
fn draw_overlay_node(canvas: &Canvas, ctx: &OverlayCtx, node: &Node) -> Result<(), RenderError> {
    let time = ctx.time;
    match node {
        Node::Group(g) => {
            if !eval::is_visible(g.visible.as_ref(), ctx.frame) {
                return Ok(());
            }
            let t = group_transform(g, time, ctx.dur());
            canvas.save();
            apply_placement(canvas, &t);
            // From `/12` a group may clip its children to a box in its own coordinates (a footage hero's inset or anchored
            // panel, Film.tsx's `overflow: hidden`).
            if let Some(b) = g.clip.as_ref().and_then(|c| ctx.format.pick(c)) {
                canvas.clip_rect(
                    Rect::from_xywh(b.x as f32, b.y as f32, b.w as f32, b.h as f32),
                    skia_safe::ClipOp::Intersect,
                    true,
                );
            }
            let result = try_with_opacity(canvas, t.opacity, || {
                g.children
                    .iter()
                    .try_for_each(|child| draw_overlay_node(canvas, ctx, child))
            });
            canvas.restore();
            return result;
        }
        Node::Rect(r) => draw_rect_node(canvas, ctx, r),
        Node::Text(t) => draw_text_node(canvas, ctx, t),
        Node::Rail(r) => chrome::draw_rail(canvas, ctx, r),
        Node::Captions(c) => chrome::draw_captions(canvas, ctx, c),
        Node::EndCard(e) => chrome::draw_end_card(canvas, ctx, e),
        // From `/8` an svg node may sit in the overlay (a device drawn in a card), in frame pixels.
        Node::Svg(n) => draw_svg_node(canvas, ctx.l, n, ctx.frame, time),
        // From `/9` a video node (footage) may sit in the overlay, in frame pixels.
        Node::Video(n) => return draw_video_node(canvas, ctx.l, n, ctx.format, ctx.frame, time),
        // From `/11` an image node (an image overlay clip) may sit in the overlay, in frame pixels.
        Node::Image(n) => draw_image_node(canvas, ctx.l, n, ctx.frame, time),
        // The loader refuses stage3d nodes in the overlay.
        Node::Stage3d(_) => {}
    }
    Ok(())
}

/// Draws a video node in frame pixels: the source frame its `frames` track names at this time (rounded to the nearest whole
/// frame, held inside the clip) stretched over its placement box, under its tracks (offset, then scale and rotation about
/// the box centre, as a rect) and its opacity. The decoded frame is opaque and sampled bilinearly, as Chrome draws the frame
/// image `<OffthreadVideo>` gives it.
fn draw_video_node(
    canvas: &Canvas,
    l: &Loaded,
    n: &VideoNode,
    format: Format,
    frame: u32,
    time: f64,
) -> Result<(), RenderError> {
    if !eval::is_visible(n.visible.as_ref(), frame) {
        return Ok(());
    }
    let Some(b) = format.pick(&n.placement) else {
        return Ok(());
    };
    let Some(footage) = l.videos.get(&n.asset) else {
        return Err(RenderError::Unsupported(format!(
            "video node {:?}: its footage {:?} was not opened",
            n.id, n.asset
        )));
    };
    let t = eval::boxed_transform_at(n.opacity, &n.tracks, time, l.ir.film.duration_frames.0);
    if t.opacity <= 0.0 {
        return Ok(());
    }
    let value = eval::track::sample_at(&n.frames, time, l.ir.film.duration_frames.0);
    let index = value
        .round()
        .clamp(0.0, f64::from(footage.frame_count() - 1)) as u32;
    let image = footage.frame(index).map_err(|reason| RenderError::Asset {
        id: n.asset.clone(),
        path: footage.ir_path().to_string(),
        reason,
    })?;
    canvas.save();
    apply_boxed(canvas, &t, b.x, b.y, b.w, b.h);
    let dst = Rect::from_xywh(b.x as f32, b.y as f32, b.w as f32, b.h as f32);
    let mut paint = Paint::default();
    paint.set_anti_alias(true);
    if t.opacity < 1.0 {
        paint.set_alpha_f(t.opacity as f32);
    }
    // Bilinear, as Chrome samples the enlarged frame image (Mitchell and Catmull-Rom cubics measured further from it).
    canvas.draw_image_rect_with_sampling_options(
        &image,
        None,
        dst,
        SamplingOptions::new(FilterMode::Linear, MipmapMode::None),
        &paint,
    );
    canvas.restore();
    Ok(())
}

/// Positions a boxed node: its track offset, then its scale and rotation about the box centre.
fn apply_boxed(canvas: &Canvas, t: &NodeTransform, x: f64, y: f64, w: f64, h: f64) {
    let (cx, cy) = ((x + w / 2.0) as f32, (y + h / 2.0) as f32);
    let mut m = Matrix::translate((t.x as f32, t.y as f32));
    m.pre_translate((cx, cy));
    m.pre_rotate(t.rotation as f32, None);
    m.pre_scale(
        ((t.scale * t.scale_x) as f32, (t.scale * t.scale_y) as f32),
        None,
    );
    m.pre_translate((-cx, -cy));
    canvas.concat(&m);
}

/// Draws a rounded rectangle node with its fill and centred stroke.
fn draw_rect_node(canvas: &Canvas, ctx: &OverlayCtx, r: &RectNode) {
    if !eval::is_visible(r.visible.as_ref(), ctx.frame) {
        return;
    }
    let Some(b) = ctx.format.pick(&r.placement) else {
        return;
    };
    let t = eval::boxed_transform_at(r.opacity, &r.tracks, ctx.time, ctx.dur());
    canvas.save();
    apply_boxed(canvas, &t, b.x, b.y, b.w, b.h);
    with_opacity(canvas, t.opacity, || {
        let rect = Rect::from_xywh(b.x as f32, b.y as f32, b.w as f32, b.h as f32);
        let rr = RRect::new_rect_xy(rect, r.radius as f32, r.radius as f32);
        if let Some(fill) = &r.fill {
            let mut p = Paint::default();
            p.set_anti_alias(true);
            p.set_color(to_color(ir_color(fill)));
            canvas.draw_rrect(rr, &p);
        }
        if let Some(g) = &r.gradient {
            draw_gradient(canvas, rr, b.y, b.h, g);
        }
        if let Some(stroke) = &r.stroke {
            let mut p = Paint::default();
            p.set_anti_alias(true);
            p.set_style(paint::Style::Stroke);
            p.set_stroke_width(stroke.width as f32);
            p.set_color(to_color(ir_color(&stroke.color)));
            canvas.draw_rrect(rr, &p);
        }
    });
    canvas.restore();
}

/// Paints a vertical gradient (offset 0 at the box top, 1 at its bottom) into a rounded rectangle, dithered.
fn draw_gradient(
    canvas: &Canvas,
    rr: RRect,
    top: f64,
    height: f64,
    g: &aideos_render_ir::types::Gradient,
) {
    let colors: Vec<Color4f> = g
        .stops
        .iter()
        .map(|s| svg::color4f(ir_color(&s.color)))
        .collect();
    let pos: Vec<f32> = g.stops.iter().map(|s| s.offset as f32).collect();
    let gradient = Gradient::new(
        Colors::new(&colors, Some(&pos), TileMode::Clamp, None),
        Interpolation::default(),
    );
    let ends = ((0.0, top as f32), (0.0, (top + height) as f32));
    if let Some(shader) = shaders::linear_gradient(ends, &gradient, None) {
        let mut p = Paint::default();
        p.set_anti_alias(true);
        p.set_shader(chrome_dither(shader, &canvas.local_to_device_as_3x3()));
        canvas.draw_rrect(rr, &p);
    }
}

/// Maps the IR alignment to textlayout's.
fn text_align(a: Align) -> TextAlign {
    match a {
        Align::Left => TextAlign::Left,
        Align::Center => TextAlign::Center,
        Align::Right => TextAlign::Right,
    }
}

/// Builds the one text layout contract of a text node at a box font size, shared by drawing and glyph track validation.
pub(crate) fn text_spec(t: &TextNode, font_size: f64) -> TextSpec<'_> {
    TextSpec {
        text: &t.text,
        font: &t.font,
        size: font_size,
        color: ir_color(&t.color),
        letter_spacing: t.letter_spacing * font_size,
        line_height: Some(t.line_height),
        align: text_align(t.align),
        // `/9`: the node's CSS text-shadow, if any.
        shadows: t
            .shadow
            .iter()
            .map(|s| (ir_color(&s.color), s.dx, s.dy, s.blur))
            .collect(),
    }
}

/// Draws a text node wrapped to its box width, top-aligned in the box. Letter spacing is in ems.
fn draw_text_node(canvas: &Canvas, ctx: &OverlayCtx, t: &TextNode) {
    if !eval::is_visible(t.visible.as_ref(), ctx.frame) {
        return;
    }
    let Some(b) = ctx.format.pick(&t.placement) else {
        return;
    };
    let tr = eval::boxed_transform_at(t.opacity, &t.tracks, ctx.time, ctx.dur());
    canvas.save();
    apply_boxed(canvas, &tr, b.x, b.y, b.w, b.h);
    with_opacity(canvas, tr.opacity, || {
        let paragraph = ctx
            .l
            .fonts
            .paragraph(&text_spec(t, b.font_size), b.w as f32);
        if let Some(tracks) = t.glyph_tracks.as_ref().filter(|tracks| !tracks.is_empty()) {
            paragraph.paint_glyph_tracks(
                canvas,
                (b.x as f32, b.y as f32).into(),
                tracks,
                ctx.time,
                ctx.dur(),
            );
        } else {
            paragraph.paint(canvas, (b.x as f32, b.y as f32));
        }
    });
    canvas.restore();
}

#[cfg(test)]
mod tests {
    use super::*;
    use skia_safe::{surfaces, Color, Matrix};

    /// Draws `shader` over an 8 x 8 opaque surface cleared to `clear` and returns the red channel of every pixel, rows top to bottom.
    fn red_rows(shader: skia_safe::Shader, clear: Color) -> Vec<Vec<u8>> {
        let mut surface = surfaces::raster_n32_premul((8, 8)).expect("an 8 x 8 surface");
        surface.canvas().clear(clear);
        let mut paint = Paint::default();
        paint.set_shader(shader);
        surface.canvas().draw_rect(Rect::from_wh(8.0, 8.0), &paint);
        let info = ImageInfo::new((8, 8), ColorType::RGBA8888, AlphaType::Premul, None);
        let mut bytes = vec![0u8; 8 * 8 * 4];
        assert!(surface.read_pixels(&info, &mut bytes, 8 * 4, (0, 0)));
        bytes
            .chunks(8 * 4)
            .map(|row| row.chunks(4).map(|p| p[0]).collect())
            .collect()
    }

    /// An opaque grey half a level above 100 dithers by device row alone, as Chrome's gradients do (odd rows high, even rows low),
    /// where Skia's own CPU dither makes a checkerboard.
    #[test]
    fn a_flat_half_level_dithers_by_row_like_chrome() {
        let level = Color4f::new(100.5 / 255.0, 100.5 / 255.0, 100.5 / 255.0, 1.0);
        let stops = [level, level];
        let gradient = Gradient::new(
            Colors::new(&stops, None, TileMode::Clamp, None),
            Interpolation::default(),
        );
        let flat = shaders::linear_gradient(((0.0, 0.0), (8.0, 0.0)), &gradient, None)
            .expect("a gradient shader");
        let rows = red_rows(chrome_dither(flat, &Matrix::new_identity()), Color::BLACK);
        for (y, row) in rows.iter().enumerate() {
            let expected = if y % 2 == 1 { 101 } else { 100 };
            assert!(
                row.iter().all(|v| *v == expected),
                "row {y} was {row:?}, expected all {expected}"
            );
        }
    }

    /// A translucent solid colour is painted from its premultiplied colour rounded to 8 bits, as Chrome's GPU raster draws it:
    /// #0A0A0B at alpha 128 adds 5 to red and 6 to blue (11 * 128 / 255 = 5.52), over a grey 16 it gives 13 and 14.
    #[test]
    fn a_translucent_solid_adds_its_premultiplied_colour_rounded_to_8_bits() {
        let shader = exact_colour(Color::from_argb(128, 10, 10, 11))
            .expect("a translucent colour has a shader");
        let mut surface = surfaces::raster_n32_premul((1, 1)).expect("a 1 x 1 surface");
        surface.canvas().clear(Color::from_rgb(16, 16, 16));
        let mut paint = Paint::default();
        paint.set_shader(shader);
        surface.canvas().draw_rect(Rect::from_wh(1.0, 1.0), &paint);
        let info = ImageInfo::new((1, 1), ColorType::RGBA8888, AlphaType::Premul, None);
        let mut px = [0u8; 4];
        assert!(surface.read_pixels(&info, &mut px, 4, (0, 0)));
        assert_eq!((px[0], px[2]), (13, 14));
    }
}
