/**
 * End-to-end test: LatentClient -> HTTP (mock LLM API) -> LatentServer -> back.
 * Verifies both bulk (embeddings) and control (chat SSE) paths round-trip.
 */
'use strict';

const crypto = require('crypto');
const { LatentClient } = require('../relay/gateway');
const { MockUpstream } = require('../relay/mock-upstream');

let failures = 0;
function check(name, cond) {
  if (cond) console.log('  ok   -', name);
  else { console.log('  FAIL -', name); failures++; }
}

async function main() {
  console.log('LATENT end-to-end test\n');

  // Upstream echoes whatever outbound bytes it extracts back as inbound.
  const upstream = new MockUpstream(async (outbound) => outbound);
  const port = await upstream.listen(0);
  const base = `http://127.0.0.1:${port}`;

  const client = new LatentClient(base, { lambda: 50, chatEvery: 2 });

  console.log('Bulk path (POST /v1/embeddings):');
  const bulk = crypto.randomBytes(120000);
  const gotBulk = await client.sendBulk(bulk);
  check('bulk bytes round-trip through embeddings API', gotBulk.equals(bulk));

  console.log('\nControl path (POST /v1/chat/completions stream):');
  const ctrl = Buffer.from('STATUS: node alive, key rotating');
  const gotCtrl = await client.sendControl(ctrl);
  check('control bytes round-trip through SSE delta words', gotCtrl.equals(ctrl));

  console.log('\nHigh-level push with random cadence + injected chat:');
  const mixed = Buffer.from('mixed payload with periodic heartbeat');
  const gotMixed = await client.push(mixed);
  check('mixed push round-trips', gotMixed.equals(mixed));
  check('chat injection counter advanced', client.counter === 1);

  await upstream.close();
  console.log('\n' + (failures ? `${failures} FAILED` : 'ALL PASSED'));
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
