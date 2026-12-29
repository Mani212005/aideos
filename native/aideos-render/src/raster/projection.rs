//! File Description: Draws a stage svg node seen through a 3D camera angle (`aideos.render/10`, the node-graph camera angles of CanvasGraph) the way Chrome composites it. The asset's coordinates go through the projection's 3D matrix, the node placement and the stage camera, then the CSS perspective about the frame centre, as Chrome's `perspective` and `transform` compose them. Each top-level element the projection names as a layer is drawn as Chrome's compositor draws a layer under a perspective: rastered flat over its bounds at a whole-number scale (`cc::LayerImpl::GetIdealContentsScale`: the larger side of the projected unit square at the layer's origin, capped so five 256 pixel tiles cover the layer, rounded, at least 1), then the texture drawn through the projection with bilinear sampling and its element's opacity; other elements are drawn as vectors through the projection.
//! Inputs and outputs: a canvas positioned in scene space (the stage camera applied), the loaded film, the svg node, a frame time and the frame size -> pixels on the canvas.
//! Used by: crate::raster (stage drawing).

use std::collections::BTreeMap;

use aideos_render_ir::types::{LayerBounds, ProjectionLayer, SvgNode};
use skia_safe::{Canvas, FilterMode, ImageInfo, MipmapMode, SamplingOptions, M44};

use super::{apply_placement, rounding_layer_paint, svg, with_opacity, Loaded};
use crate::eval::{self, ElementState, NodeTransform};
use crate::renderer::RenderError;
use crate::svg::Element;

/// The 4 x 4 identity, column-major.
const IDENTITY: [f64; 16] = [
    1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
];

/// cc's default tile size, from which its perspective raster scale cap is derived (`(256 - 2) * 5` pixels per layer side).
const TILE_COVER: f64 = (256.0 - 2.0) * 5.0;

/// The CSS perspective of distance `d` frame pixels about the point `(cx, cy)`, as a matrix in device pixels (none for 0).
fn perspective_about(d: f64, cx: f32, cy: f32) -> M44 {
    if d <= 0.0 {
        return M44::new_identity();
    }
    let p = M44::row_major(&[
        1.0,
        0.0,
        0.0,
        0.0,
        0.0,
        1.0,
        0.0,
        0.0,
        0.0,
        0.0,
        1.0,
        0.0,
        0.0,
        0.0,
        (-1.0 / d) as f32,
        1.0,
    ]);
    M44::concat(
        &M44::concat(&M44::translate(cx, cy, 0.0), &p),
        &M44::translate(-cx, -cy, 0.0),
    )
}

/// A point of a layer's own space mapped through a 4 x 4 to the device, with the perspective divide (None behind the eye).
fn project(m: &M44, x: f32, y: f32) -> Option<(f64, f64)> {
    let v = m.map(x, y, 0.0, 1.0);
    (v.w > 0.0).then(|| (f64::from(v.x / v.w), f64::from(v.y / v.w)))
}

/// The scale Chrome rasters a layer at under a perspective (`cc::LayerImpl::GetIdealContentsScale`): the larger side of the
/// bounding box of the projected unit square at the layer's origin, capped so five tiles cover the layer's larger side,
/// rounded to a whole number and at least the device scale of 1.
pub fn chrome_raster_scale(layer_to_device: &M44, width: f64, height: f64) -> f64 {
    let corners: Vec<(f64, f64)> = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
        .iter()
        .filter_map(|&(x, y)| project(layer_to_device, x, y))
        .collect();
    if corners.len() < 4 {
        return 1.0;
    }
    let span = |pick: fn(&(f64, f64)) -> f64| {
        let values: Vec<f64> = corners.iter().map(pick).collect();
        values.iter().cloned().fold(f64::MIN, f64::max)
            - values.iter().cloned().fold(f64::MAX, f64::min)
    };
    let approximate = span(|p| p.0).max(span(|p| p.1));
    let cap = (TILE_COVER / width).min(TILE_COVER / height);
    approximate.min(cap).round().max(1.0)
}

