// File Description: takes the goldfish out of the opening and lets him swim over the ordinary page, drawn by the same painter.
// Inputs and outputs: renderer, the crew, light and the page's road -> one small see-through picture that moves over the page
// Used by: editor/front/src/opening.js.
import { T, mouse, clamp, ramp, lerp, calm } from './kit.js';
import { reader } from './reader.js';
const U = 100;
const BOX = 400;
const FAR = new T.Vector3(400, 400, 2);
// Take over the goldfish and the reader; frame(t, dt) draws whichever of them is in view.
export function outside({ paint, add, box, s, r, CR, L, inside, pg, noise }) {
  const sc = new T.Scene();
  const cam = new T.PerspectiveCamera(24, 1, 0.1, 60);
  const D = BOX / U / 2 / Math.tan((12 * Math.PI) / 180);
  const c2 = document.createElement('canvas');
  const x2 = c2.getContext('2d');
  c2.className = 'swimmer';
  c2.setAttribute('aria-hidden', 'true');
  pg.root.append(c2);
  const px = () => Math.min(Math.round(BOX * r.getPixelRatio()), r.domElement.width, r.domElement.height);
  const at = new T.Vector3();
  const day = { v: 0 };
  let G = null;
  let out = false;
  let spin = 0;
  let shy = 0;
  let dusk = 1;
  let shown = '';
  let was = 0;
  const keep = L.fl.value.clone();
  const dayLight = new T.Vector3(1.75, 1.62, 1.42);
  const ink = new T.ShaderMaterial({
    glslVersion: T.GLSL3,
    depthTest: false,
    blending: T.NoBlending,
    uniforms: { a: { value: null }, b: { value: null }, e: { value: 1 } },
    vertexShader: 'out vec2 u;void main(){u=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: `precision highp float;
in vec2 u;
out vec4 o;
uniform sampler2D a,b;
uniform float e;${noise}
void main(){
vec2 p=u*${BOX}.;
vec2 q=u+(vec2(no(p*.21),no(p*.21+9.))-.5)*.004;
vec4 t=texture(a,q),g=texture(b,q);
float dz=0.,di=0.;
for(int i=0;i<4;i++){
vec2 d=i==0?vec2(e,0.):i==1?vec2(-e,0.):i==2?vec2(0.,e):vec2(0.,-e);
vec4 h=texture(b,q+d*1.1);
dz=max(dz,abs(h.w-g.w));
di=max(di,abs(h.z-g.z));
}
float k=max(smoothstep(.25,.6,dz),smoothstep(.05,.10,di))*.86;
vec3 c=t.rgb/max(t.a,.001);
c=c/(1.+max(max(c.r,c.g),c.b)*.24)*1.16;
c=pow(max(c,0.),vec3(1./2.2));
c*=1.+(no(p*.9)-.5)*.12;
c=mix(c,vec3(.16,.08,.13),k);
float al=max(t.a,k);
o=vec4(c*al,al);
}`,
  });
  const fs = new T.Scene();
  const fq = new T.Mesh(new T.PlaneGeometry(2, 2), ink);
  const fc = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  fs.add(fq);
  fq.frustumCulled = false;
  s.onfit(() => {
    const n = px();
    G?.dispose();
    G = new T.WebGLRenderTarget(n, n, { type: T.HalfFloatType, count: 2, samples: 4 });
    c2.width = c2.height = n;
    ink.uniforms.e.value = 1 / BOX;
  });
  // The reader beside the Voice Booth: a window of his own, painted only while it is on the screen.
  const rd = document.querySelector('.reader canvas');
  const rx = rd.getContext('2d');
  const RW = 620;
  const RH = 620;
  const rsc = new T.Scene();
  const spot = new T.Group();
  const rcam = new T.PerspectiveCamera(20, RW / RH, 0.1, 60);
  spot.position.set(380, 400, 2);
  rsc.add(spot);
  const act = reader({ paint, add, box, into: spot });
  rcam.position.set(380.04, 400.98, 2 + 1.6 / 2 / Math.tan((10 * Math.PI) / 180));
  rcam.lookAt(380.04, 400.685, 2);
  let RG = null;
  let near = 0;
  let hi = 0;
  rd.parentNode.onclick = () => {
    hi = 1;
    pg.glad = 1;
  };
  const read = (t, dt) => {
    const b = rd.getBoundingClientRect();
    if (b.bottom < -20 || b.top > innerHeight + 20 || !b.width) {
      return;
    }
    const q = Math.min(r.getPixelRatio(), r.domElement.width / RW, r.domElement.height / RH);
    const w = Math.round(RW * q);
    const h = Math.round(RH * q);
    if (!RG || RG.width !== w) {
      RG?.dispose();
      RG = new T.WebGLRenderTarget(w, h, { type: T.HalfFloatType, count: 2, samples: 4 });
      rd.width = w;
      rd.height = h;
    }
    const dx = (mouse.x * 0.5 + 0.5) * innerWidth - b.x - b.width * 0.4;
    const dy = (0.5 - mouse.y * 0.5) * innerHeight - b.y - b.height * 0.24;
    const see = mouse.seen && !calm ? 1 - ramp(Math.hypot(dx, dy), b.width * 0.35, b.width * 0.62) : 0;
    near += (see - near) * (1 - Math.exp(-dt * 6));
    hi = Math.max(0, hi - dt / 2);
    act(
      calm ? 0.9 : t,
      dt,
      [clamp(dx / 260, -1, 1), clamp(-dy / 260, -1, 1)],
      near,
      calm ? 0 : Math.min(1, Math.sin(Math.min(1, hi * 1.0) * Math.PI) * 2.2),
    );
    keep.copy(L.fl.value);
    const h0 = L.home.value;
    L.fl.value.copy(dayLight).multiplyScalar(lerp(0.62, 1, pg.sun()));
    L.home.value = 0;
    r.setRenderTarget(RG);
    r.setClearColor(0, 0);
    r.clear();
    r.render(rsc, rcam);
    L.fl.value.copy(keep);
    L.home.value = h0;
    ink.uniforms.a.value = RG.textures[0];
    ink.uniforms.b.value = RG.textures[1];
    ink.uniforms.e.value = 1.15 / RH;
    r.setRenderTarget(null);
    const p = r.getPixelRatio();
    r.setViewport(0, 0, w / p, h / p);
    r.render(fs, fc);
    r.setViewport(0, 0, innerWidth, innerHeight);
    rx.clearRect(0, 0, w, h);
    rx.drawImage(r.domElement, 0, r.domElement.height - h, w, h, 0, 0, w, h);
  };
  // A click near him makes him turn once.
  addEventListener('pointerdown', (e) => {
    if (!out) {
      return;
    }
    const b = c2.getBoundingClientRect();
    if (Math.hypot(e.clientX - b.x - BOX / 2, e.clientY - b.y - BOX * 0.62) < 80) {
      spin = 1;
    }
  });
  return {
    get out() {
      return out;
    },
    // Before the opening is drawn: decide where he lives, and paint him if he is outside.
    frame(t, dt) {
      read(t, dt);
      const H = innerHeight;
      const top = scrollY - pg.top;
      const w = pg.road(top, t);
      const go = !calm && scrollY / H > pg.from && !w.home;
      if (go !== out) {
        out = go;
        was = pg.held(top);
        if (go) {
          sc.add(CR.fish, CR.air);
          const [x, y, z] = inside();
          pg.home = [x, y, z];
          CR.fish.position.copy(FAR).add(at.set(x / U, -(y + top) / U, 0));
          CR.fish.scale.setScalar(z);
        } else {
          CR.back();
          CR.day.value = 0;
          const k = c2.getBoundingClientRect();
          pg.landed?.(k.x + BOX / 2, k.y + BOX * 0.62);
        }
        c2.style.visibility = go ? 'visible' : 'hidden';
      }
      if (!out) {
        return;
      }
      let x = w.x;
      let y = w.y;
      const stay = pg.held(top);
      CR.fish.position.y -= (stay - was) / U;
      was = stay;
      // If the page ran far ahead he comes in from the edge of the window, not from miles away.
      const f = CR.fish.position;
      const fy = -(f.y - FAR.y) * U;
      if (Math.abs(fy - y) > H * 1.3) {
        f.set(FAR.x + x / U, FAR.y - clamp(fy, top - 120, top + H + 120) / U, FAR.z);
      }
      // He minds the pointer: looks at it, and gives way when it comes close.
      const mx = (mouse.x * 0.5 + 0.5) * innerWidth;
      const my = (0.5 - mouse.y * 0.5) * H + top;
      const dx = mx - x;
      const dy = my - y;
      const d = Math.hypot(dx, dy) || 1;
      const near = mouse.seen && !calm ? 1 - ramp(d, 30, 130) : 0;
      shy += (near - shy) * (1 - Math.exp(-dt * 6));
      x -= (dx / d) * shy * 34;
      y -= (dy / d) * shy * 34;
      if (pg.spin) {
        spin = 1;
        pg.spin = 0;
      }
      spin = Math.max(0, spin - dt / 0.8);
      const bob = calm ? 0 : Math.sin(t * 1.3) * 5;
      at.set(FAR.x + x / U, FAR.y - (y + bob) / U, FAR.z);
      const sing = w.feel === 'sing';
      const feel =
        shy > 0.5 || (sing && !calm && Math.sin(t * 9) * Math.sin(t * 2.3) > 0.05)
          ? 'caught'
          : w.feel === 'proud' || pg.glad > 0.25
            ? 'proud'
            : 'curious';
      CR.swim(at, w.size, at.x + 1, t, dt, {
        baton: !!w.baton,
        turn: w.to ? (w.to > 0 ? -0.62 : -2.52) : x > innerWidth / 2 ? -2.44 : -0.7,
        quick: w.pull ? 11 : 7,
        feel,
      });
      CR.eyes(mouse.seen ? clamp(dx / 500, -1, 1) : 0, mouse.seen ? clamp(-dy / 400, -1, 1) : 0);
      CR.bodyG.rotation.y += Math.PI * 2 * (1 - Math.pow(1 - spin, 3));
      const X = (f.x - FAR.x) * U;
      const Y = -(f.y - FAR.y) * U;
      if (Y < top - BOX || Y > top + H + BOX) {
        c2.style.visibility = 'hidden';
        return;
      }
      c2.style.visibility = 'visible';
      c2.style.transform = `translate(${(X - BOX / 2).toFixed(1)}px,${(Y - BOX * 0.62).toFixed(1)}px)`;
      const z = w.z ? '2' : '0';
      if (z !== shown) {
        c2.style.zIndex = shown = z;
      }
      if (calm && this.still === innerWidth + 'x' + H) {
        return;
      }
      this.still = calm && document.body.classList.contains('ready') ? innerWidth + 'x' + H : '';
      // Daylight over the paper, night light while he is still in front of the house.
      day.v = pg.sun();
      keep.copy(L.fl.value);
      const h0 = L.home.value;
      L.fl.value.lerp(dayLight, day.v);
      L.home.value = lerp(h0, 0.35, day.v);
      dusk += ((w.dark ? 0 : 1) - dusk) * (1 - Math.exp(-dt * 4));
      CR.day.value = day.v * dusk;
      const n = px();
      cam.position.set(f.x, f.y + (0.12 * BOX) / U, f.z + D);
      cam.updateMatrixWorld();
      r.setRenderTarget(G);
      r.setClearColor(0, 0);
      r.clear();
      r.render(sc, cam);
      L.fl.value.copy(keep);
      L.home.value = h0;
      CR.day.value = 0;
      ink.uniforms.a.value = G.textures[0];
      ink.uniforms.b.value = G.textures[1];
      ink.uniforms.e.value = clamp(CR.fish.scale.x / 0.8, 0.5, 1) / BOX;
      r.setRenderTarget(null);
      const q = r.getPixelRatio();
      r.setViewport(0, 0, n / q, n / q);
      r.render(fs, fc);
      r.setViewport(0, 0, innerWidth, H);
      x2.clearRect(0, 0, n, n);
      x2.drawImage(r.domElement, 0, r.domElement.height - n, n, n, 0, 0, n, n);
    },
  };
}
