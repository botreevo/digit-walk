'use strict';
// Digit Walk: each digit of a constant, written in a chosen base, is one step.
//
// Rendering: each layer is a <canvas> drawn at a fixed transform. New steps are stroked onto
// the visible layer, and zooming is a CSS transform on it, so the page never repaints the
// whole screen per frame. Where the walk will next need to zoom depends only on the walk, so
// the layer for the next zoom is rendered in advance by a worker (render-worker.js).

const $ = id => document.getElementById(id);

const NAMES = { pi: 'π', e: 'e', sqrt2: '√2', sqrt3: '√3', phi: 'φ', ln2: 'ln 2', champernowne: 'Champernowne', random: 'random digits' };
const DEFAULTS = { c: 'pi', b: 10, d: 'abs', n: 100000, pace: 5, col: 'log', cyc: 1, glow: 0 };
const C0 = 10;            // progress scale: log10(1 + n / C0), so the first steps are near-linear
const MARGIN = 0.15;      // zoom when the head comes this close (fraction of min(w, h)) to the edge
const REFIT = 0.55;       // after a zoom the walk fills this fraction of the view
const zoomMs = () => Math.min(500, Math.max(150, cfg.pace * 90));

let W = 0, H = 0, dpr = 1;
const pool = [...document.querySelectorAll('canvas.layer')];   // 3: current, previous (during a zoom), next

const cfg = { ...DEFAULTS };
const st = {
  digits: null, N: 0, xs: null, ys: null,
  nDrawn: 0, p: 0, playing: true, s0: 1,
  vp: { x0: 0, y0: 0, x1: 1, y1: 1 },  // the part of the screen the walk is fitted into
  gen: 0,          // bumped whenever pending renders become stale
  cur: null,       // layer { el, g, T, n } that new steps go onto
  prev: null,      // layer shown while zooming out of it
  next: null,      // upcoming zoom { i, T, layer }: at step i the view moves to T
  sbb: null,       // bounding box of the steps scanned so far for upcoming zooms
  V: null,         // the view being shown
  anim: null,      // { from, to, t0, dur }
  waiting: false,  // a layer the walk needs is still being rendered
  framed: false,
};

// ---------- settings <-> URL hash ----------

function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  const num = (k, lo, hi) => {
    const v = Number(h.get(k));
    return h.has(k) && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : DEFAULTS[k];
  };
  cfg.c = NAMES[h.get('c')] ? h.get('c') : DEFAULTS.c;
  cfg.b = Math.round(num('b', 2, 64));
  cfg.d = h.get('d') === 'turn' ? 'turn' : 'abs';
  cfg.n = [1e3, 1e4, 1e5, 1e6].includes(num('n', 1e3, 1e6)) ? num('n', 1e3, 1e6) : DEFAULTS.n;
  cfg.pace = num('pace', 1, 20);
  cfg.col = h.get('col') === 'lin' ? 'lin' : 'log';
  cfg.cyc = num('cyc', 0.25, 4);
  cfg.glow = num('glow', 0, 1) ? 1 : 0;
}

function writeHash() {
  const h = new URLSearchParams();
  for (const k of Object.keys(DEFAULTS)) if (cfg[k] !== DEFAULTS[k]) h.set(k, cfg[k]);
  const s = h.toString();
  history.replaceState(null, '', s ? '#' + s : location.pathname + location.search);
}

function syncControls() {
  $('const').value = cfg.c;
  $('base').value = cfg.b;
  $('dir').value = cfg.d;
  $('steps').value = String(cfg.n);
  $('pace').value = cfg.pace;
  $('colour').value = cfg.col;
  $('cycles').value = cfg.cyc;
  $('glow').checked = !!cfg.glow;
  updateLabels();
}

function updateLabels() {
  $('baseVal').textContent = $('base').value;
  $('paceVal').textContent = $('pace').value + ' s/dec';
  $('cyclesVal').textContent = '×' + $('cycles').value;
}

// ---------- digits (Web Worker) ----------

let worker = null, jobId = 0;
const cache = new Map();

