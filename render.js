'use strict';
// Shared by the page and the render worker: colours, and stroking a range of the walk.

const HUES = Array.from({ length: 360 }, (_, h) => `hsl(${h} 90% 62%)`);
const MIN_MOVE = 0.6;   // device px: a point closer than this to the last one drawn is merged into the next

// P: { col: 'log' | 'lin', cyc, N, glow, lw }
function hueOf(i, P) {
  const t = P.col === 'log' ? Math.log10(i + 1) * P.cyc : (i / P.N) * P.cyc;
  return Math.floor((t - Math.floor(t)) * 360) % 360;
}

// Stroke segments i0..i1-1 (point i to point i + 1) at transform T, batched by colour.
// Once the walk is zoomed out, many steps are smaller than a pixel; those are merged so
// the cost follows the pixels the walk covers rather than its number of steps.
function renderRange(g, xs, ys, T, i0, i1, P) {
  if (i1 <= i0) return;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.globalCompositeOperation = P.glow ? 'lighter' : 'source-over';
  g.globalAlpha = P.glow ? 0.45 : 1;
  g.lineWidth = P.lw;
  const s = T.s, ox = T.ox, oy = T.oy;
  let hue = hueOf(i0, P);
  g.strokeStyle = HUES[hue];
  g.beginPath();
  let lx = xs[i0] * s + ox, ly = oy - ys[i0] * s, px = lx, py = ly, pending = false;
  g.moveTo(lx, ly);
  for (let i = i0; i < i1; i++) {
    const h = hueOf(i, P);
    if (h !== hue) {
      if (pending) g.lineTo(px, py);
      g.stroke();
      hue = h;
      g.strokeStyle = HUES[h];
      g.beginPath();
      lx = xs[i] * s + ox;
      ly = oy - ys[i] * s;
      g.moveTo(lx, ly);
      pending = false;
    }
    px = xs[i + 1] * s + ox;
    py = oy - ys[i + 1] * s;
    if (Math.abs(px - lx) < MIN_MOVE && Math.abs(py - ly) < MIN_MOVE) { pending = true; continue; }
    g.lineTo(px, py);
    lx = px;
    ly = py;
    pending = false;
  }
  if (pending) g.lineTo(px, py);
  g.stroke();
}

// Pixel mode, for once steps are a few device pixels or less: plotting is far cheaper than
// stroking thousands of tiny path segments, and looks the same at that size.
function hslToRgb(h, s, l) {
  const k = n => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = n => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
  return [f(0), f(8), f(4)];
}
const RGB = Array.from({ length: 360 }, (_, h) => hslToRgb(h, 0.9, 0.62));

// Plot segments i0..i1-1 into an RGBA buffer of size W x H with a square pen of P.pen pixels.
// Returns the changed rectangle, or null.
function plotRange(buf, W, H, xs, ys, T, i0, i1, P) {
  if (i1 <= i0) return null;
  const s = T.s, ox = T.ox, oy = T.oy, pen = P.pen, lo = -(pen >> 1), add = P.glow ? 0.3 : 0;
  let rx0 = W, ry0 = H, rx1 = -1, ry1 = -1;
  let lastX = -1e9, lastY = -1e9, lastHue = -1;
  let ax = xs[i0] * s + ox, ay = oy - ys[i0] * s;
  for (let i = i0; i < i1; i++) {
    const hue = hueOf(i, P), c = RGB[hue];
    const bx = xs[i + 1] * s + ox, by = oy - ys[i + 1] * s;
    const steps = Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay)));
    for (let k = steps ? 1 : 0; k <= steps; k++) {
      const X = Math.round(steps ? ax + ((bx - ax) * k) / steps : bx) + lo;
      const Y = Math.round(steps ? ay + ((by - ay) * k) / steps : by) + lo;
      if (X === lastX && Y === lastY && hue === lastHue) continue;
      lastX = X; lastY = Y; lastHue = hue;
      const x0 = Math.max(0, X), y0 = Math.max(0, Y), x1 = Math.min(W - 1, X + pen - 1), y1 = Math.min(H - 1, Y + pen - 1);
      if (x0 > x1 || y0 > y1) continue;
      if (x0 < rx0) rx0 = x0;
      if (y0 < ry0) ry0 = y0;
      if (x1 > rx1) rx1 = x1;
      if (y1 > ry1) ry1 = y1;
      for (let y = y0; y <= y1; y++) {
        for (let o = (y * W + x0) * 4, e = (y * W + x1) * 4; o <= e; o += 4) {
          if (add) { buf[o] += c[0] * add; buf[o + 1] += c[1] * add; buf[o + 2] += c[2] * add; }
          else { buf[o] = c[0]; buf[o + 1] = c[1]; buf[o + 2] = c[2]; }
          buf[o + 3] = 255;
        }
      }
    }
    ax = bx; ay = by;
  }
  return rx1 < 0 ? null : { x: rx0, y: ry0, w: rx1 - rx0 + 1, h: ry1 - ry0 + 1 };
}
