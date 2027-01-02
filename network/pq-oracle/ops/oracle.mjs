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
 *     --network preview|preprod (required) [--proof-server-port 6305] [--every 5] [--busy 1] [--margin 20]
 *     [--bond-target <slots>] [--status-file <file>] [--no-expire]
 *
 * --every: seconds between looks when nothing is waiting; --busy: while a request is waiting (defaults 5 and 1, or
 * NIGHTCAST_ORACLE_EVERY and NIGHTCAST_ORACLE_BUSY when set; the flags win).
 * --margin: a request with fewer seconds than this left is not attempted (an answer takes about 40 s
 * to land; a late one is refused on chain and still costs DUST). It stops on SIGINT or SIGTERM after
 * the transaction in flight, and exits non-zero after 10 failed looks in a row, for whatever runs it to
 * restart it.
 *
 * With NIGHTCAST_EARLY_PROVE_DIR set (here and on the request service), it proves an answer while the request is
 * still travelling, from the hint the request service leaves (deploy/src/early-prove.ts), and when the request shows
 * on chain only balances and sends it.
 *
 * With NIGHTCAST_NODE_STATE=1 and NIGHTCAST_FAST_ANSWERS=1 it also builds every answer from the node's newest block (not the indexer's, which is
 * a few seconds behind), and once an answer is sent it goes on looking while the indexer confirms it: one answer is
 * built and sent at a time, but the next need not wait for the last to be confirmed. Each answer logs how long its
 * fees (balancing) and its sending took.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { dropHint, earlyProofs, earlyProveDir, nodeStateEnabled, predictedState, readHints, sameValue, withProvenTx } from '@nightcast/deploy';
import { createUnprovenCallTxFromInitialStates, submitTx } from '@midnight-ntwrk/midnight-js/contracts';
import { parseCoinPublicKeyToHex } from '@midnight-ntwrk/midnight-js/utils';
import { ContractState } from '@midnight-ntwrk/midnight-js-protocol/v9';
import { P, compiled, errorText, fromHex, hex, jsonText, keyOf, ledgerOf, readRecord, say, secretFrom, sleep, succeeded, tn, txIdOf, withChain } from './common.mjs';

