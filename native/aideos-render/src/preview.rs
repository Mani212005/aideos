//! File Description: The Studio preview worker (`aideos-render preview`): a long-lived process that loads films once and draws any frame on request, so the editor preview scrubs through the exact `Renderer::render_frame` the mp4 export calls per frame. It speaks over its own stdin and stdout: one JSON request per line in, one JSON header line plus exactly `bytes` raw bytes out per request, in order. Frames are drawn by a pool of render threads, each holding its own renderers (a renderer is not `Send`), loaded with the assets the first load decoded (`SharedAssets`), and its own frame surface, reused from frame to frame, as the export's video workers do; an opaque frame is encoded from that surface's own pixels, and a `frames` batch draws its frames in parallel. The worker keeps a small least-recently-used set of loaded films, reports the caption cards each frame draws with their word boxes (laid out by the drawing code), mixes a film's audio with the export's own audio plan and mixer, and measures caption words in the font that draws the captions.
//! Inputs and outputs: requests `{"op":"load","key","ir","package"?}`, `{"op":"frame","key","format","frame","encoding"?:"png"|"jpeg","width"?,"quality"?}`, `{"op":"frames",...,"frames":[N,...]}`, `{"op":"audio","key","out"}`, `{"op":"captionWidths","key","format","texts"}`, `{"op":"unload","key"}` on stdin -> a header `{"ok":true,...,"bytes":N}` (or `{"ok":false,"error"}`) and N bytes (a frame's PNG or JPEG, a batch's images back to back; nothing otherwise) on stdout.
//! Used by: the `preview` subcommand of src/main.rs, which backend/preview/previewWorker.ts runs for the Studio preview routes.

use std::io::{BufRead, Write};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use aideos_encode::audio::{mix_plan, write_wav_f32};
use aideos_encode::tools::Tools;
use serde::Deserialize;
use serde_json::{json, Value};
use skia_safe::{
    AlphaType, ColorType, FilterMode, ImageInfo, MipmapMode, Pixmap, SamplingOptions, Surface,
};

use crate::eval::Format;
use crate::renderer::{opaque_n32_pixels, read_rgba, Renderer, SharedAssets};
use crate::sha256::FileHashCache;
use crate::video::audio_plan_with_verified;

/// How many loaded films the worker (and each render thread) keeps; a film holds its parsed artwork, pictures and Three stage, so the set stays small.
const MAX_LOADED: usize = 4;
/// The most render threads the pool starts.
const MAX_RENDER_THREADS: usize = 6;
/// The most frames one batch may ask for.
const MAX_BATCH: usize = 32;
/// The PNG zlib level of a preview frame: lossless like any level, and several times faster to write than the default 6.
const PREVIEW_PNG_ZLIB_LEVEL: i32 = 1;
/// The JPEG quality when a request names none.
const DEFAULT_JPEG_QUALITY: u32 = 82;

/// One request line.
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    Load {
        key: String,
        ir: PathBuf,
        package: Option<PathBuf>,
    },
    Frame {
        key: String,
        format: String,
        frame: u32,
        encoding: Option<String>,
        width: Option<u32>,
        quality: Option<u32>,
    },
    Frames {
        key: String,
        format: String,
        frames: Vec<u32>,
        encoding: Option<String>,
        width: Option<u32>,
        quality: Option<u32>,
    },
    Audio {
        key: String,
        out: PathBuf,
    },
    CaptionWidths {
        key: String,
        format: String,
        texts: Vec<String>,
    },
    Unload {
        key: String,
    },
}

/// What one request answers: the header fields and the raw bytes that follow it.
struct Reply {
    header: Value,
    body: Vec<u8>,
}

impl Reply {
    /// A reply with header fields only.
    fn fields(header: Value) -> Reply {
        Reply {
            header,
            body: Vec::new(),
        }
    }
}

/// How a frame is encoded.
#[derive(Clone)]
struct Encoding {
    kind: String,
    width: Option<u32>,
    quality: Option<u32>,
}

/// A loaded film as the main thread keeps it: what a render thread needs to load its own renderer, and the main renderer.
struct Film {
    ir: PathBuf,
    package: PathBuf,
    shared: SharedAssets,
    renderer: Renderer,
}

