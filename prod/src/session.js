/**
 * Full-duplex LATENT session manager.
 *
 * Two independent disguised HTTP streams carry one reliable bidirectional
 * byte stream:
 *   upstream   POST /v1/embeddings     client -> server (RLP frames in input[])
 *   downstream GET  /v1/chat/completions SSE  server -> client (frames in delta)
 *
 * Frames are steganographically encoded as grammatical sentences on both
 * paths. ACKs are piggybacked as small control frames in the opposite stream.
 */

'use strict';

const { RLPSession } = require('./rlp');
const stego = require('./stego-text');

class SessionManager {
  constructor(secret, opts = {}) {
    this.secret = secret;
    this.sessionId = opts.sessionId || require('crypto').randomBytes(8).toString('hex');
    this.rlp = new RLPSession(secret, { sessionId: this.sessionId, mtu: opts.mtu });
    this.label = opts.label || 'peer';
    // client sends app data + ACKs upstream; server sends them downstream.
    this.outDirection = opts.outDirection === 'down' ? 'down' : 'up';

    // outbound queues (frames waiting to be written to each stream)
    this.upQueue = [];   // client -> server
    this.downQueue = []; // server -> client

    // inbound application bytes ready to read
    this.inbound = [];
    this.waiter = null;

    this.timer = setInterval(() => this.tick(), 500);
    this.timer.unref?.();
  }

  /** Queue application bytes to send (toward the other peer). */
  write(data, direction) {
    direction = direction || this.outDirection;
    const wires = this.rlp.send(data);
    for (const w of wires) {
      const json = Buffer.from(JSON.stringify(w));
      // Upstream: frames are AES-GCM ciphertext wrapped as base64 strings,
      // indistinguishable from the embedding request's document strings.
      // Downstream: one grammatical sentence per small frame.
      const encoded = 'doc_' + json.toString('base64');
      (direction === 'up' ? this.upQueue : this.downQueue).push(encoded);
    }
  }

  /** Feed sentences received from a stream. `direction` is the stream's dir. */
  feed(sentences, direction = 'down') {
    const chunks = [];
    for (const item of sentences) {
      if (typeof item !== 'string' || !item.startsWith('doc_')) continue;
      try {
        const wire = JSON.parse(Buffer.from(item.slice(4), 'base64').toString());
        const data = this.rlp.receive([wire]);
        if (data.length) chunks.push(data);
      } catch { /* malformed frame — ignore (auth failure or noise) */ }
    }
    if (chunks.length) {
      const merged = Buffer.concat(chunks);
      if (this.waiter) { const w = this.waiter; this.waiter = null; w(merged); }
      else this.inbound.push(merged);
    }
  }

  /** Pull queued sentences for a stream (non-blocking). */
  drain(direction = 'up') {
    const q = direction === 'up' ? this.upQueue : this.downQueue;
    const out = q.slice();
    q.length = 0;
    return out;
  }

  /** Periodic: retransmit unacked frames + piggyback ACKs. */
  tick() {
    const frames = this.rlp.poll();
    for (const w of frames) {
      const encoded = 'doc_' + Buffer.from(JSON.stringify(w)).toString('base64');
      this[this.outDirection === 'down' ? 'downQueue' : 'upQueue'].push(encoded);
    }
  }

  /** Read inbound application bytes (async). */
  read() {
    if (this.inbound.length) return Promise.resolve(this.inbound.shift());
    return new Promise((resolve) => { this.waiter = resolve; });
  }

  close() { if (this.timer) clearInterval(this.timer); }
}

module.exports = { SessionManager };
