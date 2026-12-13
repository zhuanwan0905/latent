/**
 * Verify the distribution-preserving carrier: round-trip correctness and
 * statistical similarity between pure cover and covert vectors.
 */
'use strict';

const crypto = require('crypto');
const ec = require('../src/embedding-cover');

let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log('  ok   -', name, extra);
  else { console.log('  FAIL -', name, extra); failures++; }
}

// two-sample KS statistic (max ECDF gap) on a flattened sample of values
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

async function main() {
  console.log('Embedding distribution-preserving carrier test\n');
  const profile = ec.SYNTHETIC_PROFILE();
  const nonce = crypto.randomBytes(16);
  const seed = ec.seedFromNonce(nonce);

  // --- round-trip on several payload sizes ---
  console.log('Round-trip:');
  for (const size of [0, 1, 17, 512, 5000]) {
    const buf = crypto.randomBytes(size);
    const vecs = ec.encodeCovert(buf, seed, profile);
    const got = ec.decodeCovert(vecs, seed, profile);
    check(`round-trip ${size} bytes`, got.equals(buf), `(${vecs.length} vecs)`);
  }

  // --- distribution fidelity: compare covert vectors to pure cover ---
  console.log('\nDistribution fidelity (covert vs pure cover):');
  const payload = crypto.randomBytes(4000);
  const covert = ec.encodeCovert(payload, seed, profile);
  const cover = ec.buildCover(seed, profile);

  const flatCovert = covert.flat();
  const flatCover = Array.from(cover);
  const D = ksStatistic(flatCovert, flatCover);
  check('KS statistic < 0.01 (indistinguishable shape)', D < 0.01, `D=${D.toFixed(5)}`);

  const normCovert = Math.sqrt(covert[0].reduce((a, v) => a + v * v, 0));
  const normCover = Math.sqrt(flatCover.reduce((a, v) => a + v * v, 0));
  check('L2 norm preserved (|Δ| < 1e-4)', Math.abs(normCovert - normCover) < 1e-4,
    `covert=${normCovert.toFixed(6)} cover=${normCover.toFixed(6)}`);

  // max absolute perturbation per dimension
  let maxDelta = 0;
  for (let j = 0; j < cover.length; j++) {
    const d = Math.abs(covert[0][j] - cover[j]);
    if (d > maxDelta) maxDelta = d;
  }
  check('per-dim perturbation tiny (< 2e-7)', maxDelta < 2e-7, `maxΔ=${maxDelta.toExponential(2)}`);

  console.log('\n' + (failures ? `${failures} FAILED` : 'ALL PASSED'));
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
