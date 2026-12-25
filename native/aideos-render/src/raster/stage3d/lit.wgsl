// File Description: The lit look's shaders (Render IR `/13`), compiled appended to stage.wgsl so they reuse its bindings 0 to 2 (materials, shader data, the light direction) and its texel, face and sRGB helpers: a depth-only shadow pass from the directional light, the lit cel triangles (the toon ramp with soft shadowed direct light, ACES filmic tone mapping) and the backdrop shadow catcher.
// Inputs and outputs: world-positioned triangles, the light frame uniform and the shadow map -> shadow depths; lit premultiplied RGBA8 stage fragments; translucent black backdrop shadow fragments.
// Used by: the stage3d wgpu backend's lit passes (lit.rs).

struct Lit {
    // World point to light clip space, one affine row per axis.
    light_x: vec4<f32>,
    light_y: vec4<f32>,
    light_z: vec4<f32>,
    // The directional light's linear colour times intensity; w: shadow strength.
    direct: vec4<f32>,
    // The ambient light's linear colour times intensity; w: tone map exposure.
    ambient: vec4<f32>,
    // x, y: one texel in map UV; z: filter tap step in texels; w: receiver normal offset in stage units.
    shadow: vec4<f32>,
    // x: light depth bias.
    bias: vec4<f32>,
    // x: ramp offset in shader_data; y: ramp texel count; z: filter half width in taps (0: one bilinear tap).
    ramp: vec4<u32>,
}

@group(0) @binding(3) var<uniform> lit: Lit;
@group(0) @binding(4) var shadow_map: texture_depth_2d;
@group(0) @binding(5) var shadow_sampler: sampler_comparison;

const PI: f32 = 3.141592653589793;

// Projects a world point into the shadow map's clip space.
fn light_clip(world: vec3<f32>) -> vec3<f32> {
    let p = vec4(world, 1.0);
    return vec3(dot(p, lit.light_x), dot(p, lit.light_y), dot(p, lit.light_z));
}

// Rasterizes the casters from the light: depth only.
@vertex
fn shadow_vertex(@location(0) world: vec3<f32>) -> @builtin(position) vec4<f32> {
    return vec4(light_clip(world), 1.0);
}

// The share of the directional light that reaches a point: a square of bilinear depth comparisons spanning the penumbra.
fn visibility(world: vec3<f32>, normal: vec3<f32>) -> f32 {
    let clip = light_clip(world + normal * lit.shadow.w);
    let uv = vec2(clip.x * 0.5 + 0.5, 0.5 - clip.y * 0.5);
    if any(uv < vec2(0.0)) || any(uv > vec2(1.0)) {
        return 1.0;
    }
    // Past the casters' far bound nothing lies behind the reference, so an empty texel (cleared to 1) still reads lit.
    let reference = min(clip.z - lit.bias.x, 1.0);
    let reach = i32(lit.ramp.z);
    let step = lit.shadow.xy * lit.shadow.z;
    var sum = 0.0;
    for (var j = -reach; j <= reach; j++) {
        for (var i = -reach; i <= reach; i++) {
            sum += textureSampleCompareLevel(shadow_map, shadow_sampler, uv + vec2(f32(i), f32(j)) * step, reference);
        }
    }
    let side = f32(2 * reach + 1);
    return sum / (side * side);
}

// three's ACESFilmicToneMapping (the RRT and ODT fit), with its exposure.
fn aces_filmic(value: vec3<f32>) -> vec3<f32> {
    let input = mat3x3<f32>(
        vec3(0.59719, 0.07600, 0.02840),
        vec3(0.35458, 0.90834, 0.13383),
        vec3(0.04823, 0.01566, 0.83777),
    );
    let output = mat3x3<f32>(
        vec3(1.60475, -0.10208, -0.00327),
        vec3(-0.53108, 1.10813, -0.07276),
        vec3(-0.07367, -0.00605, 1.07602),
    );
    let v = input * (value * (lit.ambient.w / 0.6));
    let a = v * (v + 0.0245786) - 0.000090537;
    let b = v * (0.983729 * v + 0.4329510) + 0.238081;
    return clamp(output * (a / b), vec3(0.0), vec3(1.0));
}

// Decodes a packed sRGB8 colour to linear light through the CPU renderer's table.
fn decode_rgba(rgba: u32) -> vec3<f32> {
    return vec3<f32>(
        bitcast<f32>(shader_data[rgba & 255u]),
        bitcast<f32>(shader_data[(rgba >> 8u) & 255u]),
        bitcast<f32>(shader_data[(rgba >> 16u) & 255u]),
    );
}

struct LitOut {
    @builtin(position) position: vec4<f32>,
    @location(0) @interpolate(linear, center) surface_value: vec3<f32>,
    @location(1) @interpolate(flat) material: u32,
    @location(2) @interpolate(linear, center) world: vec3<f32>,
}

// Forwards snapped clip coordinates, the normal or UV and the world position.
@vertex
fn lit_vertex(
    @location(0) position: vec3<f32>,
    @location(1) surface_value: vec3<f32>,
    @location(2) material: u32,
    @location(3) world: vec3<f32>,
) -> LitOut {
    return LitOut(vec4<f32>(position, 1.0), surface_value, material, world);
}

// Shades flat and ink, the toon ramp under the soft shadowed light, or a painted face, then tone maps and encodes.
@fragment
fn lit_fragment(input: LitOut) -> @location(0) vec4<f32> {
    let material = materials[input.material];
    var color: vec3<f32>;
    if material.kind == 0u {
        color = decode_rgba(material.data);
    } else if material.kind == 1u {
        let length_n = max(length(input.surface_value), 1e-12);
        let normal = input.surface_value / length_n;
        let cosine = dot(normal, light_dir.xyz);
        let count = lit.ramp.y;
        let band = u32(clamp((cosine * 0.5 + 0.5) * f32(count), 0.0, f32(count - 1u)));
        let ramp = bitcast<f32>(shader_data[lit.ramp.x + band]);
        let shade = 1.0 - lit.direct.w * (1.0 - visibility(input.world, normal));
        // BRDF_Lambert as the cel look: diffuse / PI times the ramp-lit directional light, now shadowed, plus the ambient light.
        color = material.tint.rgb * (ramp * shade * lit.direct.rgb + lit.ambient.rgb) / PI;
    } else {
        color = face_rgb(material, input.surface_value.xy);
    }
    return vec4(encode_srgb(aces_filmic(color)), 1.0);
}

struct CatcherOut {
    @builtin(position) position: vec4<f32>,
    @location(0) @interpolate(linear, center) world: vec3<f32>,
}

// Places the backdrop quad over the whole layer at the backdrop's depth.
@vertex
fn catcher_vertex(@location(0) position: vec3<f32>, @location(1) world: vec3<f32>) -> CatcherOut {
    return CatcherOut(vec4<f32>(position, 1.0), world);
}

// Darkens the backdrop where the cast blocks the light: premultiplied black at the shadow's strength.
@fragment
fn catcher_fragment(input: CatcherOut) -> @location(0) vec4<f32> {
    let alpha = lit.direct.w * (1.0 - visibility(input.world, vec3(0.0)));
    if alpha <= 0.0 {
        discard;
    }
    return vec4(0.0, 0.0, 0.0, alpha);
}