/// `cc::TileSizeCalculator::CalculateTileSize` for GPU raster (one border texel, the viewport as the base tile size, device
/// scale 1): the tile size of a layer whose content is `content` pixels at its raster scale.
pub fn gpu_tile_size(content: (i64, i64), viewport: (i64, i64)) -> (i64, i64) {
    let round_up = |v: i64, m: i64| (v + m - 1) / m * m;
    let gpu_tile = |base: (i64, i64)| {
        let divisor = if content.0 <= base.0 / 4 {
            1
        } else if content.0 <= base.0 / 2 {
            2
        } else {
            4
        };
        let height = round_up(base.1, divisor) / divisor;
        (round_up(base.0 + 2, 32), round_up(height + 2, 32))
    };
    let mut tile = gpu_tile(viewport);
    if content.0 > tile.0 {
        tile = gpu_tile(((viewport.0 + 1) / 2, viewport.1));
    }
    let clamp = |c: i64, t: i64| if c < t { round_up(c, 64).min(t) } else { t };
    (
        round_up(clamp(content.0, tile.0), 4),
        round_up(clamp(content.1, tile.1), 4),
    )
}

/// `cc::TilingData`'s tile index of a content pixel along one axis (one border texel).
fn tile_index(position: i64, tile: i64, total: i64) -> i64 {
    let tiles = (1 + (total - 1 - 2) / (tile - 2)).max(1);
    if tiles <= 1 {
        return 0;
    }
    ((position - 1) / (tile - 2)).clamp(0, tiles - 1)
}

/// How many raster tiles of a layer its visible part covers: the frame's viewport projected back onto the layer's plane
/// (`cc`'s visible layer rect, enclosing whole units, inside the bounds), scaled to its raster scale, against the tile grid.
fn visible_tiles(
    layer_to_device: &M44,
    bounds: &LayerBounds,
    scale: f64,
    viewport: (u32, u32),
) -> i64 {
    // The plane z = 0 of the layer as a homography to the screen: columns x, y and w, rows x, y and w.
    let r = |row: usize, col: usize| f64::from(layer_to_device.rc(row, col));
    let h = [
        [r(0, 0), r(0, 1), r(0, 3)],
        [r(1, 0), r(1, 1), r(1, 3)],
        [r(3, 0), r(3, 1), r(3, 3)],
    ];
    let det = h[0][0] * (h[1][1] * h[2][2] - h[1][2] * h[2][1])
        - h[0][1] * (h[1][0] * h[2][2] - h[1][2] * h[2][0])
        + h[0][2] * (h[1][0] * h[2][1] - h[1][1] * h[2][0]);
    if det.abs() < 1e-12 {
        return 1;
    }
    let inv = [
        [
            (h[1][1] * h[2][2] - h[1][2] * h[2][1]) / det,
            (h[0][2] * h[2][1] - h[0][1] * h[2][2]) / det,
            (h[0][1] * h[1][2] - h[0][2] * h[1][1]) / det,
        ],
        [
            (h[1][2] * h[2][0] - h[1][0] * h[2][2]) / det,
            (h[0][0] * h[2][2] - h[0][2] * h[2][0]) / det,
            (h[0][2] * h[1][0] - h[0][0] * h[1][2]) / det,
        ],
        [
            (h[1][0] * h[2][1] - h[1][1] * h[2][0]) / det,
            (h[0][1] * h[2][0] - h[0][0] * h[2][1]) / det,
            (h[0][0] * h[1][1] - h[0][1] * h[1][0]) / det,
        ],
    ];
    let (vw, vh) = (f64::from(viewport.0), f64::from(viewport.1));
    let mut lo = (f64::MAX, f64::MAX);
    let mut hi = (f64::MIN, f64::MIN);
    for (sx, sy) in [(0.0, 0.0), (vw, 0.0), (vw, vh), (0.0, vh)] {
        let p = [
            inv[0][0] * sx + inv[0][1] * sy + inv[0][2],
            inv[1][0] * sx + inv[1][1] * sy + inv[1][2],
            inv[2][0] * sx + inv[2][1] * sy + inv[2][2],
        ];
        if p[2] <= 0.0 {
            // A viewport corner beyond the plane's horizon: the whole layer may be visible.
            lo = (0.0, 0.0);
            hi = (bounds.width, bounds.height);
            break;
        }
        let (x, y) = (p[0] / p[2], p[1] / p[2]);
        lo = (lo.0.min(x), lo.1.min(y));
        hi = (hi.0.max(x), hi.1.max(y));
    }
    let (x0, y0) = (lo.0.floor().max(0.0), lo.1.floor().max(0.0));
    let (x1, y1) = (
        hi.0.ceil().min(bounds.width.ceil()),
        hi.1.ceil().min(bounds.height.ceil()),
    );
    if x1 <= x0 || y1 <= y0 {
        return 0;
    }
    let content = (
        (bounds.width * scale).ceil() as i64,
        (bounds.height * scale).ceil() as i64,
    );
    let tile = gpu_tile_size(content, (i64::from(viewport.0), i64::from(viewport.1)));
    let (cx0, cy0) = ((x0 * scale).floor() as i64, (y0 * scale).floor() as i64);
    let (cx1, cy1) = (
        ((x1 * scale).ceil() as i64).min(content.0),
        ((y1 * scale).ceil() as i64).min(content.1),
    );
    let columns = tile_index(cx1 - 1, tile.0, content.0) - tile_index(cx0, tile.0, content.0) + 1;
    let rows = tile_index(cy1 - 1, tile.1, content.1) - tile_index(cy0, tile.1, content.1) + 1;
    columns * rows
}

