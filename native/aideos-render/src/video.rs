//! File Description: Renders a film or frame range to an mp4. Raster workers share the loaded assets and selected Three-stage context, convert frames to limited-range BT.709 I420, and deliver them in order to the R3 encoder. The encoder muxes the audio clips from the Render IR.
//! Inputs and outputs: an IR path, package directory, format, frame range, stage backend and encode options -> the mp4 at `out` and a `VideoReport` (frames, wall time, render and encode facts).
//! Used by: the `aideos-render video` CLI (src/main.rs), backend/nativeRenderer.ts through it, and tests/video.rs.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{sync_channel, Receiver};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use aideos_encode::audio::{AudioClip, AudioPlan, EnvelopePoint, MixSettings, MonoUpmix, Role};
use aideos_encode::{
    encode, BackendChoice, EncodeOptions, EncodeReport, Fps, FrameSource, FrameSpec, PixelFormat,
    Profile, SourceError,
};
use aideos_render_ir::types::{Asset, Ease, RenderIr};
use serde::Serialize;

use crate::eval::Format;
use crate::renderer::{RenderError, Renderer, SharedAssets, StageBackend, StageRaster};

/// How to render and encode.
pub struct VideoOptions {
    pub format: Format,
    /// Inclusive frame range; None renders the whole film.
    pub frames: Option<(u32, u32)>,
    pub profile: Profile,
    pub backend: BackendChoice,
    /// Raster worker threads (at least 1).
    pub threads: usize,
    /// x264 threads; None lets ffmpeg decide.
    pub encoder_threads: Option<u32>,
    /// Raise to stop: workers stop drawing and the encoder removes its partial output.
    pub cancel: Arc<AtomicBool>,
    /// Called after every encoded frame with (frames done, frames total).
    pub on_progress: Option<Box<dyn FnMut(u64, u64)>>,
}

/// What a finished render did.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoReport {
    pub output: PathBuf,
    pub format: &'static str,
    pub first_frame: u32,
    pub last_frame: u32,
    pub frames: u64,
    pub width: u32,
    pub height: u32,
    pub raster_threads: usize,
    /// The encoder that actually ran (`libx264`, `h264_vaapi`, ...).
    pub encoder: &'static str,
    pub fallback_reason: Option<String>,
    pub audio_clips: usize,
    /// Wall time of the whole render, loading included.
    pub elapsed_sec: f64,
    pub frames_per_second: f64,
}

/// Converts straight RGBA8 (opaque) to planar I420, limited-range BT.709, with 2x2 averaged chroma.
pub fn rgba_to_i420(rgba: &[u8], width: u32, height: u32, out: &mut [u8]) {
    pixels_to_i420::<0, 2>(rgba, width, height, out);
}

/// Converts opaque BGRA8 (Skia's N32 on little-endian hosts, where premultiplied and straight are the same) to I420,
/// exactly as `rgba_to_i420` converts the same pixels in RGBA order.
pub fn bgra_to_i420(bgra: &[u8], width: u32, height: u32, out: &mut [u8]) {
    pixels_to_i420::<2, 0>(bgra, width, height, out);
}

/// Luma of one pixel: Kr = 0.2126, Kb = 0.0722, scaled to 16..235 in 16-bit fixed point.
#[inline(always)]
fn luma(r: i32, g: i32, b: i32) -> u8 {
    ((11_966 * r + 40_254 * g + 4_064 * b + (16 << 16) + 32_768) >> 16) as u8
}

