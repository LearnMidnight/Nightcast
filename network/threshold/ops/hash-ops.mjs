#!/usr/bin/env node
/**
 * Calls on a deployed hash network contract (hash-net.compact), one after another from one wallet,
 * each timed. For the first runs with real proofs, with every operator's key in one folder: an
 * operator's own software comes later. Made after ops.mjs (the curve-based network's), and built
 * on the same runtime: fees with several DUST coins, a wait for DUST, a watchdog (exit code 75).
 *
 *   node network/threshold/ops/hash-ops.mjs keys --dir <dir> [--count 4]
 *       Make house.secret and op-1..op-<count>.secret in <dir> (existing ones are kept). Prints ids only.
 *   node network/threshold/ops/hash-ops.mjs status
 *       What the chain shows (no wallet): operators, the committees, the newest requests.
 *   node network/threshold/ops/hash-ops.mjs do --wallet <file> --dir <keys dir> [--log <file>] <action> ...
 *       The actions, in order; it stops at the first that fails. Run again, it goes on from what the chain shows.
 *         register:<key>[:<slots>]    register:house, register:op-1 (12 slots by default; one that
 *                                     left comes back with the bond it has, topped up to the minimum)
 *         open                        open the next committee (nobody chooses who sits: the turns, then the house)
 *         deal[:<key>]                one seat commits to its parts, or every seat whose key is in <dir>
 *         complain:<key>:<s>:<seat>   (a test) <key>'s seat complains about <seat>'s part of subkey s
 *         reveal:<s>:<seat>           (a test) show that part on chain, which answers the complaint
 *         seal                        once the setup is settled: seal every subkey not sealed yet
 *         begin                       the committee begins serving
 *         fail                        end a setup that has run out of time
 *         request[:<tag>]             ask the serving committee for a value (pays the fee)
 *         answer[:<key>]              the last request made here: the house alone answers and finalises
 *                                     in one; in a larger committee one seat answers, or every seat whose key is in <dir>
 *         finalise                    a larger committee: combine the outputs into the value
 *         settle                      after the deadline: share out the fee, or void the request
 *         claim:<key>   leave:<key>   standdown:<key>   topup:<key>:<slots>   withdraw:<key>:<slots|all>
 *         spends:<n>   coins[:<n>]   send:<address>:<tNIGHT>     as in ops.mjs
 *   All: [--network preprod] [--proof-server-port 6304] [--lead 60] [--dust-spends 3] [--proof-container <docker name>]
 *
 * Each value is checked against the one worked out off chain from every subkey, which only this
 * test can do, because it holds every operator's key.
 */
