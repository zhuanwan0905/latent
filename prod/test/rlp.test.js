'use strict';
const crypto = require('crypto');
const { RLPSession, encrypt, decrypt, MTU } = require('../src/rlp');

let fail = 0;
const ck = (n, c) => { console.log((c ? '  ok   - ' : '  FAIL - ') + n); if (!c) fail++; };

const secret = 'productization-fixture-secret';
const sharedSid = 'a1b2c3d4e5f60718';
const a = new RLPSession(secret, { sessionId: sharedSid });
const b = new RLPSession(secret, { sessionId: sharedSid });

console.log('RLP session tests\n');

// 1. AES-GCM round-trip
const pt = Buffer.from('authenticated encryption test');
const ct = encrypt(a.key, pt, 'ctx:1');
ck('AES-GCM round-trip', decrypt(a.key, ct, 'ctx:1').equals(pt));
let tampered = false;
try { const raw = Buffer.from(ct, 'base64'); raw[raw.length - 1] ^= 1; decrypt(a.key, raw.toString('base64'), 'ctx:1'); } catch { tampered = true; }
ck('AES-GCM rejects tampering', tampered);

// 2. data frame A->B, ordered
const msg = crypto.randomBytes(MTU * 3 + 100);
const frames = a.send(msg);
ck('data split into MTU frames', frames.length === 4, `(${frames.length} frames)`);
// deliver out of order: 2,0,3,1
const reordered = [frames[2], frames[0], frames[3], frames[1]];
const got = b.receive(reordered);
ck('out-of-order reassembly', got.equals(msg));

// 3. ACK clears unacked
const ack = b.rx.buildAck();
a.receive([ack]);
ck('ACK clears sender unacked', a.tx.unacked.size === 0);

// 4. retransmit only unacked
const f2 = a.send(Buffer.from('needs ack'));
ck('frames queued as unacked', a.tx.unacked.size === 1);
const f2seq = f2[0].s;
a.receive([{ t: 'a', s: f2seq + 1, n: 0 }]); // ack up to f2seq inclusive
ck('cumulative ACK clears unacked', a.tx.unacked.size === 0);

// 5. bidirectional independence
const bToA = b.send(Buffer.from('reverse direction'));
const atB = a.receive(bToA);
ck('bidirectional B->A', atB.equals(Buffer.from('reverse direction')));

// 6. encrypted on wire (no plaintext leak)
const wireFrame = frames[0];
ck('wire frame carries ciphertext not plaintext', !JSON.stringify(wireFrame).includes(msg.toString('base64').slice(0, 20)));

console.log('\n' + (fail ? `${fail} FAILED` : 'ALL PASSED'));
process.exit(fail ? 1 : 0);
