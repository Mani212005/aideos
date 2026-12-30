//! File Description: Pinned footage for the video node (`aideos.render/9`, native Phase 2 step P2.7): opens a video asset (its sha256 pin, an ffprobe of its one video stream checked against what the IR declares and what this renderer draws exactly), decodes its frames with ffmpeg as a subprocess (raw 4:2:0 planes, the decoder's own bit-exact output, with an accurate seek for a frame out of order), and converts them to RGB with the exact integer arithmetic of the swscale path Remotion's compositor uses, so a frame here is pixel for pixel the frame `<OffthreadVideo>` hands to Chrome.
//! Inputs and outputs: a video asset and its file in the package -> `Footage`, which returns the Skia image of a source frame index; refuses (at load) a file that does not match its pin or declaration, or whose form is not drawn natively. A sound track is not read here: the emitter writes it into the IR's audio clips (P2.7b), which the encoder mixes.
//! Used by: crate::renderer (loading, shared between the worker threads of a film), crate::raster (drawing a video node).

use std::collections::VecDeque;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::{Mutex, OnceLock};

use aideos_encode::Tools;
use aideos_render_ir::types::{VideoAsset, VideoColor, VideoMatrix, VideoRange};
use serde_json::Value;
use skia_safe::{images, AlphaType, ColorType, Data, Image, ImageInfo};

/// How many decoded frames a clip keeps in memory at most, by bytes (a 832 x 480 B-roll frame is 1.6 MB, a 1080p frame 8.3 MB).
const CACHE_BYTES: usize = 128 * 1024 * 1024;
/// Never fewer frames than this in the cache, whatever their size: the worker threads of `video` ask for nearby frames out of
/// order, and a frame that left the cache costs a new seek.
const CACHE_MIN_FRAMES: usize = 16;
/// A frame further ahead of the decoder than this is reached by a new accurate seek rather than by decoding through.
const SKIP_AHEAD_FRAMES: u32 = 90;

/// The colour spaces, transfers and primaries Remotion's compositor converts without tone mapping, and this renderer reproduces.
const SDR_TAGS: [&str; 5] = ["unknown", "bt709", "smpte170m", "bt470bg", "unspecified"];

/// A video asset ready to draw: what the probe found, and the shared decoder with its frame cache.
pub struct Footage {
    /// The asset's package-relative path, as the IR names it (for messages).
    ir_path: String,
    path: PathBuf,
    width: u32,
    height: u32,
    frame_count: u32,
    color: VideoColor,
    /// Presentation timestamps of every frame in order, in the stream's time base.
    pts: Vec<i64>,
    /// The stream's time base as (numerator, denominator).
    time_base: (i64, i64),
    state: Mutex<DecodeState>,
}

/// The decoder subprocess (if one is running) and the frames decoded most recently.
struct DecodeState {
    decoder: Option<Decoder>,
    cache: VecDeque<(u32, Image)>,
    capacity: usize,
}

/// One ffmpeg subprocess writing raw frames from `next` on.
struct Decoder {
    child: Child,
    stdout: ChildStdout,
    next: u32,
}

