/**
 * LATENT edge server — the public-facing HTTP(S) listener.
 *
 * Every request first passes through the decoy classifier. Only authenticated,
 * well-formed tunnel requests reach the LATENT server; everything else gets a
 * plausible OpenAI-style response. This is the component a GFW active probe
 * actually talks to.
 *
 * For real TLS, terminate TLS upstream (nginx/Xray) and point it at this port,
 * or wrap with https.createServer using the cert from xray/gen-cert.sh.
 */
'use strict';

const http = require('http');
const crypto = require('crypto');
const decoy = require('./decoy');
const { LatentServer } = require('./gateway');

class EdgeServer {
  constructor(handler, opts = {}) {
    this.tunnelKey = opts.tunnelKey || 'sk-PROJECTKEY';
    this.rateLimitChance = opts.rateLimitChance ?? 0.01;
    this.latentServer = new LatentServer(handler);
    this.http = http.createServer((req, res) => this.route(req, res));
  }

  async route(req, res) {
    let raw = '';
    try {
      for await (const c of req) raw += c;
    } catch { /* client aborted — fall through with empty body */ }

    let body = {};
    let parseFailed = false;
    try { body = JSON.parse(raw || '{}'); } catch { parseFailed = true; }

    const verdict = decoy.classify(req, parseFailed ? null : body, raw,
      this.tunnelKey, { rateLimitChance: this.rateLimitChance });

    if (verdict.options) return decoy.sendOptions(res);
    if (!verdict.ok) return decoy.sendError(res, verdict.status, verdict.body);

    // Genuine tunnel request — run the codec and reply in the matching skin.
    try {
      if (verdict.path === '/v1/embeddings') {
        const json = await this.latentServer.handleEmbeddings(body, req.headers);
        const payload = JSON.stringify(json);
        res.writeHead(200, decoy.jsonHeaders({ 'content-length': Buffer.byteLength(payload) }));
        res.end(payload);
      } else {
        const sse = await this.latentServer.handleChat(body);
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          'connection': 'keep-alive',
          'date': new Date().toUTCString(),
          'server': 'cloudflare',
          'x-request-id': 'req_' + crypto.randomBytes(16).toString('hex').slice(0, 24),
          'openai-organization': 'org-' + crypto.randomBytes(12).toString('hex').slice(0, 20),
          'strict-transport-security': 'max-age=31536000; includeSubDomains',
        });
        res.end(sse);
      }
    } catch (e) {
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
