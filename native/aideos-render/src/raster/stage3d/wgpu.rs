//! File Description: The optional Vulkan stage backend. It rasterizes the prepared cel and dots geometry into a cropped multisampled layer for the Skia compositor. A stage with the opt-in lit look (`/13`) is drawn over the whole frame by the lit passes in `lit.rs` (a shadow map, the lit shader and the backdrop), created on the first lit frame; every other stage takes the unchanged cel and dots path.
//! Inputs and outputs: a wgpu adapter choice, prepared stage geometry and materials -> a premultiplied RGBA8 stage layer.
//! Used by: the native frame renderer through Renderer::with_stage_gpu.

use std::borrow::Cow;
use std::sync::{mpsc, OnceLock};
use std::time::Duration;

use aideos_render_ir::types::Side;
use bytemuck::{Pod, Zeroable};
use wgpu::{util::DeviceExt, *};

use super::dots::Sprite;
use super::setup::{Look, Prepared};
use super::{Layer, Shading, Stage3dScene, SUBPIXEL};
use crate::eval::CameraPose;

#[path = "lit.rs"]
mod lit;

const COLOR: TextureFormat = TextureFormat::Rgba8Unorm;
const DEPTH: TextureFormat = TextureFormat::Depth32Float;
const TOON: u32 = 1;

/// Which Vulkan adapter draws the Three stage.
#[derive(Clone, Copy, Debug)]
pub enum StageAdapter {
    /// Selects the preferred hardware adapter.
    Hardware,
    /// Selects Mesa's Vulkan software rasterizer for reproducible reference stills.
    Lavapipe,
}

/// A reusable, headless stage rasterizer.
pub struct StageGpu {
    info: AdapterInfo,
    device: Device,
    queue: Queue,
    single_sample: StagePipelines,
    multisample: StagePipelines,
    /// The lit look's pipelines, made on the first lit frame.
    lit: OnceLock<Result<lit::LitPipelines, String>>,
}

/// The opaque and transparent passes at one sample count.
struct StagePipelines {
    triangles: RenderPipeline,
    sprites: RenderPipeline,
}

/// A vertex in clip space with its world normal in the interpolant.
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Vertex {
    position: [f32; 3],
    attribute: [f32; 3],
    material: u32,
}

/// A point sprite's snapped coverage rectangle, point coordinates, depth and derivative quad origin.
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct DotInstance {
    bounds: [f32; 4],
    point: [f32; 4],
    quad_phase: [i32; 2],
}

/// A shader material record. The first word selects flat or toon shading.
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Material {
    kind: u32,
    data: u32,
    count: u32,
    /// Aligns `tint` to 16 bytes, as WGSL lays the record out.
    _pad: u32,
    tint: [f32; 4],
}

/// The clipped rectangle the layer occupies in frame pixels.
#[derive(Clone, Copy)]
struct Crop {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

impl Crop {
    /// Clips the layer to the union of the visible triangle and sprite bounds.
    fn for_frame(prepared: &Prepared) -> Option<Self> {
        let (x, y, right, bottom) = prepared
            .tris
            .iter()
            .map(|t| (t.x0, t.y0, t.x1, t.y1))
            .chain(prepared.sprites.iter().map(|s| (s.x0, s.y0, s.x1, s.y1)))
            .reduce(|a, b| (a.0.min(b.0), a.1.min(b.1), a.2.max(b.2), a.3.max(b.3)))?;
        Some(Self {
            x,
            y,
            width: (right - x + 1) as u32,
            height: (bottom - y + 1) as u32,
        })
    }

    /// Maps a snapped frame vertex into the cropped target's clip coordinates.
    fn position(self, (x, y): (i64, i64), depth: f64) -> [f32; 3] {
        let local_x = x as f64 / SUBPIXEL as f64 - f64::from(self.x);
        let local_y = y as f64 / SUBPIXEL as f64 - f64::from(self.y);
        // Flip the target vertically to use the reference GL sample positions in Vulkan.
        [
            (2.0 * local_x / f64::from(self.width) - 1.0) as f32,
            (2.0 * local_y / f64::from(self.height) - 1.0) as f32,
            depth as f32,
        ]
    }

