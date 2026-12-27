// File Description: the ordinary page below the opening: the thread of light that carries the idea, the handover from agent to agent, parts that arrive and leave with the scroll, the night version, and the road the goldfish takes.
// Inputs and outputs: scroll, pointer, the night button -> moving parts, and `road` (where the goldfish should be, how big, how he feels)
// Used by: editor/front/src/opening.js.
import { clamp, lerp, ramp, calm, $, $$ } from './kit.js';
import { stars } from './stars.js';
import { strip } from './strip.js';
import { touch, sparks } from './touch.js';
const NS = 'http://www.w3.org/2000/svg';
const LINE = 0.62;
const PIN = 2.7;
// Make one SVG element.
const el = (n, a = {}, p) => {
  const e = document.createElementNS(NS, n);
  for (const k in a) {
    e.setAttribute(k, a[k]);
  }
  p?.append(e);
  return e;
};
// Where a part lies on the page, whatever movement it is in.
const place = (e, root) => {
  let x = 0;
  let y = 0;
  let o = e;
  while (o && o !== root) {
    x += o.offsetLeft;
    y += o.offsetTop;
    o = o.offsetParent;
  }
  return { x, y, w: e.offsetWidth, h: e.offsetHeight };
};
// A smooth line through some points.
const through = (q) => (u) => {
  const n = q.length - 1;
  const f = clamp(u) * n;
  const i = Math.min(n - 1, Math.floor(f));
  const t = f - i;
  const g = (k) => q[clamp(k, 0, n)];
  const [a, b, c, d] = [g(i - 1), g(i), g(i + 1), g(i + 2)];
  return [0, 1].map(
    (j) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t * t * t),
  );
};
// The thread of light from inside the house, painted along a free curve. show(u) lets it grow; its tip glows.
// thin: how wide it is at its very start (1 = full), so it can grow out of a thread that is already in a picture.
function thread(svg, q, k = 1, thin = 1, wob = 1) {
  const g = el('g', { class: 'thread' }, svg);
  const f = through(q);
  let L = 0;
  const n = 40 * (q.length - 1);
  const raw = Array.from({ length: n + 1 }, (_, i) => f(i / n));
  const pts = raw.map(([x, y], i) => {
    const a = raw[Math.max(0, i - 1)];
    const b = raw[Math.min(n, i + 1)];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const w = i > (thin < 1 ? 16 : 2) && i < n - 2 ? (Math.sin(i * 0.31) * 0.55 + Math.sin(i * 0.83 + 1) * 0.3) * k * wob : 0;
    return [x - ((b[1] - a[1]) / l) * w, y + ((b[0] - a[0]) / l) * w];
  });
  const at = pts.map((p, i) => (L += i ? Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0));
  // Cut into short pieces only where the width still changes; the rest is one piece.
  const cuts = [0];
  if (thin < 1) {
    for (let c = 1; c <= 22; c++) {
      const i = at.findIndex((l) => l >= c * L * 0.018);
      if (i > cuts.at(-1)) {
        cuts.push(i);
      }
    }
  }
  cuts.push(n);
  const parts = [];
  for (const [c, w] of [
    ['aura', 38],
    ['aura', 28],
    ['aura', 20],
    ['glow', 14],
    ['ink', 11],
    ['gold', 8.4],
    ['heart', 2.6],
  ]) {
    cuts.slice(1).forEach((b, i) => {
      const a = cuts[i];
      const one = cuts.length === 2;
      const t = one || i === cuts.length - 2 ? 1 : i / (cuts.length - 2);
      const r = lerp(thin, 1, t);
      const e = el(
        'path',
        {
          d:
            'M' +
            pts
              .slice(a, b + 1)
              .map((p) => p.map((v) => v.toFixed(1)))
              .join('L'),
          class: c,
          'stroke-width': w * k * r,
        },
        g,
      );
      const l = at[b] - at[a];
      e.style.strokeDasharray = l + ' ' + (l + 60);
      if (!one && t < 1 && c !== 'gold') {
        e.style.strokeLinecap = 'butt';
        e.style.opacity = { aura: 0.075, glow: 0.16, ink: 1, heart: 0.8 }[c] * (c === 'ink' ? 0.45 + 0.55 * t : t);
      }
      if (!one && c === 'gold') {
        e.style.stroke = `color-mix(in srgb,#ffdc78 ${t * 100}%,#fbef8d)`;
      }
      parts.push([e, at[a], l]);
    });
  }
  const tip = el('g', { class: 'spark' }, g);
  for (const [c, r] of [
    ['aura', 34],
    ['aura', 24],
    ['glow', 15],
    ['heart', 5.5],
  ]) {
    el('circle', { class: c, r: r * k }, tip);
  }
  const point = (u) => {
    const l = clamp(u) * L;
    let i = 1;
    while (i < n && at[i] < l) {
      i++;
    }
    const t = clamp((l - at[i - 1]) / (at[i] - at[i - 1] || 1));
    return { x: lerp(pts[i - 1][0], pts[i][0], t), y: lerp(pts[i - 1][1], pts[i][1], t) };
  };
  let old = -1;
  return {
    point,
    show(u) {
      if (u === old) {
        return;
      }
      old = u;
      g.style.visibility = u > 0 ? 'visible' : 'hidden';
      if (!(u > 0)) {
        return;
      }
      for (const [e, a, l] of parts) {
        const v = clamp((u * L - a) / l);
        e.style.visibility = v > 0 ? '' : 'hidden';
        e.style.strokeDashoffset = l * (1 - v);
      }
      const p = point(u);
      tip.setAttribute('transform', `translate(${p.x} ${p.y})`);
      tip.style.opacity = u < 1 ? 1 : 0;
    },
  };
}
// Start the page; it works with or without the 3D opening.
// Measure the page, start its parts and return what the opening needs to know.
export function page() {
  const root = $('.page');
  const pin = $('.pin', root);
  const wrap = $('#agents');
  const board = $('.board', pin);
  const cards = $$('.step', pin);
  const ids = [...cards, $('.fin', pin)];
  const svg = el('svg', { class: 'wire', 'aria-hidden': 'true' });
  const svg2 = el('svg', { class: 'wire', 'aria-hidden': 'true' });
  pin.prepend(svg);
  root.prepend(svg2);
  const S = {
    root,
    line: -1e9,
    top: 0,
    W: 0,
    H: 0,
    glad: 0,
    lit: false,
    home: [0, 0, 1],
    max: 0,
    chimney: () => [S.W * 0.79, S.H * 0.275],
    door: () => [S.W * 0.45, S.H * 0.93],
  };
  let first;
  let links = [];
  let last;
  let P = {};
  let knots = [];
  let moving = [];
  let stops = [];
  let drop = null;
  const fall = { on: false, y: 0, r: 0, vy: 0, vr: 0 };
  // Measure everything again when the size changes.
  // Work out where every part and the thread lie at this window size.
  const measure = () => {
    S.W = root.clientWidth;
    S.H = innerHeight;
    S.top = place(root).y;
    S.max = S.top / S.H - 1;
    const { W, H } = S;
    const tall = matchMedia('(max-aspect-ratio:1/1)').matches;
    const cw = Math.min(1180, W - (tall ? 40 : 72));
    const x0 = (W - cw) / 2;
    S.tall = tall;
    wrap.style.height = calm ? '' : H * (1 + PIN) + 'px';
    svg.replaceChildren();
    svg2.replaceChildren();
    const put = (e, x, y, w, h) => {
      e.style.left = x + 'px';
      e.style.top = y + 'px';
      e.style.width = w + 'px';
      if (h) {
        e.style.height = h + 'px';
      }
      return { x, y, w, h };
    };
    const G = place(wrap, root).y;
    const k = tall ? 0.72 : 1;
    let B;
    let C;
    let D;
    if (tall) {
      B = put(board, x0, H * 0.275, cw * 0.6, H * 0.085);
      const w = (cw - 34) / 2;
      const h = H * 0.205;
      const y = H * 0.405;
      const y2 = y + h + 34;
      C = [
        [x0, y],
        [x0 + w + 34, y],
        [x0 + w + 34, y2],
        [x0, y2],
      ].map((q, i) => put(cards[i], ...q, w, h));
      D = put(ids[4], x0, y2 + h + 30, cw * 0.74, H * 0.095);
    } else {
      const h = Math.min(H * 0.3, 290);
      const w = Math.min(h * 0.66, (cw - 200) / 5.4);
      const g = (cw - w * 5.35) / 4;
      const y = H * 0.475;
      B = put(board, x0, H * 0.15, Math.min(330, cw * 0.32), Math.min(128, H * 0.15));
      C = cards.map((e, i) => put(e, x0 + i * (w + g), y, w, h));
      D = put(ids[4], x0 + 4 * (w + g), y, w * 1.35, h);
    }
    const mid = (q) => q.y + q.h / 2;
    const up = -G;
    // From the door of the red house down to the board; on a phone it keeps to the right edge, away from the words.
    const [dx, dy] = S.door();
    const d0 = [dx, up - H + dy];
    const cx0 = B.x + B.w * 0.5;
    first = thread(
      svg,
      tall
        ? [
            d0,
            [W * 0.58, up + 6],
            [W * 0.8, up + G * 0.34],
            [W - 22, up + G * 0.72],
            [W - 20, B.y * 0.45],
            [W - 26, mid(B) - 34],
            [W * 0.8, mid(B) + 3],
            [B.x + B.w - 6, mid(B)],
          ]
        : [
            d0,
            [dx + W * 0.05, up + 4],
            [W * 0.6, up + G * 0.26],
            [W * 0.55, up + G * 0.62],
            [W * 0.36, up + G * 0.56],
            [cx0 + 30, up + G * 0.78],
            [cx0 - 6, B.y * 0.35],
            [cx0, B.y + 8],
          ],
      k,
    );
    board.style.transformOrigin = tall ? '100% 50%' : '50% 0';
    // From the board on it is stretched: straight lines, from part to part.
    const mx = (q) => q.x + q.w / 2;
    const over = (a, b) => {
      const y = Math.min(mid(a), b.y + b.h - 14);
      return [
        [mx(a), y],
        [mx(b), y],
      ];
    };
    const down = (a, b, x) => [
      [x, a.y + a.h - 6],
      [x, b.y + 26],
    ];
    links = (
      tall
        ? [down(B, C[0], mx(C[0])), over(C[0], C[1]), down(C[1], C[2], mx(C[1])), over(C[2], C[3]), down(C[3], D, mx(C[3]))]
        : [down(B, C[0], mx(C[0])), over(C[0], C[1]), over(C[1], C[2]), over(C[2], C[3]), over(C[3], D)]
    ).map((q) => thread(svg, q, tall ? 0.75 : 0.95, 1, 0));
    P = { G, B, C, D, low: tall ? null : C[1].y + C[1].h + 52, join: first.point(1) };
    // The way over the ordinary part: always beside the words, never on them.
    const q = (s) => place($(s), root);
    const look = q('.strip');
    const lt = q('#looks .say');
    const vt = q('#voice .say');
    const bo = q('.booth');
    const gt = q('#get .say');
    const box = q('#get .come');
    const night = q('#night');
    const edge = (s) => s * 86;
    const big = tall ? 0.5 : 0.95;
    const sm = tall ? 0.46 : 0.8;
    const R0 = W - 40;
    const end = tall ? [D.x + D.w - 20, G + PIN * H + D.y] : [D.x + D.w / 2, G + PIN * H + P.low];
    const hx = box.x + box.w * (tall ? 0.77 : 0.745);
    const beside = tall ? R0 : Math.min(W - edge(big), vt.x + vt.w * 1.12);
    const RB = tall ? W - 40 : Math.min(W - edge(sm), bo.x + bo.w + 92);
    knots = [
      [end[1], end[0], sm, 'proud'],
      [lt.y + lt.h * 0.55, tall ? R0 : x0 + cw * 0.7, sm, 'proud'],
      [look.y - 30, tall ? R0 : x0 + cw * 0.66, sm, 'curious', 0],
      [look.y + look.h, tall ? R0 : x0 + cw * 0.72, sm, 'curious', 0],
      [vt.y + vt.h * 0.55, beside, big, 'curious'],
      [vt.y + vt.h * 0.98, beside, big, 'sing', 0],
      [bo.y + bo.h * 0.42, RB, big, 'proud', tall ? 0 : 2],
      [bo.y + bo.h, RB, big, 'curious'],
      [gt.y + gt.h * 0.5, tall ? R0 : W - edge(sm) - 14, sm, 'proud', tall ? 0 : 2],
      [gt.y + gt.h, tall ? R0 : x0 + cw * 0.84, sm, 'curious'],
      [box.y + box.h * 0.45, hx, box.w * 0.00105 * (tall ? 1.25 : 1), 'proud', 2, 1],
      [box.y + box.h, hx, sm, 'proud', 2, 1],
    ];
    // The last thread goes on exactly where the one in the picture ends, and runs into the chimney.
    const [cx, cy] = S.chimney();
    const at2 = (x, y) => [box.x + (box.w * x) / 1800, box.y + (box.h * y) / 1012];
    const to = night.y + cy + 10;
    const fall = to - box.y - box.h;
    last = thread(
      svg2,
      [
        at2(1190, 301.5),
        at2(1236, 308),
        [box.x + box.w * 0.79, box.y + box.h * 0.4],
        [box.x + box.w * 0.87, box.y + box.h * 0.72],
        [box.x + box.w * 0.8, box.y + box.h * 1.06],
        [lerp(box.x + box.w * 0.66, cx, 0.2), box.y + box.h + fall * 0.3],
        [cx + W * (tall ? 0.1 : 0.05), box.y + box.h + fall * 0.6],
        [cx - 6, to - 90],
        [cx, to],
      ],
      tall ? 0.75 : 0.95,
      (box.w * 0.0042) / (8.4 * (tall ? 0.75 : 0.95)),
    );
    stops = { from: box.y + box.h * 0.7, to, night: night.y, box };
    // The finished film: it falls straight down and comes to rest on the edge of the film strip, beside the words.
    const rest = tall ? -4 : 6;
    const a = (Math.abs(rest) * Math.PI) / 180;
    const low = tall ? lt.y + 80 : look.y + 6;
    drop = {
      y: low - ((D.h / 2) * Math.cos(a) + (D.w / 2) * Math.sin(a)) - (G + PIN * H + D.y + D.h / 2),
      rest,
      go: G + PIN * H + H * 0.2,
      hang: G + PIN * H + H * 0.01,
    };
    svg2.setAttribute('width', W);
    svg2.setAttribute('height', root.offsetHeight);
    moving = $$('[data-come]', root).map((e) => ({ e, ...place(e, root) }));
    seen = null;
  };
  S.refresh = measure;
  // How far the page has been held still by parts that stay while you scroll.
  S.held = (y) => (calm ? 0 : Math.min(-S.H, y) + clamp(y - P.G, 0, PIN * S.H));
  const START = 0.13;
  const EACH = 0.158;
  const phase = (u, i) => [ramp(u, START + i * EACH, START + i * EACH + 0.085), clamp((u - START - i * EACH - 0.06) / 0.095)];
  // The finished film tilts, lets go, falls, bounces and stays; scroll back and it flies up to its place again.
  const film = ids[4];
  const tumble = (dt) => {
    const eye = scrollY - S.top;
    if (calm) {
      film.style.transform = '';
      return;
    }
    const go = eye > drop.go && S.u >= 1;
    const tilt = ramp(eye, drop.hang, drop.go) * 15;
    const f = fall;
    if (go && !f.on) {
      f.on = true;
      f.vy = 0;
      f.vr = -30;
    } else if (!go && f.on) {
      f.on = false;
    }
    if (f.on) {
      const n = 4;
      for (let i = 0; i < n; i++) {
        const d = dt / n;
        f.vy += 2300 * d;
        f.y += f.vy * d;
        f.r += f.vr * d;
        if (f.y >= drop.y) {
          f.y = drop.y;
          if (f.vy > 0) {
            f.vy = f.vy > 130 ? -f.vy * 0.34 : 0;
          }
          f.vr = f.vr * 0.7;
        }
        if (f.y > drop.y - 8) {
          f.vr += ((drop.rest - f.r) * 120 - f.vr * 13) * d;
        }
      }
    } else {
      const k = 1 - Math.exp(-dt * 9);
      f.y -= f.y * k;
      f.r += (tilt - f.r) * k;
      f.vy = 0;
      f.vr = 0;
    }
    return Math.abs(f.y) + Math.abs(f.r) > 0.05;
  };
  // One frame: how far the eye has read decides everything.
  let last0 = 0;
  let seen = null;
  const step = (n) => {
    const dt = Math.min(0.05, (n - last0) / 1000);
    last0 = n;
    const y = scrollY - S.top;
    const want = y + S.H * LINE;
    const far = Math.abs(want - S.line) > S.H * 1.4;
    S.line = calm || far ? want : S.line + (want - S.line) * (1 - Math.exp(-dt * 7));
    if (Math.abs(want - S.line) < 0.05) {
      S.line = want;
    }
    S.glad *= Math.exp(-dt * 1.6);
    if (Math.abs(S.line - (seen ?? 1e9)) > 0.1) {
      seen = S.line;
      const { H } = S;
      const eye = (S.eye = S.line - H * LINE);
      const u = (S.u = calm ? 1 : clamp((eye - P.G) / (PIN * H)));
      // The pipe reaches the board while the part comes up; then the idea is handed from one to the next.
      S.f = calm ? 1 : clamp((S.line - 20) / (P.G + P.B.y + 20));
      first.show(S.f);
      const s = 1 - ramp(u, 0, START);
      const grow = S.tall ? 0.04 : Math.min(0.42, (S.W / 1440) * 0.3);
      board.style.transform = `scale(${1 + grow * s}) rotate(${-2.6 * s}deg)`;
      board.classList.toggle('lit', S.f >= 1);
      ids.forEach((e, i) => {
        if (i === 4 && S.loose) {
          return;
        }
        const [a, b] = phase(u, i);
        const b1 = 1 - Math.pow(1 - b, 3);
        const over = b > 0 && b < 1 ? Math.sin(b * Math.PI) * 0.05 : 0;
        links[i].show(a);
        e.style.opacity = Math.min(1, b * 2.4);
        e.style.transform = `rotate(${(1 - b1) * (i % 2 ? -17 : 17)}deg) translateY(${(1 - b1) * -46}px) scale(${0.82 + 0.18 * b1 + over})`;
        const on = b >= 1;
        if (on !== !!e.on) {
          e.on = on;
          if (on) {
            S.glad = 1;
          }
        }
      });
      const w = calm ? 1 : clamp((S.line - stops.from - 10) / (stops.to - stops.from));
      last.show(w);
      S.lit = w >= 1;
      S.w = w;
      S.dusk = ramp(S.line, stops.box.y + stops.box.h * 0.9, stops.night);
      // Parts come up into place, and fold away again when they leave; it works the same in both directions.
      for (const m of moving) {
        const a = m.y - eye;
        const k = calm ? 1 : ramp(H - a, H * 0.04, H * 0.42);
        const o = calm ? 0 : ramp(-(a + m.h) + H * 0.3, 0, H * 0.3);
        m.e.style.setProperty('--k', k.toFixed(4));
        m.e.style.setProperty('--o', o.toFixed(4));
      }
    }
    S.loose = S.u >= 1 && tumble(dt);
    if (S.loose) {
      film.style.opacity = 1;
      film.style.transform = `translateY(${fall.y.toFixed(1)}px) rotate(${fall.r.toFixed(2)}deg)`;
    }
    requestAnimationFrame(step);
  };
  // Where the goldfish wants to be now, in page pixels. `top` is the real upper edge of the window on the page.
  S.road = (top) => {
    const { W, H, line: l, eye, tall } = S;
    const s = eye / H + S.max + 1;
    const sm = tall ? 0.5 : 0.8;
    const beside = (p, x, y, o = {}) => ({ x, y, size: tall ? 0.46 : 0.66, z: 2, feel: 'curious', ...o });
    // Morning: once around the headline between the flying pictures.
    if (s < S.max) {
      const k = clamp((s - S.from) / (S.max - S.from));
      const q = through([
        [S.home[0], S.home[1]],
        [W * 0.1, H * (tall ? 0.52 : 0.56)],
        [W * (tall ? 0.12 : 0.13), H * (tall ? 0.47 : 0.24)],
        [W * 0.5, H * (tall ? 0.465 : 0.12)],
        [W * (tall ? 0.87 : 0.87), H * (tall ? 0.48 : 0.26)],
        [W * (tall ? 0.84 : 0.8), H * 0.62],
        [W * (tall ? 0.84 : 0.7), H * 0.86],
      ])(k);
      return { x: q[0], y: q[1] + top, size: lerp(S.home[2], tall ? 0.55 : 0.9, ramp(k, 0, 0.2)), z: 2, feel: k > 0.15 ? 'proud' : 'curious' };
    }
    const p1 = first.point(S.f);
    const off = tall ? -26 : 58;
    if (l < P.G + P.B.y + 20 || s < S.max + 0.3) {
      const k = ramp(l, -H * (1 - LINE), 40);
      const b = [W * (tall ? 0.84 : 0.7), -H * 0.14];
      return beside(0, lerp(b[0], p1.x + off, k), lerp(b[1], p1.y + P.G + (tall ? 68 : -34), k), {
        pull: k >= 1,
        to: -Math.sign(off),
        size: lerp(tall ? 0.55 : 0.9, tall ? 0.46 : 0.66, k),
      });
    }
    const y0 = P.G + clamp(top - P.G, 0, PIN * H);
    if (eye < P.G + PIN * H) {
      let i = 0;
      while (i < 4 && S.u > START + (i + 1) * EACH) {
        i++;
      }
      const a = phase(S.u, i)[0];
      const p = links[i].point(a);
      if (S.u < START - 0.02) {
        const k = ramp(S.u, 0, START);
        return beside(
          0,
          lerp(p1.x + off, tall ? W * 0.74 : p.x + 60, k) + (tall ? 0 : Math.sin(k * Math.PI) ** 0.6 * (P.B.w * 0.62 + 70)),
          y0 + lerp(p1.y + (tall ? 68 : -34), p.y, k) + (tall ? Math.sin(k * Math.PI) * H * 0.1 : 0),
          { baton: true },
        );
      }
      return tall
        ? beside(
            0,
            ...[
              [W * 0.74, P.C[0].y + P.C[0].h * 0.4],
              [W * 0.74, P.C[2].y + P.C[2].h * 0.45],
              [W * 0.26, P.C[3].y + P.C[3].h * 0.45],
              [W * 0.72, P.D.y + P.D.h * 0.5],
              [W * 0.9, P.D.y + P.D.h * 0.3],
            ][i].map((v, j) => (j ? v + y0 : v)),
            { baton: true, feel: S.glad > 0.3 ? 'proud' : 'curious' },
          )
        : beside(0, p.x + (i === 0 ? 74 : 0), i === 0 ? y0 + p.y : y0 + P.low + 6, {
            size: 0.8,
            baton: true,
            feel: S.glad > 0.3 ? 'proud' : 'curious',
            to: -1,
          });
    }
    const e = stops.from + 10;
    if (l < e) {
      let i = 0;
      while (i < knots.length - 2 && l >= knots[i + 1][0]) {
        i++;
      }
      const a = knots[i];
      const b = knots[i + 1];
      const k = ramp(l, a[0], b[0]);
      return {
        x: lerp(a[1], b[1], k),
        y: Math.max(l, knots[0][0]),
        size: lerp(a[2], b[2], k),
        z: a[4] ?? 2,
        feel: k < 0.5 ? a[3] : b[3],
        dark: !!b[5],
      };
    }
    // Evening: down along the last pipe, then home into the bowl.
    const p = last.point(S.w);
    return beside(0, p.x + (tall ? -44 : -62), p.y - 20, { pull: true, to: 1, size: sm * 0.9, dark: true, home: l > stops.to + H * 0.1 });
  };
  S.nightTop = () => stops.night;
  S.from = 5.9;
  measure();
  let wasFlat = document.documentElement.classList.contains('flat');
  new MutationObserver(() => {
    const isFlat = document.documentElement.classList.contains('flat');
    if (isFlat && !wasFlat) {
      measure();
    }
    wasFlat = isFlat;
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  const again = () => measure();
  addEventListener('resize', again);
  document.fonts.ready.then(again);
  addEventListener('load', again);
  requestAnimationFrame(step);
  stars(
    () => document.documentElement.classList.contains('night') && scrollY + innerHeight > S.top,
    () => clamp((stops.night + S.top - scrollY) / innerHeight - 0.35),
  );
  // The night version: one button, remembered on this computer.
  const lamp = $('#lamp');
  const dark = (on) => {
    document.documentElement.classList.toggle('night', on);
    lamp.setAttribute('aria-pressed', on);
    lamp.title = on ? 'Day version' : 'Night version';
  };
  let kept;
  try {
    kept = localStorage.getItem('aideos-night');
  } catch {
    kept = null; // Storage is blocked: start with the day version.
  }
  dark(kept === '1');
  lamp.onclick = () => {
    const on = !document.documentElement.classList.contains('night');
    dark(on);
    S.glad = 1;
    S.spin = 1;
    try {
      localStorage.setItem('aideos-night', on ? 1 : 0);
    } catch (e) {
      console.debug('day or night is not remembered:', e.name);
    }
  };
  strip(() => {
    S.glad = 1;
    S.spin = 1;
  });
  touch();
  const cp = $('#copy');
  const say = (x) => ($('em', cp).textContent = x);
  cp.onclick = () => {
    if (!navigator.clipboard) {
      say('Select and copy');
      return;
    }
    navigator.clipboard
      .writeText($('code', cp).textContent)
      .then(() => {
        say('Copied');
        cp.classList.add('ok');
        const b = $('em', cp).getBoundingClientRect();
        sparks(b.x + b.width / 2, b.y + b.height / 2, 18);
        S.glad = 1;
        S.spin = 1;
        setTimeout(() => {
          say('Copy');
          cp.classList.remove('ok');
        }, 1800);
      })
      .catch(() => say('Select and copy'));
  };
  return S;
}
