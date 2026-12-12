// File Description: Cel and dots stage shaders for the native Vulkan rasterizer.
// Inputs and outputs: projected triangles, material data and point sprites -> premultiplied RGBA8 stage fragments.
// Used by: the stage3d wgpu backend.

struct Material {
    kind: u32,
    data: u32,
    count: u32,
    flip_y: u32,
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

// Forwards snapped clip coordinates and supplies the interpolated normal or UV.
@vertex
fn vertex(
    @location(0) position: vec3<f32>,
    @location(1) surface_value: vec3<f32>,
    @location(2) material: u32,
) -> VertexOut {
    return VertexOut(vec4<f32>(position, 1.0), surface_value, material);
}

// Reads a clamped texel through the CPU renderer's sRGB8 decode table.
fn texel(material: Material, at: vec2<i32>) -> vec3<f32> {
    let bounded = vec2<u32>(clamp(at, vec2(0), vec2(i32(material.count) - 1)));
    let rgba = shader_data[material.data + bounded.y * material.count + bounded.x];
    return vec3<f32>(
        bitcast<f32>(shader_data[rgba & 255u]),
        bitcast<f32>(shader_data[(rgba >> 8u) & 255u]),
        bitcast<f32>(shader_data[(rgba >> 16u) & 255u]),
    );
}

// Bilinearly samples the painted face in linear light.
fn face_rgb(material: Material, uv: vec2<f32>) -> vec3<f32> {
    let row = select(uv.y, 1.0 - uv.y, material.flip_y != 0u);
    let at = vec2(uv.x, row) * f32(material.count) - 0.5;
    let base = vec2<i32>(floor(at));
    let weight = fract(at);
    let top = mix(texel(material, base), texel(material, base + vec2(1, 0)), weight.x);
    let bottom = mix(texel(material, base + vec2(0, 1)), texel(material, base + vec2(1, 1)), weight.x);
    return mix(top, bottom, weight.y) * material.tint.rgb;
}

// Applies the existing Three sRGB transfer before storing in the unorm target.
fn encode_srgb(value: vec3<f32>) -> vec3<f32> {
    let c = clamp(value, vec3(0.0), vec3(1.0));
    return select(1.055 * pow(c, vec3(0.41666)) - 0.055, c * 12.92, c <= vec3(0.0031308));
}

// Shades flat and ink, toon bands, or a painted face at the pixel centre.
@fragment
fn fragment(input: VertexOut) -> @location(0) vec4<f32> {
    let material = materials[input.material];
    if material.kind == 0u {
        return unpack4x8unorm(material.data);
    }
    if material.kind == 1u {
        let normal = input.surface_value;
        let cosine = dot(normal, light_dir.xyz) / max(length(normal), 1e-12);
        let band = clamp((cosine * 0.5 + 0.5) * f32(material.count), 0.0, f32(material.count - 1u));
        return unpack4x8unorm(shader_data[material.data + u32(band)]);
    }
    var color = face_rgb(material, input.surface_value.xy);
    if material.kind == 3u {
        let luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
        color = vec3(smoothstep(0.06, 0.4, luma));
    }
    return vec4(encode_srgb(color), 1.0);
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
