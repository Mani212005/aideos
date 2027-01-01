// File Description: Geometry, light, surface and texture helpers for distance-field scenes.
// Inputs and outputs: Points and material parameters to distances, colours and scattering properties.
// Used by: the picture tracer before the film's Metal functions.
#include <metal_stdlib>
using namespace metal;
struct Params {
  float4 a, b, c, d;
};
struct Mat {
  float3 alb;
  float rough;
  float metal;
  float spec;
  float3 emit;
  float emitB;
  float sss;
  float3 ssc;
  float mfp;
  float sheen;
  float glass;
};
struct Light {
  float3 p;
  float r;
  float3 c;
};
struct Hit {
  float d;
  float id;
};
static Mat matte(float3 a) {
  Mat m;
  m.alb = a;
  m.rough = 0.8f;
  m.metal = 0;
  m.spec = 0.03f;
  m.emit = float3(0);
  m.emitB = 1;
  m.sss = 0;
  m.ssc = a;
  m.mfp = 0.1f;
  m.sheen = 0;
  m.glass = 0;
  return m;
}
static uint pcg(thread uint &s) {
  s = s * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
static float rnd(thread uint &s) { return float(pcg(s)) * 2.3283064365386963e-10f; }
static float sq(float x) { return x * x; }
static float ss(float a, float b, float x) {
  float t = clamp((x - a) / (b - a), 0.f, 1.f);
  return t * t * (3.f - 2.f * t);
}
static float h11(float p) {
  p = fract(p * .1031f);
  p *= p + 33.33f;
  p *= p + p;
  return fract(p);
}
static float h21(float2 p) {
  float3 q = fract(float3(p.xyx) * .1031f);
  q += dot(q, q.yzx + 33.33f);
  return fract((q.x + q.y) * q.z);
}
static float h31(float3 p) {
  p = fract(p * .1031f);
  p += dot(p, p.zyx + 31.32f);
  return fract((p.x + p.y) * p.z);
}
static float noise(float3 x) {
  float3 i = floor(x), f = fract(x);
  f = f * f * (3.f - 2.f * f);
  return mix(mix(mix(h31(i), h31(i + float3(1, 0, 0)), f.x),
                 mix(h31(i + float3(0, 1, 0)), h31(i + float3(1, 1, 0)), f.x), f.y),
             mix(mix(h31(i + float3(0, 0, 1)), h31(i + float3(1, 0, 1)), f.x),
                 mix(h31(i + float3(0, 1, 1)), h31(i + float3(1, 1, 1)), f.x), f.y),
             f.z);
}
static float fbm(float3 p, int o = 4) {
  float a = .5f, s = 0;
  for (int i = 0; i < min(o, 8); i++) {
    s += a * noise(p);
    p = p * 2.03f + 7.1f;
    a *= .5f;
  }
  return s;
}
static float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.f) / k;
  return min(a, b) - h * h * k * .25f;
}
static float smax(float a, float b, float k) { return -smin(-a, -b, k); }
static float box(float3 p, float3 b, float r = 0) {
  float3 q = abs(p) - b + r;
  return length(max(q, 0.f)) + min(max(q.x, max(q.y, q.z)), 0.f) - r;
}
static float box2(float2 p, float2 b, float r = 0) {
  float2 q = abs(p) - b + r;
  return length(max(q, 0.f)) + min(max(q.x, q.y), 0.f) - r;
}
static float caps(float3 p, float3 a, float3 b, float r) {
  float3 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.f, 1.f);
  return length(pa - ba * h) - r;
}
static float cone2(float3 p, float3 a, float3 b, float r1, float r2) {
  float3 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.f, 1.f);
  return (length(pa - ba * h) - mix(r1, r2, h)) * .95f;
}
static float elli(float3 p, float3 r) {
  float k0 = length(p / r), k1 = length(p / (r * r));
  return k0 < .001f ? -min(r.x, min(r.y, r.z)) : k0 * (k0 - 1.f) / k1;
}
static float cylY(float3 p, float r, float h, float e = 0) {
  float2 d = float2(length(p.xz) - r, abs(p.y) - h) + e;
  return min(max(d.x, d.y), 0.f) + length(max(d, 0.f)) - e;
}
static float2 rot(float2 p, float a) {
  float c = cos(a), s = sin(a);
  return float2(c * p.x - s * p.y, s * p.x + c * p.y);
}
static float3 rx(float3 p, float a) {
  p.yz = rot(p.yz, a);
  return p;
}
static float3 ry(float3 p, float a) {
  p.xz = rot(p.xz, a);
  return p;
}
static float3 rz(float3 p, float a) {
  p.xy = rot(p.xy, a);
  return p;
}
static void add(thread Hit &h, float d, float id) {
  if (d < h.d) {
    h.d = d;
    h.id = id;
  }
}
// Knitted surface: x runs around, y along; one unit is one stitch. Returns the height of the yarn, 0..1.
static float knit(float2 q, thread float &ply) {
  float best = 0;
  ply = 0;
  float row = floor(q.y);
  for (int j = -1; j <= 1; j++)
    for (int s = -1; s <= 1; s += 2) {
      float2 c = float2(floor(q.x) + .5f, row + j + .5f);
      float2 p = q - c;
      p.x -= s * .25f;
      float wob = (h21(c + s * 3.f) - .5f) * .06f;
      float2 a = float2(-s * .17f + wob, -.62f), b = float2(s * .1f + wob, .58f);
      float2 pa = p - a, ba = b - a;
      float h = clamp(dot(pa, ba) / dot(ba, ba), 0.f, 1.f);
      float2 dv = pa - ba * h;
      float d = length(dv), r = .255f * (1.f - .25f * pow(abs(h * 2.f - 1.f), 3.f));
      if (d < r) {
        float z = sqrt(1.f - d * d / (r * r)) * (.72f + .28f * sin(h * 3.1416f));
        if (z > best) {
          best = z;
          float side = dv.x * ba.y - dv.y * ba.x;
          ply = .5f + .5f * sin((h * 3.2f + side * 2.9f) * 6.2832f);
        }
      }
    }
  return best;
}

// Atlas coordinates run from the top left to the bottom right. Sampling returns linear RGB.
static float4 samplePicture(texture2d<float> atlas, float2 uv) {
  constexpr sampler linearClamp(coord::normalized, address::clamp_to_edge, filter::linear);
  return atlas.sample(linearClamp, uv);
}
