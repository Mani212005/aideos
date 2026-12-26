//! File Description: The `aideos-render` CLI draws a still or video with the selected Three-stage backend, measures text, validates packages, and runs the Studio preview worker.
//! Inputs and outputs: Render IR and render options -> a PNG and summary or an mp4 and JSON report. A measure request -> JSON. A package check -> ok or refusal. A preview request -> one reply per input line. Exit codes are 0 for success, 1 for a render or load error and 2 for a usage error.
//! Used by: people and agents rendering stills, backend/nativeRenderer.ts (including text measurement for backend/renderIr/emit.ts), backend/preview/previewWorker.ts (the Studio preview), tests/cli.rs, tests/video.rs and tests/measure.rs.

use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Instant;

use aideos_encode::{BackendChoice, Profile};
use aideos_render::video::{render_video_with_stage_backend, VideoOptions};
use aideos_render::{Format, Renderer, StageBackend};

/// The usage text.
const USAGE: &str = "usage: aideos-render <ir.json> --frame N [--format long|reel] [--package DIR]
                     [--gpu] [--stage-backend cpu|vulkan|lavapipe] --out frame.png

Renders one frame of an aideos.render Render IR (/1 to /6) to a PNG.
  --frame N        frame number, 0 to durationFrames - 1
  --format F       long (16:9) or reel (9:16); defaults to long when declared, else reel
  --package DIR    directory asset paths resolve against; defaults to the IR file's directory
  --gpu            use Skia's EGL GPU surface (needs --features gpu and an EGL driver)
  --stage-backend  draw the Three stage with cpu, vulkan hardware or lavapipe (CPU by default)
  --out FILE       where to write the PNG

       aideos-render video <ir.json> --format long|reel --out film.mp4 [--package DIR] [--frames A-B]
                     [--profile draft|review|final] [--backend auto|software|vaapi|videotoolbox]
                     [--threads N] [--encoder-threads N] [--stage-backend cpu|vulkan|lavapipe]

