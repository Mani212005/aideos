// File Description: living stars over the painted night: they twinkle, and now and then one falls.
// Inputs and outputs: the .sky canvas, whether it is night and on screen -> a drawing about 30 times a second
// Used by: editor/front/src/page.js.
import { rnd, calm, $ } from './kit.js';
const TINT = ['#fff6dc', '#ffe3a3', '#cfe0ff', '#ffffff'];
// Start the stars; seen says whether they show, near how close the page is to the night.
export function stars(seen, near) {
  const c = $('.sky canvas');
  const moon = $('.sky i');
  const x = c.getContext('2d');
  let W = 0;
  let H = 0;
  let last = 0;
  let still = '';
  let dust = null;
  // Where the river of stars runs: from the lower left to the upper right, thicker in the middle.
  const river = (u, i) => 0.86 - 0.78 * u + 0.07 * Math.sin(u * 7) + (rnd(i, 2) + rnd(i, 6) + rnd(i, 7) - 1.5) * 0.3;
  const all = Array.from({ length: 150 }, (_, i) => {
    const u = rnd(i, 1);
    return { x: u, y: i % 2 ? river(u, i) : rnd(i, 2), r: 0.5 + 2.3 * rnd(i, 3) ** 5, s: 0.5 + 2.2 * rnd(i, 4), p: rnd(i, 5) * 7, c: i % 4 };
  });
  // One soft glowing dot for each tint, painted once.
  const dots = TINT.map((t) => {
    const d = document.createElement('canvas');
    d.width = 64;
    d.height = 64;
    const y = d.getContext('2d');
    const g = y.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.1, t);
    g.addColorStop(0.22, t + '70');
    g.addColorStop(0.5, t + '1c');
    g.addColorStop(1, t + '00');
    y.fillStyle = g;
    y.fillRect(0, 0, 64, 64);
    return d;
  });
  // The still part: a pale river of light with two thousand grains in it, painted once for each window size.
  const lay = (w, h, q) => {
    dust = document.createElement('canvas');
    dust.width = w * q;
    dust.height = h * q;
    const y = dust.getContext('2d');
    y.scale(q, q);
    const m = Math.max(w, h);
    y.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 26; i++) {
      const u = (i / 25) * 1.2 - 0.1;
      const r = m * (0.07 + 0.1 * rnd(i, 11));
      const X = u * w;
      const Y = (0.86 - 0.78 * u + 0.07 * Math.sin(u * 7) + (rnd(i, 12) - 0.5) * 0.16) * h;
      const g = y.createRadialGradient(X, Y, 0, X, Y, r);
      const t = ['120,160,255', '90,200,235', '190,150,240'][i % 3];
      g.addColorStop(0, `rgba(${t},.13)`);
      g.addColorStop(1, `rgba(${t},0)`);
      y.fillStyle = g;
      y.fillRect(X - r, Y - r, r * 2, r * 2);
    }
    const n = Math.min(2200, Math.round((w * h) / 520));
    for (let i = 0; i < n; i++) {
      const u = rnd(i, 1);
      const X = u * w;
      const Y = (i % 4 ? river(u, i) : rnd(i, 8)) * h;
      y.globalAlpha = 0.25 + 0.65 * rnd(i, 3);
      y.fillStyle = TINT[i % 4];
      const r = 0.35 + 0.95 * rnd(i, 4) ** 3;
      y.beginPath();
      y.ellipse(X, Y, r * 1.25, r, rnd(i, 9) * 3, 0, 7);
      y.fill();
    }
  };
  // One living star: its glow breathes, and the brightest grow four fine tapering rays.
  const draw = (s, t) => {
    const a = 0.35 + 0.65 * Math.sin(t * s.s * 0.7 + s.p) ** 2;
    const X = s.x * W;
    const Y = s.y * H;
    const g = s.r * 8;
    x.globalAlpha = a;
    x.drawImage(dots[s.c], X - g, Y - g, g * 2, g * 2);
    if (s.r > 1.5) {
      x.globalAlpha = a * 0.85;
      const l = s.r * 8 * (0.6 + 0.4 * a);
      for (const [w, h] of [
        [l * 2, s.r * 0.75],
        [s.r * 0.75, l * 2],
      ]) {
        x.drawImage(dots[s.c], X - w / 2, Y - h / 2, w, h);
      }
      for (const [w, h] of [
        [l * 2, s.r * 0.75],
        [s.r * 0.75, l * 2],
      ]) {
        x.drawImage(dots[s.c], X - w / 2, Y - h / 2, w, h);
      }
    }
  };
  const tick = (n) => {
    requestAnimationFrame(tick);
    if (!seen() || n - last < 32) {
      return;
    }
    last = n;
    moon.style.opacity = near();
    const q = Math.min(2, devicePixelRatio);
    const w = innerWidth;
    const h = innerHeight;
    const k = w + 'x' + h;
    if (calm && still === k) {
      return;
    }
    if (still !== k) {
      c.width = w * q;
      c.height = h * q;
      lay(w, h, q);
    }
    still = k;
    W = w;
    H = h;
    x.setTransform(q, 0, 0, q, 0, 0);
    x.clearRect(0, 0, w, h);
    x.drawImage(dust, 0, 0, w, h);
    const t = calm ? 1 : n / 1000;
    for (const s of all) {
      draw(s, t);
    }
    // Every eight seconds one falls.
    const u = (t % 8) / 1.1;
    const m = Math.floor(t / 8);
    if (!calm && u < 1) {
      const X = w * (0.15 + 0.6 * rnd(m, 8)) + u * w * 0.26;
      const Y = h * (0.06 + 0.3 * rnd(m, 9)) + u * h * 0.2;
      const g = x.createLinearGradient(X, Y, X - w * 0.11, Y - h * 0.085);
      g.addColorStop(0, '#fff6dc');
      g.addColorStop(1, '#fff6dc00');
      x.globalAlpha = Math.sin(u * Math.PI);
      x.strokeStyle = g;
      x.lineWidth = 2.4;
      x.lineCap = 'round';
      x.beginPath();
      x.moveTo(X, Y);
      x.lineTo(X - w * 0.11, Y - h * 0.085);
      x.stroke();
    }
    x.globalAlpha = 1;
  };
  requestAnimationFrame(tick);
}
