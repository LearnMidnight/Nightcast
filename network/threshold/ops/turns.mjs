// Taking turns, so operators don't send calls that refuse each other.
//
// Seen on the VM's team, 28 to 29 Nov 2026 (epoch 8's ceremony): with all five dealing at once, about a dozen calls
// were recorded on chain as FailFallible, because another call had changed what they read by the time they landed.
// A FailFallible call still pays its fee (about 0.6 DUST) and costs a proof and a resend. The same happened when
// every keeper sent the same seat or finish.
//
// - Dealing: positions deal one after another. Position d starts when positions 1 to d-1 have finished dealing, or
//   at its turn's latest time, (d-1) slots after dealing began, so a dealer that is slow or silent holds nobody up
//   for long. A slot is 10 minutes, or less when the ceremony is short.
// - Keeper duties: each one has an order of operators, from a hash of the duty and each operator's id, so it is
//   spread across them and every operator works out the same order from the chain alone. The first acts at once;
//   each one after it waits a slot more (5 minutes, from when it first saw the duty), so it acts only if those before
//   it didn't.
//
// No imports but node's own: checked with plain node (turns.check.mjs).
import { createHash } from 'node:crypto';

/** The longest slot a dealer waits for each position before it (seconds). */
export const DEAL_SLOT = 600n;
/**
 * How long each keeper waits for each keeper before it in a duty's order (milliseconds): longer than one try can take
 * (a proof, and the wallet library's 2 minutes of retrying a fee it can't date yet), so the next one doesn't send the
 * same call while the first is still trying (30 Nov 2026, epoch 10's finish: at 3 minutes, both landed).
 */
export const KEEPER_SLOT_MS = 300_000;

/** One dealer's slot: 10 minutes, or less so that every dealer's latest start is in the first half of the ceremony. */
export const dealSlot = (ceremonySecs, n) => {
  const fit = BigInt(ceremonySecs) / (2n * BigInt(Math.max(1, n)));
  return fit < DEAL_SLOT ? (fit > 60n ? fit : 60n) : DEAL_SLOT;
};

/**
 * Whether position `d` may deal now. `finished(p)` says whether position p has finished dealing; `dealStart` is when
 * dealing began (the last seat taken), in the same seconds as `now`. Returns { go, latest }: `latest` is when its turn
 * comes even if those before it haven't finished.
 */
export const dealTurn = ({ d, n, now, dealStart, ceremonySecs, finished }) => {
  const latest = BigInt(dealStart) + BigInt(d - 1) * dealSlot(ceremonySecs, n);
  let before = true;
  for (let p = 1; p < d; p++) if (!finished(p)) { before = false; break; }
  return { go: before || BigInt(now) >= latest, latest };
};

/** Where `me` comes in the order for keeper duty `turnKey`, among the active operators' ids (hex strings): 0 is first. */
export const keeperRank = (turnKey, me, ids) => {
  const score = (id) => createHash('sha256').update(`${turnKey}\n${id}`).digest('hex');
  const order = [...new Set(ids)].sort((a, b) => (score(a) < score(b) ? -1 : score(a) > score(b) ? 1 : a < b ? -1 : 1));
  const at = order.indexOf(me);
  return at < 0 ? order.length : at; // not among them (just registered, say): after all of them
};

/**
 * Remembers when this process first saw each keeper duty, and says whether its turn has come: rank 0 at once, rank r
 * r slots after it was first seen. Duties no longer offered are forgotten.
 */
export const keeperClock = (slotMs = KEEPER_SLOT_MS, now = () => Date.now()) => {
  const seen = new Map();
  return {
    /** Record the turn keys offered now (forgetting the rest). */
    offered(keys) {
      const t = now(), keep = new Set(keys);
      for (const k of keep) if (!seen.has(k)) seen.set(k, t);
      for (const k of [...seen.keys()]) if (!keep.has(k)) seen.delete(k);
    },
    /** When rank `rank` may act on `key` (ms since the epoch); now if it was never offered. */
    when(key, rank) {
      return (seen.get(key) ?? now()) + rank * slotMs;
    },
  };
};