/// The I420 conversion over 4-byte pixels with red at byte `R` and blue at byte `B` (green at 1). Luma is per pixel; each
/// chroma sample averages a 2x2 block (kept at 4x for precision) and is scaled to 16..240. An odd last row or column has
/// luma but no chroma of its own, as the plane sizes `w / 2` by `h / 2` say. Rows are walked in pairs so each source row is
/// read once while it is in cache.
fn pixels_to_i420<const R: usize, const B: usize>(
    px: &[u8],
    width: u32,
    height: u32,
    out: &mut [u8],
) {
    let (w, h) = (width as usize, height as usize);
    let (cw, ch) = (w / 2, h / 2);
    let (y_plane, rest) = out.split_at_mut(w * h);
    let (u_plane, v_plane) = rest.split_at_mut(cw * ch);
    let rgb = |p: &[u8]| (i32::from(p[R]), i32::from(p[1]), i32::from(p[B]));
    let luma_row = |src: &[u8], dst: &mut [u8]| {
        for (p, y) in src.chunks_exact(4).zip(dst.iter_mut()) {
            let (r, g, b) = rgb(p);
            *y = luma(r, g, b);
        }
    };
    for cy in 0..ch {
        let top = &px[cy * 2 * w * 4..(cy * 2 + 1) * w * 4];
        let bottom = &px[(cy * 2 + 1) * w * 4..(cy * 2 + 2) * w * 4];
        luma_row(top, &mut y_plane[cy * 2 * w..(cy * 2 + 1) * w]);
        luma_row(bottom, &mut y_plane[(cy * 2 + 1) * w..(cy * 2 + 2) * w]);
        let (u_row, v_row) = (
            &mut u_plane[cy * cw..(cy + 1) * cw],
            &mut v_plane[cy * cw..(cy + 1) * cw],
        );
        for (((t, b), u), v) in top
            .chunks_exact(8)
            .zip(bottom.chunks_exact(8))
            .zip(u_row.iter_mut())
            .zip(v_row.iter_mut())
        {
            let (r0, g0, b0) = rgb(&t[..4]);
            let (r1, g1, b1) = rgb(&t[4..]);
            let (r2, g2, b2) = rgb(&b[..4]);
            let (r3, g3, b3) = rgb(&b[4..]);
            let (r, g, bl) = (r0 + r1 + r2 + r3, g0 + g1 + g2 + g3, b0 + b1 + b2 + b3);
            *u = ((-6_596 * r - 22_189 * g + 28_784 * bl + (128 << 18) + (1 << 17)) >> 18)
                .clamp(0, 255) as u8;
            *v = ((28_784 * r - 26_145 * g - 2_639 * bl + (128 << 18) + (1 << 17)) >> 18)
                .clamp(0, 255) as u8;
        }
    }
    // An odd height leaves one last row of luma with no chroma row of its own.
    if h % 2 == 1 {
        luma_row(
            &px[(h - 1) * w * 4..h * w * 4],
            &mut y_plane[(h - 1) * w..h * w],
        );
    }
}

/// Builds the encoder's audio plan from the IR's audio clips for frames `first..=last`, in seconds relative to `first`.
pub fn audio_plan(
    ir: &RenderIr,
    package: &Path,
    first: u32,
    last: u32,
) -> Result<Option<AudioPlan>, String> {
    audio_plan_with_verified(ir, package, first, last, None)
}

/// Like `audio_plan`, reusing audio asset paths already resolved and sha256-verified by `Renderer::open` when supplied so one engine run never hashes the same audio file twice.
pub(crate) fn audio_plan_with_verified(
    ir: &RenderIr,
    package: &Path,
    first: u32,
    last: u32,
    verified: Option<&BTreeMap<String, PathBuf>>,
) -> Result<Option<AudioPlan>, String> {
    if ir.audio.is_empty() {
        return Ok(None);
    }
    let fps = f64::from(ir.film.fps.0);
    let offset = f64::from(first) / fps;
    let end = f64::from(last + 1) / fps - offset;
    let mut clips = Vec::new();
    let mut hashed: BTreeMap<PathBuf, String> = BTreeMap::new();
    for clip in &ir.audio {
        let found = ir.assets.iter().find(|a| a.id() == clip.asset);
        let Some(found @ Asset::Audio(_)) = found else {
            return Err(format!(
                "audio clip {:?} names no audio asset {:?}",
                clip.id, clip.asset
            ));
        };
        let real = if let Some(path) = verified.and_then(|v| v.get(found.id())) {
            path.clone()
        } else {
            let path = crate::renderer::resolve_asset(package, found).map_err(|e| match e {
                RenderError::Asset { id, reason, .. } => format!("audio asset {id:?}: {reason}"),
                other => other.to_string(),
            })?;
            if found.sha256().is_some() {
                let actual = match hashed.get(&path) {
                    Some(digest) => digest.clone(),
                    None => {
                        let digest = crate::sha256::sha256_file_hex(&path).map_err(|e| {
                            format!("audio asset {:?}: cannot read it: {e}", found.id())
                        })?;
                        hashed.insert(path.clone(), digest.clone());
                        digest
                    }
                };
                crate::renderer::verify_asset_sha256(found, &actual).map_err(|e| match e {
                    RenderError::Asset { id, reason, .. } => {
                        format!("audio asset {id:?}: {reason}")
                    }
                    other => other.to_string(),
                })?;
            }
            path
        };
        if let Some(k) = clip
            .gain_envelope
            .iter()
            .find(|k| !matches!(k.ease, None | Some(Ease::Linear)))
        {
            return Err(format!(
                "audio clip {:?}: gain envelope keyframe at frame {} is not linear; the mixer interpolates gain linearly",
                clip.id, k.frame.0
            ));
        }
        let mut start = f64::from(clip.start_frame.0) / fps - offset;
        let mut duration = f64::from(clip.duration_frames.0) / fps;
        let mut source_start = clip.source_start_ms / 1000.0;
        if start < 0.0 {
            // A clip already playing at the range start enters partway through its source.
            source_start -= start;
            duration += start;
            start = 0.0;
        }
        if duration <= 0.0 || start >= end {
            continue;
        }
        let mut c = AudioClip::new(real, Role::Voice);
        // An IR clip is played as Remotion's Audio tag plays it: a mono source at -3.01 dB on each channel.
        c.mono_upmix = MonoUpmix::PanLaw;
        c.start_sec = start;
        c.duration_sec = Some(duration);
        c.source_start_sec = source_start;
        c.gain = clip.gain;
        c.gain_envelope = clip
            .gain_envelope
            .iter()
            .map(|k| EnvelopePoint {
                time_sec: f64::from(k.frame.0) / fps - offset,
                gain: k.value,
            })
            .collect();
        clips.push(c);
    }
    // Nothing is ducked (every IR clip is voice), so no speech needs measuring.
    Ok(Some(AudioPlan {
        mix: MixSettings::default(),
        clips,
        speech: Some(Vec::new()),
    }))
}

