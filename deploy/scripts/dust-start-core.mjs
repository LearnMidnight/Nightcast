// Where a chain's DUST event timeline reaches a protocol version (the wallet SDK's findDustTimelineStart, in
// wallet-sdk-dust-wallet's v2/Sync.js), as a plain search over one function: firstFrom(id) gives the first DUST
// event from id on (the timeline's first for null) as { id, version, maxId }, or undefined when there is none
// in time. Nothing here talks to an indexer, so it is checked without one (dust-start.check.mjs).
//
// It differs from the SDK's search in one way: when nothing answers from the newest id (the newest ledger event
// can be a zswap one, and the indexer then holds the subscription open and sends nothing), it steps back from
// there until a DUST event answers. The SDK's search gives up at that point, and a wallet then replays the whole
// DUST history.

/**
 * Narrows ids [low, high] down to where the timeline reaches `boundary`. Throughout: every event below `low`
 * is below the boundary, and `atHigh`, the first event from `high`, is not.
 */
const narrow = async (firstFrom, low, high, atHigh, boundary, say) => {
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const probed = await firstFrom(middle);
    if (!probed) throw new Error(`no DUST event answered from ${middle}, between two that did`);
    say(`  from ${middle}: event ${probed.id}, version ${probed.version}`);
    if (probed.version >= boundary) { high = middle; atHigh = probed; } else low = probed.id + 1;
  }
  return { cursor: BigInt(low - 1), version: atHigh.version };
};

/**
 * The start: { cursor, version }, the last event below `boundary` and the version of the first from it. Undefined
 * when there is nothing to find: no DUST event at all, a timeline that starts at or beyond the boundary, or one
 * that hasn't reached it.
 */
export const findStart = async (firstFrom, boundary, say = () => undefined) => {
  const first = await firstFrom(null);
  if (!first) { say('the indexer has no DUST event'); return undefined; }
  say(`the first DUST event: ${first.id}, version ${first.version}; the newest ledger event: ${first.maxId}`);
  let last, from = first.maxId;
  for (let back = 0; !last && from > first.id; back = back === 0 ? 1 : back * 2, from = first.maxId - back) {
    last = await firstFrom(from);
    if (!last) say(`  nothing answered from ${from}: stepping back`);
  }
  if (!last) { say('no later DUST event answered'); return undefined; }
  say(`the newest DUST event found: ${last.id}, version ${last.version}`);
  if (first.version >= boundary) { say('the timeline starts at or beyond the boundary: nothing to skip'); return undefined; }
  if (last.version < boundary) { say('the timeline has not reached the boundary'); return undefined; }
  return narrow(firstFrom, first.id + 1, last.id, last, boundary, say);
};
