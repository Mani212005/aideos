//! File Description: Behavioural test of the optional GPU path (built only with `--features gpu`, which needs an EGL driver): the GPU frame matches the CPU reference closely. GPU output is never byte-compared; the CPU raster is the reference.
//! Inputs and outputs: the fixture package -> a GPU and a CPU render of the same frame, compared pixel by pixel.
//! Used by: `cargo test --manifest-path native/Cargo.toml --features gpu`.
#![cfg(feature = "gpu")]

mod common;

use aideos_render::gpu::GpuContext;
use aideos_render::{Format, Renderer};

/// Checks that the gpu frame matches the cpu reference.
#[test]
fn the_gpu_frame_matches_the_cpu_reference() {
    let renderer = Renderer::new(common::tiny_scene(), &common::package_dir()).expect("loads");
    let mut gpu = GpuContext::new().expect("a GPU context (this test needs an EGL driver)");
    for format in [Format::Long, Format::Reel] {
        let g = gpu.render_frame(&renderer, format, 43).expect("gpu render");
        let c = renderer.render_frame(format, 43).expect("cpu render");
        common::assert_gpu_matches_cpu(&format!("{format:?}"), &g, &c);
    }
}
