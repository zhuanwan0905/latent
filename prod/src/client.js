/**
 * LATENT production gateway — client side.
 *
 * Opens two long-lived disguised connections:
 *   POST /v1/embeddings  (upstream, sentences in input[])
 *   GET  /v1/chat/completions SSE (downstream, sentences in delta.content)
 * and exposes a reliable full-duplex byte stream via write()/read().
 */

'use strict';

const crypto = require('crypto');
const { SessionManager } = require('./session');

class ProdClient {
  constructor(baseUrl, opts = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.secret = opts.secret || 'prod-fixture-secret';
    this.sessionId = opts.sessionId || crypto.randomBytes(8).toString('hex');
    this.session = new SessionManager(this.secret, {
      sessionId: this.sessionId, outDirection: 'up', label: 'client',
    });
    this.headers = {
      'content-type': 'application/json',
      'authorization': 'Bearer sk-PROJECTKEY',
      'x-session-id': this.sessionId,
      'user-agent': 'OpenAI/JS 4.68.0',
    };
    if (opts.targetHost) {
      // Dial target is carried in a plausible tracking-style header; the
      // server reads it on session creation and connects to the real target.
      this.headers['x-forwarded-for'] = `${opts.targetHost}:${opts.targetPort}`;
    }
    this.running = false;
  }

  async start() {
    this.running = true;
    this._upLoop();
    this._downLoop();
  }

  /** Upstream POST loop: drain frames to /v1/embeddings. */
  async _upLoop() {
    while (this.running) {
      const sentences = this.session.drain('up');
      const body = { model: 'text-embedding-3-large', input: sentences.length ? sentences : ['The request completed without changes.'] };
      try {
        await fetch(this.baseUrl + '/v1/embeddings', {
          method: 'POST', headers: this.headers, body: JSON.stringify(body),
        });
      } catch { /* transient — RLP will retransmit */ }
      await new Promise((r) => setTimeout(r, 120));
    }
  }

  /** Downstream SSE loop: parse delta.content sentences into the session. */
  async _downLoop() {
    while (this.running) {
      try {
        const res = await fetch(this.baseUrl + '/v1/chat/completions', {
          method: 'GET', headers: { ...this.headers, accept: 'text/event-stream' },
        });
        if (!res.ok || !res.body) { await new Promise((r) => setTimeout(r, 500)); continue; }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let marker;
          while ((marker = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, marker);
            buf = buf.slice(marker + 2);
            if (!chunk.startsWith('data: ')) continue;
            const data = chunk.slice(6).trim();
            if (data === '[DONE]') continue;
            try {
              const obj = JSON.parse(data);
              const delta = obj.choices?.[0]?.delta;
              if (delta && typeof delta.content === 'string') {
                this.session.feed([delta.content.trim()], 'down');
              }
            } catch { /* ignore */ }
          }
        }
      } catch { /* reconnect */ }
      if (this.running) await new Promise((r) => setTimeout(r, 300));
    }
  }

  write(data) { this.session.write(data, 'up'); }
  read() { return this.session.read(); }
  close() { this.running = false; this.session.close(); }
}

module.exports = { ProdClient };
