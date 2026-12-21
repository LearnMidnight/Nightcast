// Nightcast PQ (src/nightcast-pq.compact) in memory, with compact-runtime 0.21 (Compact 0.36.1):
// the construction against pq/src/vrf.ts's definition and pq/test-vectors.json; the key accepted
// only by the holder of its secret, with the payout it names; requests, answers fixed by the key and
// the id, fees to the payout and collateral back to the bond; expiry refunds; the bond; key rotation
// (the wait, the current oracle's approval, requests keeping the key they were made with); and the
// operator. Every NIGHT movement is followed, and the contract's balance must always equal the free
// bond plus what pending requests hold.
//
// The compiled contract is read from NIGHTCAST_PQ_BUILD (run.sh sets it; check/out-pq otherwise).
import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as rt from '@midnight-ntwrk/compact-runtime';

const BUILD = process.env.NIGHTCAST_PQ_BUILD ?? fileURLToPath(new URL('./out-pq', import.meta.url));
const P = await import(pathToFileURL(join(BUILD, 'contract', 'index.js')).href);
const VECTORS = JSON.parse(readFileSync(fileURLToPath(new URL('../../../pq/test-vectors.json', import.meta.url)), 'utf8'));

const COIN = '0'.repeat(64);
const NATIVE = '0'.repeat(64);
const hex = (b) => Buffer.from(b).toString('hex');
const unhex = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
const bytes = () => webcrypto.getRandomValues(new Uint8Array(32));
const pad16 = (s) => { const b = Buffer.alloc(16); b.write(s, 'utf8'); return b; };
const sha256 = (...parts) => Uint8Array.from(createHash('sha256').update(Buffer.concat(parts.map((p) => Buffer.from(p)))).digest());
// pq/src/vrf.ts, the definition this contract must match.
const refKey = (sk) => sha256(pad16('ncpq:key:v0'), sk);
const refOut = (sk, alpha) => sha256(pad16('ncpq:out:v0'), sk, alpha);

let checks = 0;
const ok = (c, what) => { if (!c) throw new Error(`FAILED: ${what}`); checks++; console.log(`ok  ${what}`); };
const fails = async (pr, re, what) => {
  try { await pr; } catch (e) { ok(re.test(String(e?.message ?? e)), `${what} (${String(e?.message ?? e).slice(0, 80)})`); return; }
  ok(false, `${what}: did not fail`);
};

// Settings as LunaSpin would use them: 0.1 NIGHT a request, 1 NIGHT of collateral, windows 60 s to 1 day.
const MIN = 60n, MAX = 86_400n, FEE = 100_000n, COLLATERAL = 1_000_000n;
const T0 = 1_800_000_000;
let now = T0;

const oracleA = { sk: bytes(), payout: bytes() };
const oracleB = { sk: bytes(), payout: bytes() };
const operator = { op: bytes() };
const alice = { req: bytes(), refund: bytes() };
const bob = { req: bytes(), refund: bytes() };

const witnesses = {
  oracleSecretKey: ({ privateState }) => [privateState, privateState.sk],
  operatorSecret: ({ privateState }) => [privateState, privateState.op],
  requesterSecret: ({ privateState }) => [privateState, privateState.req],
};
const contract = new P.Contract(witnesses);
const address = rt.sampleContractAddress();
const SELF = { bytes: new Uint8Array(rt.encodeContractAddress(address)) };
const user = (b) => ({ bytes: b });

const deploy = (o = {}) => contract.initialState(rt.createConstructorContext({}, COIN),
  o.key ?? P.pureCircuits.publicKey(oracleA.sk), P.pureCircuits.operatorCommitmentOf(operator.op),
  o.min ?? MIN, o.max ?? MAX, o.fee ?? FEE, o.collateral ?? COLLATERAL);

