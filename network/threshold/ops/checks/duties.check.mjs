// Checks duties.mjs's turns against a made-up ledger:
//   node --import ./network/threshold/ops/checks/register.mjs network/threshold/ops/checks/duties.check.mjs
import assert from 'node:assert/strict';
const { duties, committeeFor } = await import('../duties.mjs');
const M = (entries = []) => { const m = new Map(entries); return Object.assign(m, { member: (k) => m.has(k), lookup: (k) => m.get(k) }); };
const S = (keys = []) => M(keys.map((k) => [k, true]));
const ids = ['aa', 'bb', 'cc', 'dd', 'ee'];
const now = 1_000_000n, ceremony = 18_000n;
const base = (over = {}) => ({
  operators: M(ids.map((id) => [id, { active: true }])),
  committees: M([[8n, { phase: 1, n: 5n, t: 3n, dealBy: now + ceremony - 30n, dealt: 0n, seated: 5n }]]),
  positions: new Map(ids.map((id, i) => [`8:${id}`, i + 1])),
  requests: M(), shares: S(), committed: S(), parcels: S(), finished: S(), earned: M(), bonds: M(ids.map((id) => [id, { read: () => 12n }])), opened: 8n, current: 7n,
  ceremonySecs: ceremony, epochSecs: 36_000n, independents: 1n, houseActive: 4n, minBondSlots: 10n, ...over,
});
// position 1 deals at once; position 3 waits (30 s into dealing) and says so
let o = duties(base(), { id: 'aa', now });
assert.equal(o[0]?.circuit, 'dealCommit'); assert.equal(o.waiting, undefined);
o = duties(base(), { id: 'cc', now });
assert.ok(!o.some((x) => x.circuit?.startsWith('deal'))); assert.match(o.waiting.what, /position 3\): after positions 1 to 2/);
// once 1 and 2 have finished, position 3 deals
o = duties(base({ finished: S(['8:1', '8:2']) }), { id: 'cc', now });
assert.equal(o[0].circuit, 'dealCommit');
// or at its latest time (dealing began 30 s ago; position 3's latest is 2 slots = 1200 s after that)
o = duties(base(), { id: 'cc', now: now + 1_170n });
assert.equal(o[0].circuit, 'dealCommit');
o = duties(base(), { id: 'cc', now: now + 1_169n });
assert.ok(!o.some((x) => x.circuit === 'dealCommit'));
// a dealer that has finished doesn't say it waits
o = duties(base({ finished: S(['8:3']) }), { id: 'cc', now });
assert.equal(o.waiting, undefined);
// keeper duties: seating carries one turn key for the whole ceremony, and every operator gets a different rank
const seating = { committees: M([[8n, { phase: 0, n: 5n, t: 3n, dealBy: now + ceremony, dealt: 0n, seated: 2n }]]) };
const ranks = ids.map((id) => duties(base(seating), { id, now }).find((x) => x.circuit === 'seat'));
assert.ok(ranks.every((x) => x.turnKey === 'seat:8'));
assert.deepEqual(ranks.map((x) => x.rank).sort(), [0, 1, 2, 3, 4]);
// finish after the last dealer: everyone sees it, one goes first
const fin = ids.map((id) => duties(base({ committees: M([[8n, { phase: 1, n: 5n, t: 3n, dealBy: now + 100_000n, dealt: 5n, seated: 5n }]]) , finished: S(['8:1','8:2','8:3','8:4','8:5']) }), { id, now }).find((x) => x.circuit === 'finish'));
assert.deepEqual(fin.map((x) => x.rank).sort(), [0, 1, 2, 3, 4]);
// the sizes openEpoch picks, before and after the house retires (as net-check.mjs checks on the contract)
const size = (i, h, r) => { const c = committeeFor(i, h, r); return c ? `${c.t}/${c.n}` : '-'; };
assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => size(i, 4, false)), ['1/1', '3/5', '3/5', '3/5', '4/7', '4/7', '4/7', '4/7', '4/7']);
assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => size(i, 4, true)), ['-', '-', '-', '2/3', '3/4', '3/5', '4/6', '4/7', '4/7']);
assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => size(i, 0, true)), ['-', '-', '-', '2/3', '3/4', '3/5', '4/6', '4/7', '4/7']);
// and no epoch to open once retired with too few independents, whatever the house's count says
assert.ok(!duties(base({ committees: M([[8n, { phase: 3, n: 5n, t: 3n, dealBy: now - 1n, dealt: 1n, seated: 5n }]]), houseRetired: true, independents: 2n }), { id: 'aa', now }).some((x) => x.circuit === 'openEpoch'));
assert.ok(duties(base({ committees: M([[8n, { phase: 3, n: 5n, t: 3n, dealBy: now - 1n, dealt: 1n, seated: 5n }]]), houseRetired: true, independents: 3n }), { id: 'aa', now }).some((x) => x.circuit === 'openEpoch'));

