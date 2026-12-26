// File Description: what every part of the front page shares: small maths, the canvas, the scroll clock, the pointer, films and the idea box.
// Inputs and outputs: scroll, pointer, keys, asset addresses -> a running three.js stage and helpers.
// Used by: every script in editor/front/src.
import * as T from 'three';
export { T };
// Keep a number between a and b.
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
// The point t of the way from a to b.
export const lerp = (a, b, t) => a + (b - a) * t;
// 0 before a, 1 after b, a soft slope between them.
export const ramp = (x, a, b) => {
  x = clamp((x - a) / (b - a));
  return x * x * (3 - 2 * x);
};
// True when the visitor asked for less motion.
export const calm = matchMedia('(prefers-reduced-motion:reduce)').matches;
// The first element that matches.
export const $ = (s, e = document) => e.querySelector(s);
// Every element that matches.
export const $$ = (s, e = document) => [...e.querySelectorAll(s)];
export const mouse = { x: 0, y: 0, sx: 0, sy: 0, seen: false };
addEventListener(
  'pointermove',
  (e) => {
    mouse.x = (e.clientX / innerWidth) * 2 - 1;
    mouse.y = 1 - (e.clientY / innerHeight) * 2;
    mouse.seen = true;
  },
  { passive: true },
);
// Start the canvas and keep it as large as the window; onfit runs now and after every resize.
export function stage({ dpr }) {
  const r = new T.WebGLRenderer({ canvas: $('#gl'), alpha: true, antialias: true, powerPreference: 'high-performance' });
  r.setPixelRatio(Math.min(devicePixelRatio, dpr));
  r.setClearColor(0, 0);
  const s = { r, W: 1, H: 1, p: 0, t: 0, fit: [] };
  const size = () => {
    s.W = innerWidth;
    s.H = innerHeight;
    r.setSize(s.W, s.H, false);
    s.fit.forEach((f) => f(s));
  };
  addEventListener('resize', size);
  s.onfit = (f) => {
    s.fit.push(f);
    f(s);
  };
  size();
  return s;
}
// Run the frame loop; p is the smoothed scroll in screens. It rests while the opening is out of view.
export function run(s, f) {
  let last = performance.now();
  let first = true;
  const at = $$('[data-at]').map((e) => [e, ...e.dataset.at.split(' ').map(Number)]);
  const want = () => Math.min(scrollY / innerHeight, s.max);
  let gone = false;
  s.p = want();
  const tick = (n) => {
    if (document.documentElement.classList.contains('flat')) {
      s.rest(true);
      return;
    }
    const dt = Math.min(0.05, (n - last) / 1000);
    last = n;
    s.before(n / 1000, dt);
    const nw = s.night();
    if (nw !== !!s.nightOn) {
      s.nightOn = nw;
      s.turn(nw);
    }
    const g = !first && !nw && scrollY / innerHeight > s.max + 1.02;
    if (g !== gone) {
      gone = g;
      s.rest(g);
    }
    if (g) {
      requestAnimationFrame(tick);
      return;
    }
    s.t += dt;
    const w = want();
    s.p = calm ? w : s.p + (w - s.p) * (1 - Math.exp(-dt * 8));
    if (Math.abs(w - s.p) < 0.0004) {
      s.p = w;
    }
    const k = 1 - Math.exp(-dt * 7);
    mouse.sx += (mouse.x - mouse.sx) * k;
    mouse.sy += (mouse.y - mouse.sy) * k;
    for (const [e, a, b] of at) {
      e.classList.toggle('on', s.p >= a && s.p < b);
    }
    const on = !!$('#snd')?.classList.contains('on');
    document.body.classList.toggle('showing', on);
    f(nw ? 0 : s.p, s.t, dt);
    if (first) {
      first = false;
      document.body.classList.add('ready');
      if (s.p < 0.3) {
        document.body.classList.add('fresh');
        setTimeout(() => document.body.classList.remove('fresh'), 2400);
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
// Load one picture as a texture.
export const tex = (u) =>
  new Promise((ok, no) =>
    new T.TextureLoader().load(
      u,
      (t) => {
        t.colorSpace = T.SRGBColorSpace;
        t.anisotropy = 8;
        ok(t);
      },
      undefined,
      no,
    ),
  );
const intent = new WeakMap();
const want = (v) => {
  let s = intent.get(v);
  if (!s) {
    s = { play: false, time: null };
    intent.set(v, s);
  }
  return s;
};
// Play a film; a browser that refuses simply keeps showing the still picture. With reduced motion nothing plays.
export const play = (v) => {
  if (calm) {
    return;
  }
  want(v).play = true;
  if (v.readyState >= 1) {
    v.play().catch((e) => console.debug('film waits for a touch:', e.name));
  }
};
// Pause a film and remember not to start it when it finishes loading.
export const pause = (v) => {
  want(v).play = false;
  v.pause();
};
// Jump to a moment, or hold it until the film finishes loading.
export const seek = (v, t) => {
  const s = want(v);
  if (v.readyState >= 1) {
    s.time = null;
    v.currentTime = t;
  } else {
    s.time = t;
  }
};
// Where a film is now, or where it is waiting to jump.
export const moment = (v) => {
  const s = intent.get(v);
  return s && s.time !== null ? s.time : v.currentTime;
};
// Fetch a whole film first, then hand it to the video element: jumping to a moment then works on any host.
export async function load(v, address) {
  try {
    const answer = await fetch(address);
    if (!answer.ok) {
      throw new Error(`status ${answer.status}`);
    }
    const url = URL.createObjectURL(await answer.blob());
    v.addEventListener(
      'loadedmetadata',
      () => {
        const s = want(v);
        if (s.time !== null) {
          v.currentTime = s.time;
          s.time = null;
        }
        if (s.play) {
          v.play().catch((e) => console.debug('film waits for a touch:', e.name));
        }
      },
      { once: true },
    );
    v.src = url;
  } catch (e) {
    console.warn(`film not loaded: ${address}`, e);
  }
}
// Video arrives as sRGB in hand-written shaders; this brings it to linear light.
export const LIN = 'vec3 lin(vec3 c){return mix(pow((c+.055)/1.055,vec3(2.4)),c/12.92,vec3(lessThanEqual(c,vec3(.04045))));}';
// A looping silent film as a texture.
export function film(address) {
  const v = document.createElement('video');
  v.muted = true;
  v.loop = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.setAttribute('aria-hidden', 'true');
  v.className = 'src';
  document.body.append(v);
  load(v, address);
  addEventListener('pointerdown', () => {
    if (want(v).play && v.paused && v.readyState >= 1) {
      play(v);
    }
  });
  const t = new T.VideoTexture(v);
  t.colorSpace = T.SRGBColorSpace;
  t.generateMipmaps = false;
  t.minFilter = T.LinearFilter;
  return { v, t };
}
// Letters typed anywhere go into the idea box that is on screen.
addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1 || e.key === ' ' || document.activeElement?.matches('input,button,a')) {
    return;
  }
  const i = $$('form.ask input').find((x) => {
    const b = x.getBoundingClientRect();
    return getComputedStyle(x).visibility === 'visible' && b.width && b.bottom > 0 && b.top < innerHeight;
  });
  i?.focus({ preventScroll: true });
});
// The idea box: every key and the final sentence are handed on; sending scrolls to screen `to`.
export function ask({ key, send, to }) {
  $$('form.ask').forEach((f) => {
    const i = $('input', f);
    i.addEventListener('input', (e) => key(i.value, e.data));
    i.addEventListener('focus', () => document.body.classList.add('typing'));
    i.addEventListener('blur', () => document.body.classList.remove('typing'));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = i.value.trim();
      if (!v) {
        i.focus();
        return;
      }
      i.blur();
      send(v);
      glide(to * innerHeight);
    });
  });
}
// Scroll slowly to a height; the visitor's own wheel or finger stops it.
function glide(y, ms = 2600) {
  if (calm) {
    scrollTo(0, y);
    return;
  }
  const a = scrollY;
  const t0 = performance.now();
  let stop = false;
  const s = () => (stop = true);
  addEventListener('wheel', s, { once: true, passive: true });
  addEventListener('touchstart', s, { once: true, passive: true });
  const f = (n) => {
    if (stop) {
      return;
    }
    const k = clamp((n - t0) / ms);
    const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    scrollTo(0, a + (y - a) * e);
    if (k < 1) {
      requestAnimationFrame(f);
    }
  };
  requestAnimationFrame(f);
}
// The same number for the same seed, between 0 and 1.
export const rnd = (i, k = 1) => {
  const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return x - Math.floor(x);
};
