'use strict';
const net = require('net');
const crypto = require('crypto');
const { ProdServer } = require('../src/server');
const { ProdSocksBridge } = require('../src/socks-bridge');

let fail = 0;
const ck = (n, c, x = '') => { console.log((c ? '  ok   - ' : '  FAIL - ') + n + (x ? ' ' + x : '')); if (!c) fail++; };

function socksConnect(port, host, targetPort) {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(Buffer.from([5, 1, 0])));
    let stage = 0, buf = Buffer.alloc(0);
    s.on('data', (c) => {
      buf = Buffer.concat([buf, c]);
      if (stage === 0 && buf.length >= 2) {
        buf = buf.subarray(2);
        const h = host.split('.').map(Number);
        const req = Buffer.from([5, 1, 0, 1, ...h, (targetPort >> 8) & 255, targetPort & 255]);
        s.write(req); stage = 1;
      } else if (stage === 1 && buf.length >= 10) {
        resolve({ socket: s, early: Buffer.from(buf.subarray(10)) });
      }
    });
    s.on('error', reject);
  });
}

async function main() {
  console.log('LATENT production SOCKS5 end-to-end\n');
  const secret = 'socks-prod-secret';

  // Real TCP echo target.
  const echo = net.createServer((s) => s.pipe(s));
  const echoPort = await new Promise((r) => echo.listen(0, '127.0.0.1', () => r(echo.address().port)));

  // Gateway: on session, dial the real target from header.
  const gw = new ProdServer({
    secret,
    onSession: (session, sid, headers) => {
      const fwd = headers['x-forwarded-for'] || '';
      const [host, portStr] = fwd.split(':');
      const port = parseInt(portStr, 10) || echoPort;
      const sock = net.connect(port, host === '127.0.0.1' ? '127.0.0.1' : host);
      sock.on('data', (d) => session.write(d, 'down'));
      (async () => { try { while (true) sock.write(await session.read()); } catch {} })();
      sock.on('close', () => session.close());
    },
  });
  const gwPort = await gw.listen(0);

  const bridge = new ProdSocksBridge({ upstream: `http://127.0.0.1:${gwPort}`, secret });
  const bPort = await bridge.listen(0);

  const payload = Buffer.from('SOCKS5 via LATENT production full duplex');
  const { socket, early } = await socksConnect(bPort, '127.0.0.1', echoPort);

  const got = await new Promise((resolve) => {
    let data = Buffer.from(early);
    socket.on('data', (c) => { data = Buffer.concat([data, c]); });
    socket.write(payload);
    setTimeout(() => resolve(data), 3000);
  });

  ck('SOCKS5 -> LATENT -> real TCP -> echo', got.includes(payload), `got ${got.length}B`);

  // larger payload
  const big = crypto.randomBytes(5000);
  const conn2 = await socksConnect(bPort, '127.0.0.1', echoPort);
  const got2 = await new Promise((resolve) => {
    let data = Buffer.from(conn2.early);
    conn2.socket.on('data', (c) => { data = Buffer.concat([data, c]); });
    conn2.socket.write(big);
    setTimeout(() => resolve(data), 5000);
  });
  ck('multi-frame SOCKS5 payload', got2.length >= big.length && got2.subarray(0, big.length).equals(big), `got ${got2.length}B`);

  socket.destroy(); conn2.socket.destroy();
  bridge.close(); gw.close(); echo.close();
  console.log('\n' + (fail ? `${fail} FAILED` : 'ALL PASSED'));
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