/// A layer's bounds at a frame: the last bounds keyframe at or before it (the first before any).
fn bounds_at(layer: &ProjectionLayer, time: f64) -> Option<&LayerBounds> {
    layer
        .bounds
        .iter()
        .rev()
        .find(|b| f64::from(b.frame.0) <= time)
        .or_else(|| layer.bounds.first())
}

/// Everything drawing one composited layer needs.
struct LayerDraw<'a> {
    l: &'a Loaded,
    doc: &'a crate::svg::SvgDocument,
    states: &'a BTreeMap<String, ElementState>,
    /// Asset units to device pixels.
    to_device: M44,
    /// The frame's size in pixels (the viewport Chrome clips layers to).
    viewport: (u32, u32),
}

/// Draws the top-level element `index` as one Chrome layer: rastered at its whole-number scale over its bounds without its
/// own transform and opacity, then the texture drawn through its transform and the projection, at its opacity.
fn draw_layer(
    canvas: &Canvas,
    d: &LayerDraw,
    index: usize,
    element: &Element,
    layer: &ProjectionLayer,
    bounds: &LayerBounds,
) -> Result<(), RenderError> {
    let id = element.id.clone().unwrap_or_default();
    let state = d.states.get(&id).cloned().unwrap_or_default();
    let opacity = state.opacity.unwrap_or(element.opacity);
    if opacity <= 0.0 || element.hidden {
        return Ok(());
    }
    let own = M44::from(svg::state_matrix(&state));
    let layer_to_device = M44::concat(
        &M44::concat(&d.to_device, &own),
        &M44::translate(bounds.x as f32, bounds.y as f32, 0.0),
    );
    let scale = chrome_raster_scale(&layer_to_device, bounds.width, bounds.height);
    let (w, h) = (
        (bounds.width * scale).ceil() as i32,
        (bounds.height * scale).ceil() as i32,
    );
    let info = ImageInfo::new_n32_premul((w.max(1), h.max(1)), None);
    let mut surface = skia_safe::surfaces::raster(&info, None, None)
        .ok_or_else(|| RenderError::Skia("cannot allocate a projected layer".into()))?;
    let lc = surface.canvas();
    lc.clear(skia_safe::Color::TRANSPARENT);
    lc.scale((scale as f32, scale as f32));
    lc.translate((-bounds.x as f32, -bounds.y as f32));
    // The element's transform and opacity belong to the layer, so its content is drawn without them.
    let mut lifted = d.states.clone();
    lifted.insert(
        id,
        ElementState {
            opacity: Some(1.0),
            translate_x: 0.0,
            translate_y: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            rotate: 0.0,
            ..state
        },
    );
    svg::draw_top_level(
        lc,
        &svg::SvgDraw {
            doc: d.doc,
            states: &lifted,
            fonts: &d.l.fonts,
            chrome_dither: false,
        },
        index,
    );
    let mut image = surface.image_snapshot();
    let sampling = SamplingOptions::new(FilterMode::Linear, MipmapMode::None);
    // Through a render surface: the texture is drawn flat into a surface of one pixel per unit first (cc's contents scale of a
    // surface under a perspective is the device scale), then the surface is what the projection draws. Viz skips that pass
    // when it holds a single quad (`SkiaRenderer::CanPassBeDrawnDirectly`) and draws the one tile straight through the
    // projection, so the step is taken only when the layer's visible part spans more than one raster tile.
    let mut texture_scale = scale;
    if layer.surface == Some(true) && visible_tiles(&layer_to_device, bounds, scale, d.viewport) > 1
    {
        let (sw, sh) = (bounds.width.ceil() as i32, bounds.height.ceil() as i32);
        let info = ImageInfo::new_n32_premul((sw.max(1), sh.max(1)), None);
        let mut flat = skia_safe::surfaces::raster(&info, None, None)
            .ok_or_else(|| RenderError::Skia("cannot allocate a render surface".into()))?;
        flat.canvas().clear(skia_safe::Color::TRANSPARENT);
        flat.canvas()
            .scale(((1.0 / scale) as f32, (1.0 / scale) as f32));
        flat.canvas().draw_image_with_sampling_options(
            &image,
            (0.0, 0.0),
            sampling,
            Some(&rounding_layer_paint(1.0)),
        );
        image = flat.image_snapshot();
        texture_scale = 1.0;
    }
    canvas.save();
    canvas.reset_matrix();
    canvas.concat_44(&M44::concat(
        &layer_to_device,
        &M44::scale(
            (1.0 / texture_scale) as f32,
            (1.0 / texture_scale) as f32,
            1.0,
        ),
    ));
    let mut paint = rounding_layer_paint(opacity as f32);
    paint.set_anti_alias(true);
    canvas.draw_image_with_sampling_options(&image, (0.0, 0.0), sampling, Some(&paint));
    canvas.restore();
    Ok(())
}

