//! File Description: Native golden frames: the CPU raster's own reference frames of the films in `fixtures/golden/cases.json` (hello-scene, still-talking, and pictures-stage, long and reel), rendered from the committed Render IR documents in `fixtures/golden/`, downscaled 4x4 to quarter scale and compared with the committed PNGs under the same strict tolerance as backend/journeys/nativeGoldens.ts (mean difference at most 0.05, at most 0.1% of pixels changed by more than 8). `AIDEOS_NATIVE_GOLDEN_UPDATE=1` renders every frame twice, requires identical pixels, and rewrites the PNGs and MANIFEST.json. With `--features wgpu-stage`, non-character 3D prop stage scenes (cel-v1 with toon + ink outline + polygonOffset + animated hierarchy + SVG planes, and dots-v1 with paper + inverted ink + dot sprites + edge lines + treatment spans, in both long and reel) are drawn through the Vulkan stage at full resolution and compared with a fresh CPU render of each frame under the tests/gpu.rs tolerance (mean below 1/255, under 1% of pixels more than 8 apart); on lavapipe two independent devices must also give identical RGBA. The same build also draws a 3D prop stage with the opt-in lit look (`/13`) on a light ground: on every ground pixel the lit frame may only darken (the backdrop shadow), a real shadow must appear behind the prop, and on lavapipe a second device repeats it byte for byte.
//! Inputs and outputs: fixtures/golden/cases.json, <film>/render.<format>.json, <film>/visuals/*.svg, native/fonts and frames/<film>/<format>-<frame>.png -> a passing or failing comparison per frame, or (update mode) new frames and a manifest.
//! Used by: `cargo test --manifest-path native/Cargo.toml` for CPU and `--features wgpu-stage --test golden` for the Vulkan stage.

mod common;

use std::path::{Path, PathBuf};

use aideos_render::{Format, Renderer};
use aideos_render_ir::types::Asset;
use serde::{Deserialize, Serialize};
use skia_safe::{AlphaType, ColorType, Data, Image, ImageInfo};

/// The same tolerance as the journeys' native goldens (backend/journeys/nativeGoldens.ts): never loosen it.
const MEAN_ABS_MAX: f64 = 0.05;
const CHANGED_SHARE_MAX: f64 = 0.001;
/// A pixel counts as changed when any channel differs by more than this.
const CHANGED_THRESHOLD: u8 = 8;
/// The golden scale: every frame is box-averaged 4x4 (a quarter of each side).
const SHRINK: u32 = 4;

/// One IR document and the frames kept from it.
#[derive(Debug, Deserialize)]
struct Case {
    film: String,
    format: String,
    ir: String,
    frames: Vec<u32>,
}

/// One committed golden frame.
#[derive(Debug, Serialize, Deserialize, PartialEq)]
struct GoldenFrame {
    name: String,
    film: String,
    format: String,
    frame: u32,
    width: u32,
    height: u32,
    bytes: u64,
}

/// The golden set's provenance: where it was made and what made it.
#[derive(Debug, Serialize, Deserialize)]
struct Manifest {
    platform: String,
    renderer: String,
    skia: String,
    scale: f64,
    tolerance: Tolerance,
    frames: Vec<GoldenFrame>,
}

#[derive(Debug, Serialize, Deserialize)]
struct Tolerance {
    #[serde(rename = "meanAbs")]
    mean_abs: f64,
    #[serde(rename = "changedShare")]
    changed_share: f64,
}

/// The Skia pin the golden frames were made with (recorded in MANIFEST.json when the set is regenerated).
const SKIA_PIN: &str = "0.157.0";

/// The golden fixture folder.
fn golden_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures/golden")
}

/// The vendored fonts every emitted film uses.
fn fonts_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../fonts")
}

/// The cases the fixture IR documents define.
fn cases() -> Vec<Case> {
    let text =
        std::fs::read_to_string(golden_dir().join("cases.json")).expect("cases.json is committed");
    serde_json::from_str(&text).expect("cases.json parses")
}

