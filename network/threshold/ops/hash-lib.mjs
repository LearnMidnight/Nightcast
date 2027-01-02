// The hash network's (hash-net.compact) shared parts: operator keys, the table of who holds which
// subkey, each operator's parts, and the values they fix. Used by the scripts (hash-ops.mjs,
// hash-deploy.mjs) and by the in-memory check of these very functions (hash-lib.check.mjs). It
// needs only the compiled contract and its runtime (not common.mjs, so not a wallet's libraries),
// so that check runs wherever the contract has been compiled.
import './hash-env.mjs';
import { createHash, webcrypto } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { encodeContractAddress } from '@midnight-ntwrk/compact-runtime';
import { partFrom, partSeedFor } from './hash-witnesses.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = process.env.NIGHTCAST_TNET_BUILD;
if (!existsSync(join(BUILD, 'contract', 'index.js'))) throw new Error(`no compiled contract in ${BUILD}: run network/threshold/check/run-hash-net.sh first`);
/** The compiled contract: the same module common.mjs loads as its T. */
export const T = await import(pathToFileURL(join(BUILD, 'contract', 'index.js')).href);
export const hex = (b) => Buffer.from(b).toString('hex');
export const fromHex = (h) => Uint8Array.from(Buffer.from(String(h).replace(/^0x/, ''), 'hex'));
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const writeSecret = (file, body) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(body, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
};

export const F = T.pureCircuits;
export const ZERO = new Uint8Array(32);
const random32 = () => webcrypto.getRandomValues(new Uint8Array(32));

// ------------------------------------------------------------------ files
export const recordFile = (network) => process.env.NIGHTCAST_TNET_RECORD ?? join(ROOT, 'deployments', `hash-net-${network}.json`);
export const readRecord = (network) => {
  const f = recordFile(network);
  if (!existsSync(f)) throw new Error(`no deployment record at ${f}: deploy first (network/threshold/ops/hash-deploy.mjs deploy)`);
  return readJson(f);
};
export const operatorIdOf = (secret) => F.operatorIdOf(secret);
/** Make an operator key file (mode 600; never overwrites): its key and the seed of its parts. Returns its public id. */
export const newOperatorFile = (file, name) => {
  const secret = random32();
  const id = operatorIdOf(secret);
  writeSecret(file, { role: 'hash-operator', name, secret: hex(secret), seed: hex(random32()), public: hex(id) });
  return id;
};
export const operatorFrom = (file) => {
  const k = readJson(file);
  if (k.role !== 'hash-operator') throw new Error(`${file} is not a hash network operator key`);
  const secret = fromHex(k.secret);
  if (hex(operatorIdOf(secret)) !== k.public) throw new Error(`${file}: its key doesn't give the id written in it`);
  return { name: k.name, secret, seed: fromHex(k.seed), id: fromHex(k.public) };
};
/** The operator keys kept in a folder (house.secret, op-<n>.secret), by id in hex. */
export const keysIn = (dir) => {
  const keys = new Map();
  for (const f of readdirSync(dir)) {
    if (!/^(house|op-\d+)\.secret$/.test(f)) continue;
    const k = operatorFrom(join(dir, f));
    keys.set(hex(k.id), { ...k, name: f.replace(/\.secret$/, '') });
  }
  return keys;
};

// ------------------------------------------------------------------ the chain's tables
/** The contract's address as its circuits take it. */
export const selfOf = (address) => ({ bytes: encodeContractAddress(address) });
export const committeeOf = (l, e) => l.committees.lookup(e);
export const seatId = (l, e, j) => l.members.lookup(F.seatKey(e, BigInt(j)));
/** A committee's seats in order: [{ seat, id }]. */
export const seatsOf = (l, e) => Array.from({ length: Number(committeeOf(l, e).n) }, (_, k) => ({ seat: k + 1, id: seatId(l, e, k + 1) }));
/** The seat an operator has in epoch e's committee (0: none). */
export const seatOf = (l, e, id) => seatsOf(l, e).find((x) => hex(x.id) === hex(id))?.seat ?? 0;
/** Whether a seat takes part: it dealt and no complaint against it is open (final once the setup is settled). */
export const takesPart = (l, e, j) => j > 0 && l.dealt.member(F.seatKey(e, BigInt(j))) && l.openComplaints.lookup(F.seatKey(e, BigInt(j))).read() === 0n;
/** The seats that hold subkey s in a committee of n (three places; 0: nobody). */
export const holdersOf = (l, n, s) => [...l.holders.lookup(F.tableKey(BigInt(n), BigInt(s)))].map(Number);
/** The subkeys seat j holds in a committee of n, each once. */
export const heldBy = (l, n, j) => [...new Set([...l.held.lookup(F.tableKey(BigInt(n), BigInt(j)))].map(Number))].sort((a, b) => a - b);

// ------------------------------------------------------------------ parts, subkeys and values
/** An operator key's part of subkey s in epoch e of the contract at `address`. */
export const partOf = (key, address, e, s) => partFrom(partSeedFor(key.seed, selfOf(address).bytes), e, s);
/**
 * Subkey s's parts as they count, in holder order: zeros for no holder and for a seat left out.
 * `partOfSeat(seat, s)` gives a seat's part (from its key, or as it was sent); a part shown on
 * chain after a complaint is taken from there.
 */
export const partsFor = (l, e, s, partOfSeat) => holdersOf(l, committeeOf(l, e).n, s).map((h) => {
  if (!takesPart(l, e, h)) return ZERO;
  const shown = F.partKey(e, BigInt(s), BigInt(h));
  return l.revealed.member(shown) ? l.revealed.lookup(shown) : partOfSeat(h, s);
});
export const subkeyFor = (l, address, e, s, partOfSeat) => F.subkeyOf(selfOf(address), e, BigInt(s), partsFor(l, e, s, partOfSeat));
/** The private state's `known` for some of an epoch's subkeys (hash-witnesses.mjs). */
export const knownFor = (l, address, e, subkeys, partOfSeat) => Object.fromEntries(subkeys.map((s) => {
  const parts = partsFor(l, e, s, partOfSeat);
  return [`${e}/${s}`, { parts: parts.map(hex), subkey: hex(F.subkeyOf(selfOf(address), e, BigInt(s), parts)) }];
}));
/** The value request `id` has from epoch e's committee, worked out from every subkey: only someone holding them all can. */
export const expectedValue = (l, address, e, id, partOfSeat) => {
  const c = committeeOf(l, e);
  if (c.n === 1n) return F.outputOf(subkeyFor(l, address, e, 0, partOfSeat), id);
  return F.valueOf(id, Array.from({ length: 10 }, (_, s) => (s < Number(c.m) ? F.outputOf(subkeyFor(l, address, e, s, partOfSeat), id) : ZERO)));
};
/** An operator's private state for a call. */
export const stateOf = (key, address, known = {}) => ({ operatorSecret: hex(key.secret), partSeed: hex(partSeedFor(key.seed, selfOf(address).bytes)), known });
/** A name for a private state, different whenever the state is: a handle is kept by name, with the state it was made with. */
export const handleId = (name, state) => `hnet-${name}-${createHash('sha256').update(JSON.stringify(state)).digest('hex').slice(0, 16)}`;
/** A stand-in for the hash of an operator's ML-KEM key (the operator software will register the real one). */
export const testBox = (id) => Uint8Array.from(createHash('sha256').update('nightcast-hash-net:test-box:v1').update(id).digest());
