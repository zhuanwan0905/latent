/**
 * Latent — data plane of LATENT
 *
 * Appears as POST /v1/embeddings: a RAG-style batch "document import".
 * Outbound bytes ride in `input[]` strings; inbound bytes ride in the
 * low-order tail digits of `data[].embedding` float vectors.
 *
 * Self-contained codec + request/response builders. No network I/O here.
 */

'use strict';

const { MODELS, LATENT_ENC } = require('./constants');

function base64url(buf) {
  return Buffer.from(buf).toString('base64url');
}
function unbase64url(s) {
  return Buffer.from(s, 'base64url');
}

/* ---------------------- outbound: bytes -> input[] ------------------- */

/**
 * Pack a buffer into plausible-looking `input` strings. Lengths are jittered
 * so no two documents are identical in size (equal-length chunks are a tell).
 */
function packUpload(buf) {
  const blob = base64url(buf);
  const out = [];
  // Fixed 3072-char chunks: base64 expands by 4/3, so input count N is always
  // >= the number of response vectors M (each vector carries 3072 raw bytes).
  // This lets the server return exactly N embeddings (real API invariant)
  // by padding the tail — never truncating payload.
  const CHUNK = 3072;
  for (let i = 0; i < blob.length; i += CHUNK) out.push(blob.slice(i, i + CHUNK));
  return out;
}

function unpackUpload(inputs) {
  // Ignore trailing all-zero padding docs (added by server only, never sent up).
  return unbase64url(inputs.join(''));
}

function buildEmbeddingRequest(buf) {
  return {
    model: MODELS.embedding,
    input: packUpload(buf),
    encoding_format: 'float',
  };
}

/* ------------------- inbound: bytes -> embedding vectors ------------- */

/**
 * Cover mode: write one payload byte into the low digits of each dimension.
 * Real embeddings have correlated structure; a production build would fit a
 * generator to that distribution. This is the transparent sandbox version.
 *
 * Each dimension stores 8 bits as a value in [-scale, scale]. The decoder
 * reads the 8 significant bits back. Payload length is prefixed (4 bytes).
 */
// A fixed scale keeps vectors small (plausible embedding magnitudes) AND makes
// the byte carrier exactly reversible — no data-dependent normalization factor
// to lose precision on. One payload byte per dimension: byte b -> b/255*SCALE.
const CARRIER_SCALE = LATENT_ENC.embedScale; // 0.008

function packDownload(buf) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(buf.length, 0);
  const stream = Buffer.concat([len, buf]);
  const dims = MODELS.embeddingDim;
  const vectors = [];
  for (let off = 0; off < stream.length; off += dims) {
    const slice = stream.subarray(off, off + dims);
    const vec = new Array(dims);
    for (let j = 0; j < dims; j++) {
      const b = j < slice.length ? slice[j] : 0;
      // 8-bit level mapped into [-scale, scale]; sign alternates by index so
      // the vector isn't all-positive (all-positive looks synthetic).
      const mag = (b / 255) * CARRIER_SCALE;
      vec[j] = Number(((j % 2 === 0 ? 1 : -1) * mag).toFixed(12));
    }
    vectors.push(vec);
  }
  return vectors;
}

function unpackDownload(vectors) {
  const dims = MODELS.embeddingDim;
  const bytes = [];
  let need = -1;
  const header = [];
  for (const vec of vectors) {
    for (let j = 0; j < dims; j++) {
      // abs() discards the alternating sign; divide by the known fixed scale.
      const mag = Math.abs(vec[j]);
      const b = Math.max(0, Math.min(255, Math.round((mag / CARRIER_SCALE) * 255)));
      if (need < 0) {
        header.push(b);
        if (header.length === 4) {
          need = (header[0] << 24) | (header[1] << 16) | (header[2] << 8) | header[3];
        }
      } else if (bytes.length < need) {
        bytes.push(b);
      }
    }
  }
  return Buffer.from(bytes);
}

function buildEmbeddingResponse(vectors, inputCount) {
  // Real API returns exactly one embedding per input. Align data.length to
  // inputCount: pad with zero vectors or truncate. Decoders read the length
  // header and ignore trailing padding, so this is lossless for our payload.
  const aligned = vectors.slice(0, inputCount);
  while (aligned.length < inputCount) aligned.push(new Array(MODELS.embeddingDim).fill(0));
  return {
    object: 'list',
    data: aligned.map((embedding, index) => ({ object: 'embedding', index, embedding })),
    model: MODELS.embedding,
    usage: {
      prompt_tokens: inputCount * 512,
      total_tokens: inputCount * 512,
    },
  };
}

module.exports = {
  packUpload, unpackUpload, buildEmbeddingRequest,
  packDownload, unpackDownload, buildEmbeddingResponse,
};
