// File Description: Tiled path tracing, direct light sampling, glass, scattering and edge-aware denoising.
// Inputs and outputs: Scene functions and camera uniforms to linear RGBA.
// Used by: host.mm.
#define V constant float4 *u
#define UNIT u[10].x
#define FAR u[10].y
#define STEPS int(u[10].z)
#define STEPK u[10].w
#define GLASSID 1.f
#define NL int(u[11].x)
#define fogTint float3(1)
#define fogAmb float3(.006f, .009f, .02f)
static Params params(V) { return Params{u[6], u[7], u[8], u[12]}; }
static bool bad(float x) { return (as_type<uint>(x) & 0x7f800000u) == 0x7f800000u; }
static bool bad3(float3 x) { return bad(x.x) || bad(x.y) || bad(x.z); }
static Hit trace(float3 ro, float3 rd, float tmax, float px, V, bool glassToo, thread float &tt) {
  float t = 0;
  Hit h;
  h.id = -1;
  h.d = 1;
  for (int i = 0; i < STEPS; i++) {
    h = scene::map(ro + rd * t, params(u), glassToo);
    float e = max(1e-4f * UNIT, px * t * .6f);
    if (h.d < (h.id == GLASSID ? 1e-4f * UNIT : e)) {
      tt = t;
      return h;
    }
    t += h.d * STEPK;
    if (t > tmax)
      break;
  }
  tt = tmax;
  h.id = -1;
  return h;
}
static bool shadow(float3 ro, float3 rd, float tmax, V, thread uint &sd) {
  float t = 2e-3f * UNIT;
  for (int i = 0; i < STEPS; i++) {
    float d = scene::map(ro + rd * t, params(u), false).d;
    if (d < 6e-5f * UNIT)
      return true;
    t += max(d * STEPK, 1.2e-4f * UNIT);
    if (t > tmax)
      return false;
  }
  return false;
}
static float3 normal(float3 p, float e, V) {
  float2 k = float2(1, -1);
  return normalize(k.xyy * scene::map(p + k.xyy * e, params(u), true).d +
                   k.yyx * scene::map(p + k.yyx * e, params(u), true).d +
                   k.yxy * scene::map(p + k.yxy * e, params(u), true).d +
                   k.xxx * scene::map(p + k.xxx * e, params(u), true).d + 1e-9f);
}
static float3 cosDir(float3 n, thread uint &s) {
  float a = rnd(s) * 6.2831853f, z = rnd(s) * 2.f - 1.f, r = sqrt(max(0.f, 1.f - z * z));
  return normalize(n * 1.0001f + float3(r * cos(a), r * sin(a), z));
}
static float3 ball(thread uint &s) {
  float a = rnd(s) * 6.2831853f, z = rnd(s) * 2.f - 1.f, r = sqrt(max(0.f, 1.f - z * z));
  return float3(r * cos(a), r * sin(a), z);
}
static float3 ggxH(float3 n, float rough, thread uint &s) {
  float a = rough * rough, r1 = rnd(s), r2 = rnd(s);
  float th = atan(a * sqrt(r1 / max(1e-5f, 1.f - r1))), ph = 6.2831853f * r2;
  float3 t = normalize(abs(n.y) < .99f ? cross(n, float3(0, 1, 0)) : cross(n, float3(1, 0, 0))),
         b = cross(n, t);
  return normalize(n * cos(th) + (t * cos(ph) + b * sin(ph)) * sin(th));
}
static float3 direct(float3 p, float3 n, float3 v, Mat m, V, thread uint &s) {
  int i = min(int(rnd(s) * NL), NL - 1);
  Light l = scene::light(i, params(u));
  float3 q = l.p + ball(s) * l.r, d = q - p;
  float D = length(d);
  d /= D;
  float c = dot(n, d);
  if (c <= 0)
    return float3(0);
  if (shadow(p + n * 1.5e-3f * UNIT, d, D - l.r * .5f - 2e-3f * UNIT, u, s))
    return float3(0);
  float3 E = l.c * float(NL) / (D * D);
  float3 h = normalize(d + v);
  float a = max(.03f, m.rough * m.rough), nh = max(0.f, dot(n, h)), dn = nh * nh * (a * a - 1.f) + 1.f,
        ggx = a * a / (3.14159f * dn * dn);
  float fr = pow(1.f - max(0.f, dot(h, v)), 5.f);
  float3 f0 = mix(float3(m.spec), m.alb, m.metal), F = f0 + (1.f - f0) * fr;
  float nv = max(.05f, dot(n, v));
  float G = .25f / mix(nv * c, 1.f, a * .5f + .1f);
  float3 df = m.alb * (1.f - m.metal) * .3183f;
  df += m.sheen * m.alb * pow(1.f - nv, 3.f) * .6f;
  return E * c * (df + F * min(ggx * G, 60.f));
}
kernel void render(uint2 g [[thread_position_in_grid]], constant int4 &o [[buffer(0)]], V [[buffer(1)]],
                   device float4 *col [[buffer(2)]], device float4 *alb [[buffer(3)]],
                   device float4 *nor [[buffer(4)]], texture2d<float> atlas [[texture(0)]]) {
  uint2 px = g + uint2(o.xy);
  uint i = px.y * uint(o.w) + px.x;
  uint s = (px.x * 1973u + px.y * 9277u + uint(o.z) * 26699u) | 1u;
  pcg(s);
  pcg(s);
  float2 R = u[0].xy, J = float2(rnd(s), rnd(s));
  float2 uv = ((float2(px) + J) * u[0].z + u[1].xy - R * .5f) / R.y * 2.f;
  uv.y = -uv.y;
  float3 ro = u[2].xyz, ta = u[3].xyz, f = normalize(ta - ro),
         r = normalize(cross(f, float3(sin(u[3].w), cos(u[3].w), 0))), up = cross(r, f);
  float fl = u[2].w;
  float3 rd = normalize(f * fl + r * uv.x + up * uv.y);
  float fd = u[4].y > 0 ? u[4].y : length(ta - ro);
  if (u[4].x > 0) {
    float3 fp = ro + rd * fd / dot(rd, f);
    float a = rnd(s) * 6.2831853f, q = sqrt(rnd(s)) * u[4].x;
    ro += (r * cos(a) + up * sin(a)) * q;
    rd = normalize(fp - ro);
  }
  float cone = 2.f / (R.y * fl) * u[0].z;
  float3 L = float3(0), T = float3(1);
  float A = 1;
  float3 a0 = float3(1), n0 = float3(0);
  float z0 = FAR;
  bool first = true;
  float fog = u[4].w;
  bool inG = false;
  for (int b = 0; b < int(u[5].x); b++) {
    float t;
    Hit h;
    if (inG) {
      float te = 0;
      for (int k = 0; k < 60; k++) {
        float d = scene::map(ro + rd * te, params(u), true).d;
        if (d > 0 && k > 0)
          break;
        te += max(-d * STEPK, 1e-3f * UNIT);
      }
      h = trace(ro, rd, te, first ? cone : 2e-3f, u, false, t);
      if (h.id < 0 || h.d > .05f * UNIT) {
        ro += rd * (te + 2e-3f * UNIT);
        inG = false;
        continue;
      }
      inG = false;
    } else
      h = trace(ro, rd, FAR, first ? cone : 2e-3f, u, !(first && u[9].x > GLASSID && u[9].y > 0), t);
    if (fog > 0 && b < 2) {
      float ft = -log(1.f - rnd(s)) / fog;
      if (ft < t) {
        float3 p = ro + rd * ft;
        int k = min(int(rnd(s) * NL), NL - 1);
        Light l = scene::light(k, params(u));
        float3 d = l.p - p;
        float D = length(d);
        d /= D;
        if (!shadow(p, d, D - l.r, u, s))
          L += T * l.c * float(NL) / (D * D + .3f) * .0796f * fogTint;
        L += T * fogAmb;
        if (first) {
          a0 = float3(.6f);
          n0 = -rd;
          z0 = ft;
          if (u[9].y > 0) {
            A = 0;
            L = float3(0);
          }
        }
        break;
      }
    }
    if (h.id < 0) {
      if (b == 0 || first) {
        A = u[5].y > 0 || u[9].y > 0 ? 0 : 1;
        if (A == 0) {
          L = float3(0);
          break;
        }
      }
      if (!(first && u[5].y > 0))
        L += T * scene::sky(rd, params(u), first);
      break;
    }
    float3 p = ro + rd * t;
    float3 n = normal(p, max(2e-4f * UNIT, first ? t * cone * .5f : 1e-3f * UNIT), u);
    if (h.id != GLASSID)
      p -= n * clamp(h.d, 0.f, .05f * UNIT);
    Mat m = scene::mat(atlas, h.id, p, n, params(u));
    if (m.glass > 0) {
      float c = abs(dot(n, rd));
      float F = .04f + .96f * pow(1.f - c, 5.f);
      if (rnd(s) < F) {
        rd = reflect(rd, dot(n, rd) > 0 ? -n : n);
        ro = p + (dot(n, rd) > 0 ? n : -n) * 3e-3f * UNIT;
        T *= 1.f;
        first = false;
        if (b == 0) {
          a0 = float3(1);
          n0 = n;
          z0 = t;
        }
        continue;
      }
      T *= m.alb;
      L += T * m.emit;
      ro = p + rd * 4e-3f * UNIT;
      inG = true;
      continue;
    }
    if (first && u[9].y > 0 && !(h.id >= u[9].x && h.id < u[9].y)) {
      A = 0;
      L = float3(0);
      break;
    }
    if (first) {
      a0 = m.metal > .5f ? float3(1) : max(m.alb, .03f);
      n0 = n;
      z0 = t;
    }
    L += T * m.emit * (first ? 1.f : m.emitB);
    first = false;
    float3 v = -rd;

    if (m.sss > 0 && rnd(s) < m.sss) {
      float fr = m.spec + (1.f - m.spec) * pow(1.f - max(0.f, dot(n, v)), 5.f);
      if (rnd(s) < fr + .02f) {
        L += T * direct(p, n, v, m, u, s) * .5f;
        float3 hh = ggxH(n, m.rough, s);
        rd = reflect(rd, hh);
        if (dot(rd, n) < 0)
          break;
        ro = p + n * 2e-3f * UNIT;
        T *= .8f;
        continue;
      }
      float3 q = p - n * 8e-3f * UNIT, d = -cosDir(n, s);
      for (int k = 0; k < 6; k++) {
        float e = scene::map(q, params(u), false).d;
        if (e < -4e-3f * UNIT)
          break;
        q -= n * max(e + 6e-3f * UNIT, 4e-3f * UNIT);
      }
      float3 W = float3(1);
      bool out = false;
      for (int k = 0; k < 28; k++) {
        float fly = -log(1.f - rnd(s)) * m.mfp, go = 0;
        for (int j = 0; j < 24; j++) {
          float dd = -scene::map(q, params(u), false).d;
          if (dd < 4e-4f * UNIT) {
            out = true;
            if (k == 0)
              W *= m.ssc * m.ssc * m.ssc;
            break;
          }
          float st = min(dd, fly - go);
          q += d * st;
          go += st;
          if (go >= fly)
            break;
        }
        if (out)
          break;
        d = ball(s);
        W *= m.ssc;
        if (max(W.x, max(W.y, W.z)) < .02f)
          break;
      }
      if (!out)
        break;
      float3 nn = normal(q, 1e-3f * UNIT, u);
      T *= W;
      Mat w = matte(float3(1));
      w.spec = 0;
      q += nn * 2.5e-3f * UNIT;
      L += T * direct(q, nn, nn, w, u, s);
      ro = q;
      rd = cosDir(nn, s);
      continue;
    }
    L += T * direct(p, n, v, m, u, s);
    float3 f0 = mix(float3(m.spec), m.alb, m.metal);
    float c = max(0.f, dot(n, v));
    float3 F = f0 + (1.f - f0) * pow(1.f - c, 5.f) * (1.f - m.rough * .8f);
    float pr = m.metal > .5f ? 1.f : clamp(max(F.x, max(F.y, F.z)), .0f, .95f);
    if (rnd(s) < pr) {
      float3 hh = ggxH(n, m.rough, s);
      rd = reflect(rd, hh);
      if (dot(rd, n) < 0)
        break;
      T *= F / pr;
    } else {
      rd = cosDir(n, s);
      T *= m.alb * (1.f - m.metal) / max(1e-3f, 1.f - pr) * (1.f - pr);
    }
    ro = p + n * 2e-3f * UNIT;
    if (b > 2) {
      float q = max(T.x, max(T.y, T.z));
      if (rnd(s) > q)
        break;
      T /= max(q, .05f);
    }
  }
  if (bad3(L))
    L = float3(0);
  if (bad3(a0))
    a0 = float3(.5f);
  if (bad3(n0))
    n0 = float3(0);
  if (bad(z0))
    z0 = FAR;
  float m = max(L.x, max(L.y, L.z)), K = u[5].z > 0 ? u[5].z : 10.f;
  if (m > K)
    L *= K / m;
  float y = dot(L, float3(.3f, .6f, .1f));
  col[i] += float4(L, y * y);
  alb[i] += float4(a0, A);
  nor[i] += float4(n0, z0);
}
// step 0: average, divide by albedo, keep the noise of the mean in w. step 1: multiply back.
kernel void prep(uint2 g [[thread_position_in_grid]], constant int4 &o [[buffer(0)]],
                 device float4 *in [[buffer(2)]], device float4 *alb [[buffer(3)]],
                 device float4 *nor [[buffer(4)]], device float4 *out [[buffer(5)]]) {
  uint i = g.y * uint(o.z) + g.x;
  float S = float(o.y);
  float3 a = max(alb[i].xyz / S, .02f);
  if (o.x == 0) {
    float4 c = in[i] / S;
    float y = dot(c.xyz, float3(.3f, .6f, .1f));
    out[i] = float4(c.xyz / a, max(0.f, c.w - y * y) / S / pow(dot(a, float3(.3f, .6f, .1f)), 2.f));
  } else
    out[i] = float4(in[i].xyz * a, 1);
}
kernel void atrous(uint2 g [[thread_position_in_grid]], constant int4 &o [[buffer(0)]], V [[buffer(1)]],
                   device float4 *in [[buffer(2)]], device float4 *alb [[buffer(3)]],
                   device float4 *nor [[buffer(4)]], device float4 *out [[buffer(5)]]) {
  int W = o.z, H = o.w, st = o.x;
  float S = float(o.y);
  uint i = g.y * uint(W) + g.x;
  float4 c = in[i];
  float3 a = alb[i].xyz / S, n = nor[i].xyz / S;
  float z = nor[i].w / S;
  float3 lw = float3(.3f, .6f, .1f);
  float y0 = dot(c.xyz, lw);
  float var = 0, vw = 0;
  for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++) {
      int2 q = clamp(int2(g) + int2(x, y), int2(0), int2(W - 1, H - 1));
      float w = (x == 0 ? 2.f : 1.f) * (y == 0 ? 2.f : 1.f);
      var += in[q.y * W + q.x].w * w;
      vw += w;
    }
  var = sqrt(var / vw) * u[5].w + 1e-4f;
  float3 sum = float3(0);
  float ws = 0, v2 = 0;
  const float K[3] = {.375f, .25f, .0625f};
  for (int y = -2; y <= 2; y++)
    for (int x = -2; x <= 2; x++) {
      int2 q = int2(g) + int2(x, y) * st;
      if (q.x < 0 || q.y < 0 || q.x >= W || q.y >= H)
        continue;
      int j = q.y * W + q.x;
      float4 d = in[j];
      float3 da = alb[j].xyz / S - a, dn = nor[j].xyz / S - n;
      float dz = abs(nor[j].w / S - z) / (z * .02f + 1e-3f * UNIT) / float(st);
      float w = K[abs(x)] * K[abs(y)] *
                exp(-abs(dot(d.xyz, lw) - y0) / var - dot(da, da) * 220.f - dot(dn, dn) * 26.f - dz * .5f);
      sum += d.xyz * w;
      ws += w;
      v2 += d.w * w * w;
    }
  out[i] = float4(sum / ws, v2 / (ws * ws));
}
