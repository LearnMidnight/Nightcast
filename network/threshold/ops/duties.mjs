// What an operator should send next, worked out from the contract's ledger alone: so a process
// that stops and starts again picks up exactly where the chain is, and so this can be tested
// without a chain. Nothing here talks to the chain or holds a secret.
import { T, hex } from './common.mjs';
import { groupViews, hasGroups, pickGroupOf, rejoinPriors, splitCut } from './group-view.mjs';
import { cellKeyOf, positionOf, seatKeyOf, shareKeyOf } from './threshold.mjs';
import { dealTurn, keeperRank } from './turns.mjs';

/**
 * The committee the contract would open with i independents and h active house operators (see
 * openEpoch in threshold-net.compact), or undefined when it would open none. Once the house has
 * retired (`retired`), the house counts for nothing: 2 of 3, 3 of 4 or 3 of 5 from the
 * independents alone, and as before from six.
 */
export const committeeFor = (i, h, retired = false) => {
  if (retired) h = 0;
  if (retired && i >= 3 && i <= 5) return { n: i, t: i === 3 ? 2 : 3 };
  const mine7 = Math.min(i, 7), mine3 = Math.min(i, 3);
  const house7 = Math.min(h, 7 - mine7), house5 = Math.min(h, 5 - mine3);
  if (i >= 4 && mine7 + house7 >= 6) return { n: mine7 + house7, t: 4 };
  if (i >= 1 && i <= 3 && mine3 + house5 >= 4) return { n: mine3 + house5, t: 3 };
  if (i <= 2 && h >= 1) return { n: 1, t: 1 };
  return undefined;
};

/** How long before a deadline a call is still worth sending: its proof and its landing take a minute or two. */
export const MARGIN = 120n;

/**
 * Everything this operator could send now, most urgent first. Each is { key, what, circuit, keeper, ... }:
 * `key` names it (for backing off one that failed), `keeper` is true for the duties anyone may do; those also carry
 * `turnKey` and `rank`, this operator's place in the order the operators take that duty in (turns.mjs).
 *
 * Dealing goes by turns too: a dealer whose turn hasn't come has no deal duty, and the list's `waiting` says why.
 *
 * Its own duties: answer a request for one of its seats (paid if before the deadline; after it, still
 * useful while the request has no value yet), deal in a ceremony it is seated in, claim what it has
 * earned. Keeper duties: finish a ceremony, fill a seat, finalise a request with enough answers,
 * settle one past its deadline, open the next epoch, stand down an operator below the minimum bond;
 * and with groups (docs/GROUPS.md): split a group that has waited its epochs at eight or more,
 * finish a split once its request is settled, and rejoin a group below four into another. The
 * keeper does these for every group, whichever group its operator is in.
 */
