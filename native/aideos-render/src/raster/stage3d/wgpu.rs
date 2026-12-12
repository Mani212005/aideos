//! File Description: The optional Vulkan stage backend. It rasterizes the prepared cel geometry into a cropped multisampled layer for the Skia compositor.
//! Inputs and outputs: a wgpu adapter choice, prepared stage geometry and materials -> a premultiplied RGBA8 stage layer.
//! Used by: the native frame renderer through Renderer::with_stage_gpu.

use std::borrow::Cow;
use std::sync::mpsc;
use std::time::Duration;

use aideos_render_ir::types::Side;
use bytemuck::{Pod, Zeroable};
use wgpu::{util::DeviceExt, *};

use super::setup::{Look, Prepared};
use super::tiles::srgb_to_linear_table;
use super::{Layer, Shading, Stage3dScene, SUBPIXEL};
use crate::eval::CameraPose;

const COLOR: TextureFormat = TextureFormat::Rgba8Unorm;
const DEPTH: TextureFormat = TextureFormat::Depth32Float;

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
    single_sample: RenderPipeline,
    multisample: RenderPipeline,
}

/// A vertex in clip space with either a world normal or a UV in its interpolant.
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Vertex {
    position: [f32; 3],
    attribute: [f32; 3],
    material: u32,
}