impl Drop for Decoder {
    /// Stops the subprocess when the decoder is replaced or the film is done.
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// The colour conversion Remotion's compositor applies to a stream with these tags: full range is always BT.601 (the
/// `yuvj` path), a tagged BT.709 matrix is BT.709, a tagged BT.601 one (smpte170m, bt470bg) is BT.601, and an untagged
/// stream is BT.709 from 720 rows up and BT.601 below (measured against the compositor on every case).
pub fn compositor_color(full_range: bool, color_space: &str, height: u32) -> VideoColor {
    let matrix = if full_range {
        VideoMatrix::Bt601
    } else {
        match color_space {
            "bt709" => VideoMatrix::Bt709,
            "smpte170m" | "bt470bg" => VideoMatrix::Bt601,
            _ if height >= 720 => VideoMatrix::Bt709,
            _ => VideoMatrix::Bt601,
        }
    };
    VideoColor {
        matrix,
        range: if full_range {
            VideoRange::Full
        } else {
            VideoRange::Limited
        },
    }
}

/// The 16-bit coefficients of swscale's x86 yuv2rgb path (`ff_yuv2rgb_c_init_tables` rounding the 16.16 table values to
/// 3.13): luma, V to red, V to green, U to green, U to blue, and the luma offset.
struct Coefficients {
    y: i32,
    vr: i32,
    vg: i32,
    ug: i32,
    ub: i32,
    y_offset: i32,
}

/// The coefficients of one conversion, derived exactly as swscale derives them (`ff_yuv2rgb_coeffs`, contrast and saturation 1).
fn coefficients(color: VideoColor) -> Coefficients {
    let (mut crv, mut cbu, mut cgu, mut cgv): (i64, i64, i64, i64) = match color.matrix {
        VideoMatrix::Bt601 => (104597, 132201, 25675, 53279),
        VideoMatrix::Bt709 => (117489, 138438, 13975, 34925),
    };
    cgu = -cgu;
    cgv = -cgv;
    let mut cy: i64 = 1 << 16;
    let y_offset = match color.range {
        VideoRange::Limited => {
            cy = (cy * 255) / 219;
            16
        }
        VideoRange::Full => {
            crv = (crv * 224) / 255;
            cbu = (cbu * 224) / 255;
            cgu = (cgu * 224) / 255;
            cgv = (cgv * 224) / 255;
            0
        }
    };
    let r16 = |v: i64| ((v * (1 << 13) + (1 << 15)) >> 16) as i32;
    Coefficients {
        y: r16(cy),
        vr: r16(crv),
        vg: r16(cgv),
        ug: r16(cgu),
        ub: r16(cbu),
        y_offset,
    }
}

/// Converts one 4:2:0 frame (Y plane, then U, then V, each 8-bit) to 8-bit RGB in the given byte order (`rgba` true for
/// R, G, B, A; else B, G, R, A), opaque. The arithmetic is swscale's SIMD path: each term is a 16-bit multiply-high of the
/// sample shifted left by 3 against the 3.13 coefficient, the terms are added and the sum saturated to 0..255; one chroma
/// sample serves its 2 x 2 block. It reproduces Remotion's compositor on all 16.7 million (Y, U, V) triples in every mode.
pub fn yuv420_to_rgba(
    planes: &[u8],
    width: usize,
    height: usize,
    color: VideoColor,
    rgba: bool,
    out: &mut [u8],
) {
    let c = coefficients(color);
    let (cw, ch) = (width.div_ceil(2), height.div_ceil(2));
    let (y_plane, rest) = planes.split_at(width * height);
    let (u_plane, v_plane) = rest.split_at(cw * ch);
    let mul_hi = |a: i32, b: i32| (a * b) >> 16;
    // Per-sample terms, computed once per frame for each of the 256 sample values.
    let mut luma = [0i32; 256];
    let (mut r_v, mut g_v, mut g_u, mut b_u) = ([0i32; 256], [0i32; 256], [0i32; 256], [0i32; 256]);
    for s in 0..256i32 {
        luma[s as usize] = mul_hi((s - c.y_offset) << 3, c.y);
        let d = (s - 128) << 3;
        r_v[s as usize] = mul_hi(d, c.vr);
        g_v[s as usize] = mul_hi(d, c.vg);
        g_u[s as usize] = mul_hi(d, c.ug);
        b_u[s as usize] = mul_hi(d, c.ub);
    }
    let clamp = |v: i32| v.clamp(0, 255) as u8;
    for row in 0..height {
        let y_row = &y_plane[row * width..(row + 1) * width];
        let crow = row / 2;
        let u_row = &u_plane[crow * cw..(crow + 1) * cw];
        let v_row = &v_plane[crow * cw..(crow + 1) * cw];
        let o_row = &mut out[row * width * 4..(row + 1) * width * 4];
        for (col, px) in o_row.chunks_exact_mut(4).enumerate() {
            let y = luma[y_row[col] as usize];
            let (u, v) = (u_row[col / 2] as usize, v_row[col / 2] as usize);
            let (r, g, b) = (
                clamp(y + r_v[v]),
                clamp(y + g_u[u] + g_v[v]),
                clamp(y + b_u[u]),
            );
            if rgba {
                px.copy_from_slice(&[r, g, b, 255]);
            } else {
                px.copy_from_slice(&[b, g, r, 255]);
            }
        }
    }
}

/// The ffmpeg option that passes every decoded frame through unchanged (no duplicate or dropped frame for a variable frame
/// rate): `-fps_mode` from ffmpeg 5.1, `-vsync` before it.
fn passthrough_option(ffmpeg: &Path) -> &'static str {
    static OPTION: OnceLock<&'static str> = OnceLock::new();
    OPTION.get_or_init(|| {
        let version = Command::new(ffmpeg)
            .arg("-version")
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
            .unwrap_or_default();
        // "ffmpeg version 4.4.2-..." or "ffmpeg version n7.1"; a build without a numeric version is taken as current.
        let numbers: Vec<u32> = version
            .split_whitespace()
            .nth(2)
            .unwrap_or("")
            .trim_start_matches('n')
            .split(|c: char| !c.is_ascii_digit())
            .take(2)
            .filter_map(|p| p.parse().ok())
            .collect();
        match numbers.as_slice() {
            [major, minor, ..] if (*major, *minor) < (5, 1) => "-vsync",
            [major] if *major < 5 => "-vsync",
            _ => "-fps_mode",
        }
    })
}

