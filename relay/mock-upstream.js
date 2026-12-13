/**
 * Local mock LLM API. Listens on a port, accepts the disguised endpoints,
 * and echoes the extracted outbound bytes back as inbound bytes through the
 * LATENT gateway. This lets the whole chain be tested without a real host.
 */
'use strict';

const http = require('http');
const { LatentServer } = require('./gateway');

class MockUpstream {
  constructor(handler) {
    this.server = new LatentServer(handler);
    this.http = http.createServer((req, res) => this.route(req, res));
  }

  async route(req, res) {
    let raw = '';
    for await (const c of req) raw += c;
    let body;
    try { body = JSON.parse(raw || '{}'); } catch { body = {}; }

    try {
      if (req.url === '/v1/embeddings') {
        const json = await this.server.handleEmbeddings(body, req.headers);
        const payload = JSON.stringify(json);
        res.writeHead(200, {
          'content-type': 'application/json',
          'x-request-id': 'req_' + Math.random().toString(36).slice(2),
        });
        res.end(payload);
      } else if (req.url === '/v1/chat/completions') {
        const sse = await this.server.handleChat(body);
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          'connection': 'keep-alive',
          'x-request-id': 'req_' + Math.random().toString(36).slice(2),
        });
        res.end(sse);
      } else {
        res.writeHead(404); res.end('{}');
      }
    } catch (e) {
      res.writeHead(500); res.end(JSON.stringify({ error: String(e) }));
    }
  }

  listen(port = 0) {
    return new Promise((resolve) => {
      this.http.listen(port, '127.0.0.1', () => resolve(this.http.address().port));
    });
  }
  close() { return new Promise((r) => this.http.close(r)); }
}

module.exports = { MockUpstream };
