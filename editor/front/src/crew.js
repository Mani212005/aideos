// File Description: what is inside the cafe: six rooms with somebody at work in each, the goldfish who carries the idea, and the slip of paper it is written on.
// Inputs and outputs: the painter and helpers of the cafe -> meshes in the scene and one update per frame
// Used by: editor/front/src/opening.js.
import { T, lerp, clamp, rnd, calm } from './kit.js';
// A point in the scene.
const V = (x, y, z = 0) => new T.Vector3(x, y, z);
// Left, right, floor, ceiling of each room, in the order the work is handed on.
const ROOMS = [
  [0.92, 2.35, 0.46, 1.72],
  [2.45, 3.75, 0.46, 1.72],
  [3.85, 5.28, 0.46, 1.72],
  [3.15, 5.28, 1.84, 3.1],
  [0.92, 3.05, 1.84, 3.1],
  [2.1, 4.1, 3.26, 4.7],
];
// Where the lamp of each room hangs.
export const LAMPS = ROOMS.map(([a, b, , d], i) => [(a + b) / 2, i === 5 ? 4.05 : d - 0.28]);
const YL = '#ffd9a0';
const SKIN = ['#f3c9a0', '#a9683f', '#f0b98c', '#7d4a30', '#e8b184', '#c98a5c'];
const HAIR = ['#2a1a22', '#1b1420', '#b5482a', '#17121c', '#e0b25a', '#3a2430'];
const COAT = ['#2f7fe0', '#f6bd2f', '#2f9a78', '#e5432f', '#7a56c8', '#f1e6cf'];
// Furnish the house: returns the lamps, the goldfish, the slip and the moves of everybody inside.
export function crew({ sc, top, paint, add, box, pics, screen }) {
  const cap = (r, l) => new T.CapsuleGeometry(r, l, 4, 12);
  const ball = (r, a = 18, b = 14) => new T.SphereGeometry(r, a, b);
  const cyl = (a, b, h, n = 14) => new T.CylinderGeometry(a, b, h, n);
  const dark = paint('#1a1018', '#1a1018');
  const wood = paint('#c98a3c', '#8a4a22');
  const iron = paint('#4a4658', '#2a2836');
  const paper = paint('#fff3da', '#f1dcb4');
  const pic = (t, w, h, x, y, z, p = sc) =>
    add(
      new T.PlaneGeometry(w, h),
      paint('#000', '#000', { side: T.DoubleSide, un: { mp: { value: t } }, glow: 'em=texture(mp,u).rgb*.80;' }),
      x,
      y,
      z,
      p,
    );
  // Walls, floors and what holds them apart.
  const wall = ['#c4744a', '#3f8f92', '#d9a446', '#75507f', '#b84f45', '#4a78a8'];
  ROOMS.forEach(([a, b, c, d], i) => {
    if (i < 5) {
      add(
        new T.PlaneGeometry(b - a + 0.12, d - c + 0.12),
        paint(wall[i], wall[i], { body: 'c*=.86+.22*step(.5,fract(P.x*4.5));' }),
        (a + b) / 2,
        (c + d) / 2,
        -1.55,
      );
    }
  });
  {
    const s = new T.Shape(
      [
        [-2.2, 0],
        [2.2, 0],
        [0, 1.85],
      ].map((a) => new T.Vector2(...a)),
    );
    add(new T.ShapeGeometry(s), paint(wall[5], '#34598a'), 3.1, 3.2, -1.55);
  }
  for (const y of [1.77, 3.17]) {
    add(box(4.52, 0.1, 1.6), wood, 3.1, y, -0.8);
  }
  for (const x of [2.4, 3.8]) {
    add(box(0.09, 1.3, 1.56), wood, x, 1.09, -0.8);
  }
  add(box(0.09, 1.32, 1.56), wood, 3.1, 2.46, -0.8);
  for (const x of [0.86, 5.34]) {
    add(box(0.05, 2.7, 1.56), wood, x, 1.8, -0.8);
  }
  // A lamp hangs in every room.
  const lamps = [];
  const shade = paint('#e5432f', '#a92a22', { side: T.DoubleSide });
  ROOMS.forEach((q, i) => {
    const [x, y] = LAMPS[i];
    const g = new T.Group();
    sc.add(g);
    add(cyl(0.05, 0.13, 0.1), shade, x, y + 0.1, -0.62, g);
    add(cyl(0.008, 0.008, 0.9, 5), dark, x, y + 0.57, -0.62, g);
    const m = paint(YL, YL, { un: { on: { value: 0 } }, body: '', glow: 'em=vec3(1.,.78,.42)*on*2.1;' });
    add(ball(0.045, 10, 8), m, x, y + 0.035, -0.62, g);
    lamps.push({ g, m });
  });
  // One of the crew: round, plain, busy.
  const who = (i, x, z, s = 1, turn = 0, y = ROOMS[i][2], into = sc) => {
    const g = new T.Group();
    g.position.set(x, y, z);
    g.scale.setScalar(s);
    g.rotation.y = turn;
    into.add(g);
    const coat = paint(COAT[i], COAT[i]);
    const skin = paint(SKIN[i], SKIN[i]);
    add(cap(0.145, 0.2), coat, 0, 0.27, 0, g);
    for (const a of [-1, 1]) {
      add(cap(0.05, 0.06), dark, a * 0.07, 0.05, 0, g);
    }
    const h = new T.Group();
    h.position.y = 0.66;
    g.add(h);
    add(ball(0.155), skin, 0, 0, 0, h);
    const hr = add(new T.SphereGeometry(0.17, 18, 12, 0, 7, 0, 1.45), paint(HAIR[i], HAIR[i]), 0, 0.02, -0.015, h);
    hr.rotation.x = -0.32;
    for (const a of [-1, 1]) {
      const e = add(ball(0.021, 8, 8), dark, a * 0.055, -0.005, 0.148, h);
      e.scale.y = 1.4;
    }
    add(ball(0.02, 8, 8), skin, 0, -0.035, 0.16, h);
    const arm = (a) => {
      const q = new T.Group();
      q.position.set(a * 0.145, 0.4, 0.03);
      g.add(q);
      add(cap(0.042, 0.17), coat, 0, -0.1, 0, q);
      add(ball(0.048, 10, 8), skin, 0, -0.235, 0, q);
      return q;
    };
    return { g, h, L: arm(-1), R: arm(1) };
  };
  const W = [];
  let desk3;
  // Words: a typewriter and a sheet that grows.
  {
    const w = who(0, 1.52, -0.62, 1, 0.25);
    add(box(0.62, 0.05, 0.36), wood, 1.86, 0.86, -0.42);
    for (const x of [1.6, 2.12]) {
      add(box(0.05, 0.38, 0.3), wood, x, 0.66, -0.42);
    }
    add(box(0.28, 0.12, 0.2), iron, 1.86, 0.95, -0.4);
    add(cyl(0.035, 0.035, 0.34, 10), dark, 1.86, 1.04, -0.46).rotation.z = Math.PI / 2;
    const sh = add(
      new T.PlaneGeometry(0.2, 0.3),
      paint('#fff3da', '#f3e2bd', {
        side: T.DoubleSide,
        body: 'float ln=step(.5,fract(O.y*22.))*step(abs(O.x),.075)*step(.22,h1(vec2(floor(O.y*22.),floor(O.x*34.))));c*=1.-.72*ln;',
      }),
      1.86,
      1.17,
      -0.47,
    );
    W.push((t) => {
      w.L.rotation.set(-1.25 + 0.16 * Math.sin(t * 15), 0, 0.5);
      w.R.rotation.set(-1.25 + 0.16 * Math.sin(t * 15 + 2.4), 0, 0.5);
      w.h.rotation.set(0.18, 0.5 + 0.05 * Math.sin(t * 2), 0);
      sh.position.y = 1.12 + 0.09 * ((t * 0.4) % 1);
    });
  }
  // Voice: somebody speaks into a round microphone; rings leave it.
  {
    const w = who(1, 2.86, -0.55, 1, 0.55);
    add(cyl(0.013, 0.013, 0.62, 6), iron, 3.24, 0.77, -0.42);
    add(cyl(0.12, 0.13, 0.03), iron, 3.24, 0.475, -0.42);
    add(ball(0.085), paint('#d8d4dc', '#8d889a', { body: 'c*=.6+.6*step(.4,fract(O.y*40.))*step(.4,fract(O.x*40.));' }), 3.24, 1.13, -0.42);
    for (const a of [-1, 1]) {
      add(cyl(0.05, 0.05, 0.04, 12), paint('#e5432f'), a * 0.16, 0.0, 0, w.h).rotation.z = Math.PI / 2;
    }
    add(new T.TorusGeometry(0.17, 0.016, 6, 20, Math.PI), dark, 0, 0.01, 0, w.h);
    const m = add(ball(0.032, 10, 8), paint('#7a2018'), 0, -0.082, 0.137, w.h);
    const rg = [0, 1, 2].map(() =>
      add(new T.TorusGeometry(0.12, 0.011, 6, 28, 2.1), paint('#ffd36a', '#ffb53a', { glow: 'em=vec3(1.,.62,.18)*.55;' }), 3.3, 1.13, -0.4),
    );
    W.push((t, k) => {
      m.scale.y = 0.5 + 0.9 * Math.abs(Math.sin(t * 7) * Math.sin(t * 2.3));
      w.h.rotation.set(0, 0.12 * Math.sin(t * 1.7), 0.06 * Math.sin(t * 3));
      w.L.rotation.set(-0.5, 0, -0.2);
      w.R.rotation.set(-0.9 + 0.25 * Math.sin(t * 2.6), 0, 0.5);
      rg.forEach((o, i) => {
        const u = (t * 0.55 + i / 3) % 1;
        o.scale.setScalar(0.7 + u * 1.7);
        o.rotation.z = -1.05;
        o.visible = k > 0.3 && u > 0.05 && u < 0.93;
      });
    });
  }
  // Pictures: a real scene of the example film on the easel, brush in hand.
  {
    const w = who(2, 4.1, -0.5, 1, 0.75);
    for (const a of [-1, 1]) {
      add(box(0.035, 0.86, 0.035), wood, 4.72 + a * 0.2, 0.86, -0.62).rotation.z = a * -0.14;
    }
    const p = pic(pics[0], 0.66, 0.495, 4.72, 1.1, -0.55);
    add(box(0.72, 0.55, 0.03), wood, 4.72, 1.1, -0.58);
    add(cyl(0.012, 0.012, 0.26, 6), wood, 0, -0.33, 0.02, w.R);
    add(ball(0.03, 8, 8), paint('#f6bd2f', '#f6bd2f', { glow: 'em=ca*.3;' }), 0, -0.46, 0.02, w.R);
    W.push((t) => {
      w.R.rotation.set(-1.45 + 0.22 * Math.sin(t * 3.1), 0, 0.45 + 0.2 * Math.sin(t * 2.2));
      w.L.rotation.set(-0.3, 0, -0.15);
      w.h.rotation.set(0, 0.25 + 0.08 * Math.sin(t * 1.1), 0);
      p.material.uniforms.mp.value = pics[calm ? 0 : Math.floor(t / 2.4) % 3];
    });
  }
  // Movement: the Studio itself, big, with somebody at the desk beside it.
  {
    const w = (desk3 = who(3, 3.52, -0.6, 1, 0.5));
    add(box(1.42, 0.06, 0.42), wood, screen.x, screen.y - screen.w * 0.3125 - 0.1, screen.z + 0.05);
    for (const a of [-0.6, 0.6]) {
      add(box(0.05, 0.42, 0.3), wood, screen.x + a, 1.98, screen.z + 0.02);
    }
    W.push((t) => {
      w.L.rotation.set(-0.3, 0, -0.15);
      w.R.rotation.set(-1.35 + 0.12 * Math.sin(t * 2.2), 0, 0.55 + 0.35 * Math.sin(t * 1.3));
      w.h.rotation.set(0, 0.35 + 0.12 * Math.sin(t * 1.3), 0);
    });
  }
  // Sound: a drum, a cymbal, a beat you can see.
  {
    const w = who(4, 1.98, -0.92, 1);
    const d = add(cyl(0.23, 0.23, 0.24, 22), paint('#e5432f', '#b52d24'), 1.8, 2.13, -0.5);
    add(cyl(0.215, 0.215, 0.02, 22), paper, 1.8, 2.26, -0.5);
    for (const y of [2.02, 2.24]) {
      add(new T.TorusGeometry(0.232, 0.014, 6, 28), paint('#f6bd2f'), 1.8, y, -0.5).rotation.x = Math.PI / 2;
    }
    add(cyl(0.01, 0.01, 0.62, 5), iron, 2.42, 2.15, -0.55);
    const cy = add(cyl(0.19, 0.2, 0.014, 22), paint('#ffce4a', '#d99a24'), 2.42, 2.47, -0.55);
    const notes = [0, 1, 2, 3].map(() => {
      const g = new T.Group();
      sc.add(g);
      const m = paint('#ffe9b8', '#ffd36a', { glow: 'em=vec3(1.,.72,.3)*.5;' });
      add(ball(0.042, 10, 8), m, 0, 0, 0, g).scale.set(1.25, 0.9, 0.6);
      add(box(0.014, 0.17, 0.014), m, 0.045, 0.085, 0, g);
      add(box(0.06, 0.03, 0.014), m, 0.07, 0.16, 0, g);
      return g;
    });
    for (const a of [w.L, w.R]) {
      add(cyl(0.009, 0.009, 0.24, 5), wood, 0, -0.33, 0.02, a);
    }
    W.push((t, k) => {
      const b = t * 6.2;
      w.L.rotation.set(-1.15 - 0.38 * Math.max(0, Math.sin(b)), 0, 0.1);
      w.R.rotation.set(-1.15 - 0.38 * Math.max(0, Math.sin(b + Math.PI)), 0, 0.28);
      w.h.rotation.set(0.06 * Math.sin(b), 0, 0.07 * Math.sin(b * 0.5));
      cy.rotation.set(0.1 * Math.sin(b), 0, 0.1 * Math.cos(b * 0.5));
      d.scale.y = 1 + 0.03 * Math.sin(b * 2);
      notes.forEach((g, i) => {
        const u = (t * 0.28 + i / 4) % 1;
        g.visible = k > 0.3 && !calm;
        g.position.set(1.35 + i * 0.42 + 0.05 * Math.sin(t * 2 + i), 2.42 + u * 0.42, -0.35);
        g.scale.setScalar(Math.sin(u * Math.PI) * 1.1 + 0.01);
      });
    });
  }
  // Check: a strip of the film under a big glass.
  {
    const w = who(5, 2.72, -0.52, 1, 0.5);
    for (let i = 0; i < 3; i++) {
      pic(pics[i], 0.33, 0.25, 3.08 + i * 0.36, 3.7, -0.72);
    }
    add(box(1.16, 0.36, 0.02), dark, 3.44, 3.7, -0.745);
    const gl = new T.Group();
    w.R.add(gl);
    gl.position.set(0, -0.27, 0.02);
    add(cyl(0.016, 0.016, 0.18, 6), wood, 0, -0.05, 0, gl);
    add(new T.TorusGeometry(0.12, 0.02, 8, 26), paint('#f6bd2f', '#d99a24'), 0, -0.24, 0, gl).rotation.y = 0;
    W.push((t) => {
      w.R.rotation.set(-1.35, 0, 0.75 + 0.22 * Math.sin(t * 1.2));
      w.L.rotation.set(-0.25, 0, -0.2);
      w.h.rotation.set(0, 0.35 + 0.18 * Math.sin(t * 1.2), 0);
    });
  }
  // The goldfish. Round, big eyes, a scarf cut from the awning.
  const fish = new T.Group();
  top.add(fish);
  const bodyG = new T.Group();
  fish.add(bodyG);
  const or = '#ff9a35';
  const od = '#f2571c';
  const own = 'em=mix(ca,vec3(1.,.42,.10),.5)*(.34+home*.55);';
  const ob = paint(or, od, {
    body: 'c=mix(c,vec3(1.,.80,.52),smoothstep(.02,-.30,O.y+.10*(w-.5)));c=mix(c,vec3(1.,.36,.26),.75*(1.-smoothstep(.05,.10,length(vec2(O.x-.31,O.y+.09)))));c*=1.-.16*smoothstep(.62,.9,sin(O.x*34.+cos(O.y*30.))*.5+.5)*smoothstep(.02,-.12,O.x);',
    glow: own,
  });
  const bd = ball(0.5, 30, 22);
  {
    const p = bd.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const k = x < 0 ? 1 - 0.55 * Math.pow(-x * 2, 1.7) : 1;
      p.setXYZ(i, x * 0.96, p.getY(i) * 0.86 * k, p.getZ(i) * 0.74 * k);
    }
    bd.computeVertexNormals();
  }
  add(bd, ob, 0, 0, 0, bodyG);
  const fin = (pts) => {
    const s = new T.Shape();
    s.moveTo(...pts[0]);
    for (let i = 1; i < pts.length; i += 2) {
      s.quadraticCurveTo(...pts[i], ...pts[i + 1]);
    }
    return new T.ShapeGeometry(s, 10);
  };
  const fm = paint('#ffb45c', '#f2571c', { side: T.DoubleSide, body: 'c*=.80+.34*smoothstep(.25,.7,sin(atan(O.y,O.x+.02)*26.)*.5+.5);', glow: own });
  const tail = new T.Group();
  tail.position.set(-0.4, 0, 0);
  bodyG.add(tail);
  const tg = fin([
    [0, 0.05],
    [-0.16, 0.44],
    [-0.52, 0.5],
    [-0.62, 0.26],
    [-0.38, 0.05],
    [-0.36, 0],
    [-0.38, -0.05],
    [-0.62, -0.26],
    [-0.52, -0.5],
    [-0.16, -0.44],
    [0, -0.05],
    [0.02, 0],
    [0, 0.05],
  ]);
  const tb = Float32Array.from(tg.attributes.position.array);
  add(tg, fm, 0, 0, 0, tail);
  add(
    fin([
      [0.16, 0.38],
      [0.1, 0.74],
      [-0.16, 0.68],
      [-0.2, 0.5],
      [-0.3, 0.28],
      [-0.05, 0.36],
      [0.16, 0.38],
    ]),
    fm,
    0,
    0,
    0,
    bodyG,
  );
  const pf = [-1, 1].map((a) => {
    const g = new T.Group();
    g.position.set(0.05, -0.14, a * 0.33);
    bodyG.add(g);
    add(
      fin([
        [0, 0.07],
        [-0.2, 0.08],
        [-0.3, -0.1],
        [-0.24, -0.22],
        [-0.06, -0.14],
        [0, -0.08],
        [0, 0.07],
      ]),
      fm,
      0,
      0,
      0,
      g,
    );
    return g;
  });
  const eyes = [-1, 1].map((a) => {
    const g = new T.Group();
    g.position.set(0.272, 0.115, a * 0.25);
    g.rotation.y = -a * 0.7;
    bodyG.add(g);
    add(ball(0.166, 20, 16), paint('#fffaf0', '#fffaf0', { body: '', glow: 'em=vec3(.42,.40,.36);' }), 0, 0, 0, g);
    const p = new T.Group();
    g.add(p);
    const pu = add(ball(0.1, 16, 12), paint('#170d14', '#170d14', { body: '' }), 0.082, 0, 0, p);
    add(ball(0.032, 10, 8), paint('#fff', '#fff', { body: '', glow: 'em=vec3(1.1);' }), 0.16, 0.048, 0.02 * a, p);
    const lid = new T.Group();
    g.add(lid);
    add(new T.SphereGeometry(0.176, 20, 10, 0, 7, 0, 1.25), ob, 0, 0, 0, lid);
    const br = new T.Group();
    br.position.set(0.075, 0.215, 0);
    g.add(br);
    const bm = add(cap(0.024, 0.13), dark, 0, 0, 0, br);
    bm.rotation.x = Math.PI / 2;
    return { g, p, pu, lid, br, a };
  });
  const lip = paint('#5b1410', '#5b1410', { body: '' });
  const mouth = new T.Group();
  mouth.position.set(0.448, -0.085, 0);
  bodyG.add(mouth);
  const sm = add(new T.TorusGeometry(0.098, 0.018, 8, 22, 2.5), lip, 0, 0, 0, mouth);
  sm.rotation.set(0, Math.PI / 2, 0);
  sm.rotation.order = 'YXZ';
  sm.rotation.z = Math.PI + 0.32;
  add(box(0.03, 0.045, 0.045), paint('#fffaf0', '#fffaf0', { body: '', glow: 'em=vec3(.4);' }), 0.012, -0.078, 0.035, mouth);
  const oh = add(new T.TorusGeometry(0.045, 0.02, 8, 18), lip, 0.452, -0.115, 0, bodyG);
  oh.rotation.y = Math.PI / 2;
  const sf = add(
    new T.TorusGeometry(0.4, 0.052, 10, 40),
    paint('#fff1da', '#fff1da', {
      body: 'c=mix(c,vec3(.80,.10,.07),step(.5,fract(atan(O.y,O.x)*2.546)));',
      glow: 'em=mix(vec3(1.,.93,.80),vec3(.85,.10,.06),step(.5,fract(atan(O.y,O.x)*2.546)))*.36;',
    }),
    0.045,
    -0.015,
    0,
    bodyG,
  );
  sf.rotation.y = Math.PI / 2;
  sf.scale.set(0.9, 1.03, 1);
  // A baton for when he conducts.
  const stick = new T.Group();
  stick.position.set(0.3, -0.16, 0.4);
  bodyG.add(stick);
  {
    const m = paint('#fff3da', '#f1dcb4', { glow: 'em=vec3(.35,.32,.25);' });
    const b = add(cyl(0.01, 0.018, 0.62, 8), m, 0.16, 0.24, 0, stick);
    b.rotation.z = -0.55;
    add(ball(0.04, 10, 8), dark, -0.01, -0.03, 0, stick);
  }
  // His bowl, on the window sill.
  const bowl = new T.Group();
  const glass = new T.ShaderMaterial({
    glslVersion: T.GLSL3,
    transparent: true,
    depthWrite: false,
    vertexShader:
      'out vec3 n,o;void main(){o=position;n=normalize(normalMatrix*normal);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: `precision highp float;
in vec3 n,o;
layout(location=0)out vec4 o0;
layout(location=1)out vec4 o1;
void main(){
float e=pow(1.-abs(normalize(n).z),2.2);
float w=step(o.y,.30+.012*sin(o.x*22.));
vec3 c=mix(vec3(.30,.44,.60),vec3(.10,.42,.62),w);
float hl=smoothstep(.12,.05,length((o.xy-vec2(-.30,.10))*vec2(1.9,.7)));
o0=vec4(c+hl,clamp(e*.95+w*.10+hl*.6,0.,1.));
o1=vec4(0.);
}`,
  });
  const gb = add(new T.SphereGeometry(0.5, 28, 20, 0, 7, 0.52, 2.62), glass, 0, 0, 0, bowl);
  gb.renderOrder = 6;
  const rm = add(new T.TorusGeometry(0.25, 0.022, 8, 30), paint('#dff3ff', '#9fd0e8', { glow: 'em=vec3(.25,.32,.36);' }), 0, 0.434, 0, bowl);
  rm.rotation.x = Math.PI / 2;
  // His bubble: it swells and sinks as he breathes, and lets small ones go.
  const air = new T.Group();
  top.add(air);
  const film = new T.ShaderMaterial({
    glslVersion: T.GLSL3,
    transparent: true,
    depthWrite: false,
    uniforms: { o: { value: 0 }, time: { value: 0 }, wob: { value: 0 }, day: { value: 0 } },
    vertexShader:
      'uniform float time,wob;out vec3 n,o3;void main(){vec3 q=position;q*=1.+wob*(.016*sin(q.y*4.+time*2.1)+.013*sin(q.x*4.6-time*1.7));o3=position;n=normalize(normalMatrix*normal);gl_Position=projectionMatrix*modelViewMatrix*vec4(q,1.);}',
    fragmentShader: `precision highp float;
in vec3 n,o3;
uniform float o,time,day;
layout(location=0)out vec4 o0;
layout(location=1)out vec4 o1;
void main(){
vec3 N=normalize(n);
float e=1.-abs(N.z),r=pow(e,2.6),l=smoothstep(.86,.93,e);
vec3 ir=.62+.38*cos(6.283*(e*1.5+o3.y*.7+time*.05+vec3(0.,.33,.67)));
vec2 h=N.xy-vec2(-.46,.52);
float hl=smoothstep(.21,.10,length(mat2(.72,.69,-.69,.72)*h*vec2(1.,2.1)))+.7*smoothstep(.09,.04,length(N.xy-vec2(.55,-.52)));
vec3 c=mix(ir,vec3(1.,1.,.97),l*.75)+hl;
c=mix(c,c*c*vec3(.16,.26,.52)+hl*.8,day);
o0=vec4(c,clamp(r*.62+l*.55+hl*.85+.035,0.,1.)*o);
o1=vec4(0.);
}`,
  });
  const big = add(new T.SphereGeometry(1, 40, 28), film, 0, 0, 0, air);
  big.renderOrder = 7;
  const tiny = Array.from({ length: 6 }, () => {
    const m = add(new T.SphereGeometry(1, 16, 12), film, 0, 0, 0, air);
    m.renderOrder = 7;
    return m;
  });
  let bub = 0;
  let cheer = 0;
  let shock = 0;
  // The slip of paper: the idea, and a stamp from every room.
  const C = document.createElement('canvas');
  C.width = 768;
  C.height = 432;
  const cx = C.getContext('2d');
  const st = new T.CanvasTexture(C);
  st.colorSpace = T.SRGBColorSpace;
  st.anisotropy = 8;
  const slip = pic(st, 1, 0.5625, 0, 0, 0, top);
  slip.material.side = T.DoubleSide;
  let drawn = '';
  const write = (text, n) => {
    const k = text + n;
    if (k === drawn) {
      return;
    }
    drawn = k;
    cx.fillStyle = '#fff6e0';
    cx.fillRect(0, 0, 768, 432);
    cx.strokeStyle = '#d9b98a';
    cx.lineWidth = 10;
    cx.strokeRect(5, 5, 758, 422);
    cx.fillStyle = '#2a1a28';
    cx.textAlign = 'center';
    cx.textBaseline = 'middle';
    let fs = 112;
    const wrap = () => {
      cx.font = `400 ${fs}px G`;
      const o = [''];
      for (const w of text.split(/\s+/)) {
        const a = (o[o.length - 1] + ' ' + w).trim();
        if (cx.measureText(a).width > 690 && o[o.length - 1]) {
          o.push(w);
        } else {
          o[o.length - 1] = a;
        }
      }
      return o;
    };
    let l = wrap();
    while ((l.length > 2 || l.some((x) => cx.measureText(x).width > 700)) && fs > 34) {
      fs -= 4;
      l = wrap();
    }
    l.forEach((x, i) => cx.fillText(x, 384, 138 + (i - (l.length - 1) / 2) * fs * 0.92));
    for (let i = 0; i < 6; i++) {
      const x = 94 + i * 116;
      const y = 338;
      cx.save();
      cx.translate(x, y);
      cx.rotate((rnd(i, 4) - 0.5) * 0.5);
      cx.lineWidth = 6;
      if (i < n) {
        cx.fillStyle = cx.strokeStyle = ['#2f7fe0', '#e0a010', '#2f9a78', '#e5432f', '#7a56c8', '#2a1a28'][i];
        cx.beginPath();
        cx.arc(0, 0, 44, 0, 7);
        cx.fill();
        cx.strokeStyle = '#fff6e0';
        cx.lineWidth = 11;
        cx.lineCap = 'round';
        cx.beginPath();
        cx.moveTo(-18, 2);
        cx.lineTo(-5, 16);
        cx.lineTo(20, -15);
        cx.stroke();
      } else {
        cx.strokeStyle = '#d9b98a';
        cx.setLineDash([12, 10]);
        cx.beginPath();
        cx.arc(0, 0, 42, 0, 7);
        cx.stroke();
      }
      cx.restore();
    }
    st.needsUpdate = true;
  };
  // The way through the house, and the thread of light he leaves.
  const way = new T.CatmullRomCurve3(
    ROOMS.map((_, i) => V([1.8, 3.1, 4.52, 4.34, 2.05, 3.1][i], [1.47, 1.46, 1.47, 2.9, 2.88, 4.1][i], 0.22)),
    false,
    'catmullrom',
    0.35,
  );
  const TK = { value: 0 };
  const trail = add(
    new T.TubeGeometry(new T.CatmullRomCurve3(way.getPoints(90).map((p) => p.setZ(0.12))), 220, 0.017, 6),
    paint('#ffc860', '#ffc860', { un: { tk: TK }, body: 'if(u.x>tk)discard;', glow: 'em=vec3(1.,.66,.22)*(1.1+1.6*smoothstep(.08,0.,tk-u.x));' }),
    0,
    0,
    0,
    top,
  );
  const vel = V(0, 0);
  const old = V(0, 0);
  let yaw = -0.5;
  let init = false;
  const kept = V(0, 0);
  let keptS = 1;
  return {
    fish,
    air,
    day: film.uniforms.day,
    // Back into the opening, to the spot he left.
    leave() {
      kept.copy(fish.position);
      keptS = fish.scale.x;
    },
    back() {
      top.add(fish, air);
      if (kept.lengthSq()) {
        fish.position.copy(kept);
        fish.scale.setScalar(keptS);
      }
    },
    bowl,
    slip,
    write,
    way,
    W,
    who,
    lamps,
    away(k) {
      lamps[3].g.position.y = k * 0.75;
      desk3.g.position.x = 3.52 - k * 0.75;
    },
    TK,
    trail,
    bodyG,
    // Where he wants to be, how big, what he looks at; he swims there himself.
    swim(to, size, look, t, dt, { turn = null, held = 0, quick = 4, bubble = 1, feel = 'curious', baton = false } = {}) {
      stick.visible = baton;
      stick.rotation.z = calm ? -0.5 : -0.5 + 0.45 * Math.sin(t * 5.2);
      if (!init || calm || fish.position.distanceTo(to) > 20) {
        fish.position.copy(to);
        init = true;
      }
      const s0n = fish.scale.x === 1;
      old.copy(fish.position);
      const k = 1 - Math.exp(-dt * quick);
      fish.position.lerp(to, k);
      vel.lerp(old.sub(fish.position).multiplyScalar(-1 / Math.max(dt, 0.004)), 1 - Math.exp(-dt * 8));
      const sp = calm ? 0 : Math.min(vel.length(), 4);
      if (Math.abs(vel.x) > 0.35 && !calm) {
        yaw += ((vel.x > 0 ? -0.3 : -2.84) - yaw) * (1 - Math.exp(-dt * 6));
      } else {
        yaw += ((turn ?? (look > fish.position.x ? -0.62 : -2.52)) - yaw) * (1 - Math.exp(-dt * 3.2));
      }
      const s = fish.scale.x + (size - fish.scale.x) * (calm || s0n ? 1 : k);
      fish.scale.setScalar(s);
      bodyG.position.y = calm ? 0 : 0.05 * Math.sin(t * 2.1);
      bodyG.rotation.set(0, yaw + (calm ? 0 : Math.sin(t * (3 + sp * 3)) * 0.05 * (1 + sp * 0.4)), clamp(vel.y * 0.16, -0.4, 0.4));
      const f = calm ? 0 : t * (4.5 + sp * 2);
      {
        const p = tg.attributes.position;
        for (let i = 0; i < p.count; i++) {
          const x = tb[i * 3];
          p.setZ(i, Math.sin(f + x * 5) * -x * 0.42);
        }
        p.needsUpdate = true;
        tg.computeVertexNormals();
      }
      tail.rotation.y = calm ? 0.25 : Math.sin(f + 0.6) * 0.35;
      pf.forEach((g, i) => g.rotation.set((i ? -1 : 1) * -0.55, (i ? -1 : 1) * (0.45 + (calm ? 0 : 0.35 * Math.sin(t * 6 + i))), 0));
      const ez = 1 - Math.exp(-dt * 9);
      const bl = !calm && t % 3.7 < 0.13;
      cheer += ((feel === 'proud' ? 1 : 0) - cheer) * ez;
      shock += ((feel === 'caught' ? 1 : 0) - shock) * ez;
      eyes.forEach((e) => {
        const c = e.a > 0 ? 1 : 0;
        e.lid.rotation.z = bl ? -1.25 : lerp(lerp(0.66 - c * 0.2, 0.8 - c * 0.42, cheer), 1.15, shock);
        e.br.position.y = lerp(lerp(0.215 + c * 0.045, 0.265 - c * 0.05, cheer), 0.3, shock);
        e.br.rotation.x = lerp(e.a * (c ? 0.34 : -0.1), e.a * -0.22, Math.max(cheer, shock));
        e.pu.scale.setScalar(lerp(1, 0.62, shock));
        e.g.scale.setScalar(1 + 0.1 * shock);
      });
      mouth.visible = shock < 0.5;
      oh.visible = !mouth.visible;
      mouth.scale.setScalar(1 + cheer * 0.22);
      const br = calm ? 0 : Math.sin(t * 1.75);
      bub += (bubble - bub) * (1 - Math.exp(-dt * 5));
      film.uniforms.o.value = bub;
      film.uniforms.time.value = t;
      film.uniforms.wob.value = calm ? 0 : 1 + Math.min(vel.length(), 2) * 0.5;
      air.visible = bub > 0.02;
      big.position.set(fish.position.x - Math.cos(yaw) * s * 0.06, fish.position.y + bodyG.position.y * s * 0.6 + s * 0.02, fish.position.z);
      big.scale.setScalar(s * (0.8 + 0.034 * br) * (0.6 + 0.4 * bub));
      tiny.forEach((m, i) => {
        const u = calm ? 0.2 + i * 0.1 : (t * 0.2 + i / 6) % 1;
        const w = Math.sin(u * 9 + i * 2) * 0.1;
        m.position.set(big.position.x + s * (0.3 + ((0.09 * i) % 0.4) + w), big.position.y + s * (0.62 + u * 1.15), big.position.z);
        m.scale.setScalar(s * (0.03 + 0.022 * (i % 3)) * Math.min(1, u * 6) * (u > 0.93 ? Math.max(0, (1 - u) * 14) : 1));
      });
      slip.scale.setScalar(held * s * 1.16);
      slip.visible = held > 0.01;
      slip.position.set(fish.position.x + Math.cos(yaw) * s * 0.42, fish.position.y - s * 1.06, fish.position.z + s * 0.2);
      slip.rotation.set(0, 0, calm ? 0 : Math.sin(t * 2.4) * 0.05 - vel.x * 0.07);
    },
    eyes(dx, dy) {
      eyes.forEach((e) => {
        e.p.rotation.set(0, -dx * 0.35, dy * 0.4);
      });
    },
  };
}