    /// Places a GL-space sprite in the vertically flipped target, retaining the full-frame derivative phase.
    fn dot(self, sprite: &Sprite, frame_height: u32) -> DotInstance {
        let frame_height = i64::from(frame_height);
        let first = self.position((sprite.xlo, frame_height * SUBPIXEL - sprite.ylo), 0.0);
        let last = self.position((sprite.xhi, frame_height * SUBPIXEL - sprite.yhi), 0.0);
        let bottom = frame_height - i64::from(self.y) - i64::from(self.height);
        DotInstance {
            bounds: [first[0], first[1], last[0], last[1]],
            point: [
                (sprite.ox - f64::from(self.x)) as f32,
                (sprite.oy - bottom as f64) as f32,
                sprite.size as f32,
                sprite.z,
            ],
            quad_phase: [self.x & 1, (bottom & 1) as i32],
        }
    }
}

impl StageGpu {
    /// Opens the requested Vulkan adapter and creates the stage pipelines once.
    pub fn new(selection: StageAdapter) -> Result<Self, String> {
        let mut descriptor = InstanceDescriptor::new_without_display_handle();
        descriptor.backends = Backends::VULKAN;
        let instance = Instance::new(descriptor);
        let adapter = match selection {
            StageAdapter::Hardware => {
                let adapter =
                    pollster::block_on(instance.request_adapter(&RequestAdapterOptions {
                        power_preference: PowerPreference::HighPerformance,
                        ..Default::default()
                    }))
                    .map_err(|err| format!("no Vulkan hardware adapter: {err}"))?;
                if adapter.get_info().device_type == DeviceType::Cpu {
                    return Err(
                        "no Vulkan hardware adapter; use the CPU stage or select lavapipe".into(),
                    );
                }
                adapter
            }
            StageAdapter::Lavapipe => {
                pollster::block_on(instance.enumerate_adapters(Backends::VULKAN))
                    .into_iter()
                    .find(|adapter| {
                        let info = adapter.get_info();
                        info.device_type == DeviceType::Cpu && info.driver == "llvmpipe"
                    })
                    .ok_or("Mesa lavapipe was not found by the Vulkan loader")?
            }
        };
        let info = adapter.get_info();
        let (device, queue) =
            pollster::block_on(adapter.request_device(&DeviceDescriptor::default()))
                .map_err(|err| format!("cannot open Vulkan adapter {}: {err}", info.name))?;
        let scope = device.push_error_scope(ErrorFilter::Validation);
        let shader = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("Three stage"),
            source: ShaderSource::Wgsl(Cow::Borrowed(include_str!("stage.wgsl"))),
        });
        let single_sample = create_pipelines(&device, &shader, 1);
        let multisample = create_pipelines(&device, &shader, 4);
        if let Some(err) = pollster::block_on(scope.pop()) {
            return Err(format!(
                "cannot create the stage pipelines on {}: {err}",
                info.name
            ));
        }
        Ok(Self {
            info,
            device,
            queue,
            single_sample,
            multisample,
            lit: OnceLock::new(),
        })
    }

    /// The lit look's pipelines, created on first use.
    fn lit_pipelines(&self) -> Result<&lit::LitPipelines, String> {
        self.lit
            .get_or_init(|| lit::LitPipelines::new(&self.device))
            .as_ref()
            .map_err(|err| format!("{err} on {}", self.info.name))
    }

    /// Identifies the adapter and driver used for this stage.
    pub fn adapter_info(&self) -> &AdapterInfo {
        &self.info
    }

    /// Projects and rasterizes a stage using the same prepared geometry as the CPU path.
    pub(in crate::raster) fn render_layer(
        &self,
        scene: &Stage3dScene,
        frame: u32,
        camera: &CameraPose,
        scene_size: (f64, f64),
        frame_size: (u32, u32),
    ) -> Result<Option<Layer>, String> {
        let prepared = scene.prepare_frame(frame, camera, scene_size, frame_size.0, frame_size.1);
        // The lit look's backdrop shadows can fall anywhere in the frame, even when no cast is on screen.
        let crop = if scene.is_lit() {
            Crop {
                x: 0,
                y: 0,
                width: frame_size.0,
                height: frame_size.1,
            }
        } else {
            let Some(crop) = Crop::for_frame(&prepared) else {
                return Ok(None);
            };
            crop
        };
        let scope = self.device.push_error_scope(ErrorFilter::Validation);
        let memory = self.device.push_error_scope(ErrorFilter::OutOfMemory);
        let internal = self.device.push_error_scope(ErrorFilter::Internal);
        let result = self.draw(scene, &prepared, crop, frame_size.1);
        for scope in [internal, memory, scope] {
            if let Some(err) = pollster::block_on(scope.pop()) {
                return Err(format!("stage raster on {}: {err}", self.info.name));
            }
        }
        result.map(Some)
    }

    /// Uploads the frame inputs, draws the layer, and returns its resolved rows in frame order.
    fn draw(
        &self,
        scene: &Stage3dScene,
        prepared: &Prepared,
        crop: Crop,
        frame_height: u32,
    ) -> Result<Layer, String> {
        let device = &self.device;
        let samples = scene.samples.len() as u32;
        let pipelines = if samples == 4 {
            &self.multisample
        } else {
            &self.single_sample
        };
        let size = Extent3d {
            width: crop.width,
            height: crop.height,
            depth_or_array_layers: 1,
        };
        let resolved = target(device, size, COLOR, 1, TextureUsages::COPY_SRC);
        let resolved_view = resolved.create_view(&Default::default());
        let color_msaa = (samples == 4).then(|| {
            target(device, size, COLOR, samples, TextureUsages::empty())
                .create_view(&Default::default())
        });
        let depth_view = target(device, size, DEPTH, samples, TextureUsages::empty())
            .create_view(&Default::default());
        let row_bytes = crop.width * 4;
        let stride = row_bytes.next_multiple_of(COPY_BYTES_PER_ROW_ALIGNMENT);
        let readback = device.create_buffer(&BufferDescriptor {
            label: Some("stage RGBA readback"),
            size: u64::from(stride) * u64::from(crop.height),
            usage: BufferUsages::COPY_DST | BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let lit = match &scene.lit {
            Some(look) => {
                let pipelines = self.lit_pipelines()?;
                Some((
                    pipelines,
                    lit::LitFrame::new(device, pipelines, scene, look, prepared, crop)?,
                ))
            }
            None => None,
        };
        let mut encoder = device.create_command_encoder(&Default::default());
        if let Some((pipelines, frame)) = &lit {
            frame.encode_shadow(&mut encoder, pipelines);
        }
        {
            let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
                color_attachments: &[Some(RenderPassColorAttachment {
                    view: color_msaa.as_ref().unwrap_or(&resolved_view),
                    depth_slice: None,
                    resolve_target: color_msaa.as_ref().map(|_| &resolved_view),
                    ops: Operations {
                        load: LoadOp::Clear(Color::TRANSPARENT),
                        store: if color_msaa.is_some() {
                            StoreOp::Discard
                        } else {
                            StoreOp::Store
                        },
                    },
                })],
                depth_stencil_attachment: Some(RenderPassDepthStencilAttachment {
                    view: &depth_view,
                    depth_ops: Some(Operations {
                        load: LoadOp::Clear(1.0),
                        store: StoreOp::Discard,
                    }),
                    stencil_ops: None,
                }),
                ..Default::default()
            });
            if let Some((pipelines, frame)) = &lit {
                frame.draw(&mut pass, pipelines, samples);
            } else if !prepared.tris.is_empty() {
                draw_triangles(
                    device,
                    &mut pass,
                    &pipelines.triangles,
                    scene,
                    prepared,
                    crop,
                )?;
            }
            if !prepared.sprites.is_empty() {
                draw_dots(
                    device,
                    &mut pass,
                    &pipelines.sprites,
                    &prepared.sprites,
                    crop,
                    frame_height,
                )?;
            }
        }
        encoder.copy_texture_to_buffer(
            resolved.as_image_copy(),
            TexelCopyBufferInfo {
                buffer: &readback,
                layout: TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(stride),
                    rows_per_image: None,
                },
            },
            size,
        );
        let submission = self.queue.submit([encoder.finish()]);
        let slice = readback.slice(..);
        let timeout = Duration::from_secs(30);
        let (send, receive) = mpsc::channel();
        slice.map_async(MapMode::Read, move |result| {
            let _ = send.send(result);
        });
        device
            .poll(PollType::Wait {
                submission_index: submission,
                timeout: Some(timeout),
            })
            .map_err(|err| format!("waiting for stage readback: {err}"))?;
        receive
            .recv_timeout(timeout)
            .map_err(|err| format!("stage readback callback: {err}"))?
            .map_err(|err| format!("mapping stage pixels: {err}"))?;
        let mut rgba = Vec::with_capacity(row_bytes as usize * crop.height as usize);
        {
            let mapped = slice
                .get_mapped_range()
                .map_err(|err| format!("reading stage pixels: {err}"))?;
            for row in mapped.chunks_exact(stride as usize).rev() {
                rgba.extend_from_slice(&row[..row_bytes as usize]);
            }
        }
        readback.unmap();
        Ok(Layer {
            x: crop.x,
            y: crop.y,
            width: crop.width,
            height: crop.height,
            rgba,
        })
    }
}

