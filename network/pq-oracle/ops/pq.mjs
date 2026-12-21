#!/usr/bin/env node
/**
 * One-off actions on a deployed Nightcast PQ contract (the record from ops/deploy.mjs says which).
 *
 *   accept-key --wallet <oracle wallet> --keys <dir> [--payout <address hex>]
 *       The oracle makes its key active (acceptOracleKey) with oracle.secret. Fees go to --payout,
 *       by default the oracle wallet's own address, so the fees it earns come back to it (and from
 *       there to the requesters it tops up) instead of leaving for a treasury.
 *   bond --wallet <any wallet> --slots <n>
 *       Deposit n slots of bond (n × the collateral per request). Anyone may.
 *   withdraw --wallet <oracle wallet> --keys <dir> --slots <n>
 *       The oracle takes n free slots back, to its payout.
 *   request --wallet <wallet> --keys <dir> [--purpose <text>] [--window 600] [--wait 600]
 *       A test request with requester.secret: the fee from the wallet, refunds to it. Waits up to
 *       --wait seconds for the answer and prints it with the times; if oracle.secret is in --keys too,
 *       checks the answer is SHA-256("ncpq:out:v0" || sk || id).
 *   status [--wallet <wallet>] [--json <file>]
 *       The contract's state: key, term, payout, bond, settings, and the newest requests.
 *   All: [--network preview] [--proof-server-port 6305]
 */
import { createHash, webcrypto } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { P, errorText, fromHex, hex, jsonText, outputOf, readRecord, say, secretFrom, sleep, succeeded, tn, txIdOf, withChain } from './common.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    wallet: { type: 'string' }, keys: { type: 'string' }, network: { type: 'string', default: 'preview' }, 'proof-server-port': { type: 'string', default: '6305' },
    payout: { type: 'string' }, slots: { type: 'string' }, purpose: { type: 'string', default: 'nightcast-pq test' },
    window: { type: 'string', default: '600' }, wait: { type: 'string', default: '600' }, json: { type: 'string' },
  },
});
const mode = positionals[0];
const record = readRecord(values.network);
const address = record.contractAddress;
const STATUS = ['pending', 'fulfilled', 'expired'];
const secret = (kind) => {
  if (!values.keys) throw new Error('--keys <dir> is required');
  return secretFrom(join(values.keys, `${kind}.secret`), kind);
};
const slotsArg = () => {
  const n = BigInt(values.slots ?? '0');
  if (n <= 0n) throw new Error('--slots <n> (a whole number above 0) is required');
  return n;
};
const chain = (f) => {
  if (!values.wallet) throw new Error('--wallet <file> is required');
  return withChain({ network: values.network, proofServerPort: Number(values['proof-server-port']), walletFile: values.wallet, address }, f);
};
const sent = async (what, f) => {
  const started = Date.now();
  say(`${what}...`);
  const r = succeeded(await f(), what);
  say(`  done in ${Math.round((Date.now() - started) / 1000)} s, transaction ${txIdOf(r)}`);
  return r;
};

/** What `status` prints: the settings, the key and its term, the bond and the newest requests. */
const summary = (l) => {
  const reqs = [];
  for (const [id, r] of l.requests) reqs.push({ id: hex(id), status: STATUS[r.status] ?? r.status, deadline: Number(r.deadline), term: Number(r.term), output: r.status === P.Status.fulfilled ? hex(r.output) : null });
  reqs.sort((a, b) => b.deadline - a.deadline);
  return {
    contract: address, network: values.network,
    key: { active: l.oracleKeyReady, key: hex(l.oracleKey), term: Number(l.oracleTerm), payout: hex(l.oraclePayout.bytes), proposed: l.proposedOracleKey.is_some ? hex(l.proposedOracleKey.value) : null, approved: l.oracleKeyApproved },
    settings: { minWindow: Number(l.minWindow), maxWindow: Number(l.maxWindow), fee: l.requestFee, collateral: l.collateralPerRequest },
    bond: { freeSlots: Number(l.bondSlots) },
    requests: { made: Number(l.requestCount), pending: reqs.filter((r) => r.status === 'pending').length, newest: reqs.slice(0, 10) },
  };
};