const { values } = parseArgs({
  options: {
    wallet: { type: 'string' }, keys: { type: 'string' }, network: { type: 'string' }, 'proof-server-port': { type: 'string', default: '6305' },
    every: { type: 'string', default: process.env.NIGHTCAST_ORACLE_EVERY || '5' }, busy: { type: 'string', default: process.env.NIGHTCAST_ORACLE_BUSY || '1' }, margin: { type: 'string', default: '20' },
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

await withChain({ network: values.network, proofServerPort: Number(values['proof-server-port']), walletFile: values.wallet, address }, async ({ providers, handle, read, me }) => {
  const h = await handle('pq-oracle', { oracleSecret: sk });

  // Early proving (deploy/src/early-prove.ts): prove fulfil from the state a hint predicts, while the request travels.
  const EARLY_DIR = earlyProveDir();
  // NIGHTCAST_FAST_ANSWERS=1 (needs NIGHTCAST_NODE_STATE=1): answers built on the node's newest block, and the next
  // one started while the indexer confirms the last. Off by default, so it can be switched off without a rebuild.
  const NODE = nodeStateEnabled() && process.env.NIGHTCAST_FAST_ANSWERS === '1';
  // Build (not prove) fulfil(id) on a given contract state; s is the rest of a queryZSwapAndContractState read.
  const buildFulfil = async (id, contractState, s) => createUnprovenCallTxFromInitialStates(providers.zkConfigProvider, {
    compiledContract: compiled(),
    circuitId: 'fulfil',
    contractAddress: address,
    args: [id],
    coinPublicKey: parseCoinPublicKeyToHex(providers.walletProvider.getCoinPublicKey(), providers.config.networkId),
    initialContractState: contractState,
    initialZswapChainState: s.zswapChainState,
    ledgerParameters: s.ledgerParameters,
    config: providers.config,
    initialPrivateState: { oracleSecret: sk },
  }, providers.walletProvider.getEncryptionPublicKey(), {
    // As callTx does: the block the call is built at reaches the circuit's block context.
    publicDataProvider: providers.publicDataProvider,
    blockHash: (await providers.publicDataProvider.queryBlock())?.hash,
    moduleProvider: providers.contractModuleProvider,
  });
  const early = EARLY_DIR ? earlyProofs({ log: say, prove: async (hint) => {
    const s = await providers.publicDataProvider.queryZSwapAndContractState(address);
    if (!s) throw new Error('no contract state to build on');
    const current = s.contractState.deserialize({ v9: ContractState });
    const predicted = predictedState(current, hint.state);
    const pl = ledgerOf(predicted.state);
    const id = fromHex(hint.id);
    if (!pl.requests.member(id)) throw new Error('the hint has no such request');
    const request = pl.requests.lookup(id);
    if (request.status !== P.Status.pending || hex(request.oracleKey) !== myKey) return undefined; // not ours to answer
    const built = await buildFulfil(id, predicted.serialized, s);
    const proven = await providers.proofProvider.proveTx(built.private.unprovenTx);
    return { id: hint.id, request, oracleTerm: pl.oracleTerm, built, proven };
  } }) : undefined;
  // Send an early proof for request `id` if the chain has exactly what it was proved against; undefined otherwise.
  const answerEarly = async (id, onChain, l, prov) => {
    const e = await early?.take(hex(id));
    if (!e) return undefined;
    if (!sameValue(e.request, onChain) || !sameValue(e.oracleTerm, l.oracleTerm)) {
      say('  the request on chain differs from the one proved early, so proving it the usual way');
      return undefined;
    }
    const record = await submitTx({ ...prov, proofProvider: withProvenTx(prov.proofProvider, e.built.private.unprovenTx, e.proven) }, {
      unprovenTx: e.built.private.unprovenTx,
      circuitId: 'fulfil',
    });
    return { public: { ...e.built.public, ...record }, private: e.built.private, early: true };
  };
  // The usual path with NIGHTCAST_FAST_ANSWERS=1: build on the node's newest block (the state the request was seen in),
  // where callTx would pin its reads to the indexer's newest block and fail with "unknown request" until it catches up.
  const answerFromNode = async (id, prov) => {
    const s = await providers.publicDataProvider.queryZSwapAndContractState(address);
    if (!s) throw new Error('no contract state to build on');
    const ln = ledgerOf(s.contractState.deserialize({ v9: ContractState }));
    if (!ln.requests.member(id) || ln.requests.lookup(id).status !== P.Status.pending) throw new Error('the node no longer shows this request as waiting');
    const built = await buildFulfil(id, s.contractState, s);
    const record = await submitTx(prov, { unprovenTx: built.private.unprovenTx, circuitId: 'fulfil' });
    return { public: { ...built.public, ...record }, private: built.private };
  };

  // One transaction is built, balanced and sent at a time (the wallet books its DUST coins as it balances); waiting for
  // the indexer to confirm a sent one doesn't hold the next. withWallet() waits its turn and gives back the release.
  let walletQueue = Promise.resolve();
  const withWallet = () => {
    let release;
    const held = new Promise((r) => { release = r; });
    const turn = walletQueue.then(() => release);
    walletQueue = walletQueue.then(() => held);
    return turn;
  };
  // A method of obj replaced by wrap(original), everything else kept (the eras a provider declares, say).
  const around = (obj, name, wrap) => new Proxy(obj, {
    get(target, prop) {
      if (prop === name) return wrap(target[name].bind(target));
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  // The providers for one answer: times its fees (balancing) and its sending, and calls sent() once it is sent
  // (submitTx then waits for the indexer).
  const timedProviders = (marks, sent) => ({
    ...providers,
    walletProvider: around(providers.walletProvider, 'balanceTx', (f) => async (...a) => { const t = Date.now(); try { return await f(...a); } finally { marks.fees = (Date.now() - t) / 1000; } }),
    midnightProvider: around(providers.midnightProvider, 'submitTx', (f) => async (...a) => { const t = Date.now(); try { return await f(...a); } finally { marks.send = (Date.now() - t) / 1000; } }),
    publicDataProvider: around(providers.publicDataProvider, 'watchForTxData', (f) => (...a) => { sent(); return f(...a); }),
  });

  const answer = async (id, onChain, l) => {
    const k = hex(id);
    const release = await withWallet();
    let held = true;
    const free = () => { if (held) { held = false; release(); } };
    try {
      const t = Date.now();
      const marks = {};
      say(`answering ${k}`);
      const prov = timedProviders(marks, () => {
        say(`  sent ${Math.round((Date.now() - t) / 1000)} s after answering (fees ${marks.fees?.toFixed(1) ?? '?'} s, sending ${marks.send?.toFixed(1) ?? '?'} s)`);
        if (NODE) free(); // the next answer can start while the indexer confirms this one
      });
      // If sending the early proof fails, the next look proves it the usual way (unless it landed after all).
      let r = early ? await answerEarly(id, onChain, l, prov) : undefined;
      r = succeeded(r ?? (NODE ? await answerFromNode(id, prov) : await h.callTx.fulfil(id)), 'fulfil');
      if (EARLY_DIR) dropHint(EARLY_DIR, k);
      const value = hex(r.private.result);
      stats.answered++;
      stats.lastAnswer = { id: k, at: new Date().toISOString(), seconds: Math.round((Date.now() - t) / 1000) };
      say(`fulfilled ${k} -> ${value} (answer took ${Math.round((Date.now() - t) / 1000)} s, ${Math.round((Date.now() - seenAt.get(k)) / 1000)} s since seen; transaction ${txIdOf(r)}${r.early ? '; proved early' : ''})`);
      seenAt.delete(k);
    } finally {
      free();
    }
  };
  const answering = new Map(); // request id (hex) -> its answer in progress (NIGHTCAST_FAST_ANSWERS=1)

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
  if (EARLY_DIR) say(`proving answers early from the request service's hints in ${EARLY_DIR} (NIGHTCAST_EARLY_PROVE_DIR)`);
  if (NODE) say('building answers on the node\'s newest block, and looking on while the indexer confirms each (NIGHTCAST_FAST_ANSWERS=1)');

  while (!stopping) {
    let waiting = false;
    try {
      const hints = EARLY_DIR ? readHints(EARLY_DIR, address) : [];
      if (early && hints.length) { early.offer(hints); waiting = true; }
      const l = await read();
      stats.lastLookAt = new Date().toISOString();
      failedLooks = 0;
      const now = Date.now() / 1000;
      const mine = [], late = [];
      for (const [id, r] of l.requests) {
        if (r.status !== P.Status.pending) continue;
        const k = hex(id);
        if (!seenAt.has(k)) seenAt.set(k, Date.now());
        if (Number(r.deadline) <= now) { if (!answering.has(k)) late.push(id); }
        else if (hex(r.oracleKey) === myKey && Number(r.deadline) - now >= MARGIN && !answering.has(k)) mine.push([id, r]);
      }
      mine.sort((a, b) => Number(a[1].deadline - b[1].deadline));
      waiting = waiting || mine.length > 0 || answering.size > 0;
      if (EARLY_DIR) {
        // A hint whose request is on chain and no longer pending (answered, expired) is done with.
        for (const hint of hints) {
          const rid = fromHex(hint.id);
          if (l.requests.member(rid) && l.requests.lookup(rid).status !== P.Status.pending) { dropHint(EARLY_DIR, hint.id); early.forget(hint.id); }
        }
      }
      if (mine.length && NODE) {
        // In the background: this loop goes on looking (and starts the next answer once this one is sent).
        const [id, onChain] = mine[0];
        const k = hex(id);
        const job = answer(id, onChain, l).catch((e) => {
          stats.failures++;
          stats.lastError = { at: new Date().toISOString(), error: errorText(e) };
          say(`trouble answering ${k}: ${errorText(e)}`);
        }).finally(() => { answering.delete(k); });
        answering.set(k, job);
      } else if (mine.length) {
        const [id, onChain] = mine[0];
        await answer(id, onChain, l);
      } else if (late.length && !values['no-expire']) {
        const id = late[0];
        const release = await withWallet();
        try {
          say(`expiring ${hex(id)} (its deadline has passed: the requester gets fee and collateral back)`);
          const r = succeeded(await anyone.callTx.expire(id), 'expire');
          stats.expired++;
          say(`  expired (transaction ${txIdOf(r)})`);
          seenAt.delete(hex(id));
        } finally { release(); }
      } else if (BOND_TARGET !== undefined && answering.size === 0 && l.oracleKeyReady && hex(l.oracleKey) === myKey && l.bondSlots < BOND_TARGET && Date.now() - lastBond > BOND_EVERY_MS) {
        const n = BOND_TARGET - l.bondSlots;
        lastBond = Date.now();
        const release = await withWallet();
        try {
          say(`topping the bond up by ${n} slots (${tn(n * l.collateralPerRequest)})`);
          const r = succeeded(await anyone.callTx.depositBond(n), 'depositBond');
          say(`  done (transaction ${txIdOf(r)})`);
        } finally { release(); }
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
  if (answering.size) { say(`waiting for ${answering.size} answer(s) in flight`); await Promise.allSettled([...answering.values()]); }
  say(`stopped: ${stats.answered} answered, ${stats.expired} expired`);
});