/// Records the stage's opaque draws in the shared render pass.
fn draw_triangles(
    device: &Device,
    pass: &mut RenderPass<'_>,
    pipeline: &RenderPipeline,
    scene: &Stage3dScene,
    prepared: &Prepared,
    crop: Crop,
) -> Result<(), String> {
    let (materials, mut data, vertices) = pack_triangles(scene, prepared, crop);
    // A storage buffer may not be empty, and a frame of flat materials reads none of it.
    if data.is_empty() {
        data.push(0);
    }
    let vertex_count = u32::try_from(vertices.len()).map_err(|_| "too many stage vertices")?;
    let buffers = [
        device.create_buffer_init(&util_buffer(
            bytemuck::cast_slice(&materials),
            BufferUsages::STORAGE,
        )),
        device.create_buffer_init(&util_buffer(
            bytemuck::cast_slice(&data),
            BufferUsages::STORAGE,
        )),
        device.create_buffer_init(&util_buffer(
            bytemuck::cast_slice(&[[
                scene.light_dir[0],
                scene.light_dir[1],
                scene.light_dir[2],
                0.0,
            ]]),
            BufferUsages::UNIFORM,
        )),
    ];
    let bindings = device.create_bind_group(&BindGroupDescriptor {
        label: Some("stage triangle inputs"),
        layout: &pipeline.get_bind_group_layout(0),
        entries: &[
            BindGroupEntry {
                binding: 0,
                resource: buffers[0].as_entire_binding(),
            },
            BindGroupEntry {
                binding: 1,
                resource: buffers[1].as_entire_binding(),
            },
            BindGroupEntry {
                binding: 2,
                resource: buffers[2].as_entire_binding(),
            },
        ],
    });
    let vertex_buffer = device.create_buffer_init(&util_buffer(
        bytemuck::cast_slice(&vertices),
        BufferUsages::VERTEX,
    ));
    pass.set_pipeline(pipeline);
    pass.set_bind_group(0, &bindings, &[]);
    pass.set_vertex_buffer(0, vertex_buffer.slice(..));
    pass.draw(0..vertex_count, 0..1);
    Ok(())
}

