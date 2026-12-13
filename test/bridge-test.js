/**
 * Test the SOCKS5 -> gateway bridge: connect via SOCKS5, send a chunk,
 * get the echoed reply through the disguised embeddings channel.
 */
'use strict';

const net = require('net');
const { MockUpstream } = require('../relay/mock-upstream');
const { SocksBridge } = require('../relay/socks-bridge');

let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log('  ok   -', name, extra);
  else { console.log('  FAIL -', name, extra); failures++; }
}

function socksConnect(port, host, targetPort) {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => {
      s.write(Buffer.from([0x05, 0x01, 0x00]));
    });
    let stage = 0, buf = Buffer.alloc(0);
    s.on('data', (c) => {
      buf = Buffer.concat([buf, c]);
      if (stage === 0 && buf.length >= 2) {
        buf = buf.subarray(2);
        const req = Buffer.alloc(10);
        req[0] = 5; req[1] = 1; req[2] = 0; req[3] = 1;
        const ip = host.split('.').map(Number);
        req.set(ip, 4); req.writeUInt16BE(targetPort, 8);
        s.write(req); stage = 1;
      } else if (stage === 1 && buf.length >= 10) {
        buf = buf.subarray(10);
        resolve({ socket: s, early: Buffer.from(buf) });
      }
    });
    s.on('error', reject);
  });
}

async function main() {
  console.log('SOCKS5 -> gateway bridge test\n');
  const upstream = new MockUpstream(async (out) => out);
  const upPort = await upstream.listen(0);

  const bridge = new SocksBridge({ upstream: `http://127.0.0.1:${upPort}`, clientOpts: { lambda: 100 } });
  const bPort = await bridge.listen(0);

  const payload = Buffer.from('hello through the socks bridge');
  const { socket, early } = await socksConnect(bPort, '10.0.0.7', 443);

  const got = await new Promise((resolve) => {
    let data = Buffer.from(early);
    socket.on('data', (c) => { data = Buffer.concat([data, c]); });
    socket.write(payload);
    // Half-close so the bridge flushes the buffered <CHUNK payload.
    setTimeout(() => { if (!socket.destroyed) socket.end(); }, 500);
    setTimeout(() => resolve(data), 4000);
  });

  check('payload round-trips via SOCKS5 -> LATENT -> echo',
    got.includes(payload), `got ${got.length} bytes`);

  socket.destroy();
  bridge.server.closeAllConnections?.();
  bridge.server.close();
  await upstream.close();
  console.log('\n' + (failures ? `${failures} FAILED` : 'ALL PASSED'));
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
