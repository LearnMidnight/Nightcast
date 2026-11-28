// Checks for turns.mjs: node network/threshold/ops/turns.check.mjs
import assert from 'node:assert/strict';
import { DEAL_SLOT, dealSlot, dealTurn, keeperClock, keeperRank } from './turns.mjs';

// dealSlot: 10 minutes on Preprod's 5-hour ceremony; shorter for a short one, never under a minute.
assert.equal(dealSlot(18_000n, 5), DEAL_SLOT);
assert.equal(dealSlot(3_000n, 5), 300n);
assert.equal(dealSlot(600n, 7), 60n);
assert.equal(dealSlot(18_000n, 0), DEAL_SLOT);

// dealTurn: positions in order, or each at its latest time.
const start = 1_000_000n, ceremony = 18_000n;
const done = (set) => (p) => set.has(p);
const turn = (d, now, fin) => dealTurn({ d, n: 5, now, dealStart: start, ceremonySecs: ceremony, finished: done(new Set(fin)) });
assert.equal(turn(1, start, []).go, true); // the first deals at once
assert.equal(turn(2, start, []).go, false); // the second waits for the first
assert.equal(turn(2, start + 60n, [1]).go, true); // ... until it has finished
assert.equal(turn(3, start + 60n, [1]).go, false); // the third needs the first two
assert.equal(turn(3, start + 60n, [1, 2]).go, true);
assert.equal(turn(3, start + 60n, [2]).go, false);
assert.equal(turn(3, start + 1_200n, []).go, true); // or its latest time: two slots in
assert.equal(turn(3, start + 1_199n, []).go, false);
assert.equal(turn(5, start, []).latest, start + 2_400n);
assert.equal(turn(4, start + 30n, [1, 2, 3, 5]).go, true); // a later position finishing first doesn't matter

// keeperRank: everyone works out the same order; each id gets exactly one place.
const ids = ['aa', 'bb', 'cc', 'dd', 'ee'];
const ranks = ids.map((id) => keeperRank('seat:8', id, ids));
assert.deepEqual([...ranks].sort(), [0, 1, 2, 3, 4]);
assert.deepEqual(ids.map((id) => keeperRank('seat:8', id, [...ids].reverse())), ranks); // the order of the list doesn't matter
assert.equal(keeperRank('seat:8', 'ff', ids), 5); // not among them: last
// Different duties spread the first turn across operators.
const firsts = new Set();
for (let e = 1; e <= 40; e++) firsts.add(ids.find((id) => keeperRank(`open:${e}`, id, ids) === 0));
assert.ok(firsts.size >= 4, `the first turn should move around (${firsts.size})`);

// keeperClock: rank r acts r slots after the duty was first seen; forgotten when no longer offered.
let t = 0;
const k = keeperClock(180, () => t);
k.offered(['seat:8']);
t = 50;
k.offered(['seat:8', 'finish:8']);
assert.equal(k.when('seat:8', 0), 0);
assert.equal(k.when('seat:8', 2), 360);
assert.equal(k.when('finish:8', 1), 230);
k.offered(['finish:8']);
t = 400;
k.offered(['seat:8', 'finish:8']); // offered again later: counts from now
assert.equal(k.when('seat:8', 1), 580);
assert.equal(k.when('never', 0), 400);

console.log('turns: all checks passed');
