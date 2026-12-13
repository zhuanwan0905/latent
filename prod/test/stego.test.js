'use strict';
const crypto = require('crypto');
const st = require('../src/stego-text');

let fail = 0;
const ck = (n, c, x = '') => { console.log((c ? '  ok   - ' : '  FAIL - ') + n + (x ? ' ' + x : '')); if (!c) fail++; };

console.log('Stego-text tests\n');

for (const size of [0, 1, 8, 32, 120]) {
  const buf = crypto.randomBytes(size);
  const sentences = st.encodeBuffer(buf);
  let got;
  try { got = st.decodeBuffer(sentences); } catch (e) { got = null; }
  ck(`round-trip ${size} bytes`, got && got.equals(buf), `(${sentences.length} sentences)`);
}

const sample = st.encodeBuffer(Buffer.from('hello stego world'));
console.log('\n  sample cover text:');
sample.forEach((s) => console.log('    ' + s));

// grammatical sanity: sentences end with period, start capital
const allGrammatical = sample.every((s) => /^[A-Z]/.test(s) && /\.$/.test(s));
ck('cover text looks grammatical', allGrammatical);

console.log('\n' + (fail ? `${fail} FAILED` : 'ALL PASSED'));
process.exit(fail ? 1 : 0);
