/**
 * Nightcast PQ, the construction in plain TypeScript (node:crypto only).
 *
 * This file is the specification the circuits must match, under today's
 * proof system and under any later one (Nightstream). The tests check the
 * compiled contract's pure circuits against it and against the fixed vectors
 * in test-vectors.json, so a port to another proof system has a target that
 * doesn't depend on Compact.
 *
 *   key    = SHA-256(pad16("ncpq:key:v0") || sk)
 *   output = SHA-256(pad16("ncpq:out:v0") || sk || alpha)
 */
import { createHash, webcrypto } from 'node:crypto';

const pad16 = (label: string): Buffer => {
  const b = Buffer.alloc(16);
  const n = b.write(label, 'utf8');
  if (n !== Buffer.byteLength(label)) throw new Error(`domain label too long: ${label}`);
  return b;
};

export const KEY_DOMAIN = pad16('ncpq:key:v0');
export const OUTPUT_DOMAIN = pad16('ncpq:out:v0');

const sha256 = (...parts: Uint8Array[]): Uint8Array =>
  Uint8Array.from(createHash('sha256').update(Buffer.concat(parts)).digest());

const check32 = (b: Uint8Array, what: string): void => {
  if (!(b instanceof Uint8Array) || b.length !== 32) throw new TypeError(`${what} must be 32 bytes`);
};

/** A fresh oracle secret: 32 uniformly random bytes. */
export const generateSecret = (): Uint8Array => webcrypto.getRandomValues(new Uint8Array(32));

/** The oracle's public key: a SHA-256 commitment to its secret (48 bytes in, one SHA-256 block). */
export const publicKey = (sk: Uint8Array): Uint8Array => {
  check32(sk, 'secret');
  return sha256(KEY_DOMAIN, sk);
};

/** The VRF output for a request id (80 bytes in, two SHA-256 blocks). */
export const evaluate = (sk: Uint8Array, alpha: Uint8Array): Uint8Array => {
  check32(sk, 'secret');
  check32(alpha, 'request id');
  return sha256(OUTPUT_DOMAIN, sk, alpha);
};

export const toHex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
export const fromHex = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h.replace(/^0x/i, ''), 'hex'));
