'use strict';
// Renders whole layers off the main thread: steps [0, n) at a transform. Returns an ImageBitmap
// (vector mode) or an RGBA pixel buffer (pixel mode, see plotRange).
importScripts('render.js');

let xs = null, ys = null;
self.onmessage = e => {
  const m = e.data;
  if (m.type === 'path') { xs = m.xs; ys = m.ys; return; }
  if (m.P.pix) {
    const buf = new Uint8ClampedArray(m.W * m.H * 4);
    plotRange(buf, m.W, m.H, xs, ys, m.T, 0, m.n, m.P);
    self.postMessage({ id: m.id, pixels: buf.buffer }, [buf.buffer]);
    return;
  }
  const c = new OffscreenCanvas(m.W, m.H);
  renderRange(c.getContext('2d'), xs, ys, m.T, 0, m.n, m.P);
  const bitmap = c.transferToImageBitmap();
  self.postMessage({ id: m.id, bitmap }, [bitmap]);
};
