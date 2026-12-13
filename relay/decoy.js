/**
 * Active-probe decoy layer for the LATENT edge server.
 *
 * Any request that is not an authenticated, well-formed tunnel request gets
 * a byte-for-byte-plausible OpenAI API response: identical error schema,
 * status codes, headers and randomized latency. A prober (GFW active probe,
 * masscan, curl, nmap) sees a normal LLM API that rejects bad input.
 *
 * Tunnel recognition is strict: correct path + POST + valid Bearer key +
 * valid JSON + expected body shape. Everything else is a decoy.
 */

'use strict';

const crypto = require('crypto');

const VALID_MODELS = new Set(['gpt-4o-2024-08-06', 'text-embedding-3-large', 'gpt-4o', 'text-embedding-3-small']);

function rid() { return 'req_' + crypto.randomBytes(16).toString('hex').slice(0, 24); }
function org() { return 'org-' + crypto.randomBytes(12).toString('hex').slice(0, 20); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// Realistic error envelope. `code` and `param` mirror OpenAI's schema.
function err(message, type, code = null, param = null) {
  return { error: { message, type, param, code } };
}

const ERRORS = {
  invalidKey: (key) => err(
    `Incorrect API key provided: ${maskKey(key)}. You can find your API key at https://platform.openai.com/account/api-keys.`,
    'invalid_request_error', 'invalid_api_key'),
  missingKey: () => err(
    'Missing API key. You can find your API key at https://platform.openai.com/account/api-keys.',
    'invalid_request_error', 'invalid_api_key'),
  invalidUrl: (method, path) => err(
    `Invalid URL (${method} ${path})`, 'invalid_request_error', null),
  invalidJson: () => err(
    'Invalid JSON body: Expecting value: line 1 column 1 (char 0). See https://platform.openai.com/docs/guides/error-codes/api-errors.',
    'invalid_request_error', 'invalid_json_body'),
  bodyNotObject: () => err(
    'Invalid type for body: expected an object.', 'invalid_request_error', null),
  missingModel: () => err(
    'you must provide a model parameter', 'invalid_request_error', null),
  modelNotFound: (m) => err(
    `The model \`${m}\` does not exist or you do not have access to it.`,
    'invalid_request_error', 'model_not_found'),
  missingInput: () => err(
    'you must provide an input parameter', 'invalid_request_error', null, 'input'),
  missingMessages: () => err(
    'you must provide messages', 'invalid_request_error', null, 'messages'),
  rateLimit: () => err(
    'Rate limit reached for requests in organization. Please try again in 1.4s.',
    'rate_limit_error', 'rate_limit_exceeded'),
  internal: () => err(
    'An internal error occurred while processing your request.',
    'server_error', 'internal_server_error'),
  bodyTooLarge: () => err(
    'Request entity too large.', 'invalid_request_error', 'request_too_large'),
};

function maskKey(key) {
  if (!key) return 'None';
  const k = String(key);
  if (k.length <= 8) return k[0] + '***';
  return k.slice(0, 3) + '***' + k.slice(-4);
}

// Header set a real OpenAI JSON error carries. NOTE: no fake `server:
// cloudflare` / `cf-ray` — those contradict a non-CF origin IP/ASN and were
// a detection signal. Let a real front proxy add its own Server/CF headers.
function jsonHeaders(extra = {}) {
  return {
    'content-type': 'application/json; charset=utf-8',
    'date': new Date().toUTCString(),
    'x-request-id': rid(),
    'openai-organization': org(),
    'openai-version': '2020-10-01',
    'strict-transport-security': 'max-age=31536000; includeSubDomains',
    'cache-control': 'no-store',
    ...extra,
  };
}

/** Send a decoy error. Adds small randomized latency so timing isn't constant. */
async function sendError(res, status, body) {
  await sleep(30 + Math.random() * 180);
  const payload = JSON.stringify(body);
  res.writeHead(status, jsonHeaders({ 'content-length': Buffer.byteLength(payload) }));
  res.end(payload);
}

// OPTIONS CORS preflight, which real API endpoints answer.
async function sendOptions(res) {
  await sleep(20 + Math.random() * 60);
  res.writeHead(200, {
    'date': new Date().toUTCString(),
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type, openai-organization, x-request-id',
    'access-control-max-age': '86400',
    'content-length': '0',
  });
  res.end();
}

/**
 * Decide whether a request is a genuine tunnel request.
 * Returns { ok:true } or { ok:false, status, body } describing the decoy reply.
 */
function classify(req, body, raw, tunnelKey, opts = {}) {
  const rateLimitChance = opts.rateLimitChance ?? 0.01;
  const method = (req.method || 'GET').toUpperCase();
  const path = (req.url || '/').split('?')[0];

  if (method === 'OPTIONS') return { options: true };
  if (method !== 'POST') return { status: 404, body: ERRORS.invalidUrl(method, path) };

  // Only the two known endpoints exist.
  if (path !== '/v1/embeddings' && path !== '/v1/chat/completions') {
    return { status: 404, body: ERRORS.invalidUrl(method, path) };
  }

  // Auth check.
  const auth = req.headers.authorization || '';
  const key = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!key) return { status: 401, body: ERRORS.missingKey() };
  if (key !== tunnelKey) return { status: 401, body: ERRORS.invalidKey(key) };

  // Body must be valid JSON object.
  if (raw.trim() === '') return { status: 400, body: ERRORS.invalidJson() };
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { status: 400, body: ERRORS.bodyNotObject() };
  }

  // Model checks.
  if (!body.model) return { status: 400, body: ERRORS.missingModel() };
  if (!VALID_MODELS.has(body.model)) return { status: 404, body: ERRORS.modelNotFound(body.model) };

  // Endpoint-specific shape.
  if (path === '/v1/embeddings') {
    if (!body.input) return { status: 400, body: ERRORS.missingInput() };
    if (body.model.indexOf('embedding') === -1) {
      return { status: 400, body: ERRORS.modelNotFound(body.model) };
    }
  } else {
    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      return { status: 400, body: ERRORS.missingMessages() };
    }
    if (body.model.indexOf('embedding') !== -1) {
      return { status: 400, body: ERRORS.modelNotFound(body.model) };
    }
  }

  // Small chance to emit a plausible rate-limit on otherwise-valid traffic.
  if (Math.random() < rateLimitChance) return { status: 429, body: ERRORS.rateLimit() };

  return { ok: true, path };
}

module.exports = {
  classify, sendError, sendOptions, ERRORS, jsonHeaders, VALID_MODELS,
};
