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
console.log('duties with turns: all checks passed');