/// A frame source fed by raster worker threads through an in-order reorder buffer.
struct ParallelSource {
    spec: FrameSpec,
    first: u32,
    next: u32,
    /// Highest frame index workers may start (exclusive), moved forward as frames are consumed.
    window: Arc<AtomicU32>,
    window_size: u32,
    rx: Receiver<(u32, Result<Vec<u8>, String>)>,
    pending: BTreeMap<u32, Vec<u8>>,
    workers: Vec<JoinHandle<()>>,
    cancel: Arc<AtomicBool>,
}

impl ParallelSource {
    /// Starts raster workers with their own renderers, sharing the loaded assets and selected stage context.
    fn start(
        ir_path: &Path,
        package: &Path,
        opts: &VideoOptions,
        frames: (u32, u32),
        spec: FrameSpec,
        assets: SharedAssets,
        stage: StageRaster,
    ) -> ParallelSource {
        let (first, last) = frames;
        let threads = opts.threads.max(1);
        let window_size = (threads as u32) * 3;
        let counter = Arc::new(AtomicU32::new(first));
        let window = Arc::new(AtomicU32::new(first + window_size));
        let (tx, rx) = sync_channel(threads * 3);
        let mut workers = Vec::new();
        for _ in 0..threads {
            let (tx, counter, window, cancel) = (
                tx.clone(),
                counter.clone(),
                window.clone(),
                opts.cancel.clone(),
            );
            let (ir_path, package, format) =
                (ir_path.to_path_buf(), package.to_path_buf(), opts.format);
            let assets = assets.clone();
            let stage = stage.clone();
            workers.push(std::thread::spawn(move || {
                // The raster surface is kept between this worker's frames (see `Renderer::render_frame_i420`).
                let mut scratch: Option<skia_safe::Surface> = None;
                let renderer = match Renderer::open_shared(&ir_path, Some(&package), assets) {
                    Ok(r) => stage.attach(r),
                    Err(e) => {
                        let _ = tx.send((counter.load(Ordering::SeqCst), Err(e.to_string())));
                        return;
                    }
                };
                loop {
                    if cancel.load(Ordering::Relaxed) {
                        return;
                    }
                    let frame = counter.fetch_add(1, Ordering::SeqCst);
                    if frame > last {
                        return;
                    }
                    // Stay inside the window so a slow frame cannot make the buffer grow without bound.
                    while frame >= window.load(Ordering::SeqCst) {
                        if cancel.load(Ordering::Relaxed) {
                            return;
                        }
                        std::thread::sleep(Duration::from_micros(200));
                    }
                    let mut yuv = vec![0u8; spec.frame_bytes()];
                    let result = renderer
                        .render_frame_i420(format, frame, &mut scratch, &mut yuv)
                        .map(|()| yuv);
                    if tx
                        .send((frame, result.map_err(|e: RenderError| e.to_string())))
                        .is_err()
                    {
                        return;
                    }
                }
            }));
        }
        ParallelSource {
            spec,
            first,
            next: first,
            window,
            window_size,
            rx,
            pending: BTreeMap::new(),
            workers,
            cancel: opts.cancel.clone(),
        }
    }

    /// Stops the workers and waits for them.
    fn stop(&mut self) {
        self.cancel.store(true, Ordering::SeqCst);
        while self.rx.try_recv().is_ok() {}
        for w in self.workers.drain(..) {
            // Drain while joining so a worker blocked on a full channel can finish.
            while !w.is_finished() {
                while self.rx.try_recv().is_ok() {}
                std::thread::sleep(Duration::from_millis(1));
            }
            let _ = w.join();
        }
    }
}

