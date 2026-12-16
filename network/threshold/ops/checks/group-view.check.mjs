// group-view.mjs on a made-up ledger with two groups: a view of a view is the same as a view of the ledger, which is
// what the tools get (ledgerOf gives group 1's view, and the duties and status make each group's from it).
//   node network/threshold/ops/checks/group-view.check.mjs
import assert from 'node:assert/strict';
import { groupViews, inGroup, pickGroupOf, priorIn, rejoinPriors, ringKey, ringOf, splitCut } from '../group-view.mjs';

const M = (e = []) => { const m = new Map(e); return { member: (k) => m.has(k), lookup: (k) => { if (!m.has(k)) throw new Error('expected a cell, received null'); return m.get(k); }, set: (k, v) => m.set(k, v), [Symbol.iterator]: () => m.entries() }; };
const rings = { 1: [3n, 6n, 8n, 10n], 2: [4n, 9n, 12n] };
const ringNext = M(), ringPrev = M(), ringOp = M(), operators = M();
for (const [g, ps] of Object.entries(rings)) {
  [0n, ...ps].forEach((p, k, a) => { ringNext.set(ringKey(g, p), a[k + 1] ?? 0n); ringPrev.set(ringKey(g, a[k + 1] ?? 0n), p); });
  for (const p of ps) { ringOp.set(p, `op${p}`); operators.set(`op${p}`, { active: true, group: BigInt(g) }); }
}
const per = (f) => M([[1n, f(1n)], [2n, f(2n)]]);
const raw = {
  ringNext, ringPrev, ringOp, operators, groups: 2n, liveGroups: 2n, closed: M(), splitting: M(),
  currentOf: per((g) => g + 7n), openedOf: per((g) => g + 7n), previousOf: per(() => 0n), cursorOf: per(() => 0n),
  independentsOf: per((g) => BigInt(rings[g].length)), pendingOf: per(() => ({ read: () => 0n })),
};
for (const l of [raw, inGroup(raw, 1n), inGroup(inGroup(raw, 2n), 1n)]) {
  assert.equal(ringOf(l, 1n).join(' '), '3 6 8 10');
  assert.equal(ringOf(l, 2n).join(' '), '4 9 12');
  assert.equal(inGroup(l, 2n).ringNext.lookup(0n), 4n);
  assert.equal(inGroup(l, 2n).current, 9n);
  assert.deepEqual(groupViews(l).map((v) => [v.group, v.independents]), [[1n, 4n], [2n, 3n]]);
  assert.equal(pickGroupOf(l), 2n);
  assert.equal(priorIn(l, 11n), 9n);
  assert.equal(rejoinPriors(l, 2n, 1n).join(' '), '3 8 10');
  assert.equal(splitCut(l, 1n, undefined).goers.join(' '), '6 10');
}
console.log('group-view: all checks passed');
