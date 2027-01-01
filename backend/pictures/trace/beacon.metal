// File Description: A banded coastal beacon above tide-worn basalt at dusk.
// Inputs and outputs: Params.a.x turns the lamp in radians, a.y controls its brightness.
// Used by: the pictures trace example. Material 1 is glass, 2 to 9 form the tower.

static Light light(int i, Params v) {
  if (i == 0) return Light{float3(4, 8, -6), 2.5f, float3(35, 65, 125)};
  if (i == 1) return Light{float3(-5, 4, 3), 2.f, float3(63, 31, 13)};
  if (i == 2) return Light{float3(0, 3.62f, 0), .14f, float3(5, 2.1f, .52f) * v.a.y};
  return Light{float3(1.35f, .66f, .76f), .28f, float3(2.1f, .75f, .18f)};
}

static float3 sky(float3 d, Params v, bool first) {
  float clouds = fbm(d * float3(4, 23, 4) + 5.f);
  float3 dusk = mix(float3(.68f, .25f, .12f), float3(.16f, .26f, .45f), ss(-.75f, .6f, d.x));
  float3 c = mix(dusk, float3(.014f, .026f, .092f), ss(-.08f, .32f, d.y + .1f * clouds));
  c *= .58f + clouds;
  float moon = length(d - normalize(float3(.15f, .17f, -1)));
  c += float3(.73f, .86f, 1) * (.14f / (.026f + moon * 3.f) + 3.f * ss(.044f, .042f, moon));
  float ridge = .105f * fbm(float3(9 * d.x, 3 * d.z, 0)) - .02f;
  return mix(float3(.026f, .045f, .096f), c, ss(ridge, ridge + .004f, d.y));
}

static float3 fold(float3 p, float count) {
  float sector = 6.283185f / count;
  return ry(p, -round(atan2(p.z, p.x) / sector) * sector);
}