/// Draws the prepared point sprites far first, blending over the opaque stage without writing depth.
fn draw_dots(
    device: &Device,
    pass: &mut RenderPass<'_>,
    pipeline: &RenderPipeline,
    sprites: &[Sprite],
    crop: Crop,
    frame_height: u32,
) -> Result<(), String> {
    let count = u32::try_from(sprites.len()).map_err(|_| "too many stage point sprites")?;
    let instances: Vec<_> = sprites
        .iter()
        .map(|sprite| crop.dot(sprite, frame_height))
        .collect();
    let buffer = device.create_buffer_init(&util_buffer(
        bytemuck::cast_slice(&instances),
        BufferUsages::VERTEX,
    ));
    pass.set_pipeline(pipeline);
    pass.set_vertex_buffer(0, buffer.slice(..));
    pass.draw(0..4, 0..count);
    Ok(())
}

/// Builds the opaque and transparent pipelines at the given stage sample count.
fn create_pipelines(device: &Device, shader: &ShaderModule, samples: u32) -> StagePipelines {
    StagePipelines {
        triangles: create_pipeline(device, shader, samples, false),
        sprites: create_pipeline(device, shader, samples, true),
    }
}

/// What differs between the stage pipelines: their names, vertex layout and whether they blend (and then read depth only).
struct PipelineSpec<'a> {
    label: &'static str,
    vertex: &'static str,
    fragment: &'static str,
    attributes: &'a [VertexAttribute],
    stride: usize,
    step: VertexStepMode,
    topology: PrimitiveTopology,
    /// Blends premultiplied and does not write depth.
    transparent: bool,
}

