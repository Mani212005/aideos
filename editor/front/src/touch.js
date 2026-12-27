// File Description: small answers to the hand: letters that hop under the pointer, buttons that lean towards it and light up, sparks on a click.
// Inputs and outputs: headlines with .hop, links and buttons with .go or #copy -> movement
// Used by: editor/front/src/page.js.
import { clamp, lerp, rnd, calm, $$ } from './kit.js';
// A handful of painted stars flies out of a point of the window.
export function sparks(x, y, n = 14) {
  if (calm) {
    return;
  }
  for (let i = 0; i < n; i++) {
    const s = document.createElement('i');
    const a = (i / n) * 6.283 + rnd(i, 2);
    const d = 46 + 70 * rnd(i, 3);
    const z = 9 + 13 * rnd(i, 4);
    s.className = 'bit';
    s.style.cssText = `left:${x}px;top:${y}px;width:${z}px;height:${z}px;background:${['#ffc247', '#ffe9a8', '#ee4a32', '#8fb4ff'][i % 4]}`;
    document.body.append(s);
    s.animate(
      [
        { transform: 'translate(-50%,-50%) scale(.2)', opacity: 1 },
        {
          transform: `translate(calc(-50% + ${Math.cos(a) * d}px),calc(-50% + ${Math.sin(a) * d - 18}px)) scale(1) rotate(${rnd(i, 5) * 220 - 110}deg)`,
          opacity: 1,
          offset: 0.55,
        },
        {
          transform: `translate(calc(-50% + ${Math.cos(a) * d * 1.15}px),calc(-50% + ${Math.sin(a) * d + 34}px)) scale(0) rotate(${rnd(i, 5) * 320 - 160}deg)`,
          opacity: 0.9,
        },
      ],
      { duration: 720 + 260 * rnd(i, 6), easing: 'cubic-bezier(.16,1,.3,1)' },
    ).finished.then(
      () => s.remove(),
      () => s.remove(),
    );
  }
}
// Start: works with mouse, and with a tap as far as a tap can.
export function touch() {
  // Every letter of the big headline is a part of its own; the words stay whole for a screen reader.
  const letters = [];
  for (const h of $$('.hop')) {
    h.setAttribute('aria-label', h.textContent.trim());
    for (const line of [...h.children]) {
      line.setAttribute('aria-hidden', 'true');
      line.replaceChildren(
        ...line.textContent.split(' ').flatMap((w, k) => {
          const o = document.createElement('span');
          o.className = 'w';
          o.append(
            ...[...w].map((c) => {
              const b = document.createElement('b');
              b.textContent = c;
              letters.push({ b, y: 0, v: 0 });
              return b;
            }),
          );
          return k ? [' ', o] : [o];
        }),
      );
    }
  }
  const btn = $$('.go,#copy').map((e) => ({ e, x: 0, y: 0, tx: 0, ty: 0 }));
  let mx = -1e4;
  let my = -1e4;
  let awake = false;
  let last = 0;
  addEventListener(
    'pointermove',
    (e) => {
      if (calm || e.pointerType !== 'mouse') {
        return;
      }
      mx = e.clientX;
      my = e.clientY;
      if (!awake) {
        awake = true;
        last = performance.now();
        requestAnimationFrame(step);
      }
    },
    { passive: true },
  );
  // Runs only while something still moves.
  const step = (n) => {
    const dt = Math.min(0.033, (n - last) / 1000);
    last = n;
    let busy = false;
    const boxes = letters.map((l) =>
      l.b.parentNode.parentNode.getBoundingClientRect().bottom < -40 ? null : [l.b.offsetLeft + l.b.offsetWidth / 2, l.b],
    );
    const root = letters[0]?.b.closest('.hop').getBoundingClientRect();
    if (root && root.bottom > -60 && root.top < innerHeight + 60) {
      letters.forEach((l, i) => {
        const p = boxes[i];
        if (!p) {
          return;
        }
        const cx = root.x + l.b.offsetLeft + l.b.offsetWidth / 2;
        const cy = root.y + l.b.offsetTop + l.b.offsetHeight / 2;
        const near = Math.exp(-(((cx - mx) / 95) ** 2 + ((cy - my) / 95) ** 2));
        const to = near;
        l.v += ((to - l.y) * 210 - l.v * 15) * dt;
        l.y += l.v * dt;
        if (Math.abs(l.v) + Math.abs(to - l.y) > 0.004) {
          busy = true;
          l.b.style.transform = `translateY(${(-l.y * 0.17).toFixed(4)}em) rotate(${(l.y * (cx < mx ? -7 : 7)).toFixed(2)}deg)`;
        }
        l.b.style.setProperty('--w', (clamp(l.y) * 100).toFixed(0) + '%');
      });
    }
    for (const o of btn) {
      const r = o.e.getBoundingClientRect();
      const cx = r.x + r.width / 2 - o.x;
      const cy = r.y + r.height / 2 - o.y;
      const dx = mx - cx;
      const dy = my - cy;
      const on = Math.abs(dx) < r.width / 2 + 26 && Math.abs(dy) < r.height / 2 + 26;
      o.tx = on ? clamp(dx * 0.09, -9, 9) : 0;
      o.ty = on ? clamp(dy * 0.2, -7, 7) : 0;
      const k = 1 - Math.exp(-dt * 12);
      o.x = lerp(o.x, o.tx, k);
      o.y = lerp(o.y, o.ty, k);
      if (Math.abs(o.x - o.tx) + Math.abs(o.y - o.ty) > 0.05) {
        busy = true;
      }
      o.e.style.translate = `${o.x.toFixed(2)}px ${o.y.toFixed(2)}px`;
      if (on) {
        o.e.style.setProperty('--mx', mx - r.x + 'px');
        o.e.style.setProperty('--my', my - r.y + 'px');
      }
    }
    if (busy) {
      requestAnimationFrame(step);
    } else {
      awake = false;
    }
  };
  addEventListener('click', (e) => {
    const b = e.target.closest?.('.go');
    if (b) {
      sparks(e.clientX || b.getBoundingClientRect().x + 40, e.clientY || b.getBoundingClientRect().y + 20);
    }
  });
}
