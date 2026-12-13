/**
 * RLP — Reliable Latent Protocol session core.
 *
 * A full-duplex, reliable, encrypted byte-stream carried over two independent
 * disguised HTTP streams (upstream embeddings, downstream chat SSE).
 *
 * Features:
 *   - AES-256-GCM encryption with per-message nonce (authenticated)
 *   - sequence numbers, ACKs, selective retransmit, out-of-order reassembly
 *   - bidirectional: each side is both sender and receiver
 *   - MTU-sized frames; session key from ECDH-like shared secret fixture
 *
 * Wire frame (encrypted, then serialized into the covert carrier):
 *   {
 *     t: "d"|"a"|"h",   // data / ack / hello
 *     s: uint32,         // seq (data) or ack number
 *     n: uint32,         // ack bitmap for selective ack (optional)
 *     p: base64          // ciphertext (data only)
 *   }
 */

'use strict';

const crypto = require('crypto');

const MTU = 3072;                 // payload bytes per data frame (fits 1 embedding vector)
const RETRANS_MS = 800;
const ACK_DELAY_MS = 40;
const WINDOW = 64;

function aeadKeyFromSecret(secret) {
  return crypto.createHash('sha256').update(secret).digest();
}

/** Encrypt a plaintext buffer with AES-256-GCM. Returns base64 blob. */
function encrypt(key, plaintext, aad) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  if (aad) cipher.setAAD(Buffer.from(String(aad)));
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([nonce, tag, enc]).toString('base64');
}

function decrypt(key, blob, aad) {
  const raw = Buffer.from(blob, 'base64');
  if (raw.length < 28) throw new Error('rlp: ciphertext too short');
  const nonce = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const enc = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  if (aad) decipher.setAAD(Buffer.from(String(aad)));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]);
}

/**
 * One direction of a reliable byte stream: sender tracks unacked frames,
 * receiver reassembles by seq and emits ordered bytes.
 */
class StreamHalf {
  constructor(label) {
    this.label = label;
    this.sendSeq = 0;
    this.unacked = new Map();     // seq -> {frame, time}
    this.recvNext = 0;            // next expected in-order seq
    this.recvBuf = new Map();     // seq -> plaintext
    this.outbox = [];             // frames to transmit on next poll
    this.timers = new Map();
  }

  /** Queue a plaintext buffer; returns array of data frames to send. */
  send(data) {
    const frames = [];
    for (let off = 0; off < data.length; off += MTU) {
      const chunk = data.subarray(off, off + MTU);
      const seq = this.sendSeq++;
      const frame = { t: 'd', s: seq, p: chunk.toString('base64') };
      this.unacked.set(seq, { frame, time: Date.now() });
      frames.push(frame);
    }
    this.outbox.push(...frames);
    return frames;
  }

  /** Receive a data frame; return ordered plaintext bytes now deliverable. */
  onData(frame) {
    const seq = frame.s;
    const plain = Buffer.from(frame.p, 'base64');
    if (seq >= this.recvNext) {
      this.recvBuf.set(seq, plain);
      const out = [];
      while (this.recvBuf.has(this.recvNext)) {
        out.push(this.recvBuf.get(this.recvNext));
        this.recvBuf.delete(this.recvNext);
        this.recvNext++;
      }
      return Buffer.concat(out);
    }
    return Buffer.alloc(0); // duplicate / already delivered
  }

  /** Receive an ACK frame: clear acked seqs. Returns ack frame for piggyback. */
  onAck(frame) {
    // s = next expected seq => all seq < s are cumulatively acknowledged.
    if (frame.s != null) {
      for (const seq of Array.from(this.unacked.keys())) {
        if (seq < frame.s) this.unacked.delete(seq);
      }
    }
    if (frame.n != null) {
      // selective ack bitmap: bit i covers seq (frame.s + i)
      for (let i = 0; i < 32; i++) {
        if (frame.n & (1 << i)) this.unacked.delete(frame.s + i);
      }
    }
  }

  /** Build a cumulative+selective ACK frame for the highest contiguous seq. */
  buildAck() {
    let base = this.recvNext;
    let bitmap = 0;
    for (let i = 0; i < 32; i++) {
      if (this.recvBuf.has(base + i)) bitmap |= (1 << i);
    }
    return { t: 'a', s: base, n: bitmap >>> 0 };
  }

  /** Frames to retransmit now (unacked past RETRANS_MS). */
  retransmit() {
    const now = Date.now();
    const out = [];
    for (const [seq, entry] of this.unacked) {
      if (now - entry.time >= RETRANS_MS) {
        entry.time = now;
        out.push(entry.frame);
      }
    }
    return out;
  }

  takeOutbox() {
    const out = this.outbox;
    this.outbox = [];
    return out;
  }
}

/**
 * A full-duplex RLP session: encrypts/decrypts frames and manages both
 * directions. Transport-agnostic — feed it frames, it gives you frames.
 */
class RLPSession {
  constructor(secret, opts = {}) {
    this.key = aeadKeyFromSecret(secret);
    this.mtu = opts.mtu || MTU;
    this.tx = new StreamHalf('tx');
    this.rx = new StreamHalf('rx');
    // sessionId must be shared by both peers (agreed during handshake).
    this.sessionId = opts.sessionId || crypto.randomBytes(8).toString('hex');
  }

  /** Encrypt and wrap an outgoing data frame. */
  wrap(frame) {
    const wire = { ...frame };
    if (frame.t === 'd') {
      // AAD binds seq + session id to ciphertext (anti-replay/anti-swap).
      wire.p = encrypt(this.key, Buffer.from(frame.p, 'base64'),
        `${this.sessionId}:${frame.s}`);
    }
    return wire;
  }

  /** Unwrap an incoming wire frame (decrypt data). */
  unwrap(wire) {
    const frame = { ...wire };
    if (wire.t === 'd') {
      frame.p = decrypt(this.key, wire.p, `${this.sessionId}:${wire.s}`).toString('base64');
    }
    return frame;
  }

  /** Queue outbound bytes; returns encrypted wire frames. */
  send(data) {
    return this.tx.send(data).map((f) => this.wrap(f));
  }

  /** Feed inbound wire frames; returns ordered plaintext bytes. */
  receive(wires) {
    const out = [];
    for (const w of wires) {
      const f = this.unwrap(w);
      if (f.t === 'd') {
        const chunk = this.rx.onData(f);
        if (chunk.length) out.push(chunk);
        // ACK is piggybacked by pollAck(), not sent inline here.
      } else if (f.t === 'a') {
        this.tx.onAck(f);
      }
    }
    return out.length ? Buffer.concat(out) : Buffer.alloc(0);
  }

  /** Frames that should go out now: retransmits + pending ACKs. */
  poll() {
    const frames = [];
    for (const f of this.tx.retransmit()) frames.push(this.wrap(f));
    frames.push(this.rx.buildAck());
    return frames;
  }
}

module.exports = { RLPSession, StreamHalf, encrypt, decrypt, MTU, aeadKeyFromSecret };