let state;
let balance = 0n;
let paidOut = new Map();
const paid = (to) => paidOut.get(hex(to)) ?? 0n;
const sum = (m) => { let t = 0n; for (const [k, v] of m ?? []) if (k.tag === 'unshielded' && k.raw === NATIVE) t += BigInt(v); return t; };
const call = async (circuit, args, ps = {}) => {
  state.balance = new Map([[{ tag: 'unshielded', raw: NATIVE }, balance]]);
  const ctx = rt.createCircuitContext({ circuitId: circuit, contractAddress: address, coinPublicKeyOrZswapState: COIN, contractState: state, privateState: ps, time: now });
  const out = await contract.impureCircuits[circuit](ctx, ...args);
  const fx = out.context.callProofDataTrace[0].finalQueryContext.effects;
  balance += sum(fx.unshieldedInputs) - sum(fx.unshieldedOutputs);
  for (const [[, to], amount] of fx.claimedUnshieldedSpends ?? []) {
    const k = typeof to.address === 'string' ? to.address.toLowerCase() : hex(to.address);
    paidOut.set(k, (paidOut.get(k) ?? 0n) + BigInt(amount));
  }
  state.data = out.context.queryContexts[address].state;
  return out.result;
};
const L = () => P.ledger(state.data);
const held = () => {
  // What the contract must hold: the free bond plus each pending request's fee and collateral.
  let t = L().bondSlots * COLLATERAL;
  for (const [, r] of L().requests) if (r.status === P.Status.pending) t += r.fee + r.collateral;
  return t;
};
const balanced = (what) => ok(balance === held(), `the contract holds exactly the free bond and what pending requests hold (${what})`);
const ask = (who, seed = bytes(), deadline = BigInt(now) + 600n) => call('request', [bytes().fill(7), seed, deadline, user(who.refund)], who);