/// Runs ffprobe with the given arguments on the file and parses its JSON report.
fn ffprobe_json(tools: &Tools, path: &Path, args: &[&str]) -> Result<Value, String> {
    let out = Command::new(&tools.ffprobe)
        .args(["-v", "error", "-of", "json"])
        .args(args)
        .arg(path)
        .output()
        .map_err(|e| {
            format!(
                "cannot run {}: {e} (install ffmpeg or set AIDEOS_FFPROBE)",
                tools.ffprobe.display()
            )
        })?;
    if !out.status.success() {
        return Err(format!(
            "ffprobe cannot read it: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    serde_json::from_slice(&out.stdout).map_err(|e| format!("ffprobe gave no JSON report: {e}"))
}

/// A string field of a probe report, "unknown" when absent.
fn field<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("unknown")
}

impl Footage {
    /// Opens a video asset whose file is at `path`: checks the pin, probes the one video stream, and refuses a file that differs
    /// from its declaration or has a form this renderer does not draw exactly as Remotion does (the reason names it).
    pub fn open(path: &Path, asset: &VideoAsset) -> Result<Footage, String> {
        Self::open_with_cache(path, asset, None)
    }

    /// Like `open`, optionally reusing a bounded in-process file-hash cache so long-lived preview workers do not re-hash unchanged footage on every edit.
    pub(crate) fn open_with_cache(
        path: &Path,
        asset: &VideoAsset,
        cache: Option<&crate::sha256::FileHashCache>,
    ) -> Result<Footage, String> {
        let actual = match cache {
            Some(c) => c.sha256_file_hex(path),
            None => crate::sha256::sha256_file_hex(path),
        }
        .map_err(|e| format!("cannot read it: {e}"))?;
        if actual != asset.sha256 {
            return Err(format!(
                "the file's sha256 is {actual}, not the pinned {}",
                asset.sha256
            ));
        }
        let tools = Tools::from_env();
        // The full stream report: it carries a rotation as side data (or, from older muxers, a `rotate` tag) in every ffprobe version.
        let report = ffprobe_json(&tools, path, &["-show_streams"])?;
        let streams = report
            .get("streams")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let video: Vec<&Value> = streams
            .iter()
            .filter(|s| field(s, "codec_type") == "video")
            .collect();
        let [stream] = video.as_slice() else {
            return Err(format!(
                "it holds {} video streams; native footage reads exactly one",
                video.len()
            ));
        };
        let (width, height) = (
            stream.get("width").and_then(Value::as_u64).unwrap_or(0) as u32,
            stream.get("height").and_then(Value::as_u64).unwrap_or(0) as u32,
        );
        if (width, height) != (asset.width.0, asset.height.0) {
            return Err(format!(
                "it is {width} x {height} pixels, the IR declares {} x {}",
                asset.width.0, asset.height.0
            ));
        }
        if width % 2 != 0 || height % 2 != 0 {
            return Err(format!(
                "its size {width} x {height} is odd; native footage reads even sizes only"
            ));
        }
        let pix_fmt = field(stream, "pix_fmt");
        let full = match pix_fmt {
            "yuv420p" => field(stream, "color_range") == "pc",
            "yuvj420p" => true,
            other => {
                return Err(format!(
                    "its pixel format {other} is not drawn natively (8-bit 4:2:0 only)"
                ))
            }
        };
        for key in ["color_space", "color_transfer", "color_primaries"] {
            let tag = field(stream, key);
            if !SDR_TAGS.contains(&tag) {
                return Err(format!(
                    "its {key} {tag} is not drawn natively (Remotion tone-maps or converts it)"
                ));
            }
        }
        let sar = field(stream, "sample_aspect_ratio");
        if !matches!(sar, "unknown" | "1:1" | "0:1" | "N/A") {
            return Err(format!("its sample aspect ratio {sar} is not square"));
        }
        let rotated = stream
            .get("side_data_list")
            .and_then(Value::as_array)
            .is_some_and(|list| {
                list.iter().any(|d| {
                    d.get("rotation")
                        .and_then(Value::as_f64)
                        .is_some_and(|r| r != 0.0)
                })
            })
            || stream
                .get("tags")
                .and_then(|t| t.get("rotate"))
                .and_then(Value::as_str)
                .is_some_and(|r| r.trim() != "0");
        if rotated {
            return Err("it carries a rotation, which is not drawn natively".into());
        }
        let color = compositor_color(full, field(stream, "color_space"), height);
        if color != asset.color {
            return Err(format!(
                "its colour conversion is {color:?}, the IR declares {:?}",
                asset.color
            ));
        }
        let time_base = parse_ratio(field(stream, "time_base")).ok_or("it has no time base")?;
        let packets = ffprobe_json(
            &tools,
            path,
            &["-select_streams", "v:0", "-show_entries", "packet=pts"],
        )?;
        let mut pts: Vec<i64> = Vec::new();
        for p in packets
            .get("packets")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[])
        {
            pts.push(
                p.get("pts")
                    .and_then(Value::as_i64)
                    .ok_or("a frame of it has no presentation time")?,
            );
        }
        pts.sort_unstable();
        if pts.len() != asset.frame_count.0 as usize {
            return Err(format!(
                "it holds {} frames, the IR declares {}",
                pts.len(),
                asset.frame_count.0
            ));
        }
        if pts.first() != Some(&0) {
            return Err("its first frame does not start at time 0".into());
        }
        let frame_bytes = width as usize * height as usize * 4;
        Ok(Footage {
            ir_path: asset.path.clone(),
            path: path.to_path_buf(),
            width,
            height,
            frame_count: asset.frame_count.0,
            color,
            pts,
            time_base,
            state: Mutex::new(DecodeState {
                decoder: None,
                cache: VecDeque::new(),
                capacity: (CACHE_BYTES / frame_bytes).max(CACHE_MIN_FRAMES),
            }),
        })
    }

    /// The asset's package-relative path, as the IR names it.
    pub fn ir_path(&self) -> &str {
        &self.ir_path
    }

    pub fn frame_count(&self) -> u32 {
        self.frame_count
    }

    /// The Skia image of source frame `index` (presentation order), decoding it if no recent frame is cached.
    pub fn frame(&self, index: u32) -> Result<Image, String> {
        if index >= self.frame_count {
            return Err(format!(
                "frame {index} is past the clip's {} frames",
                self.frame_count
            ));
        }
        let mut state = self
            .state
            .lock()
            .map_err(|_| "the decoder of another thread failed".to_string())?;
        if let Some((_, image)) = state.cache.iter().find(|(i, _)| *i == index) {
            return Ok(image.clone());
        }
        let reuse = state
            .decoder
            .as_ref()
            .is_some_and(|d| d.next <= index && index - d.next <= SKIP_AHEAD_FRAMES);
        if !reuse {
            state.decoder = None;
            state.decoder = Some(self.spawn(index)?);
        }
        loop {
            let (got, read) = {
                let decoder = state.decoder.as_mut().ok_or("no decoder")?;
                let got = decoder.next;
                let read = self.read_frame(decoder);
                decoder.next += 1;
                (got, read)
            };
            let image = match read {
                Ok(image) => image,
                Err(e) => {
                    // The pipe's position is unknown after a failed read: the next request starts a new decoder.
                    state.decoder = None;
                    return Err(format!("cannot decode frame {got}: {e}"));
                }
            };
            if !state.cache.iter().any(|(i, _)| *i == got) {
                if state.cache.len() >= state.capacity {
                    state.cache.pop_front();
                }
                state.cache.push_back((got, image.clone()));
            }
            if got == index {
                return Ok(image);
            }
        }
    }

    /// Starts ffmpeg writing raw frames from `index` on: from the start for frame 0, else with an accurate seek to the middle
    /// between the frame before it and it, so the first frame ffmpeg keeps is exactly `index` whatever the rounding.
    fn spawn(&self, index: u32) -> Result<Decoder, String> {
        let tools = Tools::from_env();
        let mut command = Command::new(&tools.ffmpeg);
        command.args(["-v", "error", "-nostdin"]);
        if index > 0 {
            let i = index as usize;
            let mid = (self.pts[i - 1] + self.pts[i]) as f64 / 2.0;
            let seconds = mid * self.time_base.0 as f64 / self.time_base.1 as f64;
            command.args(["-ss", &format!("{seconds:.6}")]);
        }
        command.arg("-i").arg(&self.path);
        command.args([
            "-map",
            "0:v:0",
            "-an",
            "-sn",
            "-dn",
            passthrough_option(&tools.ffmpeg),
            "passthrough",
            "-c:v",
            "rawvideo",
            "-f",
            "rawvideo",
            "pipe:1",
        ]);
        let mut child = command
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| {
                format!(
                    "cannot run {}: {e} (install ffmpeg or set AIDEOS_FFMPEG)",
                    tools.ffmpeg.display()
                )
            })?;
        let stdout = child.stdout.take().ok_or("ffmpeg has no output pipe")?;
        Ok(Decoder {
            child,
            stdout,
            next: index,
        })
    }

    /// Reads the decoder's next frame and converts it to an opaque image in the frame surface's own layout.
    fn read_frame(&self, decoder: &mut Decoder) -> Result<Image, String> {
        let (w, h) = (self.width as usize, self.height as usize);
        let mut planes = vec![0u8; w * h + 2 * w.div_ceil(2) * h.div_ceil(2)];
        decoder
            .stdout
            .read_exact(&mut planes)
            .map_err(|e| format!("the clip ended early ({e})"))?;
        let mut pixels = vec![0u8; w * h * 4];
        let n32 = ColorType::N32;
        yuv420_to_rgba(
            &planes,
            w,
            h,
            self.color,
            n32 == ColorType::RGBA8888,
            &mut pixels,
        );
        let info = ImageInfo::new((w as i32, h as i32), n32, AlphaType::Opaque, None);
        images::raster_from_data(&info, Data::new_copy(&pixels), w * 4)
            .ok_or_else(|| "the decoded frame could not be wrapped".into())
    }
}

/// Parses an ffprobe ratio such as "1/15360".
fn parse_ratio(s: &str) -> Option<(i64, i64)> {
    let (n, d) = s.split_once('/')?;
    let (n, d) = (n.parse::<i64>().ok()?, d.parse::<i64>().ok()?);
    (n > 0 && d > 0).then_some((n, d))
}
