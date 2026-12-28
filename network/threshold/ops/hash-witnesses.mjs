// What the hash network's circuits ask their caller for (hash-net.compact's witnesses), from a
// private state of plain text, so it survives being stored and read back:
//   operatorSecret   an operator's key, 32 bytes in hex
//   partSeed         32 bytes in hex: the operator's parts of every subkey are derived from it
//   known            { '<epoch>/<subkey>': { parts: [hex, hex, hex], subkey: hex } }: for a subkey this
//                    operator holds, its holders' parts as they count (zeros for none and for a seat
//                    left out) and the subkey they make
//   requesterSecret  32 bytes in hex
// This file reads nothing else, so the in-memory check and the scripts use the very same functions.
import { createHash } from 'node:crypto';

const fromHex = (h) => Uint8Array.from(Buffer.from(String(h), 'hex'));
const need = (v, what) => { if (v === undefined || v === null) throw new Error(`no ${what} in private state`); return v; };
const bytes32 = (v, what) => {
  const b = fromHex(need(v, what));
  if (b.length !== 32) throw new Error(`${what} isn't 32 bytes`);
  return b;
};
const sha = (...parts) => {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return Uint8Array.from(h.digest());
};
const be64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };

/** The seed an operator's parts come from in one deployment: its own seed, bound to the contract's address (32 bytes). */
export const partSeedFor = (seed, addressBytes) => sha('nightcast-hash-net:part-seed:v1', seed, addressBytes);
/** An operator's part of subkey s in epoch e. The same every time it is asked for, so a call that is tried again commits to the same part. */
export const partFrom = (partSeed, e, s) => sha('nightcast-hash-net:part:v1', partSeed, be64(e), Uint8Array.of(Number(s)));

const knownOf = (privateState, e, s) => need(privateState.known?.[`${e}/${s}`], `subkey ${s} of epoch ${e}`);

export const hashWitnesses = {
  operatorSecret: ({ privateState }) => [privateState, bytes32(privateState.operatorSecret, 'operator secret')],
  contribution: ({ privateState }, e, s) => [privateState, partFrom(bytes32(privateState.partSeed, 'part seed'), e, s)],
  partsOf: ({ privateState }, e, s) => [privateState, knownOf(privateState, e, s).parts.map((p) => bytes32(p, 'part'))],
  subkey: ({ privateState }, e, s) => [privateState, bytes32(knownOf(privateState, e, s).subkey, 'subkey')],
  requesterSecret: ({ privateState }) => [privateState, bytes32(privateState.requesterSecret, 'requester secret')],
  quotient: ({ privateState }, total, k) => [privateState, total / k],
};