function requestDigits() {
  const key = `${cfg.c}|${cfg.b}|${cfg.n}`;
  if (cache.has(key)) return Promise.resolve(cache.get(key));
  if (worker) worker.terminate();   // drop any computation we no longer want
  worker = new Worker('digits.js');
  const id = ++jobId;
  const busy = $('busy');
  const t0 = performance.now();
  const showBusy = setTimeout(() => {
    busy.hidden = false;
    busy.textContent = `Computing ${cfg.n.toLocaleString()} digits of ${NAMES[cfg.c]} in base ${cfg.b}…`;
  }, 150);
  return new Promise((resolve, reject) => {
    worker.onmessage = e => {
      if (e.data.id !== id) return;
      clearTimeout(showBusy);
      busy.hidden = true;
      if (e.data.error) { busy.hidden = false; busy.textContent = 'Error: ' + e.data.error; return reject(new Error(e.data.error)); }
      if (cfg.c !== 'random') cache.set(key, e.data.digits);
      console.log(`digits ${key} in ${Math.round(performance.now() - t0)} ms`);
      resolve(e.data.digits);
    };
    worker.onerror = e => { clearTimeout(showBusy); busy.hidden = false; busy.textContent = 'Error: ' + e.message; reject(e); };
    worker.postMessage({ id, name: cfg.c, base: cfg.b, count: cfg.n });
  });
}

let loadSeq = 0;
async function load() {
  const seq = ++loadSeq;
  writeHash();
  drawCompass();
  let digits;
  try { digits = await requestDigits(); } catch (e) { console.error(e); return; }
  if (seq !== loadSeq) return;
  st.digits = digits;
  st.N = digits.length;
  buildPath();
  sendPath();
  buildTicks();
  restart();
}

// ---------- geometry ----------

function stepTable() {
  const b = cfg.b, ang = [];
  for (let d = 0; d < b; d++) {
    ang.push(cfg.d === 'abs' ? (2 * Math.PI * d) / b : ((2 * d - (b - 1)) * Math.PI) / b);
  }
  const snap = v => (Math.abs(v) < 1e-12 ? 0 : v);
  return { ang, cos: ang.map(a => snap(Math.cos(a))), sin: ang.map(a => snap(Math.sin(a))) };
}

function buildPath() {
  const N = st.N, dg = st.digits;
  const xs = new Float64Array(N + 1), ys = new Float64Array(N + 1);
  const t = stepTable();
  let x = 0, y = 0;
  if (cfg.d === 'abs') {
    for (let i = 0; i < N; i++) { x += t.cos[dg[i]]; y += t.sin[dg[i]]; xs[i + 1] = x; ys[i + 1] = y; }
  } else {
    let h = Math.PI / 2;
    for (let i = 0; i < N; i++) { h += t.ang[dg[i]]; x += Math.cos(h); y += Math.sin(h); xs[i + 1] = x; ys[i + 1] = y; }
  }
  st.xs = xs; st.ys = ys;
}

// A transform maps world (x, y) to device pixels: (x * s + ox, oy - y * s).
const vpMid = () => ({ x: (st.vp.x0 + st.vp.x1) / 2, y: (st.vp.y0 + st.vp.y1) / 2 });
const centred = (cx, cy, s) => { const m = vpMid(); return { s, ox: m.x - cx * s, oy: m.y + cy * s }; };
const centreOf = T => { const m = vpMid(); return { x: (m.x - T.ox) / T.s, y: (T.oy - m.y) / T.s }; };

function fit(bb, frac, maxS) {
  const w = Math.max(bb.x1 - bb.x0, 1), h = Math.max(bb.y1 - bb.y0, 1);
  const s = Math.min(((st.vp.x1 - st.vp.x0) * frac) / w, ((st.vp.y1 - st.vp.y0) * frac) / h, maxS);
  return centred((bb.x0 + bb.x1) / 2, (bb.y0 + bb.y1) / 2, s);
}

function bboxTo(n) {
  const bb = { x0: 0, x1: 0, y0: 0, y1: 0 };
  const xs = st.xs, ys = st.ys;
  for (let i = 1; i <= n; i++) {
    const x = xs[i], y = ys[i];
    if (x < bb.x0) bb.x0 = x; else if (x > bb.x1) bb.x1 = x;
    if (y < bb.y0) bb.y0 = y; else if (y > bb.y1) bb.y1 = y;
  }
  return bb;
}

// ---------- rendering ----------

function lineWidth(s) { return Math.max(0.8 * dpr, Math.min(3 * dpr, s * 0.1)); }
const PIX_S = 2.5;   // pixel mode below this many CSS px per step
const params = s => ({
  col: cfg.col, cyc: cfg.cyc, N: st.N || cfg.n, glow: cfg.glow, lw: lineWidth(s),
  pix: s < PIX_S * dpr, pen: Math.max(1, Math.round(lineWidth(s))),
});

