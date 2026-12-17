// Checks for record-core.mjs, on a ledger made up here: node network/threshold/ops/record.check.mjs
import assert from 'node:assert/strict';
import { recordText, trackRecord } from './record-core.mjs';

// A stand-in for the compiled ledger's maps: member, lookup and iteration.
const map = (entries = []) => {
  const m = new Map(entries.map(([k, v]) => [String(k), [k, v]]));
  return { member: (k) => m.has(String(k)), lookup: (k) => m.get(String(k))[1], [Symbol.iterator]: () => [...m.values()][Symbol.iterator]() };
};
const counter = (n) => ({ read: () => BigInt(n) });
const id = (c) => new Uint8Array(32).fill(c);
const hx = (b) => Buffer.from(b).toString('hex');
const keys = { seatKey: (e, p) => `seat:${e}:${p}`, shareKey: (k, p) => `share:${k}:${p}` };

// Two house operators (A, B), two independents (C on pool place 3, D on place 5; D has left).
const A = id(1), B = id(2), C = id(3), D = id(4);
const op = (house, active, leftTime = 0n) => ({ house, active, leftTime });
const l = {
  current: 2n,
  opened: 3n,
  forfeited: 2n,
  operators: map([[A, op(true, true)], [B, op(true, true)], [C, op(false, true)], [D, op(false, false, 5000n)]]),
  bonds: map([[A, counter(12)], [B, counter(12)], [C, counter(10)], [D, counter(12)]]),
  earned: map([[C, 80000n]]),
  poolOf: map([[C, 'pool-c'], [D, 'pool-d']]),
  listed: map([['pool-c', 3n], ['pool-d', 5n]]),
  committees: map([
    [1n, { n: 1n, t: 1n, indepSeats: 0n, phase: 2n, seated: 1n, dealt: 1n, dealBy: 100n, since: 200n }],
    [2n, { n: 4n, t: 3n, indepSeats: 2n, phase: 2n, seated: 4n, dealt: 4n, dealBy: 1000n, since: 2000n }],
    [3n, { n: 4n, t: 3n, indepSeats: 2n, phase: 1n, seated: 4n, dealt: 2n, dealBy: 99_999n, since: 0n }],
  ]),
  // epoch 1: A alone. epoch 2: C, D, A, B. epoch 3 (dealing): C, A, B, D; C and A have dealt.
  members: map([
    ['seat:1:1', A],
    ['seat:2:1', C], ['seat:2:2', D], ['seat:2:3', A], ['seat:2:4', B],
    ['seat:3:1', C], ['seat:3:2', A], ['seat:3:3', B], ['seat:3:4', D],
  ]),
  finished: map([['seat:1:1', true], ['seat:2:1', true], ['seat:2:2', true], ['seat:2:3', true], ['seat:2:4', true], ['seat:3:1', true], ['seat:3:2', true]]),
  missed: map([['seat:2:2', 2n]]),
  excused: map([['seat:2:2', 2n]]),
  // Request 0 (epoch 1): A on time. Request 1 (epoch 2, deadline passed): C on time, A on time, B late, D missing.
  // Request 2 (epoch 2, deadline not yet): C on time; the others still open.
  requests: map([
    ['r0', { epoch: 1n, number: 0n, deadline: 300n, status: 1n, voided: false }],
    ['r1', { epoch: 2n, number: 1n, deadline: 3000n, status: 1n, voided: false }],
    ['r2', { epoch: 2n, number: 2n, deadline: 9000n, status: 0n, voided: false }],
  ]),
  shares: map([['share:0:1', 1], ['share:1:1', 1], ['share:1:3', 1], ['share:1:4', 1], ['share:2:1', 1]]),
  timelyShares: map([['share:0:1', true], ['share:1:1', true], ['share:1:3', true], ['share:2:1', true]]),
};

const rec = trackRecord(l, keys, 5000);
const byId = (b) => rec.operators.find((o) => o.id === hx(b));

assert.deepEqual({ made: rec.requests.made, fulfilled: rec.requests.fulfilled, voided: rec.requests.voided }, { made: 3, fulfilled: 2, voided: 0 });
assert.equal(rec.serving, 2);
assert.equal(rec.forfeitedSlots, 2);
assert.deepEqual(rec.epochs.map((e) => `${e.epoch}:${e.t}/${e.n}:${e.phase}`), ['1:1/1:serving', '2:3/4:serving', '3:3/4:dealing']);

