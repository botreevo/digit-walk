// Run: node test/digits.test.js
const assert = require('assert');
const { constantDigits } = require('../digits.js');
const str = (name, b, n) => Array.from(constantDigits(name, b, n), d => d.toString(36)).join('');

const known = {
  pi: '31415926535897932384626433832795028841971693993751',
  e: '27182818284590452353602874713526624977572470936999',
  sqrt2: '14142135623730950488016887242096980785696718753769',
  sqrt3: '17320508075688772935274463415058723669428052538103',
  phi: '16180339887498948482045868343656381177203091798057',
  ln2: '69314718055994530941723212145817656807550013436025',
  champernowne: '12345678910111213141516171819202122232425262728293',
};
for (const [name, want] of Object.entries(known)) assert.strictEqual(str(name, 10, 50), want, name);

assert.strictEqual(str('pi', 16, 32), '3243f6a8885a308d313198a2e0370734');
assert.strictEqual(str('pi', 2, 20), '11001001000011111101');
assert.strictEqual(str('e', 16, 16), '2b7e151628aed2a6');
assert.deepStrictEqual(Array.from(constantDigits('pi', 60, 6)), [3, 8, 29, 44, 0, 47]); // 3;8,29,44,0,47
assert.strictEqual(str('champernowne', 2, 12), '110111001011'); // 1 10 11 100 101 1..

// Guard digits: the last digits must not change when more are computed.
for (const name of ['pi', 'e', 'ln2', 'sqrt2', 'phi']) {
  for (const b of [3, 10, 47]) {
    const a = constantDigits(name, b, 20000), c = constantDigits(name, b, 20100);
    assert.deepStrictEqual(a, c.subarray(0, 20000), `${name} base ${b}`);
  }
}

const r = constantDigits('random', 7, 200000);
assert.ok(r.every(d => d < 7));
console.log('ok');
