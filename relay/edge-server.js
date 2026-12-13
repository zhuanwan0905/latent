/**
 * LATENT edge server — the public-facing HTTP(S) listener.
 *
 * Every request first passes through the decoy classifier. Only authenticated,
 * well-formed tunnel requests reach the LATENT server; everything else gets a
 * plausible OpenAI-style response.
 *
 * Fixes after review:
 *   - chat/SSE now streams chunk-by-chunk (timing model visible on the wire);
 *   - no fake `server: cloudflare` header (contradicts non-CF IP/ASN);
 *   - request body size cap + read timeout (anti-OOM);
 *   - x-request-id is 24-hex like real OpenAI (seed no longer sent verbatim).
 *
 * For real TLS, terminate TLS upstream (Caddy/nginx) and point it at this port.
 */

'use strict';

const http = require('http');
const crypto = require('crypto');
const decoy = require('./decoy');
const { LatentServer } = require('./gateway');

const MAX_BODY = 128 * 1024 * 1024; // 128 MB
const READ_TIMEOUT_MS = 30_000;

class EdgeServer {
  constructor(handler, opts = {}) {
    this.tunnelKey = opts.tunnelKey || 'sk-PROJECTKEY';
    this.rateLimitChance = opts.rateLimitChance ?? 0.01;
    this.latentServer = new LatentServer(handler);
    this.http = http.createServer((req, res) => this.route(req, res));
    this.http.requestTimeout = READ_TIMEOUT_MS;
    this.http.headersTimeout = READ_TIMEOUT_MS + 5000;
  }

  readBody(req) {
    return new Promise((resolve, reject) => {
      let raw = '';
      let size = 0;
      const timer = setTimeout(() => reject(new Error('read timeout')), READ_TIMEOUT_MS);
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          clearTimeout(timer);
          reject(new Error('body too large'));
          req.destroy();
          return;
        }
        raw += c;
      });
      req.on('end', () => { clearTimeout(timer); resolve(raw); });
      req.on('error', (e) => { clearTimeout(timer); reject(e); });
      req.on('aborted', () => { clearTimeout(timer); reject(new Error('aborted')); });
    });
  }

  async route(req, res) {
    let raw;
    try { raw = await this.readBody(req); }
    catch { return decoy.sendError(res, 413, decoy.ERRORS.bodyTooLarge()); }

    let body = {};
    let parseFailed = false;
    try { body = JSON.parse(raw || '{}'); } catch { parseFailed = true; }

    const verdict = decoy.classify(req, parseFailed ? null : body, raw,
      this.tunnelKey, { rateLimitChance: this.rateLimitChance });

    if (verdict.options) return decoy.sendOptions(res);
    if (!verdict.ok) return decoy.sendError(res, verdict.status, verdict.body);

    try {
      if (verdict.path === '/v1/embeddings') {
        const json = await this.latentServer.handleEmbeddings(body, req.headers);
        const payload = JSON.stringify(json);
        res.writeHead(200, decoy.jsonHeaders({ 'content-length': Buffer.byteLength(payload) }));
        res.end(payload);
      } else {
        // TRUE SSE STREAM: write each chunk as it is produced. No server:cf,
        // no fake CDN markers; 24-hex request id like the real API.
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          'connection': 'keep-alive',
          'date': new Date().toUTCString(),
          'x-request-id': 'req_' + crypto.randomBytes(12).toString('hex'),
          'openai-organization': 'org-' + crypto.randomBytes(12).toString('hex').slice(0, 20),
          'openai-version': '2020-10-01',
          'strict-transport-security': 'max-age=31536000; includeSubDomains',
        });
        res.flushHeaders();
        await this.latentServer.handleChat(body, async (chunk) => {
          if (!res.writableEnded) res.write(chunk);
        });
        if (!res.writableEnded) res.end();
      }
    } catch (e) {
      if (res.headersSent) { res.end(); return; }
      // Never leak internal errors / stack traces.
      return decoy.sendError(res, 500, decoy.ERRORS.internal());
    }
  }

  listen(port = 0, host = '127.0.0.1') {
    return new Promise((resolve) => {
      this.http.listen(port, host, () => resolve(this.http.address().port));
    });
  }
  close() { return new Promise((r) => this.http.close(r)); }
}

module.exports = { EdgeServer };