// A layer for steps [0, n) at T, from a render result ({ bitmap } or { pixels }) or empty.
function makeLayer(T, n, res) {
  const used = [st.cur, st.prev, st.next && st.next.layer].filter(Boolean).map(l => l.el);
  const el = pool.find(c => !used.includes(c));
  const g = el.getContext('2d');
  g.globalCompositeOperation = 'source-over';
  g.globalAlpha = 1;
  g.clearRect(0, 0, W, H);
  const layer = { el, g, T, n, pix: null };
  if (params(T.s).pix) {
    const buf = res && res.pixels ? new Uint8ClampedArray(res.pixels) : new Uint8ClampedArray(W * H * 4);
    layer.pix = { buf, img: new ImageData(buf, W, H) };
    if (res) g.putImageData(layer.pix.img, 0, 0);
  } else if (res && res.bitmap) {
    g.drawImage(res.bitmap, 0, 0);
    if (res.bitmap.close) res.bitmap.close();
  }
  return layer;
}

// Whole-layer renders go to the worker one at a time; results for a stale generation are dropped.
let rw = null, rwBusy = null, rwSeq = 0;
const rwQueue = [];
function startRenderWorker() {
  try {
    if (typeof OffscreenCanvas === 'undefined') throw new Error('no OffscreenCanvas');
    rw = new Worker('render-worker.js');
    rw.onmessage = e => renderDone(e.data);
    rw.onerror = e => { console.warn('render worker failed, rendering on the main thread', e.message); rw = null; rwBusy = null; pumpRenders(); };
  } catch (e) {
    console.warn('rendering on the main thread:', e.message);
  }
}
function sendPath() {
  if (!rw) return;
  const xs = st.xs.slice(), ys = st.ys.slice();
  rw.postMessage({ type: 'path', xs, ys }, [xs.buffer, ys.buffer]);
}
function requestRender(T, n, onDone) {
  rwQueue.push({ id: ++rwSeq, gen: st.gen, T, n, P: params(T.s), onDone });
  pumpRenders();
}
function pumpRenders() {
  if (rwBusy) return;
  let job;
  while ((job = rwQueue.shift()) && job.gen !== st.gen);
  if (!job) return;
  rwBusy = job;
  if (rw) {
    rw.postMessage({ type: 'render', id: job.id, W, H, T: job.T, n: job.n, P: job.P });
  } else {
    setTimeout(() => {   // fallback: same work on this thread
      if (job.P.pix) {
        const buf = new Uint8ClampedArray(W * H * 4);
        plotRange(buf, W, H, st.xs, st.ys, job.T, 0, job.n, job.P);
        renderDone({ id: job.id, pixels: buf.buffer });
        return;
      }
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      renderRange(c.getContext('2d'), st.xs, st.ys, job.T, 0, job.n, job.P);
      renderDone({ id: job.id, bitmap: c });
    });
  }
}
function renderDone(res) {
  const job = rwBusy;
  rwBusy = null;
  if (job && job.id === res.id && job.gen === st.gen) job.onDone(res);
  else if (res.bitmap && res.bitmap.close) res.bitmap.close();
  pumpRenders();
}

// Starting from step i with the view at T, find the step at which the head nears the edge,
// and the view to move to then. null if the walk ends first.
function scanNext(i, T) {
  const xs = st.xs, ys = st.ys, bb = st.sbb, vp = st.vp;
  const m = MARGIN * Math.min(vp.x1 - vp.x0, vp.y1 - vp.y0);
  while (i < st.N) {
    i++;
    const x = xs[i], y = ys[i];
    if (x < bb.x0) bb.x0 = x; else if (x > bb.x1) bb.x1 = x;
    if (y < bb.y0) bb.y0 = y; else if (y > bb.y1) bb.y1 = y;
    const X = x * T.s + T.ox, Y = T.oy - y * T.s;
    if (X < vp.x0 + m || X > vp.x1 - m || Y < vp.y0 + m || Y > vp.y1 - m) return { i, T: fit(bb, REFIT, T.s), layer: null };
  }
  return null;
}

// Plan the next zoom and have its layer rendered ahead of time.
function planNext(i, T) {
  const nx = st.next = scanNext(i, T);
  if (nx) requestRender(nx.T, nx.i, bm => { if (st.next === nx) nx.layer = makeLayer(nx.T, nx.i, bm); });
}

