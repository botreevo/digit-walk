'use strict';
// Digit Walk: each digit of a constant, written in a chosen base, is one step.

const $ = id => document.getElementById(id);
const canvas = $('c');
const ctx = canvas.getContext('2d');

const NAMES = { pi: 'π', e: 'e', sqrt2: '√2', sqrt3: '√3', phi: 'φ', ln2: 'ln 2', champernowne: 'Champernowne', random: 'random digits' };
const DEFAULTS = { c: 'pi', b: 10, d: 'abs', n: 100000, pace: 5, col: 'log', cyc: 1, glow: 0 };
const C0 = 10;            // progress scale: log10(1 + n / C0), so the first steps are near-linear
const MARGIN = 0.15;      // start a zoom when the head comes this close (fraction of min(w, h)) to the edge
const HARD_MARGIN = 0.05; // during a zoom, the walk waits if it gets this close to the target view's edge
const REFIT = 0.55;       // after a zoom the walk fills this fraction of the view
const zoomMs = () => Math.min(500, Math.max(150, cfg.pace * 90));
const CHUNK = 200000;     // segments re-rendered per frame

let W = 0, H = 0, dpr = 1;
let layer = document.createElement('canvas');   // crisp render of steps [0, nDrawn) at transform TL
let spare = document.createElement('canvas');   // target of the current re-render job
const overlay = document.createElement('canvas'); // steps taken during a zoom, drawn at the zoom's target
let lctx = layer.getContext('2d');