/// Copies a directory of regular files (non recursive) into `to`.
fn copy_files(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).expect("create the package directory");
    for entry in std::fs::read_dir(from).expect("read the directory") {
        let entry = entry.expect("directory entry");
        if entry.file_type().expect("file type").is_file() {
            std::fs::copy(entry.path(), to.join(entry.file_name())).expect("copy a package file");
        }
    }
}

/// A renderer over one case's IR with its package (artwork and vendored fonts) staged in a scratch directory.
fn renderer_for(case: &Case) -> Renderer {
    let (ir, package) = stage_package(case);
    Renderer::new(ir, &package).expect("the golden package loads")
}

/// Stages one case's package (artwork, mesh, pictures and vendored fonts) in a scratch directory and loads its IR.
fn stage_package(case: &Case) -> (aideos_render_ir::types::RenderIr, PathBuf) {
    let package = common::scratch_dir(&format!("golden-{}-{}", case.film, case.format));
    copy_files(
        &golden_dir().join(&case.film).join("visuals"),
        &package.join("visuals"),
    );
    // A Three-stage film also ships its mesh file.
    let meshes = golden_dir().join(&case.film).join("meshes");
    if meshes.is_dir() {
        copy_files(&meshes, &package.join("meshes"));
    }
    // A film with pictures (`aideos.render/3`) ships each pinned PNG.
    let pictures = golden_dir().join(&case.film).join("pictures");
    if pictures.is_dir() {
        copy_files(&pictures, &package.join("pictures"));
    }
    let ir =
        aideos_render_ir::load_from_path(golden_dir().join(&case.ir)).expect("the golden IR loads");
    for asset in &ir.assets {
        if let Asset::Font(font) = asset {
            let target = package.join(&font.path);
            std::fs::create_dir_all(target.parent().expect("font parent"))
                .expect("create the fonts directory");
            let name = Path::new(&font.path).file_name().expect("font file name");
            std::fs::copy(fonts_dir().join(name), target).expect("copy a vendored font");
        }
    }
    (ir, package)
}

/// The Vulkan adapter the wgpu tests draw on: lavapipe unless AIDEOS_STAGE_TEST_ADAPTER asks for hardware.
#[cfg(all(feature = "wgpu-stage", target_os = "linux"))]
fn test_adapter() -> aideos_render::StageAdapter {
    use aideos_render::StageAdapter;
    match std::env::var("AIDEOS_STAGE_TEST_ADAPTER").as_deref() {
        Ok("hardware") => StageAdapter::Hardware,
        Ok("lavapipe") | Err(std::env::VarError::NotPresent) => StageAdapter::Lavapipe,
        other => panic!("AIDEOS_STAGE_TEST_ADAPTER must be hardware or lavapipe, got {other:?}"),
    }
}

/// The render format a case names.
fn format_of(case: &Case) -> Format {
    match case.format.as_str() {
        "long" => Format::Long,
        "reel" => Format::Reel,
        other => panic!("unknown golden format {other}"),
    }
}

/// Renders one frame on the CPU raster and box-averages it down 4x4 into straight RGB.
fn render_small(renderer: &Renderer, format: Format, frame: u32) -> (u32, u32, Vec<u8>) {
    let full = renderer
        .render_frame(format, frame)
        .expect("the frame renders");
    assert!(
        full.width % SHRINK == 0 && full.height % SHRINK == 0,
        "frame size {}x{} is not divisible by {SHRINK}",
        full.width,
        full.height
    );
    let (w, h) = (full.width / SHRINK, full.height / SHRINK);
    let mut rgb = Vec::with_capacity((w * h * 3) as usize);
    for y in 0..h {
        for x in 0..w {
            let mut sum = [0u32; 3];
            for dy in 0..SHRINK {
                for dx in 0..SHRINK {
                    let i = (((y * SHRINK + dy) * full.width + x * SHRINK + dx) * 4) as usize;
                    for (c, total) in sum.iter_mut().enumerate() {
                        *total += u32::from(full.rgba[i + c]);
                    }
                }
            }
            for s in sum {
                rgb.push(((s + SHRINK * SHRINK / 2) / (SHRINK * SHRINK)) as u8);
            }
        }
    }
    (w, h, rgb)
}

