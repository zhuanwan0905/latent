'use strict';
const net = require('net');
const crypto = require('crypto');
const { ProdServer } = require('../src/server');
const { ProdClient } = require('../src/client');

let fail = 0;
const ck = (n, c, x = '') => { console.log((c ? '  ok   - ' : '  FAIL - ') + n + (x ? ' ' + x : '')); if (!c) fail++; };

async function main() {
  console.log('LATENT production full-duplex tests\n');
  const secret = 'prod-e2e-secret';

  // TCP echo backend on an ephemeral port.
  const tcp = net.createServer((s) => s.pipe(s));
  const tcpPort = await new Promise((r) => tcp.listen(0, '127.0.0.1', () => r(tcp.address().port)));

  // Gateway server: on each session, connect an RLP stream to the TCP echo.
  const gw = new ProdServer({
    secret,
    onSession: (session, sid) => {
      const sock = net.connect(tcpPort, '127.0.0.1');
      sock.on('connect', () => {
        // Simulate TCP -> client writes via SSE: pump session inbound queue to socket
        // and socket data into session downQueue via write().
        session._tcp = sock;
      });
      sock.on('data', (d) => session.write(d, 'down'));
      sock.on('close', () => session.close());
      // client uplink bytes => forward to TCP
      const reader = (async () => { while (true) { const d = await session.read(); sock.write(d); } })();
      reader.catch(() => {});
    },
  });
  const gwPort = await gw.listen(0);

  const sid = crypto.randomBytes(8).toString('hex');
  const client = new ProdClient(`http://127.0.0.1:${gwPort}`, { secret, sessionId: sid });
  await client.start();

  // Send data, read echo back.
  const payload = Buffer.from('full duplex reliable encrypted payload');
  client.write(payload, 'up');

  const got = await Promise.race([
    client.read(),
    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000)),
  ]).catch((e) => Buffer.alloc(0));

  ck('full-duplex echo through gateway + TCP', got.equals(payload), `got ${got.length}B`);

  // Larger payload across multiple MTU frames
  const big = crypto.randomBytes(9000);
  client.write(big, 'up');
  let collected = Buffer.alloc(0);
  const deadline = Date.now() + 10000;
  while (collected.length < big.length && Date.now() < deadline) {
    const chunk = await Promise.race([client.read(), new Promise((r) => setTimeout(() => r(Buffer.alloc(0)), 500))]);
    if (chunk.length) collected = Buffer.concat([collected, chunk]);
  }
  ck('multi-frame payload reassembled', collected.length >= big.length && collected.subarray(0, big.length).equals(big), `got ${collected.length}B`);

  client.close();
  await gw.close();
  tcp.close();
  console.log('\n' + (fail ? `${fail} FAILED` : 'ALL PASSED'));
  process.exit(fail ? 1 : 0); // fetch keep-alive sockets may linger; force exit
}
main().catch((e) => { console.error(e); process.exit(1); });