const cfg = { ...DEFAULTS };
const st = {
  digits: null, N: 0, xs: null, ys: null,
  nDrawn: 0, p: 0, playing: true,
  bbox: null, TL: null, s0: 1,
  vp: { x0: 0, y0: 0, x1: 1, y1: 1 },  // the part of the canvas the walk is fitted into
  zoom: null,  // { from, to, t0, dur, job, blocked }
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

// ---------- colour ----------

const HUES = Array.from({ length: 360 }, (_, h) => `hsl(${h} 90% 62%)`);

function hueOf(i) {
  const t = cfg.col === 'log' ? Math.log10(i + 1) * cfg.cyc : (i / st.N) * cfg.cyc;
  return Math.floor((t - Math.floor(t)) * 360) % 360;
}

// ---------- drawing ----------

function lineWidth(s) { return Math.max(0.8 * dpr, Math.min(3 * dpr, s * 0.1)); }

function prep(g) {
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.globalCompositeOperation = cfg.glow ? 'lighter' : 'source-over';
  g.globalAlpha = cfg.glow ? 0.45 : 1;
}

// Stroke segments i0..i1-1 (point i to point i + 1) onto g, batched by colour.
function renderRange(g, T, i0, i1) {
  if (i1 <= i0) return;
  prep(g);
  g.lineWidth = lineWidth(T.s);
  const xs = st.xs, ys = st.ys, s = T.s, ox = T.ox, oy = T.oy;
  let hue = hueOf(i0);
  g.strokeStyle = HUES[hue];
  g.beginPath();
  g.moveTo(xs[i0] * s + ox, oy - ys[i0] * s);
  for (let i = i0; i < i1; i++) {
    const h = hueOf(i);
    if (h !== hue) {
      g.stroke();
      hue = h;
      g.strokeStyle = HUES[h];
      g.beginPath();
      g.moveTo(xs[i] * s + ox, oy - ys[i] * s);
    }
    g.lineTo(xs[i + 1] * s + ox, oy - ys[i + 1] * s);
  }
  g.stroke();
}

function sizeCanvas(c) { c.width = W; c.height = H; }

function resize() {
  dpr = window.devicePixelRatio || 1;
  W = Math.round(innerWidth * dpr);
  H = Math.round(innerHeight * dpr);
  for (const c of [canvas, layer, spare, overlay]) sizeCanvas(c);
  lctx = layer.getContext('2d');
  // Keep the walk clear of the panel on wide screens and of the HUD at the bottom.
  const hidden = document.body.classList.contains('hide-ui');
  const panel = $('panel').getBoundingClientRect();
  const left = !hidden && innerWidth >= 900 ? panel.right + 8 : 0;
  st.vp = { x0: left * dpr, y0: 0, x1: W, y1: H - (hidden ? 0 : 80 * dpr) };
  st.s0 = Math.min(st.vp.x1 - st.vp.x0, st.vp.y1 - st.vp.y0) / 24;
  if (st.xs) jumpTo(st.nDrawn, true);
}

// Start re-rendering [0, nDrawn) at transform `to`, animating the view from `from` over `dur` ms.
function startZoom(from, to, dur) {
  const g = spare.getContext('2d');
  g.globalCompositeOperation = 'source-over';
  g.clearRect(0, 0, W, H);
  overlay.getContext('2d').clearRect(0, 0, W, H);
  st.zoom = { from, to, t0: performance.now(), dur, job: { g, i: 0, end: st.nDrawn }, blocked: false };
}

function stepZoom(now) {
  const z = st.zoom;
  const job = z.job;
  if (job.i < job.end) {
    const j = Math.min(job.end, job.i + CHUNK);
    renderRange(job.g, z.to, job.i, j);
    job.i = j;
  }
  const k = z.dur > 0 ? Math.min(1, (now - z.t0) / z.dur) : 1;
  const e = 1 - (1 - k) ** 3;   // ease out: respond at once, settle gently
  const a = centreOf(z.from), b = centreOf(z.to);
  const s = z.from.s * (z.to.s / z.from.s) ** e;
  const view = centred(a.x + (b.x - a.x) * e, a.y + (b.y - a.y) * e, s);
  if (k >= 1 && job.i >= job.end) {
    job.g.globalCompositeOperation = cfg.glow ? 'lighter' : 'source-over';
    job.g.globalAlpha = 1;
    job.g.drawImage(overlay, 0, 0);
    [layer, spare] = [spare, layer];
    lctx = layer.getContext('2d');
    st.TL = z.to;
    st.zoom = null;
    return st.TL;
  }
  return view;
}

// Advance the walk to `target`, drawing at T onto g. Stops early and returns true if the head nears the edge.
function advanceTo(target, T, g, margin) {
  const xs = st.xs, ys = st.ys, bb = st.bbox, vp = st.vp;
  const m = margin * Math.min(vp.x1 - vp.x0, vp.y1 - vp.y0);
  const start = st.nDrawn;
  let i = start, escaped = false;
  while (i < target) {
    i++;
    const x = xs[i], y = ys[i];
    if (x < bb.x0) bb.x0 = x; else if (x > bb.x1) bb.x1 = x;
    if (y < bb.y0) bb.y0 = y; else if (y > bb.y1) bb.y1 = y;
    const X = x * T.s + T.ox, Y = T.oy - y * T.s;
    if (X < vp.x0 + m || X > vp.x1 - m || Y < vp.y0 + m || Y > vp.y1 - m) { escaped = true; break; }
  }
  renderRange(g, T, start, i);
  st.nDrawn = i;
  return escaped;
}

function jumpTo(n, clear) {
  n = Math.max(0, Math.min(st.N, Math.round(n)));
  const back = n < st.nDrawn;
  st.nDrawn = n;
  st.framed = n >= st.N;   // a jump already frames the walk
  st.p = progressOf(n);
  st.bbox = bboxTo(n);
  const to = fit(st.bbox, n < 50 ? 1 : 0.8, st.s0);
  if (back || clear) lctx.clearRect(0, 0, W, H);   // don't show steps from the future
  startZoom(st.TL || to, to, 0);
}

function restart() {
  st.framed = false;
  st.nDrawn = 0;
  st.p = 0;
  st.bbox = { x0: 0, x1: 0, y0: 0, y1: 0 };
  st.TL = centred(0, 0, st.s0);
  st.zoom = null;
  lctx.globalCompositeOperation = 'source-over';
  lctx.clearRect(0, 0, W, H);
  setPlaying(true);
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
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  requestAnimationFrame(frame);
  if (!st.xs) return;

  // The walk keeps going during a zoom (drawn on the overlay at the zoom's target)
  // unless it reaches the edge of that target too; then it waits for the zoom to land.
  if (st.playing && st.nDrawn < st.N && !(st.zoom && st.zoom.blocked)) {
    st.p = Math.min(1, st.p + dt / (cfg.pace * Math.log10(1 + st.N / C0)));
    const target = st.p >= 1 ? st.N : Math.min(st.N, Math.floor(stepsAt(st.p)));
    if (st.zoom) {
      st.zoom.blocked = advanceTo(target, st.zoom.to, overlay.getContext('2d'), HARD_MARGIN);
    } else if (advanceTo(target, st.TL, lctx, MARGIN)) {
      startZoom(st.TL, fit(st.bbox, REFIT, st.TL.s), zoomMs());
    }
    if (st.nDrawn >= st.N) setPlaying(false);
  }
  // Finished (and any zoom has landed): ease in to frame the whole walk, once.
  if (st.nDrawn >= st.N && !st.zoom && !st.framed) {
    st.framed = true;
    startZoom(st.TL, fit(st.bbox, 0.9, st.s0), 1200);
  }
  const zooming = st.zoom;
  const view = zooming ? stepZoom(now) : st.TL;

  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  // The layer was drawn at TL; show it at `view`.
  const k = view.s / st.TL.s;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(layer, view.ox - st.TL.ox * k, view.oy - st.TL.oy * k, W * k, H * k);
  if (st.zoom) {
    const T = st.zoom.to, k2 = view.s / T.s;
    ctx.drawImage(overlay, view.ox - T.ox * k2, view.oy - T.oy * k2, W * k2, H * k2);
  }

  // Origin and head markers.
  const n = st.nDrawn;
  const ox = view.ox, oy = view.oy;
  ctx.fillStyle = '#fff6';
  ctx.beginPath(); ctx.arc(ox, oy, 2 * dpr, 0, 2 * Math.PI); ctx.fill();
  const hx = st.xs[n] * view.s + view.ox, hy = view.oy - st.ys[n] * view.s;
  ctx.shadowColor = '#fff';
  ctx.shadowBlur = 12 * dpr;
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(hx, hy, 3 * dpr, 0, 2 * Math.PI); ctx.fill();
  ctx.shadowBlur = 0;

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
  for (let k = 0; k <= 80; k++) stops.push(`hsl(${hueOf(Math.round(stepsAt(k / 80)))} 90% 62%) ${(k / 0.8).toFixed(2)}%`);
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

function rerender() {
  if (!st.xs) return;
  paintBar();
  const z = st.zoom;
  if (z) { startZoom(z.from, z.to, z.dur); st.zoom.t0 = z.t0; } else startZoom(st.TL, st.TL, 0);
}

readHash();
syncControls();
bind();
resize();
load();
requestAnimationFrame(frame);
