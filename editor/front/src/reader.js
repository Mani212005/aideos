// File Description: the reader beside the Voice Booth: curly hair, big headphones, yellow coat, the fish's scarf, a sheet of lines and an old round microphone.
// Inputs and outputs: the painter and helpers of the cafe, a group to stand in -> meshes and act(t, look, wave) for every frame
// Used by: editor/front/src/outside.js.
import { T, lerp, clamp, ramp, rnd, calm } from './kit.js';
const V = (x, y, z = 0) => new T.Vector3(x, y, z);
const UP = V(0, 1, 0);
// Many small shapes as one, so they count as one brush stroke and draw fast.
const merge = (list) => {
  const g = new T.BufferGeometry();
  for (const k of ['position', 'normal', 'uv']) {
    const a = list.map((q) => q.attributes[k].array);
    const o = new Float32Array(a.reduce((s, x) => s + x.length, 0));
    let i = 0;
    for (const x of a) {
      o.set(x, i);
      i += x.length;
    }
    g.setAttribute(k, new T.BufferAttribute(o, k === 'uv' ? 2 : 3));
  }
  return g;
};
// Build the reader inside the group `into`; act moves them.
export function reader({ paint, add, box, into }) {
  const all = new T.Group();
  into.add(all);
  const ball = (r, a = 22, b = 16) => new T.SphereGeometry(r, a, b);
  const cyl = (a, b, h, n = 24) => new T.CylinderGeometry(a, b, h, n);
  const cap = (r, l) => new T.CapsuleGeometry(r, l, 6, 14);
  const ring = (r, t, arc = Math.PI * 2) => new T.TorusGeometry(r, t, 10, 40, arc);
  const coat = paint('#ffc93a', '#f0a01e');
  const seam = paint('#e08f16', '#c97a12');
  const dark = paint('#2a2030', '#1a121e');
  const skin = paint('#b56d42', '#9a5832', {
    body: 'float ck=max(smoothstep(.015,.070,length(vec2(abs(O.x)-.108,O.y+.056))),step(O.z,.05));c=mix(vec3(.90,.24,.17),c,ck*.50+.50);c*=.92+.16*smoothstep(-.6,.8,n.y);',
  });
  const hand = paint('#a9643c', '#8c4d2b');
  const nose = paint('#b46f45', '#985432');
  const red = paint('#ee4a32', '#c43322');
  const gold = paint('#ffd05a', '#d99a24');
  const cream = paint('#fff3da', '#f1dcb4');
  const wood = paint('#c98a3c', '#8a4a22');
  const steel = paint('#6d7086', '#474a5e');
  const jean = paint('#3557b0', '#25398a');
  const boot = paint('#a84a28', '#7c301c');
  const sole = paint('#3a1f22', '#2a161a');
  const stripes = (o) => paint('#fff1da', '#fff1da', { body: `c=mix(c,vec3(.82,.11,.08),step(.5,fract(${o})));` });
  // A round rug, and a stool with a cup of tea: somebody works here.
  add(
    cyl(0.66, 0.67, 0.018, 64),
    paint('#2f8f8a', '#1f6f74', {
      body: 'float d=length(O.xz);c=mix(c,vec3(1.,.90,.72),step(.50,d)*step(d,.54));c=mix(c,vec3(.88,.27,.18),step(.565,d));c=mix(c,vec3(1.,.76,.26),step(.30,d)*step(d,.33));',
    }),
    0.05,
    0.0,
    0,
    all,
  ).scale.z = 0.62;
  const st = new T.Group();
  st.position.set(-0.56, 0, -0.2);
  all.add(st);
  add(cyl(0.135, 0.125, 0.035), wood, 0, 0.4, 0, st);
  for (let i = 0; i < 3; i++) {
    const a = i * 2.09 + 0.5;
    const l = add(cyl(0.014, 0.017, 0.4, 8), wood, Math.sin(a) * 0.085, 0.2, Math.cos(a) * 0.085, st);
    l.rotation.set(Math.cos(a) * -0.12, 0, Math.sin(a) * 0.12);
  }
  add(cyl(0.05, 0.042, 0.085), cream, 0.01, 0.46, 0, st);
  add(ring(0.026, 0.008), cream, -0.052, 0.465, 0, st);
  add(cyl(0.043, 0.043, 0.004), paint('#7a3f1c'), 0.01, 0.502, 0, st);
  const steam = [0].map((i) => {
    const q = new T.CatmullRomCurve3([0, 1, 2, 3, 4].map((k) => V(Math.sin(k * 1.9 + i * 2) * 0.014, k * 0.035, 0)));
    return add(new T.TubeGeometry(q, 16, 0.0045, 6), cream, -0.005 + i * 0.028, 0.53, 0, st);
  });
  // The body: boots, trousers, a rain coat that flares at the hem.
  const b = new T.Group();
  b.position.set(-0.17, 0, 0);
  b.rotation.y = 0.4;
  all.add(b);
  for (const a of [-1, 1]) {
    const f = new T.Group();
    f.position.set(a * 0.088, 0, 0.01);
    f.rotation.y = a * 0.16;
    b.add(f);
    add(ball(0.08), boot, 0, 0.066, 0.045, f).scale.set(0.86, 0.8, 1.32);
    add(cyl(0.06, 0.064, 0.13), boot, 0, 0.125, -0.005, f);
    add(ring(0.06, 0.012), sole, 0, 0.188, -0.005, f).rotation.x = Math.PI / 2;
    const s = add(cyl(0.074, 0.076, 0.026), sole, 0, 0.02, 0.04, f);
    s.scale.z = 1.44;
    add(cyl(0.05, 0.052, 0.24), jean, 0, 0.29, -0.005, f);
  }
  const top = new T.Group();
  b.add(top);
  const prof = [
    [0.02, 0.372],
    [0.226, 0.352],
    [0.238, 0.362],
    [0.226, 0.44],
    [0.196, 0.6],
    [0.172, 0.74],
    [0.16, 0.83],
    [0.138, 0.895],
    [0.09, 0.94],
    [0.02, 0.955],
  ];
  const rAt = (y) => {
    let i = 1;
    while (i < prof.length - 1 && prof[i][1] < y) {
      i++;
    }
    const [p, q] = [prof[i - 1], prof[i]];
    return lerp(p[0], q[0], clamp((y - p[1]) / (q[1] - p[1] || 1)));
  };
  const FL = 0.84;
  const front = (a, y, o = 0) => V(Math.sin(a) * (rAt(y) + o), y, Math.cos(a) * (rAt(y) + o) * FL);
  const cg = new T.LatheGeometry(new T.SplineCurve(prof.map((p) => new T.Vector2(...p))).getPoints(40), 44);
  add(cg, coat, 0, 0, 0, top).scale.z = FL;
  add(
    new T.TubeGeometry(new T.CatmullRomCurve3([0.375, 0.44, 0.55, 0.66, 0.77, 0.88].map((y) => front(0.0, y, 0.001))), 30, 0.0055, 6),
    seam,
    0,
    0,
    0,
    top,
  );
  for (const y of [0.47, 0.6, 0.73]) {
    const p = front(0.2, y, 0.004);
    const k = add(cyl(0.0175, 0.0175, 0.012, 16), jean, p.x, p.y, p.z, top);
    k.rotation.set(Math.PI / 2, 0, -0.2);
  }
  for (const a of [-0.72, 0.78]) {
    const p = front(a, 0.55, 0.002);
    const k = new T.Group();
    k.position.copy(p);
    k.rotation.set(-0.13, a, 0);
    top.add(k);
    add(box(0.1, 0.105, 0.018), coat, 0, -0.025, 0, k);
    add(box(0.108, 0.034, 0.026), seam, 0, 0.03, 0, k);
  }
  add(ring(0.231, 0.0065), seam, 0, 0.372, 0, top).rotation.x = Math.PI / 2;
  top.children.at(-1).scale.y = FL;
  // The same scarf as the goldfish wears.
  const sf = add(ring(0.098, 0.046), stripes('atan(O.y,O.x)*1.592'), 0, 0.945, 0.004, top);
  sf.rotation.x = Math.PI / 2 - 0.1;
  sf.scale.set(1.06, 0.96, 1);
  const tl = add(new T.CapsuleGeometry(0.034, 0.17, 6, 12), stripes('O.y*13.'), -0.052, 0.812, 0.148, top);
  tl.scale.z = 0.45;
  tl.rotation.set(-0.1, 0, -0.12);
  const t2 = add(new T.CapsuleGeometry(0.03, 0.11, 6, 12), stripes('O.y*13.'), 0.012, 0.842, 0.152, top);
  t2.scale.z = 0.45;
  t2.rotation.set(-0.14, 0, 0.22);
  // The head: round cheeks, a small chin.
  const h = new T.Group();
  h.position.set(0, 1.15, 0.012);
  top.add(h);
  const hg = new T.SphereGeometry(0.2, 48, 36);
  const hp = hg.attributes.position;
  for (let i = 0; i < hp.count; i++) {
    let x = hp.getX(i);
    let y = hp.getY(i);
    let z = hp.getZ(i);
    const lo = ramp(-y, 0.02, 0.2);
    const ck = Math.exp(-(((y + 0.055) / 0.07) ** 2));
    x *= 1 - 0.2 * lo + 0.05 * ck;
    z *= 1 - 0.1 * lo + 0.03 * ck;
    hp.setXYZ(i, x, y * 1.04, z);
  }
  hg.computeVertexNormals();
  add(hg, skin, 0, 0, 0, h);
  add(ball(0.0265, 16, 12), nose, 0, -0.022, 0.205, h).scale.set(1.18, 0.92, 0.86);
  const white = paint('#fffaf0', '#fff3e0', { glow: 'em=vec3(.16,.15,.13);' });
  const iris = paint('#4a2412', '#2a130b');
  const shine = paint('#fff', '#fff', { body: '', glow: 'em=vec3(1.2);' });
  const lidm = paint('#a5633c', '#8d5130');
  const hairm = paint('#33202f', '#1c1019', {
    body: 'c*=.55+.75*smoothstep(.15,.95,n.z*.7+n.y*.45);c+=vec3(.10,.055,.10)*smoothstep(.72,.98,n.y*.8+n.z*.35);',
  });
  const eyes = [-1, 1].map((a) => {
    const g = new T.Group();
    g.position.set(a * 0.074, 0.022, 0.172);
    g.rotation.y = a * 0.3;
    h.add(g);
    const e = new T.Group();
    e.scale.set(1, 1.22, 0.66);
    g.add(e);
    add(ball(0.044), white, 0, 0, 0, e);
    const p = new T.Group();
    e.add(p);
    add(ball(0.03), iris, 0, 0, 0.0215, p);
    add(ball(0.0095, 10, 8), shine, 0.0115, 0.0125, 0.051, p);
    add(ball(0.005, 8, 6), shine, -0.01, -0.011, 0.0505, p);
    const lid = new T.Group();
    e.add(lid);
    add(new T.SphereGeometry(0.0475, 24, 14, 0, Math.PI * 2, 0, 1.42), lidm, 0, 0, 0, lid);
    const lash = add(ring(0.0478, 0.003, Math.PI), dark, 0, 0.0065, 0, lid);
    lash.rotation.x = Math.PI / 2;
    const br = add(cap(0.0105, 0.052), hairm, a * 0.006, 0.098, 0.006, g);
    br.rotation.z = Math.PI / 2 + a * -0.2;
    return { p, lid, br, a };
  });
  // A mouth that really speaks: dark inside, teeth, a tongue; a smile between the words.
  const mo = new T.Group();
  mo.position.set(0, -0.094, 0.171);
  mo.rotation.x = 0.2;
  h.add(mo);
  add(
    new T.SphereGeometry(0.046, 26, 12, 0, Math.PI * 2, Math.PI * 0.44, Math.PI * 0.56),
    paint('#5a1512', '#451010', { body: '', side: T.DoubleSide }),
    0,
    0.012,
    0,
    mo,
  ).scale.set(1.12, 1.02, 0.5);
  const teeth = add(ball(0.03), white, 0, 0.009, 0.0075, mo);
  teeth.scale.set(1.18, 0.3, 0.55);
  const tongue = add(ball(0.026), paint('#ee6a5e', '#d9544a'), 0, -0.022, 0.0055, mo);
  tongue.scale.set(1.05, 0.5, 0.5);
  const sm = add(ring(0.056, 0.0062, 2.0), paint('#5a1512', '#451010', { body: '' }), 0, -0.036, 0.178, h);
  sm.rotation.set(0.16, 0, Math.PI + 0.57);
  // Curls, one by one.
  const curls = [];
  for (let i = 0; i < 210; i++) {
    const y = 1 - (2 * (i + 0.5)) / 210;
    const a = i * 2.39996;
    const q = Math.sqrt(1 - y * y);
    const d = V(Math.cos(a) * q, y, Math.sin(a) * q);
    const line = d.z > 0 ? lerp(-0.1, 0.71, ramp(d.z, 0, 0.6)) : lerp(-0.1, -0.42, ramp(-d.z, 0, 0.8));
    if (d.y < line) {
      continue;
    }
    const r = 0.04 + 0.02 * rnd(i, 3);
    const c = new T.IcosahedronGeometry(r, 3);
    c.applyMatrix4(
      new T.Matrix4().compose(
        d
          .clone()
          .multiplyScalar(0.198 + 0.026 * ramp(d.y, 0.1, 0.9) + 0.012 * rnd(i, 5))
          .add(V(0, 0.012, -0.012)),
        new T.Quaternion(),
        V(1, 0.92, 1),
      ),
    );
    curls.push(c);
  }
  add(merge(curls), hairm, 0, 0, 0, h);
  // Headphones over the curls.
  add(ring(0.262, 0.0165, Math.PI), dark, 0, 0.012, -0.006, h).scale.y = 1.05;
  add(ring(0.262, 0.0085, 1.5), red, 0, 0.028, 0.004, h).rotation.z = 0.82;
  for (const a of [-1, 1]) {
    const c = new T.Group();
    c.position.set(a * 0.214, -0.006, 0.002);
    c.rotation.z = Math.PI / 2;
    h.add(c);
    add(cyl(0.077, 0.077, 0.036), dark, 0, -a * 0.006, 0, c);
    add(cyl(0.066, 0.072, 0.046), red, 0, -a * 0.04, 0, c);
    add(cyl(0.036, 0.036, 0.052), gold, 0, -a * 0.042, 0, c);
  }
  // Two arms that bend at the elbow; a hand has a thumb and four fingers.
  const seg = (m, p, q) => {
    m.position.copy(p).lerp(q, 0.5);
    m.quaternion.setFromUnitVectors(UP, q.clone().sub(p).normalize());
  };
  const arm = (a, curl) => {
    const s = V(a * 0.15, 0.85, 0.0);
    const up = add(cap(0.056, 0.115), coat, 0, 0, 0, top);
    const lo = add(cap(0.05, 0.105), coat, 0, 0, 0, top);
    const cuff = add(cyl(0.057, 0.059, 0.04), seam, 0, 0, 0, top);
    const hd = new T.Group();
    top.add(hd);
    add(ball(0.043), hand, 0, 0.03, 0, hd).scale.set(0.98, 1.05, 0.62);
    for (let i = 0; i < 4; i++) {
      const f = new T.Group();
      f.position.set((i - 1.5) * 0.0195, 0.062, 0);
      f.rotation.set(curl, 0, (i - 1.5) * -0.1);
      hd.add(f);
      add(cap(0.0112, 0.03 + (i === 1 || i === 2 ? 0.008 : 0)), hand, 0, 0.02, 0, f);
    }
    const th = add(cap(0.0125, 0.03), hand, -a * 0.04, 0.036, 0.008, hd);
    th.rotation.z = a * 0.85;
    return (to, pole, aim) => {
      const d = to.clone().sub(s);
      const l = Math.min(d.length(), 0.338);
      const dir = d.normalize();
      const e = s
        .clone()
        .addScaledVector(dir, l / 2)
        .addScaledVector(pole.clone().addScaledVector(dir, -pole.dot(dir)).normalize(), Math.sqrt(Math.max(0.0001, 0.172 * 0.172 - (l * l) / 4)));
      const w = s.clone().addScaledVector(dir, l);
      seg(up, s, e);
      seg(lo, e, w);
      const k = w.clone().sub(e).normalize();
      cuff.position.copy(w).addScaledVector(k, -0.012);
      cuff.quaternion.setFromUnitVectors(UP, k);
      hd.position.copy(w);
      hd.rotation.set(...aim);
    };
  };
  const R = arm(1, 1.1);
  const Lh = arm(-1, 0.35);
  // The sheet with the lines, held by its edge.
  const page = new T.Group();
  top.add(page);
  const sg = new T.PlaneGeometry(0.25, 0.33, 10, 12);
  const sp = sg.attributes.position;
  for (let i = 0; i < sp.count; i++) {
    sp.setZ(i, 0.018 * Math.sin(sp.getX(i) * 13) + 0.35 * sp.getY(i) ** 2 * (sp.getY(i) > 0 ? 1 : 0.3));
  }
  sg.computeVertexNormals();
  add(
    sg,
    paint('#fffaf0', '#f7e6c4', {
      side: T.DoubleSide,
      body: 'float rw=floor(O.y*26.),ln=step(.34,fract(O.y*26.))*step(fract(O.y*26.),.72)*step(abs(O.y),.125)*step(-.090,O.x)*step(O.x,.02+.07*h1(vec2(rw,3.)))*step(.16,h1(vec2(rw,floor(O.x*46.))));c=mix(c,mix(vec3(.30,.20,.27),vec3(.20,.36,.78),step(rw,-1.)*step(-1.,rw)),ln*.86);',
    }),
    0,
    0,
    0,
    page,
  );
  for (const [x, y, z] of [[0.098, -0.128, 0.016]]) {
    const th = add(cap(0.0135, 0.04), hand, x, y, z, page);
    th.rotation.z = 0.95;
  }
  // The microphone: an old round one on a heavy foot, its cable runs over to the booth.
  const mic = new T.Group();
  mic.position.set(0.4, 0, 0.1);
  all.add(mic);
  add(cyl(0.105, 0.13, 0.034, 40), steel, 0, 0.026, 0, mic);
  add(cyl(0.055, 0.085, 0.022, 30), steel, 0, 0.052, 0, mic);
  add(cyl(0.0135, 0.0135, 0.86, 12), steel, 0, 0.48, 0, mic);
  add(cyl(0.021, 0.021, 0.055, 14), gold, 0, 0.6, 0, mic);
  const mh = new T.Group();
  mh.position.set(0, 1.01, 0);
  mh.rotation.z = 0.1;
  mic.add(mh);
  add(ring(0.105, 0.0105, Math.PI), steel, 0, 0, 0, mh).rotation.z = Math.PI;
  const mb = new T.Group();
  mh.add(mb);
  const mesh = paint('#e9e6ee', '#b9b6c8', { body: 'c*=.50+.56*smoothstep(.18,.42,abs(fract(O.y*34.)-.5))*(.72+.28*step(.22,fract(O.x*34.)));' });
  add(ball(0.086, 30, 22), mesh, 0, 0.004, 0, mb).scale.set(1, 1.1, 0.92);
  add(ring(0.0865, 0.0125), gold, 0, 0.004, 0, mb).rotation.x = Math.PI / 2;
  top.updateMatrix();
  add(ring(0.08, 0.008), steel, 0, 0.006, 0, mb).scale.set(1.05, 1.16, 1);
  for (const a of [-1, 1]) {
    add(cyl(0.018, 0.018, 0.022, 12), gold, a * 0.104, 0, 0, mh).rotation.z = Math.PI / 2;
  }
  const led = paint('#ff5a3c', '#ff5a3c', { un: { on: { value: 0 } }, glow: 'em=vec3(1.,.20,.08)*on*1.3;' });
  add(ball(0.0125, 10, 8), led, 0, 0.06, 0.12, mic);
  add(
    new T.TubeGeometry(
      new T.CatmullRomCurve3([
        V(0, 0.03, 0.06),
        V(0.06, 0.018, 0.2),
        V(0.2, 0.014, 0.24),
        V(0.32, 0.014, 0.12),
        V(0.46, 0.014, 0.1),
        V(0.8, 0.014, 0.16),
      ]),
      50,
      0.0095,
      8,
    ),
    dark,
    0,
    0,
    0,
    mic,
  );
  const waves = [0, 1, 2].map(() =>
    add(ring(0.115, 0.0125, 1.7), paint('#ffcf52', '#f5a623', { glow: 'em=vec3(1.,.62,.18)*.32;' }), 0.475, 1.02, 0.1, all),
  );
  let say = 0;
  let look = [0, 0];
  let smile = 0;
  // t: seconds. to: where the pointer is, seen from the face (-1..1). near: 0..1. wave: 0..1 while the hand greets.
  return (t, dt, to, near, wave) => {
    // Speech comes in phrases: syllables, then a breath.
    const ph = (t % 4.6) / 4.6;
    const talk = ph < 0.8 && wave < 0.05 ? 1 : 0;
    const want = talk * clamp(0.28 + 0.55 * Math.sin(t * 11.3) * Math.sin(t * 3.1 + 1) + 0.42 * Math.sin(t * 7.7 + 0.6));
    const k = 1 - Math.exp(-dt * 22);
    say = calm ? 0.55 : say + (want - say) * k;
    smile += ((talk && near < 0.5 ? 0 : 1) - smile) * (1 - Math.exp(-dt * 7));
    const open = say > 0.1;
    mo.visible = open;
    sm.visible = !open;
    mo.scale.set(1.05 - 0.25 * say + 0.12 * smile, 0.3 + 0.85 * say, 1);
    sm.scale.setScalar(1 + 0.12 * smile);
    // The eyes go along the lines; they come to you when the pointer is close, or when greeted.
    const u = Math.max(near, wave);
    const line = (t * 0.42) % 1;
    const ex = lerp(lerp(0.1, 0.55, line), to[0] * 0.55, u);
    const ey = lerp(-0.42, to[1] * 0.45, u);
    const q = 1 - Math.exp(-dt * (calm ? 1e3 : 9));
    look[0] += (ex - look[0]) * q;
    look[1] += (ey - look[1]) * q;
    const blink = !calm && (t % 3.9 < 0.12 || t % 9.1 < 0.12);
    for (const e of eyes) {
      e.p.rotation.set(-look[1] * 0.9, look[0] * 0.9, 0);
      e.lid.rotation.x = blink ? 0.95 : lerp(-1.02, -1.1, u) - look[1] * 0.16;
      e.br.position.y = 0.088 + 0.01 * say + 0.012 * u;
      e.br.rotation.z = Math.PI / 2 + (e.a > 0 ? -1 : 1) * -(-0.05 - 0.12 * say);
    }
    const n = calm ? 0 : 1;
    h.rotation.set(
      0.07 - 0.05 * say - look[1] * 0.1 + n * 0.03 * Math.sin(t * 2.3),
      0.02 + look[0] * 0.22 + n * 0.05 * Math.sin(t * 0.8),
      n * 0.045 * Math.sin(t * 1.25) - 0.05 - 0.06 * wave,
    );
    h.position.y = 1.15 + n * 0.004 * Math.sin(t * 4.6);
    top.rotation.set(0, n * 0.035 * Math.sin(t * 0.8), n * 0.014 * Math.sin(t * 1.25));
    top.position.y = n * 0.004 * Math.sin(t * 2.2);
    // One hand holds the sheet, the other keeps the headphones close; it waves when greeted.
    const sw = n * 0.012 * Math.sin(t * 1.7);
    const hr = V(0.205, 0.735 + sw, 0.265);
    R(hr, V(0.75, -0.75, -0.15), [-0.35, -0.3, -0.55]);
    page.position.set(0.15, 0.85 + sw, 0.318);
    page.rotation.set(-0.24 + n * 0.03 * Math.sin(t * 1.7), -0.1, -0.07 + n * 0.025 * Math.sin(t * 1.1));
    const a = V(-0.262, 1.062, 0.05);
    const w = V(-0.33, 1.11, 0.15);
    const s = Math.sin(t * 12) * wave;
    a.lerp(w, wave);
    a.x += s * 0.035;
    Lh(a, V(-1, -0.35, 0.1), [lerp(-0.1, -0.05, wave), lerp(1.25, 0.1, wave), lerp(-0.25, 0.18, wave) + s * 0.3]);
    mb.rotation.y = n * 0.05 * Math.sin(t);
    led.uniforms.on.value = talk ? 1 : 0.15;
    waves.forEach((o, i) => {
      const v = calm ? 0.2 + i * 0.28 : (t * 0.62 + i / 3) % 1;
      o.scale.setScalar(0.75 + v * 1.25);
      o.rotation.z = -0.85;
      o.visible = calm || (talk > 0 && v > 0.04 && v < 0.92);
    });
    steam.forEach((o, i) => {
      o.scale.y = 1 + 0.16 * Math.sin(t * 1.6 + i * 2);
      o.position.x = -0.005 + i * 0.028 + n * 0.006 * Math.sin(t * 1.3 + i * 2);
    });
  };
}
