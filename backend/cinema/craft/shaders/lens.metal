// File Description: Metal optical shader for beveled 3D instanced props, studio softbox + rim lighting, SSAO, shallow DOF, vignette, crisp 2D overlays, and film grain.
// Inputs and outputs: Packed Obj instances, camera/optical float4 params, and RGBA texture atlas -> rendered RGBA8Unorm frame texture.
// Used by: backend/cinema/craft/native/stage.mm and backend/cinema/craft/metalStage.ts.

#include <metal_stdlib>
using namespace metal;

struct Obj {
  float4 p;
  float4 x;
  float4 y;
  float4 z;
  float4 color;
  float4 uv;
};

struct VertexOut {
  float4 pos [[position]];
  float3 local;
  float3 world;
  float3 normal;
  uint index [[flat]];
  float3 dims;
  float4 color;
  float4 uv;
  float3 x;
  float3 y;
  float3 z;
};

constexpr sampler smp(coord::normalized, address::clamp_to_edge, filter::linear);

// Projects each instanced box vertex through the perspective camera while preserving front-face texture orientation.
vertex VertexOut vertexMain(
    uint v [[vertex_id]],
    uint i [[instance_id]],
    constant float4 *c [[buffer(0)]],
    device const Obj *o [[buffer(1)]]) {
  Obj a = o[i];
  uint side = v / 6;
  int k = int(side / 2);
  float3 n = float3(0.0f);
  n[k] = (side % 2) ? -1.0f : 1.0f;

  int q = int(v % 6);
  float3 loc = n;
  loc[(k + 1) % 3] = (q == 1 || q == 2 || q == 4) ? 1.0f : -1.0f;
  loc[(k + 2) % 3] = (q == 2 || q == 4 || q == 5) ? 1.0f : -1.0f;

  float3 u = a.p.xyz + loc.x * a.x.xyz + loc.y * a.y.xyz + loc.z * a.z.xyz;
  float d = c[0].x - u.z;
  float2 t = u.xy * c[0].y + float2(c[0].z, c[0].w) * d;

  float refW = max(1.0f, c[4].z);
  float refH = max(1.0f, c[4].w);
  float aspect = refW / refH;

  VertexOut r;
  r.pos = float4(t.x, -t.y * aspect, 0.5f * d - 0.7f, d);
  r.normal = n;
  r.local = loc;
  r.world = u;
  r.index = i;
  r.dims = float3(length(a.x.xyz), length(a.y.xyz), length(a.z.xyz));
  r.color = a.color;
  r.uv = a.uv;
  r.x = normalize(a.x.xyz);
  r.y = normalize(a.y.xyz);
  r.z = normalize(a.z.xyz);
  return r;
}

// Deterministic interleaved gradient noise for film grain and SSAO/DOF tap rotation.
float filmNoise(float2 p) {
  return fract(52.982f * fract(dot(p, float2(0.06711056f, 0.00583715f))));
}

// Shades beveled millwork geometry with studio softbox key light, cool fill, Fresnel rim, specular sheen, and printed atlas faces.
fragment float4 shade(
    VertexOut r [[stage_in]],
    texture2d<float> atlas [[texture(0)]],
    constant float4 *c [[buffer(0)]]) {
  float3 s = r.dims;
  float bevel = min(0.047f, min(s.x, min(s.y, s.z)) * 0.41f);
  float3 local = r.local * s;
  float3 b = s - bevel;
  float3 a = normalize(local - clamp(local, -b, b));
  float3 n = normalize(a.x * r.x + a.y * r.y + a.z * r.z);

  float3 eye = normalize(float3(0.0f, 0.0f, c[0].x) - r.world);
  float3 ref = reflect(-eye, n);
  float3 col = r.color.rgb;

  float2 atlasDim = max(float2(1.0f), c[4].xy);
  if (r.uv.z > 0.0f && r.normal.z > 0.5f) {
    float2 texUv = (r.uv.xy + r.uv.zw * (0.5f + 0.5f * r.local.xy)) / atlasDim;
    float4 tex = atlas.sample(smp, texUv);
    col = mix(col, tex.rgb, tex.a);
  }

  float3 light = normalize(float3(-0.55f, -0.84f, 0.83f));
  float lit = dot(n, light);
  float3 diffuse = (0.34f + 0.77f * max(0.0f, lit) + 0.19f * max(0.0f, n.z)) * float3(1.0f, 0.99f, 0.98f)
                 + float3(0.08f, 0.10f, 0.18f) * max(n.x, 0.0f);
  float rim = pow(1.0f - saturate(dot(eye, n)), 3.0f);
  float spec = pow(max(0.0f, dot(ref, light)), 16.0f) * 0.38f
             + smoothstep(0.94f, 0.984f, dot(ref, normalize(float3(0.95f, -0.15f, 0.35f)))) * 0.48f;
  spec += 0.28f * smoothstep(0.75f, 0.86f, -ref.y) * smoothstep(-0.2f, 0.35f, ref.z);

  float3 rgb = col * diffuse
             + spec * (0.30f + 0.56f * r.color.a)
             + rim * float3(0.23f, 0.29f, 0.45f)
             + col * max(0.0f, r.color.a - 1.0f);
  rgb += 0.012f * (filmNoise(r.pos.xy) - 0.5f);
  return float4(rgb, 1.0f);
}