/// One frame for a render thread to draw.
struct Job {
    key: String,
    ir: PathBuf,
    package: PathBuf,
    shared: SharedAssets,
    format: Format,
    frame: u32,
    encoding: Encoding,
    index: usize,
    reply: Sender<(usize, Result<Drawn, String>)>,
}

/// A drawn and encoded frame.
struct Drawn {
    bytes: Vec<u8>,
    header: Value,
}

/// The film loaded under `key`, or the one message every request answers with when there is none (the Studio matches its text).
fn loaded<'a>(films: &'a mut Lru<Film>, key: &str) -> Result<&'a mut Film, String> {
    films
        .get(key)
        .ok_or_else(|| format!("no film is loaded under {key:?}; load it first"))
}

/// A small least-recently-used map, most recently used last.
struct Lru<T> {
    items: Vec<(String, T)>,
}

impl<T> Lru<T> {
    /// An empty map.
    fn new() -> Lru<T> {
        Lru { items: Vec::new() }
    }

    /// Finds an entry and marks it most recently used.
    fn get(&mut self, key: &str) -> Option<&mut T> {
        let at = self.items.iter().position(|(k, _)| k == key)?;
        let entry = self.items.remove(at);
        self.items.push(entry);
        self.items.last_mut().map(|(_, v)| v)
    }

    /// Adds (or replaces) an entry, dropping the least recently used one beyond the cap.
    fn insert(&mut self, key: String, value: T) {
        self.items.retain(|(k, _)| *k != key);
        self.items.push((key, value));
        while self.items.len() > MAX_LOADED {
            self.items.remove(0);
        }
    }

    /// Removes an entry.
    fn remove(&mut self, key: &str) {
        self.items.retain(|(k, _)| k != key);
    }
}

/// Parses a format name, refusing anything but long and reel.
fn parse_format(name: &str) -> Result<Format, String> {
    Format::parse(name).ok_or_else(|| format!("format {name:?} is not long or reel"))
}

/// Encodes a drawn frame's pixels (`source`, `width` x `height`) as PNG (lossless, full size) or JPEG (optionally scaled to
/// `width`), returning the bytes and their size.
fn encode_frame(
    source: &Pixmap,
    width: u32,
    height: u32,
    encoding: &Encoding,
) -> Result<(Vec<u8>, u32, u32), String> {
    match encoding.kind.as_str() {
        "png" => {
            if encoding.width.is_some_and(|w| w != width) {
                return Err(
                    "a PNG preview frame is always full size; ask for jpeg to scale".into(),
                );
            }
            let mut options = skia_safe::png_encoder::Options::default();
            options.z_lib_level = PREVIEW_PNG_ZLIB_LEVEL;
            options.filter_flags = skia_safe::png_encoder::FilterFlag::SUB;
            let data = skia_safe::png_encoder::encode_pixmap(source, &options)
                .ok_or("PNG encoding failed")?;
            Ok((data.as_bytes().to_vec(), width, height))
        }
        "jpeg" => {
            let quality = encoding.quality.unwrap_or(DEFAULT_JPEG_QUALITY);
            if quality == 0 || quality > 100 {
                return Err(format!("quality {quality} is not 1 to 100"));
            }
            let target_w = encoding.width.unwrap_or(width).clamp(1, width);
            let target_h = ((f64::from(height) * f64::from(target_w) / f64::from(width)).round()
                as u32)
                .max(1);
            let mut scaled = vec![0u8; target_w as usize * target_h as usize * 4];
            let target_info = ImageInfo::new(
                (target_w as i32, target_h as i32),
                ColorType::RGBA8888,
                AlphaType::Unpremul,
                None,
            );
            let mut scaled_pixmap = Pixmap::new(&target_info, &mut scaled, target_w as usize * 4)
                .ok_or("cannot wrap the scaled pixels")?;
            let target = if target_w == width {
                source
            } else {
                // Plain bilinear: a playback frame shows for one frame time, so mipmaps would cost more than they show.
                let sampling = SamplingOptions::new(FilterMode::Linear, MipmapMode::None);
                if !source.scale_pixels(&mut scaled_pixmap, sampling) {
                    return Err("cannot scale the frame".into());
                }
                &scaled_pixmap
            };
            let options = skia_safe::jpeg_encoder::Options {
                quality,
                ..Default::default()
            };
            let data = skia_safe::jpeg_encoder::encode_pixmap(target, &options)
                .ok_or("JPEG encoding failed")?;
            Ok((data.as_bytes().to_vec(), target_w, target_h))
        }
        other => Err(format!("encoding {other:?} is not png or jpeg")),
    }
}

