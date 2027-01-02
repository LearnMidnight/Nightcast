// The hash network, stage 1 (src/hash-net.compact), in memory: its whole life on one contract. The
// house starts it alone and answers requests by itself; operators join one by one and the committee
// grows from 1 of 1 to 2 of 3, 3 of 4 and 3 of 5; and when a committee needs no house seat, the
// house retires for good. For each size, EVERY set of t seats must give the value worked out here
// from the subkeys, and no t - 1 seats may finish one. Bad parts, silent seats, failed setups and
// out-of-turn calls are tried, and the NIGHT the contract holds must always equal the bonds, the
// forfeited slots, the open requests' fees, what operators have earned and the dust.
import { webcrypto } from 'node:crypto';
import * as rt from '@midnight-ntwrk/compact-runtime';
import * as P from './out-hash-net/contract/index.js';

const COIN = '0'.repeat(64), NATIVE = '0'.repeat(64), ZERO = new Uint8Array(32);
const bytes = () => webcrypto.getRandomValues(new Uint8Array(32));
const hex = (b) => Buffer.from(b).toString('hex');
const F = P.pureCircuits;
const SLACK = 60n, EPOCH = 7200n, DEAL = 600n, STEP = 600n, ANSWER = 600n, SLOT = 1_000_000n, FEE = 700_001n;
const MINBOND = 10n, SETUP = 2n, MISS = 1n, MISSES = 3n, MAXOPEN = 4n;
let now = 1_800_000_000, checks = 0;
const ok = (c, what) => { if (!c) throw new Error(`FAILED: ${what}`); checks++; console.log(`ok  ${what}`); };
const fails = async (pr, re, what) => { try { await pr; } catch (e) { const m = String(e?.message ?? e); ok(re.test(m), `${what} (${m.slice(0, 90)})`); return; } ok(false, `${what}: did not fail`); };
const combos = (list, t) => (t === 0 ? [[]] : list.flatMap((x, i) => combos(list.slice(i + 1), t - 1).map((r) => [x, ...r])));

// ---- operators, and what each keeps off chain
let made = 0;
const operator = (name) => { const secret = bytes(); return { name, secret, id: F.operatorIdOf(secret), payout: new Uint8Array(32).fill(++made), parts: new Map() }; };
const house = operator('house'), requester = bytes(), REFUND = new Uint8Array(32).fill(0xfe);
const everyone = new Map([[hex(house.id), house]]);
const part = (o, e, s) => { const k = `${e}/${s}`; if (!o.parts.has(k)) o.parts.set(k, bytes()); return o.parts.get(k); };