Renders frames A to B (inclusive; the whole film by default) with N
worker threads (default: the machine's parallelism) and encodes them with the film's audio clips.
Prints `frames D/T` progress lines, then one JSON report.

For stills and video, AIDEOS_STAGE_BACKEND supplies the choice when --stage-backend is absent.
The Vulkan choices need a build with --features wgpu-stage and the corresponding Vulkan driver.

       aideos-render measure <request.json>

Prints the single-line width of each run and the line metrics of each face as JSON.

       aideos-render check <ir.json> [--package DIR]

Loads the Render IR and every asset it draws (SVG artwork, pictures with their pinned sha256, fonts, the
Three stage mesh) exactly as a render does, and draws nothing. Prints `ok <film> (<version>)`, or exits 1
naming what this renderer refuses.

       aideos-render preview

Runs the Studio preview worker: reads one JSON request per line on stdin (load, frame, audio, captionWidths, unload) and answers each
with one JSON header line and the raw bytes it announces on stdout, until stdin closes.";

/// Parsed command line arguments.
struct Args {
    ir: PathBuf,
    frame: u32,
    format: Option<Format>,
    package: Option<PathBuf>,
    gpu: bool,
    stage_backend: StageBackend,
    out: PathBuf,
}

/// Parses a stage choice and names the source of an invalid value.
fn parse_stage_backend(source: &str, value: &str) -> Result<StageBackend, String> {
    StageBackend::parse(value)
        .ok_or_else(|| format!("{source} accepts cpu, vulkan or lavapipe. Got {value:?}"))
}

/// Uses the explicit choice, then the environment, then the CPU reference.
fn resolve_stage_backend(explicit: Option<StageBackend>) -> Result<StageBackend, String> {
    if let Some(backend) = explicit {
        return Ok(backend);
    }
    match std::env::var("AIDEOS_STAGE_BACKEND") {
        Ok(value) => parse_stage_backend("AIDEOS_STAGE_BACKEND", &value),
        Err(std::env::VarError::NotPresent) => Ok(StageBackend::Cpu),
        Err(std::env::VarError::NotUnicode(_)) => {
            Err("AIDEOS_STAGE_BACKEND must be valid UTF-8".into())
        }
    }
}

/// Parses the command line, or returns the message to print with the usage.
fn parse_args(raw: Vec<String>) -> Result<Args, String> {
    let mut ir = None;
    let mut frame = None;
    let mut format = None;
    let mut package = None;
    let mut gpu = false;
    let mut stage_backend = None;
    let mut out = None;
    let mut it = raw.into_iter();
    while let Some(arg) = it.next() {
        let mut value = |name: &str| it.next().ok_or_else(|| format!("{name} needs a value"));
        match arg.as_str() {
            "--frame" => {
                let v = value("--frame")?;
                frame = Some(
                    v.parse::<u32>()
                        .map_err(|_| format!("--frame: {v:?} is not a frame number"))?,
                );
            }
            "--format" => {
                let v = value("--format")?;
                format = Some(
                    Format::parse(&v)
                        .ok_or_else(|| format!("--format: {v:?} is not long or reel"))?,
                );
            }
            "--package" => package = Some(PathBuf::from(value("--package")?)),
            "--out" => out = Some(PathBuf::from(value("--out")?)),
            "--gpu" => gpu = true,
            "--stage-backend" => {
                stage_backend = Some(parse_stage_backend(&arg, &value(&arg)?)?);
            }
            "-h" | "--help" => return Err(String::new()),
            s if s.starts_with("--") => return Err(format!("unknown option {s}")),
            s if ir.is_none() => ir = Some(PathBuf::from(s)),
            s => return Err(format!("unexpected argument {s:?}")),
        }
    }
    Ok(Args {
        ir: ir.ok_or("missing the IR file")?,
        frame: frame.ok_or("missing --frame")?,
        format,
        package,
        gpu,
        stage_backend: resolve_stage_backend(stage_backend)?,
        out: out.ok_or("missing --out")?,
    })
}

/// Renders the requested frame and writes the PNG.
fn run(args: Args) -> Result<String, String> {
    let started = Instant::now();
    let renderer = Renderer::open(&args.ir, args.package.as_deref())
        .and_then(|renderer| renderer.with_stage_backend(args.stage_backend))
        .map_err(|e| e.to_string())?;
    let format = args
        .format
        .unwrap_or(if renderer.ir().formats.long.is_some() {
            Format::Long
        } else {
            Format::Reel
        });
    let frame = if args.gpu {
        render_gpu(&renderer, format, args.frame)?
    } else {
        renderer
            .render_frame(format, args.frame)
            .map_err(|e| e.to_string())?
    };
    let png = frame.encode_png().map_err(|e| e.to_string())?;
    std::fs::write(&args.out, png)
        .map_err(|e| format!("cannot write {}: {e}", args.out.display()))?;
    let compositor = if args.gpu { "gpu" } else { "cpu" };
    let stage = match args.stage_backend {
        StageBackend::Cpu => String::new(),
        backend => format!(", stage {}", backend.name()),
    };
    Ok(format!(
        "wrote {} ({}x{}, {}, frame {}, {compositor}{stage}) in {} ms",
        args.out.display(),
        frame.width,
        frame.height,
        format.name(),
        args.frame,
        started.elapsed().as_millis()
    ))
}

/// Renders on the GPU when the binary was built with it.
#[cfg(feature = "gpu")]
fn render_gpu(
    renderer: &Renderer,
    format: Format,
    frame: u32,
) -> Result<aideos_render::RenderedFrame, String> {
    let mut gpu = aideos_render::gpu::GpuContext::new().map_err(|e| e.to_string())?;
    gpu.render_frame(renderer, format, frame)
        .map_err(|e| e.to_string())
}

/// Refuses `--gpu` in a build without the GPU path.
#[cfg(not(feature = "gpu"))]
fn render_gpu(_: &Renderer, _: Format, _: u32) -> Result<aideos_render::RenderedFrame, String> {
    Err("this build has no GPU path; rebuild with --features gpu".into())
}

/// Parsed `video` arguments.
struct VideoArgs {
    ir: PathBuf,
    package: Option<PathBuf>,
    out: PathBuf,
    format: Format,
    frames: Option<(u32, u32)>,
    profile: Profile,
    backend: BackendChoice,
    stage_backend: StageBackend,
    threads: usize,
    encoder_threads: Option<u32>,
}

/// Parses a whole number option value.
fn whole(name: &str, v: &str) -> Result<u32, String> {
    v.parse::<u32>()
        .map_err(|_| format!("{name}: {v:?} is not a whole number"))
}

/// Parses the `video` subcommand's arguments.
fn parse_video_args(raw: Vec<String>) -> Result<VideoArgs, String> {
    let mut ir = None;
    let mut package = None;
    let mut out = None;
    let mut format = None;
    let mut frames = None;
    let mut profile = Profile::Final;
    let mut backend = BackendChoice::Auto;
    let mut stage_backend = None;
    let mut threads = std::thread::available_parallelism().map_or(4, |n| n.get());
    let mut encoder_threads = None;
    let mut it = raw.into_iter();
    while let Some(arg) = it.next() {
        let mut value = |name: &str| it.next().ok_or_else(|| format!("{name} needs a value"));
        match arg.as_str() {
            "--package" => package = Some(PathBuf::from(value("--package")?)),
            "--out" => out = Some(PathBuf::from(value("--out")?)),
            "--format" => {
                let v = value("--format")?;
                format = Some(
                    Format::parse(&v)
                        .ok_or_else(|| format!("--format: {v:?} is not long or reel"))?,
                );
            }
            "--frames" => {
                let v = value("--frames")?;
                let (a, b) = v
                    .split_once('-')
                    .ok_or_else(|| format!("--frames: {v:?} is not A-B"))?;
                frames = Some((whole("--frames", a)?, whole("--frames", b)?));
            }
            "--profile" => {
                let v = value("--profile")?;
                profile = Profile::parse(&v)
                    .ok_or_else(|| format!("--profile: {v:?} is not draft, review or final"))?;
            }
            "--backend" => {
                let v = value("--backend")?;
                backend = BackendChoice::parse(&v).ok_or_else(|| {
                    format!("--backend: {v:?} is not auto, software, vaapi or videotoolbox")
                })?;
            }
            "--stage-backend" => {
                stage_backend = Some(parse_stage_backend(&arg, &value(&arg)?)?);
            }
            "--threads" => {
                let v = value("--threads")?;
                threads = whole("--threads", &v)? as usize;
                if threads == 0 {
                    return Err("--threads must be at least 1".into());
                }
            }
            "--encoder-threads" => {
                let v = value("--encoder-threads")?;
                encoder_threads = Some(whole("--encoder-threads", &v)?);
            }
            "-h" | "--help" => return Err(String::new()),
            s if s.starts_with("--") => return Err(format!("unknown option {s}")),
            s if ir.is_none() => ir = Some(PathBuf::from(s)),
            s => return Err(format!("unexpected argument {s:?}")),
        }
    }
    Ok(VideoArgs {
        ir: ir.ok_or("missing the IR file")?,
        package,
        out: out.ok_or("missing --out")?,
        format: format.ok_or("missing --format")?,
        frames,
        profile,
        backend,
        stage_backend: resolve_stage_backend(stage_backend)?,
        threads,
        encoder_threads,
    })
}

/// Renders and encodes a film, printing progress lines and the JSON report.
fn run_video(args: VideoArgs) -> Result<String, String> {
    let mut last_printed = 0u64;
    let report = render_video_with_stage_backend(
        &args.ir,
        args.package.as_deref(),
        &args.out,
        VideoOptions {
            format: args.format,
            frames: args.frames,
            profile: args.profile,
            backend: args.backend,
            threads: args.threads,
            encoder_threads: args.encoder_threads,
            cancel: Arc::new(AtomicBool::new(false)),
            on_progress: Some(Box::new(move |done, total| {
                if done == total || done >= last_printed + 30 {
                    last_printed = done;
                    println!("frames {done}/{total}");
                }
            })),
        },
        args.stage_backend,
    )?;
    serde_json::to_string_pretty(&report).map_err(|e| e.to_string())
}

/// Runs a measure request file and returns the JSON answer.
fn run_measure(raw: Vec<String>) -> Result<String, String> {
    let [path] = raw.as_slice() else {
        return Err(if raw.is_empty() {
            "missing the request file".into()
        } else {
            "measure takes one request file".into()
        });
    };
    let path = Path::new(path);
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("cannot read {}: {e}", path.display()))?;
    let request: aideos_render::measure::MeasureRequest = serde_json::from_str(&text)
        .map_err(|e| format!("{} is not a measure request: {e}", path.display()))?;
    // A bare file name has the empty path as its parent: its directory is the current one.
    let base = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let report = aideos_render::measure::measure(&request, base)?;
    serde_json::to_string(&report).map_err(|e| e.to_string())
}