/// Encodes straight RGB as an opaque PNG with Skia's encoder.
fn encode_png(w: u32, h: u32, rgb: &[u8]) -> Vec<u8> {
    let mut rgba = Vec::with_capacity((w * h * 4) as usize);
    for px in rgb.chunks(3) {
        rgba.extend_from_slice(&[px[0], px[1], px[2], 255]);
    }
    let info = ImageInfo::new(
        (w as i32, h as i32),
        ColorType::RGBA8888,
        AlphaType::Unpremul,
        None,
    );
    let pixmap = skia_safe::Pixmap::new(&info, &mut rgba, w as usize * 4).expect("wrap the pixels");
    skia_safe::png_encoder::encode_pixmap(&pixmap, &Default::default())
        .expect("encode the PNG")
        .as_bytes()
        .to_vec()
}

/// Decodes a PNG into straight RGB.
fn decode_png(bytes: &[u8]) -> (u32, u32, Vec<u8>) {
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
fn diff(a: &[u8], b: &[u8]) -> (f64, f64) {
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
        if max > CHANGED_THRESHOLD {
            changed += 1;
        }
    }
    (total as f64 / (n * 3) as f64, changed as f64 / n as f64)
}

/// Builds a self-contained non-character 3D prop stage package (ground SVG, foreground SVG, animated cube + fin with toon, basic, ink outline, polygonOffset, optional dots-v1 samples/edges/spans and optional lit look `/13`) for Vulkan parity and lit shadow tests.
#[cfg(all(feature = "wgpu-stage", target_os = "linux"))]
fn stage3d_prop_package(
    name: &str,
    with_dots: bool,
    ground_hex: &str,
) -> (serde_json::Value, PathBuf) {
    use serde_json::json;

    let package = common::scratch_dir(name);
    std::fs::create_dir_all(package.join("visuals")).expect("create visuals");
    std::fs::create_dir_all(package.join("meshes")).expect("create meshes");
    std::fs::write(
        package.join("visuals/background.svg"),
        format!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="-960 -960 1920 1920"><rect x="-960" y="-960" width="1920" height="1920" fill="{ground_hex}"/></svg>"##
        ),
    )
    .expect("write ground");
    std::fs::write(
        package.join("visuals/foreground.svg"),
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="-960 -960 1920 1920"><rect x="-420" y="340" width="220" height="40" rx="8" fill="#635BFF"/></svg>"##,
    )
    .expect("write foreground");

    // Closed cube of half-size 180 (for cel/lit casting and ink extrusion) plus an angled fin triangle.
    let s = 1.0_f32 / 3.0_f32.sqrt();
    let h = 180.0_f32;
    let cube_pos: [[f32; 3]; 8] = [
        [-h, -h, h],
        [h, -h, h],
        [h, h, h],
        [-h, h, h],
        [-h, -h, -h],
        [h, -h, -h],
        [h, h, -h],
        [-h, h, -h],
    ];
    let cube_nrm: [[f32; 3]; 8] = [
        [-s, -s, s],
        [s, -s, s],
        [s, s, s],
        [-s, s, s],
        [-s, -s, -s],
        [s, -s, -s],
        [s, s, -s],
        [-s, s, -s],
    ];
    let cube_idx: [u32; 36] = [
        0, 1, 2, 0, 2, 3, 5, 4, 7, 5, 7, 6, 4, 0, 3, 4, 3, 7, 1, 5, 6, 1, 6, 2, 3, 2, 6, 3, 6, 7,
        4, 5, 1, 4, 1, 0,
    ];
    let fin_pos: [[f32; 3]; 3] = [
        [-220.0, -40.0, 200.0],
        [220.0, -40.0, 200.0],
        [0.0, 220.0, 200.0],
    ];
    let fin_nrm: [[f32; 3]; 3] = [[0.0, 0.0, 1.0]; 3];
    let fin_idx: [u32; 3] = [0, 1, 2];

    // Optional dots-v1 sample points over the cube front face and edge line segments along its rim.
    let mut dot_pos: Vec<[f32; 3]> = Vec::new();
    let mut dot_nrm: Vec<[f32; 3]> = Vec::new();
    let mut dot_rank: Vec<f32> = Vec::new();
    for iy in 0..12 {
        for ix in 0..12 {
            dot_pos.push([
                -165.0 + ix as f32 * 30.0,
                -165.0 + iy as f32 * 30.0,
                h + 1.0,
            ]);
            dot_nrm.push([0.0, 0.0, 1.0]);
            dot_rank.push(((ix * 7 + iy * 13) % 20) as f32 / 20.0);
        }
    }
    let edge_ends: [[f32; 3]; 8] = [
        [-h, -h, h + 2.0],
        [h, -h, h + 2.0],
        [h, -h, h + 2.0],
        [h, h, h + 2.0],
        [h, h, h + 2.0],
        [-h, h, h + 2.0],
        [-h, h, h + 2.0],
        [-h, -h, h + 2.0],
    ];

    let mut mesh = b"AIDMESH\x01".to_vec();
    let part_count: u32 = if with_dots { 4 } else { 2 };
    mesh.extend(part_count.to_le_bytes());
    // Header table: (vertices, indices, flags)
    for (v, i, flags) in [
        (cube_pos.len() as u32, cube_idx.len() as u32, 0u32),
        (fin_pos.len() as u32, fin_idx.len() as u32, 0u32),
    ] {
        mesh.extend(v.to_le_bytes());
        mesh.extend(i.to_le_bytes());
        mesh.extend(flags.to_le_bytes());
    }
    if with_dots {
        mesh.extend((dot_pos.len() as u32).to_le_bytes());
        mesh.extend(0u32.to_le_bytes());
        mesh.extend(16u32.to_le_bytes()); // points flag
        mesh.extend((edge_ends.len() as u32).to_le_bytes());
        mesh.extend(0u32.to_le_bytes());
        mesh.extend(32u32.to_le_bytes()); // lines flag
    }
    let push_f32 =
        |buf: &mut Vec<u8>, slice: &[f32]| slice.iter().for_each(|f| buf.extend(f.to_le_bytes()));
    cube_pos.iter().for_each(|v| push_f32(&mut mesh, v));
    cube_nrm.iter().for_each(|v| push_f32(&mut mesh, v));
    cube_idx.iter().for_each(|i| mesh.extend(i.to_le_bytes()));
    fin_pos.iter().for_each(|v| push_f32(&mut mesh, v));
    fin_nrm.iter().for_each(|v| push_f32(&mut mesh, v));
    fin_idx.iter().for_each(|i| mesh.extend(i.to_le_bytes()));
    if with_dots {
        dot_pos.iter().for_each(|v| push_f32(&mut mesh, v));
        dot_nrm.iter().for_each(|v| push_f32(&mut mesh, v));
        dot_rank.iter().for_each(|r| push_f32(&mut mesh, &[*r]));
        edge_ends.iter().for_each(|v| push_f32(&mut mesh, v));
    }
    std::fs::write(package.join("meshes/stage.mesh"), &mesh).expect("write mesh");

    let mut mesh_parts = vec![
        json!({"id": "cube", "vertices": cube_pos.len(), "indices": cube_idx.len(), "uv": false}),
        json!({"id": "fin", "vertices": fin_pos.len(), "indices": fin_idx.len(), "uv": false}),
    ];
    if with_dots {
        mesh_parts.push(json!({"id": "cube.dots", "kind": "points", "vertices": dot_pos.len(), "indices": 0, "uv": false}));
        mesh_parts.push(json!({"id": "cube.edges", "kind": "lines", "vertices": edge_ends.len(), "indices": 0, "uv": false}));
    }

    let mut cube_drawable = json!({
        "id": "prop.cube", "node": "prop.cube", "part": "cube",
        "material": {"kind": "toon", "color": [0.22, 0.45, 0.78], "side": "front"}
    });
    let mut ink_drawable = json!({
        "id": "prop.cubeInk", "node": "prop.cubeInk", "part": "cube",
        "material": {"kind": "ink", "color": [0.02, 0.02, 0.04], "width": 16.0, "side": "back"}
    });
    let mut fin_drawable = json!({
        "id": "prop.fin", "node": "prop.fin", "part": "fin",
        "material": {"kind": "basic", "color": [0.95, 0.93, 0.88], "side": "double", "polygonOffset": {"factor": -2.0, "units": -2.0}}
    });
    if with_dots {
        cube_drawable["group"] = json!("prop");
        cube_drawable["order"] = json!(0);
        cube_drawable["dots"] = json!({
            "material": {"kind": "basic", "color": [0.003, 0.003, 0.0033], "side": "front"},
            "order": 3,
            "samples": {"part": "cube.dots", "tone": 0.7},
            "edges": {"part": "cube.edges", "color": [1.0, 1.0, 1.0], "order": 4}
        });
        ink_drawable["group"] = json!("prop");
        ink_drawable["order"] = json!(1);
        ink_drawable["dots"] = json!({
            "material": {"kind": "ink", "color": [1.0, 1.0, 1.0], "width": 16.0, "side": "back"},
            "order": 1
        });
        fin_drawable["group"] = json!("prop");
        fin_drawable["order"] = json!(2);
        fin_drawable["dots"] = json!({
            "material": {"kind": "basic", "color": [1.0, 1.0, 1.0], "side": "double"},
            "order": 5
        });
    }

    let mut stage3d = json!({
        "kind": "stage3d", "id": "stage", "mesh": "stage-mesh",
        "treatment": if with_dots { "dots-v1" } else { "cel-v1" },
        "projection": {"cameraZ": 2000, "near": 0.1, "far": 10000},
        "lighting": {
            "directional": {"position": [3, 6, 5], "target": [0, 0, 0], "color": [1, 1, 1], "intensity": 2},
            "ambient": {"color": [1, 1, 1], "intensity": 0.9424777960769379}
        },
        "ramp": [90, 175, 255],
        "output": {"dpr": 1, "antialias": true, "colorSpace": "srgb", "toneMapping": "none", "exposure": 1},
        "sampleFrames": 3,
        "nodes": [
            {"id": "prop.root", "position": [0, 0, 200], "quaternion": [0, 0, 0, 1], "scale": 1},
            {"id": "prop.cube", "parent": "prop.root", "position": [0, 0, 0], "quaternion": [0, 0, 0, 1], "scale": 1},
            {"id": "prop.cubeInk", "parent": "prop.cube", "position": [0, 0, 0], "quaternion": [0, 0, 0, 1], "scale": 1},
            {"id": "prop.fin", "parent": "prop.root", "position": [0, 40, 0], "quaternion": [0, 0, 0, 1], "scale": 1}
        ],
        "channels": [
            {"node": "prop.root", "quaternion": [
                0.0, 0.0, 0.0, 1.0,
                0.0, 0.17364817766693033, 0.0, 0.984807753012208,
                0.0, 0.3420201433256687, 0.0, 0.9396926207859084
            ]}
        ],
        "drawables": [cube_drawable, ink_drawable, fin_drawable]
    });
    if with_dots {
        stage3d["groups"] = json!([{"id": "prop", "treatment": "dots-v1"}]);
        stage3d["spans"] = json!([{"startFrame": 2, "endFrame": 3, "treatment": "cel-v1"}]);
    }

    let doc = json!({
        "schema": "aideos.render/2",
        "film": {"id": name, "fps": 30, "durationFrames": 6},
        "scene": {"width": 1920, "height": 1920},
        "formats": {"long": {"width": 1920, "height": 1080}, "reel": {"width": 1080, "height": 1920}},
        "background": ground_hex,
        "assets": [
            {"kind": "svg", "id": "bg", "path": "visuals/background.svg", "elementIds": []},
            {"kind": "svg", "id": "fg", "path": "visuals/foreground.svg", "elementIds": []},
            {"kind": "mesh", "id": "stage-mesh", "path": "meshes/stage.mesh", "parts": mesh_parts}
        ],
        "camera": {
            "centerX": [{"frame": 0, "value": 960, "ease": "linear"}, {"frame": 2, "value": 1000}],
            "centerY": [{"frame": 0, "value": 960}],
            "zoom": [{"frame": 0, "value": 1.0}],
            "rotation": [{"frame": 0, "value": 0}]
        },
        "stage": [
            {"kind": "svg", "id": "ground-plane", "asset": "bg", "x": 960, "y": 960, "scale": 1, "rotation": 0, "layer": 0, "tracks": [], "elementTracks": []},
            stage3d,
            {"kind": "svg", "id": "front-plane", "asset": "fg", "x": 960, "y": 960, "scale": 1, "rotation": 0, "layer": 1, "tracks": [], "elementTracks": []}
        ],
        "overlay": [],
        "audio": []
    });
    (doc, package)
}

