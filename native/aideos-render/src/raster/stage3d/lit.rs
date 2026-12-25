//! File Description: The Vulkan passes of the Three stage's opt-in lit look (Render IR `/13`). Per frame it fits the light's frustum around every cel drawable that casts (each part's whole mesh, ink hulls excluded, culled by neither the camera nor the frame), rasterizes their depth from the light into a shadow map, then draws the stage's triangles with the lit shader (the cel look's toon ramp with the directional light softened by percentage-closer shadows, then ACES filmic tone mapping) and a backdrop quad at the look's catcher depth that lays translucent black wherever the cast blocks the light. It is a child of the wgpu backend and reuses its packing, targets and readback, so a stage without the look never reaches this code.
//! Inputs and outputs: the device, a loaded lit `Stage3dScene`, the frame's `Prepared` geometry (with its lit inputs) and the full-frame crop -> a recorded shadow pass and lit draws in the backend's render pass.
//! Used by: crate::raster::stage3d::wgpu (StageGpu::render_layer, for a stage whose `lit` is set).

use std::borrow::Cow;

use bytemuck::{Pod, Zeroable};
use wgpu::{util::DeviceExt, *};

use super::super::dots::{window_depth, DotsCamera};
use super::super::light::PCF_HALF_TAPS;
use super::super::setup::Prepared;
use super::super::{Stage3dScene, SUBPIXEL};
use super::{pack_triangles, util_buffer, Crop, Material, COLOR, DEPTH, TOON};

/// The shadow map's depth format.
const SHADOW: TextureFormat = TextureFormat::Depth32Float;

/// The lit look's pipelines, created once per device on the first lit frame.
pub(super) struct LitPipelines {
    layout: BindGroupLayout,
    shadow_layout: BindGroupLayout,
    shadow: RenderPipeline,
    single_sample: LitPass,
    multisample: LitPass,
}

/// The lit triangle and backdrop pipelines at one sample count.
struct LitPass {
    triangles: RenderPipeline,
    catcher: RenderPipeline,
}

/// A stage vertex with its world position, for the shadow lookup.
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct LitVertex {
    position: [f32; 3],
    attribute: [f32; 3],
    material: u32,
    world: [f32; 3],
}

/// A backdrop corner: its clip position and the world point it shows.
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct CatcherVertex {
    position: [f32; 3],
    world: [f32; 3],
}

/// The `Lit` uniform of lit.wgsl.
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct LitUniform {
    light_x: [f32; 4],
    light_y: [f32; 4],
    light_z: [f32; 4],
    direct: [f32; 4],
    ambient: [f32; 4],
    shadow: [f32; 4],
    bias: [f32; 4],
    ramp: [u32; 4],
}