let as = house, over = {};
const contract = new P.Contract({
  operatorSecret: ({ privateState }) => [privateState, over.secret ?? as.secret],
  contribution: ({ privateState }, e, s) => [privateState, part(as, e, s)],
  partsOf: ({ privateState }, e, s) => [privateState, over.parts ?? partsFor(e, s)],
  subkey: ({ privateState }, e, s) => [privateState, over.subkey ?? subkeyFor(e, s)],
  requesterSecret: ({ privateState }) => [privateState, requester],
  quotient: ({ privateState }, total, k) => [privateState, over.quotient ?? total / k],
});
const address = rt.sampleContractAddress();
const SELF = { bytes: new Uint8Array(rt.encodeContractAddress(address)) };
const start = (o = {}) => contract.initialState(rt.createConstructorContext({}, COIN), o.house ?? house.id, SLACK, o.epoch ?? EPOCH, DEAL, STEP, ANSWER, SLOT, FEE, o.bond ?? MINBOND, SETUP, MISS, MISSES, MAXOPEN);
let state = (await start()).currentContractState, balance = 0n, paidOut = new Map();
const L = () => P.ledger(state.data);
const total = (m) => { let t = 0n; for (const [k, v] of m ?? []) if (k.tag === 'unshielded' && k.raw === NATIVE) t += BigInt(v); return t; };
const call = async (circuit, args, who = as) => {
  as = who;
  state.balance = new Map([[{ tag: 'unshielded', raw: NATIVE }, balance]]);
  const ctx = rt.createCircuitContext({ circuitId: circuit, contractAddress: address, coinPublicKeyOrZswapState: COIN, contractState: state, privateState: {}, time: now });
  const out = await contract.impureCircuits[circuit](ctx, ...args);
  const fx = out.context.callProofDataTrace[0].finalQueryContext.effects;
  balance += total(fx.unshieldedInputs) - total(fx.unshieldedOutputs);
  for (const [[, to], amount] of fx.claimedUnshieldedSpends ?? []) { const k = typeof to.address === 'string' ? to.address.toLowerCase() : hex(to.address); paidOut.set(k, (paidOut.get(k) ?? 0n) + BigInt(amount)); }
  state.data = out.context.queryContexts[address].state;
  return out.result;
};
const paid = (to) => paidOut.get(hex(to)) ?? 0n;
const u = (x) => BigInt(x), at = () => BigInt(now);
const table = (m, n, x) => [...m.lookup(F.tableKey(u(n), u(x)))].map(Number);
const committee = (e) => L().committees.lookup(e);
const seatOf = (e, j) => everyone.get(hex(L().members.lookup(F.seatKey(e, u(j)))));
const seats = (e) => Array.from({ length: Number(committee(e).n) }, (_, k) => k + 1);
const takesPart = (e, j) => j > 0 && L().dealt.member(F.seatKey(e, u(j))) && L().openComplaints.lookup(F.seatKey(e, u(j))).read() === 0n;
/** Subkey s's parts as they count, and the subkey, from what the operators keep. */
const partsFor = (e, s) => table(L().holders, committee(e).n, s).map((h) => (takesPart(e, h) ? part(seatOf(e, h), e, s) : ZERO));
const subkeyFor = (e, s) => F.subkeyOf(SELF, e, s, partsFor(e, s));
const expected = (e, id) => (committee(e).n === 1n ? F.outputOf(subkeyFor(e, 0n), id) : F.valueOf(id, Array.from({ length: 10 }, (_, s) => (s < Number(committee(e).m) ? F.outputOf(subkeyFor(e, u(s)), id) : ZERO))));
const money = (what) => {
  let bonds = 0n; for (const o of everyone.values()) if (L().bonds.member(o.id)) bonds += L().bonds.lookup(o.id).read();
  let earned = 0n; for (const [, a] of L().earned) earned += a;
  let fees = 0n; for (const [, r] of L().requests) fees += r.fee;
  if (balance !== (bonds + L().forfeited) * SLOT + earned + fees + L().dust) throw new Error(`FAILED: the money adds up after ${what}`);
};
const save = () => ({ data: state.data, balance, paidOut: new Map(paidOut), now });
const back = (s) => { state.data = s.data; balance = s.balance; paidOut = s.paidOut; now = s.now; };

const register = (o, n = 12n) => call('register', [{ bytes: o.payout }, new Uint8Array(32).fill(7), n], o);
const join = async (name) => { const o = operator(name); everyone.set(hex(o.id), o); await register(o); return o; };
/** Open an epoch and take it to serving. `silent` seats don't deal. */
const setUp = async ({ silent = [] } = {}) => {
  const e = await call('openEpoch', [at()]);
  for (const j of seats(e)) if (!silent.includes(j)) await call('deal', [e, u(j)], seatOf(e, j));
  if (committee(e).n > 1n) now = Number(committee(e).settleUntil);
  for (let s = 0; s < Number(committee(e).m); s++) await call('seal', [e, u(s)]);
  await call('begin', [e, at()]);
  return e;
};
const ask = (tag = bytes()) => call('request', [tag, at(), { bytes: REFUND }]);
const answer = (e, id, js) => js.reduce((p, j) => p.then(() => call('answer', [id, u(j)], seatOf(e, j))), Promise.resolve());