/// Draws an svg node with a projection: its 3D matrix in asset units, then the placement, the stage camera already on the
/// canvas, then the perspective about the frame centre outermost; the projection's layers as Chrome composites them.
pub fn draw_projected_svg_node(
    canvas: &Canvas,
    l: &Loaded,
    n: &SvgNode,
    frame: u32,
    time: f64,
    size: (u32, u32),
) -> Result<(), RenderError> {
    if !eval::is_visible(n.visible.as_ref(), frame) {
        return Ok(());
    }
    let (Some(doc), Some(projection)) = (l.svgs.get(&n.asset), n.projection.as_ref()) else {
        return Ok(());
    };
    let Some(pose) = eval::projection_at(&projection.keyframes, time) else {
        return Ok(());
    };
    // With no perspective and no 3D transform (a `flat` or `top-down` shot of a film seen through an angle elsewhere) nothing
    // is composited in 3D, so the node is drawn exactly as a flat one.
    if pose.perspective <= 0.0 && pose.matrix == IDENTITY {
        super::draw_svg_node(canvas, l, n, frame, time);
        return Ok(());
    }
    let dur = l.ir.film.duration_frames.0;
    let base = NodeTransform {
        x: n.x,
        y: n.y,
        scale: n.scale,
        scale_x: 1.0,
        scale_y: 1.0,
        rotation: n.rotation,
        opacity: 1.0,
    };
    let t = eval::placed_transform_at(base, n.opacity, &n.tracks, time, dur);
    let states = eval::element_states_at(n, time, dur);
    let mut cols = [0.0f32; 16];
    for (c, v) in cols.iter_mut().zip(pose.matrix.iter()) {
        *c = *v as f32;
    }
    canvas.save();
    let camera = canvas.local_to_device();
    canvas.reset_matrix();
    canvas.concat_44(&perspective_about(
        pose.perspective,
        size.0 as f32 / 2.0,
        size.1 as f32 / 2.0,
    ));
    canvas.concat_44(&camera);
    apply_placement(canvas, &t);
    canvas.concat_44(&M44::col_major(&cols));
    let d = LayerDraw {
        l,
        doc,
        states: &states,
        to_device: canvas.local_to_device(),
        viewport: size,
    };
    let layers = projection.layers.as_deref().unwrap_or(&[]);
    let mut result = Ok(());
    with_opacity(canvas, t.opacity, || {
        let draw = svg::SvgDraw {
            doc,
            states: &states,
            fonts: &l.fonts,
            chrome_dither: false,
        };
        for (index, element) in doc.elements.iter().enumerate() {
            let layer = element
                .id
                .as_ref()
                .and_then(|id| layers.iter().find(|layer| &layer.element == id));
            match layer.and_then(|layer| bounds_at(layer, time).map(|bounds| (layer, bounds))) {
                Some((layer, bounds)) => {
                    if let Err(e) = draw_layer(canvas, &d, index, element, layer, bounds) {
                        result = Err(e);
                        return;
                    }
                }
                None => svg::draw_top_level(canvas, &draw, index),
            }
        }
    });
    canvas.restore();
    result
}
