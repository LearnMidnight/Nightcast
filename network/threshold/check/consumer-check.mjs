// The consumer probe in memory (compact-runtime): the stand-in game and the stand-in network
// contract running together, with the calls across contracts, a clock, and a small ledger for
// unshielded tNIGHT that applies the chain's rule to each transaction (a contract only gains what it
// receives in a call of its own, and every payment to a contract must be received by it in the same
// transaction). Nothing is proved or sent: this checks the two contracts' logic before the Preprod
// probe (ops/consumer-probe.mjs) spends anything.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import * as rt from '@midnight-ntwrk/compact-runtime';
import * as O from './out-consumer/oracle/contract/index.js';
import * as G from './out-consumer/game/contract/index.js';

const COIN = '0'.repeat(64);
const NATIVE = { tag: 'unshielded', raw: '0'.repeat(64) };
const BLOCK = '11'.repeat(32);
const STAR = 1_000_000n;
// The Preprod threshold contract's settings.
const SLACK = 600n, EPOCH = 36_000n, ANSWER = 6_000n, FEE = 500_000n, MAXP = 3n;
const hex = (b) => Buffer.from(b).toString('hex');
const bytes = (label) => new Uint8Array(createHash('sha256').update(label).digest());
let now = 1_800_000_000;
let checks = 0;
const ok = (c, what) => { if (!c) throw new Error(`FAILED: ${what}`); checks++; console.log(`ok  ${what}`); };
const fails = async (pr, re, what) => { try { await pr; } catch (e) { ok(re.test(String(e?.message ?? e)), `${what} (${String(e?.message ?? e).slice(0, 80)})`); return; } ok(false, `${what}: did not fail`); };

const organiserSecret = bytes('organiser');
const oracle = new O.Contract({});
const game = new G.Contract({ organiserSecret: ({ privateState }) => [privateState, privateState.organiserSecret ?? bytes('somebody else')] });
const oAddr = rt.sampleContractAddress();
const gAddr = rt.sampleContractAddress();
const oBytes = { bytes: rt.encodeContractAddress(oAddr) };
const gBytes = { bytes: rt.encodeContractAddress(gAddr) };

// The network contract first (the game needs its address), with its verifier keys as a deployment has:
// a call across contracts checks them, as the chain does.
const oState = (await oracle.initialState(rt.createConstructorContext({}, COIN), SLACK, EPOCH, ANSWER, FEE, MAXP, BigInt(now))).currentContractState;
const keysDir = new URL('./out-consumer/oracle/keys/', import.meta.url);
const oracleCircuits = readdirSync(keysDir).filter((f) => f.endsWith('.verifier')).map((f) => f.slice(0, -'.verifier'.length)).sort();
for (const name of oracleCircuits) {
  const op = new rt.ContractOperation();
  op.verifierKey = readFileSync(new URL(`${name}.verifier`, keysDir));
  oState.setOperation(name, op);
}
const gState = (await game.initialState(rt.createConstructorContext({ organiserSecret }, COIN), oBytes, oBytes, FEE, G.pureCircuits.organiserCommitmentOf(organiserSecret))).currentContractState;

const bal = { [oAddr]: 0n, [gAddr]: 0n };
let paidIn = 0n;
const nameOf = (a) => (a === oAddr ? 'network' : a === gAddr ? 'game' : a);
const sum = (m) => { let t = 0n; for (const [k, v] of m ?? []) if (k.tag === 'unshielded' && k.raw === NATIVE.raw) t += BigInt(v); return t; };

