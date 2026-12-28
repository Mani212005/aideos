//! File Description: Shared helpers for the native renderer's integration tests: fixture paths, loading the fixture Render IR, fresh scratch package directories under cargo's test temp dir, pixel access and the GPU tolerance against the CPU reference.
//! Inputs and outputs: none -> paths, a loaded `RenderIr`, scratch directories, pixel values and GPU-to-CPU difference measures.
//! Used by: tests/evaluator.rs, tests/render.rs, tests/cli.rs, tests/gpu.rs, tests/golden.rs.
#![allow(dead_code)]

use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

use aideos_render::RenderedFrame;
use aideos_render_ir::types::RenderIr;

/// The fixture package (fonts, artwork and IR documents).
pub fn package_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures/package")
}

/// The repository's vendored fonts directory.
pub fn fonts_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../fonts")
}

/// The fixture IR file.
pub fn tiny_scene_path() -> PathBuf {
    package_dir().join("tiny-scene.json")
}

/// The fixture IR, loaded through the R1 loader.
pub fn tiny_scene() -> RenderIr {
    aideos_render_ir::load_from_path(tiny_scene_path()).expect("the fixture IR loads")
}

/// A fresh, empty scratch directory unique to this test process and call.
pub fn scratch_dir(name: &str) -> PathBuf {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let n = NEXT.fetch_add(1, Ordering::SeqCst);
    let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR"))
        .join(format!("{name}-{}-{n}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("create the scratch dir");
    dir
}

/// Records one lavapipe RGBA hash in its own file, named after the label, in the folder that AIDEOS_LAVAPIPE_HASH_DIR names (CI sets it), so the output of parallel tests can never be mixed into a hash. Does nothing when the variable is not set.
pub fn record_lavapipe_hash(label: &str, hash: &str) {
    let dir = match std::env::var_os("AIDEOS_LAVAPIPE_HASH_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => return,
    };
    let file = dir.join(format!("{label}.sha256"));
    assert!(
        !file.exists(),
        "{label}: a lavapipe hash was recorded twice"
    );
    std::fs::write(&file, format!("{hash}\n"))
        .unwrap_or_else(|err| panic!("{}: {err}", file.display()));
}

/// The RGBA value of one pixel.
pub fn pixel(frame: &RenderedFrame, x: u32, y: u32) -> [u8; 4] {
    let i = ((y * frame.width + x) * 4) as usize;
    [
        frame.rgba[i],
        frame.rgba[i + 1],
        frame.rgba[i + 2],
        frame.rgba[i + 3],
    ]
}

/// Whether two colours match within `tol` on every channel.
pub fn close(a: [u8; 4], b: [u8; 4], tol: u8) -> bool {
    a.iter().zip(b.iter()).all(|(x, y)| x.abs_diff(*y) <= tol)
}

/// The width and height recorded in a PNG's IHDR chunk.
pub fn png_size(bytes: &[u8]) -> (u32, u32) {
    assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n", "not a PNG");
    let be = |i: usize| u32::from_be_bytes([bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]);
    (be(16), be(20))
}

/// Asserts the GPU tolerance against the CPU reference: a mean channel difference below 1/255 and under 1% of pixels with any channel more than 8 apart.
pub fn assert_gpu_matches_cpu(label: &str, gpu: &RenderedFrame, cpu: &RenderedFrame) -> (f64, f64) {
    assert_eq!(
        (gpu.width, gpu.height),
        (cpu.width, cpu.height),
        "{label}: frame dimensions differ"
    );
    let diffs: Vec<u8> = gpu
        .rgba
        .iter()
        .zip(&cpu.rgba)
        .map(|(a, b)| a.abs_diff(*b))
        .collect();
    let mean = diffs.iter().map(|d| f64::from(*d)).sum::<f64>() / diffs.len() as f64;
    let far = diffs
        .chunks(4)
        .filter(|px| px.iter().any(|d| *d > 8))
        .count() as f64
        / (diffs.len() / 4) as f64;
    assert!(mean < 1.0, "{label}: mean channel difference {mean}");
    assert!(
        far < 0.01,
        "{label}: {:.3}% of pixels differ by more than 8",
        far * 100.0
    );
    (mean, far)
}

/// Writes a synthetic stage package (the IR and its mesh file) into a scratch directory; returns the IR path and the package directory.
pub fn write_stage_package(
    name: &str,
    mesh: Vec<u8>,
    ir: &serde_json::Value,
) -> (PathBuf, PathBuf) {
    let dir = scratch_dir(name);
    std::fs::create_dir_all(dir.join("meshes")).expect("create meshes");
    std::fs::write(dir.join("meshes/stage.mesh"), mesh).expect("write the mesh");
    let ir_path = dir.join("render.json");
    std::fs::write(&ir_path, serde_json::to_vec(ir).expect("serialize")).expect("write the IR");
    (ir_path, dir)
}

/// The frame pixel of a world point: the scene is covered at 1/6, so world (x, y) lands at (160 + x / 6, 90 - y / 6).
pub fn at(frame: &RenderedFrame, wx: f32, wy: f32) -> [u8; 4] {
    pixel(
        frame,
        (160.0 + wx / 6.0).floor() as u32,
        (90.0 - wy / 6.0).floor() as u32,
    )
}

/// Asserts that the package's picture is the same bytes on a repeat render, after other frames and on four threads sharing one stage; returns the six reference frames.
pub fn assert_deterministic(ir: &std::path::Path, dir: &std::path::Path) -> Vec<Vec<u8>> {
    use aideos_render::{Format, Renderer};
    let serial = Renderer::open(ir, Some(dir)).expect("opens");
    let reference: Vec<Vec<u8>> = (0..6)
        .map(|f| serial.render_frame(Format::Long, f).unwrap().rgba)
        .collect();
    // Backwards, after other frames: the same.
    for f in (0..6).rev() {
        assert!(
            serial.render_frame(Format::Long, f).unwrap().rgba == reference[f as usize],
            "frame {f} changed on a re-render"
        );
    }
    // Four threads, each with its own renderer sharing the stage, each drawing every frame in a different order.
    let shared = serial.shared_assets();
    assert!(shared.stage3d.is_some());
    let expected = std::sync::Arc::new(reference.clone());
    let handles: Vec<_> = (0..4u32)
        .map(|t| {
            let (ir, dir, shared, expected) = (
                ir.to_path_buf(),
                dir.to_path_buf(),
                shared.clone(),
                expected.clone(),
            );
            std::thread::spawn(move || {
                let r = Renderer::open_shared(&ir, Some(&dir), shared).expect("opens");
                for k in 0..6u32 {
                    let f = (k * 5 + t) % 6;
                    assert!(
                        r.render_frame(Format::Long, f).unwrap().rgba == expected[f as usize],
                        "thread {t} frame {f} differs"
                    );
                }
            })
        })
        .collect();
    for h in handles {
        h.join().expect("a render thread panicked");
    }
    reference
}
