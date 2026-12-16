// One group's view of the threshold network's ledger.
//
// The contract keeps each group's state in maps keyed by group (currentOf, openedOf, previousOf,
// cursorOf, independentsOf, pendingOf, and the ring's links by ringKey(group, place)). inGroup(l, g)
// gives the ledger back with that group's values under the names a one-group contract had
// (current, opened, previous, cursor, independents, pending, and ringNext / ringPrev keyed by
// place), and everything else as it is. A ledger from a contract without groups is returned as
// it is.

/** Where group g's ring keeps its links at place p (ringKey in threshold-net.compact). */
export const ringKey = (g, p) => BigInt(g) * 4294967296n + BigInt(p);

const of = (m, g) => (m.member(g) ? m.lookup(g) : 0n);
/** A counter, as the ledger gives one: an object with read(). */
const counter = (m, g) => (m.member(g) ? m.lookup(g) : { read: () => 0n });

/** The ring's links of group g, keyed by place. */
const links = (m, g) => ({
  member: (p) => m.member(ringKey(g, p)),
  lookup: (p) => m.lookup(ringKey(g, p)),
});

// A view keeps the ledger it was made from here, so a view of a view is made from the ledger itself (otherwise the
// ring's links would be keyed by group twice).
const RAW = Symbol('the ledger itself');

/** Ledger `l` as group `g` sees it (group 1 if not given). `l` may itself be a view. */
export const inGroup = (v, g = 1n) => {
  if (!v || v.currentOf === undefined) return v;
  const l = v[RAW] ?? v;
  const gg = BigInt(g);
  const own = {
    group: gg,
    current: () => of(l.currentOf, gg),
    opened: () => of(l.openedOf, gg),
    previous: () => of(l.previousOf, gg),
    cursor: () => of(l.cursorOf, gg),
    independents: () => of(l.independentsOf, gg),
    pending: () => counter(l.pendingOf, gg),
    ringNext: () => links(l.ringNext, gg),
    ringPrev: () => links(l.ringPrev, gg),
  };
  return new Proxy(l, {
    get: (t, k) => (k === RAW ? t : Object.hasOwn(own, k) ? (typeof own[k] === 'function' ? own[k]() : own[k]) : Reflect.get(t, k)),
    has: (t, k) => Object.hasOwn(own, k) || Reflect.has(t, k),
  });
};

/** Whether ledger `l` is from a contract with groups. */
export const hasGroups = (l) => !!l && l.currentOf !== undefined;

/** The groups that haven't rejoined another, each as its own view (just `l` for a contract without groups). */
export const groupViews = (l) => {
  if (!hasGroups(l)) return [l];
  const out = [];
  for (let g = 1n; g <= l.groups; g++) if (!l.closed?.member(g)) out.push(inGroup(l, g));
  return out;
};

/** Operator `id`'s group (1 for a contract without groups, or one it doesn't know). */
export const groupOfOperator = (l, id) => (hasGroups(l) && l.operators.member(id) ? l.operators.lookup(id).group : 1n);

/** Ledger `l` as operator `id`'s own group sees it. */
export const inOwnGroup = (l, id) => inGroup(l, groupOfOperator(l, id));

/**
 * The group the contract puts a newly linked operator in, or a group's members when it rejoins another (pickGroup in
 * threshold-net.compact): the smallest live group that isn't splitting, the older on a tie, leaving out `skip`.
 * 0 if there is none; 1 for a contract without groups.
 */
export const pickGroupOf = (l, skip = 0n) => {
  if (!hasGroups(l)) return 1n;
  let best = 0n, bn = 0n;
  for (let g = 1n; g <= l.groups; g++) {
    if (g === BigInt(skip) || l.closed.member(g) || l.splitting.member(g)) continue;
    const n = l.independentsOf.lookup(g);
    if (best === 0n || n < bn) { best = g; bn = n; }
  }
  return best;
};

/** Group g's ring: its places in order. */
export const ringOf = (l, g = 1n) => {
  const v = inGroup(l, g), out = [];
  for (let k = v.ringNext.lookup(0n); k !== 0n; k = v.ringNext.lookup(k)) out.push(k);
  return out;
};

/** The place just before `place` in a ring holding `places` (0: none). */
export const priorAmong = (places, place) => { let best = 0n; for (const p of places) if (p < place && p > best) best = p; return best; };

/** The place just before `place` in group g's ring (the group a newly linked operator joins, if not given). */
export const priorIn = (l, place, g = pickGroupOf(l)) => priorAmong(hasGroups(l) ? ringOf(l, g) : [...l.ringOp].map(([p]) => p), place);

/**
 * What `finishSplit` is given for group g, splitting with value `value` (undefined if its request went void): the
 * rank and place of the last member to go, so that half the ring, rounded down, goes: the smallest
 * rankOf(value, place) (splitRankOf in the contract), ties by place. [0, 0] for the fallback.
 */
export const splitCut = (l, g, value, rankOf) => {
  if (value === undefined) return { rank: 0n, place: 0n, goers: ringOf(l, g).filter((_, k) => k % 2 === 1) };
  const ranked = ringOf(l, g).map((p) => ({ p, r: rankOf(value, p) })).sort((a, b) => (a.r === b.r ? (a.p < b.p ? -1 : 1) : a.r < b.r ? -1 : 1));
  const k = Math.floor(ranked.length / 2);
  const cut = ranked[k - 1];
  return { rank: cut.r, place: cut.p, goers: ranked.slice(0, k).map((x) => x.p).sort((a, b) => (a < b ? -1 : 1)) };
};

/** What `rejoin` is given to move group g's members into group h: for each member in order, the place before it in h's ring as it then stands; zeros after. */
export const rejoinPriors = (l, g, h) => {
  const into = ringOf(l, h);
  const priors = ringOf(l, g).map((p) => { const b = priorAmong(into, p); into.push(p); return b; });
  return [...priors, 0n, 0n, 0n].slice(0, 3);
};

/**
 * The arguments for `request` and `openEpoch` on whichever contract this ledger is from: contracts deployed before
 * groups (the Preview networks of 15 Dec 2026 and before) take no group; from 16 Dec `request` names the group (step
 * 1), and `openEpoch` too once groups keep their own epochs (step 2).
 */
export const requestArgs = (l, group, ...rest) => (l.groups !== undefined ? [BigInt(group), ...rest] : rest);
export const openEpochArgs = (l, group, now) => (hasGroups(l) ? [BigInt(group), now] : [now]);