impl LitPipelines {
    /// Compiles the lit shaders (appended to the stage shaders) and creates the shadow, lit and backdrop pipelines.
    pub(super) fn new(device: &Device) -> Result<Self, String> {
        let scope = device.push_error_scope(ErrorFilter::Validation);
        let shader = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("Three stage lit look"),
            source: ShaderSource::Wgsl(Cow::Borrowed(concat!(
                include_str!("stage.wgsl"),
                "\n",
                include_str!("lit.wgsl")
            ))),
        });
        let fragment = ShaderStages::FRAGMENT;
        let buffer =
            |binding: u32, ty: BufferBindingType, visibility: ShaderStages| BindGroupLayoutEntry {
                binding,
                visibility,
                ty: BindingType::Buffer {
                    ty,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            };
        let storage = BufferBindingType::Storage { read_only: true };
        let both = ShaderStages::VERTEX | ShaderStages::FRAGMENT;
        let layout = device.create_bind_group_layout(&BindGroupLayoutDescriptor {
            label: Some("stage lit inputs"),
            entries: &[
                buffer(0, storage, fragment),
                buffer(1, storage, fragment),
                buffer(2, BufferBindingType::Uniform, fragment),
                buffer(3, BufferBindingType::Uniform, both),
                BindGroupLayoutEntry {
                    binding: 4,
                    visibility: fragment,
                    ty: BindingType::Texture {
                        sample_type: TextureSampleType::Depth,
                        view_dimension: TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                BindGroupLayoutEntry {
                    binding: 5,
                    visibility: fragment,
                    ty: BindingType::Sampler(SamplerBindingType::Comparison),
                    count: None,
                },
            ],
        });
        let shadow_layout = device.create_bind_group_layout(&BindGroupLayoutDescriptor {
            label: Some("stage shadow inputs"),
            entries: &[buffer(3, BufferBindingType::Uniform, ShaderStages::VERTEX)],
        });
        let pipeline_layout = |bind: &BindGroupLayout| {
            device.create_pipeline_layout(&PipelineLayoutDescriptor {
                label: Some("stage lit layout"),
                bind_group_layouts: &[Some(bind)],
                immediate_size: 0,
            })
        };
        let lit_layout = pipeline_layout(&layout);
        let shadow = create_shadow_pipeline(device, &shader, &pipeline_layout(&shadow_layout));
        let pass = |samples: u32| LitPass {
            triangles: create_lit_pipeline(device, &shader, &lit_layout, samples, false),
            catcher: create_lit_pipeline(device, &shader, &lit_layout, samples, true),
        };
        let pipelines = Self {
            single_sample: pass(1),
            multisample: pass(4),
            layout,
            shadow_layout,
            shadow,
        };
        if let Some(err) = pollster::block_on(scope.pop()) {
            return Err(format!("cannot create the lit stage pipelines: {err}"));
        }
        Ok(pipelines)
    }
}

/// One frame's lit draw: its shadow map, buffers and bindings.
pub(super) struct LitFrame {
    shadow_view: TextureView,
    /// The casters' world triangle vertices and their count, when anything casts.
    casters: Option<(Buffer, u32)>,
    shadow_bind: BindGroup,
    bind: BindGroup,
    /// The lit triangle vertices and their count, when any triangle is on screen.
    triangles: Option<(Buffer, u32)>,
    catcher: Buffer,
}

impl LitFrame {
    /// Fits the light, packs the lit triangles and the backdrop, and binds the frame's inputs.
    pub(super) fn new(
        device: &Device,
        pipelines: &LitPipelines,
        scene: &Stage3dScene,
        prepared: &Prepared,
        crop: Crop,
    ) -> Result<Self, String> {
        let lit = scene
            .lit
            .as_ref()
            .ok_or("the lit pass drew a stage without the lit look")?;
        let inputs = prepared
            .lit
            .as_ref()
            .ok_or("the lit stage's frame was prepared without its lit inputs")?;
        if crop.x != 0 || crop.y != 0 {
            return Err("the lit stage draws over the whole frame".into());
        }
        // Every cel drawable casts with its whole mesh, except the ink hulls (an outline would cast a fattened copy).
        let mut casters: Vec<[f32; 3]> = Vec::new();
        for (index, drawable) in scene.drawables.iter().enumerate() {
            let world = &inputs.world[index];
            if drawable.ink_width.is_some() || world.is_empty() {
                continue;
            }
            for &vertex in &scene.parts[drawable.part].indices {
                let at = vertex as usize * 3;
                casters.push([world[at], world[at + 1], world[at + 2]]);
            }
        }
        let frame = lit.light.fit(casters.iter().copied());
        let (map_size, rows, shadow, bias) = match &frame {
            Some(f) => (
                f.size,
                f.rows,
                [
                    1.0 / f.size.0 as f32,
                    1.0 / f.size.1 as f32,
                    f.tap_step,
                    f.normal_offset,
                ],
                f.depth_bias,
            ),
            // Nothing casts: every lookup lands outside the map and reads lit.
            None => (
                (1, 1),
                [[0.0, 0.0, 0.0, 4.0], [0.0; 4], [0.0; 4]],
                [1.0, 1.0, 0.0, 0.0],
                0.0,
            ),
        };
        let (mut materials, mut data, vertices) = pack_triangles(scene, prepared, crop);
        if materials.is_empty() {
            materials.push(Material::zeroed());
        }
        // The lit shader reads the ramp itself and each toon material's linear diffuse, in place of the cel look's precomputed bands.
        let ramp_offset = u32::try_from(data.len()).map_err(|_| "too much stage shader data")?;
        data.extend(lit.ramp.iter().map(|r| r.to_bits()));
        let mut lit_vertices = Vec::with_capacity(vertices.len());
        for (tri, corners) in prepared.tris.iter().zip(vertices.chunks_exact(3)) {
            let drawable = tri.drawable as usize;
            let world = &inputs.world[drawable];
            for (i, v) in corners.iter().enumerate() {
                let material = &mut materials[v.material as usize];
                if material.kind == TOON {
                    material.tint[..3].copy_from_slice(&lit.diffuse[drawable]);
                }
                let at = tri.v[i] as usize * 3;
                let position = world
                    .get(at..at + 3)
                    .ok_or("a lit triangle's vertex has no world position")?;
                lit_vertices.push(LitVertex {
                    position: v.position,
                    attribute: v.attribute,
                    material: v.material,
                    world: [position[0], position[1], position[2]],
                });
            }
        }
        let triangle_count =
            u32::try_from(lit_vertices.len()).map_err(|_| "too many stage vertices")?;
        // The backdrop: the whole layer at the catcher's depth, each corner showing the world point the camera sees there.
        let depth = window_depth(
            &DotsCamera {
                camera_z: scene.camera_z,
                near: scene.near,
                far: scene.far,
            },
            lit.catcher_z,
        );
        let (w, h) = (
            i64::from(crop.width) * SUBPIXEL,
            i64::from(crop.height) * SUBPIXEL,
        );
        let corner = |(x, y): (i64, i64), world: [f64; 2]| CatcherVertex {
            position: crop.position((x, y), depth),
            world: [world[0] as f32, world[1] as f32, lit.catcher_z as f32],
        };
        let c = &inputs.corners;
        let (tl, tr, bl, br) = (
            corner((0, 0), c[0]),
            corner((w, 0), c[1]),
            corner((0, h), c[2]),
            corner((w, h), c[3]),
        );
        let catcher_vertices = [tl, tr, bl, tr, br, bl];
        let uniform = LitUniform {
            light_x: rows[0],
            light_y: rows[1],
            light_z: rows[2],
            direct: [
                lit.direct[0],
                lit.direct[1],
                lit.direct[2],
                lit.light.strength as f32,
            ],
            ambient: [lit.ambient[0], lit.ambient[1], lit.ambient[2], lit.exposure],
            shadow,
            bias: [bias, 0.0, 0.0, 0.0],
            ramp: [
                ramp_offset,
                lit.ramp.len() as u32,
                if lit.light.softness > 0.0 {
                    PCF_HALF_TAPS
                } else {
                    0
                },
                0,
            ],
        };
        let buffer = |contents: &[u8], usage: BufferUsages| {
            device.create_buffer_init(&util_buffer(contents, usage))
        };
        let uniform_buffer = buffer(bytemuck::bytes_of(&uniform), BufferUsages::UNIFORM);
        let light_dir = scene.light_dir;
        let light_buffer = buffer(
            bytemuck::cast_slice(&[[light_dir[0], light_dir[1], light_dir[2], 0.0]]),
            BufferUsages::UNIFORM,
        );
        let materials_buffer = buffer(bytemuck::cast_slice(&materials), BufferUsages::STORAGE);
        let data_buffer = buffer(bytemuck::cast_slice(&data), BufferUsages::STORAGE);
        let shadow_view = device
            .create_texture(&TextureDescriptor {
                label: Some("stage shadow map"),
                size: Extent3d {
                    width: map_size.0,
                    height: map_size.1,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: TextureDimension::D2,
                format: SHADOW,
                usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::TEXTURE_BINDING,
                view_formats: &[],
            })
            .create_view(&Default::default());
        let sampler = device.create_sampler(&SamplerDescriptor {
            label: Some("stage shadow comparison"),
            address_mode_u: AddressMode::ClampToEdge,
            address_mode_v: AddressMode::ClampToEdge,
            mag_filter: FilterMode::Linear,
            min_filter: FilterMode::Linear,
            compare: Some(CompareFunction::LessEqual),
            ..Default::default()
        });
        let bind = device.create_bind_group(&BindGroupDescriptor {
            label: Some("stage lit inputs"),
            layout: &pipelines.layout,
            entries: &[
                BindGroupEntry {
                    binding: 0,
                    resource: materials_buffer.as_entire_binding(),
                },
                BindGroupEntry {
                    binding: 1,
                    resource: data_buffer.as_entire_binding(),
                },
                BindGroupEntry {
                    binding: 2,
                    resource: light_buffer.as_entire_binding(),
                },
                BindGroupEntry {
                    binding: 3,
                    resource: uniform_buffer.as_entire_binding(),
                },
                BindGroupEntry {
                    binding: 4,
                    resource: BindingResource::TextureView(&shadow_view),
                },
                BindGroupEntry {
                    binding: 5,
                    resource: BindingResource::Sampler(&sampler),
                },
            ],
        });
        let shadow_bind = device.create_bind_group(&BindGroupDescriptor {
            label: Some("stage shadow inputs"),
            layout: &pipelines.shadow_layout,
            entries: &[BindGroupEntry {
                binding: 3,
                resource: uniform_buffer.as_entire_binding(),
            }],
        });
        let casters = match (frame, casters.is_empty()) {
            (Some(_), false) => Some((
                buffer(bytemuck::cast_slice(&casters), BufferUsages::VERTEX),
                u32::try_from(casters.len()).map_err(|_| "too many shadow casters")?,
            )),
            _ => None,
        };
        Ok(Self {
            shadow_view,
            casters,
            shadow_bind,
            bind,
            triangles: (triangle_count > 0).then(|| {
                (
                    buffer(bytemuck::cast_slice(&lit_vertices), BufferUsages::VERTEX),
                    triangle_count,
                )
            }),
            catcher: buffer(
                bytemuck::cast_slice(&catcher_vertices),
                BufferUsages::VERTEX,
            ),
        })
    }

    /// Records the shadow pass: the casters' depth from the light, cleared to the far plane.
    pub(super) fn encode_shadow(&self, encoder: &mut CommandEncoder, pipelines: &LitPipelines) {
        let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
            label: Some("stage shadow pass"),
            color_attachments: &[],
            depth_stencil_attachment: Some(RenderPassDepthStencilAttachment {
                view: &self.shadow_view,
                depth_ops: Some(Operations {
                    load: LoadOp::Clear(1.0),
                    store: StoreOp::Store,
                }),
                stencil_ops: None,
            }),
            ..Default::default()
        });
        if let Some((buffer, count)) = &self.casters {
            pass.set_pipeline(&pipelines.shadow);
            pass.set_bind_group(0, &self.shadow_bind, &[]);
            pass.set_vertex_buffer(0, buffer.slice(..));
            pass.draw(0..*count, 0..1);
        }
    }

    /// Records the lit triangles, then the backdrop's shadow behind them, in the stage's render pass.
    pub(super) fn draw(&self, pass: &mut RenderPass<'_>, pipelines: &LitPipelines, samples: u32) {
        let pipelines_at = if samples == 4 {
            &pipelines.multisample
        } else {
            &pipelines.single_sample
        };
        pass.set_bind_group(0, &self.bind, &[]);
        if let Some((buffer, count)) = &self.triangles {
            pass.set_pipeline(&pipelines_at.triangles);
            pass.set_vertex_buffer(0, buffer.slice(..));
            pass.draw(0..*count, 0..1);
        }
        pass.set_pipeline(&pipelines_at.catcher);
        pass.set_vertex_buffer(0, self.catcher.slice(..));
        pass.draw(0..6, 0..1);
    }
}