// Composites studio backdrop, 16-tap SSAO and shallow depth of field, lens vignette, sharp 2D overlays, cut flash, and grain.
kernel void lens(
    texture2d<float, access::sample> tex [[texture(0)]],
    depth2d<float, access::read> z [[texture(1)]],
    texture2d<float, access::write> out [[texture(2)]],
    texture2d<float> atlas [[texture(3)]],
    constant float4 *c [[buffer(0)]],
    device const Obj *o [[buffer(1)]],
    constant int &cnt [[buffer(2)]],
    uint2 gid [[thread_position_in_grid]]) {
  uint outW = out.get_width();
  uint outH = out.get_height();
  if (gid.x >= outW || gid.y >= outH) return;

  float2 wh = float2(outW, outH);
  float2 uv = (float2(gid) + 0.5f) / wh;
  float2 refDim = max(float2(1.0f), c[4].zw);
  float2 atlasDim = max(float2(1.0f), c[4].xy);
  float2 p = uv * refDim;

  float d = z.read(gid);
  float dist = 0.7f / max(0.001f, 0.5f - d);
  float g = filmNoise(float2(gid) + c[3].x * 253.0f);

  float invAspect = refDim.y / refDim.x;
  float2 v = (uv - 0.5f) * float2(1.0f, invAspect);
  float3 bg = mix(c[1].rgb, c[2].rgb, saturate(0.49f + v.y * 0.62f + v.x * 0.34f));
  bg += c[1].w * exp(-3.0f * dot(v + float2(0.26f, 0.24f), v + float2(0.26f, 0.24f)));

  float4 raw = tex.read(gid);
  float3 rgb = mix(bg, raw.rgb, raw.a);

  float blur = min(15.0f, abs(dist - c[3].y) * c[3].z);
  float ao = 0.0f;
  float3 light = float3(0.0f);
  float taps = 0.0f;
  float2 dir = float2(cos(g * 6.283185f), sin(g * 6.283185f));
  float scaleX = wh.x / refDim.x;

  for (int j = 0; j < 16; j++) {
    dir = float2(-0.7374f * dir.x - 0.6755f * dir.y, 0.6755f * dir.x - 0.7374f * dir.y);
    float f = (j + 0.5f) / 16.0f;
    float2 offset = dir * (2.0f + 42.0f * f * f);
    uint2 tapPos = uint2(clamp(float2(gid) + offset * scaleX, float2(0.0f), wh - 1.0f));
    float near = 0.7f / max(0.001f, 0.5f - z.read(tapPos));
    float diff = dist - near;
    ao += smoothstep(0.014f + 0.007f * f, 0.129f + 0.1f * f, diff) * (1.0f - smoothstep(0.35f, 1.8f, diff));

    float4 px = tex.sample(smp, uv + dir * (1.0f / refDim) * sqrt(f) * max(0.58f, blur));
    if (d < 0.6f) {
      light += mix(bg, px.rgb, px.a);
      taps += 1.0f;
    } else if (near < 100.0f) {
      rgb *= 1.0f - 0.017f * (1.0f - f);
    }
  }

  rgb = mix(rgb, light / max(taps, 1.0f), 0.91f * step(1.0f, taps)) * (1.0f - ao * 0.037f);
  rgb *= 1.0f - 0.19f * dot(v, v);

  // Composite sharp 2D titles, badges, and captions outside optical blur.
  for (int j = 0; j < cnt; j++) {
    Obj a = o[j];
    float2 h = p - a.p.xy;
    float2 st = float2(dot(h, a.x.xy), dot(h, a.y.xy)) / a.p.zw + 0.5f;
    if (all(st >= 0.0f) && all(st < 1.0f)) {
      float4 val = a.uv.z > 0.0f ? atlas.sample(smp, (a.uv.xy + st * a.uv.zw) / atlasDim) : float4(1.0f);
      rgb = mix(rgb, val.rgb * a.color.rgb, val.a * a.color.a);
    }
  }

  // Warm optical cut flash and subtle dual-scale film grain.
  rgb = mix(rgb, float3(1.0f, 0.88f, 0.68f), c[3].w);
  rgb += 0.036f * (g - 0.5f) + 0.018f * (filmNoise(floor(float2(gid) * 0.5f) + c[3].x) - 0.5f);
  out.write(float4(saturate(rgb), 1.0f), gid);
}