/// Compares each full-resolution wgpu stage frame (cel-v1 with ink outlines and dots-v1 with sprites/edges/spans, in long and reel), composited with its Skia planes, to a fresh CPU render of the same frame.
#[cfg(all(feature = "wgpu-stage", target_os = "linux"))]
#[test]
fn wgpu_stage_matches_the_cpu_reference() {
    use std::sync::Arc;

    use aideos_render::{StageAdapter, StageGpu};

    let selection = test_adapter();
    let gpu =
        Arc::new(StageGpu::new(selection).expect("the requested Vulkan adapter is available"));
    let repeat = matches!(selection, StageAdapter::Lavapipe)
        .then(|| Arc::new(StageGpu::new(selection).expect("a second lavapipe device opens")));
    let info = gpu.adapter_info();
    eprintln!(
        "wgpu stage: {} ({}, {})",
        info.name, info.driver, info.driver_info
    );
    for (name, with_dots) in [("prop-stage-cel", false), ("prop-stage-dots", true)] {
        let (doc, package) = stage3d_prop_package(name, with_dots, "#0A0A0B");
        let text = doc.to_string();
        for format in [Format::Long, Format::Reel] {
            let cpu = Renderer::new(
                aideos_render_ir::load_from_str(&text).expect("prop stage IR loads"),
                &package,
            )
            .expect("cpu renderer opens");
            let renderer = Renderer::new(
                aideos_render_ir::load_from_str(&text).expect("prop stage IR loads"),
                &package,
            )
            .expect("gpu renderer opens")
            .with_stage_gpu(gpu.clone());
            let repeat_r = repeat.as_ref().map(|g| {
                Renderer::new(
                    aideos_render_ir::load_from_str(&text).expect("prop stage IR loads"),
                    &package,
                )
                .expect("repeat renderer opens")
                .with_stage_gpu(g.clone())
            });
            for frame in [0u32, 1, 2] {
                let label = format!("{name}-{format:?}-{frame}");
                let full = renderer
                    .render_frame(format, frame)
                    .unwrap_or_else(|err| panic!("{label}: {err}"));
                if let Some(repeat_r) = &repeat_r {
                    let second = repeat_r
                        .render_frame(format, frame)
                        .expect("lavapipe repeat renders");
                    assert!(
                        full == second,
                        "{label}: independent lavapipe renders differ"
                    );
                    eprintln!(
                        "lavapipe RGBA SHA-256 {label} {}",
                        aideos_render::sha256::sha256_hex(&full.rgba)
                    );
                }
                let reference = cpu
                    .render_frame(format, frame)
                    .unwrap_or_else(|err| panic!("{label} (cpu): {err}"));
                let (mean, far) = common::assert_gpu_matches_cpu(&label, &full, &reference);
                eprintln!(
                    "{label}: mean {mean:.5}, {:.5}% of pixels differ by more than 8",
                    far * 100.0
                );
            }
        }
    }
}

