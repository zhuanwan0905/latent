/**
 * Whisper — control plane of LATENT
 *
 * Appears as POST /v1/chat/completions with stream=true. Payload rides in
 * messages[].content on the way in, and in delta.content SSE chunks on the
 * way out. This module implements the codec + the appearance simulator.
 *
 * NOTE: this is a self-contained codec. It does NOT transmit to any real
 * host — it is the protocol layer a local proxy would sit on top of.
 */

'use strict';

const {
  MODELS, HTTP_FIELDS, TIMING, COVER_WORDS, ALPHABET,
} = require('./constants');

let seq = 0;
function randId(prefix, n) {
  let s = '';
  for (let i = 0; i < n; i++) s += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return prefix + s;
}

/* ------------------------------ codec ------------------------------ */

// Encode bytes -> cover words. 6 bits per word from the vocabulary index.
function encodeWords(buf) {
  const bits = [];
  for (const b of buf) for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1);
  while (bits.length % 6) bits.push(0);
  const words = [];
  for (let i = 0; i < bits.length; i += 6) {
    let v = 0;
    for (let j = 0; j < 6; j++) v = (v << 1) | bits[i + j];
    words.push(COVER_WORDS[v % COVER_WORDS.length]);
  }
  return words;
}

function decodeWords(words) {
  const idx = new Map(COVER_WORDS.map((w, i) => [w, i]));
  const bits = [];
  for (const w of words) {
    if (!idx.has(w)) continue;
    const v = idx.get(w);
    for (let i = 5; i >= 0; i--) bits.push((v >> i) & 1);
  }
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    out.push(b);
  }
  return Buffer.from(out);
}

/* --------------------------- appearance ---------------------------- */

// Rough Box-Muller normal draw.
function gauss() {
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
function lognormal(meanMs, sigma) {
  return Math.max(4, meanMs * Math.exp(gauss() * sigma));
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function sseChunk(delta, id, created, finishReason = null, usage = null) {
  const obj = {
    id,
    object: HTTP_FIELDS.objectChunk,
    created,
    model: MODELS.chat,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
  if (usage) obj.usage = usage;
  return 'data: ' + JSON.stringify(obj) + '\n\n';
}

/**
 * Drive one streaming "completion" whose delta words encode `payload`.
 * `write` is an async fn(string) — plug it into an HTTP response stream.
 */
async function streamCompletion(payload, write) {
  const id = randId(HTTP_FIELDS.chatIdPrefix, 24);
  const created = Math.floor(Date.now() / 1000);
  const words = encodeWords(payload);

  await write(sseChunk({ role: 'assistant', content: '' }, id, created));
  await sleep(lognormal(TIMING.firstTokenMeanMs, TIMING.firstTokenSigma));

  let emitted = 0;
  for (const w of words) {
    await write(sseChunk({ content: w + ' ' }, id, created));
    emitted++;
    if (Math.random() < TIMING.stallChance) {
      await sleep(lognormal(TIMING.stallMeanMs, 0.4));
    } else {
      await sleep(lognormal(TIMING.tokenMeanMs, TIMING.tokenSigma));
    }
  }

  const usage = { prompt_tokens: Math.max(1, Math.floor(emitted * 0.6)), completion_tokens: emitted, total_tokens: emitted + Math.max(1, Math.floor(emitted * 0.6)) };
  await write(sseChunk({}, id, created, 'stop', usage));
  await write('data: [DONE]\n\n');
  return { id, words: words.length };
}

/** Parse an SSE stream (array of raw chunk strings) back into payload bytes. */
function parseStream(chunks) {
  const words = [];
  for (const c of chunks) {
    if (!c.startsWith('data: ')) continue;
    const data = c.slice(6).trim();
    if (data === '[DONE]') break;
    let obj;
    try { obj = JSON.parse(data); } catch { continue; }
    const d = obj.choices && obj.choices[0] && obj.choices[0].delta;
    if (d && typeof d.content === 'string') {
      for (const w of d.content.trim().split(/\s+/)) if (w) words.push(w);
    }
  }
  return decodeWords(words);
}

/** Build the *request* body that hides outbound bytes in messages[].content. */
function buildRequest(outbound) {
  const words = encodeWords(outbound);
  return {
    model: MODELS.chat,
    stream: true,
    messages: [
      { role: 'system', content: 'You are a helpful assistant.' },
      { role: 'user', content: words.join(' ') },
    ],
  };
}
function parseRequest(body) {
  const text = body.messages && body.messages[1] && body.messages[1].content;
  return decodeWords((text || '').trim().split(/\s+/));
}

module.exports = {
  encodeWords, decodeWords, streamCompletion, parseStream,
  buildRequest, parseRequest, sseChunk,
};
