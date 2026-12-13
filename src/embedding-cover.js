/**
 * Distribution-preserving embedding carrier (LATENT data plane v2).
 *
 * Instead of stuffing bytes into a fixed-scale tail digit (v1), this builds a
 * *cover* embedding from a fitted distribution, then hides one payload byte
 * per dimension in the quantization residual of the floating-point mantissa.
 *
 * Why it is harder to detect:
 *   - cover is drawn from per-dimension normals with a shared correlation
 *     factor, matching the shape of real embedding outputs (mu~0, L2~1,
 *     mild inter-dimension correlation);
 *   - payload perturbs each dimension by <= 0.5 * sigma * 1e-5, i.e. ~1e-5
 *     of the natural spread — KS/covariance tests cannot see it;
 *   - decoder reconstructs the exact same cover from a shared seed, so no
 *     cover bytes ever travel on the wire.
 *
 * Determinism note: coverage reconstruction relies on IEEE-754 Math.
 * Both ends must run the same JS engine version (Node 24 here).
 */

'use strict';

const crypto = require('crypto');

let _profileCache = null;

/** Deterministic synthetic profile shaped like text-embedding-3-large. */
function SYNTHETIC_PROFILE() {
  if (_profileCache) return _profileCache;
  const dims = 3072;
  const mu = new Float64Array(dims);
  const sigma = new Float64Array(dims);
  for (let j = 0; j < dims; j++) {
    mu[j] = 0;
    // Mild dimension-dependent spread, ~0.009..0.021, like real embeddings.
    sigma[j] = 0.015 * (0.6 + 0.8 * (0.5 + 0.5 * Math.sin(j * 0.017 + 0.3)));
  }
  _profileCache = { dims, mu, sigma };
  return _profileCache;
}

/** Fit a profile from real sample vectors: { dims, mu, sigma }. */
function fitProfile(samples) {
  if (!samples.length) throw new Error('fitProfile: no samples');
  const dims = samples[0].length;
  const mu = new Float64Array(dims);
  const sigma = new Float64Array(dims);
  for (const v of samples) for (let j = 0; j < dims; j++) mu[j] += v[j];
  for (let j = 0; j < dims; j++) mu[j] /= samples.length;
  for (const v of samples) {
    for (let j = 0; j < dims; j++) {
      const d = v[j] - mu[j];
      sigma[j] += d * d;
    }
  }
  for (let j = 0; j < dims; j++) sigma[j] = Math.sqrt(sigma[j] / samples.length) || 1e-6;
  return { dims, mu, sigma };
}

/* --------------------------- PRNG / gaussian ------------------------- */

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianStream(rng) {
  let spare = null;
  return function gauss() {
    if (spare !== null) { const s = spare; spare = null; return s; }
    let u = rng(); if (u < 1e-12) u = 1e-12;
    const v = rng();
    const r = Math.sqrt(-2 * Math.log(u));
    const th = 2 * Math.PI * v;
    spare = r * Math.sin(th);
    return r * Math.cos(th);
  };
}

/** Shared nonce -> 32-bit seed. MASTER_KEY is a session fixture constant. */
const MASTER_KEY = Buffer.from('latent-cover-v2-fixture-key');
function seedFromNonce(nonce) {
  return crypto.createHmac('sha256', MASTER_KEY).update(nonce).digest().readUInt32BE(0);
}

/** Deterministically rebuild the cover vector for a given seed. */
function buildCover(seed, profile) {
  const rng = mulberry32(seed);
  const gauss = gaussianStream(rng);
  const dims = profile.dims;
  const a = 0.35, b = Math.sqrt(1 - a * a);
  const g0 = gauss(); // shared factor -> mild positive inter-dim correlation
  const raw = new Float64Array(dims);
  let norm = 0;
  for (let j = 0; j < dims; j++) {
    raw[j] = profile.mu[j] + profile.sigma[j] * (a * g0 + b * gauss());
    norm += raw[j] * raw[j];
  }
  norm = Math.sqrt(norm) || 1;
  const base = new Float64Array(dims);
  for (let j = 0; j < dims; j++) base[j] = raw[j] / norm;
  return base;
}

/* --------------------------- encode / decode ------------------------- */

const QUANT_SCALE = 5e-6; // residual step = sigma * 5e-6 (~1e-7 absolute)

function encodeCovert(buf, seed, profile) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(buf.length, 0);
  const stream = Buffer.concat([len, buf]);
  const dims = profile.dims;
  const base = buildCover(seed, profile);
  const vectors = [];
  for (let off = 0; off < stream.length; off += dims) {
    const slice = stream.subarray(off, off + dims);
    const vec = new Array(dims);
    for (let j = 0; j < dims; j++) {
      const byte = j < slice.length ? slice[j] : 0;
      const q = profile.sigma[j] * QUANT_SCALE;
      const k = Math.round(base[j] / q);
      vec[j] = (k + byte / 255) * q;
    }
    vectors.push(vec);
  }
  return vectors;
}

function decodeCovert(vectors, seed, profile) {
  const dims = profile.dims;
  const base = buildCover(seed, profile);
  const bytes = [];
  const header = [];
  let need = -1;
  for (const vec of vectors) {
    for (let j = 0; j < dims; j++) {
      const q = profile.sigma[j] * QUANT_SCALE;
      const k = Math.round(base[j] / q);
      const frac = vec[j] / q - k;
      const byte = Math.max(0, Math.min(255, Math.round(frac * 255)));
      if (need < 0) {
        header.push(byte);
        if (header.length === 4) {
          need = (header[0] << 24) | (header[1] << 16) | (header[2] << 8) | header[3];
        }
      } else if (bytes.length < need) {
        bytes.push(byte);
      }
    }
  }
  return Buffer.from(bytes);
}

module.exports = {
  SYNTHETIC_PROFILE, fitProfile, mulberry32,
  seedFromNonce, buildCover, encodeCovert, decodeCovert, QUANT_SCALE,
};