static Hit map(float3 p, Params v, bool glassToo) {
  Hit h = Hit{100.f, -1.f};
  float r = length(p.xz);
  // The gallery wraps around the taper. Fold space into identical railing bays.
  if (r < 1.25f) {
    add(h, max(r - .63f + p.y * .069f, abs(p.y - 1.42f) - 1.49f), 2);
    add(h, cylY(p - float3(0, 2.87f, 0), .72f, .082f, .025f), 3);
    add(h, cylY(p - float3(0, 3.07f, 0), .475f, .13f, .02f), 4);
    add(h, cylY(p - float3(0, 3.22f, 0), .52f, .036f, .012f), 3);
    float3 q = fold(p, 18);
    add(h, cylY(q - float3(.68f, 3.1f, 0), .012f, .17f), 3);
    add(h, length(float2(r - .68f, abs(p.y - 3.185f) - .086f)) - .014f, 3);
    q = fold(p, 10);
    add(h, box(q - float3(.45f, 3.58f, 0), float3(.019f, .36f, .02f), .005f), 3);
    if (glassToo) add(h, max(abs(r - .442f) - .004f, abs(p.y - 3.58f) - .32f), 1);
    add(h, cylY(p - float3(0, 3.58f, 0), .254f, .285f, .06f), 5);
    float band = abs(p.y - 3.58f);
    add(h, max(length(float2(r - .257f, band - .058f * round(band / .058f))) - .012f, band - .248f), 6);
    add(h, cylY(p - float3(0, 3.93f, 0), .56f, .041f, .012f), 3);
    add(h, max(3.94f - p.y, (p.y - 4.31f + .69f * r) * .8f), 7);
    add(h, cylY(p - float3(0, 4.42f, 0), .018f, .18f), 3);
    add(h, length(p - float3(0, 4.41f, 0)) - .069f, 8);
    q = ry(p, -.29f);
    float y = clamp(round((p.y - .54f) / .81f), 0.f, 2.f) * .81f + .54f;
    q -= float3(0, y, .63f - y * .069f);
    add(h, box(q, float3(.107f, .186f, .035f), .025f), 3);
    add(h, box(q - float3(0, 0, .034f), float3(.078f, .154f, .009f)), 9);
    add(h, box(q - float3(0, 0, .046f), float3(.084f, .012f, .007f)), 3);
  } else add(h, r - .8f, -2);
  // Keeper's cottage, overlap of shingled roof, chimney, recessed window frames.
  float3 c = p - float3(1.23f, .28f, -.1f);
  add(h, max(box(c, float3(.79f, .64f, .54f)), c.y + abs(c.z) * .68f - .64f), 12);
  float3 roof = rx(float3(c.x, c.y - .64f, abs(c.z)), -.597f);
  add(h, box(roof - float3(0, 0, .355f), float3(.88f, .045f, .366f), .013f), 7);
  add(h, box(c - float3(.46f, .62f, -.16f), float3(.087f, .26f, .084f)), 12);
  float3 door = c - float3(0, -.074f, .549f);
  add(h, box(door, float3(.128f, .237f, .016f), .008f), 3);
  add(h, box(door - float3(0, 0, .018f), float3(.098f, .216f, .01f)), 7);
  add(h, length(door - float3(.064f, .012f, .044f)) - .018f, 8);
  float3 w = float3(abs(c.x) - .34f, c.y - .04f, c.z - .55f);
  add(h, box(w, float3(.132f, .162f, .02f)), 3);
  add(h, box(float3(abs(w.x) - .054f, abs(w.y) - .067f, w.z - .02f), float3(.046f, .059f, .006f)), 9);
  float shore = length(p.xz * float2(.71f, 1)) - 1.55f;
  float rock = max(shore * .75f, p.y + .34f + .21f * shore);
  if (rock < .6f) rock += .33f * (fbm(p * float3(2, 4, 2)) - .74f);
  add(h, rock * .52f, 10);
  float sea = p.y + .73f;
  if (sea < .25f) sea += .095f * (fbm(p * float3(1, 0, 6)) - .5f);
  add(h, sea * .68f, 11);
  return h;
}

static Mat mat(float id, float3 p, float3 n, Params v) {
  Mat m = matte(float3(.06f, .073f, .09f));
  float age = fbm(p * 17.f);
  if (id == 1) { m.glass = 1; m.alb = float3(.94f, .97f, 1); }
  if (id == 2 || id == 4 || id == 12) {
    float stripe = step(.46f, fract(p.y * .713f + .05f));
    m.alb = (id == 4 || (id == 2 && stripe > 0) ? float3(.54f, .032f, .012f) : float3(.82f, .77f, .65f));
    m.alb *= .55f + age * .86f;
    m.alb *= .82f + .18f * ss(0.f, .07f, fract(p.y * 12.f + .06f * age));
  }
  if (id == 3 || id == 7 || id == 8) {
    m.alb = id == 8 ? float3(.96f, .57f, .21f) : (id == 7 ? float3(.35f, .055f, .023f) : float3(.086f, .106f, .12f));
    m.metal = .8f;
    m.rough = .24f + .32f * age;
  }
  if (id == 5 || id == 9) {
    float beam = pow(max(0.f, dot(n.xz, float2(sin(v.a.x), cos(v.a.x)))), 12.f);
    m.emit = float3(1, .46f, .095f) * (id == 5 ? (3.f + 9.f * beam) * v.a.y : 3.4f);
    m.emitB = .14f;
  }
  if (id == 6) { m.alb = float3(.96f, .54f, .18f); m.metal = .78f; m.rough = .24f; }
  if (id == 10) {
    m.alb = mix(float3(.028f, .035f, .054f), float3(.22f, .155f, .11f), age * age);
    m.rough = .24f + .38f * age;
  }
  if (id == 11) {
    m.alb = float3(.025f, .088f, .15f);
    m.metal = .76f;
    m.rough = .24f + .08f * age;
  }
  return m;
}
