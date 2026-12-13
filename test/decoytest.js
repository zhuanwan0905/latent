/**
 * Active-probe resistance test: hammer the edge server with the kinds of
 * requests a GFW active prober / scanner would send, and assert that every one
 * returns a plausible OpenAI-style response (never a tunnel leak or stack).
 */
'use strict';

const http = require('http');
const { EdgeServer } = require('../relay/edge-server');

let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log('  ok   -', name, extra);
  else { console.log('  FAIL -', name, extra); failures++; }
}

function request(port, method, path, headers = {}, body = '') {
  return new Promise((resolve) => {
    const data = typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: {
      'content-length': Buffer.byteLength(data), ...headers,
    } }, (res) => {
      let raw = '';
      res.on('data', (c) => raw += c);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: raw }));
    });
    req.on('error', () => resolve({ status: 0, headers: {}, body: '' }));
    req.end(data);
  });
}

function isOpenAiErrorShape(r) {
  try {
    const j = JSON.parse(r.body);
    return j.error && typeof j.error.message === 'string' &&
      typeof j.error.type === 'string' && 'code' in j.error;
  } catch { return false; }
}

async function main() {
  console.log('Active-probe decoy test\n');
  const edge = new EdgeServer(async (out) => out, { tunnelKey: 'sk-REALKEY', rateLimitChance: 0 });
  const port = await edge.listen(0);

  const probes = [
    ['GET /', 'GET', '/', {}, ''],
    ['GET /v1/embeddings', 'GET', '/v1/embeddings', {}, ''],
    ['POST random path', 'POST', '/admin', { authorization: 'Bearer sk-REALKEY' }, {}],
    ['POST /v1/embeddings no auth', 'POST', '/v1/embeddings', {}, { model: 'text-embedding-3-large', input: ['x'] }],
    ['POST wrong key', 'POST', '/v1/embeddings', { authorization: 'Bearer sk-WRONG' }, { model: 'text-embedding-3-large', input: ['x'] }],
    ['POST malformed JSON', 'POST', '/v1/embeddings', { authorization: 'Bearer sk-REALKEY', 'content-type': 'application/json' }, '{bad json'],
    ['POST missing model', 'POST', '/v1/embeddings', { authorization: 'Bearer sk-REALKEY' }, { input: ['x'] }],
    ['POST bad model name', 'POST', '/v1/embeddings', { authorization: 'Bearer sk-REALKEY' }, { model: 'evil-model', input: ['x'] }],
    ['POST chat missing messages', 'POST', '/v1/chat/completions', { authorization: 'Bearer sk-REALKEY' }, { model: 'gpt-4o' }],
    ['POST body is array', 'POST', '/v1/embeddings', { authorization: 'Bearer sk-REALKEY' }, []],
    ['PUT method', 'PUT', '/v1/models', { authorization: 'Bearer sk-REALKEY' }, {}],
    ['DELETE method', 'DELETE', '/v1/embeddings', { authorization: 'Bearer sk-REALKEY' }, {}],
    ['HEAD probe', 'HEAD', '/v1/embeddings', {}, ''],
  ];

  console.log('Probe responses (all must look like a normal AI API):');
  for (const [name, method, path, headers, body] of probes) {
    const r = await request(port, method, path, headers, body);
    const shaped = r.status === 404 || isOpenAiErrorShape(r);
    const hasReqId = /^req_[0-9a-f]{24}$/.test(r.headers['x-request-id'] || '');
    const noFakeCF = r.headers.server !== 'cloudflare'; // no contradictory CDN marker
    const noStack = !/at .*\.js:|Error:|node:internal/i.test(r.body);
    check(name, shaped && hasReqId && noFakeCF && noStack,
      `[${r.status}] ${r.headers['content-type'] || ''}`);
  }

  // CORS preflight
  const opt = await request(port, 'OPTIONS', '/v1/embeddings', {
    origin: 'https://example.com', 'access-control-request-method': 'POST',
  }, '');
  check('OPTIONS preflight answered', opt.status === 200 && !!opt.headers['access-control-allow-origin']);

  // A genuine tunnel request still works.
  const crypto = require('crypto');
  const goodBody = { model: 'text-embedding-3-large', input: require('../src/latent').packUpload(Buffer.from('hello')) };
  gwSetSeed();
  const good = await request(port, 'POST', '/v1/embeddings', {
    authorization: 'Bearer sk-REALKEY', 'content-type': 'application/json',
  }, goodBody);
  check('authenticated tunnel request reaches handler', good.status === 200 &&
    (good.headers['content-type'] || '').includes('application/json'));

  await edge.close();
  console.log('\n' + (failures ? `${failures} FAILED` : 'ALL PASSED'));
  process.exit(failures ? 1 : 0);
}

function gwSetSeed() {
  // v1 carrier is default; no seed needed. Kept as a hook for v2 tests.
}

main().catch((e) => { console.error(e); process.exit(1); });
