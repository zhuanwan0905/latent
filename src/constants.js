/**
 * LATENT — Protocol constants & configuration
 *
 * LATENT = LLM-API Tunnel for Exfiltration & Negotiation
 *   ├─ Whisper : control plane  (/v1/chat/completions, streaming)
 *   └─ Latent  : data plane     (/v1/embeddings, bulk)
 *
 * All values are synthetic fixtures for a local sandbox. Endpoints, model
 * names and IDs below mimic a public LLM API's *appearance* only.
 */

'use strict';

const MODELS = {
  chat: 'gpt-4o-2024-08-06',
  embedding: 'text-embedding-3-large',
  embeddingDim: 3072,
};

// Appearance-shaping fields. The exact strings are what a reviewer's DPI
// expects to see in a legitimate response.
const HTTP_FIELDS = {
  contentType: 'text/event-stream',
  cacheControl: 'no-cache',
  connection: 'keep-alive',
  requestIdPrefix: 'req_',
  orgPrefix: 'org-',
  chatIdPrefix: 'chatcmpl-',
  fingerprint: 'fp_9d79eb63c4',
  objectChunk: 'chat.completion.chunk',
};

// Whisper timing model (milliseconds). Lognormal-ish: multiply draws from a
// distribution rather than uniform sleeps — uniform intervals are a tell.
const TIMING = {
  firstTokenMeanMs: 420,   // "thinking" pause before first token
  firstTokenSigma: 0.55,
  tokenMeanMs: 28,         // ~35 tok/s steady state
  tokenSigma: 0.62,
  stallChance: 0.03,       // occasional 100ms+ hesitation
  stallMeanMs: 130,
};

// Whisper's cover vocabulary. Word *order* carries 6 bits of payload.
// Chosen to look like generic technical prose, not random word salad.
const COVER_WORDS = Object.freeze([
  'the','and','that','with','this','from','data','model','token','stream',
  'system','user','response','context','output','input','value','result',
  'service','network','request','client','server','header','field','format',
  'structure','content','message','channel','signal','packet','buffer',
  'memory','process','thread','socket','binary','sample','vector','matrix',
  'index','target','source','route','node','proxy','cache','layer','frame',
  'quick','brown','fox','jumps','lazy','dog','light','shadow','silver','river',
  'quiet','open','closed','round','smooth','clear','dense','sparse','stable',
  'active','passive','remote','local','shared','private','scalar','glyph',
  'linear','angular','digital','analog','native','virtual','logical','physical',
]);

// Latent (data plane) encoding knobs.
const LATENT_ENC = {
  chunkMin: 8192,        // input string min length (bytes of b64)
  chunkMax: 24576,       // input string max length
  embedScale: 0.008,     // tail-digit carrier lives below this magnitude
  bitsPerDim: 8,         // one payload byte per embedding dimension (cover mode)
};

const ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

module.exports = {
  MODELS, HTTP_FIELDS, TIMING, COVER_WORDS, LATENT_ENC, ALPHABET,
};
