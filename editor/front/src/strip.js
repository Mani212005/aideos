// File Description: the film strip of looks: it runs slowly from left to right; a click on a frame opens it large, still as film.
// Inputs and outputs: .strip with one button for each frame, #frame (the dialog) -> movement, drag, and the large view
// Used by: editor/front/src/page.js.
import { lerp, calm, $, $$ } from './kit.js';
const EASE = 'cubic-bezier(.16,1,.3,1)';
const mod = (a, n) => ((a % n) + n) % n;
// Start the strip; cheer runs when a frame is opened.
export function strip(cheer) {
  const box = $('.strip');
  const reel = $('.reel', box);
  const own = $$('button', reel);
  const N = own.length;
  let x = 0;
  let v = 0;
  let speed = 0;
  let hold = false;
  let drag = null;
  let moved = 0;
  let last = 0;
  let seen = false;
  let fw = 1;
  // Enough copies to fill any window; only the middle set is there for keyboard and screen reader.
  const clone = (b) => {
    const c = b.cloneNode(true);
    c.tabIndex = -1;
    c.setAttribute('aria-hidden', 'true');
    return c;
  };
  const before = calm ? [] : own.map(clone);
  const after = calm ? [] : own.map(clone);
  if (!calm) {
    reel.prepend(...before);
    reel.append(...after);
  }
  const all = [...before, ...own, ...after];
  const size = () => {
    fw = own[0].offsetWidth;
    put();
  };
  const put = () => {
    if (calm) {
      return;
    }
    const L = N * fw;
    const lo = Math.min(L, innerWidth / 2) - 2 * L;
    reel.style.transform = `translate3d(${(mod(x - lo, L) + lo).toFixed(2)}px,0,0)`;
  };
  new IntersectionObserver((e) => {
    seen = e[0].isIntersecting;
  }).observe(box);
  // The strip runs by itself, slows down under the pointer, and can be pulled.
  const step = (n) => {
    requestAnimationFrame(step);
    const dt = Math.min(0.05, (n - last) / 1000);
    last = n;
    if (!seen || big.open) {
      return;
    }
    speed = lerp(speed, calm || hold ? 0 : fw * 0.085, 1 - Math.exp(-dt * 4));
    if (!drag) {
      x += (speed + v) * dt;
      v *= Math.exp(-dt * 2.6);
    }
    put();
  };
  box.addEventListener('pointerenter', (e) => {
    hold = e.pointerType === 'mouse';
  });
  box.addEventListener('pointerleave', () => {
    hold = false;
  });
  box.addEventListener('pointerdown', (e) => {
    if (e.button) {
      return;
    }
    drag = { x: e.clientX, t: e.timeStamp };
    moved = 0;
    v = 0;
  });
  addEventListener('pointermove', (e) => {
    if (!drag) {
      return;
    }
    const d = e.clientX - drag.x;
    moved += Math.abs(d);
    x += d;
    v = lerp(v, d / Math.max(0.008, (e.timeStamp - drag.t) / 1000), 0.4);
    drag = { x: e.clientX, t: e.timeStamp };
  });
  for (const t of ['pointerup', 'pointercancel']) {
    addEventListener(t, () => {
      drag = null;
    });
  }
  // Tab to a frame brings it to the middle.
  own.forEach((b, i) =>
    b.addEventListener('focus', () => {
      if (!b.matches(':focus-visible')) {
        return;
      }
      hold = true;
      if (calm) {
        return;
      }
      box.scrollLeft = 0;
      x = innerWidth / 2 - N * fw - fw * (i + 0.5);
      put();
    }),
  );
  box.addEventListener('focusout', () => {
    hold = false;
  });
  // The large view: the same strip, big, with the neighbours at both sides.
  const big = $('#frame');
  const track = $('.big', big);
  const name = $('#framename');
  const pics = own.map((b) => ({ src: $('img', b).src, alt: $('img', b).alt, name: b.dataset.name }));
  let at = 0;
  let from = null;
  let busy = false;
  const fill = () => {
    track.replaceChildren(
      ...[-2, -1, 0, 1, 2].map((k) => {
        const p = pics[mod(at + k, N)];
        const d = document.createElement('div');
        const i = new Image();
        i.src = p.src;
        i.alt = k ? '' : p.alt;
        i.draggable = false;
        d.append(i);
        d.onclick = (e) => {
          e.stopPropagation();
          if (k) {
            go(k);
          }
        };
        return d;
      }),
    );
    name.textContent = pics[at].name;
  };
  const go = (k) => {
    if (busy) {
      return;
    }
    busy = true;
    k = Math.sign(k);
    const w = track.children[2].offsetWidth;
    at = mod(at + k, N);
    cheer();
    const end = () => {
      fill();
      busy = false;
    };
    if (calm) {
      return end();
    }
    name.textContent = pics[at].name;
    track.animate([{ transform: 'none' }, { transform: `translateX(${-k * w}px)` }], { duration: 520, easing: EASE }).finished.then(end, end);
  };
  // Where the large strip has to be so that its middle frame lies exactly on the small one.
  const small = () => {
    const a = from.getBoundingClientRect();
    const b = track.children[2].getBoundingClientRect();
    return {
      transform: `translate(${a.x + a.width / 2 - b.x - b.width / 2}px,${a.y + a.height / 2 - b.y - b.height / 2}px) scale(${a.width / b.width})`,
    };
  };
  const open = (b, i) => {
    from = b;
    at = i;
    fill();
    big.showModal();
    big.classList.add('on');
    cheer();
    if (!calm) {
      track.animate([small(), { transform: 'none' }], { duration: 620, easing: EASE });
    }
  };
  const shut = () => {
    if (!big.open || busy) {
      return;
    }
    big.classList.remove('on');
    const end = () => {
      busy = false;
      big.close();
      own[all.indexOf(from) % N].focus({ preventScroll: true });
    };
    if (calm) {
      return end();
    }
    busy = true;
    from = all
      .filter((b, i) => i % N === at)
      .map((b) => [Math.abs(b.getBoundingClientRect().x + fw / 2 - innerWidth / 2), b])
      .sort((a, b) => a[0] - b[0])[0][1];
    track.animate([{ transform: 'none' }, small()], { duration: 380, easing: 'cubic-bezier(.5,0,.2,1)', fill: 'forwards' }).finished.then((a) => {
      end();
      a.cancel();
    }, end);
  };
  all.forEach((b, i) => {
    b.onclick = () => {
      if (moved < 8) {
        open(b, i % N);
      }
    };
    $('img', b).draggable = false;
  });
  $('.prev', big).onclick = () => go(-1);
  $('.next', big).onclick = () => go(1);
  $('.shut', big).onclick = shut;
  for (const t of ['wheel', 'touchmove']) {
    big.addEventListener(t, (e) => e.preventDefault(), { passive: false });
  }
  big.addEventListener('cancel', (e) => {
    e.preventDefault();
    shut();
  });
  big.addEventListener('click', (e) => {
    if (e.target === big) {
      shut();
    }
  });
  big.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') {
      go(1);
    }
    if (e.key === 'ArrowLeft') {
      go(-1);
    }
  });
  addEventListener('resize', size);
  size();
  x = fw * 0.4;
  put();
  requestAnimationFrame(step);
}
