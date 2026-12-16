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

/** Ledger `l` as group `g` sees it (group 1 if not given). */
export const inGroup = (l, g = 1n) => {
  if (!l || l.currentOf === undefined) return l;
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
    get: (t, k) => (Object.hasOwn(own, k) ? (typeof own[k] === 'function' ? own[k]() : own[k]) : Reflect.get(t, k)),
    has: (t, k) => Object.hasOwn(own, k) || Reflect.has(t, k),
  });
};
