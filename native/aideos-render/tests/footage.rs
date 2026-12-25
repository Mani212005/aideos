//! File Description: Differential tests of native footage (`aideos.render/9`, native Phase 2 step P2.7) against ffmpeg, whose swscale path is the conversion Remotion's compositor applies (measured bit for bit against the compositor in docs/evidence/verify/2026-12-05-native-footage-hero.md): the YUV to RGB conversion equals ffmpeg's on all 16.7 million (Y, U, V) triples in each of the three modes the compositor uses; frames read through `Footage`, out of order so most are accurate seeks, equal ffmpeg's sequential decode of the same frame; and a clip whose bytes, declaration or form the renderer does not draw exactly is refused at load with the reason.
//! Inputs and outputs: the footage-hero fixture clips (synthetic lavfi material) and clips generated with lavfi into scratch directories, ffmpeg and ffprobe on PATH -> asserted pixels and load errors.
//! Used by: cargo test (the CI unit job's cargo step).

mod common;

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use aideos_render::footage::{yuv420_to_rgba, Footage};
use aideos_render::sha256::sha256_file_hex;
use aideos_render_ir::types::{VideoAsset, VideoColor, VideoMatrix, VideoRange};
use skia_safe::{AlphaType, ColorType, ImageInfo};

/// The footage-hero fixture package's clip directory.
fn fixture_clip(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../test_fixtures/packages/footage-hero/footage")
        .join(name)
}

/// A video asset declaring the given file as it is (its pin, size and frame count from ffprobe) with the given conversion.
fn asset_for(path: &Path, color: VideoColor) -> VideoAsset {
    let out = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-count_packets",
            "-show_entries",
            "stream=width,height,nb_read_packets",
            "-of",
            "csv=p=0",
        ])
        .arg(path)
        .output()
        .expect("run ffprobe");
    let text = String::from_utf8_lossy(&out.stdout);
    let fields: Vec<u32> = text
        .trim()
        .split(',')
        .map(|v| v.parse().expect("a number"))
        .collect();
    let value = serde_json::json!({
        "id": "clip", "path": "footage/clip.mp4", "sha256": sha256_file_hex(path).expect("hash the clip"),
        "width": fields[0], "height": fields[1], "frameCount": fields[2], "color": color,
    });
    serde_json::from_value(value).expect("a video asset")
}

/// Runs ffmpeg on raw input bytes and returns its raw output.
fn ffmpeg_raw(args: &[&str], input: &[u8]) -> Vec<u8> {
    use std::io::Write;
    let mut child = Command::new("ffmpeg")
        .args(["-v", "error", "-nostdin"])
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("run ffmpeg");
    let mut stdin = child.stdin.take().expect("stdin");
    let data = input.to_vec();
    let writer = std::thread::spawn(move || stdin.write_all(&data));
    let out = child.wait_with_output().expect("ffmpeg output");
    writer.join().expect("writer").expect("write to ffmpeg");
    assert!(out.status.success(), "ffmpeg failed");
    out.stdout
}

/// ffmpeg's scale options for a conversion.
fn scale_for(color: VideoColor) -> String {
    let matrix = match color.matrix {
        VideoMatrix::Bt601 => "bt601",
        VideoMatrix::Bt709 => "bt709",
    };
    let range = match color.range {
        VideoRange::Limited => "tv",
        VideoRange::Full => "pc",
    };
    format!("scale=in_color_matrix={matrix}:in_range={range}")
}

/// Every conversion mode Remotion's compositor uses (full range is always BT.601).
const MODES: [VideoColor; 3] = [
    VideoColor {
        matrix: VideoMatrix::Bt601,
        range: VideoRange::Limited,
    },
    VideoColor {
        matrix: VideoMatrix::Bt709,
        range: VideoRange::Limited,
    },
    VideoColor {
        matrix: VideoMatrix::Bt601,
        range: VideoRange::Full,
    },
];

/// Checks the conversion against ffmpeg's on one 4096 x 4096 frame that holds every (Y, U, V) triple: each chroma sample
/// serves a 2 x 2 block, and the 64 blocks of each (U, V) pair hold its 256 luma values.
#[test]
fn the_conversion_equals_ffmpeg_on_every_yuv_triple() {
    const N: usize = 4096;
    let c = N / 2;
    let mut planes = vec![0u8; N * N + 2 * c * c];
    for k in 0..c * c {
        let (pair, block) = (k / 64, k % 64);
        let (cy, cx) = (k / c, k % c);
        planes[N * N + k] = (pair / 256) as u8;
        planes[N * N + c * c + k] = (pair % 256) as u8;
        for (i, (dy, dx)) in [(0, 0), (0, 1), (1, 0), (1, 1)].into_iter().enumerate() {
            planes[(2 * cy + dy) * N + 2 * cx + dx] = (block * 4 + i) as u8;
        }
    }
    for color in MODES {
        let size = format!("{N}x{N}");
        let range = if color.range == VideoRange::Full {
            "pc"
        } else {
            "tv"
        };
        let wanted = ffmpeg_raw(
            &[
                "-f",
                "rawvideo",
                "-pix_fmt",
                "yuv420p",
                "-color_range",
                range,
                "-s",
                &size,
                "-i",
                "pipe:0",
                "-vf",
                &scale_for(color),
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgb24",
                "pipe:1",
            ],
            &planes,
        );
        let mut got = vec![0u8; N * N * 4];
        yuv420_to_rgba(&planes, N, N, color, true, &mut got);
        let mismatched = got
            .chunks_exact(4)
            .zip(wanted.chunks_exact(3))
            .filter(|(g, w)| g[..3] != w[..])
            .count();
        assert_eq!(
            mismatched,
            0,
            "{color:?}: {mismatched} of {} pixels differ from ffmpeg",
            N * N
        );
    }
}

