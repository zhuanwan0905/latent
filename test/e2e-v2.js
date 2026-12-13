/**
 * End-to-end test in v2 (distribution-preserving) embedding mode.
 */
'use strict';

const crypto = require('crypto');
const gw = require('../relay/gateway');
const { MockUpstream } = require('../relay/mock-upstream');

let failures = 0;
function check(name, cond) {
  if (cond) console.log('  ok   -', name);
  else { console.log('  FAIL -', name); failures++; }
}

async function main() {
  console.log('LATENT end-to-end test (v2 distribution-preserving carrier)\n');

  const profile = require('../src/embedding-cover').SYNTHETIC_PROFILE();
  const seed = require('../src/embedding-cover').seedFromNonce(crypto.randomBytes(16));
  gw.setCoverMode(profile, seed);

  const upstream = new MockUpstream(async (outbound) => outbound);
  const port = await upstream.listen(0);
  const base = `http://127.0.0.1:${port}`;

  const client = new gw.LatentClient(base, { lambda: 50, chatEvery: 3 });

  const bulk = crypto.randomBytes(100000);
  const got = await client.sendBulk(bulk);
  check('bulk round-trips through v2 embeddings carrier', got.equals(bulk));

  const ctrl = Buffer.from('v2 control ping');
  const gotCtrl = await client.sendControl(ctrl);
  check('control path still works in v2 mode', gotCtrl.equals(ctrl));

  await upstream.close();
  console.log('\n' + (failures ? `${failures} FAILED` : 'ALL PASSED'));
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
