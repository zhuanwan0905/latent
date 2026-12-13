/**
 * Verify the distribution-preserving carrier after review fixes:
 * round-trip, per-vector cover diversity, CRC detection, base64 mode.
 */
'use strict';

const crypto = require('crypto');
const ec = require('../src/embedding-cover');

let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log('  ok   -', name, extra);
  else { console.log('  FAIL -', name, extra); failures++; }
}

function ksStatistic(a, b) {
  const A = Float64Array.from(a).sort();
  const B = Float64Array.from(b).sort();
  let i = 0, j = 0, max = 0;
  while (i < A.length && j < B.length) {
    const v = Math.min(A[i], B[j]);
    while (i < A.length && A[i] === v) i++;
    while (j < B.length && B[j] === v) j++;
    const d = Math.abs(i / A.length - j / B.length);
    if (d > max) max = d;
  }
  return max;
}
function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

async function main() {
  console.log('Embedding carrier test (post-review fixes)\n');
  const profile = ec.SYNTHETIC_PROFILE();
  const seed = ec.seedFromNonce(crypto.randomBytes(16));

  console.log('Round-trip (float JSON mode):');
  for (const size of [0, 1, 17, 3071, 3072, 3073, 9000]) {
    const buf = crypto.randomBytes(size);
    const vecs = ec.encodeCovert(buf, seed, profile);
    let got;
    try { got = ec.decodeCovert(vecs, seed, profile); } catch (e) { got = null; }
    check(`round-trip ${size} bytes (${vecs.length} vecs)`, got && got.equals(buf),
      got ? '' : '(decode threw)');
  }

  console.log('\nPer-vector cover diversity (the big fix):');
  const big = crypto.randomBytes(10000);
  const vecs = ec.encodeCovert(big, seed, profile);
  check('batch has >1 vector', vecs.length > 1, `(${vecs.length} vecs)`);
  const cos = cosine(vecs[0], vecs[1]);
  check('cosine(v0,v1) < 0.15 (not near-duplicates)', Math.abs(cos) < 0.15, `cos=${cos.toFixed(4)}`);

  console.log('\nCRC integrity:');
  const good = ec.encodeCovert(Buffer.from('integrity test payload, long enough to fill payload region'), seed, profile);
  good[0][20] *= 1.5; // tamper inside the actual payload region (not padding)
  let caught = false;
  try { ec.decodeCovert(good, seed, profile); } catch (e) { caught = /CRC/.test(e.message); }
  check('tampered vector rejected by CRC', caught);

  console.log('\nDistribution fidelity:');
  const payload = crypto.randomBytes(4000);
  const covert = ec.encodeCovert(payload, seed, profile);
  const cover0 = ec.buildCover(ec.vectorSeed(seed, 0), profile);
  const D = ksStatistic(covert[0], Array.from(cover0));
  check('KS vs cover < 0.01', D < 0.01, `D=${D.toFixed(5)}`);

  console.log('\nBase64 float32 mode:');
  const b64 = ec.encodeCovertBase64(Buffer.from('base64 test payload'), seed, profile);
  let b64ok = false, b64detail = '';
  try {
    const got = ec.decodeCovertBase64(b64, seed, profile);
    b64ok = got.equals(Buffer.from('base64 test payload'));
    b64detail = `(${b64[0].length} chars/vec)`;
  } catch (e) { b64detail = '(decode threw: ' + e.message + ')'; }
  check('base64 mode round-trip', b64ok, b64detail);

  const jsonVecs = ec.encodeCovert(Buffer.from('base64 test payload'), seed, profile);
  const jsonLen = JSON.stringify(jsonVecs).length;
  const b64Len = JSON.stringify(b64).length;
  console.log(`  info  - size: float-JSON ${jsonLen}B vs base64 ${b64Len}B (${(jsonLen / b64Len).toFixed(2)}x)`);

  console.log('\n' + (failures ? `${failures} FAILED` : 'ALL PASSED'));
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