// Show steps [0, n) at transform T, rendered from scratch.
function rebase(n, T) {
  st.gen++;
  st.nDrawn = n;
  st.p = progressOf(n);
  st.framed = n >= st.N;
  st.prev = null;
  st.next = null;
  st.anim = null;
  st.sbb = bboxTo(n);
  const done = bm => {
    st.cur = makeLayer(T, n, bm);
    st.V = T;
    st.waiting = false;
    planNext(n, T);
  };
  if (n === 0) { st.cur = null; done(null); return; }
  st.waiting = true;   // keep showing the old layer until the new one arrives
  requestRender(T, n, done);
}

function append(a, b) {
  for (const l of [st.cur, st.prev]) {
    if (!l) continue;
    const P = params(l.T.s);
    if (l.pix) {
      const r = plotRange(l.pix.buf, W, H, st.xs, st.ys, l.T, a, b, P);
      if (r) l.g.putImageData(l.pix.img, 0, 0, r.x, r.y, r.w, r.h);
    } else {
      renderRange(l.g, st.xs, st.ys, l.T, a, b, P);
    }
    l.n = b;
  }
}

function startAnim(to, dur) { st.anim = { from: st.V, to, t0: performance.now(), dur }; }

// Advance the walk to step `target`. Returns false if it had to stop at a zoom whose layer isn't ready.
function advanceTo(target) {
  while (st.nDrawn < target) {
    const nx = st.next;
    const stop = nx ? Math.min(target, nx.i) : target;
    append(st.nDrawn, stop);
    st.nDrawn = stop;
    if (nx && stop === nx.i) {
      if (!nx.layer) return false;
      st.prev = st.cur;          // shown, shrinking, while the view zooms out
      st.cur = nx.layer;
      st.next = null;
      startAnim(nx.T, zoomMs());
      planNext(nx.i, nx.T);
    }
  }
  return true;
}

function jumpTo(n) {
  n = Math.max(0, Math.min(st.N, Math.round(n)));
  rebase(n, fit(bboxTo(n), n < 50 ? 1 : 0.8, st.s0));
}

function restart() {
  rebase(0, centred(0, 0, st.s0));
  setPlaying(true);
}

function resize() {
  dpr = window.devicePixelRatio || 1;
  W = Math.round(innerWidth * dpr);
  H = Math.round(innerHeight * dpr);
  for (const c of pool) { c.width = W; c.height = H; }
  // Keep the walk clear of the panel (beside it on wide screens, below it when collapsed on
  // narrow ones) and of the HUD at the bottom.
  const hidden = document.body.classList.contains('hide-ui');
  const panel = $('panel').getBoundingClientRect();
  const collapsed = $('panel').classList.contains('collapsed');
  const left = !hidden && innerWidth >= 900 ? panel.right + 8 : 0;
  const top = !hidden && innerWidth < 900 && collapsed ? panel.bottom + 4 : 0;
  st.vp = { x0: left * dpr, y0: top * dpr, x1: W, y1: H - (hidden ? 0 : 80 * dpr) };
  st.s0 = Math.min(st.vp.x1 - st.vp.x0, st.vp.y1 - st.vp.y0) / 24;
  if (st.xs) {
    st.cur = st.prev = null;   // resizing cleared every canvas
    jumpTo(st.nDrawn);
  }
}

// Colour settings changed: re-render where we are, at the view we're heading to.
function rerender() {
  paintBar();
  if (!st.xs || !st.cur) return;
  rebase(st.nDrawn, st.anim ? st.anim.to : st.cur.T);
}

// ---------- pacing / progress (log scale) ----------

const progressOf = n => Math.log10(1 + n / C0) / Math.log10(1 + st.N / C0);
const stepsAt = p => C0 * (10 ** (p * Math.log10(1 + st.N / C0)) - 1);

function setPlaying(on) {
  st.playing = on;
  $('play').textContent = on ? 'Pause' : st.nDrawn >= st.N ? 'Replay' : 'Play';
}


// ---------- frame loop ----------