impl FrameSource for ParallelSource {
    /// The I420 stream description.
    fn spec(&self) -> FrameSpec {
        self.spec
    }

    /// Hands over the next frame in order, waiting for the worker drawing it.
    fn next_frame(&mut self, frame: &mut [u8]) -> Result<bool, SourceError> {
        if u64::from(self.next - self.first) >= self.spec.frame_count {
            return Ok(false);
        }
        loop {
            if let Some(bytes) = self.pending.remove(&self.next) {
                frame.copy_from_slice(&bytes);
                self.next += 1;
                self.window
                    .store(self.next + self.window_size, Ordering::SeqCst);
                return Ok(true);
            }
            match self.rx.recv() {
                Ok((index, Ok(bytes))) => {
                    self.pending.insert(index, bytes);
                }
                Ok((index, Err(message))) => {
                    return Err(SourceError::Frame {
                        file: format!("frame {index}"),
                        message,
                    })
                }
                Err(_) => {
                    return Err(SourceError::Ended {
                        expected: self.spec.frame_count,
                        got: u64::from(self.next - self.first),
                    })
                }
            }
        }
    }
}

impl Drop for ParallelSource {
    /// Never leaves worker threads drawing after the encode ended.
    fn drop(&mut self) {
        self.stop();
    }
}

/// Renders frames of one format to an mp4 with the selected Three-stage backend.
pub fn render_video_with_stage_backend(
    ir_path: &Path,
    package_dir: Option<&Path>,
    out: &Path,
    mut opts: VideoOptions,
    stage_backend: StageBackend,
) -> Result<VideoReport, String> {
    let started = Instant::now();
    let package = crate::renderer::package_dir_of(ir_path, package_dir);
    // Load once on this thread first, so a bad document or asset fails before any worker or ffmpeg starts.
    let probe = Renderer::open(ir_path, Some(&package)).map_err(|e| e.to_string())?;
    probe
        .check_stage_backend(stage_backend)
        .map_err(|e| e.to_string())?;
    let size = probe.frame_size(opts.format).map_err(|e| e.to_string())?;
    let ir = probe.ir().clone();
    let assets = probe.shared_assets();
    let verified_audio = probe.verified_audio().clone();
    drop(probe);
    let duration = ir.film.duration_frames.0;
    let Some(last_frame) = duration.checked_sub(1) else {
        return Err(
            "the film has no frames (durationFrames is 0), so there is nothing to render"
                .to_string(),
        );
    };
    let (first, last) = opts.frames.unwrap_or((0, last_frame));
    if first > last || last >= duration {
        return Err(format!(
            "frames {first}-{last} are not inside the film (frames 0 to {last_frame})"
        ));
    }
    let plan = audio_plan_with_verified(&ir, &package, first, last, Some(&verified_audio))?;
    let spec = FrameSpec {
        width: size.0,
        height: size.1,
        fps: Fps {
            num: ir.film.fps.0,
            den: 1,
        },
        pixel_format: PixelFormat::I420,
        frame_count: u64::from(last - first + 1),
    };
    let stage = StageRaster::open(stage_backend).map_err(|e| e.to_string())?;
    let mut source =
        ParallelSource::start(ir_path, &package, &opts, (first, last), spec, assets, stage);
    let mut encode_opts = EncodeOptions::new(opts.profile);
    encode_opts.backend = opts.backend;
    encode_opts.threads = opts.encoder_threads;
    encode_opts.cancel = Some(opts.cancel.clone());
    if let Some(mut callback) = opts.on_progress.take() {
        encode_opts.on_progress = Some(Box::new(move |p| callback(p.frames_done, p.frames_total)));
    }
    let result: Result<EncodeReport, _> = encode(&mut source, plan.as_ref(), out, &mut encode_opts);
    source.stop();
    let report = result.map_err(|e| e.to_string())?;
    let elapsed = started.elapsed().as_secs_f64();
    Ok(VideoReport {
        output: report.output,
        format: opts.format.name(),
        first_frame: first,
        last_frame: last,
        frames: report.frames,
        width: report.width,
        height: report.height,
        raster_threads: opts.threads.max(1),
        encoder: report.backend.encoder(),
        fallback_reason: report.fallback_reason,
        audio_clips: plan.map_or(0, |p| p.clips.len()),
        elapsed_sec: elapsed,
        frames_per_second: report.frames as f64 / elapsed.max(1e-9),
    })
}