// ---- groups: a made-up ledger with groups (docs/GROUPS.md)
const { ringKey, splitCut } = await import('../group-view.mjs');
const grouped = (rings, over = {}) => {
  const gs = Object.keys(rings).map(BigInt);
  const ringNext = M(), ringPrev = M(), ringOp = M(), operators = M(), bonds = M();
  for (const g of gs) {
    const ps = rings[g].map(BigInt);
    [0n, ...ps].forEach((p, k, a) => { ringNext.set(ringKey(g, p), a[k + 1] ?? 0n); ringPrev.set(ringKey(g, a[k + 1] ?? 0n), p); });
    for (const p of ps) { const id = `op${p}`; ringOp.set(p, id); operators.set(id, { active: true, group: g }); bonds.set(id, { read: () => 12n }); }
  }
  const per = (f) => M(gs.map((g) => [g, f(g)]));
  return {
    operators, bonds, ringNext, ringPrev, ringOp, positions: new Map(), requests: M(), shares: S(), committed: S(), parcels: S(), finished: S(), earned: M(),
    committees: M([[8n, { phase: 2, n: 7n, t: 4n, since: now - 40_000n, group: 1n }], [9n, { phase: 2, n: 4n, t: 3n, since: now - 40_000n, group: 2n }]]),
    groups: BigInt(gs.length), liveGroups: BigInt(gs.length), closed: M(), splitting: M(), splits: 0n, epochs: 9n,
    currentOf: per((g) => (g === 1n ? 8n : 9n)), openedOf: per((g) => (g === 1n ? 8n : 9n)), previousOf: per(() => 0n), cursorOf: per(() => 0n), pendingOf: per(() => ({ read: () => 0n })),
    independentsOf: per((g) => BigInt(rings[g].length)), bigRun: per(() => 2n), needRun: per(() => 2n),
    ceremonySecs: ceremony, epochSecs: 36_000n, houseActive: 0n, houseRetired: true, minBondSlots: 10n, ...over,
  };
};
const keeperOf = (l) => duties(l, { id: 'aa', now }).filter((x) => x.keeper).map((x) => `${x.circuit}:${x.group ?? ''}`).sort().join(' ');
// one group of eight that has waited its two epochs: split it, rather than open its next epoch
assert.equal(keeperOf(grouped({ 1: [3, 4, 6, 7, 8, 9, 10, 12] })), 'split:1');
// one epoch short: open the next epoch instead
assert.equal(keeperOf(grouped({ 1: [3, 4, 6, 7, 8, 9, 10, 12] }, { bigRun: M([[1n, 1n]]) })), 'openEpoch:1');
// splitting: once the request is settled with a value, finish it with the cut that sends the smallest half
{
  const l = grouped({ 1: [3, 4, 6, 7, 8, 9, 10, 12] }, { splitting: M([[1n, 'r1']]), requests: M([['r1', { epoch: 8n, number: 5n, status: 1, settled: true, voided: false, output: 42n, deadline: now - 1000n }]]) });
  const f = duties(l, { id: 'aa', now }).find((x) => x.circuit === 'finishSplit');
  const cut = splitCut(l, 1n, 42n, (v, p) => (BigInt(v) * 7919n + BigInt(p) * 104729n) % 1000n);
  assert.ok(f && f.group === 1n && f.cutRank === cut.rank && f.cutPlace === cut.place && cut.goers.length === 4);
  assert.ok(!duties(l, { id: 'aa', now }).some((x) => x.circuit === 'openEpoch' || x.circuit === 'split'), 'a splitting group opens nothing and splits once');
  // not before its request is settled
  const early = grouped({ 1: [3, 4, 6, 7, 8, 9, 10, 12] }, { splitting: M([[1n, 'r1']]), requests: M([['r1', { epoch: 8n, number: 5n, status: 1, settled: false, voided: false, output: 42n, deadline: now + 100n }]]) });
  assert.ok(!duties(early, { id: 'aa', now }).some((x) => x.circuit === 'finishSplit'));
  // void: the fallback, every second place
  const v = grouped({ 1: [3, 4, 6, 7, 8, 9, 10, 12] }, { splitting: M([[1n, 'r1']]), requests: M([['r1', { epoch: 8n, number: 5n, status: 0, settled: true, voided: true, deadline: now - 1000n }]]) });
  const fv = duties(v, { id: 'aa', now }).find((x) => x.circuit === 'finishSplit');
  assert.ok(fv && fv.cutRank === 0n && fv.cutPlace === 0n && /places 4, 7, 9, 12/.test(fv.what));
}
// two groups, both between epochs: each opens its own next epoch, under its own key
assert.equal(keeperOf(grouped({ 1: [3, 6, 8, 10], 2: [4, 7, 9, 12] }, { bigRun: M([[1n, 0n], [2n, 0n]]) })), 'openEpoch:1 openEpoch:2');
// group 2 down to three: it rejoins group 1, its members going to their places in group 1's ring
{
  const l = grouped({ 1: [3, 6, 8, 10], 2: [4, 9, 12] }, { bigRun: M([[1n, 0n], [2n, 0n]]) });
  const r = duties(l, { id: 'aa', now }).find((x) => x.circuit === 'rejoin');
  assert.ok(r && r.group === 2n && r.into === 1n && r.priors.join(' ') === '3 8 10');
  assert.equal(keeperOf(l), 'openEpoch:1 rejoin:2');
}
console.log('duties with turns: all checks passed');
