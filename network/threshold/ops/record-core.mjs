// Each operator's track record, read from the threshold contract's ledger alone (docs/DESIGN-PRINCIPLES.md,
// section 8: apps choose a group by bond and track record). Nothing here talks to the chain or holds a
// secret, so it can be checked without a chain (record.check.mjs); record.mjs reads the ledger and prints it.
//
// From the ledger, for every seat each operator has held (epoch, position):
//   - the ceremony: whether it finished dealing (a seat that didn't, in a failed ceremony, was stood down);
//   - requests: for each request made to that seat's committee, whether its share is on chain, and
//     whether it landed before the request's deadline (on time), after it (late), or not at all (missing,
//     counted only once the deadline has passed);
//   - misses: the answering times the seat was counted a miss in, and the count it was last stood down at.
// And for each operator: its bond now, what it has earned and not claimed, whether it is active, house or
// independent (and its pool's place in the list).
//
// With groups (docs/GROUPS.md): each live group's serving epoch and ring, each operator's and committee's group, and
// every request with the group it named.
//
// What the ledger can't say: fines already taken (only the total, `forfeited`), and fees already claimed.

import { groupViews, hasGroups } from './group-view.mjs';

/** The phase names, by the contract's enum order. */
export const PHASES = ['seating', 'dealing', 'serving', 'failed'];

const hexOf = (b) => Buffer.from(b).toString('hex');

/**
 * The record. `l` is the contract's ledger (or anything with the same shape); `keys` gives the ledger's
 * map keys: seatKey(epoch, position) and shareKey(requestNumber, position). `now` is in seconds.
 */
export const trackRecord = (l, keys, now) => {
  const t = BigInt(now);
  const ops = new Map();
  for (const [id, o] of l.operators) {
    const key = hexOf(id);
    ops.set(key, {
      id: key,
      house: !!o.house,
      group: o.group === undefined ? 1 : Number(o.group),
      active: !!o.active,
      leftTime: o.active ? null : Number(o.leftTime),
      pool: l.poolOf.member(id) ? Number(l.listed.lookup(l.poolOf.lookup(id))) : null,
      bond: l.bonds.member(id) ? Number(l.bonds.lookup(id).read()) : 0,
      earned: l.earned.member(id) ? l.earned.lookup(id).toString() : '0',
      seats: [],
      requests: { asked: 0, onTime: 0, late: 0, missing: 0, open: 0 },
      missedTimes: 0,
      standDowns: 0,
      ceremonies: { finished: 0, unfinished: 0 },
    });
  }

  // Every committee: who sat where, and how its ceremony went.
  const epochs = [];
  const seatsOf = new Map(); // epoch -> [{ position, op }]
  // epochs are numbered across all groups (`epochs`); a contract without groups has only `opened`
  for (let e = 1n; e <= BigInt(l.epochs ?? l.opened); e++) {
    if (!l.committees.member(e)) continue;
    const c = l.committees.lookup(e);
    const phase = PHASES[Number(c.phase)] ?? String(c.phase);
    const seated = [];
    for (let p = 1; p <= Number(c.seated); p++) {
      const sk = keys.seatKey(e, p);
      if (!l.members.member(sk)) continue;
      const id = hexOf(l.members.lookup(sk));
      const finished = l.finished.member(sk);
      const missed = l.missed.member(sk) ? Number(l.missed.lookup(sk)) : 0;
      const excused = l.excused.member(sk) ? Number(l.excused.lookup(sk)) : 0;
      seated.push({ position: p, id });
      const op = ops.get(id);
      if (op) {
        op.seats.push({ epoch: Number(e), position: p, finished, missedTimes: missed, stoodDownAt: excused || null });
        if (finished) op.ceremonies.finished++;
        else if (phase !== 'seating' && (phase !== 'dealing' || t >= BigInt(c.dealBy))) op.ceremonies.unfinished++;
        op.missedTimes += missed;
        if (excused) op.standDowns++;
      }
    }
    seatsOf.set(e, seated);
    epochs.push({ epoch: Number(e), group: c.group === undefined ? 1 : Number(c.group), n: Number(c.n), t: Number(c.t), indepSeats: Number(c.indepSeats), phase, seated: Number(c.seated), dealt: Number(c.dealt), since: Number(c.since) || null });
  }

  // Every request, against the seats of the committee that answers it.
  let requests = 0, fulfilled = 0, voided = 0;
  const asked = [];
  for (const [, q] of l.requests) {
    requests++;
    if (Number(q.status) === 1) fulfilled++;
    if (q.voided) voided++;
    const past = t >= BigInt(q.deadline);
    let answers = 0;
    const seats = seatsOf.get(BigInt(q.epoch)) ?? [];
    for (const { position, id } of seats) {
      const sk = keys.shareKey(q.number, position);
      const answered = l.shares.member(sk);
      if (answered) answers++;
      const op = ops.get(id);
      if (!op) continue;
      op.requests.asked++;
      if (answered) {
        if (l.timelyShares.member(sk)) op.requests.onTime++;
        else op.requests.late++;
      } else if (past) op.requests.missing++;
      else op.requests.open++;
    }
    asked.push({
      number: Number(q.number), group: q.group === undefined ? 1 : Number(q.group), epoch: Number(q.epoch),
      state: q.voided ? 'void' : Number(q.status) === 1 ? 'value' : past ? 'overdue' : 'open',
      answers, seats: seats.length, deadline: Number(q.deadline),
    });
  }
  asked.sort((a, b) => a.number - b.number);

  // Each live group: the epoch it serves, the newest it opened, and its ring.
  const grouped = hasGroups(l);
  const groups = grouped
    ? groupViews(l).map((v) => ({
      group: Number(v.group), serving: Number(v.current), opened: Number(v.opened), independents: Number(v.independents),
      splitting: l.splitting.member(v.group),
    }))
    : null;

  const list = [...ops.values()].map((o) => {
    const due = o.requests.asked - o.requests.open;
    return { ...o, onTimeRate: due > 0 ? o.requests.onTime / due : null };
  });
  // Independents first, then by how reliably they answered on time, then by bond.
  list.sort((a, b) => (a.house !== b.house ? (a.house ? 1 : -1) : (b.onTimeRate ?? -1) - (a.onTimeRate ?? -1) || b.bond - a.bond));
  return {
    at: Number(t),
    epochs,
    serving: Number(l.current),
    groups,
    requests: { made: requests, fulfilled, voided, list: asked },
    forfeitedSlots: Number(l.forfeited),
    operators: list,
  };
};

