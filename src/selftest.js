/**
 * LATENT local loopback self-test. No network I/O — exercises the codecs and
 * the appearance layer end to end on synthetic fixtures.
 */
'use strict';

const crypto = require('crypto');
const whisper = require('./whisper');
const latent = require('./latent');

let failures = 0;
function check(name, cond) {
  if (cond) console.log('  ok   -', name);
  else { console.log('  FAIL -', name); failures++; }
}

async function main() {
  console.log('LATENT self-test\n');

  // --- Whisper control plane ---
  console.log('Whisper (control plane):');
  const outbound = Buffer.from('GET-TARGET 10.0.0.7:8443 && sleep 1');
  const req = whisper.buildRequest(outbound);
  check('request is a chat.completions body', req.model.includes('gpt-4o') && req.stream === true);
  const gotOut = whisper.parseRequest(req);
  check('outbound bytes round-trip via messages[]', gotOut.equals(outbound));

  const inbound = crypto.randomBytes(64);
  const chunks = [];
  const meta = await whisper.streamCompletion(inbound, async (s) => chunks.push(s));
  const gotIn = whisper.parseStream(chunks);
  check('inbound bytes round-trip via delta.content SSE', gotIn.equals(inbound));
  check('SSE terminates with [DONE]', chunks[chunks.length - 1].includes('[DONE]'));
  check('usage completion_tokens matches emitted words', (() => {
    const usageChunk = chunks.find((c) => c.includes('"finish_reason":"stop"'));
    const u = JSON.parse(usageChunk.slice(6).trim()).usage;
    return u.completion_tokens === meta.words;
  })());

  // --- Latent data plane ---
  console.log('\nLatent (data plane):');
  const bulk = crypto.randomBytes(200000);
  const embReq = latent.buildEmbeddingRequest(bulk);
  check('embedding request uses bulk input[]', embReq.model.includes('embedding') && embReq.input.length > 1);
  const gotBulk = latent.unpackUpload(embReq.input);
  check('bulk outbound round-trips via input[]', gotBulk.equals(bulk));

  const small = Buffer.from('control handshake payload');
  const vectors = latent.packDownload(small);
  const embResp = latent.buildEmbeddingResponse(vectors, embReq.input.length);
  check('embedding response dims = 3072', vectors[0].length === 3072);
  const maxAbs = Math.max(...vectors[0].map(Math.abs));
  check('vector magnitudes stay in plausible embedding range', maxAbs <= 0.01 && maxAbs > 0);
  const gotSmall = latent.unpackDownload(embResp.data.map((d) => d.embedding));
  check('inbound bytes round-trip via embedding tails', gotSmall.equals(small));

  console.log('\n' + (failures ? `${failures} FAILED` : 'ALL PASSED'));
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
