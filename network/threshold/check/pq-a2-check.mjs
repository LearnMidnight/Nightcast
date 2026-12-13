// Run the PQ threshold prototype, option A2 (src/pq-threshold-a2.compact), in memory: five members
// commit to their parts of the ten subkeys (one per pair of members, held by the other three); a bad
// part is caught by a complaint and a member that doesn't answer one is left out; every subkey is
// sealed; requests are answered by different sets of members, one of them silent throughout; and
// every value equals the one worked out here from the subkeys alone, whoever answered. Nothing is
// ever rebuilt or made public for a silent member.
import { webcrypto } from 'node:crypto';
import * as rt from '@midnight-ntwrk/compact-runtime';
import * as P from './out-pq-a2/contract/index.js';

const COIN = '0'.repeat(64);
const bytes = () => webcrypto.getRandomValues(new Uint8Array(32));
const hex = (b) => Buffer.from(b).toString('hex');
const ZERO = new Uint8Array(32);

// Times: deal for 1 h, complain for 1 h, answer complaints for 1 h.
const T0 = 1_800_000_000, DEAL = 3600, COMPLAIN = 3600, SLACK = 600;
let now = T0 + 10;

// The ten pairs {a, b} and their holders (the other three members), as in the contract.
const PAIRS = [[1, 2], [1, 3], [1, 4], [1, 5], [2, 3], [2, 4], [2, 5], [3, 4], [3, 5], [4, 5]];
const holdersOf = (s) => [1, 2, 3, 4, 5].filter((x) => !PAIRS[s].includes(x));
const heldBy = (j) => PAIRS.map((_, s) => s).filter((s) => holdersOf(s).includes(j));

// Five members, each with a member secret and a random part for each of the 6 subkeys it holds.
const members = [1, 2, 3, 4, 5].map((i) => ({ i, secret: bytes(), part: Object.fromEntries(heldBy(i).map((s) => [s, bytes()])) }));
const m = (i) => members[i - 1];
let leftOut = new Set(); // members whose parts count as zero (worked out here as the contract does)
const partsFor = (s) => holdersOf(s).map((h) => m(h).part[s]);
const subkeyOf = (s) => P.pureCircuits.subkeyOf(BigInt(s), holdersOf(s).map((h) => (leftOut.has(h) ? ZERO : m(h).part[s])));

let as = members[0];
let override = {}; // a witness value to send instead of the true one, to test refusals
const contract = new P.Contract({
  memberSecret: ({ privateState }) => [privateState, override.secret ?? as.secret],
  contribution: ({ privateState }, s) => [privateState, override.part ?? as.part[Number(s)] ?? ZERO],
  partsOf: ({ privateState }, s) => [privateState, override.parts ?? partsFor(Number(s))],
  subkey: ({ privateState }, s) => [privateState, override.subkey ?? subkeyOf(Number(s))],
});
const address = rt.sampleContractAddress();
let state = (await contract.initialState(rt.createConstructorContext({}, COIN), members.map((x) => P.pureCircuits.memberIdOf(x.secret)), BigInt(T0), BigInt(DEAL), BigInt(COMPLAIN), BigInt(SLACK))).currentContractState;
const call = async (circuit, args, who = as) => {
  as = who;
  const ctx = rt.createCircuitContext({ circuitId: circuit, contractAddress: address, coinPublicKeyOrZswapState: COIN, contractState: state, privateState: {}, time: now });
  const out = await contract.impureCircuits[circuit](ctx, ...args);
  state.data = out.context.queryContexts[address].state;
  return out.result;
};
let checks = 0;
const ok = (c, what) => { if (!c) throw new Error(`FAILED: ${what}`); checks++; console.log(`ok  ${what}`); };
const fails = async (pr, re, what) => { try { await pr; } catch (e) { ok(re.test(String(e?.message ?? e)), `${what} (${String(e?.message ?? e).slice(0, 90)})`); return; } ok(false, `${what}: did not fail`); };
const L = () => P.ledger(state.data);
const u8 = (i) => BigInt(i);
const cell = (s, j) => BigInt(s * 8 + j);

// The value worked out here from the subkeys alone.
const expected = (id) => P.pureCircuits.valueOf(id, PAIRS.map((_, s) => P.pureCircuits.outputOf(subkeyOf(s), id)));

