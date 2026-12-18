// Checks for dust-start-core.mjs on made-up timelines: node deploy/scripts/dust-start.check.mjs
import assert from 'node:assert/strict';
import { findStart } from './dust-start-core.mjs';

// A timeline: DUST events at some ids (zswap events hold the others), each with a version; maxId is the newest
// ledger event's id, DUST or not.
const timeline = (events, maxId) => {
  const sorted = [...events].sort((a, b) => a.id - b.id);
  let probes = 0;
  const firstFrom = async (id) => { probes++; const e = sorted.find((x) => x.id >= (id ?? 0)); return e ? { ...e, maxId } : undefined; };
  return { firstFrom, probes: () => probes };
};
const B = 2000000n;
const v8 = 1000000n, v9 = 2001100n;

// DUST events at every third id; ledger 9 from id 1,857,963: the last below is 1,857,960.
{
  const ev = [];
  for (let id = 0; id <= 2_405_700; id += 3) ev.push({ id, version: id >= 1_857_963 ? v9 : v8 });
  const t = timeline(ev, 2_405_700);
  const s = await findStart(t.firstFrom, B);
  assert.deepEqual(s, { cursor: 1_857_960n, version: v9 }); // the last DUST event below the boundary (the ids after it, up to the boundary, are zswap's)
  assert.ok(t.probes() < 40, `a halving search, not a walk (${t.probes()} probes)`);
}
// The same when the newest ledger events are zswap's: nothing answers from maxId, so it steps back.
{
  const ev = [{ id: 0, version: v8 }, { id: 5, version: v8 }, { id: 9, version: v9 }, { id: 12, version: v9 }];
  const said = [];
  const s = await findStart(timeline(ev, 40).firstFrom, B, (m) => said.push(m));
  assert.deepEqual(s, { cursor: 5n, version: v9 });
  assert.ok(said.some((m) => /stepping back/.test(m)));
}
// Adjacent ids: the cursor is the last event below the boundary.
{
  const ev = [0, 1, 2, 3, 4, 5].map((id) => ({ id, version: id >= 4 ? v9 : v8 }));
  assert.deepEqual(await findStart(timeline(ev, 5).firstFrom, B), { cursor: 3n, version: v9 });
}
// Nothing to find: no events; a chain born on ledger 9; one that hasn't reached it.
assert.equal(await findStart(timeline([], 0).firstFrom, B), undefined);
assert.equal(await findStart(timeline([{ id: 0, version: v9 }, { id: 4, version: v9 }], 4).firstFrom, B), undefined);
assert.equal(await findStart(timeline([{ id: 0, version: v8 }, { id: 4, version: v8 }], 4).firstFrom, B), undefined);
console.log('dust-start: all checks passed');
