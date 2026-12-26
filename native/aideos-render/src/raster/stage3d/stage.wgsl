// File Description: Cel and dots stage shaders for the native Vulkan rasterizer.
// Inputs and outputs: projected triangles, material data and point sprites -> premultiplied RGBA8 stage fragments.
// Used by: the stage3d wgpu backend.

struct Material {
    kind: u32,
    data: u32,
    count: u32,
    tint: vec4<f32>,
}

struct VertexOut {
    @builtin(position) position: vec4<f32>,
    @location(0) @interpolate(linear, center) surface_value: vec3<f32>,
    @location(1) @interpolate(flat) material: u32,
}

@group(0) @binding(0) var<storage, read> materials: array<Material>;
@group(0) @binding(1) var<storage, read> shader_data: array<u32>;
@group(0) @binding(2) var<uniform> light_dir: vec4<f32>;

// Forwards snapped clip coordinates and supplies the interpolated normal.
@vertex
fn vertex(
    @location(0) position: vec3<f32>,
    @location(1) surface_value: vec3<f32>,
    @location(2) material: u32,
) -> VertexOut {
    return VertexOut(vec4<f32>(position, 1.0), surface_value, material);
}

// Applies the existing Three sRGB transfer before storing in the unorm target.
fn encode_srgb(value: vec3<f32>) -> vec3<f32> {
    let c = clamp(value, vec3(0.0), vec3(1.0));
    return select(1.055 * pow(c, vec3(0.41666)) - 0.055, c * 12.92, c <= vec3(0.0031308));
}

// Shades flat and ink or toon bands at the pixel centre.
@fragment
fn fragment(input: VertexOut) -> @location(0) vec4<f32> {
    let material = materials[input.material];
    if material.kind == 0u {
        return unpack4x8unorm(material.data);
    }
    let normal = input.surface_value;
    let cosine = dot(normal, light_dir.xyz) / max(length(normal), 1e-12);
    let band = clamp((cosine * 0.5 + 0.5) * f32(material.count), 0.0, f32(material.count - 1u));
    return unpack4x8unorm(shader_data[material.data + u32(band)]);
}

struct DotOut {
    @builtin(position) position: vec4<f32>,
    @location(0) @interpolate(flat) point: vec3<f32>,
    @location(1) @interpolate(flat) quad_phase: vec2<i32>,
}

// Expands each sprite into a strip whose coverage matches its snapped GL square.
@vertex
fn dot_vertex(
    @builtin(vertex_index) corner: u32,
    @location(0) bounds: vec4<f32>,
    @location(1) point: vec4<f32>,
    @location(2) quad_phase: vec2<i32>,
) -> DotOut {
    let x = select(bounds.x, bounds.z, (corner & 1u) != 0u);
    let y = select(bounds.y, bounds.w, (corner & 2u) != 0u);
    return DotOut(vec4(x, y, point.w, 1.0), point.xyz, quad_phase);
}

// Measures a pixel centre's radius in point coordinates.
fn dot_radius(center: vec2<f32>, point: vec3<f32>) -> f32 {
    return length((center - point.xy) / point.z - 0.5);
}

// Blends the dot's white coverage using the first row and column of the full-frame GL quad.
@fragment
fn dot_fragment(input: DotOut) -> @location(0) vec4<f32> {
    let pixel = vec2<i32>(floor(input.position.xy));
    let center = vec2<f32>(pixel) + 0.5;
    let quad = ((pixel + input.quad_phase) & vec2(-2)) - input.quad_phase;
    let first = vec2<f32>(quad) + 0.5;
    let base = dot_radius(first, input.point);
    let dx = dot_radius(first + vec2(1.0, 0.0), input.point) - base;
    let dy = dot_radius(first + vec2(0.0, 1.0), input.point) - base;
    let edge = max(abs(dx) + abs(dy), 0.04);
    let alpha = 1.0 - smoothstep(0.5 - edge, 0.5, dot_radius(center, input.point));
    if alpha < 0.01 {
        discard;
    }
    return vec4(alpha);
}
