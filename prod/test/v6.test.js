'use strict';
/**
 * IPv6 end-to-end test for the LATENT production protocol.
 * Server binds ONLY to the /128 IPv6 address; client connects over IPv6.
 * Verifies full-duplex reliable transfer over a v6-only path.
 *
 * Usage: node test/v6.test.js [V6_HOST] [V6_CLIENT_HOST]
 *   default: ::1 / ::1 (loopback v6)
 */
const net = require('net');
const crypto = require('crypto');
const { ProdServer } = require('../src/server');
const { ProdClient } = require('../src/client');

let fail = 0;
const ck = (n, c, x = '') => { console.log((c ? '  ok   - ' : '  FAIL - ') + n + (x ? ' ' + x : '')); if (!c) fail++; };

async function main() {
  const V6_HOST = process.argv[2] || '::1';
  const secret = 'v6-fixture-secret';
  console.log(`LATENT IPv6 test (server binds ${V6_HOST})\n`);

  // v6 TCP echo target
  const echo = net.createServer((s) => s.pipe(s));
  const echoPort = await new Promise((r) => echo.listen(0, V6_HOST, () => r(echo.address().port)));

  // gateway binds v6 only
  const gw = new ProdServer({
    secret,
    onSession: (session, sid, headers) => {
      // Target echo server is bound on v6; force v6 target regardless of
      // whatever host the client advertised.
      const portStr = (headers['x-forwarded-for'] || '').split(':').pop();
      const sock = net.connect(parseInt(portStr, 10) || echoPort, V6_HOST);
      sock.on('data', (d) => session.write(d, 'down'));
      (async () => { try { while (true) sock.write(await session.read()); } catch {} })();
      sock.on('close', () => session.close());
    },
  });
  const gwPort = await new Promise((r) => gw.http.listen(0, V6_HOST, () => r(gw.http.address().port)));

  const sid = crypto.randomBytes(8).toString('hex');
  const base = `http://[${V6_HOST}]:${gwPort}`;
  const client = new ProdClient(base, { secret, sessionId: sid });
  await client.start();

  const small = Buffer.from('IPv6 full duplex LATENT payload');
  client.write(small, 'up');
  const got = await Promise.race([
    client.read(),
    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000)),
  ]).catch(() => Buffer.alloc(0));
  ck('IPv6 small payload round-trip', got.equals(small), `got ${got.length}B`);

  const big = crypto.randomBytes(12000);
  client.write(big, 'up');
  let collected = Buffer.alloc(0);
  const deadline = Date.now() + 10000;
  while (collected.length < big.length && Date.now() < deadline) {
    const chunk = await Promise.race([client.read(), new Promise((r) => setTimeout(() => r(Buffer.alloc(0)), 500))]);
    if (chunk.length) collected = Buffer.concat([collected, chunk]);
  }
  ck('IPv6 multi-frame payload', collected.length >= big.length && collected.subarray(0, big.length).equals(big), `got ${collected.length}B`);

  client.close();
  gw.http.closeAllConnections?.();
  await new Promise((r) => gw.http.close(r));
  echo.close();
  console.log('\n' + (fail ? `${fail} FAILED` : 'ALL PASSED'));
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