/// Creates the depth-only pipeline that draws the casters from the light, both faces, with a slope bias against acne.
fn create_shadow_pipeline(
    device: &Device,
    shader: &ShaderModule,
    layout: &PipelineLayout,
) -> RenderPipeline {
    device.create_render_pipeline(&RenderPipelineDescriptor {
        label: Some("stage shadow casters"),
        layout: Some(layout),
        vertex: VertexState {
            module: shader,
            entry_point: Some("shadow_vertex"),
            buffers: &[Some(VertexBufferLayout {
                array_stride: size_of::<[f32; 3]>() as u64,
                step_mode: VertexStepMode::Vertex,
                attributes: &vertex_attr_array![0 => Float32x3],
            })],
            compilation_options: Default::default(),
        },
        fragment: None,
        depth_stencil: Some(DepthStencilState {
            format: SHADOW,
            depth_write_enabled: Some(true),
            depth_compare: Some(CompareFunction::LessEqual),
            stencil: Default::default(),
            bias: DepthBiasState {
                constant: 0,
                slope_scale: 1.5,
                clamp: 0.0,
            },
        }),
        primitive: PrimitiveState::default(),
        multisample: MultisampleState::default(),
        multiview_mask: None,
        cache: None,
    })
}

/// Creates the lit triangle pipeline (opaque, writes depth) or the backdrop pipeline (blends premultiplied, reads depth only).
fn create_lit_pipeline(
    device: &Device,
    shader: &ShaderModule,
    layout: &PipelineLayout,
    samples: u32,
    catcher: bool,
) -> RenderPipeline {
    let triangle_attributes =
        vertex_attr_array![0 => Float32x3, 1 => Float32x3, 2 => Uint32, 3 => Float32x3];
    let catcher_attributes = vertex_attr_array![0 => Float32x3, 1 => Float32x3];
    let (label, vertex, fragment, attributes, stride) = if catcher {
        (
            "stage lit backdrop",
            "catcher_vertex",
            "catcher_fragment",
            catcher_attributes.as_slice(),
            size_of::<CatcherVertex>(),
        )
    } else {
        (
            "stage lit triangles",
            "lit_vertex",
            "lit_fragment",
            triangle_attributes.as_slice(),
            size_of::<LitVertex>(),
        )
    };
    device.create_render_pipeline(&RenderPipelineDescriptor {
        label: Some(label),
        layout: Some(layout),
        vertex: VertexState {
            module: shader,
            entry_point: Some(vertex),
            buffers: &[Some(VertexBufferLayout {
                array_stride: stride as u64,
                step_mode: VertexStepMode::Vertex,
                attributes,
            })],
            compilation_options: Default::default(),
        },
        fragment: Some(FragmentState {
            module: shader,
            entry_point: Some(fragment),
            targets: &[Some(ColorTargetState {
                format: COLOR,
                blend: catcher.then_some(BlendState::PREMULTIPLIED_ALPHA_BLENDING),
                write_mask: ColorWrites::ALL,
            })],
            compilation_options: Default::default(),
        }),
        depth_stencil: Some(DepthStencilState {
            format: DEPTH,
            depth_write_enabled: Some(!catcher),
            depth_compare: Some(CompareFunction::LessEqual),
            stencil: Default::default(),
            bias: Default::default(),
        }),
        primitive: PrimitiveState::default(),
        multisample: MultisampleState {
            count: samples,
            ..Default::default()
        },
        multiview_mask: None,
        cache: None,
    })
}