import './hash-env.mjs';
import { webcrypto } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { T, fromHex, hex, night, say, tn } from './common.mjs';
import {
  F, expectedValue, handleId, heldBy, holdersOf, keysIn, knownFor, newOperatorFile, operatorFrom, partOf, readRecord, seatsOf, stateOf, takesPart, testBox,
} from './hash-lib.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    wallet: { type: 'string' }, dir: { type: 'string' }, log: { type: 'string' }, network: { type: 'string', default: 'preprod' }, 'proof-server-port': { type: 'string', default: '6304' },
    lead: { type: 'string', default: '60' }, 'proof-container': { type: 'string' }, count: { type: 'string', default: '4' },
    'dust-spends': { type: 'string', default: '3' }, 'dust-wait': { type: 'string', default: '120' }, stall: { type: 'string', default: '10' }, 'open-wait': { type: 'string', default: '30' },
  },
});
const mode = positionals[0];
const short = (b) => hex(b).slice(0, 12);
const clock = (seconds) => new Date(Number(seconds) * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
const phaseName = (p) => Object.keys(T.Phase).find((k) => T.Phase[k] === p) ?? String(p);
const plural = (n, word) => `${n} ${word}${BigInt(n) === 1n ? '' : 's'}`;

const status = (l, address, names = new Map()) => {
  const name = (id) => names.get(hex(id))?.name ?? short(id);
  say(`contract ${address}`);
  say(`the house: ${name(l.house)}, ${l.houseRetired ? 'retired for good (it can register again as an ordinary operator)' : l.houseActive ? 'active, with a seat of its own' : 'not registered'}; ${plural(l.count, 'operator')} in the turns`);
  for (const [id, o] of l.operators) say(`  ${name(id)}  ${o.active ? 'active' : 'left  '}  bond ${l.bonds.lookup(id).read()} slots${l.placeOf.member(id) ? `  place ${l.placeOf.lookup(id)}` : ''}${l.earned.member(id) && l.earned.lookup(id) > 0n ? `  earned ${tn(l.earned.lookup(id))}` : ''}`);
  say(`epochs: serving ${l.current}, newest opened ${l.opened}`);
  for (const e of new Set([l.current, l.opened])) {
    if (e === 0n) continue;
    const c = l.committees.lookup(e);
    const when = c.phase === T.Phase.serving ? `serving since ${clock(c.since)}` : c.phase === T.Phase.failed ? 'failed'
      : `dealing until ${clock(c.dealUntil)}, complaints until ${clock(c.complainUntil)}, settled at ${clock(c.settleUntil)}, to begin by ${clock(c.sealBy)}`;
    say(`  epoch ${e}: ${c.t} of ${c.n}, ${plural(c.m, 'subkey')} (${l.sealCount.lookup(e).read()} sealed)${c.houseSeat ? ', the house in its last seat' : ''}; ${phaseName(c.phase)}: ${when}`);
    for (const { seat, id } of seatsOf(l, e)) {
      const sk = F.seatKey(e, BigInt(seat));
      const m = l.missed.member(sk) ? Number(l.missed.lookup(sk)) : 0;
      say(`    seat ${seat}: ${name(id)}${l.dealt.member(sk) ? (takesPart(l, e, seat) ? '  dealt' : '  dealt, a complaint open') : '  not dealt'}${m ? `  missed ${m}` : ''}`);
    }
  }
  say(`requests made: ${l.nextRequest}; open now: ${l.open}; forfeited bond: ${l.forfeited} slots`);
  for (const [id, q] of [...l.requests].sort((a, b) => Number(b[1].number - a[1].number)).slice(0, 3)) {
    say(`  request ${q.number} (${short(id)}), epoch ${q.epoch}: ${q.done ? `value ${hex(q.value)}` : 'no value yet'}; ${q.settled ? (q.voided ? 'void' : 'paid') : `to be answered by ${clock(q.deadline)}`}`);
  }
};

if (mode === 'keys') {
  if (!values.dir) throw new Error('--dir <dir> is required');
  mkdirSync(values.dir, { recursive: true, mode: 0o700 });
  for (const name of ['house', ...Array.from({ length: Number(values.count) }, (_, k) => `op-${k + 1}`)]) {
    const file = join(values.dir, `${name}.secret`);
    const id = existsSync(file) ? operatorFrom(file).id : newOperatorFile(file, name);
    say(`${name}: ${hex(id)}`);
  }
} else if (mode === 'status') {
  const { readContract } = await import('./runtime.mjs');
  const address = readRecord(values.network).contractAddress;
  status(await readContract({ network: values.network, proofServerPort: Number(values['proof-server-port']), address }), address, values.dir ? keysIn(values.dir) : undefined);
} else if (mode === 'do') {
  if (!values.wallet || !values.dir) throw new Error('--wallet <file> and --dir <keys dir> are required');
  const actions = positionals.slice(1);
  if (!actions.length) throw new Error('no actions given');
  const { openRuntime } = await import('./runtime.mjs');
  const address = readRecord(values.network).contractAddress;
  const dir = values.dir;
  const lead = Number(values.lead);
  await openRuntime({
    network: values.network, proofServerPort: Number(values['proof-server-port']), walletFile: values.wallet, address, log: values.log, saveDir: dir,
    dustSpends: values['dust-spends'], dustWait: values['dust-wait'], stall: values.stall, openWait: values['open-wait'],
    lead, leadLink: lead, proofContainer: values['proof-container'], handlePrefix: 'hnet',
  }, async ({ handle, anyone, me, meBytes, l0, read, shown, waitUntil, call, stamp, coinsNow, coinsText, coinsUntil, makeCoins, sendNight, setSpends, spends }) => {
    say(`calling from ${me}; the contract's slack is ${l0.slack} s`);
    const c0 = await coinsNow();
    say(`the wallet: ${coinsText(c0)}; each fee is paid with ${spends() === 1 ? 'as few DUST coins as cover it' : `${spends()} DUST coins`}`);
    if (c0.dustCoins + c0.booked < spends() && !actions.some((x) => x.split(':')[0] === 'coins')) throw new Error(`the wallet has ${c0.dustCoins + c0.booked} DUST coin(s) and each fee is to be paid with ${spends()}: make them first with the coins action`);
    const keys = keysIn(dir);
    const key = (name) => { const k = [...keys.values()].find((x) => x.name === name); if (!k) throw new Error(`no key ${name}.secret in ${dir}`); return k; };
    const nameOf = (id) => keys.get(hex(id))?.name ?? short(id);
    /** A contract handle that acts as `k`, knowing these subkeys. */
    const as = (k, known = {}) => { const st = stateOf(k, address, known); return handle(handleId(k.name, st), st); };
    /** One that acts as nobody in particular, knowing these subkeys (sealing). */
    const knowing = (known) => { const st = { known }; return handle(handleId('holder', st), st); };
    /** A seat's part in epoch e, from the key of the operator in that seat: every key is here in a test. */
    const partsIn = (l, e) => (h, s) => {
      const k = keys.get(hex(seatsOf(l, e)[h - 1].id));
      if (!k) throw new Error(`seat ${h} of epoch ${e} is an operator whose key isn't in ${dir}: this script can't work out its part`);
      return partOf(k, address, e, s);
    };
    const allHere = (l, e) => seatsOf(l, e).every((x) => keys.has(hex(x.id)));
    const forming = (l) => { if (l.opened === 0n || l.committees.lookup(l.opened).phase !== T.Phase.forming) throw new Error('no committee is being set up (open first)'); return l.opened; };
    const lastRequest = () => {
      const file = join(dir, 'last-request');
      if (!existsSync(file)) throw new Error('no request has been made from here yet (request first)');
      return fromHex(readFileSync(file, 'utf8').trim());
    };
    const checked = (l, e, rid, value) => {
      say(`the random value: ${hex(value)}`);
      if (!allHere(l, e)) { say('  (not checked off chain: not every seat\'s key is here)'); return; }
      const want = expectedValue(l, address, e, rid, partsIn(l, e));
      if (hex(want) !== hex(value)) throw new Error(`the value on chain is not the one worked out off chain (${hex(want)})`);
      say('  it is the value worked out off chain from every subkey (which only this test holds together)');
    };

    for (const action of actions) {
      const [verb, a, b, c3] = action.split(':');
      if (verb === 'spends') {
        setSpends(a);
        say(`fees from here on: ${spends() === 1 ? 'one DUST coin' : `${spends()} DUST coins`}`);
      } else if (verb === 'coins') {
        const n = Math.max(1, Math.min(8, Math.floor(Number(a ?? spends())) || 1));
        if ((await coinsNow()).dustCoins >= n) { say(`the wallet has ${n} or more DUST coins free: nothing to make`); continue; }
        say(`the wallet now: ${coinsText(await makeCoins(n))}`);
      } else if (verb === 'send') {
        const amount = night(b);
        if (!a?.startsWith('mn_addr') || !(amount > 0n)) throw new Error('send:<mn_addr_... address>:<tNIGHT>');
        const before = await coinsNow();
        if (before.night < amount) throw new Error(`the wallet has ${tn(before.night)}`);
        say(`${tn(amount)} sent to ${a}, transaction ${await sendNight(a, amount)}`);
        await coinsUntil((x) => x.night < before.night && x.night >= before.night - amount, 'the transfer and its change didn\'t show within 10 minutes', 10 * 60_000);
      } else if (verb === 'register') {
        const k = key(a);
        const l = await read();
        const was = l.operators.member(k.id);
        if (was && l.operators.lookup(k.id).active) { say(`${a} is already registered and active`); continue; }
        const have = was ? l.bonds.lookup(k.id).read() : 0n;
        const slots = b !== undefined ? BigInt(b) : was ? (have >= l.minBond ? 0n : l.minBond - have) : 12n;
        await call(`register ${a}${was ? ' (again)' : ''} with ${slots} slots (${tn(slots * l.slotValue)})`, 'register', async () => (await as(k)).callTx.register({ bytes: meBytes }, testBox(k.id), slots));
        await shown((x) => x.operators.member(k.id) && x.operators.lookup(k.id).active, `${a} registered`);
      } else if (verb === 'open') {
        const lb = await read();
        if (lb.opened > 0n && lb.committees.lookup(lb.opened).phase === T.Phase.forming) { say(`epoch ${lb.opened} is already being set up: going on with it`); continue; }
        // The contract keeps the serving committee for its whole epoch: wait for that, don't ask early.
        if (lb.current > 0n) {
          const over = Number(lb.committees.lookup(lb.current).since + lb.epochSecs);
          if (Date.now() < over * 1000) { say(`waiting until epoch ${lb.current} is over, ${clock(over)} (${Math.ceil((over * 1000 - Date.now()) / 60_000)} minutes)`); await waitUntil(over * 1000 + 5_000); }
        }
        await call('openEpoch', 'openEpoch', async () => (await anyone()).callTx.openEpoch(stamp(lead)));
        await shown((x) => x.opened > lb.opened, 'the new epoch');
        const l = await read();
        const cm = l.committees.lookup(l.opened);
        say(`epoch ${l.opened} is open: ${cm.t} of ${cm.n}, ${plural(cm.m, 'subkey')}: ${seatsOf(l, l.opened).map((x) => nameOf(x.id)).join(', ')}; dealing until ${clock(cm.dealUntil)}`);
      } else if (verb === 'deal') {
        const l = await read();
        const e = forming(l);
        for (const { seat, id } of seatsOf(l, e)) {
          const k = keys.get(hex(id));
          if (!k || (a && k.name !== a)) continue;
          if ((await read()).dealt.member(F.seatKey(e, BigInt(seat)))) { say(`${k.name} (seat ${seat}) has dealt already`); continue; }
          await call(`deal: ${k.name}, seat ${seat} of epoch ${e}`, 'deal', async () => (await as(k)).callTx.deal(e, BigInt(seat)));
          await shown((x) => x.dealt.member(F.seatKey(e, BigInt(seat))), `${k.name}'s parts`);
        }
      } else if (verb === 'complain') {
        const l = await read();
        const e = forming(l);
        const k = key(a);
        const j = seatsOf(l, e).find((x) => hex(x.id) === hex(k.id))?.seat;
        if (!j) throw new Error(`${a} has no seat in epoch ${e}`);
        const due = Number(l.committees.lookup(e).dealUntil) * 1000 + 30_000;
        if (Date.now() < due) { say(`waiting for the dealing time to end, ${clock(l.committees.lookup(e).dealUntil)}`); await waitUntil(due); }
        await call(`complain: ${a} (seat ${j}) about seat ${c3}'s part of subkey ${b}`, 'complain', async () => (await as(k)).callTx.complain(e, BigInt(b), BigInt(c3), BigInt(j)));
        await shown((x) => x.complaints.member(F.partKey(e, BigInt(b), BigInt(c3))), 'the complaint');
      } else if (verb === 'reveal') {
        const l = await read();
        const e = forming(l);
        const part = partsIn(l, e)(Number(b), Number(a));
        await call(`revealPart: seat ${b}'s part of subkey ${a}`, 'revealPart', async () => (await anyone()).callTx.revealPart(e, BigInt(a), BigInt(b), part));
        await shown((x) => x.revealed.member(F.partKey(e, BigInt(a), BigInt(b))), 'the part on chain');
      } else if (verb === 'seal') {
        const l1 = await read();
        const e = forming(l1);
        const cm = l1.committees.lookup(e);
        const due = Number(cm.settleUntil) * 1000 + 30_000;
        if (cm.n > 1n && Date.now() < due) { say(`waiting until the setup is settled, ${clock(cm.settleUntil)} (${Math.ceil((due - Date.now()) / 60_000)} minutes)`); await waitUntil(due); }
        for (let s = 0; s < Number(cm.m); s++) {
          const l = await read();
          if (l.seals.member(F.subKey(e, BigInt(s)))) continue;
          const known = knownFor(l, address, e, [s], partsIn(l, e));
          await call(`seal subkey ${s} of epoch ${e} (held by seats ${holdersOf(l, cm.n, s).filter(Boolean).join(', ')})`, 'seal', async () => (await knowing(known)).callTx.seal(e, BigInt(s)));
          await shown((x) => x.seals.member(F.subKey(e, BigInt(s))), `subkey ${s}'s seal`);
        }
      } else if (verb === 'begin') {
        const e = forming(await read());
        await call(`begin epoch ${e}`, 'begin', async () => (await anyone()).callTx.begin(e, stamp(lead)));
        await shown((x) => x.committees.lookup(e).phase === T.Phase.serving, 'the committee serving');
        const l = await read();
        const cm = l.committees.lookup(e);
        const out = seatsOf(l, e).filter((x) => !takesPart(l, e, x.seat)).map((x) => nameOf(x.id));
        say(`epoch ${e} serves: ${cm.t} of ${cm.n}${out.length ? `; left out of it: ${out.join(', ')}` : ''}${l.houseRetired ? '; the house has retired' : ''}`);
      } else if (verb === 'fail') {
        const l = await read();
        const e = forming(l);
        const due = Number(l.committees.lookup(e).sealBy) * 1000 + 30_000;
        if (Date.now() < due) { say(`waiting until the setup has run out of time, ${clock(l.committees.lookup(e).sealBy)}`); await waitUntil(due); }
        await call(`fail epoch ${e}`, 'fail', async () => (await anyone()).callTx.fail(e));
        await shown((x) => x.committees.lookup(e).phase === T.Phase.failed, 'the setup failed');
      } else if (verb === 'request') {
        const before = await read();
        const st = { requesterSecret: hex(webcrypto.getRandomValues(new Uint8Array(32))) };
        const hr = await handle(handleId('requester', st), st);
        const tag = new Uint8Array(32);
        tag.set(new TextEncoder().encode(String(a ?? 'test')).subarray(0, 32));
        await call(`request "${a ?? 'test'}" (fee ${tn(before.requestFee)})`, 'request', async () => hr.callTx.request(tag, stamp(lead), { bytes: meBytes }));
        await shown((x) => x.nextRequest > before.nextRequest, 'the request');
        const l = await read();
        const [rid, q] = [...l.requests].find(([, x]) => x.number === before.nextRequest);
        writeFileSync(join(dir, 'last-request'), hex(rid) + '\n');
        say(`request ${hex(rid)}: number ${q.number}, for epoch ${q.epoch}'s committee, to be answered by ${clock(q.deadline)}`);
      } else if (verb === 'answer') {
        const rid = lastRequest();
        const l = await read();
        const q = l.requests.lookup(rid);
        const cm = l.committees.lookup(q.epoch);
        if (cm.n === 1n) {
          if (q.done) { say('the request is answered already'); continue; }
          const k = keys.get(hex(seatsOf(l, q.epoch)[0].id));
          if (!k) throw new Error(`the serving operator's key isn't in ${dir}`);
          const known = knownFor(l, address, q.epoch, [0], partsIn(l, q.epoch));
          await call(`answerAlone: ${k.name}`, 'answerAlone', async () => (await as(k, known)).callTx.answerAlone(rid));
          await shown((x) => x.requests.lookup(rid).done, 'the value');
          checked(l, q.epoch, rid, (await read()).requests.lookup(rid).value);
          continue;
        }
        for (const { seat, id } of seatsOf(l, q.epoch)) {
          const k = keys.get(hex(id));
          if (!k || (a && k.name !== a)) continue;
          if (!takesPart(l, q.epoch, seat)) { say(`${k.name} (seat ${seat}) was left out of this committee: it can't answer`); continue; }
          const mine = heldBy(l, cm.n, seat);
          const posted = (x) => mine.every((s) => x.outputs.member(F.subKey(q.number, BigInt(s))));
          if ((await read()).timely.member(F.seatKey(q.number, BigInt(seat)))) { say(`${k.name} (seat ${seat}) has answered already`); continue; }
          const known = knownFor(l, address, q.epoch, mine, partsIn(l, q.epoch));
          await call(`answer: ${k.name} (seat ${seat}, subkeys ${mine.join(', ')})`, 'answer', async () => (await as(k, known)).callTx.answer(rid, BigInt(seat)));
          await shown(posted, `${k.name}'s outputs`);
        }
      } else if (verb === 'finalise') {
        const rid = lastRequest();
        const l = await read();
        const q = l.requests.lookup(rid);
        if (!q.done) {
          await call('finalise', 'finalise', async () => (await anyone()).callTx.finalise(rid));
          await shown((x) => x.requests.lookup(rid).done, 'the value');
        }
        checked(l, q.epoch, rid, (await read()).requests.lookup(rid).value);
      } else if (verb === 'settle') {
        const rid = lastRequest();
        const lb = await read();
        const qb = lb.requests.lookup(rid);
        if (qb.settled) { say('the request is settled already'); continue; }
        const due = Number(qb.deadline) * 1000 + 60_000;
        if (Date.now() < due) { say(`waiting for the request's answer deadline, ${clock(qb.deadline)} (${Math.ceil((due - Date.now()) / 60_000)} minutes)`); await waitUntil(due); }
        const seats = seatsOf(lb, qb.epoch).map((x) => ({ ...x, bond: lb.bonds.lookup(x.id).read() }));
        await call('settle', 'settle', async () => (await anyone()).callTx.settle(rid));
        await shown((x) => x.requests.lookup(rid).settled, 'the request settled');
        const la = await read();
        const q = la.requests.lookup(rid);
        const cm = la.committees.lookup(q.epoch);
        const inTime = seats.filter((x) => la.timely.member(F.seatKey(q.number, BigInt(x.seat)))).length;
        say(q.voided ? `the request is void: ${inTime} of ${cm.n} answered in time and ${cm.t} are needed; its fee went back` : `the request is paid: its fee is shared by the ${plural(inTime, 'seat')} that answered in time`);
        for (const x of seats) {
          const sk = F.seatKey(q.epoch, BigInt(x.seat));
          const bond = la.bonds.lookup(x.id).read();
          say(`  seat ${x.seat} (${nameOf(x.id)}): ${la.timely.member(F.seatKey(q.number, BigInt(x.seat))) ? 'answered in time' : 'missed it'}; bond ${x.bond === bond ? `${bond} slots` : `${x.bond} -> ${bond} slots`}; missed ${la.missed.member(sk) ? la.missed.lookup(sk) : 0n} in epoch ${q.epoch}`);
        }
      } else if (verb === 'claim') {
        const k = key(a);
        const owed = (x) => (x.earned.member(k.id) ? x.earned.lookup(k.id) : 0n);
        const amount = owed(await read());
        if (amount === 0n) { say(`${a} has nothing to claim`); continue; }
        await call(`claim: ${a} collects ${tn(amount)}`, 'claim', async () => (await as(k)).callTx.claim());
        await shown((x) => owed(x) === 0n, `${a} paid`);
      } else if (verb === 'leave') {
        const k = key(a);
        await call(`leave ${a}`, 'leave', async () => (await as(k)).callTx.leave(stamp(lead)));
        await shown((x) => !x.operators.lookup(k.id).active, `${a} left`);
      } else if (verb === 'standdown') {
        const k = key(a);
        await call(`standDown: ${a}`, 'standDown', async () => (await anyone()).callTx.standDown(k.id, stamp(lead)));
        await shown((x) => !x.operators.lookup(k.id).active, `${a} stood down`);
      } else if (verb === 'topup') {
        const k = key(a);
        const n = BigInt(b ?? 1);
        const before = (await read()).bonds.lookup(k.id).read();
        await call(`topUp: ${a} + ${plural(n, 'slot')}`, 'topUp', async () => (await anyone()).callTx.topUp(k.id, n));
        await shown((x) => x.bonds.lookup(k.id).read() === before + n, `${a}'s bond`);
      } else if (verb === 'withdraw') {
        const k = key(a);
        const before = (await read()).bonds.lookup(k.id).read();
        const n = b === 'all' || b === undefined ? before : BigInt(b);
        await call(`withdraw: ${a} takes ${plural(n, 'slot')} back`, 'withdraw', async () => (await as(k)).callTx.withdraw(n));
        await shown((x) => x.bonds.lookup(k.id).read() === before - n, `${a}'s bond`);
      } else {
        throw new Error(`unknown action: ${action}`);
      }
    }
    status(await read(), address, keys);
  });
} else {
  process.stderr.write('usage: node network/threshold/ops/hash-ops.mjs keys --dir <dir> [--count n] | status | do --wallet <file> --dir <keys dir> <action> ...   (the actions: the top of this file)\n');
  process.exitCode = 2;
}
