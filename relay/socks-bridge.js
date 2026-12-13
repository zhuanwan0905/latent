/**
 * SOCKS5 -> LATENT gateway bridge.
 *
 * Fixes the biggest architecture gap from code review: Xray server forwards
 * decrypted traffic to socks5://127.0.0.1:1081, but nothing was listening.
 * This module listens on 1081 and tunnels each TCP stream through
 * LatentClient (embeddings-shaped HTTP calls).
 *
 * Note: this is a semantically honest half-duplex bridge — it maps each
 * client chunk to one disguised request/response. Interactive low-latency
 * traffic (SSH etc.) will be slow; bulk transfer is the intended use.
 */

'use strict';

const net = require('net');
const { LatentClient } = require('./gateway');

/** Create a buffered reader that does not lose bytes read past a boundary. */
function makeReader(socket) {
  let buf = Buffer.alloc(0);
  let waiters = [];
  socket.on('data', (c) => {
    buf = Buffer.concat([buf, c]);
    while (waiters.length && buf.length >= waiters[0].n) {
      const { n, resolve } = waiters.shift();
      const out = buf.subarray(0, n);
      buf = buf.subarray(n);
      resolve(out);
    }
  });
  socket.on('error', (e) => waiters.forEach((w) => w.reject(e)));
  // On client half-close, hand over whatever remains (may be < n).
  socket.on('end', () => {
    while (waiters.length) {
      const { resolve } = waiters.shift();
      const out = buf;
      buf = Buffer.alloc(0);
      resolve(out);
    }
  });
  return function readExactly(n) {
    if (buf.length >= n) {
      const out = buf.subarray(0, n);
      buf = buf.subarray(n);
      return Promise.resolve(out);
    }
    return new Promise((resolve, reject) => waiters.push({ n, resolve, reject }));
  };
}

async function socksHandshake(socket, readExactly) {
  const greeting = await readExactly(2);
  const nmethods = greeting[1];
  const methods = await readExactly(nmethods);
  if (!Array.from(methods).includes(0)) throw new Error('no-auth method not offered');
  socket.write(Buffer.from([0x05, 0x00]));

  const req = await readExactly(4);
  if (req[0] !== 5 || req[1] !== 1) throw new Error('only CONNECT supported');
  const atyp = req[3];
  let hostLen;
  if (atyp === 1) hostLen = 4;
  else if (atyp === 3) hostLen = (await readExactly(1))[0];
  else if (atyp === 4) hostLen = 16;
  else throw new Error('bad ATYP');
  const addr = await readExactly(hostLen + 2);
  const host = atyp === 3 ? addr.subarray(0, hostLen).toString() : `[${addr.subarray(0, hostLen).toString('hex')}]`;
  const port = addr.readUInt16BE(hostLen);
  socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
  return { host, port };
}

class SocksBridge {
  constructor(opts = {}) {
    this.client = new LatentClient(opts.upstream, opts.clientOpts || {});
    // allowHalfOpen: a client FIN must not close our write side before we
    // finish tunneling the buffered payload and write the response back.
    this.server = net.createServer({ allowHalfOpen: true }, (s) => this.handle(s));
    this.server.on('error', (e) => console.error('[socks-bridge] server error', e));
  }

  async handle(socket) {
    const read = makeReader(socket);
    let target;
    try { target = await socksHandshake(socket, read); }
    catch (e) { socket.destroy(); return; }
    console.log(`[socks-bridge] CONNECT ${target.host}:${target.port}`);

    // Forward loop: read chunks, tunnel via disguised embeddings calls, write
    // decoded responses back. Uses the same buffered reader (no byte loss).
    const CHUNK = 16384;
    try {
      while (true) {
        const chunk = await read(CHUNK);
        if (!chunk.length) break;
        const reply = await this.client.sendBulk(chunk);
        if (reply.length) socket.write(reply);
      }
    } catch (e) {
      if (!/closed|aborted/i.test(e.message)) console.error('[socks-bridge] error', e.message);
    }
    socket.end();
  }

  listen(port = 1081, host = '127.0.0.1') {
    return new Promise((resolve) => this.server.listen(port, host, () => resolve(this.server.address().port)));
  }
  close() {
    this.server.closeAllConnections?.();
    return new Promise((r) => this.server.close(r));
  }
}

module.exports = { SocksBridge, socksHandshake };
