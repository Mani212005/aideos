//! File Description: Shared helpers for the native renderer's integration tests: the AIDMESH test encoder with its parts and cube, the golden PNG decoder and difference measure, fixture paths, loading the fixture Render IR, fresh scratch package directories under cargo's test temp dir, pixel access and the GPU tolerance against the CPU reference.
//! Inputs and outputs: none -> paths, a loaded `RenderIr`, scratch directories, pixel values and GPU-to-CPU difference measures.
//! Used by: tests/evaluator.rs, tests/render.rs, tests/cli.rs, tests/gpu.rs, tests/golden.rs, tests/stage3d.rs, tests/stage3d_dots.rs, tests/effects.rs.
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

/// One synthetic mesh part: triangles, a dot sample field (positions with ranks, normals fixed to +z) or line segment end points.
pub enum Part {
    Triangles {
        id: &'static str,
        positions: Vec<[f32; 3]>,
        normals: Vec<[f32; 3]>,
        indices: Vec<u32>,
    },
    Points {
        id: &'static str,
        samples: Vec<([f32; 3], f32)>,
    },
    Lines {
        id: &'static str,
        ends: Vec<[f32; 3]>,
    },
}

impl Part {
    /// One triangle facing +z with the given corners.
    pub fn triangle(id: &'static str, corners: [[f32; 3]; 3]) -> Part {
        Part::Triangles {
            id,
            positions: corners.to_vec(),
            normals: vec![[0.0, 0.0, 1.0]; 3],
            indices: vec![0, 1, 2],
        }
    }

    /// The part's IR declaration.
    pub fn declare(&self) -> serde_json::Value {
        use serde_json::json;
        match self {
            Part::Triangles {
                id,
                positions,
                indices,
                ..
            } => {
                json!({"id": id, "vertices": positions.len(), "indices": indices.len(), "uv": false})
            }
            Part::Points { id, samples } => {
                json!({"id": id, "kind": "points", "vertices": samples.len(), "indices": 0, "uv": false})
            }
            Part::Lines { id, ends } => {
                json!({"id": id, "kind": "lines", "vertices": ends.len(), "indices": 0, "uv": false})
            }
        }
    }
}

/// Encodes parts as the AIDMESH format 1 file (flag bit 4: points, bit 5: lines).
pub fn mesh_bytes(parts: &[Part]) -> Vec<u8> {
    let mut out = b"AIDMESH\x01".to_vec();
    out.extend((parts.len() as u32).to_le_bytes());
    for p in parts {
        let (v, i, flags) = match p {
            Part::Triangles {
                positions, indices, ..
            } => (positions.len(), indices.len(), 0u32),
            Part::Points { samples, .. } => (samples.len(), 0, 16),
            Part::Lines { ends, .. } => (ends.len(), 0, 32),
        };
        out.extend((v as u32).to_le_bytes());
        out.extend((i as u32).to_le_bytes());
        out.extend(flags.to_le_bytes());
    }
    let floats =
        |out: &mut Vec<u8>, values: &[f32]| values.iter().for_each(|f| out.extend(f.to_le_bytes()));
    for p in parts {
        match p {
            Part::Triangles {
                positions,
                normals,
                indices,
                ..
            } => {
                positions.iter().for_each(|v| floats(&mut out, v));
                normals.iter().for_each(|v| floats(&mut out, v));
                indices.iter().for_each(|i| out.extend(i.to_le_bytes()));
            }
            Part::Points { samples, .. } => {
                samples.iter().for_each(|(p, _)| floats(&mut out, p));
                samples
                    .iter()
                    .for_each(|_| floats(&mut out, &[0.0, 0.0, 1.0]));
                samples.iter().for_each(|(_, r)| floats(&mut out, &[*r]));
            }
            Part::Lines { ends, .. } => ends.iter().for_each(|e| floats(&mut out, e)),
        }
    }
    out
}

/// A closed 3D cube centered at the origin with half-size `h` and smooth outward corner normals (for ink extrusion).
pub fn cube(id: &'static str, h: f32) -> Part {
    let s = 1.0_f32 / 3.0_f32.sqrt();
    let corners = [
        [-h, -h, h],
        [h, -h, h],
        [h, h, h],
        [-h, h, h],
        [-h, -h, -h],
        [h, -h, -h],
        [h, h, -h],
        [-h, h, -h],
    ];
    let normals = [
        [-s, -s, s],
        [s, -s, s],
        [s, s, s],
        [-s, s, s],
        [-s, -s, -s],
        [s, -s, -s],
        [s, s, -s],
        [-s, s, -s],
    ];
    let indices = vec![
        0, 1, 2, 0, 2, 3, // +z front
        5, 4, 7, 5, 7, 6, // -z back
        4, 0, 3, 4, 3, 7, // -x left
        1, 5, 6, 1, 6, 2, // +x right
        3, 2, 6, 3, 6, 7, // +y top
        4, 5, 1, 4, 1, 0, // -y bottom
    ];
    Part::Triangles {
        id,
        positions: corners.to_vec(),
        normals: normals.to_vec(),
        indices,
    }
}

/// The golden suite's strict tolerance against a reviewed PNG: never loosen it.
pub const GOLDEN_MEAN_ABS_MAX: f64 = 0.05;
pub const GOLDEN_CHANGED_SHARE_MAX: f64 = 0.001;
/// A pixel counts as changed when any channel differs by more than this.
pub const GOLDEN_CHANGED_THRESHOLD: u8 = 8;

/// Decodes a PNG into straight RGB.
pub fn decode_png(bytes: &[u8]) -> (u32, u32, Vec<u8>) {
    use skia_safe::{AlphaType, ColorType, Data, Image, ImageInfo};
    let image = Image::from_encoded(Data::new_copy(bytes)).expect("the golden PNG decodes");
    let (w, h) = (image.width() as u32, image.height() as u32);
    let info = ImageInfo::new(
        (w as i32, h as i32),
        ColorType::RGBA8888,
        AlphaType::Unpremul,
        None,
    );
    let mut rgba = vec![0u8; (w * h * 4) as usize];
    assert!(
        image.read_pixels(
            &info,
            &mut rgba,
            w as usize * 4,
            (0, 0),
            skia_safe::image::CachingHint::Allow
        ),
        "read the golden pixels"
    );
    let mut rgb = Vec::with_capacity((w * h * 3) as usize);
    for px in rgba.chunks(4) {
        rgb.extend_from_slice(&px[..3]);
    }
    (w, h, rgb)
}

/// Mean absolute channel difference and the share of pixels with any channel more than the threshold apart.
pub fn diff(a: &[u8], b: &[u8]) -> (f64, f64) {
    assert_eq!(a.len(), b.len(), "frames differ in size");
    let n = a.len() / 3;
    let mut total = 0u64;
    let mut changed = 0usize;
    for i in 0..n {
        let mut max = 0u8;
        for c in 0..3 {
            let d = a[i * 3 + c].abs_diff(b[i * 3 + c]);
            total += u64::from(d);
            max = max.max(d);
        }
        if max > GOLDEN_CHANGED_THRESHOLD {
            changed += 1;
        }
    }
    (total as f64 / (n * 3) as f64, changed as f64 / n as f64)
}