// A: house, seated in all three epochs, answered both requests due on time; one still open.
assert.deepEqual(byId(A).requests, { asked: 3, onTime: 2, late: 0, missing: 0, open: 1 });
assert.equal(byId(A).seats.length, 3);
assert.equal(byId(A).onTimeRate, 1);
// B: one late answer, one open.
assert.deepEqual(byId(B).requests, { asked: 2, onTime: 0, late: 1, missing: 0, open: 1 });
assert.equal(byId(B).onTimeRate, 0);
// C: independent on pool place 3, two on time, its earnings and bond as on chain.
assert.equal(byId(C).pool, 3);
assert.deepEqual(byId(C).requests, { asked: 2, onTime: 2, late: 0, missing: 0, open: 0 });
assert.equal(byId(C).earned, '80000');
assert.equal(byId(C).bond, 10);
// D: left, missed request 1 (past its deadline) and request 2 is still open; 2 missed answering times; stood down once.
assert.equal(byId(D).active, false);
assert.equal(byId(D).leftTime, 5000);
assert.deepEqual(byId(D).requests, { asked: 2, onTime: 0, late: 0, missing: 1, open: 1 });
assert.equal(byId(D).missedTimes, 2);
assert.equal(byId(D).standDowns, 1);
// Epoch 3 is still dealing before its deadline: its unfinished dealers aren't counted against them yet.
assert.equal(byId(D).ceremonies.unfinished, 0);
assert.equal(byId(B).ceremonies.unfinished, 0);
assert.equal(byId(A).ceremonies.finished, 3);
// Past the deadline, they are.
const later = trackRecord(l, keys, 100_000);
assert.equal(later.operators.find((o) => o.id === hx(B)).ceremonies.unfinished, 1);
// Independents are listed first, the most reliable first.
assert.deepEqual(rec.operators.map((o) => o.id.slice(0, 2)), ['03', '04', '01', '02']);
// The text has one line per operator and per epoch.
const text = recordText(rec);
assert.match(text, /3 requests \(2 with a value, 0 void\)/);
assert.match(text, /pool place 3/);
assert.equal(text.split('\n').filter((x) => /^\s+[123]  \d of \d/.test(x)).length, 3);
// Each request is listed with its epoch, its state and how many seats answered.
assert.deepEqual(rec.requests.list.map((q) => `${q.number}:${q.epoch}:${q.state}:${q.answers}/${q.seats}`), ['0:1:value:1/1', '1:2:value:3/4', '2:2:open:1/4']);
assert.match(text, /epoch 2 serving/);
assert.match(text, /\n +2 +2 +open +1 of 4/);
assert.equal(rec.groups, null);
console.log(text);

// ---- with groups: the same ledger, as a contract with two groups would hold it
const gmap = (f) => map([[1n, f(1n)], [2n, f(2n)]]);
const lg = {
  ...l,
  currentOf: gmap((x) => (x === 1n ? 2n : 3n)), openedOf: gmap((x) => (x === 1n ? 2n : 3n)), previousOf: gmap(() => 0n), cursorOf: gmap(() => 0n),
  independentsOf: gmap((x) => (x === 1n ? 1n : 1n)), pendingOf: gmap(() => counter(0)), ringNext: map(), ringPrev: map(),
  groups: 2n, liveGroups: 2n, closed: map(), splitting: map(), epochs: 3n,
  operators: map([[A, { ...op(true, true), group: 1n }], [B, { ...op(true, true), group: 1n }], [C, { ...op(false, true), group: 1n }], [D, { ...op(false, false, 5000n), group: 2n }]]),
  committees: map([...l.committees].map(([e, c]) => [e, { ...c, group: e === 3n ? 2n : 1n }])),
  requests: map([...l.requests].map(([k, q]) => [k, { ...q, group: 1n }])),
};
const rg = trackRecord(lg, keys, 5000);
assert.deepEqual(rg.groups, [{ group: 1, serving: 2, opened: 2, independents: 1, splitting: false }, { group: 2, serving: 3, opened: 3, independents: 1, splitting: false }]);
assert.deepEqual(rg.epochs.map((e) => e.group), [1, 1, 2]);
assert.equal(rg.operators.find((o) => o.id === hx(D)).group, 2);
const tg = recordText(rg);
assert.match(tg, /group 1: epoch 2 serving, 1 in its ring; group 2: epoch 3 serving, 1 in its ring/);
assert.match(tg, /operator {7}kind {10}group  status/);
assert.match(tg, /request  group  epoch  state/);
console.log('\n' + tg);
console.log('\nall track-record checks passed');