try {
  if (mode === 'accept-key') {
    const sk = secret('oracle');
    await chain(async ({ handle, read, me, meBytes }) => {
      const before = await read();
      if (!before.proposedOracleKey.is_some) throw new Error('no key is proposed on this contract');
      if (hex(before.proposedOracleKey.value) !== hex(P.pureCircuits.publicKey(sk))) throw new Error('oracle.secret is not the secret behind the proposed key');
      const payout = values.payout ? fromHex(values.payout) : meBytes;
      say(`payout: ${values.payout ? values.payout : `this wallet (${me})`}`);
      const h = await handle('pq-oracle', { oracleSecret: sk });
      await sent('acceptOracleKey', () => h.callTx.acceptOracleKey({ bytes: payout }));
      const l = await read();
      say(`key active: ${l.oracleKeyReady}, term ${l.oracleTerm}, payout ${hex(l.oraclePayout.bytes)}`);
    });
  } else if (mode === 'bond') {
    const n = slotsArg();
    await chain(async ({ handle, read }) => {
      const l = await read();
      say(`depositing ${n} slots (${tn(n * l.collateralPerRequest)}); free slots now ${l.bondSlots}`);
      const h = await handle('pq-anyone', {});
      await sent('depositBond', () => h.callTx.depositBond(n));
      say(`free slots: ${(await read()).bondSlots}`);
    });
  } else if (mode === 'withdraw') {
    const n = slotsArg();
    const sk = secret('oracle');
    await chain(async ({ handle, read }) => {
      const h = await handle('pq-oracle', { oracleSecret: sk });
      await sent(`withdrawBond ${n}`, () => h.callTx.withdrawBond(n));
      say(`free slots: ${(await read()).bondSlots}`);
    });
  } else if (mode === 'request') {
    const req = secret('requester');
    let sk;
    try { sk = secret('oracle'); } catch { sk = undefined; }
    const tag = Uint8Array.from(createHash('sha256').update(values.purpose).digest());
    const seed = webcrypto.getRandomValues(new Uint8Array(32));
    await chain(async ({ handle, read, meBytes }) => {
      const before = await read();
      if (!before.oracleKeyReady) throw new Error('the oracle key is not active yet (accept-key first)');
      if (before.bondSlots < 1n) throw new Error('the bond has no free slot (bond --slots <n> first)');
      const deadline = BigInt(Math.floor(Date.now() / 1000) + Number(values.window));
      const h = await handle('pq-requester', { requesterSecret: req });
      const t0 = Date.now();
      const r = await sent(`request (fee ${tn(before.requestFee)}, deadline in ${values.window} s)`, () => h.callTx.request(tag, seed, deadline, { bytes: meBytes }));
      const id = r.private.result;
      const tSent = Date.now();
      say(`request id ${hex(id)}`);
      const until = Date.now() + Number(values.wait) * 1000;
      for (;;) {
        const x = (await read()).requests.lookup(id);
        if (x && x.status !== P.Status.pending) {
          const secs = (t) => `${Math.round((t - t0) / 1000)} s`;
          say(`${STATUS[x.status]} after ${secs(Date.now())} (sending took ${secs(tSent)})`);
          if (x.status === P.Status.fulfilled) {
            say(`value ${hex(x.output)}`);
            if (sk) say(hex(x.output) === hex(outputOf(sk, id)) ? 'ok   the value is SHA-256(domain, oracle secret, id)' : 'FAIL the value is not what the oracle secret gives');
          }
          break;
        }
        if (Date.now() > until) { say(`no answer within ${values.wait} s: still pending`); process.exitCode = 1; break; }
        await sleep(3_000);
      }
    });
  } else if (mode === 'status') {
    await chain(async ({ read }) => {
      const s = summary(await read());
      process.stdout.write(jsonText(s));
      if (values.json) writeFileSync(values.json, jsonText(s));
    });
  } else {
    process.stderr.write('usage: node network/pq-oracle/ops/pq.mjs accept-key|bond|withdraw|request|status [options] (see the top of this file)\n');
    process.exitCode = 2;
  }
} catch (e) {
  say(`stopped: ${errorText(e)}`);
  process.exitCode = 1;
}