export const duties = (l, { id, now, claimAt = 1_000_000n, keeper = true }) => {
  const out = [];
  const mine = hex(id);
  const registered = l.operators.member(id);
  const seatOf = new Map(); // epoch -> this operator's position (0: none)
  const positionIn = (e) => { if (!seatOf.has(e)) seatOf.set(e, l.committees.member(e) ? positionOf(l, e, id) : 0); return seatOf.get(e); };
  const servedBy = (e) => { const p = l.committees.member(e) ? l.committees.lookup(e).phase : undefined; return p === T.Phase.serving; };

  // ---- its own: answers first, they have deadlines measured in minutes
  for (const [rid, q] of l.requests) {
    const i = positionIn(q.epoch);
    if (!i || l.shares.member(shareKeyOf(q.number, i))) continue;
    // A committee is "serving" once its ceremony ended well, and stays so after the next one takes over.
    if (!servedBy(q.epoch)) continue;
    const inTime = q.deadline > now + MARGIN;
    if (inTime || q.status === T.Status.pending) out.push({ key: `answer:${hex(rid)}`, what: `answer request ${q.number} (position ${i} of epoch ${q.epoch})${inTime ? '' : ', late: it still helps the value be worked out'}`, circuit: 'answer', rid, epoch: q.epoch, position: i, urgent: inTime });
  }
  // Late answers after the timely ones.
  out.sort((a, b) => Number(b.urgent) - Number(a.urgent));

  // ---- its own: dealing in a group's newest ceremony
  const views = groupViews(l);
  for (const v of views) {
    if (v.opened === 0n) continue;
    const e = v.opened;
    const c = l.committees.lookup(e);
    const d = positionIn(e);
    // Dealing began when the last seat was taken, which set dealBy a ceremony length on.
    const turn = d && c.phase === T.Phase.dealing ? dealTurn({ d, n: Number(c.n), now, dealStart: c.dealBy - l.ceremonySecs, ceremonySecs: l.ceremonySecs, finished: (p) => l.finished.member(seatKeyOf(e, p)) }) : undefined;
    if (turn && !turn.go && !l.finished.member(seatKeyOf(e, d))) out.waiting = { key: `deal:${e}`, what: `waiting its turn to deal in epoch ${e} (position ${d}): after positions 1 to ${d - 1} have dealt`, latest: turn.latest };
    if (turn?.go && c.dealBy > now + MARGIN) {
      if (!l.committed.member(seatKeyOf(e, d))) out.push({ key: `deal:${e}:commit`, what: `dealCommit (position ${d} of epoch ${e})`, circuit: 'dealCommit', epoch: e, position: d, t: Number(c.t) });
      else {
        for (let i = 1; i <= Number(c.n); i++) {
          if (l.parcels.member(cellKeyOf(e, d, i))) continue;
          out.push({ key: `deal:${e}:${i}`, what: `dealShare to position ${i} (position ${d} of epoch ${e})`, circuit: 'dealShare', epoch: e, position: d, to: i, t: Number(c.t) });
          break; // one at a time: the next is worked out again from the chain
        }
      }
    }
  }

  // ---- its own: collect what it has earned
  const owed = registered && l.earned.member(id) ? l.earned.lookup(id) : 0n;
  if (owed > 0n && owed >= claimAt) out.push({ key: 'claim', what: 'claim what it has earned', circuit: 'claim', amount: owed });

  if (!keeper) return out;
  const keeperFrom = out.length;

  // ---- keeper: each group's ceremony
  for (const v of views) {
    if (!(v.opened > 0n && v.opened !== v.current)) continue;
    const e = v.opened;
    const c = l.committees.lookup(e);
    if (c.phase === T.Phase.dealing && c.dealt === c.n) out.push({ key: `finish:${e}`, what: `finish epoch ${e}'s ceremony (every dealer has finished)`, circuit: 'finish', keeper: true, epoch: e });
    else if ((c.phase === T.Phase.dealing || c.phase === T.Phase.seating) && now >= c.dealBy + 60n) out.push({ key: `finish:${e}`, what: `finish epoch ${e}'s ceremony (its deadline has passed)`, circuit: 'finish', keeper: true, epoch: e });
    else if (c.phase === T.Phase.seating && c.dealBy > now + MARGIN) out.push({ key: `seat:${e}:${c.seated + 1n}`, what: `seat ${c.seated + 1n} of ${c.n} in epoch ${e}`, circuit: 'seat', keeper: true, epoch: e });
  }

  // ---- keeper: requests
  for (const [rid, q] of l.requests) {
    const c = l.committees.member(q.epoch) ? l.committees.lookup(q.epoch) : undefined;
    if (!c) continue;
    if (q.status === T.Status.pending) {
      const have = [];
      for (let i = 1; i <= Number(c.n); i++) if (l.shares.member(shareKeyOf(q.number, i))) have.push(i);
      if (have.length >= Number(c.t)) out.push({ key: `finalise:${hex(rid)}`, what: `finalise request ${q.number} (${have.length} answers in, ${c.t} needed)`, circuit: 'finalise', keeper: true, rid, positions: have.slice(0, Number(c.t)) });
    }
    if (!q.settled && now >= q.deadline + 60n) out.push({ key: `settle:${hex(rid)}`, what: `settle request ${q.number} (its deadline has passed)`, circuit: 'settle', keeper: true, rid });
  }

  // ---- keeper: each group's next epoch, split, finished split or rejoin
  const grouped = hasGroups(l);
  const several = grouped && l.liveGroups >= 2n;
  const seatingIn = (v) => v.opened !== v.current && l.committees.lookup(v.opened).phase === T.Phase.seating;
  const splittingIn = (v) => grouped && l.splitting.member(v.group);
  for (const v of views) {
    const g = v.group ?? 1n;
    const named = grouped ? `group ${g}'s ` : '';
    if (splittingIn(v)) {
      const r = l.requests.lookup(l.splitting.lookup(g));
      // the split's request is answered, finalised and settled like any other (the duties above); then it can be finished
      if (r.settled && (r.voided || r.status === T.Status.fulfilled)) {
        const cut = splitCut(l, g, r.voided ? undefined : r.output, T.pureCircuits.splitRankOf);
        out.push({ key: `finishsplit:${g}:${l.groups + 1n}`, what: `finish group ${g}'s split: places ${cut.goers.join(', ')} form group ${l.groups + 1n}${r.voided ? ' (its request went void: every second place)' : ''}`, circuit: 'finishSplit', keeper: true, group: g, cutRank: cut.rank, cutPlace: cut.place });
      }
      continue;
    }
    const failed = v.opened !== v.current && l.committees.lookup(v.opened).phase === T.Phase.failed;
    const over = v.opened === v.current && (v.current === 0n || now >= l.committees.lookup(v.current).since + l.epochSecs + 60n);
    if (!failed && !over) continue;
    const i = Number(v.independents);
    if (several && i < 4) {
      // a group below four opens nothing while there is another: its members move to the smallest other group
      const h = pickGroupOf(l, g);
      const into = h ? groupViews(l).find((x) => x.group === h) : undefined;
      if (into && !seatingIn(into)) out.push({ key: `rejoin:${g}`, what: `rejoin group ${g} (${i} left) into group ${h}`, circuit: 'rejoin', keeper: true, group: g, into: h, priors: rejoinPriors(l, g, h) });
      continue;
    }
    if (grouped && over && v.current > 0n && l.houseRetired && i >= 8 && l.groups < 16n && l.bigRun.lookup(g) >= l.needRun.lookup(g)
      && now + MARGIN < l.committees.lookup(v.current).since + 4n * l.epochSecs) {
      out.push({ key: `split:${g}:${l.splits + 1n}`, what: `split group ${g} (${i} in its ring, ${l.bigRun.lookup(g)} epochs at eight or more): ask its committee for the value that draws who goes`, circuit: 'split', keeper: true, group: g });
      continue;
    }
    if (committeeFor(i, Number(l.houseActive), l.houseRetired === true)) {
      const next = (l.epochs ?? v.opened) + 1n;
      out.push({ key: `open:${g}:${next}`, group: g, what: `open ${named}epoch ${next}${failed ? ` (epoch ${v.opened}'s ceremony failed)` : v.current === 0n ? '' : ` (epoch ${v.current} has served its length)`}`, circuit: 'openEpoch', keeper: true });
    }
  }

  // ---- keeper: an operator below the minimum bond (not while its group's committee is being seated, or the group is splitting)
  const steady = new Map(views.map((v) => [v.group ?? 1n, !seatingIn(v) && !splittingIn(v)]));
  for (const [oid, o] of l.operators) {
    if (!o.active || hex(oid) === mine) continue;
    if (!steady.get(grouped ? o.group : 1n)) continue;
    if (l.bonds.lookup(oid).read() < l.minBondSlots) out.push({ key: `standdown:${hex(oid)}`, what: `stand down ${hex(oid).slice(0, 12)} (bond below the minimum)`, circuit: 'standDown', keeper: true, operator: oid });
  }

  // ---- whose turn each keeper duty is: a ceremony's seats and its finish each go to one keeper first
  const active = [];
  for (const [oid, o] of l.operators) if (o.active) active.push(hex(oid));
  for (const x of out.slice(keeperFrom)) {
    x.turnKey = x.circuit === 'seat' ? `seat:${x.epoch}` : x.key;
    x.rank = keeperRank(x.turnKey, mine, active);
  }
  return out;
};