/// Draws and encodes one frame on a loaded renderer, with the caption cards it draws. The frame is drawn into the render
/// thread's reused surface (`scratch`) and an opaque frame is encoded from the surface's own pixels (premultiplied and
/// straight alpha are the same bytes at full alpha); a frame with translucent pixels is read back as straight RGBA first.
fn draw(
    renderer: &Renderer,
    format: Format,
    frame: u32,
    encoding: &Encoding,
    scratch: &mut Option<Surface>,
) -> Result<Drawn, String> {
    let started = Instant::now();
    let surface = renderer
        .draw_reused(format, frame, scratch)
        .map_err(|e| e.to_string())?;
    let (w, h) = (surface.width() as u32, surface.height() as u32);
    let opaque = surface
        .peek_pixels()
        .is_some_and(|p| opaque_n32_pixels(&p, w, h).is_some());
    let mut straight = if opaque {
        None
    } else {
        Some(read_rgba(surface, w, h).map_err(|e| e.to_string())?)
    };
    let render_ms = started.elapsed().as_millis() as u64;
    let cards = renderer
        .caption_cards(format, frame)
        .map_err(|e| e.to_string())?;
    let source = match straight.as_mut() {
        None => {
            // The surface's own bytes, labelled straight alpha (the same bytes at full alpha): Skia's scaler takes a
            // different path for a premultiplied source, so this keeps every scaled preview byte-identical to the copy.
            let mut pixmap = surface
                .peek_pixels()
                .ok_or("cannot read the frame's pixels")?;
            let color_type = pixmap.color_type();
            let bytes = pixmap.bytes_mut().ok_or("cannot read the frame's pixels")?;
            let info = ImageInfo::new((w as i32, h as i32), color_type, AlphaType::Unpremul, None);
            Pixmap::new(&info, bytes, w as usize * 4).ok_or("cannot wrap the frame's pixels")?
        }
        Some(rendered) => {
            let info = ImageInfo::new(
                (w as i32, h as i32),
                ColorType::RGBA8888,
                AlphaType::Unpremul,
                None,
            );
            Pixmap::new(&info, &mut rendered.rgba, w as usize * 4)
                .ok_or("cannot wrap the frame's pixels")?
        }
    };
    let (bytes, width, height) = encode_frame(&source, w, h, encoding)?;
    let captions: Vec<Value> = cards
        .iter()
        .map(|c| {
            let words: Vec<Value> = c.words.iter().map(|((l, t, r, b), text)| json!({ "left": l, "top": t, "right": r, "bottom": b, "text": text })).collect();
            json!({ "left": c.left, "top": c.top, "right": c.right, "bottom": c.bottom, "phraseStartFrame": c.phrase_start_frame, "phraseEndFrame": c.phrase_end_frame, "text": c.text, "opacity": c.opacity, "words": words })
        })
        .collect();
    let header = json!({ "frame": frame, "width": width, "height": height, "renderMs": render_ms, "encodeMs": (started.elapsed().as_millis() as u64).saturating_sub(render_ms), "captions": captions });
    Ok(Drawn { bytes, header })
}

/// A render thread: takes jobs from the shared queue and draws them on its own renderers until the queue closes.
fn render_thread(jobs: Arc<Mutex<Receiver<Job>>>) {
    let mut films: Lru<Renderer> = Lru::new();
    let mut scratch: Option<Surface> = None;
    loop {
        let job = {
            let Ok(queue) = jobs.lock() else { return };
            match queue.recv() {
                Ok(job) => job,
                Err(_) => return,
            }
        };
        let result = catch_unwind(AssertUnwindSafe(|| {
            if films.get(&job.key).is_none() {
                let renderer =
                    Renderer::open_shared(&job.ir, Some(&job.package), job.shared.clone())
                        .map_err(|e| e.to_string())?;
                films.insert(job.key.clone(), renderer);
            }
            let renderer = films.get(&job.key).ok_or("the film was not loaded")?;
            draw(renderer, job.format, job.frame, &job.encoding, &mut scratch)
        }))
        .unwrap_or_else(|_| {
            films.remove(&job.key);
            scratch = None;
            Err("the renderer panicked on this frame".to_string())
        });
        let _ = job.reply.send((job.index, result));
    }
}