/// Parses `check <ir.json> [--package DIR]`.
fn parse_check_args(raw: Vec<String>) -> Result<(PathBuf, Option<PathBuf>), String> {
    let mut ir = None;
    let mut package = None;
    let mut it = raw.into_iter();
    while let Some(arg) = it.next() {
        match arg.as_str() {
            "-h" | "--help" => return Err(String::new()),
            "--package" => {
                package = Some(PathBuf::from(
                    it.next().ok_or("--package needs a directory")?,
                ))
            }
            other if other.starts_with('-') => return Err(format!("unknown option {other}")),
            other if ir.is_none() => ir = Some(PathBuf::from(other)),
            other => return Err(format!("unexpected argument {other}")),
        }
    }
    Ok((ir.ok_or("missing the Render IR file")?, package))
}

/// Loads an IR and every asset it draws exactly as a render does, and draws nothing: the authority on whether this renderer accepts a film (with the Three-stage backend AIDEOS_STAGE_BACKEND selects, CPU by default).
fn run_check((ir, package): (PathBuf, Option<PathBuf>)) -> Result<String, String> {
    let renderer = Renderer::open(&ir, package.as_deref()).map_err(|e| e.to_string())?;
    renderer
        .check_stage_backend(resolve_stage_backend(None)?)
        .map_err(|e| e.to_string())?;
    Ok(format!(
        "ok {} ({})",
        renderer.ir().film.id,
        renderer.ir().schema
    ))
}

