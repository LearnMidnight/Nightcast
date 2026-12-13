// Run the PQ threshold prototype (option A, src/pq-threshold-a.compact) in memory: five members
// deal SHA-256-committed Shamir shares of their hash keys; a bad share is caught by a complaint and
// a dealer that doesn't answer one is left out; requests are answered; a silent member's key is
// rebuilt from three revealed shares and its outputs filled in; and every value equals the one
// worked out here from the keys alone, whoever answered.
import { webcrypto } from 'node:crypto';
import * as rt from '@midnight-ntwrk/compact-runtime';
import * as P from './out-pq-a/contract/index.js';

const COIN = '0'.repeat(64);
// The scalar field of BLS12-381: Compact's Field.
const R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;
const mod = (x) => ((x % R) + R) % R;
const inv = (x) => { let [a, b, u] = [mod(x), R, 1n], v = 0n; while (a !== 1n) { const q = b / a; [a, b] = [b - q * a, a]; [u, v] = [v - q * u, u]; } return mod(u); };
const bytes = () => webcrypto.getRandomValues(new Uint8Array(32));
const field = () => mod(BigInt('0x' + Buffer.from(bytes()).toString('hex')));
const hex = (b) => Buffer.from(b).toString('hex');

// Times: deal for 1 h, complain for 1 h, answer complaints for 1 h; requests answered within 100 min.
const T0 = 1_800_000_000, DEAL = 3600, COMPLAIN = 3600, ANSWER = 6000, SLACK = 600;
let now = T0 + 10;

// Five members, each with a member secret and a polynomial whose value at 0 is its key secret.
const members = [1, 2, 3, 4, 5].map((i) => ({ i, secret: bytes(), poly: [field(), field(), field()] }));
const shareOf = (dealer, j) => mod(dealer.poly[0] + dealer.poly[1] * BigInt(j) + dealer.poly[2] * BigInt(j) * BigInt(j));
// Lagrange interpolation at 0 from shares {x: s}.
const atZero = (shares) => {
  const xs = Object.keys(shares).map(BigInt);
  return mod(xs.reduce((acc, j) => acc + shares[j] * xs.filter((m) => m !== j).reduce((p, m) => mod(p * m * inv(m - j)), 1n), 0n));
};

let as = members[0];
let override = {}; // a witness value to send instead of the true one, to test refusals
const contract = new P.Contract({
  memberSecret: ({ privateState }) => [privateState, override.secret ?? as.secret],
  polynomial: ({ privateState }) => [privateState, override.poly ?? as.poly],
  keySecret: ({ privateState }) => [privateState, override.sk ?? as.poly[0]],
});
const address = rt.sampleContractAddress();
let state = (await contract.initialState(rt.createConstructorContext({}, COIN), members.map((m) => P.pureCircuits.memberIdOf(m.secret)), BigInt(T0), BigInt(DEAL), BigInt(COMPLAIN), BigInt(ANSWER), BigInt(SLACK))).currentContractState;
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
const m = (i) => members[i - 1];
const u8 = (i) => BigInt(i);

// The value worked out here from the keys alone: every active member's output (zero for one left out).
const expected = (id, activeSet) => P.pureCircuits.valueOf(id, [1, 2, 3, 4, 5].map((i) => (activeSet.includes(i) ? P.pureCircuits.outputOf(m(i).poly[0], id) : new Uint8Array(32))));