/// The worker's state: the loaded films, the render pool's queue, and a file-hash cache across preview reloads.
struct Worker {
    films: Lru<Film>,
    jobs: Sender<Job>,
    file_hashes: Arc<FileHashCache>,
}

impl Worker {
    /// Starts the render threads: one per core, at most `MAX_RENDER_THREADS`, or `AIDEOS_PREVIEW_THREADS` when set (a small
    /// host caps it, since every thread holds its own renderer of each film it draws).
    fn start() -> Worker {
        let (jobs, queue) = channel::<Job>();
        let queue = Arc::new(Mutex::new(queue));
        let cores = std::thread::available_parallelism().map_or(2, |n| n.get());
        let threads = std::env::var("AIDEOS_PREVIEW_THREADS")
            .ok()
            .and_then(|v| v.trim().parse::<usize>().ok())
            .unwrap_or(cores)
            .clamp(1, MAX_RENDER_THREADS);
        for _ in 0..threads {
            let queue = queue.clone();
            std::thread::spawn(move || render_thread(queue));
        }
        Worker {
            films: Lru::new(),
            jobs,
            file_hashes: Arc::new(FileHashCache::default()),
        }
    }

    /// Draws frames of a loaded film on the render pool, in parallel, and returns them in the order asked.
    fn draw_frames(
        &mut self,
        key: &str,
        format: Format,
        frames: &[u32],
        encoding: Encoding,
    ) -> Result<Vec<Drawn>, String> {
        if frames.is_empty() || frames.len() > MAX_BATCH {
            return Err(format!(
                "a batch draws 1 to {MAX_BATCH} frames, not {}",
                frames.len()
            ));
        }
        let film = loaded(&mut self.films, key)?;
        film.renderer
            .frame_size(format)
            .map_err(|e| e.to_string())?;
        let duration = film.renderer.ir().film.duration_frames.0;
        if let Some(&bad) = frames.iter().find(|&&f| f >= duration) {
            return Err(format!(
                "frame {bad} is outside the film (frames 0 to {})",
                duration.saturating_sub(1)
            ));
        }
        let (reply, results) = channel();
        for (index, &frame) in frames.iter().enumerate() {
            let job = Job {
                key: key.to_string(),
                ir: film.ir.clone(),
                package: film.package.clone(),
                shared: film.shared.clone(),
                format,
                frame,
                encoding: encoding.clone(),
                index,
                reply: reply.clone(),
            };
            self.jobs
                .send(job)
                .map_err(|_| "the render threads have stopped".to_string())?;
        }
        drop(reply);
        let mut out: Vec<Option<Drawn>> = (0..frames.len()).map(|_| None).collect();
        for _ in 0..frames.len() {
            let (index, result) = results
                .recv()
                .map_err(|_| "a render thread stopped before answering".to_string())?;
            out[index] = Some(result?);
        }
        out.into_iter()
            .map(|d| d.ok_or_else(|| "a frame was not drawn".to_string()))
            .collect()
    }