/// A shader material record. The first word selects flat, toon or face shading.
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Material {
    kind: u32,
    data: u32,
    count: u32,
    flip_y: u32,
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
            label: Some("cel stage"),
            source: ShaderSource::Wgsl(Cow::Borrowed(include_str!("stage.wgsl"))),
        });
        let single_sample = create_pipeline(&device, &shader, 1);
        let multisample = create_pipeline(&device, &shader, 4);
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
        })
    }

    /// Identifies the adapter and driver used for this stage.
    pub fn adapter_info(&self) -> &AdapterInfo {
        &self.info
    }

    /// Projects and rasterizes a cel stage using the same prepared geometry as the CPU path.
    pub(in crate::raster) fn render_layer(
        &self,
        scene: &Stage3dScene,
        frame: u32,
        camera: &CameraPose,
        scene_size: (f64, f64),
        frame_size: (u32, u32),
    ) -> Result<Option<Layer>, String> {
        if scene.mirror_depth {
            return Err("the wgpu stage currently supports cel-v1".into());
        }
        let prepared =
            scene.prepare_frame(frame, camera, scene_size, frame_size.0, frame_size.1)?;
        if prepared.tris.is_empty() {
            return Ok(None);
        }
        let (mut x, mut y, mut right, mut bottom) = (i32::MAX, i32::MAX, 0, 0);
        for tri in &prepared.tris {
            x = x.min(tri.x0);
            y = y.min(tri.y0);
            right = right.max(tri.x1);
            bottom = bottom.max(tri.y1);
        }
        let crop = Crop {
            x,
            y,
            width: (right - x + 1) as u32,
            height: (bottom - y + 1) as u32,
        };
        let scope = self.device.push_error_scope(ErrorFilter::Validation);
        let memory = self.device.push_error_scope(ErrorFilter::OutOfMemory);
        let internal = self.device.push_error_scope(ErrorFilter::Internal);
        let result = self.draw(scene, &prepared, crop);
        for scope in [internal, memory, scope] {
            if let Some(err) = pollster::block_on(scope.pop()) {
                return Err(format!("stage raster on {}: {err}", self.info.name));
            }
        }
        result.map(Some)
    }

    /// Uploads the frame inputs, draws the layer, and returns its resolved rows in frame order.
    fn draw(&self, scene: &Stage3dScene, prepared: &Prepared, crop: Crop) -> Result<Layer, String> {
        let device = &self.device;
        let (materials, data, vertices) = pack_cel_frame(scene, prepared, crop);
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
        let vertex_buffer = device.create_buffer_init(&util_buffer(
            bytemuck::cast_slice(&vertices),
            BufferUsages::VERTEX,
        ));
        let samples = scene.samples.len() as u32;
        let pipeline = if samples == 4 {
            &self.multisample
        } else {
            &self.single_sample
        };
        let bindings = device.create_bind_group(&BindGroupDescriptor {
            label: Some("cel stage inputs"),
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
        let mut encoder = device.create_command_encoder(&Default::default());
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
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, &bindings, &[]);
            pass.set_vertex_buffer(0, vertex_buffer.slice(..));
            pass.draw(0..vertex_count, 0..1);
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
                submission_index: Some(submission),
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

/// Creates a cel pipeline with the stage's less-or-equal depth test.
fn create_pipeline(device: &Device, shader: &ShaderModule, samples: u32) -> RenderPipeline {
    let attributes = vertex_attr_array![0 => Float32x3, 1 => Float32x3, 2 => Uint32];
    device.create_render_pipeline(&RenderPipelineDescriptor {
        label: Some("cel stage"),
        layout: None,
        vertex: VertexState {
            module: shader,
            entry_point: Some("vertex"),
            buffers: &[Some(VertexBufferLayout {
                array_stride: size_of::<Vertex>() as u64,
                step_mode: VertexStepMode::Vertex,
                attributes: &attributes,
            })],
            compilation_options: Default::default(),
        },
        fragment: Some(FragmentState {
            module: shader,
            entry_point: Some("fragment"),
            targets: &[Some(ColorTargetState {
                format: COLOR,
                blend: None,
                write_mask: ColorWrites::ALL,
            })],
            compilation_options: Default::default(),
        }),
        depth_stencil: Some(DepthStencilState {
            format: DEPTH,
            depth_write_enabled: Some(true),
            depth_compare: Some(CompareFunction::LessEqual),
            stencil: Default::default(),
            bias: Default::default(),
        }),
        primitive: Default::default(),
        multisample: MultisampleState {
            count: samples,
            ..Default::default()
        },
        multiview_mask: None,
        cache: None,
    })
}

/// Packs triangles in draw order and deduplicates materials and face textures within this frame.
fn pack_cel_frame(
    scene: &Stage3dScene,
    prepared: &Prepared,
    crop: Crop,
) -> (Vec<Material>, Vec<u32>, Vec<Vertex>) {
    let mut data: Vec<u32> = srgb_to_linear_table().iter().map(|v| v.to_bits()).collect();
    let mut texture_offsets = vec![None; prepared.textures.len()];
    let mut material_ids = vec![None; scene.drawables.len()];
    let mut materials = Vec::new();
    let mut vertices = Vec::with_capacity(prepared.tris.len() * 3);
    for tri in &prepared.tris {
        let index = tri.drawable as usize;
        let drawable = &scene.drawables[index];
        debug_assert_eq!(tri.look, Look::Cel);
        let material = *material_ids[index].get_or_insert_with(|| {
            let id = materials.len() as u32;
            let mut material = Material::zeroed();
            match &drawable.shading {
                Shading::Flat { rgba } => material.data = *rgba,
                Shading::Toon { bands } => {
                    material.kind = 1;
                    material.data = data.len() as u32;
                    material.count = bands.len() as u32;
                    data.extend_from_slice(bands);
                }
                Shading::Face { texture, color } => {
                    if let Some(face) = &prepared.textures[*texture] {
                        material.kind = 2;
                        material.data = *texture_offsets[*texture].get_or_insert_with(|| {
                            let offset = data.len() as u32;
                            data.extend(
                                face.rgb
                                    .chunks_exact(3)
                                    .map(|rgb| u32::from_le_bytes([rgb[0], rgb[1], rgb[2], 255])),
                            );
                            offset
                        });
                        material.count = face.size as u32;
                        material.flip_y = u32::from(scene.texture_flip_y(*texture));
                        material.tint[..3].copy_from_slice(color);
                    } else {
                        material.data = 0xff00_0000;
                    }
                }
                Shading::FaceLuma { .. } => unreachable!("cel drawables do not use dots paper"),
            }
            materials.push(material);
            id
        });
        for i in 0..3 {
            let vertex = tri.v[i] as usize;
            let mut attribute = [0.0; 3];
            match materials[material as usize].kind {
                1 => {
                    attribute.copy_from_slice(&prepared.normals[index][vertex * 3..][..3]);
                    if drawable.side == Side::Back || (drawable.side == Side::Double && !tri.front)
                    {
                        attribute = attribute.map(|v| -v);
                    }
                }
                2 => {
                    if let Some(uvs) = &scene.parts[drawable.part].uvs {
                        attribute[..2].copy_from_slice(&uvs[vertex * 2..][..2]);
                    }
                }
                _ => {}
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
