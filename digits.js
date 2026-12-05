// Digit generation for walk constants. Runs in a Web Worker (and in node for tests).
function bitLen(n) { return n === 0n ? 0 : n.toString(16).length * 4; }
function isqrt(n) {
  if (n < 0n) throw new Error('neg');
  if (n < 1n << 52n) return BigInt(Math.floor(Math.sqrt(Number(n))));
  const k = BigInt(Math.floor((bitLen(n) - 2) / 4));
  let s = isqrt(n >> (2n * k)) << k;
  s = (s + n / s) >> 1n;
  while (s * s > n) s -= 1n;
  while ((s + 1n) * (s + 1n) <= n) s += 1n;
  return s;
}
// Haible–Papanikolaou binary splitting: sum a(n)/b(n) * prod_{j<=n} p(j)/q(j)
function bsplit(n1, n2, a, b, p, q) {
  if (n2 - n1 === 1) {
    const P = p(n1), Q = q(n1), B = b(n1);
    return [P, Q, B, a(n1) * P];
  }
  const m = (n1 + n2) >> 1;
  const [Pl, Ql, Bl, Tl] = bsplit(n1, m, a, b, p, q);
  const [Pr, Qr, Br, Tr] = bsplit(m, n2, a, b, p, q);
  return [Pl * Pr, Ql * Qr, Bl * Br, Br * Qr * Tl + Bl * Pl * Tr];
}
// atanh(1/x) * S
function atanhInv(x, S, bits) {
  const X = BigInt(x), X2 = X * X;
  const terms = Math.ceil(bits / (2 * Math.log2(x))) + 2;
  const [, Q, B, T] = bsplit(0, terms, () => 1n, n => BigInt(2 * n + 1), () => 1n, n => (n === 0 ? X : X2));
  return (T * S) / (B * Q);
}
// Returns floor(c * S) where S = base^(N), for the named constant.
function fixedPoint(name, S, bits) {
  switch (name) {
    case 'pi': {
      const terms = Math.ceil(bits / 47.11) + 2;
      const C3_24 = 640320n ** 3n / 24n;
      const [, Q, , T] = bsplit(0, terms,
        n => 13591409n + 545140134n * BigInt(n), () => 1n,
        n => (n === 0 ? 1n : -BigInt(6 * n - 5) * BigInt(2 * n - 1) * BigInt(6 * n - 1)),
        n => (n === 0 ? 1n : BigInt(n) ** 3n * C3_24));
      return (426880n * isqrt(10005n * S * S) * Q) / T;
    }
    case 'e': {
      let terms = 2, lg = 0;
      while (lg < bits + 8) { lg += Math.log2(terms); terms++; }
      const [, Q, , T] = bsplit(0, terms, () => 1n, () => 1n, () => 1n, n => (n === 0 ? 1n : BigInt(n)));
      return (T * S) / Q;
    }
    case 'sqrt2': return isqrt(2n * S * S);
    case 'sqrt3': return isqrt(3n * S * S);
    case 'phi': return (S + isqrt(5n * S * S)) / 2n;
    case 'ln2':
      return 18n * atanhInv(26, S, bits) - 2n * atanhInv(4801, S, bits) + 8n * atanhInv(8749, S, bits);
    default: throw new Error('unknown constant ' + name);
  }
}
const powCache = new Map();
function powB(b, k) {
  const key = b + ':' + k;
  let v = powCache.get(key);
  if (!v) { v = BigInt(b) ** BigInt(k); powCache.set(key, v); }
  return v;
}
// Write the n least-significant base-b digits of x (big-endian) into out[off..off+n).
function writeDigits(x, b, n, out, off) {
  if (n <= 32) {
    const B = BigInt(b);
    for (let i = off + n - 1; i >= off; i--) { out[i] = Number(x % B); x /= B; }
    return;
  }
  const h = n >> 1;
  const p = powB(b, h);
  const q = x / p;
  writeDigits(q, b, n - h, out, off);
  writeDigits(x - q * p, b, h, out, off + n - h);
}
function toDigits(x, b, n) {
  const out = new Uint8Array(n);
  if (b <= 36) {
    let s = x.toString(b);
    if (s.length > n) s = s.slice(0, n);
    const pad = n - s.length;
    for (let i = 0; i < s.length; i++) out[pad + i] = parseInt(s[i], b);
    return out;
  }
  writeDigits(x, b, n, out, 0);
  return out;
}
const INT_DIGITS = { pi: 3, e: 2, sqrt2: 1, sqrt3: 1, phi: 1, ln2: 0 };
// First `count` base-b digits of the constant, integer part first.
function constantDigits(name, b, count) {
  if (name === 'champernowne') {
    const out = new Uint8Array(count);
    let i = 0;
    for (let k = 1; i < count; k++) {
      const s = k.toString(b);
      if (b <= 36) for (let j = 0; j < s.length && i < count; j++) out[i++] = parseInt(s[j], b);
      else { const d = []; let m = k; while (m > 0) { d.unshift(m % b); m = Math.floor(m / b); } for (const v of d) if (i < count) out[i++] = v; }
    }
    return out;
  }
  if (name === 'random') {
    const out = new Uint8Array(count);
    const buf = new Uint32Array(count);
    for (let i = 0; i < count; i += 16384) crypto.getRandomValues(buf.subarray(i, i + 16384)); // 64 KiB cap per call
    for (let i = 0; i < count; i++) out[i] = buf[i] % b; // bias < 2^-24 for b <= 256
    return out;
  }
  const ip = INT_DIGITS[name];
  const intLen = ip === 0 ? 0 : 1 + Math.floor(Math.log(ip) / Math.log(b) + 1e-9);
  const guard = Math.ceil(64 / Math.log2(b)) + 2;
  const frac = count - intLen + guard;
  const S = powB(b, frac);
  const bits = Math.ceil(frac * Math.log2(b)) + 64;
  const x = fixedPoint(name, S, bits) / powB(b, guard);
  return toDigits(x, b, count); // x has intLen + frac - guard = count digits
}
if (typeof module !== "undefined") module.exports = { constantDigits };
else if (typeof self !== "undefined" && typeof self.postMessage === "function" && typeof document === "undefined") {
  self.onmessage = e => {
    const { id, name, base, count } = e.data;
    try {
      const digits = constantDigits(name, base, count);
      self.postMessage({ id, digits }, [digits.buffer]);
    } catch (err) {
      self.postMessage({ id, error: String(err) });
    }
  };
}