/// The lit look (`/13`) on a non-character 3D prop stage over a light ground: wherever the prop does not cover the ground (the cel frame equals the frame with the stage hidden), the lit frame is never brighter than the ground and is clearly darker behind the prop; on lavapipe a second device draws the lit frame byte for byte.
#[cfg(all(feature = "wgpu-stage", target_os = "linux"))]
#[test]
fn wgpu_lit_look_only_darkens_the_ground_behind_the_cast() {
    use std::sync::Arc;

    use aideos_render::{StageAdapter, StageGpu};
    use serde_json::json;

    let selection = test_adapter();
    let gpu =
        Arc::new(StageGpu::new(selection).expect("the requested Vulkan adapter is available"));
    let (doc, package) = stage3d_prop_package("prop-stage-lit", false, "#F8F6F0");
    // One document per variant: the stage hidden, the cel look, or the lit look.
    let variant = |lit: bool, hidden: bool, gpu: &Arc<StageGpu>| -> Renderer {
        let mut doc = doc.clone();
        let stage = doc["stage"]
            .as_array_mut()
            .and_then(|nodes| nodes.iter_mut().find(|n| n["kind"] == "stage3d"))
            .expect("the film has a Three stage");
        if hidden {
            stage["opacity"] = json!(0);
        }
        if lit {
            stage["lit"] = json!({"shadow": {"catcherZ": -30, "softness": 10, "strength": 0.5}, "toneMapping": "aces-filmic", "exposure": 1});
            doc["schema"] = json!("aideos.render/13");
            doc["underlay"] = json!([]);
        }
        let ir = aideos_render_ir::load_from_str(&doc.to_string()).expect("the variant IR loads");
        Renderer::new(ir, &package)
            .expect("the variant package loads")
            .with_stage_gpu(gpu.clone())
    };
    let render = |r: &Renderer| {
        r.render_frame(Format::Long, 1)
            .expect("the frame renders")
            .rgba
    };
    let bare = render(&variant(false, true, &gpu));
    let cel = render(&variant(false, false, &gpu));
    let lit = render(&variant(true, false, &gpu));
    let (mut ground, mut shadowed) = (0usize, 0usize);
    for ((b, c), l) in bare
        .chunks_exact(4)
        .zip(cel.chunks_exact(4))
        .zip(lit.chunks_exact(4))
    {
        if b != c {
            continue;
        }
        ground += 1;
        assert!(
            (0..3).all(|k| l[k] <= b[k]),
            "the lit look brightened a ground pixel: {b:?} -> {l:?}"
        );
        if (0..3).any(|k| b[k] - l[k] >= 16) {
            shadowed += 1;
        }
    }
    eprintln!("lit look: {shadowed} of {ground} ground pixels darkened by 16 levels or more");
    assert!(
        shadowed > 2_000,
        "the backdrop shadow is missing: {shadowed} ground pixels darkened"
    );
    if matches!(selection, StageAdapter::Lavapipe) {
        let second = Arc::new(StageGpu::new(selection).expect("a second lavapipe device opens"));
        assert!(
            render(&variant(true, false, &second)) == lit,
            "independent lavapipe devices drew the lit look differently"
        );
    }
}

