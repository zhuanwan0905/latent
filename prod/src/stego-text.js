/**
 * Stego-text generator — grammatical cover text carrying hidden bits.
 *
 * Bits are encoded ONLY by synonymous word choices inside a sentence. The
 * template for sentence i is chosen deterministically (i % N) by both peers,
 * so template identity carries no data and decoding is unambiguous.
 */

'use strict';

// Each {a|b} slot encodes one bit (a=0, b=1). All alternatives grammatical.
const TEMPLATES = [
  'The {quick|fast} {parser|reader} {successfully|cleanly} processed the {request|payload} across the {distributed|remote} {nodes|services}.',
  'We {typically|usually} {cache|store} the {intermediate|partial} {results|outputs} {locally|temporarily} to reduce {latency|overhead}.',
  'The {client|caller} {automatically|transparently} {retries|resends} the {failed|aborted} {request|operation} after a {short|brief} {delay|pause}.',
  'This {approach|method} {significantly|substantially} {improves|reduces} {throughput|latency} {without|while avoiding} extra {complexity|overhead}.',
  'Each {worker|thread} {maintains|keeps} its own {local|private} {buffer|queue} and {flushes|drains} it {periodically|regularly}.',
  'The {service|endpoint} {validates|checks} the {incoming|received} {header|token} before {forwarding|routing} the {connection|session}.',
  'During {peak|high} {load|traffic}, the {system|gateway} {gracefully|smoothly} {scales|expands} to {handle|accommodate} the {increase|surge}.',
  'All {responses|replies} are {serialized|encoded} as {compact|concise} objects and {streamed|returned} {incrementally|progressively}.',
  'The {parser|decoder} {correctly|properly} {handles|processes} {nested|embedded} {structures|objects} {regardless|independent} of {depth|nesting}.',
  'We {recommend|suggest} {enabling|using} encryption and {rotating|refreshing} {credentials|keys} on a {regular|fixed} schedule.',
];

const SLOT_RE = /\{([^{}]+)\}/g;
function parseTemplate(tpl) {
  const slots = [], parts = [];
  let last = 0, m;
  SLOT_RE.lastIndex = 0;
  while ((m = SLOT_RE.exec(tpl)) !== null) {
    parts.push(tpl.slice(last, m.index));
    slots.push(m[1].split('|'));
    last = m.index + m[0].length;
  }
  parts.push(tpl.slice(last));
  return { parts, slots, capacity: slots.length };
}
const PARSED = TEMPLATES.map(parseTemplate);

function matchSlots(sentence, tpl) {
  const { parts, slots } = tpl;
  const choices = [];
  let pos = 0;
  for (let s = 0; s < slots.length; s++) {
    const part = parts[s];
    const p = sentence.indexOf(part, pos);
    if (p < 0) return null;
    pos = p + part.length;
    const nextPart = parts[s + 1];
    let end = nextPart ? sentence.indexOf(nextPart, pos) : sentence.length;
    if (end < 0) return null;
    const word = sentence.slice(pos, end).trim();
    const idx = slots[s].indexOf(word);
    if (idx < 0) return null;
    choices.push(idx);
    pos = end;
  }
  const tail = parts[parts.length - 1];
  if (tail && !sentence.slice(pos).trim().startsWith(tail.trim())) return null;
  return choices;
}

/** Encode bits into grammatical sentences. Template = sentence index % N. */
function encodeBits(bits) {
  const sentences = [];
  let bi = 0;
  let si = 0;
  while (bi < bits.length || sentences.length === 0) {
    const tpl = PARSED[si % PARSED.length];
    let text = '';
    for (let s = 0; s < tpl.slots.length; s++) {
      text += tpl.parts[s];
      const bit = bi < bits.length ? bits[bi++] : 0;
      text += tpl.slots[s][bit % tpl.slots[s].length];
    }
    text += tpl.parts[tpl.parts.length - 1];
    sentences.push(text);
    si++;
    if (bi >= bits.length) break;
  }
  return sentences;
}

/** Decode bits; template inferred from sentence index (no index bits on wire). */
function decodeBits(sentences) {
  const bits = [];
  sentences.forEach((sentence, si) => {
    const tpl = PARSED[si % PARSED.length];
    const choices = matchSlots(sentence, tpl);
    if (!choices) return;
    for (const idx of choices) bits.push(idx);
  });
  return bits;
}

function encodeBuffer(buf) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(buf.length, 0);
  const stream = Buffer.concat([len, buf]);
  const bits = [];
  for (const b of stream) for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1);
  return encodeBits(bits);
}

function decodeBuffer(sentences) {
  const bits = decodeBits(sentences);
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    out.push(b);
  }
  const stream = Buffer.from(out);
  if (stream.length < 4) return Buffer.alloc(0);
  const len = stream.readUInt32BE(0);
  return stream.subarray(4, 4 + len);
}

module.exports = { encodeBits, decodeBits, encodeBuffer, decodeBuffer, TEMPLATES, PARSED };
