/**
 * LATENT production SOCKS5 bridge.
 *
 * Full-duplex SOCKS5 proxy: each connection opens one ProdSession to the
 * LATENT gateway, which dials the real target. Local socket <-> encrypted
 * reliable RLP stream, bidirectional with proper half-close handling.
 */

'use strict';

const net = require('net');
const { ProdClient } = require('./client');

function makeReader(socket) {
  let buf = Buffer.alloc(0);
  const waiters = [];
  socket.on('data', (c) => {
    buf = Buffer.concat([buf, c]);
    while (waiters.length && buf.length >= waiters[0].n) {
      const { n, resolve } = waiters.shift();
      const out = buf.subarray(0, n);
      buf = buf.subarray(n);
      resolve(out);
    }
  });
  socket.on('end', () => {
    while (waiters.length) { const { resolve } = waiters.shift(); resolve(buf); buf = Buffer.alloc(0); }
  });
  socket.on('error', (e) => waiters.forEach((w) => w.reject(e)));
  return (n) => buf.length >= n
    ? Promise.resolve((() => { const o = buf.subarray(0, n); buf = buf.subarray(n); return o; })())
    : new Promise((resolve, reject) => waiters.push({ n, resolve, reject }));
}

async function handshake(socket, read) {
  const g = await read(2);
  const methods = await read(g[1]);
  if (!Array.from(methods).includes(0)) throw new Error('auth required');
  socket.write(Buffer.from([5, 0]));
  const req = await read(4);
  if (req[1] !== 1) throw new Error('only CONNECT');
  const atyp = req[3];
  let host;
  if (atyp === 1) host = Array.from(await read(4)).join('.');
  else if (atyp === 3) {
    const hostLen = (await read(1))[0];
    host = (await read(hostLen)).toString();
  }
  else if (atyp === 4) host = '[' + (await read(16)).toString('hex') + ']';
  else throw new Error('bad ATYP');
  const portBuf = await read(2);
  const port = portBuf.readUInt16BE(0);
  socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
  return { host, port };
}

class ProdSocksBridge {
  constructor(opts) {
    this.opts = opts; // { upstream, secret, ... }
    this.server = net.createServer({ allowHalfOpen: true }, (s) => this.handle(s));
  }

  async handle(socket) {
    const read = makeReader(socket);
    let target;
    try { target = await handshake(socket, read); }
    catch { socket.destroy(); return; }
    console.log(`[latent-socks] CONNECT ${target.host}:${target.port}`);

    const client = new ProdClient(this.opts.upstream, {
      secret: this.opts.secret,
      targetHost: target.host,
      targetPort: target.port,
    });
    await client.start();

    // local -> remote: forward every chunk immediately (true full-duplex;
    // no waiting for an MTU-sized buffer). makeReader's leftover bytes after
    // the handshake are flushed first.
    const leftover = await read(0);
    if (leftover.length) client.write(leftover, 'up');
    socket.on('data', (chunk) => client.write(chunk, 'up'));

    // remote -> local
    (async () => {
      try {
        while (true) {
          const data = await client.read();
          if (!socket.writable) break;
          socket.write(data);
        }
      } catch { /* closed */ }
      socket.end();
    })();

    socket.on('close', () => client.close());
  }

  listen(port = 1080, host = '127.0.0.1') {
    return new Promise((r) => this.server.listen(port, host, () => r(this.server.address().port)));
  }
  close() { this.server.closeAllConnections?.(); return new Promise((r) => this.server.close(r)); }
}

module.exports = { ProdSocksBridge, handshake };