/// The committed golden file of one frame.
fn golden_name(case: &Case, frame: u32) -> String {
    format!("frames/{}/{}-{frame}.png", case.film, case.format)
}

/// This machine's platform string, as the manifest records it.
fn platform() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

/// Update mode: renders every frame twice, requires identical pixels, writes the PNGs and the manifest.
fn update() {
    let mut frames = Vec::new();
    for case in cases() {
        let format = format_of(&case);
        let (first, second) = (renderer_for(&case), renderer_for(&case));
        for &frame in &case.frames {
            let a = render_small(&first, format, frame);
            let b = render_small(&second, format, frame);
            assert_eq!(a, b, "{} {} frame {frame} differs between two renders on this machine, so it cannot be a golden", case.film, case.format);
            let png = encode_png(a.0, a.1, &a.2);
            let name = golden_name(&case, frame);
            let path = golden_dir().join(&name);
            std::fs::create_dir_all(path.parent().expect("frame parent"))
                .expect("create the frame directory");
            std::fs::write(&path, &png).expect("write the golden frame");
            frames.push(GoldenFrame {
                name,
                film: case.film.clone(),
                format: case.format.clone(),
                frame,
                width: a.0,
                height: a.1,
                bytes: png.len() as u64,
            });
        }
    }
    let manifest = Manifest {
        platform: platform(),
        renderer: format!("aideos-render {}", env!("CARGO_PKG_VERSION")),
        skia: format!("skia-safe ={SKIA_PIN} (features gl, textlayout, embed-freetype)"),
        scale: 1.0 / f64::from(SHRINK),
        tolerance: Tolerance {
            mean_abs: MEAN_ABS_MAX,
            changed_share: CHANGED_SHARE_MAX,
        },
        frames,
    };
    let text = serde_json::to_string_pretty(&manifest).expect("serialize the manifest");
    std::fs::write(golden_dir().join("MANIFEST.json"), format!("{text}\n"))
        .expect("write the manifest");
}