/// Creates a stage pipeline with a shared less-or-equal depth test: `layout` None lets the shader derive it.
fn build_pipeline(
    device: &Device,
    shader: &ShaderModule,
    layout: Option<&PipelineLayout>,
    samples: u32,
    spec: &PipelineSpec,
) -> RenderPipeline {
    device.create_render_pipeline(&RenderPipelineDescriptor {
        label: Some(spec.label),
        layout,
        vertex: VertexState {
            module: shader,
            entry_point: Some(spec.vertex),
            buffers: &[Some(VertexBufferLayout {
                array_stride: spec.stride as u64,
                step_mode: spec.step,
                attributes: spec.attributes,
            })],
            compilation_options: Default::default(),
        },
        fragment: Some(FragmentState {
            module: shader,
            entry_point: Some(spec.fragment),
            targets: &[Some(ColorTargetState {
                format: COLOR,
                blend: spec
                    .transparent
                    .then_some(BlendState::PREMULTIPLIED_ALPHA_BLENDING),
                write_mask: ColorWrites::ALL,
            })],
            compilation_options: Default::default(),
        }),
        depth_stencil: Some(DepthStencilState {
            format: DEPTH,
            depth_write_enabled: Some(!spec.transparent),
            depth_compare: Some(CompareFunction::LessEqual),
            stencil: Default::default(),
            bias: Default::default(),
        }),
        primitive: PrimitiveState {
            topology: spec.topology,
            ..Default::default()
        },
        multisample: MultisampleState {
            count: samples,
            ..Default::default()
        },
        multiview_mask: None,
        cache: None,
    })
}

/// Creates the cel triangle pipeline or the dots sprite pipeline (blends, reads depth only).
fn create_pipeline(
    device: &Device,
    shader: &ShaderModule,
    samples: u32,
    sprites: bool,
) -> RenderPipeline {
    let triangle_attributes = vertex_attr_array![0 => Float32x3, 1 => Float32x3, 2 => Uint32];
    let sprite_attributes = vertex_attr_array![0 => Float32x4, 1 => Float32x4, 2 => Sint32x2];
    let spec = if sprites {
        PipelineSpec {
            label: "stage point sprites",
            vertex: "dot_vertex",
            fragment: "dot_fragment",
            attributes: sprite_attributes.as_slice(),
            stride: size_of::<DotInstance>(),
            step: VertexStepMode::Instance,
            topology: PrimitiveTopology::TriangleStrip,
            transparent: true,
        }
    } else {
        PipelineSpec {
            label: "stage triangles",
            vertex: "vertex",
            fragment: "fragment",
            attributes: triangle_attributes.as_slice(),
            stride: size_of::<Vertex>(),
            step: VertexStepMode::Vertex,
            topology: PrimitiveTopology::TriangleList,
            transparent: false,
        }
    };
    build_pipeline(device, shader, None, samples, &spec)
}