try {
  // ---- dealing
  override = { secret: bytes() };
  await fails(call('deal', [u8(1)], m(1)), /not this member/, 'only a member deals, as itself');
  override = {};
  await fails(call('deal', [u8(6)], m(1)), /no such member/, 'there are five members');
  // Member 4 deals a bad share for holder 2 (its commitment is to f(2), but it sends holder 2 something else).
  for (const x of members) await call('deal', [u8(x.i)], x);
  ok([1, 2, 3, 4, 5].every((i) => hex(L().keys.lookup(u8(i))) === hex(P.pureCircuits.keyOf(m(i).poly[0]))), 'each member\'s key is SHA-256 of its key secret');
  ok([1, 2, 3, 4, 5].every((i) => [1, 2, 3, 4, 5].every((j) => hex(L().commits.lookup(BigInt(i * 8 + j))) === hex(P.pureCircuits.shareCommitOf(u8(i), u8(j), shareOf(m(i), j))))),
    'every commitment is to f(j) of its dealer\'s polynomial, as each holder checks with the share it got');
  await fails(call('deal', [u8(3)], m(3)), /has dealt/, 'a member deals once');
  const badShare = mod(shareOf(m(4), 2) + 1n);
  ok(hex(P.pureCircuits.shareCommitOf(4n, 2n, badShare)) !== hex(L().commits.lookup(BigInt(4 * 8 + 2))), 'holder 2 finds that dealer 4\'s share doesn\'t match its commitment');

  // ---- complaints
  await fails(call('complain', [u8(4), u8(2)], m(2)), /time for complaints/, 'no complaint while dealing is open');
  now = T0 + DEAL + 10;
  await fails(call('deal', [u8(1)], m(1)), /dealing is over/, 'no dealing after its time');
  await call('complain', [u8(4), u8(2)], m(2));
  await call('complain', [u8(5), u8(3)], m(3)); // dealer 5 will not answer this one
  await fails(call('complain', [u8(1), u8(1)], m(1)), /itself/, 'a member doesn\'t complain about itself');
  ok(L().complaints.member(BigInt(4 * 8 + 2)) && L().complaints.member(BigInt(5 * 8 + 3)), 'complaints are recorded');
  now = T0 + DEAL + COMPLAIN + 10;
  await fails(call('revealShare', [u8(4), u8(2), badShare], m(4)), /committed share/, 'a share that isn\'t the committed one is refused');
  await call('revealShare', [u8(4), u8(2), shareOf(m(4), 2)], m(4));
  ok(!L().complaints.member(BigInt(4 * 8 + 2)) && L().revealed.lookup(BigInt(4 * 8 + 2)) === shareOf(m(4), 2), 'dealer 4 answers the complaint with the committed share, on chain');
  await fails(call('revealShare', [u8(1), u8(2), shareOf(m(1), 2)], m(1)), /isn't asked for/, 'nobody reveals a share that isn\'t asked for');
  await fails(call('request', [bytes(), BigInt(now)], m(1)), /isn't settled/, 'no requests before the committee is settled');

  // ---- requests: dealer 5 left out (its complaint unanswered); 1-4 serve
  now = T0 + DEAL + 2 * COMPLAIN + 10;
  const active = [1, 2, 3, 4];
  await fails(call('request', [bytes(), BigInt(now - 1000)], m(1)), /time now/, 'a request carries the time now');
  const id1 = await call('request', [bytes(), BigInt(now)], m(1));
  await fails(call('answer', [id1, u8(5)], m(5)), /isn't in the committee/, 'a dealer with an unanswered complaint is left out for the epoch');
  override = { sk: field() };
  await fails(call('answer', [id1, u8(1)], m(1)), /not this member's key/, 'an answer must come from the member\'s key');
  override = {};
  await fails(call('answer', [id1, u8(2)], m(1)), /not this member/, 'a member answers only for itself');
  for (const i of [1, 2, 3]) await call('answer', [id1, u8(i)], m(i));
  await fails(call('answer', [id1, u8(1)], m(1)), /already answered/, 'one answer each');
  await fails(call('finalise', [id1]), /not every active member/, 'no value while an active member\'s output is missing');
  await fails(call('markMissing', [id1, u8(4)]), /answering time isn't over/, 'a member isn\'t missing before the deadline');

  // ---- member 4 is silent: marked missing, its key rebuilt from three revealed shares
  now += ANSWER + 10;
  await call('markMissing', [id1, u8(4)]);
  await fails(call('markMissing', [id1, u8(1)]), /answered/, 'a member that answered isn\'t missing');
  await fails(call('recover', [u8(4), field()]), /isn't this member's key secret/, 'a guessed key secret is refused');
  // Holders 1 and 3 reveal their shares of dealer 4's key; holder 2's is already on chain from the complaint.
  for (const j of [1, 3]) await call('revealShare', [u8(4), u8(j), shareOf(m(4), j)], m(j));
  const onChain = Object.fromEntries([1, 2, 3].map((j) => [j, L().revealed.lookup(BigInt(4 * 8 + j))]));
  const rebuilt = atZero(onChain);
  ok(rebuilt === m(4).poly[0], 'anyone rebuilds member 4\'s key secret from the three shares on chain (Lagrange at 0)');
  const twoOnly = atZero({ 1: onChain[1], 3: onChain[3] });
  ok(twoOnly !== m(4).poly[0], 'two shares are not enough (they give another number)');
  await call('recover', [u8(4), rebuilt]);
  await fails(call('finalise', [id1]), /not every active member/, 'still no value until member 4\'s output is filled in');
  await call('fillIn', [id1, u8(4)]);
  const v1 = await call('finalise', [id1]);
  ok(hex(v1) === hex(expected(id1, active)), 'the value is the one fixed by the four keys when the request was made: the silent member delayed it but didn\'t change it');
  ok(hex(await call('valueFor', [id1])) === hex(v1), 'the value can be read once finalised');
  await fails(call('finalise', [id1]), /already finalised/, 'a value is finalised once');

  // ---- the same value whoever answers: a second request, members 2 and 3 answer, 1 is late, 4 filled in
  const id2 = await call('request', [bytes(), BigInt(now)], m(2));
  await fails(call('valueFor', [id2]), /no value yet/, 'no value before finalising');
  await call('answer', [id2, u8(2)], m(2));
  await call('fillIn', [id2, u8(4)]);
  await call('answer', [id2, u8(3)], m(3));
  now += ANSWER + 10;
  await call('answer', [id2, u8(1)], m(1)); // late, but its output is fixed: accepted, and it changes nothing
  const v2 = await call('finalise', [id2]);
  ok(hex(v2) === hex(expected(id2, active)), 'a second value matches the keys too, though the members answered in another order and one late');
  ok(hex(v1) !== hex(v2), 'different requests give different values');
  ok(L().requestCount === 2n, 'two requests made');

  console.log(`${checks} checks passed`);
} catch (e) {
  console.log(`after ${checks} checks: ${String(e?.message ?? e).slice(0, 300)}`);
  process.exitCode = 1;
}