try {
  await fails(start({ house: ZERO }), /starts with a house/, 'it needs a house operator');
  await fails(start({ epoch: 3000n }), /at least two setups/, 'an epoch is long enough');

  // ---- the house alone
  await fails(call('openEpoch', [at()]), /too few operators/, 'no committee before the house registers');
  await fails(register(house, 9n), /below the minimum/, 'the bond has a minimum');
  await register(house); money('the house registers');
  await fails(ask(), /no committee is serving/, 'no request before a committee serves');
  const e1 = await setUp();
  ok(committee(e1).n === 1n && committee(e1).t === 1n && now === 1_800_000_000, 'the house serves alone, at once, with no waiting');
  await fails(call('openEpoch', [at()]), /epoch isn't over/, 'the next epoch waits');
  const r1 = await ask(); money('a request');
  over = { secret: bytes() }; await fails(call('answerAlone', [r1], house), /not this seat/, "only the house answers"); over = {};
  over = { subkey: bytes() }; await fails(call('answerAlone', [r1], house), /not that subkey/, 'and only with its sealed subkey'); over = {};
  await fails(call('answer', [r1, 1n], house), /uses answerAlone/, 'the house alone answers in one transaction');
  await fails(call('valueFor', [r1]), /no value yet/, 'no value before the answer');
  const v1 = await call('answerAlone', [r1], house);
  ok(hex(v1) === hex(expected(e1, r1)) && hex(await call('valueFor', [r1])) === hex(v1), "the house's value is the one its subkey fixes");
  await fails(call('answerAlone', [r1], house), /already answered/, 'a request is answered once');
  await fails(call('settle', [r1]), /has not passed/, 'settling waits for the deadline');
  now += Number(ANSWER);
  over = { quotient: 1n }; await fails(call('settle', [r1]), /shared equally/, 'the fee is shared honestly'); over = {};
  await call('settle', [r1]); money('settling');
  await call('claim', [], house); money('claiming');
  ok(paid(house.payout) === FEE, 'the house is paid the fee');
  await fails(call('claim', [], house), /nothing to claim/, 'once');

  // the house misses one: void, refunded, bond lost, and still the same value afterwards
  const r2 = await ask(), want2 = hex(expected(e1, r2));
  now += Number(ANSWER); await call('settle', [r2]); money('a void request');
  ok(paid(REFUND) === FEE && L().requests.lookup(r2).voided && L().bonds.lookup(house.id).read() === 12n - MISS, 'a request nobody answered is refunded and costs the seat bond');
  ok(hex(await call('answerAlone', [r2], house)) === want2, 'answered late, it has the value it always had');
  await fails(call('settle', [r2]), /already settled/, 'and it is settled once');
  for (let k = 0; k < Number(MAXOPEN); k++) await ask();
  await fails(ask(), /too many requests/, 'only so many requests are open at once');
  now += Number(ANSWER);
  for (const [id, r] of L().requests) if (!r.settled) await call('settle', [id]);
  await fails((now += Number(EPOCH), call('openEpoch', [at()])), /stand it down first/, 'an operator that missed too many gets no seat');
  await call('standDown', [house.id, at()]); await register(house, 4n); money('the house comes back');
  await fails(call('standDown', [house.id, at()]), /fit to serve/, 'a fit operator is not stood down');

  // ---- others join, and the committee grows
  const a = await join('a');
  await fails(register(a), /already registered/, 'an operator registers once');
  await setUp(); ok(committee(L().current).n === 1n, 'with one other operator the house still serves alone');
  const sizes = [['b', 3n, 2n, 3n], ['c', 4n, 3n, 6n], ['d', 5n, 3n, 10n]];
  for (const [name, n, t, m] of sizes) {
    await join(name);
    now += Number(EPOCH);
    const e = await setUp(), c = committee(e);
    ok(c.n === n && c.t === t && c.m === m && c.houseSeat && seatOf(e, n) === house, `with ${name} it is ${t} of ${n}, the house in one seat`);
    const id = await ask(), want = hex(expected(e, id)), before = save();
    for (const js of combos(seats(e), Number(t))) { back(before); await answer(e, id, js); if (hex(await call('finalise', [id])) !== want) throw new Error(`FAILED: seats ${js} give another value`); }
    ok(true, `every ${t} of its ${n} seats give the same value`);
    let held = 0;
    for (const js of combos(seats(e), Number(t) - 1)) { back(before); await answer(e, id, js); await call('finalise', [id]).then(() => { throw new Error(`FAILED: seats ${js} finish a value alone`); }, (x) => { if (!/not every output/.test(String(x.message))) throw x; held++; }); }
    ok(held > 0, `no ${Number(t) - 1} of them can finish one`);
    back(before);
    const js = seats(e).slice(0, Number(t)), had = js.map((j) => (L().earned.member(seatOf(e, j).id) ? L().earned.lookup(seatOf(e, j).id) : 0n));
    await fails(call('answer', [id, 1n], seatOf(e, 2)), /not this seat/, 'a seat answers only for itself');
    await answer(e, id, js); await call('finalise', [id]);
    now += Number(ANSWER); await call('settle', [id]); money(`a request to ${t} of ${n}`);
    ok(js.every((j, k) => L().earned.lookup(seatOf(e, j).id) === had[k] + FEE / t), 'the seats that answered in time share the fee');
    ok(L().missed.lookup(F.seatKey(e, n)) === 1n, 'the silent one has a miss');
  }

  // ---- a bad part: complained about and shown; and one left unanswered
  now += Number(EPOCH);
  const e = await call('openEpoch', [at()]);
  for (const j of seats(e)) await call('deal', [e, u(j)], seatOf(e, j));
  await fails(call('deal', [e, 1n], seatOf(e, 1)), /has dealt/, 'a seat deals once');
  await fails(call('complain', [e, 0n, 3n, 4n], seatOf(e, 4)), /isn't the time/, 'complaints wait until dealing ends');
  await fails(register(operator('late')), /being set up/, 'nobody joins during a setup');
  now = Number(committee(e).dealUntil);
  await fails(call('complain', [e, 0n, 3n, 1n], seatOf(e, 1)), /only a subkey's holders/, "only a subkey's holders complain");
  await call('complain', [e, 0n, 3n, 4n], seatOf(e, 4));
  await call('complain', [e, 9n, 1n, 2n], seatOf(e, 2)); // seat 1 will not answer this
  now = Number(committee(e).complainUntil);
  await fails(call('revealPart', [e, 0n, 3n, bytes()]), /isn't the committed part/, 'a wrong part is refused');
  await call('revealPart', [e, 0n, 3n, part(seatOf(e, 3), e, 0n)]);
  await fails(call('seal', [e, 0n]), /isn't settled/, 'sealing waits until the setup is settled');
  now = Number(committee(e).settleUntil);
  ok(takesPart(e, 3) && !takesPart(e, 1), 'the seat that answered its complaint takes part, the other does not');
  over = { parts: [bytes(), bytes(), bytes()] }; await fails(call('seal', [e, 0n]), /not a holder's committed part/, 'a seal comes from the committed parts'); over = {};
  for (let s = 0; s < 9; s++) await call('seal', [e, u(s)]);
  await fails(call('begin', [e, at()]), /not every subkey/, 'a committee begins once every subkey is sealed');
  await call('seal', [e, 9n]);
  const bad = seatOf(e, 1), badBond = L().bonds.lookup(bad.id).read();
  await call('begin', [e, at()]); money('a setup with a seat left out');
  ok(L().bonds.lookup(bad.id).read() === badBond - SETUP, 'the seat left out pays for it');
  const id = await ask(), want = hex(expected(e, id));
  await fails(call('answer', [id, 1n], bad), /takes no part/, 'and cannot answer');
  await answer(e, id, [2, 3, 5]); ok(hex(await call('finalise', [id])) === want, 'the others carry on without it');
  now += Number(ANSWER); await call('settle', [id]);

  // ---- a failed setup
  now += Number(EPOCH);
  await fails(call('openEpoch', [at()]), /stand it down first/, 'the seat left out gets no other seat');
  await call('standDown', [bad.id, at()]);
  await fails(register(bad, 4n), /sits out/, 'it sits out before it can come back');
  const f = await call('openEpoch', [at()]);
  ok(committee(f).n === 4n, 'one fewer operator, one fewer seat');
  await call('deal', [f, 1n], seatOf(f, 1));
  await fails(call('fail', [f]), /hasn't run out/, 'a setup has its time');
  now = Number(committee(f).sealBy);
  await call('fail', [f]); money('a failed setup');
  ok(committee(f).phase === P.Phase.failed && L().current === e, 'it fails, and the last committee still serves');
  const late = await ask(); await answer(e, late, [2, 3, 4]); await call('finalise', [late]);
  now += Number(ANSWER); await call('settle', [late]);
  for (const j of [2, 3, 4]) { const o = seatOf(f, j); await call('standDown', [o.id, at()]); }
  now += Number(EPOCH);
  for (const o of everyone.values()) if (!L().operators.lookup(o.id).active) await register(o, 6n);
  money('everyone back');

  // ---- the house retires
  await join('x');
  ok(L().count === 5n, 'five independents');
  const g = await setUp();
  ok(committee(g).n === 5n && !committee(g).houseSeat && L().houseRetired && !L().houseActive, 'a committee with no house seat serves, and the house has retired');
  now += Number(EPOCH) + 1;
  const last = await ask(); await answer(g, last, [1, 3, 5]); ok(hex(await call('finalise', [last])) === hex(expected(g, last)), 'the network answers without it');
  now += Number(ANSWER); await call('settle', [last]); money('the last request');
  const leaver = seatOf(g, 1);
  await call('leave', [at()], leaver);
  await fails(call('withdraw', [1n], leaver), /one epoch length/, "a leaver's bond waits");
  now += Number(EPOCH);
  await fails(call('withdraw', [1n], leaver), /keeps its bond/, 'and waits for its committee to be replaced');
  const h = await setUp(); ok(committee(h).n === 4n && committee(h).t === 3n && !committee(h).houseSeat, 'with four left it is 3 of 4, without a house');
  now += 4 * Number(ANSWER);
  const all = L().bonds.lookup(leaver.id).read(), was = paid(leaver.payout);
  await call('withdraw', [all], leaver); money('a withdrawal');
  ok(paid(leaver.payout) === was + all * SLOT, 'then it is paid back in full');

  // ---- the house comes back as an ordinary operator, and there is no limit to how many join
  await fails(register(house), /already registered/, 'the retired house leaves before it can come back');
  await call('leave', [at()], house);
  ok(L().count === 4n && !L().placeOf.member(house.id), 'its leaving takes nobody else out of the turns');
  await fails(register(house), /sits out/, 'it sits out like anyone else');
  now += Number(EPOCH);
  const oldBond = L().bonds.lookup(house.id).read();
  await call('withdraw', [oldBond], house); money('the house takes its bond back');
  await register(house); money('the house registers as an ordinary operator');
  ok(L().count === 5n && L().placeOf.member(house.id) && L().houseRetired && !L().houseActive, 'the house comes back with a place in the turns and no seat of its own');
  for (let k = 0; k < 7; k++) await join(`more-${k}`);
  ok(L().count === 12n, 'twelve operators, none invited');
  const served = new Set(), houseSeats = [];
  for (let k = 0; k < 5; k++) {
    now += Number(EPOCH);
    const q = await setUp();
    if (committee(q).houseSeat || committee(q).n !== 5n) throw new Error('FAILED: a reserved seat came back');
    if (new Set(seats(q).map((j) => seatOf(q, j).name)).size !== 5) throw new Error('FAILED: an operator has two seats');
    for (const j of seats(q)) { served.add(seatOf(q, j).name); if (seatOf(q, j) === house) houseSeats.push([q, j]); }
    const id = await ask(), want = hex(expected(q, id));
    await answer(q, id, seats(q)); if (hex(await call('finalise', [id])) !== want) throw new Error('FAILED: another value');
    now += Number(ANSWER); await call('settle', [id]);
  }
  ok(served.size === 12, 'within five committees every operator has had a seat');
  ok(houseSeats.length > 0 && houseSeats.length < 5, 'the house among them, in its turn');
  money('the turns');
  // Everyone but two goes: no committee can form, and newcomers bring the network back.
  now += Number(EPOCH);
  const all12 = [...everyone.values()].filter((o) => L().operators.member(o.id) && L().operators.lookup(o.id).active);
  for (const o of all12.slice(0, all12.length - 2)) await call('leave', [at()], o);
  await fails(call('openEpoch', [at()]), /too few operators/, 'two operators are too few without a house');
  const keep = await ask(); await answer(L().current, keep, [1, 2, 3]);
  ok(hex(await call('finalise', [keep])) === hex(expected(L().current, keep)), 'the last committee still answers');
  now += Number(ANSWER); await call('settle', [keep]);
  await join('newcomer');
  const w = await setUp(); ok(committee(w).n === 3n && committee(w).t === 2n && !committee(w).houseSeat, 'one newcomer makes it 2 of 3 and the network carries on');
  money('the network comes back');
  console.log(`${checks} checks passed`);
} catch (e) { console.error(`after ${checks} checks: ${e?.stack ?? e}`); process.exit(1); }