const pct = (r) => (r === null ? '  -  ' : `${(r * 100).toFixed(1).padStart(5)}%`);

/** The record as plain text, one operator to a line, then the epochs. */
export const recordText = (rec, { short = (id) => id.slice(0, 12), clock = (s) => new Date(s * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' } = {}) => {
  const lines = [];
  const g = rec.groups;
  const serving = g
    ? g.map((x) => `group ${x.group}: ${x.serving ? `epoch ${x.serving} serving` : 'no epoch yet'}, ${x.independents} in its ring${x.splitting ? ', splitting' : ''}`).join('; ')
    : `epoch ${rec.serving} serving`;
  lines.push(`Track record at ${clock(rec.at)}: ${rec.requests.made} requests (${rec.requests.fulfilled} with a value, ${rec.requests.voided} void); ${serving}; ${rec.forfeitedSlots} bond slots forfeited in all`);
  lines.push('');
  lines.push(`operator       kind          ${g ? 'group  ' : ''}status  bond  seats  dealt  on time  late  missing  open  missed times  stood down  on-time rate`);
  for (const o of rec.operators) {
    const kind = o.house ? 'house' : o.pool !== null ? `pool place ${o.pool}` : 'no pool';
    lines.push(
      `${short(o.id).padEnd(13)}  ${kind.padEnd(12)}  ${g ? `${(o.house ? '-' : String(o.group)).padStart(5)}  ` : ''}${(o.active ? 'active' : 'left').padEnd(6)}  ${String(o.bond).padStart(4)}  ${String(o.seats.length).padStart(5)}  ${String(o.ceremonies.finished).padStart(5)}  ${String(o.requests.onTime).padStart(7)}  ${String(o.requests.late).padStart(4)}  ${String(o.requests.missing).padStart(7)}  ${String(o.requests.open).padStart(4)}  ${String(o.missedTimes).padStart(12)}  ${String(o.standDowns).padStart(10)}  ${pct(o.onTimeRate).padStart(12)}`,
    );
  }
  lines.push('');
  lines.push(`epoch  ${g ? 'group  ' : ''}committee  phase    seated  dealt  serving since`);
  for (const e of rec.epochs) {
    lines.push(`${String(e.epoch).padStart(5)}  ${g ? `${String(e.group).padStart(5)}  ` : ''}${`${e.t} of ${e.n}`.padEnd(9)}  ${e.phase.padEnd(7)}  ${String(e.seated).padStart(6)}  ${String(e.dealt).padStart(5)}  ${e.since ? clock(e.since) : '-'}`);
  }
  // The newest requests (20 at most), each with the group it named and how many of its committee's seats answered.
  const list = rec.requests.list ?? [];
  if (list.length) {
    lines.push('');
    lines.push(`request  ${g ? 'group  ' : ''}epoch  state    answers  to be answered by`);
    for (const q of list.slice(-20)) {
      lines.push(`${String(q.number).padStart(7)}  ${g ? `${String(q.group).padStart(5)}  ` : ''}${String(q.epoch).padStart(5)}  ${q.state.padEnd(7)}  ${`${q.answers} of ${q.seats}`.padStart(7)}  ${clock(q.deadline)}`);
    }
    if (list.length > 20) lines.push(`(the newest 20 of ${list.length}; all of them are in the JSON)`);
  }
  return lines.join('\n');
};