/// One 8-bit sRGB channel as the linear light three's sRGB8 decode gives (in f32, as the table the CPU renderer reads is).
fn srgb8_to_linear(byte: u32) -> f32 {
    let c = byte as f32 / 255.0;
    if c <= 0.040_45 {
        c * 0.077_399_38
    } else {
        (c * 0.947_867_3 + 0.052_132_7).powf(2.4)
    }
}

/// A packed flat colour (red in the lowest byte) in linear light, which the lit shader reads from the material's tint.
fn flat_linear(rgba: u32) -> [f32; 3] {
    [0, 8, 16].map(|shift| srgb8_to_linear((rgba >> shift) & 255))
}

/// Packs triangles in draw order and deduplicates materials within this frame.
fn pack_triangles(
    scene: &Stage3dScene,
    prepared: &Prepared,
    crop: Crop,
) -> (Vec<Material>, Vec<u32>, Vec<Vertex>) {
    let mut data: Vec<u32> = Vec::new();
    let mut material_ids = vec![[None; 3]; scene.drawables.len()];
    let mut materials = Vec::new();
    let mut vertices = Vec::with_capacity(prepared.tris.len() * 3);
    for tri in &prepared.tris {
        let index = tri.drawable as usize;
        let drawable = &scene.drawables[index];
        let material_slot = match tri.look {
            Look::Cel => 0,
            Look::Dots => 1,
            Look::Edge => 2,
        };
        let material = *material_ids[index][material_slot].get_or_insert_with(|| {
            let id = materials.len() as u32;
            let mut material = Material::zeroed();
            let shading = match tri.look {
                Look::Cel => &drawable.shading,
                Look::Dots => {
                    &drawable
                        .dots
                        .as_ref()
                        .expect("prepared dots material")
                        .shading
                }
                Look::Edge => {
                    material.data = drawable
                        .dots
                        .as_ref()
                        .and_then(|dots| dots.edges.as_ref())
                        .expect("prepared edge lines")
                        .rgba;
                    materials.push(material);
                    return id;
                }
            };
            match shading {
                Shading::Flat { rgba } => material.data = *rgba,
                Shading::Toon { bands } => {
                    material.kind = TOON;
                    material.data = data.len() as u32;
                    material.count = bands.len() as u32;
                    data.extend_from_slice(bands);
                }
            }
            materials.push(material);
            id
        });
        for i in 0..3 {
            let vertex = tri.v[i] as usize;
            let mut attribute = [0.0; 3];
            if materials[material as usize].kind == TOON {
                attribute.copy_from_slice(&prepared.normals[index][vertex * 3..][..3]);
                if drawable.side == Side::Back || (drawable.side == Side::Double && !tri.front) {
                    attribute = attribute.map(|v| -v);
                }
            }
            vertices.push(Vertex {
                position: crop.position(tri.xy[i], tri.z[i] + tri.bias),
                attribute,
                material,
            });
        }
    }
    (materials, data, vertices)
}

/// Creates a stage attachment or its single-sample resolve target.
fn target(
    device: &Device,
    size: Extent3d,
    format: TextureFormat,
    sample_count: u32,
    extra_usage: TextureUsages,
) -> Texture {
    device.create_texture(&TextureDescriptor {
        label: Some("stage attachment"),
        size,
        mip_level_count: 1,
        sample_count,
        dimension: TextureDimension::D2,
        format,
        usage: TextureUsages::RENDER_ATTACHMENT | extra_usage,
        view_formats: &[],
        texture_binding_view_dimension: None,
    })
}

/// Describes an immutable buffer initialized from this frame's inputs.
fn util_buffer(contents: &[u8], usage: BufferUsages) -> wgpu::util::BufferInitDescriptor<'_> {
    wgpu::util::BufferInitDescriptor {
        label: Some("stage frame data"),
        contents,
        usage,
    }
}