let last = performance.now();
const shownTransform = new Map();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  requestAnimationFrame(frame);
  if (!st.xs || !st.V) return;

  if (st.playing && !st.waiting && st.nDrawn < st.N) {
    st.p = Math.min(1, st.p + dt / (cfg.pace * Math.log10(1 + st.N / C0)));
    const target = st.p >= 1 ? st.N : Math.min(st.N, Math.floor(stepsAt(st.p)));
    if (!advanceTo(target)) st.p = progressOf(st.nDrawn);   // wait for the next layer
    if (st.nDrawn >= st.N) setPlaying(false);
  }
  // Finished (and any zoom has landed): ease in to frame the whole walk, once.
  if (st.nDrawn >= st.N && !st.anim && !st.waiting && !st.framed) {
    st.framed = true;
    const T = fit(bboxTo(st.N), 0.9, st.s0), gen = st.gen;
    requestRender(T, st.N, bm => {
      if (gen !== st.gen) return;
      const layer = makeLayer(T, st.N, bm);
      st.prev = st.cur;
      st.cur = layer;
      startAnim(T, 1200);
    });
  }

  if (st.anim) {
    const a = st.anim;
    const k = a.dur > 0 ? Math.min(1, (now - a.t0) / a.dur) : 1;
    const e = 1 - (1 - k) ** 3;   // ease out: respond at once, settle gently
    const c0 = centreOf(a.from), c1 = centreOf(a.to);
    st.V = centred(c0.x + (c1.x - c0.x) * e, c0.y + (c1.y - c0.y) * e, a.from.s * (a.to.s / a.from.s) ** e);
    if (k >= 1) { st.V = a.to; st.anim = null; st.prev = null; }
  }

  // Show one layer, scaled by CSS from the transform it was drawn at to the current view.
  // Prefer the one drawn at the larger scale: shrinking keeps it sharp.
  const shown = st.prev && st.prev.T.s >= (st.cur ? st.cur.T.s : 0) ? st.prev : st.cur;
  const V = st.V;
  for (const c of pool) {
    const on = shown && c === shown.el;
    let css = 'hidden';
    if (on) {
      const k = V.s / shown.T.s;
      css = `matrix(${k},0,0,${k},${(V.ox - shown.T.ox * k) / dpr},${(V.oy - shown.T.oy * k) / dpr})`;
    }
    if (shownTransform.get(c) !== css) {
      shownTransform.set(c, css);
      c.style.visibility = on ? 'visible' : 'hidden';
      if (on) c.style.transform = css;
    }
  }
  const n = st.nDrawn;
  $('head').style.transform = `translate(${(st.xs[n] * V.s + V.ox) / dpr}px,${(V.oy - st.ys[n] * V.s) / dpr}px)`;
  $('origin').style.transform = `translate(${V.ox / dpr}px,${V.oy / dpr}px)`;

  updateHud();
}


// ---------- HUD ----------

const digitChar = d => (cfg.b <= 36 ? d.toString(36) : String(d));
let hudN = -1;
function updateHud() {
  const n = st.nDrawn;
  $('fill').style.clipPath = `inset(0 ${(100 - progressOf(n) * 100).toFixed(3)}% 0 0)`;
  if (n === hudN) return;
  hudN = n;
  const sep = cfg.b > 36 ? ' ' : '';
  const span = cfg.b > 36 ? 14 : 36;
  const from = Math.max(0, n - span);
  let html = '';
  for (let i = from; i < n - 1; i++) html += digitChar(st.digits[i]) + sep;
  if (n > 0) html += `<b>${digitChar(st.digits[n - 1])}</b>`;
  $('ticker').innerHTML = html || '&nbsp;';
  const dist = Math.hypot(st.xs[n], st.ys[n]);
  $('stats').textContent =
    `${NAMES[cfg.c]} in base ${cfg.b} · step ${n.toLocaleString()} of ${st.N.toLocaleString()}` +
    (innerWidth < 600 ? '' : ` · ${dist.toFixed(1)} from origin (√n = ${Math.sqrt(n).toFixed(1)})`);
}

// The progress bar shows the walk's own colours at each point of the (log) scale.
function paintBar() {
  const stops = [];
  for (let k = 0; k <= 80; k++) stops.push(`hsl(${hueOf(Math.round(stepsAt(k / 80)), params(1))} 90% 62%) ${(k / 0.8).toFixed(2)}%`);
  $('fill').style.background = `linear-gradient(90deg, ${stops.join(', ')})`;
}

function buildTicks() {
  paintBar();
  const track = $('track');
  track.querySelectorAll('.tick').forEach(t => t.remove());
  for (let k = 1; 10 ** k <= cfg.n; k++) {
    const t = document.createElement('div');
    t.className = 'tick';
    t.style.left = progressOf(10 ** k) * 100 + '%';
    t.innerHTML = `<span>${(10 ** k).toLocaleString()}</span>`;
    track.appendChild(t);
  }
}