/// Prints a subcommand's result and maps it to an exit code (1 failure, 2 usage).
fn finish(parsed: Result<Result<String, String>, String>) -> ExitCode {
    match parsed {
        Err(message) if message.is_empty() => {
            println!("{USAGE}");
            ExitCode::SUCCESS
        }
        Err(message) => {
            eprintln!("aideos-render: {message}\n\n{USAGE}");
            ExitCode::from(2)
        }
        Ok(Ok(line)) => {
            println!("{line}");
            ExitCode::SUCCESS
        }
        Ok(Err(message)) => {
            eprintln!("aideos-render: {message}");
            ExitCode::from(1)
        }
    }
}

/// Entry point: dispatches the subcommand (or the still render), and maps failures to exit codes.
fn main() -> ExitCode {
    let mut raw: Vec<String> = std::env::args().skip(1).collect();
    match raw.first().map(String::as_str) {
        Some("video") => {
            raw.remove(0);
            return finish(parse_video_args(raw).map(run_video));
        }
        Some("check") => {
            raw.remove(0);
            return finish(parse_check_args(raw).map(run_check));
        }
        Some("preview") => {
            raw.remove(0);
            if !raw.is_empty() {
                let help = raw.iter().any(|a| a == "-h" || a == "--help");
                return finish(Err(if help {
                    String::new()
                } else {
                    "preview takes no arguments".into()
                }));
            }
            let stdin = std::io::stdin().lock();
            let stdout = std::io::stdout().lock();
            return match aideos_render::preview::serve(stdin, stdout) {
                Ok(()) => ExitCode::SUCCESS,
                Err(message) => {
                    eprintln!("aideos-render: {message}");
                    ExitCode::from(1)
                }
            };
        }
        Some("measure") => {
            raw.remove(0);
            if raw.iter().any(|a| a == "-h" || a == "--help") {
                return finish(Err(String::new()));
            }
            return finish(Ok(run_measure(raw)));
        }
        _ => {}
    }
    let args = match parse_args(raw) {
        Ok(a) => a,
        Err(message) => {
            if message.is_empty() {
                println!("{USAGE}");
                return ExitCode::SUCCESS;
            }
            eprintln!("aideos-render: {message}\n\n{USAGE}");
            return ExitCode::from(2);
        }
    };
    match run(args) {
        Ok(line) => {
            println!("{line}");
            ExitCode::SUCCESS
        }
        Err(message) => {
            eprintln!("aideos-render: {message}");
            ExitCode::from(1)
        }
    }
}
