// File Description: the opening of the front page: a small red house at night, painted live, that opens like a dollhouse to show the crew, and lights up when the film is done.
// Inputs and outputs: scroll, pointer, typed letters, pictures and example films -> the moving picture behind the headlines.
// Used by: editor/front/index.html.
import { T, $, stage, run, ask, film, load, play, pause, seek, moment, tex, mouse, ramp, lerp, clamp, rnd, calm } from './kit.js';
import { films, pictures } from './assets.js';
import { crew } from './crew.js';
import { page } from './page.js';
import { outside } from './outside.js';
import { flight } from './flight.js';
import { picture } from './picture.js';
import { starFilm } from './starFilm.js';
import { V, DOOR, WIN, EYE, LAMP, NB, bulbs, L, NOISE, OUT, VS, crook, paint } from './paint.js';
const pg = page();
if (!document.documentElement.classList.contains('flat')) {
  const s = stage({ dpr: 1.5 });
  s.r.domElement.addEventListener('webglcontextlost', () => document.documentElement.classList.add('flat'));
  const r = s.r;
  const sc = new T.Scene();
  const cam = new T.PerspectiveCamera(36, 1, 0.1, 90);
  r.outputColorSpace = T.LinearSRGBColorSpace;
  // One film file holds the wide film and, to its right, the tall one: they can never drift apart.
  const [c0, c1, c4, stu] = await Promise.all([tex(pictures.frame1), tex(pictures.frame2), tex(pictures.frame4), tex(pictures.studio)]);
  const f = film(films.both);
  // When things happen, in screens of scroll.
  const AT = { open: 0.78, rooms: 1.3, step: 0.34, studio: 3.95, films: 5.05, dawn: 5.95, rest: 7.7 };
  const LAST = AT.rooms + AT.step * 6;
  // What happens to the example idea in each room.
  const WAVE = '00976686399667557665442034666185565641346623';
  const bars = (s, f = (x) => x) => [...s].map((h, i) => `<i style="height:${8 + f(+h, i) * 10}%"></i>`).join('');
  const LINE = 'Air bounces blue the most.';
  const words = LINE.split(' ')
    .map((w, i) => `<b style="--i:${i}">${w}</b>`)
    .join(' ');
  const JOBS = [
    ['Words', '<p class="ln">Sunlight looks white.<br>It is every colour at once.<br><u>Air bounces blue the most.</u></p>'],
    ['Voice', `<p class="ln wd">${words}</p><div class="wv">${bars(WAVE)}</div>`],
    ['Pictures', `<img src="${pictures.frame2}" alt="Blue dabs of light bounce around a goldfish in a bubble">`],
    ['Movement', `<div class="mv"><img src="${pictures.frame2}" alt=""></div>`],
    ['Sound', `<div class="wv">${bars(WAVE)}</div>`],
    ['Check', `<img src="${pictures.frame3}" alt="The sky turns blue"><ul><li>Loudness</li><li>Long pauses</li><li>Overlaps</li></ul>`],
  ];
  let home = sc;
  const add = (g, m, x = 0, y = 0, z = 0, p = home) => {
    const o = new T.Mesh(g, m);
    o.position.set(x, y, z);
    p.add(o);
    return o;
  };
  const box = (w, h, d) => new T.BoxGeometry(w, h, d);
  const WOOD = '#c98a3c';
  const WOOD2 = '#8a4a22';
  const RED = '#d8402f';
  const RED2 = '#f0705a';
  // Night sky: pigment that drifts, clouds with hard dried rims, stars.
  const sky = add(
    new T.PlaneGeometry(1, 1),
    new T.ShaderMaterial({
      glslVersion: T.GLSL3,
      depthWrite: false,
      uniforms: { ...L, id: { value: 0 }, sm: { value: V(0, 0) } },
      vertexShader: VS,
      fragmentShader: `${OUT}uniform float time;
uniform vec3 fl;${NOISE}
void main(){
vec2 p=P.xy*vec2(.055,.085);
float t=time*.008;
vec2 w=vec2(fb(p+t),fb(p+vec2(5.2,1.3)-t));
float f=fb(p*1.3+w*1.9+vec2(t*2.,0.)),g=fb(p*3.2+w*2.4-t*3.);
float y=clamp((P.y+2.)/26.,0.,1.);
vec3 c=mix(vec3(.022,.15,.50),vec3(.008,.022,.17),y);
c=mix(c,vec3(.035,.29,.70),smoothstep(.50,.70,f)*(1.-y*.6));
float cl=smoothstep(.49,.545,g*.55+f*.45);
c=mix(c,vec3(.014,.022,.17),cl*.80);
float rim=smoothstep(.47,.495,g*.55+f*.45)-smoothstep(.495,.53,g*.55+f*.45);
c=mix(c,c*.62,rim*.7);
c*=.82+.36*no(P.xy*vec2(.9,7.))+.16*(fb(P.xy*2.6)-.5);
vec3 st=vec3(0.);
for(int k=0;k<3;k++){
float s=1.5+float(k)*1.7;
float ro=.6+float(k)*.9;
vec2 q=mat2(cos(ro),sin(ro),-sin(ro),cos(ro))*P.xy/s+float(k)*17.3,i=floor(q),f2=fract(q)-.5;
float h=h1(i+3.7);
if(h>.58+float(k)*.05){
vec2 o=(vec2(h1(i+1.1),h1(i+8.8))-.5)*.62;
vec2 dv=(f2-o)*s;
dv.x*=1.+.5*(h1(i+4.)-.5);
float d=length(dv),b=pow(h1(i+2.2),4.);
float tw=.72+.28*sin(time*(1.+h*3.)+h*90.);
st+=vec3(1.,.96,.84)*tw*(smoothstep(.055+b*.10,.02+b*.05,d)+b*.42*exp(-d*d*16.)*smoothstep(.72,.3,d));
}
}
// The big ones, soft as wet paint.
for(int k=0;k<2;k++){
float s=9.-float(k)*3.4;
vec2 q=P.xy/s+float(k)*7.7+.31,i=floor(q),f2=fract(q)-.5;
float h=h1(i+19.4);
if(h>.68){
vec2 o=(vec2(h1(i+5.1),h1(i+2.8))-.5)*.36;
float d=length((f2-o)*s),b=.55+.45*h1(i+6.2),tw=.78+.22*sin(time*(.5+h)+h*70.);
st+=mix(vec3(1.,.93,.74),vec3(.80,.90,1.),h1(i+1.7))*tw*b*(smoothstep(.40,.16,d)*1.25+(.45*exp(-d*d*1.4)+.10*exp(-d*d*.2))*smoothstep(.32,.10,length(f2-o)));
}
}
c+=st*(1.-cl*.5)*(1.-min(fl.x*.28,.8));
c+=(c*1.5+vec3(.02,.05,.07))*fl*.75;
o0=vec4(c,1.);
o1=vec4(.5,.5,0.,60.);
}`,
    }),
    0,
    20,
    -45,
  );
  sky.scale.set(130, 110, 1);
  sky.renderOrder = -10;
  // Three ridges; snow holds the last blue.
  [
    [-30, 3.6, 0.115, '.03,.07,.29', '.15,.27,.62', 2.2],
    [-22, 2.5, 0.16, '.02,.04,.19', '.10,.18,.46', 9.1],
    [-14, 1.15, 0.12, '.045,.045,.12', '.06,.06,.14', 4.4],
  ].forEach(([z, h, f, a, b, sd], i) => {
    const m = add(
      new T.PlaneGeometry(1, 1),
      new T.ShaderMaterial({
        glslVersion: T.GLSL3,
        uniforms: { fl: L.fl, id: { value: 0.1 + i * 0.2 } },
        vertexShader: VS,
        fragmentShader: `${OUT}uniform vec3 fl;${NOISE}
void main(){
float x=P.x*${f}+${sd};
float rg=${h.toFixed(2)}+(fb(vec2(x*2.,.5))-.45)*${(i === 2 ? 2.2 : 8.5).toFixed(1)}+(no(vec2(P.x*1.9,2.))-.5)*.30;
if(P.y>rg)discard;
float d=rg-P.y,w=fb(P.xy*vec2(.8,1.1)+${sd}),sl=fb(vec2(P.x*.9+P.y*.7,P.y*1.5)+${sd});
vec3 c=mix(vec3(${a}),vec3(.07,.17,.46),smoothstep(0.,6.,d)*.6);
float sn=smoothstep(.47,.53,sl+.16-d*.10)*step(.0,1.);
c=mix(c,vec3(${b}),sn*.85);
c*=.72+.5*w;
c*=1.-.35*smoothstep(.16,.0,d);
c+=c*fl*2.4;
o0=vec4(c,1.);
o1=vec4(.5,.5,id,40.);
}`,
      }),
      0,
      0,
      z,
    );
    m.scale.set(90, 30, 1);
  });
  // Ground with a trodden path to the door.
  const G = new T.PlaneGeometry(60, 32, 120, 80);
  G.rotateX(-Math.PI / 2);
  {
    const p = G.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const z = p.getZ(i) - 2;
      p.setZ(i, z);
      p.setY(i, Math.sin(x * 0.9 + z * 0.5) * 0.045 + Math.sin(z * 1.3 - x * 0.3) * 0.04 + Math.max(0, -z - 4) * 0.05);
    }
    G.computeVertexNormals();
  }
  add(
    G,
    paint('#b0703a', '#7d4a2c', {
      body: `float px=2.0+sin(P.z*.55)*.9-P.z*.28;
float pa=smoothstep(.7,2.0,P.z)*1.-smoothstep(.35,1.15,abs(P.x-px)+.35*(fb(P.xz*2.)-.5));
c=mix(c,vec3(.66,.44,.25)*(.7+.6*g),max(pa,0.)*.6);
c*=.66+.6*fb(vec2(P.x*.7,P.z*3.));
float ao=smoothstep(.0,1.1,max(max(.8-P.x,P.x-5.4),P.z)+.12);
c*=mix(.42,1.,ao);`,
    }),
  );
  // The house.
  // The front wall hangs on a hinge at its right edge.
  const HG = new T.Group();
  const FR = new T.Group();
  const GLOW = new T.Group();
  HG.position.x = 5.4;
  FR.position.x = -5.4;
  sc.add(HG);
  HG.add(FR);
  FR.add(GLOW);
  const H = new T.Group();
  H.position.set(3.1, 0, 0);
  H.rotation.y = 0.0;
  sc.add(H);
  {
    const w = 2.3;
    const b = 0.42;
    const e = 3.2;
    const k = 5.0;
    const sh = new T.Shape(
      [
        [-w, b],
        [w * 0.985, b],
        [w * 1.02, e],
        [0, k],
        [-w * 1.03, e + 0.05],
      ].map((a) => new T.Vector2(...a)),
    );
    const hole = (cx, cy, hx, hy) =>
      sh.holes.push(
        new T.Path(
          [
            [cx - hx, cy - hy],
            [cx + hx, cy - hy],
            [cx + hx, cy + hy],
            [cx - hx, cy + hy],
          ].map((a) => new T.Vector2(a[0] - 3.1, a[1])),
        ),
      );
    hole(...DOOR);
    hole(...WIN);
    const c = new T.Path();
    c.absarc(EYE[0] - 3.1, EYE[1], EYE[2], 0, 7, true);
    sh.holes.push(c);
    const plaster = `float br=0.;
vec2 bq=vec2(P.x*2.6+floor(P.y*6.)*.5,P.y*6.);
vec2 bf=abs(fract(bq)-.5);
float show=smoothstep(.60,.68,fb(P.xy*1.15+11.));
br=show*step(.42,max(bf.x*.92,bf.y));
c=mix(c,c*vec3(.62,.42,.40),br);
c=mix(c,c*vec3(1.16,.86,.72),show*.35);
c*=1.-.34*smoothstep(1.15,.42,P.y+.35*(w-.5));
c*=1.-.35*smoothstep(.35,.0,abs(P.x-3.1)*.72+P.y-4.86)*0.;`;
    add(new T.ShapeGeometry(sh, 24), paint(RED2, RED, { side: T.DoubleSide, body: plaster }), 3.1, 0, 0, FR);
    add(new T.PlaneGeometry(3.2, 2.8), paint(RED, '#9c2a28', { side: T.DoubleSide }), -w, b + 1.4, -1.6, H).rotation.y = -Math.PI / 2;
    add(new T.PlaneGeometry(3.2, 2.8), paint(RED, '#9c2a28', { side: T.DoubleSide }), w, b + 1.4, -1.6, H).rotation.y = Math.PI / 2;
    add(box(5.1, 0.44, 3.7), paint('#8d8078', '#5f5660'), 0, 0.2, -1.55, H);
    // Tin roof, chimney.
    const tin = `float rb=abs(fract(P.z*2.2)-.5);
c*=.72+.5*smoothstep(.02,.14,rb);
c=mix(c,vec3(.45,.17,.09),smoothstep(.55,.70,fb(P.xz*2.4))*.75);`;
    const len = Math.hypot(2.75, 1.98);
    for (const d of [-1, 1]) {
      const o = add(box(len, 0.09, 3.9), paint('#3f6f78', '#28474f', { body: tin }), d * 1.33, 4.13, -1.45, H);
      o.rotation.z = -d * Math.atan2(1.98, 2.75);
    }
    crook(add(box(0.46, 1.15, 0.46), paint('#a4523c', '#6e2f2a'), 1.15, 4.95, -1.5, H), 0.06);
    add(box(0.6, 0.12, 0.6), paint('#54404a'), 1.15, 5.55, -1.5, H);
  }
  // Light behind the openings while the house is shut.
  home = GLOW;
  const room = (glow, extra = '') =>
    paint('#000000', '#000000', {
      body: '',
      glow: `float k=.72+.5*fb(P.xy*2.4);
em=vec3(1.,.60,.17)*k*${glow};${extra}`,
    });
  add(
    new T.PlaneGeometry(1.7, 1.4),
    room(
      '(.10+win*1.20)',
      `float sh=step(abs(P.y-2.44),.014);
em*=1.-.6*sh;
for(int i=0;i<6;i++){
float x=3.52+float(i)*.21;
em*=1.-.55*step(length((P.xy-vec2(x,2.50))*vec2(1.,.8)),.045+.02*h1(vec2(float(i),3.)));
}
float cu=smoothstep(.46,.72,abs(P.x-${WIN[0]})-.05*sin(P.y*9.));
em=mix(em,vec3(.80,.16,.09)*(.25+win*.75)*(.7+.4*sin(P.x*62.)),cu*.85);`,
    ),
    WIN[0],
    WIN[1],
    -0.62,
  );
  add(new T.PlaneGeometry(1.2, 2.2), room('(.05+door*1.25)'), DOOR[0], DOOR[1], -0.5);
  add(new T.PlaneGeometry(0.9, 0.9), room('(eye*1.5)', 'em+=vec3(.008,.018,.06)*(.6+fb(P.xy*3.));'), EYE[0], EYE[1], -0.1);
  home = sc;
  // The real Studio stands in the room where things learn to move.
  const INS = new T.Group();
  sc.add(INS);
  home = INS;
  const SC = { x: 4.4, y: 2.5, z: -1.05, w: 1.18 };
  add(
    new T.PlaneGeometry(SC.w, SC.w * 0.625),
    paint('#000', '#000', { un: { mp: { value: stu } }, glow: 'em=texture(mp,u).rgb*(.35+.6*rm[3]);' }),
    SC.x,
    SC.y,
    SC.z,
  );
  add(box(SC.w + 0.06, SC.w * 0.625 + 0.06, 0.05), paint('#2a2230', '#17131f'), SC.x, SC.y, SC.z - 0.04);
  const CR = crew({ sc: INS, top: sc, paint, add, box, pics: [c0, c1, c4], screen: SC });
  home = FR;
  // Frames, door, awning, steps, lantern.
  const fr = paint(WOOD, WOOD2);
  const dk = paint('#5b2b22', '#38191c');
  const bar = (w, h, x, y, z = 0.05, m = fr, d = 0.1) => crook(add(box(w, h, d), m, x, y, z), 0.008);
  for (const x of [-1, 1]) {
    bar(0.1, 1.36, WIN[0] + x * 0.78, WIN[1]);
    bar(0.11, 2.1, DOOR[0] + x * 0.52, DOOR[1]);
  }
  bar(1.72, 0.1, WIN[0], WIN[1] + 0.64);
  bar(1.86, 0.12, WIN[0], WIN[1] - 0.66, 0.1, fr, 0.24);
  bar(1.2, 0.12, DOOR[0], DOOR[1] + 1.05);
  {
    const m = dk;
    const n = 22;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const o = add(box(0.115, 0.09, 0.1), m, EYE[0] + Math.cos(a) * 0.4, EYE[1] + Math.sin(a) * 0.4, 0.05);
      o.rotation.z = a + Math.PI / 2;
    }
  }
  const dg = new T.Group();
  dg.position.set(DOOR[0] - DOOR[2], DOOR[1], -0.02);
  FR.add(dg);
  add(
    box(0.93, 1.98, 0.06),
    paint('#1f8f8c', '#12605f', {
      body: `float pl=abs(fract(O.x*4.3)-.5);
c*=.70+.4*smoothstep(.015,.05,pl);`,
      glow: `q=O.xy-vec2(0.,.48);
float gl=step(max(abs(q.x)-.24,abs(q.y)-.26),0.);
em=vec3(1.,.6,.2)*gl*(.03+.35*door);
c*=1.-gl*.7;
e=gl*.31;`,
    }),
    0.47,
    0,
    0,
    dg,
  );
  add(new T.SphereGeometry(0.045, 10, 8), paint('#e8b04a'), 0.84, -0.08, 0.07, dg);
  {
    const g = new T.PlaneGeometry(1.95, 0.62, 20, 4);
    g.rotateX(-0.95);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      if (p.getZ(i) > 0.2) {
        p.setY(i, p.getY(i) - 0.045 * Math.abs(Math.sin(p.getX(i) * 8.05)));
      }
    }
    g.computeVertexNormals();
    add(
      g,
      paint('#f3e3c4', '#e2c79e', {
        side: T.DoubleSide,
        body: `float s8=step(.5,fract(O.x*2.05));
c=mix(c,vec3(.72,.10,.08)*(.7+.5*g),s8);`,
        glow: `c+=c*win*.7;`,
      }),
      WIN[0],
      2.86,
      0.3,
    );
  }
  for (let i = 0; i < 3; i++) {
    add(box(1.45 + i * 0.14, 0.21, 0.34), paint('#a08b80', '#6e5d62'), DOOR[0], 0.5 - i * 0.19, 0.18 + i * 0.33);
  }
  const pole = (x, z, h, y = h / 2, w = 0.05) => crook(add(new T.CylinderGeometry(w, w * 1.15, h, 7), fr, x, y, z), 0.02);
  for (const x of [-0.72, 0.8]) {
    pole(DOOR[0] + x, 0.98, 1.0, 0.52, 0.035);
    pole(DOOR[0] + x, 0.14, 1.1, 1.05, 0.035);
    const o = add(box(0.05, 0.06, 1.05), fr, DOOR[0] + x, 1.28, 0.55);
    o.rotation.x = 0.55;
  }
  bar(0.05, 0.05, 2.86, 3.06, 0.18, dk, 0.36);
  bar(0.18, 0.03, 2.86, 2.93, 0.34, dk, 0.18);
  add(
    new T.CylinderGeometry(0.085, 0.065, 0.22, 6),
    paint('#ffe2a0', '#ffc65a', { glow: 'em=vec3(1.,.72,.30)*(.05+lamp*1.9);' }),
    LAMP.x,
    2.8,
    LAMP.z,
  );
  bar(0.15, 0.03, 2.86, 2.67, 0.34, dk, 0.15);
  // Bulbs on a sagging wire, one for each letter.
  {
    const c = new T.CatmullRomCurve3([V(0.3, 3.2, 0.46), ...bulbs.map((b) => V(b.x, b.y + 0.09, b.z)), V(5.9, 3.2, 0.46)]);
    add(new T.TubeGeometry(c, 90, 0.012, 4), dk);
  }
  const BM = bulbs.map((b) => {
    const m = paint('#e8d6b0', '#d8c08a', { un: { on: { value: 0 } }, body: '', glow: 'em=vec3(1.,.74,.34)*on*2.6;' });
    add(new T.SphereGeometry(0.062, 10, 8), m, b.x, b.y, b.z);
    return m;
  });
  // Bench, pots, crates.
  bar(1.5, 0.07, 4.2, 0.86, 0.5, fr, 0.34);
  for (const x of [3.6, 4.8]) {
    bar(0.08, 0.5, x, 0.62, 0.5, dk, 0.28);
  }
  const pot = (x, z, k) => {
    add(new T.CylinderGeometry(0.17 * k, 0.12 * k, 0.3 * k, 9), paint('#c4643a', '#8c3f28'), x, 0.15 * k, z);
    for (let i = 0; i < 9; i++) {
      const o = add(
        new T.ConeGeometry(0.05 * k, 0.62 * k, 4),
        paint(i % 2 ? '#2f7a4d' : '#4c9a50', '#1d5a45'),
        x + (rnd(i, k) - 0.5) * 0.2 * k,
        0.52 * k,
        z + (rnd(i, 2) - 0.5) * 0.14,
      );
      o.rotation.z = (rnd(i, 5) - 0.5) * 1.1;
    }
  };
  pot(1.02, 0.75, 1.05);
  // His bowl on the sill, and a place by the door for the finished film.
  CR.bowl.position.set(WIN[0], 1.8, 0.1);
  CR.bowl.scale.setScalar(0.8);
  FR.add(CR.bowl);
  const post = new T.Group();
  FR.add(post);
  post.visible = false;
  add(box(0.5, 0.68, 0.03), fr, 1.14, 1.95, 0.03, post);
  add(
    new T.PlaneGeometry(0.42, 0.6),
    paint('#000', '#000', { un: { mp: { value: c4 } }, glow: 'em=texture(mp,vec2(.30+u.x*.40,u.y)).rgb*.95;' }),
    1.14,
    1.95,
    0.05,
    post,
  );
  home = sc;
  // The chalk board the idea is written on.
  const SG = { x: -2.55, y: 0.6, z: 1.75, w: 3.5, h: 1.12 };
  const sg = new T.Group();
  sc.add(sg);
  add(
    box(1, 1, 0.07),
    paint('#1f3b3a', '#14282c', {
      body: `c*=.8+.5*fb(O.xy*vec2(9.,3.)+3.);
c+=vec3(.10)*smoothstep(.56,.75,fb(O.xy*vec2(5.,2.)+8.));`,
      glow: 'c+=vec3(.014,.034,.036)+vec3(.20,.085,.02)*win*smoothstep(-3.6,-.6,P.x)*(.4+.6*g);',
    }),
    0,
    0,
    0,
    sg,
  );
  const rail = paint('#d98f3e', '#a65c26', {
    glow: 'float wl=smoothstep(-5.2,-.9,P.x);c+=vec3(.62,.27,.07)*(.30+.9*wl)*win*(.65+.6*g)*(.55+.6*max(n.x,0.)+.35*max(n.y,0.));',
  });
  for (const y of [-1, 1]) {
    add(box(1.075, 0.12, 0.16), rail, 0, y * 0.5, 0.02, sg);
  }
  for (const x of [-1, 1]) {
    add(box(0.036, 1.12, 0.18), rail, x * 0.512, 0, 0.02, sg);
  }
  for (const x of [-0.43, 0.43]) {
    add(box(0.025, 0.72, 0.06), fr, x, -0.62, -0.06, sg);
  }
  // The sky as two screens: the stars leave their places and become one wide and one tall film.
  const FG = new T.Group();
  sc.add(FG);
  const wideF = starFilm(FG, add, f, 16 / 9, 112, 63, 'vec2(x.x*.7592,x.y)');
  const tallF = starFilm(FG, add, f, 9 / 16, 42, 75, 'vec2(.7612+x.x*.2388,x.y)');
  // Light climbs out of the chimney.
  const bg = new T.BufferGeometry();
  bg.setAttribute('position', new T.BufferAttribute(new Float32Array(15), 3));
  bg.setAttribute('uv', new T.BufferAttribute(new Float32Array([0.5, 0, 0, 1, 1, 1, 1, 1, 0, 1]), 2));
  bg.setAttribute('normal', new T.BufferAttribute(new Float32Array(15), 3));
  bg.setIndex([0, 1, 2]);
  const beam = add(
    bg,
    new T.ShaderMaterial({
      glslVersion: T.GLSL3,
      transparent: true,
      depthWrite: false,
      side: T.DoubleSide,
      uniforms: { o: { value: 0 }, time: L.time, id: { value: 0 } },
      vertexShader: VS,
      fragmentShader: `${OUT}uniform float o,time;${NOISE}void main(){
float y=u.y,x=(u.x-.5)/max(y,.001);
float a=(1.-smoothstep(.30,.5,abs(x)))*(1.-y*.8)*(.45+.75*fb(vec2(x*5.,y*2.-time*.12)));
o0=vec4(1.,.86,.58,a*o);
o1=vec4(0.);
}`,
    }),
  );
  beam.frustumCulled = false;
  beam.renderOrder = 4;
  // How bright the film is right now; that light falls on the house.
  const tiny = document.createElement('canvas');
  tiny.width = 8;
  tiny.height = 8;
  const tc = tiny.getContext('2d', { willReadFrequently: true });
  let lum = 0;
  const measure = () => {
    if (f.v.readyState < 2) {
      return;
    }
    tc.drawImage(f.v, 0, 0, 8, 8);
    const d = tc.getImageData(0, 0, 8, 8).data;
    let s = 0;
    for (let i = 0; i < 192; i++) {
      s += Math.pow((d[(i * 4) % 256] * 0.3 + d[(i * 4 + 1) % 256] * 0.55 + d[(i * 4 + 2) % 256] * 0.15) / 255, 2.2);
    }
    lum = s / 192;
  };
  // Smoke.
  const smoke = [];
  for (let i = 0; i < 7; i++) {
    const m = new T.ShaderMaterial({
      glslVersion: T.GLSL3,
      transparent: true,
      depthWrite: false,
      uniforms: { ...L, id: { value: 0 }, k: { value: 0 }, sd: { value: i * 3.1 } },
      vertexShader: VS,
      fragmentShader: `${OUT}uniform float k,sd;${NOISE}void main(){
vec2 q=u-.5;
float d=length(q)+.28*(fb(u*3.+sd+k)-.5);
float a=(1.-smoothstep(.20,.36,d))*k*(1.-k)*1.5;
if(a<.01)discard;
o0=vec4(vec3(.30,.42,.80),a*.62);
o1=vec4(0.);
}`,
    });
    m.blending = T.NormalBlending;
    const o = add(new T.PlaneGeometry(1, 1), m, 0, 0, -1.4);
    o.renderOrder = 5;
    smoke.push(o);
  }
  const art = picture(r);
  // The Studio on the page, laid exactly over the screen in the room.
  const PL = [177.67 / 1280, 133 / 800, 700.63 / 1280, 394.1 / 800];
  const pc = $('.pc');
  const pv = [...pc.querySelectorAll('video')];
  $('img', pc).src = pictures.studio;
  pv.forEach((v) => {
    v.style.cssText = `left:${PL[0] * 100}%;top:${PL[1] * 100}%;width:${PL[2] * 100}%;height:${PL[3] * 100}%`;
  });
  // The two Studio clips are fetched once, on the way to the Studio.
  let fetched = false;
  const fetchClips = () => {
    if (!fetched) {
      fetched = true;
      load(pv[0], films.sky);
      load(pv[1], films.biggerSun);
    }
  };
  let KEY = [];
  const view = (p) => {
    let i = 0;
    while (i < KEY.length - 2 && p >= KEY[i + 1][0]) {
      i++;
    }
    const [a, A1, m] = KEY[i];
    const [b, B2, n1] = KEY[i + 1];
    const k = ramp(p, a, b);
    return [...A1.map((v, j) => lerp(v, B2[j], k)), lerp(m, n1, k)];
  };
  const fit = () => {
    const p = r.getPixelRatio();
    const tall = s.W < s.H;
    cam.aspect = s.W / s.H;
    cam.fov = 36;
    s.tall = tall;
    art.resize(Math.round(s.W * p), Math.round(s.H * p), p, cam.aspect, tall ? 0.55 : 1);
    // Where the camera stands at each stop: scroll, place, what it looks at, how much it leans with the pointer.
    const bw = tall ? (s.W * 0.9) / PL[2] : Math.min(1120, s.W * 0.8, (s.H - 320) * 1.6);
    const ds = (s.H * SC.w * 0.625) / (0.65 * bw * 0.625);
    const off = (tall ? 0.108 : 0.05) * ds * 0.65;
    const far = Math.max(1, 1.5 / cam.aspect);
    const O0 = tall ? [2.95, 2.5, 18.4, 2.95, 3.1, 0] : [0.15, 2.35, 13, 0.15, 3.2, 0];
    const D0 = tall ? [2.6, 2.6, 15, 2.6, 3.1, 0] : [0.7, 2.3, 10.4, 0.7, 2.75, 0];
    const R0 = tall ? [3.1, 3.2, 15.9, 3.1, 4.25, 0] : [1.15, 2.75, 10.4 * far, 1.15, 2.95, 0];
    const mid = SC.x + (tall ? (PL[0] + PL[2] / 2 - 0.5) * SC.w : 0);
    const S0 = [mid, SC.y + off, SC.z + ds, mid, SC.y + off, SC.z];
    const K0 = tall ? [3.1, 3, 26, 3.1, 7.2, 0] : [3.1, 3, 23, 3.1, 7.0, 0];
    KEY = [
      [0, O0, 1],
      [0.34, O0, 1],
      [0.66, D0, 0.7],
      [1.14, R0, 0.5],
      [LAST - 0.06, R0, 0.5],
      [AT.studio - 0.1, S0, 0],
      [AT.studio + 0.55, S0, 0],
      [AT.films + 0.05, K0, 0],
      [99, K0, 0],
    ];
    const c3 = new T.PerspectiveCamera(36, cam.aspect, 0.1, 90);
    c3.position.set(...K0.slice(0, 3));
    c3.lookAt(...K0.slice(3));
    c3.updateMatrixWorld();
    const D = 64;
    const th = Math.tan(Math.PI / 10) * D;
    const tw = th * cam.aspect;
    const u = (2 * th) / s.H;
    FG.position.set(0, 0, -D).applyMatrix4(c3.matrixWorld);
    FG.quaternion.copy(c3.quaternion);
    FG.updateMatrixWorld();
    // Both films share one bottom line; sizes are worked out in screen pixels.
    const gap = tall ? 12 : s.W * 0.026;
    const top = tall ? s.H * 0.27 : s.H * 0.175;
    const ht = tall ? s.W * 0.6 : s.H * 0.415;
    const wt = (ht * 9) / 16;
    const ww = tall ? s.W - 32 - gap - wt : (ht * 16) / 9;
    const hw = (ww * 9) / 16;
    const all = ww + gap + wt;
    const x0 = (s.W - all) / 2;
    const base = top + ht;
    const X = (x) => (x - s.W / 2) * u;
    const Y = (y) => (s.H / 2 - y) * u;
    wideF.put(X(x0 + ww / 2), Y(base - hw / 2), (hw / 2) * u, tw * 1.05, th * 0.75, (hw / wideF.NY) * p);
    tallF.put(X(x0 + ww + gap + wt / 2), Y(base - ht / 2), (ht / 2) * u, tw * 1.05, th * 0.75, (ht / tallF.NY) * p);
    {
      const a = bg.attributes.position;
      const l = V(X(x0), Y(base)).applyMatrix4(FG.matrixWorld);
      const q = V(X(x0 + all), Y(base)).applyMatrix4(FG.matrixWorld);
      a.setXYZ(0, 4.25, 5.62, -1.5);
      a.setXYZ(1, l.x, l.y, l.z);
      a.setXYZ(2, q.x, q.y, q.z);
      a.needsUpdate = true;
    }
    sg.scale.set(SG.w, SG.h, 1);
    if (tall) {
      sg.position.set(2.95, 0.12, 5);
      sg.scale.set(3.3, 0.95, 1);
    } else {
      sg.position.set(SG.x, SG.y, SG.z);
    }
    cam.updateProjectionMatrix();
  };
  s.onfit(fit);
  const EX = 'Why is the sky blue?';
  let n = 0;
  let sent = false;
  let flick = 0;
  let fk = 0;
  let tick = 0;
  let playing = 0;
  let idea = '';
  let room0 = -1;
  const lev = new Float32Array(NB);
  const card = $('#idea');
  ask({
    to: AT.rooms + 0.1,
    key: (v) => {
      n = v.length;
      idea = v;
      flick = 1;
    },
    send: (v) => {
      sent = true;
      idea = v;
    },
  });
  await document.fonts.load('40px G');
  CR.write(EX, 0);
  const sgEl = $('#sign');
  const pj = V(0, 0);
  const scr = (x, y, z) => {
    pj.set(x, y, z).project(cam);
    return [(pj.x * 0.5 + 0.5) * s.W, (0.5 - pj.y * 0.5) * s.H];
  };
  let hx = 0;
  let hy = 0;
  let rolling = null;
  const aim = V(0, 0);
  const bw0 = bulbs.map((b) => b.clone());
  // Handwritten notes stay with the thing they belong to.
  const tag = (cls, html, el = 'span') => {
    const e = document.createElement(el);
    e.className = 'nt ' + cls;
    e.innerHTML = html;
    $('.stage').append(e);
    return e;
  };
  const NT = [
    [
      tag('', 'type any idea here'),
      () => s.p < 0.2 && !n,
      () => [sg.position.x - sg.scale.x * 0.28, sg.position.y + sg.scale.y * 0.5 + 0.2, sg.position.z],
    ],
    [
      tag('', 'your idea'),
      () => s.p > 0.46 && s.p < 0.74,
      () => [CR.slip.position.x - (s.tall ? -0.72 : 0.86), CR.slip.position.y - 0.02, CR.slip.position.z],
    ],
    ...[
      [wideF, 'for YouTube'],
      [tallF, 'for phones'],
    ].map(([w, x]) => [
      tag('dn', x),
      () => fk > 0.95 && s.p > AT.films + 0.1 && s.p < AT.dawn,
      () =>
        pj
          .set(w.FF.position.x, w.FF.position.y - w.FU.hf.value.y, 0)
          .applyMatrix4(FG.matrixWorld)
          .toArray(),
    ]),
  ];
  const pin = () => {
    for (const [e, on, at] of NT) {
      const v = on();
      if (v !== e.on) {
        e.on = v;
        e.classList.toggle('on', v);
      }
      if (!v) {
        continue;
      }
      const q = scr(...at());
      const y = q[1];
      const hw = (e.hw ??= e.offsetWidth / 2) + (s.tall ? 16 : 40);
      const x = Math.min(Math.max(q[0], hw), s.W - hw);
      e.style.translate = `${x.toFixed(1)}px ${y.toFixed(1)}px`;
    }
  };
  // Below the opening the same goldfish swims on over the page.
  const stageEl = $('.stage');
  const nightEl = $('#night');
  const dawnOf = () => (s.nightOn ? 0 : ramp(s.p, AT.dawn, AT.dawn + 0.85));
  const fly = flight();
  const pond = outside({
    paint,
    add,
    box,
    s,
    r,
    CR,
    L,
    pg,
    noise: NOISE,
    inside() {
      CR.leave();
      const f = CR.fish;
      const [x, y] = scr(f.position.x, f.position.y, f.position.z);
      const [, y2] = scr(f.position.x, f.position.y + f.scale.x, f.position.z);
      return [x, y, Math.abs(y - y2) / 100];
    },
  });
  s.before = (t, dt) => pond.frame(t, dt);
  pg.sun = () => (s.nightOn || scrollY / s.H > AT.rest + 0.5 ? 1 : dawnOf()) * (1 - pg.dusk) * (root.contains('night') ? 0.22 : 1);
  const root = document.documentElement.classList;
  // At the end of the page the same painting is used once more: the house at night, with every light on.
  s.night = () => scrollY + s.H > pg.top + pg.nightTop() + 2;
  s.turn = (on) => {
    (on ? nightEl : stageEl).prepend(r.domElement);
  };
  const c0m = new T.PerspectiveCamera(36, 1, 0.1, 90);
  pg.chimney = () => {
    const v = KEY[0][1];
    c0m.aspect = s.W / s.H;
    c0m.updateProjectionMatrix();
    c0m.position.set(v[0], v[1], v[2]);
    c0m.lookAt(v[3], v[4], v[5]);
    c0m.updateMatrixWorld();
    const q = V(4.25, 5.62, -1.5).project(c0m);
    return [(q.x * 0.5 + 0.5) * s.W, (0.5 - q.y * 0.5) * s.H];
  };
  // The door of the house as it stands in the last picture of the opening: the thread of light starts there.
  pg.door = () => {
    const v = KEY.at(-1)[1];
    c0m.aspect = s.W / s.H;
    c0m.updateProjectionMatrix();
    c0m.position.set(v[0], v[1], v[2]);
    c0m.lookAt(v[3], v[4], v[5]);
    c0m.updateMatrixWorld();
    const q = V(DOOR[0] + 0.05, 0.6, 0.05).project(c0m);
    return [(q.x * 0.5 + 0.5) * s.W, (0.5 - q.y * 0.5) * s.H];
  };
  s.onfit(() => pg.refresh());
  // He comes home: from where he was on the page into the room, then he swims to his bowl himself.
  pg.landed = (x, y) => {
    if (!s.nightOn) {
      return;
    }
    const v = V((x / s.W) * 2 - 1, 1 - (y / s.H) * 2, 0.5)
      .unproject(cam)
      .sub(cam.position);
    v.multiplyScalar((1.2 - cam.position.z) / v.z).add(cam.position);
    CR.fish.position.copy(v);
    CR.fish.scale.setScalar(0.62);
  };
  // The scene comes to rest there; from then on the page scrolls like any page.
  s.max = AT.rest;
  const P0 = art.uniforms;
  P0.nt.value = root.contains('night') ? 1 : 0;
  const DAY = V(1.45, 1.32, 1.08);
  pg.from = AT.dawn - 0.05;
  s.rest = (away) => {
    if (away) {
      pause(f.v);
      pv.forEach(pause);
      playing = 0;
    } else if (rolling) {
      play(f.v);
    }
  };
  run(s, (p, t, dt) => {
    L.time.value = t;
    const nite = !!s.nightOn;
    const dk = dawnOf();
    const bright = nite && pg.lit;
    P0.dawn.value = dk;
    P0.flat0.value = nite ? 1 : 0;
    P0.nt.value += ((root.contains('night') ? 1 : 0) - P0.nt.value) * (1 - Math.exp(-dt * (calm ? 99 : 5)));
    stageEl.classList.toggle('morn', dk > 0.75);
    fly(
      nite ? 0 : ramp(s.p, AT.dawn + 0.35, AT.dawn + 1.25),
      t,
      s.W,
      s.H,
      dk > 0 ? scr(4.25, 5.7, -1.5) : [0, 0],
      calm ? 0 : mouse.sx,
      calm ? 0 : mouse.sy,
    );
    if (p < AT.films + 0.4) {
      L.boil.value = calm ? 0 : Math.floor(t * 5) * 3.7;
    }
    const tall = s.tall;
    const mx = calm ? 0 : mouse.sx;
    const my = calm ? 0 : mouse.sy;
    // The camera is a person leaning to look.
    const [ex, ey, ez, lx, ly, lz, lean] = view(p);
    cam.position.set(ex + mx * 0.95 * lean, ey + my * 0.42 * lean, ez);
    cam.lookAt(lx + mx * 0.12 * lean, ly + my * 0.05 * lean, lz);
    cam.updateMatrixWorld();
    sky.position.x = cam.position.x * 0.6;
    // The front of the house swings open, and shuts again when the film is ready.
    const fo = ramp(p, AT.open, AT.open + 0.44) * (1 - ramp(p, AT.studio + 0.78, AT.studio + 1.06));
    L.fo.value = fo;
    HG.rotation.y = fo * 2.72;
    HG.updateMatrixWorld(true);
    GLOW.visible = fo < 0.1;
    CR.bowl.visible = fo < 0.1;
    INS.visible = fo > 0;
    for (let i = 0; i < NB; i++) {
      bulbs[i].copy(bw0[i]).applyMatrix4(FR.matrixWorld);
    }
    // The slip goes from room to room; each lamp comes on as it arrives.
    const q = clamp((p - AT.rooms) / AT.step, 0, 5.999);
    const ri = Math.floor(q);
    const fr0 = q - ri;
    const at = Math.min(5, ri + ramp(fr0, 0.66, 1));
    const inS = ramp(p, LAST + 0.1, AT.studio - 0.1) * (1 - ramp(p, AT.studio + 0.55, AT.studio + 0.7));
    for (let i = 0; i < 6; i++) {
      const on = p > AT.open + 0.1 && at > i - 0.35 ? (i === Math.round(at) && p < LAST ? 1.22 : 0.86) : 0.035;
      const to = lerp(on, i === 3 ? 1.25 : 0.16, inS);
      L.rm.value[i] += (to - L.rm.value[i]) * (1 - Math.exp(-dt * 7));
      CR.lamps[i].m.uniforms.on.value = L.rm.value[i] * (1 - inS * 0.97);
      if (fo > 0) {
        CR.W[i](calm ? 0.6 : L.rm.value[i] > 0.3 ? t : 0, L.rm.value[i]);
      }
    }
    CR.away(inS);
    const here = Math.round(at);
    if (here !== room0) {
      room0 = here;
      const [a, b] = JOBS[here];
      card.className = 'card c' + here;
      card.innerHTML = `<h3><em>${here + 1}</em>${a}</h3><div class="pt">${b}</div>`;
    }
    CR.write(((sent || p > 0.3) && idea.trim()) || EX, p < AT.rooms ? 0 : p > LAST ? 6 : ri + (fr0 > 0.4 ? 1 : 0));
    CR.TK.value = p > AT.rooms - 0.05 ? Math.max(0, at / 5 - 0.012) : 0;
    CR.trail.visible = fo > 0.5 && p < AT.studio;
    const big0 = ramp(p, AT.studio + 0.2, AT.studio + 0.3);
    // The goldfish: at home in his bowl, out to read what you write, then off with the slip.
    {
      const B = sg.position;
      const S = sg.scale;
      const bx = tall ? B.x + S.x * 0.3 : B.x + S.x * 0.36;
      const by = B.y + S.y * 0.5 + (tall ? 0.42 : 0.52);
      const out = (!nite && n > 0 && p < 0.4) || (p >= 0.22 && p < 0.5);
      let o = {};
      L.home.value *= 0.92;
      let sz = 0.56;
      let look = 0;
      let held = 0;
      if (p < 0.5 && !out) {
        L.home.value += (1 - L.home.value) * 0.1;
        aim.set(WIN[0] + (calm ? 0 : 0.07 * Math.sin(t * 0.7)), 1.77 + (calm ? 0 : 0.025 * Math.sin(t * 1.3)), 0.12);
        sz = 0.5;
        o.turn = mx > 0.05 ? -0.7 : -2.44;
        o.quick = 5;
        o.bubble = 0;
      } else if (p < 0.5) {
        aim.set(bx, by, B.z + 0.25);
        sz = tall ? 0.66 : 0.86;
        o.turn = -2.25;
        held = ramp(p, 0.26, 0.36);
        o.feel = flick > 0.3 ? 'caught' : 'curious';
      } else if (p < AT.open + 0.2) {
        const k = ramp(p, 0.5, 0.74);
        aim.set(lerp(bx, DOOR[0], k), lerp(by, 1.62, k) + Math.sin(k * 3.14) * 0.5, lerp(B.z + 0.25, 0.62, k));
        sz = 0.62;
        held = 1;
        o.quick = 7;
      } else if (p < LAST + 0.12) {
        CR.way.getPoint(at / 5, aim);
        sz = tall ? 0.5 : 0.42;
        held = 1;
        o.quick = 9;
        o.turn = [-0.7, -0.7, -2.4, -2.4, -0.75, -0.75][Math.round(at)];
        o.feel = at > 4.8 ? 'proud' : 'curious';
      } else if (p < AT.studio + 0.75) {
        const z = SC.z + 0.06;
        aim.set(SC.x + (tall ? 0.1 : SC.w * 0.5 + 0.075), tall ? SC.y + SC.w * 0.3125 + 0.046 : SC.y + 0.02, z);
        sz = tall ? 0.092 : 0.115;
        o.turn = -2.35;
        o.quick = 6;
        o.feel = big0 > 0 && big0 < 1 ? 'caught' : big0 ? 'proud' : 'curious';
      } else {
        aim.set(tall ? 0.75 : -0.6, tall ? 1.5 : 2.5, 0.8);
        sz = tall ? 0.8 : 1.15;
        o.turn = -0.55;
        o.quick = 5;
        o.feel = fk > 0.8 ? 'proud' : 'curious';
      }
      if (!pond.out) {
        CR.swim(aim, sz, look, t, dt, { ...o, held });
      }
      if (!pond.out) {
        CR.eyes(mx * (p < 0.5 ? 1 : 0.4), my);
      }
    }
    // The real Studio, once the camera stands in front of it.
    if (p > AT.open) {
      fetchClips();
    }
    const so = ramp(p, AT.studio - 0.16, AT.studio - 0.08) * (1 - ramp(p, AT.studio + 0.55, AT.studio + 0.64));
    const live = so > 0.002;
    pc.style.opacity = so;
    pc.style.visibility = live ? 'visible' : 'hidden';
    const big = big0;
    const now = live ? 1 + (big > 0) : 0;
    if (now !== playing) {
      const [a, b] = pv;
      if (now === 2) {
        seek(b, playing ? moment(a) : 5.3);
      } else if (now === 1 && !playing) {
        seek(a, 5.3);
      }
      [a, b].forEach((v, i) => (now === i + 1 ? play(v) : pause(v)));
      playing = now;
    }
    pv[1].style.opacity = big;
    $('.ask3').classList.toggle('done', big > 0.5);
    // The stars become the film, and its light falls on the house.
    const roll = p > AT.studio + 0.7;
    if (roll !== rolling) {
      rolling = roll;
      if (roll) {
        play(f.v);
      } else {
        pause(f.v);
      }
    }
    const fgo = p > AT.films - 0.05;
    if (fgo && fk === 0) {
      seek(f.v, 0.1);
    }
    fk = clamp(fk + ((fgo ? 1 : -1) * dt) / (calm ? 0.01 : 1.15));
    const nk = fk * (1 - ramp(dk, 0.0, 0.55) * P0.nt.value);
    wideF.show(nk);
    tallF.show(clamp(nk * 1.25 - 0.25));
    beam.material.uniforms.o.value = ramp(fk, 0.05, 0.6) * 0.5 * (1 - dk);
    beam.visible = fk > 0;
    if (fk > 0 && tick++ % 5 === 0) {
      measure();
    }
    const li = ramp(fk, 0.5, 1) * Math.min(1.1, Math.pow(lum, 1.35) * 25);
    L.fl.value.lerp(V(li * 1.02, li * 0.94, li * 0.8).lerp(DAY, dk * (1 - P0.nt.value * 0.72)), 1 - Math.exp(-dt * (dk > 0 ? 9 : 3)));
    const board = p < 0.42 && !nite;
    sg.visible = !nite;
    sg.position.y = (tall ? 0.12 : SG.y) - 2.2 * ramp(p, 0.5, 0.95);
    post.visible = p > AT.films;
    // Lights wake up one letter at a time; sending the idea opens the door.
    for (let i = 0; i < NB; i++) {
      const k = (i * 5) % NB;
      const base = k > 8 ? 0.85 : k === 6 || k === 2 ? 0.5 : 0;
      const on = (sent || p > 0.45 || i < n || bright ? 1 : base) * (1 - ramp(fk, 0.2, 0.8) * 0.97);
      lev[k] += (on - lev[k]) * (1 - Math.exp(-dt * (on > 0.5 ? 9 : 4)));
      const f = on && !calm ? 0.93 + 0.07 * Math.sin(t * 2.2 + k * 1.9) : 1;
      L.bulb.value[k] = lev[k] * f;
      BM[k].uniforms.on.value = lev[k] * f;
    }
    pin();
    const go = (u, to, sp) => (u.value += (to - u.value) * (1 - Math.exp(-dt * sp)));
    const shut = 1 - ramp(fo, 0, 0.25);
    const door = (sent && p < 0.5 && !nite) || (p > 0.46 && p < AT.films) ? 1 : 0;
    go(L.lamp, (n || sent || p > 0.45 || bright ? 1 : 0.3) * (1 - fk * 0.95) * shut, 4);
    go(L.open, door, 2.6);
    go(L.door, door * shut, 4);
    go(L.eye, (sent || p > 0.45 || bright ? 1 : 0) * shut, 3);
    flick *= Math.exp(-dt * 6);
    L.win.value = (1 + (calm ? 0 : 0.035 * Math.sin(t * 7.3) * Math.sin(t * 2.1)) + flick * 0.16) * (1 - ramp(fk, 0.2, 1) * 0.45) * shut;
    dg.rotation.y = -L.open.value * 1.9;
    smoke.forEach((o, i) => {
      const k = calm ? 0.3 + i * 0.06 : (t * 0.085 + i / 7) % 1;
      o.material.uniforms.k.value = k;
      o.visible = fk < 0.1;
      o.position.set(4.3 + k * k * 1.7 + Math.sin(k * 7 + i) * 0.12, 5.7 + k * 2.1, -1.4);
      o.scale.setScalar(0.35 + k * 1.25);
    });
    const vx = mouse.sx * 0.5 + 0.5;
    const vy = mouse.sy * 0.5 + 0.5;
    art.stir(vx, vy, mouse.seen && !calm ? clamp((vx - hx) * 3, -0.2, 0.2) : 0, mouse.seen && !calm ? clamp((vy - hy) * 3, -0.2, 0.2) : 0);
    hx = vx;
    hy = vy;
    const o = scr(WIN[0], WIN[1], 0);
    P0.wk.value = 1 - 0.35 * ramp(p, 0.9, 1.2) - 0.22 * ramp(fk, 0.5, 1);
    if (t < 3.4 && !calm) {
      P0.org.value.set(o[0] / s.W, 1 - o[1] / s.H);
      P0.grow.value = Math.pow(clamp((t - 0.15) / 3.1), 1.5);
    } else {
      P0.grow.value = 9;
    }
    art.draw(sc, cam);
    // The real text box lies on the board.
    const S = sg.scale;
    const Q = sg.position;
    const a = scr(Q.x - S.x * 0.5, Q.y + S.y * 0.5, Q.z + 0.05);
    const b = scr(Q.x + S.x * 0.5, Q.y - S.y * 0.5, Q.z + 0.05);
    const bw = b[0] - a[0];
    const bh = b[1] - a[1];
    sgEl.style.cssText = `opacity:${1 - ramp(p, 0.22, 0.34)};transform:translate(${a[0]}px,${a[1]}px);width:${bw}px;height:${bh}px;--fs:${Math.min(bh * 0.34, bw * 0.08)}px;--bs:${Math.min(bh * 0.44, 60)}px;visibility:${board ? 'visible' : 'hidden'}`;
    const A2 = scr(SC.x - SC.w / 2, SC.y + SC.w * 0.3125, SC.z);
    const B3 = scr(SC.x + SC.w / 2, SC.y - SC.w * 0.3125, SC.z);
    if (live) {
      pc.style.width = `${B3[0] - A2[0]}px`;
      pc.style.height = `${B3[1] - A2[1]}px`;
      pc.style.transform = `translate(${A2[0]}px,${A2[1]}px)`;
    }
  });
}