function drawCompass() {
  const c = $('compass'), g = c.getContext('2d');
  const S = c.width, r = S * 0.34, cx = S / 2, cy = S / 2, b = cfg.b;
  const t = stepTable();
  g.clearRect(0, 0, S, S);
  g.lineCap = 'round';
  const label = b <= 16 || (b <= 36 && b % 2 === 0);
  for (let d = 0; d < b; d++) {
    const a = cfg.d === 'abs' ? t.ang[d] : Math.PI / 2 + t.ang[d];
    const x = Math.cos(a), y = -Math.sin(a);
    g.strokeStyle = `hsl(${(360 * d) / b} 80% 65%)`;
    g.lineWidth = b > 24 ? 2 : 4;
    g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + x * r, cy + y * r); g.stroke();
    if (label && (b <= 16 || d % 2 === 0)) {
      g.fillStyle = '#bbb';
      g.font = `${b > 16 ? 18 : 22}px ui-monospace, monospace`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(digitChar(d), cx + x * (r + 20), cy + y * (r + 20));
    }
  }
  if (cfg.d === 'turn') {   // current heading arrow (up), turns are relative to it
    g.strokeStyle = '#fff'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(cx - 10, cy + 10); g.lineTo(cx, cy - 6); g.lineTo(cx + 10, cy + 10); g.stroke();
  }
}

// ---------- controls ----------

function bind() {
  const set = (k, v) => { cfg[k] = v; writeHash(); };
  $('const').onchange = e => { set('c', e.target.value); load(); };
  $('dir').onchange = e => { set('d', e.target.value); load(); };
  $('steps').onchange = e => { set('n', Number(e.target.value)); load(); };
  $('base').oninput = () => { updateLabels(); };
  $('base').onchange = e => { set('b', Number(e.target.value)); load(); };
  $('pace').oninput = e => { set('pace', Number(e.target.value)); updateLabels(); };
  $('cycles').oninput = e => { set('cyc', Number(e.target.value)); updateLabels(); };
  $('cycles').onchange = () => rerender();
  $('colour').onchange = e => { set('col', e.target.value); rerender(); };
  $('glow').onchange = e => { set('glow', e.target.checked ? 1 : 0); rerender(); };
  $('play').onclick = togglePlay;
  $('restart').onclick = () => st.xs && restart();
  $('toggle').onclick = () => {
    const p = $('panel');
    p.classList.toggle('collapsed');
    $('toggle').textContent = p.classList.contains('collapsed') ? '+' : '–';
    resize();
  };
  addEventListener('keydown', e => {
    if (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT' && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
    if (e.key === ' ') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'r' || e.key === 'R') st.xs && restart();
    else if (e.key === 'h' || e.key === 'H') { document.body.classList.toggle('hide-ui'); resize(); }
  });

  // Scrubbing on the log-scale progress bar.
  const bar = $('progress'), tip = $('tip');
  const nAt = e => {
    const r = $('track').getBoundingClientRect();
    return stepsAt(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
  };
  let dragging = false;
  bar.onpointerdown = e => { if (!st.xs) return; dragging = true; bar.setPointerCapture(e.pointerId); jumpTo(nAt(e)); };
  bar.onpointermove = e => {
    if (!st.xs) return;
    tip.style.display = 'block';
    tip.style.left = e.clientX + 'px';
    tip.textContent = 'step ' + Math.round(nAt(e)).toLocaleString();
    if (dragging) jumpTo(nAt(e));
  };
  bar.onpointerup = () => { dragging = false; if (st.nDrawn >= st.N) setPlaying(false); };
  bar.onpointerleave = () => { tip.style.display = 'none'; };
  addEventListener('resize', resize);
  addEventListener('hashchange', () => { readHash(); syncControls(); load(); });
}

function togglePlay() {
  if (!st.xs) return;
  if (!st.playing && st.nDrawn >= st.N) restart();
  else setPlaying(!st.playing);
}


if (innerWidth < 600) {   // on phones, start with the panel out of the way
  $('panel').classList.add('collapsed');
  $('toggle').textContent = '+';
}
readHash();
syncControls();
bind();
startRenderWorker();
resize();
load();
requestAnimationFrame(frame);