try {
  ok(PAIRS.every((_, s) => holdersOf(s).length === 3) && [1, 2, 3, 4, 5].every((j) => heldBy(j).length === 6), 'ten subkeys, three holders each, six per member');
  ok([[1, 2, 3], [1, 2, 4], [1, 2, 5], [1, 3, 4], [1, 3, 5], [1, 4, 5], [2, 3, 4], [2, 3, 5], [2, 4, 5], [3, 4, 5]]
    .every((T) => PAIRS.every((_, s) => holdersOf(s).some((h) => T.includes(h)))), 'any three members hold every subkey between them');
  ok(PAIRS.every(([a, b], s) => !holdersOf(s).includes(a) && !holdersOf(s).includes(b)), 'any two members miss the subkey of their own pair');
  ok(PAIRS.every(([a, b], s) => { const x = L().subsets.lookup(u8(s)); return x.a === u8(a) && x.b === u8(b) && [x.h1, x.h2, x.h3].join() === holdersOf(s).map(u8).join(); }),
    'the contract\'s table of pairs and holders is the same');

  // ---- dealing
  override = { secret: bytes() };
  await fails(call('deal', [u8(1)], m(1)), /not this member/, 'only a member deals, as itself');
  override = {};
  await fails(call('deal', [u8(6)], m(1)), /no such member/, 'there are five members');
  for (const x of members) await call('deal', [u8(x.i)], x);
  ok(members.every((x) => PAIRS.every((_, s) => (heldBy(x.i).includes(s)
    ? hex(L().parts.lookup(cell(s, x.i))) === hex(P.pureCircuits.partCommitOf(u8(s), u8(x.i), x.part[s]))
    : !L().parts.member(cell(s, x.i))))), 'each member commits to its part of exactly the six subkeys it holds');
  await fails(call('deal', [u8(3)], m(3)), /has dealt/, 'a member deals once');

  // Member 4 sends holder 2 a bad part of subkey 1 ({1,3}: held by 2, 4, 5); member 5 sends holder 3
  // a bad part of subkey 2 ({1,4}: held by 2, 3, 5) and won't answer the complaint.
  const bad = bytes();
  ok(hex(P.pureCircuits.partCommitOf(1n, 4n, bad)) !== hex(L().parts.lookup(cell(1, 4))), 'holder 2 finds that member 4\'s part doesn\'t match its commitment');

  // ---- complaints
  await fails(call('complain', [u8(1), u8(4), u8(2)], m(2)), /time for complaints/, 'no complaint while dealing is open');
  now = T0 + DEAL + 10;
  await fails(call('deal', [u8(1)], m(1)), /dealing is over|has dealt/, 'no dealing after its time');
  await fails(call('complain', [u8(4), u8(4), u8(2)], m(2)), /holders complain/, 'only a subkey\'s holders complain about its parts (2 doesn\'t hold subkey 4)');
  await fails(call('complain', [u8(1), u8(2), u8(2)], m(2)), /itself/, 'a member doesn\'t complain about itself');
  await call('complain', [u8(1), u8(4), u8(2)], m(2));
  await call('complain', [u8(1), u8(4), u8(5)], m(5)); // a second holder's complaint about the same part changes nothing
  await call('complain', [u8(2), u8(5), u8(3)], m(3)); // member 5 will not answer this one
  ok(L().complaints.member(cell(1, 4)) && L().complaints.member(cell(2, 5)), 'complaints are recorded');
  now = T0 + DEAL + COMPLAIN + 10;
  await fails(call('complain', [u8(3), u8(2), u8(4)], m(4)), /time for complaints/, 'no complaints after their time');
  await fails(call('revealPart', [u8(1), u8(4), bad], m(4)), /committed part/, 'a part that isn\'t the committed one is refused');
  await call('revealPart', [u8(1), u8(4), m(4).part[1]], m(4));
  ok(!L().complaints.member(cell(1, 4)) && hex(L().revealed.lookup(cell(1, 4))) === hex(m(4).part[1]), 'member 4 answers the complaint with its committed part, on chain');
  await fails(call('revealPart', [u8(4), u8(1), m(1).part[4]], m(1)), /isn't asked for/, 'nobody reveals a part that isn\'t asked for');
  await fails(call('seal', [u8(0)], m(3)), /isn't settled/, 'no sealing before the committee is settled');
  await fails(call('request', [bytes(), BigInt(now)], m(1)), /isn't settled/, 'no requests before the committee is settled');

  // ---- settled: member 5 left out (its complaint unanswered), so its parts count as zero; 1-4 serve
  now = T0 + DEAL + 2 * COMPLAIN + 10;
  leftOut = new Set([5]);
  override = { parts: partsFor(3).map((x, k) => (k === 0 ? bytes() : x)) };
  await fails(call('seal', [u8(3)], m(2)), /committed part/, 'a subkey can\'t be sealed from a part that isn\'t committed');
  override = {};
  for (const s of PAIRS.keys()) await call('seal', [u8(s)], m(holdersOf(s).find((h) => h !== 5)));
  ok(PAIRS.every((_, s) => hex(L().seals.lookup(u8(s))) === hex(P.pureCircuits.sealOf(u8(s), subkeyOf(s)))),
    'every subkey is sealed, built from its active holders\' parts (member 5\'s count as zero)');
  await fails(call('seal', [u8(0)], m(3)), /is sealed/, 'a subkey is sealed once');

  // ---- requests
  await fails(call('request', [bytes(), BigInt(now - 1000)], m(1)), /time now/, 'a request carries the time now');
  const id1 = await call('request', [bytes(), BigInt(now)], m(1));
  await fails(call('answer', [id1, u8(0), u8(5)], m(5)), /isn't in the committee/, 'a member with an unanswered complaint is left out for the epoch');
  await fails(call('answer', [id1, u8(0), u8(1)], m(1)), /doesn't hold/, 'a member answers only for subkeys it holds');
  override = { subkey: bytes() };
  await fails(call('answer', [id1, u8(0), u8(3)], m(3)), /not that subkey/, 'an answer must come from the sealed subkey');
  override = {};
  await fails(call('answer', [id1, u8(0), u8(3)], m(1)), /not this member/, 'a member answers only for itself');

  // Member 4 is silent for the whole epoch. Members 1, 2 and 3 answer, each for its six subkeys in one proof.
  await call('answerSix', [id1, u8(1), heldBy(1).map(u8)], m(1));
  await call('answerSix', [id1, u8(2), heldBy(2).map(u8)], m(2));
  await fails(call('finalise', [id1]), /not every subkey/, 'two members alone can\'t finish a value: their own pair\'s subkey is held only by the others');
  await fails(call('answerSix', [id1, u8(3), [0, 1, 2, 3, 4, 5].map(u8)], m(3)), /doesn't hold/, 'a member can\'t answer for six subkeys that aren\'t all its own');
  await call('answerSix', [id1, u8(3), heldBy(3).map(u8)], m(3));
  await fails(call('answer', [id1, u8(0), u8(3)], m(3)), /already answered/, 'one answer per subkey');
  const v1 = await call('finalise', [id1]);
  ok(hex(v1) === hex(expected(id1)), 'the value is the one fixed by the sealed subkeys when the request was made');
  ok(L().revealed.member(cell(1, 4)) && [...PAIRS.keys()].every((s) => s === 1 || !L().revealed.member(cell(s, 4))), 'member 4 was silent, and nothing of its was rebuilt or made public (only the part it chose to reveal for the complaint)');
  ok(hex(await call('valueFor', [id1])) === hex(v1), 'the value can be read once finalised');
  await fails(call('finalise', [id1]), /already finalised/, 'a value is finalised once');

  // ---- the same value whoever answers: a second request, answered subkey by subkey by members 4, 2 and 1 in another order
  const id2 = await call('request', [bytes(), BigInt(now)], m(2));
  await fails(call('valueFor', [id2]), /no value yet/, 'no value before finalising');
  for (const s of [9, 8, 7, 6, 5]) await call('answer', [id2, u8(s), u8(holdersOf(s).includes(4) ? 4 : 1)], m(holdersOf(s).includes(4) ? 4 : 1));
  for (const s of [0, 1, 2, 3, 4]) await call('answer', [id2, u8(s), u8(holdersOf(s).includes(4) ? 4 : 2)], m(holdersOf(s).includes(4) ? 4 : 2));
  const v2 = await call('finalise', [id2]);
  ok(hex(v2) === hex(expected(id2)), 'a second value matches the subkeys too, answered by other members in another order');
  ok(hex(v1) !== hex(v2), 'different requests give different values');
  ok(L().requestCount === 2n, 'two requests made');

  console.log(`${checks} checks passed`);
} catch (e) {
  console.log(`after ${checks} checks: ${String(e?.message ?? e).slice(0, 300)}`);
  process.exitCode = 1;
}
