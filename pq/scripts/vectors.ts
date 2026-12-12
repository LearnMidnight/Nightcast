// Prints the fixed test vectors in pq/test-vectors.json from the reference
// construction (pq/src/vrf.ts). Run: node pq/scripts/vectors.ts > pq/test-vectors.json
import { createHash } from 'node:crypto';
import { evaluate, publicKey, toHex } from '../src/vrf.ts';

const bytes = (label: string): Uint8Array => Uint8Array.from(createHash('sha256').update(label).digest());
const cases = [
  { sk: new Uint8Array(32), alpha: new Uint8Array(32) },
  { sk: new Uint8Array(32).fill(0xff), alpha: new Uint8Array(32).fill(0xff) },
  { sk: bytes('nightcast-pq vector sk 1'), alpha: bytes('nightcast-pq vector alpha 1') },
  { sk: bytes('nightcast-pq vector sk 1'), alpha: bytes('nightcast-pq vector alpha 2') },
  { sk: bytes('nightcast-pq vector sk 2'), alpha: bytes('nightcast-pq vector alpha 1') },
];
const out = {
  construction: 'key = SHA-256(pad16("ncpq:key:v0") || sk); output = SHA-256(pad16("ncpq:out:v0") || sk || alpha)',
  vectors: cases.map(({ sk, alpha }) => ({
    sk: toHex(sk),
    alpha: toHex(alpha),
    key: toHex(publicKey(sk)),
    output: toHex(evaluate(sk, alpha)),
  })),
};
console.log(JSON.stringify(out, null, 2));