/// Reads one frame of `Footage` back as RGB bytes.
fn rgb_of(footage: &Footage, index: u32, w: usize, h: usize) -> Vec<u8> {
    let image = footage.frame(index).expect("decode the frame");
    let info = ImageInfo::new(
        (w as i32, h as i32),
        ColorType::RGBA8888,
        AlphaType::Unpremul,
        None,
    );
    let mut rgba = vec![0u8; w * h * 4];
    assert!(image.read_pixels(
        &info,
        &mut rgba,
        w * 4,
        (0, 0),
        skia_safe::image::CachingHint::Disallow
    ));
    rgba.chunks_exact(4)
        .flat_map(|p| [p[0], p[1], p[2]])
        .collect()
}

/// Checks frames asked for out of order (each one behind the decoder or far ahead is an accurate seek) against ffmpeg's
/// sequential decode of the whole clip, for the B-roll shape (16 fps, untagged, BT.601) and the imported shape (24 fps, BT.709).
#[test]
fn frames_read_out_of_order_equal_the_sequential_decode() {
    for (name, color, order) in [
        ("broll-16fps.mp4", MODES[0], [40u32, 3, 87, 4, 0, 41, 60]),
        (
            "clip-24fps-bt709.mp4",
            MODES[1],
            [100, 1, 50, 107, 0, 2, 12],
        ),
    ] {
        let path = fixture_clip(name);
        let asset = asset_for(&path, color);
        let (w, h) = (asset.width.0 as usize, asset.height.0 as usize);
        let footage = Footage::open(&path, &asset).expect("the fixture clip opens");
        let all = ffmpeg_raw(
            &[
                "-i",
                path.to_str().expect("a UTF-8 path"),
                "-vf",
                &scale_for(color),
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgb24",
                "pipe:1",
            ],
            &[],
        );
        assert_eq!(
            all.len(),
            w * h * 3 * asset.frame_count.0 as usize,
            "{name}: ffmpeg decodes every declared frame"
        );
        for index in order {
            let wanted = &all[index as usize * w * h * 3..(index as usize + 1) * w * h * 3];
            assert!(
                rgb_of(&footage, index, w, h) == wanted,
                "{name}: frame {index} differs from the sequential decode"
            );
        }
        assert!(
            footage.frame(asset.frame_count.0).is_err(),
            "{name}: a frame past the clip is an error"
        );
    }
}

/// Generates a short lavfi clip into `dir` with the given extra ffmpeg arguments.
fn generated_clip(dir: &Path, name: &str, inputs: &[&str], args: &[&str]) -> PathBuf {
    let out = dir.join(name);
    let status = Command::new("ffmpeg")
        .args([
            "-v",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=320x240:rate=30:duration=0.5",
        ])
        .args(inputs)
        .args(args)
        .arg(&out)
        .status()
        .expect("run ffmpeg");
    assert!(status.success(), "ffmpeg made {name}");
    out
}

/// Checks that a clip the renderer would not draw exactly as Remotion does is refused at load, naming why.
#[test]
fn a_clip_the_renderer_does_not_draw_exactly_is_refused_with_the_reason() {
    let dir = common::scratch_dir("footage");
    let plain = generated_clip(
        &dir,
        "plain.mp4",
        &[],
        &["-c:v", "libx264", "-pix_fmt", "yuv420p"],
    );
    let asset = asset_for(&plain, MODES[0]);
    assert!(
        Footage::open(&plain, &asset).is_ok(),
        "the plain clip opens"
    );
    let refused =
        |path: &Path, asset: &VideoAsset| Footage::open(path, asset).err().expect("refused");

    let mut wrong_pin = asset.clone();
    wrong_pin.sha256 = "0".repeat(64);
    assert!(
        refused(&plain, &wrong_pin).contains("sha256"),
        "a changed file is refused by its pin"
    );
    let mut wrong_count = asset.clone();
    wrong_count.frame_count.0 += 1;
    assert!(
        refused(&plain, &wrong_count).contains("frames"),
        "a frame count other than the file's is refused"
    );
    let mut wrong_color = asset.clone();
    wrong_color.color = MODES[1];
    assert!(
        refused(&plain, &wrong_color).contains("colour conversion"),
        "a conversion other than the compositor's is refused"
    );

    let sound = generated_clip(
        &dir,
        "sound.mp4",
        &["-f", "lavfi", "-i", "sine=frequency=440:duration=0.5"],
        &[
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-shortest",
        ],
    );
    // P2.7b: the picture of footage with sound opens; its sound is mixed from the IR's own audio clips, as Remotion mixes it.
    assert!(
        Footage::open(&sound, &asset_for(&sound, MODES[0])).is_ok(),
        "footage with sound opens (its sound is an IR audio clip)"
    );
    let full_chroma = generated_clip(
        &dir,
        "yuv444.mp4",
        &[],
        &["-c:v", "libx264", "-pix_fmt", "yuv444p"],
    );
    assert!(
        refused(&full_chroma, &asset_for(&full_chroma, MODES[0])).contains("pixel format"),
        "a pixel format other than 8-bit 4:2:0 is refused"
    );
}
