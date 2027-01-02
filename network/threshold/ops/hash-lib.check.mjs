// The scripts' own functions (hash-lib.mjs, hash-witnesses.mjs) against the compiled contract, in
// memory: the house alone, then 2 of 3, 3 of 4 and 3 of 5 with a seat left out, each with the very
// private states hash-ops.mjs builds. Every value must be the one worked out from the subkeys.
//   node network/threshold/ops/hash-lib.check.mjs      (after check/run-hash-net.sh has compiled the contract)
import './hash-env.mjs';
import * as rt from '@midnight-ntwrk/compact-runtime';
import { F, T, hex, expectedValue, heldBy, knownFor, operatorIdOf, partOf, seatOf, seatsOf, stateOf, takesPart, testBox } from './hash-lib.mjs';
import { hashWitnesses } from './hash-witnesses.mjs';
import { webcrypto } from 'node:crypto';

const COIN = '0'.repeat(64), NATIVE = '0'.repeat(64);
const bytes = () => webcrypto.getRandomValues(new Uint8Array(32));
let checks = 0, now = 1_800_000_000;
const ok = (c, what) => { if (!c) throw new Error(`FAILED: ${what}`); checks++; console.log(`ok  ${what}`); };
const newKey = (name) => { const secret = bytes(); return { name, secret, seed: bytes(), id: operatorIdOf(secret) }; };
const house = newKey('house');
const keys = new Map([[hex(house.id), house]]);

const contract = new T.Contract(hashWitnesses);
const address = rt.sampleContractAddress();
const EPOCH = 7200n, DEAL = 600n, STEP = 600n, ANSWER = 600n;
let state = (await contract.initialState(rt.createConstructorContext({}, COIN), house.id, 60n, EPOCH, DEAL, STEP, ANSWER, 1_000_000n, 500_000n, 10n, 2n, 1n, 3n, 4n)).currentContractState;
let balance = 0n;
const L = () => T.ledger(state.data);
const total = (m) => { let t = 0n; for (const [k, v] of m ?? []) if (k.tag === 'unshielded' && k.raw === NATIVE) t += BigInt(v); return t; };
const call = async (circuit, args, privateState = {}) => {
  state.balance = new Map([[{ tag: 'unshielded', raw: NATIVE }, balance]]);
  const ctx = rt.createCircuitContext({ circuitId: circuit, contractAddress: address, coinPublicKeyOrZswapState: COIN, contractState: state, privateState, time: now });
  const out = await contract.impureCircuits[circuit](ctx, ...args);
  const fx = out.context.callProofDataTrace[0].finalQueryContext.effects;
  balance += total(fx.unshieldedInputs) - total(fx.unshieldedOutputs);
  state.data = out.context.queryContexts[address].state;
  return out.result;
};
const at = () => BigInt(now);
const keyOfSeat = (e, j) => keys.get(hex(seatsOf(L(), e)[j - 1].id));
/** A seat's part, as hash-ops.mjs finds it: from the key of the operator in that seat. */
const parts = (e) => (h, s) => partOf(keyOfSeat(e, h), address, e, s);
const register = (k) => call('register', [{ bytes: new Uint8Array(32).fill(1) }, testBox(k.id), 12n], stateOf(k, address));
const join = async (name) => { const k = newKey(name); keys.set(hex(k.id), k); await register(k); return k; };
/** Open an epoch and take it to serving; the seats in `silent` don't deal. */
const setUp = async (silent = []) => {
  const e = await call('openEpoch', [at()]);
  const c = L().committees.lookup(e);
  for (const { seat, id } of seatsOf(L(), e)) if (!silent.includes(seat)) await call('deal', [e, BigInt(seat)], stateOf(keys.get(hex(id)), address));
  if (c.n > 1n) now = Number(c.settleUntil);
  for (let s = 0; s < Number(c.m); s++) await call('seal', [e, BigInt(s)], { known: knownFor(L(), address, e, [s], parts(e)) });
  await call('begin', [e, at()]);
  return e;
};
const ask = () => call('request', [bytes(), at(), { bytes: new Uint8Array(32).fill(2) }], { requesterSecret: hex(bytes()) });

try {
  await register(house);
  const e1 = await setUp();
  ok(L().committees.lookup(e1).n === 1n && L().current === e1, 'the house deals, seals and begins alone');
  const r1 = await ask();
  const v1 = await call('answerAlone', [r1], stateOf(house, address, knownFor(L(), address, e1, [0], parts(e1))));
  ok(hex(v1) === hex(expectedValue(L(), address, e1, r1, parts(e1))), "the house's value is the one worked out from its subkey");
  ok(hex(partOf(house, address, e1, 0)) === hex(partOf(house, address, e1, 0)) && hex(partOf(house, address, e1, 0)) !== hex(partOf(house, address, e1 + 1n, 0)), 'a part is the same each time it is asked for, and differs by epoch');

  for (const [name, n, t, silent] of [['a', 1n, 1n, []], ['b', 3n, 2n, []], ['c', 4n, 3n, []], ['d', 5n, 3n, [2]]]) {
    await join(name);
    now += Number(EPOCH);
    const e = await setUp(silent);
    const c = L().committees.lookup(e);
    ok(c.n === n && c.t === t, `with ${name}: ${t} of ${n}${silent.length ? `, seat ${silent} silent in the setup` : ''}`);
    if (n === 1n) continue;
    ok(silent.every((j) => !takesPart(L(), e, j)) && seatOf(L(), e, house.id) === Number(n), 'the silent seat takes no part, and the house has the last seat');
    const id = await ask();
    const want = hex(expectedValue(L(), address, e, id, parts(e)));
    const answering = seatsOf(L(), e).map((x) => x.seat).filter((j) => takesPart(L(), e, j)).slice(-Number(t));
    for (const j of answering) await call('answer', [id, BigInt(j)], stateOf(keyOfSeat(e, j), address, knownFor(L(), address, e, heldBy(L(), c.n, j), parts(e))));
    ok(hex(await call('finalise', [id])) === want, `seats ${answering.join(', ')} give the value worked out from all ${c.m} subkeys`);
    now += Number(ANSWER);
    await call('settle', [id]);
    ok(L().requests.lookup(id).settled && !L().requests.lookup(id).voided, 'and it settles as paid');
  }
  console.log(`${checks} checks passed`);
} catch (e) { console.error(`after ${checks} checks: ${e?.stack ?? e}`); process.exit(1); }