/** Run one circuit as one transaction. `funding`: tNIGHT (STAR) the sender puts in from its own wallet. */
const run = async (on, circuit, args, { privateState = {}, funding = 0n } = {}) => {
  const root = on === 'game' ? gAddr : oAddr;
  oState.balance = new Map([[NATIVE, bal[oAddr]]]);
  gState.balance = new Map([[NATIVE, bal[gAddr]]]);
  const ctx = rt.createCircuitContext({
    circuitId: circuit, contractAddress: root, coinPublicKeyOrZswapState: COIN,
    contractState: on === 'game' ? gState : oState, privateState, time: now, parentBlockHash: BLOCK,
    crossContract: {
      stateProvider: { getContractState: async (_h, a) => (a === oAddr ? oState : a === gAddr ? gState : undefined) },
      moduleProvider: { resolve: (a) => (a === oAddr ? async () => O : a === gAddr ? async () => G : undefined) },
    },
  });
  const out = await (on === 'game' ? game : oracle).impureCircuits[circuit](ctx, ...args);
  // The transaction's unshielded effects, call by call.
  const received = {}, sent = {}, owed = {};
  for (const call of out.context.callProofDataTrace) {
    const fx = call.finalQueryContext.effects; const a = call.contractAddress;
    received[a] = (received[a] ?? 0n) + sum(fx.unshieldedInputs);
    sent[a] = (sent[a] ?? 0n) + sum(fx.unshieldedOutputs);
    let claimed = 0n;
    for (const [[token, to], amount] of fx.claimedUnshieldedSpends ?? []) {
      if (token.tag !== 'unshielded' || token.raw !== NATIVE.raw) throw new Error('unexpected token');
      claimed += BigInt(amount);
      if (to.tag === 'contract') owed[to.address] = (owed[to.address] ?? 0n) + BigInt(amount);
      else throw new Error(`${circuit}: pays a wallet, which nothing here should`);
    }
    if (claimed !== sum(fx.unshieldedOutputs)) throw new Error(`${circuit}: ${nameOf(a)} sends ${sum(fx.unshieldedOutputs)} but names recipients for ${claimed}`);
  }
  // The chain's rule: what contracts receive is exactly what contracts sent them plus what the sender funds.
  let fromContracts = 0n, taken = 0n;
  for (const a of Object.keys({ ...received, ...owed })) {
    if ((owed[a] ?? 0n) > (received[a] ?? 0n)) throw new Error(`${circuit}: ${owed[a]} STAR is sent to the ${nameOf(a)} but it only receives ${received[a] ?? 0n}`);
    fromContracts += owed[a] ?? 0n; taken += received[a] ?? 0n;
  }
  if (taken - fromContracts !== funding) throw new Error(`${circuit}: contracts take ${taken - fromContracts} STAR from the sender, expected ${funding}`);
  for (const a of Object.keys({ ...received, ...sent })) {
    if ((bal[a] ?? 0n) + (received[a] ?? 0n) - (sent[a] ?? 0n) < 0n) throw new Error(`${circuit}: the ${nameOf(a)} would go below zero`);
  }
  for (const a of Object.keys({ ...received, ...sent })) bal[a] = (bal[a] ?? 0n) + (received[a] ?? 0n) - (sent[a] ?? 0n);
  paidIn += funding;
  // Commit the new states.
  const q = out.context.queryContexts;
  if (q[oAddr]) oState.data = q[oAddr].state;
  if (q[gAddr]) gState.data = q[gAddr].state;
  return { result: out.result, calls: out.context.callProofDataTrace.map((c) => `${nameOf(c.contractAddress)}.${c.circuitId}`) };
};
const oL = () => O.ledger(oState.data);
// A Counter read from the ledger: a number, or an object with read(), whichever this compiler's output gives.
const count = (c) => (typeof c === 'bigint' ? c : c.read());
const gL = () => G.ledger(gState.data);
const bucketAt = (at) => (BigInt(at) + ANSWER) / ANSWER;
const refundTo = { bytes: bytes('refund') };
const organiser = { privateState: { organiserSecret } };
const ask = (n, seed, opts = {}) => run('game', opts.circuit ?? 'ask', [BigInt(n), seed, BigInt(opts.at ?? now), opts.bucket ?? bucketAt(opts.at ?? now), refundTo], { ...organiser, ...opts.run });

