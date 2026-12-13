/**
 * LATENT production gateway — server side.
 *
 * Two disguised HTTP endpoints form one full-duplex reliable session:
 *   POST /v1/embeddings       client -> server frames (request body input[])
 *   GET  /v1/chat/completions server -> client frames (SSE delta.content)
 *
 * The underlying TCP application (e.g. a SOCKS5 target) is represented by
 * `onData` (received client bytes -> forward to TCP) and `writeToClient`
 * (TCP bytes -> queue to SSE). Use attachTcp() to bind a real socket.
 */

'use strict';

const http = require('http');
const crypto = require('crypto');
const { SessionManager } = require('./session');

class ProdServer {
  constructor(opts = {}) {
    this.secret = opts.secret || 'prod-fixture-secret';
    this.sessions = new Map();
    this.onSession = opts.onSession || (() => {}); // (session, sid) => setup TCP
    this.http = http.createServer((req, res) => this.route(req, res));
  }

  getSession(sid, headers = {}) {
    if (!this.sessions.has(sid)) {
      const s = new SessionManager(this.secret, {
        sessionId: sid, outDirection: 'down', label: 'server',
      });
      this.sessions.set(sid, s);
      this.onSession(s, sid, headers);
    }
    return this.sessions.get(sid);
  }

  async readBody(req) {
    return new Promise((resolve, reject) => {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 64 * 1024 * 1024) reject(new Error('too large')); });
      req.on('end', () => resolve(raw));
      req.on('error', reject);
    });
  }

  async route(req, res) {
    const url = (req.url || '').split('?')[0];
    const sid = (req.headers['x-session-id'] || '').slice(0, 32);

    if (url === '/v1/embeddings' && req.method === 'POST') {
      try {
        const body = JSON.parse(await this.readBody(req) || '{}');
        const session = this.getSession(sid, req.headers);
        session.feed(body.input || [], 'up');
        // Reply with a plausible embeddings response; data[] count = input count.
        const data = (body.input || []).map((_, i) => ({ object: 'embedding', index: i, embedding: new Array(16).fill(0.001) }));
        res.writeHead(200, { 'content-type': 'application/json', 'x-request-id': 'req_' + crypto.randomBytes(12).toString('hex') });
        res.end(JSON.stringify({ object: 'list', data, model: 'text-embedding-3-large', usage: { prompt_tokens: data.length * 512, total_tokens: data.length * 512 } }));
      } catch { res.writeHead(400); res.end('{}'); }
      return;
    }

    if (url === '/v1/chat/completions' && req.method === 'GET') {
      const session = this.getSession(sid, req.headers);
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        'connection': 'keep-alive',
        'x-request-id': 'req_' + crypto.randomBytes(12).toString('hex'),
      });
      res.flushHeaders?.();
      const id = 'chatcmpl-' + crypto.randomBytes(12).toString('hex');
      const sendFrame = (sentence, idx) => {
        if (res.writableEnded) return;
        res.write('data: ' + JSON.stringify({
          id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000),
          model: 'gpt-4o-2024-08-06',
          choices: [{ index: 0, delta: { role: 'assistant', content: sentence + ' ' }, finish_reason: null }],
        }) + '\n\n');
      };
      // Drain pending frames + periodic poll; true streaming via interval.
      let idx = 0;
      const pump = () => {
        const frames = session.drain('down');
        for (const s of frames) sendFrame(s, idx++);
      };
      pump();
      const interval = setInterval(pump, 120);
      req.on('close', () => { clearInterval(interval); });
      // Send a keep-alive comment every 15s like real SSE.
      const ka = setInterval(() => { if (!res.writableEnded) res.write(': keepalive\n\n'); }, 15000);
      req.on('close', () => clearInterval(ka));
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Invalid URL', type: 'invalid_request_error', code: null, param: null } }));
  }

  listen(port = 0, host = '127.0.0.1') {
    return new Promise((resolve) => this.http.listen(port, host, () => resolve(this.http.address().port)));
  }
  close() {
    for (const s of this.sessions.values()) s.close();
    this.http.closeAllConnections?.();
    return new Promise((r) => this.http.close(r));
  }
}

module.exports = { ProdServer };
