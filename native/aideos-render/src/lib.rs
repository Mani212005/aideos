//! File Description: The native renderer evaluates Render IR at a frame number and draws with Skia. The CPU is the reference, the `gpu` feature enables an EGL OpenGL Skia surface, and `wgpu-stage` enables Vulkan for the Three stage. The `video` module drives the encoder, `measure` supplies text metrics, and `preview` serves Studio frames.
//! Inputs and outputs: a Render IR file and its package directory -> rendered frames (RGBA pixels, PNG) or an encoded mp4; a measure request -> text widths and line metrics.
//! Used by: the `aideos-render` CLI (src/main.rs), the crate's tests, backend/nativeRenderer.ts through the CLI and backend/preview/previewWorker.ts through `aideos-render preview`.

pub mod eval;
pub mod footage;
#[cfg(feature = "gpu")]
pub mod gpu;
pub mod measure;
pub mod preview;
pub mod raster;
pub mod renderer;
pub mod sha256;
pub mod svg;
pub mod video;

pub use eval::Format;
#[cfg(feature = "wgpu-stage")]
pub use raster::stage3d::{StageAdapter, StageGpu};
pub use renderer::{RenderError, RenderedFrame, Renderer, SharedAssets, StageBackend};
