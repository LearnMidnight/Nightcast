#!/usr/bin/env node
/**
 * Run a Nightcast PQ oracle: watch the contract (the record from ops/deploy.mjs) and answer every
 * pending request made under this oracle's key, one at a time, oldest deadline first. Each answer is a
 * fulfil transaction whose proof shows the value is SHA-256("ncpq:out:v0" || sk || id) for the secret
 * behind the request's key; sk never leaves this process.
 *
 * It also expires requests whose deadline has passed (anyone may; it refunds the requester), and, with
 * --bond-target, tops the bond up from this wallet when free slots fall below the target (at most once
 * every 10 minutes).
 *
 *   node network/pq-oracle/ops/oracle.mjs --wallet <oracle wallet> --keys <dir>
 *     [--network preview] [--proof-server-port 6305] [--every 5] [--busy 1] [--margin 20]
 *     [--bond-target <slots>] [--status-file <file>] [--no-expire]
 *
 * --every: seconds between looks when nothing is waiting; --busy: while a request is waiting.
 * --margin: a request with fewer seconds than this left is not attempted (an answer takes about 40 s
 * to land; a late one is refused on chain and still costs DUST). It stops on SIGINT or SIGTERM after
 * the transaction in flight, and exits non-zero after 10 failed looks in a row, for whatever runs it to
 * restart it.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { P, errorText, hex, jsonText, keyOf, readRecord, say, secretFrom, sleep, succeeded, tn, txIdOf, withChain } from './common.mjs';

const { values } = parseArgs({
  options: {
    wallet: { type: 'string' }, keys: { type: 'string' }, network: { type: 'string', default: 'preview' }, 'proof-server-port': { type: 'string', default: '6305' },
    every: { type: 'string', default: '5' }, busy: { type: 'string', default: '1' }, margin: { type: 'string', default: '20' },
    'bond-target': { type: 'string' }, 'status-file': { type: 'string' }, 'no-expire': { type: 'boolean', default: false },
  },
});
if (!values.wallet || !values.keys) {
  process.stderr.write('usage: node network/pq-oracle/ops/oracle.mjs --wallet <oracle wallet> --keys <dir> [options]\n');
  process.exit(2);
}
const sk = secretFrom(join(values.keys, 'oracle.secret'), 'oracle');
const myKey = hex(keyOf(sk));
const { contractAddress: address } = readRecord(values.network);
const EVERY = Number(values.every) * 1000, BUSY = Number(values.busy) * 1000, MARGIN = Number(values.margin);
const BOND_TARGET = values['bond-target'] ? BigInt(values['bond-target']) : undefined;
const BOND_EVERY_MS = 10 * 60_000;

let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { if (!stopping) say(`${sig}: stopping after the transaction in flight`); stopping = true; });

const stats = { started: new Date().toISOString(), answered: 0, expired: 0, failures: 0, lastLookAt: null, lastAnswer: null, lastError: null };
const writeStatus = (extra = {}) => {
  if (!values['status-file']) return;
  try { writeFileSync(values['status-file'], jsonText({ service: 'nightcast-pq-oracle', contract: address, key: myKey, at: new Date().toISOString(), ...stats, ...extra })); } catch { /* best effort */ }
};

await withChain({ network: values.network, proofServerPort: Number(values['proof-server-port']), walletFile: values.wallet, address }, async ({ handle, read, me }) => {
  const h = await handle('pq-oracle', { oracleSecret: sk });
  const anyone = await handle('pq-anyone', {});
  const seenAt = new Map();
  let lastBond = 0;
  let failedLooks = 0;
  const l0 = await read();
  say(`oracle ${me} for ${address} on ${values.network}; key ${myKey.slice(0, 16)}…`);
  say(l0.oracleKeyReady && hex(l0.oracleKey) === myKey
    ? `the key is active (term ${l0.oracleTerm}); fees go to ${hex(l0.oraclePayout.bytes)}; ${l0.bondSlots} free bond slots`
    : 'this key is not the active one yet: requests made under it will be answered once it is (accept-key)');
  say(`looking every ${values.every} s (every ${values.busy} s while a request waits); margin ${MARGIN} s${BOND_TARGET !== undefined ? `; bond kept at ${BOND_TARGET} slots` : ''}`);

  while (!stopping) {
    let waiting = false;
    try {
      const l = await read();
      stats.lastLookAt = new Date().toISOString();
      failedLooks = 0;
      const now = Date.now() / 1000;
      const mine = [], late = [];
      for (const [id, r] of l.requests) {
        if (r.status !== P.Status.pending) continue;
        const k = hex(id);
        if (!seenAt.has(k)) seenAt.set(k, Date.now());
        if (Number(r.deadline) <= now) late.push(id);
        else if (hex(r.oracleKey) === myKey && Number(r.deadline) - now >= MARGIN) mine.push([id, r]);
      }
      mine.sort((a, b) => Number(a[1].deadline - b[1].deadline));
      waiting = mine.length > 0;
      if (mine.length) {
        const [id] = mine[0];
        const k = hex(id);
        const t = Date.now();
        say(`answering ${k}`);
        const r = succeeded(await h.callTx.fulfil(id), 'fulfil');
        const value = hex(r.private.result);
        stats.answered++;
        stats.lastAnswer = { id: k, at: new Date().toISOString(), seconds: Math.round((Date.now() - t) / 1000) };
        say(`fulfilled ${k} -> ${value} (answer took ${Math.round((Date.now() - t) / 1000)} s, ${Math.round((Date.now() - seenAt.get(k)) / 1000)} s since seen; transaction ${txIdOf(r)})`);
        seenAt.delete(k);
      } else if (late.length && !values['no-expire']) {
        const id = late[0];
        say(`expiring ${hex(id)} (its deadline has passed: the requester gets fee and collateral back)`);
        const r = succeeded(await anyone.callTx.expire(id), 'expire');
        stats.expired++;
        say(`  expired (transaction ${txIdOf(r)})`);
        seenAt.delete(hex(id));
      } else if (BOND_TARGET !== undefined && l.oracleKeyReady && hex(l.oracleKey) === myKey && l.bondSlots < BOND_TARGET && Date.now() - lastBond > BOND_EVERY_MS) {
        const n = BOND_TARGET - l.bondSlots;
        lastBond = Date.now();
        say(`topping the bond up by ${n} slots (${tn(n * l.collateralPerRequest)})`);
        const r = succeeded(await anyone.callTx.depositBond(n), 'depositBond');
        say(`  done (transaction ${txIdOf(r)})`);
      }
      writeStatus({ freeBondSlots: Number(l.bondSlots), pending: mine.length + late.length });
    } catch (e) {
      stats.failures++;
      stats.lastError = { at: new Date().toISOString(), error: errorText(e) };
      failedLooks++;
      say(`trouble: ${errorText(e)}`);
      writeStatus();
      if (failedLooks >= 10) { say('10 failed looks in a row: exiting so that whatever runs this restarts it'); process.exitCode = 75; break; }
    }
    await sleep(waiting ? BUSY : EVERY);
  }
  say(`stopped: ${stats.answered} answered, ${stats.expired} expired`);
});