try {
  // ---- the construction, against its definition and the fixed vectors
  for (const v of VECTORS.vectors) {
    ok(hex(P.pureCircuits.publicKey(unhex(v.sk))) === v.key && hex(P.pureCircuits.evaluate(unhex(v.sk), unhex(v.alpha))) === v.output,
      `vector sk=${v.sk.slice(0, 8)}… alpha=${v.alpha.slice(0, 8)}…: key and output as in pq/test-vectors.json`);
  }
  let same = true;
  for (let i = 0; i < 20; i++) {
    const sk = bytes(), a = bytes();
    same &&= hex(P.pureCircuits.publicKey(sk)) === hex(refKey(sk)) && hex(P.pureCircuits.evaluate(sk, a)) === hex(refOut(sk, a));
  }
  ok(same, 'for 20 random secrets and ids, the circuits give exactly SHA-256 as pq/src/vrf.ts defines it');
  const sk0 = bytes();
  ok(hex(P.pureCircuits.publicKey(sk0)) !== hex(P.pureCircuits.evaluate(sk0, new Uint8Array(32))), 'the key and an output never coincide (different domains)');

  // ---- the constructor's limits
  await fails(deploy({ min: 59n }), /at least 60 seconds/, 'the shortest window is 60 s');
  await fails(deploy({ min: 600n, max: 600n }), /below maxWindow/, 'minWindow must be below maxWindow');
  await fails(deploy({ max: 2_592_001n }), /at most 30 days/, 'the longest window is 30 days');
  state = (await deploy()).currentContractState;
  ok(L().requestFee === FEE && L().collateralPerRequest === COLLATERAL && L().oracleKeyDelay === MAX, 'deployed with its fee, collateral and key wait (the longest window)');

  // ---- the key: accepted only by the holder of its secret, naming its payout
  await fails(ask(alice), /no active oracle key/, 'no requests before the oracle accepts its key');
  await fails(call('acceptOracleKey', [user(oracleA.payout)], { sk: bytes() }), /does not match/, 'a secret that is not behind the key is refused');
  await call('acceptOracleKey', [user(oracleA.payout)], oracleA);
  ok(L().oracleKeyReady && hex(L().oracleKey) === hex(refKey(oracleA.sk)) && hex(L().oraclePayout.bytes) === hex(oracleA.payout) && L().oracleTerm === 1n,
    'the oracle accepts its key: active, its payout recorded, term 1');
  await fails(call('acceptOracleKey', [user(oracleA.payout)], oracleA), /no key proposed/, 'a key is accepted once');

  // ---- the bond
  await fails(ask(alice), /bond is too small/, 'no requests while the bond has no free slot');
  await fails(call('depositBond', [0n]), /nothing to deposit/, 'a deposit of nothing is refused');
  await call('depositBond', [10n]);
  ok(L().bondSlots === 10n && balance === 10n * COLLATERAL, 'anyone deposits 10 slots of bond');
  balanced('after the deposit');

  // ---- requests and answers
  await fails(ask(alice, bytes(), BigInt(now) + 30n), /too soon/, 'a deadline inside minWindow is refused');
  await fails(ask(alice, bytes(), BigInt(now) + MAX + 10n), /too far away/, 'a deadline past maxWindow is refused');
  const seed1 = bytes();
  const id1 = await ask(alice, seed1);
  const tag = bytes().fill(7);
  ok(hex(id1) === hex(P.pureCircuits.requestId(SELF, P.pureCircuits.requesterCommitmentOf(alice.req), tag, seed1)),
    'the id is requestId(this contract, the requester\'s commitment, tag, seed)');
  const r1 = L().requests.lookup(id1);
  ok(r1.status === P.Status.pending && hex(r1.oracleKey) === hex(refKey(oracleA.sk)) && hex(r1.payout.bytes) === hex(oracleA.payout) && r1.fee === FEE && r1.collateral === COLLATERAL,
    'the request records the oracle key and payout it was made under, its fee and its collateral');
  ok(L().bondSlots === 9n && balance === 10n * COLLATERAL + FEE, 'the fee is paid in and one slot of bond is set aside');
  balanced('with one request pending');
  await fails(ask(alice, seed1), /already exists/, 'the same requester, tag and seed can\'t ask twice');
  const idBob = await ask(bob, seed1);
  ok(hex(idBob) !== hex(id1), 'another requester with the same tag and seed gets another id');

  await fails(call('fulfil', [id1], { sk: bytes() }), /not the oracle/, 'an answer from any other secret is refused');
  await fails(call('fulfil', [bytes()], oracleA), /unknown request/, 'an unknown request can\'t be answered');
  const out1 = await call('fulfil', [id1], oracleA);
  ok(hex(out1) === hex(refOut(oracleA.sk, id1)) && hex(L().requests.lookup(id1).output) === hex(out1) && L().requests.lookup(id1).status === P.Status.fulfilled,
    'the answer is exactly SHA-256(domain, sk, id), stored with the request');
  ok(paid(oracleA.payout) === FEE && L().bondSlots === 9n, 'the fee goes to the oracle\'s payout and the slot comes back to the bond');
  {
    // Where a browser finds it: LunaSpin's certificate reads the raw contract state with Midnight's on-chain
    // runtime (lunardraw lunaspin/src/chain.js), so the layout it assumes is checked here.
    const wide = (x) => { const o = new Uint8Array(32); o.set(x.subarray(0, 32)); return hex(o); };
    const le = (x) => { let n = 0n; for (let i = x.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(x[i]); return n; };
    const find = (v, path) => {
      if (v.type() === 'map') return { map: v.asMap(), path };
      if (v.type() !== 'array') return undefined;
      const a = v.asArray();
      for (let i = 0; i < a.length; i++) { const f = find(a[i], [...path, i]); if (f) return f; }
      return undefined;
    };
    const found = find(state.data.state ?? state.data, []);
    const key = found?.map.keys().find((k) => wide(k.value[0]) === hex(id1));
    const a = key ? found.map.get(key).asCell().value : [];
    const r = L().requests.lookup(id1);
    ok(found?.path.join('.') === '0.0' && a.length === 11 && le(a[0]) === 1n && wide(a[1]) === hex(r.requester) && wide(a[3]) === hex(L().oracleKey) &&
      le(a[4]) === r.deadline && wide(a[5]) === hex(out1) && le(a[6]) === FEE && le(a[7]) === COLLATERAL,
      `in the raw state, requests are at [0][0] (found at ${found?.path.join('.')}), each a ${a.length}-field cell: status, requester, tag, oracle key, deadline, output, fee, collateral, …`);
  }
  await fails(call('fulfil', [id1], oracleA), /not pending/, 'a request is answered once');
  const outBob = await call('fulfil', [idBob], oracleA);
  ok(hex(outBob) !== hex(out1), 'different requests give different values');
  balanced('after two answers');

  // ---- expiry
  const id2 = await ask(alice);
  await fails(call('expire', [id2]), /not passed/, 'a request can\'t be expired before its deadline');
  now += 601;
  await fails(call('fulfil', [id2], oracleA), /expired/, 'a late answer is refused');
  const refundBefore = paid(alice.refund);
  await call('expire', [id2]);
  ok(L().requests.lookup(id2).status === P.Status.expired && paid(alice.refund) - refundBefore === FEE + COLLATERAL,
    'anyone expires it: the fee and the collateral go to the requester\'s refund address');
  ok(L().bondSlots === 9n, 'the bond keeps one slot fewer (it paid for the miss)');
  balanced('after an expiry');

  // ---- withdrawing bond
  await fails(call('withdrawBond', [1n], oracleB), /not the current oracle/, 'only the current oracle withdraws');
  await fails(call('withdrawBond', [20n], oracleA), /not that many/, 'no more than the free slots');
  const payoutBefore = paid(oracleA.payout);
  await call('withdrawBond', [2n], oracleA);
  ok(L().bondSlots === 7n && paid(oracleA.payout) - payoutBefore === 2n * COLLATERAL, 'the oracle withdraws 2 slots to its payout');
  balanced('after a withdrawal');

  // ---- key rotation
  const keyB = P.pureCircuits.publicKey(oracleB.sk);
  await fails(call('proposeOracleKey', [keyB, BigInt(now)], { op: bytes() }), /not the operator/, 'only the operator proposes a key');
  await fails(call('proposeOracleKey', [keyB, BigInt(now - 3600)], operator), /more than 10 minutes off/, 'a proposal carries the time now');
  const idOld = await ask(bob); // made under A's key, still pending at the hand-over
  await call('proposeOracleKey', [keyB, BigInt(now)], operator);
  await fails(call('acceptOracleKey', [user(oracleB.payout)], oracleB), /still waiting/, 'an unapproved replacement waits the longest window');
  await fails(call('approveOracleKey', [keyB], oracleB), /not the current oracle/, 'only the current oracle approves');
  await fails(call('approveOracleKey', [bytes()], oracleA), /not the one proposed/, 'an approval names the proposed key');
  await call('approveOracleKey', [keyB], oracleA);
  const freeBefore = L().bondSlots;
  const aBefore = paid(oracleA.payout);
  await call('acceptOracleKey', [user(oracleB.payout)], oracleB);
  ok(hex(L().oracleKey) === hex(keyB) && L().oracleTerm === 2n && hex(L().oraclePayout.bytes) === hex(oracleB.payout), 'with the approval, B accepts at once: its key, its payout, term 2');
  ok(paid(oracleA.payout) - aBefore === freeBefore * COLLATERAL && L().bondSlots === 0n, 'A\'s free bond goes back to A\'s payout; B starts with none');
  balanced('after the hand-over');
  await fails(call('fulfil', [idOld], oracleB), /not the oracle/, 'a request made under A\'s key can\'t be answered by B');
  const aBefore2 = paid(oracleA.payout);
  const outOld = await call('fulfil', [idOld], oracleA);
  ok(hex(outOld) === hex(refOut(oracleA.sk, idOld)) && paid(oracleA.payout) - aBefore2 === FEE + COLLATERAL,
    'A still answers it with A\'s key; fee and collateral both go to A (its term has ended)');
  await call('depositBond', [5n]);
  const idNew = await ask(alice);
  ok(hex(L().requests.lookup(idNew).oracleKey) === hex(keyB), 'new requests are bound to B\'s key');
  const outNew = await call('fulfil', [idNew], oracleB);
  ok(hex(outNew) === hex(refOut(oracleB.sk, idNew)) && L().bondSlots === 5n, 'B answers them, and the slot returns to B\'s bond');
  balanced('after B\'s first answer');

  // An unapproved proposal waits oracleKeyDelay plus the 10 minutes of clock allowance.
  const keyC = P.pureCircuits.publicKey(oracleA.sk);
  await call('proposeOracleKey', [keyC, BigInt(now)], operator);
  now += Number(MAX);
  await fails(call('acceptOracleKey', [user(oracleA.payout)], oracleA), /still waiting/, 'not yet after oracleKeyDelay alone');
  now += 601;
  await call('acceptOracleKey', [user(oracleA.payout)], oracleA);
  ok(hex(L().oracleKey) === hex(keyC) && L().oracleTerm === 3n, 'after the wait and the allowance, the replacement is accepted without approval');

  // ---- the operator
  const next = { op: bytes() };
  await fails(call('proposeOperator', [P.pureCircuits.operatorCommitmentOf(next.op)], next), /not the operator/, 'only the operator proposes the next one');
  await call('proposeOperator', [P.pureCircuits.operatorCommitmentOf(next.op)], operator);
  await fails(call('acceptOperator', [], operator), /not the proposed operator/, 'only the proposed operator accepts');
  await call('acceptOperator', [], next);
  await fails(call('proposeOracleKey', [keyB, BigInt(now)], operator), /not the operator/, 'the old operator has no say after the change');
  ok(L().requestCount === 5n, 'five requests made in all');

  console.log(`${checks} checks passed`);
} catch (e) {
  console.log(`after ${checks} checks: ${String(e?.stack ?? e).slice(0, 600)}`);
  process.exitCode = 1;
}