try {
  ok(oracleCircuits.join() === 'fulfil,requestFor,valueFor', `the network stand-in has three circuits: ${oracleCircuits.join(', ')}`);
  ok(oL().requestFee === FEE && oL().answerSecs === ANSWER && gL().requestFee === FEE && hex(gL().nightcastAddress.bytes) === hex(oBytes.bytes), 'both deployed with the Preprod settings, the game pointing at the network contract');

  await run('game', 'fund', [5n * STAR], { funding: 5n * STAR });
  ok(bal[gAddr] === 5n * STAR, 'the game holds 5 tNIGHT');

  // The request across contracts, the fee paid by the game in the same transaction.
  const seed1 = bytes('seed 1');
  const tag1 = G.pureCircuits.drawAlpha(gBytes, 1n, seed1);
  const asked = await ask(1, seed1);
  ok(asked.calls.join(' > ') === 'network.requestFor > game.ask', `ask is one transaction of two calls: ${asked.calls.join(' > ')}`);
  ok(bal[gAddr] === 5n * STAR - FEE && bal[oAddr] === FEE, 'the fee moved from the game to the network contract, and the sender paid nothing');
  ok(oL().lastCallerKind === 1n && hex(oL().lastCaller) === hex(gBytes.bytes), 'the network contract was told its caller: a contract, the game');
  const id1 = O.pureCircuits.requestIdOf(oBytes, 0n, O.pureCircuits.requesterOf(1n, gBytes.bytes), tag1);
  ok(hex(asked.result) === hex(id1) && hex(gL().asked.lookup(1n)) === hex(id1) && oL().requests.member(id1), 'the id comes from the network contract\'s counter, the game\'s address and the draw\'s tag; the game keeps it');
  const r1 = oL().requests.lookup(id1);
  ok(r1.status === O.Status.pending && r1.fee === FEE && r1.deadline === BigInt(now) + ANSWER && r1.bucket === bucketAt(now) && hex(r1.refundTo.bytes) === hex(refundTo.bytes) && count(oL().pending) === 1n, 'the request is recorded as `request` records one: pending, its fee, deadline and answering time');

  await fails(ask(1, seed1), /asked already/, 'a draw asks once');
  await fails(ask(2, bytes('seed 2'), { run: { privateState: {} } }), /not the organiser/, 'only the organiser has a draw ask');
  await fails(ask(2, bytes('seed 2'), { bucket: bucketAt(now) + 1n }), /answering time the deadline falls in/, 'the answering time given must be the one the deadline falls in');
  await fails(ask(2, bytes('seed 2'), { at: now + Number(SLACK) + 5, bucket: bucketAt(now + Number(SLACK) + 5) }), /isn't the time now/, 'a time outside the slack is refused');
  ok(bal[gAddr] === 5n * STAR - FEE && bal[oAddr] === FEE && oL().nextRequest === 1n, 'nothing moved in the refused calls');

  // The value across contracts.
  await fails(run('game', 'take', [1n]), /no value yet/, 'a draw can\'t take a value that isn\'t there');
  await fails(run('game', 'take', [7n]), /hasn't asked/, 'nor one it never asked for');
  const value1 = (await run('network', 'fulfil', [id1])).result;
  ok(hex(value1) === hex(O.pureCircuits.standInOutputOf(r1.point)) && count(oL().pending) === 0n, 'the stand-in for the committee gives the request its value');
  const took = await run('game', 'take', [1n]);
  ok(took.calls.join(' > ') === 'network.valueFor > game.take', `take is one transaction of two calls: ${took.calls.join(' > ')}`);
  ok(hex(took.result) === hex(value1) && hex(gL().drawn.lookup(1n)) === hex(value1), 'the game read the value from the network contract and kept it');
  await fails(run('game', 'take', [1n]), /has its value/, 'a draw takes its value once');
  ok(hex((await run('network', 'valueFor', [id1])).result) === hex(value1), 'anyone can read a finished value too');

  // A wallet calling requestFor directly: its own id space.
  const direct = await run('network', 'requestFor', [1n, tag1, BigInt(now), bucketAt(now), refundTo], { funding: FEE });
  const kind = oL().lastCallerKind;
  console.log(`    (in memory, a direct call's caller is reported as kind ${kind}: ${kind === 0n ? 'nobody' : kind === 2n ? 'a wallet' : 'a contract'}; the chain's answer is the Preprod probe's to give)`);
  ok(kind !== 1n && hex(direct.result) !== hex(O.pureCircuits.requestIdOf(oBytes, 1n, O.pureCircuits.requesterOf(1n, gBytes.bytes), tag1)), 'a direct call with the game\'s own tag gets an id the game\'s requests can\'t have');
  ok(hex(direct.result) === hex(O.pureCircuits.requestIdOf(oBytes, 1n, O.pureCircuits.requesterOf(kind, oL().lastCaller), tag1)), 'and that id is the one its recorded caller gives');

  // The fee left to the sender.
  const before = { g: bal[gAddr], o: bal[oAddr] };
  const sender = await ask(2, bytes('seed 2'), { circuit: 'askPaidBySender', run: { funding: FEE } });
  ok(sender.calls.join(' > ') === 'network.requestFor > game.askPaidBySender' && bal[gAddr] === before.g && bal[oAddr] === before.o + FEE, 'askPaidBySender: the sender\'s tNIGHT pays the fee and the game pays nothing (in memory; whether the chain takes it is the Preprod probe\'s to say)');

  // Only so many requests open at once, as in `request`.
  await ask(3, bytes('seed 3'));
  ok(count(oL().pending) === MAXP, `${MAXP} requests are open`);
  await fails(ask(4, bytes('seed 4')), /too many requests are waiting/, 'one more is refused');
  now += Number(4n * EPOCH);
  await run('network', 'fulfil', [oL().lastRequest]);
  await fails(ask(4, bytes('seed 4')), /overstayed/, 'and none are taken once the committee has overstayed four epochs');

  ok(paidIn === bal[oAddr] + bal[gAddr], `nothing made or lost: ${paidIn} STAR paid in, ${bal[oAddr]} in the network contract and ${bal[gAddr]} in the game`);
  console.log(`${checks} checks passed`);
} catch (e) {
  console.log(`after ${checks} checks: ${String(e?.stack ?? e).slice(0, 1200)}`);
  process.exitCode = 1;
}
