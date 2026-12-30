//! File Description: Composes the two live sides of a cue at each shutter sample, before chrome.
//! Inputs and outputs: one active camera cut and fractional exposure time -> a full frame.
//! Used by: raster::draw_frame.

use super::{draw_frame_at, Format, Loaded, RenderError};
use aideos_render_ir::types::{
    Axis, CameraCut, CutMove, Direction, Horizontal, Shutter, Spin, Whole,
};
use skia_safe::{
    runtime_effect::ChildPtr, surfaces, Canvas, Data, FilterMode, ImageInfo, MipmapMode, Paint,
    RuntimeEffect, SamplingOptions, Shader, TileMode,
};

pub(super) static DEFAULT_SHUTTER: Shutter = Shutter {
    samples: Whole(12),
    angle: 300.0,
};

thread_local! {
    static PATH: Result<RuntimeEffect, String> = RuntimeEffect::make_for_shader(include_str!("cuts.sksl"), None);
}

/// The shader's axis is positive in screen coordinates.
fn axis(d: Direction) -> [f32; 2] {
    match d {
        Direction::Left => [-1., 0.],
        Direction::Right => [1., 0.],
        Direction::Up => [0., -1.],
        Direction::Down => [0., 1.],
    }
}

fn spin(d: Spin) -> f32 {
    match d {
        Spin::Cw => 1.,
        Spin::Ccw => -1.,
    }
}

/// One exhaustive mapping between the typed paths and the shader's mode and two parameters.
fn parameters(movement: CutMove, incoming: bool) -> (f32, [f32; 2]) {
    match movement {
        CutMove::Roll { degrees, direction } => {
            (1., [(degrees.0 as f32).to_radians() * spin(direction), 0.])
        }
        CutMove::Flip { axis, direction } => {
            (2., [spin(direction), if axis == Axis::X { 1. } else { 0. }])
        }
        CutMove::WhipPan { direction } => (3., axis(direction)),
        CutMove::FlyThrough { target } => (4., target),
        CutMove::PullOut { target, .. } => (9., target),
        CutMove::ObjectWipe { direction } => (
            5.,
            [
                if direction == Horizontal::Right {
                    1.
                } else {
                    -1.
                },
                0.,
            ],
        ),
        CutMove::MatchCut { from, to } => (6., if incoming { to } else { from }),
        CutMove::LightLeak { direction } => (7., axis(direction)),
        CutMove::LensOpen { target } => (8., target),
    }
}

pub(super) struct Sides<'a> {
    cut: &'a CameraCut,
    film: &'a Loaded,
    format: Format,
    frame: u32,
    width: u32,
    height: u32,
    surface: skia_safe::Surface,
    held: [Option<Shader>; 2],
}

impl<'a> Sides<'a> {
    pub(super) fn new(
        cut: &'a CameraCut,
        info: &ImageInfo,
        film: &'a Loaded,
        format: Format,
        frame: u32,
    ) -> Result<Self, RenderError> {
        let surface = surfaces::raster(info, None, Some(&crate::renderer::frame_surface_props()))
            .ok_or_else(|| RenderError::Skia("cannot allocate a cut surface".into()))?;
        Ok(Self {
            cut,
            film,
            format,
            frame,
            width: info.width() as u32,
            height: info.height() as u32,
            surface,
            held: [None, None],
        })
    }

    // Beyond its own shot, hold the nearest real picture on each side of the edit.
    fn side(&mut self, incoming: bool, time: f64) -> Result<Shader, RenderError> {
        let slot = usize::from(incoming);
        if let Some(image) = &self.held[slot] {
            return Ok(image.clone());
        }
        let edge = self.cut.at.0;
        let frame = if incoming {
            self.frame.max(edge)
        } else {
            self.frame.min(edge - 1)
        };
        let moving = self.film.ir.shutter.is_some() && (time >= f64::from(edge)) == incoming;
        let sample = if moving { time } else { f64::from(frame) };
        draw_frame_at(
            self.surface.canvas(),
            self.film,
            self.format,
            frame,
            sample,
            self.width,
            self.height,
            false,
        )?;
        let shader = self
            .surface
            .image_snapshot()
            .to_shader(
                (TileMode::Clamp, TileMode::Clamp),
                SamplingOptions::new(FilterMode::Linear, MipmapMode::None),
                None,
            )
            .ok_or_else(|| RenderError::Skia("cannot sample a cut picture".into()))?;
        if self.film.ir.shutter.is_none()
            || (self.frame < edge && incoming)
            || self.frame > edge && !incoming
        {
            self.held[slot] = Some(shader.clone());
        }
        Ok(shader)
    }

    pub(super) fn draw(&mut self, canvas: &Canvas, time: f64) -> Result<(), RenderError> {
        let t = ((time - f64::from(self.cut.at.0)) / f64::from(self.cut.radius_frames.0))
            .clamp(-1., 1.) as f32;
        let (mode, param) = parameters(self.cut.movement, t >= 0.);
        let values = [
            self.width as f32,
            self.height as f32,
            param[0],
            param[1],
            mode,
            t,
            match self.cut.movement {
                CutMove::PullOut { zoom, .. } => zoom,
                _ => 1.,
            },
        ];
        let bytes: Vec<_> = values.into_iter().flat_map(f32::to_ne_bytes).collect();
        let incoming = self.side(true, time)?;
        let outgoing = if self.cut.lead_frames() == 0 {
            incoming.clone()
        } else {
            self.side(false, time)?
        };
        let children = [ChildPtr::Shader(outgoing), ChildPtr::Shader(incoming)];
        PATH.with(|effect| {
            let shader = effect
                .as_ref()
                .map_err(|e| RenderError::Skia(format!("camera shader: {e}")))?
                .make_shader(Data::new_copy(&bytes), &children, None)
                .ok_or_else(|| RenderError::Skia("cannot instantiate camera shader".into()))?;
            let mut paint = Paint::default();
            paint.set_shader(shader);
            canvas.draw_paint(&paint);
            Ok(())
        })
    }
}