/// The committed manifest.
fn manifest() -> Manifest {
    let text = std::fs::read_to_string(golden_dir().join("MANIFEST.json"))
        .expect("MANIFEST.json is committed (run with AIDEOS_NATIVE_GOLDEN_UPDATE=1 to make it)");
    serde_json::from_str(&text).expect("MANIFEST.json parses")
}

/// Every native golden frame is reproduced by the CPU raster within the strict tolerance.
#[test]
fn native_golden_frames_are_reproduced() {
    if std::env::var("AIDEOS_NATIVE_GOLDEN_UPDATE").as_deref() == Ok("1") {
        update();
        return;
    }
    if !cfg!(target_os = "linux") {
        eprintln!(
            "native goldens are verified on Linux only: macOS glyphs are rasterized by CoreText"
        );
        return;
    }
    let manifest = manifest();
    assert_eq!(
        manifest.platform,
        platform(),
        "the goldens were made on {} but this is {}",
        manifest.platform,
        platform()
    );
    let expected: Vec<(String, u32)> = cases()
        .iter()
        .flat_map(|c| c.frames.iter().map(move |f| (golden_name(c, *f), *f)))
        .collect();
    let listed: Vec<(String, u32)> = manifest
        .frames
        .iter()
        .map(|f| (f.name.clone(), f.frame))
        .collect();
    assert_eq!(
        listed, expected,
        "the manifest no longer matches cases.json: regenerate with AIDEOS_NATIVE_GOLDEN_UPDATE=1"
    );
    let mut failures = Vec::new();
    for case in cases() {
        let format = format_of(&case);
        let renderer = renderer_for(&case);
        for &frame in &case.frames {
            let name = golden_name(&case, frame);
            let (w, h, rgb) = render_small(&renderer, format, frame);
            let bytes = std::fs::read(golden_dir().join(&name))
                .unwrap_or_else(|e| panic!("{name} is listed but cannot be read: {e}"));
            let (gw, gh, golden) = decode_png(&bytes);
            if (gw, gh) != (w, h) {
                failures.push(format!(
                    "{name}: golden is {gw}x{gh} but the render is {w}x{h}"
                ));
                continue;
            }
            let (mean_abs, changed) = diff(&golden, &rgb);
            if mean_abs > MEAN_ABS_MAX || changed > CHANGED_SHARE_MAX {
                failures.push(format!(
                    "{name}: {:.3}% of pixels changed, mean difference {mean_abs:.3}",
                    changed * 100.0
                ));
            }
        }
    }
    assert!(
        failures.is_empty(),
        "native frames no longer render as they did:\n{}",
        failures.join("\n")
    );
}

/// The manifest records the tolerance this test enforces, so a loosened constant cannot pass silently.
#[test]
fn the_manifest_matches_the_tolerance() {
    if !golden_dir().join("MANIFEST.json").exists() {
        return;
    }
    let manifest = manifest();
    assert_eq!(manifest.tolerance.mean_abs, MEAN_ABS_MAX);
    assert_eq!(manifest.tolerance.changed_share, CHANGED_SHARE_MAX);
}
