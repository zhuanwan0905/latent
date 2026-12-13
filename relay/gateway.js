/**
 * LATENT application-layer gateway.
 *
 * Sits behind Xray (or runs standalone). Turns a byte stream into a sequence
 * of innocent-looking LLM API calls:
 *   - bulk data  -> POST /v1/embeddings       (data plane, Latent codec)
 *   - occasional -> POST /v1/chat/completions (control plane, Whisper codec)
 *
 * Request cadence is Poisson-sampled (random intervals), never a fixed timer.
 * Upstream base URL is configurable so the whole thing can be loopback-tested.
 */

'use strict';

const crypto = require('crypto');
const { LATENT_ENC } = require('../src/constants');
const latent = require('../src/latent');
const whisper = require('../src/whisper');
const cover = require('../src/embedding-cover');

// Embedding carrier mode: 'v1' = fixed-scale tail digits; 'v2' = distribution-
// preserving cover with payload in mantissa residuals (statistically invisible).
let EMBED_MODE = 'v1';
let COVER_PROFILE = null;
let COVER_SEED = null;
function setCoverMode(profile, seed) {
  EMBED_MODE = 'v2';
  COVER_PROFILE = profile || cover.SYNTHETIC_PROFILE();
  COVER_SEED = seed || cover.seedFromNonce(require('crypto').randomBytes(16));
}
function useLegacyMode() { EMBED_MODE = 'v1'; }
function packVectors(buf) {
  return EMBED_MODE === 'v2'
    ? cover.encodeCovert(buf, COVER_SEED, COVER_PROFILE)
    : latent.packDownload(buf);
}
function unpackVectors(vectors, seed) {
  return EMBED_MODE === 'v2'
    ? cover.decodeCovert(vectors, seed !== undefined ? seed : COVER_SEED, COVER_PROFILE)
    : latent.unpackDownload(vectors);
}

/* --------------------------- scheduling ---------------------------- */

// Exponential inter-arrival -> Poisson process. `lambda` = calls per second.
function poissonDelay(lambda) {
  const u = Math.max(1e-9, Math.random());
  return -Math.log(u) / lambda;
}
function sleep(ms) { return new Promise((r) => setTimeout(r, Math.max(0, ms))); }

/* --------------------------- HTTP helpers --------------------------- */

const DEFAULT_HEADERS = {
  'content-type': 'application/json',
  'authorization': 'Bearer sk-PROJECTKEY',
  'openai-organization': 'org-PROJECTORG',
  'user-agent': 'OpenAI/JS 4.68.0',
  'accept': 'application/json, text/event-stream',
};

async function postJson(baseUrl, path, body, headers = {}) {
  const res = await fetch(baseUrl.replace(/\/$/, '') + path, {
    method: 'POST',
    headers: { ...DEFAULT_HEADERS, ...headers },
    body: JSON.stringify(body),
  });
  return res;
}

/* ------------------------------ client ------------------------------ */

class LatentClient {
  constructor(baseUrl, opts = {}) {
    this.baseUrl = baseUrl;
    this.lambda = opts.lambda || 2;          // avg embeddings calls / sec
    this.chatEvery = opts.chatEvery || 8;    // inject a chat call every N bulk calls
    this.counter = 0;
  }

  /** Send a buffer upstream through the embeddings (bulk) channel. */
  async sendBulk(buf) {
    await sleep(poissonDelay(this.lambda) * 1000);
    const body = latent.buildEmbeddingRequest(buf);
    // v2: send a random 24-hex nonce (real-looking request id). Both ends
    // derive the per-request cover seed via HMAC(nonce) — the seed itself is
    // never transmitted. Retry 429 with exponential backoff.
    const nonce = crypto.randomBytes(12).toString('hex');
    const headers = EMBED_MODE === 'v2' ? { 'x-request-id': 'req_' + nonce } : {};
    let res;
    for (let attempt = 0; attempt < 4; attempt++) {
      res = await postJson(this.baseUrl, '/v1/embeddings', body, headers);
      if (res.status !== 429) break;
      const wait = Math.min(8000, 200 * Math.pow(2, attempt)) + Math.random() * 100;
      await sleep(wait);
    }
    if (!res.ok) throw new Error('embeddings upstream ' + res.status);
    const json = await res.json();
    const seed = EMBED_MODE === 'v2' ? cover.seedFromNonce(Buffer.from(nonce, 'hex')) : COVER_SEED;
    return unpackVectors((json.data || []).map((d) => d.embedding), seed);
  }

  /** Occasional control-plane chat stream, payload hidden in delta words. */
  async sendControl(buf) {
    const body = whisper.buildRequest(buf);
    const res = await postJson(this.baseUrl, '/v1/chat/completions', body, {
      accept: 'text/event-stream',
    });
    if (!res.ok) throw new Error('chat upstream ' + res.status);
    const text = await res.text();
    const chunks = text.split('\n\n').filter(Boolean);
    return whisper.parseStream(chunks);
  }

  /** High-level: push bytes, periodically mixing in a chat-shaped call. */
  async push(buf) {
    const inbound = await this.sendBulk(buf);
    this.counter++;
    if (this.counter % this.chatEvery === 0) {
      // control message = small status packet; its response is decoded too
      await this.sendControl(Buffer.from('HEARTBEAT ' + this.counter));
    }
    return inbound;
  }
}

/* ------------------------------ server ------------------------------ */

/**
 * Minimal server side: accepts the disguised calls, extracts outbound bytes,
 * and replies with inbound bytes riding in the appearance layer.
 */
class LatentServer {
  constructor(handler) {
    this.handler = handler; // async (outboundBytes) => inboundBytes
  }

  async handleEmbeddings(body, headers = {}) {
    const outbound = latent.unpackUpload(body.input || []);
    const inbound = await this.handler(outbound);
    // v2: derive the cover seed via HMAC of the client nonce (never trust a
    // raw seed in a header). Nonce is a 24-hex request id, like the real API.
    let vectors;
    if (EMBED_MODE === 'v2') {
      let seed = COVER_SEED;
      const rid = headers['x-request-id'];
      if (rid && /^req_[0-9a-f]{24}$/.test(rid)) {
        seed = cover.seedFromNonce(Buffer.from(rid.slice(4), 'hex'));
      }
      vectors = cover.encodeCovert(inbound || Buffer.alloc(0), seed,
        COVER_PROFILE || cover.SYNTHETIC_PROFILE());
    } else {
      vectors = latent.packDownload(inbound || Buffer.alloc(0));
    }
    return latent.buildEmbeddingResponse(vectors, (body.input || []).length);
  }

  /**
   * Handle a chat request. If `write` is supplied, SSE chunks are pushed to it
   * as they are produced (true streaming — the timing model is visible on the
   * wire). Without `write`, chunks are buffered and returned as one string,
   * for loopback tests only.
   */
  async handleChat(body, write) {
    const outbound = whisper.parseRequest(body);
    const inbound = await this.handler(outbound);
    if (typeof write === 'function') {
      await whisper.streamCompletion(inbound || Buffer.alloc(0), write);
      return null;
    }
    const chunks = [];
    await whisper.streamCompletion(inbound || Buffer.alloc(0), async (s) => chunks.push(s));
    return chunks.join('');
  }
}

module.exports = {
  LatentClient, LatentServer, poissonDelay, postJson, DEFAULT_HEADERS,
  setCoverMode, useLegacyMode,
};
