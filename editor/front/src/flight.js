// File Description: the morning burst: pictures of films swirl out of the chimney and float around the headline, turning and changing.
// Inputs and outputs: how far the burst is (0 to 1), time, chimney position, pointer -> moved cards in #fly
// Used by: editor/front/src/opening.js.
import { $, rnd, lerp, ramp, clamp, calm } from './kit.js';
const N = 20;
const PICS = 14;
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
// Prepare the flying pictures; the returned function places them for one frame.
export function flight() {
  const sky = $('#fly');
  const all = Array.from({ length: N }, (_, i) => {
    const e = document.createElement('div');
    const near = i % 5 === 4;
    const z = near ? 1.5 + 0.5 * rnd(i, 2) : 0.45 + 0.65 * rnd(i, 2);
    const day = !near && i % 5 < 2 ? DAYS[((i - (i % 5)) / 5) * 2 + (i % 5)] : '';
    e.className = near ? 'near' : '';
    e.innerHTML = `<b style="background-image:var(--p${(i * 5) % PICS})">${day ? `<em>${day}</em>` : ''}</b><b style="background-image:var(--p${(i * 5 + 7) % PICS})"></b>`;
    sky.append(e);
    return {
      e,
      i,
      z,
      near,
      a: (i / N) * Math.PI * 2 + rnd(i, 3) * 0.35,
      r: near ? 1.08 : 0.8 + 0.28 * rnd(i, 4),
      spin: (rnd(i, 5) > 0.5 ? 1 : -1) * (0.22 + 0.3 * rnd(i, 6)),
      late: rnd(i, 7) * 0.3,
      tilt: (rnd(i, 8) - 0.5) * 50,
    };
  });
  let shown = false;
  // Place every card for this moment.
  return (k, t, W, H, [cx, cy], mx, my) => {
    const on = k > 0.001;
    if (on !== shown) {
      shown = on;
      sky.style.visibility = on ? 'visible' : 'hidden';
    }
    if (!on) {
      return;
    }
    if (calm) {
      t = 3;
    }
    const tall = W < H;
    const w = tall ? W * 0.25 : Math.min(W * 0.125, 190);
    const X = W * 0.5;
    const Y = H * (tall ? 0.31 : 0.35);
    const RX = W * (tall ? 0.44 : 0.43);
    const RY = H * (tall ? 0.33 : 0.34);
    for (const c of all) {
      const q = clamp((k - c.late) / (1 - 0.3));
      const b = 1 - Math.pow(1 - q, 3);
      const a = (c.near ? (c.i % 2 ? 0 : Math.PI) + Math.sin(t * 0.11 + c.i) * 0.62 : c.a + t * 0.045) - (1 - b) * 3.4;
      const x = lerp(cx, X + Math.cos(a) * RX * c.r + mx * -26 * c.z, b);
      const y = lerp(cy, Y + Math.sin(a) * RY * c.r + Math.sin(t * 0.6 + c.a * 3) * 9 + my * 16 * c.z, b);
      const s = c.z * (tall && c.near ? 0.62 : 1) * lerp(0.1, 1, b);
      c.e.style.opacity = ramp(q, 0, 0.08) * (tall ? ramp(y, H * 0.07, H * 0.13) : 1);
      c.e.style.width = w + 'px';
      c.e.style.transform = `translate(-50%,-50%) translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) scale(${s.toFixed(3)}) perspective(900px) rotateZ(${(c.tilt * 0.45 + (1 - b) * 220).toFixed(1)}deg) rotateY(${((t * c.spin * 57 + c.a * 90) % 360).toFixed(1)}deg) rotateX(${(Math.sin(t * 0.4 + c.a) * 16).toFixed(1)}deg)`;
    }
  };
}