    /// Answers one request.
    fn handle(&mut self, request: Request) -> Result<Reply, String> {
        match request {
            Request::Load { key, ir, package } => {
                let started = Instant::now();
                let package = crate::renderer::package_dir_of(&ir, package.as_deref());
                let renderer = Renderer::open_shared(
                    &ir,
                    Some(&package),
                    SharedAssets {
                        file_hashes: Some(self.file_hashes.clone()),
                        ..Default::default()
                    },
                )
                .map_err(|e| e.to_string())?;
                let size =
                    |format: Format| renderer.frame_size(format).ok().map(|(w, h)| json!([w, h]));
                let header = json!({
                    "film": renderer.ir().film.id,
                    "schema": renderer.ir().schema,
                    "fps": renderer.ir().film.fps.0,
                    "durationFrames": renderer.ir().film.duration_frames.0,
                    "formats": { "long": size(Format::Long), "reel": size(Format::Reel) },
                    "loadMs": started.elapsed().as_millis() as u64,
                });
                let shared = renderer.shared_assets();
                self.films.insert(
                    key,
                    Film {
                        ir,
                        package,
                        shared,
                        renderer,
                    },
                );
                Ok(Reply::fields(header))
            }
            Request::Frame {
                key,
                format,
                frame,
                encoding,
                width,
                quality,
            } => {
                let encoding = Encoding {
                    kind: encoding.unwrap_or_else(|| "png".into()),
                    width,
                    quality,
                };
                let drawn = self
                    .draw_frames(&key, parse_format(&format)?, &[frame], encoding)?
                    .pop()
                    .ok_or("no frame was drawn")?;
                Ok(Reply {
                    header: drawn.header,
                    body: drawn.bytes,
                })
            }
            Request::Frames {
                key,
                format,
                frames,
                encoding,
                width,
                quality,
            } => {
                let encoding = Encoding {
                    kind: encoding.unwrap_or_else(|| "png".into()),
                    width,
                    quality,
                };
                let drawn = self.draw_frames(&key, parse_format(&format)?, &frames, encoding)?;
                let mut headers = Vec::with_capacity(drawn.len());
                let mut body = Vec::new();
                for d in drawn {
                    let mut header = d.header;
                    if let Value::Object(map) = &mut header {
                        map.insert("bytes".into(), json!(d.bytes.len()));
                    }
                    headers.push(header);
                    body.extend_from_slice(&d.bytes);
                }
                Ok(Reply {
                    header: json!({ "frames": headers }),
                    body,
                })
            }
            Request::Audio { key, out } => {
                let film = loaded(&mut self.films, &key)?;
                let ir = film.renderer.ir();
                let duration = ir.film.duration_frames.0;
                let last = duration.checked_sub(1).ok_or("the film has no frames")?;
                let Some(plan) = audio_plan_with_verified(
                    ir,
                    &film.package,
                    0,
                    last,
                    Some(film.renderer.verified_audio()),
                )?
                else {
                    return Ok(Reply::fields(json!({ "clips": 0, "seconds": 0 })));
                };
                let seconds = f64::from(duration) / f64::from(ir.film.fps.0);
                let mixed = mix_plan(&Tools::from_env(), &plan, seconds, &film.package)
                    .map_err(|e| e.to_string())?;
                write_wav_f32(&out, &mixed.samples)
                    .map_err(|e| format!("cannot write {}: {e}", out.display()))?;
                Ok(Reply::fields(
                    json!({ "clips": plan.clips.len(), "seconds": seconds, "peak": mixed.peak }),
                ))
            }
            Request::CaptionWidths { key, format, texts } => {
                let format = parse_format(&format)?;
                let film = loaded(&mut self.films, &key)?;
                let widths = film
                    .renderer
                    .caption_word_widths(format, &texts)
                    .map_err(|e| e.to_string())?;
                Ok(Reply::fields(json!({ "widths": widths })))
            }
            Request::Unload { key } => {
                self.films.remove(&key);
                Ok(Reply::fields(json!({})))
            }
        }
    }
}

/// Writes one reply: the header (with `ok` and `bytes` set) on one line, then the body.
fn write_reply(out: &mut impl Write, reply: Result<Reply, String>) -> std::io::Result<()> {
    let (mut header, body) = match reply {
        Ok(Reply { header, body }) => (header, body),
        Err(error) => (json!({ "ok": false, "error": error }), Vec::new()),
    };
    if let Value::Object(map) = &mut header {
        map.entry("ok").or_insert(Value::Bool(true));
        map.insert("bytes".into(), json!(body.len()));
    }
    let mut line = serde_json::to_vec(&header).map_err(std::io::Error::other)?;
    line.push(b'\n');
    out.write_all(&line)?;
    out.write_all(&body)?;
    out.flush()
}

/// Serves requests from `input` until it closes, answering each on `output` in order. A request that fails, or panics inside the renderer, answers with its error and the worker keeps serving.
pub fn serve(input: impl BufRead, mut output: impl Write) -> Result<(), String> {
    let mut worker = Worker::start();
    for line in input.lines() {
        let line = line.map_err(|e| format!("cannot read a request: {e}"))?;
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Request>(&line) {
            Err(e) => Err(format!("not a preview request: {e}")),
            Ok(request) => catch_unwind(AssertUnwindSafe(|| worker.handle(request)))
                .unwrap_or_else(|_| Err("the renderer panicked on this request".to_string())),
        };
        write_reply(&mut output, reply).map_err(|e| format!("cannot write a reply: {e}"))?;
    }
    Ok(())
}
